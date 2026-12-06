(() => {
  const THREE = window.THREE;
  const boot = window.__coreBreakerBoot = { stage: 'html', ready: false, error: null };
  const setBoot = (stage) => {
    boot.stage = stage;
    window.parent.postMessage({ type: 'core-breaker-boot', stage }, '*');
  };
  window.addEventListener('error', (event) => {
    boot.error = event.message || 'Game failed to load';
    window.parent.postMessage({ type: 'core-breaker-error', message: boot.error }, '*');
  });

  const params = new URLSearchParams(location.search);
  const seed = params.get('seed') || 'practice';
  const MATCH_SECONDS = 90;
  const MAX_SHOTS = 7;
  const SCORE_LIMIT = 50000;
  const $ = (id) => document.getElementById(id);
  const app = $('app'), hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
  const clockEl = $('clock'), shotsEl = $('shots'), scoreEl = $('score'), damageEl = $('damage');
  const stateEl = $('state-label'), targetEl = $('target-label'), toastEl = $('toast');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function hashSeed(text) {
    let h = 1779033703 ^ text.length;
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return () => {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      return (h ^= h >>> 16) >>> 0;
    };
  }
  const seeded = hashSeed(`${seed}:core-breaker:v1`);
  const rng = () => seeded() / 4294967296;

  let renderer, scene, camera, raycaster, pointer, arena, aimMarker;
  let blocks = [], projectiles = [], particles = [], shockwaves = [];
  let phase = 'loading', startedAt = 0, lastFrame = performance.now();
  let score = 0, shotsLeft = MAX_SHOTS, shotsFired = 0, finished = false, continueSent = false;
  let shotCooldown = 0, toastTimer = null, cameraShake = 0;
  let audio = null;
  const totals = { blocks: 0, cores: 0, collapse: 0, offArena: 0, weak: 0, unused: 0 };
  const counts = { blocks: 0, cores: 0, collapse: 0, offArena: 0, weak: 0, shots: 0 };
  let destroyedCount = 0;

  function post(type, payload = {}) {
    window.parent.postMessage({ type, seed, ...payload }, '*');
  }
  function postProgress() {
    post('core-breaker-progress', { score });
  }
  function showToast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 900);
  }
  function updateHud() {
    const remaining = phase === 'playing' ? Math.max(0, MATCH_SECONDS - (performance.now() - startedAt) / 1000) : MATCH_SECONDS;
    clockEl.textContent = `${Math.floor(remaining / 60)}:${String(Math.ceil(remaining % 60)).padStart(2, '0')}`;
    shotsEl.textContent = `${shotsLeft}/${MAX_SHOTS}`;
    scoreEl.textContent = String(score);
    damageEl.textContent = `${Math.round((destroyedCount / Math.max(1, blocks.length)) * 100)}% destroyed`;
    stateEl.textContent = phase === 'playing' ? 'Live' : phase;
    if (remaining <= 0 && phase === 'playing') finishRound(false);
  }

  function makeAudio() {
    if (audio) return audio;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = 0.16;
    master.connect(ctx.destination);
    audio = { ctx, master };
    return audio;
  }
  function tone(freq, duration, type = 'sine', gain = 0.5, slide = 0) {
    const system = makeAudio();
    if (!system) return;
    const { ctx, master } = system;
    const osc = ctx.createOscillator();
    const vol = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), ctx.currentTime + duration);
    vol.gain.setValueAtTime(gain, ctx.currentTime);
    vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(vol).connect(master);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  }
  function unlockAudio() {
    const system = makeAudio();
    if (system?.ctx.state === 'suspended') void system.ctx.resume();
  }

  function material(color, emissive = 0x000000, intensity = 0, roughness = 0.38, metalness = 0.18) {
    return new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: intensity, roughness, metalness });
  }

  function addBox(size, color, emissive, x, y, z, data) {
    const geometry = new THREE.BoxGeometry(size.x, size.y, size.z);
    const meshItem = new THREE.Mesh(geometry, material(color, emissive, data.kind === 'weak' ? 0.55 : 0.04, data.kind === 'glass' ? 0.16 : 0.42, data.kind === 'metal' ? 0.72 : 0.18));
    meshItem.position.set(x, y, z);
    meshItem.castShadow = meshItem.receiveShadow = true;
    meshItem.userData.block = data;
    scene.add(meshItem);
    data.mesh = meshItem;
    blocks.push(data);
    return meshItem;
  }

  function buildArena() {
    setBoot('renderer');
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(innerWidth, innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    app.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050816);
    scene.fog = new THREE.Fog(0x050816, 10, 28);
    camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 80);
    camera.position.set(0, 4.8, 11.6);
    raycaster = new THREE.Raycaster();
    pointer = new THREE.Vector2();

    scene.add(new THREE.HemisphereLight(0x93c5fd, 0x111827, 1.55));
    const key = new THREE.DirectionalLight(0xffe0a3, 2.35);
    key.position.set(-4, 8, 5);
    scene.add(key);
    const cyan = new THREE.PointLight(0x38bdf8, 12, 16, 2);
    cyan.position.set(-4.2, 2.4, 4.8);
    scene.add(cyan);
    const amber = new THREE.PointLight(0xf59e0b, 10, 13, 2);
    amber.position.set(4.2, 2.2, 3.5);
    scene.add(amber);

    arena = new THREE.Group();
    scene.add(arena);
    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(4.15, 4.5, 0.22, 96),
      material(0x101a35, 0x07152f, 0.3, 0.3, 0.48)
    );
    floor.position.y = -0.11;
    floor.receiveShadow = true;
    arena.add(floor);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(4.18, 0.035, 10, 128), material(0x38bdf8, 0x38bdf8, 1.15));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.02;
    arena.add(rim);
    for (let r = 1.2; r <= 3.6; r += 1.2) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.012, 8, 96), material(0x3153a3, 0x2563eb, 0.28));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.025;
      arena.add(ring);
    }
    const launcher = new THREE.Group();
    launcher.position.set(0, 0.58, 5.15);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.52, 0.32, 32), material(0x1e293b, 0x0f172a, 0.2, 0.28, 0.72));
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 1.1, 24), material(0x93c5fd, 0x38bdf8, 0.55, 0.2, 0.76));
    barrel.rotation.x = Math.PI / 2.5;
    barrel.position.set(0, 0.28, -0.42);
    launcher.add(base, barrel);
    scene.add(launcher);

    aimMarker = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.018, 8, 40), material(0xfbbf24, 0xf59e0b, 1.4));
    aimMarker.visible = false;
    scene.add(aimMarker);
  }

  function buildStructure() {
    setBoot('structure');
    const layers = 4 + Math.floor(rng() * 3);
    let y = 0.36;
    for (let layer = 0; layer < layers; layer++) {
      const width = Math.max(1.45, 3.8 - layer * 0.42 + rng() * 0.36);
      const pieces = layer === 0 ? 3 : 2 + Math.floor(rng() * 3);
      for (let i = 0; i < pieces; i++) {
        const size = new THREE.Vector3(width / pieces - 0.08 - rng() * 0.08, 0.46 + rng() * 0.22, 0.72 + rng() * 0.24);
        const x = -width / 2 + width * (i + 0.5) / pieces + (rng() - 0.5) * 0.08;
        const z = (rng() - 0.5) * 0.32;
        const roll = rng();
        const kind = layer === 0 && i === Math.floor(pieces / 2) ? 'weak'
          : roll < 0.18 ? 'glass' : roll < 0.38 ? 'metal' : 'concrete';
        const colors = { weak: 0xf59e0b, glass: 0x38bdf8, metal: 0x64748b, concrete: 0xcbd5e1 };
        const emissives = { weak: 0xf59e0b, glass: 0x0ea5e9, metal: 0x1e3a8a, concrete: 0x0f172a };
        const values = { weak: 35, glass: 15, metal: 25, concrete: 10 };
        addBox(size, colors[kind], emissives[kind], x, y + size.y / 2, z, {
          id: blocks.length, kind, points: values[kind], pos: new THREE.Vector3(x, y + size.y / 2, z), size,
          weakness: kind === 'weak' ? 1.55 : kind === 'glass' ? 1.28 : kind === 'metal' ? 0.72 : 1,
          edge: Math.abs(x) > 2.45 || layer === layers - 1,
          destroyed: false, fall: 0, velocity: new THREE.Vector3(), spin: new THREE.Vector3(),
        });
      }
      if (layer > 0 && layer < layers - 1 && rng() < 0.62) {
        const radius = 0.22;
        const x = (rng() - 0.5) * Math.max(1.2, width - 0.7);
        const z = (rng() - 0.5) * 0.5;
        const core = new THREE.Mesh(
          new THREE.IcosahedronGeometry(radius, 2),
          material(0xfbbf24, 0xf59e0b, 1.9, 0.18, 0.35)
        );
        core.position.set(x, y + 0.58, z);
        core.userData.block = null;
        scene.add(core);
        const halo = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.35, 0.014, 8, 32), material(0xfde68a, 0xf59e0b, 1.1));
        halo.rotation.x = Math.PI / 2;
        core.add(halo);
        blocks.push({
          id: blocks.length, kind: 'core', points: 100, pos: core.position.clone(), size: new THREE.Vector3(radius * 2, radius * 2, radius * 2),
          weakness: 1.4, edge: false, destroyed: false, fall: 0, mesh: core, velocity: new THREE.Vector3(), spin: new THREE.Vector3(),
        });
      }
      y += 0.66 + rng() * 0.16;
    }
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.34, 6), material(0xf43f5e, 0xfb7185, 0.7, 0.24, 0.42));
    cap.position.set(0, y + 0.15, 0);
    cap.rotation.y = Math.PI / 6;
    cap.userData.block = null;
    scene.add(cap);
    blocks.push({ id: blocks.length, kind: 'core', points: 100, pos: cap.position.clone(), size: new THREE.Vector3(0.7, 0.45, 0.7), weakness: 1.5, edge: true, destroyed: false, fall: 0, mesh: cap, velocity: new THREE.Vector3(), spin: new THREE.Vector3() });
  }

  function spawnParticles(origin, color, count, power = 1) {
    const particleMaterial = material(color, color, 1.15);
    for (let i = 0; i < count; i++) {
      const p = new THREE.Mesh(new THREE.IcosahedronGeometry(0.025 + rng() * 0.045, 0), particleMaterial.clone());
      p.position.copy(origin);
      p.userData.velocity = new THREE.Vector3((rng() - 0.5) * 4.2 * power, rng() * 3.4 * power, (rng() - 0.5) * 4.2 * power);
      p.userData.life = 0.55 + rng() * 0.45;
      p.userData.maxLife = p.userData.life;
      particles.push(p);
      scene.add(p);
    }
  }
  function spawnShockwave(origin) {
    const wave = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.018, 8, 64), material(0x93c5fd, 0x38bdf8, 1.5));
    wave.position.copy(origin);
    wave.rotation.x = Math.PI / 2;
    wave.userData.life = 0.45;
    shockwaves.push(wave);
    scene.add(wave);
  }

  function destroyBlock(block, indirect) {
    if (block.destroyed) return false;
    block.destroyed = true;
    destroyedCount++;
    block.velocity.set((rng() - 0.5) * 2.6, 1.1 + rng() * 2.4, 1.1 + rng() * 2.8);
    block.spin.set((rng() - 0.5) * 6, (rng() - 0.5) * 6, (rng() - 0.5) * 6);
    block.fall = 1;
    if (block.kind === 'core') {
      totals.cores += block.points;
      counts.cores++;
      spawnParticles(block.pos, 0xfbbf24, 22, 1.35);
    } else {
      totals.blocks += block.points;
      counts.blocks++;
      if (indirect) {
        totals.collapse += 25;
        counts.collapse++;
      }
      if (block.edge) {
        totals.offArena += 15;
        counts.offArena++;
      }
      if (block.kind === 'weak') {
        totals.weak += 50;
        counts.weak++;
      }
      spawnParticles(block.pos, block.kind === 'glass' ? 0x38bdf8 : block.kind === 'weak' ? 0xfbbf24 : 0xcbd5e1, 10, 1);
    }
    return true;
  }

  function applyImpact(block, point) {
    const directWeak = block.kind === 'weak' || block.kind === 'core';
    const radius = directWeak ? 1.8 : block.kind === 'glass' ? 1.25 : 0.95;
    const direct = destroyBlock(block, false);
    let indirect = 0;
    for (const candidate of blocks) {
      if (candidate === block || candidate.destroyed) continue;
      const distance = candidate.pos.distanceTo(block.pos);
      const verticalChain = candidate.pos.y > block.pos.y && Math.abs(candidate.pos.x - block.pos.x) < 1.15 && Math.abs(candidate.pos.z - block.pos.z) < 0.9;
      const nearby = distance < radius * candidate.weakness;
      const loaded = verticalChain && rng() < (directWeak ? 0.76 : 0.42);
      if (nearby || loaded) {
        if (destroyBlock(candidate, true)) indirect++;
      }
    }
    if (indirect >= 3) {
      totals.collapse += 100;
      counts.collapse++;
      showToast('MEGA COLLAPSE +100');
    } else if (directWeak) {
      showToast(block.kind === 'core' ? 'CORE HIT +100' : 'WEAK POINT +50');
    } else if (indirect > 0) {
      showToast(`CHAIN +${indirect * 25}`);
    } else {
      showToast('IMPACT');
    }
    score = clamp(totals.blocks + totals.cores + totals.collapse + totals.offArena + totals.weak, 0, SCORE_LIMIT);
    spawnShockwave(point);
    cameraShake = Math.max(cameraShake, directWeak ? 0.22 : 0.12);
    tone(directWeak ? 110 : 82, 0.28, 'sawtooth', directWeak ? 0.45 : 0.3, -50);
    postProgress();
    updateHud();
  }

  function fireAt(clientX, clientY) {
    if (phase !== 'playing' || shotsLeft <= 0 || shotCooldown > 0) return;
    pointer.x = (clientX / innerWidth) * 2 - 1;
    pointer.y = -(clientY / innerHeight) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const liveMeshes = blocks.filter((block) => !block.destroyed).map((block) => block.mesh);
    const hits = raycaster.intersectObjects(liveMeshes, false);
    const floorHit = raycaster.intersectObject(arena.children[0], false)[0];
    const hit = hits[0];
    const block = hit?.object.userData.block || blocks.find((item) => item.mesh === hit?.object);
    const target = hit?.point || floorHit?.point || raycaster.ray.at(9, new THREE.Vector3());
    shotsLeft--;
    shotsFired++;
    counts.shots = shotsFired;
    shotCooldown = 0.68;
    targetEl.textContent = block ? `${block.kind.toUpperCase()} targeted` : 'Arena impact';
    tone(520, 0.08, 'square', 0.16, -260);

    const start = new THREE.Vector3(0, 0.88, 4.72);
    const projectile = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 12), material(0xbfdbfe, 0x38bdf8, 2.2));
    projectile.position.copy(start);
    const light = new THREE.PointLight(0x38bdf8, 6, 4);
    projectile.add(light);
    projectile.userData = { start, target, t: 0, block, point: target.clone() };
    projectiles.push(projectile);
    scene.add(projectile);
    updateHud();
    if (shotsLeft <= 0 && phase === 'playing') setTimeout(() => finishRound(true), 1400);
  }

  function finishRound(byShots) {
    if (finished || phase !== 'playing') return;
    finished = true;
    phase = 'finished';
    totals.unused = byShots ? 0 : shotsLeft * 75;
    if (byShots) totals.unused = 0;
    score = clamp(score + totals.unused, 0, SCORE_LIMIT);
    updateHud();
    setTimeout(() => {
      hud.hidden = true;
      renderResult();
      result.hidden = false;
      tone(660, 0.18, 'triangle', 0.25, 220);
      post('core-breaker-gameover', { score });
    }, 550);
  }

  function renderResult() {
    $('final-score').textContent = String(score);
    const rows = [
      ['Blocks destroyed', `${counts.blocks} pieces`, `+${totals.blocks}`],
      ['Energy cores', `${counts.cores} cores`, `+${totals.cores}`],
      ['Collapse bonuses', `${counts.collapse} awards`, `+${totals.collapse}`],
      ['Off-arena launches', `${counts.offArena} pieces`, `+${totals.offArena}`],
      ['Weak-point bonuses', `${counts.weak} hits`, `+${totals.weak}`],
      ['Unused charge bonus', `${shotsLeft} charges`, `+${totals.unused}`],
    ];
    const earned = rows.reduce((sum, row) => sum + Number(row[2].slice(1)), 0);
    $('breakdown').innerHTML = `
      <div class="stats-title">How you scored</div>
      ${rows.map(([label, detail, points]) => `<div class="score-row"><span>${label} <small>${detail}</small></span><b>${points}</b></div>`).join('')}
      <div class="stats-title">Run stats</div>
      <div class="score-row"><span>Charges fired</span><b>${shotsFired}/${MAX_SHOTS}</b></div>
      <div class="score-row"><span>Structure destroyed</span><b>${Math.round((destroyedCount / Math.max(1, blocks.length)) * 100)}%</b></div>
      <div class="score-row final"><span>Total score</span><b>${earned}</b></div>`;
  }

  function animate(now) {
    const dt = Math.min(0.033, (now - lastFrame) / 1000);
    lastFrame = now;
    if (phase === 'playing') updateHud();
    shotCooldown = Math.max(0, shotCooldown - dt);
    const time = now / 1000;
    arena.rotation.y = Math.sin(time * 0.16) * 0.035;
    for (const block of blocks) {
      if (block.kind === 'core' && !block.destroyed) {
        block.mesh.rotation.y += dt * 1.4;
        block.mesh.position.y = block.pos.y + Math.sin(time * 3 + block.id) * 0.035;
      }
      if (block.destroyed && block.fall > 0) {
        block.fall += dt;
        block.velocity.y -= 5.8 * dt;
        block.mesh.position.addScaledVector(block.velocity, dt);
        block.mesh.rotation.x += block.spin.x * dt;
        block.mesh.rotation.y += block.spin.y * dt;
        block.mesh.rotation.z += block.spin.z * dt;
        block.mesh.material.opacity = clamp(1.25 - block.fall * 0.8, 0, 1);
        block.mesh.material.transparent = true;
        if (block.fall > 1.45) scene.remove(block.mesh);
      }
    }
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      p.userData.t += dt * 3.4;
      const t = Math.min(1, p.userData.t);
      p.position.lerpVectors(p.userData.start, p.userData.target, t);
      p.position.y += Math.sin(t * Math.PI) * 0.36;
      if (t >= 1) {
        scene.remove(p);
        projectiles.splice(i, 1);
        spawnParticles(p.userData.point, 0x93c5fd, p.userData.block ? 12 : 5, 0.75);
        if (p.userData.block) applyImpact(p.userData.block, p.userData.point);
        else tone(120, 0.12, 'triangle', 0.12, -70);
      }
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.userData.life -= dt;
      p.userData.velocity.y -= 4.5 * dt;
      p.position.addScaledVector(p.userData.velocity, dt);
      p.material.opacity = clamp(p.userData.life / p.userData.maxLife, 0, 1);
      p.material.transparent = true;
      if (p.userData.life <= 0) {
        scene.remove(p);
        particles.splice(i, 1);
      }
    }
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const wave = shockwaves[i];
      wave.userData.life -= dt;
      wave.scale.addScalar(dt * 9);
      wave.material.opacity = clamp(wave.userData.life / 0.45, 0, 1);
      wave.material.transparent = true;
      if (wave.userData.life <= 0) {
        scene.remove(wave);
        shockwaves.splice(i, 1);
      }
    }
    cameraShake = Math.max(0, cameraShake - dt * 0.8);
    camera.position.x = Math.sin(time * 45) * cameraShake;
    camera.position.y = 4.8 + Math.cos(time * 38) * cameraShake * 0.55;
    camera.lookAt(0, 2.05, 0);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  function startMatch() {
    if (phase !== 'ready') return;
    unlockAudio();
    phase = 'playing';
    startedAt = performance.now();
    menu.hidden = true;
    hud.hidden = false;
    post('core-breaker-started');
    updateHud();
  }
  function sendContinue() {
    if (continueSent) return;
    continueSent = true;
    post('core-breaker-continue');
  }

  function bindInput() {
    let downX = 0, downY = 0;
    renderer.domElement.addEventListener('pointerdown', (event) => {
      downX = event.clientX;
      downY = event.clientY;
    });
    renderer.domElement.addEventListener('pointerup', (event) => {
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 18) return;
      fireAt(event.clientX, event.clientY);
    });
    renderer.domElement.addEventListener('pointermove', (event) => {
      if (phase !== 'playing') return;
      pointer.x = (event.clientX / innerWidth) * 2 - 1;
      pointer.y = -(event.clientY / innerHeight) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(blocks.filter((block) => !block.destroyed).map((block) => block.mesh), false)[0];
      aimMarker.visible = Boolean(hit);
      if (hit) {
        aimMarker.position.copy(hit.point);
        aimMarker.lookAt(camera.position);
      }
    });
  }

  function resize() {
    if (!renderer) return;
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  }

  try {
    if (!THREE) throw new Error('Three.js failed to load');
    buildArena();
    buildStructure();
    bindInput();
    window.addEventListener('resize', resize);
    requestAnimationFrame(animate);
    setTimeout(() => {
      phase = 'ready';
      loader.hidden = true;
      menu.hidden = false;
      boot.ready = true;
      setBoot('ready');
      post('core-breaker-ready');
    }, 420);
  } catch (error) {
    boot.error = error.message || String(error);
    $('loader-message').textContent = 'Could not start WebGL. Reload to try again.';
    post('core-breaker-error', { message: boot.error });
  }

  $('start').addEventListener('click', startMatch);
  $('continue').addEventListener('click', sendContinue);
  $('continue').addEventListener('pointerup', sendContinue);
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    if (event.data?.type === 'arcade-score-request') {
      window.parent.postMessage({ type: 'arcade-score-response', requestId: event.data.requestId, score }, '*');
    }
  });
})();

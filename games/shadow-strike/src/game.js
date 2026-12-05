import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const boot = window.__shadowStrikeBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => {
  boot.stage = stage;
  window.parent.postMessage({ type: 'shadow-strike-boot', stage }, '*');
};
window.addEventListener('error', (event) => {
  boot.error = event.message || 'Game failed to load';
  window.parent.postMessage({ type: 'shadow-strike-error', message: boot.error }, '*');
});

const params = new URLSearchParams(location.search);
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 90;
const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result'), scope = $('scope');
const clockEl = $('clock'), scoreEl = $('score'), streakEl = $('streak'), contractEl = $('contract-label'), statusEl = $('status'), perfectEl = $('perfects'), toastEl = $('toast'), hintEl = $('hint');
const live = { hits: $('live-hits'), perfect: $('live-perfect'), streak: $('live-streak'), speed: $('live-speed') };

function hashSeed(text) {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) { h = Math.imul(h ^ text.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^= h >>> 16) >>> 0; };
}
const rngFor = (text) => { const next = hashSeed(text); return () => next() / 4294967296; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let renderer, scene, camera, rain, pulseLight;
let actors = [], contractIndex = -1, contractAge = 0, contractDuration = 8.2, resolving = false, contractAttempts = 0, shotCooldownUntil = 0, ammo = 3, reloadTimer = null;
let started = false, ended = false, remaining = MATCH_SECONDS, score = 0, streak = 0, perfectCount = 0;
let hitPoints = 0, perfectBonus = 0, streakBonus = 0, speedBonus = 0;
let aim = { x: 0, y: 1.7, px: 0, py: 0 }, dragging = false, dragStarted = 0, toastTimer = null, lastTime = performance.now();
const aimNdc = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
const actorCenter = new THREE.Vector3();
const shotPoint = new THREE.Vector3();
const beams = [];

function contractSpec(index) {
  const rng = rngFor(`${seed}:contract:${index}`);
  const lanes = [-2.8, -1.4, 0, 1.4, 2.8];
  return {
    index,
    targetLane: lanes[Math.floor(rng() * lanes.length)],
    amp: 0.45 + rng() * (0.7 + index * 0.018),
    speed: 0.85 + rng() * (0.55 + index * 0.012),
    phase: rng() * Math.PI * 2,
    shieldCycle: Math.max(1.65, 2.9 - index * 0.025),
    shieldOffset: rng() * 1.4,
    targetFloor: Math.floor(rng() * 3),
    guardFloor: Math.floor(rng() * 3),
    civilianFloor: Math.floor(rng() * 3),
    decoyOffset: (rng() < 0.5 ? -1 : 1) * (0.9 + rng() * 0.5),
    value: 150 + Math.floor(rng() * 5) * 25,
  };
}
function mesh(geometry, material, x = 0, y = 0, z = 0, parent = scene) {
  const item = new THREE.Mesh(geometry, material);
  item.position.set(x, y, z);
  item.castShadow = item.receiveShadow = true;
  parent.add(item);
  return item;
}
function person(color, accent) {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, metalness: 0.08, clearcoat: 0.35 });
  const accentMat = new THREE.MeshBasicMaterial({ color: accent });
  mesh(new THREE.CapsuleGeometry(0.18, 0.7, 5, 12), bodyMat, 0, 0.75, 0, group);
  mesh(new THREE.SphereGeometry(0.18, 18, 12), bodyMat, 0, 1.35, 0, group);
  mesh(new THREE.BoxGeometry(0.38, 0.055, 0.08), accentMat, 0, 1.04, -0.14, group);
  const ring = mesh(new THREE.TorusGeometry(0.34, 0.018, 8, 34), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.7 }), 0, 0.9, 0, group);
  ring.rotation.x = Math.PI / 2;
  return group;
}
function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('app').appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x020617);
  scene.fog = new THREE.FogExp2(0x020617, 0.045);
  camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 90);
  camera.position.set(0, 3.0, 5.8);
  camera.lookAt(0, 1.8, -11);
  scene.add(new THREE.HemisphereLight(0xa5f3fc, 0x020617, 1.25));
  const key = new THREE.DirectionalLight(0x93c5fd, 1.8); key.position.set(-5, 8, 4); scene.add(key);
  const magenta = new THREE.PointLight(0xe879f9, 28, 25); magenta.position.set(-4, 3, -9); scene.add(magenta);
  const gold = new THREE.PointLight(0xf59e0b, 26, 28); gold.position.set(4, 3.5, -12); scene.add(gold);
  pulseLight = new THREE.PointLight(0x67e8f9, 0, 12); scene.add(pulseLight);

  const roof = mesh(new THREE.BoxGeometry(9, 0.28, 15), new THREE.MeshPhysicalMaterial({ color: 0x111827, roughness: 0.22, metalness: 0.3, clearcoat: 0.8 }), 0, -0.14, -9.5);
  for (let i = 0; i < 9; i++) mesh(new THREE.BoxGeometry(9, 0.025, 0.035), new THREE.MeshBasicMaterial({ color: i % 2 ? 0x22d3ee : 0x334155 }), 0, 0.02, -3 - i * 1.45);
  mesh(new THREE.BoxGeometry(9.5, 0.45, 0.25), new THREE.MeshStandardMaterial({ color: 0x1f2937, metalness: 0.4, roughness: 0.3 }), 0, 0.25, -16.8);
  for (let i = 0; i < 7; i++) {
    const x = -4.1 + i * 1.35;
    mesh(new THREE.BoxGeometry(0.12, 1.15 + (i % 3) * 0.35, 0.9), new THREE.MeshStandardMaterial({ color: 0x172033, roughness: 0.55 }), x, 0.55, -13.5 - (i % 2) * 1.2);
  }
  for (let floor = 0; floor < 3; floor++) {
    mesh(new THREE.BoxGeometry(9.4, 0.12, 0.22), new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.3 }), 0, floor * 1.15, -12.8);
    for (let i = 0; i < 6; i++) {
      mesh(new THREE.BoxGeometry(0.12, 1.0, 0.18), new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.3, roughness: 0.45 }), -4.4 + i * 1.75, floor * 1.15 + 0.55, -13.05);
    }
  }
  for (let i = 0; i < 5; i++) {
    mesh(new THREE.BoxGeometry(0.08, 0.08, 1.8), new THREE.MeshBasicMaterial({ color: i % 2 ? 0xf59e0b : 0x22d3ee }), -4.55 + i * 2.25, 4.25, -15.8);
  }
  const rainGeo = new THREE.BufferGeometry(); const points = [];
  for (let i = 0; i < 500; i++) points.push((Math.random() - 0.5) * 12, Math.random() * 7, -2 - Math.random() * 20);
  rainGeo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  rain = new THREE.Points(rainGeo, new THREE.PointsMaterial({ color: 0x93c5fd, size: 0.025, transparent: true, opacity: 0.55 }));
  scene.add(rain);
  setBoot('scene'); loader.hidden = true; menu.hidden = false; boot.ready = true;
  window.parent.postMessage({ type: 'shadow-strike-ready' }, '*');
}
function removeActors() { actors.forEach((actor) => scene.remove(actor.group)); actors = []; }
function spawnContract(index) {
  removeActors();
  const spec = contractSpec(index);
  contractAge = 0; resolving = false; contractAttempts = 0; shotCooldownUntil = 0; ammo = 3; clearTimeout(reloadTimer);
  actors = [
    { kind: 'target', spec, group: person(0x7f1d1d, 0xfbbf24), baseX: spec.targetLane, x: spec.targetLane, y: 1.05 + spec.targetFloor * 1.15, floorY: spec.targetFloor * 1.15, z: -11.5, phase: spec.phase, amp: spec.amp, speed: spec.speed },
    { kind: 'guard', spec, group: person(0x1e293b, 0x38bdf8), baseX: spec.targetLane + spec.decoyOffset, x: spec.targetLane + spec.decoyOffset, y: 1.05 + spec.guardFloor * 1.15, floorY: spec.guardFloor * 1.15, z: -10.4, phase: spec.phase + 1.4, amp: spec.amp * 0.82, speed: spec.speed * 0.9 },
    { kind: 'civilian', spec, group: person(0xe5e7eb, 0x94a3b8), baseX: spec.targetLane - spec.decoyOffset, x: spec.targetLane - spec.decoyOffset, y: 1.05 + spec.civilianFloor * 1.15, floorY: spec.civilianFloor * 1.15, z: -12.6, phase: spec.phase + 2.8, amp: spec.amp * 0.6, speed: spec.speed * 0.72 },
  ];
  actors.forEach((actor) => scene.add(actor.group));
  contractEl.textContent = `Contract ${index + 1}`;
}
function updateScore() {
  scoreEl.textContent = String(score); streakEl.textContent = `Streak ×${streak} · Ammo ${ammo}/3`; perfectEl.textContent = `Perfect ${perfectCount}`;
  live.hits.textContent = String(hitPoints); live.perfect.textContent = String(perfectBonus); live.streak.textContent = String(streakBonus); live.speed.textContent = String(speedBonus);
  window.parent.postMessage({ type: 'shadow-strike-progress', score, seed }, '*');
}
function showToast(text) { toastEl.textContent = text; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 900); }
function startMatch() {
  started = true; ended = false; menu.hidden = true; hud.hidden = false;
  score = streak = perfectCount = contractIndex = 0; hitPoints = perfectBonus = streakBonus = speedBonus = 0; remaining = MATCH_SECONDS;
  spawnContract(0); lastTime = performance.now(); updateScore();
  window.parent.postMessage({ type: 'shadow-strike-started', seed }, '*');
}
function endMatch() {
  if (ended) return; ended = true; hud.hidden = true; result.hidden = false; $('final-score').textContent = String(score);
  $('breakdown').innerHTML = `<div class="score-row"><span>Contract points</span><b>${hitPoints}</b></div><div class="score-row"><span>Perfect timing</span><b>${perfectBonus}</b></div><div class="score-row"><span>Streak bonus</span><b>${streakBonus}</b></div><div class="score-row"><span>Speed bonus</span><b>${speedBonus}</b></div><div class="score-row final"><span>Total score</span><b>${score}</b></div>`;
  window.parent.postMessage({ type: 'shadow-strike-gameover', score, seed }, '*');
}
function targetExposed(actor) {
  const cycle = actor.spec.shieldCycle;
  const t = (contractAge + actor.spec.shieldOffset) % cycle;
  return t > cycle * 0.36;
}
function updateActors(dt) {
  if (!actors.length) return;
  contractAge += dt;
  const target = actors.find((actor) => actor.kind === 'target');
  statusEl.textContent = target && targetExposed(target) ? 'EXPOSED' : 'SHIELDED';
  statusEl.style.color = target && targetExposed(target) ? '#fbbf24' : '#67e8f9';
  for (const actor of actors) {
    actor.x = actor.baseX + Math.sin(contractAge * actor.speed + actor.phase) * actor.amp;
    actor.group.position.set(actor.x, actor.floorY, actor.z);
    actor.group.rotation.y = Math.cos(contractAge * actor.speed + actor.phase) * 0.35;
    if (actor.kind === 'target') {
      const exposed = targetExposed(actor);
      actor.group.children[2].material.color.set(exposed ? 0xfbbf24 : 0x38bdf8);
      actor.group.children[3].material.opacity = exposed ? 0.85 : 0.22;
    }
  }
  if (contractAge > contractDuration) {
    streak = 0; showToast('TARGET LOST'); updateScore(); spawnContract(++contractIndex);
  }
}
function setAim(point) {
  aim.px = point.clientX - innerWidth / 2; aim.py = point.clientY - innerHeight / 2;
  aimNdc.x = (point.clientX / innerWidth) * 2 - 1;
  aimNdc.y = -(point.clientY / innerHeight) * 2 + 1;
  aim.x = clamp(aim.px / (innerWidth * 0.12), -4.2, 4.2);
  aim.y = clamp(2.1 - aim.py / (innerHeight * 0.12), 0.45, 4.3);
  scope.style.setProperty('--aim-x', `${aim.px}px`); scope.style.setProperty('--aim-y', `${aim.py}px`);
}
function fire() {
  if (!started || ended || resolving || !actors.length || performance.now() < shotCooldownUntil || ammo <= 0) return;
  resolving = true; ammo--; contractAttempts++;
  shotCooldownUntil = performance.now() + (ammo === 0 ? 950 : 420);
  camera.updateMatrixWorld(true);
  raycaster.setFromCamera(aimNdc, camera);
  let best = null, bestDist = Infinity;
  for (const actor of actors) {
    actorCenter.set(actor.x, actor.y + 0.25, actor.z);
    const distance = Math.sqrt(raycaster.ray.distanceSqToPoint(actorCenter));
    if (distance < bestDist) { best = actor; bestDist = distance; }
  }
  shotPoint.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, 17);
  const beamGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 2.35, 3.4), shotPoint]);
  const beam = new THREE.Line(beamGeo, new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.9 }));
  scene.add(beam); beams.push({ mesh: beam, life: 0.28 }); pulseLight.position.set(aim.x, aim.y, -10); pulseLight.intensity = 22;
  const releaseMs = performance.now() - dragStarted;
  const retry = () => {
    reloadTimer = setTimeout(() => {
      if (ammo === 0) { ammo = 3; showToast('MAGAZINE READY'); }
      resolving = false; updateScore();
    }, ammo === 0 ? 950 : 420);
    updateScore();
  };
  if (bestDist > 0.58) { streak = 0; showToast(`SHOT MISSED${contractAttempts === 1 ? ' · RELOADING' : ''}`); updateScore(); retry(); return; }
  if (best.kind !== 'target') { streak = 0; showToast(`${best.kind === 'civilian' ? 'WRONG TARGET' : 'GUARD ALERT'} · RELOADING`); updateScore(); retry(); return; }
  if (!targetExposed(best)) { streak = 0; showToast('SHIELDED · RELOADING'); updateScore(); retry(); return; }
  const exposure = ((contractAge + best.spec.shieldOffset) % best.spec.shieldCycle) / best.spec.shieldCycle;
  const perfect = exposure > 0.67 && bestDist <= 0.24;
  streak++; if (perfect) perfectCount++;
  const attemptMultiplier = contractAttempts === 1 ? 1 : contractAttempts === 2 ? 0.65 : 0.4;
  const base = Math.round(best.spec.value * attemptMultiplier);
  const perfectGain = Math.round((perfect ? 90 : 0) * attemptMultiplier);
  const streakGain = Math.round(Math.min(150, Math.max(0, streak - 1) * 25) * attemptMultiplier);
  const speedGain = Math.round(clamp(Math.round(55 - releaseMs * 0.035), 0, 55) * attemptMultiplier);
  const total = base + perfectGain + streakGain + speedGain;
  hitPoints += base; perfectBonus += perfectGain; streakBonus += streakGain; speedBonus += speedGain; score += total;
  best.group.visible = false; showToast(`${perfect ? 'PERFECT ' : ''}ELIMINATED +${total}`); updateScore();
  setTimeout(() => { if (!ended) spawnContract(++contractIndex); }, 520);
}
function tick(now) {
  const dt = Math.min(0.033, (now - lastTime) / 1000 || 0.016); lastTime = now;
  if (started && !ended) {
    remaining = Math.max(0, remaining - dt); const sec = Math.ceil(remaining); clockEl.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    if (remaining <= 0) endMatch(); else updateActors(dt);
  }
  rain.rotation.z += dt * 0.015; rain.position.y -= dt * 1.8; if (rain.position.y < -1.5) rain.position.y = 1.5;
  for (let i = beams.length - 1; i >= 0; i--) { const beam = beams[i]; beam.life -= dt; beam.mesh.material.opacity = beam.life * 3; if (beam.life <= 0) { scene.remove(beam.mesh); beams.splice(i, 1); } }
  pulseLight.intensity *= Math.exp(-dt * 7);
  camera.lookAt(0, 1.35, -11);
  renderer.render(scene, camera); requestAnimationFrame(tick);
}
function bindInput() {
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') return; dragging = true; dragStarted = performance.now(); canvas.setPointerCapture(event.pointerId); setAim(event); });
  canvas.addEventListener('pointermove', (event) => { setAim(event); });
  canvas.addEventListener('pointerup', () => { if (dragging) { dragging = false; fire(); } });
  canvas.addEventListener('touchstart', (event) => { event.preventDefault(); dragging = true; dragStarted = performance.now(); setAim(event.changedTouches[0]); }, { passive: false });
  canvas.addEventListener('touchmove', (event) => { event.preventDefault(); setAim(event.changedTouches[0]); }, { passive: false });
  canvas.addEventListener('touchend', (event) => { event.preventDefault(); if (dragging) { dragging = false; fire(); } }, { passive: false });
  addEventListener('keydown', (event) => { if (event.key === ' ' && started) fire(); });
}
$('start').addEventListener('click', startMatch);
function sendContinue() { window.parent.postMessage({ type: 'shadow-strike-continue', seed }, '*'); }
$('continue').addEventListener('click', sendContinue); $('continue').addEventListener('pointerup', sendContinue); $('continue').addEventListener('touchend', (event) => { event.preventDefault(); sendContinue(); }, { passive: false });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
window.addEventListener('message', (event) => { if (event.source === window.parent && event.data?.type === 'arcade-score-request') window.parent.postMessage({ type: 'arcade-score-response', requestId: event.data.requestId, score }, '*'); });
try { buildScene(); bindInput(); requestAnimationFrame((now) => { lastTime = now; tick(now); }); } catch (error) { boot.error = error.message || String(error); $('loader-message').textContent = 'Could not sync patrols. Reload to try again.'; window.parent.postMessage({ type: 'shadow-strike-error', message: boot.error }, '*'); }

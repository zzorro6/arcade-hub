import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const boot = window.__neonDroneBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => {
  boot.stage = stage;
  window.parent.postMessage({ type: 'neon-drone-boot', stage }, '*');
};
window.addEventListener('error', (event) => {
  boot.error = event.message || 'Game failed to load';
  window.parent.postMessage({ type: 'neon-drone-error', message: boot.error }, '*');
});

const params = new URLSearchParams(location.search);
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 90;
const WORLD = { x: 6.7, minY: 0.45, maxY: 9.6 };

const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), streakEl = $('streak'), gateEl = $('gate-label');
const speedEl = $('speed'), perfectEl = $('perfects'), toastEl = $('toast'), hintEl = $('hint');
const leftStickEl = $('left-stick'), rightStickEl = $('right-stick');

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
function rngFor(text) {
  const next = hashSeed(text);
  return () => next() / 4294967296;
}
const courseRng = rngFor(`${seed}:course`);
const checkpoints = [];
let routeZ = -14;
for (let i = 0; i < 100; i++) {
  const t = i / 99;
  const x = Math.sin(i * 0.68 + courseRng() * 1.4) * (1.2 + t * 4.2);
  const y = 2.4 + Math.sin(i * 0.52 + courseRng() * 1.6) * (0.8 + t * 3.1);
  checkpoints.push({
    index: i,
    x: Math.max(-5.7, Math.min(5.7, x)),
    y: Math.max(1.1, Math.min(8.6, y)),
    z: routeZ,
    width: 2.65 - t * 0.85,
    height: 1.8 - t * 0.55,
    done: false,
  });
  routeZ -= 7.4 + courseRng() * 3.2;
}
const pillars = [];
for (let i = 0; i < 70; i++) {
  pillars.push({
    x: (courseRng() < 0.5 ? -1 : 1) * (3.9 + courseRng() * 2.3),
    z: -20 - i * 11.5 - courseRng() * 5,
    radius: 0.32 + courseRng() * 0.18,
  });
}

let renderer, scene, camera, noseGroup;
const keys = new Set();
const left = { x: 0, y: 0, id: null };
const right = { x: 0, y: 0, id: null };
const position = new THREE.Vector3(0, 2.4, 4);
const velocity = new THREE.Vector3();
const lastSafe = new THREE.Vector3(0, 2.4, 4);
let yaw = 0, pitch = 0, roll = 0;
let started = false, ended = false;
let remaining = MATCH_SECONDS, score = 0, streak = 0, gateNumber = 0, perfectCount = 0;
let gatePoints = 0, perfectBonus = 0, streakBonus = 0, speedBonus = 0;
let displaySpeed = 0, lastTime = performance.now(), toastTimer = null, pulse = 0, invulnerable = 0;

function box(width, height, depth, color, x, y, z, opacity = 1, parent = scene) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.12, transparent: opacity < 1, opacity })
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}
function makeFrame(checkpoint) {
  const group = new THREE.Group();
  const color = checkpoint.index % 3 === 0 ? 0x22d3ee : checkpoint.index % 3 === 1 ? 0xe879f9 : 0xf8fafc;
  const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.65, roughness: 0.25, metalness: 0.4 });
  const top = new THREE.Mesh(new THREE.BoxGeometry(checkpoint.width + 0.18, 0.08, 0.1), mat);
  const bottom = top.clone();
  const leftBar = new THREE.Mesh(new THREE.BoxGeometry(0.08, checkpoint.height + 0.18, 0.1), mat);
  const rightBar = leftBar.clone();
  top.position.y = checkpoint.height / 2;
  bottom.position.y = -checkpoint.height / 2;
  leftBar.position.x = -checkpoint.width / 2;
  rightBar.position.x = checkpoint.width / 2;
  const center = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.15, 24), new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
  group.add(top, bottom, leftBar, rightBar, center);
  group.position.set(checkpoint.x, checkpoint.y, checkpoint.z);
  scene.add(group);
  return group;
}

function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('app').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x030712);
  scene.fog = new THREE.FogExp2(0x030712, 0.018);
  camera = new THREE.PerspectiveCamera(74, innerWidth / innerHeight, 0.08, 180);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  scene.add(new THREE.HemisphereLight(0x9ca3af, 0x020617, 1.25));
  const moon = new THREE.DirectionalLight(0xbfdbfe, 2.1);
  moon.position.set(-7, 12, 4);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  scene.add(moon);
  const cyan = new THREE.PointLight(0x22d3ee, 34, 34);
  cyan.position.set(-5, 6, -10);
  scene.add(cyan);
  const magenta = new THREE.PointLight(0xe879f9, 28, 30);
  magenta.position.set(5, 5, -18);
  scene.add(magenta);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(15, 190),
    new THREE.MeshPhysicalMaterial({ color: 0x111827, roughness: 0.58, metalness: 0.08, clearcoat: 0.22 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, -70);
  floor.receiveShadow = true;
  scene.add(floor);
  box(0.35, 9.5, 190, 0x111827, -7.2, 4.75, -70);
  box(0.35, 9.5, 190, 0x111827, 7.2, 4.75, -70);
  box(15, 0.28, 190, 0x0b1120, 0, 9.85, -70);
  for (let i = 0; i < 28; i++) {
    const z = -i * 6.5;
    box(14.5, 0.18, 0.22, 0x1f2937, 0, 9.55, z);
    if (i % 2 === 0) box(0.16, 9.4, 0.22, 0x263143, -6.95, 4.7, z - 2);
    if (i % 3 === 0) {
      const windowX = i % 6 === 0 ? -7.0 : 7.0;
      box(0.08, 1.4, 1.8, 0x67e8f9, windowX, 6.7, z - 3, 0.28);
    }
  }
  for (const pillar of pillars) {
    const mesh = box(pillar.radius * 2, 9.5, pillar.radius * 2, 0x263143, pillar.x, 4.75, pillar.z);
    mesh.material.color.offsetHSL(0, 0, (pillar.index || 0) * 0.001);
    pillar.mesh = mesh;
  }
  const dustGeometry = new THREE.BufferGeometry();
  const dust = [];
  for (let i = 0; i < 220; i++) dust.push((courseRng() - 0.5) * 13, 0.5 + courseRng() * 8.5, -courseRng() * 150);
  dustGeometry.setAttribute('position', new THREE.Float32BufferAttribute(dust, 3));
  scene.add(new THREE.Points(dustGeometry, new THREE.PointsMaterial({ color: 0x93c5fd, size: 0.035, transparent: true, opacity: 0.45 })));

  for (const checkpoint of checkpoints) checkpoint.mesh = makeFrame(checkpoint);

  noseGroup = new THREE.Group();
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.7, 4), new THREE.MeshStandardMaterial({ color: 0x0ea5e9, emissive: 0x075985, emissiveIntensity: 0.7, metalness: 0.55, roughness: 0.24 }));
  nose.rotation.x = -Math.PI / 2;
  nose.position.set(0, -0.32, -0.8);
  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.035, 0.08), new THREE.MeshStandardMaterial({ color: 0x334155, emissive: 0x164e63, emissiveIntensity: 0.4 }));
  armL.position.set(-0.28, -0.34, -0.55);
  armL.rotation.z = -0.22;
  const armR = armL.clone();
  armR.position.x = 0.28;
  armR.rotation.z = 0.22;
  noseGroup.add(nose, armL, armR);
  camera.add(noseGroup);

  setBoot('scene');
  loader.hidden = true;
  menu.hidden = false;
  boot.ready = true;
  window.parent.postMessage({ type: 'neon-drone-ready' }, '*');
}

function updateBreakdownScore() {
  scoreEl.textContent = String(score);
  streakEl.textContent = `Streak ×${streak}`;
  perfectEl.textContent = `Perfect ${perfectCount}`;
  window.parent.postMessage({ type: 'neon-drone-progress', score, seed }, '*');
}
function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 800);
}
function resetRun() {
  position.set(0, 2.4, 4);
  lastSafe.copy(position);
  velocity.set(0, 0, 0);
  yaw = pitch = roll = 0;
  for (const checkpoint of checkpoints) {
    checkpoint.done = false;
    if (checkpoint.mesh) checkpoint.mesh.visible = true;
  }
  gateEl.textContent = 'Gate 1';
}
function startMatch() {
  started = true;
  ended = false;
  menu.hidden = true;
  hud.hidden = false;
  score = streak = gateNumber = perfectCount = 0;
  gatePoints = perfectBonus = streakBonus = speedBonus = 0;
  remaining = MATCH_SECONDS;
  invulnerable = 0;
  resetRun();
  lastTime = performance.now();
  hintEl.textContent = 'Subtle stabilization is always on · thread each opening';
  updateBreakdownScore();
  window.parent.postMessage({ type: 'neon-drone-started', seed }, '*');
}
function endMatch() {
  if (ended) return;
  ended = true;
  hud.hidden = true;
  result.hidden = false;
  $('final-score').textContent = String(score);
  $('breakdown').innerHTML = `
    <div class="score-row"><span>Gate points</span><b>${gatePoints}</b></div>
    <div class="score-row"><span>Perfect bonus</span><b>${perfectBonus}</b></div>
    <div class="score-row"><span>Streak bonus</span><b>${streakBonus}</b></div>
    <div class="score-row"><span>Speed bonus</span><b>${speedBonus}</b></div>
    <div class="score-row final"><span>Total score</span><b>${score}</b></div>`;
  window.parent.postMessage({ type: 'neon-drone-gameover', score, seed }, '*');
}
function nextCheckpoint() {
  return checkpoints.find((checkpoint) => !checkpoint.done);
}
function faceNextCheckpoint() {
  const target = nextCheckpoint();
  if (!target) return;
  const dx = target.x - position.x;
  const dz = target.z - position.z;
  yaw = Math.atan2(dx, -dz);
  pitch = Math.atan2(target.y - position.y, Math.hypot(dx, dz));
  roll = 0;
}
function crash() {
  if (invulnerable > 0) return;
  streak = 0;
  invulnerable = 0.85;
  position.copy(lastSafe);
  velocity.set(0, 0, 0);
  faceNextCheckpoint();
  pulse = 0.32;
  showToast('IMPACT · STREAK LOST');
  updateBreakdownScore();
}
function judgeCheckpoint(checkpoint) {
  checkpoint.done = true;
  checkpoint.mesh.visible = false;
  gateNumber++;
  const dx = Math.abs(position.x - checkpoint.x);
  const dy = Math.abs(position.y - checkpoint.y);
  const passed = dx <= checkpoint.width / 2 && dy <= checkpoint.height / 2;
  if (passed) {
    const perfect = dx <= checkpoint.width * 0.18 && dy <= checkpoint.height * 0.18;
    streak++;
    if (perfect) perfectCount++;
    const base = 100;
    const centerGain = perfect ? 80 : 0;
    const streakGain = Math.min(100, Math.max(0, streak - 1) * 15);
    const speedGain = Math.round(Math.max(0, displaySpeed - 8) * 8);
    gatePoints += base;
    perfectBonus += centerGain;
    streakBonus += streakGain;
    speedBonus += speedGain;
    score += base + centerGain + streakGain + speedGain;
    lastSafe.copy(position);
    showToast(`${perfect ? 'PERFECT LINE' : 'OPENING'} +${base + centerGain + streakGain + speedGain}`);
  } else {
    streak = 0;
    showToast('OPENING MISSED');
  }
  gateEl.textContent = `Gate ${gateNumber}`;
  updateBreakdownScore();
}
function updateStickVisual(element, state) {
  const nub = element.querySelector('i');
  nub.style.transform = `translate(calc(-50% + ${state.x * 30}px), calc(-50% + ${state.y * 30}px))`;
}
function bindStick(element, state) {
  const setFromPoint = (point) => {
    const rect = element.getBoundingClientRect();
    state.x = Math.max(-1, Math.min(1, (point.clientX - (rect.left + rect.width / 2)) / (rect.width * 0.36)));
    state.y = Math.max(-1, Math.min(1, (point.clientY - (rect.top + rect.height / 2)) / (rect.height * 0.36)));
    updateStickVisual(element, state);
  };
  const reset = () => {
    state.id = null;
    state.x = state.y = 0;
    updateStickVisual(element, state);
  };
  element.addEventListener('pointerdown', (event) => {
    if (state.id !== null) return;
    event.preventDefault();
    state.id = event.pointerId;
    element.setPointerCapture(event.pointerId);
    setFromPoint(event);
  });
  element.addEventListener('pointermove', (event) => {
    if (state.id !== event.pointerId) return;
    event.preventDefault();
    setFromPoint(event);
  });
  element.addEventListener('pointerup', reset);
  element.addEventListener('pointercancel', reset);
  element.addEventListener('touchstart', (event) => {
    if (state.id !== null) return;
    event.preventDefault();
    const touch = event.changedTouches[0];
    state.id = `touch-${touch.identifier}`;
    setFromPoint(touch);
  }, { passive: false });
  element.addEventListener('touchmove', (event) => {
    const touch = [...event.changedTouches].find((item) => `touch-${item.identifier}` === state.id);
    if (!touch) return;
    event.preventDefault();
    setFromPoint(touch);
  }, { passive: false });
  element.addEventListener('touchend', reset);
  element.addEventListener('touchcancel', reset);
}
function updateInput(dt) {
  let keyLeftX = 0, keyLeftY = 0, keyRightX = 0, keyRightY = 0;
  if (keys.has('a')) keyLeftX -= 1;
  if (keys.has('d')) keyLeftX += 1;
  if (keys.has('w')) keyLeftY -= 1;
  if (keys.has('s')) keyLeftY += 1;
  if (keys.has('arrowleft')) keyRightX -= 1;
  if (keys.has('arrowright')) keyRightX += 1;
  if (keys.has('arrowup')) keyRightY -= 1;
  if (keys.has('arrowdown')) keyRightY += 1;
  const lx = left.x || keyLeftX;
  const ly = left.y || keyLeftY;
  const rx = right.x || keyRightX;
  const ry = right.y || keyRightY;

  yaw += (-lx * 1.75 - rx * 0.58) * dt;
  pitch += ((-ry * 0.95) - pitch) * Math.min(1, dt * 5.2);
  roll += ((rx * 0.92) - roll) * Math.min(1, dt * 5.2);
  pitch = Math.max(-0.95, Math.min(0.95, pitch));
  roll = Math.max(-1.05, Math.min(1.05, roll));

  const throttle = Math.max(0.15, Math.min(1.15, 0.48 - ly * 0.62));
  const thrust = 4.4 + throttle * 8.5;
  const forward = new THREE.Vector3(
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch)
  );
  const side = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const desired = forward.multiplyScalar(thrust)
    .addScaledVector(side, rx * 3.2)
    .add(new THREE.Vector3(0, -ly * 3.1, 0));
  velocity.lerp(desired, Math.min(1, dt * 4.8));
  displaySpeed = velocity.length();
}
function tick(now) {
  const dt = Math.min(0.033, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  if (started && !ended) {
    remaining = Math.max(0, remaining - dt);
    const sec = Math.ceil(remaining);
    clockEl.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    speedEl.textContent = displaySpeed.toFixed(1);
    invulnerable = Math.max(0, invulnerable - dt);
    if (remaining <= 0) endMatch();

    updateInput(dt);
    const previousZ = position.z;
    position.addScaledVector(velocity, dt);
    if (position.x < -WORLD.x || position.x > WORLD.x || position.y < WORLD.minY || position.y > WORLD.maxY) crash();
    for (const pillar of pillars) {
      if (Math.abs(position.z - pillar.z) < 0.45 && Math.hypot(position.x - pillar.x, 0) < pillar.radius + 0.28 && position.y < 9.4) {
        crash();
        break;
      }
    }
    for (const checkpoint of checkpoints) {
      if (!checkpoint.done && previousZ > checkpoint.z && position.z <= checkpoint.z) judgeCheckpoint(checkpoint);
    }
  }
  pulse = Math.max(0, pulse - dt);
  const shake = pulse * 0.08;
  camera.position.set(position.x + Math.sin(now * 0.055) * shake, position.y + Math.cos(now * 0.047) * shake, position.z);
  camera.rotation.set(pitch, yaw, roll * 0.82);
  noseGroup.visible = started && !ended;
  noseGroup.position.y = Math.sin(now * 0.006) * 0.015;
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

$('start').addEventListener('click', startMatch);
function sendContinue() {
  window.parent.postMessage({ type: 'neon-drone-continue', seed }, '*');
}
$('continue').addEventListener('click', sendContinue);
$('continue').addEventListener('pointerup', sendContinue);
$('continue').addEventListener('touchend', (event) => { event.preventDefault(); sendContinue(); }, { passive: false });
bindStick(leftStickEl, left);
bindStick(rightStickEl, right);
addEventListener('keydown', (event) => keys.add(event.key.toLowerCase()));
addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  if (event.data?.type === 'arcade-score-request') {
    window.parent.postMessage({ type: 'arcade-score-response', requestId: event.data.requestId, score }, '*');
  }
});

try {
  buildScene();
  resetRun();
  requestAnimationFrame((now) => { lastTime = now; tick(now); });
} catch (error) {
  boot.error = error.message || String(error);
  $('loader-message').textContent = 'Could not start the course. Reload to try again.';
  window.parent.postMessage({ type: 'neon-drone-error', message: boot.error }, '*');
}

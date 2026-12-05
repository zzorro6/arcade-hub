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
const arcadeMode = params.get('arcade') === '1';
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 90;
const PLAYER_Z = 3;

const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), streakEl = $('streak'), gateEl = $('gate-label');
const speedEl = $('speed'), perfectEl = $('perfects'), toastEl = $('toast'), hintEl = $('hint');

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
const gates = [];
let cursorZ = -18;
for (let i = 0; i < 100; i++) {
  const t = i / 99;
  const x = Math.sin(i * 0.63 + courseRng() * 1.2) * (1.1 + t * 2.5);
  const y = 2.4 + Math.sin(i * 0.47 + courseRng() * 1.4) * (0.65 + t * 1.15);
  gates.push({ index: i, x, y: Math.min(5.5, Math.max(0.8, y)), z: cursorZ, radius: 1.28 - t * 0.34 });
  cursorZ -= 9 + courseRng() * 4.5;
}

let renderer, scene, camera, drone, gateGroup, trail;
const gateMeshes = [];
const speedLines = [];
const trailPositions = [];
const input = { targetX: 0, targetY: 2.2, active: false, pointerId: null, keys: new Set() };
let started = false, ended = false;
let remaining = MATCH_SECONDS, score = 0, streak = 0, gateNumber = 0, perfectCount = 0;
let gatePoints = 0, perfectBonus = 0, streakBonus = 0, speedBonus = 0;
let speed = 8, lastTime = performance.now(), toastTimer = null, pulse = 0;

function box(width, height, depth, color, x, y, z, opacity = 1) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.18, transparent: opacity < 1, opacity })
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.style.touchAction = 'none';
  $('app').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x020617);
  scene.fog = new THREE.FogExp2(0x020617, 0.026);
  camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.1, 140);

  scene.add(new THREE.HemisphereLight(0x7dd3fc, 0x020617, 1.5));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(-4, 9, 6);
  key.castShadow = true;
  scene.add(key);
  const magenta = new THREE.PointLight(0xe879f9, 40, 30);
  magenta.position.set(-5, 6, -10);
  scene.add(magenta);
  const cyan = new THREE.PointLight(0x22d3ee, 42, 32);
  cyan.position.set(5, 5, -7);
  scene.add(cyan);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 170),
    new THREE.MeshPhysicalMaterial({ color: 0x07111f, roughness: 0.22, metalness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.22 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.05, -55);
  floor.receiveShadow = true;
  scene.add(floor);
  for (const x of [-6.5, -3.25, 0, 3.25, 6.5]) {
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.02, 170), new THREE.MeshBasicMaterial({ color: x === 0 ? 0x22d3ee : 0x334155 }));
    line.position.set(x, 0.01, -55);
    scene.add(line);
  }
  for (let i = 0; i < 34; i++) {
    const z = -2 - i * 4;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(13, 0.025, 0.05), new THREE.MeshBasicMaterial({ color: i % 4 === 0 ? 0xe879f9 : 0x164e63 }));
    bar.position.set(0, 0.02, z);
    scene.add(bar);
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 28; i++) {
      const light = box(0.08, 0.9 + (i % 4) * 0.28, 0.08, i % 3 === 0 ? 0xe879f9 : 0x22d3ee, side * (6.4 + (i % 3) * 0.35), 0.45 + (i % 4) * 0.14, -i * 4.8, 0.78);
      speedLines.push(light);
    }
  }

  gateGroup = new THREE.Group();
  scene.add(gateGroup);
  const ringColors = [0x22d3ee, 0xe879f9, 0x67e8f9];
  for (const gate of gates) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(gate.radius, 0.045, 12, 56),
      new THREE.MeshStandardMaterial({ color: ringColors[gate.index % ringColors.length], emissive: ringColors[gate.index % ringColors.length], emissiveIntensity: 0.55, roughness: 0.22, metalness: 0.65 })
    );
    ring.position.set(gate.x, gate.y, gate.z);
    const core = new THREE.Mesh(
      new THREE.TorusGeometry(gate.radius * 0.35, 0.018, 8, 36),
      new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.35 })
    );
    ring.add(core);
    gate.mesh = ring;
    gateGroup.add(ring);
    gateMeshes.push(ring);
  }

  drone = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.ConeGeometry(0.34, 1.05, 4),
    new THREE.MeshPhysicalMaterial({ color: 0x0ea5e9, emissive: 0x075985, emissiveIntensity: 0.45, roughness: 0.24, metalness: 0.5, clearcoat: 0.7 })
  );
  body.rotation.x = Math.PI / 2;
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.18, 18, 12), new THREE.MeshPhysicalMaterial({ color: 0xe0f2fe, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.78 }));
  canopy.position.set(0, 0.16, 0.08);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.08, 0.34), new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x581c87, emissiveIntensity: 0.55, metalness: 0.55, roughness: 0.25 }));
  wing.position.z = 0.15;
  const engine = new THREE.PointLight(0x22d3ee, 8, 6);
  engine.position.set(0, 0, 0.65);
  drone.add(body, canopy, wing, engine);
  drone.position.set(0, input.targetY, PLAYER_Z);
  scene.add(drone);

  trail = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 18 }, () => drone.position.clone())),
    new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.65 })
  );
  scene.add(trail);
  for (let i = 0; i < 18; i++) trailPositions.push(drone.position.clone());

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
function startMatch() {
  started = true;
  menu.hidden = true;
  hud.hidden = false;
  score = streak = gateNumber = perfectCount = 0;
  gatePoints = perfectBonus = streakBonus = speedBonus = 0;
  remaining = MATCH_SECONDS;
  lastTime = performance.now();
  hintEl.textContent = 'Drag to steer · center hits score more';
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
function judgeGate(gate) {
  gate.done = true;
  gateNumber++;
  const distance = Math.hypot(drone.position.x - gate.x, drone.position.y - gate.y);
  const passed = distance <= gate.radius;
  if (passed) {
    const perfect = distance <= gate.radius * 0.35;
    streak++;
    if (perfect) perfectCount++;
    const base = 100;
    const centerGain = perfect ? 80 : 0;
    const streakGain = Math.min(100, Math.max(0, streak - 1) * 15);
    const speedGain = Math.round(Math.max(0, speed - 8) * 8);
    gatePoints += base;
    perfectBonus += centerGain;
    streakBonus += streakGain;
    speedBonus += speedGain;
    score += base + centerGain + streakGain + speedGain;
    gate.mesh.material.emissiveIntensity = 1.8;
    showToast(`${perfect ? 'PERFECT GATE' : 'GATE'} +${base + centerGain + streakGain + speedGain}`);
    pulse = 0.14;
  } else {
    streak = 0;
    gate.mesh.material.emissiveIntensity = 0.12;
    showToast('GATE MISSED');
    pulse = 0.22;
  }
  gateEl.textContent = `Gate ${gateNumber}`;
  updateBreakdownScore();
}
function pointerPoint(event) {
  const touch = event.changedTouches?.[0] || event.touches?.[0] || event;
  return { x: touch.clientX, y: touch.clientY };
}
function setTargetFromPoint(point) {
  input.targetX = Math.max(-4.8, Math.min(4.8, (point.x / innerWidth - 0.5) * 10));
  input.targetY = Math.max(0.65, Math.min(5.8, (1 - point.y / innerHeight) * 6.2));
}
function onDown(event) {
  if (!started || ended || (event.button !== undefined && event.button > 0)) return;
  event.preventDefault();
  input.active = true;
  input.pointerId = event.touches ? 'touch' : 'mouse';
  setTargetFromPoint(pointerPoint(event));
}
function onMove(event) {
  if (!input.active || ((event.touches || event.changedTouches) && input.pointerId !== 'touch') || (!(event.touches || event.changedTouches) && input.pointerId !== 'mouse')) return;
  event.preventDefault();
  setTargetFromPoint(pointerPoint(event));
}
function onUp() {
  input.active = false;
  input.pointerId = null;
}
function updateInput(dt) {
  let dx = 0, dy = 0;
  if (input.keys.has('ArrowLeft') || input.keys.has('a')) dx -= 1;
  if (input.keys.has('ArrowRight') || input.keys.has('d')) dx += 1;
  if (input.keys.has('ArrowDown') || input.keys.has('s')) dy -= 1;
  if (input.keys.has('ArrowUp') || input.keys.has('w')) dy += 1;
  if (dx || dy) {
    input.targetX = Math.max(-4.8, Math.min(4.8, input.targetX + dx * dt * 5));
    input.targetY = Math.max(0.65, Math.min(5.8, input.targetY + dy * dt * 4));
  }
  drone.position.x += (input.targetX - drone.position.x) * Math.min(1, dt * 7.5);
  drone.position.y += (input.targetY - drone.position.y) * Math.min(1, dt * 7.5);
  drone.rotation.z = -(input.targetX - drone.position.x) * 0.16;
  drone.rotation.x = (input.targetY - drone.position.y) * 0.08;
}
function tick(now) {
  const dt = Math.min(0.033, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  if (started && !ended) {
    remaining = Math.max(0, remaining - dt);
    const sec = Math.ceil(remaining);
    clockEl.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    speed = Math.min(16, 8 + (MATCH_SECONDS - remaining) * 0.075);
    speedEl.textContent = speed.toFixed(1);
    if (remaining <= 0) endMatch();
    updateInput(dt);
    for (const gate of gates) {
      if (gate.done || !gate.mesh) continue;
      gate.z += speed * dt;
      gate.mesh.position.z = gate.z;
      gate.mesh.rotation.z += dt * (0.8 + gate.index * 0.005);
      if (gate.z >= PLAYER_Z) judgeGate(gate);
    }
    for (const light of speedLines) {
      light.position.z += speed * dt * 1.25;
      if (light.position.z > 8) light.position.z -= 138;
    }
    trailPositions.pop();
    trailPositions.unshift(new THREE.Vector3(drone.position.x, drone.position.y, drone.position.z + 0.5));
    trail.geometry.setFromPoints(trailPositions);
  }
  pulse = Math.max(0, pulse - dt);
  const shake = pulse * 0.12;
  camera.position.set(drone.position.x * 0.42 + Math.sin(now * 0.04) * shake, 3.35 + drone.position.y * 0.28 + Math.cos(now * 0.045) * shake, 8.4);
  camera.lookAt(drone.position.x * 0.65, drone.position.y * 0.72, -7);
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
addEventListener('keydown', (event) => input.keys.add(event.key.toLowerCase()));
addEventListener('keyup', (event) => input.keys.delete(event.key.toLowerCase()));
addEventListener('mousedown', onDown);
document.addEventListener('mousemove', onMove);
document.addEventListener('mouseup', onUp);
addEventListener('touchstart', onDown, { passive: false, capture: true });
addEventListener('touchmove', onMove, { passive: false, capture: true });
addEventListener('touchend', onUp, { passive: false, capture: true });
addEventListener('touchcancel', onUp);
document.addEventListener('touchmove', (event) => event.preventDefault(), { passive: false, capture: true });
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
  requestAnimationFrame((now) => { lastTime = now; tick(now); });
} catch (error) {
  boot.error = error.message || String(error);
  $('loader-message').textContent = 'Could not start the course. Reload to try again.';
  window.parent.postMessage({ type: 'neon-drone-error', message: boot.error }, '*');
}

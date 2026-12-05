import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const boot = window.__midnightBowlingBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => {
  boot.stage = stage;
  window.parent.postMessage({ type: 'midnight-bowling-boot', stage }, '*');
};
window.addEventListener('error', (event) => {
  boot.error = event.message || 'Game failed to load';
  window.parent.postMessage({ type: 'midnight-bowling-error', message: boot.error }, '*');
});

const params = new URLSearchParams(location.search);
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 90;
const BALL_RADIUS = 0.17;
const PIN_Z = -18;

const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), streakEl = $('streak'), rackEl = $('rack-label');
const pinsEl = $('pins'), strikesEl = $('strikes'), toastEl = $('toast'), hintEl = $('hint');
const liveBoard = {
  pins: $('live-pins'),
  strike: $('live-strike'),
  pocket: $('live-pocket'),
  streak: $('live-streak'),
  speed: $('live-speed'),
};
const powerFill = document.querySelector('#power-meter i');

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
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const basePins = [
  [0, 0],
  [-0.19, 0.36], [0.19, 0.36],
  [-0.38, 0.72], [0, 0.72], [0.38, 0.72],
  [-0.57, 1.08], [-0.19, 1.08], [0.19, 1.08], [0.57, 1.08],
];
const racks = new Map();
function getRack(index) {
  if (!racks.has(index)) {
    const rng = rngFor(`${seed}:rack:${index}`);
    const layout = basePins.map(([x, z], pinIndex) => ({
      index: pinIndex,
      x: x + (rng() - 0.5) * 0.045,
      z: PIN_Z - z + (rng() - 0.5) * 0.035,
      chain: 0.15 + rng() * 0.6,
      knocked: false,
      fall: 0,
      spin: (rng() - 0.5) * 2,
    }));
    layout.startX = clamp((rng() - 0.5) * 1.45, -0.72, 0.72);
    racks.set(index, layout);
  }
  const layout = racks.get(index).map((pin) => ({ ...pin, knocked: false, fall: 0, mesh: null }));
  layout.startX = racks.get(index).startX;
  return layout;
}

let renderer, scene, camera, ball, ballHoles, laneGlow;
let pins = [], rackIndex = 0, rackStartX = 0, phase = 'menu';
let started = false, ended = false, remaining = MATCH_SECONDS;
let score = 0, streak = 0, strikeCount = 0, pinPoints = 0, strikeBonus = 0, pocketBonus = 0, streakBonus = 0, speedBonus = 0;
let ballT = 0, ballSpeed = 0, activeThrow = null, resetTimer = 0, settleTimer = 0;
let toastTimer = null, pcAim = 0, spaceChargeStart = 0, keyboardPower = 0;
const drag = { active: false, id: null, startX: 0, startY: 0, x: 0, y: 0, lastX: 0, lastT: 0, releaseVX: 0, startedAt: 0 };
let lastTime = performance.now();

function laneTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 512, 0);
  gradient.addColorStop(0, '#5b2f13');
  gradient.addColorStop(0.5, '#b87936');
  gradient.addColorStop(1, '#5b2f13');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 512, 1024);
  for (let x = 0; x < 512; x += 32) {
    ctx.fillStyle = x % 64 === 0 ? '#d99a4c22' : '#32160722';
    ctx.fillRect(x, 0, 2, 1024);
  }
  for (let y = 0; y < 1024; y += 52) {
    ctx.fillStyle = '#ffffff08';
    ctx.fillRect(0, y, 512, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1, 2.4);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
function mesh(geometry, material, x = 0, y = 0, z = 0, parent = scene) {
  const item = new THREE.Mesh(geometry, material);
  item.position.set(x, y, z);
  item.castShadow = item.receiveShadow = true;
  parent.add(item);
  return item;
}
function pinMesh() {
  const group = new THREE.Group();
  const white = new THREE.MeshPhysicalMaterial({ color: 0xf8fafc, roughness: 0.26, metalness: 0.05, clearcoat: 0.65 });
  const red = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.3 });
  const body = mesh(new THREE.CylinderGeometry(0.13, 0.18, 0.72, 18), white, 0, 0.36, 0, group);
  body.scale.x = body.scale.z = 0.82;
  mesh(new THREE.SphereGeometry(0.13, 18, 12), white, 0, 0.72, 0, group);
  mesh(new THREE.CylinderGeometry(0.145, 0.145, 0.08, 18), red, 0, 0.56, 0, group);
  return group;
}
function buildRack() {
  for (const pin of pins) scene.remove(pin.mesh);
  pins = getRack(rackIndex);
  rackStartX = pins.startX || 0;
  for (const pin of pins) {
    pin.mesh = pinMesh();
    pin.mesh.position.set(pin.x, 0, pin.z);
    scene.add(pin.mesh);
  }
  rackEl.textContent = `Rack ${rackIndex + 1}`;
  pinsEl.textContent = '10';
}

function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('app').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x020617);
  scene.fog = new THREE.FogExp2(0x020617, 0.026);
  camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.08, 80);
  camera.position.set(0, 3.4, 5.2);

  scene.add(new THREE.HemisphereLight(0xcbd5e1, 0x020617, 1.2));
  const key = new THREE.DirectionalLight(0xfef3c7, 2.3);
  key.position.set(-3, 7, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  scene.add(key);
  const gold = new THREE.PointLight(0xf59e0b, 30, 28);
  gold.position.set(-3.4, 3.2, -8);
  scene.add(gold);
  const cyan = new THREE.PointLight(0x22d3ee, 34, 30);
  cyan.position.set(3.4, 2.8, -10);
  scene.add(cyan);

  const lane = mesh(
    new THREE.BoxGeometry(2.15, 0.14, 24),
    new THREE.MeshPhysicalMaterial({ map: laneTexture(), roughness: 0.34, metalness: 0.02, clearcoat: 0.9, clearcoatRoughness: 0.18 }),
    0, -0.07, -10.5
  );
  lane.receiveShadow = false;
  laneGlow = mesh(new THREE.BoxGeometry(2.18, 0.015, 24), new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.08 }), 0, 0.008, -10.5);
  const gutterMat = new THREE.MeshPhysicalMaterial({ color: 0x111827, roughness: 0.32, metalness: 0.4, clearcoat: 0.45 });
  mesh(new THREE.BoxGeometry(0.34, 0.13, 24), gutterMat, -1.25, -0.01, -10.5);
  mesh(new THREE.BoxGeometry(0.34, 0.13, 24), gutterMat, 1.25, -0.01, -10.5);
  mesh(new THREE.BoxGeometry(8, 0.12, 24), new THREE.MeshStandardMaterial({ color: 0x080d18, roughness: 0.76 }), 0, -0.14, -10.5);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.62, metalness: 0.12 });
  mesh(new THREE.BoxGeometry(0.3, 6.2, 28), wallMat, -3.9, 3, -10.5);
  mesh(new THREE.BoxGeometry(0.3, 6.2, 28), wallMat, 3.9, 3, -10.5);
  mesh(new THREE.BoxGeometry(8.2, 6.2, 0.32), wallMat, 0, 3, -22.7);
  mesh(new THREE.BoxGeometry(8.2, 0.22, 28), new THREE.MeshStandardMaterial({ color: 0x070b14, roughness: 0.7 }), 0, 6.1, -10.5);
  for (let i = 0; i < 9; i++) {
    const z = -i * 2.8 + 1.2;
    mesh(new THREE.BoxGeometry(0.08, 0.08, 1.35), new THREE.MeshBasicMaterial({ color: i % 2 ? 0x22d3ee : 0xf59e0b }), -3.72, 4.6, z);
    mesh(new THREE.BoxGeometry(0.08, 0.08, 1.35), new THREE.MeshBasicMaterial({ color: i % 2 ? 0xf59e0b : 0x22d3ee }), 3.72, 4.6, z);
  }
  for (let i = 0; i < 7; i++) {
    const arrow = mesh(new THREE.ConeGeometry(0.09, 0.42, 3), new THREE.MeshBasicMaterial({ color: 0x111827 }), (i - 3) * 0.25, 0.015, -6.2 - Math.abs(i - 3) * 0.18);
    arrow.rotation.x = Math.PI / 2;
    arrow.rotation.z = Math.PI;
  }
  for (let i = 0; i < 12; i++) {
    mesh(new THREE.SphereGeometry(0.035, 12, 8), new THREE.MeshBasicMaterial({ color: i % 2 ? 0xfbbf24 : 0x67e8f9 }), -3.65 + (i % 4) * 2.43, 5.7, -2 - Math.floor(i / 4) * 6);
  }

  ball = new THREE.Group();
  const ballCore = mesh(
    new THREE.SphereGeometry(BALL_RADIUS, 30, 20),
    new THREE.MeshPhysicalMaterial({ color: 0x312e81, roughness: 0.16, metalness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08 }),
    0, 0, 0,
    ball
  );
  ballCore.castShadow = true;
  ballHoles = new THREE.Group();
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x020617 });
  mesh(new THREE.SphereGeometry(0.028, 10, 8), holeMat, -0.045, 0.12, 0.13, ballHoles);
  mesh(new THREE.SphereGeometry(0.028, 10, 8), holeMat, 0.045, 0.12, 0.13, ballHoles);
  mesh(new THREE.SphereGeometry(0.026, 10, 8), holeMat, 0, 0.07, 0.15, ballHoles);
  ball.add(ballHoles);
  ball.position.set(0, BALL_RADIUS, -0.55);
  scene.add(ball);

  buildRack();
  setBoot('scene');
  loader.hidden = true;
  menu.hidden = false;
  boot.ready = true;
  window.parent.postMessage({ type: 'midnight-bowling-ready' }, '*');
}

function updateScore() {
  scoreEl.textContent = String(score);
  streakEl.textContent = `Streak ×${streak}`;
  strikesEl.textContent = `Strikes ${strikeCount}`;
  pinsEl.textContent = String(pins.filter((pin) => !pin.knocked).length);
  liveBoard.pins.textContent = String(pinPoints);
  liveBoard.strike.textContent = String(strikeBonus);
  liveBoard.pocket.textContent = String(pocketBonus);
  liveBoard.streak.textContent = String(streakBonus);
  liveBoard.speed.textContent = String(speedBonus);
  window.parent.postMessage({ type: 'midnight-bowling-progress', score, seed }, '*');
}
function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 950);
}
function resetBall() {
  ball.position.set(rackStartX, BALL_RADIUS, -0.55);
  ball.rotation.set(0, 0, 0);
  activeThrow = null;
  ballT = 0;
  phase = 'aim';
  powerFill.style.height = '0%';
  $('power-label').textContent = 'SWIPE UP TO BOWL';
}
function startMatch() {
  started = true;
  ended = false;
  menu.hidden = true;
  hud.hidden = false;
  score = streak = strikeCount = rackIndex = 0;
  pinPoints = strikeBonus = pocketBonus = streakBonus = speedBonus = 0;
  remaining = MATCH_SECONDS;
  buildRack();
  resetBall();
  lastTime = performance.now();
  hintEl.textContent = 'Swipe up to bowl · aim for the pocket beside the head pin';
  updateScore();
  window.parent.postMessage({ type: 'midnight-bowling-started', seed }, '*');
}
function endMatch() {
  if (ended) return;
  ended = true;
  phase = 'ended';
  hud.hidden = true;
  result.hidden = false;
  $('final-score').textContent = String(score);
  $('breakdown').innerHTML = `
    <div class="score-row"><span>Pin points</span><b>${pinPoints}</b></div>
    <div class="score-row"><span>Strike bonus</span><b>${strikeBonus}</b></div>
    <div class="score-row"><span>Pocket bonus</span><b>${pocketBonus}</b></div>
    <div class="score-row"><span>Streak bonus</span><b>${streakBonus}</b></div>
    <div class="score-row"><span>Release speed</span><b>${speedBonus}</b></div>
    <div class="score-row final"><span>Total score</span><b>${score}</b></div>`;
  window.parent.postMessage({ type: 'midnight-bowling-gameover', score, seed }, '*');
}

function trajectoryX(t, aim, curve, startX = 0) {
  return startX + aim * (1 - Math.exp(-t * 1.45)) + curve * 0.22 * t * t;
}
function xAtPinDeck(aim, curve, speed, startX = 0) {
  return trajectoryX((Math.abs(PIN_Z) - 0.55) / speed, aim, curve, startX);
}
function resolveThrow() {
  const { aim, curve, power, releaseMs, startX } = activeThrow;
  const deckX = xAtPinDeck(aim, curve, ballSpeed, startX);
  const gutter = Math.abs(deckX) > 1.12;
  const centerQuality = gutter ? 0 : clamp(1 - Math.abs(deckX - 0.14) / 0.58, 0, 1);
  const powerQuality = clamp(1 - Math.abs(power - 0.78) / 0.5, 0, 1);
  let knocked = 0;
  for (const pin of pins) {
    let minDistance = Infinity;
    for (let t = 0; t < 2.4; t += 0.025) {
      const z = -0.55 - ballSpeed * t;
      if (z < pin.z - 0.5 || z > pin.z + 0.5) continue;
      minDistance = Math.min(minDistance, Math.hypot(trajectoryX(t, aim, curve, startX) - pin.x, 0));
    }
    const direct = minDistance < 0.38;
    const chain = !gutter && minDistance < 1.25 && centerQuality * 0.68 + powerQuality * 0.28 + pin.chain * 0.65 > 1.08;
    pin.knocked = !gutter && (direct || chain);
    if (pin.knocked) {
      knocked++;
      pin.fall = 0.001;
      pin.dir = Math.sign(pin.x - deckX) || (pin.index % 2 ? -1 : 1);
    }
  }
  const pocket = centerQuality > 0.82 && !gutter;
  const quick = Math.round(clamp(75 - releaseMs * 0.055, 0, 75));
  const pinsGain = knocked * 80;
  const strikeGain = knocked === 10 ? 250 : 0;
  const pocketGain = pocket && knocked >= 8 ? 60 : 0;
  const goodRack = knocked >= 8;
  streak = goodRack ? streak + 1 : 0;
  if (knocked === 10) strikeCount++;
  const streakGain = goodRack ? Math.min(150, Math.max(0, streak - 1) * 25) : 0;
  const quickGain = knocked >= 6 ? quick : 0;
  const total = pinsGain + strikeGain + pocketGain + streakGain + quickGain;
  pinPoints += pinsGain;
  strikeBonus += strikeGain;
  pocketBonus += pocketGain;
  streakBonus += streakGain;
  speedBonus += quickGain;
  score += total;
  showToast(gutter ? 'GUTTER BALL' : knocked === 10 ? `STRIKE +${total}` : `${knocked} PINS +${total}`);
  updateScore();
  settleTimer = 1.35;
  phase = 'settle';
}
function throwBall(power, aim, curve, releaseMs) {
  if (phase !== 'aim' || ended) return;
  activeThrow = { power, aim, curve, releaseMs, startX: rackStartX, resolved: false };
  ballSpeed = 8.5 + power * 9.5;
  ballT = 0;
  phase = 'rolling';
  $('power-label').textContent = 'BALL AWAY';
}
function beginDrag(point, id = 'pointer') {
  if (phase !== 'aim' || drag.active) return;
  drag.active = true;
  drag.id = id;
  drag.startX = drag.x = drag.lastX = point.clientX;
  drag.startY = drag.y = point.clientY;
  drag.lastT = drag.startedAt = performance.now();
  drag.releaseVX = 0;
}
function moveDrag(point) {
  if (!drag.active) return;
  const now = performance.now();
  const dt = Math.max(16, now - drag.lastT);
  drag.releaseVX = drag.releaseVX * 0.65 + ((point.clientX - drag.lastX) / dt) * 0.35;
  drag.lastX = point.clientX;
  drag.lastT = now;
  drag.x = point.clientX;
  drag.y = point.clientY;
  const power = clamp((drag.startY - drag.y) / (innerHeight * 0.42), 0, 1);
  const aim = clamp((drag.x - drag.startX) / (innerWidth * 0.25), -1.25, 1.25);
  powerFill.style.height = `${power * 100}%`;
  ball.position.x = rackStartX + aim * 0.28;
}
function releaseDrag() {
  if (!drag.active) return;
  drag.active = false;
  const releaseMs = performance.now() - drag.startedAt;
  const upwardDistance = drag.startY - drag.y;
  if (upwardDistance <= 18) {
    powerFill.style.height = '0%';
    resetBall();
    return;
  }
  const power = clamp(upwardDistance / (innerHeight * 0.42), 0.16, 1);
  const aim = clamp((drag.x - drag.startX) / (innerWidth * 0.25), -1.25, 1.25);
  const curve = clamp(drag.releaseVX * 0.58, -1, 1);
  powerFill.style.height = '0%';
  throwBall(power, aim, curve, releaseMs);
}

function bindInput() {
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    beginDrag(event, event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => { if (drag.id === event.pointerId) { event.preventDefault(); moveDrag(event); } });
  canvas.addEventListener('pointerup', (event) => { if (drag.id === event.pointerId) releaseDrag(); });
  canvas.addEventListener('pointercancel', releaseDrag);
  canvas.addEventListener('touchstart', (event) => { event.preventDefault(); const touch = event.changedTouches[0]; beginDrag(touch, `touch-${touch.identifier}`); }, { passive: false });
  canvas.addEventListener('touchmove', (event) => {
    const touch = [...event.changedTouches].find((item) => `touch-${item.identifier}` === drag.id);
    if (touch) { event.preventDefault(); moveDrag(touch); }
  }, { passive: false });
  canvas.addEventListener('touchend', (event) => {
    if ([...event.changedTouches].some((item) => `touch-${item.identifier}` === drag.id)) releaseDrag();
  });
  canvas.addEventListener('touchcancel', releaseDrag);
}
function updateKeyboard(dt) {
  if (phase !== 'aim') return;
  if (keys.has('arrowleft') || keys.has('a')) pcAim -= dt * 1.8;
  if (keys.has('arrowright') || keys.has('d')) pcAim += dt * 1.8;
  pcAim = clamp(pcAim, -1.25, 1.25);
  ball.position.x = rackStartX + pcAim * 0.28;
  if (spaceChargeStart) {
    keyboardPower = clamp((performance.now() - spaceChargeStart) / 700, 0.16, 1);
    powerFill.style.height = `${keyboardPower * 100}%`;
  }
}
const keys = new Set();
addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  keys.add(key);
  if (key === ' ' && !spaceChargeStart && phase === 'aim') spaceChargeStart = performance.now();
});
addEventListener('keyup', (event) => {
  const key = event.key.toLowerCase();
  keys.delete(key);
  if (key === ' ' && spaceChargeStart) {
    const held = performance.now() - spaceChargeStart;
    powerFill.style.height = '0%';
    throwBall(keyboardPower, pcAim, 0, held);
    spaceChargeStart = 0;
    keyboardPower = 0;
  }
});

function animatePins(dt) {
  for (const pin of pins) {
    if (!pin.knocked || !pin.mesh || pin.fall <= 0) continue;
    pin.fall += dt;
    const t = Math.min(1, pin.fall / 0.72);
    pin.mesh.rotation.z = pin.dir * t * 1.65;
    pin.mesh.rotation.x = pin.spin * t * 0.42;
    pin.mesh.position.x += pin.dir * dt * (1.1 - t * 0.45);
    pin.mesh.position.z -= dt * 0.5;
    pin.mesh.position.y = Math.max(0, Math.sin(t * Math.PI) * 0.08);
  }
}
function tick(now) {
  const dt = Math.min(0.033, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  if (started && !ended) {
    remaining = Math.max(0, remaining - dt);
    const sec = Math.ceil(remaining);
    clockEl.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    if (remaining <= 0) endMatch();
    updateKeyboard(dt);
    if (phase === 'rolling' && activeThrow) {
      ballT += dt;
      ball.position.x = trajectoryX(ballT, activeThrow.aim, activeThrow.curve, activeThrow.startX);
      ball.position.z = -0.55 - ballSpeed * ballT;
      const gutter = Math.abs(ball.position.x) > 1.08;
      ball.position.y = gutter ? 0.06 : BALL_RADIUS;
      ball.rotation.x -= ballSpeed * dt / BALL_RADIUS;
      ball.rotation.z += activeThrow.curve * dt * 2;
      if (!activeThrow.resolved && ball.position.z <= PIN_Z - 0.45) {
        activeThrow.resolved = true;
        resolveThrow();
      }
    } else if (phase === 'settle') {
      settleTimer -= dt;
      if (settleTimer <= 0) {
        rackIndex++;
        buildRack();
        resetBall();
      }
    }
  }
  animatePins(dt);
  const focusZ = phase === 'rolling' || phase === 'settle' ? ball.position.z : -0.55;
  camera.position.x += ((ball.position.x * 0.28) - camera.position.x) * dt * 2.2;
  camera.position.y += ((phase === 'aim' ? 3.4 : 2.7) - camera.position.y) * dt * 1.8;
  camera.position.z += ((focusZ + 5.9) - camera.position.z) * dt * 2.1;
  camera.lookAt(ball.position.x * 0.45, 0.45, Math.min(-8, focusZ - 6));
  laneGlow.material.opacity = 0.06 + Math.sin(now * 0.003) * 0.025;
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

$('start').addEventListener('click', startMatch);
function sendContinue() {
  window.parent.postMessage({ type: 'midnight-bowling-continue', seed }, '*');
}
$('continue').addEventListener('click', sendContinue);
$('continue').addEventListener('pointerup', sendContinue);
$('continue').addEventListener('touchend', (event) => { event.preventDefault(); sendContinue(); }, { passive: false });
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
  bindInput();
  requestAnimationFrame((now) => { lastTime = now; tick(now); });
} catch (error) {
  boot.error = error.message || String(error);
  $('loader-message').textContent = 'Could not open the lanes. Reload to try again.';
  window.parent.postMessage({ type: 'midnight-bowling-error', message: boot.error }, '*');
}

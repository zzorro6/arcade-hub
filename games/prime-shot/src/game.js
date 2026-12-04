import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const boot = window.__primeShotBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => {
  boot.stage = stage;
  window.parent.postMessage({ type: 'prime-shot-boot', stage }, '*');
};
window.addEventListener('error', (event) => {
  boot.error = event.message || 'Game failed to load';
  window.parent.postMessage({ type: 'prime-shot-error', message: boot.error }, '*');
});

const params = new URLSearchParams(location.search);
const arcadeMode = params.get('arcade') === '1';
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 90;
const GRAVITY = 18;
const BALL_RADIUS = 0.22;
const RIM_RADIUS = 0.46;

const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), streakEl = $('streak'), shotEl = $('shot-label');
const windArrowEl = $('wind-arrow'), windValueEl = $('wind-value'), rackEl = $('rack-label');
const powerEl = $('power'), powerFill = powerEl.querySelector('span'), toastEl = $('toast'), hintEl = $('hint');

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
const rackRng = rngFor(`${seed}:racks`);
const windRng = rngFor(`${seed}:wind`);

const RACKS = [
  { name: 'Free throw', points: 100, playerX: 0, hoopX: 0, hoopZ: -7.2 },
  { name: 'Left wing', points: 140, playerX: -2.5, hoopX: 0.9, hoopZ: -8.4 },
  { name: 'Right wing', points: 140, playerX: 2.5, hoopX: -0.9, hoopZ: -8.4 },
  { name: 'Top of the key', points: 180, playerX: 0, hoopX: 0, hoopZ: -10.2 },
  { name: 'Deep corner', points: 240, playerX: -3.7, hoopX: 1.8, hoopZ: -10.8 },
  { name: 'Logo shot', points: 320, playerX: 0, hoopX: 0, hoopZ: -13.2 },
];
const racks = RACKS.map((rack) => ({ ...rack, jitter: (rackRng() - 0.5) * 0.7 }));
for (let i = racks.length - 1; i > 0; i--) {
  const j = Math.floor(rackRng() * (i + 1));
  [racks[i], racks[j]] = [racks[j], racks[i]];
}

let renderer, scene, camera, ball, hoopGroup, aimLine;
let started = false, ended = false, dragging = false, ballLive = false;
let dragStart = null, dragNow = null;
let score = 0, shotNumber = 0, streak = 0;
let shotPoints = 0, swishBonus = 0, bankBonus = 0, streakBonus = 0;
let remaining = MATCH_SECONDS, currentRack = racks[0], wind = 0;
let velocity = new THREE.Vector3();
let shotTouched = { rim: false, board: false, ground: false };
let lastTime = performance.now(), toastTimer = null;

function roundedBox(width, height, depth, color, x, y, z, opacity = 1) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.08, transparent: opacity < 1, opacity })
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function makeTextSprite(text, color = '#ffffff') {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.font = '900 64px Arial';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.shadowColor = '#000'; ctx.shadowBlur = 18;
  ctx.fillText(text, 256, 80);
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true }));
  sprite.scale.set(5, 1.6, 1);
  return sprite;
}

function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  $('app').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07101f);
  scene.fog = new THREE.Fog(0x07101f, 15, 48);
  camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.1, 100);

  scene.add(new THREE.HemisphereLight(0xbad7ff, 0x111827, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.8);
  key.position.set(-4, 10, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  scene.add(key);
  const glow = new THREE.PointLight(0x38bdf8, 30, 18);
  glow.position.set(0, 5, -8);
  scene.add(glow);

  const court = new THREE.Mesh(
    new THREE.BoxGeometry(10.8, 0.18, 19),
    new THREE.MeshStandardMaterial({ color: 0x18243d, roughness: 0.38, metalness: 0.12 })
  );
  court.position.set(0, -0.1, -5.5);
  court.receiveShadow = true;
  scene.add(court);

  const lane = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.02, 6.4), new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.42 }));
  lane.position.set(0, 0.01, -8.2);
  scene.add(lane);
  for (const z of [1.2, -2.2, -7.2, -13.2]) {
    const line = new THREE.Mesh(new THREE.BoxGeometry(10.5, 0.025, 0.06), new THREE.MeshBasicMaterial({ color: 0x93c5fd }));
    line.position.set(0, 0.04, z);
    scene.add(line);
  }
  const center = new THREE.Mesh(new THREE.RingGeometry(1.4, 1.47, 48), new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide }));
  center.rotation.x = -Math.PI / 2;
  center.position.set(0, 0.055, -5.8);
  scene.add(center);

  // Arena walls, LEDs, and crowd silhouettes.
  roundedBox(14, 0.25, 1, 0x0f172a, 0, 0.15, -16.4);
  roundedBox(14, 0.18, 1, 0x38bdf8, 0, 1.4, -16.55, 0.85);
  for (let i = 0; i < 22; i++) {
    const x = -6.2 + i * 0.58;
    roundedBox(0.32, 0.6 + (i % 3) * 0.16, 0.3, [0x1e40af, 0x334155, 0x7c2d12][i % 3], x, 0.7, -15.7 + (i % 2) * 0.35);
  }
  const title = makeTextSprite('PRIME SHOT', '#fbbf24');
  title.position.set(0, 5.3, -15.8);
  scene.add(title);

  hoopGroup = new THREE.Group();
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(RIM_RADIUS, 0.035, 14, 48),
    new THREE.MeshStandardMaterial({ color: 0xf97316, metalness: 0.75, roughness: 0.22 })
  );
  rim.rotation.x = Math.PI / 2;
  hoopGroup.add(rim);
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 1.15, 0.08),
    new THREE.MeshPhysicalMaterial({ color: 0xdbeafe, roughness: 0.18, metalness: 0.05, transparent: true, opacity: 0.52 })
  );
  board.position.set(0, 0.45, -0.48);
  hoopGroup.add(board);
  const square = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.47, 4), new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
  square.rotation.z = Math.PI / 4;
  square.position.set(0, 0.35, -0.43);
  hoopGroup.add(square);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 3.1, 16), new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.28 }));
  pole.position.set(0, -1.45, -0.75);
  hoopGroup.add(pole);
  scene.add(hoopGroup);

  ball = new THREE.Mesh(
    new THREE.SphereGeometry(BALL_RADIUS, 32, 20),
    new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.48, metalness: 0.08 })
  );
  ball.castShadow = true;
  scene.add(ball);
  const seams = new THREE.Mesh(new THREE.TorusGeometry(BALL_RADIUS * 1.01, 0.007, 8, 40), new THREE.MeshBasicMaterial({ color: 0x3f1602 }));
  ball.add(seams);

  aimLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 24 }, () => new THREE.Vector3())),
    new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.9 })
  );
  scene.add(aimLine);

  setBoot('scene');
  loader.hidden = true;
  menu.hidden = false;
  boot.ready = true;
  window.parent.postMessage({ type: 'prime-shot-ready' }, '*');
}

function resetShot() {
  currentRack = racks[shotNumber % racks.length];
  wind = (windRng() - 0.5) * (shotNumber < 2 ? 1.4 : 3.2);
  shotTouched = { rim: false, board: false, ground: false };
  ballLive = false;
  velocity.set(0, 0, 0);
  ball.position.set(currentRack.playerX, 1.15, 1.1);
  hoopGroup.position.set(currentRack.hoopX + currentRack.jitter, 3.05, currentRack.hoopZ);
  shotEl.textContent = `Shot ${shotNumber + 1}`;
  rackEl.textContent = `${currentRack.name} · ${currentRack.points} pts`;
  windValueEl.textContent = Math.abs(wind).toFixed(1);
  windArrowEl.textContent = Math.abs(wind) < 0.35 ? '·' : wind > 0 ? '→' : '←';
  updateCamera(0);
  aimLine.visible = false;
}

function launchVelocity() {
  const dx = dragNow.x - dragStart.x;
  const dy = dragNow.y - dragStart.y;
  const power = Math.min(1, Math.max(0.16, dy / (innerHeight * 0.34)));
  const hoop = hoopGroup.position;
  const targetDistance = Math.hypot(hoop.x - ball.position.x, hoop.z - ball.position.z);
  const distanceScale = 0.68 + power * 0.5;
  const lateralAim = -dx / Math.max(1, innerWidth) * 7.5;
  const flight = 1.15 + power * 0.32;
  const vz = -(targetDistance * distanceScale) / flight;
  const vx = ((hoop.x - ball.position.x) / targetDistance) * Math.abs(vz) + lateralAim;
  const vy = (hoop.y - ball.position.y + 0.5 * GRAVITY * flight * flight) / flight;
  return new THREE.Vector3(vx, vy, vz);
}

function updateAimLine() {
  if (!dragging || ballLive) return;
  const v = launchVelocity();
  const points = [];
  const p = ball.position.clone();
  const step = 0.075;
  for (let i = 0; i < 24; i++) {
    const t = i * step;
    points.push(new THREE.Vector3(
      p.x + v.x * t + 0.5 * wind * t * t,
      p.y + v.y * t - 0.5 * GRAVITY * t * t,
      p.z + v.z * t
    ));
  }
  aimLine.geometry.setFromPoints(points);
  aimLine.visible = true;
}

function startMatch() {
  started = true;
  menu.hidden = true;
  hud.hidden = false;
  score = shotNumber = streak = 0;
  shotPoints = swishBonus = bankBonus = streakBonus = 0;
  remaining = MATCH_SECONDS;
  scoreEl.textContent = '0';
  updateBreakdownScore();
  resetShot();
  hintEl.textContent = 'Pull back and release to shoot · Drag sideways to aim';
  lastTime = performance.now();
  window.parent.postMessage({ type: 'prime-shot-started', seed }, '*');
}

function updateBreakdownScore() {
  scoreEl.textContent = String(score);
  streakEl.textContent = `Streak ×${streak}`;
  window.parent.postMessage({ type: 'prime-shot-progress', score, seed }, '*');
}

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 950);
}

function finishShot(made) {
  if (!ballLive) return;
  ballLive = false;
  shotNumber++;
  if (made) {
    streak++;
    const banked = shotTouched.board;
    const swish = !shotTouched.rim && !banked;
    const streakGain = Math.min(100, Math.max(0, streak - 1) * 25);
    const gained = currentRack.points + (swish ? 50 : 0) + (banked ? 25 : 0) + streakGain;
    shotPoints += currentRack.points;
    swishBonus += swish ? 50 : 0;
    bankBonus += banked ? 25 : 0;
    streakBonus += streakGain;
    score += gained;
    showToast(`${swish ? 'SWISH' : banked ? 'BANK SHOT' : 'BUCKET'} +${gained}`);
  } else {
    streak = 0;
    showToast('MISS');
  }
  updateBreakdownScore();
  if (remaining > 0) setTimeout(() => { if (!ended) resetShot(); }, made ? 850 : 650);
}

function endMatch() {
  if (ended) return;
  ended = true;
  hud.hidden = true;
  menu.hidden = true;
  result.hidden = false;
  $('final-score').textContent = String(score);
  $('breakdown').innerHTML = `
    <div class="score-row"><span>Shot points</span><b>${shotPoints}</b></div>
    <div class="score-row"><span>Swish bonus</span><b>${swishBonus}</b></div>
    <div class="score-row"><span>Bank bonus</span><b>${bankBonus}</b></div>
    <div class="score-row"><span>Streak bonus</span><b>${streakBonus}</b></div>
    <div class="score-row final"><span>Total score</span><b>${score}</b></div>`;
  window.parent.postMessage({ type: 'prime-shot-gameover', score, seed }, '*');
}

function updateBall(dt) {
  const previous = ball.position.clone();
  velocity.y -= GRAVITY * dt;
  velocity.x += wind * dt;
  ball.position.addScaledVector(velocity, dt);
  ball.rotation.x -= velocity.z * dt * 2.2;
  ball.rotation.z += velocity.x * dt * 2.2;

  const hoop = hoopGroup.position;
  const dx = ball.position.x - hoop.x;
  const dz = ball.position.z - hoop.z;
  const radial = Math.hypot(dx, dz);

  if (velocity.y < 0 && previous.y > hoop.y && ball.position.y <= hoop.y && radial < RIM_RADIUS * 0.68) {
    finishShot(true);
    return;
  }
  if (Math.abs(ball.position.y - hoop.y) < 0.17 && radial > RIM_RADIUS * 0.76 && radial < RIM_RADIUS * 1.22) {
    shotTouched.rim = true;
    const n = new THREE.Vector3(dx, 0, dz).normalize();
    velocity.addScaledVector(n, Math.max(1.4, -velocity.dot(n) * 1.55));
    velocity.y *= -0.58;
  }
  const boardZ = hoop.z - 0.48;
  if (velocity.z < 0 && previous.z > boardZ && ball.position.z <= boardZ && Math.abs(dx) < 1 && ball.position.y > hoop.y - 0.2 && ball.position.y < hoop.y + 1.05) {
    shotTouched.board = true;
    ball.position.z = boardZ;
    velocity.z *= -0.58;
    velocity.x *= 0.9;
  }
  if (ball.position.y < BALL_RADIUS) {
    shotTouched.ground = true;
    ball.position.y = BALL_RADIUS;
    if (velocity.y < 0) velocity.y *= -0.34;
    velocity.x *= 0.88;
    velocity.z *= 0.88;
    if (Math.abs(velocity.y) < 0.7 || ball.position.z > 2 || ball.position.z < -17) finishShot(false);
  }
  if (ball.position.z < -18 || Math.abs(ball.position.x) > 8 || ball.position.y < -3) finishShot(false);
}

function updateCamera(dt) {
  const target = ballLive
    ? new THREE.Vector3(ball.position.x * 0.55, 3.2 + ball.position.y * 0.18, ball.position.z + 7.4)
    : new THREE.Vector3(currentRack.playerX * 0.7, 3.4, 7.4);
  if (dt === 0) camera.position.copy(target);
  else camera.position.lerp(target, Math.min(1, dt * 3.2));
  const look = ballLive ? ball.position : hoopGroup.position;
  camera.lookAt(look.x, Math.max(1.8, look.y), look.z - 0.35);
}

function tick(now) {
  const dt = Math.min(0.033, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  if (started && !ended) {
    remaining = Math.max(0, remaining - dt);
    const sec = Math.ceil(remaining);
    clockEl.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    clockEl.parentElement.style.borderColor = remaining < 10 ? '#fb7185aa' : '#ffffff22';
    if (remaining <= 0) {
      if (ballLive) {
        ballLive = false;
      }
      endMatch();
    }
    if (ballLive) updateBall(dt);
  }
  if (dragging) updateAimLine();
  updateCamera(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

function pointerPoint(event) {
  const touch = event.changedTouches?.[0] || event.touches?.[0] || event;
  return { x: touch.clientX, y: touch.clientY };
}
function onDown(event) {
  if (!started || ended || ballLive || dragging) return;
  event.preventDefault();
  dragging = true;
  dragStart = dragNow = pointerPoint(event);
  powerEl.classList.add('active');
}
function onMove(event) {
  if (!dragging) return;
  event.preventDefault();
  dragNow = pointerPoint(event);
  const power = Math.min(1, Math.max(0, (dragNow.y - dragStart.y) / (innerHeight * 0.34)));
  powerFill.style.width = `${Math.round(power * 100)}%`;
}
function onUp(event) {
  if (!dragging) return;
  event.preventDefault();
  dragNow = pointerPoint(event);
  dragging = false;
  powerEl.classList.remove('active');
  aimLine.visible = false;
  const distance = Math.hypot(dragNow.x - dragStart.x, dragNow.y - dragStart.y);
  if (distance < 18 || dragNow.y <= dragStart.y) return;
  velocity = launchVelocity();
  ballLive = true;
  hintEl.textContent = '';
}

$('start').addEventListener('click', startMatch);
$('continue').addEventListener('click', () => window.parent.postMessage({ type: 'prime-shot-continue', seed }, '*'));
addEventListener('mousedown', onDown);
addEventListener('mousemove', onMove);
addEventListener('mouseup', onUp);
addEventListener('touchstart', onDown, { passive: false });
addEventListener('touchmove', onMove, { passive: false });
addEventListener('touchend', onUp, { passive: false });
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
  resetShot();
  requestAnimationFrame((now) => { lastTime = now; tick(now); });
} catch (error) {
  boot.error = error.message || String(error);
  $('loader-message').textContent = 'Could not start the arena. Reload to try again.';
  window.parent.postMessage({ type: 'prime-shot-error', message: boot.error }, '*');
}

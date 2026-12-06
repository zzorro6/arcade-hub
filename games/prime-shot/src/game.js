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
const rackEl = $('rack-label'), rackPointsEl = $('rack-points'), speedEl = $('speed-bonus');
const powerEl = $('power'), powerMarker = powerEl.querySelector('.marker'), toastEl = $('toast'), hintEl = $('hint');
const powerZones = {
  redLeft: powerEl.querySelector('.red.left'),
  yellowLeft: powerEl.querySelector('.yellow.left'),
  green: powerEl.querySelector('.green'),
  yellowRight: powerEl.querySelector('.yellow.right'),
  redRight: powerEl.querySelector('.red.right'),
};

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

let renderer, scene, camera, ball, hoopGroup, aimLine, ballTrail;
const crowdFans = [];
const trailPositions = [];
let started = false, ended = false, dragging = false, ballLive = false, shotReady = false;
let dragStart = null, dragNow = null, dragStartedAt = 0, dragPower = 0, activePointerId = null, peakPull = 0;
let score = 0, shotNumber = 0, streak = 0;
let shotPoints = 0, swishBonus = 0, streakBonus = 0, speedBonus = 0, lastSpeedGain = 0;
let remaining = MATCH_SECONDS, currentRack = racks[0];
let velocity = new THREE.Vector3();
let shotPlan = null;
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

function makeFan(color, skin, phase) {
  const fan = new THREE.Group();
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(0.26, 0.38, 0.24),
    new THREE.MeshStandardMaterial({ color, roughness: 0.72 })
  );
  torso.position.y = 0.16;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.105, 10, 8),
    new THREE.MeshStandardMaterial({ color: skin, roughness: 0.65 })
  );
  head.position.y = 0.43;
  torso.castShadow = head.castShadow = true;
  fan.add(torso, head);
  fan.userData.baseY = 0;
  fan.userData.phase = phase;
  return fan;
}

function makeTextPlane(text, color = '#ffffff', width = 2, height = 0.7) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.font = '900 76px Arial';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 18;
  ctx.fillText(text, 256, 80);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true })
  );
  return mesh;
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
  bindSurfaceInput(renderer.domElement);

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
  for (const side of [-1, 1]) {
    const spot = new THREE.SpotLight(side < 0 ? 0x67e8f9 : 0xfbbf24, 260, 28, Math.PI / 5, 0.45, 1.4);
    spot.position.set(side * 6.4, 12.5, -3);
    spot.target.position.set(0, 0, -7.5);
    scene.add(spot, spot.target);
  }

  const court = new THREE.Mesh(
    new THREE.BoxGeometry(10.8, 0.18, 19),
    new THREE.MeshPhysicalMaterial({ color: 0x18243d, roughness: 0.24, metalness: 0.08, clearcoat: 0.7, clearcoatRoughness: 0.28 })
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
  for (const x of [-5.15, 5.15]) {
    const border = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 18.6), new THREE.MeshBasicMaterial({ color: 0xfbbf24 }));
    border.position.set(x, 0.05, -5.5);
    scene.add(border);
  }
  const logo = makeTextPlane('PS', '#f8fafc', 2.2, 0.75);
  logo.rotation.x = -Math.PI / 2;
  logo.position.set(0, 0.08, -5.8);
  scene.add(logo);

  // Arena bowl, LEDs, railings, ceiling trusses, and animated crowd.
  roundedBox(14, 0.25, 1, 0x0f172a, 0, 0.15, -16.4);
  roundedBox(14, 0.18, 1, 0x38bdf8, 0, 1.4, -16.55, 0.85);
  for (let row = 0; row < 3; row++) {
    const y = 1.45 + row * 0.42;
    const z = -15.6 - row * 0.22;
    roundedBox(12.8, 0.16, 0.28, 0x172554, 0, y - 0.26, z);
    for (let seat = 0; seat < 24; seat++) {
      const fan = makeFan(
        [0x38bdf8, 0xf97316, 0x64748b, 0xfacc15, 0x1e40af][(seat + row) % 5],
        [0xf8c8a4, 0xd69b6d, 0x8d5524, 0x5c3836][(seat + row) % 4],
        seat * 0.67 + row * 1.4
      );
      fan.position.set(-6.1 + seat * 0.53, y, z + (seat % 2) * 0.08);
      fan.userData.baseY = fan.position.y;
      crowdFans.push(fan);
      scene.add(fan);
    }
  }
  for (const side of [-1, 1]) {
    for (let row = 0; row < 5; row++) {
      const x = side * (6.05 + row * 0.46);
      const y = 0.28 + row * 0.34;
      roundedBox(0.38, 0.2, 12.5, row % 2 ? 0x101b35 : 0x172554, x, y, -7.4);
      for (let seat = 0; seat < 15; seat++) {
        const fan = makeFan(
          [0x38bdf8, 0xf97316, 0x64748b, 0xfacc15][(seat + row) % 4],
          [0xf8c8a4, 0xd69b6d, 0x8d5524, 0x5c3836][(seat + row * 2) % 4],
          seat * 0.71 + row * 1.9 + side
        );
        fan.position.set(x, y + 0.22, -12.9 + seat * 0.78);
        fan.userData.baseY = fan.position.y;
        crowdFans.push(fan);
        scene.add(fan);
      }
    }
    roundedBox(0.16, 0.18, 12.7, side < 0 ? 0x38bdf8 : 0xf59e0b, side * 5.85, 0.42, -7.4, 0.9);
    roundedBox(0.08, 0.08, 12.7, 0xf8fafc, side * 5.78, 1.72, -7.4, 0.75);
  }
  for (const z of [-13.8, -9.5, -5.2, -0.9]) {
    roundedBox(13.8, 0.12, 0.16, 0x26364f, 0, 12.8, z, 0.85);
  }
  for (const x of [-4.8, 0, 4.8]) {
    roundedBox(0.14, 0.14, 16, 0x1e293b, x, 12.75, -7.4, 0.8);
  }
  const scoreboard = roundedBox(4.8, 1.45, 0.18, 0x020617, 0, 4.35, -16.15, 0.96);
  scoreboard.castShadow = false;
  const boardText = makeTextPlane('PRIME  SHOT', '#fbbf24', 4.2, 1);
  boardText.position.set(0, 4.38, -16.04);
  scene.add(boardText);
  for (const x of [-4.9, 4.9]) {
    roundedBox(0.22, 4.8, 0.16, x < 0 ? 0x38bdf8 : 0xf59e0b, x, 2.7, -16.1, 0.85);
  }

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
  const frame = new THREE.Mesh(new THREE.BoxGeometry(1.95, 1.3, 0.05), new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.55, roughness: 0.25 }));
  frame.position.set(0, 0.45, -0.53);
  hoopGroup.add(frame);
  const netMaterial = new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.75 });
  const netPoints = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const b = ((i + 0.5) / 10) * Math.PI * 2;
    netPoints.push(new THREE.Vector3(Math.cos(a) * RIM_RADIUS * 0.92, -0.02, Math.sin(a) * RIM_RADIUS * 0.92));
    netPoints.push(new THREE.Vector3(Math.cos(b) * RIM_RADIUS * 0.48, -0.62, Math.sin(b) * RIM_RADIUS * 0.48));
  }
  hoopGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(netPoints), netMaterial));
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
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0x7c2d12, emissiveIntensity: 0.42, roughness: 0.4, metalness: 0.08 })
  );
  ball.castShadow = true;
  scene.add(ball);
  const seams = new THREE.Mesh(new THREE.TorusGeometry(BALL_RADIUS * 1.01, 0.007, 8, 40), new THREE.MeshBasicMaterial({ color: 0x3f1602 }));
  ball.add(seams);
  const outline = new THREE.Mesh(
    new THREE.SphereGeometry(BALL_RADIUS * 1.13, 24, 14),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.18, side: THREE.BackSide })
  );
  ball.add(outline);
  const ballGlow = new THREE.PointLight(0xf59e0b, 5, 5);
  ball.add(ballGlow);

  aimLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 24 }, () => new THREE.Vector3())),
    new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.9 })
  );
  scene.add(aimLine);
  ballTrail = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 18 }, () => new THREE.Vector3())),
    new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.55 })
  );
  scene.add(ballTrail);

  setBoot('scene');
  loader.hidden = true;
  menu.hidden = false;
  boot.ready = true;
  window.parent.postMessage({ type: 'prime-shot-ready' }, '*');
}

function resetShot() {
  shotReady = false;
  currentRack = racks[shotNumber % racks.length];
  shotTouched = { rim: false, board: false, ground: false };
  shotPlan = null;
  ballLive = false;
  ball.visible = true;
  velocity.set(0, 0, 0);
  ball.position.set(currentRack.playerX, 1.15, 1.1);
  trailPositions.length = 0;
  for (let i = 0; i < 18; i++) trailPositions.push(ball.position.clone());
  hoopGroup.position.set(currentRack.hoopX + currentRack.jitter, 3.05, currentRack.hoopZ);
  renderShotWindow();
  shotEl.textContent = `Shot ${shotNumber + 1}`;
  rackEl.textContent = currentRack.name;
  rackPointsEl.textContent = `${currentRack.points}`;
  updateCamera(0);
  aimLine.visible = false;
  shotReady = true;
}

function shotWindow(rack = currentRack) {
  const distance = Math.hypot(rack.hoopX + rack.jitter - rack.playerX, rack.hoopZ - 1.1);
  const distanceT = Math.min(1, Math.max(0, (distance - 7.8) / 6.7));
  const difficultyT = Math.min(1, Math.max(0, (rack.points - 100) / 220));
  const center = 0.52 + distanceT * 0.2;
  const green = 0.04 - difficultyT * 0.01;
  const yellow = 0.06 - difficultyT * 0.02;
  return {
    center,
    green,
    yellow,
    perfectMin: center - green / 2,
    perfectMax: center + green / 2,
    nearMin: center - green / 2 - yellow,
    nearMax: center + green / 2 + yellow,
  };
}

function renderShotWindow() {
  const window = shotWindow();
  powerZones.redLeft.style.left = '0%';
  powerZones.redLeft.style.width = `${window.nearMin * 100}%`;
  powerZones.yellowLeft.style.left = `${window.nearMin * 100}%`;
  powerZones.yellowLeft.style.width = `${window.yellow * 100}%`;
  powerZones.green.style.left = `${window.perfectMin * 100}%`;
  powerZones.green.style.width = `${window.green * 100}%`;
  powerZones.yellowRight.style.left = `${window.perfectMax * 100}%`;
  powerZones.yellowRight.style.width = `${window.yellow * 100}%`;
  powerZones.redRight.style.left = `${window.nearMax * 100}%`;
  powerZones.redRight.style.width = `${(1 - window.nearMax) * 100}%`;
}

function shotQuality(power, rack = currentRack) {
  const window = shotWindow(rack);
  if (power >= window.perfectMin && power <= window.perfectMax) return 'perfect';
  if (power >= window.nearMin && power <= window.nearMax) return 'near';
  return 'miss';
}

function plannedShot(power) {
  const quality = shotQuality(power);
  const side = shotNumber % 2 === 0 ? 1 : -1;
  if (quality === 'perfect') return { quality, trick: 'swish', errorX: 0, errorZ: 0 };
  if (quality === 'near') {
    const trick = power < shotWindow().center ? 'rim' : 'board';
    return trick === 'board'
      ? { quality, trick, errorX: 0, errorZ: -0.48, targetY: 0.48 }
      : { quality, trick, errorX: 0, errorZ: RIM_RADIUS * 0.95, targetY: 0.02 };
  }
  return { quality, trick: 'miss', errorX: side * (RIM_RADIUS * 1.8 + Math.abs(power - 0.62) * 0.65), errorZ: power < 0.43 ? 0.7 : -0.55, targetY: 0 };
}

function launchVelocity(plan = plannedShot(dragPower)) {
  const hoop = hoopGroup.position;
  const target = new THREE.Vector3(hoop.x + plan.errorX, hoop.y + (plan.targetY || 0), hoop.z + plan.errorZ);
  const targetDistance = Math.hypot(target.x - ball.position.x, target.z - ball.position.z);
  const flight = 1.08 + targetDistance * 0.035;
  const vx = (target.x - ball.position.x) / flight;
  const vz = (target.z - ball.position.z) / flight;
  const vy = (target.y - ball.position.y + 0.5 * GRAVITY * flight * flight) / flight;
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
      p.x + v.x * t,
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
  shotPoints = swishBonus = streakBonus = speedBonus = lastSpeedGain = 0;
  speedEl.textContent = 'Last shot speed +0';
  remaining = MATCH_SECONDS;
  scoreEl.textContent = '0';
  updateBreakdownScore();
  resetShot();
  hintEl.textContent = 'Swipe up · Low yellow rims in · High yellow banks in';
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
  shotReady = false;
  shotNumber++;
  if (made) {
    streak++;
    const swish = !shotTouched.rim && !shotTouched.board;
    const streakGain = Math.min(100, Math.max(0, streak - 1) * 25);
    const speedGain = Math.max(0, Math.min(75, Math.round(75 - (shotPlan?.elapsedMs || 0) / 18)));
    lastSpeedGain = speedGain;
    speedEl.textContent = `Last shot speed +${speedGain}`;
    const gained = currentRack.points + (swish ? 50 : 0) + streakGain + speedGain;
    shotPoints += currentRack.points;
    swishBonus += swish ? 50 : 0;
    streakBonus += streakGain;
    speedBonus += speedGain;
    score += gained;
    showToast(`${swish ? 'PERFECT' : shotPlan?.trick === 'board' ? 'BANK' : 'RIM'} +${gained} · SPEED +${speedGain}`);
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
    <div class="score-row"><span>Perfect bonus</span><b>${swishBonus}</b></div>
    <div class="score-row"><span>Streak bonus</span><b>${streakBonus}</b></div>
    <div class="score-row"><span>Speed bonus</span><b>${speedBonus}</b></div>
    <div class="score-row final"><span>Total score</span><b>${score}</b></div>`;
  window.parent.postMessage({ type: 'prime-shot-gameover', score, seed }, '*');
}

function updateBall(dt) {
  const previous = ball.position.clone();
  velocity.y -= GRAVITY * dt;
  ball.position.addScaledVector(velocity, dt);
  ball.rotation.x -= velocity.z * dt * 2.2;
  ball.rotation.z += velocity.x * dt * 2.2;
  trailPositions.pop();
  trailPositions.unshift(ball.position.clone());
  ballTrail.geometry.setFromPoints(trailPositions);

  const hoop = hoopGroup.position;
  const dx = ball.position.x - hoop.x;
  const dz = ball.position.z - hoop.z;
  const radial = Math.hypot(dx, dz);

  if (velocity.y < 0 && previous.y > hoop.y && ball.position.y <= hoop.y) {
    if (shotPlan?.quality === 'perfect' && radial < RIM_RADIUS * 0.72) {
      finishShot(true);
      return;
    }
    if (shotPlan?.quality === 'near' && radial < RIM_RADIUS * 1.45) {
      if (shotPlan.trick === 'board') shotTouched.board = true;
      else shotTouched.rim = true;
      finishShot(true);
      return;
    }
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
    if (shotPlan?.trick === 'board') {
      ball.position.set(hoop.x + dx * 0.25, hoop.y + 0.12, hoop.z + 0.08);
      velocity.set(-dx * 1.5, -4.2, -0.35);
    } else {
      velocity.z *= -0.58;
      velocity.x *= 0.9;
    }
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
    : new THREE.Vector3(currentRack.playerX * 0.7, 3.15, 8.2);
  if (dt === 0) camera.position.copy(target);
  else camera.position.lerp(target, Math.min(1, dt * 3.2));
  const look = ballLive
    ? ball.position
    : new THREE.Vector3(
        (ball.position.x + hoopGroup.position.x) * 0.5,
        2.15,
        (ball.position.z + hoopGroup.position.z) * 0.5
      );
  camera.lookAt(look.x, look.y, look.z - 0.35);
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
  if (dragging) {
    updateDragPower();
    updateAimLine();
  }
  for (const fan of crowdFans) {
    fan.position.y = fan.userData.baseY + Math.sin(now * 0.004 + fan.userData.phase) * 0.025;
  }
  updateCamera(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

function pointerPoint(event) {
  const touch = event.changedTouches?.[0] || event.touches?.[0] || event;
  return { x: touch.clientX, y: touch.clientY };
}
function updateDragPower() {
  peakPull = Math.max(peakPull, dragStart.y - dragNow.y);
  dragPower = Math.min(1, Math.max(0, peakPull) / Math.max(1, innerHeight * 0.34));
  powerMarker.style.left = `${dragPower * 100}%`;
}

function inputType(event) {
  return event.touches || event.changedTouches ? 'touch' : 'mouse';
}

function onDown(event) {
  const type = inputType(event);
  if (!started || ended || ballLive || !shotReady || dragging || (type === 'mouse' && event.button > 0)) return;
  event.preventDefault();
  dragging = true;
  activePointerId = type;
  dragStart = dragNow = pointerPoint(event);
  dragStartedAt = performance.now();
  peakPull = 0;
  dragPower = 0;
  powerMarker.style.left = '0%';
  powerEl.classList.add('active');
}
function onMove(event) {
  if (!dragging || inputType(event) !== activePointerId) return;
  event.preventDefault();
  dragNow = pointerPoint(event);
  dragNow.y = Math.min(dragNow.y, dragStart.y);
  updateDragPower();
}
function onUp(event) {
  if (!dragging || inputType(event) !== activePointerId) return;
  event.preventDefault();
  activePointerId = null;
  dragNow = pointerPoint(event);
  dragNow.y = Math.min(dragNow.y, dragStart.y);
  updateDragPower();
  dragging = false;
  powerEl.classList.remove('active');
  aimLine.visible = false;
  if (peakPull < 14) return;
  shotPlan = { ...plannedShot(dragPower), elapsedMs: performance.now() - dragStartedAt };
  velocity = launchVelocity(shotPlan);
  ballLive = true;
  hintEl.textContent = '';
}
function onCancel() {
  activePointerId = null;
  dragging = false;
  powerEl.classList.remove('active');
  aimLine.visible = false;
}

function sendContinue() {
  window.parent.postMessage({ type: 'prime-shot-continue', seed }, '*');
}
$('start').addEventListener('click', startMatch);
$('continue').addEventListener('click', sendContinue);
$('continue').addEventListener('pointerup', sendContinue);
$('continue').addEventListener('touchend', (event) => {
  event.preventDefault();
  sendContinue();
}, { passive: false });
addEventListener('mousedown', onDown);
addEventListener('mousemove', onMove);
addEventListener('mouseup', onUp);
addEventListener('touchstart', onDown, { passive: false, capture: true });
addEventListener('touchmove', onMove, { passive: false, capture: true });
addEventListener('touchend', onUp, { passive: false, capture: true });
addEventListener('touchcancel', onCancel, { capture: true });
document.addEventListener('touchmove', (event) => event.preventDefault(), { passive: false, capture: true });
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
function bindSurfaceInput(surface) {
  surface.style.touchAction = 'none';
  surface.addEventListener('touchstart', onDown, { passive: false });
  surface.addEventListener('touchmove', onMove, { passive: false });
  surface.addEventListener('touchend', onUp, { passive: false });
  surface.addEventListener('touchcancel', onCancel);
  surface.addEventListener('mousedown', onDown);
}
document.addEventListener('mousemove', onMove);
document.addEventListener('mouseup', onUp);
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

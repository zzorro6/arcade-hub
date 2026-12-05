import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const boot = window.__velocityRunBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => { boot.stage = stage; window.parent.postMessage({ type: 'velocity-run-boot', stage }, '*'); };
window.addEventListener('error', (event) => { boot.error = event.message || 'Game failed to load'; window.parent.postMessage({ type: 'velocity-run-error', message: boot.error }, '*'); });
const params = new URLSearchParams(location.search);
const seed = params.get('seed') || 'practice';
const MATCH_SECONDS = 300;
const LANES = [-2.15, 0, 2.15];
const $ = (id) => document.getElementById(id);
const hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), livesEl = $('lives'), streakEl = $('streak'), speedEl = $('speed'), distanceEl = $('distance'), toastEl = $('toast');
const live = { cores: $('live-cores'), near: $('live-near'), streak: $('live-streak'), speed: $('live-speed') };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function hashSeed(text) { let h = 1779033703 ^ text.length; for (let i = 0; i < text.length; i++) { h = Math.imul(h ^ text.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); } return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^= h >>> 16) >>> 0; }; }
const rngFor = (text) => { const next = hashSeed(text); return () => next() / 4294967296; };

let renderer, scene, camera, player, shield;
let started = false, ended = false, remaining = MATCH_SECONDS, score = 0, distance = 0, lives = 3, streak = 0, cores = 0, nearMisses = 0, speedBonus = 0;
let laneIndex = 1, targetLane = 1, playerY = 0, verticalVelocity = 0, sliding = false, slideUntil = 0, invulnerableUntil = 0;
let speed = 18, eventIndex = 0, nextEventDistance = 35, lastTime = performance.now(), toastTimer = null, lastProgressSent = 0;
const objects = [], tunnelParts = [], materials = {};
function mesh(geometry, material, x = 0, y = 0, z = 0, parent = scene) { const item = new THREE.Mesh(geometry, material); item.position.set(x, y, z); item.castShadow = item.receiveShadow = true; parent.add(item); return item; }
function buildScene() {
  setBoot('renderer');
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.2; renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('app').appendChild(renderer.domElement);
  scene = new THREE.Scene(); scene.background = new THREE.Color(0x020617); scene.fog = new THREE.FogExp2(0x020617, 0.032);
  camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.1, 140); camera.position.set(0, 3.0, 6.3); camera.lookAt(0, 1.15, -12);
  scene.add(new THREE.HemisphereLight(0xa5f3fc, 0x020617, 1.35));
  const cyan = new THREE.PointLight(0x22d3ee, 28, 28); cyan.position.set(-4, 4, -8); scene.add(cyan);
  const magenta = new THREE.PointLight(0xf0abfc, 24, 30); magenta.position.set(4, 5, -14); scene.add(magenta);
  materials.floor = new THREE.MeshPhysicalMaterial({ color: 0x0f172a, roughness: 0.24, metalness: 0.32, clearcoat: 0.7 });
  materials.cyan = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  materials.magenta = new THREE.MeshBasicMaterial({ color: 0xf0abfc });
  materials.gold = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  materials.red = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  materials.dark = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5, metalness: 0.35 });
  mesh(new THREE.BoxGeometry(8, 0.22, 150), materials.floor, 0, -0.12, -65);
  for (const x of LANES) mesh(new THREE.BoxGeometry(0.035, 0.025, 150), materials.cyan, x, 0.025, -65);
  mesh(new THREE.BoxGeometry(0.22, 2.4, 150), materials.dark, -3.8, 1.05, -65); mesh(new THREE.BoxGeometry(0.22, 2.4, 150), materials.dark, 3.8, 1.05, -65);
  for (let i = 0; i < 24; i++) {
    const part = new THREE.Group(); part.position.z = -i * 7; scene.add(part); tunnelParts.push(part);
    mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09), i % 2 ? materials.magenta : materials.cyan, -3.65, 2.7, 0, part);
    mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09), i % 2 ? materials.cyan : materials.magenta, 3.65, 2.7, 0, part);
    mesh(new THREE.BoxGeometry(0.08, 0.08, 3.2), materials.dark, -3.7, 1.4, -2.4, part);
    mesh(new THREE.BoxGeometry(0.08, 0.08, 3.2), materials.dark, 3.7, 1.4, -2.4, part);
  }
  player = new THREE.Group(); scene.add(player);
  mesh(new THREE.CapsuleGeometry(0.32, 0.72, 6, 18), new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, roughness: 0.18, metalness: 0.18, clearcoat: 0.9 }), 0, 0.82, 0, player);
  shield = mesh(new THREE.TorusGeometry(0.55, 0.025, 8, 40), new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.45 }), 0, 0.84, 0, player); shield.rotation.x = Math.PI / 2;
  setBoot('scene'); loader.hidden = true; menu.hidden = false; boot.ready = true; window.parent.postMessage({ type: 'velocity-run-ready' }, '*');
}
function eventSpec(index) {
  const rng = rngFor(`${seed}:event:${index}`);
  const lanes = [0, 1, 2], type = rng();
  const primary = Math.floor(rng() * 3); lanes.splice(primary, 1);
  return { type, lanes, primary, pickupLane: Math.floor(rng() * 3), offset: rng() * 4, hard: index > 18, phase: rng() * 10 };
}
function addObstacle(kind, lane, z) {
  const x = LANES[lane]; let item;
  if (kind === 'block') item = mesh(new THREE.BoxGeometry(1.55, 2.2, 0.75), materials.red, x, 1.1, z);
  else if (kind === 'jump') item = mesh(new THREE.BoxGeometry(1.7, 0.62, 0.45), materials.magenta, x, 0.55, z);
  else item = mesh(new THREE.BoxGeometry(1.75, 0.16, 0.45), materials.gold, x, 1.55, z);
  objects.push({ kind, lane, mesh: item, scored: false, hit: false });
}
function addCore(lane, z, y = 0.85) { const item = mesh(new THREE.OctahedronGeometry(0.28, 0), materials.gold, LANES[lane], y, z); objects.push({ kind: 'core', lane, mesh: item, scored: false, hit: false }); }
function spawnEvent() {
  const spec = eventSpec(eventIndex++); const baseZ = -112 - spec.offset;
  if (spec.type < 0.34) { addObstacle('block', spec.lanes[0], baseZ); addObstacle('jump', spec.lanes[1], baseZ - 3.5); }
  else if (spec.type < 0.67) { addObstacle('slide', spec.primary, baseZ); addObstacle('block', spec.hard ? spec.lanes[0] : spec.primary === 0 ? 2 : 0, baseZ - 4); }
  else { addObstacle('jump', spec.primary, baseZ); addObstacle('slide', spec.hard ? spec.lanes[0] : spec.primary === 1 ? 2 : 1, baseZ - 5); }
  for (let i = 0; i < 3; i++) addCore(spec.pickupLane, baseZ - 2 - i * 1.35, i === 1 ? 1.15 : 0.85);
}
function showToast(text) { toastEl.textContent = text; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 800); }
function updateScore(send = true) {
  scoreEl.textContent = String(score); livesEl.textContent = '◆'.repeat(lives) + '◇'.repeat(3 - lives); streakEl.textContent = `Streak ×${streak}`; speedEl.textContent = `Speed ×${(speed / 18).toFixed(1)}`; distanceEl.textContent = `${Math.floor(distance)}m`;
  live.cores.textContent = String(cores); live.near.textContent = String(nearMisses); live.streak.textContent = String(Math.min(150, streak * 8)); live.speed.textContent = String(speedBonus);
  if (send && performance.now() - lastProgressSent > 500) { lastProgressSent = performance.now(); window.parent.postMessage({ type: 'velocity-run-progress', score, seed }, '*'); }
}
function startMatch() { started = true; menu.hidden = true; hud.hidden = false; score = distance = streak = cores = nearMisses = speedBonus = 0; lives = 3; laneIndex = targetLane = 1; speed = 18; eventIndex = 0; nextEventDistance = 35; remaining = MATCH_SECONDS; lastTime = performance.now(); updateScore(false); window.parent.postMessage({ type: 'velocity-run-started', seed }, '*'); }
function endMatch(reason = 'Run complete') { if (ended) return; ended = true; hud.hidden = true; result.hidden = false; $('final-score').textContent = String(score); $('breakdown').innerHTML = `<div class="score-row"><span>Distance</span><b>${Math.floor(distance)}</b></div><div class="score-row"><span>Energy cores</span><b>${cores * 60}</b></div><div class="score-row"><span>Near misses</span><b>${nearMisses * 45}</b></div><div class="score-row"><span>Speed bonus</span><b>${speedBonus}</b></div><div class="score-row"><span>Result</span><b>${reason}</b></div><div class="score-row final"><span>Total score</span><b>${score}</b></div>`; window.parent.postMessage({ type: 'velocity-run-gameover', score, seed }, '*'); }
function crash() { if (performance.now() < invulnerableUntil) return; lives--; streak = 0; invulnerableUntil = performance.now() + 1400; showToast(lives > 0 ? 'CRASH' : 'RUN ENDED'); updateScore(); if (lives <= 0) endMatch('3 crashes'); }
function updatePlayer(dt, now) {
  laneIndex += (targetLane - laneIndex) * dt * 10;
  if (now > slideUntil) sliding = false;
  if (playerY > 0 || verticalVelocity > 0) { playerY += verticalVelocity * dt; verticalVelocity -= 12.5 * dt; if (playerY <= 0) { playerY = 0; verticalVelocity = 0; } }
  player.position.set(LANES[0] + (LANES[2] - LANES[0]) * laneIndex / 2, playerY, 0);
  player.scale.y += ((sliding ? 0.55 : 1) - player.scale.y) * dt * 12;
  shield.material.opacity = now < invulnerableUntil ? 0.9 : 0.28;
}
function updateObjects(dt) {
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i]; obj.mesh.position.z += speed * dt; obj.mesh.rotation.y += obj.kind === 'core' ? dt * 4 : 0;
    if (!obj.hit && Math.abs(obj.mesh.position.z) < 0.8 && obj.lane === targetLane) {
      if (obj.kind === 'core') { obj.hit = true; scene.remove(obj.mesh); objects.splice(i, 1); cores++; streak++; score += 60 + Math.min(150, streak * 8); updateScore(); continue; }
      const safe = obj.kind === 'jump' ? playerY > 0.72 : obj.kind === 'slide' ? sliding : false;
      if (!safe) { obj.hit = true; crash(); }
      else if (!obj.scored && Math.abs(obj.mesh.position.z) < 0.35) { obj.scored = true; nearMisses++; streak++; score += 45 + Math.min(150, streak * 8); showToast('NEAR MISS'); updateScore(); }
    }
    if (obj.mesh.position.z > 8) { scene.remove(obj.mesh); objects.splice(i, 1); }
  }
}
function moveLanes(dir) { targetLane = clamp(targetLane + dir, 0, 2); }
function jump() { if (playerY === 0 && !sliding) verticalVelocity = 5.4; }
function slide() { sliding = true; slideUntil = performance.now() + 720; }
function tick(now) {
  const dt = Math.min(0.04, (now - lastTime) / 1000 || 0.016); lastTime = now;
  if (started && !ended) {
    remaining -= dt; if (remaining <= 0) { endMatch('Time cap reached'); }
    const previousTier = Math.floor(speed / 18);
    speed = Math.min(38, 18 + distance * 0.012); distance += speed * dt; score += Math.round(speed * dt * 2);
    const tier = Math.floor(speed / 18); if (tier > previousTier) { speedBonus += 100; score += 100; showToast(`SPEED ×${(speed / 18).toFixed(1)}`); }
    if (distance >= nextEventDistance) { spawnEvent(); nextEventDistance += 32 + Math.max(0, 12 - eventIndex * 0.15); }
    updatePlayer(dt, now); updateObjects(dt); updateScore();
  }
  for (const part of tunnelParts) { part.position.z += speed * dt; if (part.position.z > 8) part.position.z -= 168; }
  player.rotation.z = (LANES[0] + (LANES[2] - LANES[0]) * laneIndex / 2 - player.position.x) * -0.18;
  camera.position.x += (player.position.x * 0.28 - camera.position.x) * dt * 4; camera.lookAt(player.position.x * 0.35, 1.1, -13);
  renderer.render(scene, camera); requestAnimationFrame(tick);
}
function bindInput() {
  const canvas = renderer.domElement; let sx = 0, sy = 0;
  const end = (point) => { const dx = point.clientX - sx, dy = point.clientY - sy; if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 24) dy < 0 ? jump() : slide(); else if (Math.abs(dx) > 18) moveLanes(dx > 0 ? 1 : -1); };
  canvas.addEventListener('touchstart', (e) => { e.preventDefault(); sx = e.changedTouches[0].clientX; sy = e.changedTouches[0].clientY; }, { passive: false });
  canvas.addEventListener('touchend', (e) => { e.preventDefault(); end(e.changedTouches[0]); }, { passive: false });
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; sx = e.clientX; sy = e.clientY; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'touch') end(e); });
  addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'a') moveLanes(-1); else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'd') moveLanes(1); else if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'w' || e.key === ' ') jump(); else if (e.key === 'ArrowDown' || e.key.toLowerCase() === 's') slide(); });
}
$('start').addEventListener('click', startMatch);
function sendContinue() { window.parent.postMessage({ type: 'velocity-run-continue', seed }, '*'); }
$('continue').addEventListener('click', sendContinue); $('continue').addEventListener('pointerup', sendContinue); $('continue').addEventListener('touchend', (e) => { e.preventDefault(); sendContinue(); }, { passive: false });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
window.addEventListener('message', (event) => { if (event.source === window.parent && event.data?.type === 'arcade-score-request') window.parent.postMessage({ type: 'arcade-score-response', requestId: event.data.requestId, score }, '*'); });
try { buildScene(); bindInput(); requestAnimationFrame((now) => { lastTime = now; tick(now); }); } catch (error) { boot.error = error.message || String(error); $('loader-message').textContent = 'Could not generate the course. Reload to try again.'; window.parent.postMessage({ type: 'velocity-run-error', message: boot.error }, '*'); }

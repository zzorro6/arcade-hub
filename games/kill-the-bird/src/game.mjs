import { createGame } from '../vendor/killthebird-engine.mjs';

const boot = window.__killTheBirdBoot = { stage: 'html', ready: false, error: null };
const setBoot = (stage) => {
  boot.stage = stage;
  window.parent.postMessage({ type: 'kill-the-bird-boot', stage }, '*');
};
window.addEventListener('error', (event) => {
  boot.error = event.message || 'Game failed to load';
  window.parent.postMessage({ type: 'kill-the-bird-error', message: boot.error }, '*');
});

const params = new URLSearchParams(location.search);
const seed = params.get('seed') || 'practice';
const $ = (id) => document.getElementById(id);
const app = $('app'), hud = $('hud'), loader = $('loader'), menu = $('menu'), result = $('result');
const clockEl = $('clock'), scoreEl = $('score'), ammoEl = $('ammo'), stateEl = $('state-label');
const reloadEl = $('reload-label'), accuracyEl = $('accuracy'), toastEl = $('toast'), hintEl = $('hint');

function hashSeed(text) {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

let game = null, latestScore = 0, lastProgressAt = 0, finished = false, continueSent = false, toastTimer = null;

function post(type, payload = {}) {
  window.parent.postMessage({ type, seed, ...payload }, '*');
}

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 850);
}

function updateHud(state) {
  const seconds = Math.max(0, Math.ceil(state.timeLeft));
  clockEl.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  ammoEl.textContent = `${state.shells}/${state.maxShells}`;
  reloadEl.textContent = state.reloading ? 'Reloading…' : 'Tap a bird to shoot';
  stateEl.textContent = state.state === 'playing' ? 'Live' : state.state;
  latestScore = state.score;
  scoreEl.textContent = String(state.score);
  if (state.state === 'playing' && performance.now() - lastProgressAt > 350) {
    lastProgressAt = performance.now();
    post('kill-the-bird-progress', { score: state.score });
  }
}

function renderResult(resultData) {
  const accuracy = Math.round((resultData.accuracy || 0) * 100);
  const birdHits = (resultData.hitsByLayer?.near || 0) + (resultData.hitsByLayer?.mid || 0) + (resultData.hitsByLayer?.far || 0);
  $('final-score').textContent = String(resultData.score);
  $('breakdown').innerHTML = `
    <div class="score-row"><span>Near bird hits</span><b>${resultData.hitsByLayer?.near || 0}</b></div>
    <div class="score-row"><span>Mid bird hits</span><b>${resultData.hitsByLayer?.mid || 0}</b></div>
    <div class="score-row"><span>Far bird hits</span><b>${resultData.hitsByLayer?.far || 0}</b></div>
    <div class="score-row"><span>Bonus target hits</span><b>${resultData.hitsByLayer?.bonus || 0}</b></div>
    <div class="score-row"><span>Total bird hits</span><b>${birdHits}</b></div>
    <div class="score-row"><span>Shots fired</span><b>${resultData.shots}</b></div>
    <div class="score-row"><span>Accuracy</span><b>${accuracy}%</b></div>
    <div class="score-row final"><span>Total score</span><b>${resultData.score}</b></div>`;
}

function startMatch() {
  if (!game || game.state !== 'ready') return;
  game.start();
}

function sendContinue() {
  if (continueSent) return;
  continueSent = true;
  post('kill-the-bird-continue');
}

try {
  setBoot('engine');
  game = createGame(app, {
    assetsBaseUrl: './assets/',
    duration: 90,
    shells: 8,
    reloadTime: 1.1,
    difficulty: 'normal',
    seed: hashSeed(seed),
    autoStart: false,
    maxPixelRatio: 2,
    adaptiveQuality: true,
    musicVolume: 0.35,
    sfxVolume: 0.9,
  });
  game.on('state', (state) => {
    if (state === 'ready') {
      loader.hidden = true;
      menu.hidden = false;
      boot.ready = true;
      setBoot('ready');
      post('kill-the-bird-ready');
    }
  });
  game.on('start', () => {
    menu.hidden = true;
    result.hidden = true;
    hud.hidden = false;
    hintEl.textContent = 'Tap birds to shoot · R reloads · far birds are worth more';
    post('kill-the-bird-started');
  });
  game.on('hud', updateHud);
  game.on('shot', (event) => { if (!event.hit) showToast('MISS'); });
  game.on('hit', (event) => showToast(`+${event.points} ${event.target.toUpperCase()}`));
  game.on('reload', () => showToast('RELOADED'));
  game.on('end', (resultData) => {
    finished = true;
    hud.hidden = true;
    menu.hidden = true;
    renderResult(resultData);
    result.hidden = false;
    post('kill-the-bird-gameover', { score: resultData.score });
  });
  game.on('error', (error) => {
    boot.error = error.message;
    $('loader-message').textContent = 'Could not load the hunting grounds. Reload to try again.';
  });
} catch (error) {
  boot.error = error.message || String(error);
  $('loader-message').textContent = 'Could not start WebGL. Reload to try again.';
  post('kill-the-bird-error', { message: boot.error });
}

$('start').addEventListener('click', startMatch);
$('continue').addEventListener('click', sendContinue);
$('continue').addEventListener('pointerup', sendContinue);
window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  if (event.data?.type === 'arcade-score-request') {
    window.parent.postMessage({ type: 'arcade-score-response', requestId: event.data.requestId, score: latestScore }, '*');
  }
});

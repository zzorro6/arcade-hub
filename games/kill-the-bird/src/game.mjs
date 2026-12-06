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
const panLeft = $('pan-left'), panRight = $('pan-right'), touchReload = $('touch-reload');
const coarsePointer = matchMedia('(pointer: coarse)').matches;
const playHint = coarsePointer
  ? 'Tap birds to shoot · hold ‹ › to scan · Reload button reloads'
  : 'Tap birds to shoot · A/D or edge scan · R reloads';
hintEl.textContent = playHint;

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
let shotsFired = 0, hitsCount = 0;
const pointRows = { near: { hits: 0, points: 0 }, mid: { hits: 0, points: 0 }, far: { hits: 0, points: 0 } };
const bonusRows = {};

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
  if (!boot.ready) {
    $('loader-message').textContent = `Loading hunting grounds… ${Math.round((state.loadProgress || 0) * 100)}%`;
  }
  const seconds = Math.max(0, Math.ceil(state.timeLeft));
  clockEl.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  ammoEl.textContent = `${state.shells}/${state.maxShells}`;
  reloadEl.textContent = state.reloading ? 'Reloading…' : 'Tap a bird to shoot';
  stateEl.textContent = state.state === 'playing' ? 'Live' : state.state;
  latestScore = state.score;
  scoreEl.textContent = String(state.score);
  accuracyEl.textContent = `Accuracy ${shotsFired ? Math.round((hitsCount / shotsFired) * 100) : 0}%`;
  if (state.state === 'playing' && performance.now() - lastProgressAt > 350) {
    lastProgressAt = performance.now();
    post('kill-the-bird-progress', { score: state.score });
  }
}

function renderResult(resultData) {
  const accuracy = Math.round((resultData.accuracy || 0) * 100);
  const rows = [
    ['Near birds', `${pointRows.near.hits} hits`, `+${pointRows.near.points}`],
    ['Mid birds', `${pointRows.mid.hits} hits`, `+${pointRows.mid.points}`],
    ['Far birds', `${pointRows.far.hits} hits`, `+${pointRows.far.points}`],
  ];
  for (const [target, row] of Object.entries(bonusRows)) {
    const label = target === 'peekaboo' ? 'Hidden bird' : target[0].toUpperCase() + target.slice(1);
    rows.push([`${label} bonus`, `${row.hits} hits`, `+${row.points}`]);
  }
  if (!Object.keys(bonusRows).length) rows.push(['Bonus targets', '0 hits', '+0']);
  const earned = rows.reduce((sum, row) => sum + Number(row[2].slice(1)), 0);
  $('final-score').textContent = String(resultData.score);
  $('breakdown').innerHTML = `
    <div class="stats-title">How you scored</div>
    ${rows.map(([label, hits, points]) => `<div class="score-row"><span>${label} <small>${hits}</small></span><b>${points}</b></div>`).join('')}
    <div class="stats-title">Run stats</div>
    <div class="score-row"><span>Shots fired</span><b>${resultData.shots}</b></div>
    <div class="score-row"><span>Accuracy</span><b>${accuracy}%</b></div>
    <div class="score-row final"><span>Total score</span><b>${earned}</b></div>`;
}

function resetBreakdown() {
  shotsFired = 0;
  hitsCount = 0;
  for (const row of Object.values(pointRows)) {
    row.hits = 0;
    row.points = 0;
  }
  for (const key of Object.keys(bonusRows)) delete bonusRows[key];
}

function recordHit(event) {
  if (pointRows[event.layer]) {
    pointRows[event.layer].hits++;
    pointRows[event.layer].points += event.points;
    return;
  }
  if (event.layer === 'bonus') {
    bonusRows[event.target] = bonusRows[event.target] || { hits: 0, points: 0 };
    bonusRows[event.target].hits++;
    bonusRows[event.target].points += event.points;
  }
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

function bindPan(button, direction) {
  const start = (event) => {
    event.preventDefault();
    event.stopPropagation();
    button.classList.add('active');
    game?.setPan(direction);
  };
  const stop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    button.classList.remove('active');
    game?.setPan(0);
  };
  button.addEventListener('pointerdown', start);
  button.addEventListener('pointerup', stop);
  button.addEventListener('pointercancel', stop);
  button.addEventListener('pointerleave', stop);
}

bindPan(panLeft, -1);
bindPan(panRight, 1);
touchReload.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  event.stopPropagation();
  game?.reload();
});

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
    maxPixelRatio: 1.5,
    adaptiveQuality: false,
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
    resetBreakdown();
    menu.hidden = true;
    result.hidden = true;
    hud.hidden = false;
    hintEl.textContent = playHint;
    post('kill-the-bird-started');
  });
  game.on('hud', updateHud);
  game.on('shot', (event) => {
    shotsFired++;
    if (!event.hit) showToast('MISS');
  });
  game.on('hit', (event) => {
    hitsCount++;
    recordHit(event);
    showToast(`+${event.points} ${event.target.toUpperCase()}`);
  });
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

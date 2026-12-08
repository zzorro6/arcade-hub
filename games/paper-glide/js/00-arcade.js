// Paper Glide · 00-arcade.js
// Arcade Hub match adapter: deterministic seeding, hub messages, match clock and score breakdowns.
// Loaded right after Three.js and before the world builders, so the seeded stream drives all generation.
'use strict';

/* ---------- match parameters ---------- */
const PPQ = new URLSearchParams(location.search);
const ARCADE = PPQ.get('arcade') === '1';
const MATCH_SEED_STR = PPQ.get('seed') || 'practice';
const MATCH_MS = 120000; // total match window: unlimited throws, best flight counts

function ppHash(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function ppMulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MATCH_SEED = ppHash(MATCH_SEED_STR);
// World generation consumes this fixed stream; per-throw conditions reseed from (seed, throw index)
// so both players always face identical conditions on the same throw number.
function installThrowRng(n) { Math.random = ppMulberry((MATCH_SEED ^ Math.imul(n + 1, 0x9E3779B9)) >>> 0); }
if (ARCADE) Math.random = ppMulberry((MATCH_SEED ^ 0xA5A5A5A5) >>> 0);

/* ---------- hub messaging ---------- */
const PG_PRE = 'paper-glide-';
function pgPost(type, extra) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(Object.assign({ type: PG_PRE + type, seed: MATCH_SEED_STR }, extra || {}), '*');
    }
  } catch (e) {}
}

/* ---------- match state ---------- */
const PG = {
  throws: 0,          // completed throws (also the index of the upcoming throw)
  started: false,     // first launch happened -> match clock runs
  startT: 0,          // performance.now() of first launch
  best: 0,            // best flight score this match
  bestRows: null,     // breakdown rows of the best flight
  over: false,        // match finished, result submitted
};

function pgTimeLeft() { return Math.max(0, MATCH_MS - (performance.now() - PG.startT)); }
function pgUpdateClock() {
  const el = $('clock');
  if (!el) return;
  if (!PG.started) { el.textContent = '2:00'; return; }
  const s = Math.ceil(pgTimeLeft() / 1000);
  el.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/* ---------- score breakdown ---------- */
// S.br buckets mirror every S.style mutation so the rows sum exactly to the flight score.
function pgBreakdown() {
  const air = Math.round(S.air * 10), dist = Math.round(horiz(S.pos));
  return {
    rows: [
      ['Rings flown', S.br.ringsN ? S.br.ringsN + ' hit' : 'none', S.br.rings],
      ['Paper stars', S.br.starsN ? S.br.starsN + ' found' : 'none', S.br.stars],
      ['Stunts & wall rides', S.br.tricksN ? S.br.tricksN + ' done' : 'none', S.br.tricks],
      ['Close calls', S.br.closeN ? S.br.closeN + ' near' : 'none', S.br.close],
      ['Bird hits', S.br.birdsN ? S.br.birdsN + ' hit' : 'none', -S.br.birdsLost],
      ['Air time', S.air.toFixed(1) + ' s', air],
      ['Distance', dist + ' m', dist],
    ],
    total: S.style + air + dist,
  };
}
function pgRenderBreakdown(bd) {
  const el = $('brRows');
  if (!el) return;
  el.innerHTML = bd.rows
    .filter(r => r[2] !== 0 || r[0] === 'Air time' || r[0] === 'Distance')
    .map(r => `<div class="brow"><span>${r[0]}</span><span class="bnote">${r[1]}</span><b>${r[2] >= 0 ? '+' : ''}${r[2]}</b></div>`)
    .join('') + `<div class="brow btot"><span>Flight score</span><span></span><b>${bd.total}</b></div>`;
}

/* ---------- match lifecycle ---------- */
function pgResetSeeding() { if (ARCADE) installThrowRng(PG.throws); } // called by resetThrow before newConditions
function pgThrowStarted() {
  if (!ARCADE || PG.over) return;
  PG.throws++;
  if (!PG.started) { PG.started = true; PG.startT = performance.now(); pgPost('started'); }
}
function pgFlightDone() {
  if (!ARCADE || PG.over) return;
  const bd = pgBreakdown();
  if (bd.total > PG.best) { PG.best = bd.total; PG.bestRows = bd; }
  pgPost('progress', { score: PG.best });
  return bd;
}
function pgMatchOver(keepCard) {
  if (!ARCADE || PG.over) return;
  PG.over = true;
  pgPost('gameover', { score: PG.best });
  // final card: best-flight breakdown + Continue handoff
  if (!keepCard) {
    $('why').textContent = 'Match over';
    $('final').textContent = PG.best.toLocaleString();
    if (PG.bestRows) pgRenderBreakdown(PG.bestRows);
    $('stats2').textContent = '';
    $('starsFound').textContent = '';
    $('sub').textContent = '';
  }
  $('again').hidden = true; $('endBtn').hidden = true;
  $('continueBtn').hidden = false;
  $('result').hidden = false;
}
function pgTick() {
  if (!ARCADE || PG.over || !PG.started) return;
  pgUpdateClock();
  if (pgTimeLeft() <= 0 && S.mode !== 'fly') pgMatchOver();
  // if the clock ran out mid-flight, let that flight land and count it
}
setInterval(pgTick, 250);
document.addEventListener('DOMContentLoaded', () => pgPost('ready'));
if (document.readyState !== 'loading') pgPost('ready');

/* ---------- hub score query ---------- */
addEventListener('message', e => {
  const d = e.data;
  if (!d || d.type !== 'arcade-score-request') return;
  // current best, including the flight in progress
  const live = (typeof S !== 'undefined' && S.mode === 'fly') ? pgBreakdown().total : 0;
  const score = Math.max(PG.best, live);
  try { e.source.postMessage({ type: 'arcade-score-response', requestId: d.requestId, score }, '*'); }
  catch (err) { try { parent.postMessage({ type: 'arcade-score-response', requestId: d.requestId, score }, '*'); } catch (e2) {} }
});

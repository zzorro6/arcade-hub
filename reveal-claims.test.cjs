const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const adminSource = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
const sql = fs.readFileSync(path.join(__dirname, 'reveal-claims.sql'), 'utf8');
const moneySql = fs.readFileSync(path.join(__dirname, 'money-hardening.sql'), 'utf8');
const primeShotSource = fs.readFileSync(path.join(__dirname, 'games', 'prime-shot', 'src', 'game.js'), 'utf8');
const killTheBirdSource = fs.readFileSync(path.join(__dirname, 'games', 'kill-the-bird', 'src', 'game.mjs'), 'utf8');
const paperGlideSource = fs.readFileSync(path.join(__dirname, 'games', 'paper-glide', 'index.html'), 'utf8');
const paperGlideArcadeSource = fs.readFileSync(path.join(__dirname, 'games', 'paper-glide', 'js', '00-arcade.js'), 'utf8');
const paperGlideGameSource = fs.readFileSync(path.join(__dirname, 'games', 'paper-glide', 'js', '09-game.js'), 'utf8');
const killTheBirdEngineSource = fs.readFileSync(path.join(__dirname, 'games', 'kill-the-bird', 'vendor', 'killthebird-engine.mjs'), 'utf8');
const midnightBowlingSource = fs.readFileSync(path.join(__dirname, 'games', 'midnight-bowling', 'src', 'game.js'), 'utf8');
const velocityRunSource = fs.readFileSync(path.join(__dirname, 'games', 'velocity-run', 'railrunner', 'js', 'app.js'), 'utf8');
const velocityRunAudioSource = fs.readFileSync(path.join(__dirname, 'games', 'velocity-run', 'railrunner', 'js', 'audio.js'), 'utf8');
const velocityRunHtmlSource = fs.readFileSync(path.join(__dirname, 'games', 'velocity-run', 'railrunner', 'index.html'), 'utf8');
const velocityRunCssSource = fs.readFileSync(path.join(__dirname, 'games', 'velocity-run', 'railrunner', 'css', 'style.css'), 'utf8');
const velocityRunCoreSource = fs.readFileSync(path.join(__dirname, 'games', 'velocity-run', 'railrunner', 'js', 'core.js'), 'utf8');
const helper = source.slice(source.indexOf('async function requestMatchReveal('), source.indexOf('async function loadLeaderboardForGame('));
test('Street Drift converts the speed readout from km/h to mph', () => {
  const hud = fs.readFileSync(path.join(__dirname, 'games', 'rainline', 'src', 'hud', 'hud.ts'), 'utf8');
  const assignment = hud.match(/speed\.textContent = [^;]+;/)?.[0];
  assert.ok(assignment);
  assert.match(hud, /make\('div', 'label', 'mph'\)/);
  for (const [speedKmh, mph] of [[0, '0'], [1.609344, '1'], [96.56064, '60'], [160.9344, '100'], [28, '17']]) {
    const context = vm.createContext({ speed: { textContent: '' }, view: { speedKmh } });
    vm.runInContext(assignment, context);
    assert.equal(context.speed.textContent, mph);
    assert.equal(context.view.speedKmh, speedKmh);
  }
});

test('shared navigation keeps balance and deposit available across four tabs', () => {
  const nodes = {};
  const authSection = { innerHTML: '' };
  const mainContent = { append: nav => { nodes.nav = nav; } };
  const callbacks = {};
  const context = vm.createContext({
    currentView: 'profile', hubPanel: 'games', currentUser: { cash_balance: 66.05 },
    authSection, mainContent,
    document: {
      body: { classList: { toggle() {} } },
      querySelectorAll: () => [],
      getElementById: id => ({ addEventListener: (type, fn) => { callbacks[id] = fn; } }),
      createElement: () => ({ setAttribute() {}, addEventListener: (type, fn) => { callbacks.nav = fn; } })
    },
    openDepositModal: () => { context.deposited = true; },
    openAuthModal: mode => { context.authMode = mode; },
    render: () => { context.renders = (context.renders || 0) + 1; },
    window: { scrollTo() {} }
  });
  vm.runInContext(source.slice(source.indexOf('function renderNavigationShell()'), source.indexOf('function renderRewardsScreen()')), context);
  context.renderNavigationShell();
  assert.match(authSection.innerHTML, /\$66\.05/);
  assert.match(authSection.innerHTML, /aria-label="Deposit money"/);
  assert.doesNotMatch(authSection.innerHTML, /spin|Log out/);
  assert.equal((nodes.nav.innerHTML.match(/data-tab=/g) || []).length, 4);
  assert.match(nodes.nav.innerHTML, /Results[\s\S]*Play[\s\S]*Rewards[\s\S]*Account/);
  callbacks['header-deposit-btn']();
  assert.equal(context.deposited, true);
  callbacks.nav({ target: { closest: () => ({ dataset: { tab: 'rewards' } }) } });
  assert.equal(context.currentView, 'rewards');
  callbacks.nav({ target: { closest: () => ({ dataset: { tab: 'results' } }) } });
  assert.equal(context.currentView, 'hub');
  assert.equal(context.hubPanel, 'results');
  context.currentUser = null;
  callbacks.nav({ target: { closest: () => ({ dataset: { tab: 'account' } }) } });
  assert.equal(context.authMode, 'login');
});

test('Rewards offers the existing spin and respects eligibility', () => {
  let onClick;
  const context = vm.createContext({
    currentUser: null, mainContent: { innerHTML: '' },
    getSpinInfo: () => ({ ready: false, formattedRemaining: '2h' }),
    document: { getElementById: () => ({ addEventListener: (type, fn) => { onClick = fn; } }) },
    openSpinWheelModal() {}, openAuthModal: mode => { context.authMode = mode; }
  });
  vm.runInContext(source.slice(source.indexOf('function renderRewardsScreen()'), source.indexOf('function updateBalanceDisplay()')), context);
  context.renderRewardsScreen();
  assert.match(context.mainContent.innerHTML, /Sign in to spin/);
  onClick();
  assert.equal(context.authMode, 'login');
  context.currentUser = {};
  context.renderRewardsScreen();
  assert.match(context.mainContent.innerHTML, /Next spin in 2h/);
  assert.match(context.mainContent.innerHTML, /class="btn" disabled/);
});

const matchId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000002';
const receipt = (overrides = {}) => ({ match_id: matchId, player_id: userId, outcome: 'won', payout_amount: 1.7, currency: 'CASH', credited_now: true, ...overrides });

function harness(response, user = { id: userId }) {
  const calls = [];
  const context = vm.createContext({
    currentUser: user,
    supabaseClient: { rpc: async (...args) => { calls.push(args); return typeof response === 'function' ? response(context) : response; } },
  });
  vm.runInContext(helper, context);
  return { context, calls, reveal: context.requestMatchReveal };
}

test('reveal uses only the server claim RPC and returns its receipt', async () => {
  const result = receipt();
  const h = harness({ data: result, error: null });
  assert.equal(await h.reveal(matchId), result);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], 'rpc_reveal_match');
  assert.equal(h.calls[0][1].p_match_id, matchId);
});

test('anonymous users and invalid IDs never reach the claim RPC', async () => {
  const anonymous = harness({}, null);
  await assert.rejects(anonymous.reveal(matchId), /Sign in/);
  assert.equal(anonymous.calls.length, 0);
  const invalid = harness({});
  await assert.rejects(invalid.reveal('not-a-match'), /Invalid match/);
  assert.equal(invalid.calls.length, 0);
});

test('server failures remain retryable without a fabricated receipt', async () => {
  const h = harness({ data: null, error: new Error('Claim unavailable') });
  await assert.rejects(h.reveal(matchId), /Claim unavailable/);
});

test('invalid or mismatched receipts are rejected', async () => {
  for (const fields of [
    { player_id: 'another-player' }, { match_id: 'another-match' }, { outcome: 'pending' },
    { currency: 'USD' }, { payout_amount: -1 }, { payout_amount: 'NaN' }, { payout_amount: null },
  ]) {
    await assert.rejects(harness({ data: receipt(fields) }).reveal(matchId), /Could not read/);
  }
});

test('switching accounts during a request rejects the old receipt', async () => {
  const h = harness((context) => {
    context.currentUser = { id: 'different-user' };
    return { data: receipt() };
  });
  await assert.rejects(h.reveal(matchId), /Could not read/);
});

test('lost and already-revealed outcomes do not trigger client balance writes', async () => {
  for (const result of [receipt({ outcome: 'lost', payout_amount: 0, credited_now: false }), receipt({ already_revealed: true, credited_now: false })]) {
    const h = harness({ data: result });
    assert.equal(await h.reveal(matchId), result);
    assert.equal(h.calls.length, 1);
  }
  assert.doesNotMatch(helper, /cash_balance|coin_balance|\.update\(|localStorage/);
});

test('result text and verification attributes escape untrusted markup', () => {
  const context = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function escapeResultText('), source.indexOf('async function requestMatchReveal(')), context);
  assert.equal(context.escapeResultText('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(context.escapeResultText(null), '');
});

test('normal-match resolution has no automatic settlement RPC calls', () => {
  assert.doesNotMatch(source, /\.rpc\(["']rpc_settle_match["']/);
  assert.match(source, /Your result is ready to reveal/);
  assert.match(source, /!row\.unrevealed && row\.isWin/);
  assert.match(source, /!row\.unrevealed && row\.isLoss/);
});

function watchHarness(latest) {
  const callbacks = [];
  const container = { isConnected: true };
  let reads = 0;
  let refreshes = 0;
  const context = vm.createContext({
    document: { getElementById: () => container }, currentView: 'hub', currentUser: { id: userId },
    MATCH_TIMEOUT_MS: 600000, console,
    setTimeout: (callback) => { callbacks.push(callback); return callbacks.length; }, clearTimeout: () => {},
    supabaseClient: { from: () => ({ select: () => ({ in: async () => { reads++; return { data: latest }; } }) }) },
    loadAndRenderWagers: async () => { refreshes++; },
  });
  vm.runInContext(source.slice(source.indexOf('function matchPlayerStartedAt('), source.indexOf('// Cash tournament entry amounts')), context);
  vm.runInContext(source.slice(source.indexOf("let hubPanel = 'games';"), source.indexOf('function syncHubPanel()')), context);
  vm.runInContext("hubPanel = 'results';", context);
  return { context, container, callbacks, reads: () => reads, refreshes: () => refreshes };
}

const pendingMatch = () => ({ id: matchId, status: 'active', winner_id: null, settled_at: null, player1_id: userId, player2_id: '30000000-0000-4000-8000-000000000003', max_players: 2, created_at: new Date().toISOString() });

test('results watcher reloads when a match finishes without repeated full-page loads', async () => {
  const row = pendingMatch();
  const steady = watchHarness([row]);
  steady.context.startResultsWatch([row], steady.container);
  await steady.callbacks.shift()();
  assert.equal(steady.reads(), 1);
  assert.equal(steady.refreshes(), 0);
  assert.equal(steady.callbacks.length, 1);
  const done = watchHarness([{ ...row, status: 'complete', winner_id: userId }]);
  done.context.startResultsWatch([row], done.container);
  await done.callbacks.shift()();
  assert.equal(done.refreshes(), 1);
});

test('results watcher stops after navigation or cancellation', async () => {
  for (const cancel of [(context) => { context.currentView = 'game'; }, (context) => context.stopResultsWatch()]) {
    const row = pendingMatch();
    const h = watchHarness([row]);
    h.context.startResultsWatch([row], h.container);
    cancel(h.context);
    await h.callbacks.shift()();
    assert.equal(h.reads(), 0);
    assert.equal(h.refreshes(), 0);
  }
});

test('unfilled matches and completed ties refund entries server-side', () => {
  assert.match(source, /refunded_at/);
  assert.match(source, /seats >= \(m\.max_players \|\| 2\)/);
  assert.match(source, /Needs review/);
  assert.match(source, /Pending opponent/);
  assert.match(moneySql, /status LIKE 'fin:%'/);
  const submitBlock = moneySql.slice(moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_submit_match_score'), moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_sweep_match'));
  const sweepBlock = moneySql.slice(moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_sweep_match'), moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_reveal_match'));
  const revealBlock = moneySql.slice(moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_reveal_match'), moneySql.indexOf('CREATE OR REPLACE FUNCTION public.rpc_grant_signup_bonus'));
  assert.doesNotMatch(submitBlock, /_match_refund_all/);
  // Sweep refunds a lone player after ten minutes waiting for an opponent.
  assert.match(sweepBlock, /v_participants < COALESCE\(v_match\.max_players, 2\)/);
  assert.match(sweepBlock, /_match_refund_all/);
  assert.match(sweepBlock, /status = 'cancelled'/);
  // Reveal refunds tied and otherwise unwinnable completed matches.
  assert.match(revealBlock, /v_match\.winner_id IS NULL/);
  assert.match(revealBlock, /_match_refund_all/);
  assert.match(revealBlock, /'refunded', v_entry/);
});

test('paid golf shows a ten-minute timer and submits the latest score on expiry', () => {
  assert.match(source, /submitTimedOutMatch/);
  assert.match(source, /timeoutMs: MATCH_TIMEOUT_MS/);
  assert.match(source, /timeoutMs \|\| MATCH_TIMEOUT_MS\) - Date\.now\(\)/);
  assert.match(source, /submitMatchScore\(state\.matchId, state\.playerSlot, score, true\)/);
  assert.match(source, /play-timer/);
  assert.match(source, /matchPlayerStartedAt\(match, slot\)/);
  assert.match(moneySql, /player1_started_at timestamptz/);
  assert.match(moneySql, /player2_started_at = now\(\)/);
  assert.match(moneySql, /_match_deadlines_expired/);
  assert.match(source, /Do not close or refresh during the match/);
  assert.match(source, /showPlayConfirmation/);
  assert.match(styles, /:not\(\.play-confirm\)/);
  assert.doesNotMatch(source, /\bconfirm\(/);
});

test('Rainline uses seed-selected maps, live scores, and the shared timed submission path', () => {
  assert.match(source, /id: "rainline"/);
  assert.match(source, /title: "Street Drift"/);
  assert.match(source, /mountRainline\(\)/);
  assert.match(source, /games\/rainline\/dist\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(match\.id\)\}/);
  assert.match(source, /rainline-started/);
  assert.match(source, /rainline-progress/);
  assert.match(source, /rainline-continue/);
  assert.match(source, /submitTimedOutMatch\(message, score, false\)/);
  assert.match(source, /finishRainlineAfterContinue/);
  assert.match(source, /Promise\.resolve\(rainlineFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("rainline", cashEntry\)/);
  assert.match(source, /'rainline': rainlineState/);
  assert.match(source, /currentGameId === 'rainline'/);
  assert.match(source, /timeoutMs: RAINLINE_MATCH_TIMEOUT_MS/);
  assert.match(source, /dataset\.lockedSrc = iframe\.src/);
  assert.match(source, /dataset\.lockedSrc = gameUrl/);
  assert.match(source, /new URL\(`games\/rainline\/dist\/index\.html/);
  assert.match(source, /gameFrame\.src = lockedSrc/);
  assert.match(source, /armRainlineBootWatchdog/);
  assert.match(source, /restartRainlineBoot/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /rainline-ready/);
  assert.match(source, /rainline-boot/);
  assert.match(source, /__rainlineBoot/);
  assert.match(moneySql, /'night-shift','pro-golf','prime-shot','midnight-bowling','velocity-run','neon-drone','rainline'/);
  const gameCardsSource = source.match(/const gameCards = \[[\s\S]*?\n\];/)?.[0] || '';
  for (const removedId of ['flappy-race', 'speed-dash', 'avoid-germs', 'geometry-rush', 'color-rush', 'speed-minesweeper', 'neon-drone', 'night-shift']) {
    assert.equal(gameCardsSource.includes(`id: "${removedId}"`), false);
  }
});

test('Prime Shot uses a seeded 90-second paid flow and Continue handoff', () => {
  assert.match(source, /id: "prime-shot"/);
  assert.match(source, /title: "Prime Shot"/);
  assert.match(source, /mountPrimeShot\(\)/);
  assert.match(source, /games\/prime-shot\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(primeShotState\.matchId\)\}/);
  assert.match(source, /latestScore: 0/);
  assert.match(source, /primeShotState\.latestScore = score/);
  assert.match(source, /submitMatchScore\(primeShotState\.matchId, primeShotState\.playerSlot, score, false\)/);
  assert.match(primeShotSource, /rngFor\(`\$\{seed\}:racks`\)/);
  assert.match(primeShotSource, /for \(let i = racks\.length - 1; i > 0; i--\)/);
  assert.match(primeShotSource, /Math\.floor\(rackRng\(\) \* \(i \+ 1\)\)/);
  assert.match(source, /prime-shot-started/);
  assert.match(source, /prime-shot-progress/);
  assert.match(source, /prime-shot-gameover/);
  assert.match(source, /prime-shot-continue/);
  assert.match(primeShotSource, /prime-shot-ready/);
  assert.match(primeShotSource, /__primeShotBoot/);
  assert.match(primeShotSource, /prime-shot-boot/);
  assert.match(primeShotSource, /MATCH_SECONDS = 90/);
  assert.match(primeShotSource, /touchstart/);
  assert.match(primeShotSource, /updateDragPower/);
  assert.match(primeShotSource, /dragStart\.y - dragNow\.y/);
  assert.match(primeShotSource, /shotQuality/);
  assert.match(primeShotSource, /function shotWindow\(rack = currentRack\)/);
  assert.match(primeShotSource, /renderShotWindow\(\)/);
  assert.match(primeShotSource, /shotReady = false/);
  assert.match(primeShotSource, /shotReady = true/);
  assert.match(primeShotSource, /!shotReady/);
  assert.match(source, /prime-shot\/index\.html\?arcade=1&v=9/);
  assert.match(primeShotSource, /distanceT/);
  assert.match(primeShotSource, /difficultyT/);
  assert.match(primeShotSource, /speedBonus/);
  assert.match(source, /finishPrimeShotAfterContinue/);
  assert.match(source, /Promise\.resolve\(primeShotFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("prime-shot", cashEntry\)/);
  assert.match(source, /updatePrimeShotCashUI\(\)/);
  assert.match(source, /'prime-shot': primeShotState/);
  assert.match(source, /currentGameId === 'prime-shot'/);
  assert.match(source, /timeoutMs: PRIME_SHOT_MATCH_TIMEOUT_MS/);
  assert.match(moneySql, /'night-shift','pro-golf','prime-shot','midnight-bowling','velocity-run','neon-drone','rainline'/);
});

test('Kill the Bird uses a seeded 90-second paid flow and Continue handoff', () => {
  assert.match(source, /id: "kill-the-bird"/);
  assert.match(source, /title: "Marsh Hunt"/);
  assert.match(source, /mountKillTheBird\(\)/);
  assert.match(source, /games\/kill-the-bird\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(killTheBirdState\.matchId\)\}/);
  assert.match(source, /latestScore: 0/);
  assert.match(source, /killTheBirdState\.latestScore = score/);
  assert.match(source, /submitMatchScore\(killTheBirdState\.matchId, killTheBirdState\.playerSlot, score, false\)/);
  assert.match(killTheBirdSource, /hashSeed\(seed\)/);
  assert.match(killTheBirdSource, /duration: 90/);
  assert.match(killTheBirdSource, /autoStart: false/);
  assert.match(killTheBirdSource, /maxPixelRatio: 1\.5/);
  assert.match(killTheBirdSource, /adaptiveQuality: false/);
  assert.match(source, /kill-the-bird-started/);
  assert.match(source, /kill-the-bird-progress/);
  assert.match(source, /kill-the-bird-gameover/);
  assert.match(source, /kill-the-bird-continue/);
  assert.match(killTheBirdSource, /kill-the-bird-ready/);
  assert.match(killTheBirdSource, /__killTheBirdBoot/);
  assert.match(killTheBirdSource, /arcade-score-request/);
  assert.match(killTheBirdSource, /Near birds/);
  assert.match(killTheBirdSource, /How you scored/);
  assert.match(killTheBirdSource, /pointRows\.near\.points/);
  assert.match(killTheBirdSource, /bonusRows\[event\.target\]\.points \+= event\.points/);
  assert.match(killTheBirdSource, /bindPan\(panLeft, -1\)/);
  assert.match(killTheBirdSource, /bindPan\(panRight, 1\)/);
  assert.match(killTheBirdSource, /touchReload\.addEventListener\('pointerdown'/);
  assert.match(killTheBirdSource, /shotsFired\+\+/);
  assert.match(killTheBirdSource, /hitsCount\+\+/);
  assert.match(killTheBirdSource, /Accuracy \$\{shotsFired \? Math\.round\(\(hitsCount \/ shotsFired\) \* 100\) : 0\}%/);
  assert.match(killTheBirdSource, /game\?\.setPan\(direction\)/);
  assert.match(killTheBirdSource, /game\?\.reload\(\)/);
  assert.match(killTheBirdEngineSource, /setPan\(/);
  assert.match(killTheBirdEngineSource, /16\/9/);
  assert.match(killTheBirdEngineSource, /prepareDownloads\(\)/);
  assert.doesNotMatch(killTheBirdEngineSource, /ctx\.cameraX - dir/);
  assert.match(source, /finishKillTheBirdAfterContinue/);
  assert.match(source, /Promise\.resolve\(killTheBirdFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("kill-the-bird", cashEntry\)/);
  assert.match(source, /updateKillTheBirdCashUI\(\)/);
  assert.match(source, /'kill-the-bird': killTheBirdState/);
  assert.match(source, /currentGameId === 'kill-the-bird'/);
  assert.match(source, /timeoutMs: KILL_THE_BIRD_MATCH_TIMEOUT_MS/);
  assert.match(adminSource, /'kill-the-bird': 'Marsh Hunt'/);
  assert.match(moneySql, /'prime-shot','kill-the-bird','paper-glide','midnight-bowling'/);
  assert.ok((moneySql.match(/'kill-the-bird'/g) || []).length >= 1);
});

test('Paper Glide uses a seeded throw duel with an exact score breakdown', () => {
  assert.match(source, /id: "paper-glide"/);
  assert.match(source, /title: "Paper Glide"/);
  assert.match(source, /mountPaperGlide\(\)/);
  assert.match(source, /games\/paper-glide\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(paperGlideState\.matchId\)\}/);
  assert.match(source, /paperGlideState\.latestScore = score/);
  assert.match(source, /submitMatchScore\(paperGlideState\.matchId, paperGlideState\.playerSlot, score, false\)/);
  assert.match(source, /paper-glide-started/);
  assert.match(source, /paper-glide-progress/);
  assert.match(source, /paper-glide-gameover/);
  assert.match(source, /paper-glide-continue/);
  assert.match(source, /finishPaperGlideAfterContinue/);
  assert.match(source, /Promise\.resolve\(paperGlideFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("paper-glide", cashEntry\)/);
  assert.match(source, /updatePaperGlideCashUI\(\)/);
  assert.match(source, /'paper-glide': paperGlideState/);
  assert.match(source, /currentGameId === 'paper-glide'/);
  assert.match(source, /timeoutMs: PAPER_GLIDE_MATCH_TIMEOUT_MS/);
  assert.match(paperGlideArcadeSource, /PG_PRE = 'paper-glide-'/);
  assert.match(paperGlideArcadeSource, /pgPost\('ready'\)/);
  assert.match(paperGlideArcadeSource, /arcade-score-request/);
  assert.match(paperGlideArcadeSource, /installThrowRng\(PG\.throws\)/);
  assert.match(paperGlideArcadeSource, /ppMulberry/);
  assert.match(paperGlideArcadeSource, /MATCH_MS = 120000/);
  assert.match(paperGlideGameSource, /pgResetSeeding\(\)/);
  assert.match(paperGlideGameSource, /pgThrowStarted\(\)/);
  assert.match(paperGlideGameSource, /pgFlightDone\(\)/);
  assert.match(paperGlideGameSource, /S\.br\.rings \+= rp/);
  assert.match(paperGlideGameSource, /S\.br\.tricks \+= got/);
  assert.match(paperGlideGameSource, /S\.br\.birdsLost \+= blost/);
  assert.match(paperGlideSource, /vendor\/three\.min\.js/);
  assert.match(paperGlideSource, /id="brRows"/);
  assert.match(paperGlideSource, /id="continueBtn"/);
  assert.doesNotMatch(paperGlideSource, /cdnjs\.cloudflare\.com/);
  assert.doesNotMatch(paperGlideSource, /fonts\.googleapis\.com/);
  assert.match(adminSource, /'paper-glide': 'Paper Glide'/);
  assert.match(moneySql, /'kill-the-bird','paper-glide','midnight-bowling'/);
  assert.ok((moneySql.match(/'paper-glide'/g) || []).length >= 1);
});

test('Midnight Bowling uses a seeded 90-second paid flow and Continue handoff', () => {
  assert.match(source, /id: "midnight-bowling"/);
  assert.match(source, /title: "Midnight Bowling"/);
  assert.match(source, /mountMidnightBowling\(\)/);
  assert.match(source, /games\/midnight-bowling\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(midnightBowlingState\.matchId\)\}/);
  assert.match(source, /latestScore: 0/);
  assert.match(source, /midnightBowlingState\.latestScore = score/);
  assert.match(source, /submitMatchScore\(midnightBowlingState\.matchId, midnightBowlingState\.playerSlot, score, false\)/);
  assert.match(midnightBowlingSource, /rngFor\(`\$\{seed\}:rack:\$\{index\}`\)/);
  assert.match(midnightBowlingSource, /basePins/);
  assert.match(midnightBowlingSource, /pin\.chain/);
  assert.match(midnightBowlingSource, /layout\.startX = clamp\(\(rng\(\) - 0\.5\) \* 1\.45/);
  assert.match(source, /midnight-bowling-started/);
  assert.match(source, /midnight-bowling-progress/);
  assert.match(source, /midnight-bowling-gameover/);
  assert.match(source, /midnight-bowling-continue/);
  assert.match(midnightBowlingSource, /midnight-bowling-ready/);
  assert.match(midnightBowlingSource, /__midnightBowlingBoot/);
  assert.match(midnightBowlingSource, /midnight-bowling-boot/);
  assert.match(midnightBowlingSource, /MATCH_SECONDS = 90/);
  assert.match(midnightBowlingSource, /touchstart/);
  assert.match(midnightBowlingSource, /arcade-score-request/);
  assert.match(source, /finishMidnightBowlingAfterContinue/);
  assert.match(source, /Promise\.resolve\(midnightBowlingFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("midnight-bowling", cashEntry\)/);
  assert.match(source, /updateMidnightBowlingCashUI\(\)/);
  assert.match(source, /'midnight-bowling': midnightBowlingState/);
  assert.match(source, /currentGameId === 'midnight-bowling'/);
  assert.match(source, /timeoutMs: MIDNIGHT_BOWLING_MATCH_TIMEOUT_MS/);
  assert.match(moneySql, /'night-shift','pro-golf','prime-shot','midnight-bowling','velocity-run','neon-drone','rainline'/);
});

test('Metro Rush uses a seeded endless paid flow and Continue handoff', () => {
  assert.match(source, /id: "velocity-run"/);
  assert.match(source, /title: "Metro Rush"/);
  assert.match(source, /mountVelocityRun\(\)/);
  assert.match(source, /games\/velocity-run\/railrunner\/index\.html\?arcade=1/);
  assert.match(source, /seed=\$\{encodeURIComponent\(velocityRunState\.matchId\)\}/);
  assert.match(source, /latestScore: 0/);
  assert.match(source, /velocityRunState\.latestScore = score/);
  assert.match(source, /submitMatchScore\(velocityRunState\.matchId, velocityRunState\.playerSlot, score, false\)/);
  assert.match(velocityRunSource, /hashSeed\(params\.get\('seed'\)\)/);
  assert.match(velocityRunCoreSource, /one seed - one world/);
  assert.match(source, /state\.lastScoreAt \|\| state\.matchStartedAt/);
  assert.match(source, /score !== velocityRunState\.latestScore/);
  assert.match(source, /velocityRunState\.lastScoreAt = Date\.now\(\)/);
  assert.match(source, /velocity-run-started/);
  assert.match(source, /velocity-run-progress/);
  assert.match(source, /velocity-run-gameover/);
  assert.match(source, /velocity-run-continue/);
  assert.match(velocityRunSource, /velocity-run-ready/);
  assert.match(velocityRunSource, /velocity-run-ready/);
  assert.match(velocityRunSource, /arcadeFinished/);
  assert.match(velocityRunSource, /velocity-run-progress/);
  assert.match(velocityRunSource, /arcade-score-request/);
  assert.match(velocityRunSource, /arcade-score-request/);
  assert.match(velocityRunSource, /METRO_RUNNER/);
  assert.match(velocityRunSource, /METRO_BOARD/);
  assert.match(velocityRunSource, /metro: ARCADE/);
  assert.match(velocityRunSource, /arcade-brand/);
  assert.match(velocityRunSource, /arcade-start/);
  assert.match(velocityRunSource, /Tap anywhere to start/);
  assert.match(velocityRunSource, /Press any key to start/);
  assert.match(velocityRunSource, /beginArcadeRun/);
  assert.match(velocityRunSource, /A\.unlock\(\);\s*start\(\);/);
  assert.match(velocityRunAudioSource, /function unlock\(\)/);
  assert.doesNotMatch(velocityRunSource, /arcade-music/);
  assert.doesNotMatch(velocityRunHtmlSource, /arcade-music/);
  assert.doesNotMatch(velocityRunCssSource, /arcade-audio/);
  assert.match(source, /v=18/);
  assert.match(velocityRunCssSource, /#scr-over \{ touch-action: none/);
  assert.match(velocityRunCssSource, /#scr-over \.panel \{[^}]*overflow: hidden/);
  assert.match(velocityRunSource, /arcade-breakdown/);
  assert.match(velocityRunSource, /Jump bonuses/);
  assert.match(velocityRunSource, /Slide bonuses/);
  assert.match(velocityRunSource, /Pit bonuses/);
  assert.match(velocityRunCoreSource, /hurdlePoints/);
  assert.match(velocityRunCoreSource, /barPoints/);
  assert.match(velocityRunCoreSource, /pitPoints/);
  assert.doesNotMatch(velocityRunSource, /run\.t >= 300/);
  assert.match(source, /finishVelocityRunAfterContinue/);
  assert.match(source, /Promise\.resolve\(velocityRunFinalSubmit\)/);
  assert.match(source, /createCashMatchForGame\("velocity-run", cashEntry\)/);
  assert.match(source, /updateVelocityRunCashUI\(\)/);
  assert.match(source, /'velocity-run': velocityRunState/);
  assert.match(source, /currentGameId === 'velocity-run'/);
  assert.match(source, /timeoutMs: VELOCITY_RUN_MATCH_TIMEOUT_MS/);
  assert.match(moneySql, /'night-shift','pro-golf','prime-shot','midnight-bowling','velocity-run','neon-drone','rainline'/);
});

test('results watcher lets the existing resolver sweep ten-minute timeouts', async () => {
  const row = { ...pendingMatch(), created_at: new Date(Date.now() - 660000).toISOString() };
  const h = watchHarness([row]);
  h.context.startResultsWatch([row], h.container);
  await h.callbacks.shift()();
  assert.equal(h.refreshes(), 1);
});

test('active browser code uses server functions for all money movement', () => {
  const activeSource = source
    .replace(/async function submitMatchScoreLegacy[\s\S]*?\nasync function findOrCreateGermsMatch/, 'async function findOrCreateGermsMatch')
    .replace(/async function showResultLegacy[\s\S]*?\n  async function cancelRace/, '  async function cancelRace');
  assert.doesNotMatch(activeSource, /\.from\(["']profiles["']\)[\s\S]{0,160}\.(update|insert|delete)\(\{[^}]*(cash_balance|coin_balance)/);
  assert.doesNotMatch(activeSource, /\.from\(["']matches["']\)[\s\S]{0,160}\.(update|insert|delete)\(/);
  assert.doesNotMatch(activeSource, /\.from\(["']race_(lobbies|participants)["']\)[\s\S]{0,160}\.(update|insert|delete)\(/);
  assert.doesNotMatch(activeSource, /\.from\(["']fees_ledger["']\)[\s\S]{0,160}\.insert\(/);
  assert.match(activeSource, /rpc_join_cash_match/);
  assert.match(activeSource, /rpc_join_coin_match/);
  assert.match(activeSource, /rpc_submit_match_score/);
  assert.match(activeSource, /rpc_sweep_match/);
  assert.match(activeSource, /rpc_claim_free_spin/);
  assert.match(activeSource, /rpc_reveal_race/);
  assert.match(activeSource, /rpc_request_withdrawal/);
  assert.doesNotMatch(activeSource, /SQUARE_APPLICATION_ID|create-square-payment|square\.js/);
});

test('money hardening migration locks balances, entries, races, reveals, and withdrawals', () => {
  assert.match(moneySql, /BEGIN;/);
  assert.match(moneySql, /COMMIT;\s*$/);
  assert.match(moneySql, /CREATE TABLE IF NOT EXISTS public\.admin_users/);
  assert.match(moneySql, /CREATE TABLE IF NOT EXISTS public\.account_transactions/);
  assert.match(moneySql, /CREATE TRIGGER profiles_guard_balances/);
  assert.match(moneySql, /CREATE TRIGGER matches_guard_money/);
  for (const fn of [
    'rpc_join_coin_match', 'rpc_join_cash_match', 'rpc_submit_match_score', 'rpc_sweep_match',
    'rpc_reveal_match', 'rpc_grant_signup_bonus', 'rpc_claim_free_spin', 'rpc_join_race', 'rpc_race_ready',
    'rpc_race_begin', 'rpc_race_click', 'rpc_race_forfeit', 'rpc_race_cancel', 'rpc_reveal_race',
    'rpc_credit_deposit', 'rpc_request_withdrawal', 'rpc_admin_withdrawals',
    'rpc_admin_review_withdrawal', 'rpc_admin_adjust_balance',
    'rpc_self_ban', 'rpc_admin_set_ban', 'rpc_admin_set_kyc',
  ]) {
    assert.match(moneySql, new RegExp(`FUNCTION public\\.${fn}\\(`));
  }
  assert.match(moneySql, /REVOKE INSERT, UPDATE, DELETE ON public\.matches/);
  assert.match(moneySql, /REVOKE INSERT, UPDATE, DELETE ON public\.race_participants/);
  assert.match(moneySql, /REVOKE INSERT, UPDATE, DELETE ON public\.spin_wheel_log/);
  assert.match(moneySql, /REVOKE INSERT, UPDATE, DELETE ON public\.withdrawals/);
  assert.match(moneySql, /KYC approval is required before withdrawing/);
  assert.match(moneySql, /Only payment webhooks or admins can credit deposits/);
  assert.match(moneySql, /GRANT EXECUTE ON FUNCTION public\.rpc_credit_deposit\(uuid,numeric,text,text\) TO service_role/);
});

test('cancelled and refunded matches cannot be completed or revealed', () => {
  assert.match(moneySql, /This match was cancelled and refunded/);
  assert.match(moneySql, /Refunded matches cannot be revealed/);
  const submitFn = moneySql.match(/FUNCTION public\.rpc_submit_match_score[\s\S]*?\$function\$;/)?.[0] || '';
  const sweepFn = moneySql.match(/FUNCTION public\.rpc_sweep_match[\s\S]*?\$function\$;/)?.[0] || '';
  const revealFn = moneySql.match(/FUNCTION public\.rpc_reveal_match[\s\S]*?\$function\$;/)?.[0] || '';
  assert.match(submitFn, /cancelled.*refunded_at|refunded_at.*cancelled/);
  assert.match(sweepFn, /cancelled.*refunded_at|refunded_at.*cancelled/);
  assert.match(revealFn, /refunded_at IS NOT NULL/);
});

test('sensitive profile fields only change through audited server functions', () => {
  assert.match(moneySql, /BEFORE INSERT OR UPDATE ON public\.profiles/);
  assert.match(moneySql, /allow_sensitive_write/);
  assert.match(moneySql, /NEW\.kyc_status IS DISTINCT FROM OLD\.kyc_status/);
  assert.match(moneySql, /NEW\.banned_until IS DISTINCT FROM OLD\.banned_until/);
  const spinFn = moneySql.match(/FUNCTION public\.rpc_claim_free_spin[\s\S]*?\$function\$;/)?.[0] || '';
  assert.match(spinFn, /allow_sensitive_write/);
  assert.doesNotMatch(source, /from\(["']profiles["']\)[\s\S]{0,200}\.update\(\{\s*banned_until/);
  assert.match(adminSource, /rpc_admin_set_ban/);
  assert.doesNotMatch(adminSource, /from\(['"]profiles['"]\)[\s\S]{0,200}\.update\(\{\s*banned/);
});

test('retired games cannot open new cash matches', () => {
  const joinFn = moneySql.match(/FUNCTION public\.rpc_join_cash_match[\s\S]*?\$function\$;/)?.[0] || '';
  const allowlist = joinFn.match(/p_game_id NOT IN \(([^)]+)\)/)?.[1] || '';
  assert.doesNotMatch(allowlist, /night-shift|neon-drone/);
  assert.match(allowlist, /pro-golf/);
  assert.match(allowlist, /paper-glide/);
});

test('admin panel includes mobile waiting-game monitoring', () => {
  const script = adminSource.match(/<script>([\s\S]*)<\/script>/)?.[1] || '';
  new vm.Script(script);
  assert.match(adminSource, /showTab\('waiting'\)/);
  assert.match(adminSource, /fetchWaitingGames/);
  assert.match(adminSource, /data-wait-since/);
  assert.match(adminSource, /rpc_admin_cancel_match/);
  assert.match(adminSource, /rpc_admin_cancel_race_lobby/);
  assert.match(moneySql, /CREATE OR REPLACE FUNCTION public\.rpc_admin_cancel_match/);
  assert.match(moneySql, /GRANT EXECUTE ON FUNCTION public\.rpc_admin_cancel_match\(uuid\) TO authenticated/);
  assert.match(adminSource, /@media \(max-width: 820px\)/);
  assert.match(adminSource, /table-scroll/);
});

test('migration contains server-side authorization and transaction guards', () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /PRIMARY KEY \(match_id, player_id\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /USING \(player_id = \(SELECT auth.uid\(\)\)\)/);
  assert.match(sql, /v_user IS NULL/);
  assert.match(sql, /v_user IS DISTINCT FROM v_match.player1_id/);
  assert.match(sql, /v_user IS DISTINCT FROM v_match.player2_id/);
  assert.match(sql, /v_user IS DISTINCT FROM v_match.player3_id/);
  assert.match(sql, /status IS DISTINCT FROM 'complete'/);
  assert.match(sql, /WHERE id = p_match_id FOR UPDATE/);
  assert.ok(sql.indexOf('WHERE id = p_match_id FOR UPDATE') < sql.indexOf('UPDATE public.profiles'));
  assert.match(sql, /IF v_match.settled_at IS NULL THEN/);
  assert.match(sql, /IF v_user <> v_match.winner_id THEN/);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public.rpc_settle_match\(uuid\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public.rpc_reveal_match\(uuid\) FROM PUBLIC, anon/);
  assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/);
});

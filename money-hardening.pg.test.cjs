const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.PGLITE_MODULE_PATH || '@electric-sql/pglite');

const revealSql = fs.readFileSync(path.join(__dirname, 'reveal-claims.sql'), 'utf8');
const moneySql = fs.readFileSync(path.join(__dirname, 'money-hardening.sql'), 'utf8');
const winner = '20000000-0000-4000-8000-000000000001';
const loser = '20000000-0000-4000-8000-000000000002';
const admin = '20000000-0000-4000-8000-000000000003';
const house = '1a2b3c4d-5e6f-7081-9203-4b5c6d7e8f90';

test('money hardening migration and audited flows execute in PostgreSQL', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT current_setting('request.jwt.claim.role', true) $$;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, username text UNIQUE, email text,
      cash_balance numeric NOT NULL DEFAULT 0, coin_balance numeric NOT NULL DEFAULT 0,
      kyc_status text, last_daily_at timestamptz,
      banned_until timestamptz, ban_reason text, ban_count integer DEFAULT 0
    );
    CREATE TABLE public.matches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id text, status text,
      player1_id uuid, player2_id uuid, player3_id uuid,
      player1_score bigint, player2_score bigint, player3_score bigint,
      winner_id uuid, max_players integer DEFAULT 2, currency text,
      cash_entry numeric, wager bigint, settled_at timestamptz,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.fees_ledger (
      id bigserial PRIMARY KEY, match_id uuid, race_lobby_id uuid, game_id text,
      winner_id uuid, total_entry numeric, fee_amount numeric, payout_amount numeric,
      currency text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.cheat_logs (
      id bigserial PRIMARY KEY, player_id uuid, username text, reason text,
      data text, lobby_id uuid, severity text, auto_banned boolean,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.spin_wheel_log (
      id bigserial PRIMARY KEY, user_id uuid, username text, amount numeric,
      is_jackpot boolean, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.race_lobbies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), distance integer, entry_fee numeric,
      currency text, status text, winner_id uuid, max_players integer,
      current_players integer DEFAULT 0, created_at timestamptz DEFAULT now(),
      finished_at timestamptz
    );
    CREATE TABLE public.race_participants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lobby_id uuid, player_id uuid,
      username text, lane integer, position numeric DEFAULT 0,
      finished_at timestamptz, placement integer,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.deposits (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, cash_amount numeric,
      provider text, status text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.withdrawals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, amount_cash numeric,
      status text, created_at timestamptz DEFAULT now()
    );
    CREATE FUNCTION public.rpc_settle_match(p_match_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    INSERT INTO public.profiles(id, username, cash_balance, coin_balance, kyc_status)
    VALUES
      ('${winner}', 'winner', 100, 1000, 'approved'),
      ('${loser}', 'loser', 100, 1000, 'approved'),
      ('${admin}', 'zoominz9', 100, 1000, 'approved'),
      ('${house}', 'house', 0, 0, 'approved');
    INSERT INTO public.race_lobbies(id,distance,entry_fee,currency,status,max_players,current_players,created_at)
    VALUES
      ('30000000-0000-4000-8000-000000000001',200,100,'COIN','waiting',2,1,now()-interval '1 hour'),
      ('30000000-0000-4000-8000-000000000002',200,100,'COIN','waiting',2,1,now());
    INSERT INTO public.race_participants(lobby_id,player_id,username,lane)
    VALUES
      ('30000000-0000-4000-8000-000000000001','${winner}','winner',1),
      ('30000000-0000-4000-8000-000000000002','${loser}','loser',1);
    INSERT INTO public.matches(id,game_id,status,player1_id,player2_id,max_players,currency,wager,created_at)
    VALUES('52000000-0000-4000-8000-000000000001','pro-golf','active','${winner}','${loser}',2,'CASH',1,now()-interval '1 hour');
  `);
  await db.exec(revealSql);
  await db.exec(moneySql);
  await db.exec(moneySql);
  const [backfilled] = await query('SELECT player1_started_at, player2_started_at FROM public.matches WHERE id=$1', ['52000000-0000-4000-8000-000000000001']);
  assert.ok(backfilled.player1_started_at);
  assert.ok(backfilled.player2_started_at);

  const as = async (user, role, fn) => {
    await db.exec('RESET ROLE');
    await query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user || '']);
    await query("SELECT set_config('request.jwt.claim.role', $1, false)", [role || 'anon']);
    await db.exec(`SET ROLE ${role || 'anon'}`);
    try { return await fn(); } finally { await db.exec('RESET ROLE'); }
  };
  const balance = async (user) => {
    const [row] = await query('SELECT cash_balance, coin_balance FROM public.profiles WHERE id=$1', [user]);
    return { cash: Number(row.cash_balance), coins: Number(row.coin_balance) };
  };

  await t.test('signup bonus is server-side and one-time', async () => {
    const [result] = await as(winner, 'authenticated', () => query('SELECT public.rpc_grant_signup_bonus() AS result'));
    assert.equal(Number(result.result.coin_balance), 2000);
    const [again] = await as(winner, 'authenticated', () => query('SELECT public.rpc_grant_signup_bonus() AS result'));
    assert.equal(Number(again.result.coin_balance), 2000);
  });

  await t.test('duplicate waiting race lobbies are consolidated with refunds', async () => {
    const [counts] = await query("SELECT count(*) FILTER (WHERE status='waiting')::int AS waiting, count(*) FILTER (WHERE status='cancelled')::int AS cancelled FROM public.race_lobbies WHERE distance=200");
    const [refund] = await query("SELECT count(*)::int AS count FROM public.account_transactions WHERE kind='race_cleanup_refund'");
    assert.equal(counts.waiting, 1);
    assert.equal(counts.cancelled, 1);
    assert.equal(refund.count, 1);
  });

  await t.test('unfilled matches refund the waiting player and ties refund both entries', async () => {
    const pendingId = '50000000-0000-4000-8000-000000000001';
    const tiedId = '50000000-0000-4000-8000-000000000002';
    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,max_players,currency,wager,created_at)
      VALUES($1,'review-game','open',$2,2,'COIN',100,now()-interval '25 hours')`, [pendingId, winner]);
    const pendingBefore = await balance(winner);
    const [swept] = await as(winner, 'authenticated', () => query('SELECT public.rpc_sweep_match($1) AS result', [pendingId]));
    assert.equal(swept.result.cancelled, true);
    const [pending] = await query('SELECT status,refunded_at FROM public.matches WHERE id=$1', [pendingId]);
    assert.equal(pending.status, 'cancelled');
    assert.ok(pending.refunded_at);
    assert.equal((await balance(winner)).coins, pendingBefore.coins + 100);

    // A recently opened match keeps waiting for an opponent.
    const freshId = '50000000-0000-4000-8000-000000000003';
    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,max_players,currency,wager,created_at)
      VALUES($1,'review-game','open',$2,2,'COIN',100,now()-interval '1 hour')`, [freshId, loser]);
    await as(loser, 'authenticated', () => query('SELECT public.rpc_sweep_match($1)', [freshId]));
    const [fresh] = await query('SELECT status,refunded_at FROM public.matches WHERE id=$1', [freshId]);
    assert.equal(fresh.status, 'open');
    assert.equal(fresh.refunded_at, null);

    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,player2_id,player1_score,player2_score,max_players,currency,wager)
      VALUES($1,'review-game','complete',$2,$3,100,100,2,'COIN',100)`, [tiedId, winner, loser]);
    await as(winner, 'authenticated', () => query('SELECT public.rpc_sweep_match($1)', [tiedId]));
    const [tied] = await query('SELECT status,winner_id,refunded_at FROM public.matches WHERE id=$1', [tiedId]);
    assert.equal(tied.status, 'complete');
    assert.equal(tied.winner_id, null);

    const winnerBefore = await balance(winner);
    const loserBefore = await balance(loser);
    const [tieClaim] = await as(winner, 'authenticated', () => query('SELECT public.rpc_reveal_match($1) AS result', [tiedId]));
    assert.equal(tieClaim.result.outcome, 'refunded');
    assert.equal(tieClaim.result.credited_now, true);
    assert.equal((await balance(winner)).coins, winnerBefore.coins + 100);
    assert.equal((await balance(loser)).coins, loserBefore.coins + 100);
    const [loserClaim] = await as(loser, 'authenticated', () => query('SELECT public.rpc_reveal_match($1) AS result', [tiedId]));
    assert.equal(loserClaim.result.outcome, 'refunded');
    assert.equal(loserClaim.result.credited_now, false);
  });

  await t.test('legacy paid matches and races reveal without paying twice', async () => {
    const matchId = '40000000-0000-4000-8000-000000000001';
    const raceId = '40000000-0000-4000-8000-000000000002';
    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,player2_id,player1_score,player2_score,winner_id,max_players,currency,cash_entry)
      VALUES($1,'pro-golf','complete',$2,$3,200,100,$2,2,'CASH',1)`, [matchId, winner, loser]);
    await query(`INSERT INTO public.fees_ledger(match_id,game_id,winner_id,total_entry,fee_amount,payout_amount,currency)
      VALUES($1,'pro-golf',$2,2,.3,1.7,'CASH')`, [matchId, winner]);
    await query(`INSERT INTO public.race_lobbies(id,distance,entry_fee,currency,status,winner_id,max_players,current_players)
      VALUES($1,400,1,'CASH','complete',$2,2,2)`, [raceId, winner]);
    await query(`INSERT INTO public.race_participants(lobby_id,player_id,username,lane) VALUES
      ($1,$2,'winner',1),($1,$3,'loser',2)`, [raceId, winner, loser]);
    await query(`INSERT INTO public.fees_ledger(race_lobby_id,game_id,winner_id,total_entry,fee_amount,payout_amount,currency)
      VALUES($1,'speed-dash',$2,2,.3,1.7,'CASH')`, [raceId, winner]);

    const before = await balance(winner);
    const [matchReceipt] = await as(winner, 'authenticated', () => query('SELECT public.rpc_reveal_match($1) AS result', [matchId]));
    const [raceReceipt] = await as(winner, 'authenticated', () => query('SELECT public.rpc_reveal_race($1) AS result', [raceId]));
    assert.equal(matchReceipt.result.credited_now, false);
    assert.equal(raceReceipt.result.credited_now, false);
    assert.equal(Number(matchReceipt.result.payout_amount), 1.7);
    assert.equal(Number(raceReceipt.result.payout_amount), 1.7);
    assert.deepEqual(await balance(winner), before);
  });

  await t.test('coin match entry, score resolution, and reveal are ledger-backed', async () => {
    const coinsBefore = (await balance(winner)).coins;
    const houseBefore = (await balance(house)).coins;
    const [firstJoin] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_coin_match('night-shift',100,2) AS result"));
    const matchId = firstJoin.result.match.id;
    const [secondJoin] = await as(loser, 'authenticated', () => query("SELECT public.rpc_join_coin_match('night-shift',100,2) AS result"));
    assert.equal(secondJoin.result.player_slot, 'player2');
    await as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true)', [matchId, 'player1', 200]));
    const [resolved] = await as(loser, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true) AS result', [matchId, 'player2', 100]));
    assert.equal(resolved.result.resolved, true);
    const [claim] = await as(winner, 'authenticated', () => query('SELECT public.rpc_reveal_match($1) AS result', [matchId]));
    assert.equal(claim.result.outcome, 'won');
    assert.equal(Number(claim.result.payout_amount), 170);
    assert.equal((await balance(winner)).coins, coinsBefore - 100 + 170);
    assert.equal((await balance(house)).coins, houseBefore + 30);
  });

  await t.test('each occupied seat gets its own ten-minute deadline', async () => {
    const matchId = '51000000-0000-4000-8000-000000000001';
    await query(`INSERT INTO public.matches(
      id,game_id,status,player1_id,player2_id,player1_score,max_players,currency,wager,created_at,player1_started_at,player2_started_at
    ) VALUES($1,'pro-golf','fin:player1',$2,$3,500,2,'CASH',1,now()-interval '30 minutes',now()-interval '20 minutes',now())`, [matchId, winner, loser]);

    await as(winner, 'authenticated', () => query('SELECT public.rpc_sweep_match($1)', [matchId]));
    let [match] = await query('SELECT status,winner_id FROM public.matches WHERE id=$1', [matchId]);
    assert.equal(match.status, 'fin:player1');
    assert.equal(match.winner_id, null);

    await query("SELECT set_config('arcade.allow_match_write','on',false)");
    await query("UPDATE public.matches SET player2_started_at=now()-interval '11 minutes' WHERE id=$1", [matchId]);
    await query("SELECT set_config('arcade.allow_match_write','off',false)");
    await as(winner, 'authenticated', () => query('SELECT public.rpc_sweep_match($1)', [matchId]));
    [match] = await query('SELECT status,winner_id FROM public.matches WHERE id=$1', [matchId]);
    assert.equal(match.status, 'complete');
    assert.equal(match.winner_id, winner);
  });

  await t.test('admin can refund an occupied waiting match and remove an empty race lobby', async () => {
    const matchId = '53000000-0000-4000-8000-000000000001';
    const lobbyId = '53000000-0000-4000-8000-000000000002';
    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,max_players,currency,cash_entry,created_at)
      VALUES($1,'pro-golf','open',$2,2,'CASH',1,now())`, [matchId, winner]);
    const before = await balance(winner);
    const [matchResult] = await as(admin, 'authenticated', () => query('SELECT public.rpc_admin_cancel_match($1) AS result', [matchId]));
    assert.equal(matchResult.result.cancelled, true);
    assert.equal(matchResult.result.refunded_players, 1);
    const [cancelledMatch] = await query('SELECT status,refunded_at FROM public.matches WHERE id=$1', [matchId]);
    assert.equal(cancelledMatch.status, 'cancelled');
    assert.ok(cancelledMatch.refunded_at);
    assert.equal((await balance(winner)).cash, before.cash + 1);

    await query(`INSERT INTO public.race_lobbies(id,distance,entry_fee,currency,status,max_players,current_players)
      VALUES($1,200,1,'CASH','waiting',2,0)`, [lobbyId]);
    const [raceResult] = await as(admin, 'authenticated', () => query('SELECT public.rpc_admin_cancel_race_lobby($1) AS result', [lobbyId]));
    assert.equal(raceResult.result.cancelled, true);
    assert.equal(raceResult.result.refunded_players, 0);
    const [cancelledLobby] = await query('SELECT status,current_players FROM public.race_lobbies WHERE id=$1', [lobbyId]);
    assert.equal(cancelledLobby.status, 'cancelled');
    assert.equal(cancelledLobby.current_players, 0);
  });

  await t.test('new cash games are accepted by the match RPC', async () => {
    const [rainlineJoin] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('rainline',1) AS result"));
    assert.equal(rainlineJoin.result.game_id, 'rainline');
    assert.equal(rainlineJoin.result.player1_id, winner);
    const [primeShotJoin] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('prime-shot',1) AS result"));
    assert.equal(primeShotJoin.result.game_id, 'prime-shot');
    assert.equal(primeShotJoin.result.player1_id, winner);
    const [killTheBirdJoin] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('kill-the-bird',1) AS result"));
    assert.equal(killTheBirdJoin.result.game_id, 'kill-the-bird');
    assert.equal(killTheBirdJoin.result.player1_id, winner);
  });

  await t.test('a second player can join after the first score is submitted', async () => {
    const [firstJoin] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('pro-golf',1) AS result"));
    const matchId = firstJoin.result.id;
    await as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true)', [matchId, 'player1', 500]));
    const [waiting] = await query('SELECT status,player2_id FROM public.matches WHERE id=$1', [matchId]);
    assert.equal(waiting.status, 'fin:player1');
    assert.equal(waiting.player2_id, null);

    const [secondJoin] = await as(loser, 'authenticated', () => query("SELECT public.rpc_join_cash_match('pro-golf',1) AS result"));
    assert.equal(secondJoin.result.id, matchId);
    assert.equal(secondJoin.result.player2_id, loser);
    assert.equal(secondJoin.result.status, 'fin:player1');
    const [resolved] = await as(loser, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true) AS result', [matchId, 'player2', 100]));
    assert.equal(resolved.result.resolved, true);
    assert.equal(resolved.result.match.winner_id, winner);
  });

  await t.test('cancelled and refunded matches cannot be completed or revealed', async () => {
    const matchId = '54000000-0000-4000-8000-000000000001';
    await query(`INSERT INTO public.matches(id,game_id,status,player1_id,player2_id,max_players,currency,cash_entry,created_at,player1_started_at,player2_started_at)
      VALUES($1,'pro-golf','open',$2,$3,2,'CASH',1,now()-interval '1 hour',now()-interval '1 hour',now()-interval '1 hour')`, [matchId, winner, loser]);
    await as(admin, 'authenticated', () => query('SELECT public.rpc_admin_cancel_match($1)', [matchId]));

    await assert.rejects(
      as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true)', [matchId, 'player1', 900])),
      /cancelled and refunded/
    );
    await assert.rejects(
      as(winner, 'authenticated', () => query('SELECT public.rpc_sweep_match($1)', [matchId])),
      /cancelled and refunded/
    );
    const [match] = await query('SELECT status,winner_id FROM public.matches WHERE id=$1', [matchId]);
    assert.equal(match.status, 'cancelled');
    assert.equal(match.winner_id, null);
    await assert.rejects(
      as(winner, 'authenticated', () => query('SELECT public.rpc_reveal_match($1)', [matchId])),
      /not complete|Refunded/
    );
  });

  await t.test('sensitive profile fields reject direct writes on insert and update', async () => {
    // The trigger raises before table permissions even matter, so run the
    // writes as the fixture superuser to exercise it directly.
    await assert.rejects(
      query("INSERT INTO public.profiles(id,username,cash_balance) VALUES('60000000-0000-4000-8000-000000000001','evil',500)"),
      /audited server transactions/
    );
    await assert.rejects(
      query("INSERT INTO public.profiles(id,username,kyc_status) VALUES('60000000-0000-4000-8000-000000000002','evil2','approved')"),
      /audited server functions/
    );
    await assert.rejects(
      query("UPDATE public.profiles SET kyc_status='pending' WHERE id=$1", [loser]),
      /audited server functions/
    );
    await assert.rejects(
      query("UPDATE public.profiles SET banned_until=now() WHERE id=$1", [loser]),
      /audited server functions/
    );
    const [selfBan] = await as(loser, 'authenticated', () => query('SELECT public.rpc_self_ban(3,$1) AS result', ['test flag']));
    assert.ok(selfBan.result.banned_until);
    const [adminBan] = await as(admin, 'authenticated', () => query(
      'SELECT public.rpc_admin_set_ban($1,$2,$3) AS result', [winner, new Date().toISOString(), 'admin test']
    ));
    assert.ok(adminBan.result.banned_until);
    await assert.rejects(
      as(winner, 'authenticated', () => query('SELECT public.rpc_admin_set_kyc($1,$2)', [loser, 'approved'])),
      /Admin access required/
    );
  });

  await t.test('impossible scores are rejected per game', async () => {
    const [join] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('midnight-bowling',1) AS result"));
    const matchId = join.result.id;
    await assert.rejects(
      as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true)', [matchId, 'player1', 31000])),
      /maximum possible/
    );
    await as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true)', [matchId, 'player1', 800]));
  });

  await t.test('near-max scores and build mismatches are flagged for review', async () => {
    const [join] = await as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('midnight-bowling',2,'build-a') AS result"));
    const matchId = join.result.id;
    assert.equal(join.result.client_builds.player1, 'build-a');

    await as(winner, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true,$4)', [matchId, 'player1', 16000, 'build-a']));
    const [flag] = await query("SELECT reason,severity FROM public.cheat_logs WHERE lobby_id=$1", [matchId]);
    assert.equal(flag.reason, 'SCORE_FLAG');

    const [loserJoin] = await as(loser, 'authenticated', () => query("SELECT public.rpc_join_cash_match('midnight-bowling',2,'build-b') AS result"));
    assert.equal(loserJoin.result.id, matchId);
    await as(loser, 'authenticated', () => query('SELECT public.rpc_submit_match_score($1,$2,$3,true,$4)', [matchId, 'player2', 100, 'build-b']));
    const [mismatch] = await query("SELECT reason FROM public.cheat_logs WHERE lobby_id=$1 AND reason='BUILD_MISMATCH'", [matchId]);
    assert.equal(mismatch.reason, 'BUILD_MISMATCH');
  });

  await t.test('retired games cannot open new cash matches', async () => {
    await assert.rejects(
      as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('night-shift',1)")),
      /Invalid cash match entry/
    );
    await assert.rejects(
      as(winner, 'authenticated', () => query("SELECT public.rpc_join_cash_match('neon-drone',1)")),
      /Invalid cash match entry/
    );
  });

  await t.test('free spin is claimed once by the server', async () => {
    const [claim] = await as(winner, 'authenticated', () => query('SELECT public.rpc_claim_free_spin() AS result'));
    assert.ok(Number(claim.result.amount) > 0);
    await assert.rejects(as(winner, 'authenticated', () => query('SELECT public.rpc_claim_free_spin()')), /cooling down/);
  });

  await t.test('retired race entry is blocked while existing reveals remain available', async () => {
    await assert.rejects(
      as(winner, 'authenticated', () => query("SELECT public.rpc_join_race(100,1,'CASH',2) AS result")),
      /Speed Dash has been retired/
    );
  });

  await t.test('withdrawals require KYC and admin review refunds rejects', async () => {
    const before = (await balance(winner)).cash;
    const [withdrawal] = await as(winner, 'authenticated', () => query("SELECT public.rpc_request_withdrawal(5,'lnbc1test') AS result"));
    assert.equal(withdrawal.result.status, 'pending_review');
    assert.equal((await balance(winner)).cash, before - 5);
    const [reviewed] = await as(admin, 'authenticated', () => query('SELECT public.rpc_admin_review_withdrawal($1,$2,$3) AS result', [withdrawal.result.id, 'reject', 'fraud review']));
    assert.equal(reviewed.result.status, 'rejected');
    assert.equal((await balance(winner)).cash, before);
  });
});

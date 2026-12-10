-- Money, match, race, and withdrawal hardening.
-- Apply AFTER reveal-claims.sql. This removes browser balance mutation paths.

BEGIN;

-- gen_random_uuid() is built in on supported Postgres versions.

-- Server-side admin registry. Client usernames are display-only, not authorization.
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_users FROM PUBLIC, anon, authenticated;

INSERT INTO public.admin_users (user_id)
SELECT id FROM public.profiles WHERE username = 'zoominz9'
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = auth.uid()
  );
$function$;
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Immutable account ledger. Profiles balances are cached totals only.
CREATE TABLE IF NOT EXISTS public.account_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  currency text NOT NULL CHECK (currency IN ('CASH', 'COIN')),
  amount numeric NOT NULL CHECK (amount <> 0),
  balance_after numeric NOT NULL,
  kind text NOT NULL,
  reference_type text,
  reference_key text,
  actor_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS account_transactions_one_reference
  ON public.account_transactions (user_id, kind, reference_type, reference_key)
  WHERE reference_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS account_transactions_user_created_idx
  ON public.account_transactions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS account_transactions_reference_idx
  ON public.account_transactions (reference_type, reference_key);
ALTER TABLE public.account_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_transactions TO authenticated;
DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'account_transactions' AND policyname = 'account_transactions_select_own_or_admin'
  ) THEN
    CREATE POLICY account_transactions_select_own_or_admin ON public.account_transactions
      FOR SELECT TO authenticated
      USING (user_id = auth.uid() OR public.is_admin());
  END IF;
END;
$block$;

CREATE OR REPLACE FUNCTION public._guard_profile_balances()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.cash_balance IS DISTINCT FROM OLD.cash_balance
        OR NEW.coin_balance IS DISTINCT FROM OLD.coin_balance)
       AND COALESCE(current_setting('arcade.allow_balance_write', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Balances can only be changed by audited server transactions' USING ERRCODE = '42501';
    END IF;
    IF (NEW.kyc_status IS DISTINCT FROM OLD.kyc_status
        OR NEW.banned_until IS DISTINCT FROM OLD.banned_until
        OR NEW.ban_reason IS DISTINCT FROM OLD.ban_reason
        OR NEW.ban_count IS DISTINCT FROM OLD.ban_count
        OR NEW.last_daily_at IS DISTINCT FROM OLD.last_daily_at)
       AND COALESCE(current_setting('arcade.allow_sensitive_write', true), '') <> 'on' THEN
      RAISE EXCEPTION 'KYC, ban, and reward fields can only be changed by audited server functions' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF COALESCE(current_setting('arcade.allow_balance_write', true), '') <> 'on'
       AND (COALESCE(NEW.cash_balance, 0) <> 0 OR COALESCE(NEW.coin_balance, 0) <> 0) THEN
      RAISE EXCEPTION 'Starting balances can only be set by audited server transactions' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(current_setting('arcade.allow_sensitive_write', true), '') <> 'on'
       AND (COALESCE(NEW.kyc_status, 'unverified') <> 'unverified'
            OR NEW.banned_until IS NOT NULL OR NEW.ban_reason IS NOT NULL
            OR COALESCE(NEW.ban_count, 0) <> 0 OR NEW.last_daily_at IS NOT NULL) THEN
      RAISE EXCEPTION 'KYC, ban, and reward fields can only be set by audited server functions' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS profiles_guard_balances ON public.profiles;
CREATE TRIGGER profiles_guard_balances
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public._guard_profile_balances();

CREATE OR REPLACE FUNCTION public._account_apply_delta(
  p_user_id uuid,
  p_currency text,
  p_amount numeric,
  p_kind text,
  p_reference_type text DEFAULT NULL,
  p_reference_key text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_new numeric;
  v_inserted uuid;
BEGIN
  IF p_user_id IS NULL OR p_currency NOT IN ('CASH', 'COIN')
     OR p_amount IS NULL OR p_amount = 0 OR p_kind IS NULL OR length(p_kind) > 80 THEN
    RAISE EXCEPTION 'Invalid account transaction';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF p_currency = 'CASH' THEN
    v_new := round(COALESCE(v_profile.cash_balance, 0) + p_amount, 2);
    IF v_new < 0 THEN RAISE EXCEPTION 'Insufficient cash balance'; END IF;
  ELSE
    v_new := round(COALESCE(v_profile.coin_balance, 0) + p_amount);
    IF v_new < 0 THEN RAISE EXCEPTION 'Insufficient coin balance'; END IF;
  END IF;

  INSERT INTO public.account_transactions (
    user_id, currency, amount, balance_after, kind,
    reference_type, reference_key, actor_id, metadata
  ) VALUES (
    p_user_id, p_currency, round(p_amount, 8), v_new, p_kind,
    p_reference_type, p_reference_key, auth.uid(), COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (user_id, kind, reference_type, reference_key)
  WHERE reference_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_inserted;

  IF v_inserted IS NULL AND p_reference_key IS NOT NULL THEN
    RETURN CASE WHEN p_currency = 'CASH'
      THEN COALESCE(v_profile.cash_balance, 0)
      ELSE COALESCE(v_profile.coin_balance, 0)
    END;
  END IF;

  PERFORM set_config('arcade.allow_balance_write', 'on', true);
  IF p_currency = 'CASH' THEN
    UPDATE public.profiles SET cash_balance = v_new WHERE id = p_user_id;
  ELSE
    UPDATE public.profiles SET coin_balance = v_new WHERE id = p_user_id;
  END IF;
  RETURN v_new;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public._account_apply_delta(uuid,text,numeric,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;

-- Only audited match functions may mutate match rows.
CREATE OR REPLACE FUNCTION public._guard_match_money()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF COALESCE(current_setting('arcade.allow_match_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Matches can only be changed by audited server functions' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS matches_guard_money ON public.matches;
CREATE TRIGGER matches_guard_money
  BEFORE UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public._guard_match_money();

ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS client_builds jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS player1_started_at timestamptz DEFAULT now();
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS player2_started_at timestamptz DEFAULT now();
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS player3_started_at timestamptz DEFAULT now();
SELECT set_config('arcade.allow_match_write', 'on', true);
UPDATE public.matches SET
  player1_started_at = COALESCE(player1_started_at, created_at, now()),
  player2_started_at = COALESCE(player2_started_at, created_at, now()),
  player3_started_at = COALESCE(player3_started_at, created_at, now());

CREATE OR REPLACE FUNCTION public._match_refund_all(p_match_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_match public.matches%ROWTYPE;
  v_player uuid;
  v_amount numeric;
BEGIN
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
  IF NOT FOUND OR v_match.refunded_at IS NOT NULL THEN RETURN; END IF;
  v_amount := CASE WHEN v_match.currency = 'CASH' THEN v_match.cash_entry ELSE v_match.wager END;
  IF v_amount IS NULL OR v_amount <= 0 THEN RETURN; END IF;
  FOREACH v_player IN ARRAY ARRAY[v_match.player1_id, v_match.player2_id, v_match.player3_id] LOOP
    IF v_player IS NOT NULL THEN
      PERFORM public._account_apply_delta(
        v_player, v_match.currency, v_amount, 'match_refund', 'match', p_match_id::text,
        jsonb_build_object('game_id', v_match.game_id)
      );
    END IF;
  END LOOP;
  PERFORM set_config('arcade.allow_match_write', 'on', true);
  UPDATE public.matches SET refunded_at = now() WHERE id = p_match_id;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public._match_refund_all(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._match_top_winner(p_match public.matches)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_winner uuid;
  v_high numeric := -1;
  v_tie boolean := false;
BEGIN
  IF p_match.player1_id IS NOT NULL THEN
    v_winner := p_match.player1_id; v_high := COALESCE(p_match.player1_score, -1);
  END IF;
  IF p_match.player2_id IS NOT NULL THEN
    IF COALESCE(p_match.player2_score, -1) > v_high THEN
      v_winner := p_match.player2_id; v_high := COALESCE(p_match.player2_score, -1); v_tie := false;
    ELSIF COALESCE(p_match.player2_score, -1) = v_high THEN v_tie := true; END IF;
  END IF;
  IF p_match.player3_id IS NOT NULL THEN
    IF COALESCE(p_match.player3_score, -1) > v_high THEN
      v_winner := p_match.player3_id; v_high := COALESCE(p_match.player3_score, -1); v_tie := false;
    ELSIF COALESCE(p_match.player3_score, -1) = v_high THEN v_tie := true; END IF;
  END IF;
  RETURN CASE WHEN v_tie OR (SELECT count(*) FROM (VALUES (p_match.player1_id),(p_match.player2_id),(p_match.player3_id)) v(id) WHERE id IS NOT NULL) < 2 THEN NULL ELSE v_winner END;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public._match_top_winner(public.matches) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._match_deadlines_expired(p_match public.matches)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  RETURN (p_match.player1_id IS NULL OR COALESCE(p_match.player1_started_at, p_match.created_at, '-infinity'::timestamptz) <= now() - interval '10 minutes')
     AND (p_match.player2_id IS NULL OR COALESCE(p_match.player2_started_at, p_match.created_at, '-infinity'::timestamptz) <= now() - interval '10 minutes')
     AND (p_match.player3_id IS NULL OR COALESCE(p_match.player3_started_at, p_match.created_at, '-infinity'::timestamptz) <= now() - interval '10 minutes');
END;
$function$;
REVOKE EXECUTE ON FUNCTION public._match_deadlines_expired(public.matches) FROM PUBLIC, anon, authenticated;

-- Atomic coin match entry. This replaces client-side match insert/join/deduction.
CREATE OR REPLACE FUNCTION public.rpc_join_coin_match(
  p_game_id text,
  p_wager bigint,
  p_max_players integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_match public.matches%ROWTYPE;
  v_match_id uuid;
  v_slot text;
  v_joined integer;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to play' USING ERRCODE='42501'; END IF;
  IF p_game_id NOT IN ('night-shift','pro-golf','prime-shot','midnight-bowling','velocity-run','neon-drone','rainline')
     OR p_wager NOT IN (50,100,500,1000) OR p_max_players NOT IN (2,3) THEN
    RAISE EXCEPTION 'Invalid match entry';
  END IF;

  SELECT * INTO v_match FROM public.matches
   WHERE game_id = p_game_id AND wager = p_wager AND COALESCE(max_players,2) = p_max_players
     AND (status IN ('open','active','in_progress') OR status LIKE 'fin:%')
     AND player1_id IS DISTINCT FROM v_user
     AND player2_id IS DISTINCT FROM v_user
     AND player3_id IS DISTINCT FROM v_user
     AND ((p_max_players = 2 AND player2_id IS NULL)
       OR (p_max_players = 3 AND (player2_id IS NULL OR player3_id IS NULL)))
   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;

  PERFORM set_config('arcade.allow_match_write', 'on', true);
  IF v_match.id IS NOT NULL THEN
    v_joined := (v_match.player1_id IS NOT NULL)::int + (v_match.player2_id IS NOT NULL)::int + (v_match.player3_id IS NOT NULL)::int;
    IF v_match.player2_id IS NULL THEN v_slot := 'player2'; ELSE v_slot := 'player3'; END IF;
    PERFORM public._account_apply_delta(v_user, 'COIN', -p_wager, 'match_entry', 'match', v_match.id::text,
      jsonb_build_object('game_id', p_game_id));
    IF v_slot = 'player2' THEN
      UPDATE public.matches SET player2_id = v_user,
        player2_started_at = now(),
        status = CASE
          WHEN p_max_players = 2 OR v_match.player3_id IS NOT NULL
            THEN CASE WHEN status LIKE 'fin:%' THEN status ELSE 'in_progress' END
          ELSE status
        END
      WHERE id = v_match.id;
    ELSE
      UPDATE public.matches SET player3_id = v_user,
        player3_started_at = now(),
        status = CASE WHEN status LIKE 'fin:%' THEN status ELSE 'in_progress' END
      WHERE id = v_match.id;
    END IF;
  ELSE
    v_slot := 'player1';
    v_match_id := gen_random_uuid();
    PERFORM public._account_apply_delta(v_user, 'COIN', -p_wager, 'match_entry', 'match', v_match_id::text,
      jsonb_build_object('game_id', p_game_id));
    INSERT INTO public.matches (id, game_id, wager, currency, player1_id, status, max_players)
    VALUES (v_match_id, p_game_id, p_wager, 'COIN', v_user, 'open', p_max_players)
    RETURNING * INTO v_match;
  END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = v_match.id;
  RETURN jsonb_build_object('match', to_jsonb(v_match), 'player_slot', v_slot);
END;
$function$;

-- Atomic cash match entry. This keeps the existing RPC API but moves the write to the ledger.
DROP FUNCTION IF EXISTS public.rpc_join_cash_match(text,numeric);
DROP FUNCTION IF EXISTS public.rpc_join_cash_match(text,numeric,text);
CREATE OR REPLACE FUNCTION public.rpc_join_cash_match(
  p_game_id text,
  p_entry numeric,
  p_build text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_match public.matches%ROWTYPE;
  v_match_id uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to play' USING ERRCODE='42501'; END IF;
  IF p_game_id NOT IN ('pro-golf','prime-shot','kill-the-bird','paper-glide','midnight-bowling','velocity-run','rainline')
     OR p_entry NOT IN (0.50,1,2,5,10,20) THEN
    RAISE EXCEPTION 'Invalid cash match entry';
  END IF;

  SELECT * INTO v_match FROM public.matches
   WHERE game_id = p_game_id AND currency = 'CASH' AND cash_entry = p_entry
     AND (status IN ('open','active','in_progress') OR status LIKE 'fin:%')
     AND player1_id IS DISTINCT FROM v_user AND player2_id IS NULL
     AND player3_id IS NULL
     AND COALESCE(max_players,2) = 2
   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;

  PERFORM set_config('arcade.allow_match_write', 'on', true);
  IF v_match.id IS NOT NULL THEN
    PERFORM public._account_apply_delta(v_user, 'CASH', -p_entry, 'match_entry', 'match', v_match.id::text,
      jsonb_build_object('game_id', p_game_id));
    UPDATE public.matches SET player2_id = v_user,
      player2_started_at = now(),
      client_builds = client_builds || jsonb_build_object('player2', p_build),
      status = CASE WHEN status LIKE 'fin:%' THEN status ELSE 'in_progress' END
    WHERE id = v_match.id;
  ELSE
    v_match_id := gen_random_uuid();
    PERFORM public._account_apply_delta(v_user, 'CASH', -p_entry, 'match_entry', 'match', v_match_id::text,
      jsonb_build_object('game_id', p_game_id));
    INSERT INTO public.matches (id, game_id, currency, cash_entry, player1_id, status, max_players, client_builds)
    VALUES (v_match_id, p_game_id, 'CASH', p_entry, v_user, 'open', 2, jsonb_build_object('player1', p_build))
    RETURNING * INTO v_match;
  END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = v_match.id;
  RETURN to_jsonb(v_match);
END;
$function$;

-- Authenticated score submission and atomic resolution/refund.
DROP FUNCTION IF EXISTS public.rpc_submit_match_score(uuid,text,bigint,boolean,text);
CREATE OR REPLACE FUNCTION public.rpc_submit_match_score(
  p_match_id uuid,
  p_player_slot text,
  p_score bigint,
  p_finished boolean DEFAULT true,
  p_build text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_match public.matches%ROWTYPE;
  v_fins text[] := '{}';
  v_fin_status text;
  v_required text[] := ARRAY['player1','player2'];
  v_all_joined boolean;
  v_all_finished boolean := false;
  v_timed_out boolean;
  v_winner uuid;
  v_participants integer;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to submit a score' USING ERRCODE='42501'; END IF;
  IF p_score IS NULL OR p_score < 0 OR p_score > 1000000000 THEN RAISE EXCEPTION 'Invalid score'; END IF;
  IF p_player_slot NOT IN ('player1','player2','player3') THEN RAISE EXCEPTION 'Invalid player slot'; END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF (p_player_slot = 'player1' AND v_match.player1_id IS DISTINCT FROM v_user)
     OR (p_player_slot = 'player2' AND v_match.player2_id IS DISTINCT FROM v_user)
     OR (p_player_slot = 'player3' AND v_match.player3_id IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'Score must be submitted by that player' USING ERRCODE='42501';
  END IF;
  IF v_match.status = 'complete' THEN
    RETURN jsonb_build_object('match', to_jsonb(v_match), 'resolved', true);
  END IF;
  IF v_match.status = 'cancelled' OR v_match.refunded_at IS NOT NULL THEN
    RAISE EXCEPTION 'This match was cancelled and refunded' USING ERRCODE='22023';
  END IF;
  IF (v_match.game_id = 'midnight-bowling' AND p_score > 30000)
     OR (v_match.game_id = 'pro-golf' AND p_score > 50000)
     OR (v_match.game_id IN ('prime-shot','kill-the-bird','paper-glide') AND p_score > 200000)
     OR (v_match.game_id IN ('velocity-run','rainline') AND p_score > 1000000) THEN
    RAISE EXCEPTION 'Score exceeds the maximum possible for this game' USING ERRCODE='22023';
  END IF;
  -- Plausible but unusual scores and mismatched client builds go to the
  -- admin review queue. Nothing is blocked; payouts still follow normal rules.
  IF (v_match.game_id = 'midnight-bowling' AND p_score > 15000)
     OR (v_match.game_id = 'pro-golf' AND p_score > 30000)
     OR (v_match.game_id IN ('prime-shot','kill-the-bird','paper-glide') AND p_score > 120000)
     OR (v_match.game_id IN ('velocity-run','rainline') AND p_score > 500000) THEN
    INSERT INTO public.cheat_logs (player_id, username, reason, data, lobby_id, severity, auto_banned)
    SELECT v_user, p.username, 'SCORE_FLAG',
      jsonb_build_object('match_id', p_match_id::text, 'game_id', v_match.game_id, 'score', p_score)::text,
      p_match_id, 'medium', false
    FROM public.profiles p WHERE p.id = v_user;
  END IF;
  IF p_build IS NOT NULL AND v_match.client_builds IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM jsonb_each_text(v_match.client_builds) b(slot, build)
       WHERE build IS NOT NULL AND build IS DISTINCT FROM p_build
     ) THEN
    INSERT INTO public.cheat_logs (player_id, username, reason, data, lobby_id, severity, auto_banned)
    SELECT v_user, p.username, 'BUILD_MISMATCH',
      jsonb_build_object('match_id', p_match_id::text, 'game_id', v_match.game_id, 'build', p_build,
        'expected', v_match.client_builds)::text,
      p_match_id, 'low', false
    FROM public.profiles p WHERE p.id = v_user;
  END IF;

  PERFORM set_config('arcade.allow_match_write', 'on', true);
  IF p_build IS NOT NULL THEN
    UPDATE public.matches SET client_builds = client_builds || jsonb_build_object(p_player_slot, p_build)
    WHERE id = p_match_id;
  END IF;
  IF p_player_slot = 'player1' THEN
    UPDATE public.matches SET player1_score = GREATEST(COALESCE(player1_score,0), p_score) WHERE id = p_match_id;
  ELSIF p_player_slot = 'player2' THEN
    UPDATE public.matches SET player2_score = GREATEST(COALESCE(player2_score,0), p_score) WHERE id = p_match_id;
  ELSE
    UPDATE public.matches SET player3_score = GREATEST(COALESCE(player3_score,0), p_score) WHERE id = p_match_id;
  END IF;

  IF (v_match.status || '') LIKE 'fin:%' THEN
    v_fins := string_to_array(substring(v_match.status from 5), ',');
  END IF;
  IF p_finished AND NOT p_player_slot = ANY(v_fins) THEN v_fins := array_append(v_fins, p_player_slot); END IF;
  IF v_match.player3_id IS NOT NULL THEN v_required := array_append(v_required, 'player3'); END IF;
  v_fin_status := 'fin:' || array_to_string(ARRAY(SELECT DISTINCT unnest(v_fins) ORDER BY 1), ',');
  IF v_fins <> '{}' AND v_match.status IS DISTINCT FROM v_fin_status THEN
    UPDATE public.matches SET status = v_fin_status WHERE id = p_match_id;
  END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
  v_participants := (v_match.player1_id IS NOT NULL)::int + (v_match.player2_id IS NOT NULL)::int + (v_match.player3_id IS NOT NULL)::int;
  v_all_joined := v_participants >= COALESCE(v_match.max_players,2);
  v_all_finished := v_all_joined AND (SELECT bool_and(slot = ANY(v_fins)) FROM unnest(v_required) slot);
  v_timed_out := public._match_deadlines_expired(v_match);

  IF v_all_finished OR (v_timed_out AND v_all_joined AND v_match.status <> 'complete') THEN
    v_winner := public._match_top_winner(v_match);
    UPDATE public.matches SET status = 'complete', winner_id = v_winner WHERE id = p_match_id;
  END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
  RETURN jsonb_build_object('match', to_jsonb(v_match), 'resolved', v_match.status = 'complete');
END;
$function$;

-- Participants can ask the server to resolve an abandoned match. Idempotent.
CREATE OR REPLACE FUNCTION public.rpc_sweep_match(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_match public.matches%ROWTYPE;
  v_winner uuid;
  v_participants integer;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF v_user IS DISTINCT FROM v_match.player1_id AND v_user IS DISTINCT FROM v_match.player2_id
     AND v_user IS DISTINCT FROM v_match.player3_id THEN
    RAISE EXCEPTION 'Only participants can resolve this match' USING ERRCODE='42501';
  END IF;
  IF v_match.status = 'cancelled' OR v_match.refunded_at IS NOT NULL THEN
    RAISE EXCEPTION 'This match was cancelled and refunded' USING ERRCODE='22023';
  END IF;
  PERFORM set_config('arcade.allow_match_write', 'on', true);
  v_participants := (v_match.player1_id IS NOT NULL)::int + (v_match.player2_id IS NOT NULL)::int + (v_match.player3_id IS NOT NULL)::int;
  IF v_match.status <> 'complete'
     AND v_participants < COALESCE(v_match.max_players, 2)
     AND COALESCE(v_match.created_at, now()) <= now() - interval '24 hours' THEN
    -- An unfilled match can never resolve. Keep entries open for matching all
    -- day, then release the waiting player's entry once it is clearly stale.
    PERFORM public._match_refund_all(p_match_id);
    UPDATE public.matches SET status = 'cancelled', refunded_at = COALESCE(refunded_at, now()) WHERE id = p_match_id;
    SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
    RETURN jsonb_build_object('match', to_jsonb(v_match), 'cancelled', true);
  END IF;
  IF v_match.status <> 'complete'
     AND v_participants >= COALESCE(v_match.max_players, 2)
     AND public._match_deadlines_expired(v_match) THEN
    v_winner := public._match_top_winner(v_match);
    UPDATE public.matches SET status = 'complete', winner_id = v_winner WHERE id = p_match_id;
  END IF;
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
  RETURN jsonb_build_object('match', to_jsonb(v_match));
END;
$function$;

-- Replace reveal payout internals with ledger writes while preserving the API.
CREATE OR REPLACE FUNCTION public.rpc_reveal_match(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_match public.matches%ROWTYPE;
  v_reveal public.match_reveals%ROWTYPE;
  v_house uuid := '1a2b3c4d-5e6f-7081-9203-4b5c6d7e8f90';
  v_count integer;
  v_entry numeric; v_total numeric; v_fee numeric; v_prize numeric;
  v_existing_payout numeric; v_winner_score numeric; v_paid boolean := false;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to reveal a result' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF v_user IS DISTINCT FROM v_match.player1_id AND v_user IS DISTINCT FROM v_match.player2_id
     AND v_user IS DISTINCT FROM v_match.player3_id THEN
    RAISE EXCEPTION 'Only participants can reveal this match' USING ERRCODE='42501';
  END IF;
  IF v_match.status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'This match is not complete yet'; END IF;
  IF v_match.refunded_at IS NOT NULL AND v_match.winner_id IS NOT NULL THEN
    RAISE EXCEPTION 'Refunded matches cannot be revealed' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_reveal FROM public.match_reveals WHERE match_id = p_match_id AND player_id = v_user;
  IF FOUND THEN RETURN to_jsonb(v_reveal) || jsonb_build_object('already_revealed', true, 'credited_now', false); END IF;
  v_entry := CASE WHEN v_match.currency = 'CASH' THEN v_match.cash_entry ELSE v_match.wager END;
  IF v_match.currency NOT IN ('CASH','COIN') OR v_entry IS NULL OR v_entry <= 0 THEN RAISE EXCEPTION 'Invalid entry amount'; END IF;
  IF v_match.winner_id IS NULL THEN
    -- Tie or abandoned result: refund every entry once, then record the
    -- outcome so both players see a resolved result instead of an error.
    v_paid := v_match.refunded_at IS NULL;
    PERFORM public._match_refund_all(p_match_id);
    INSERT INTO public.match_reveals (match_id, player_id, outcome, payout_amount, currency, credited_now)
    VALUES (p_match_id, v_user, 'refunded', v_entry, v_match.currency, v_paid)
    RETURNING * INTO v_reveal;
    RETURN to_jsonb(v_reveal) || jsonb_build_object('already_revealed', false);
  END IF;
  IF v_match.winner_id IS DISTINCT FROM v_match.player1_id AND v_match.winner_id IS DISTINCT FROM v_match.player2_id
     AND v_match.winner_id IS DISTINCT FROM v_match.player3_id THEN RAISE EXCEPTION 'Invalid match winner'; END IF;
  v_count := COALESCE(v_match.max_players,2);
  IF v_count NOT IN (2,3) OR v_match.player1_id IS NULL OR v_match.player2_id IS NULL
     OR (v_count = 3 AND v_match.player3_id IS NULL) THEN RAISE EXCEPTION 'Invalid participant count'; END IF;
  IF v_user <> v_match.winner_id THEN
    INSERT INTO public.match_reveals (match_id, player_id, outcome, payout_amount, currency)
    VALUES (p_match_id, v_user, 'lost', 0, v_match.currency) RETURNING * INTO v_reveal;
    RETURN to_jsonb(v_reveal) || jsonb_build_object('already_revealed', false);
  END IF;
  v_total := v_entry * v_count;
  v_fee := CASE WHEN v_match.currency = 'CASH' THEN round(v_total * 0.15,2) ELSE round(v_total * 0.15) END;
  v_prize := v_total - v_fee;
  IF v_match.settled_at IS NULL THEN
    SELECT payout_amount INTO v_existing_payout
    FROM public.fees_ledger
    WHERE match_id = p_match_id AND winner_id = v_user
    ORDER BY created_at DESC LIMIT 1;

    IF v_existing_payout IS NOT NULL THEN
      -- Older paid matches may have a ledger row but no settled_at because the
      -- column was added later. Preserve the receipt without paying again.
      v_prize := v_existing_payout;
      PERFORM set_config('arcade.allow_match_write', 'on', true);
      UPDATE public.matches SET settled_at = now() WHERE id = p_match_id;
    ELSE
      IF EXISTS (SELECT 1 FROM public.fees_ledger WHERE match_id = p_match_id) THEN
        RAISE EXCEPTION 'Payment history needs review before claiming';
      END IF;
      SELECT score INTO v_winner_score FROM (VALUES
        (v_match.player1_id, v_match.player1_score),(v_match.player2_id, v_match.player2_score),(v_match.player3_id, v_match.player3_score)
      ) players(id, score) WHERE id = v_match.winner_id;
      IF v_winner_score IS NULL OR v_winner_score < 0 THEN RAISE EXCEPTION 'Winner has no valid score'; END IF;
      IF EXISTS (SELECT 1 FROM (VALUES
        (v_match.player1_id, v_match.player1_score),(v_match.player2_id, v_match.player2_score),(v_match.player3_id, v_match.player3_score)
      ) players(id, score) WHERE id IS NOT NULL AND id <> v_match.winner_id AND score >= v_winner_score) THEN
        RAISE EXCEPTION 'Winner does not have the highest score';
      END IF;
      IF (v_match.player1_score IS NULL OR v_match.player2_score IS NULL OR (v_count=3 AND v_match.player3_score IS NULL))
         AND (v_match.created_at IS NULL OR v_match.created_at > now() - interval '10 minutes') THEN
        RAISE EXCEPTION 'Opponent still has time to finish';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_house) THEN RAISE EXCEPTION 'Winner or house profile is missing'; END IF;
      PERFORM public._account_apply_delta(v_user, v_match.currency, v_prize, 'match_prize', 'match', p_match_id::text,
        jsonb_build_object('game_id', v_match.game_id));
      PERFORM public._account_apply_delta(v_house, v_match.currency, v_fee, 'match_fee', 'match', p_match_id::text,
        jsonb_build_object('game_id', v_match.game_id, 'winner_id', v_user));
      INSERT INTO public.fees_ledger (match_id, game_id, winner_id, total_entry, fee_amount, payout_amount, currency)
      VALUES (p_match_id, v_match.game_id, v_user, v_total, v_fee, v_prize, v_match.currency);
      PERFORM set_config('arcade.allow_match_write', 'on', true);
      UPDATE public.matches SET settled_at = now() WHERE id = p_match_id;
      v_paid := true;
    END IF;
  ELSE
    SELECT payout_amount INTO v_prize FROM public.fees_ledger WHERE match_id = p_match_id AND winner_id = v_user ORDER BY created_at DESC LIMIT 1;
    IF v_prize IS NULL THEN RAISE EXCEPTION 'Previously settled payment needs review'; END IF;
  END IF;
  INSERT INTO public.match_reveals (match_id, player_id, outcome, payout_amount, currency, credited_now)
  VALUES (p_match_id, v_user, 'won', v_prize, v_match.currency, v_paid) RETURNING * INTO v_reveal;
  RETURN to_jsonb(v_reveal) || jsonb_build_object('already_revealed', false);
END;
$function$;

-- One-time audited signup bonus. The browser creates the profile; the server owns the grant.
CREATE OR REPLACE FUNCTION public.rpc_grant_signup_bonus()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_balance numeric;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='42501'; END IF;
  v_balance := public._account_apply_delta(
    v_user, 'COIN', 1000, 'signup_bonus', 'profile', v_user::text, '{}'::jsonb
  );
  RETURN jsonb_build_object('coin_balance', v_balance);
END;
$function$;

-- Server-selected free spin prize. Frontend animation remains cosmetic.
CREATE OR REPLACE FUNCTION public.rpc_claim_free_spin()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_username text;
  v_last timestamptz;
  v_roll integer := floor(random() * 25)::int;
  v_amount numeric;
  v_jackpot boolean := false;
  v_spin uuid := gen_random_uuid();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to spin' USING ERRCODE='42501'; END IF;
  SELECT username, last_daily_at INTO v_username, v_last FROM public.profiles WHERE id = v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  IF v_last IS NOT NULL AND v_last > now() - interval '6 hours' THEN RAISE EXCEPTION 'Free spin is still cooling down'; END IF;
  v_amount := CASE WHEN v_roll < 1 THEN 0.50 WHEN v_roll < 3 THEN 0.40 WHEN v_roll < 6 THEN 0.30 WHEN v_roll < 10 THEN 0.25 WHEN v_roll < 15 THEN 0.10 ELSE 0.05 END;
  v_jackpot := v_amount = 0.50;
  PERFORM set_config('arcade.allow_sensitive_write', 'on', true);
  UPDATE public.profiles SET last_daily_at = now() WHERE id = v_user;
  INSERT INTO public.spin_wheel_log (user_id, username, amount, is_jackpot)
  VALUES (v_user, v_username, v_amount, v_jackpot);
  PERFORM public._account_apply_delta(v_user, 'CASH', v_amount, 'free_spin', 'spin', v_spin::text, jsonb_build_object('jackpot', v_jackpot));
  RETURN jsonb_build_object('spin_id', v_spin, 'amount', v_amount, 'jackpot', v_jackpot, 'last_daily_at', now());
END;
$function$;

-- Race entry and result reveal records.
ALTER TABLE public.race_lobbies ADD COLUMN IF NOT EXISTS settled_at timestamptz;
ALTER TABLE public.race_lobbies ADD COLUMN IF NOT EXISTS countdown_started_at timestamptz;
ALTER TABLE public.race_lobbies ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE public.race_participants ADD COLUMN IF NOT EXISTS click_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.race_participants ADD COLUMN IF NOT EXISTS fatigue numeric NOT NULL DEFAULT 0;
ALTER TABLE public.race_participants ADD COLUMN IF NOT EXISTS last_click_at timestamptz;
ALTER TABLE public.race_participants ADD COLUMN IF NOT EXISTS entry_paid boolean NOT NULL DEFAULT false;
ALTER TABLE public.race_participants ADD COLUMN IF NOT EXISTS forfeited_at timestamptz;
ALTER TABLE public.fees_ledger ADD COLUMN IF NOT EXISTS race_lobby_id uuid;

CREATE TABLE IF NOT EXISTS public.race_reveals (
  race_lobby_id uuid NOT NULL REFERENCES public.race_lobbies(id),
  player_id uuid NOT NULL REFERENCES public.profiles(id),
  outcome text NOT NULL CHECK (outcome IN ('won','lost','refunded')),
  payout_amount numeric NOT NULL CHECK (payout_amount >= 0),
  currency text NOT NULL CHECK (currency IN ('CASH','COIN')),
  credited_now boolean NOT NULL DEFAULT false,
  revealed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (race_lobby_id, player_id)
);
ALTER TABLE public.race_reveals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.race_reveals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.race_reveals TO authenticated;
DO $block$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='race_reveals' AND policyname='race_reveals_select_own') THEN
    CREATE POLICY race_reveals_select_own ON public.race_reveals FOR SELECT TO authenticated USING (player_id = auth.uid());
  END IF;
END;
$block$;

-- Older clients could create duplicate waiting lobbies. Keep the fullest/oldest
-- lobby per race configuration, refund displaced entries, and close the rest.
DO $cleanup_duplicate_races$
DECLARE
  v_duplicate record;
  v_lobby public.race_lobbies%ROWTYPE;
  v_participant public.race_participants%ROWTYPE;
  v_keep uuid;
BEGIN
  FOR v_duplicate IN
    SELECT distance, entry_fee, currency, max_players
    FROM public.race_lobbies
    WHERE status = 'waiting'
    GROUP BY distance, entry_fee, currency, max_players
    HAVING count(*) > 1
  LOOP
    SELECT l.id INTO v_keep
    FROM public.race_lobbies l
    WHERE l.status = 'waiting'
      AND l.distance IS NOT DISTINCT FROM v_duplicate.distance
      AND l.entry_fee IS NOT DISTINCT FROM v_duplicate.entry_fee
      AND l.currency IS NOT DISTINCT FROM v_duplicate.currency
      AND l.max_players IS NOT DISTINCT FROM v_duplicate.max_players
    ORDER BY (SELECT count(*) FROM public.race_participants p WHERE p.lobby_id = l.id) DESC,
             l.created_at ASC NULLS LAST,
             l.id ASC
    LIMIT 1;

    FOR v_lobby IN
      SELECT * FROM public.race_lobbies l
      WHERE l.status = 'waiting'
        AND l.id <> v_keep
        AND l.distance IS NOT DISTINCT FROM v_duplicate.distance
        AND l.entry_fee IS NOT DISTINCT FROM v_duplicate.entry_fee
        AND l.currency IS NOT DISTINCT FROM v_duplicate.currency
        AND l.max_players IS NOT DISTINCT FROM v_duplicate.max_players
    LOOP
      FOR v_participant IN
        SELECT * FROM public.race_participants WHERE lobby_id = v_lobby.id
      LOOP
        IF v_lobby.currency IN ('CASH','COIN') AND COALESCE(v_lobby.entry_fee,0) > 0 THEN
          PERFORM public._account_apply_delta(
            v_participant.player_id,
            v_lobby.currency,
            v_lobby.entry_fee,
            'race_cleanup_refund',
            'race',
            v_lobby.id::text || ':' || v_participant.player_id::text,
            jsonb_build_object('reason','duplicate_waiting_lobby')
          );
        END IF;
      END LOOP;
      DELETE FROM public.race_participants WHERE lobby_id = v_lobby.id;
      UPDATE public.race_lobbies
      SET status = 'cancelled', current_players = 0, finished_at = COALESCE(finished_at, now())
      WHERE id = v_lobby.id;
    END LOOP;
  END LOOP;
END;
$cleanup_duplicate_races$;

CREATE UNIQUE INDEX IF NOT EXISTS race_one_waiting_lobby
  ON public.race_lobbies (distance, entry_fee, currency, max_players)
  WHERE status = 'waiting';

CREATE OR REPLACE FUNCTION public.rpc_join_race(
  p_distance integer,
  p_entry_fee numeric,
  p_currency text,
  p_max_players integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_username text;
  v_lobby public.race_lobbies%ROWTYPE;
  v_part public.race_participants%ROWTYPE;
  v_stale record;
  v_lane integer;
  v_count integer;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to race' USING ERRCODE='42501'; END IF;
  IF p_distance NOT IN (100,200,400) OR p_max_players NOT IN (2,3)
     OR p_currency NOT IN ('CASH','COIN')
     OR (p_currency='CASH' AND p_entry_fee NOT IN (0.25,0.50,1,2,5,10,25))
     OR (p_currency='COIN' AND p_entry_fee NOT IN (50,100,500)) THEN
    RAISE EXCEPTION 'Invalid race entry';
  END IF;
  SELECT username INTO v_username FROM public.profiles WHERE id = v_user;

  -- Leaving a waiting race refunds each prior entry once.
  FOR v_stale IN
    SELECT p.id AS participant_id, p.entry_paid, l.* FROM public.race_participants p
    JOIN public.race_lobbies l ON l.id = p.lobby_id
    WHERE p.player_id = v_user AND l.status = 'waiting'
  LOOP
    IF v_stale.entry_paid THEN
      PERFORM public._account_apply_delta(v_user, v_stale.currency, v_stale.entry_fee, 'race_refund', 'race', v_stale.id::text, '{}'::jsonb);
    END IF;
    DELETE FROM public.race_participants WHERE id = v_stale.participant_id;
    UPDATE public.race_lobbies SET current_players = (SELECT count(*) FROM public.race_participants WHERE lobby_id = v_stale.id) WHERE id = v_stale.id;
  END LOOP;

  RAISE EXCEPTION 'Speed Dash has been retired' USING ERRCODE='22023';

  <<join_retry>>
  LOOP
    SELECT * INTO v_lobby FROM public.race_lobbies
     WHERE distance=p_distance AND entry_fee=p_entry_fee AND currency=p_currency
       AND max_players=p_max_players AND status='waiting'
       AND COALESCE(current_players,0) < p_max_players
     ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      BEGIN
        INSERT INTO public.race_lobbies(distance, entry_fee, currency, status, max_players, current_players)
        VALUES (p_distance,p_entry_fee,p_currency,'waiting',p_max_players,0) RETURNING * INTO v_lobby;
      EXCEPTION WHEN unique_violation THEN CONTINUE join_retry; END;
    END IF;
    SELECT count(*) INTO v_count FROM public.race_participants WHERE lobby_id=v_lobby.id;
    IF v_count < v_lobby.max_players THEN EXIT; END IF;
    UPDATE public.race_lobbies SET current_players = v_count WHERE id = v_lobby.id;
  END LOOP;

  SELECT * INTO v_part FROM public.race_participants WHERE lobby_id=v_lobby.id AND player_id=v_user;
  IF NOT FOUND THEN
    SELECT COALESCE(min(lane),1) INTO v_lane FROM generate_series(1,v_lobby.max_players) lane
     WHERE lane NOT IN (SELECT lane FROM public.race_participants WHERE lobby_id=v_lobby.id);
    PERFORM public._account_apply_delta(v_user,p_currency,-p_entry_fee,'race_entry','race',v_lobby.id::text,
      jsonb_build_object('distance',p_distance));
    INSERT INTO public.race_participants(lobby_id,player_id,username,lane,position,entry_paid)
    VALUES(v_lobby.id,v_user,v_username,v_lane,0,true) RETURNING * INTO v_part;
    UPDATE public.race_lobbies SET current_players=(SELECT count(*) FROM public.race_participants WHERE lobby_id=v_lobby.id) WHERE id=v_lobby.id;
  END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=v_lobby.id;
  RETURN jsonb_build_object('lobby',to_jsonb(v_lobby),'participant',to_jsonb(v_part));
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_race_ready(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE v_lobby public.race_lobbies%ROWTYPE; v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Race not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=auth.uid()) THEN
    RAISE EXCEPTION 'Only participants can start this race' USING ERRCODE='42501';
  END IF;
  SELECT count(*) INTO v_count FROM public.race_participants WHERE lobby_id=p_lobby_id;
  IF v_lobby.status='waiting' AND v_count >= v_lobby.max_players THEN
    UPDATE public.race_lobbies SET status='countdown', countdown_started_at=now() WHERE id=p_lobby_id RETURNING * INTO v_lobby;
  END IF;
  RETURN to_jsonb(v_lobby);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_race_begin(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE v_lobby public.race_lobbies%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Race not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=auth.uid()) THEN
    RAISE EXCEPTION 'Only participants can start this race' USING ERRCODE='42501';
  END IF;
  IF v_lobby.status='countdown' AND v_lobby.countdown_started_at <= now() - interval '4 seconds' THEN
    UPDATE public.race_lobbies SET status='racing', started_at=COALESCE(started_at,now()) WHERE id=p_lobby_id RETURNING * INTO v_lobby;
  END IF;
  RETURN to_jsonb(v_lobby);
END;
$function$;

-- Every accepted click is server-generated, rate-limited, and recorded.
CREATE OR REPLACE FUNCTION public.rpc_race_click(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_lobby public.race_lobbies%ROWTYPE;
  v_part public.race_participants%ROWTYPE;
  v_elapsed_ms numeric;
  v_increment numeric := 0;
  v_fatigue numeric;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND OR v_lobby.status <> 'racing' THEN RAISE EXCEPTION 'Race is not active'; END IF;
  SELECT * INTO v_part FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only participants can race' USING ERRCODE='42501'; END IF;
  v_elapsed_ms := COALESCE(EXTRACT(epoch FROM now()-v_part.last_click_at)*1000, 999999);
  IF v_elapsed_ms < 70 THEN
    RETURN jsonb_build_object('accepted',false,'increment',0,'position',v_part.position,'fatigue',v_part.fatigue,'reason','too_fast');
  END IF;
  v_fatigue := GREATEST(0,COALESCE(v_part.fatigue,0) - v_elapsed_ms*0.00018);
  v_fatigue := LEAST(1,v_fatigue + CASE WHEN v_elapsed_ms<60 THEN .15 WHEN v_elapsed_ms<100 THEN .10 WHEN v_elapsed_ms<150 THEN .06 WHEN v_elapsed_ms<250 THEN .03 WHEN v_elapsed_ms<400 THEN .01 ELSE 0 END);
  v_increment := (1.2 + random()*0.6) * GREATEST(.1,1-v_fatigue*.9);
  UPDATE public.race_participants
    SET position=LEAST(v_lobby.distance, COALESCE(position,0)+v_increment),
        click_count=click_count+1,fatigue=v_fatigue,last_click_at=now(),
        finished_at=CASE WHEN COALESCE(position,0)+v_increment >= v_lobby.distance THEN now() ELSE finished_at END,
        placement=CASE WHEN COALESCE(position,0)+v_increment >= v_lobby.distance THEN 1 ELSE placement END
    WHERE id=v_part.id RETURNING * INTO v_part;
  IF v_part.position >= v_lobby.distance AND v_lobby.winner_id IS NULL THEN
    UPDATE public.race_lobbies SET status='complete',winner_id=v_user,finished_at=now() WHERE id=p_lobby_id RETURNING * INTO v_lobby;
  END IF;
  RETURN jsonb_build_object('accepted',true,'increment',v_increment,'position',v_part.position,'fatigue',v_part.fatigue,'finished',v_part.position>=v_lobby.distance,'winner_id',v_lobby.winner_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_race_forfeit(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid:=auth.uid(); v_lobby public.race_lobbies%ROWTYPE; v_part public.race_participants%ROWTYPE; v_other uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND OR v_lobby.status <> 'racing' THEN RAISE EXCEPTION 'Only active races can be forfeited'; END IF;
  SELECT * INTO v_part FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participant not found'; END IF;
  UPDATE public.race_participants SET forfeited_at=now(), finished_at=now() WHERE id=v_part.id;
  SELECT player_id INTO v_other FROM public.race_participants
   WHERE lobby_id=p_lobby_id AND player_id IS DISTINCT FROM v_user AND forfeited_at IS NULL
   ORDER BY lane LIMIT 1;
  IF (SELECT count(*) FROM public.race_participants WHERE lobby_id=p_lobby_id)=2 AND v_other IS NOT NULL THEN
    UPDATE public.race_lobbies SET status='complete',winner_id=v_other,finished_at=now() WHERE id=p_lobby_id RETURNING * INTO v_lobby;
  END IF;
  RETURN to_jsonb(v_lobby);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_race_cancel(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE v_lobby public.race_lobbies%ROWTYPE; v_part public.race_participants%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND OR v_lobby.status <> 'waiting' THEN RAISE EXCEPTION 'Only waiting races can be cancelled'; END IF;
  SELECT * INTO v_part FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participant not found'; END IF;
  IF v_part.entry_paid THEN
    PERFORM public._account_apply_delta(v_part.player_id,v_lobby.currency,v_lobby.entry_fee,'race_refund','race',v_lobby.id::text,'{}'::jsonb);
  END IF;
  DELETE FROM public.race_participants WHERE id=v_part.id;
  UPDATE public.race_lobbies SET current_players=(SELECT count(*) FROM public.race_participants WHERE lobby_id=p_lobby_id) WHERE id=p_lobby_id;
  RETURN jsonb_build_object('cancelled',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_reveal_race(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid:=auth.uid(); v_lobby public.race_lobbies%ROWTYPE; v_reveal public.race_reveals%ROWTYPE;
  v_count integer; v_total numeric; v_fee numeric; v_prize numeric; v_existing_payout numeric; v_paid boolean:=false;
  v_house uuid:='1a2b3c4d-5e6f-7081-9203-4b5c6d7e8f90';
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to reveal a result' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Race not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.race_participants WHERE lobby_id=p_lobby_id AND player_id=v_user) THEN
    RAISE EXCEPTION 'Only participants can reveal this race' USING ERRCODE='42501';
  END IF;
  IF v_lobby.status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'This race is not complete yet'; END IF;
  SELECT * INTO v_reveal FROM public.race_reveals WHERE race_lobby_id=p_lobby_id AND player_id=v_user;
  IF FOUND THEN RETURN to_jsonb(v_reveal)||jsonb_build_object('already_revealed',true,'credited_now',false); END IF;
  IF v_lobby.winner_id IS NULL THEN RAISE EXCEPTION 'No winning payout to reveal'; END IF;
  SELECT count(*) INTO v_count FROM public.race_participants WHERE lobby_id=p_lobby_id;
  IF v_count < 2 OR v_lobby.entry_fee IS NULL OR v_lobby.entry_fee <= 0 THEN RAISE EXCEPTION 'Invalid race payout'; END IF;
  IF v_user <> v_lobby.winner_id THEN
    INSERT INTO public.race_reveals(race_lobby_id,player_id,outcome,payout_amount,currency)
    VALUES(p_lobby_id,v_user,'lost',0,v_lobby.currency) RETURNING * INTO v_reveal;
    RETURN to_jsonb(v_reveal)||jsonb_build_object('already_revealed',false);
  END IF;
  v_total:=v_lobby.entry_fee*v_count;
  v_fee:=CASE WHEN v_lobby.currency='CASH' THEN round(v_total*.15,2) ELSE round(v_total*.15) END;
  v_prize:=v_total-v_fee;
  IF v_lobby.settled_at IS NULL THEN
    SELECT payout_amount INTO v_existing_payout
    FROM public.fees_ledger
    WHERE race_lobby_id=p_lobby_id AND winner_id=v_user
    ORDER BY created_at DESC LIMIT 1;

    IF v_existing_payout IS NOT NULL THEN
      -- Historical races can have a ledger row but no settled_at. Show the old
      -- payout receipt without crediting the winner or house again.
      v_prize:=v_existing_payout;
      UPDATE public.race_lobbies SET settled_at=now() WHERE id=p_lobby_id;
    ELSE
      IF EXISTS(SELECT 1 FROM public.fees_ledger WHERE race_lobby_id=p_lobby_id) THEN
        RAISE EXCEPTION 'Payment history needs review before claiming';
      END IF;
      PERFORM public._account_apply_delta(v_user,v_lobby.currency,v_prize,'race_prize','race',p_lobby_id::text,'{}'::jsonb);
      PERFORM public._account_apply_delta(v_house,v_lobby.currency,v_fee,'race_fee','race',p_lobby_id::text,jsonb_build_object('winner_id',v_user));
      INSERT INTO public.fees_ledger(race_lobby_id,game_id,winner_id,total_entry,fee_amount,payout_amount,currency)
      VALUES(p_lobby_id,'speed-dash',v_user,v_total,v_fee,v_prize,v_lobby.currency);
      UPDATE public.race_lobbies SET settled_at=now() WHERE id=p_lobby_id;
      v_paid:=true;
    END IF;
  ELSE
    SELECT payout_amount INTO v_prize FROM public.fees_ledger WHERE race_lobby_id=p_lobby_id AND winner_id=v_user ORDER BY created_at DESC LIMIT 1;
    IF v_prize IS NULL THEN RAISE EXCEPTION 'Previously settled payment needs review'; END IF;
  END IF;
  INSERT INTO public.race_reveals(race_lobby_id,player_id,outcome,payout_amount,currency,credited_now)
  VALUES(p_lobby_id,v_user,'won',v_prize,v_lobby.currency,v_paid) RETURNING * INTO v_reveal;
  RETURN to_jsonb(v_reveal)||jsonb_build_object('already_revealed',false);
END;
$function$;

-- Payment webhook and withdrawal-review primitives.
ALTER TABLE public.deposits ADD COLUMN IF NOT EXISTS external_id text;
CREATE UNIQUE INDEX IF NOT EXISTS deposits_external_id_key ON public.deposits(external_id) WHERE external_id IS NOT NULL;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS lightning_invoice text;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS reviewed_by uuid;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS review_notes text;

CREATE OR REPLACE FUNCTION public.rpc_credit_deposit(
  p_user_id uuid, p_amount numeric, p_provider text, p_external_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE v_deposit public.deposits%ROWTYPE;
BEGIN
  IF NOT public.is_admin() AND COALESCE(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'Only payment webhooks or admins can credit deposits' USING ERRCODE='42501';
  END IF;
  IF p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_provider IS NULL OR p_external_id IS NULL THEN
    RAISE EXCEPTION 'Invalid deposit';
  END IF;
  INSERT INTO public.deposits(user_id,cash_amount,provider,status,external_id)
  VALUES(p_user_id,p_amount,p_provider,'completed',p_external_id)
  ON CONFLICT (external_id) DO NOTHING RETURNING * INTO v_deposit;
  IF v_deposit.id IS NULL THEN
    SELECT * INTO v_deposit FROM public.deposits WHERE external_id=p_external_id;
  ELSE
    PERFORM public._account_apply_delta(p_user_id,'CASH',p_amount,'deposit','deposit',v_deposit.id::text,
      jsonb_build_object('provider',p_provider,'external_id',p_external_id));
  END IF;
  RETURN to_jsonb(v_deposit);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_request_withdrawal(
  p_amount numeric, p_lightning_invoice text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE v_user uuid:=auth.uid(); v_profile public.profiles%ROWTYPE; v_row public.withdrawals%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in to withdraw' USING ERRCODE='42501'; END IF;
  IF p_amount IS NULL OR p_amount < 5 OR p_lightning_invoice IS NULL OR lower(p_lightning_invoice) NOT LIKE 'ln%' THEN
    RAISE EXCEPTION 'Invalid withdrawal request';
  END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id=v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  IF COALESCE(lower(v_profile.kyc_status),'') NOT IN ('approved','verified') THEN
    RAISE EXCEPTION 'KYC approval is required before withdrawing';
  END IF;
  INSERT INTO public.withdrawals(user_id,amount_cash,lightning_invoice,status)
  VALUES(v_user,p_amount,p_lightning_invoice,'pending_review') RETURNING * INTO v_row;
  PERFORM public._account_apply_delta(v_user,'CASH',-p_amount,'withdrawal_hold','withdrawal',v_row.id::text,'{}'::jsonb);
  RETURN to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_withdrawals()
RETURNS SETOF public.withdrawals
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT * FROM public.withdrawals ORDER BY created_at DESC LIMIT 500;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_review_withdrawal(
  p_withdrawal_id uuid, p_action text, p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE v_row public.withdrawals%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  IF p_action NOT IN ('approve','reject','paid') THEN RAISE EXCEPTION 'Invalid review action'; END IF;
  SELECT * INTO v_row FROM public.withdrawals WHERE id=p_withdrawal_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal not found'; END IF;
  IF v_row.status NOT IN ('pending_review','pending','approved') THEN RAISE EXCEPTION 'Withdrawal is already closed'; END IF;
  IF p_action='reject' THEN
    PERFORM public._account_apply_delta(v_row.user_id,'CASH',v_row.amount_cash,'withdrawal_rejected','withdrawal',v_row.id::text,'{}'::jsonb);
    UPDATE public.withdrawals SET status='rejected',reviewed_by=auth.uid(),reviewed_at=now(),review_notes=p_notes WHERE id=v_row.id RETURNING * INTO v_row;
  ELSIF p_action='approve' THEN
    UPDATE public.withdrawals SET status='approved',reviewed_by=auth.uid(),reviewed_at=now(),review_notes=p_notes WHERE id=v_row.id RETURNING * INTO v_row;
  ELSE
    IF v_row.status <> 'approved' THEN RAISE EXCEPTION 'Approve the withdrawal before marking it paid'; END IF;
    UPDATE public.withdrawals SET status='paid',reviewed_by=auth.uid(),reviewed_at=COALESCE(reviewed_at,now()),review_notes=COALESCE(p_notes,review_notes) WHERE id=v_row.id RETURNING * INTO v_row;
  END IF;
  RETURN to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_adjust_balance(
  p_user_id uuid, p_currency text, p_amount numeric, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE v_balance numeric;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) < 3 THEN RAISE EXCEPTION 'An audit reason is required'; END IF;
  v_balance := public._account_apply_delta(p_user_id,p_currency,p_amount,'admin_adjustment',NULL,NULL,jsonb_build_object('reason',p_reason));
  RETURN jsonb_build_object('balance',v_balance);
END;
$function$;

-- Anti-cheat self-ban. The client can only ban its own account through the
-- audited sensitive-write path; ban fields cannot be written directly.
CREATE OR REPLACE FUNCTION public.rpc_self_ban(
  p_days integer DEFAULT 7,
  p_reason text DEFAULT 'Anti-cheat'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in' USING ERRCODE='42501'; END IF;
  PERFORM set_config('arcade.allow_sensitive_write', 'on', true);
  UPDATE public.profiles SET
    banned_until = now() + make_interval(days => LEAST(GREATEST(COALESCE(p_days, 7), 1), 36500)),
    ban_reason = left(COALESCE(p_reason, 'Anti-cheat'), 300),
    ban_count = COALESCE(ban_count, 0) + 1
  WHERE id = v_user RETURNING * INTO v_profile;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  RETURN jsonb_build_object('banned_until', v_profile.banned_until);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_set_ban(
  p_user_id uuid,
  p_banned_until timestamptz,
  p_reason text DEFAULT NULL,
  p_increment boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  PERFORM set_config('arcade.allow_sensitive_write', 'on', true);
  UPDATE public.profiles SET
    banned_until = p_banned_until,
    ban_reason = p_reason,
    ban_count = CASE
      WHEN p_banned_until IS NOT NULL AND p_increment THEN COALESCE(ban_count, 0) + 1
      ELSE ban_count
    END
  WHERE id = p_user_id RETURNING * INTO v_profile;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  RETURN jsonb_build_object('banned_until', v_profile.banned_until, 'ban_count', v_profile.ban_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_set_kyc(
  p_user_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  IF p_status IS NULL OR length(trim(p_status)) < 2 OR length(p_status) > 40 THEN
    RAISE EXCEPTION 'Invalid KYC status';
  END IF;
  PERFORM set_config('arcade.allow_sensitive_write', 'on', true);
  UPDATE public.profiles SET kyc_status = p_status WHERE id = p_user_id RETURNING * INTO v_profile;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  RETURN jsonb_build_object('kyc_status', v_profile.kyc_status);
END;
$function$;

-- Called only by the KYC vendor webhook running as service_role.
CREATE OR REPLACE FUNCTION public.rpc_service_set_kyc_status(
  p_user_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE='42501';
  END IF;
  IF p_status NOT IN ('unverified','pending','approved','rejected','verified') THEN
    RAISE EXCEPTION 'Invalid KYC status';
  END IF;
  PERFORM set_config('arcade.allow_sensitive_write', 'on', true);
  UPDATE public.profiles SET kyc_status = p_status WHERE id = p_user_id RETURNING * INTO v_profile;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  RETURN jsonb_build_object('kyc_status', v_profile.kyc_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_cancel_match(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE
  v_match public.matches%ROWTYPE;
  v_players integer;
  v_entry numeric;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_match FROM public.matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF v_match.status = 'complete' OR v_match.refunded_at IS NOT NULL THEN RAISE EXCEPTION 'Match is already closed'; END IF;
  v_players := (v_match.player1_id IS NOT NULL)::int + (v_match.player2_id IS NOT NULL)::int + (v_match.player3_id IS NOT NULL)::int;
  v_entry := CASE WHEN v_match.currency='CASH' THEN COALESCE(v_match.cash_entry,0) ELSE COALESCE(v_match.wager,0) END;
  PERFORM public._match_refund_all(p_match_id);
  PERFORM set_config('arcade.allow_match_write','on',true);
  UPDATE public.matches SET status='cancelled', winner_id=NULL, refunded_at=COALESCE(refunded_at,now()) WHERE id=p_match_id;
  RETURN jsonb_build_object('cancelled',true,'refunded_players',v_players,'refunded_amount',v_entry*v_players,'currency',v_match.currency);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_cancel_race_lobby(p_lobby_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE
  v_lobby public.race_lobbies%ROWTYPE;
  v_part public.race_participants%ROWTYPE;
  v_refunded integer := 0;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lobby FROM public.race_lobbies WHERE id=p_lobby_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Race lobby not found'; END IF;
  IF v_lobby.status <> 'waiting' THEN RAISE EXCEPTION 'Only waiting races can be cancelled'; END IF;
  FOR v_part IN SELECT * FROM public.race_participants WHERE lobby_id=p_lobby_id FOR UPDATE LOOP
    IF v_part.entry_paid THEN
      PERFORM public._account_apply_delta(
        v_part.player_id,v_lobby.currency,v_lobby.entry_fee,'race_admin_refund','race',
        v_lobby.id::text || ':' || v_part.player_id::text,
        jsonb_build_object('reason','admin_cancelled_waiting_race')
      );
      v_refunded := v_refunded + 1;
    END IF;
  END LOOP;
  DELETE FROM public.race_participants WHERE lobby_id=p_lobby_id;
  UPDATE public.race_lobbies SET status='cancelled',current_players=0,finished_at=COALESCE(finished_at,now()) WHERE id=p_lobby_id;
  RETURN jsonb_build_object('cancelled',true,'refunded_players',v_refunded,'refunded_amount',COALESCE(v_lobby.entry_fee,0)*v_refunded,'currency',v_lobby.currency);
END;
$function$;

-- Browser roles may read only permitted game/payment history and can no longer mutate money state.
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_lobbies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fees_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spin_wheel_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_reveals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_reveals ENABLE ROW LEVEL SECURITY;

DO $policy$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='matches' AND policyname='matches_select_participant_or_admin') THEN
    CREATE POLICY matches_select_participant_or_admin ON public.matches FOR SELECT TO authenticated
      USING (auth.uid() IN (player1_id,player2_id,player3_id) OR public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='race_lobbies' AND policyname='race_lobbies_select_authenticated') THEN
    CREATE POLICY race_lobbies_select_authenticated ON public.race_lobbies FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='race_participants' AND policyname='race_participants_select_authenticated') THEN
    CREATE POLICY race_participants_select_authenticated ON public.race_participants FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='fees_ledger' AND policyname='fees_ledger_select_admin') THEN
    CREATE POLICY fees_ledger_select_admin ON public.fees_ledger FOR SELECT TO authenticated USING (public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='spin_wheel_log' AND policyname='spin_wheel_log_select_own_or_admin') THEN
    CREATE POLICY spin_wheel_log_select_own_or_admin ON public.spin_wheel_log FOR SELECT TO authenticated
      USING (user_id=auth.uid() OR public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='deposits' AND policyname='deposits_select_own_or_admin') THEN
    CREATE POLICY deposits_select_own_or_admin ON public.deposits FOR SELECT TO authenticated
      USING (user_id=auth.uid() OR public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='withdrawals' AND policyname='withdrawals_select_own_or_admin') THEN
    CREATE POLICY withdrawals_select_own_or_admin ON public.withdrawals FOR SELECT TO authenticated
      USING (user_id=auth.uid() OR public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='match_reveals' AND policyname='match_reveals_select_own_or_admin') THEN
    CREATE POLICY match_reveals_select_own_or_admin ON public.match_reveals FOR SELECT TO authenticated
      USING (player_id=auth.uid() OR public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='race_reveals' AND policyname='race_reveals_select_own_or_admin') THEN
    CREATE POLICY race_reveals_select_own_or_admin ON public.race_reveals FOR SELECT TO authenticated
      USING (player_id=auth.uid() OR public.is_admin());
  END IF;
END;
$policy$;

REVOKE INSERT, UPDATE, DELETE ON public.matches FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.race_lobbies FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.race_participants FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.fees_ledger FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.spin_wheel_log FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.deposits FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.withdrawals FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.match_reveals FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.race_reveals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.matches TO authenticated;
GRANT SELECT ON public.race_lobbies TO authenticated;
GRANT SELECT ON public.race_participants TO authenticated;
GRANT SELECT ON public.fees_ledger TO authenticated;
GRANT SELECT ON public.spin_wheel_log TO authenticated;
GRANT SELECT ON public.deposits TO authenticated;
GRANT SELECT ON public.withdrawals TO authenticated;
GRANT SELECT ON public.match_reveals TO authenticated;
GRANT SELECT ON public.race_reveals TO authenticated;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.rpc_credit_deposit(uuid,numeric,text,text) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.rpc_service_set_kyc_status(uuid,text) TO service_role';
  END IF;
END;
$grant$;

REVOKE EXECUTE ON FUNCTION public.rpc_join_coin_match(text,bigint,integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_join_cash_match(text,numeric,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_submit_match_score(uuid,text,bigint,boolean,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_sweep_match(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_reveal_match(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_grant_signup_bonus() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_claim_free_spin() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_join_race(integer,numeric,text,integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_race_ready(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_race_begin(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_race_click(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_race_forfeit(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_race_cancel(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_reveal_race(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_credit_deposit(uuid,numeric,text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rpc_request_withdrawal(numeric,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_withdrawals() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_review_withdrawal(uuid,text,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_adjust_balance(uuid,text,numeric,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_self_ban(integer,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_service_set_kyc_status(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_set_ban(uuid,timestamptz,text,boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_set_kyc(uuid,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_cancel_match(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_admin_cancel_race_lobby(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.rpc_join_coin_match(text,bigint,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_join_cash_match(text,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_submit_match_score(uuid,text,bigint,boolean,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_sweep_match(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_reveal_match(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_grant_signup_bonus() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_claim_free_spin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_join_race(integer,numeric,text,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_race_ready(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_race_begin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_race_click(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_race_forfeit(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_race_cancel(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_reveal_race(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_request_withdrawal(numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_withdrawals() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_review_withdrawal(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_adjust_balance(uuid,text,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_self_ban(integer,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_set_ban(uuid,timestamptz,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_set_kyc(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_cancel_match(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_cancel_race_lobby(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

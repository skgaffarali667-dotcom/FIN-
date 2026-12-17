-- ============================================================================
-- FINVOYAGE MIGRATION 16 — LIVE TRADING-STYLE MARKET CONTROL SYSTEM
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Prerequisites    : Migration 12 + Migration 15 (admin_users & RBAC helpers)
--
-- IMPORTANT NOTICE:
--   This migration implements a SIMULATED market experience for FINVOYAGE.
--   It does NOT connect to any real stock exchange or brokerage, does NOT execute
--   real trades or financial wallet payouts, and does NOT guarantee profits.
--
-- NON-DESTRUCTIVE GUARANTEES:
--   1. Strictly additive (CREATE TABLE IF NOT EXISTS / ADD RPCs only).
--   2. Zero DROP TABLE / TRUNCATE / DELETE of existing users, bookings,
--      wallets, referrals, or admin_activity_logs records.
--   3. Preserves & protects the single Verified Super Admin row:
--        id = 'a2163b72-9f0a-4352-9472-b574858e500e'
--        identifier = 'skimraiali786@gmail.com'
--   4. Enforces server-authoritative monotonic sequence_number + advisory locking,
--      strict AAL2 admin authorization, read-only public/APK consumption, and
--      immutability of started/completed session starting conditions & history.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1: PREFLIGHT SCHEMA & SUPER ADMIN PRESERVATION CHECKS
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_super_exists boolean := false;
BEGIN
  IF to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users table does not exist.';
  END IF;

  IF to_regprocedure('public.is_super_admin()') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.is_super_admin() function does not exist. Apply Migration 12/15 first.';
  END IF;

  IF to_regprocedure('public.has_admin_permission(text)') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.has_admin_permission(text) function does not exist. Apply Migration 15 first.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE id = 'a2163b72-9f0a-4352-9472-b574858e500e'
      AND lower(trim(identifier)) = 'skimraiali786@gmail.com'
      AND lower(trim(role)) = 'super_admin'
      AND is_active = true
  ) INTO v_super_exists;

  IF NOT v_super_exists THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Verified Super Admin row not found active.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 2: EXTEND SUB ADMIN PERMISSION SANITIZER WITH `market_control`
--            (Default strictly FALSE for all Sub Admins unless explicitly granted)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sanitize_sub_admin_permissions(raw_perms jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'dashboard', coalesce((raw_perms ->> 'dashboard')::boolean, false),
    'users', coalesce((raw_perms ->> 'users')::boolean, false),
    'payments', coalesce((raw_perms ->> 'payments')::boolean, false),
    'withdrawals', coalesce((raw_perms ->> 'withdrawals')::boolean, false),
    'wallets', coalesce((raw_perms ->> 'wallets')::boolean, false),
    'qr_upi', coalesce((raw_perms ->> 'qr_upi')::boolean, false),
    'bookings', coalesce((raw_perms ->> 'bookings')::boolean, false),
    'winners', coalesce((raw_perms ->> 'winners')::boolean, false),
    'notifications', coalesce((raw_perms ->> 'notifications')::boolean, false),
    'campaigns', coalesce((raw_perms ->> 'campaigns')::boolean, false),
    'referrals', coalesce((raw_perms ->> 'referrals')::boolean, false),
    'support', coalesce((raw_perms ->> 'support')::boolean, false),
    'reports', coalesce((raw_perms ->> 'reports')::boolean, false),
    'market_control', coalesce((raw_perms ->> 'market_control')::boolean, false),
    'apk_management', false,
    'settings', coalesce((raw_perms ->> 'settings')::boolean, false),
    'sql_management', coalesce((raw_perms ->> 'sql_management')::boolean, false)
  );
$$;

REVOKE ALL ON FUNCTION public.sanitize_sub_admin_permissions(jsonb) FROM PUBLIC, anon;

-- ----------------------------------------------------------------------------
-- SECTION 3: ADDITIVE TABLES (market_settings, market_sessions,
--            market_price_history, market_events)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.market_settings (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  is_enabled boolean NOT NULL DEFAULT false,
  starting_price numeric(14,2) NOT NULL DEFAULT 10000.00 CHECK (starting_price > 0),
  target_profit_offset numeric(14,2) NOT NULL DEFAULT 500.00 CHECK (target_profit_offset >= 0),
  target_loss_offset numeric(14,2) NOT NULL DEFAULT 300.00 CHECK (target_loss_offset >= 0),
  max_upward_movement numeric(14,2) NOT NULL DEFAULT 800.00 CHECK (max_upward_movement >= 0),
  max_downward_movement numeric(14,2) NOT NULL DEFAULT 600.00 CHECK (max_downward_movement >= 0),
  duration_seconds integer NOT NULL DEFAULT 1800 CHECK (duration_seconds BETWEEN 30 AND 604800),
  movement_speed_ms integer NOT NULL DEFAULT 2000 CHECK (movement_speed_ms BETWEEN 500 AND 60000),
  volatility numeric(6,4) NOT NULL DEFAULT 0.3500 CHECK (volatility >= 0.01 AND volatility <= 5.0000),
  direction text NOT NULL DEFAULT 'AUTO' CHECK (direction IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO')),
  is_simulated boolean NOT NULL DEFAULT true CHECK (is_simulated = true),
  disclaimer_text text NOT NULL DEFAULT 'Simulated market experience for FINVOYAGE. Not a real stock exchange, brokerage, or investment guarantee.',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.market_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.market_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_code text NOT NULL UNIQUE,
  title text NOT NULL DEFAULT 'FINVOYAGE Simulated Market Session',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'running', 'paused', 'stopped', 'completed')),
  is_enabled boolean NOT NULL DEFAULT true,
  starting_price numeric(14,2) NOT NULL CHECK (starting_price > 0),
  current_price numeric(14,2) NOT NULL CHECK (current_price > 0),
  high_price numeric(14,2) NOT NULL CHECK (high_price > 0),
  low_price numeric(14,2) NOT NULL CHECK (low_price > 0),
  target_profit_offset numeric(14,2) NOT NULL DEFAULT 500.00 CHECK (target_profit_offset >= 0),
  target_loss_offset numeric(14,2) NOT NULL DEFAULT 300.00 CHECK (target_loss_offset >= 0),
  max_upward_movement numeric(14,2) NOT NULL DEFAULT 800.00 CHECK (max_upward_movement >= 0),
  max_downward_movement numeric(14,2) NOT NULL DEFAULT 600.00 CHECK (max_downward_movement >= 0),
  duration_seconds integer NOT NULL DEFAULT 1800 CHECK (duration_seconds BETWEEN 30 AND 604800),
  elapsed_active_seconds integer NOT NULL DEFAULT 0 CHECK (elapsed_active_seconds >= 0),
  movement_speed_ms integer NOT NULL DEFAULT 2000 CHECK (movement_speed_ms BETWEEN 500 AND 60000),
  volatility numeric(6,4) NOT NULL DEFAULT 0.3500 CHECK (volatility >= 0.01 AND volatility <= 5.0000),
  direction text NOT NULL DEFAULT 'AUTO' CHECK (direction IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO')),
  actual_trend text NOT NULL DEFAULT 'SIDEWAYS' CHECK (actual_trend IN ('UP', 'DOWN', 'SIDEWAYS')),
  scheduled_start_at timestamptz,
  scheduled_end_at timestamptz,
  started_at timestamptz,
  last_resumed_at timestamptz,
  paused_at timestamptz,
  ended_at timestamptz,
  last_tick_at timestamptz,
  sequence_number bigint NOT NULL DEFAULT 0 CHECK (sequence_number >= 0),
  is_simulated boolean NOT NULL DEFAULT true CHECK (is_simulated = true),
  disclaimer_text text NOT NULL DEFAULT 'Simulated market experience for FINVOYAGE. Not a real stock exchange, brokerage, or investment guarantee.',
  created_by text NOT NULL DEFAULT 'super_admin',
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enforce strictly at most ONE live active ('running' or 'paused') session at any instant
CREATE UNIQUE INDEX IF NOT EXISTS uq_market_sessions_single_live
  ON public.market_sessions ((true))
  WHERE status IN ('running', 'paused');

CREATE INDEX IF NOT EXISTS idx_market_sessions_status_created
  ON public.market_sessions (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.market_price_history (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.market_sessions(id) ON DELETE CASCADE,
  sequence_number bigint NOT NULL CHECK (sequence_number >= 0),
  price numeric(14,2) NOT NULL CHECK (price > 0),
  delta numeric(14,2) NOT NULL DEFAULT 0.00,
  pct_change numeric(10,4) NOT NULL DEFAULT 0.0000,
  direction text NOT NULL CHECK (direction IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO')),
  actual_trend text NOT NULL CHECK (actual_trend IN ('UP', 'DOWN', 'SIDEWAYS')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_price_history_session_seq UNIQUE (session_id, sequence_number)
);

CREATE INDEX IF NOT EXISTS idx_market_price_history_session_seq_desc
  ON public.market_price_history (session_id, sequence_number DESC);

CREATE INDEX IF NOT EXISTS idx_market_price_history_session_time_desc
  ON public.market_price_history (session_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.market_events (
  id bigserial PRIMARY KEY,
  session_id uuid REFERENCES public.market_sessions(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  actor_id text NOT NULL,
  actor_email text NOT NULL,
  actor_role text NOT NULL,
  summary text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_market_events_session_created
  ON public.market_events (session_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- SECTION 4: IMMUTABILITY & SEQUENCE GUARDS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_market_sessions_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('running', 'paused', 'stopped', 'completed') THEN
      RAISE EXCEPTION 'IMMUTABLE_MARKET_SESSION: Started, stopped, or completed market sessions cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.is_simulated IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SIMULATED_MARKET_REQUIRED: Market sessions must always remain clearly flagged as simulated (is_simulated = true).';
  END IF;

  IF NEW.sequence_number < OLD.sequence_number THEN
    RAISE EXCEPTION 'STALE_SEQUENCE_REJECTED: Sequence number cannot decrease (% -> %).', OLD.sequence_number, NEW.sequence_number;
  END IF;

  IF OLD.status IN ('running', 'paused', 'stopped', 'completed') THEN
    IF NEW.starting_price IS DISTINCT FROM OLD.starting_price THEN
      RAISE EXCEPTION 'IMMUTABLE_STARTING_CONDITIONS: Starting price cannot be modified once a session has started.';
    END IF;
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'IMMUTABLE_STARTING_CONDITIONS: Session start timestamp cannot be modified after launch.';
    END IF;
    IF NEW.session_code IS DISTINCT FROM OLD.session_code THEN
      RAISE EXCEPTION 'IMMUTABLE_STARTING_CONDITIONS: Session code is immutable.';
    END IF;
  END IF;

  IF OLD.status IN ('stopped', 'completed') THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.current_price IS DISTINCT FROM OLD.current_price
       OR NEW.high_price IS DISTINCT FROM OLD.high_price
       OR NEW.low_price IS DISTINCT FROM OLD.low_price
       OR NEW.sequence_number IS DISTINCT FROM OLD.sequence_number
       OR NEW.elapsed_active_seconds IS DISTINCT FROM OLD.elapsed_active_seconds
       OR NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
      RAISE EXCEPTION 'IMMUTABLE_COMPLETED_SESSION: Stopped or completed market session metrics and history cannot be altered. Create or restart a new session instead.';
    END IF;
  END IF;

  NEW.updated_at := coalesce(NEW.updated_at, now());
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_market_sessions_immutability ON public.market_sessions;
CREATE TRIGGER trg_market_sessions_immutability
  BEFORE UPDATE OR DELETE
  ON public.market_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_market_sessions_immutability();

CREATE OR REPLACE FUNCTION public.guard_market_history_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_PRICE_HISTORY: Historical market price ticks cannot be edited.';
  END IF;

  -- Allow cascade deletes ONLY when deleting an unstarted draft/scheduled session
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (
      SELECT 1
      FROM public.market_sessions s
      WHERE s.id = OLD.session_id
        AND s.status IN ('running', 'paused', 'stopped', 'completed')
    ) THEN
      RAISE EXCEPTION 'IMMUTABLE_PRICE_HISTORY: Historical market price ticks for started or completed sessions cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_market_price_history_append_only ON public.market_price_history;
CREATE TRIGGER trg_market_price_history_append_only
  BEFORE UPDATE OR DELETE
  ON public.market_price_history
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_market_history_append_only();

CREATE OR REPLACE FUNCTION public.guard_market_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_MARKET_EVENTS: Market audit events are strictly append-only.';
END
$$;

DROP TRIGGER IF EXISTS trg_market_events_append_only ON public.market_events;
CREATE TRIGGER trg_market_events_append_only
  BEFORE UPDATE OR DELETE
  ON public.market_events
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_market_events_append_only();

REVOKE ALL ON FUNCTION public.guard_market_sessions_immutability() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_market_history_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_market_events_append_only() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 5: STRICT ROW LEVEL SECURITY POLICIES
-- ----------------------------------------------------------------------------
ALTER TABLE public.market_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read simulated market settings" ON public.market_settings;
DROP POLICY IF EXISTS "Admins manage simulated market settings" ON public.market_settings;
CREATE POLICY "Public read simulated market settings"
  ON public.market_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Admins manage simulated market settings"
  ON public.market_settings
  FOR ALL
  TO authenticated
  USING (public.is_super_admin() OR public.has_admin_permission('market_control'))
  WITH CHECK (public.is_super_admin() OR public.has_admin_permission('market_control'));

DROP POLICY IF EXISTS "Public read simulated market sessions" ON public.market_sessions;
DROP POLICY IF EXISTS "Admins manage simulated market sessions" ON public.market_sessions;
CREATE POLICY "Public read simulated market sessions"
  ON public.market_sessions
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Admins manage simulated market sessions"
  ON public.market_sessions
  FOR ALL
  TO authenticated
  USING (public.is_super_admin() OR public.has_admin_permission('market_control'))
  WITH CHECK (public.is_super_admin() OR public.has_admin_permission('market_control'));

DROP POLICY IF EXISTS "Public read simulated price history" ON public.market_price_history;
CREATE POLICY "Public read simulated price history"
  ON public.market_price_history
  FOR SELECT
  TO anon, authenticated
  USING (true);
-- Note: Direct client INSERT/UPDATE/DELETE on market_price_history is intentionally
-- denied to ALL non-service roles; ticks are appended strictly via SECURITY DEFINER RPCs.

DROP POLICY IF EXISTS "Admins read market audit events" ON public.market_events;
CREATE POLICY "Admins read market audit events"
  ON public.market_events
  FOR SELECT
  TO authenticated
  USING (public.is_super_admin() OR public.has_admin_permission('market_control'));
-- Note: Direct client INSERT/UPDATE/DELETE on market_events is denied; events are
-- recorded strictly by server-side RPCs / Edge Functions.

-- ----------------------------------------------------------------------------
-- SECTION 6: HELPER & SERVER-AUTHORITATIVE MARKET ENGINE RPCS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_control_live_market()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    auth.role() = 'service_role'
    OR public.is_super_admin()
    OR public.has_admin_permission('market_control')
  );
$$;

CREATE OR REPLACE FUNCTION public.build_market_state_payload()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cfg AS (
    SELECT *
    FROM public.market_settings
    WHERE id = 'default'
    LIMIT 1
  ),
  active_or_latest AS (
    SELECT *
    FROM public.market_sessions
    ORDER BY
      CASE status
        WHEN 'running' THEN 1
        WHEN 'paused' THEN 2
        WHEN 'scheduled' THEN 3
        WHEN 'draft' THEN 4
        WHEN 'stopped' THEN 5
        ELSE 6
      END ASC,
      updated_at DESC,
      created_at DESC
    LIMIT 1
  ),
  session_count AS (
    SELECT count(*)::integer AS total_sessions
    FROM public.market_sessions
  )
  SELECT jsonb_build_object(
    'is_simulated', true,
    'disclaimer', coalesce((SELECT disclaimer_text FROM cfg), 'Simulated market experience for FINVOYAGE. Not a real stock exchange, brokerage, or investment guarantee.'),
    'market_enabled', coalesce((SELECT is_enabled FROM cfg), false) AND coalesce((SELECT is_enabled FROM active_or_latest), true),
    'settings_enabled', coalesce((SELECT is_enabled FROM cfg), false),
    'total_sessions', coalesce((SELECT total_sessions FROM session_count), 0),
    'server_time', now(),
    'default_settings', (
      SELECT jsonb_build_object(
        'is_enabled', c.is_enabled,
        'starting_price', c.starting_price,
        'target_profit_offset', c.target_profit_offset,
        'target_loss_offset', c.target_loss_offset,
        'max_upward_movement', c.max_upward_movement,
        'max_downward_movement', c.max_downward_movement,
        'duration_seconds', c.duration_seconds,
        'movement_speed_ms', c.movement_speed_ms,
        'volatility', c.volatility,
        'direction', c.direction,
        'updated_at', c.updated_at
      )
      FROM cfg c
    ),
    'session', (
      SELECT CASE
        WHEN s.id IS NULL THEN NULL
        ELSE jsonb_build_object(
          'id', s.id,
          'session_code', s.session_code,
          'title', s.title,
          'status', s.status,
          'is_enabled', s.is_enabled,
          'is_simulated', true,
          'starting_price', s.starting_price,
          'current_price', s.current_price,
          'high_price', s.high_price,
          'low_price', s.low_price,
          'profit_loss_amount', round(s.current_price - s.starting_price, 2),
          'profit_loss_percent', CASE
            WHEN s.starting_price > 0 THEN round(((s.current_price - s.starting_price) / s.starting_price) * 100.0, 4)
            ELSE 0
          END,
          'target_profit_offset', s.target_profit_offset,
          'target_loss_offset', s.target_loss_offset,
          'max_upward_movement', s.max_upward_movement,
          'max_downward_movement', s.max_downward_movement,
          'min_allowed_price', greatest(1.00, round(s.starting_price - s.max_downward_movement, 2)),
          'max_allowed_price', round(s.starting_price + s.max_upward_movement, 2),
          'target_profit_price', round(s.starting_price + s.target_profit_offset, 2),
          'target_loss_price', greatest(1.00, round(s.starting_price - s.target_loss_offset, 2)),
          'duration_seconds', s.duration_seconds,
          'elapsed_active_seconds', CASE
            WHEN s.status = 'running' THEN least(
              s.duration_seconds,
              s.elapsed_active_seconds + greatest(0, floor(extract(epoch FROM (now() - coalesce(s.last_resumed_at, s.started_at, now()))))::integer)
            )
            ELSE s.elapsed_active_seconds
          END,
          'remaining_seconds', CASE
            WHEN s.status IN ('stopped', 'completed') THEN 0
            WHEN s.status = 'running' THEN greatest(
              0,
              s.duration_seconds - least(
                s.duration_seconds,
                s.elapsed_active_seconds + greatest(0, floor(extract(epoch FROM (now() - coalesce(s.last_resumed_at, s.started_at, now()))))::integer)
              )
            )
            WHEN s.status = 'paused' THEN greatest(0, s.duration_seconds - s.elapsed_active_seconds)
            ELSE s.duration_seconds
          END,
          'movement_speed_ms', s.movement_speed_ms,
          'volatility', s.volatility,
          'direction', s.direction,
          'actual_trend', s.actual_trend,
          'scheduled_start_at', s.scheduled_start_at,
          'scheduled_end_at', s.scheduled_end_at,
          'started_at', s.started_at,
          'paused_at', s.paused_at,
          'ended_at', s.ended_at,
          'last_tick_at', s.last_tick_at,
          'sequence_number', s.sequence_number,
          'disclaimer', s.disclaimer_text,
          'updated_at', s.updated_at,
          'created_at', s.created_at
        )
      END
      FROM active_or_latest s
    )
  );
$$;

-- Public Read-Only RPC #1: get_live_market_state()
CREATE OR REPLACE FUNCTION public.get_live_market_state()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.build_market_state_payload();
$$;

-- Public Read-Only RPC #2: get_live_market_history(p_session_id, p_limit)
CREATE OR REPLACE FUNCTION public.get_live_market_history(
  p_session_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  session_id uuid,
  sequence_number bigint,
  price numeric(14,2),
  delta numeric(14,2),
  pct_change numeric(10,4),
  direction text,
  actual_trend text,
  recorded_at timestamptz,
  is_simulated boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_session_id uuid := p_session_id;
  v_safe_limit integer := least(1000, greatest(1, coalesce(p_limit, 200)));
BEGIN
  IF v_target_session_id IS NULL THEN
    SELECT s.id
    INTO v_target_session_id
    FROM public.market_sessions s
    ORDER BY
      CASE s.status
        WHEN 'running' THEN 1
        WHEN 'paused' THEN 2
        WHEN 'scheduled' THEN 3
        WHEN 'draft' THEN 4
        WHEN 'stopped' THEN 5
        ELSE 6
      END ASC,
      s.updated_at DESC,
      s.created_at DESC
    LIMIT 1;
  END IF;

  IF v_target_session_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    h.session_id,
    h.sequence_number,
    h.price,
    h.delta,
    h.pct_change,
    h.direction,
    h.actual_trend,
    h.recorded_at,
    true AS is_simulated
  FROM (
    SELECT *
    FROM public.market_price_history p
    WHERE p.session_id = v_target_session_id
    ORDER BY p.sequence_number DESC
    LIMIT v_safe_limit
  ) h
  ORDER BY h.sequence_number ASC;
END
$$;

-- Server-Authoritative Smooth Step Generator
CREATE OR REPLACE FUNCTION public.compute_next_market_price(
  p_starting_price numeric,
  p_current_price numeric,
  p_target_profit_offset numeric,
  p_target_loss_offset numeric,
  p_max_upward_movement numeric,
  p_max_downward_movement numeric,
  p_volatility numeric,
  p_direction text,
  p_sequence_number bigint
)
RETURNS numeric(14,2)
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
  v_min_price numeric := greatest(1.00, p_starting_price - p_max_downward_movement);
  v_max_price numeric := greatest(v_min_price, p_starting_price + p_max_upward_movement);
  v_target_high numeric := least(v_max_price, p_starting_price + p_target_profit_offset);
  v_target_low numeric := greatest(v_min_price, p_starting_price - p_target_loss_offset);
  v_span numeric := greatest(10.00, p_max_upward_movement + p_max_downward_movement);
  v_base_step numeric := greatest(0.50, least(p_starting_price * 0.0035, v_span * 0.035) * coalesce(p_volatility, 0.35));
  v_noise numeric := (random() - 0.5) * 2.0; -- [-1, 1]
  v_wave numeric := sin((coalesce(p_sequence_number, 0) + 1) * 0.45);
  v_bias numeric := 0;
  v_delta numeric := 0;
  v_next numeric := p_current_price;
BEGIN
  IF p_direction = 'UP' THEN
    v_bias := 0.58 + (0.22 * v_wave);
    IF p_current_price >= v_max_price - (v_base_step * 1.5) THEN
      v_bias := -0.35;
    END IF;
  ELSIF p_direction = 'DOWN' THEN
    v_bias := -0.58 + (0.22 * v_wave);
    IF p_current_price <= v_min_price + (v_base_step * 1.5) THEN
      v_bias := 0.35;
    END IF;
  ELSIF p_direction = 'SIDEWAYS' THEN
    v_bias := (0.45 * v_wave) + ((p_starting_price - p_current_price) / greatest(1.0, v_span)) * 0.6;
  ELSE
    -- AUTO: smooth wave modulated between configured target loss and target profit bands
    v_bias := 0.65 * v_wave;
    IF p_current_price > v_target_high THEN
      v_bias := v_bias - 0.45;
    ELSIF p_current_price < v_target_low THEN
      v_bias := v_bias + 0.45;
    END IF;
  END IF;

  v_delta := v_base_step * (v_bias + (v_noise * 0.65));
  IF abs(v_delta) < 0.05 THEN
    v_delta := CASE WHEN v_bias >= 0 THEN 0.25 ELSE -0.25 END;
  END IF;

  v_next := round(least(v_max_price, greatest(v_min_price, p_current_price + v_delta)), 2);
  RETURN v_next;
END
$$;

-- Server-Authoritative Market Tick RPC
CREATE OR REPLACE FUNCTION public.advance_live_market_tick(
  p_session_id uuid DEFAULT NULL,
  p_force boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.market_sessions%ROWTYPE;
  v_settings public.market_settings%ROWTYPE;
  v_elapsed_active integer := 0;
  v_ms_since_last numeric := 0;
  v_next_price numeric(14,2);
  v_delta numeric(14,2);
  v_pct_change numeric(10,4);
  v_trend text;
  v_next_seq bigint;
BEGIN
  IF NOT public.can_control_live_market() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only authorized Admin/Market Engine callers can advance market ticks.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_live_market_lock')::bigint);

  SELECT * INTO v_settings
  FROM public.market_settings
  WHERE id = 'default';

  IF p_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.market_sessions
    WHERE id = p_session_id
    FOR UPDATE;
  ELSE
    SELECT * INTO v_session
    FROM public.market_sessions
    WHERE status = 'running'
    ORDER BY started_at DESC NULLS LAST, updated_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'tick_applied', false,
      'reason', 'no_running_session',
      'state', public.build_market_state_payload()
    );
  END IF;

  IF v_session.status <> 'running' THEN
    RETURN jsonb_build_object(
      'tick_applied', false,
      'reason', format('session_%s', v_session.status),
      'state', public.build_market_state_payload()
    );
  END IF;

  IF coalesce(v_settings.is_enabled, true) = false OR coalesce(v_session.is_enabled, true) = false THEN
    RETURN jsonb_build_object(
      'tick_applied', false,
      'reason', 'market_disabled',
      'state', public.build_market_state_payload()
    );
  END IF;

  v_elapsed_active := least(
    v_session.duration_seconds,
    v_session.elapsed_active_seconds + greatest(
      0,
      floor(extract(epoch FROM (now() - coalesce(v_session.last_resumed_at, v_session.started_at, now()))))::integer
    )
  );

  -- Auto-complete cleanly when duration or scheduled_end_at elapses
  IF v_elapsed_active >= v_session.duration_seconds
     OR (v_session.scheduled_end_at IS NOT NULL AND now() >= v_session.scheduled_end_at) THEN
    UPDATE public.market_sessions
    SET
      status = 'completed',
      elapsed_active_seconds = v_session.duration_seconds,
      ended_at = coalesce(ended_at, now()),
      updated_at = now()
    WHERE id = v_session.id;

    INSERT INTO public.market_events (
      session_id,
      event_type,
      actor_id,
      actor_email,
      actor_role,
      summary,
      before_state,
      after_state
    ) VALUES (
      v_session.id,
      'session_completed',
      coalesce(auth.uid()::text, 'market_engine'),
      coalesce(nullif(auth.jwt() ->> 'email', ''), 'system@finvoyage.local'),
      coalesce(nullif(auth.role(), ''), 'service_role'),
      format('Market session %s completed at price %s after reaching duration.', v_session.session_code, v_session.current_price),
      jsonb_build_object('status', v_session.status, 'sequence_number', v_session.sequence_number),
      jsonb_build_object('status', 'completed', 'final_price', v_session.current_price, 'sequence_number', v_session.sequence_number)
    );

    RETURN jsonb_build_object(
      'tick_applied', false,
      'reason', 'duration_completed',
      'state', public.build_market_state_payload()
    );
  END IF;

  -- Cadence guard: prevents double-stepping inside the same movement_speed_ms interval
  IF NOT coalesce(p_force, false) AND v_session.last_tick_at IS NOT NULL THEN
    v_ms_since_last := extract(epoch FROM (now() - v_session.last_tick_at)) * 1000.0;
    IF v_ms_since_last < (v_session.movement_speed_ms * 0.85) THEN
      RETURN jsonb_build_object(
        'tick_applied', false,
        'reason', 'cadence_cooldown',
        'state', public.build_market_state_payload()
      );
    END IF;
  END IF;

  v_next_price := public.compute_next_market_price(
    v_session.starting_price,
    v_session.current_price,
    v_session.target_profit_offset,
    v_session.target_loss_offset,
    v_session.max_upward_movement,
    v_session.max_downward_movement,
    v_session.volatility,
    v_session.direction,
    v_session.sequence_number
  );

  v_delta := round(v_next_price - v_session.current_price, 2);
  v_pct_change := CASE
    WHEN v_session.starting_price > 0 THEN round(((v_next_price - v_session.starting_price) / v_session.starting_price) * 100.0, 4)
    ELSE 0
  END;
  v_trend := CASE
    WHEN v_delta > 0 THEN 'UP'
    WHEN v_delta < 0 THEN 'DOWN'
    ELSE 'SIDEWAYS'
  END;
  v_next_seq := v_session.sequence_number + 1;

  UPDATE public.market_sessions
  SET
    current_price = v_next_price,
    high_price = greatest(high_price, v_next_price),
    low_price = least(low_price, v_next_price),
    actual_trend = v_trend,
    elapsed_active_seconds = v_elapsed_active,
    last_tick_at = now(),
    last_resumed_at = now(),
    sequence_number = v_next_seq,
    updated_at = now()
  WHERE id = v_session.id;

  INSERT INTO public.market_price_history (
    session_id,
    sequence_number,
    price,
    delta,
    pct_change,
    direction,
    actual_trend,
    recorded_at
  ) VALUES (
    v_session.id,
    v_next_seq,
    v_next_price,
    v_delta,
    v_pct_change,
    v_session.direction,
    v_trend,
    now()
  );

  RETURN jsonb_build_object(
    'tick_applied', true,
    'sequence_number', v_next_seq,
    'price', v_next_price,
    'delta', v_delta,
    'state', public.build_market_state_payload()
  );
END
$$;

-- Helper: write dual audit entry to market_events + admin_activity_logs
CREATE OR REPLACE FUNCTION public.log_market_admin_action(
  p_session_id uuid,
  p_event_type text,
  p_summary text,
  p_before jsonb DEFAULT NULL,
  p_after jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id text := coalesce(nullif(auth.uid()::text, ''), 'service_role');
  v_actor_email text := coalesce(nullif(lower(trim(auth.jwt() ->> 'email')), ''), 'system@finvoyage.local');
  v_actor_role text := CASE WHEN public.is_super_admin() THEN 'super_admin' ELSE 'sub_admin' END;
BEGIN
  INSERT INTO public.market_events (
    session_id,
    event_type,
    actor_id,
    actor_email,
    actor_role,
    summary,
    before_state,
    after_state
  ) VALUES (
    p_session_id,
    p_event_type,
    v_actor_id,
    v_actor_email,
    v_actor_role,
    p_summary,
    p_before,
    p_after
  );

  IF to_regclass('public.admin_activity_logs') IS NOT NULL THEN
    INSERT INTO public.admin_activity_logs (
      admin_email,
      admin_role,
      action,
      module,
      target_id,
      details,
      before_data,
      after_data,
      result
    ) VALUES (
      v_actor_email,
      v_actor_role,
      p_event_type,
      'live_market_control',
      coalesce(p_session_id::text, 'default'),
      p_summary,
      p_before,
      p_after,
      'success'
    );
  END IF;
END
$$;

-- Admin RPC: Update global Market Settings
CREATE OR REPLACE FUNCTION public.admin_update_market_settings(p_settings jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.market_settings%ROWTYPE;
  v_after public.market_settings%ROWTYPE;
  v_start_price numeric(14,2);
  v_profit numeric(14,2);
  v_loss numeric(14,2);
  v_max_up numeric(14,2);
  v_max_down numeric(14,2);
  v_dur integer;
  v_speed integer;
  v_vol numeric(6,4);
  v_dir text;
  v_enabled boolean;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_admin_permission('market_control') OR auth.role() = 'service_role') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only AAL2 Super Admin or explicitly authorized Sub Admin can update market settings.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_live_market_lock')::bigint);

  SELECT * INTO v_before FROM public.market_settings WHERE id = 'default' FOR UPDATE;

  v_enabled := coalesce((p_settings ->> 'is_enabled')::boolean, v_before.is_enabled);
  v_start_price := coalesce((p_settings ->> 'starting_price')::numeric, v_before.starting_price);
  v_profit := coalesce((p_settings ->> 'target_profit_offset')::numeric, v_before.target_profit_offset);
  v_loss := coalesce((p_settings ->> 'target_loss_offset')::numeric, v_before.target_loss_offset);
  v_max_up := coalesce((p_settings ->> 'max_upward_movement')::numeric, v_before.max_upward_movement);
  v_max_down := coalesce((p_settings ->> 'max_downward_movement')::numeric, v_before.max_downward_movement);
  v_dur := coalesce((p_settings ->> 'duration_seconds')::integer, v_before.duration_seconds);
  v_speed := coalesce((p_settings ->> 'movement_speed_ms')::integer, v_before.movement_speed_ms);
  v_vol := coalesce((p_settings ->> 'volatility')::numeric, v_before.volatility);
  v_dir := upper(trim(coalesce(p_settings ->> 'direction', v_before.direction)));

  IF v_start_price <= 0 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Starting price must be greater than zero.';
  END IF;
  IF v_dir NOT IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO') THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Direction must be UP, DOWN, SIDEWAYS, or AUTO.';
  END IF;
  IF v_dur < 30 OR v_dur > 604800 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Duration must be between 30 seconds and 7 days.';
  END IF;
  IF v_speed < 500 OR v_speed > 60000 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Movement speed must be between 500ms and 60000ms.';
  END IF;

  UPDATE public.market_settings
  SET
    is_enabled = v_enabled,
    starting_price = round(v_start_price, 2),
    target_profit_offset = greatest(0, round(v_profit, 2)),
    target_loss_offset = greatest(0, round(v_loss, 2)),
    max_upward_movement = greatest(0, round(v_max_up, 2)),
    max_downward_movement = greatest(0, round(v_max_down, 2)),
    duration_seconds = v_dur,
    movement_speed_ms = v_speed,
    volatility = least(5.0000, greatest(0.0100, round(v_vol, 4))),
    direction = v_dir,
    updated_by = coalesce(nullif(auth.uid()::text, ''), 'service_role'),
    updated_at = now()
  WHERE id = 'default'
  RETURNING * INTO v_after;

  PERFORM public.log_market_admin_action(
    NULL,
    'update_market_settings',
    format('Updated global simulated market defaults (enabled=%s, start=%s, dir=%s, speed=%sms)', v_after.is_enabled, v_after.starting_price, v_after.direction, v_after.movement_speed_ms),
    to_jsonb(v_before),
    to_jsonb(v_after)
  );

  RETURN public.build_market_state_payload();
END
$$;

-- Admin RPC: Create New Market Session
CREATE OR REPLACE FUNCTION public.admin_create_market_session(p_params jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg public.market_settings%ROWTYPE;
  v_session public.market_sessions%ROWTYPE;
  v_code text;
  v_title text;
  v_start_price numeric(14,2);
  v_current_price numeric(14,2);
  v_profit numeric(14,2);
  v_loss numeric(14,2);
  v_max_up numeric(14,2);
  v_max_down numeric(14,2);
  v_dur integer;
  v_speed integer;
  v_vol numeric(6,4);
  v_dir text;
  v_sched_start timestamptz;
  v_sched_end timestamptz;
  v_start_immediately boolean := coalesce((p_params ->> 'start_immediately')::boolean, false);
  v_existing_live uuid;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_admin_permission('market_control') OR auth.role() = 'service_role') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only AAL2 Super Admin or explicitly authorized Sub Admin can create market sessions.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_live_market_lock')::bigint);

  SELECT * INTO v_cfg FROM public.market_settings WHERE id = 'default';

  v_code := 'MKT-' || to_char(now(), 'YYYYMMDD-HH24MISS') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
  v_title := coalesce(nullif(trim(coalesce(p_params ->> 'title', '')), ''), 'FINVOYAGE Live Market Session');
  v_start_price := round(coalesce((p_params ->> 'starting_price')::numeric, v_cfg.starting_price, 10000.00), 2);
  v_current_price := round(coalesce((p_params ->> 'current_price')::numeric, v_start_price), 2);
  v_profit := greatest(0, round(coalesce((p_params ->> 'target_profit_offset')::numeric, v_cfg.target_profit_offset, 500.00), 2));
  v_loss := greatest(0, round(coalesce((p_params ->> 'target_loss_offset')::numeric, v_cfg.target_loss_offset, 300.00), 2));
  v_max_up := greatest(0, round(coalesce((p_params ->> 'max_upward_movement')::numeric, v_cfg.max_upward_movement, 800.00), 2));
  v_max_down := greatest(0, round(coalesce((p_params ->> 'max_downward_movement')::numeric, v_cfg.max_downward_movement, 600.00), 2));
  v_dur := coalesce((p_params ->> 'duration_seconds')::integer, v_cfg.duration_seconds, 1800);
  v_speed := coalesce((p_params ->> 'movement_speed_ms')::integer, v_cfg.movement_speed_ms, 2000);
  v_vol := least(5.0000, greatest(0.0100, round(coalesce((p_params ->> 'volatility')::numeric, v_cfg.volatility, 0.3500), 4)));
  v_dir := upper(trim(coalesce(p_params ->> 'direction', v_cfg.direction, 'AUTO')));
  v_sched_start := nullif(trim(coalesce(p_params ->> 'scheduled_start_at', '')), '')::timestamptz;
  v_sched_end := nullif(trim(coalesce(p_params ->> 'scheduled_end_at', '')), '')::timestamptz;

  IF v_start_price <= 0 OR v_current_price <= 0 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Prices must be positive.';
  END IF;
  IF v_current_price > v_start_price + v_max_up OR v_current_price < greatest(1.00, v_start_price - v_max_down) THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Current price must stay within configured upward and downward movement boundaries.';
  END IF;
  IF v_dir NOT IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO') THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Direction must be UP, DOWN, SIDEWAYS, or AUTO.';
  END IF;
  IF v_dur < 30 OR v_dur > 604800 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Duration must be between 30 seconds and 7 days.';
  END IF;
  IF v_speed < 500 OR v_speed > 60000 THEN
    RAISE EXCEPTION 'INVALID_MARKET_PARAM: Movement speed must be between 500ms and 60000ms.';
  END IF;

  IF v_start_immediately THEN
    SELECT id INTO v_existing_live
    FROM public.market_sessions
    WHERE status IN ('running', 'paused')
    LIMIT 1;
    IF v_existing_live IS NOT NULL THEN
      RAISE EXCEPTION 'LIVE_SESSION_EXISTS: Stop the current running/paused session before starting a new session.';
    END IF;
  END IF;

  INSERT INTO public.market_sessions (
    session_code,
    title,
    status,
    is_enabled,
    starting_price,
    current_price,
    high_price,
    low_price,
    target_profit_offset,
    target_loss_offset,
    max_upward_movement,
    max_downward_movement,
    duration_seconds,
    elapsed_active_seconds,
    movement_speed_ms,
    volatility,
    direction,
    actual_trend,
    scheduled_start_at,
    scheduled_end_at,
    started_at,
    last_resumed_at,
    last_tick_at,
    sequence_number,
    created_by,
    updated_by
  ) VALUES (
    v_code,
    v_title,
    CASE WHEN v_start_immediately THEN 'running' ELSE 'draft' END,
    coalesce((p_params ->> 'is_enabled')::boolean, true),
    v_start_price,
    v_current_price,
    greatest(v_start_price, v_current_price),
    least(v_start_price, v_current_price),
    v_profit,
    v_loss,
    v_max_up,
    v_max_down,
    v_dur,
    0,
    v_speed,
    v_vol,
    v_dir,
    'SIDEWAYS',
    CASE WHEN v_start_immediately THEN coalesce(v_sched_start, now()) ELSE v_sched_start END,
    CASE WHEN v_start_immediately THEN now() + make_interval(secs => v_dur) ELSE v_sched_end END,
    CASE WHEN v_start_immediately THEN now() ELSE NULL END,
    CASE WHEN v_start_immediately THEN now() ELSE NULL END,
    CASE WHEN v_start_immediately THEN now() ELSE NULL END,
    0,
    coalesce(nullif(auth.uid()::text, ''), 'service_role'),
    coalesce(nullif(auth.uid()::text, ''), 'service_role')
  )
  RETURNING * INTO v_session;

  IF v_start_immediately THEN
    UPDATE public.market_settings
    SET is_enabled = true, updated_at = now()
    WHERE id = 'default';
  END IF;

  -- Baseline tick (sequence_number = 0)
  INSERT INTO public.market_price_history (
    session_id,
    sequence_number,
    price,
    delta,
    pct_change,
    direction,
    actual_trend,
    recorded_at
  ) VALUES (
    v_session.id,
    0,
    v_session.current_price,
    0,
    CASE WHEN v_session.starting_price > 0 THEN round(((v_session.current_price - v_session.starting_price) / v_session.starting_price) * 100.0, 4) ELSE 0 END,
    v_session.direction,
    'SIDEWAYS',
    now()
  );

  PERFORM public.log_market_admin_action(
    v_session.id,
    CASE WHEN v_start_immediately THEN 'create_and_start_session' ELSE 'create_session' END,
    format('Created simulated market session %s (start=%s, dir=%s, duration=%ss)', v_session.session_code, v_session.starting_price, v_session.direction, v_session.duration_seconds),
    NULL,
    to_jsonb(v_session)
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'state', public.build_market_state_payload()
  );
END
$$;

-- Admin RPC: Control & Update Session Lifecycle
CREATE OR REPLACE FUNCTION public.admin_control_market_session(
  p_session_id uuid,
  p_action text,
  p_params jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.market_sessions%ROWTYPE;
  v_updated public.market_sessions%ROWTYPE;
  v_new_session public.market_sessions%ROWTYPE;
  v_action text := lower(trim(coalesce(p_action, '')));
  v_existing_live uuid;
  v_elapsed_active integer := 0;
  v_remaining integer := 0;
  v_next_dir text;
  v_next_speed integer;
  v_next_vol numeric(6,4);
  v_next_profit numeric(14,2);
  v_next_loss numeric(14,2);
  v_next_max_up numeric(14,2);
  v_next_max_down numeric(14,2);
  v_new_code text;
  v_actor text := coalesce(nullif(auth.uid()::text, ''), 'service_role');
BEGIN
  IF NOT (public.is_super_admin() OR public.has_admin_permission('market_control') OR auth.role() = 'service_role') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only AAL2 Super Admin or explicitly authorized Sub Admin can control the live market.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_live_market_lock')::bigint);

  SELECT * INTO v_session
  FROM public.market_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Market session % not found.', p_session_id;
  END IF;

  -- Action 1: Edit draft/scheduled session parameters (before starting)
  IF v_action = 'update_draft' THEN
    IF v_session.status NOT IN ('draft', 'scheduled') THEN
      RAISE EXCEPTION 'IMMUTABLE_STARTED_SESSION: Cannot edit starting conditions after session has started. Use update_live_controls for direction/speed/volatility or create a new session.';
    END IF;

    UPDATE public.market_sessions
    SET
      title = coalesce(nullif(trim(coalesce(p_params ->> 'title', '')), ''), v_session.title),
      starting_price = round(coalesce((p_params ->> 'starting_price')::numeric, v_session.starting_price), 2),
      current_price = round(coalesce((p_params ->> 'current_price')::numeric, (p_params ->> 'starting_price')::numeric, v_session.current_price), 2),
      high_price = greatest(
        round(coalesce((p_params ->> 'starting_price')::numeric, v_session.starting_price), 2),
        round(coalesce((p_params ->> 'current_price')::numeric, (p_params ->> 'starting_price')::numeric, v_session.current_price), 2)
      ),
      low_price = least(
        round(coalesce((p_params ->> 'starting_price')::numeric, v_session.starting_price), 2),
        round(coalesce((p_params ->> 'current_price')::numeric, (p_params ->> 'starting_price')::numeric, v_session.current_price), 2)
      ),
      target_profit_offset = greatest(0, round(coalesce((p_params ->> 'target_profit_offset')::numeric, v_session.target_profit_offset), 2)),
      target_loss_offset = greatest(0, round(coalesce((p_params ->> 'target_loss_offset')::numeric, v_session.target_loss_offset), 2)),
      max_upward_movement = greatest(0, round(coalesce((p_params ->> 'max_upward_movement')::numeric, v_session.max_upward_movement), 2)),
      max_downward_movement = greatest(0, round(coalesce((p_params ->> 'max_downward_movement')::numeric, v_session.max_downward_movement), 2)),
      duration_seconds = least(604800, greatest(30, coalesce((p_params ->> 'duration_seconds')::integer, v_session.duration_seconds))),
      movement_speed_ms = least(60000, greatest(500, coalesce((p_params ->> 'movement_speed_ms')::integer, v_session.movement_speed_ms))),
      volatility = least(5.0000, greatest(0.0100, round(coalesce((p_params ->> 'volatility')::numeric, v_session.volatility), 4))),
      direction = upper(trim(coalesce(p_params ->> 'direction', v_session.direction))),
      scheduled_start_at = CASE WHEN p_params ? 'scheduled_start_at' THEN nullif(trim(coalesce(p_params ->> 'scheduled_start_at', '')), '')::timestamptz ELSE v_session.scheduled_start_at END,
      scheduled_end_at = CASE WHEN p_params ? 'scheduled_end_at' THEN nullif(trim(coalesce(p_params ->> 'scheduled_end_at', '')), '')::timestamptz ELSE v_session.scheduled_end_at END,
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'update_draft_session',
      format('Edited unstarted session %s', v_updated.session_code),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  -- Action 2: Start draft/scheduled session
  ELSIF v_action = 'start' THEN
    IF v_session.status NOT IN ('draft', 'scheduled') THEN
      RAISE EXCEPTION 'INVALID_TRANSITION: Only draft or scheduled sessions can be started (current status: %).', v_session.status;
    END IF;

    SELECT id INTO v_existing_live
    FROM public.market_sessions
    WHERE status IN ('running', 'paused')
      AND id <> v_session.id
    LIMIT 1;
    IF v_existing_live IS NOT NULL THEN
      RAISE EXCEPTION 'LIVE_SESSION_EXISTS: Stop the current running/paused session before starting another.';
    END IF;

    UPDATE public.market_settings
    SET is_enabled = true, updated_by = v_actor, updated_at = now()
    WHERE id = 'default';

    UPDATE public.market_sessions
    SET
      status = 'running',
      is_enabled = true,
      started_at = now(),
      scheduled_start_at = coalesce(scheduled_start_at, now()),
      scheduled_end_at = now() + make_interval(secs => duration_seconds),
      last_resumed_at = now(),
      last_tick_at = now(),
      paused_at = NULL,
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    INSERT INTO public.market_price_history (
      session_id, sequence_number, price, delta, pct_change, direction, actual_trend, recorded_at
    ) VALUES (
      v_updated.id, 0, v_updated.current_price, 0,
      CASE WHEN v_updated.starting_price > 0 THEN round(((v_updated.current_price - v_updated.starting_price) / v_updated.starting_price) * 100.0, 4) ELSE 0 END,
      v_updated.direction, 'SIDEWAYS', now()
    ) ON CONFLICT (session_id, sequence_number) DO NOTHING;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'start_session',
      format('Started simulated market session %s at %s', v_updated.session_code, v_updated.current_price),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  -- Action 3: Pause running session (freezes price & remaining timer)
  ELSIF v_action = 'pause' THEN
    IF v_session.status <> 'running' THEN
      RAISE EXCEPTION 'INVALID_TRANSITION: Only a running session can be paused (current status: %).', v_session.status;
    END IF;

    v_elapsed_active := least(
      v_session.duration_seconds,
      v_session.elapsed_active_seconds + greatest(
        0,
        floor(extract(epoch FROM (now() - coalesce(v_session.last_resumed_at, v_session.started_at, now()))))::integer
      )
    );

    UPDATE public.market_sessions
    SET
      status = 'paused',
      elapsed_active_seconds = v_elapsed_active,
      paused_at = now(),
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'pause_session',
      format('Paused market session %s at exact price %s (seq #%s)', v_updated.session_code, v_updated.current_price, v_updated.sequence_number),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  -- Action 4: Resume paused session from exact last price
  ELSIF v_action = 'resume' THEN
    IF v_session.status <> 'paused' THEN
      RAISE EXCEPTION 'INVALID_TRANSITION: Only a paused session can be resumed (current status: %).', v_session.status;
    END IF;

    v_remaining := greatest(1, v_session.duration_seconds - v_session.elapsed_active_seconds);

    UPDATE public.market_sessions
    SET
      status = 'running',
      is_enabled = true,
      paused_at = NULL,
      last_resumed_at = now(),
      last_tick_at = now(),
      scheduled_end_at = now() + make_interval(secs => v_remaining),
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'resume_session',
      format('Resumed market session %s from exact last price %s (seq #%s)', v_updated.session_code, v_updated.current_price, v_updated.sequence_number),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  -- Action 5: Stop running/paused session cleanly
  ELSIF v_action = 'stop' THEN
    IF v_session.status NOT IN ('running', 'paused') THEN
      RAISE EXCEPTION 'INVALID_TRANSITION: Only a running or paused session can be stopped (current status: %).', v_session.status;
    END IF;

    v_elapsed_active := CASE
      WHEN v_session.status = 'running' THEN least(
        v_session.duration_seconds,
        v_session.elapsed_active_seconds + greatest(
          0,
          floor(extract(epoch FROM (now() - coalesce(v_session.last_resumed_at, v_session.started_at, now()))))::integer
        )
      )
      ELSE v_session.elapsed_active_seconds
    END;

    UPDATE public.market_sessions
    SET
      status = 'stopped',
      elapsed_active_seconds = v_elapsed_active,
      ended_at = now(),
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'stop_session',
      format('Stopped market session %s at price %s (seq #%s)', v_updated.session_code, v_updated.current_price, v_updated.sequence_number),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  -- Action 6: Restart (preserves old session as stopped/completed & launches a fresh session)
  ELSIF v_action = 'restart' THEN
    IF v_session.status IN ('running', 'paused') THEN
      UPDATE public.market_sessions
      SET
        status = 'stopped',
        ended_at = coalesce(ended_at, now()),
        updated_by = v_actor,
        updated_at = now()
      WHERE id = v_session.id;
    END IF;

    v_new_code := 'MKT-' || to_char(now(), 'YYYYMMDD-HH24MISS') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);

    UPDATE public.market_settings
    SET is_enabled = true, updated_by = v_actor, updated_at = now()
    WHERE id = 'default';

    INSERT INTO public.market_sessions (
      session_code,
      title,
      status,
      is_enabled,
      starting_price,
      current_price,
      high_price,
      low_price,
      target_profit_offset,
      target_loss_offset,
      max_upward_movement,
      max_downward_movement,
      duration_seconds,
      elapsed_active_seconds,
      movement_speed_ms,
      volatility,
      direction,
      actual_trend,
      scheduled_start_at,
      scheduled_end_at,
      started_at,
      last_resumed_at,
      last_tick_at,
      sequence_number,
      created_by,
      updated_by
    ) VALUES (
      v_new_code,
      v_session.title,
      'running',
      true,
      v_session.starting_price,
      v_session.starting_price,
      v_session.starting_price,
      v_session.starting_price,
      v_session.target_profit_offset,
      v_session.target_loss_offset,
      v_session.max_upward_movement,
      v_session.max_downward_movement,
      v_session.duration_seconds,
      0,
      v_session.movement_speed_ms,
      v_session.volatility,
      v_session.direction,
      'SIDEWAYS',
      now(),
      now() + make_interval(secs => v_session.duration_seconds),
      now(),
      now(),
      now(),
      0,
      v_actor,
      v_actor
    )
    RETURNING * INTO v_new_session;

    INSERT INTO public.market_price_history (
      session_id, sequence_number, price, delta, pct_change, direction, actual_trend, recorded_at
    ) VALUES (
      v_new_session.id, 0, v_new_session.starting_price, 0, 0, v_new_session.direction, 'SIDEWAYS', now()
    );

    PERFORM public.log_market_admin_action(
      v_new_session.id,
      'restart_session',
      format('Archived previous session %s and started new session %s', v_session.session_code, v_new_session.session_code),
      to_jsonb(v_session),
      to_jsonb(v_new_session)
    );
    v_updated := v_new_session;

  -- Action 7: Update live controls dynamically (direction, speed, volatility, targets, bounds)
  ELSIF v_action = 'update_live_controls' THEN
    IF v_session.status NOT IN ('running', 'paused') THEN
      RAISE EXCEPTION 'IMMUTABLE_COMPLETED_SESSION: Live controls can only be adjusted on running or paused sessions.';
    END IF;

    v_next_dir := upper(trim(coalesce(p_params ->> 'direction', v_session.direction)));
    IF v_next_dir NOT IN ('UP', 'DOWN', 'SIDEWAYS', 'AUTO') THEN
      RAISE EXCEPTION 'INVALID_MARKET_PARAM: Direction must be UP, DOWN, SIDEWAYS, or AUTO.';
    END IF;

    v_next_speed := least(60000, greatest(500, coalesce((p_params ->> 'movement_speed_ms')::integer, v_session.movement_speed_ms)));
    v_next_vol := least(5.0000, greatest(0.0100, round(coalesce((p_params ->> 'volatility')::numeric, v_session.volatility), 4)));
    v_next_profit := greatest(0, round(coalesce((p_params ->> 'target_profit_offset')::numeric, v_session.target_profit_offset), 2));
    v_next_loss := greatest(0, round(coalesce((p_params ->> 'target_loss_offset')::numeric, v_session.target_loss_offset), 2));
    v_next_max_up := greatest(0, round(coalesce((p_params ->> 'max_upward_movement')::numeric, v_session.max_upward_movement), 2));
    v_next_max_down := greatest(0, round(coalesce((p_params ->> 'max_downward_movement')::numeric, v_session.max_downward_movement), 2));

    UPDATE public.market_sessions
    SET
      direction = v_next_dir,
      movement_speed_ms = v_next_speed,
      volatility = v_next_vol,
      target_profit_offset = v_next_profit,
      target_loss_offset = v_next_loss,
      max_upward_movement = v_next_max_up,
      max_downward_movement = v_next_max_down,
      is_enabled = coalesce((p_params ->> 'is_enabled')::boolean, v_session.is_enabled),
      updated_by = v_actor,
      updated_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    PERFORM public.log_market_admin_action(
      v_updated.id,
      'update_live_controls',
      format('Updated live market controls on %s (dir=%s, speed=%sms, vol=%s)', v_updated.session_code, v_updated.direction, v_updated.movement_speed_ms, v_updated.volatility),
      to_jsonb(v_session),
      to_jsonb(v_updated)
    );

  ELSE
    RAISE EXCEPTION 'INVALID_ACTION: Unsupported action "%".', p_action;
  END IF;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_updated),
    'state', public.build_market_state_payload()
  );
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 7: FUNCTION PERMISSIONS, REALTIME PUBLICATION & SCHEMA RELOAD
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.can_control_live_market() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.build_market_state_payload() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_live_market_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_live_market_history(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.compute_next_market_price(numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.advance_live_market_tick(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.log_market_admin_action(uuid, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_update_market_settings(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_create_market_session(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_control_market_session(uuid, text, jsonb) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_live_market_state() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_live_market_history(uuid, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.advance_live_market_tick(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_market_settings(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_market_session(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_control_market_session(uuid, text, jsonb) TO authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'market_sessions'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.market_sessions;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'market_price_history'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.market_price_history;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'market_settings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.market_settings;
    END IF;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- FINVOYAGE MIGRATION 13 — MANDATORY REFERRAL REGISTRATION & HIERARCHY SYSTEM
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
--
-- NON-DESTRUCTIVE & LIVE DATA SAFETY GUARANTEES:
--   1. Transaction-safe (BEGIN ... COMMIT), additive and idempotent.
--   2. NEVER drops tables, NEVER resets or deletes existing `fundora_users`,
--      `fundora_bookings`, `fundora_winners`, `fundora_withdrawals`,
--      `payment_requests`, `wallet_transactions`, or `admin_users`.
--   3. Preserves existing Super Admin (`a2163b72-9f0a-4352-9472-b574858e500e` /
--      `skimraiali786@gmail.com`), TOTP MFA, recovery, and all existing APK
--      user IDs (`bigint`), `mobile`, `password_hash`, and `auth_user_id`.
--   4. Marks existing legacy users who have no sponsor as `is_legacy_user = true`
--      WITHOUT inventing fake sponsors, and backfills unique sequential
--      Referral Numbers (`FV100001`+) for all users missing `referral_code`.
--   5. Enforces mandatory active sponsor on every new non-root user insert,
--      blocks self-referrals, prevents circular referral loops, makes
--      `referral_code` permanently immutable once assigned, and restricts root
--      user creation & sponsor changes to Super Admin / service_role only.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1: PREFLIGHT VERIFICATION (FAIL CLOSED IF CORE TABLES MISSING)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.fundora_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.fundora_users table does not exist.';
  END IF;
  IF to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users table does not exist.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 2: ADDITIVE HIERARCHY COLUMNS, CONSTRAINTS & SEQUENTIAL CODE GENERATOR
-- ----------------------------------------------------------------------------
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referral_code text;
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referred_by text;
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referred_by_user_id bigint;
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_root_user boolean NOT NULL DEFAULT false;
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_legacy_user boolean NOT NULL DEFAULT false;
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referral_status text NOT NULL DEFAULT 'active';
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'fk_fundora_users_referred_by_user'
      AND conrelid = 'public.fundora_users'::regclass
  ) THEN
    ALTER TABLE public.fundora_users
      ADD CONSTRAINT fk_fundora_users_referred_by_user
      FOREIGN KEY (referred_by_user_id)
      REFERENCES public.fundora_users(id)
      ON DELETE RESTRICT
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_fundora_users_referral_status'
      AND conrelid = 'public.fundora_users'::regclass
  ) THEN
    ALTER TABLE public.fundora_users
      ADD CONSTRAINT chk_fundora_users_referral_status
      CHECK (referral_status IN ('active', 'disabled'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_fundora_users_no_self_sponsor_id'
      AND conrelid = 'public.fundora_users'::regclass
  ) THEN
    ALTER TABLE public.fundora_users
      ADD CONSTRAINT chk_fundora_users_no_self_sponsor_id
      CHECK (referred_by_user_id IS NULL OR referred_by_user_id <> id)
      NOT VALID;
  END IF;
END
$$;

-- Indexes for fast case-insensitive referral code lookup & hierarchy traversal
CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_users_referral_code_upper
  ON public.fundora_users(upper(trim(referral_code)))
  WHERE referral_code IS NOT NULL AND length(trim(referral_code)) > 0;

CREATE INDEX IF NOT EXISTS idx_fundora_users_referred_by
  ON public.fundora_users(referred_by)
  WHERE referred_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_fundora_users_referred_by_user_id
  ON public.fundora_users(referred_by_user_id)
  WHERE referred_by_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_fundora_users_is_root_user
  ON public.fundora_users(is_root_user)
  WHERE is_root_user = true;

-- Sequential Referral Number sequence starting at FV100001
CREATE SEQUENCE IF NOT EXISTS public.seq_finvoyage_referral_number
  START WITH 100001
  INCREMENT BY 1
  NO MAXVALUE
  CACHE 1;

REVOKE ALL ON SEQUENCE public.seq_finvoyage_referral_number FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_max_existing bigint := 100000;
BEGIN
  SELECT coalesce(
    MAX((substring(upper(trim(referral_code)) FROM '^FV([0-9]{6,12})$'))::bigint),
    100000
  )
  INTO v_max_existing
  FROM public.fundora_users
  WHERE referral_code IS NOT NULL
    AND upper(trim(referral_code)) ~ '^FV[0-9]{6,12}$';

  IF v_max_existing < 100000 THEN
    v_max_existing := 100000;
  END IF;

  PERFORM setval('public.seq_finvoyage_referral_number', v_max_existing, true);
END
$$;

CREATE OR REPLACE FUNCTION public.generate_unique_referral_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq bigint;
  v_candidate text;
  v_attempts integer := 0;
BEGIN
  LOOP
    v_attempts := v_attempts + 1;
    IF v_attempts > 1000 THEN
      RAISE EXCEPTION 'Unable to allocate unique Referral Number after 1000 attempts.';
    END IF;

    v_seq := nextval('public.seq_finvoyage_referral_number');
    v_candidate := 'FV' || v_seq::text;

    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM public.fundora_users fu
      WHERE upper(trim(coalesce(fu.referral_code, ''))) = v_candidate
    );
  END LOOP;

  RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_unique_referral_code() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_unique_referral_code() TO service_role;

-- ----------------------------------------------------------------------------
-- SECTION 3: CIRCULAR HIERARCHY GUARD & ACTIVE SPONSOR RESOLUTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.would_create_referral_cycle(
  p_user_id bigint,
  p_candidate_sponsor_id bigint
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cursor bigint := p_candidate_sponsor_id;
  v_visited bigint[] := ARRAY[]::bigint[];
  v_hop integer := 0;
BEGIN
  IF p_candidate_sponsor_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_user_id IS NOT NULL AND p_user_id = p_candidate_sponsor_id THEN
    RETURN true;
  END IF;

  WHILE v_cursor IS NOT NULL LOOP
    v_hop := v_hop + 1;
    IF v_hop > 200 THEN
      RETURN true;
    END IF;

    IF p_user_id IS NOT NULL AND v_cursor = p_user_id THEN
      RETURN true;
    END IF;

    IF v_cursor = ANY(v_visited) THEN
      RETURN true;
    END IF;

    v_visited := array_append(v_visited, v_cursor);

    SELECT fu.referred_by_user_id
    INTO v_cursor
    FROM public.fundora_users fu
    WHERE fu.id = v_cursor;
  END LOOP;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.would_create_referral_cycle(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.would_create_referral_cycle(bigint, bigint) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.resolve_valid_referrer(text);

CREATE OR REPLACE FUNCTION public.resolve_valid_referrer(p_referral_code text)
RETURNS TABLE (
  referrer_user_id bigint,
  referrer_mobile text,
  referrer_name text,
  canonical_code text,
  is_root_user boolean,
  referral_status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH input_clean AS (
    SELECT nullif(upper(trim(coalesce(p_referral_code, ''))), '') AS raw_upper
  )
  SELECT
    fu.id AS referrer_user_id,
    fu.mobile AS referrer_mobile,
    fu.full_name AS referrer_name,
    coalesce(nullif(upper(trim(fu.referral_code)), ''), 'FV-' || fu.id::text) AS canonical_code,
    coalesce(fu.is_root_user, false) AS is_root_user,
    coalesce(fu.referral_status, 'active') AS referral_status
  FROM public.fundora_users fu, input_clean ic
  WHERE ic.raw_upper IS NOT NULL
    AND coalesce(fu.is_active, true) = true
    AND coalesce(fu.is_blocked, false) = false
    AND coalesce(fu.is_deactivated, false) = false
    AND coalesce(fu.referral_status, 'active') = 'active'
    AND (
      (fu.referral_code IS NOT NULL AND upper(trim(fu.referral_code)) = ic.raw_upper)
      OR ('FV-' || fu.id::text) = ic.raw_upper
    )
  ORDER BY (upper(trim(coalesce(fu.referral_code, ''))) = ic.raw_upper) DESC, fu.id ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_valid_referrer(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_valid_referrer(text) TO service_role;

-- ----------------------------------------------------------------------------
-- SECTION 4: SAFE NON-DESTRUCTIVE BACKFILL FOR EXISTING ~51 USERS
-- ----------------------------------------------------------------------------
-- Runs BEFORE attaching strict new-user trigger so existing legacy records are
-- preserved faithfully:
--   - Missing referral_code -> assigns sequential FV100001+
--   - Existing sponsor text -> links referred_by_user_id ONLY if non-self & non-cyclic match exists
--   - Missing sponsor -> marks is_legacy_user = true (NEVER fabricates a fake sponsor)
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_fundora_users_enforce_new_referral ON public.fundora_users;
DROP TRIGGER IF EXISTS trg_fundora_users_referral_guards ON public.fundora_users;

DO $$
DECLARE
  v_row record;
  v_sponsor_id bigint;
  v_ref_digits text;
BEGIN
  PERFORM set_config('finvoyage.trusted_rpc', '1', true);
  PERFORM set_config('finvoyage.migration_backfill', '1', true);

  -- 4A. Backfill unique Referral Numbers for existing users lacking referral_code
  FOR v_row IN
    SELECT id
    FROM public.fundora_users
    WHERE nullif(trim(coalesce(referral_code, '')), '') IS NULL
    ORDER BY id ASC
  LOOP
    UPDATE public.fundora_users
    SET referral_code = public.generate_unique_referral_code(),
        updated_at = coalesce(updated_at, now())
    WHERE id = v_row.id;
  END LOOP;

  -- Uppercase/normalize any existing custom referral codes
  UPDATE public.fundora_users
  SET referral_code = upper(trim(referral_code))
  WHERE referral_code IS NOT NULL
    AND referral_code <> upper(trim(referral_code));

  -- 4B. Link referred_by_user_id ONLY where existing referred_by matches a real non-self sponsor
  FOR v_row IN
    SELECT id, referred_by, mobile
    FROM public.fundora_users
    WHERE referred_by_user_id IS NULL
      AND nullif(trim(coalesce(referred_by, '')), '') IS NOT NULL
      AND coalesce(is_root_user, false) = false
    ORDER BY id ASC
  LOOP
    v_sponsor_id := NULL;
    v_ref_digits := regexp_replace(trim(coalesce(v_row.referred_by, '')), '\D', '', 'g');

    SELECT fu.id
    INTO v_sponsor_id
    FROM public.fundora_users fu
    WHERE fu.id <> v_row.id
      AND (
        (fu.referral_code IS NOT NULL AND upper(trim(fu.referral_code)) = upper(trim(v_row.referred_by)))
        OR ('FV-' || fu.id::text) = upper(trim(v_row.referred_by))
        OR (
          length(v_ref_digits) >= 10
          AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
          AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_ref_digits, 10)
        )
      )
    ORDER BY fu.id ASC
    LIMIT 1;

    IF v_sponsor_id IS NOT NULL AND NOT public.would_create_referral_cycle(v_row.id, v_sponsor_id) THEN
      UPDATE public.fundora_users
      SET referred_by_user_id = v_sponsor_id,
          is_legacy_user = false
      WHERE id = v_row.id;
    END IF;
  END LOOP;

  -- 4C. Preserve existing un-referred users as explicit legacy accounts (zero fake sponsors)
  UPDATE public.fundora_users
  SET is_legacy_user = true
  WHERE coalesce(is_root_user, false) = false
    AND referred_by_user_id IS NULL
    AND nullif(trim(coalesce(referred_by, '')), '') IS NULL
    AND coalesce(is_legacy_user, false) = false;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 5: MANDATORY REFERRAL TRIGGERS, IMMUTABILITY & COLUMN GUARDS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_user_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := to_jsonb(OLD);
BEGIN
  IF current_setting('finvoyage.migration_backfill', true) = '1'
     AND auth.role() IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF current_setting('finvoyage.trusted_rpc', true) = '1'
     OR auth.role() = 'service_role'
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF (v_new -> 'wallet_balance') IS DISTINCT FROM (v_old -> 'wallet_balance')
     OR (v_new -> 'total_earning') IS DISTINCT FROM (v_old -> 'total_earning')
     OR (v_new -> 'is_active') IS DISTINCT FROM (v_old -> 'is_active')
     OR (v_new -> 'is_blocked') IS DISTINCT FROM (v_old -> 'is_blocked')
     OR (v_new -> 'is_deactivated') IS DISTINCT FROM (v_old -> 'is_deactivated')
     OR (v_new -> 'account_status') IS DISTINCT FROM (v_old -> 'account_status')
     OR (v_new -> 'role') IS DISTINCT FROM (v_old -> 'role')
     OR (v_new -> 'password_hash') IS DISTINCT FROM (v_old -> 'password_hash')
     OR (v_new -> 'referred_by') IS DISTINCT FROM (v_old -> 'referred_by')
     OR (v_new -> 'referred_by_user_id') IS DISTINCT FROM (v_old -> 'referred_by_user_id')
     OR (v_new -> 'referral_code') IS DISTINCT FROM (v_old -> 'referral_code')
     OR (v_new -> 'is_root_user') IS DISTINCT FROM (v_old -> 'is_root_user')
     OR (v_new -> 'is_legacy_user') IS DISTINCT FROM (v_old -> 'is_legacy_user')
     OR (v_new -> 'referral_status') IS DISTINCT FROM (v_old -> 'referral_status')
     OR (v_new -> 'admin_notes') IS DISTINCT FROM (v_old -> 'admin_notes') THEN
    RAISE EXCEPTION 'Unauthorized modification of protected user account, wallet, referral, or earning columns.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_fundora_users_referral_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_digits text := regexp_replace(trim(coalesce(NEW.mobile, '')), '\D', '', 'g');
  v_old_digits text;
  v_sponsor record;
  v_ref_input text;
  v_sponsor_digits text;
  v_is_super_or_service boolean := (
    auth.role() = 'service_role'
    OR current_setting('finvoyage.trusted_root_create', true) = '1'
    OR current_setting('finvoyage.trusted_rpc', true) = '1'
    OR public.is_super_admin()
  );
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('finvoyage.migration_backfill', true) = '1'
     AND auth.role() IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(73001);

  -- Normalize referral_status
  NEW.referral_status := lower(trim(coalesce(NEW.referral_status, 'active')));
  IF NEW.referral_status NOT IN ('active', 'disabled') THEN
    RAISE EXCEPTION 'Invalid referral_status "%". Allowed values: active, disabled.', NEW.referral_status;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Block duplicate normalized 10-digit mobile numbers across new accounts
    IF length(v_new_digits) >= 10 THEN
      IF EXISTS (
        SELECT 1
        FROM public.fundora_users existing_u
        WHERE length(regexp_replace(trim(coalesce(existing_u.mobile, '')), '\D', '', 'g')) >= 10
          AND right(regexp_replace(trim(coalesce(existing_u.mobile, '')), '\D', '', 'g'), 10) = right(v_new_digits, 10)
      ) THEN
        RAISE EXCEPTION 'Duplicate mobile number: an account with this mobile number already exists.'
          USING ERRCODE = '23505';
      END IF;
    END IF;

    -- Assign permanent sequential Referral Number (FV100001+) if omitted
    IF nullif(trim(coalesce(NEW.referral_code, '')), '') IS NULL THEN
      NEW.referral_code := public.generate_unique_referral_code();
    ELSE
      NEW.referral_code := upper(trim(NEW.referral_code));
      IF EXISTS (
        SELECT 1 FROM public.fundora_users existing_c
        WHERE upper(trim(coalesce(existing_c.referral_code, ''))) = NEW.referral_code
      ) THEN
        RAISE EXCEPTION 'Referral Number "%" is already assigned.', NEW.referral_code
          USING ERRCODE = '23505';
      END IF;
    END IF;

    IF coalesce(NEW.is_root_user, false) = true THEN
      IF NOT v_is_super_or_service THEN
        RAISE EXCEPTION 'Forbidden: Only a verified Super Admin can create root users.';
      END IF;
      NEW.is_root_user := true;
      NEW.is_legacy_user := false;
      NEW.referred_by := NULL;
      NEW.referred_by_user_id := NULL;
      RETURN NEW;
    END IF;

    -- Mandatory Referral Registration for all non-root users
    v_ref_input := nullif(trim(coalesce(NEW.referred_by, '')), '');

    IF NEW.referred_by_user_id IS NOT NULL THEN
      SELECT
        fu.id AS referrer_user_id,
        fu.mobile AS referrer_mobile,
        fu.full_name AS referrer_name,
        coalesce(nullif(upper(trim(fu.referral_code)), ''), 'FV-' || fu.id::text) AS canonical_code,
        coalesce(fu.is_active, true) AS is_active,
        coalesce(fu.is_blocked, false) AS is_blocked,
        coalesce(fu.is_deactivated, false) AS is_deactivated,
        coalesce(fu.referral_status, 'active') AS referral_status
      INTO v_sponsor
      FROM public.fundora_users fu
      WHERE fu.id = NEW.referred_by_user_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid Referral Number: Sponsor user ID % not found.', NEW.referred_by_user_id;
      END IF;

      IF v_sponsor.is_active = false OR v_sponsor.is_blocked = true OR v_sponsor.is_deactivated = true OR v_sponsor.referral_status <> 'active' THEN
        RAISE EXCEPTION 'Referral Number "%" is disabled or inactive.', v_sponsor.canonical_code;
      END IF;

      IF v_ref_input IS NOT NULL AND upper(v_ref_input) <> v_sponsor.canonical_code AND upper(v_ref_input) <> ('FV-' || v_sponsor.referrer_user_id::text) THEN
        RAISE EXCEPTION 'Referral mismatch between referred_by (%) and referred_by_user_id (%).', v_ref_input, NEW.referred_by_user_id;
      END IF;
    ELSE
      IF v_ref_input IS NULL THEN
        RAISE EXCEPTION 'Referral Number is mandatory for new account registration.';
      END IF;

      SELECT
        r.referrer_user_id,
        r.referrer_mobile,
        r.referrer_name,
        r.canonical_code
      INTO v_sponsor
      FROM public.resolve_valid_referrer(v_ref_input) r;

      IF NOT FOUND OR v_sponsor.referrer_user_id IS NULL THEN
        RAISE EXCEPTION 'Invalid or disabled Referral Number "%". A valid active sponsor is required.', v_ref_input;
      END IF;
    END IF;

    -- Block self-referral
    v_sponsor_digits := regexp_replace(trim(coalesce(v_sponsor.referrer_mobile, '')), '\D', '', 'g');
    IF (NEW.id IS NOT NULL AND NEW.id = v_sponsor.referrer_user_id)
       OR (length(v_new_digits) >= 10 AND length(v_sponsor_digits) >= 10 AND right(v_new_digits, 10) = right(v_sponsor_digits, 10))
       OR (upper(trim(NEW.referral_code)) = upper(trim(v_sponsor.canonical_code))) THEN
      RAISE EXCEPTION 'Self-referral is not allowed.';
    END IF;

    NEW.referred_by_user_id := v_sponsor.referrer_user_id;
    NEW.referred_by := v_sponsor.canonical_code;
    NEW.is_root_user := false;
    NEW.is_legacy_user := false;
    RETURN NEW;
  END IF;

  -- UPDATE guards
  v_old_digits := regexp_replace(trim(coalesce(OLD.mobile, '')), '\D', '', 'g');
  IF v_new_digits IS DISTINCT FROM v_old_digits AND length(v_new_digits) >= 10 THEN
    IF EXISTS (
      SELECT 1
      FROM public.fundora_users existing_u
      WHERE existing_u.id <> NEW.id
        AND length(regexp_replace(trim(coalesce(existing_u.mobile, '')), '\D', '', 'g')) >= 10
        AND right(regexp_replace(trim(coalesce(existing_u.mobile, '')), '\D', '', 'g'), 10) = right(v_new_digits, 10)
    ) THEN
      RAISE EXCEPTION 'Duplicate mobile number: another account already uses this number.'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Permanent Referral Number immutability once assigned
  IF nullif(trim(coalesce(OLD.referral_code, '')), '') IS NOT NULL THEN
    IF nullif(trim(coalesce(NEW.referral_code, '')), '') IS NULL
       OR upper(trim(NEW.referral_code)) IS DISTINCT FROM upper(trim(OLD.referral_code)) THEN
      RAISE EXCEPTION 'Referral Number is permanently mapped and cannot be modified or removed.';
    END IF;
    NEW.referral_code := upper(trim(OLD.referral_code));
  ELSIF nullif(trim(coalesce(NEW.referral_code, '')), '') IS NOT NULL THEN
    NEW.referral_code := upper(trim(NEW.referral_code));
  END IF;

  -- Restrict hierarchy / sponsor / root / referral_status modifications to Super Admin or service_role
  IF NEW.referred_by IS DISTINCT FROM OLD.referred_by
     OR NEW.referred_by_user_id IS DISTINCT FROM OLD.referred_by_user_id
     OR NEW.is_root_user IS DISTINCT FROM OLD.is_root_user
     OR NEW.is_legacy_user IS DISTINCT FROM OLD.is_legacy_user
     OR NEW.referral_status IS DISTINCT FROM OLD.referral_status THEN
    IF NOT v_is_super_or_service THEN
      RAISE EXCEPTION 'Forbidden: Only Super Admin or trusted backend workflows may modify referral hierarchy fields.';
    END IF;
  END IF;

  IF coalesce(NEW.is_root_user, false) = true THEN
    IF NEW.referred_by IS NOT NULL OR NEW.referred_by_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Root users cannot have a sponsor (referred_by must be NULL).';
    END IF;
  ELSIF NEW.referred_by_user_id IS NOT NULL AND NEW.referred_by_user_id IS DISTINCT FROM OLD.referred_by_user_id THEN
    IF NEW.referred_by_user_id = NEW.id THEN
      RAISE EXCEPTION 'Self-referral is not allowed.';
    END IF;

    IF public.would_create_referral_cycle(NEW.id, NEW.referred_by_user_id) THEN
      RAISE EXCEPTION 'Circular referral relationship blocked (cycle detected in ancestor chain).';
    END IF;

    SELECT
      fu.id,
      coalesce(nullif(upper(trim(fu.referral_code)), ''), 'FV-' || fu.id::text) AS canonical_code,
      coalesce(fu.is_active, true) AS is_active,
      coalesce(fu.is_blocked, false) AS is_blocked,
      coalesce(fu.is_deactivated, false) AS is_deactivated,
      coalesce(fu.referral_status, 'active') AS referral_status
    INTO v_sponsor
    FROM public.fundora_users fu
    WHERE fu.id = NEW.referred_by_user_id;

    IF NOT FOUND OR v_sponsor.is_active = false OR v_sponsor.is_blocked = true OR v_sponsor.is_deactivated = true OR v_sponsor.referral_status <> 'active' THEN
      RAISE EXCEPTION 'Target sponsor ID % does not exist or is inactive/disabled.', NEW.referred_by_user_id;
    END IF;

    NEW.referred_by := v_sponsor.canonical_code;
    NEW.is_legacy_user := false;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
CREATE TRIGGER trg_guard_user_sensitive_columns
  BEFORE UPDATE ON public.fundora_users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_sensitive_columns();

DROP TRIGGER IF EXISTS trg_fundora_users_referral_guards ON public.fundora_users;
CREATE TRIGGER trg_fundora_users_referral_guards
  BEFORE INSERT OR UPDATE ON public.fundora_users
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_fundora_users_referral_guards();

-- ----------------------------------------------------------------------------
-- SECTION 6: PRIVILEGE HARDENING, RLS POLICIES & AUDITED RPCs
-- ----------------------------------------------------------------------------
ALTER TABLE public.fundora_users ENABLE ROW LEVEL SECURITY;

-- Enforce least-privilege table & column permissions on public.fundora_users
REVOKE ALL ON TABLE public.fundora_users FROM PUBLIC, anon;
REVOKE INSERT, DELETE ON TABLE public.fundora_users FROM authenticated;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'password_hash'
  ) THEN
    REVOKE SELECT (password_hash) ON public.fundora_users FROM PUBLIC, anon, authenticated;
    REVOKE UPDATE (password_hash) ON public.fundora_users FROM PUBLIC, anon, authenticated;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'
  ) THEN
    REVOKE SELECT (password_hash) ON public.users FROM PUBLIC, anon, authenticated;
    REVOKE UPDATE (password_hash) ON public.users FROM PUBLIC, anon, authenticated;
    REVOKE INSERT, UPDATE, DELETE ON public.users FROM PUBLIC, anon, authenticated;
  END IF;
END
$$;

REVOKE UPDATE (
  wallet_balance,
  total_earning,
  role,
  referral_code,
  referred_by,
  referred_by_user_id,
  is_root_user,
  is_legacy_user,
  referral_status
) ON public.fundora_users FROM PUBLIC, anon, authenticated;

-- Allow admins with `referrals` permission to read non-secret user hierarchy records
DROP POLICY IF EXISTS "Admins read fundora_users for referrals" ON public.fundora_users;
CREATE POLICY "Admins read fundora_users for referrals"
  ON public.fundora_users
  FOR SELECT
  TO authenticated
  USING (public.has_admin_permission('referrals'));

-- Audited Super-Admin Sponsor Assignment / Correction RPC
CREATE OR REPLACE FUNCTION public.admin_assign_user_sponsor(
  p_target_user_id bigint,
  p_sponsor_referral_code text,
  p_reason text DEFAULT 'Sponsor assignment by Super Admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_email text := lower(trim(coalesce(auth.jwt() ->> 'email', 'service_role')));
  v_target public.fundora_users%ROWTYPE;
  v_sponsor record;
  v_old_sponsor text;
  v_old_sponsor_id bigint;
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Forbidden: Only verified AAL2 Super Admin can reassign user sponsors.';
  END IF;

  SELECT * INTO v_target
  FROM public.fundora_users
  WHERE id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user ID % not found.', p_target_user_id;
  END IF;

  SELECT r.referrer_user_id, r.referrer_mobile, r.referrer_name, r.canonical_code
  INTO v_sponsor
  FROM public.resolve_valid_referrer(p_sponsor_referral_code) r;

  IF NOT FOUND OR v_sponsor.referrer_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or disabled sponsor Referral Number "%".', p_sponsor_referral_code;
  END IF;

  IF v_sponsor.referrer_user_id = v_target.id THEN
    RAISE EXCEPTION 'Self-referral is not allowed.';
  END IF;

  IF public.would_create_referral_cycle(v_target.id, v_sponsor.referrer_user_id) THEN
    RAISE EXCEPTION 'Circular referral relationship rejected.';
  END IF;

  v_old_sponsor := v_target.referred_by;
  v_old_sponsor_id := v_target.referred_by_user_id;

  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.fundora_users
  SET referred_by_user_id = v_sponsor.referrer_user_id,
      referred_by = v_sponsor.canonical_code,
      is_root_user = false,
      is_legacy_user = false,
      updated_at = now()
  WHERE id = v_target.id;

  IF to_regclass('public.referrals') IS NOT NULL THEN
    INSERT INTO public.referrals (
      referrer_id,
      referrer_name,
      referrer_phone,
      referred_user_id,
      referred_user_name,
      referred_user_phone,
      reward_amount,
      status
    )
    VALUES (
      'FV-' || v_sponsor.referrer_user_id::text,
      v_sponsor.referrer_name,
      v_sponsor.referrer_mobile,
      'FV-' || v_target.id::text,
      v_target.full_name,
      v_target.mobile,
      0,
      'pending'
    )
    ON CONFLICT (referred_user_id) DO UPDATE SET
      referrer_id = EXCLUDED.referrer_id,
      referrer_name = EXCLUDED.referrer_name,
      referrer_phone = EXCLUDED.referrer_phone;
  END IF;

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
    )
    VALUES (
      v_caller_email,
      'super_admin',
      'assign_user_sponsor',
      'referrals',
      'FV-' || v_target.id::text,
      coalesce(nullif(trim(p_reason), ''), 'Sponsor assigned via Super Admin RPC'),
      jsonb_build_object('referred_by', v_old_sponsor, 'referred_by_user_id', v_old_sponsor_id),
      jsonb_build_object('referred_by', v_sponsor.canonical_code, 'referred_by_user_id', v_sponsor.referrer_user_id),
      'success'
    );
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_target.id,
    'referral_code', v_target.referral_code,
    'referred_by', v_sponsor.canonical_code,
    'referred_by_user_id', v_sponsor.referrer_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_assign_user_sponsor(bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_user_sponsor(bigint, text, text) TO authenticated, service_role;

-- User-scoped Referral Summary RPC for authenticated APK users
-- Returns ONLY the authenticated user's own Referral Number, sponsor summary, and downline counts/list
CREATE OR REPLACE FUNCTION public.get_my_referral_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_me public.fundora_users%ROWTYPE;
  v_sponsor jsonb := null;
  v_direct_count integer := 0;
  v_indirect_count integer := 0;
  v_direct_users jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT *
  INTO v_me
  FROM public.fundora_users fu
  WHERE fu.auth_user_id = v_uid
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authenticated user profile not found.';
  END IF;

  IF v_me.referred_by_user_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', s.id,
      'full_name', s.full_name,
      'referral_code', s.referral_code
    )
    INTO v_sponsor
    FROM public.fundora_users s
    WHERE s.id = v_me.referred_by_user_id;
  END IF;

  SELECT
    count(*)::integer,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', d.id,
          'full_name', d.full_name,
          'referral_code', d.referral_code,
          'is_active', (coalesce(d.is_active, true) AND NOT coalesce(d.is_blocked, false) AND NOT coalesce(d.is_deactivated, false)),
          'created_at', d.created_at
        )
        ORDER BY d.created_at DESC NULLS LAST, d.id DESC
      ),
      '[]'::jsonb
    )
  INTO v_direct_count, v_direct_users
  FROM public.fundora_users d
  WHERE d.referred_by_user_id = v_me.id;

  WITH RECURSIVE downline AS (
    SELECT
      c.id,
      1 AS depth,
      ARRAY[v_me.id, c.id] AS visited_path
    FROM public.fundora_users c
    WHERE c.referred_by_user_id = v_me.id
    UNION ALL
    SELECT
      child.id,
      dl.depth + 1,
      dl.visited_path || child.id
    FROM public.fundora_users child
    JOIN downline dl ON child.referred_by_user_id = dl.id
    WHERE dl.depth < 50
      AND NOT (child.id = ANY(dl.visited_path))
  )
  SELECT count(*)::integer
  INTO v_indirect_count
  FROM downline
  WHERE depth >= 2;

  RETURN jsonb_build_object(
    'user_id', v_me.id,
    'referral_code', v_me.referral_code,
    'referred_by', v_me.referred_by,
    'referred_by_user_id', v_me.referred_by_user_id,
    'is_root_user', coalesce(v_me.is_root_user, false),
    'is_legacy_user', coalesce(v_me.is_legacy_user, false),
    'referral_status', coalesce(v_me.referral_status, 'active'),
    'sponsor', v_sponsor,
    'direct_count', v_direct_count,
    'indirect_count', v_indirect_count,
    'direct_referrals', v_direct_users
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_referral_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_referral_summary() TO authenticated;

-- Admin Network Metrics RPC (respects referrals / users RBAC + AAL2)
CREATE OR REPLACE FUNCTION public.get_referral_network_metrics()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_users bigint := 0;
  v_root_users bigint := 0;
  v_legacy_users bigint := 0;
  v_active_users bigint := 0;
  v_inactive_users bigint := 0;
  v_referred_users bigint := 0;
BEGIN
  IF NOT (
    public.has_admin_permission('referrals')
    OR public.has_admin_permission('users')
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'Permission denied: Referrals or Users permission required.';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE coalesce(is_root_user, false) = true),
    count(*) FILTER (WHERE coalesce(is_legacy_user, false) = true),
    count(*) FILTER (
      WHERE coalesce(is_active, true) = true
        AND coalesce(is_blocked, false) = false
        AND coalesce(is_deactivated, false) = false
    ),
    count(*) FILTER (
      WHERE coalesce(is_active, true) = false
        OR coalesce(is_blocked, false) = true
        OR coalesce(is_deactivated, false) = true
    ),
    count(*) FILTER (WHERE referred_by_user_id IS NOT NULL)
  INTO
    v_total_users,
    v_root_users,
    v_legacy_users,
    v_active_users,
    v_inactive_users,
    v_referred_users
  FROM public.fundora_users;

  RETURN jsonb_build_object(
    'total_users', v_total_users,
    'root_users', v_root_users,
    'legacy_users', v_legacy_users,
    'active_users', v_active_users,
    'inactive_users', v_inactive_users,
    'referred_users', v_referred_users
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_referral_network_metrics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_referral_network_metrics() TO authenticated, service_role;

-- Refresh PostgREST schema cache so new columns & RPCs become immediately discoverable
NOTIFY pgrst, 'reload schema';

COMMIT;

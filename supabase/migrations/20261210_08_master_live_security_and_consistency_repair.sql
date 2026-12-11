-- ============================================================================
-- FINVOYAGE MASTER LIVE DATABASE & SECURITY REPAIR (CONSOLIDATED MIGRATION 08)
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://fin-two-lac.vercel.app)
-- Android Package  : com.aistudio.finvoyage.bktix
-- Booking Capacity : 180 seats
-- Merchant UPI     : Q164166564@ybl (preserved non-destructively)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
--
-- NON-DESTRUCTIVE SAFETY GUARANTEE:
--   * ZERO DROP TABLE / DROP SCHEMA / TRUNCATE / DELETE of production data
--   * Preserves all existing fundora_users, fundora_bookings, Seat 1 legacy
--     records, fundora_winners, fundora_withdrawals, fundora_settings, and
--     admin_users (including Super Admin skimraiali786@gmail.com).
--   * Fully idempotent (safe to re-run safely).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SECTION 0: PRE-FLIGHT READ-ONLY DIAGNOSTICS (NO MUTATIONS)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_users bigint := 0;
  v_bookings bigint := 0;
  v_dup_seats bigint := 0;
  v_dup_utrs bigint := 0;
  v_admins bigint := 0;
BEGIN
  IF to_regclass('public.fundora_users') IS NOT NULL THEN
    SELECT count(*) INTO v_users FROM public.fundora_users;
  END IF;
  IF to_regclass('public.fundora_bookings') IS NOT NULL THEN
    SELECT count(*) INTO v_bookings FROM public.fundora_bookings;
    SELECT count(*) INTO v_dup_seats FROM (
      SELECT seat_number FROM public.fundora_bookings
      WHERE lower(coalesce(status, '')) IN ('confirmed', 'approved')
      GROUP BY seat_number HAVING count(*) > 1
    ) s;
    SELECT count(*) INTO v_dup_utrs FROM (
      SELECT upper(regexp_replace(trim(coalesce(utr_number, '')), '\s+', '', 'g')) AS u
      FROM public.fundora_bookings
      WHERE lower(coalesce(status, '')) IN ('confirmed', 'approved', 'pending')
        AND nullif(trim(coalesce(utr_number, '')), '') IS NOT NULL
      GROUP BY 1 HAVING count(*) > 1
    ) uq;
  END IF;
  IF to_regclass('public.admin_users') IS NOT NULL THEN
    SELECT count(*) INTO v_admins FROM public.admin_users;
  END IF;

  RAISE NOTICE 'FINVOYAGE PRE-FLIGHT: users=%, bookings=%, admins=%, historical_dup_confirmed_seats=%, historical_dup_utrs=%',
    v_users, v_bookings, v_admins, v_dup_seats, v_dup_utrs;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 1: ADMIN RBAC SCHEMA, ZERO-POLICY LOCKOUT FIX & AUDIT TRAIL
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_users (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id uuid,
  identifier text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT 'Administrator',
  password_hash text,
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('super_admin', 'admin')),
  permissions jsonb NOT NULL DEFAULT '{
    "dashboard": false,
    "users": false,
    "payments": false,
    "withdrawals": false,
    "wallets": false,
    "qr_upi": false,
    "bookings": false,
    "winners": false,
    "notifications": false,
    "campaigns": false,
    "referrals": false,
    "support": false,
    "reports": false,
    "apk_management": false,
    "settings": false,
    "sql_management": false
  }'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower ON public.admin_users(lower(identifier));
CREATE INDEX IF NOT EXISTS idx_admin_users_user_id ON public.admin_users(user_id) WHERE user_id IS NOT NULL;

-- Backfill user_id link on existing admin_users where auth.users email matches identifier (non-destructive)
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    UPDATE public.admin_users a
    SET user_id = au.id,
        updated_at = now()
    FROM auth.users au
    WHERE a.user_id IS NULL
      AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(au.email, '')));
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped auth.users backfill on admin_users due to privilege restrictions.';
END
$$;

-- Verified Super Admin Check:
--   * Strictly requires AAL2 MFA session
--   * Explicitly blocks disabled admin_users rows (is_active = false)
--   * Zero hardcoded email bypasses
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users d
      WHERE (
        d.id = auth.uid()::text
        OR lower(d.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
        OR (d.user_id IS NOT NULL AND d.user_id = auth.uid())
      )
      AND coalesce(d.is_active, true) = false
    )
    AND (
      coalesce((auth.jwt() -> 'app_metadata' ->> 'role'), '') = 'super_admin'
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE (
          a.id = auth.uid()::text
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
        )
        AND lower(a.role) = 'super_admin'
        AND coalesce(a.is_active, true) = true
      )
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE (
          a.id = auth.uid()::text
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
        )
        AND coalesce(a.is_active, true) = true
      )
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.has_admin_permission(perm_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE (
          a.id = auth.uid()::text
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
        )
        AND coalesce(a.is_active, true) = true
        AND coalesce((a.permissions ->> perm_key)::boolean, false) = true
      )
    )
  );
$$;

-- Align legacy is_finvoyage_admin() to hardened AAL2 + admin_users RBAC
CREATE OR REPLACE FUNCTION public.is_finvoyage_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_admin();
$$;

REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_admin_permission(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_finvoyage_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_finvoyage_admin() TO authenticated;

-- Fix admin_users 0-policies lockout + revoke dangerous privileges + grant SELECT to authenticated
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.admin_users FROM authenticated;
GRANT SELECT ON TABLE public.admin_users TO authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.admin_users TO authenticated;

DO $$
DECLARE
  v_pol record;
BEGIN
  FOR v_pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_users'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.admin_users;', v_pol.policyname);
  END LOOP;
END
$$;

-- AAL1 authenticated admins may read ONLY their own row during MFA verification or recovery step;
-- AAL2 Super Admins may read/manage all rows.
CREATE POLICY "Admins read own or all if super admin"
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (
    public.is_super_admin()
    OR id = auth.uid()::text
    OR (user_id IS NOT NULL AND user_id = auth.uid())
    OR lower(identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

CREATE POLICY "Super admin manage all admins"
  ON public.admin_users
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- Append-Only Admin Audit Logs
CREATE TABLE IF NOT EXISTS public.admin_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_email text NOT NULL,
  admin_name text,
  admin_role text NOT NULL DEFAULT 'admin',
  action text NOT NULL,
  module text NOT NULL,
  target_id text,
  details text NOT NULL DEFAULT '',
  before_data jsonb,
  after_data jsonb,
  result text NOT NULL DEFAULT 'success',
  error_message text,
  client_info text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_activity_logs FROM PUBLIC, anon;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.admin_activity_logs FROM authenticated;

DROP POLICY IF EXISTS "Admins insert activity logs" ON public.admin_activity_logs;
DROP POLICY IF EXISTS "Admins read activity logs" ON public.admin_activity_logs;
CREATE POLICY "Admins insert activity logs"
  ON public.admin_activity_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());
CREATE POLICY "Admins read activity logs"
  ON public.admin_activity_logs
  FOR SELECT
  TO authenticated
  USING (public.is_super_admin());


-- ----------------------------------------------------------------------------
-- SECTION 2: REVOKE OVER-PERMISSIVE PUBLIC/ANON POLICIES & LOCK LEGACY FUNCTIONS
-- ----------------------------------------------------------------------------
-- 2A. Dynamically remove ALL open PUBLIC / USING(true) / WITH CHECK(true) policies on
--     the 5 exposed production base tables before applying strict scoped policies.
DO $$
DECLARE
  v_tbl text;
  v_pol record;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'fundora_users',
    'fundora_bookings',
    'fundora_winners',
    'fundora_withdrawals',
    'fundora_settings'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_tbl AND c.relkind IN ('r', 'p')
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_tbl);
      EXECUTE format('REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.%I FROM PUBLIC, anon, authenticated;', v_tbl);
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON TABLE public.%I FROM PUBLIC, anon;', v_tbl);

      FOR v_pol IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = v_tbl
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_pol.policyname, v_tbl);
      END LOOP;
    END IF;
  END LOOP;
END
$$;

-- 2B. Lock legacy direct-write SECURITY DEFINER functions (book_seat & verify_and_credit_deposit)
--     so unauthenticated/anon or arbitrary authenticated clients cannot forge confirmed bookings
--     or credit wallets directly. Also pin search_path = public on legacy functions.
DO $$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN
    SELECT p.oid::regprocedure AS sig, p.proname
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('book_seat', 'verify_and_credit_deposit', 'is_finvoyage_admin', 'rls_auto_enable', 'publish_monthly_winner')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public;', v_fn.sig);
    IF v_fn.proname IN ('book_seat', 'verify_and_credit_deposit') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_fn.sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role;', v_fn.sig);
    ELSIF v_fn.proname = 'rls_auto_enable' THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_fn.sig);
    END IF;
  END LOOP;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 3: USERS BASE TABLE (public.fundora_users) HARDENING & COLUMN PROTECTION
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
     OR (v_new -> 'admin_notes') IS DISTINCT FROM (v_old -> 'admin_notes') THEN
    RAISE EXCEPTION 'Unauthorized modification of protected user account, wallet, referral, or earning columns.';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_users' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS auth_user_id uuid;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS wallet_balance numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_blocked boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_deactivated boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active';
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS admin_notes text DEFAULT '';
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referral_code text;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referred_by text;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conname = 'chk_fundora_users_wallet_non_negative'
        AND conrelid = 'public.fundora_users'::regclass
    ) THEN
      ALTER TABLE public.fundora_users
        ADD CONSTRAINT chk_fundora_users_wallet_non_negative
        CHECK (wallet_balance >= 0) NOT VALID;
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_users_auth_user_id
      ON public.fundora_users(auth_user_id)
      WHERE auth_user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_fundora_users_mobile ON public.fundora_users(mobile);
    CREATE INDEX IF NOT EXISTS idx_fundora_users_last_active_at ON public.fundora_users(last_active_at DESC);

    DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
    CREATE TRIGGER trg_guard_user_sensitive_columns
      BEFORE UPDATE ON public.fundora_users
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_user_sensitive_columns();

    -- Close direct anon table access completely (login/signup runs through mobile-auth-bridge Edge Function)
    REVOKE ALL ON TABLE public.fundora_users FROM PUBLIC, anon;
    REVOKE INSERT, DELETE ON TABLE public.fundora_users FROM authenticated;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'password_hash') THEN
      REVOKE SELECT (password_hash) ON public.fundora_users FROM anon, authenticated;
      REVOKE UPDATE (password_hash) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'wallet_balance') THEN
      REVOKE UPDATE (wallet_balance) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'total_earning') THEN
      REVOKE UPDATE (total_earning) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'role') THEN
      REVOKE UPDATE (role) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'referred_by') THEN
      REVOKE UPDATE (referred_by) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_active') THEN
      REVOKE UPDATE (is_active) ON public.fundora_users FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_blocked') THEN
      REVOKE UPDATE (is_blocked) ON public.fundora_users FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_deactivated') THEN
      REVOKE UPDATE (is_deactivated) ON public.fundora_users FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'account_status') THEN
      REVOKE UPDATE (account_status) ON public.fundora_users FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'admin_notes') THEN
      REVOKE UPDATE (admin_notes) ON public.fundora_users FROM anon;
    END IF;

    CREATE POLICY "Admins manage all fundora_users"
      ON public.fundora_users
      FOR ALL
      TO authenticated
      USING (
        public.has_admin_permission('users')
        OR public.has_admin_permission('wallets')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      )
      WITH CHECK (
        public.has_admin_permission('users')
        OR public.has_admin_permission('wallets')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      );

    CREATE POLICY "Users read own fundora_users"
      ON public.fundora_users
      FOR SELECT
      TO authenticated
      USING (
        auth_user_id = auth.uid()
        OR (
          length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
          AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10)
            = right(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g'), 10)
        )
      );

    CREATE POLICY "Users update own fundora_users safe"
      ON public.fundora_users
      FOR UPDATE
      TO authenticated
      USING (
        (
          auth_user_id = auth.uid()
          OR (
            length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
            AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10)
              = right(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g'), 10)
          )
        )
        AND coalesce(is_blocked, false) = false
        AND coalesce(is_deactivated, false) = false
        AND coalesce(is_active, true) = true
      )
      WITH CHECK (
        auth_user_id = auth.uid()
        OR (
          length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
          AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10)
            = right(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g'), 10)
        )
      );
  END IF;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 4: 180-SEAT BOOKINGS INTEGRITY, PARTIAL UNIQUE INDEXES & SCOPED RLS
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_bookings' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS customer_id text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS sender_upi_id text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS proof_image_base64 text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS png_uploaded_at text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS payment_submitted_at text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS expires_at timestamptz;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS verified_by text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS verified_at timestamptz;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS admin_notes text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS rejection_reason text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS normalized_utr text;
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
    ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS post_repair_enforced boolean NOT NULL DEFAULT false;

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conname = 'chk_fundora_bookings_seat_range'
        AND conrelid = 'public.fundora_bookings'::regclass
    ) THEN
      ALTER TABLE public.fundora_bookings
        ADD CONSTRAINT chk_fundora_bookings_seat_range
        CHECK (seat_number BETWEEN 1 AND 180) NOT VALID;
    END IF;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.fn_fundora_bookings_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm_utr text;
  v_new_status text := lower(trim(coalesce(NEW.status, '')));
  v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN lower(trim(coalesce(OLD.status, ''))) ELSE '' END;
  v_needs_conflict_check boolean := false;
  v_conflict_id text;
BEGIN
  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(NEW.utr_number, '')), '\s+', '', 'g')), '');
  NEW.normalized_utr := v_norm_utr;

  IF TG_OP = 'INSERT' THEN
    IF v_new_status IN ('approved', 'confirmed') THEN
      v_new_status := 'confirmed';
      NEW.status := 'confirmed';
    ELSIF v_new_status = 'pending' THEN
      NEW.status := 'pending';
    END IF;

    NEW.post_repair_enforced := true;
    IF v_new_status = 'pending' AND NEW.expires_at IS NULL THEN
      NEW.expires_at := now() + interval '15 minutes';
    END IF;
    IF v_new_status IN ('pending', 'confirmed') THEN
      v_needs_conflict_check := true;
    END IF;
  ELSE
    IF coalesce(OLD.post_repair_enforced, false) = true THEN
      NEW.post_repair_enforced := true;
    END IF;

    IF v_new_status IN ('approved', 'confirmed')
       AND (v_new_status IS DISTINCT FROM v_old_status OR coalesce(OLD.post_repair_enforced, false) = true) THEN
      v_new_status := 'confirmed';
      NEW.status := 'confirmed';
    ELSIF v_new_status = 'pending'
       AND (v_new_status IS DISTINCT FROM v_old_status OR coalesce(OLD.post_repair_enforced, false) = true) THEN
      NEW.status := 'pending';
    END IF;

    IF v_new_status IN ('pending', 'confirmed') AND (
         v_new_status IS DISTINCT FROM v_old_status
         OR NEW.seat_number IS DISTINCT FROM OLD.seat_number
         OR v_norm_utr IS DISTINCT FROM NULLIF(upper(regexp_replace(trim(coalesce(OLD.utr_number, '')), '\s+', '', 'g')), '')
         OR (
           v_new_status = 'pending'
           AND OLD.expires_at IS NOT NULL
           AND OLD.expires_at < now()
           AND (NEW.expires_at IS NULL OR NEW.expires_at >= now())
         )
       ) THEN
      v_needs_conflict_check := true;
    END IF;
  END IF;

  IF v_needs_conflict_check THEN
    IF NEW.seat_number IS NULL OR NEW.seat_number < 1 OR NEW.seat_number > 180 THEN
      RAISE EXCEPTION 'Invalid seat number %. Allowed range is 1 to 180.', NEW.seat_number;
    END IF;

    PERFORM pg_advisory_xact_lock(71001, NEW.seat_number);
    IF v_norm_utr IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
    END IF;

    SELECT b.id::text INTO v_conflict_id
    FROM public.fundora_bookings b
    WHERE b.id IS DISTINCT FROM NEW.id
      AND b.seat_number = NEW.seat_number
      AND (
        lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
        OR (lower(coalesce(b.status, '')) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()))
      )
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
      RAISE EXCEPTION 'Duplicate Booking Blocked: Seat #% is already occupied or pending (Booking #%).', NEW.seat_number, v_conflict_id;
    END IF;

    IF v_norm_utr IS NOT NULL THEN
      SELECT b.id::text INTO v_conflict_id
      FROM public.fundora_bookings b
      WHERE b.id IS DISTINCT FROM NEW.id
        AND coalesce(b.normalized_utr, NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')), '')) = v_norm_utr
        AND (
          lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
          OR (lower(coalesce(b.status, '')) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()))
        )
      LIMIT 1;

      IF v_conflict_id IS NOT NULL THEN
        RAISE EXCEPTION 'Duplicate UTR Blocked (%): Already used on active/confirmed booking #%.', v_norm_utr, v_conflict_id;
      END IF;
    END IF;

    IF v_new_status = 'confirmed' THEN
      NEW.post_repair_enforced := true;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_bookings' AND c.relkind IN ('r', 'p')
  ) THEN
    DROP TRIGGER IF EXISTS trg_fundora_bookings_before_write ON public.fundora_bookings;
    CREATE TRIGGER trg_fundora_bookings_before_write
      BEFORE INSERT OR UPDATE ON public.fundora_bookings
      FOR EACH ROW
      EXECUTE FUNCTION public.fn_fundora_bookings_before_write();

    CREATE INDEX IF NOT EXISTS idx_fundora_bookings_seat_status ON public.fundora_bookings(seat_number, status);
    CREATE INDEX IF NOT EXISTS idx_fundora_bookings_normalized_utr ON public.fundora_bookings(normalized_utr) WHERE normalized_utr IS NOT NULL;

    -- Safe non-destructive partial unique indexes (historical rows with post_repair_enforced = false remain preserved)
    CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_confirmed_seat
      ON public.fundora_bookings(seat_number)
      WHERE (status = 'confirmed' AND post_repair_enforced = true);

    CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_active_utr
      ON public.fundora_bookings(normalized_utr)
      WHERE (status IN ('pending', 'confirmed') AND post_repair_enforced = true AND normalized_utr IS NOT NULL);

    -- Close direct anon/client writes; public seat grid uses get_seat_availability() (zero PII)
    REVOKE ALL ON TABLE public.fundora_bookings FROM PUBLIC, anon;
    REVOKE INSERT, UPDATE, DELETE ON TABLE public.fundora_bookings FROM authenticated;

    CREATE POLICY "Admins manage all fundora_bookings"
      ON public.fundora_bookings
      FOR ALL
      TO authenticated
      USING (
        public.has_admin_permission('bookings')
        OR public.has_admin_permission('payments')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      )
      WITH CHECK (
        public.has_admin_permission('bookings')
        OR public.has_admin_permission('payments')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      );

    CREATE POLICY "Users read own fundora_bookings"
      ON public.fundora_bookings
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.fundora_users fu
          WHERE (
            (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
            OR (
              length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
              AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10)
                = right(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g'), 10)
            )
          )
          AND (
            fundora_bookings.customer_id IN (fu.id::text, 'FV-' || fu.id::text)
            OR (
              length(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g')) >= 10
              AND right(regexp_replace(trim(coalesce(fundora_bookings.user_mobile, '')), '\D', '', 'g'), 10)
                = right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10)
            )
          )
        )
      );
  END IF;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 5: WITHDRAWALS, WINNERS & SETTINGS BASE TABLES SCOPED RLS
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_withdrawals' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS admin_notes text;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS verified_by text;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS verified_at timestamptz;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS processed_at timestamptz;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS rejection_reason text;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS payout_reference text;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS utr_number text;
    ALTER TABLE public.fundora_withdrawals ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

    REVOKE ALL ON TABLE public.fundora_withdrawals FROM PUBLIC, anon;
    REVOKE INSERT, UPDATE, DELETE ON TABLE public.fundora_withdrawals FROM authenticated;

    CREATE POLICY "Admins manage fundora_withdrawals"
      ON public.fundora_withdrawals
      FOR ALL
      TO authenticated
      USING (
        public.has_admin_permission('withdrawals')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      )
      WITH CHECK (
        public.has_admin_permission('withdrawals')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      );

    CREATE POLICY "Users read own fundora_withdrawals"
      ON public.fundora_withdrawals
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.fundora_users fu
          WHERE (
            (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
            OR (
              length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
              AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10)
                = right(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g'), 10)
            )
          )
          AND (
            length(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g')) >= 10
            AND right(regexp_replace(trim(coalesce(fundora_withdrawals.user_mobile, '')), '\D', '', 'g'), 10)
              = right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10)
          )
        )
      );
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_winners' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS booking_id text;
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS winner_date date DEFAULT CURRENT_DATE;
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_status text NOT NULL DEFAULT 'queued';
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_error text;
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_at timestamptz;
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS is_published boolean NOT NULL DEFAULT true;

    REVOKE ALL ON TABLE public.fundora_winners FROM PUBLIC, anon;
    GRANT SELECT ON TABLE public.fundora_winners TO anon, authenticated;

    CREATE POLICY "Public view published winners"
      ON public.fundora_winners
      FOR SELECT
      TO anon, authenticated
      USING (
        coalesce(is_published, true) = true
        OR public.has_admin_permission('winners')
        OR public.is_super_admin()
      );

    CREATE POLICY "Admins manage winners"
      ON public.fundora_winners
      FOR ALL
      TO authenticated
      USING (public.has_admin_permission('winners') OR public.is_super_admin())
      WITH CHECK (public.has_admin_permission('winners') OR public.is_super_admin());
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_settings' AND c.relkind IN ('r', 'p')
  ) THEN
    REVOKE ALL ON TABLE public.fundora_settings FROM PUBLIC, anon;
    GRANT SELECT ON TABLE public.fundora_settings TO anon, authenticated;

    -- Mask sensitive keys from non-admins even if stored in fundora_settings
    CREATE POLICY "Public read non-secret fundora_settings"
      ON public.fundora_settings
      FOR SELECT
      TO anon, authenticated
      USING (
        public.has_admin_permission('settings')
        OR public.has_admin_permission('qr_upi')
        OR public.is_super_admin()
        OR lower(coalesce(to_jsonb(fundora_settings) ->> 'key', '')) !~ '(secret|password|token|private|service_role|smtp|fcm|api_key)'
      );

    CREATE POLICY "Admins manage fundora_settings"
      ON public.fundora_settings
      FOR ALL
      TO authenticated
      USING (public.has_admin_permission('settings') OR public.has_admin_permission('qr_upi') OR public.is_super_admin())
      WITH CHECK (public.has_admin_permission('settings') OR public.has_admin_permission('qr_upi') OR public.is_super_admin());
  END IF;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 6: HARDEN LEGACY VIEWS (`security_invoker = true` + revoke leaks)
-- Views verified in live DB: users, bookings, winners, deposits, withdrawals, settings
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_view text;
BEGIN
  FOREACH v_view IN ARRAY ARRAY['users', 'bookings', 'winners', 'deposits', 'withdrawals', 'settings']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_view AND c.relkind = 'v'
    ) THEN
      EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true);', v_view);
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM PUBLIC, anon, authenticated;', v_view);
      IF v_view IN ('users', 'bookings', 'deposits', 'withdrawals') THEN
        EXECUTE format('REVOKE SELECT ON public.%I FROM PUBLIC, anon;', v_view);
        EXECUTE format('GRANT SELECT ON public.%I TO authenticated;', v_view);
      END IF;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'
  ) THEN
    REVOKE SELECT (password_hash) ON public.users FROM PUBLIC, anon, authenticated;
  END IF;
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 7: MISSING OPERATIONAL TABLES, SETTINGS & REALTIME ATOMIC RPCs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  user_name text,
  user_phone text,
  type text NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'booking', 'bonus', 'refund')),
  amount numeric NOT NULL CHECK (amount > 0),
  utr_number text,
  upi_id text,
  bank_account text,
  ifsc_code text,
  account_holder text,
  payout_reference text,
  payment_method text DEFAULT 'UPI',
  screenshot_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'approved', 'completed', 'rejected')),
  admin_notes text,
  rejection_reason text,
  verified_by text,
  verified_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_approved_deposit_utr
  ON public.payment_requests(upper(regexp_replace(trim(utr_number), '\s+', '', 'g')))
  WHERE (type = 'deposit' AND status = 'approved' AND utr_number IS NOT NULL AND length(trim(utr_number)) > 0);
CREATE INDEX IF NOT EXISTS idx_payment_requests_type_status_created ON public.payment_requests(type, status, created_at DESC);

ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_requests FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.payment_requests FROM authenticated;

DROP POLICY IF EXISTS "Admin manage payment requests" ON public.payment_requests;
DROP POLICY IF EXISTS "Users read own payment requests" ON public.payment_requests;
DROP POLICY IF EXISTS "Users create own payment requests" ON public.payment_requests;

CREATE POLICY "Admin manage payment requests" ON public.payment_requests FOR ALL TO authenticated
  USING (
    (type = 'withdrawal' AND public.has_admin_permission('withdrawals'))
    OR (type IN ('deposit', 'booking', 'bonus', 'refund') AND public.has_admin_permission('payments'))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (type = 'withdrawal' AND public.has_admin_permission('withdrawals'))
    OR (type IN ('deposit', 'booking', 'bonus', 'refund') AND public.has_admin_permission('payments'))
    OR public.is_super_admin()
  );

CREATE POLICY "Users read own payment requests" ON public.payment_requests FOR SELECT TO authenticated
  USING (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND payment_requests.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  );

CREATE POLICY "Users create own payment requests" ON public.payment_requests FOR INSERT TO authenticated
  WITH CHECK (
    status = 'pending'
    AND type = 'deposit'
    AND amount > 0
    AND verified_by IS NULL
    AND verified_at IS NULL
    AND processed_at IS NULL
    AND (
      auth.uid()::text = user_id
      OR EXISTS (
        SELECT 1 FROM public.fundora_users fu
        WHERE fu.auth_user_id = auth.uid()
          AND payment_requests.user_id IN (fu.id::text, 'FV-' || fu.id::text)
      )
    )
  );

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  user_name text,
  user_phone text,
  type text NOT NULL CHECK (type IN ('credit', 'debit', 'deposit', 'withdrawal', 'booking', 'refund', 'bonus', 'referral')),
  amount numeric NOT NULL,
  balance_before numeric,
  balance_after numeric,
  description text NOT NULL DEFAULT '',
  reference_id text,
  admin_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user_created ON public.wallet_transactions(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_transactions_ref_type ON public.wallet_transactions(reference_id, type) WHERE reference_id IS NOT NULL;

ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wallet_transactions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.wallet_transactions FROM authenticated;

DROP POLICY IF EXISTS "Admin manage wallet transactions" ON public.wallet_transactions;
DROP POLICY IF EXISTS "Users read own wallet transactions" ON public.wallet_transactions;
CREATE POLICY "Admin manage wallet transactions" ON public.wallet_transactions FOR ALL TO authenticated
  USING (public.has_admin_permission('wallets') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('wallets') OR public.is_super_admin());
CREATE POLICY "Users read own wallet transactions" ON public.wallet_transactions FOR SELECT TO authenticated
  USING (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE (
        (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
        OR (
          length(regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g')) >= 10
          AND right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
            = right(regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g'), 10)
        )
      )
      AND wallet_transactions.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  );

-- Payment QR & Global App Settings (preserving Q164166564@ybl)
CREATE TABLE IF NOT EXISTS public.payment_settings (
  id integer PRIMARY KEY DEFAULT 1,
  upi_id text NOT NULL DEFAULT 'Q164166564@ybl',
  payee_name text NOT NULL DEFAULT 'FINVOYAGE',
  qr_image_url text NOT NULL DEFAULT '',
  payment_instructions text DEFAULT 'Scan QR or copy UPI ID, complete payment and enter exact 12-digit UTR/Reference number.',
  supported_methods text[] NOT NULL DEFAULT ARRAY['GPay', 'PhonePe', 'Paytm', 'BHIM UPI'],
  preset_amounts numeric[] NOT NULL DEFAULT ARRAY[500, 1000, 2000, 5000],
  min_deposit numeric NOT NULL DEFAULT 100,
  max_deposit numeric NOT NULL DEFAULT 50000,
  is_active boolean NOT NULL DEFAULT true,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.payment_settings (id, upi_id, payee_name, qr_image_url, is_active)
VALUES (1, 'Q164166564@ybl', 'FINVOYAGE', '', true)
ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.payment_settings ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, TRIGGER, REFERENCES, INSERT, UPDATE, DELETE ON TABLE public.payment_settings FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Public read active payment settings" ON public.payment_settings;
DROP POLICY IF EXISTS "Admin manage payment settings" ON public.payment_settings;
CREATE POLICY "Public read active payment settings" ON public.payment_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Admin manage payment settings" ON public.payment_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('qr_upi') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('qr_upi') OR public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY DEFAULT 1,
  seat_price numeric NOT NULL DEFAULT 500,
  total_seats integer NOT NULL DEFAULT 180 CHECK (total_seats BETWEEN 1 AND 180),
  event_status text NOT NULL DEFAULT 'open' CHECK (event_status IN ('open', 'closed', 'completed')),
  draw_date text DEFAULT '2026-11-28',
  min_deposit numeric NOT NULL DEFAULT 100,
  max_deposit numeric NOT NULL DEFAULT 50000,
  min_withdrawal numeric NOT NULL DEFAULT 500,
  referral_bonus numeric NOT NULL DEFAULT 100,
  support_whatsapp text NOT NULL DEFAULT '',
  support_phone text DEFAULT '',
  is_maintenance_mode boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.app_settings (id, seat_price, total_seats, draw_date)
VALUES (1, 500, 180, '2026-11-28')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, TRIGGER, REFERENCES, INSERT, UPDATE, DELETE ON TABLE public.app_settings FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Public read app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Super admin update settings" ON public.app_settings;
CREATE POLICY "Public read app settings" ON public.app_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Super admin update settings" ON public.app_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('settings') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('settings') OR public.is_super_admin());

-- Notifications, FCM Devices, Campaigns, Referrals, Support
CREATE TABLE IF NOT EXISTS public.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  reward_amount numeric NOT NULL DEFAULT 0,
  banner_image_url text,
  banner_url text,
  discount_percentage numeric DEFAULT 0,
  target_audience text NOT NULL DEFAULT 'all',
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  end_date date,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, TRIGGER, REFERENCES, INSERT, UPDATE, DELETE ON TABLE public.campaigns FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Users view active campaigns" ON public.campaigns;
DROP POLICY IF EXISTS "Admin manage campaigns" ON public.campaigns;
CREATE POLICY "Users view active campaigns" ON public.campaigns FOR SELECT TO anon, authenticated USING (is_active = true OR public.is_admin());
CREATE POLICY "Admin manage campaigns" ON public.campaigns FOR ALL TO authenticated
  USING (public.has_admin_permission('campaigns') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('campaigns') OR public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id text NOT NULL,
  referrer_name text,
  referrer_phone text,
  referred_user_id text NOT NULL,
  referred_user_name text,
  referred_user_phone text,
  reward_amount numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.referrals FROM PUBLIC, anon;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.referrals FROM authenticated;
DROP POLICY IF EXISTS "Users read own referrals" ON public.referrals;
DROP POLICY IF EXISTS "Admin manage referrals" ON public.referrals;
CREATE POLICY "Users read own referrals" ON public.referrals FOR SELECT TO authenticated
  USING (auth.uid()::text = referrer_id OR auth.uid()::text = referred_user_id OR public.is_admin());
CREATE POLICY "Admin manage referrals" ON public.referrals FOR ALL TO authenticated
  USING (public.has_admin_permission('referrals') OR public.has_admin_permission('users') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('referrals') OR public.has_admin_permission('users') OR public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  message text NOT NULL,
  notification_type text NOT NULL DEFAULT 'general',
  target_audience text NOT NULL DEFAULT 'all',
  target_user_ids text[],
  scheduled_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'queued',
  failed_count integer NOT NULL DEFAULT 0,
  failed_reason text,
  sent_by text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  delivery_count integer NOT NULL DEFAULT 0
);
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.notifications FROM authenticated;
DROP POLICY IF EXISTS "Admin manage notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users read notifications" ON public.notifications;
CREATE POLICY "Admin manage notifications" ON public.notifications FOR ALL TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_admin())
  WITH CHECK (public.has_admin_permission('notifications') OR public.is_admin());
CREATE POLICY "Users read notifications" ON public.notifications FOR SELECT TO authenticated
  USING (target_audience IN ('all', 'active_users', 'inactive_users', 'booked_users', 'winners') OR auth.uid()::text = ANY(coalesce(target_user_ids, ARRAY[]::text[])));

CREATE TABLE IF NOT EXISTS public.user_device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  fcm_token text NOT NULL UNIQUE,
  device_id text,
  platform text NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'web', 'ios')),
  app_version text,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_device_tokens FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Users manage own device tokens" ON public.user_device_tokens;
DROP POLICY IF EXISTS "Admin read device tokens" ON public.user_device_tokens;
CREATE POLICY "Users manage own device tokens" ON public.user_device_tokens FOR ALL TO authenticated
  USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
CREATE POLICY "Admin read device tokens" ON public.user_device_tokens FOR SELECT TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  device_token_id uuid REFERENCES public.user_device_tokens(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'opened')),
  fcm_message_id text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notification_deliveries FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Users read own notification deliveries" ON public.notification_deliveries;
DROP POLICY IF EXISTS "Admin manage notification deliveries" ON public.notification_deliveries;
CREATE POLICY "Users read own notification deliveries" ON public.notification_deliveries FOR SELECT TO authenticated
  USING (auth.uid()::text = user_id);
CREATE POLICY "Admin manage notification deliveries" ON public.notification_deliveries FOR ALL TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('notifications') OR public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  user_name text,
  user_phone text,
  subject text NOT NULL,
  message text NOT NULL,
  attachment_url text,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  admin_reply text,
  reply_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  assigned_admin text,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_tickets FROM PUBLIC, anon;
DROP POLICY IF EXISTS "Users own support tickets" ON public.support_tickets;
DROP POLICY IF EXISTS "Admin manage support tickets" ON public.support_tickets;
CREATE POLICY "Users own support tickets" ON public.support_tickets FOR ALL TO authenticated
  USING (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND support_tickets.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  )
  WITH CHECK (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND support_tickets.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  );
CREATE POLICY "Admin manage support tickets" ON public.support_tickets FOR ALL TO authenticated
  USING (public.has_admin_permission('support') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('support') OR public.is_super_admin());


-- ----------------------------------------------------------------------------
-- SECTION 8: ATOMIC DATABASE RPC FUNCTIONS (180 SEATS, WALLET, WITHDRAWALS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.expire_stale_pending_bookings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expired_count integer := 0;
BEGIN
  UPDATE public.fundora_bookings
  SET status = 'expired',
      admin_notes = coalesce(admin_notes, 'Pending hold expired automatically'),
      updated_at = now()
  WHERE lower(coalesce(status, '')) = 'pending'
    AND expires_at IS NOT NULL
    AND expires_at < now();
  GET DIAGNOSTICS v_expired_count = ROW_COUNT;
  RETURN v_expired_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_seat_availability()
RETURNS TABLE (
  seat_number integer,
  status text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH active_rows AS (
    SELECT
      b.seat_number::integer AS seat_no,
      CASE
        WHEN lower(b.status) IN ('confirmed', 'approved') THEN 'confirmed'
        WHEN lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()) THEN 'pending'
        ELSE 'available'
      END AS norm_status,
      b.expires_at,
      CASE
        WHEN lower(b.status) IN ('confirmed', 'approved') THEN 2
        WHEN lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()) THEN 1
        ELSE 0
      END AS priority
    FROM public.fundora_bookings b
    WHERE b.seat_number BETWEEN 1 AND 180
  ),
  ranked AS (
    SELECT DISTINCT ON (s.seat_no)
      s.seat_no AS seat_number,
      coalesce(a.norm_status, 'available') AS status,
      CASE WHEN a.norm_status = 'pending' THEN a.expires_at ELSE NULL END AS expires_at
    FROM generate_series(1, 180) AS s(seat_no)
    LEFT JOIN active_rows a ON a.seat_no = s.seat_no AND a.priority > 0
    ORDER BY s.seat_no, coalesce(a.priority, 0) DESC, a.expires_at DESC NULLS LAST
  )
  SELECT r.seat_number, r.status, r.expires_at FROM ranked r ORDER BY r.seat_number;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_booking_payment_atomic(
  p_seat_number integer,
  p_user_mobile text,
  p_user_name text,
  p_amount numeric,
  p_utr_number text,
  p_sender_upi_id text DEFAULT NULL,
  p_customer_id text DEFAULT NULL,
  p_proof_image_base64 text DEFAULT NULL,
  p_qr_payload text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm_utr text;
  v_new_id bigint;
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g');
  v_arg_phone text := regexp_replace(trim(coalesce(p_user_mobile, '')), '\D', '', 'g');
  v_is_trusted_caller boolean := (auth.role() = 'service_role' OR public.is_admin());
  v_user record;
  v_bound_mobile text;
  v_bound_name text;
  v_bound_customer_id text;
  v_expected_fv text;
  v_clean_arg_cid text;
BEGIN
  IF p_seat_number IS NULL OR p_seat_number < 1 OR p_seat_number > 180 THEN
    RAISE EXCEPTION 'Invalid seat number %. Allowed range is 1 to 180.', p_seat_number;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;
  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(p_utr_number, '')), '\s+', '', 'g')), '');
  IF v_norm_utr IS NULL OR length(v_norm_utr) < 6 OR length(v_norm_utr) > 36 THEN
    RAISE EXCEPTION 'A valid UTR / transaction reference (6-36 characters) is required.';
  END IF;

  IF NOT v_is_trusted_caller THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required to submit a booking payment.';
    END IF;
    SELECT id, mobile, full_name, is_active, coalesce(is_blocked, false) AS is_blocked, coalesce(is_deactivated, false) AS is_deactivated
    INTO v_user
    FROM public.fundora_users fu
    WHERE (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
       OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
           AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_jwt_phone, 10))
    ORDER BY (fu.auth_user_id = auth.uid()) DESC NULLS LAST, fu.id ASC
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Unmapped account: authenticated user is not linked to public.fundora_users.';
    END IF;
    IF coalesce(v_user.is_active, true) = false OR v_user.is_blocked OR v_user.is_deactivated THEN
      RAISE EXCEPTION 'Account disabled or suspended: cannot submit bookings.';
    END IF;
    v_expected_fv := 'FV-' || v_user.id::text;
    v_clean_arg_cid := nullif(trim(coalesce(p_customer_id, '')), '');
    IF v_clean_arg_cid IS NOT NULL AND v_clean_arg_cid <> v_expected_fv AND v_clean_arg_cid <> v_user.id::text THEN
      RAISE EXCEPTION 'Identity mismatch: customer_id (%) does not match authenticated account.', v_clean_arg_cid;
    END IF;
    IF length(v_arg_phone) >= 6 AND right(regexp_replace(trim(coalesce(v_user.mobile, '')), '\D', '', 'g'), 10) <> right(v_arg_phone, 10) THEN
      RAISE EXCEPTION 'Identity mismatch: user_mobile does not match authenticated account.';
    END IF;
    v_bound_mobile := nullif(trim(coalesce(v_user.mobile, '')), '');
    IF v_bound_mobile IS NULL THEN
      RAISE EXCEPTION 'Account missing registered mobile number in public.fundora_users.';
    END IF;
    v_bound_customer_id := v_expected_fv;
    v_bound_name := coalesce(nullif(trim(v_user.full_name), ''), nullif(trim(p_user_name), ''), 'Customer');
  ELSE
    IF length(trim(coalesce(p_user_mobile, ''))) < 6 THEN
      RAISE EXCEPTION 'Valid user mobile number is required.';
    END IF;
    v_bound_mobile := trim(p_user_mobile);
    v_bound_name := coalesce(nullif(trim(p_user_name), ''), 'Customer');
    v_bound_customer_id := nullif(trim(coalesce(p_customer_id, '')), '');
    IF v_bound_customer_id IS NULL AND length(v_arg_phone) >= 10 THEN
      SELECT 'FV-' || fu.id::text INTO v_bound_customer_id
      FROM public.fundora_users fu
      WHERE right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_arg_phone, 10)
      LIMIT 1;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(71001, p_seat_number);
  PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
  PERFORM public.expire_stale_pending_bookings();

  IF EXISTS (
    SELECT 1 FROM public.fundora_bookings b
    WHERE b.seat_number = p_seat_number
      AND (lower(b.status) IN ('confirmed', 'approved') OR (lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now())))
  ) THEN
    RAISE EXCEPTION 'Seat #% is already reserved or pending verification.', p_seat_number;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fundora_bookings b
    WHERE coalesce(b.normalized_utr, NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')), '')) = v_norm_utr
      AND (lower(b.status) IN ('confirmed', 'approved') OR (lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now())))
  ) THEN
    RAISE EXCEPTION 'UTR % has already been submitted for an active or confirmed booking.', v_norm_utr;
  END IF;

  INSERT INTO public.fundora_bookings (
    seat_number, user_mobile, user_name, amount, utr_number, normalized_utr, qr_payload, status,
    sender_upi_id, customer_id, proof_image_base64, png_uploaded_at, payment_submitted_at, expires_at, post_repair_enforced
  )
  VALUES (
    p_seat_number, v_bound_mobile, v_bound_name, round(p_amount)::integer, v_norm_utr, v_norm_utr, p_qr_payload, 'pending',
    nullif(trim(coalesce(p_sender_upi_id, '')), ''), v_bound_customer_id, p_proof_image_base64,
    CASE WHEN p_proof_image_base64 IS NOT NULL THEN to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE NULL END,
    to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now() + interval '15 minutes', true
  )
  RETURNING id INTO v_new_id;
  RETURN v_new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_own_pending_booking_atomic(p_booking_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g');
  v_user record;
  v_row public.fundora_bookings%ROWTYPE;
  v_user_digits text;
  v_booking_digits text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to cancel booking.';
  END IF;

  SELECT id, mobile, is_active, coalesce(is_blocked, false) AS is_blocked, coalesce(is_deactivated, false) AS is_deactivated
  INTO v_user
  FROM public.fundora_users fu
  WHERE (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = v_uid)
     OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
         AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_jwt_phone, 10))
  ORDER BY (fu.auth_user_id = v_uid) DESC NULLS LAST, fu.id ASC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authenticated user is not linked to public.fundora_users.';
  END IF;
  IF coalesce(v_user.is_active, true) = false OR v_user.is_blocked OR v_user.is_deactivated THEN
    RAISE EXCEPTION 'Account suspended or deactivated.';
  END IF;

  SELECT * INTO v_row FROM public.fundora_bookings WHERE id::text = trim(coalesce(p_booking_id, '')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking #% not found.', p_booking_id;
  END IF;

  v_user_digits := right(regexp_replace(trim(coalesce(v_user.mobile, '')), '\D', '', 'g'), 10);
  v_booking_digits := right(regexp_replace(trim(coalesce(v_row.user_mobile, '')), '\D', '', 'g'), 10);
  IF NOT (coalesce(v_row.customer_id, '') IN (v_user.id::text, 'FV-' || v_user.id::text) OR (length(v_user_digits) = 10 AND v_booking_digits = v_user_digits)) THEN
    RAISE EXCEPTION 'Forbidden: booking #% belongs to another user.', p_booking_id;
  END IF;
  IF lower(coalesce(v_row.status, '')) <> 'pending' THEN
    RAISE EXCEPTION 'Only pending bookings can be cancelled by user (current status: %).', v_row.status;
  END IF;

  UPDATE public.fundora_bookings
  SET status = 'cancelled', post_repair_enforced = false, expires_at = NULL,
      admin_notes = coalesce(nullif(trim(admin_notes), ''), 'Cancelled by user'), updated_at = now()
  WHERE id = v_row.id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_booking_payment_atomic(
  p_booking_id text,
  p_action text,
  p_admin_email text,
  p_note text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.fundora_bookings%ROWTYPE;
  v_norm_utr text;
  v_action text := lower(trim(coalesce(p_action, '')));
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), nullif(trim(coalesce(p_admin_email, '')), ''), 'admin');
BEGIN
  IF v_action NOT IN ('approve', 'reject', 'release') THEN
    RAISE EXCEPTION 'Invalid booking verification action "%". Allowed: approve, reject, release.', p_action;
  END IF;

  IF v_action = 'release' THEN
    IF NOT (public.has_admin_permission('bookings') OR public.is_super_admin()) THEN
      RAISE EXCEPTION 'Permission denied: releasing a seat requires bookings permission or Super Admin.';
    END IF;
  ELSE
    IF NOT (public.has_admin_permission('bookings') OR public.has_admin_permission('payments') OR public.is_super_admin()) THEN
      RAISE EXCEPTION 'Permission denied for booking verification.';
    END IF;
  END IF;

  SELECT * INTO v_row FROM public.fundora_bookings WHERE id::text = trim(coalesce(p_booking_id, '')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking #% not found.', p_booking_id;
  END IF;
  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(v_row.utr_number, '')), '\s+', '', 'g')), '');

  IF v_action = 'release' THEN
    IF lower(coalesce(v_row.status, '')) NOT IN ('confirmed', 'approved', 'pending') THEN
      RAISE EXCEPTION 'Booking #% is "%" and cannot be released.', p_booking_id, v_row.status;
    END IF;
    UPDATE public.fundora_bookings
    SET status = 'cancelled', post_repair_enforced = false, normalized_utr = v_norm_utr,
        verified_by = v_caller_email, verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), 'Seat released by Admin'),
        expires_at = NULL, updated_at = now()
    WHERE id = v_row.id;
    RETURN;
  END IF;

  IF lower(coalesce(v_row.status, '')) <> 'pending' THEN
    RAISE EXCEPTION 'Booking #% is "%" and cannot be %d.', p_booking_id, v_row.status, v_action;
  END IF;

  IF v_action = 'approve' THEN
    IF v_row.seat_number IS NULL OR v_row.seat_number < 1 OR v_row.seat_number > 180 THEN
      RAISE EXCEPTION 'Booking #% has invalid seat number % (must be 1..180).', p_booking_id, v_row.seat_number;
    END IF;
    PERFORM pg_advisory_xact_lock(71001, v_row.seat_number);
    IF v_norm_utr IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.fundora_bookings b
      WHERE b.id <> v_row.id AND b.seat_number = v_row.seat_number
        AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
    ) THEN
      RAISE EXCEPTION 'Duplicate Seat Blocked: Seat #% is already confirmed on another booking.', v_row.seat_number;
    END IF;
    IF v_norm_utr IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.fundora_bookings b
      WHERE b.id <> v_row.id
        AND coalesce(b.normalized_utr, NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')), '')) = v_norm_utr
        AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
    ) THEN
      RAISE EXCEPTION 'Duplicate UTR Blocked (%): UTR already belongs to a confirmed booking.', v_norm_utr;
    END IF;
    UPDATE public.fundora_bookings
    SET status = 'confirmed', post_repair_enforced = true, normalized_utr = v_norm_utr,
        verified_by = v_caller_email, verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), admin_notes, 'Payment & Seat Confirmed by Admin'),
        expires_at = NULL, updated_at = now()
    WHERE id = v_row.id;
  ELSE
    UPDATE public.fundora_bookings
    SET status = 'rejected', post_repair_enforced = false, normalized_utr = v_norm_utr,
        verified_by = v_caller_email, verified_at = now(),
        rejection_reason = coalesce(nullif(trim(p_note), ''), 'Payment rejected by Admin'),
        admin_notes = coalesce(nullif(trim(p_note), ''), 'Payment rejected by Admin'),
        expires_at = NULL, updated_at = now()
    WHERE id = v_row.id;
  END IF;
END;
$$;

-- Hardened process_fundora_withdrawal_atomic (safe NO_DATA_FOUND / TOO_MANY_ROWS duplicate-mobile handling)
CREATE OR REPLACE FUNCTION public.process_fundora_withdrawal_atomic(
  p_withdrawal_id text,
  p_next_status text,
  p_admin_email text,
  p_payout_utr text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx public.fundora_withdrawals%ROWTYPE;
  v_raw_mobile text;
  v_norm_mobile text;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_user_row record;
  v_note text;
  v_amount numeric;
  v_refund_ref text;
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), nullif(trim(coalesce(p_admin_email, '')), ''), 'admin');
BEGIN
  IF NOT (public.has_admin_permission('withdrawals') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied for withdrawal processing.';
  END IF;
  IF p_next_status NOT IN ('processing', 'completed', 'rejected') THEN
    RAISE EXCEPTION 'Invalid withdrawal target status: %', p_next_status;
  END IF;
  IF p_next_status = 'completed' AND length(trim(coalesce(p_payout_utr, ''))) = 0 THEN
    RAISE EXCEPTION 'Payout UTR / bank reference is required to mark withdrawal completed.';
  END IF;

  SELECT * INTO v_tx FROM public.fundora_withdrawals WHERE id::text = trim(coalesce(p_withdrawal_id, '')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal record (%) not found.', p_withdrawal_id;
  END IF;
  IF lower(coalesce(v_tx.status, 'pending')) NOT IN ('pending', 'processing') THEN
    RAISE EXCEPTION 'Withdrawal % is already settled (%).', p_withdrawal_id, v_tx.status;
  END IF;

  v_amount := coalesce(v_tx.amount, 0)::numeric;
  v_refund_ref := 'withdrawal:' || v_tx.id::text;
  v_note := coalesce(nullif(trim(p_reason), ''), CASE WHEN p_next_status = 'completed' THEN 'Payout Confirmed. Ref: ' || trim(p_payout_utr) WHEN p_next_status = 'rejected' THEN 'Withdrawal rejected & refunded' ELSE 'Marked Processing by Admin' END);

  IF p_next_status = 'rejected' AND v_amount > 0 THEN
    v_raw_mobile := trim(coalesce(v_tx.user_mobile, ''));
    v_norm_mobile := regexp_replace(v_raw_mobile, '\D', '', 'g');
    IF v_raw_mobile = '' THEN
      RAISE EXCEPTION 'Withdrawal % missing user_mobile for refund lookup.', p_withdrawal_id;
    END IF;

    BEGIN
      SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
      INTO STRICT v_user_row
      FROM public.fundora_users
      WHERE trim(coalesce(mobile, '')) = v_raw_mobile
         OR (length(v_norm_mobile) >= 10 AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_norm_mobile, 10))
      FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE EXCEPTION 'Target user with mobile (%) not found for withdrawal % refund.', v_raw_mobile, p_withdrawal_id;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Multiple fundora_users rows share mobile (%). Resolve duplicate account before refunding withdrawal %.', v_raw_mobile, p_withdrawal_id;
    END;

    IF EXISTS (
      SELECT 1 FROM public.wallet_transactions
      WHERE type = 'refund'
        AND (
          reference_id = v_refund_ref
          OR (
            reference_id = v_tx.id::text
            AND user_id IN (v_user_row.id::text, 'FV-' || v_user_row.id::text)
            AND coalesce(description, '') ILIKE '%withdrawal%'
          )
        )
    ) THEN
      RAISE EXCEPTION 'Refund already recorded for withdrawal %. Duplicate refund blocked.', p_withdrawal_id;
    END IF;

    v_cur_bal := coalesce(v_user_row.wallet_balance, 0);
    v_new_bal := v_cur_bal + v_amount;
    PERFORM set_config('finvoyage.trusted_rpc', '1', true);
    UPDATE public.fundora_users SET wallet_balance = v_new_bal, updated_at = now() WHERE id = v_user_row.id;
    INSERT INTO public.wallet_transactions(user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email)
    VALUES (v_user_row.id::text, coalesce(nullif(trim(v_user_row.full_name), ''), v_tx.user_name), v_user_row.mobile, 'refund', v_amount, v_cur_bal, v_new_bal, v_note, v_refund_ref, v_caller_email);
  END IF;

  UPDATE public.fundora_withdrawals
  SET status = p_next_status, admin_notes = v_note,
      payout_reference = coalesce(nullif(trim(p_payout_utr), ''), payout_reference),
      utr_number = coalesce(nullif(trim(p_payout_utr), ''), utr_number),
      rejection_reason = CASE WHEN p_next_status = 'rejected' THEN v_note ELSE rejection_reason END,
      verified_by = v_caller_email, verified_at = coalesce(verified_at, now()),
      processed_at = CASE WHEN p_next_status IN ('completed', 'rejected') THEN now() ELSE processed_at END,
      updated_at = now()
  WHERE id = v_tx.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_withdrawal_request_atomic(
  p_amount numeric,
  p_payment_method text DEFAULT 'UPI',
  p_upi_id text DEFAULT NULL,
  p_bank_account text DEFAULT NULL,
  p_ifsc_code text DEFAULT NULL,
  p_account_holder text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g');
  v_user record;
  v_min_wd numeric := 500;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_clean_upi text := nullif(trim(coalesce(p_upi_id, '')), '');
  v_clean_acct text := nullif(trim(coalesce(p_bank_account, '')), '');
  v_clean_ifsc text := nullif(upper(trim(coalesce(p_ifsc_code, ''))), '');
  v_clean_holder text := nullif(trim(coalesce(p_account_holder, '')), '');
  v_tx_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required to submit withdrawal.'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Withdrawal amount must be greater than zero.'; END IF;
  IF to_regclass('public.app_settings') IS NOT NULL THEN
    SELECT coalesce(min_withdrawal, 500) INTO v_min_wd FROM public.app_settings LIMIT 1;
  END IF;
  IF p_amount < v_min_wd THEN RAISE EXCEPTION 'Minimum withdrawal amount is ₹%.', v_min_wd; END IF;
  IF v_clean_upi IS NULL AND (v_clean_acct IS NULL OR v_clean_ifsc IS NULL) THEN
    RAISE EXCEPTION 'Provide either a valid UPI ID or bank account number with IFSC code.';
  END IF;

  SELECT id, mobile, full_name, coalesce(wallet_balance, 0) AS wallet_balance,
         is_active, coalesce(is_blocked, false) AS is_blocked, coalesce(is_deactivated, false) AS is_deactivated
  INTO v_user
  FROM public.fundora_users fu
  WHERE (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = v_uid)
     OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
         AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_jwt_phone, 10))
  ORDER BY (fu.auth_user_id = v_uid) DESC NULLS LAST, fu.id ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Authenticated user is not linked to public.fundora_users.'; END IF;
  IF coalesce(v_user.is_active, true) = false OR v_user.is_blocked OR v_user.is_deactivated THEN
    RAISE EXCEPTION 'Account is disabled or suspended: withdrawals blocked.';
  END IF;

  v_cur_bal := coalesce(v_user.wallet_balance, 0);
  IF v_cur_bal < p_amount THEN
    RAISE EXCEPTION 'Insufficient wallet balance (available: ₹%, requested: ₹%).', v_cur_bal, p_amount;
  END IF;

  v_new_bal := v_cur_bal - p_amount;
  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.fundora_users SET wallet_balance = v_new_bal, updated_at = now() WHERE id = v_user.id;

  INSERT INTO public.payment_requests (
    user_id, user_name, user_phone, type, amount, upi_id, bank_account, ifsc_code, account_holder, payment_method, status
  )
  VALUES (
    'FV-' || v_user.id::text, v_user.full_name, v_user.mobile, 'withdrawal', p_amount,
    v_clean_upi, v_clean_acct, v_clean_ifsc, coalesce(v_clean_holder, v_user.full_name),
    coalesce(nullif(trim(p_payment_method), ''), CASE WHEN v_clean_acct IS NOT NULL THEN 'Bank Transfer' ELSE 'UPI' END),
    'pending'
  )
  RETURNING id INTO v_tx_id;

  INSERT INTO public.wallet_transactions (
    user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id
  )
  VALUES (
    'FV-' || v_user.id::text, v_user.full_name, v_user.mobile, 'withdrawal', -p_amount,
    v_cur_bal, v_new_bal, 'Withdrawal Request Submitted', 'withdrawal_req:' || v_tx_id::text
  );

  RETURN v_tx_id;
END;
$$;

-- Hardened Monthly Winner Publishing RPC (strict YYYY-MM-DD + RBAC)
CREATE OR REPLACE FUNCTION public.publish_monthly_winner(
  p_month text,
  p_prize_name text,
  p_prize_amount numeric,
  p_winner_name text,
  p_winner_phone text,
  p_seat_number integer DEFAULT NULL,
  p_booking_id text DEFAULT NULL,
  p_winner_date text DEFAULT NULL,
  p_is_published boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draw_date date := CURRENT_DATE;
  v_clean_date text := nullif(trim(coalesce(p_winner_date, '')), '');
  v_new_id text;
BEGIN
  IF NOT (public.has_admin_permission('winners') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied: Winners permission required.';
  END IF;
  IF length(trim(coalesce(p_month, ''))) = 0 OR length(trim(coalesce(p_winner_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Month and Winner Name are required.';
  END IF;
  IF v_clean_date IS NOT NULL THEN
    IF left(v_clean_date, 10) !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'Invalid winner_date "%". Expected YYYY-MM-DD.', p_winner_date;
    END IF;
    v_draw_date := left(v_clean_date, 10)::date;
  END IF;
  IF p_seat_number IS NOT NULL AND (p_seat_number < 1 OR p_seat_number > 180) THEN
    RAISE EXCEPTION 'Invalid seat number %. Allowed range is 1 to 180.', p_seat_number;
  END IF;

  INSERT INTO public.fundora_winners (
    month_label, prize_title, prize_value, winner_name, winner_mobile,
    seat_number, booking_id, winner_date, is_published
  )
  VALUES (
    trim(p_month), trim(p_prize_name), coalesce(p_prize_amount, 0)::text, trim(p_winner_name), trim(p_winner_phone),
    p_seat_number, nullif(trim(coalesce(p_booking_id, '')), ''), v_draw_date, coalesce(p_is_published, true)
  )
  RETURNING id::text INTO v_new_id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_seat_availability() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_own_pending_booking_atomic(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.publish_monthly_winner(text, text, numeric, text, text, integer, text, text, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_seat_availability() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_own_pending_booking_atomic(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_monthly_winner(text, text, numeric, text, text, integer, text, text, boolean) TO authenticated;


-- ----------------------------------------------------------------------------
-- SECTION 9: APK RELEASES (`com.aistudio.finvoyage.bktix`) & STORAGE BUCKETS
-- Missing live buckets provisioned: finvoyage-apk-releases, support-attachments
-- Existing buckets hardened: payment-proofs (private folder-owner), qr-codes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_name text NOT NULL CHECK (length(trim(version_name)) > 0),
  version_code integer NOT NULL UNIQUE CHECK (version_code > 0),
  release_title text NOT NULL DEFAULT '',
  release_notes text NOT NULL DEFAULT '',
  apk_file_name text NOT NULL CHECK (apk_file_name ILIKE '%.apk'),
  apk_file_path text NOT NULL UNIQUE,
  apk_download_url text NOT NULL,
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 314572800),
  sha256_checksum text NOT NULL CHECK (sha256_checksum ~ '^[a-fA-F0-9]{64}$'),
  min_android_version text NOT NULL DEFAULT 'Android 8.0 (API 26)',
  architecture text NOT NULL DEFAULT 'Universal (arm64-v8a, armeabi-v7a)',
  package_name text NOT NULL DEFAULT 'com.aistudio.finvoyage.bktix' CHECK (package_name = 'com.aistudio.finvoyage.bktix'),
  is_published boolean NOT NULL DEFAULT false,
  is_latest boolean NOT NULL DEFAULT false,
  is_mandatory boolean NOT NULL DEFAULT false,
  download_count bigint NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT chk_latest_must_be_published CHECK (NOT (is_latest = true AND is_published = false))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_app_releases_single_latest ON public.app_releases(is_latest) WHERE (is_latest = true);
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, TRIGGER, REFERENCES, INSERT, UPDATE, DELETE ON TABLE public.app_releases FROM PUBLIC, anon;

DROP POLICY IF EXISTS "Public view published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Public read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Authenticated read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin insert releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin update releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin delete releases" ON public.app_releases;

CREATE POLICY "Authenticated read published releases" ON public.app_releases FOR SELECT TO authenticated
  USING (is_published = true OR public.is_super_admin());
CREATE POLICY "Public read published releases" ON public.app_releases FOR SELECT TO anon
  USING (is_published = true);
CREATE POLICY "Super admin insert releases" ON public.app_releases FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());
CREATE POLICY "Super admin update releases" ON public.app_releases FOR UPDATE TO authenticated
  USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY "Super admin delete releases" ON public.app_releases FOR DELETE TO authenticated
  USING (public.is_super_admin() AND is_published = false AND is_latest = false);

CREATE OR REPLACE VIEW public.latest_apk_release
WITH (security_invoker = true) AS
SELECT
  id, version_name, version_code,
  COALESCE(NULLIF(trim(release_title), ''), 'FINVOYAGE v' || version_name) AS release_title,
  release_notes, apk_download_url, file_size_bytes, min_android_version,
  is_mandatory AS force_update, created_at AS release_date, sha256_checksum, package_name
FROM public.app_releases
WHERE is_published = true AND package_name = 'com.aistudio.finvoyage.bktix'
ORDER BY is_latest DESC, version_code DESC
LIMIT 1;
GRANT SELECT ON public.latest_apk_release TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.release_download_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id uuid NOT NULL REFERENCES public.app_releases(id) ON DELETE CASCADE,
  client_hint text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.release_download_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read release download events" ON public.release_download_events;
CREATE POLICY "Admins read release download events" ON public.release_download_events FOR SELECT TO authenticated
  USING (public.is_super_admin() OR public.has_admin_permission('reports'));

CREATE OR REPLACE FUNCTION public.get_latest_apk_release()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT jsonb_build_object(
      'id', r.id, 'version_name', r.version_name, 'version_code', r.version_code,
      'release_title', COALESCE(NULLIF(trim(r.release_title), ''), 'FINVOYAGE v' || r.version_name),
      'release_notes', r.release_notes, 'apk_download_url', r.apk_download_url,
      'file_size_bytes', r.file_size_bytes, 'min_android_version', r.min_android_version,
      'force_update', r.is_mandatory, 'release_date', r.created_at,
      'sha256_checksum', r.sha256_checksum, 'package_name', r.package_name
    )
    FROM public.app_releases r
    WHERE r.is_published = true AND r.package_name = 'com.aistudio.finvoyage.bktix'
    ORDER BY r.is_latest DESC, r.version_code DESC
    LIMIT 1
  ), '{}'::jsonb);
$$;

CREATE OR REPLACE FUNCTION public.increment_release_downloads(release_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_releases WHERE id = release_id AND is_published = true) THEN
    RAISE EXCEPTION 'Release not found or not published.';
  END IF;
  UPDATE public.app_releases SET download_count = download_count + 1 WHERE id = release_id AND is_published = true;
  INSERT INTO public.release_download_events (release_id) VALUES (release_id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_latest_apk_release() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_release_downloads(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_apk_release() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_release_downloads(uuid) TO anon, authenticated;

-- Provision & harden Storage buckets
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('finvoyage-apk-releases', 'finvoyage-apk-releases', true, 314572800,
  ARRAY['application/vnd.android.package-archive', 'application/octet-stream', 'application/x-zip-compressed'])
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = 314572800,
  allowed_mime_types = ARRAY['application/vnd.android.package-archive', 'application/octet-stream', 'application/x-zip-compressed'];

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('qr-codes', 'qr-codes', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('payment-proofs', 'payment-proofs', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('support-attachments', 'support-attachments', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public APK Download Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Upload Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Update Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Delete Access" ON storage.objects;
  DROP POLICY IF EXISTS "Public view QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin upload QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin update QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin delete QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Users upload own payment proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Admins & owners view payment proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Users upload own support attachments" ON storage.objects;
  DROP POLICY IF EXISTS "Admins & owners view support attachments" ON storage.objects;

  CREATE POLICY "Public APK Download Access" ON storage.objects FOR SELECT
    USING (
      bucket_id = 'finvoyage-apk-releases'
      AND (
        public.is_super_admin()
        OR EXISTS (SELECT 1 FROM public.app_releases r WHERE r.apk_file_path = storage.objects.name AND r.is_published = true)
      )
    );
  CREATE POLICY "Super admin APK Upload Access" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());
  CREATE POLICY "Super admin APK Update Access" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());
  CREATE POLICY "Super admin APK Delete Access" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

  CREATE POLICY "Public view QR codes" ON storage.objects FOR SELECT USING (bucket_id = 'qr-codes');
  CREATE POLICY "Admin upload QR codes" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments') OR public.is_super_admin()));
  CREATE POLICY "Admin update QR codes" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments') OR public.is_super_admin()));
  CREATE POLICY "Admin delete QR codes" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments') OR public.is_super_admin()));

  CREATE POLICY "Users upload own payment proofs" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'payment-proofs' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY "Admins & owners view payment proofs" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'payment-proofs' AND (public.has_admin_permission('payments') OR public.has_admin_permission('bookings') OR public.is_super_admin() OR auth.uid()::text = (storage.foldername(name))[1]));

  CREATE POLICY "Users upload own support attachments" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'support-attachments' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY "Admins & owners view support attachments" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'support-attachments' AND (public.has_admin_permission('support') OR public.is_super_admin() OR auth.uid()::text = (storage.foldername(name))[1]));
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped storage.objects policies (42501). Configure in Supabase Dashboard -> Storage -> Policies.';
END
$$;


-- ----------------------------------------------------------------------------
-- SECTION 10: REALTIME PUBLICATION ON BASE TABLES + SCHEMA CACHE RELOAD
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'fundora_bookings', 'fundora_users', 'fundora_winners', 'fundora_withdrawals',
    'payment_requests', 'wallet_transactions', 'app_releases', 'payment_settings',
    'app_settings', 'notifications', 'support_tickets', 'campaigns', 'referrals', 'admin_users'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_tbl AND c.relkind = 'r'
    ) THEN
      BEGIN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', v_tbl);
      EXCEPTION
        WHEN duplicate_object THEN NULL;
        WHEN undefined_object THEN NULL;
      END;
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

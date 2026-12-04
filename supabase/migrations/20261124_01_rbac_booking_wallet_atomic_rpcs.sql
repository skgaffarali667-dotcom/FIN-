-- ============================================================================
-- FINVOYAGE MIGRATION 01 — STRICT RBAC, ATOMIC BOOKINGS, WALLET LEDGER & WINNERS
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. REVIEW ONLY.
-- MIGRATION ORDER  :
--   1. Run 20261124_01_rbac_booking_wallet_atomic_rpcs.sql (RBAC, tables, atomic RPCs)
--   2. Run 20261124_02_mandatory_referral_system.sql (depends on 01's is_admin/is_super_admin)
--   3. Run 20261124_03_notifications_support_app_config.sql (depends on 01's RBAC & fundora_users.auth_user_id)
--   4. Run 20261127_05_upsert_user_fcm_token_rpc.sql (depends on 03's user_device_tokens & 01's fundora_users.auth_user_id)
--   5. Optional standalone baseline alternative: 20261124_finvoyage_booking_payment_repair.sql
--      (shares identical verify_booking_payment_atomic supporting approve/reject/release;
--       do NOT run 20261124_finvoyage_booking_payment_repair.sql unless aligning with 01)
--   6. Stage 2 ONLY after APK auth_user_id backfill: 20261124_04_strict_rls_and_historical_reconciliation_manual_only.sql
-- LIVE DATA SAFETY : ZERO DROP / ZERO TRUNCATE / PRESERVES ALL 51 EXISTING USERS,
--                    SEAT #1'S 9 CONFIRMED ROWS, 3 SHARED UTRs (IDs 1-3), AND
--                    ALL 22 PROOF-LESS HISTORICAL CONFIRMED BOOKINGS.
-- TARGET SCHEMA    : Exact base tables ONLY (public.admin_users, public.fundora_users,
--                    public.fundora_bookings, public.fundora_withdrawals,
--                    public.fundora_winners, public.payment_requests,
--                    public.wallet_transactions). NEVER alters SQL VIEWs.
-- ============================================================================

-- --------------------------------------------------------------------
-- 1. STRICT RBAC & AUDIT TRAIL
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_users (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  identifier text NOT NULL UNIQUE,
  user_id uuid,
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
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower ON public.admin_users(lower(identifier));
CREATE INDEX IF NOT EXISTS idx_admin_users_user_id ON public.admin_users(user_id) WHERE user_id IS NOT NULL;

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

ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS admin_name text;
ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS before_data jsonb;
ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS after_data jsonb;
ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS result text NOT NULL DEFAULT 'success';
ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS error_message text;
ALTER TABLE public.admin_activity_logs ADD COLUMN IF NOT EXISTS client_info text;

CREATE INDEX IF NOT EXISTS idx_admin_activity_logs_created ON public.admin_activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_activity_logs_module ON public.admin_activity_logs(module);

-- Verified Super Admin Check (requires AAL2 MFA + active admin_users row or non-disabled server app_metadata — NEVER user_metadata or hardcoded email bypass)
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
      WHERE lower(d.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND coalesce(d.is_active, true) = false
    )
    AND (
      coalesce((auth.jwt() -> 'app_metadata' ->> 'role'), '') = 'super_admin'
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          AND lower(a.role) = 'super_admin'
          AND coalesce(a.is_active, true) = true
      )
    )
  );
$$;

-- Active Admin Check (requires AAL2 MFA + Super Admin OR enabled Sub-Admin in public.admin_users)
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
        WHERE lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          AND coalesce(a.is_active, true) = true
      )
    )
  );
$$;

-- Strict Granular Permission Check (requires AAL2 MFA; no implicit cross-module permission escalation)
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
        WHERE lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
          AND coalesce(a.is_active, true) = true
          AND coalesce((a.permissions ->> perm_key)::boolean, false) = true
      )
    )
  );
$$;

REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_admin_permission(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated;

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin manage all admins" ON public.admin_users;

CREATE POLICY "Admins read own or all if super admin"
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (
    public.is_super_admin()
    OR lower(identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

CREATE POLICY "Super admin manage all admins"
  ON public.admin_users
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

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


-- --------------------------------------------------------------------
-- 2. USER PROFILE ADDITIVE COLUMNS, PRESENCE & SENSITIVE COLUMN GUARD
-- Preserves all 51 existing accounts in public.fundora_users
-- --------------------------------------------------------------------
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
    RAISE EXCEPTION 'Unauthorized modification of protected user wallet, earning, referral, or status columns.';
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
    CREATE INDEX IF NOT EXISTS idx_fundora_users_last_login_at ON public.fundora_users(last_login_at DESC);

    DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
    CREATE TRIGGER trg_guard_user_sensitive_columns
      BEFORE UPDATE ON public.fundora_users
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_user_sensitive_columns();
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.record_user_heartbeat(
  p_is_login boolean DEFAULT false,
  p_app_version text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\D', '', 'g');
  v_updated integer := 0;
BEGIN
  IF v_uid IS NULL AND length(v_phone) < 10 THEN
    RAISE EXCEPTION 'Authentication required for user heartbeat.';
  END IF;

  UPDATE public.fundora_users
  SET
    last_active_at = now(),
    last_login_at = CASE WHEN p_is_login THEN now() ELSE last_login_at END,
    updated_at = now()
  WHERE (v_uid IS NOT NULL AND auth_user_id = v_uid)
     OR (
       length(v_phone) >= 10
       AND regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g') <> ''
       AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_phone, 10)
     );

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.record_user_heartbeat(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_user_heartbeat(boolean, text) TO authenticated;


-- --------------------------------------------------------------------
-- 3. 180-SEAT POST-REPAIR BOOKING TRIGGER & ATOMIC RPCs
-- NOTE: payment_submitted_at on public.fundora_bookings is TEXT — preserved!
-- --------------------------------------------------------------------
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS verified_by text;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS admin_notes text;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS normalized_utr text;
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
ALTER TABLE public.fundora_bookings ADD COLUMN IF NOT EXISTS post_repair_enforced boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_fundora_bookings_seat_range'
      AND conrelid = 'public.fundora_bookings'::regclass
  ) THEN
    ALTER TABLE public.fundora_bookings
      ADD CONSTRAINT chk_fundora_bookings_seat_range
      CHECK (seat_number BETWEEN 1 AND 180) NOT VALID;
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
  v_old_norm_utr text;
  v_new_status text := lower(trim(coalesce(NEW.status, '')));
  v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN lower(trim(coalesce(OLD.status, ''))) ELSE '' END;
  v_needs_conflict_check boolean := false;
  v_conflict_id bigint;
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
    v_old_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(OLD.utr_number, '')), '\s+', '', 'g')), '');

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
         OR v_norm_utr IS DISTINCT FROM v_old_norm_utr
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

    SELECT b.id INTO v_conflict_id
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
      SELECT b.id INTO v_conflict_id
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

DROP TRIGGER IF EXISTS trg_fundora_bookings_before_write ON public.fundora_bookings;
CREATE TRIGGER trg_fundora_bookings_before_write
  BEFORE INSERT OR UPDATE ON public.fundora_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_fundora_bookings_before_write();

CREATE INDEX IF NOT EXISTS idx_fundora_bookings_seat_status ON public.fundora_bookings(seat_number, status);
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_normalized_utr ON public.fundora_bookings(normalized_utr) WHERE normalized_utr IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_confirmed_seat
  ON public.fundora_bookings(seat_number)
  WHERE (status = 'confirmed' AND post_repair_enforced = true);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_active_utr
  ON public.fundora_bookings(normalized_utr)
  WHERE (status IN ('pending', 'confirmed') AND post_repair_enforced = true AND normalized_utr IS NOT NULL);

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
  WHERE status = 'pending'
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
  SELECT r.seat_number, r.status, r.expires_at
  FROM ranked r
  ORDER BY r.seat_number;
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

-- Supports 'approve', 'reject' (from pending), and 'release' (from confirmed/pending -> cancelled)
-- Identical to 20261124_finvoyage_booking_payment_repair.sql:
--   • 'approve' / 'reject' require bookings OR payments OR super_admin
--   • 'release' requires bookings OR super_admin and cancels only the targeted row (preserving historical siblings)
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
    IF NOT (
      public.has_admin_permission('bookings')
      OR public.has_admin_permission('payments')
      OR public.is_super_admin()
    ) THEN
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
    SET status = 'cancelled',
        post_repair_enforced = false,
        normalized_utr = v_norm_utr,
        verified_by = v_caller_email,
        verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), 'Seat released by Admin'),
        expires_at = NULL,
        updated_at = now()
    WHERE id = v_row.id;
    RETURN;
  END IF;

  IF lower(coalesce(v_row.status, '')) <> 'pending' THEN
    RAISE EXCEPTION 'Booking #% is "%" and cannot be %d.', p_booking_id, v_row.status, v_action;
  END IF;

  IF v_action = 'approve' THEN
    IF v_row.seat_number IS NULL OR v_row.seat_number < 1 OR v_row.seat_number > 180 THEN
      RAISE EXCEPTION 'Booking #% has invalid seat number %.', p_booking_id, v_row.seat_number;
    END IF;

    PERFORM pg_advisory_xact_lock(71001, v_row.seat_number);
    IF v_norm_utr IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
    END IF;

    IF EXISTS (SELECT 1 FROM public.fundora_bookings b WHERE b.id <> v_row.id AND b.seat_number = v_row.seat_number AND lower(b.status) IN ('confirmed', 'approved')) THEN
      RAISE EXCEPTION 'Duplicate Booking Blocked: Seat #% already confirmed.', v_row.seat_number;
    END IF;

    IF v_norm_utr IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.fundora_bookings b
      WHERE b.id <> v_row.id AND lower(b.status) IN ('confirmed', 'approved')
        AND upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')) = v_norm_utr
    ) THEN
      RAISE EXCEPTION 'Duplicate UTR Blocked (%).', v_norm_utr;
    END IF;

    UPDATE public.fundora_bookings
    SET status = 'confirmed',
        post_repair_enforced = true,
        normalized_utr = v_norm_utr,
        verified_by = v_caller_email,
        verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), admin_notes, 'Verified via Central Admin'),
        expires_at = NULL,
        updated_at = now()
    WHERE id = v_row.id;
  ELSE
    UPDATE public.fundora_bookings
    SET status = 'rejected',
        post_repair_enforced = false,
        normalized_utr = v_norm_utr,
        verified_by = v_caller_email,
        verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), 'Rejected via Central Admin'),
        rejection_reason = coalesce(nullif(trim(p_note), ''), 'Rejected by Admin'),
        expires_at = NULL,
        updated_at = now()
    WHERE id = v_row.id;
  END IF;
END;
$$;


-- --------------------------------------------------------------------
-- 4. ATOMIC DEPOSITS, WITHDRAWALS & STRICT WALLET LEDGER
-- --------------------------------------------------------------------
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

CREATE INDEX IF NOT EXISTS idx_payment_requests_type_status_created
  ON public.payment_requests(type, status, created_at DESC);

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
  END IF;
END
$$;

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

ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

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
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND payment_requests.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  );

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
          nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
          AND regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g') = regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g')
        )
      )
      AND (wallet_transactions.user_id = fu.id::text OR wallet_transactions.user_id = ('FV-' || fu.id::text))
    )
  );

CREATE OR REPLACE FUNCTION public.approve_deposit_atomic(
  p_tx_id uuid,
  p_admin_email text,
  p_note text DEFAULT 'Verified via Central Admin'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx record;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_user_name text;
  v_user_mobile text;
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), p_admin_email, 'admin');
BEGIN
  IF NOT (public.has_admin_permission('payments') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied for deposit verification.';
  END IF;

  SELECT * INTO v_tx FROM public.payment_requests WHERE id = p_tx_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deposit record not found.';
  END IF;
  IF v_tx.type <> 'deposit' THEN
    RAISE EXCEPTION 'Transaction % is type %, expected deposit.', p_tx_id, v_tx.type;
  END IF;
  IF v_tx.status <> 'pending' THEN
    RAISE EXCEPTION 'Deposit is already processed (%). Double-credit blocked.', v_tx.status;
  END IF;

  IF v_tx.utr_number IS NOT NULL AND length(trim(v_tx.utr_number)) > 0 THEN
    IF EXISTS (
      SELECT 1 FROM public.payment_requests
      WHERE id <> p_tx_id
        AND type = 'deposit'
        AND status = 'approved'
        AND upper(regexp_replace(trim(utr_number), '\s+', '', 'g')) = upper(regexp_replace(trim(v_tx.utr_number), '\s+', '', 'g'))
    ) THEN
      RAISE EXCEPTION 'Duplicate UTR detected (%): already approved.', v_tx.utr_number;
    END IF;
  END IF;

  SELECT coalesce(wallet_balance, 0), full_name, mobile
  INTO v_cur_bal, v_user_name, v_user_mobile
  FROM public.fundora_users
  WHERE id::text = regexp_replace(v_tx.user_id, '^FV-', '', 'i')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account (%) not found in public.fundora_users.', v_tx.user_id;
  END IF;

  v_new_bal := v_cur_bal + v_tx.amount;

  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.payment_requests
  SET status = 'approved',
      admin_notes = coalesce(nullif(trim(p_note), ''), 'Verified via Central Admin'),
      verified_by = v_caller_email,
      verified_at = now(),
      processed_at = now(),
      updated_at = now()
  WHERE id = p_tx_id;

  UPDATE public.fundora_users
  SET wallet_balance = v_new_bal, updated_at = now()
  WHERE id::text = regexp_replace(v_tx.user_id, '^FV-', '', 'i');

  INSERT INTO public.wallet_transactions(
    user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
  )
  VALUES (
    v_tx.user_id,
    coalesce(v_tx.user_name, v_user_name),
    coalesce(v_tx.user_phone, v_user_mobile),
    'deposit',
    v_tx.amount,
    v_cur_bal,
    v_new_bal,
    coalesce(nullif(trim(p_note), ''), 'Deposit Approved'),
    'deposit:' || p_tx_id::text,
    v_caller_email
  );
END;
$$;

-- New Atomic Deposit Rejection RPC (fail-closed parity with approve_deposit_atomic)
CREATE OR REPLACE FUNCTION public.reject_deposit_atomic(
  p_tx_id uuid,
  p_admin_email text,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx record;
  v_clean_reason text := coalesce(nullif(trim(p_reason), ''), 'Rejected by Admin');
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), p_admin_email, 'admin');
BEGIN
  IF NOT (public.has_admin_permission('payments') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied for deposit rejection.';
  END IF;

  SELECT * INTO v_tx FROM public.payment_requests WHERE id = p_tx_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deposit record not found.';
  END IF;
  IF v_tx.type <> 'deposit' THEN
    RAISE EXCEPTION 'Transaction % is type %, expected deposit.', p_tx_id, v_tx.type;
  END IF;
  IF v_tx.status <> 'pending' THEN
    RAISE EXCEPTION 'Conflict prevented: Deposit is already "%".', v_tx.status;
  END IF;

  UPDATE public.payment_requests
  SET status = 'rejected',
      rejection_reason = v_clean_reason,
      admin_notes = v_clean_reason,
      verified_by = v_caller_email,
      verified_at = now(),
      processed_at = now(),
      updated_at = now()
  WHERE id = p_tx_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_withdrawal_atomic(
  p_tx_id uuid,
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
  v_tx record;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_user_name text;
  v_user_mobile text;
  v_note text;
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), p_admin_email, 'admin');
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

  SELECT * INTO v_tx FROM public.payment_requests WHERE id = p_tx_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal record not found.';
  END IF;
  IF v_tx.type <> 'withdrawal' THEN
    RAISE EXCEPTION 'Transaction % is type %, expected withdrawal.', p_tx_id, v_tx.type;
  END IF;
  IF v_tx.status NOT IN ('pending', 'processing') THEN
    RAISE EXCEPTION 'Withdrawal is already settled (%).', v_tx.status;
  END IF;

  v_note := coalesce(
    nullif(trim(p_reason), ''),
    CASE
      WHEN p_next_status = 'completed' THEN 'Payout Confirmed. Ref: ' || trim(p_payout_utr)
      WHEN p_next_status = 'rejected' THEN 'Withdrawal rejected & refunded'
      ELSE 'Marked Processing by Admin'
    END
  );

  IF p_next_status = 'rejected' THEN
    SELECT coalesce(wallet_balance, 0), full_name, mobile
    INTO v_cur_bal, v_user_name, v_user_mobile
    FROM public.fundora_users
    WHERE id::text = regexp_replace(v_tx.user_id, '^FV-', '', 'i')
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target user account (%) not found for withdrawal refund.', v_tx.user_id;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.wallet_transactions
      WHERE type = 'refund'
        AND reference_id = ('withdrawal:' || p_tx_id::text)
    ) THEN
      RAISE EXCEPTION 'Refund already recorded for withdrawal %. Duplicate refund blocked.', p_tx_id;
    END IF;

    v_new_bal := v_cur_bal + v_tx.amount;

    PERFORM set_config('finvoyage.trusted_rpc', '1', true);

    UPDATE public.fundora_users
    SET wallet_balance = v_new_bal, updated_at = now()
    WHERE id::text = regexp_replace(v_tx.user_id, '^FV-', '', 'i');

    INSERT INTO public.wallet_transactions(
      user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
    )
    VALUES (
      v_tx.user_id,
      coalesce(v_tx.user_name, v_user_name),
      coalesce(v_tx.user_phone, v_user_mobile),
      'refund',
      v_tx.amount,
      v_cur_bal,
      v_new_bal,
      v_note,
      'withdrawal:' || p_tx_id::text,
      v_caller_email
    );
  END IF;

  UPDATE public.payment_requests
  SET status = p_next_status,
      admin_notes = v_note,
      payout_reference = coalesce(nullif(trim(p_payout_utr), ''), payout_reference),
      utr_number = coalesce(nullif(trim(p_payout_utr), ''), utr_number),
      rejection_reason = CASE WHEN p_next_status = 'rejected' THEN v_note ELSE rejection_reason END,
      verified_by = v_caller_email,
      verified_at = coalesce(verified_at, now()),
      processed_at = CASE WHEN p_next_status IN ('completed', 'rejected') THEN now() ELSE processed_at END,
      updated_at = now()
  WHERE id = p_tx_id;
END;
$$;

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
  v_caller_email text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), p_admin_email, 'admin');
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
    SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
    INTO STRICT v_user_row
    FROM public.fundora_users
    WHERE trim(coalesce(mobile, '')) = v_raw_mobile
       OR (length(v_norm_mobile) >= 10 AND right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_norm_mobile, 10))
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.wallet_transactions
      WHERE type = 'refund' AND reference_id = v_refund_ref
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

-- Strict Wallet Adjustment RPC: ONLY `wallets` permission or Super Admin allowed
CREATE OR REPLACE FUNCTION public.adjust_fundora_wallet_atomic(
  p_user_identifier text,
  p_delta numeric,
  p_type text DEFAULT 'credit',
  p_description text DEFAULT 'Admin Wallet Adjustment',
  p_reference_id text DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_ident text := trim(coalesce(p_user_identifier, ''));
  v_clean_id text := regexp_replace(v_raw_ident, '^FV-', '', 'i');
  v_norm_digits text := regexp_replace(v_raw_ident, '\D', '', 'g');
  v_row record;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_ledger_type text;
  v_admin_email text := coalesce(auth.jwt() ->> 'email', 'admin');
  v_clean_ref text := nullif(trim(coalesce(p_reference_id, '')), '');
BEGIN
  IF NOT (public.has_admin_permission('wallets') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied: manual wallet adjustment requires Wallets permission.';
  END IF;

  IF p_delta IS NULL OR p_delta = 0 THEN
    RAISE EXCEPTION 'Wallet adjustment delta must be non-zero.';
  END IF;

  IF v_clean_ref IS NULL THEN
    RAISE EXCEPTION 'Idempotency reference_id (p_reference_id) is required for wallet adjustments.';
  END IF;

  v_ledger_type := CASE
    WHEN p_type IN ('credit', 'debit', 'deposit', 'withdrawal', 'booking', 'refund', 'bonus', 'referral') THEN p_type
    WHEN p_delta >= 0 THEN 'credit'
    ELSE 'debit'
  END;

  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE reference_id = v_clean_ref AND type = v_ledger_type
  ) THEN
    RAISE EXCEPTION 'Duplicate ledger entry blocked: reference "%" (%) already processed.', v_clean_ref, v_ledger_type;
  END IF;

  SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
  INTO v_row
  FROM public.fundora_users
  WHERE id::text = v_clean_id
     OR id::text = v_raw_ident
  FOR UPDATE;

  IF NOT FOUND AND length(v_norm_digits) >= 10 THEN
    SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
    INTO v_row
    FROM public.fundora_users
    WHERE trim(coalesce(mobile, '')) = v_raw_ident
       OR right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_norm_digits, 10)
    FOR UPDATE;
  END IF;

  IF NOT FOUND OR v_row.id IS NULL THEN
    RAISE EXCEPTION 'Target user account (%) not found in public.fundora_users.', p_user_identifier;
  END IF;

  v_cur_bal := coalesce(v_row.wallet_balance, 0);
  v_new_bal := v_cur_bal + p_delta;
  IF v_new_bal < 0 THEN
    RAISE EXCEPTION 'Insufficient wallet balance (%), cannot apply delta (%).', v_cur_bal, p_delta;
  END IF;

  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.fundora_users
  SET wallet_balance = v_new_bal, updated_at = now()
  WHERE id = v_row.id;

  INSERT INTO public.wallet_transactions(
    user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
  )
  VALUES (
    v_row.id::text,
    v_row.full_name,
    v_row.mobile,
    v_ledger_type,
    p_delta,
    v_cur_bal,
    v_new_bal,
    coalesce(nullif(trim(p_description), ''), 'Admin Wallet Adjustment'),
    v_clean_ref,
    v_admin_email
  );

  RETURN v_new_bal;
END;
$$;


-- --------------------------------------------------------------------
-- 5. WINNERS EXTENSION & ATOMIC PUBLISH RPC (EXACT booking_id SUPPORT)
-- --------------------------------------------------------------------
DO $$
BEGIN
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
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.publish_monthly_winner(
  p_month text,
  p_prize_name text,
  p_prize_amount numeric,
  p_winner_name text,
  p_winner_phone text,
  p_seat_number integer,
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
  v_month text := trim(coalesce(p_month, ''));
  v_booking_id_clean text := nullif(trim(coalesce(p_booking_id, '')), '');
  v_booking_row record;
  v_new_id text;
  v_draw_date text := coalesce(nullif(trim(coalesce(p_winner_date, '')), ''), to_char(CURRENT_DATE, 'YYYY-MM-DD'));
BEGIN
  IF NOT (public.has_admin_permission('winners') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied: Winner publication requires Winners permission.';
  END IF;

  IF v_month = '' THEN
    RAISE EXCEPTION 'Draw month is required.';
  END IF;
  IF p_seat_number IS NULL OR p_seat_number < 1 OR p_seat_number > 180 THEN
    RAISE EXCEPTION 'Valid winning seat number (1-180) is required.';
  END IF;

  PERFORM pg_advisory_xact_lock(72001, p_seat_number);

  IF EXISTS (
    SELECT 1 FROM public.fundora_winners
    WHERE seat_number = p_seat_number
      AND lower(trim(coalesce(month_name, ''))) = lower(v_month)
  ) THEN
    RAISE EXCEPTION 'Duplicate Winner Guard: Seat #% is already recorded for %.', p_seat_number, v_month;
  END IF;

  IF v_booking_id_clean IS NOT NULL THEN
    SELECT id, seat_number, status INTO v_booking_row
    FROM public.fundora_bookings
    WHERE id::text = v_booking_id_clean;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected booking #% does not exist in public.fundora_bookings.', v_booking_id_clean;
    END IF;
    IF v_booking_row.seat_number <> p_seat_number THEN
      RAISE EXCEPTION 'Booking #% belongs to Seat #%, not Seat #%.', v_booking_id_clean, v_booking_row.seat_number, p_seat_number;
    END IF;
    IF lower(coalesce(v_booking_row.status, '')) NOT IN ('confirmed', 'approved') THEN
      RAISE EXCEPTION 'Booking #% is "%" — only confirmed bookings can be declared winner.', v_booking_id_clean, v_booking_row.status;
    END IF;
  END IF;

  INSERT INTO public.fundora_winners (
    month_name,
    prize_title,
    winning_amount,
    winner_name,
    winner_mobile,
    seat_number,
    booking_id,
    draw_date,
    winner_date,
    is_published,
    broadcast_status
  )
  VALUES (
    v_month,
    coalesce(nullif(trim(p_prize_name), ''), 'Grand Prize'),
    coalesce(p_prize_amount, 0),
    coalesce(nullif(trim(p_winner_name), ''), 'Winner'),
    nullif(trim(coalesce(p_winner_phone, '')), ''),
    p_seat_number,
    CASE WHEN v_booking_id_clean ~ '^\d+$' THEN v_booking_id_clean::bigint ELSE NULL END,
    v_draw_date,
    v_draw_date::date,
    coalesce(p_is_published, true),
    'not_sent'
  )
  RETURNING id::text INTO v_new_id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_deposit_atomic(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_deposit_atomic(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_withdrawal_atomic(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.adjust_fundora_wallet_atomic(text, numeric, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_seat_availability() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.publish_monthly_winner(text, text, numeric, text, text, integer, text, text, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.approve_deposit_atomic(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_deposit_atomic(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_withdrawal_atomic(uuid, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_fundora_wallet_atomic(text, numeric, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_seat_availability() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_monthly_winner(text, text, numeric, text, text, integer, text, text, boolean) TO authenticated;

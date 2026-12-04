-- ============================================================================
-- FINVOYAGE — CRITICAL BOOKING, PAYMENT & WALLET SYSTEM REPAIR MIGRATION
-- ============================================================================
-- STATUS        : REVIEW ONLY — DO NOT AUTO-EXECUTE AGAINST PRODUCTION
-- MIGRATION ORDER:
--   • Recommended modular sequence:
--     20261124_01 -> 20261124_02 -> 20261124_03 -> 20261127_05 -> (Stage 2) 20261124_04
--   • This file shares an identical verify_booking_payment_atomic definition with
--     20261124_01_rbac_booking_wallet_atomic_rpcs.sql (approve/reject/release).
-- TARGET PROJECT: https://qpotumngfypjpaazbdgz.supabase.co
-- SUPER ADMIN   : skimraiali786@gmail.com (and configured FINVOYAGE Super Admins)
-- ANDROID PKG   : com.aistudio.finvoyage.bktix
--
-- VERIFIED LIVE BASE TABLES & EXACT COLUMNS:
--   • public.admin_users        : id (text), identifier (text), full_name, password_hash,
--                                 role, permissions (jsonb), is_active, created_by,
--                                 created_at, updated_at
--   • public.fundora_users      : id (bigint), mobile (text), full_name, password_hash,
--                                 referred_by, is_active, total_earning (double precision),
--                                 role, bio, address, nominee_name, nominee_address,
--                                 nominee_relation, profile_photo_base64, cover_photo_base64,
--                                 created_at
--   • public.fundora_bookings   : id (bigint), seat_number, user_mobile, user_name, amount,
--                                 utr_number, qr_payload, status, sender_upi_id,
--                                 customer_id, proof_image_base64, png_uploaded_at (text),
--                                 payment_submitted_at (text), created_at (timestamptz)
--   • public.fundora_withdrawals: id (bigint), user_mobile, user_name, amount (double precision),
--                                 payment_method, account_details, status, created_at
--   • public.fundora_winners    : id (bigint), month_name, winner_name, winning_amount,
--                                 prize_title, draw_date, is_published, created_at,
--                                 seat_number, winner_mobile, booking_id (bigint)
--   • public.fundora_settings   : setting_key, setting_value
--   • Existing SQL Views (NEVER ALTER): users, bookings, deposits, settings, winners, withdrawals
--
-- KNOWN LIVE CONFLICTS (PRESERVED IN PHASE 1 — ZERO DELETES/REWRITES):
--   • Seat 1 has 9 confirmed bookings (id: 1, 2, 3, 27, 44, 64, 66, 72, 74)
--   • Bookings id 1, 2, 3 share the same UTR number
--   • 22 historical confirmed bookings lack proof_image_base64
--
-- PHASE 1 SAFETY GUARANTEES:
--   1. ZERO DELETE / ZERO TRUNCATE / ZERO OVERWRITE on historical bookings,
--      existing users, total_earning, winners, or withdrawals.
--   2. NEVER alters or triggers SQL VIEWs.
--   3. NEVER writes to nonexistent admin_users.email, fundora_users.phone,
--      or fundora_withdrawals.user_id.
--   4. Preserves existing Android APK seat-grid & user read/booking access in Phase 1;
--      strict owner-only RLS cutover is staged cleanly in Section 6A.
--   5. Storage bucket/object policies are separated into
--      supabase/migrations/20261124_finvoyage_storage_policies_optional.sql
--      to avoid 42501 "must be owner of table objects" errors in SQL Editor.
-- ============================================================================


-- ============================================================================
-- SECTION 0: READ-ONLY PRE-CHECK QUERIES (SELECT ONLY — RUN FIRST)
-- ============================================================================
-- 0A. Verify base tables ('r') vs views ('v')
SELECT
  n.nspname AS schema_name,
  c.relname AS relation_name,
  CASE c.relkind
    WHEN 'r' THEN 'BASE TABLE'
    WHEN 'p' THEN 'PARTITIONED TABLE'
    WHEN 'v' THEN 'VIEW (DO NOT ALTER/TRIGGER)'
    WHEN 'm' THEN 'MATERIALIZED VIEW'
    ELSE c.relkind::text
  END AS relation_type
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'admin_users', 'admin_activity_logs',
    'fundora_users', 'users',
    'fundora_bookings', 'bookings',
    'fundora_winners', 'winners',
    'fundora_withdrawals', 'withdrawals',
    'fundora_settings', 'settings',
    'deposits', 'wallet_transactions', 'payment_requests'
  )
ORDER BY c.relname;

-- 0B. Verify live columns on core base tables before running Phase 1
SELECT table_name, ordinal_position, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'admin_users',
    'fundora_users',
    'fundora_bookings',
    'fundora_withdrawals',
    'fundora_winners',
    'fundora_settings'
  )
ORDER BY table_name, ordinal_position;

-- 0C. Check mobile uniqueness in public.fundora_users (needed for mobile-keyed refunds)
SELECT
  regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g') AS normalized_mobile,
  count(*) AS account_count,
  array_agg(id ORDER BY id) AS user_ids
FROM public.fundora_users
GROUP BY regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g')
HAVING count(*) > 1
   OR regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g') = '';

-- 0D. Inspect Seat 1's 9 historical confirmed rows (read-only)
SELECT id, seat_number, customer_id, user_name, user_mobile, amount, utr_number, status, created_at
FROM public.fundora_bookings
WHERE seat_number = 1 AND lower(status) = 'confirmed'
ORDER BY id ASC;

-- 0E. Inspect all seats with multiple confirmed bookings
SELECT seat_number, count(*) AS confirmed_count, array_agg(id ORDER BY id) AS booking_ids
FROM public.fundora_bookings
WHERE lower(status) = 'confirmed'
GROUP BY seat_number
HAVING count(*) > 1
ORDER BY seat_number;

-- 0F. Inspect reused UTRs across fundora_bookings
SELECT
  upper(regexp_replace(trim(utr_number), '\s+', '', 'g')) AS normalized_utr,
  count(*) AS occurrences,
  array_agg(id ORDER BY id) AS booking_ids,
  array_agg(seat_number ORDER BY id) AS seat_numbers
FROM public.fundora_bookings
WHERE utr_number IS NOT NULL AND length(trim(utr_number)) > 0
GROUP BY upper(regexp_replace(trim(utr_number), '\s+', '', 'g'))
HAVING count(*) > 1;

-- 0G. Count confirmed bookings missing payment proof
SELECT count(*) AS confirmed_missing_proof_count
FROM public.fundora_bookings
WHERE lower(status) = 'confirmed'
  AND (proof_image_base64 IS NULL OR length(trim(proof_image_base64)) = 0);


-- ============================================================================
-- SECTION 1: ADMIN RBAC FUNCTIONS & AUDIT LOGS (USES admin_users.identifier)
-- ============================================================================
-- Live public.admin_users uses:
--   id text, identifier text, full_name text, password_hash text,
--   role text, permissions jsonb, is_active boolean, created_by text,
--   created_at timestamptz, updated_at timestamptz
CREATE TABLE IF NOT EXISTS public.admin_users (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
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

-- Non-destructive column assurance on admin_users
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower
  ON public.admin_users (lower(identifier));

-- Append-only Admin Activity Audit Log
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

CREATE INDEX IF NOT EXISTS idx_admin_activity_logs_created ON public.admin_activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_activity_logs_module ON public.admin_activity_logs(module);

-- Verified Super Admin check (requires AAL2 MFA + active admin_users row or non-disabled server app_metadata — NEVER user_metadata or hardcoded email bypass)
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

-- Active Admin verification (requires AAL2 MFA + matches admin_users.identifier; NO generic app_metadata bypass)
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

-- Granular Permission verification (requires AAL2 MFA + matches admin_users.identifier)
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


-- ============================================================================
-- SECTION 2: ADDITIVE SCHEMA & DB-LEVEL BOOKING INTEGRITY (NO VIEWS TOUCHED)
-- ============================================================================

-- 2A. public.fundora_users (preserves BIGINT id & total_earning; uses mobile; adds wallet_balance safely)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_users' AND c.relkind IN ('r', 'p')
  ) THEN
    -- Additive link column for Supabase Auth UID mapping (backfilled per user / OTP verification)
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS auth_user_id uuid;
    -- Separate cash wallet_balance from existing total_earning (never overwrites or reinterprets total_earning)
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS wallet_balance numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_blocked boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_deactivated boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active';
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS admin_notes text DEFAULT '';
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

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conname = 'fk_fundora_users_auth_user_id'
        AND conrelid = 'public.fundora_users'::regclass
    ) THEN
      ALTER TABLE public.fundora_users
        ADD CONSTRAINT fk_fundora_users_auth_user_id
        FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_users_auth_user_id
      ON public.fundora_users(auth_user_id)
      WHERE auth_user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_fundora_users_mobile ON public.fundora_users(mobile);
    CREATE INDEX IF NOT EXISTS idx_fundora_users_last_active_at ON public.fundora_users(last_active_at DESC);
  END IF;
END
$$;

-- 2B. public.fundora_bookings (exact verified base table — zero deletes/rewrites)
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

-- Hardened DB-Level Write Guard Trigger on public.fundora_bookings:
-- Blocks ANY direct INSERT or UPDATE bypass that would create:
--   • a duplicate confirmed/active-pending booking on ANY seat (including Seat 1's historical rows), OR
--   • a duplicate active/confirmed UTR (including reuse of historical UTRs from bookings 1, 2, 3)
-- While STILL permitting safe metadata updates on unchanged historical rows (zero breakage/rewrites).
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
    -- Prevent disabling enforcement once active on a post-repair row
    IF coalesce(OLD.post_repair_enforced, false) = true THEN
      NEW.post_repair_enforced := true;
    END IF;

    -- Normalize status for new transitions or already post-repair rows while preserving
    -- original status strings on metadata-only updates to legacy historical rows.
    IF v_new_status IN ('approved', 'confirmed')
       AND (v_new_status IS DISTINCT FROM v_old_status OR coalesce(OLD.post_repair_enforced, false) = true) THEN
      v_new_status := 'confirmed';
      NEW.status := 'confirmed';
    ELSIF v_new_status = 'pending'
       AND (v_new_status IS DISTINCT FROM v_old_status OR coalesce(OLD.post_repair_enforced, false) = true) THEN
      NEW.status := 'pending';
    END IF;

    -- Trigger conflict validation whenever a row moves into pending/confirmed,
    -- changes seat_number or normalized UTR while active, OR attempts to reactivate
    -- an expired pending hold by clearing/extending expires_at.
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

    -- Serialize concurrent writes on the target seat and normalized UTR
    PERFORM pg_advisory_xact_lock(71001, NEW.seat_number);
    IF v_norm_utr IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
    END IF;

    -- Check ALL existing rows (both historical post_repair_enforced=false and new rows)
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
      RAISE EXCEPTION 'Duplicate Booking Blocked: Seat #% is already occupied or pending verification (Booking ID #%).',
        NEW.seat_number, v_conflict_id;
    END IF;

    IF v_norm_utr IS NOT NULL THEN
      SELECT b.id INTO v_conflict_id
      FROM public.fundora_bookings b
      WHERE b.id IS DISTINCT FROM NEW.id
        AND coalesce(
              b.normalized_utr,
              NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')), '')
            ) = v_norm_utr
        AND (
          lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
          OR (lower(coalesce(b.status, '')) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()))
        )
      LIMIT 1;

      IF v_conflict_id IS NOT NULL THEN
        RAISE EXCEPTION 'Duplicate UTR Blocked (%): UTR already used on active/confirmed booking #%.',
          v_norm_utr, v_conflict_id;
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

-- Operational non-unique indexes (safe even with historical duplicates)
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_seat_status
  ON public.fundora_bookings(seat_number, status);
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_customer_id
  ON public.fundora_bookings(customer_id);
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_user_mobile
  ON public.fundora_bookings(user_mobile);
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_normalized_utr
  ON public.fundora_bookings(normalized_utr)
  WHERE normalized_utr IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fundora_bookings_pending_expires
  ON public.fundora_bookings(expires_at)
  WHERE status = 'pending';

-- Post-repair partial UNIQUE indexes (backstop for newly inserted/verified rows; leaves historical rows intact)
CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_confirmed_seat
  ON public.fundora_bookings(seat_number)
  WHERE (status = 'confirmed' AND post_repair_enforced = true);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_post_repair_active_utr
  ON public.fundora_bookings(normalized_utr)
  WHERE (status IN ('pending', 'confirmed') AND post_repair_enforced = true AND normalized_utr IS NOT NULL);

-- 2C. Safe additive audit columns on fundora_winners & fundora_withdrawals (base tables only)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_winners' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_status text NOT NULL DEFAULT 'queued';
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_error text;
    ALTER TABLE public.fundora_winners ADD COLUMN IF NOT EXISTS broadcast_at timestamptz;
  END IF;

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

-- 2D. Immutable wallet_transactions ledger with DB-enforced idempotency on (reference_id, type)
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

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user_created
  ON public.wallet_transactions(user_id, created_at DESC);

-- Prevent duplicate credits/refunds for the exact same reference_id + type
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_transactions_ref_type
  ON public.wallet_transactions(reference_id, type)
  WHERE reference_id IS NOT NULL;


-- ============================================================================
-- SECTION 3: PHASE 1 SENSITIVE COLUMN GUARD & LEDGER RLS (APK-SAFE CUTOVER)
-- ============================================================================
-- IMPORTANT PHASE 1 COMPATIBILITY RULE:
--   • Do NOT drop or overwrite existing Android APK RLS policies on
--     public.fundora_users, public.fundora_bookings, public.fundora_winners, or
--     public.fundora_withdrawals in Phase 1 (otherwise the live APK seat grid &
--     direct reads will immediately break before APK cutover!).
--   • Restrictive RLS cutover policies live in SECTION 6A once APK uses RPCs.
--   • Sensitive wallet/status column tampering is blocked IMMEDIATELY below.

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
     OR (v_new -> 'admin_notes') IS DISTINCT FROM (v_old -> 'admin_notes') THEN
    RAISE EXCEPTION 'Unauthorized modification of protected user account, wallet, or earning columns.';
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
    DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
    CREATE TRIGGER trg_guard_user_sensitive_columns
      BEFORE UPDATE ON public.fundora_users
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_user_sensitive_columns();
  END IF;
END
$$;

-- RLS on newly created wallet_transactions ledger (uses fundora_users.mobile, NOT phone)
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin manage wallet transactions" ON public.wallet_transactions;
DROP POLICY IF EXISTS "Users read own wallet transactions" ON public.wallet_transactions;

CREATE POLICY "Admin manage wallet transactions"
  ON public.wallet_transactions
  FOR ALL
  TO authenticated
  USING (
    public.has_admin_permission('wallets')
    OR public.has_admin_permission('payments')
    OR public.has_admin_permission('withdrawals')
    OR public.has_admin_permission('users')
  )
  WITH CHECK (
    public.has_admin_permission('wallets')
    OR public.has_admin_permission('payments')
    OR public.has_admin_permission('withdrawals')
    OR public.has_admin_permission('users')
  );

CREATE POLICY "Users read own wallet transactions"
  ON public.wallet_transactions
  FOR SELECT
  TO authenticated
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
      AND (
        wallet_transactions.user_id = fu.id::text
        OR wallet_transactions.user_id = ('FV-' || fu.id::text)
      )
    )
  );


-- ============================================================================
-- SECTION 4: ATOMIC BOOKING, SEAT AVAILABILITY, WALLET & WITHDRAWAL RPCs
-- ============================================================================

-- 4A. Expire stale pending holds (never touches rows where expires_at IS NULL)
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
  WHERE lower(status) = 'pending'
    AND expires_at IS NOT NULL
    AND expires_at < now();

  GET DIAGNOSTICS v_expired_count = ROW_COUNT;
  RETURN v_expired_count;
END;
$$;

-- 4B. Zero-PII 180-Seat Availability Grid (safe for anon & authenticated APK)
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

-- 4C. Fail-Closed Atomic Booking Payment Submission RPC
-- SECURITY: Rejects client-side impersonation of p_customer_id / p_user_mobile!
--   • Authenticated APK users MUST be mapped in public.fundora_users via either
--     auth_user_id = auth.uid() OR verified JWT phone claim matching fu.mobile.
--   • If no verified auth->fundora_users mapping exists, fails closed unless called
--     by service_role (e.g. a backend Edge Function validating APK login) or is_admin().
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

    -- Resolve strictly via verified Supabase Auth identity (auth_user_id or verified JWT phone)
    SELECT id, mobile, full_name, is_active,
           coalesce(is_blocked, false) AS is_blocked,
           coalesce(is_deactivated, false) AS is_deactivated
    INTO v_user
    FROM public.fundora_users fu
    WHERE (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
       OR (
         length(v_jwt_phone) >= 10
         AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
         AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(v_jwt_phone, 10)
       )
    ORDER BY (fu.auth_user_id = auth.uid()) DESC NULLS LAST, fu.id ASC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Unmapped account: authenticated user is not linked to public.fundora_users (missing auth_user_id or verified phone JWT claim).';
    END IF;

    IF coalesce(v_user.is_active, true) = false OR v_user.is_blocked OR v_user.is_deactivated THEN
      RAISE EXCEPTION 'Account disabled or suspended: cannot submit bookings.';
    END IF;

    v_expected_fv := 'FV-' || v_user.id::text;
    v_clean_arg_cid := nullif(trim(coalesce(p_customer_id, '')), '');

    IF v_clean_arg_cid IS NOT NULL
       AND v_clean_arg_cid <> v_expected_fv
       AND v_clean_arg_cid <> v_user.id::text THEN
      RAISE EXCEPTION 'Identity mismatch: customer_id (%) does not match authenticated account.', v_clean_arg_cid;
    END IF;

    IF length(v_arg_phone) >= 6 THEN
      IF right(regexp_replace(trim(coalesce(v_user.mobile, '')), '\D', '', 'g'), 10) <> right(v_arg_phone, 10) THEN
        RAISE EXCEPTION 'Identity mismatch: user_mobile does not match authenticated account.';
      END IF;
    END IF;

    v_bound_mobile := nullif(trim(coalesce(v_user.mobile, '')), '');
    IF v_bound_mobile IS NULL THEN
      RAISE EXCEPTION 'Account missing registered mobile number in public.fundora_users.';
    END IF;
    v_bound_customer_id := v_expected_fv;
    v_bound_name := coalesce(nullif(trim(v_user.full_name), ''), nullif(trim(p_user_name), ''), 'Customer');
  ELSE
    -- Trusted service_role proxy or verified Admin path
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

  -- Serialize concurrent writes on the same seat AND same normalized UTR
  PERFORM pg_advisory_xact_lock(71001, p_seat_number);
  PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));

  -- Clear expired holds before checking occupancy
  PERFORM public.expire_stale_pending_bookings();

  IF EXISTS (
    SELECT 1
    FROM public.fundora_bookings b
    WHERE b.seat_number = p_seat_number
      AND (
        lower(b.status) IN ('confirmed', 'approved')
        OR (lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()))
      )
  ) THEN
    RAISE EXCEPTION 'Seat #% is already reserved or pending verification.', p_seat_number;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.fundora_bookings b
    WHERE coalesce(
            b.normalized_utr,
            NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')), '')
          ) = v_norm_utr
      AND (
        lower(b.status) IN ('confirmed', 'approved')
        OR (lower(b.status) = 'pending' AND (b.expires_at IS NULL OR b.expires_at >= now()))
      )
  ) THEN
    RAISE EXCEPTION 'UTR % has already been submitted for an active or confirmed booking.', v_norm_utr;
  END IF;

  INSERT INTO public.fundora_bookings (
    seat_number,
    user_mobile,
    user_name,
    amount,
    utr_number,
    normalized_utr,
    qr_payload,
    status,
    sender_upi_id,
    customer_id,
    proof_image_base64,
    png_uploaded_at,
    payment_submitted_at,
    expires_at,
    post_repair_enforced
  )
  VALUES (
    p_seat_number,
    v_bound_mobile,
    v_bound_name,
    round(p_amount)::integer,
    v_norm_utr,
    v_norm_utr,
    p_qr_payload,
    'pending',
    nullif(trim(coalesce(p_sender_upi_id, '')), ''),
    v_bound_customer_id,
    p_proof_image_base64,
    CASE WHEN p_proof_image_base64 IS NOT NULL THEN to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE NULL END,
    to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now() + interval '15 minutes',
    true
  )
  RETURNING id INTO v_new_id;

  RETURN v_new_id;
END;
$$;

-- 4D. Atomic Booking Verification RPC (Central Admin Panel approve/reject/release)
-- Consistent with 20261124_01_rbac_booking_wallet_atomic_rpcs.sql:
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

  SELECT *
  INTO v_row
  FROM public.fundora_bookings
  WHERE id::text = trim(coalesce(p_booking_id, ''))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking record # % not found.', p_booking_id;
  END IF;

  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(v_row.utr_number, '')), '\s+', '', 'g')), '');

  IF v_action = 'release' THEN
    IF lower(coalesce(v_row.status, '')) NOT IN ('confirmed', 'approved', 'pending') THEN
      RAISE EXCEPTION 'Booking # % is "%" and cannot be released.', p_booking_id, v_row.status;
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
    RAISE EXCEPTION 'Booking # % is currently "%" and cannot be %d.', p_booking_id, v_row.status, v_action;
  END IF;

  IF v_action = 'approve' THEN
    IF v_row.seat_number IS NULL OR v_row.seat_number < 1 OR v_row.seat_number > 180 THEN
      RAISE EXCEPTION 'Booking # % has invalid seat number %.', p_booking_id, v_row.seat_number;
    END IF;

    PERFORM pg_advisory_xact_lock(71001, v_row.seat_number);
    IF v_norm_utr IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(71002, hashtext(v_norm_utr));
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.fundora_bookings b
      WHERE b.id <> v_row.id
        AND b.seat_number = v_row.seat_number
        AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
    ) THEN
      RAISE EXCEPTION 'Duplicate Booking Blocked: Seat #% already has a confirmed booking.', v_row.seat_number;
    END IF;

    IF v_norm_utr IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.fundora_bookings b
      WHERE b.id <> v_row.id
        AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved')
        AND upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\s+', '', 'g')) = v_norm_utr
    ) THEN
      RAISE EXCEPTION 'Duplicate UTR Blocked (%): Already confirmed on another booking.', v_norm_utr;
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

-- 4E. Atomic & Idempotent Wallet Adjustment RPC on public.fundora_users
-- Uses verified `mobile` column (NEVER phone) and leaves `total_earning` untouched.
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
  IF NOT (
    public.has_admin_permission('wallets')
    OR public.has_admin_permission('payments')
    OR public.has_admin_permission('withdrawals')
    OR public.has_admin_permission('users')
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'Permission denied for wallet adjustment.';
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

  -- Idempotency check before mutating balance
  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE reference_id = v_clean_ref AND type = v_ledger_type
  ) THEN
    RAISE EXCEPTION 'Duplicate ledger entry blocked: reference "%" (%) already processed.', v_clean_ref, v_ledger_type;
  END IF;

  -- Lookup by BIGINT id (or FV-<id>), falling back to exact/normalized mobile ONLY if id didn't match
  SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
  INTO v_row
  FROM public.fundora_users
  WHERE id::text = v_clean_id
     OR id::text = v_raw_ident
  FOR UPDATE;

  IF NOT FOUND AND length(v_norm_digits) >= 10 THEN
    BEGIN
      SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
      INTO STRICT v_row
      FROM public.fundora_users
      WHERE trim(coalesce(mobile, '')) = v_raw_ident
         OR right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_norm_digits, 10)
      FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        v_row := NULL;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Ambiguous user mobile "%": multiple accounts match. Specify exact BIGINT user ID.', p_user_identifier;
    END;
  END IF;

  IF v_row IS NULL OR v_row.id IS NULL THEN
    RAISE EXCEPTION 'Target user account (%) not found in public.fundora_users.', p_user_identifier;
  END IF;

  v_cur_bal := coalesce(v_row.wallet_balance, 0);
  v_new_bal := v_cur_bal + p_delta;
  IF v_new_bal < 0 THEN
    RAISE EXCEPTION 'Insufficient wallet balance (%), cannot apply delta (%).', v_cur_bal, p_delta;
  END IF;

  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.fundora_users
  SET wallet_balance = v_new_bal,
      updated_at = now()
  WHERE id = v_row.id;

  INSERT INTO public.wallet_transactions (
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

-- 4F. Atomic Withdrawal Processing RPC on public.fundora_withdrawals
-- Uses ONLY verified fundora_withdrawals columns: id, user_mobile, user_name, amount, status
-- Resolves target user in public.fundora_users via mobile and enforces single idempotent refund.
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
  v_clean_wid text := trim(coalesce(p_withdrawal_id, ''));
  v_raw_mobile text;
  v_norm_mobile text;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_user_row record;
  v_note text;
  v_amount numeric;
  v_refund_ref text;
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

  SELECT *
  INTO v_tx
  FROM public.fundora_withdrawals
  WHERE id::text = v_clean_wid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal record (%) not found in public.fundora_withdrawals.', p_withdrawal_id;
  END IF;

  IF lower(coalesce(v_tx.status, 'pending')) NOT IN ('pending', 'processing') THEN
    RAISE EXCEPTION 'Withdrawal % is already settled (%).', p_withdrawal_id, v_tx.status;
  END IF;

  v_amount := coalesce(v_tx.amount, 0)::numeric;
  v_refund_ref := 'withdrawal:' || v_tx.id::text;
  v_note := coalesce(
    nullif(trim(p_reason), ''),
    CASE
      WHEN p_next_status = 'completed' THEN 'Payout Confirmed. Ref: ' || trim(p_payout_utr)
      WHEN p_next_status = 'rejected' THEN 'Withdrawal rejected & refunded'
      ELSE 'Marked Processing by Admin'
    END
  );

  IF p_next_status = 'rejected' AND v_amount > 0 THEN
    v_raw_mobile := trim(coalesce(v_tx.user_mobile, ''));
    v_norm_mobile := regexp_replace(v_raw_mobile, '\D', '', 'g');

    IF v_raw_mobile = '' THEN
      RAISE EXCEPTION 'Withdrawal % has no user_mobile; cannot safely resolve wallet refund target.', p_withdrawal_id;
    END IF;

    BEGIN
      SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
      INTO STRICT v_user_row
      FROM public.fundora_users
      WHERE trim(coalesce(mobile, '')) = v_raw_mobile
      FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        IF length(v_norm_mobile) >= 10 THEN
          BEGIN
            SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
            INTO STRICT v_user_row
            FROM public.fundora_users
            WHERE right(regexp_replace(trim(coalesce(mobile, '')), '\D', '', 'g'), 10) = right(v_norm_mobile, 10)
            FOR UPDATE;
          EXCEPTION
            WHEN NO_DATA_FOUND THEN
              RAISE EXCEPTION 'Target user with mobile "%" not found in public.fundora_users for withdrawal refund.', v_raw_mobile;
            WHEN TOO_MANY_ROWS THEN
              RAISE EXCEPTION 'Multiple fundora_users rows match mobile "%". Resolve duplicate user mobiles manually before refunding withdrawal %.', v_raw_mobile, p_withdrawal_id;
          END;
        ELSE
          RAISE EXCEPTION 'Target user with mobile "%" not found in public.fundora_users for withdrawal refund.', v_raw_mobile;
        END IF;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Multiple fundora_users rows share exact mobile "%". Resolve duplicate user mobiles manually before refunding withdrawal %.', v_raw_mobile, p_withdrawal_id;
    END;

    -- Check namespaced withdrawal refund OR exact legacy withdrawal refund for this user
    -- without matching unrelated booking/manual refunds that happen to share numeric id.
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

    UPDATE public.fundora_users
    SET wallet_balance = v_new_bal,
        updated_at = now()
    WHERE id = v_user_row.id;

    INSERT INTO public.wallet_transactions (
      user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
    )
    VALUES (
      v_user_row.id::text,
      coalesce(nullif(trim(v_user_row.full_name), ''), v_tx.user_name),
      v_user_row.mobile,
      'refund',
      v_amount,
      v_cur_bal,
      v_new_bal,
      v_note,
      v_refund_ref,
      p_admin_email
    );
  END IF;

  UPDATE public.fundora_withdrawals
  SET status = p_next_status,
      admin_notes = v_note,
      payout_reference = coalesce(nullif(trim(p_payout_utr), ''), payout_reference),
      utr_number = coalesce(nullif(trim(p_payout_utr), ''), utr_number),
      rejection_reason = CASE WHEN p_next_status = 'rejected' THEN v_note ELSE rejection_reason END,
      verified_by = p_admin_email,
      verified_at = coalesce(verified_at, now()),
      processed_at = CASE WHEN p_next_status IN ('completed', 'rejected') THEN now() ELSE processed_at END,
      updated_at = now()
  WHERE id = v_tx.id;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_seat_availability() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.adjust_fundora_wallet_atomic(text, numeric, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_seat_availability() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_fundora_wallet_atomic(text, numeric, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) TO authenticated;


-- ============================================================================
-- SECTION 5: REALTIME PUBLICATION & SCHEMA CACHE RELOAD (NO STORAGE STATEMENTS)
-- ============================================================================
-- Note: Storage buckets & storage.objects RLS policies were separated into:
--       supabase/migrations/20261124_finvoyage_storage_policies_optional.sql
--       to prevent `ERROR: 42501: must be owner of table objects`.

DO $$
DECLARE
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'admin_users',
    'admin_activity_logs',
    'fundora_bookings',
    'fundora_users',
    'fundora_winners',
    'fundora_withdrawals',
    'fundora_settings',
    'wallet_transactions'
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


-- ============================================================================
-- SECTION 6: STAGED CUTOVER — APK RLS LOCKDOWN & GLOBAL UNIQUE INDEXES
-- ============================================================================
-- DO NOT UNCOMMENT SECTIONS 6A OR 6B DURING PHASE 1.

-- ----------------------------------------------------------------------------
-- SECTION 6A: STAGE 2A — RESTRICTIVE RLS CUTOVER FOR BASE TABLES
-- Prerequisites BEFORE running Section 6A:
--   1. Android APK updated to read seat grid from RPC `get_seat_availability()`
--      and submit bookings via `submit_booking_payment_atomic(...)` (or via a
--      trusted Edge Function proxy using service_role).
--   2. public.fundora_users.auth_user_id is populated for active Supabase Auth
--      APK users (or Phone OTP JWT `phone` claim matches fundora_users.mobile).
-- ----------------------------------------------------------------------------
-- ALTER TABLE public.fundora_users ENABLE ROW LEVEL SECURITY;
-- DROP POLICY IF EXISTS "Admin full access on fundora_users" ON public.fundora_users;
-- DROP POLICY IF EXISTS "Users view own fundora profile" ON public.fundora_users;
-- DROP POLICY IF EXISTS "Users update own fundora profile" ON public.fundora_users;
--
-- CREATE POLICY "Admin full access on fundora_users"
--   ON public.fundora_users
--   FOR ALL
--   TO authenticated
--   USING (public.has_admin_permission('users') OR public.has_admin_permission('dashboard'))
--   WITH CHECK (public.has_admin_permission('users'));
--
-- CREATE POLICY "Users view own fundora profile"
--   ON public.fundora_users
--   FOR SELECT
--   TO authenticated
--   USING (
--     (auth_user_id IS NOT NULL AND auth_user_id = auth.uid())
--     OR (
--       nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
--       AND right(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), 10)
--           = right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
--     )
--   );
--
-- CREATE POLICY "Users update own fundora profile"
--   ON public.fundora_users
--   FOR UPDATE
--   TO authenticated
--   USING (
--     (auth_user_id IS NOT NULL AND auth_user_id = auth.uid())
--     OR (
--       nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
--       AND right(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), 10)
--           = right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
--     )
--   )
--   WITH CHECK (
--     (auth_user_id IS NOT NULL AND auth_user_id = auth.uid())
--     OR (
--       nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
--       AND right(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), 10)
--           = right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
--     )
--   );
--
-- ALTER TABLE public.fundora_bookings ENABLE ROW LEVEL SECURITY;
-- -- Drop legacy open policies ONLY after APK uses get_seat_availability() & RPCs:
-- DROP POLICY IF EXISTS "Admin manage all bookings" ON public.fundora_bookings;
-- DROP POLICY IF EXISTS "Users read own bookings" ON public.fundora_bookings;
--
-- CREATE POLICY "Admin manage all bookings"
--   ON public.fundora_bookings
--   FOR ALL
--   TO authenticated
--   USING (
--     public.has_admin_permission('bookings')
--     OR public.has_admin_permission('payments')
--     OR public.has_admin_permission('dashboard')
--   )
--   WITH CHECK (
--     public.has_admin_permission('bookings')
--     OR public.has_admin_permission('payments')
--   );
--
-- CREATE POLICY "Users read own bookings"
--   ON public.fundora_bookings
--   FOR SELECT
--   TO authenticated
--   USING (
--     (
--       nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
--       AND right(regexp_replace(coalesce(user_mobile, ''), '\D', '', 'g'), 10)
--           = right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
--     )
--     OR EXISTS (
--       SELECT 1 FROM public.fundora_users fu
--       WHERE fu.auth_user_id = auth.uid()
--         AND (
--           fundora_bookings.customer_id = ('FV-' || fu.id::text)
--           OR fundora_bookings.customer_id = fu.id::text
--           OR (fu.mobile IS NOT NULL AND fu.mobile = fundora_bookings.user_mobile)
--         )
--     )
--   );
--
-- ALTER TABLE public.fundora_winners ENABLE ROW LEVEL SECURITY;
-- DROP POLICY IF EXISTS "Public read fundora winners" ON public.fundora_winners;
-- DROP POLICY IF EXISTS "Admin manage fundora winners" ON public.fundora_winners;
-- CREATE POLICY "Public read fundora winners"
--   ON public.fundora_winners
--   FOR SELECT
--   USING (coalesce(is_published, true) = true OR public.has_admin_permission('winners') OR public.has_admin_permission('dashboard'));
-- CREATE POLICY "Admin manage fundora winners"
--   ON public.fundora_winners
--   FOR ALL
--   TO authenticated
--   USING (public.has_admin_permission('winners'))
--   WITH CHECK (public.has_admin_permission('winners'));
--
-- ALTER TABLE public.fundora_withdrawals ENABLE ROW LEVEL SECURITY;
-- DROP POLICY IF EXISTS "Admin manage fundora withdrawals" ON public.fundora_withdrawals;
-- DROP POLICY IF EXISTS "Users read own fundora withdrawals" ON public.fundora_withdrawals;
-- CREATE POLICY "Admin manage fundora withdrawals"
--   ON public.fundora_withdrawals
--   FOR ALL
--   TO authenticated
--   USING (public.has_admin_permission('withdrawals') OR public.has_admin_permission('dashboard'))
--   WITH CHECK (public.has_admin_permission('withdrawals'));
-- CREATE POLICY "Users read own fundora withdrawals"
--   ON public.fundora_withdrawals
--   FOR SELECT
--   TO authenticated
--   USING (
--     EXISTS (
--       SELECT 1 FROM public.fundora_users fu
--       WHERE (
--         (fu.auth_user_id IS NOT NULL AND fu.auth_user_id = auth.uid())
--         OR (
--           nullif(trim(coalesce(auth.jwt() ->> 'phone', '')), '') IS NOT NULL
--           AND right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
--               = right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
--         )
--       )
--       AND fu.mobile = fundora_withdrawals.user_mobile
--     )
--   );

-- ----------------------------------------------------------------------------
-- SECTION 6B: STAGE 2B — HISTORICAL CONFLICT CLEANUP & GLOBAL UNIQUE INDEXES
-- Prerequisites BEFORE uncommenting Stage 2B:
--   1. Create snapshot backup:
--        CREATE TABLE IF NOT EXISTS public.fundora_bookings_backup_20261124 AS
--        SELECT * FROM public.fundora_bookings;
--   2. Manually resolve Seat 1's 9 confirmed rows (IDs: 1,2,3,27,44,64,66,72,74)
--      and the 3 shared UTRs (IDs: 1,2,3).
--   3. Verify BOTH Gate Check Queries return 0 rows:
--        SELECT seat_number FROM public.fundora_bookings
--        WHERE lower(status) = 'confirmed' GROUP BY seat_number HAVING count(*) > 1;
--
--        SELECT upper(regexp_replace(trim(utr_number), '\s+', '', 'g')) AS norm_utr
--        FROM public.fundora_bookings
--        WHERE lower(status) IN ('pending', 'confirmed')
--          AND utr_number IS NOT NULL AND length(trim(utr_number)) > 0
--        GROUP BY upper(regexp_replace(trim(utr_number), '\s+', '', 'g'))
--        HAVING count(*) > 1;
-- ----------------------------------------------------------------------------
-- CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_confirmed_seat_global
--   ON public.fundora_bookings(seat_number)
--   WHERE (status = 'confirmed');
--
-- CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_bookings_active_utr_global
--   ON public.fundora_bookings(normalized_utr)
--   WHERE (status IN ('pending', 'confirmed') AND normalized_utr IS NOT NULL);


-- ============================================================================
-- SECTION 7: COMPLETE PHASE 1 ROLLBACK SCRIPT (MANUAL EXECUTION ONLY)
-- ============================================================================
-- DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
-- DROP FUNCTION IF EXISTS public.guard_user_sensitive_columns();
-- DROP TRIGGER IF EXISTS trg_fundora_bookings_before_write ON public.fundora_bookings;
-- DROP FUNCTION IF EXISTS public.fn_fundora_bookings_before_write();
-- DROP INDEX IF EXISTS uq_fundora_bookings_post_repair_confirmed_seat;
-- DROP INDEX IF EXISTS uq_fundora_bookings_post_repair_active_utr;
-- DROP INDEX IF EXISTS uq_fundora_bookings_confirmed_seat_global;
-- DROP INDEX IF EXISTS uq_fundora_bookings_active_utr_global;
-- DROP INDEX IF EXISTS idx_fundora_bookings_seat_status;
-- DROP INDEX IF EXISTS idx_fundora_bookings_customer_id;
-- DROP INDEX IF EXISTS idx_fundora_bookings_user_mobile;
-- DROP INDEX IF EXISTS idx_fundora_bookings_normalized_utr;
-- DROP INDEX IF EXISTS idx_fundora_bookings_pending_expires;
-- ALTER TABLE public.fundora_bookings DROP CONSTRAINT IF EXISTS chk_fundora_bookings_seat_range;
-- ALTER TABLE public.fundora_users DROP CONSTRAINT IF EXISTS chk_fundora_users_wallet_non_negative;
-- ALTER TABLE public.fundora_users DROP CONSTRAINT IF EXISTS fk_fundora_users_auth_user_id;
-- DROP FUNCTION IF EXISTS public.expire_stale_pending_bookings();
-- DROP FUNCTION IF EXISTS public.get_seat_availability();
-- DROP FUNCTION IF EXISTS public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.verify_booking_payment_atomic(text, text, text, text);
-- DROP FUNCTION IF EXISTS public.adjust_fundora_wallet_atomic(text, numeric, text, text, text);
-- DROP FUNCTION IF EXISTS public.process_fundora_withdrawal_atomic(text, text, text, text, text);
-- NOTIFY pgrst, 'reload schema';


-- ============================================================================
-- SECTION 8: POST-MIGRATION VERIFICATION TESTS (READ / SAFE ROLLBACK TESTS)
-- ============================================================================
-- Test 1: Zero-PII 180-seat grid check (must return 180 rows, zero phone/UTR PII)
-- SELECT count(*) AS grid_rows,
--        count(*) FILTER (WHERE status = 'confirmed') AS confirmed_seats,
--        count(*) FILTER (WHERE status = 'pending') AS pending_seats
-- FROM public.get_seat_availability();
--
-- Test 2: Confirm historical Seat 1 & UTR rows remain untouched
-- SELECT count(*) AS seat_1_confirmed_preserved
-- FROM public.fundora_bookings
-- WHERE seat_number = 1 AND lower(status) = 'confirmed';
--
-- Test 3: Direct INSERT duplicate-seat / duplicate-UTR bypass test (inside ROLLBACK block)
-- BEGIN;
--   INSERT INTO public.fundora_bookings (seat_number, user_mobile, user_name, amount, utr_number, status)
--   VALUES (1, '9999999999', 'Bypass Test', 500, 'TESTBYPASS999', 'confirmed');
--   -- Expected: ERROR: Duplicate Booking Blocked: Seat #1 is already occupied
-- ROLLBACK;
--
-- Test 4: Verify Super Admin & permission functions compile without referencing .email
-- SELECT public.is_super_admin(), public.is_admin(), public.has_admin_permission('bookings');

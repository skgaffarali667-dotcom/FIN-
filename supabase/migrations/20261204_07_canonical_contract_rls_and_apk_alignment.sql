-- ============================================================================
-- FINVOYAGE MIGRATION 07 — CANONICAL PACKAGE ALIGNMENT, PAYMENT INSERT HARDENING
--                          & SAFE REMEDIATION FOR `Allow anon all on users`
-- ============================================================================
-- EXECUTION POLICY : REVIEW ONLY — DO NOT AUTO-EXECUTE WITHOUT ADMIN REVIEW.
-- SAFETY GUARANTEE : Non-destructive. Preserves all 51+ legacy fundora_users
--                    BIGINT IDs, balances, bookings, withdrawals, and winners.
-- CANONICAL APK ID : com.aistudio.finvoyage.bktix
-- CANONICAL TABLES : public.fundora_users, public.fundora_bookings,
--                    public.payment_requests, public.fundora_withdrawals,
--                    public.wallet_transactions, public.app_releases
-- ============================================================================

-- --------------------------------------------------------------------
-- PART A: ALIGN APK RELEASE CONTRACT (`com.aistudio.finvoyage.bktix` + `min_android_version`)
-- --------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'app_releases' AND c.relkind IN ('r', 'p')
  ) THEN
    -- Drop any legacy CHECK constraint referencing package_name (e.g. 'in.finvoyage.app')
    FOR v_con IN
      SELECT conname
      FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public.app_releases'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%package_name%'
    LOOP
      EXECUTE format('ALTER TABLE public.app_releases DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
    END LOOP;

    -- Safely normalize existing rows from legacy package_name to canonical Android applicationId
    UPDATE public.app_releases
    SET package_name = 'com.aistudio.finvoyage.bktix',
        updated_at = now()
    WHERE package_name = 'in.finvoyage.app';

    ALTER TABLE public.app_releases
      ALTER COLUMN package_name SET DEFAULT 'com.aistudio.finvoyage.bktix';

    ALTER TABLE public.app_releases
      ADD CONSTRAINT app_releases_package_name_check
      CHECK (package_name = 'com.aistudio.finvoyage.bktix');
  END IF;
END
$$;

CREATE OR REPLACE VIEW public.latest_apk_release AS
SELECT
  id,
  version_name,
  version_code,
  COALESCE(NULLIF(trim(release_title), ''), 'FINVOYAGE v' || version_name) AS release_title,
  release_notes,
  apk_download_url,
  file_size_bytes,
  min_android_version,
  is_mandatory AS force_update,
  created_at AS release_date,
  sha256_checksum,
  package_name
FROM public.app_releases
WHERE is_published = true
  AND package_name = 'com.aistudio.finvoyage.bktix'
ORDER BY is_latest DESC, version_code DESC
LIMIT 1;

GRANT SELECT ON public.latest_apk_release TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_latest_apk_release()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'id', r.id,
        'version_name', r.version_name,
        'version_code', r.version_code,
        'release_title', COALESCE(NULLIF(trim(r.release_title), ''), 'FINVOYAGE v' || r.version_name),
        'release_notes', r.release_notes,
        'apk_download_url', r.apk_download_url,
        'file_size_bytes', r.file_size_bytes,
        'min_android_version', r.min_android_version,
        'force_update', r.is_mandatory,
        'release_date', r.created_at,
        'sha256_checksum', r.sha256_checksum,
        'package_name', r.package_name
      )
      FROM public.app_releases r
      WHERE r.is_published = true
        AND r.package_name = 'com.aistudio.finvoyage.bktix'
      ORDER BY r.is_latest DESC, r.version_code DESC
      LIMIT 1
    ),
    '{}'::jsonb
  );
$$;

REVOKE ALL ON FUNCTION public.get_latest_apk_release() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_apk_release() TO anon, authenticated;


-- --------------------------------------------------------------------
-- PART B: FINANCIAL INTEGRITY & USER-SIDE ATOMIC RPCs
--   1. Restrict direct user `INSERT` on `public.payment_requests` to `type = 'deposit'`
--      with `status = 'pending'` so withdrawals cannot bypass wallet debit.
--   2. Provide atomic RPC `submit_withdrawal_request_atomic()` for Android APK
--      withdrawals (locks `fundora_users`, deducts `wallet_balance`, writes ledger).
--   3. Provide `cancel_own_pending_booking_atomic()` so users can release their
--      own `pending` 180-seat holds safely.
-- --------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'payment_requests' AND c.relkind IN ('r', 'p')
  ) THEN
    DROP POLICY IF EXISTS "Users create own payment requests" ON public.payment_requests;
    CREATE POLICY "Users create own payment requests"
      ON public.payment_requests
      FOR INSERT
      TO authenticated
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
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.cancel_own_pending_booking_atomic(
  p_booking_id text
)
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

  IF NOT (
    coalesce(v_row.customer_id, '') IN (v_user.id::text, 'FV-' || v_user.id::text)
    OR (length(v_user_digits) = 10 AND v_booking_digits = v_user_digits)
  ) THEN
    RAISE EXCEPTION 'Forbidden: booking #% belongs to another user.', p_booking_id;
  END IF;

  IF lower(coalesce(v_row.status, '')) <> 'pending' THEN
    RAISE EXCEPTION 'Only pending bookings can be cancelled by user (current status: %).', v_row.status;
  END IF;

  UPDATE public.fundora_bookings
  SET status = 'cancelled',
      post_repair_enforced = false,
      expires_at = NULL,
      admin_notes = coalesce(nullif(trim(admin_notes), ''), 'Cancelled by user'),
      updated_at = now()
  WHERE id = v_row.id;

  RETURN true;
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
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to submit withdrawal.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Withdrawal amount must be greater than zero.';
  END IF;

  IF to_regclass('public.app_settings') IS NOT NULL THEN
    SELECT coalesce(min_withdrawal, 500) INTO v_min_wd FROM public.app_settings LIMIT 1;
  END IF;
  IF p_amount < v_min_wd THEN
    RAISE EXCEPTION 'Minimum withdrawal amount is ₹%.', v_min_wd;
  END IF;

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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authenticated user is not linked to public.fundora_users.';
  END IF;
  IF coalesce(v_user.is_active, true) = false OR v_user.is_blocked OR v_user.is_deactivated THEN
    RAISE EXCEPTION 'Account is disabled or suspended: withdrawals blocked.';
  END IF;

  v_cur_bal := coalesce(v_user.wallet_balance, 0);
  IF v_cur_bal < p_amount THEN
    RAISE EXCEPTION 'Insufficient wallet balance (available: ₹%, requested: ₹%).', v_cur_bal, p_amount;
  END IF;

  v_new_bal := v_cur_bal - p_amount;
  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.fundora_users
  SET wallet_balance = v_new_bal,
      updated_at = now()
  WHERE id = v_user.id;

  INSERT INTO public.payment_requests (
    user_id, user_name, user_phone, type, amount,
    upi_id, bank_account, ifsc_code, account_holder, payment_method, status
  )
  VALUES (
    'FV-' || v_user.id::text,
    v_user.full_name,
    v_user.mobile,
    'withdrawal',
    p_amount,
    v_clean_upi,
    v_clean_acct,
    v_clean_ifsc,
    coalesce(v_clean_holder, v_user.full_name),
    coalesce(nullif(trim(p_payment_method), ''), CASE WHEN v_clean_acct IS NOT NULL THEN 'Bank Transfer' ELSE 'UPI' END),
    'pending'
  )
  RETURNING id INTO v_tx_id;

  INSERT INTO public.wallet_transactions (
    user_id, user_name, user_phone, type, amount,
    balance_before, balance_after, description, reference_id
  )
  VALUES (
    'FV-' || v_user.id::text,
    v_user.full_name,
    v_user.mobile,
    'withdrawal',
    -p_amount,
    v_cur_bal,
    v_new_bal,
    'Withdrawal Request Submitted',
    'withdrawal_req:' || v_tx_id::text
  );

  RETURN v_tx_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_own_pending_booking_atomic(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_own_pending_booking_atomic(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) TO authenticated;


-- --------------------------------------------------------------------
-- PART C: HARDEN `is_super_admin()` & COLUMN-LEVEL PROTECTION ON `public.fundora_users`
-- Blocks PostgREST `anon` and `authenticated` roles from reading `password_hash`
-- or directly updating financial/role/referral/hash columns even while legacy policies exist.
-- `is_active`, `is_blocked`, `is_deactivated`, `account_status`, and `admin_notes` are
-- revoked from `anon` while remaining protected for `authenticated` by the AAL2-enforced
-- `guard_user_sensitive_columns()` BEFORE UPDATE trigger (allowing Admins to toggle suspend/deactivate).
-- `service_role` (used by `mobile-auth-bridge`) and `SECURITY DEFINER` RPCs retain full access.
-- --------------------------------------------------------------------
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

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_users' AND c.relkind IN ('r', 'p')
  ) THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'password_hash'
    ) THEN
      REVOKE SELECT (password_hash) ON public.fundora_users FROM anon, authenticated;
      REVOKE UPDATE (password_hash) ON public.fundora_users FROM anon, authenticated;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'wallet_balance'
    ) THEN
      REVOKE UPDATE (wallet_balance) ON public.fundora_users FROM anon, authenticated;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'total_earning'
    ) THEN
      REVOKE UPDATE (total_earning) ON public.fundora_users FROM anon, authenticated;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'role'
    ) THEN
      REVOKE UPDATE (role) ON public.fundora_users FROM anon, authenticated;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'referred_by'
    ) THEN
      REVOKE UPDATE (referred_by) ON public.fundora_users FROM anon, authenticated;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_active'
    ) THEN
      REVOKE UPDATE (is_active) ON public.fundora_users FROM anon;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_blocked'
    ) THEN
      REVOKE UPDATE (is_blocked) ON public.fundora_users FROM anon;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_deactivated'
    ) THEN
      REVOKE UPDATE (is_deactivated) ON public.fundora_users FROM anon;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'account_status'
    ) THEN
      REVOKE UPDATE (account_status) ON public.fundora_users FROM anon;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'admin_notes'
    ) THEN
      REVOKE UPDATE (admin_notes) ON public.fundora_users FROM anon;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'users' AND c.relkind IN ('r', 'p', 'v')
  ) THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'
    ) THEN
      REVOKE SELECT (password_hash) ON public.users FROM anon, authenticated;
      REVOKE UPDATE (password_hash) ON public.users FROM anon, authenticated;
    END IF;
  END IF;
END
$$;


-- --------------------------------------------------------------------
-- PART D: PREFLIGHT AUDIT & STAGED REPLACEMENT FOR `Allow anon all on users`
-- --------------------------------------------------------------------
-- Preflight check 1 (read-only): Inspect unlinked users & policy presence before cutover.
SELECT
  count(*) AS total_users,
  count(*) FILTER (WHERE auth_user_id IS NOT NULL) AS linked_auth_users,
  count(*) FILTER (WHERE auth_user_id IS NULL) AS unlinked_legacy_users
FROM public.fundora_users;

SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('fundora_users', 'users');

-- STAGED CUTOVER BLOCK (COMMENTED FOR SAFE PHASED DEPLOYMENT):
-- Before uncommenting & executing this block:
--   1. Confirm Android APK (`com.aistudio.finvoyage.bktix`) authenticates users via
--      Edge Function `mobile-auth-bridge` and uses the returned Supabase Auth JWT for
--      all `fundora_users` profile reads/updates.
--   2. Confirm new user signups in the APK go through a server-side registration endpoint/RPC
--      (since removing `anon` INSERT stops raw unauthenticated `INSERT INTO fundora_users`).
--   3. Confirm `public.users` (if it is a SQL compatibility view) uses `security_invoker = true`
--      so view queries respect caller RLS instead of bypassing RLS as view owner.
/*
ALTER TABLE public.fundora_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon all on users" ON public.fundora_users;
DROP POLICY IF EXISTS "Admins manage all fundora_users" ON public.fundora_users;
DROP POLICY IF EXISTS "Users read own fundora_users" ON public.fundora_users;
DROP POLICY IF EXISTS "Users update own fundora_users safe" ON public.fundora_users;

CREATE POLICY "Admins manage all fundora_users"
  ON public.fundora_users
  FOR ALL
  TO authenticated
  USING (
    public.has_admin_permission('users')
    OR public.has_admin_permission('wallets')
    OR public.is_super_admin()
  )
  WITH CHECK (
    public.has_admin_permission('users')
    OR public.has_admin_permission('wallets')
    OR public.is_super_admin()
  );

CREATE POLICY "Users read own fundora_users"
  ON public.fundora_users
  FOR SELECT
  TO authenticated
  USING (auth_user_id = auth.uid());

CREATE POLICY "Users update own fundora_users safe"
  ON public.fundora_users
  FOR UPDATE
  TO authenticated
  USING (
    auth_user_id = auth.uid()
    AND coalesce(is_blocked, false) = false
    AND coalesce(is_deactivated, false) = false
    AND coalesce(is_active, true) = true
  )
  WITH CHECK (auth_user_id = auth.uid());

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'users' AND c.relkind = 'v'
  ) THEN
    ALTER VIEW public.users SET (security_invoker = true);
  END IF;
END
$$;
*/

NOTIFY pgrst, 'reload schema';

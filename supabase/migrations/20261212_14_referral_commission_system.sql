-- ============================================================================
-- FINVOYAGE MIGRATION 14 — REFERRAL COMMISSION MANAGEMENT SYSTEM
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
--
-- NON-DESTRUCTIVE & LIVE DATA SAFETY GUARANTEES:
--   1. Transaction-safe (BEGIN ... COMMIT), additive and idempotent.
--   2. NEVER resets or deletes existing `fundora_users`, `payment_requests`,
--      `wallet_transactions`, `referrals`, `app_settings`, or `admin_users`.
--   3. Preserves existing Super Admin (`a2163b72-9f0a-4352-9472-b574858e500e` /
--      `skimraiali786@gmail.com`), TOTP MFA, recovery, and all existing
--      `referral_code` / `referred_by` / `referred_by_user_id` relationships.
--   4. Commission rules enforced strictly on the server:
--      - Registration alone NEVER generates commission.
--      - Legacy users (`is_legacy_user = true` / `referred_by_user_id IS NULL`)
--        never generate artificial sponsor commissions.
--      - Only a referred user's FIRST successfully approved deposit qualifies.
--      - Rejected, pending, or unverified deposits NEVER credit commission.
--      - A referring user can earn commission from UNLIMITED referred users,
--        but at most ONE commission per referred user (`UNIQUE (referred_user_id)`
--        + advisory transaction lock + `wallet_transactions` idempotency key).
--      - Commission settings edits are strictly restricted to verified AAL2
--        Super Admin (`public.is_super_admin()`).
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
  IF to_regclass('public.payment_requests') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.payment_requests table does not exist.';
  END IF;
  IF to_regclass('public.wallet_transactions') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.wallet_transactions table does not exist.';
  END IF;
  IF to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users table does not exist.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 2: REFERRAL COMMISSION SETTINGS SINGLETON TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_commission_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_enabled boolean NOT NULL DEFAULT true,
  commission_amount numeric(14,2) NOT NULL DEFAULT 100 CHECK (commission_amount >= 0),
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed singleton settings row non-destructively from existing app_settings.referral_bonus if available
INSERT INTO public.referral_commission_settings (id, is_enabled, commission_amount, updated_by)
SELECT
  1,
  true,
  GREATEST(
    0,
    COALESCE(
      (SELECT referral_bonus FROM public.app_settings ORDER BY id ASC LIMIT 1),
      100
    )
  )::numeric(14,2),
  'system_migration_14'
WHERE NOT EXISTS (SELECT 1 FROM public.referral_commission_settings WHERE id = 1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.referral_commission_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.referral_commission_settings FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.referral_commission_settings FROM authenticated;
GRANT SELECT ON TABLE public.referral_commission_settings TO authenticated;

DROP POLICY IF EXISTS "Admins read referral commission settings" ON public.referral_commission_settings;
CREATE POLICY "Admins read referral commission settings"
  ON public.referral_commission_settings
  FOR SELECT
  TO authenticated
  USING (
    public.has_admin_permission('referrals')
    OR public.has_admin_permission('settings')
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS "Super admin manage referral commission settings" ON public.referral_commission_settings;
CREATE POLICY "Super admin manage referral commission settings"
  ON public.referral_commission_settings
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- Audited Super-Admin-only settings mutation RPC
CREATE OR REPLACE FUNCTION public.update_referral_commission_settings(
  p_is_enabled boolean,
  p_commission_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_email text := lower(trim(coalesce(auth.jwt() ->> 'email', 'super_admin')));
  v_clean_amount numeric(14,2);
  v_old_row public.referral_commission_settings%ROWTYPE;
  v_new_row public.referral_commission_settings%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only verified AAL2 Super Admin can edit referral commission settings.';
  END IF;

  IF p_commission_amount IS NULL OR p_commission_amount < 0 OR p_commission_amount > 1000000 THEN
    RAISE EXCEPTION 'Commission amount must be between ₹0 and ₹10,00,000.';
  END IF;

  v_clean_amount := round(p_commission_amount::numeric, 2);

  -- Ensure singleton row exists before locking
  INSERT INTO public.referral_commission_settings (id, is_enabled, commission_amount, updated_by)
  VALUES (1, coalesce(p_is_enabled, true), v_clean_amount, v_caller_email)
  ON CONFLICT (id) DO NOTHING;

  SELECT *
  INTO v_old_row
  FROM public.referral_commission_settings
  WHERE id = 1
  FOR UPDATE;

  UPDATE public.referral_commission_settings
  SET is_enabled = coalesce(p_is_enabled, true),
      commission_amount = v_clean_amount,
      updated_by = v_caller_email,
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_new_row;

  -- Keep legacy public.app_settings.referral_bonus aligned for APK compatibility
  IF to_regclass('public.app_settings') IS NOT NULL THEN
    UPDATE public.app_settings
    SET referral_bonus = v_clean_amount,
        updated_at = now()
    WHERE id = (SELECT id FROM public.app_settings ORDER BY id ASC LIMIT 1);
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
      'update_referral_commission_settings',
      'referrals',
      '1',
      format(
        'Referral commission settings updated (enabled=%s, amount=₹%s)',
        v_new_row.is_enabled::text,
        v_new_row.commission_amount::text
      ),
      jsonb_build_object(
        'is_enabled', v_old_row.is_enabled,
        'commission_amount', v_old_row.commission_amount
      ),
      jsonb_build_object(
        'is_enabled', v_new_row.is_enabled,
        'commission_amount', v_new_row.commission_amount
      ),
      'success'
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_new_row.id,
    'is_enabled', v_new_row.is_enabled,
    'commission_amount', v_new_row.commission_amount,
    'updated_by', v_new_row.updated_by,
    'updated_at', v_new_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_referral_commission_settings(boolean, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_referral_commission_settings(boolean, numeric) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SECTION 3: PERMANENT REFERRAL COMMISSIONS LEDGER TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id bigint NOT NULL REFERENCES public.fundora_users(id) ON DELETE RESTRICT,
  referred_user_id bigint NOT NULL REFERENCES public.fundora_users(id) ON DELETE RESTRICT,
  deposit_id uuid NOT NULL REFERENCES public.payment_requests(id) ON DELETE RESTRICT,
  deposit_amount numeric(14,2) NOT NULL CHECK (deposit_amount > 0),
  commission_amount numeric(14,2) NOT NULL CHECK (commission_amount >= 0),
  status text NOT NULL DEFAULT 'credited' CHECK (status IN ('credited', 'reversed')),
  wallet_transaction_id uuid REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
  approved_by text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_referral_commissions_referred_user UNIQUE (referred_user_id),
  CONSTRAINT uq_referral_commissions_deposit UNIQUE (deposit_id),
  CONSTRAINT chk_referral_commissions_no_self CHECK (referrer_user_id <> referred_user_id)
);

CREATE INDEX IF NOT EXISTS idx_referral_commissions_referrer_user_id
  ON public.referral_commissions(referrer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_referral_commissions_created_at
  ON public.referral_commissions(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_referral_commissions_status
  ON public.referral_commissions(status);

ALTER TABLE public.referral_commissions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.referral_commissions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.referral_commissions FROM authenticated;
GRANT SELECT ON TABLE public.referral_commissions TO authenticated;

DROP POLICY IF EXISTS "Admins read referral_commissions" ON public.referral_commissions;
CREATE POLICY "Admins read referral_commissions"
  ON public.referral_commissions
  FOR SELECT
  TO authenticated
  USING (
    public.has_admin_permission('referrals')
    OR public.has_admin_permission('payments')
    OR public.has_admin_permission('wallets')
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS "Users read own earned referral_commissions" ON public.referral_commissions;
CREATE POLICY "Users read own earned referral_commissions"
  ON public.referral_commissions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND fu.id = referral_commissions.referrer_user_id
    )
  );

-- ----------------------------------------------------------------------------
-- SECTION 4: ATOMIC DEPOSIT APPROVAL WITH FIRST-DEPOSIT REFERRAL COMMISSION
-- ----------------------------------------------------------------------------
-- Preserves exact 3-arg signature `(uuid, text, text) RETURNS void` used by
-- AdminDashboard / PaymentsDepositsSection and Migration 01/08/10.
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
  v_referred_user public.fundora_users%ROWTYPE;
  v_referrer public.fundora_users%ROWTYPE;
  v_cur_bal numeric;
  v_new_bal numeric;
  v_ref_cur_bal numeric;
  v_ref_new_bal numeric;
  v_admin_actor text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), nullif(trim(p_admin_email), ''), 'admin');
  v_clean_note text := coalesce(nullif(trim(p_note), ''), 'Deposit Approved');
  v_has_prior_approved_deposit boolean := false;
  v_settings public.referral_commission_settings%ROWTYPE;
  v_comm_id uuid := NULL;
  v_wallet_tx_id uuid := NULL;
  v_comm_desc text;
  v_comm_ref text;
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
  IF v_tx.amount IS NULL OR v_tx.amount <= 0 THEN
    RAISE EXCEPTION 'Invalid deposit amount (%). Amount must be positive.', v_tx.amount;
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

  SELECT *
  INTO v_referred_user
  FROM public.fundora_users
  WHERE id::text = regexp_replace(v_tx.user_id, '^FV-', '', 'i')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account (%) not found in public.fundora_users.', v_tx.user_id;
  END IF;

  -- Check BEFORE updating v_tx if the referred user already has any earlier approved deposit
  v_has_prior_approved_deposit := EXISTS (
    SELECT 1
    FROM public.payment_requests pr
    WHERE pr.id <> p_tx_id
      AND pr.type = 'deposit'
      AND pr.status = 'approved'
      AND (
        pr.user_id = v_referred_user.id::text
        OR pr.user_id = ('FV-' || v_referred_user.id::text)
      )
  );

  v_cur_bal := coalesce(v_referred_user.wallet_balance, 0);
  v_new_bal := v_cur_bal + v_tx.amount;

  PERFORM set_config('finvoyage.trusted_rpc', '1', true);

  UPDATE public.payment_requests
  SET status = 'approved',
      admin_notes = p_note,
      verified_by = v_admin_actor,
      verified_at = now(),
      processed_at = now(),
      updated_at = now()
  WHERE id = p_tx_id;

  UPDATE public.fundora_users
  SET wallet_balance = v_new_bal,
      updated_at = now()
  WHERE id = v_referred_user.id;

  INSERT INTO public.wallet_transactions(
    user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
  )
  VALUES (
    v_tx.user_id,
    coalesce(v_tx.user_name, v_referred_user.full_name),
    coalesce(v_tx.user_phone, v_referred_user.mobile),
    'deposit',
    v_tx.amount,
    v_cur_bal,
    v_new_bal,
    v_clean_note,
    'deposit:' || p_tx_id::text,
    v_admin_actor
  );

  -- --------------------------------------------------------------------------
  -- ATOMIC REFERRAL COMMISSION CREDIT (STRICT FIRST-APPROVED-DEPOSIT ONLY)
  -- --------------------------------------------------------------------------
  IF coalesce(v_referred_user.is_root_user, false) = false
     AND coalesce(v_referred_user.is_legacy_user, false) = false
     AND v_referred_user.referred_by_user_id IS NOT NULL
     AND v_referred_user.referred_by_user_id <> v_referred_user.id
     AND v_has_prior_approved_deposit = false THEN

    -- Serialize concurrent deposit approvals for the same referred user
    PERFORM pg_advisory_xact_lock(74001, v_referred_user.id);

    SELECT *
    INTO v_settings
    FROM public.referral_commission_settings
    WHERE id = 1;

    IF FOUND
       AND coalesce(v_settings.is_enabled, false) = true
       AND coalesce(v_settings.commission_amount, 0) > 0
       AND NOT EXISTS (
         SELECT 1
         FROM public.referral_commissions rc
         WHERE rc.referred_user_id = v_referred_user.id
       ) THEN

      SELECT *
      INTO v_referrer
      FROM public.fundora_users fu
      WHERE fu.id = v_referred_user.referred_by_user_id
      FOR UPDATE;

      IF FOUND
         AND coalesce(v_referrer.is_active, true) = true
         AND coalesce(v_referrer.is_blocked, false) = false
         AND coalesce(v_referrer.is_deactivated, false) = false
         AND coalesce(v_referrer.referral_status, 'active') = 'active' THEN

        v_comm_ref := 'referral_comm:' || v_referred_user.id::text;

        IF NOT EXISTS (
          SELECT 1
          FROM public.wallet_transactions wt
          WHERE wt.reference_id = v_comm_ref
            AND wt.type = 'referral'
        ) THEN
          INSERT INTO public.referral_commissions (
            referrer_user_id,
            referred_user_id,
            deposit_id,
            deposit_amount,
            commission_amount,
            status,
            approved_by,
            notes
          )
          VALUES (
            v_referrer.id,
            v_referred_user.id,
            p_tx_id,
            v_tx.amount,
            v_settings.commission_amount,
            'credited',
            v_admin_actor,
            'Automatic first approved deposit referral commission'
          )
          ON CONFLICT (referred_user_id) DO NOTHING
          RETURNING id INTO v_comm_id;

          -- Only credit wallet & wallet_transactions if this transaction won the unique commission insert
          IF v_comm_id IS NOT NULL THEN
            v_ref_cur_bal := coalesce(v_referrer.wallet_balance, 0);
            v_ref_new_bal := v_ref_cur_bal + v_settings.commission_amount;
            v_comm_desc := format(
              'Referral Commission: First deposit approved for %s (FV-%s)',
              coalesce(nullif(trim(v_referred_user.full_name), ''), 'User'),
              v_referred_user.id::text
            );

            UPDATE public.fundora_users
            SET wallet_balance = v_ref_new_bal,
                updated_at = now()
            WHERE id = v_referrer.id;

            INSERT INTO public.wallet_transactions(
              user_id, user_name, user_phone, type, amount, balance_before, balance_after, description, reference_id, admin_email
            )
            VALUES (
              v_referrer.id::text,
              v_referrer.full_name,
              v_referrer.mobile,
              'referral',
              v_settings.commission_amount,
              v_ref_cur_bal,
              v_ref_new_bal,
              v_comm_desc,
              v_comm_ref,
              v_admin_actor
            )
            RETURNING id INTO v_wallet_tx_id;

            UPDATE public.referral_commissions
            SET wallet_transaction_id = v_wallet_tx_id
            WHERE id = v_comm_id;

            -- Keep public.referrals summary ledger synced safely without requiring unique index assumptions
            IF to_regclass('public.referrals') IS NOT NULL THEN
              UPDATE public.referrals
              SET reward_amount = v_settings.commission_amount,
                  status = 'paid',
                  paid_at = now()
              WHERE referred_user_id IN ('FV-' || v_referred_user.id::text, v_referred_user.id::text);

              IF NOT FOUND THEN
                INSERT INTO public.referrals (
                  referrer_id,
                  referrer_name,
                  referrer_phone,
                  referred_user_id,
                  referred_user_name,
                  referred_user_phone,
                  reward_amount,
                  status,
                  paid_at
                )
                VALUES (
                  'FV-' || v_referrer.id::text,
                  v_referrer.full_name,
                  v_referrer.mobile,
                  'FV-' || v_referred_user.id::text,
                  v_referred_user.full_name,
                  v_referred_user.mobile,
                  v_settings.commission_amount,
                  'paid',
                  now()
                );
              END IF;
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_deposit_atomic(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_deposit_atomic(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 5: ADMIN REFERRAL COMMISSION SUMMARY & HISTORY RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_referral_commission_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.referral_commission_settings%ROWTYPE;
  v_total_paid numeric := 0;
  v_total_successful bigint := 0;
  v_pending_referred_users bigint := 0;
  v_pending_deposit_reviews bigint := 0;
  v_effective_pending_amount numeric := 0;
BEGIN
  IF NOT (
    public.has_admin_permission('referrals')
    OR public.has_admin_permission('settings')
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'Permission denied: Referrals permission required.';
  END IF;

  SELECT * INTO v_settings FROM public.referral_commission_settings WHERE id = 1;

  SELECT
    coalesce(sum(rc.commission_amount) FILTER (WHERE rc.status = 'credited'), 0),
    count(*) FILTER (WHERE rc.status = 'credited')
  INTO v_total_paid, v_total_successful
  FROM public.referral_commissions rc;

  -- Referred non-root, non-legacy users with an active sponsor who have NOT yet completed their first approved deposit
  SELECT
    count(*),
    count(*) FILTER (
      WHERE EXISTS (
        SELECT 1
        FROM public.payment_requests pr_p
        WHERE pr_p.type = 'deposit'
          AND pr_p.status = 'pending'
          AND (pr_p.user_id = fu.id::text OR pr_p.user_id = ('FV-' || fu.id::text))
      )
    )
  INTO v_pending_referred_users, v_pending_deposit_reviews
  FROM public.fundora_users fu
  JOIN public.fundora_users sp ON sp.id = fu.referred_by_user_id
  WHERE coalesce(fu.is_root_user, false) = false
    AND coalesce(fu.is_legacy_user, false) = false
    AND fu.referred_by_user_id IS NOT NULL
    AND fu.referred_by_user_id <> fu.id
    AND coalesce(sp.is_active, true) = true
    AND coalesce(sp.is_blocked, false) = false
    AND coalesce(sp.is_deactivated, false) = false
    AND coalesce(sp.referral_status, 'active') = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM public.referral_commissions rc WHERE rc.referred_user_id = fu.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.payment_requests pr_ok
      WHERE pr_ok.type = 'deposit'
        AND pr_ok.status = 'approved'
        AND (pr_ok.user_id = fu.id::text OR pr_ok.user_id = ('FV-' || fu.id::text))
    );

  IF coalesce(v_settings.is_enabled, false) = true AND coalesce(v_settings.commission_amount, 0) > 0 THEN
    v_effective_pending_amount := v_pending_referred_users * v_settings.commission_amount;
  ELSE
    v_effective_pending_amount := 0;
  END IF;

  RETURN jsonb_build_object(
    'is_enabled', coalesce(v_settings.is_enabled, true),
    'commission_amount', coalesce(v_settings.commission_amount, 100),
    'updated_by', v_settings.updated_by,
    'updated_at', v_settings.updated_at,
    'total_commission_paid', v_total_paid,
    'total_successful_rewards', v_total_successful,
    'pending_referred_users', v_pending_referred_users,
    'pending_deposit_reviews', v_pending_deposit_reviews,
    'total_pending_rewards', v_effective_pending_amount
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_referral_commission_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_referral_commission_summary() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_admin_referral_commission_history()
RETURNS TABLE (
  id uuid,
  referrer_user_id bigint,
  referrer_name text,
  referrer_referral_id text,
  referred_user_id bigint,
  referred_user_name text,
  referred_user_code text,
  deposit_id uuid,
  first_approved_deposit_amount numeric,
  commission_amount numeric,
  deposit_verification_status text,
  commission_status text,
  approved_by text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (
    public.has_admin_permission('referrals')
    OR public.has_admin_permission('payments')
    OR public.has_admin_permission('wallets')
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'Permission denied: Referrals or Payments permission required.';
  END IF;

  RETURN QUERY
  SELECT
    rc.id,
    rc.referrer_user_id,
    coalesce(nullif(trim(ref_u.full_name), ''), 'User FV-' || rc.referrer_user_id::text) AS referrer_name,
    coalesce(nullif(upper(trim(ref_u.referral_code)), ''), 'FV-' || rc.referrer_user_id::text) AS referrer_referral_id,
    rc.referred_user_id,
    coalesce(nullif(trim(rec_u.full_name), ''), 'User FV-' || rc.referred_user_id::text) AS referred_user_name,
    coalesce(nullif(upper(trim(rec_u.referral_code)), ''), 'FV-' || rc.referred_user_id::text) AS referred_user_code,
    rc.deposit_id,
    rc.deposit_amount AS first_approved_deposit_amount,
    rc.commission_amount,
    coalesce(pr.status, 'approved') AS deposit_verification_status,
    rc.status AS commission_status,
    rc.approved_by,
    rc.created_at
  FROM public.referral_commissions rc
  LEFT JOIN public.fundora_users ref_u ON ref_u.id = rc.referrer_user_id
  LEFT JOIN public.fundora_users rec_u ON rec_u.id = rc.referred_user_id
  LEFT JOIN public.payment_requests pr ON pr.id = rc.deposit_id
  ORDER BY rc.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_referral_commission_history() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_referral_commission_history() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SECTION 6: USER DASHBOARD RPC (STRICTLY auth.uid()-SCOPED, PRIVACY-SAFE)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_referral_commission_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_me public.fundora_users%ROWTYPE;
  v_settings public.referral_commission_settings%ROWTYPE;
  v_total_referred integer := 0;
  v_successful_rewards integer := 0;
  v_total_earned numeric := 0;
  v_pending_count integer := 0;
  v_pending_rewards numeric := 0;
  v_history jsonb := '[]'::jsonb;
  v_active_comm numeric := 100;
  v_comm_enabled boolean := true;
  v_can_referrer_earn boolean := true;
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

  SELECT * INTO v_settings FROM public.referral_commission_settings WHERE id = 1;
  v_comm_enabled := coalesce(v_settings.is_enabled, true);
  v_active_comm := coalesce(v_settings.commission_amount, 100);
  v_can_referrer_earn := (
    coalesce(v_me.is_active, true) = true
    AND coalesce(v_me.is_blocked, false) = false
    AND coalesce(v_me.is_deactivated, false) = false
    AND coalesce(v_me.referral_status, 'active') = 'active'
    AND v_comm_enabled = true
    AND v_active_comm > 0
  );

  SELECT
    count(*)::integer,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'referred_user_name', coalesce(nullif(trim(d.full_name), ''), 'FINVOYAGE Member'),
          'referred_user_referral_id', coalesce(nullif(upper(trim(d.referral_code)), ''), 'FV-' || d.id::text),
          'joined_at', d.created_at,
          'first_deposit_status', CASE
            WHEN rc.id IS NOT NULL OR EXISTS (
              SELECT 1 FROM public.payment_requests pr_a
              WHERE pr_a.type = 'deposit'
                AND pr_a.status = 'approved'
                AND (pr_a.user_id = d.id::text OR pr_a.user_id = ('FV-' || d.id::text))
            ) THEN 'approved'
            WHEN EXISTS (
              SELECT 1 FROM public.payment_requests pr_p
              WHERE pr_p.type = 'deposit'
                AND pr_p.status = 'pending'
                AND (pr_p.user_id = d.id::text OR pr_p.user_id = ('FV-' || d.id::text))
            ) THEN 'pending_review'
            ELSE 'awaiting_deposit'
          END,
          'commission_amount', CASE
            WHEN rc.id IS NOT NULL AND rc.status = 'credited' THEN rc.commission_amount
            WHEN v_can_referrer_earn
                 AND coalesce(d.is_legacy_user, false) = false
                 AND NOT EXISTS (
                   SELECT 1 FROM public.payment_requests pr_a
                   WHERE pr_a.type = 'deposit'
                     AND pr_a.status = 'approved'
                     AND (pr_a.user_id = d.id::text OR pr_a.user_id = ('FV-' || d.id::text))
                 ) THEN v_active_comm
            ELSE 0
          END,
          'commission_status', CASE
            WHEN rc.id IS NOT NULL AND rc.status = 'credited' THEN 'credited'
            WHEN rc.id IS NOT NULL AND rc.status = 'reversed' THEN 'reversed'
            WHEN EXISTS (
              SELECT 1 FROM public.payment_requests pr_a
              WHERE pr_a.type = 'deposit'
                AND pr_a.status = 'approved'
                AND (pr_a.user_id = d.id::text OR pr_a.user_id = ('FV-' || d.id::text))
            ) THEN 'not_eligible'
            WHEN NOT v_can_referrer_earn THEN 'disabled'
            ELSE 'pending'
          END,
          'commission_date', rc.created_at
        )
        ORDER BY coalesce(rc.created_at, d.created_at) DESC NULLS LAST, d.id DESC
      ),
      '[]'::jsonb
    )
  INTO v_total_referred, v_history
  FROM public.fundora_users d
  LEFT JOIN public.referral_commissions rc ON rc.referred_user_id = d.id
  WHERE d.referred_by_user_id = v_me.id;

  SELECT
    count(*) FILTER (WHERE rc.status = 'credited')::integer,
    coalesce(sum(rc.commission_amount) FILTER (WHERE rc.status = 'credited'), 0)
  INTO v_successful_rewards, v_total_earned
  FROM public.referral_commissions rc
  WHERE rc.referrer_user_id = v_me.id;

  SELECT count(*)::integer
  INTO v_pending_count
  FROM public.fundora_users d
  WHERE d.referred_by_user_id = v_me.id
    AND coalesce(d.is_legacy_user, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM public.referral_commissions rc WHERE rc.referred_user_id = d.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.payment_requests pr_a
      WHERE pr_a.type = 'deposit'
        AND pr_a.status = 'approved'
        AND (pr_a.user_id = d.id::text OR pr_a.user_id = ('FV-' || d.id::text))
    );

  IF v_can_referrer_earn THEN
    v_pending_rewards := v_pending_count * v_active_comm;
  ELSE
    v_pending_rewards := 0;
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_me.id,
    'full_name', coalesce(nullif(trim(v_me.full_name), ''), 'FINVOYAGE Member'),
    'my_referral_id', coalesce(nullif(upper(trim(v_me.referral_code)), ''), 'FV-' || v_me.id::text),
    'referral_status', coalesce(v_me.referral_status, 'active'),
    'commission_enabled', v_comm_enabled,
    'active_commission_amount', v_active_comm,
    'total_referred_users', v_total_referred,
    'pending_referred_users', v_pending_count,
    'pending_referral_rewards', v_pending_rewards,
    'successful_referral_rewards', v_successful_rewards,
    'total_earned_commission', v_total_earned,
    'history', v_history
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_referral_commission_dashboard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_referral_commission_dashboard() TO authenticated;

-- Reload PostgREST schema cache so new tables & RPCs are immediately queryable
NOTIFY pgrst, 'reload schema';

COMMIT;

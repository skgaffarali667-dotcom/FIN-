-- ============================================================================
-- FINVOYAGE MIGRATION 02 — MANDATORY REFERRAL REGISTRATION & REFERRAL LEDGER
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. REVIEW ONLY.
-- LIVE DATA SAFETY :
--   - Preserves ALL 51 existing user accounts in public.fundora_users verbatim.
--   - Never resets passwords, IDs, mobile numbers, total_earning, wallet_balance,
--     or existing referred_by history.
--   - Enforcement applies strictly to NEW user inserts (BEFORE INSERT).
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'fundora_users' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referral_code text;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referred_by text;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_fundora_users_referral_code_upper
      ON public.fundora_users(upper(trim(referral_code)))
      WHERE referral_code IS NOT NULL AND length(trim(referral_code)) > 0;

    CREATE INDEX IF NOT EXISTS idx_fundora_users_referred_by
      ON public.fundora_users(referred_by)
      WHERE referred_by IS NOT NULL;
  END IF;
END
$$;

-- Table tracking referral conversions & reward payout status
CREATE TABLE IF NOT EXISTS public.referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id text NOT NULL,
  referrer_name text,
  referrer_phone text,
  referred_user_id text NOT NULL UNIQUE,
  referred_user_name text,
  referred_user_phone text,
  reward_amount numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referrer_name text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referrer_phone text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referred_user_name text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referred_user_phone text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS paid_at timestamptz;

ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own referrals" ON public.referrals;
DROP POLICY IF EXISTS "Admin manage referrals" ON public.referrals;

-- Maps authenticated user via fundora_users.auth_user_id (NOT raw UUID == bigint id)
CREATE POLICY "Users read own referrals"
  ON public.referrals
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND (
          referrals.referrer_id IN (fu.id::text, 'FV-' || fu.id::text, coalesce(fu.referral_code, ''), coalesce(fu.mobile, ''))
          OR referrals.referred_user_id IN (fu.id::text, 'FV-' || fu.id::text)
        )
    )
  );

-- Restricted strictly to referrals permission or Super Admin
CREATE POLICY "Admin manage referrals"
  ON public.referrals
  FOR ALL
  TO authenticated
  USING (public.has_admin_permission('referrals') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('referrals') OR public.is_super_admin());


-- Resolves a submitted referral code (explicit code OR normalized 10-digit mobile / FV-<id>)
-- against existing active non-blocked, non-deactivated accounts in public.fundora_users
CREATE OR REPLACE FUNCTION public.resolve_valid_referrer(p_referral_code text)
RETURNS TABLE (
  referrer_user_id bigint,
  referrer_mobile text,
  referrer_name text,
  canonical_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH input_clean AS (
    SELECT
      nullif(upper(trim(coalesce(p_referral_code, ''))), '') AS raw_upper,
      regexp_replace(trim(coalesce(p_referral_code, '')), '\D', '', 'g') AS digits_only
  )
  SELECT
    fu.id,
    fu.mobile,
    fu.full_name,
    coalesce(nullif(upper(trim(fu.referral_code)), ''), 'FV-' || fu.id::text) AS canonical_code
  FROM public.fundora_users fu, input_clean ic
  WHERE ic.raw_upper IS NOT NULL
    AND coalesce(fu.is_active, true) = true
    AND coalesce(fu.is_blocked, false) = false
    AND coalesce(fu.is_deactivated, false) = false
    AND (
      (fu.referral_code IS NOT NULL AND upper(trim(fu.referral_code)) = ic.raw_upper)
      OR ('FV-' || fu.id::text) = ic.raw_upper
      OR (
        length(ic.digits_only) >= 10
        AND regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g') <> ''
        AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\D', '', 'g'), 10) = right(ic.digits_only, 10)
      )
    )
  ORDER BY (upper(trim(coalesce(fu.referral_code, ''))) = ic.raw_upper) DESC, fu.id ASC
  LIMIT 1;
$$;

-- Trigger blocking NEW user inserts without a valid active referrer; preserves all existing users!
CREATE OR REPLACE FUNCTION public.fn_fundora_users_enforce_new_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref_input text := nullif(trim(coalesce(NEW.referred_by, '')), '');
  v_referrer record;
  v_new_digits text := regexp_replace(trim(coalesce(NEW.mobile, '')), '\D', '', 'g');
  v_ref_digits text;
BEGIN
  IF v_ref_input IS NULL THEN
    RAISE EXCEPTION 'Referral code is mandatory for new account registration.';
  END IF;

  SELECT * INTO v_referrer FROM public.resolve_valid_referrer(v_ref_input);
  IF NOT FOUND OR v_referrer.referrer_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or inactive referral code "%". A valid referrer from an existing active account is required.', v_ref_input;
  END IF;

  v_ref_digits := regexp_replace(trim(coalesce(v_referrer.referrer_mobile, '')), '\D', '', 'g');
  IF length(v_new_digits) >= 10 AND length(v_ref_digits) >= 10
     AND right(v_new_digits, 10) = right(v_ref_digits, 10) THEN
    RAISE EXCEPTION 'Self-referral is not allowed.';
  END IF;

  NEW.referred_by := v_referrer.canonical_code;

  IF NEW.referral_code IS NULL OR length(trim(NEW.referral_code)) = 0 THEN
    NEW.referral_code := 'FV' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  ELSE
    NEW.referral_code := upper(trim(NEW.referral_code));
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fundora_users_enforce_new_referral ON public.fundora_users;
CREATE TRIGGER trg_fundora_users_enforce_new_referral
  BEFORE INSERT ON public.fundora_users
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_fundora_users_enforce_new_referral();

REVOKE ALL ON FUNCTION public.resolve_valid_referrer(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_valid_referrer(text) TO anon, authenticated, service_role;

-- ============================================================================
-- FINVOYAGE MIGRATION 04 — STAGE 2 STRICT RLS & HISTORICAL RECONCILIATION AUDIT
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. MANUAL REVIEW ONLY.
-- PURPOSE:
--   Part A : Pre-cutover readiness check (SELECT-only) verifying auth_user_id
--            backfill coverage on public.fundora_users before tightening RLS.
--   Part B : Stage 2 strict RLS cutover for public.fundora_users,
--            public.fundora_bookings, public.fundora_winners, and
--            public.fundora_withdrawals. Apply ONLY AFTER Android APK links
--            Supabase Auth UIDs to fundora_users.auth_user_id.
--   Part C : Read-only audit queries & commented manual-only reconciliation
--            templates for:
--              1) Seat #1's 9 historical confirmed bookings
--              2) 3 shared UTR bookings (IDs 1-3)
--              3) 22 proof-less historical confirmed bookings
-- ============================================================================

-- --------------------------------------------------------------------
-- PART A: READ-ONLY PRE-CUTOVER AUTH LINKAGE AUDIT (SELECT ONLY)
-- --------------------------------------------------------------------
SELECT
  count(*) AS total_users,
  count(*) FILTER (WHERE auth_user_id IS NOT NULL) AS linked_auth_users,
  count(*) FILTER (WHERE auth_user_id IS NULL) AS unlinked_legacy_users
FROM public.fundora_users;

-- --------------------------------------------------------------------
-- PART B: STAGE 2 STRICT RLS POLICIES (COMMENTED UNTIL APK AUTH CUTOVER)
-- IMPORTANT: Uncomment ONLY AFTER unlinked_legacy_users = 0 OR legacy
--            APK custom-auth login has been migrated to Supabase Auth.
-- --------------------------------------------------------------------
/*
ALTER TABLE public.fundora_users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage all fundora_users" ON public.fundora_users;
DROP POLICY IF EXISTS "Users read own fundora_users" ON public.fundora_users;
DROP POLICY IF EXISTS "Users update own fundora_users safe" ON public.fundora_users;

CREATE POLICY "Admins manage all fundora_users" ON public.fundora_users
  FOR ALL TO authenticated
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

CREATE POLICY "Users read own fundora_users" ON public.fundora_users
  FOR SELECT TO authenticated
  USING (auth_user_id = auth.uid());

CREATE POLICY "Users update own fundora_users safe" ON public.fundora_users
  FOR UPDATE TO authenticated
  USING (auth_user_id = auth.uid())
  WITH CHECK (auth_user_id = auth.uid());


ALTER TABLE public.fundora_bookings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage fundora_bookings" ON public.fundora_bookings;
DROP POLICY IF EXISTS "Public availability via RPC only" ON public.fundora_bookings;
DROP POLICY IF EXISTS "Users read own fundora_bookings" ON public.fundora_bookings;

CREATE POLICY "Admins manage fundora_bookings" ON public.fundora_bookings
  FOR ALL TO authenticated
  USING (
    public.has_admin_permission('bookings')
    OR public.has_admin_permission('payments')
    OR public.is_super_admin()
  )
  WITH CHECK (
    public.has_admin_permission('bookings')
    OR public.has_admin_permission('payments')
    OR public.is_super_admin()
  );

-- Note: Direct booking creation by users must go through public.submit_booking_payment_atomic()
CREATE POLICY "Users read own fundora_bookings" ON public.fundora_bookings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND (
          fundora_bookings.customer_id IN (fu.id::text, 'FV-' || fu.id::text)
          OR (
            length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
            AND right(regexp_replace(coalesce(fundora_bookings.user_mobile, ''), '\D', '', 'g'), 10)
              = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
          )
        )
    )
  );


ALTER TABLE public.fundora_withdrawals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage fundora_withdrawals" ON public.fundora_withdrawals;
DROP POLICY IF EXISTS "Users read own fundora_withdrawals" ON public.fundora_withdrawals;

CREATE POLICY "Admins manage fundora_withdrawals" ON public.fundora_withdrawals
  FOR ALL TO authenticated
  USING (public.has_admin_permission('withdrawals') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('withdrawals') OR public.is_super_admin());

CREATE POLICY "Users read own fundora_withdrawals" ON public.fundora_withdrawals
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
        AND right(regexp_replace(coalesce(fundora_withdrawals.user_mobile, ''), '\D', '', 'g'), 10)
          = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
    )
  );


ALTER TABLE public.fundora_winners ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read published winners" ON public.fundora_winners;
DROP POLICY IF EXISTS "Admins manage winners" ON public.fundora_winners;

CREATE POLICY "Public read published winners" ON public.fundora_winners
  FOR SELECT TO anon, authenticated
  USING (coalesce(is_published, true) = true OR public.is_admin());

CREATE POLICY "Admins manage winners" ON public.fundora_winners
  FOR ALL TO authenticated
  USING (public.has_admin_permission('winners') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('winners') OR public.is_super_admin());
*/


-- --------------------------------------------------------------------
-- PART C: HISTORICAL DATA DIAGNOSTICS & MANUAL RECONCILIATION TEMPLATES
-- --------------------------------------------------------------------
-- 1. Inspect Seat #1 duplicate confirmed bookings (9 historical records):
SELECT id, seat_number, user_name, user_mobile, customer_id, amount, utr_number, status, created_at
FROM public.fundora_bookings
WHERE seat_number = 1 AND lower(coalesce(status, '')) IN ('confirmed', 'approved')
ORDER BY created_at ASC, id ASC;

-- 2. Inspect duplicate / shared UTR records across active/confirmed bookings (incl. IDs 1-3):
SELECT
  upper(regexp_replace(trim(coalesce(utr_number, '')), '\s+', '', 'g')) AS norm_utr,
  count(*) AS row_count,
  array_agg(id ORDER BY id ASC) AS booking_ids,
  array_agg(seat_number ORDER BY id ASC) AS seat_numbers
FROM public.fundora_bookings
WHERE lower(coalesce(status, '')) IN ('confirmed', 'approved', 'pending')
  AND length(trim(coalesce(utr_number, ''))) > 0
GROUP BY 1
HAVING count(*) > 1;

-- 3. Inspect confirmed bookings missing payment proof images:
SELECT id, seat_number, user_name, user_mobile, utr_number, status, payment_submitted_at, created_at
FROM public.fundora_bookings
WHERE lower(coalesce(status, '')) IN ('confirmed', 'approved')
  AND (proof_image_base64 IS NULL OR length(trim(proof_image_base64)) = 0)
ORDER BY seat_number ASC, id ASC;

-- 4. MANUAL RECONCILIATION TEMPLATE (DO NOT RUN WITHOUT BANK STATEMENT AUDIT):
--    To release an erroneous historical duplicate booking via audited RPC instead of raw DELETE:
--    SELECT public.verify_booking_payment_atomic('<BOOKING_ID>', 'release', '<SUPER_ADMIN_EMAIL>', 'Manual reconciliation after bank statement review');

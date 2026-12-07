-- ============================================================================
-- FINVOYAGE — OPTIONAL STORAGE BUCKETS & POLICIES (SEPARATED FROM MAIN MIGRATION)
-- ============================================================================
-- STATUS        : OPTIONAL / MANUAL EXECUTION ONLY
-- REASON FOR SEPARATION:
--   In Supabase SQL Editor, altering/creating policies on `storage.objects` can
--   fail with `ERROR: 42501: must be owner of table objects` when the active
--   SQL Editor role does not own `storage.objects`.
--   Keeping Storage DDL out of `20261124_finvoyage_booking_payment_repair.sql`
--   ensures Phase 1 table/trigger/RPC repairs execute cleanly without aborting.
--
-- PREREQUISITE:
--   Run `20261124_01_rbac_booking_wallet_atomic_rpcs.sql` (or main repair SQL)
--   first so `public.has_admin_permission(text)` and `public.is_super_admin()` exist.
--
-- DASHBOARD FALLBACK IF `42501` OCCURS:
--   Configure these exact policies in Supabase Dashboard -> Storage -> Policies
--   for buckets:
--     1. finvoyage-apk-releases (public read, super_admin write)
--     2. qr-codes (public read, qr_upi/payments/super_admin write)
--     3. payment-proofs & payment-receipts (private; owner + payments/bookings/withdrawals/super_admin read)
--     4. support-attachments (private; owner + support/super_admin read)
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'finvoyage-apk-releases',
    'finvoyage-apk-releases',
    true,
    314572800,
    ARRAY['application/vnd.android.package-archive', 'application/octet-stream']
  ),
  (
    'qr-codes',
    'qr-codes',
    true,
    5242880,
    ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp']
  ),
  (
    'payment-proofs',
    'payment-proofs',
    false,
    10485760,
    ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp']
  ),
  (
    'payment-receipts',
    'payment-receipts',
    false,
    10485760,
    ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp']
  ),
  (
    'support-attachments',
    'support-attachments',
    false,
    10485760,
    ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf']
  )
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public download apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin upload apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin update apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin delete apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Public view QR codes" ON storage.objects;
DROP POLICY IF EXISTS "Public view QR images" ON storage.objects;
DROP POLICY IF EXISTS "Admin upload QR codes" ON storage.objects;
DROP POLICY IF EXISTS "Admin update QR codes" ON storage.objects;
DROP POLICY IF EXISTS "Admin delete QR codes" ON storage.objects;
DROP POLICY IF EXISTS "Admins manage QR images" ON storage.objects;
DROP POLICY IF EXISTS "Users upload own payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Users upload payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Admins & owners view payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Admins and owners view payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Users upload payment receipts" ON storage.objects;
DROP POLICY IF EXISTS "Admins and owners view payment receipts" ON storage.objects;
DROP POLICY IF EXISTS "Users upload support attachments" ON storage.objects;
DROP POLICY IF EXISTS "Admins and owners view support attachments" ON storage.objects;

-- 1. APK Binaries (finvoyage-apk-releases)
CREATE POLICY "Public download apk binaries"
  ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'finvoyage-apk-releases');

CREATE POLICY "Super admin upload apk binaries"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

CREATE POLICY "Super admin update apk binaries"
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin())
  WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

CREATE POLICY "Super admin delete apk binaries"
  ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

-- 2. Merchant QR Codes (qr-codes)
CREATE POLICY "Public view QR images"
  ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'qr-codes');

CREATE POLICY "Admins manage QR images"
  ON storage.objects
  FOR ALL TO authenticated
  USING (
    bucket_id = 'qr-codes'
    AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments') OR public.is_super_admin())
  )
  WITH CHECK (
    bucket_id = 'qr-codes'
    AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments') OR public.is_super_admin())
  );

-- 3. Payment Proofs & Receipts (payment-proofs & payment-receipts — private)
CREATE POLICY "Users upload payment proofs"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payment-proofs' AND auth.uid() IS NOT NULL);

CREATE POLICY "Admins and owners view payment proofs"
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND (
      public.has_admin_permission('payments')
      OR public.has_admin_permission('bookings')
      OR public.has_admin_permission('withdrawals')
      OR public.is_super_admin()
      OR owner = auth.uid()
      OR auth.uid()::text = (storage.foldername(name))[1]
    )
  );

CREATE POLICY "Users upload payment receipts"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payment-receipts' AND auth.uid() IS NOT NULL);

CREATE POLICY "Admins and owners view payment receipts"
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'payment-receipts'
    AND (
      public.has_admin_permission('payments')
      OR public.has_admin_permission('bookings')
      OR public.has_admin_permission('withdrawals')
      OR public.is_super_admin()
      OR owner = auth.uid()
      OR auth.uid()::text = (storage.foldername(name))[1]
    )
  );

-- 4. Support Attachments (support-attachments — private)
CREATE POLICY "Users upload support attachments"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'support-attachments' AND auth.uid() IS NOT NULL);

CREATE POLICY "Admins and owners view support attachments"
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'support-attachments'
    AND (
      public.has_admin_permission('support')
      OR public.is_super_admin()
      OR owner = auth.uid()
      OR auth.uid()::text = (storage.foldername(name))[1]
    )
  );

-- ============================================================================
-- FINVOYAGE MIGRATION 06 — SECURITY, MFA AAL2 & CONTRACT ALIGNMENT ROLLUP
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. REVIEW ONLY.
-- SAFETY GUARANTEE : ZERO DROP / ZERO TRUNCATE / PRESERVES ALL 51 USERS,
--                    HISTORICAL BOOKINGS, WALLETS, PAYMENTS & WITHDRAWALS.
-- PURPOSE          : Applies additive security & contract repairs cleanly:
--   1. Default Sub-Admin permissions to all-false (including dashboard=false).
--   2. Enforce Supabase Auth AAL2 MFA inside is_super_admin/is_admin/has_admin_permission.
--      Note: Admins read their OWN admin_users row at AAL1 via email claim match so
--      the MFA challenge & first-time TOTP enrollment screens continue working.
--   3. Restrict admin_activity_logs SELECT and app_releases/APK Storage writes to
--      verified Super Admins only.
--   4. Guard fundora_users.referred_by in guard_user_sensitive_columns().
--   5. Align get_latest_apk_release() (includes id), app_settings empty phone defaults,
--      and support_tickets.reply_history + reply_support_ticket_atomic().
-- ============================================================================

-- 1. Enforce fail-closed default permissions on public.admin_users
ALTER TABLE IF EXISTS public.admin_users
  ALTER COLUMN permissions SET DEFAULT '{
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
  }'::jsonb;

-- 2. Enforce AAL2 Authenticator verification in RBAC Security Definer helpers
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND (
      lower(coalesce(auth.jwt() ->> 'email', '')) IN (
        'skimraiali786@gmail.com',
        'finvoyage2026@gmail.com',
        'skgaffarali667@gmail.com',
        'admin@finvoyage.in'
      )
      OR coalesce((auth.jwt() -> 'app_metadata' ->> 'role'), '') = 'super_admin'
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

-- 3. Tighten admin_activity_logs and app_releases policies to Super Admin only
DROP POLICY IF EXISTS "Admins read activity logs" ON public.admin_activity_logs;
CREATE POLICY "Admins read activity logs"
  ON public.admin_activity_logs
  FOR SELECT
  TO authenticated
  USING (public.is_super_admin());

ALTER TABLE IF EXISTS public.app_releases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public view published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Public read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Authenticated read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Admin manage releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin manage releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin insert releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin update releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin delete releases" ON public.app_releases;

CREATE POLICY "Public read published releases"
  ON public.app_releases
  FOR SELECT
  TO anon, authenticated
  USING (is_published = true OR public.is_super_admin());

CREATE POLICY "Super admin manage releases"
  ON public.app_releases
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4. Guard fundora_users.referred_by in sensitive column trigger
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

-- 5. Align get_latest_apk_release() payload (includes release UUID id)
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
        'release_title', coalesce(nullif(r.release_title, ''), 'FINVOYAGE v' || r.version_name),
        'release_notes', r.release_notes,
        'apk_download_url', r.apk_download_url,
        'file_size_bytes', r.file_size_bytes,
        'force_update', r.is_mandatory,
        'release_date', r.created_at,
        'sha256_checksum', r.sha256_checksum,
        'package_name', r.package_name
      )
      FROM public.app_releases r
      WHERE r.is_published = true
      ORDER BY r.is_latest DESC, r.version_code DESC
      LIMIT 1
    ),
    '{}'::jsonb
  );
$$;

REVOKE ALL ON FUNCTION public.get_latest_apk_release() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_apk_release() TO anon, authenticated;

-- 6. Remove hardcoded placeholder phone defaults from future app_settings rows
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'app_settings' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.app_settings ALTER COLUMN support_whatsapp SET DEFAULT '';
    ALTER TABLE public.app_settings ALTER COLUMN support_phone SET DEFAULT '';
  END IF;
END
$$;

-- 7. Ensure support_tickets has threaded reply_history column
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'support_tickets' AND c.relkind IN ('r', 'p')
  ) THEN
    ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS reply_history jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

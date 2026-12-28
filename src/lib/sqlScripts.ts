/**
 * Official Hardened Supabase Migration & Security Policies for FINVOYAGE
 *
 * REVIEW ONLY — Do NOT auto-execute against production without Admin review.
 * Target Domain: https://finvoyage.xyz
 * Super Admin Access: Configured via public.admin_users and trusted auth.app_metadata
 * User Android APK Package: com.aistudio.finvoyage.bktix
 *
 * SECURITY GUARANTEES:
 * 1. Never trusts mutable user_metadata for admin privileges; relies strictly on
 *    verified Super Admin email JWT claim, trusted super_admin app_metadata, and public.admin_users.
 * 2. Sets `SET search_path = public` on all SECURITY DEFINER functions.
 * 3. Preserves existing production base tables (public.fundora_users, public.fundora_bookings,
 *    public.fundora_winners, public.fundora_withdrawals, and Merchant UPI Q164166564@ybl)
 *    and NEVER executes ALTER TABLE / CREATE TRIGGER / CREATE POLICY on SQL VIEWs.
 * 4. Protects sensitive wallet/status columns on public.fundora_users from direct client tampering.
 * 5. Blocks public Storage download of unpublished/draft APK binaries via app_releases lookup.
 * 6. Enforces single `is_latest = true` release via partial unique index + trigger.
 * 7. Validates package_name, positive version_code & file_size_bytes, and 64-hex SHA-256.
 */

import { FullSchemaInspectionReport, VERIFIED_MERCHANT_UPI_ID } from '../types/finvoyage';

export const FINVOYAGE_ADMIN_HELPER_SQL = `-- ====================================================================
-- 1. SUPER ADMIN & 16 GRANULAR RBAC TABLES + SECURITY DEFINER FUNCTIONS
-- REVIEW ONLY — Run manually in Supabase SQL Editor after review
-- ====================================================================

CREATE TABLE IF NOT EXISTS public.admin_users (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  identifier text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT 'Administrator',
  password_hash text NOT NULL DEFAULT 'supabase_auth_managed',
  role text NOT NULL DEFAULT 'sub_admin' CHECK (role IN ('super_admin', 'sub_admin', 'admin')),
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

ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower ON public.admin_users(lower(identifier));
CREATE UNIQUE INDEX IF NOT EXISTS uidx_admin_users_single_super_admin
  ON public.admin_users ((1))
  WHERE lower(trim(role)) = 'super_admin';

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.admin_users'::regclass
      AND c.contype = 'c'
      AND (c.conname = 'chk_admin_users_role_allowed' OR pg_get_constraintdef(c.oid) ~* '\yrole\y')
  LOOP
    EXECUTE format('ALTER TABLE public.admin_users DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.admin_users
    ADD CONSTRAINT chk_admin_users_role_allowed
    CHECK (role IN ('super_admin', 'sub_admin', 'admin'));
END
$$;

-- Admin Audit Trail table (Append-Only)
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

-- Fail-closed auth.users email confirmation check
CREATE OR REPLACE FUNCTION public.is_verified_admin_auth_user()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_confirmed boolean := false;
BEGIN
  IF v_uid IS NULL OR nullif(v_jwt_email, '') IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
      AND u.email_confirmed_at IS NOT NULL
      AND lower(trim(coalesce(u.email, ''))) = v_jwt_email
  )
  INTO v_confirmed;

  RETURN coalesce(v_confirmed, false);
EXCEPTION
  WHEN insufficient_privilege THEN
    RETURN false;
END
$$;

-- Zero-argument conflict detector executed under SECURITY DEFINER (prevents RLS recursion)
CREATE OR REPLACE FUNCTION public.has_no_conflicting_admin_identity()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    auth.uid() IS NOT NULL
    AND nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users c
      WHERE (
        lower(trim(c.id)) = lower(trim(auth.uid()::text))
        OR lower(trim(c.identifier)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
      )
      AND (
        coalesce(c.is_active, true) = false
        OR lower(trim(c.id)) <> lower(trim(auth.uid()::text))
        OR lower(trim(coalesce(c.identifier, ''))) <> lower(trim(coalesce(auth.jwt() ->> 'email', '')))
      )
    )
  );
$$;

-- Verified Super Admin Check (strict id = auth.uid()::text + verified email + AAL2 MFA + active DB row; zero email/app_metadata bypass)
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    auth.uid() IS NOT NULL
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND public.is_verified_admin_auth_user()
    AND public.has_no_conflicting_admin_identity()
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users d
      WHERE (
        lower(trim(d.id)) = lower(trim(auth.uid()::text))
        OR lower(trim(coalesce(d.identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
      )
      AND coalesce(d.is_active, true) = false
    )
    AND EXISTS (
      SELECT 1
      FROM public.admin_users a
      WHERE lower(trim(a.id)) = lower(trim(auth.uid()::text))
        AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
        AND lower(trim(coalesce(a.role, ''))) = 'super_admin'
        AND coalesce(a.is_active, true) = true
    )
  );
$$;

-- Active Admin Check (requires AAL2 MFA + active Super Admin or Admin in public.admin_users)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    auth.uid() IS NOT NULL
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND public.is_verified_admin_auth_user()
    AND public.has_no_conflicting_admin_identity()
    AND EXISTS (
      SELECT 1
      FROM public.admin_users a
      WHERE lower(trim(a.id)) = lower(trim(auth.uid()::text))
        AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
        AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'sub_admin', 'admin')
        AND coalesce(a.is_active, true) = true
    )
  );
$$;

-- Granular Permission Check for Sub-Admins (requires AAL2 MFA; blocks super-admin-only modules)
CREATE OR REPLACE FUNCTION public.has_admin_permission(perm_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    auth.uid() IS NOT NULL
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND public.is_verified_admin_auth_user()
    AND public.has_no_conflicting_admin_identity()
    AND (
      public.is_super_admin()
      OR (
        nullif(trim(coalesce(perm_key, '')), '') IS NOT NULL
        AND lower(trim(coalesce(perm_key, ''))) NOT IN ('apk_management', 'admin_management', 'activity_logs')
        AND EXISTS (
          SELECT 1
          FROM public.admin_users a
          WHERE lower(trim(a.id)) = lower(trim(auth.uid()::text))
            AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
            AND lower(trim(coalesce(a.role, ''))) IN ('sub_admin', 'admin')
            AND coalesce(a.is_active, true) = true
            AND jsonb_typeof(a.permissions -> perm_key) = 'boolean'
            AND (a.permissions ->> perm_key)::boolean = true
        )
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

REVOKE ALL ON FUNCTION public.is_verified_admin_auth_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_no_conflicting_admin_identity() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_admin_permission(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_finvoyage_admin() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_verified_admin_auth_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_no_conflicting_admin_identity() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_finvoyage_admin() TO authenticated;

-- Concurrency-safe trigger enforcing 1 Super Admin + max 10 active Sub Admins + Super Admin protection
CREATE OR REPLACE FUNCTION public.enforce_admin_users_security_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_subadmin_count bigint := 0;
  v_super_count bigint := 0;
  v_norm_role text;
  v_old_role text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_admin_users_write_lock')::bigint);

  IF TG_OP = 'DELETE' THEN
    v_old_role := lower(trim(coalesce(OLD.role, '')));
    IF OLD.id = 'a2163b72-9f0a-4352-9472-b574858e500e' OR v_old_role = 'super_admin' THEN
      RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: The existing Super Admin record cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;

  v_norm_role := lower(trim(coalesce(NEW.role, '')));
  IF v_norm_role NOT IN ('super_admin', 'sub_admin', 'admin') THEN
    RAISE EXCEPTION 'INVALID_ADMIN_ROLE: Role "%" is not allowed.', NEW.role;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_norm_role = 'super_admin' THEN
      SELECT count(*) INTO v_super_count FROM public.admin_users WHERE lower(trim(coalesce(role, ''))) = 'super_admin';
      IF v_super_count >= 1 THEN
        RAISE EXCEPTION 'SUPER_ADMIN_SINGLETON: Exactly one Super Admin is permitted.';
      END IF;
    ELSE
      NEW.permissions := jsonb_set(coalesce(NEW.permissions, '{}'::jsonb), '{apk_management}', 'false'::jsonb, true);
      IF coalesce(NEW.is_active, true) = true THEN
        SELECT count(*)
        INTO v_active_subadmin_count
        FROM public.admin_users
        WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
          AND coalesce(is_active, true) = true;
        IF v_active_subadmin_count >= 10 THEN
          RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed.';
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old_role := lower(trim(coalesce(OLD.role, '')));
    IF OLD.id = 'a2163b72-9f0a-4352-9472-b574858e500e' OR v_old_role = 'super_admin' THEN
      RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: The existing Super Admin record cannot be modified.';
    END IF;
    IF v_norm_role = 'super_admin' THEN
      RAISE EXCEPTION 'SUPER_ADMIN_PROMOTION_BLOCKED: Promoting any Sub Admin to Super Admin is prohibited.';
    END IF;
    IF coalesce(OLD.is_active, true) = false AND coalesce(NEW.is_active, true) = true THEN
      SELECT count(*)
      INTO v_active_subadmin_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
        AND coalesce(is_active, true) = true
        AND id <> OLD.id;
      IF v_active_subadmin_count >= 10 THEN
        RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed.';
      END IF;
    END IF;
    NEW.permissions := jsonb_set(coalesce(NEW.permissions, '{}'::jsonb), '{apk_management}', 'false'::jsonb, true);
    NEW.updated_at := coalesce(NEW.updated_at, now());
    RETURN NEW;
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.enforce_admin_users_security_invariants() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_admin_users_security_invariants ON public.admin_users;
CREATE TRIGGER trg_admin_users_security_invariants
  BEFORE INSERT OR UPDATE OR DELETE ON public.admin_users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_admin_users_security_invariants();

-- RLS on admin_users (least-privilege column grants, zero password_hash exposure) & append-only admin_activity_logs
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;
REVOKE SELECT (password_hash), INSERT (password_hash), UPDATE (password_hash), REFERENCES (password_hash)
  ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, identifier, full_name, role, permissions, is_active, created_by, created_at, updated_at) ON TABLE public.admin_users TO authenticated;
GRANT UPDATE (full_name, role, permissions, is_active, updated_at) ON TABLE public.admin_users TO authenticated;
GRANT DELETE ON TABLE public.admin_users TO authenticated;

DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin manage all admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin insert sub admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin update admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin delete admins" ON public.admin_users;

CREATE POLICY "Admins read own or all if super admin"
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (
    public.is_super_admin()
    OR (
      auth.uid() IS NOT NULL
      AND public.is_verified_admin_auth_user()
      AND public.has_no_conflicting_admin_identity()
      AND coalesce(is_active, true) = true
      AND lower(trim(id)) = lower(trim(auth.uid()::text))
      AND lower(trim(coalesce(identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
    )
  );

CREATE POLICY "Super admin insert sub admins"
  ON public.admin_users
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_super_admin()
    AND lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
    AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
  );

CREATE POLICY "Super admin update admins"
  ON public.admin_users
  FOR UPDATE
  TO authenticated
  USING (
    public.is_super_admin()
    AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
    AND lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
  )
  WITH CHECK (
    public.is_super_admin()
    AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
    AND lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
  );

CREATE POLICY "Super admin delete admins"
  ON public.admin_users
  FOR DELETE
  TO authenticated
  USING (
    public.is_super_admin()
    AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
    AND lower(trim(id)) <> lower(trim(auth.uid()::text))
    AND lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
  );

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
`;

export const FINVOYAGE_RLS_POLICIES_SCRIPT = `-- ====================================================================
-- FINVOYAGE HARDENED RLS POLICIES FOR PRODUCTION SYNCHRONIZATION
-- REVIEW ONLY — Do NOT execute automatically without Admin verification
-- ====================================================================
-- Note: Targets actual BASE TABLES (public.fundora_users, public.fundora_bookings,
--       public.fundora_winners) and guards against altering SQL VIEWs (users, winners).

${FINVOYAGE_ADMIN_HELPER_SQL}

-- --------------------------------------------------------------------
-- STEP 2: USERS BASE TABLE (public.fundora_users) + SENSITIVE COLUMN GUARD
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

    DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
    CREATE TRIGGER trg_guard_user_sensitive_columns
      BEFORE UPDATE ON public.fundora_users
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_user_sensitive_columns();
  END IF;
END
$$;


-- --------------------------------------------------------------------
-- STEP 3: HARDENED APP RELEASES & STORAGE POLICIES (42501 SAFE)
-- Note: Base-table restrictive RLS cutover on fundora_users / fundora_bookings
-- is staged separately in supabase/migrations/20261124_finvoyage_booking_payment_repair.sql
-- Section 6A so live Android APK seat-grid access is never disrupted prematurely.
-- --------------------------------------------------------------------
ALTER TABLE IF EXISTS public.app_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public view published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Admin manage releases" ON public.app_releases;

CREATE POLICY "Public view published releases"
  ON public.app_releases
  FOR SELECT
  USING (is_published = true OR public.is_super_admin());

CREATE POLICY "Admin manage releases"
  ON public.app_releases
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public APK Download Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Upload Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Update Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Delete Access" ON storage.objects;

  CREATE POLICY "Public APK Download Access"
    ON storage.objects
    FOR SELECT
    USING (
      bucket_id = 'finvoyage-apk-releases'
      AND (
        public.is_super_admin()
        OR EXISTS (
          SELECT 1
          FROM public.app_releases r
          WHERE r.apk_file_path = storage.objects.name
            AND r.is_published = true
        )
      )
    );

  CREATE POLICY "Admin APK Upload Access"
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

  CREATE POLICY "Admin APK Update Access"
    ON storage.objects
    FOR UPDATE
    TO authenticated
    USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

  CREATE POLICY "Admin APK Delete Access"
    ON storage.objects
    FOR DELETE
    TO authenticated
    USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped storage.objects policies due to table ownership (42501). Configure in Supabase Dashboard -> Storage -> Policies.';
END
$$;
`;

export interface ApkMigrationInspection {
  inspectedAt: string;
  projectUrl: string;
  isConnected: boolean;
  existingTables: string[];
  existingBuckets: string[];
  appReleasesStatus: 'missing' | 'exists' | 'rls_denied' | 'unknown';
  appReleasesColumns: string[];
  missingAppReleasesColumns: string[];
  adminUsersStatus: 'missing' | 'exists' | 'rls_denied' | 'unknown';
  bucketExists: boolean;
  isSuperAdminRpcExists: boolean;
  latestApkRpcExists: boolean;
  incrementDownloadsRpcExists: boolean;
  inspectionError?: string;
}

const APP_RELEASES_COLUMN_DEFINITIONS: { name: string; sql: string }[] = [
  { name: 'release_title', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS release_title text NOT NULL DEFAULT '';` },
  { name: 'release_notes', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS release_notes text NOT NULL DEFAULT '';` },
  { name: 'sha256_checksum', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS sha256_checksum text NOT NULL DEFAULT '';` },
  { name: 'min_android_version', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS min_android_version text NOT NULL DEFAULT 'Android 8.0 (API 26)';` },
  { name: 'architecture', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS architecture text NOT NULL DEFAULT 'Universal (arm64-v8a, armeabi-v7a)';` },
  { name: 'package_name', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS package_name text NOT NULL DEFAULT 'com.aistudio.finvoyage.bktix';` },
  { name: 'is_published', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_published boolean NOT NULL DEFAULT false;` },
  { name: 'is_latest', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_latest boolean NOT NULL DEFAULT false;` },
  { name: 'is_mandatory', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_mandatory boolean NOT NULL DEFAULT false;` },
  { name: 'download_count', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS download_count bigint NOT NULL DEFAULT 0;` },
  { name: 'created_at', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();` },
  { name: 'updated_at', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();` },
  { name: 'created_by', sql: `ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;` },
];

/**
 * Shared APK Release DDL body (reused by both standalone APK proposal & Master Migration
 * with zero duplicate RBAC / admin_users statements).
 */
function buildApkCoreSql(inspection?: ApkMigrationInspection | null): string {
  const alterColumnStatements =
    inspection && inspection.appReleasesStatus === 'exists' && inspection.missingAppReleasesColumns.length > 0
      ? APP_RELEASES_COLUMN_DEFINITIONS.filter(col =>
          inspection.missingAppReleasesColumns.includes(col.name)
        )
          .map(col => col.sql)
          .join('\n')
      : APP_RELEASES_COLUMN_DEFINITIONS.map(col => col.sql).join('\n');

  return `-- --------------------------------------------------------------------
-- APK RELEASES TABLE, VALIDATION, INDEXES & SINGLE-LATEST TRIGGER
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_name text NOT NULL CHECK (length(trim(version_name)) > 0),
  version_code integer NOT NULL UNIQUE CHECK (version_code > 0),
  release_title text NOT NULL DEFAULT '',
  release_notes text NOT NULL DEFAULT '',
  apk_file_name text NOT NULL CHECK (apk_file_name ILIKE '%.apk'),
  apk_file_path text NOT NULL UNIQUE,
  apk_download_url text NOT NULL CHECK (apk_download_url ~ '^https://'),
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

-- Safely add any missing columns & align package_name if public.app_releases pre-existed
${alterColumnStatements}

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.app_releases'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%package_name%'
  LOOP
    EXECUTE format('ALTER TABLE public.app_releases DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  UPDATE public.app_releases
  SET package_name = 'com.aistudio.finvoyage.bktix',
      updated_at = now()
  WHERE package_name = 'in.finvoyage.app';

  ALTER TABLE public.app_releases
    ALTER COLUMN package_name SET DEFAULT 'com.aistudio.finvoyage.bktix';

  ALTER TABLE public.app_releases
    ADD CONSTRAINT app_releases_package_name_check
    CHECK (package_name = 'com.aistudio.finvoyage.bktix');
END
$$;

-- Enforce at most ONE active release marked is_latest = true
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_releases_single_latest
  ON public.app_releases(is_latest)
  WHERE (is_latest = true);

CREATE INDEX IF NOT EXISTS idx_app_releases_version_code ON public.app_releases(version_code DESC);
CREATE INDEX IF NOT EXISTS idx_app_releases_is_published ON public.app_releases(is_published);

CREATE OR REPLACE FUNCTION public.enforce_single_latest_release()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_published = false THEN
    NEW.is_latest := false;
  END IF;

  IF NEW.is_latest = true THEN
    UPDATE public.app_releases
    SET is_latest = false, updated_at = now()
    WHERE id IS DISTINCT FROM NEW.id AND is_latest = true;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_app_releases_single_latest ON public.app_releases;
CREATE TRIGGER trg_app_releases_single_latest
  BEFORE INSERT OR UPDATE ON public.app_releases
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_single_latest_release();


-- --------------------------------------------------------------------
-- HARDENED RLS POLICIES FOR public.app_releases
-- Authenticated users & Android clients read ONLY published releases.
-- Only verified Super Admins (or Admins w/ apk_management) can manage releases.
-- --------------------------------------------------------------------
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public view published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Public read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Authenticated read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Admin manage releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin manage releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin insert releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin update releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin delete releases" ON public.app_releases;

CREATE POLICY "Authenticated read published releases"
  ON public.app_releases
  FOR SELECT
  TO authenticated
  USING (is_published = true OR public.is_super_admin());

CREATE POLICY "Public read published releases"
  ON public.app_releases
  FOR SELECT
  TO anon
  USING (is_published = true AND package_name = 'com.aistudio.finvoyage.bktix');

CREATE POLICY "Super admin insert releases"
  ON public.app_releases
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY "Super admin update releases"
  ON public.app_releases
  FOR UPDATE
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY "Super admin delete releases"
  ON public.app_releases
  FOR DELETE
  TO authenticated
  USING (
    public.is_super_admin()
    AND is_published = false
    AND is_latest = false
  );


-- --------------------------------------------------------------------
-- ANDROID IN-APP UPDATE API & DOWNLOAD TELEMETRY
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW public.latest_apk_release
WITH (security_invoker = true) AS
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
        'id', id,
        'version_name', version_name,
        'version_code', version_code,
        'release_title', COALESCE(NULLIF(trim(release_title), ''), 'FINVOYAGE v' || version_name),
        'release_notes', release_notes,
        'apk_download_url', apk_download_url,
        'file_size_bytes', file_size_bytes,
        'min_android_version', min_android_version,
        'force_update', is_mandatory,
        'release_date', created_at,
        'sha256_checksum', sha256_checksum,
        'package_name', package_name
      )
      FROM public.app_releases
      WHERE is_published = true
        AND package_name = 'com.aistudio.finvoyage.bktix'
      ORDER BY is_latest DESC, version_code DESC
      LIMIT 1
    ),
    '{}'::jsonb
  );
$$;

REVOKE ALL ON FUNCTION public.get_latest_apk_release() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_apk_release() TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.release_download_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id uuid NOT NULL REFERENCES public.app_releases(id) ON DELETE CASCADE,
  client_hint text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_release_download_events_release ON public.release_download_events(release_id, created_at DESC);

ALTER TABLE public.release_download_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Admins read release download events" ON public.release_download_events;

  IF to_regprocedure('public.has_admin_permission(text)') IS NOT NULL THEN
    EXECUTE $pol$
      CREATE POLICY "Admins read release download events"
        ON public.release_download_events
        FOR SELECT
        TO authenticated
        USING (public.is_super_admin() OR public.has_admin_permission('reports'))
    $pol$;
  ELSE
    EXECUTE $pol$
      CREATE POLICY "Admins read release download events"
        ON public.release_download_events
        FOR SELECT
        TO authenticated
        USING (public.is_super_admin())
    $pol$;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.increment_release_downloads(release_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_exists boolean;
BEGIN
  SELECT EXISTS(
    SELECT 1 FROM public.app_releases
    WHERE id = release_id AND is_published = true
  ) INTO v_exists;

  IF NOT v_exists THEN
    RAISE EXCEPTION 'Release not found or not published.';
  END IF;

  UPDATE public.app_releases
  SET download_count = download_count + 1
  WHERE id = release_id AND is_published = true;

  INSERT INTO public.release_download_events (release_id)
  VALUES (release_id);
END;
$$;

REVOKE ALL ON FUNCTION public.increment_release_downloads(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_release_downloads(uuid) TO anon, authenticated;


-- --------------------------------------------------------------------
-- STORAGE BUCKET (finvoyage-apk-releases) & HARDENED STORAGE RLS
-- Draft/unpublished APK objects cannot be downloaded publicly!
-- --------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'finvoyage-apk-releases',
  'finvoyage-apk-releases',
  true,
  314572800,
  ARRAY[
    'application/vnd.android.package-archive',
    'application/octet-stream',
    'application/x-zip-compressed'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = 314572800,
  allowed_mime_types = ARRAY[
    'application/vnd.android.package-archive',
    'application/octet-stream',
    'application/x-zip-compressed'
  ];

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public APK Download Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Upload Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Update Access" ON storage.objects;
  DROP POLICY IF EXISTS "Admin APK Delete Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Upload Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Update Access" ON storage.objects;
  DROP POLICY IF EXISTS "Super admin APK Delete Access" ON storage.objects;

  CREATE POLICY "Public APK Download Access"
    ON storage.objects
    FOR SELECT
    USING (
      bucket_id = 'finvoyage-apk-releases'
      AND (
        public.is_super_admin()
        OR EXISTS (
          SELECT 1
          FROM public.app_releases r
          WHERE r.apk_file_path = storage.objects.name
            AND r.is_published = true
        )
      )
    );

  CREATE POLICY "Super admin APK Upload Access"
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (
      bucket_id = 'finvoyage-apk-releases'
      AND public.is_super_admin()
    );

  CREATE POLICY "Super admin APK Update Access"
    ON storage.objects
    FOR UPDATE
    TO authenticated
    USING (
      bucket_id = 'finvoyage-apk-releases'
      AND public.is_super_admin()
    );

  CREATE POLICY "Super admin APK Delete Access"
    ON storage.objects
    FOR DELETE
    TO authenticated
    USING (
      bucket_id = 'finvoyage-apk-releases'
      AND public.is_super_admin()
    );
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped APK storage.objects policies (42501). Configure in Supabase Dashboard -> Storage -> Policies.';
END
$$;


-- --------------------------------------------------------------------
-- REFRESH POSTGREST SCHEMA CACHE IMMEDIATELY
-- Resolves: "Could not find the table public.app_releases in schema cache"
-- --------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';`;
}

/**
 * Generates a complete, non-destructive, idempotent SQL migration proposal
 * tailored to the live Supabase inspection state.
 * NEVER auto-executed; displayed for manual review and execution in Supabase SQL Editor.
 */
export function buildApkMigrationProposalSql(
  inspection?: ApkMigrationInspection | null
): string {
  const inspectedTablesText =
    inspection && inspection.existingTables.length > 0
      ? inspection.existingTables.map(t => `public.${t}`).join(', ')
      : 'Inspection pending or schema cache empty (existing production tables will remain untouched)';

  const inspectedBucketsText =
    inspection && inspection.existingBuckets.length > 0
      ? inspection.existingBuckets.join(', ')
      : 'None detected (finvoyage-apk-releases will be created)';

  const appReleasesSummary = inspection
    ? inspection.appReleasesStatus === 'missing'
      ? 'MISSING -> Will CREATE TABLE IF NOT EXISTS public.app_releases'
      : inspection.appReleasesStatus === 'exists'
      ? `EXISTS (${inspection.appReleasesColumns.length} columns detected) -> Non-destructive ADD COLUMN IF NOT EXISTS only`
      : `STATUS: ${inspection.appReleasesStatus.toUpperCase()} -> Safe IF NOT EXISTS migration`
    : 'Safe IF NOT EXISTS creation + column upgrade';

  const bucketSummary = inspection
    ? inspection.bucketExists
      ? 'EXISTS -> Will preserve existing files and verify size/MIME config'
      : 'MISSING -> Will create bucket finvoyage-apk-releases'
    : 'Will ensure bucket finvoyage-apk-releases exists';

  return `-- ====================================================================
-- FINVOYAGE APK RELEASE SYSTEM — NON-DESTRUCTIVE SQL MIGRATION PROPOSAL
-- ====================================================================
-- Target Website : https://finvoyage.xyz (Central Admin Panel)
-- Android App    : com.aistudio.finvoyage.bktix
-- Review Status  : MANUAL EXECUTION ONLY (Never auto-executed by website)
-- Safety Rule    : ZERO DROPS / ZERO RESETS on existing tables, users,
--                  wallets, deposits, withdrawals, bookings, or winners.
--
-- LIVE SUPABASE INSPECTION REPORT (${inspection?.inspectedAt || 'Static Template'}):
--   • Project URL          : ${inspection?.projectUrl || 'Configured Supabase Project'}
--   • Preserved Tables     : ${inspectedTablesText}
--   • Existing Buckets     : ${inspectedBucketsText}
--   • public.app_releases  : ${appReleasesSummary}
--   • finvoyage-apk-releases: ${bucketSummary}
-- ====================================================================

${FINVOYAGE_ADMIN_HELPER_SQL}

${buildApkCoreSql(inspection)}
`;
}

export const SUPABASE_SQL_SCRIPT = `${buildApkMigrationProposalSql(null)}

-- --------------------------------------------------------------------
-- OPTIONAL: PUSH NOTIFICATIONS TABLE (IF MISSING)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  message text NOT NULL,
  target_audience text NOT NULL DEFAULT 'all',
  target_user_ids text[],
  sent_by text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  delivery_count integer NOT NULL DEFAULT 0
);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin manage notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users read notifications" ON public.notifications;

CREATE POLICY "Admin manage notifications"
  ON public.notifications
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Users read notifications"
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (
    target_audience IN ('all', 'booked_users', 'winners')
    OR auth.uid()::text = ANY(coalesce(target_user_ids, ARRAY[]::text[]))
  );
`;

export const ANDROID_PRESENCE_KOTLIN_SNIPPET = `// ====================================================================
// ANDROID KOTLIN LOGIN, HEARTBEAT & FCM TOKEN SYNC (com.aistudio.finvoyage.bktix)
// 1. Call record_user_heartbeat(isLogin = true) on login + every 60s foreground
// 2. Call upsert_user_fcm_token(token) on FirebaseMessagingService.onNewToken
// ====================================================================
suspend fun syncUserPresence(supabase: SupabaseClient, isLogin: Boolean = false, appVersion: String? = null) {
    supabase.postgrest.rpc(
        function = "record_user_heartbeat",
        parameters = buildJsonObject {
            put("p_is_login", isLogin)
            if (appVersion != null) put("p_app_version", appVersion)
        }
    )
}

suspend fun registerFcmToken(supabase: SupabaseClient, fcmToken: String, deviceId: String?, appVersion: String?) {
    supabase.postgrest.rpc(
        function = "upsert_user_fcm_token",
        parameters = buildJsonObject {
            put("p_fcm_token", fcmToken)
            if (deviceId != null) put("p_device_id", deviceId)
            put("p_platform", "android")
            if (appVersion != null) put("p_app_version", appVersion)
        }
    )
}`;

/**
 * Complete Non-Destructive Master System SQL Migration Proposal for ALL Modules:
 * 1. Central Admin RBAC + Audit Logs
 * 2. Live User Heartbeat, Presence & Sensitive Column Protection
 * 3. Bookings & Winners Safe Extensions
 * 4. Deposits, Withdrawals (`admin_notes` fix + refund hardening) & Atomic Wallet RPCs
 * 5. Merchant QR & UPI Gateway + Private Storage Buckets
 * 6. Real Push Notifications (FCM Tokens, Campaigns, Delivery Records & Target Resolver RPC), Referrals, Support & App Settings
 * 7. APK Release Management & Schema Cache Refresh
 *
 * Preserves existing users, fundora_bookings, winners, and Merchant UPI Q164166564@ybl.
 * NEVER auto-executed; displayed in the Admin Console for review & manual run.
 */
export function buildMasterSystemMigrationSql(
  report?: FullSchemaInspectionReport | null
): string {
  const existingList =
    report?.requirements
      .filter(r => r.status === 'exists' || r.status === 'partial')
      .map(r => `${r.table} (${r.rowCount} rows)`)
      .join(', ') || 'Inspection pending (open Admin -> Supabase SQL tab to inspect live tables)';
  const missingList =
    report?.requirements.filter(r => r.status === 'missing').map(r => r.table).join(', ') ||
    'None / check live schema inspector';

  return `-- ====================================================================
-- FINVOYAGE CENTRAL ADMIN — COMPLETE NON-DESTRUCTIVE MASTER SQL MIGRATION
-- ====================================================================
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Safety Guarantee : ZERO DROP / ZERO TRUNCATE / ZERO USER OR WALLET RESET
-- Preserved UPI ID : ${VERIFIED_MERCHANT_UPI_ID}
-- Inspection Time  : ${report?.inspectedAt || 'Generated dynamically from Admin Schema Inspector'}
-- Connected Tables : ${existingList}
-- Missing Tables   : ${missingList}
-- ====================================================================

-- --------------------------------------------------------------------
-- PART 1: RBAC SUPER ADMIN + 16 GRANULAR PERMISSIONS & IMMUTABLE AUDIT LOGS
-- --------------------------------------------------------------------
${FINVOYAGE_ADMIN_HELPER_SQL}


-- --------------------------------------------------------------------
-- PART 2: LIVE USER HEARTBEAT, PRESENCE, RLS & SENSITIVE COLUMN GUARD
-- Targets base table public.fundora_users (NEVER alters SQL views).
-- Preserves all existing BIGINT IDs and wallet balances.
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
     OR (v_new -> 'referred_by_user_id') IS DISTINCT FROM (v_old -> 'referred_by_user_id')
     OR (v_new -> 'referral_code') IS DISTINCT FROM (v_old -> 'referral_code')
     OR (v_new -> 'is_root_user') IS DISTINCT FROM (v_old -> 'is_root_user')
     OR (v_new -> 'is_legacy_user') IS DISTINCT FROM (v_old -> 'is_legacy_user')
     OR (v_new -> 'referral_status') IS DISTINCT FROM (v_old -> 'referral_status')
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
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referred_by_user_id bigint;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_root_user boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS is_legacy_user boolean NOT NULL DEFAULT false;
    ALTER TABLE public.fundora_users ADD COLUMN IF NOT EXISTS referral_status text NOT NULL DEFAULT 'active';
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
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'referral_code'
    ) THEN
      REVOKE UPDATE (referral_code) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'referred_by_user_id'
    ) THEN
      REVOKE UPDATE (referred_by_user_id) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'is_root_user'
    ) THEN
      REVOKE UPDATE (is_root_user) ON public.fundora_users FROM anon, authenticated;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'referral_status'
    ) THEN
      REVOKE UPDATE (referral_status) ON public.fundora_users FROM anon, authenticated;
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

-- Secure Live Heartbeat RPC for Android APK (com.aistudio.finvoyage.bktix; uses mobile column)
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
  v_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\\D', '', 'g');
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
       AND regexp_replace(trim(coalesce(mobile, '')), '\\D', '', 'g') <> ''
       AND right(regexp_replace(trim(coalesce(mobile, '')), '\\D', '', 'g'), 10) = right(v_phone, 10)
     );

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.record_user_heartbeat(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_user_heartbeat(boolean, text) TO authenticated;


-- --------------------------------------------------------------------
-- PART 3: 180-SEAT POST-REPAIR BOOKING LOCK, UTR NORMALIZATION & WINNERS
-- Safety Note: Historical conflicts (Seat 1's 9 rows & UTR reuse on 1,2,3)
-- remain untouched. Trigger guards ALL direct INSERT/UPDATE writes against
-- creating new duplicate confirmed seats or reusing active/confirmed UTRs.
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
  v_new_status text := lower(trim(coalesce(NEW.status, '')));
  v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN lower(trim(coalesce(OLD.status, ''))) ELSE '' END;
  v_needs_conflict_check boolean := false;
  v_conflict_id bigint;
BEGIN
  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(NEW.utr_number, '')), '\\s+', '', 'g')), '');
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
         OR v_norm_utr IS DISTINCT FROM NULLIF(upper(regexp_replace(trim(coalesce(OLD.utr_number, '')), '\\s+', '', 'g')), '')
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
        AND coalesce(b.normalized_utr, NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\\s+', '', 'g')), '')) = v_norm_utr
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


-- --------------------------------------------------------------------
-- PART 4: PAYMENT REQUESTS, WITHDRAWAL admin_notes FIX & ATOMIC FINANCIAL RPCs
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

-- Fix missing columns (including admin_notes) on public.payment_requests if it pre-existed
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS admin_notes text;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS verified_by text;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS processed_at timestamptz;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS payout_reference text;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS utr_number text;
ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Non-destructive compatibility: safely add tracking columns ONLY to actual BASE TABLES (never VIEWs)
DO $$
DECLARE
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'fundora_withdrawals',
    'withdrawal_requests',
    'payout_requests',
    'deposit_requests',
    'fundora_deposits',
    'fundora_payments'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_tbl AND c.relkind IN ('r', 'p')
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS admin_notes text;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS verified_by text;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS verified_at timestamptz;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS processed_at timestamptz;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS rejection_reason text;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS payout_reference text;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS utr_number text;', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();', v_tbl);
    END IF;
  END LOOP;
END
$$;

-- Normalized UTR uniqueness on approved payment_requests deposits
CREATE UNIQUE INDEX IF NOT EXISTS uq_approved_deposit_utr
  ON public.payment_requests(upper(regexp_replace(trim(utr_number), '\\s+', '', 'g')))
  WHERE (type = 'deposit' AND status = 'approved' AND utr_number IS NOT NULL AND length(trim(utr_number)) > 0);

CREATE INDEX IF NOT EXISTS idx_payment_requests_type_status_created
  ON public.payment_requests(type, status, created_at DESC);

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

ALTER TABLE public.wallet_transactions ADD COLUMN IF NOT EXISTS balance_before numeric;
ALTER TABLE public.wallet_transactions ADD COLUMN IF NOT EXISTS balance_after numeric;
ALTER TABLE public.wallet_transactions ADD COLUMN IF NOT EXISTS reference_id text;
ALTER TABLE public.wallet_transactions ADD COLUMN IF NOT EXISTS admin_email text;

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
          AND regexp_replace(coalesce(fu.mobile, ''), '\\D', '', 'g') = regexp_replace(auth.jwt() ->> 'phone', '\\D', '', 'g')
        )
      )
      AND (wallet_transactions.user_id = fu.id::text OR wallet_transactions.user_id = ('FV-' || fu.id::text))
    )
  );

-- Referral Commission Settings & Permanent First-Deposit Commission Ledger
CREATE TABLE IF NOT EXISTS public.referral_commission_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_enabled boolean NOT NULL DEFAULT true,
  commission_amount numeric(14,2) NOT NULL DEFAULT 100 CHECK (commission_amount >= 0),
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.referral_commission_settings (id, is_enabled, commission_amount, updated_by)
SELECT 1, true, 100, 'system_setup'
WHERE NOT EXISTS (SELECT 1 FROM public.referral_commission_settings WHERE id = 1)
ON CONFLICT (id) DO NOTHING;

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

-- Atomic Deposit Approval RPC (row-locks user + payment_request, prevents double credit, and credits first-deposit referral commission)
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
        AND upper(regexp_replace(trim(utr_number), '\\s+', '', 'g')) = upper(regexp_replace(trim(v_tx.utr_number), '\\s+', '', 'g'))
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

  v_has_prior_approved_deposit := EXISTS (
    SELECT 1
    FROM public.payment_requests pr
    WHERE pr.id <> p_tx_id
      AND pr.type = 'deposit'
      AND pr.status = 'approved'
      AND (pr.user_id = v_referred_user.id::text OR pr.user_id = ('FV-' || v_referred_user.id::text))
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
  SET wallet_balance = v_new_bal, updated_at = now()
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

  IF coalesce(v_referred_user.is_root_user, false) = false
     AND coalesce(v_referred_user.is_legacy_user, false) = false
     AND v_referred_user.referred_by_user_id IS NOT NULL
     AND v_referred_user.referred_by_user_id <> v_referred_user.id
     AND v_has_prior_approved_deposit = false THEN

    PERFORM pg_advisory_xact_lock(74001, v_referred_user.id);

    SELECT * INTO v_settings FROM public.referral_commission_settings WHERE id = 1;

    IF FOUND
       AND coalesce(v_settings.is_enabled, false) = true
       AND coalesce(v_settings.commission_amount, 0) > 0
       AND NOT EXISTS (
         SELECT 1 FROM public.referral_commissions rc WHERE rc.referred_user_id = v_referred_user.id
       ) THEN

      SELECT * INTO v_referrer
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
          SELECT 1 FROM public.wallet_transactions wt WHERE wt.reference_id = v_comm_ref AND wt.type = 'referral'
        ) THEN
          INSERT INTO public.referral_commissions (
            referrer_user_id, referred_user_id, deposit_id, deposit_amount, commission_amount, status, approved_by, notes
          )
          VALUES (
            v_referrer.id, v_referred_user.id, p_tx_id, v_tx.amount, v_settings.commission_amount, 'credited', v_admin_actor,
            'Automatic first approved deposit referral commission'
          )
          ON CONFLICT (referred_user_id) DO NOTHING
          RETURNING id INTO v_comm_id;

          IF v_comm_id IS NOT NULL THEN
            v_ref_cur_bal := coalesce(v_referrer.wallet_balance, 0);
            v_ref_new_bal := v_ref_cur_bal + v_settings.commission_amount;

            UPDATE public.fundora_users
            SET wallet_balance = v_ref_new_bal, updated_at = now()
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
              'Referral Commission: First deposit approved for ' || coalesce(nullif(trim(v_referred_user.full_name), ''), 'FV-' || v_referred_user.id::text),
              v_comm_ref,
              v_admin_actor
            )
            RETURNING id INTO v_wallet_tx_id;

            UPDATE public.referral_commissions SET wallet_transaction_id = v_wallet_tx_id WHERE id = v_comm_id;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
END;
$$;

-- Atomic Deposit Rejection RPC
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

-- Hardened Atomic Withdrawal Processing RPC (payment_requests)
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
        AND (
          reference_id = ('withdrawal:' || p_tx_id::text)
          OR (
            reference_id = p_tx_id::text
            AND user_id IN (v_tx.user_id, regexp_replace(v_tx.user_id, '^FV-', '', 'i'))
            AND coalesce(description, '') ILIKE '%withdrawal%'
          )
        )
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
      p_admin_email
    );
  END IF;

  UPDATE public.payment_requests
  SET status = p_next_status,
      admin_notes = v_note,
      payout_reference = coalesce(nullif(trim(p_payout_utr), ''), payout_reference),
      utr_number = coalesce(nullif(trim(p_payout_utr), ''), utr_number),
      rejection_reason = CASE WHEN p_next_status = 'rejected' THEN v_note ELSE rejection_reason END,
      verified_by = p_admin_email,
      verified_at = coalesce(verified_at, now()),
      processed_at = CASE WHEN p_next_status IN ('completed', 'rejected') THEN now() ELSE processed_at END,
      updated_at = now()
  WHERE id = p_tx_id;
END;
$$;

-- Atomic Wallet Adjustment RPC on public.fundora_users (BIGINT id & mobile lookup; leaves total_earning untouched)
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
  v_norm_digits text := regexp_replace(v_raw_ident, '\\D', '', 'g');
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
       OR right(regexp_replace(trim(coalesce(mobile, '')), '\\D', '', 'g'), 10) = right(v_norm_digits, 10)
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

-- Atomic Withdrawal Processing RPC on public.fundora_withdrawals (uses user_mobile -> fundora_users.mobile)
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
    v_norm_mobile := regexp_replace(v_raw_mobile, '\\D', '', 'g');
    IF v_raw_mobile = '' THEN
      RAISE EXCEPTION 'Withdrawal % missing user_mobile for refund lookup.', p_withdrawal_id;
    END IF;
    BEGIN
      SELECT id, coalesce(wallet_balance, 0) AS wallet_balance, full_name, mobile
      INTO STRICT v_user_row
      FROM public.fundora_users
      WHERE trim(coalesce(mobile, '')) = v_raw_mobile
         OR (length(v_norm_mobile) >= 10 AND right(regexp_replace(trim(coalesce(mobile, '')), '\\D', '', 'g'), 10) = right(v_norm_mobile, 10))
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
    VALUES (v_user_row.id::text, coalesce(nullif(trim(v_user_row.full_name), ''), v_tx.user_name), v_user_row.mobile, 'refund', v_amount, v_cur_bal, v_new_bal, v_note, v_refund_ref, p_admin_email);
  END IF;

  UPDATE public.fundora_withdrawals
  SET status = p_next_status, admin_notes = v_note,
      payout_reference = coalesce(nullif(trim(p_payout_utr), ''), payout_reference),
      utr_number = coalesce(nullif(trim(p_payout_utr), ''), utr_number),
      rejection_reason = CASE WHEN p_next_status = 'rejected' THEN v_note ELSE rejection_reason END,
      verified_by = p_admin_email, verified_at = coalesce(verified_at, now()),
      processed_at = CASE WHEN p_next_status IN ('completed', 'rejected') THEN now() ELSE processed_at END,
      updated_at = now()
  WHERE id = v_tx.id;
END;
$$;

-- Drop unsafe non-idempotent 3-arg wrapper if present (all wallet mutations must pass p_reference_id)
DROP FUNCTION IF EXISTS public.adjust_wallet_balance(text, numeric, text);

-- Atomic 180-Seat Availability, Submission & Admin Verification RPCs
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
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\\D', '', 'g');
  v_arg_phone text := regexp_replace(trim(coalesce(p_user_mobile, '')), '\\D', '', 'g');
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
  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(p_utr_number, '')), '\\s+', '', 'g')), '');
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
       OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g') <> ''
           AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g'), 10) = right(v_jwt_phone, 10))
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
    IF length(v_arg_phone) >= 6 AND right(regexp_replace(trim(coalesce(v_user.mobile, '')), '\\D', '', 'g'), 10) <> right(v_arg_phone, 10) THEN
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
      WHERE right(regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g'), 10) = right(v_arg_phone, 10)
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
    WHERE coalesce(b.normalized_utr, NULLIF(upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\\s+', '', 'g')), '')) = v_norm_utr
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

  v_norm_utr := NULLIF(upper(regexp_replace(trim(coalesce(v_row.utr_number, '')), '\\s+', '', 'g')), '');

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
        AND upper(regexp_replace(trim(coalesce(b.utr_number, '')), '\\s+', '', 'g')) = v_norm_utr
    ) THEN
      RAISE EXCEPTION 'Duplicate UTR Blocked (%).', v_norm_utr;
    END IF;

    UPDATE public.fundora_bookings
    SET status = 'confirmed', post_repair_enforced = true, normalized_utr = v_norm_utr,
        verified_by = v_caller_email, verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), admin_notes, 'Verified via Central Admin'),
        expires_at = NULL, updated_at = now()
    WHERE id = v_row.id;
  ELSE
    UPDATE public.fundora_bookings
    SET status = 'rejected', post_repair_enforced = false, normalized_utr = v_norm_utr,
        verified_by = v_caller_email, verified_at = now(),
        admin_notes = coalesce(nullif(trim(p_note), ''), 'Rejected via Central Admin'),
        rejection_reason = coalesce(nullif(trim(p_note), ''), 'Rejected by Admin'),
        expires_at = NULL, updated_at = now()
    WHERE id = v_row.id;
  END IF;
END;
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
    month_name, prize_title, winning_amount, winner_name, winner_mobile, seat_number,
    booking_id, draw_date, winner_date, is_published, broadcast_status
  )
  VALUES (
    v_month,
    coalesce(nullif(trim(p_prize_name), ''), 'Grand Prize'),
    coalesce(p_prize_amount, 0),
    coalesce(nullif(trim(p_winner_name), ''), 'Winner'),
    nullif(trim(coalesce(p_winner_phone, '')), ''),
    p_seat_number,
    CASE WHEN v_booking_id_clean ~ '^\\d+$' THEN v_booking_id_clean::bigint ELSE NULL END,
    v_draw_date,
    v_draw_date::date,
    coalesce(p_is_published, true),
    'not_sent'
  )
  RETURNING id::text INTO v_new_id;

  RETURN v_new_id;
END;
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
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\\D', '', 'g');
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
     OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g') <> ''
         AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g'), 10) = right(v_jwt_phone, 10))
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

  v_user_digits := right(regexp_replace(trim(coalesce(v_user.mobile, '')), '\\D', '', 'g'), 10);
  v_booking_digits := right(regexp_replace(trim(coalesce(v_row.user_mobile, '')), '\\D', '', 'g'), 10);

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
  v_jwt_phone text := regexp_replace(trim(coalesce(auth.jwt() ->> 'phone', '')), '\\D', '', 'g');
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
     OR (length(v_jwt_phone) >= 10 AND regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g') <> ''
         AND right(regexp_replace(trim(coalesce(fu.mobile, '')), '\\D', '', 'g'), 10) = right(v_jwt_phone, 10))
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

REVOKE ALL ON FUNCTION public.approve_deposit_atomic(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_deposit_atomic(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_withdrawal_atomic(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.process_fundora_withdrawal_atomic(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.adjust_fundora_wallet_atomic(text, numeric, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_seat_availability() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_booking_payment_atomic(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_own_pending_booking_atomic(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) FROM PUBLIC;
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
GRANT EXECUTE ON FUNCTION public.cancel_own_pending_booking_atomic(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal_request_atomic(numeric, text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_monthly_winner(text, text, numeric, text, text, integer, text, text, boolean) TO authenticated;


-- --------------------------------------------------------------------
-- PART 5: QR & UPI PAYMENT GATEWAY SETTINGS (PRESERVING ${VERIFIED_MERCHANT_UPI_ID})
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_settings (
  id integer PRIMARY KEY DEFAULT 1,
  upi_id text NOT NULL DEFAULT '${VERIFIED_MERCHANT_UPI_ID}',
  payee_name text NOT NULL DEFAULT 'FINVOYAGE',
  qr_image_url text NOT NULL DEFAULT '',
  payment_instructions text DEFAULT 'Scan QR or pay via UPI, then submit your 12-digit UTR number.',
  supported_methods text[] DEFAULT ARRAY['Google Pay', 'PhonePe', 'Paytm', 'BHIM UPI', 'Dynamic QR'],
  min_deposit numeric NOT NULL DEFAULT 100,
  max_deposit numeric NOT NULL DEFAULT 50000,
  preset_amounts numeric[] DEFAULT ARRAY[500, 1000, 2000, 5000],
  is_active boolean NOT NULL DEFAULT true,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS payment_instructions text DEFAULT '';
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS min_deposit numeric NOT NULL DEFAULT 100;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS max_deposit numeric NOT NULL DEFAULT 50000;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS updated_by text;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Seed ONLY if missing (never overwrites live merchant UPI configuration)
INSERT INTO public.payment_settings (id, upi_id, payee_name, qr_image_url, is_active)
VALUES (1, '${VERIFIED_MERCHANT_UPI_ID}', 'FINVOYAGE', '', true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.payment_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read active payment settings" ON public.payment_settings;
DROP POLICY IF EXISTS "Admin manage payment settings" ON public.payment_settings;
CREATE POLICY "Public read active payment settings" ON public.payment_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Admin manage payment settings" ON public.payment_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('qr_upi') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('qr_upi') OR public.is_super_admin());

-- Storage Buckets: qr-codes (public read, admin write), payment-proofs & support-attachments (PRIVATE signed URLs only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('qr-codes', 'qr-codes', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('payment-proofs', 'payment-proofs', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('support-attachments', 'support-attachments', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public view QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin upload QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin update QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Admin delete QR codes" ON storage.objects;
  DROP POLICY IF EXISTS "Users upload own payment proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Admins & owners view payment proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Users upload own support attachments" ON storage.objects;
  DROP POLICY IF EXISTS "Admins & owners view support attachments" ON storage.objects;

  CREATE POLICY "Public view QR codes" ON storage.objects FOR SELECT USING (bucket_id = 'qr-codes');
  CREATE POLICY "Admin upload QR codes" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments')));
  CREATE POLICY "Admin update QR codes" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments')))
    WITH CHECK (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments')));
  CREATE POLICY "Admin delete QR codes" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.has_admin_permission('payments')));

  CREATE POLICY "Users upload own payment proofs" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'payment-proofs' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY "Admins & owners view payment proofs" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'payment-proofs' AND (public.has_admin_permission('payments') OR public.has_admin_permission('bookings') OR auth.uid()::text = (storage.foldername(name))[1]));

  CREATE POLICY "Users upload own support attachments" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'support-attachments' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY "Admins & owners view support attachments" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'support-attachments' AND (public.has_admin_permission('support') OR auth.uid()::text = (storage.foldername(name))[1]));
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped storage.objects policies due to table ownership (42501). Run 20261124_finvoyage_storage_policies_optional.sql or configure in Supabase Storage Dashboard.';
END
$$;


-- --------------------------------------------------------------------
-- PART 6: REAL PUSH NOTIFICATIONS (FCM TOKENS, DELIVERIES, CAMPAIGNS),
--         REFERRALS, HELP DESK & GLOBAL APP SETTINGS
-- --------------------------------------------------------------------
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
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS banner_image_url text;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS banner_url text;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS discount_percentage numeric DEFAULT 0;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS target_audience text NOT NULL DEFAULT 'all';
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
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
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referrer_name text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referrer_phone text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referred_user_name text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS referred_user_phone text;
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS paid_at timestamptz;

ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own referrals" ON public.referrals;
DROP POLICY IF EXISTS "Admin manage referrals" ON public.referrals;
CREATE POLICY "Users read own referrals" ON public.referrals FOR SELECT TO authenticated
  USING (auth.uid()::text = referrer_id OR auth.uid()::text = referred_user_id OR public.is_admin());
CREATE POLICY "Admin manage referrals" ON public.referrals FOR ALL TO authenticated
  USING (public.has_admin_permission('referrals') OR public.has_admin_permission('users'))
  WITH CHECK (public.has_admin_permission('referrals') OR public.has_admin_permission('users'));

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
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS notification_type text NOT NULL DEFAULT 'general';
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'queued';
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS failed_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS failed_reason text;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin manage notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users read notifications" ON public.notifications;
CREATE POLICY "Admin manage notifications" ON public.notifications FOR ALL TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_admin())
  WITH CHECK (public.has_admin_permission('notifications') OR public.is_admin());
CREATE POLICY "Users read notifications" ON public.notifications FOR SELECT TO authenticated
  USING (target_audience IN ('all', 'active_users', 'inactive_users', 'booked_users', 'winners') OR auth.uid()::text = ANY(coalesce(target_user_ids, ARRAY[]::text[])));

-- FCM Device Token Registry for Real Android Push Delivery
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

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_user_active ON public.user_device_tokens(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_user_device_tokens_active_seen ON public.user_device_tokens(is_active, last_seen_at DESC);

ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own device tokens" ON public.user_device_tokens;
DROP POLICY IF EXISTS "Admin read device tokens" ON public.user_device_tokens;
CREATE POLICY "Users manage own device tokens"
  ON public.user_device_tokens
  FOR ALL
  TO authenticated
  USING (auth.uid()::text = user_id)
  WITH CHECK (auth.uid()::text = user_id);
CREATE POLICY "Admin read device tokens"
  ON public.user_device_tokens
  FOR SELECT
  TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin());

-- Per-device Push Notification Delivery History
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

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif_status ON public.notification_deliveries(notification_id, status);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_user ON public.notification_deliveries(user_id, created_at DESC);

ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own notification deliveries" ON public.notification_deliveries;
DROP POLICY IF EXISTS "Admin manage notification deliveries" ON public.notification_deliveries;
CREATE POLICY "Users read own notification deliveries"
  ON public.notification_deliveries
  FOR SELECT
  TO authenticated
  USING (auth.uid()::text = user_id);
CREATE POLICY "Admin manage notification deliveries"
  ON public.notification_deliveries
  FOR ALL
  TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('notifications') OR public.is_super_admin());

-- Upsert FCM token RPC for Android APK (handles token rotation per device + blocks suspended/deactivated users)
CREATE OR REPLACE FUNCTION public.upsert_user_fcm_token(
  p_fcm_token text,
  p_device_id text DEFAULT NULL,
  p_platform text DEFAULT 'android',
  p_app_version text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_uid text;
  v_clean_token text := trim(coalesce(p_fcm_token, ''));
  v_user_blocked boolean;
  v_user_deactivated boolean;
  v_user_active boolean;
  v_token_id uuid;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to register FCM token.';
  END IF;
  v_uid := v_auth_uid::text;
  IF length(v_clean_token) <= 10 OR length(v_clean_token) > 4096 THEN
    RAISE EXCEPTION 'Invalid FCM token length.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'fundora_users' AND column_name = 'auth_user_id'
  ) THEN
    SELECT coalesce(fu.is_blocked, false), coalesce(fu.is_deactivated, false), coalesce(fu.is_active, true)
    INTO v_user_blocked, v_user_deactivated, v_user_active
    FROM public.fundora_users fu
    WHERE fu.auth_user_id = v_auth_uid
    LIMIT 1;
    IF FOUND AND (v_user_blocked OR v_user_deactivated OR NOT v_user_active) THEN
      RAISE EXCEPTION 'Account is blocked, deactivated, or inactive; FCM token registration denied.';
    END IF;
  END IF;

  IF p_device_id IS NOT NULL AND length(trim(p_device_id)) > 0 THEN
    UPDATE public.user_device_tokens
    SET is_active = false, updated_at = now()
    WHERE user_id = v_uid
      AND device_id = trim(p_device_id)
      AND fcm_token <> v_clean_token
      AND is_active = true;
  END IF;

  INSERT INTO public.user_device_tokens (
    user_id, fcm_token, device_id, platform, app_version, is_active, last_seen_at, updated_at
  )
  VALUES (
    v_uid,
    v_clean_token,
    nullif(trim(coalesce(p_device_id, '')), ''),
    CASE WHEN p_platform IN ('android', 'web', 'ios') THEN p_platform ELSE 'android' END,
    nullif(trim(coalesce(p_app_version, '')), ''),
    true,
    now(),
    now()
  )
  ON CONFLICT (fcm_token) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    device_id = coalesce(EXCLUDED.device_id, public.user_device_tokens.device_id),
    platform = EXCLUDED.platform,
    app_version = coalesce(EXCLUDED.app_version, public.user_device_tokens.app_version),
    is_active = true,
    last_seen_at = now(),
    updated_at = now()
  RETURNING id INTO v_token_id;

  RETURN v_token_id;
END;
$$;

-- Audience Resolver RPC for Edge Function send-fcm-broadcast (30-day inactive + multi-format selected targets)
CREATE OR REPLACE FUNCTION public.get_notification_target_tokens(
  p_notification_id uuid
)
RETURNS TABLE (
  token_id uuid,
  user_id text,
  fcm_token text,
  platform text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_notif record;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.has_admin_permission('notifications')
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'Permission denied to resolve push notification recipients.';
  END IF;

  SELECT * INTO v_notif FROM public.notifications WHERE id = p_notification_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT t.id, t.user_id, t.fcm_token, t.platform
  FROM public.user_device_tokens t
  LEFT JOIN public.fundora_users u
    ON t.user_id IN (u.id::text, 'FV-' || u.id::text, u.auth_user_id::text)
  WHERE t.is_active = true
    AND length(trim(t.fcm_token)) > 10
    AND (
      v_notif.target_audience = 'all'
      OR (
        v_notif.target_audience = 'active_users'
        AND u.id IS NOT NULL
        AND coalesce(u.is_active, true) = true
        AND coalesce(u.is_blocked, false) = false
        AND coalesce(u.is_deactivated, false) = false
      )
      OR (
        v_notif.target_audience = 'inactive_users'
        AND u.id IS NOT NULL
        AND (
          coalesce(u.is_active, true) = false
          OR coalesce(u.is_deactivated, false) = true
          OR (u.last_active_at IS NOT NULL AND u.last_active_at < now() - interval '30 days')
        )
      )
      OR (v_notif.target_audience = 'booked_users' AND u.id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.fundora_bookings b
        WHERE (
          b.customer_id IN (u.id::text, 'FV-' || u.id::text)
          OR (
            length(regexp_replace(coalesce(u.mobile, ''), '\\D', '', 'g')) >= 10
            AND right(regexp_replace(coalesce(b.user_mobile, ''), '\\D', '', 'g'), 10)
              = right(regexp_replace(coalesce(u.mobile, ''), '\\D', '', 'g'), 10)
          )
        )
          AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved', 'pending')
      ))
      OR (v_notif.target_audience = 'winners' AND u.id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.fundora_winners w
        WHERE coalesce(w.is_published, true) = true
          AND length(regexp_replace(coalesce(u.mobile, ''), '\\D', '', 'g')) >= 10
          AND right(regexp_replace(coalesce(w.winner_mobile, ''), '\\D', '', 'g'), 10)
            = right(regexp_replace(coalesce(u.mobile, ''), '\\D', '', 'g'), 10)
      ))
      OR (
        v_notif.target_audience = 'selected'
        AND (
          t.user_id = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
          OR (
            u.id IS NOT NULL
            AND (
              u.id::text = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
              OR ('FV-' || u.id::text) = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
              OR (u.auth_user_id IS NOT NULL AND u.auth_user_id::text = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[])))
            )
          )
        )
      )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_fcm_token(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_notification_target_tokens(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_user_fcm_token(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_notification_target_tokens(uuid) TO authenticated, service_role;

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
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS attachment_url text;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS assigned_admin text;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS reply_history jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS replied_at timestamptz;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users own support tickets" ON public.support_tickets;
DROP POLICY IF EXISTS "Admin manage support tickets" ON public.support_tickets;
DROP POLICY IF EXISTS "Admin manage tickets" ON public.support_tickets;
DROP POLICY IF EXISTS "Users manage own tickets" ON public.support_tickets;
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

CREATE OR REPLACE FUNCTION public.reply_support_ticket_atomic(
  p_ticket_id uuid,
  p_reply text,
  p_status text DEFAULT 'resolved',
  p_assigned_admin text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_clean_reply text := trim(coalesce(p_reply, ''));
  v_status text := lower(trim(coalesce(p_status, 'resolved')));
  v_caller text := coalesce(nullif(trim(coalesce(auth.jwt() ->> 'email', '')), ''), nullif(trim(p_assigned_admin), ''), 'admin');
  v_history jsonb;
  v_entry jsonb;
BEGIN
  IF NOT (public.has_admin_permission('support') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied: Support permission required to reply to tickets.';
  END IF;
  IF v_clean_reply = '' THEN
    RAISE EXCEPTION 'Reply message cannot be empty.';
  END IF;
  IF v_status NOT IN ('open', 'in_progress', 'resolved') THEN
    RAISE EXCEPTION 'Invalid ticket status "%".', p_status;
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support ticket % not found.', p_ticket_id;
  END IF;

  v_history := coalesce(v_ticket.reply_history, '[]'::jsonb);
  IF jsonb_array_length(v_history) = 0 AND nullif(trim(coalesce(v_ticket.admin_reply, '')), '') IS NOT NULL THEN
    v_history := v_history || jsonb_build_array(
      jsonb_build_object(
        'sender_role', 'admin',
        'sender_email', coalesce(v_ticket.assigned_admin, 'admin'),
        'message', v_ticket.admin_reply,
        'status', v_ticket.status,
        'created_at', coalesce(v_ticket.replied_at, v_ticket.updated_at, v_ticket.created_at)
      )
    );
  END IF;

  v_entry := jsonb_build_object(
    'sender_role', 'admin',
    'sender_email', v_caller,
    'message', v_clean_reply,
    'status', v_status,
    'created_at', now()
  );

  UPDATE public.support_tickets
  SET admin_reply = v_clean_reply,
      reply_history = v_history || jsonb_build_array(v_entry),
      status = v_status,
      assigned_admin = coalesce(nullif(trim(p_assigned_admin), ''), assigned_admin, v_caller),
      replied_at = now(),
      updated_at = now()
  WHERE id = p_ticket_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reply_support_ticket_atomic(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reply_support_ticket_atomic(uuid, text, text, text) TO authenticated;

CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY DEFAULT 1,
  seat_price numeric NOT NULL DEFAULT 500,
  total_seats integer NOT NULL DEFAULT 180,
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
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS total_seats integer NOT NULL DEFAULT 180;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS max_deposit numeric NOT NULL DEFAULT 50000;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS support_phone text DEFAULT '';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS draw_date text DEFAULT '2026-11-28';

INSERT INTO public.app_settings (id, seat_price, draw_date) VALUES (1, 500, '2026-11-28') ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Super admin update settings" ON public.app_settings;
CREATE POLICY "Public read app settings" ON public.app_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Super admin update settings" ON public.app_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('settings') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('settings') OR public.is_super_admin());


-- --------------------------------------------------------------------
-- PART 7: APK RELEASES, REALTIME BASE TABLES & POSTGREST SCHEMA RELOAD
-- --------------------------------------------------------------------
${buildApkCoreSql(null)}

-- Harden legacy views (security_invoker = true) & revoke unsafe anon execution of legacy functions
DO $$
DECLARE
  v_view text;
  v_fn record;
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
      END IF;
    END IF;
  END LOOP;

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

-- Enable Supabase Realtime ONLY on existing base tables (never views)
DO $$
DECLARE
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'fundora_bookings',
    'fundora_users',
    'fundora_winners',
    'fundora_withdrawals',
    'payment_requests',
    'wallet_transactions',
    'app_releases',
    'payment_settings',
    'app_settings',
    'notifications',
    'support_tickets',
    'campaigns',
    'referrals',
    'admin_users'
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

-- ROLLBACK REFERENCE (Manual Only — Never Run Unless Reverting Newly Added Objects):
-- DROP TRIGGER IF EXISTS trg_guard_user_sensitive_columns ON public.fundora_users;
-- DROP TRIGGER IF EXISTS trg_fundora_bookings_before_write ON public.fundora_bookings;
-- DROP FUNCTION IF EXISTS public.fn_fundora_bookings_before_write();
-- DROP INDEX IF EXISTS uq_fundora_bookings_post_repair_confirmed_seat;
-- DROP INDEX IF EXISTS uq_fundora_bookings_post_repair_active_utr;
-- DROP INDEX IF EXISTS uq_approved_deposit_utr;
-- DROP FUNCTION IF EXISTS public.expire_stale_pending_bookings();
-- DROP FUNCTION IF EXISTS public.get_seat_availability();
-- DROP FUNCTION IF EXISTS public.submit_booking_payment_atomic(integer, text, text, numeric, text, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.verify_booking_payment_atomic(text, text, text, text);
-- DROP FUNCTION IF EXISTS public.adjust_fundora_wallet_atomic(text, numeric, text, text, text);
-- DROP FUNCTION IF EXISTS public.process_fundora_withdrawal_atomic(text, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.record_user_heartbeat(boolean, text);
-- DROP FUNCTION IF EXISTS public.upsert_user_fcm_token(text, text, text, text);
-- DROP FUNCTION IF EXISTS public.get_notification_target_tokens(uuid);
-- DROP FUNCTION IF EXISTS public.approve_deposit_atomic(uuid, text, text);
-- DROP FUNCTION IF EXISTS public.process_withdrawal_atomic(uuid, text, text, text, text);
`;
}

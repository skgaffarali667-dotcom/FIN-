-- ============================================================================
-- FINVOYAGE ADMIN PASSWORD RECOVERY RLS & UUID ALIGNMENT (MIGRATION 09)
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
--
-- PURPOSE:
--   Resolves "Access Denied: Regular FINVOYAGE user accounts cannot access Admin
--   controls" during Admin Password Recovery and AAL1 sign-in by ensuring:
--   1. public.admin_users has RLS enabled with explicit SELECT grant to authenticated.
--   2. Authenticated recovery/AAL1 sessions can SELECT strictly their own row in
--      public.admin_users by auth.uid() (matching id or user_id) OR JWT email.
--   3. Non-destructive backfill of public.admin_users.user_id from auth.users.id
--      where identifier matches auth.users.email.
--   4. Hardened AAL2 RBAC helpers (is_super_admin, is_admin, has_admin_permission)
--      continue requiring AAL2 MFA for all dashboard mutations and admin management.
-- ============================================================================

ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower ON public.admin_users(lower(identifier));
CREATE INDEX IF NOT EXISTS idx_admin_users_user_id ON public.admin_users(user_id) WHERE user_id IS NOT NULL;

-- Non-destructive backfill of auth.users UUID into admin_users.user_id
DO $$
BEGIN
  IF to_regclass('public.admin_users') IS NOT NULL AND to_regclass('auth.users') IS NOT NULL THEN
    UPDATE public.admin_users a
    SET user_id = au.id,
        updated_at = now()
    FROM auth.users au
    WHERE a.user_id IS NULL
      AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(au.email, '')));
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped auth.users backfill on public.admin_users due to privilege restrictions.';
END
$$;

-- Verified Super Admin Check (AAL2 MFA required; zero hardcoded email bypasses)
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
        OR (d.user_id IS NOT NULL AND d.user_id = auth.uid())
        OR lower(d.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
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
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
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
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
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
          OR (a.user_id IS NOT NULL AND a.user_id = auth.uid())
          OR lower(a.identifier) = lower(coalesce(auth.jwt() ->> 'email', ''))
        )
        AND coalesce(a.is_active, true) = true
        AND coalesce((a.permissions ->> perm_key)::boolean, false) = true
      )
    )
  );
$$;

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

-- Explicit table grants & RLS policies on public.admin_users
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

-- ============================================================================
-- FINVOYAGE MIGRATION 11 — FINAL ADMIN USERS RBAC, PRIVILEGES & RECOVERY RLS
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Supersedes       : 20261211_09_admin_recovery_rls_and_uuid_alignment.sql
--                    20261211_10_hardened_admin_recovery_rls.sql
--                    (Safe & idempotent whether Migration 09/10 were applied.)
--
-- SECURITY & COMPATIBILITY GUARANTEES:
--   1. Non-destructive & additive: preserves all financial, booking, wallet,
--      user, and admin records. Zero DROP TABLE / TRUNCATE / DELETE.
--   2. Explicit least-privilege table grants on public.admin_users:
--      - PUBLIC & anon : ALL revoked (zero access)
--      - authenticated : INSERT, TRUNCATE, TRIGGER, REFERENCES revoked;
--                        SELECT, UPDATE, DELETE granted (client INSERT stays
--                        blocked; admin creation stays server-side via the
--                        create-admin-user Edge Function using service_role)
--   3. Operation-specific RLS policies (no FOR ALL / wildcard policy drops):
--      - Replaces legacy "Super admin manage all admins" (FOR ALL) with
--        dedicated "Super admin update admins" (FOR UPDATE) and
--        "Super admin delete admins" (FOR DELETE) policies.
--      - Preserves "Admins read own or all if super admin" (FOR SELECT) for
--        AAL1 recovery self-read and AAL2 Super Admin read-all.
--      - Zero FOR INSERT policy on public.admin_users (default-deny INSERT).
--   4. Strict role consistency aligned with CHECK (role IN ('super_admin', 'admin')):
--      - is_super_admin() requires DB role = 'super_admin'
--      - is_admin() & has_admin_permission() accept DB roles ('super_admin', 'admin')
--   5. Strict UUID binding, active-only enforcement, AAL2 MFA on privileged
--      helpers, and zero standalone app_metadata bypass.
-- ============================================================================

-- 1. Schema compatibility guards on public.admin_users
ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE IF EXISTS public.admin_users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF to_regclass('public.admin_users') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower
      ON public.admin_users (lower(identifier));
    CREATE INDEX IF NOT EXISTS idx_admin_users_user_id
      ON public.admin_users (user_id) WHERE user_id IS NOT NULL;
  END IF;
END
$$;

-- 2. Non-destructive, collision-safe backfill of auth.users UUID into admin_users.user_id
DO $$
BEGIN
  IF to_regclass('public.admin_users') IS NOT NULL AND to_regclass('auth.users') IS NOT NULL THEN
    UPDATE public.admin_users a
    SET user_id = au.id,
        updated_at = now()
    FROM auth.users au
    WHERE a.user_id IS NULL
      AND au.deleted_at IS NULL
      AND nullif(trim(coalesce(au.email, '')), '') IS NOT NULL
      AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(au.email))
      AND NOT EXISTS (
        SELECT 1
        FROM public.admin_users existing_link
        WHERE existing_link.user_id = au.id
      );
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped auth.users backfill on public.admin_users due to privilege restrictions.';
END
$$;

-- 3. Hardened AAL2 Super Admin check
--    Requires AAL2 MFA + active DB row with role = 'super_admin' + strict UUID binding.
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
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users d
      WHERE coalesce(d.is_active, true) = false
        AND (
          d.user_id = auth.uid()
          OR d.id = auth.uid()::text
          OR (
            nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
            AND lower(trim(d.identifier)) = lower(trim(auth.jwt() ->> 'email'))
          )
        )
    )
    AND EXISTS (
      SELECT 1
      FROM public.admin_users a
      WHERE coalesce(a.is_active, true) = true
        AND lower(trim(coalesce(a.role, ''))) = 'super_admin'
        AND (
          (a.user_id IS NOT NULL AND a.user_id = auth.uid())
          OR (
            a.user_id IS NULL
            AND (
              a.id = auth.uid()::text
              OR (
                nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
                AND lower(trim(a.identifier)) = lower(trim(auth.jwt() ->> 'email'))
              )
            )
          )
        )
    )
  );
$$;

-- 4. Hardened AAL2 Active Admin check (strictly 'super_admin' | 'admin')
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
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users d
      WHERE coalesce(d.is_active, true) = false
        AND (
          d.user_id = auth.uid()
          OR d.id = auth.uid()::text
          OR (
            nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
            AND lower(trim(d.identifier)) = lower(trim(auth.jwt() ->> 'email'))
          )
        )
    )
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE coalesce(a.is_active, true) = true
          AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'admin')
          AND (
            (a.user_id IS NOT NULL AND a.user_id = auth.uid())
            OR (
              a.user_id IS NULL
              AND (
                a.id = auth.uid()::text
                OR (
                  nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
                  AND lower(trim(a.identifier)) = lower(trim(auth.jwt() ->> 'email'))
                )
              )
            )
          )
      )
    )
  );
$$;

-- 5. Hardened AAL2 Granular Permission check (strictly 'super_admin' | 'admin')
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
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_users d
      WHERE coalesce(d.is_active, true) = false
        AND (
          d.user_id = auth.uid()
          OR d.id = auth.uid()::text
          OR (
            nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
            AND lower(trim(d.identifier)) = lower(trim(auth.jwt() ->> 'email'))
          )
        )
    )
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE coalesce(a.is_active, true) = true
          AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'admin')
          AND coalesce((a.permissions ->> perm_key)::boolean, false) = true
          AND (
            (a.user_id IS NOT NULL AND a.user_id = auth.uid())
            OR (
              a.user_id IS NULL
              AND (
                a.id = auth.uid()::text
                OR (
                  nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
                  AND lower(trim(a.identifier)) = lower(trim(auth.jwt() ->> 'email'))
                )
              )
            )
          )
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

-- 6. Explicit least-privilege table grants on public.admin_users
--    Client INSERT stays strictly revoked; server-side creation runs via service_role.
--    SELECT enables recovery/login self-read; UPDATE/DELETE enable AAL2 Super Admin UI actions.
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon;
REVOKE INSERT, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.admin_users FROM authenticated;
GRANT SELECT, UPDATE, DELETE ON TABLE public.admin_users TO authenticated;

-- 7. Surgical, operation-specific RLS policies on public.admin_users
--    Drops legacy FOR ALL policy "Super admin manage all admins" so client INSERT
--    is denied at both GRANT and RLS layers without touching unrelated policies.
DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin manage all admins" ON public.admin_users;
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
      AND coalesce(is_active, true) = true
      AND (
        (user_id IS NOT NULL AND user_id = auth.uid())
        OR (
          user_id IS NULL
          AND (
            id = auth.uid()::text
            OR (
              nullif(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), '') IS NOT NULL
              AND lower(trim(identifier)) = lower(trim(auth.jwt() ->> 'email'))
            )
          )
        )
      )
    )
  );

CREATE POLICY "Super admin update admins"
  ON public.admin_users
  FOR UPDATE
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY "Super admin delete admins"
  ON public.admin_users
  FOR DELETE
  TO authenticated
  USING (public.is_super_admin());

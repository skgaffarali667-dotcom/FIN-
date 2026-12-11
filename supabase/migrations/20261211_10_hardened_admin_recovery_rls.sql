-- ============================================================================
-- FINVOYAGE MIGRATION 10 — HARDENED ADMIN RECOVERY RLS & UUID ALIGNMENT
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Supersedes       : 20261211_09_admin_recovery_rls_and_uuid_alignment.sql
--                    (Safe & idempotent whether Migration 09 was applied or not.)
--
-- SECURITY & COMPATIBILITY GUARANTEES:
--   1. Non-destructive & additive: preserves all financial, booking, wallet,
--      user, and admin records. Zero DROP TABLE / TRUNCATE / DELETE.
--   2. Least-privilege grants: grants ONLY SELECT on public.admin_users to
--      authenticated and explicitly revokes INSERT, TRUNCATE, TRIGGER, REFERENCES
--      (admin creation remains strictly server-side via create-admin-user).
--   3. Preserves existing RLS policies: replaces ONLY the named SELECT policy
--      "Admins read own or all if super admin" without looping/dropping others.
--   4. Strict UUID binding: once public.admin_users.user_id is populated, a
--      conflicting auth.uid() can NEVER authorize or read via email fallback.
--   5. Database-backed Super Admin verification: removes standalone app_metadata
--      claim bypass from is_super_admin() so an active public.admin_users row
--      with role = 'super_admin' AND AAL2 MFA is always mandatory.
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

-- 3. Hardened AAL2 Super Admin check (requires AAL2 MFA + active DB super_admin row;
--    NEVER authorizes solely from app_metadata and NEVER authorizes conflicting user_id)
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
        AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'superadmin')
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

-- 4. Hardened AAL2 Active Admin check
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
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE coalesce(a.is_active, true) = true
          AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'superadmin', 'admin', 'sub_admin', 'subadmin')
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

-- 5. Hardened AAL2 Granular Permission check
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
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE coalesce(a.is_active, true) = true
          AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'superadmin', 'admin', 'sub_admin', 'subadmin')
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

-- 6. Least-privilege table grants (SELECT only added for recovery/verification; never grant INSERT)
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon;
REVOKE INSERT, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.admin_users FROM authenticated;
GRANT SELECT ON TABLE public.admin_users TO authenticated;

-- 7. Surgical RLS policy updates (preserves existing unrelated/management policies)
DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;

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

-- Ensure Super Admin management remains available if the target database had 0 policies,
-- without overwriting an existing management policy or enabling client-side INSERT.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'admin_users'
      AND policyname = 'Super admin manage all admins'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'admin_users'
        AND policyname = 'Super admin update admins'
    ) THEN
      CREATE POLICY "Super admin update admins"
        ON public.admin_users
        FOR UPDATE
        TO authenticated
        USING (public.is_super_admin())
        WITH CHECK (public.is_super_admin());
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'admin_users'
        AND policyname = 'Super admin delete admins'
    ) THEN
      CREATE POLICY "Super admin delete admins"
        ON public.admin_users
        FOR DELETE
        TO authenticated
        USING (public.is_super_admin());
    END IF;
  END IF;
END
$$;

-- ============================================================================
-- FINVOYAGE MIGRATION 12 — LIVE SCHEMA RECONCILED ADMIN USERS SECURITY & RLS
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Supersedes       : Migrations 09, 10, and 11 (Do NOT run 09/10/11 unchanged)
--
-- VERIFIED LIVE PUBLIC.ADMIN_USERS SCHEMA (PRESERVED WITHOUT ALTERATIONS):
--   id           text PRIMARY KEY   (stores auth.users.id::text for linked admins)
--   identifier   text NOT NULL
--   full_name    text NOT NULL
--   password_has text NOT NULL      (never exposed or granted to anon/authenticated)
--   role         text NOT NULL
--   permissions  jsonb NOT NULL
--   is_active    boolean NOT NULL
--   created_by   text NULL
--   created_at   timestamptz NOT NULL
--   updated_at   timestamptz NOT NULL
--
-- NON-DESTRUCTIVE & LIVE-SCHEMA GUARANTEES:
--   1. Zero ADD/DROP/RENAME COLUMN (no user_id, no password_hash assumed).
--   2. Zero DROP TABLE / TRUNCATE / DELETE of existing admin or user records.
--   3. Preserves Verified Super Admin:
--        id = 'a2163b72-9f0a-4352-9472-b574858e500e'
--        identifier = 'skimraiali786@gmail.com'
--        role = 'super_admin', is_active = true
--   4. Zero RLS recursion: policy conflict checks live inside a zero-argument
--      SECURITY DEFINER helper (`has_no_conflicting_admin_identity()`).
--   5. Fail-closed email verification: `is_verified_admin_auth_user()` verifies
--      `auth.users.email_confirmed_at IS NOT NULL` and returns `false` on error.
--   6. Explicit table-level AND column-level privilege inspection/revocation
--      so `password_has` is completely inaccessible to `anon` & `authenticated`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SECTION 1: PREFLIGHT DIAGNOSTICS, GRANT AUDIT & UNKNOWN POLICY GATE
--            (Runs BEFORE altering any privileges, functions, or policies)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_cols text;
  v_admin_count bigint := 0;
  v_super_exists boolean := false;
  v_unlinked_count bigint := 0;
  v_existing_policies text;
  v_unknown_policies text;
  v_existing_triggers text;
  v_bad_triggers text;
  v_stale_fn_defs text;
  v_existing_table_grants text;
  v_existing_col_grants text;
BEGIN
  IF to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users table does not exist.';
  END IF;

  SELECT string_agg(req_col, ', ')
  INTO v_missing_cols
  FROM unnest(ARRAY[
    'id',
    'identifier',
    'full_name',
    'password_has',
    'role',
    'permissions',
    'is_active',
    'created_by',
    'created_at',
    'updated_at'
  ]) AS req_col
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'admin_users'
      AND c.column_name = req_col
  );

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users is missing expected live column(s): %', v_missing_cols;
  END IF;

  SELECT count(*) INTO v_admin_count FROM public.admin_users;

  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE id = 'a2163b72-9f0a-4352-9472-b574858e500e'
      AND lower(trim(identifier)) = 'skimraiali786@gmail.com'
      AND lower(trim(role)) = 'super_admin'
      AND is_active = true
  ) INTO v_super_exists;

  IF NOT v_super_exists THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Verified Super Admin row (id=a2163b72-9f0a-4352-9472-b574858e500e, skimraiali786@gmail.com, super_admin, active) was not found. Aborting safely.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.admin_users c
    WHERE (
      lower(trim(c.id)) = 'a2163b72-9f0a-4352-9472-b574858e500e'
      OR lower(trim(coalesce(c.identifier, ''))) = 'skimraiali786@gmail.com'
    )
    AND (
      coalesce(c.is_active, true) = false
      OR lower(trim(c.id)) <> 'a2163b72-9f0a-4352-9472-b574858e500e'
      OR lower(trim(coalesce(c.identifier, ''))) <> 'skimraiali786@gmail.com'
    )
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Conflicting or duplicate admin_users row detected for Verified Super Admin (a2163b72-9f0a-4352-9472-b574858e500e / skimraiali786@gmail.com). Resolve conflict before applying Migration 12.';
  END IF;

  IF to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: auth.users relation is missing or inaccessible.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = 'a2163b72-9f0a-4352-9472-b574858e500e'::uuid
      AND u.deleted_at IS NULL
      AND u.email_confirmed_at IS NOT NULL
      AND lower(trim(coalesce(u.email, ''))) = 'skimraiali786@gmail.com'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Verified Super Admin auth.users record (a2163b72-9f0a-4352-9472-b574858e500e / skimraiali786@gmail.com) is missing, deleted, or unconfirmed in auth.users.';
  END IF;

  SELECT count(*)
  INTO v_unlinked_count
  FROM public.admin_users a
  WHERE NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id::text = a.id
      AND u.deleted_at IS NULL
  );

  SELECT coalesce(
    string_agg(format('%I (%s %s -> %s)', policyname, permissive, cmd, array_to_string(roles, ',')), '; '),
    'NONE'
  )
  INTO v_existing_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'admin_users';

  -- Stop BEFORE changing privileges if any unknown policy exists (never silently drop unknown policies)
  SELECT string_agg(
    format(
      '%I [permissive=%s, cmd=%s, roles=%s, qual=%s, with_check=%s]',
      policyname,
      permissive,
      cmd,
      array_to_string(roles, ','),
      coalesce(qual, 'NULL'),
      coalesce(with_check, 'NULL')
    ),
    '; '
  )
  INTO v_unknown_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'admin_users'
    AND policyname NOT IN (
      'Admins read own or all if super admin',
      'Super admin manage all admins',
      'Super admin update admins',
      'Super admin delete admins'
    );

  IF v_unknown_policies IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES: Unknown existing RLS policy(ies) detected on public.admin_users: %. Inspect and drop or reconcile manually before applying Migration 12.', v_unknown_policies;
  END IF;

  -- Inspect existing non-internal triggers on public.admin_users and abort if any references nonexistent columns
  SELECT coalesce(string_agg(format('%I -> %s', t.tgname, p.oid::regprocedure), '; '), 'NONE')
  INTO v_existing_triggers
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid = 'public.admin_users'::regclass
    AND NOT t.tgisinternal;

  SELECT string_agg(format('%I (%s)', t.tgname, p.oid::regprocedure), '; ')
  INTO v_bad_triggers
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid = 'public.admin_users'::regclass
    AND NOT t.tgisinternal
    AND pg_get_functiondef(p.oid) ~* '\y(user_id|password_hash)\y';

  IF v_bad_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES: Trigger(s) on public.admin_users reference nonexistent column (user_id/password_hash): %. Drop or update trigger(s) manually first.', v_bad_triggers;
  END IF;

  -- Detect stale helper functions in live DB referencing user_id (Section 2 will replace them cleanly)
  SELECT coalesce(string_agg(p.oid::regprocedure::text, ', '), 'NONE')
  INTO v_stale_fn_defs
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'is_verified_admin_auth_user',
      'has_no_conflicting_admin_identity',
      'is_super_admin',
      'is_admin',
      'has_admin_permission',
      'is_finvoyage_admin'
    )
    AND pg_get_functiondef(p.oid) ~* '\yuser_id\y';

  SELECT coalesce(string_agg(format('%s:%s', grantee, privilege_type), ', '), 'NONE')
  INTO v_existing_table_grants
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee IN ('PUBLIC', 'anon', 'authenticated');

  SELECT coalesce(string_agg(format('%s.%s:%s', grantee, column_name, privilege_type), ', '), 'NONE')
  INTO v_existing_col_grants
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee IN ('PUBLIC', 'anon', 'authenticated');

  RAISE NOTICE 'FINVOYAGE PREFLIGHT OK: admins=%, unlinked_id_rows=%, policies=[%], triggers=[%], stale_user_id_helpers=[%], table_grants=[%], column_grants=[%]',
    v_admin_count, v_unlinked_count, v_existing_policies, v_existing_triggers, v_stale_fn_defs, v_existing_table_grants, v_existing_col_grants;
END
$$;

-- Safe expression index only (never alters columns or data)
CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower
  ON public.admin_users (lower(identifier));

-- ----------------------------------------------------------------------------
-- SECTION 2: FAIL-CLOSED AUTH & ZERO-RECURSION SECURITY DEFINER HELPERS
--            (Links strictly via public.admin_users.id = auth.uid()::text)
-- ----------------------------------------------------------------------------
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
    -- Fail closed if auth.users verification cannot be confirmed; never trust user_metadata
    RETURN false;
END
$$;

-- Zero-argument conflict detector executed under SECURITY DEFINER (no RLS recursion,
-- no caller-controlled arguments to prevent email/UUID enumeration).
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
        AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'admin')
        AND coalesce(a.is_active, true) = true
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
    auth.uid() IS NOT NULL
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND public.is_verified_admin_auth_user()
    AND public.has_no_conflicting_admin_identity()
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM public.admin_users a
        WHERE lower(trim(a.id)) = lower(trim(auth.uid()::text))
          AND lower(trim(coalesce(a.identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
          AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'admin')
          AND coalesce(a.is_active, true) = true
          AND nullif(trim(coalesce(perm_key, '')), '') IS NOT NULL
          AND jsonb_typeof(a.permissions -> perm_key) = 'boolean'
          AND (a.permissions ->> perm_key)::boolean = true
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

-- ----------------------------------------------------------------------------
-- SECTION 3: LEAST-PRIVILEGE TABLE & COLUMN GRANTS (password_has ISOLATION)
-- ----------------------------------------------------------------------------
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

-- Inspect pre-rebuild authenticated column privileges, then revoke ALL
-- table-level AND column-level privileges from PUBLIC, anon, and authenticated.
DO $$
DECLARE
  v_auth_col_privs text;
  v_col text;
BEGIN
  SELECT coalesce(string_agg(format('%s:%s', column_name, privilege_type), ', '), 'NONE')
  INTO v_auth_col_privs
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee = 'authenticated';

  RAISE NOTICE 'FINVOYAGE AUDIT: pre-rebuild authenticated column_privileges=[%]', v_auth_col_privs;

  FOR v_col IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'admin_users'
  LOOP
    EXECUTE format(
      'REVOKE ALL (%I) ON TABLE public.admin_users FROM PUBLIC, anon, authenticated',
      v_col
    );
  END LOOP;
END
$$;

REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;
REVOKE ALL (password_has) ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  identifier,
  full_name,
  role,
  permissions,
  is_active,
  created_by,
  created_at,
  updated_at
) ON TABLE public.admin_users TO authenticated;

GRANT UPDATE (
  full_name,
  role,
  permissions,
  is_active,
  updated_at
) ON TABLE public.admin_users TO authenticated;

GRANT DELETE ON TABLE public.admin_users TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 4: NARROW NON-RECURSIVE RLS POLICIES (ONLY KNOWN FINVOYAGE POLICIES)
-- ----------------------------------------------------------------------------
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
      AND public.is_verified_admin_auth_user()
      AND public.has_no_conflicting_admin_identity()
      AND coalesce(is_active, true) = true
      AND lower(trim(id)) = lower(trim(auth.uid()::text))
      AND lower(trim(coalesce(identifier, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
    )
  );

CREATE POLICY "Super admin update admins"
  ON public.admin_users
  FOR UPDATE
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (
    public.is_super_admin()
    AND lower(trim(coalesce(role, ''))) IN ('super_admin', 'admin')
    AND (
      (
        lower(trim(id)) <> lower(trim(auth.uid()::text))
        AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
      )
      OR (
        lower(trim(coalesce(role, ''))) = 'super_admin'
        AND coalesce(is_active, false) = true
      )
    )
  );

CREATE POLICY "Super admin delete admins"
  ON public.admin_users
  FOR DELETE
  TO authenticated
  USING (
    public.is_super_admin()
    AND lower(trim(id)) <> lower(trim(auth.uid()::text))
    AND lower(trim(coalesce(role, ''))) <> 'super_admin'
  );

-- ----------------------------------------------------------------------------
-- SECTION 5: POST-APPLY SECURITY ASSERTIONS (TABLE GRANTS, COLUMN GRANTS & RLS)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_rls_enabled boolean := false;
  v_conflict_policies text;
  v_policy_count integer := 0;
  v_public_anon_tbl_privs bigint := 0;
  v_public_anon_col_privs bigint := 0;
  v_bad_auth_tbl_privs text;
  v_pw_col_privs bigint := 0;
  v_bad_auth_col_privs text;
  v_stale_fns text;
  v_stale_pols text;
  v_super_preserved boolean := false;
BEGIN
  SELECT relrowsecurity
  INTO v_rls_enabled
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'admin_users';

  IF NOT coalesce(v_rls_enabled, false) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: RLS is not enabled on public.admin_users.';
  END IF;

  SELECT string_agg(format('%I (%s %s -> %s)', policyname, permissive, cmd, array_to_string(roles, ',')), ', ')
  INTO v_conflict_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'admin_users'
    AND (
      policyname NOT IN (
        'Admins read own or all if super admin',
        'Super admin update admins',
        'Super admin delete admins'
      )
      OR permissive <> 'PERMISSIVE'
      OR cmd IN ('ALL', 'INSERT')
      OR roles::text[] <> ARRAY['authenticated']
    );

  IF v_conflict_policies IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Invalid or conflicting RLS policy on public.admin_users: %', v_conflict_policies;
  END IF;

  SELECT count(*)
  INTO v_policy_count
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'admin_users';

  IF v_policy_count <> 3 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected exactly 3 RLS policies on public.admin_users, found %.', v_policy_count;
  END IF;

  SELECT count(*)
  INTO v_public_anon_tbl_privs
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee IN ('PUBLIC', 'anon');

  IF v_public_anon_tbl_privs > 0 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: PUBLIC or anon still holds table-level grants on public.admin_users.';
  END IF;

  SELECT count(*)
  INTO v_public_anon_col_privs
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee IN ('PUBLIC', 'anon');

  IF v_public_anon_col_privs > 0 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: PUBLIC or anon still holds column-level grants on public.admin_users.';
  END IF;

  SELECT string_agg(privilege_type, ', ')
  INTO v_bad_auth_tbl_privs
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee = 'authenticated'
    AND privilege_type <> 'DELETE';

  IF v_bad_auth_tbl_privs IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: authenticated holds disallowed table-level privilege(s): %', v_bad_auth_tbl_privs;
  END IF;

  SELECT count(*)
  INTO v_pw_col_privs
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND column_name IN ('password_has', 'password_hash')
    AND grantee IN ('PUBLIC', 'anon', 'authenticated');

  IF v_pw_col_privs > 0 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: password_has column privilege still exposed to PUBLIC/anon/authenticated.';
  END IF;

  SELECT string_agg(format('%s:%s', column_name, privilege_type), ', ')
  INTO v_bad_auth_col_privs
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name = 'admin_users'
    AND grantee = 'authenticated'
    AND NOT (
      (
        privilege_type = 'SELECT'
        AND column_name IN ('id', 'identifier', 'full_name', 'role', 'permissions', 'is_active', 'created_by', 'created_at', 'updated_at')
      )
      OR (
        privilege_type = 'UPDATE'
        AND column_name IN ('full_name', 'role', 'permissions', 'is_active', 'updated_at')
      )
    );

  IF v_bad_auth_col_privs IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: authenticated holds unexpected column privilege(s): %', v_bad_auth_col_privs;
  END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ')
  INTO v_stale_fns
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'is_verified_admin_auth_user',
      'has_no_conflicting_admin_identity',
      'is_super_admin',
      'is_admin',
      'has_admin_permission',
      'is_finvoyage_admin'
    )
    AND pg_get_functiondef(p.oid) ~* '\y(user_id|password_hash)\y';

  IF v_stale_fns IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Helper function(s) still reference nonexistent user_id/password_hash: %', v_stale_fns;
  END IF;

  SELECT string_agg(policyname, ', ')
  INTO v_stale_pols
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'admin_users'
    AND (
      coalesce(qual, '') ~* '\y(user_id|password_hash)\y'
      OR coalesce(with_check, '') ~* '\y(user_id|password_hash)\y'
    );

  IF v_stale_pols IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: RLS policy(ies) on public.admin_users still reference nonexistent user_id/password_hash: %', v_stale_pols;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE id = 'a2163b72-9f0a-4352-9472-b574858e500e'
      AND lower(trim(identifier)) = 'skimraiali786@gmail.com'
      AND lower(trim(role)) = 'super_admin'
      AND is_active = true
  ) INTO v_super_preserved;

  IF NOT v_super_preserved THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Verified Super Admin row was altered or removed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = 'a2163b72-9f0a-4352-9472-b574858e500e'::uuid
      AND u.deleted_at IS NULL
      AND u.email_confirmed_at IS NOT NULL
      AND lower(trim(coalesce(u.email, ''))) = 'skimraiali786@gmail.com'
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Super Admin auth.users verification check failed (ensure executing role has SELECT on auth.users).';
  END IF;
END
$$;

-- ============================================================================
-- ROLLBACK REFERENCE (MANUAL ONLY — DO NOT RUN AUTOMATICALLY)
-- ============================================================================
-- To revert only the policies and helper functions added by Migration 12:
--   DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
--   DROP POLICY IF EXISTS "Super admin update admins" ON public.admin_users;
--   DROP POLICY IF EXISTS "Super admin delete admins" ON public.admin_users;
--   DROP FUNCTION IF EXISTS public.has_no_conflicting_admin_identity();
--   DROP FUNCTION IF EXISTS public.is_verified_admin_auth_user();
-- ============================================================================

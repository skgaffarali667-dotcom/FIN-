-- ============================================================================
-- FINVOYAGE MIGRATION 12 — FINAL LIVE SCHEMA ADMIN SECURITY, RBAC & SUB-ADMIN CAP
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Supersedes       : Migrations 09, 10, and 11 (Do NOT run 09/10/11 unchanged)
--
-- CONFIRMED LIVE PUBLIC.ADMIN_USERS SCHEMA (PRESERVED WITHOUT ALTERATIONS):
--   id            text PRIMARY KEY   (matches auth.users.id::text)
--   identifier    text NOT NULL
--   full_name     text NOT NULL
--   password_hash text NOT NULL      (NEVER granted to PUBLIC/anon/authenticated)
--   role          text NOT NULL      (CHECK permits super_admin, sub_admin, admin)
--   permissions   jsonb NOT NULL
--   is_active     boolean NOT NULL
--   created_by    text NULL
--   created_at    timestamptz NOT NULL
--   updated_at    timestamptz NOT NULL
--
-- NON-DESTRUCTIVE & SECURITY GUARANTEES:
--   1. Transaction-safe (BEGIN ... COMMIT) with zero ADD/DROP/RENAME COLUMN.
--   2. Zero DROP TABLE / TRUNCATE / DELETE of any existing user or admin data.
--   3. Preserves & protects the single Verified Super Admin row:
--        id = 'a2163b72-9f0a-4352-9472-b574858e500e'
--        identifier = 'skimraiali786@gmail.com'
--        role = 'super_admin', is_active = true
--      Neither Sub-Admins nor any client/SQL update/delete can modify or remove it.
--   4. Enforces strictly 1 Super Admin (partial unique index + trigger) and
--      maximum 10 Sub-Admins (BEFORE INSERT trigger serialized via pg_advisory_xact_lock).
--   5. Valid PostgreSQL column-level privilege syntax isolating password_hash
--      and any secret/hash column from PUBLIC, anon, and authenticated.
--   6. Explicit non-recursive RLS policies for SELECT, INSERT, UPDATE, DELETE.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1: PREFLIGHT DIAGNOSTICS, GRANT AUDIT & UNKNOWN POLICY/TRIGGER GATE
--            (Runs BEFORE altering any privileges, functions, constraints, or policies)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_cols text;
  v_live_columns text;
  v_admin_count bigint := 0;
  v_super_count bigint := 0;
  v_subadmin_count bigint := 0;
  v_bad_roles text;
  v_super_exists boolean := false;
  v_unlinked_count bigint := 0;
  v_existing_policies text;
  v_unknown_policies text;
  v_existing_triggers text;
  v_bad_triggers text;
  v_unknown_triggers text;
  v_stale_fn_defs text;
  v_existing_table_grants text;
  v_existing_col_grants text;
BEGIN
  IF to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users table does not exist.';
  END IF;

  SELECT coalesce(
    string_agg(
      format('%s:%s(%s)', c.column_name, c.data_type, CASE WHEN c.is_nullable = 'NO' THEN 'NOT NULL' ELSE 'NULL' END),
      ', ' ORDER BY c.ordinal_position
    ),
    'NONE'
  )
  INTO v_live_columns
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'admin_users';

  SELECT string_agg(req_col, ', ')
  INTO v_missing_cols
  FROM unnest(ARRAY[
    'id',
    'identifier',
    'full_name',
    'password_hash',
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
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users is missing expected live column(s): % (live_columns=[%])', v_missing_cols, v_live_columns;
  END IF;

  SELECT count(*) INTO v_admin_count FROM public.admin_users;

  SELECT count(*)
  INTO v_super_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) = 'super_admin';

  SELECT count(*)
  INTO v_subadmin_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin');

  SELECT string_agg(DISTINCT coalesce(role, '<NULL>'), ', ')
  INTO v_bad_roles
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) NOT IN ('super_admin', 'sub_admin', 'admin');

  IF v_bad_roles IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Unexpected role value(s) in public.admin_users: %', v_bad_roles;
  END IF;

  IF v_super_count <> 1 THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Expected exactly 1 super_admin row in public.admin_users, found %.', v_super_count;
  END IF;

  IF v_subadmin_count > 10 THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Found % Sub-Admin rows (exceeds maximum 10). Resolve excess rows before applying Migration 12.', v_subadmin_count;
  END IF;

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

  -- Never silently drop unknown policies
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
      'Super admin insert sub admins',
      'Super admin update admins',
      'Super admin delete admins'
    );

  IF v_unknown_policies IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES: Unknown existing RLS policy(ies) detected on public.admin_users: %. Inspect and reconcile manually before applying Migration 12.', v_unknown_policies;
  END IF;

  -- Never silently drop unknown triggers; abort on broken trigger definitions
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
    AND pg_get_functiondef(p.oid) ~* '\yuser_id\y';

  IF v_bad_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES: Trigger(s) on public.admin_users reference nonexistent user_id column: %. Update or drop manually first.', v_bad_triggers;
  END IF;

  SELECT string_agg(format('%I (%s)', t.tgname, p.oid::regprocedure), '; ')
  INTO v_unknown_triggers
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid = 'public.admin_users'::regclass
    AND NOT t.tgisinternal
    AND t.tgname NOT IN ('trg_admin_users_security_invariants');

  IF v_unknown_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES: Unknown existing trigger(s) detected on public.admin_users: %. Inspect and reconcile manually before applying Migration 12.', v_unknown_triggers;
  END IF;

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

  RAISE NOTICE 'FINVOYAGE PREFLIGHT OK: live_columns=[%], admins=%, super_admins=%, sub_admins=%, unlinked_id_rows=%, policies=[%], triggers=[%], stale_user_id_helpers=[%], table_grants=[%], column_grants=[%]',
    v_live_columns, v_admin_count, v_super_count, v_subadmin_count, v_unlinked_count, v_existing_policies, v_existing_triggers, v_stale_fn_defs, v_existing_table_grants, v_existing_col_grants;
END
$$;

-- Safe indexes (never alters existing columns or deletes data)
CREATE INDEX IF NOT EXISTS idx_admin_users_identifier_lower
  ON public.admin_users (lower(identifier));

-- Enforce at most ONE super_admin row globally at index level
CREATE UNIQUE INDEX IF NOT EXISTS uidx_admin_users_single_super_admin
  ON public.admin_users ((1))
  WHERE lower(trim(role)) = 'super_admin';

-- ----------------------------------------------------------------------------
-- SECTION 2: RECONCILE ROLE CHECK CONSTRAINT (PERMIT super_admin, sub_admin, admin)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.admin_users'::regclass
      AND c.contype = 'c'
      AND (
        c.conname = 'chk_admin_users_role_allowed'
        OR pg_get_constraintdef(c.oid) ~* '\yrole\y'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.admin_users DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.admin_users
    ADD CONSTRAINT chk_admin_users_role_allowed
    CHECK (role IN ('super_admin', 'sub_admin', 'admin'));
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 3: FAIL-CLOSED AUTH & ZERO-RECURSION SECURITY DEFINER HELPERS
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
        AND lower(trim(coalesce(a.role, ''))) IN ('super_admin', 'sub_admin', 'admin')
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
      OR (
        nullif(trim(coalesce(perm_key, '')), '') IS NOT NULL
        AND lower(trim(coalesce(perm_key, ''))) <> 'apk_management'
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
-- SECTION 4: CONCURRENCY-SAFE DB TRIGGER (1 SUPER ADMIN + MAX 10 SUB ADMINS)
--            Enforced across ALL writers (service_role Edge Functions & clients)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_admin_users_security_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_subadmin_count bigint := 0;
  v_super_count bigint := 0;
  v_norm_role text;
  v_old_role text;
BEGIN
  -- Serialize all INSERT/UPDATE/DELETE operations to defeat concurrent creation races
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
      SELECT count(*)
      INTO v_super_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) = 'super_admin';

      IF v_super_count >= 1 THEN
        RAISE EXCEPTION 'SUPER_ADMIN_SINGLETON: Exactly one Super Admin is permitted. Creating a second Super Admin is prohibited.';
      END IF;
    ELSE
      -- Enforce canonical sub_admin permissions safety (apk_management is Super Admin Only)
      NEW.permissions := jsonb_set(coalesce(NEW.permissions, '{}'::jsonb), '{apk_management}', 'false'::jsonb, true);

      SELECT count(*)
      INTO v_subadmin_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin');

      IF v_subadmin_count >= 10 THEN
        RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 Sub Admin accounts are allowed (current count: %).', v_subadmin_count;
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

    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'ADMIN_ID_IMMUTABLE: Primary key id cannot be reassigned.';
    END IF;

    IF lower(trim(coalesce(NEW.identifier, ''))) IS DISTINCT FROM lower(trim(coalesce(OLD.identifier, ''))) THEN
      RAISE EXCEPTION 'ADMIN_IDENTIFIER_IMMUTABLE: Admin email identifier cannot be reassigned in place.';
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
  BEFORE INSERT OR UPDATE OR DELETE
  ON public.admin_users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_admin_users_security_invariants();

-- ----------------------------------------------------------------------------
-- SECTION 5: LEAST-PRIVILEGE TABLE & COLUMN GRANTS (password_hash ISOLATION)
-- ----------------------------------------------------------------------------
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

-- Inspect pre-rebuild authenticated column privileges, then revoke ALL valid
-- PostgreSQL column-level privileges (SELECT, INSERT, UPDATE, REFERENCES) across
-- every live column plus all table-level privileges from PUBLIC, anon, authenticated.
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
      'REVOKE SELECT (%I), INSERT (%I), UPDATE (%I), REFERENCES (%I) ON TABLE public.admin_users FROM PUBLIC, anon, authenticated',
      v_col, v_col, v_col, v_col
    );
  END LOOP;
END
$$;

REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;

REVOKE SELECT (password_hash), INSERT (password_hash), UPDATE (password_hash), REFERENCES (password_hash)
  ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;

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
-- SECTION 6: NON-RECURSIVE RLS POLICIES (SELECT, INSERT, UPDATE, DELETE)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin manage all admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin insert sub admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin update admins" ON public.admin_users;
DROP POLICY IF EXISTS "Super admin delete admins" ON public.admin_users;

-- Super Admin (AAL2) reads all rows; AAL1 recovery / active Sub-Admin reads strictly own row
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

-- Only AAL2 Super Admin can insert Sub Admins (never Super Admin; client INSERT table grant stays revoked so creation runs via create-admin-user)
CREATE POLICY "Super admin insert sub admins"
  ON public.admin_users
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_super_admin()
    AND lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
    AND id <> 'a2163b72-9f0a-4352-9472-b574858e500e'
    AND lower(trim(coalesce(identifier, ''))) <> 'skimraiali786@gmail.com'
  );

-- Only AAL2 Super Admin can update Sub Admin rows; existing Super Admin row is protected & Sub Admins cannot be promoted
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

-- Only AAL2 Super Admin can delete Sub Admin rows; existing Super Admin row & self cannot be deleted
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

-- ----------------------------------------------------------------------------
-- SECTION 7: POST-APPLY SECURITY ASSERTIONS (GRANTS, RLS, CONSTRAINTS, DATA)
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
  v_role_check_ok boolean := false;
  v_trigger_ok boolean := false;
  v_super_count bigint := 0;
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
        'Super admin insert sub admins',
        'Super admin update admins',
        'Super admin delete admins'
      )
      OR permissive <> 'PERMISSIVE'
      OR cmd = 'ALL'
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

  IF v_policy_count <> 4 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected exactly 4 RLS policies (SELECT, INSERT, UPDATE, DELETE) on public.admin_users, found %.', v_policy_count;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.admin_users'::regclass
      AND c.contype = 'c'
      AND c.conname = 'chk_admin_users_role_allowed'
      AND pg_get_constraintdef(c.oid) ~* 'sub_admin'
      AND pg_get_constraintdef(c.oid) ~* 'super_admin'
  ) INTO v_role_check_ok;

  IF NOT v_role_check_ok THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: chk_admin_users_role_allowed constraint permitting super_admin and sub_admin is missing.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_trigger t
    WHERE t.tgrelid = 'public.admin_users'::regclass
      AND t.tgname = 'trg_admin_users_security_invariants'
      AND NOT t.tgisinternal
      AND t.tgenabled IN ('O', 'A')
  ) INTO v_trigger_ok;

  IF NOT v_trigger_ok THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: trg_admin_users_security_invariants trigger is missing or disabled.';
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
    AND (
      column_name = 'password_hash'
      OR column_name ~* '(password|passwd|secret|hash)'
    )
    AND grantee IN ('PUBLIC', 'anon', 'authenticated');

  IF v_pw_col_privs > 0 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: password_hash or sensitive column privilege still exposed to PUBLIC/anon/authenticated.';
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
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Helper function(s) reference disallowed user_id/password_hash column: %', v_stale_fns;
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
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: RLS policy(ies) on public.admin_users reference disallowed user_id/password_hash column: %', v_stale_pols;
  END IF;

  SELECT count(*)
  INTO v_super_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) = 'super_admin';

  IF v_super_count <> 1 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected strictly 1 super_admin row, found %.', v_super_count;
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
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Super Admin auth.users verification check failed.';
  END IF;
END
$$;

COMMIT;

-- ============================================================================
-- ROLLBACK REFERENCE (MANUAL ONLY — DO NOT RUN AUTOMATICALLY)
-- ============================================================================
-- To revert only policies, trigger, and helper functions added by Migration 12:
--   BEGIN;
--   DROP TRIGGER IF EXISTS trg_admin_users_security_invariants ON public.admin_users;
--   DROP FUNCTION IF EXISTS public.enforce_admin_users_security_invariants();
--   DROP INDEX IF EXISTS public.uidx_admin_users_single_super_admin;
--   DROP POLICY IF EXISTS "Admins read own or all if super admin" ON public.admin_users;
--   DROP POLICY IF EXISTS "Super admin insert sub admins" ON public.admin_users;
--   DROP POLICY IF EXISTS "Super admin update admins" ON public.admin_users;
--   DROP POLICY IF EXISTS "Super admin delete admins" ON public.admin_users;
--   DROP FUNCTION IF EXISTS public.has_no_conflicting_admin_identity();
--   DROP FUNCTION IF EXISTS public.is_verified_admin_auth_user();
--   COMMIT;
-- ============================================================================

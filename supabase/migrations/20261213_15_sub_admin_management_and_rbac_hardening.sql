-- ============================================================================
-- FINVOYAGE MIGRATION 15 — SUB ADMIN CREATION, LIFECYCLE & RBAC HARDENING
-- ============================================================================
-- Target Project   : qpotumngfypjpaazbdgz (https://finvoyage.xyz)
-- Execution Mode   : REVIEW & MANUAL RUN IN SUPABASE SQL EDITOR ONLY
-- Prerequisites    : Migration 12 (live schema admin_users security)
--
-- NON-DESTRUCTIVE GUARANTEES:
--   1. Transaction-safe (BEGIN ... COMMIT) with zero ADD/DROP/RENAME COLUMN.
--   2. Zero DROP TABLE / TRUNCATE / DELETE of existing users, bookings, wallets,
--      or historical admin_activity_logs records.
--   3. Preserves & protects the single Verified Super Admin row:
--        id = 'a2163b72-9f0a-4352-9472-b574858e500e'
--        identifier = 'skimraiali786@gmail.com'
--        role = 'super_admin', is_active = true
--   4. Enforces max 10 ACTIVE Sub Admin accounts atomically (both INSERT of
--      active Sub Admins and UPDATE reactivating disabled Sub Admins) using
--      pg_advisory_xact_lock. Deactivating a Sub Admin frees an active slot.
--   5. Adds AAL2 Super-Admin-only SECURITY DEFINER RPCs with server-side bcrypt
--      password hashing (pgcrypto) and strict password_hash column isolation.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1: PREFLIGHT DIAGNOSTICS & SUPER ADMIN PRESERVATION CHECK
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_cols text;
  v_super_count bigint := 0;
  v_active_sub_count bigint := 0;
  v_super_exists boolean := false;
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
    RAISE EXCEPTION 'PREFLIGHT FAILED: public.admin_users is missing expected column(s): %', v_missing_cols;
  END IF;

  SELECT count(*)
  INTO v_super_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) = 'super_admin';

  IF v_super_count <> 1 THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Expected strictly 1 super_admin row, found %.', v_super_count;
  END IF;

  SELECT count(*)
  INTO v_active_sub_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
    AND coalesce(is_active, true) = true;

  IF v_active_sub_count > 10 THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Found % active Sub Admin rows (exceeds maximum 10 active slots).', v_active_sub_count;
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
    RAISE EXCEPTION 'PREFLIGHT FAILED: Verified Super Admin row (a2163b72-9f0a-4352-9472-b574858e500e / skimraiali786@gmail.com) not found active.';
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- SECTION 2: HARDENED RBAC PERMISSION CHECK & SANITIZER
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sanitize_sub_admin_permissions(raw_perms jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'dashboard', coalesce((raw_perms ->> 'dashboard')::boolean, false),
    'users', coalesce((raw_perms ->> 'users')::boolean, false),
    'payments', coalesce((raw_perms ->> 'payments')::boolean, false),
    'withdrawals', coalesce((raw_perms ->> 'withdrawals')::boolean, false),
    'wallets', coalesce((raw_perms ->> 'wallets')::boolean, false),
    'qr_upi', coalesce((raw_perms ->> 'qr_upi')::boolean, false),
    'bookings', coalesce((raw_perms ->> 'bookings')::boolean, false),
    'winners', coalesce((raw_perms ->> 'winners')::boolean, false),
    'notifications', coalesce((raw_perms ->> 'notifications')::boolean, false),
    'campaigns', coalesce((raw_perms ->> 'campaigns')::boolean, false),
    'referrals', coalesce((raw_perms ->> 'referrals')::boolean, false),
    'support', coalesce((raw_perms ->> 'support')::boolean, false),
    'reports', coalesce((raw_perms ->> 'reports')::boolean, false),
    'apk_management', false,
    'settings', coalesce((raw_perms ->> 'settings')::boolean, false),
    'sql_management', coalesce((raw_perms ->> 'sql_management')::boolean, false)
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

REVOKE ALL ON FUNCTION public.sanitize_sub_admin_permissions(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_admin_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 3: ATOMIC TRIGGER — MAX 10 ACTIVE SUB ADMINS & SINGLE SUPER ADMIN
-- ----------------------------------------------------------------------------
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
  -- Serialize all INSERT/UPDATE/DELETE operations across concurrent sessions/Edge Functions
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
      -- Strip super-admin-only keys and lock apk_management=false
      NEW.permissions := public.sanitize_sub_admin_permissions(coalesce(NEW.permissions, '{}'::jsonb));

      -- Enforce max 10 ACTIVE Sub Admins atomically on active INSERTs
      IF coalesce(NEW.is_active, true) = true THEN
        SELECT count(*)
        INTO v_active_subadmin_count
        FROM public.admin_users
        WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
          AND coalesce(is_active, true) = true;

        IF v_active_subadmin_count >= 10 THEN
          RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed (current active count: %).', v_active_subadmin_count;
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

    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'ADMIN_ID_IMMUTABLE: Primary key id cannot be reassigned.';
    END IF;

    IF lower(trim(coalesce(NEW.identifier, ''))) IS DISTINCT FROM lower(trim(coalesce(OLD.identifier, ''))) THEN
      RAISE EXCEPTION 'ADMIN_IDENTIFIER_IMMUTABLE: Admin email identifier cannot be reassigned in place.';
    END IF;

    -- Enforce max 10 ACTIVE Sub Admins when re-activating a disabled Sub Admin
    IF coalesce(OLD.is_active, true) = false AND coalesce(NEW.is_active, true) = true THEN
      SELECT count(*)
      INTO v_active_subadmin_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
        AND coalesce(is_active, true) = true
        AND id <> OLD.id;

      IF v_active_subadmin_count >= 10 THEN
        RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed (current active count: %). Disable or delete an active Sub Admin first.', v_active_subadmin_count;
      END IF;
    END IF;

    NEW.permissions := public.sanitize_sub_admin_permissions(coalesce(NEW.permissions, '{}'::jsonb));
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
-- SECTION 4: SERVER-SIDE SUB ADMIN MANAGEMENT RPCS (AAL2 SUPER ADMIN ONLY)
--            Never exposes password_hash; derives created_by from auth.jwt()
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_sub_admin_capacity()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_super_count integer := 0;
  v_active_sub_count integer := 0;
  v_inactive_sub_count integer := 0;
  v_max_sub_admins constant integer := 10;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an AAL2-verified Super Admin can inspect Sub Admin capacity.';
  END IF;

  SELECT
    count(*) FILTER (WHERE lower(trim(coalesce(role, ''))) = 'super_admin')::integer,
    count(*) FILTER (WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin') AND coalesce(is_active, true) = true)::integer,
    count(*) FILTER (WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin') AND coalesce(is_active, true) = false)::integer
  INTO v_super_count, v_active_sub_count, v_inactive_sub_count
  FROM public.admin_users;

  RETURN jsonb_build_object(
    'super_admin_count', coalesce(v_super_count, 0),
    'active_sub_admin_count', coalesce(v_active_sub_count, 0),
    'inactive_sub_admin_count', coalesce(v_inactive_sub_count, 0),
    'max_sub_admins', v_max_sub_admins,
    'remaining_slots', greatest(0, v_max_sub_admins - coalesce(v_active_sub_count, 0))
  );
END
$$;

CREATE OR REPLACE FUNCTION public.admin_list_sub_admins()
RETURNS TABLE (
  id text,
  identifier text,
  full_name text,
  role text,
  permissions jsonb,
  is_active boolean,
  created_by text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an AAL2-verified Super Admin can list all Admin accounts.';
  END IF;

  RETURN QUERY
  SELECT
    a.id,
    a.identifier,
    a.full_name,
    a.role,
    a.permissions,
    a.is_active,
    a.created_by,
    a.created_at,
    a.updated_at
  FROM public.admin_users a
  ORDER BY (lower(trim(coalesce(a.role, ''))) = 'super_admin') DESC, a.created_at ASC;
END
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_sub_admin(
  p_id text DEFAULT NULL,
  p_identifier text DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_password text DEFAULT NULL,
  p_permissions jsonb DEFAULT '{}'::jsonb,
  p_is_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_caller_id text := trim(coalesce(auth.uid()::text, ''));
  v_caller_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_clean_id text := nullif(trim(coalesce(p_id, '')), '');
  v_clean_identifier text := lower(trim(coalesce(p_identifier, '')));
  v_clean_name text := trim(coalesce(p_full_name, ''));
  v_sanitized_perms jsonb := public.sanitize_sub_admin_permissions(coalesce(p_permissions, '{}'::jsonb));
  v_target_active boolean := coalesce(p_is_active, true);
  v_existing public.admin_users%ROWTYPE;
  v_saved public.admin_users%ROWTYPE;
  v_pw_hash text := NULL;
  v_active_sub_count bigint := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an AAL2-verified Super Admin can create or edit Sub Admins.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_admin_users_write_lock')::bigint);

  IF v_clean_id = 'a2163b72-9f0a-4352-9472-b574858e500e'
     OR v_clean_id = v_caller_id
     OR v_clean_identifier = 'skimraiali786@gmail.com' THEN
    RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: The existing Super Admin record cannot be modified.';
  END IF;

  IF p_password IS NOT NULL AND length(p_password) > 0 THEN
    IF length(p_password) < 8 THEN
      RAISE EXCEPTION 'INVALID_PASSWORD: Password must be at least 8 characters long.';
    END IF;
    v_pw_hash := extensions.crypt(p_password, extensions.gen_salt('bf', 10));
  END IF;

  IF v_clean_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.admin_users
    WHERE id = v_clean_id
    FOR UPDATE;
  END IF;

  IF FOUND THEN
    IF lower(trim(coalesce(v_existing.role, ''))) = 'super_admin'
       OR v_existing.id = 'a2163b72-9f0a-4352-9472-b574858e500e' THEN
      RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: The existing Super Admin record cannot be modified.';
    END IF;

    IF coalesce(v_existing.is_active, true) = false AND v_target_active = true THEN
      SELECT count(*)
      INTO v_active_sub_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
        AND coalesce(is_active, true) = true
        AND id <> v_existing.id;

      IF v_active_sub_count >= 10 THEN
        RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed (current active count: %).', v_active_sub_count;
      END IF;
    END IF;

    UPDATE public.admin_users
    SET
      full_name = coalesce(nullif(v_clean_name, ''), v_existing.full_name),
      password_hash = coalesce(v_pw_hash, v_existing.password_hash),
      permissions = CASE
        WHEN p_permissions IS NULL THEN v_existing.permissions
        ELSE v_sanitized_perms
      END,
      is_active = coalesce(p_is_active, v_existing.is_active),
      updated_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_saved;

    IF to_regclass('public.admin_activity_logs') IS NOT NULL THEN
      INSERT INTO public.admin_activity_logs (
        admin_email,
        admin_role,
        action,
        module,
        target_id,
        details,
        after_data,
        result
      ) VALUES (
        v_caller_email,
        'super_admin',
        'update_admin_permissions',
        'admin_management',
        v_saved.id,
        format('Updated Sub Admin %s via secure RPC', v_saved.identifier),
        jsonb_build_object(
          'identifier', v_saved.identifier,
          'full_name', v_saved.full_name,
          'is_active', v_saved.is_active,
          'permissions', v_saved.permissions,
          'password_updated', v_pw_hash IS NOT NULL
        ),
        'success'
      );
    END IF;
  ELSE
    IF v_clean_identifier = '' OR position('@' IN v_clean_identifier) = 0 THEN
      RAISE EXCEPTION 'INVALID_IDENTIFIER: Valid email identifier is required for Sub Admin creation.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.admin_users
      WHERE lower(trim(identifier)) = v_clean_identifier
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_ADMIN: Admin account "%" already exists.', v_clean_identifier;
    END IF;

    IF v_clean_id IS NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM auth.users u
        WHERE lower(trim(coalesce(u.email, ''))) = v_clean_identifier
          AND u.deleted_at IS NULL
      ) THEN
        RAISE EXCEPTION 'AUTH_USER_REQUIRED: Provision the Sub Admin Auth account via create-admin-user Edge Function before registering in admin_users.';
      END IF;

      SELECT u.id::text INTO v_clean_id
      FROM auth.users u
      WHERE lower(trim(coalesce(u.email, ''))) = v_clean_identifier
        AND u.deleted_at IS NULL
      LIMIT 1;
    END IF;

    IF v_pw_hash IS NULL THEN
      RAISE EXCEPTION 'PASSWORD_REQUIRED: A minimum 8-character password is required to create a Sub Admin.';
    END IF;

    IF v_target_active = true THEN
      SELECT count(*)
      INTO v_active_sub_count
      FROM public.admin_users
      WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
        AND coalesce(is_active, true) = true;

      IF v_active_sub_count >= 10 THEN
        RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed (current active count: %).', v_active_sub_count;
      END IF;
    END IF;

    INSERT INTO public.admin_users (
      id,
      identifier,
      full_name,
      password_hash,
      role,
      permissions,
      is_active,
      created_by,
      created_at,
      updated_at
    ) VALUES (
      v_clean_id,
      v_clean_identifier,
      coalesce(nullif(v_clean_name, ''), split_part(v_clean_identifier, '@', 1)),
      v_pw_hash,
      'sub_admin',
      v_sanitized_perms,
      v_target_active,
      v_caller_email,
      now(),
      now()
    )
    RETURNING * INTO v_saved;

    IF to_regclass('public.admin_activity_logs') IS NOT NULL THEN
      INSERT INTO public.admin_activity_logs (
        admin_email,
        admin_role,
        action,
        module,
        target_id,
        details,
        after_data,
        result
      ) VALUES (
        v_caller_email,
        'super_admin',
        'create_admin',
        'admin_management',
        v_saved.id,
        format('Created Sub Admin %s via secure RPC', v_saved.identifier),
        jsonb_build_object(
          'identifier', v_saved.identifier,
          'full_name', v_saved.full_name,
          'role', v_saved.role,
          'is_active', v_saved.is_active,
          'permissions', v_saved.permissions
        ),
        'success'
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'identifier', v_saved.identifier,
    'full_name', v_saved.full_name,
    'role', v_saved.role,
    'permissions', v_saved.permissions,
    'is_active', v_saved.is_active,
    'created_by', v_saved.created_by,
    'created_at', v_saved.created_at,
    'updated_at', v_saved.updated_at
  );
END
$$;

CREATE OR REPLACE FUNCTION public.admin_toggle_sub_admin_status(
  p_admin_id text,
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id text := trim(coalesce(auth.uid()::text, ''));
  v_caller_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_target public.admin_users%ROWTYPE;
  v_saved public.admin_users%ROWTYPE;
  v_active_sub_count bigint := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an AAL2-verified Super Admin can activate or deactivate Sub Admins.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_admin_users_write_lock')::bigint);

  IF trim(coalesce(p_admin_id, '')) = '' THEN
    RAISE EXCEPTION 'INVALID_ADMIN_ID: Target Sub Admin ID is required.';
  END IF;

  IF p_admin_id = 'a2163b72-9f0a-4352-9472-b574858e500e' OR p_admin_id = v_caller_id THEN
    RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: Cannot disable or toggle the Super Admin account.';
  END IF;

  SELECT * INTO v_target
  FROM public.admin_users
  WHERE id = p_admin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sub Admin account "%" not found.', p_admin_id;
  END IF;

  IF lower(trim(coalesce(v_target.role, ''))) = 'super_admin' THEN
    RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: Cannot modify Super Admin status.';
  END IF;

  IF coalesce(v_target.is_active, true) = false AND coalesce(p_is_active, false) = true THEN
    SELECT count(*)
    INTO v_active_sub_count
    FROM public.admin_users
    WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
      AND coalesce(is_active, true) = true
      AND id <> v_target.id;

    IF v_active_sub_count >= 10 THEN
      RAISE EXCEPTION 'SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 active Sub Admin accounts are allowed (current active count: %). Disable or delete an active Sub Admin first.', v_active_sub_count;
    END IF;
  END IF;

  UPDATE public.admin_users
  SET
    is_active = coalesce(p_is_active, false),
    updated_at = now()
  WHERE id = v_target.id
  RETURNING * INTO v_saved;

  IF to_regclass('public.admin_activity_logs') IS NOT NULL THEN
    INSERT INTO public.admin_activity_logs (
      admin_email,
      admin_role,
      action,
      module,
      target_id,
      details,
      before_data,
      after_data,
      result
    ) VALUES (
      v_caller_email,
      'super_admin',
      CASE WHEN v_saved.is_active THEN 'enable_sub_admin' ELSE 'disable_sub_admin' END,
      'admin_management',
      v_saved.id,
      format('%s Sub Admin %s', CASE WHEN v_saved.is_active THEN 'Activated' ELSE 'Deactivated' END, v_saved.identifier),
      jsonb_build_object('is_active', v_target.is_active),
      jsonb_build_object('is_active', v_saved.is_active),
      'success'
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'identifier', v_saved.identifier,
    'full_name', v_saved.full_name,
    'role', v_saved.role,
    'permissions', v_saved.permissions,
    'is_active', v_saved.is_active,
    'created_by', v_saved.created_by,
    'created_at', v_saved.created_at,
    'updated_at', v_saved.updated_at
  );
END
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_sub_admin(
  p_admin_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id text := trim(coalesce(auth.uid()::text, ''));
  v_caller_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_target public.admin_users%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an AAL2-verified Super Admin can delete Sub Admins.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('finvoyage_admin_users_write_lock')::bigint);

  IF trim(coalesce(p_admin_id, '')) = '' THEN
    RAISE EXCEPTION 'INVALID_ADMIN_ID: Target Sub Admin ID is required.';
  END IF;

  IF p_admin_id = 'a2163b72-9f0a-4352-9472-b574858e500e' OR p_admin_id = v_caller_id THEN
    RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: The existing Super Admin record cannot be deleted.';
  END IF;

  SELECT * INTO v_target
  FROM public.admin_users
  WHERE id = p_admin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sub Admin account "%" not found.', p_admin_id;
  END IF;

  IF lower(trim(coalesce(v_target.role, ''))) = 'super_admin' THEN
    RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: Super Admin accounts cannot be deleted.';
  END IF;

  -- Preserve historical admin_activity_logs; only remove the admin_users account row
  DELETE FROM public.admin_users
  WHERE id = v_target.id;

  IF to_regclass('public.admin_activity_logs') IS NOT NULL THEN
    INSERT INTO public.admin_activity_logs (
      admin_email,
      admin_role,
      action,
      module,
      target_id,
      details,
      before_data,
      result
    ) VALUES (
      v_caller_email,
      'super_admin',
      'delete_admin',
      'admin_management',
      v_target.id,
      format('Deleted Sub Admin account %s (historical audit logs preserved)', v_target.identifier),
      jsonb_build_object(
        'id', v_target.id,
        'identifier', v_target.identifier,
        'role', v_target.role,
        'is_active', v_target.is_active
      ),
      'success'
    );
  END IF;

  RETURN jsonb_build_object(
    'deleted', true,
    'id', v_target.id,
    'identifier', v_target.identifier
  );
END
$$;

REVOKE ALL ON FUNCTION public.admin_get_sub_admin_capacity() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_sub_admins() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_upsert_sub_admin(text, text, text, text, jsonb, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_toggle_sub_admin_status(text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_sub_admin(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_get_sub_admin_capacity() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_sub_admins() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_sub_admin(text, text, text, text, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_sub_admin_status(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_sub_admin(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 5: TIGHTEN GRANULAR MODULE RBAC ACROSS OPERATIONAL TABLES
--            Sub Admins only gain access to modules explicitly granted true
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_user_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := to_jsonb(OLD);
  v_can_wallets boolean := (
    current_setting('finvoyage.trusted_rpc', true) = '1'
    OR auth.role() = 'service_role'
    OR public.is_super_admin()
    OR public.has_admin_permission('wallets')
  );
  v_can_users boolean := (
    current_setting('finvoyage.trusted_rpc', true) = '1'
    OR auth.role() = 'service_role'
    OR public.is_super_admin()
    OR public.has_admin_permission('users')
  );
BEGIN
  IF NOT v_can_wallets THEN
    IF (v_new -> 'wallet_balance') IS DISTINCT FROM (v_old -> 'wallet_balance')
       OR (v_new -> 'total_earning') IS DISTINCT FROM (v_old -> 'total_earning') THEN
      RAISE EXCEPTION 'Unauthorized modification of user wallet or earning balance (requires wallets permission).';
    END IF;
  END IF;

  IF NOT v_can_users THEN
    IF (v_new -> 'is_active') IS DISTINCT FROM (v_old -> 'is_active')
       OR (v_new -> 'is_blocked') IS DISTINCT FROM (v_old -> 'is_blocked')
       OR (v_new -> 'is_deactivated') IS DISTINCT FROM (v_old -> 'is_deactivated')
       OR (v_new -> 'account_status') IS DISTINCT FROM (v_old -> 'account_status')
       OR (v_new -> 'role') IS DISTINCT FROM (v_old -> 'role')
       OR (v_new -> 'password_hash') IS DISTINCT FROM (v_old -> 'password_hash')
       OR (v_new -> 'referred_by') IS DISTINCT FROM (v_old -> 'referred_by')
       OR (v_new -> 'admin_notes') IS DISTINCT FROM (v_old -> 'admin_notes') THEN
      RAISE EXCEPTION 'Unauthorized modification of protected user account, referral, or admin notes columns (requires users permission).';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Tighten fundora_users: dashboard allows read-only stats; writes require users/wallets/super_admin
DO $$
BEGIN
  IF to_regclass('public.fundora_users') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Admins manage all fundora_users" ON public.fundora_users;
    DROP POLICY IF EXISTS "Admins read all fundora_users" ON public.fundora_users;
    DROP POLICY IF EXISTS "Admins write fundora_users" ON public.fundora_users;

    CREATE POLICY "Admins read all fundora_users"
      ON public.fundora_users
      FOR SELECT
      TO authenticated
      USING (
        public.has_admin_permission('users')
        OR public.has_admin_permission('wallets')
        OR public.has_admin_permission('dashboard')
        OR public.has_admin_permission('referrals')
        OR public.is_super_admin()
      );

    CREATE POLICY "Admins write fundora_users"
      ON public.fundora_users
      FOR ALL
      TO authenticated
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
  END IF;
END
$$;

-- Tighten fundora_bookings: dashboard/winners allow read-only; writes require bookings/payments/super_admin
DO $$
BEGIN
  IF to_regclass('public.fundora_bookings') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Admins manage all fundora_bookings" ON public.fundora_bookings;
    DROP POLICY IF EXISTS "Admins read all fundora_bookings" ON public.fundora_bookings;
    DROP POLICY IF EXISTS "Admins write fundora_bookings" ON public.fundora_bookings;

    CREATE POLICY "Admins read all fundora_bookings"
      ON public.fundora_bookings
      FOR SELECT
      TO authenticated
      USING (
        public.has_admin_permission('bookings')
        OR public.has_admin_permission('payments')
        OR public.has_admin_permission('dashboard')
        OR public.has_admin_permission('winners')
        OR public.is_super_admin()
      );

    CREATE POLICY "Admins write fundora_bookings"
      ON public.fundora_bookings
      FOR ALL
      TO authenticated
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
  END IF;
END
$$;

-- Tighten fundora_withdrawals: dashboard allows read-only; writes require withdrawals/super_admin
DO $$
BEGIN
  IF to_regclass('public.fundora_withdrawals') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Admins manage fundora_withdrawals" ON public.fundora_withdrawals;
    DROP POLICY IF EXISTS "Admins read fundora_withdrawals" ON public.fundora_withdrawals;
    DROP POLICY IF EXISTS "Admins write fundora_withdrawals" ON public.fundora_withdrawals;

    CREATE POLICY "Admins read fundora_withdrawals"
      ON public.fundora_withdrawals
      FOR SELECT
      TO authenticated
      USING (
        public.has_admin_permission('withdrawals')
        OR public.has_admin_permission('dashboard')
        OR public.is_super_admin()
      );

    CREATE POLICY "Admins write fundora_withdrawals"
      ON public.fundora_withdrawals
      FOR ALL
      TO authenticated
      USING (
        public.has_admin_permission('withdrawals')
        OR public.is_super_admin()
      )
      WITH CHECK (
        public.has_admin_permission('withdrawals')
        OR public.is_super_admin()
      );
  END IF;
END
$$;

-- Replace remaining generic is_admin() module policies on notifications, campaigns, referrals
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Admin manage notifications" ON public.notifications;
    CREATE POLICY "Admin manage notifications"
      ON public.notifications
      FOR ALL
      TO authenticated
      USING (public.has_admin_permission('notifications') OR public.is_super_admin())
      WITH CHECK (public.has_admin_permission('notifications') OR public.is_super_admin());
  END IF;

  IF to_regclass('public.campaigns') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users view active campaigns" ON public.campaigns;
    CREATE POLICY "Users view active campaigns"
      ON public.campaigns
      FOR SELECT
      TO anon, authenticated
      USING (
        is_active = true
        OR public.has_admin_permission('campaigns')
        OR public.is_super_admin()
      );
  END IF;

  IF to_regclass('public.referrals') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users read own referrals" ON public.referrals;
    CREATE POLICY "Users read own referrals"
      ON public.referrals
      FOR SELECT
      TO authenticated
      USING (
        auth.uid()::text = referrer_id
        OR auth.uid()::text = referred_user_id
        OR public.has_admin_permission('referrals')
        OR public.has_admin_permission('users')
        OR public.is_super_admin()
      );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 6: POST-APPLY SECURITY ASSERTIONS & SCHEMA RELOAD
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_pw_col_privs bigint := 0;
  v_super_count bigint := 0;
  v_active_sub_count bigint := 0;
  v_super_preserved boolean := false;
BEGIN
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
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: password_hash privilege exposed to PUBLIC/anon/authenticated.';
  END IF;

  SELECT count(*)
  INTO v_super_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) = 'super_admin';

  IF v_super_count <> 1 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected strictly 1 super_admin row, found %.', v_super_count;
  END IF;

  SELECT count(*)
  INTO v_active_sub_count
  FROM public.admin_users
  WHERE lower(trim(coalesce(role, ''))) IN ('sub_admin', 'admin')
    AND coalesce(is_active, true) = true;

  IF v_active_sub_count > 10 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Active Sub Admin count % exceeds 10.', v_active_sub_count;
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
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;

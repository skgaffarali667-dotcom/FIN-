-- ============================================================================
-- FINVOYAGE MIGRATION 05 — SECURE USER FCM TOKEN REGISTRATION RPC
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. REVIEW ONLY.
-- DEPENDENCIES     : Requires public.user_device_tokens and
--                    public.fundora_users.auth_user_id created by Migrations
--                    20261124_01 and 20261124_03.
-- SECURITY         :
--   • Strictly binds user_device_tokens.user_id to server-verified auth.uid().
--   • Rejects unauthenticated callers (GRANT EXECUTE to authenticated ONLY).
--   • Checks linked public.fundora_users row (if auth_user_id linked) and
--     blocks blocked / deactivated / inactive accounts from registering tokens.
--   • Enforces valid token length (> 10 chars) matching get_notification_target_tokens.
-- ============================================================================

ALTER TABLE public.user_device_tokens
  ADD COLUMN IF NOT EXISTS device_id text;

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_user_device
  ON public.user_device_tokens(user_id, device_id)
  WHERE device_id IS NOT NULL AND is_active = true;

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
  v_clean_device_id text := nullif(trim(coalesce(p_device_id, '')), '');
  v_clean_platform text := lower(trim(coalesce(p_platform, 'android')));
  v_clean_version text := nullif(trim(coalesce(p_app_version, '')), '');
  v_user_blocked boolean;
  v_user_deactivated boolean;
  v_user_active boolean;
  v_token_id uuid;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to register FCM device token.';
  END IF;

  v_uid := v_auth_uid::text;

  IF length(v_clean_token) <= 10 OR length(v_clean_token) > 4096 THEN
    RAISE EXCEPTION 'Invalid FCM token length.';
  END IF;

  IF v_clean_platform NOT IN ('android', 'ios', 'web') THEN
    v_clean_platform := 'android';
  END IF;

  -- Verify user identity & account standing when linked to public.fundora_users
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'fundora_users'
      AND column_name = 'auth_user_id'
  ) THEN
    SELECT
      coalesce(fu.is_blocked, false),
      coalesce(fu.is_deactivated, false),
      coalesce(fu.is_active, true)
    INTO v_user_blocked, v_user_deactivated, v_user_active
    FROM public.fundora_users fu
    WHERE fu.auth_user_id = v_auth_uid
    LIMIT 1;

    IF FOUND AND (v_user_blocked OR v_user_deactivated OR NOT v_user_active) THEN
      RAISE EXCEPTION 'Account is blocked, deactivated, or inactive; FCM token registration denied.';
    END IF;
  END IF;

  -- Rotate prior active token on the same device for this authenticated user
  IF v_clean_device_id IS NOT NULL THEN
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = now()
    WHERE user_id = v_uid
      AND device_id = v_clean_device_id
      AND fcm_token <> v_clean_token
      AND is_active = true;
  END IF;

  INSERT INTO public.user_device_tokens (
    user_id,
    fcm_token,
    device_id,
    platform,
    app_version,
    is_active,
    last_seen_at,
    updated_at
  )
  VALUES (
    v_uid,
    v_clean_token,
    v_clean_device_id,
    v_clean_platform,
    v_clean_version,
    true,
    now(),
    now()
  )
  ON CONFLICT (fcm_token) DO UPDATE SET
    user_id = v_uid,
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

REVOKE ALL ON FUNCTION public.upsert_user_fcm_token(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_user_fcm_token(text, text, text, text) TO authenticated;

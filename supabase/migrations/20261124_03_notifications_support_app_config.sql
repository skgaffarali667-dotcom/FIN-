-- ============================================================================
-- FINVOYAGE MIGRATION 03 — NOTIFICATIONS, FCM, SUPPORT THREADS, CONFIG & APK
-- ============================================================================
-- EXECUTION POLICY : DO NOT AUTO-EXECUTE AGAINST PRODUCTION. REVIEW ONLY.
-- LIVE DATA SAFETY : ZERO DROP / ZERO TRUNCATE / PRESERVES ALL EXISTING ROWS.
-- TARGET SCHEMA    : Exact base tables ONLY. NEVER creates triggers, RLS, or
--                    Realtime publications on SQL VIEWs (users, bookings,
--                    winners, deposits, withdrawals, settings).
-- ============================================================================

-- --------------------------------------------------------------------
-- 1. PUSH NOTIFICATIONS, FCM DEVICE TOKENS & DELIVERY AUDIT LEDGER
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  message text NOT NULL,
  notification_type text NOT NULL DEFAULT 'general'
    CHECK (notification_type IN ('general', 'winner', 'payment', 'update', 'promo', 'alert')),
  target_audience text NOT NULL DEFAULT 'all'
    CHECK (target_audience IN ('all', 'active_users', 'inactive_users', 'booked_users', 'winners', 'selected')),
  target_user_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  sent_by text NOT NULL,
  delivery_status text NOT NULL DEFAULT 'queued'
    CHECK (delivery_status IN ('queued', 'sent', 'partial', 'failed')),
  delivery_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  failed_reason text,
  scheduled_at timestamptz,
  sent_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS notification_type text NOT NULL DEFAULT 'general';
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS target_user_ids text[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'queued';
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS delivery_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS failed_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS failed_reason text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;

CREATE TABLE IF NOT EXISTS public.user_device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  fcm_token text NOT NULL UNIQUE,
  platform text NOT NULL DEFAULT 'android',
  app_version text,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_user ON public.user_device_tokens(user_id) WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  device_token_id uuid REFERENCES public.user_device_tokens(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  fcm_message_id text,
  error_message text,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif ON public.notification_deliveries(notification_id, sent_at DESC);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin manage notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users read notifications" ON public.notifications;

CREATE POLICY "Admin manage notifications" ON public.notifications
  FOR ALL TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('notifications') OR public.is_super_admin());

-- Strict audience scoping mapped via fundora_users.auth_user_id (eliminates leaks on booked_users/winners/selected)
CREATE POLICY "Users read notifications" ON public.notifications
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR target_audience = 'all'
    OR (
      target_audience = 'active_users'
      AND EXISTS (
        SELECT 1 FROM public.fundora_users fu
        WHERE fu.auth_user_id = auth.uid()
          AND coalesce(fu.is_active, true) = true
          AND coalesce(fu.is_blocked, false) = false
          AND coalesce(fu.is_deactivated, false) = false
      )
    )
    OR (
      target_audience = 'booked_users'
      AND EXISTS (
        SELECT 1
        FROM public.fundora_users fu
        JOIN public.fundora_bookings b
          ON b.customer_id IN (fu.id::text, 'FV-' || fu.id::text)
          OR (
            length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
            AND right(regexp_replace(coalesce(b.user_mobile, ''), '\D', '', 'g'), 10)
              = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
          )
        WHERE fu.auth_user_id = auth.uid()
          AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved', 'pending')
      )
    )
    OR (
      target_audience = 'winners'
      AND EXISTS (
        SELECT 1
        FROM public.fundora_users fu
        JOIN public.fundora_winners w
          ON length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
         AND right(regexp_replace(coalesce(w.winner_mobile, ''), '\D', '', 'g'), 10)
           = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
        WHERE fu.auth_user_id = auth.uid()
          AND coalesce(w.is_published, true) = true
      )
    )
    OR (
      target_audience = 'selected'
      AND (
        auth.uid()::text = ANY(coalesce(target_user_ids, ARRAY[]::text[]))
        OR EXISTS (
          SELECT 1 FROM public.fundora_users fu
          WHERE fu.auth_user_id = auth.uid()
            AND (
              fu.id::text = ANY(coalesce(target_user_ids, ARRAY[]::text[]))
              OR ('FV-' || fu.id::text) = ANY(coalesce(target_user_ids, ARRAY[]::text[]))
            )
        )
      )
    )
  );

DROP POLICY IF EXISTS "Users manage own device tokens" ON public.user_device_tokens;
DROP POLICY IF EXISTS "Admins read device tokens" ON public.user_device_tokens;

CREATE POLICY "Users manage own device tokens" ON public.user_device_tokens
  FOR ALL TO authenticated
  USING (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND user_device_tokens.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  )
  WITH CHECK (
    auth.uid()::text = user_id
    OR EXISTS (
      SELECT 1 FROM public.fundora_users fu
      WHERE fu.auth_user_id = auth.uid()
        AND user_device_tokens.user_id IN (fu.id::text, 'FV-' || fu.id::text)
    )
  );

CREATE POLICY "Admins read device tokens" ON public.user_device_tokens
  FOR SELECT TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin());

DROP POLICY IF EXISTS "Admins read notification deliveries" ON public.notification_deliveries;
CREATE POLICY "Admins read notification deliveries" ON public.notification_deliveries
  FOR SELECT TO authenticated
  USING (public.has_admin_permission('notifications') OR public.is_super_admin());

-- Exact contract expected by supabase/functions/send-fcm-broadcast/index.ts
CREATE OR REPLACE FUNCTION public.get_notification_target_tokens(p_notification_id uuid)
RETURNS TABLE (
  token_id uuid,
  user_id text,
  fcm_token text,
  platform text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_notif record;
BEGIN
  IF auth.role() <> 'service_role' AND NOT (public.has_admin_permission('notifications') OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Permission denied: cannot resolve target notification device tokens.';
  END IF;

  SELECT * INTO v_notif FROM public.notifications WHERE id = p_notification_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Notification % not found.', p_notification_id;
  END IF;

  RETURN QUERY
  SELECT DISTINCT
    udt.id AS token_id,
    udt.user_id,
    udt.fcm_token,
    udt.platform
  FROM public.user_device_tokens udt
  LEFT JOIN public.fundora_users fu
    ON udt.user_id IN (fu.id::text, 'FV-' || fu.id::text, fu.auth_user_id::text)
  WHERE udt.is_active = true
    AND length(trim(udt.fcm_token)) > 10
    AND (
      v_notif.target_audience = 'all'
      OR (
        v_notif.target_audience = 'active_users'
        AND fu.id IS NOT NULL
        AND coalesce(fu.is_active, true) = true
        AND coalesce(fu.is_blocked, false) = false
        AND coalesce(fu.is_deactivated, false) = false
      )
      OR (
        v_notif.target_audience = 'inactive_users'
        AND fu.id IS NOT NULL
        AND (
          coalesce(fu.is_active, true) = false
          OR coalesce(fu.is_deactivated, false) = true
          OR (fu.last_active_at IS NOT NULL AND fu.last_active_at < now() - interval '30 days')
        )
      )
      OR (
        v_notif.target_audience = 'booked_users'
        AND fu.id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.fundora_bookings b
          WHERE (
            b.customer_id IN (fu.id::text, 'FV-' || fu.id::text)
            OR (
              length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
              AND right(regexp_replace(coalesce(b.user_mobile, ''), '\D', '', 'g'), 10)
                = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
            )
          )
          AND lower(coalesce(b.status, '')) IN ('confirmed', 'approved', 'pending')
        )
      )
      OR (
        v_notif.target_audience = 'winners'
        AND fu.id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.fundora_winners w
          WHERE coalesce(w.is_published, true) = true
            AND length(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g')) >= 10
            AND right(regexp_replace(coalesce(w.winner_mobile, ''), '\D', '', 'g'), 10)
              = right(regexp_replace(coalesce(fu.mobile, ''), '\D', '', 'g'), 10)
        )
      )
      OR (
        v_notif.target_audience = 'selected'
        AND (
          udt.user_id = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
          OR (
            fu.id IS NOT NULL
            AND (
              fu.id::text = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
              OR ('FV-' || fu.id::text) = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[]))
              OR (fu.auth_user_id IS NOT NULL AND fu.auth_user_id::text = ANY(coalesce(v_notif.target_user_ids, ARRAY[]::text[])))
            )
          )
        )
      )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_notification_target_tokens(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_notification_target_tokens(uuid) TO authenticated, service_role;


-- --------------------------------------------------------------------
-- 2. SUPPORT TICKETS & THREADED REPLY HISTORY
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  user_name text,
  user_phone text,
  subject text NOT NULL,
  message text NOT NULL,
  attachment_url text,
  assigned_admin text,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  admin_reply text,
  reply_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS attachment_url text;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS assigned_admin text;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS reply_history jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_created ON public.support_tickets(status, created_at DESC);

ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin manage tickets" ON public.support_tickets;
DROP POLICY IF EXISTS "Users manage own tickets" ON public.support_tickets;

CREATE POLICY "Admin manage tickets" ON public.support_tickets
  FOR ALL TO authenticated
  USING (public.has_admin_permission('support') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('support') OR public.is_super_admin());

CREATE POLICY "Users manage own tickets" ON public.support_tickets
  FOR ALL TO authenticated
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

  -- Preserve pre-existing single admin_reply in thread if reply_history was empty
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
  SET
    admin_reply = v_clean_reply,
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


-- --------------------------------------------------------------------
-- 3. PAYMENT GATEWAY CONFIG, APP SETTINGS & CAMPAIGNS (STRICT PERMISSIONS)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_settings (
  id integer PRIMARY KEY DEFAULT 1,
  upi_id text NOT NULL DEFAULT 'Q164166564@ybl',
  payee_name text NOT NULL DEFAULT 'FINVOYAGE',
  qr_image_url text NOT NULL DEFAULT '',
  payment_instructions text DEFAULT 'Scan QR or pay via UPI, then submit your 12-digit UTR number.',
  supported_methods text[] DEFAULT ARRAY['Google Pay', 'PhonePe', 'Paytm', 'BHIM UPI', 'Dynamic QR'],
  min_deposit numeric NOT NULL DEFAULT 100,
  max_deposit numeric NOT NULL DEFAULT 50000,
  preset_amounts numeric[] DEFAULT ARRAY[500, 1000, 2000, 5000],
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS min_deposit numeric NOT NULL DEFAULT 100;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS max_deposit numeric NOT NULL DEFAULT 50000;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS preset_amounts numeric[] DEFAULT ARRAY[500, 1000, 2000, 5000];
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.payment_settings ADD COLUMN IF NOT EXISTS updated_by text;

INSERT INTO public.payment_settings(id, upi_id, payee_name, qr_image_url)
VALUES (1, 'Q164166564@ybl', 'FINVOYAGE', '')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY DEFAULT 1,
  seat_price numeric NOT NULL DEFAULT 500,
  draw_date text,
  event_status text NOT NULL DEFAULT 'open' CHECK (event_status IN ('open', 'closed', 'completed')),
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

INSERT INTO public.app_settings(id, seat_price, draw_date)
VALUES (1, 500, '2026-11-28')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  reward_amount numeric NOT NULL DEFAULT 0,
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  end_date date,
  is_active boolean NOT NULL DEFAULT true,
  banner_image_url text,
  banner_url text,
  discount_percentage numeric DEFAULT 0,
  target_audience text NOT NULL DEFAULT 'all',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS banner_image_url text;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS banner_url text;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS discount_percentage numeric DEFAULT 0;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS target_audience text NOT NULL DEFAULT 'all';
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.payment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read payment settings" ON public.payment_settings;
DROP POLICY IF EXISTS "Admin update payment settings" ON public.payment_settings;
CREATE POLICY "Read payment settings" ON public.payment_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Admin update payment settings" ON public.payment_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('qr_upi') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('qr_upi') OR public.is_super_admin());

DROP POLICY IF EXISTS "Read app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Admin update app settings" ON public.app_settings;
CREATE POLICY "Read app settings" ON public.app_settings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Admin update app settings" ON public.app_settings FOR ALL TO authenticated
  USING (public.has_admin_permission('settings') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('settings') OR public.is_super_admin());

DROP POLICY IF EXISTS "Read campaigns" ON public.campaigns;
DROP POLICY IF EXISTS "Admin manage campaigns" ON public.campaigns;
CREATE POLICY "Read campaigns" ON public.campaigns FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Admin manage campaigns" ON public.campaigns FOR ALL TO authenticated
  USING (public.has_admin_permission('campaigns') OR public.is_super_admin())
  WITH CHECK (public.has_admin_permission('campaigns') OR public.is_super_admin());


-- --------------------------------------------------------------------
-- 4. APK OTA RELEASE MANAGEMENT & SUPER ADMIN STORAGE POLICIES
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_name text NOT NULL,
  version_code integer NOT NULL UNIQUE CHECK (version_code > 0),
  release_title text NOT NULL DEFAULT '',
  release_notes text NOT NULL DEFAULT '',
  apk_file_name text NOT NULL,
  apk_file_path text NOT NULL,
  apk_download_url text NOT NULL,
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0),
  sha256_checksum text NOT NULL,
  min_android_version text NOT NULL DEFAULT 'Android 8.0 (API 26)',
  architecture text NOT NULL DEFAULT 'Universal (arm64-v8a, armeabi-v7a)',
  package_name text NOT NULL DEFAULT 'com.aistudio.finvoyage.bktix' CHECK (package_name = 'com.aistudio.finvoyage.bktix'),
  is_published boolean NOT NULL DEFAULT false,
  is_latest boolean NOT NULL DEFAULT false,
  is_mandatory boolean NOT NULL DEFAULT false,
  download_count bigint NOT NULL DEFAULT 0,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS release_title text NOT NULL DEFAULT '';
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS release_notes text NOT NULL DEFAULT '';
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS sha256_checksum text NOT NULL DEFAULT '';
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_published boolean NOT NULL DEFAULT false;
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_latest boolean NOT NULL DEFAULT false;
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS is_mandatory boolean NOT NULL DEFAULT false;
ALTER TABLE public.app_releases ADD COLUMN IF NOT EXISTS download_count bigint NOT NULL DEFAULT 0;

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
    NEW.is_published := true;
    UPDATE public.app_releases SET is_latest = false WHERE id IS DISTINCT FROM NEW.id AND is_latest = true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_single_latest_app_release ON public.app_releases;
CREATE TRIGGER trg_single_latest_app_release
  BEFORE INSERT OR UPDATE ON public.app_releases
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_single_latest_release();

ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read published releases" ON public.app_releases;
DROP POLICY IF EXISTS "Super admin manage releases" ON public.app_releases;

CREATE POLICY "Public read published releases" ON public.app_releases
  FOR SELECT TO anon, authenticated
  USING (is_published = true OR public.is_super_admin());

CREATE POLICY "Super admin manage releases" ON public.app_releases
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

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

CREATE OR REPLACE FUNCTION public.increment_release_downloads(release_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.app_releases
  SET download_count = coalesce(download_count, 0) + 1
  WHERE id = release_id AND is_published = true;
$$;

REVOKE ALL ON FUNCTION public.get_latest_apk_release() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_release_downloads(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_apk_release() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_release_downloads(uuid) TO anon, authenticated;


-- --------------------------------------------------------------------
-- 5. STORAGE BUCKETS & STRICT PERMISSION POLICIES
-- --------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('finvoyage-apk-releases', 'finvoyage-apk-releases', true, 314572800, ARRAY['application/vnd.android.package-archive', 'application/octet-stream']),
  ('qr-codes', 'qr-codes', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp']),
  ('payment-proofs', 'payment-proofs', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/webp']),
  ('support-attachments', 'support-attachments', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public download apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin upload apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin update apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Super admin delete apk binaries" ON storage.objects;
DROP POLICY IF EXISTS "Public view QR images" ON storage.objects;
DROP POLICY IF EXISTS "Admins manage QR images" ON storage.objects;
DROP POLICY IF EXISTS "Users upload payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Admins and owners view payment proofs" ON storage.objects;
DROP POLICY IF EXISTS "Users upload support attachments" ON storage.objects;
DROP POLICY IF EXISTS "Admins and owners view support attachments" ON storage.objects;

CREATE POLICY "Public download apk binaries" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'finvoyage-apk-releases');
CREATE POLICY "Super admin upload apk binaries" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());
CREATE POLICY "Super admin update apk binaries" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin())
  WITH CHECK (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());
CREATE POLICY "Super admin delete apk binaries" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'finvoyage-apk-releases' AND public.is_super_admin());

CREATE POLICY "Public view QR images" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'qr-codes');
CREATE POLICY "Admins manage QR images" ON storage.objects
  FOR ALL TO authenticated
  USING (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.is_super_admin()))
  WITH CHECK (bucket_id = 'qr-codes' AND (public.has_admin_permission('qr_upi') OR public.is_super_admin()));

CREATE POLICY "Users upload payment proofs" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payment-proofs' AND auth.uid() IS NOT NULL);
CREATE POLICY "Admins and owners view payment proofs" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND (
      public.has_admin_permission('payments')
      OR public.has_admin_permission('bookings')
      OR public.has_admin_permission('withdrawals')
      OR public.is_super_admin()
      OR owner = auth.uid()
    )
  );

CREATE POLICY "Users upload support attachments" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'support-attachments' AND auth.uid() IS NOT NULL);
CREATE POLICY "Admins and owners view support attachments" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'support-attachments'
    AND (public.has_admin_permission('support') OR public.is_super_admin() OR owner = auth.uid())
  );


-- --------------------------------------------------------------------
-- 6. REALTIME PUBLICATION (EXACT BASE TABLES ONLY, NEVER SQL VIEWS)
-- --------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'fundora_users',
    'fundora_bookings',
    'fundora_withdrawals',
    'fundora_winners',
    'payment_requests',
    'wallet_transactions',
    'app_releases',
    'notifications',
    'support_tickets',
    'campaigns',
    'referrals',
    'payment_settings',
    'app_settings',
    'admin_users'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_table AND c.relkind IN ('r', 'p')
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END
$$;

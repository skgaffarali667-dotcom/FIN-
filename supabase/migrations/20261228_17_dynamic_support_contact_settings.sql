-- ============================================================================
-- Migration 17: Dynamic Support Helpline & WhatsApp Contact Settings
-- Project: qpotumngfypjpaazbdgz (https://qpotumngfypjpaazbdgz.supabase.co)
-- Safety: Non-destructive, additive, idempotent. Reuses public.app_settings.
-- DO NOT run automatically. Review in Supabase SQL Editor before executing.
-- ============================================================================

-- 1. Reuse existing public.app_settings schema (creates only if missing)
CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY DEFAULT 1,
  seat_price numeric NOT NULL DEFAULT 500,
  total_seats integer NOT NULL DEFAULT 180 CHECK (total_seats BETWEEN 1 AND 180),
  event_status text NOT NULL DEFAULT 'open' CHECK (event_status IN ('open', 'closed', 'completed')),
  draw_date text DEFAULT '2026-11-28',
  min_deposit numeric NOT NULL DEFAULT 100,
  max_deposit numeric NOT NULL DEFAULT 50000,
  min_withdrawal numeric NOT NULL DEFAULT 500,
  referral_bonus numeric NOT NULL DEFAULT 100,
  support_whatsapp text DEFAULT '',
  support_phone text DEFAULT '',
  is_maintenance_mode boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Ensure optional support contact columns exist with empty defaults (no hardcoded numbers)
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS support_whatsapp text DEFAULT '';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS support_phone text DEFAULT '';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.app_settings ALTER COLUMN support_whatsapp SET DEFAULT '';
ALTER TABLE public.app_settings ALTER COLUMN support_whatsapp DROP NOT NULL;
ALTER TABLE public.app_settings ALTER COLUMN support_phone SET DEFAULT '';
ALTER TABLE public.app_settings ALTER COLUMN support_phone DROP NOT NULL;

-- 3. Seed singleton row ONLY if absent (never overwrites existing settings)
INSERT INTO public.app_settings (id, seat_price, total_seats, draw_date, support_whatsapp, support_phone)
VALUES (1, 500, 180, '2026-11-28', '', '')
ON CONFLICT (id) DO NOTHING;

-- 4. Enable RLS & least-privilege grants
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, TRIGGER, REFERENCES, INSERT, UPDATE, DELETE ON TABLE public.app_settings FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.app_settings TO anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'app_settings'
      AND policyname = 'Public read app settings'
  ) THEN
    CREATE POLICY "Public read app settings"
      ON public.app_settings FOR SELECT
      TO anon, authenticated
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'app_settings'
      AND policyname = 'Super admin update settings'
  ) THEN
    IF to_regprocedure('public.is_super_admin()') IS NOT NULL THEN
      IF to_regprocedure('public.has_admin_permission(text)') IS NOT NULL THEN
        EXECUTE $pol$
          CREATE POLICY "Super admin update settings"
            ON public.app_settings FOR ALL
            TO authenticated
            USING (public.has_admin_permission('settings') OR public.is_super_admin())
            WITH CHECK (public.has_admin_permission('settings') OR public.is_super_admin())
        $pol$;
      ELSE
        EXECUTE $pol$
          CREATE POLICY "Super admin update settings"
            ON public.app_settings FOR ALL
            TO authenticated
            USING (public.is_super_admin())
            WITH CHECK (public.is_super_admin())
        $pol$;
      END IF;
    END IF;
  END IF;
END
$$;

-- 5. Read-only RPC for Website & Android APK (returns ONLY public support contacts)
CREATE OR REPLACE FUNCTION public.get_support_contacts()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'support_whatsapp', COALESCE(btrim(support_whatsapp), ''),
        'support_phone', COALESCE(btrim(support_phone), ''),
        'updated_at', updated_at
      )
      FROM public.app_settings
      ORDER BY id ASC
      LIMIT 1
    ),
    jsonb_build_object(
      'support_whatsapp', '',
      'support_phone', '',
      'updated_at', NULL
    )
  );
$$;

REVOKE ALL ON FUNCTION public.get_support_contacts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_support_contacts() TO anon, authenticated;

-- 6. Super Admin RPC to update ONLY support contact fields without overwriting unrelated settings
CREATE OR REPLACE FUNCTION public.update_support_contacts(
  p_support_whatsapp text DEFAULT '',
  p_support_phone text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.app_settings%ROWTYPE;
  v_whatsapp text := COALESCE(btrim(p_support_whatsapp), '');
  v_phone text := COALESCE(btrim(p_support_phone), '');
BEGIN
  IF to_regprocedure('public.is_super_admin()') IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only Super Admin can update support contact settings.'
      USING ERRCODE = '42501';
  END IF;

  IF length(v_whatsapp) > 32 THEN
    RAISE EXCEPTION 'Support WhatsApp number is too long (max 32 characters).';
  END IF;
  IF length(v_phone) > 32 THEN
    RAISE EXCEPTION 'Support Helpline number is too long (max 32 characters).';
  END IF;

  UPDATE public.app_settings
  SET
    support_whatsapp = v_whatsapp,
    support_phone = v_phone,
    updated_at = now()
  WHERE id = (SELECT id FROM public.app_settings ORDER BY id ASC LIMIT 1)
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    INSERT INTO public.app_settings (id, support_whatsapp, support_phone, updated_at)
    VALUES (1, v_whatsapp, v_phone, now())
    RETURNING * INTO v_row;
  END IF;

  RETURN jsonb_build_object(
    'support_whatsapp', COALESCE(v_row.support_whatsapp, ''),
    'support_phone', COALESCE(v_row.support_phone, ''),
    'updated_at', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_support_contacts(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_support_contacts(text, text) TO authenticated;

-- 7. Safely enable Supabase Realtime on public.app_settings (idempotent)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'app_settings'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.app_settings;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

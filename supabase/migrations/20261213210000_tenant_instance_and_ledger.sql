-- White-label Phase 0 (13 Dec 2026): make the database rebuildable for a new firm.
--
-- 1. The extensions every migration assumes, created if missing (a fresh
--    Supabase project has none of pg_cron / pg_net turned on).
-- 2. app_migrations: the migration ledger. scripts/db-migrate.mjs reads it to run
--    only the files a database has not had. On this (the firm's own) database it
--    starts with every file the baseline covers (supabase/baseline/manifest.txt),
--    written by the runner the first time it is pointed here.
-- 3. tenant_instance: the one row that says where this copy of GST Keeper lives
--    (its Supabase address and the app's web address). Nothing in the database
--    names gcquafqxbykxkbexcdpy or gst.vjdesai.com any more: every function, the
--    cron jobs and the notice e-mail default read tenant_supabase_url() /
--    tenant_app_origin(). Set once per firm by tenant_instance_set (SQL editor or
--    the provisioning Action, never the app).
--
-- Idempotent: safe to run again. Read docs/WHITE_LABEL.md first.

-- ---------------------------------------------------------------------------
-- 1. Extensions
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS supabase_vault;

-- ---------------------------------------------------------------------------
-- 2. Migration ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_migrations (
  name        text PRIMARY KEY,
  kind        text NOT NULL DEFAULT 'migration' CHECK (kind IN ('migration', 'baseline', 'data-fix')),
  sha256      text,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  applied_by  text NOT NULL DEFAULT current_user
);
COMMENT ON TABLE public.app_migrations IS
  'Which files of supabase/migrations (and the baseline / data-fixes) this database has had. Written only by scripts/db-migrate.mjs.';
ALTER TABLE public.app_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_migrations FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Where this copy lives
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_instance (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  supabase_url  text NOT NULL CHECK (supabase_url ~ '^https://[a-z0-9.-]+$'),
  app_origin    text NOT NULL CHECK (app_origin ~ '^https://[a-z0-9.-]+$'),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text NOT NULL DEFAULT current_user
);
COMMENT ON TABLE public.tenant_instance IS
  'One row: this copy''s Supabase address and the app''s web address (no trailing slash). Changed only by tenant_instance_set.';
ALTER TABLE public.tenant_instance ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_instance_read ON public.tenant_instance;
CREATE POLICY tenant_instance_read ON public.tenant_instance FOR SELECT TO public USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tenant_instance FROM anon, authenticated;
GRANT SELECT ON public.tenant_instance TO anon, authenticated;

-- This database (the firm's own): the addresses it has always had.
INSERT INTO public.tenant_instance (id, supabase_url, app_origin, updated_by)
SELECT true, 'https://gcquafqxbykxkbexcdpy.supabase.co', 'https://gst.vjdesai.com', 'migration 20261213210000'
WHERE NOT EXISTS (SELECT 1 FROM public.tenant_instance)
  -- only the firm's own live database: a new firm's copy gets its row from
  -- tenant_instance_set (provisioning), never this one
  AND EXISTS (SELECT 1 FROM public.firm_profile WHERE frn = '113541W/W101248');

CREATE OR REPLACE FUNCTION public.tenant_supabase_url()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v text;
BEGIN
  SELECT supabase_url INTO v FROM public.tenant_instance WHERE id;
  IF v IS NULL THEN
    RAISE EXCEPTION 'This database has no Supabase address yet: run tenant_instance_set first (docs/WHITE_LABEL.md).';
  END IF;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.tenant_app_origin()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v text;
BEGIN
  SELECT app_origin INTO v FROM public.tenant_instance WHERE id;
  IF v IS NULL THEN
    RAISE EXCEPTION 'This database has no app address yet: run tenant_instance_set first (docs/WHITE_LABEL.md).';
  END IF;
  RETURN v;
END $$;

GRANT EXECUTE ON FUNCTION public.tenant_supabase_url() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tenant_app_origin() TO anon, authenticated;

-- Set (or change) where this copy lives, and the anon key the cron jobs send.
-- SQL editor / provisioning only: never callable with the app's key.
CREATE OR REPLACE FUNCTION public.tenant_instance_set(
  p_supabase_url text, p_app_origin text, p_cron_anon_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_url    text := rtrim(lower(btrim(p_supabase_url)), '/');
  v_origin text := rtrim(lower(btrim(p_app_origin)), '/');
  v_id     uuid;
BEGIN
  INSERT INTO public.tenant_instance (id, supabase_url, app_origin, updated_at, updated_by)
  VALUES (true, v_url, v_origin, now(), current_user)
  ON CONFLICT (id) DO UPDATE
     SET supabase_url = EXCLUDED.supabase_url, app_origin = EXCLUDED.app_origin,
         updated_at = now(), updated_by = current_user;

  UPDATE public.notice_settings SET app_base_url = v_origin;

  IF p_cron_anon_key IS NOT NULL AND btrim(p_cron_anon_key) <> '' THEN
    SELECT id INTO v_id FROM vault.secrets WHERE name = 'gst_cron_anon_key';
    IF v_id IS NULL THEN
      PERFORM vault.create_secret(btrim(p_cron_anon_key), 'gst_cron_anon_key', 'Anon key the pg_cron jobs send to Edge Functions');
    ELSE
      PERFORM vault.update_secret(v_id, btrim(p_cron_anon_key));
    END IF;
  END IF;

  RETURN jsonb_build_object('supabase_url', v_url, 'app_origin', v_origin,
                            'cron_key', EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'gst_cron_anon_key'));
END $$;
REVOKE ALL ON FUNCTION public.tenant_instance_set(text, text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Every function that named this project's addresses reads them instead
-- ---------------------------------------------------------------------------
DO $rewrite$
DECLARE
  r   record;
  def text;
  n   int := 0;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public'
       AND p.prokind IN ('f', 'p')
       AND p.proname NOT LIKE 'tenant\_%'
       AND (p.prosrc LIKE '%''https://gcquafqxbykxkbexcdpy.supabase.co%'
            OR p.prosrc LIKE '%''https://gst.vjdesai.com%')
  LOOP
    def := pg_get_functiondef(r.oid);
    def := replace(def, '''https://gcquafqxbykxkbexcdpy.supabase.co''', 'public.tenant_supabase_url()');
    def := replace(def, '''https://gcquafqxbykxkbexcdpy.supabase.co', 'public.tenant_supabase_url() || ''');
    def := replace(def, '''https://gst.vjdesai.com''', 'public.tenant_app_origin()');
    def := replace(def, '''https://gst.vjdesai.com', 'public.tenant_app_origin() || ''');
    EXECUTE def;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'tenant addresses: % function(s) rewritten', n;
END
$rewrite$;

-- The notice e-mails' link base follows the app's address.
DO $$
BEGIN
  IF to_regclass('public.notice_settings') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'notice_settings' AND column_name = 'app_base_url') THEN
    ALTER TABLE public.notice_settings ALTER COLUMN app_base_url SET DEFAULT public.tenant_app_origin();
  END IF;
END $$;

-- The pg_cron jobs that call Edge Functions by a fixed address.
DO $cron$
DECLARE r record;
BEGIN
  FOR r IN SELECT jobname, schedule, command FROM cron.job
            WHERE command LIKE '%''https://gcquafqxbykxkbexcdpy.supabase.co%'
  LOOP
    PERFORM cron.schedule(r.jobname, r.schedule,
      replace(r.command, '''https://gcquafqxbykxkbexcdpy.supabase.co', 'public.tenant_supabase_url() || '''));
  END LOOP;
END
$cron$;

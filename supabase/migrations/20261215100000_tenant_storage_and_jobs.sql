-- White-label Phase 3 (15 Dec 2026): what a new firm's database needs that the
-- baseline cannot carry. supabase/baseline/schema.sql is a dump of the public
-- schema, so it holds no storage buckets, no storage policies and no pg_cron
-- jobs: a database built from it alone would have nowhere to keep return PDFs,
-- evidence or chat files, and no scheduled work (reminders, the outbox, the
-- notice sweep, alerts, the AI reader, the reset-link sweep, Autopilot).
--
-- 1. The four buckets, as on the firm's own database (13 Dec 2026).
-- 2. Their storage policies, as there.
-- 3. The eleven pg_cron jobs, as there. A job a database already has (by name)
--    is left as it is, so a firm's own schedule is never overwritten; the jobs
--    that call an Edge Function read tenant_supabase_url() and the Vault secret
--    gst_cron_anon_key (tenant_instance_set writes both).
--
-- Idempotent: safe to run again, and on the firm's own database it changes
-- nothing. Each part is skipped where its schema is missing (a plain Postgres).
-- Read docs/WHITE_LABEL.md first.

-- ---------------------------------------------------------------------------
-- 1 and 2. Buckets and their policies
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  b record;
  p record;
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'No storage schema here: buckets skipped.';
    RETURN;
  END IF;

  FOR b IN
    SELECT * FROM (VALUES
      ('chat-attachments',       true,  NULL::bigint, NULL::text[]),
      ('annual-return-evidence', true,  NULL::bigint, NULL::text[]),
      ('return-pdfs',            false, NULL::bigint, NULL::text[]),
      ('ai-cli-temp',            false, 52428800::bigint, ARRAY['application/pdf'])
    ) AS v(id, is_public, size_limit, mimes)
  LOOP
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (b.id, b.id, b.is_public, b.size_limit, b.mimes)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  FOR p IN
    SELECT * FROM (VALUES
      ('Annual return evidence read',              'SELECT', 'annual-return-evidence'),
      ('Annual return evidence upload',            'INSERT', 'annual-return-evidence'),
      ('Anyone can delete chat attachments',       'DELETE', 'chat-attachments'),
      ('Anyone can update return PDFs',            'UPDATE', 'return-pdfs'),
      ('Anyone can upload chat attachments',       'INSERT', 'chat-attachments'),
      ('Anyone can upload return PDFs',            'INSERT', 'return-pdfs'),
      ('Anyone can view return PDFs',              'SELECT', 'return-pdfs'),
      ('Chat attachments are publicly accessible', 'SELECT', 'chat-attachments')
    ) AS v(name, cmd, bucket)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM pg_policies
                           WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = p.name);
    EXECUTE format(
      'CREATE POLICY %I ON storage.objects FOR %s TO public %s',
      p.name, p.cmd,
      CASE p.cmd
        WHEN 'INSERT' THEN format('WITH CHECK (bucket_id = %L)', p.bucket)
        WHEN 'UPDATE' THEN format('USING (bucket_id = %L) WITH CHECK (bucket_id = %L)', p.bucket, p.bucket)
        ELSE format('USING (bucket_id = %L)', p.bucket)
      END);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Scheduled jobs
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  j record;
  v_call text := $call$
  select net.http_post(
    url := public.tenant_supabase_url() || '/functions/v1/%s',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'gst_cron_anon_key')
    ),
    body := '%s'::jsonb,
    timeout_milliseconds := 30000
  );
$call$;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'No pg_cron here: jobs skipped.';
    RETURN;
  END IF;

  FOR j IN
    SELECT * FROM (VALUES
      ('autopilot-tick',              '*/5 * * * *',    'select public.autopilot_tick()'),
      ('client-password-reset-sweep', '3-59/5 * * * *', 'select public.client_password_reset_tick()'),
      ('gst-queue-reminders-daily',   '0 4 * * *',      format(v_call, 'queue-gst-reminders', '{}')),
      ('gst-send-outbox-hourly',      '*/15 * * * *',   format(v_call, 'send-gst-email', '{"limit":50}')),
      ('notice-ai-advise',            '1-59/5 * * * *', 'SELECT public.notice_case_advice_dispatch()'),
      ('notice-ai-tick',              '*/2 * * * *',    'SELECT public.ai_tick_dispatch()'),
      ('notice-alerts-daily',         '0 4 * * *',      'select public.notice_alerts_run(''daily'')'),
      ('notice-alerts-events',        '*/15 * * * *',   'select public.notice_alerts_run(''events'')'),
      ('notice-alerts-weekly-mis',    '15 4 * * 1',     'select public.notice_alerts_run(''weekly'')'),
      ('notice-doc-reminders',        '0 5 * * *',      'select public.notice_doc_reminders_run()'),
      ('notices-sweep-nightly',       '30 21 * * *',    'select public.notices_sweep(null), public.notice_clocks_refresh(null)')
    ) AS v(name, sched, cmd)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM cron.job WHERE jobname = j.name);
    PERFORM cron.schedule(j.name, j.sched, j.cmd);
  END LOOP;
END $$;

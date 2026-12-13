-- Storage: uploads need a proven caller; the open "Anyone can..." rules of
-- 20261215100000 are gone. pg_cron's calls to Edge Functions carry x-gst-cron.
BEGIN;
SELECT t.eq((SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (policyname LIKE 'Anyone can%' OR policyname IN ('Chat attachments are publicly accessible',
                   'Annual return evidence upload', 'Annual return evidence read'))), 0::bigint, 'open storage rules gone');
SELECT t.eq((SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND roles && ARRAY['public']::name[]), 0::bigint, 'no storage rule for public');
SELECT t.eq((SELECT count(*) FROM storage.buckets WHERE id IN ('return-pdfs', 'chat-attachments', 'annual-return-evidence', 'ai-cli-temp')), 4::bigint, 'buckets made');

-- signed out
SELECT t.req('{}', 'anon', '/object/return-pdfs/x.pdf', 'POST');
SET LOCAL ROLE anon;
SELECT t.refused($$INSERT INTO storage.objects (bucket_id, name) VALUES ('return-pdfs', 'a/signed-out.pdf')$$, 'signed out upload refused', '42501');
SELECT t.refused($$INSERT INTO storage.objects (bucket_id, name) VALUES ('chat-attachments', 'a/signed-out.png')$$, 'signed out chat upload refused', '42501');
SELECT t.refused($$INSERT INTO storage.objects (bucket_id, name) VALUES ('annual-return-evidence', 'a/signed-out.pdf')$$, 'signed out evidence upload refused', '42501');
-- staff
SELECT t.req(t.as_session('emp'), 'anon', '/object/return-pdfs/x.pdf', 'POST');
SELECT t.passes($$INSERT INTO storage.objects (bucket_id, name) VALUES ('return-pdfs', 'a/staff.pdf')$$, 'staff upload allowed');
SELECT t.passes($$INSERT INTO storage.objects (bucket_id, name) VALUES ('annual-return-evidence', 'a/staff.pdf')$$, 'staff evidence upload allowed');
SELECT t.eq(t.n($$SELECT id FROM storage.objects WHERE bucket_id = 'return-pdfs'$$), 1::bigint, 'staff read return-pdfs');
UPDATE storage.objects SET metadata = '{"x":1}' WHERE bucket_id = 'return-pdfs' AND name = 'a/staff.pdf';
-- a paired device (the extension uploads filed returns)
SELECT t.req(t.as_device('dev'), 'anon', '/object/return-pdfs/y.pdf', 'POST');
SELECT t.passes($$INSERT INTO storage.objects (bucket_id, name) VALUES ('return-pdfs', 'a/device.pdf')$$, 'device upload allowed');
-- a client: may upload, may not list
SELECT t.req(t.as_session('cla'), 'anon', '/object/return-pdfs/z.pdf', 'POST');
SELECT t.passes($$INSERT INTO storage.objects (bucket_id, name) VALUES ('return-pdfs', 'a/client.pdf')$$, 'client upload allowed');
SELECT t.eq(t.n($$SELECT id FROM storage.objects WHERE bucket_id = 'return-pdfs'$$), 0::bigint, 'client cannot list return-pdfs');
SELECT t.refused($$INSERT INTO storage.objects (bucket_id, name) VALUES ('annual-return-evidence', 'a/client.pdf')$$, 'client evidence upload refused', '42501');
-- signed out cannot read or change
SELECT t.req('{}', 'anon', '/object/list/return-pdfs', 'POST');
SELECT t.eq(t.n($$SELECT id FROM storage.objects$$), 0::bigint, 'signed out lists nothing');
UPDATE storage.objects SET name = 'a/moved.pdf' WHERE name = 'a/staff.pdf';
DELETE FROM storage.objects WHERE name = 'a/staff.pdf';
RESET ROLE;
SELECT t.eq((SELECT count(*) FROM storage.objects WHERE name = 'a/staff.pdf' AND metadata = '{"x":1}'), 1::bigint, 'staff update kept; signed out could not move or delete');

-- pg_cron
SELECT t.eq((SELECT count(*) FROM cron.job WHERE command ~ 'functions/v1/' AND command NOT LIKE '%x-gst-cron%'), 0::bigint,
            'every job calling an Edge Function carries x-gst-cron');
SELECT t.ok((SELECT count(*) FROM cron.job WHERE command LIKE '%x-gst-cron%') >= 2, 'reminders and outbox jobs rewritten');
SELECT t.eq((SELECT count(*) FROM pg_proc WHERE proname IN ('ai_tick_dispatch', 'notice_case_advice_dispatch')
              AND pronamespace = 'public'::regnamespace AND prosrc LIKE '%x-gst-cron%'), 2::bigint, 'dispatchers send x-gst-cron');
SELECT t.ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'approval-escalate') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'approval-digest'),
            'approval jobs scheduled');
-- run the outbox job's command as pg_cron would (no request): the call carries the secret
SELECT set_config('request.headers', '', true), set_config('request.jwt.claims', '', true);
SELECT public.tenant_instance_set('https://example-project.supabase.co', 'https://app.example.test', repeat('k', 40));
DO $$ BEGIN EXECUTE (SELECT command FROM cron.job WHERE jobname = 'gst-send-outbox-hourly'); END $$;
SELECT t.eq((SELECT headers ->> 'x-gst-cron' FROM net.http_request_queue ORDER BY id DESC LIMIT 1),
            (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'gst_cron_secret'), 'outbox call carries the cron secret');
SELECT t.eq((SELECT url FROM net.http_request_queue ORDER BY id DESC LIMIT 1),
            'https://example-project.supabase.co/functions/v1/send-gst-email', 'to this database''s own address');
SELECT t.eq((SELECT count(*) FROM vault.secrets WHERE name = 'gst_cron_secret'), 1::bigint, 'one cron secret after two runs');
ROLLBACK;

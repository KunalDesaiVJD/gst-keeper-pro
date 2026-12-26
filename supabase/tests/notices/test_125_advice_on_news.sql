-- "What to do now" is looked for only where something new arrived (20261226200000).
BEGIN;
UPDATE ai_settings SET read_enabled = true;
UPDATE ai_runner_status SET advice_checked_at = NULL;
INSERT INTO clients (id, name, gstin, gst_user_id) VALUES
 ('12500000-0000-0000-0000-000000000001', 'News Co', '24NEWSC0000A1Z5', 'newsc'),
 ('12500000-0000-0000-0000-000000000002', 'Quiet Co', '24QUIET0000A1Z5', 'quiet');
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, due_date, first_seen_at, created_at) VALUES
 ('12500000-0000-0000-0000-0000000000a1', '12500000-0000-0000-0000-000000000001', 'notices', 'n1', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', ist_today() - 5, 'ZN-1', 'NW-1', ist_today() + 25, now(), now()),
 ('12500000-0000-0000-0000-0000000000a2', '12500000-0000-0000-0000-000000000002', 'notices', 'n2', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', ist_today() - 5, 'ZN-2', 'QT-1', ist_today() + 25, now(), now());

-- New notices: both are advised, once; then nothing, and the watermark is set.
SELECT notice_case_advice_claim('t');
SELECT notice_case_advice_claim('t');
SELECT t_eq((SELECT count(*) FROM notice_case_advice WHERE client_id::text LIKE '12500000%' AND status = 'running'), 2::bigint, 'two new cases are advised');
SELECT notice_case_advice_finish(client_id, case_key, 'done', '{"headline": "Reply"}', notice_case_advice_hash(client_id, case_key), 'm')
  FROM notice_case_advice WHERE client_id::text LIKE '12500000%';
SELECT t_eq(notice_case_advice_claim('t'), NULL::jsonb, 'then nothing');
SELECT t_eq((SELECT advice_checked_at FROM ai_runner_status), now() - interval '2 minutes', 'and all was looked at');

-- An hour later: all of it is old.
UPDATE gst_notices SET created_at = now() - interval '1 hour', edited_at = NULL, stage_changed_at = now() - interval '1 hour' WHERE client_id::text LIKE '12500000%';
UPDATE notice_events SET created_at = now() - interval '1 hour' WHERE client_id::text LIKE '12500000%';
UPDATE notice_case_advice SET started_at = now() - interval '50 minutes', finished_at = now() - interval '50 minutes' WHERE client_id::text LIKE '12500000%';
SELECT t_eq((SELECT count(*) FROM notice_case_advice_news(now() - interval '2 minutes') n WHERE n.client_id::text LIKE '12500000%'), 0::bigint, 'no news');

-- A date passing is no news; nor is a pull that brings nothing new.
UPDATE notice_case_advice SET inputs_hash = 'older' WHERE client_id::text LIKE '12500000%';
INSERT INTO sync_run_items (client_id, step, status, rows_seen, rows_unchanged) VALUES ('12500000-0000-0000-0000-000000000001', 'notices', 'ok', 1, 1);
SELECT t_eq((SELECT count(*) FROM notice_case_advice_news(now() - interval '2 minutes') n WHERE n.client_id::text LIKE '12500000%'), 0::bigint, 'an unchanged pull is no news');
SELECT t_eq(notice_case_advice_claim('t'), NULL::jsonb, 'nothing is sent again');

-- A new paper for one client: that client's case only.
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json, first_seen_at) VALUES
 ('12500000-0000-0000-0000-000000000001', 'NW-1', 'nf1', 'ZN-ORD', 'ORDRS', '{}', now());
SELECT t_eq((SELECT array_agg(n.client_id::text) FROM notice_case_advice_news(now() - interval '2 minutes') n WHERE n.client_id::text LIKE '12500000%'),
            ARRAY['12500000-0000-0000-0000-000000000001'], 'a new paper is that client''s news');
SELECT t_eq(notice_case_advice_claim('t') ->> 'case_key', 'NW-1', 'its case is advised again');
SELECT notice_case_advice_finish('12500000-0000-0000-0000-000000000001', 'NW-1', 'done', '{"headline": "Reply"}', notice_case_advice_hash('12500000-0000-0000-0000-000000000001', 'NW-1'), 'm');
SELECT t_eq(notice_case_advice_claim('t'), NULL::jsonb, 'the quiet client''s case is not');

-- A document read, and a person asking, are news too.
INSERT INTO ai_documents (client_id, case_id, source, source_ref, role, status) VALUES ('12500000-0000-0000-0000-000000000002', 'QT-1', 'folder', 'news-1', 'notice', 'done');
SELECT t_eq(notice_case_advice_claim('t') ->> 'case_key', 'QT-1', 'a document read: advised again');
SELECT notice_case_advice_finish('12500000-0000-0000-0000-000000000002', 'QT-1', 'failed', NULL, NULL, NULL, NULL, 'down', 'error');
SELECT t_eq(notice_case_advice_claim('t'), NULL::jsonb, 'a failure waits six hours');
UPDATE notice_case_advice SET finished_at = now() - interval '6 hours 1 minute' WHERE case_key = 'QT-1';
SELECT t_eq(notice_case_advice_claim('t') ->> 'case_key', 'QT-1', 'and is then tried again');
SELECT notice_case_advice_request('12500000-0000-0000-0000-000000000001', 'NW-1', 'Partner');
SELECT t_eq(notice_case_advice_claim('t') ->> 'case_key', 'NW-1', 'Ask again is answered');
ROLLBACK;

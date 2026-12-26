-- A pull works out a client's linked cases once, and only when something changed (20261226190000).
BEGIN;
SET LOCAL track_functions = 'pl';
CREATE FUNCTION pg_temp.refreshes() RETURNS bigint LANGUAGE sql VOLATILE AS
  $$ SELECT coalesce(pg_stat_get_xact_function_calls('public.notice_case_links_refresh(uuid)'::regprocedure), 0) $$;
CREATE TEMP TABLE seen (k text PRIMARY KEY, n bigint);
CREATE FUNCTION pg_temp.since(p text) RETURNS bigint LANGUAGE sql VOLATILE AS
  $$ SELECT pg_temp.refreshes() - (SELECT n FROM seen WHERE k = p) $$;

INSERT INTO clients (id, name, gstin, gst_user_id) VALUES ('12400000-0000-0000-0000-000000000001', 'Once Works', '24ONCEW0000L1Z5', 'oncew');
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, financial_year) VALUES
 ('12400000-0000-0000-0000-0000000000a2', '12400000-0000-0000-0000-000000000001', 'notices', 'o2', 'Determination Of Tax',
  'Summary of the order (DRC-07)', ist_today() - 200, 'ZD2401010000002', 'AD-ORIG', '2019-20');

-- One call for a folder of three orders and an appeal, and the appeal is linked.
INSERT INTO seen SELECT 'first', pg_temp.refreshes();
SELECT sync_ingest('12400000-0000-0000-0000-000000000001', NULL, 'case_folder',
  '[{"portal_key":"A1","folder_section":"APLCN","reference_number":"ZD2401010000002","raw_json":{"apl":"APPEAL","orddtl":{"ordnum":"ZD2401010000002"}}},
    {"portal_key":"O1","folder_section":"ORDRS","reference_number":"ZD2401010000011","raw_json":{"n":1}},
    {"portal_key":"O2","folder_section":"ORDRS","reference_number":"ZD2401010000012","raw_json":{"n":2}},
    {"portal_key":"O3","folder_section":"ORDRS","reference_number":"ZD2401010000013","raw_json":{"n":3}}]'::jsonb, 'x', true, 'AD-APPEAL');
SELECT t_eq(pg_temp.since('first'), 1::bigint, 'four new papers: linked cases worked out once');
SELECT t_eq((SELECT parent_key || '/' || kind FROM notice_case_links WHERE child_key = 'AD-APPEAL'), 'AD-ORIG/appeal', 'and the appeal is linked');

-- The same folder again: nothing to work out, the papers still marked seen.
UPDATE gst_case_folder_items SET pulled_at = now() - interval '1 day' WHERE client_id = '12400000-0000-0000-0000-000000000001';
INSERT INTO seen SELECT 'same', pg_temp.refreshes();
SELECT sync_ingest('12400000-0000-0000-0000-000000000001', NULL, 'case_folder',
  '[{"portal_key":"A1","folder_section":"APLCN","reference_number":"ZD2401010000002","raw_json":{"apl":"APPEAL","orddtl":{"ordnum":"ZD2401010000002"}}},
    {"portal_key":"O1","folder_section":"ORDRS","reference_number":"ZD2401010000011","raw_json":{"n":1}},
    {"portal_key":"O2","folder_section":"ORDRS","reference_number":"ZD2401010000012","raw_json":{"n":2}},
    {"portal_key":"O3","folder_section":"ORDRS","reference_number":"ZD2401010000013","raw_json":{"n":3}}]'::jsonb, 'x', true, 'AD-APPEAL');
SELECT t_eq(pg_temp.since('same'), 0::bigint, 'an unchanged folder is not worked out again');
SELECT t_eq((SELECT count(*) FROM gst_case_folder_items WHERE client_id = '12400000-0000-0000-0000-000000000001' AND pulled_at = now()), 4::bigint, 'its papers are marked pulled');
SELECT t_eq((SELECT count(*) FROM notice_case_links WHERE child_key = 'AD-APPEAL'), 1::bigint, 'and the link stands');

-- A changed paper, and a removed one, are.
INSERT INTO seen SELECT 'changed', pg_temp.refreshes();
UPDATE gst_case_folder_items SET raw_json = '{"n":9}' WHERE portal_key = 'O1' AND client_id = '12400000-0000-0000-0000-000000000001';
SELECT t_eq(pg_temp.since('changed'), 1::bigint, 'a changed order is');
UPDATE gst_case_folder_items SET deleted_at = now() WHERE portal_key IN ('A1', 'O2') AND client_id = '12400000-0000-0000-0000-000000000001';
SELECT t_eq(pg_temp.since('changed'), 2::bigint, 'two removed in one statement: once');
SELECT t_eq((SELECT count(*) FROM notice_case_links WHERE child_key = 'AD-APPEAL'), 0::bigint, 'the removed appeal''s link goes');
UPDATE gst_case_folder_items SET deleted_at = NULL WHERE portal_key IN ('A1', 'O2') AND client_id = '12400000-0000-0000-0000-000000000001';

-- The notices step: its closing sweep works them out, once.
INSERT INTO seen SELECT 'step', pg_temp.refreshes();
SELECT sync_ingest('12400000-0000-0000-0000-000000000001', NULL, 'notices',
  '[{"portal_key":"o2","reference_number":"ZD2401010000002","notice_type":"Determination Of Tax","description":"Summary of the order (DRC-07)","case_id":"AD-ORIG"},
    {"portal_key":"o9","reference_number":"ZD2401010000019","notice_type":"Appeal","description":"Hearing notice issued","case_id":"AD-APPEAL"}]'::jsonb, 'x');
SELECT t_eq(pg_temp.since('step'), 1::bigint, 'a pull that brings a notice works them out once');

-- Applications: a new one once, the same again not.
INSERT INTO seen SELECT 'app', pg_temp.refreshes();
SELECT sync_ingest_applications('12400000-0000-0000-0000-000000000001', NULL,
  '[{"case_type_cd":"APPEL","portal_key":"p1","arn":"AD240124000001X","status":"Filed","filed_date":"01/02/2026","raw_json":{"a":1}},
    {"case_type_cd":"APPEL","portal_key":"p2","arn":"AD240124000002X","status":"Filed","filed_date":"02/02/2026","raw_json":{"a":2}}]'::jsonb, ARRAY['APPEL']);
SELECT t_eq(pg_temp.since('app'), 1::bigint, 'two new applications: once');
SELECT sync_ingest_applications('12400000-0000-0000-0000-000000000001', NULL,
  '[{"case_type_cd":"APPEL","portal_key":"p1","arn":"AD240124000001X","status":"Filed","filed_date":"01/02/2026","raw_json":{"a":1}},
    {"case_type_cd":"APPEL","portal_key":"p2","arn":"AD240124000002X","status":"Filed","filed_date":"02/02/2026","raw_json":{"a":2}}]'::jsonb, ARRAY['APPEL']);
SELECT t_eq(pg_temp.since('app'), 1::bigint, 'the same applications again: not');
ROLLBACK;

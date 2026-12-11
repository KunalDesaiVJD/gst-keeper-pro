-- Counsel ready (20261211120000, §40 of the positions): the section read
-- wherever it stands, an order kept only in the case folder, applications
-- dated by the portal, our own side on the timeline, the pre-deposit by the
-- order's and the SCN's dates, the GSTAT backlog, a show cause notice in an
-- appeal, a widely quoted order number, due dates, the job close and the
-- case's demand.
BEGIN;
INSERT INTO clients (id, name, gstin, gst_user_id, gst_password, inactive_at_hand) VALUES
 ('11900000-0000-0000-0000-000000000001', 'Counsel Ready Works', '24COUNS0000C1Z5', 'couns', 'p1', false);

-- 1. The section.
SELECT t_eq((SELECT string_agg(coalesce(notice_section_of(x), '-'), ',' ORDER BY o)
               FROM unnest(ARRAY['Section 74(1)', 'u/s 73', 'Section 74 A(1)', '74a', '173', 'FY 2017-18', '174', '73/74']) WITH ORDINALITY u(x, o)),
            '74,73,74A,74A,-,-,-,73', 'the section wherever it stands, 74A before 74, never inside a longer number');

-- The demand case: an SCN for FY 2020-21 under "Section 73(1)", replied and heard.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, financial_year,
                         section_of_law, amount_of_demand, reply_date, reply_ref_number, hearing_date) VALUES
 ('11900000-0000-0000-0000-0000000000a1', '11900000-0000-0000-0000-000000000001', 'notices', 'c1', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2024-09-20', 'ZD2409240000011', 'AD2409240000SCN', '2020-21', 'Section 73(1) of the CGST Act, 2017', 1000000,
  '2024-10-15', 'ZD2410240000R01', '2024-10-25');
SELECT t_eq((SELECT x ->> 'law' FROM jsonb_array_elements(notice_case_key_dates('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE x ->> 'kind' = 'pay_to_close'), 's.73(8)', '"Section 73(1)" reads as s.73: the 30 days to pay and close');
SELECT t_eq((SELECT count(*) FROM jsonb_array_elements(notice_case_key_dates('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE (x ->> 'time_barred')::boolean), 1::bigint, 'no order on record: the time for one ended');

-- 2. The order is only in the case folder's Orders tab.
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json, first_seen_at) VALUES
 ('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN', 'cf1', 'ZD2502250000022', 'ORDRS',
  '{"refid": "ZD2502250000022", "refdt": "20/02/2025", "sdtls": {"dtorder": {"fy": "2020-2021", "sec": "73", "type": "Assessment order and GST DRC-07"}}}', now() - interval '2 hours');
SELECT t_eq((SELECT count(*) FROM jsonb_array_elements(notice_case_key_dates('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE (x ->> 'time_barred')::boolean), 0::bigint, 'an order in the case folder is an order on record');
SELECT t_eq((SELECT count(*) FROM jsonb_array_elements(notice_case_key_dates('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE x ->> 'kind' = 'appeal_window' AND x ->> 'title' LIKE '%DRC-07 ZD2502250000022%'), 1::bigint,
            'and its time to appeal is counted');

-- 4. Our own side: the reply, the hearing, a DRC-03 linked to the notice.
INSERT INTO gst_drc03_filings (client_id, portal_key, arn, cause_of_payment, filed_date, cash_amount, credit_amount)
VALUES ('11900000-0000-0000-0000-000000000001', 'd1', 'AD2410240000DRC', 'Voluntary', '2024-10-18', 5000, 0);
INSERT INTO notice_payments (notice_id, kind, drc03_arn, amount, created_by_name)
VALUES ('11900000-0000-0000-0000-0000000000a1', 'drc03', 'AD2410240000DRC', 0, 'Test');
SELECT t_eq((SELECT string_agg((x ->> 'kind') || '@' || (x ->> 'date') || '/' || (x ->> 'from'), ',' ORDER BY x ->> 'kind')
               FROM jsonb_array_elements(notice_case_items('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE x ->> 'kind' IN ('reply', 'payment', 'hearing')),
            'hearing@2024-10-25/department,payment@2024-10-18/taxpayer,reply@2024-10-15/taxpayer', 'the reply, the payment and the hearing on the timeline');
SELECT t_eq((SELECT x ->> 'label' FROM jsonb_array_elements(notice_case_items('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE x ->> 'kind' = 'payment'), 'Paid by DRC-03 ₹5,000', 'the DRC-03 named by its ARN, with its amount');
-- The portal's own reply arrives: it stands, ours goes.
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json, first_seen_at) VALUES
 ('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN', 'cf2', 'ZD2410240000R01', 'REPLY',
  '{"reply": {"ntcno": "ZD2409240000011"}, "replydt": "15/10/2024"}', now() - interval '1 hour');
SELECT t_eq((SELECT count(*) FROM jsonb_array_elements(notice_case_items('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) x
              WHERE x ->> 'kind' = 'reply'), 0::bigint, 'a reply the portal has is not listed twice');

-- 3. Papers of one day: in the order they arrived.
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json, first_seen_at) VALUES
 ('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN', 'cf3', 'ZD2503250000033', 'NOTCE', '{"refid": "ZD2503250000033", "refdt": "03/03/2025"}', now() - interval '1 day'),
 ('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN', 'cf4', 'ZD2503250000044', 'NOTCE', '{"refid": "ZD2503250000044", "refdt": "03/03/2025"}', now() - interval '3 days');
SELECT t_eq((SELECT string_agg(x ->> 'reference', ',' ORDER BY o)
               FROM jsonb_array_elements(notice_case_items('11900000-0000-0000-0000-000000000001', 'AD2409240000SCN')) WITH ORDINALITY e(x, o)
              WHERE x ->> 'date' = '2025-03-03'), 'ZD2503250000044,ZD2503250000033', 'one day''s papers, first arrived first');

-- 3. An APL-01 is dated by the portal's filing date, not the date the AI read in it.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id) VALUES
 ('11900000-0000-0000-0000-0000000000b1', '11900000-0000-0000-0000-000000000001', 'notices', 'c2', 'Appeal',
  'Appeal admitted', '2026-07-08', 'ZD2407260000B01', 'AD2406260000APL');
INSERT INTO gst_case_folder_items (id, client_id, case_id, portal_key, reference_number, folder_section, raw_json) VALUES
 ('11900000-0000-0000-0000-0000000000f1', '11900000-0000-0000-0000-000000000001', 'AD2406260000APL', 'cf5', 'ZD2403260000ORD', 'APLCN',
  '{"arn": "AD2406260000APL", "aplnum": "APPEAL", "insertTimeStamp": "09/06/2026 18:50:10", "authdtls": {"dt": "09/06/2026"},
    "orddtl": {"ordnum": "ZD2403260000ORD", "orddt": "09/03/2026"}}');
INSERT INTO ai_documents (client_id, case_id, folder_item_id, source, source_ref, role, folder_section, label, status, title, doc_date)
VALUES ('11900000-0000-0000-0000-000000000001', 'AD2406260000APL', '11900000-0000-0000-0000-0000000000f1', 'folder', 'x:f5', 'application', 'APLCN',
        'APL01.pdf', 'done', 'Appeal against the order', '2025-10-29');
SELECT t_eq((SELECT x ->> 'date' FROM jsonb_array_elements(notice_case_items('11900000-0000-0000-0000-000000000001', 'AD2406260000APL')) x
              WHERE x ->> 'section' = 'APLCN'), '2026-06-09', 'the APL-01 on the day it was filed');

-- 5. The pre-deposit.
SELECT t_eq((notice_predeposit_required('{"disputed": {"igst": {"tx": 100000, "pen": 200000, "tot": 300000}}}', 's129', '2025-12-01', '2025-10-15', NULL) ->> 'required')::numeric,
            20000::numeric, 's.129 order of 15 Oct 2025: 10% of the penalty');
SELECT t_eq((notice_predeposit_required('{"disputed": {"igst": {"tx": 100000, "pen": 200000, "tot": 300000}}}', 's129', '2025-12-01', '2025-09-01', NULL) ->> 'required')::numeric,
            50000::numeric, 's.129 order of 1 Sep 2025: 25%, though appealed later');
SELECT t_eq((notice_predeposit_required('{"disputed": {"cgst": {"tx": 0, "pen": 500000, "tot": 500000}}}', 'first', '2025-12-01', '2025-11-01', '2025-09-01') ->> 'required')::numeric,
            0::numeric, 'penalty only, SCN before 1 Oct 2025: nothing, though the appeal came later');
SELECT t_eq((notice_predeposit_required('{"disputed": {"cgst": {"tx": 0, "pen": 500000, "tot": 500000}}}', 'first', '2025-12-01', '2025-11-01', '2025-10-05') ->> 'required')::numeric,
            50000::numeric, 'penalty only, SCN on or after 1 Oct 2025: 10%');
SELECT t_eq((notice_predeposit_required('{"disputed": {"cgst": {"tx": 0, "pen": 5000000000, "tot": 5000000000}}}', 'first', '2025-12-01', '2025-11-01', '2025-10-05') ->> 'required')::numeric,
            500000000::numeric, 'penalty only: no cap');

-- 6. The GSTAT backlog.
SELECT t_eq(notice_gstat_backlog_last_day('2026-04-15') || '/' || coalesce(notice_gstat_backlog_last_day('2026-05-02')::text, '-'),
            '2026-07-31/-', 'orders communicated before 1 May 2026: until 31 Jul 2026');

-- 7. A show cause notice in an appeal.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id) VALUES
 ('11900000-0000-0000-0000-0000000000b2', '11900000-0000-0000-0000-000000000001', 'notices', 'c3', 'Appeal',
  'Show cause notice issued', '2026-02-10', 'ZD2402260000B02', 'AD2406260000APL');
SELECT t_eq((SELECT form_code FROM gst_notices WHERE id = '11900000-0000-0000-0000-0000000000b2'), 'APL-SCN', 'never a DRC-01');
SELECT t_eq(notice_form_code('Determination Of Tax', 'Show Cause Notice (DRC-01)'), 'DRC-01', 'a demand SCN stays a DRC-01');

-- 9. A later paper does not take the SCN's reply date from the case folder.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id) VALUES
 ('11900000-0000-0000-0000-0000000000c1', '11900000-0000-0000-0000-000000000001', 'notices', 'c4', 'Scrutiny',
  'Proceedings dropped', '2025-03-01', 'ZD2503250000C01', 'AD2410240000SCR');
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json) VALUES
 ('11900000-0000-0000-0000-000000000001', 'AD2410240000SCR', 'cf6', 'ZD2410240000C00', 'NOTCE', '{"refid": "ZD2410240000C00", "refdt": "01/10/2024", "duedt": "31/10/2024"}');
SELECT notices_sweep('11900000-0000-0000-0000-000000000001');
SELECT t_eq((SELECT coalesce(due_date::text, '-') FROM gst_notices WHERE id = '11900000-0000-0000-0000-0000000000c1'), '-',
            'no reply date earlier than the paper itself');

-- 10. The evening close does not mark failed a client synced after the job started.
INSERT INTO sync_runs (id, mode, status, clients_total) VALUES ('11900000-0000-0000-0000-0000000000e1', 'autopilot:schedule', 'running', 1);
INSERT INTO portal_jobs (id, client_id, job_type, status, run_id, created_at)
VALUES ('11900000-0000-0000-0000-0000000000e2', '11900000-0000-0000-0000-000000000001', 'PULL_NOTICES_BUNDLE', 'queued',
        '11900000-0000-0000-0000-0000000000e1', now() - interval '3 hours');
INSERT INTO sync_run_items (run_id, client_id, step, status, created_at)
VALUES ('11900000-0000-0000-0000-0000000000e1', '11900000-0000-0000-0000-000000000001', 'notices', 'ok', now() - interval '1 hour');
SELECT portal_job_finish('11900000-0000-0000-0000-0000000000e2', NULL, 'failed', 'agent_offline', 'The scheduled Chrome was offline.');
SELECT t_eq((SELECT last_status FROM client_sync_status WHERE client_id = '11900000-0000-0000-0000-000000000001' AND step = 'notices'), 'ok',
            'the good sync of the day stands');

-- 11. The case's demand is its latest order's.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, amount_of_demand) VALUES
 ('11900000-0000-0000-0000-0000000000d1', '11900000-0000-0000-0000-000000000001', 'notices', 'c5', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2025-01-10', 'ZD2501250000D01', 'AD2501250000DEM', 1000000),
 ('11900000-0000-0000-0000-0000000000d2', '11900000-0000-0000-0000-000000000001', 'notices', 'c6', 'Determination Of Tax',
  'Summary of the order (DRC-07)', '2025-06-10', 'ZD2506250000D02', 'AD2501250000DEM', 600000);
SELECT t_eq((SELECT amount_of_demand FROM notice_cases_flat WHERE client_id = '11900000-0000-0000-0000-000000000001' AND case_key = 'AD2501250000DEM'),
            600000::numeric, 'the order''s demand, not the notice''s larger one');
ROLLBACK;

-- Reading and replies (20261211130000, §41 of the positions): registration
-- queries coded REG-03, the portal's reply filling the notice's, a case
-- notice's reply period, the reply options' amount, place, payment and
-- officer, the reader refusing another paper and its false conflicts, and an
-- issue deleted under its annexures.
BEGIN;
INSERT INTO clients (id, name, gstin, gst_user_id, inactive_at_hand) VALUES
 ('12000000-0000-0000-0000-000000000001', 'Reading Replies Traders', '27RDRPL0000R1Z5', 'rdrpl', false);
UPDATE notice_settings SET reply_place = NULL;

-- 1. Registration queries.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date) VALUES
 ('12000000-0000-0000-0000-0000000000a1', '12000000-0000-0000-0000-000000000001', 'notices', 'r1', 'Notice', 'Registration SCN', ist_today() - 2),
 ('12000000-0000-0000-0000-0000000000a2', '12000000-0000-0000-0000-000000000001', 'notices', 'r2', 'Notice', 'Cancellation SCN', ist_today() - 2),
 ('12000000-0000-0000-0000-0000000000a3', '12000000-0000-0000-0000-000000000001', 'notices', 'r3', 'Notice', 'Show Cause Notice for Cancellation of Registration', ist_today() - 2);
SELECT t_eq((SELECT string_agg(portal_key || '=' || form_code, ' ' ORDER BY portal_key) FROM gst_notices
              WHERE client_id = '12000000-0000-0000-0000-000000000001'),
            'r1=REG-03 r2=REG-03 r3=REG-17', 'the portal''s short labels are a REG-03; a genuine REG-17 stays');
SELECT t_eq((SELECT reply_days || ' ' || reply_day_kind FROM notice_form_rules WHERE form_code = 'REG-03'), '7 working',
            'seven working days to reply in REG-04 (rule 9(2))');
SELECT t_eq((SELECT effective_due FROM notice_facts WHERE id = '12000000-0000-0000-0000-0000000000a1'),
            add_working_days(ist_today() - 2, 7), 'the REG-03 period runs');
SELECT t_eq((SELECT string_agg(template_key, ',' ORDER BY sort, template_key) FROM notice_reply_options
              WHERE notice_id = '12000000-0000-0000-0000-0000000000a1'),
            'reg03_clarify,reg03_amendment,reg03_time', 'the REG-04 replies, never a reply to a cancellation notice');
SELECT t_eq((SELECT count(*) FROM notice_reply_options WHERE notice_id = '12000000-0000-0000-0000-0000000000a1'
              AND (reply_has_dash(body) OR body ~ 'for the period covered by the notice')), 0::bigint,
            'no dash and no tax period in a registration reply');

-- 2. The portal's reply fills the notice's.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, due_date) VALUES
 ('12000000-0000-0000-0000-0000000000b1', '12000000-0000-0000-0000-000000000001', 'notices', 'b1', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2024-08-26', 'ZD2408240000001', 'AD2408240000CS1', '2024-09-25'),
 ('12000000-0000-0000-0000-0000000000b2', '12000000-0000-0000-0000-000000000001', 'notices', 'b2', 'Determination Of Tax',
  'Intimation of tax ascertained (DRC-01A)', '2025-06-21', 'ZD2406250000002', 'AD2406250000CS2', '2025-06-26'),
 ('12000000-0000-0000-0000-0000000000b3', '12000000-0000-0000-0000-000000000001', 'notices', 'b3', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2024-08-26', 'ZD2408240000003', 'AD2408240000CS3', '2024-09-25');
UPDATE gst_notices SET reply_date = '2024-09-01', reply_ref_number = 'OURS' WHERE id = '12000000-0000-0000-0000-0000000000b3';
INSERT INTO gst_case_folder_items (client_id, case_id, portal_key, reference_number, folder_section, raw_json) VALUES
 ('12000000-0000-0000-0000-000000000001', 'AD2408240000CS1', 'f1', 'ZD2409240000R11', 'REPLY',
  '{"reply": {"ntcno": "ZD2408240000001", "decdtls": {"dt": "20/09/2024"}}}'),
 ('12000000-0000-0000-0000-000000000001', 'AD2408240000CS1', 'f2', 'ZD2410240000R12', 'REPLY',
  '{"reply": {"ntcno": "ZD2408240000001", "decdtls": {"dt": "05/10/2024"}}}'),
 ('12000000-0000-0000-0000-000000000001', 'AD2406250000CS2', 'f3', 'ZD2406250000R21', 'REPLY',
  '{"reply": {"intrefno": "ZD2406250000002", "intdt": "21/06/2025", "decdtls": {"dt": "25/06/2025"}}}'),
 ('12000000-0000-0000-0000-000000000001', 'AD2408240000CS3', 'f4', 'ZD2409240000R31', 'REPLY',
  '{"reply": {"ntcno": "ZD2408240000003", "decdtls": {"dt": "20/09/2024"}}}');
SELECT t_eq((notices_sweep('12000000-0000-0000-0000-000000000001') ->> 'replies_set')::int, 2, 'two replies filled by the sweep');
SELECT t_eq((SELECT string_agg(portal_key || '=' || reply_date || '/' || reply_ref_number || '/' || coalesce(reply_date_source, '-') || '/' || stage, ' ' ORDER BY portal_key)
               FROM gst_notices WHERE portal_key IN ('b1', 'b2', 'b3') AND client_id = '12000000-0000-0000-0000-000000000001'),
            'b1=2024-09-20/ZD2409240000R11/case_folder/filed b2=2025-06-25/ZD2406250000R21/case_folder/filed b3=2024-09-01/OURS/-/filed',
            'the first reply''s date and ARN, the stage filed (a DRC-01A by its intimation number); a reply on record kept');
SELECT t_eq((SELECT bool_and(is_replied AND NOT is_overdue) FROM notice_facts WHERE id IN
              ('12000000-0000-0000-0000-0000000000b1', '12000000-0000-0000-0000-0000000000b2')), true, 'replied, never overdue');
SELECT t_eq((notices_sweep('12000000-0000-0000-0000-000000000001') ->> 'replies_set')::int, 0, 'nothing to fill twice');

-- 3. A case notice with no portal due date: its form's period from the issue date.
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id) VALUES
 ('12000000-0000-0000-0000-0000000000c1', '12000000-0000-0000-0000-000000000001', 'notices', 'c1', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2024-08-22', 'ZD2408240000004', 'AD2408240000CS4'),
 ('12000000-0000-0000-0000-0000000000c2', '12000000-0000-0000-0000-000000000001', 'notices', 'c2', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2024-08-22', 'ZD2408240000005', NULL);
SELECT t_eq((SELECT effective_due::text || '/' || due_basis FROM notice_facts WHERE id = '12000000-0000-0000-0000-0000000000c1'),
            ('2024-08-22'::date + (SELECT reply_days FROM notice_form_rules WHERE form_code = 'DRC-01'))::text || '/computed',
            'a case SCN without a portal date gets the form''s period');
SELECT t_eq((SELECT effective_due FROM notice_facts WHERE id = '12000000-0000-0000-0000-0000000000c2'), NULL::date,
            'a portal-list notice from before the clocks went live still gets none');
SELECT t_eq((SELECT effective_due FROM notice_facts WHERE id = '12000000-0000-0000-0000-0000000000b1'), '2024-09-25'::date,
            'the portal''s own date first');

-- 4. Reply options: amount from the issues, the place (16 Dec 2026: the client's city, never
-- the State; "[place]" where no city is on record), the DRC-03, the officer.
INSERT INTO notice_issues (notice_id, seq, title, amount, issue_code) VALUES
 ('12000000-0000-0000-0000-0000000000c1', 1, 'Excess ITC', 41000, 'OTHER'),
 ('12000000-0000-0000-0000-0000000000c1', 2, 'Interest', 900, 'OTHER');
INSERT INTO gst_drc03_filings (client_id, portal_key, arn, cause_of_payment, filed_date, cash_amount, credit_amount)
VALUES ('12000000-0000-0000-0000-000000000001', 'd1', 'AD2409240000DR1', 'Voluntary', '2024-09-10', 900, 0);
INSERT INTO notice_payments (notice_id, kind, drc03_arn, amount, created_by_name)
VALUES ('12000000-0000-0000-0000-0000000000c1', 'drc03', 'AD2409240000DR1', 0, 'Test');
UPDATE gst_notices SET issued_by = 'Maharashtra',
       read_fields = '{"officer": {"value": "Ravi Kumar, State Tax Officer", "source": "ai"}}'
 WHERE id = '12000000-0000-0000-0000-0000000000c1';
SELECT t_eq((SELECT (x ->> 'demand_total_figure') || ' | ' || (x ->> 'place') || ' | ' || (x ->> 'payment_clause') || ' | ' || (x ->> 'officer')
               FROM notice_reply_context('12000000-0000-0000-0000-0000000000c1') x),
            'Rs. 41,900 | [place] | through FORM GST DRC 03 vide ARN AD2409240000DR1 dated 10 September 2024 for Rs. 900 | Ravi Kumar, State Tax Officer',
            'the issues'' sum, no State as the place, the linked DRC-03 and the officer read');
SELECT t_eq((SELECT count(*) FROM notice_reply_options WHERE notice_id = '12000000-0000-0000-0000-0000000000c1' AND body ~ '\[amount\]'),
            0::bigint, 'no [amount] left in its options');

-- 5. The reader.
DELETE FROM notice_extractions WHERE client_id = '12000000-0000-0000-0000-000000000001';
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, issued_by, financial_year) VALUES
 ('12000000-0000-0000-0000-0000000000e1', '12000000-0000-0000-0000-000000000001', 'notices', 'e1', 'Refunds',
  'Notice for Rejection of Application for Refund(RFD-08)', '2026-01-31', 'ZD2401260000E01', 'AA2401260000E01', NULL, NULL),
 ('12000000-0000-0000-0000-0000000000e2', '12000000-0000-0000-0000-000000000001', 'notices', 'e2', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', '2025-09-30', 'ZD2409250000E02', 'AD2409250000E02', 'Gujarat', '2020-21');
DELETE FROM notice_extractions WHERE client_id = '12000000-0000-0000-0000-000000000001';
INSERT INTO notice_extractions (id, notice_id, client_id, source, status, agent_id) VALUES
 ('12000000-0000-0000-0000-0000000000f1', '12000000-0000-0000-0000-0000000000e1', '12000000-0000-0000-0000-000000000001', 'ai', 'running', 'a1'),
 ('12000000-0000-0000-0000-0000000000f2', '12000000-0000-0000-0000-0000000000e2', '12000000-0000-0000-0000-000000000001', 'ai', 'running', 'a1');
SELECT t_eq(notice_read_finish('12000000-0000-0000-0000-0000000000f1', 'a1', 'done',
  '{"fields": {"officer": {"value": "R Prajapati, Deputy Commissioner", "quote_ok": true}, "period_from": {"value": "2025-10-01", "quote_ok": true}},
    "checks": {"form": {"expected": "RFD-08", "found": "RFD-06", "ok": false}, "reference": {"expected": "ZD2401260000E01", "found": "ZD2402260000X09", "ok": false}}}') ->> 'outcome',
  'needs_review', 'a reading of another paper (the refund order) needs a person');
SELECT t_eq((SELECT coalesce(issued_by, '-') || '/' || coalesce(period_from::text, '-') || '/' || coalesce(read_fields::text, '{}')
               FROM gst_notices WHERE id = '12000000-0000-0000-0000-0000000000e1'), '-/-/{}', 'and applies nothing');
SELECT t_eq((SELECT checks ->> 'other_paper' FROM notice_extractions WHERE id = '12000000-0000-0000-0000-0000000000f1'),
            'form RFD-06, not RFD-08', 'the reading is kept and says why');
SELECT t_eq(notice_read_finish('12000000-0000-0000-0000-0000000000f2', 'a1', 'done',
  '{"fields": {"officer": {"value": "Mukesh Vasava, State Tax Officer", "quote_ok": true}, "financial_year": {"value": "2020-2021", "quote_ok": true},
               "period_from": {"value": "2017-04-01", "quote_ok": true}, "period_to": {"value": "2018-03-31", "quote_ok": true}},
    "checks": {"form": {"expected": "DRC-01", "found": "SHOW CAUSE NOTICE", "ok": false}, "reference": {"expected": "ZD2409250000E02", "found": "GADT/TECH/SCN/81/2025", "ok": false}}}') ->> 'outcome',
  'applied', 'a heading and an office file number are no other paper; a State and an officer, or 2020-21 and 2020-2021, no conflict');
SELECT t_eq((SELECT issued_by || '/' || financial_year || '/' || period_from || '/' || period_to || '/' || (read_fields #>> '{officer,value}')
               FROM gst_notices WHERE id = '12000000-0000-0000-0000-0000000000e2'),
            'Gujarat/2020-21/2017-07-01/2018-03-31/Mukesh Vasava, State Tax Officer', 'the officer kept beside the State; GST from 1 July 2017');
SELECT t_eq((SELECT x ->> 'officer' FROM notice_reply_context('12000000-0000-0000-0000-0000000000e2') x),
            'Mukesh Vasava, State Tax Officer', 'the reply is addressed to the officer, not to "Gujarat"');

-- The reader's own check (notice-ai 1.9.0, checks.document): another document,
-- needs a person, one event; with a form found that is not the notice's too,
-- still one event.
UPDATE gst_notices SET issued_by = NULL, read_fields = '{}' WHERE id = '12000000-0000-0000-0000-0000000000e1';
INSERT INTO notice_extractions (id, notice_id, client_id, source, status, agent_id) VALUES
 ('12000000-0000-0000-0000-0000000000f3', '12000000-0000-0000-0000-0000000000e1', '12000000-0000-0000-0000-000000000001', 'ai', 'running', 'a1');
SELECT t_eq((SELECT r ->> 'outcome' || '/' || (r ->> 'why') FROM (SELECT notice_read_finish('12000000-0000-0000-0000-0000000000f3', 'a1', 'done',
  '{"fields": {"officer": {"value": "A Officer", "quote_ok": true}},
    "checks": {"document": {"ok": false, "why": "reference_mismatch"}}}') AS r) x),
  'needs_review/reference_mismatch', 'the reader itself says it read another document: a person looks');
SELECT t_eq((SELECT coalesce(issued_by, '-') FROM gst_notices WHERE id = '12000000-0000-0000-0000-0000000000e1'), '-', 'and nothing is applied');
SELECT t_eq((SELECT count(*)::int FROM notice_events WHERE event_type = 'read_by_ai' AND new_value ->> 'extraction_id' = '12000000-0000-0000-0000-0000000000f3'
               AND new_value ->> 'why' = 'reference_mismatch'), 1, 'one event, saying why');
INSERT INTO notice_extractions (id, notice_id, client_id, source, status, agent_id) VALUES
 ('12000000-0000-0000-0000-0000000000f4', '12000000-0000-0000-0000-0000000000e1', '12000000-0000-0000-0000-000000000001', 'ai', 'running', 'a1');
SELECT t_eq(notice_read_finish('12000000-0000-0000-0000-0000000000f4', 'a1', 'done',
  '{"checks": {"document": {"ok": false, "why": "form_mismatch"}, "form": {"expected": "RFD-08", "found": "RFD-06", "ok": false}}}') ->> 'other_paper',
  'form RFD-06, not RFD-08', 'both checks: one answer');
SELECT t_eq((SELECT count(*)::int FROM notice_events WHERE event_type = 'read_by_ai' AND new_value ->> 'extraction_id' = '12000000-0000-0000-0000-0000000000f4'),
  1, 'and one event');

-- A job the Edge Function's limit stopped goes back marked worker_limit, and its claim says so.
UPDATE notice_extractions SET status = 'running', agent_id = 'edge:dead', claimed_at = now() - interval '20 minutes', attempts = 1, reason_class = NULL,
       outcome = NULL, finished_at = NULL
 WHERE id = '12000000-0000-0000-0000-0000000000f4';
SELECT ai_jobs_reap();
SELECT t_eq((SELECT status || '/' || reason_class FROM notice_extractions WHERE id = '12000000-0000-0000-0000-0000000000f4'),
            'queued/worker_limit', 'stopped by the limit: queued again, marked worker_limit');
DO $$
DECLARE j jsonb;
BEGIN
  UPDATE ai_settings SET read_enabled = true, runner = 'edge', daily_cap_usd = 1000;
  UPDATE notice_extractions SET status = 'cancelled' WHERE status = 'queued' AND id <> '12000000-0000-0000-0000-0000000000f4';
  UPDATE ai_documents SET status = 'cancelled' WHERE status = 'queued';
  UPDATE notice_extractions SET priority = 1000 WHERE id = '12000000-0000-0000-0000-0000000000f4';
  j := ai_claim_next('edge:1');
  PERFORM t_eq(j ->> 'extraction_id' || '/' || (j ->> 'last_reason') || '/' || (j ->> 'attempt'),
               '12000000-0000-0000-0000-0000000000f4/worker_limit/2', 'the claim carries last_reason');
END $$;

-- 7. An issue deleted under its annexures.
SELECT reply_annexure_save('12000000-0000-0000-0000-0000000000c1', NULL, 'gstr3b_vs_2b', 'ready', 'Whole notice', ARRAY['04/2023'], '2023-24', '{}', '[]', '{}', 'h1');
SELECT reply_annexure_save('12000000-0000-0000-0000-0000000000c1', (SELECT id FROM notice_issues WHERE notice_id = '12000000-0000-0000-0000-0000000000c1' AND seq = 1),
                           'gstr3b_vs_2b', 'ready', 'Issue a', ARRAY['04/2023'], '2023-24', '{}', '[]', '{}', 'h2');
DELETE FROM notice_issues WHERE notice_id = '12000000-0000-0000-0000-0000000000c1' AND seq = 1;
SELECT t_eq((SELECT string_agg(title || '=' || is_current || '/' || (issue_id IS NOT NULL), ',' ORDER BY title) FROM reply_annexures
              WHERE notice_id = '12000000-0000-0000-0000-0000000000c1'),
            'Issue a=false/true,Whole notice=true/false', 'the issue''s annexure leaves the current set and keeps its issue; the delete goes through');
ROLLBACK;

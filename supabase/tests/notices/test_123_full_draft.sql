-- The full reply and its review (20261216100000, §16 and §17 of
-- REPLY_FACTORY_POSITIONS): the no dash rule keeps citations and form codes
-- whole, Circulars 183 and 193 only for FY 2017/18 to 2019/20, the city as the
-- place, an issue heading's amount said for what it is, no hearing that has
-- passed, the documents relied on from what is on record, and the assistant's
-- draft_full: its context, its sections and text cleaned, its review kept.
BEGIN;

-- ── The cleaner ────────────────────────────────────────────────────────────
SELECT t_eq(reply_clean_text('See paras 5-8 and pages 3–4 of the SCN, Circular No. 183/15/2022-GST, Notification No. 10/2017-Central Tax, FY 2019-20, GSTR3B and DRC01A.'),
            'See paras 5 to 8 and pages 3 to 4 of the SCN, Circular No. 183/15/2022 GST, Notification No. 10/2017 Central Tax, FY 2019/20, GSTR 3B and DRC 01A.',
            'ranges read "to", citations keep their numbers, form codes spaced');
SELECT t_eq(reply_has_dash(reply_clean_text('time-barred – as held in 2023-TIOL-123-HC-AHM-GST')), false, 'no dash is left');

-- ── Circulars 183 and 193 only for their years ─────────────────────────────
SELECT t_eq(reply_fit_old_circulars('The returns have been furnished. For the periods to which Circular No. 183/15/2022 GST dated 27 December 2022 and Circular No. 193/05/2023 GST dated 17 July 2023 apply, the certificates contemplated by those circulars are enclosed. The credit is therefore admissible.', 2021),
            'The returns have been furnished. The credit is therefore admissible.', 'FY 2021/22: the circulars sentence goes');
SELECT t_eq(reply_fit_old_circulars('A. For the differences, reliance is placed on Circular No. 183/15/2022 GST, which are enclosed. B.', 2018),
            'A. For the differences, reliance is placed on Circular No. 183/15/2022 GST, which are enclosed. B.', 'FY 2018/19: kept');
SELECT t_eq(reply_fit_old_circulars('Circular No. 193/05/2023 GST is relied on and enclosed. Rest.', NULL),
            'Circular No. 193/05/2023 GST is relied on and enclosed. Rest.', 'year unknown: kept');

-- ── The city, the amount label ─────────────────────────────────────────────
SELECT t_eq(reply_address_city('12, Alpha House, Ring Road, Surat, Surat, Gujarat, 395002'), 'Surat', 'the city of a portal address');
SELECT t_eq(reply_address_city('Gujarat, 395002'), NULL::text, 'never the State');
SELECT t_eq(reply_issue_amount_label(1812000, NULL, 1812000, true), 'the total demand of Rs. 18,12,000, including interest and penalty',
            'the whole demand is not shown as an issue''s ITC');
SELECT t_eq(reply_issue_amount_label(1812000, '[{"head":"igst","component":"tax","amount":1200000},{"head":"igst","component":"interest","amount":612000}]', 1812000, true),
            'tax of Rs. 12,00,000, Rs. 18,12,000 in all with interest and penalty', 'the tax part of an issue');
SELECT t_eq(reply_issue_amount_label(41000, NULL, 41900, true), 'Rs. 41,000', 'an issue''s own amount');

-- ── The reply options' facts ───────────────────────────────────────────────
INSERT INTO clients (id, name, gstin, gst_user_id, inactive_at_hand, ai_consent_at) VALUES
 ('12300000-0000-0000-0000-000000000001', 'Full Draft Traders', '24FDRFT0000F1Z5', 'fdraft', false, ist_today() - 30);
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id,
                         section_of_law, financial_year, hearing_date, demand) VALUES
 ('12300000-0000-0000-0000-0000000000a1', '12300000-0000-0000-0000-000000000001', 'notices', 'fd1', 'Show Cause Notice',
  'Show cause notice in FORM GST DRC-01', ist_today() - 20, 'ZD-FD-1', 'AD-FD-1', '73', '2021-22', ist_today() - 2,
  '{"igst": {"tax": 1200000, "interest": 412000, "penalty": 200000}}');
INSERT INTO notice_issues (notice_id, seq, title, amount, issue_code) VALUES
 ('12300000-0000-0000-0000-0000000000a1', 1, 'ITC', 1812000, 'ITC_NONFILER');
INSERT INTO notice_doc_requests (notice_id, item, status, requested_by_name) VALUES
 ('12300000-0000-0000-0000-0000000000a1', 'Supplier confirmations', 'received', 'Test');

DO $$
DECLARE x jsonb := notice_reply_context('12300000-0000-0000-0000-0000000000a1');
BEGIN
  PERFORM t_eq(x ->> 'hearing_clause', '', 'a hearing that has passed is not printed as fixed');
  PERFORM t_eq(x ->> 'place', '[place]', 'no city on record: a fill in, never the State');
  PERFORM t_eq(x ->> 'annexure_list', '(1) Supplier confirmations', 'no annexure: the documents received');
  PERFORM t_eq((x ->> 'issues_contest_paras') ~ 'Issue \(a\): ITC \(the total demand of Rs\. 18,12,000, including interest and penalty\)', true,
               'the heading says the total for what it is');
  PERFORM t_eq((x ->> 'issues_contest_paras') ~ 'Circular No\. 18', false, 'FY 2021/22: no Circular 183 or 193');
END $$;

-- ── The assistant: draft_full ──────────────────────────────────────────────
UPDATE ai_settings SET read_enabled = true, consent_scope = 'all_clients';
DO $$
DECLARE b jsonb := ai_assist_begin('12300000-0000-0000-0000-0000000000a1', 'draft_full', NULL, NULL, NULL, 'Staff');
        f jsonb;
BEGIN
  PERFORM t_eq(b ->> 'error', NULL::text, 'draft_full begins');
  PERFORM t_eq((SELECT mode FROM ai_assist_runs WHERE id = (b ->> 'run_id')::uuid), 'draft_full', 'the run is draft_full');
  PERFORM t_eq(b #>> '{context,client_id}', '12300000-0000-0000-0000-000000000001', 'the context names the client');
  PERFORM t_eq(b #>> '{context,reply_facts,place}', '[place]', 'and carries the reply facts');
  PERFORM t_eq(b #> '{context,reply_facts}' ? 'issues_contest_paras', false, 'without the template paragraphs');
  PERFORM t_eq((b #>> '{context,notice,demand,igst,tax}')::numeric, 1200000::numeric, 'the demand by head');
  PERFORM t_eq(b #>> '{context,today}', ist_today()::text, 'today');
  f := ai_assist_finish((b ->> 'run_id')::uuid, 'done',
    jsonb_build_object('answer', '', 'paragraphs', jsonb_build_array(jsonb_build_object('issue_seq', 1, 'heading', 'ITC', 'text', 'Time-barred, see paras 2-3.', 'examples_used', '[]'::jsonb)),
      'sections', jsonb_build_array(jsonb_build_object('key', 'facts', 'heading', 'B. STATEMENT OF FACTS', 'paragraphs', jsonb_build_array('1. FORM GST DRC-01 dated 2024-25.'))),
      'body', 'B. STATEMENT OF FACTS' || E'\n\n' || '1. FORM GST DRC-01, Circular No. 183/15/2022-GST.',
      'review', jsonb_build_object('summary', 'One gap.', 'items', '[]'::jsonb)),
    '{"input_tokens": 1000, "output_tokens": 100, "model": "claude-sonnet-5-5", "status": "ok"}'::jsonb, NULL, NULL);
  PERFORM t_eq(f ->> 'answer', 'B. STATEMENT OF FACTS' || E'\n\n' || '1. FORM GST DRC 01, Circular No. 183/15/2022 GST.', 'the text cleaned is the answer');
  PERFORM t_eq(f #>> '{output,paragraphs,0,text}', 'Time barred, see paras 2 to 3.', 'the issue part cleaned');
  PERFORM t_eq(f #>> '{output,sections,0,paragraphs,0}', '1. FORM GST DRC 01 dated 2024/25.', 'each section cleaned');
  PERFORM t_eq(f #>> '{review,summary}', 'One gap.', 'the review kept on the run');
END $$;
SELECT t_eq((SELECT count(*) FROM ai_assist_runs WHERE notice_id = '12300000-0000-0000-0000-0000000000a1' AND review IS NOT NULL), 1::bigint, 'one run with its review');

ROLLBACK;

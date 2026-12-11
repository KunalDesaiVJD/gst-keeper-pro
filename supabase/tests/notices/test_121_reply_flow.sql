-- The reply's own road (20261211140000, §15 of REPLY_FACTORY_POSITIONS): a new
-- version never silently sets aside one with the partner or approved, the
-- version filed is recorded, an issue's amount can be lowered under its
-- explained amount, annexure numbers stay put across rebuilds, the reply
-- options list annexures by that number, and the assistant gets the figures.
BEGIN;
INSERT INTO clients (id, name, gstin, gst_user_id, inactive_at_hand, ai_consent_at) VALUES
 ('12100000-0000-0000-0000-000000000001', 'Reply Flow Traders', '24RFLOW0000R1Z5', 'rflow', false, ist_today() - 30);
INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id) VALUES
 ('12100000-0000-0000-0000-0000000000a1', '12100000-0000-0000-0000-000000000001', 'notices', 'rf1', 'Scrutiny Of Returns',
  'Notice for intimating discrepancies in the return after scrutiny (ASMT-10)', ist_today() - 10, 'ZD-RF-1', 'AD-RF-1');

-- ── 1. Versions: confirmed, never silent ───────────────────────────────────
SELECT t_eq((notice_draft_new_version('12100000-0000-0000-0000-0000000000a1', 'Reply v1', NULL, NULL, NULL, 'Riya') ->> 'version')::int,
            1, 'the first version');
SELECT t_eq((SELECT stage FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), 'draft', 'the notice is at Draft');
SELECT t_eq(notice_draft_new_version('12100000-0000-0000-0000-0000000000a1', 'Reply v2', NULL, NULL, NULL, 'Riya') ->> 'error',
            'stale', 'a version started from an older view is refused');
UPDATE notice_drafts SET status = 'in_review' WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 1;
SELECT t_eq((SELECT stage FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), 'partner_review', 'with the partner');

DO $$
DECLARE v1 uuid := (SELECT id FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 1);
        r jsonb;
BEGIN
  r := notice_draft_new_version('12100000-0000-0000-0000-0000000000a1', 'Reply v2', v1, NULL, NULL, 'Riya');
  PERFORM t_eq(r ->> 'needs', 'withdraw_review', 'a version with the partner needs the person''s word');
  PERFORM t_eq((SELECT count(*) FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1'), 1::bigint, 'and nothing is written');
  BEGIN
    INSERT INTO notice_drafts (notice_id, version, body) VALUES ('12100000-0000-0000-0000-0000000000a1', 2, 'sneaked');
    RAISE EXCEPTION 'expected refusal';
  EXCEPTION WHEN raise_exception THEN
    PERFORM t_eq(SQLERRM ~ 'with the partner for review', true, 'a plain insert is refused too');
  END;
  r := notice_draft_new_version('12100000-0000-0000-0000-0000000000a1', 'Reply v2', v1, 'withdraw_review', NULL, 'Riya');
  PERFORM t_eq((r ->> 'version')::int, 2, 'confirmed: v2');
END $$;
SELECT t_eq((SELECT string_agg(version || ':' || status, ',' ORDER BY version) FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1'),
            '1:superseded,2:draft', 'v1 taken back from review');
SELECT t_eq((SELECT stage FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), 'draft', 'and the notice back at Draft');
SELECT t_eq((SELECT count(*) FROM notice_events WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND event_type = 'draft_review_withdrawn'),
            1::bigint, 'logged');

UPDATE notice_drafts SET status = 'in_review' WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2;
UPDATE notice_drafts SET status = 'approved', reviewed_by_name = 'Partner', reviewed_at = now()
 WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2;

-- An option is no back door.
INSERT INTO reply_templates (key, title, summary, stance, forms, body, sort)
VALUES ('zz_rf_explain', 'Explain', 'Explain the difference', 'explain', ARRAY['ASMT-10'], 'Reply to {{form_name}}.' || E'\n' || '{{annexure_list}}', 1)
ON CONFLICT (key) DO NOTHING;
SELECT notice_reply_options_refresh('12100000-0000-0000-0000-0000000000a1', true);
SELECT t_eq(notice_reply_option_use((SELECT id FROM notice_reply_options WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND template_key = 'zz_rf_explain'),
                                    NULL, 'Asha') ->> 'needs', 'supersede_approved', 'an option asks before setting an approval aside');
SELECT t_eq((SELECT status FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2), 'approved', 'v2 stays approved');

-- ── 2. The reply filed, with its version ───────────────────────────────────
SELECT t_eq(notice_reply_log('12100000-0000-0000-0000-0000000000a1', ist_today(), 'AA2412260000001', 'AA2412260000001',
                             (SELECT id FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 1),
                             NULL, NULL, 'Riya') ->> 'needs', 'reason', 'a version not approved needs a reason');
SELECT t_eq(notice_reply_log('12100000-0000-0000-0000-0000000000a1', ist_today(), 'AA2412260000001', 'AA2412260000001', NULL, NULL, NULL, 'Riya') ->> 'needs',
            'reason', 'no version at all, while there are drafts, needs a reason');
SELECT t_eq((notice_reply_log('12100000-0000-0000-0000-0000000000a1', ist_today(), 'AA2412260000001', 'AA2412260000001',
                              (SELECT id FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2),
                              NULL, NULL, 'Riya') ->> 'version')::int, 2, 'the approved version is filed');
SELECT t_eq((SELECT g.stage || '/' || g.reply_ref_number || '/' || (g.filed_draft_id = d.id) || '/' || d.status || '/' || d.filed_by_name
               FROM gst_notices g JOIN notice_drafts d ON d.notice_id = g.id AND d.version = 2
              WHERE g.id = '12100000-0000-0000-0000-0000000000a1'),
            'filed/AA2412260000001/true/filed/Riya', 'the notice names the version filed');
SELECT t_eq((SELECT count(*) FROM notice_events WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND event_type IN ('draft_filed', 'reply_filed_version')),
            2::bigint, 'both logged');
-- A version after filing (a written submission for a hearing) never touches the filed one.
SELECT t_eq((notice_draft_new_version('12100000-0000-0000-0000-0000000000a1', 'Submission',
              (SELECT id FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2), NULL, NULL, 'Riya') ->> 'version')::int,
            3, 'a version after filing needs no word');
SELECT t_eq((SELECT status FROM notice_drafts WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND version = 2), 'filed', 'the filed one stays filed');

-- ── 3. An issue's amount lowered under its explained amount ────────────────
INSERT INTO notice_issues (id, notice_id, seq, title, amount, explained_amount) VALUES
 ('12100000-0000-0000-0000-0000000000b1', '12100000-0000-0000-0000-0000000000a1', 1, 'ITC mismatch', 100000, 80000);
UPDATE notice_issues SET amount = 50000 WHERE id = '12100000-0000-0000-0000-0000000000b1';
SELECT t_eq((SELECT amount || '/' || explained_amount FROM notice_issues WHERE id = '12100000-0000-0000-0000-0000000000b1'),
            '50000/50000', 'the explained amount comes down with it');
DO $$
BEGIN
  UPDATE notice_issues SET explained_amount = 60000 WHERE id = '12100000-0000-0000-0000-0000000000b1';
  RAISE EXCEPTION 'expected refusal';
EXCEPTION WHEN check_violation THEN
  PERFORM t_eq(true, true, 'an explained amount typed over the amount is still refused');
END $$;

-- ── 4. Stable annexure numbers ─────────────────────────────────────────────
SELECT reply_annexure_save('12100000-0000-0000-0000-0000000000a1', NULL, 'gstr1_vs_3b', 'needs_data', 'GSTR 1 v 3B', '{}', '2023-24', NULL, NULL, NULL, 'h0');
SELECT reply_annexure_save('12100000-0000-0000-0000-0000000000a1', '12100000-0000-0000-0000-0000000000b1', 'gstr3b_vs_2b', 'ready', 'GSTR 3B v 2B',
       '{}', '2023-24', '{"headline":"ITC claimed exceeds 2B by Rs 50,000","heads":[{"head":"igst","notice":50000,"computed":20000,"difference":30000,"explained":30000,"to_pay":20000}],"lines":[{"label":"Timing","values":{"igst":-30000}}],"notes":["n1"]}'::jsonb,
       NULL, NULL, 'h1');
SELECT reply_annexure_save('12100000-0000-0000-0000-0000000000a1', NULL, 'gstr1_vs_3b', 'ready', 'GSTR 1 v 3B', '{}', '2023-24', '{"headline":"Outward tallies"}'::jsonb, NULL, NULL, 'h2');
SELECT t_eq((SELECT string_agg(recipe_key || '=' || coalesce(annexure_no::text, '-'), ',' ORDER BY generated_at, version) FROM reply_annexures
              WHERE notice_id = '12100000-0000-0000-0000-0000000000a1'),
            'gstr1_vs_3b=-,gstr3b_vs_2b=1,gstr1_vs_3b=2', 'numbered when first usable, in that order');
-- A rebuild keeps its number.
SELECT reply_annexure_save('12100000-0000-0000-0000-0000000000a1', '12100000-0000-0000-0000-0000000000b1', 'gstr3b_vs_2b', 'ready', 'GSTR 3B v 2B',
       '{}', '2023-24', '{"headline":"rebuilt"}'::jsonb, NULL, NULL, 'h3');
SELECT t_eq((SELECT version || ':' || annexure_no FROM reply_annexures
              WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND recipe_key = 'gstr3b_vs_2b' AND is_current),
            '2:1', 'version 2 is still Annexure 1');
SELECT notice_reply_options_refresh('12100000-0000-0000-0000-0000000000a1', true);
SELECT t_eq((SELECT inputs ->> 'annexure_list' FROM notice_reply_options WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND template_key = 'zz_rf_explain'),
            E'Annexure 1: GSTR 3B v 2B for the financial year 2023/24\nAnnexure 2: GSTR 1 v 3B for the financial year 2023/24',
            'the reply lists them by their own number');

-- ── 5. The assistant gets the figures ──────────────────────────────────────
UPDATE ai_settings SET read_enabled = true, consent_scope = 'all_clients';
UPDATE reply_annexures SET summary = '{"headline":"ITC claimed exceeds 2B","heads":[{"head":"igst","notice":50000,"computed":20000,"to_pay":20000}],"lines":[{"label":"Timing","values":{"igst":-30000}}]}'::jsonb
 WHERE notice_id = '12100000-0000-0000-0000-0000000000a1' AND recipe_key = 'gstr3b_vs_2b' AND is_current;
DO $$
DECLARE b jsonb := ai_assist_begin('12100000-0000-0000-0000-0000000000a1', 'draft', NULL, NULL, NULL, 'Staff');
BEGIN
  PERFORM t_eq(b ->> 'error', NULL::text, 'the assistant starts');
  PERFORM t_eq(b #>> '{context,annexures,0,label}', 'Annexure 1', 'annexures carry their number');
  PERFORM t_eq(b #>> '{context,annexures,0,lines,0,label}', 'Timing', 'and their lines');
  PERFORM t_eq(b #>> '{context,annexures,0,heads,0,head}', 'igst', 'and their heads');
  PERFORM t_eq((SELECT d ->> 'summary' FROM jsonb_array_elements(b -> 'context' -> 'documents') d WHERE d ->> 'label' = 'Annexure 1'),
               'ITC claimed exceeds 2B IGST: per notice Rs. 50,000, computed Rs. 20,000, to pay Rs. 20,000', 'handed over as a document too');
  PERFORM t_eq((SELECT d #>> '{paragraphs,0,text}' FROM jsonb_array_elements(b -> 'context' -> 'documents') d WHERE d ->> 'label' = 'Annexure 1'),
               'IGST Rs. minus 30,000', 'its lines signed');
END $$;

-- ── 6. When a reply's facts changed ────────────────────────────────────────
SELECT t_eq((SELECT reply_facts_changed_at FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), NULL::timestamptz, 'nothing changed yet');
UPDATE gst_notices SET remarks = 'a note' WHERE id = '12100000-0000-0000-0000-0000000000a1';
SELECT t_eq((SELECT reply_facts_changed_at FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), NULL::timestamptz, 'a remark is no fact of the reply');
UPDATE gst_notices SET amount_of_demand = 75000 WHERE id = '12100000-0000-0000-0000-0000000000a1';
SELECT t_eq((SELECT reply_facts_changed_at IS NOT NULL FROM gst_notices WHERE id = '12100000-0000-0000-0000-0000000000a1'), true, 'the demand is');
ROLLBACK;

-- Documents nobody read (20261216130000, §44 of the positions): a section read
-- more specifically and text differing only in spacing are no conflict, an
-- outcome paper is read (never a GSTR-3A), an item with no file in a case with
-- no file is read by its portal record, and a document skipped as too long is
-- queued again once the reader can read it in part.
BEGIN;
INSERT INTO clients (id, name, gstin, gst_user_id, inactive_at_hand, ai_consent_at) VALUES
 ('12200000-0000-0000-0000-000000000001', 'Coverage Traders', '24COVER0000R1Z5', 'cover', false, ist_today() - 30),
 ('12200000-0000-0000-0000-000000000002', 'Not Handled Traders', '24NOHND0000R1Z5', 'nohnd', false, ist_today() - 30);
UPDATE clients SET notices_handled = false WHERE id = '12200000-0000-0000-0000-000000000002';
UPDATE ai_settings SET read_enabled = true, read_backfill = true, auto_read_new = false, consent_scope = 'all_clients';

-- ── 1. Conflicts ───────────────────────────────────────────────────────────
SELECT t_eq(notice_read_is_conflict('section_of_law', '73', '73(5)'), false, '73 against 73(5) is the same section');
SELECT t_eq(notice_read_is_conflict('section_of_law', 'Section 74(5)', '74'), false, 'either way round');
SELECT t_eq(notice_read_is_conflict('section_of_law', '73', '74'), true, '73 against 74 is a conflict');
SELECT t_eq(notice_read_is_conflict('section_of_law', '73(5)', '73(9)'), true, 'two sub-sections are a conflict');
SELECT t_eq(notice_read_is_conflict('section_of_law', '73', '73I'), true, 'a misread section is for a person');
SELECT t_eq(notice_read_is_conflict('section_of_law', '73 & 74', '73(5)'), true, 'a held pair is not narrowed to one');
SELECT t_eq(notice_read_is_conflict('hearing_note',
              '11:30 · OFFICE OF THE ASSISTANT COMMISSIONER, UNIT-25, KALOL - 382721.',
              '11:30 am · OFFICE OF THE ASSISTANT COMMIS SIONER, UNIT-25, KALOL - 3 82721.'), false,
            'spacing, punctuation and am after a time are no conflict');
SELECT t_eq(notice_read_is_conflict('hearing_note',
              '11:00 · Office of Assistant Commissioner State Tax, Unit 93, Jilla Seva Sadan, Bahumali Bhavan, Rajkot',
              '11:00 · Office of Assistant Commission er State Tax, Unit 93, Jilla Seva Sadan, Bahumali Bhavan, R'), false,
            'a venue cut short is no conflict');
SELECT t_eq(notice_read_is_conflict('hearing_note', '11:00 · Unit 93, Rajkot', '12:00 · Unit 93, Rajkot'), true,
            'another time is a conflict');
SELECT t_eq(notice_read_is_conflict('due_date', '2023-01-11', '2023-01-10'), true, 'a date a day apart is still a conflict');

INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, section_of_law) VALUES
 ('12200000-0000-0000-0000-0000000000a1', '12200000-0000-0000-0000-000000000001', 'notices', 'c1', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', ist_today() - 5, 'ZD2412250000001', 'AD2412250000C01', '73'),
 ('12200000-0000-0000-0000-0000000000a2', '12200000-0000-0000-0000-000000000001', 'notices', 'c2', 'Determination Of Tax',
  'Show Cause Notice (DRC-01)', ist_today() - 5, 'ZD2412250000002', 'AD2412250000C02', '73');
SELECT t_eq(notice_apply_reading('12200000-0000-0000-0000-0000000000a1', NULL, 'ai', '{"section_of_law": "73(5)"}'::jsonb) -> 'applied',
            '["section_of_law"]'::jsonb, 'the more specific section is applied');
SELECT t_eq((SELECT section_of_law FROM gst_notices WHERE id = '12200000-0000-0000-0000-0000000000a1'), '73(5)', 'and kept');
SELECT t_eq(notice_apply_reading('12200000-0000-0000-0000-0000000000a2', NULL, 'ai', '{"section_of_law": "74"}'::jsonb) -> 'conflicts' ? 'section_of_law',
            true, 'another section stays a conflict');
SELECT t_eq((SELECT section_of_law FROM gst_notices WHERE id = '12200000-0000-0000-0000-0000000000a2'), '73', 'and is not applied');

-- ── 2. Outcome papers ──────────────────────────────────────────────────────
SELECT t_eq((SELECT string_agg(form_code, ',' ORDER BY form_code) FROM notice_type_settings WHERE read_outcome),
            'ACCEPTED,APL-02,DROPPED,LUT-APPROVED,PMT-03,REG-06,REG-15,RFD-04', 'the outcome papers');
SELECT t_eq(notice_read_as_outcome('GSTR-3A'), false, 'a GSTR-3A is never read');
SELECT t_eq(notice_read_as_outcome('DRC-01'), false, 'a notice is read as a notice');

INSERT INTO gst_notices (id, client_id, source, portal_key, notice_type, description, issue_date, reference_number, case_id, pdf_url) VALUES
 ('12200000-0000-0000-0000-0000000000b1', '12200000-0000-0000-0000-000000000001', 'notices', 'o1', 'Scrutiny Of Returns',
  'Proceedings dropped', ist_today() - 400, 'ZD2412250000011', 'AD2412250000C11',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/o1.pdf'),
 ('12200000-0000-0000-0000-0000000000b2', '12200000-0000-0000-0000-000000000001', 'notices', 'o2', 'Returns',
  'GSTR-3A notice', ist_today() - 400, 'ZD2412250000012', 'AD2412250000C12',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/o2.pdf'),
 ('12200000-0000-0000-0000-0000000000b3', '12200000-0000-0000-0000-000000000002', 'notices', 'o3', 'Scrutiny Of Returns',
  'Proceedings dropped', ist_today() - 400, 'ZD2412250000013', 'AD2412250000C13',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/o3.pdf');
UPDATE gst_notices SET form_code = 'DROPPED' WHERE id IN ('12200000-0000-0000-0000-0000000000b1', '12200000-0000-0000-0000-0000000000b3');
UPDATE gst_notices SET form_code = 'GSTR-3A' WHERE id = '12200000-0000-0000-0000-0000000000b2';
DELETE FROM notice_extractions WHERE client_id IN ('12200000-0000-0000-0000-000000000001', '12200000-0000-0000-0000-000000000002');
SELECT ai_sync();
SELECT t_eq((SELECT string_agg(portal_key, ',' ORDER BY portal_key) FROM gst_notices g
              WHERE g.portal_key IN ('o1', 'o2', 'o3')
                AND EXISTS (SELECT 1 FROM notice_extractions x WHERE x.notice_id = g.id AND x.source = 'ai' AND x.status = 'queued')),
            'o1', 'a dropped proceeding is read; a GSTR-3A and a client the firm does not handle are not');

-- ── 3. Items with no file: their portal records ────────────────────────────
INSERT INTO gst_case_folder_items (id, client_id, case_id, portal_key, reference_number, folder_section, raw_json, attachments) VALUES
 ('12200000-0000-0000-0000-0000000000f1', '12200000-0000-0000-0000-000000000001', 'AD2412250000C21', 'r1', 'ZD2412250000021', 'RTAUD',
  '{"noticeName": "Audit notice", "discrepencyFoundDuringAudit": "Excess ITC availed in GSTR-3B over GSTR-2B for the year 2019-20", "auditPeriodFrom": "01/04/2019"}'::jsonb,
  '[]'::jsonb),
 ('12200000-0000-0000-0000-0000000000f2', '12200000-0000-0000-0000-000000000001', 'AD2412250000C22', 'r2', 'R0220250312160031917', 'APLCN',
  '{"formNo": "GST RFD-01", "formDesc": "NIL Refund Application", "nilFile": true, "applnStatus": "Filed", "rfdSubDt": "12/03/2025 16:00:31"}'::jsonb,
  '[]'::jsonb),
 ('12200000-0000-0000-0000-0000000000f3', '12200000-0000-0000-0000-000000000001', 'AD2412250000C23', 'r3', 'ZD2412250000023', 'NOTCE',
  '{"noticeName": "Notice with its own file", "discrepancyDetails": "Mismatch between GSTR-1 and GSTR-3B for the whole year"}'::jsonb,
  '[{"label": "NOTICE.pdf", "url": "https://x.supabase.co/storage/v1/object/public/return-pdfs/r3.pdf"}]'::jsonb),
 ('12200000-0000-0000-0000-0000000000f4', '12200000-0000-0000-0000-000000000001', 'AD2412250000C23', 'r4', 'ZD2412250000024', 'REPLY',
  '{"replyType": "R", "reason": "We submit the reconciliation of GSTR-1 and GSTR-3B for the year with the documents"}'::jsonb,
  '[]'::jsonb);
SELECT t_eq((SELECT string_agg(source_ref, ',' ORDER BY source_ref) FROM ai_documents
              WHERE client_id = '12200000-0000-0000-0000-000000000001' AND source_ref LIKE 'record:%'),
            'record:12200000-0000-0000-0000-0000000000f1',
            'only the item in a case with no file is read by its record; never a NIL refund application, nor beside a file');
SELECT t_eq((SELECT role || '|' || (context ->> 'portal_record') || '|' || (body ~ 'discrepencyFoundDuringAudit: Excess ITC') || '|' || (url IS NULL)
               FROM ai_documents WHERE folder_item_id = '12200000-0000-0000-0000-0000000000f1'),
            'notice|true|true|true', 'the record is the text, one field a line, with no file');
UPDATE gst_case_folder_items SET attachments = '[{"label": "ADT01.pdf", "url": "https://x.supabase.co/storage/v1/object/public/return-pdfs/r1.pdf"}]'::jsonb
 WHERE id = '12200000-0000-0000-0000-0000000000f1';
SELECT t_eq((SELECT status || '/' || reason_class FROM ai_documents WHERE source_ref = 'record:12200000-0000-0000-0000-0000000000f1'),
            'cancelled/has_file', 'once the file is stored the record is not read');
SELECT t_eq((SELECT count(*) FROM ai_documents WHERE folder_item_id = '12200000-0000-0000-0000-0000000000f1' AND source_ref LIKE '%r1.pdf'),
            1::bigint, 'the file is');

-- ── 4. Too long, read in part now ──────────────────────────────────────────
INSERT INTO ai_documents (client_id, notice_id, case_id, source, source_ref, role, url, label, status, reason_class, finished_at) VALUES
 ('12200000-0000-0000-0000-000000000001', '12200000-0000-0000-0000-0000000000a2', 'AD2412250000C02', 'folder',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/long.pdf', 'reply_support',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/long.pdf', 'Long scan', 'skipped', 'too_long', now() - interval '20 days'),
 ('12200000-0000-0000-0000-000000000001', '12200000-0000-0000-0000-0000000000a1', 'AD2412250000C01', 'folder',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/cli.pdf', 'application',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/cli.pdf', 'Gateway down', 'failed', 'cli_unavailable', now() - interval '20 days'),
 ('12200000-0000-0000-0000-000000000001', '12200000-0000-0000-0000-0000000000a1', 'AD2412250000C01', 'folder',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/after.pdf', 'application',
  'https://x.supabase.co/storage/v1/object/public/return-pdfs/after.pdf', 'Too long with the key', 'failed', 'too_long', now() - interval '1 day');
DO $$
BEGIN
  IF to_regclass('public.ai_api_key') IS NULL THEN
    CREATE TABLE public.ai_api_key (id boolean PRIMARY KEY DEFAULT true, vault_secret_id uuid, saved_at timestamptz);
  END IF;
  DELETE FROM public.ai_api_key;
  PERFORM t_eq(ai_documents_requeue_readable(), 0, 'no key, nothing to read them with');
  EXECUTE 'INSERT INTO public.ai_api_key (vault_secret_id, saved_at) VALUES (gen_random_uuid(), now() - interval ''10 days'')';
  PERFORM t_eq(ai_documents_requeue_readable(), 2, 'the key reads them now: too long and gateway down, before the key');
  PERFORM t_eq((SELECT string_agg(label || ':' || status, ',' ORDER BY label) FROM ai_documents
                 WHERE client_id = '12200000-0000-0000-0000-000000000001' AND label IN ('Long scan', 'Gateway down', 'Too long with the key')),
               'Gateway down:queued,Long scan:queued,Too long with the key:failed', 'one that failed so after the key stays');
  PERFORM t_eq(ai_documents_requeue_readable(), 0, 'and nothing is queued twice');
END;
$$;
UPDATE ai_documents SET status = 'skipped', reason_class = 'too_long' WHERE label = 'Long scan';
SELECT t_eq(ai_documents_request('12200000-0000-0000-0000-0000000000a2') >= 1, true, 'a person''s Read takes a document skipped as too long');
SELECT t_eq((SELECT status FROM ai_documents WHERE label = 'Long scan'), 'queued', 'it is queued');
ROLLBACK;

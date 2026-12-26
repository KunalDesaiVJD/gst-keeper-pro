-- Figures of another client are refused, and those already saved are set aside (20261226212000).
-- Rows as they were saved before the rule: the trigger off.
ALTER TABLE public.gst_filed_returns DISABLE TRIGGER gst_filed_returns_zz_own_gstin;
INSERT INTO public.gst_filed_returns (client_id, period_month, return_type, status, summary, full_json, updated_at) VALUES
  (t.id('cla'), '05/2025', 'GSTR2B', 'Generated', '{"gstin":"27BBBBB0000B1Z5","docdata":{}}', NULL, now()),
  (t.id('cla'), '05/2025', 'GSTR2A', 'Pulled', '{"b2b":[{"ctin":"S9","inv":[1]}]}', NULL, now()),
  (t.id('cla'), '06/2025', 'GSTR2A', 'Pulled', '{"b2b":[{"ctin":"S1","inv":[1]},{"ctin":"S2","inv":[1]}]}', NULL, now()),
  (t.id('clb'), '06/2025', 'GSTR2A', 'Pulled', '{"b2b":[{"ctin":"S1","inv":[1]},{"ctin":"S2","inv":[1]},{"ctin":"S3","inv":[1]}]}', NULL, now()),
  (t.id('cla'), '07/2025', 'GSTR2A', 'Pulled', '{"b2b":[{"ctin":"S1","inv":[1]},{"ctin":"S7","inv":[1]}]}', NULL, now()),
  (t.id('clb'), '07/2025', 'GSTR2A', 'Pulled', '{"b2b":[{"ctin":"S1","inv":[1]}]}', NULL, now()),
  (t.id('cla'), '08/2025', 'GSTR1', 'Filed', '{}', '{"gstin":"27BBBBB0000B1Z5","b2b":[1]}', now()),
  (t.id('cla'), '09/2025', 'GSTR1', 'Filed', '{}', '{"gstin":"27AAAAA0000A1Z5","b2b":[1]}', now());
\ir ../../migrations/20261226212000_wrong_client_returns.sql
\ir ../../migrations/20261226212000_wrong_client_returns.sql
BEGIN;
SELECT t.eq(string_agg(period_month || ' ' || return_type, ',' ORDER BY period_month, return_type), '05/2025 GSTR2A,05/2025 GSTR2B,06/2025 GSTR2A,08/2025 GSTR1', 'set aside, once')
  FROM public.gst_filed_returns_set_aside;
SELECT t.ok(held #>> '{full_json,b2b,0}' = '1' AND belongs_to_gstin = '27BBBBB0000B1Z5', 'kept whole') FROM public.gst_filed_returns_set_aside WHERE period_month = '08/2025';
SELECT t.ok(status LIKE 'PULL FAILED: the figures held were another client%' AND full_json IS NULL AND pulled_at IS NULL OR period_month <> '08/2025', 'the month waits for a new pull') FROM public.gst_filed_returns WHERE client_id = t.id('cla') AND return_type = 'GSTR1';
SELECT t.eq(count(*), 3::bigint, 'the owner''s and its own rows stay') FROM public.gst_filed_returns
 WHERE period_month IN ('06/2025', '07/2025') AND summary <> '{}';
SELECT t.eq(status, 'Filed', 'its own file stays') FROM public.gst_filed_returns WHERE client_id = t.id('cla') AND period_month = '09/2025';
-- The rule
INSERT INTO public.gst_filed_returns (client_id, period_month, return_type, status, summary) VALUES (t.id('cla'), '10/2025', 'GSTR3B', 'Filed', '{"gstin":"27BBBBB0000B1Z5","x":1}');
SELECT t.ok(status LIKE 'PULL FAILED: the figures were those of GSTIN 27BBBBB0000B1Z5%' AND summary = '{}' AND last_error IS NOT NULL, 'a new row') FROM public.gst_filed_returns WHERE client_id = t.id('cla') AND period_month = '10/2025';
UPDATE public.gst_filed_returns SET status = 'Filed', summary = '{"gstin":"27AAAAA0000A1Z5","x":2}', arn = 'A1' WHERE client_id = t.id('cla') AND period_month = '10/2025';
SELECT t.ok(status = 'Filed' AND summary ->> 'x' = '2' AND last_error IS NULL, 'its own') FROM public.gst_filed_returns WHERE client_id = t.id('cla') AND period_month = '10/2025';
UPDATE public.gst_filed_returns SET status = 'Filed', summary = '{"gstin":"27BBBBB0000B1Z5","x":3}', arn = 'B1' WHERE client_id = t.id('cla') AND period_month = '10/2025';
SELECT t.ok(status = 'Filed' AND summary ->> 'x' = '2' AND arn = 'A1' AND last_error LIKE '%27BBBBB0000B1Z5%', 'over good figures: they stay') FROM public.gst_filed_returns WHERE client_id = t.id('cla') AND period_month = '10/2025';
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT 1 FROM public.gst_filed_returns_set_aside$$, 'not readable with the public key', '42501');
ROLLBACK;
-- The rows above are not in a transaction (the migration alters the table): taken off here.
DELETE FROM public.gst_filed_returns WHERE client_id IN (t.id('cla'), t.id('clb')) AND period_month LIKE '%/2025';
DELETE FROM public.gst_filed_returns_set_aside;

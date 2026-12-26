-- A portal pull never costs data already held (20261226210000).
BEGIN;
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;

-- 1. The door: rows replaced, extra columns kept, client and period its own.
SELECT t.eq(public.portal_pull_replace('credit_ledger', t.id('cla'), '11/2026',
  '[{"client_id":"00000000-0000-0000-0000-000000000000","period_month":"01/2020","igst":10,"cgst":1,"sgst":1,"cess":5,"is_debit":true,"entry_date":"2026-11-20","reference_no":"DI2411","balance":99.5,"description":"x"},{"igst":null,"cgst":2,"sgst":2,"is_debit":false}]') ->> 'rows', '2', 'two rows saved');
SELECT t.eq(count(*), 2::bigint, 'under the client and month given') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla') AND period_month = '11/2026';
SELECT t.eq(max(cess), 5::numeric, 'cess kept') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT t.eq(max(balance), 99.5, 'balance kept') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT t.eq(min(cess), 0::numeric, 'a missing cess is 0') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT t.eq(public.portal_pull_replace('credit_ledger', t.id('cla'), '11/2026', NULL, 'HTTP 503') ->> 'kept', 'true', 'a failure keeps');
SELECT t.eq(count(*), 2::bigint, 'the rows are still there') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT t.ok(NOT ok AND error = 'HTTP 503' AND last_ok_at IS NOT NULL AND rows_saved = 2, 'the failure is on record') FROM public.gst_pull_status WHERE client_id = t.id('cla') AND area = 'credit_ledger';
SELECT t.refused($$SELECT public.portal_pull_replace('credit_ledger', t.id('cla'), '11/2026', '[{"igst":"abc"}]')$$, 'a bad row');
SELECT t.eq(count(*), 2::bigint, 'a bad save takes nothing off') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT public.portal_pull_replace('credit_ledger', t.id('cla'), '11/2026', '[]');
SELECT t.eq(count(*), 0::bigint, 'a good nil month') FROM public.gst_credit_ledger_transactions WHERE client_id = t.id('cla');
SELECT t.ok(ok AND error IS NULL AND rows_saved = 0, 'on record as nil') FROM public.gst_pull_status WHERE client_id = t.id('cla') AND area = 'credit_ledger';
SELECT public.portal_pull_replace('cash_ledger', t.id('cla'), '11/2026', '[{"igst":1,"is_debit":true,"interest":2,"late_fee":3,"reference_no":"R","return_period":"10/2026","heads":{"igst":{"tx":1,"intr":2}}}]');
SELECT t.ok(interest = 2 AND penalty = 0 AND heads #>> '{igst,intr}' = '2', 'cash heads') FROM public.gst_cash_ledger_entries WHERE client_id = t.id('cla');
SELECT public.portal_pull_replace('liability_ledger', t.id('cla'), '11/2026', '[{"igst":1,"is_debit":true,"penalty":4}]');
SELECT public.portal_pull_replace('challans', t.id('cla'), 'all', '[{"cpin":"1","status":"PAID"}]');
SELECT public.portal_pull_replace('credit_reversal', t.id('cla'), '2026-2027', '[{"description":"opening"}]');
SELECT t.eq(is_opening_balance, false, 'its default') FROM public.gst_credit_reversal_reclaim_entries WHERE client_id = t.id('cla');
SELECT public.portal_pull_replace('rcm_statement', t.id('cla'), '2026-2027', '[]');
SELECT t.eq(public.portal_pull_replace('refunds', t.id('cla'), 'all', '[{},{}]') ->> 'rows', '2', 'refunds: the try only');
SELECT t.refused($$SELECT public.portal_pull_replace('refunds', t.id('cla'), '11/2026')$$, 'wrong period', '22023');
SELECT t.refused($$SELECT public.portal_pull_replace('challans', t.id('cla'), '11/2026', '[]')$$, 'wrong period', '22023');
SELECT t.refused($$SELECT public.portal_pull_replace('nope', t.id('cla'), 'all', '[]')$$, 'unknown area', '22023');
SELECT t.refused($$SELECT public.portal_pull_replace('challans', t.id('cla'), 'all', NULL)$$, 'no rows and no error', '22023');
SELECT t.refused($$INSERT INTO public.gst_pull_status (client_id, area, period_key, ok) VALUES (t.id('cla'), 'drc03', 'all', true)$$, 'no direct write', '42501');

-- Who may not.
SELECT t.req('{}');
SELECT t.refused($$SELECT public.portal_pull_replace('challans', t.id('cla'), 'all', '[]')$$, 'nobody', '42501');
SELECT t.eq(t.n('SELECT 1 FROM public.gst_pull_status'), 0::bigint, 'nobody reads');
SELECT t.req(t.as_session('cla'));
SELECT t.refused($$SELECT public.portal_pull_replace('challans', t.id('cla'), 'all', '[]')$$, 'a client login', '42501');
SELECT t.eq(t.n('SELECT 1 FROM public.gst_pull_status'), 0::bigint, 'a client login reads none');
RESET ROLE;

-- 2. gst_filed_returns
CREATE FUNCTION pg_temp.pull(p_type text, p jsonb) RETURNS public.gst_filed_returns LANGUAGE plpgsql AS $$
DECLARE r public.gst_filed_returns; v_set text; BEGIN
  SELECT string_agg(format('%1$I = excluded.%1$I', k), ', ') INTO v_set FROM jsonb_object_keys(p) k;
  EXECUTE format('INSERT INTO public.gst_filed_returns (client_id, period_month, return_type, updated_at, %1$s) '
    'SELECT t.id(''cla''), ''10/2026'', $1, now(), %1$s FROM jsonb_populate_record(NULL::public.gst_filed_returns, $2) '
    'ON CONFLICT (client_id, period_month, return_type) DO UPDATE SET updated_at = excluded.updated_at, %2$s RETURNING *',
    (SELECT string_agg(quote_ident(k), ', ') FROM jsonb_object_keys(p) k), v_set) INTO r USING p_type, p;
  RETURN r;
END $$;
-- GSTR-3B
SELECT t.ok(r.status = 'PULL FAILED: x' AND r.last_error = 'PULL FAILED: x', '3B: nothing held, the failure shows') FROM pg_temp.pull('GSTR3B', '{"status":"PULL FAILED: x"}') r;
SELECT t.ok(r.status = 'NF' AND r.last_error IS NULL, '3B: not filed is an answer') FROM pg_temp.pull('GSTR3B', '{"status":"NF","summary":{},"arn":null}') r;
SELECT t.ok(r.status = 'Filed' AND r.last_error IS NULL, '3B filed') FROM pg_temp.pull('GSTR3B', '{"status":"Filed","summary":{"a":1},"arn":"AA1","filed_date":"2026-11-20"}') r;
UPDATE public.gst_filed_returns SET pulled_at = '2026-11-21' WHERE client_id = t.id('cla') AND return_type = 'GSTR3B';
SELECT t.ok(r.status = 'Filed' AND r.summary = '{"a":1}' AND r.arn = 'AA1' AND r.filed_date = '2026-11-20' AND r.last_error LIKE 'NOT FILED%' AND r.last_error_at IS NOT NULL AND r.pulled_at = '2026-11-21', '3B: kept')
  FROM pg_temp.pull('GSTR3B', '{"status":"NOT FILED / NOT FOUND","summary":{},"arn":null,"filed_date":null}') r;
SELECT t.ok(r.status = 'Filed' AND r.summary = '{"a":1}' AND r.last_error LIKE '%"NF", not filed', '3B: a draft never replaces the filed') FROM pg_temp.pull('GSTR3B', '{"status":"NF","summary":{"a":2}}') r;
SELECT t.ok(r.summary = '{"a":1}' AND r.arn = 'AA1' AND r.last_error IS NOT NULL, '3B: hollow') FROM pg_temp.pull('GSTR3B', '{"status":"Filed","summary":{},"arn":"AA1"}') r;
SELECT t.ok(r.summary = '{"a":3}' AND r.last_error IS NULL AND r.last_error_at IS NULL, '3B: a good pull replaces and clears') FROM pg_temp.pull('GSTR3B', '{"status":"Filed","summary":{"a":3},"arn":"AA1"}') r;
-- GSTR-2B
SELECT pg_temp.pull('GSTR2B', '{"status":"Generated","summary":{"docdata":{"b2b":[1]}}}');
SELECT t.ok(r.summary ? 'docdata' AND r.status = 'Generated' AND r.last_error LIKE '%summary only: no part 2', '2B: summary only') FROM pg_temp.pull('GSTR2B', '{"status":"Generated","summary":{"fc":3,"_gstk":{"problem":"no part 2"}}}') r;
SELECT t.ok(r.summary ? 'docdata' AND r.last_error LIKE 'NOT GENERATED%', '2B: not generated') FROM pg_temp.pull('GSTR2B', '{"status":"NOT GENERATED / NOT FOUND","summary":{}}') r;
SELECT t.ok(r.summary #>> '{docdata,b2b,0}' = '2' AND r.last_error IS NULL, '2B: regenerated') FROM pg_temp.pull('GSTR2B', '{"status":"Generated","summary":{"docdata":{"b2b":[2]}}}') r;
-- GSTR-2A
SELECT pg_temp.pull('GSTR2A', '{"status":"NO DATA / NOT FOUND","summary":{"b2b":[],"cdn":[],"_meta":{}}}');
SELECT pg_temp.pull('GSTR2A', '{"status":"Pulled","summary":{"b2b":[{"inv":[1,2]}],"cdn":[{"nt":[1]}],"_meta":{"failedCtins":["a"]}}}');
SELECT t.ok(r.last_error IS NOT NULL AND jsonb_array_length(r.summary -> 'cdn') = 1, '2A: fewer documents, more missing') FROM pg_temp.pull('GSTR2A', '{"status":"Pulled","summary":{"b2b":[{"inv":[1,2]}],"_meta":{"failedCtins":[],"cdnProblem":"HTTP 500"}}}') r;
SELECT t.ok(r.last_error IS NOT NULL AND r.status = 'Pulled', '2A: empty') FROM pg_temp.pull('GSTR2A', '{"status":"NO DATA / NOT FOUND","summary":{"b2b":[],"_meta":{}}}') r;
SELECT t.ok(r.last_error IS NULL AND NOT (r.summary ? 'cdn'), '2A: fewer but complete replaces') FROM pg_temp.pull('GSTR2A', '{"status":"Pulled","summary":{"b2b":[{"inv":[1]}],"_meta":{"failedCtins":[]}}}') r;
-- GSTR-1
SELECT t.eq(r.last_error, 'PENDING: asked', '1: waiting') FROM pg_temp.pull('GSTR1', '{"status":"PENDING: asked"}') r;
SELECT t.ok(r.full_json = '{"b2b":[1]}' AND r.last_error IS NULL, '1: the file') FROM pg_temp.pull('GSTR1', '{"status":"Figures pulled (filing not confirmed)","full_json":{"b2b":[1]}}') r;
SELECT t.ok(r.status LIKE 'Figures%' AND r.full_json = '{"b2b":[1]}' AND r.last_error = 'PENDING: again', '1: asked again') FROM pg_temp.pull('GSTR1', '{"status":"PENDING: again"}') r;
SELECT t.ok(r.status = 'Filed' AND r.arn = 'AB1' AND r.full_json IS NOT NULL AND r.summary = '{"sec_sum":[]}', '1: the summary beside the file') FROM pg_temp.pull('GSTR1', '{"status":"Filed","summary":{"sec_sum":[]},"arn":"AB1"}') r;
SELECT t.ok(r.full_json = '{"b2b":[1]}' AND r.last_error LIKE '%in part', '1: part never replaces the whole') FROM pg_temp.pull('GSTR1', '{"status":"Filed","full_json":{"b2b":[],"_gstk":{"complete":false}}}') r;
SELECT t.ok(r.status = 'Filed' AND r.arn = 'AB1' AND r.last_error IS NULL, '1: once filed, filed') FROM pg_temp.pull('GSTR1', '{"status":"Figures pulled (filing not confirmed)","full_json":{"b2b":[2]},"arn":null}') r;
SELECT t.eq(r.full_json, '{"b2b":[2]}'::jsonb, '1: the newer file') FROM public.gst_filed_returns r WHERE client_id = t.id('cla') AND return_type = 'GSTR1';
-- A return the rule does not cover, and a clear asked for.
SELECT pg_temp.pull('GSTR9_STATUS', '{"status":"Filed","summary":{"a":1}}');
SELECT t.eq(r.status, 'PULL FAILED: y', 'annual rows as before') FROM pg_temp.pull('GSTR9_STATUS', '{"status":"PULL FAILED: y","summary":{}}') r;
SELECT set_config('gst.filed_returns_overwrite', 'on', true);
SELECT t.ok(r.summary = '{}', 'a clear asked for by the database itself') FROM pg_temp.pull('GSTR3B', '{"status":"PULL FAILED","summary":{}}') r;

-- 3. Refunds
INSERT INTO public.gst_refund_applications (client_id, arn, portal_key, refund_type) VALUES
  (t.id('cla'), 'R1', 'R1', 'EXBCL'), (t.id('cla'), 'R2', 'R2', 'INVITC'), (t.id('cla'), 'R3', 'R3', 'ANYOTH'), (t.id('cla'), 'R4', 'R4', 'XSPAY');
SELECT t.eq(string_agg(coalesce(source_ledger, '-'), ',' ORDER BY arn), 'Cash,ITC,-,-', 'by type') FROM public.gst_refund_applications WHERE client_id = t.id('cla');
INSERT INTO public.gst_case_folder_items (client_id, case_id, folder_section, portal_key, raw_json) VALUES
  (t.id('cla'), 'R3', 'APLCN', 'k1', '{"debitNo":"DC2901"}'),
  (t.id('cla'), 'R2', 'ORDRS', 'k2', '{"sdtls":{"proordervo":{"proamtdtl":{"provamt":{"igst":"90.50","cgst":0}}}}}');
SELECT t.eq(source_ledger, 'Cash', 'by the debit entry') FROM public.gst_refund_applications WHERE arn = 'R3';
SELECT t.eq(sanctioned_amount, 90.5, 'provisional') FROM public.gst_refund_applications WHERE arn = 'R2';
INSERT INTO public.gst_case_folder_items (client_id, case_id, folder_section, portal_key, raw_json) VALUES
  (t.id('cla'), 'R2', 'ORDRS', 'k3', '{"sdtls":{"sancordervo":{"sancamtdtl":{"igst":{"provamt":{"tax":"90.50"},"grsamt":{"tax":9.5}}}}}}');
SELECT t.eq(sanctioned_amount, 100::numeric, 'the final order') FROM public.gst_refund_applications WHERE arn = 'R2';
UPDATE public.gst_refund_applications SET source_ledger = NULL WHERE arn = 'R3';
SELECT t.eq(source_ledger, 'Cash', 'a sync that sends none does not blank it') FROM public.gst_refund_applications WHERE arn = 'R3';
ROLLBACK;

-- GSTR-9 / 9C prepared from Tally (20270102120000): test before on, all sheets or none, undo, the read kept, entries deleted after filing.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text, p_like text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE p_like THEN RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
CREATE TEMP TABLE s (k text PRIMARY KEY, v jsonb);
GRANT ALL ON s TO public;
CREATE OR REPLACE FUNCTION pg_temp.start(p_fresh boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$
  INSERT INTO s VALUES ('r', public.annual_books_read_start(t.id('cla'), '2025-26', p_fresh)) ON CONFLICT (k) DO UPDATE SET v = excluded.v $$;
CREATE OR REPLACE FUNCTION pg_temp.rid() RETURNS uuid LANGUAGE sql AS $$ SELECT (v->>'read_id')::uuid FROM s WHERE k = 'r' $$;
CREATE OR REPLACE FUNCTION pg_temp.save(p_month text, p_v jsonb, p_co jsonb, p_meta jsonb DEFAULT '{}') RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_books_save_entries(pg_temp.rid(), p_month, 0, p_v, p_co, p_meta);
  SELECT public.annual_books_month_done(pg_temp.rid(), p_month, jsonb_array_length(p_v)) $$;
CREATE OR REPLACE FUNCTION pg_temp.masters(p_close numeric) RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_books_save_masters(pg_temp.rid(), '[{"n":"Current Assets","p":""},{"n":"Stock-in-Hand","p":"Current Assets"},{"n":"Sales Accounts","p":""}]',
    jsonb_build_array(jsonb_build_object('n','Debtor','p','Current Assets','o',50,'c',p_close), '{"n":"Stock","p":"Stock-in-Hand","o":10,"c":99}'::jsonb,
      '{"n":"Sales 18%","p":"Sales Accounts","o":0,"c":-100,"head":"","tax":""}'::jsonb)) $$;
CREATE OR REPLACE FUNCTION pg_temp.rest() RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.save(m, '[]', '{}') FROM unnest(public.annual_books__months('2025-26')) m WHERE m <> '2025-05' $$;


SELECT t.req(t.as_session('gm'));
SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', ARRAY['27AAAAA0000A1Z5'], '');
CREATE OR REPLACE FUNCTION pg_temp.whole() RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.annual_books_reads SET finished_at = finished_at - interval '1 hour'; -- one transaction, one now()
  PERFORM pg_temp.start(true); PERFORM pg_temp.masters(168);
  PERFORM pg_temp.save('2025-05', '[{"g":"a","d":"2025-05-01","e":[["Debtor",100],["Sales 18%",-100]]},{"g":"b","d":"2025-05-02","e":[["Debtor",18],["Stock",-18]]}]', '{"Debtor":118,"Sales 18%":-100}');
  PERFORM pg_temp.rest();
  PERFORM public.annual_books_read_finish(pg_temp.rid());
  RETURN pg_temp.rid();
END $$;
CREATE OR REPLACE FUNCTION pg_temp.put(p_read uuid, p_ver int, p_key text DEFAULT 'sales') RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_draft_apply(t.id('cla'), '2025-26', p_read,
    jsonb_build_array(jsonb_build_object('key', p_key, 'version', p_ver, 'data', jsonb_build_object('partA', '[]'::jsonb, 'run', p_ver)), jsonb_build_object('key', 'rcm', 'version', p_ver, 'data', '{"categories":[]}'::jsonb)),
    '{"written":{"partA":[1]},"summary":{"n":1},"ledgers":["Sales 18%"]}') $$;
CREATE OR REPLACE FUNCTION pg_temp.ver(p_key text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE((SELECT version::text FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = p_key), 'none') $$;
DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26';
SELECT pg_temp.whole();

-- answers
SELECT t.passes($$SELECT public.annual_draft_answer(t.id('cla'), '{"nature|Interest":"exempt","head|Rent":"rent_insurance"}')$$, 'answered');
SELECT t.passes($$SELECT public.annual_draft_answer(t.id('cla'), '{"nature|Interest":"nil","head|Rent":null}')$$, 'changed, and taken back');
SELECT t.eq((SELECT string_agg(key || '=' || value, ',') FROM public.annual_ledger_choices), 'nature|Interest=nil', 'one answer stands');

-- the switch
SELECT pg_temp.refused($$SELECT pg_temp.put(pg_temp.rid(), 0)$$, '%is in test%', 'in test nothing is written');
SELECT t.eq(pg_temp.ver('sales'), 'none', 'and no sheet was made');
INSERT INTO public.gst_policy_values (policy, scope, scope_id, value, reason) VALUES ('annual_draft_from_tally', 'client', t.id('cla'), '"on"', 'Tested and accepted');
SELECT pg_temp.refused($$SELECT pg_temp.put(pg_temp.rid(), 0, 'gstr9c')$$, '%does not write this sheet%', 'never a 9C sheet');
SELECT t.passes($$SELECT pg_temp.put(pg_temp.rid(), 0)$$, 'switched on for this client');
SELECT t.eq(pg_temp.ver('sales') || pg_temp.ver('rcm'), '11', 'both sheets saved');
-- all or none: the second sheet is behind, so the first does not change either
SELECT pg_temp.refused($$SELECT public.annual_draft_apply(t.id('cla'), '2025-26', pg_temp.rid(), '[{"key":"sales","version":1,"data":{}},{"key":"rcm","version":7,"data":{}}]', '{}')$$, '%VERSION_CONFLICT%', 'a sheet changed meanwhile');
SELECT t.eq(pg_temp.ver('sales'), '1', 'nothing of it was saved');

-- who
SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT pg_temp.put(pg_temp.rid(), 1)$$, '%Read Tally%', 'an employee without the duty');
SELECT pg_temp.refused($$SELECT public.annual_draft_answer(t.id('cla'), '{"nature|Interest":"exempt"}')$$, '%Read Tally%', 'nor an answer');
SELECT t.req(t.as_session('cla'));
SELECT pg_temp.refused($$SELECT pg_temp.put(pg_temp.rid(), 1)$$, '%', 'nor a client');
SELECT t.req(t.as_session('gm'));

-- the read it stands on is kept, and an old read writes nothing
CREATE TEMP TABLE first AS SELECT pg_temp.rid() AS id;
SELECT pg_temp.whole(); SELECT pg_temp.whole(); SELECT pg_temp.whole();
SELECT t.eq((SELECT count(*) FROM public.annual_books_reads WHERE id = (SELECT id FROM first))::text, '1', 'three reads later it is still there');
SELECT t.eq((SELECT count(*) FROM public.annual_books_reads)::text, '3', 'with the last two');
SELECT pg_temp.refused($$SELECT pg_temp.put((SELECT id FROM first), 1)$$, '%read again meanwhile%', 'an older read');

-- the freeze holds for the draft too
SELECT t.req('{}'); SELECT set_config('request.headers', '', true), set_config('request.jwt.claims', '', true);
SAVEPOINT before_lock;
ALTER TABLE public.annual_return_periods DISABLE TRIGGER USER;
INSERT INTO public.annual_return_periods (client_id, financial_year) VALUES (t.id('cla'), '2025-26') ON CONFLICT DO NOTHING;
UPDATE public.annual_return_periods SET status = 'locked' WHERE client_id = t.id('cla') AND financial_year = '2025-26';
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT pg_temp.put(pg_temp.rid(), 1)$$, '%ANNUAL_RETURN%', 'a locked working');
ROLLBACK TO before_lock;
SELECT t.req(t.as_session('gm'));

-- undo, once
SELECT t.passes($$SELECT public.annual_draft_apply(t.id('cla'), '2025-26', NULL, '[{"key":"sales","version":1,"data":{"partA":[]}}]', NULL)$$, 'undone');
SELECT t.eq((SELECT status || written::text FROM public.annual_drafts), 'undone{}', 'and remembered as undone');
SELECT pg_temp.refused($$SELECT public.annual_draft_apply(t.id('cla'), '2025-26', NULL, '[]', NULL)$$, '%no draft%', 'nothing left to undo');
SELECT t.passes($$SELECT public.annual_draft_apply(t.id('cla'), '2025-26', pg_temp.rid(), '[]', '{"written":{},"ledgers":["Sales 18%"]}')$$, 'prepared again');

-- deleted 90 days after filing, never before
SELECT pg_temp.refused($$SELECT public.annual_books_retention()$$, '%', 'a person never runs it');
SELECT set_config('request.headers', '', true), set_config('request.jwt.claims', '', true);
SELECT t.eq(public.annual_books_retention(), 0, 'not filed');
SELECT t.eq((SELECT sum(jsonb_array_length(vouchers))::text FROM public.annual_books_chunks WHERE read_id = pg_temp.rid()), '2', 'nothing deleted');
ALTER TABLE public.gst_filed_returns DISABLE TRIGGER USER;
INSERT INTO public.gst_filed_returns (client_id, period_month, return_type, status, arn, filed_date) VALUES
  (t.id('cla'), '03/2026', 'GSTR9_STATUS', 'Filed', 'AA', current_date - 200), (t.id('cla'), '03/2026', 'GSTR9C_STATUS', 'Filed', 'AB', current_date - 20);
SELECT t.eq(public.annual_books_retention(), 0, '9C filed 20 days ago');
UPDATE public.gst_filed_returns SET filed_date = current_date - 90 WHERE return_type = 'GSTR9C_STATUS';
SELECT t.ok(public.annual_books_retention() >= 1, 'both filed 90 days ago');
ALTER TABLE public.gst_filed_returns ENABLE TRIGGER USER;
SELECT t.eq((SELECT string_agg(v->>'g', ',') FROM public.annual_books_chunks c, jsonb_array_elements(c.vouchers) v WHERE c.read_id = pg_temp.rid()), 'a', 'the entry behind a figure stays, the other goes');
SELECT t.eq((SELECT count(*) FROM public.annual_books_ledgers WHERE read_id = pg_temp.rid())::text, '3', 'the trial balance stays');
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT public.annual_draft_apply(t.id('cla'), '2025-26', pg_temp.rid(), '[]', '{}')$$, '%deleted after filing%', 'nothing is prepared from books in part');

-- nobody writes past the functions
SET LOCAL ROLE anon;
SELECT t.eq((SELECT count(*) FROM public.annual_drafts)::text, '1', 'staff see the draft');
SELECT pg_temp.refused($$INSERT INTO public.annual_ledger_choices (client_id, key, value) VALUES (t.id('cla'), 'abc', 'x')$$, '%permission denied%', 'no direct write');
RESET ROLE;
-- a client still deletes whole
SELECT set_config('request.headers', '', true), set_config('request.jwt.claims', '', true);
SELECT t.passes($$DELETE FROM public.annual_books_reads WHERE client_id = t.id('clb')$$, 'others go freely');
ROLLBACK;

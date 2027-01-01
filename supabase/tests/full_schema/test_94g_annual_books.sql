-- A client's books read from Tally (20270102100000): the match by GSTIN, the ticket, the saves, the tie.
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

-- the match
SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', ARRAY['27AAAAA0000A1Z5'], '')$$, '%Match a Tally company%', 'an employee without the duty');
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT public.annual_books_read_start(t.id('cla'), '2025-26')$$, '%match the Tally company%', 'no match yet');
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', ARRAY['27BBBBB0000B1Z5'], 'AAAAA0000A', 'It is this client, seen')$$, '%is of GSTIN%', 'another client''s GSTIN');
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', '{}', 'ZZZZZ0000Z', 'It is this client, seen')$$, '%of PAN%', 'another PAN, even with a reason');
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', '{}', 'AAAAA0000A')$$, '%Say how you know%', 'PAN only, no reason');
SELECT t.passes($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', '{}', 'AAAAA0000A', 'Opened with the client')$$, 'PAN with a reason');
-- by name (20270102130000)
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Some Other Co', '{}', '')$$, '%not this client''s name%', 'a different name, no reason');
SELECT t.passes($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Some Other Co', '{}', '', 'Their trade name')$$, 'a different name with a reason');
SELECT t.passes($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'M/s. CLIENT  A. Test (2025-26)', '{}', '')$$, 'the same name alone');
SELECT t.eq((SELECT matched_on FROM public.tally_company_matches WHERE removed_at IS NULL), 'name', 'kept as matched by name');
SELECT pg_temp.refused($$SELECT public.tally_company_match(t.id('clb'), 'g1', 'Anything', '{}', '', 'Said to be this one')$$, '%already matched%', 'one nameless company, one client');
SELECT t.eq(public.tally_company_names(t.id('cla'), ARRAY['client a test', 'Other'])::text, '{"Other": "other", "client a test": "same"}', 'the names judged for the list');
SELECT t.eq(has_function_privilege('anon', 'public.tally_name__fit(uuid, text)', 'execute')::text, 'false', 'the name rule is not callable by itself');
SELECT t.eq(public.tally_name_key(a), public.tally_name_key(b), a || ' = ' || b) FROM (VALUES ('Rao & Co Pvt. Ltd. - (from 1-Apr-25)', 'RAO AND CO PRIVATE LIMITED'), ('Rao Steel FY 25-26', 'RAO STEEL'), ('M/S Rao Steel - 2025-2026', 'Rao Steel')) x(a, b);
SELECT t.eq((public.tally_name_key('Rao Steel 2') = public.tally_name_key('Rao Steel'))::text, 'false', 'a number that is part of the name counts');
SELECT t.passes($$SELECT public.tally_company_match(t.id('cla'), 'g1', 'Co', ARRAY['24AAAAA0000A1ZB', '27AAAAA0000A1Z5'], '')$$, 'by GSTIN, in place of the earlier match');
SELECT t.eq((SELECT count(*) FROM public.tally_company_matches WHERE removed_at IS NULL)::text, '1', 'one match stands');

-- the ticket
SELECT pg_temp.start();
SELECT pg_temp.refused($$SELECT public.annual_books_ticket((SELECT v->>'ticket' FROM s))$$, '%paired%', 'a browser session is not the Helper');
SELECT t.req(t.as_device('dev'));
SELECT t.eq(public.annual_books_ticket((SELECT v->>'ticket' FROM s))->>'company_guid', 'g1', 'the paired PC reads the ticket');
SELECT pg_temp.refused($$SELECT public.annual_books_ticket('nonsense')$$, '%closed%', 'an unknown ticket');

-- the saves
SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT pg_temp.masters(168)$$, '%Read Tally%', 'an employee cannot save into it');
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.masters(168);
SELECT pg_temp.refused($$SELECT pg_temp.save('2026-04', '[]', '{}')$$, '%not a month%', 'a month of another FY');
SELECT pg_temp.refused($$SELECT pg_temp.save('2025-05', '[{"g":"a","d":"2025-06-01","e":[]}]', '{}')$$, '%another month or GSTIN%', 'an entry of another month');
SELECT pg_temp.refused($$SELECT pg_temp.save('2025-05', '[{"g":"a","d":"2025-05-01","cg":"24AAAAA0000A1ZB","e":[]}]', '{}')$$, '%another month or GSTIN%', 'an entry of another GSTIN');
SELECT pg_temp.refused($$SELECT public.annual_books_read_finish(pg_temp.rid())$$, '%not every month%', 'half-read books');
SELECT pg_temp.save('2025-05', '[{"g":"a","d":"2025-05-01","t":"Sales","n":"1","p":"Debtor","x":"Being goods","cg":"27AAAAA0000A1Z5","e":[["Debtor",118],["Sales 18%",-100],["CGST",-18]]}]',
  '{"Debtor":118,"Sales 18%":-100}');
SELECT pg_temp.refused($$SELECT public.annual_books_save_entries(pg_temp.rid(), '2025-05', 1, '[]', '{}', '{}')$$, '%already read%', 'a finished month is closed');
SELECT pg_temp.start(); -- goes on where it stopped
SELECT t.eq((SELECT v->'months_done' FROM s)::text, '["2025-05"]', 'the months read are kept');
SELECT pg_temp.rest();
SELECT t.eq(public.annual_books_read_finish(pg_temp.rid())->>'status', 'complete', 'opening + entries = closing');
SELECT t.eq((SELECT credits[2]::text FROM public.annual_books_ledgers WHERE name = 'Sales 18%'), '100.00', 'May is the second month');
SELECT t.eq((SELECT path::text FROM public.annual_books_ledgers WHERE name = 'Stock'), '{"Current Assets",Stock-in-Hand}', 'group path from the top');
SELECT t.eq((SELECT public.annual_books_entries(pg_temp.rid(), 'Debtor', '2025-05')->0->>'a'), '118', 'a ledger opens its entries');
SELECT pg_temp.refused($$SELECT pg_temp.masters(168)$$, '%closed%', 'a finished read cannot be changed');

-- a balance that does not tie, and a ledger the list does not hold
SELECT pg_temp.start(); SELECT pg_temp.masters(170);
SELECT pg_temp.save('2025-05', '[{"g":"a","d":"2025-05-01","e":[["Debtor",118],["Sales 18%",-100]]}]', '{"Debtor":118,"Sales 18%":-100,"Lost":-18}');
SELECT pg_temp.rest();
SELECT t.eq(public.annual_books_read_finish(pg_temp.rid())->>'status', 'untied', 'does not tie');
SELECT t.eq((SELECT checks->'untied_list'->0->>'name' FROM public.annual_books_reads WHERE id = pg_temp.rid()), 'Debtor', 'and says which ledger');
SELECT t.eq((SELECT checks->>'unknown' FROM public.annual_books_reads WHERE id = pg_temp.rid()), '["Lost"]', 'and which is unknown');
-- entries with no GSTIN stop a company of several registrations only
SELECT pg_temp.start(); SELECT pg_temp.masters(168);
SELECT pg_temp.save('2025-05', '[{"g":"a","d":"2025-05-01","e":[["Debtor",118],["Sales 18%",-100]]}]', '{"Debtor":118,"Sales 18%":-100}', '{"no_gstin":1,"others":{"24AAAAA0000A1ZB":3}}');
SELECT pg_temp.rest();
SELECT t.eq(public.annual_books_read_finish(pg_temp.rid())->>'status', 'untied', 'entries without a registration');
SELECT t.eq((SELECT count(*) FROM public.annual_books_reads)::text, '2', 'the last two reads are kept');

-- nobody writes past the functions; taking the match off closes an open read
SELECT pg_temp.start();
SELECT t.passes($$SELECT public.tally_company_unmatch(t.id('cla'))$$, 'the match is taken off');
SELECT pg_temp.refused($$SELECT pg_temp.masters(168)$$, '%closed%', 'and the open read with it');
SET LOCAL ROLE anon;
SELECT t.eq((SELECT count(*) > 0 FROM public.annual_books_chunks)::text, 'true', 'staff read the entries');
SELECT pg_temp.refused($$INSERT INTO public.annual_books_reads (client_id, financial_year, match_id, company_name, gstin) VALUES (t.id('cla'), '2025-26', gen_random_uuid(), 'x', 'x')$$, '%permission denied%', 'no direct write');
SELECT pg_temp.refused($$SELECT * FROM public.annual_books_tickets$$, '%permission denied%', 'tickets are private');
RESET ROLE;
SELECT t.req('{}');
SET LOCAL ROLE anon;
SELECT t.eq((SELECT count(*) FROM public.annual_books_chunks)::text, '0', 'a signed-out reader sees nothing');
ROLLBACK;

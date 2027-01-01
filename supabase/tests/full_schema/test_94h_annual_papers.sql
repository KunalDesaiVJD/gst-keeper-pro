-- Supporting papers of GSTR-9 / 9C (20270102110000): private storage, one client's only, once each, removed by the right person.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text, p_like text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE p_like THEN RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.put(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO storage.objects (bucket_id, name) VALUES ('annual-return-papers', t.id('cla')::text || '/2025-26/' || p_name) $$;
CREATE OR REPLACE FUNCTION pg_temp.add(p_name text, p_sha text, p_parts int DEFAULT 2) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.annual_paper_add(t.id('cla'), '2025-26', jsonb_build_object('name', p_name, 'path', t.id('cla')::text || '/2025-26/' || p_name, 'size', 10,
    'sha256', repeat(p_sha, 64), 'status', 'part', 'missed', '["page 2 (scanned)"]'::jsonb, 'scan_pages', '[2]'::jsonb, 'type', 'trial_balance', 'parts', p_parts)) $$;
SELECT t.eq((SELECT count(*) FROM storage.buckets WHERE id IN ('annual-return-papers', 'annual-return-evidence') AND NOT public)::text, '2', 'both buckets are private');

SELECT t.req('{}', 'anon', '/object/annual-return-papers/x', 'POST');
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT pg_temp.put('a.xlsx')$$, 'signed out', '42501');
SELECT t.req(t.as_session('cla'), 'anon', '/object/annual-return-papers/x', 'POST');
SELECT t.refused($$SELECT pg_temp.put('a.xlsx')$$, 'a client', '42501');
SELECT t.req(t.as_session('emp'), 'anon', '/object/annual-return-papers/x', 'POST');
SELECT t.refused($$INSERT INTO storage.objects (bucket_id, name) VALUES ('annual-return-papers', 'loose.xlsx')$$, 'a file under no client', '42501');
SELECT t.passes($$SELECT pg_temp.put('a.xlsx')$$, 'staff put a file in');
SELECT t.passes($$SELECT pg_temp.put('b.xlsx')$$, 'and another');
SELECT t.eq(t.n($$SELECT id FROM storage.objects WHERE bucket_id = 'annual-return-papers'$$), 0::bigint, 'nobody lists the bucket');
RESET ROLE;

SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT pg_temp.add('never.xlsx', 'a')$$, '%not in this client%', 'a file never uploaded');
SELECT t.passes($$SELECT pg_temp.add('a.xlsx', 'a')$$, 'kept');
SELECT pg_temp.refused($$SELECT pg_temp.add('b.xlsx', 'a')$$, '%already here as "a.xlsx"%', 'the same file twice');
SELECT t.passes($$SELECT public.annual_paper_add_parts((SELECT id FROM public.annual_papers), 0, '[{"title":"S1","kind":"text","text":"x"}]')$$, 'first part');
SELECT pg_temp.refused($$SELECT public.annual_paper_add_parts((SELECT id FROM public.annual_papers), 0, '[{"title":"S1"}]')$$, '%already saved%', 'a part twice');
SELECT t.passes($$SELECT public.annual_paper_add_parts((SELECT id FROM public.annual_papers), 1, '[{"title":"S2","kind":"text","text":"y"}]')$$, 'second part');
SELECT pg_temp.refused($$SELECT public.annual_paper_add_parts((SELECT id FROM public.annual_papers), 2, '[{"title":"S3"}]')$$, '%already saved%', 'more parts than the paper has');
SELECT t.eq((SELECT parts_saved::text || missed::text || paper_type FROM public.annual_papers), '2{"page 2 (scanned)"}trial_balance', 'what was missed is kept');
SELECT t.passes($$SELECT public.annual_paper_set_type((SELECT id FROM public.annual_papers), 'ledger')$$, 'a person says what it is');
SELECT t.req(t.as_session('cla'));
SELECT pg_temp.refused($$SELECT public.annual_paper_remove((SELECT id FROM public.annual_papers))$$, '%only signed-in staff%', 'a client');
SET LOCAL ROLE anon;
SELECT t.eq((SELECT count(*) FROM public.annual_papers)::text, '0', 'a client sees no papers');
RESET ROLE;
SELECT t.req(t.as_session('gm'));
SELECT t.passes($$SELECT public.annual_paper_remove((SELECT id FROM public.annual_papers))$$, 'the duty may remove another''s paper');
SELECT t.req(t.as_session('gm')); SELECT pg_temp.add('b.xlsx', 'b', 0);
SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT public.annual_paper_remove((SELECT id FROM public.annual_papers WHERE name = 'b.xlsx'))$$, '%added this paper%', 'not another''s without the duty');
SET LOCAL ROLE anon;
SELECT t.refused($$INSERT INTO public.annual_papers (client_id, financial_year, name, path, size, sha256, status) VALUES (t.id('cla'), '2025-26', 'x', 'x', 1, repeat('c', 64), 'read')$$, 'no write past the functions', '42501');
RESET ROLE;
SELECT t.eq((SELECT name FROM public.doc_link_resolve(public.doc_link_id('annual-return-papers', t.id('cla')::text || '/2025-26/a.xlsx'))), t.id('cla')::text || '/2025-26/a.xlsx', 'a short link finds it');
ROLLBACK;

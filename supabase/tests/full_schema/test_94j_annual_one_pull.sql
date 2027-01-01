-- The one 9/9C portal pull (20270103100000): last year's return where that year was not worked here, and the record of each run.
BEGIN;
DELETE FROM public.annual_return_periods WHERE client_id = t.id('cla');
SELECT t.eq(public.annual_filed_pull_refusal(t.id('cla'), '03/2025', 'GSTR9C_PDF'), NULL, 'no working of that year: its filed PDF is saved');
SELECT t.eq(public.annual_filed_pull_refusal(t.id('cla'), '03/2025', 'GSTR9_FILED'), NULL, 'and its figures');
INSERT INTO public.annual_return_periods (client_id, financial_year, status) VALUES (t.id('cla'), '2024-25', 'in_progress');
SELECT t.eq(public.annual_filed_pull_refusal(t.id('cla'), '03/2025', 'GSTR9_FILED') LIKE '%not reviewed and locked%', true, 'a year being worked waits for its lock');
SELECT t.eq(public.annual_filed_pull_refusal(t.id('cla'), '03/2025', 'GSTR9_STATUS'), NULL, 'the status never waits');

CREATE OR REPLACE FUNCTION pg_temp.save(p_client text, p_filled int, p_over boolean) RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_pull_run_save('00000000-0000-4000-8000-0000000000aa', t.id(p_client), '2025-26', '[{"key":"calc","cells":[]}]', '[]', p_filled, '0.21.17', p_over) $$;
SELECT t.req(t.as_session('emp'));
SELECT t.passes($$SELECT pg_temp.save('cla', 0, false)$$, 'a run is recorded as it starts');
SELECT t.passes($$SELECT pg_temp.save('cla', 7, false)$$, 'and as it goes');
SELECT t.eq((SELECT by_id::text || filled || COALESCE(finished_at::text, '-') FROM public.annual_pull_runs), t.id('emp')::text || '7-', 'by the person the database proved');
SELECT t.refused($$SELECT pg_temp.save('clb', 7, false)$$, 'never moved to another client', 'P0001');
SELECT t.req(t.as_session('gm'));
SELECT t.refused($$SELECT pg_temp.save('cla', 9, true)$$, 'nor written by another person', 'P0001');
SELECT t.req(t.as_session('emp'));
SELECT t.passes($$SELECT pg_temp.save('cla', 8, true)$$, 'its end');
SELECT t.refused($$SELECT pg_temp.save('cla', 9, true)$$, 'a run that is over stands', 'P0001');
SELECT t.req(t.as_session('cla'));
SELECT t.refused($$SELECT pg_temp.save('cla', 1, false)$$, 'not for a client login');
ROLLBACK;

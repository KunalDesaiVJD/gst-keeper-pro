-- The tables the GST Assistant prepared (20261230160000): staff read their clients', nobody writes with the public key.
BEGIN;
INSERT INTO public.annual_return_ai_tables (client_id, financial_year, digest, answer)
VALUES (t.id('cla'), '2025-26', 'd1', '{"summary":"x"}'), (t.id('clb'), '2025-26', 'd2', '{"summary":"y"}');
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.eq(t.n('SELECT digest FROM public.annual_return_ai_tables'), 2::bigint, 'staff read the prepared tables');
SELECT t.refused(format($$INSERT INTO public.annual_return_ai_tables (client_id, financial_year, digest, answer) VALUES (%L, '2024-25', 'd', '{}')$$, t.id('cla')), 'staff cannot write one', '42501');
SELECT t.refused($$UPDATE public.annual_return_ai_tables SET answer = '{}'$$, 'staff cannot change one', '42501');
SELECT t.refused($$DELETE FROM public.annual_return_ai_tables$$, 'staff cannot remove one', '42501');
RESET ROLE;
SELECT t.req('{}'::jsonb);
SET LOCAL ROLE anon;
SELECT t.eq(t.n('SELECT digest FROM public.annual_return_ai_tables'), 0::bigint, 'a signed-out caller reads none');
RESET ROLE;
ROLLBACK;

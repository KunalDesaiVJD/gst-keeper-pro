-- A client login sees and writes only its own rows.
BEGIN;
SELECT t.req(t.as_session('cla'));
SET LOCAL ROLE anon;
SELECT t.eq(public.gst_session_kind(), 'client', 'client session');
SELECT t.eq(public.gst_session_client_id(), t.id('cla'), 'client id proven');
SELECT t.eq(public.gst_is_staff(), false, 'a client is not staff');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 1::bigint, 'one clients row');
SELECT t.eq((SELECT id FROM public.clients), t.id('cla'), 'its own clients row');
SELECT t.eq(t.n('SELECT id FROM public.twob_import_docs'), 1::bigint, 'one Import 2B row');
SELECT t.eq(t.n(format('SELECT id FROM public.twob_import_docs WHERE client_id = %L', t.id('clb'))), 0::bigint, 'not the other client''s Import 2B');
SELECT t.eq(t.n('SELECT user_id FROM public.profiles'), 0::bigint, 'no staff profiles');
SELECT t.eq(t.n('SELECT id FROM public.email_outbox'), 0::bigint, 'no outbox');
SELECT t.eq(t.n('SELECT id FROM public.portal_jobs'), 0::bigint, 'no portal jobs');
-- writes its own Import 2B, never another client's
SELECT t.passes(format($$INSERT INTO public.twob_import_docs (client_id, period_month, supplier_name) VALUES (%L, '05/2026', 'Own supplier')$$, t.id('cla')), 'own Import 2B insert');
SELECT t.refused(format($$INSERT INTO public.twob_import_docs (client_id, period_month, supplier_name) VALUES (%L, '05/2026', 'Other supplier')$$, t.id('clb')), 'other client''s Import 2B insert', '42501');
UPDATE public.twob_import_docs SET supplier_name = 'Changed' WHERE client_id = t.id('clb');
UPDATE public.clients SET name = 'Renamed by client' WHERE id = t.id('cla');
RESET ROLE;
SELECT t.eq((SELECT name FROM public.clients WHERE id = t.id('cla')), 'Client A Test', 'a client cannot change its clients row');
SELECT t.eq((SELECT supplier_name FROM public.twob_import_docs WHERE client_id = t.id('clb')), 'Supplier B', 'other client''s row unchanged');
-- the other client sees only its own
SELECT t.req(t.as_session('clb'));
SET LOCAL ROLE anon;
SELECT t.eq((SELECT array_agg(id) FROM public.clients), ARRAY[t.id('clb')], 'client B sees only B');
ROLLBACK;

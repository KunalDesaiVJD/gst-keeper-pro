-- Live updates (20261222130000): what is written, what the bell carries, who may hear it.
BEGIN;
-- emp is limited to client A.
INSERT INTO public.staff_client_scope (user_id, restricted) VALUES (t.id('emp'), true)
  ON CONFLICT (user_id) DO UPDATE SET restricted = true;
INSERT INTO public.staff_client_allotments (user_id, client_id) VALUES (t.id('emp'), t.id('cla')) ON CONFLICT DO NOTHING;
DELETE FROM public.live_changes; DELETE FROM realtime.messages;
SELECT set_config('gst.live_rung', '', true);
CREATE TEMP TABLE cur AS SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS c;
GRANT SELECT ON cur TO anon;

-- A signed-in Firm Admin changes both clients' rows.
SELECT t.req(t.as_session('fa') || '{"x-gst-request":"/2b-and-rcm 1a2b3c4d-9f"}');
UPDATE public.twob_import_docs SET supplier_name = 'Changed A' WHERE client_id = t.id('cla');
UPDATE public.twob_import_docs SET supplier_name = 'Changed B' WHERE client_id = t.id('clb');
SELECT t.eq(count(*), 2::bigint, 'one row a client') FROM public.live_changes WHERE table_name = 'twob_import_docs';
SELECT t.eq(max(tab), '1a2b3c4d', 'the tab') FROM public.live_changes;
SELECT t.eq(count(*), 1::bigint, 'one bell for the area') FROM realtime.messages WHERE payload = '{"area":"twob"}';
SELECT t.ok(bool_and((SELECT array_agg(k) FROM jsonb_object_keys(payload) k) = ARRAY['area'] AND topic = 'gst-live' AND NOT private),
            'the bell carries the area and nothing else') FROM realtime.messages;
-- The same row again, and a stamp alone: nothing new.
UPDATE public.twob_import_docs SET supplier_name = 'Changed A' WHERE client_id = t.id('cla');
SELECT t.eq(count(*), 2::bigint, 'an unchanged row is not news') FROM public.live_changes WHERE table_name = 'twob_import_docs';

SET LOCAL ROLE anon;
SELECT t.refused('SELECT * FROM public.live_changes', 'the list is private', '42501');
CREATE FUNCTION pg_temp.heard(p text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM t.req(t.as_session(p)); RETURN public.live_changes_since((SELECT c FROM cur)); END $$;
SELECT t.eq(jsonb_array_length(pg_temp.heard('fa') -> 'changes'), 2, 'the Firm Admin hears both');
SELECT t.eq(pg_temp.heard('fa') #>> '{changes,0,by}', 'Fa Test', 'by whom');
SELECT t.eq(jsonb_array_length(pg_temp.heard('emp') -> 'changes'), 1, 'a limited employee hears client A only');
SELECT t.eq(pg_temp.heard('emp') #>> '{changes,0,client}', t.id('cla')::text, 'client A');
SELECT t.eq(jsonb_array_length(pg_temp.heard('clb') -> 'changes'), 1, 'a client login hears its own only');
SELECT t.eq(pg_temp.heard('clb') #>> '{changes,0,client}', t.id('clb')::text, 'client B');
SELECT t.req('{}');
SELECT t.refused('SELECT public.live_changes_since(NULL)', 'nobody signed in', '42501');
SELECT t.req(t.as_session('ended'));
SELECT t.refused('SELECT public.live_changes_since(NULL)', 'an ended session', '42501');
SELECT t.req(t.as_session('fa'));
SELECT t.eq(public.live_changes_since('x') ->> 'reset', 'true', 'a bad cursor');
SELECT t.eq(public.live_changes_since('99999999999') ->> 'reset', 'true', 'a cursor of another database');
SELECT t.eq(jsonb_array_length(public.live_changes_since(NULL) -> 'changes'), 0, 'the first ask gives a cursor only');

-- A change with no client: a limited employee is not told who.
RESET ROLE;
INSERT INTO public.gst_client_groups (name) VALUES ('Live test');
SET LOCAL ROLE anon;
SELECT t.ok((SELECT bool_and(x ->> 'by' IS NULL) FROM jsonb_array_elements(pg_temp.heard('emp') -> 'changes') x WHERE x ->> 'table' = 'gst_client_groups'), 'limited: no name');
SELECT t.ok((SELECT bool_and(x ->> 'by' = 'Fa Test') FROM jsonb_array_elements(pg_temp.heard('fa') -> 'changes') x WHERE x ->> 'table' = 'gst_client_groups'), 'unlimited: the name');
RESET ROLE;

-- A bell that cannot ring never stops a save.
SELECT set_config('gst.live_rung', '', true);
ALTER TABLE realtime.messages ADD CONSTRAINT broken CHECK (false) NOT VALID;
SELECT t.passes($$UPDATE public.clients SET name = 'Client A Two' WHERE id = t.id('cla')$$, 'the save stands without the bell');
SELECT t.eq((SELECT name FROM public.clients WHERE id = t.id('cla')), 'Client A Two', 'saved');
ALTER TABLE realtime.messages DROP CONSTRAINT broken;

-- Switched off: nothing is written, and the app is told.
INSERT INTO public.gst_policy_values (policy, scope, value, reason) VALUES ('live_updates', 'firm', '"off"', 'test');
DELETE FROM public.live_changes;
UPDATE public.clients SET name = 'Client A Three' WHERE id = t.id('cla');
SELECT t.eq(count(*), 0::bigint, 'off: nothing written') FROM public.live_changes;
SET LOCAL ROLE anon;
SELECT t.eq(pg_temp.heard('fa') ->> 'enabled', 'false', 'off: told');
ROLLBACK;

-- Every listed table carries the trigger.
SELECT t.eq(count(DISTINCT tgrelid), 184::bigint, 'tables with live updates') FROM pg_trigger WHERE tgname = 'zz_live_insert';

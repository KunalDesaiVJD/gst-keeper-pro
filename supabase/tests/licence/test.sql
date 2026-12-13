\set ON_ERROR_STOP 1
CREATE FUNCTION pg_temp.lic(id text, project text, issued text, expires text, status text DEFAULT 'active') RETURNS text
LANGUAGE sql AS $$ SELECT jsonb_build_object('v', 1, 'licence_id', id, 'firm', 'ABC & Co.', 'project', project,
  'issued_at', issued, 'expires_on', expires, 'grace_days', 15, 'max_clients', 3, 'max_staff', 2,
  'status', status, 'modules', jsonb_build_array('module_clients'))::text $$;
CREATE FUNCTION pg_temp.refused(sql text, pattern text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE sql; EXCEPTION WHEN others THEN
    IF SQLERRM !~ pattern THEN RAISE EXCEPTION 'expected /%/ from %, got: %', pattern, sql, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'expected refusal /%/ from %', pattern, sql;
END $$;
CREATE FUNCTION pg_temp.eq(a text, b text, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF a IS DISTINCT FROM b THEN RAISE EXCEPTION '%: got %, expected %', what, a, b; END IF; END $$;

-- No licence: the seller's own database, no limits and no triggers.
SELECT pg_temp.eq(public.licence_state()->>'state', 'unlicensed', 'no licence');
SELECT pg_temp.eq((SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'zz_licence%')::text, '0', 'no triggers without a licence');
INSERT INTO public.clients (name) VALUES ('x'); DELETE FROM public.clients WHERE name = 'x';

-- Refusals at install.
SELECT pg_temp.refused($q$SELECT public.tenant_licence_install(pg_temp.lic('L1', 'zzzzzzzzzzzzzzzzzzzz', '2026-12-01T00:00:00Z', '2099-12-31'), 's', 'k')$q$, 'not this one');
SELECT pg_temp.refused($q$SELECT public.tenant_licence_install('not json', 's', 'k')$q$, 'not JSON');
SELECT pg_temp.refused($q$SELECT public.tenant_licence_install('{"v":1}', 's', 'k')$q$, 'missing');
SELECT pg_temp.refused($q$SELECT public.tenant_licence_install(pg_temp.lic('L1', 'abcdefghijklmnopqrst', '2026-12-01T00:00:00Z', '2099-12-31'), '', 'k')$q$, 'signature');

-- Active, with limits.
SELECT pg_temp.eq(public.tenant_licence_install(pg_temp.lic('L1', 'abcdefghijklmnopqrst', '2026-12-01T00:00:00Z', '2099-12-31'), 's', 'k')->>'state', 'active', 'install');
SELECT pg_temp.eq((SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_licence_write_guard' AND tgrelid = 'public.auth_sessions'::regclass)::text, '0', 'sign-in tables exempt');
INSERT INTO public.clients (name) VALUES ('c');
SELECT pg_temp.refused($q$INSERT INTO public.clients (name) VALUES ('d')$q$, 'allows 3 clients');
SELECT pg_temp.refused($q$INSERT INTO public.user_roles VALUES (gen_random_uuid(), 'employee')$q$, 'allows 2 staff');
INSERT INTO public.user_roles VALUES (gen_random_uuid(), 'client');
UPDATE public.user_roles SET role = 'gst_manager' WHERE role = 'employee';
SELECT pg_temp.refused($q$SELECT public.tenant_licence_install(pg_temp.lic('L0', 'abcdefghijklmnopqrst', '2026-11-01T00:00:00Z', '2099-12-31'), 's', 'k')$q$, 'newer licence');

-- Grace: still writable.
SELECT pg_temp.eq(public.tenant_licence_install(pg_temp.lic('L2', 'abcdefghijklmnopqrst', '2026-12-02T00:00:00Z', ((now() AT TIME ZONE 'Asia/Kolkata')::date - 3)::text), 's', 'k')->>'state', 'grace', 'grace');
UPDATE public.filing_status SET x = 1;

-- Read-only after grace: writes refused, reads and exempt writes go on.
SELECT pg_temp.eq(public.tenant_licence_install(pg_temp.lic('L3', 'abcdefghijklmnopqrst', '2026-12-03T00:00:00Z', ((now() AT TIME ZONE 'Asia/Kolkata')::date - 16)::text), 's', 'k')->>'state', 'read_only', 'read only');
SELECT pg_temp.refused($q$UPDATE public.filing_status SET x = 2$q$, 'read-only: the licence ended');
SELECT pg_temp.refused($q$INSERT INTO public.profiles VALUES (gen_random_uuid(), 'n', 'p')$q$, 'read-only');
SELECT count(*) FROM public.filing_status;
INSERT INTO public.auth_sessions (x) VALUES (1);
INSERT INTO public.doc_links (x) VALUES (1);
UPDATE public.user_roles SET is_first_login = false;
CREATE TABLE public.made_later (id int);
SELECT pg_temp.refused($q$INSERT INTO public.made_later VALUES (1)$q$, 'read-only');
SELECT pg_temp.eq(public.licence_writable()::text, 'false', 'writable flag');

-- Suspended, then renewed.
SELECT pg_temp.eq(public.tenant_licence_install(pg_temp.lic('L4', 'abcdefghijklmnopqrst', '2026-12-04T00:00:00Z', '2099-12-31', 'suspended'), 's', 'k')->>'state', 'suspended', 'suspended');
SELECT pg_temp.refused($q$UPDATE public.filing_status SET x = 3$q$, 'suspended');
SELECT pg_temp.eq(public.tenant_licence_install(pg_temp.lic('L5', 'abcdefghijklmnopqrst', '2026-12-05T00:00:00Z', '2099-12-31'), 's', 'k')->>'state', 'active', 'renewed');
UPDATE public.filing_status SET x = 4;
SELECT pg_temp.eq((SELECT count(*) FROM public.tenant_licence_log)::text, '5', 'every install logged');

-- The public key never installs or reads the licence.
SELECT pg_temp.eq(has_function_privilege('anon', 'public.tenant_licence_install(text,text,text)', 'EXECUTE')::text, 'false', 'anon install');
SELECT pg_temp.eq(has_table_privilege('anon', 'public.tenant_licence', 'SELECT')::text, 'false', 'anon read');
SELECT pg_temp.eq(has_function_privilege('anon', 'public.licence_state()', 'EXECUTE')::text, 'true', 'anon state');

-- Seller's release settings.
INSERT INTO public.subscriptions (firm_name) VALUES ('ABC');
SELECT public.seller_subscription_release(gen_random_uuid(), (SELECT id FROM public.subscriptions LIMIT 1), 'abc', 2, ARRAY['module_clients']);
SELECT pg_temp.eq((SELECT slug || release_ring FROM public.subscriptions), 'abc2', 'release settings');
SELECT pg_temp.refused($q$UPDATE public.subscriptions SET modules = ARRAY['module_x']$q$, 'modules_known|read-only');

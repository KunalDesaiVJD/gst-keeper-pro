-- Signed out: the public key with no session and no device is nobody.
BEGIN;
SELECT t.req(jsonb_build_object('x-gst-actor', t.id('fa')));   -- a claimed actor counts for nothing
SET LOCAL ROLE anon;

SELECT t.eq(public.gst_session_user_id(), NULL::uuid, 'no session user');
SELECT t.eq(public.gst_internal_call(), false, 'the public key is not internal');
SELECT t.eq(public.gst_actor(t.id('fa')), NULL::uuid, 'a passed actor id is not believed');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 0::bigint, 'clients unreadable');
SELECT t.eq(t.n('SELECT user_id FROM public.profiles'), 0::bigint, 'profiles unreadable');
SELECT t.eq(t.n('SELECT id FROM public.email_outbox'), 0::bigint, 'email_outbox unreadable');
SELECT t.eq(t.n('SELECT id FROM public.twob_import_docs'), 0::bigint, 'Import 2B unreadable');
SELECT t.refused('SELECT id FROM public.auth_sessions', 'sessions not granted');
SELECT t.refused('SELECT id FROM public.extension_devices', 'devices not granted');

SELECT t.refused($$INSERT INTO public.profiles (user_id, first_name) VALUES (gen_random_uuid(), 'Intruder')$$, 'insert profiles', '42501');
SELECT t.refused($$INSERT INTO public.user_roles (user_id, role) VALUES (gen_random_uuid(), 'firm_admin')$$, 'insert user_roles', '42501');
SELECT t.refused($$INSERT INTO public.email_outbox (to_email, kind, template_key, subject, body) VALUES ('x@example.test', 'reminder', 'reminder_1', 's', 'b')$$, 'insert email_outbox', '42501');
SELECT t.refused(format($$INSERT INTO public.portal_jobs (client_id, job_type) VALUES (%L, 'notices_sync')$$, t.id('cla')), 'insert portal_jobs', '42501');
UPDATE public.clients SET name = 'Hacked' WHERE id = t.id('cla');

SELECT t.refused(format($$SELECT public.staff_set_password(%L, %L, 'NewPass-123!', NULL)$$, t.id('fa'), t.id('emp')), 'staff_set_password with a forged actor', '42501');
SELECT t.refused(format($$SELECT public.staff_add_level(%L, %L, 'gst_manager', NULL)$$, t.id('fa'), t.id('emp')), 'staff_add_level with a forged actor', '42501');
SELECT t.refused(format($$SELECT public.reco_override_opening(%L, 'suspended', %L, '04/2026', '{"igst": 5}'::jsonb, 'forged override')$$, t.id('fa'), t.id('cla')), 'reco_override_opening with a forged actor', '42501');
SELECT t.refused($$SELECT public.gst_cron_secret()$$, 'cron secret not callable', '42501');
SELECT t.refused($$SELECT public.gst_cron_check('x')$$, 'cron check not callable by the public key', '42501');
RESET ROLE;
SELECT t.eq((SELECT name FROM public.clients WHERE id = t.id('cla')), 'Client A Test', 'client untouched');
SELECT t.eq((SELECT count(*) FROM public.user_roles WHERE user_id = t.id('emp')), 1::bigint, 'no level added');

-- The gate (PostgREST db_pre_request)
CREATE TEMP TABLE gate_case (path text, method text, pass boolean) ON COMMIT DROP;
INSERT INTO gate_case VALUES
  ('/rest/v1/rpc/staff_set_password', 'POST', false),
  ('/rest/v1/clients', 'GET', false),
  ('/rest/v1/profiles', 'GET', false),
  ('/rest/v1/firm_profile', 'POST', false),
  ('/rest/v1/rpc/gst_my_duties', 'POST', false),
  ('/rest/v1/rpc/auth_session_status', 'POST', true),
  ('/rest/v1/rpc/client_password_reset_request', 'POST', true),
  ('/rest/v1/rpc/engagement_letter_view', 'POST', true),
  ('/rest/v1/rpc/builder_bu_confirm_lookup', 'POST', true),
  ('/rest/v1/rpc/staff_password_reset_request', 'POST', true),
  ('/rpc/auth_session_status', 'POST', true),
  ('/rest/v1/rpc/licence_state', 'POST', true),
  ('/rest/v1/firm_profile', 'GET', true),
  ('/firm_profile', 'GET', true),
  ('/rest/v1/clients', 'OPTIONS', true);
GRANT SELECT ON gate_case TO anon;

CREATE OR REPLACE FUNCTION pg_temp.gate_check() RETURNS void LANGUAGE plpgsql AS $$
DECLARE c record; v_state text;
BEGIN
  FOR c IN SELECT * FROM gate_case LOOP
    PERFORM t.req('{}', 'anon', c.path, c.method);
    v_state := NULL;
    BEGIN
      PERFORM public.gst_pre_request();
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    END;
    IF c.pass AND v_state IS NOT NULL THEN
      RAISE EXCEPTION 'ASSERT FAILED: gate refused % % (%)', c.method, c.path, v_state;
    ELSIF NOT c.pass AND v_state IS DISTINCT FROM 'PT401' THEN
      RAISE EXCEPTION 'ASSERT FAILED: gate let % % through (state %)', c.method, c.path, v_state;
    END IF;
  END LOOP;
END $$;
SET LOCAL ROLE anon;
SELECT pg_temp.gate_check();

-- A signed-in staff member and the service role pass anywhere
SELECT t.req(t.as_session('emp'), 'anon', '/rest/v1/clients', 'GET');
SELECT t.passes('SELECT public.gst_pre_request()', 'staff session passes the gate');
SELECT t.req(t.as_session('cla'), 'anon', '/rest/v1/twob_import_docs', 'GET');
SELECT t.passes('SELECT public.gst_pre_request()', 'client session passes the gate');
SELECT t.req(t.as_session('cla'), 'anon', '/rest/v1/rpc/twob_import2b_save_book', 'POST');
SELECT t.passes('SELECT public.gst_pre_request()', 'client session may call an Import 2B function');
SELECT t.req(t.as_session('cla'), 'anon', '/rest/v1/rpc/gst_holiday_set', 'POST');
SELECT t.refused('SELECT public.gst_pre_request()', 'client session refused a staff function', 'PT403');
SELECT t.req(t.as_session('cla'), 'anon', '/rest/v1/rpc/staff_set_password', 'POST');
SELECT t.refused('SELECT public.gst_pre_request()', 'client session refused staff_set_password', 'PT403');
SELECT t.req(t.as_session('emp'), 'anon', '/rest/v1/rpc/gst_holiday_set', 'POST');
SELECT t.passes('SELECT public.gst_pre_request()', 'staff session reaches the same function (its own check decides)');
SELECT t.req(t.as_device('dev'), 'anon', '/rest/v1/rpc/extension_portal_password', 'POST');
SELECT t.passes('SELECT public.gst_pre_request()', 'paired device passes the gate');
SELECT t.req('{}', 'service_role', '/rest/v1/clients', 'GET');
SELECT t.passes('SELECT public.gst_pre_request()', 'service role passes the gate');
SELECT t.req(t.as_session('ended'), 'anon', '/rest/v1/clients', 'GET');
SELECT t.refused('SELECT public.gst_pre_request()', 'an ended session is refused', 'PT401');
SELECT t.req(t.as_device('devx'), 'anon', '/rest/v1/clients', 'GET');
SELECT t.refused('SELECT public.gst_pre_request()', 'a revoked device is refused', 'PT401');

-- The emergency switch lets everything through
RESET ROLE;
UPDATE public.gst_gate_settings SET enforce = false;
SET LOCAL ROLE anon;
SELECT t.req('{}', 'anon', '/rest/v1/rpc/staff_set_password', 'POST');
SELECT t.passes('SELECT public.gst_pre_request()', 'enforce = false lets through');
RESET ROLE;
SELECT t.eq((SELECT setconfig::text FROM pg_db_role_setting WHERE setrole = 'authenticator'::regrole),
            '{pgrst.db_pre_request=public.gst_pre_request}', 'gate configured on authenticator');
ROLLBACK;

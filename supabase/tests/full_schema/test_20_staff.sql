-- A staff session: reads work; duties decide what each level may do.
BEGIN;
INSERT INTO public.email_outbox (to_email, kind, template_key, subject, body)
VALUES ('someone@example.test', 'reminder', 'reminder_1', 's', 'b')
ON CONFLICT DO NOTHING;
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.eq(public.gst_session_user_id(), t.id('emp'), 'employee session proven');
SELECT t.eq(public.gst_session_staff_level(), 'employee', 'employee level');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 2::bigint, 'employee reads both clients');
SELECT t.eq(t.n('SELECT user_id FROM public.profiles'), 4::bigint, 'employee reads profiles');
SELECT t.eq(t.n('SELECT id FROM public.twob_import_docs'), 2::bigint, 'employee reads Import 2B');
SELECT t.ok(t.n('SELECT key FROM public.gst_duties') >= 110, 'duties catalogue readable (109 + the Helper CAPTCHA key duty of 20261218100000, + later duties)');
SELECT t.eq(t.n('SELECT id FROM public.email_outbox'), 1::bigint, 'staff read the outbox');
-- A forged actor id is replaced by the session's own person
SELECT t.refused(format($$SELECT public.staff_set_password(%L, %L, 'NewPass-123!', NULL)$$, t.id('fa'), t.id('gm')), 'employee cannot reset a manager password naming the Firm Admin', '42501');
SELECT t.refused(format($$SELECT public.staff_add_level(%L, %L, 'gst_manager', NULL)$$, t.id('fa'), t.id('emp')), 'employee cannot add a level', '42501');
SELECT t.refused(format($$SELECT public.reco_override_opening(%L, 'suspended', %L, '04/2026', '{"igst": 5}'::jsonb, 'override please')$$, t.id('fa'), t.id('cla')), 'employee cannot override an opening', '42501');
SELECT t.refused($$SELECT public.gst_duty_set_level('employee', 'delete_clients', true, 'give it to all')$$, 'employee cannot change duties', '42501');
SELECT t.refused($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '50'::jsonb, 'wider tolerance')$$, 'employee cannot set a policy', '42501');
SELECT t.refused(format($$DELETE FROM public.clients WHERE id = %L$$, t.id('clb')), 'employee cannot delete a client', '42501');
-- The employee's duties: the employee level's plus the role's keys
SELECT t.eq((SELECT count(*) FROM public.gst_my_duties()),
            (SELECT count(*) FROM (SELECT duty FROM public.gst_level_duties WHERE level = 'employee'
                                   UNION SELECT permission_key FROM public.staff_position_permissions WHERE position_id = t.id('pos_clerk')) x),
            'employee duties = level + role');
SELECT t.ok(public.gst_can('view_change_history'), 'role key held');
SELECT t.ok(NOT public.gst_can('manage_roles'), 'manage_roles not held');
SELECT t.ok(NOT public.gst_can('approve_reco'), 'approve_reco not held');

-- Each level holds exactly its ticks
CREATE OR REPLACE FUNCTION pg_temp.level_matches(p_level text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(d.key || CASE WHEN public.gst_can(d.key) THEN '+' ELSE '-' END, ', ') INTO v_bad
    FROM public.gst_duties d
   WHERE public.gst_can(d.key) IS DISTINCT FROM EXISTS (SELECT 1 FROM public.gst_level_duties l
                                                         WHERE l.level::text = p_level AND l.duty = d.key);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'ASSERT FAILED: % holds differ from gst_level_duties: %', p_level, v_bad; END IF;
END $$;
SELECT t.req(t.as_session('emp2'));
SELECT pg_temp.level_matches('employee');
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.level_matches('gst_manager');
SELECT t.req(t.as_session('fa'));
SELECT pg_temp.level_matches('firm_admin');
SELECT t.eq((SELECT count(*) FROM public.gst_my_duties()), (SELECT count(*) FROM public.gst_duties), 'Firm Admin holds every duty');
SELECT t.eq((SELECT count(*) FROM public.gst_level_duties WHERE level = 'firm_admin'), (SELECT count(*) FROM public.gst_duties), 'firm_admin column full');
SELECT t.eq((SELECT count(*) FROM public.gst_level_duties WHERE level = 'employee'), 12::bigint, 'employee column 12 (use_phone_app 20261219230500, set_annual_interest_date 20261220100000)');
SELECT t.ok(public.gst_can('delete_clients', t.id('cla')), 'Firm Admin may delete clients');
-- a client session and nobody hold no duty
SELECT t.req(t.as_session('cla'));
SELECT t.eq((SELECT count(*) FROM public.gst_my_duties()), 0::bigint, 'a client holds no duty');
SELECT t.ok(NOT public.gst_can('module_clients'), 'client gst_can false');
SELECT t.req('{}');
SELECT t.ok(NOT public.gst_can('module_clients'), 'signed out gst_can false');
SELECT t.refused($$SELECT public.gst_require('module_clients')$$, 'gst_require refuses', '42501');
-- internal callers hold everything
RESET ROLE;
SELECT t.req('{}', 'service_role');
SELECT t.ok(public.gst_internal_call(), 'service role is internal');
SELECT t.ok(public.gst_can('manage_roles'), 'service role holds every duty');
SELECT set_config('request.headers', '', true), set_config('request.jwt.claims', '', true);
SELECT t.ok(public.gst_internal_call(), 'no request at all (pg_cron, SQL editor) is internal');
ROLLBACK;

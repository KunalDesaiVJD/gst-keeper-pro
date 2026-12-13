-- Policies: day-one values equal today's; only manage_policies changes them;
-- locked ones never; a client's value beats its group's, which beats the firm's.
BEGIN;
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.eq(public.gst_policy('gstr3b_push_tolerance'), '10'::jsonb, 'push tolerance 10');
SELECT t.eq(public.gst_policy('notice_link_confidence'), '90'::jsonb, 'link confidence 90');
SELECT t.eq(public.gst_policy('idle_lock_minutes'), '15'::jsonb, 'idle lock 15');
SELECT t.eq(public.gst_policy('trusted_device_days'), '30'::jsonb, 'trusted device days 30');
SELECT t.eq(public.gst_policy_mode('twob_reco_editing', t.id('cla')), 'strict', '2B editing strict');
SELECT t.eq(public.gst_policy('client_approval'), '"on"'::jsonb, 'client approval on');
RESET ROLE;
SELECT t.eq(public.reco_tol(10), 0::numeric, 'reco_tol: Rs 10 ties');
SELECT t.eq(public.reco_tol(11), 11::numeric, 'reco_tol: Rs 11 does not');
SELECT t.eq(public.notice_case_link_min_confidence()::numeric, 90::numeric, 'link gate 90');
SET LOCAL ROLE anon;

-- without manage_policies: refused (employee, GST Manager)
SELECT t.refused($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '20'::jsonb, 'wider tolerance')$$, 'employee refused', '42501');
SELECT t.req(t.as_session('gm'));
SELECT t.ok(NOT public.gst_can('manage_policies'), 'GM does not hold manage_policies');
SELECT t.refused($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '20'::jsonb, 'wider tolerance')$$, 'GST Manager refused', '42501');
SELECT t.req('{}');
SELECT t.refused($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '20'::jsonb, 'wider tolerance')$$, 'signed out refused');

-- the Firm Admin
SELECT t.req(t.as_session('fa'));
SELECT t.refused($$SELECT public.gst_policy_set('locked_one_reclaim', 'firm', NULL, '"strict"'::jsonb, 'try a locked one')$$, 'locked policy refused');
SELECT t.refused($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '500'::jsonb, 'out of range')$$, 'value outside allowed refused');
SELECT t.passes($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '20'::jsonb, 'wider tolerance')$$, 'FA sets tolerance');
SELECT t.eq(public.gst_policy('gstr3b_push_tolerance'), '20'::jsonb, 'tolerance now 20');
SELECT t.passes($$SELECT public.gst_policy_set('idle_lock_minutes', 'firm', NULL, '30'::jsonb, 'longer idle lock')$$, 'FA sets idle minutes');
RESET ROLE;
SELECT t.eq(public.reco_tol(20), 0::numeric, 'reco_tol follows the policy');
SELECT t.eq((SELECT idle_lock_minutes FROM public.auth_security_settings LIMIT 1), 30, 'idle minutes kept in step');
SET LOCAL ROLE anon;

-- client > group > firm
SELECT t.passes($$SELECT public.gst_policy_set('gstr9_portal_override', 'firm', NULL, '"strict"'::jsonb, 'firm strict')$$, 'firm value');
CREATE TEMP TABLE g (id uuid) ON COMMIT DROP;
GRANT ALL ON g TO anon;
INSERT INTO g SELECT public.gst_client_group_save(NULL, 'Test group', ARRAY[t.id('cla'), t.id('clb')], 'group for the test');
SELECT t.passes(format($$SELECT public.gst_policy_set('gstr9_portal_override', 'group', %L, '"approval"'::jsonb, 'group approval')$$, (SELECT id FROM g)), 'group value');
SELECT t.passes(format($$SELECT public.gst_policy_set('gstr9_portal_override', 'client', %L, '"strict"'::jsonb, 'client strict')$$, t.id('cla')), 'client value');
SELECT t.eq(public.gst_policy_mode('gstr9_portal_override', t.id('cla')), 'strict', 'client value wins');
SELECT t.eq(public.gst_policy_mode('gstr9_portal_override', t.id('clb')), 'approval', 'group value over firm');
SELECT t.eq(public.gst_policy_mode('gstr9_portal_override', NULL), 'strict', 'firm value');
SELECT t.refused(format($$SELECT public.gst_policy_set('gstr3b_push_tolerance', 'client', %L, '5'::jsonb, 'not per client')$$, t.id('cla')), 'a firm-only policy has no client value');
SELECT t.ok((SELECT count(*) FROM public.gst_policy_log) >= 5, 'every change logged');
ROLLBACK;

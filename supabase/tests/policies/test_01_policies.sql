CREATE OR REPLACE FUNCTION pg_temp.as_session(p text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.headers', CASE WHEN p IS NULL THEN '' ELSE json_build_object('x-gst-session', p)::text END, false);
$$;
CREATE OR REPLACE FUNCTION pg_temp.ok(c boolean, msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', msg; END IF; END $$;

-- Defaults are today's rules.
SELECT pg_temp.ok(public.notice_case_link_min_confidence() = 90, 'link bar 90');
SELECT pg_temp.ok(public.reco_tol(10) = 0 AND public.reco_tol(10.5) = 10.5, 'tolerance 10');
SELECT pg_temp.ok(public.gst_hsn_required('00000000-0000-0000-0000-00000000c001', '2025-26'), 'hsn always');
SELECT pg_temp.ok(public.annual_return_hsn_problem('00000000-0000-0000-0000-00000000c001', '2025-26') = 'Table 17 is empty', 'hsn check runs');
SELECT pg_temp.ok(public.gst_policy_mode('twob_reco_editing', '00000000-0000-0000-0000-00000000c001') = 'liberal', 'liberal carried over');
SELECT pg_temp.ok(public.gst_policy_mode('twob_reco_editing', NULL) = 'strict', 'firm strict');
SELECT pg_temp.ok((SELECT count(*) FROM public.gst_policy_defs) = 27, '27 defs');
SELECT pg_temp.ok((SELECT count(*) FROM public.gst_policy_defs WHERE enforced AND NOT locked) = 11, '11 wired: ' ||
  (SELECT string_agg(key, ',') FROM public.gst_policy_defs WHERE enforced AND NOT locked));
SELECT pg_temp.ok(public.auth_trusted_device_add('staff', '00000000-0000-0000-0000-0000000000a1', 'A', repeat('a', 64), NULL, NULL)
                  > now() + interval '29 days', 'trust 30 days');

-- Staff read; the public key writes nothing directly.
SELECT pg_temp.as_session('tok-e1');
SET ROLE anon;
SELECT pg_temp.ok((SELECT count(*) FROM public.gst_policy_defs) = 27, 'staff reads defs');
DO $$ BEGIN
  INSERT INTO public.gst_policy_values (policy, scope, value, reason) VALUES ('idle_lock_minutes', 'firm', '20', 'xxxxx');
  RAISE EXCEPTION 'FAILED: direct write';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
-- An employee without manage_policies cannot set.
DO $$ BEGIN
  PERFORM public.gst_policy_set('idle_lock_minutes', 'firm', NULL, '20', 'shorter please');
  RAISE EXCEPTION 'FAILED: employee set a policy';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;
SELECT pg_temp.as_session(NULL);
SET ROLE anon;
SELECT pg_temp.ok((SELECT count(*) FROM public.gst_policy_defs) = 0, 'signed-out reads nothing');
RESET ROLE;

-- The Firm Admin (stand-in gst_can) sets values, with a reason.
SELECT pg_temp.as_session('tok-admin');
SET ROLE anon;
DO $$ BEGIN
  PERFORM public.gst_policy_set('idle_lock_minutes', 'firm', NULL, '20', 'no');
  RAISE EXCEPTION 'FAILED: no reason accepted';
EXCEPTION WHEN invalid_parameter_value THEN NULL; END $$;
DO $$ BEGIN
  PERFORM public.gst_policy_set('idle_lock_minutes', 'firm', NULL, '90', 'longer please');
  RAISE EXCEPTION 'FAILED: out of range accepted';
EXCEPTION WHEN invalid_parameter_value THEN NULL; END $$;
DO $$ BEGIN
  PERFORM public.gst_policy_set('locked_change_log', 'firm', NULL, '"strict"', 'trying a lock');
  RAISE EXCEPTION 'FAILED: locked changed';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN
  PERFORM public.gst_policy_set('idle_lock_minutes', 'client', '00000000-0000-0000-0000-00000000c001', '20', 'per client please');
  RAISE EXCEPTION 'FAILED: firm-only set per client';
EXCEPTION WHEN invalid_parameter_value THEN NULL; END $$;
SELECT public.gst_policy_set('idle_lock_minutes', 'firm', NULL, '20', 'shorter lock for the office');
SELECT public.gst_policy_set('client_authenticator', 'firm', NULL, '"on"', 'clients need codes now');
SELECT public.gst_policy_set('ai_reading_scope', 'firm', NULL, '"all"', 'every client consented by letter');
SELECT public.gst_policy_set('gstr3b_push_tolerance', 'firm', NULL, '50', 'rounding on big clients');
SELECT public.gst_policy_set('notice_link_confidence', 'firm', NULL, '95', 'fewer automatic links');
SELECT public.gst_policy_set('trusted_device_days', 'firm', NULL, '0', 'no trusted devices');
SELECT public.gst_policy_set('notice_auto_close', 'firm', NULL, '{"ASMT-10":"off"}', 'read every ASMT-10');
SELECT public.gst_policy_set('gstr9_hsn_required', 'firm', NULL, '{"choice":"above","turnover":50000000}', 'only big clients');
SELECT public.gst_policy_set('reco_openings_pull_only', 'firm', NULL, '"strict"', 'no typed openings');
SELECT public.gst_policy_set('twob_reco_editing', 'client', '00000000-0000-0000-0000-00000000c001', '"strict"', 'back to strict for this client');
RESET ROLE;
SELECT pg_temp.as_session(NULL);
SELECT pg_temp.ok((SELECT idle_lock_minutes FROM public.auth_security_settings) = 20, 'idle synced');
SELECT pg_temp.ok((SELECT client_totp_required FROM public.auth_security_settings), 'totp synced');
SELECT pg_temp.ok((SELECT consent_scope FROM public.ai_settings) = 'all_clients', 'ai synced');
SELECT pg_temp.ok(public.reco_tol(50) = 0 AND public.reco_tol(51) = 51, 'tolerance 50');
SELECT pg_temp.ok(public.notice_case_link_min_confidence() = 95, 'link bar 95');
SELECT pg_temp.ok(public.auth_trusted_device_add('staff', '00000000-0000-0000-0000-0000000000a1', 'A', repeat('b', 64), NULL, NULL) IS NULL, 'trust 0 days');
SELECT pg_temp.ok(NOT (SELECT liberal_2b_reconciliation FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c001'), 'column follows policy');
SELECT pg_temp.ok(public.annual_return_hsn_problem('00000000-0000-0000-0000-00000000c001', '2025-26') = 'Table 17 is empty', 'unknown turnover: required');
INSERT INTO public.client_annual_turnover VALUES ('00000000-0000-0000-0000-00000000c001', '2025-26', 10000000);
SELECT pg_temp.ok(public.annual_return_hsn_problem('00000000-0000-0000-0000-00000000c001', '2025-26') IS NULL, 'small turnover: not required');
-- Auto-close per form.
INSERT INTO public.notice_form_rules VALUES ('ASMT-10', true, 'ack'), ('REG-04', true, 'ack');
INSERT INTO public.gst_notices (client_id, form_code) VALUES ('00000000-0000-0000-0000-00000000c001', 'ASMT-10'), ('00000000-0000-0000-0000-00000000c001', 'REG-04');
SELECT pg_temp.ok(public.notices_sweep(NULL) = 1, 'only REG-04 closes');
-- Reco allowance refused when Strict.
DO $$ BEGIN
  INSERT INTO public.manual_source_allowances (client_id, period_month, scope, reason) VALUES ('00000000-0000-0000-0000-00000000c001', '06/2026', 'reco:suspended', 'typed');
  RAISE EXCEPTION 'FAILED: reco allowance under Strict';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
INSERT INTO public.manual_source_allowances (client_id, period_month, scope, reason) VALUES ('00000000-0000-0000-0000-00000000c001', '06/2026', 'filing:GSTR-3B', 'typed');

-- Edit Client's switch writes the client's own value.
SELECT pg_temp.as_session('tok-e2');
SET ROLE anon;
UPDATE public.clients SET liberal_2b_reconciliation = true WHERE id = '00000000-0000-0000-0000-00000000c001';
RESET ROLE;
SELECT pg_temp.as_session(NULL);
SELECT pg_temp.ok(public.gst_policy_mode('twob_reco_editing', '00000000-0000-0000-0000-00000000c001') = 'liberal', 'screen switch recorded');
SELECT pg_temp.ok((SELECT source FROM public.gst_policy_log WHERE policy = 'twob_reco_editing' ORDER BY id DESC LIMIT 1) = 'screen', 'logged as screen');
-- Sign-in security's own change writes the firm value.
UPDATE public.auth_security_settings SET idle_lock_minutes = 30;
SELECT pg_temp.ok(public.gst_policy_number('idle_lock_minutes', NULL, 0) = 30, 'idle from screen');

-- Groups: a group's value applies to its clients, a client's own wins.
SELECT pg_temp.as_session('tok-admin');
SET ROLE anon;
SELECT public.gst_client_group_save(NULL, 'Builders', ARRAY['00000000-0000-0000-0000-00000000c001']::uuid[], 'promoter clients');
SELECT public.gst_policy_set('gstr3b_push_untied', 'group', (SELECT id FROM public.gst_client_groups WHERE name = 'Builders'), '"approval"', 'builders differ');
SELECT pg_temp.ok(public.gst_policy_mode('gstr3b_push_untied', '00000000-0000-0000-0000-00000000c001') = 'approval', 'group value');
SELECT public.gst_policy_set('gstr3b_push_untied', 'client', '00000000-0000-0000-0000-00000000c001', '"strict"', 'this one strict');
SELECT pg_temp.ok(public.gst_policy_mode('gstr3b_push_untied', '00000000-0000-0000-0000-00000000c001') = 'strict', 'client wins');
SELECT public.gst_policy_set('gstr3b_push_untied', 'client', '00000000-0000-0000-0000-00000000c001', NULL, 'follow the group again');
SELECT pg_temp.ok(public.gst_policy_mode('gstr3b_push_untied', '00000000-0000-0000-0000-00000000c001') = 'approval', 'cleared to group');
SELECT public.gst_client_group_delete((SELECT id FROM public.gst_client_groups WHERE name = 'Builders'), 'not needed now');
SELECT pg_temp.ok(public.gst_policy_mode('gstr3b_push_untied', '00000000-0000-0000-0000-00000000c001') = 'strict', 'back to firm');

-- New client approval: Off approves an employee's client at once.
SELECT public.gst_policy_set('client_approval', 'firm', NULL, '"off"', 'small team, no approval');
RESET ROLE;
SELECT pg_temp.as_session('tok-e1');
SET ROLE anon;
INSERT INTO public.clients (id, name, gstin) VALUES ('00000000-0000-0000-0000-00000000c009', 'Quick Co', '24ZZZZZ0000Z1Z5');
RESET ROLE;
SELECT pg_temp.as_session(NULL);
SELECT pg_temp.ok((SELECT approval_status FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c009') = 'approved', 'approval off');
SELECT pg_temp.ok((SELECT count(*) FROM public.gst_policy_log) >= 15, 'logged');

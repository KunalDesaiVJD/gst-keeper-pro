-- The phone app, Phase 0 (20261219230500): one live phone and one live desktop
-- session per person; the caller's device class; no portal work from a phone;
-- the duty use_phone_app; the IP alert counts desktop sign-ins; Sign-in
-- security shows one row a person.
BEGIN;

-- Refused from a phone with the plain message (SQLSTATE 42501).
CREATE OR REPLACE FUNCTION t.phone_refused(p_sql text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_state text; v_text text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_text = MESSAGE_TEXT;
    IF v_state <> '42501' OR v_text NOT LIKE 'Pulling from and pushing to the GST portal works only on the desktop%' THEN
      RAISE EXCEPTION 'ASSERT FAILED: % (refused with % "%", want the phone refusal)', p_msg, v_state, v_text;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
GRANT EXECUTE ON FUNCTION t.phone_refused(text, text) TO anon;

-- 1. Sessions: emp's desktop session (fixtures) and a phone session live together.
SELECT t.eq((SELECT device_class FROM public.auth_sessions WHERE id = t.id('s_emp')), 'desktop', 'a session before the phone app is a desktop one');
INSERT INTO public.auth_sessions (id, token_hash, user_kind, user_id, display_name, device_class)
VALUES (t.id('s_emp_phone'), encode(extensions.digest(t.tok('emp_phone'), 'sha256'), 'hex'), 'staff', t.id('emp'), 'emp', 'phone');
SELECT t.eq((SELECT count(*) FROM public.auth_sessions WHERE user_id = t.id('emp') AND user_kind = 'staff' AND ended_at IS NULL), 2::bigint,
            'a phone and a desktop session live at once');
-- a second live phone session is refused by the database itself
SELECT t.refused(format($$INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, device_class) VALUES (%L, 'staff', %L, 'phone')$$,
                        md5('second phone'), t.id('emp')), 'two live phone sessions', '23505');
SELECT t.refused(format($$INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, device_class) VALUES (%L, 'staff', %L, 'desktop')$$,
                        md5('second desktop'), t.id('emp')), 'two live desktop sessions', '23505');
SELECT t.refused(format($$INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, device_class) VALUES (%L, 'staff', %L, 'tablet')$$,
                        md5('tablet'), t.id('emp')), 'an unknown device class', '23514');
-- a new phone sign-in ends the older phone session only (as auth-session does)
UPDATE public.auth_sessions SET ended_at = now(), ended_reason = 'replaced'
 WHERE user_kind = 'staff' AND user_id = t.id('emp') AND device_class = 'phone' AND ended_at IS NULL;
INSERT INTO public.auth_sessions (id, token_hash, user_kind, user_id, display_name, device_class)
VALUES (t.id('s_emp_phone2'), encode(extensions.digest(t.tok('emp_phone2'), 'sha256'), 'hex'), 'staff', t.id('emp'), 'emp', 'phone');
SELECT t.ok((SELECT ended_at IS NOT NULL FROM public.auth_sessions WHERE id = t.id('s_emp_phone')), 'the first phone session ended');
SELECT t.ok((SELECT ended_at IS NULL FROM public.auth_sessions WHERE id = t.id('s_emp')), 'the desktop session lives on');
SELECT t.ok((SELECT ended_at IS NULL FROM public.auth_sessions WHERE id = t.id('s_emp_phone2')), 'the second phone session is live');

-- 2. The caller's device class.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM t.req(t.as_session('emp_phone2'));
  PERFORM t.eq(public.gst_session_device_class(), 'phone', 'phone session');
  PERFORM t.eq(public.gst_session_user_id(), t.id('emp'), 'the phone session is emp');
  PERFORM t.eq(public.gst_session_device_class(), 'phone', 'phone session, remembered');
  PERFORM t.req(t.as_session('emp'));
  PERFORM t.eq(public.gst_session_device_class(), 'desktop', 'then the desktop session in the same statement');
  PERFORM t.req(t.as_session('emp_phone'));
  PERFORM t.eq(public.gst_session_device_class(), NULL::text, 'an ended phone session is no class');
  PERFORM t.req(t.as_device('dev'));
  PERFORM t.eq(public.gst_session_device_class(), 'desktop', 'a paired device is a desktop');
  PERFORM t.req(t.as_device('devx'));
  PERFORM t.eq(public.gst_session_device_class(), NULL::text, 'a revoked device is no class');
  PERFORM t.req('{}'::jsonb);
  PERFORM t.eq(public.gst_session_device_class(), NULL::text, 'no header, no class');
END $$;
RESET ROLE;
SELECT t.req(t.as_session('emp_phone2'), 'service_role');
SET LOCAL ROLE service_role;
SELECT t.eq(public.gst_session_device_class(), NULL::text, 'an internal call has no class');
RESET ROLE;

-- 3. No portal work from a phone; the desktop goes on as before.
SELECT t.req(t.as_session('emp_phone2'));
SET LOCAL ROLE anon;
SELECT t.phone_refused(format($$SELECT public.autopilot_enqueue(ARRAY[%L]::uuid[])$$, t.id('cla')), 'phone queues no portal job');
SELECT t.phone_refused(format($$SELECT public.portal_job_retry(%L)$$, t.id('nojob')), 'phone retries no portal job');
SELECT t.phone_refused(format($$SELECT public.portal_job_answer(%L, %L, 'abc')$$, t.id('nojob'), t.id('noprompt')), 'phone types no CAPTCHA');
SELECT t.phone_refused($$SELECT public.autopilot_wall_ping(NULL, NULL, true)$$, 'phone is not present at the wall');
SELECT t.phone_refused(format($$INSERT INTO public.portal_jobs (client_id, job_type) VALUES (%L, 'PULL_NOTICES_BUNDLE')$$, t.id('cla')), 'phone inserts no portal job');
SELECT t.phone_refused($$INSERT INTO public.sync_runs (mode) VALUES ('manual')$$, 'phone starts no sync run');
SELECT t.phone_refused(format($$INSERT INTO public.vendor_lookup_runs (client_id) VALUES (%L)$$, t.id('cla')), 'phone starts no vendor lookup run');
SELECT t.phone_refused(format($$INSERT INTO public.gstr3b_push_versions (client_id, period_month, status) VALUES (%L, '04/2026', 'ok')$$, t.id('cla')), 'phone records no push');
RESET ROLE;
-- every guarded function that is plpgsql holds the line
SELECT t.eq((SELECT count(*) FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
              WHERE p.pronamespace = 'public'::regnamespace AND l.lanname = 'plpgsql'
                AND p.proname IN ('autopilot_enqueue', 'portal_job_retry', 'portal_job_answer', 'autopilot_wall_ping', 'mark_filing_pushed',
                                  'filing_record_pull', 'filing_pull_report', 'reco_record_pull', 'reco_pull_failed',
                                  'sync_ingest', 'sync_ingest_applications', 'sync_notice_details', 'portal_email_ingest',
                                  'portal_job_claim', 'portal_job_finish', 'portal_jobs_release', 'autopilot_heartbeat')
                AND p.prosrc NOT LIKE '%gst_require_not_phone()%'), 0::bigint, 'every plpgsql portal function holds the phone guard');
SELECT t.eq((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND (length(prosrc) - length(replace(prosrc, 'gst_require_not_phone()', ''))) / length('gst_require_not_phone()') > 1
              AND proname <> 'gst_require_not_phone'), 0::bigint, 'the guard is written once, even after a second run');
-- the desktop session and a paired device still queue
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.passes(format($$SELECT public.autopilot_enqueue(ARRAY[%L]::uuid[])$$, t.id('cla')), 'the desktop queues');
RESET ROLE;
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;
SELECT t.passes(format($$SELECT public.autopilot_enqueue(ARRAY[%L]::uuid[])$$, t.id('cla')), 'a paired device queues');
RESET ROLE;
SELECT t.req('{}'::jsonb, 'service_role');
SET LOCAL ROLE service_role;
SELECT t.passes(format($$SELECT public.autopilot_enqueue(ARRAY[%L]::uuid[])$$, t.id('cla')), 'an internal call queues');
RESET ROLE;

-- 4. The duty: every level on day one; staff by the duty, clients always.
SELECT t.eq((SELECT count(*) FROM public.gst_level_duties WHERE duty = 'use_phone_app'), 3::bigint, 'every level holds use_phone_app');
SELECT t.ok(public.auth_phone_allowed('staff', t.id('emp')), 'an employee may use the phone app');
SELECT t.ok(public.auth_phone_allowed('staff', t.id('fa')), 'the Firm Admin may');
SELECT t.ok(public.auth_phone_allowed('client', t.id('cla')), 'a client always may');
SELECT t.ok(NOT public.auth_phone_allowed('staff', NULL), 'nobody is not allowed');
DELETE FROM public.gst_level_duties WHERE duty = 'use_phone_app' AND level = 'employee';
SELECT t.ok(NOT public.auth_phone_allowed('staff', t.id('emp')), 'untick it for employees: emp may not');
SELECT t.ok(public.auth_phone_allowed('staff', t.id('gm')), 'the GST Manager still may');
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.auth_phone_allowed('client', gen_random_uuid())$$, 'only the service role asks', '42501');
RESET ROLE;

-- 5. The IP alert counts desktop sign-ins (rows before the phone app are desktop).
INSERT INTO public.auth_login_activity (user_kind, user_id, event, ip, device_class) VALUES
  ('staff', t.id('emp'), 'login', '10.0.0.1', NULL),
  ('staff', t.id('emp'), 'login', '10.0.0.2', 'desktop'),
  ('staff', t.id('emp'), 'login', '10.9.9.9', 'phone');
SELECT t.eq(public.auth_ips_this_year('staff', t.id('emp'), NULL, 'desktop'), ARRAY['10.0.0.1', '10.0.0.2'], 'desktop IPs only');
SELECT t.eq(public.auth_ips_this_year('staff', t.id('emp'), NULL, 'phone'), ARRAY['10.9.9.9'], 'phone IPs');
SELECT t.eq(public.auth_ips_this_year('staff', t.id('emp'), NULL), ARRAY['10.0.0.1', '10.0.0.2', '10.9.9.9'], 'the old form counts every row');

-- 6. Sign-in security: one row a person, the latest live session and how many are live.
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT t.eq((SELECT count(*) FROM public.auth_security_overview(t.tok('fa')) o WHERE o.user_id = t.id('emp')), 1::bigint, 'one row for emp');
SELECT t.eq((SELECT live_sessions FROM public.auth_security_overview(t.tok('fa')) o WHERE o.user_id = t.id('emp')), 2, 'two live sessions');
SELECT t.ok((SELECT count(*) FROM public.auth_activity_list(t.tok('fa'), t.id('emp')) a WHERE a.device_class = 'phone') = 1, 'activity carries the class');
RESET ROLE;
ROLLBACK;

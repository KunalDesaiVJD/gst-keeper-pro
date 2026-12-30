-- GSTR-9 / 9C is filed only after the lock (20261231140000).
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.as_(p text) RETURNS void LANGUAGE sql AS $$ SELECT t.req(t.as_session(p)) $$;
CREATE OR REPLACE FUNCTION pg_temp.state() RETURNS text LANGUAGE sql AS $$ SELECT public.annual_filing_lock_state('27aaaaa0000a1z5', '2025-26') ->> 'state' $$;
CREATE OR REPLACE FUNCTION pg_temp.pulled(p_client text, p_type text, p_status text, p_on date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.gst_filed_returns (client_id, period_month, return_type, status, arn, filed_date)
  VALUES (t.id(p_client), '03/2026', p_type, p_status, CASE WHEN p_status = 'Filed' THEN 'AA' || p_type END, p_on);
$$;
CREATE OR REPLACE FUNCTION pg_temp.stage(p_client text, p_stage text, p_at timestamptz) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  ALTER TABLE public.annual_return_periods DISABLE TRIGGER annual_return_periods_hsn_guard;
  INSERT INTO public.annual_return_periods (client_id, financial_year, status, preparer_name) VALUES (t.id(p_client), '2025-26', 'in_progress', 'Emp Test') ON CONFLICT DO NOTHING;
  UPDATE public.annual_return_periods SET status = CASE WHEN p_stage = 'locked' THEN 'locked' ELSE 'in_progress' END,
    prepared_at = p_at, verified_at = p_at, verifier_name = 'Gm Test', locked_at = CASE WHEN p_stage = 'locked' THEN p_at END
   WHERE client_id = t.id(p_client) AND financial_year = '2025-26';
  INSERT INTO public.annual_return_change_log (client_id, financial_year, doc_key, path, kind, new_value, action, changed_at)
  VALUES (t.id(p_client), '2025-26', 'period', ARRAY['status'], 'status', jsonb_build_object('stage', p_stage), p_stage, p_at);
  ALTER TABLE public.annual_return_periods ENABLE TRIGGER annual_return_periods_hsn_guard;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.marks() RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(return_kind || ':' || mark || COALESCE(':' || exception_reason, ''), ',' ORDER BY return_kind), '') FROM public.annual_filed_lock_marks('2025-26') $$;
CREATE OR REPLACE FUNCTION pg_temp.alerts() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.admin_alerts WHERE kind = 'annual_lock' $$;

SELECT t.eq((SELECT array_agg(level::text) FROM public.gst_level_duties WHERE duty = 'allow_annual_filing_unlocked'), ARRAY['firm_admin'], 'the exception duty starts with the Firm Admin');
-- What the Helper is told, by its paired device
SELECT t.req(t.as_device('dev')); SET LOCAL ROLE anon;
SELECT t.eq(pg_temp.state(), 'no_working', 'a client with no working is never held');
SELECT t.eq(public.annual_filing_lock_state('27AAAAA0000A1Z5', '2024-25') ->> 'state', 'not_covered', 'an earlier year is never held');
SELECT t.eq(public.annual_filing_lock_state('29ZZZZZ0000Z1Z5', '2025-26') ->> 'state', 'no_client', 'an unknown GSTIN is never held');
SELECT t.eq(public.annual_filing_lock_state(NULL, NULL) ->> 'state', 'not_covered', 'nothing read: never held');
SELECT t.req('{}'); SELECT t.refused($$SELECT pg_temp.state()$$, 'no one signed in');
SELECT pg_temp.as_('cla'); SELECT t.refused($$SELECT pg_temp.state()$$, 'a client login');
RESET ROLE;
SELECT t.req('{}', 'service_role');
SELECT pg_temp.stage('cla', 'verified', '2026-12-20 10:00+05:30');
SELECT t.req(t.as_device('dev')); SET LOCAL ROLE anon;
SELECT t.eq(pg_temp.state(), 'not_locked', 'an open working is held');
SELECT t.eq(public.annual_filing_lock_state('27AAAAA0000A1Z5', '2025-26') ->> 'mode', 'strict', 'strict by default');
SELECT t.eq(public.annual_filing_lock_state('27AAAAA0000A1Z5', '2025-26') ->> 'stage', 'verified', 'with its stage');

-- The status of an open working is saved now; its PDF and filed figures still wait
SELECT t.passes($$SELECT pg_temp.pulled('cla', 'GSTR9_STATUS', 'Not filed', NULL)$$, 'status saved while open');
SELECT t.refused($$SELECT pg_temp.pulled('cla', 'GSTR9_PDF', 'PDF stored', NULL)$$, 'the PDF waits for the lock', 'P0001');
SELECT t.refused($$SELECT pg_temp.pulled('cla', 'GSTR9_FILED', 'Filed', '2026-12-22')$$, 'the filed figures wait for the lock', 'P0001');
SELECT t.eq(pg_temp.marks(), '', 'not filed: no mark');
UPDATE public.gst_filed_returns SET status = 'Filed', arn = 'AA1', filed_date = '2026-12-22' WHERE client_id = t.id('cla') AND return_type = 'GSTR9_STATUS';
SELECT t.eq(pg_temp.marks(), 'GSTR-9:without_lock', 'filed while open is marked');
RESET ROLE;
SELECT t.eq(pg_temp.alerts(), 1::bigint, 'and alerted');
SELECT t.ok((SELECT title LIKE 'GSTR-9 filed without the lock: Client A%' FROM public.admin_alerts WHERE kind = 'annual_lock'), 'in words');
SET LOCAL ROLE anon;
UPDATE public.gst_filed_returns SET pulled_at = now() WHERE client_id = t.id('cla') AND return_type = 'GSTR9_STATUS';
SELECT pg_temp.pulled('cla', 'GSTR9_CALC', 'FIL', '2026-12-22');
RESET ROLE;
SELECT t.eq(pg_temp.alerts(), 1::bigint, 'told once, not on every pull');

-- Locking it afterwards keeps the mark: it was not locked the day it was filed
SELECT t.req('{}', 'service_role');
SELECT pg_temp.stage('cla', 'locked', '2026-12-24 10:00+05:30');
SELECT pg_temp.as_('gm');
SELECT t.eq(pg_temp.marks(), 'GSTR-9:without_lock', 'locked two days later: still marked');
SELECT t.eq(pg_temp.state(), 'ok', 'locked: the button goes');
-- 9C filed on 25 Dec, while locked: in order. Unlocked since: open after filing, and alerted.
SELECT pg_temp.pulled('cla', 'GSTR9C_STATUS', 'Filed', '2026-12-25');
SELECT t.eq(pg_temp.marks(), 'GSTR-9:without_lock', '9C filed while locked has no mark');
SELECT pg_temp.stage('cla', 'verified', '2026-12-26 10:00+05:30');
SELECT t.eq(pg_temp.marks(), 'GSTR-9:without_lock,GSTR-9C:open_after_filing', '9C open after filing');
SELECT t.eq(pg_temp.alerts(), 2::bigint, 'unlocking after filing is alerted');
-- Locked for part of the day it was filed: not held against anyone
SELECT t.eq(public.annual_locked_on(t.id('cla'), '2025-26', '2026-12-26'), true, 'unlocked that day: locked for part of it');
SELECT t.eq(public.annual_locked_on(t.id('cla'), '2025-26', '2026-12-24'), true, 'locked that day');
SELECT t.eq(public.annual_locked_on(t.id('cla'), '2025-26', '2026-12-23'), false, 'the day before');
SELECT t.eq(public.annual_locked_on(t.id('cla'), '2025-26', '2026-12-27'), false, 'the day after the unlock');

-- The exception: by the duty, with a reason, in time, taken back
SELECT pg_temp.as_('emp'); SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.annual_filing_exception_set(t.id('cla'), '2025-26', 'A good long reason')$$, 'an employee cannot allow it');
SELECT t.refused($$INSERT INTO public.annual_filing_exceptions (client_id, financial_year, reason, valid_until) VALUES (t.id('cla'), '2025-26', 'A good long reason', now() + interval '1 day')$$, 'nor write it');
SELECT t.refused($$SELECT public.annual_filing_warning_passed('27AAAAA0000A1Z5', '2025-26', 'A good long reason')$$, 'strict cannot be passed at the portal');
SELECT pg_temp.as_('fa');
SELECT t.refused($$SELECT public.annual_filing_exception_set(t.id('cla'), '2025-26', 'short')$$, 'a reason is needed', 'P0001');
SELECT t.passes($$SELECT public.annual_filing_exception_set(t.id('cla'), '2025-26', 'Last day, partner approved')$$, 'the Firm Admin allows it');
SELECT t.eq(pg_temp.state(), 'exception', 'the button goes');
SELECT t.eq((SELECT count(*) FROM public.annual_filing_exceptions), 1::bigint, 'recorded, staff read it');
SELECT public.annual_filing_exception_revoke(t.id('cla'), '2025-26');
SELECT t.eq(pg_temp.state(), 'not_locked', 'taken back');
SELECT pg_temp.as_('clb');
SELECT t.eq((SELECT count(*) FROM public.annual_filing_exceptions), 0::bigint, 'a client reads none');
SELECT t.eq(pg_temp.marks(), '', 'nor the marks');
RESET ROLE;

-- Warn and off
SELECT t.req('{}', 'service_role');
INSERT INTO public.gst_policy_values (policy, scope, value, reason) VALUES ('annual_file_needs_lock', 'firm', '"warn"', 'test');
SELECT pg_temp.as_('emp'); SET LOCAL ROLE anon;
SELECT t.eq(public.annual_filing_lock_state('27AAAAA0000A1Z5', '2025-26') ->> 'mode', 'warn', 'warn');
SELECT t.passes($$SELECT public.annual_filing_warning_passed('27AAAAA0000A1Z5', '2025-26', 'Client insisted on filing today')$$, 'passed with a reason');
SELECT t.eq(pg_temp.state(), 'exception', 'and the button goes');
RESET ROLE;
SELECT t.req('{}', 'service_role');
UPDATE public.gst_policy_values SET value = '"off"' WHERE policy = 'annual_file_needs_lock';
SELECT pg_temp.as_('emp'); SET LOCAL ROLE anon;
SELECT t.eq(pg_temp.state(), 'off', 'off');
RESET ROLE;
ROLLBACK;

-- Annual Return review lock (20261219220000): a working under review is frozen
-- for everyone; only the person it is returned to edits it; start_review,
-- send_back and the stricter sign-off checks; duties, never roles.
BEGIN;
-- Refused with a message starting with p_prefix (the ANNUAL_RETURN_* code).
CREATE OR REPLACE FUNCTION pg_temp.refused_with(p_sql text, p_prefix text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_text text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_text = MESSAGE_TEXT;
    IF v_text NOT LIKE p_prefix || '%' THEN
      RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%", want %...)', p_msg, v_text, p_prefix;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
-- A sign-off at the current revision, as whoever the session is.
CREATE OR REPLACE FUNCTION pg_temp.so(p_action text, p_note text DEFAULT NULL, p_to text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.annual_return_signoff(t.id('cla'), '2025-26', p_action,
    (SELECT signoff_rev FROM public.annual_return_periods WHERE client_id = t.id('cla') AND financial_year = '2025-26'),
    NULL, p_note, p_to, NULL);
$$;
CREATE OR REPLACE FUNCTION pg_temp.st(p_to text, p_note text DEFAULT NULL, p_override text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.set_annual_return_status(t.id('cla'), '2025-26', p_to,
    (SELECT signoff_rev FROM public.annual_return_periods WHERE client_id = t.id('cla') AND financial_year = '2025-26'),
    NULL, p_note, NULL, NULL, NULL, p_override);
$$;
CREATE OR REPLACE FUNCTION pg_temp.per() RETURNS public.annual_return_periods LANGUAGE sql AS $$
  SELECT * FROM public.annual_return_periods WHERE client_id = t.id('cla') AND financial_year = '2025-26';
$$;
CREATE OR REPLACE FUNCTION pg_temp.as_(p text) RETURNS void LANGUAGE sql AS $$ SELECT t.req(t.as_session(p)) $$;

-- A third employee (no duty beyond the employee level), signed in.
SELECT set_config('app.staff_roles_write', 'on', true);
INSERT INTO public.profiles (user_id, first_name, email, password)
VALUES (t.id('emp3'), 'Emp3 Test', 'emp3@example.test', 'Pass-emp3-123') ON CONFLICT DO NOTHING;
INSERT INTO public.user_roles (user_id, role, is_first_login) VALUES (t.id('emp3'), 'employee', false) ON CONFLICT DO NOTHING;
SELECT set_config('app.staff_roles_write', 'off', true);
INSERT INTO public.auth_sessions (id, token_hash, user_kind, user_id, display_name)
VALUES (t.id('s_emp3'), encode(extensions.digest(t.tok('emp3'), 'sha256'), 'hex'), 'staff', t.id('emp3'), 'emp3');

-- The duty seed
SELECT t.eq(t.n($$SELECT 1 FROM public.gst_duties WHERE key = 'return_annual_working'$$), 1::bigint, 'duty return_annual_working exists');
SELECT t.eq((SELECT array_agg(level::text ORDER BY level::text) FROM public.gst_level_duties WHERE duty = 'return_annual_working'),
            ARRAY['firm_admin', 'gst_manager'], 'return_annual_working ticked for firm_admin and gst_manager');

-- The review lock as built on 14 Dec, before the 19 Dec duties Edit a prepared /
-- verified working (20261220110000): untick them here, tick them again in (j).
DELETE FROM public.gst_level_duties WHERE duty IN ('edit_annual_prepared', 'edit_annual_verified');

-- Allotted: emp prepares, emp2 verifies, no reviewer.
INSERT INTO public.annual_return_periods (client_id, financial_year, status, preparer_id, preparer_name, verifier_id, verifier_name)
VALUES (t.id('cla'), '2025-26', 'not_started', t.id('emp'), 'Emp Test', t.id('emp2'), 'Emp2 Test');

SET LOCAL ROLE anon;

-- (a) the team edits while preparing
SELECT pg_temp.as_('emp');
SELECT t.passes($$INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data, updated_by)
                  VALUES (t.id('cla'), '2025-26', 'sales', '{"x":1}', 'Emp')$$, 'preparer saves a working while preparing');
-- Self-validation: nothing open, core answers Yes, Table 17 expected 0 (no outward supplies, so an empty Table 17 ties).
SELECT t.passes($$INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data, updated_by)
                  VALUES (t.id('cla'), '2025-26', 'selfcheck',
                          '{"submitted":{"open":0,"jsonErrors":0,"hsn":{"expected":0},"itcRemarks":{"wrong":[],"ai":"none","versions":{"sales":1}}},
                            "answers":{"books_agree":{"answer":"yes"},"itc_ineligible":{"answer":"yes"},"hsn":{"answer":"yes"},"itc_writeoff":{"answer":"no","note":"No write-offs this year"}}}', 'Emp')$$,
                'preparer saves the self-validation');
SELECT pg_temp.as_('emp2');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":2}', updated_by = 'Emp2'
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$, 'another team member edits while preparing');

-- Mark prepared
SELECT pg_temp.as_('emp');
SELECT t.passes($$SELECT pg_temp.so('prepare')$$, 'preparer marks it prepared');
SELECT t.ok((pg_temp.per()).prepared_at IS NOT NULL AND (pg_temp.per()).prepared_by = t.id('emp'), 'prepared by emp');

-- (b) nobody edits it now
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":3}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot edit a prepared working');
SELECT pg_temp.refused_with($$INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data) VALUES (t.id('cla'), '2025-26', 'rcm', '{}')$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot add a sheet to a prepared working');
SELECT pg_temp.refused_with($$DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot delete a sheet of a prepared working');
SELECT pg_temp.as_('emp2');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":3}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'verifier cannot edit a prepared working');
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":3}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'another employee cannot edit a prepared working');
SELECT pg_temp.as_('fa');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":3}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'Firm Admin cannot edit a prepared working');
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":3}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'GST Manager cannot edit a prepared working');

-- (c) the one exception: the Table 17 / tie stamps on selfcheck
SELECT pg_temp.as_('emp2');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = data || '{"hsnCheck":{"expected":0},"tieCheck":{"file9c":true,"itcOpen":0}}'
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'selfcheck'$$, 'hsnCheck / tieCheck stamps pass under review');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = data || '{"hsnCheck":{"expected":0},"answers":{}}'
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'selfcheck'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'a selfcheck change beyond the stamps is refused');
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = data || '{"tieCheck":{"file9c":true,"open":0,"itcOpen":0}}'
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'selfcheck'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'a stamp by someone who cannot sign the step is refused');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = data || '{"tieCheck":{"file9c":true,"open":0,"itcOpen":0}}'
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'selfcheck'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'the preparer cannot stamp their own submitted working');

-- (d) start_review by the GST Manager; the preparer can no longer withdraw
SELECT pg_temp.as_('gm');
SELECT t.passes($$SELECT pg_temp.so('start_review')$$, 'GST Manager starts the review');
SELECT t.eq((pg_temp.per()).review_step, 'verify', 'review_step verify');
SELECT t.eq((pg_temp.per()).review_started_by, t.id('gm'), 'review_started_by gm');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('start_review')$$, 'ANNUAL_RETURN_SIGNOFF_STALE', 'starting the same review twice is stale');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('withdraw_prepared')$$, 'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot withdraw once review started');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('start_review')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'preparer cannot start the review');

-- (g) an employee without return_annual_working who is not the verifier cannot return it
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('send_back', 'Please fix the Table 4 figures')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'emp3 cannot return it for changes');

-- (e) Return for changes
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('send_back', 'fix it')$$, 'ANNUAL_RETURN_NOTE_REQUIRED', 'a return needs a 10-character reason');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('send_back', 'Please fix the Table 4 figures', 'verifier')$$, 'ANNUAL_RETURN_BAD_ACTION', 'not verified: only back to the preparer');
SELECT t.passes($$SELECT pg_temp.so('send_back', 'Please fix the Table 4 figures')$$, 'GST Manager returns it to the preparer');
SELECT t.eq((pg_temp.per()).returned_to_user_id, t.id('emp'), 'returned to emp');
SELECT t.eq((pg_temp.per()).returned_to, 'preparer', 'returned_to preparer');
SELECT t.eq((pg_temp.per()).returned_by, t.id('gm'), 'returned_by gm');
SELECT t.ok((pg_temp.per()).prepared_at IS NULL AND (pg_temp.per()).review_step IS NULL, 'prepared and review cleared');
SELECT t.eq(t.n($$SELECT 1 FROM public.annual_return_change_log WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND action LIKE 'Returned for changes%'$$), 1::bigint, 'return logged');
SELECT pg_temp.as_('emp');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":4}', updated_by = 'Emp' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'the person it was returned to edits it');
SELECT t.passes($$INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data) VALUES (t.id('cla'), '2025-26', 'rcm', '{}')$$,
                'the person it was returned to adds a sheet');
SELECT pg_temp.as_('emp2');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":5}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'verifier cannot edit a working returned to the preparer');
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":5}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'the reviewer cannot edit a working returned to the preparer');
SELECT pg_temp.as_('fa');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":5}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'Firm Admin cannot edit a working returned to the preparer');

-- (h) never locked while returned
SELECT pg_temp.refused_with($$SELECT pg_temp.st('locked', NULL, 'Locking past everything here')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'lock refused while returned to the preparer');

-- (f) re-prepare: only the person it went to, with a note
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('prepare', 'I changed Table 4 figures')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'someone else cannot resubmit');
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('prepare', 'I changed Table 4 figures')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'the GST Manager cannot resubmit');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('prepare')$$, 'ANNUAL_RETURN_NOTE_REQUIRED', 'resubmit needs a note');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('prepare', 'changed')$$, 'ANNUAL_RETURN_NOTE_REQUIRED', 'resubmit needs 10 characters');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('prepare', 'Corrected Table 4 as asked')$$, 'ANNUAL_RETURN_SELFCHECK', 'its ITC remarks are checked again on the changed sheets (20261231120000)');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = jsonb_set(data, '{submitted,itcRemarks,versions}',
                    (SELECT jsonb_object_agg(d.doc_key, d.version) FROM public.annual_return_docs d WHERE d.client_id = t.id('cla') AND d.financial_year = '2025-26' AND d.doc_key <> 'selfcheck'))
                   WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'selfcheck'$$, 'the app checks them again');
SELECT t.passes($$SELECT pg_temp.so('prepare', 'Corrected Table 4 as asked')$$, 'preparer resubmits with a note');
SELECT t.ok((pg_temp.per()).returned_at IS NULL AND (pg_temp.per()).returned_to_user_id IS NULL, 'return cleared on resubmit');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":6}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'frozen again once resubmitted');

-- (i) duties, not roles: emp3 cannot verify, then can with review_lock_annual granted
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('verify')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'emp3 without the duty cannot verify');
RESET ROLE;
INSERT INTO public.gst_duty_grants (user_id, duty, reason) VALUES (t.id('emp3'), 'review_lock_annual', 'test grant');
SET LOCAL ROLE anon;
SELECT pg_temp.as_('emp3');
SELECT t.ok(public.gst_can('review_lock_annual', t.id('cla')), 'emp3 holds review_lock_annual');
SELECT t.passes($$SELECT pg_temp.so('verify')$$, 'emp3 with review_lock_annual verifies');
SELECT t.eq((pg_temp.per()).verified_by, t.id('emp3'), 'verified by emp3');
SELECT pg_temp.as_('emp2');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":7}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'frozen when verified');
-- the allotted verifier (no duty) cannot return a verified working
SELECT pg_temp.refused_with($$SELECT pg_temp.so('send_back', 'Please recheck Table 6 ITC', 'preparer')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'verifier cannot return a verified working');

-- Return to the verifier; (h) the lock is refused while returned
SELECT pg_temp.as_('fa');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('send_back', 'Please recheck Table 6 ITC')$$, 'ANNUAL_RETURN_BAD_ACTION', 'verified: must name preparer or verifier');
SELECT t.passes($$SELECT pg_temp.so('send_back', 'Please recheck Table 6 ITC', 'verifier')$$, 'Firm Admin returns it to the verifier');
SELECT t.eq((pg_temp.per()).returned_to_user_id, t.id('emp2'), 'returned to the allotted verifier emp2');
SELECT t.ok((pg_temp.per()).verified_at IS NULL AND (pg_temp.per()).prepared_at IS NOT NULL, 'verification cleared, preparation kept');
SELECT pg_temp.refused_with($$SELECT pg_temp.st('locked', NULL, 'Locking past everything here')$$, 'ANNUAL_RETURN_NOT_ALLOWED: it is returned', 'lock refused while returned to the verifier');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":8}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'Firm Admin cannot edit a working returned to the verifier');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":8}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot edit a working returned to the verifier');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('withdraw_prepared')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'preparer cannot withdraw while returned to the verifier');
SELECT pg_temp.as_('emp3');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('verify', 'Rechecked Table 6 ITC')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'only the verifier it went to verifies again');
SELECT pg_temp.as_('emp2');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":8}', updated_by = 'Emp2' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'the verifier it went to edits it');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('verify')$$, 'ANNUAL_RETURN_NOTE_REQUIRED', 'verify again needs a note');
SELECT t.passes($$SELECT public.annual_return_signoff(t.id('cla'), '2025-26', 'verify', (pg_temp.per()).signoff_rev, NULL, 'Rechecked Table 6 ITC', NULL, 100)$$,
                'verifier verifies again with a note');

-- Review & lock by the GST Manager, then unlock: still frozen
SELECT pg_temp.as_('gm');
SELECT t.passes($$SELECT pg_temp.so('start_review')$$, 'GST Manager starts review & lock');
SELECT t.eq((pg_temp.per()).review_step, 'lock', 'review_step lock');
SELECT pg_temp.as_('emp2');
SELECT pg_temp.refused_with($$SELECT pg_temp.so('withdraw_verified')$$, 'ANNUAL_RETURN_IN_REVIEW', 'verifier cannot withdraw once review & lock started');
SELECT pg_temp.as_('gm');
SELECT t.passes($$SELECT public.set_annual_return_status(t.id('cla'), '2025-26', 'locked', (pg_temp.per()).signoff_rev, NULL, NULL, NULL, NULL, 100, NULL)$$,
                'GST Manager reviews and locks');
SELECT t.eq((pg_temp.per()).status, 'locked', 'locked');
SELECT pg_temp.refused_with($$SELECT pg_temp.st('in_progress', 'short')$$, 'ANNUAL_RETURN_NOTE_REQUIRED', 'unlock needs a reason');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$SELECT pg_temp.st('in_progress', 'Client found an error in Table 4')$$, 'ANNUAL_RETURN_NOT_ALLOWED', 'employee cannot unlock');
SELECT pg_temp.as_('gm');
SELECT t.passes($$SELECT pg_temp.st('in_progress', 'Client found an error in Table 4')$$, 'GST Manager unlocks');
SELECT t.ok((pg_temp.per()).status = 'in_progress' AND (pg_temp.per()).verified_at IS NOT NULL, 'unlocked back to Verified');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":9}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'still frozen after unlock');

-- (j) 19 Dec 2026: Edit a prepared working (Firm Admin, GST Manager) and Edit a
-- verified working (Firm Admin) edit a signed-off working, the status left as it is.
RESET ROLE;
INSERT INTO public.gst_level_duties (level, duty) VALUES
  ('firm_admin', 'edit_annual_prepared'), ('gst_manager', 'edit_annual_prepared'), ('firm_admin', 'edit_annual_verified')
ON CONFLICT DO NOTHING;
SET LOCAL ROLE anon;
-- Verified (unlocked back to Verified above)
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":11}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'GST Manager cannot edit a verified working');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":11}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer cannot edit a verified working');
SELECT pg_temp.as_('fa');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":11}', updated_by = 'FA' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'Firm Admin edits a verified working');
SELECT t.ok((pg_temp.per()).verified_at IS NOT NULL AND (pg_temp.per()).status = 'in_progress', 'status stays Verified after the Firm Admin''s edit');
-- Prepared (the verifier withdraws)
SELECT pg_temp.as_('emp2');
SELECT t.passes($$SELECT pg_temp.so('withdraw_verified')$$, 'verifier withdraws the verification');
SELECT pg_temp.as_('gm');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":12}', updated_by = 'GM' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'GST Manager edits a prepared working');
SELECT pg_temp.as_('fa');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":13}', updated_by = 'FA' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'Firm Admin edits a prepared working');
SELECT t.ok((pg_temp.per()).prepared_at IS NOT NULL AND (pg_temp.per()).verified_at IS NULL, 'status stays Prepared');
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":14}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'preparer (junior) cannot edit a prepared working');
SELECT pg_temp.as_('emp2');
SELECT pg_temp.refused_with($$UPDATE public.annual_return_docs SET data = '{"x":14}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                            'ANNUAL_RETURN_IN_REVIEW', 'verifier (junior) cannot edit a prepared working');
-- The verifier must acknowledge those changes before verifying again
SELECT pg_temp.refused_with($$SELECT pg_temp.so('verify')$$, 'ANNUAL_RETURN_CHANGED_SINCE', 'changes since prepared are shown to the verifier');

-- Internal callers (service role, migrations) are not held
RESET ROLE;
SELECT t.req('{}', 'service_role');
SELECT t.passes($$UPDATE public.annual_return_docs SET data = '{"x":10}' WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'sales'$$,
                'an internal call edits a working under review');
ROLLBACK;

-- Approvals: someone else decides, within their limit; approving runs the action;
-- a failing action keeps nothing it did.
BEGIN;
-- a registered test action whose function writes, then fails
CREATE TABLE t.side_effect (x int);
GRANT ALL ON t.side_effect TO anon;
CREATE FUNCTION t.fn_writes_then_fails(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t.side_effect VALUES (1);
  RAISE EXCEPTION 'test action failed after writing';
END $$;
GRANT EXECUTE ON FUNCTION t.fn_writes_then_fails(jsonb) TO anon;
INSERT INTO public.approval_actions (key, duty, module, label, fn)
VALUES ('test_fails', 'approve_reco', 'reco', 'Test action that fails', 't.fn_writes_then_fails');

CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT ALL ON ids TO anon;

-- signed out: no request
SELECT t.req('{}');
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.approval_request('reco_override_opening', NULL, '{}'::jsonb, NULL, 'signed out ask')$$, 'signed out cannot ask', '42501');

-- the employee asks: Rs 50,000 and Rs 2,00,000 overrides, one that will fail, and the test action
SELECT t.req(t.as_session('emp'));
INSERT INTO ids SELECT 'small', public.approval_request('reco_override_opening', t.id('cla'),
  '{"reco":"suspended","period":"04/2026","opening":{"igst":500,"cgst":0,"sgst":0},"amount":50000}'::jsonb, NULL, 'Opening is wrong (small)');
INSERT INTO ids SELECT 'large', public.approval_request('reco_override_opening', t.id('cla'),
  '{"reco":"receivable","period":"04/2026","opening":{"igst":900,"cgst":0,"sgst":0}}'::jsonb, 200000, 'Opening is wrong (large)');
INSERT INTO ids SELECT 'bad', public.approval_request('reco_override_opening', t.id('clb'),
  '{"reco":"suspended","period":"13/2026","opening":{"igst":1}}'::jsonb, 10, 'A month that does not exist');
INSERT INTO ids SELECT 'side', public.approval_request('test_fails', t.id('cla'), '{"n":1}'::jsonb, NULL, 'Exercise the rollback');
SELECT t.eq((SELECT amount FROM public.approval_requests WHERE id = (SELECT id FROM ids WHERE k = 'small')), 50000::numeric, 'amount read from the payload');
SELECT t.refused($$SELECT public.approval_request('reco_override_opening', NULL, '{"ref":"x"}'::jsonb, NULL, 'naming a ref')$$, 'payload may not carry ref', '22023');
SELECT t.refused($$SELECT public.approval_request('reco_override_opening', NULL, '{}'::jsonb, NULL, 'no')$$, 'a reason of 5+ characters', '23514');
-- the requester cannot decide their own
SELECT t.refused(format($$SELECT public.approval_decide(%L, true, 'mine')$$, (SELECT id FROM ids WHERE k = 'small')), 'employee cannot decide (own request)', '42501');
RESET ROLE;
SELECT t.ok(public.approval__blocker('reco_override_opening', t.id('cla'), 1, t.id('emp'), 50000) LIKE 'You asked for this%', 'blocker names the requester rule');
SET LOCAL ROLE anon;

-- a GST Manager asks; the GST Manager cannot decide it
SELECT t.req(t.as_session('gm'));
INSERT INTO ids SELECT 'gm_own', public.approval_request('reco_override_opening', t.id('clb'),
  '{"reco":"suspended","period":"04/2026","opening":{"igst":7}}'::jsonb, 1000, 'My own request');
SELECT t.refused(format($$SELECT public.approval_decide(%L, true, 'mine')$$, (SELECT id FROM ids WHERE k = 'gm_own')), 'requester cannot decide own', '42501');

-- the GST Manager decides within the limit
SELECT t.eq(public.approval_decide((SELECT id FROM ids WHERE k = 'small'), true, 'fine') ->> 'status', 'approved', 'GM approves Rs 50,000');
SELECT t.eq((SELECT status FROM public.approval_requests WHERE id = (SELECT id FROM ids WHERE k = 'small')), 'approved', 'request approved');
-- above the limit: refused
SELECT t.refused(format($$SELECT public.approval_decide(%L, true, 'too big')$$, (SELECT id FROM ids WHERE k = 'large')), 'GM cannot approve Rs 2,00,000', '42501');
RESET ROLE;
SELECT t.ok(public.approval__blocker('reco_override_opening', t.id('cla'), 1, t.id('emp'), 200000) LIKE 'Above your approval limit%', 'blocker names the limit');
SET LOCAL ROLE anon;

-- the Firm Admin decides above the limit, and the GST Manager's own request
SELECT t.req(t.as_session('fa'));
SELECT t.eq(public.approval_decide((SELECT id FROM ids WHERE k = 'large'), true, 'checked') ->> 'status', 'approved', 'FA approves Rs 2,00,000');
SELECT t.eq(public.approval_decide((SELECT id FROM ids WHERE k = 'gm_own'), false, 'not needed') ->> 'status', 'rejected', 'FA rejects the GM''s request');
SELECT t.refused(format($$SELECT public.approval_decide(%L, true, 'again')$$, (SELECT id FROM ids WHERE k = 'gm_own')), 'a decided request is closed', '23514');
-- a failing action: marked failed, nothing kept
SELECT t.eq(public.approval_decide((SELECT id FROM ids WHERE k = 'bad'), true, 'try') ->> 'status', 'failed', 'bad month fails');
SELECT t.eq(public.approval_decide((SELECT id FROM ids WHERE k = 'side'), true, 'try') ->> 'status', 'failed', 'test action fails');
SELECT t.eq(t.n('SELECT x FROM t.side_effect'), 0::bigint, 'nothing the failed action wrote is kept');
RESET ROLE;
SELECT t.eq((SELECT result ->> 'error' FROM public.approval_requests WHERE id = (SELECT id FROM ids WHERE k = 'side')), 'test action failed after writing', 'failure message kept');

-- approving ran the action, as the approver
SELECT t.eq((SELECT opening_igst FROM public.suspended_reco WHERE client_id = t.id('cla') AND period_month = '04/2026'), 500::numeric, 'Rs 50,000 override written');
SELECT t.eq((SELECT opening_override_by FROM public.suspended_reco WHERE client_id = t.id('cla') AND period_month = '04/2026'), t.id('gm'), 'written as the approving GM');
SELECT t.eq((SELECT opening_igst FROM public.gst_receivable_reco WHERE client_id = t.id('cla') AND period_month = '04/2026'), 900::numeric, 'Rs 2,00,000 override written');
SELECT t.eq((SELECT opening_override_by FROM public.gst_receivable_reco WHERE client_id = t.id('cla') AND period_month = '04/2026'), t.id('fa'), 'written as the Firm Admin');
SELECT t.eq((SELECT count(*) FROM public.suspended_reco WHERE client_id = t.id('clb')), 0::bigint, 'rejected / failed requests wrote nothing');
SELECT t.ok((SELECT count(*) FROM public.approval_log WHERE request_id IN (SELECT id FROM ids)) >= 9, 'every step logged');
-- the approval functions are not callable with the public key
SET LOCAL ROLE anon;
SELECT t.req(t.as_session('fa'));
SELECT t.refused($$SELECT public.approval_fn_reco_override_opening('{}'::jsonb)$$, 'action functions not callable directly', '42501');
SELECT t.refused($$SELECT public.approval__run('test_fails', '{}'::jsonb)$$, 'approval__run not callable directly', '42501');
ROLLBACK;

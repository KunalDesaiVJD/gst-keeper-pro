-- Vendor GSTIN Risk Report: the answers kept (20261231160000).
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.as_(p text) RETURNS void LANGUAGE sql AS $$ SELECT t.req(t.as_session(p)) $$;
CREATE OR REPLACE FUNCTION pg_temp.say(p_answer text, p_point text DEFAULT 'EINVOICE', p_seen bigint DEFAULT NULL, p_note text DEFAULT NULL, p_on date DEFAULT NULL, p_ex text DEFAULT NULL, p_g text DEFAULT '27AAAAA0000A1Z5') RETURNS integer LANGUAGE sql AS $$
  SELECT public.vendor_risk_decide(t.id('cla'), '2025-26', jsonb_build_array(jsonb_build_object('gstin', p_g, 'point', p_point, 'amount', 50000, 'seen', p_seen)), p_answer, p_note, p_on, p_ex) $$;
CREATE OR REPLACE FUNCTION pg_temp.last() RETURNS bigint LANGUAGE sql AS $$ SELECT max(id) FROM public.vendor_risk_decisions $$;

SELECT t.eq((SELECT array_agg(level::text ORDER BY level::text) FROM public.gst_level_duties WHERE duty = 'decide_vendor_risk'), ARRAY['firm_admin', 'gst_manager'], 'who holds it on day one');
SELECT pg_temp.as_('emp'); SET LOCAL ROLE anon;
SELECT t.refused($$SELECT pg_temp.say('irn_seen')$$, 'an employee without the duty', '42501');
SELECT t.refused($$INSERT INTO public.vendor_risk_decisions (client_id, financial_year, gstin, point, answer) VALUES (t.id('cla'), '2025-26', 'X', 'EINVOICE', 'irn_seen')$$, 'no direct write');
SELECT t.refused($$INSERT INTO public.vendor_exemptions (gstin, exemption) VALUES ('27AAAAA0000A1Z5', 'gta')$$, 'nor to the exempt list');
SELECT t.req('{}'); SELECT t.refused($$SELECT pg_temp.say('irn_seen')$$, 'no one signed in');
SELECT pg_temp.as_('cla'); SELECT t.refused($$SELECT pg_temp.say('irn_seen')$$, 'a client login');

SELECT pg_temp.as_('gm');
SELECT t.eq(pg_temp.say('irn_seen'), 1, 'a GST Manager answers');
SELECT t.eq((SELECT decided_by_name || '/' || amount::text FROM public.vendor_risk_decisions), 'Gm Test/50000.00', 'with the name and the amount');
SELECT pg_temp.as_('fa');
SELECT t.refused($$SELECT pg_temp.say('itc_out', p_note => 'Reversed in May')$$, 'an answer not seen is not written over', 'P0001');
SELECT t.refused($$SELECT pg_temp.say('itc_out', p_seen => pg_temp.last())$$, 'ITC out needs a note', 'P0001');
SELECT t.refused($$SELECT pg_temp.say('irn_seen', 'CANCELLED_AFTER')$$, 'IRN seen answers only the e-invoice point', 'P0001');
SELECT t.refused($$SELECT pg_temp.say('waiting', 'CANCELLED_AFTER')$$, 'waiting needs a day', 'P0001');
SELECT t.refused($$SELECT pg_temp.say('waiting', 'CANCELLED_AFTER', p_on => current_date - 1)$$, 'a later one', 'P0001');
SELECT t.passes($$SELECT pg_temp.say('waiting', 'CANCELLED_AFTER', p_on => current_date + 10)$$, 'waiting till a day');
SELECT t.refused($$SELECT pg_temp.say('withdrawn', 'RULE_37A_DUE')$$, 'nothing to take back', 'P0001');
SELECT t.refused($$SELECT pg_temp.say('exempt', p_g => '27BBBBB0000B1Z5')$$, 'exempt needs the class');

SELECT pg_temp.say('exempt', p_ex => 'gta', p_g => '27BBBBB0000B1Z5');
SELECT t.eq((SELECT exemption || '/' || set_by_name FROM public.vendor_exemptions WHERE gstin = '27BBBBB0000B1Z5'), 'gta/Fa Test', 'exempt for every client');
SELECT t.refused($$SELECT public.vendor_risk_decide(t.id('cla'), '2025-26', '[{"gstin":"27CCCCC0000C1Z5","point":"EINVOICE","amount":1},{"gstin":"27BBBBB0000B1Z5","point":"EINVOICE","amount":1}]', 'irn_seen')$$, 'one stale point stops all', 'P0001');
SELECT t.eq((SELECT count(*) FROM public.vendor_risk_decisions WHERE gstin = '27CCCCC0000C1Z5'), 0::bigint, 'and writes nothing');
SELECT pg_temp.say('withdrawn', p_seen => pg_temp.last(), p_g => '27BBBBB0000B1Z5');
SELECT t.eq((SELECT count(*) FROM public.vendor_exemptions), 0::bigint, 'taken back');
SELECT t.eq((SELECT count(*) FROM public.vendor_risk_decisions WHERE gstin = '27BBBBB0000B1Z5'), 2::bigint, 'and both rows kept');
SELECT t.refused($$DELETE FROM public.vendor_risk_decisions$$, 'the log cannot be emptied');
SELECT pg_temp.as_('emp'); SELECT t.ok((SELECT count(*) > 0 FROM public.vendor_risk_decisions), 'staff read it');
SELECT pg_temp.as_('cla'); SELECT t.eq((SELECT count(*) FROM public.vendor_risk_decisions), 0::bigint, 'a client reads none');
RESET ROLE;
ROLLBACK;

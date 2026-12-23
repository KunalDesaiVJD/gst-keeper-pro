-- Typing over a source figure of the Annual Return (20261223150000) follows the
-- duty edit_annual_source_figures, never the role the save names.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.save(p_key text, p_data jsonb, p_role text) RETURNS integer LANGUAGE sql AS $$
  SELECT public.save_annual_return_doc(t.id('cla'), '2025-26', p_key, p_data,
    COALESCE((SELECT version FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = p_key), 0),
    'test', false, NULL, p_role);
$$;
CREATE OR REPLACE FUNCTION pg_temp.locked(p_sql text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE 'ANNUAL_RETURN_SOURCE_LOCKED: %needs the duty Type over source figures%' THEN
      RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;

DELETE FROM public.gst_level_duties WHERE duty = 'edit_annual_source_figures' AND level = 'gst_manager';
SELECT t.req(t.as_session('gm'));
SELECT t.ok(NOT public.gst_can('edit_annual_source_figures', t.id('cla')), 'not ticked for GST Manager yet');
SELECT pg_temp.locked($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":100}}', 'gst_manager')$$, 'GST Manager without the duty');
SELECT pg_temp.locked($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":100}}', 'firm_admin')$$, 'claiming to be the Firm Admin changes nothing');
SELECT pg_temp.locked($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":100}}', NULL)$$, 'naming no role changes nothing');
SELECT t.passes($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":null},"x":1}', 'gst_manager')$$, 'an open figure saves without the duty');

-- Ticked for GST Manager, as in Roles & Responsibilities
INSERT INTO public.gst_level_duties (level, duty) VALUES ('gst_manager', 'edit_annual_source_figures');
SELECT t.req(t.as_session('gm'));
SELECT t.passes($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":187335}}', 'gst_manager')$$, 'GST Manager with the duty: Table 9 Tax payable');
SELECT t.eq((SELECT data #>> '{t9Payable,cgst}' FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'gstr9'), '187335', 'the figure is stored');
SELECT t.passes($$SELECT pg_temp.save('portal', '{"manual":{"a.b":true},"a":{"b":5}}', 'gst_manager')$$, 'a portal figure too');
SELECT t.passes($$SELECT pg_temp.save('gstr9c', '{"t5A":10}', 'gst_manager')$$, 'a GSTR-9C figure too');
SELECT t.ok(EXISTS (SELECT 1 FROM public.annual_return_change_log WHERE client_id = t.id('cla') AND action LIKE '%source figure typed over%'), 'logged with its label');

SELECT t.req(t.as_session('emp'));
SELECT pg_temp.locked($$SELECT pg_temp.save('gstr9', '{"t9Payable":{"cgst":1}}', 'firm_admin')$$, 'an employee without the duty');
SELECT pg_temp.locked($$SELECT pg_temp.save('gstr9', '{}', 'employee')$$, 'an employee cannot take the typed figure off either');
SELECT t.req(t.as_session('fa'));
SELECT t.passes($$SELECT pg_temp.save('gstr9', '{}', 'firm_admin')$$, 'the Firm Admin as before');
ROLLBACK;

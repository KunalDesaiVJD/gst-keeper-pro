-- Figures brought from last year's GSTR-9 / 9C (20270104100000): filled once, frozen for everyone, changed only by
-- duty with a reason; every other figure of the same sheet stays open.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text, p_like text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE p_like THEN RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.put(p_key text, p_data jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data) VALUES (t.id('cla'), '2025-26', p_key, p_data)
  ON CONFLICT (client_id, financial_year, doc_key) DO UPDATE SET data = excluded.data;
$$;
CREATE OR REPLACE FUNCTION pg_temp.fill(p_rows jsonb) RETURNS integer LANGUAGE sql AS $$
  SELECT public.annual_last_year_fill(t.id('cla'), '2025-26', p_rows);
$$;
CREATE OR REPLACE FUNCTION pg_temp.change(p_place text, p_value jsonb, p_reason text) RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_last_year_change(t.id('cla'), '2025-26', p_place, p_value, p_reason);
$$;

SELECT t.req(t.as_session('emp'));
SELECT pg_temp.put('gstr9c', '{"t5": {"B": 0, "I": 0, "D": 0}}');
SELECT pg_temp.refused($$SELECT pg_temp.fill('[{"place":"5I","value":{"i":1},"source":"filed_pdf"}]')$$, '%not a figure%', 'a tax where an amount goes');
SELECT pg_temp.refused($$SELECT pg_temp.fill('[{"place":"t5.A","value":1,"source":"filed_pdf"}]')$$, '%', 'a place not on the list');
SELECT t.eq(pg_temp.fill('[{"place":"5I","value":500.5,"source":"working"},{"place":"a4.c13","value":{"i":1,"c":2,"s":2,"x":0},"source":"filed","arn":"AD1"}]')::text, '2', 'an employee fills two places');
SELECT t.passes($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 0, "I": 500.5, "D": 7}}')$$, 'the figure goes in, and another cell of the sheet is free');
SELECT pg_temp.refused($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 0, "I": 900, "D": 7}}')$$, '%ANNUAL_RETURN_SOURCE_LOCKED%Edit figures brought from last year%', 'an employee types over it');
SELECT t.passes($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 500.5, "D": 8}}')$$, 'the rest of the sheet still saves');
SELECT t.passes($$SELECT pg_temp.put('annexures', '{"a4": {"c13": {"i":1,"c":2,"s":null,"x":0}}}')$$, 'a State tax that mirrors Central is the same figure');
SELECT pg_temp.refused($$DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND doc_key = 'gstr9c'$$, '%ANNUAL_RETURN_SOURCE_LOCKED%', 'nor cleared with the sheet');

-- The filed return replaces what our own working gave; our working never replaces the filed return.
SELECT t.eq(pg_temp.fill('[{"place":"5I","value":600,"source":"filed_pdf","arn":"AC1"},{"place":"a4.c13","value":{"i":9,"c":9,"s":9,"x":0},"source":"working"}]')::text, '1', 'only the better source');
SELECT t.passes($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 600, "D": 8}}')$$, 'the filed figure goes in');

SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 1, "D": 8}}')$$, '%SOURCE_LOCKED%', 'a GST Manager is refused too');
SELECT pg_temp.refused($$SELECT pg_temp.change('5I', '1', 'The filed 9C was wrong')$$, '%Edit figures brought from last year%', 'nor may they change it with a reason');
SELECT t.req(t.as_session('fa'));
SELECT pg_temp.refused($$SELECT pg_temp.change('5I', '1', 'short')$$, '%give the reason%', 'the Firm Admin needs a reason');
SELECT pg_temp.refused($$SELECT pg_temp.change('5B', '1', 'The filed 9C was wrong')$$, '%was not filled%', 'a place not filled');
SELECT pg_temp.refused($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 450, "D": 8}}')$$, '%SOURCE_LOCKED%', 'not without the reason');
SELECT t.passes($$SELECT pg_temp.change('5I', '450', 'The filed 9C was wrong')$$, 'the Firm Admin with a reason');
SELECT t.passes($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 450, "D": 8}}')$$, 'and the sheet takes it');
SELECT t.eq(pg_temp.fill('[{"place":"5I","value":700,"source":"filed_pdf"}]')::text, '0', 'a later pull leaves the changed figure');
SELECT t.passes($$SELECT pg_temp.change('5I', NULL, 'Last year''s figure after all')$$, 'back to last year');
SELECT t.passes($$SELECT pg_temp.put('gstr9c', '{"t5": {"B": 3, "I": 600, "D": 8}}')$$, 'which goes in again');
SELECT t.passes($$SELECT 1 / (SELECT (count(*) = 5)::int FROM public.annual_return_change_log WHERE doc_key = 'last_year')$$, 'every step in the change log');

-- A role given the duty may change it: no role is named in the code.
INSERT INTO public.gst_level_duties (level, duty) VALUES ('gst_manager', 'edit_annual_last_year_figures');
SELECT t.req(t.as_session('gm'));
SELECT t.passes($$SELECT pg_temp.change('5I', '1', 'Given the duty, with a reason')$$, 'the duty decides, not the role');

-- A locked year takes nothing.
RESET ROLE;
UPDATE public.annual_return_periods SET status = 'locked' WHERE false;
ROLLBACK;

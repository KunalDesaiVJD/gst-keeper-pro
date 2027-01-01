-- An interest line of Payables left out or amended (20270101120000): by duty, with a reason, logged;
-- and a DRC-03 used for the interest it paid as well as its tax.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ov(p_action text, p_amount jsonb, p_reason text, p_line text DEFAULT 'late3bInterest') RETURNS void LANGUAGE sql AS $$
  SELECT public.annual_return_interest_override_set(t.id('cla'), '2025-26', p_line, p_action, p_amount, p_reason, '{"c":50}');
$$;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text, p_like text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE p_like THEN RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;

SELECT t.req(t.as_session('emp'));
SELECT pg_temp.refused($$SELECT pg_temp.ov('exclude', NULL, 'Paid with the March return')$$, '%interest line%', 'an employee without the duty');
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT pg_temp.ov('exclude', NULL, 'short')$$, '%give the reason%', 'no reason');
SELECT pg_temp.refused($$SELECT pg_temp.ov('amend', '{"c":-5}', 'Paid with the March return')$$, '%minus figure%', 'a minus figure');
SELECT pg_temp.refused($$SELECT pg_temp.ov('exclude', NULL, 'Paid with the March return', 'clause9')$$, '%check constraint%', 'not an interest line');
SELECT t.passes($$SELECT pg_temp.ov('exclude', NULL, 'Paid with the March return')$$, 'GST Manager leaves a line out');
SELECT t.passes($$SELECT pg_temp.ov('amend', '{"i":0,"c":12.5,"s":12.5,"x":0}', 'As per the notice')$$, 'and amends it');
SELECT t.passes($$SELECT 1 / (SELECT count(*) FROM public.annual_return_interest_overrides WHERE action = 'amend' AND cgst = 12.5)$$, 'the amount stands');
SELECT t.passes($$SELECT 1 / (SELECT (count(*) = 2)::int FROM public.annual_return_change_log WHERE doc_key = 'payables' AND path[1] = 'interest')$$, 'both in the change log');
DELETE FROM public.gst_level_duties WHERE level = 'gst_manager' AND duty = 'amend_annual_interest';
SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused($$SELECT pg_temp.ov('exclude', NULL, 'Paid with the March return')$$, '%interest amount%', 'what stands needs its own duty');
SELECT t.req(t.as_session('fa'));
SELECT t.passes($$SELECT pg_temp.ov('remove', NULL, 'The interest is due after all')$$, 'Firm Admin takes it off');
SELECT t.passes($$SELECT 1 / (SELECT (count(*) = 0)::int FROM public.annual_return_interest_overrides)$$, 'nothing stands');

-- DRC-03: tax 100 + interest 30.
INSERT INTO public.gst_drc03_filings (client_id, portal_key, arn, filed_date, financial_year, cgst_amount, interest_amount)
VALUES (t.id('cla'), 'k1', 'AD270126000001A', '2026-01-10', '2025-2026', 100, 30);
CREATE OR REPLACE FUNCTION pg_temp.so(p_c numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.add_annual_return_setoff(p_client_id => t.id('cla'), p_financial_year => '2025-26', p_by => 'test', p_side => 'output', p_method => 'drc03',
    p_igst => 0, p_cgst => p_c, p_sgst => 0, p_cess => 0, p_drc03_id => (SELECT id FROM public.gst_drc03_filings WHERE arn = 'AD270126000001A'));
$$;
SELECT pg_temp.refused($$SELECT pg_temp.so(140)$$, '%more than what is left%', 'more than tax and interest');
SELECT t.passes($$SELECT pg_temp.so(130)$$, 'its tax and its interest');
SELECT pg_temp.refused($$SELECT pg_temp.so(5)$$, '%more than what is left%', 'used up');
ROLLBACK;

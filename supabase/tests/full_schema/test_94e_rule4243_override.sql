-- The year's Rule 42 / 43 reversal typed over the computed one (20261231190000) follows the duty
-- override_annual_rule4243, needs a reason and is never a minus figure.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.save(p_data jsonb) RETURNS integer LANGUAGE sql AS $$
  SELECT public.save_annual_return_doc(t.id('cla'), '2025-26', 'gstr9', p_data,
    COALESCE((SELECT version FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = 'gstr9'), 0),
    'test', false, NULL, NULL);
$$;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_data jsonb, p_like text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM pg_temp.save(p_data);
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE p_like THEN RAISE EXCEPTION 'ASSERT FAILED: % (refused with "%")', p_msg, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;

SELECT t.req(t.as_session('gm'));
SELECT pg_temp.refused('{"r42":{"over42":{"t":{"i":0,"c":5,"s":null,"x":0},"reason":"Purchase split of the client"}}}', '%Override Rule 42 / 43 reversal%', 'GST Manager without the duty');
SELECT pg_temp.refused('{"r42":{"over43":{"t":{"i":0,"c":0,"s":null,"x":0},"reason":"Purchase split of the client"}}}', '%Override Rule 42 / 43 reversal%', 'nil and Rule 43 too');
SELECT t.passes($$SELECT pg_temp.save('{"r42":{"enabled":true,"over42":null}}')$$, 'the rest of the working stays open');

SELECT t.req(t.as_session('fa'));
SELECT pg_temp.refused('{"r42":{"over42":{"t":{"c":5},"reason":"short"}}}', '%needs a reason%', 'no reason');
SELECT pg_temp.refused('{"r42":{"over42":{"t":{"c":-5},"reason":"Purchase split of the client"}}}', '%minus figure%', 'a minus figure');
SELECT t.passes($$SELECT pg_temp.save('{"r42":{"over42":{"t":{"i":0,"c":0,"s":null,"x":0},"reason":"Purchase split of the client"}}}')$$, 'the Firm Admin, nil included');

SELECT t.req(t.as_session('gm'));
SELECT t.passes($$SELECT pg_temp.save('{"x":1,"r42":{"over42":{"t":{"i":0,"c":0,"s":null,"x":0},"reason":"Purchase split of the client"}}}')$$, 'another save keeps it');
SELECT pg_temp.refused('{"r42":{"over42":null}}', '%Override Rule 42 / 43 reversal%', 'taking it off needs the duty');
INSERT INTO public.gst_level_duties (level, duty) VALUES ('gst_manager', 'override_annual_rule4243');
SELECT t.req(t.as_session('gm'));
SELECT t.passes($$SELECT pg_temp.save('{"r42":{"over42":null}}')$$, 'ticked for the GST Manager: allowed');
ROLLBACK;

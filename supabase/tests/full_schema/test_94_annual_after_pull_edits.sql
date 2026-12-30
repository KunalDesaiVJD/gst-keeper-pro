-- HSN, reasons and DRC-03 after the sign-off (20261231100000): three duties open
-- exactly three things on a prepared, verified or locked working, nothing else.
BEGIN;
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
CREATE OR REPLACE FUNCTION pg_temp.as_(p text) RETURNS void LANGUAGE sql AS $$ SELECT t.req(t.as_session(p)) $$;
CREATE OR REPLACE FUNCTION pg_temp.v(p_doc text) RETURNS integer LANGUAGE sql AS $$
  SELECT COALESCE((SELECT version FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = p_doc), 0);
$$;
CREATE OR REPLACE FUNCTION pg_temp.d(p_doc text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT data FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2025-26' AND doc_key = p_doc;
$$;
-- The app's two saves: the whole sheet, and only the open parts.
CREATE OR REPLACE FUNCTION pg_temp.whole(p_doc text, p_data jsonb) RETURNS integer LANGUAGE sql AS $$
  SELECT public.save_annual_return_doc(t.id('cla'), '2025-26', p_doc, p_data, pg_temp.v(p_doc), 'Test');
$$;
CREATE OR REPLACE FUNCTION pg_temp.part(p_doc text, p_keys text[], p_data jsonb) RETURNS integer LANGUAGE sql AS $$
  SELECT public.save_annual_return_doc_part(t.id('cla'), '2025-26', p_doc, p_keys, p_data, pg_temp.v(p_doc), 'Test', 'Edited');
$$;

SELECT t.eq((SELECT array_agg(duty || ':' || level::text ORDER BY duty, level::text) FROM public.gst_level_duties
              WHERE duty IN ('edit_annual_hsn_signed', 'edit_annual_reasons_signed', 'remove_annual_setoff_locked')),
            ARRAY['edit_annual_hsn_signed:firm_admin', 'edit_annual_hsn_signed:gst_manager', 'edit_annual_reasons_signed:firm_admin',
                  'edit_annual_reasons_signed:gst_manager', 'remove_annual_setoff_locked:firm_admin', 'remove_annual_setoff_locked:gst_manager'],
            'the three duties are ticked for the Firm Admin and the GST Manager');

INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data, updated_by) VALUES
  (t.id('cla'), '2025-26', 'gstr9', '{"t17":[{"id":"a","hsn":"9954","t":100}],"t18":[],"t13":{"i":5},"t12":{"i":null}}', 'Emp'),
  (t.id('cla'), '2025-26', 'gstr9c', '{"t6Reasons":"old","t5":{"B":10}}', 'Emp'),
  (t.id('cla'), '2025-26', 'sales', '{"x":1}', 'Emp'),
  (t.id('cla'), '2025-26', 'justifications', '{"lines":{"a":{"text":"one"},"b":{"text":"two","effect":{"status":"applied","n":1}}}}', 'Emp');
INSERT INTO public.annual_return_payable_setoffs (id, client_id, financial_year, side, method, reference, igst, cgst, sgst, cess, evidence_url, doc_date, created_by)
VALUES (t.id('so1'), t.id('cla'), '2025-26', 'output', 'drc03', 'AD240426000001A', 10, 0, 0, 0, 'https://example.test/x.pdf', '2026-04-10', 'Emp'),
       (t.id('so2'), t.id('cla'), '2025-26', 'output', 'drc03', 'AD240426000002B', 10, 0, 0, 0, 'https://example.test/y.pdf', '2026-04-10', 'Emp');

-- The same three stages, one after the other: prepared, verified, locked.
DO $$
DECLARE v_stage text; v_code text;
BEGIN
  FOREACH v_stage IN ARRAY ARRAY['prepared', 'verified', 'locked'] LOOP
    RESET ROLE;
    ALTER TABLE public.annual_return_periods DISABLE TRIGGER USER;
    INSERT INTO public.annual_return_periods (client_id, financial_year, status) VALUES (t.id('cla'), '2025-26', 'in_progress') ON CONFLICT DO NOTHING;
    UPDATE public.annual_return_periods SET status = CASE WHEN v_stage = 'locked' THEN 'locked' ELSE 'in_progress' END,
           prepared_at = now(), prepared_by_name = 'Emp',
           verified_at = CASE WHEN v_stage = 'prepared' THEN NULL ELSE now() END,
           locked_at = CASE WHEN v_stage = 'locked' THEN now() END
     WHERE client_id = t.id('cla') AND financial_year = '2025-26';
    ALTER TABLE public.annual_return_periods ENABLE TRIGGER USER;
    v_code := CASE WHEN v_stage = 'locked' THEN 'ANNUAL_RETURN_LOCKED' ELSE 'ANNUAL_RETURN_IN_REVIEW' END;
    SET LOCAL ROLE anon;

    -- The GST Manager (without Edit a prepared working) edits the three, and only those.
    PERFORM pg_temp.as_('gm');
    PERFORM t.passes(format($q$SELECT pg_temp.part('gstr9', ARRAY['t17','t18','hsnPortal'], '{"t17":[{"id":"a","hsn":"9954","t":100},{"id":"%s","hsn":"9973","t":5}],"t18":[],"t13":{"i":999}}')$q$, v_stage), v_stage || ': GST Manager adds an HSN row');
    PERFORM t.eq(pg_temp.d('gstr9') -> 't13' ->> 'i', '5', v_stage || ': a part save never carries another figure');
    PERFORM t.eq(pg_temp.d('gstr9') #>> '{t17,1,id}', v_stage, v_stage || ': the HSN row is stored');
    PERFORM t.passes($q$SELECT pg_temp.part('justifications', ARRAY['lines'], '{"lines":{"a":{"text":"changed"},"c":{"text":"new"},"b":{"text":"two again","effect":{"status":"applied","n":1}}}}')$q$, v_stage || ': GST Manager writes reasons');
    PERFORM t.passes($q$SELECT pg_temp.part('gstr9c', ARRAY['t6Reasons'], '{"t6Reasons":"new"}')$q$, v_stage || ': GST Manager writes a 9C reasons table');
    PERFORM t.eq(pg_temp.d('gstr9c') #>> '{t5,B}', '10', v_stage || ': 9C figures as they were');
    IF v_stage <> 'prepared' THEN -- Edit a prepared working opens a prepared one to the GST Manager anyway
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.whole('gstr9', jsonb_set(pg_temp.d('gstr9'), '{t13,i}', '6'))$q$, v_code, v_stage || ': Table 13 stays held');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.whole('gstr9', jsonb_set(jsonb_set(pg_temp.d('gstr9'), '{t13,i}', '6'), '{t17}', '[]'))$q$, v_code, v_stage || ': Table 13 along with HSN stays held');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('gstr9', ARRAY['t13'], '{"t13":{"i":6}}')$q$, v_code, v_stage || ': naming another part does not open it');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('gstr9c', ARRAY['t5'], '{"t5":{"B":11}}')$q$, v_code, v_stage || ': 9C Table 5 stays held');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.whole('sales', '{"x":2}')$q$, v_code, v_stage || ': sales stay held');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('justifications', ARRAY['lines'], '{"lines":{"a":{"text":"changed"}}}')$q$, v_code, v_stage || ': a reason whose effect is applied is not taken off');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('justifications', ARRAY['lines'], '{"lines":{"b":{"text":"two","effect":{"status":"undone","n":1}}}}')$q$, v_code, v_stage || ': nor its effect undone');
      PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('justifications', ARRAY['lines'], '{"lines":{"a":{"text":"x","effect":{"status":"applied"}},"b":{"text":"two","effect":{"status":"applied","n":1}}}}')$q$, v_code, v_stage || ': nor a new effect applied');
      PERFORM pg_temp.refused_with($q$DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND doc_key = 'justifications'$q$, v_code, v_stage || ': the sheet is not deleted');
    END IF;

    -- An employee without the duties: nothing.
    PERFORM pg_temp.as_('emp');
    PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('gstr9', ARRAY['t17'], '{"t17":[]}')$q$, v_code, v_stage || ': an employee does not edit HSN');
    PERFORM pg_temp.refused_with($q$SELECT pg_temp.part('justifications', ARRAY['lines'], '{"lines":{}}')$q$, v_code, v_stage || ': an employee does not edit reasons');
  END LOOP;
END $$;

-- A stale version is still a conflict.
SELECT pg_temp.as_('gm');
SELECT pg_temp.refused_with($$SELECT public.save_annual_return_doc_part(t.id('cla'), '2025-26', 'gstr9', ARRAY['t17'], '{"t17":[]}', 1, 'GM', NULL)$$, 'ANNUAL_RETURN_VERSION_CONFLICT', 'a stale HSN save is a conflict');
-- Logged, on a locked working too.
SELECT t.ok(EXISTS (SELECT 1 FROM public.annual_return_change_log WHERE client_id = t.id('cla') AND doc_key = 'gstr9' AND path[1] = 't17' AND changed_by = 'Test'), 'the HSN edit is in the change log');
SELECT t.eq((SELECT status FROM public.annual_return_periods WHERE client_id = t.id('cla') AND financial_year = '2025-26'), 'locked', 'the working stays locked');

-- Set-offs of a locked working
SELECT pg_temp.as_('emp');
SELECT pg_temp.refused_with($$SELECT public.remove_annual_return_setoff(t.id('so1'), 'Emp', 'wrong one')$$, 'ANNUAL_RETURN_SETOFF_INVALID: FY 2025-26 is locked', 'an employee does not remove a set-off after the lock');
SELECT pg_temp.as_('gm');
SELECT t.passes($$SELECT public.remove_annual_return_setoff(t.id('so1'), 'GM', 'wrong one')$$, 'the GST Manager removes it');
RESET ROLE;
-- By duty, never by role: tick off the GST Manager, tick the employee.
DELETE FROM public.gst_level_duties WHERE level = 'gst_manager' AND duty IN ('edit_annual_hsn_signed', 'remove_annual_setoff_locked');
INSERT INTO public.gst_level_duties (level, duty) VALUES ('employee', 'edit_annual_hsn_signed'), ('employee', 'module_annual_return') ON CONFLICT DO NOTHING;
SET LOCAL ROLE anon;
SELECT pg_temp.refused_with($$SELECT pg_temp.part('gstr9', ARRAY['t17'], '{"t17":[]}')$$, 'ANNUAL_RETURN_LOCKED', 'unticked, the GST Manager no longer edits HSN');
SELECT pg_temp.refused_with($$SELECT public.remove_annual_return_setoff(t.id('so2'), 'GM', 'wrong one')$$, 'ANNUAL_RETURN_SETOFF_INVALID', 'nor removes a set-off');
SELECT pg_temp.as_('emp');
SELECT t.passes($$SELECT pg_temp.part('gstr9', ARRAY['t17'], '{"t17":[]}')$$, 'ticked, an employee does');
RESET ROLE;
ROLLBACK;

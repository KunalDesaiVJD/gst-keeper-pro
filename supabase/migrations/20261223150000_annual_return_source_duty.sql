-- Annual Return (GSTR-9 / 9C): typing over a figure that comes from a source is
-- the duty Type over source figures (edit_annual_source_figures), in the
-- database too (Kunal, 23 Dec 2026).
--
-- The duty was ticked for GST Managers in Roles & Responsibilities on 19 Dec
-- 2026 and the screens followed it (src/lib/gstr9/sourceLock.ts), but this
-- trigger still asked for the level named in the save (p_role = 'firm_admin'),
-- so a GST Manager could type GSTR-9 Table 9 Tax payable and the save was then
-- refused. It now asks gst_can(), which reads the proven session, so:
--   - whoever holds the duty (level, role, extra key or delegation) may save;
--   - p_role no longer decides anything, and a save that names no role is
--     checked like any other (it used to pass unchecked).
-- The locked fields themselves (annual_return_locked_fields) are unchanged.
-- No tick is added or removed here. Safe to run twice.

SET lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('public.gst_can(text, uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.gst_duties WHERE key = 'edit_annual_source_figures') THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.annual_return_docs_source_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key text := CASE WHEN TG_OP = 'DELETE' THEN OLD.doc_key ELSE NEW.doc_key END;
  v_client uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.client_id ELSE NEW.client_id END;
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN OLD.data END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN NEW.data END;
  v_paths text[] := public.annual_return_locked_fields(v_key);
  v_changed text[] := ARRAY[]::text[];
  p text;
BEGIN
  -- The client itself is being deleted (its own duty decides that): the sheets go with it.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_client) THEN
    RETURN OLD;
  END IF;

  -- Portal data: every figure typed by hand (old or new) keeps its value.
  IF v_key = 'portal' THEN
    v_paths := v_paths || ARRAY(
      SELECT k FROM jsonb_object_keys(COALESCE(v_old->'manual', '{}'::jsonb)) k
      UNION
      SELECT k FROM jsonb_object_keys(COALESCE(v_new->'manual', '{}'::jsonb)) k
    );
  END IF;

  FOREACH p IN ARRAY v_paths LOOP
    IF public.annual_return_strip(v_old #> string_to_array(p, '.'))
       IS DISTINCT FROM public.annual_return_strip(v_new #> string_to_array(p, '.')) THEN
      v_changed := v_changed || p;
    END IF;
  END LOOP;

  IF cardinality(v_changed) > 0 THEN
    IF NOT public.gst_can('edit_annual_source_figures', v_client) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: % (%) needs the duty Type over source figures (Settings, User Control, Roles & Responsibilities).', v_key, array_to_string(v_changed, ', ')
        USING ERRCODE = 'P0001';
    END IF;
    -- The change log (annual_return_docs_log, AFTER) records the label.
    PERFORM set_config(
      'annual_return.action',
      COALESCE(NULLIF(current_setting('annual_return.action', true), ''), 'Edited') || ' — source figure typed over',
      true
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Check (read only):
--   SELECT prosrc LIKE '%gst_can(''edit_annual_source_figures''%' AS by_duty FROM pg_proc WHERE proname = 'annual_return_docs_source_lock';
--   SELECT level FROM public.gst_level_duties WHERE duty = 'edit_annual_source_figures';

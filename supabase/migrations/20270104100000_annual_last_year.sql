-- GSTR-9 / 9C: figures brought from last year's return, frozen (Kunal, 1 Jan 2027; docs/GSTR9_9C_WORKINGS.md
-- section 90, src/lib/gstr9/lastYear.ts).
--
--  1. annual_return_last_year: one row per client, FY and place filled from last year's GSTR-9 / 9C: its value,
--     where it came from, and, where a person with the duty typed another one, that value with its reason.
--  2. Duty edit_annual_last_year_figures (Settings, User Control, Roles & Responsibilities), ticked once for the
--     Firm Admin.
--  3. annual_last_year_fill and annual_last_year_change: the only writes, both in annual_return_change_log.
--  4. A trigger on annual_return_docs: a place that has a row takes only the value of that row (or the one typed
--     by duty). Every other figure of the same sheet stays as open as before.
--
-- Safe to run twice. Names no address, firm or row id.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.gst_require(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.live_attach(text, text)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261222130000_live_updates.sql first.';
  END IF;
  IF to_regprocedure('public.annual_return_edit_refusal(uuid, text, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261219220000_annual_return_review_lock.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. What was brought in
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_return_last_year (
  client_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year  text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  place           text NOT NULL CHECK (place IN ('a4.c8', 'a4.c10', 'a4.c11', 'a4.c12', 'a4.c13', 'lye', 't14', '5B', '5I', 'advOpen', 'unbOpen')),
  value           jsonb NOT NULL,
  source          text NOT NULL CHECK (source IN ('filed', 'filed_pdf', 'working')),
  arn             text,
  filled_by       uuid,
  filled_by_name  text,
  filled_at       timestamptz NOT NULL DEFAULT now(),
  changed_value   jsonb,
  change_reason   text,
  changed_by      uuid,
  changed_by_name text,
  changed_at      timestamptz,
  PRIMARY KEY (client_id, financial_year, place),
  CHECK (changed_value IS NULL OR length(btrim(COALESCE(change_reason, ''))) >= 10)
);
COMMENT ON TABLE public.annual_return_last_year IS
  'GSTR-9 / 9C: figures filled from last year''s return and frozen (lastYear.ts). Written only by annual_last_year_fill and annual_last_year_change.';

ALTER TABLE public.annual_return_last_year ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_return_last_year FROM anon, authenticated;
GRANT SELECT ON public.annual_return_last_year TO anon, authenticated;
GRANT ALL ON public.annual_return_last_year TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_return_last_year;
CREATE POLICY gst_session_staff_read ON public.annual_return_last_year FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_return_last_year;
CREATE POLICY staff_client_scope_guard ON public.annual_return_last_year AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));
SELECT public.live_attach('annual_return_last_year', 'annual');

-- ---------------------------------------------------------------------------
-- 2. The duty (mirrors src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('edit_annual_last_year_figures', 'annual', 'Edit figures brought from last year', 'critical', 'module_annual_return', 'Change a figure of a GSTR-9 / 9C working that was filled from last year''s return (opening advances and unbilled revenue, last year''s ITC, Annexure-4, Table 14), with a reason, or put last year''s figure back', 486)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES ('firm_admin', 'edit_annual_last_year_figures'))
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key = 'edit_annual_last_year_figures';

-- ---------------------------------------------------------------------------
-- 3. Values, places and the writes
-- ---------------------------------------------------------------------------
-- A figure in one spelling: an amount, or {i, c, s, x} where a State tax left out is the Central tax.
CREATE OR REPLACE FUNCTION public.annual_last_year_norm(p_value jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE jsonb_typeof(p_value)
    WHEN 'object' THEN jsonb_build_object(
      'i', round(COALESCE((p_value ->> 'i')::numeric, 0), 2)::float8,
      'c', round(COALESCE((p_value ->> 'c')::numeric, 0), 2)::float8,
      's', round(COALESCE((p_value ->> 's')::numeric, (p_value ->> 'c')::numeric, 0), 2)::float8,
      'x', round(COALESCE((p_value ->> 'x')::numeric, 0), 2)::float8)
    WHEN 'number' THEN to_jsonb(round((p_value #>> '{}')::numeric, 2)::float8)
    ELSE to_jsonb(0::float8) END;
$$;

CREATE OR REPLACE FUNCTION public.annual_last_year_path(p_place text, OUT doc text, OUT path text[], OUT money boolean)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN p_place LIKE 'a4.%' THEN 'annexures' WHEN p_place = 'lye' THEN 'duties_input' WHEN p_place = 't14' THEN 'notice' ELSE 'gstr9c' END,
         CASE p_place WHEN 'lye' THEN ARRAY['lastYearEffect'] WHEN 't14' THEN ARRAY['prevYearT14'] WHEN '5B' THEN ARRAY['t5', 'B'] WHEN '5I' THEN ARRAY['t5', 'I']
           WHEN 'advOpen' THEN ARRAY['builderAdv', 'openingAdvance'] WHEN 'unbOpen' THEN ARRAY['builderAdv', 'openingUnbilled'] ELSE string_to_array(p_place, '.') END,
         p_place IN ('5B', '5I', 'advOpen', 'unbOpen');
$$;

CREATE OR REPLACE FUNCTION public.annual_last_year_bad(p_place text, p_value jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM CASE WHEN (public.annual_last_year_path(p_place)).money THEN 'number' ELSE 'object' END
      OR (jsonb_typeof(p_value) = 'object' AND EXISTS (
            SELECT 1 FROM jsonb_each(p_value) e WHERE e.key NOT IN ('i', 'c', 's', 'x') OR jsonb_typeof(e.value) NOT IN ('number', 'null')));
$$;

-- p_rows: [{place, value, source, arn}]. The person must be able to edit the working. A place filled before is
-- filled again only from the filed return where our own working had filled it, never over a figure typed by duty.
CREATE OR REPLACE FUNCTION public.annual_last_year_fill(p_client_id uuid, p_financial_year text, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := public.gst_verified_actor();
  v_name text;
  v_no   text;
  r      jsonb;
  was    public.annual_return_last_year%ROWTYPE;
  v_had  boolean;
  v_new  jsonb;
  n      integer := 0;
BEGIN
  IF NOT public.gst_is_staff() OR v_uid IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: staff only.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.annual_return_periods p WHERE p.client_id = p_client_id AND p.financial_year = p_financial_year AND p.status = 'locked') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: the year is locked.' USING ERRCODE = 'P0001';
  END IF;
  v_no := public.annual_return_edit_refusal(p_client_id, p_financial_year, v_uid);
  IF v_no IS NOT NULL THEN RAISE EXCEPTION '%', v_no USING ERRCODE = 'P0001'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 20 THEN
    RAISE EXCEPTION 'ANNUAL_LAST_YEAR_INVALID: nothing to fill.' USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = v_uid LIMIT 1;
  PERFORM pg_advisory_xact_lock(hashtextextended('annual_last_year:' || p_client_id::text || ':' || p_financial_year, 0));
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    IF public.annual_last_year_bad(r ->> 'place', r -> 'value') THEN
      RAISE EXCEPTION 'ANNUAL_LAST_YEAR_INVALID: % is not a figure.', r ->> 'place' USING ERRCODE = 'P0001';
    END IF;
    v_new := public.annual_last_year_norm(r -> 'value');
    SELECT * INTO was FROM public.annual_return_last_year
     WHERE client_id = p_client_id AND financial_year = p_financial_year AND place = r ->> 'place' FOR UPDATE;
    v_had := FOUND;
    CONTINUE WHEN v_had AND (was.changed_value IS NOT NULL OR was.source <> 'working' OR r ->> 'source' = 'working');
    INSERT INTO public.annual_return_last_year AS y (client_id, financial_year, place, value, source, arn, filled_by, filled_by_name, filled_at)
    VALUES (p_client_id, p_financial_year, r ->> 'place', v_new, r ->> 'source', NULLIF(left(btrim(COALESCE(r ->> 'arn', '')), 40), ''), v_uid, COALESCE(v_name, 'Staff'), now())
    ON CONFLICT (client_id, financial_year, place) DO UPDATE
      SET value = excluded.value, source = excluded.source, arn = excluded.arn, filled_by = excluded.filled_by, filled_by_name = excluded.filled_by_name, filled_at = excluded.filled_at;
    INSERT INTO public.annual_return_change_log (client_id, financial_year, doc_key, path, row_label, kind, old_value, new_value, action, changed_by)
    VALUES (p_client_id, p_financial_year, 'last_year', ARRAY[r ->> 'place'], 'Brought from last year', 'setoff',
            CASE WHEN v_had THEN jsonb_build_object('value', was.value, 'source', was.source) END,
            jsonb_build_object('value', v_new, 'source', r ->> 'source', 'arn', r ->> 'arn'), 'Filled from last year''s return and frozen', COALESCE(v_name, 'Staff'));
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.annual_last_year_fill(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_last_year_fill(uuid, text, jsonb) TO anon, authenticated, service_role;

-- p_value: the figure to use instead; NULL puts last year's figure back. The sheet itself is saved by the app after.
CREATE OR REPLACE FUNCTION public.annual_last_year_change(p_client_id uuid, p_financial_year text, p_place text, p_value jsonb, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := public.gst_verified_actor();
  v_name text;
  v_no   text;
  was    public.annual_return_last_year%ROWTYPE;
BEGIN
  PERFORM public.gst_require('edit_annual_last_year_figures', p_client_id);
  IF NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'ANNUAL_LAST_YEAR_INVALID: give the reason (at least 10 characters).' USING ERRCODE = 'P0001';
  END IF;
  IF p_value IS NOT NULL AND public.annual_last_year_bad(p_place, p_value) THEN
    RAISE EXCEPTION 'ANNUAL_LAST_YEAR_INVALID: that is not a figure.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.annual_return_periods p WHERE p.client_id = p_client_id AND p.financial_year = p_financial_year AND p.status = 'locked') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: the year is locked.' USING ERRCODE = 'P0001';
  END IF;
  v_no := public.annual_return_edit_refusal(p_client_id, p_financial_year, v_uid);
  IF v_no IS NOT NULL THEN RAISE EXCEPTION '%', v_no USING ERRCODE = 'P0001'; END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = v_uid LIMIT 1;
  SELECT * INTO was FROM public.annual_return_last_year
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND place = p_place FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ANNUAL_LAST_YEAR_INVALID: this figure was not filled from last year.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.annual_return_last_year
     SET changed_value = CASE WHEN p_value IS NOT NULL THEN public.annual_last_year_norm(p_value) END,
         change_reason = btrim(p_reason), changed_by = v_uid, changed_by_name = COALESCE(v_name, 'Staff'), changed_at = now()
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND place = p_place;
  INSERT INTO public.annual_return_change_log (client_id, financial_year, doc_key, path, row_label, kind, old_value, new_value, action, changed_by)
  VALUES (p_client_id, p_financial_year, 'last_year', ARRAY[p_place], 'Brought from last year', 'setoff',
          jsonb_build_object('value', COALESCE(was.changed_value, was.value)),
          jsonb_build_object('value', COALESCE(public.annual_last_year_norm(p_value), was.value), 'reason', btrim(p_reason)),
          CASE WHEN p_value IS NULL THEN 'Put last year''s figure back' ELSE 'Changed a figure brought from last year' END, COALESCE(v_name, 'Staff'));
END;
$$;
REVOKE ALL ON FUNCTION public.annual_last_year_change(uuid, text, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_last_year_change(uuid, text, text, jsonb, text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The freeze
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_docs_last_year_freeze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN OLD.data END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN NEW.data END;
  v_row public.annual_return_docs%ROWTYPE;
  r     record;
  a     jsonb;
  b     jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  -- The client itself is being deleted, and its sheets with it.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = OLD.client_id) THEN RETURN OLD; END IF;
  FOR r IN SELECT y.place, y.value, y.changed_value, p.path
             FROM public.annual_return_last_year y, public.annual_last_year_path(y.place) p
            WHERE y.client_id = v_row.client_id AND y.financial_year = v_row.financial_year AND p.doc = v_row.doc_key LOOP
    a := v_old #> r.path;
    b := v_new #> r.path;
    -- The roll-forward taken off altogether takes its openings with it.
    CONTINUE WHEN r.path[1] = 'builderAdv' AND jsonb_typeof(v_new -> 'builderAdv') IS DISTINCT FROM 'object';
    a := CASE WHEN a IS NULL OR jsonb_typeof(a) = 'null' THEN NULL ELSE public.annual_last_year_norm(a) END;
    b := CASE WHEN b IS NULL OR jsonb_typeof(b) = 'null' THEN NULL ELSE public.annual_last_year_norm(b) END;
    CONTINUE WHEN a IS NOT DISTINCT FROM b;
    CONTINUE WHEN b IS NOT DISTINCT FROM COALESCE(r.changed_value, r.value);
    RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: % (%) needs the duty Edit figures brought from last year (Settings, User Control, Roles & Responsibilities).', v_row.doc_key, r.place
      USING ERRCODE = 'P0001';
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS annual_return_docs_last_year_freeze ON public.annual_return_docs;
CREATE TRIGGER annual_return_docs_last_year_freeze
  BEFORE INSERT OR UPDATE OR DELETE ON public.annual_return_docs
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_last_year_freeze();

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Check (all true):
--   SELECT to_regclass('public.annual_return_last_year') IS NOT NULL AS table_ready,
--          EXISTS (SELECT 1 FROM gst_level_duties WHERE duty = 'edit_annual_last_year_figures') AS duty_ready,
--          EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'annual_return_docs_last_year_freeze') AS freeze_ready;

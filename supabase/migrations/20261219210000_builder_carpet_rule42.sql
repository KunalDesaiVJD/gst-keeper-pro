-- Builder Partial ITC: Rules 42 / 43 by carpet area, project by project (18 Dec 2026).
--
-- Plan: https://claude.ai/artifact/HbQGZ8YU6su9vNWAUzF9yU (approved by Kunal 18 Dec 2026).
-- docs/BUILDER_GST_POSITIONS.md §7, §7A; docs/GSTR9_9C_WORKINGS.md §6 position 45.
--
--  1. builder_projects.itc_scheme: which Rule 42 / 43 formula the project follows (new REP,
--     transitioned REP (Rule 42(4)), old rates, RREP, commercial only), and commenced_on, the
--     start of the completion working's period (Rule 42(3): the later of commencement or 1 Jul 2017).
--  2. builder_units.sell_after_completion: a commercial unit the promoter keeps to sell after
--     completion is in E from the start (Rule 42(1) proviso).
--  3. builder_project_area_versions: dated carpet areas per project. A month takes the version in
--     force on its last day; earlier months are never recomputed. Insert and delete only, by the
--     duty manage_builder_projects (Settings, User Control, Roles & Responsibilities).
--  4. builder_itc_reversal_years.carpet_in_7e: the monthly carpet reversal a filed GSTR-9 showed
--     in 7E / 7H (before this build the Annual Return put it there). The completion working moves
--     it from "never common credit" to "already reversed", so it no longer reverses it again.
--
-- No new duty: areas use manage_builder_projects, approval stays approve_builder_itc_reversal.
-- Safe to run twice.

-- 1. Project scheme and commencement
ALTER TABLE public.builder_projects ADD COLUMN IF NOT EXISTS itc_scheme text;
ALTER TABLE public.builder_projects ADD COLUMN IF NOT EXISTS commenced_on date;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'builder_projects_itc_scheme_chk') THEN
    ALTER TABLE public.builder_projects ADD CONSTRAINT builder_projects_itc_scheme_chk
      CHECK (itc_scheme IS NULL OR itc_scheme IN ('NEW_REP', 'TRANSITIONED_REP', 'OLD_RATES', 'RREP', 'COMMERCIAL'));
  END IF;
END $$;
COMMENT ON COLUMN public.builder_projects.itc_scheme IS
  'Rule 42 / 43 formula: NEW_REP (Rule 42(3)), TRANSITIONED_REP (Rule 42(4)), OLD_RATES, RREP (no credit), COMMERCIAL. NULL = the client''s ITC Type decides.';
COMMENT ON COLUMN public.builder_projects.commenced_on IS
  'Commencement of the project: the completion working runs from the later of this and 1 Jul 2017 (Rule 42(3), 43(2)).';

-- 2. Units kept to sell after completion
ALTER TABLE public.builder_units ADD COLUMN IF NOT EXISTS sell_after_completion boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.builder_units.sell_after_completion IS
  'A commercial unit the promoter keeps to sell after completion: its carpet is in E of Rules 42 / 43 from the start.';

-- 3. Dated carpet areas
CREATE TABLE IF NOT EXISTS public.builder_project_area_versions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id               uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  project_id              uuid NOT NULL REFERENCES public.builder_projects(id) ON DELETE CASCADE,
  effective_from          date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  residential_sqm         numeric NOT NULL DEFAULT 0 CHECK (residential_sqm >= 0),
  commercial_sqm          numeric NOT NULL DEFAULT 0 CHECK (commercial_sqm >= 0),
  retained_commercial_sqm numeric NOT NULL DEFAULT 0 CHECK (retained_commercial_sqm >= 0),
  reason                  text NOT NULL CHECK (length(btrim(reason)) >= 5),
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, effective_from),
  CHECK (retained_commercial_sqm <= commercial_sqm)
);
CREATE INDEX IF NOT EXISTS builder_project_area_versions_client_idx ON public.builder_project_area_versions (client_id);
COMMENT ON TABLE public.builder_project_area_versions IS
  'Carpet areas of a builder project from a month on (Rules 42 / 43 for para 5(b), per project). Insert / delete only, duty manage_builder_projects.';

ALTER TABLE public.builder_project_area_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS gst_session_staff_all ON public.builder_project_area_versions;
CREATE POLICY gst_session_staff_all ON public.builder_project_area_versions FOR ALL TO anon, authenticated
  USING ((SELECT public.gst_is_staff())) WITH CHECK ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.builder_project_area_versions;
CREATE POLICY staff_client_scope_guard ON public.builder_project_area_versions AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));
GRANT SELECT, INSERT, DELETE ON public.builder_project_area_versions TO anon, authenticated;
GRANT ALL ON public.builder_project_area_versions TO service_role;

CREATE OR REPLACE FUNCTION public.builder_project_area_versions_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'A carpet area version is never changed: add a new one from a later month, or delete it and add it again.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT client_id INTO v_client FROM public.builder_projects WHERE id = NEW.project_id;
    IF v_client IS NULL OR v_client <> NEW.client_id THEN
      RAISE EXCEPTION 'The project does not belong to this client.';
    END IF;
  END IF;
  IF NOT public.gst_internal_call() THEN
    IF TG_OP = 'DELETE' THEN
      PERFORM public.gst_require('manage_builder_projects', OLD.client_id);
    ELSE
      PERFORM public.gst_require('manage_builder_projects', NEW.client_id);
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.gst_session_user_id();
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS builder_project_area_versions_guard ON public.builder_project_area_versions;
CREATE TRIGGER builder_project_area_versions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.builder_project_area_versions
  FOR EACH ROW EXECUTE FUNCTION public.builder_project_area_versions_guard();

-- 4. Completion working: carpet reversal a filed GSTR-9 reported in 7E / 7H
ALTER TABLE public.builder_itc_reversal_years
  ADD COLUMN IF NOT EXISTS carpet_in_7e jsonb NOT NULL DEFAULT '{"i":0,"c":0,"s":0,"x":0}';
COMMENT ON COLUMN public.builder_itc_reversal_years.carpet_in_7e IS
  'Monthly carpet-area reversal (Rule 42 / 43) this year''s filed GSTR-9 showed in 7E or 7H: counted as already reversed, not as never-common credit.';

NOTIFY pgrst, 'reload schema';

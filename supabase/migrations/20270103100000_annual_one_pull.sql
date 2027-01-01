-- The one portal pull for GSTR-9 / 9C (docs/GSTR9_9C_WORKINGS.md §88): the record of each run, and last year's filed
-- return and its PDFs allowed where that year was never worked here.
--
-- Needs 20261226210000 and 20261231140000. Safe to run twice. Names no address, firm or row id.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Refused only while that year's own working is open here
-- ---------------------------------------------------------------------------
-- Until now the PDFs of a year with no working were refused too, so last year's return of a client who came to the firm
-- this year could never be saved. A year being worked (prepared, under review, verified) still waits for its lock.
CREATE OR REPLACE FUNCTION public.annual_filed_pull_refusal(p_client uuid, p_period text, p_return_type text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_y int;
  v_fy text;
  v_status text;
BEGIN
  IF p_return_type IS NULL OR p_return_type NOT IN ('GSTR9_PDF', 'GSTR9C_PDF', 'GSTR9_FILED') THEN
    RETURN NULL;
  END IF;
  IF p_client IS NULL OR p_period IS NULL OR p_period !~ '^03/[0-9]{4}$' THEN
    RETURN NULL;
  END IF;
  v_y := substr(p_period, 4)::int;
  v_fy := (v_y - 1)::text || '-' || right(v_y::text, 2);

  SELECT p.status INTO v_status
  FROM public.annual_return_periods p
  WHERE p.client_id = p_client AND p.financial_year = v_fy
  ORDER BY (p.status = 'locked') DESC
  LIMIT 1;

  IF COALESCE(v_status, 'not_started') IN ('locked', 'not_started') THEN
    RETURN NULL;
  END IF;

  RETURN 'GSTR-9 / 9C of FY ' || v_fy || ': the working is not reviewed and locked. '
    || 'Lock the working first; the filed return and its PDF are pulled only after that.';
END;
$$;
REVOKE ALL ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The record of each run
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_pull_runs (
  id             uuid PRIMARY KEY,
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  by_id          uuid,
  by_name        text,
  ext_version    text,
  items          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array' AND pg_column_size(items) < 400000),
  kept           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(kept) = 'array' AND pg_column_size(kept) < 400000),
  filled         integer NOT NULL DEFAULT 0 CHECK (filled >= 0)
);
COMMENT ON TABLE public.annual_pull_runs IS 'Each run of the one 9/9C portal pull: the result of every item and period, the typed figures it kept, how many it filled. Written only by annual_pull_run_save.';
CREATE INDEX IF NOT EXISTS annual_pull_runs_client_idx ON public.annual_pull_runs (client_id, financial_year, started_at DESC);

DO $do$
DECLARE
  g text := '((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))) AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))';
BEGIN
  ALTER TABLE public.annual_pull_runs ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.annual_pull_runs FROM anon, authenticated;
  GRANT SELECT ON public.annual_pull_runs TO anon, authenticated;
  GRANT ALL ON public.annual_pull_runs TO service_role;
  DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_pull_runs;
  CREATE POLICY gst_session_staff_read ON public.annual_pull_runs FOR SELECT TO anon, authenticated USING ((SELECT public.gst_is_staff()));
  DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_pull_runs;
  EXECUTE format('CREATE POLICY staff_client_scope_guard ON public.annual_pull_runs AS RESTRICTIVE FOR ALL TO public USING (%s) WITH CHECK (%s)', g, g);
END $do$;
SELECT public.live_attach('annual_pull_runs', 'annual');

-- The person and the times are the database's own; a run is rewritten only by who started it, and never once it is over.
CREATE OR REPLACE FUNCTION public.annual_pull_run_save(
  p_id uuid, p_client_id uuid, p_financial_year text, p_items jsonb, p_kept jsonb, p_filled integer, p_ext_version text, p_over boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text; v_n integer;
BEGIN
  PERFORM public.gst_require_not_phone();
  IF NOT public.gst_is_staff() OR public.gst_verified_actor() IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_PULL: a portal pull is recorded only for a signed-in staff member.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_id IS NULL OR p_client_id IS NULL OR NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_PULL: this client is not one of yours.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = public.gst_verified_actor() LIMIT 1;
  INSERT INTO public.annual_pull_runs AS r (id, client_id, financial_year, finished_at, by_id, by_name, ext_version, items, kept, filled)
  VALUES (p_id, p_client_id, p_financial_year, CASE WHEN p_over THEN now() END, public.gst_verified_actor(), COALESCE(v_name, 'Staff'),
          left(p_ext_version, 40), COALESCE(p_items, '[]'::jsonb), COALESCE(p_kept, '[]'::jsonb), GREATEST(COALESCE(p_filled, 0), 0))
  ON CONFLICT (id) DO UPDATE SET items = excluded.items, kept = excluded.kept, filled = excluded.filled, finished_at = excluded.finished_at
   WHERE r.client_id = excluded.client_id AND r.financial_year = excluded.financial_year AND r.by_id = excluded.by_id AND r.finished_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'ANNUAL_PULL: this pull is already recorded.' USING ERRCODE = 'P0001'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.annual_pull_run_save(uuid, uuid, text, jsonb, jsonb, integer, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_pull_run_save(uuid, uuid, text, jsonb, jsonb, integer, text, boolean) TO anon, authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

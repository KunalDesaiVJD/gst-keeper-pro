-- GSTR-9 / 9C: the filed return and its filed status are pulled only once the
-- working is Reviewed & locked (the firm, 16 Dec 2026).
--
-- The rows the 9/9C module pulls from the portal into gst_filed_returns:
--   GSTR9_STATUS / GSTR9C_STATUS  filed status (annual_status_pull, annual_pdf_pull)
--   GSTR9_PDF    / GSTR9C_PDF     filed PDFs   (annual_pdf_pull)
--   GSTR9_FILED                   the filed GSTR-9 (gstr9_pull), feeding 9C 5Q/7F/9Q/12E/14S
-- are refused for a client and FY whose working is not locked, whoever writes
-- them (app, extension, Helper, agent). GSTR9_CALC (the portal's system-computed
-- figures, needed to prepare the working) stays open.
--
-- One exception, for screens outside 9/9C (Builder ITC reversal, notice
-- evidence) that read the filed GSTR-9 of a year never prepared here:
-- GSTR9_FILED is allowed when the year has no working data at all (no
-- annual_return_docs row and no period past not_started). Status and PDF rows
-- always need the lock.
--
-- Internal calls (service role, pg_cron) and the SQL editor are not refused.
-- Safe to run twice.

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
  v_data boolean;
BEGIN
  IF p_return_type IS NULL OR p_return_type NOT IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_PDF', 'GSTR9C_PDF', 'GSTR9_FILED') THEN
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

  IF v_status = 'locked' THEN
    RETURN NULL;
  END IF;

  IF p_return_type = 'GSTR9_FILED' THEN
    v_data := COALESCE(v_status, 'not_started') <> 'not_started'
      OR EXISTS (SELECT 1 FROM public.annual_return_docs d WHERE d.client_id = p_client AND d.financial_year = v_fy);
    IF NOT v_data THEN
      RETURN NULL;
    END IF;
  END IF;

  RETURN 'GSTR-9 / 9C of FY ' || v_fy || ': the working is not reviewed and locked. '
    || 'Lock the working first; the filed return and its filed status are pulled only after that.';
END;
$$;

REVOKE ALL ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.gst_filed_returns_annual_lock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_why text;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.gst_internal_call() THEN
    RETURN NEW;
  END IF;
  IF NEW.return_type NOT IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_PDF', 'GSTR9C_PDF', 'GSTR9_FILED') THEN
    RETURN NEW;
  END IF;
  v_why := public.annual_filed_pull_refusal(NEW.client_id, NEW.period_month, NEW.return_type);
  IF v_why IS NOT NULL THEN
    RAISE EXCEPTION '%', v_why USING ERRCODE = 'P0001', HINT = 'annual_working_not_locked';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS gst_filed_returns_annual_lock_guard ON public.gst_filed_returns;
CREATE TRIGGER gst_filed_returns_annual_lock_guard
  BEFORE INSERT OR UPDATE ON public.gst_filed_returns
  FOR EACH ROW EXECUTE FUNCTION public.gst_filed_returns_annual_lock_guard();

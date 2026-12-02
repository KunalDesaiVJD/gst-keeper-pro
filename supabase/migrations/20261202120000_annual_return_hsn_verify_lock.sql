-- Annual Return: GSTR-9 Table 17 (HSN) is checked at Verify and Lock too
-- (Kunal, 2 Dec 2026: "I am still able to lock GSTR-9 without entering HSN").
--
-- 20261201100000 checked Table 17 only at Mark prepared, so a working
-- prepared before 1 Dec 2026 could still be verified and locked with Table 17
-- empty. Now Verify and Lock are refused, with the same message, unless
-- Table 17 is filled, every row with a value has a code, and its taxable
-- value equals 5N less 5F. The app checks first and stamps the figure in
-- selfcheck.hsnCheck; the database sums Table 17 itself.
-- Idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS); safe to run again.

BEGIN;

-- 1. The Table 17 check on its own, read by Mark prepared, Verify and Lock.
--    The figure it ties to (5N less 5F) is what the app stamped just before
--    the step (selfcheck.hsnCheck), else what Mark prepared sent
--    (selfcheck.submitted.hsn); Table 17 itself is summed here.
CREATE OR REPLACE FUNCTION public.annual_return_hsn_problem(p_client_id uuid, p_financial_year text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data jsonb;
  v_hsn jsonb;
  v_t17 jsonb;
  v_exp numeric;
  v_tol numeric;
  v_rows int := 0;
  v_blank int := 0;
  v_sum numeric := 0;
BEGIN
  SELECT data INTO v_data FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND doc_key = 'selfcheck';
  v_hsn := COALESCE(v_data -> 'hsnCheck', v_data -> 'submitted' -> 'hsn');
  IF v_hsn IS NULL OR jsonb_typeof(v_hsn) <> 'object' OR jsonb_typeof(v_hsn -> 'expected') <> 'number' THEN
    RETURN 'the GSTR-9 Table 17 (HSN) check is missing — reload the page (Ctrl Shift R) and try again.';
  END IF;
  v_exp := (v_hsn ->> 'expected')::numeric;
  v_tol := GREATEST(1, CASE WHEN jsonb_typeof(v_hsn -> 'tolerance') = 'number' THEN (v_hsn ->> 'tolerance')::numeric ELSE 1 END);
  SELECT data -> 't17' INTO v_t17 FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND doc_key = 'gstr9';
  IF v_t17 IS NOT NULL AND jsonb_typeof(v_t17) = 'array' THEN
    SELECT count(*),
           count(*) FILTER (WHERE btrim(COALESCE(r ->> 'hsn', '')) = ''),
           COALESCE(sum(CASE WHEN jsonb_typeof(r -> 'taxable') = 'number' THEN (r ->> 'taxable')::numeric ELSE 0 END), 0)
      INTO v_rows, v_blank, v_sum
      FROM jsonb_array_elements(v_t17) r
     WHERE jsonb_typeof(r) = 'object'
       AND EXISTS (
         SELECT 1 FROM unnest(ARRAY['taxable', 'igst', 'cgst', 'sgst', 'cess', 'qty']) f
          WHERE jsonb_typeof(r -> f) = 'number' AND abs((r ->> f)::numeric) > 0.004);
  END IF;
  IF abs(v_exp) > v_tol AND v_rows = 0 THEN
    RETURN 'GSTR-9 Table 17 (HSN summary of outward supplies) is empty; it must be filled for Rs ' || to_char(v_exp, 'FM999,999,999,990.00') || ' of outward supplies (5N less 5F).';
  END IF;
  IF v_blank > 0 THEN
    RETURN v_blank || ' GSTR-9 Table 17 row' || CASE WHEN v_blank = 1 THEN ' has' ELSE 's have' END || ' a value but no HSN / SAC code.';
  END IF;
  IF abs(v_sum - v_exp) > v_tol THEN
    RETURN 'GSTR-9 Table 17 taxable value Rs ' || to_char(v_sum, 'FM999,999,999,990.00') || ' does not match outward supplies Rs '
      || to_char(v_exp, 'FM999,999,999,990.00') || ' (5N less 5F): ' || CASE WHEN v_sum > v_exp THEN 'excess' ELSE 'short' END
      || ' by Rs ' || to_char(abs(v_sum - v_exp), 'FM999,999,999,990.00') || '.';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.annual_return_hsn_problem(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_hsn_problem(uuid, text) TO anon, authenticated;

-- 2. Mark prepared: the self-validation, now calling the check above.
CREATE OR REPLACE FUNCTION public.annual_return_selfcheck_problem(p_client_id uuid, p_financial_year text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Asked of every working (SELF_CHECK_CORE in selfCheck.ts).
  c_core constant text[] := ARRAY['books_agree', 'itc_ineligible', 'hsn'];
  -- Questions that take Yes or No only.
  c_no_na constant text[] := ARRAY['portal_fetched', 'books_agree', 'rcm_paid', 'late_fee', 'tax_paid', 'gstr9c_liability_paid', 'gstr9c_signatory'];
  v_data jsonb;
  v_sub jsonb;
  v_keys text[];
  v_key text;
  v_ans jsonb;
  v_missing text[] := ARRAY[]::text[];
  v_bad text[] := ARRAY[]::text[];
  v_hsn_problem text;
BEGIN
  SELECT data INTO v_data FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND doc_key = 'selfcheck';
  v_sub := v_data -> 'submitted';
  IF v_data IS NULL OR v_sub IS NULL OR jsonb_typeof(v_sub) <> 'object' THEN
    RETURN 'answer the self-validation before marking it prepared (reload the page if this app is out of date).';
  END IF;
  IF COALESCE((v_sub ->> 'open')::numeric, 1) <> 0 THEN
    RETURN 'a difference is still open — give it a reason (and a GSTR-9C difference its reasons in the form) first.';
  END IF;
  IF COALESCE((v_sub ->> 'jsonErrors')::numeric, 1) <> 0 THEN
    RETURN 'the GSTR-9C portal JSON still has errors — clear them on its Portal JSON tab first.';
  END IF;
  -- GSTR-9 Table 17 (HSN, outward): compulsory and tied to 5N less 5F (20261202120000).
  v_hsn_problem := public.annual_return_hsn_problem(p_client_id, p_financial_year);
  IF v_hsn_problem IS NOT NULL THEN
    RETURN v_hsn_problem;
  END IF;
  v_keys := c_core;
  IF jsonb_typeof(v_sub -> 'required') = 'array' THEN
    SELECT array_agg(DISTINCT k) INTO v_keys
      FROM (SELECT unnest(c_core) AS k UNION SELECT jsonb_array_elements_text(v_sub -> 'required')) x;
  END IF;
  FOREACH v_key IN ARRAY v_keys LOOP
    v_ans := v_data -> 'answers' -> v_key;
    IF v_ans IS NULL OR jsonb_typeof(v_ans) <> 'object' OR COALESCE(v_ans ->> 'answer', '') NOT IN ('yes', 'no', 'na') THEN
      v_missing := v_missing || v_key;
    ELSIF v_ans ->> 'answer' = 'na' AND v_key = ANY (c_no_na) THEN
      v_bad := v_bad || v_key;
    ELSIF v_ans ->> 'answer' = 'no' AND length(btrim(COALESCE(v_ans ->> 'note', ''))) < 5 THEN
      v_bad := v_bad || v_key;
    END IF;
  END LOOP;
  IF array_length(v_missing, 1) > 0 THEN
    RETURN array_length(v_missing, 1) || ' self-validation question' || CASE WHEN array_length(v_missing, 1) = 1 THEN ' is' ELSE 's are' END
      || ' not answered (' || array_to_string(v_missing, ', ') || ').';
  END IF;
  IF array_length(v_bad, 1) > 0 THEN
    RETURN 'answer ' || array_to_string(v_bad, ', ') || ' properly: a No needs a remark, and these questions take Yes or No.';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.annual_return_selfcheck_problem(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_selfcheck_problem(uuid, text) TO anon, authenticated;


-- 3. Verify and Lock: refused while Table 17 is missing or does not tie. A
--    trigger on the period row holds it whichever function sets the stage
--    (annual_return_signoff's verify, set_annual_return_status's lock).
CREATE OR REPLACE FUNCTION public.annual_return_periods_hsn_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_problem text;
BEGIN
  IF (NEW.verified_at IS NOT NULL AND OLD.verified_at IS DISTINCT FROM NEW.verified_at)
     OR (NEW.status = 'locked' AND OLD.status IS DISTINCT FROM 'locked') THEN
    v_problem := public.annual_return_hsn_problem(NEW.client_id, NEW.financial_year);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: %', v_problem USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS annual_return_periods_hsn_guard ON public.annual_return_periods;
CREATE TRIGGER annual_return_periods_hsn_guard
  BEFORE UPDATE OF verified_at, status ON public.annual_return_periods
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_periods_hsn_guard();

COMMIT;

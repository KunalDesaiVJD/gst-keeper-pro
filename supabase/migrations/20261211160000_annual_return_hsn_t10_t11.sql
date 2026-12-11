-- GSTR-9 Table 17 (HSN) ties to 5N − 5F + 10 − 11 (Kunal, 11 Dec 2026; §15 of
-- docs/GSTR9_9C_WORKINGS.md). Tables 10 and 11 are this FY's supplies declared or reduced
-- through amendments in the next FY: the books, and so an HSN summary filled from them, carry
-- them (SBL-UK FY 2025-26: Table 10 Rs 7,81,87,467 was the whole gap). The figure itself comes
-- from the app's stamp (selfcheck.hsnCheck), so only the wording changes here; the function is
-- 20261202120000's otherwise. Idempotent.

BEGIN;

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
    RETURN 'GSTR-9 Table 17 (HSN summary of outward supplies) is empty; it must be filled for Rs ' || to_char(v_exp, 'FM999,999,999,990.00') || ' of outward supplies (5N - 5F + 10 - 11).';
  END IF;
  IF v_blank > 0 THEN
    RETURN v_blank || ' GSTR-9 Table 17 row' || CASE WHEN v_blank = 1 THEN ' has' ELSE 's have' END || ' a value but no HSN / SAC code.';
  END IF;
  IF abs(v_sum - v_exp) > v_tol THEN
    RETURN 'GSTR-9 Table 17 taxable value Rs ' || to_char(v_sum, 'FM999,999,999,990.00') || ' does not match outward supplies Rs '
      || to_char(v_exp, 'FM999,999,999,990.00') || ' (5N - 5F + 10 - 11): ' || CASE WHEN v_sum > v_exp THEN 'excess' ELSE 'short' END
      || ' by Rs ' || to_char(abs(v_sum - v_exp), 'FM999,999,999,990.00') || '.';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.annual_return_hsn_problem(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_hsn_problem(uuid, text) TO anon, authenticated;

COMMIT;

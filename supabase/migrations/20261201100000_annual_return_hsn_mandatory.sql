-- Annual Return: GSTR-9 Table 17 (HSN summary of outward supplies) is
-- compulsory and must tie (Kunal, 1 Dec 2026).
--
-- "Keep this HSN of GSTR-9 as compulsory to have and the total taxable value
-- should be matching with proper logic, otherwise the error should be reported
-- to whoever is submitting for verification."
--
-- Mark prepared (submitting for verification) is refused unless Table 17 of
-- the working's `gstr9` doc
--   * has rows, whenever there are outward supplies to summarise;
--   * gives every row carrying a value an HSN / SAC code; and
--   * adds up, in taxable value, to 5N less 5F (outward supplies in Tables 4
--     and 5, less non-GST supplies), within the working's tolerance (at least
--     Rs 1). See src/lib/gstr9/hsnCheck.ts and section 15 of
--     docs/GSTR9_9C_WORKINGS.md for why that figure.
-- The app sends 5N less 5F with Mark prepared (selfcheck.submitted.hsn); the
-- database sums the Table 17 rows it holds itself, so a stale or edited page
-- cannot pass rows that do not tie. An app of before this change sends no
-- `hsn` and is told to reload.
--
-- This replaces annual_return_selfcheck_problem only (annual_return_signoff of
-- 20261125100000 calls it on 'prepare' and is unchanged); the questions and
-- the other checks are as in 20261126110000.
-- Idempotent (CREATE OR REPLACE); safe to run more than once.

BEGIN;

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
  -- GSTR-9 Table 17 (HSN, outward): compulsory and tied to 5N less 5F (1 Dec 2026).
  v_hsn := v_sub -> 'hsn';
  IF v_hsn IS NULL OR jsonb_typeof(v_hsn) <> 'object' OR jsonb_typeof(v_hsn -> 'expected') <> 'number' THEN
    RETURN 'the GSTR-9 Table 17 (HSN) check is missing — reload the page and mark it prepared again.';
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

COMMIT;

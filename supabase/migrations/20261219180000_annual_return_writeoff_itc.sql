-- GSTR-9 / 9C self-validation: ITC on kasar / vatav, discounts received and balances written off
-- (Kunal, 18 Dec 2026; src/lib/gstr9/writeOffItc.ts, selfCheck.ts, §21 of docs/GSTR9_9C_WORKINGS.md).
--
-- Mark prepared now also needs:
--  * the question itc_writeoff answered on every working, Yes or No only, and with a remark
--    whatever the answer (what the client does about kasar / vatav, discounts and write-offs);
--  * nothing open on ITC reco › Write-offs & discounts: submitted.writeoffOpen (ledgers found in
--    the books not yet decided, incomplete rows, Table 7A / 12 short of what the working says was
--    reversed). An app of before sends no writeoffOpen (taken as nil) but cannot answer the new
--    question, so it is refused with the reload message below.
-- Only annual_return_selfcheck_problem changes (the rest is as 20261202120000). The working's rows
-- live in the gstr9 doc (writeOffs), so no table. Safe to run twice.

CREATE OR REPLACE FUNCTION public.annual_return_selfcheck_problem(p_client_id uuid, p_financial_year text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Asked of every working (SELF_CHECK_CORE in selfCheck.ts).
  c_core constant text[] := ARRAY['books_agree', 'itc_ineligible', 'hsn', 'itc_writeoff'];
  -- Questions that take Yes or No only.
  c_no_na constant text[] := ARRAY['portal_fetched', 'books_agree', 'rcm_paid', 'late_fee', 'tax_paid', 'gstr9c_liability_paid', 'gstr9c_signatory', 'itc_writeoff'];
  -- Questions that need a remark whatever the answer.
  c_note constant text[] := ARRAY['itc_writeoff'];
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
  IF COALESCE((v_sub ->> 'writeoffOpen')::numeric, 0) <> 0 THEN
    RETURN 'ITC reco › Write-offs & discounts still has ledgers to decide or rows to complete — finish it first.';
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
    ELSIF (v_ans ->> 'answer' = 'no' OR v_key = ANY (c_note)) AND length(btrim(COALESCE(v_ans ->> 'note', ''))) < 5 THEN
      v_bad := v_bad || v_key;
    END IF;
  END LOOP;
  IF array_length(v_missing, 1) > 0 THEN
    RETURN array_length(v_missing, 1) || ' self-validation question' || CASE WHEN array_length(v_missing, 1) = 1 THEN ' is' ELSE 's are' END
      || ' not answered (' || array_to_string(v_missing, ', ') || '; reload the page if this app is out of date).';
  END IF;
  IF array_length(v_bad, 1) > 0 THEN
    RETURN 'answer ' || array_to_string(v_bad, ', ') || ' properly: a No needs a remark, these questions take Yes or No, and itc_writeoff needs a remark whatever the answer.';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.annual_return_selfcheck_problem(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_selfcheck_problem(uuid, text) TO anon, authenticated;

-- Annual Return: books vs portal must tie (Kunal, 11 Dec 2026).
--
-- Every books-vs-portal difference now closes only by tie or by a disposition
-- (src/lib/gstr9/bvpRule.ts). Where the hard block sits:
--   * a client filing GSTR-9C too: the GSTR-9C portal JSON (app); Verify and
--     Review & lock are never held, Table 17 included;
--   * a client filing GSTR-9 alone (no JSON in the app): Verify and Lock are
--     refused until everything ties: no open or untied line (a difference
--     with no disposition, or tax paid through DRC-03 not set off in
--     Payables) and Table 17 tied to 5N less 5F.
-- The app checks first and stamps selfcheck.tieCheck just before Verify and
-- Lock ({file9c, open, untied, hsnOk, at, by}); this trigger reads it. With no
-- stamp (an app of before this change) Table 17 is checked as before
-- (20261202120000).
-- Mark prepared is unchanged (annual_return_selfcheck_problem: no open line,
-- Table 17, the self-validation answers).
-- Idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS); safe to run again.

BEGIN;

CREATE OR REPLACE FUNCTION public.annual_return_periods_hsn_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_problem text;
  v_tie jsonb;
  v_open numeric;
  v_untied numeric;
BEGIN
  IF (NEW.verified_at IS NOT NULL AND OLD.verified_at IS DISTINCT FROM NEW.verified_at)
     OR (NEW.status = 'locked' AND OLD.status IS DISTINCT FROM 'locked') THEN
    SELECT data -> 'tieCheck' INTO v_tie FROM public.annual_return_docs
     WHERE client_id = NEW.client_id AND financial_year = NEW.financial_year AND doc_key = 'selfcheck';
    IF v_tie IS NOT NULL AND jsonb_typeof(v_tie) = 'object' AND jsonb_typeof(v_tie -> 'file9c') = 'boolean' THEN
      -- GSTR-9C too: held at its portal JSON, not here.
      IF (v_tie ->> 'file9c')::boolean THEN
        RETURN NEW;
      END IF;
      -- GSTR-9 alone: everything must tie before Verify and Lock.
      v_open := CASE WHEN jsonb_typeof(v_tie -> 'open') = 'number' THEN (v_tie ->> 'open')::numeric ELSE 1 END;
      v_untied := CASE WHEN jsonb_typeof(v_tie -> 'untied') = 'number' THEN (v_tie ->> 'untied')::numeric ELSE 1 END;
      IF v_open > 0 OR v_untied > 0 THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: % books-vs-portal difference(s) are not tied (no disposition, or tax paid through DRC-03 not set off in Payables); this client files GSTR-9 alone, so it cannot be verified or locked yet.',
          GREATEST(v_open, v_untied) USING ERRCODE = 'P0001';
      END IF;
    END IF;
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

-- Check: SELECT tgname FROM pg_trigger WHERE tgname = 'annual_return_periods_hsn_guard';
--        SELECT position('tieCheck' IN prosrc) > 0 FROM pg_proc WHERE proname = 'annual_return_periods_hsn_guard';

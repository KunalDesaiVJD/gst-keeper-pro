-- GSTR-9 / 9C: an ITC difference nobody has explained stops Verify and Review & lock of every client
-- (Kunal, 25 Dec 2026; docs/GSTR9_9C_WORKINGS.md section 34).
--
-- Until now a client filing GSTR-9C too was let through here and held only at its portal JSON. Its open ITC lines
-- (selfcheck.tieCheck.itcOpen, stamped by the app on the saved figures just before the step) now stop it as well.
-- A stamp without itcOpen comes from a page opened before this rule: it is asked to reload. The rest is unchanged:
-- Mark prepared already refuses any open line, and a GSTR-9-only client still waits for everything to tie.
-- Safe to run twice. Workings already verified or locked are not touched; only the next step is checked.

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
  v_itc numeric;
BEGIN
  IF (NEW.verified_at IS NOT NULL AND OLD.verified_at IS DISTINCT FROM NEW.verified_at)
     OR (NEW.status = 'locked' AND OLD.status IS DISTINCT FROM 'locked') THEN
    SELECT data -> 'tieCheck' INTO v_tie FROM public.annual_return_docs
     WHERE client_id = NEW.client_id AND financial_year = NEW.financial_year AND doc_key = 'selfcheck';
    IF v_tie IS NOT NULL AND jsonb_typeof(v_tie) = 'object' AND jsonb_typeof(v_tie -> 'file9c') = 'boolean' THEN
      -- GSTR-9C too: its ITC must be explained; everything else is held at its portal JSON, not here.
      IF (v_tie ->> 'file9c')::boolean THEN
        IF jsonb_typeof(v_tie -> 'itcOpen') IS DISTINCT FROM 'number' THEN
          RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: this page is older than the ITC difference check. Reload it and try again.'
            USING ERRCODE = 'P0001';
        END IF;
        v_itc := (v_tie ->> 'itcOpen')::numeric;
        IF v_itc > 0 THEN
          RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: % ITC difference(s) are not explained, so it cannot be verified or locked yet. See ITC reco.', v_itc
            USING ERRCODE = 'P0001';
        END IF;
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

-- Check: SELECT position('itcOpen' IN prosrc) > 0 FROM pg_proc WHERE proname = 'annual_return_periods_hsn_guard';

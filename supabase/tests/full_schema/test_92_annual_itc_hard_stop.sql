-- Verify and Review & lock wait for an unexplained ITC difference, a GSTR-9C client included (20261225160000).
-- The guard is read by itself on a copy of the period's columns, so no sign-off fixture is needed.
BEGIN;
CREATE TEMP TABLE guard_probe (LIKE public.annual_return_periods INCLUDING DEFAULTS);
CREATE TRIGGER g BEFORE UPDATE ON guard_probe FOR EACH ROW EXECUTE FUNCTION public.annual_return_periods_hsn_guard();
ALTER TABLE public.annual_return_docs DISABLE TRIGGER USER;
INSERT INTO guard_probe (client_id, financial_year, status) VALUES (t.id('cla'), '2019-20', 'in_progress');

CREATE FUNCTION pg_temp.try(p_tie jsonb, p_set text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2019-20';
  INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data)
  VALUES (t.id('cla'), '2019-20', 'selfcheck', jsonb_build_object('tieCheck', p_tie));
  EXECUTE 'UPDATE guard_probe SET ' || p_set;
  UPDATE guard_probe SET verified_at = NULL, status = 'in_progress';
  RETURN 'passed';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;

DO $$
DECLARE r text; s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['verified_at = now()', 'status = ''locked'''] LOOP
    r := pg_temp.try('{"file9c":true,"open":3,"untied":4,"itcOpen":1}', s);
    IF r NOT LIKE '%1 ITC difference(s) are not explained%' THEN RAISE EXCEPTION '9C with an open ITC line, %: %', s, r; END IF;
    r := pg_temp.try('{"file9c":true,"open":3,"untied":4,"itcOpen":0}', s);
    IF r <> 'passed' THEN RAISE EXCEPTION '9C with other lines open, %: %', s, r; END IF;
    r := pg_temp.try('{"file9c":true,"open":0,"untied":0}', s);
    IF r NOT LIKE '%Reload it%' THEN RAISE EXCEPTION '9C stamped by an old page, %: %', s, r; END IF;
    r := pg_temp.try('{"file9c":false,"open":1,"untied":1,"itcOpen":0}', s);
    IF r NOT LIKE '%not tied%' THEN RAISE EXCEPTION '9 alone, %: %', s, r; END IF;
  END LOOP;
END $$;
ROLLBACK;

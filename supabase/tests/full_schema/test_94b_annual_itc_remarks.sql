-- An ITC remark to be corrected is corrected, or kept with a reason, before Mark prepared (20261231120000).
BEGIN;
ALTER TABLE public.annual_return_docs DISABLE TRIGGER USER;
CREATE FUNCTION pg_temp.problem(p_itc jsonb, p_version integer DEFAULT 4) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.annual_return_docs WHERE client_id = t.id('cla') AND financial_year = '2019-20';
  INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data, version) VALUES
    (t.id('cla'), '2019-20', 'justifications', '{}', p_version),
    (t.id('cla'), '2019-20', 'selfcheck', jsonb_build_object(
      'submitted', jsonb_build_object('open', 0, 'jsonErrors', 0, 'hsn', '{"expected":0}'::jsonb) || CASE WHEN p_itc IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('itcRemarks', p_itc) END,
      'answers', '{"books_agree":{"answer":"yes"},"itc_ineligible":{"answer":"yes"},"hsn":{"answer":"yes"},"itc_writeoff":{"answer":"no","note":"No write-offs"}}'::jsonb), 9);
  RETURN COALESCE(public.annual_return_selfcheck_problem(t.id('cla'), '2019-20'), 'passes');
END $$;
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('never checked', NULL::jsonb, 4, '%checked first%'),
    ('no versions', '{"wrong":[]}', 4, '%checked first%'),
    ('nothing wrong', '{"wrong":[],"versions":{"justifications":4}}', 4, 'passes'),
    ('one unanswered', '{"wrong":[{"key":"dti.year","answer":""}],"versions":{"justifications":4}}', 4, '1 ITC remark is to be corrected%'),
    ('two, one too short', '{"wrong":[{"key":"a","answer":"Paid by the client on 3 December"},{"key":"b","answer":"   ok      "}],"versions":{"justifications":4}}', 4, '1 ITC remark is to be corrected%'),
    ('kept with a reason', '{"wrong":[{"key":"a","answer":"Paid by the client on 3 December"}],"versions":{"justifications":4}}', 4, 'passes'),
    ('a sheet changed since', '{"wrong":[],"versions":{"justifications":3}}', 4, '%changed after%'),
    ('a sheet it never saw', '{"wrong":[],"versions":{}}', 1, '%changed after%')
  ) v(name, itc, ver, want) LOOP
    IF pg_temp.problem(c.itc, c.ver) NOT LIKE c.want THEN RAISE EXCEPTION '%: %', c.name, pg_temp.problem(c.itc, c.ver); END IF;
  END LOOP;
END $$;
ROLLBACK;

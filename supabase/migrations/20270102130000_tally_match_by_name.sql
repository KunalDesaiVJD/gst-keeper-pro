-- Matching the Tally company by its name (Kunal, 1 Jan 2027; docs/GSTR9_9C_WORKINGS.md §82): where Tally holds
-- neither a GSTIN nor a PAN for the company, the same name is enough; a name that differs, or that two clients
-- share, needs a written reason. A company holding another GSTIN or another PAN is still refused.
--
-- Needs 20270102100000. Safe to run twice. Names no address, firm or row id.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.tally_company_matches DROP CONSTRAINT IF EXISTS tally_company_matches_matched_on_check;
ALTER TABLE public.tally_company_matches ADD CONSTRAINT tally_company_matches_matched_on_check CHECK (matched_on IN ('gstin', 'pan', 'name'));

-- "M/s. Rao & Co Pvt. Ltd. (2025-26)" and "RAO AND CO PRIVATE LIMITED" are one name. Tally adds the year or
-- "(from 1-Apr-25)" when a company is split or carried to a new year.
CREATE OR REPLACE FUNCTION public.tally_name_key(p_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE n text := lower(COALESCE(p_name, ''));
BEGIN
  n := regexp_replace(n, '^\s*(m/s\.?|messrs\.?)\s+', '');
  n := regexp_replace(n, '[-\s(\[]*\mfrom\s+\d{1,2}-[a-z]{3}-\d{2,4}.*$', '');
  n := regexp_replace(n, '[-\s(\[,]*(\m(f\.?\s?y\.?|a\.?\s?y\.?)\s*)?\m(20)?\d{2}\s*[-/]\s*(20)?\d{2}\M[\s)\]]*$', '');
  n := replace(n, '&', ' and ');
  n := regexp_replace(n, '\mpvt\M', 'private', 'g');
  n := regexp_replace(n, '\mltd\M', 'limited', 'g');
  RETURN regexp_replace(n, '[^[:alnum:]]+', '', 'g');
END $$;
REVOKE ALL ON FUNCTION public.tally_name_key(text) FROM PUBLIC, anon, authenticated;

-- same: this client's name and no other client's; shared: another client has it too; other: a different name.
CREATE OR REPLACE FUNCTION public.tally_name__fit(p_client_id uuid, p_name text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.tally_name_key(p_name) = '' OR public.tally_name_key(c.name) <> public.tally_name_key(p_name) THEN 'other'
              WHEN EXISTS (SELECT 1 FROM public.clients o WHERE o.id <> c.id AND public.tally_name_key(o.name) = public.tally_name_key(p_name)) THEN 'shared'
              ELSE 'same' END
    FROM public.clients c WHERE c.id = p_client_id;
$$;
REVOKE ALL ON FUNCTION public.tally_name__fit(uuid, text) FROM PUBLIC, anon, authenticated;

-- {name: same | shared | other}, for the list the person picks from.
CREATE OR REPLACE FUNCTION public.tally_company_names(p_client_id uuid, p_names text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.annual_books__allow('match_tally_company', p_client_id);
  RETURN (SELECT COALESCE(jsonb_object_agg(n, public.tally_name__fit(p_client_id, n)), '{}'::jsonb) FROM (SELECT DISTINCT n FROM unnest(p_names[1:50]) n WHERE n IS NOT NULL) x);
END $$;
REVOKE ALL ON FUNCTION public.tally_company_names(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tally_company_names(uuid, text[]) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tally_company_match(
  p_client_id uuid, p_company_guid text, p_company_name text, p_gstins text[], p_pan text, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by    text := public.annual_books__allow('match_tally_company', p_client_id);
  v_said  boolean := length(btrim(COALESCE(p_reason, ''))) >= 10;
  v_gstin text;
  v_fit   text;
  v_on    text;
  v_id    uuid;
BEGIN
  SELECT upper(btrim(gstin)) INTO v_gstin FROM public.clients WHERE id = p_client_id;
  IF COALESCE(v_gstin, '') = '' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: this client has no GSTIN in GST Keeper.' USING ERRCODE = 'P0001'; END IF;
  IF cardinality(COALESCE(p_gstins, '{}')) > 0 THEN
    IF NOT (v_gstin = ANY (SELECT upper(btrim(g)) FROM unnest(p_gstins) g)) THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: this Tally company is of GSTIN %, not %. Open the right company.', array_to_string(p_gstins, ', '), v_gstin USING ERRCODE = 'P0001';
    END IF;
    v_on := 'gstin';
  ELSIF btrim(COALESCE(p_pan, '')) <> '' THEN
    IF upper(btrim(p_pan)) <> substr(v_gstin, 3, 10) THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: this Tally company is of PAN %, not this client''s. Open the right company.', upper(btrim(p_pan)) USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_said AND public.tally_name__fit(p_client_id, p_company_name) <> 'same' THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: Tally holds no GSTIN for this company, only the PAN. Say how you know it is this client (at least 10 characters).' USING ERRCODE = 'P0001';
    END IF;
    v_on := 'pan';
  ELSE
    v_fit := public.tally_name__fit(p_client_id, p_company_name);
    IF v_fit <> 'same' AND NOT v_said THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: %. Say how you know it is this client (at least 10 characters).',
        CASE v_fit WHEN 'shared' THEN 'another client has the same name, and Tally holds no GSTIN or PAN to tell them apart' ELSE 'the company name in Tally is not this client''s name, and Tally holds no GSTIN or PAN' END USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM public.tally_company_matches WHERE company_guid = btrim(p_company_guid) AND client_id <> p_client_id AND removed_at IS NULL) THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: this Tally company is already matched with another client.' USING ERRCODE = 'P0001';
    END IF;
    v_on := 'name';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_match:' || p_client_id::text, 0));
  UPDATE public.tally_company_matches SET removed_at = now(), removed_by_name = v_by WHERE client_id = p_client_id AND removed_at IS NULL;
  INSERT INTO public.tally_company_matches (client_id, company_guid, company_name, gstin, matched_on, reason, matched_by, matched_by_name)
  VALUES (p_client_id, btrim(p_company_guid), btrim(p_company_name), v_gstin, v_on, NULLIF(btrim(COALESCE(p_reason, '')), ''), public.gst_verified_actor(), v_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- White-label Phase 1 (14 Dec 2026): the firm's name, logo and e-mail details
-- come from one place, firm_profile, which the Firm Admin edits in
-- Settings > Firm profile. Read docs/WHITE_LABEL.md (Phase 1) first.
--
-- 1. firm_profile gains the branding columns: short name, website, the logo
--    (a data URL with its pixel size, so every export keeps its proportions),
--    a square icon, the firm's own e-mail domains and the product name shown
--    on screens. A database without a row gets a placeholder the Firm Admin
--    replaces (a new firm's copy).
-- 2. firm_profile_log: every save, who and what changed (private).
-- 3. firm_profile_save(token, patch): the one way to change it, Firm Admin only.
-- 4. firm_name() / firm_short_name() / firm_email() / firm_email_domains() for
--    SQL, and every function that named V. J. Desai & Co. or vjdesai.com reads
--    them instead.
-- Idempotent. On the firm's own database the values do not change: the data fix
-- supabase/data-fixes/20261214100100_vjdesai_branding.sql fills its short name,
-- domains and logo.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.firm_profile
  ADD COLUMN IF NOT EXISTS short_name    text,
  ADD COLUMN IF NOT EXISTS website       text,
  ADD COLUMN IF NOT EXISTS product_name  text NOT NULL DEFAULT 'GST Keeper',
  ADD COLUMN IF NOT EXISTS logo_data     text,
  ADD COLUMN IF NOT EXISTS logo_width    integer,
  ADD COLUMN IF NOT EXISTS logo_height   integer,
  ADD COLUMN IF NOT EXISTS icon_data     text,
  ADD COLUMN IF NOT EXISTS email_domains text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'firm_profile_logo_ok') THEN
    ALTER TABLE public.firm_profile ADD CONSTRAINT firm_profile_logo_ok CHECK (
      (logo_data IS NULL OR (logo_data ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' AND length(logo_data) <= 700000
                             AND logo_width BETWEEN 1 AND 6000 AND logo_height BETWEEN 1 AND 6000))
      AND (icon_data IS NULL OR (icon_data ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' AND length(icon_data) <= 200000)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'firm_profile_domains_ok') THEN
    ALTER TABLE public.firm_profile ADD CONSTRAINT firm_profile_domains_ok CHECK (
      array_to_string(email_domains, ',') ~ '^([a-z0-9-]+(\.[a-z0-9-]+)+(,[a-z0-9-]+(\.[a-z0-9-]+)+)*)?$');
  END IF;
END $$;

COMMENT ON TABLE public.firm_profile IS
  'The firm''s own details and branding, kept once: name, FRN, address, partner, grievance officer, logo, e-mail domains. Read by every screen, export and e-mail; changed only by firm_profile_save (Firm Admin). docs/WHITE_LABEL.md.';

-- A new firm's copy: a placeholder the Firm Admin replaces on first sign-in.
INSERT INTO public.firm_profile (id, name, frn, address, city, email, partner_name, partner_membership_no, updated_by)
VALUES (true, 'Your firm name', 'FRN', 'Firm address', 'City', 'office@example.com', 'Partner name', 'Membership no.',
        'placeholder (20261214100000)')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.firm_profile_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid,
  user_name   text,
  changed     text[] NOT NULL,
  before      jsonb NOT NULL,
  after       jsonb NOT NULL
);
COMMENT ON TABLE public.firm_profile_log IS 'Every save of firm_profile (logo bytes left out). Private: read through firm_profile_history.';
ALTER TABLE public.firm_profile_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.firm_profile_log FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The one door
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.firm_profile_save(p_token text, p_patch jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s        public.auth_sessions := public.auth_session_of(p_token);
  v_old    public.firm_profile;
  v_new    public.firm_profile;
  v_key    text;
  v_keys   text[] := ARRAY['name','short_name','designation','frn','address','city','email','phone','website',
                           'partner_name','partner_membership_no','grievance_name','grievance_email','product_name',
                           'logo_data','logo_width','logo_height','icon_data','email_domains'];
  v_req    text[] := ARRAY['name','designation','frn','address','city','email','partner_name','partner_membership_no','product_name'];
  v_changed text[] := '{}';
  v_who    text;
  v_strip  text[] := ARRAY['logo_data','icon_data'];
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.user_kind <> 'staff' OR COALESCE(public.staff_level_of(s.user_id), '') <> 'firm_admin' THEN
    RAISE EXCEPTION 'Only the Firm Admin changes the firm profile.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Nothing to save.' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_patch) LOOP
    IF NOT v_key = ANY (v_keys) THEN
      RAISE EXCEPTION 'The firm profile has no field "%".', v_key USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  SELECT * INTO v_old FROM public.firm_profile WHERE id FOR UPDATE;
  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'This database has no firm profile row.' USING ERRCODE = 'no_data_found';
  END IF;

  -- Text fields trimmed; an empty optional field becomes NULL.
  v_new := jsonb_populate_record(v_old, (
    SELECT COALESCE(jsonb_object_agg(k, CASE
             WHEN jsonb_typeof(v) = 'string' AND k NOT IN ('logo_data', 'icon_data')
               THEN COALESCE(to_jsonb(NULLIF(btrim(v #>> '{}'), '')), 'null'::jsonb)
             WHEN k = 'email_domains' AND jsonb_typeof(v) = 'array'
               THEN (SELECT COALESCE(jsonb_agg(DISTINCT lower(btrim(d #>> '{}'))) FILTER (WHERE btrim(d #>> '{}') <> ''), '[]'::jsonb)
                       FROM jsonb_array_elements(v) d)
             ELSE v END), '{}'::jsonb)
      FROM jsonb_each(p_patch) AS e(k, v)));

  FOREACH v_key IN ARRAY v_req LOOP
    IF COALESCE(btrim(to_jsonb(v_new) ->> v_key), '') = '' THEN
      RAISE EXCEPTION 'Fill in %: it is printed on every working paper.', replace(v_key, '_', ' ') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF v_new.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'The firm e-mail does not look like an e-mail address.' USING ERRCODE = 'check_violation';
  END IF;
  IF (v_new.logo_data IS NULL) <> (v_new.logo_width IS NULL) THEN
    RAISE EXCEPTION 'A logo needs its width and height.' USING ERRCODE = 'check_violation';
  END IF;

  FOREACH v_key IN ARRAY v_keys LOOP
    IF (to_jsonb(v_old) -> v_key) IS DISTINCT FROM (to_jsonb(v_new) -> v_key) THEN
      v_changed := v_changed || v_key;
    END IF;
  END LOOP;
  IF cardinality(v_changed) = 0 THEN
    RETURN jsonb_build_object('changed', '[]'::jsonb);
  END IF;

  SELECT NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), '') INTO v_who
    FROM public.profiles WHERE user_id = s.user_id;
  v_new.updated_at := now();
  v_new.updated_by := COALESCE(v_who, 'Firm Admin');

  UPDATE public.firm_profile SET
    name = v_new.name, short_name = v_new.short_name, designation = v_new.designation, frn = v_new.frn,
    address = v_new.address, city = v_new.city, email = v_new.email, phone = v_new.phone, website = v_new.website,
    partner_name = v_new.partner_name, partner_membership_no = v_new.partner_membership_no,
    grievance_name = v_new.grievance_name, grievance_email = v_new.grievance_email, product_name = v_new.product_name,
    logo_data = v_new.logo_data, logo_width = v_new.logo_width, logo_height = v_new.logo_height,
    icon_data = v_new.icon_data, email_domains = v_new.email_domains,
    updated_at = v_new.updated_at, updated_by = v_new.updated_by
  WHERE id;

  INSERT INTO public.firm_profile_log (user_id, user_name, changed, before, after)
  VALUES (s.user_id, v_new.updated_by, v_changed,
          to_jsonb(v_old) - v_strip || jsonb_build_object('logo_set', v_old.logo_data IS NOT NULL, 'icon_set', v_old.icon_data IS NOT NULL),
          to_jsonb(v_new) - v_strip || jsonb_build_object('logo_set', v_new.logo_data IS NOT NULL, 'icon_set', v_new.icon_data IS NOT NULL));

  RETURN jsonb_build_object('changed', to_jsonb(v_changed), 'updated_at', v_new.updated_at);
END $$;
REVOKE ALL ON FUNCTION public.firm_profile_save(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.firm_profile_save(text, jsonb) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.firm_profile_history(p_token text, p_limit int DEFAULT 50)
RETURNS SETOF public.firm_profile_log
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.auth_sessions := public.auth_session_of(p_token);
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL OR s.user_kind <> 'staff'
     OR COALESCE(public.staff_level_of(s.user_id), '') NOT IN ('firm_admin', 'gst_manager') THEN
    RAISE EXCEPTION 'Only the Firm Admin or a GST Manager sees the firm profile history.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT * FROM public.firm_profile_log ORDER BY at DESC LIMIT LEAST(GREATEST(p_limit, 1), 500);
END $$;
REVOKE ALL ON FUNCTION public.firm_profile_history(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.firm_profile_history(text, int) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Firm details for SQL, and every function that named the firm
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.firm_name() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT name FROM public.firm_profile WHERE id), 'Your firm')
$$;
CREATE OR REPLACE FUNCTION public.firm_short_name() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT COALESCE(short_name, name) FROM public.firm_profile WHERE id), 'Your firm')
$$;
CREATE OR REPLACE FUNCTION public.firm_email() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (SELECT email FROM public.firm_profile WHERE id)
$$;
CREATE OR REPLACE FUNCTION public.firm_email_domains() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(NULLIF((SELECT email_domains FROM public.firm_profile WHERE id), '{}'),
                  ARRAY[split_part((SELECT lower(email) FROM public.firm_profile WHERE id), '@', 2)])
$$;
GRANT EXECUTE ON FUNCTION public.firm_name(), public.firm_short_name(), public.firm_email(), public.firm_email_domains() TO anon, authenticated;

DO $rewrite$
DECLARE
  r   record;
  def text;
  n   int := 0;
BEGIN
  FOR r IN
    SELECT p.oid
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public' AND p.prokind IN ('f', 'p')
       AND p.proname NOT LIKE 'firm\_%'
       AND (p.prosrc LIKE '%V. J. Desai & Co.%' OR p.prosrc LIKE '%vjdesai.com%')
  LOOP
    def := pg_get_functiondef(r.oid);
    def := replace(def, '''V. J. Desai & Co. (GST Team)''', '(public.firm_short_name() || '' (GST Team)'')');
    def := replace(def, '''V. J. Desai & Co. LLP''', 'public.firm_name()');
    def := replace(def, '''gst@vjdesai.com''', 'public.firm_email()');
    -- A RAISE message is a format string, so the address goes in as its % argument.
    def := regexp_replace(def, '(RAISE EXCEPTION ''[^'']*)gst@vjdesai\.com\.''', '\1%.'', public.firm_email()', 'gi');
    def := replace(def, 'gst@vjdesai.com.''', ''' || public.firm_email() || ''.''');
    def := replace(def, 'split_part(lower(btrim(COALESCE(p, ''''))), ''@'', 2) = ''vjdesai.com''',
                        'split_part(lower(btrim(COALESCE(p, ''''))), ''@'', 2) = ANY (public.firm_email_domains())');
    def := replace(def, 'split_part(lower(btrim(COALESCE(p, ''''))), ''@'', 2) LIKE ''%.vjdesai.com''',
                        'EXISTS (SELECT 1 FROM unnest(public.firm_email_domains()) d WHERE split_part(lower(btrim(COALESCE(p, ''''))), ''@'', 2) LIKE ''%.'' || d)');
    EXECUTE def;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'firm branding: % function(s) rewritten', n;
END
$rewrite$;

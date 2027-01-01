-- GSTR-9 / 9C: supporting papers (Kunal, 1 Jan 2027; docs/GSTR9_9C_WORKINGS.md section 83, src/lib/gstr9/papers/).
--
--  1. annual_papers: one uploaded file of a client and FY, whether it was read, in part or not, and why;
--     annual_paper_parts: what was read of it, sheet by sheet or page by page.
--  2. Private bucket annual-return-papers: staff put a file in, for a client of theirs; opened only through
--     doc-open (/d/<id>), which checks who asks.
--  3. The DRC-03 / GSTR-3B copies (annual-return-evidence) leave public storage: their links already go through
--     doc-open, so only a bare storage address stops opening.
--
-- Nothing here changes a working. Safe to run twice. Names no address, firm or row id.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.live_attach(text, text)') IS NULL OR to_regprocedure('public.doc_link_resolve(text)') IS NULL
     OR to_regprocedure('public.gst_can(text, uuid)') IS NULL OR NOT EXISTS (SELECT 1 FROM public.gst_duties WHERE key = 'read_tally_books') THEN
    RAISE EXCEPTION 'Run 20270102100000_annual_books_tally.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_papers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year  text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  path            text NOT NULL UNIQUE,
  size            bigint NOT NULL CHECK (size >= 0),
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  from_zip        text,
  status          text NOT NULL CHECK (status IN ('read', 'part', 'not_read')),
  reason          text,
  missed          text[] NOT NULL DEFAULT '{}',
  scan_pages      integer[] NOT NULL DEFAULT '{}',
  gstins          text[] NOT NULL DEFAULT '{}',
  paper_type      text,
  type_by         text,
  parts           integer NOT NULL DEFAULT 0,
  parts_saved     integer NOT NULL DEFAULT 0,
  uploaded_by     uuid,
  uploaded_by_name text,
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_by_name text
);
CREATE UNIQUE INDEX IF NOT EXISTS annual_papers_once ON public.annual_papers (client_id, financial_year, sha256) WHERE removed_at IS NULL;
COMMENT ON TABLE public.annual_papers IS 'Supporting papers of a GSTR-9 / 9C working. Written only by annual_paper_add / _add_parts / _set_type / _remove.';
ALTER TABLE public.annual_papers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_papers FROM anon, authenticated;
GRANT SELECT ON public.annual_papers TO anon, authenticated;
GRANT ALL ON public.annual_papers TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_papers;
CREATE POLICY gst_session_staff_read ON public.annual_papers FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_papers;
CREATE POLICY staff_client_scope_guard ON public.annual_papers AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));
SELECT public.live_attach('annual_papers', 'annual');

CREATE TABLE IF NOT EXISTS public.annual_paper_parts (
  paper_id   uuid NOT NULL REFERENCES public.annual_papers(id) ON DELETE CASCADE,
  client_id  uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  seq        integer NOT NULL CHECK (seq >= 0),
  part       jsonb NOT NULL CHECK (jsonb_typeof(part) = 'object'),
  PRIMARY KEY (paper_id, seq)
);
COMMENT ON TABLE public.annual_paper_parts IS 'What was read of a paper: {title, kind table|text, rows or text}, in the paper''s order.';
ALTER TABLE public.annual_paper_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_paper_parts FROM anon, authenticated;
GRANT SELECT ON public.annual_paper_parts TO anon, authenticated;
GRANT ALL ON public.annual_paper_parts TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_paper_parts;
CREATE POLICY gst_session_staff_read ON public.annual_paper_parts FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_paper_parts;
CREATE POLICY staff_client_scope_guard ON public.annual_paper_parts AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));

-- ---------------------------------------------------------------------------
-- 2. Writing
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_papers__allow(p_client_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  IF NOT public.gst_is_staff() OR public.gst_verified_actor() IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_PAPERS: only signed-in staff keep supporting papers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_client_id IS NULL OR NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_PAPERS: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = public.gst_verified_actor() LIMIT 1;
  RETURN COALESCE(v_name, 'Staff');
END $$;
REVOKE ALL ON FUNCTION public.annual_papers__allow(uuid) FROM PUBLIC, anon, authenticated;

-- One file, already in the bucket. The same file twice is refused, with the name it is kept under.
CREATE OR REPLACE FUNCTION public.annual_paper_add(p_client_id uuid, p_financial_year text, p_paper jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by   text := public.annual_papers__allow(p_client_id);
  v_path text := p_paper->>'path';
  v_old  text;
  v_id   uuid;
BEGIN
  IF COALESCE(v_path, '') NOT LIKE p_client_id::text || '/' || p_financial_year || '/%'
     OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'annual-return-papers' AND o.name = v_path) THEN
    RAISE EXCEPTION 'ANNUAL_PAPERS: the file is not in this client''s papers.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('annual_papers:' || p_client_id::text || ':' || p_financial_year, 0));
  SELECT name INTO v_old FROM public.annual_papers
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND sha256 = p_paper->>'sha256' AND removed_at IS NULL;
  IF v_old IS NOT NULL THEN RAISE EXCEPTION 'ANNUAL_PAPERS: the same file is already here as "%".', v_old USING ERRCODE = 'P0001'; END IF;
  INSERT INTO public.annual_papers (client_id, financial_year, name, path, size, sha256, from_zip, status, reason, missed, scan_pages, gstins, paper_type, parts, uploaded_by, uploaded_by_name)
  VALUES (p_client_id, p_financial_year, left(btrim(p_paper->>'name'), 300), v_path, (p_paper->>'size')::bigint, p_paper->>'sha256', NULLIF(p_paper->>'from_zip', ''),
          p_paper->>'status', NULLIF(p_paper->>'reason', ''),
          ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_paper->'missed', '[]'))), ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_paper->'scan_pages', '[]'))::int),
          ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_paper->'gstins', '[]'))), NULLIF(p_paper->>'type', ''), COALESCE((p_paper->>'parts')::int, 0),
          public.gst_verified_actor(), v_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.annual_paper_add_parts(p_paper_id uuid, p_from integer, p_parts jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_papers; n integer;
BEGIN
  SELECT * INTO r FROM public.annual_papers WHERE id = p_paper_id FOR UPDATE;
  PERFORM public.annual_papers__allow(r.client_id);
  IF r.removed_at IS NOT NULL OR r.uploaded_by IS DISTINCT FROM public.gst_verified_actor() OR p_from <> r.parts_saved OR p_from + jsonb_array_length(p_parts) > r.parts THEN
    RAISE EXCEPTION 'ANNUAL_PAPERS: this paper is already saved.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.annual_paper_parts (paper_id, client_id, seq, part)
  SELECT r.id, r.client_id, p_from + (x.n - 1)::int, x.v FROM jsonb_array_elements(p_parts) WITH ORDINALITY x(v, n);
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.annual_papers SET parts_saved = parts_saved + n WHERE id = r.id;
  RETURN p_from + n;
END $$;

CREATE OR REPLACE FUNCTION public.annual_paper_set_type(p_paper_id uuid, p_type text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_papers; v_by text;
BEGIN
  SELECT * INTO r FROM public.annual_papers WHERE id = p_paper_id FOR UPDATE;
  v_by := public.annual_papers__allow(r.client_id);
  IF r.removed_at IS NOT NULL OR p_type !~ '^[a-z_]{2,40}$' THEN RAISE EXCEPTION 'ANNUAL_PAPERS: this paper is no longer here.' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.annual_papers SET paper_type = p_type, type_by = v_by WHERE id = r.id;
END $$;

-- Taken off the list by whoever added it, or a person who may prepare from the books. The file and who removed it stay.
CREATE OR REPLACE FUNCTION public.annual_paper_remove(p_paper_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_papers; v_by text;
BEGIN
  SELECT * INTO r FROM public.annual_papers WHERE id = p_paper_id FOR UPDATE;
  v_by := public.annual_papers__allow(r.client_id);
  IF r.uploaded_by IS DISTINCT FROM public.gst_verified_actor() AND NOT public.gst_can('read_tally_books', r.client_id) THEN
    RAISE EXCEPTION 'ANNUAL_PAPERS: % added this paper. Only they, or a person with the duty "Read Tally and prepare 9/9C", may remove it.', COALESCE(r.uploaded_by_name, 'Someone else') USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.annual_papers SET removed_at = now(), removed_by_name = v_by WHERE id = r.id AND removed_at IS NULL;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['annual_paper_add(uuid, text, jsonb)', 'annual_paper_add_parts(uuid, integer, jsonb)', 'annual_paper_set_type(uuid, text)', 'annual_paper_remove(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Storage
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit) VALUES ('annual-return-papers', 'annual-return-papers', false, 52428800)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit;
UPDATE storage.buckets SET public = false WHERE id = 'annual-return-evidence' AND public;

-- CASE, so a file of another bucket is never read as a client's id.
DROP POLICY IF EXISTS gst_annual_return_papers_insert ON storage.objects;
CREATE POLICY gst_annual_return_papers_insert ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (CASE WHEN bucket_id = 'annual-return-papers' AND name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/\d{4}-\d{2}/[^/]+$'
                   THEN (SELECT public.gst_is_staff()) AND public.gst_client_in_scope(split_part(name, '/', 1)::uuid) ELSE false END);

CREATE OR REPLACE FUNCTION public.doc_link_resolve(p_id text)
RETURNS TABLE (bucket text, name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_id IS NULL OR p_id !~ '^[A-Za-z0-9_-]{12}$' THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.bucket, l.name FROM public.doc_links l WHERE l.id = p_id;
  IF FOUND THEN
    RETURN;
  END IF;
  INSERT INTO public.doc_links (id, bucket, name)
  SELECT public.doc_link_id(o.bucket_id, o.name), o.bucket_id, o.name
    FROM storage.objects o
   WHERE o.bucket_id IN ('return-pdfs', 'annual-return-evidence', 'annual-return-papers', 'chat-attachments')
     AND o.name IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.doc_links l WHERE l.bucket = o.bucket_id AND l.name = o.name)
  ON CONFLICT DO NOTHING;
  RETURN QUERY SELECT l.bucket, l.name FROM public.doc_links l WHERE l.id = p_id;
END;
$$;
REVOKE ALL ON FUNCTION public.doc_link_resolve(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.doc_link_resolve(text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

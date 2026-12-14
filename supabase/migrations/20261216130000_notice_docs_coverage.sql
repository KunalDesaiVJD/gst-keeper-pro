-- Notices & Litigation: documents nobody read (13 December 2026, Phase 6;
-- docs/NOTICES_LITIGATION_POSITIONS.md §44). Found on live: 16 case documents
-- skipped as too long and never queued again, 3 failed when the Claude CLI
-- gateway answered HTTP 500, case folder items listed by the portal with no
-- file stored whose case had nothing at all to read, 450-odd outcome papers
-- (a reply accepted, proceedings dropped, a refund sanctioned, an appeal
-- acknowledged, a registration granted or amended, an LUT approved) never read
-- because their type needs no reply, and readings put into 'conflict' for a
-- person over "73" against "73(5)" or a space in an address.
--
--   1. A document is no longer left for good as too long. A long scan was
--      skipped only on the Claude CLI path, which reads text; the Claude API
--      reads a long one by its first and last pages (notice-ai 1.5.0+, subsetPdf).
--      ai_sync queues again, by rule, every document skipped or failed as too
--      long, or failed because the CLI gateway was down, that finished before
--      the Claude API key was saved (the reader changed since). Once here, the
--      same rule for every such row; a file failed as not a PDF is queued again
--      only when storage holds a PDF stored after the failure (the 3 on live
--      are photos stored under a .pdf name: notice-ai now says so). A person's
--      "Read" (ai_documents_request) also takes a document skipped as too long.
--   2. A case folder item the portal lists with no file stored, in a case with
--      no file to read at all, is read by its portal record (the item's fields
--      as text, source_ref 'record:<item>', context.portal_record), registered
--      by ai_documents_register_item_record from the folder trigger and ai_sync
--      (so an item arriving before its case's files, or never with one, is not
--      missed). A NIL refund application's record holds nothing to read and is
--      left. When the item's file is stored later a queued record reading is
--      cancelled.
--   3. Outcome papers are read lightly (notice_type_settings.read_outcome:
--      ACCEPTED, DROPPED, PMT-03, APL-02, RFD-04, REG-06, REG-15, LUT-APPROVED;
--      never GSTR-3A): what was decided, its date, its amount and the paper it
--      closes, in the reading's summary that the case timeline shows
--      (notice-ai's outcome prompt; no issues, no demand, no date to act by).
--      notice_read_auto and ai_sync's backfill take them whatever their auto
--      close and response need, for clients whose notices the firm handles;
--      here those not yet read are queued once (priority 20, after the rest).
--   4. A reading is no conflict with the notice over a section read more
--      specifically ("73" held, "73(5)" read: the more specific one is kept),
--      nor over case, spacing, punctuation, "am" / "pm" after a time or a
--      value cut short in a text field (hearing note, issuing officer, DIN).
--      Readings left in 'conflict' are looked at again by the new rule here.
--
-- Idempotent: functions are replaced in place (signatures and grants kept),
-- the column is added if missing, and every data step is guarded so a second
-- run finds nothing to do. Names no row by its id and no address. Safe to run
-- twice in the SQL editor. Apply after notice-ai with the outcome prompt is
-- deployed (Edge Functions deploy from main), or the first outcome readings
-- are read as notices (harmless: their issues and demand would be looked at by
-- a person, and the reading is redone by Read the PDF).

-- ── 3. Outcome papers: which notice types are read as outcomes ─────────────
ALTER TABLE public.notice_type_settings ADD COLUMN IF NOT EXISTS read_outcome boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.notice_type_settings.read_outcome IS
  'Read as an outcome paper (what was decided, its date, amount and the paper it closes), though the type needs no reply; never for a hidden type (20261216130000, §44).';
UPDATE public.notice_type_settings SET read_outcome = true
 WHERE form_code IN ('ACCEPTED', 'DROPPED', 'PMT-03', 'APL-02', 'RFD-04', 'REG-06', 'REG-15', 'LUT-APPROVED')
   AND NOT read_outcome AND NOT hidden;

CREATE OR REPLACE FUNCTION public.notice_read_as_outcome(p_form_code text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT s.read_outcome AND NOT s.hidden FROM public.notice_type_settings s WHERE s.form_code = p_form_code), false)
$$;
COMMENT ON FUNCTION public.notice_read_as_outcome(text) IS
  'Whether a notice of this form is read as an outcome paper (notice_type_settings.read_outcome, never a hidden type such as GSTR-3A) (20261216130000).';

-- notice_read_auto as on live (20261008110000), with: an outcome paper reads
-- itself though its form auto-closes, it is closed, or its type needs no reply.
CREATE OR REPLACE FUNCTION public.notice_read_auto(p_notice_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_n       record;
  v_doc     jsonb;
  v_outcome boolean;
BEGIN
  IF NOT coalesce((SELECT s.read_enabled AND s.auto_read_new FROM public.ai_settings s WHERE s.id), false) THEN
    RETURN false;
  END IF;
  SELECT g.id, g.client_id, g.form_code, g.staff_status, g.issue_date, r.auto_close_reason
    INTO v_n
    FROM public.gst_notices g LEFT JOIN public.notice_form_rules r ON r.form_code = g.form_code
   WHERE g.id = p_notice_id AND g.deleted_at IS NULL;
  IF v_n.id IS NULL OR v_n.form_code IN ('GSTR-3A', 'LUT', 'DRC-03') OR public.notice_type_hidden(v_n.form_code) THEN RETURN false; END IF;
  v_outcome := public.notice_read_as_outcome(v_n.form_code);
  IF v_n.auto_close_reason IS NOT NULL AND NOT v_outcome THEN RETURN false; END IF;
  -- Only new, open notices read themselves: a client's first sync brings years of closed
  -- and old notices, and reading those is a person's choice (Read the PDF). An outcome
  -- paper is closed by its nature, and is read while new.
  IF (public.notice_is_closed(v_n.staff_status) AND NOT v_outcome)
     OR v_n.issue_date < public.ist_today() - coalesce((SELECT s.new_notice_max_age_days FROM public.notice_settings s LIMIT 1), 30) THEN
    RETURN false;
  END IF;
  -- A notice type that needs no reply (20261008150000) is not read either, unless it is read as an outcome.
  IF NOT v_outcome AND to_regclass('public.notice_type_settings') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.notice_type_settings t WHERE t.form_code = v_n.form_code AND t.response_need = 'none') THEN
      RETURN false;
    END IF;
  END IF;
  IF v_outcome AND NOT coalesce((SELECT c.notices_handled FROM public.clients c WHERE c.id = v_n.client_id), true) THEN RETURN false; END IF;
  IF public.ai_read_allowed(v_n.client_id) IS NOT NULL THEN RETURN false; END IF;
  v_doc := public.notice_read_document(p_notice_id);
  IF v_doc IS NULL THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.notice_extractions x
              WHERE x.notice_id = p_notice_id AND x.source = 'ai'
                AND (x.status IN ('queued', 'running') OR (x.document_url = v_doc ->> 'url' AND x.status IN ('done', 'failed')))) THEN
    RETURN false;
  END IF;
  RETURN coalesce((public.notice_read_request(p_notice_id, NULL, NULL, 50) ->> 'queued')::boolean, false);
END;
$function$;

-- ── 2. A case folder item with no file: read by its portal record ──────────
-- The item's portal record as text, one field a line ("path: value").
CREATE OR REPLACE FUNCTION public.ai_record_lines(p jsonb, p_path text DEFAULT '')
RETURNS SETOF text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k text;
  v jsonb;
  n int := 0;
BEGIN
  IF p IS NULL THEN RETURN; END IF;
  IF jsonb_typeof(p) = 'object' THEN
    FOR k, v IN SELECT * FROM jsonb_each(p) LOOP
      RETURN QUERY SELECT * FROM public.ai_record_lines(v, CASE WHEN p_path = '' THEN k ELSE p_path || '.' || k END);
    END LOOP;
  ELSIF jsonb_typeof(p) = 'array' THEN
    FOR v IN SELECT * FROM jsonb_array_elements(p) LOOP
      n := n + 1;
      RETURN QUERY SELECT * FROM public.ai_record_lines(v, p_path || '[' || n || ']');
    END LOOP;
  ELSIF jsonb_typeof(p) IN ('string', 'number', 'boolean') AND btrim(p #>> '{}') <> '' THEN
    RETURN NEXT p_path || ': ' || btrim(p #>> '{}');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.ai_record_text(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT left(string_agg(l, E'\n'), 60000) FROM public.ai_record_lines(p) l
$$;

-- Whether a live case folder item carries a file of this project's storage.
CREATE OR REPLACE FUNCTION public.ai_item_has_file(p_attachments jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_attachments) = 'array' THEN p_attachments ELSE '[]'::jsonb END) a
                  WHERE coalesce(a ->> 'url', '') ~ '/storage/v1/object/')
$$;

CREATE OR REPLACE FUNCTION public.ai_documents_register_item_record(p_item_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_fi   public.gst_case_folder_items;
  v_body text;
  v_auto boolean;
  v_n    int;
BEGIN
  SELECT * INTO v_fi FROM public.gst_case_folder_items WHERE id = p_item_id;
  IF v_fi.id IS NULL OR v_fi.deleted_at IS NOT NULL OR v_fi.case_id IS NULL OR jsonb_typeof(v_fi.raw_json) <> 'object' THEN RETURN 0; END IF;
  -- Its file is stored now: the file is read, not the record.
  IF public.ai_item_has_file(v_fi.attachments) THEN
    UPDATE public.ai_documents SET status = 'cancelled', reason_class = 'has_file', finished_at = now()
     WHERE source = 'folder' AND source_ref = 'record:' || v_fi.id AND status = 'queued';
    RETURN 0;
  END IF;
  -- A case of a type hidden everywhere (GSTR-3A) is not read.
  IF EXISTS (SELECT 1 FROM public.gst_notices g
              WHERE g.client_id = v_fi.client_id AND g.case_id = v_fi.case_id AND g.deleted_at IS NULL
                AND public.notice_type_hidden(g.form_code)) THEN
    RETURN 0;
  END IF;
  -- A NIL refund application holds nothing to read.
  IF coalesce(v_fi.raw_json ->> 'nilFile', '') = 'true' THEN RETURN 0; END IF;
  -- Only where the case has no file to read at all: else its files tell the case.
  IF EXISTS (SELECT 1 FROM public.gst_case_folder_items o
              WHERE o.client_id = v_fi.client_id AND o.case_id = v_fi.case_id AND o.deleted_at IS NULL
                AND public.ai_item_has_file(o.attachments))
     OR EXISTS (SELECT 1 FROM public.ai_documents d
                 WHERE d.client_id = v_fi.client_id AND d.case_id = v_fi.case_id AND d.source IN ('folder', 'refund') AND d.url IS NOT NULL) THEN
    RETURN 0;
  END IF;
  v_body := public.ai_record_text(v_fi.raw_json);
  IF length(coalesce(v_body, '')) < 80 THEN RETURN 0; END IF;
  SELECT s.learning_auto_include INTO v_auto FROM public.ai_settings s WHERE s.id;
  WITH notice AS (
    SELECT g.id, g.issue_date FROM public.gst_notices g
     WHERE g.client_id = v_fi.client_id AND g.case_id = v_fi.case_id AND g.deleted_at IS NULL
     ORDER BY (g.reference_number = coalesce(v_fi.raw_json #>> '{reply,ntcno}', v_fi.reference_number)) DESC NULLS LAST,
              g.issue_date DESC NULLS LAST
     LIMIT 1
  ), ins AS (
    INSERT INTO public.ai_documents (client_id, notice_id, case_id, folder_item_id, source, source_ref, folder_section, role,
                                     url, label, body, context, sort_date, priority, learning_included)
    SELECT v_fi.client_id, (SELECT id FROM notice), v_fi.case_id, v_fi.id, 'folder', 'record:' || v_fi.id, v_fi.folder_section, r.role,
           NULL, 'Portal record' || coalesce(' ' || nullif(btrim(v_fi.reference_number), ''), ''), v_body,
           jsonb_strip_nulls(jsonb_build_object(
             'portal_record', true,
             'reply_reason', nullif(btrim(v_fi.raw_json #>> '{reply,reason}'), ''),
             'reply_text', nullif(btrim(v_fi.raw_json ->> 'repText'), ''),
             'notice_ref', nullif(btrim(v_fi.raw_json #>> '{reply,ntcno}'), ''),
             'item_ref', v_fi.reference_number)),
           coalesce((SELECT issue_date FROM notice), v_fi.first_seen_at::date),
           public.ai_role_priority(r.role),
           coalesce(v_auto, false) AND r.role = 'reply'
      FROM (SELECT public.ai_folder_role(v_fi.folder_section, NULL, v_fi.raw_json, 1) AS role) r
    ON CONFLICT (source, source_ref) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int INTO v_n FROM ins;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION public.ai_documents_register_item_record(uuid) IS
  'Registers the portal record of a case folder item with no file stored, in a case with no file to read, as a document to read (source_ref record:<item>); cancels a queued one once the file is stored (20261216130000, §44).';
REVOKE ALL ON FUNCTION public.ai_documents_register_item_record(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_documents_register_item_record(uuid) TO service_role;

-- The folder trigger registers the record too (an item arriving before its
-- case's files is looked at again by ai_sync, which skips it once a file is there).
CREATE OR REPLACE FUNCTION public.gst_case_folder_items_ai_register()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.attachments IS NOT DISTINCT FROM OLD.attachments
     AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;
  PERFORM public.ai_documents_register_item(NEW.id);
  PERFORM public.ai_documents_register_item_record(NEW.id);
  RETURN NULL;
END;
$function$;

-- ── 1. Documents the reader can read now ───────────────────────────────────
-- Queued again: skipped or failed as too long, or failed because the CLI
-- gateway was down, before the Claude API key (which reads a long one in part)
-- was saved. One that fails so again after the key does not come back.
CREATE OR REPLACE FUNCTION public.ai_documents_requeue_readable()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_key timestamptz;
  v_n   int := 0;
BEGIN
  IF to_regclass('public.ai_api_key') IS NULL THEN RETURN 0; END IF;
  EXECUTE 'SELECT max(saved_at) FROM public.ai_api_key WHERE vault_secret_id IS NOT NULL' INTO v_key;
  IF v_key IS NULL THEN RETURN 0; END IF;
  WITH u AS (
    UPDATE public.ai_documents
       SET status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL, finished_at = NULL,
           agent_id = NULL, claimed_at = NULL
     WHERE source <> 'workspace'
       AND ((status = 'skipped' AND reason_class = 'too_long')
            OR (status = 'failed' AND reason_class IN ('too_long', 'cli_unavailable')))
       AND finished_at < v_key
    RETURNING 1)
  SELECT count(*)::int INTO v_n FROM u;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION public.ai_documents_requeue_readable() IS
  'Queues again the documents skipped or failed as too long, or failed with the CLI gateway down, before the Claude API key was saved: the API reads a long one by its first and last pages (20261216130000, §44).';
REVOKE ALL ON FUNCTION public.ai_documents_requeue_readable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_documents_requeue_readable() TO service_role;

-- ai_documents_request as on live, with: a document skipped as too long is
-- read again when a person asks for the case.
CREATE OR REPLACE FUNCTION public.ai_documents_request(p_notice_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_g record;
  v_n int;
BEGIN
  SELECT g.client_id, g.case_id INTO v_g FROM public.gst_notices g WHERE g.id = p_notice_id;
  IF v_g.client_id IS NULL THEN RETURN 0; END IF;
  WITH u AS (
    UPDATE public.ai_documents d
       SET priority = greatest(d.priority, 70),
           status = CASE WHEN d.status IN ('failed', 'cancelled', 'skipped') THEN 'queued' ELSE d.status END,
           attempts = CASE WHEN d.status IN ('failed', 'cancelled', 'skipped') THEN 0 ELSE d.attempts END,
           reason_class = CASE WHEN d.status = 'skipped' THEN NULL ELSE d.reason_class END,
           not_before = NULL
     WHERE d.client_id = v_g.client_id AND d.source <> 'workspace'
       AND ((v_g.case_id IS NOT NULL AND d.case_id = v_g.case_id) OR d.notice_id = p_notice_id)
       AND (d.status IN ('queued', 'failed', 'cancelled') OR (d.status = 'skipped' AND d.reason_class = 'too_long'))
    RETURNING 1)
  SELECT count(*)::int INTO v_n FROM u;
  RETURN v_n;
END;
$function$;

-- ai_sync as on live (20261028160000), with: the portal records of items with
-- no file (2), outcome papers in the backfill (3), and documents the reader
-- can read now queued again (1).
CREATE OR REPLACE FUNCTION public.ai_sync()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_s       public.ai_settings;
  v_items   int := 0;
  v_records int := 0;
  v_refunds int := 0;
  v_drafts  int := 0;
  v_notices int := 0;
  v_moved   int := 0;
  v_again   int := 0;
  v_id      uuid;
BEGIN
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  -- A reading follows its file to the folder item that carries it now.
  v_moved := public.ai_documents_follow_items();
  FOR v_id IN
    SELECT fi.id FROM public.gst_case_folder_items fi
     WHERE fi.deleted_at IS NULL AND jsonb_typeof(fi.attachments) = 'array' AND jsonb_array_length(fi.attachments) > 0
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(fi.attachments) a
                    WHERE coalesce(a ->> 'url', '') ~ '/storage/v1/object/'
                      AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.source = 'folder' AND d.source_ref = a ->> 'url'))
  LOOP
    v_items := v_items + public.ai_documents_register_item(v_id);
  END LOOP;
  -- 20261216130000: an item with no file, in a case with no file, by its portal record.
  FOR v_id IN
    SELECT fi.id FROM public.gst_case_folder_items fi
     WHERE fi.deleted_at IS NULL AND fi.case_id IS NOT NULL AND jsonb_typeof(fi.raw_json) = 'object'
       AND coalesce(fi.raw_json ->> 'nilFile', '') <> 'true'
       AND NOT public.ai_item_has_file(fi.attachments)
       AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.source = 'folder' AND d.source_ref = 'record:' || fi.id)
       AND NOT EXISTS (SELECT 1 FROM public.ai_documents d
                        WHERE d.client_id = fi.client_id AND d.case_id = fi.case_id AND d.source IN ('folder', 'refund') AND d.url IS NOT NULL)
  LOOP
    v_records := v_records + public.ai_documents_register_item_record(v_id);
  END LOOP;
  -- After the folder's, so a file the folder carries is read as the folder's.
  FOR v_id IN
    SELECT r.id FROM public.gst_refund_applications r
     WHERE r.deleted_at IS NULL AND r.client_id IS NOT NULL AND jsonb_typeof(r.documents) = 'array'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.documents) a
                    WHERE coalesce(a ->> 'url', '') ~ '/storage/v1/object/' AND coalesce(a ->> 'url', '') ~* '\.pdf($|\?)'
                      AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.source IN ('folder', 'refund') AND d.source_ref = a ->> 'url'))
  LOOP
    v_refunds := v_refunds + public.ai_documents_register_refund(v_id);
  END LOOP;
  FOR v_id IN
    SELECT DISTINCT d.notice_id FROM public.notice_drafts d
     WHERE d.status IN ('in_review', 'approved')
       AND NOT EXISTS (SELECT 1 FROM public.ai_documents x WHERE x.source = 'draft' AND x.source_ref = 'draft:' || d.notice_id)
  LOOP
    IF public.ai_documents_register_draft(v_id) THEN v_drafts := v_drafts + 1; END IF;
  END LOOP;
  -- 20261216130000: what the reader can read now.
  v_again := public.ai_documents_requeue_readable();

  IF coalesce(v_s.read_enabled, false) AND coalesce(v_s.read_backfill, false) THEN
    WITH cand AS (
      SELECT g.id, g.client_id, public.notice_read_document(g.id) AS doc
        FROM public.gst_notices g
       WHERE g.deleted_at IS NULL
         AND coalesce(g.form_code, '') NOT IN ('GSTR-3A', 'LUT', 'DRC-03')
         AND NOT public.notice_type_hidden(g.form_code)
         -- An outcome paper is read (lightly) though its type needs no reply, for a client whose notices the firm handles.
         AND (CASE WHEN public.notice_read_as_outcome(g.form_code)
                   THEN coalesce((SELECT c.notices_handled FROM public.clients c WHERE c.id = g.client_id), true)
                   ELSE NOT EXISTS (SELECT 1 FROM public.notice_type_settings t WHERE t.form_code = g.form_code AND t.response_need = 'none') END)
         AND NOT EXISTS (SELECT 1 FROM public.notice_extractions x WHERE x.notice_id = g.id AND x.source = 'ai' AND x.status <> 'cancelled')
         AND public.ai_read_allowed(g.client_id) IS NULL
    ), ins AS (
      INSERT INTO public.notice_extractions (notice_id, client_id, source, status, priority, requested_by_name, document_url, document_label)
      SELECT cand.id, cand.client_id, 'ai', 'queued', 30, 'Reading every notice', cand.doc ->> 'url', cand.doc ->> 'label'
        FROM cand WHERE cand.doc IS NOT NULL
      ON CONFLICT DO NOTHING
      RETURNING 1)
    SELECT count(*)::int INTO v_notices FROM ins;
  END IF;

  -- A reply waits for its case's notices; those go first.
  UPDATE public.notice_extractions x SET priority = 45
    FROM public.gst_notices g
   WHERE x.notice_id = g.id AND x.source = 'ai' AND x.status = 'queued' AND x.priority < 45
     AND EXISTS (SELECT 1 FROM public.ai_documents d
                  WHERE d.client_id = g.client_id AND d.case_id = g.case_id AND d.role = 'reply' AND d.status = 'queued');

  UPDATE public.ai_runner_status SET last_sync_at = now() WHERE id;
  RETURN jsonb_build_object('documents', v_items, 'records', v_records, 'refund_documents', v_refunds, 'drafts', v_drafts,
                            'notices', v_notices, 'moved', v_moved, 'queued_again', v_again);
END;
$$;

-- ── 4. Differences that are no conflict ────────────────────────────────────
-- A text field compared for what it says: lower case, letters and digits only,
-- "11:30 am" as "11:30".
CREATE OR REPLACE FUNCTION public.notice_text_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(regexp_replace(
           regexp_replace(coalesce(p, ''), '([0-9]{1,2}[:.][0-9]{2})\s*[ap]\.?\s*m\.?(?![[:alpha:]])', '\1', 'gi'),
           '[^[:alnum:]]+', '', 'g'))
$$;

-- The same text, or the same text cut short (one at least 24 characters and the
-- start of the other): no contradiction.
CREATE OR REPLACE FUNCTION public.notice_text_same(a text, b text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ka <> '' AND kb <> ''
         AND (ka = kb OR (least(length(ka), length(kb)) >= 24 AND (left(ka, length(kb)) = kb OR left(kb, length(ka)) = ka)))
    FROM (SELECT public.notice_text_key(a) AS ka, public.notice_text_key(b) AS kb) t
$$;

-- One section, as "73", "73(5)", "74a", "73(1)(a)" ("Section 73(5)", "u/s 61"
-- included); NULL when the text names more than one or anything else.
CREATE OR REPLACE FUNCTION public.notice_section_only(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(regexp_replace(
           (regexp_match(btrim(coalesce(p, '')),
                         '^(?:(?:section|sec\.?|u/s)\s*)?([0-9]{1,3}\s*[a-z]?(?:\s*\(\s*[0-9a-z]{1,3}\s*\))*)\s*$', 'i'))[1],
           '\s', '', 'g'))
$$;

-- The read section is the held one with a sub-section more ("73" → "73(5)").
CREATE OR REPLACE FUNCTION public.notice_section_more_specific(p_current text, p_read text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(public.notice_section_only(p_read) LIKE public.notice_section_only(p_current) || '(%', false)
$$;

CREATE OR REPLACE FUNCTION public.notice_section_same(a text, b text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN public.notice_section_only(a) IS NOT NULL AND public.notice_section_only(b) IS NOT NULL
              THEN public.notice_section_only(a) = public.notice_section_only(b)
                   OR public.notice_section_more_specific(a, b) OR public.notice_section_more_specific(b, a)
              ELSE public.notice_text_same(a, b) END
$$;

-- Whether a difference between the notice's value and the reader's is a
-- conflict (20261211130000), with: a section read more or less specifically,
-- and text that differs only in case, spacing, punctuation, "am" / "pm" or by
-- being cut short, is none. Dates and amounts keep every difference.
CREATE OR REPLACE FUNCTION public.notice_read_is_conflict(p_key text, p_current text, p_read text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_key
    WHEN 'financial_year' THEN public.notice_fy_key(p_current) IS DISTINCT FROM public.notice_fy_key(p_read)
    WHEN 'issued_by' THEN NOT public.notice_is_jurisdiction_name(p_current) AND NOT public.notice_text_same(p_current, p_read)
    WHEN 'period_from' THEN NOT (p_current = '2017-07-01' AND p_read ~ '^\d{4}-\d{2}-\d{2}$' AND p_read::date < '2017-07-01')
    WHEN 'section_of_law' THEN NOT public.notice_section_same(p_current, p_read)
    WHEN 'hearing_note' THEN NOT public.notice_text_same(p_current, p_read)
    WHEN 'din' THEN NOT public.notice_text_same(p_current, p_read)
    ELSE true END
$$;

-- notice_apply_reading as on live (20261211130000), with: a section read more
-- specifically than the one held is applied (the more specific one is kept).
CREATE OR REPLACE FUNCTION public.notice_apply_reading(p_notice_id uuid, p_extraction_id uuid, p_source text, p_fields jsonb, p_verified boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_n         public.gst_notices;
  v_applied   text[] := '{}';
  v_conflicts jsonb := '{}'::jsonb;
  v_rf        jsonb;
  v_rf_changed boolean := false;
  k           text;
  v           jsonb;
  cur         text;
  newv        text;
BEGIN
  SELECT * INTO v_n FROM public.gst_notices WHERE id = p_notice_id FOR UPDATE;
  IF v_n.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  v_rf := coalesce(v_n.read_fields, '{}'::jsonb);

  FOR k, v IN SELECT * FROM jsonb_each(coalesce(p_fields, '{}'::jsonb)) LOOP
    CONTINUE WHEN v IS NULL OR jsonb_typeof(v) = 'null';
    CONTINUE WHEN k NOT IN ('section_of_law', 'financial_year', 'period_from', 'period_to', 'din', 'demand',
                            'due_date', 'hearing_date', 'hearing_note', 'issued_by', 'amount_of_demand');
    cur := CASE k
      WHEN 'section_of_law' THEN v_n.section_of_law
      WHEN 'financial_year' THEN v_n.financial_year
      WHEN 'period_from' THEN v_n.period_from::text
      WHEN 'period_to' THEN v_n.period_to::text
      WHEN 'din' THEN v_n.din
      WHEN 'demand' THEN v_n.demand::text
      WHEN 'due_date' THEN v_n.due_date::text
      WHEN 'hearing_date' THEN v_n.hearing_date::text
      WHEN 'hearing_note' THEN v_n.hearing_note
      WHEN 'issued_by' THEN v_n.issued_by
      WHEN 'amount_of_demand' THEN nullif(v_n.amount_of_demand, 0)::text
    END;
    newv := CASE WHEN jsonb_typeof(v) = 'string' THEN v #>> '{}' ELSE v::text END;
    -- 20261216130000: a section read more specifically than the one held
    -- ("73" held, "73(5)" read) is no conflict: the more specific one is kept.
    IF cur IS NOT NULL AND NOT (k = 'section_of_law' AND p_source = 'ai' AND public.notice_section_more_specific(cur, newv)) THEN
      IF k = 'issued_by' AND p_source = 'ai' AND public.notice_is_jurisdiction_name(cur)
         AND NOT public.notice_is_jurisdiction_name(newv) AND (v_rf #>> '{officer,value}') IS DISTINCT FROM newv THEN
        -- 20261211130000: the officer the reader found, kept beside the State.
        v_rf := v_rf || jsonb_build_object('officer', jsonb_build_object(
          'source', p_source, 'extraction_id', p_extraction_id, 'value', v, 'at', now(),
          'verified', coalesce(p_verified, false)));
        v_rf_changed := true;
        v_applied := v_applied || 'officer'::text;
      ELSIF k <> 'demand' AND cur IS DISTINCT FROM newv AND NOT (k = 'amount_of_demand' AND abs(cur::numeric - newv::numeric) <= 1)
         AND public.notice_read_is_conflict(k, cur, newv) THEN
        v_conflicts := v_conflicts || jsonb_build_object(k, jsonb_build_object('current', cur, 'read', v));
      END IF;
      CONTINUE;
    END IF;
    v_applied := v_applied || k;
    v_rf := v_rf || jsonb_build_object(k, jsonb_build_object(
      'source', p_source, 'extraction_id', p_extraction_id, 'value', v, 'at', now(),
      'verified', coalesce(p_verified, false)));
  END LOOP;

  IF cardinality(v_applied) > 0 OR v_rf_changed THEN
    UPDATE public.gst_notices g SET
      section_of_law   = CASE WHEN 'section_of_law' = ANY (v_applied) THEN p_fields ->> 'section_of_law' ELSE g.section_of_law END,
      financial_year   = CASE WHEN 'financial_year' = ANY (v_applied) THEN p_fields ->> 'financial_year' ELSE g.financial_year END,
      period_from      = CASE WHEN 'period_from' = ANY (v_applied) THEN (p_fields ->> 'period_from')::date ELSE g.period_from END,
      period_to        = CASE WHEN 'period_to' = ANY (v_applied) THEN (p_fields ->> 'period_to')::date ELSE g.period_to END,
      din              = CASE WHEN 'din' = ANY (v_applied) THEN p_fields ->> 'din' ELSE g.din END,
      demand           = CASE WHEN 'demand' = ANY (v_applied) THEN p_fields -> 'demand' ELSE g.demand END,
      demand_total     = CASE WHEN 'demand' = ANY (v_applied) THEN public.reply_demand_total(p_fields -> 'demand') ELSE g.demand_total END,
      due_date         = CASE WHEN 'due_date' = ANY (v_applied) THEN (p_fields ->> 'due_date')::date ELSE g.due_date END,
      due_date_source  = CASE WHEN 'due_date' = ANY (v_applied) THEN 'read' ELSE g.due_date_source END,
      hearing_date     = CASE WHEN 'hearing_date' = ANY (v_applied) THEN (p_fields ->> 'hearing_date')::date ELSE g.hearing_date END,
      hearing_note     = CASE WHEN 'hearing_note' = ANY (v_applied) THEN p_fields ->> 'hearing_note' ELSE g.hearing_note END,
      issued_by        = CASE WHEN 'issued_by' = ANY (v_applied) THEN p_fields ->> 'issued_by' ELSE g.issued_by END,
      amount_of_demand = CASE WHEN 'amount_of_demand' = ANY (v_applied) THEN (p_fields ->> 'amount_of_demand')::numeric ELSE g.amount_of_demand END,
      read_fields      = v_rf
     WHERE g.id = p_notice_id;
  END IF;
  RETURN jsonb_build_object('applied', to_jsonb(v_applied), 'conflicts', v_conflicts);
END;
$function$;
REVOKE ALL ON FUNCTION public.notice_apply_reading(uuid, uuid, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- ── Once: what was left unread, and readings left in conflict ──────────────
-- 1. Documents: by rule, never by row. Too long and CLI-down ones before the
--    key (ai_documents_requeue_readable); a "not a PDF" only when storage holds
--    a PDF stored after the failure.
SELECT public.ai_documents_requeue_readable();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'storage' AND table_name = 'objects' AND column_name IN ('metadata', 'updated_at')
             HAVING count(*) = 2) THEN
    EXECUTE $q$
    UPDATE public.ai_documents d
       SET status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL, finished_at = NULL,
           agent_id = NULL, claimed_at = NULL
      FROM storage.objects o
     WHERE d.status = 'failed' AND d.reason_class = 'not_pdf' AND d.source <> 'workspace'
       AND d.url ~* '\.pdf($|\?)'
       AND d.url LIKE '%/storage/v1/object/%/' || o.bucket_id || '/' || o.name
       AND o.metadata ->> 'mimetype' = 'application/pdf'
       AND o.updated_at > d.finished_at
    $q$;
  END IF;
END;
$$;

-- 2. Items with no file, in a case with no file: their portal records.
DO $$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN
    SELECT fi.id FROM public.gst_case_folder_items fi
     WHERE fi.deleted_at IS NULL AND fi.case_id IS NOT NULL AND jsonb_typeof(fi.raw_json) = 'object'
       AND NOT public.ai_item_has_file(fi.attachments)
       AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.source = 'folder' AND d.source_ref = 'record:' || fi.id)
  LOOP
    PERFORM public.ai_documents_register_item_record(v_id);
  END LOOP;
END;
$$;

-- 3. Outcome papers not read yet, once, after the rest (priority 20). Only
--    while reading is on, for clients the reader may read and whose notices
--    the firm handles. GSTR-3A is hidden, so never taken.
DO $$
BEGIN
  IF coalesce((SELECT s.read_enabled FROM public.ai_settings s WHERE s.id), false) THEN
    INSERT INTO public.notice_extractions (notice_id, client_id, source, status, priority, requested_by_name, document_url, document_label)
    SELECT c.id, c.client_id, 'ai', 'queued', 20, 'Reading outcome papers', c.doc ->> 'url', c.doc ->> 'label'
      FROM (SELECT g.id, g.client_id, public.notice_read_document(g.id) AS doc
              FROM public.gst_notices g JOIN public.clients cl ON cl.id = g.client_id
             WHERE g.deleted_at IS NULL
               AND public.notice_read_as_outcome(g.form_code)
               AND coalesce(cl.notices_handled, true)
               AND NOT EXISTS (SELECT 1 FROM public.notice_extractions x WHERE x.notice_id = g.id AND x.source = 'ai' AND x.status <> 'cancelled')
               AND public.ai_read_allowed(g.client_id) IS NULL) c
     WHERE c.doc IS NOT NULL
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- 4. Readings left in conflict, looked at again by the new rule: a difference
--    that is no conflict is taken off (listed in checks.conflicts_cleared); a
--    section read more specifically is applied while the notice still holds
--    the one the reading was compared with; a reading with no conflict left is
--    'applied' when anything of it is on the notice, else 'nothing_new'.
DO $$
DECLARE
  x       record;
  k       text;
  v       jsonb;
  cur     text;
  rd      text;
  v_left  jsonb;
  v_gone  text[];
  v_sec   text;
  v_any   boolean;
BEGIN
  FOR x IN
    SELECT e.id, e.notice_id, e.checks FROM public.notice_extractions e
     WHERE e.source = 'ai' AND e.status = 'done' AND e.outcome = 'conflict'
       AND jsonb_typeof(e.checks -> 'conflicts') = 'object'
     FOR UPDATE
  LOOP
    v_left := '{}'::jsonb;
    v_gone := '{}';
    FOR k, v IN SELECT * FROM jsonb_each(x.checks -> 'conflicts') LOOP
      cur := v ->> 'current';
      rd := CASE WHEN jsonb_typeof(v -> 'read') = 'string' THEN v #>> '{read}' ELSE (v -> 'read')::text END;
      IF k = 'section_of_law' AND public.notice_section_more_specific(cur, rd) THEN
        SELECT g.section_of_law INTO v_sec FROM public.gst_notices g WHERE g.id = x.notice_id;
        IF v_sec IS NOT DISTINCT FROM cur THEN
          PERFORM public.notice_apply_reading(x.notice_id, x.id, 'ai', jsonb_build_object('section_of_law', rd), false);
        END IF;
        v_gone := v_gone || k;
      ELSIF k IN ('section_of_law', 'hearing_note', 'issued_by', 'din') AND NOT public.notice_read_is_conflict(k, cur, rd) THEN
        v_gone := v_gone || k;
      ELSE
        v_left := v_left || jsonb_build_object(k, v);
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(v_gone) = 0;
    SELECT EXISTS (SELECT 1 FROM public.gst_notices g, jsonb_each(coalesce(g.read_fields, '{}'::jsonb)) f
                    WHERE g.id = x.notice_id AND f.value ->> 'extraction_id' = x.id::text)
           OR coalesce((x.checks ->> 'issues_added')::int, 0) > 0
      INTO v_any;
    UPDATE public.notice_extractions
       SET outcome = CASE WHEN v_left <> '{}'::jsonb THEN 'conflict' WHEN v_any THEN 'applied' ELSE 'nothing_new' END,
           checks = coalesce(checks, '{}'::jsonb) || jsonb_build_object('conflicts', v_left, 'conflicts_cleared', to_jsonb(v_gone))
     WHERE id = x.id;
  END LOOP;
END;
$$;

-- ── Verification (read only): what this left queued and unread ────────────
SELECT 'documents queued again' AS what, coalesce(reason, 'all') AS detail, n FROM (
  SELECT NULL::text AS reason, count(*) AS n FROM public.ai_documents WHERE status = 'queued'
  UNION ALL
  SELECT 'portal records', count(*) FROM public.ai_documents WHERE status = 'queued' AND source_ref LIKE 'record:%'
  UNION ALL
  SELECT 'still skipped or failed: ' || status || ' ' || coalesce(reason_class, '-'), count(*)
    FROM public.ai_documents WHERE status IN ('skipped', 'failed') AND reason_class IN ('too_long', 'cli_unavailable', 'not_pdf')
   GROUP BY status, reason_class
) d
UNION ALL
SELECT 'folder items with no reading', CASE WHEN coalesce(fi.raw_json ->> 'nilFile', '') = 'true' THEN 'NIL refund application (nothing to read)'
                                            WHEN NOT public.ai_item_has_file(fi.attachments) THEN 'no file, case has files' ELSE 'has a file' END, count(*)
  FROM public.gst_case_folder_items fi
 WHERE fi.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.folder_item_id = fi.id)
   AND NOT EXISTS (SELECT 1 FROM public.ai_documents d WHERE d.client_id = fi.client_id AND d.case_id = fi.case_id)
 GROUP BY 2
UNION ALL
SELECT 'outcome papers queued', g.form_code, count(*)
  FROM public.notice_extractions x JOIN public.gst_notices g ON g.id = x.notice_id
 WHERE x.source = 'ai' AND x.status IN ('queued', 'running') AND public.notice_read_as_outcome(g.form_code)
 GROUP BY g.form_code
UNION ALL
SELECT 'readings in conflict', 'left', count(*) FROM public.notice_extractions WHERE source = 'ai' AND status = 'done' AND outcome = 'conflict'
UNION ALL
SELECT 'readings in conflict', 'cleared by 20261216130000', count(*) FROM public.notice_extractions WHERE checks ? 'conflicts_cleared';

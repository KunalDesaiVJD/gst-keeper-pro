-- Drafting on the firm's own work and the law (16 December 2026): Phase 3
-- (precedents by default) and Phase 5 (appeals on the same base) of the AI
-- drafting redesign. §43 of docs/NOTICES_LITIGATION_POSITIONS.md and §18 of
-- docs/REPLY_FACTORY_POSITIONS.md.
--
-- The audit found 518 learning pairs (480 verified) and none used: only the
-- pairs an admin ticked under Reply Factory → Learning reached a draft, and
-- the replies the firm filed or a partner approved never did. From here a
-- draft is given, by default, the firm's filed replies, its approved drafts
-- and its verified pairs; the same client's always, another client's only
-- while that client teaches the assistant (clients.ai_learning), never a
-- client that opted out of AI (clients.ai_opt_out), never a pair someone left
-- out under a teaching client, and only clients in the actor's scope.
-- ai_settings.precedents_by_default (on) narrows it back to ticked pairs.
--
-- Appeal drafts read the order in full (no cut at 2,000 characters), the
-- case's notices (the limitation test of the Edge Function needs the show
-- cause notice's date, section and year) and the limitation years as signed
-- off; their precedents never come from a client that opted out of AI; and a
-- second, review pass is kept on the run.
--
-- Idempotent: columns are added only when missing, every function is replaced
-- in place with the same signature (grants kept). Names no row and no address.
--
-- Objects: ai_settings.precedents_by_default; notice_appeal_ai_runs.review,
-- .reviewed_at; notice_precedents_for(), notice_precedents_mark_used(),
-- notice_appeal_ai_review_save(); notice_appeal_order() and
-- notice_appeal_context() replaced.

-- ── 1. Columns ─────────────────────────────────────────────────────────────
ALTER TABLE public.ai_settings ADD COLUMN IF NOT EXISTS precedents_by_default boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.ai_settings.precedents_by_default IS
  'On: drafts learn by default from the firm''s filed replies, approved drafts and verified learning pairs (notice_precedents_for). Off: only the pairs ticked under Reply Factory, Learning.';

ALTER TABLE public.notice_appeal_ai_runs
  ADD COLUMN IF NOT EXISTS review      jsonb,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
COMMENT ON COLUMN public.notice_appeal_ai_runs.review IS
  'The second pass over the draft (notice-appeal-ai 1.5.0): verdict, structure checklist, figures traced, citations outside the law library, placeholders left, issues.';

-- ── 2. The firm's precedents for a matter ──────────────────────────────────
-- p_issue_codes: the matter's issue codes (reply_issue_types); p_form: its
-- form; p_text: its words. Ranked by issue code, form, the words shared
-- (ts_rank_cd), recency (fading over about a year) and kind. Each item:
-- {id, source, notice_form, issue_code, title, excerpt, client_id, score, at}.
CREATE OR REPLACE FUNCTION public.notice_precedents_for(
  p_client_id uuid, p_issue_codes text[] DEFAULT NULL, p_form text DEFAULT NULL,
  p_text text DEFAULT NULL, p_limit int DEFAULT 6)
RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH s AS (
    SELECT coalesce((SELECT a.precedents_by_default FROM public.ai_settings a WHERE a.id), true) AS by_default
  ),
  q AS (
    SELECT (SELECT string_agg(DISTINCT quote_literal(u.lexeme), ' | ')
              FROM unnest(to_tsvector('english'::regconfig, left(coalesce(p_text, ''), 8000))) u
             WHERE length(u.lexeme) > 3)::tsquery AS tsq,
           coalesce((SELECT array_agg(DISTINCT upper(btrim(c))) FROM unnest(coalesce(p_issue_codes, '{}'::text[])) c
                      WHERE btrim(coalesce(c, '')) NOT IN ('', 'OTHER')), '{}'::text[]) AS codes,
           nullif(upper(regexp_replace(coalesce(p_form, ''), '[[:space:]_-]+', '', 'g')), '') AS form
  ),
  ok AS (
    SELECT c.id, c.ai_learning
      FROM public.clients c
     WHERE NOT coalesce(c.ai_opt_out, false)
       AND (c.id = p_client_id OR c.ai_learning)
       AND public.gst_client_in_scope(c.id)
  ),
  rep AS (
    SELECT DISTINCT ON (g.id) g.id AS notice_id, g.client_id, g.form_code, g.reference_number, g.issue_date, nd.body,
           CASE WHEN nd.status = 'filed' OR nd.id = g.filed_draft_id THEN 'filed_reply' ELSE 'approved_draft' END AS source,
           coalesce(nd.filed_at, nd.reviewed_at, nd.updated_at, nd.created_at) AS at
      FROM public.notice_drafts nd
      JOIN public.gst_notices g ON g.id = nd.notice_id AND g.deleted_at IS NULL
      JOIN ok ON ok.id = g.client_id
     WHERE (SELECT by_default FROM s)
       AND (nd.status IN ('filed', 'approved') OR nd.id = g.filed_draft_id)
       AND btrim(coalesce(nd.body, '')) <> ''
     ORDER BY g.id, (nd.status = 'filed' OR nd.id = g.filed_draft_id) DESC, nd.version DESC
  ),
  rep_scored AS (
    SELECT r.*, ic.codes AS r_codes,
           ( CASE WHEN q.codes <> '{}'::text[] AND ic.codes && q.codes THEN 1.0 ELSE 0 END
           + CASE WHEN q.form IS NOT NULL AND upper(regexp_replace(coalesce(r.form_code, ''), '[[:space:]_-]+', '', 'g')) = q.form THEN 0.3 ELSE 0 END
           + CASE WHEN q.tsq IS NOT NULL THEN ts_rank_cd(to_tsvector('english'::regconfig, left(r.body, 60000)), q.tsq, 32)::float8 ELSE 0 END
           + 0.2 * exp(-greatest(0, extract(epoch FROM (now() - r.at))::float8 / 86400.0) / 365.0)
           + CASE WHEN r.source = 'filed_reply' THEN 0.1 ELSE 0.05 END
           + CASE WHEN r.client_id = p_client_id THEN 0.15 ELSE 0 END )::float8 AS score
      FROM rep r CROSS JOIN q
      LEFT JOIN LATERAL (SELECT coalesce(array_agg(DISTINCT upper(ni.issue_code)) FILTER (WHERE ni.issue_code IS NOT NULL), '{}'::text[]) AS codes
                           FROM public.notice_issues ni WHERE ni.notice_id = r.notice_id) ic ON true
     WHERE (q.codes <> '{}'::text[] AND ic.codes && q.codes)
        OR (q.form IS NOT NULL AND upper(regexp_replace(coalesce(r.form_code, ''), '[[:space:]_-]+', '', 'g')) = q.form)
        OR (q.tsq IS NOT NULL AND to_tsvector('english'::regconfig, left(r.body, 60000)) @@ q.tsq)
  ),
  pairs AS (
    SELECT p.*,
           ( CASE WHEN q.codes <> '{}'::text[] AND upper(p.issue_code) = ANY (q.codes) THEN 1.0 ELSE 0 END
           + CASE WHEN q.form IS NOT NULL AND upper(regexp_replace(coalesce(p.form_code, ''), '[[:space:]_-]+', '', 'g')) = q.form THEN 0.3 ELSE 0 END
           + CASE WHEN q.tsq IS NOT NULL THEN ts_rank_cd(p.search, q.tsq, 32)::float8 ELSE 0 END
           + 0.2 * exp(-greatest(0, extract(epoch FROM (now() - p.updated_at))::float8 / 86400.0) / 365.0)
           + CASE WHEN p.verified THEN 0.05 ELSE 0 END
           + CASE WHEN p.client_id = p_client_id THEN 0.15 ELSE 0 END )::float8 AS score
      FROM public.ai_learning_pairs p
      JOIN ok ON ok.id = p.client_id
      CROSS JOIN q
     WHERE (p.included
            OR ((SELECT by_default FROM s) AND p.verified
                AND NOT (p.decided_at IS NOT NULL AND NOT p.included AND ok.ai_learning)))
       AND ((q.codes <> '{}'::text[] AND upper(p.issue_code) = ANY (q.codes))
         OR (q.form IS NOT NULL AND upper(regexp_replace(coalesce(p.form_code, ''), '[[:space:]_-]+', '', 'g')) = q.form)
         OR (q.tsq IS NOT NULL AND p.search @@ q.tsq))
       -- A pair of a reply already given whole is not given twice.
       AND (p.notice_id IS NULL OR p.notice_id NOT IN (SELECT notice_id FROM rep_scored))
  ),
  pick AS (
    (SELECT rs.score, jsonb_strip_nulls(jsonb_build_object(
              'id', rs.notice_id, 'source', rs.source, 'notice_form', rs.form_code,
              'issue_code', (SELECT c FROM unnest(rs.r_codes) c ORDER BY (c = ANY (q.codes)) DESC LIMIT 1),
              'title', 'Reply to ' || coalesce(rs.form_code, 'a notice')
                       || CASE WHEN rs.client_id = p_client_id THEN coalesce(' ' || rs.reference_number, '') || coalesce(' of ' || rs.issue_date::text, '')
                               ELSE coalesce(' (' || extract(year FROM rs.issue_date)::int::text || ')', '') END,
              'excerpt', left(rs.body, 2500), 'client_id', rs.client_id, 'score', round(rs.score::numeric, 3), 'at', rs.at)) AS j
       FROM rep_scored rs CROSS JOIN q ORDER BY rs.score DESC LIMIT 12)
    UNION ALL
    (SELECT pr.score, jsonb_strip_nulls(jsonb_build_object(
              'id', pr.id, 'source', 'learning_pair', 'notice_form', pr.form_code, 'issue_code', pr.issue_code,
              'title', coalesce(nullif(btrim(pr.issue_title), ''), 'Paragraph pair') || coalesce(' (' || pr.form_code || ')', ''),
              'excerpt', left('What the notice alleged: ' || pr.allegation || E'\n\nHow the firm answered: ' || pr.response, 2500),
              'client_id', pr.client_id, 'score', round(pr.score::numeric, 3), 'at', pr.updated_at)) AS j
       FROM pairs pr ORDER BY pr.score DESC LIMIT 12)
  )
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.score DESC), '[]'::jsonb)
    FROM (SELECT * FROM pick ORDER BY score DESC LIMIT greatest(1, least(coalesce(p_limit, 6), 12))) x
$$;
REVOKE ALL ON FUNCTION public.notice_precedents_for(uuid, text[], text, text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_precedents_for(uuid, text[], text, text, int) TO service_role;

-- Every pair handed to a draft counts as used (Reply Factory → Learning, "Used in answers").
CREATE OR REPLACE FUNCTION public.notice_precedents_mark_used(p_pair_ids uuid[])
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH u AS (
    UPDATE public.ai_learning_pairs SET uses = uses + 1, last_used_at = now()
     WHERE id = ANY (coalesce(p_pair_ids, '{}'::uuid[]))
    RETURNING 1
  )
  SELECT count(*)::int FROM u
$$;
REVOKE ALL ON FUNCTION public.notice_precedents_mark_used(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_precedents_mark_used(uuid[]) TO service_role;

-- ── 3. The review of an appeal draft ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_appeal_ai_review_save(p_run_id uuid, p_review jsonb, p_usage jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r    public.notice_appeal_ai_runs;
  v_s    public.ai_settings;
  v_cost numeric;
BEGIN
  SELECT * INTO v_r FROM public.notice_appeal_ai_runs WHERE id = p_run_id FOR UPDATE;
  IF v_r.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  IF p_usage IS NOT NULL AND p_usage ? 'input_tokens' THEN
    v_cost := round((coalesce((p_usage ->> 'input_tokens')::numeric, 0) * v_s.price_in_per_mtok
                   + coalesce((p_usage ->> 'output_tokens')::numeric, 0) * v_s.price_out_per_mtok) / 1000000, 4);
    INSERT INTO public.ai_audit_log (purpose, client_id, model, input_tokens, output_tokens, cost_usd,
                                     request_id, duration_ms, status, error, agent_id, requested_by_name)
    VALUES ('assist', v_r.client_id, coalesce(p_usage ->> 'model', v_r.model),
            (p_usage ->> 'input_tokens')::int, (p_usage ->> 'output_tokens')::int, v_cost,
            p_usage ->> 'request_id', (p_usage ->> 'duration_ms')::int,
            CASE WHEN p_usage ->> 'status' IN ('ok', 'refused', 'error') THEN p_usage ->> 'status' ELSE 'ok' END,
            NULL, 'edge:appeal-review', v_r.requested_by_name);
  END IF;
  UPDATE public.notice_appeal_ai_runs
     SET review = CASE WHEN jsonb_typeof(p_review) = 'object' THEN p_review ELSE jsonb_build_object('verdict', 'not_reviewed') END,
         reviewed_at = now(),
         cost_usd = CASE WHEN v_cost IS NULL THEN cost_usd ELSE coalesce(cost_usd, 0) + v_cost END
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.notice_appeal_ai_review_save(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_appeal_ai_review_save(uuid, jsonb, jsonb) TO service_role;

-- ── 4. The order appealed, in full (was cut at 2,000 characters, 40 paragraphs) ──
CREATE OR REPLACE FUNCTION public.notice_appeal_order(p_client_id uuid, p_appeal_key text)
RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH g AS (
    SELECT g.* FROM public.gst_notices g
     WHERE g.client_id = p_client_id AND g.deleted_at IS NULL AND upper(btrim(g.reference_number)) = upper(btrim(p_appeal_key))
     ORDER BY g.issue_date DESC NULLS LAST LIMIT 1
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'reference', upper(btrim(p_appeal_key)),
    'form_code', (SELECT form_code FROM g), 'issue_date', (SELECT issue_date FROM g),
    'section_of_law', (SELECT section_of_law FROM g), 'financial_year', (SELECT financial_year FROM g),
    'period_from', (SELECT period_from FROM g), 'period_to', (SELECT period_to FROM g),
    'amount_of_demand', (SELECT amount_of_demand FROM g), 'issued_by', (SELECT issued_by FROM g),
    'description', (SELECT left(description, 4000) FROM g),
    'reading', (SELECT left(x.detail ->> 'summary', 20000) FROM public.notice_extractions x, g
                 WHERE x.notice_id = g.id AND x.source = 'ai' AND x.status = 'done' ORDER BY x.finished_at DESC NULLS LAST LIMIT 1),
    'documents', (SELECT jsonb_agg(jsonb_build_object(
                     'title', coalesce(d.title, d.label), 'date', coalesce(d.doc_date, d.sort_date), 'summary', left(d.summary, 8000),
                     'outcome', d.outcome, 'key_facts', d.key_facts,
                     'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'para', p ->> 'para', 'text', left(p ->> 'text', 6000)))
                                      FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                            LIMIT 400) pp)))
                    FROM (SELECT d.* FROM public.ai_documents d
                           WHERE d.client_id = p_client_id AND d.status = 'done' AND d.source <> 'workspace'
                             AND (d.notice_id = (SELECT id FROM g)
                               OR d.folder_item_id IN (SELECT fi.id FROM public.gst_case_folder_items fi
                                                        WHERE fi.client_id = p_client_id AND fi.deleted_at IS NULL
                                                          AND upper(btrim(fi.reference_number)) = upper(btrim(p_appeal_key))
                                                          AND upper(coalesce(fi.folder_section, '')) NOT IN ('APLCN', 'REPLY', 'REPLIES')))
                           ORDER BY (d.role = 'order') DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST
                           LIMIT 5) d)))
$$;

-- ── 5. Everything the assistant reads for one appeal document: the case's notices and the limitation years too ──
CREATE OR REPLACE FUNCTION public.notice_appeal_context(p_client_id uuid, p_case_key text, p_appeal_key text, p_doc_type text)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key      text := public.notice_case_root(p_client_id, p_case_key);
  v_ak       text := upper(btrim(p_appeal_key));
  v_appeal   jsonb;
  v_order    jsonb;
  v_case     jsonb;
  v_notices  uuid[];
  v_items    uuid[];
  v_caseids  text[];
  v_arn      text;
  v_docs     jsonb;
  v_appdocs  jsonb;
  v_replies  jsonb;
  v_issues   jsonb;
  v_drafts   jsonb;
  v_tsq      tsquery;
  v_prec     jsonb := '[]'::jsonb;
  v_notlist  jsonb;
  v_limyears jsonb;
BEGIN
  SELECT a INTO v_appeal FROM jsonb_array_elements(public.notice_case_appeals(p_client_id, v_key)) a WHERE a ->> 'appeal_key' = v_ak LIMIT 1;
  IF v_appeal IS NULL THEN RETURN NULL; END IF;
  v_arn := v_appeal ->> 'arn';
  v_order := public.notice_appeal_order(p_client_id, v_ak);

  SELECT jsonb_strip_nulls(jsonb_build_object('client', c.client_name, 'gstin', c.client_gstin, 'title', c.title, 'forms', c.forms,
           'case_id', c.case_id, 'stage', c.stage_label, 'financial_years', c.financial_years, 'amount_of_demand', c.amount_of_demand,
           'exposure', c.exposure, 'first_issue_date', c.first_issue_date, 'today', c.today_ist))
    INTO v_case FROM public.notice_cases c WHERE c.client_id = p_client_id AND c.case_key = v_key;

  SELECT array_agg(f.id) INTO v_notices FROM public.notice_facts f
   WHERE f.client_id = p_client_id AND public.notice_case_key(f.client_id, f.case_id, f.category, f.id) = v_key;
  SELECT array_agg(fi.id), array_agg(DISTINCT upper(btrim(fi.case_id))) INTO v_items, v_caseids FROM public.gst_case_folder_items fi
   WHERE fi.client_id = p_client_id AND fi.deleted_at IS NULL AND public.notice_case_root(fi.client_id, fi.case_id) = v_key;
  v_caseids := coalesce(v_caseids, '{}') || coalesce((SELECT array_agg(DISTINCT upper(btrim(f.case_id))) FROM public.notice_facts f
                                                       WHERE f.id = ANY (coalesce(v_notices, '{}')) AND f.case_id IS NOT NULL), '{}');

  -- The case's documents as read, oldest first (the story), with what staff named them.
  SELECT jsonb_agg(x.j ORDER BY x.dt NULLS FIRST) INTO v_docs FROM (
    SELECT coalesce(d.doc_date, d.sort_date) AS dt, jsonb_strip_nulls(jsonb_build_object(
             'title', coalesce(l.title, d.title, d.label), 'role', d.role, 'doc_kind', d.doc_kind, 'section', d.folder_section,
             'date', coalesce(d.doc_date, d.sort_date), 'reference', d.reference, 'outcome', d.outcome,
             'evidence', CASE WHEN coalesce(l.is_evidence, d.role = 'reply_support') THEN coalesce(l.evidence_type, 'supporting') END,
             'staff_note', l.note, 'summary', left(d.summary, 2000), 'key_facts', d.key_facts,
             'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'para', p ->> 'para', 'text', left(p ->> 'text', 500)))
                              FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                    LIMIT 12) pp))) AS j
      FROM public.ai_documents d
      LEFT JOIN public.case_document_labels l ON l.client_id = d.client_id AND l.doc_key = d.url
      LEFT JOIN public.gst_case_folder_items fi ON fi.id = d.folder_item_id
     WHERE d.client_id = p_client_id AND d.status = 'done' AND d.source <> 'workspace'
       AND (d.notice_id = ANY (coalesce(v_notices, '{}')) OR d.folder_item_id = ANY (coalesce(v_items, '{}')))
       AND (v_arn IS NULL OR fi.id IS NULL OR upper(btrim(fi.case_id)) <> v_arn)
       AND (fi.id IS NULL OR upper(btrim(coalesce(fi.reference_number, ''))) <> v_ak OR upper(coalesce(fi.folder_section, '')) IN ('APLCN', 'REPLY', 'REPLIES'))
     ORDER BY public.ai_role_priority(d.role) DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST
     LIMIT 30) x;

  -- The appeal's own papers on the portal (its APL-01, the grounds as filed, annexures).
  IF v_arn IS NOT NULL THEN
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('title', coalesce(d.title, d.label), 'date', coalesce(d.doc_date, d.sort_date),
             'summary', left(d.summary, 1500),
             'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'para', p ->> 'para', 'text', left(p ->> 'text', 900)))
                              FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                    LIMIT 30) pp))))
      INTO v_appdocs
      FROM public.ai_documents d JOIN public.gst_case_folder_items fi ON fi.id = d.folder_item_id
     WHERE d.client_id = p_client_id AND d.status = 'done' AND fi.deleted_at IS NULL AND upper(btrim(fi.case_id)) = v_arn;
  END IF;

  -- The firm's replies in the case (the latest draft of each notice) and the issues with staff's positions.
  SELECT jsonb_agg(jsonb_build_object('notice', coalesce(f.form_code, 'Notice') || coalesce(' ' || f.reference_number, ''),
           'date', f.issue_date, 'status', d.status, 'body', left(d.body, 20000)) ORDER BY f.issue_date NULLS FIRST)
    INTO v_replies
    FROM public.notice_facts f
    JOIN public.gst_notices gn ON gn.id = f.id
    JOIN LATERAL (SELECT * FROM public.notice_drafts nd WHERE nd.notice_id = f.id AND btrim(coalesce(nd.body, '')) <> ''
                   ORDER BY (nd.status = 'filed' OR nd.id = gn.filed_draft_id) DESC, nd.version DESC LIMIT 1) d ON true
   WHERE f.id = ANY (coalesce(v_notices, '{}'));
  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('notice', f.form_code, 'seq', ni.seq, 'title', ni.title, 'issue_code', ni.issue_code,
           'detail', left(ni.detail, 800), 'amount', ni.amount, 'explained_amount', ni.explained_amount, 'status', ni.status,
           'position', left(ni.position, 2000))) ORDER BY f.issue_date NULLS FIRST, ni.seq)
    INTO v_issues
    FROM public.notice_issues ni JOIN public.notice_facts f ON f.id = ni.notice_id
   WHERE ni.notice_id = ANY (coalesce(v_notices, '{}'));

  -- The case's notices and orders (the limitation test reads the show cause notice's date, section and year),
  -- and the limitation years as signed off (gst_limitation_years, 20261026100000).
  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('form_code', g.form_code, 'reference_number', g.reference_number,
           'issue_date', g.issue_date, 'section_of_law', g.section_of_law, 'financial_year', g.financial_year,
           'period_from', g.period_from, 'period_to', g.period_to, 'amount_of_demand', g.amount_of_demand,
           'reply_date', f.reply_date, 'hearing_date', f.hearing_date)) ORDER BY g.issue_date NULLS FIRST)
    INTO v_notlist
    FROM public.notice_facts f JOIN public.gst_notices g ON g.id = f.id
   WHERE f.id = ANY (coalesce(v_notices, '{}'));
  IF to_regclass('public.gst_limitation_years') IS NOT NULL THEN
    EXECUTE 'SELECT jsonb_agg(to_jsonb(y)) FROM public.gst_limitation_years y' INTO v_limyears;
  END IF;

  -- The appeal's drafts as they stand (grounds build on the facts, the submission on both).
  SELECT jsonb_object_agg(d.doc_type, jsonb_build_object('version', d.version, 'status', d.status, 'body', left(d.body, 30000)))
    INTO v_drafts
    FROM (SELECT DISTINCT ON (doc_type) * FROM public.notice_appeal_drafts dd
           WHERE dd.client_id = p_client_id AND dd.appeal_key = v_ak ORDER BY doc_type, version DESC) d;

  -- Precedents: the firm's appeals and replies on other cases, closest to the order first.
  SELECT (SELECT string_agg(quote_literal(u.lexeme), ' | ')
            FROM unnest(to_tsvector('english'::regconfig, left(concat_ws(' ', v_order ->> 'reading', v_order ->> 'description',
                   (SELECT string_agg(concat_ws(' ', e ->> 'summary', (SELECT string_agg(p ->> 'text', ' ') FROM jsonb_array_elements(coalesce(e -> 'paragraphs', '[]'::jsonb)) p)), ' ')
                      FROM jsonb_array_elements(coalesce(v_order -> 'documents', '[]'::jsonb)) e),
                   (SELECT string_agg(x, ' ') FROM jsonb_array_elements_text(coalesce(v_appeal -> 'issues', '[]'::jsonb)) x)), 8000))) u
           WHERE length(u.lexeme) > 3)::tsquery
    INTO v_tsq;

  IF v_tsq IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(p.j ORDER BY p.score DESC), '[]'::jsonb) INTO v_prec FROM (
      -- The firm's appeals filed on other cases (their APL-01 papers as read).
      (SELECT ts_rank_cd(to_tsvector('english'::regconfig, left(concat_ws(' ', d.title, d.summary,
                (SELECT string_agg(p ->> 'text', ' ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p)), 60000)), v_tsq, 32)
              + CASE WHEN d.client_id = p_client_id THEN 0.1 ELSE 0 END AS score,
              jsonb_strip_nulls(jsonb_build_object('id', d.id, 'kind', 'filed_appeal', 'same_client', d.client_id = p_client_id,
                'title', coalesce(d.title, d.label), 'date', coalesce(d.doc_date, d.sort_date), 'summary', left(d.summary, 1200),
                'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'text', left(p ->> 'text', 900)))
                                 FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                       LIMIT 14) pp))) AS j
         FROM public.ai_documents d
         JOIN public.gst_case_folder_items fi ON fi.id = d.folder_item_id AND fi.deleted_at IS NULL
         JOIN public.clients c ON c.id = d.client_id
        WHERE d.status = 'done' AND d.role = 'application' AND upper(coalesce(fi.folder_section, '')) = 'APLCN'
          AND public.notice_is_appeal_form(fi.raw_json)
          AND NOT (d.client_id = p_client_id AND upper(btrim(coalesce(d.case_id, ''))) = ANY (v_caseids))
          AND (d.client_id = p_client_id OR c.ai_learning OR d.learning_included)
          AND NOT coalesce(c.ai_opt_out, false) AND public.gst_client_in_scope(d.client_id)
          AND to_tsvector('english'::regconfig, left(concat_ws(' ', d.title, d.summary), 20000)) @@ v_tsq
        ORDER BY 1 DESC LIMIT 4)
      UNION ALL
      -- The firm's replies on other cases (how it argued the same points before).
      (SELECT ts_rank_cd(to_tsvector('english'::regconfig, left(concat_ws(' ', d.title, d.summary,
                (SELECT string_agg(p ->> 'text', ' ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p)), 60000)), v_tsq, 32)
              + CASE WHEN d.client_id = p_client_id THEN 0.1 ELSE 0 END,
              jsonb_strip_nulls(jsonb_build_object('id', d.id, 'kind', 'reply', 'same_client', d.client_id = p_client_id,
                'title', coalesce(d.title, d.label), 'date', coalesce(d.doc_date, d.sort_date), 'summary', left(d.summary, 1200),
                'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'text', left(p ->> 'text', 900)))
                                 FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                       LIMIT 10) pp)))
         FROM public.ai_documents d
         JOIN public.clients c ON c.id = d.client_id
        WHERE d.status = 'done' AND d.role = 'reply' AND d.source <> 'workspace'
          AND NOT (d.client_id = p_client_id AND (upper(btrim(coalesce(d.case_id, ''))) = ANY (v_caseids) OR d.notice_id = ANY (coalesce(v_notices, '{}'))))
          AND (d.client_id = p_client_id OR c.ai_learning OR d.learning_included)
          AND NOT coalesce(c.ai_opt_out, false) AND public.gst_client_in_scope(d.client_id)
          AND to_tsvector('english'::regconfig, left(concat_ws(' ', d.title, d.summary), 20000)) @@ v_tsq
        ORDER BY 1 DESC LIMIT 3)
      UNION ALL
      -- Appeal documents of the same kind the firm marked final on other appeals.
      (SELECT ts_rank_cd(ad.search, v_tsq, 32) + 0.2 + CASE WHEN ad.client_id = p_client_id THEN 0.1 ELSE 0 END,
              jsonb_build_object('id', ad.id, 'kind', 'final_' || ad.doc_type, 'same_client', ad.client_id = p_client_id,
                'title', CASE ad.doc_type WHEN 'facts' THEN 'Statement of facts' WHEN 'grounds' THEN 'Grounds of appeal' ELSE 'Written submission' END
                         || ' against ' || ad.appeal_key, 'date', ad.created_at::date, 'body', left(ad.body, 9000))
         FROM (SELECT DISTINCT ON (dd.client_id, dd.appeal_key) dd.* FROM public.notice_appeal_drafts dd
                WHERE dd.status = 'final' AND dd.doc_type = p_doc_type AND NOT (dd.client_id = p_client_id AND dd.appeal_key = v_ak)
                ORDER BY dd.client_id, dd.appeal_key, dd.version DESC) ad
         JOIN public.clients c ON c.id = ad.client_id
        WHERE (ad.client_id = p_client_id OR c.ai_learning) AND NOT coalesce(c.ai_opt_out, false)
          AND public.gst_client_in_scope(ad.client_id) AND ad.search @@ v_tsq
        ORDER BY 1 DESC LIMIT 2)
    ) p;
  END IF;

  RETURN jsonb_strip_nulls(jsonb_build_object(
    'doc_type', p_doc_type, 'case', v_case, 'appeal', v_appeal, 'order', v_order,
    'documents', coalesce(v_docs, '[]'::jsonb), 'appeal_documents', coalesce(v_appdocs, '[]'::jsonb),
    'replies', coalesce(v_replies, '[]'::jsonb), 'issues', coalesce(v_issues, '[]'::jsonb),
    'drafts', coalesce(v_drafts, '{}'::jsonb), 'precedents', v_prec,
    'notices', coalesce(v_notlist, '[]'::jsonb), 'limitation_years', coalesce(v_limyears, '[]'::jsonb)));
END;
$$;

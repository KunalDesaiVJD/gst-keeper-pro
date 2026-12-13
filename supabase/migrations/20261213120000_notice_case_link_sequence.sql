-- Linked cases follow the statutory sequence by themselves (asked by the firm, 13 Dec 2026:
-- "ASMT-10, DRC-01, DRC-01A or any other forms related to litigation can be easily
-- identifiable from ARN, subject matter, amount, year ... prevent human intervention").
--
-- Why SBL-GJ's ASMT-10 AD240721008184I (FY 2018-19) waited for a person: the DRC case
-- AD241221006984D (DRC-01A, DRC-01, DRC-07, FY 2018-19) holds the ASMT-11 reply that names
-- the ASMT-10 ZD2407210124015, so the linker found the pair. But a pair that is neither an
-- appeal, waiver, rectification nor a refund filed again was scored as "only related"
-- (85 - 10 = 75), under the 90% bar of section 28, and sent to Links to check. The scrutiny
-- (s.61, ASMT-10), audit (s.65, ADT-02) or intimation (DRC-01A, rule 142(1A)) that comes
-- before a show cause notice of the same year is not "only related": it is the first step
-- of that proceeding.
--
-- 1. notice_case_link_confidence scores the statutory sequence: a pre-notice step
--    (notice_pre_scn_forms) followed by a show cause proceeding (notice_proceeding_forms),
--    in that order, with the earlier step's own number on the later case's papers, scores
--    as a step of one proceeding (+22, the "only related" penalty gone) and +3 for the same
--    financial year; a different financial year -30. A notice reference of the scrutiny on
--    the DRC papers is 98 to 99, linked by itself.
--    Where no number is shared, the show cause papers (what the AI read in them, the portal
--    detail) citing the scrutiny's form and date ("ASMT-10 dated 13/07/2021"), in the same
--    year, while the scrutiny was not closed (ASMT-12, ADT closure, dropped) scores 93.
--    Where nothing on the papers ties them, the only scrutiny of a year before a show cause
--    notice and that notice the only one of the year after it (within 400 days, scrutiny not
--    closed) scores 90 (notice_case_sole_sequence): nothing else on the record could be it.
--    The same refund (type and period, notice_refund_ident) filed again after the first,
--    linked by a number of the first, scores +15 (rule 90(3) / 93): 90.
-- 2. notice_case_links_refresh adds the form-and-date and sole-pair links (only where one show cause case
--    cites one scrutiny: two cases citing one scrutiny, or one case citing two, wait).
-- 3. Two show cause proceedings are two cases (sections 73, 74, 74A; section 37 of the
--    positions): an automatic link between two of them is kept apart by the system, with
--    the reason, and never sent to a person (notice_case_links_gate, notice_case_links_law).
-- 4. notice_case_link_candidates: a scrutiny before a show cause notice is suggested as
--    such ("issued N days after the scrutiny", never "after the order" when there is no
--    order), a closed scrutiny is not suggested, and two show cause proceedings are never
--    suggested together.
-- 5. The open low-confidence items are re-scored: SBL-GJ's ASMT-10 is linked, the two
--    proceeding-to-proceeding pairs are kept apart.
--
-- Idempotent: CREATE OR REPLACE only, and a refresh. Read section 42 of
-- docs/NOTICES_LITIGATION_POSITIONS.md.

-- ─────────────────────────────────────────────────────────────────────────────
-- 0. Helpers
-- ─────────────────────────────────────────────────────────────────────────────

-- The first notice of a case of a pre-notice step (not a reminder): its form, number and date.
CREATE OR REPLACE FUNCTION public.notice_case_pre_scn_head(p_client_id uuid, p_case_key text)
RETURNS TABLE(form_code text, reference_number text, issue_date date, closed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH n AS (
    SELECT f.form_code, f.reference_number, f.issue_date, f.description
      FROM public.notice_facts f
     WHERE f.client_id = p_client_id
       AND public.notice_case_key(f.case_id, f.category, f.id) = p_case_key
  )
  SELECT h.form_code, h.reference_number, h.issue_date,
         EXISTS (SELECT 1 FROM n WHERE n.form_code IN ('ASMT-12', 'ADT-CLOSURE', 'DROPPED'))
           OR EXISTS (SELECT 1 FROM public.gst_case_folder_items fi
                       WHERE fi.client_id = p_client_id AND fi.deleted_at IS NULL AND fi.case_id = p_case_key
                         AND upper(coalesce(fi.raw_json ->> 'formNo', '')) LIKE '%ASMT-12%')
    FROM (SELECT * FROM n
           WHERE n.form_code = ANY (public.notice_pre_scn_forms())
             AND n.form_code NOT IN ('ASMT-11', 'ASMT-12', 'ADT-CLOSURE', 'SUMMONS')
             AND coalesce(n.description, '') NOT ILIKE '%reminder%'
           ORDER BY n.issue_date NULLS LAST, n.reference_number
           LIMIT 1) h
$$;
REVOKE ALL ON FUNCTION public.notice_case_pre_scn_head(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_pre_scn_head(uuid, text) TO service_role;

-- Do the papers of a case cite a form of a given date ("ASMT-10 dated 13/07/2021")?
-- Read from what the AI read in its documents, its notices' text and portal detail, and its
-- case folder: the form and the date in the same paper.
CREATE OR REPLACE FUNCTION public.notice_case_cites_form_date(p_client_id uuid, p_case_key text, p_form text, p_date date)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH pat AS (
    SELECT '(^|[^A-Z0-9])' || replace(upper(p_form), '-', '[- ]?') || '([^0-9]|$)' AS f,
           '(' || array_to_string(ARRAY[
             to_char(p_date, 'DD/MM/YYYY'), to_char(p_date, 'FMDD/FMMM/YYYY'),
             to_char(p_date, 'DD-MM-YYYY'), to_char(p_date, 'DD\.MM\.YYYY'),
             to_char(p_date, 'YYYY-MM-DD'),
             to_char(p_date, 'FMDD Mon,? YYYY'), to_char(p_date, 'DD-Mon-YYYY'), to_char(p_date, 'FMDD Month,? YYYY')
           ], '|') || ')' AS d
  ), papers AS (
    SELECT concat_ws(' ', d.title, d.summary, d.overview::text) AS t
      FROM public.ai_documents d
     WHERE d.client_id = p_client_id AND d.case_id = p_case_key AND d.status = 'done'
    UNION ALL
    SELECT concat_ws(' ', g.description, g.remarks, g.portal_detail::text)
      FROM public.gst_notices g
     WHERE g.client_id = p_client_id AND g.case_id = p_case_key AND g.deleted_at IS NULL
    UNION ALL
    SELECT fi.raw_json::text
      FROM public.gst_case_folder_items fi
     WHERE fi.client_id = p_client_id AND fi.case_id = p_case_key AND fi.deleted_at IS NULL
  )
  SELECT p_form IS NOT NULL AND p_date IS NOT NULL
     AND EXISTS (SELECT 1 FROM papers, pat WHERE upper(papers.t) ~ pat.f AND papers.t ~* pat.d)
$$;
REVOKE ALL ON FUNCTION public.notice_case_cites_form_date(uuid, text, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_cites_form_date(uuid, text, text, date) TO service_role;

-- The only scrutiny, audit or intimation of a year before a show cause notice, and that
-- notice the only one of the year after it, within 400 days, the scrutiny not closed:
-- under sections 61 and 73 / 74 the notice is what the scrutiny led to, and nothing else on
-- the record could be.
CREATE OR REPLACE FUNCTION public.notice_case_sole_sequence(p_client_id uuid, p_child_key text, p_parent_key text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH s AS (
    SELECT * FROM public.notice_case_steps(p_client_id) x WHERE x.own_key NOT LIKE 'N:%'
  ), c AS (
    SELECT * FROM s WHERE s.own_key = p_child_key AND s.step = 'proceeding'
  ), p AS (
    SELECT * FROM s WHERE s.own_key = p_parent_key AND s.step = 'pre_scn'
  ), h AS (
    SELECT * FROM public.notice_case_pre_scn_head(p_client_id, p_parent_key)
  )
  SELECT EXISTS (
    SELECT 1 FROM c, p, h
     WHERE c.financial_year IS NOT NULL AND c.financial_year = p.financial_year
       AND NOT h.closed AND h.issue_date IS NOT NULL AND c.first_date IS NOT NULL
       AND c.first_date >= h.issue_date AND c.first_date - h.issue_date <= 400
       AND (SELECT count(*) FROM s x WHERE x.step = 'proceeding' AND x.financial_year = p.financial_year
               AND x.first_date >= h.issue_date) = 1
       AND (SELECT count(*) FROM s x WHERE x.step = 'pre_scn' AND x.financial_year = c.financial_year
               AND x.first_date <= c.first_date) = 1)
$$;
REVOKE ALL ON FUNCTION public.notice_case_sole_sequence(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_sole_sequence(uuid, text, text) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Confidence: the number rule as before (now _base), then the sequence of the law
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_case_link_confidence_base(p_client_id uuid, p_child_key text, p_parent_key text, p_kind text)
RETURNS TABLE(confidence integer, reasons text[], shared integer, best_ref text, top_points integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH i AS (
    SELECT * FROM public.notice_case_numbers(p_client_id) x WHERE x.own_key IN (p_child_key, p_parent_key)
  ), sh AS (
    SELECT i.ident,
           bool_or(i.is_notice_ref) AS notice_ref,
           bool_or(i.ident IN (upper(p_child_key), upper(p_parent_key))) AS case_id,
           bool_or(i.owns) AS owned
      FROM i
     GROUP BY i.ident
    HAVING count(DISTINCT i.own_key) = 2
  ), typed AS (
    SELECT sh.*,
           EXISTS (SELECT 1 FROM public.notice_facts f
                    WHERE f.client_id = p_client_id AND f.form_code = ANY (public.notice_order_forms())
                      AND public.notice_case_key(f.case_id, f.category, f.id) IN (p_child_key, p_parent_key)
                      AND sh.ident IN (upper(btrim(coalesce(f.reference_number, ''))), upper(btrim(coalesce(f.order_number, '')))))
           OR EXISTS (SELECT 1 FROM public.gst_case_folder_items fi
                       WHERE fi.client_id = p_client_id AND fi.deleted_at IS NULL AND fi.case_id IN (p_child_key, p_parent_key)
                         AND upper(coalesce(fi.folder_section, '')) IN ('ORDRS', 'ORDER', 'ORDERS')
                         AND upper(btrim(coalesce(fi.reference_number, ''))) = sh.ident) AS is_order
      FROM sh
  ), best AS (
    SELECT t.*, CASE WHEN t.is_order THEN 95 WHEN t.case_id THEN 90 WHEN t.notice_ref THEN 85 WHEN t.owned THEN 75 ELSE 60 END AS pts
      FROM typed t
  ), top AS (
    SELECT * FROM best ORDER BY pts DESC, ident LIMIT 1
  ), m AS (
    SELECT (SELECT p.marker FROM public.notice_case_parts(p_client_id) p WHERE p.own_key = p_child_key) AS child_marker
  )
  SELECT greatest(0, least(99,
           coalesce((SELECT pts FROM top), 0)
           + CASE WHEN (SELECT count(*) FROM best) >= 2 THEN 4 ELSE 0 END
           + CASE WHEN (SELECT child_marker FROM m) IS NOT NULL AND coalesce((SELECT is_order FROM top), false) THEN 3 ELSE 0 END
           - CASE WHEN coalesce(p_kind, 'related') = 'related' AND p_child_key NOT LIKE 'N:%' AND p_parent_key NOT LIKE 'N:%' THEN 10 ELSE 0 END))::int,
         array_remove(ARRAY[
           CASE WHEN (SELECT is_order FROM top) THEN (SELECT ident FROM top) || ' is the order of one case, named on the papers of the other'
                WHEN (SELECT case_id FROM top) THEN (SELECT ident FROM top) || ', the case ID of one, is on the papers of the other'
                WHEN (SELECT notice_ref FROM top) THEN (SELECT ident FROM top) || ', a notice of one case, is on the papers of the other'
                WHEN (SELECT ident FROM top) IS NOT NULL THEN (SELECT ident FROM top) || ' is on the papers of both cases, but is neither''s order, notice or case ID'
                ELSE 'the two cases carry no number in common' END,
           CASE WHEN (SELECT count(*) FROM best) >= 2 THEN (SELECT count(*) FROM best) || ' numbers in common' END,
           CASE WHEN (SELECT child_marker FROM m) IS NOT NULL AND coalesce((SELECT is_order FROM top), false)
                THEN CASE (SELECT child_marker FROM m) WHEN 'appeal' THEN 'an appeal' WHEN 'waiver' THEN 'a waiver application' ELSE 'a rectification' END
                     || ' naming that order' END,
           CASE WHEN coalesce(p_kind, 'related') = 'related' AND p_child_key NOT LIKE 'N:%' AND p_parent_key NOT LIKE 'N:%'
                THEN 'only related: neither is an appeal, waiver, rectification or a refund filed again' END
         ], NULL),
         (SELECT count(*)::int FROM best),
         (SELECT ident FROM top),
         coalesce((SELECT pts FROM top), 0)
$$;
REVOKE ALL ON FUNCTION public.notice_case_link_confidence_base(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_link_confidence_base(uuid, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.notice_case_link_confidence(p_client_id uuid, p_child_key text, p_parent_key text, p_kind text)
RETURNS TABLE(confidence integer, reasons text[], shared integer, best_ref text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  b      record;
  cs     record;
  ps     record;
  h      record;
  st     record;
  v_hc   boolean := false;
  v_hp   boolean := false;
  v_conf int;
  v_rs   text[];
  v_fy   text;
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'related');
  v_href text;
BEGIN
  SELECT * INTO b FROM public.notice_case_link_confidence_base(p_client_id, p_child_key, p_parent_key, v_kind);
  v_conf := b.confidence;
  v_rs := coalesce(b.reasons, '{}');

  IF v_kind = 'related' AND p_child_key NOT LIKE 'N:%' AND p_parent_key NOT LIKE 'N:%' THEN
    -- One read of the steps for both cases (it reads every notice of the client).
    FOR st IN SELECT s.own_key, s.step, s.first_date, s.financial_year, s.form_code
                FROM public.notice_case_steps(p_client_id) s WHERE s.own_key IN (p_child_key, p_parent_key) LOOP
      IF st.own_key = p_child_key THEN cs := st; v_hc := true; ELSE ps := st; v_hp := true; END IF;
    END LOOP;
    IF NOT (v_hc AND v_hp) THEN
      confidence := greatest(0, least(99, v_conf)); reasons := v_rs; shared := b.shared; best_ref := b.best_ref;
      RETURN NEXT;
      RETURN;
    END IF;
    -- The statutory sequence: a scrutiny, audit or intimation, then the show cause notice it led to.
    IF ps.step = 'pre_scn' AND cs.step = 'proceeding'
       AND (ps.first_date IS NULL OR cs.first_date IS NULL OR ps.first_date <= cs.first_date) THEN
      SELECT * INTO h FROM public.notice_case_pre_scn_head(p_client_id, p_parent_key);
      v_href := h.reference_number;
      v_fy := CASE WHEN ps.financial_year IS NOT NULL AND cs.financial_year IS NOT NULL
                   THEN CASE WHEN ps.financial_year = cs.financial_year THEN 'same' ELSE 'other' END END;
      IF b.top_points >= 75 THEN
        v_conf := b.confidence + 22;
      ELSIF b.top_points < 75 AND h.form_code IS NOT NULL AND v_fy = 'same' AND NOT coalesce(h.closed, false)
            AND public.notice_case_cites_form_date(p_client_id, p_child_key, h.form_code, h.issue_date) THEN
        v_conf := 90;
        v_rs := ARRAY['the papers of ' || p_child_key || ' cite the ' || h.form_code || ' of ' || to_char(h.issue_date, 'DD Mon YYYY')
                      || ' by its form and date'];
      ELSIF b.top_points < 75 AND v_fy = 'same' AND public.notice_case_sole_sequence(p_client_id, p_child_key, p_parent_key) THEN
        v_conf := 87;
        v_rs := ARRAY['the only ' || coalesce(h.form_code, 'scrutiny') || ' of ' || cs.financial_year
                      || ' before this show cause notice, and the only show cause notice of ' || cs.financial_year
                      || ' after it (within 400 days, the scrutiny not closed)'];
      ELSE
        v_conf := b.confidence + 10;   -- a step of one proceeding, not "only related"; still short of sure
      END IF;
      v_conf := v_conf + CASE v_fy WHEN 'same' THEN 3 WHEN 'other' THEN -30 ELSE 0 END;
      v_rs := array_remove(v_rs, 'only related: neither is an appeal, waiver, rectification or a refund filed again')
        || ('statutory sequence: the ' || coalesce(h.form_code, ps.form_code, 'scrutiny')
            || CASE coalesce(h.form_code, ps.form_code) WHEN 'ASMT-10' THEN ' scrutiny (s.61)' WHEN 'ADT-02' THEN ' audit (s.65)'
                    WHEN 'ADT-01' THEN ' audit (s.65)' WHEN 'DRC-01A' THEN ' intimation (rule 142(1A))' ELSE '' END
            || coalesce(' of ' || to_char(coalesce(h.issue_date, ps.first_date), 'DD Mon YYYY'), '')
            || ', then the show cause proceeding' || coalesce(' of ' || to_char(cs.first_date, 'DD Mon YYYY'), ''))
        || CASE v_fy WHEN 'same' THEN ARRAY['same financial year ' || cs.financial_year]
                     WHEN 'other' THEN ARRAY['different financial years (' || ps.financial_year || ' and ' || cs.financial_year || ')']
                     ELSE '{}'::text[] END;
    END IF;
  ELSIF v_kind = 'reapplication' THEN
    -- The same refund (type and period) filed again after the first, named by a number of the first.
    IF b.top_points >= 75 AND EXISTS (
         SELECT 1 FROM public.notice_refund_ident(p_client_id, p_child_key) c
           JOIN public.notice_refund_ident(p_client_id, p_parent_key) q ON true
          WHERE c.refund_type IS NOT NULL AND c.refund_type = q.refund_type
            AND c.period_from IS NOT NULL AND c.period_from = q.period_from
            AND c.period_to IS NOT DISTINCT FROM q.period_to) THEN
      v_conf := b.confidence + 15;
      v_rs := v_rs || 'the same refund (type and period) filed again (rule 90(3))'::text;
    END IF;
  END IF;

  confidence := greatest(0, least(99, v_conf));
  reasons := v_rs;
  shared := b.shared;
  best_ref := coalesce(b.best_ref, v_href);
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.notice_case_link_confidence(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_link_confidence(uuid, text, text, text) TO service_role;
COMMENT ON FUNCTION public.notice_case_link_confidence(uuid, text, text, text) IS
  'How sure an automatic link is (0-99): the strongest number both cases carry (notice_case_link_confidence_base), then the statutory sequence (scrutiny / audit / intimation before its show cause notice; a refund filed again). 20261213120000.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Two show cause proceedings are kept apart by the system, not sent to a person
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_case_link_two_scns(p_client_id uuid, p_child_key text, p_parent_key text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT count(*) = 2 FROM public.notice_case_steps(p_client_id) s
   WHERE s.own_key IN (p_child_key, p_parent_key) AND s.step = 'proceeding'
$$;
REVOKE ALL ON FUNCTION public.notice_case_link_two_scns(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_link_two_scns(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.notice_case_link_keep_apart(p_client_id uuid, p_child_key text, p_parent_key text, p_kind text,
                                                              p_via_ref text, p_reasons text[])
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public
AS $$
  INSERT INTO public.notice_case_link_reviews AS r
         (client_id, issue, child_key, parent_key, kind, confidence, reasons, via_ref, status, proposed_at, decided_at, decided_by_name)
  VALUES (p_client_id, 'low_confidence', p_child_key, p_parent_key, p_kind, 0,
          ARRAY['Kept apart by the system: two show cause notices are two proceedings (sections 73, 74 and 74A), each ending in its own order, even for the same year']
            || coalesce(p_reasons, '{}'),
          p_via_ref, 'not_linked', now(), now(), 'System (GST law)')
  ON CONFLICT (client_id, issue, child_key, parent_key) DO UPDATE
     SET kind = excluded.kind, confidence = 0, reasons = excluded.reasons, via_ref = excluded.via_ref, proposed_at = now(),
         status = CASE WHEN r.status = 'open' THEN 'not_linked' ELSE r.status END,
         decided_at = CASE WHEN r.status = 'open' THEN now() ELSE r.decided_at END,
         decided_by_name = CASE WHEN r.status = 'open' THEN 'System (GST law)' ELSE r.decided_by_name END
$$;
REVOKE ALL ON FUNCTION public.notice_case_link_keep_apart(uuid, text, text, text, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_link_keep_apart(uuid, text, text, text, text, text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.notice_case_links_gate()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  c record;
BEGIN
  IF NEW.source IS DISTINCT FROM 'auto' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO c FROM public.notice_case_link_confidence(NEW.client_id, NEW.child_key, NEW.parent_key, NEW.kind);
  IF coalesce(c.confidence, 0) >= public.notice_case_link_min_confidence() THEN
    NEW.score := c.confidence;
    -- A related link says why in the words of the law (the sequence); the others keep the number.
    NEW.reason := CASE WHEN coalesce(NEW.kind, 'related') = 'related' THEN array_to_string(c.reasons, '; ')
                       ELSE coalesce(NEW.reason, array_to_string(c.reasons, '; '))
                            || CASE WHEN 'the same refund (type and period) filed again (rule 90(3))' = ANY (c.reasons)
                                    THEN '; the same refund (type and period) filed again (rule 90(3))' ELSE '' END END
                  || ' (' || c.confidence || '% sure)';
    RETURN NEW;
  END IF;
  IF coalesce(NEW.kind, 'related') = 'related' AND public.notice_case_link_two_scns(NEW.client_id, NEW.child_key, NEW.parent_key) THEN
    PERFORM public.notice_case_link_keep_apart(NEW.client_id, NEW.child_key, NEW.parent_key, NEW.kind,
                                               coalesce(NEW.via_ref, c.best_ref), c.reasons);
    RETURN NULL;
  END IF;
  INSERT INTO public.notice_case_link_reviews AS r
         (client_id, issue, child_key, parent_key, kind, confidence, reasons, via_ref, status, proposed_at)
  VALUES (NEW.client_id, 'low_confidence', NEW.child_key, NEW.parent_key, NEW.kind, coalesce(c.confidence, 0), c.reasons,
          coalesce(NEW.via_ref, c.best_ref), 'open', now())
  ON CONFLICT (client_id, issue, child_key, parent_key) DO UPDATE
     SET kind = excluded.kind, confidence = excluded.confidence, reasons = excluded.reasons, via_ref = excluded.via_ref,
         proposed_at = now();
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.notice_case_links_law()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v      jsonb;
  v_law  text;
  v_over text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.parent_key IS NOT DISTINCT FROM OLD.parent_key AND NEW.kind IS NOT DISTINCT FROM OLD.kind THEN
    RETURN NEW;
  END IF;
  IF NEW.source = 'auto' AND coalesce(NEW.kind, 'related') <> 'related' THEN
    RETURN NEW;
  END IF;
  v := public.notice_case_link_check(NEW.client_id, NEW.child_key, NEW.parent_key, NEW.kind);
  IF NOT coalesce((v ->> 'against_law')::boolean, false) THEN
    RETURN NEW;
  END IF;
  SELECT string_agg(x ->> 'text', ' ') INTO v_law FROM jsonb_array_elements(v -> 'problems') x WHERE x ->> 'level' = 'law';

  IF NEW.source = 'auto' THEN
    -- Two show cause notices linked straight to each other: the law decides, nobody is asked.
    IF public.notice_case_link_two_scns(NEW.client_id, NEW.child_key, NEW.parent_key) THEN
      PERFORM public.notice_case_link_keep_apart(NEW.client_id, NEW.child_key, NEW.parent_key, NEW.kind, NEW.via_ref,
                                                 CASE WHEN NEW.reason IS NOT NULL THEN ARRAY[NEW.reason] ELSE '{}'::text[] END);
      RETURN NULL;
    END IF;
    -- Otherwise (one scrutiny that two show cause cases both cite): a person sees why.
    INSERT INTO public.notice_case_link_reviews AS r
           (client_id, issue, child_key, parent_key, kind, confidence, reasons, via_ref, status, proposed_at)
    VALUES (NEW.client_id, 'low_confidence', NEW.child_key, NEW.parent_key, NEW.kind, 0,
            ARRAY['Against GST law: ' || v_law] || CASE WHEN NEW.reason IS NOT NULL THEN ARRAY[NEW.reason] ELSE '{}'::text[] END,
            NEW.via_ref, 'open', now())
    ON CONFLICT (client_id, issue, child_key, parent_key) DO UPDATE
       SET kind = excluded.kind, confidence = 0, reasons = excluded.reasons, via_ref = excluded.via_ref, proposed_at = now();
    RETURN NULL;
  END IF;

  v_over := nullif(btrim(coalesce(current_setting('app.case_link_override', true), '')), '');
  IF v_over IS NULL THEN
    RAISE EXCEPTION 'Not linked, against GST law: %', v_law
      USING ERRCODE = 'P0001', HINT = 'Link from the case page: it shows why and takes a reason to link anyway.';
  END IF;
  NEW.reason := coalesce(NEW.reason, 'Linked by a person') || '. Linked against the rule (the law check said: '
    || (SELECT string_agg(x ->> 'code', ', ') FROM jsonb_array_elements(v -> 'problems') x WHERE x ->> 'level' = 'law')
    || '). Reason given: ' || left(v_over, 300);
  RETURN NEW;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The refresh: as before, then the scrutinies cited by form and date
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_case_links_refresh_cited(p_client_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_n int := 0;
  r   record;
BEGIN
  FOR r IN
    WITH s AS (
      SELECT * FROM public.notice_case_steps(p_client_id)
    ), pre AS (
      SELECT s.own_key, s.financial_year, s.first_date, h.form_code, h.reference_number, h.issue_date
        FROM s CROSS JOIN LATERAL public.notice_case_pre_scn_head(p_client_id, s.own_key) h
       WHERE s.step = 'pre_scn' AND s.own_key NOT LIKE 'N:%' AND s.financial_year IS NOT NULL
         AND h.issue_date IS NOT NULL AND NOT h.closed
    ), pro_all AS (
      SELECT s.own_key, s.financial_year, s.first_date
        FROM s WHERE s.step = 'proceeding' AND s.own_key NOT LIKE 'N:%' AND s.financial_year IS NOT NULL
    ), pre_all AS (
      SELECT s.own_key, s.financial_year, s.first_date
        FROM s WHERE s.step = 'pre_scn' AND s.own_key NOT LIKE 'N:%' AND s.financial_year IS NOT NULL
    ), pro AS (
      SELECT pa.* FROM pro_all pa
       WHERE NOT EXISTS (SELECT 1 FROM public.notice_case_links l WHERE l.client_id = p_client_id AND l.child_key = pa.own_key)
    ), cited AS (
      SELECT pro.own_key AS child_key, pre.own_key AS parent_key, pre.form_code, pre.reference_number, pre.issue_date
        FROM pre JOIN pro ON pro.financial_year = pre.financial_year
                         AND coalesce(pre.first_date, DATE '1900-01-01') <= coalesce(pro.first_date, DATE '2999-12-31')
       WHERE -- the sole pair (as notice_case_sole_sequence, read from the steps already in hand)
             (pro.first_date >= pre.issue_date AND pro.first_date - pre.issue_date <= 400
              AND (SELECT count(*) FROM pro_all x WHERE x.financial_year = pre.financial_year AND x.first_date >= pre.issue_date) = 1
              AND (SELECT count(*) FROM pre_all x WHERE x.financial_year = pro.financial_year AND x.first_date <= pro.first_date) = 1)
          OR public.notice_case_cites_form_date(p_client_id, pro.own_key, pre.form_code, pre.issue_date)
    )
    SELECT c.* FROM cited c
     -- One show cause case citing one scrutiny: two either way is for a person.
     WHERE (SELECT count(*) FROM cited x WHERE x.child_key = c.child_key) = 1
       AND (SELECT count(*) FROM cited x WHERE x.parent_key = c.parent_key) = 1
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.notice_case_link_blocks b WHERE b.client_id = p_client_id
                            AND ((b.child_key = r.child_key AND b.parent_key = r.parent_key)
                              OR (b.child_key = r.parent_key AND b.parent_key = r.child_key)));
    CONTINUE WHEN public.notice_case_is_ancestor(p_client_id, r.parent_key, r.child_key);
    INSERT INTO public.notice_case_links (client_id, child_key, parent_key, kind, via_ref, item_id, source, reason, score)
    VALUES (p_client_id, r.child_key, r.parent_key, 'related', r.reference_number, NULL, 'auto', NULL, 100)
    ON CONFLICT (client_id, child_key) DO NOTHING;
    IF FOUND THEN v_n := v_n + 1; END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.notice_case_links_refresh_cited(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notice_case_links_refresh_cited(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.notice_case_links_refresh(p_client_id uuid DEFAULT NULL::uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_n int := 0;
  v_c uuid;
  r   record;
BEGIN
  IF p_client_id IS NULL THEN
    DELETE FROM public.notice_case_links l WHERE l.source = 'auto'
       AND NOT EXISTS (SELECT 1 FROM public.gst_notices g WHERE g.client_id = l.client_id AND g.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.gst_case_folder_items i WHERE i.client_id = l.client_id AND i.deleted_at IS NULL);
    FOR v_c IN
      SELECT g.client_id FROM public.gst_notices g WHERE g.deleted_at IS NULL
      UNION SELECT i.client_id FROM public.gst_case_folder_items i WHERE i.deleted_at IS NULL
    LOOP
      v_n := v_n + public.notice_case_links_refresh(v_c);
    END LOOP;
    RETURN v_n;
  END IF;

  DELETE FROM public.notice_case_links WHERE source = 'auto' AND client_id = p_client_id;
  FOR r IN
    WITH i AS (
      SELECT * FROM public.notice_case_numbers(p_client_id)
    ), ord AS (
      -- The orders of each case: its case folder's Orders tab, and its notices of an order form.
      SELECT DISTINCT upper(btrim(fi.case_id)) AS own_key, upper(btrim(fi.reference_number)) AS ident
        FROM public.gst_case_folder_items fi
       WHERE fi.client_id = p_client_id AND fi.deleted_at IS NULL
         AND upper(coalesce(fi.folder_section, '')) IN ('ORDRS', 'ORDER', 'ORDERS')
         AND nullif(btrim(fi.reference_number), '') IS NOT NULL AND nullif(btrim(fi.case_id), '') IS NOT NULL
      UNION
      SELECT DISTINCT upper(public.notice_case_key(f.case_id, f.category, f.id)), upper(btrim(x.ref))
        FROM public.notice_facts f
        CROSS JOIN LATERAL (VALUES (f.reference_number), (f.order_number)) x(ref)
       WHERE f.client_id = p_client_id AND f.form_code = ANY (public.notice_order_forms())
         AND nullif(btrim(x.ref), '') IS NOT NULL
    ), spread AS (
      -- A number on papers of more than three cases says nothing certain,
      -- unless it is a notice's or an order's own reference (20261211120000):
      -- an order is quoted by its appeal, rectification, payment and recovery
      -- alike, and each of them belongs to the case it is against.
      SELECT i.ident FROM i GROUP BY i.ident
      HAVING count(DISTINCT i.own_key) >= 2
         AND (count(DISTINCT i.own_key) <= 3 OR bool_or(i.is_notice_ref) OR i.ident IN (SELECT o.ident FROM ord o))
    ), p AS (
      SELECT * FROM public.notice_case_parts(p_client_id)
    ), pairs AS (
      SELECT a.own_key AS a_key, b.own_key AS b_key, a.ident,
             bool_or(a.is_notice_ref) AS a_ref, bool_or(b.is_notice_ref) AS b_ref,
             bool_or(a.owns) OR bool_or(b.owns) AS owned,
             (array_agg(a.item_id) FILTER (WHERE a.item_kind = 'document'))[1] AS a_item,
             (array_agg(b.item_id) FILTER (WHERE b.item_kind = 'document'))[1] AS b_item
        FROM i a
        JOIN i b ON b.ident = a.ident AND b.own_key > a.own_key
        JOIN spread s ON s.ident = a.ident
       GROUP BY a.own_key, b.own_key, a.ident
    ), dir AS (
      SELECT pr.*, x.a_child,
             CASE WHEN x.a_child THEN pr.a_key ELSE pr.b_key END AS child_key,
             CASE WHEN x.a_child THEN pr.b_key ELSE pr.a_key END AS parent_key,
             CASE WHEN x.a_child THEN pr.b_ref ELSE pr.a_ref END AS parent_ref,
             CASE WHEN x.a_child THEN pr.a_item ELSE pr.b_item END AS child_item,
             coalesce(pa.refund_app AND pb.refund_app, false) AS both_refunds,
             coalesce(CASE WHEN x.a_child THEN pa.marker ELSE pb.marker END,
                      CASE WHEN pa.refund_app AND pb.refund_app THEN 'reapplication' ELSE 'related' END) AS kind
        FROM pairs pr
        JOIN p pa ON pa.own_key = pr.a_key
        JOIN p pb ON pb.own_key = pr.b_key
        CROSS JOIN LATERAL (SELECT CASE
            -- A case-less notice joins the portal case.
            WHEN pr.a_key LIKE 'N:%' AND pr.b_key NOT LIKE 'N:%' THEN true
            WHEN pr.b_key LIKE 'N:%' AND pr.a_key NOT LIKE 'N:%' THEN false
            -- The appeal (waiver, rectification) belongs to the case it is against.
            WHEN pa.marker IS NOT NULL AND pb.marker IS NULL THEN true
            WHEN pb.marker IS NOT NULL AND pa.marker IS NULL THEN false
            -- Otherwise the later case belongs to the earlier.
            ELSE (coalesce(pa.first_date, DATE '1900-01-01'), pr.a_key) > (coalesce(pb.first_date, DATE '1900-01-01'), pr.b_key)
          END AS a_child) x
       WHERE pr.a_key <> 'REG' AND pr.b_key <> 'REG'
         -- The number must be one of the two cases' own (its ID, a notice or
         -- order of it): a third case's number on both says nothing certain.
         AND pr.owned
         -- An LUT, a voluntary payment or an acceptance is named on many
         -- papers (a refund names its LUT) without belonging to them.
         AND pa.track <> 'other' AND pb.track <> 'other'
    ), dir2 AS (
      SELECT d.*,
             -- The shared number is an order of the parent: an appeal is against it.
             EXISTS (SELECT 1 FROM ord o WHERE o.own_key = upper(d.parent_key) AND o.ident = d.ident) AS parent_order
        FROM dir d
       WHERE NOT d.both_refunds
          -- Refund to refund (10 Dec 2026): only the same claim filed again, or a refund on an order.
          OR EXISTS (SELECT 1 FROM public.notice_refund_ident(p_client_id, d.child_key) c
                       JOIN public.notice_refund_ident(p_client_id, d.parent_key) q ON true
                      WHERE c.refund_type = 'ASSORD'
                         OR (c.refund_type IS NOT NULL AND c.refund_type = q.refund_type
                             AND c.period_from IS NOT NULL AND c.period_from = q.period_from
                             AND c.period_to IS NOT DISTINCT FROM q.period_to))
    )
    SELECT d.child_key, d.parent_key, d.kind,
           -- The number to name: the other case's order, then its notice reference.
           (array_agg(d.ident ORDER BY d.parent_order DESC, d.parent_ref DESC, d.ident))[1] AS via_ref,
           (array_agg(d.child_item ORDER BY d.parent_order DESC, d.parent_ref DESC, d.ident) FILTER (WHERE d.child_item IS NOT NULL))[1] AS item_id,
           bool_or(d.parent_ref) AS parent_ref,
           bool_or(d.parent_order) AS parent_order,
           count(*)::int AS shared
      FROM dir2 d
     GROUP BY d.child_key, d.parent_key, d.kind
     ORDER BY (d.kind <> 'related') DESC, bool_or(d.parent_order) DESC, bool_or(d.parent_ref) DESC, count(*) DESC, d.child_key, d.parent_key
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.notice_case_links l WHERE l.client_id = p_client_id AND l.child_key = r.child_key);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.notice_case_link_blocks b WHERE b.client_id = p_client_id
                            AND ((b.child_key = r.child_key AND b.parent_key = r.parent_key)
                              OR (b.child_key = r.parent_key AND b.parent_key = r.child_key)));
    CONTINUE WHEN public.notice_case_is_ancestor(p_client_id, r.parent_key, r.child_key);
    INSERT INTO public.notice_case_links (client_id, child_key, parent_key, kind, via_ref, item_id, source, reason, score)
    VALUES (p_client_id, r.child_key, r.parent_key, r.kind, r.via_ref, r.item_id, 'auto',
            r.via_ref || CASE WHEN r.parent_order THEN ', an order of the other case,'
                              WHEN r.parent_ref THEN ', the number of a notice or order of the other case,' ELSE '' END
              || ' is on the papers of both cases' || CASE WHEN r.shared > 1 THEN ' (' || r.shared || ' numbers in common)' ELSE '' END,
            100)
    ON CONFLICT (client_id, child_key) DO NOTHING;
    IF FOUND THEN v_n := v_n + 1; END IF;
  END LOOP;

  -- A scrutiny, audit or intimation the show cause papers cite by form and date (20261213120000).
  v_n := v_n + public.notice_case_links_refresh_cited(p_client_id);
  RETURN v_n;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Suggestions: the sequence of the law, never "after the order" without an order
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_case_link_candidates(p_client_id uuid, p_case_key text, p_min int DEFAULT 40)
RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH root AS (
    SELECT public.notice_case_root(p_client_id, p_case_key) AS k
  ), p0 AS (
    SELECT p.*, public.notice_case_root(p_client_id, p.own_key) AS root_key FROM public.notice_case_parts(p_client_id) p
  ), p AS (
    SELECT p0.*,
           CASE WHEN p0.own_key = 'REG' OR p0.track = 'registration' THEN 'registration'
                WHEN p0.marker IS NOT NULL THEN p0.marker
                WHEN p0.own_key LIKE 'N:%' THEN 'notice'
                WHEN p0.refund_app OR p0.track = 'refund' THEN 'refund'
                WHEN p0.forms && public.notice_proceeding_forms() THEN 'proceeding'
                WHEN p0.forms && public.notice_pre_scn_forms() THEN 'pre_scn'
                ELSE 'other' END AS step,
           coalesce(p0.forms && ARRAY['ASMT-12', 'ADT-CLOSURE', 'DROPPED'], false) AS closed_forms
      FROM p0
  ), chain AS (
    -- Does a chain already hold a show cause proceeding? Two never go together (section 37).
    SELECT p.root_key, bool_or(p.step = 'proceeding') AS has_proc FROM p GROUP BY p.root_key
  ), mem AS (
    SELECT * FROM p WHERE p.root_key = (SELECT k FROM root)
  ), oth AS (
    -- Another chain is offered by its root (linking it brings the whole chain).
    SELECT * FROM p WHERE p.root_key <> (SELECT k FROM root) AND p.own_key = p.root_key AND p.own_key <> 'REG'
  ), pairs AS (
    SELECT m.own_key AS member_key, o.own_key AS other_key, m.root_key AS member_root,
           CASE WHEN m.own_key LIKE 'N:%' AND o.own_key NOT LIKE 'N:%' THEN true
                WHEN o.own_key LIKE 'N:%' AND m.own_key NOT LIKE 'N:%' THEN false
                WHEN m.marker IS NOT NULL AND o.marker IS NULL THEN true
                WHEN o.marker IS NOT NULL AND m.marker IS NULL THEN false
                ELSE coalesce(m.first_date, DATE '1900-01-01') >= coalesce(o.first_date, DATE '1900-01-01') END AS member_child
      FROM mem m CROSS JOIN oth o
     WHERE m.own_key <> 'REG'
       AND NOT EXISTS (SELECT 1 FROM public.notice_case_link_blocks b WHERE b.client_id = p_client_id
                         AND ((b.child_key = m.own_key AND b.parent_key = o.own_key) OR (b.child_key = o.own_key AND b.parent_key = m.own_key)))
       AND NOT (coalesce((SELECT c.has_proc FROM chain c WHERE c.root_key = m.root_key), false)
                AND coalesce((SELECT c.has_proc FROM chain c WHERE c.root_key = o.root_key), false))
  ), sides AS (
    SELECT x.member_key, x.other_key,
           CASE WHEN x.member_child THEN x.member_key ELSE x.other_key END AS child_key,
           CASE WHEN x.member_child THEN x.other_key ELSE x.member_key END AS parent_key
      FROM pairs x
     -- A case already linked under another stays there: only a chain's root moves.
     WHERE NOT x.member_child OR x.member_key = x.member_root
  ), scored AS (
    SELECT s.member_key, s.other_key, s.child_key, s.parent_key, sc.gap,
           c.marker AS c_marker, c.refund_app AS c_refund_app, c.about_refund AS c_about_refund, c.financial_year AS c_fy, c.amount AS c_amount,
           par.has_order AS p_has_order, par.order_form AS p_order_form, par.refund_app AS p_refund_app, par.financial_year AS p_fy,
           par.amount AS p_amount, par.refund_rejected AS p_rejected, par.track AS p_track,
           -- The statutory sequence: a scrutiny, audit or intimation, then its show cause notice.
           (par.step = 'pre_scn' AND c.step = 'proceeding') AS seq, par.closed_forms AS p_closed,
           (SELECT f FROM unnest(par.forms) f WHERE f = ANY (public.notice_pre_scn_forms()) AND f NOT IN ('ASMT-11', 'ASMT-12', 'ADT-CLOSURE', 'SUMMONS')
             ORDER BY f LIMIT 1) AS p_pre_form,
           (SELECT count(*) FROM p x WHERE x.step = 'proceeding' AND x.financial_year IS NOT NULL AND x.financial_year = c.financial_year) AS fy_procs,
           NOT EXISTS (SELECT 1 FROM public.notice_case_links l
                        WHERE l.client_id = p_client_id AND l.parent_key = par.own_key AND l.kind = 'appeal') AS p_free,
           o.own_key AS o_key, o.title AS o_title, o.form_code AS o_form, o.forms AS o_forms, o.track AS o_track, o.marker AS o_marker,
           o.is_open AS o_open, o.lead_notice_id AS o_lead, o.first_date AS o_first, o.last_date AS o_last, o.financial_year AS o_fy,
           o.amount AS o_amount, o.has_order AS o_has_order, o.order_form AS o_order_form, o.order_ref AS o_order_ref, o.order_date AS o_order_date,
           o.refund_sanctioned AS o_sanctioned, o.refund_rejected AS o_rejected,
           c.track AS c_track, ci.refund_type AS c_rtype, ci.period_from AS c_pf, ci.period_to AS c_pt,
           pi.refund_type AS p_rtype, pi.period_from AS p_pf, pi.period_to AS p_pt,
           oi.refund_type AS o_rtype, oi.period_from AS o_pf, oi.period_to AS o_pt,
           -- Two refund applications belong together only as the same refund filed again:
           -- the same type of refund for the same (overlapping) period.
           (c.marker IS NULL AND c.refund_app AND par.refund_app) AS refund_pair,
           (ci.refund_type IS NOT NULL AND ci.refund_type = pi.refund_type
            AND ci.period_from <= pi.period_to AND pi.period_from <= ci.period_to) AS same_refund
      FROM sides s
      JOIN p c ON c.own_key = s.child_key
      JOIN p par ON par.own_key = s.parent_key
      JOIN p o ON o.own_key = s.other_key
      LEFT JOIN LATERAL public.notice_refund_ident(p_client_id, c.own_key) ci ON true
      LEFT JOIN LATERAL public.notice_refund_ident(p_client_id, par.own_key) pi ON true
      LEFT JOIN LATERAL public.notice_refund_ident(p_client_id, o.own_key) oi ON true
      CROSS JOIN LATERAL (SELECT (c.first_date - coalesce(par.order_date, par.last_date)) AS gap) sc
  ), points0 AS (
    SELECT s.*,
           (CASE WHEN s.c_marker IS NOT NULL AND s.p_has_order THEN 40
                 WHEN s.refund_pair AND s.same_refund THEN 50
                 WHEN s.seq AND NOT s.p_closed THEN 25 ELSE 0 END)
         -- Days count from an order only when there is one (an appeal, a refund filed again),
         -- or from the scrutiny's last paper for the notice that followed it.
         + (CASE WHEN NOT (s.p_has_order OR s.seq OR s.refund_pair) THEN 0
                 WHEN s.gap BETWEEN 0 AND 120 THEN 30 WHEN s.gap BETWEEN 121 AND 400 THEN 10 WHEN s.gap < 0 THEN -20 ELSE 0 END)
         + (CASE WHEN s.c_fy IS NOT NULL AND s.c_fy = s.p_fy THEN 15
                 WHEN s.seq AND s.c_fy IS NOT NULL AND s.p_fy IS NOT NULL THEN -40 ELSE 0 END)
         + (CASE WHEN coalesce(s.c_amount, 0) > 0 AND coalesce(s.p_amount, 0) > 0
                  AND abs(s.c_amount - s.p_amount) <= greatest(s.p_amount * 0.05, 1) THEN 15
                 WHEN coalesce(s.c_amount, 0) > 0 AND coalesce(s.p_rejected, 0) > 0
                  AND abs(s.c_amount - s.p_rejected) <= greatest(s.p_rejected * 0.05, 1) THEN 20 ELSE 0 END)
         + (CASE WHEN s.c_marker = 'appeal' AND s.c_about_refund AND s.p_track = 'refund' THEN 20
                 WHEN s.c_marker = 'appeal' AND NOT s.c_about_refund AND s.p_track = 'litigation' THEN 10 ELSE 0 END)
         + (CASE WHEN s.c_marker = 'appeal' AND s.p_free THEN 10 ELSE 0 END)
         - (CASE WHEN s.seq AND s.p_closed THEN 100 ELSE 0 END) AS raw_score
      FROM scored s
  ), points AS (
    -- Refunds of other periods or types, and a refund with a case that neither
    -- appeals it nor files it again, are never offered (the manual picker,
    -- which lists every case, still shows them, at the bottom).
    SELECT s.*,
           CASE WHEN s.refund_pair AND NOT coalesce(s.same_refund, false) THEN least(s.raw_score, 0)
                WHEN s.c_marker IS NULL AND NOT s.refund_pair AND (s.c_track = 'refund' OR s.p_track = 'refund') THEN least(s.raw_score, 20)
                ELSE s.raw_score END AS score
      FROM points0 s
  )
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.score DESC, x.o_last DESC NULLS LAST), '[]'::jsonb)
    FROM (
      SELECT DISTINCT ON (s.other_key) s.other_key, s.score, s.o_last,
             jsonb_build_object(
               'member_key', s.member_key, 'other_key', s.other_key,
               'child_key', s.child_key, 'parent_key', s.parent_key,
               'kind', coalesce(s.c_marker, CASE WHEN s.refund_pair AND s.same_refund THEN 'reapplication' ELSE 'related' END),
               'sequence', s.seq,
               'score', s.score,
               'reasons', to_jsonb(array_remove(ARRAY[
                 CASE WHEN s.c_marker IS NOT NULL AND s.p_has_order
                      THEN CASE s.c_marker WHEN 'appeal' THEN 'an appeal' WHEN 'waiver' THEN 'an application for waiver' ELSE 'an application for rectification' END
                           || ', and the other case holds an order (' || coalesce(s.p_order_form, 'order') || ')' END,
                 CASE WHEN s.seq THEN 'the ' || coalesce(s.p_pre_form, 'scrutiny')
                        || CASE s.p_pre_form WHEN 'ASMT-10' THEN ' scrutiny (s.61)' WHEN 'ADT-02' THEN ' audit (s.65)' WHEN 'ADT-01' THEN ' audit (s.65)'
                                             WHEN 'DRC-01A' THEN ' intimation' ELSE '' END
                        || ' comes before a show cause notice of the same year' END,
                 CASE WHEN s.refund_pair AND s.same_refund THEN 'the same refund filed again: ' || s.c_rtype || ' for '
                        || to_char(to_date(s.c_pf, 'YYYY-MM'), 'Mon YYYY')
                        || CASE WHEN s.c_pt <> s.c_pf THEN ' to ' || to_char(to_date(s.c_pt, 'YYYY-MM'), 'Mon YYYY') ELSE '' END END,
                 CASE WHEN s.refund_pair AND NOT coalesce(s.same_refund, false)
                      THEN 'a refund of another ' || CASE WHEN s.c_rtype IS DISTINCT FROM s.p_rtype THEN 'type' ELSE 'period' END END,
                 CASE WHEN s.seq THEN
                        CASE WHEN s.gap BETWEEN 0 AND 400 THEN 'the notice came ' || s.gap || ' days after the scrutiny''s last paper'
                             WHEN s.gap < 0 THEN 'the notice is dated before the scrutiny ended' END
                      WHEN s.p_has_order OR s.refund_pair THEN
                        CASE WHEN s.gap BETWEEN 0 AND 120 THEN 'filed ' || s.gap || ' days after the order'
                             WHEN s.gap BETWEEN 121 AND 400 THEN 'filed within about a year of the order'
                             WHEN s.gap < 0 THEN 'dated before the order' END END,
                 CASE WHEN s.c_fy IS NOT NULL AND s.c_fy = s.p_fy THEN 'same financial year' END,
                 CASE WHEN coalesce(s.c_amount, 0) > 0 AND coalesce(s.p_amount, 0) > 0
                       AND abs(s.c_amount - s.p_amount) <= greatest(s.p_amount * 0.05, 1) THEN 'same amount'
                      WHEN coalesce(s.c_amount, 0) > 0 AND coalesce(s.p_rejected, 0) > 0
                       AND abs(s.c_amount - s.p_rejected) <= greatest(s.p_rejected * 0.05, 1) THEN 'the amount equals the refund rejected' END,
                 CASE WHEN s.c_marker = 'appeal' AND s.c_about_refund AND s.p_track = 'refund' THEN 'an appeal about a refund, against a refund case' END,
                 CASE WHEN s.c_marker = 'appeal' AND s.p_free THEN 'no appeal is linked to it yet' END,
                 -- Why it was not linked by itself: nothing on the papers ties them.
                 CASE WHEN s.seq THEN 'not linked by itself: the show cause papers do not name this scrutiny''s number, nor its form and date'
                        || CASE WHEN s.fy_procs > 1 THEN ', and ' || s.fy_procs || ' show cause cases are on record for ' || s.c_fy
                                || ', so the year alone cannot say which one it led to' ELSE '' END END
               ], NULL)),
               'other', jsonb_build_object(
                 'case_key', s.o_key,
                 'case_id', CASE WHEN s.o_key LIKE 'N:%' THEN NULL ELSE s.o_key END,
                 'title', s.o_title, 'form_code', s.o_form, 'forms', s.o_forms, 'track', s.o_track,
                 'marker', s.o_marker, 'is_open', s.o_open, 'lead_notice_id', s.o_lead,
                 'first_date', s.o_first, 'last_date', s.o_last, 'financial_year', s.o_fy, 'amount', s.o_amount,
                 'order', CASE WHEN s.o_has_order THEN jsonb_build_object('form', s.o_order_form, 'ref', s.o_order_ref, 'date', s.o_order_date) END,
                 'refund', CASE WHEN s.o_sanctioned IS NOT NULL OR s.o_rejected IS NOT NULL
                                THEN jsonb_build_object('sanctioned', s.o_sanctioned, 'rejected', s.o_rejected) END,
                 'refund_type', s.o_rtype, 'period_from', s.o_pf, 'period_to', s.o_pt)) AS j
        FROM points s
       WHERE s.score >= coalesce(p_min, 40)
       ORDER BY s.other_key, s.score DESC
    ) x
$$;
GRANT EXECUTE ON FUNCTION public.notice_case_link_candidates(uuid, text, int) TO anon, authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Re-score: refresh every client that has an open item, then close what it settled
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_c uuid;
BEGIN
  FOR v_c IN SELECT DISTINCT r.client_id FROM public.notice_case_link_reviews r WHERE r.status = 'open'
             UNION SELECT DISTINCT g.client_id FROM public.gst_notices g
                    WHERE g.deleted_at IS NULL AND g.form_code IN ('ASMT-10', 'ADT-01', 'ADT-02')
  LOOP
    PERFORM public.notice_case_links_refresh(v_c);
    PERFORM public.notices_sweep_linked(v_c);
  END LOOP;
  -- An open item whose pair is now linked by itself is settled.
  UPDATE public.notice_case_link_reviews r
     SET status = 'linked', decided_at = now(), decided_by_name = 'System (statutory sequence)'
   WHERE r.status = 'open' AND r.issue = 'low_confidence'
     AND EXISTS (SELECT 1 FROM public.notice_case_links l WHERE l.client_id = r.client_id
                   AND l.child_key = r.child_key AND l.parent_key = r.parent_key);
END $$;

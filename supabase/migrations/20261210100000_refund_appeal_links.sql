-- Refund appeals linked to the refund whose order they name (10 Dec 2026).
--
-- M J Surgical, refund AA240725124515C (export, Apr-Jun 2025): its RFD-06
-- ZD240925036738Y rejected Rs 9,20,307; appeal AD241225010791I (APL-01 names
-- that order) was decided on 30 Oct 2026 (APL-04 ZD241026109467K, modified,
-- Rs 6,78,596 allowed) and refund AA241126085983Y was filed on that appeal
-- order and paid. The app showed "Rs 9,20,307 rejected, the rest sanctioned":
--
-- 1. notice_case_links_refresh linked the appeal to the wrong refund. The
--    appeal's Annexure 1 is the RFD-06 of the client's other refund of the
--    same quarter (AA240725124265D, cited as the department's contrary
--    stand), so that refund's ID was "on the papers of both cases" too. Both
--    candidates ranked equal and the tie went to the smaller ARN. Now a
--    number that is an ORDER of the parent case (its case folder's Orders
--    tab, or a notice of an order form) ranks first: an appeal belongs to the
--    order it is against, not to a paper it cites.
-- 2. Two refunds sharing a number were always "re-filed" ("reapplication"),
--    so a refund naming an earlier refund (another period, or the other
--    refund of the quarter) was linked as its fresh application. A refund is
--    linked to an earlier refund by itself only when it is the same claim
--    filed again (same type and period, notice_refund_ident) or a refund on
--    an order (type ASSORD, filed on an appeal or other order).
-- 3. "Appeal order passed" (the portal's words for an APL-04) matched no form
--    rule: the notice stayed form-less and "new".
--
-- Idempotent: functions are replaced, the rule update and the re-link run
-- again harmlessly.

-- ── 3. The APL-04 rule reads the portal's "Appeal order passed" ────────────
UPDATE public.notice_form_rules
   SET pattern = 'apl[- ]?0?4\M|order in appeal|appellate authority|appeal order passed', updated_at = now()
 WHERE form_code = 'APL-04' AND pattern NOT LIKE '%appeal order passed%';

UPDATE public.gst_notices n
   SET form_code = public.notice_form_code(n.notice_type, n.description)
 WHERE n.form_code IS NULL AND n.deleted_at IS NULL
   AND public.notice_form_code(n.notice_type, n.description) IS NOT NULL;

-- ── 1 and 2. The links ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notice_case_links_refresh(p_client_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    ), spread AS (
      -- A number on papers of more than three cases says nothing certain.
      SELECT i.ident FROM i GROUP BY i.ident HAVING count(DISTINCT i.own_key) BETWEEN 2 AND 3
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
  RETURN v_n;
END;
$function$;

-- Re-link every client now (the nightly run would do it tonight).
SELECT public.notice_case_links_refresh(NULL);

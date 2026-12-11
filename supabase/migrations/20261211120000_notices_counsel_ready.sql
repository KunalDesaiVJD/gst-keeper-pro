-- Notices & Litigation made ready for counsel (11 December 2026). Fixes found
-- while reading live cases end to end for a counsel brief; §40 of
-- docs/NOTICES_LITIGATION_POSITIONS.md. Idempotent: every function and view is
-- replaced in place (signatures, return types and grants kept), rule rows are
-- updated by key, and the only data changes are re-derivations the triggers
-- would make on the next save (form codes, case folder due dates earlier than
-- the paper's own date). Safe to run twice in the SQL editor.
--
--   1. The section of law is read wherever it stands in the text ("Section
--      74(1)", "u/s 73"), 74A before 74, never inside a longer number
--      (notice_section_of; sectionOf in src/lib/noticeOrderCheck.ts).
--   2. An order kept only in the case folder (its Orders tab, or a paper of an
--      order form) is an order: it starts the time to appeal and ends "no order
--      on record, time-barred" (notice_case_key_dates).
--   3. An application (an APL-01, an RFD-01) is dated by the portal's own
--      filing date before the date the AI read; papers of one day come in the
--      order they arrived (notice_case_correspondence, notice_case_items).
--   4. Our own side on the case timeline: replies, payments linked to a
--      notice, personal hearings (notice_case_items, kinds reply / payment /
--      hearing).
--   5. Pre-deposit: s.129 orders 10% of the penalty from 1 Oct 2025 (25%
--      before); penalty-only orders 10% only where the SCN issued on or after
--      1 Oct 2025, with no cap (notice_predeposit_required).
--   6. GSTAT backlog: orders communicated before 1 May 2026 appealable until
--      31 Jul 2026, then the s.112(6) condonation.
--   7. A "Show cause notice issued" in an appeal is the appellate authority's
--      notice (proviso to s.107(11)), never a DRC-01 (form rule APL-SCN).
--   8. Linking: a number that is a notice's or an order's own reference links
--      however many cases carry it (notice_case_links_refresh).
--   9. Due dates: a later paper never takes an earlier paper's reply date from
--      the case folder (notices_sweep).
--  10. Sync status: a job closed as not reached or offline does not log a
--      failure over a client that was synced after the job started
--      (portal_job_finish).
--  11. Demand: a case's demand is its latest order's where it has one
--      (notice_cases, notice_cases_flat).

-- ── 1. The section of law ─────────────────────────────────────────────────
-- '73', '74' or '74A', the first one the text names, NULL when none. The
-- number must stand alone: "173", "2017" or "174" never read as 73 or 74.
CREATE OR REPLACE FUNCTION public.notice_section_of(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(regexp_replace(upper(substring(coalesce(p, '') FROM '(?:^|[^0-9])(74\s*[Aa]|73|74)(?![0-9])')), '\s', '', 'g'), '')
$$;
COMMENT ON FUNCTION public.notice_section_of(text) IS
  '20261211120000: the section (73, 74 or 74A) a section-of-law text names, wherever it stands; as sectionOf in src/lib/noticeOrderCheck.ts.';

-- ── 6. The Tribunal backlog ───────────────────────────────────────────────
-- An order communicated before the GSTAT began hearing appeals: the last day
-- to appeal it (F. No. A-50/7/2025-GSTAT-DoR of 30 Jun 2026: orders
-- communicated before 1 May 2026, until 31 Jul 2026). NULL for a later order.
CREATE OR REPLACE FUNCTION public.notice_gstat_backlog_last_day(p_comm date)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_comm < DATE '2026-05-01' THEN DATE '2026-07-31' END
$$;
COMMENT ON FUNCTION public.notice_gstat_backlog_last_day(date) IS
  '20261211120000: the last day to appeal to the GSTAT an order communicated before 1 May 2026 (31 Jul 2026, F. No. A-50/7/2025-GSTAT-DoR of 30 Jun 2026); the s.112(6) condonation runs from it. The same date holds for the department''s applications under s.112(3) against orders before 1 Feb 2026.';

-- ── 2. The order a case folder paper is ───────────────────────────────────
-- The form of a paper in the case folder, read from the portal record's own
-- block (an Orders tab item has no form number of its own), else from its type.
CREATE OR REPLACE FUNCTION public.notice_folder_order_form(p_section text, p_raw jsonb)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  WITH s AS (
    SELECT CASE WHEN jsonb_typeof(p_raw -> 'sdtls') = 'object' THEN p_raw -> 'sdtls' ELSE '{}'::jsonb END AS d,
           upper(coalesce(p_section, '')) IN ('ORDRS', 'ORDER', 'ORDERS') AS is_order
  )
  SELECT CASE
           WHEN jsonb_typeof(p_raw) IS DISTINCT FROM 'object' THEN NULL
           WHEN s.d ? 'dtorder' THEN 'DRC-07'
           WHEN s.d ? 'rorect' THEN 'DRC-08'
           WHEN s.d ? 'rorjct' THEN 'RECT-ORDER'
           WHEN s.d ? 'sancordervo' THEN 'RFD-06'
           WHEN s.d ? 'payadviceordervo' OR s.d ? 'pmtordervo' THEN 'RFD-05'
           WHEN s.d ? 'proordervo' THEN 'RFD-04'
           WHEN s.d ? 'drprcdt' OR s.d ? 'drprcsr' OR s.d ? 'drprcvp' THEN 'DROPPED'
           WHEN s.d ? 'acklgvp' THEN 'ACCEPTED'
           WHEN s.is_order AND s.d ? 'apeldt' THEN 'APL-04'
           ELSE public.notice_form_code(public.notice_folder_facts(p_section, p_raw) ->> 'type', NULL)
         END
    FROM s
$$;
COMMENT ON FUNCTION public.notice_folder_order_form(text, jsonb) IS
  '20261211120000: the form a case folder paper is (an Orders tab item by its portal block: DRC-07, DRC-08, RFD-06, RFD-05, RFD-04, DROPPED, ACCEPTED, APL-04), else by its type through the form rules.';

-- ── 5. The pre-deposit, with the order's and the show cause notice's dates ──
-- As 20261026110000, with:
--   * s.129 orders (MOV-09): 10% of the penalty for an order on or after
--     1 Oct 2025, 25% before (proviso to s.107(6) as amended by the Finance
--     Act 2025, in force from 1 Oct 2025 by N. 16/2025-CT);
--   * penalty-only orders: 10% of the penalty only where the show cause notice
--     was issued on or after 1 Oct 2025 (Delhi HC, Gaurav Jain v Joint
--     Commissioner (Appeals-II), W.P.(C) 8414/2026); none before; and no
--     cap, the caps of s.107(6)(b) and s.112(8)(b) being on tax;
--   * an unknown order date keeps 25% on a s.129 order (as before); an
--     unknown SCN date reads the order's, else the filing date, and says so.
CREATE OR REPLACE FUNCTION public.notice_predeposit_required(p_amounts jsonb, p_kind text, p_filed date, p_order_date date, p_scn_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_filed date := coalesce(p_filed, public.ist_today());
  v_new_caps boolean := v_filed >= '2024-11-01';
  v_pen_from date := coalesce((SELECT effective_from FROM public.litigation_rules WHERE key = 'predeposit_pct.penalty_only'), '2025-10-01');
  v_s129_from date := coalesce((SELECT effective_from FROM public.litigation_rules WHERE key = 'predeposit_pct.s129_penalty'), '2025-10-01');
  v_pen_basis date;
  v_pen_note text;
  v_tax_total numeric := 0;
  v_pen_total numeric := 0;
  v_penalty_only boolean;
  v_pct numeric;
  v_on text;
  v_cap_cr numeric;
  h text;
  v_disp numeric; v_dpen numeric; v_dem numeric; v_dtot numeric; v_paid numeric; v_adm numeric; v_dep numeric; v_cap numeric; v_req numeric;
  v_heads jsonb := '[]'::jsonb;
  v_short text[] := '{}';
  v_sreq numeric := 0;
  v_spaid numeric := 0;
BEGIN
  IF p_amounts IS NULL OR jsonb_typeof(p_amounts -> 'disputed') <> 'object' THEN RETURN NULL; END IF;
  FOREACH h IN ARRAY ARRAY['cgst', 'sgst', 'igst', 'cess'] LOOP
    v_tax_total := v_tax_total + coalesce((p_amounts #>> ARRAY['disputed', h, 'tx'])::numeric, 0);
    v_pen_total := v_pen_total + coalesce((p_amounts #>> ARRAY['disputed', h, 'pen'])::numeric, 0);
  END LOOP;
  v_penalty_only := v_tax_total = 0 AND v_pen_total > 0;

  IF p_kind = 's129' THEN
    -- 20261211120000: by the order's date; 25% for an order before 1 Oct 2025.
    v_pct := CASE WHEN p_order_date >= v_s129_from
                  THEN coalesce(public.litigation_rule_value('predeposit_pct.s129_penalty'), 10) ELSE 25 END;
    v_on := 'penalty';
  ELSIF v_penalty_only THEN
    -- 20261211120000: by the show cause notice's date, not the appeal's.
    v_pen_basis := coalesce(p_scn_date, p_order_date, v_filed);
    v_pen_note := CASE WHEN p_scn_date IS NULL THEN ' The show cause notice''s date is not on record: read from the '
                                                   || CASE WHEN p_order_date IS NOT NULL THEN 'order''s' ELSE 'appeal''s' END || ' date.' ELSE '' END;
    v_pct := CASE WHEN v_pen_basis >= v_pen_from THEN coalesce(public.litigation_rule_value('predeposit_pct.penalty_only'), 10) ELSE 0 END;
    v_on := 'penalty';
  ELSIF p_kind = 'tribunal' THEN
    v_pct := CASE WHEN v_new_caps THEN coalesce(public.litigation_rule_value('predeposit_pct.s112'), 10) ELSE 20 END; v_on := 'tax';
  ELSE
    v_pct := coalesce(public.litigation_rule_value('predeposit_pct.s107'), 10); v_on := 'tax';
  END IF;
  v_cap_cr := CASE WHEN p_kind = 'tribunal'
                   THEN CASE WHEN v_new_caps THEN coalesce(public.litigation_rule_value('predeposit_cap_cr.s112'), 20) ELSE 50 END
                   ELSE CASE WHEN v_new_caps THEN coalesce(public.litigation_rule_value('predeposit_cap_cr.s107'), 20) ELSE 25 END END;

  FOREACH h IN ARRAY ARRAY['cgst', 'sgst', 'igst', 'cess'] LOOP
    v_disp := coalesce((p_amounts #>> ARRAY['disputed', h, 'tx'])::numeric, 0);
    v_dpen := coalesce((p_amounts #>> ARRAY['disputed', h, 'pen'])::numeric, 0);
    v_dtot := coalesce((p_amounts #>> ARRAY['disputed', h, 'tot'])::numeric, 0);
    v_dem  := coalesce((p_amounts #>> ARRAY['demand', h, 'tot'])::numeric, v_dtot);
    v_paid := coalesce((p_amounts #>> ARRAY['paid', h, 'tot'])::numeric, 0);
    -- The admitted amount: the demand less what is disputed (s.107(6)(a)).
    v_adm  := CASE WHEN p_kind = 'tribunal' THEN 0 ELSE greatest(v_dem - v_dtot, 0) END;
    -- 20261211120000: no cap on a penalty-only order's 10%.
    v_cap  := CASE WHEN v_penalty_only AND p_kind IS DISTINCT FROM 's129' THEN NULL
                   ELSE v_cap_cr * 10000000 * CASE WHEN h = 'igst' THEN 2 ELSE 1 END END;
    v_dep  := round(CASE WHEN v_on = 'penalty' THEN v_dpen ELSE v_disp END * v_pct / 100);
    IF v_cap IS NOT NULL THEN v_dep := least(v_dep, v_cap); END IF;
    v_req  := v_adm + v_dep;
    CONTINUE WHEN v_req = 0 AND v_paid = 0;
    v_heads := v_heads || jsonb_build_object('head', h, 'admitted', v_adm, 'deposit', v_dep, 'required', v_req, 'paid', v_paid,
                                             'ok', v_paid + 1 >= v_req, 'capped', coalesce(v_dep = v_cap AND v_cap > 0, false));
    IF v_paid + 1 < v_req THEN v_short := v_short || upper(h); END IF;
    v_sreq := v_sreq + v_req; v_spaid := v_spaid + v_paid;
  END LOOP;

  RETURN jsonb_build_object('kind', p_kind, 'pct', v_pct, 'on', v_on, 'penalty_only', v_penalty_only,
    'heads', v_heads, 'required', v_sreq, 'paid', v_spaid, 'ok', cardinality(v_short) = 0, 'short', to_jsonb(v_short),
    'law', CASE WHEN p_kind = 'tribunal' THEN 's.112(8)' WHEN p_kind = 's129' THEN 'proviso to s.107(6)' ELSE 's.107(6)' END,
    'note', CASE WHEN p_kind = 's129' AND v_pct = 25 THEN 'Order under s.129 passed before 1 Oct 2025: 25% of the penalty.'
                 WHEN p_kind = 's129' THEN 'Order under s.129 passed on or after 1 Oct 2025: 10% of the penalty (Finance Act 2025, N. 16/2025-CT).'
                 WHEN v_penalty_only AND v_pct = 0 THEN 'Penalty-only order on a show cause notice issued before 1 Oct 2025: no pre-deposit on the penalty (Gaurav Jain, Delhi HC).' || v_pen_note
                 WHEN v_penalty_only THEN 'Penalty-only order on a show cause notice issued on or after 1 Oct 2025: 10% of the penalty, no cap (Finance Act 2025).' || v_pen_note END);
END;
$$;
COMMENT ON FUNCTION public.notice_predeposit_required(jsonb, text, date, date, date) IS
  'L3 (26 Oct 2026), 20261211120000: the pre-deposit an appeal needs per Act (admitted amount, % of the disputed tax or penalty, caps), and whether each head was paid; s.129 by the order''s date, penalty-only by the SCN''s.';
GRANT EXECUTE ON FUNCTION public.notice_predeposit_required(jsonb, text, date, date, date) TO anon, authenticated, service_role;

-- The three-argument form keeps its callers (the pre-deposit audit): no order
-- or SCN date known.
CREATE OR REPLACE FUNCTION public.notice_predeposit_required(p_amounts jsonb, p_kind text, p_filed date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT public.notice_predeposit_required(p_amounts, p_kind, p_filed, NULL::date, NULL::date)
$$;

-- The rule rows the function reads (their partner sign-off is asked again once
-- the law they state changed).
UPDATE public.litigation_rules
   SET value = 10, effective_from = DATE '2025-10-01',
       note = 'Pre-deposit for an appeal against a s.129 order (MOV-09): 10% of the penalty for an order on or after 1 Oct 2025, 25% before (proviso to s.107(6), Finance Act 2025, N. 16/2025-CT)',
       confirmed_at = NULL, confirmed_by = NULL
 WHERE key = 'predeposit_pct.s129_penalty' AND (value <> 10 OR effective_from IS DISTINCT FROM DATE '2025-10-01');
UPDATE public.litigation_rules
   SET note = 'Penalty-only order: 10% of the penalty, no cap, only where the show cause notice was issued on or after 1 Oct 2025 (provisos to s.107(6) and s.112(8), Finance Act 2025; Gaurav Jain v Joint Commissioner (Appeals-II), Delhi HC, W.P.(C) 8414/2026)',
       confirmed_at = NULL, confirmed_by = NULL
 WHERE key = 'predeposit_pct.penalty_only' AND note NOT LIKE '%Gaurav Jain%';

-- ── 6. The Tribunal backlog in the case's appeals ─────────────────────────
-- notice_case_appeals as in 20261028100000, its last day for an APL-04
-- communicated before 1 May 2026 now 31 Jul 2026 (was: before 1 Apr, 30 Jun).
-- Patched in place, as 20261210160000 does; nothing changes once patched.
DO $$
DECLARE
  f  regprocedure;
  d  text;
  d2 text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'notice_case_appeals'
  LOOP
    d := pg_get_functiondef(f);
    CONTINUE WHEN position('2026-07-31' in d) > 0;
    d2 := replace(d, '< DATE ''2026-04-01''', '< DATE ''2026-05-01''');
    d2 := replace(d2, 'DATE ''2026-06-30'')', 'DATE ''2026-07-31'')');
    d2 := replace(d2, 'orders communicated before 1 Apr 2026 could be appealed until 30 Jun 2026.',
                      'orders communicated before 1 May 2026 can be appealed until 31 Jul 2026 (F. No. A-50/7/2025-GSTAT-DoR, 20261211120000).');
    IF position('2026-05-01' in d2) = 0 OR position('2026-07-31' in d2) = 0 THEN
      RAISE EXCEPTION 'notice_case_appeals %: the Tribunal backlog dates were not where expected; nothing changed', f;
    END IF;
    EXECUTE d2;
  END LOOP;
END $$;

-- ── 1, 2, 5, 6. The case timeline's key dates ─────────────────────────────
-- notice_case_key_dates as in 20261026120000, with: the section read by
-- notice_section_of; an order only in the case folder counted as an order (its
-- time to appeal, and the limitation check's "order on record"); the
-- pre-deposit checked against the order's and the SCN's dates; the GSTAT
-- backlog to 31 Jul 2026.
CREATE OR REPLACE FUNCTION public.notice_case_key_dates(p_client_id uuid, p_case_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_root text := public.notice_case_root(p_client_id, p_case_key);
  v_today date := public.ist_today();
  v_items jsonb;
  v_ev jsonb := '[]'::jsonb;
  o record;
  h record;
  v_ap jsonb;
  v_comm date;
  v_last date;
  v_condone date;
  v_filed date;
  v_tribunal boolean;
  v_cond_law text;
  v_req numeric;
  v_pct numeric;
  v_sec text;
  v_fy text;
  v_fy_start int;
  v_lim jsonb;
  v_scn_by date;
  v_order_by date;
  v_law text;
  v_basis text;
  v_kind text;
  v_chk jsonb;
  v_has_order boolean;
  v_scn record;
  v_d date;
  v_case_fy text;
  v_case_sec text;
  v_months int;
  v_status text;
  v_scn_d date;
BEGIN
  IF v_root IS NULL THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'kind', c.kind, 'id', c.item_id, 'own_key', c.own_key, 'reference', c.reference, 'date', c.item_date,
           'section', upper(coalesce(c.folder_section, '')), 'label', c.label,
           'form', f.form_code, 'is_open', f.is_open, 'effective_due', f.effective_due, 'issue_date', f.issue_date,
           -- 20261026120000: the year, section, demand and hearing of a notice.
           'fy', f.financial_year, 'sec', g.section_of_law, 'demand', coalesce(g.amount_of_demand, g.demand_total), 'hearing_date', g.hearing_date,
           'facts', public.notice_case_item_facts(c.client_id, c.kind, c.item_id, c.own_key, c.reference),
           -- 20261211120000: the form an order of the case folder is, when no notice carries it
           -- (an order only in the folder's Orders tab, e.g. an RFD-06 or a DRC-07), and whether
           -- a refund order rejected anything (a full sanction is not appealed).
           'doc_form', CASE WHEN c.kind = 'document' THEN public.notice_folder_order_form(fi.folder_section, fi.raw_json) END,
           'doc_rejects', CASE WHEN c.kind = 'document' AND jsonb_typeof(fi.raw_json -> 'sdtls' -> 'sancordervo') = 'object'
                               THEN public.refund_order_rejects(fi.raw_json)
                                    OR jsonb_typeof(fi.raw_json -> 'sdtls' -> 'sancordervo' -> 'sancamtdtl') IS DISTINCT FROM 'object' END)), '[]'::jsonb)
    INTO v_items
    FROM public.notice_case_correspondence c
    LEFT JOIN public.notice_facts f ON c.kind = 'notice' AND f.id = c.item_id AND f.client_id = p_client_id
    LEFT JOIN public.gst_notices g ON c.kind = 'notice' AND g.id = c.item_id
    LEFT JOIN public.gst_case_folder_items fi ON c.kind = 'document' AND fi.id = c.item_id
   WHERE c.client_id = p_client_id AND c.case_key = v_root;

  -- The case's year and section, from its show cause notices and orders, for a paper that states neither.
  SELECT coalesce(x #>> '{facts,fy}', x ->> 'fy'), coalesce(x #>> '{facts,section_of_law}', x ->> 'sec')
    INTO v_case_fy, v_case_sec
    FROM jsonb_array_elements(v_items) x
   WHERE ((x ->> 'kind' = 'notice' AND x ->> 'form' IN ('DRC-01', 'DRC-01A', 'DRC-07'))
          -- 20261211120000: an order only in the case folder states them too.
          OR (x ->> 'kind' = 'document' AND x ->> 'doc_form' = 'DRC-07'))
     AND coalesce(x #>> '{facts,fy}', x ->> 'fy') IS NOT NULL
   ORDER BY (coalesce(x #>> '{facts,section_of_law}', x ->> 'sec') IS NOT NULL) DESC, (x ->> 'date') DESC NULLS LAST
   LIMIT 1;

  -- Personal hearings, each once (a notice and an item may name the same one).
  FOR h IN
    SELECT DISTINCT ON ((x #>> '{facts,hearing,date}'), coalesce(x #>> '{facts,hearing,time}', ''))
           (x #>> '{facts,hearing,date}')::date AS d, x #>> '{facts,hearing,time}' AS t, x #>> '{facts,hearing,venue}' AS venue,
           x ->> 'own_key' AS own_key, x ->> 'reference' AS ref, x ->> 'id' AS id, x ->> 'kind' AS kind
      FROM jsonb_array_elements(v_items) x
     WHERE x #>> '{facts,hearing,date}' IS NOT NULL
     ORDER BY (x #>> '{facts,hearing,date}'), coalesce(x #>> '{facts,hearing,time}', ''), (x ->> 'kind' = 'notice') DESC
  LOOP
    v_ev := v_ev || jsonb_build_object('date', h.d, 'kind', 'hearing', 'own_key', h.own_key, 'item_id', h.id,
      'title', 'Personal hearing' || coalesce(' at ' || h.t, ''),
      'detail', concat_ws(' · ', h.venue, CASE WHEN h.ref IS NOT NULL THEN 'fixed by ' || h.ref END),
      'tone', CASE WHEN h.d >= v_today THEN 'warn' ELSE 'muted' END, 'law', 's.75(4)');
  END LOOP;

  -- Adjournments granted, counted in each portal case (at most three, s.75(5)).
  FOR h IN
    SELECT (x ->> 'date')::date AS d, x ->> 'own_key' AS own_key, x ->> 'reference' AS ref, x ->> 'id' AS id,
           row_number() OVER (PARTITION BY x ->> 'own_key' ORDER BY x ->> 'date', x ->> 'reference') AS n
      FROM jsonb_array_elements(v_items) x
     WHERE (x #>> '{facts,type}' ILIKE '%adjourn%' OR x ->> 'form' = 'ADJOURNMENT') AND x ->> 'date' IS NOT NULL
  LOOP
    v_ev := v_ev || jsonb_build_object('date', h.d, 'kind', 'adjournment', 'own_key', h.own_key, 'item_id', h.id,
      'title', 'Adjournment ' || h.n || ' of the 3 the law allows',
      'detail', CASE WHEN h.n >= 3 THEN 'No further adjournment can be granted in these proceedings.'
                     ELSE (3 - h.n) || ' more can be granted, each for sufficient cause.' END,
      'tone', CASE WHEN h.n >= 3 THEN 'danger' ELSE 'info' END, 'law', 's.75(5)');
  END LOOP;

  -- Replies still due on open notices.
  FOR h IN
    SELECT (x ->> 'effective_due')::date AS d, x ->> 'own_key' AS own_key, x ->> 'id' AS id, x ->> 'label' AS label
      FROM jsonb_array_elements(v_items) x
     WHERE x ->> 'kind' = 'notice' AND (x ->> 'is_open')::boolean AND x ->> 'effective_due' IS NOT NULL
       AND coalesce(x ->> 'form', '') <> ALL (public.notice_appealable_forms() || ARRAY['ADJOURNMENT'])
  LOOP
    v_ev := v_ev || jsonb_build_object('date', h.d, 'kind', 'reply_due', 'own_key', h.own_key, 'item_id', h.id,
      'title', 'Reply due', 'detail', h.label,
      'tone', CASE WHEN h.d < v_today THEN 'danger' WHEN h.d <= v_today + 7 THEN 'warn' ELSE 'info' END);
  END LOOP;

  -- L4, L5. Intimations and show cause notices: the windows to pay and close.
  --   s.73(5): tax and interest before a notice, no penalty; s.74(5): with 15%;
  --   s.73(8): within 30 days of the notice, no penalty; s.74(8): with 25%;
  --   s.74A (FY 2024-25 on): within 60 days of the notice, no penalty, or 25%
  --   where fraud or suppression is alleged (s.74A(8), (10)).
  FOR h IN
    SELECT x ->> 'form' AS form, coalesce((x ->> 'issue_date')::date, (x ->> 'date')::date) AS d, x ->> 'own_key' AS own_key, x ->> 'id' AS id,
           coalesce(x #>> '{facts,section_of_law}', x ->> 'sec') AS sec, coalesce(x #>> '{facts,fy}', x ->> 'fy') AS fy,
           coalesce((x #>> '{facts,due}')::date, (x ->> 'effective_due')::date) AS due
      FROM jsonb_array_elements(v_items) x
     WHERE x ->> 'kind' = 'notice' AND x ->> 'form' IN ('DRC-01', 'DRC-01A')
       AND coalesce(x #>> '{facts,type}', '') NOT ILIKE '%adjourn%'
  LOOP
    CONTINUE WHEN h.d IS NULL;
    v_fy_start := public.notice_fy_start(h.fy);
    v_sec := public.notice_section_of(h.sec);
    IF v_sec = '74A' OR v_fy_start >= 2024 THEN
      IF h.form = 'DRC-01A' THEN
        v_ev := v_ev || jsonb_build_object('date', coalesce(h.due, h.d + 30), 'kind', 'pay_to_close', 'own_key', h.own_key, 'item_id', h.id,
          'title', 'Pay before a show cause notice to close',
          'detail', 'Tax and interest paid by DRC-03 before a DRC-01 is issued end the matter with no penalty, or with 15% where fraud or suppression is alleged. The window lasts until the DRC-01; the date shown is the intimation''s reply date.',
          'tone', CASE WHEN coalesce(h.due, h.d + 30) >= v_today THEN 'warn' ELSE 'muted' END, 'law', 's.74A(8), (10)');
      ELSE
        v_ev := v_ev || jsonb_build_object('date', h.d + coalesce(public.litigation_rule_value('reduced_penalty_days.s74a'), 60)::int,
          'kind', 'pay_to_close', 'own_key', h.own_key, 'item_id', h.id,
          'title', 'Last day to pay and close: no penalty, or 25% where fraud is alleged',
          'detail', 'Tax and interest paid within 60 days of the show cause notice conclude the proceedings (s.74A(8)); where fraud or suppression is alleged, with 25% of the tax as penalty (s.74A(10)).',
          'tone', CASE WHEN h.d + 60 >= v_today THEN 'warn' ELSE 'muted' END, 'law', 's.74A(8), (10)');
      END IF;
      CONTINUE;
    END IF;
    CONTINUE WHEN v_sec IS NULL;
    IF h.form = 'DRC-01A' THEN
      v_ev := v_ev || jsonb_build_object('date', coalesce(h.due, h.d + 30), 'kind', 'pay_to_close', 'own_key', h.own_key, 'item_id', h.id,
        'title', CASE WHEN v_sec = '73' THEN 'Pay tax and interest before a show cause notice: no penalty'
                      ELSE 'Pay with a 15% penalty before a show cause notice' END,
        'detail', CASE WHEN v_sec = '73' THEN 'Tax and interest paid by DRC-03 against the DRC-01A before a DRC-01 is issued end the matter with no penalty and no notice (s.73(5), (6)).'
                       ELSE 'Tax, interest and 15% of the tax paid by DRC-03 against the DRC-01A before a DRC-01 is issued end the matter (s.74(5), (6)).' END
                  || ' The window lasts until the DRC-01; the date shown is the intimation''s reply date.',
        'tone', CASE WHEN coalesce(h.due, h.d + 30) >= v_today THEN 'warn' ELSE 'muted' END,
        'law', CASE WHEN v_sec = '73' THEN 's.73(5)' ELSE 's.74(5)' END);
    ELSE
      v_ev := v_ev || jsonb_build_object('date', h.d + 30, 'kind', 'pay_to_close', 'own_key', h.own_key, 'item_id', h.id,
        'title', CASE WHEN v_sec = '73' THEN 'Last day to pay tax and interest with no penalty'
                      ELSE 'Last day to pay with a 25% penalty and close' END,
        'detail', 'Within 30 days of the show cause notice; the proceedings are then deemed concluded.',
        'tone', CASE WHEN h.d + 30 >= v_today THEN 'warn' ELSE 'muted' END,
        'law', CASE WHEN v_sec = '73' THEN 's.73(8)' ELSE 's.74(8)' END);
    END IF;
  END LOOP;

  -- L1. Limitation: the last date for an order, and an SCN issued too late.
  -- One line per portal case, from its latest show cause notice (or intimation,
  -- scrutiny or audit notice when there is no SCN).
  FOR v_scn IN
    SELECT DISTINCT ON (x ->> 'own_key')
           x ->> 'own_key' AS own_key, x ->> 'id' AS id, x ->> 'form' AS form,
           coalesce((x ->> 'issue_date')::date, (x ->> 'date')::date) AS d,
           coalesce(x #>> '{facts,fy}', x ->> 'fy', v_case_fy) AS fy,
           coalesce(x #>> '{facts,section_of_law}', x ->> 'sec', v_case_sec) AS sec
      FROM jsonb_array_elements(v_items) x
     WHERE x ->> 'kind' = 'notice' AND x ->> 'form' IN ('DRC-01', 'DRC-01A', 'ASMT-10', 'ADT-02')
       AND coalesce(x #>> '{facts,type}', '') NOT ILIKE '%adjourn%'
     ORDER BY x ->> 'own_key', (x ->> 'form' = 'DRC-01') DESC, coalesce(x ->> 'issue_date', x ->> 'date') DESC NULLS LAST
  LOOP
    CONTINUE WHEN v_scn.fy IS NULL OR v_scn.d IS NULL;
    v_sec := public.notice_section_of(v_scn.sec);
    v_lim := public.notice_limitation(v_scn.fy, v_sec);
    CONTINUE WHEN v_lim IS NULL;
    -- An order (or a closing) of the same portal case, or of the same year in the chain.
    -- 20261211120000: an order or a closing kept only in the case folder (its Orders tab,
    -- or a paper of an order form) counts: it is no longer "no order on record".
    v_has_order := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) y
                            WHERE ((y ->> 'kind' = 'notice' AND y ->> 'form' IN ('DRC-07', 'DROPPED', 'ACCEPTED'))
                                   OR (y ->> 'kind' = 'document'
                                       AND (y ->> 'section' IN ('ORDRS', 'ORDER', 'ORDERS')
                                            OR y ->> 'doc_form' = ANY (public.notice_order_forms() || ARRAY['DROPPED', 'ACCEPTED']))))
                              AND (y ->> 'own_key' = v_scn.own_key
                                   OR public.notice_fy_start(coalesce(y #>> '{facts,fy}', y ->> 'fy')) = public.notice_fy_start(v_scn.fy)));
    IF v_lim ->> 'regime' = '74A' THEN
      v_scn_by := (v_lim ->> 'scn_by')::date; v_law := 's.74A(2)';
      v_order_by := CASE WHEN v_scn.form = 'DRC-01' THEN (v_scn.d + make_interval(months => coalesce((v_lim ->> 'order_months')::int, 12)))::date END;
      v_basis := 's.74A(7): 12 months from the notice, extendable by 6';
    ELSIF v_sec = '74' THEN
      v_scn_by := (v_lim ->> 's74_scn_by')::date; v_order_by := (v_lim ->> 's74_order_by')::date; v_law := 's.74(2)';
      v_basis := 's.74(10): 5 years from the annual return due date of ' || to_char((v_lim ->> 'annual_return_due')::date, 'DD Mon YYYY');
    ELSE
      v_scn_by := (v_lim ->> 's73_scn_by')::date; v_order_by := (v_lim ->> 's73_order_by')::date; v_law := 's.73(2)';
      v_basis := coalesce(v_lim ->> 's73_basis', 's.73(10)') || ', for FY ' || (v_lim ->> 'fy');
    END IF;

    IF v_scn.form = 'DRC-01' AND v_scn_by IS NOT NULL AND v_scn.d > v_scn_by THEN
      v_ev := v_ev || jsonb_build_object('date', v_scn.d, 'kind', 'limitation', 'own_key', v_scn.own_key, 'item_id', v_scn.id,
        'title', 'Show cause notice issued after the last date the law allows',
        'detail', 'For FY ' || (v_lim ->> 'fy') || ' the notice had to issue by ' || to_char(v_scn_by, 'DD Mon YYYY')
                  || ' (' || v_law || '). Raise limitation first, before the merits.',
        'tone', 'danger', 'law', v_law, 'ground', true);
    END IF;

    IF NOT v_has_order AND v_order_by IS NOT NULL THEN
      IF v_order_by >= v_today THEN
        v_ev := v_ev || jsonb_build_object('date', v_order_by, 'kind', 'limitation', 'own_key', v_scn.own_key, 'item_id', v_scn.id,
          'title', 'Last date for an order' || CASE WHEN v_sec IN ('73', '74', '74A') THEN ' under s.' || v_sec ELSE ' under s.73' END
                   || ', FY ' || (v_lim ->> 'fy'),
          'detail', 'An order after this date is time-barred (' || v_basis || ').'
                    || CASE WHEN v_sec IS NULL AND v_lim ->> 's74_order_by' IS NOT NULL
                            THEN ' Where fraud or suppression is alleged (s.74), the order can come up to ' || to_char((v_lim ->> 's74_order_by')::date, 'DD Mon YYYY') || '.' ELSE '' END,
          'tone', CASE WHEN v_order_by <= v_today + 30 THEN 'warn' ELSE 'info' END,
          'law', CASE WHEN v_lim ->> 'regime' = '74A' THEN 's.74A(7)' WHEN v_sec = '74' THEN 's.74(10)' ELSE 's.73(10)' END);
      ELSE
        v_ev := v_ev || jsonb_build_object('date', v_order_by, 'kind', 'limitation', 'own_key', v_scn.own_key, 'item_id', v_scn.id,
          'title', 'Time for an order' || CASE WHEN v_sec IN ('73', '74', '74A') THEN ' under s.' || v_sec ELSE ' under s.73' END
                   || ' ended, no order on record',
          'detail', 'Unless an order exists that is not synced, the proceedings for FY ' || (v_lim ->> 'fy') || ' are time-barred (' || v_basis || ').'
                    || CASE WHEN coalesce(v_sec, '73') = '73' AND (v_lim ->> 's74_order_by')::date >= v_today
                            THEN ' Only proceedings alleging fraud or suppression (s.74) remain possible, up to ' || to_char((v_lim ->> 's74_order_by')::date, 'DD Mon YYYY') || '.'
                            WHEN coalesce(v_sec, '73') = '73' AND v_lim ->> 's74_order_by' IS NOT NULL
                            THEN ' The time under s.74 also ended on ' || to_char((v_lim ->> 's74_order_by')::date, 'DD Mon YYYY') || '. Check the portal, then close with a note.'
                            ELSE ' Check the portal, then close with a note.' END,
          'tone', 'ok', 'law', CASE WHEN v_lim ->> 'regime' = '74A' THEN 's.74A(7)' WHEN v_sec = '74' THEN 's.74(10)' ELSE 's.73(10)' END,
          'time_barred', true);
      END IF;
    END IF;
  END LOOP;

  -- Orders: the time to appeal, whether an appeal was filed in time, its
  -- pre-deposit, the payment date, the windows to close, and (L1, L6, L7, L8,
  -- L13) limitation, deemed withdrawal, revocation, rectification and checks.
  FOR o IN
    SELECT coalesce(x ->> 'form', x ->> 'doc_form') AS form, x ->> 'id' AS id, x ->> 'own_key' AS own_key, x ->> 'reference' AS ref, (x ->> 'is_open')::boolean AS is_open,
           coalesce((x ->> 'issue_date')::date, (x ->> 'date')::date) AS d, x -> 'facts' AS facts,
           coalesce(x #>> '{facts,fy}', x ->> 'fy', v_case_fy) AS fy, coalesce(x #>> '{facts,section_of_law}', x ->> 'sec', v_case_sec) AS sec,
           (x ->> 'demand')::numeric AS demand
      FROM jsonb_array_elements(v_items) x
     WHERE (x ->> 'kind' = 'notice' AND x ->> 'form' = ANY (public.notice_appealable_forms()))
        -- 20261211120000: an appealable order that is only in the case folder (no notice
        -- carries its number); a refund order only when it rejected something.
        OR (x ->> 'kind' = 'document' AND x ->> 'doc_form' = ANY (public.notice_appealable_forms())
            AND coalesce((x ->> 'doc_rejects')::boolean, true)
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) n
                             WHERE n ->> 'kind' = 'notice' AND x ->> 'reference' IS NOT NULL
                               AND upper(btrim(n ->> 'reference')) = upper(btrim(x ->> 'reference'))))
  LOOP
    CONTINUE WHEN o.d IS NULL;
    v_tribunal := o.form = 'APL-04';
    v_kind := CASE WHEN v_tribunal THEN 'tribunal' WHEN o.form = 'MOV-09' THEN 's129' ELSE 'first' END;
    -- The appeal against this order: its application names the order; a
    -- Tribunal appeal is recorded by hand (notice_tribunal_appeals).
    SELECT x -> 'facts' INTO v_ap
      FROM jsonb_array_elements(v_items) x
     WHERE x ->> 'kind' IN ('document', 'application') AND x #>> '{facts,order_ref}' IS NOT NULL
       AND upper(x #>> '{facts,order_ref}') = upper(coalesce(o.ref, ''))
     ORDER BY (x #>> '{facts,filed_on}') NULLS LAST
     LIMIT 1;
    IF v_ap IS NULL AND v_tribunal THEN
      SELECT jsonb_strip_nulls(jsonb_build_object('order_ref', t.order_ref, 'filed_on', t.filed_on, 'predeposit', t.predeposit, 'arn', t.arn))
        INTO v_ap FROM public.notice_tribunal_appeals t WHERE t.client_id = p_client_id AND t.order_ref = upper(btrim(coalesce(o.ref, '')));
    END IF;
    v_comm := coalesce((v_ap ->> 'order_comm_date')::date, o.d);
    v_last := (v_comm + interval '3 months')::date;
    -- Tribunal backlog (20261211120000): an order communicated before 1 May 2026 can be
    -- appealed until 31 Jul 2026 (GSTAT, F. No. A-50/7/2025-GSTAT-DoR of 30 Jun 2026);
    -- after that the s.112(6) condonation of 3 months runs from that day.
    IF v_tribunal THEN v_last := greatest(v_last, coalesce(public.notice_gstat_backlog_last_day(v_comm), v_last)); END IF;
    v_condone := (v_last + CASE WHEN v_tribunal THEN interval '3 months' ELSE interval '1 month' END)::date;
    v_cond_law := CASE WHEN v_tribunal THEN 's.112(6)' ELSE 's.107(4)' END;
    v_filed := (v_ap ->> 'filed_on')::date;
    IF v_ap IS NOT NULL AND v_filed IS NOT NULL THEN
      v_ev := v_ev || jsonb_build_object('date', v_filed, 'kind', 'appeal_filed', 'own_key', o.own_key, 'item_id', o.id,
        'title', CASE WHEN v_filed < v_last THEN 'Appeal filed in time'
                      WHEN v_filed = v_last THEN 'Appeal filed on the last day of the 3 months'
                      WHEN v_filed <= v_condone THEN 'Appeal filed ' || (v_filed - v_last) || ' day' || CASE WHEN v_filed - v_last = 1 THEN '' ELSE 's' END || ' after the 3 months'
                      ELSE 'Appeal filed after the time the law allows' END,
        'detail', 'Against ' || coalesce(o.form || ' ', '') || coalesce(o.ref, 'the order') || ' communicated on ' || to_char(v_comm, 'DD Mon YYYY')
                  || '; the time ran to ' || to_char(v_last, 'DD Mon YYYY') || ' (the day of the order not counted)'
                  || CASE WHEN v_filed > v_last AND v_filed <= v_condone
                          THEN '. The authority may condone a delay up to ' || to_char(v_condone, 'DD Mon YYYY') || ' for sufficient cause' ELSE '' END
                  || CASE WHEN v_ap ->> 'order_comm_date' IS NULL THEN '. Counted from the order''s date: if it reached the client later, the time runs from then' ELSE '' END || '.',
        'tone', CASE WHEN v_filed <= v_last THEN 'ok' WHEN v_filed <= v_condone THEN 'warn' ELSE 'danger' END,
        'law', CASE WHEN v_tribunal THEN 's.112(1)' ELSE 's.107(1)' END);

      -- L2, L3. The pre-deposit, per Act where the record gives the heads.
      -- 20261211120000: the order's date (s.129: 10% from 1 Oct 2025) and its show cause
      -- notice's (penalty-only: 10% only where the SCN issued on or after 1 Oct 2025).
      v_scn_d := (SELECT max(coalesce((y ->> 'issue_date')::date, (y ->> 'date')::date)) FROM jsonb_array_elements(v_items) y
                   WHERE y ->> 'kind' = 'notice' AND y ->> 'form' IN ('DRC-01', 'MOV-07', 'MOV-10') AND y ->> 'own_key' = o.own_key
                     AND coalesce((y ->> 'issue_date')::date, (y ->> 'date')::date) <= o.d
                     AND coalesce(y #>> '{facts,type}', '') NOT ILIKE '%adjourn%');
      v_chk := public.notice_predeposit_required(v_ap -> 'amounts', v_kind, v_filed, o.d, v_scn_d);
      IF v_chk IS NOT NULL AND jsonb_array_length(v_chk -> 'heads') > 0 THEN
        v_ev := v_ev || jsonb_build_object('date', v_filed, 'kind', 'predeposit', 'own_key', o.own_key, 'item_id', o.id,
          'title', CASE WHEN (v_chk ->> 'ok')::boolean THEN 'Pre-deposit of ' || public.notice_inr((v_chk ->> 'paid')::numeric) || ' paid with the appeal'
                        ELSE 'Pre-deposit short on ' || (SELECT string_agg(s, ', ') FROM jsonb_array_elements_text(v_chk -> 'short') s) END,
          'detail', (SELECT string_agg(upper(hd ->> 'head') || ': ' || public.notice_inr((hd ->> 'paid')::numeric) || ' paid of '
                                       || public.notice_inr((hd ->> 'required')::numeric)
                                       || CASE WHEN (hd ->> 'admitted')::numeric > 0 THEN ' (admitted ' || public.notice_inr((hd ->> 'admitted')::numeric) || ')' ELSE '' END
                                       || CASE WHEN (hd ->> 'capped')::boolean THEN ' (capped)' ELSE '' END, '; ')
                       FROM jsonb_array_elements(v_chk -> 'heads') hd)
                    || '. ' || trim(to_char((v_chk ->> 'pct')::numeric, 'FM990.##')) || '% of the ' || (v_chk ->> 'on') || ' in dispute, per Act'
                    || CASE WHEN v_kind = 'first' THEN ', with the admitted amount in full' ELSE '' END || '.'
                    || coalesce(' ' || (v_chk ->> 'note'), '')
                    || coalesce(' Paid by PRN ' || (v_ap ->> 'predeposit_prn') || '.', '')
                    || CASE WHEN (v_chk ->> 'ok')::boolean THEN ' Recovery of the rest is stayed while the appeal is pending.' ELSE '' END,
          'tone', CASE WHEN (v_chk ->> 'ok')::boolean THEN 'ok' ELSE 'danger' END,
          'prn', v_ap ->> 'predeposit_prn', 'heads', v_chk -> 'heads',
          'law', CASE WHEN v_tribunal THEN 's.112(8), s.112(9)' WHEN v_kind = 's129' THEN 'proviso to s.107(6)' ELSE 's.107(6), s.107(7)' END);
      ELSE
        v_pct := coalesce((v_ap ->> 'predeposit_pct')::numeric,
                          CASE WHEN v_tribunal AND v_filed < DATE '2024-11-01' THEN 20
                               WHEN v_tribunal THEN coalesce(public.litigation_rule_value('predeposit_pct.s112'), 10)
                               ELSE coalesce(public.litigation_rule_value('predeposit_pct.s107'), 10) END);
        IF (v_ap ->> 'disputed_tax') IS NOT NULL AND (v_ap ->> 'predeposit') IS NULL THEN
          -- 20261025170000: no amount on the portal record is not "₹0 paid".
          v_req := round((v_ap ->> 'disputed_tax')::numeric * v_pct / 100);
          v_ev := v_ev || jsonb_build_object('date', v_filed, 'kind', 'predeposit', 'own_key', o.own_key, 'item_id', o.id,
            'title', 'Pre-deposit not shown on the portal record',
            'detail', trim(to_char(v_pct, 'FM990.##')) || '% of the tax in dispute, ' || public.notice_inr((v_ap ->> 'disputed_tax')::numeric)
                      || ', is ' || public.notice_inr(v_req) || '. Check the payment on the APL-01 or the APL-02.',
            'tone', 'info',
            'law', CASE WHEN v_tribunal THEN 's.112(8), s.112(9)' ELSE 's.107(6), s.107(7)' END);
        ELSIF (v_ap ->> 'disputed_tax') IS NOT NULL THEN
          v_req := round((v_ap ->> 'disputed_tax')::numeric * v_pct / 100);
          v_ev := v_ev || jsonb_build_object('date', v_filed, 'kind', 'predeposit', 'own_key', o.own_key, 'item_id', o.id,
            'title', CASE WHEN (v_ap ->> 'predeposit')::numeric + 1 >= v_req
                          THEN 'Pre-deposit of ' || public.notice_inr((v_ap ->> 'predeposit')::numeric) || ' paid with the appeal'
                          ELSE 'Pre-deposit short: ' || public.notice_inr((v_ap ->> 'predeposit')::numeric) || ' paid, ' || public.notice_inr(v_req) || ' required' END,
            'detail', trim(to_char(v_pct, 'FM990.##')) || '% of the tax in dispute, ' || public.notice_inr((v_ap ->> 'disputed_tax')::numeric)
                      || ', is ' || public.notice_inr(v_req) || coalesce(' (total in dispute ' || public.notice_inr((v_ap ->> 'disputed_total')::numeric) || ')', '')
                      || coalesce('. Paid by PRN ' || (v_ap ->> 'predeposit_prn'), '')
                      || '. The record gives no amounts per Act, so CGST, SGST and IGST could not be checked one by one.',
            'tone', CASE WHEN (v_ap ->> 'predeposit')::numeric + 1 >= v_req THEN 'ok' ELSE 'danger' END,
            'prn', v_ap ->> 'predeposit_prn',
            'law', CASE WHEN v_tribunal THEN 's.112(8), s.112(9)' ELSE 's.107(6), s.107(7)' END);
        ELSIF (v_ap ->> 'predeposit') IS NOT NULL THEN
          v_ev := v_ev || jsonb_build_object('date', v_filed, 'kind', 'predeposit', 'own_key', o.own_key, 'item_id', o.id,
            'title', 'Pre-deposit of ' || public.notice_inr((v_ap ->> 'predeposit')::numeric) || ' recorded',
            'detail', 'Recorded with the appeal; the tax in dispute is not on record, so the amount could not be checked against '
                      || trim(to_char(v_pct, 'FM990.##')) || '%.',
            'tone', 'info', 'law', CASE WHEN v_tribunal THEN 's.112(8)' ELSE 's.107(6)' END);
        END IF;
      END IF;
    ELSIF v_ap IS NOT NULL THEN
      v_ev := v_ev || jsonb_build_object('date', v_last, 'kind', 'appeal_window', 'own_key', o.own_key, 'item_id', o.id,
        'title', 'Appeal filed (date not on the portal record)', 'detail', 'The time to appeal ran to ' || to_char(v_last, 'DD Mon YYYY') || '.',
        'tone', 'info', 'law', CASE WHEN v_tribunal THEN 's.112(1)' ELSE 's.107(1)' END);
    ELSIF v_today <= v_last THEN
      v_ev := v_ev || jsonb_build_object('date', v_last, 'kind', 'appeal_window', 'own_key', o.own_key, 'item_id', o.id,
        'title', 'Last day to appeal ' || coalesce(o.form || ' ', '') || coalesce(o.ref, 'the order'),
        'detail', (v_last - v_today) || ' days left. Then up to ' || to_char(v_condone, 'DD Mon YYYY') || ' only with a delay the authority condones.'
                  || CASE WHEN v_tribunal THEN ' A Tribunal appeal is filed on the GSTAT portal: record it on the Appeal view once filed.' ELSE '' END,
        'tone', 'warn', 'law', CASE WHEN v_tribunal THEN 's.112(1)' ELSE 's.107(1)' END);
    ELSIF v_today <= v_condone THEN
      v_ev := v_ev || jsonb_build_object('date', v_last, 'kind', 'appeal_window', 'own_key', o.own_key, 'item_id', o.id,
        'title', 'The time to appeal ended, no appeal on record',
        'detail', 'An appeal can still be filed up to ' || to_char(v_condone, 'DD Mon YYYY') || ' with reasons for the delay.',
        'tone', 'danger', 'law', v_cond_law);
    ELSIF o.is_open OR o.form IN ('DRC-07', 'APL-04') THEN
      v_ev := v_ev || jsonb_build_object('date', v_condone, 'kind', 'appeal_window', 'own_key', o.own_key, 'item_id', o.id,
        'title', 'Time to appeal ' || coalesce(o.form || ' ', '') || coalesce(o.ref, 'the order') || ' is over, no appeal on record',
        'detail', 'The time ran to ' || to_char(v_last, 'DD Mon YYYY') || ', the condonable time to ' || to_char(v_condone, 'DD Mon YYYY') || '.'
                  || CASE WHEN v_tribunal THEN ' If a Tribunal appeal was filed on the GSTAT portal, record it on the Appeal view.' ELSE '' END,
        'tone', CASE WHEN o.is_open THEN 'danger' ELSE 'muted' END, 'law', v_cond_law);
    END IF;

    -- P5. An appeal pending: how long, and any recovery step after it (s.107(7), s.112(9)).
    IF v_filed IS NOT NULL THEN
      v_status := lower(coalesce(v_ap ->> 'portal_status', ''));
      v_months := (extract(year FROM age(v_today, v_filed)) * 12 + extract(month FROM age(v_today, v_filed)))::int;
      IF v_status !~ 'withdraw|dispos|order issued|decided|rejected|dismiss|allowed|closed'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) y
                          WHERE y ->> 'kind' = 'notice' AND y ->> 'form' = 'APL-04' AND (y ->> 'date')::date >= v_filed)
         AND v_months >= 12 THEN
        v_ev := v_ev || jsonb_build_object('date', v_today, 'kind', 'order_check', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Appeal pending for ' || v_months || ' months',
          'detail', 'Filed on ' || to_char(v_filed, 'DD Mon YYYY') || '; the authority should decide within a year where it can (s.107(13)). Ask for a hearing date, and keep the stay of recovery on record.',
          'tone', 'warn', 'law', 's.107(13)');
      END IF;
      FOR h IN
        SELECT (y ->> 'date')::date AS d, y ->> 'form' AS form, y ->> 'reference' AS ref, y ->> 'id' AS id
          FROM jsonb_array_elements(v_items) y
         WHERE y ->> 'kind' = 'notice' AND y ->> 'form' IN ('DRC-13', 'DRC-16', 'DRC-22') AND (y ->> 'date')::date > v_filed
      LOOP
        v_ev := v_ev || jsonb_build_object('date', h.d, 'kind', 'order_check', 'own_key', o.own_key, 'item_id', h.id,
          'title', 'Recovery step after the appeal: ' || h.form || coalesce(' ' || h.ref, ''),
          'detail', 'Once the pre-deposit is paid, recovery of the rest is deemed stayed while the appeal is pending. Write to the officer with the APL-01 and the pre-deposit, and ask for the ' || h.form || ' to be withdrawn.',
          'tone', 'danger', 'law', CASE WHEN v_tribunal THEN 's.112(9)' ELSE 's.107(7)' END);
      END LOOP;
    END IF;

    IF o.form = 'DRC-07' THEN
      IF (o.facts ->> 'due') IS NOT NULL THEN
        v_ev := v_ev || jsonb_build_object('date', (o.facts ->> 'due')::date, 'kind', 'payment_due', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Demand payable by this date',
          'detail', CASE WHEN v_filed IS NOT NULL AND v_filed <= (o.facts ->> 'due')::date THEN 'Recovery of the rest is stayed by the appeal and its pre-deposit.'
                         WHEN v_filed IS NOT NULL THEN 'The appeal was filed after this date; recovery of the rest is stayed from the pre-deposit.'
                         ELSE 'Unpaid after this date, the demand can be recovered (s.79).' END,
          'tone', CASE WHEN v_filed IS NOT NULL OR (o.facts ->> 'due')::date < v_today THEN 'muted' ELSE 'warn' END, 'law', 's.78');
      END IF;
      v_sec := public.notice_section_of(o.sec);
      v_fy_start := public.notice_fy_start(o.fy);
      -- P6. A DRC-03 paid in the matter settles a confirmed demand only once it is
      -- adjusted against it in DRC-03A (rule 142(2B)); the liability register is not read.
      FOR h IN
        SELECT df.arn, df.filed_date AS d, df.cause_of_payment AS cause
          FROM public.drc03_facts df
         WHERE df.client_id = p_client_id AND df.filed_date IS NOT NULL
           AND (df.notice_id IN (SELECT (y ->> 'id')::uuid FROM jsonb_array_elements(v_items) y WHERE y ->> 'kind' = 'notice')
                OR (df.cause_of_payment ~* '(scn|show cause|order|demand|drc[ -]?0?1|drc[ -]?0?7)'
                    AND df.filed_date >= coalesce((SELECT min(coalesce((y ->> 'issue_date')::date, (y ->> 'date')::date)) FROM jsonb_array_elements(v_items) y
                                                    WHERE y ->> 'kind' = 'notice' AND y ->> 'own_key' = o.own_key), o.d)))
      LOOP
        v_ev := v_ev || jsonb_build_object('date', h.d, 'kind', 'order_check', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'DRC-03 ' || coalesce(h.arn, '') || ' paid: adjust it against the demand in DRC-03A',
          'detail', 'A payment by DRC-03 towards a demand confirmed by an order must be adjusted against it in FORM DRC-03A, or the demand stays in the electronic liability register and can be recovered again.'
                    || coalesce(' Cause given: ' || left(h.cause, 120) || '.', '') || ' Check the liability register on the portal.',
          'tone', 'warn', 'law', 'rule 142(2B)');
      END LOOP;
      IF v_sec = '74' AND (v_fy_start IS NULL OR v_fy_start < 2024) THEN
        v_ev := v_ev || jsonb_build_object('date', v_comm + 30, 'kind', 'pay_to_close', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Last day to pay with a 50% penalty and close',
          'detail', 'Tax, interest and 50% of the penalty paid within 30 days of the order ends the proceedings.',
          'tone', CASE WHEN v_comm + 30 >= v_today THEN 'warn' ELSE 'muted' END, 'law', 's.74(11)');
      ELSIF v_sec = '74A' OR v_fy_start >= 2024 THEN
        v_ev := v_ev || jsonb_build_object('date', v_comm + 60, 'kind', 'pay_to_close', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Last day to pay with a 50% penalty and close (where fraud is held)',
          'detail', 'Where the order holds fraud or suppression, tax, interest and 50% of the tax as penalty paid within 60 days of the order end the proceedings.',
          'tone', CASE WHEN v_comm + 60 >= v_today THEN 'warn' ELSE 'muted' END, 'law', 's.74A(11)');
      END IF;

      -- L1. An order passed after its time limit is a ground of appeal.
      v_lim := public.notice_limitation(o.fy, v_sec);
      v_order_by := CASE WHEN v_lim IS NULL OR v_lim ->> 'regime' = '74A' THEN NULL
                         WHEN v_sec = '74' THEN (v_lim ->> 's74_order_by')::date
                         WHEN v_sec = '73' THEN (v_lim ->> 's73_order_by')::date END;
      IF v_order_by IS NOT NULL AND o.d > v_order_by THEN
        v_ev := v_ev || jsonb_build_object('date', o.d, 'kind', 'limitation', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Order passed after the time limit',
          'detail', 'For FY ' || (v_lim ->> 'fy') || ' an order under s.' || v_sec || ' had to issue by ' || to_char(v_order_by, 'DD Mon YYYY')
                    || CASE WHEN v_sec = '73' THEN ' (' || coalesce(v_lim ->> 's73_basis', 's.73(10)') || ')' ELSE ' (s.74(10))' END
                    || '. A ground of appeal; first check it is not a fresh order on remand (s.75(3)) or a rectification.',
          'tone', 'danger', 'law', CASE WHEN v_sec = '74' THEN 's.74(10)' ELSE 's.73(10)' END, 'ground', true);
      END IF;

      -- L13. The order against its show cause notice: amount (s.75(7)) and hearing (s.75(4)).
      SELECT (y ->> 'demand')::numeric AS amt, (y ->> 'date')::date AS d, y ->> 'reference' AS ref INTO h
        FROM jsonb_array_elements(v_items) y
       WHERE y ->> 'kind' = 'notice' AND y ->> 'form' = 'DRC-01' AND y ->> 'own_key' = o.own_key
         AND coalesce((y ->> 'issue_date')::date, (y ->> 'date')::date) <= o.d
         AND coalesce(y #>> '{facts,type}', '') NOT ILIKE '%adjourn%'
       ORDER BY coalesce(y ->> 'issue_date', y ->> 'date') DESC LIMIT 1;
      IF FOUND THEN
        IF h.amt > 0 AND o.demand > h.amt + 1 THEN
          v_ev := v_ev || jsonb_build_object('date', o.d, 'kind', 'order_check', 'own_key', o.own_key, 'item_id', o.id,
            'title', 'The order demands more than the show cause notice',
            'detail', public.notice_inr(o.demand) || ' in the order against ' || public.notice_inr(h.amt) || ' in the DRC-01'
                      || coalesce(' ' || h.ref, '') || '. An order cannot go beyond the amount or grounds of the notice: a ground of appeal.',
            'tone', 'danger', 'law', 's.75(7)', 'ground', true);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) y
                        WHERE y ->> 'own_key' = o.own_key
                          AND (coalesce((y #>> '{facts,hearing,date}')::date, (y ->> 'hearing_date')::date) <= o.d
                               OR (y ->> 'form' IN ('ADJOURNMENT', 'APL-HEARING') AND (y ->> 'date')::date <= o.d)
                               OR (coalesce(y #>> '{facts,type}', '') ILIKE '%hearing%' AND (y ->> 'date')::date <= o.d))) THEN
          v_ev := v_ev || jsonb_build_object('date', o.d, 'kind', 'order_check', 'own_key', o.own_key, 'item_id', o.id,
            'title', 'No personal hearing on record before this order',
            'detail', 'A hearing must be given where it is asked for or an adverse decision is contemplated. Check the case papers; if none was given, it is a ground of appeal.',
            'tone', 'warn', 'law', 's.75(4)', 'ground', true);
        END IF;
      END IF;
    END IF;

    -- L6. A best judgment order falls away if the return is filed in time.
    IF o.form = 'ASMT-13' THEN
      v_d := o.d + coalesce(public.litigation_rule_value('withdrawal_days.s62'), 60)::int;
      v_ev := v_ev || jsonb_build_object('date', v_d, 'kind', 'withdrawal', 'own_key', o.own_key, 'item_id', o.id,
        'title', 'File the return by this date and the order is deemed withdrawn',
        'detail', 'Within 60 days of the order, with the late fee and interest; up to '
                  || to_char(v_d + coalesce(public.litigation_rule_value('withdrawal_ext_days.s62'), 60)::int, 'DD Mon YYYY')
                  || ' with an additional late fee of ₹100 a day.',
        'tone', CASE WHEN v_d >= v_today THEN 'danger' ELSE 'muted' END, 'law', 's.62(2)');
    END IF;

    -- L7. A cancelled registration: the time to apply for revocation.
    IF o.form = 'REG-19' THEN
      v_d := o.d + coalesce(public.litigation_rule_value('revocation_days.reg21'), 90)::int;
      v_has_order := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) y
                              WHERE y ->> 'kind' = 'notice' AND y ->> 'form' IN ('REG-17', 'REG-SCN')
                                AND (y ->> 'date')::date BETWEEN o.d - 200 AND o.d);
      IF v_d + 180 >= v_today - 30 THEN
        v_ev := v_ev || jsonb_build_object('date', v_d, 'kind', 'revocation', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Last day to apply for revocation (REG-21)',
          'detail', CASE WHEN v_has_order THEN '' ELSE 'No cancellation notice is on record: if the client asked for the cancellation (REG-16), nothing is due. ' END
                    || 'File the pending returns and pay the dues first. The time can be extended by up to 180 days, to '
                    || to_char(v_d + coalesce(public.litigation_rule_value('revocation_ext_days.reg21'), 180)::int, 'DD Mon YYYY')
                    || '; an appeal under s.107 is the other way.',
          'tone', CASE WHEN v_d < v_today THEN 'muted' WHEN v_has_order THEN 'warn' ELSE 'info' END, 'law', 's.30, rule 23');
      END IF;
    END IF;

    -- L8. Rectification of an error apparent on the record, within 3 months.
    IF o.form IN ('DRC-07', 'DRC-07A', 'ASMT-13', 'ASMT-15', 'ASMT-16', 'RFD-06', 'RFD-07', 'MOV-09', 'MOV-11', 'APL-04') AND o.is_open THEN
      v_d := public.litigation_rule_add(o.d, 'rectification_months.s161');
      IF v_d >= v_today THEN
        v_ev := v_ev || jsonb_build_object('date', v_d, 'kind', 'rectification', 'own_key', o.own_key, 'item_id', o.id,
          'title', 'Last day to ask for rectification of an apparent error',
          'detail', 'Within 3 months of the order (s.161); the authority cannot rectify after 6 months. The time to appeal keeps running while a rectification is pending.',
          'tone', 'info', 'law', 's.161');
      END IF;
    END IF;
  END LOOP;

  RETURN (SELECT coalesce(jsonb_agg(e || jsonb_build_object('upcoming', (e ->> 'date')::date >= v_today)
                                    ORDER BY (e ->> 'date')::date DESC, e ->> 'kind'), '[]'::jsonb)
            FROM jsonb_array_elements(v_ev) e WHERE e ->> 'date' IS NOT NULL);
END;
$function$;
GRANT EXECUTE ON FUNCTION public.notice_case_key_dates(uuid, text) TO anon, authenticated, service_role;

-- ── 3. Papers dated by the portal's filing date ─────────────────────────────
-- notice_case_correspondence as in 20261025200000 (security_invoker kept), an
-- application of the case folder dated by its portal filing date first.
CREATE OR REPLACE VIEW public.notice_case_correspondence WITH (security_invoker = true) AS
WITH n AS MATERIALIZED (
  SELECT f.id, f.client_id, f.case_id, f.category, f.form_code, f.form_label, f.notice_type, f.reference_number,
         f.issue_date, f.first_seen_at, public.notice_case_key(f.client_id, f.case_id, f.category, f.id) AS case_key,
         public.notice_case_key(f.case_id, f.category, f.id) AS own_key
    FROM public.notice_facts f
), firsts AS (
  SELECT g.client_id, min(g.first_seen_at) AS first_at FROM public.gst_notices g GROUP BY g.client_id
), fi AS MATERIALIZED (
  -- 20261025200000: each folder item's case resolved once (notice_case_root was called three times an item).
  SELECT fi.*, public.notice_case_root(fi.client_id, fi.case_id) AS root
    FROM public.gst_case_folder_items fi
   WHERE fi.deleted_at IS NULL
), ap AS MATERIALIZED (
  SELECT a.*, upper(btrim(a.arn)) AS arn_key, public.notice_case_root(a.client_id, upper(btrim(a.arn))) AS root
    FROM public.gst_portal_applications a
   WHERE a.deleted_at IS NULL AND nullif(btrim(a.arn), '') IS NOT NULL
), items AS (
  SELECT n.client_id, n.case_key, 'notice'::text AS kind, n.id AS item_id, 'department'::text AS from_party,
         -- 20261014120000: the date on the notice; never the day it was synced.
         coalesce(n.issue_date, (SELECT public.notice_doc_date_ok(d.doc_date) FROM public.ai_documents d
                                  WHERE d.notice_id = n.id AND d.status = 'done' ORDER BY d.updated_at DESC LIMIT 1)) AS item_date, n.first_seen_at,
         coalesce(n.form_code || ' · ', '') || coalesce(n.form_label, n.notice_type, 'Notice') AS label,
         n.reference_number AS reference, NULL::text AS folder_section, n.own_key
    FROM n
  UNION ALL
  SELECT fi.client_id, fi.root, 'document', fi.id, public.notice_folder_from(fi.folder_section),
         -- 20261014120000: the date printed on the document (as the AI read it) first, then the portal's date; never the sync date.
         -- 20261211120000: an application we filed (an APL-01, an RFD-01) is dated by the portal's own filing
         -- date first: the AI reads the date of the order or claim it quotes.
         coalesce(CASE WHEN upper(coalesce(fi.folder_section, '')) = 'APLCN' AND jsonb_typeof(fi.raw_json) = 'object' THEN
                    coalesce(public.notices_parse_portal_date(fi.raw_json #>> '{authdtls,dt}'),
                             public.notices_parse_portal_date(fi.raw_json ->> 'insertTimeStamp'),
                             public.notices_parse_portal_date(fi.raw_json ->> 'rfdSubDt'),
                             public.notices_parse_portal_date(fi.raw_json ->> 'arndt'),
                             public.notices_parse_portal_date(fi.raw_json ->> 'arnGenDate'),
                             public.notices_parse_portal_date(fi.raw_json ->> 'dof')) END,
                  (SELECT public.notice_doc_date_ok(d.doc_date) FROM public.ai_documents d
                    WHERE d.folder_item_id = fi.id AND d.status = 'done' ORDER BY d.updated_at DESC LIMIT 1),
                  public.notice_folder_item_date(fi.raw_json)), fi.first_seen_at,
         -- 20261025140000: an appeal's own application is its APL-01.
         CASE WHEN upper(coalesce(fi.folder_section, '')) = 'APLCN' AND public.notice_is_appeal_form(fi.raw_json)
              THEN 'APL-01 · Appeal filed' || coalesce(' against ' || nullif(btrim(coalesce(fi.raw_json #>> '{orddtl,ordnum}', fi.raw_json #>> '{orddtl,dmdid}')), ''), '')
              ELSE public.notice_folder_label(fi.folder_section, fi.raw_json) END,
         fi.reference_number, fi.folder_section, fi.case_id
    FROM fi
   WHERE EXISTS (SELECT 1 FROM n WHERE n.client_id = fi.client_id AND n.case_key = fi.root)
     -- The folder's copy of a notice already listed is that notice, not another item
     -- (20261025140000: only a copy in the notice's own portal case, never an application or a reply).
     AND NOT EXISTS (SELECT 1 FROM n WHERE n.client_id = fi.client_id AND n.case_key = fi.root
                       AND n.reference_number IS NOT NULL AND n.reference_number = fi.reference_number
                       AND upper(coalesce(fi.folder_section, '')) NOT IN ('APLCN', 'REPLY', 'REPLIES')
                       AND (upper(n.own_key) = upper(btrim(fi.case_id)) OR n.own_key LIKE 'N:%' OR n.own_key = 'REG'))
  UNION ALL
  -- 20261024120000: an application filed on the portal that has no case folder
  -- or notice of its own yet (an appeal only submitted), in the case it is against.
  SELECT a.client_id, a.root, 'application', a.id, 'taxpayer',
         a.filed_date, a.first_seen_at,
         coalesce(nullif(btrim(regexp_replace(coalesce(a.form_number, ''), '^GST\s+', '', 'i')), '') || ' · ', '')
           || coalesce(a.status, CASE a.case_type_cd WHEN 'APPEL' THEN 'Appeal' WHEN 'ADJWS' THEN 'Waiver application' WHEN 'ADJRO' THEN 'Rectification application' ELSE 'Application' END),
         a.arn_key, 'APLCN', a.arn_key
    FROM ap a
   WHERE EXISTS (SELECT 1 FROM n WHERE n.client_id = a.client_id AND n.case_key = a.root)
     AND NOT EXISTS (SELECT 1 FROM n WHERE n.client_id = a.client_id AND n.own_key = a.arn_key)
     AND NOT EXISTS (SELECT 1 FROM fi WHERE fi.client_id = a.client_id AND upper(btrim(fi.case_id)) = a.arn_key)
)
SELECT i.client_id, i.case_key, i.kind, i.item_id, i.from_party, i.item_date, i.first_seen_at, i.label, i.reference, i.folder_section,
       s.seen_at,
       (i.first_seen_at > fr.first_at + interval '1 hour'
        AND i.first_seen_at > now() - interval '30 days'
        AND i.first_seen_at > coalesce(s.seen_at, '-infinity'::timestamptz)) AS is_new,
       i.own_key
  FROM items i
  LEFT JOIN firsts fr ON fr.client_id = i.client_id
  LEFT JOIN public.notice_case_seen s ON s.client_id = i.client_id AND s.case_key = i.case_key;


-- ── 3, 4. The case's papers, and our own side ─────────────────────────────
-- notice_case_items as in 20261025200000, with:
--   * papers of one day in the order they arrived (oldest first);
--   * our replies (gst_notices.reply_date), unless the portal's own reply in
--     the case folder is there (its reference, or a reply of the same portal
--     case within a day): kind 'reply', from us;
--   * payments a person or the sync linked to a notice (notice_payments), with
--     the DRC-03 they name (gst_drc03_filings by its ARN only, never by a
--     loose match of its text), each DRC-03 once, and not when the DRC-03 is
--     itself a notice of the case: kind 'payment', from us;
--   * personal hearings: the litigation matter's hearings, and a notice's
--     hearing date, each date once, and not where a paper's portal record
--     already gives that hearing: kind 'hearing'.
CREATE OR REPLACE FUNCTION public.notice_case_items(p_client_id uuid, p_case_key text)
RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH c AS MATERIALIZED (
    SELECT c.* FROM public.notice_case_correspondence c
     WHERE c.client_id = p_client_id AND c.case_key = public.notice_case_root(p_client_id, p_case_key)
  ), papers AS MATERIALIZED (
    SELECT jsonb_build_object(
        'kind', c.kind, 'id', c.item_id, 'from', c.from_party, 'date', c.item_date, 'arrived_at', c.first_seen_at,
        'label', c.label, 'reference', c.reference, 'section', c.folder_section, 'is_new', c.is_new,
        'own_key', c.own_key,
        -- 20261025140000: what the portal's own record of the item says (an appeal's order, amounts, pre-deposit,
        -- documents; a hearing's date and place; a due date).
        'facts', public.notice_case_item_facts(c.client_id, c.kind, c.item_id, c.own_key, c.reference),
        'stage', f.stage, 'stage_label', f.stage_label, 'is_open', f.is_open, 'pdf_url', g.pdf_url,
        -- A notice carries the files of its copy in the case folder (same reference).
        -- 20261025140000: its own case's copy only, never the appeal or reply that quotes it.
        'attachments', (SELECT coalesce(jsonb_agg(a), '[]'::jsonb)
                          FROM public.gst_case_folder_items fi
                          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(fi.attachments) = 'array' THEN fi.attachments ELSE '[]'::jsonb END) a
                         WHERE fi.deleted_at IS NULL
                           AND ((c.kind = 'document' AND fi.id = c.item_id)
                             OR (c.kind = 'notice' AND fi.client_id = c.client_id AND public.notice_case_root(fi.client_id, fi.case_id) = c.case_key AND fi.reference_number = c.reference
                                AND upper(coalesce(fi.folder_section, '')) NOT IN ('APLCN', 'REPLY', 'REPLIES')
                                AND (upper(btrim(fi.case_id)) = upper(c.own_key) OR c.own_key LIKE 'N:%' OR c.own_key = 'REG')))),
        'ai', (SELECT jsonb_build_object('title', d.title, 'summary', d.summary, 'doc_kind', d.doc_kind, 'outcome', d.outcome,
                                         'doc_date', d.doc_date, 'status', d.status, 'reason_class', d.reason_class,
                                         'usage', d.usage, 'model', d.model)
                 FROM public.ai_documents d
                WHERE (c.kind = 'document' AND d.folder_item_id = c.item_id)
                   OR (c.kind = 'notice' AND d.notice_id = c.item_id AND d.source = 'workspace')
                   OR (c.kind = 'notice' AND d.folder_item_id IN (
                         SELECT fi.id FROM public.gst_case_folder_items fi
                          WHERE fi.client_id = c.client_id AND public.notice_case_root(fi.client_id, fi.case_id) = c.case_key AND fi.reference_number = c.reference
                                AND upper(coalesce(fi.folder_section, '')) NOT IN ('APLCN', 'REPLY', 'REPLIES')
                                AND (upper(btrim(fi.case_id)) = upper(c.own_key) OR c.own_key LIKE 'N:%' OR c.own_key = 'REG') AND fi.deleted_at IS NULL))
                ORDER BY (d.status = 'done') DESC, (d.summary IS NOT NULL) DESC, d.sort_date DESC NULLS LAST
                LIMIT 1),
        'notice_read', CASE WHEN c.kind = 'notice' THEN
               (SELECT jsonb_build_object('status', x.status, 'outcome', x.outcome, 'summary', nullif(x.detail ->> 'summary', ''),
                                          'usage', x.usage, 'model', x.model)
                  FROM public.notice_extractions x WHERE x.notice_id = c.item_id AND x.source = 'ai'
                 ORDER BY x.created_at DESC LIMIT 1) END
      ) AS row
      FROM c
      LEFT JOIN public.notice_facts f ON c.kind = 'notice' AND f.id = c.item_id AND f.client_id = p_client_id
      LEFT JOIN public.gst_notices g ON c.kind = 'notice' AND g.id = c.item_id
  ), cn AS (
    -- 20261211120000: the case's notices, for our own side of it.
    SELECT c.item_id, c.own_key, c.reference, c.first_seen_at, g.form_code, g.reply_date, g.reply_ref_number,
           g.hearing_date, g.hearing_note, g.matter_id
      FROM c JOIN public.gst_notices g ON g.id = c.item_id AND g.client_id = p_client_id AND g.deleted_at IS NULL
     WHERE c.kind = 'notice'
  ), heard AS (
    -- The hearings a paper's portal record already gives.
    SELECT DISTINCT (p.row #>> '{facts,hearing,date}')::date AS d FROM papers p WHERE p.row #>> '{facts,hearing,date}' IS NOT NULL
  ), ours AS (
    -- Our replies.
    SELECT jsonb_build_object('kind', 'reply', 'id', cn.item_id, 'from', 'taxpayer', 'date', cn.reply_date, 'arrived_at', NULL,
             'label', 'Reply filed' || coalesce(' to the ' || cn.form_code, '') || coalesce(' ' || cn.reference, ''),
             'reference', cn.reply_ref_number, 'section', NULL, 'is_new', false, 'own_key', cn.own_key,
             'facts', jsonb_strip_nulls(jsonb_build_object('replied_to', cn.reference)),
             'stage', NULL, 'stage_label', NULL, 'is_open', NULL, 'pdf_url', NULL, 'attachments', '[]'::jsonb,
             'ai', NULL, 'notice_read', NULL) AS row
      FROM cn
     WHERE cn.reply_date IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM c r
                        WHERE r.kind = 'document' AND upper(coalesce(r.folder_section, '')) IN ('REPLY', 'REPLIES')
                          AND ((cn.reply_ref_number IS NOT NULL AND upper(btrim(r.reference)) = upper(btrim(cn.reply_ref_number)))
                               OR (upper(coalesce(r.own_key, '')) = upper(coalesce(cn.own_key, ''))
                                   AND r.item_date BETWEEN cn.reply_date - 1 AND cn.reply_date + 1)))
    UNION ALL
    -- Payments linked to a notice, each DRC-03 once.
    SELECT row FROM (
      SELECT DISTINCT ON (coalesce(upper(btrim(np.drc03_arn)), np.id::text))
             jsonb_build_object('kind', 'payment', 'id', np.id, 'from', 'taxpayer', 'date', coalesce(np.paid_on, d.filed_date), 'arrived_at', NULL,
               'label', CASE np.kind WHEN 'pre_deposit' THEN 'Pre-deposit paid' WHEN 'drc03' THEN 'Paid by DRC-03' ELSE 'Payment made' END
                        || coalesce(' ' || public.notice_inr(coalesce(nullif(np.amount, 0), nullif(coalesce(d.cash_amount, 0) + coalesce(d.credit_amount, 0), 0))), ''),
               'reference', coalesce(np.drc03_arn, d.arn), 'section', NULL, 'is_new', false, 'own_key', cn.own_key,
               'facts', jsonb_strip_nulls(jsonb_build_object(
                          'amount', coalesce(nullif(np.amount, 0), nullif(coalesce(d.cash_amount, 0) + coalesce(d.credit_amount, 0), 0)),
                          'paid_against', cn.reference, 'cause', nullif(btrim(d.cause_of_payment), ''), 'portal_status', d.status)),
               'stage', NULL, 'stage_label', NULL, 'is_open', NULL, 'pdf_url', d.pdf_url, 'attachments', '[]'::jsonb,
               'ai', NULL, 'notice_read', NULL) AS row
        FROM cn
        JOIN public.notice_payments np ON np.notice_id = cn.item_id
        LEFT JOIN public.gst_drc03_filings d ON d.client_id = p_client_id AND d.deleted_at IS NULL AND np.drc03_arn IS NOT NULL
                                             AND upper(btrim(d.arn)) = upper(btrim(np.drc03_arn))
       WHERE coalesce(np.paid_on, d.filed_date) IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM c x WHERE x.kind = 'notice' AND np.drc03_arn IS NOT NULL
                           AND upper(btrim(x.reference)) = upper(btrim(np.drc03_arn)))
       ORDER BY coalesce(upper(btrim(np.drc03_arn)), np.id::text), np.created_at
    ) pay
    UNION ALL
    -- Personal hearings, each date once, the matter's record first.
    SELECT row FROM (
      SELECT DISTINCT ON (hh.d) hh.row
        FROM (
          SELECT (mh.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date AS d, 0 AS pri,
                 jsonb_build_object('kind', 'hearing', 'id', mh.id,
                   'from', CASE WHEN cardinality(coalesce(mh.attended_by, '{}')) > 0 OR mh.outcome IS NOT NULL THEN 'taxpayer' ELSE 'department' END,
                   'date', (mh.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, 'arrived_at', NULL,
                   'label', 'Personal hearing' || CASE WHEN mh.adjourned THEN ', adjourned' WHEN cardinality(coalesce(mh.attended_by, '{}')) > 0 THEN ', attended' ELSE '' END,
                   'reference', NULL, 'section', NULL, 'is_new', false, 'own_key', cn.own_key,
                   'facts', jsonb_strip_nulls(jsonb_build_object('hearing', jsonb_strip_nulls(jsonb_build_object(
                              'date', (mh.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, 'time', to_char(mh.scheduled_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI'),
                              'venue', nullif(btrim(coalesce(mh.venue, '')), ''))),
                              'type', nullif(btrim(coalesce(mh.outcome, mh.notes, '')), ''))),
                   'stage', NULL, 'stage_label', NULL, 'is_open', NULL, 'pdf_url', NULL, 'attachments', '[]'::jsonb,
                   'ai', NULL, 'notice_read', NULL) AS row
            FROM (SELECT DISTINCT ON (cn.matter_id) cn.matter_id, cn.own_key FROM cn WHERE cn.matter_id IS NOT NULL ORDER BY cn.matter_id, cn.own_key) cn
            JOIN public.matter_hearings mh ON mh.matter_id = cn.matter_id
           WHERE mh.scheduled_at IS NOT NULL
          UNION ALL
          SELECT cn.hearing_date, 1,
                 jsonb_build_object('kind', 'hearing', 'id', cn.item_id, 'from', 'department', 'date', cn.hearing_date, 'arrived_at', NULL,
                   'label', 'Personal hearing fixed' || coalesce(' by ' || cn.reference, ''),
                   'reference', NULL, 'section', NULL, 'is_new', false, 'own_key', cn.own_key,
                   'facts', jsonb_strip_nulls(jsonb_build_object('hearing', jsonb_build_object('date', cn.hearing_date),
                              'type', nullif(btrim(coalesce(cn.hearing_note, '')), ''))),
                   'stage', NULL, 'stage_label', NULL, 'is_open', NULL, 'pdf_url', NULL, 'attachments', '[]'::jsonb,
                   'ai', NULL, 'notice_read', NULL)
            FROM cn WHERE cn.hearing_date IS NOT NULL
        ) hh
       WHERE NOT EXISTS (SELECT 1 FROM heard WHERE heard.d = hh.d)
       ORDER BY hh.d, hh.pri, hh.row ->> 'id'
    ) hear
  )
  -- 20261211120000: newest day first; on one day, the papers in the order they arrived.
  SELECT coalesce(jsonb_agg(x.row ORDER BY (x.row ->> 'date') DESC NULLS LAST, (x.row ->> 'arrived_at') ASC NULLS LAST,
                                           x.row ->> 'kind', x.row ->> 'id'), '[]'::jsonb)
    FROM (SELECT row FROM papers UNION ALL SELECT row FROM ours) x
$$;
GRANT EXECUTE ON FUNCTION public.notice_case_items(uuid, text) TO anon, authenticated, service_role;

-- ── 7. A show cause notice in an appeal ───────────────────────────────────
-- The portal lists the appellate authority's notice before an order more
-- prejudicial to the appellant (first proviso to s.107(11): enhancing a fee
-- or penalty, confiscating goods of greater value, or reducing a refund or
-- input tax credit; second proviso: tax found short only after a notice under
-- s.73, s.74 or s.74A) as "Appeal | Show cause notice issued". The
-- DRC-01 rule's "show cause notice" took it, and the appeal's case read as a
-- fresh demand with a 30 day reply clock (Unity Organics, ZD240226030521Z in
-- appeal AD240124017372O). This rule comes before it; the form rules' own
-- trigger (trg_notice_form_rules_reclassify) re-codes the notices it matches.
INSERT INTO public.notice_form_rules (form_code, match_order, pattern, label, category, default_priority, reply_days, reply_day_kind, clock_basis, appeal_section, auto_close_reason, note)
VALUES ('APL-SCN', 13, '^\s*appeals?\M[^|]*\|.*(show cause|\mscn\M)|apl[- ]?scn\M', 'Show cause notice in an appeal (proviso to s.107(11))', 'Appeal', 'High', NULL, 'calendar',
        'Reply by the date the appellate authority gives; no statutory clock of its own', NULL, NULL,
        'A notice the appellate authority issues in an appeal before an order more prejudicial to the appellant; never a DRC-01 (20261211120000).')
ON CONFLICT (form_code) DO NOTHING;

INSERT INTO public.notice_type_settings (form_code, response_need, show_on_dashboard, hidden, updated_by_name)
VALUES ('APL-SCN', 'critical', true, false, 'Counsel ready 11 Dec 2026')
ON CONFLICT (form_code) DO NOTHING;

-- Its reply options: the general reply and the request for time, as the law
-- audit gave RVN-01 and MOV-10 theirs (20261026110000).
INSERT INTO public.reply_templates (key, title, summary, stance, forms, sort, body, is_active, updated_by_name)
SELECT replace(g.key, 'general_', 'aplscn_'), g.title,
       'Use for a show cause notice the appellate authority issues in an appeal, before an order less favourable to the appellant. ' || g.summary,
       g.stance, ARRAY['APL-SCN'], g.sort, g.body, true, 'Counsel ready 11 Dec 2026'
  FROM public.reply_templates g
 WHERE g.key IN ('general_reply', 'general_time')
ON CONFLICT (key) DO NOTHING;

-- Notices already on file: re-derived by the rule (the classify trigger's own
-- derivation; a no-op once they carry APL-SCN).
UPDATE public.gst_notices n
   SET form_code = public.notice_form_code(n.notice_type, n.description)
 WHERE n.form_code IS DISTINCT FROM public.notice_form_code(n.notice_type, n.description)
   AND public.notice_form_code(n.notice_type, n.description) = 'APL-SCN';

-- ── 8. Linking: a notice's or an order's own number links however widely quoted ──
-- notice_case_links_refresh as in 20261210100000 (PR #362's ranking kept), the
-- cap of three cases kept for every other number. The nightly run re-links.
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
  RETURN v_n;
END;
$function$;

-- ── 9. Due dates: never one earlier than the paper ──────────────────────────
-- notices_sweep as in 20261010100000.
CREATE OR REPLACE FUNCTION public.notices_sweep(p_client_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_due int := 0;
  v_closed int := 0;
  v_by_form int := 0;
  v_prev_actor text := coalesce(current_setting('app.actor_name', true), '');
  r record;
BEGIN
  PERFORM set_config('app.actor_name', 'Closing sweep', true);

  WITH items AS (
    SELECT fi.client_id, fi.case_id, fi.reference_number,
           upper(btrim(coalesce(fi.folder_section, ''))) AS sec,
           public.notices_item_due_date(fi.raw_json) AS due,
           public.notices_parse_portal_date(CASE WHEN jsonb_typeof(fi.raw_json) = 'object' THEN fi.raw_json ->> 'refdt' END) AS issued
      FROM public.gst_case_folder_items fi
     WHERE fi.deleted_at IS NULL
       AND (p_client_id IS NULL OR fi.client_id = p_client_id)
  ),
  replied AS (
    SELECT fi.client_id, fi.case_id,
           COALESCE(fi.raw_json -> 'reply' ->> 'ntcno', CASE WHEN jsonb_typeof(fi.raw_json) = 'object' THEN fi.raw_json ->> 'ntcno' END) AS against
      FROM public.gst_case_folder_items fi
     WHERE fi.deleted_at IS NULL
       AND upper(btrim(coalesce(fi.folder_section, ''))) IN ('REPLY', 'REPLIES')
       AND (p_client_id IS NULL OR fi.client_id = p_client_id)
  ),
  due_items AS (
    SELECT i.*
      FROM items i
     WHERE i.due IS NOT NULL
       AND i.sec IN ('INTIM', 'INTIMATIONS', 'NOTCE', 'NOTICE', 'NOTICES', 'NOTAC', 'NOTICE/ACKNOWLEDGEMENT')
       AND NOT EXISTS (SELECT 1 FROM replied rp
                        WHERE rp.client_id = i.client_id AND rp.case_id = i.case_id
                          AND rp.against IS NOT NULL AND rp.against = i.reference_number)
  ),
  pick AS (
    -- 20261211120000: never a reply date earlier than the paper's own date. A
    -- later paper of the case (a DROPPED, an ACCEPTED, a PMT-03, a DRC-07) took
    -- the SCN's reply date from the case folder; it has no reply date of its own.
    SELECT n.id,
           COALESCE(
             (SELECT d.due FROM due_items d
               WHERE d.client_id = n.client_id AND d.case_id = n.case_id AND d.reference_number = n.reference_number
                 AND (n.issue_date IS NULL OR d.due >= n.issue_date)
               ORDER BY d.due DESC LIMIT 1),
             (SELECT d.due FROM due_items d
               WHERE d.client_id = n.client_id AND d.case_id = n.case_id
                 AND (n.issue_date IS NULL OR d.due >= n.issue_date)
               ORDER BY d.issued DESC NULLS LAST, d.due DESC LIMIT 1)
           ) AS due
      FROM public.gst_notices n
     WHERE n.deleted_at IS NULL AND n.case_id IS NOT NULL
       AND (n.due_date IS NULL OR n.due_date_source = 'case_folder')
       AND (p_client_id IS NULL OR n.client_id = p_client_id)
  )
  UPDATE public.gst_notices n
     SET due_date = p.due, due_date_source = 'case_folder'
    FROM pick p
   WHERE n.id = p.id AND p.due IS NOT NULL AND n.due_date IS DISTINCT FROM p.due;
  GET DIAGNOSTICS v_due = ROW_COUNT;

  -- 20261211120000: a case folder reply date earlier than the paper itself is
  -- taken off (the portal's and a person's dates are left as they are).
  UPDATE public.gst_notices n
     SET due_date = NULL, due_date_source = NULL
   WHERE n.deleted_at IS NULL AND n.due_date_source = 'case_folder'
     AND n.issue_date IS NOT NULL AND n.due_date < n.issue_date
     AND (p_client_id IS NULL OR n.client_id = p_client_id);

  FOR r IN
    WITH cand AS (
      SELECT n.id, n.client_id, n.case_id, n.reference_number, coalesce(n.notice_type, '') AS ntype
        FROM public.gst_notices n
       WHERE n.deleted_at IS NULL AND n.staff_status IS NULL AND n.case_id IS NOT NULL
         AND (p_client_id IS NULL OR n.client_id = p_client_id)
    ),
    secs AS (
      SELECT fi.client_id, fi.case_id,
             bool_or(upper(btrim(coalesce(fi.folder_section, ''))) IN ('CLSR', 'CLOSR', 'CLOSURE')) AS has_closure,
             bool_or(upper(btrim(coalesce(fi.folder_section, ''))) IN ('ORDRS', 'ORDER', 'ORDERS')) AS has_order,
             bool_or(upper(btrim(coalesce(fi.folder_section, ''))) IN ('ORDRS', 'ORDER', 'ORDERS')
                     AND jsonb_typeof(fi.raw_json -> 'sdtls' -> 'payadviceordervo') = 'object') AS has_payment_order,
             bool_or(coalesce(fi.raw_json -> 'sdtls' -> 'sancordervo' ->> 'ordertype', '') ~* 'reject') AS has_rejection
        FROM public.gst_case_folder_items fi
       WHERE fi.deleted_at IS NULL
         AND (p_client_id IS NULL OR fi.client_id = p_client_id)
       GROUP BY fi.client_id, fi.case_id
    )
    SELECT c.id, c.client_id,
           CASE
             WHEN s.has_closure THEN 'auto:closure'
             WHEN c.ntype ~* 'refund' AND s.has_payment_order AND NOT coalesce(s.has_rejection, false) THEN 'auto:refund_paid'
             WHEN c.ntype ~* '(letter of undertaking|\mlut\M)' AND s.has_order THEN 'auto:lut_approval'
             WHEN c.ntype ~* 'voluntary payment' AND EXISTS (
                    SELECT 1 FROM public.gst_drc03_filings d
                     WHERE d.client_id = c.client_id AND d.deleted_at IS NULL
                       AND (d.arn = c.case_id OR d.arn = c.reference_number)
                       AND coalesce(d.status, '') ~* 'acknowledg') THEN 'auto:drc03_acknowledged'
           END AS reason
      FROM cand c
      LEFT JOIN secs s ON s.client_id = c.client_id AND s.case_id = c.case_id
  LOOP
    CONTINUE WHEN r.reason IS NULL;
    UPDATE public.gst_notices
       SET staff_status = 'Closed', close_reason = r.reason
     WHERE id = r.id AND staff_status IS NULL;
    IF FOUND THEN v_closed := v_closed + 1; END IF;
  END LOOP;

  -- Part 3: acknowledgements and favourable orders, by form rule.
  UPDATE public.gst_notices n
     SET staff_status = 'Closed', close_reason = 'auto:' || fr.auto_close_reason
    FROM public.notice_form_rules fr
   WHERE fr.form_code = n.form_code AND fr.is_active AND fr.auto_close_reason IS NOT NULL
     AND n.deleted_at IS NULL AND n.staff_status IS NULL
     AND (p_client_id IS NULL OR n.client_id = p_client_id);
  GET DIAGNOSTICS v_by_form = ROW_COUNT;
  v_closed := v_closed + v_by_form;

  -- Part 4 (20261010100000): notices the portal has moved past.
  v_closed := v_closed + public.notices_sweep_superseded(p_client_id);

  PERFORM set_config('app.actor_name', v_prev_actor, true);
  RETURN jsonb_build_object('closed', v_closed, 'due_dates_set', v_due, 'client_id', p_client_id, 'ran_at', now());
END;
$$;

-- Case folder reply dates earlier than the paper, taken off now (the sweep's own rule).
UPDATE public.gst_notices n
   SET due_date = NULL, due_date_source = NULL
 WHERE n.deleted_at IS NULL AND n.due_date_source = 'case_folder'
   AND n.issue_date IS NOT NULL AND n.due_date < n.issue_date;

-- ── 10. Sync status: a job's close does not undo a later good sync ──────────
-- portal_job_finish as in 20261007120000. (A later step clearing a failed
-- login is read by notices_command_centre since 20261210160000, PR #366.)
CREATE OR REPLACE FUNCTION public.portal_job_finish(p_job_id uuid, p_agent text, p_outcome text,
                                                    p_reason_class text DEFAULT NULL, p_error text DEFAULT NULL,
                                                    p_result jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job      public.portal_jobs;
  v_max      int;
  v_attempts int;
  v_status   text;
  v_next     timestamptz;
BEGIN
  IF p_outcome NOT IN ('succeeded', 'failed', 'retry', 'cancelled') THEN
    RAISE EXCEPTION 'portal_job_finish: unknown outcome %', p_outcome USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_job FROM public.portal_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'gone'); END IF;
  IF v_job.status IN ('succeeded', 'failed', 'cancelled') THEN RETURN jsonb_build_object('status', v_job.status); END IF;
  IF p_agent IS NOT NULL AND v_job.claimed_by IS DISTINCT FROM p_agent THEN
    RETURN jsonb_build_object('status', 'not_yours');
  END IF;

  SELECT coalesce(max_attempts, 3) INTO v_max FROM public.autopilot_settings WHERE id;
  v_attempts := v_job.attempts + CASE WHEN p_outcome = 'cancelled' THEN 0 ELSE 1 END;
  v_status := CASE p_outcome WHEN 'succeeded' THEN 'succeeded'
                             WHEN 'cancelled' THEN 'cancelled'
                             WHEN 'retry' THEN CASE WHEN v_attempts < coalesce(v_max, 3) THEN 'queued' ELSE 'failed' END
                             ELSE 'failed' END;
  IF v_status = 'queued' THEN
    v_next := now() + make_interval(mins => (5 * power(2, greatest(v_attempts - 1, 0)))::int);
  END IF;

  UPDATE public.portal_jobs
     SET status = v_status,
         attempts = v_attempts,
         reason_class = CASE WHEN v_status = 'succeeded' THEN NULL ELSE coalesce(p_reason_class, reason_class) END,
         error = CASE WHEN v_status = 'succeeded' THEN NULL ELSE left(coalesce(p_error, error), 2000) END,
         result = coalesce(p_result, result),
         claimed_by = CASE WHEN v_status = 'queued' THEN NULL ELSE claimed_by END,
         not_before = v_next,
         finished_at = CASE WHEN v_status = 'queued' THEN NULL ELSE now() END,
         human_prompt = NULL, prompt_id = NULL,
         updated_at = now()
   WHERE id = p_job_id;

  IF v_status IN ('failed', 'cancelled') AND v_job.job_type = 'PULL_NOTICES_BUNDLE' AND v_job.run_id IS NOT NULL
     AND coalesce(p_reason_class, '') IN ('captcha_timeout', 'skipped_at_wall', 'agent_error', 'agent_offline', 'not_reached')
     -- 20261211120000: a client synced after this job started (a person's pull, the
     -- other runner) is not marked failed by the job's close: the evening close
     -- ("agent_offline", "not_reached") wrote over a good sync of the same day.
     -- For the login step any step saved since counts (it logged in).
     AND NOT EXISTS (SELECT 1 FROM public.sync_run_items i
                      WHERE i.client_id = v_job.client_id AND i.status IN ('ok', 'held')
                        AND i.created_at >= coalesce(v_job.started_at, v_job.created_at)
                        AND (i.step = CASE WHEN p_reason_class IN ('captcha_timeout', 'skipped_at_wall') THEN i.step ELSE 'notices' END)) THEN
    PERFORM public.sync_log_step(
      p_run_id => v_job.run_id, p_client_id => v_job.client_id,
      p_step => CASE WHEN p_reason_class IN ('captcha_timeout', 'skipped_at_wall') THEN 'login' ELSE 'notices' END,
      p_status => 'failed', p_reason_class => p_reason_class, p_message => p_error);
  END IF;

  IF v_status IN ('succeeded', 'failed', 'cancelled') AND v_job.run_id IS NOT NULL THEN
    UPDATE public.sync_runs r
       SET clients_done = (SELECT count(*) FROM public.portal_jobs j
                            WHERE j.run_id = r.id AND j.status IN ('succeeded', 'failed', 'cancelled'))
     WHERE r.id = v_job.run_id;
    IF NOT EXISTS (SELECT 1 FROM public.portal_jobs j
                    WHERE j.run_id = v_job.run_id
                      AND j.status IN ('queued', 'claimed', 'running', 'needs_human', 'waiting_captcha')) THEN
      UPDATE public.sync_runs SET status = 'done', finished_at = now()
       WHERE id = v_job.run_id AND status = 'running';
    END IF;
  END IF;

  RETURN jsonb_build_object('status', v_status, 'attempts', v_attempts, 'not_before', v_next);
END;
$$;
GRANT EXECUTE ON FUNCTION public.portal_job_finish(uuid, text, text, text, text, jsonb) TO anon, authenticated, service_role;

-- ── 11. A case's demand: its latest order's ─────────────────────────────────
-- notice_cases and notice_cases_flat as in 20261025200000 (same columns, in
-- step; security_invoker kept, as 20261125140000 set it).
CREATE OR REPLACE VIEW public.notice_cases WITH (security_invoker = true) AS
WITH n AS (
  SELECT f.*, public.notice_case_key(f.client_id, f.case_id, f.category, f.id) AS case_key,
         CASE WHEN f.system_generated THEN 'other' ELSE public.notice_track(f.category) END AS track
    FROM public.notice_facts f
), nw AS (
  -- One pass over the case's notices: the lead (rn = 1) and the case's figures as
  -- window aggregates, so a read of one client or case reads only its notices.
  SELECT n.*,
         row_number() OVER (PARTITION BY n.client_id, n.case_key
                            ORDER BY n.is_open DESC, (CASE WHEN n.is_open THEN n.effective_due END) ASC NULLS LAST,
                                     n.issue_date DESC NULLS LAST, n.first_seen_at DESC, n.id) AS rn,
         count(*) OVER w AS a_notices,
         count(*) FILTER (WHERE n.is_open) OVER w AS a_open_notices,
         bool_and(n.is_replied) FILTER (WHERE n.is_open) OVER w AS a_all_replied,
         bool_or(n.is_open) OVER w AS a_is_open,
         bool_or(n.is_open AND n.is_overdue) OVER w AS a_is_overdue,
         bool_or(n.is_open AND n.is_due_in_7) OVER w AS a_is_due_in_7,
         bool_or(n.is_open AND n.is_unassigned) OVER w AS a_is_unassigned,
         min(n.effective_due) FILTER (WHERE n.is_open) OVER w AS a_next_due,
         min(n.hearing_date) FILTER (WHERE n.hearing_date >= n.today_ist) OVER w AS a_next_hearing,
         min(n.issue_date) OVER w AS a_first_issue_date,
         max(n.issue_date) OVER w AS a_last_issue_date,
         sum(n.exposure_amount) FILTER (WHERE n.is_open) OVER w AS a_exposure,
         -- 20261211120000: the demand of the case is its latest order's where an order
         -- carries one (an APL-04 that modified it, a DRC-08 that rectified it), else
         -- the largest a notice names, as before.
         CASE WHEN bool_or(n.form_code = ANY (public.notice_order_forms()) AND n.amount_of_demand IS NOT NULL) OVER w
              THEN first_value(n.amount_of_demand) OVER wo
              ELSE max(n.amount_of_demand) OVER w END AS a_amount_of_demand,
         array_agg(public.notice_fy_key(n.financial_year)) OVER w AS a_fys,
         array_agg(n.form_code) OVER w AS a_forms,
         bool_or(n.on_dashboard) OVER w AS a_on_dashboard,
         bool_or(n.track = 'litigation') OVER w AS t_lit, bool_or(n.track = 'refund') OVER w AS t_ref,
         bool_or(n.track = 'registration') OVER w AS t_reg
    FROM n
  WINDOW w AS (PARTITION BY n.client_id, n.case_key),
         wo AS (PARTITION BY n.client_id, n.case_key
                ORDER BY coalesce(n.form_code = ANY (public.notice_order_forms()) AND n.amount_of_demand IS NOT NULL, false) DESC,
                         n.issue_date DESC NULLS LAST, n.first_seen_at DESC, n.id
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
), lead AS (
  SELECT nw.*,
         (SELECT string_agg(DISTINCT x, ', ') FROM unnest(nw.a_fys) x) AS a_financial_years,
         (SELECT array_agg(DISTINCT x) FROM unnest(nw.a_forms) x WHERE x IS NOT NULL) AS a_forms_d,
         CASE WHEN nw.t_lit THEN 'litigation' WHEN nw.t_ref THEN 'refund' WHEN nw.t_reg THEN 'registration' ELSE 'other' END AS a_track
    FROM nw
   WHERE nw.rn = 1
), cc AS (
  -- 20261025200000: the correspondence read once, its figures and its latest paper together;
  -- papers of the same date and arrival break their tie the same way every time.
  SELECT DISTINCT ON (c.client_id, c.case_key) c.client_id, c.case_key, c.kind, c.label, c.from_party, c.item_date,
         count(*) FILTER (WHERE c.kind = 'document') OVER w AS documents,
         count(*) FILTER (WHERE c.is_new) OVER w AS new_items,
         max(c.first_seen_at) FILTER (WHERE c.is_new) OVER w AS new_at,
         max(c.first_seen_at) OVER w AS last_arrived_at,
         max(c.seen_at) OVER w AS seen_at
    FROM public.notice_case_correspondence c
  WINDOW w AS (PARTITION BY c.client_id, c.case_key)
   ORDER BY c.client_id, c.case_key, c.item_date DESC NULLS LAST, c.first_seen_at DESC, c.kind, c.item_id
)
SELECT
  l.client_id, l.client_name, l.client_gstin, l.case_key,
  CASE WHEN l.case_key LIKE 'N:%' OR l.case_key = 'REG' THEN NULL ELSE l.case_key END AS case_id,
  l.a_track AS track,
  CASE WHEN l.case_key = 'REG' THEN 'Registration' ELSE coalesce(l.form_label, l.notice_type, 'Notice') END AS title,
  l.id AS lead_notice_id, l.id, l.form_code, l.form_label, l.category, l.reference_number,
  l.stage, l.stage_label, l.stage_ord, l.assign_to, l.assign_to_user_id, l.effective_priority,
  coalesce(public.notice_fy_key(l.financial_year), split_part(l.a_financial_years, ', ', 1)) AS financial_year,
  l.a_financial_years AS financial_years, l.a_forms_d AS forms, l.a_notices::int AS notices, l.a_open_notices::int AS open_notices, l.a_is_open AS is_open,
  (coalesce(l.a_is_overdue, false) AND w.waiting_on = 'us') AS is_overdue, (coalesce(l.a_is_due_in_7, false) AND w.waiting_on = 'us') AS is_due_in_7,
  coalesce(l.a_is_unassigned, false) AS is_unassigned,
  l.a_next_due AS next_due, l.a_next_hearing AS next_hearing, l.a_first_issue_date AS first_issue_date, l.a_last_issue_date AS last_issue_date,
  coalesce(l.a_exposure, 0) AS exposure, l.a_amount_of_demand AS amount_of_demand, l.a_on_dashboard AS on_dashboard,
  coalesce(co.documents, 0)::int AS documents, coalesce(co.new_items, 0)::int AS new_items, co.new_at, co.last_arrived_at, co.seen_at,
  co.label AS latest_label, co.kind AS latest_kind, co.from_party AS latest_from, co.item_date AS latest_date,
  greatest(l.a_last_issue_date, co.item_date) AS last_activity_date,
  l.today_ist,
  w.waiting_on
FROM lead l
LEFT JOIN cc co ON co.client_id = l.client_id AND co.case_key = l.case_key
CROSS JOIN LATERAL (SELECT CASE
    WHEN NOT l.a_is_open THEN 'closed'
    WHEN l.stage IN ('filed', 'hearing', 'appeal') OR coalesce(l.a_all_replied, false) OR co.from_party = 'taxpayer' THEN 'department'
    ELSE 'us' END AS waiting_on) w;

CREATE OR REPLACE VIEW public.notice_cases_flat WITH (security_invoker = true) AS
WITH n AS (
  SELECT f.*, public.notice_case_key(f.case_id, f.category, f.id) AS case_key,
         CASE WHEN f.system_generated THEN 'other' ELSE public.notice_track(f.category) END AS track
    FROM public.notice_facts f
), nw AS (
  -- One pass over the case's notices: the lead (rn = 1) and the case's figures as
  -- window aggregates, so a read of one client or case reads only its notices.
  SELECT n.*,
         row_number() OVER (PARTITION BY n.client_id, n.case_key
                            ORDER BY n.is_open DESC, (CASE WHEN n.is_open THEN n.effective_due END) ASC NULLS LAST,
                                     n.issue_date DESC NULLS LAST, n.first_seen_at DESC, n.id) AS rn,
         count(*) OVER w AS a_notices,
         count(*) FILTER (WHERE n.is_open) OVER w AS a_open_notices,
         bool_and(n.is_replied) FILTER (WHERE n.is_open) OVER w AS a_all_replied,
         bool_or(n.is_open) OVER w AS a_is_open,
         bool_or(n.is_open AND n.is_overdue) OVER w AS a_is_overdue,
         bool_or(n.is_open AND n.is_due_in_7) OVER w AS a_is_due_in_7,
         bool_or(n.is_open AND n.is_unassigned) OVER w AS a_is_unassigned,
         min(n.effective_due) FILTER (WHERE n.is_open) OVER w AS a_next_due,
         min(n.hearing_date) FILTER (WHERE n.hearing_date >= n.today_ist) OVER w AS a_next_hearing,
         min(n.issue_date) OVER w AS a_first_issue_date,
         max(n.issue_date) OVER w AS a_last_issue_date,
         sum(n.exposure_amount) FILTER (WHERE n.is_open) OVER w AS a_exposure,
         -- 20261211120000: the demand of the case is its latest order's where an order
         -- carries one (an APL-04 that modified it, a DRC-08 that rectified it), else
         -- the largest a notice names, as before.
         CASE WHEN bool_or(n.form_code = ANY (public.notice_order_forms()) AND n.amount_of_demand IS NOT NULL) OVER w
              THEN first_value(n.amount_of_demand) OVER wo
              ELSE max(n.amount_of_demand) OVER w END AS a_amount_of_demand,
         array_agg(public.notice_fy_key(n.financial_year)) OVER w AS a_fys,
         array_agg(n.form_code) OVER w AS a_forms,
         bool_or(n.on_dashboard) OVER w AS a_on_dashboard,
         bool_or(n.track = 'litigation') OVER w AS t_lit, bool_or(n.track = 'refund') OVER w AS t_ref,
         bool_or(n.track = 'registration') OVER w AS t_reg
    FROM n
  WINDOW w AS (PARTITION BY n.client_id, n.case_key),
         wo AS (PARTITION BY n.client_id, n.case_key
                ORDER BY coalesce(n.form_code = ANY (public.notice_order_forms()) AND n.amount_of_demand IS NOT NULL, false) DESC,
                         n.issue_date DESC NULLS LAST, n.first_seen_at DESC, n.id
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
), lead AS (
  SELECT nw.*,
         (SELECT string_agg(DISTINCT x, ', ') FROM unnest(nw.a_fys) x) AS a_financial_years,
         (SELECT array_agg(DISTINCT x) FROM unnest(nw.a_forms) x WHERE x IS NOT NULL) AS a_forms_d,
         CASE WHEN nw.t_lit THEN 'litigation' WHEN nw.t_ref THEN 'refund' WHEN nw.t_reg THEN 'registration' ELSE 'other' END AS a_track
    FROM nw
   WHERE nw.rn = 1
), cc AS (
  -- 20261025200000: the correspondence read once, its figures and its latest paper together;
  -- papers of the same date and arrival break their tie the same way every time.
  SELECT DISTINCT ON (c.client_id, c.own_key) c.client_id, c.own_key AS case_key, c.kind, c.label, c.from_party, c.item_date,
         count(*) FILTER (WHERE c.kind = 'document') OVER w AS documents,
         count(*) FILTER (WHERE c.is_new) OVER w AS new_items,
         max(c.first_seen_at) FILTER (WHERE c.is_new) OVER w AS new_at,
         max(c.first_seen_at) OVER w AS last_arrived_at,
         max(c.seen_at) OVER w AS seen_at
    FROM public.notice_case_correspondence c
  WINDOW w AS (PARTITION BY c.client_id, c.own_key)
   ORDER BY c.client_id, c.own_key, c.item_date DESC NULLS LAST, c.first_seen_at DESC, c.kind, c.item_id
)
SELECT
  l.client_id, l.client_name, l.client_gstin, l.case_key,
  CASE WHEN l.case_key LIKE 'N:%' OR l.case_key = 'REG' THEN NULL ELSE l.case_key END AS case_id,
  l.a_track AS track,
  CASE WHEN l.case_key = 'REG' THEN 'Registration' ELSE coalesce(l.form_label, l.notice_type, 'Notice') END AS title,
  l.id AS lead_notice_id, l.id, l.form_code, l.form_label, l.category, l.reference_number,
  l.stage, l.stage_label, l.stage_ord, l.assign_to, l.assign_to_user_id, l.effective_priority,
  coalesce(public.notice_fy_key(l.financial_year), split_part(l.a_financial_years, ', ', 1)) AS financial_year,
  l.a_financial_years AS financial_years, l.a_forms_d AS forms, l.a_notices::int AS notices, l.a_open_notices::int AS open_notices, l.a_is_open AS is_open,
  (coalesce(l.a_is_overdue, false) AND w.waiting_on = 'us') AS is_overdue, (coalesce(l.a_is_due_in_7, false) AND w.waiting_on = 'us') AS is_due_in_7,
  coalesce(l.a_is_unassigned, false) AS is_unassigned,
  l.a_next_due AS next_due, l.a_next_hearing AS next_hearing, l.a_first_issue_date AS first_issue_date, l.a_last_issue_date AS last_issue_date,
  coalesce(l.a_exposure, 0) AS exposure, l.a_amount_of_demand AS amount_of_demand, l.a_on_dashboard AS on_dashboard,
  coalesce(co.documents, 0)::int AS documents, coalesce(co.new_items, 0)::int AS new_items, co.new_at, co.last_arrived_at, co.seen_at,
  co.label AS latest_label, co.kind AS latest_kind, co.from_party AS latest_from, co.item_date AS latest_date,
  greatest(l.a_last_issue_date, co.item_date) AS last_activity_date,
  l.today_ist,
  w.waiting_on,
  -- The chain this case belongs to (its root is itself when it is not linked).
  public.notice_case_root(l.client_id, l.case_key) AS root_key,
  lk.parent_key, lk.kind AS link_kind, lk.source AS link_source
FROM lead l
LEFT JOIN cc co ON co.client_id = l.client_id AND co.case_key = l.case_key
LEFT JOIN public.notice_case_links lk ON lk.client_id = l.client_id AND lk.child_key = l.case_key
CROSS JOIN LATERAL (SELECT CASE
    WHEN NOT l.a_is_open THEN 'closed'
    WHEN l.stage IN ('filed', 'hearing', 'appeal') OR coalesce(l.a_all_replied, false) OR co.from_party = 'taxpayer' THEN 'department'
    ELSE 'us' END AS waiting_on) w;

-- ── Left for the firm to decide (Kunal) ───────────────────────────────────
-- Documents the reader failed as whole scans (reason_class needs_vision) wait
-- for a reader of page images (§38). Once notice-ai reads images, they can be
-- queued again with the block below, as 20261028140000 did for partly scanned
-- ones. It is not run here: it spends AI tokens on every such document, so it
-- is the firm's call when.
--
-- UPDATE public.ai_documents
--    SET status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL,
--        finished_at = NULL, agent_id = NULL, claimed_at = NULL
--  WHERE status = 'failed' AND reason_class = 'needs_vision' AND source <> 'workspace';

NOTIFY pgrst, 'reload schema';

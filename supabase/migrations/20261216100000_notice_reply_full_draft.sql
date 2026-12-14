-- Notices: the full reply in one click and its review before filing (16 December
-- 2026). §16 and §17 of docs/REPLY_FACTORY_POSITIONS.md; Edge Function notice-ai
-- 1.10.0 (assist mode draft_full, supabase/functions/notice-ai/draft/).
-- Runs after 20261211140000, whose notice_reply_context and ai_assist_begin it
-- redefines (any later change to either there must be carried here).
-- Idempotent: the column is added only when missing, the constraint dropped and
-- made again, every function replaced in place; the reply options are prepared
-- again at the end. Safe to run twice. Names no address and no row by its id.
--
--   1. ai_assist_runs: mode 'draft_full'; the review of the draft (review jsonb).
--   2. reply_clean_text: the no dash rule without mangling citations or form
--      codes; reply_render and the assistant's answers use it.
--   3. Helpers: the client's legal name and place of business (city), the tax
--      part of an issue's amount, Circulars 183 and 193 only for FY 2017/18 to
--      2019/20.
--   4. notice_reply_context (the reply options): the legal name, the city as the
--      place, no hearing date that has passed, the issue heading's amount said
--      for what it is, the documents relied on from the annexures or the
--      documents received, the circulars only for their years.
--   5. ai_assist_begin: draft_full; the context a full reply needs, no longer
--      cut to a few hundred characters (reading, documents, annexures, the
--      draft), with the DIN, the demand by head, the limitation, the key dates,
--      the case's other papers, the earlier replies and the reply facts.
--   6. ai_assist_finish: draft_full kept (sections, text, review); every reply
--      text cleaned by reply_clean_text.
--   7. ai_assist_feedback: a draft_full's issue parts teach like draft's.
--   8. The reply options of open notices prepared again.
--
-- Client scope: ai_assist_begin reads one notice and its own client's rows (the
-- case, its papers and replies); the learned examples across clients are the
-- firm's chosen ones, unchanged. No function here lists several clients' rows.

-- ── 1. Runs: mode draft_full and the review ────────────────────────────────
ALTER TABLE public.ai_assist_runs DROP CONSTRAINT IF EXISTS ai_assist_runs_mode_check;
ALTER TABLE public.ai_assist_runs ADD CONSTRAINT ai_assist_runs_mode_check
  CHECK (mode IN ('draft', 'draft_full', 'ask', 'improve'));
ALTER TABLE public.ai_assist_runs ADD COLUMN IF NOT EXISTS review jsonb;
COMMENT ON COLUMN public.ai_assist_runs.review IS
  'draft_full only (16 Dec 2026, §17): the review before filing: {checked_at, summary, items [{category, severity, section, text, source check|ai}], counts, citations_to_confirm, placeholders, untraced_figures, ai_error?}.';

-- ── 2. The no dash rule, citations and form codes kept whole ───────────────
-- reply_dehyphen, with two things around it: before, a numbered range in a
-- reference ("paras 5-8", "pages 3-4", "rows 2-7") reads "5 to 8" (not
-- "5/8", which reads as a fraction or a different number); after, a form code
-- written run together ("DRC01", "GSTR3B") is spaced as every other ("DRC 01",
-- "GSTR 3B"). Citations keep their meaning: "Circular No. 183/15/2022-GST"
-- becomes "Circular No. 183/15/2022 GST", "Notification No. 10/2017-Central Tax"
-- "Notification No. 10/2017 Central Tax", "2019-20" "2019/20", a neutral
-- citation's dashes spaces. No dash is left (reply_has_dash false).
CREATE OR REPLACE FUNCTION public.reply_clean_text(p text)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  d constant text := '[-‐-―−﹘﹣－]';
  v text := p;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  v := regexp_replace(v,
    '(\m(?:[Pp]aras?|[Pp]aragraphs?|[Pp]ages?|[Rr]ows?|[Ii]tems?|[Ee]ntry|[Ee]ntries|[Ss]erial|[Ss]l\.?|[Aa]nnexures?|[Tt]ables?|[Ss]heets?)\.?\s+[0-9]+[A-Za-z]?)[ \t]*'
      || d || '+[ \t]*([0-9]+[A-Za-z]?)\M', '\1 to \2', 'g');
  v := public.reply_dehyphen(v);
  v := regexp_replace(v, '\m(DRC|ASMT|ADT|REG|RFD|APL|MOV|GSTR|CMP|PMT|SPL|INS|ITC|TRAN)([0-9])', '\1 \2', 'g');
  RETURN v;
END;
$$;
COMMENT ON FUNCTION public.reply_clean_text(text) IS
  '16 Dec 2026: reply_dehyphen keeping citations and references whole (a numbered range reads "to", run together form codes spaced). Used by reply_render and ai_assist_finish.';
GRANT EXECUTE ON FUNCTION public.reply_clean_text(text) TO anon, authenticated, service_role;

-- As 20261008160000, with reply_clean_text in place of reply_dehyphen.
CREATE OR REPLACE FUNCTION public.reply_render(p_body text, p_ctx jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v   text := coalesce(p_body, '');
  k   text;
  val text;
BEGIN
  FOR k, val IN SELECT key, value FROM jsonb_each_text(coalesce(p_ctx, '{}'::jsonb)) LOOP
    v := replace(v, '{{' || k || '}}', coalesce(public.reply_clean_text(val), ''));
  END LOOP;
  v := regexp_replace(v, '\{\{\s*([a-z0-9_]+)\s*\}\}', '[\1]', 'g');
  v := regexp_replace(v, '[ \t]+([,.;:])', '\1', 'g');
  v := regexp_replace(v, '([^\n])[ \t]{2,}', '\1 ', 'g');
  v := regexp_replace(v, '[ \t]+\n', E'\n', 'g');
  v := regexp_replace(v, '\n{3,}', E'\n\n', 'g');
  -- A clause left empty (the hearing of a date that has passed) leaves no gap before the next sentence.
  v := regexp_replace(v, '\.[ \t]+\.', '.', 'g');
  v := btrim(v, E' \n\t');
  IF public.reply_has_dash(v) THEN v := public.reply_clean_text(v); END IF;
  RETURN v;
END;
$$;
GRANT EXECUTE ON FUNCTION public.reply_render(text, jsonb) TO anon, authenticated, service_role;

-- ── 3. Helpers ─────────────────────────────────────────────────────────────
-- The city of an address as the portal writes it ("12, Alpha House, Ring Road,
-- Surat, Surat, Gujarat, 395002" → Surat): the last part that is neither a PIN
-- code, a State nor the country.
CREATE OR REPLACE FUNCTION public.reply_address_city(p_address text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT x.part FROM (
    SELECT btrim(regexp_replace(t.part, '\s+(district|dist\.?)$', '', 'i')) AS part, t.n
      FROM unnest(string_to_array(coalesce(p_address, ''), ',')) WITH ORDINALITY t(part, n)
  ) x
   WHERE x.part <> '' AND x.part !~ '[0-9]' AND length(x.part) BETWEEN 3 AND 40
     AND NOT public.notice_is_jurisdiction_name(x.part) AND lower(x.part) <> 'india'
   ORDER BY x.n DESC LIMIT 1
$$;

-- The city in a portal answer (Search Taxpayer: pradr.addr), else NULL.
CREATE OR REPLACE FUNCTION public.reply_payload_city(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(btrim(coalesce(p #>> '{pradr,addr,city}', p #>> '{pradr,addr,dst}', p #>> '{pradr,addr,loc}',
                               p #>> '{pradr,city}', p #>> '{city}', '')), '')
$$;

-- The client as a reply names it: the legal name from the portal's profile or
-- the latest Search Taxpayer answer for its GSTIN, else the name on record; and
-- its place of business, the city, never the State.
CREATE OR REPLACE FUNCTION public.reply_client_identity(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  c   record;
  pr  record;
  lk  record;
  v_legal text;
  v_trade text;
  v_city  text;
BEGIN
  SELECT cl.id, cl.name, cl.gstin INTO c FROM public.clients cl WHERE cl.id = p_client_id;
  IF c.id IS NULL THEN RETURN NULL; END IF;
  SELECT NULL::text AS legal_name, NULL::text AS trade_name, NULL::text AS principal_place_address, NULL::jsonb AS profile_json INTO pr;
  SELECT NULL::text AS legal_name, NULL::text AS trade_name, NULL::text AS address, NULL::jsonb AS payload INTO lk;
  -- Read only where the table is there (a database built without the reports module has neither).
  IF to_regclass('public.gst_taxpayer_profile') IS NOT NULL THEN
    EXECUTE 'SELECT p.legal_name, p.trade_name, p.principal_place_address, p.profile_json
               FROM public.gst_taxpayer_profile p WHERE p.client_id = $1' INTO pr USING p_client_id;
  END IF;
  IF to_regclass('public.vendor_gstin_lookups') IS NOT NULL THEN
    EXECUTE 'SELECT l.legal_name, l.trade_name, l.address, l.payload FROM public.vendor_gstin_lookups l
              WHERE l.gstin = upper(btrim($1)) AND l.status = ''ok'' ORDER BY l.looked_up_at DESC LIMIT 1' INTO lk USING c.gstin;
  END IF;
  v_legal := coalesce(nullif(btrim(pr.legal_name), ''), nullif(btrim(lk.legal_name), ''), nullif(btrim(c.name), ''));
  v_trade := coalesce(nullif(btrim(pr.trade_name), ''), nullif(btrim(lk.trade_name), ''));
  v_city := coalesce(public.reply_payload_city(pr.profile_json), public.reply_address_city(pr.principal_place_address),
                     public.reply_payload_city(lk.payload), public.reply_address_city(lk.address));
  IF v_city IS NOT NULL AND public.notice_is_jurisdiction_name(v_city) THEN v_city := NULL; END IF;
  RETURN jsonb_build_object('legal_name', v_legal,
    'trade_name', CASE WHEN v_trade IS NOT NULL AND lower(v_trade) <> lower(coalesce(v_legal, '')) THEN v_trade END,
    'city', initcap(v_city), 'gstin', c.gstin);
END;
$$;
COMMENT ON FUNCTION public.reply_client_identity(uuid) IS
  '16 Dec 2026: the legal name, trade name and city of one client for a reply (gst_taxpayer_profile, else the latest vendor_gstin_lookups answer for its GSTIN, else clients.name).';
GRANT EXECUTE ON FUNCTION public.reply_client_identity(uuid) TO anon, authenticated, service_role;

-- The tax in a demand as read (lines [{head, component, amount}], or {igst: {tax, ...}, ...}).
CREATE OR REPLACE FUNCTION public.reply_demand_tax(p jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN jsonb_typeof(p) = 'array' THEN
      (SELECT nullif(sum(CASE WHEN jsonb_typeof(e -> 'amount') = 'number' THEN (e ->> 'amount')::numeric END), 0)
         FROM jsonb_array_elements(p) e WHERE lower(coalesce(e ->> 'component', '')) = 'tax')
    WHEN jsonb_typeof(p) = 'object' THEN
      (SELECT nullif(sum(CASE WHEN jsonb_typeof(h.value -> 'tax') = 'number' THEN (h.value ->> 'tax')::numeric END), 0)
         FROM jsonb_each(p) h WHERE jsonb_typeof(h.value) = 'object')
  END
$$;

-- An issue's amount as a heading says it: the tax where the amount also holds
-- interest and penalty, and the notice's total said to be the total (an issue
-- titled "ITC" never shows the whole demand as its ITC).
CREATE OR REPLACE FUNCTION public.reply_issue_amount_label(p_amount numeric, p_demand jsonb, p_total numeric, p_other_heads boolean)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN coalesce(p_amount, 0) <= 0 THEN NULL
    WHEN public.reply_demand_tax(p_demand) IS NOT NULL AND public.reply_demand_tax(p_demand) < p_amount
      THEN 'tax of ' || public.reply_inr(public.reply_demand_tax(p_demand)) || ', ' || public.reply_inr(p_amount)
           || ' in all with interest and penalty'
    WHEN p_other_heads AND p_total IS NOT NULL AND round(p_amount) = round(p_total)
      THEN 'the total demand of ' || public.reply_inr(p_amount) || ', including interest and penalty'
    ELSE public.reply_inr(p_amount)
  END
$$;

-- Circular No. 183/15/2022 GST and Circular No. 193/05/2023 GST concern FY
-- 2017/18 to 2019/20 only (the firm's position, §16): a paragraph keeps the
-- sentence that relies on them only for such a year, or when the year is not
-- known. The sentence is the one holding "Circular No. 183/" or "Circular No.
-- 193/", from the end of the sentence before to the next "enclosed.".
CREATE OR REPLACE FUNCTION public.reply_fit_old_circulars(p text, p_fy_start int)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  v text := p;
  i int;
  s int;
  e int;
  head text;
  guard int := 0;
BEGIN
  IF v IS NULL OR p_fy_start IS NULL OR p_fy_start BETWEEN 2017 AND 2019 THEN RETURN v; END IF;
  LOOP
    guard := guard + 1;
    EXIT WHEN guard > 10;
    i := 0;
    IF strpos(v, 'Circular No. 183/') > 0 THEN i := strpos(v, 'Circular No. 183/'); END IF;
    IF strpos(v, 'Circular No. 193/') > 0 AND (i = 0 OR strpos(v, 'Circular No. 193/') < i) THEN i := strpos(v, 'Circular No. 193/'); END IF;
    EXIT WHEN coalesce(i, 0) = 0;
    head := left(v, i - 1);
    -- The sentence starts after the last ". " (not "No. ") before the citation.
    s := 0;
    FOR k IN REVERSE length(head) - 1 .. 1 LOOP
      IF substr(head, k, 2) = '. ' AND substr(head, greatest(k - 2, 1), 3) !~* 'no\.$' THEN s := k + 1; EXIT; END IF;
    END LOOP;
    e := strpos(substr(v, i), 'enclosed.');
    IF e = 0 THEN
      e := strpos(substr(v, i), '. ');
      EXIT WHEN e = 0;
      e := i + e;
    ELSE
      e := i + e - 1 + length('enclosed.');
    END IF;
    v := rtrim(left(v, s)) || CASE WHEN s > 0 THEN ' ' ELSE '' END || ltrim(substr(v, e));
  END LOOP;
  RETURN btrim(regexp_replace(v, '[ \t]{2,}', ' ', 'g'));
END;
$$;

-- ── 4. The reply options' facts ────────────────────────────────────────────
-- notice_reply_context as in 20261211140000, with: client_name the legal name
-- (client_trade_name beside it); place the client's city, else the firm's
-- reply_place, else "[place]", never the State; hearing_clause empty for a
-- date that has passed; an issue's amount said for what it is
-- (reply_issue_amount_label); the issues' paragraphs without Circulars 183 and
-- 193 outside FY 2017/18 to 2019/20; annexure_list from the annexures, else
-- the documents received from the client, else a bracketed instruction.
CREATE OR REPLACE FUNCTION public.notice_reply_context(p_notice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  g        public.gst_notices;
  c        public.clients;
  v_rule   public.notice_form_rules;
  v_set    public.notice_settings;
  v_who    jsonb;
  v_due    date;
  v_total  numeric;
  v_sec    text;
  v_short  text;
  v_fy     text;
  v_fy_start int;
  v_period text;
  v_heads  text;
  v_parts  text[];
  v_other  boolean;
  v_list   text;
  v_contest text;
  v_accept text;
  v_annex  text;
  v_officer text;
  v_label  text;
  v_form   text;
  v_pay    text;
  v_amt    text;
  v_hearing boolean;
  r        record;
  i        int := 0;
BEGIN
  SELECT * INTO g FROM public.gst_notices WHERE id = p_notice_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clients WHERE id = g.client_id;
  SELECT * INTO v_rule FROM public.notice_form_rules WHERE form_code = g.form_code;
  SELECT * INTO v_set FROM public.notice_settings LIMIT 1;
  v_who := coalesce(public.reply_client_identity(g.client_id), '{}'::jsonb);

  v_due := coalesce(g.extended_due_date, g.due_date, public.notice_computed_due(g.issue_date, g.case_id, g.form_code));
  v_total := coalesce(nullif(g.demand_total, 0), nullif(g.amount_of_demand, 0),
                      (SELECT nullif(sum(i3.amount), 0) FROM public.notice_issues i3
                        WHERE i3.notice_id = p_notice_id AND i3.amount IS NOT NULL));

  v_sec := nullif(btrim(coalesce(g.section_of_law, '')), '');
  IF v_sec IS NOT NULL THEN
    v_short := 'section ' || public.reply_clean_text(v_sec);
    v_sec := v_short || ' of the Central Goods and Services Tax Act, 2017 read with the corresponding provision of '
             || public.reply_state_act(c.gstin);
  ELSIF g.form_code IN ('DRC-01B', 'DRC-01C') THEN
    v_short := CASE g.form_code WHEN 'DRC-01B' THEN 'rule 88C' ELSE 'rule 88D' END;
    v_sec := v_short || ' of the Central Goods and Services Tax Rules, 2017';
  ELSE
    v_short := CASE g.form_code
      WHEN 'ASMT-10' THEN 'section 61' WHEN 'ASMT-14' THEN 'section 63' WHEN 'GSTR-3A' THEN 'section 46'
      WHEN 'REG-17' THEN 'section 29' WHEN 'REG-SCN' THEN 'section 29' WHEN 'MOV-07' THEN 'section 129'
      WHEN 'MOV-09' THEN 'section 129' WHEN 'ADT-01' THEN 'section 65' WHEN 'ADT-02' THEN 'section 65'
      WHEN 'DRC-22' THEN 'section 83' WHEN 'DRC-13' THEN 'section 79' WHEN 'SUMMONS' THEN 'section 70'
      WHEN 'RFD-08' THEN 'section 54' WHEN 'RFD-03' THEN 'section 54' WHEN 'RFD-06' THEN 'section 54' END;
    v_sec := CASE WHEN v_short IS NOT NULL
                  THEN v_short || ' of the Central Goods and Services Tax Act, 2017 read with the corresponding provision of '
                       || public.reply_state_act(c.gstin)
                  ELSE 'the relevant provisions of the Central Goods and Services Tax Act, 2017 and '
                       || public.reply_state_act(c.gstin) END;
  END IF;

  v_fy := nullif(btrim(coalesce(g.financial_year, '')), '');
  IF v_fy IS NULL AND g.period_from IS NOT NULL AND g.period_to IS NOT NULL
     AND extract(year FROM (g.period_from - interval '3 months')) = extract(year FROM (g.period_to - interval '3 months')) THEN
    v_fy := extract(year FROM (g.period_from - interval '3 months'))::int || '/'
            || right((extract(year FROM (g.period_from - interval '3 months'))::int + 1)::text, 2);
  END IF;
  -- The year the circulars are judged by: the notice's own, else the period's last year
  -- (any period ending by 31 March 2020 counts as within FY 2017/18 to 2019/20).
  v_fy_start := public.notice_fy_start(v_fy);
  IF v_fy_start IS NULL AND g.period_to IS NOT NULL THEN
    v_fy_start := CASE WHEN g.period_to <= DATE '2020-03-31' THEN 2019 ELSE extract(year FROM (g.period_to - interval '3 months'))::int END;
  END IF;
  v_fy := public.reply_clean_text(v_fy);
  v_period := CASE
    WHEN g.period_from IS NOT NULL AND g.period_to IS NOT NULL
      THEN 'the period from ' || public.reply_date_long(g.period_from) || ' to ' || public.reply_date_long(g.period_to)
    WHEN v_fy IS NOT NULL THEN 'the financial year ' || v_fy
    ELSE 'the period covered by the notice' END;

  SELECT array_agg(x.part ORDER BY x.ord) INTO v_parts
    FROM (
      SELECT k.ord, k.label || ' of ' || public.reply_inr(sum((h.value ->> k.key)::numeric)) AS part
        FROM jsonb_each(CASE WHEN jsonb_typeof(g.demand) = 'object' THEN g.demand ELSE '{}'::jsonb END) h
        CROSS JOIN (VALUES (1, 'tax', 'tax'), (2, 'interest', 'interest'), (3, 'penalty', 'penalty'),
                           (4, 'fee', 'late fee'), (5, 'others', 'other amounts')) AS k(ord, key, label)
       WHERE jsonb_typeof(h.value) = 'object' AND coalesce((h.value ->> k.key)::numeric, 0) <> 0
       GROUP BY k.ord, k.label, k.key
      HAVING sum((h.value ->> k.key)::numeric) <> 0
    ) x;
  v_heads := CASE WHEN coalesce(cardinality(v_parts), 0) = 0 THEN NULL
                  WHEN cardinality(v_parts) = 1 THEN v_parts[1]
                  ELSE array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' and ' || v_parts[cardinality(v_parts)] END;
  -- The demand holds more than tax (interest, penalty, fee): a total is not an issue's tax.
  v_other := coalesce(cardinality(v_parts), 0) > 1 OR (cardinality(v_parts) = 1 AND v_parts[1] !~ '^tax ');

  v_list := ''; v_contest := ''; v_accept := '';
  FOR r IN
    SELECT i2.seq, i2.title, i2.amount, i2.demand, t.para_contest, t.para_accept
      FROM public.notice_issues i2
      LEFT JOIN public.reply_issue_types t ON t.code = i2.issue_code
     WHERE i2.notice_id = p_notice_id
     ORDER BY i2.seq, i2.created_at
  LOOP
    i := i + 1;
    v_amt := public.reply_issue_amount_label(r.amount, r.demand, v_total, v_other);
    v_list := v_list || CASE WHEN i > 1 THEN E';\n' ELSE '' END
              || '(' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || ') ' || public.reply_title(r.title)
              || CASE WHEN v_amt IS NOT NULL THEN ' amounting to ' || v_amt ELSE '' END;
    v_contest := v_contest || CASE WHEN i > 1 THEN E'\n\n' ELSE '' END
              || 'Issue (' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || '): ' || public.reply_title(r.title)
              || CASE WHEN v_amt IS NOT NULL THEN ' (' || v_amt || ')' ELSE '' END || E'\n'
              || public.reply_fit_old_circulars(coalesce(r.para_contest,
                   'The noticee respectfully submits that the proposal on this issue is not sustainable on facts and in law. '
                   || '[Set out the facts, the reconciliation and the legal submissions on this issue.]'), v_fy_start);
    v_accept := v_accept || CASE WHEN i > 1 THEN E'\n\n' ELSE '' END
              || 'Issue (' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || '): ' || public.reply_title(r.title)
              || CASE WHEN v_amt IS NOT NULL THEN ' (' || v_amt || ')' ELSE '' END || E'\n'
              || public.reply_fit_old_circulars(coalesce(r.para_accept,
                   'The noticee accepts the liability on this issue and has discharged the same together with applicable '
                   || 'interest under section 50, as set out in this reply.'), v_fy_start);
  END LOOP;
  IF i > 0 THEN v_list := v_list || '.'; END IF;
  IF i = 0 THEN
    v_list := '(a) The matters set out in the notice.';
    v_contest := 'The noticee respectfully submits that the matters raised in the notice are not sustainable on facts and '
              || 'in law. [Set out the facts, the reconciliation and the legal submissions on each matter raised in the notice.]';
    v_accept := 'The noticee has examined the matters set out in the notice and accepts the liability proposed therein. '
              || '[Describe the liability accepted and how it has been computed.]';
  END IF;

  SELECT string_agg('Annexure ' || n || ': ' || public.reply_clean_text(t), E'\n' ORDER BY n) INTO v_annex
    FROM (
      SELECT coalesce(a.annexure_no, 1000 + row_number() OVER (ORDER BY a.generated_at, a.recipe_key)) AS n,
             public.reply_title(coalesce(nullif(btrim(a.title), ''), initcap(replace(a.recipe_key, '_', ' '))))
             || CASE WHEN a.financial_year IS NOT NULL AND coalesce(a.title, '') !~ '20[0-9]{2}'
                     THEN ' for the financial year ' || a.financial_year ELSE '' END AS t
        FROM public.reply_annexures a
       WHERE a.notice_id = p_notice_id AND a.is_current AND a.status IN ('ready', 'partial')
    ) x;
  -- 16 Dec 2026: no annexure built: the documents the client sent for this notice.
  IF v_annex IS NULL THEN
    SELECT string_agg('(' || x.n || ') ' || public.reply_clean_text(x.item), E'\n' ORDER BY x.n) INTO v_annex
      FROM (SELECT row_number() OVER (ORDER BY dr.requested_at, dr.item) AS n, btrim(dr.item) AS item
              FROM public.notice_doc_requests dr
             WHERE dr.notice_id = p_notice_id AND dr.status = 'received' AND btrim(coalesce(dr.item, '')) <> '') x;
  END IF;

  SELECT string_agg('through FORM GST DRC 03 vide ARN ' || btrim(p.drc03_arn)
                    || ' dated ' || coalesce(public.reply_date_long(coalesce(p.paid_on, d.filed_date)), '[date of payment]')
                    || CASE WHEN coalesce(nullif(p.amount, 0), d.amt, 0) > 0
                            THEN ' for ' || public.reply_inr(coalesce(nullif(p.amount, 0), d.amt)) ELSE '' END,
                    ' and ' ORDER BY coalesce(p.paid_on, d.filed_date) NULLS LAST, p.drc03_arn)
    INTO v_pay
    FROM public.notice_payments p
    LEFT JOIN LATERAL (
      SELECT d2.filed_date, nullif(coalesce(d2.cash_amount, 0) + coalesce(d2.credit_amount, 0), 0) AS amt
        FROM public.gst_drc03_filings d2
       WHERE d2.client_id = g.client_id AND d2.arn = btrim(p.drc03_arn) AND d2.deleted_at IS NULL
       ORDER BY d2.filed_date DESC NULLS LAST LIMIT 1) d ON true
   WHERE p.notice_id = p_notice_id AND p.kind = 'drc03' AND nullif(btrim(p.drc03_arn), '') IS NOT NULL;

  v_officer := nullif(btrim(regexp_replace(coalesce(
                 CASE WHEN public.notice_is_jurisdiction_name(g.issued_by) THEN g.read_fields #>> '{officer,value}' ELSE g.issued_by END,
                 ''), '^\s*the\s+', '', 'i')), '');
  v_label := nullif(btrim(regexp_replace(coalesce(v_rule.label, ''), '\s*\([^)]*\)\s*$', '')), '');
  v_form := public.reply_form_name(g.form_code);
  -- 16 Dec 2026: a hearing whose date has passed is not printed as fixed.
  v_hearing := g.hearing_date IS NOT NULL AND g.hearing_date >= public.ist_today();

  RETURN jsonb_build_object(
    'today_long', public.reply_date_long(public.ist_today()),
    'client_name', coalesce(nullif(btrim(v_who ->> 'legal_name'), ''), nullif(btrim(c.name), ''), '[name of the taxpayer]'),
    'client_trade_name', coalesce(v_who ->> 'trade_name', ''),
    'gstin', coalesce(nullif(btrim(c.gstin), ''), '[GSTIN]'),
    'sgst_act', public.reply_state_act(c.gstin),
    'form_code_text', coalesce(replace(g.form_code, '-', ' '), ''),
    'form_name', coalesce(v_form, 'the notice'),
    'form_title', coalesce(lower(left(v_label, 1)) || substr(v_label, 2), 'notice'),
    'notice_ref', coalesce(nullif(btrim(g.reference_number), ''), nullif(btrim(g.case_id), ''), '[reference number]'),
    'notice_date_long', coalesce(public.reply_date_long(g.issue_date), '[date of the notice]'),
    'din_clause', CASE WHEN nullif(btrim(g.din), '') IS NOT NULL
                       THEN ', bearing Document Identification Number ' || btrim(g.din) || ',' ELSE '' END,
    'officer', coalesce(v_officer, CASE WHEN g.form_code IN ('APL-HEARING', 'APL-02', 'APL-04') THEN 'Appellate Authority'
                                        ELSE 'Proper Officer' END),
    'section_text', v_sec,
    'section_short', coalesce(v_short, 'the relevant section'),
    'period_text', v_period,
    'fy_text', CASE WHEN v_fy IS NOT NULL THEN 'the financial year ' || v_fy ELSE 'the relevant financial year' END,
    'demand_total_text', coalesce(public.reply_amount_text(v_total), 'the amount proposed in the notice'),
    'demand_total_figure', coalesce(public.reply_inr(v_total), '[amount]'),
    'demand_heads_text', coalesce(v_heads, 'the amounts set out therein'),
    'reply_due_long', coalesce(public.reply_date_long(v_due), 'the date specified in the notice'),
    'hearing_clause', CASE WHEN v_hearing
                           THEN 'The personal hearing in the matter is fixed on ' || public.reply_date_long(g.hearing_date) || '.'
                           ELSE '' END,
    'hearing_date_long', CASE WHEN v_hearing THEN public.reply_date_long(g.hearing_date) ELSE '[date of hearing]' END,
    'issues_list', v_list,
    'issues_contest_paras', v_contest,
    'issues_accept_paras', v_accept,
    'annexure_list', coalesce(v_annex, '[List the documents enclosed, as Annexure 1, Annexure 2 and so on]'),
    'payment_clause', coalesce(v_pay, 'through FORM GST DRC 03 vide ARN [ARN of FORM GST DRC 03] dated [date of payment]'),
    -- 16 Dec 2026: the client's city (its principal place of business); the firm's
    -- setting only where the city is not known; never the State.
    'place', coalesce(nullif(btrim(v_who ->> 'city'), ''),
                      CASE WHEN NOT public.notice_is_jurisdiction_name(v_set.reply_place) THEN nullif(btrim(v_set.reply_place), '') END,
                      '[place]'),
    'signatory', coalesce(nullif(btrim(v_set.reply_signatory), ''), 'Authorised Signatory'));
END;
$function$;
GRANT EXECUTE ON FUNCTION public.notice_reply_context(uuid) TO anon, authenticated, service_role;

-- ── 5. The assistant's context ─────────────────────────────────────────────
-- ai_assist_begin as in 20261211140000, with: mode draft_full (examples per
-- issue as draft); larger parts (the reading's summary whole, an issue's
-- paragraph 8,000 characters, 25 documents of 40 paragraphs of 3,000
-- characters, an annexure's 60 lines and 20 notes, the draft 30,000); and,
-- for every mode, the client_id, today, the notice's DIN, demand by head,
-- demand total, hearing and extended due date, the reading's fields and its
-- operative text (the issues' paragraphs as read, 30,000 characters), the
-- limitation of the year (notice_limitation), the case's key dates
-- (notice_case_key_dates), the case's other papers, its earlier replies
-- filed or approved (3, 8,000 characters each) and the reply facts
-- (notice_reply_context without the template paragraphs).
CREATE OR REPLACE FUNCTION public.ai_assist_begin(
  p_notice_id uuid, p_mode text, p_issue_id uuid DEFAULT NULL, p_question text DEFAULT NULL,
  p_text text DEFAULT NULL, p_actor text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_s        public.ai_settings;
  v_g        record;
  v_why      text;
  v_run      uuid;
  v_reading  jsonb;
  v_fields   jsonb;
  v_oper     text;
  v_issues   jsonb;
  v_docs     jsonb;
  v_ann      jsonb;
  v_ann_docs jsonb;
  v_draft    jsonb;
  v_examples jsonb := '[]'::jsonb;
  v_xid      uuid;
  v_seen     uuid[] := '{}';
  v_iss      record;
  v_ex       record;
  v_lim      jsonb;
  v_key      text;
  v_dates    jsonb;
  v_case     jsonb;
  v_prev     jsonb;
  v_facts    jsonb;
BEGIN
  IF p_mode NOT IN ('draft', 'draft_full', 'ask', 'improve') THEN
    RAISE EXCEPTION 'ai_assist_begin: unknown mode %', p_mode USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  SELECT g.id, g.client_id, g.case_id, g.form_code, g.reference_number, g.issue_date, g.due_date, g.section_of_law,
         g.financial_year, g.period_from, g.period_to, g.amount_of_demand, g.description, g.issued_by, g.notice_type,
         g.staff_status, g.din, g.demand, g.demand_total, g.hearing_date, g.extended_due_date, c.name AS client_name
    INTO v_g FROM public.gst_notices g JOIN public.clients c ON c.id = g.client_id
   WHERE g.id = p_notice_id AND g.deleted_at IS NULL;
  IF v_g.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  v_why := public.ai_read_allowed(v_g.client_id);
  IF v_why IS NOT NULL THEN RETURN jsonb_build_object('error', v_why); END IF;
  IF public.ai_assist_spend_today_usd() >= v_s.assist_daily_cap_usd THEN RETURN jsonb_build_object('error', 'capped'); END IF;
  IF p_mode = 'ask' AND btrim(coalesce(p_question, '')) = '' THEN RETURN jsonb_build_object('error', 'no_question'); END IF;
  IF p_mode = 'improve' AND btrim(coalesce(p_text, '')) = '' THEN RETURN jsonb_build_object('error', 'no_text'); END IF;

  SELECT x.id, jsonb_build_object('summary', x.detail ->> 'summary', 'documents_asked', x.detail -> 'documents_asked',
                                  'issues', CASE WHEN jsonb_typeof(x.issues) = 'array' AND jsonb_array_length(x.issues) > 0 THEN x.issues
                                                 ELSE x.detail -> 'issues_withheld' END),
         x.fields
    INTO v_xid, v_reading, v_fields
    FROM public.notice_extractions x WHERE x.notice_id = p_notice_id AND x.source = 'ai' AND x.status = 'done'
   ORDER BY x.finished_at DESC NULLS LAST LIMIT 1;
  -- The notice's operative text as read: each issue's paragraph, quote and detail, in order.
  SELECT left(string_agg(concat_ws(E'\n',
           coalesce(nullif(e ->> 'para', ''), 'Issue ' || n) || ': ' || coalesce(e ->> 'title', ''),
           nullif(e ->> 'text', ''), nullif(e ->> 'detail', ''),
           CASE WHEN coalesce(e ->> 'quote', '') <> '' THEN 'Quoted: ' || (e ->> 'quote') END), E'\n\n' ORDER BY n), 30000)
    INTO v_oper
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_reading -> 'issues') = 'array' THEN v_reading -> 'issues' ELSE '[]'::jsonb END)
         WITH ORDINALITY t(e, n);

  SELECT jsonb_agg(jsonb_build_object(
           'id', ni.id, 'seq', ni.seq, 'title', ni.title, 'detail', ni.detail, 'issue_code', ni.issue_code,
           'amount', ni.amount, 'explained_amount', ni.explained_amount, 'status', ni.status, 'position', ni.position,
           'quote', ni.quote, 'period_from', ni.period_from, 'period_to', ni.period_to, 'demand', ni.demand,
           'annexure', ni.annexure,
           'text', left(coalesce(
             CASE WHEN ni.extraction_id = v_xid AND ni.seq >= 1 THEN
               coalesce(nullif(v_reading #>> ARRAY['issues', (ni.seq - 1)::text, 'text'], ''),
                        v_reading #>> ARRAY['issues', (ni.seq - 1)::text, 'detail']) END,
             (SELECT coalesce(nullif(e ->> 'text', ''), e ->> 'detail')
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_reading -> 'issues') = 'array' THEN v_reading -> 'issues' ELSE '[]'::jsonb END) e
               WHERE (e ->> 'title') = ni.title OR (e ->> 'quote') = ni.quote LIMIT 1)), 8000))
           ORDER BY ni.seq)
    INTO v_issues FROM public.notice_issues ni WHERE ni.notice_id = p_notice_id;
  IF v_issues IS NULL AND jsonb_typeof(v_reading -> 'issues') = 'array' THEN
    SELECT jsonb_agg(jsonb_build_object('id', NULL, 'seq', e.n, 'title', e.i ->> 'title', 'detail', e.i ->> 'detail',
             'issue_code', e.i ->> 'issue_code', 'amount', (e.i ->> 'amount')::numeric, 'quote', e.i ->> 'quote',
             'text', left(coalesce(nullif(e.i ->> 'text', ''), e.i ->> 'detail'), 8000)) ORDER BY e.n)
      INTO v_issues FROM jsonb_array_elements(v_reading -> 'issues') WITH ORDINALITY e(i, n);
  END IF;
  IF p_issue_id IS NOT NULL THEN
    SELECT jsonb_agg(i) INTO v_issues FROM jsonb_array_elements(coalesce(v_issues, '[]'::jsonb)) i WHERE i ->> 'id' = p_issue_id::text;
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'label', d.label, 'role', d.role, 'doc_kind', d.doc_kind, 'title', d.title, 'date', coalesce(d.doc_date, d.sort_date),
           'summary', left(d.summary, 3000), 'outcome', d.outcome,
           'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'para', p ->> 'para', 'text', left(p ->> 'text', 3000)))
                            FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                  LIMIT 40) pp),
           'key_facts', d.key_facts)
           ORDER BY public.ai_role_priority(d.role) DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST)
    INTO v_docs
    FROM (SELECT * FROM public.ai_documents d
           WHERE d.client_id = v_g.client_id AND d.status = 'done' AND d.source <> 'workspace'
             AND ((v_g.case_id IS NOT NULL AND d.case_id = v_g.case_id) OR d.notice_id = p_notice_id)
           ORDER BY public.ai_role_priority(d.role) DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST
           LIMIT 25) d;

  SELECT jsonb_agg(jsonb_build_object(
           'annexure_no', a.annexure_no,
           'label', CASE WHEN a.annexure_no IS NOT NULL THEN 'Annexure ' || a.annexure_no END,
           'title', CASE WHEN a.annexure_no IS NOT NULL THEN 'Annexure ' || a.annexure_no || ': ' ELSE '' END
                    || coalesce(nullif(btrim(a.title), ''), initcap(replace(a.recipe_key, '_', ' '))),
           'recipe_key', a.recipe_key, 'financial_year', a.financial_year, 'periods', a.periods, 'status', a.status,
           'explained_amount', a.explained_amount, 'to_pay_amount', a.to_pay_amount, 'note', a.note,
           'headline', left(a.summary ->> 'headline', 1500),
           'computed_label', a.summary ->> 'computed_label',
           'notice_total', a.summary -> 'notice_total', 'computed_total', a.summary -> 'computed_total',
           'explained_total', a.summary -> 'explained_total', 'to_pay_total', a.summary -> 'to_pay_total',
           'heads', CASE WHEN jsonb_typeof(a.summary -> 'heads') = 'array' THEN a.summary -> 'heads' END,
           'lines', (SELECT jsonb_agg(l.v ORDER BY l.n) FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(a.summary -> 'lines') = 'array' THEN a.summary -> 'lines' ELSE '[]'::jsonb END)
                       WITH ORDINALITY l(v, n) WHERE l.n <= 60),
           'notes', (SELECT jsonb_agg(left(x.v #>> '{}', 800) ORDER BY x.n) FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(a.summary -> 'notes') = 'array' THEN a.summary -> 'notes' ELSE '[]'::jsonb END)
                       WITH ORDINALITY x(v, n) WHERE x.n <= 20))
           ORDER BY a.annexure_no NULLS LAST, a.generated_at)
    INTO v_ann FROM public.reply_annexures a WHERE a.notice_id = p_notice_id AND a.is_current;

  SELECT jsonb_agg(jsonb_build_object(
           'label', 'Annexure ' || a.annexure_no, 'role', 'evidence', 'doc_kind', 'annexure',
           'title', 'Annexure ' || a.annexure_no || ': ' || coalesce(nullif(btrim(a.title), ''), initcap(replace(a.recipe_key, '_', ' ')))
                    || ' (the firm''s working from portal data; cite its figures as Annexure ' || a.annexure_no || ')',
           'date', a.generated_at::date,
           'summary', left(concat_ws(' ', a.summary ->> 'headline',
                       (SELECT string_agg(upper(h ->> 'head') || ': per notice '
                                 || coalesce(public.reply_inr((h ->> 'notice')::numeric), 'not stated')
                                 || ', computed ' || coalesce(public.reply_inr((h ->> 'computed')::numeric), 'Rs. 0')
                                 || ', to pay ' || coalesce(public.reply_inr((h ->> 'to_pay')::numeric), 'Rs. 0'), '; ')
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.summary -> 'heads') = 'array' THEN a.summary -> 'heads' ELSE '[]'::jsonb END) h)),
                       3000),
           'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', 'line', 'para', l.v ->> 'label',
                            'text', (SELECT string_agg(upper(k.key) || ' ' || public.reply_inr((k.value #>> '{}')::numeric), ', ' ORDER BY k.key)
                                       FROM jsonb_each(CASE WHEN jsonb_typeof(l.v -> 'values') = 'object' THEN l.v -> 'values' ELSE '{}'::jsonb END) k
                                      WHERE jsonb_typeof(k.value) = 'number')
                                    || coalesce(' (' || (l.v ->> 'note') || ')', '')) ORDER BY l.n)
                            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.summary -> 'lines') = 'array' THEN a.summary -> 'lines' ELSE '[]'::jsonb END)
                                 WITH ORDINALITY l(v, n) WHERE l.n <= 30))
           ORDER BY a.annexure_no)
    INTO v_ann_docs FROM public.reply_annexures a
   WHERE a.notice_id = p_notice_id AND a.is_current AND a.status IN ('ready', 'partial') AND a.annexure_no IS NOT NULL;
  v_docs := coalesce(v_docs, '[]'::jsonb) || coalesce(v_ann_docs, '[]'::jsonb);

  SELECT jsonb_build_object('version', d.version, 'status', d.status, 'body', left(d.body, 30000))
    INTO v_draft FROM public.notice_drafts d WHERE d.notice_id = p_notice_id ORDER BY d.version DESC LIMIT 1;

  -- The limitation of the year, the case's key dates, its other papers and earlier replies.
  BEGIN
    v_lim := public.notice_limitation(coalesce(v_g.financial_year,
               CASE WHEN v_g.period_from IS NOT NULL THEN extract(year FROM (v_g.period_from - interval '3 months'))::int::text END),
               v_g.section_of_law);
  EXCEPTION WHEN OTHERS THEN v_lim := NULL;
  END;
  BEGIN
    SELECT cc.case_key INTO v_key FROM public.notice_case_correspondence cc
     WHERE cc.client_id = v_g.client_id AND cc.kind = 'notice' AND cc.item_id = p_notice_id LIMIT 1;
    IF v_key IS NOT NULL THEN
      v_dates := public.notice_case_key_dates(v_g.client_id, v_key);
      IF jsonb_typeof(v_dates) = 'array' THEN
        SELECT jsonb_agg(e ORDER BY n) INTO v_dates FROM jsonb_array_elements(v_dates) WITH ORDINALITY t(e, n) WHERE n <= 40;
      ELSIF length(v_dates::text) > 20000 THEN
        v_dates := NULL;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_dates := NULL;
  END;
  IF v_g.case_id IS NOT NULL THEN
    SELECT jsonb_agg(jsonb_build_object('form_code', o.form_code, 'reference_number', o.reference_number, 'issue_date', o.issue_date,
                                        'din', o.din, 'section_of_law', o.section_of_law, 'stage', o.staff_status)
                     ORDER BY o.issue_date NULLS LAST)
      INTO v_case FROM public.gst_notices o
     WHERE o.client_id = v_g.client_id AND o.case_id = v_g.case_id AND o.id <> p_notice_id AND o.deleted_at IS NULL;
    SELECT jsonb_agg(jsonb_build_object('form_code', x.form_code, 'reference_number', x.reference_number, 'status', x.status,
                                        'version', x.version, 'body', left(x.body, 8000)))
      INTO v_prev FROM (
        SELECT o.form_code, o.reference_number, d.status, d.version, d.body
          FROM public.notice_drafts d JOIN public.gst_notices o ON o.id = d.notice_id
         WHERE o.client_id = v_g.client_id AND o.case_id = v_g.case_id AND o.id <> p_notice_id AND o.deleted_at IS NULL
           AND d.status IN ('filed', 'approved') AND btrim(d.body) <> ''
         ORDER BY d.updated_at DESC NULLS LAST LIMIT 3) x;
  END IF;
  v_facts := public.notice_reply_context(p_notice_id) - 'issues_contest_paras' - 'issues_accept_paras' - 'payment_clause';

  -- Learned examples: per issue, or for the question / the text.
  IF p_mode IN ('draft', 'draft_full') THEN
    FOR v_iss IN SELECT i FROM jsonb_array_elements(coalesce(v_issues, '[]'::jsonb)) i LIMIT 12 LOOP
      FOR v_ex IN SELECT * FROM public.ai_learning_examples(
                 concat_ws(' ', v_iss.i ->> 'title', v_iss.i ->> 'detail', v_iss.i ->> 'text'), v_iss.i ->> 'issue_code', v_g.form_code,
                 p_notice_id, CASE WHEN p_issue_id IS NULL THEN 3 ELSE 6 END) LOOP
        CONTINUE WHEN v_ex.id = ANY (v_seen);
        v_seen := v_seen || v_ex.id;
        v_examples := v_examples || jsonb_build_object('id', v_ex.id, 'for_issue', v_iss.i ->> 'seq', 'score', round(v_ex.score::numeric, 3),
          'issue_code', v_ex.issue_code, 'form_code', v_ex.form_code, 'section_of_law', v_ex.section_of_law, 'issue_title', v_ex.issue_title,
          'allegation', left(v_ex.allegation, 1500), 'response', left(v_ex.response, 3000), 'origin', v_ex.origin, 'verified', v_ex.verified);
        EXIT WHEN jsonb_array_length(v_examples) >= 14;
      END LOOP;
    END LOOP;
    IF jsonb_array_length(v_examples) = 0 THEN
      FOR v_ex IN SELECT * FROM public.ai_learning_examples(concat_ws(' ', v_g.description, v_reading ->> 'summary'), NULL, v_g.form_code, p_notice_id, 5) LOOP
        v_examples := v_examples || jsonb_build_object('id', v_ex.id, 'for_issue', NULL, 'score', round(v_ex.score::numeric, 3),
          'issue_code', v_ex.issue_code, 'form_code', v_ex.form_code, 'section_of_law', v_ex.section_of_law, 'issue_title', v_ex.issue_title,
          'allegation', left(v_ex.allegation, 1500), 'response', left(v_ex.response, 3000), 'origin', v_ex.origin, 'verified', v_ex.verified);
      END LOOP;
    END IF;
  ELSE
    FOR v_ex IN SELECT * FROM public.ai_learning_examples(coalesce(nullif(btrim(p_question), ''), p_text), NULL, v_g.form_code, p_notice_id, 6) LOOP
      v_examples := v_examples || jsonb_build_object('id', v_ex.id, 'for_issue', NULL, 'score', round(v_ex.score::numeric, 3),
        'issue_code', v_ex.issue_code, 'form_code', v_ex.form_code, 'section_of_law', v_ex.section_of_law, 'issue_title', v_ex.issue_title,
        'allegation', left(v_ex.allegation, 1500), 'response', left(v_ex.response, 3000), 'origin', v_ex.origin, 'verified', v_ex.verified);
    END LOOP;
  END IF;

  INSERT INTO public.ai_assist_runs (notice_id, client_id, issue_id, mode, question, input_text, examples, model, requested_by_name)
  VALUES (p_notice_id, v_g.client_id, p_issue_id, p_mode, nullif(btrim(p_question), ''), nullif(btrim(p_text), ''),
          v_examples, v_s.model, p_actor)
  RETURNING id INTO v_run;

  RETURN jsonb_build_object(
    'run_id', v_run,
    'settings', jsonb_build_object('model', v_s.model, 'effort', v_s.assist_effort,
                                   'price_in_per_mtok', v_s.price_in_per_mtok, 'price_out_per_mtok', v_s.price_out_per_mtok),
    'context', jsonb_strip_nulls(jsonb_build_object(
      'mode', p_mode,
      'client_id', v_g.client_id,
      'today', public.ist_today(),
      'notice', jsonb_build_object('form_code', v_g.form_code, 'reference_number', v_g.reference_number, 'issue_date', v_g.issue_date,
                  'due_date', v_g.due_date, 'extended_due_date', v_g.extended_due_date, 'section_of_law', v_g.section_of_law,
                  'financial_year', v_g.financial_year, 'period_from', v_g.period_from, 'period_to', v_g.period_to,
                  'amount_of_demand', v_g.amount_of_demand, 'demand_total', v_g.demand_total, 'demand', v_g.demand,
                  'din', nullif(btrim(v_g.din), ''), 'hearing_date', v_g.hearing_date, 'case_id', v_g.case_id,
                  'description', v_g.description, 'issued_by', v_g.issued_by, 'notice_type', v_g.notice_type),
      'reading', (v_reading - 'issues') || jsonb_strip_nulls(jsonb_build_object('fields', v_fields, 'operative', nullif(v_oper, ''))),
      'issues', coalesce(v_issues, '[]'::jsonb),
      'documents', coalesce(v_docs, '[]'::jsonb),
      'annexures', coalesce(v_ann, '[]'::jsonb),
      'draft', v_draft,
      'limitation', v_lim,
      'key_dates', v_dates,
      'case_notices', v_case,
      'previous_replies', v_prev,
      'reply_facts', v_facts,
      'question', nullif(btrim(p_question), ''),
      'text', nullif(btrim(p_text), ''),
      'examples', v_examples)));
END;
$$;
GRANT EXECUTE ON FUNCTION public.ai_assist_begin(uuid, text, uuid, text, text, text) TO anon, authenticated, service_role;

-- ── 6. The answer kept ─────────────────────────────────────────────────────
-- ai_assist_finish as in 20261009100000, with: every reply text cleaned by
-- reply_clean_text (citations and form codes kept whole); draft_full's issue
-- parts cleaned as draft's paragraphs, its sections and text cleaned, the text
-- the run's answer, and its review kept in ai_assist_runs.review.
CREATE OR REPLACE FUNCTION public.ai_assist_finish(
  p_run_id uuid, p_status text, p_output jsonb DEFAULT NULL, p_usage jsonb DEFAULT NULL,
  p_error text DEFAULT NULL, p_reason_class text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r    public.ai_assist_runs;
  v_s    public.ai_settings;
  v_cost numeric;
  v_out  jsonb := p_output;
  v_paras jsonb;
  v_secs jsonb;
  v_used uuid[];
  v_text text;
BEGIN
  SELECT * INTO v_r FROM public.ai_assist_runs WHERE id = p_run_id FOR UPDATE;
  IF v_r.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  IF v_r.status <> 'running' THEN RETURN jsonb_build_object('error', 'finished'); END IF;
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  IF p_usage IS NOT NULL AND p_usage ? 'input_tokens' THEN
    v_cost := round((coalesce((p_usage ->> 'input_tokens')::numeric, 0) * v_s.price_in_per_mtok
                   + coalesce((p_usage ->> 'output_tokens')::numeric, 0) * v_s.price_out_per_mtok) / 1000000, 4);
    INSERT INTO public.ai_audit_log (purpose, notice_id, client_id, model, input_tokens, output_tokens, cost_usd,
                                     request_id, duration_ms, status, error, agent_id, requested_by_name)
    VALUES ('assist', v_r.notice_id, v_r.client_id, coalesce(p_usage ->> 'model', v_r.model),
            (p_usage ->> 'input_tokens')::int, (p_usage ->> 'output_tokens')::int, v_cost,
            p_usage ->> 'request_id', (p_usage ->> 'duration_ms')::int,
            CASE WHEN p_usage ->> 'status' IN ('ok', 'refused', 'error') THEN p_usage ->> 'status' ELSE 'ok' END,
            left(p_error, 500), 'edge', v_r.requested_by_name);
  END IF;
  IF p_status IS DISTINCT FROM 'done' OR v_out IS NULL THEN
    UPDATE public.ai_assist_runs SET status = 'failed', error = left(coalesce(p_error, 'No answer.'), 1000),
           reason_class = p_reason_class, usage = p_usage, cost_usd = v_cost, finished_at = now()
     WHERE id = v_r.id;
    RETURN (SELECT to_jsonb(r) FROM public.ai_assist_runs r WHERE r.id = v_r.id);
  END IF;

  IF v_r.mode IN ('draft', 'improve', 'draft_full') THEN
    SELECT coalesce(jsonb_agg(p || jsonb_build_object('text', public.reply_clean_text(coalesce(p ->> 'text', '')),
                                                      'heading', public.reply_clean_text(coalesce(p ->> 'heading', '')))), '[]'::jsonb)
      INTO v_paras FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_out -> 'paragraphs') = 'array' THEN v_out -> 'paragraphs' ELSE '[]'::jsonb END) p;
    v_out := v_out || jsonb_build_object('paragraphs', v_paras);
  END IF;
  IF v_r.mode = 'draft_full' THEN
    SELECT coalesce(jsonb_agg(s || jsonb_build_object('heading', public.reply_clean_text(coalesce(s ->> 'heading', '')),
             'paragraphs', (SELECT coalesce(jsonb_agg(to_jsonb(public.reply_clean_text(x #>> '{}')) ORDER BY n), '[]'::jsonb)
                              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s -> 'paragraphs') = 'array' THEN s -> 'paragraphs' ELSE '[]'::jsonb END)
                                   WITH ORDINALITY t(x, n)))
             ORDER BY k), '[]'::jsonb)
      INTO v_secs FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_out -> 'sections') = 'array' THEN v_out -> 'sections' ELSE '[]'::jsonb END)
           WITH ORDINALITY u(s, k);
    v_text := public.reply_clean_text(v_out ->> 'body');
    v_out := v_out || jsonb_build_object('sections', v_secs, 'body', coalesce(v_text, ''));
  ELSIF v_r.mode IN ('draft', 'improve') THEN
    v_text := (SELECT string_agg(btrim(concat_ws(E'\n', nullif(p ->> 'heading', ''), p ->> 'text')), E'\n\n')
                 FROM jsonb_array_elements(v_out -> 'paragraphs') p);
    v_text := public.reply_clean_text(coalesce(v_text, v_out ->> 'answer'));
  ELSE
    v_text := v_out ->> 'answer';
  END IF;

  SELECT array_agg(DISTINCT (ex ->> 'id')::uuid) INTO v_used
    FROM jsonb_array_elements(coalesce(v_r.examples, '[]'::jsonb)) ex
   WHERE (ex ->> 'id') IN (
     SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(p -> 'examples_used') = 'array' THEN p -> 'examples_used' ELSE '[]'::jsonb END)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_out -> 'paragraphs') = 'array' THEN v_out -> 'paragraphs' ELSE '[]'::jsonb END) p
     UNION ALL
     SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_out -> 'examples_used') = 'array' THEN v_out -> 'examples_used' ELSE '[]'::jsonb END));
  IF v_used IS NOT NULL THEN
    UPDATE public.ai_learning_pairs SET uses = uses + 1, last_used_at = now() WHERE id = ANY (v_used);
  END IF;

  UPDATE public.ai_assist_runs SET status = 'done', output = v_out, answer = v_text, examples_used = v_used,
         review = CASE WHEN v_r.mode = 'draft_full' AND jsonb_typeof(v_out -> 'review') = 'object' THEN v_out -> 'review' END,
         model = coalesce(p_usage ->> 'model', model), usage = p_usage, cost_usd = v_cost, finished_at = now()
   WHERE id = v_r.id;
  RETURN (SELECT to_jsonb(r) FROM public.ai_assist_runs r WHERE r.id = v_r.id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.ai_assist_finish(uuid, text, jsonb, jsonb, text, text) TO anon, authenticated, service_role;

-- ── 7. What staff did with an answer ───────────────────────────────────────
-- As 20261009100000, with draft_full's issue parts teaching as draft's do.
CREATE OR REPLACE FUNCTION public.ai_assist_feedback(
  p_run_id uuid, p_action text, p_items jsonb DEFAULT NULL, p_actor text DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r    public.ai_assist_runs;
  v_g    record;
  v_doc  uuid;
  v_inc  boolean;
  v_n    int := 0;
  v_all  text := '';
  e      jsonb;
  ni     public.notice_issues;
  v_ai   text;
BEGIN
  IF p_action NOT IN ('used', 'discarded') THEN
    RAISE EXCEPTION 'ai_assist_feedback: unknown action %', p_action USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_r FROM public.ai_assist_runs WHERE id = p_run_id FOR UPDATE;
  IF v_r.id IS NULL THEN RETURN 0; END IF;
  IF p_action = 'used' AND v_r.mode IN ('draft', 'improve', 'draft_full') THEN
    SELECT g.client_id, g.case_id, g.form_code, g.section_of_law, g.financial_year INTO v_g FROM public.gst_notices g WHERE g.id = v_r.notice_id;
    v_doc := public.ai_workspace_document(v_r.notice_id);
    SELECT d.learning_included INTO v_inc FROM public.ai_documents d WHERE d.id = v_doc;
    FOR e IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) LOOP
      CONTINUE WHEN length(btrim(coalesce(e ->> 'text', ''))) < 20;
      v_all := v_all || CASE WHEN v_all = '' THEN '' ELSE E'\n\n' END || btrim(e ->> 'text');
      CONTINUE WHEN coalesce(e ->> 'issue_id', '') !~ '^[0-9a-f-]{36}$';
      SELECT * INTO ni FROM public.notice_issues WHERE id = (e ->> 'issue_id')::uuid AND notice_id = v_r.notice_id;
      CONTINUE WHEN ni.id IS NULL;
      SELECT p ->> 'text' INTO v_ai FROM jsonb_array_elements(coalesce(v_r.output -> 'paragraphs', '[]'::jsonb)) p
       WHERE (p ->> 'issue_seq') = ni.seq::text LIMIT 1;
      INSERT INTO public.ai_learning_pairs (document_id, client_id, notice_id, issue_id, case_id, origin, form_code, section_of_law,
                                            financial_year, issue_code, issue_title, allegation, response, ai_text, seq, page, verified, included)
      VALUES (v_doc, v_g.client_id, v_r.notice_id, ni.id, v_g.case_id, 'assistant_edit', v_g.form_code, v_g.section_of_law,
              v_g.financial_year, coalesce(ni.issue_code, 'OTHER'), ni.title,
              btrim(concat_ws(E'\n', nullif(btrim(ni.title), ''), nullif(btrim(ni.detail), ''),
                              CASE WHEN coalesce(ni.quote, '') <> '' THEN '"' || ni.quote || '"' END)),
              left(btrim(e ->> 'text'), 8000), coalesce(v_ai, v_r.answer), ni.seq, ni.page, true, coalesce(v_inc, false))
      ON CONFLICT (issue_id, origin) WHERE issue_id IS NOT NULL AND origin IN ('position', 'assistant_edit')
      DO UPDATE SET response = EXCLUDED.response, ai_text = EXCLUDED.ai_text, allegation = EXCLUDED.allegation,
                    issue_code = EXCLUDED.issue_code, issue_title = EXCLUDED.issue_title;
      v_n := v_n + 1;
    END LOOP;
  END IF;
  UPDATE public.ai_assist_runs SET feedback = p_action, final_text = nullif(v_all, ''), feedback_by_name = p_actor, feedback_at = now()
   WHERE id = v_r.id;
  RETURN v_n;
END;
$$;
GRANT EXECUTE ON FUNCTION public.ai_assist_feedback(uuid, text, jsonb, text) TO anon, authenticated, service_role;

-- ── 8. The reply options of open notices, prepared again ───────────────────
SELECT public.notice_reply_options_refresh_open();

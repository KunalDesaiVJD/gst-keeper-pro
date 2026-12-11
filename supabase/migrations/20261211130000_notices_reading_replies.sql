-- Notices: what the reader, the replies and the reply options get right (11
-- December 2026). Found on live after the counsel brief; §41 of
-- docs/NOTICES_LITIGATION_POSITIONS.md. Runs after 20261211120000 (its
-- notices_sweep is the one changed here). Idempotent: every function is
-- replaced in place (signatures and grants kept), rule and template rows are
-- updated by key and only while they still differ, and every data change is
-- guarded so a second run finds nothing to do. Safe to run twice in the SQL
-- editor.
--
--   1. Registration queries: the portal's "Registration SCN" and
--      "Cancellation SCN" are a FORM GST REG-03 (every one read on live prints
--      "Form GST REG-03"); coded REG-03 (reply in REG-04 within 7 working
--      days, rule 9(2) and rule 19(1)), not REG-SCN / REG-17. A genuine
--      "Show Cause Notice for Cancellation of Registration" stays REG-17.
--   2. A reply the portal holds in the case folder (REPLY item naming the
--      notice) fills reply_date / reply_ref_number when they are empty
--      (reply_date_source 'case_folder'); the stage moves from new to filed by
--      the stage trigger's own rule (notices_fill_portal_replies, run by the
--      closing sweep).
--   3. A case notice with no portal due date gets the form's reply period from
--      its issue date (notice_computed_due); the portal's date stays first.
--   4. Reply options: the amount falls back to the sum of the notice's issues,
--      the place to the client's State (from the GSTIN), the payment clause to
--      the DRC-03 linked to the notice, the officer to the one the reader found
--      where the portal gives only a State.
--   5. The reader: a reading of another paper (a form code or a portal
--      reference that is not the notice's, or one notice-ai 1.9.0 itself
--      reports as another document, checks.document.ok false) applies nothing
--      (needs_review); a
--      financial year is compared by its key; a State against an officer is no
--      conflict (the officer is kept in read_fields.officer); a period before
--      1 July 2017 starts on 1 July 2017. A claim carries last_reason (why
--      the earlier try ended), and ai_jobs_reap marks a job it re-queues
--      'worker_limit', so that try reads fewer pages.
--   6. Documents failed as whole scans are queued again (the Claude API key
--      path reads scans natively), and notice readings that failed with
--      "compiled grammar is too large" are queued again for the redeployed
--      notice-ai.
--   7. Deleting an issue no longer trips the annexures' unique indexes: its
--      annexures are taken out of the current set and keep their issue id.

-- ── Helpers: the State of a GSTIN, and a jurisdiction that is not an officer ──
CREATE OR REPLACE FUNCTION public.gstin_state_name(p_gstin text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT jsonb_build_object(
      '01', 'Jammu and Kashmir', '02', 'Himachal Pradesh', '03', 'Punjab', '04', 'Chandigarh', '05', 'Uttarakhand',
      '06', 'Haryana', '07', 'Delhi', '08', 'Rajasthan', '09', 'Uttar Pradesh', '10', 'Bihar', '11', 'Sikkim',
      '12', 'Arunachal Pradesh', '13', 'Nagaland', '14', 'Manipur', '15', 'Mizoram', '16', 'Tripura', '17', 'Meghalaya',
      '18', 'Assam', '19', 'West Bengal', '20', 'Jharkhand', '21', 'Odisha', '22', 'Chhattisgarh', '23', 'Madhya Pradesh',
      '24', 'Gujarat', '25', 'Daman and Diu', '26', 'Dadra and Nagar Haveli and Daman and Diu', '27', 'Maharashtra',
      '28', 'Andhra Pradesh', '29', 'Karnataka', '30', 'Goa', '31', 'Lakshadweep', '32', 'Kerala', '33', 'Tamil Nadu',
      '34', 'Puducherry', '35', 'Andaman and Nicobar Islands', '36', 'Telangana', '37', 'Andhra Pradesh', '38', 'Ladakh')
    ->> left(coalesce(btrim(p_gstin), ''), 2)
$$;
COMMENT ON FUNCTION public.gstin_state_name(text) IS
  'The State or Union Territory a GSTIN is registered in, from its first two digits; NULL when unknown (20261211130000).';

-- The portal's "issued by" often holds only the State (or "System Generated"),
-- never an officer: a reader's officer is then no conflict with it.
CREATE OR REPLACE FUNCTION public.notice_is_jurisdiction_name(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(
    lower(regexp_replace(btrim(p), '\s+', ' ', 'g')) IN (
      'jammu and kashmir', 'himachal pradesh', 'punjab', 'chandigarh', 'uttarakhand', 'haryana', 'delhi', 'rajasthan',
      'uttar pradesh', 'bihar', 'sikkim', 'arunachal pradesh', 'nagaland', 'manipur', 'mizoram', 'tripura', 'meghalaya',
      'assam', 'west bengal', 'jharkhand', 'odisha', 'chhattisgarh', 'madhya pradesh', 'gujarat', 'daman and diu',
      'dadra and nagar haveli and daman and diu', 'maharashtra', 'andhra pradesh', 'karnataka', 'goa', 'lakshadweep',
      'kerala', 'tamil nadu', 'puducherry', 'andaman and nicobar islands', 'telangana', 'ladakh',
      'centre', 'center', 'central', 'state', 'cbic', 'system generated'),
    false)
$$;

-- ── 1. Registration queries are REG-03 ────────────────────────────────────
-- REG-17 gives up "cancellation scn" (the portal's short label of a REG-03 on
-- a registration or cancellation application); REG-03 takes the two short
-- labels when they are the whole description. The form rules' own trigger
-- (trg_notice_form_rules_reclassify) re-codes the notices on file.
UPDATE public.notice_form_rules
   SET pattern = 'reg[- ]?17\M|show cause notice for cancellation|scn for cancellation',
       note = 'REG-17 (rule 22(1)); the portal''s short label "Cancellation SCN" is a REG-03 and is coded REG-03 (20261211130000).'
 WHERE form_code = 'REG-17'
   AND pattern IS DISTINCT FROM 'reg[- ]?17\M|show cause notice for cancellation|scn for cancellation';

UPDATE public.notice_form_rules
   SET pattern = 'reg[- ]?0?3\M|seeking (additional|further) information|\|\s*(registration|cancellation) scn\s*$',
       reply_days = 7, reply_day_kind = 'working',
       clock_basis = 'Rule 9(2) and rule 19(1): reply in FORM GST REG-04 within seven working days of the notice',
       note = 'Includes the portal''s short labels "Registration SCN" and "Cancellation SCN": every one read on live prints Form GST REG-03 (20261211130000). Seven working days, Sundays skipped (no holiday calendar).'
 WHERE form_code = 'REG-03'
   AND (pattern IS DISTINCT FROM 'reg[- ]?0?3\M|seeking (additional|further) information|\|\s*(registration|cancellation) scn\s*$'
        OR reply_days IS DISTINCT FROM 7 OR reply_day_kind IS DISTINCT FROM 'working');

-- Notices already on file (the trigger's own derivation; a no-op once re-coded).
UPDATE public.gst_notices n
   SET form_code = public.notice_form_code(n.notice_type, n.description)
 WHERE n.form_code IN ('REG-SCN', 'REG-17')
   AND n.form_code IS DISTINCT FROM public.notice_form_code(n.notice_type, n.description);

-- The REG-03 replies are in FORM GST REG 04 and name no tax period.
UPDATE public.reply_templates
   SET body = replace(body, '{{din_clause}} for {{period_text}}', '{{din_clause}}'), updated_by_name = 'Reading and replies 11 Dec 2026'
 WHERE key IN ('reg03_clarify', 'reg03_time') AND strpos(body, '{{din_clause}} for {{period_text}}') > 0;

-- A third REG-04 reply: the query on an application for amendment (rule 19(1)),
-- the most common REG-03 on file. No hyphen or dash anywhere (CHECK constraints).
INSERT INTO public.reply_templates (key, title, summary, stance, forms, sort, body, is_active, updated_by_name) VALUES
('reg03_amendment', $t$Clarification on the application for amendment$t$,
 $t$Use to answer a query raised on an application for amendment of the registration particulars and to furnish the documents called for.$t$,
 'explain', '{REG-03}', 15,
$t$To,
The {{officer}}

Subject: Reply in FORM GST REG 04 to {{form_name}} with reference number {{notice_ref}} dated {{notice_date_long}}{{din_clause}} on the application for amendment of registration

Respected Sir/Madam,

1. {{client_name}} (hereinafter referred to as "the applicant") is registered under the Central Goods and Services Tax Act, 2017 (hereinafter referred to as "the Act") and {{sgst_act}} with GSTIN {{gstin}}, and has made an application in FORM GST REG 14 bearing ARN [ARN of the application for amendment] dated [date of the application] for amendment of the particulars of its registration. The provisions of the Act and of {{sgst_act}} being in pari materia, a reference in this reply to a provision of the Act or of the Central Goods and Services Tax Rules, 2017 (hereinafter referred to as "the Rules") includes a reference to the corresponding provision under {{sgst_act}}.

2. The applicant is in receipt of {{form_name}} with reference number {{notice_ref}} dated {{notice_date_long}} (hereinafter referred to as "the notice"){{din_clause}} issued under rule 19(1) read with rule 9(2) of the Rules, seeking clarification, information or documents in respect of the application for amendment. This reply is furnished in FORM GST REG 04 within the time allowed.

3. The amendment applied for is: [particulars amended, such as the principal place of business, an additional place of business, a partner or director, or the name of the business], with effect from [date of the change].

4. The applicant furnishes the following clarification and documents in reply to each query raised in the notice:
(a) [Query raised in the notice]: [Clarification and the document furnished]
(b) [Query raised in the notice]: [Clarification and the document furnished]

5. The applicant relies on the following documents, which are enclosed and may kindly be read as part of this reply:
{{annexure_list}}

6. The applicant submits that the clarification and documents furnished meet every query raised in the notice and that the amendment applied for reflects the facts. It is respectfully prayed that the application for amendment be approved under rule 19(1) of the Rules and that, should any further clarification be required, the applicant be given an opportunity to furnish it before the application is rejected.

Thanking you,

Yours faithfully,
For {{client_name}}

{{signatory}}
GSTIN: {{gstin}}
Place: {{place}}
Date: {{today_long}}$t$, true, 'Reading and replies 11 Dec 2026')
ON CONFLICT (key) DO NOTHING;

-- ── 2. A reply the portal holds fills the notice's reply ───────────────────
ALTER TABLE public.gst_notices ADD COLUMN IF NOT EXISTS reply_date_source text;
COMMENT ON COLUMN public.gst_notices.reply_date_source IS
  'Where reply_date came from: case_folder (the portal''s REPLY item naming the notice, filled by notices_fill_portal_replies); NULL when a person or an older path set it (20261211130000).';

-- The date of a reply in the case folder: the reply's own date, never the
-- notice's (notice_folder_item_date reads refdt / ntcdt first).
CREATE OR REPLACE FUNCTION public.notice_folder_reply_date(p_raw jsonb)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(p_raw) = 'object' THEN coalesce(
    public.notices_parse_portal_date(p_raw ->> 'replydt'), public.notices_parse_portal_date(p_raw ->> 'replyDt'),
    public.notices_parse_portal_date(p_raw ->> 'replyDate'), public.notices_parse_portal_date(p_raw #>> '{reply,decdtls,dt}'),
    public.notices_parse_portal_date(p_raw #>> '{decdtls,dt}'), public.notices_parse_portal_date(p_raw ->> 'arnGenDate'),
    public.notices_parse_portal_date(p_raw ->> 'arndt'), public.notices_parse_portal_date(p_raw ->> 'insertTimeStamp')) END
$$;

-- The notices a case folder reply answers: the notice numbers it names
-- (reply.ntcno, reply.intrefno for a DRC-01A, ntcno, noticeReferenceNumber).
CREATE OR REPLACE FUNCTION public.notice_folder_reply_against(p_raw jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT btrim(x)), '{}')
    FROM unnest(CASE WHEN jsonb_typeof(p_raw) = 'object'
                     THEN ARRAY[p_raw #>> '{reply,ntcno}', p_raw #>> '{reply,intrefno}', p_raw ->> 'ntcno', p_raw ->> 'noticeReferenceNumber']
                     ELSE ARRAY[]::text[] END) x
   WHERE nullif(btrim(x), '') IS NOT NULL
$$;

-- Fill reply_date / reply_ref_number from the portal's reply, only when the
-- notice has none: the first reply of the same case naming the notice, dated
-- on or after the notice. The stage trigger moves a notice still at new (or
-- triaged, evidence, waiting for the client, draft, partner review) to filed.
CREATE OR REPLACE FUNCTION public.notices_fill_portal_replies(p_client_id uuid DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_n int := 0;
BEGIN
  WITH rep AS (
    SELECT fi.client_id, fi.case_id, a.against, public.notice_folder_reply_date(fi.raw_json) AS dt,
           coalesce(nullif(btrim(fi.reference_number), ''), nullif(btrim(fi.raw_json ->> 'replyReferenceNumber'), ''),
                    nullif(btrim(fi.raw_json #>> '{reply,refId}'), '')) AS arn
      FROM public.gst_case_folder_items fi
      CROSS JOIN LATERAL unnest(public.notice_folder_reply_against(fi.raw_json)) a(against)
     WHERE fi.deleted_at IS NULL
       AND upper(btrim(coalesce(fi.folder_section, ''))) IN ('REPLY', 'REPLIES')
       AND (p_client_id IS NULL OR fi.client_id = p_client_id)
  ),
  pick AS (
    SELECT DISTINCT ON (n.id) n.id, r.dt, r.arn
      FROM public.gst_notices n
      JOIN rep r ON r.client_id = n.client_id AND r.case_id = n.case_id AND r.against = n.reference_number
     WHERE n.deleted_at IS NULL AND n.reply_date IS NULL AND n.case_id IS NOT NULL
       AND r.dt IS NOT NULL AND (n.issue_date IS NULL OR r.dt >= n.issue_date)
       AND (p_client_id IS NULL OR n.client_id = p_client_id)
     ORDER BY n.id, r.dt, r.arn
  )
  UPDATE public.gst_notices n
     SET reply_date = p.dt,
         reply_ref_number = coalesce(nullif(btrim(n.reply_ref_number), ''), p.arn),
         reply_date_source = 'case_folder'
    FROM pick p
   WHERE n.id = p.id AND n.reply_date IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
GRANT EXECUTE ON FUNCTION public.notices_fill_portal_replies(uuid) TO anon, authenticated, service_role;

-- notices_sweep as in 20261211120000, with the portal's replies filled first
-- (and a DRC-01A's reply, which names it as reply.intrefno, ending its reply
-- date from the case folder like any other).
CREATE OR REPLACE FUNCTION public.notices_sweep(p_client_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_due int := 0;
  v_closed int := 0;
  v_by_form int := 0;
  v_replies int := 0;
  v_prev_actor text := coalesce(current_setting('app.actor_name', true), '');
  r record;
BEGIN
  PERFORM set_config('app.actor_name', 'Closing sweep', true);

  -- 20261211130000: a reply the portal holds fills the notice's reply.
  v_replies := public.notices_fill_portal_replies(p_client_id);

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
    SELECT fi.client_id, fi.case_id, a.against
      FROM public.gst_case_folder_items fi
      CROSS JOIN LATERAL unnest(public.notice_folder_reply_against(fi.raw_json)) a(against)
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
  RETURN jsonb_build_object('closed', v_closed, 'due_dates_set', v_due, 'replies_set', v_replies,
                            'client_id', p_client_id, 'ran_at', now());
END;
$$;

-- ── 3. A case notice's reply period from its issue date ─────────────────────
-- As 20261006111000, with: a notice of a case (case_id) that the portal gives
-- no due date gets the form's period too, whenever issued (the portal's date,
-- an extension and a case folder date still come first in notice_facts); the
-- go-live cut-off (computed_clock_from) still holds for portal-list rows.
CREATE OR REPLACE FUNCTION public.notice_computed_due(p_issue date, p_case_id text, p_form_code text)
RETURNS date
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT CASE
           WHEN r.reply_days IS NULL OR p_issue IS NULL THEN NULL
           WHEN nullif(btrim(p_case_id), '') IS NULL AND p_issue < s.computed_clock_from THEN NULL
           WHEN r.reply_day_kind = 'working' THEN public.add_working_days(p_issue, r.reply_days)
           ELSE p_issue + r.reply_days
         END
    FROM public.notice_settings s
    LEFT JOIN public.notice_form_rules r ON r.form_code = p_form_code AND r.is_active
   WHERE s.id
$$;

-- ── 4. The reply options' facts ────────────────────────────────────────────
-- notice_reply_context as on live (20261008160000), with: the amount from the
-- notice's issues when the notice states none; the place from the client's
-- State; the payment clause from the DRC-03 linked to the notice; the officer
-- the reader found where "issued by" is only a State.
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
  v_due    date;
  v_total  numeric;
  v_sec    text;
  v_short  text;
  v_fy     text;
  v_period text;
  v_heads  text;
  v_parts  text[];
  v_list   text;
  v_contest text;
  v_accept text;
  v_annex  text;
  v_officer text;
  v_label  text;
  v_form   text;
  v_pay    text;
  r        record;
  i        int := 0;
BEGIN
  SELECT * INTO g FROM public.gst_notices WHERE id = p_notice_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clients WHERE id = g.client_id;
  SELECT * INTO v_rule FROM public.notice_form_rules WHERE form_code = g.form_code;
  SELECT * INTO v_set FROM public.notice_settings LIMIT 1;

  v_due := coalesce(g.extended_due_date, g.due_date, public.notice_computed_due(g.issue_date, g.case_id, g.form_code));
  -- 20261211130000: the notice's issues when it states no amount of its own.
  v_total := coalesce(nullif(g.demand_total, 0), nullif(g.amount_of_demand, 0),
                      (SELECT nullif(sum(i3.amount), 0) FROM public.notice_issues i3
                        WHERE i3.notice_id = p_notice_id AND i3.amount IS NOT NULL));

  -- The provision: the section read from the notice, else the form's own.
  v_sec := nullif(btrim(coalesce(g.section_of_law, '')), '');
  IF v_sec IS NOT NULL THEN
    v_short := 'section ' || public.reply_dehyphen(v_sec);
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

  -- The period and the financial year.
  v_fy := nullif(btrim(coalesce(g.financial_year, '')), '');
  -- A period inside one financial year (April to March) names it.
  IF v_fy IS NULL AND g.period_from IS NOT NULL AND g.period_to IS NOT NULL
     AND extract(year FROM (g.period_from - interval '3 months')) = extract(year FROM (g.period_to - interval '3 months')) THEN
    v_fy := extract(year FROM (g.period_from - interval '3 months'))::int || '/'
            || right((extract(year FROM (g.period_from - interval '3 months'))::int + 1)::text, 2);
  END IF;
  v_fy := public.reply_dehyphen(v_fy);
  v_period := CASE
    WHEN g.period_from IS NOT NULL AND g.period_to IS NOT NULL
      THEN 'the period from ' || public.reply_date_long(g.period_from) || ' to ' || public.reply_date_long(g.period_to)
    WHEN v_fy IS NOT NULL THEN 'the financial year ' || v_fy
    ELSE 'the period covered by the notice' END;

  -- Demand by component, summed over the heads: "tax of Rs. X, interest of Rs. Y and penalty of Rs. Z".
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

  -- Issues: a numbered list and the paragraphs for contesting or accepting each.
  v_list := ''; v_contest := ''; v_accept := '';
  FOR r IN
    SELECT i2.seq, i2.title, i2.amount, t.para_contest, t.para_accept
      FROM public.notice_issues i2
      LEFT JOIN public.reply_issue_types t ON t.code = i2.issue_code
     WHERE i2.notice_id = p_notice_id
     ORDER BY i2.seq, i2.created_at
  LOOP
    i := i + 1;
    -- (a), (b), (c) so the list never clashes with the reply's numbered paragraphs
    v_list := v_list || CASE WHEN i > 1 THEN E';\n' ELSE '' END
              || '(' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || ') ' || public.reply_title(r.title)
              || CASE WHEN coalesce(r.amount, 0) > 0 THEN ' amounting to ' || public.reply_inr(r.amount) ELSE '' END;
    v_contest := v_contest || CASE WHEN i > 1 THEN E'\n\n' ELSE '' END
              || 'Issue (' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || '): ' || public.reply_title(r.title)
              || CASE WHEN coalesce(r.amount, 0) > 0 THEN ' (' || public.reply_inr(r.amount) || ')' ELSE '' END || E'\n'
              || coalesce(r.para_contest,
                   'The noticee respectfully submits that the proposal on this issue is not sustainable on facts and in law. '
                   || '[Set out the facts, the reconciliation and the legal submissions on this issue.]');
    v_accept := v_accept || CASE WHEN i > 1 THEN E'\n\n' ELSE '' END
              || 'Issue (' || CASE WHEN i <= 26 THEN chr(96 + i) ELSE i::text END || '): ' || public.reply_title(r.title)
              || CASE WHEN coalesce(r.amount, 0) > 0 THEN ' (' || public.reply_inr(r.amount) || ')' ELSE '' END || E'\n'
              || coalesce(r.para_accept,
                   'The noticee accepts the liability on this issue and has discharged the same together with applicable '
                   || 'interest under section 50, as set out in this reply.');
  END LOOP;
  IF i > 0 THEN v_list := v_list || '.'; END IF;
  IF i = 0 THEN
    v_list := '(a) The matters set out in the notice.';
    v_contest := 'The noticee respectfully submits that the matters raised in the notice are not sustainable on facts and '
              || 'in law. [Set out the facts, the reconciliation and the legal submissions on each matter raised in the notice.]';
    v_accept := 'The noticee has examined the matters set out in the notice and accepts the liability proposed therein. '
              || '[Describe the liability accepted and how it has been computed.]';
  END IF;

  -- Annexures prepared for the notice (the evidence recipes).
  SELECT string_agg('Annexure ' || n || ': ' || public.reply_dehyphen(t), E'\n' ORDER BY n) INTO v_annex
    FROM (
      SELECT row_number() OVER (ORDER BY a.generated_at, a.recipe_key) AS n,
             public.reply_title(coalesce(nullif(btrim(a.title), ''), initcap(replace(a.recipe_key, '_', ' '))))
             || CASE WHEN a.financial_year IS NOT NULL AND coalesce(a.title, '') !~ '20[0-9]{2}'
                     THEN ' for the financial year ' || a.financial_year ELSE '' END AS t
        FROM public.reply_annexures a
       WHERE a.notice_id = p_notice_id AND a.is_current AND a.status IN ('ready', 'partial')
    ) x;

  -- 20261211130000: the DRC-03 payments linked to the notice (its ARN, the
  -- date paid or filed, and the amount recorded on the link or on the DRC-03).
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

  -- 20261211130000: where "issued by" is only the State, the officer the reader found.
  v_officer := nullif(btrim(regexp_replace(coalesce(
                 CASE WHEN public.notice_is_jurisdiction_name(g.issued_by) THEN g.read_fields #>> '{officer,value}' ELSE g.issued_by END,
                 ''), '^\s*the\s+', '', 'i')), '');
  v_label := nullif(btrim(regexp_replace(coalesce(v_rule.label, ''), '\s*\([^)]*\)\s*$', '')), '');
  v_form := public.reply_form_name(g.form_code);

  RETURN jsonb_build_object(
    'today_long', public.reply_date_long(public.ist_today()),
    'client_name', coalesce(nullif(btrim(c.name), ''), '[name of the taxpayer]'),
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
    'hearing_clause', CASE WHEN g.hearing_date IS NOT NULL
                           THEN 'The personal hearing in the matter is fixed on ' || public.reply_date_long(g.hearing_date) || '.'
                           ELSE '' END,
    'hearing_date_long', coalesce(public.reply_date_long(g.hearing_date), '[date of hearing]'),
    'issues_list', v_list,
    'issues_contest_paras', v_contest,
    'issues_accept_paras', v_accept,
    'annexure_list', coalesce(v_annex, '[List of documents enclosed]'),
    'payment_clause', coalesce(v_pay, 'through FORM GST DRC 03 vide ARN [ARN of FORM GST DRC 03] dated [date of payment]'),
    'place', coalesce(nullif(btrim(v_set.reply_place), ''), public.gstin_state_name(c.gstin), '[place]'),
    'signatory', coalesce(nullif(btrim(v_set.reply_signatory), ''), 'Authorised Signatory'));
END;
$function$;

-- A payment linked to a notice (or unlinked) prepares its reply options again.
DROP TRIGGER IF EXISTS trg_notice_payments_reply_options ON public.notice_payments;
CREATE TRIGGER trg_notice_payments_reply_options AFTER INSERT OR UPDATE OR DELETE ON public.notice_payments
  FOR EACH ROW EXECUTE FUNCTION public.notice_child_reply_options();

-- ── 5. The reader ──────────────────────────────────────────────────────────
-- Whether a reading is of another paper than the notice: a form code printed
-- on it that is not the notice's (a portal print pair excepted: a REG-31
-- intimation is listed as the show cause notice for cancellation), or a portal
-- reference (two letters, then thirteen digits or letters) that is neither the
-- notice's nor its case's. An office file number ("STO3/UNIT-93/...") or a
-- heading ("SHOW CAUSE NOTICE") is no evidence either way. NULL = same paper.
CREATE OR REPLACE FUNCTION public.notice_read_other_paper(p_notice_id uuid, p_checks jsonb)
RETURNS text
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH n AS (
    SELECT upper(btrim(coalesce(g.form_code, ''))) AS form, upper(btrim(coalesce(g.reference_number, ''))) AS ref,
           upper(btrim(coalesce(g.case_id, ''))) AS case_id,
           upper(btrim(coalesce(p_checks #>> '{form,found}', ''))) AS form_found,
           upper(regexp_replace(coalesce(p_checks #>> '{reference,found}', ''), '\s', '', 'g')) AS ref_found
      FROM public.gst_notices g WHERE g.id = p_notice_id
  )
  SELECT CASE
    WHEN n.form ~ '^[A-Z]{2,5}-[0-9]{1,2}[A-Z]?$' AND n.form_found ~ '^[A-Z]{2,5}-[0-9]{1,2}[A-Z]?$'
         AND n.form <> n.form_found
         AND (n.form, n.form_found) NOT IN (('REG-17', 'REG-31'))
      THEN 'form ' || n.form_found || ', not ' || n.form
    WHEN n.ref ~ '^[A-Z]{2}[0-9A-Z]{13}$' AND n.ref_found ~ '^[A-Z]{2}[0-9A-Z]{13}$'
         AND n.ref_found NOT IN (n.ref, n.case_id)
      THEN 'reference ' || n.ref_found || ', not ' || n.ref
  END
    FROM n
$$;

-- Whether a difference between the notice's value and the reader's is a conflict.
CREATE OR REPLACE FUNCTION public.notice_read_is_conflict(p_key text, p_current text, p_read text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_key
    WHEN 'financial_year' THEN public.notice_fy_key(p_current) IS DISTINCT FROM public.notice_fy_key(p_read)
    WHEN 'issued_by' THEN NOT public.notice_is_jurisdiction_name(p_current)
    WHEN 'period_from' THEN NOT (p_current = '2017-07-01' AND p_read ~ '^\d{4}-\d{2}-\d{2}$' AND p_read::date < '2017-07-01')
    ELSE true END
$$;

-- notice_apply_reading as on live (20261008100000), with: a financial year
-- compared by its key; a State (or "System Generated") in "issued by" no
-- conflict with the officer read, who is kept in read_fields.officer.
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
    IF cur IS NOT NULL THEN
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

-- notice_read_finish as on live (20261009100000), with: a reading of another
-- paper applies nothing (needs_review, the reading kept for display), whether
-- the reader said so (checks.document.ok false, notice-ai 1.9.0) or the form or
-- reference it found says so; a period
-- before 1 July 2017 starts on 1 July 2017, and one that ended before it is
-- not taken.
CREATE OR REPLACE FUNCTION public.notice_read_finish(p_extraction_id uuid, p_agent text, p_status text, p_result jsonb DEFAULT NULL::jsonb, p_usage jsonb DEFAULT NULL::jsonb, p_error text DEFAULT NULL::text, p_reason_class text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_x       public.notice_extractions;
  v_s       public.ai_settings;
  v_cost    numeric;
  v_fields  jsonb := '{}'::jsonb;
  v_res     jsonb := jsonb_build_object('applied', '[]'::jsonb, 'conflicts', '{}'::jsonb);
  v_outcome text;
  v_issues  jsonb;
  v_withheld boolean := false;
  v_iss_sum numeric;
  v_cur_sum numeric;
  v_touched boolean;
  v_added   int := 0;
  v_other   text;
  v_why     text;
  k         text;
  f         jsonb;
  e         jsonb;
  n         int := 0;
BEGIN
  SELECT * INTO v_x FROM public.notice_extractions WHERE id = p_extraction_id FOR UPDATE;
  IF v_x.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  IF v_x.status <> 'running' OR v_x.agent_id IS DISTINCT FROM p_agent THEN
    RETURN jsonb_build_object('error', 'not_yours');
  END IF;
  SELECT * INTO v_s FROM public.ai_settings WHERE id;

  -- One audit row per API call that was made.
  IF p_usage IS NOT NULL AND p_usage ? 'input_tokens' THEN
    v_cost := round((coalesce((p_usage ->> 'input_tokens')::numeric, 0) * v_s.price_in_per_mtok
                   + coalesce((p_usage ->> 'output_tokens')::numeric, 0) * v_s.price_out_per_mtok) / 1000000, 4);
    INSERT INTO public.ai_audit_log (purpose, notice_id, client_id, extraction_id, model, input_tokens, output_tokens, cost_usd,
                                     document_sha256, request_id, duration_ms, status, error, agent_id, requested_by_name)
    VALUES ('notice_read', v_x.notice_id, v_x.client_id, v_x.id, coalesce(p_result ->> 'model', p_usage ->> 'model', v_s.model),
            (p_usage ->> 'input_tokens')::int, (p_usage ->> 'output_tokens')::int, v_cost,
            p_result ->> 'document_sha256', p_usage ->> 'request_id', (p_usage ->> 'duration_ms')::int,
            CASE WHEN p_usage ->> 'status' IN ('ok', 'refused', 'error') THEN p_usage ->> 'status' ELSE 'ok' END,
            left(p_error, 500), p_agent, v_x.requested_by_name);
  END IF;

  IF p_status = 'retry' THEN
    IF v_x.attempts >= 3 THEN
      UPDATE public.notice_extractions SET status = 'failed', error = left(p_error, 1000), reason_class = coalesce(p_reason_class, 'error'),
             finished_at = now(), usage = coalesce(p_usage, usage)
       WHERE id = v_x.id;
      RETURN jsonb_build_object('status', 'failed');
    END IF;
    UPDATE public.notice_extractions SET status = 'queued', agent_id = NULL, claimed_at = NULL,
           not_before = now() + make_interval(mins => 5 * power(2, greatest(v_x.attempts - 1, 0))::int),
           error = left(p_error, 1000), reason_class = p_reason_class
     WHERE id = v_x.id;
    RETURN jsonb_build_object('status', 'queued');
  ELSIF p_status IN ('failed', 'cancelled') THEN
    UPDATE public.notice_extractions SET status = p_status, error = left(p_error, 1000), reason_class = p_reason_class,
           finished_at = now(), usage = coalesce(p_usage, usage),
           document_sha256 = coalesce(p_result ->> 'document_sha256', document_sha256)
     WHERE id = v_x.id;
    RETURN jsonb_build_object('status', p_status);
  ELSIF p_status IS DISTINCT FROM 'done' THEN
    RAISE EXCEPTION 'notice_read_finish: unknown status %', p_status USING ERRCODE = '22023';
  END IF;

  UPDATE public.notice_extractions SET
    status = 'done', finished_at = now(), model = coalesce(p_result ->> 'model', v_s.model),
    usage = coalesce(p_usage, '{}'::jsonb) || jsonb_build_object('cost_usd', v_cost),
    fields = p_result -> 'fields', issues = p_result -> 'issues', checks = p_result -> 'checks', detail = p_result -> 'detail',
    pages = (p_result ->> 'pages')::int, text_layer = (p_result ->> 'text_layer')::boolean,
    document_sha256 = p_result ->> 'document_sha256', error = NULL, reason_class = NULL
  WHERE id = v_x.id;

  -- Earlier AI readings of this notice give way to this one.
  UPDATE public.notice_extractions SET status = 'superseded'
   WHERE notice_id = v_x.notice_id AND source = 'ai' AND status = 'done' AND id <> v_x.id;

  -- A notice addressed to another GSTIN is never applied.
  IF (p_result #>> '{checks,gstin,ok}') = 'false' THEN
    UPDATE public.notice_extractions SET outcome = 'gstin_mismatch' WHERE id = v_x.id;
    PERFORM public.notice_log_event(v_x.notice_id, 'read_by_ai', NULL,
      jsonb_build_object('outcome', 'gstin_mismatch', 'extraction_id', v_x.id), NULL, 'Notice reader');
    RETURN jsonb_build_object('status', 'done', 'outcome', 'gstin_mismatch');
  END IF;

  -- 20261211130000: nor is a reading of another paper: one the reader itself
  -- found to be another document (checks.document, notice-ai 1.9.0: another
  -- reference or form printed on it), or one whose form code or portal
  -- reference printed on it is not the notice's (notice_read_other_paper). A
  -- person looks at it; the reading stays for display. One event either way.
  v_why := CASE WHEN (p_result #>> '{checks,document,ok}') = 'false'
                THEN coalesce(nullif(p_result #>> '{checks,document,why}', ''), 'other_document') END;
  v_other := public.notice_read_other_paper(v_x.notice_id, p_result -> 'checks');
  IF v_why IS NOT NULL OR v_other IS NOT NULL THEN
    UPDATE public.notice_extractions
       SET outcome = 'needs_review',
           checks = coalesce(checks, '{}'::jsonb)
                    || jsonb_build_object('other_paper', coalesce(v_other, replace(v_why, '_', ' ')))
     WHERE id = v_x.id;
    PERFORM public.notice_log_event(v_x.notice_id, 'read_by_ai', NULL,
      jsonb_strip_nulls(jsonb_build_object('outcome', 'needs_review', 'why', v_why, 'other_paper', v_other, 'extraction_id', v_x.id)),
      NULL, 'Notice reader');
    RETURN jsonb_strip_nulls(jsonb_build_object('status', 'done', 'outcome', 'needs_review', 'why', coalesce(v_why, 'other_paper'),
                                                'other_paper', v_other));
  END IF;

  -- Only fields whose quote was found on the page (demand: amounts that add up).
  FOR k, f IN SELECT * FROM jsonb_each(coalesce(p_result -> 'fields', '{}'::jsonb)) LOOP
    CONTINUE WHEN NOT coalesce((f ->> 'quote_ok')::boolean, false);
    IF k = 'demand' AND (p_result #>> '{checks,sums,ok}') = 'false' THEN CONTINUE; END IF;
    IF k = 'officer' THEN v_fields := v_fields || jsonb_build_object('issued_by', f -> 'value');
    ELSIF k IN ('section_of_law', 'financial_year', 'period_from', 'period_to', 'din', 'demand', 'due_date',
                'hearing_date', 'hearing_note') THEN
      v_fields := v_fields || jsonb_build_object(k, f -> 'value');
    END IF;
  END LOOP;
  -- 20261211130000: GST began on 1 July 2017.
  IF (v_fields ->> 'period_to') ~ '^\d{4}-\d{2}-\d{2}' AND (v_fields ->> 'period_to')::date < '2017-07-01' THEN
    v_fields := v_fields - 'period_to' - 'period_from';
  ELSIF (v_fields ->> 'period_from') ~ '^\d{4}-\d{2}-\d{2}' AND (v_fields ->> 'period_from')::date < '2017-07-01' THEN
    v_fields := v_fields || jsonb_build_object('period_from', '2017-07-01');
  END IF;
  IF v_fields ? 'demand' THEN
    v_fields := v_fields || jsonb_build_object('amount_of_demand', public.reply_demand_total(v_fields -> 'demand'));
  END IF;
  v_res := public.notice_apply_reading(v_x.notice_id, v_x.id, 'ai', v_fields, false);

  -- Issues: added when the notice has none, or only untouched portal/form
  -- issues that this reading's issues add up to (within ₹1), which they replace.
  v_issues := CASE WHEN jsonb_typeof(p_result -> 'issues') = 'array' THEN p_result -> 'issues' ELSE '[]'::jsonb END;
  -- All or nothing: one issue whose quote does not check out, or issues the reader
  -- held back (detail.issues_withheld), leave the list to a person; a partial list
  -- would read as the whole notice.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_issues) e3 WHERE e3 ->> 'quote_ok' = 'false') THEN
    v_withheld := true;
    v_issues := '[]'::jsonb;
  END IF;
  v_withheld := v_withheld OR coalesce(jsonb_typeof(p_result -> 'detail' -> 'issues_withheld') = 'array'
                                       AND jsonb_array_length(p_result -> 'detail' -> 'issues_withheld') > 0, false);
  IF jsonb_array_length(v_issues) > 0 THEN
    SELECT coalesce(sum(coalesce((e2 ->> 'amount')::numeric, public.reply_demand_total(e2 -> 'demand'))), 0)
      INTO v_iss_sum FROM jsonb_array_elements(v_issues) e2;
    SELECT coalesce(sum(i.amount), 0),
           bool_or(i.source = 'manual' OR i.source = 'extracted' OR i.explained_amount > 0 OR i.status <> 'open' OR i.updated_by_name IS NOT NULL)
      INTO v_cur_sum, v_touched
      FROM public.notice_issues i WHERE i.notice_id = v_x.notice_id;
    IF NOT coalesce(v_touched, false) AND (v_cur_sum = 0 OR abs(v_cur_sum - v_iss_sum) <= 1) THEN
      DELETE FROM public.notice_issues i WHERE i.notice_id = v_x.notice_id AND i.source IN ('portal', 'form');
      FOR e IN SELECT * FROM jsonb_array_elements(v_issues) LOOP
        n := n + 1;
        INSERT INTO public.notice_issues (notice_id, seq, title, detail, amount, status, source, issue_code,
                                          period_from, period_to, demand, page, quote, verified, extraction_id, created_by_name)
        VALUES (v_x.notice_id, n, coalesce(nullif(btrim(e ->> 'title'), ''), 'Issue ' || n), left(e ->> 'detail', 2000),
                greatest(coalesce((e ->> 'amount')::numeric, public.reply_demand_total(e -> 'demand'), 0), 0),
                'open', 'extracted',
                CASE WHEN EXISTS (SELECT 1 FROM public.reply_issue_types t WHERE t.code = e ->> 'issue_code') THEN e ->> 'issue_code' ELSE 'OTHER' END,
                (e ->> 'period_from')::date, (e ->> 'period_to')::date, e -> 'demand', (e ->> 'page')::int, left(e ->> 'quote', 500),
                false, v_x.id, 'Notice reader');
        v_added := v_added + 1;
      END LOOP;
    END IF;
  END IF;

  v_outcome := CASE
    WHEN v_withheld OR (jsonb_array_length(v_issues) > 0 AND v_added = 0) THEN 'needs_review'
    WHEN v_res -> 'conflicts' <> '{}'::jsonb THEN 'conflict'
    WHEN jsonb_array_length(v_res -> 'applied') > 0 OR v_added > 0 THEN 'applied'
    ELSE 'nothing_new' END;
  UPDATE public.notice_extractions
     SET outcome = v_outcome,
         checks = coalesce(checks, '{}'::jsonb) || jsonb_build_object('conflicts', v_res -> 'conflicts', 'issues_added', v_added)
   WHERE id = v_x.id;
  PERFORM public.notice_log_event(v_x.notice_id, 'read_by_ai', NULL,
    jsonb_build_object('outcome', v_outcome, 'applied', v_res -> 'applied', 'issues_added', v_added, 'extraction_id', v_x.id),
    NULL, 'Notice reader');
  RETURN jsonb_build_object('status', 'done', 'outcome', v_outcome, 'applied', v_res -> 'applied',
                            'conflicts', v_res -> 'conflicts', 'issues_added', v_added);
END;
$function$;
GRANT EXECUTE ON FUNCTION public.notice_read_finish(uuid, text, text, jsonb, jsonb, text, text) TO anon, authenticated, service_role;

-- ai_jobs_reap as on live (20261009100000), with: a job re-queued after the
-- Edge Function's limit stopped it is marked reason_class 'worker_limit' (not
-- only one failed for good), so the next try (ai_claim_next's last_reason)
-- reads fewer pages (notice-ai runner.ts textPlan).
CREATE OR REPLACE FUNCTION public.ai_jobs_reap()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_n int := 0;
  v_m int := 0;
BEGIN
  WITH r AS (
    UPDATE public.notice_extractions
       SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
           reason_class = 'worker_limit',
           error = CASE WHEN attempts >= 3 THEN 'The reading was stopped three times before it finished (the Edge Function''s time limit). Raise "Seconds per run" in Settings if the plan allows, or read it again.' ELSE error END,
           finished_at = CASE WHEN attempts >= 3 THEN now() END,
           agent_id = NULL, claimed_at = NULL
     WHERE source = 'ai' AND status = 'running' AND agent_id LIKE 'edge%' AND claimed_at < now() - interval '12 minutes'
    RETURNING 1)
  SELECT count(*)::int INTO v_n FROM r;
  WITH r AS (
    UPDATE public.ai_documents
       SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
           reason_class = 'worker_limit',
           error = CASE WHEN attempts >= 3 THEN 'The reading was stopped three times before it finished (the Edge Function''s time limit).' ELSE error END,
           finished_at = CASE WHEN attempts >= 3 THEN now() END,
           agent_id = NULL, claimed_at = NULL
     WHERE status = 'running' AND claimed_at < now() - interval '12 minutes'
    RETURNING 1)
  SELECT count(*)::int INTO v_m FROM r;
  RETURN v_n + v_m;
END;
$function$;
REVOKE ALL ON FUNCTION public.ai_jobs_reap() FROM PUBLIC, anon, authenticated;

-- ai_claim_next as on live (20261013110000), with: the claim says why the
-- earlier try ended ('last_reason', the job's reason_class), so a try after one
-- the Edge Function's limit stopped reads fewer pages (notice-ai 1.9.0).
CREATE OR REPLACE FUNCTION public.ai_claim_next(p_agent text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_s    public.ai_settings;
  v_x    public.notice_extractions;
  v_d    public.ai_documents;
  v_why  text;
  v_g    record;
  v_np   int;
  v_dp   int;
  v_kind text;
  i      int := 0;
BEGIN
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  IF NOT coalesce(v_s.read_enabled, false) THEN RETURN jsonb_build_object('idle', 'off'); END IF;
  IF coalesce(v_s.runner, 'edge') <> 'edge' THEN RETURN jsonb_build_object('idle', 'runner'); END IF;
  PERFORM public.ai_jobs_reap();
  IF public.ai_spend_today_usd() >= v_s.daily_cap_usd THEN RETURN jsonb_build_object('capped', true); END IF;
  LOOP
    i := i + 1;
    EXIT WHEN i > 25;
    v_x := NULL;
    v_d := NULL;
    SELECT x.priority INTO v_np FROM public.notice_extractions x
     WHERE x.source = 'ai' AND x.status = 'queued' AND (x.not_before IS NULL OR x.not_before <= now())
     ORDER BY x.priority DESC LIMIT 1;
    SELECT d.priority INTO v_dp FROM public.ai_documents d
     WHERE v_s.read_documents AND d.status = 'queued' AND (d.not_before IS NULL OR d.not_before <= now())
       AND NOT (d.role = 'reply' AND d.case_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM public.notice_extractions x2 JOIN public.gst_notices g2 ON g2.id = x2.notice_id
              WHERE g2.client_id = d.client_id AND g2.case_id = d.case_id AND x2.source = 'ai' AND x2.status IN ('queued', 'running')))
     ORDER BY d.priority DESC LIMIT 1;
    IF v_np IS NULL AND v_dp IS NULL THEN RETURN NULL; END IF;
    v_kind := CASE WHEN v_np IS NOT NULL AND (v_dp IS NULL OR v_np >= v_dp) THEN 'notice' ELSE 'document' END;

    IF v_kind = 'notice' THEN
      SELECT x.* INTO v_x FROM public.notice_extractions x JOIN public.gst_notices g ON g.id = x.notice_id
       WHERE x.source = 'ai' AND x.status = 'queued' AND (x.not_before IS NULL OR x.not_before <= now())
       ORDER BY x.priority DESC, g.issue_date DESC NULLS LAST, x.created_at
       LIMIT 1
       FOR UPDATE OF x SKIP LOCKED;
      IF v_x.id IS NULL THEN RETURN NULL; END IF;
      v_why := public.ai_read_allowed(v_x.client_id);
      IF v_why IS NOT NULL THEN
        UPDATE public.notice_extractions SET status = 'cancelled', reason_class = v_why, finished_at = now() WHERE id = v_x.id;
        CONTINUE;
      END IF;
      UPDATE public.notice_extractions
         SET status = 'running', agent_id = p_agent, claimed_at = now(), attempts = attempts + 1
       WHERE id = v_x.id;
      SELECT g.form_code, g.reference_number, g.issue_date, c.gstin
        INTO v_g FROM public.gst_notices g JOIN public.clients c ON c.id = g.client_id WHERE g.id = v_x.notice_id;
      RETURN jsonb_build_object(
        'kind', 'notice',
        'extraction_id', v_x.id, 'notice_id', v_x.notice_id, 'client_id', v_x.client_id,
        'document_url', v_x.document_url, 'document_label', v_x.document_label,
        'form_code', v_g.form_code, 'reference_number', v_g.reference_number, 'issue_date', v_g.issue_date,
        'client_gstin', v_g.gstin, 'attempt', v_x.attempts + 1, 'last_reason', v_x.reason_class,
        'model', v_s.model, 'effort', v_s.effort, 'max_pages', v_s.max_pages,
        'price_in_per_mtok', v_s.price_in_per_mtok, 'price_out_per_mtok', v_s.price_out_per_mtok,
        'issue_codes', (SELECT jsonb_agg(jsonb_build_object('code', t.code, 'title', t.title) ORDER BY t.sort)
                          FROM public.reply_issue_types t WHERE t.is_active));
    END IF;

    SELECT d.* INTO v_d FROM public.ai_documents d
     WHERE d.status = 'queued' AND (d.not_before IS NULL OR d.not_before <= now())
       AND NOT (d.role = 'reply' AND d.case_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM public.notice_extractions x2 JOIN public.gst_notices g2 ON g2.id = x2.notice_id
              WHERE g2.client_id = d.client_id AND g2.case_id = d.case_id AND x2.source = 'ai' AND x2.status IN ('queued', 'running')))
     ORDER BY d.priority DESC, d.sort_date DESC NULLS LAST, d.created_at
     LIMIT 1
     FOR UPDATE SKIP LOCKED;
    IF v_d.id IS NULL THEN RETURN NULL; END IF;
    v_why := public.ai_read_allowed(v_d.client_id);
    IF v_why IS NOT NULL THEN
      UPDATE public.ai_documents SET status = 'cancelled', reason_class = v_why, finished_at = now() WHERE id = v_d.id;
      CONTINUE;
    END IF;
    UPDATE public.ai_documents
       SET status = 'running', agent_id = p_agent, claimed_at = now(), attempts = attempts + 1
     WHERE id = v_d.id;
    SELECT g.form_code, g.reference_number, g.issue_date, g.financial_year, c.gstin
      INTO v_g FROM public.clients c LEFT JOIN public.gst_notices g ON g.id = v_d.notice_id WHERE c.id = v_d.client_id;
    RETURN jsonb_build_object(
      'kind', 'document',
      'document_id', v_d.id, 'client_id', v_d.client_id, 'notice_id', v_d.notice_id, 'case_id', v_d.case_id,
      'source', v_d.source, 'role', v_d.role, 'folder_section', v_d.folder_section,
      'document_url', v_d.url, 'document_label', v_d.label, 'body', v_d.body, 'context', coalesce(v_d.context, '{}'::jsonb),
      'form_code', v_g.form_code, 'reference_number', v_g.reference_number, 'issue_date', v_g.issue_date,
      'financial_year', v_g.financial_year, 'client_gstin', v_g.gstin, 'attempt', v_d.attempts + 1,
      'last_reason', v_d.reason_class,
      'model', coalesce(nullif(v_s.doc_model, ''), v_s.model), 'effort', v_s.doc_effort, 'max_pages', v_s.doc_max_pages,
      'price_in_per_mtok', v_s.price_in_per_mtok, 'price_out_per_mtok', v_s.price_out_per_mtok,
      'issue_codes', (SELECT jsonb_agg(jsonb_build_object('code', t.code, 'title', t.title) ORDER BY t.sort)
                        FROM public.reply_issue_types t WHERE t.is_active),
      'case_paragraphs', CASE WHEN v_d.role = 'reply' THEN public.ai_case_paragraphs(v_d.client_id, v_d.case_id, v_d.notice_id) END);
  END LOOP;
  RETURN NULL;
END;
$function$;
GRANT EXECUTE ON FUNCTION public.ai_claim_next(text) TO anon, authenticated, service_role;

-- Readings on file, by the same rules (each step a no-op once done).
-- (a) A reading of another paper: needs review, and what it applied that a
--     person has not verified and that still stands as it was read is taken
--     off again (a reading only ever filled an empty field).
DO $$
DECLARE
  x record;
  kv record;
  v_other text;
  v_col text;
  v_now text;
  v_cols text[];
BEGIN
  FOR x IN
    SELECT e.id, e.notice_id, e.checks
      FROM public.notice_extractions e
     WHERE e.source = 'ai' AND e.status = 'done' AND e.outcome IN ('applied', 'conflict', 'needs_review', 'nothing_new')
       AND NOT (coalesce(e.checks, '{}'::jsonb) ? 'other_paper')
  LOOP
    v_other := public.notice_read_other_paper(x.notice_id, x.checks);
    CONTINUE WHEN v_other IS NULL;
    UPDATE public.notice_extractions
       SET outcome = 'needs_review', checks = coalesce(checks, '{}'::jsonb) || jsonb_build_object('other_paper', v_other)
     WHERE id = x.id;
    v_cols := '{}';
    FOR kv IN
      SELECT rf.key, rf.value FROM public.gst_notices g, jsonb_each(coalesce(g.read_fields, '{}'::jsonb)) rf
       WHERE g.id = x.notice_id AND rf.value ->> 'extraction_id' = x.id::text
         AND NOT coalesce((rf.value ->> 'verified')::boolean, false)
         AND rf.key IN ('section_of_law', 'financial_year', 'period_from', 'period_to', 'din', 'demand', 'due_date',
                        'hearing_date', 'hearing_note', 'issued_by', 'amount_of_demand', 'officer')
    LOOP
      IF kv.key = 'officer' THEN v_cols := v_cols || kv.key; CONTINUE; END IF;
      EXECUTE format('SELECT CASE WHEN %1$I IS NULL THEN NULL WHEN jsonb_typeof(to_jsonb(%1$I)) = ''string'' THEN %1$I::text ELSE to_jsonb(%1$I)::text END FROM public.gst_notices WHERE id = $1', kv.key)
        INTO v_now USING x.notice_id;
      IF v_now IS NOT DISTINCT FROM (CASE WHEN jsonb_typeof(kv.value -> 'value') = 'string' THEN kv.value ->> 'value' ELSE (kv.value -> 'value')::text END)
         OR (kv.key = 'amount_of_demand' AND v_now IS NOT NULL AND abs(v_now::numeric - (kv.value ->> 'value')::numeric) <= 1) THEN
        v_cols := v_cols || kv.key;
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(v_cols) = 0;
    UPDATE public.gst_notices g SET
      section_of_law   = CASE WHEN 'section_of_law' = ANY (v_cols) THEN NULL ELSE g.section_of_law END,
      financial_year   = CASE WHEN 'financial_year' = ANY (v_cols) THEN NULL ELSE g.financial_year END,
      period_from      = CASE WHEN 'period_from' = ANY (v_cols) THEN NULL ELSE g.period_from END,
      period_to        = CASE WHEN 'period_to' = ANY (v_cols) THEN NULL ELSE g.period_to END,
      din              = CASE WHEN 'din' = ANY (v_cols) THEN NULL ELSE g.din END,
      demand           = CASE WHEN 'demand' = ANY (v_cols) THEN NULL ELSE g.demand END,
      demand_total     = CASE WHEN 'demand' = ANY (v_cols) THEN NULL ELSE g.demand_total END,
      due_date         = CASE WHEN 'due_date' = ANY (v_cols) THEN NULL ELSE g.due_date END,
      due_date_source  = CASE WHEN 'due_date' = ANY (v_cols) THEN NULL ELSE g.due_date_source END,
      hearing_date     = CASE WHEN 'hearing_date' = ANY (v_cols) THEN NULL ELSE g.hearing_date END,
      hearing_note     = CASE WHEN 'hearing_note' = ANY (v_cols) THEN NULL ELSE g.hearing_note END,
      issued_by        = CASE WHEN 'issued_by' = ANY (v_cols) THEN NULL ELSE g.issued_by END,
      amount_of_demand = CASE WHEN 'amount_of_demand' = ANY (v_cols) THEN NULL ELSE g.amount_of_demand END,
      read_fields      = g.read_fields - v_cols
     WHERE g.id = x.notice_id;
  END LOOP;
END;
$$;

-- (b) Conflicts that are none by these rules (a State against an officer, the
--     same financial year written two ways, a period starting before GST)
--     leave the reading; the officer is kept beside the State.
UPDATE public.gst_notices g
   SET read_fields = coalesce(g.read_fields, '{}'::jsonb) || jsonb_build_object('officer', jsonb_build_object(
         'source', 'ai', 'extraction_id', e.id, 'value', e.checks #> '{conflicts,issued_by,read}', 'at', now(), 'verified', false))
  FROM public.notice_extractions e
 WHERE e.notice_id = g.id AND e.source = 'ai' AND e.status = 'done'
   AND e.checks #> '{conflicts,issued_by,read}' IS NOT NULL
   AND public.notice_is_jurisdiction_name(g.issued_by)
   AND NOT public.notice_is_jurisdiction_name(e.checks #>> '{conflicts,issued_by,read}')
   AND NOT (coalesce(g.read_fields, '{}'::jsonb) ? 'officer');

UPDATE public.notice_extractions e
   SET checks = jsonb_set(e.checks, '{conflicts}', x.kept),
       outcome = CASE WHEN x.kept <> '{}'::jsonb THEN 'conflict'
                      WHEN EXISTS (SELECT 1 FROM public.gst_notices g, jsonb_each(coalesce(g.read_fields, '{}'::jsonb)) rf
                                    WHERE g.id = e.notice_id AND rf.value ->> 'extraction_id' = e.id::text)
                           OR coalesce((e.checks ->> 'issues_added')::int, 0) > 0 THEN 'applied'
                      ELSE 'nothing_new' END
  FROM (
    SELECT e2.id, coalesce(jsonb_object_agg(c.key, c.value) FILTER (
             WHERE public.notice_read_is_conflict(c.key, c.value ->> 'current',
                     CASE WHEN jsonb_typeof(c.value -> 'read') = 'string' THEN c.value ->> 'read' ELSE (c.value -> 'read')::text END)),
             '{}'::jsonb) AS kept, count(*) AS had
      FROM public.notice_extractions e2, jsonb_each(e2.checks -> 'conflicts') c
     WHERE e2.source = 'ai' AND e2.status = 'done' AND e2.outcome = 'conflict'
       AND jsonb_typeof(e2.checks -> 'conflicts') = 'object'
     GROUP BY e2.id
  ) x
 WHERE e.id = x.id AND (SELECT count(*) FROM jsonb_object_keys(x.kept)) < x.had;

-- ── 6. Readings queued again ───────────────────────────────────────────────
-- Documents failed as whole scans: the Claude API key path (notice-ai 1.8.0)
-- reads a scan's pages natively, so they are read now (the block left
-- commented at the end of 20261211120000). A second run finds none failed.
UPDATE public.ai_documents
   SET status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL,
       finished_at = NULL, agent_id = NULL, claimed_at = NULL
 WHERE status = 'failed' AND reason_class = 'needs_vision' AND source <> 'workspace';

-- Notice readings the API refused as "compiled grammar is too large" (the
-- answer schema), read again by the redeployed notice-ai: only the latest
-- reading of a notice, and only where none is queued or running.
UPDATE public.notice_extractions x
   SET status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL,
       finished_at = NULL, agent_id = NULL, claimed_at = NULL
 WHERE x.source = 'ai' AND x.status = 'failed' AND x.error ILIKE '%compiled grammar is too large%'
   AND NOT EXISTS (SELECT 1 FROM public.notice_extractions y
                    WHERE y.notice_id = x.notice_id AND y.source = 'ai' AND y.id <> x.id
                      AND (y.status IN ('queued', 'running') OR y.created_at > x.created_at))
   AND EXISTS (SELECT 1 FROM public.gst_notices g WHERE g.id = x.notice_id AND g.deleted_at IS NULL);

-- ── 7. Deleting an issue ───────────────────────────────────────────────────
-- The annexures of an issue kept their row with issue_id set to NULL (ON
-- DELETE SET NULL), which could collide with the notice's own annexure of the
-- same recipe in uq_reply_annexures_current and uq_reply_annexures_version and
-- refuse the delete. Now the issue's annexures leave the current set before it
-- goes and keep its id (no foreign key: the id names an issue that was), so
-- their versions stay apart and the history stays readable. Not ON DELETE
-- CASCADE: the reader replaces portal and form issues with the issues it read,
-- and the evidence built on them would be lost.
ALTER TABLE public.reply_annexures DROP CONSTRAINT IF EXISTS reply_annexures_issue_id_fkey;
COMMENT ON COLUMN public.reply_annexures.issue_id IS
  'The notice issue the annexure is for; NULL for the whole notice. Kept when the issue is deleted (the annexure then leaves the current set); no foreign key (20261211130000).';

CREATE OR REPLACE FUNCTION public.notice_issues_retire_annexures()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.reply_annexures SET is_current = false WHERE issue_id = OLD.id AND is_current;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS trg_notice_issues_retire_annexures ON public.notice_issues;
CREATE TRIGGER trg_notice_issues_retire_annexures BEFORE DELETE ON public.notice_issues
  FOR EACH ROW EXECUTE FUNCTION public.notice_issues_retire_annexures();

-- ── Backfills (each a no-op on a second run) ───────────────────────────────
-- 2. The portal's replies, once now (the nightly sweep keeps it so).
DO $$
DECLARE v_prev text := coalesce(current_setting('app.actor_name', true), '');
BEGIN
  PERFORM set_config('app.actor_name', 'Closing sweep', true);
  PERFORM public.notices_fill_portal_replies(NULL);
  PERFORM set_config('app.actor_name', v_prev, true);
END;
$$;

-- 3. Clocks of the case notices that now have a reply period.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT g.id FROM public.gst_notices g
      JOIN public.notice_form_rules fr ON fr.form_code = g.form_code AND fr.is_active AND fr.reply_days IS NOT NULL
     WHERE g.deleted_at IS NULL AND g.case_id IS NOT NULL AND g.due_date IS NULL AND g.extended_due_date IS NULL
       AND NOT public.notice_is_closed(g.staff_status)
  LOOP
    PERFORM public.notice_clocks_refresh(r.id);
  END LOOP;
END;
$$;

-- 4. Reply options of open notices prepared again (only those whose facts
-- changed are rewritten: the options carry a hash of their inputs; drafts are
-- never touched).
SELECT public.notice_reply_options_refresh_open(NULL);

NOTIFY pgrst, 'reload schema';

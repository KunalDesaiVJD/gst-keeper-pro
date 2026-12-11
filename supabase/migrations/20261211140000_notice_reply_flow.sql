-- Notices: the reply's own road, from the first version to the reply filed
-- (11 December 2026, the audit of the Draft and Assistant tabs). §15 of
-- docs/REPLY_FACTORY_POSITIONS.md. Runs after 20261211130000 (its
-- notice_reply_context is the one redefined in section 7 here: any later
-- change to that function in 20261211130000 must be carried into this file).
-- Idempotent: columns and constraints are added only when missing, every
-- function is replaced in place, the backfill finds nothing to do on a second
-- run. Safe to run twice in the SQL editor.
--
--   1. A draft version is filed: notice_drafts.status 'filed' (with filed_at,
--      filed_by_name), and the notice names the version filed
--      (gst_notices.filed_draft_id, ON DELETE SET NULL).
--   2. A new version never silently sets aside a version with the partner or
--      approved: the insert is refused (notice_drafts_version_guard) unless
--      the person confirmed it, through notice_draft_new_version or
--      notice_reply_option_use (p_ack). A version taken back from review moves
--      the notice back to Draft; an approval set aside does too, and is
--      superseded (approved → superseded).
--   3. notice_reply_log: logs the reply filed with the version filed: the
--      approved one, or another with a reason; the reply date and reference,
--      the stage Filed.
--   4. An issue whose amount is lowered under its explained amount has the
--      explained amount brought down to it (the CHECK stays).
--   5. Stable annexure numbers: reply_annexures.annexure_no, given once per
--      notice in the order the annexures were first built, kept by every
--      later version of the same recipe and issue.
--   6. gst_notices.reply_facts_changed_at: when a fact a reply uses last
--      changed (the Draft tab's "Facts changed since vN").
--   7. The reply options' annexure list, by number ("Annexure N").
--   8. The assistant's context carries each annexure's number, heads and
--      lines; a filed version is read by the AI like one approved.

-- ── 1. Filed versions ──────────────────────────────────────────────────────
ALTER TABLE public.notice_drafts
  ADD COLUMN IF NOT EXISTS filed_at      timestamptz,
  ADD COLUMN IF NOT EXISTS filed_by_name text;
ALTER TABLE public.notice_drafts DROP CONSTRAINT IF EXISTS notice_drafts_status_check;
ALTER TABLE public.notice_drafts ADD CONSTRAINT notice_drafts_status_check
  CHECK (status IN ('draft', 'in_review', 'changes_requested', 'approved', 'superseded', 'filed'));
COMMENT ON COLUMN public.notice_drafts.status IS
  'draft → in_review → approved or changes_requested; superseded when a newer version replaced it; filed when it is the version filed on the portal (notice_reply_log).';

ALTER TABLE public.gst_notices ADD COLUMN IF NOT EXISTS filed_draft_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gst_notices_filed_draft_id_fkey') THEN
    ALTER TABLE public.gst_notices ADD CONSTRAINT gst_notices_filed_draft_id_fkey
      FOREIGN KEY (filed_draft_id) REFERENCES public.notice_drafts (id) ON DELETE SET NULL;
  END IF;
END $$;
COMMENT ON COLUMN public.gst_notices.filed_draft_id IS
  'The reply draft version filed on the portal (notice_reply_log); NULL when the reply was filed without a draft here.';

-- ── 2. New versions: confirmed, never silent ───────────────────────────────
-- The version a new one would set aside and needs a person's word for: one
-- with the partner (withdraw_review) or one approved (supersede_approved).
CREATE OR REPLACE FUNCTION public.notice_draft_ack_needed(p_notice_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object('needs', CASE d.status WHEN 'in_review' THEN 'withdraw_review' ELSE 'supersede_approved' END,
                            'version', d.version, 'status', d.status, 'draft_id', d.id)
    FROM public.notice_drafts d
   WHERE d.notice_id = p_notice_id AND d.status IN ('in_review', 'approved')
   ORDER BY d.version DESC LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.notice_drafts_version_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_need jsonb := public.notice_draft_ack_needed(NEW.notice_id);
  v_ack  text := coalesce(current_setting('gst.notice_draft_ack', true), '');
BEGIN
  IF v_need IS NOT NULL AND position(v_need ->> 'needs' IN v_ack) = 0 THEN
    RAISE EXCEPTION '%', CASE v_need ->> 'needs'
        WHEN 'withdraw_review' THEN format('Draft v%s is with the partner for review. Take it back from review before starting a new version.', v_need ->> 'version')
        ELSE format('Draft v%s is approved. Confirm that a new version sets that approval aside.', v_need ->> 'version') END
      USING ERRCODE = 'P0001', HINT = v_need ->> 'needs';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notice_drafts_version_guard ON public.notice_drafts;
CREATE TRIGGER trg_notice_drafts_version_guard BEFORE INSERT ON public.notice_drafts
  FOR EACH ROW EXECUTE FUNCTION public.notice_drafts_version_guard();

-- As 20261006121000, with: a new version supersedes an approved one too (never
-- a filed one); a version taken back from review or an approval set aside is
-- logged, and the notice moves back to Draft from Partner review; a version
-- filed is logged.
CREATE OR REPLACE FUNCTION public.notice_drafts_flow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id uuid := CASE WHEN TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'changes_requested') THEN NEW.reviewed_by ELSE NEW.author_id END;
  v_actor    text := CASE WHEN TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'changes_requested') THEN NEW.reviewed_by_name
                          WHEN TG_OP = 'UPDATE' AND NEW.status = 'filed' THEN coalesce(NEW.filed_by_name, NEW.author_name)
                          ELSE NEW.author_name END;
  v_review   int;
  v_approved int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT max(version) FILTER (WHERE status = 'in_review'), max(version) FILTER (WHERE status = 'approved')
      INTO v_review, v_approved
      FROM public.notice_drafts WHERE notice_id = NEW.notice_id AND id <> NEW.id;
    -- A new version supersedes the earlier open ones, and an approved one (confirmed by the person).
    UPDATE public.notice_drafts SET status = 'superseded'
     WHERE notice_id = NEW.notice_id AND id <> NEW.id AND status IN ('draft', 'changes_requested', 'in_review', 'approved');
    PERFORM public.notice_log_event(NEW.notice_id, 'draft_saved', NULL,
      jsonb_build_object('version', NEW.version), v_actor_id, v_actor);
    IF v_review IS NOT NULL THEN
      PERFORM public.notice_log_event(NEW.notice_id, 'draft_review_withdrawn', jsonb_build_object('version', v_review),
        jsonb_build_object('version', NEW.version), v_actor_id, v_actor);
    END IF;
    IF v_approved IS NOT NULL THEN
      PERFORM public.notice_log_event(NEW.notice_id, 'draft_approval_set_aside', jsonb_build_object('version', v_approved),
        jsonb_build_object('version', NEW.version), v_actor_id, v_actor);
    END IF;
    IF NEW.status = 'draft' THEN
      UPDATE public.gst_notices g
         SET stage = 'draft', edited_by_id = v_actor_id, edited_by_name = coalesce(v_actor, 'Staff'), edited_at = clock_timestamp()
       WHERE g.id = NEW.notice_id
         AND (g.stage IN ('new', 'triaged', 'evidence', 'waiting_client')
              OR (g.stage = 'partner_review' AND (v_review IS NOT NULL OR v_approved IS NOT NULL)));
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'superseded' THEN
    PERFORM public.notice_log_event(NEW.notice_id,
      CASE NEW.status WHEN 'in_review' THEN 'draft_sent_for_review'
                      WHEN 'approved' THEN 'draft_approved'
                      WHEN 'changes_requested' THEN 'draft_changes_requested'
                      WHEN 'filed' THEN 'draft_filed'
                      ELSE 'draft_saved' END,
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('version', NEW.version, 'status', NEW.status, 'note', NEW.review_note),
      v_actor_id, v_actor);
    IF NEW.status = 'in_review' THEN
      PERFORM public.notice_move_stage(NEW.notice_id, 'partner_review', v_actor_id, v_actor);
    ELSIF NEW.status = 'changes_requested' THEN
      PERFORM public.notice_move_stage(NEW.notice_id, 'draft', v_actor_id, v_actor);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_notice_drafts_flow ON public.notice_drafts;
CREATE TRIGGER trg_notice_drafts_flow AFTER INSERT OR UPDATE OF status ON public.notice_drafts
  FOR EACH ROW EXECUTE FUNCTION public.notice_drafts_flow();

-- The one door for a new version typed by a person (Edit as vN+1, Save as
-- vN+1, Use in draft): refused while another person's newer version came in
-- (p_expect_latest), and while a version is with the partner or approved
-- until the person confirms (p_ack 'withdraw_review' / 'supersede_approved').
-- Runs as the caller, so the table's policies (client allotment) apply.
CREATE OR REPLACE FUNCTION public.notice_draft_new_version(
  p_notice_id uuid, p_body text, p_expect_latest uuid DEFAULT NULL, p_ack text DEFAULT NULL,
  p_author_id uuid DEFAULT NULL, p_author_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_latest public.notice_drafts;
  v_need   jsonb;
  v_id     uuid;
  v_ver    int;
BEGIN
  PERFORM 1 FROM public.gst_notices WHERE id = p_notice_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  SELECT * INTO v_latest FROM public.notice_drafts WHERE notice_id = p_notice_id ORDER BY version DESC LIMIT 1;
  IF v_latest.id IS DISTINCT FROM p_expect_latest THEN
    RETURN jsonb_build_object('error', 'stale', 'version', v_latest.version, 'status', v_latest.status);
  END IF;
  v_need := public.notice_draft_ack_needed(p_notice_id);
  IF v_need IS NOT NULL AND position(v_need ->> 'needs' IN coalesce(p_ack, '')) = 0 THEN
    RETURN v_need;
  END IF;
  v_ver := coalesce(v_latest.version, 0) + 1;
  PERFORM set_config('gst.notice_draft_ack', coalesce(p_ack, ''), true);
  INSERT INTO public.notice_drafts (notice_id, version, body, status, author_id, author_name)
  VALUES (p_notice_id, v_ver, coalesce(p_body, ''), 'draft', p_author_id, nullif(btrim(p_author_name), ''))
  RETURNING id INTO v_id;
  PERFORM set_config('gst.notice_draft_ack', '', true);
  RETURN jsonb_build_object('draft_id', v_id, 'version', v_ver, 'set_aside', v_need);
END;
$$;
GRANT EXECUTE ON FUNCTION public.notice_draft_new_version(uuid, text, uuid, text, uuid, text) TO anon, authenticated, service_role;

-- As 20261008160000, with p_ack: an option starts a version only on the same
-- terms as any new version ({"needs": ...} until the person confirmed).
DROP FUNCTION IF EXISTS public.notice_reply_option_use(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.notice_reply_option_use(p_option_id uuid, p_author_id uuid DEFAULT NULL,
                                                          p_author_name text DEFAULT NULL, p_ack text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o       public.notice_reply_options;
  v_t     public.reply_templates;
  v_ctx   jsonb;
  v_body  text;
  v_ver   int;
  v_draft uuid;
  v_need  jsonb;
BEGIN
  SELECT * INTO o FROM public.notice_reply_options WHERE id = p_option_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'notice_reply_option_use: no such reply option' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.gst_notices WHERE id = o.notice_id FOR UPDATE;
  v_need := public.notice_draft_ack_needed(o.notice_id);
  IF v_need IS NOT NULL AND position(v_need ->> 'needs' IN coalesce(p_ack, '')) = 0 THEN
    RETURN v_need;
  END IF;
  SELECT * INTO v_t FROM public.reply_templates WHERE key = o.template_key;
  v_ctx := public.notice_reply_context(o.notice_id);
  v_body := CASE WHEN v_t.key IS NOT NULL THEN public.reply_render(v_t.body, v_ctx) ELSE o.body END;

  SELECT coalesce(max(version), 0) + 1 INTO v_ver FROM public.notice_drafts WHERE notice_id = o.notice_id;
  PERFORM set_config('gst.notice_draft_ack', coalesce(p_ack, ''), true);
  INSERT INTO public.notice_drafts (notice_id, version, body, status, author_id, author_name, source_option_id, source_template_key)
  VALUES (o.notice_id, v_ver, v_body, 'draft', p_author_id, p_author_name, o.id, o.template_key)
  RETURNING id INTO v_draft;
  PERFORM set_config('gst.notice_draft_ack', '', true);

  UPDATE public.notice_reply_options
     SET status = 'used', used_draft_id = v_draft, used_at = now(), used_by_name = p_author_name,
         body = v_body, inputs = v_ctx, template_version = coalesce(v_t.version, template_version),
         inputs_hash = md5(o.template_key || '|' || coalesce(v_t.version, o.template_version) || '|' || (v_ctx - 'today_long')::text),
         rendered_at = now()
   WHERE id = o.id;

  PERFORM public.notice_log_event(o.notice_id, 'reply_option_used', NULL,
    jsonb_build_object('template_key', o.template_key, 'title', o.title, 'version', v_ver), p_author_id, p_author_name);
  RETURN jsonb_build_object('draft_id', v_draft, 'version', v_ver, 'notice_id', o.notice_id, 'set_aside', v_need);
END;
$$;
GRANT EXECUTE ON FUNCTION public.notice_reply_option_use(uuid, uuid, text, text) TO anon, authenticated, service_role;

-- ── 3. The reply filed, with the version filed ─────────────────────────────
-- p_draft_id: the version filed. The approved one needs no word; any other
-- version, or none while the notice has drafts, needs p_reason
-- ({"needs": "reason"} until given). Sets that version Filed (a version filed
-- before for this notice is superseded), and the notice's reply date,
-- reference, ARN, stage Filed and filed_draft_id. Runs as the caller.
CREATE OR REPLACE FUNCTION public.notice_reply_log(
  p_notice_id uuid, p_date date, p_ref text DEFAULT NULL, p_arn text DEFAULT NULL, p_draft_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL, p_actor_id uuid DEFAULT NULL, p_actor_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  g        record;
  v_d      public.notice_drafts;
  v_appr   public.notice_drafts;
  v_any    boolean;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_arn    text := nullif(btrim(coalesce(p_arn, '')), '');
  v_actor  text := coalesce(nullif(btrim(p_actor_name), ''), 'Staff');
BEGIN
  IF p_date IS NULL THEN RAISE EXCEPTION 'notice_reply_log: the date filed is needed' USING ERRCODE = '22023'; END IF;
  SELECT n.id, n.client_id, n.filed_draft_id INTO g FROM public.gst_notices n WHERE n.id = p_notice_id AND n.deleted_at IS NULL FOR UPDATE;
  IF g.id IS NULL THEN RETURN jsonb_build_object('error', 'gone'); END IF;
  SELECT * INTO v_appr FROM public.notice_drafts WHERE notice_id = p_notice_id AND status = 'approved' ORDER BY version DESC LIMIT 1;
  SELECT EXISTS (SELECT 1 FROM public.notice_drafts WHERE notice_id = p_notice_id AND btrim(body) <> '') INTO v_any;
  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.notice_drafts WHERE id = p_draft_id AND notice_id = p_notice_id FOR UPDATE;
    IF v_d.id IS NULL THEN RETURN jsonb_build_object('error', 'no_such_draft'); END IF;
    IF v_d.status NOT IN ('approved', 'filed') AND v_reason IS NULL THEN
      RETURN jsonb_build_object('needs', 'reason', 'version', v_d.version, 'status', v_d.status, 'approved_version', v_appr.version);
    END IF;
  ELSIF v_any AND v_reason IS NULL THEN
    RETURN jsonb_build_object('needs', 'reason', 'version', NULL, 'approved_version', v_appr.version);
  END IF;

  -- A reply logged again with another version: the one filed before is set aside.
  IF g.filed_draft_id IS NOT NULL AND g.filed_draft_id IS DISTINCT FROM v_d.id THEN
    UPDATE public.notice_drafts SET status = 'superseded' WHERE id = g.filed_draft_id AND status = 'filed';
  END IF;
  IF v_d.id IS NOT NULL AND v_d.status <> 'filed' THEN
    UPDATE public.notice_drafts SET status = 'filed', filed_at = now(), filed_by_name = v_actor WHERE id = v_d.id;
  END IF;

  UPDATE public.gst_notices
     SET reply_date = p_date, reply_ref_number = nullif(btrim(coalesce(p_ref, '')), ''),
         submission_arn = coalesce(v_arn, submission_arn),
         submission_date = CASE WHEN v_arn IS NOT NULL THEN p_date ELSE submission_date END,
         stage = 'filed', filed_draft_id = v_d.id,
         edited_by_id = p_actor_id, edited_by_name = v_actor, edited_at = clock_timestamp()
   WHERE id = p_notice_id;

  INSERT INTO public.notice_events (notice_id, client_id, event_type, new_value, actor_id, actor_name, source, alert_processed_at)
  VALUES (p_notice_id, g.client_id, 'reply_filed_version',
          jsonb_build_object('version', v_d.version, 'draft_id', v_d.id, 'was', v_d.status, 'approved_version', v_appr.version,
                             'reason', v_reason, 'date', p_date, 'ref', nullif(btrim(coalesce(p_ref, '')), '')),
          p_actor_id, v_actor, 'staff', now());
  RETURN jsonb_build_object('ok', true, 'version', v_d.version, 'draft_id', v_d.id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.notice_reply_log(uuid, date, text, text, uuid, text, uuid, text) TO anon, authenticated, service_role;

-- ── 4. An issue's amount lowered under its explained amount ────────────────
-- The CHECK (explained_amount <= amount) stays: an explained amount typed over
-- the amount is still refused. An amount lowered while the explained amount is
-- left as it was brings the explained amount down to the new amount (logged
-- by the issue's own event), so the save does not fail.
CREATE OR REPLACE FUNCTION public.notice_issues_clamp_explained()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount AND NEW.explained_amount IS NOT DISTINCT FROM OLD.explained_amount
     AND NEW.amount >= 0 AND NEW.explained_amount > NEW.amount THEN
    NEW.explained_amount := NEW.amount;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notice_issues_clamp_explained ON public.notice_issues;
CREATE TRIGGER trg_notice_issues_clamp_explained BEFORE UPDATE OF amount ON public.notice_issues
  FOR EACH ROW EXECUTE FUNCTION public.notice_issues_clamp_explained();

-- ── 5. Stable annexure numbers ─────────────────────────────────────────────
ALTER TABLE public.reply_annexures ADD COLUMN IF NOT EXISTS annexure_no int;
COMMENT ON COLUMN public.reply_annexures.annexure_no IS
  'The annexure''s number in the reply ("Annexure N"): given once per notice, in the order its first ready or partial version was built, and kept by every later version of the same recipe and issue (a number left by an annexure that drops out is not reused).';
CREATE INDEX IF NOT EXISTS idx_reply_annexures_no ON public.reply_annexures (notice_id, annexure_no);

CREATE OR REPLACE FUNCTION public.reply_annexures_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  nil  constant uuid := '00000000-0000-0000-0000-000000000000';
  v_no int;
BEGIN
  IF NEW.annexure_no IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reply_annexures_no:' || NEW.notice_id::text, 0));
  SELECT max(a.annexure_no) INTO v_no FROM public.reply_annexures a
   WHERE a.notice_id = NEW.notice_id AND a.recipe_key = NEW.recipe_key
     AND coalesce(a.issue_id, nil) = coalesce(NEW.issue_id, nil) AND a.annexure_no IS NOT NULL;
  IF v_no IS NULL AND NEW.status IN ('ready', 'partial') THEN
    SELECT coalesce(max(a.annexure_no), 0) + 1 INTO v_no FROM public.reply_annexures a WHERE a.notice_id = NEW.notice_id;
  END IF;
  NEW.annexure_no := v_no;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_reply_annexures_number ON public.reply_annexures;
CREATE TRIGGER trg_reply_annexures_number BEFORE INSERT OR UPDATE OF status ON public.reply_annexures
  FOR EACH ROW EXECUTE FUNCTION public.reply_annexures_number();

-- Annexures on file: numbered by the first usable version of each recipe and
-- issue, after any number the notice already has (a no-op on a second run).
WITH grp AS (
  SELECT a.notice_id, a.recipe_key, coalesce(a.issue_id, '00000000-0000-0000-0000-000000000000'::uuid) AS ik,
         min(a.generated_at) FILTER (WHERE a.status IN ('ready', 'partial')) AS first_at
    FROM public.reply_annexures a
   GROUP BY 1, 2, 3
  HAVING bool_or(a.status IN ('ready', 'partial')) AND max(a.annexure_no) IS NULL
), base AS (
  SELECT a.notice_id, coalesce(max(a.annexure_no), 0) AS top FROM public.reply_annexures a GROUP BY 1
), num AS (
  SELECT g.notice_id, g.recipe_key, g.ik,
         b.top + row_number() OVER (PARTITION BY g.notice_id ORDER BY g.first_at, g.recipe_key, g.ik) AS no
    FROM grp g JOIN base b ON b.notice_id = g.notice_id
)
UPDATE public.reply_annexures a SET annexure_no = n.no
  FROM num n
 WHERE a.notice_id = n.notice_id AND a.recipe_key = n.recipe_key
   AND coalesce(a.issue_id, '00000000-0000-0000-0000-000000000000'::uuid) = n.ik AND a.annexure_no IS NULL;
-- Earlier versions of a numbered annexure carry its number too.
UPDATE public.reply_annexures a SET annexure_no = x.no
  FROM (SELECT notice_id, recipe_key, coalesce(issue_id, '00000000-0000-0000-0000-000000000000'::uuid) AS ik, max(annexure_no) AS no
          FROM public.reply_annexures GROUP BY 1, 2, 3 HAVING max(annexure_no) IS NOT NULL) x
 WHERE a.annexure_no IS NULL AND a.notice_id = x.notice_id AND a.recipe_key = x.recipe_key
   AND coalesce(a.issue_id, '00000000-0000-0000-0000-000000000000'::uuid) = x.ik;

-- ── 6. When a fact a reply uses last changed ───────────────────────────────
-- The notice's own facts (those the reply options are rendered from); the
-- Draft tab compares this, the issues' updated_at and the annexures'
-- generated_at with the version's created_at.
ALTER TABLE public.gst_notices ADD COLUMN IF NOT EXISTS reply_facts_changed_at timestamptz;
COMMENT ON COLUMN public.gst_notices.reply_facts_changed_at IS
  'When a fact a reply is written from (form, section, period, year, DIN, demand, dates, reference, officer) last changed; NULL before 11 December 2026.';
CREATE OR REPLACE FUNCTION public.gst_notices_reply_facts_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (NEW.form_code, NEW.section_of_law, NEW.period_from, NEW.period_to, NEW.financial_year, NEW.din, NEW.demand,
      NEW.demand_total, NEW.amount_of_demand, NEW.due_date, NEW.extended_due_date, NEW.hearing_date, NEW.issue_date,
      NEW.reference_number, NEW.issued_by)
     IS DISTINCT FROM
     (OLD.form_code, OLD.section_of_law, OLD.period_from, OLD.period_to, OLD.financial_year, OLD.din, OLD.demand,
      OLD.demand_total, OLD.amount_of_demand, OLD.due_date, OLD.extended_due_date, OLD.hearing_date, OLD.issue_date,
      OLD.reference_number, OLD.issued_by) THEN
    NEW.reply_facts_changed_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_gst_notices_reply_facts_stamp ON public.gst_notices;
CREATE TRIGGER trg_gst_notices_reply_facts_stamp BEFORE UPDATE ON public.gst_notices
  FOR EACH ROW EXECUTE FUNCTION public.gst_notices_reply_facts_stamp();

-- ── 7. The reply options' annexure list, by number ─────────────────────────
-- notice_reply_context as in 20261211130000, with only the annexure list
-- changed: "Annexure N" is the annexure's own number (annexure_no), in that
-- order.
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
  -- 20261211140000: each annexure keeps its number (reply_annexures.annexure_no,
  -- given once per notice when its first usable version is built), so a reply
  -- names the same "Annexure N" after every rebuild; listed in that order.
  SELECT string_agg('Annexure ' || n || ': ' || public.reply_dehyphen(t), E'\n' ORDER BY n) INTO v_annex
    FROM (
      SELECT coalesce(a.annexure_no, 1000 + row_number() OVER (ORDER BY a.generated_at, a.recipe_key)) AS n,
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

-- ── 8. The assistant's context, and filed versions read by the AI ──────────
-- ai_assist_begin as in 20261009100000, with only the annexures changed (and
-- the usable ones added to the documents): see the comment in the function.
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
BEGIN
  IF p_mode NOT IN ('draft', 'ask', 'improve') THEN
    RAISE EXCEPTION 'ai_assist_begin: unknown mode %', p_mode USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_s FROM public.ai_settings WHERE id;
  SELECT g.id, g.client_id, g.case_id, g.form_code, g.reference_number, g.issue_date, g.due_date, g.section_of_law,
         g.financial_year, g.period_from, g.period_to, g.amount_of_demand, g.description, g.issued_by, g.notice_type,
         g.staff_status, c.name AS client_name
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
                                                 ELSE x.detail -> 'issues_withheld' END)
    INTO v_xid, v_reading
    FROM public.notice_extractions x WHERE x.notice_id = p_notice_id AND x.source = 'ai' AND x.status = 'done'
   ORDER BY x.finished_at DESC NULLS LAST LIMIT 1;

  SELECT jsonb_agg(jsonb_build_object(
           'id', ni.id, 'seq', ni.seq, 'title', ni.title, 'detail', ni.detail, 'issue_code', ni.issue_code,
           'amount', ni.amount, 'explained_amount', ni.explained_amount, 'status', ni.status, 'position', ni.position,
           'quote', ni.quote,
           -- The paragraph as read: the issue's own entry when the reading made it, else
           -- the reading's issue with the same title or quote.
           'text', left(coalesce(
             CASE WHEN ni.extraction_id = v_xid AND ni.seq >= 1 THEN
               coalesce(nullif(v_reading #>> ARRAY['issues', (ni.seq - 1)::text, 'text'], ''),
                        v_reading #>> ARRAY['issues', (ni.seq - 1)::text, 'detail']) END,
             (SELECT coalesce(nullif(e ->> 'text', ''), e ->> 'detail')
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_reading -> 'issues') = 'array' THEN v_reading -> 'issues' ELSE '[]'::jsonb END) e
               WHERE (e ->> 'title') = ni.title OR (e ->> 'quote') = ni.quote LIMIT 1)), 2000))
           ORDER BY ni.seq)
    INTO v_issues FROM public.notice_issues ni WHERE ni.notice_id = p_notice_id;
  IF v_issues IS NULL AND jsonb_typeof(v_reading -> 'issues') = 'array' THEN
    SELECT jsonb_agg(jsonb_build_object('id', NULL, 'seq', e.n, 'title', e.i ->> 'title', 'detail', e.i ->> 'detail',
             'issue_code', e.i ->> 'issue_code', 'amount', (e.i ->> 'amount')::numeric, 'quote', e.i ->> 'quote',
             'text', left(coalesce(nullif(e.i ->> 'text', ''), e.i ->> 'detail'), 2000)) ORDER BY e.n)
      INTO v_issues FROM jsonb_array_elements(v_reading -> 'issues') WITH ORDINALITY e(i, n);
  END IF;
  IF p_issue_id IS NOT NULL THEN
    SELECT jsonb_agg(i) INTO v_issues FROM jsonb_array_elements(coalesce(v_issues, '[]'::jsonb)) i WHERE i ->> 'id' = p_issue_id::text;
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'label', d.label, 'role', d.role, 'doc_kind', d.doc_kind, 'title', d.title, 'date', coalesce(d.doc_date, d.sort_date),
           'summary', d.summary, 'outcome', d.outcome,
           'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', p ->> 'kind', 'para', p ->> 'para', 'text', left(p ->> 'text', 700)))
                            FROM (SELECT p FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.paragraphs) = 'array' THEN d.paragraphs ELSE '[]'::jsonb END) p
                                  LIMIT 12) pp),
           'key_facts', d.key_facts)
           ORDER BY public.ai_role_priority(d.role) DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST)
    INTO v_docs
    FROM (SELECT * FROM public.ai_documents d
           WHERE d.client_id = v_g.client_id AND d.status = 'done' AND d.source <> 'workspace'
             AND ((v_g.case_id IS NOT NULL AND d.case_id = v_g.case_id) OR d.notice_id = p_notice_id)
           ORDER BY public.ai_role_priority(d.role) DESC, coalesce(d.doc_date, d.sort_date) DESC NULLS LAST
           LIMIT 15) d;

  -- 20261211140000: each annexure with its stable number, its summary by head
  -- and its reconciliation lines (trimmed), so the assistant cites the figures
  -- as "Annexure N". The title carries the label too, and every usable
  -- annexure is also handed over as a document of the case (role evidence),
  -- the part of the context the runner prints in full.
  SELECT jsonb_agg(jsonb_build_object(
           'annexure_no', a.annexure_no,
           'label', CASE WHEN a.annexure_no IS NOT NULL THEN 'Annexure ' || a.annexure_no END,
           'title', CASE WHEN a.annexure_no IS NOT NULL THEN 'Annexure ' || a.annexure_no || ': ' ELSE '' END
                    || coalesce(nullif(btrim(a.title), ''), initcap(replace(a.recipe_key, '_', ' '))),
           'recipe_key', a.recipe_key, 'financial_year', a.financial_year, 'periods', a.periods, 'status', a.status,
           'explained_amount', a.explained_amount, 'to_pay_amount', a.to_pay_amount, 'note', a.note,
           'headline', left(a.summary ->> 'headline', 600),
           'computed_label', a.summary ->> 'computed_label',
           'notice_total', a.summary -> 'notice_total', 'computed_total', a.summary -> 'computed_total',
           'explained_total', a.summary -> 'explained_total', 'to_pay_total', a.summary -> 'to_pay_total',
           'heads', CASE WHEN jsonb_typeof(a.summary -> 'heads') = 'array' THEN a.summary -> 'heads' END,
           'lines', (SELECT jsonb_agg(l.v ORDER BY l.n) FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(a.summary -> 'lines') = 'array' THEN a.summary -> 'lines' ELSE '[]'::jsonb END)
                       WITH ORDINALITY l(v, n) WHERE l.n <= 15),
           'notes', (SELECT jsonb_agg(left(x.v #>> '{}', 400) ORDER BY x.n) FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(a.summary -> 'notes') = 'array' THEN a.summary -> 'notes' ELSE '[]'::jsonb END)
                       WITH ORDINALITY x(v, n) WHERE x.n <= 5))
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
                       1200),
           'paragraphs', (SELECT jsonb_agg(jsonb_build_object('kind', 'line', 'para', l.v ->> 'label',
                            'text', (SELECT string_agg(upper(k.key) || ' ' || public.reply_inr((k.value #>> '{}')::numeric), ', ' ORDER BY k.key)
                                       FROM jsonb_each(CASE WHEN jsonb_typeof(l.v -> 'values') = 'object' THEN l.v -> 'values' ELSE '{}'::jsonb END) k
                                      WHERE jsonb_typeof(k.value) = 'number')
                                    || coalesce(' (' || (l.v ->> 'note') || ')', '')) ORDER BY l.n)
                            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.summary -> 'lines') = 'array' THEN a.summary -> 'lines' ELSE '[]'::jsonb END)
                                 WITH ORDINALITY l(v, n) WHERE l.n <= 8))
           ORDER BY a.annexure_no)
    INTO v_ann_docs FROM public.reply_annexures a
   WHERE a.notice_id = p_notice_id AND a.is_current AND a.status IN ('ready', 'partial') AND a.annexure_no IS NOT NULL;
  v_docs := coalesce(v_docs, '[]'::jsonb) || coalesce(v_ann_docs, '[]'::jsonb);

  SELECT jsonb_build_object('version', d.version, 'status', d.status, 'body', left(d.body, 8000))
    INTO v_draft FROM public.notice_drafts d WHERE d.notice_id = p_notice_id ORDER BY d.version DESC LIMIT 1;

  -- Learned examples: per issue, or for the question / the text.
  IF p_mode = 'draft' THEN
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
      'notice', jsonb_build_object('form_code', v_g.form_code, 'reference_number', v_g.reference_number, 'issue_date', v_g.issue_date,
                  'due_date', v_g.due_date, 'section_of_law', v_g.section_of_law, 'financial_year', v_g.financial_year,
                  'period_from', v_g.period_from, 'period_to', v_g.period_to, 'amount_of_demand', v_g.amount_of_demand,
                  'description', v_g.description, 'issued_by', v_g.issued_by, 'notice_type', v_g.notice_type),
      'reading', v_reading - 'issues',
      'issues', coalesce(v_issues, '[]'::jsonb),
      'documents', coalesce(v_docs, '[]'::jsonb),
      'annexures', coalesce(v_ann, '[]'::jsonb),
      'draft', v_draft,
      'question', nullif(btrim(p_question), ''),
      'text', nullif(btrim(p_text), ''),
      'examples', v_examples)));
END;
$$;
GRANT EXECUTE ON FUNCTION public.ai_assist_begin(uuid, text, uuid, text, text, text) TO anon, authenticated, service_role;

-- As 20261009100000, with a filed version read like one approved.
CREATE OR REPLACE FUNCTION public.ai_documents_register_draft(p_notice_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_d    public.notice_drafts;
  v_g    record;
  v_auto boolean;
BEGIN
  SELECT * INTO v_d FROM public.notice_drafts d
   WHERE d.notice_id = p_notice_id AND d.status IN ('in_review', 'approved', 'filed') AND btrim(d.body) <> ''
   ORDER BY d.version DESC LIMIT 1;
  IF v_d.id IS NULL THEN RETURN false; END IF;
  SELECT g.client_id, g.case_id, g.issue_date, g.form_code INTO v_g FROM public.gst_notices g WHERE g.id = p_notice_id;
  IF v_g.client_id IS NULL OR public.notice_type_hidden(v_g.form_code) THEN RETURN false; END IF;
  SELECT s.learning_auto_include INTO v_auto FROM public.ai_settings s WHERE s.id;
  INSERT INTO public.ai_documents (client_id, notice_id, case_id, draft_id, source, source_ref, role, label, body,
                                   sort_date, priority, learning_included)
  VALUES (v_g.client_id, p_notice_id, v_g.case_id, v_d.id, 'draft', 'draft:' || p_notice_id, 'reply',
          'Reply draft v' || v_d.version, v_d.body, coalesce(v_d.updated_at::date, v_g.issue_date), 45, coalesce(v_auto, false))
  ON CONFLICT (source, source_ref) DO UPDATE
     SET draft_id = EXCLUDED.draft_id, label = EXCLUDED.label, body = EXCLUDED.body, sort_date = EXCLUDED.sort_date,
         status = 'queued', attempts = 0, not_before = NULL, error = NULL, reason_class = NULL, finished_at = NULL
   WHERE public.ai_documents.body IS DISTINCT FROM EXCLUDED.body AND public.ai_documents.status <> 'running';
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.ai_documents_register_draft(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notice_drafts_ai_register()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('in_review', 'approved', 'filed') THEN
    PERFORM public.ai_documents_register_draft(NEW.notice_id);
  END IF;
  RETURN NULL;
END;
$$;

NOTIFY pgrst, 'reload schema';

-- Annual Return (GSTR-9 / 9C): nobody edits a working under review (Kunal, 14 Dec 2026).
--
-- "When any GST manager reviews, no one can make any changes unless it is
-- given back to the respective person, and each stage shall have stricter
-- validation controls."
--
-- 1. Who may edit a working (annual_return_edit_refusal, read by the save
--    trigger annual_return_docs_guard and by the capital goods register):
--      not started / preparing   the GST team, as before (team prepare);
--      prepared / verified       NOBODY: it is with the verifier or the
--                                reviewer. The preparer, the verifier, the
--                                Firm Admin and every other user alike;
--      returned for changes      ONLY the person it was returned to (the
--                                allotted preparer or verifier; it follows a
--                                re-allotment), until they submit it again;
--      locked                    nobody, as before (unlock, then return it).
--    The one write let through while it is under review: the Table 17 /
--    books-vs-portal stamps on the self-validation sheet, which Verify and
--    Lock write just before they land, by someone who may sign that step,
--    the answers and the submission left as they were. Service-role jobs and
--    migrations are not held (gst_internal_call()).
-- 2. Review is claimed: "Start review" (action start_review) records who is
--    reviewing (review_started_*, review_step verify | lock). From then the
--    person who signed the step under review can no longer withdraw it; only
--    the reviewer's Return for changes gives it back.
-- 3. Return for changes (action send_back): a reason of at least 10
--    characters, given to a named person (returned_to_user_id / _name), logged
--    in the working's history. Duty return_annual_working (or the allotted
--    verifier at Prepared; at Verified the verifier or a holder of
--    withdraw_annual_verification, as 20261219200000 has it).
-- 4. Stricter checks at each step:
--      Mark prepared   after a return, only the person it went to, with a
--                      note of what they changed (10+ characters);
--                      self-validation as before;
--      Verify          not while returned to someone else; after a return to
--                      the verifier, a note of what changed; the working must
--                      have gone through the preparer's self-validation with
--                      nothing open (a working prepared before it is returned);
--      Review & lock   never while it is returned for changes (no override);
--                      the same self-validation check; an override reason of
--                      10+ characters;
--      Unlock          back to Verified, still frozen: the reviewer returns it
--                      to the person who must change it.
-- 5. No role is hard-coded: verify any working and review & lock =
--    review_lock_annual; withdraw another person's preparation = allot_annual;
--    withdraw another person's verification = withdraw_annual_verification;
--    return for changes = return_annual_working (new); lock past the
--    three-person rule = override_annual_signoff; unlock = unlock_sheets.
--    All ticked in Settings → User Control → Roles & Responsibilities.
--
-- Sits on top of 20261219200000 (18 Dec 2026, verified freeze): its trigger
-- annual_return_docs_verified_freeze and its verifier-only withdrawal stay;
-- this file redefines annual_return_signoff, capital_goods_year_locked and
-- set_annual_return_status with both sets of rules. Written 14 Dec 2026 as
-- 20261217140000, never applied under that name.
--
-- Keeps every rule of 20261124120000 (a reviewer-duty holder may verify their
-- own preparation with a reason) and 20261125100000 (self-validation at
-- Mark prepared). Safe to run twice. No row ids, no addresses.

SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.annual_return_periods
  ADD COLUMN IF NOT EXISTS review_started_by uuid,
  ADD COLUMN IF NOT EXISTS review_started_by_name text,
  ADD COLUMN IF NOT EXISTS review_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_step text,
  ADD COLUMN IF NOT EXISTS returned_by uuid,
  ADD COLUMN IF NOT EXISTS returned_to_user_id uuid,
  ADD COLUMN IF NOT EXISTS returned_to_name text;

ALTER TABLE public.annual_return_periods DROP CONSTRAINT IF EXISTS annual_return_periods_review_step_chk;
ALTER TABLE public.annual_return_periods
  ADD CONSTRAINT annual_return_periods_review_step_chk CHECK (review_step IS NULL OR review_step IN ('verify', 'lock'));

COMMENT ON COLUMN public.annual_return_periods.review_step IS
  'Review in progress: verify (of a prepared working) or lock (of a verified one); NULL = nobody has started. Set by start_review, cleared by every later sign-off.';
COMMENT ON COLUMN public.annual_return_periods.returned_to_user_id IS
  'The person a working was returned to for changes (only they edit it until they submit it again).';

-- ---------------------------------------------------------------------------
-- 2. The duty (also in src/lib/duties/catalog.ts)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('return_annual_working', 'annual', 'Return annual workings for changes', 'sensitive', 'module_annual_return', 'Return a GSTR-9 / 9C working under review to its preparer or verifier for changes; only that person can edit it until they submit it again', 445)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once for the levels that held it before (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES ('firm_admin', 'return_annual_working'), ('gst_manager', 'return_annual_working'))
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now() WHERE key = 'return_annual_working' AND seeded_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Who may edit a working now (NULL = this person may)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_edit_refusal(p_client_id uuid, p_financial_year text, p_actor uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p public.annual_return_periods%ROWTYPE;
  v_target uuid;
  v_name text;
BEGIN
  SELECT * INTO v_p FROM public.annual_return_periods
   WHERE client_id = p_client_id AND financial_year = p_financial_year;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_p.status = 'locked' THEN
    RETURN 'ANNUAL_RETURN_LOCKED: FY ' || p_financial_year || ' is locked for this client. Unlock it before editing.';
  END IF;
  IF public.gst_internal_call() THEN
    RETURN NULL;
  END IF;
  IF v_p.returned_at IS NOT NULL THEN
    IF v_p.returned_to = 'verifier' THEN
      v_target := COALESCE(v_p.verifier_id, v_p.returned_to_user_id);
      v_name := COALESCE(v_p.verifier_name, v_p.returned_to_name);
    ELSE
      v_target := COALESCE(v_p.preparer_id, v_p.returned_to_user_id);
      v_name := COALESCE(v_p.preparer_name, v_p.returned_to_name);
    END IF;
    -- Returned before this change named nobody: the team edits it, as before.
    IF v_target IS NULL OR v_target = p_actor THEN
      RETURN NULL;
    END IF;
    RETURN 'ANNUAL_RETURN_IN_REVIEW: returned to ' || COALESCE(v_name, 'the ' || v_p.returned_to)
      || ' for changes; only they can edit it until they submit it again.';
  END IF;
  IF v_p.prepared_at IS NOT NULL THEN
    RETURN 'ANNUAL_RETURN_IN_REVIEW: it is '
      || CASE WHEN v_p.verified_at IS NOT NULL THEN 'verified and waiting for review & lock' ELSE 'submitted for verification' END
      || COALESCE(' (' || v_p.review_started_by_name || ' is reviewing it)', '')
      || '; nobody can edit it until the reviewer returns it for changes.';
  END IF;
  RETURN NULL;
END;
$$;
-- Read only inside the definer triggers below; not callable from the app.
REVOKE ALL ON FUNCTION public.annual_return_edit_refusal(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- Verify and Lock: the working went through the preparer's self-validation
-- (selfcheck.submitted, written at Mark prepared) with no difference open and
-- no GSTR-9C JSON error. Table 17 and the ties are not re-asked here: a
-- client filing GSTR-9C too is never held at Verify / Lock by them (11 Dec
-- 2026); a GSTR-9-only client is held by annual_return_periods_hsn_guard.
CREATE OR REPLACE FUNCTION public.annual_return_submitted_problem(p_client_id uuid, p_financial_year text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub jsonb;
BEGIN
  SELECT data -> 'submitted' INTO v_sub FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND doc_key = 'selfcheck';
  IF v_sub IS NULL OR jsonb_typeof(v_sub) <> 'object' THEN
    RETURN 'the preparer never submitted the self-validation for this working — return it to the preparer for changes.';
  END IF;
  IF COALESCE((v_sub ->> 'open')::numeric, 1) <> 0 THEN
    RETURN 'it was submitted with a difference still open — return it to the preparer for changes.';
  END IF;
  IF COALESCE((v_sub ->> 'jsonErrors')::numeric, 1) <> 0 THEN
    RETURN 'it was submitted with GSTR-9C portal JSON errors — return it to the preparer for changes.';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.annual_return_submitted_problem(uuid, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. The save trigger: locked (as before), and now under review
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_docs_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client uuid := COALESCE(NEW.client_id, OLD.client_id);
  v_fy text := COALESCE(NEW.financial_year, OLD.financial_year);
  v_forced boolean := current_setting('annual_return.force_history', true) = 'on';
  v_other_user boolean;
  v_status text;
  v_refusal text;
BEGIN
  -- A row to lock even before anything was allotted or signed (a working's first save).
  INSERT INTO public.annual_return_periods (client_id, financial_year, status)
  VALUES (v_client, v_fy, 'not_started')
  ON CONFLICT (client_id, financial_year) DO NOTHING;
  SELECT p.status INTO v_status FROM public.annual_return_periods p
   WHERE p.client_id = v_client AND p.financial_year = v_fy
   FOR SHARE;
  IF v_status = 'locked' THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: FY % is locked for this client. Unlock it before editing.', v_fy
      USING ERRCODE = 'P0001';
  END IF;

  -- Under review: nobody edits, except the person it was returned to (20261219220000).
  v_refusal := public.annual_return_edit_refusal(v_client, v_fy, public.gst_verified_actor());
  IF v_refusal IS NOT NULL THEN
    -- The signer's own Table 17 / books-vs-portal stamps, written just before
    -- Verify and Lock: only the self-validation sheet, its answers and
    -- submission untouched, and only by someone who may sign the next step
    -- (the allotted verifier or reviewer, or a Review & lock duty holder).
    IF NOT (TG_OP = 'UPDATE' AND NEW.doc_key = 'selfcheck' AND OLD.doc_key = 'selfcheck'
            AND v_refusal LIKE 'ANNUAL_RETURN_IN_REVIEW:%'
            AND (OLD.data -> 'answers') IS NOT DISTINCT FROM (NEW.data -> 'answers')
            AND (OLD.data -> 'submitted') IS NOT DISTINCT FROM (NEW.data -> 'submitted')
            AND EXISTS (SELECT 1 FROM public.annual_return_periods p
                         WHERE p.client_id = v_client AND p.financial_year = v_fy
                           AND p.returned_at IS NULL
                           AND (public.gst_verified_actor() IN (p.verifier_id, p.reviewer_id)
                                OR public.gst_user_can(public.gst_verified_actor(), 'review_lock_annual', v_client)))) THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_other_user := OLD.updated_by IS DISTINCT FROM NEW.updated_by;
    IF v_forced OR v_other_user OR NOT EXISTS (
      SELECT 1 FROM public.annual_return_doc_history h
      WHERE h.doc_id = OLD.id AND h.archived_at > now() - interval '10 minutes'
    ) THEN
      INSERT INTO public.annual_return_doc_history
        (doc_id, client_id, financial_year, doc_key, data, version, updated_by, updated_at, reason)
      VALUES
        (OLD.id, OLD.client_id, OLD.financial_year, OLD.doc_key, OLD.data, OLD.version, OLD.updated_by, OLD.updated_at,
         CASE WHEN v_forced THEN 'Before restore'
              WHEN v_other_user THEN 'Before ' || COALESCE(NEW.updated_by, 'another user') || '''s edit'
              ELSE 'Autosave checkpoint' END);
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS annual_return_docs_guard ON public.annual_return_docs;
CREATE TRIGGER annual_return_docs_guard
  BEFORE INSERT OR DELETE OR UPDATE ON public.annual_return_docs
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_guard();

-- The capital goods register feeds the working of the year of a purchase or
-- sale: held the same way while that year is locked or under review.
CREATE OR REPLACE FUNCTION public.capital_goods_year_locked(p_client uuid, p_fy text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_fy IS NOT NULL
     AND public.annual_return_edit_refusal(p_client, p_fy, public.gst_verified_actor()) IS NOT NULL;
$$;

-- ---------------------------------------------------------------------------
-- 5. Sign-off: prepare, start review, verify, withdraw, return for changes
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_signoff(
  p_client_id uuid,
  p_financial_year text,
  p_action text,
  p_expected_rev integer,
  p_actor_id uuid,
  p_note text DEFAULT NULL,
  p_return_to text DEFAULT NULL,
  p_changes_ack integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor record;
  v_p public.annual_return_periods%ROWTYPE;
  v_sheets integer;
  v_stage text;
  v_new_stage text;
  v_review boolean;     -- review_lock_annual: verify any working, review & lock
  v_return boolean;     -- return_annual_working
  v_withdraw boolean;   -- allot_annual: withdraw another person's sign-off
  v_withdraw_ver boolean; -- withdraw_annual_verification (20261219200000)
  v_other boolean := false;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_unacked integer;
  v_action text;
  v_path text;
  v_now timestamptz;
  v_self boolean := false;
  v_problem text;
  v_to text;
  v_target uuid;
  v_target_name text;
  v_step text;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_action NOT IN ('prepare', 'withdraw_prepared', 'start_review', 'verify', 'withdraw_verified', 'send_back') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: unknown action %', p_action USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_actor FROM public.annual_return_actor(p_actor_id);
  IF v_actor.role IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only staff can sign off a working.' USING ERRCODE = 'P0001';
  END IF;
  v_review := public.gst_user_can(p_actor_id, 'review_lock_annual', p_client_id);
  v_return := public.gst_user_can(p_actor_id, 'return_annual_working', p_client_id);
  v_withdraw := public.gst_user_can(p_actor_id, 'allot_annual', p_client_id);
  v_withdraw_ver := public.gst_user_can(p_actor_id, 'withdraw_annual_verification', p_client_id);

  INSERT INTO public.annual_return_periods (client_id, financial_year, status)
  VALUES (p_client_id, p_financial_year, 'not_started')
  ON CONFLICT (client_id, financial_year) DO NOTHING;
  SELECT * INTO v_p FROM public.annual_return_periods
   WHERE client_id = p_client_id AND financial_year = p_financial_year
   FOR UPDATE;
  -- Held now: a save in flight has committed (and is counted below); a later one waits for this.
  v_now := clock_timestamp();
  SELECT count(*)::int INTO v_sheets FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year;
  v_stage := public.annual_return_stage(v_p.status, v_p.returned_at, v_p.verified_at, v_p.prepared_at, v_sheets);

  IF v_p.signoff_rev IS DISTINCT FROM p_expected_rev THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_SIGNOFF_STALE: %', v_stage USING ERRCODE = 'P0001';
  END IF;
  IF v_p.status = 'locked' THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: FY % is locked for this client.', p_financial_year USING ERRCODE = 'P0001';
  END IF;

  -- The person a working was returned to (follows a re-allotment).
  IF v_p.returned_at IS NOT NULL THEN
    IF v_p.returned_to = 'verifier' THEN
      v_target := COALESCE(v_p.verifier_id, v_p.returned_to_user_id);
      v_target_name := COALESCE(v_p.verifier_name, v_p.returned_to_name);
    ELSE
      v_target := COALESCE(v_p.preparer_id, v_p.returned_to_user_id);
      v_target_name := COALESCE(v_p.preparer_name, v_p.returned_to_name);
    END IF;
  END IF;

  IF p_action = 'prepare' THEN
    IF v_p.verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is verified — it can only come back by a return for changes.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is already submitted for verification.' USING ERRCODE = 'P0001';
    END IF;
    IF v_sheets = 0 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: nothing has been saved in the working yet.' USING ERRCODE = 'P0001';
    END IF;
    IF p_actor_id IN (v_p.verifier_id, v_p.reviewer_id) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: you are allotted to % this — someone else must prepare it.',
        CASE WHEN p_actor_id = v_p.verifier_id THEN 'verify' ELSE 'review' END USING ERRCODE = 'P0001';
    END IF;
    IF v_p.returned_at IS NOT NULL AND v_p.returned_to = 'preparer' THEN
      -- Returned for changes: only the person it went to submits it again, saying what changed.
      IF v_target IS NOT NULL AND v_target <> p_actor_id THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it was returned to % for changes; only they can submit it again.', COALESCE(v_target_name, 'the preparer') USING ERRCODE = 'P0001';
      END IF;
      IF v_note IS NULL OR length(v_note) < 10 THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: it was returned for changes — say what you changed (at least 10 characters).' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    -- The preparer's self-validation (20261125100000).
    v_problem := public.annual_return_selfcheck_problem(p_client_id, p_financial_year);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: %', v_problem USING ERRCODE = 'P0001';
    END IF;
    v_action := CASE
      WHEN v_p.returned_at IS NOT NULL THEN 'Resubmitted after changes'
      WHEN v_p.preparer_id IS NOT NULL AND v_p.preparer_id <> p_actor_id THEN 'Marked prepared for ' || v_p.preparer_name
      ELSE 'Marked prepared' END;
    UPDATE public.annual_return_periods
       SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
           prepared_by = p_actor_id, prepared_by_name = v_actor.name, prepared_at = v_now, prepared_note = v_note,
           preparer_id = COALESCE(preparer_id, p_actor_id),
           preparer_name = CASE WHEN preparer_id IS NULL THEN v_actor.name ELSE preparer_name END,
           preparer_allotted_at = COALESCE(preparer_allotted_at, v_now),
           returned_to = NULL, returned_by = NULL, returned_by_name = NULL, returned_at = NULL, returned_note = NULL,
           returned_to_user_id = NULL, returned_to_name = NULL,
           review_started_by = NULL, review_started_by_name = NULL, review_started_at = NULL, review_step = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_path := 'prepared';

  ELSIF p_action = 'withdraw_prepared' THEN
    IF v_p.prepared_at IS NULL OR v_p.returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not marked prepared.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is verified — it can only come back by a return for changes.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.review_started_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_IN_REVIEW: % started reviewing it — ask them to return it for changes.', v_p.review_started_by_name USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_by IS DISTINCT FROM p_actor_id AND NOT v_withdraw THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only % (who marked it prepared) or someone with the duty Allot annual workings can withdraw it.', v_p.prepared_by_name USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.annual_return_periods
       SET prepared_by = NULL, prepared_by_name = NULL, prepared_at = NULL, prepared_note = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := 'Withdrew prepared';
    v_path := 'prepared';

  ELSIF p_action = 'start_review' THEN
    IF v_p.prepared_at IS NULL OR v_p.returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not submitted for review.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NULL THEN
      v_step := 'verify';
      IF p_actor_id = v_p.reviewer_id THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: you are allotted to review it — someone else must verify it.' USING ERRCODE = 'P0001';
      END IF;
      IF COALESCE(p_actor_id IN (v_p.prepared_by, v_p.preparer_id), false) AND NOT v_review THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: you prepared it — someone else must review it.' USING ERRCODE = 'P0001';
      END IF;
      IF v_p.verifier_id IS DISTINCT FROM p_actor_id AND NOT v_review THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: %', CASE WHEN v_p.verifier_id IS NULL
          THEN 'no verifier is allotted — someone with the duty Review & lock annual workings reviews it.'
          ELSE 'allotted to ' || v_p.verifier_name || ' to verify.' END USING ERRCODE = 'P0001';
      END IF;
    ELSE
      v_step := 'lock';
      IF NOT v_review THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: reviewing and locking needs the duty Review & lock annual workings.' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    IF v_p.review_started_by = p_actor_id AND v_p.review_step = v_step THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SIGNOFF_STALE: %', v_stage USING ERRCODE = 'P0001';
    END IF;
    v_action := CASE WHEN v_p.review_started_at IS NOT NULL AND v_p.review_step = v_step
                     THEN 'Took over the review from ' || v_p.review_started_by_name
                     ELSE 'Started review' END
             || CASE WHEN v_step = 'verify' THEN ' (verification)' ELSE ' (review & lock)' END;
    UPDATE public.annual_return_periods
       SET review_started_by = p_actor_id, review_started_by_name = v_actor.name,
           review_started_at = v_now, review_step = v_step,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_path := 'review';

  ELSIF p_action = 'verify' THEN
    IF v_p.prepared_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it has to be prepared first.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is already verified.' USING ERRCODE = 'P0001';
    END IF;
    IF p_actor_id = v_p.reviewer_id THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: you are allotted to review it — someone else must verify it.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.returned_at IS NOT NULL THEN
      -- Returned to the verifier: only they verify it again, saying what changed.
      IF v_target IS NOT NULL AND v_target <> p_actor_id THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it was returned to % for changes; only they can verify it again.', COALESCE(v_target_name, 'the verifier') USING ERRCODE = 'P0001';
      END IF;
      IF v_note IS NULL OR length(v_note) < 10 THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: it was returned for changes — say what you changed or checked (at least 10 characters).' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    v_self := COALESCE(p_actor_id IN (v_p.prepared_by, v_p.preparer_id), false);
    IF v_self AND NOT v_review THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: % — someone else must verify it.',
        CASE WHEN p_actor_id = v_p.prepared_by THEN 'you prepared it' ELSE 'you are allotted to prepare it' END USING ERRCODE = 'P0001';
    END IF;
    -- A reviewer-duty holder may verify their own preparation, with a reason (20261124120000).
    IF v_self AND (v_note IS NULL OR length(v_note) < 5) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: you prepared it — give a reason for verifying it yourself.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verifier_id IS DISTINCT FROM p_actor_id AND NOT v_review THEN
      IF v_p.verifier_id IS NULL THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: no verifier is allotted — someone with the duty Review & lock annual workings verifies it, or allots a verifier.' USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: allotted to % to verify.', v_p.verifier_name USING ERRCODE = 'P0001';
    END IF;
    -- It went through the preparer's self-validation, with nothing open.
    v_problem := public.annual_return_submitted_problem(p_client_id, p_financial_year);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: %', v_problem USING ERRCODE = 'P0001';
    END IF;
    v_unacked := public.annual_return_figure_changes(p_client_id, p_financial_year, v_p.prepared_at, v_actor.name);
    IF v_unacked > COALESCE(p_changes_ack, 0) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_CHANGED_SINCE: %', v_unacked USING ERRCODE = 'P0001';
    END IF;
    v_action := CASE
      WHEN v_self THEN 'Verified own preparation'
      WHEN v_p.returned_at IS NOT NULL THEN 'Verified again after changes'
      WHEN v_p.verifier_id IS NOT NULL AND v_p.verifier_id <> p_actor_id THEN 'Verified for ' || v_p.verifier_name
      ELSE 'Verified' END
      || CASE WHEN v_unacked > 0 THEN ' after checking ' || v_unacked || ' change' || CASE WHEN v_unacked = 1 THEN '' ELSE 's' END || ' since prepared' ELSE '' END;
    UPDATE public.annual_return_periods
       SET verified_by = p_actor_id, verified_by_name = v_actor.name, verified_role = v_actor.role,
           verified_at = v_now, verified_note = v_note, changes_at_verify = v_unacked,
           verifier_id = COALESCE(verifier_id, p_actor_id),
           verifier_name = CASE WHEN verifier_id IS NULL THEN v_actor.name ELSE verifier_name END,
           returned_to = NULL, returned_by = NULL, returned_by_name = NULL, returned_at = NULL, returned_note = NULL,
           returned_to_user_id = NULL, returned_to_name = NULL,
           review_started_by = NULL, review_started_by_name = NULL, review_started_at = NULL, review_step = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_path := 'verified';

  ELSIF p_action = 'withdraw_verified' THEN
    IF v_p.verified_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not verified.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.review_started_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_IN_REVIEW: % started reviewing it — ask them to return it for changes.', v_p.review_started_by_name USING ERRCODE = 'P0001';
    END IF;
    -- 18 Dec 2026 (20261219200000, kept): only the person who verified withdraws the
    -- verification, or a holder of the duty Withdraw another's verification, with a reason.
    v_other := v_p.verified_by IS DISTINCT FROM p_actor_id;
    IF v_other AND NOT v_withdraw_ver THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only % (who verified it) can withdraw the verification.', v_p.verified_by_name USING ERRCODE = 'P0001';
    END IF;
    IF v_other AND (v_note IS NULL OR length(v_note) < 10) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: % verified it — say why you are withdrawing their verification.', v_p.verified_by_name USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.annual_return_periods
       SET verified_by = NULL, verified_by_name = NULL, verified_role = NULL, verified_at = NULL,
           verified_note = NULL, changes_at_verify = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := CASE WHEN v_other THEN 'Withdrew ' || v_p.verified_by_name || '''s verification' ELSE 'Withdrew verification' END;
    v_path := 'verified';

  ELSE -- send_back: Return for changes
    IF v_note IS NULL OR length(v_note) < 10 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: say what needs changing (at least 10 characters).' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not submitted yet, so there is nothing to return.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NULL THEN
      -- At Prepared (or returned to the verifier): back to the preparer.
      IF COALESCE(p_return_to, 'preparer') <> 'preparer' THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: it is not verified, so it can only go back to the preparer.' USING ERRCODE = 'P0001';
      END IF;
      IF NOT v_return AND v_p.verifier_id IS DISTINCT FROM p_actor_id THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only the verifier or someone with the duty Return annual workings for changes can return it.' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      -- At Verified: back to the verifier or the preparer.
      IF COALESCE(p_return_to, '') NOT IN ('preparer', 'verifier') THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: return it to the preparer or the verifier.' USING ERRCODE = 'P0001';
      END IF;
      -- Returning a verified working takes the verification off. Allowed to the verifier and
      -- a holder of Withdraw another's verification (20261219200000), and to the reviewer
      -- through the duty Return annual workings for changes (14 Dec 2026), always with a reason.
      IF v_p.verified_by IS DISTINCT FROM p_actor_id AND NOT v_withdraw_ver AND NOT v_return THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only % (who verified it) or someone with the duty Return annual workings for changes can return a verified working.', v_p.verified_by_name USING ERRCODE = 'P0001';
      END IF;
    END IF;
    v_to := COALESCE(p_return_to, 'preparer');
    IF v_to = 'preparer' THEN
      v_target := COALESCE(v_p.preparer_id, v_p.prepared_by);
      v_target_name := COALESCE(v_p.preparer_name, v_p.prepared_by_name);
    ELSE
      v_target := COALESCE(v_p.verifier_id, v_p.verified_by);
      v_target_name := COALESCE(v_p.verifier_name, v_p.verified_by_name);
    END IF;
    UPDATE public.annual_return_periods
       SET prepared_by = CASE WHEN v_to = 'preparer' THEN NULL ELSE prepared_by END,
           prepared_by_name = CASE WHEN v_to = 'preparer' THEN NULL ELSE prepared_by_name END,
           prepared_at = CASE WHEN v_to = 'preparer' THEN NULL ELSE prepared_at END,
           prepared_note = CASE WHEN v_to = 'preparer' THEN NULL ELSE prepared_note END,
           -- The person it goes to keeps (or takes) the slot, so it follows them.
           preparer_id = CASE WHEN v_to = 'preparer' THEN COALESCE(preparer_id, v_target) ELSE preparer_id END,
           preparer_name = CASE WHEN v_to = 'preparer' THEN COALESCE(preparer_name, v_target_name) ELSE preparer_name END,
           verifier_id = CASE WHEN v_to = 'verifier' THEN COALESCE(verifier_id, v_target) ELSE verifier_id END,
           verifier_name = CASE WHEN v_to = 'verifier' THEN COALESCE(verifier_name, v_target_name) ELSE verifier_name END,
           verified_by = NULL, verified_by_name = NULL, verified_role = NULL, verified_at = NULL,
           verified_note = NULL, changes_at_verify = NULL,
           returned_to = v_to, returned_by = p_actor_id, returned_by_name = v_actor.name,
           returned_at = v_now, returned_note = v_note,
           returned_to_user_id = v_target, returned_to_name = v_target_name,
           review_started_by = NULL, review_started_by_name = NULL, review_started_at = NULL, review_step = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := 'Returned for changes to the ' || v_to || COALESCE(' (' || v_target_name || ')', '');
    v_path := 'returned';
  END IF;

  SELECT * INTO v_p FROM public.annual_return_periods WHERE client_id = p_client_id AND financial_year = p_financial_year;
  v_new_stage := public.annual_return_stage(v_p.status, v_p.returned_at, v_p.verified_at, v_p.prepared_at, v_sheets);
  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, kind, old_value, new_value, action, changed_by)
  VALUES
    (p_client_id, p_financial_year, 'period', ARRAY[v_path], 'status', to_jsonb(v_stage),
     jsonb_strip_nulls(jsonb_build_object('stage', v_new_stage, 'role', v_actor.role, 'note', v_note,
       'return_to', CASE WHEN p_action = 'send_back' THEN v_to END,
       'returned_to_name', CASE WHEN p_action = 'send_back' THEN v_target_name END,
       'review_step', CASE WHEN p_action = 'start_review' THEN v_step END,
       'changes', CASE WHEN p_action = 'verify' AND v_unacked > 0 THEN v_unacked END,
       'self_verified', CASE WHEN v_self THEN true END)),
     v_action, v_actor.name);

  RETURN public.annual_return_signoff_row(p_client_id, p_financial_year);
END;
$$;

REVOKE ALL ON FUNCTION public.annual_return_signoff(uuid, text, text, integer, uuid, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_signoff(uuid, text, text, integer, uuid, text, text, integer) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Review & lock, and unlock
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_annual_return_status(
  p_client_id uuid,
  p_financial_year text,
  p_to text,
  p_expected_rev integer,
  p_actor_id uuid,
  p_note text DEFAULT NULL,
  p_checklist jsonb DEFAULT NULL,
  p_payables jsonb DEFAULT NULL,
  p_changes_ack integer DEFAULT NULL,
  p_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor record;
  v_p public.annual_return_periods%ROWTYPE;
  v_sheets integer;
  v_stage text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_reason text := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_problem text;
  v_kind text;
  v_override jsonb := NULL;
  v_unacked integer;
  v_action text;
  v_role text;
  v_now timestamptz;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_to NOT IN ('locked', 'in_progress') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: unknown status %', p_to USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_actor FROM public.annual_return_actor(p_actor_id);
  IF v_actor.role IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only staff can change the status.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.annual_return_periods (client_id, financial_year, status)
  VALUES (p_client_id, p_financial_year, 'not_started')
  ON CONFLICT (client_id, financial_year) DO NOTHING;
  SELECT * INTO v_p FROM public.annual_return_periods
   WHERE client_id = p_client_id AND financial_year = p_financial_year
   FOR UPDATE;
  v_now := clock_timestamp();
  SELECT count(*)::int INTO v_sheets FROM public.annual_return_docs
   WHERE client_id = p_client_id AND financial_year = p_financial_year;
  v_stage := public.annual_return_stage(v_p.status, v_p.returned_at, v_p.verified_at, v_p.prepared_at, v_sheets);
  IF v_p.signoff_rev IS DISTINCT FROM p_expected_rev THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_SIGNOFF_STALE: %', v_stage USING ERRCODE = 'P0001';
  END IF;

  IF p_to = 'locked' THEN
    IF v_p.status = 'locked' THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SIGNOFF_STALE: locked' USING ERRCODE = 'P0001';
    END IF;
    IF NOT public.gst_user_can(p_actor_id, 'review_lock_annual', p_client_id) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: reviewing and locking the year needs the duty Review & lock annual workings.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it has to be prepared and verified first.' USING ERRCODE = 'P0001';
    END IF;
    -- Never while it is returned for changes, override or not.
    IF v_p.returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is returned to % for changes — it can be locked only after it is submitted and verified again.',
        COALESCE(v_p.returned_to_name, 'the ' || v_p.returned_to) USING ERRCODE = 'P0001';
    END IF;
    -- Three different people sign. What stands in the way, if anything:
    IF v_p.verified_at IS NULL THEN
      v_problem := 'it has not been verified.'; v_kind := 'skip_verify';
    ELSIF p_actor_id IN (v_p.verified_by, v_p.verifier_id) THEN
      v_problem := 'you verified it — a third person must review it.'; v_kind := 'same_person';
    ELSIF p_actor_id IN (v_p.prepared_by, v_p.preparer_id) THEN
      v_problem := 'you prepared it — a third person must review it.'; v_kind := 'same_person';
    END IF;
    IF v_problem IS NOT NULL THEN
      IF NOT public.gst_user_can(p_actor_id, 'override_annual_signoff', p_client_id) THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
      END IF;
      IF v_reason IS NULL OR length(v_reason) < 10 THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_OVERRIDE_REQUIRED: %', v_problem USING ERRCODE = 'P0001';
      END IF;
      v_override := jsonb_build_object('kind', v_kind, 'by', v_actor.name, 'at', v_now, 'reason', v_reason);
    END IF;
    -- It went through the preparer's self-validation, with nothing open.
    v_problem := public.annual_return_submitted_problem(p_client_id, p_financial_year);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: %', v_problem USING ERRCODE = 'P0001';
    END IF;

    v_unacked := public.annual_return_figure_changes(p_client_id, p_financial_year, COALESCE(v_p.verified_at, v_p.prepared_at), v_actor.name);
    IF v_unacked > COALESCE(p_changes_ack, 0) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_CHANGED_SINCE: %', v_unacked USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.annual_return_doc_history
      (doc_id, client_id, financial_year, doc_key, data, version, updated_by, updated_at, reason)
    SELECT id, client_id, financial_year, doc_key, data, version, updated_by, updated_at,
           'Locked — reviewed by ' || v_actor.name
      FROM public.annual_return_docs
     WHERE client_id = p_client_id AND financial_year = p_financial_year;
    UPDATE public.annual_return_periods
       SET status = 'locked', locked_at = v_now, locked_by = v_actor.name,
           reviewed_by = p_actor_id, reviewed_by_name = v_actor.name, reviewed_role = v_actor.role, reviewed_at = v_now,
           review_note = v_note, review_checklist = p_checklist, payables_at_lock = p_payables,
           changes_at_lock = v_unacked,
           reviewer_id = CASE WHEN reviewer_id IS NULL AND v_override IS NULL THEN p_actor_id ELSE reviewer_id END,
           reviewer_name = CASE WHEN reviewer_id IS NULL AND v_override IS NULL THEN v_actor.name ELSE reviewer_name END,
           returned_to = NULL, returned_by = NULL, returned_by_name = NULL, returned_at = NULL, returned_note = NULL,
           returned_to_user_id = NULL, returned_to_name = NULL,
           review_started_by = NULL, review_started_by_name = NULL, review_started_at = NULL, review_step = NULL,
           signoff_overrides = CASE WHEN v_override IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_override) END,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := CASE
      WHEN v_override IS NOT NULL THEN 'Reviewed and locked (override: ' || v_reason || ')'
      WHEN v_p.reviewer_id IS NOT NULL AND v_p.reviewer_id <> p_actor_id THEN 'Reviewed and locked for ' || v_p.reviewer_name
      ELSE 'Reviewed and locked' END;
    v_role := v_actor.role;
  ELSE
    IF v_p.status <> 'locked' THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: only a locked year can be unlocked.' USING ERRCODE = 'P0001';
    END IF;
    IF NOT public.gst_user_can(p_actor_id, 'unlock_sheets', p_client_id) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: unlocking needs the duty Unlock sheets.' USING ERRCODE = 'P0001';
    END IF;
    IF v_note IS NULL OR length(v_note) < 10 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: say why it is being unlocked (at least 10 characters).' USING ERRCODE = 'P0001';
    END IF;
    -- Back to Verified (or Prepared): still under review, so nobody edits it
    -- until the reviewer returns it to the person who must change it.
    UPDATE public.annual_return_periods
       SET status = 'in_progress', locked_at = NULL, locked_by = NULL,
           reviewed_by = NULL, reviewed_by_name = NULL, reviewed_role = NULL, reviewed_at = NULL,
           review_note = NULL, review_checklist = NULL, payables_at_lock = NULL, changes_at_lock = NULL,
           signoff_overrides = '[]'::jsonb,
           review_started_by = NULL, review_started_by_name = NULL, review_started_at = NULL, review_step = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := CASE WHEN v_p.verified_at IS NOT NULL THEN 'Unlocked — back to Verified (return it for changes to edit)'
                     ELSE 'Unlocked — back to Prepared (return it for changes to edit)' END;
    v_role := v_actor.role;
  END IF;

  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, kind, old_value, new_value, action, changed_by)
  VALUES
    (p_client_id, p_financial_year, 'period', ARRAY['status'], 'status', to_jsonb(v_stage),
     jsonb_strip_nulls(jsonb_build_object(
       'stage', public.annual_return_stage(CASE WHEN p_to = 'locked' THEN 'locked' ELSE 'in_progress' END,
                                           NULL, v_p.verified_at, v_p.prepared_at, v_sheets),
       'role', v_role, 'note', v_note, 'checklist', p_checklist,
       'changes', CASE WHEN p_to = 'locked' AND v_unacked > 0 THEN v_unacked END,
       'override', v_override)),
     v_action, v_actor.name);

  RETURN public.annual_return_signoff_row(p_client_id, p_financial_year);
END;
$$;

REVOKE ALL ON FUNCTION public.set_annual_return_status(uuid, text, text, integer, uuid, text, jsonb, jsonb, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_annual_return_status(uuid, text, text, integer, uuid, text, jsonb, jsonb, integer, text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- SELECT count(*) FROM public.gst_duties WHERE key = 'return_annual_working';                    -- 1
-- SELECT array_agg(level ORDER BY level) FROM public.gst_level_duties WHERE duty = 'return_annual_working'; -- {firm_admin,gst_manager}
-- SELECT count(*) FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'annual_return_periods'
--    AND column_name IN ('review_started_by','review_started_by_name','review_started_at','review_step',
--                        'returned_by','returned_to_user_id','returned_to_name');                -- 7
-- SELECT prosrc LIKE '%start_review%' FROM pg_proc WHERE proname = 'annual_return_signoff';       -- t
-- SELECT prosrc LIKE '%annual_return_edit_refusal%' FROM pg_proc WHERE proname = 'annual_return_docs_guard'; -- t

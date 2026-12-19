-- GSTR-9 / 9C: nothing changes after verification until the verifier withdraws it (18 Dec 2026).
--
-- Kunal: "after verification, no changes could be done by any employee unless
-- the person who has verified has revoked verification." Until now only a
-- LOCKED year refused edits; a verified one took every save (a working had ten
-- figure changes after it was verified, on the Purchases ledger grid and the
-- GSTR-9C Table 15 reasons). The database now holds it, whatever
-- screen, tab or app version writes:
--
-- 1. A verified (or locked) working is frozen: annual_return_docs (every sheet:
--    purchases and sales ledgers, GSTR-9 / 9C tables and reasons, heads,
--    remarks, dispositions, settings, restores), annual_return_carry_forward
--    and annual_return_bs_pl_uploads refuse every insert, update and delete,
--    for everyone, the verifier and the Firm Admin included. The one write let
--    through is Review & lock's own stamp of the Table 17 / ties check
--    (selfcheck.hsnCheck / tieCheck, nothing else in that sheet). The capital
--    goods register refuses a change touching a verified or locked year.
--    Internal calls (SQL editor, service role) pass, as everywhere.
-- 2. Only the person who verified withdraws the verification, and only they
--    send a verified working back (which also takes the verification off).
--    Anyone else needs the new duty Withdraw another's verification
--    (withdraw_annual_verification), ticked on day one for the Firm Admin
--    only, and a reason of 10+ characters; untick it in Roles &
--    Responsibilities to make it the verifier's alone.
-- 3. The other sign-off checks ask the duty Review & lock annual workings,
--    not the level.
--
-- Payables set-offs (annual_return_payable_setoffs) stay open: they record a
-- payment made after the working, as after the lock (§6 of the workings doc).
-- Unlock already goes back to Verified, so an unlocked year stays frozen.
-- Safe to run twice.

DO $$
BEGIN
  IF to_regprocedure('public.gst_user_can(uuid, text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.annual_return_selfcheck_problem(uuid, text)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261125100000_annual_return_self_validation.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. The duty
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('withdraw_annual_verification', 'annual', 'Withdraw another''s verification', 'critical', 'module_annual_return', 'Withdraw, or send back, a GSTR-9 / 9C verification another person gave, with a reason (otherwise only the verifier can)', 477)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- Day-one holder, seeded once (seeded_at): a re-run never puts back a tick the firm took off.
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'withdraw_annual_verification')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('withdraw_annual_verification');

-- ---------------------------------------------------------------------------
-- 2. The freeze
-- ---------------------------------------------------------------------------
-- Why a working may not be changed now, or NULL.
CREATE OR REPLACE FUNCTION public.annual_return_frozen_problem(p_client uuid, p_fy text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p.status = 'locked' THEN
      format('FY %s is reviewed and locked for this client. Unlock it before editing.', p_fy)
    WHEN p.verified_at IS NOT NULL THEN
      format('FY %s was verified by %s, so nothing can be changed until %s withdraws the verification.',
             p_fy, COALESCE(p.verified_by_name, 'the verifier'), COALESCE(p.verified_by_name, 'the verifier'))
  END
  FROM public.annual_return_periods p
  WHERE p.client_id = p_client AND p.financial_year = p_fy
$$;

CREATE OR REPLACE FUNCTION public.annual_return_docs_verified_freeze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client uuid := COALESCE(NEW.client_id, OLD.client_id);
  v_fy text := COALESCE(NEW.financial_year, OLD.financial_year);
  v_problem text;
BEGIN
  IF public.gst_internal_call() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Held while the sign-off changes, so a save and a Verify never cross.
  PERFORM 1 FROM public.annual_return_periods p
   WHERE p.client_id = v_client AND p.financial_year = v_fy FOR SHARE;
  v_problem := public.annual_return_frozen_problem(v_client, v_fy);
  IF v_problem IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Review & lock stamps the Table 17 / ties check it ran (selfcheck.hsnCheck,
  -- tieCheck) on a verified working; nothing else in that sheet may change.
  IF TG_TABLE_NAME = 'annual_return_docs' AND TG_OP = 'UPDATE'
     AND NEW.doc_key = 'selfcheck' AND OLD.doc_key = 'selfcheck'
     AND (SELECT status FROM public.annual_return_periods
           WHERE client_id = v_client AND financial_year = v_fy) <> 'locked'
     AND (COALESCE(NEW.data, '{}'::jsonb) - 'hsnCheck' - 'tieCheck')
         IS NOT DISTINCT FROM (COALESCE(OLD.data, '{}'::jsonb) - 'hsnCheck' - 'tieCheck') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ANNUAL_RETURN_FROZEN: %', v_problem USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS annual_return_docs_verified_freeze ON public.annual_return_docs;
CREATE TRIGGER annual_return_docs_verified_freeze
  BEFORE INSERT OR UPDATE OR DELETE ON public.annual_return_docs
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_verified_freeze();

DROP TRIGGER IF EXISTS annual_return_carry_forward_verified_freeze ON public.annual_return_carry_forward;
CREATE TRIGGER annual_return_carry_forward_verified_freeze
  BEFORE INSERT OR UPDATE OR DELETE ON public.annual_return_carry_forward
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_verified_freeze();

DROP TRIGGER IF EXISTS annual_return_bs_pl_uploads_verified_freeze ON public.annual_return_bs_pl_uploads;
CREATE TRIGGER annual_return_bs_pl_uploads_verified_freeze
  BEFORE INSERT OR UPDATE OR DELETE ON public.annual_return_bs_pl_uploads
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_verified_freeze();

-- The capital goods register (shared by every year of the client): a change
-- touching a verified year is refused like one touching a locked year.
CREATE OR REPLACE FUNCTION public.capital_goods_year_locked(p_client uuid, p_fy text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_fy IS NOT NULL AND NOT public.gst_internal_call() AND EXISTS (
    SELECT 1 FROM public.annual_return_periods p
    WHERE p.client_id = p_client AND p.financial_year = p_fy
      AND (p.status = 'locked' OR p.verified_at IS NOT NULL))
$$;

-- Its guards say so in words.
CREATE OR REPLACE FUNCTION public.capital_goods_register_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client uuid := COALESCE(NEW.client_id, OLD.client_id);
  v_years text[] := '{}';
  v_purchase boolean := false;
  v_disposal boolean := false;
  y text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_years := ARRAY[public.capital_goods_fy(NEW.disposal_date)];
  ELSIF TG_OP = 'DELETE' THEN
    v_years := ARRAY[public.capital_goods_fy(OLD.disposal_date), public.capital_goods_fy(OLD.invoice_date)];
  ELSE
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'CAPITAL_GOODS_CLIENT: an asset cannot move to another client.' USING ERRCODE = 'P0001';
    END IF;
    v_purchase := (OLD.description, OLD.hsn, OLD.invoice_no, OLD.invoice_date, OLD.supplier_gstin, OLD.put_to_use_date,
                   OLD.use_class, OLD.itc_igst, OLD.itc_cgst, OLD.itc_sgst, OLD.itc_cess, OLD.itc_route)
      IS DISTINCT FROM (NEW.description, NEW.hsn, NEW.invoice_no, NEW.invoice_date, NEW.supplier_gstin, NEW.put_to_use_date,
                   NEW.use_class, NEW.itc_igst, NEW.itc_cgst, NEW.itc_sgst, NEW.itc_cess, NEW.itc_route);
    v_disposal := (OLD.disposal_type, OLD.disposal_date, OLD.disposal_invoice_no, OLD.buyer_type, OLD.supply_type, OLD.rate,
                   OLD.disposal_value, OLD.out_igst, OLD.out_cgst, OLD.out_sgst, OLD.out_cess, OLD.scrap_proviso,
                   OLD.related_party, OLD.in_sales_ledger, OLD.shortfall_route, OLD.posted_in_books,
                   OLD.r43_reversed_igst, OLD.r43_reversed_cgst, OLD.r43_reversed_sgst, OLD.r43_reversed_cess)
      IS DISTINCT FROM (NEW.disposal_type, NEW.disposal_date, NEW.disposal_invoice_no, NEW.buyer_type, NEW.supply_type, NEW.rate,
                   NEW.disposal_value, NEW.out_igst, NEW.out_cgst, NEW.out_sgst, NEW.out_cess, NEW.scrap_proviso,
                   NEW.related_party, NEW.in_sales_ledger, NEW.shortfall_route, NEW.posted_in_books,
                   NEW.r43_reversed_igst, NEW.r43_reversed_cgst, NEW.r43_reversed_sgst, NEW.r43_reversed_cess);
    IF v_purchase THEN
      v_years := v_years || public.capital_goods_fy(OLD.invoice_date) || public.capital_goods_fy(NEW.invoice_date);
    END IF;
    -- A sale's figures (the purchase ones too) are part of the disposal year's working.
    IF v_disposal OR v_purchase THEN
      v_years := v_years || public.capital_goods_fy(OLD.disposal_date) || public.capital_goods_fy(NEW.disposal_date);
    END IF;
    NEW.updated_at := now();
  END IF;

  FOREACH y IN ARRAY v_years LOOP
    IF public.capital_goods_year_locked(v_client, y) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: FY % is verified or locked for this client: the verifier withdraws the verification (or the year is unlocked) before this asset changes.', y
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;


CREATE OR REPLACE FUNCTION public.capital_goods_use_history_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.capital_goods_year_locked(COALESCE(NEW.client_id, OLD.client_id), public.capital_goods_fy(OLD.from_date))
     OR public.capital_goods_year_locked(COALESCE(NEW.client_id, OLD.client_id), public.capital_goods_fy(NEW.from_date)) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: the year of this change of use is verified or locked for this client.' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;


-- ---------------------------------------------------------------------------
-- 3. Withdraw / send back a verification: the verifier, or the duty
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_signoff(p_client_id uuid, p_financial_year text, p_action text, p_expected_rev integer, p_actor_id uuid, p_note text DEFAULT NULL::text, p_return_to text DEFAULT NULL::text, p_changes_ack integer DEFAULT NULL::integer)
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
  v_mgr boolean;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_unacked integer;
  v_action text;
  v_path text;
  v_now timestamptz;
  v_self boolean := false;
  v_problem text;
  v_other boolean := false;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_action NOT IN ('prepare', 'withdraw_prepared', 'verify', 'withdraw_verified', 'send_back') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: unknown action %', p_action USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_actor FROM public.annual_return_actor(p_actor_id);
  IF v_actor.role IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only staff can sign off a working.' USING ERRCODE = 'P0001';
  END IF;
  -- Duties, not levels (18 Dec 2026): who reviews may act for others.
  v_mgr := public.gst_user_can(p_actor_id, 'review_lock_annual', p_client_id);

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

  IF p_action = 'prepare' THEN
    IF v_p.verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is verified — withdraw the verification first.' USING ERRCODE = 'P0001';
    END IF;
    IF v_sheets = 0 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: nothing has been saved in the working yet.' USING ERRCODE = 'P0001';
    END IF;
    IF p_actor_id IN (v_p.verifier_id, v_p.reviewer_id) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: you are allotted to % this — someone else must prepare it.',
        CASE WHEN p_actor_id = v_p.verifier_id THEN 'verify' ELSE 'review' END USING ERRCODE = 'P0001';
    END IF;
    -- The preparer's self-validation (20261125100000): every question answered, a No with
    -- its remark, and nothing open by the app's checks when it was submitted.
    v_problem := public.annual_return_selfcheck_problem(p_client_id, p_financial_year);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SELFCHECK: %', v_problem USING ERRCODE = 'P0001';
    END IF;
    -- Anyone on the GST team may mark it prepared, also for the allotted preparer
    -- (logged "Marked prepared for <preparer>"); the allotment stays as it was.
    v_action := CASE
      WHEN v_p.preparer_id IS NOT NULL AND v_p.preparer_id <> p_actor_id THEN 'Marked prepared for ' || v_p.preparer_name
      WHEN v_p.prepared_at IS NOT NULL THEN 'Marked prepared again'
      ELSE 'Marked prepared' END;
    UPDATE public.annual_return_periods
       SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
           prepared_by = p_actor_id, prepared_by_name = v_actor.name, prepared_at = v_now, prepared_note = v_note,
           preparer_id = COALESCE(preparer_id, p_actor_id),
           preparer_name = CASE WHEN preparer_id IS NULL THEN v_actor.name ELSE preparer_name END,
           preparer_allotted_at = COALESCE(preparer_allotted_at, v_now),
           returned_to = CASE WHEN returned_to = 'preparer' THEN NULL ELSE returned_to END,
           returned_by_name = CASE WHEN returned_to = 'preparer' THEN NULL ELSE returned_by_name END,
           returned_at = CASE WHEN returned_to = 'preparer' THEN NULL ELSE returned_at END,
           returned_note = CASE WHEN returned_to = 'preparer' THEN NULL ELSE returned_note END,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_path := 'prepared';

  ELSIF p_action = 'withdraw_prepared' THEN
    IF v_p.prepared_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not marked prepared.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is verified — withdraw the verification first.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_by IS DISTINCT FROM p_actor_id AND NOT v_mgr THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only % (who marked it prepared) or a GST manager can withdraw it.', v_p.prepared_by_name USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.annual_return_periods
       SET prepared_by = NULL, prepared_by_name = NULL, prepared_at = NULL, prepared_note = NULL,
           returned_to = NULL, returned_by_name = NULL, returned_at = NULL, returned_note = NULL,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := 'Withdrew prepared';
    v_path := 'prepared';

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
    v_self := COALESCE(p_actor_id IN (v_p.prepared_by, v_p.preparer_id), false);
    IF v_self AND NOT v_mgr THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: % — someone else must verify it.',
        CASE WHEN p_actor_id = v_p.prepared_by THEN 'you prepared it' ELSE 'you are allotted to prepare it' END USING ERRCODE = 'P0001';
    END IF;
    -- A GST manager / the Firm Admin may verify their own preparation, with a reason.
    IF v_self AND (v_note IS NULL OR length(v_note) < 5) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: you prepared it — give a reason for verifying it yourself.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verifier_id IS DISTINCT FROM p_actor_id AND NOT v_mgr THEN
      IF v_p.verifier_id IS NULL THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: no verifier is allotted — a GST manager or the Firm Admin verifies it, or allots a verifier.' USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: allotted to % to verify.', v_p.verifier_name USING ERRCODE = 'P0001';
    END IF;
    v_unacked := public.annual_return_figure_changes(p_client_id, p_financial_year, v_p.prepared_at, v_actor.name);
    IF v_unacked > COALESCE(p_changes_ack, 0) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_CHANGED_SINCE: %', v_unacked USING ERRCODE = 'P0001';
    END IF;
    v_action := CASE
      WHEN v_self THEN 'Verified own preparation (' || CASE WHEN v_actor.role = 'firm_admin' THEN 'firm_admin' ELSE 'GST manager' END || ')'
      WHEN v_p.verifier_id IS NOT NULL AND v_p.verifier_id <> p_actor_id THEN 'Verified for ' || v_p.verifier_name
      ELSE 'Verified' END
      || CASE WHEN v_unacked > 0 THEN ' after checking ' || v_unacked || ' change' || CASE WHEN v_unacked = 1 THEN '' ELSE 's' END || ' since prepared' ELSE '' END;
    UPDATE public.annual_return_periods
       SET verified_by = p_actor_id, verified_by_name = v_actor.name, verified_role = v_actor.role,
           verified_at = v_now, verified_note = v_note, changes_at_verify = v_unacked,
           verifier_id = COALESCE(verifier_id, p_actor_id),
           verifier_name = CASE WHEN verifier_id IS NULL THEN v_actor.name ELSE verifier_name END,
           returned_to = CASE WHEN returned_to = 'verifier' THEN NULL ELSE returned_to END,
           returned_by_name = CASE WHEN returned_to = 'verifier' THEN NULL ELSE returned_by_name END,
           returned_at = CASE WHEN returned_to = 'verifier' THEN NULL ELSE returned_at END,
           returned_note = CASE WHEN returned_to = 'verifier' THEN NULL ELSE returned_note END,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_path := 'verified';

  ELSIF p_action = 'withdraw_verified' THEN
    IF v_p.verified_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not verified.' USING ERRCODE = 'P0001';
    END IF;
    -- 18 Dec 2026 (Kunal): only the person who verified withdraws the verification,
    -- or a holder of the duty Withdraw another's verification, with a reason.
    v_other := v_p.verified_by IS DISTINCT FROM p_actor_id;
    IF v_other AND NOT public.gst_user_can(p_actor_id, 'withdraw_annual_verification', p_client_id) THEN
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

  ELSE -- send_back
    IF v_note IS NULL OR length(v_note) < 5 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOTE_REQUIRED: say what needs fixing.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.prepared_at IS NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: it is not prepared yet, so there is nothing to send back.' USING ERRCODE = 'P0001';
    END IF;
    IF v_p.verified_at IS NULL THEN
      -- At Prepared: whoever may verify sends it back to the preparer.
      IF COALESCE(p_return_to, 'preparer') <> 'preparer' THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: it is not verified, so it can only go back to the preparer.' USING ERRCODE = 'P0001';
      END IF;
      IF NOT v_mgr AND v_p.verifier_id IS DISTINCT FROM p_actor_id THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only the verifier or a GST manager can send it back.' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      -- At Verified: whoever may review sends it back to the verifier or the preparer.
      IF COALESCE(p_return_to, '') NOT IN ('preparer', 'verifier') THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_BAD_ACTION: send it back to the preparer or the verifier.' USING ERRCODE = 'P0001';
      END IF;
      -- Sending back a verified working takes the verification off, so the same
      -- rule as withdrawing it (18 Dec 2026): the verifier, or the duty.
      IF v_p.verified_by IS DISTINCT FROM p_actor_id
         AND NOT public.gst_user_can(p_actor_id, 'withdraw_annual_verification', p_client_id) THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: only % (who verified it) can send back a verified working — ask them to withdraw or send it back.', v_p.verified_by_name USING ERRCODE = 'P0001';
      END IF;
    END IF;
    UPDATE public.annual_return_periods
       SET prepared_by = CASE WHEN COALESCE(p_return_to, 'preparer') = 'preparer' THEN NULL ELSE prepared_by END,
           prepared_by_name = CASE WHEN COALESCE(p_return_to, 'preparer') = 'preparer' THEN NULL ELSE prepared_by_name END,
           prepared_at = CASE WHEN COALESCE(p_return_to, 'preparer') = 'preparer' THEN NULL ELSE prepared_at END,
           prepared_note = CASE WHEN COALESCE(p_return_to, 'preparer') = 'preparer' THEN NULL ELSE prepared_note END,
           verified_by = NULL, verified_by_name = NULL, verified_role = NULL, verified_at = NULL,
           verified_note = NULL, changes_at_verify = NULL,
           returned_to = COALESCE(p_return_to, 'preparer'), returned_by_name = v_actor.name,
           returned_at = v_now, returned_note = v_note,
           signoff_rev = signoff_rev + 1, updated_at = now()
     WHERE id = v_p.id;
    v_action := CASE WHEN COALESCE(p_return_to, 'preparer') = 'preparer'
                     THEN 'Sent back to the preparer' || COALESCE(' (' || COALESCE(v_p.preparer_name, v_p.prepared_by_name) || ')', '')
                     ELSE 'Sent back to the verifier' || COALESCE(' (' || COALESCE(v_p.verifier_name, v_p.verified_by_name) || ')', '') END;
    v_path := 'returned';
  END IF;

  SELECT * INTO v_p FROM public.annual_return_periods WHERE client_id = p_client_id AND financial_year = p_financial_year;
  v_new_stage := public.annual_return_stage(v_p.status, v_p.returned_at, v_p.verified_at, v_p.prepared_at, v_sheets);
  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, kind, old_value, new_value, action, changed_by)
  VALUES
    (p_client_id, p_financial_year, 'period', ARRAY[v_path], 'status', to_jsonb(v_stage),
     jsonb_strip_nulls(jsonb_build_object('stage', v_new_stage, 'role', v_actor.role, 'note', v_note,
       'return_to', CASE WHEN p_action = 'send_back' THEN COALESCE(p_return_to, 'preparer') END,
       'changes', CASE WHEN p_action = 'verify' AND v_unacked > 0 THEN v_unacked END,
       'self_verified', CASE WHEN v_self THEN true END)),
     v_action, v_actor.name);

  RETURN public.annual_return_signoff_row(p_client_id, p_financial_year);
END;
$$;


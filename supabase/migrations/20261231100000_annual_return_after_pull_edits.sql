-- Annual Return (GSTR-9 / 9C): HSN, reasons and DRC-03 after the sign-off (Kunal, 30 Dec 2026).
--
-- "After pulling GSTR-09, GST manager or firm admin can add HSN, reasons to
-- write/edit & DRC-03 to be removed & add."
--
-- The filed GSTR-9 is pulled only once a working is locked, and a locked (or
-- verified, or prepared) working refuses every save. Three duties open three
-- things and nothing else, whatever the stage, the lock included:
--   edit_annual_hsn_signed      GSTR-9 Tables 17 and 18            (Firm Admin, GST Manager)
--   edit_annual_reasons_signed  reasons and the 9C reasons tables  (Firm Admin, GST Manager)
--   remove_annual_setoff_locked removing a set-off after the lock  (Firm Admin, GST Manager)
-- (Recording a set-off after the lock is open to staff already, and stays so.)
--
-- The sign-offs stand. Every change is in annual_return_change_log as any other
-- and the app lists the changes made since the lock. Every other figure stays
-- held: the save triggers let a save through only when nothing outside the
-- named parts differs, and a reason whose effect is applied to a GSTR-9 table
-- cannot be taken off or have its effect touched.
--
-- Re-creates annual_return_docs_guard (20261219220000), the verified freeze
-- annual_return_docs_verified_freeze (20261220110000) and
-- remove_annual_return_setoff (20260929100000), each as it was plus this one
-- way through. Safe to run twice. No row ids, no addresses.

SET lock_timeout = '10s';

-- 1. The duties (also in src/lib/duties/catalog.ts)
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('edit_annual_hsn_signed', 'annual', 'Edit HSN after sign-off', 'sensitive', 'module_annual_return', 'Add or change GSTR-9 Tables 17 and 18 (HSN) in a prepared, verified or locked working; no other figure opens, and every change is logged and shown', 448),
  ('edit_annual_reasons_signed', 'annual', 'Edit reasons after sign-off', 'sensitive', 'module_annual_return', 'Write or change the reasons of differences and the GSTR-9C reasons tables in a prepared, verified or locked working; no figure opens, and every change is logged and shown', 449),
  ('remove_annual_setoff_locked', 'annual', 'Remove a DRC-03 after the lock', 'sensitive', 'module_annual_return', 'Remove a DRC-03 or GSTR-3B set-off of a locked GSTR-9 / 9C working, with a reason; the payable opens again at once', 450)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once for the levels named (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'edit_annual_hsn_signed'),
  ('gst_manager', 'edit_annual_hsn_signed'),
  ('firm_admin', 'edit_annual_reasons_signed'),
  ('gst_manager', 'edit_annual_reasons_signed'),
  ('firm_admin', 'remove_annual_setoff_locked'),
  ('gst_manager', 'remove_annual_setoff_locked')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL
   AND key IN ('edit_annual_hsn_signed', 'edit_annual_reasons_signed', 'remove_annual_setoff_locked');

-- 2. Is this save only a part that stays open after the sign-off, by someone who holds its duty?
CREATE OR REPLACE FUNCTION public.annual_return_signed_part_ok(p_client_id uuid, p_doc_key text, p_old jsonb, p_new jsonb, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb := COALESCE(p_old, '{}'::jsonb);
  v_new jsonb := COALESCE(p_new, '{}'::jsonb);
  v_keys text[];
BEGIN
  IF p_actor IS NULL OR jsonb_typeof(v_old) <> 'object' OR jsonb_typeof(v_new) <> 'object' THEN
    RETURN false;
  END IF;
  IF p_doc_key = 'gstr9' THEN
    v_keys := ARRAY['t17', 't18', 'hsnPortal'];
    RETURN (v_old - v_keys) = (v_new - v_keys)
       AND public.gst_user_can(p_actor, 'edit_annual_hsn_signed', p_client_id);
  ELSIF p_doc_key = 'gstr9c' THEN
    v_keys := ARRAY['t6Reasons', 't8Reasons', 't10Reasons', 't13Reasons', 't15Reasons'];
    RETURN (v_old - v_keys) = (v_new - v_keys)
       AND public.gst_user_can(p_actor, 'edit_annual_reasons_signed', p_client_id);
  ELSIF p_doc_key = 'justifications' THEN
    -- An effect applied to a GSTR-9 table goes only by its Undo, on an open working.
    RETURN (v_old - 'lines') = (v_new - 'lines')
       AND jsonb_typeof(COALESCE(v_old -> 'lines', '{}'::jsonb)) = 'object'
       AND jsonb_typeof(COALESCE(v_new -> 'lines', '{}'::jsonb)) = 'object'
       AND (SELECT COALESCE(jsonb_object_agg(l.key, l.value -> 'effect'), '{}'::jsonb)
              FROM jsonb_each(COALESCE(v_old -> 'lines', '{}'::jsonb)) l
             WHERE l.value #>> '{effect,status}' = 'applied')
         = (SELECT COALESCE(jsonb_object_agg(l.key, l.value -> 'effect'), '{}'::jsonb)
              FROM jsonb_each(COALESCE(v_new -> 'lines', '{}'::jsonb)) l
             WHERE l.value #>> '{effect,status}' = 'applied')
       AND public.gst_user_can(p_actor, 'edit_annual_reasons_signed', p_client_id);
  END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.annual_return_signed_part_ok(uuid, text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- 3. Save only the named parts of a sheet, on the version loaded: what the app
--    sends for a signed-off working, so no other part of the sheet travels.
--    INVOKER, as save_annual_return_doc: the policies and the triggers decide.
CREATE OR REPLACE FUNCTION public.save_annual_return_doc_part(
  p_client_id uuid,
  p_financial_year text,
  p_doc_key text,
  p_keys text[],
  p_data jsonb,
  p_expected_version integer,
  p_updated_by text,
  p_action text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_version integer;
  v_part jsonb;
BEGIN
  SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_part
    FROM jsonb_each(p_data) e WHERE e.key = ANY (p_keys);
  PERFORM set_config('annual_return.force_history', 'off', true);
  PERFORM set_config('annual_return.action', COALESCE(p_action, ''), true);
  IF COALESCE(p_expected_version, 0) = 0 THEN
    INSERT INTO public.annual_return_docs (client_id, financial_year, doc_key, data, version, updated_by)
    VALUES (p_client_id, p_financial_year, p_doc_key, v_part, 1, p_updated_by)
    ON CONFLICT (client_id, financial_year, doc_key) DO NOTHING
    RETURNING version INTO v_version;
  ELSE
    UPDATE public.annual_return_docs
       SET data = (data - p_keys) || v_part,
           version = version + 1,
           updated_by = p_updated_by,
           updated_at = now()
     WHERE client_id = p_client_id
       AND financial_year = p_financial_year
       AND doc_key = p_doc_key
       AND version = p_expected_version
    RETURNING version INTO v_version;
  END IF;
  PERFORM set_config('annual_return.action', '', true);
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_VERSION_CONFLICT: % was changed by someone else.', p_doc_key
      USING ERRCODE = 'P0001';
  END IF;
  RETURN v_version;
END;
$$;
GRANT EXECUTE ON FUNCTION public.save_annual_return_doc_part(uuid, text, text, text[], jsonb, integer, text, text) TO anon, authenticated;

-- 4. The two save triggers: that part goes through, everything else as before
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
  v_part boolean := false;
BEGIN
  -- A row to lock even before anything was allotted or signed (a working's first save).
  INSERT INTO public.annual_return_periods (client_id, financial_year, status)
  VALUES (v_client, v_fy, 'not_started')
  ON CONFLICT (client_id, financial_year) DO NOTHING;
  SELECT p.status INTO v_status FROM public.annual_return_periods p
   WHERE p.client_id = v_client AND p.financial_year = v_fy
   FOR SHARE;
  -- HSN, reasons: open to their duties after the sign-off, the lock included, and nothing else with them (20261231100000).
  IF TG_OP = 'INSERT' THEN
    v_part := public.annual_return_signed_part_ok(v_client, NEW.doc_key, NULL, NEW.data, public.gst_verified_actor());
  ELSIF TG_OP = 'UPDATE' AND (NEW.client_id, NEW.financial_year, NEW.doc_key) = (OLD.client_id, OLD.financial_year, OLD.doc_key) THEN
    v_part := public.annual_return_signed_part_ok(v_client, NEW.doc_key, OLD.data, NEW.data, public.gst_verified_actor());
  END IF;
  IF v_status = 'locked' AND NOT v_part THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_LOCKED: FY % is locked for this client. Unlock it before editing.', v_fy
      USING ERRCODE = 'P0001';
  END IF;

  -- Under review: nobody edits, except the person it was returned to (20261219220000).
  v_refusal := public.annual_return_edit_refusal(v_client, v_fy, public.gst_verified_actor());
  IF v_refusal IS NOT NULL AND NOT v_part THEN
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
  v_status text;
BEGIN
  IF public.gst_internal_call() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Held while the sign-off changes, so a save and a Verify never cross.
  SELECT p.status INTO v_status FROM public.annual_return_periods p
   WHERE p.client_id = v_client AND p.financial_year = v_fy FOR SHARE;
  v_problem := public.annual_return_frozen_problem(v_client, v_fy);
  IF v_problem IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- 19 Dec 2026: a holder of Edit a verified working changes it, status as it is.
  IF v_status <> 'locked'
     AND public.gst_user_can(public.gst_verified_actor(), 'edit_annual_verified', v_client) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Review & lock stamps the Table 17 / ties check it ran (selfcheck.hsnCheck,
  -- tieCheck) on a verified working; nothing else in that sheet may change.
  IF TG_TABLE_NAME = 'annual_return_docs' AND TG_OP = 'UPDATE'
     AND NEW.doc_key = 'selfcheck' AND OLD.doc_key = 'selfcheck'
     AND v_status <> 'locked'
     AND (COALESCE(NEW.data, '{}'::jsonb) - 'hsnCheck' - 'tieCheck')
         IS NOT DISTINCT FROM (COALESCE(OLD.data, '{}'::jsonb) - 'hsnCheck' - 'tieCheck') THEN
    RETURN NEW;
  END IF;
  -- HSN and reasons stay open to their duties, the lock included (20261231100000).
  IF TG_TABLE_NAME = 'annual_return_docs' AND TG_OP <> 'DELETE' THEN
    IF TG_OP = 'INSERT' THEN
      IF public.annual_return_signed_part_ok(v_client, NEW.doc_key, NULL, NEW.data, public.gst_verified_actor()) THEN
        RETURN NEW;
      END IF;
    ELSIF (NEW.client_id, NEW.financial_year, NEW.doc_key) = (OLD.client_id, OLD.financial_year, OLD.doc_key)
          AND public.annual_return_signed_part_ok(v_client, NEW.doc_key, OLD.data, NEW.data, public.gst_verified_actor()) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'ANNUAL_RETURN_FROZEN: %', v_problem USING ERRCODE = 'P0001';
END;
$$;

-- 5. Removing a set-off of a locked working
CREATE OR REPLACE FUNCTION public.remove_annual_return_setoff(p_id uuid, p_by text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.annual_return_payable_setoffs%ROWTYPE;
BEGIN
  IF NULLIF(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: give a reason for removing a set-off.' USING ERRCODE = 'P0001';
  END IF;
  -- After the lock only a holder of the duty takes one off (20261231100000). The period
  -- is held while it goes, so a removal and a Lock never cross.
  SELECT * INTO s FROM public.annual_return_payable_setoffs WHERE id = p_id AND deleted_at IS NULL;
  IF FOUND THEN
    PERFORM 1 FROM public.annual_return_periods p
      WHERE p.client_id = s.client_id AND p.financial_year = s.financial_year FOR SHARE;
    IF EXISTS (SELECT 1 FROM public.annual_return_periods p
                WHERE p.client_id = s.client_id AND p.financial_year = s.financial_year AND p.status = 'locked')
       AND NOT public.gst_internal_call()
       AND NOT public.gst_user_can(public.gst_verified_actor(), 'remove_annual_setoff_locked', s.client_id) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: FY % is locked for this client; removing a set-off now needs the duty Remove a DRC-03 after the lock.', s.financial_year
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  UPDATE public.annual_return_payable_setoffs
     SET deleted_at = now(), deleted_by = p_by, delete_reason = p_reason
   WHERE id = p_id AND deleted_at IS NULL
  RETURNING * INTO s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: that set-off is not on record (or already removed).' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, row_label, kind, old_value, new_value, action, changed_by)
  VALUES
    (s.client_id, s.financial_year, 'payables', ARRAY[s.side, '#' || s.id::text],
     CASE WHEN s.method = 'drc03' THEN 'DRC-03 ' || COALESCE(s.reference, '') ELSE 'GSTR-3B ' || COALESCE(s.gstr3b_period, '') END,
     'setoff', to_jsonb(s), jsonb_build_object('reason', p_reason), 'Removed set-off', p_by);
END;
$$;
GRANT EXECUTE ON FUNCTION public.remove_annual_return_setoff(uuid, text, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- 6. Checks (each should return the value in its comment)
-- SELECT count(*) FROM public.gst_duties WHERE key IN ('edit_annual_hsn_signed', 'edit_annual_reasons_signed', 'remove_annual_setoff_locked');  -- 3
-- SELECT count(*) FROM pg_proc WHERE proname IN ('annual_return_docs_guard', 'annual_return_docs_verified_freeze') AND prosrc LIKE '%annual_return_signed_part_ok%';  -- 2

-- Annual Return (GSTR-9 / 9C): who may edit a signed-off working (Kunal, 19 Dec 2026).
--
-- "After prepared mark, GST manager or super admin can do changes without
-- changing in status and after verification of gst manager also, super admin
-- can do changes but junior cannot."
--
-- Two duties, never roles (Settings → User Control → Roles & Responsibilities):
--   edit_annual_prepared  Edit a prepared working   (Firm Admin, GST Manager)
--   edit_annual_verified  Edit a verified working   (Firm Admin)
-- ("super admin" in the firm's words is the Firm Admin login; superadmin is
-- the seller's login and holds no duty.)
--
-- The status stays as it is. Every edit is in annual_return_change_log as
-- before, and counts as a change since that sign-off: Verify and Review &
-- lock already make the signer acknowledge those changes
-- (annual_return_figure_changes, ANNUAL_RETURN_CHANGED_SINCE), and the app
-- flags the working "changed since prepared / verified".
--
-- Replaces two holds: 20261219220000's annual_return_edit_refusal (frozen from
-- Mark prepared for everyone) and 20261219200000's verified freeze
-- (annual_return_docs_verified_freeze, nobody until the verifier withdraws).
-- Locked stays locked for everyone. Safe to run twice. No row ids, no addresses.

SET lock_timeout = '10s';

-- 1. The duties (also in src/lib/duties/catalog.ts)
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('edit_annual_prepared', 'annual', 'Edit a prepared working', 'sensitive', 'module_annual_return', 'Change a GSTR-9 / 9C working after it is marked prepared, without taking it back; every change is logged and shown to the verifier', 446),
  ('edit_annual_verified', 'annual', 'Edit a verified working', 'critical', 'module_annual_return', 'Change a GSTR-9 / 9C working after it is verified, without withdrawing the verification; every change is logged and shown to the reviewer', 447)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once for the levels named (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'edit_annual_prepared'),
  ('gst_manager', 'edit_annual_prepared'),
  ('firm_admin', 'edit_annual_verified')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('edit_annual_prepared', 'edit_annual_verified');

-- 2. Who may edit a working now (read by annual_return_docs_guard and the capital goods register)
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
    IF public.gst_user_can(p_actor, 'edit_annual_prepared', p_client_id) THEN
      RETURN NULL;
    END IF;
    RETURN 'ANNUAL_RETURN_IN_REVIEW: returned to ' || COALESCE(v_name, 'the ' || v_p.returned_to)
      || ' for changes; only they can edit it until they submit it again.';
  END IF;
  -- 19 Dec 2026 (Kunal): after Mark prepared a holder of Edit a prepared working
  -- edits without the status changing; after Verify only a holder of Edit a
  -- verified working does. Every edit is in the change log and counts as a
  -- change since that sign-off, which the next signer must acknowledge.
  IF v_p.prepared_at IS NOT NULL AND v_p.verified_at IS NULL
     AND public.gst_user_can(p_actor, 'edit_annual_prepared', p_client_id) THEN
    RETURN NULL;
  END IF;
  IF v_p.verified_at IS NOT NULL
     AND public.gst_user_can(p_actor, 'edit_annual_verified', p_client_id) THEN
    RETURN NULL;
  END IF;
  IF v_p.prepared_at IS NOT NULL THEN
    RETURN 'ANNUAL_RETURN_IN_REVIEW: it is '
      || CASE WHEN v_p.verified_at IS NOT NULL THEN 'verified and waiting for review & lock' ELSE 'submitted for verification' END
      || COALESCE(' (' || v_p.review_started_by_name || ' is reviewing it)', '')
      || '; only someone with the duty Edit a ' || CASE WHEN v_p.verified_at IS NOT NULL THEN 'verified' ELSE 'prepared' END || ' working can edit it, or the reviewer returns it for changes.';
  END IF;
  RETURN NULL;
END;
$$;
-- Read only inside the definer triggers below; not callable from the app.
REVOKE ALL ON FUNCTION public.annual_return_edit_refusal(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- 3. The verified freeze of 20261219200000: a holder of Edit a verified working goes through.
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
      format('FY %s was verified by %s, so only someone with the duty Edit a verified working can change it, until %s withdraws the verification or it is returned for changes.',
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
  RAISE EXCEPTION 'ANNUAL_RETURN_FROZEN: %', v_problem USING ERRCODE = 'P0001';
END;
$$;

-- 4. Checks (each should return the value in its comment)
-- SELECT count(*) FROM public.gst_duties WHERE key IN ('edit_annual_prepared', 'edit_annual_verified');   -- 2
-- SELECT duty, array_agg(level::text ORDER BY level) FROM public.gst_level_duties
--  WHERE duty IN ('edit_annual_prepared', 'edit_annual_verified') GROUP BY duty;
--   -- edit_annual_prepared {firm_admin,gst_manager}, edit_annual_verified {firm_admin}
-- SELECT prosrc LIKE '%edit_annual_verified%' FROM pg_proc WHERE proname = 'annual_return_docs_verified_freeze';  -- t

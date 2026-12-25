-- Rule 86B: the client's decision not to pay the shortfall (Kunal, 25 Dec 2026).
--
-- A client may decide, and confirm by mail, not to pay the Rule 86B shortfall in
-- cash. The working records that decision on the GSTR-9 sheet (annual_return_docs
-- gstr9.r86bClient, with the mail's date, sender and subject): the shortfall and
-- its interest are still worked and shown, but no longer carried to Payables.
-- It is not an exception of Rule 86B.
--
-- 1. A new duty, Rule 86B: client's decision (exempt_annual_rule86b), ticked on
--    day one for the Firm Admin only.
-- 2. annual_return_docs_role_lock also guards gstr9.r86bClient by that duty,
--    from the signed-in person's session (gst_can). Internal calls pass.
-- Safe to run twice.

DO $$
BEGIN
  IF to_regprocedure('public.gst_can(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.annual_return_strip(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261211150000_annual_return_g1a_role_lock.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. The duty
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('exempt_annual_rule86b', 'annual', 'Rule 86B: client''s decision', 'critical', 'module_annual_return', 'Record a client''s mailed decision not to pay the Rule 86B shortfall; it is shown but no longer carried to Payables (not an exception of the rule)', 478)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'exempt_annual_rule86b')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('exempt_annual_rule86b');

-- ---------------------------------------------------------------------------
-- 2. The lock on the fields held by a duty
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_docs_role_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN OLD.data END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN NEW.data END;
  v_key text := CASE WHEN TG_OP = 'DELETE' THEN OLD.doc_key ELSE NEW.doc_key END;
  v_client uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.client_id ELSE NEW.client_id END;
BEGIN
  IF v_key = 'gstr9' THEN
    IF public.annual_return_strip(v_old -> 'g1a') IS DISTINCT FROM public.annual_return_strip(v_new -> 'g1a')
       AND NOT public.gst_can('edit_annual_gstr1a_effect', v_client) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (g1a) needs the duty GSTR-1A effect (Settings, User Control, Roles & Responsibilities).'
        USING ERRCODE = 'P0001';
    END IF;
    IF public.annual_return_strip(v_old -> 'prevFy') IS DISTINCT FROM public.annual_return_strip(v_new -> 'prevFy')
       AND NOT public.gst_can('edit_annual_prior_fy_supplies', v_client) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (prevFy) needs the duty Previous FY supplies in GSTR-9 (Settings, User Control, Roles & Responsibilities).'
        USING ERRCODE = 'P0001';
    END IF;
    IF public.annual_return_strip(v_old -> 'addl') IS DISTINCT FROM public.annual_return_strip(v_new -> 'addl')
       AND NOT public.gst_can('edit_annual_additional_liability', v_client) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (addl) needs the duty Additional liability in GSTR-9 (Settings, User Control, Roles & Responsibilities).'
        USING ERRCODE = 'P0001';
    END IF;
    IF public.annual_return_strip(v_old -> 'r86bClient') IS DISTINCT FROM public.annual_return_strip(v_new -> 'r86bClient')
       AND NOT public.gst_can('exempt_annual_rule86b', v_client) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (r86bClient) needs the duty Rule 86B: client''s decision (Settings, User Control, Roles & Responsibilities).'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Check:
--   SELECT key FROM gst_duties WHERE key = 'exempt_annual_rule86b';
--   SELECT prosrc LIKE '%r86bClient%' AS lock_ready FROM pg_proc WHERE proname = 'annual_return_docs_role_lock';

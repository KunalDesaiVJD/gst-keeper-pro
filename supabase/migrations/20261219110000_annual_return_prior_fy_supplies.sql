-- GSTR-9: an earlier FY's supplies declared in this FY's returns (17 Dec 2026).
--
-- GSTR-9 Tables 4 to 7 report the year's own values only. The portal's
-- system-computed Table 4 / 5 sums the year's GSTR-1s, so a supply of an
-- earlier FY declared in them (e.g. March's receipts in the April return)
-- sits there too. The working now takes it off on Outward reco > Previous FY
-- supplies (annual_return_docs gstr9.prevFy); its tax stays in Table 9.
--
-- 1. A new duty, Previous FY supplies in GSTR-9 (edit_annual_prior_fy_supplies),
--    ticked on day one for the Firm Admin and the GST Manager, like the
--    GSTR-1A effect.
-- 2. annual_return_docs_role_lock asks the duties, not the levels, for both
--    gstr9.g1a (edit_annual_gstr1a_effect) and gstr9.prevFy
--    (edit_annual_prior_fy_supplies), from the signed-in person's session
--    (gst_can), whatever level the save claims. Internal calls (service role,
--    SQL editor) pass. Nothing changes for anyone until a duty is ticked for
--    another role or person.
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
  ('edit_annual_prior_fy_supplies', 'annual', 'Previous FY supplies in GSTR-9', 'sensitive', 'module_annual_return', 'Take an earlier FY''s supplies declared in this FY''s returns off GSTR-9 Tables 4 and 5', 475)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- Day-one holders, seeded once per duty (seeded_at): a re-run never puts back
-- a tick the firm took off.
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'edit_annual_prior_fy_supplies'),
  ('gst_manager', 'edit_annual_prior_fy_supplies')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('edit_annual_prior_fy_supplies');

-- ---------------------------------------------------------------------------
-- 2. The lock on the two fields that change the portal's Tables 4 and 5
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
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Check (read only):
--   SELECT key, label FROM public.gst_duties WHERE key = 'edit_annual_prior_fy_supplies';
--   SELECT level FROM public.gst_level_duties WHERE duty = 'edit_annual_prior_fy_supplies';
--   SELECT prosrc LIKE '%prevFy%' AS lock_ready FROM pg_proc WHERE proname = 'annual_return_docs_role_lock';

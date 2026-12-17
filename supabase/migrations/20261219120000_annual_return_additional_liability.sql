-- GSTR-9: additional liability declared in Table 4, paid by DRC-03 (17 Dec 2026).
--
-- A supply of the year that the GSTR-1 / GSTR-3B never declared may be declared
-- in GSTR-9 Table 4 (the form's note on Part II), its tax paid through DRC-03.
-- The working now holds it on Outward reco > Additional liability
-- (annual_return_docs gstr9.addl): added to Table 4 and to Table 9's payable.
--
-- 1. A new duty, Additional liability in GSTR-9 (edit_annual_additional_liability),
--    ticked on day one for the Firm Admin and the GST Manager.
-- 2. annual_return_docs_role_lock also guards gstr9.addl by that duty
--    (g1a and prevFy as in 20261219110000).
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
  ('edit_annual_additional_liability', 'annual', 'Additional liability in GSTR-9', 'sensitive', 'module_annual_return', 'Declare in GSTR-9 Table 4 a supply the GSTR-1 / 3B left out, its tax paid by DRC-03', 476)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- Day-one holders, seeded once per duty (seeded_at): a re-run never puts back
-- a tick the firm took off.
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'edit_annual_additional_liability'),
  ('gst_manager', 'edit_annual_additional_liability')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('edit_annual_additional_liability');

-- ---------------------------------------------------------------------------
-- 2. The lock on the fields that change the portal's Tables 4 and 5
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
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Check (read only):
--   SELECT key, label FROM public.gst_duties WHERE key = 'edit_annual_additional_liability';
--   SELECT level FROM public.gst_level_duties WHERE duty = 'edit_annual_additional_liability';
--   SELECT prosrc LIKE '%addl%' AS lock_ready FROM pg_proc WHERE proname = 'annual_return_docs_role_lock';

-- Rule 42 / 43: the year's final ITC reversal typed over the computed one (Kunal, 31 Dec 2026;
-- docs/GSTR9_9C_WORKINGS.md section 71).
--
-- 1. A new duty, Override Rule 42 / 43 reversal (override_annual_rule4243), ticked on day one for the
--    Firm Admin only; any role can be given it in Settings > User Control > Roles & Responsibilities.
-- 2. annual_return_docs_role_lock also guards gstr9.r42.over42 / over43 by that duty, from the signed-in
--    person's session, and refuses one with no reason or a minus figure. Everything else in it is as
--    20261225100000 left it.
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
  ('override_annual_rule4243', 'annual', 'Override Rule 42 / 43 reversal', 'critical', 'module_annual_return', 'Type the year''s final Rule 42 / 43 ITC reversal over the computed one, with a reason; it goes to GSTR-9 7C / 7D, Payables and interest', 479)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'override_annual_rule4243')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('override_annual_rule4243');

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
  v_over text;
  v_typed jsonb;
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
    FOREACH v_over IN ARRAY ARRAY['over42', 'over43'] LOOP
      CONTINUE WHEN public.annual_return_strip(v_old -> 'r42' -> v_over) IS NOT DISTINCT FROM public.annual_return_strip(v_new -> 'r42' -> v_over);
      IF NOT public.gst_can('override_annual_rule4243', v_client) THEN
        RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (r42.%) needs the duty Override Rule 42 / 43 reversal (Settings, User Control, Roles & Responsibilities).', v_over
          USING ERRCODE = 'P0001';
      END IF;
      v_typed := v_new -> 'r42' -> v_over;
      IF jsonb_typeof(v_typed) = 'object' THEN
        IF length(btrim(coalesce(v_typed ->> 'reason', ''))) < 10 THEN
          RAISE EXCEPTION 'A Rule 42 / 43 reversal typed over the computed figure needs a reason of at least 10 characters.' USING ERRCODE = 'P0001';
        END IF;
        IF jsonb_typeof(v_typed -> 't') IS DISTINCT FROM 'object'
           OR EXISTS (SELECT 1 FROM jsonb_each(v_typed -> 't') e
                       WHERE e.key IN ('i', 'c', 's', 'x') AND jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}')::numeric < 0) THEN
          RAISE EXCEPTION 'A Rule 42 / 43 reversal cannot be a minus figure.' USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END LOOP;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Check (both true):
--   SELECT EXISTS (SELECT 1 FROM gst_level_duties WHERE duty = 'override_annual_rule4243') AS duty_ready,
--          (SELECT prosrc LIKE '%override_annual_rule4243%' FROM pg_proc WHERE proname = 'annual_return_docs_role_lock') AS lock_ready;

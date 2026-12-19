-- GSTR-9 / 9C: interest u/s 50 up to a date a person enters (19 Dec 2026, Kunal).
--
-- Every interest figure the annual workings carry to Payables (Rule 42 short periods and true-up,
-- Rule 43, the carpet-area working, Rule 86B, write-offs) is shown line by line and runs up to one
-- date per client and FY. With no date each keeps its default (the due date of the GSTR-3B the
-- true-up goes into; 31 December after the year for Rule 86B). docs/GSTR9_9C_WORKINGS.md §27,
-- src/lib/gstr9/interest50.ts.
--
-- The date is not a figure of the return: it is kept here, outside annual_return_docs, so a
-- verified, under-review or locked working keeps it open (interest runs to the day of payment).
--
--  1. annual_return_interest_dates: one row per client and FY (none = defaults); staff read it.
--  2. annual_return_interest_date_log: every change, who and when (staff read it).
--  3. Duty set_annual_interest_date (Settings, User Control, Roles & Responsibilities), ticked
--     once for the Firm Admin, the GST Manager and employees.
--  4. annual_return_interest_date_set(client, FY, date): the only write; NULL clears it.
--
-- Safe to run twice. Names no address, firm or row id.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.gst_require(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.gst_client_in_scope(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261125140000_staff_client_allotment.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. The date
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_return_interest_dates (
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  interest_to    date NOT NULL,
  set_by         uuid,
  set_by_name    text,
  set_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, financial_year)
);
COMMENT ON TABLE public.annual_return_interest_dates IS
  'GSTR-9 / 9C: interest u/s 50 runs to this date in every interest line of the working (interest50.ts). Written only by annual_return_interest_date_set.';

CREATE TABLE IF NOT EXISTS public.annual_return_interest_date_log (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL,
  old_date       date,
  new_date       date,
  user_id        uuid,
  user_name      text
);
CREATE INDEX IF NOT EXISTS annual_return_interest_date_log_client_idx
  ON public.annual_return_interest_date_log (client_id, financial_year, at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['annual_return_interest_dates', 'annual_return_interest_date_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS gst_session_staff_read ON public.%I', t);
    EXECUTE format('CREATE POLICY gst_session_staff_read ON public.%I FOR SELECT TO anon, authenticated USING ((SELECT public.gst_is_staff()))', t);
    EXECUTE format('DROP POLICY IF EXISTS staff_client_scope_guard ON public.%I', t);
    EXECUTE format($p$CREATE POLICY staff_client_scope_guard ON public.%I AS RESTRICTIVE FOR ALL TO public
      USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
             AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
      WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
             AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))$p$, t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE public.annual_return_interest_date_log_id_seq TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Duty (mirrors src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('set_annual_interest_date', 'annual', 'Set the interest date', 'routine', 'module_annual_return',
   'Enter the date interest u/s 50 runs to in a GSTR-9 / 9C working (Rule 42 / 43, Rule 86B, write-offs, Payables); open even when the working is verified, as it is not a figure of the return', 446)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'set_annual_interest_date'), ('gst_manager', 'set_annual_interest_date'), ('employee', 'set_annual_interest_date'))
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now() WHERE key = 'set_annual_interest_date' AND seeded_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. The only write
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_return_interest_date_set(
  p_client_id uuid, p_financial_year text, p_interest_to date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := public.gst_verified_actor();
  v_name  text;
  v_start date;
  v_old   date;
BEGIN
  PERFORM public.gst_require('set_annual_interest_date', p_client_id);
  IF p_financial_year IS NULL OR p_financial_year !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_BAD_FY: %', p_financial_year USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  v_start := make_date(left(p_financial_year, 4)::int, 4, 1);
  IF p_interest_to IS NOT NULL AND (p_interest_to < v_start OR p_interest_to > (v_start + interval '8 years')::date) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_BAD_DATE: the interest date has to fall between % and % for FY %.',
      to_char(v_start, 'DD-MM-YYYY'), to_char((v_start + interval '8 years')::date, 'DD-MM-YYYY'), p_financial_year
      USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), '') INTO v_name
    FROM public.profiles WHERE user_id = v_uid LIMIT 1;

  SELECT interest_to INTO v_old FROM public.annual_return_interest_dates
   WHERE client_id = p_client_id AND financial_year = p_financial_year FOR UPDATE;
  IF v_old IS NOT DISTINCT FROM p_interest_to THEN
    RETURN jsonb_build_object('interest_to', p_interest_to, 'changed', false);
  END IF;

  IF p_interest_to IS NULL THEN
    DELETE FROM public.annual_return_interest_dates WHERE client_id = p_client_id AND financial_year = p_financial_year;
  ELSE
    INSERT INTO public.annual_return_interest_dates (client_id, financial_year, interest_to, set_by, set_by_name, set_at)
    VALUES (p_client_id, p_financial_year, p_interest_to, v_uid, COALESCE(v_name, 'Staff'), now())
    ON CONFLICT (client_id, financial_year) DO UPDATE
      SET interest_to = excluded.interest_to, set_by = excluded.set_by, set_by_name = excluded.set_by_name, set_at = excluded.set_at;
  END IF;
  INSERT INTO public.annual_return_interest_date_log (client_id, financial_year, old_date, new_date, user_id, user_name)
  VALUES (p_client_id, p_financial_year, v_old, p_interest_to, v_uid, COALESCE(v_name, 'Staff'));
  RETURN jsonb_build_object('interest_to', p_interest_to, 'changed', true, 'set_by_name', COALESCE(v_name, 'Staff'));
END;
$$;
REVOKE ALL ON FUNCTION public.annual_return_interest_date_set(uuid, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_interest_date_set(uuid, text, date) TO anon, authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

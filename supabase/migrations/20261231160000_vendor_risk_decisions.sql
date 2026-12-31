-- Vendor GSTIN Risk Report: a person's answer on a vendor is kept, so the report does not ask again
-- (Kunal, 31 Dec 2026). docs/VENDOR_GSTIN_RISK.md §8.
--
--   1. Duty decide_vendor_risk (Firm Admin and GST Manager to start with; Settings -> User Control ->
--      Roles & Responsibilities).
--   2. vendor_risk_decisions: one row per answer, for one client, year, vendor GSTIN and point. Append
--      only: the latest row of a point counts, and taking an answer back is a row too ('withdrawn'), so
--      the table is its own log.
--   3. vendor_exemptions: a vendor of an e-invoice exempt class. A fact about the vendor, the same for
--      every client and year, so it carries no client. Its log is the 'exempt' / 'withdrawn' rows of 2.
--   4. vendor_risk_decide: the only writer of both.
--
-- What an answer does to the report (settled, waiting, asked again when the amount grows) is decided in
-- src/lib/vendorRisk/decisions.ts. Safe to run twice. Names no address, firm or row id.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. The duty -----------------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('decide_vendor_risk', 'reports', 'Decide on a vendor risk', 'sensitive', 'module_reports', 'Record or take back the answer on a point of the Vendor GSTIN Risk Report (IRN seen, exempt, ITC reversed), so it is not asked again', 452)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once for the levels named (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'decide_vendor_risk'),
  ('gst_manager', 'decide_vendor_risk')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key = 'decide_vendor_risk';

-- 2. The answers ----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vendor_risk_decisions (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year  text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  -- As it stands in the books: a wrong GSTIN is one of the points decided.
  gstin           text NOT NULL CHECK (gstin = upper(btrim(gstin)) AND length(gstin) BETWEEN 1 AND 40),
  point           text NOT NULL CHECK (point ~ '^[A-Z][A-Z0-9_]{2,39}$'),
  answer          text NOT NULL CHECK (answer IN ('irn_seen', 'exempt', 'stands', 'itc_out', 'given_up', 'corrected', 'waiting', 'withdrawn')),
  note            text CHECK (length(note) <= 500),
  exemption       text CHECK (exemption IN ('sez_unit', 'banking', 'gta', 'passenger_transport', 'cinema', 'government', 'other')),
  -- The ITC the point turned on when it was answered: the report asks again once it grows.
  amount          numeric(16,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  look_again_on   date,
  decided_by      uuid,
  decided_by_name text,
  decided_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((answer = 'exempt') = (exemption IS NOT NULL)),
  CHECK ((answer = 'waiting') = (look_again_on IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS vendor_risk_decisions_point_idx
  ON public.vendor_risk_decisions (client_id, financial_year, gstin, point, id DESC);
COMMENT ON TABLE public.vendor_risk_decisions IS
  'Vendor GSTIN Risk Report: a person''s answer on one point of one vendor, append only; the latest row of a point counts. Written only by vendor_risk_decide.';

ALTER TABLE public.vendor_risk_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_risk_decisions FROM anon, authenticated;
GRANT SELECT ON public.vendor_risk_decisions TO anon, authenticated;
GRANT ALL ON public.vendor_risk_decisions TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.vendor_risk_decisions;
CREATE POLICY gst_session_staff_read ON public.vendor_risk_decisions FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.vendor_risk_decisions;
CREATE POLICY staff_client_scope_guard ON public.vendor_risk_decisions AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));
SELECT public.live_attach('vendor_risk_decisions', 'returns');

-- 3. Exempt vendors, for every client ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vendor_exemptions (
  gstin       text PRIMARY KEY CHECK (gstin ~ '^[0-9A-Z]{15}$'),
  exemption   text NOT NULL CHECK (exemption IN ('sez_unit', 'banking', 'gta', 'passenger_transport', 'cinema', 'government', 'other')),
  note        text CHECK (length(note) <= 500),
  set_by      uuid,
  set_by_name text,
  set_at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.vendor_exemptions IS
  'Vendors the firm recorded as an e-invoice exempt class (Notification 13/2020-CT), the same for every client. Written only by vendor_risk_decide.';
ALTER TABLE public.vendor_exemptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_exemptions FROM anon, authenticated;
GRANT SELECT ON public.vendor_exemptions TO anon, authenticated;
GRANT ALL ON public.vendor_exemptions TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.vendor_exemptions;
CREATE POLICY gst_session_staff_read ON public.vendor_exemptions FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
SELECT public.live_attach('vendor_exemptions', 'returns');

-- 4. The one writer -----------------------------------------------------------------------------------
-- p_items: [{"gstin": "...", "point": "...", "amount": 0, "seen": 12}]; "seen" is the id of the answer the
-- screen showed for the point (null when none), so nobody writes over an answer they have not read.
-- All or nothing. Returns the number written.
CREATE OR REPLACE FUNCTION public.vendor_risk_decide(
  p_client uuid, p_fy text, p_items jsonb, p_answer text,
  p_note text DEFAULT NULL, p_look_again_on date DEFAULT NULL, p_exemption text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid;
  v_name text;
  v_note text := nullif(btrim(COALESCE(p_note, '')), '');
  v_n integer := 0;
  v_i record;
  v_last record;
  v_g text;
BEGIN
  PERFORM public.gst_require('decide_vendor_risk', p_client);
  IF p_client IS NULL OR NOT public.gst_client_in_scope(p_client) THEN
    RAISE EXCEPTION 'This client is not open to you.' USING ERRCODE = '42501';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Choose between 1 and 1,000 points.' USING ERRCODE = 'P0001';
  END IF;
  IF p_answer IN ('stands', 'itc_out') AND length(COALESCE(v_note, '')) < 5 THEN
    RAISE EXCEPTION 'Say in the note what this rests on.' USING ERRCODE = 'P0001';
  END IF;
  IF p_answer = 'waiting' AND (p_look_again_on IS NULL OR p_look_again_on <= (now() AT TIME ZONE 'Asia/Kolkata')::date
      OR p_look_again_on > (now() AT TIME ZONE 'Asia/Kolkata')::date + 366) THEN
    RAISE EXCEPTION 'Give the day to look again: a later day, within a year.' USING ERRCODE = 'P0001';
  END IF;

  v_actor := public.gst_verified_actor();
  SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  -- One writer of a client's answers at a time, then of the exempt list (always in this order).
  PERFORM pg_advisory_xact_lock(hashtextextended('vendor_risk_decisions:' || p_client::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('vendor_exemptions', 0));

  FOR v_i IN
    SELECT DISTINCT ON (upper(btrim(x.gstin)), x.point) upper(btrim(x.gstin)) AS gstin, x.point, x.amount, x.seen
      FROM jsonb_to_recordset(p_items) AS x(gstin text, point text, amount numeric, seen bigint)
     ORDER BY 1, 2
  LOOP
    v_g := v_i.gstin;
    IF p_answer IN ('irn_seen', 'exempt') AND v_i.point <> 'EINVOICE' THEN
      RAISE EXCEPTION 'This answer is only for the e-invoice point.' USING ERRCODE = 'P0001';
    END IF;
    SELECT d.id, d.answer, d.decided_by_name INTO v_last
      FROM public.vendor_risk_decisions d
     WHERE d.client_id = p_client AND d.financial_year = p_fy AND d.gstin = v_g AND d.point = v_i.point
     ORDER BY d.id DESC LIMIT 1;
    IF v_last.id IS DISTINCT FROM v_i.seen THEN
      RAISE EXCEPTION '% was answered by % meanwhile. Refresh the report and look again; nothing was saved.', v_g, COALESCE(v_last.decided_by_name, 'someone else') USING ERRCODE = 'P0001';
    END IF;
    IF p_answer = 'withdrawn' AND COALESCE(v_last.answer, 'withdrawn') = 'withdrawn'
       AND NOT (v_i.point = 'EINVOICE' AND EXISTS (SELECT 1 FROM public.vendor_exemptions e WHERE e.gstin = v_g)) THEN
      RAISE EXCEPTION 'There is no answer on % to take back.', v_g USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.vendor_risk_decisions
      (client_id, financial_year, gstin, point, answer, note, exemption, amount, look_again_on, decided_by, decided_by_name)
    VALUES (p_client, p_fy, v_g, v_i.point, p_answer, v_note, CASE WHEN p_answer = 'exempt' THEN p_exemption END,
            round(greatest(COALESCE(v_i.amount, 0), 0), 2), CASE WHEN p_answer = 'waiting' THEN p_look_again_on END, v_actor, v_name);
    IF p_answer = 'exempt' THEN
      INSERT INTO public.vendor_exemptions (gstin, exemption, note, set_by, set_by_name)
      VALUES (v_g, p_exemption, v_note, v_actor, v_name)
      ON CONFLICT (gstin) DO UPDATE SET exemption = excluded.exemption, note = excluded.note,
        set_by = excluded.set_by, set_by_name = excluded.set_by_name, set_at = now();
    ELSIF p_answer = 'withdrawn' AND v_i.point = 'EINVOICE' AND COALESCE(v_last.answer, 'exempt') IN ('exempt', 'withdrawn') THEN
      -- Taking back another answer (IRN seen) here leaves an exemption recorded elsewhere alone.
      DELETE FROM public.vendor_exemptions WHERE gstin = v_g;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.vendor_risk_decide(uuid, text, jsonb, text, text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vendor_risk_decide(uuid, text, jsonb, text, text, date, text) TO anon, authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

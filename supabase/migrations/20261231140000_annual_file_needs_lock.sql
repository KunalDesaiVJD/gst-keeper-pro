-- GSTR-9 / 9C is filed only once its working is Reviewed & locked (the firm, 30 Dec 2026):
-- "make sure without lock, 9 or 9c should not be filed."
--
-- docs/GSTR9_9C_WORKINGS.md §61. From FY 2025-26 (the first year prepared here to the lock).
--
--   1. The filed STATUS (GSTR9_STATUS / GSTR9C_STATUS) is saved for an open working too, so a
--      return filed without the lock is seen. The filed PDF and the filed figures still wait for
--      the lock (20261218130000).
--   2. annual_filed_lock_marks(fy): each filed return whose working was not locked on the day it
--      was filed ('without_lock'), or is open again since ('open_after_filing').
--   3. The administrator is alerted when either happens (admin_alerts, kind 'annual_lock').
--   4. annual_filing_lock_state(gstin, fy): what the GST Keeper Helper asks before the portal's
--      file button. Policy annual_file_needs_lock (Settings -> Controls): strict stops it, warn
--      lets the person go on with a reason, off does nothing.
--   5. An exception is given by the duty allow_annual_filing_unlocked with a reason, for 2 days.
--
-- Safe to run twice. Names no address, firm or row id.

SET lock_timeout = '10s';

-- 1. The filed status is no longer refused while the working is open ---------------------------
CREATE OR REPLACE FUNCTION public.annual_filed_pull_refusal(p_client uuid, p_period text, p_return_type text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_y int;
  v_fy text;
  v_status text;
  v_data boolean;
BEGIN
  IF p_return_type IS NULL OR p_return_type NOT IN ('GSTR9_PDF', 'GSTR9C_PDF', 'GSTR9_FILED') THEN
    RETURN NULL;
  END IF;
  IF p_client IS NULL OR p_period IS NULL OR p_period !~ '^03/[0-9]{4}$' THEN
    RETURN NULL;
  END IF;
  v_y := substr(p_period, 4)::int;
  v_fy := (v_y - 1)::text || '-' || right(v_y::text, 2);

  SELECT p.status INTO v_status
  FROM public.annual_return_periods p
  WHERE p.client_id = p_client AND p.financial_year = v_fy
  ORDER BY (p.status = 'locked') DESC
  LIMIT 1;

  IF v_status = 'locked' THEN
    RETURN NULL;
  END IF;

  IF p_return_type = 'GSTR9_FILED' THEN
    v_data := COALESCE(v_status, 'not_started') <> 'not_started'
      OR EXISTS (SELECT 1 FROM public.annual_return_docs d WHERE d.client_id = p_client AND d.financial_year = v_fy);
    IF NOT v_data THEN
      RETURN NULL;
    END IF;
  END IF;

  RETURN 'GSTR-9 / 9C of FY ' || v_fy || ': the working is not reviewed and locked. '
    || 'Lock the working first; the filed return and its PDF are pulled only after that.';
END;
$$;
REVOKE ALL ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filed_pull_refusal(uuid, text, text) TO anon, authenticated, service_role;

-- 2. The switch and the duty -------------------------------------------------------------------
INSERT INTO public.gst_policy_defs (key, module, label, kind, allowed, default_value, per_client, locked, risk, help, sort) VALUES
  ('annual_file_needs_lock', 'Annual Return', 'GSTR-9 / 9C filed only after the lock', 'choice',
   '{"values":["strict","warn","off"]}', '"strict"', false, false,
   'A return filed before Review & lock goes to the portal without the second and third person''s check.',
   'Strict: the GST Keeper Helper (with extension 0.21.16 or later) stops the portal''s file button for GSTR-9 / 9C until the working is reviewed and locked, or an exception is given. Warn: the person may go on after giving a reason. Off: the portal is not touched. A return filed without the lock is marked and alerted in every case.', 105)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, label = excluded.label, kind = excluded.kind,
  allowed = excluded.allowed, default_value = excluded.default_value, per_client = excluded.per_client,
  locked = excluded.locked, risk = excluded.risk, help = excluded.help, sort = excluded.sort;
UPDATE public.gst_policy_defs SET enforced = true, enforced_where = 'annual_filing_lock_state(), read by the GST Keeper Helper on the portal''s GSTR-9 / 9C pages'
 WHERE key = 'annual_file_needs_lock';

INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('allow_annual_filing_unlocked', 'annual', 'Allow filing without the lock', 'critical', 'module_annual_return', 'Let one client''s GSTR-9 / 9C be filed before its working is reviewed and locked, with a reason, for 2 days; it is recorded and alerted', 451)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once for the level named (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'allow_annual_filing_unlocked')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key = 'allow_annual_filing_unlocked';

-- 3. Exceptions: who let it be filed unlocked, why, until when ----------------------------------
CREATE TABLE IF NOT EXISTS public.annual_filing_exceptions (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  source         text NOT NULL DEFAULT 'duty' CHECK (source IN ('duty', 'warning')),
  reason         text NOT NULL CHECK (length(btrim(reason)) >= 10),
  given_by       uuid,
  given_by_name  text,
  given_at       timestamptz NOT NULL DEFAULT now(),
  valid_until    timestamptz NOT NULL,
  revoked_at     timestamptz,
  revoked_by_name text
);
CREATE INDEX IF NOT EXISTS annual_filing_exceptions_client_idx ON public.annual_filing_exceptions (client_id, financial_year, given_at DESC);
COMMENT ON TABLE public.annual_filing_exceptions IS
  'GSTR-9 / 9C allowed to be filed before the working is locked: by the duty allow_annual_filing_unlocked, or past the warning when the policy is warn. Written only by annual_filing_exception_set / _revoke / annual_filing_warning_passed.';
ALTER TABLE public.annual_filing_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_filing_exceptions FROM anon, authenticated;
GRANT SELECT ON public.annual_filing_exceptions TO anon, authenticated;
GRANT ALL ON public.annual_filing_exceptions TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_filing_exceptions;
CREATE POLICY gst_session_staff_read ON public.annual_filing_exceptions FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_filing_exceptions;
CREATE POLICY staff_client_scope_guard ON public.annual_filing_exceptions AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));
SELECT public.live_attach('annual_filing_exceptions', 'annual');

-- 4. Was it locked? -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_lock_rule_applies(p_fy text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT COALESCE(p_fy ~ '^\d{4}-\d{2}$' AND p_fy >= '2025-26', false);
$$;

-- Locked at any moment of that day (India). The portal gives the day of filing, not the hour, so
-- a day on which it was locked for a while is not held against anyone. NULL = no day given.
CREATE OR REPLACE FUNCTION public.annual_locked_on(p_client uuid, p_fy text, p_on date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH d AS (SELECT (p_on::timestamp AT TIME ZONE 'Asia/Kolkata') AS d0, ((p_on + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS d1),
  ev AS (
    SELECT l.id, l.changed_at, l.new_value ->> 'stage' AS stage
      FROM public.annual_return_change_log l
     WHERE l.client_id = p_client AND l.financial_year = p_fy AND l.doc_key = 'period'
       AND jsonb_typeof(l.new_value) = 'object' AND l.new_value ? 'stage')
  SELECT CASE WHEN p_on IS NULL THEN NULL ELSE
    EXISTS (SELECT 1 FROM ev, d WHERE ev.stage = 'locked' AND ev.changed_at >= d.d0 AND ev.changed_at < d.d1)
    OR COALESCE((SELECT ev.stage = 'locked' FROM ev, d WHERE ev.changed_at < d.d0 ORDER BY ev.changed_at DESC, ev.id DESC LIMIT 1), false)
    -- A lock from before the log kept them.
    OR EXISTS (SELECT 1 FROM public.annual_return_periods p, d
                WHERE p.client_id = p_client AND p.financial_year = p_fy AND p.status = 'locked' AND p.locked_at < d.d1)
  END;
$$;
REVOKE ALL ON FUNCTION public.annual_locked_on(uuid, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.annual_locked_on(uuid, text, date) TO service_role;

-- NULL = in order; 'without_lock' = filed on a day it was never locked; 'open_after_filing' = it was locked, and is open now.
CREATE OR REPLACE FUNCTION public.annual_filed_lock_mark(p_client uuid, p_fy text, p_on date)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_locked boolean := EXISTS (SELECT 1 FROM public.annual_return_periods
                               WHERE client_id = p_client AND financial_year = p_fy AND status = 'locked');
  v_then boolean;
BEGIN
  IF NOT public.annual_lock_rule_applies(p_fy) THEN RETURN NULL; END IF;
  v_then := public.annual_locked_on(p_client, p_fy, p_on);
  IF v_locked THEN
    RETURN CASE WHEN v_then = false THEN 'without_lock' END;
  END IF;
  RETURN CASE WHEN v_then THEN 'open_after_filing' ELSE 'without_lock' END;
END;
$$;
REVOKE ALL ON FUNCTION public.annual_filed_lock_mark(uuid, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.annual_filed_lock_mark(uuid, text, date) TO service_role;

-- A stored portal row that says filed (as filedStatus.ts reads it).
CREATE OR REPLACE FUNCTION public.annual_row_filed(p_status text, p_arn text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT COALESCE(p_status, '') !~* '^PULL FAILED'
     AND (COALESCE(btrim(p_status), '') ~* '^(filed|fil)\M'
          OR (COALESCE(btrim(p_arn), '') <> '' AND COALESCE(btrim(p_status), '') !~* '^(not filed|nf)\M'));
$$;

CREATE OR REPLACE FUNCTION public.annual_row_return(p_return_type text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN p_return_type IN ('GSTR9_STATUS', 'GSTR9_CALC', 'GSTR9_FILED') THEN 'GSTR-9'
              WHEN p_return_type = 'GSTR9C_STATUS' THEN 'GSTR-9C' END;
$$;

CREATE OR REPLACE FUNCTION public.annual_filed_lock_marks(p_fy text)
RETURNS TABLE (client_id uuid, return_kind text, filed_on date, mark text, exception_reason text, exception_by text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH f AS (
    SELECT r.client_id, public.annual_row_return(r.return_type) AS kind, max(r.filed_date::date) AS filed_on
      FROM public.gst_filed_returns r
     WHERE (SELECT public.gst_is_staff()) AND public.annual_lock_rule_applies(p_fy)
       AND r.period_month = '03/' || (left(p_fy, 4)::int + 1)::text
       AND r.return_type IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_CALC', 'GSTR9_FILED')
       AND public.annual_row_filed(r.status, r.arn)
     GROUP BY 1, 2),
  m AS (SELECT f.*, public.annual_filed_lock_mark(f.client_id, p_fy, f.filed_on) AS mark
          FROM f WHERE public.gst_client_in_scope(f.client_id))
  SELECT m.client_id, m.kind, m.filed_on, m.mark, e.reason, e.given_by_name
    FROM m
    LEFT JOIN LATERAL (
      SELECT x.reason, x.given_by_name FROM public.annual_filing_exceptions x
       WHERE m.mark = 'without_lock' AND x.client_id = m.client_id AND x.financial_year = p_fy
         AND (m.filed_on IS NULL OR ((x.given_at AT TIME ZONE 'Asia/Kolkata')::date <= m.filed_on
              AND (COALESCE(x.revoked_at, x.valid_until) AT TIME ZONE 'Asia/Kolkata')::date >= m.filed_on))
       ORDER BY x.given_at DESC LIMIT 1) e ON true
   WHERE m.mark IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.annual_filed_lock_marks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filed_lock_marks(text) TO anon, authenticated, service_role;

-- 5. What the Helper asks before the portal's file button ----------------------------------------
CREATE OR REPLACE FUNCTION public.annual_filing_exception_live(p_client uuid, p_fy text)
RETURNS public.annual_filing_exceptions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT x.* FROM public.annual_filing_exceptions x
   WHERE x.client_id = p_client AND x.financial_year = p_fy AND x.revoked_at IS NULL AND x.valid_until > now()
   ORDER BY x.given_at DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.annual_filing_exception_live(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.annual_filing_exception_live(uuid, text) TO service_role;

-- state: ok (locked) | exception | not_locked | no_working | no_client | not_covered | off.
-- Only not_locked holds the button; every other answer lets it go.
CREATE OR REPLACE FUNCTION public.annual_filing_lock_state(p_gstin text, p_fy text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode text;
  v_c record;
  v_p public.annual_return_periods%ROWTYPE;
  v_sheets int;
  v_stage text;
  v_x public.annual_filing_exceptions;
BEGIN
  IF NOT public.gst_is_staff() THEN
    RAISE EXCEPTION 'Only a signed-in staff member may ask this.' USING ERRCODE = '42501';
  END IF;
  v_mode := COALESCE(public.gst_policy_mode('annual_file_needs_lock'), 'strict');
  IF v_mode = 'off' THEN RETURN jsonb_build_object('state', 'off', 'mode', v_mode); END IF;
  IF NOT public.annual_lock_rule_applies(p_fy) THEN RETURN jsonb_build_object('state', 'not_covered', 'mode', v_mode); END IF;

  -- A GSTIN held twice counts as locked when either is.
  SELECT c.id, c.name INTO v_c
    FROM public.clients c
    LEFT JOIN public.annual_return_periods p ON p.client_id = c.id AND p.financial_year = p_fy
   WHERE upper(btrim(c.gstin)) = upper(btrim(p_gstin))
   ORDER BY (p.status = 'locked') DESC NULLS LAST, (p.id IS NOT NULL) DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'no_client', 'mode', v_mode); END IF;

  SELECT * INTO v_p FROM public.annual_return_periods WHERE client_id = v_c.id AND financial_year = p_fy;
  SELECT count(*)::int INTO v_sheets FROM public.annual_return_docs WHERE client_id = v_c.id AND financial_year = p_fy;
  v_stage := public.annual_return_stage(COALESCE(v_p.status, 'not_started'), v_p.returned_at, v_p.verified_at, v_p.prepared_at, v_sheets);
  IF v_stage = 'locked' THEN RETURN jsonb_build_object('state', 'ok', 'mode', v_mode); END IF;
  IF v_stage = 'not_started' THEN RETURN jsonb_build_object('state', 'no_working', 'mode', v_mode); END IF;

  v_x := public.annual_filing_exception_live(v_c.id, p_fy);
  IF v_x.id IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'exception', 'mode', v_mode, 'by', v_x.given_by_name, 'reason', v_x.reason);
  END IF;
  RETURN jsonb_build_object('state', 'not_locked', 'mode', v_mode, 'client', v_c.name, 'stage', v_stage,
    'waiting_on', CASE v_stage
      WHEN 'sent_back' THEN COALESCE(v_p.returned_to_name, CASE WHEN v_p.returned_to = 'verifier' THEN v_p.verifier_name ELSE v_p.preparer_name END)
      WHEN 'prepared' THEN v_p.verifier_name
      WHEN 'verified' THEN v_p.reviewer_name
      ELSE v_p.preparer_name END);
END;
$$;
REVOKE ALL ON FUNCTION public.annual_filing_lock_state(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filing_lock_state(text, text) TO anon, authenticated, service_role;

-- 6. The administrator's alerts -------------------------------------------------------------------
ALTER TABLE public.admin_alerts DROP CONSTRAINT IF EXISTS admin_alerts_kind_check;
ALTER TABLE public.admin_alerts ADD CONSTRAINT admin_alerts_kind_check
  CHECK (kind IN ('new_client', 'many_ips', 'new_user', 'annual_lock'));

CREATE OR REPLACE FUNCTION public.admin_alert_annual_lock(p_client uuid, p_title text, p_detail text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_verified_actor();
  v_name text;
  v_client text;
BEGIN
  SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  SELECT name INTO v_client FROM public.clients WHERE id = p_client;
  INSERT INTO public.admin_alerts (kind, user_id, user_name, client_id, title, detail)
  VALUES ('annual_lock', v_actor, v_name, p_client, p_title || ': ' || COALESCE(v_client, '(no name)'), p_detail);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_alert_annual_lock(uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.annual_filed_lock_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind text := public.annual_row_return(NEW.return_type);
  v_fy text;
  v_mark text;
BEGIN
  IF v_kind IS NULL OR NEW.period_month !~ '^03/[0-9]{4}$' OR NOT public.annual_row_filed(NEW.status, NEW.arn) THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND public.annual_row_filed(OLD.status, OLD.arn) THEN RETURN NULL; END IF;
  -- Told once: another row of this return said filed already.
  IF EXISTS (SELECT 1 FROM public.gst_filed_returns r
              WHERE r.client_id = NEW.client_id AND r.period_month = NEW.period_month AND r.id <> NEW.id
                AND public.annual_row_return(r.return_type) = v_kind AND public.annual_row_filed(r.status, r.arn)) THEN RETURN NULL; END IF;
  v_fy := (substr(NEW.period_month, 4)::int - 1)::text || '-' || right(NEW.period_month, 2);
  v_mark := public.annual_filed_lock_mark(NEW.client_id, v_fy, NEW.filed_date::date);
  IF v_mark IS NULL THEN RETURN NULL; END IF;
  PERFORM public.admin_alert_annual_lock(NEW.client_id,
    v_kind || CASE WHEN v_mark = 'without_lock' THEN ' filed without the lock' ELSE ' filed, and its working is open' END,
    'FY ' || v_fy || COALESCE(', filed on ' || to_char(NEW.filed_date::date, 'DD Mon YYYY'), '') || COALESCE(', ARN ' || NEW.arn, '')
      || CASE WHEN v_mark = 'without_lock' THEN '. The working was not reviewed and locked that day.' ELSE '. The working was locked when it was filed and has been unlocked since.' END);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;  -- an alert never stops a pull from being saved
END;
$$;
DROP TRIGGER IF EXISTS annual_filed_lock_alert ON public.gst_filed_returns;
CREATE TRIGGER annual_filed_lock_alert AFTER INSERT OR UPDATE ON public.gst_filed_returns
  FOR EACH ROW WHEN (NEW.return_type IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_CALC', 'GSTR9_FILED'))
  EXECUTE FUNCTION public.annual_filed_lock_alert();

CREATE OR REPLACE FUNCTION public.annual_unlocked_after_filing_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kinds text;
BEGIN
  IF NOT public.annual_lock_rule_applies(NEW.financial_year) THEN RETURN NULL; END IF;
  SELECT string_agg(DISTINCT public.annual_row_return(r.return_type), ' and ') INTO v_kinds
    FROM public.gst_filed_returns r
   WHERE r.client_id = NEW.client_id AND r.period_month = '03/' || (left(NEW.financial_year, 4)::int + 1)::text
     AND r.return_type IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_CALC', 'GSTR9_FILED') AND public.annual_row_filed(r.status, r.arn);
  IF v_kinds IS NULL THEN RETURN NULL; END IF;
  PERFORM public.admin_alert_annual_lock(NEW.client_id, 'Working unlocked after ' || v_kinds || ' was filed',
    'FY ' || NEW.financial_year || '. Lock it again once the change is made, so the working stays the one that was filed.');
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS annual_unlocked_after_filing_alert ON public.annual_return_periods;
CREATE TRIGGER annual_unlocked_after_filing_alert AFTER UPDATE OF status ON public.annual_return_periods
  FOR EACH ROW WHEN (OLD.status = 'locked' AND NEW.status <> 'locked')
  EXECUTE FUNCTION public.annual_unlocked_after_filing_alert();

-- 7. Giving, taking back and passing ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_filing_exception_set(p_client uuid, p_fy text, p_reason text)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_verified_actor();
  v_name text;
  v_until timestamptz := now() + interval '2 days';
BEGIN
  PERFORM public.gst_require('allow_annual_filing_unlocked', p_client);
  IF NOT public.gst_client_in_scope(p_client) THEN RAISE EXCEPTION 'This client is not open to you.' USING ERRCODE = '42501'; END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why it may be filed before the lock (at least 10 characters).' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.annual_return_periods WHERE client_id = p_client AND financial_year = p_fy AND status = 'locked') THEN
    RAISE EXCEPTION 'The working is locked: no exception is needed.' USING ERRCODE = 'P0001';
  END IF;
  SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  INSERT INTO public.annual_filing_exceptions (client_id, financial_year, source, reason, given_by, given_by_name, valid_until)
  VALUES (p_client, p_fy, 'duty', btrim(p_reason), v_actor, v_name, v_until);
  PERFORM public.admin_alert_annual_lock(p_client, 'Filing allowed without the lock',
    'FY ' || p_fy || ', by ' || COALESCE(v_name, 'an unknown user') || ' until ' || to_char(v_until AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI') || '. Reason: ' || btrim(p_reason));
  RETURN v_until;
END;
$$;
CREATE OR REPLACE FUNCTION public.annual_filing_exception_revoke(p_client uuid, p_fy text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.gst_require('allow_annual_filing_unlocked', p_client);
  IF NOT public.gst_client_in_scope(p_client) THEN RAISE EXCEPTION 'This client is not open to you.' USING ERRCODE = '42501'; END IF;
  UPDATE public.annual_filing_exceptions
     SET revoked_at = now(), revoked_by_name = (SELECT first_name FROM public.profiles WHERE user_id = public.gst_verified_actor())
   WHERE client_id = p_client AND financial_year = p_fy AND revoked_at IS NULL AND valid_until > now();
END;
$$;
-- Policy "warn": the person at the portal goes on, with a reason.
CREATE OR REPLACE FUNCTION public.annual_filing_warning_passed(p_gstin text, p_fy text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client uuid;
  v_actor uuid := public.gst_verified_actor();
  v_name text;
BEGIN
  IF NOT public.gst_is_staff() THEN RAISE EXCEPTION 'Only a signed-in staff member may do this.' USING ERRCODE = '42501'; END IF;
  PERFORM public.gst_require_not_phone();
  IF public.gst_policy_mode('annual_file_needs_lock') IS DISTINCT FROM 'warn' THEN
    RAISE EXCEPTION 'The working must be locked first, or an exception given in GST Keeper.' USING ERRCODE = 'P0001';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why it is filed before the lock (at least 10 characters).' USING ERRCODE = 'P0001';
  END IF;
  SELECT c.id INTO v_client FROM public.clients c WHERE upper(btrim(c.gstin)) = upper(btrim(p_gstin)) LIMIT 1;
  IF v_client IS NULL THEN RAISE EXCEPTION 'No client has this GSTIN.' USING ERRCODE = 'P0001'; END IF;
  SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  INSERT INTO public.annual_filing_exceptions (client_id, financial_year, source, reason, given_by, given_by_name, valid_until)
  VALUES (v_client, p_fy, 'warning', left(btrim(p_reason), 500), v_actor, v_name, now() + interval '1 day');
  PERFORM public.admin_alert_annual_lock(v_client, 'Went on to file without the lock',
    'FY ' || p_fy || ', ' || COALESCE(v_name, 'an unknown user') || ' on the GST portal. Reason: ' || left(btrim(p_reason), 500));
END;
$$;
REVOKE ALL ON FUNCTION public.annual_filing_exception_set(uuid, text, text), public.annual_filing_exception_revoke(uuid, text),
  public.annual_filing_warning_passed(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_filing_exception_set(uuid, text, text), public.annual_filing_exception_revoke(uuid, text),
  public.annual_filing_warning_passed(text, text, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

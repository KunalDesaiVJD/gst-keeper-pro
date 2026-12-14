-- After 20261211100000_client_approval.sql: just enough of the trusted
-- identity layer and the rules 20261217130000_policies.sql rewires.
-- Session: header {"x-gst-session": token} names an auth_sessions row; no
-- headers = the database itself (trusted).
CREATE OR REPLACE FUNCTION public.gst_request_header(p_name text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN COALESCE(current_setting('request.headers', true), '') = '' THEN NULL
              ELSE current_setting('request.headers', true)::json ->> p_name END $$;
CREATE OR REPLACE FUNCTION public.gst_internal_call() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('request.headers', true), '') IN ('', '{}') $$;
CREATE OR REPLACE FUNCTION public.gst_session_user_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_id FROM public.auth_sessions WHERE token = public.gst_request_header('x-gst-session') AND ended_at IS NULL LIMIT 1 $$;
CREATE OR REPLACE FUNCTION public.gst_session_staff_level() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.staff_level_of(public.gst_session_user_id()) $$;
CREATE OR REPLACE FUNCTION public.gst_is_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.gst_session_staff_level() IS NOT NULL $$;
CREATE OR REPLACE FUNCTION public.gst_verified_actor() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.gst_session_user_id() $$;
-- The app stamps x-gst-actor too; the stub's request actor is the session.
CREATE OR REPLACE FUNCTION public.gst_request_actor() RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT public.gst_session_user_id() $$;

-- 2B Liberal column and its guard (trusted identity 5e, verbatim).
ALTER TABLE public.clients ADD COLUMN liberal_2b_reconciliation boolean NOT NULL DEFAULT false,
  ADD COLUMN liberal_changed_at timestamptz, ADD COLUMN liberal_changed_by uuid, ADD COLUMN liberal_changed_by_name text;
CREATE OR REPLACE FUNCTION public.clients_liberal_switch_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.liberal_2b_reconciliation IS DISTINCT FROM OLD.liberal_2b_reconciliation
     AND NOT public.gst_internal_call()
     AND COALESCE(public.gst_session_staff_level(), '') NOT IN ('firm_admin', 'gst_manager') THEN
    RAISE EXCEPTION 'Only the Firm Admin or a GST Manager may switch a client between Strict and Liberal.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_clients_liberal_switch_guard BEFORE UPDATE OF liberal_2b_reconciliation ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_liberal_switch_guard();

CREATE TABLE public.auth_security_settings (id int PRIMARY KEY DEFAULT 1, client_totp_required boolean NOT NULL DEFAULT false,
  idle_lock_minutes int NOT NULL DEFAULT 15, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid);
INSERT INTO public.auth_security_settings (id) VALUES (1);
CREATE TABLE public.ai_settings (id boolean PRIMARY KEY DEFAULT true, consent_scope text NOT NULL DEFAULT 'consented',
  updated_by_name text);
INSERT INTO public.ai_settings DEFAULT VALUES;
CREATE TABLE public.client_annual_turnover (client_id uuid, financial_year text, aggregate_turnover numeric);
CREATE TABLE public.manual_source_allowances (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, period_month text,
  scope text, reason text);

-- The rules as their migrations left them.
CREATE FUNCTION public.reco_tol(x numeric) RETURNS numeric LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN abs(x) <= 10 THEN 0 ELSE x END $$;
CREATE FUNCTION public.notice_case_link_min_confidence() RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT 90 $$;
CREATE FUNCTION public.annual_return_hsn_problem(p_client_id uuid, p_financial_year text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN 'Table 17 is empty';
END;
$$;
CREATE TABLE public.notice_form_rules (form_code text, is_active boolean, auto_close_reason text);
CREATE TABLE public.gst_notices (id serial, client_id uuid, form_code text, staff_status text, close_reason text, deleted_at timestamptz);
CREATE FUNCTION public.notices_sweep(p_client_id uuid DEFAULT NULL) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_by_form int;
BEGIN
  UPDATE public.gst_notices n
     SET staff_status = 'Closed', close_reason = 'auto:' || fr.auto_close_reason
    FROM public.notice_form_rules fr
   WHERE fr.form_code = n.form_code AND fr.is_active AND fr.auto_close_reason IS NOT NULL
     AND n.deleted_at IS NULL AND n.staff_status IS NULL
     AND (p_client_id IS NULL OR n.client_id = p_client_id);
  GET DIAGNOSTICS v_by_form = ROW_COUNT;
  RETURN v_by_form;
END;
$$;
CREATE TABLE public.auth_trusted_devices (user_kind text, user_id uuid, device_hash text, expires_at timestamptz, revoked_at timestamptz);
CREATE FUNCTION public.auth_trust_allowed(p_user_kind text, p_user_id uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.auth_trusted_device_add(
  p_user_kind text, p_user_id uuid, p_name text, p_device_hash text, p_ip text, p_user_agent text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_until timestamptz := now() + interval '30 days';
BEGIN
  IF p_device_hash IS NULL OR length(p_device_hash) <> 64 OR NOT public.auth_trust_allowed(p_user_kind, p_user_id) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.auth_trusted_devices (user_kind, user_id, device_hash, expires_at) VALUES (p_user_kind, p_user_id, p_device_hash, v_until);
  RETURN v_until;
END;
$$;
INSERT INTO public.auth_sessions VALUES (gen_random_uuid(), 'tok-e1', 'staff', '00000000-0000-0000-0000-0000000000e1', NULL);
UPDATE public.clients SET liberal_2b_reconciliation = true WHERE id = '00000000-0000-0000-0000-00000000c001';

-- Just enough of the live schema for 20261211100000_client_approval.sql (copied from tests/client_approval).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS extensions;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, first_name text, email text, password text);
CREATE TABLE public.user_roles (user_id uuid, role text);
CREATE TABLE public.clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, gstin text,
  created_by uuid, client_password text);
CREATE TABLE public.filing_status (id bigserial PRIMARY KEY, client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE, note text);
CREATE TABLE public.auth_sessions (id uuid PRIMARY KEY, token text, user_kind text, user_id uuid, ended_at timestamptz);
CREATE TABLE public.admin_alerts (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('new_client', 'many_ips')), user_id uuid, user_name text, client_id uuid,
  title text NOT NULL, detail text, acknowledged_at timestamptz, acknowledged_by uuid);
CREATE TABLE public.staff_client_scope (user_id uuid PRIMARY KEY, restricted boolean NOT NULL DEFAULT false);
CREATE TABLE public.staff_client_allotments (user_id uuid, client_id uuid);
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.filing_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY open ON public.clients FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY open ON public.filing_status FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY open ON public.profiles FOR ALL TO public USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

CREATE FUNCTION public.auth_session_of(p_token text) RETURNS public.auth_sessions LANGUAGE sql STABLE SECURITY DEFINER
  AS $$ SELECT * FROM public.auth_sessions WHERE token = p_token $$;
CREATE FUNCTION public.staff_level_of(p_user_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN bool_or(role = 'firm_admin') THEN 'firm_admin' WHEN bool_or(role = 'gst_manager') THEN 'gst_manager'
              WHEN bool_or(role = 'employee') THEN 'employee' END FROM public.user_roles WHERE user_id = p_user_id $$;
CREATE FUNCTION public.gst_actor_client_scope() RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_h text; v_actor uuid;
BEGIN
  BEGIN v_h := nullif(current_setting('request.headers', true), '')::json ->> 'x-gst-actor';
  EXCEPTION WHEN others THEN RETURN NULL; END;
  IF v_h IS NULL THEN RETURN NULL; END IF;
  v_actor := v_h::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.staff_client_scope s WHERE s.user_id = v_actor AND s.restricted) THEN RETURN NULL; END IF;
  RETURN coalesce(ARRAY(SELECT a.client_id FROM public.staff_client_allotments a WHERE a.user_id = v_actor), '{}'::uuid[]);
END $$;
CREATE FUNCTION public.login_hash_columns_regrant() RETURNS void LANGUAGE sql AS $$ SELECT $$;

INSERT INTO public.profiles VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'Admin', 'admin@x'),
  ('00000000-0000-0000-0000-0000000000e1', 'Emp One', 'e1@x'),
  ('00000000-0000-0000-0000-0000000000e2', 'Emp Two', 'e2@x');
INSERT INTO public.user_roles VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'firm_admin'),
  ('00000000-0000-0000-0000-0000000000e1', 'employee'),
  ('00000000-0000-0000-0000-0000000000e2', 'gst_manager');
INSERT INTO public.auth_sessions VALUES
  (gen_random_uuid(), 'tok-admin', 'staff', '00000000-0000-0000-0000-0000000000a1', NULL),
  (gen_random_uuid(), 'tok-e2', 'staff', '00000000-0000-0000-0000-0000000000e2', NULL);
INSERT INTO public.clients (id, name, gstin) VALUES ('00000000-0000-0000-0000-00000000c001', 'Old Co', '24AAAAA0000A1Z5');

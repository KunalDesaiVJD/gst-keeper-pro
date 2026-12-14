-- The pieces 20261217110000_duties.sql expects, as on the live project after
-- Phase 0 (20261217100000_trusted_identity.sql), reduced to what the duties
-- read. The proven caller is set per test with set_config('test.uid' / 'test.kind'),
-- an internal call with set_config('test.internal', 'on'). Fictional only.
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA IF NOT EXISTS extensions;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TYPE public.app_role AS ENUM ('superadmin', 'gst_manager', 'employee', 'client', 'firm_admin');
CREATE TABLE public.staff_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, description text,
  sort_order int NOT NULL DEFAULT 100, is_active boolean NOT NULL DEFAULT true, is_legacy boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX staff_positions_name_uq ON public.staff_positions (lower(btrim(name)));
CREATE TABLE public.staff_position_permissions (
  position_id uuid NOT NULL REFERENCES public.staff_positions(id) ON DELETE CASCADE,
  permission_key text NOT NULL, granted_by uuid, PRIMARY KEY (position_id, permission_key));
CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, first_name text, email text,
  position_id uuid REFERENCES public.staff_positions(id) ON DELETE SET NULL, sessions_ended_at timestamptz);
CREATE TABLE public.user_roles (user_id uuid NOT NULL, role public.app_role NOT NULL, UNIQUE (user_id, role));
CREATE TABLE public.user_permissions (user_id uuid NOT NULL, permission_key text NOT NULL, UNIQUE (user_id, permission_key));
CREATE TABLE public.clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text,
  gstr1_import_mode text NOT NULL DEFAULT 'json', inactive_at_hand boolean NOT NULL DEFAULT false,
  inactive_from date, liberal_2b_reconciliation boolean NOT NULL DEFAULT false);
CREATE TABLE public.staff_client_scope (user_id uuid PRIMARY KEY, restricted boolean NOT NULL DEFAULT false);
CREATE TABLE public.staff_client_allotments (user_id uuid, client_id uuid, PRIMARY KEY (user_id, client_id));
CREATE TABLE public.auth_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, user_kind text,
  token text, ended_at timestamptz);
CREATE FUNCTION public.auth_session_of(p_token text) RETURNS public.auth_sessions LANGUAGE sql STABLE AS $$
  SELECT * FROM public.auth_sessions WHERE token = p_token $$;

CREATE FUNCTION public.staff_level_of(p_user_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN bool_or(role = 'firm_admin') THEN 'firm_admin' WHEN bool_or(role = 'gst_manager') THEN 'gst_manager'
              WHEN bool_or(role = 'employee') THEN 'employee' END FROM public.user_roles WHERE user_id = p_user_id $$;
CREATE FUNCTION public.gst_internal_call() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('test.internal', true), '') = 'on' $$;
CREATE FUNCTION public.gst_session() RETURNS TABLE (session_id uuid, user_id uuid, user_kind text) LANGUAGE sql STABLE AS $$
  SELECT NULL::uuid, NULLIF(current_setting('test.uid', true), '')::uuid, NULLIF(current_setting('test.kind', true), '')
   WHERE NULLIF(current_setting('test.uid', true), '') IS NOT NULL $$;
CREATE FUNCTION public.gst_session_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT user_id FROM public.gst_session() $$;
CREATE FUNCTION public.gst_session_staff_level() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT public.staff_level_of(user_id) FROM public.gst_session() WHERE user_kind = 'staff' $$;
CREATE FUNCTION public.gst_is_staff() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(public.gst_session_staff_level() IS NOT NULL, false) $$;
CREATE FUNCTION public.gst_verified_actor() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.gst_session_user_id() $$;
CREATE FUNCTION public.gst_actor(p uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(public.gst_session_user_id(), CASE WHEN public.gst_internal_call() THEN p END) $$;
CREATE FUNCTION public.gst_actor_client_scope() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT NULL::uuid[] $$;
CREATE FUNCTION public.gst_actor_hidden_clients() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT '{}'::uuid[] $$;
CREATE FUNCTION public.gst_client_in_scope(p_client_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;

CREATE FUNCTION public.t_eq(p_actual anyelement, p_expected anyelement, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_actual IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'FAIL %: got %, expected %', p_label, p_actual, p_expected;
  END IF;
END $$;
CREATE FUNCTION public.t_refused(p_sql text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'FAIL %: was not refused', p_label;
EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
END $$;

-- People: a Firm Admin, a GST Manager, an employee on a role, an employee on no role, the seller.
INSERT INTO public.user_roles VALUES
  ('00000000-0000-4000-8000-0000000000fa', 'firm_admin'), ('00000000-0000-4000-8000-0000000000a1', 'gst_manager'),
  ('00000000-0000-4000-8000-0000000000e1', 'employee'), ('00000000-0000-4000-8000-0000000000e2', 'employee'),
  ('00000000-0000-4000-8000-000000000005', 'superadmin');
INSERT INTO public.staff_positions (name) VALUES ('Executive');
INSERT INTO public.staff_position_permissions SELECT id, 'delete_clients' FROM public.staff_positions;
INSERT INTO public.profiles (user_id, first_name, position_id) SELECT '00000000-0000-4000-8000-0000000000e1', 'Asha', id FROM public.staff_positions;
INSERT INTO public.profiles (user_id, first_name) VALUES ('00000000-0000-4000-8000-0000000000fa', 'Firm'),
  ('00000000-0000-4000-8000-0000000000a1', 'Manager'), ('00000000-0000-4000-8000-0000000000e2', 'Bina');
INSERT INTO public.user_permissions VALUES ('00000000-0000-4000-8000-0000000000e1', 'delete_clients');
INSERT INTO public.clients (id, name) VALUES ('00000000-0000-4000-8000-00000000c001', 'Client A'), ('00000000-0000-4000-8000-00000000c002', 'Client B');

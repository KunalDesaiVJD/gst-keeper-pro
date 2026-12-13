-- The few objects of a GST Keeper database the licence migration touches.
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TYPE public.app_role AS ENUM ('superadmin', 'firm_admin', 'gst_manager', 'employee', 'client');
CREATE TABLE public.clients (id serial PRIMARY KEY, name text);
CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, first_name text, password text);
CREATE TABLE public.user_roles (user_id uuid, role public.app_role, is_first_login boolean DEFAULT true);
CREATE TABLE public.filing_status (id serial, x int);
CREATE TABLE public.auth_sessions (id serial, x int);
CREATE TABLE public.doc_links (id serial, x int);
CREATE FUNCTION public.tenant_supabase_url() RETURNS text LANGUAGE sql AS $$ SELECT 'https://abcdefghijklmnopqrst.supabase.co' $$;
CREATE TABLE public.subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), firm_name text,
  database_kind text DEFAULT 'separate', updated_by uuid, updated_at timestamptz);
CREATE TABLE public.subscription_log (id serial, actor_id uuid, subscription_id uuid, action text, detail jsonb);
CREATE FUNCTION public.seller_require(p uuid, p2 text DEFAULT NULL, p3 boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$ SELECT $$;
INSERT INTO public.clients (name) VALUES ('a'), ('b');
INSERT INTO public.user_roles VALUES (gen_random_uuid(), 'firm_admin'), (gen_random_uuid(), 'employee');

-- Step 2 of 2: Firm Admin takes over, the superadmin becomes the seller
-- (Kunal, 6 Dec 2026). Apply 20261206110000 first, in its own run.
--
-- * Every operational right the superadmin held moves to the new level
--   'firm_admin': each public function whose body names the level
--   'superadmin' is re-created naming 'firm_admin' instead, and its messages
--   say "the Firm Admin" (section 1). The
--   rewrite is idempotent; run it again after any later migration that still
--   names 'superadmin' in a role check.
-- * The people who were superadmin become Firm Admins (section 3), once.
-- * 'superadmin' is now the seller's login only: it signs in, keeps its own
--   password and manages subscriptions and their Firm Admins (sections 4-6).
--   No operational function lets it through.
-- * Each subscription has its own database. A subscription marked 'this' is
--   the firm running on this database (V. J. Desai & Co. LLP here): its Firm
--   Admins are created here directly. For a 'separate' one, the seller's
--   screen gives the SQL that creates the Firm Admin in that firm's own
--   database (firm_admin_bootstrap, SQL editor only).
--
-- Subscription tables are private (RLS on, no policies, like
-- portal_sessions): read and written only through the seller_* functions.

-- ---------------------------------------------------------------------------
-- 1. Move every operational check from 'superadmin' to 'firm_admin'
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r     record;
  v_def text;
  v_new text;
BEGIN
  FOR r IN
    SELECT p.oid
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prokind = 'f'
       AND p.prosrc ILIKE '%superadmin%'
       -- re-created by hand below, or the seller's own
       AND p.proname NOT IN ('authenticate_staff', 'staff_set_password', 'staff_level_label')
       AND p.proname NOT LIKE 'seller\_%'
       AND p.proname NOT LIKE 'firm\_admin\_%'
  LOOP
    v_def := pg_get_functiondef(r.oid);
    v_new := replace(v_def, '''superadmin''', '''firm_admin''');
    -- and the words people read in its messages
    v_new := replace(v_new, 'The superadmin', 'The Firm Admin');
    v_new := replace(v_new, 'the superadmin', 'the Firm Admin');
    v_new := replace(v_new, 'a superadmin', 'a Firm Admin');
    v_new := replace(v_new, 'superadmin/', 'Firm Admin/');
    v_new := replace(v_new, '/superadmin', '/Firm Admin');
    IF v_new <> v_def THEN
      EXECUTE v_new;
    END IF;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. The functions that must know both levels
-- ---------------------------------------------------------------------------
-- Sign-in: the seller signs in too (the app sends it to Subscriptions only).
CREATE OR REPLACE FUNCTION public.authenticate_staff(identifier text, pass text)
 RETURNS TABLE(user_id uuid, first_name text, email text, role app_role, is_first_login boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    p.user_id,
    p.first_name,
    COALESCE(p.email, '') AS email,
    r.role,
    COALESCE(r.is_first_login, true) AS is_first_login
  FROM public.profiles p
  JOIN public.user_roles r ON r.user_id = p.user_id
  WHERE r.role IN ('superadmin', 'firm_admin', 'gst_manager', 'employee')
    AND (
      (position('@' in identifier) > 0 AND p.email = identifier)
      OR
      (position('@' in identifier) = 0 AND lower(p.first_name) = lower(identifier))
    )
    AND p.password = crypt(pass, p.password)
  LIMIT 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.staff_level_label(p_level text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_level WHEN 'gst_manager' THEN 'GST Manager' WHEN 'employee' THEN 'Employee'
                      WHEN 'firm_admin' THEN 'Firm Admin'
                      WHEN 'superadmin' THEN 'Superadmin (seller)' ELSE COALESCE(p_level, '—') END;
$function$;

-- Passwords: the Firm Admin holds what the superadmin held; the seller's
-- password is changed by the seller alone.
CREATE OR REPLACE FUNCTION public.staff_set_password(p_actor_id uuid, p_target_user_id uuid, p_new_password text, p_current_password text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_actor_role  text;
  v_target_role text;
  v_hash        text;
BEGIN
  IF p_new_password IS NULL OR length(p_new_password) < 8 THEN
    RAISE EXCEPTION 'The new password must be at least 8 characters.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT role::text INTO v_actor_role FROM public.user_roles WHERE user_id = p_actor_id LIMIT 1;
  SELECT role::text INTO v_target_role FROM public.user_roles WHERE user_id = p_target_user_id LIMIT 1;
  IF v_target_role IS NULL OR v_target_role = 'client' THEN
    RAISE EXCEPTION 'No staff account found.' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_actor_id = p_target_user_id THEN
    SELECT password INTO v_hash FROM public.profiles WHERE user_id = p_target_user_id LIMIT 1;
    IF v_hash IS NOT NULL AND (p_current_password IS NULL OR crypt(p_current_password, v_hash) <> v_hash) THEN
      RAISE EXCEPTION 'The current password is not correct.' USING ERRCODE = 'invalid_password';
    END IF;
  ELSIF v_target_role = 'superadmin' OR v_actor_role = 'superadmin' THEN
    RAISE EXCEPTION 'The superadmin (seller) login changes only its own password.' USING ERRCODE = 'insufficient_privilege';
  ELSIF v_actor_role = 'firm_admin' THEN
    NULL;
  ELSIF v_target_role = 'firm_admin' THEN
    RAISE EXCEPTION 'Only a Firm Admin can change a Firm Admin''s password.' USING ERRCODE = 'insufficient_privilege';
  ELSIF v_actor_role = 'gst_manager' THEN
    NULL;
  ELSIF v_target_role = 'gst_manager' THEN
    RAISE EXCEPTION 'Only a GST Manager or the Firm Admin can reset a GST Manager''s password.' USING ERRCODE = 'insufficient_privilege';
  ELSIF v_actor_role = 'employee' AND EXISTS (
      SELECT 1 FROM public.user_permissions WHERE user_id = p_actor_id AND permission_key = 'manage_employees') THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'You are not allowed to reset this password.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.profiles
     SET password = crypt(p_new_password, gen_salt('bf', 10)), updated_at = now()
   WHERE user_id = p_target_user_id;
  UPDATE public.user_roles SET is_first_login = false WHERE user_id = p_target_user_id;
  RETURN FOUND;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Today's superadmin(s) become Firm Admin, once
-- ---------------------------------------------------------------------------
-- Only while no Firm Admin exists yet, so a later re-run never turns the
-- seller login (created afterwards by seller_bootstrap) into a Firm Admin.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE role = 'firm_admin') THEN
    PERFORM set_config('app.staff_roles_write', 'on', true);
    UPDATE public.user_roles SET role = 'firm_admin' WHERE role = 'superadmin';
    PERFORM set_config('app.staff_roles_write', 'off', true);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Subscriptions (private: seller_* functions only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_name            text NOT NULL CHECK (length(btrim(firm_name)) > 0),
  contact_name         text,
  contact_email        text,
  contact_phone        text,
  plan                 text NOT NULL DEFAULT 'standard',
  starts_on            date NOT NULL DEFAULT current_date,
  expires_on           date,
  max_staff            integer CHECK (max_staff IS NULL OR max_staff > 0),
  max_clients          integer CHECK (max_clients IS NULL OR max_clients > 0),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
  database_kind        text NOT NULL DEFAULT 'separate' CHECK (database_kind IN ('this', 'separate')),
  supabase_project_ref text,
  app_url              text,
  notes                text,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_on IS NULL OR expires_on >= starts_on)
);
-- Only one subscription is the firm on this database.
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_one_this_uq
  ON public.subscriptions ((true)) WHERE database_kind = 'this';

CREATE TABLE IF NOT EXISTS public.subscription_firm_admins (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE RESTRICT,
  first_name      text NOT NULL,
  email           text,
  user_id         uuid,           -- set for a firm on this database
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscription_firm_admins_sub_idx ON public.subscription_firm_admins (subscription_id);

CREATE TABLE IF NOT EXISTS public.subscription_log (
  id              bigserial PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT now(),
  actor_id        uuid,
  subscription_id uuid,
  action          text NOT NULL,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE public.subscriptions            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_firm_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_log         ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscriptions, public.subscription_firm_admins, public.subscription_log FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Seller functions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.seller_require(p_actor_id uuid, p_password text DEFAULT NULL, p_check_password boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_actor_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'superadmin') THEN
    RAISE EXCEPTION 'Only the superadmin (seller) login manages subscriptions.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_check_password THEN
    SELECT password INTO v_hash FROM public.profiles WHERE user_id = p_actor_id LIMIT 1;
    IF v_hash IS NULL OR p_password IS NULL OR p_password = '' OR crypt(p_password, v_hash) <> v_hash THEN
      RAISE EXCEPTION 'The superadmin password is not correct.' USING ERRCODE = 'invalid_password';
    END IF;
  END IF;
END;
$$;

-- Every subscription with its Firm Admins, and the staff and client counts
-- of the one on this database.
CREATE OR REPLACE FUNCTION public.seller_subscriptions(p_actor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.seller_require(p_actor_id);
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object(
             'firm_admins', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                        'id', a.id, 'first_name', a.first_name, 'email', a.email,
                        'user_id', a.user_id, 'created_at', a.created_at,
                        'active', a.user_id IS NOT NULL AND EXISTS (
                          SELECT 1 FROM public.user_roles r WHERE r.user_id = a.user_id AND r.role = 'firm_admin'))
                      ORDER BY a.created_at)
                 FROM public.subscription_firm_admins a WHERE a.subscription_id = s.id), '[]'::jsonb),
             'staff_count', CASE WHEN s.database_kind = 'this' THEN (
               SELECT count(DISTINCT user_id) FROM public.user_roles
                WHERE role IN ('firm_admin', 'gst_manager', 'employee')) END,
             'client_count', CASE WHEN s.database_kind = 'this' THEN (
               SELECT count(*) FROM public.clients) END)
           ORDER BY s.database_kind = 'this' DESC, s.firm_name)
      FROM public.subscriptions s), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.seller_subscription_save(p_actor_id uuid, p_id uuid, p_data jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id   uuid := p_id;
  v_kind text := COALESCE(NULLIF(p_data->>'database_kind', ''), 'separate');
BEGIN
  PERFORM public.seller_require(p_actor_id);
  IF NULLIF(btrim(p_data->>'firm_name'), '') IS NULL THEN
    RAISE EXCEPTION 'Give the firm''s name.' USING ERRCODE = 'check_violation';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.subscriptions (
      firm_name, contact_name, contact_email, contact_phone, plan, starts_on, expires_on,
      max_staff, max_clients, status, database_kind, supabase_project_ref, app_url, notes,
      created_by, updated_by)
    VALUES (
      btrim(p_data->>'firm_name'), NULLIF(btrim(p_data->>'contact_name'), ''),
      NULLIF(btrim(p_data->>'contact_email'), ''), NULLIF(btrim(p_data->>'contact_phone'), ''),
      COALESCE(NULLIF(btrim(p_data->>'plan'), ''), 'standard'),
      COALESCE(NULLIF(p_data->>'starts_on', '')::date, current_date),
      NULLIF(p_data->>'expires_on', '')::date,
      NULLIF(p_data->>'max_staff', '')::integer, NULLIF(p_data->>'max_clients', '')::integer,
      COALESCE(NULLIF(p_data->>'status', ''), 'active'), v_kind,
      NULLIF(btrim(p_data->>'supabase_project_ref'), ''), NULLIF(btrim(p_data->>'app_url'), ''),
      NULLIF(btrim(p_data->>'notes'), ''), p_actor_id, p_actor_id)
    RETURNING id INTO v_id;
    INSERT INTO public.subscription_log (actor_id, subscription_id, action, detail)
    VALUES (p_actor_id, v_id, 'created', p_data);
  ELSE
    UPDATE public.subscriptions SET
      firm_name            = btrim(p_data->>'firm_name'),
      contact_name         = NULLIF(btrim(p_data->>'contact_name'), ''),
      contact_email        = NULLIF(btrim(p_data->>'contact_email'), ''),
      contact_phone        = NULLIF(btrim(p_data->>'contact_phone'), ''),
      plan                 = COALESCE(NULLIF(btrim(p_data->>'plan'), ''), 'standard'),
      starts_on            = COALESCE(NULLIF(p_data->>'starts_on', '')::date, starts_on),
      expires_on           = NULLIF(p_data->>'expires_on', '')::date,
      max_staff            = NULLIF(p_data->>'max_staff', '')::integer,
      max_clients          = NULLIF(p_data->>'max_clients', '')::integer,
      status               = COALESCE(NULLIF(p_data->>'status', ''), status),
      database_kind        = v_kind,
      supabase_project_ref = NULLIF(btrim(p_data->>'supabase_project_ref'), ''),
      app_url              = NULLIF(btrim(p_data->>'app_url'), ''),
      notes                = NULLIF(btrim(p_data->>'notes'), ''),
      updated_by           = p_actor_id,
      updated_at           = now()
    WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Subscription not found.' USING ERRCODE = 'no_data_found';
    END IF;
    INSERT INTO public.subscription_log (actor_id, subscription_id, action, detail)
    VALUES (p_actor_id, v_id, 'updated', p_data);
  END IF;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Another subscription is already marked as the firm on this database.' USING ERRCODE = 'unique_violation';
END;
$$;

-- Creates a Firm Admin login on the database this runs on. Internal: called
-- by seller_firm_admin_create (this database) and firm_admin_bootstrap (a
-- firm's own database, SQL editor).
CREATE OR REPLACE FUNCTION public.firm_admin_insert(p_first_name text, p_email text, p_temp_password text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_name text := btrim(p_first_name);
  v_mail text := NULLIF(lower(btrim(p_email)), '');
BEGIN
  IF v_name IS NULL OR v_name = '' OR position('@' in v_name) > 0 THEN
    RAISE EXCEPTION 'Give the Firm Admin''s login name (no @).' USING ERRCODE = 'check_violation';
  END IF;
  IF p_temp_password IS NULL OR length(p_temp_password) < 8 THEN
    RAISE EXCEPTION 'The first password must be at least 8 characters.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(first_name) = lower(v_name)) THEN
    RAISE EXCEPTION 'Someone already signs in as "%". Choose another login name.', v_name USING ERRCODE = 'unique_violation';
  END IF;
  IF v_mail IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles WHERE lower(email) = v_mail) THEN
    RAISE EXCEPTION 'Someone already signs in with %.', v_mail USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.profiles (user_id, first_name, email, password)
  VALUES (v_user, v_name, COALESCE(v_mail, lower(replace(v_name, ' ', '.')) || '@staff.local'),
          crypt(p_temp_password, gen_salt('bf', 10)));
  PERFORM set_config('app.staff_roles_write', 'on', true);
  INSERT INTO public.user_roles (user_id, role, is_first_login) VALUES (v_user, 'firm_admin', true);
  PERFORM set_config('app.staff_roles_write', 'off', true);
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public.firm_admin_insert(text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.seller_firm_admin_create(
  p_actor_id uuid, p_actor_password text, p_subscription_id uuid,
  p_first_name text, p_email text, p_temp_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub  public.subscriptions%ROWTYPE;
  v_user uuid;
  v_id   uuid;
BEGIN
  PERFORM public.seller_require(p_actor_id, p_actor_password, true);
  SELECT * INTO v_sub FROM public.subscriptions WHERE id = p_subscription_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_sub.status <> 'active' THEN
    RAISE EXCEPTION 'This subscription is %; make it active first.', v_sub.status USING ERRCODE = 'check_violation';
  END IF;

  IF v_sub.database_kind = 'this' THEN
    v_user := public.firm_admin_insert(p_first_name, p_email, p_temp_password);
  ELSIF p_temp_password IS NULL OR length(p_temp_password) < 8 THEN
    RAISE EXCEPTION 'The first password must be at least 8 characters.' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.subscription_firm_admins (subscription_id, first_name, email, user_id, created_by)
  VALUES (p_subscription_id, btrim(p_first_name), NULLIF(lower(btrim(p_email)), ''), v_user, p_actor_id)
  RETURNING id INTO v_id;
  INSERT INTO public.subscription_log (actor_id, subscription_id, action, detail)
  VALUES (p_actor_id, p_subscription_id, 'firm_admin_created',
          jsonb_build_object('first_name', btrim(p_first_name), 'email', p_email, 'database', v_sub.database_kind));
  RETURN jsonb_build_object('id', v_id, 'user_id', v_user, 'database_kind', v_sub.database_kind);
END;
$$;

-- For a firm on its own database: run once in that database's SQL editor
-- (the seller's screen writes the call). Not callable through the API.
CREATE OR REPLACE FUNCTION public.firm_admin_bootstrap(p_first_name text, p_email text, p_temp_password text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN public.firm_admin_insert(p_first_name, p_email, p_temp_password);
END;
$$;
REVOKE ALL ON FUNCTION public.firm_admin_bootstrap(text, text, text) FROM PUBLIC, anon, authenticated;

-- Creates the seller login. Run once in the SQL editor; not callable through the API.
CREATE OR REPLACE FUNCTION public.seller_bootstrap(p_first_name text, p_email text, p_password text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_name text := btrim(p_first_name);
BEGIN
  IF v_name IS NULL OR v_name = '' OR position('@' in v_name) > 0 THEN
    RAISE EXCEPTION 'Give the seller''s login name (no @).' USING ERRCODE = 'check_violation';
  END IF;
  IF p_password IS NULL OR length(p_password) < 8 THEN
    RAISE EXCEPTION 'The password must be at least 8 characters.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(first_name) = lower(v_name)) THEN
    RAISE EXCEPTION 'Someone already signs in as "%". Choose another login name.', v_name USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO public.profiles (user_id, first_name, email, password)
  VALUES (v_user, v_name, COALESCE(NULLIF(lower(btrim(p_email)), ''), lower(replace(v_name, ' ', '.')) || '@seller.local'),
          crypt(p_password, gen_salt('bf', 10)));
  PERFORM set_config('app.staff_roles_write', 'on', true);
  INSERT INTO public.user_roles (user_id, role, is_first_login) VALUES (v_user, 'superadmin', false);
  PERFORM set_config('app.staff_roles_write', 'off', true);
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public.seller_bootstrap(text, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.seller_subscriptions(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seller_subscription_save(uuid, uuid, jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seller_firm_admin_create(uuid, text, uuid, text, text, text) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.seller_require(uuid, text, boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. This database's own firm as the first subscription
-- ---------------------------------------------------------------------------
INSERT INTO public.subscriptions (firm_name, plan, status, database_kind, notes)
SELECT COALESCE((SELECT name FROM public.firm_profile LIMIT 1), 'This firm'), 'internal', 'active', 'this',
       'The firm running on this database.'
 WHERE NOT EXISTS (SELECT 1 FROM public.subscriptions WHERE database_kind = 'this');

INSERT INTO public.subscription_firm_admins (subscription_id, first_name, email, user_id)
SELECT s.id, p.first_name, p.email, r.user_id
  FROM public.subscriptions s
  CROSS JOIN public.user_roles r
  JOIN public.profiles p ON p.user_id = r.user_id
 WHERE s.database_kind = 'this' AND r.role = 'firm_admin'
   AND NOT EXISTS (SELECT 1 FROM public.subscription_firm_admins a WHERE a.user_id = r.user_id);

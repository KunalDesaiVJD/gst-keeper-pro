-- New clients wait for the Firm Admin's approval (Kunal, 11 Dec 2026).
--
-- Any staff member may add a client. A client added by anyone but the Firm
-- Admin is saved "pending": until the Firm Admin approves it, only the Firm
-- Admin and the person who added it can reach it or any of its rows (the
-- same RESTRICTIVE guard that holds client allotment, so every table with
-- client_id, every security_invoker view and every function that filters by
-- gst_client_in_scope follows it). Requests that name no user (scheduled
-- syncs, the agent on the public key) do not reach a pending client either.
-- A rejected client stays hidden the same way until the Firm Admin deletes
-- or approves it. Every decision is kept in client_approval_log.
--
-- The Firm Admin is told on the Dashboard (admin_alerts, "waiting for your
-- approval"), and is told of every new staff user too (kind new_user).
--
-- Idempotent: safe to run again. Supersedes section 4 of
-- 20261125140000_staff_client_allotment.sql: a new table with client_id
-- gets the guard by re-running section 5 below, not that older section.

-- ---------------------------------------------------------------------------
-- 1. The approval columns on clients
-- ---------------------------------------------------------------------------
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'approved';
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_requested_by uuid;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_requested_by_name text;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_decided_by uuid;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_decided_by_name text;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_decided_at timestamptz;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS approval_note text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_approval_status_chk') THEN
    ALTER TABLE public.clients ADD CONSTRAINT clients_approval_status_chk
      CHECK (approval_status IN ('pending', 'approved', 'rejected'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS clients_not_approved_idx ON public.clients (id) WHERE approval_status <> 'approved';

-- Every approve / reject, kept for good.
CREATE TABLE IF NOT EXISTS public.client_approval_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  client_id uuid,                       -- no FK: the log outlives a deleted client
  client_name text,
  client_gstin text,
  decision text NOT NULL CHECK (decision IN ('requested', 'approved', 'rejected')),
  by_user uuid,
  by_name text,
  note text
);
CREATE INDEX IF NOT EXISTS client_approval_log_client_idx ON public.client_approval_log (client_id, at DESC);
ALTER TABLE public.client_approval_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_approval_log_read ON public.client_approval_log;
CREATE POLICY client_approval_log_read ON public.client_approval_log FOR SELECT TO public USING (true);
REVOKE INSERT, UPDATE, DELETE ON public.client_approval_log FROM anon, authenticated;
GRANT SELECT ON public.client_approval_log TO anon, authenticated;
GRANT ALL ON public.client_approval_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.client_approval_log_id_seq TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Who is asking (x-gst-actor), and is that the Firm Admin
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_request_actor()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_h text;
BEGIN
  BEGIN
    v_h := nullif(current_setting('request.headers', true), '')::json ->> 'x-gst-actor';
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
  IF v_h IS NULL OR v_h !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_h::uuid;
END;
$$;
GRANT EXECUTE ON FUNCTION public.gst_request_actor() TO anon, authenticated, service_role;

-- The one level that approves clients (the Firm Admin). One line to widen.
CREATE OR REPLACE FUNCTION public.client_approver_level(p_level text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT p_level = 'firm_admin' $$;

-- The clients this request may not reach because they are not approved:
-- every pending or rejected client, except for the Firm Admin (none) and
-- for the person who added it (their own). Empty in the usual case, so the
-- guard costs one indexed look per statement.
CREATE OR REPLACE FUNCTION public.gst_actor_hidden_clients()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.approval_status <> 'approved') THEN
    RETURN '{}'::uuid[];
  END IF;
  -- The service role and direct database sessions (migrations, pg_cron
  -- functions run as owner) bypass RLS and never reach here.
  v_actor := public.gst_request_actor();
  IF v_actor IS NOT NULL AND public.client_approver_level(COALESCE(public.staff_level_of(v_actor), '')) THEN
    RETURN '{}'::uuid[];
  END IF;
  RETURN coalesce(ARRAY(
    SELECT c.id FROM public.clients c
     WHERE c.approval_status <> 'approved'
       AND (v_actor IS NULL OR c.approval_requested_by IS DISTINCT FROM v_actor)
  ), '{}'::uuid[]);
END;
$$;
GRANT EXECUTE ON FUNCTION public.gst_actor_hidden_clients() TO anon, authenticated, service_role;

-- For checks in functions: allotment and approval together.
CREATE OR REPLACE FUNCTION public.gst_client_in_scope(p_client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_client_id IS NULL
      OR ((public.gst_actor_client_scope() IS NULL OR p_client_id = ANY (public.gst_actor_client_scope()))
          AND NOT (p_client_id = ANY (public.gst_actor_hidden_clients())));
$$;
GRANT EXECUTE ON FUNCTION public.gst_client_in_scope(uuid) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. A new client is pending unless the Firm Admin adds it; the approval
--    columns change only through client_approval_decide
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clients_approval_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_request_actor();
  v_name text;
BEGIN
  IF v_actor IS NOT NULL THEN
    SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  END IF;
  NEW.approval_requested_by := COALESCE(v_actor, NEW.created_by);
  NEW.approval_requested_by_name := v_name;
  NEW.approval_note := NULL;
  IF v_actor IS NOT NULL AND public.client_approver_level(COALESCE(public.staff_level_of(v_actor), '')) THEN
    NEW.approval_status := 'approved';
    NEW.approval_decided_by := v_actor;
    NEW.approval_decided_by_name := v_name;
    NEW.approval_decided_at := now();
  ELSIF current_setting('request.headers', true) IS NULL OR current_setting('request.headers', true) = '' THEN
    -- Not an API request (SQL editor, migration, a definer job): as written,
    -- approved unless it says otherwise.
    NEW.approval_status := COALESCE(NEW.approval_status, 'approved');
  ELSE
    NEW.approval_status := 'pending';
    NEW.approval_decided_by := NULL;
    NEW.approval_decided_by_name := NULL;
    NEW.approval_decided_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS a_clients_approval_on_insert ON public.clients;
CREATE TRIGGER a_clients_approval_on_insert BEFORE INSERT ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_approval_on_insert();

CREATE OR REPLACE FUNCTION public.clients_approval_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('gst.client_approval', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF current_setting('request.headers', true) IS NULL OR current_setting('request.headers', true) = '' THEN
    RETURN NEW;  -- SQL editor / migrations
  END IF;
  IF NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approval_requested_by IS DISTINCT FROM OLD.approval_requested_by
     OR NEW.approval_requested_by_name IS DISTINCT FROM OLD.approval_requested_by_name
     OR NEW.approval_decided_by IS DISTINCT FROM OLD.approval_decided_by
     OR NEW.approval_decided_by_name IS DISTINCT FROM OLD.approval_decided_by_name
     OR NEW.approval_decided_at IS DISTINCT FROM OLD.approval_decided_at
     OR NEW.approval_note IS DISTINCT FROM OLD.approval_note THEN
    RAISE EXCEPTION 'A client is approved or rejected only by the Firm Admin (Dashboard, Clients waiting for approval).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS a_clients_approval_guard ON public.clients;
CREATE TRIGGER a_clients_approval_guard BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_approval_guard();

-- ---------------------------------------------------------------------------
-- 4. The Firm Admin's alerts: a pending client says so; every new staff user
-- ---------------------------------------------------------------------------
ALTER TABLE public.admin_alerts DROP CONSTRAINT IF EXISTS admin_alerts_kind_check;
ALTER TABLE public.admin_alerts ADD CONSTRAINT admin_alerts_kind_check
  CHECK (kind IN ('new_client', 'many_ips', 'new_user'));

CREATE OR REPLACE FUNCTION public.admin_alert_new_client()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_request_actor();
  v_name text;
BEGIN
  IF v_actor IS NOT NULL THEN
    SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  END IF;
  INSERT INTO public.admin_alerts (kind, user_id, user_name, client_id, title, detail)
  VALUES ('new_client', v_actor, v_name, NEW.id,
          CASE WHEN NEW.approval_status = 'pending'
               THEN 'New client waiting for your approval: ' ELSE 'New client added: ' END
            || COALESCE(NEW.name, '(no name)'),
          'GSTIN ' || COALESCE(NEW.gstin, '-') || ', added by ' || COALESCE(v_name, 'an unknown user'));
  IF NEW.approval_status = 'pending' THEN
    INSERT INTO public.client_approval_log (client_id, client_name, client_gstin, decision, by_user, by_name)
    VALUES (NEW.id, NEW.name, NEW.gstin, 'requested', v_actor, v_name);
  END IF;
  RETURN NEW;
EXCEPTION WHEN others THEN
  RETURN NEW;  -- an alert never stops a client from being added
END;
$$;
DROP TRIGGER IF EXISTS admin_alert_new_client ON public.clients;
CREATE TRIGGER admin_alert_new_client AFTER INSERT ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.admin_alert_new_client();

-- A new staff user (a profile is made for every staff login).
CREATE OR REPLACE FUNCTION public.admin_alert_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_request_actor();
  v_name text;
BEGIN
  IF v_actor IS NOT NULL THEN
    SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  END IF;
  INSERT INTO public.admin_alerts (kind, user_id, user_name, title, detail)
  VALUES ('new_user', v_actor, v_name,
          'New user added: ' || COALESCE(NULLIF(trim(NEW.first_name), ''), NEW.email, '(no name)'),
          COALESCE('Login ' || NEW.email || ', ', '') || 'added by ' || COALESCE(v_name, 'an unknown user'));
  RETURN NEW;
EXCEPTION WHEN others THEN
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS admin_alert_new_user ON public.profiles;
CREATE TRIGGER admin_alert_new_user AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.admin_alert_new_user();

-- ---------------------------------------------------------------------------
-- 5. The guard on every table that holds a client's rows: allotment AND
--    approval. Re-run this section for a new table with client_id.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_pred text;
BEGIN
  FOR r IN
    SELECT c.relname, CASE WHEN c.relname = 'clients' THEN 'id' ELSE 'client_id' END AS col
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND c.relrowsecurity
       AND c.relname NOT IN ('staff_client_scope', 'staff_client_allotments', 'staff_client_allotment_log',
                             'client_approval_log')
       AND EXISTS (
         SELECT 1 FROM pg_attribute a
          WHERE a.attrelid = c.oid AND NOT a.attisdropped AND a.atttypid = 'uuid'::regtype
            AND a.attname = CASE WHEN c.relname = 'clients' THEN 'id' ELSE 'client_id' END)
  LOOP
    v_pred := format(
      '(%1$I IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR %1$I = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))'
      ' AND NOT (%1$I = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))',
      r.col);
    EXECUTE format('DROP POLICY IF EXISTS staff_client_scope_guard ON public.%I', r.relname);
    EXECUTE format('CREATE POLICY staff_client_scope_guard ON public.%I AS RESTRICTIVE FOR ALL TO public USING %s WITH CHECK %s',
                   r.relname, v_pred, v_pred);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Approve or reject (the Firm Admin, by session token)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.client_approval_decide(
  p_token text, p_client_id uuid, p_decision text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.auth_session_of(p_token);
  v_name text;
  c public.clients;
  v_note text := NULLIF(trim(COALESCE(p_note, '')), '');
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.user_kind <> 'staff' OR NOT public.client_approver_level(COALESCE(public.staff_level_of(s.user_id), '')) THEN
    RAISE EXCEPTION 'Only the Firm Admin approves new clients.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_decision = 'rejected' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Give a reason for rejecting the client.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = p_client_id FOR UPDATE;
  IF c.id IS NULL THEN
    RAISE EXCEPTION 'That client is no longer there.' USING ERRCODE = 'no_data_found';
  END IF;
  IF c.approval_status = p_decision THEN
    RETURN jsonb_build_object('client_id', c.id, 'approval_status', c.approval_status, 'unchanged', true);
  END IF;
  IF c.approval_status = 'approved' THEN
    RAISE EXCEPTION 'This client is already approved.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT first_name INTO v_name FROM public.profiles WHERE user_id = s.user_id;

  PERFORM set_config('gst.client_approval', 'on', true);
  UPDATE public.clients
     SET approval_status = p_decision,
         approval_decided_by = s.user_id,
         approval_decided_by_name = v_name,
         approval_decided_at = now(),
         approval_note = v_note
   WHERE id = c.id;
  PERFORM set_config('gst.client_approval', 'off', true);

  INSERT INTO public.client_approval_log (client_id, client_name, client_gstin, decision, by_user, by_name, note)
  VALUES (c.id, c.name, c.gstin, p_decision, s.user_id, v_name, v_note);
  UPDATE public.admin_alerts SET acknowledged_at = now(), acknowledged_by = s.user_id
   WHERE kind = 'new_client' AND client_id = c.id AND acknowledged_at IS NULL;

  RETURN jsonb_build_object('client_id', c.id, 'approval_status', p_decision);
END;
$$;
REVOKE ALL ON FUNCTION public.client_approval_decide(text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.client_approval_decide(text, uuid, text, text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. New columns on clients are readable with the public key
-- ---------------------------------------------------------------------------
SELECT public.login_hash_columns_regrant();

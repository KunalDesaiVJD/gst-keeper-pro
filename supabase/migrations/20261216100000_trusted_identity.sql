-- Trusted identity (security audit Phase 0, 14 Dec 2026).
--
-- The database stops believing who a caller SAYS it is (p_actor_id, the
-- x-gst-actor header) and believes only what it can prove:
--   * the app's sign-in session, header x-gst-session (auth_sessions), or
--   * a paired extension / office agent, header x-gst-device (extension_devices),
--     acting as the staff member who paired it, or
--   * the service role and the database itself (pg_cron, migrations).
-- Everything else is refused before it reaches a table (PostgREST pre-request
-- gate, section 8), except the few calls a signed-out page needs (login,
-- password reset, engagement letter, BU confirmation, the firm's logo).
--
-- Sections 1 and 2 bring into the repository the session layer that was
-- applied straight to live on 11-12 Dec 2026 (step1_session_helpers ..
-- step5a, cover_approval_and_reply_log), so a new firm built from the
-- migrations gets it too, and finish it: no fallback to the caller's claim.
--
-- Idempotent: safe to run again. Undo for the gate and the dropped policies is
-- at the end of the file (commented out).

SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 0. Backups used by the rewrites and the undo block
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_fix_function_backup (
  sig text PRIMARY KEY,
  def text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.gst_fix_function_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_fix_function_backup FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.gst_fix_policy_backup (
  tablename text NOT NULL,
  policyname text NOT NULL,
  create_sql text NOT NULL,
  dropped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tablename, policyname)
);
ALTER TABLE public.gst_fix_policy_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_fix_policy_backup FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.gst_session_header_stats (
  day date PRIMARY KEY,
  with_header integer NOT NULL DEFAULT 0,
  without_header integer NOT NULL DEFAULT 0
);
ALTER TABLE public.gst_session_header_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_session_header_stats FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Who is calling
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_request_header(p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v text := current_setting('request.headers', true);
BEGIN
  IF COALESCE(v, '') = '' OR NOT pg_input_is_valid(v, 'json') THEN
    RETURN NULL;
  END IF;
  IF json_typeof(v::json) <> 'object' THEN
    RETURN NULL;
  END IF;
  RETURN v::json ->> p_name;
END;
$$;

CREATE OR REPLACE FUNCTION public.gst_session_token()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v text := public.gst_request_header('x-gst-session');
BEGIN
  IF v IS NULL OR length(v) < 32 OR length(v) > 512 THEN
    RETURN NULL;
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.gst_device_key()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v text := public.gst_request_header('x-gst-device');
BEGIN
  IF v IS NULL OR length(v) < 32 OR length(v) > 512 THEN
    RETURN NULL;
  END IF;
  RETURN v;
END;
$$;

-- The service role (Edge Functions with the service key) and the database
-- itself (pg_cron, triggers fired by them, migrations) are trusted callers.
CREATE OR REPLACE FUNCTION public.gst_internal_call()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  c text := current_setting('request.jwt.claims', true);
  h text := current_setting('request.headers', true);
BEGIN
  IF COALESCE(c, '') <> '' AND pg_input_is_valid(c, 'json') AND json_typeof(c::json) = 'object'
     AND (c::json ->> 'role') = 'service_role' THEN
    RETURN true;
  END IF;
  RETURN COALESCE(c, '') = '' AND COALESCE(h, '') = '';
END;
$$;

-- The proven caller: a live sign-in session, else a paired device (acting as
-- the staff member who paired it, while that person still holds a staff level
-- and was not signed out everywhere after pairing).
CREATE OR REPLACE FUNCTION public.gst_session()
RETURNS TABLE (session_id uuid, user_id uuid, user_kind text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  (SELECT s.id, s.user_id, s.user_kind
     FROM public.auth_sessions s
    WHERE public.gst_session_token() IS NOT NULL
      AND s.token_hash = encode(digest(public.gst_session_token(), 'sha256'), 'hex')
      AND s.ended_at IS NULL
      AND NOT (s.user_kind = 'staff' AND EXISTS (
            SELECT 1 FROM public.profiles p
             WHERE p.user_id = s.user_id
               AND p.sessions_ended_at IS NOT NULL
               AND p.sessions_ended_at > s.created_at))
    LIMIT 1)
  UNION ALL
  (SELECT d.id, d.paired_by, 'staff'::text
     FROM public.extension_devices d
    WHERE public.gst_session_token() IS NULL
      AND public.gst_device_key() IS NOT NULL
      AND d.key_hash = encode(digest(public.gst_device_key(), 'sha256'), 'hex')
      AND d.revoked_at IS NULL
      AND d.paired_by IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.user_roles r
                   WHERE r.user_id = d.paired_by
                     AND r.role::text IN ('firm_admin', 'gst_manager', 'employee'))
      AND NOT EXISTS (SELECT 1 FROM public.profiles p
                       WHERE p.user_id = d.paired_by
                         AND p.sessions_ended_at IS NOT NULL
                         AND p.sessions_ended_at > d.paired_at)
    LIMIT 1);
$$;

CREATE OR REPLACE FUNCTION public.gst_session_user_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_id FROM public.gst_session() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.gst_session_kind()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_kind FROM public.gst_session() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.gst_session_staff_level()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.staff_level_of(s.user_id) FROM public.gst_session() s WHERE s.user_kind = 'staff' LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.gst_is_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(public.gst_session_staff_level() IS NOT NULL, false);
$$;

CREATE OR REPLACE FUNCTION public.gst_staff_can(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT CASE
       WHEN lvl IN ('firm_admin', 'gst_manager') THEN true
       WHEN lvl = 'employee' THEN EXISTS (
         SELECT 1 FROM public.user_permissions up
          WHERE up.user_id = public.gst_session_user_id() AND up.permission_key = p_key)
       ELSE false
     END
     FROM (SELECT public.gst_session_staff_level() AS lvl) x),
    false);
$$;

CREATE OR REPLACE FUNCTION public.gst_session_client_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.user_id FROM public.gst_session() s WHERE s.user_kind = 'client' LIMIT 1;
$$;

-- Who acts: the proven caller; the x-gst-actor header only when the caller is
-- trusted (an Edge Function on the service key naming the person it acts for).
CREATE OR REPLACE FUNCTION public.gst_verified_actor()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v uuid := public.gst_session_user_id();
  h text;
BEGIN
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  IF public.gst_internal_call() THEN
    h := btrim(public.gst_request_header('x-gst-actor'));
    IF h ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN h::uuid;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- A function's p_actor_id: the proven caller; the passed id only for trusted callers.
CREATE OR REPLACE FUNCTION public.gst_actor(p uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.gst_session_user_id(),
                  CASE WHEN public.gst_internal_call() THEN p END);
$$;

CREATE OR REPLACE FUNCTION public.gst_request_actor()
RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT public.gst_verified_actor();
$$;

CREATE OR REPLACE FUNCTION public.twob__request_actor()
RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT public.gst_verified_actor();
$$;

CREATE OR REPLACE FUNCTION public.gst_actor_client_scope()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_actor uuid;
  v_uid uuid;
  v_kind text;
BEGIN
  SELECT s.user_id, s.user_kind INTO v_uid, v_kind FROM public.gst_session() s LIMIT 1;
  IF v_kind = 'client' THEN
    RETURN array[v_uid];
  ELSIF v_kind = 'staff' THEN
    v_actor := v_uid;
  ELSE
    v_actor := public.gst_verified_actor();   -- trusted callers only
    IF v_actor IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.staff_client_scope s WHERE s.user_id = v_actor AND s.restricted) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_actor AND r.role::text IN ('firm_admin', 'gst_manager')) THEN
    RETURN NULL;
  END IF;
  RETURN COALESCE(array(SELECT a.client_id FROM public.staff_client_allotments a WHERE a.user_id = v_actor), '{}'::uuid[]);
END;
$function$;

-- The change log names the proven person (was: the x-gst-actor header).
CREATE OR REPLACE FUNCTION public.gst_change_log_context(OUT actor uuid, OUT actor_name text, OUT source text, OUT request text)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_raw text := current_setting('request.headers', true);
  v_raw_claims text := current_setting('request.jwt.claims', true);
  v_seen text := COALESCE(v_raw, '') || chr(2) || COALESCE(v_raw_claims, '') || chr(3);
  v_cache text := current_setting('gst_change_log.context', true);
  v_parts text[];
  h json;
  v_claims json;
  v_source text;
BEGIN
  IF v_cache IS NOT NULL AND starts_with(v_cache, v_seen) THEN
    v_parts := string_to_array(substr(v_cache, length(v_seen) + 1), chr(1));
    actor := NULLIF(v_parts[1], '')::uuid;
    actor_name := NULLIF(v_parts[2], '');
    source := v_parts[3];
    request := NULLIF(v_parts[4], '');
    RETURN;
  END IF;
  IF v_raw <> '' AND pg_input_is_valid(v_raw, 'json') THEN
    h := v_raw::json;
    IF json_typeof(h) <> 'object' THEN h := NULL; END IF;
  END IF;
  IF v_raw_claims <> '' AND pg_input_is_valid(v_raw_claims, 'json') THEN
    v_claims := v_raw_claims::json;
    IF json_typeof(v_claims) <> 'object' THEN v_claims := NULL; END IF;
  END IF;
  actor := public.gst_verified_actor();
  IF actor IS NOT NULL THEN
    actor_name := public.gst_change_log_actor_name(actor);
  END IF;
  v_source := lower(btrim(h ->> 'x-gst-source'));
  source := CASE
    WHEN v_source IN ('app', 'extension', 'agent') THEN v_source
    WHEN (v_claims ->> 'role') = 'service_role' THEN 'system'
    WHEN h IS NULL AND v_claims IS NULL THEN 'system'
    ELSE 'unknown'
  END;
  request := left(COALESCE(NULLIF(btrim(h ->> 'x-gst-request'), ''), h ->> 'sb-request-id', h ->> 'x-request-id', h ->> 'cf-ray'), 80);
  PERFORM set_config('gst_change_log.context', v_seen || concat_ws(chr(1), COALESCE(actor::text, ''),
    COALESCE(replace(actor_name, chr(1), ' '), ''), source, COALESCE(replace(request, chr(1), ' '), '')), true);
END;
$function$;

-- Session status for the app's once-a-minute check (kept as on live, with the
-- header counter that showed whether the app sends x-gst-session).
CREATE OR REPLACE FUNCTION public.auth_session_status(p_token text)
 RETURNS TABLE(status text, reason text, user_id uuid, user_kind text, ended_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s public.auth_sessions;
  v_has boolean;
BEGIN
  s := public.auth_session_of(p_token);
  IF s.id IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::text, NULL::uuid, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF s.ended_at IS NOT NULL THEN
    RETURN QUERY SELECT 'ended'::text, s.ended_reason, s.user_id, s.user_kind, s.ended_at;
    RETURN;
  END IF;
  IF s.last_seen_at < now() - interval '1 minute' THEN
    UPDATE public.auth_sessions SET last_seen_at = now() WHERE id = s.id;
  END IF;
  BEGIN
    v_has := public.gst_session_token() IS NOT DISTINCT FROM p_token;
    INSERT INTO public.gst_session_header_stats AS h (day, with_header, without_header)
    VALUES ((now() AT TIME ZONE 'Asia/Kolkata')::date, v_has::int, (NOT v_has)::int)
    ON CONFLICT (day) DO UPDATE
      SET with_header = h.with_header + excluded.with_header,
          without_header = h.without_header + excluded.without_header;
  EXCEPTION WHEN others THEN
    NULL;
  END;
  RETURN QUERY SELECT 'active'::text, NULL::text, s.user_id, s.user_kind, NULL::timestamptz;
END;
$function$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.gst_request_header(text)', 'public.gst_session_token()', 'public.gst_device_key()',
    'public.gst_internal_call()', 'public.gst_session()', 'public.gst_session_user_id()',
    'public.gst_session_kind()', 'public.gst_session_staff_level()', 'public.gst_is_staff()',
    'public.gst_staff_can(text)', 'public.gst_session_client_id()', 'public.gst_verified_actor()',
    'public.gst_actor(uuid)', 'public.gst_request_actor()', 'public.twob__request_actor()',
    'public.gst_actor_client_scope()'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Every function that takes the actor as a parameter reads it through
--    gst_actor() (the 11 Dec rewrite, run again for functions added since).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_def text;
  v_pos int;
  v_head text;
  v_body text;
  v_new text;
  v_count int := 0;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, a.nm
      FROM pg_proc p
      JOIN pg_language l ON l.oid = p.prolang
     CROSS JOIN LATERAL (SELECT CASE WHEN 'p_actor_id' = ANY(p.proargnames) THEN 'p_actor_id' ELSE 'p_actor' END AS nm) a
     WHERE p.pronamespace = 'public'::regnamespace
       AND l.lanname = 'plpgsql'
       AND ('p_actor_id' = ANY(p.proargnames) OR 'p_actor' = ANY(p.proargnames))
       AND format_type(p.proargtypes[array_position(p.proargnames, a.nm) - 1], NULL) = 'uuid'
       AND COALESCE(p.proargmodes[array_position(p.proargnames, a.nm)]::text, 'i') = 'i'
       AND has_function_privilege('anon', p.oid, 'execute')
       AND p.prosrc !~ 'gst_actor\('
       AND COALESCE((regexp_match(p.prosrc, '^(.*?)\mBEGIN\M', 'is'))[1], '') !~* ('\m' || a.nm || '\M')
  LOOP
    v_def := pg_get_functiondef(r.oid);
    INSERT INTO public.gst_fix_function_backup (sig, def) VALUES (r.sig, v_def)
      ON CONFLICT (sig) DO NOTHING;
    v_pos := position('AS $function$' IN v_def);
    IF v_pos = 0 THEN
      RAISE EXCEPTION 'trusted identity: unexpected definition layout for %', r.sig;
    END IF;
    v_head := left(v_def, v_pos + 12);
    v_body := substr(v_def, v_pos + 13);
    v_new := regexp_replace(v_body, '\mBEGIN\M', 'BEGIN ' || r.nm || ' := public.gst_actor(' || r.nm || ');', 'i');
    IF v_new = v_body THEN
      RAISE EXCEPTION 'trusted identity: no BEGIN found in %', r.sig;
    END IF;
    EXECUTE v_head || v_new;
    v_count := v_count + 1;
  END LOOP;
  RAISE NOTICE 'trusted identity: % functions now read the proven actor', v_count;
END $$;

-- SQL-language helpers that check an actor parameter.
CREATE OR REPLACE FUNCTION public.notice_case_admin(p_actor_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.user_roles r
                  WHERE r.user_id = public.gst_actor(p_actor_id)
                    AND r.role::text IN ('firm_admin', 'gst_manager'))
$function$;

-- ---------------------------------------------------------------------------
-- 3. A paired device reads only the portal passwords of clients its person
--    may reach (allotment, clients awaiting approval).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.extension_portal_password(p_device_key text, p_client_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  d public.extension_devices;
  v text;
BEGIN
  IF p_device_key IS NULL OR length(p_device_key) < 32 THEN
    RAISE EXCEPTION 'This Chrome is not paired with GST Keeper. Open GST Keeper in this Chrome and sign in.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM public.extension_devices WHERE key_hash = encode(digest(p_device_key, 'sha256'), 'hex');
  IF d.id IS NULL OR d.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'This Chrome is not paired with GST Keeper. Open GST Keeper in this Chrome and sign in.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles r
                  WHERE r.user_id = d.paired_by AND r.role::text IN ('firm_admin', 'gst_manager', 'employee'))
     OR EXISTS (SELECT 1 FROM public.profiles p
                 WHERE p.user_id = d.paired_by AND p.sessions_ended_at IS NOT NULL AND p.sessions_ended_at > d.paired_at) THEN
    RAISE EXCEPTION 'This Chrome was paired by someone who is no longer signed in to GST Keeper. Open GST Keeper in this Chrome and sign in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The request carries the same key as x-gst-device, so the scope below is the pairing person's.
  IF public.gst_session_user_id() IS DISTINCT FROM d.paired_by OR NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'This client is not one of the clients the person who paired this Chrome may work on.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT gst_password INTO v FROM public.client_portal_secrets WHERE client_id = p_client_id;
  UPDATE public.extension_devices SET last_used_at = now(), reads = reads + 1 WHERE id = d.id;
  INSERT INTO public.client_portal_secret_log (client_id, action, device_id, user_name)
  VALUES (p_client_id, 'device_read', d.id, d.label);
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.extension_portal_password(text, uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.extension_portal_password(text, uuid) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Staff forgot-password request without reading profiles as a stranger.
--    Answers the same whether or not the name exists.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_password_reset_request(p_name text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid;
  v_name text;
BEGIN
  IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RETURN true;
  END IF;
  SELECT p.user_id, p.first_name INTO v_user, v_name
    FROM public.profiles p
    JOIN public.user_roles r ON r.user_id = p.user_id AND r.role::text IN ('firm_admin', 'gst_manager', 'employee')
   WHERE lower(p.first_name) = lower(btrim(p_name))
   LIMIT 1;
  IF v_user IS NULL THEN
    RETURN true;
  END IF;
  IF (SELECT count(*) FROM public.password_reset_requests q
       WHERE q.user_id = v_user AND q.requested_at > now() - interval '1 day') >= 3 THEN
    RETURN true;
  END IF;
  INSERT INTO public.password_reset_requests (user_id, requested_by_name, status)
  VALUES (v_user, v_name, 'pending');
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.staff_password_reset_request(text) FROM public;
GRANT EXECUTE ON FUNCTION public.staff_password_reset_request(text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Table rules: a proven staff member, or a client on its own rows.
--    The old open rules (USING (true), "for development") are dropped; their
--    text is kept in gst_fix_policy_backup for the undo block.
-- ---------------------------------------------------------------------------

-- 5a. Staff rules beside every open rule (as 11 Dec step 5a, for tables added since).
DO $$
DECLARE
  r record;
  v_name text;
  v_expr text := '((select public.gst_is_staff()))';
BEGIN
  FOR r IN
    SELECT DISTINCT tablename, cmd
      FROM pg_policies
     WHERE schemaname = 'public'
       AND permissive = 'PERMISSIVE'
       AND roles && array['public', 'anon']::name[]
       AND COALESCE(qual, 'true') = 'true'
       AND COALESCE(with_check, 'true') = 'true'
  LOOP
    v_name := 'gst_session_staff_' || lower(r.cmd);
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tablename AND policyname = v_name) THEN
      CONTINUE;
    END IF;
    IF r.cmd IN ('SELECT', 'DELETE') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I AS PERMISSIVE FOR %s TO anon, authenticated USING %s', v_name, r.tablename, r.cmd, v_expr);
    ELSIF r.cmd = 'INSERT' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I AS PERMISSIVE FOR INSERT TO anon, authenticated WITH CHECK %s', v_name, r.tablename, v_expr);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I AS PERMISSIVE FOR %s TO anon, authenticated USING %s WITH CHECK %s', v_name, r.tablename, r.cmd, v_expr, v_expr);
    END IF;
  END LOOP;

  -- A client login reads its own rows of every table that names a client.
  FOR r IN
    SELECT DISTINCT p.tablename
      FROM pg_policies p
     WHERE p.schemaname = 'public'
       AND p.permissive = 'PERMISSIVE'
       AND p.roles && array['public', 'anon']::name[]
       AND p.cmd IN ('SELECT', 'ALL')
       AND COALESCE(p.qual, 'true') = 'true'
       AND (p.tablename = 'clients'
            OR EXISTS (SELECT 1 FROM information_schema.columns c
                        WHERE c.table_schema = 'public' AND c.table_name = p.tablename
                          AND c.column_name = 'client_id' AND c.data_type = 'uuid'))
  LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tablename AND policyname = 'gst_session_client_select') THEN
      CONTINUE;
    END IF;
    EXECUTE format('CREATE POLICY gst_session_client_select ON public.%I AS PERMISSIVE FOR SELECT TO anon, authenticated USING (%s = (select public.gst_session_client_id()))',
                   r.tablename, CASE WHEN r.tablename = 'clients' THEN 'id' ELSE 'client_id' END);
  END LOOP;
END $$;

-- 5b. What a client login writes itself: its own Import 2B (the firm, 20 Nov
--     2026) and the documents it uploads for a notice.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['twob_import_docs', 'books_register', 'bills_not_in_2b', 'bills_not_in_books', 'twob_versions'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS gst_session_client_write ON public.%I', t);
    EXECUTE format('CREATE POLICY gst_session_client_write ON public.%I AS PERMISSIVE FOR ALL TO anon, authenticated '
                   'USING (client_id = (select public.gst_session_client_id())) '
                   'WITH CHECK (client_id = (select public.gst_session_client_id()))', t);
  END LOOP;
  IF to_regclass('public.matter_documents') IS NOT NULL THEN
    DROP POLICY IF EXISTS gst_session_client_select ON public.matter_documents;
    CREATE POLICY gst_session_client_select ON public.matter_documents AS PERMISSIVE FOR SELECT TO anon, authenticated
      USING (EXISTS (SELECT 1 FROM public.litigation_matters m
                      WHERE m.id = matter_documents.matter_id AND m.client_id = (select public.gst_session_client_id())));
    DROP POLICY IF EXISTS gst_session_client_insert ON public.matter_documents;
    CREATE POLICY gst_session_client_insert ON public.matter_documents AS PERMISSIVE FOR INSERT TO anon, authenticated
      WITH CHECK (EXISTS (SELECT 1 FROM public.litigation_matters m
                           WHERE m.id = matter_documents.matter_id AND m.client_id = (select public.gst_session_client_id())));
  END IF;
END $$;

-- 5c. Reference lists a client login may read (no client data in them).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notice_stages', 'reply_issue_types', 'gst_holidays', 'gst_limitation_years',
                           'rcm_masters', 'notice_form_rules', 'notice_type_settings', 'return_reminder_schedules'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS gst_session_any_select ON public.%I', t);
    EXECUTE format('CREATE POLICY gst_session_any_select ON public.%I AS PERMISSIVE FOR SELECT TO anon, authenticated '
                   'USING ((select public.gst_session_user_id()) IS NOT NULL)', t);
  END LOOP;
END $$;

-- 5d. Drop the open rules. The firm's name and logo stay readable by anyone
--     (login page): policy firm_profile_read.
DO $$
DECLARE
  r record;
  v_sql text;
  v_n int := 0;
BEGIN
  FOR r IN
    SELECT p.tablename, p.policyname, p.cmd, p.roles, p.qual, p.with_check
      FROM pg_policies p
     WHERE p.schemaname = 'public'
       AND p.permissive = 'PERMISSIVE'
       AND p.roles && array['public', 'anon']::name[]
       AND COALESCE(p.qual, 'true') = 'true'
       AND COALESCE(p.with_check, 'true') = 'true'
       AND NOT (p.tablename = 'firm_profile' AND p.policyname = 'firm_profile_read')
  LOOP
    v_sql := format('CREATE POLICY %I ON public.%I AS PERMISSIVE FOR %s TO %s', r.policyname, r.tablename, r.cmd,
                    array_to_string(ARRAY(SELECT quote_ident(x) FROM unnest(r.roles) x), ', '))
             || CASE WHEN r.qual IS NOT NULL THEN ' USING (' || r.qual || ')' ELSE '' END
             || CASE WHEN r.with_check IS NOT NULL THEN ' WITH CHECK (' || r.with_check || ')' ELSE '' END;
    INSERT INTO public.gst_fix_policy_backup (tablename, policyname, create_sql)
    VALUES (r.tablename, r.policyname, v_sql)
    ON CONFLICT (tablename, policyname) DO UPDATE SET create_sql = excluded.create_sql, dropped_at = now();
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'trusted identity: dropped % open rules', v_n;
END $$;

-- 5e. The Liberal / Strict switch: only the Firm Admin or a GST Manager may
--     change it, whatever screen or key writes (it was checked on screen only).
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
REVOKE EXECUTE ON FUNCTION public.clients_liberal_switch_guard() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS a_clients_liberal_switch_guard ON public.clients;
CREATE TRIGGER a_clients_liberal_switch_guard
  BEFORE UPDATE OF liberal_2b_reconciliation ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_liberal_switch_guard();

-- ---------------------------------------------------------------------------
-- 6. Storage: uploads need a proven caller; nobody lists or overwrites filed
--    returns with the public key. Files are read through doc-open.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can view return PDFs" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can upload return PDFs" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can update return PDFs" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can delete chat attachments" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can upload chat attachments" ON storage.objects;
DROP POLICY IF EXISTS "Chat attachments are publicly accessible" ON storage.objects;
DROP POLICY IF EXISTS "Annual return evidence upload" ON storage.objects;
DROP POLICY IF EXISTS "Annual return evidence read" ON storage.objects;

DROP POLICY IF EXISTS gst_return_pdfs_insert ON storage.objects;
CREATE POLICY gst_return_pdfs_insert ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'return-pdfs'
              AND ((select public.gst_is_staff()) OR (select public.gst_session_client_id()) IS NOT NULL));
DROP POLICY IF EXISTS gst_return_pdfs_select ON storage.objects;
CREATE POLICY gst_return_pdfs_select ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'return-pdfs' AND (select public.gst_is_staff()));
DROP POLICY IF EXISTS gst_return_pdfs_update ON storage.objects;
CREATE POLICY gst_return_pdfs_update ON storage.objects FOR UPDATE TO anon, authenticated
  USING (bucket_id = 'return-pdfs' AND (select public.gst_is_staff()))
  WITH CHECK (bucket_id = 'return-pdfs' AND (select public.gst_is_staff()));
DROP POLICY IF EXISTS gst_chat_attachments_insert ON storage.objects;
CREATE POLICY gst_chat_attachments_insert ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'chat-attachments' AND (select public.gst_session_user_id()) IS NOT NULL);
DROP POLICY IF EXISTS gst_annual_return_evidence_insert ON storage.objects;
CREATE POLICY gst_annual_return_evidence_insert ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'annual-return-evidence' AND (select public.gst_is_staff()));

-- ---------------------------------------------------------------------------
-- 7. Scheduled jobs prove themselves to Edge Functions (header x-gst-cron,
--    a random secret kept in Vault; the functions check it through
--    gst_cron_check, which only the service role may call).
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'gst_cron_secret') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'gst_cron_secret',
      'Proof the pg_cron jobs send to Edge Functions (header x-gst-cron)');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.gst_cron_secret() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'gst_cron_secret' LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.gst_cron_secret() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.gst_cron_check(p_secret text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_secret IS NOT NULL AND length(p_secret) >= 32 AND p_secret = public.gst_cron_secret()
$$;
REVOKE ALL ON FUNCTION public.gst_cron_check(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gst_cron_check(text) TO service_role;

DO $rw$
DECLARE
  r record;
  v_def text;
  v_new text;
  v_pat text := '(\(\s*select\s+decrypted_secret\s+from\s+vault\.decrypted_secrets\s+where\s+name\s*=\s*''gst_cron_anon_key''\s*\))';
  v_rep text := '\1, ''x-gst-cron'', public.gst_cron_secret()';
BEGIN
  FOR r IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('ai_tick_dispatch', 'notice_case_advice_dispatch')
              AND p.prosrc NOT LIKE '%x-gst-cron%'
  LOOP
    v_def := pg_get_functiondef(r.oid);
    v_new := regexp_replace(v_def, v_pat, v_rep, 'gi');
    IF v_new <> v_def THEN EXECUTE v_new; END IF;
  END LOOP;
  FOR r IN SELECT jobname, schedule, command FROM cron.job
            WHERE command ~* 'functions/v1/(queue-gst-reminders|send-gst-email|queue-notice-alerts|notice-ai)'
              AND command NOT LIKE '%x-gst-cron%'
  LOOP
    PERFORM cron.schedule(r.jobname, r.schedule, regexp_replace(r.command, v_pat, v_rep, 'gi'));
  END LOOP;
END $rw$;

-- ---------------------------------------------------------------------------
-- 8. The gate: every API request must come from a proven caller, except the
--    calls a signed-out page needs. Runs before each PostgREST request.
--    Switch: gst_gate_settings.enforce (false = let everything through, for
--    an emergency without undoing the rest).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_gate_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enforce boolean NOT NULL DEFAULT true,
  refused_today integer NOT NULL DEFAULT 0,
  refused_day date
);
ALTER TABLE public.gst_gate_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_gate_settings FROM anon, authenticated;
INSERT INTO public.gst_gate_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- What a client login may call (the client screens: Dashboard, Import 2B,
-- ITC Summary, GSTR-1 data, Documents). Add a row here when a client screen
-- starts calling a new function; staff functions never belong here.
CREATE TABLE IF NOT EXISTS public.gst_client_rpc_allow (
  name text PRIMARY KEY,
  note text
);
ALTER TABLE public.gst_client_rpc_allow ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_client_rpc_allow FROM anon, authenticated;
INSERT INTO public.gst_client_rpc_allow (name, note) VALUES
  ('auth_session_status', 'session check'),
  ('licence_state', 'licence banner'),
  ('gst_my_duties', 'answers none for a client'),
  ('gst_my_scoped_duties', 'answers none for a client'),
  ('gst_policy', 'Strict / Liberal reads'),
  ('gst_policy_mode', 'Strict / Liberal reads'),
  ('gst_hsn_required', 'policy read'),
  ('complete_client_first_login', 'first sign-in'),
  ('client_password_reset_request', 'forgot password'),
  ('client_password_reset_check', 'forgot password'),
  ('client_password_reset_complete', 'forgot password'),
  ('client_doc_requests', 'Documents'),
  ('client_doc_request_upload', 'Documents'),
  ('filing_effective_return_type', 'Dashboard'),
  ('auth_trusted_devices_list', 'own trusted devices'),
  ('auth_trusted_device_revoke', 'own trusted devices'),
  ('twob_month_state', 'Import 2B'),
  ('twob_nib_2b_copies', 'Import 2B'),
  ('twob_import2b_step', 'Import 2B'),
  ('twob_import2b_save_book', 'Import 2B books register'),
  ('twob_import2b_flush_version', 'Import 2B'),
  ('twob_import2b_reclaim', 'Import 2B'),
  ('twob_import2b_unreclaim', 'Import 2B'),
  ('twob_import2b_catch_up', 'Import 2B'),
  ('twob_import2b_prior_save', 'Import 2B')
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.gst_pre_request()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p text := COALESCE(current_setting('request.path', true), '');
  m text := upper(COALESCE(current_setting('request.method', true), ''));
  fn text;
BEGIN
  IF public.gst_internal_call() THEN
    RETURN;
  END IF;
  IF public.gst_session_user_id() IS NOT NULL THEN
    -- A client login reaches tables through its own rows (RLS) and only the
    -- database functions the client screens call (gst_client_rpc_allow);
    -- every other function is staff work, even one with no caller check.
    IF public.gst_session_kind() = 'client' THEN
      fn := substring(p from '(?:^|/)rpc/([A-Za-z0-9_]+)/?$');
      IF fn IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.gst_client_rpc_allow a WHERE a.name = fn) THEN
        RAISE SQLSTATE 'PT403' USING MESSAGE = 'This is not available to a client login.',
          DETAIL = format('Function %s is for staff.', fn);
      END IF;
    END IF;
    RETURN;
  END IF;
  IF NOT COALESCE((SELECT enforce FROM public.gst_gate_settings WHERE id), true) THEN
    RETURN;
  END IF;
  IF m = 'OPTIONS' THEN
    RETURN;
  END IF;
  fn := substring(p from '(?:^|/)rpc/([A-Za-z0-9_]+)/?$');
  IF fn IN (
       'auth_session_status', 'licence_state',
       'client_password_reset_request', 'client_password_reset_check', 'client_password_reset_complete',
       'complete_first_login', 'complete_client_first_login', 'staff_password_reset_request',
       'engagement_letter_view', 'engagement_letter_code_request', 'engagement_letter_sign',
       'engagement_letter_decline', 'engagement_letter_withdraw_ai',
       'builder_bu_confirm_lookup', 'builder_bu_confirm_code_request', 'builder_bu_confirm_code_verify',
       'builder_bu_confirm_respond') THEN
    RETURN;
  END IF;
  IF p ~ '(?:^|/)firm_profile/?$' AND m IN ('GET', 'HEAD') THEN
    RETURN;
  END IF;
  RAISE SQLSTATE 'PT401' USING MESSAGE = 'Sign in to GST Keeper again.',
    DETAIL = 'This request did not come from a signed-in session or a paired device.';
END;
$$;
REVOKE ALL ON FUNCTION public.gst_pre_request() FROM public;
GRANT EXECUTE ON FUNCTION public.gst_pre_request() TO anon, authenticated, service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request TO 'public.gst_pre_request';
NOTIFY pgrst, 'reload config';

-- ---------------------------------------------------------------------------
-- 9. Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- open rules left (0, or 1 = firm_profile_read):
--   SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND permissive = 'PERMISSIVE'
--     AND roles && array['public','anon']::name[] AND COALESCE(qual,'true') = 'true' AND COALESCE(with_check,'true') = 'true';
-- the gate is set (public.gst_pre_request):
--   SELECT setconfig FROM pg_db_role_setting WHERE setrole = 'authenticator'::regrole;
-- cron jobs carry the proof (3 rows):
--   SELECT jobname FROM cron.job WHERE command LIKE '%x-gst-cron%';
-- an anonymous caller is nobody (NULL):
--   SELECT public.gst_actor('00000000-0000-0000-0000-000000000001'::uuid) FROM (SELECT set_config('request.headers', '{"x-gst-actor":"x"}', true), set_config('request.jwt.claims', '{"role":"anon"}', true)) s;

-- ---------------------------------------------------------------------------
-- UNDO (only if the app cannot work after this file; run as one block):
--
--   -- a) let every request through again (fast, keeps everything else):
--   UPDATE public.gst_gate_settings SET enforce = false;
--
--   -- b) remove the gate entirely:
--   ALTER ROLE authenticator RESET pgrst.db_pre_request;
--   NOTIFY pgrst, 'reload config';
--
--   -- c) bring back the open rules this file dropped:
--   DO $u$ DECLARE r record; BEGIN
--     FOR r IN SELECT * FROM public.gst_fix_policy_backup LOOP
--       IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=r.tablename AND policyname=r.policyname) THEN
--         EXECUTE r.create_sql;
--       END IF;
--     END LOOP;
--   END $u$;
-- ---------------------------------------------------------------------------

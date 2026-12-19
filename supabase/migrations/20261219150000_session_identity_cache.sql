-- GST Keeper: who is calling is worked out once per statement, not once per row
-- (17 Dec 2026, Notices & Litigation Home stuck loading).
--
-- Why. Since trusted identity (20261217100000) every RLS policy asks
-- gst_is_staff() / gst_session_client_id() / gst_actor_client_scope() /
-- gst_actor_hidden_clients(), and each of those resolves the x-gst-session
-- header again: parse request.headers as JSON, SHA-256 the token, look it up in
-- auth_sessions and profiles, then user_roles / staff_client_scope. A policy's
-- (select ...) runs once per scan, but the notices views call small helper
-- functions per row (notice_case_root, litigation_rule_value,
-- notice_case_key_dates, ...) whose own scans of RLS tables run the policies
-- again on every call. Measured on live as a signed-in staff member, the Home
-- page's notices_command_centre resolved the session 49,368 times and took
-- 12.3 s (0.8 s without RLS); notice_stale_demands 12,200 times, 2.5 s. Over the
-- anon role's 3 s statement timeout every Home figure failed (HTTP 500) and the
-- page kept retrying behind its skeletons.
--
-- What. The four identity functions keep their logic and answers, and remember
-- a found answer for the rest of the statement in transaction-local settings,
-- keyed by the request headers and statement_timestamp(): a new request, a new
-- statement or a different header (another user in a test) is a fresh lookup.
-- Only a found session is remembered; a call with no session, an internal call
-- (service role, pg_cron) and the actor of x-gst-actor are worked out each time
-- as before. Nothing outside these functions changes. Safe to run twice.

-- The key: the headers as PostgREST set them, and this statement's start.
CREATE OR REPLACE FUNCTION public.gst__identity_cache_key()
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT statement_timestamp()::text || '|' || COALESCE(current_setting('request.headers', true), '');
$function$;
REVOKE ALL ON FUNCTION public.gst__identity_cache_key() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst__identity_cache_key() TO postgres, service_role;

-- 1. The session behind x-gst-session (or a paired device's x-gst-device).
CREATE OR REPLACE FUNCTION public.gst_session()
RETURNS TABLE(session_id uuid, user_id uuid, user_kind text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_key text := public.gst__identity_cache_key();
  v_hit text;
  v_tok text;
  v_dev text;
BEGIN
  IF current_setting('gst.idc_session_k', true) = v_key THEN
    v_hit := current_setting('gst.idc_session_v', true);
    IF v_hit IS NOT NULL AND v_hit <> '' THEN
      session_id := split_part(v_hit, ',', 1)::uuid;
      user_id := split_part(v_hit, ',', 2)::uuid;
      user_kind := split_part(v_hit, ',', 3);
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  v_tok := public.gst_session_token();
  IF v_tok IS NOT NULL THEN
    SELECT s.id, s.user_id, s.user_kind INTO session_id, user_id, user_kind
      FROM public.auth_sessions s
     WHERE s.token_hash = encode(digest(v_tok, 'sha256'), 'hex')
       AND s.ended_at IS NULL
       AND NOT (s.user_kind = 'staff' AND EXISTS (
             SELECT 1 FROM public.profiles p
              WHERE p.user_id = s.user_id
                AND p.sessions_ended_at IS NOT NULL
                AND p.sessions_ended_at > s.created_at))
     LIMIT 1;
  ELSE
    v_dev := public.gst_device_key();
    IF v_dev IS NOT NULL THEN
      SELECT d.id, d.paired_by, 'staff'::text INTO session_id, user_id, user_kind
        FROM public.extension_devices d
       WHERE d.key_hash = encode(digest(v_dev, 'sha256'), 'hex')
         AND d.revoked_at IS NULL
         AND d.paired_by IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.user_roles r
                      WHERE r.user_id = d.paired_by
                        AND r.role::text IN ('firm_admin', 'gst_manager', 'employee'))
         AND NOT EXISTS (SELECT 1 FROM public.profiles p
                          WHERE p.user_id = d.paired_by
                            AND p.sessions_ended_at IS NOT NULL
                            AND p.sessions_ended_at > d.paired_at)
       LIMIT 1;
    END IF;
  END IF;

  IF user_id IS NOT NULL THEN
    PERFORM set_config('gst.idc_session_k', v_key, true);
    PERFORM set_config('gst.idc_session_v', session_id::text || ',' || user_id::text || ',' || user_kind, true);
    RETURN NEXT;
  END IF;
  RETURN;
END;
$function$;

-- 2. The staff level of that session (firm_admin / gst_manager / employee).
CREATE OR REPLACE FUNCTION public.gst_session_staff_level()
RETURNS text
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := public.gst__identity_cache_key();
  v_level text;
BEGIN
  IF current_setting('gst.idc_level_k', true) = v_key THEN
    v_level := NULLIF(current_setting('gst.idc_level_v', true), '');
    IF v_level IS NOT NULL THEN
      RETURN v_level;
    END IF;
  END IF;
  SELECT public.staff_level_of(s.user_id) INTO v_level
    FROM public.gst_session() s WHERE s.user_kind = 'staff' LIMIT 1;
  IF v_level IS NOT NULL THEN
    PERFORM set_config('gst.idc_level_k', v_key, true);
    PERFORM set_config('gst.idc_level_v', v_level, true);
  END IF;
  RETURN v_level;
END;
$function$;

-- 3. The clients a session may reach (NULL = no limit), as in 20261217100000.
CREATE OR REPLACE FUNCTION public.gst_actor_client_scope()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := public.gst__identity_cache_key();
  v_hit text;
  v_actor uuid;
  v_uid uuid;
  v_kind text;
  v_out uuid[];
BEGIN
  IF current_setting('gst.idc_scope_k', true) = v_key THEN
    v_hit := current_setting('gst.idc_scope_v', true);
    IF v_hit = 'all' THEN
      RETURN NULL;
    ELSIF v_hit IS NOT NULL AND v_hit <> '' THEN
      RETURN v_hit::uuid[];
    END IF;
  END IF;

  SELECT s.user_id, s.user_kind INTO v_uid, v_kind FROM public.gst_session() s LIMIT 1;
  IF v_kind = 'client' THEN
    v_out := array[v_uid];
  ELSIF v_kind = 'staff' THEN
    v_actor := v_uid;
    IF NOT EXISTS (SELECT 1 FROM public.staff_client_scope s WHERE s.user_id = v_actor AND s.restricted)
       OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_actor AND r.role::text IN ('firm_admin', 'gst_manager')) THEN
      v_out := NULL;
    ELSE
      v_out := COALESCE(array(SELECT a.client_id FROM public.staff_client_allotments a WHERE a.user_id = v_actor), '{}'::uuid[]);
    END IF;
  ELSE
    -- No session: a trusted internal caller's x-gst-actor, worked out each time.
    v_actor := public.gst_verified_actor();
    IF v_actor IS NULL THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.staff_client_scope s WHERE s.user_id = v_actor AND s.restricted) THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_actor AND r.role::text IN ('firm_admin', 'gst_manager')) THEN
      RETURN NULL;
    END IF;
    RETURN COALESCE(array(SELECT a.client_id FROM public.staff_client_allotments a WHERE a.user_id = v_actor), '{}'::uuid[]);
  END IF;

  PERFORM set_config('gst.idc_scope_k', v_key, true);
  PERFORM set_config('gst.idc_scope_v', COALESCE(v_out::text, 'all'), true);
  RETURN v_out;
END;
$function$;

-- 4. Clients not yet approved that this caller may not see, as in 20261211100000.
CREATE OR REPLACE FUNCTION public.gst_actor_hidden_clients()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text;
  v_hit text;
  v_actor uuid;
  v_out uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.approval_status <> 'approved') THEN
    RETURN '{}'::uuid[];
  END IF;
  v_key := public.gst__identity_cache_key();
  IF current_setting('gst.idc_hidden_k', true) = v_key THEN
    v_hit := current_setting('gst.idc_hidden_v', true);
    IF v_hit IS NOT NULL AND v_hit <> '' THEN
      RETURN v_hit::uuid[];
    END IF;
  END IF;
  -- The service role and direct database sessions (migrations, pg_cron
  -- functions run as owner) bypass RLS and never reach here.
  v_actor := public.gst_request_actor();
  IF v_actor IS NOT NULL AND public.client_approver_level(COALESCE(public.staff_level_of(v_actor), '')) THEN
    v_out := '{}'::uuid[];
  ELSE
    v_out := coalesce(ARRAY(
      SELECT c.id FROM public.clients c
       WHERE c.approval_status <> 'approved'
         AND (v_actor IS NULL OR c.approval_requested_by IS DISTINCT FROM v_actor)
    ), '{}'::uuid[]);
  END IF;
  -- Remembered only for a signed-in session (the actor came from it).
  IF v_actor IS NOT NULL AND public.gst_session_user_id() = v_actor THEN
    PERFORM set_config('gst.idc_hidden_k', v_key, true);
    PERFORM set_config('gst.idc_hidden_v', v_out::text, true);
  END IF;
  RETURN v_out;
END;
$function$;

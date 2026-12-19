-- The phone app, Phase 0: phone and desktop sessions side by side, and no
-- GST portal work from a phone (the firm, 19 Dec 2026).
--
-- Why. GST Keeper is becoming an installable phone app (PWA) as well as the
-- desktop app. The owner decided:
--   1. The phone and the desktop work at the same time for the same person:
--      one live PHONE session and one live DESKTOP session per person. A new
--      sign-in ends only the older session of the same kind of device. Until
--      now a new sign-in ended every other (20261206100000, one live session
--      per person, held by the unique index auth_sessions_one_live_uq).
--   2. Pulling from and pushing to the GST portal never starts from a phone,
--      not even queued: portal work needs the GST Keeper Helper on a desktop.
--   3. Signing in on a phone is a duty, "Use the phone app" (use_phone_app),
--      ticked for every level on day one; a role without it cannot sign in
--      on a phone (checked by the Edge Function auth-session 1.2.0 right after
--      the password, through auth_phone_allowed). Clients always may.
--   4. The ">3 IP addresses this financial year" alert counts desktop sign-ins
--      only: a phone changes IP address all day.
--
-- What.
--   1. auth_sessions.device_class ('desktop' / 'phone', every session so far
--      a desktop one); the one-live-session index becomes one per person AND
--      device class. auth_login_challenges carries the class from the password
--      step to the code step; auth_login_activity records it on each row.
--   2. gst_session_device_class(): 'phone' / 'desktop' for the caller's
--      x-gst-session, 'desktop' for a paired device (Helper, extension, office
--      agent: x-gst-device), NULL with no session and for internal calls.
--      Remembered for one statement and one set of headers like the identity
--      functions of 20261219150000.
--   3. gst_require_not_phone(): refuses a phone session with the plain
--      message below. It is put at the top of every database function that
--      queues, runs or records portal work (section 5, written into each
--      function's live definition, so nothing else in them changes), and a
--      BEFORE INSERT statement trigger holds the portal queue and run tables
--      whatever writes them (section 6).
--   4. The duty use_phone_app and auth_phone_allowed(kind, user) for
--      auth-session (service role only).
--   5. auth_ips_this_year(kind, user, extra_ip, device_class): the IPs of one
--      device class (old rows, before this file, are desktop); the 3-argument
--      form is unchanged.
--   6. Sign-in security: auth_security_overview shows one row a person (the
--      latest live session; was one row a live session, so two with a phone)
--      plus the class and how many sessions are live; auth_activity_list
--      returns device_class.
-- Ending sessions is unchanged and ends both kinds: staff_end_sessions
-- (profiles.sessions_ended_at, read by auth_session_of and gst_session),
-- auth_admin_end_session and auth_admin_reset_totp end every live session of
-- the person, whatever its class.
--
-- A later migration that re-creates one of the functions of section 5 from
-- its text must keep the line `PERFORM public.gst_require_not_phone();`, or
-- run section 5 of this file again afterwards (it skips a function already
-- holding it).
--
-- Tenant-neutral: no firm, address or row id. Idempotent: safe to run twice.

SET lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.auth_sessions') IS NULL OR to_regprocedure('public.gst_session()') IS NULL
     OR to_regprocedure('public.gst__identity_cache_key()') IS NULL THEN
    RAISE EXCEPTION 'Run 20261206100000_login_security.sql, 20261217100000_trusted_identity.sql and 20261219150000_session_identity_cache.sql first.';
  END IF;
  IF to_regclass('public.gst_duties') IS NULL OR to_regprocedure('public.gst_user_can(uuid, text, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Sessions by device class
-- ---------------------------------------------------------------------------
ALTER TABLE public.auth_sessions
  ADD COLUMN IF NOT EXISTS device_class text NOT NULL DEFAULT 'desktop'
    CONSTRAINT auth_sessions_device_class_chk CHECK (device_class IN ('desktop', 'phone'));
ALTER TABLE public.auth_login_challenges
  ADD COLUMN IF NOT EXISTS device_class text NOT NULL DEFAULT 'desktop'
    CONSTRAINT auth_login_challenges_device_class_chk CHECK (device_class IN ('desktop', 'phone'));
ALTER TABLE public.auth_login_activity
  ADD COLUMN IF NOT EXISTS device_class text NULL
    CONSTRAINT auth_login_activity_device_class_chk CHECK (device_class IS NULL OR device_class IN ('desktop', 'phone'));

-- One live sign-in per person and device class (was: per person).
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_one_live_per_class_uq
  ON public.auth_sessions (user_kind, user_id, device_class) WHERE ended_at IS NULL;
DROP INDEX IF EXISTS public.auth_sessions_one_live_uq;

-- ---------------------------------------------------------------------------
-- 2. The caller's device class
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_session_device_class()
RETURNS text
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_key text;
  v_hit text;
  v_sid uuid;
  v_cls text;
BEGIN
  IF public.gst_internal_call() THEN
    RETURN NULL;
  END IF;
  IF public.gst_session_token() IS NULL THEN
    -- A paired device (Helper, extension, office agent) runs on a desktop.
    IF public.gst_device_key() IS NOT NULL AND EXISTS (SELECT 1 FROM public.gst_session()) THEN
      RETURN 'desktop';
    END IF;
    RETURN NULL;
  END IF;
  v_key := public.gst__identity_cache_key();
  IF current_setting('gst.idc_class_k', true) = v_key THEN
    v_hit := NULLIF(current_setting('gst.idc_class_v', true), '');
    IF v_hit IS NOT NULL THEN
      RETURN v_hit;
    END IF;
  END IF;
  -- The live session gst_session() proves (ended, or ended by User Management: none).
  SELECT s.session_id INTO v_sid FROM public.gst_session() s LIMIT 1;
  IF v_sid IS NOT NULL THEN
    SELECT a.device_class INTO v_cls FROM public.auth_sessions a WHERE a.id = v_sid;
  END IF;
  -- Remembered only when found, like the identity functions (20261219150000).
  IF v_cls IS NOT NULL THEN
    PERFORM set_config('gst.idc_class_k', v_key, true);
    PERFORM set_config('gst.idc_class_v', v_cls, true);
  END IF;
  RETURN v_cls;
END;
$function$;

-- Refuses portal work from a phone session; lets everyone else through.
CREATE OR REPLACE FUNCTION public.gst_require_not_phone()
RETURNS void
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF public.gst_session_device_class() = 'phone' THEN
    RAISE EXCEPTION 'Pulling from and pushing to the GST portal works only on the desktop with the GST Keeper Helper.'
      USING ERRCODE = 'insufficient_privilege', HINT = 'phone_portal_refused';
  END IF;
END;
$function$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.gst_session_device_class()', 'public.gst_require_not_phone()'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. The duty "Use the phone app" (mirrors src/lib/duties/catalog.ts;
--    scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('use_phone_app', 'security', 'Use the phone app', 'routine', NULL, 'Sign in to GST Keeper on a phone; pulling from and pushing to the GST portal stays on the desktop', 975)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- Day-one holders: every level. Seeded once per duty (seeded_at): a re-run
-- never puts back a tick the firm took off.
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'use_phone_app'),
  ('gst_manager', 'use_phone_app'),
  ('employee', 'use_phone_app')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('use_phone_app');

-- May this person sign in on a phone? Asked by auth-session after the password
-- (no session exists yet, so by the person's id). Clients always; staff by
-- the duty (level, role, extras, grants: gst_user_can).
CREATE OR REPLACE FUNCTION public.auth_phone_allowed(p_user_kind text, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
           WHEN p_user_id IS NULL THEN false
           WHEN p_user_kind = 'client' THEN true
           WHEN p_user_kind = 'staff' THEN COALESCE(public.gst_user_can(p_user_id, 'use_phone_app', NULL), false)
           ELSE false
         END;
$function$;
REVOKE EXECUTE ON FUNCTION public.auth_phone_allowed(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_phone_allowed(text, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The IP alert counts one device class (auth-session asks 'desktop').
--    Rows logged before this file have no class: they were desktop sign-ins.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auth_ips_this_year(p_user_kind text, p_user_id uuid, p_extra_ip text, p_device_class text)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(ip ORDER BY ip), '{}') FROM (
    SELECT DISTINCT ip FROM public.auth_login_activity
     WHERE user_kind = p_user_kind AND user_id = p_user_id AND event = 'login'
       AND ip IS NOT NULL AND at >= public.auth_fy_start()
       AND COALESCE(device_class, 'desktop') = COALESCE(p_device_class, 'desktop')
    UNION
    SELECT p_extra_ip WHERE p_extra_ip IS NOT NULL
  ) x
$$;
REVOKE EXECUTE ON FUNCTION public.auth_ips_this_year(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_ips_this_year(text, uuid, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. No portal work from a phone: the guard at the top of each function that
--    queues, runs or records it. Written into the live definition (as
--    20261217100000 section 2 does), so nothing else changes. The app's calls:
--    autopilot_enqueue, portal_job_retry, portal_job_answer (a CAPTCHA typed on
--    the wall drives a portal login), autopilot_wall_ping (a present person
--    lets the runner open logins), mark_filing_pushed. The Helper's and the
--    agent's (always desktop, kept for a phone session that calls them
--    directly): filing_record_pull, filing_pull_report, reco_record_pull,
--    reco_pull_failed, sync_ingest, sync_ingest_applications,
--    sync_notice_details, portal_email_ingest, portal_job_claim,
--    portal_job_finish, portal_jobs_release, autopilot_heartbeat.
--    A function in SQL (not plpgsql) is left to the table triggers of
--    section 6 and named in a notice.
--    Safe to run again: a function already holding the line is skipped.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_def text;
  v_pos int;
  v_head text;
  v_body text;
  v_new text;
  v_n int := 0;
  v_names text[] := ARRAY[
    'autopilot_enqueue', 'portal_job_retry', 'portal_job_answer', 'autopilot_wall_ping', 'mark_filing_pushed',
    'filing_record_pull', 'filing_pull_report', 'reco_record_pull', 'reco_pull_failed',
    'sync_ingest', 'sync_ingest_applications', 'sync_notice_details', 'portal_email_ingest',
    'portal_job_claim', 'portal_job_finish', 'portal_jobs_release', 'autopilot_heartbeat'];
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, l.lanname, p.prosrc
      FROM pg_proc p
      JOIN pg_language l ON l.oid = p.prolang
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.prokind = 'f'
       AND p.proname = ANY (v_names)
  LOOP
    IF r.prosrc ~ 'gst_require_not_phone' THEN
      CONTINUE;
    END IF;
    IF r.lanname <> 'plpgsql' THEN
      RAISE NOTICE 'phone guard: % is %, held by the table triggers only', r.sig, r.lanname;
      CONTINUE;
    END IF;
    v_def := pg_get_functiondef(r.oid);
    v_pos := position('AS $function$' IN v_def);
    IF v_pos = 0 THEN
      RAISE EXCEPTION 'phone guard: unexpected definition layout for %', r.sig;
    END IF;
    v_head := left(v_def, v_pos + 12);
    v_body := substr(v_def, v_pos + 13);
    -- The first BEGIN that starts a line opens the body (DECLARE comes before it).
    v_new := regexp_replace(v_body, '(^|\n)([ \t]*)BEGIN\M', '\1\2BEGIN PERFORM public.gst_require_not_phone();');
    IF v_new = v_body THEN
      RAISE EXCEPTION 'phone guard: no BEGIN found in %', r.sig;
    END IF;
    EXECUTE v_head || v_new;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'phone guard: % functions now refuse a phone session', v_n;
END $$;

-- ---------------------------------------------------------------------------
-- 6. The portal queue and run tables refuse a phone session whatever writes
--    them (the app's own table writes too: a Vendor risk Pull's run, a
--    GSTR-3B push recorded on Push History).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_phone_portal_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.gst_require_not_phone();
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.gst_phone_portal_guard() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['portal_jobs', 'sync_runs', 'sync_run_items', 'vendor_lookup_runs',
                           'gstr3b_push_versions', 'einvoice_pulls'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS a0_phone_portal_guard ON public.%I', t);
    EXECUTE format('CREATE TRIGGER a0_phone_portal_guard BEFORE INSERT ON public.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION public.gst_phone_portal_guard()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Sign-in security: one row a person whatever is live, and the class.
--    (The level list is the live one, as 20261206110100 rewrote it.)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.auth_security_overview(text);
CREATE FUNCTION public.auth_security_overview(p_token text)
RETURNS TABLE (
  user_id uuid, first_name text, email text, role text,
  totp_enabled_at timestamptz, totp_pending boolean,
  session_started_at timestamptz, session_last_seen_at timestamptz, session_ip text, session_user_agent text,
  last_login_at timestamptz, last_login_ip text, failed_24h bigint,
  session_device_class text, live_sessions integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.auth_require_manager(p_token);
  RETURN QUERY
  SELECT p.user_id, p.first_name, COALESCE(p.email, ''), r.role::text,
         t.enabled_at, (t.pending_secret IS NOT NULL AND t.enabled_at IS NULL),
         s.created_at, s.last_seen_at, s.ip, s.user_agent,
         ll.at, ll.ip,
         (SELECT count(*) FROM public.auth_login_activity f
           WHERE f.user_id = p.user_id AND f.event IN ('login_failed', 'totp_failed', 'unlock_failed')
             AND f.at > now() - interval '24 hours'),
         s.device_class,
         (SELECT count(*)::int FROM public.auth_sessions n
           WHERE n.user_kind = 'staff' AND n.user_id = p.user_id AND n.ended_at IS NULL)
    FROM public.profiles p
    JOIN public.user_roles r ON r.user_id = p.user_id AND r.role::text IN ('firm_admin', 'gst_manager', 'employee')
    LEFT JOIN public.auth_totp t ON t.user_kind = 'staff' AND t.user_id = p.user_id
    -- The latest live session (a desktop and a phone may both be live).
    LEFT JOIN LATERAL (
      SELECT x.created_at, x.last_seen_at, x.ip, x.user_agent, x.device_class
        FROM public.auth_sessions x
       WHERE x.user_kind = 'staff' AND x.user_id = p.user_id AND x.ended_at IS NULL
       ORDER BY x.last_seen_at DESC, x.created_at DESC
       LIMIT 1
    ) s ON true
    LEFT JOIN LATERAL (
      SELECT a.at, a.ip FROM public.auth_login_activity a
       WHERE a.user_id = p.user_id AND a.event = 'login'
       ORDER BY a.at DESC LIMIT 1
    ) ll ON true
   ORDER BY lower(p.first_name);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_security_overview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_security_overview(text) TO anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.auth_activity_list(text, uuid, text, text, timestamptz, timestamptz, timestamptz, bigint, int);
CREATE FUNCTION public.auth_activity_list(
  p_token text,
  p_user_id uuid DEFAULT NULL,
  p_event text DEFAULT NULL,
  p_ip text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_at timestamptz DEFAULT NULL,
  p_before_id bigint DEFAULT NULL,
  p_limit int DEFAULT 200
)
RETURNS TABLE (
  id bigint, at timestamptz, user_kind text, user_id uuid, identifier text, display_name text,
  event text, ip text, user_agent text, session_id uuid, detail text, device_class text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.auth_require_manager(p_token);
  RETURN QUERY
  SELECT a.id, a.at, a.user_kind, a.user_id, a.identifier, a.display_name, a.event, a.ip, a.user_agent, a.session_id, a.detail,
         a.device_class
    FROM public.auth_login_activity a
   WHERE (p_user_id IS NULL OR a.user_id = p_user_id)
     AND (p_event IS NULL OR a.event = p_event)
     AND (p_ip IS NULL OR a.ip = p_ip)
     AND (p_from IS NULL OR a.at >= p_from)
     AND (p_to IS NULL OR a.at < p_to)
     AND (p_before_at IS NULL OR (a.at, a.id) < (p_before_at, COALESCE(p_before_id, 9223372036854775807)))
   ORDER BY a.at DESC, a.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 5000);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_activity_list(text, uuid, text, text, timestamptz, timestamptz, timestamptz, bigint, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_activity_list(text, uuid, text, text, timestamptz, timestamptz, timestamptz, bigint, int) TO anon, authenticated, service_role;

-- The Edge Function auth-session holds the service role (columns above are on tables it already reaches).
GRANT ALL ON public.auth_sessions, public.auth_login_challenges, public.auth_login_activity TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- the new index, not the old one (1 row: auth_sessions_one_live_per_class_uq):
--   SELECT indexname FROM pg_indexes WHERE tablename = 'auth_sessions' AND indexname LIKE 'auth_sessions_one_live%';
-- every guarded function holds the line (17 at most; SQL-language ones are not listed):
--   SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%gst_require_not_phone%' ORDER BY 1;
-- the triggers (6 rows on a full database):
--   SELECT event_object_table FROM information_schema.triggers WHERE trigger_name = 'a0_phone_portal_guard';
-- every level holds the duty (3 rows):
--   SELECT level FROM public.gst_level_duties WHERE duty = 'use_phone_app';

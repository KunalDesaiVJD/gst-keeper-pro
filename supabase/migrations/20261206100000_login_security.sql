-- Login security (6 Dec 2026): authenticator (TOTP) at sign-in, one sign-in
-- per person at a time, the 15-minute idle lock's password re-entry, and a
-- per-person log of sign-ins with the IP address and browser they came from.
--
-- How it fits the app's custom sign-in (CLAUDE.md: no Supabase Auth session,
-- auth.uid() is always NULL): every sign-in now goes through the Edge Function
-- `auth-session`, which reads the caller's IP address from the request,
-- checks the password with authenticate_staff / authenticate_client, checks
-- the authenticator code itself and, only then, opens a row here and hands
-- the browser a random session token (only its SHA-256 is stored). The app
-- asks auth_session_status(token) every minute and on focus: a session ended
-- by a newer sign-in, by an administrator (staff_end_sessions /
-- auth_admin_end_session) or by sign-out is over in that browser.
--
-- Private tables (RLS on, no policies, like portal_sessions): the
-- authenticator secrets, the session hashes, the login challenges and the
-- activity log. They are reached only by the service role (the Edge Function)
-- and by the SECURITY DEFINER functions below, which check the caller's own
-- session token: the activity view is for a GST Manager or the superadmin.
--
-- Tenant-neutral: nothing here names the firm; settings are one row.
-- Idempotent: safe to run again in the SQL editor. The one-time "everyone
-- signs in again" step runs only once (marked in auth_login_activity).

-- ── Tables ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.auth_security_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- Clients (the read-only portal) sign in without an authenticator unless this is on.
  client_totp_required boolean NOT NULL DEFAULT false,
  idle_lock_minutes int NOT NULL DEFAULT 15 CHECK (idle_lock_minutes BETWEEN 1 AND 240),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.auth_security_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.auth_totp (
  user_kind text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id uuid NOT NULL,
  secret text,                 -- base32, set once the first code is checked
  enabled_at timestamptz,
  pending_secret text,         -- shown at enrolment until the first code is checked
  pending_at timestamptz,
  last_step bigint,            -- the 30-second step last accepted: a code is never accepted twice
  reset_at timestamptz,
  reset_by uuid,
  PRIMARY KEY (user_kind, user_id)
);

CREATE TABLE IF NOT EXISTS public.auth_login_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_kind text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id uuid NOT NULL,
  enrol boolean NOT NULL DEFAULT false,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  ip text,
  user_agent text
);
CREATE INDEX IF NOT EXISTS auth_login_challenges_user_idx ON public.auth_login_challenges (user_kind, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_kind text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id uuid NOT NULL,
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IN ('logout', 'replaced', 'ended_by_admin', 'unlock_failed', 'authenticator_reset')),
  unlock_failures int NOT NULL DEFAULT 0,
  ip text,
  user_agent text
);
-- One live sign-in per person, held by the database itself.
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_one_live_uq ON public.auth_sessions (user_kind, user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON public.auth_sessions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.auth_login_activity (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_kind text CHECK (user_kind IN ('staff', 'client')),
  user_id uuid,                -- NULL for a failed sign-in that named no one
  identifier text,             -- what was typed as User ID (never a password)
  display_name text,
  event text NOT NULL,
  ip text,
  user_agent text,
  session_id uuid,
  detail text
);
CREATE INDEX IF NOT EXISTS auth_login_activity_at_idx ON public.auth_login_activity (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS auth_login_activity_user_idx ON public.auth_login_activity (user_id, at DESC);
CREATE INDEX IF NOT EXISTS auth_login_activity_ip_idx ON public.auth_login_activity (ip, at DESC);

ALTER TABLE public.auth_security_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_totp ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_login_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_login_activity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_totp, public.auth_login_challenges, public.auth_sessions, public.auth_login_activity
  FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.auth_security_settings FROM anon, authenticated;
-- The settings carry nothing secret: the app reads them (idle minutes) before sign-in.
DROP POLICY IF EXISTS auth_security_settings_read ON public.auth_security_settings;
CREATE POLICY auth_security_settings_read ON public.auth_security_settings FOR SELECT TO public USING (true);
GRANT SELECT ON public.auth_security_settings TO anon, authenticated;

-- ── Who a session token belongs to ─────────────────────────────────────────
-- The live session of a token, or nothing. Ends it first when the person's
-- sessions were ended (profiles.sessions_ended_at) after it began.
CREATE OR REPLACE FUNCTION public.auth_session_of(p_token text)
RETURNS public.auth_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions;
  v_ended timestamptz;
BEGIN
  IF p_token IS NULL OR length(p_token) < 32 THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.auth_sessions
   WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex');
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN RETURN s; END IF;
  IF s.user_kind = 'staff' THEN
    SELECT sessions_ended_at INTO v_ended FROM public.profiles WHERE user_id = s.user_id;
    IF v_ended IS NOT NULL AND v_ended > s.created_at THEN
      UPDATE public.auth_sessions SET ended_at = now(), ended_reason = 'ended_by_admin'
       WHERE id = s.id RETURNING * INTO s;
      INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, session_id, detail)
      VALUES ('staff', s.user_id, s.display_name, 'session_ended_by_admin', s.id, 'Logged out from User Management');
    END IF;
  END IF;
  RETURN s;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_session_of(text) FROM PUBLIC, anon, authenticated;

-- What the app asks every minute: active, or ended and why. Keeps last seen.
CREATE OR REPLACE FUNCTION public.auth_session_status(p_token text)
RETURNS TABLE (status text, reason text, user_id uuid, user_kind text, ended_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions;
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
  RETURN QUERY SELECT 'active'::text, NULL::text, s.user_id, s.user_kind, NULL::timestamptz;
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_session_status(text) TO anon, authenticated;

-- The acting manager of a token: a live staff session of a GST Manager or the superadmin.
CREATE OR REPLACE FUNCTION public.auth_require_manager(p_token text)
RETURNS public.auth_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions;
BEGIN
  s := public.auth_session_of(p_token);
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.user_kind <> 'staff' OR COALESCE(public.staff_level_of(s.user_id), '') NOT IN ('superadmin', 'firm_admin', 'gst_manager') THEN
    RAISE EXCEPTION 'Only a GST Manager or the superadmin can see sign-in security.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN s;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_require_manager(text) FROM PUBLIC, anon, authenticated;

-- ── The managers' view ─────────────────────────────────────────────────────
-- Every staff member: authenticator, live sign-in, last sign-in.
CREATE OR REPLACE FUNCTION public.auth_security_overview(p_token text)
RETURNS TABLE (
  user_id uuid, first_name text, email text, role text,
  totp_enabled_at timestamptz, totp_pending boolean,
  session_started_at timestamptz, session_last_seen_at timestamptz, session_ip text, session_user_agent text,
  last_login_at timestamptz, last_login_ip text, failed_24h bigint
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
             AND f.at > now() - interval '24 hours')
    FROM public.profiles p
    JOIN public.user_roles r ON r.user_id = p.user_id AND r.role::text IN ('superadmin', 'firm_admin', 'gst_manager', 'employee')
    LEFT JOIN public.auth_totp t ON t.user_kind = 'staff' AND t.user_id = p.user_id
    LEFT JOIN public.auth_sessions s ON s.user_kind = 'staff' AND s.user_id = p.user_id AND s.ended_at IS NULL
    LEFT JOIN LATERAL (
      SELECT a.at, a.ip FROM public.auth_login_activity a
       WHERE a.user_id = p.user_id AND a.event = 'login'
       ORDER BY a.at DESC LIMIT 1
    ) ll ON true
   ORDER BY lower(p.first_name);
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_security_overview(text) TO anon, authenticated;

-- The activity log, newest first, filtered; keyset pages by (at, id).
CREATE OR REPLACE FUNCTION public.auth_activity_list(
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
  event text, ip text, user_agent text, session_id uuid, detail text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.auth_require_manager(p_token);
  RETURN QUERY
  SELECT a.id, a.at, a.user_kind, a.user_id, a.identifier, a.display_name, a.event, a.ip, a.user_agent, a.session_id, a.detail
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
GRANT EXECUTE ON FUNCTION public.auth_activity_list(text, uuid, text, text, timestamptz, timestamptz, timestamptz, bigint, int) TO anon, authenticated;

-- A GST Manager or the superadmin: a GST Manager's or the superadmin's only by the superadmin.
CREATE OR REPLACE FUNCTION public.auth_admin_check_target(p_actor public.auth_sessions, p_target uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_level text := public.staff_level_of(p_target);
BEGIN
  IF v_level IS NULL THEN RAISE EXCEPTION 'That staff member was not found.'; END IF;
  IF v_level IN ('superadmin', 'firm_admin', 'gst_manager') AND p_target <> p_actor.user_id
     AND COALESCE(public.staff_level_of(p_actor.user_id), '') NOT IN ('superadmin', 'firm_admin') THEN
    RAISE EXCEPTION 'Only the superadmin can do this for a GST Manager.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (SELECT first_name FROM public.profiles WHERE user_id = p_target);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_admin_check_target(public.auth_sessions, uuid) FROM PUBLIC, anon, authenticated;

-- Lost phone: the authenticator is cleared; the person sets it up again at their next sign-in.
CREATE OR REPLACE FUNCTION public.auth_admin_reset_totp(p_token text, p_target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
  v_name text := public.auth_admin_check_target(a, p_target_user_id);
BEGIN
  UPDATE public.auth_totp
     SET secret = NULL, enabled_at = NULL, pending_secret = NULL, pending_at = NULL, last_step = NULL,
         reset_at = now(), reset_by = a.user_id
   WHERE user_kind = 'staff' AND user_id = p_target_user_id;
  UPDATE public.auth_sessions SET ended_at = now(), ended_reason = 'authenticator_reset'
   WHERE user_kind = 'staff' AND user_id = p_target_user_id AND ended_at IS NULL
     AND id <> a.id;
  INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, detail)
  VALUES ('staff', p_target_user_id, v_name, 'authenticator_reset', 'Reset by ' || COALESCE(a.display_name, 'a manager'));
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_admin_reset_totp(text, uuid) TO anon, authenticated;

-- Ends the person's live sign-in now.
CREATE OR REPLACE FUNCTION public.auth_admin_end_session(p_token text, p_target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
  v_name text := public.auth_admin_check_target(a, p_target_user_id);
BEGIN
  IF p_target_user_id = a.user_id THEN RAISE EXCEPTION 'Use Sign out to end your own sign-in.'; END IF;
  UPDATE public.auth_sessions SET ended_at = now(), ended_reason = 'ended_by_admin'
   WHERE user_kind = 'staff' AND user_id = p_target_user_id AND ended_at IS NULL;
  INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, detail)
  VALUES ('staff', p_target_user_id, v_name, 'session_ended_by_admin', 'Ended by ' || COALESCE(a.display_name, 'a manager'));
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_admin_end_session(text, uuid) TO anon, authenticated;

-- Clients' authenticator on or off: the superadmin only.
CREATE OR REPLACE FUNCTION public.auth_set_client_totp_required(p_token text, p_required boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
BEGIN
  IF COALESCE(public.staff_level_of(a.user_id), '') NOT IN ('superadmin', 'firm_admin') THEN
    RAISE EXCEPTION 'Only the superadmin can change this.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.auth_security_settings SET client_totp_required = COALESCE(p_required, false),
         updated_at = now(), updated_by = a.user_id WHERE id = 1;
  INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, detail)
  VALUES ('staff', a.user_id, a.display_name, 'setting_changed',
          'Authenticator for clients ' || CASE WHEN p_required THEN 'required' ELSE 'not required' END);
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_set_client_totp_required(text, boolean) TO anon, authenticated;

-- ── Once: everyone signs in again ──────────────────────────────────────────
-- The new app drops any sign-in saved without a session token; this also
-- ends staff sign-ins held open by a tab still running the old app (its
-- every-minute check reads profiles.sessions_ended_at). Runs once only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.auth_login_activity WHERE event = 'rollout_logout') THEN
    UPDATE public.profiles p SET sessions_ended_at = now()
     WHERE EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p.user_id
                    AND r.role::text IN ('superadmin', 'firm_admin', 'gst_manager', 'employee'));
    INSERT INTO public.auth_login_activity (event, detail)
    VALUES ('rollout_logout', 'Login security switched on: every user signs in again with the authenticator.');
  END IF;
END $$;

-- ── Alerts for the firm's administrator (Dashboard) ────────────────────────
-- Two kinds today: a user adding a new client, and a user whose sign-ins this
-- financial year (April to March, IST) have come from more than 3 IP
-- addresses. Who sees them is one function, admin_alert_viewer(level), so a
-- future "firm admin" level (multi-firm licensing) is one line.
CREATE TABLE IF NOT EXISTS public.admin_alerts (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('new_client', 'many_ips')),
  user_id uuid,                -- who did it (the user who added the client / signed in)
  user_name text,
  client_id uuid,
  title text NOT NULL,
  detail text,
  acknowledged_at timestamptz,
  acknowledged_by uuid
);
CREATE INDEX IF NOT EXISTS admin_alerts_open_idx ON public.admin_alerts (at DESC) WHERE acknowledged_at IS NULL;
ALTER TABLE public.admin_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_alerts FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_alert_viewer(p_level text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT p_level IN ('superadmin', 'firm_admin') $$;

-- A new client: who added it comes from the x-gst-actor header the app sends.
CREATE OR REPLACE FUNCTION public.admin_alert_new_client()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid;
  v_name text;
BEGIN
  BEGIN
    v_actor := nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-gst-actor', '')::uuid;
  EXCEPTION WHEN others THEN v_actor := NULL;
  END;
  IF v_actor IS NOT NULL THEN
    SELECT first_name INTO v_name FROM public.profiles WHERE user_id = v_actor;
  END IF;
  INSERT INTO public.admin_alerts (kind, user_id, user_name, client_id, title, detail)
  VALUES ('new_client', v_actor, v_name, NEW.id,
          'New client added: ' || COALESCE(NEW.name, '(no name)'),
          'GSTIN ' || COALESCE(NEW.gstin, '-') || ', added by ' || COALESCE(v_name, 'an unknown user'));
  RETURN NEW;
EXCEPTION WHEN others THEN
  RETURN NEW;  -- an alert never stops a client from being added
END;
$$;
DROP TRIGGER IF EXISTS admin_alert_new_client ON public.clients;
CREATE TRIGGER admin_alert_new_client AFTER INSERT ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.admin_alert_new_client();

-- The start of the financial year (1 April, IST) a time falls in.
CREATE OR REPLACE FUNCTION public.auth_fy_start(p_at timestamptz DEFAULT now())
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT (make_date(
            CASE WHEN extract(month FROM (p_at AT TIME ZONE 'Asia/Kolkata')) >= 4
                 THEN extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int
                 ELSE extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int - 1 END, 4, 1)::timestamp
          AT TIME ZONE 'Asia/Kolkata')
$$;

-- The distinct IP addresses a person signed in from this financial year
-- (counting the one given, before its sign-in is recorded).
CREATE OR REPLACE FUNCTION public.auth_ips_this_year(p_user_kind text, p_user_id uuid, p_extra_ip text DEFAULT NULL)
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
    UNION
    SELECT p_extra_ip WHERE p_extra_ip IS NOT NULL
  ) x
$$;
REVOKE EXECUTE ON FUNCTION public.auth_ips_this_year(text, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_alerts_list(p_token text, p_include_done boolean DEFAULT false, p_limit int DEFAULT 50)
RETURNS TABLE (id bigint, at timestamptz, kind text, user_id uuid, user_name text, client_id uuid,
               title text, detail text, acknowledged_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
BEGIN
  IF NOT public.admin_alert_viewer(COALESCE(public.staff_level_of(a.user_id), '')) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT x.id, x.at, x.kind, x.user_id, x.user_name, x.client_id, x.title, x.detail, x.acknowledged_at
    FROM public.admin_alerts x
   WHERE p_include_done OR x.acknowledged_at IS NULL
   ORDER BY x.at DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_alerts_list(text, boolean, int) TO anon, authenticated;

-- Marks alerts seen (NULL = all open ones).
CREATE OR REPLACE FUNCTION public.admin_alerts_ack(p_token text, p_ids bigint[] DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
  n int;
BEGIN
  IF NOT public.admin_alert_viewer(COALESCE(public.staff_level_of(a.user_id), '')) THEN
    RAISE EXCEPTION 'Only the administrator can clear these alerts.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.admin_alerts SET acknowledged_at = now(), acknowledged_by = a.user_id
   WHERE acknowledged_at IS NULL AND (p_ids IS NULL OR id = ANY (p_ids));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_alerts_ack(text, bigint[]) TO anon, authenticated;

-- The Edge Function auth-session holds the service role.
GRANT ALL ON public.auth_totp, public.auth_login_challenges, public.auth_sessions, public.auth_login_activity,
  public.auth_security_settings, public.admin_alerts TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.auth_login_activity_id_seq, public.admin_alerts_id_seq TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_session_of(text), public.auth_ips_this_year(text, uuid, text) TO service_role;

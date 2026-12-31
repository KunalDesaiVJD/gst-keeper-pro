-- How many computers one person may be signed in on at a time (31 Dec 2026).
--
-- The firm asked that one login stay signed in at three places at once. Until
-- now every person had one live desktop session (and one phone session): a
-- sign-in in a second browser ended the first. Everyone keeps that rule; a
-- person may be given more computers (1 to 5) in Settings, User Control,
-- Sign-in security, by someone holding the duty "Set how many computers a
-- person may use" (set_signin_places). The phone keeps its own single place.
--
--   1. auth_sessions.slot: the place a live session holds. The unique index
--      now holds one live session per person, device class and slot. A writer
--      that names no slot gets 1, so auth-session 1.3.0 works as before.
--   2. auth_session_places: the exceptions (no row = one computer).
--   3. auth_session_open: opens a session in one step under a lock per person;
--      when every place is taken it ends the one seen longest ago.
--   4. auth_set_signin_places: sets the limit, by the duty; logged.
--   5. auth_security_overview also gives live_computers and max_computers.
--
-- Ends nobody's sign-in. Safe to run twice. Read docs/LOGIN_SECURITY.md, section 12.

DO $$
BEGIN
  IF to_regprocedure('public.gst_session_device_class()') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql and 20261219230500_phone_app_foundations.sql first.';
  END IF;
END $$;

-- 1. The place a session holds
ALTER TABLE public.auth_sessions
  ADD COLUMN IF NOT EXISTS slot smallint NOT NULL DEFAULT 1
    CONSTRAINT auth_sessions_slot_chk CHECK (slot BETWEEN 1 AND 5);
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_one_live_per_slot_uq
  ON public.auth_sessions (user_kind, user_id, device_class, slot) WHERE ended_at IS NULL;
DROP INDEX IF EXISTS public.auth_sessions_one_live_per_class_uq;

-- 2. The exceptions: private, reached only through the functions below
CREATE TABLE IF NOT EXISTS public.auth_session_places (
  user_id uuid PRIMARY KEY,
  max_computers smallint NOT NULL CHECK (max_computers BETWEEN 1 AND 5),
  set_by uuid,
  set_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.auth_session_places ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_session_places FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.auth_session_places TO service_role;
SELECT public.live_attach('auth_session_places', 'people');

-- The duty, ticked once for the Firm Admin (a re-run never puts back a tick the firm took off).
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('set_signin_places', 'security', 'Set how many computers a person may use', 'critical', NULL, 'Let a person stay signed in on more than one computer at a time (User Control → Sign-in security)', 976)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
WITH seed(level, duty) AS (VALUES ('firm_admin', 'set_signin_places'))
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now() WHERE seeded_at IS NULL AND key = 'set_signin_places';

-- 3. Open a session (the Edge Function auth-session only)
CREATE OR REPLACE FUNCTION public.auth_session_open(
  p_user_kind text, p_user_id uuid, p_name text, p_device_class text, p_token_hash text, p_ip text, p_user_agent text
)
RETURNS TABLE (session_id uuid, ended jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max int := 1;
  v_cut timestamptz;
  v_slot smallint;
  v_id uuid;
  v_ended jsonb;
BEGIN
  -- One sign-in of a person at a time: two at the same moment queue here.
  PERFORM pg_advisory_xact_lock(hashtextextended('auth_session:' || p_user_kind || ':' || p_user_id::text, 0));
  IF p_user_kind = 'staff' THEN
    SELECT p.sessions_ended_at INTO v_cut FROM public.profiles p WHERE p.user_id = p_user_id;
    IF p_device_class = 'desktop' THEN
      SELECT l.max_computers INTO v_max FROM public.auth_session_places l WHERE l.user_id = p_user_id;
      v_max := COALESCE(v_max, 1);
    END IF;
  END IF;
  -- Keep the v_max - 1 seen last; one already logged out everywhere goes first.
  WITH ranked AS (
    SELECT s.id, row_number() OVER (
             ORDER BY (v_cut IS NULL OR s.created_at >= v_cut) DESC, s.last_seen_at DESC, s.created_at DESC, s.id) AS n
      FROM public.auth_sessions s
     WHERE s.user_kind = p_user_kind AND s.user_id = p_user_id AND s.device_class = p_device_class AND s.ended_at IS NULL
  ), gone AS (
    UPDATE public.auth_sessions s SET ended_at = now(), ended_reason = 'replaced'
      FROM ranked r WHERE r.id = s.id AND r.n >= v_max
    RETURNING s.id, s.ip
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'ip', g.ip)), '[]'::jsonb) INTO v_ended FROM gone g;
  SELECT min(n) INTO v_slot FROM generate_series(1, 5) n
   WHERE NOT EXISTS (SELECT 1 FROM public.auth_sessions s
                      WHERE s.user_kind = p_user_kind AND s.user_id = p_user_id AND s.device_class = p_device_class
                        AND s.ended_at IS NULL AND s.slot = n);
  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name, ip, user_agent, device_class, slot)
  VALUES (p_token_hash, p_user_kind, p_user_id, p_name, p_ip, p_user_agent, p_device_class, v_slot)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_ended;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_session_open(text, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_session_open(text, uuid, text, text, text, text, text) TO service_role;

-- 4. Set a person's limit. Returns how many sign-ins a lower limit ended.
CREATE OR REPLACE FUNCTION public.auth_set_signin_places(p_token text, p_target_user_id uuid, p_max integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
  v_name text;
  v_old int;
  v_ended int;
BEGIN
  IF NOT public.gst_user_can(a.user_id, 'set_signin_places', NULL) THEN
    RAISE EXCEPTION 'You do not have the duty: %',
      COALESCE((SELECT label FROM public.gst_duties WHERE key = 'set_signin_places'), 'set_signin_places')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_name := public.auth_admin_check_target(a, p_target_user_id);
  IF p_max IS NULL OR p_max NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Choose 1 to 5 computers.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('auth_session:staff:' || p_target_user_id::text, 0));
  SELECT l.max_computers INTO v_old FROM public.auth_session_places l WHERE l.user_id = p_target_user_id;
  v_old := COALESCE(v_old, 1);
  IF v_old = p_max THEN RETURN 0; END IF;
  IF p_max = 1 THEN
    DELETE FROM public.auth_session_places WHERE user_id = p_target_user_id;
  ELSE
    INSERT INTO public.auth_session_places (user_id, max_computers, set_by, set_at)
    VALUES (p_target_user_id, p_max, a.user_id, now())
    ON CONFLICT (user_id) DO UPDATE SET max_computers = excluded.max_computers, set_by = excluded.set_by, set_at = excluded.set_at;
  END IF;
  -- A lower limit holds at once; the sign-in doing this is kept.
  WITH ranked AS (
    SELECT s.id, row_number() OVER (ORDER BY (s.id = a.id) DESC, s.last_seen_at DESC, s.created_at DESC, s.id) AS n
      FROM public.auth_sessions s
     WHERE s.user_kind = 'staff' AND s.user_id = p_target_user_id AND s.device_class = 'desktop' AND s.ended_at IS NULL
  )
  UPDATE public.auth_sessions s SET ended_at = now(), ended_reason = 'ended_by_admin'
    FROM ranked r WHERE r.id = s.id AND r.n > p_max;
  GET DIAGNOSTICS v_ended = ROW_COUNT;
  INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, detail)
  VALUES ('staff', p_target_user_id, v_name, 'setting_changed',
          format('Computers at a time: %s to %s, by %s', v_old, p_max, COALESCE(a.display_name, 'a manager')));
  RETURN v_ended;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_set_signin_places(text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_set_signin_places(text, uuid, integer) TO anon, authenticated, service_role;

-- 5. Sign-in security: how many computers are live, and how many are allowed
DROP FUNCTION IF EXISTS public.auth_security_overview(text);
CREATE FUNCTION public.auth_security_overview(p_token text)
RETURNS TABLE (
  user_id uuid, first_name text, email text, role text,
  totp_enabled_at timestamptz, totp_pending boolean,
  session_started_at timestamptz, session_last_seen_at timestamptz, session_ip text, session_user_agent text,
  last_login_at timestamptz, last_login_ip text, failed_24h bigint,
  session_device_class text, live_sessions integer, live_computers integer, max_computers integer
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
         s.device_class, c.n, c.pc,
         COALESCE((SELECT l.max_computers::int FROM public.auth_session_places l WHERE l.user_id = p.user_id), 1)
    FROM public.profiles p
    JOIN public.user_roles r ON r.user_id = p.user_id AND r.role::text IN ('firm_admin', 'gst_manager', 'employee')
    LEFT JOIN public.auth_totp t ON t.user_kind = 'staff' AND t.user_id = p.user_id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS n, (count(*) FILTER (WHERE x.device_class = 'desktop'))::int AS pc
        FROM public.auth_sessions x
       WHERE x.user_kind = 'staff' AND x.user_id = p.user_id AND x.ended_at IS NULL
    ) c
    -- The latest live session (several may be live).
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

NOTIFY pgrst, 'reload schema';

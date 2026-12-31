-- A browser that signs in again replaces only its own sign-in (31 Dec 2026).
--
-- With more than one computer allowed (20261231170000), a browser signing in
-- twice took two places and could push out another browser in use. The session
-- now keeps the browser's device id (SHA-256, the one of trusted devices), and
-- auth_session_open ends that browser's earlier sign-in first. Sessions from
-- before this carry no id and are treated as before. The new argument has a
-- default, so auth-session 1.4.0 goes on working until 1.4.1 is deployed.
-- Ends nobody's sign-in. Safe to run twice.

ALTER TABLE public.auth_sessions ADD COLUMN IF NOT EXISTS device_hash text;
DROP FUNCTION IF EXISTS public.auth_session_open(text, uuid, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.auth_session_open(
  p_user_kind text, p_user_id uuid, p_name text, p_device_class text, p_token_hash text, p_ip text, p_user_agent text,
  p_device_hash text DEFAULT NULL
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
  -- This browser's own earlier sign-in always ends; of the others keep the
  -- v_max - 1 seen last (one already logged out everywhere goes first).
  WITH ranked AS (
    SELECT s.id, COALESCE(s.device_hash = p_device_hash, false) AS own, row_number() OVER (
             ORDER BY COALESCE(s.device_hash = p_device_hash, false), (v_cut IS NULL OR s.created_at >= v_cut) DESC, s.last_seen_at DESC, s.created_at DESC, s.id) AS n
      FROM public.auth_sessions s
     WHERE s.user_kind = p_user_kind AND s.user_id = p_user_id AND s.device_class = p_device_class AND s.ended_at IS NULL
  ), gone AS (
    UPDATE public.auth_sessions s SET ended_at = now(), ended_reason = 'replaced'
      FROM ranked r WHERE r.id = s.id AND (r.own OR r.n >= v_max)
    RETURNING s.id, s.ip
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'ip', g.ip)), '[]'::jsonb) INTO v_ended FROM gone g;
  SELECT min(n) INTO v_slot FROM generate_series(1, 5) n
   WHERE NOT EXISTS (SELECT 1 FROM public.auth_sessions s
                      WHERE s.user_kind = p_user_kind AND s.user_id = p_user_id AND s.device_class = p_device_class
                        AND s.ended_at IS NULL AND s.slot = n);
  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name, ip, user_agent, device_class, slot, device_hash)
  VALUES (p_token_hash, p_user_kind, p_user_id, p_name, p_ip, p_user_agent, p_device_class, v_slot, p_device_hash)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_ended;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_session_open(text, uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_session_open(text, uuid, text, text, text, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';

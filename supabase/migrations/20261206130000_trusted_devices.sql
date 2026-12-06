-- Trusted devices (6 Dec 2026): the authenticator code is asked once on a
-- device, then not again on that device for 30 days. A new or unknown device
-- is always asked. The seller's login (role 'superadmin', which holds no
-- operational level since 20261206110100) is never trusted: it is asked
-- every time. Read docs/LOGIN_SECURITY.md §8.
--
-- How: the browser keeps a random device id (localStorage `gstk_device_id`,
-- never cleared by sign-out). After a correct code with "Trust this device"
-- ticked, the Edge Function `auth-session` stores the id's SHA-256 here for
-- that person, valid 30 days. At the next sign-in on that device, after the
-- password, a live row for the same person and device skips the code. The
-- password is always asked; one sign-in per person still holds.
--
-- A trust ends when: 30 days pass; a manager revokes it (Settings, User
-- Control, Sign-in security); the person's authenticator is reset (trigger
-- below); the person loses every operational level (checked at each use).
--
-- Private table (RLS on, no policies): reached by the service role and by the
-- SECURITY DEFINER functions below. Tenant-neutral. Idempotent.
-- Needs 20261206100000_login_security.sql applied first.

DO $$
BEGIN
  IF to_regclass('public.auth_sessions') IS NULL OR to_regprocedure('public.auth_require_manager(text)') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261206100000_login_security.sql first.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.auth_trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_kind text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id uuid NOT NULL,
  display_name text,
  device_hash text NOT NULL CHECK (length(device_hash) = 64),
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  last_ip text,
  revoked_at timestamptz,
  revoked_by uuid,
  revoked_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_trusted_devices_live_uq
  ON public.auth_trusted_devices (user_kind, user_id, device_hash) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS auth_trusted_devices_user_idx ON public.auth_trusted_devices (user_kind, user_id);

ALTER TABLE public.auth_trusted_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_trusted_devices FROM anon, authenticated;
GRANT ALL ON public.auth_trusted_devices TO service_role;

-- ── Who may be trusted ──────────────────────────────────────────────────────
-- A client (when clients are asked a code at all), or staff holding an
-- operational level. The seller's login (superadmin) never.
CREATE OR REPLACE FUNCTION public.auth_trust_allowed(p_user_kind text, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_user_kind = 'client' THEN true
    WHEN p_user_kind = 'staff' THEN
      public.staff_level_of(p_user_id) IS NOT NULL
      AND public.staff_level_of(p_user_id) <> 'superadmin'
      AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p_user_id AND r.role::text = 'superadmin')
    ELSE false
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_trust_allowed(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_trust_allowed(text, uuid) TO service_role;

-- At sign-in, after the password: the live trust for this person and device,
-- stamped as used, or NULL (then the code is asked).
CREATE OR REPLACE FUNCTION public.auth_trusted_device_use(p_user_kind text, p_user_id uuid, p_device_hash text, p_ip text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_device_hash IS NULL OR length(p_device_hash) <> 64 OR NOT public.auth_trust_allowed(p_user_kind, p_user_id) THEN
    RETURN NULL;
  END IF;
  UPDATE public.auth_trusted_devices
     SET last_used_at = now(), last_ip = p_ip
   WHERE user_kind = p_user_kind AND user_id = p_user_id AND device_hash = p_device_hash
     AND revoked_at IS NULL AND expires_at > now()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_trusted_device_use(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_trusted_device_use(text, uuid, text, text) TO service_role;

-- After a correct code with "Trust this device": 30 days from now (a trust of
-- the same device before is replaced). NULL when the person may not be trusted.
CREATE OR REPLACE FUNCTION public.auth_trusted_device_add(
  p_user_kind text, p_user_id uuid, p_name text, p_device_hash text, p_ip text, p_user_agent text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_until timestamptz := now() + interval '30 days';
BEGIN
  IF p_device_hash IS NULL OR length(p_device_hash) <> 64 OR NOT public.auth_trust_allowed(p_user_kind, p_user_id) THEN
    RETURN NULL;
  END IF;
  UPDATE public.auth_trusted_devices SET revoked_at = now(), revoked_reason = 'renewed'
   WHERE user_kind = p_user_kind AND user_id = p_user_id AND device_hash = p_device_hash AND revoked_at IS NULL;
  INSERT INTO public.auth_trusted_devices (user_kind, user_id, display_name, device_hash, ip, user_agent, expires_at, last_used_at, last_ip)
  VALUES (p_user_kind, p_user_id, p_name, p_device_hash, p_ip, left(p_user_agent, 400), v_until, now(), p_ip);
  RETURN v_until;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auth_trusted_device_add(text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_trusted_device_add(text, uuid, text, text, text, text) TO service_role;

-- ── A reset authenticator ends every trust of that person ───────────────────
CREATE OR REPLACE FUNCTION public.auth_trusted_devices_on_totp_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.secret IS DISTINCT FROM OLD.secret THEN
    UPDATE public.auth_trusted_devices SET revoked_at = now(), revoked_reason = 'authenticator_reset'
     WHERE user_kind = OLD.user_kind AND user_id = OLD.user_id AND revoked_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS auth_trusted_devices_totp_change ON public.auth_totp;
CREATE TRIGGER auth_trusted_devices_totp_change AFTER UPDATE OR DELETE ON public.auth_totp
  FOR EACH ROW EXECUTE FUNCTION public.auth_trusted_devices_on_totp_change();

-- ── The managers' view: every live trust, and Revoke ────────────────────────
CREATE OR REPLACE FUNCTION public.auth_trusted_devices_list(p_token text)
RETURNS TABLE (
  id uuid, user_kind text, user_id uuid, display_name text, ip text, user_agent text,
  created_at timestamptz, expires_at timestamptz, last_used_at timestamptz, last_ip text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.auth_require_manager(p_token);
  RETURN QUERY
  SELECT d.id, d.user_kind, d.user_id, d.display_name, d.ip, d.user_agent,
         d.created_at, d.expires_at, d.last_used_at, d.last_ip
    FROM public.auth_trusted_devices d
   WHERE d.revoked_at IS NULL AND d.expires_at > now()
   ORDER BY lower(COALESCE(d.display_name, '')), d.created_at DESC;
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_trusted_devices_list(text) TO anon, authenticated;

-- One trust (p_id), or every trust of one person (p_user_id). A GST Manager
-- revokes a Firm Admin's or another manager's only as auth_admin_check_target allows.
CREATE OR REPLACE FUNCTION public.auth_trusted_device_revoke(p_token text, p_id uuid DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
  v_kind text;
  v_user uuid;
  v_name text;
  v_n integer;
BEGIN
  IF p_id IS NOT NULL THEN
    SELECT d.user_kind, d.user_id, d.display_name INTO v_kind, v_user, v_name
      FROM public.auth_trusted_devices d WHERE d.id = p_id;
    IF v_user IS NULL THEN RAISE EXCEPTION 'That trusted device was not found.'; END IF;
  ELSIF p_user_id IS NOT NULL THEN
    SELECT d.user_kind, d.display_name INTO v_kind, v_name
      FROM public.auth_trusted_devices d WHERE d.user_id = p_user_id ORDER BY d.created_at DESC LIMIT 1;
    v_user := p_user_id;
    IF v_kind IS NULL THEN RETURN 0; END IF;
  ELSE
    RAISE EXCEPTION 'Choose a device or a person.';
  END IF;
  IF v_kind = 'staff' THEN
    v_name := COALESCE(public.auth_admin_check_target(a, v_user), v_name);
  END IF;

  UPDATE public.auth_trusted_devices SET revoked_at = now(), revoked_by = a.user_id, revoked_reason = 'revoked'
   WHERE revoked_at IS NULL
     AND ((p_id IS NOT NULL AND id = p_id) OR (p_id IS NULL AND user_kind = v_kind AND user_id = v_user));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    INSERT INTO public.auth_login_activity (user_kind, user_id, display_name, event, detail)
    VALUES (v_kind, v_user, v_name, 'trusted_device_revoked',
            CASE WHEN p_id IS NULL THEN v_n || ' device(s)' ELSE '1 device' END
            || ', revoked by ' || COALESCE(a.display_name, 'a manager'));
  END IF;
  RETURN v_n;
END;
$$;
GRANT EXECUTE ON FUNCTION public.auth_trusted_device_revoke(text, uuid, uuid) TO anon, authenticated;

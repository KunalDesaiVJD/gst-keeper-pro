-- Clients' GST portal passwords out of reach of the public key (6 Dec 2026).
--
-- Found live on 6 Dec 2026: clients.gst_password (the GST portal password of
-- each client, kept readable because the extension types it into the portal)
-- could be read by anyone holding the app's public (anon) key, which ships in
-- the web app and in the extension zip. Now:
--   * the passwords live in client_portal_secrets (RLS on, no policies, no
--     grants to anon / authenticated): the public key cannot read them;
--   * clients.gst_password is always NULL. Any write of a password to it (Add
--     client, the notices popover, an old app build) is moved into the private
--     table by the trigger client_portal_secret_move before the row is saved,
--     and stamps gst_password_changed_at only when the password really changed;
--   * staff read them through client_portal_password(s)(p_token, ...): a live
--     staff session of login security (20261206100000), every read logged in
--     client_portal_secret_log;
--   * the extension reads them with its own device key
--     (extension_portal_password), given when a signed-in staff member opens
--     the app in that Chrome (extension_device_pair); managers can revoke a
--     device in Settings → User Control → Sign-in security;
--   * the Edge Function gst-push reads the private table with the service role.
-- Idempotent: safe to run again. Needs 20261206100000_login_security.sql and
-- the Firm Admin split (20261206110000 / 20261206110100).

DO $$
BEGIN
  IF to_regprocedure('public.auth_session_of(text)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261206100000_login_security.sql first.';
  END IF;
END $$;

-- ── Tables ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.client_portal_secrets (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  gst_password text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.client_portal_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_portal_secrets FROM anon, authenticated;
GRANT ALL ON public.client_portal_secrets TO service_role;

CREATE TABLE IF NOT EXISTS public.client_portal_secret_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  client_id uuid,
  action text NOT NULL CHECK (action IN ('read', 'read_many', 'set', 'clear', 'device_read')),
  user_id uuid,
  user_name text,
  device_id uuid,
  clients_count int
);
CREATE INDEX IF NOT EXISTS client_portal_secret_log_at_idx ON public.client_portal_secret_log (at DESC);
ALTER TABLE public.client_portal_secret_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_portal_secret_log FROM anon, authenticated;
GRANT ALL ON public.client_portal_secret_log TO service_role;

CREATE TABLE IF NOT EXISTS public.extension_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash text NOT NULL UNIQUE,
  label text,
  paired_by uuid NOT NULL,
  paired_by_name text,
  paired_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  reads bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoked_by uuid
);
ALTER TABLE public.extension_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.extension_devices FROM anon, authenticated;
GRANT ALL ON public.extension_devices TO service_role;

-- ── Writes to clients.gst_password go to the private table ────────────────
-- Named a_… so it runs before trg_clients_notices_switches, which then sees
-- no password change (both NULL) and leaves the stamp to this trigger.
CREATE OR REPLACE FUNCTION public.client_portal_secret_move()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old text;
  v_new text := NULLIF(btrim(NEW.gst_password), '');
BEGIN
  IF v_new IS NULL THEN
    NEW.gst_password := NULL;   -- NULL never clears a saved password: use client_portal_password_set
    RETURN NEW;
  END IF;
  SELECT gst_password INTO v_old FROM public.client_portal_secrets WHERE client_id = NEW.id;
  IF v_old IS DISTINCT FROM v_new THEN
    INSERT INTO public.client_portal_secrets (client_id, gst_password, updated_at)
    VALUES (NEW.id, v_new, now())
    ON CONFLICT (client_id) DO UPDATE SET gst_password = EXCLUDED.gst_password, updated_at = now();
    IF TG_OP = 'UPDATE' THEN
      NEW.gst_password_changed_at := clock_timestamp();
      NEW.portal_login_issue := NULL;
      NEW.portal_login_issue_message := NULL;
      NEW.portal_login_issue_at := NULL;
    END IF;
    INSERT INTO public.client_portal_secret_log (client_id, action) VALUES (NEW.id, 'set');
  END IF;
  NEW.gst_password := NULL;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS a_client_portal_secret_move ON public.clients;
CREATE TRIGGER a_client_portal_secret_move BEFORE INSERT OR UPDATE OF gst_password ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.client_portal_secret_move();

-- ── Move what is there now (once; nothing is stamped as changed) ──────────
INSERT INTO public.client_portal_secrets (client_id, gst_password)
SELECT id, btrim(gst_password) FROM public.clients
 WHERE NULLIF(btrim(gst_password), '') IS NOT NULL
ON CONFLICT (client_id) DO UPDATE SET gst_password = EXCLUDED.gst_password;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clients WHERE gst_password IS NOT NULL) THEN
    ALTER TABLE public.clients DISABLE TRIGGER a_client_portal_secret_move;
    ALTER TABLE public.clients DISABLE TRIGGER trg_clients_notices_switches;
    ALTER TABLE public.clients DISABLE TRIGGER update_clients_updated_at;
    UPDATE public.clients SET gst_password = NULL WHERE gst_password IS NOT NULL;
    ALTER TABLE public.clients ENABLE TRIGGER a_client_portal_secret_move;
    ALTER TABLE public.clients ENABLE TRIGGER trg_clients_notices_switches;
    ALTER TABLE public.clients ENABLE TRIGGER update_clients_updated_at;
  END IF;
END $$;

-- ── Staff: read and set, with a live staff session ────────────────────────
CREATE OR REPLACE FUNCTION public.portal_secret_staff(p_token text)
RETURNS public.auth_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.auth_session_of(p_token);
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL OR s.user_kind <> 'staff' THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The firm's own staff only: the seller's login (superadmin since
  -- 20261206110100) has no operational level and never reads a client's password.
  IF COALESCE(public.staff_level_of(s.user_id), '') NOT IN ('firm_admin', 'gst_manager', 'employee') THEN
    RAISE EXCEPTION 'Only the firm''s staff can see clients'' portal passwords.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN s;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.portal_secret_staff(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.client_portal_password(p_token text, p_client_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.portal_secret_staff(p_token);
  v text;
BEGIN
  IF NOT public.gst_client_in_scope(p_client_id) THEN RETURN NULL; END IF;
  SELECT gst_password INTO v FROM public.client_portal_secrets WHERE client_id = p_client_id;
  INSERT INTO public.client_portal_secret_log (client_id, action, user_id, user_name)
  VALUES (p_client_id, 'read', s.user_id, s.display_name);
  RETURN v;
END;
$$;
GRANT EXECUTE ON FUNCTION public.client_portal_password(text, uuid) TO anon, authenticated;

-- Several clients at once (Clients page "show passwords", the credentials report).
CREATE OR REPLACE FUNCTION public.client_portal_passwords(p_token text, p_client_ids uuid[] DEFAULT NULL)
RETURNS TABLE (client_id uuid, gst_password text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.portal_secret_staff(p_token);
  n int;
BEGIN
  RETURN QUERY
  SELECT x.client_id, x.gst_password FROM public.client_portal_secrets x
   WHERE (p_client_ids IS NULL OR x.client_id = ANY (p_client_ids))
     AND public.gst_client_in_scope(x.client_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.client_portal_secret_log (action, user_id, user_name, clients_count)
  VALUES ('read_many', s.user_id, s.display_name, n);
END;
$$;
GRANT EXECUTE ON FUNCTION public.client_portal_passwords(text, uuid[]) TO anon, authenticated;

-- Set or clear (NULL / empty clears).
CREATE OR REPLACE FUNCTION public.client_portal_password_set(p_token text, p_client_id uuid, p_password text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.portal_secret_staff(p_token);
  v_new text := NULLIF(btrim(p_password), '');
  v_old text;
BEGIN
  IF NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'This client is not one of your allotted clients.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT gst_password INTO v_old FROM public.client_portal_secrets WHERE client_id = p_client_id;
  IF v_old IS NOT DISTINCT FROM v_new THEN RETURN; END IF;
  IF v_new IS NULL THEN
    DELETE FROM public.client_portal_secrets WHERE client_id = p_client_id;
  ELSE
    INSERT INTO public.client_portal_secrets (client_id, gst_password, updated_at, updated_by)
    VALUES (p_client_id, v_new, now(), s.user_id)
    ON CONFLICT (client_id) DO UPDATE SET gst_password = EXCLUDED.gst_password, updated_at = now(), updated_by = s.user_id;
  END IF;
  UPDATE public.clients
     SET gst_password_changed_at = clock_timestamp(),
         portal_login_issue = NULL, portal_login_issue_message = NULL, portal_login_issue_at = NULL
   WHERE id = p_client_id;
  INSERT INTO public.client_portal_secret_log (client_id, action, user_id, user_name)
  VALUES (p_client_id, CASE WHEN v_new IS NULL THEN 'clear' ELSE 'set' END, s.user_id, s.display_name);
END;
$$;
GRANT EXECUTE ON FUNCTION public.client_portal_password_set(text, uuid, text) TO anon, authenticated;

-- ── The extension: a device key per Chrome ────────────────────────────────
-- Any signed-in staff member's app pairs the Chrome it runs in (the key goes
-- to the extension through the page; only its SHA-256 is kept here).
CREATE OR REPLACE FUNCTION public.extension_device_pair(p_token text, p_label text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.portal_secret_staff(p_token);
  v_key text := encode(gen_random_bytes(32), 'hex');
BEGIN
  INSERT INTO public.extension_devices (key_hash, label, paired_by, paired_by_name)
  VALUES (encode(digest(v_key, 'sha256'), 'hex'), left(p_label, 200), s.user_id, s.display_name);
  RETURN v_key;
END;
$$;
GRANT EXECUTE ON FUNCTION public.extension_device_pair(text, text) TO anon, authenticated;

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
  SELECT gst_password INTO v FROM public.client_portal_secrets WHERE client_id = p_client_id;
  UPDATE public.extension_devices SET last_used_at = now(), reads = reads + 1 WHERE id = d.id;
  INSERT INTO public.client_portal_secret_log (client_id, action, device_id, user_name)
  VALUES (p_client_id, 'device_read', d.id, d.label);
  RETURN v;
END;
$$;
GRANT EXECUTE ON FUNCTION public.extension_portal_password(text, uuid) TO anon, authenticated;

-- Managers: the paired Chromes, and revoking one.
CREATE OR REPLACE FUNCTION public.extension_devices_list(p_token text)
RETURNS TABLE (id uuid, label text, paired_by_name text, paired_at timestamptz, last_used_at timestamptz, reads bigint, revoked_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.auth_require_manager(p_token);
  RETURN QUERY SELECT d.id, d.label, d.paired_by_name, d.paired_at, d.last_used_at, d.reads, d.revoked_at
    FROM public.extension_devices d ORDER BY d.revoked_at NULLS FIRST, d.last_used_at DESC NULLS LAST, d.paired_at DESC;
END;
$$;
GRANT EXECUTE ON FUNCTION public.extension_devices_list(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.extension_device_revoke(p_token text, p_device_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  a public.auth_sessions := public.auth_require_manager(p_token);
BEGIN
  UPDATE public.extension_devices SET revoked_at = now(), revoked_by = a.user_id
   WHERE id = p_device_id AND revoked_at IS NULL;
END;
$$;
GRANT EXECUTE ON FUNCTION public.extension_device_revoke(text, uuid) TO anon, authenticated;

-- GST Keeper Helper (beta): the CAPTCHA service key, saved once in GST Keeper
-- and read by the paired PCs (14 Dec 2026, Kunal: "fetch from DB", cached an
-- hour on the PC). helper/README.md, "The CAPTCHA key".
--
-- The firm already fills the portal's CAPTCHA with its own third-party CAPTCHA
-- extension in Chrome; the Helper runs that same extension (Add extension…)
-- and only puts this key into that extension's own settings. Nothing here, in
-- the app or in the Helper solves a CAPTCHA.
--
--   * helper_captcha_key (one row): the Vault secret's id, the provider's name,
--     the masked key, who saved it and when. The key itself is only in Supabase
--     Vault (vault.create_secret / update_secret), as the Claude API key is.
--   * helper_captcha_key_log: every save, removal and device read.
--   * Both tables RLS on with no policies, nothing granted to anon /
--     authenticated (like ai_api_key).
--   * New duty helper_captcha_key_manage (Settings → GST Keeper Helper →
--     CAPTCHA key), ticked for the Firm Admin; a save or a removal also needs
--     the person's own password.
--   * helper_captcha_key_for_device(): answers only a request that carries a
--     paired device key (x-gst-device, the GST Keeper extension's pairing,
--     in Chrome or in the Helper) whose pairing person is still staff; every
--     read is logged with the device.
--
-- Safe to run twice. Names no address, firm or row id. Additive only.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.gst_require(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regclass('public.extension_devices') IS NULL OR to_regprocedure('public.gst_device_key()') IS NULL THEN
    RAISE EXCEPTION 'Run 20261206120000_client_portal_secrets.sql and 20261217100000_trusted_identity.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.helper_captcha_key (
  id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider        text,
  vault_secret_id uuid,
  masked          text,
  saved_by        uuid,
  saved_by_name   text,
  saved_at        timestamptz,
  version         integer NOT NULL DEFAULT 0
);
ALTER TABLE public.helper_captcha_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.helper_captcha_key FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.helper_captcha_key_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  action     text NOT NULL CHECK (action IN ('saved', 'removed', 'device_read')),
  user_id    uuid,
  user_name  text,
  device_id  uuid,
  provider   text,
  masked     text
);
CREATE INDEX IF NOT EXISTS helper_captcha_key_log_at_idx ON public.helper_captcha_key_log (at DESC);
ALTER TABLE public.helper_captcha_key_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.helper_captcha_key_log FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Duty (mirrors src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('helper_captcha_key_manage', 'helper', 'Manage the Helper CAPTCHA key', 'critical', NULL, 'Save or remove the CAPTCHA service key that paired GST Keeper Helper PCs put into the firm''s CAPTCHA extension', 1100)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- Day-one holders, seeded once per duty (seeded_at): a re-run never puts back
-- a tick the firm took off.
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'helper_captcha_key_manage')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('helper_captcha_key_manage');

-- ---------------------------------------------------------------------------
-- 3. Functions for the app (a signed-in person with the duty)
-- ---------------------------------------------------------------------------
-- The acting person's name, once the duty (and, when asked, their own password) is proved.
CREATE OR REPLACE FUNCTION public.helper_captcha_key_actor(p_password text, p_need_password boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid  uuid := public.gst_session_user_id();
  v_name text;
  v_hash text;
BEGIN
  PERFORM public.gst_require('helper_captcha_key_manage');
  SELECT coalesce(nullif(btrim(first_name), ''), 'Staff'), password
    INTO v_name, v_hash
    FROM public.profiles WHERE user_id = v_uid LIMIT 1;
  IF p_need_password AND (v_hash IS NULL OR p_password IS NULL OR crypt(p_password, v_hash) <> v_hash) THEN
    RAISE EXCEPTION 'Your password is not correct.' USING ERRCODE = 'invalid_password';
  END IF;
  RETURN coalesce(v_name, 'Staff');
END;
$$;
REVOKE ALL ON FUNCTION public.helper_captcha_key_actor(text, boolean) FROM PUBLIC, anon, authenticated;

-- What may be shown: never the key.
CREATE OR REPLACE FUNCTION public.helper_captcha_key_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r public.helper_captcha_key;
BEGIN
  PERFORM public.helper_captcha_key_actor(NULL, false);
  SELECT * INTO r FROM public.helper_captcha_key WHERE id = 1;
  RETURN jsonb_build_object(
    'saved', r.masked IS NOT NULL,
    'provider', r.provider,
    'masked', r.masked,
    'saved_by_name', r.saved_by_name,
    'saved_at', r.saved_at,
    'last_device_read', (SELECT max(at) FROM public.helper_captcha_key_log WHERE action = 'device_read'),
    'devices_read', (SELECT count(DISTINCT device_id) FROM public.helper_captcha_key_log
                      WHERE action = 'device_read' AND at > coalesce(r.saved_at, '-infinity'::timestamptz)));
END;
$$;

CREATE OR REPLACE FUNCTION public.helper_captcha_key_save(p_provider text, p_key text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name     text;
  v_key      text := btrim(coalesce(p_key, ''));
  v_provider text := nullif(btrim(coalesce(p_provider, '')), '');
  v_id       uuid;
  v_masked   text;
BEGIN
  v_name := public.helper_captcha_key_actor(p_password, true);
  IF length(v_key) < 8 OR length(v_key) > 500 OR v_key ~ '\s' THEN
    RAISE EXCEPTION 'That does not look like a CAPTCHA service key (8 to 500 characters, no spaces).' USING ERRCODE = 'check_violation';
  END IF;
  IF v_provider IS NOT NULL AND length(v_provider) > 80 THEN
    RAISE EXCEPTION 'The service name is too long (80 characters at most).' USING ERRCODE = 'check_violation';
  END IF;
  v_masked := left(v_key, 2) || '…' || right(v_key, 4);

  INSERT INTO public.helper_captcha_key (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  SELECT vault_secret_id INTO v_id FROM public.helper_captcha_key WHERE id = 1 FOR UPDATE;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM vault.secrets WHERE name = 'gst_keeper_helper_captcha_key';
  END IF;
  IF v_id IS NULL THEN
    v_id := vault.create_secret(v_key, 'gst_keeper_helper_captcha_key', 'CAPTCHA service key for GST Keeper Helper PCs (helper_captcha_key)');
  ELSE
    PERFORM vault.update_secret(v_id, v_key);
  END IF;

  UPDATE public.helper_captcha_key
     SET provider = v_provider, vault_secret_id = v_id, masked = v_masked,
         saved_by = public.gst_session_user_id(), saved_by_name = v_name, saved_at = now(), version = version + 1
   WHERE id = 1;
  INSERT INTO public.helper_captcha_key_log (action, user_id, user_name, provider, masked)
  VALUES ('saved', public.gst_session_user_id(), v_name, v_provider, v_masked);
  RETURN public.helper_captcha_key_status();
END;
$$;

-- Removing overwrites the Vault secret with nothing, so no copy of the key is left.
CREATE OR REPLACE FUNCTION public.helper_captcha_key_remove(p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
  r      public.helper_captcha_key;
BEGIN
  v_name := public.helper_captcha_key_actor(p_password, true);
  SELECT * INTO r FROM public.helper_captcha_key WHERE id = 1 FOR UPDATE;
  IF r.vault_secret_id IS NOT NULL THEN
    PERFORM vault.update_secret(r.vault_secret_id, '');
  END IF;
  UPDATE public.helper_captcha_key
     SET provider = NULL, masked = NULL, saved_by = public.gst_session_user_id(), saved_by_name = v_name,
         saved_at = now(), version = version + 1
   WHERE id = 1;
  INSERT INTO public.helper_captcha_key_log (action, user_id, user_name, provider, masked)
  VALUES ('removed', public.gst_session_user_id(), v_name, r.provider, r.masked);
  RETURN public.helper_captcha_key_status();
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. The paired PC's read (x-gst-device)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.helper_captcha_key_for_device()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_device text := public.gst_device_key();
  d        public.extension_devices;
  r        public.helper_captcha_key;
  v_key    text;
BEGIN
  IF v_device IS NULL OR public.gst_session_token() IS NOT NULL THEN
    RAISE EXCEPTION 'Only a paired GST Keeper PC reads the CAPTCHA key.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM public.extension_devices WHERE key_hash = encode(digest(v_device, 'sha256'), 'hex');
  IF d.id IS NULL OR d.revoked_at IS NOT NULL OR public.gst_session_user_id() IS DISTINCT FROM d.paired_by
     OR NOT public.gst_is_staff() THEN
    RAISE EXCEPTION 'This PC is not paired with GST Keeper. Open GST Keeper and sign in.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.helper_captcha_key WHERE id = 1;
  IF r.vault_secret_id IS NULL OR r.masked IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE id = r.vault_secret_id;
  IF coalesce(v_key, '') = '' THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.helper_captcha_key_log (action, user_id, user_name, device_id, provider, masked)
  VALUES ('device_read', d.paired_by, d.label, d.id, r.provider, r.masked);
  RETURN jsonb_build_object('provider', r.provider, 'key', v_key, 'masked', r.masked, 'saved_at', r.saved_at);
END;
$$;

REVOKE ALL ON FUNCTION public.helper_captcha_key_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.helper_captcha_key_save(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.helper_captcha_key_remove(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.helper_captcha_key_for_device() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.helper_captcha_key_status() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.helper_captcha_key_save(text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.helper_captcha_key_remove(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.helper_captcha_key_for_device() TO anon, authenticated, service_role;

COMMIT;

-- Check after running:
--   SELECT key, label FROM public.gst_duties WHERE key = 'helper_captcha_key_manage';
--   SELECT level FROM public.gst_level_duties WHERE duty = 'helper_captcha_key_manage';
--   SELECT to_regprocedure('public.helper_captcha_key_for_device()') IS NOT NULL AS device_read_ready;

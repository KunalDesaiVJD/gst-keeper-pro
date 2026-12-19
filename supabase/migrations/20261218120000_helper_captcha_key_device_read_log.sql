-- Repair device reads after 20261218110000: profiles has no "name" column.
-- A paired device acts as its pairing staff member, whose label is already
-- stored on extension_devices. Keep the firm-wide key read from 110000.
BEGIN;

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
  IF d.id IS NULL OR d.revoked_at IS NOT NULL OR NOT public.gst_is_staff() THEN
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

COMMIT;

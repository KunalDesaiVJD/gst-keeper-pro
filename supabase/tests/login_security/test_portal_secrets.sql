-- Client portal passwords (20261206120000). Run by run.sh.
\set ON_ERROR_STOP 1
DO $$
DECLARE
  boss uuid := gen_random_uuid(); emp uuid := gen_random_uuid(); seller uuid := gen_random_uuid();
  t_boss text := repeat('d', 64); t_emp text := repeat('e', 64); t_seller text := repeat('f', 64);
  c1 uuid; c2 uuid; v text; k text; n int; ok boolean; stamp timestamptz;
BEGIN
  ALTER TABLE public.user_roles DISABLE TRIGGER USER;
  INSERT INTO public.profiles (user_id, first_name) VALUES (boss, 'Boss2'), (emp, 'Emp2'), (seller, 'Seller');
  INSERT INTO public.user_roles (user_id, role) VALUES (boss, 'firm_admin'), (emp, 'employee'), (seller, 'superadmin');
  ALTER TABLE public.user_roles ENABLE TRIGGER USER;
  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name)
  VALUES (encode(extensions.digest(t_boss, 'sha256'), 'hex'), 'staff', boss, 'Boss2'),
         (encode(extensions.digest(t_emp, 'sha256'), 'hex'), 'staff', emp, 'Emp2'),
         (encode(extensions.digest(t_seller, 'sha256'), 'hex'), 'staff', seller, 'Seller');

  -- The migration moved the password saved before it, without stamping a change.
  SELECT id INTO c1 FROM public.clients WHERE name = 'Old';
  ASSERT (SELECT gst_password FROM public.clients WHERE id = c1) IS NULL, 'column emptied';
  ASSERT (SELECT gst_password FROM public.client_portal_secrets WHERE client_id = c1) = 'old-pass', 'moved';
  ASSERT (SELECT gst_password_changed_at FROM public.clients WHERE id = c1) IS NULL, 'not stamped by the move';

  -- A new client with a password: moved at once.
  INSERT INTO public.clients (name, gst_password) VALUES ('New', ' new-pass ') RETURNING id INTO c2;
  ASSERT (SELECT gst_password FROM public.clients WHERE id = c2) IS NULL, 'insert moved';
  ASSERT public.client_portal_password(t_emp, c2) = 'new-pass', 'staff reads';

  -- Saving the same password again stamps nothing; a new one stamps.
  UPDATE public.clients SET gst_password = 'old-pass' WHERE id = c1;
  ASSERT (SELECT gst_password_changed_at FROM public.clients WHERE id = c1) IS NULL, 'same password: no stamp';
  UPDATE public.clients SET gst_password = NULL WHERE id = c1;
  ASSERT public.client_portal_password(t_emp, c1) = 'old-pass', 'NULL never clears';
  UPDATE public.clients SET gst_password = 'changed' WHERE id = c1;
  ASSERT (SELECT gst_password_changed_at FROM public.clients WHERE id = c1) IS NOT NULL, 'changed: stamped';
  ASSERT public.client_portal_password(t_emp, c1) = 'changed';

  -- Set / clear through the function.
  PERFORM public.client_portal_password_set(t_emp, c1, '');
  ASSERT public.client_portal_password(t_emp, c1) IS NULL, 'cleared';
  PERFORM public.client_portal_password_set(t_emp, c1, 'again');
  SELECT count(*) INTO n FROM public.client_portal_passwords(t_boss, NULL);
  ASSERT n = 2, 'bulk read';

  -- No session, no password.
  BEGIN PERFORM public.client_portal_password(repeat('z', 64), c1); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'unknown token refused';
  BEGIN PERFORM public.client_portal_password(t_seller, c1); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'the seller login never reads a password';

  -- The extension: paired key reads, revoked key does not.
  k := public.extension_device_pair(t_emp, 'Chrome on Windows');
  ASSERT public.extension_portal_password(k, c1) = 'again', 'device reads';
  BEGIN PERFORM public.extension_portal_password(repeat('9', 64), c1); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'unpaired key refused';
  PERFORM public.extension_device_revoke(t_boss, (SELECT id FROM public.extension_devices LIMIT 1));
  BEGIN PERFORM public.extension_portal_password(k, c1); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'revoked key refused';
  BEGIN PERFORM public.extension_devices_list(t_emp); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'employee cannot list devices';

  SELECT count(*) INTO n FROM public.client_portal_secret_log;
  ASSERT n >= 6, 'reads logged';

  -- The public key cannot read the private tables.
  SET LOCAL ROLE anon;
  BEGIN PERFORM 1 FROM public.client_portal_secrets; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot read client_portal_secrets';
  BEGIN PERFORM 1 FROM public.extension_devices; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot read extension_devices';
  RESET ROLE;
END $$;

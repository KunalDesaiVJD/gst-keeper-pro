-- Trusted devices (20261206130000). Run by run.sh after the Firm Admin split.
\set ON_ERROR_STOP 1
DO $$
DECLARE
  boss uuid := gen_random_uuid(); mgr uuid := gen_random_uuid(); emp uuid := gen_random_uuid(); seller uuid := gen_random_uuid();
  t_boss text := repeat('1', 64); t_mgr text := repeat('2', 64); t_emp text := repeat('3', 64);
  dev text := repeat('a', 64); dev2 text := repeat('b', 64);
  until timestamptz; id1 uuid; n int; ok boolean;
BEGIN
  ALTER TABLE public.user_roles DISABLE TRIGGER USER;
  INSERT INTO public.profiles (user_id, first_name) VALUES (boss, 'Boss3'), (mgr, 'Mgr3'), (emp, 'Emp3'), (seller, 'Seller3');
  INSERT INTO public.user_roles (user_id, role) VALUES (boss, 'firm_admin'), (mgr, 'gst_manager'), (emp, 'employee'), (seller, 'superadmin');
  ALTER TABLE public.user_roles ENABLE TRIGGER USER;
  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name)
  VALUES (encode(extensions.digest(t_boss, 'sha256'), 'hex'), 'staff', boss, 'Boss3'),
         (encode(extensions.digest(t_mgr, 'sha256'), 'hex'), 'staff', mgr, 'Mgr3'),
         (encode(extensions.digest(t_emp, 'sha256'), 'hex'), 'staff', emp, 'Emp3');
  INSERT INTO public.auth_totp (user_kind, user_id, secret, enabled_at) VALUES ('staff', emp, 'SECRET', now()), ('staff', boss, 'SECRET', now());

  -- The seller is never trusted; staff with a level and clients are.
  ASSERT NOT public.auth_trust_allowed('staff', seller), 'seller never trusted';
  ASSERT public.auth_trust_allowed('staff', emp) AND public.auth_trust_allowed('client', gen_random_uuid()), 'staff and clients may be';
  ASSERT public.auth_trusted_device_add('staff', seller, 'Seller3', dev, '1.1.1.1', 'UA') IS NULL, 'seller add refused';
  ASSERT public.auth_trusted_device_use('staff', seller, dev, '1.1.1.1') IS NULL, 'seller use refused';

  -- Trusted 30 days; an unknown device is not; a second trust of the same device replaces the first.
  until := public.auth_trusted_device_add('staff', emp, 'Emp3', dev, '1.1.1.1', 'UA');
  ASSERT until BETWEEN now() + interval '29 days 23 hours' AND now() + interval '30 days 1 minute', '30 days';
  ASSERT public.auth_trusted_device_use('staff', emp, dev, '2.2.2.2') IS NOT NULL, 'trusted device used';
  ASSERT public.auth_trusted_device_use('staff', emp, dev2, '2.2.2.2') IS NULL, 'new device asks';
  ASSERT public.auth_trusted_device_use('staff', boss, dev, '2.2.2.2') IS NULL, 'another person on the same device asks';
  PERFORM public.auth_trusted_device_add('staff', emp, 'Emp3', dev, '1.1.1.1', 'UA');
  ASSERT (SELECT count(*) FROM public.auth_trusted_devices WHERE user_id = emp AND revoked_at IS NULL) = 1, 'renewed, one live';

  -- Expired: asks again.
  UPDATE public.auth_trusted_devices SET expires_at = now() - interval '1 second' WHERE user_id = emp AND revoked_at IS NULL;
  ASSERT public.auth_trusted_device_use('staff', emp, dev, '1.1.1.1') IS NULL, 'expired asks';
  PERFORM public.auth_trusted_device_add('staff', emp, 'Emp3', dev, '1.1.1.1', 'UA');
  PERFORM public.auth_trusted_device_add('staff', emp, 'Emp3', dev2, '1.1.1.1', 'UA');

  -- Managers list and revoke; an employee cannot.
  SELECT count(*) INTO n FROM public.auth_trusted_devices_list(t_mgr);
  ASSERT n = 2, 'list';
  BEGIN PERFORM public.auth_trusted_devices_list(t_emp); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'employee cannot list';
  SELECT id INTO id1 FROM public.auth_trusted_devices WHERE user_id = emp AND device_hash = dev AND revoked_at IS NULL;
  ASSERT public.auth_trusted_device_revoke(t_mgr, id1) = 1, 'revoke one';
  ASSERT public.auth_trusted_device_use('staff', emp, dev, '1.1.1.1') IS NULL, 'revoked asks';
  ASSERT public.auth_trusted_device_use('staff', emp, dev2, '1.1.1.1') IS NOT NULL, 'other device still trusted';
  ASSERT EXISTS (SELECT 1 FROM public.auth_login_activity WHERE user_id = emp AND event = 'trusted_device_revoked'), 'logged';

  -- A GST Manager cannot revoke the Firm Admin's; the Firm Admin can revoke all of a person's.
  PERFORM public.auth_trusted_device_add('staff', boss, 'Boss3', dev, '1.1.1.1', 'UA');
  BEGIN PERFORM public.auth_trusted_device_revoke(t_mgr, NULL, boss); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'manager cannot revoke the firm admin';
  ASSERT public.auth_trusted_device_revoke(t_boss, NULL, boss) = 1, 'firm admin revokes own';

  -- Resetting the authenticator ends every trust.
  PERFORM public.auth_trusted_device_add('staff', emp, 'Emp3', dev, '1.1.1.1', 'UA');
  PERFORM public.auth_admin_reset_totp(t_boss, emp);
  ASSERT NOT EXISTS (SELECT 1 FROM public.auth_trusted_devices WHERE user_id = emp AND revoked_at IS NULL), 'reset revokes all';

  -- Losing every level: no longer trusted.
  PERFORM public.auth_trusted_device_add('staff', mgr, 'Mgr3', dev, '1.1.1.1', 'UA');
  ALTER TABLE public.user_roles DISABLE TRIGGER USER;
  DELETE FROM public.user_roles WHERE user_id = mgr;
  ALTER TABLE public.user_roles ENABLE TRIGGER USER;
  ASSERT public.auth_trusted_device_use('staff', mgr, dev, '1.1.1.1') IS NULL, 'no level, no trust';

  -- The public key cannot reach the table or the sign-in functions.
  ASSERT NOT has_table_privilege('anon', 'public.auth_trusted_devices', 'SELECT'), 'table private';
  ASSERT NOT has_function_privilege('anon', 'public.auth_trusted_device_add(text, uuid, text, text, text, text)', 'EXECUTE'), 'add private';
  ASSERT NOT has_function_privilege('anon', 'public.auth_trusted_device_use(text, uuid, text, text)', 'EXECUTE'), 'use private';
  RAISE NOTICE 'trusted devices: all assertions passed';
END $$;

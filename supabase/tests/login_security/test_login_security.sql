-- Login security (20261206100000). Run by run.sh on a throwaway database.
\set ON_ERROR_STOP 1
DO $$
DECLARE
  boss uuid := gen_random_uuid(); mgr uuid := gen_random_uuid(); emp uuid := gen_random_uuid();
  t_boss text := repeat('a', 64); t_mgr text := repeat('b', 64); t_emp text := repeat('c', 64);
  r record; n int; ok boolean;
BEGIN
  ALTER TABLE public.user_roles DISABLE TRIGGER USER;
  INSERT INTO public.profiles (user_id, first_name) VALUES (boss, 'Boss'), (mgr, 'Mgr'), (emp, 'Emp');
  INSERT INTO public.user_roles (user_id, role) VALUES (boss, 'superadmin'), (mgr, 'gst_manager'), (emp, 'employee');
  ALTER TABLE public.user_roles ENABLE TRIGGER USER;
  -- The rollout ran once: one marker, and it never moves sessions_ended_at again.
  SELECT count(*) INTO n FROM public.auth_login_activity WHERE event = 'rollout_logout';
  ASSERT n = 1, 'one rollout marker';
  UPDATE public.profiles SET sessions_ended_at = now() - interval '1 hour';

  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name)
  VALUES (encode(extensions.digest(t_boss, 'sha256'), 'hex'), 'staff', boss, 'Boss'),
         (encode(extensions.digest(t_mgr, 'sha256'), 'hex'), 'staff', mgr, 'Mgr'),
         (encode(extensions.digest(t_emp, 'sha256'), 'hex'), 'staff', emp, 'Emp');

  SELECT * INTO r FROM public.auth_session_status(t_emp);
  ASSERT r.status = 'active', 'live session is active';
  SELECT * INTO r FROM public.auth_session_status(repeat('z', 64));
  ASSERT r.status = 'unknown', 'unknown token';

  -- One live session per person.
  BEGIN
    INSERT INTO public.auth_sessions (token_hash, user_kind, user_id) VALUES ('x', 'staff', emp);
    ok := false;
  EXCEPTION WHEN unique_violation THEN ok := true;
  END;
  ASSERT ok, 'a second live session is refused';

  -- An employee cannot read the activity; a manager can.
  BEGIN PERFORM public.auth_activity_list(t_emp); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'employee refused';
  SELECT count(*) INTO n FROM public.auth_security_overview(t_mgr);
  ASSERT n = 3, 'overview lists the staff';

  -- A GST Manager cannot reset the superadmin's authenticator; the superadmin can reset the manager's.
  BEGIN PERFORM public.auth_admin_reset_totp(t_mgr, boss); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'manager cannot reset the superadmin';
  PERFORM public.auth_admin_reset_totp(t_boss, mgr);
  SELECT * INTO r FROM public.auth_session_status(t_boss);
  ASSERT r.status = 'active', 'own session kept';
  SELECT * INTO r FROM public.auth_session_status(t_mgr);
  ASSERT r.status = 'ended' AND r.reason = 'authenticator_reset', 'reset ends their sign-in';
  INSERT INTO public.auth_sessions (token_hash, user_kind, user_id, display_name)
  VALUES (encode(extensions.digest(t_mgr || 'x', 'sha256'), 'hex'), 'staff', mgr, 'Mgr');
  t_mgr := t_mgr || 'x';

  -- Ending from User Management (sessions_ended_at) ends the session.
  UPDATE public.profiles SET sessions_ended_at = now() + interval '1 second' WHERE user_id = emp;
  SELECT * INTO r FROM public.auth_session_status(t_emp);
  ASSERT r.status = 'ended' AND r.reason = 'ended_by_admin', 'ended by admin: ' || r.status;

  -- Client setting: superadmin only.
  BEGIN PERFORM public.auth_set_client_totp_required(t_mgr, true); ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'manager cannot change the client setting';
  PERFORM public.auth_set_client_totp_required(t_boss, true);
  ASSERT (SELECT client_totp_required FROM public.auth_security_settings), 'setting saved';

  -- New client alert, with the adder from x-gst-actor.
  PERFORM set_config('request.headers', json_build_object('x-gst-actor', mgr::text)::text, true);
  INSERT INTO public.clients (name, gstin) VALUES ('Acme', '27AAAAA0000A1Z5');
  SELECT count(*) INTO n FROM public.admin_alerts_list(t_boss) WHERE kind = 'new_client' AND user_name = 'Mgr';
  ASSERT n = 1, 'new client alert for the administrator';
  SELECT count(*) INTO n FROM public.admin_alerts_list(t_mgr);
  ASSERT n = 0, 'a GST Manager does not see administrator alerts';
  ASSERT public.admin_alerts_ack(t_boss) = 1, 'acknowledged';

  -- Distinct IPs this financial year.
  INSERT INTO public.auth_login_activity (user_kind, user_id, event, ip, at) VALUES
    ('staff', emp, 'login', '1.1.1.1', now()), ('staff', emp, 'login', '2.2.2.2', now()),
    ('staff', emp, 'login', '2.2.2.2', now()), ('staff', emp, 'login_failed', '9.9.9.9', now()),
    ('staff', emp, 'login', '8.8.8.8', public.auth_fy_start() - interval '1 day');
  ASSERT array_length(public.auth_ips_this_year('staff', emp, '3.3.3.3'), 1) = 3, 'two this year plus the new one';
  ASSERT public.auth_fy_start('2026-03-31 20:00+00') = '2026-04-01 00:00+05:30', 'FY starts 1 April IST';

  -- The public key cannot read the private tables.
  SET LOCAL ROLE anon;
  BEGIN PERFORM 1 FROM public.auth_totp; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot read auth_totp';
  BEGIN PERFORM 1 FROM public.auth_login_activity; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot read the activity';
  RESET ROLE;
END $$;

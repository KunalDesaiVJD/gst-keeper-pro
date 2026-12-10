-- "Login failed" stuck on a client whose later pulls logged in (10 Dec 2026,
-- Unity Organics). The command centre called a client failing on its login
-- when the last failed login was at or after the last good NOTICES save. A
-- pull that logs in but cannot save its notices (the 3 s timeout fixed in
-- 20261210150000) never moves that date, so a November CAPTCHA failure kept
-- showing although refunds and applications were saved today.
--
-- Now a failed login counts only while no step (notices, refunds, DRC-03,
-- applications) was saved after it: any_ok_at. Same rule in the app
-- (syncHealth.ts classify, reports/clientRows.ts loginFailed).
--
-- notices_command_centre is long; this patches its one condition in place
-- and is idempotent (it changes nothing once any_ok_at is there).
DO $$
DECLARE
  f   regprocedure;
  d   text;
  d2  text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'notices_command_centre'
  LOOP
    d := pg_get_functiondef(f);
    CONTINUE WHEN position('any_ok_at' in d) > 0;
    d2 := replace(d,
      'l.last_status AS login_status, l.last_reason_class AS login_reason, l.last_attempt_at AS login_at,',
      'l.last_status AS login_status, l.last_reason_class AS login_reason, l.last_attempt_at AS login_at,
           (SELECT max(x.last_success_at) FROM public.client_sync_status x
             WHERE x.client_id = e.id AND x.step <> ''login'') AS any_ok_at,');
    d2 := replace(d2,
      'login_at >= coalesce(last_success_at, ''-infinity'')',
      'login_at >= coalesce(any_ok_at, ''-infinity'')');
    IF d2 = d OR position('any_ok_at, ''-infinity''' in d2) = 0 THEN
      RAISE EXCEPTION 'notices_command_centre %: the login rule was not where expected; nothing changed', f;
    END IF;
    EXECUTE d2;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

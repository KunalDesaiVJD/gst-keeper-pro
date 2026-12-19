-- The phone app, Phase 6: Face ID / fingerprint passkeys and phone
-- notifications (the firm, 19 Dec 2026). Read docs/LOGIN_SECURITY.md §11, §12.
--
-- Why. The owner decided:
--   1. A passkey (WebAuthn platform authenticator: Face ID, Touch ID,
--      Android fingerprint, Windows Hello) unlocks the 15-minute idle lock and
--      confirms a sign-off or any password re-prompt. The password always
--      stays available as the fallback. The authenticator code (TOTP) is still
--      asked at every sign-in: a passkey never signs anyone in. "Trust this
--      phone 30 days" stays off by default. Works on the desktop too.
--   2. The phone app tells its person, by a phone notification (Web Push),
--      about a notice of theirs due within 2 days or overdue, an approval
--      waiting on them, and an annual return working returned to them; each
--      item once a day at most.
--
-- What.
--   1. auth_passkeys (one row a registered passkey; the public key only, a
--      passkey's secret never leaves the phone), auth_passkey_challenges (the
--      one-time WebAuthn challenges the Edge Function auth-session 1.3.0
--      hands out) and auth_passkey_confirmations (a short-lived, single-use
--      token a passkey check gives, which a password re-prompt accepts in
--      place of the password). RLS on with no policies, no grants: only the
--      service role (auth-session) and the SECURITY DEFINER functions below.
--   2. auth_passkey_confirm_take(secret, hash): true when the secret is a
--      live confirmation token of the very account whose password hash the
--      calling function holds (and of the signed-in caller, when the request
--      carries a session), spending it. Section 3 writes it into the live
--      definitions of the functions that re-prompt for the acting person's
--      own password (staff_require_superadmin: the Firm Admin's password for
--      a GST Manager level change; ai_api_key_admin: the Claude API key;
--      helper_captcha_key_actor: the Helper CAPTCHA key), next to the
--      password comparison, so a password still works exactly as before and
--      nothing else in them changes. Changing one's own password
--      (staff_set_password's current password) and the seller's login
--      (seller_require) keep the password only.
--   3. push_subscriptions (a browser's Web Push endpoint and keys, per
--      person and device class) and push_sent_log (what was sent, once a
--      day an item), RLS on with no policies: only the Edge Function
--      push-notify (service role) reaches them.
--   4. push_due_items(): what each subscribed staff member should hear about
--      now and has not heard today (service role only).
--   5. pg_cron job push-notify-due, every 15 minutes, calls push-notify's
--      send with the x-gst-cron secret.
--
-- Tenant-neutral: no firm, address or row id. Idempotent: safe to run twice.

SET lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.auth_sessions') IS NULL OR to_regprocedure('public.gst_session_user_id()') IS NULL
     OR to_regprocedure('public.gst_internal_call()') IS NULL THEN
    RAISE EXCEPTION 'Run 20261206100000_login_security.sql and 20261217100000_trusted_identity.sql first.';
  END IF;
  IF to_regprocedure('public.gst_user_can(uuid, text, uuid)') IS NULL OR to_regclass('public.approval_requests') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql and 20261217120000_approvals.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Passkeys
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.auth_passkeys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_kind       text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id         uuid NOT NULL,
  display_name    text,
  credential_id   text NOT NULL,
  public_key      text NOT NULL,
  sign_count      bigint NOT NULL DEFAULT 0,
  transports      text[] NOT NULL DEFAULT '{}',
  rp_id           text NOT NULL,
  device_label    text,
  device_class    text NOT NULL DEFAULT 'desktop' CHECK (device_class IN ('desktop', 'phone')),
  device_hash     text,
  aaguid          text,
  backed_up       boolean NOT NULL DEFAULT false,
  user_agent      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  revoked_by_name text
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_passkeys_credential_uq ON public.auth_passkeys (credential_id);
CREATE INDEX IF NOT EXISTS auth_passkeys_user ON public.auth_passkeys (user_kind, user_id) WHERE revoked_at IS NULL;
COMMENT ON TABLE public.auth_passkeys IS
  'Face ID / fingerprint passkeys (WebAuthn, 20261220060000): the public key only. Written only by the Edge Function auth-session (service role). Unlocks the idle lock and confirms password re-prompts; never signs anyone in.';

CREATE TABLE IF NOT EXISTS public.auth_passkey_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge   text NOT NULL,
  user_kind   text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id     uuid NOT NULL,
  session_id  uuid NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('register', 'unlock', 'confirm')),
  rp_id       text NOT NULL,
  origin      text NOT NULL,
  device_hash text,
  label       text,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_passkey_challenges_session ON public.auth_passkey_challenges (session_id, purpose, created_at DESC);
COMMENT ON TABLE public.auth_passkey_challenges IS
  'One-time WebAuthn challenges handed out by auth-session (5 minutes, spent once). Service role only.';

CREATE TABLE IF NOT EXISTS public.auth_passkey_confirmations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL,
  user_kind   text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id     uuid NOT NULL,
  session_id  uuid NOT NULL,
  passkey_id  uuid,
  purpose     text,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  used_by     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_passkey_confirmations_token_uq ON public.auth_passkey_confirmations (token_hash);
COMMENT ON TABLE public.auth_passkey_confirmations IS
  'A passkey check stands in for one password re-prompt: SHA-256 of a token valid 2 minutes, spent once by auth_passkey_confirm_take. Service role only.';

ALTER TABLE public.auth_passkeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_passkey_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_passkey_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_passkeys, public.auth_passkey_challenges, public.auth_passkey_confirmations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.auth_passkeys, public.auth_passkey_challenges, public.auth_passkey_confirmations TO service_role;

-- ---------------------------------------------------------------------------
-- 2. A confirmation token in place of the password
-- ---------------------------------------------------------------------------
-- p_secret: what the caller typed as the password; a confirmation token is
-- 'gstk-pk1.' followed by 64 hex characters. p_hash: the password hash the
-- calling function compares it with (the acting person's own). True only
-- when the token is live and unspent, its person's own password hash is
-- p_hash (so it stands for that very account and no other), and, when the
-- request carries a session, the session's person is that person. Spends it.
CREATE OR REPLACE FUNCTION public.auth_passkey_confirm_take(p_secret text, p_hash text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  c        public.auth_passkey_confirmations;
  v_own    text;
  v_caller uuid;
BEGIN
  IF p_secret IS NULL OR p_hash IS NULL OR p_secret !~ '^gstk-pk1\.[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  SELECT * INTO c FROM public.auth_passkey_confirmations
   WHERE token_hash = encode(extensions.digest(convert_to(substr(p_secret, 10), 'UTF8'), 'sha256'), 'hex')
     AND used_at IS NULL AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF c.user_kind = 'staff' THEN
    SELECT password INTO v_own FROM public.profiles WHERE user_id = c.user_id LIMIT 1;
  ELSE
    SELECT client_password INTO v_own FROM public.clients WHERE id = c.user_id LIMIT 1;
  END IF;
  IF v_own IS NULL OR v_own <> p_hash THEN
    RETURN false;
  END IF;
  -- The session the passkey was checked in must still be live.
  IF NOT EXISTS (SELECT 1 FROM public.auth_sessions s WHERE s.id = c.session_id AND s.ended_at IS NULL) THEN
    RETURN false;
  END IF;
  v_caller := public.gst_session_user_id();
  IF v_caller IS NOT NULL AND v_caller <> c.user_id THEN
    RETURN false;
  END IF;
  UPDATE public.auth_passkey_confirmations
     SET used_at = now(), used_by = left(coalesce(current_setting('request.method', true), 'sql') || ' ' ||
                                         coalesce(current_setting('request.path', true), ''), 200)
   WHERE id = c.id;
  INSERT INTO public.auth_login_activity (user_kind, user_id, event, session_id, detail)
  VALUES (c.user_kind, c.user_id, 'passkey_confirm_used', c.session_id, 'A password re-prompt was confirmed with a passkey');
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.auth_passkey_confirm_take(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_passkey_confirm_take(text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The password re-prompts accept a confirmation token as well. Written
--    into each function's live definition (as 20261219230500 section 5
--    does), so nothing else in them changes. Safe to run again: a function
--    already holding auth_passkey_confirm_take is skipped. A later migration
--    that re-creates one of them from its text must keep the call, or run
--    this section again.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_def text;
  v_new text;
  v_n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, p.provolatile
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.prokind = 'f'
       AND p.proname IN ('staff_require_superadmin', 'ai_api_key_admin', 'helper_captcha_key_actor')
  LOOP
    v_def := pg_get_functiondef(r.oid);
    IF v_def ~ 'auth_passkey_confirm_take' THEN
      CONTINUE;
    END IF;
    v_new := replace(v_def, 'crypt(p_password, v_hash) <> v_hash',
      '(crypt(p_password, v_hash) <> v_hash AND NOT public.auth_passkey_confirm_take(p_password, v_hash))');
    IF v_new = v_def THEN
      RAISE NOTICE 'passkey confirm: % holds no password comparison of the usual form, left as it is', r.sig;
      CONTINUE;
    END IF;
    EXECUTE v_new;
    -- Spending a token writes: the function may no longer be STABLE.
    IF r.provolatile <> 'v' THEN
      EXECUTE format('ALTER FUNCTION %s VOLATILE', r.sig);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'passkey confirm: % functions now accept a passkey confirmation', v_n;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Phone notifications (Web Push)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_kind    text NOT NULL CHECK (user_kind IN ('staff', 'client')),
  user_id      uuid NOT NULL,
  endpoint     text NOT NULL CHECK (endpoint ~ '^https://' AND length(endpoint) <= 2048),
  p256dh       text NOT NULL,
  auth_key     text NOT NULL,
  device_class text NOT NULL DEFAULT 'phone' CHECK (device_class IN ('desktop', 'phone')),
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_ok_at   timestamptz,
  failures     int NOT NULL DEFAULT 0,
  last_error   text
);
CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_uq ON public.push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON public.push_subscriptions (user_kind, user_id);
COMMENT ON TABLE public.push_subscriptions IS
  'A browser''s Web Push subscription (20261220060000), written only by the Edge Function push-notify for the signed-in person. Service role only.';

CREATE TABLE IF NOT EXISTS public.push_sent_log (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id   uuid NOT NULL,
  item_key  text NOT NULL,
  sent_on   date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  title     text,
  url       text,
  devices   int NOT NULL DEFAULT 0,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS push_sent_log_once_a_day ON public.push_sent_log (user_id, item_key, sent_on);
COMMENT ON TABLE public.push_sent_log IS
  'Each phone notification sent: one item, one person, once a day (IST). Written by push-notify. Service role only.';

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_sent_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions, public.push_sent_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.push_subscriptions, public.push_sent_log TO service_role;

-- What each subscribed staff member should hear about now and has not heard
-- today: notices assigned to them, open, due within 2 days or overdue;
-- approvals waiting on them (the approval engine's requests and the screens'
-- own waiting items, decided by a duty they hold, not asked by themselves);
-- annual return workings returned to them for changes. Titles name the
-- client and the form, never a figure or a GSTIN.
CREATE OR REPLACE FUNCTION public.push_due_items(p_limit int DEFAULT 500)
RETURNS TABLE (user_id uuid, item_key text, title text, body text, url text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  RETURN QUERY
  WITH subs AS (
    SELECT DISTINCT s.user_id AS uid FROM public.push_subscriptions s
     WHERE s.user_kind = 'staff' AND s.failures < 10
  ), items AS (
    -- Notices
    SELECT f.assign_to_user_id AS uid, 'notice:' || f.id::text AS k,
           CASE WHEN f.is_overdue THEN 'Notice overdue' WHEN f.days_to_due = 0 THEN 'Notice due today'
                WHEN f.days_to_due = 1 THEN 'Notice due tomorrow' ELSE 'Notice due in ' || f.days_to_due || ' days' END AS t,
           coalesce(nullif(f.form_label, ''), nullif(f.form_code, ''), 'Notice') || ' · ' || coalesce(f.client_name, 'client') AS b,
           '/notices/' || f.id::text AS u
      FROM public.notice_facts f
      JOIN subs ON subs.uid = f.assign_to_user_id
     WHERE f.is_open AND (f.is_overdue OR f.days_to_due BETWEEN 0 AND 2)
    UNION ALL
    -- Approval requests (the engine)
    SELECT subs.uid, 'approval:' || r.id::text,
           'Approval waiting for you',
           coalesce(nullif(r.payload ->> '_title', ''), a.label) || coalesce(' · ' || c.name, ''),
           '/approvals'
      FROM public.approval_requests r
      JOIN public.approval_actions a ON a.key = r.action
      LEFT JOIN public.clients c ON c.id = r.client_id
      CROSS JOIN subs
     WHERE r.status = 'pending'
       AND r.requested_by IS DISTINCT FROM subs.uid
       AND (public.gst_user_can(subs.uid, a.duty, r.client_id)
            OR EXISTS (SELECT 1 FROM public.approval_routes rt
                        WHERE rt.module = a.module AND rt.step <= GREATEST(r.step, 1)
                          AND public.gst_user_can(subs.uid, rt.approver_duty, r.client_id)))
    UNION ALL
    -- The screens' own waiting items (a new client to approve, ...)
    SELECT subs.uid, 'approval-item:' || i.action || ':' || coalesce(i.ref_id::text, ''),
           'Approval waiting for you',
           coalesce(i.title, a.label),
           coalesce(nullif(i.link, ''), '/approvals')
      FROM public.approval__existing_items() i
      JOIN public.approval_actions a ON a.key = i.action
      CROSS JOIN subs
     WHERE i.requested_by IS DISTINCT FROM subs.uid
       AND public.gst_user_can(subs.uid, a.duty, i.client_id)
    UNION ALL
    -- Annual return workings returned for changes
    SELECT x.target, 'annual-returned:' || p.client_id::text || ':' || p.financial_year || ':' || p.returned_at::text,
           'Annual return returned to you',
           'GSTR-9 / 9C FY ' || p.financial_year || coalesce(' · ' || c.name, '') || coalesce(' · from ' || p.returned_by_name, ''),
           '/annual-return?client=' || p.client_id::text
      FROM public.annual_return_periods p
      CROSS JOIN LATERAL (SELECT CASE WHEN p.returned_to = 'verifier' THEN coalesce(p.verifier_id, p.returned_to_user_id)
                                      ELSE coalesce(p.preparer_id, p.returned_to_user_id) END AS target) x
      JOIN subs ON subs.uid = x.target
      LEFT JOIN public.clients c ON c.id = p.client_id
     WHERE p.returned_at IS NOT NULL
  )
  SELECT i.uid, i.k, i.t, i.b, i.u
    FROM items i
   WHERE i.uid IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.push_sent_log l
                      WHERE l.user_id = i.uid AND l.item_key = i.k AND l.sent_on = v_today)
   LIMIT GREATEST(coalesce(p_limit, 500), 1);
END;
$function$;
REVOKE ALL ON FUNCTION public.push_due_items(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_due_items(int) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Every 15 minutes: push-notify send (x-gst-cron, 20261217100000 §7)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'No pg_cron here: push-notify-due skipped.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'push-notify-due') THEN
    RETURN;
  END IF;
  PERFORM cron.schedule('push-notify-due', '7-59/15 * * * *', $call$
  select net.http_post(
    url := public.tenant_supabase_url() || '/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'gst_cron_anon_key'), ''),
      'x-gst-cron', public.gst_cron_secret()
    ),
    body := '{"action":"send"}'::jsonb,
    timeout_milliseconds := 30000
  );
$call$);
END $$;

-- Checks (read-only):
--   SELECT count(*) FROM public.auth_passkeys WHERE revoked_at IS NULL;
--   SELECT p.proname FROM pg_proc p WHERE p.prosrc LIKE '%auth_passkey_confirm_take%';
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'push-notify-due';
--   SELECT * FROM public.push_due_items(20);   -- as the service role

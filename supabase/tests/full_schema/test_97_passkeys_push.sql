-- Passkeys and phone notifications (20261220060000): a confirmation token
-- stands in for the person's own password in the re-prompting functions, only
-- for that person, once, while live; the private tables are not readable;
-- push_due_items lists what a subscribed person should hear, once a day.
BEGIN;
UPDATE public.profiles SET password = extensions.crypt('Pass-fa-123', extensions.gen_salt('bf')) WHERE user_id = t.id('fa');
UPDATE public.profiles SET password = extensions.crypt('Pass-gm-123', extensions.gen_salt('bf')) WHERE user_id = t.id('gm');

-- 1. Private tables
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT * FROM public.auth_passkeys$$, 'passkeys not readable', '42501');
SELECT t.refused($$SELECT * FROM public.auth_passkey_confirmations$$, 'confirmations not readable', '42501');
SELECT t.refused($$SELECT * FROM public.push_subscriptions$$, 'subscriptions not readable', '42501');
SELECT t.refused($$SELECT public.push_due_items(10)$$, 'push_due_items is the service role''s', '42501');
SELECT t.refused($$SELECT public.auth_passkey_confirm_take('x', 'y')$$, 'take is not callable', '42501');
RESET ROLE;

-- 2. The re-prompting functions hold the call
SELECT t.ok((SELECT bool_and(prosrc LIKE '%auth_passkey_confirm_take%') FROM pg_proc
              WHERE pronamespace = 'public'::regnamespace AND proname IN ('staff_require_superadmin', 'ai_api_key_admin', 'helper_captcha_key_actor')),
            'the three re-prompts accept a confirmation');
SELECT t.eq((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('staff_require_superadmin', 'ai_api_key_admin', 'helper_captcha_key_actor') AND provolatile <> 'v'), 0::bigint,
            'and are volatile (spending writes)');

-- 3. Tokens: fa's (live), fa's expired, gm's
INSERT INTO public.auth_passkey_confirmations (token_hash, user_kind, user_id, session_id, expires_at) VALUES
  (encode(extensions.digest(repeat('a', 64), 'sha256'), 'hex'), 'staff', t.id('fa'), t.id('s_fa'), now() + interval '2 minutes'),
  (encode(extensions.digest(repeat('b', 64), 'sha256'), 'hex'), 'staff', t.id('fa'), t.id('s_fa'), now() - interval '1 second'),
  (encode(extensions.digest(repeat('c', 64), 'sha256'), 'hex'), 'staff', t.id('gm'), t.id('s_gm'), now() + interval '2 minutes'),
  (encode(extensions.digest(repeat('d', 64), 'sha256'), 'hex'), 'staff', t.id('fa'), t.id('s_fa'), now() + interval '2 minutes');

-- the Helper CAPTCHA key: fa holds the duty; the password still works
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'wrong')$$, 'wrong password still refused');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'gstk-pk1.' || repeat('b', 64))$$, 'an expired token refused');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'gstk-pk1.' || repeat('c', 64))$$, 'another person''s token refused');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'gstk-pk1.' || repeat('e', 64))$$, 'an unknown token refused');
SELECT t.eq(public.helper_captcha_key_save('svc', 'KEY-12345678', 'gstk-pk1.' || repeat('a', 64))->>'masked', 'KE…5678', 'fa''s own live token saves');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-87654321', 'gstk-pk1.' || repeat('a', 64))$$, 'a token works once');
SELECT t.eq(public.helper_captcha_key_save('svc', 'KEY-87654321', 'Pass-fa-123')->>'masked', 'KE…4321', 'the password works as before');
RESET ROLE;
SELECT t.ok((SELECT used_at IS NOT NULL FROM public.auth_passkey_confirmations WHERE token_hash = encode(extensions.digest(repeat('a', 64), 'sha256'), 'hex')), 'the token is spent');
SELECT t.ok(EXISTS (SELECT 1 FROM public.auth_login_activity WHERE event = 'passkey_confirm_used' AND user_id = t.id('fa')), 'its use is logged');

-- staff_require_superadmin (called inside the level functions, so run here as their owner):
-- fa's token in gm's session is refused; in fa's session it passes, once
SELECT t.req(t.as_session('gm'));
SELECT t.refused($$SELECT public.staff_require_superadmin(t.id('fa'), 'gstk-pk1.' || repeat('d', 64))$$, 'fa''s token in gm''s session refused', '28P01');
SELECT t.req(t.as_session('fa'));
SELECT t.passes($$SELECT public.staff_require_superadmin(t.id('fa'), 'gstk-pk1.' || repeat('d', 64))$$, 'fa''s token passes the Firm Admin check');
SELECT t.refused($$SELECT public.staff_require_superadmin(t.id('fa'), 'gstk-pk1.' || repeat('d', 64))$$, 'and only once', '28P01');
SELECT t.passes($$SELECT public.staff_require_superadmin(t.id('fa'), 'Pass-fa-123')$$, 'the Firm Admin password still passes');

-- 4. push_due_items: an approval request waiting on fa, once a day
INSERT INTO public.push_subscriptions (user_kind, user_id, endpoint, p256dh, auth_key)
VALUES ('staff', t.id('fa'), 'https://push.example.net/x', repeat('A', 87), repeat('B', 22));
SET LOCAL ROLE service_role;
SELECT t.passes($$SELECT * FROM public.push_due_items(50)$$, 'push_due_items runs');
RESET ROLE;
INSERT INTO public.push_sent_log (user_id, item_key) VALUES (t.id('fa'), 'probe');
SELECT t.refused($$INSERT INTO public.push_sent_log (user_id, item_key) VALUES (t.id('fa'), 'probe')$$, 'one send an item a day', '23505');

ROLLBACK;

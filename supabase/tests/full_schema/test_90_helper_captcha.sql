-- GST Keeper Helper CAPTCHA key (20261218100000): saved and removed only by a
-- person holding helper_captcha_key_manage, with their own password; read only
-- by a paired PC (x-gst-device), never by a session; never readable as a table.
BEGIN;
UPDATE public.profiles SET password = extensions.crypt('Pass-fa-123', extensions.gen_salt('bf')) WHERE user_id = t.id('fa');
UPDATE public.profiles SET password = extensions.crypt('Pass-gm-123', extensions.gen_salt('bf')) WHERE user_id = t.id('gm');

-- the duty is the Firm Admin's on day one
SELECT t.eq((SELECT count(*) FROM public.gst_level_duties WHERE duty = 'helper_captcha_key_manage' AND level = 'firm_admin'), 1::bigint, 'Firm Admin holds the duty');
SELECT t.eq((SELECT count(*) FROM public.gst_level_duties WHERE duty = 'helper_captcha_key_manage' AND level <> 'firm_admin'), 0::bigint, 'nobody else on day one');

-- the device read with nothing saved
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;
SELECT t.eq(public.helper_captcha_key_for_device(), NULL::jsonb, 'no key saved: the PC reads nothing');
RESET ROLE;

-- GST Manager and employee may not save
SELECT t.req(t.as_session('gm'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'Pass-gm-123')$$, 'GST Manager without the duty cannot save', '42501');
SELECT t.refused($$SELECT public.helper_captcha_key_status()$$, 'GST Manager without the duty sees no status', '42501');
RESET ROLE;
SELECT t.req(t.as_session('emp'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'x')$$, 'employee cannot save', '42501');
RESET ROLE;

-- Firm Admin: wrong password, bad key, then a good save
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'KEY-12345678', 'wrong')$$, 'wrong password refused');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'short', 'Pass-fa-123')$$, 'too short a key refused', '23514');
SELECT t.refused($$SELECT public.helper_captcha_key_save('svc', 'has space 123', 'Pass-fa-123')$$, 'a key with spaces refused', '23514');
SELECT t.eq(public.helper_captcha_key_save('svc', 'KEY-12345678', 'Pass-fa-123')->>'masked', 'KE…5678', 'saved, shown masked');
SELECT t.eq(public.helper_captcha_key_status()->>'provider', 'svc', 'status names the service');
SELECT t.ok(public.helper_captcha_key_status()::text NOT LIKE '%KEY-12345678%', 'status never carries the key');
SELECT t.refused($$SELECT * FROM public.helper_captcha_key$$, 'table not readable', '42501');
SELECT t.refused($$SELECT * FROM public.helper_captcha_key_log$$, 'log not readable', '42501');
-- a session may not read it as a device
SELECT t.refused($$SELECT public.helper_captcha_key_for_device()$$, 'a signed-in session reads no key', '42501');
RESET ROLE;

-- the paired PC reads it, and the read is logged
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;
SELECT t.eq(public.helper_captcha_key_for_device()->>'key', 'KEY-12345678', 'paired PC reads the key');
RESET ROLE;
SELECT t.eq((SELECT count(*) FROM public.helper_captcha_key_log WHERE action = 'device_read' AND device_id = t.id('dev')), 1::bigint, 'device read logged');
-- a revoked or unknown PC reads nothing
SELECT t.req(t.as_device('devx'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_for_device()$$, 'revoked PC refused', '42501');
RESET ROLE;
SELECT t.req(jsonb_build_object('x-gst-device', repeat('z', 64)));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_for_device()$$, 'unknown PC refused', '42501');
RESET ROLE;

-- saving again keeps one Vault secret; removing empties it
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT public.helper_captcha_key_save(NULL, 'KEY-ABCDEFGH', 'Pass-fa-123');
RESET ROLE;
SELECT t.eq((SELECT count(*) FROM vault.secrets WHERE name = 'gst_keeper_helper_captcha_key'), 1::bigint, 'one Vault secret');
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT t.refused($$SELECT public.helper_captcha_key_remove('wrong')$$, 'remove needs the password');
SELECT t.eq(public.helper_captcha_key_remove('Pass-fa-123')->>'saved', 'false', 'removed');
RESET ROLE;
SELECT t.eq((SELECT secret FROM vault.secrets WHERE name = 'gst_keeper_helper_captcha_key'), '', 'no copy left in Vault');
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;
SELECT t.eq(public.helper_captcha_key_for_device(), NULL::jsonb, 'after removal the PC reads nothing');
RESET ROLE;
ROLLBACK;

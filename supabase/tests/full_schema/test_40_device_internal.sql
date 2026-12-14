-- A paired device acts as the staff member who paired it; a revoked one is nobody.
-- The service role and the database itself are trusted.
BEGIN;
INSERT INTO public.client_portal_secrets (client_id, gst_password) VALUES (t.id('cla'), 'portal-secret-a')
ON CONFLICT (client_id) DO UPDATE SET gst_password = excluded.gst_password;
SELECT t.req(t.as_device('dev'));
SET LOCAL ROLE anon;
SELECT t.eq(public.gst_session_user_id(), t.id('emp'), 'device acts as the person who paired it');
SELECT t.eq(public.gst_session_staff_level(), 'employee', 'as an employee');
SELECT t.eq(public.gst_actor(t.id('fa')), t.id('emp'), 'a device cannot name another actor');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 2::bigint, 'device reads clients');
SELECT t.eq(public.extension_portal_password(t.tok('dev'), t.id('cla')), 'portal-secret-a', 'device reads a portal password');
SELECT t.refused(format($$SELECT public.extension_portal_password(%L, %L)$$, t.tok('devx'), t.id('cla')), 'revoked key reads no password', '42501');
SELECT t.refused(format($$SELECT public.extension_portal_password(%L, %L)$$, repeat('z', 40), t.id('cla')), 'unknown key reads no password', '42501');
-- revoked device
SELECT t.req(t.as_device('devx'));
SELECT t.eq(public.gst_session_user_id(), NULL::uuid, 'revoked device is nobody');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 0::bigint, 'revoked device reads nothing');
-- a short or unknown key
SELECT t.req('{"x-gst-device":"short"}'::jsonb);
SELECT t.eq(public.gst_session_user_id(), NULL::uuid, 'short key is nobody');
-- the pairing person signed out everywhere after pairing: the device stops
RESET ROLE;
UPDATE public.profiles SET sessions_ended_at = now() + interval '1 second' WHERE user_id = t.id('emp');
SET LOCAL ROLE anon;
SELECT t.req(t.as_device('dev'));
SELECT t.eq(public.gst_session_user_id(), NULL::uuid, 'device of a person signed out everywhere is nobody');
RESET ROLE;
UPDATE public.profiles SET sessions_ended_at = NULL WHERE user_id = t.id('emp');
-- a session header wins over a device header
SET LOCAL ROLE anon;
SELECT t.req(t.as_session('gm') || t.as_device('dev'));
SELECT t.eq(public.gst_session_user_id(), t.id('gm'), 'session before device');
RESET ROLE;

-- internal: service role claims, with an actor header it is believed
SELECT t.req(jsonb_build_object('x-gst-actor', t.id('gm')), 'service_role');
SET LOCAL ROLE service_role;
SELECT t.ok(public.gst_internal_call(), 'service role internal');
SELECT t.eq(public.gst_verified_actor(), t.id('gm'), 'service role may name the actor');
SELECT t.eq(public.gst_actor(t.id('fa')), t.id('fa'), 'service role may pass p_actor_id');
SELECT t.ok(t.n('SELECT id FROM public.clients') >= 2, 'service role reads');
RESET ROLE;
SELECT t.ok(public.gst_cron_check((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'gst_cron_secret')), 'cron secret checks');
SELECT t.ok(NOT public.gst_cron_check(repeat('0', 64)), 'a wrong cron secret fails');
-- the anon role with an anon claim and an actor header is not internal
SELECT t.req(jsonb_build_object('x-gst-actor', t.id('gm')), 'anon');
SET LOCAL ROLE anon;
SELECT t.eq(public.gst_verified_actor(), NULL::uuid, 'anon cannot name the actor');
ROLLBACK;

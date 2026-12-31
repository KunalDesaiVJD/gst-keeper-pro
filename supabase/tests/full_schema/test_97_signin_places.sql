-- How many computers one person may be signed in on (20261231170000).
BEGIN;
CREATE FUNCTION t.open(p_who text, p_cls text, p_tok text) RETURNS uuid LANGUAGE sql AS $$
  SELECT session_id FROM public.auth_session_open('staff', t.id(p_who), p_who, p_cls, encode(extensions.digest(t.tok(p_tok), 'sha256'), 'hex'), '10.0.0.1', 'ua') $$;
CREATE FUNCTION t.live(p_who text, p_cls text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.auth_sessions WHERE user_id = t.id(p_who) AND device_class = p_cls AND ended_at IS NULL $$;
CREATE FUNCTION t.seen(p_tok text, p_ago interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.auth_sessions SET last_seen_at = now() - p_ago WHERE token_hash = encode(extensions.digest(t.tok(p_tok), 'sha256'), 'hex') $$;
CREATE FUNCTION t.is_live(p_tok text) RETURNS boolean LANGUAGE sql AS $$
  SELECT ended_at IS NULL FROM public.auth_sessions WHERE token_hash = encode(extensions.digest(t.tok(p_tok), 'sha256'), 'hex') $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA t TO anon;

-- Everyone else: one computer, one phone, as before.
SELECT t.open('emp', 'phone', 'e_ph');
SELECT t.open('emp', 'desktop', 'e_pc2');
SELECT t.eq(t.live('emp', 'desktop'), 1::bigint, 'one computer by default');
SELECT t.ok(NOT t.is_live('emp') AND t.is_live('e_pc2') AND t.is_live('e_ph'), 'the older computer ended, the phone stays');

-- Only by the duty; 1 to 5.
SELECT t.req(t.as_session('gm'));
SET LOCAL ROLE anon;
SELECT t.refused(format('SELECT public.auth_set_signin_places(%L, %L, 3)', t.tok('gm'), t.id('emp')), 'a GST Manager without the duty', '42501');
SELECT t.refused('SELECT * FROM public.auth_session_places', 'the limits are private', '42501');
SELECT t.refused(format('SELECT public.auth_session_open(''staff'', %L, ''x'', ''desktop'', ''h'', NULL, NULL)', t.id('fa')), 'the public key opens no session', '42501');
SELECT t.req(t.as_session('fa'));
SELECT t.refused(format('SELECT public.auth_set_signin_places(%L, %L, 6)', t.tok('fa'), t.id('fa')), 'six computers', 'P0001');
SELECT t.eq(public.auth_set_signin_places(t.tok('fa'), t.id('fa'), 3), 0, 'raising ends nobody');
RESET ROLE;
SELECT t.ok(t.is_live('fa'), 'the live sign-in stays');

-- Three computers together; the fourth ends the one seen longest ago; the phone is apart.
SELECT t.open('fa', 'phone', 'f_ph');
SELECT t.open('fa', 'desktop', 'f2');
SELECT t.open('fa', 'desktop', 'f3');
SELECT t.eq(t.live('fa', 'desktop'), 3::bigint, 'three computers');
SELECT t.seen('fa', '1 minute'), t.seen('f2', '3 hours'), t.seen('f3', '2 minutes');
SELECT t.open('fa', 'desktop', 'f4');
SELECT t.eq(t.live('fa', 'desktop'), 3::bigint, 'still three');
SELECT t.ok(NOT t.is_live('f2') AND t.is_live('fa') AND t.is_live('f3') AND t.is_live('f4') AND t.is_live('f_ph'), 'the one seen longest ago ended');
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT t.ok((SELECT o.live_computers = 3 AND o.max_computers = 3 AND o.live_sessions = 4 FROM public.auth_security_overview(t.tok('fa')) o WHERE o.user_id = t.id('fa')), 'overview counts');
SELECT t.ok((SELECT o.live_computers = 1 AND o.max_computers = 1 FROM public.auth_security_overview(t.tok('fa')) o WHERE o.user_id = t.id('emp')), 'overview, no exception');
-- Each of the three acts as the person; lowering keeps the sign-in doing it.
SELECT t.eq(public.auth_set_signin_places(t.tok('fa'), t.id('fa'), 1), 2, 'lowering ends the other two');
RESET ROLE;
SELECT t.ok(t.is_live('fa') AND t.is_live('f_ph') AND NOT t.is_live('f3') AND NOT t.is_live('f4'), 'its own sign-in and the phone stay');
SELECT t.eq((SELECT count(*) FROM public.auth_login_activity WHERE user_id = t.id('fa') AND event = 'setting_changed'), 2::bigint, 'both changes logged');

-- The same browser signing in again and again replaces only itself (20261231180000).
SELECT t.req(t.as_session('fa'));
SET LOCAL ROLE anon;
SELECT public.auth_set_signin_places(t.tok('fa'), t.id('fa'), 3);
RESET ROLE;
CREATE FUNCTION t.open_on(p_tok text, p_dev text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT ended FROM public.auth_session_open('staff', t.id('fa'), 'fa', 'desktop', encode(extensions.digest(t.tok(p_tok), 'sha256'), 'hex'), NULL, 'ua', p_dev) $$;
SELECT t.open_on('g1', 'chrome');
SELECT t.seen('fa', '1 minute'), t.seen('g1', '0');
SELECT t.open_on('g2', 'chrome');
SELECT t.open_on('g3', 'chrome');
SELECT t.open_on('g4', 'chrome');
SELECT t.ok(t.is_live('fa') AND t.is_live('g4') AND NOT t.is_live('g1') AND NOT t.is_live('g2') AND NOT t.is_live('g3'), 'repeats use one place');
SELECT t.open_on('h1', 'edge');
SELECT t.eq(t.live('fa', 'desktop'), 3::bigint, 'another browser takes the third place');
SELECT t.open_on('h2', 'edge');
SELECT t.ok(t.is_live('fa') AND t.is_live('g4') AND t.is_live('h2') AND NOT t.is_live('h1'), 'a full house: a repeat still ends only itself');
ROLLBACK;

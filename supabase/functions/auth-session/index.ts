// auth-session: every sign-in to the app (6 Dec 2026, migration
// 20261206100000_login_security.sql; read docs/LOGIN_SECURITY.md).
//
// Request (POST, JSON) { action, ... }:
//   login   { identifier, password, deviceId? }  the password (authenticate_staff /
//           authenticate_client, unchanged); then the authenticator code is
//           asked ({ step: 'totp' }), or set up the first time ({ step:
//           'enroll', secret, otpauthUri }); a first sign-in still changes
//           its password first ({ step: 'first_login' }); a client without
//           the authenticator setting is signed in at once ({ step: 'done' })
//   verify  { challenge, code, deviceId?, trustDevice? }  the 6-digit code:
//           opens the session; with trustDevice the device is trusted 30 days
// Trusted devices (20261206130000): a device whose id passed the code in the
// last 30 days skips it (step 'done' straight after the password); the
// seller's login never does (auth_trust_allowed). The answers 'totp' and
// 'enroll' carry canTrust, so the page offers "Trust this device" only then.
//   unlock  { sessionToken, password } the idle lock (5 wrong = signed out)
//   lock    { sessionToken }           records that the screen locked
//   logout  { sessionToken }           ends the session
// One live session per person: a new one ends the old (the old browser hears
// it within a minute). Each step is logged with the caller's IP address and
// browser in auth_login_activity. No Supabase JWT (custom sign-in): the
// function holds the service role and checks everything itself.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { driftOf, matchStep, newSecret, otpauthUri } from './totp.ts';

export const VERSION = 'auth-session 1.1.0';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-gst-session',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const MAX_BODY = 4096;
const CHALLENGE_MINUTES = 10;
const MAX_CODE_TRIES = 5;
const MAX_UNLOCK_TRIES = 5;
const FAIL_WINDOW_MIN = 15;
const MAX_FAILS_PER_IP = 20;
const MAX_FAILS_PER_ID = 8;
const IP_ALERT_OVER = 3;
const ISSUER = Deno.env.get('AUTH_TOTP_ISSUER') || 'GST Keeper';
const FIRST_STAFF_PASSWORD = '2026';

type Kind = 'staff' | 'client';
type Who = { kind: Kind; id: string; firstName: string; email: string; role: string; userId: string };

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);

/** The browser's device id (64 hex), as stored: its SHA-256. Anything else: no device. */
async function deviceHash(id: string): Promise<string | null> {
  return /^[0-9a-f]{64}$/.test(id) ? await sha256(id) : null;
}

function callerIp(req: Request): string | null {
  const xff = req.headers.get('x-forwarded-for');
  const ip = (xff ? xff.split(',')[0] : '') || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || '';
  return ip.trim().slice(0, 64) || null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const answer = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (req.method !== 'POST') return answer(405, { error: 'POST only' });

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return answer(413, { error: 'The request is too large.' });
    body = JSON.parse(raw || '{}');
  } catch {
    return answer(400, { error: 'The request could not be read.' });
  }
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
  const ip = callerIp(req);
  const ua = (req.headers.get('user-agent') || '').slice(0, 400) || null;

  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false, autoRefreshToken: false } });

  const log = (e: { kind?: Kind | null; id?: string | null; identifier?: string | null; name?: string | null; event: string; session?: string | null; detail?: string | null }) =>
    sb.from('auth_login_activity').insert({
      user_kind: e.kind ?? null, user_id: e.id ?? null, identifier: e.identifier ?? null, display_name: e.name ?? null,
      event: e.event, ip, user_agent: ua, session_id: e.session ?? null, detail: e.detail ?? null,
    }).then(({ error }) => { if (error) console.error('activity log', error.message); });

  try {
    switch (str('action')) {
      case 'login': return await login(sb, str('identifier').trim(), str('password'), await deviceHash(str('deviceId')), ip, ua, log, answer);
      case 'verify': return await verify(sb, str('challenge'), str('code').replace(/\s/g, ''), await deviceHash(str('deviceId')),
        body.trustDevice === true, ip, ua, log, answer);
      case 'unlock': return await unlock(sb, str('sessionToken'), str('password'), log, answer);
      case 'lock': {
        const s = await liveSession(sb, str('sessionToken'));
        if (s) await log({ kind: s.user_kind, id: s.user_id, name: s.display_name, event: 'idle_lock', session: s.id });
        return answer(200, { ok: true });
      }
      case 'logout': {
        const s = await liveSession(sb, str('sessionToken'));
        if (s) {
          await sb.from('auth_sessions').update({ ended_at: new Date().toISOString(), ended_reason: 'logout' }).eq('id', s.id).is('ended_at', null);
          await log({ kind: s.user_kind, id: s.user_id, name: s.display_name, event: 'logout', session: s.id });
        }
        return answer(200, { ok: true });
      }
      default: return answer(400, { error: 'Unknown action.' });
    }
  } catch (e) {
    console.error(VERSION, e instanceof Error ? e.message : String(e));
    return answer(500, { error: 'Sign-in failed on the server. Try again in a moment.' });
  }
});

type Log = (e: { kind?: Kind | null; id?: string | null; identifier?: string | null; name?: string | null; event: string; session?: string | null; detail?: string | null }) => Promise<void>;
type Answer = (status: number, body: Record<string, unknown>) => Response;
type SessionRow = { id: string; user_kind: Kind; user_id: string; display_name: string | null; ended_at: string | null; created_at: string; unlock_failures: number };

async function liveSession(sb: SupabaseClient, token: string): Promise<SessionRow | null> {
  if (!token || token.length < 32) return null;
  // auth_session_of also ends a session an administrator ended (profiles.sessions_ended_at).
  const { data } = await sb.rpc('auth_session_of', { p_token: token });
  const s = data as SessionRow | null;
  return s && s.id && !s.ended_at ? s : null;
}

async function recentFails(sb: SupabaseClient, col: 'ip' | 'identifier', value: string | null): Promise<number> {
  if (!value) return 0;
  const since = new Date(Date.now() - FAIL_WINDOW_MIN * 60_000).toISOString();
  let q = sb.from('auth_login_activity').select('id', { count: 'exact', head: true })
    .in('event', ['login_failed', 'totp_failed']).gte('at', since);
  q = col === 'ip' ? q.eq('ip', value) : q.ilike('identifier', value);
  const { count } = await q;
  return count ?? 0;
}

async function passwordWho(sb: SupabaseClient, identifier: string, password: string): Promise<{ who: Who; firstLogin: boolean } | null> {
  const { data: staff } = await sb.rpc('authenticate_staff', { identifier, pass: password });
  const s = Array.isArray(staff) ? staff[0] : null;
  if (s) {
    return {
      who: { kind: 'staff', id: s.user_id, firstName: s.first_name, email: s.email || '', role: s.role, userId: s.first_name },
      firstLogin: !!s.is_first_login && password === FIRST_STAFF_PASSWORD,
    };
  }
  if (identifier.includes('@')) return null;
  const { data: client } = await sb.rpc('authenticate_client', { identifier, pass: password });
  const c = Array.isArray(client) ? client[0] : null;
  if (c) {
    return {
      who: { kind: 'client', id: c.client_id, firstName: c.client_name, email: c.client_email || '', role: 'client', userId: c.gstin },
      firstLogin: !!c.is_first_login && password === c.gstin,
    };
  }
  return null;
}

async function login(sb: SupabaseClient, identifier: string, password: string, device: string | null, ip: string | null, ua: string | null, log: Log, answer: Answer) {
  if (!identifier || !password) return answer(400, { error: 'Enter your User ID and password.' });
  const idKey = identifier.slice(0, 120);
  if (await recentFails(sb, 'ip', ip) >= MAX_FAILS_PER_IP || await recentFails(sb, 'identifier', idKey) >= MAX_FAILS_PER_ID) {
    await log({ identifier: idKey, event: 'login_blocked', detail: `Too many failed attempts in ${FAIL_WINDOW_MIN} minutes` });
    return answer(429, { error: `Too many failed attempts. Wait ${FAIL_WINDOW_MIN} minutes and try again.` });
  }
  const found = await passwordWho(sb, identifier, password);
  if (!found) {
    await log({ identifier: idKey, event: 'login_failed' });
    return answer(401, { error: 'Invalid credentials. Please check your User ID and password.' });
  }
  const { who, firstLogin } = found;
  if (firstLogin) {
    await log({ kind: who.kind, id: who.id, identifier: idKey, name: who.firstName, event: 'first_login' });
    return answer(200, { step: 'first_login', kind: who.kind, userId: who.id, firstName: who.firstName });
  }

  let needsCode = who.kind === 'staff';
  if (!needsCode) {
    const { data: set } = await sb.from('auth_security_settings').select('client_totp_required').eq('id', 1).maybeSingle();
    needsCode = !!set?.client_totp_required;
  }
  if (!needsCode) return await openSession(sb, who, ip, ua, log, answer);

  const { data: totp } = await sb.from('auth_totp').select('secret, enabled_at, pending_secret, pending_at')
    .eq('user_kind', who.kind).eq('user_id', who.id).maybeSingle();
  const enrolled = !!(totp?.secret && totp?.enabled_at);

  // A device trusted in the last 30 days (never the seller's login): no code.
  if (enrolled && device) {
    const { data: trusted, error: tErr } = await sb.rpc('auth_trusted_device_use',
      { p_user_kind: who.kind, p_user_id: who.id, p_device_hash: device, p_ip: ip });
    if (tErr) console.error('trusted device', tErr.message);
    if (trusted) {
      await log({ kind: who.kind, id: who.id, identifier: idKey, name: who.firstName, event: 'trusted_device_used' });
      return await openSession(sb, who, ip, ua, log, answer);
    }
  }
  const { data: canTrust } = await sb.rpc('auth_trust_allowed', { p_user_kind: who.kind, p_user_id: who.id });
  const token = randomToken();
  await sb.from('auth_login_challenges').insert({
    token_hash: await sha256(token), user_kind: who.kind, user_id: who.id, enrol: !enrolled,
    expires_at: new Date(Date.now() + CHALLENGE_MINUTES * 60_000).toISOString(), ip, user_agent: ua,
  });
  await log({ kind: who.kind, id: who.id, identifier: idKey, name: who.firstName, event: 'password_ok' });
  if (enrolled) return answer(200, { step: 'totp', challenge: token, firstName: who.firstName, canTrust: canTrust === true });

  // First time: one secret, kept until its first code is checked (a second try shows the same QR).
  let secret = totp?.pending_secret as string | undefined;
  if (!secret) {
    secret = newSecret();
    await sb.from('auth_totp').upsert({
      user_kind: who.kind, user_id: who.id, pending_secret: secret, pending_at: new Date().toISOString(),
      secret: null, enabled_at: null, last_step: null,
    }, { onConflict: 'user_kind,user_id' });
  }
  return answer(200, {
    step: 'enroll', challenge: token, firstName: who.firstName, secret, canTrust: canTrust === true,
    otpauthUri: otpauthUri(ISSUER, who.kind === 'client' ? who.userId : (who.email || who.firstName), secret),
  });
}

async function verify(sb: SupabaseClient, challenge: string, code: string, device: string | null, trustDevice: boolean, ip: string | null, ua: string | null, log: Log, answer: Answer) {
  if (!challenge || challenge.length < 32) return answer(400, { error: 'Sign in again.' });
  const { data: ch } = await sb.from('auth_login_challenges').select('*').eq('token_hash', await sha256(challenge)).maybeSingle();
  if (!ch || ch.used_at || new Date(ch.expires_at).getTime() < Date.now() || ch.attempts >= MAX_CODE_TRIES) {
    return answer(401, { error: 'This sign-in has expired. Enter your User ID and password again.', restart: true });
  }
  const who = await whoOf(sb, ch.user_kind, ch.user_id);
  if (!who) return answer(401, { error: 'Sign in again.', restart: true });

  const { data: totp } = await sb.from('auth_totp').select('secret, enabled_at, pending_secret, last_step')
    .eq('user_kind', ch.user_kind).eq('user_id', ch.user_id).maybeSingle();
  const secret = ch.enrol ? totp?.pending_secret : totp?.secret;
  const step = secret ? await matchStep(secret, code, Date.now(), ch.enrol ? null : (totp?.last_step ?? null)) : null;
  if (step === null) {
    const tries = ch.attempts + 1;
    await sb.from('auth_login_challenges').update({ attempts: tries }).eq('id', ch.id);
    // Why it failed, so the person is told what to fix: a phone clock that is
    // off (the code is right for a nearby time), or an entry in the app that is
    // not this account's (it matches no time near now).
    const drift = secret ? await driftOf(secret, code, Date.now()) : null;
    const minutes = drift === null ? 0 : Math.max(1, Math.round(Math.abs(drift) / 2));
    const why = !/^\d{6}$/.test(code) ? 'not six digits'
      : drift !== null ? `phone clock ${drift > 0 ? 'ahead' : 'behind'} about ${minutes} min`
      : 'matches no time near now';
    await log({ kind: who.kind, id: who.id, name: who.firstName, event: 'totp_failed', detail: `Try ${tries} of ${MAX_CODE_TRIES}: ${why}` });
    const left = MAX_CODE_TRIES - tries;
    const hint = drift !== null
      ? `The phone's clock is about ${minutes} minute${minutes === 1 ? '' : 's'} ${drift > 0 ? 'ahead' : 'behind'}. Turn on automatic date and time on the phone, then type the new code.`
      : ch.enrol
        ? 'The code is from a different entry in the app. Delete the old GST Keeper entries in the authenticator app, scan this QR code again (or type the key exactly, as Time based), and type the code of the new entry.'
        : 'Use the GST Keeper entry for this User ID in the authenticator app, and check that the phone\'s time is set automatically.';
    return answer(401, left > 0
      ? { error: `That code is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left. ${hint}` }
      : { error: `Too many wrong codes. Enter your User ID and password again. ${hint}`, restart: true });
  }
  // The challenge is spent before the session opens: a code works once.
  const { data: spent } = await sb.from('auth_login_challenges').update({ used_at: new Date().toISOString() })
    .eq('id', ch.id).is('used_at', null).select('id');
  if (!spent?.length) return answer(401, { error: 'Sign in again.', restart: true });

  if (ch.enrol) {
    await sb.from('auth_totp').update({ secret, enabled_at: new Date().toISOString(), pending_secret: null, pending_at: null, last_step: step })
      .eq('user_kind', ch.user_kind).eq('user_id', ch.user_id);
    await log({ kind: who.kind, id: who.id, name: who.firstName, event: 'totp_enrolled' });
  } else {
    await sb.from('auth_totp').update({ last_step: step }).eq('user_kind', ch.user_kind).eq('user_id', ch.user_id);
  }
  let trustedUntil: string | null = null;
  if (trustDevice && device) {
    const { data: until, error: tErr } = await sb.rpc('auth_trusted_device_add', {
      p_user_kind: who.kind, p_user_id: who.id, p_name: who.firstName, p_device_hash: device, p_ip: ip, p_user_agent: ua,
    });
    if (tErr) console.error('trust device', tErr.message);
    if (typeof until === 'string') {
      trustedUntil = until;
      await log({ kind: who.kind, id: who.id, name: who.firstName, event: 'trusted_device_added', detail: `Until ${until.slice(0, 10)}` });
    }
  }
  return await openSession(sb, who, ip, ua, log, answer, { trustedUntil });
}

async function whoOf(sb: SupabaseClient, kind: Kind, id: string): Promise<Who | null> {
  if (kind === 'staff') {
    const { data: snap } = await sb.rpc('get_user_snapshot', { target_user_id: id });
    const s = Array.isArray(snap) ? snap[0] : null;
    return s ? { kind, id, firstName: s.first_name, email: s.email || '', role: s.role, userId: s.first_name } : null;
  }
  const { data: c } = await sb.from('clients').select('id, name, email, gstin').eq('id', id).maybeSingle();
  return c ? { kind, id, firstName: c.name, email: c.email || '', role: 'client', userId: c.gstin } : null;
}

async function openSession(sb: SupabaseClient, who: Who, ip: string | null, ua: string | null, log: Log, answer: Answer,
  extra: Record<string, unknown> = {}) {
  // The person's distinct IP addresses this financial year, this one counted.
  const { data: before } = await sb.rpc('auth_ips_this_year', { p_user_kind: who.kind, p_user_id: who.id, p_extra_ip: null });
  const prior: string[] = Array.isArray(before) ? before : [];
  const ips = ip && !prior.includes(ip) ? [...prior, ip] : prior;

  // One sign-in at a time: the older ones end now.
  const now = new Date().toISOString();
  const { data: old } = await sb.from('auth_sessions').update({ ended_at: now, ended_reason: 'replaced' })
    .eq('user_kind', who.kind).eq('user_id', who.id).is('ended_at', null).select('id, ip');
  for (const o of old ?? []) {
    await log({ kind: who.kind, id: who.id, name: who.firstName, event: 'session_replaced', session: o.id, detail: o.ip ? `Earlier sign-in from ${o.ip}` : null });
  }
  const token = randomToken();
  const { data: s, error } = await sb.from('auth_sessions').insert({
    token_hash: await sha256(token), user_kind: who.kind, user_id: who.id, display_name: who.firstName, ip, user_agent: ua,
  }).select('id').single();
  if (error || !s) {
    console.error('open session', error?.message);
    return answer(409, { error: 'Another sign-in to this account happened at the same moment. Try again.' });
  }
  await log({ kind: who.kind, id: who.id, name: who.firstName, event: 'login', session: s.id });

  let ipWarning: { count: number; ips: string[] } | null = null;
  if (ips.length > IP_ALERT_OVER) {
    ipWarning = { count: ips.length, ips };
    if (ip && !prior.includes(ip)) {
      await sb.from('admin_alerts').insert({
        kind: 'many_ips', user_id: who.id, user_name: who.firstName,
        client_id: who.kind === 'client' ? who.id : null,
        title: `${who.firstName} signed in from ${ips.length} different IP addresses this financial year`,
        detail: `New IP ${ip}. All this year: ${ips.join(', ')}`,
      }).then(({ error: e }) => { if (e) console.error('alert', e.message); });
    }
  }

  return answer(200, {
    ...extra, step: 'done', sessionToken: token, replaced: (old ?? []).length > 0, ipWarning,
    user: { kind: who.kind, id: who.id, firstName: who.firstName, email: who.email, role: who.role, userId: who.userId },
  });
}

async function unlock(sb: SupabaseClient, token: string, password: string, log: Log, answer: Answer) {
  const s = await liveSession(sb, token);
  if (!s) return answer(401, { error: 'Your sign-in has ended. Please log in again.', ended: true });
  const who = await whoOf(sb, s.user_kind, s.user_id);
  let ok = false;
  if (who && password) {
    if (who.kind === 'staff') {
      const { data } = await sb.rpc('authenticate_staff', { identifier: who.email || who.firstName, pass: password });
      ok = Array.isArray(data) && data.some((r: { user_id: string }) => r.user_id === who.id);
    } else {
      const { data } = await sb.rpc('authenticate_client', { identifier: who.userId, pass: password });
      ok = Array.isArray(data) && data.some((r: { client_id: string }) => r.client_id === who.id);
    }
  }
  if (ok) {
    await sb.from('auth_sessions').update({ unlock_failures: 0, last_seen_at: new Date().toISOString() }).eq('id', s.id);
    await log({ kind: s.user_kind, id: s.user_id, name: s.display_name, event: 'unlock', session: s.id });
    return answer(200, { ok: true });
  }
  const tries = (s.unlock_failures ?? 0) + 1;
  await log({ kind: s.user_kind, id: s.user_id, name: s.display_name, event: 'unlock_failed', session: s.id, detail: `Try ${tries} of ${MAX_UNLOCK_TRIES}` });
  if (tries >= MAX_UNLOCK_TRIES) {
    await sb.from('auth_sessions').update({ unlock_failures: tries, ended_at: new Date().toISOString(), ended_reason: 'unlock_failed' }).eq('id', s.id);
    return answer(401, { error: 'Too many wrong passwords. You have been signed out.', ended: true });
  }
  await sb.from('auth_sessions').update({ unlock_failures: tries }).eq('id', s.id);
  const left = MAX_UNLOCK_TRIES - tries;
  return answer(401, { error: `That password is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.` });
}

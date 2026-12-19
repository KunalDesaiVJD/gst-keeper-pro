// Face ID / fingerprint passkeys (WebAuthn platform authenticators), auth-session 1.3.0
// (19 Dec 2026, migration 20261220060000_passkeys_and_push.sql; docs/LOGIN_SECURITY.md §11).
//
// A passkey never signs anyone in: the password and the authenticator code are
// still asked at every sign-in. Inside a live session it:
//   - unlocks the idle lock of that session (passkey_unlock), and
//   - confirms a password re-prompt (passkey_confirm): the answer is a token
//     'gstk-pk1.<64 hex>' valid 2 minutes, spent once, that the database's
//     re-prompting functions accept in place of the person's own password
//     (auth_passkey_confirm_take).
// Registering one needs the live session and the person's password once.
// The relying party id is the hostname of the request's Origin (the app's own
// address; no domain is named here), stored with each passkey and checked again
// on every use.
//
// Actions (POST JSON, every one with sessionToken or x-gst-session):
//   passkey_register_options { password, deviceId?, label? }  -> { options }
//   passkey_register         { response, deviceId?, label? }   -> { ok, passkey }
//   passkey_status           { deviceId? }                     -> { count, onThisDevice }
//   passkey_auth_options     { purpose: 'unlock' | 'confirm' } -> { options }
//   passkey_unlock           { response }                      -> { ok }
//   passkey_confirm          { response, purpose? }            -> { confirmToken, expiresAt }
//   password_confirm         { password, purpose? }            -> { confirmToken, expiresAt }
//                            (the sheet's "Use password": the same kind of token)
//   passkey_list             { all? }                          -> { passkeys, canManage }
//   passkey_revoke           { id }                            -> { ok }
// Another person's passkeys are listed and revoked only by a holder of the duty
// view_signin_security (Settings → User Control → Sign-in security).
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';

export const CONFIRM_PREFIX = 'gstk-pk1.';
const CHALLENGE_MINUTES = 5;
const CONFIRM_SECONDS = 120;
const MAX_PASSKEYS = 10;
const MANAGE_DUTY = 'view_signin_security';
const RP_NAME = 'GST Keeper';

type Kind = 'staff' | 'client';
type DeviceClass = 'desktop' | 'phone';
export type PasskeySession = {
  id: string; user_kind: Kind; user_id: string; display_name: string | null; device_class?: DeviceClass | null; unlock_failures: number;
};
export type PasskeyDeps = {
  sb: SupabaseClient;
  req: Request;
  body: Record<string, unknown>;
  session: PasskeySession;
  deviceHash: string | null;
  ua: string | null;
  sha256: (s: string) => Promise<string>;
  randomToken: () => string;
  /** The session's own password, checked as the idle lock checks it. */
  passwordOk: (s: PasskeySession, password: string) => Promise<boolean>;
  log: (e: { kind?: Kind | null; id?: string | null; name?: string | null; event: string; session?: string | null; detail?: string | null; deviceClass?: DeviceClass | null }) => Promise<void>;
  answer: (status: number, body: Record<string, unknown>) => Response;
  maxUnlockTries: number;
};

type PasskeyRow = {
  id: string; user_kind: Kind; user_id: string; display_name: string | null; credential_id: string; public_key: string;
  sign_count: number; transports: string[] | null; rp_id: string; device_label: string | null; device_class: DeviceClass;
  device_hash: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null; user_agent: string | null;
};

const b64url = {
  encode(bytes: Uint8Array): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str: string): Uint8Array<ArrayBuffer> {
    const s = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

/** The app's origin from the request; null for anything but https (or http on localhost). */
export function originOf(req: Request): { origin: string; rpId: string } | null {
  const raw = req.headers.get('origin') ?? '';
  try {
    const u = new URL(raw);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
    return { origin: u.origin, rpId: u.hostname };
  } catch {
    return null;
  }
}

/** "iPhone", "Android phone", "Windows PC", "Mac" from the browser. */
function deviceLabelOf(ua: string | null, cls: DeviceClass): string {
  const u = ua ?? '';
  if (/iPhone/.test(u)) return 'iPhone';
  if (/iPad/.test(u)) return 'iPad';
  if (/Android/.test(u)) return cls === 'phone' ? 'Android phone' : 'Android device';
  if (/Windows/.test(u)) return 'Windows PC';
  if (/Mac OS X/.test(u)) return 'Mac';
  if (/Linux/.test(u)) return 'Linux PC';
  return cls === 'phone' ? 'Phone' : 'Computer';
}

const publicRow = (r: PasskeyRow, deviceHash: string | null) => ({
  id: r.id, userKind: r.user_kind, userId: r.user_id, name: r.display_name, label: r.device_label,
  deviceClass: r.device_class, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
  thisDevice: !!deviceHash && r.device_hash === deviceHash, rpId: r.rp_id,
});

async function livePasskeys(sb: SupabaseClient, s: PasskeySession, rpId?: string): Promise<PasskeyRow[]> {
  let q = sb.from('auth_passkeys').select('*').eq('user_kind', s.user_kind).eq('user_id', s.user_id).is('revoked_at', null);
  if (rpId) q = q.eq('rp_id', rpId);
  const { data, error } = await q.order('created_at', { ascending: false });
  if (error) throw new Error(`passkeys: ${error.message}`);
  return (data ?? []) as PasskeyRow[];
}

async function canManage(sb: SupabaseClient, s: PasskeySession): Promise<boolean> {
  if (s.user_kind !== 'staff') return false;
  const { data, error } = await sb.rpc('gst_user_can', { p_user: s.user_id, p_duty: MANAGE_DUTY, p_client: null });
  if (error) console.error('passkey manage duty', error.message);
  return data === true;
}

async function newChallenge(d: PasskeyDeps, purpose: 'register' | 'unlock' | 'confirm', o: { origin: string; rpId: string }, challenge: string, label?: string | null) {
  const { error } = await d.sb.from('auth_passkey_challenges').insert({
    challenge, user_kind: d.session.user_kind, user_id: d.session.user_id, session_id: d.session.id, purpose,
    rp_id: o.rpId, origin: o.origin, device_hash: d.deviceHash, label: label ?? null,
    expires_at: new Date(Date.now() + CHALLENGE_MINUTES * 60_000).toISOString(),
  });
  if (error) throw new Error(`passkey challenge: ${error.message}`);
}

/** The latest live challenge of this session for the purpose; spent by the caller. */
async function takeChallenge(d: PasskeyDeps, purposes: string[]) {
  const { data } = await d.sb.from('auth_passkey_challenges').select('*')
    .eq('session_id', d.session.id).in('purpose', purposes).is('used_at', null)
    .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1);
  const ch = (data ?? [])[0] as { id: string; challenge: string; rp_id: string; origin: string; purpose: string; label: string | null } | undefined;
  if (!ch) return null;
  const { data: spent } = await d.sb.from('auth_passkey_challenges').update({ used_at: new Date().toISOString() })
    .eq('id', ch.id).is('used_at', null).select('id');
  return spent?.length ? ch : null;
}

const cls = (s: PasskeySession): DeviceClass => (s.device_class === 'phone' ? 'phone' : 'desktop');
const who = (d: PasskeyDeps) => ({ kind: d.session.user_kind, id: d.session.user_id, name: d.session.display_name, session: d.session.id, deviceClass: cls(d.session) });

export async function handlePasskey(action: string, d: PasskeyDeps): Promise<Response> {
  const { sb, body, answer } = d;
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');

  if (action === 'passkey_list') {
    const manage = await canManage(sb, d.session);
    if (body.all === true) {
      if (!manage) return answer(403, { error: 'Only a holder of the duty "Sign-in security" sees everyone\'s passkeys.' });
      const { data, error } = await sb.from('auth_passkeys').select('*').order('created_at', { ascending: false }).limit(500);
      if (error) throw new Error(error.message);
      return answer(200, { passkeys: ((data ?? []) as PasskeyRow[]).map((r) => publicRow(r, d.deviceHash)), canManage: manage });
    }
    const { data, error } = await sb.from('auth_passkeys').select('*')
      .eq('user_kind', d.session.user_kind).eq('user_id', d.session.user_id).order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return answer(200, { passkeys: ((data ?? []) as PasskeyRow[]).map((r) => publicRow(r, d.deviceHash)), canManage: manage });
  }

  if (action === 'passkey_revoke') {
    const id = str('id');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return answer(400, { error: 'Which passkey?' });
    const { data: row } = await sb.from('auth_passkeys').select('*').eq('id', id).maybeSingle();
    const r = row as PasskeyRow | null;
    if (!r) return answer(404, { error: 'That passkey is not there any more.' });
    const own = r.user_kind === d.session.user_kind && r.user_id === d.session.user_id;
    if (!own && !(await canManage(sb, d.session))) return answer(403, { error: 'You can remove only your own passkeys.' });
    if (!r.revoked_at) {
      await sb.from('auth_passkeys').update({ revoked_at: new Date().toISOString(), revoked_by_name: d.session.display_name })
        .eq('id', id).is('revoked_at', null);
      await d.log({ kind: r.user_kind, id: r.user_id, name: r.display_name, event: 'passkey_revoked', session: d.session.id, deviceClass: cls(d.session),
        detail: `${r.device_label ?? 'Passkey'}${own ? '' : ` · by ${d.session.display_name ?? 'a manager'}`}` });
    }
    return answer(200, { ok: true });
  }

  if (action === 'passkey_status') {
    const o = originOf(d.req);
    const rows = o ? await livePasskeys(sb, d.session, o.rpId) : [];
    return answer(200, {
      count: rows.length,
      onThisDevice: !!d.deviceHash && rows.some((r) => r.device_hash === d.deviceHash),
    });
  }

  // password_confirm needs no WebAuthn origin.
  if (action !== 'password_confirm' && !originOf(d.req)) {
    return answer(400, { error: 'Face ID / fingerprint works only in the app opened over https.' });
  }
  const o = originOf(d.req) ?? { origin: '', rpId: '' };

  // The person's own password, counted with the idle lock's tries (5 wrong end the sign-in).
  const checkPassword = async (password: string, what: string): Promise<Response | null> => {
    if (!password) return answer(400, { error: `Enter your password to ${what}.` });
    if (!(await d.passwordOk(d.session, password))) {
      const tries = (d.session.unlock_failures ?? 0) + 1;
      await d.log({ ...who(d), event: 'passkey_password_failed', detail: `Try ${tries} of ${d.maxUnlockTries}` });
      if (tries >= d.maxUnlockTries) {
        await sb.from('auth_sessions').update({ unlock_failures: tries, ended_at: new Date().toISOString(), ended_reason: 'unlock_failed' }).eq('id', d.session.id);
        return answer(401, { error: 'Too many wrong passwords. You have been signed out.', ended: true });
      }
      await sb.from('auth_sessions').update({ unlock_failures: tries }).eq('id', d.session.id);
      const left = d.maxUnlockTries - tries;
      return answer(401, { error: `That password is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.` });
    }
    await sb.from('auth_sessions').update({ unlock_failures: 0 }).eq('id', d.session.id);
    return null;
  };
  const issueConfirmation = async (passkeyId: string | null, via: string): Promise<Response> => {
    const token = d.randomToken();
    const expiresAt = new Date(Date.now() + CONFIRM_SECONDS * 1000).toISOString();
    const { error } = await sb.from('auth_passkey_confirmations').insert({
      token_hash: await d.sha256(token), user_kind: d.session.user_kind, user_id: d.session.user_id, session_id: d.session.id,
      passkey_id: passkeyId, purpose: str('purpose').slice(0, 80) || null, expires_at: expiresAt,
    });
    if (error) throw new Error(`confirmation: ${error.message}`);
    await d.log({ ...who(d), event: passkeyId ? 'passkey_confirm' : 'password_confirm', detail: `${str('purpose').slice(0, 80) || 'Confirmed'} · ${via}` });
    return answer(200, { confirmToken: `${CONFIRM_PREFIX}${token}`, expiresAt });
  };

  // The password fallback of a confirmation sheet: the same kind of token.
  if (action === 'password_confirm') {
    const refused = await checkPassword(str('password'), 'confirm');
    return refused ?? await issueConfirmation(null, 'password');
  }

  if (action === 'passkey_register_options') {
    const refused = await checkPassword(str('password'), 'set up Face ID / fingerprint');
    if (refused) return refused;
    const existing = await livePasskeys(sb, d.session);
    if (existing.length >= MAX_PASSKEYS) return answer(409, { error: `You already have ${MAX_PASSKEYS} passkeys. Remove one first.` });
    const { data: name } = d.session.user_kind === 'staff'
      ? await sb.from('profiles').select('email, first_name').eq('user_id', d.session.user_id).maybeSingle()
      : await sb.from('clients').select('gstin, name').eq('id', d.session.user_id).maybeSingle();
    const n = (name ?? {}) as Record<string, string | null>;
    const userName = (d.session.user_kind === 'staff' ? n.email || n.first_name : n.gstin || n.name) || d.session.display_name || 'GST Keeper user';
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: o.rpId,
      userName,
      userDisplayName: d.session.display_name ?? userName,
      userID: new TextEncoder().encode(`${d.session.user_kind}:${d.session.user_id}`),
      attestationType: 'none',
      excludeCredentials: existing.filter((r) => r.rp_id === o.rpId).map((r) => ({ id: r.credential_id, transports: r.transports ?? undefined })),
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      timeout: CHALLENGE_MINUTES * 60_000,
    });
    const label = str('label').trim().slice(0, 60) || deviceLabelOf(d.ua, cls(d.session));
    await newChallenge(d, 'register', o, options.challenge, label);
    return answer(200, { options });
  }

  if (action === 'passkey_register') {
    const ch = await takeChallenge(d, ['register']);
    if (!ch || ch.rp_id !== o.rpId) return answer(400, { error: 'This set-up has expired. Start again.' });
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: body.response as never, expectedChallenge: ch.challenge, expectedOrigin: ch.origin,
        expectedRPID: ch.rp_id, requireUserVerification: true,
      });
    } catch (e) {
      await d.log({ ...who(d), event: 'passkey_failed', detail: `Set-up: ${(e as Error).message}`.slice(0, 300) });
      return answer(400, { error: 'Face ID / fingerprint could not be set up on this device. Try again.' });
    }
    if (!v.verified) return answer(400, { error: 'Face ID / fingerprint could not be set up on this device. Try again.' });
    const info = v.registrationInfo;
    const label = str('label').trim().slice(0, 60) || ch.label || deviceLabelOf(d.ua, cls(d.session));
    const { data: row, error } = await sb.from('auth_passkeys').insert({
      user_kind: d.session.user_kind, user_id: d.session.user_id, display_name: d.session.display_name,
      credential_id: info.credential.id, public_key: b64url.encode(info.credential.publicKey), sign_count: info.credential.counter,
      transports: info.credential.transports ?? [], rp_id: ch.rp_id, device_label: label, device_class: cls(d.session),
      device_hash: d.deviceHash, aaguid: info.aaguid, backed_up: info.credentialBackedUp, user_agent: d.ua,
    }).select('*').single();
    if (error || !row) {
      if (/duplicate|unique/i.test(error?.message ?? '')) return answer(409, { error: 'This passkey is already set up.' });
      throw new Error(`passkey insert: ${error?.message}`);
    }
    await d.log({ ...who(d), event: 'passkey_added', detail: label });
    return answer(200, { ok: true, passkey: publicRow(row as PasskeyRow, d.deviceHash) });
  }

  if (action === 'passkey_auth_options') {
    const purpose = str('purpose') === 'confirm' ? 'confirm' : 'unlock';
    const rows = await livePasskeys(sb, d.session, o.rpId);
    if (!rows.length) return answer(404, { error: 'No Face ID / fingerprint is set up for you here. Use your password.', none: true });
    // This device's own passkeys first; any of the person's may answer (a synced passkey).
    const mine = d.deviceHash ? rows.filter((r) => r.device_hash === d.deviceHash) : [];
    const allow = (mine.length ? mine : rows).map((r) => ({ id: r.credential_id, transports: r.transports ?? undefined }));
    const options = await generateAuthenticationOptions({
      rpID: o.rpId, allowCredentials: allow, userVerification: 'required', timeout: CHALLENGE_MINUTES * 60_000,
    });
    await newChallenge(d, purpose, o, options.challenge);
    return answer(200, { options });
  }

  if (action === 'passkey_unlock' || action === 'passkey_confirm') {
    const purpose = action === 'passkey_unlock' ? 'unlock' : 'confirm';
    const ch = await takeChallenge(d, [purpose]);
    if (!ch || ch.rp_id !== o.rpId) return answer(400, { error: 'This Face ID check has expired. Try again.' });
    const resp = body.response as { id?: string } | undefined;
    const credId = typeof resp?.id === 'string' ? resp.id : '';
    const rows = await livePasskeys(sb, d.session, o.rpId);
    const pk = rows.find((r) => r.credential_id === credId);
    if (!pk) {
      await d.log({ ...who(d), event: 'passkey_failed', detail: `${purpose}: not a passkey of this person` });
      return answer(401, { error: 'That passkey is not yours or was removed. Use your password.' });
    }
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: body.response as never, expectedChallenge: ch.challenge, expectedOrigin: ch.origin, expectedRPID: pk.rp_id,
        credential: { id: pk.credential_id, publicKey: b64url.decode(pk.public_key), counter: Number(pk.sign_count) || 0, transports: pk.transports ?? undefined },
        requireUserVerification: true,
      });
    } catch (e) {
      await d.log({ ...who(d), event: 'passkey_failed', detail: `${purpose}: ${(e as Error).message}`.slice(0, 300) });
      return answer(401, { error: 'Face ID / fingerprint did not match. Try again or use your password.' });
    }
    if (!v.verified) {
      await d.log({ ...who(d), event: 'passkey_failed', detail: `${purpose}: not verified` });
      return answer(401, { error: 'Face ID / fingerprint did not match. Try again or use your password.' });
    }
    await sb.from('auth_passkeys').update({ sign_count: v.authenticationInfo.newCounter, last_used_at: new Date().toISOString() }).eq('id', pk.id);

    if (purpose === 'unlock') {
      await sb.from('auth_sessions').update({ unlock_failures: 0, last_seen_at: new Date().toISOString() }).eq('id', d.session.id);
      await d.log({ ...who(d), event: 'passkey_unlock', detail: pk.device_label });
      return answer(200, { ok: true });
    }
    return await issueConfirmation(pk.id, pk.device_label ?? 'passkey');
  }

  return answer(400, { error: 'Unknown action.' });
}

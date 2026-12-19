// push-notify: phone notifications (Web Push), the phone app Phase 6 (19 Dec 2026,
// migration 20261220060000_passkeys_and_push.sql; docs/LOGIN_SECURITY.md §12).
//
// Request (POST, JSON) { action, ... }:
//   public_key                      -> { enabled, publicKey }   (anyone signed in)
//   subscribe   { subscription }    -> { ok }   the browser's PushSubscription (JSON) for the
//                                               signed-in person (x-gst-session), device class from the session
//   unsubscribe { endpoint }        -> { ok }   that person's own endpoint only
//   test                            -> { sent } one test notification to the person's own devices
//   send                            -> { users, items, sent, gone }  pg_cron only (x-gst-cron):
//                                   push_due_items(): notices assigned to the person due within
//                                   2 days or overdue, approvals waiting on them, annual return
//                                   workings returned to them; each item once a day (push_sent_log)
// VAPID keys come from the secrets PUSH_VAPID_PUBLIC / PUSH_VAPID_PRIVATE (base64url, the
// uncompressed P-256 public key and the 32-byte private key) and PUSH_VAPID_SUBJECT (mailto: or
// https:); when they are not set, the function makes this database's own pair once and keeps it
// in the private push_vapid_keys (20261220060100). No firm name or
// address here: a notification names the client and the form, never a figure or a GSTIN.
import { ALLOW_HEADERS, AuthError, authFailure, isCronCall, requireSession } from '../_shared/session.ts';
import { sendWebPush, vapidLooksRight, type Vapid } from './webpush.ts';

export const VERSION = 'push-notify 1.1.0';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const MAX_BODY = 8192;
const MAX_FAILURES = 10;
const MAX_SUBS_PER_USER = 10;

const env = (k: string) => Deno.env.get(k) ?? '';
const SB_URL = env('SUPABASE_URL').replace(/\/+$/, '');
const SB_KEY = env('SUPABASE_SERVICE_ROLE_KEY');

let vapidCache: Vapid | null = null;

/** The keys: the secrets when set; otherwise this database's own pair in the private
 *  push_vapid_keys (20261220060100), made here once on first use (no hand step for a firm). */
async function vapid(): Promise<Vapid | null> {
  const fromEnv = { publicKey: env('PUSH_VAPID_PUBLIC').trim(), privateKey: env('PUSH_VAPID_PRIVATE').trim(), subject: env('PUSH_VAPID_SUBJECT').trim() };
  if (vapidLooksRight(fromEnv)) return fromEnv;
  if (vapidCache) return vapidCache;
  try {
    const rows = await rest('push_vapid_keys?select=public_key,private_key,subject&limit=1') as { public_key: string; private_key: string; subject: string }[];
    let row = rows?.[0];
    if (!row) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
      const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
      const privJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      const dec = (x: string) => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - x.length % 4) % 4)), (ch) => ch.charCodeAt(0));
      const enc64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const raw = new Uint8Array(65); raw[0] = 4; raw.set(dec(pubJwk.x!), 1); raw.set(dec(pubJwk.y!), 33);
      let subject = '';
      try { subject = String(await rest('rpc/tenant_app_origin', { method: 'POST', body: {} }) ?? ''); } catch { /* none set */ }
      if (!/^https:\/\//.test(subject)) subject = SB_URL;
      // One row only (singleton key); a racing first call keeps the row that landed first.
      await rest('push_vapid_keys?on_conflict=singleton', { method: 'POST', body: { singleton: true, public_key: enc64(raw), private_key: privJwk.d, subject }, prefer: 'resolution=ignore-duplicates' });
      row = ((await rest('push_vapid_keys?select=public_key,private_key,subject&limit=1')) as typeof rows)[0];
    }
    const v = row ? { publicKey: row.public_key, privateKey: row.private_key, subject: row.subject } : null;
    vapidCache = v && vapidLooksRight(v) ? v : null;
    return vapidCache;
  } catch {
    return null;
  }
}

async function rest(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<unknown> {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers: {
      apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json',
      ...(init.prefer ? { Prefer: init.prefer } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

type SubRow = { id: string; user_id: string; endpoint: string; p256dh: string; auth_key: string; failures: number };

/** Sends to each subscription; forgets the gone ones; counts failures. Returns how many devices took it. */
async function deliver(subs: SubRow[], data: Record<string, unknown>, v: Vapid): Promise<{ ok: number; gone: number }> {
  let ok = 0;
  let gone = 0;
  for (const s of subs) {
    let status = 0;
    let text = '';
    try {
      ({ status, text } = await sendWebPush({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth_key }, data, v,
        { topic: typeof data.tag === 'string' ? data.tag : undefined }));
    } catch (e) {
      text = (e as Error).message;
    }
    const id = encodeURIComponent(s.id);
    if (status >= 200 && status < 300) {
      ok++;
      await rest(`push_subscriptions?id=eq.${id}`, { method: 'PATCH', body: { last_ok_at: new Date().toISOString(), failures: 0, last_error: null } });
    } else if (status === 404 || status === 410 || s.failures + 1 >= MAX_FAILURES) {
      gone++;
      await rest(`push_subscriptions?id=eq.${id}`, { method: 'DELETE' });
    } else {
      await rest(`push_subscriptions?id=eq.${id}`, { method: 'PATCH', body: { failures: s.failures + 1, last_error: `${status} ${text}`.slice(0, 300) } });
    }
  }
  return { ok, gone };
}

const tagOf = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);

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
  const action = typeof body.action === 'string' ? body.action : '';
  const v = await vapid();

  try {
    if (action === 'send') {
      if (!(await isCronCall(req))) return answer(401, { error: 'Scheduled calls only.' });
      if (!v) return answer(200, { enabled: false, users: 0, items: 0, sent: 0, gone: 0 });
      const items = (await rest('rpc/push_due_items', { method: 'POST', body: { p_limit: 500 } }) ?? []) as
        { user_id: string; item_key: string; title: string; body: string; url: string }[];
      const users = [...new Set(items.map((i) => i.user_id))];
      let sent = 0;
      let gone = 0;
      for (const uid of users) {
        let subs = (await rest(`push_subscriptions?select=id,user_id,endpoint,p256dh,auth_key,failures&user_kind=eq.staff&user_id=eq.${encodeURIComponent(uid)}`) ?? []) as SubRow[];
        for (const it of items.filter((i) => i.user_id === uid)) {
          if (!subs.length) break;
          const r = await deliver(subs, { title: it.title, body: it.body, url: it.url, tag: tagOf(it.item_key) }, v);
          gone += r.gone;
          if (r.gone) subs = (await rest(`push_subscriptions?select=id,user_id,endpoint,p256dh,auth_key,failures&user_kind=eq.staff&user_id=eq.${encodeURIComponent(uid)}`) ?? []) as SubRow[];
          if (r.ok > 0) {
            sent++;
            await rest('push_sent_log?on_conflict=user_id,item_key,sent_on', {
              method: 'POST', prefer: 'resolution=ignore-duplicates',
              body: { user_id: uid, item_key: it.item_key, title: it.title, url: it.url, devices: r.ok },
            });
          }
        }
      }
      return answer(200, { enabled: true, users: users.length, items: items.length, sent, gone });
    }

    const s = await requireSession(req, body);

    if (action === 'public_key') {
      return answer(200, v ? { enabled: true, publicKey: v.publicKey } : { enabled: false });
    }

    if (action === 'subscribe') {
      if (!v) return answer(409, { error: 'Phone notifications are not set up for this firm yet.', enabled: false });
      const sub = body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
      const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
      const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
      const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
      if (!/^https:\/\//.test(endpoint) || endpoint.length > 2048 || !/^[A-Za-z0-9_-]{80,120}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,64}$/.test(auth)) {
        return answer(400, { error: 'This browser gave a subscription that could not be read.' });
      }
      const mine = (await rest(`push_subscriptions?select=id,endpoint&user_kind=eq.${s.kind}&user_id=eq.${encodeURIComponent(s.userId)}&order=created_at.asc`) ?? []) as { id: string; endpoint: string }[];
      // At most 10 devices a person: the oldest goes.
      if (!mine.some((m) => m.endpoint === endpoint) && mine.length >= MAX_SUBS_PER_USER) {
        await rest(`push_subscriptions?id=eq.${encodeURIComponent(mine[0].id)}`, { method: 'DELETE' });
      }
      await rest('push_subscriptions?on_conflict=endpoint', {
        method: 'POST', prefer: 'resolution=merge-duplicates',
        body: {
          user_kind: s.kind, user_id: s.userId, endpoint, p256dh, auth_key: auth, device_class: s.deviceClass ?? 'desktop',
          user_agent: (req.headers.get('user-agent') ?? '').slice(0, 400) || null, failures: 0, last_error: null,
        },
      });
      return answer(200, { ok: true });
    }

    if (action === 'unsubscribe') {
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
      if (endpoint) {
        await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_kind=eq.${s.kind}&user_id=eq.${encodeURIComponent(s.userId)}`, { method: 'DELETE' });
      }
      return answer(200, { ok: true });
    }

    if (action === 'test') {
      if (!v) return answer(409, { error: 'Phone notifications are not set up for this firm yet.', enabled: false });
      const subs = (await rest(`push_subscriptions?select=id,user_id,endpoint,p256dh,auth_key,failures&user_kind=eq.${s.kind}&user_id=eq.${encodeURIComponent(s.userId)}`) ?? []) as SubRow[];
      if (!subs.length) return answer(404, { error: 'Notifications are not on for any of your devices.' });
      const r = await deliver(subs, { title: 'GST Keeper', body: 'Notifications are on for this device.', url: '/more', tag: 'test' }, v);
      return answer(200, { sent: r.ok, gone: r.gone });
    }

    return answer(400, { error: 'Unknown action.' });
  } catch (e) {
    const refused = authFailure(e, CORS, (m) => ({ error: m }));
    if (refused) return refused;
    if (e instanceof AuthError) return answer(e.status, { error: e.message });
    console.error(VERSION, e instanceof Error ? e.message : String(e));
    return answer(500, { error: 'Notifications failed on the server. Try again in a moment.' });
  }
});

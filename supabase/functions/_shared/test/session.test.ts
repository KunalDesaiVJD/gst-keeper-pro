// _shared/session.ts with a fake PostgREST:
//   deno test supabase/functions/_shared/test/session.test.ts
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { AuthError, clientInScope, isCronCall, levelOf, PHONE_PORTAL_REFUSED, requireNotPhone, requireSession, sessionTokenOf } from '../session.ts';

const TOKEN = 'a'.repeat(64);
const USER = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-8999-000000000000';
const SERVICE = 'service-role-key-for-tests';

type Reply = { status?: number; body: unknown };
function backend(routes: Record<string, Reply | ((init: RequestInit) => Reply)>) {
  const seen: { path: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    const path = url.replace('https://db.test/rest/v1/', '');
    seen.push({ path, init });
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    if (!key) return Promise.resolve(new Response('no route', { status: 404 }));
    const r = typeof routes[key] === 'function' ? (routes[key] as (i: RequestInit) => Reply)(init) : routes[key] as Reply;
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200 }));
  }) as typeof fetch;
  return { opts: { url: 'https://db.test', serviceKey: SERVICE, fetch: f }, seen };
}
const live = (kind: 'staff' | 'client', ended: string | null = null) => ({
  id: '99999999-2222-4333-8444-555555555555', user_kind: kind, user_id: kind === 'client' ? CLIENT : USER,
  display_name: 'Asha', ended_at: ended, created_at: '2026-12-13T00:00:00Z',
});
const req = (headers: Record<string, string> = {}) => new Request('http://fn/', { method: 'POST', headers });

Deno.test('the token: header first, else body.sessionToken; anything malformed is none', () => {
  assertEquals(sessionTokenOf(req({ 'x-gst-session': TOKEN }), { sessionToken: 'b'.repeat(64) }), TOKEN);
  assertEquals(sessionTokenOf(req(), { sessionToken: TOKEN }), TOKEN);
  assertEquals(sessionTokenOf(req({ 'x-gst-session': 'short' }), { sessionToken: TOKEN }), null);
  assertEquals(sessionTokenOf(req(), { sessionToken: 'x"; drop' + 'a'.repeat(40) }), null);
  assertEquals(sessionTokenOf(req(), {}), null);
});

Deno.test('the level: Firm Admin over GST Manager over employee; the seller last', () => {
  assertEquals(levelOf(['employee', 'firm_admin']), 'firm_admin');
  assertEquals(levelOf(['superadmin']), 'superadmin');
  assertEquals(levelOf([]), null);
});

Deno.test('a live staff session resolves to its user and level; an actorId in the body is ignored', async () => {
  const b = backend({ 'rpc/auth_session_of': { body: live('staff') }, 'user_roles': { body: [{ role: 'employee' }] } });
  const s = await requireSession(req({ 'x-gst-session': TOKEN }), { actorId: CLIENT }, { ...b.opts, staff: true });
  assertEquals([s.userId, s.kind, s.level, s.name], [USER, 'staff', 'employee', 'Asha']);
  assertEquals(JSON.parse(String(b.seen[0].init.body)), { p_token: TOKEN });
  assertEquals((b.seen[0].init.headers as Record<string, string>).Authorization, `Bearer ${SERVICE}`);
});

Deno.test('no token, an unknown token or an ended session: 401', async () => {
  const none = backend({});
  await assertRejects(() => requireSession(req(), { actorId: USER }, none.opts), AuthError, 'log in');
  assertEquals(none.seen.length, 0);
  for (const row of [null, { id: null }, live('staff', '2026-12-13T01:00:00Z')]) {
    const b = backend({ 'rpc/auth_session_of': { body: row }, 'user_roles': { body: [{ role: 'firm_admin' }] } });
    const e = await assertRejects(() => requireSession(req({ 'x-gst-session': TOKEN }), {}, b.opts), AuthError);
    assertEquals(e.status, 401);
  }
});

Deno.test('wrong kind or level: 403; the seller is not staff; a failed check: 500', async () => {
  const client = backend({ 'rpc/auth_session_of': { body: live('client') } });
  assertEquals((await assertRejects(() => requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...client.opts, staff: true }), AuthError)).status, 403);
  const seller = backend({ 'rpc/auth_session_of': { body: live('staff') }, 'user_roles': { body: [{ role: 'superadmin' }] } });
  assertEquals((await assertRejects(() => requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...seller.opts, staff: true }), AuthError)).status, 403);
  const emp = backend({ 'rpc/auth_session_of': { body: live('staff') }, 'user_roles': { body: [{ role: 'employee' }] } });
  assertEquals((await assertRejects(() => requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...emp.opts, levels: ['firm_admin', 'gst_manager'] }), AuthError)).status, 403);
  const down = backend({ 'rpc/auth_session_of': { status: 503, body: { message: 'internal detail' } } });
  const e = await assertRejects(() => requireSession(req({ 'x-gst-session': TOKEN }), {}, down.opts), AuthError);
  assertEquals(e.status, 500);
  assert(!e.message.includes('internal detail'));
  // a client passes when the levels name it
  const c2 = backend({ 'rpc/auth_session_of': { body: live('client') } });
  assertEquals((await requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...c2.opts, levels: ['employee', 'client'] })).level, 'client');
});

Deno.test('the device class: a phone session is the phone app, anything else the desktop; no portal work from a phone', async () => {
  const phone = backend({ 'rpc/auth_session_of': { body: { ...live('staff'), device_class: 'phone' } }, 'user_roles': { body: [{ role: 'employee' }] } });
  const p = await requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...phone.opts, staff: true });
  assertEquals(p.deviceClass, 'phone');
  const e = await assertRejects(async () => requireNotPhone(p), AuthError, PHONE_PORTAL_REFUSED);
  assertEquals(e.status, 403);
  // a database before 20261219230500 has no device_class: the desktop
  const old = backend({ 'rpc/auth_session_of': { body: live('staff') }, 'user_roles': { body: [{ role: 'employee' }] } });
  const d = await requireSession(req({ 'x-gst-session': TOKEN }), {}, { ...old.opts, staff: true });
  assertEquals(d.deviceClass, 'desktop');
  requireNotPhone(d);
});

Deno.test('cron: the service-role bearer, or x-gst-cron the database accepts; nothing else', async () => {
  const b = backend({ 'rpc/gst_cron_check': (init) => ({ body: JSON.parse(String(init.body)).p_secret === 'c'.repeat(64) }) });
  assert(await isCronCall(req({ authorization: `Bearer ${SERVICE}` }), b.opts));
  assert(await isCronCall(req({ 'x-gst-cron': 'c'.repeat(64) }), b.opts));
  assert(!(await isCronCall(req({ 'x-gst-cron': 'd'.repeat(64) }), b.opts)));
  assert(!(await isCronCall(req({ authorization: 'Bearer anon-key' }), b.opts)));
  assert(!(await isCronCall(req(), b.opts)));
  const down = backend({ 'rpc/gst_cron_check': { status: 500, body: {} } });
  assert(!(await isCronCall(req({ 'x-gst-cron': 'c'.repeat(64) }), down.opts)));
});

Deno.test('client scope: a client only itself; staff as the database says, read as the session', async () => {
  const b = backend({ 'rpc/gst_client_in_scope': { body: false } });
  const staff = { userId: USER, kind: 'staff' as const, level: 'employee', name: null, sessionId: 'x', token: TOKEN };
  assertEquals(await clientInScope(staff, CLIENT, b.opts), false);
  const h = b.seen[0].init.headers as Record<string, string>;
  assertEquals([h['x-gst-session'], h['x-gst-actor']], [TOKEN, USER]);
  const me = { ...staff, kind: 'client' as const, userId: CLIENT, level: 'client' };
  assertEquals(await clientInScope(me, CLIENT, b.opts), true);
  assertEquals(await clientInScope(me, USER, b.opts), false);
  assertEquals(await clientInScope(staff, 'not-a-uuid', b.opts), false);
});

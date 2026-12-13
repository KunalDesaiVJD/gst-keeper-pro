// 0.21.0: the portal password is read with this Chrome's device key
// (extension_portal_password), never from clients.gst_password, unless the
// database is from before migration 20261206120000 (the function answers 404).
// A refused key is forgotten. The app's pairing message stores a key.
// 0.21.6: never from clients.gst_password; only to the running job's own
// portal tab, for its client; x-gst-device on the request when a key is held.
// Runs the REAL background.js and appbridge.js in a Node VM.
//   node test/30-device-key.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
let failed = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };

let mode = 'new';
const calls = [];
async function dbFetch(url, init = {}) {
  const u = String(url);
  calls.push({ url: u, body: init.body ? JSON.parse(init.body) : null, headers: { ...(init.headers || {}) } });
  if (u === DB + '/rest/v1/rpc/extension_portal_password') {
    if (mode === 'old') return new Response('{"code":"PGRST202"}', { status: 404 });
    const b = JSON.parse(init.body);
    if (b.p_device_key !== 'k'.repeat(64)) return new Response('{"code":"42501","message":"not paired"}', { status: 403 });
    return new Response('"secret-pass"', { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/clients?')) return new Response(JSON.stringify([{ gst_password: 'column-pass' }]), { status: 200 });
  return new Response('[]', { status: 200 });
}

const storage = {};
const local = {
  get: async (k) => { const out = {}; for (const key of (Array.isArray(k) ? k : [k])) if (key in storage) out[key] = storage[key]; return out; },
  set: async (o) => { Object.assign(storage, o); },
  remove: async (k) => { for (const key of (Array.isArray(k) ? k : [k])) delete storage[key]; },
};
let bgListener = null;
const chromeStub = {
  storage: { local, onChanged: { addListener() {}, removeListener() {} } },
  runtime: { getManifest: () => JSON.parse(read('manifest.json')), sendMessage: () => {}, onMessage: { addListener: (fn) => { bgListener = fn; } }, lastError: null },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async () => ({ id: 1 }), update: async () => ({}), onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
  action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  offscreen: { createDocument: async () => {}, hasDocument: async () => false },
};
const bg = vm.createContext({
  chrome: chromeStub, fetch: dbFetch, console, setTimeout, clearTimeout, setInterval, clearInterval,
  URL, URLSearchParams, Response, Request, Headers, TextEncoder, TextDecoder, crypto, Blob, FormData, atob, btoa,
  importScripts: () => {}, GSTK_CONFIG: { SUPABASE_URL: DB, SUPABASE_ANON_KEY: 'anon', APP_ORIGINS: ['https://gst.vjdesai.com'] }, self: {},
});
bg.globalThis = bg;
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });

// 0.21.6: the password goes only to the running job's own portal tab, for its client.
const PORTAL_TAB = { tab: { id: 7 }, url: 'https://services.gst.gov.in/services/login' };
storage.gstk_active_job = { mode: 'notices', tabId: 7, clients: [{ clientId: 'c1' }] };
const pw = (sender, clientId = 'c1') => new Promise((res) => bgListener({ gstk: true, fn: 'getPortalPassword', args: [clientId] }, sender, res));

let r = await pw(PORTAL_TAB);
ok(r && !r.ok && /not paired/i.test(r.error || ''), 'no key: refused, saying the Chrome is not paired');
ok(!calls.some((c) => c.url.includes('select=gst_password')), 'no key: the column is not read');
ok(calls.length > 0 && calls.every((c) => !('x-gst-device' in c.headers)), 'no key: no x-gst-device sent');

storage.gstk_device_key = 'k'.repeat(64);
calls.length = 0;
r = await pw(PORTAL_TAB);
ok(r && r.ok && r.data === 'secret-pass', 'paired: the password comes from extension_portal_password');
ok(calls.length > 0 && calls.every((c) => c.headers['x-gst-device'] === 'k'.repeat(64)), 'paired: the request carries x-gst-device');

for (const [sender, name] of [
  [{ tab: { id: 8 }, url: 'https://services.gst.gov.in/services/login' }, 'another portal tab'],
  [{ tab: { id: 7 }, url: 'https://gst.vjdesai.com/clients' }, 'the app (even on the job\'s tab id)'],
  [{}, 'an extension page (the popup)'],
  [{ tab: { id: 7 }, url: 'https://evil.example/' }, 'another site'],
]) {
  calls.length = 0;
  r = await pw(sender);
  ok(r && !r.ok && !calls.length, 'the password is not given to ' + name);
}
calls.length = 0;
r = await pw(PORTAL_TAB, 'c2');
ok(r && !r.ok && !calls.length, 'the password is not given for a client that is not the job\'s');

storage.gstk_device_key = 'x'.repeat(64);
r = await pw(PORTAL_TAB);
ok(r && !r.ok && !('gstk_device_key' in storage), 'a refused key is forgotten');

mode = 'old';
storage.gstk_device_key = 'k'.repeat(64);
calls.length = 0;
r = await pw(PORTAL_TAB);
ok(r && !r.ok && /extension_portal_password/.test(r.error || ''), 'database before the migration: said so');
ok(!calls.some((c) => c.url.includes('gst_password') || c.url.includes('/clients?')), 'database before the migration: clients.gst_password is never read (0.21.6)');
mode = 'new';
delete storage.gstk_device_key;
delete storage.gstk_active_job;

// appbridge: the app's pairing message stores the key; a bad key is ignored.
const posted = [];
const listeners = [];
const win = {
  addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); },
  postMessage: (m) => posted.push(m),
};
const page = vm.createContext({ chrome: chromeStub, window: win, location: { origin: 'https://gst.vjdesai.com' }, console, setTimeout, Promise });
vm.runInContext(read('config.js'), page, { filename: 'config.js' }); // the manifest loads it first
vm.runInContext(read('appbridge.js'), page, { filename: 'appbridge.js' });
const send = (data) => listeners.forEach((fn) => fn({ source: win, origin: 'https://gst.vjdesai.com', data }));
await new Promise((res) => setTimeout(res, 20));
ok(posted.some((m) => m.__gstkExtensionReady && m.paired === false), 'announces paired: false');
send({ __gstkPairDevice: { key: 'not-hex' } });
await new Promise((res) => setTimeout(res, 20));
ok(!('gstk_device_key' in storage), 'a malformed key is ignored');
send({ __gstkPairDevice: { key: 'a'.repeat(64) } });
await new Promise((res) => setTimeout(res, 20));
ok(storage.gstk_device_key === 'a'.repeat(64) && posted.some((m) => m.__gstkPairResult && m.__gstkPairResult.ok), 'the key is stored and answered');
send({ __gstkAppReady: true });
await new Promise((res) => setTimeout(res, 20));
ok(posted.filter((m) => m.__gstkExtensionReady).pop().paired === true, 'then announces paired: true');

if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('all passed');

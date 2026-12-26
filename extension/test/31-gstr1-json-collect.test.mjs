// 0.21.3: the filed GSTR-1 JSON pull (mode gstr1_json_pull, the HSN Summary and
// other GSTR-1 reports) asks for every month's file at once and collects each as
// the portal prepares it, instead of waiting ~90 s a month and saving "PENDING"
// for most of a year (KV Infocom, 9 and 12 Dec 2026). The REAL content.js in a
// Node VM, a fake portal, and a clock that jumps by each sleep. Covers: all
// months asked before any wait; a ready month saved at once; a month prepared
// later collected on a later round; a month the portal says is not filed;
// a dropped session logs in again and asks only the months not saved; a month
// never prepared is written "PENDING ... Pull again" after 25 minutes without a
// new file, and the job ends.
//   node test/31-gstr1-json-collect.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const FILES = {};
// A clock that moves by each sleep, so 30-second rounds and a 25-minute give-up run in a moment.
let clock = Date.parse('2026-12-12T09:00:00Z');
const RealDate = Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } }
const realTimeout = setTimeout;
const fastTimeout = (fn, ms) => { clock += Math.max(0, Number(ms) || 0); return realTimeout(fn, 0); };



const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
const ANON = 'anon-key';

// ── The fake database (background.js) ─────────────────────────────────────
const calls = [];
let existingFiled = [];
async function dbFetch(url, init = {}) {
  const u = String(url);
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method, url: u, body });
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c1') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c1', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', gst_user_id: 'u', selected_returns: [] }]), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/gst_filed_returns') && method === 'GET') return new Response(JSON.stringify(existingFiled), { status: 200 });
  if (u.startsWith(DB + '/rest/v1/gst_filed_returns') && method === 'PATCH') return new Response(null, { status: 204 });
  if (u.startsWith(DB + '/rest/v1/gst_filed_returns') && method === 'POST') return new Response(null, { status: 201 });
  throw new Error('fake database has no route for ' + method + ' ' + u);
}

// ── chrome.* shared by the background worker and every page ─────────────────
const storage = {};
let bgListener = null;
const clone = (v) => JSON.parse(JSON.stringify(v));
const local = {
  get: async (k) => {
    if (k == null) return clone(storage);
    const out = {};
    for (const key of (Array.isArray(k) ? k : [k])) if (key in storage) out[key] = clone(storage[key]);
    return out;
  },
  set: async (o) => { for (const [k, v] of Object.entries(o)) storage[k] = clone(v); },
  remove: async (k) => { for (const key of (Array.isArray(k) ? k : [k])) delete storage[key]; },
};
const chromeFor = (tabId) => ({
  storage: { local, onChanged: { addListener() {}, removeListener() {} } },
  runtime: {
    getManifest: () => JSON.parse(read('manifest.json')),
    sendMessage: (msg, cb) => { bgListener(msg, { tab: { id: tabId }, url: tabId === 1 ? 'https://services.gst.gov.in/services/auth/' : 'https://gst.vjdesai.com/' }, (resp) => cb && cb(resp)); },
    onMessage: { addListener: (fn) => { bgListener = fn; } },
    lastError: null,
  },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async () => ({ id: 1 }), update: async () => ({ id: 1, windowId: 1 }), onRemoved: { addListener() {} } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
});

const bg = vm.createContext({
  chrome: chromeFor(null), fetch: dbFetch, console, URL, Response, setTimeout, clearTimeout, setInterval, clearInterval,
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

// ── One page load of content.js on the portal tab (tab 1) ──────────────────
const contentSrc = read('content.js');
const upserts = [];
function makeDocument(opts) {
  const byId = {};
  const el = (extra) => ({ style: {}, appendChild() {}, remove() {}, addEventListener() {}, dispatchEvent() {}, focus() {}, blur() {}, click() {},
    querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null, offsetParent: {}, value: '', ...extra,
    set textContent(v) { this._t = v; }, get textContent() { return this._t || ''; } });
  // The returns dashboard's cascading selects, as one select holding every option.
  const options = ['2026-27', 'Quarter 2 (Jul - Sep)', 'July', 'August'].map((t, index) => ({ textContent: t, value: t, index, disabled: false, selected: false }));
  const select = { ...el(), options, selectedIndex: -1, disabled: false };
  return {
    getElementById: (id) => byId[id] || null,
    createElement: () => el(),
    querySelector: (s) => (s === 'select' && opts.dashboard ? select : s === 'button.srchbtn' && opts.dashboard ? el() : null),
    querySelectorAll: (s) => (s === 'select' && opts.dashboard ? [select] : []),
    documentElement: { appendChild: (e) => { if (e && e.id) byId[e.id] = e; } },
    body: { appendChild() {}, innerText: '' },
    addEventListener() {},
    banner: () => (byId['gstk-banner'] ? byId['gstk-banner'].textContent : ''),
  };
}
// A clock that runs fast, so the dashboard's 15-second wait for a tile is a moment.
const fastDate = () => { let t = Date.now(); return class extends Date { static now() { t += 2500; return t; } }; };
let lastHref = null;
async function runPage(href, opts = {}) {
  const document = makeDocument(opts);
  const location = { get href() { return href; }, set href(v) { lastHref = v; }, get hostname() { return new URL(href).hostname; }, get pathname() { return new URL(href).pathname; }, reload() {} };
  const sandbox = {
    console, setTimeout: fastTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date: FakeDate, fetch: opts.fetch, Number, String, Object, Array, DataView, TextDecoder, Uint8Array, ArrayBuffer, atob, btoa, Response, DecompressionStream,
    Map, Set, RegExp, Error, isFinite, parseInt, parseFloat, URL, encodeURIComponent, Blob: class {}, File: class {},
    DataTransfer: class { constructor() { this.files = []; this.items = { add: (f) => this.files.push(f) }; } },
    Event: class { constructor(t) { this.type = t; } }, KeyboardEvent: class { constructor(t) { this.type = t; } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    chrome: chromeFor(1), document, location,
    GSTKdb: {
      whoami: async () => ({ tabId: 1 }), logClientSync: async () => null, logStep: async () => null,
      getPortalPassword: async () => null, focusTab: async () => true, backgroundTab: async () => true,
      pwRefusalClear: async () => null, loginIssueSet: async () => null, clearCaptchaNotice: async () => null,
      upsertFiledReturn: async (...args) => { upserts.push(clone(args)); return true; },
      fetchCrossOriginAsBase64: async (u) => ({ base64: FILES[u] }),
    },
    jspdf: {},
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
  lastHref = null;
  await vm.runInNewContext(contentSrc, vm.createContext(sandbox), { filename: 'content.js' });
  // The full pull sleeps between reads (throttle, retries): wait until the page navigates or the job ends.
  const until = Date.now() + 60000;
  await new Promise((r) => setTimeout(r, 50));
  while (lastHref === null && storage.gstk_active_job && storage.gstk_active_job.step === 'gstr1_json_pull' && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 50));
  return document;
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
function zipOf(obj) {
  const data = Buffer.from(JSON.stringify(obj));
  const name = Buffer.from('returns_072026_R1.json');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(0, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(0, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const cdOff = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, name, data, cd, name, eocd]).toString('base64');
}


const FILES_ZIP = {};
let fail = 0;
const ok = (cond, name, info) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond || info === undefined ? '' : '\n     ' + JSON.stringify(info))); if (!cond) fail++; };
const reset = () => { calls.length = 0; upserts.length = 0; for (const k of Object.keys(storage)) delete storage[k]; };
const client = { clientId: 'c1', creds: { user: 'u', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', selectedReturns: [] } };
const DASH = 'https://return.gst.gov.in/returns/auth/dashboard';
const M = ['04/2025', '05/2025', '06/2025', '07/2025'];
const prd = (p) => p.replace('/', '');
const job = () => ({ mode: 'gstr1_json_pull', step: 'gstr1_json_pull', idx: 0, startedAt: clock, lastActivityAt: clock, tabId: 1, clients: [client], period: M[0], periods: M.slice(), periodIdx: 0 });
for (const p of M) { const u = 'https://files.gst.gov.in/' + prd(p) + '.zip'; FILES[u] = zipOf({ gstin: '24ABCDE1234F1Z5', fp: prd(p), hsn: { hsn_b2b: [{ hsn_sc: '8471', txval: 100 }] } }); }
// readyAfter: the round (count of asks) at which a month's file is ready; 'gone': not filed; Infinity: never.
let asks = {};
const portal = (readyAfter, opts = {}) => async (url) => {
  const u = String(url);
  const m = /rtn_prd=(\d{6})/.exec(u);
  if (!u.includes('/offline/download/generate') || !m) return json({ status: 0, error: { message: 'unknown route' } }, 404);
  const k = m[1];
  asks[k] = (asks[k] || 0) + 1;
  if (opts.dropAt && opts.dropAt(k, asks[k])) return new Response('<html><body>services/login</body></html>', { status: 200 });
  const r = readyAfter[k];
  if (r === 'gone') return json({ status: 0, error: { message: 'Return not filed for the selected period' } });
  if (asks[k] >= r) return json({ status: 1, data: { url: 'https://files.gst.gov.in/' + k + '.zip' } });
  return json({ status: 0, message: 'Request accepted, file will be generated in 20 minutes' });
};
const saved = () => upserts.filter((a) => a[3] && a[3].full_json).map((a) => a[1]);
const statusOf = (p) => { const s = upserts.filter((a) => a[1] === p && a[3] && 'status' in a[3]).pop(); return s && s[3].status; };

// 1. Every month asked before any wait; ready ones saved, a late one collected, a not-filed one said so.
reset(); asks = {};
storage.gstk_active_job = job();
const order = [];
const p1 = portal({ '042025': 1, '052025': 3, '062025': 'gone', '072025': 2 });
await runPage(DASH, { fetch: async (u) => { const m = /rtn_prd=(\d{6})/.exec(String(u)); if (m && String(u).includes('/offline/download/generate')) order.push(m[1]); return p1(u); } });
ok(order.slice(0, 4).join() === '042025,052025,062025,072025', 'every month is asked once before the first wait', order);
ok(['04/2025', '05/2025', '07/2025'].every((p) => saved().includes(p)) && saved().length === 3, 'ready, second-round and third-round months are all saved', saved());
ok(/^NOT FILED/.test(statusOf('06/2025') || ''), 'a month the portal keeps saying is not filed is written NOT FILED', statusOf('06/2025'));
ok(asks['042025'] === 1, 'a saved month is not asked again', asks);
ok(/^PENDING: the portal is preparing/.test((upserts.find((a) => a[1] === '05/2025' && a[3].status) || [])[3]?.status || ''), 'a month being prepared is marked PENDING with the time it was asked');
ok(!storage.gstk_active_job, 'the job ends once every month has an answer', storage.gstk_active_job);

// 2. A dropped session: login again, then only the months not yet saved are asked.
reset(); asks = {};
storage.gstk_active_job = job();
await runPage(DASH, { fetch: portal({ '042025': 1, '052025': 5, '062025': 5, '072025': 5 }, { dropAt: (k, n) => k === '052025' && n === 2 }) });
ok(/services\/login/.test(lastHref || ''), 'a login page instead of data sends the tab to log in again', lastHref);
const kept = storage.gstk_active_job && storage.gstk_active_job.g1j;
ok(kept && kept.months['04/2025'].state === 'saved' && kept.relogins === 1, 'the months saved and the relogin count are kept on the job', kept);
const before = { ...asks };
await runPage(DASH, { fetch: portal({ '042025': 1, '052025': 1, '062025': 1, '072025': 1 }) });
ok(asks['042025'] === before['042025'], 'after the new login the saved month is not asked again', { before, asks });
ok(M.every((p) => saved().includes(p)), 'after the new login the rest are saved', saved());
ok(!storage.gstk_active_job, 'the job ends', storage.gstk_active_job);

// 3. A month the portal never prepares: given up 25 minutes after the last new file, written PENDING with "Pull again".
reset(); asks = {};
storage.gstk_active_job = job();
const t0 = clock;
await runPage(DASH, { fetch: portal({ '042025': 1, '052025': 4, '062025': Infinity, '072025': 1 }) });
const last = statusOf('06/2025') || '';
ok(/^PENDING: the portal had not prepared/.test(last) && /Pull again/.test(last), 'the month never prepared is written PENDING, Pull again', last);
ok(clock - t0 >= 25 * 60 * 1000 && clock - t0 < 40 * 60 * 1000, 'it waited about 25 minutes past the last new file, not more', (clock - t0) / 60000);
ok(saved().length === 3, 'the other three are saved', saved());
ok(!storage.gstk_active_job, 'the job ends', storage.gstk_active_job);

// 4. A passing fault (network) is tried again; five in a row fail the month only.
reset(); asks = {};
storage.gstk_active_job = job();
const flaky = portal({ '042025': 1, '052025': 1, '062025': 1, '072025': 1 });
let n6 = 0;
await runPage(DASH, { fetch: async (u) => { if (String(u).includes('062025') && n6++ < 2 * 3) throw new Error('Failed to fetch'); return flaky(u); } });
ok(saved().includes('06/2025'), 'a month whose ask failed twice is saved on a later round', saved());

console.log(fail ? '\n' + fail + ' failed' : '\nall passed');
process.exit(fail ? 1 : 0);

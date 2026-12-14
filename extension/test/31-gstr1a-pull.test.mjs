// 0.21.4: the GSTR-1A pull (mode gstr1a_pull) for the GSTR-9 Annual Return
// module. The REAL background.js and content.js in Node VM contexts, a fake
// database and a fake portal (same harness as 24). Covers: the mode is queued
// and refused with a bad month; a filed month read section by section from
// api/gstr1a/<section> into the GSTR-1 JSON's shape with its _gstk record and
// the raw summary, never an ARN or date written; a ready GSTR1A file taken
// whole; a month with no GSTR-1A saved as 'No GSTR-1A filed' only on a row
// without an ARN; a failure never over a filed row's status, and reported;
// months before July 2024 never asked of the portal; a session lost goes to
// the login page on the same month.
//   node test/31-gstr1a-pull.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const FILES = {};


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
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set, crypto: globalThis.crypto,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

// ── One page load of content.js on the portal tab (tab 1) ──────────────────
const contentSrc = read('content.js');
const upserts = [];
const reports = [];
let head = null, headFails = false;
const hits = [];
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
    console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date: opts.Date || Date, fetch: opts.fetch, Number, String, Object, Array, DataView, TextDecoder, Uint8Array, ArrayBuffer, atob, btoa, Response, DecompressionStream,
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
      getFiledReturnHead: async () => (headFails ? Promise.reject(new Error('db down')) : clone(head)),
      reportFiledPull: async (p) => { reports.push(clone(p)); return null; },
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
  while (lastHref === null && storage.gstk_active_job && storage.gstk_active_job.step === 'gstr1a_pull' && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 50));
  return document;
}

let fail = 0;
const ok = (cond, name, info) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond || info === undefined ? '' : '\n     ' + JSON.stringify(info))); if (!cond) fail++; };
const reset = () => { calls.length = 0; upserts.length = 0; reports.length = 0; head = null; headFails = false; hits.length = 0; existingFiled = []; for (const k of Object.keys(storage)) delete storage[k]; };
const now = Date.now();
const client = { clientId: 'c1', creds: { user: 'u', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', selectedReturns: [] } };
const job = (extra) => ({ idx: 0, startedAt: now, lastActivityAt: now, tabId: 1, clients: [client], periodIdx: 0, ...extra });
const DASH = 'https://return.gst.gov.in/returns/auth/dashboard';
const G2B = 'https://gstr2b.gst.gov.in/gstr2b/auth/gstr2b/summary';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });


const A = '27AAAAA0000A1Z5';
const SUMMARY = { status: 1, data: { ret_period: '072026', sec_sum: [
  { sec_nm: 'B2B', ttl_rec: 2, cpty_sum: [{ ctin: A, ttl_rec: 2 }] },
  { sec_nm: 'B2CS', ttl_rec: 1 },
  { sec_nm: 'EXP', ttl_rec: 0 },
] } };
const inv = (n) => ({ inum: n, idt: '05-07-2026', val: 118, itms: [{ num: 1, itm_det: { rt: 18, txval: 100, iamt: 18 } }] });
const portal = (opts = {}) => async (url) => {
  const u = String(url);
  hits.push(u);
  if (opts.sessionLost && u.includes('/api/gstr1a/')) return new Response('nope', { status: 401 });
  if (u.includes('/api/formdetails')) {
    if (!u.includes('rtn_typ=GSTR1A')) return json({ status: 0 }, 500);
    if (opts.form === 'error') return json({ status: 0, error: { message: 'Something went wrong' } }, 500);
    return json({ status: 1, data: opts.form === 'NF' ? { status: 'NF' } : opts.form === 'other' ? { rtn_typ: 'GSTR1', status: 'FIL', arn: 'AA-GSTR1' } : { arn: 'AA2407261A', fil_dt: '20-08-2026', status: 'FIL' } });
  }
  if (u.includes('/api/gstr1a/summary')) {
    if (opts.summary === 'nodata') return json({ status: 0, error: { message: 'No data found' } });
    if (opts.summary === 'error') return json({ status: 0, error: { message: 'busy' } }, 500);
    return json(opts.summary || SUMMARY);
  }
  if (u.includes('/offline/download/generate')) {
    if (!u.includes('rtn_typ=GSTR1A')) return json({ status: 0 }, 500);
    return opts.fileUrl ? json({ status: 1, data: { url: [opts.fileUrl] } }) : json({ status: 0, message: 'Request accepted, file will be generated in 20 minutes' });
  }
  if (u.includes('/api/gstr1/')) return json({ status: 0, error: { message: 'GSTR-1 must never be read here' } }, 500);
  if (u.includes('/api/gstr1a/b2b?') && u.includes(A)) return json({ b2b: [{ ctin: A, inv: [inv('A-1'), inv('A-2')] }] });
  if (u.includes('/api/gstr1a/b2cs?')) return json({ b2cs: [{ pos: '24', rt: 5, txval: 100 }] });
  if (u.includes('/api/gstr1a/nil?') || u.includes('/api/gstr1a/hsn') || u.includes('/api/gstr1a/doc')) return json({ status: 0, error: { message: 'No Data Found' } });
  return json({ status: 0, error: { message: 'unknown route' } }, 404);
};
function zipOf(obj) {
  const data = Buffer.from(JSON.stringify(obj));
  const name = Buffer.from('returns_072026_R1A.json');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(0, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(0, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const cdOff = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, name, data, cd, name, eocd]).toString('base64');
}
const G1A = (extra) => job({ mode: 'gstr1a_pull', step: 'gstr1a_pull', ...extra });

// 1. Background: queued, and a bad month refused.
reset();
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr1a_pull', period_month: '07/2026', period_months: ['07/2026', '08/2026'] });
ok(storage.gstk_active_job && storage.gstk_active_job.mode === 'gstr1a_pull' && storage.gstk_active_job.periods.join() === '07/2026,08/2026', 'startSectionPull queues the months', storage.gstk_active_job);
reset();
const bad = await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr1a_pull', period_months: ['2026-07'] });
ok(bad && /MM\/YYYY/.test(bad.error || '') && !storage.gstk_active_job, 'a month that is not MM/YYYY is refused', bad);
reset();
const q = await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr1_full_pull', period_months: ['07/2026'], queue: [{ mode: 'gstr1a_pull', period_months: ['07/2026'] }] });
ok(q && q.data && q.data.queued === 1, 'it may be queued in a Pull', q);

// 2. A filed month, no file yet: section by section, the GSTR-1 shape, the summary kept.
reset();
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026', '08/2026'] });
await runPage(DASH, { fetch: portal() });
const jul = upserts.find((a) => a[1] === '07/2026' && a[2] === 'GSTR1A');
const fj = jul && jul[3].full_json;
ok(fj && fj.b2b[0].inv.length === 2 && fj.b2cs.length === 1, 'B2B (by counterparty) and B2CS read under the GSTR-1 keys', fj);
ok(fj && fj._gstk.source === 'sections' && fj._gstk.complete === true && fj._gstk.mode === 'gstr1a_pull' && fj._gstk.sections.B2B.read === 2 && fj._gstk.sections.B2B.api === 'gstr1a/b2b', 'record: sections, complete, the address that answered', fj && fj._gstk);
ok(fj && fj._gstk.summary && fj._gstk.summary.sec_sum.length === 3, 'the raw summary is kept at _gstk.summary', fj && fj._gstk.summary);
ok(jul && jul[3].status === 'Filed' && !('arn' in jul[3]) && !('filed_date' in jul[3]) && jul[3].full_json_pulled_at && jul[3].pulled_at && jul[3].summary.outcome === 'ok', 'Filed; ARN and date never written by this mode', jul && jul[3]);
ok(fj && fj._gstk.form && fj._gstk.form.arn === 'AA2407261A', 'what the form details said is kept in _gstk.form', fj && fj._gstk.form);
ok(!hits.some((u) => u.includes('/api/gstr1/')) && !hits.some((u) => u.includes('gstr1a/exp')), 'GSTR-1 never read; a section with 0 records not asked for');
ok(storage.gstk_active_job.period === '08/2026' && storage.gstk_active_job.g1aApi.B2B === 'b2b', 'next month, the address kept', storage.gstk_active_job);

// 3. A ready GSTR1A file is taken whole.
reset();
FILES['https://files.test/g1a'] = zipOf({ gstin: '24ABCDE1234F1Z5', fp: '072026', b2b: [{ ctin: A, inv: [inv('A-1'), inv('A-2')] }] });
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ fileUrl: 'https://files.test/g1a' }) });
const f3 = upserts.find((a) => a[1] === '07/2026');
ok(f3 && f3[3].full_json._gstk.source === 'file' && f3[3].full_json.b2b[0].inv.length === 2 && !hits.some((u) => u.includes('gstr1a/b2b')), 'the file is taken whole', f3 && f3[3].full_json._gstk);

// 4. No GSTR-1A (form NF), row without an ARN: 'No GSTR-1A filed'.
reset();
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026', '08/2026'] });
await runPage(DASH, { fetch: portal({ form: 'NF', summary: 'nodata' }) });
const n4 = upserts.find((a) => a[1] === '07/2026');
ok(n4 && n4[3].status === 'No GSTR-1A filed' && n4[3].full_json._gstk.source === 'none' && n4[3].full_json._gstk.complete === true && Object.keys(n4[3].full_json._gstk.sections).length === 0, "no GSTR-1A: status and an empty record", n4);
ok(!('arn' in n4[3]) && storage.gstk_active_job.period === '08/2026' && !reports.length, 'no ARN touched, next month, nothing reported as failed', { n4, reports });

// 5. The same with a row holding an ARN: nothing over it, the conflict reported.
reset(); head = { arn: 'AA2407261A', status: 'Filed' };
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ form: 'error', summary: 'nodata' }) });
const n5 = upserts.find((a) => a[1] === '07/2026');
ok(n5 && !('status' in n5[3]) && !('full_json' in n5[3]) && n5[3].summary.outcome === 'conflict', 'a filed row keeps its status and figures', n5);
ok(reports.length === 1 && reports[0].returnType === 'GSTR-1A' && reports[0].outcome === 'failed', 'and the read is reported', reports);

// 6. Summary unavailable: PULL FAILED only on a row without an ARN; reported.
reset();
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ form: 'error', summary: 'error' }) });
const n6 = upserts.find((a) => a[1] === '07/2026');
ok(n6 && /^PULL FAILED: GSTR-1A summary unavailable/.test(n6[3].status) && !('full_json' in n6[3]) && reports.length === 1, 'failure: PULL FAILED, reported', { n6, reports });
reset(); head = { arn: 'AA2407261A', status: 'Filed' };
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ form: 'error', summary: 'error' }) });
const n6b = upserts.find((a) => a[1] === '07/2026');
ok(n6b && !('status' in n6b[3]) && n6b[3].summary.outcome === 'failed' && reports.length === 1, 'never over a Filed row', n6b);
reset(); headFails = true;
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ form: 'error', summary: 'error' }) });
const n6c = upserts.find((a) => a[1] === '07/2026');
ok(n6c && !('status' in n6c[3]), 'a row that cannot be read is treated as filed', n6c);

// 7. Form details answering for GSTR-1 are not taken.
reset();
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026'] });
await runPage(DASH, { fetch: portal({ form: 'other' }) });
const n7 = upserts.find((a) => a[1] === '07/2026');
ok(n7 && n7[3].status === 'Figures pulled (filing not confirmed)' && /GSTR1/.test(n7[3].full_json._gstk.formProblem) && !n7[3].full_json._gstk.form, "the GSTR-1's answer is not the GSTR-1A's", n7 && n7[3]);

// 8. Before July 2024: not asked of the portal.
reset();
storage.gstk_active_job = G1A({ period: '06/2024', periods: ['06/2024', '07/2024'] });
await runPage(DASH, { fetch: portal() });
const n8 = upserts.find((a) => a[1] === '06/2024');
ok(n8 && n8[3].status === 'No GSTR-1A filed' && !hits.length && storage.gstk_active_job.period === '07/2024', 'June 2024: no GSTR-1A, the portal not asked', { n8, hits });

// 9. Session lost: login again, same month, nothing half-read saved.
reset();
storage.gstk_active_job = G1A({ period: '07/2026', periods: ['07/2026', '08/2026'] });
await runPage(DASH, { fetch: portal({ sessionLost: true }) });
ok(/services\/login/.test(lastHref || '') && storage.gstk_active_job.period === '07/2026' && storage.gstk_active_job.step === 'gstr1a_pull', 'a dropped session: login again, same month', { lastHref, job: storage.gstk_active_job });
ok(!upserts.some((a) => a[3].full_json), 'nothing half-read is saved');

console.log(fail ? '\n' + fail + ' FAILED' : '\nall passed');
process.exit(fail ? 1 : 0);

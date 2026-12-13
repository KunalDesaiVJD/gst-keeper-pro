// 0.19.5: e-invoice details (Excel) for a whole year (mode einvoice_year_pull).
// The REAL background.js, content.js and appbridge.js in Node VM contexts, a
// fake database and a fake GSTR-1 page (same harness as 24). Covers: Pull
// queues the months (bad months refused); a month's file is caught and its
// import waited for (imported, docs), then the next month opens from the
// dashboard, never the GSTR-1 JSON; no button, a disabled button, the portal's
// "download history" words, a file not imported; the last month writes
// gstk_einvoice_year_result and ends the job, which appbridge posts as
// __gstkEinvoiceYearDone; a dropped session logs in again at the same month
// and the fourth drop ends the run; a closed tab ends it from the background.
//   node test/25-einvoice-year-pull.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';

async function dbFetch(url, init = {}) {
  const u = String(url);
  const method = init.method || 'GET';
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c1') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c1', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', gst_user_id: 'u', selected_returns: [] }]), { status: 200 });
  }
  throw new Error('fake database has no route for ' + method + ' ' + u);
}

// ── chrome.* shared by the background worker and every page (onChanged fires) ──
const storage = {};
const changeListeners = new Set();
let bgListener = null;
let tabRemoved = null;
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const fire = (changes) => { for (const fn of [...changeListeners]) fn(changes, 'local'); };
const local = {
  get: async (k) => {
    if (k == null) return clone(storage);
    const out = {};
    for (const key of (Array.isArray(k) ? k : [k])) if (key in storage) out[key] = clone(storage[key]);
    return out;
  },
  set: async (o) => { const ch = {}; for (const [k, v] of Object.entries(o)) { ch[k] = { oldValue: storage[k], newValue: clone(v) }; storage[k] = clone(v); } fire(ch); },
  remove: async (k) => { const ch = {}; for (const key of (Array.isArray(k) ? k : [k])) { ch[key] = { oldValue: storage[key] }; delete storage[key]; } fire(ch); },
};
const chromeFor = (tabId) => ({
  storage: { local, onChanged: { addListener: (fn) => changeListeners.add(fn), removeListener: (fn) => changeListeners.delete(fn) } },
  runtime: {
    getManifest: () => JSON.parse(read('manifest.json')),
    sendMessage: (msg, cb) => { bgListener(msg, { tab: { id: tabId }, url: tabId === 1 ? 'https://services.gst.gov.in/services/auth/' : 'https://gst.vjdesai.com/' }, (resp) => cb && cb(resp)); },
    onMessage: { addListener: (fn) => { if (tabId == null) bgListener = fn; } },
    lastError: null,
  },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async () => ({ id: 1 }), update: async () => ({ id: 1, windowId: 1 }), onRemoved: { addListener: (fn) => { tabRemoved = fn; } } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
});

const bg = vm.createContext({
  chrome: chromeFor(null), fetch: dbFetch, console, URL, Response, setTimeout, clearTimeout, setInterval, clearInterval,
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: 'anon', APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

// ── One page load of content.js on the portal tab (tab 1) ──────────────────
// Every wait runs 1000x faster, so the minute's wait for a file is 60 ms.
const fastTimeout = (fn, ms) => setTimeout(fn, Math.max(0, (ms || 0) / 1000));
const contentSrc = read('content.js');
function makeDocument(opts) {
  const byId = {};
  const el = (extra) => ({ style: {}, appendChild() {}, remove() {}, addEventListener() {}, dispatchEvent() {}, focus() {}, blur() {}, click() {},
    querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null, offsetParent: {}, value: '', children: [], closest: () => null, ...extra,
    set textContent(v) { this._t = v; }, get textContent() { return this._t || ''; } });
  const btn = opts.button ? el({ disabled: !!opts.disabled, click: opts.onClick || (() => {}) }) : null;
  if (btn) btn.textContent = 'DOWNLOAD DETAILS FROM E-INVOICES (EXCEL)';
  const alert = opts.said ? el() : null;
  if (alert) alert.textContent = opts.said;
  return {
    getElementById: (id) => byId[id] || null,
    createElement: () => el(),
    querySelector: () => null,
    querySelectorAll: (s) => (s === 'button, a' && btn ? [btn] : /\.alert/.test(s) && alert && opts.saidShown() ? [alert] : []),
    documentElement: { appendChild: (e) => { if (e && e.id) byId[e.id] = e; } },
    body: { appendChild() {}, innerText: '' },
    addEventListener() {},
  };
}
let lastHref = null;
async function runPage(href, opts = {}) {
  const document = makeDocument(opts);
  const location = { get href() { return href; }, set href(v) { lastHref = v; }, get hostname() { return new URL(href).hostname; }, get pathname() { return new URL(href).pathname; }, reload() {} };
  const sandbox = {
    console, setTimeout: fastTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date, Number, String, Object, Array, DataView, TextDecoder, Uint8Array, ArrayBuffer, atob, btoa, Response,
    Map, Set, RegExp, Error, isFinite, parseInt, parseFloat, URL, encodeURIComponent, Blob: class {}, File: class {},
    Event: class { constructor(t) { this.type = t; } }, KeyboardEvent: class { constructor(t) { this.type = t; } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    chrome: chromeFor(1), document, location, addEventListener() {}, removeEventListener() {},
    GSTKdb: {
      whoami: async () => ({ tabId: 1 }), logClientSync: async () => null, logStep: async () => null,
      getPortalPassword: async () => null, focusTab: async () => true, backgroundTab: async () => true,
      einvoiceExcelLatest: async () => opts.latest(),
    },
    jspdf: {},
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
  lastHref = null;
  await vm.runInNewContext(contentSrc, vm.createContext(sandbox), { filename: 'content.js' });
  const until = Date.now() + 10000;
  await new Promise((r) => setTimeout(r, 20));
  while (lastHref === null && storage.gstk_active_job && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 20));
}

let fail = 0;
const ok = (cond, name, info) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond || info === undefined ? '' : '\n     ' + JSON.stringify(info))); if (!cond) fail++; };
const reset = () => { for (const k of Object.keys(storage)) delete storage[k]; };
const client = { clientId: 'c1', creds: { user: 'u', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', selectedReturns: [] } };
const job = (extra) => ({ mode: 'einvoice_year_pull', idx: 0, startedAt: Date.now(), lastActivityAt: Date.now(), tabId: 1, clients: [client], periodIdx: 0, einvYear: { outcomes: [] }, ...extra });
const DASH = 'https://return.gst.gov.in/returns/auth/dashboard';
const G1 = 'https://return.gst.gov.in/returns/auth/gstr1';
const LOGIN = 'https://services.gst.gov.in/services/login';
const FILE = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsDBAoAAAAA';
// The file arrives as the background's download hook writes it; the report's import follows.
const sendsFile = (importRow) => () => { setTimeout(() => {
  local.set({ gstk_einvoice_excel_result: { clientId: 'c1', gstin: '24ABCDE1234F1Z5', period_month: storage.gstk_active_job.period, fileB64: FILE, fileName: 'x.xlsx', at: Date.now(), via: 'download' } });
  if (importRow) state.row = importRow;
}, 5); };
const state = { row: null };
const latest = () => state.row;

// 1. Background: Pull queues the months; a bad month is refused.
reset();
await bgCall('startSectionPull', { clientId: 'c1', mode: 'einvoice_year_pull', period_month: '04/2026', period_months: ['04/2026', '05/2026', '06/2026'], actorId: 'a1' });
const j1 = storage.gstk_active_job;
ok(j1 && j1.mode === 'einvoice_year_pull' && j1.periods.join() === '04/2026,05/2026,06/2026' && j1.period === '04/2026' && j1.step === 'login' && j1.einvYear && j1.einvYear.outcomes.length === 0 && j1.actorId === 'a1', 'startSectionPull queues the months, outcomes on the job', j1);
reset();
const bad = await bgCall('startSectionPull', { clientId: 'c1', mode: 'einvoice_year_pull', period_months: ['2026-04'] });
ok(bad && !bad.data && /MM\/YYYY/.test(bad.error || '') && !storage.gstk_active_job, 'a month not MM/YYYY is refused', bad);

// 2. April: the file comes, the import is recorded: imported, on to May on the dashboard.
reset(); state.row = { status: 'ok', pulled_at: 'old', docs_found: 1 };
storage.gstk_active_job = job({ step: 'einvyr_excel', period: '04/2026', periods: ['04/2026', '05/2026', '06/2026'] });
await runPage(G1, { button: true, latest, onClick: sendsFile({ status: 'ok', pulled_at: 'new', docs_found: 7, message: '' }) });
const j2 = storage.gstk_active_job;
const o2 = j2 && j2.einvYear.outcomes[0];
ok(o2 && o2.period === '04/2026' && o2.status === 'imported' && o2.docs === 7, 'April imported with its docs', j2 && j2.einvYear);
ok(j2 && j2.step === 'einvyr_dash' && j2.periodIdx === 1 && j2.period === '05/2026' && lastHref === DASH, 'on to May, from the dashboard (never einvoice_pull)', { step: j2 && j2.step, lastHref });

// 3. May (the dashboard opened its GSTR-1): no button.
storage.gstk_active_job.step = 'einvyr_excel';
await runPage(G1, { latest });
const j3 = storage.gstk_active_job;
ok(j3 && j3.einvYear.outcomes[1].status === 'no_button' && j3.period === '06/2026', 'May: no button, on to June', j3 && j3.einvYear);

// 4. June (the last): disabled; the run ends with every month, the job cleared.
storage.gstk_active_job.step = 'einvyr_excel';
await runPage(G1, { button: true, disabled: true, latest });
const r4 = storage.gstk_einvoice_year_result;
ok(r4 && r4.ok === true && r4.clientId === 'c1' && r4.periods.map((o) => o.period + ':' + o.status).join() === '04/2026:imported,05/2026:no_button,06/2026:disabled', 'the last month writes the year result', r4);
ok(!storage.gstk_active_job, 'and the job ends');

// 5. The portal says the file is prepared under download history: portal_said, its words kept.
reset(); state.row = null;
storage.gstk_active_job = job({ step: 'einvyr_excel', period: '07/2026', periods: ['07/2026', '08/2026'] });
let shown = false;
await runPage(G1, { button: true, latest, onClick: () => { shown = true; }, said: 'More than 500 e-invoices: your request is accepted, download from E-invoice download history', saidShown: () => shown });
const o5 = storage.gstk_active_job && storage.gstk_active_job.einvYear.outcomes[0];
ok(o5 && o5.status === 'portal_said' && /download history/.test(o5.note) && /upload the ZIP/.test(o5.note), 'portal_said with the portal\'s words', o5);

// 6. August: downloaded but the import not recorded.
state.row = { status: 'ok', pulled_at: 'same', docs_found: 3 };
storage.gstk_active_job.step = 'einvyr_excel';
await runPage(G1, { button: true, latest, onClick: sendsFile(null) });
const r6 = storage.gstk_einvoice_year_result;
ok(r6 && r6.periods[1].status === 'downloaded_not_imported' && r6.periods[1].docs === null, 'August: downloaded, not imported', r6 && r6.periods);

// 7. A dropped session: login again, same month; the fourth drop ends the run.
reset();
storage.gstk_active_job = job({ step: 'einvyr_dash', period: '05/2026', periods: ['04/2026', '05/2026', '06/2026'], periodIdx: 1,
  einvYear: { outcomes: [{ period: '04/2026', status: 'imported', note: '', docs: 2 }] } });
await runPage(LOGIN.replace('login', 'error'), { latest });
const j7 = storage.gstk_active_job;
ok(j7 && j7.step === 'login' && j7.period === '05/2026' && j7.periodIdx === 1 && j7.einvYear.relogins === 1 && lastHref === LOGIN, 'a drop: login again at the same month', j7);
j7.step = 'einvyr_excel'; j7.einvYear.relogins = 3; storage.gstk_active_job = j7;
await runPage(LOGIN.replace('login', 'error'), { latest });
const r7 = storage.gstk_einvoice_year_result;
ok(r7 && r7.ok === false && /kept dropping/.test(r7.stopped) && r7.periods.length === 3 && r7.periods[0].status === 'imported'
  && r7.periods[1].status === 'failed' && /click Pull again on the report to fetch the remaining months/.test(r7.periods[2].note) && !storage.gstk_active_job,
  'the fourth drop ends the run, the months not reached failed', r7);

// 8. appbridge posts the year result to the app page and removes it.
const posted = [];
const page = vm.createContext({
  chrome: chromeFor(2), console, location: { origin: 'https://gst.vjdesai.com' }, setTimeout, clearTimeout,
  window: { addEventListener() {}, postMessage: (m, o) => posted.push({ m, o }) },
  document: { addEventListener() {}, readyState: 'complete' },
});
vm.runInContext(read('config.js'), page, { filename: 'config.js' }); // the manifest loads it first
vm.runInContext(read('appbridge.js'), page, { filename: 'appbridge.js' });
await local.set({ gstk_einvoice_year_result: { ok: true, clientId: 'c1', periods: [{ period: '04/2026', status: 'imported', note: '', docs: 1 }], at: 1 } });
await new Promise((r) => setTimeout(r, 20));
const p8 = posted.find((p) => p.m && p.m.__gstkEinvoiceYearDone);
ok(p8 && p8.o === 'https://gst.vjdesai.com' && p8.m.__gstkEinvoiceYearDone.periods[0].status === 'imported' && !storage.gstk_einvoice_year_result, 'appbridge posts __gstkEinvoiceYearDone and removes the key', posted.map((p) => Object.keys(p.m || {})));

// 9. The portal tab closed: the background ends the run with what it did.
reset(); posted.length = 0;
storage.gstk_active_job = job({ step: 'einvyr_excel', period: '05/2026', periods: ['04/2026', '05/2026'], periodIdx: 1,
  einvYear: { outcomes: [{ period: '04/2026', status: 'no_file', note: 'x', docs: null }] } });
tabRemoved(1);
await new Promise((r) => setTimeout(r, 300));
await new Promise((r) => setTimeout(r, 50));
// appbridge (still loaded from 8) posts it and removes the key.
const r9 = (posted.filter((p) => p.m && p.m.__gstkEinvoiceYearDone).pop() || { m: {} }).m.__gstkEinvoiceYearDone;
ok(r9 && r9.tabClosed === true && r9.ok === false && r9.periods.map((o) => o.status).join() === 'no_file,failed' && !storage.gstk_active_job, 'a closed tab ends the run', r9);

console.log(fail ? '\n' + fail + ' FAILED' : '\nall passed');
process.exit(fail ? 1 : 0);

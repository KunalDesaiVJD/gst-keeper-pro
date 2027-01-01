// 0.20.0: a Reports Hub Pull's several jobs, run in order (job.pullQueue).
// The REAL background.js, content.js and appbridge.js in Node VM contexts, a
// fake database (same harness as 25). Covers: startSectionPull takes the
// queue (queued count, bad entries left out with why); a job that ends goes on
// with the next: the same client from a logged-in page (step login, no logout),
// another client through the logout page; a refused login skips that client's
// jobs; the end publishes every result; a stop (or a closed tab) reports the
// running job failed and the rest not run; appbridge posts exactly
// __gstkPullQueueProgress / __gstkPullQueueDone; a database without pulled_at
// is written without it.
//   node test/27-pull-queue.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
const filedPatches = [];

async function dbFetch(url, init = {}) {
  const u = String(url);
  const method = init.method || 'GET';
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c1') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c1', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', gst_user_id: 'u', selected_returns: [] }]), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c2') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c2', name: 'FICTIONAL FABRICS UNIT 2', gstin: '27ABCDE1234F1Z3', gst_user_id: 'u2', selected_returns: [] }]), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c3') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c3', name: 'NO LOGIN LTD', gstin: '27ABCDE1234F1Z4', gst_user_id: null, selected_returns: [] }]), { status: 200 });
  }
  // upsertFiledReturn on a database without pulled_at (test 7)
  if (u.startsWith(DB + '/rest/v1/gst_filed_returns?client_id=eq.c1') && method === 'GET') return new Response('[{"id":"r1"}]', { status: 200 });
  if (u.startsWith(DB + '/rest/v1/gst_filed_returns?id=eq.r1') && method === 'PATCH') {
    filedPatches.push(JSON.parse(init.body));
    if ('pulled_at' in JSON.parse(init.body)) return new Response('{"code":"PGRST204","message":"Could not find the \'pulled_at\' column"}', { status: 400 });
    return new Response(null, { status: 204 });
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
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set, crypto: globalThis.crypto,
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
const saved = [];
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
      getFiledReturnHead: async () => null,
      upsertFiledReturn: async (...a) => { saved.push(a); },
      pullQueueNext: (info) => bgCall('pullQueueNext', info).then((r) => r.data),
    },
    jspdf: {},
    ...(opts.fetch ? { fetch: opts.fetch, AbortController } : {}),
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
const tick = () => new Promise((r) => setTimeout(r, 30));

// appbridge on an app page records what it posts.
const posted = [];
const page = vm.createContext({
  chrome: chromeFor(2), console, location: { origin: 'https://gst.vjdesai.com' }, setTimeout, clearTimeout,
  window: { addEventListener() {}, postMessage: (m, o) => posted.push({ m, o }) },
  document: { addEventListener() {}, readyState: 'complete' },
});
vm.runInContext(read('config.js'), page, { filename: 'config.js' }); // the manifest loads it first
vm.runInContext(read('appbridge.js'), page, { filename: 'appbridge.js' });
const progress = () => posted.filter((p) => p.m && p.m.__gstkPullQueueProgress).map((p) => p.m.__gstkPullQueueProgress);
const done = () => (posted.filter((p) => p.m && p.m.__gstkPullQueueDone).pop() || { m: {} }).m.__gstkPullQueueDone;

// 1. The Pull carries a queue: accepted ones counted, bad ones left out with why.
reset(); posted.length = 0;
const r1 = await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_month: '04/2025', period_months: ['04/2025', '05/2025'], actorId: 'a1', label: 'GSTR-3B of Apr-May 2025',
  queue: [
    { mode: 'gstr1_pull', period_months: ['04/2025'], label: 'GSTR-1 of Apr 2025' },
    { clientId: 'c2', mode: 'gstr3b_pull', period_months: ['04/2025'], label: 'GSTR-3B of the other GSTIN' },
    { mode: 'gstr1_upload', period_months: ['04/2025'] },
    { mode: 'gstr1_pull', period_months: ['2025-04'] },
    { clientId: 'c3', mode: 'gstr1_pull', period_months: ['04/2025'] },
    { mode: 'gstr1_pull' },
    'junk',
  ] });
const j1 = storage.gstk_active_job;
ok(r1.ok && r1.data.queued === 2 && r1.data.queueDropped.length === 5, 'queued 2, 5 left out', r1);
ok(j1 && j1.pullQueue && j1.pullQueue.items.length === 3 && j1.pullQueue.items[0].state === 'started' && j1.pullQueue.items[1].state === 'pending'
  && j1.pullQueue.items[2].creds.user === 'u2' && j1.mode === 'gstr3b_pull' && j1.step === 'login', 'the job keeps the queue', j1 && j1.pullQueue);
await tick();
ok(progress().length === 1 && JSON.stringify(progress()[0]) === JSON.stringify({ index: 0, total: 3, label: 'GSTR-3B of Apr-May 2025', mode: 'gstr3b_pull', state: 'started' }), 'the first job started is posted, exact shape', progress());

// 2. appbridge answers the Pull with queued.
let pageListener = null;
const page2posted = [];
const page2 = vm.createContext({
  chrome: chromeFor(3), console, location: { origin: 'https://gst.vjdesai.com' }, setTimeout, clearTimeout,
  window: { addEventListener: (t, fn) => { if (t === 'message') pageListener = fn; }, postMessage: (m) => page2posted.push(m) },
  document: { addEventListener() {}, readyState: 'complete' },
});
vm.runInContext(read('config.js'), page2, { filename: 'config.js' }); // the manifest loads it first
vm.runInContext(read('appbridge.js'), page2, { filename: 'appbridge.js' });
reset();
pageListener({ source: page2.window, origin: 'https://gst.vjdesai.com', data: { __gstkPullSection: { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }] } } });
await tick(); await tick();
const res2 = page2posted.find((m) => m.__gstkPullSectionResult);
ok(res2 && res2.__gstkPullSectionResult.ok === true && res2.__gstkPullSectionResult.queued === 1, '__gstkPullSectionResult says queued', page2posted);

// 3. The first job ends (step done): the same client goes on from a logged-in page.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], actorId: 'a1',
  queue: [{ mode: 'gstr1_pull', period_months: ['04/2025', '05/2025'], label: 'GSTR-1' }, { clientId: 'c2', mode: 'gstr3b_pull', period_months: ['04/2025'], label: 'other GSTIN' }] });
storage.gstk_active_job.step = 'done';
await runPage('https://return.gst.gov.in/returns/auth/dashboard', {});
const j3 = storage.gstk_active_job;
ok(j3 && j3.mode === 'gstr1_pull' && j3.step === 'login' && j3.periods.join() === '04/2025,05/2025' && j3.periodIdx === 0 && j3.clients[0].clientId === 'c1'
  && j3.actorId === 'a1' && j3.tabId === 1 && lastHref === 'https://services.gst.gov.in/services/auth/fowelcome', 'same client: on to GSTR-1 from a logged-in page, no logout', { j3, lastHref });
const p3 = progress();
ok(p3.some((p) => p.index === 0 && p.state === 'done') && p3.some((p) => p.index === 1 && p.state === 'started' && p.label === 'GSTR-1'), 'done and started posted', p3);

// 4. That job ends with a red banner (a hard stop): failed; another client goes through the logout page.
storage.gstk_active_job.step = 'done';
storage.gstk_active_job.pqFail = 'The portal session kept dropping on gstr1_pull (05/2025).';
await runPage('https://return.gst.gov.in/returns/auth/dashboard', {});
const j4 = storage.gstk_active_job;
ok(j4 && j4.mode === 'gstr3b_pull' && j4.step === 'logout' && j4.clients[0].clientId === 'c2' && j4.clients[0].creds.user === 'u2'
  && lastHref === 'https://services.gst.gov.in/services/logout', 'another client: logout, then its own login', { j4, lastHref });
ok(progress().some((p) => p.index === 1 && p.state === 'failed' && /kept dropping/.test(p.note)), 'the failed job says why', progress());

// 5. The last job ends: the Pull is done, every result published, the job removed.
storage.gstk_active_job.step = 'done';
await runPage('https://return.gst.gov.in/returns/auth/dashboard', {});
await tick();
const d5 = done();
ok(!storage.gstk_active_job && d5 && d5.results.map((r) => r.index + ':' + r.state).join() === '0:done,1:failed,2:done', 'done: every result', d5);
ok(d5 && Object.keys(d5).join() === 'results' && !storage.gstk_pull_queue_done, '__gstkPullQueueDone { results } and the key removed', d5);

// 6. A refused login skips that client's queued jobs.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'],
  queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }, { clientId: 'c2', mode: 'gstr1_pull', period_months: ['04/2025'] }] });
const q6 = storage.gstk_active_job.pullQueue.id;
const r6 = (await bgCall('pullQueueNext', { queueId: q6, outcome: 'failed', note: 'refused', refusedClientIds: ['c1'] })).data;
await tick();
ok(r6.next && r6.next.index === 2 && !r6.next.sameClient && storage.gstk_active_job.clients[0].clientId === 'c2', 'c1 refused: its GSTR-1 not run, on to c2', r6);
ok(progress().some((p) => p.index === 1 && p.state === 'not_run' && /refused/.test(p.note)), 'the skipped job is not run', progress());

// 7. Stopped (the popup): the running job failed, the rest not run.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'],
  queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }, { mode: 'gstr2b_pull', period_months: ['04/2025'] }] });
const s7 = await bgCall('pullQueueStop', 'the pull was stopped from the extension popup');
await tick();
const d7 = done();
ok(s7.data === true && d7 && d7.results.map((r) => r.state).join() === 'failed,not_run,not_run' && /popup/.test(d7.results[1].note), 'a stop: failed, not run, not run', d7);

// 8. The CAPTCHA cancelled in the tab (clearJob stopped): the rest not run, the job removed.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }] });
const q8 = storage.gstk_active_job.pullQueue.id;
const r8 = (await bgCall('pullQueueNext', { queueId: q8, outcome: 'stopped', note: 'the CAPTCHA was cancelled in the portal tab' })).data;
await tick();
ok(r8.next === null && !storage.gstk_active_job && done().results.map((r) => r.state).join() === 'failed,not_run', 'stopped in the tab: the rest not run', done());

// 9. The portal tab closed.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }] });
tabRemoved(1);
await tick(); await tick();
ok(!storage.gstk_active_job && done() && done().results.map((r) => r.state).join() === 'failed,not_run' && /tab was closed/.test(done().results[1].note), 'a closed tab: the rest not run', done());

// 10. Another start takes the slot: the queued Pull reports the rest not run.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }] });
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr1_pull', period_months: ['04/2025'] });
await tick();
ok(done() && done().results[1].state === 'not_run' && /another portal job/.test(done().results[1].note) && !storage.gstk_active_job.pullQueue, 'replaced by another start: not run', done());

// 11. No queue: queued 0 and no queue messages.
reset(); posted.length = 0;
const r11 = await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'] });
await tick();
ok(r11.data.queued === 0 && !storage.gstk_active_job.pullQueue && progress().length === 0, 'no queue: queued 0, nothing posted', r11);

// 12. pulled_at on a database without the column: written again without it.
filedPatches.length = 0;
const r12 = await bgCall('upsertFiledReturn', 'c1', '04/2025', 'GSTR3B', { status: 'Filed', updated_at: 'x', pulled_at: 'y' });
ok(r12.ok && filedPatches.length === 2 && 'pulled_at' in filedPatches[0] && !('pulled_at' in filedPatches[1]) && filedPatches[1].status === 'Filed', 'no pulled_at column: saved without it', { r12, filedPatches });

// ── 0.21.17: the one Pull for 9/9C ──────────────────────────────────────────
// 13. retry: a job that failed is tried once more after the others, for its failed months alone; then the Pull ends.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025', '05/2025', '06/2025'], retry: true, label: '3B',
  queue: [{ mode: 'annual_pdf_pull', period_months: ['03/2025'], label: 'PDF' }, { mode: 'cashledger', period_months: ['04/2025'], label: 'cash' }, { mode: 'annual_pdf_pull', period_months: ['04/2025'] }] });
ok(storage.gstk_active_job.pullQueue.items.length === 3 && storage.gstk_active_job.pullQueue.dropped.length === 1, 'the filed PDF pull is queued, by its closing March only', storage.gstk_active_job.pullQueue);
const q13 = storage.gstk_active_job.pullQueue.id;
const n13 = async (o) => (await bgCall('pullQueueNext', { queueId: q13, ...o })).data;
const a13 = await n13({ outcome: 'failed', note: 'May', failPeriods: ['05/2025'] });
const b13 = await n13({ outcome: 'done' });
const c13 = await n13({ outcome: 'failed', note: 'cash' });
ok(a13.next.index === 1 && b13.next.index === 2 && c13.next.index === 0 && storage.gstk_active_job.mode === 'gstr3b_pull'
  && storage.gstk_active_job.periods.join() === '05/2025' && storage.gstk_active_job.clients[0].creds.user === 'u', 'after the last job the failed month alone is asked again', storage.gstk_active_job);
const d13 = await n13({ outcome: 'done' });
ok(d13.next.index === 2 && storage.gstk_active_job.periods.join() === '04/2025', 'then the other failed job, whole', d13);
const e13 = await n13({ outcome: 'failed', note: 'cash again' });
await tick();
ok(e13.next === null && !storage.gstk_active_job && done().results.slice(0, 3).map((r) => r.state).join() === 'done,done,failed' && !done().results[0].note, 'tried twice, never a third time', done());

// 14. Without retry a failed job is not tried again (every other Pull, as before).
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr3b_pull', period_months: ['04/2025'], queue: [{ mode: 'gstr1_pull', period_months: ['04/2025'] }] });
const q14 = storage.gstk_active_job.pullQueue.id;
await bgCall('pullQueueNext', { queueId: q14, outcome: 'failed' });
ok((await bgCall('pullQueueNext', { queueId: q14, outcome: 'done' })).data.next === null, 'no retry unless asked');

// 14b. A Pull of one job asked with retry is a queue of one: the app hears its end.
reset(); posted.length = 0;
await bgCall('startSectionPull', { clientId: 'c1', mode: 'drc03', retry: true, queue: [], label: 'DRC-03' });
const q14b = storage.gstk_active_job.pullQueue;
ok(q14b && q14b.items.length === 1, 'one job, one queue', q14b);
ok((await bgCall('pullQueueNext', { queueId: q14b.id, outcome: 'done' })).data.next === null && !storage.gstk_active_job, 'and it ends');

// 15. Last year's GSTR-9, filed only: not filed = its status saved, nothing opened, the Pull goes on.
const answer = (o) => async (u) => (/formdetails/.test(u) ? new Response(JSON.stringify(o), { status: o.http || 200, headers: { 'content-type': 'application/json' } })
  : /calc/.test(u) ? new Response('{"status":0,"error":{"message":"none"}}', { status: 200 }) : new Response('{}', { status: 200 }));
const lastYear = async (o) => {
  reset(); posted.length = 0; saved.length = 0;
  await bgCall('startSectionPull', { clientId: 'c1', mode: 'gstr9_pull', period_months: ['03/2025'], want: { filedOnly: true }, retry: true, queue: [{ mode: 'cashledger', period_months: ['04/2025'] }] });
  storage.gstk_active_job.step = 'gstr9_pull';
  await runPage('https://return.gst.gov.in/returns2/auth/annualreturn', { fetch: answer(o) });
  await tick();
};
await lastYear({ status: 1, data: { status: 'NF' } });
ok(saved.length === 1 && saved[0][2] === 'GSTR9_STATUS' && saved[0][3].status === 'Not filed', 'not filed: the status row alone is saved', saved);
ok(storage.gstk_active_job && storage.gstk_active_job.mode === 'cashledger' && progress().some((p) => p.index === 0 && p.state === 'done'), 'not filed is not a failure: on to the next job', progress());
await lastYear({ status: 0, error: { message: 'GSTN-EXEC1003' } });
ok(saved[0] && /^PULL FAILED/.test(saved[0][3].status) && progress().some((p) => p.index === 0 && p.state === 'failed'), 'a status that did not come is a failure, never "not filed"', { saved, p: progress() });

console.log(fail ? '\n' + fail + ' FAILED' : '\nall passed');
process.exit(fail ? 1 : 0);

// 0.17.0: every database request from the extension says where it comes from
// and, while a job the app started is running, who started it, so the change
// log (gst_change_log, migration 20261021150000) can name the person. Runs the
// REAL background.js in a Node VM, as 11-session-identity does.
//   - every /rest/v1 request (select, insert, upsert, patch, delete, RPC)
//     carries x-gst-source: extension and an x-gst-request id
//   - with an active job whose actorId is a user id: x-gst-actor is that id
//   - a scheduled job (no actorId) or no job: no x-gst-actor
//   - an actorId that is not a uuid is never sent
//   - the API key headers and Prefer are unchanged; Storage uploads get none
//   - 0.21.6: with a device key stored, every request (REST, RPC, Storage, the
//     popup's own reads) carries x-gst-device; without one, none does, and a
//     refusal says the Chrome is not paired
//   - 0.21.6: the router answers each sender only what it needs
//   - every job the app starts (through the real appbridge.js and start
//     functions) and every agent job keeps the person's id, and the pull's
//     writes carry it; without one, no one is named
//   node test/17-actor-headers.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
const ANON = 'anon-key';
const GITA = '10000000-0000-0000-0000-000000000002';

const calls = [];
const CLIENT = { id: 'c1', name: 'SUNRISE TRADERS', gstin: '24AAAAA0000A1Z5', gst_user_id: 'sunrise_gst', selected_returns: ['GSTR-1', 'GSTR-3B'] };
async function dbFetch(url, init = {}) {
  const u = String(url);
  calls.push({ method: init.method || 'GET', url: u, headers: { ...(init.headers || {}) } });
  if (u.startsWith(DB + '/rest/v1/rpc/')) return new Response('{"ok":true}', { status: 200 });
  if ((init.method || 'GET') === 'GET' && u.startsWith(DB + '/rest/v1/clients?')) return new Response(JSON.stringify([CLIENT]), { status: 200 });
  if ((init.method || 'GET') === 'GET') return new Response('[]', { status: 200 });
  return new Response(null, { status: 201 });
}

const storage = {};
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
let bgListener = null;
const chromeStub = {
  storage: { local, onChanged: { addListener() {}, removeListener() {} } },
  runtime: {
    id: 'gstk-ext',
    getManifest: () => JSON.parse(read('manifest.json')),
    sendMessage: () => {},
    onMessage: { addListener: (fn) => { bgListener = fn; } },
    lastError: null,
  },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async () => ({ id: 1 }), update: async () => ({ id: 1, windowId: 1 }), onRemoved: { addListener() {} } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
};
const bg = vm.createContext({
  chrome: chromeStub, fetch: dbFetch, console, URL, Response, setTimeout, clearTimeout, setInterval, clearInterval,
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set, AbortController,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

let fail = 0;
const ok = (cond, name) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fail++; };
const restCalls = () => calls.filter((c) => c.url.startsWith(DB + '/rest/v1/'));

// 0.21.13: the ledger save is one call (portal_pull_replace); a database without
// it (404) gets the delete and insert of before, whose headers are checked too.
const serve = bg.fetch;
bg.fetch = async (url, init) => {
  const r = await serve(url, init);
  return String(url).includes('/rpc/portal_pull_replace') ? new Response('{"code":"PGRST202","message":"Could not find the function"}', { status: 404 }) : r;
};

const version = JSON.parse(read('manifest.json')).version;
ok(version === '0.21.17', 'manifest is 0.21.17 (0.17.0 brought these headers; 0.18.x adds the Table 8A pull, the appeal files, the GSTR-1 upload watch and the ledger read by tax period; 0.19.0 the vendor GSTIN lookup; 0.19.1 the full GSTR-1 pull; 0.19.2 the vendor lookup on the portal\'s own Search Taxpayer page; 0.19.3 its run ledger and the public page fallback; 0.19.5 the e-invoice details for a whole year; 0.19.6 the IRP e-invoice status lookup; 0.19.7 its reading of the live IRP page; 0.19.8 the large GSTR-2B read in parts; 0.19.9 both together; 0.20.0 a Pull\'s queued jobs and the pulled_at stamp; 0.20.1 the 2A read three suppliers at a time; 0.20.2 the GSTR-9 / 9C filed status; 0.20.3 one client\'s filed GSTR-9 / 9C PDF; 0.21.0 the portal password read with this Chrome\'s device key; 0.21.1 an unpaired Chrome told so; 0.21.2 the filed GSTR-9 tables 4, 5, 9, 10 and 14 for GSTR-9C; 0.21.4 the GSTR-1A figures; 0.21.5 the app address from config.js, one build per firm; 0.21.6 the device key on every request and the senders checked; 0.21.7 the self-reload; 0.21.8 a reco pull that saved nothing says why; 0.21.9 a filed-return PDF waited for longer, clicked again, and the portal\'s message kept; 0.21.10 a reversal ledger month with no data saved as nil after the 12 months before are checked; 0.21.11 the GSTR-9 HSN summary, Tables 17 and 18, with the system-computed figures; 0.21.12 the GSTR-2A amendments; 0.21.13 a failed pull that keeps the figures held; 0.21.14 the vendor filing table asked by financial year; 0.21.15 the filed GSTR-9 with nothing reversed; 0.21.16 the portal\'s file button held until the GSTR-9 / 9C working is locked; 0.21.17 the one Pull for 9/9C)');

// 1. A job the app started: every write names the app user.
await local.set({ gstk_active_job: { mode: 'filing', actorId: GITA, tabId: 1 } });
calls.length = 0;
// Merged with 0.15.0 / 0.16.0: a filed return and a reco pull are recorded
// through RPCs (filing_record_pull, reco_record_pull); the upsert is the
// refund applications' (Prefer: resolution=merge-duplicates).
await bgCall('recordFiledPull', { clientId: 'c1', returnType: 'GSTR-3B', periodMonth: '09/2026', arn: 'AA240926000001X', actorId: GITA });
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: true, igst: 1, cgst: 0, sgst: 0, description: 'x' }]);
await bgCall('replaceRefundApplications', 'c1', [{ client_id: 'c1', portal_key: 'k1', arn: 'AA2409260000001', status: 'Open' }], '2026-10-21T10:00:00Z', { complete: false });
await bgCall('recordRecoPull', { reco: 'suspended', clientId: 'c1', period: '09/2026', actorId: GITA, opening: { igst: 10, cgst: 0, sgst: 0 }, utilised: { igst: 0, cgst: 0, sgst: 0 }, drc: { igst: 0, cgst: 0, sgst: 0 } });
await bgCall('runSweep', 'c1');
const during = restCalls();
ok(during.length >= 4, `requests made (${during.length})`);
ok(during.every((c) => c.headers['x-gst-source'] === 'extension'), 'every request: x-gst-source extension');
ok(during.every((c) => c.headers['x-gst-actor'] === GITA), 'every request: the app user who started the job');
ok(during.every((c) => /^extension 0\.21\.16 [0-9a-f]{1,8}$/.test(c.headers['x-gst-request'] || '')), 'every request: a request id naming the version');
ok(during.every((c) => c.headers.apikey === ANON && c.headers.Authorization === 'Bearer ' + ANON), 'the key headers unchanged');
ok(during.some((c) => c.method === 'DELETE') && during.some((c) => c.method === 'POST'), 'deletes and inserts both carry them');
const upsertCall = during.find((c) => /resolution=merge-duplicates/.test(c.headers.Prefer || ''));
ok(!!upsertCall && upsertCall.headers['x-gst-actor'] === GITA, 'an upsert keeps its Prefer and carries the actor');
ok(during.some((c) => c.url.includes('/rpc/') && c.headers['x-gst-actor'] === GITA), 'an RPC carries the actor');

// 2. A scheduled job (no person) or no job at all: no actor.
await local.set({ gstk_active_job: { mode: 'notices', actorId: null, scheduled: true } });
calls.length = 0;
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: false, igst: 2, cgst: 0, sgst: 0, description: 'y' }]);
ok(restCalls().length > 0 && restCalls().every((c) => !('x-gst-actor' in c.headers) && c.headers['x-gst-source'] === 'extension'),
  'a scheduled job: source only, no actor');
await local.remove('gstk_active_job');
calls.length = 0;
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: false, igst: 3, cgst: 0, sgst: 0, description: 'z' }]);
ok(restCalls().length > 0 && restCalls().every((c) => !('x-gst-actor' in c.headers)), 'no job: no actor');

// 3. Only a user id is ever sent as the actor.
await local.set({ gstk_active_job: { mode: 'filing', actorId: 'Gita <script>', tabId: 1 } });
calls.length = 0;
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: false, igst: 4, cgst: 0, sgst: 0, description: 'w' }]);
ok(restCalls().length > 0 && restCalls().every((c) => !('x-gst-actor' in c.headers)), 'an actorId that is not a uuid is not sent');

// 4. Storage (the return PDF upload) is another API: none of these headers.
await local.set({ gstk_active_job: { mode: 'filing', actorId: GITA, tabId: 1 } });
calls.length = 0;
await bgCall('uploadPdf', 'c1/x.pdf', 'data:application/pdf;base64,JVBERi0=');
const up = calls.find((c) => c.url.includes('/storage/v1/'));
ok(!!up && !('x-gst-actor' in up.headers) && !('x-gst-source' in up.headers), 'storage uploads: no actor headers');

// 5. The popup's own reads (db.js) say they come from the extension.
const dbSrc = read('db.js');
ok((dbSrc.match(/'x-gst-source': 'extension'/g) || []).length === 1 && /restHeaders\(cfg/.test(dbSrc), 'the popup reads carry x-gst-source');

// 5b. 0.21.6: this Chrome's device key on EVERY request to the database.
const KEY = 'd'.repeat(64);
await local.set({ gstk_device_key: KEY, gstk_active_job: { mode: 'filing', actorId: GITA, tabId: 1 } });
calls.length = 0;
await bgCall('recordFiledPull', { clientId: 'c1', returnType: 'GSTR-3B', periodMonth: '09/2026', arn: 'AA240926000001X', actorId: GITA });
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: true, igst: 1, cgst: 0, sgst: 0, description: 'x' }]);
await bgCall('replaceRefundApplications', 'c1', [{ client_id: 'c1', portal_key: 'k1', arn: 'AA2409260000001', status: 'Open' }], '2026-10-21T10:00:00Z', { complete: false });
await bgCall('runSweep', 'c1');
await bgCall('getClients');
await bgCall('uploadPdf', 'c1/x.pdf', 'data:application/pdf;base64,JVBERi0=');
const keyed = calls.filter((c) => c.url.startsWith(DB + '/'));
ok(keyed.some((c) => c.method === 'GET') && keyed.some((c) => c.method === 'DELETE') && keyed.some((c) => c.url.includes('/rpc/'))
  && keyed.some((c) => /merge-duplicates/.test(c.headers.Prefer || '')) && keyed.some((c) => c.url.includes('/storage/v1/')),
  'device key: selects, deletes, RPCs, upserts and Storage all made');
ok(keyed.length > 0 && keyed.every((c) => c.headers['x-gst-device'] === KEY), 'device key: every request carries x-gst-device');
ok(keyed.every((c) => c.headers.apikey === ANON), 'device key: the key headers still sent');
// The popup's reads (db.js restGet / restRpc), in a page that loads config.js.
{
  const popupCalls = [];
  const pctx = vm.createContext({
    chrome: { storage: { local }, runtime: { sendMessage() {} } }, console, Promise, JSON,
    fetch: async (url, init = {}) => { popupCalls.push({ url: String(url), headers: { ...(init.headers || {}) } }); return new Response('[]', { status: 200 }); },
  });
  pctx.globalThis = pctx;
  pctx.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] };
  vm.runInContext(read('db.js'), pctx, { filename: 'db.js' });
  await pctx.GSTKdb.getSyncStatus();
  await pctx.GSTKdb.getAutopilot();
  ok(popupCalls.length === 2 && popupCalls.every((c) => c.headers['x-gst-device'] === KEY && c.headers['x-gst-source'] === 'extension'),
    'device key: the popup\'s reads and RPCs carry it');
  await local.remove('gstk_device_key');
  popupCalls.length = 0;
  pctx.fetch = async (url, init = {}) => { popupCalls.push({ url: String(url), headers: { ...(init.headers || {}) } }); return new Response('{"message":"no session"}', { status: 401 }); };
  let err = null;
  try { await pctx.GSTKdb.getSyncStatus(); } catch (e) { err = e; }
  ok(popupCalls.length === 1 && !('x-gst-device' in popupCalls[0].headers) && err && /not paired/.test(err.message) && /gst\.vjdesai\.com/.test(err.message),
    'no device key: the popup sends none, and a refusal says this Chrome is not paired');
}
// The background without a key: none sent; a refusal says "not paired", not a bare 401.
await local.remove('gstk_device_key');
calls.length = 0;
await bgCall('replaceCreditLedgerTxns', 'c1', '09/2026', [{ is_debit: false, igst: 5, cgst: 0, sgst: 0, description: 'v' }]);
ok(restCalls().length > 0 && restCalls().every((c) => !('x-gst-device' in c.headers)), 'no device key: no x-gst-device sent');
{
  const real = bg.fetch;
  bg.fetch = async (url, init = {}) => { calls.push({ method: init.method || 'GET', url: String(url), headers: { ...(init.headers || {}) } }); return new Response('{"message":"JWT required"}', { status: 401 }); };
  const r = await bgCall('getClients');
  ok(r && r.error && /not paired with GST Keeper/.test(r.error), 'no device key: a refused request says the Chrome is not paired', r);
  await local.set({ gstk_device_key: KEY });
  const r2 = await bgCall('getClients');
  ok(r2 && r2.error && /-> 401/.test(r2.error), 'with a device key, a refusal keeps its status (not the pairing message)', r2);
  await local.remove('gstk_device_key');
  bg.fetch = real;
}
await local.remove('gstk_active_job');

// 5c. 0.21.6: the router answers each kind of sender only what it needs.
{
  const as = (sender, fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, sender, resolve));
  const APP = { tab: { id: 2 }, url: 'https://gst.vjdesai.com/filing-status', frameId: 0 };
  const PORTAL = { tab: { id: 1 }, url: 'https://services.gst.gov.in/services/auth/', frameId: 0 };
  const EVIL = { tab: { id: 3 }, url: 'https://gst.vjdesai.com.evil.example/' };
  const notAllowed = (r) => r && /not allowed from this page/.test(r.error || '');
  ok(notAllowed(await as(APP, 'replaceCreditLedgerTxns', 'c1', '09/2026', [])), 'router: the app may not write portal data');
  ok(notAllowed(await as(APP, 'getClients')), 'router: the app may not read the clients through the extension');
  ok(notAllowed(await as(APP, 'runnerSet', { enabled: true })), 'router: the app may not switch the scheduled runner');
  ok(notAllowed(await as(PORTAL, 'startSectionPull', { clientId: 'c1', mode: 'cashledger', period_month: '09/2026' })), 'router: a portal page may not start jobs');
  ok(notAllowed(await as(PORTAL, 'runnerSet', { enabled: true })), 'router: a portal page may not switch the scheduled runner');
  ok(notAllowed(await as(PORTAL, 'getClients')), 'router: a portal page may not list the clients');
  ok(notAllowed(await as(EVIL, 'startSectionPull', {})) && notAllowed(await as(EVIL, 'whoami')), 'router: another site is refused everything');
  ok(notAllowed(await as({ ...PORTAL, frameId: 3 }, 'whoami')), 'router: a frame inside a portal page is refused');
  ok(notAllowed(await as({ id: 'another-extension', url: 'chrome-extension://another-extension/x.html' }, 'getClients')), 'router: another extension is refused');
  ok(!notAllowed(await as(PORTAL, 'replaceCreditLedgerTxns', 'c1', '09/2026', [])), 'router: a portal page may write the job\'s data');
  ok(!notAllowed(await as(APP, 'returnPullStatus', 'req-x')), 'router: the app may ask whether its pull still runs');
  ok(!notAllowed(await as({}, 'getClients')), 'router: an extension page (the popup) may read the clients');
  // Every call the content scripts and the app bridge make is allowed for them.
  // Read from the worker's own allow-lists (nothing is run).
  const allowedFor = async (kind, fn) => vm.runInContext('fnAllowed', bg)(kind, fn);
  const dbMap = Object.fromEntries([...read('db.js').matchAll(/(\w+): \([^)]*\) => call\('(\w+)'/g)].map((m) => [m[1], m[2]]));
  const portalFns = new Set([...['content.js', 'filedpdf.js'].flatMap((f) => [...read(f).matchAll(/GSTKdb\.(\w+)/g)].map((m) => dbMap[m[1]] || m[1])),
    ...[...read('content.js').matchAll(/(?:fn: |askBackground\()'(\w+)'/g)].map((m) => m[1])]);
  portalFns.delete('logEvent'); // db.js answers it itself
  const missing = [];
  for (const fn of portalFns) if (!(await allowedFor('portal', fn))) missing.push(fn);
  ok(portalFns.size >= 30 && !missing.length, 'router: every call content.js / filedpdf.js make is allowed from a portal page' + (missing.length ? ' (missing ' + missing.join(', ') + ')' : ''));
  const appFns = new Set([...read('appbridge.js').matchAll(/fn: '(\w+)'/g)].map((m) => m[1]));
  const missingApp = [];
  for (const fn of appFns) if (!(await allowedFor('app', fn))) missingApp.push(fn);
  ok(appFns.size >= 10 && !missingApp.length, 'router: every call appbridge.js makes is allowed from the app' + (missingApp.length ? ' (missing ' + missingApp.join(', ') + ')' : ''));
  await local.remove('gstk_active_job');
}

// 6. Jobs the app starts, through the real bridge (appbridge.js) and the real
// start functions: each stores the app user's id on the job, so the pull's
// writes name them. Round 1 review: the ledger, return, 2B, 2A, section,
// all-clients and filing-page jobs named no one.
const posted = [];
const appListeners = [];
const appWindow = {
  addEventListener: (type, fn) => { if (type === 'message') appListeners.push(fn); },
  postMessage: (m) => { posted.push(m); },
};
const appCtx = vm.createContext({
  window: appWindow, location: { origin: 'https://gst.vjdesai.com' }, console, setTimeout, clearTimeout, Promise, JSON, Date,
  chrome: {
    runtime: { getManifest: chromeStub.runtime.getManifest, lastError: null, sendMessage: (msg, cb) => bgListener(msg, { tab: { id: 2 }, url: 'https://gst.vjdesai.com/' }, (r) => cb && cb(r)) },
    storage: { local, onChanged: { addListener() {} } },
  },
});
vm.runInContext(read('config.js'), appCtx, { filename: 'config.js' }); // the manifest loads it first
vm.runInContext(read('appbridge.js'), appCtx, { filename: 'appbridge.js' });
const fromApp = async (data) => {
  for (const fn of appListeners) fn({ source: appWindow, origin: 'https://gst.vjdesai.com', data });
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
};
const starts = [
  ['__gstkPullLedgers (reco Pull)', { __gstkPullLedgers: { clientId: 'c1', period_month: '09/2026' } }, 'ledgers'],
  ['__gstkPullReturn (Filing Status Portal)', { __gstkPullReturn: { clientId: 'c1', return_type: 'GSTR-3B', period_month: '09/2026' } }, 'returnpdf'],
  ['__gstkPull2B (Import 2B)', { __gstkPull2B: { clientId: 'c1', period_month: '09/2026' } }, 'twob'],
  ['__gstkPull2A (GSTR-2A)', { __gstkPull2A: { clientId: 'c1', period_month: '09/2026' } }, 'twoa'],
  ['__gstkOpenFiling (filing page)', { __gstkOpenFiling: { clientId: 'c1', return_type: 'GSTR-3B', period_month: '09/2026' } }, 'filing'],
  ['__gstkPullSection (Reports Hub, GSTR-9)', { __gstkPullSection: { clientId: 'c1', mode: 'cashledger', period_month: '09/2026' } }, 'cashledger'],
  ['__gstkPullSectionAllClients (Company List)', { __gstkPullSectionAllClients: { mode: 'taxpayerprofile', clientIds: ['c1'] } }, 'taxpayerprofile'],
];
for (const [name, data, mode] of starts) {
  const key = Object.keys(data)[0];
  for (const actorId of [GITA, null]) {
    await local.remove('gstk_active_job');
    await fromApp({ [key]: { ...data[key], ...(actorId ? { actorId } : {}) } });
    const { gstk_active_job: job } = await local.get('gstk_active_job');
    calls.length = 0;
    await bgCall('replaceRefundApplications', 'c1', [{ client_id: 'c1', portal_key: 'k1', arn: 'AA2409260000001', status: 'Open' }], '2026-10-21T10:00:00Z', { complete: false });
    await bgCall('recordRecoPull', { reco: 'suspended', clientId: 'c1', period: '09/2026', actorId, opening: { igst: 10, cgst: 0, sgst: 0 }, utilised: { igst: 0, cgst: 0, sgst: 0 }, drc: { igst: 0, cgst: 0, sgst: 0 } });
    const writes = restCalls().filter((c) => c.method !== 'GET');
    if (actorId) {
      ok(!!job && job.mode === mode && job.actorId === GITA, `${name}: the job keeps the app user`);
      ok(writes.length >= 2 && writes.every((c) => c.headers['x-gst-actor'] === GITA && c.headers['x-gst-source'] === 'extension'),
        `${name}: its writes name the app user`);
    } else {
      ok(!!job && job.mode === mode && !job.actorId && writes.every((c) => !('x-gst-actor' in c.headers)), `${name}: no user sent, no one named`);
    }
  }
}
// The office agent passes the person who queued the job (portal_jobs.requested_by).
await local.remove('gstk_active_job');
await bgCall('startAgentJob', { clientId: 'c1', mode: 'notices_bundle', periods: ['09/2026'], runId: 'r1', jobId: 'j1', actorId: GITA });
ok((await local.get('gstk_active_job')).gstk_active_job?.actorId === GITA, 'an agent job keeps the person who queued it');
await local.remove('gstk_active_job');
await bgCall('startAgentJob', { clientId: 'c1', mode: 'notices_bundle', periods: ['09/2026'], runId: 'r2', jobId: 'j2', actorId: null });
ok(!(await local.get('gstk_active_job')).gstk_active_job?.actorId, 'a scheduled agent job names no one');
await local.remove('gstk_active_job');
// 0.21.6: a queued job runs only a mode autopilot_enqueue writes (QUEUE_MODES).
{
  const r = await bgCall('startAgentJob', { clientId: 'c1', mode: 'gstr3b_push', periods: ['09/2026'], runId: 'r3', jobId: 'j3', actorId: null });
  ok(r && /does not run a queued job of mode/.test(r.error || '') && !(await local.get('gstk_active_job')).gstk_active_job, 'an agent job of another mode (a push) is not run');
  const modes = vm.runInContext('QUEUE_MODES', bg);
  ok(['login', 'notices_bundle', 'gstr3b_pull', 'rcmliab_pull'].every((m) => modes.has(m)) && !modes.has('gstr3b_push') && !modes.has('gstr1_upload'), 'QUEUE_MODES: the enqueue modes, never a push or upload');
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);

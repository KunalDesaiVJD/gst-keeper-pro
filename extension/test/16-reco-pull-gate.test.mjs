// 0.16.0: the GSTR-3B push asks the database's gate first, and a reco pull
// saves through reco_record_pull (migration 20261021120000). Runs the REAL
// background.js and appbridge.js in Node VM contexts with a stubbed chrome.*
// API and a fake REST endpoint that records each call:
//   - startGstr3bPush calls rpc/gstr3b_push_gate for the job's client and
//     period before any tab opens; a gate that says no, an error, a missing
//     function or a malformed answer stops it with the reasons and opens
//     nothing ("fails closed"); a gate that passes opens the portal and keeps
//     the check on the job;
//   - the page's __gstkPushGstr3b through appbridge.js gets a failed result
//     carrying the gate's reasons, and nothing is recorded;
//   - the Push History row carries the gate it passed, and is written without
//     it on a database that lacks the column;
//   - startLedgerPull keeps the app user who asked (actorId) on the job, and
//     recordRecoPull sends it with the figures (or p_no_rows for an empty
//     month) to rpc/reco_record_pull;
//   - content.js saves both ledgers through recordRecoPull with the job's
//     actor (no direct table write left), saves nothing without one (the
//     popup's full sync), saves an empty reversal month only when the page
//     says there are no records, and classifyLedgerRows reads ITC utilised
//     as 0 when ledger rows were read with no set-off debit;
//   - round 2: both ledger pulls save nothing, and stop, when the portal
//     header shows another client's GSTIN (headerShowsOther, as the push).
//   node test/16-reco-pull-gate.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
const ANON = 'anon-key';

// ── The fake database ─────────────────────────────────────────────────────
const calls = [];
let gateAnswer = null; // { status, body }
let versionsRefuseGate = false;
async function dbFetch(url, init = {}) {
  const u = String(url);
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method, url: u, body });
  if (u === DB + '/rest/v1/rpc/gstr3b_push_gate' && method === 'POST') {
    const a = gateAnswer || { status: 200, body: { ok: true, reasons: [], checked_at: '2026-10-21T10:00:00Z' } };
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status });
  }
  if (u === DB + '/rest/v1/rpc/reco_record_pull' && method === 'POST') {
    return new Response(JSON.stringify({ ok: true, id: 'r1', pulled_by: body.p_actor_id }), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.c1') && method === 'GET') {
    return new Response(JSON.stringify([{ id: 'c1', name: 'SUNRISE RENTAL SERVICES', gstin: '24AAAAA0000A1Z5', gst_user_id: 'u', selected_returns: [] }]), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/gstr3b_push_versions') && method === 'POST') {
    if (versionsRefuseGate && body[0] && 'gate' in body[0]) {
      return new Response('{"code":"PGRST204","message":"Could not find the \'gate\' column of \'gstr3b_push_versions\' in the schema cache"}', { status: 400 });
    }
    return new Response(null, { status: 201 });
  }
  throw new Error('fake database has no route for ' + method + ' ' + u);
}
const rpcCalls = (fn) => calls.filter((c) => c.url === DB + '/rest/v1/rpc/' + fn);

// ── chrome.* for the background worker ─────────────────────────────────────
const storage = {};
let bgListener = null;
const tabsCreated = [];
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
const chromeApi = {
  storage: { local, onChanged: { addListener() {}, removeListener() {} } },
  runtime: {
    getManifest: () => JSON.parse(read('manifest.json')),
    sendMessage: (msg, cb) => { bgListener(msg, {}, (resp) => cb && cb(resp)); },
    onMessage: { addListener: (fn) => { bgListener = fn; } },
    lastError: null,
  },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async (o) => { tabsCreated.push(o); calls.push({ method: 'TAB', url: 'tab:' + o.url }); return { id: 7 }; }, update: async () => ({ id: 7, windowId: 1 }), onRemoved: { addListener() {} } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
};
const bg = vm.createContext({
  chrome: chromeApi, fetch: dbFetch, console, URL, Response, setTimeout, clearTimeout, setInterval, clearInterval,
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

let fail = 0;
const ok = (cond, name) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fail++; };
const reset = () => { calls.length = 0; tabsCreated.length = 0; for (const k of Object.keys(storage)) delete storage[k]; gateAnswer = null; versionsRefuseGate = false; };
const pushInfo = { clientId: 'c1', period_month: '09/2026', actorId: 'u-1', gstr3bJson: { ret_period: '092026' } };

// Released inside 0.17.0 (with 0.15.0's filing pull and the change log's
// headers): the manifest is 0.16.0 or later, and the pull names that version.
const MANIFEST_VERSION = JSON.parse(read('manifest.json')).version;
const vnum = (v) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
ok(vnum(MANIFEST_VERSION) >= vnum('0.16.0'), `manifest is 0.16.0 or later (${MANIFEST_VERSION})`);

// ── The gate passes: the portal opens and the job keeps the check ──────────
reset();
{
  const r = await bgCall('startGstr3bPush', pushInfo);
  const g = rpcCalls('gstr3b_push_gate');
  ok(r && r.ok === true, 'gate ok: the push starts');
  ok(g.length === 1 && g[0].body.p_client_id === 'c1' && g[0].body.p_period === '09/2026', 'the gate is asked for the job\'s client and MM/YYYY period');
  const gi = calls.findIndex((c) => c.url.endsWith('/rpc/gstr3b_push_gate'));
  const ti = calls.findIndex((c) => c.method === 'TAB');
  ok(gi >= 0 && ti > gi && tabsCreated.length === 1, 'the portal tab opens only after the gate answered');
  const job = storage.gstk_active_job;
  ok(job && job.mode === 'gstr3b_push' && job.gstr3b.gate && job.gstr3b.gate.ok === true && job.gstr3b.gate.checked_at === '2026-10-21T10:00:00Z',
    'the job keeps the gate check that let it start');
}

// ── The gate says no: nothing opens, the reasons come back ─────────────────
reset();
gateAnswer = { status: 200, body: { ok: false, reasons: [
  { code: 'suspended_not_pulled', message: 'Suspended Reco for Sep 2026 is not pulled from the portal.' },
  { code: 'receivable_difference', message: 'GST Receivable Reco for Sep 2026 has a difference of ₹250.00.' },
] } };
{
  const r = await bgCall('startGstr3bPush', pushInfo);
  ok(r && !r.ok && /GSTR-3B push stopped: Suspended Reco for Sep 2026 is not pulled from the portal\. GST Receivable Reco for Sep 2026 has a difference of ₹250\.00\./.test(r.error),
    'gate no: the push is refused with every reason');
  ok(tabsCreated.length === 0 && !storage.gstk_active_job, 'gate no: no portal tab, no job');
}

// ── Fails closed: an error, a missing function, a malformed or empty answer ─
for (const [label, ans] of [
  ['an error in the database', { status: 500, body: '{"message":"boom"}' }],
  ['a database without the gate (404)', { status: 404, body: '{"code":"PGRST202","message":"Could not find the function public.gstr3b_push_gate"}' }],
  ['an answer without ok', { status: 200, body: { reasons: [] } }],
  ['ok but with a reason', { status: 200, body: { ok: true, reasons: [{ code: 'x', message: 'Something is off.' }] } }],
  ['an empty answer', { status: 200, body: '' }],
]) {
  reset();
  gateAnswer = ans;
  const r = await bgCall('startGstr3bPush', pushInfo);
  ok(r && !r.ok && /^GSTR-3B push stopped/.test(r.error) && tabsCreated.length === 0 && !storage.gstk_active_job, `fails closed on ${label}`);
}

// ── Through the page bridge: the page hears the refusal ────────────────────
reset();
gateAnswer = { status: 200, body: { ok: false, reasons: [{ code: 'suspended_not_pulled', message: 'Suspended Reco for Sep 2026 is not pulled from the portal.' }] } };
{
  const posted = [];
  let pageListener = null;
  const win = {
    addEventListener: (t, fn) => { if (t === 'message') pageListener = fn; },
    postMessage: (data) => posted.push(data),
  };
  const ab = vm.createContext({
    chrome: { ...chromeApi, runtime: { ...chromeApi.runtime, sendMessage: (msg, cb) => bgListener(msg, { tab: { id: 2 }, url: 'https://gst.vjdesai.com/' }, cb) } },
    window: win, location: { origin: 'https://gst.vjdesai.com' }, console, setTimeout, clearTimeout, JSON, Promise,
  });
  vm.runInContext(read('config.js'), ab, { filename: 'config.js' }); // the manifest loads it first
  vm.runInContext(read('appbridge.js'), ab, { filename: 'appbridge.js' });
  pageListener({ source: win, origin: 'https://gst.vjdesai.com', data: { __gstkPushGstr3b: pushInfo } });
  await new Promise((r) => setTimeout(r, 30));
  const res = posted.find((p) => p.__gstkPushGstr3bResult);
  const v = res && res.__gstkPushGstr3bResult;
  ok(v && v.ok === false && v.status === 'failed' && /not pulled from the portal/.test(v.error), 'the page\'s push message comes back failed with the gate\'s reason');
  ok(v && v.recorded === false && v.clientId === 'c1' && v.period_month === '09/2026', 'named for its return and not recorded');
  ok(calls.every((c) => !c.url.includes('gstr3b_push_versions')), 'no Push History row for a push the gate stopped');
  ok(tabsCreated.length === 0, 'and no portal tab');
}

// ── The Push History row carries the gate ──────────────────────────────────
reset();
{
  const recorded = await bgCall('recordGstr3bPush', { clientId: 'c1', period_month: '09/2026', actorId: 'u-1', status: 'filled', summary: 'ok', filled: 3, skipped: [], portalFilled: [], payload: {}, gate: { ok: true, checked_at: 'T' } });
  const rows = calls.filter((c) => c.url.startsWith(DB + '/rest/v1/gstr3b_push_versions'));
  ok(recorded && recorded.data === true && rows.length === 1 && rows[0].body[0].gate.ok === true, 'the Push History row keeps the gate it passed');
}
reset();
versionsRefuseGate = true;
{
  const recorded = await bgCall('recordGstr3bPush', { clientId: 'c1', period_month: '09/2026', actorId: 'u-1', status: 'filled', summary: 'ok', filled: 3, skipped: [], portalFilled: [], payload: {}, gate: { ok: true } });
  const rows = calls.filter((c) => c.url.startsWith(DB + '/rest/v1/gstr3b_push_versions'));
  ok(recorded && recorded.data === true && rows.length === 2 && !('gate' in rows[1].body[0]), 'a database without the gate column takes the row without it');
}

// ── The pull: who asked rides on the job and reaches reco_record_pull ──────
reset();
{
  const r = await bgCall('startLedgerPull', { clientId: 'c1', period_month: '09/2026', actorId: 'u-9' });
  ok(r && r.ok && storage.gstk_active_job && storage.gstk_active_job.actorId === 'u-9' && storage.gstk_active_job.mode === 'ledgers', 'the ledger pull job keeps who asked');
  await bgCall('recordRecoPull', { reco: 'receivable', clientId: 'c1', period: '09/2026', actorId: 'u-9',
    opening: { igst: 1, cgst: 2, sgst: 3 }, utilised: { igst: 0, cgst: 0, sgst: 0 }, drc: { igst: 0, cgst: 4, sgst: 4 } });
  const p = rpcCalls('reco_record_pull')[0];
  ok(p && p.body.p_actor_id === 'u-9' && p.body.p_reco === 'receivable' && p.body.p_client_id === 'c1' && p.body.p_period === '09/2026',
    'recordRecoPull sends who, which reco, client and period');
  ok(p && p.body.p_opening.cgst === 2 && p.body.p_utilised.cgst === 0 && p.body.p_drc.cgst === 4 && p.body.p_ext_version === MANIFEST_VERSION,
    'with the figures and the extension version');
  ok(calls.every((c) => !/rest\/v1\/(suspended_reco|gst_receivable_reco)/.test(c.url)), 'no direct write to the reco tables');
  ok(p && p.body.p_no_rows === false, 'a pull with a balance row says so (p_no_rows false)');
  await bgCall('recordRecoPull', { reco: 'suspended', clientId: 'c1', period: '09/2026', actorId: 'u-9', opening: null, noRows: true });
  const q = rpcCalls('reco_record_pull')[1];
  ok(q && q.body.p_no_rows === true && q.body.p_opening === null && q.body.p_actor_id === 'u-9' && q.body.p_reco === 'suspended',
    'an empty reversal month is sent as p_no_rows with no figures');
}

// ── content.js: both ledgers saved through the pull door, with the actor ───
const content = read('content.js');
ok(!/upsertReco/.test(content) && !/upsertReco/.test(read('background.js')) && !/upsertReco/.test(read('db.js')), 'the direct reco write (upsertReco) is gone');
ok((content.match(/GSTKdb\.recordRecoPull\(\{\s*reco: '(receivable|suspended)', clientId: cur\.clientId, period: job\.period, actorId: job\.actorId,/g) || []).length === 2,
  'handleLedger and handleReversal both save through recordRecoPull with the job\'s actor');
// A pull nobody can be named for is not saved (the database refuses it too):
// the popup's full sync reads the ledgers and says it did not save them.
ok(/if \(bal && !job\.actorId\) \{[\s\S]{0,400}?not saved: this sync has no app user/.test(content)
  && /if \(\(bal \|\| noRows\) && !job\.actorId\) \{[\s\S]{0,400}?not saved: this sync has no app user/.test(content),
  'without an app user (popup full sync) neither ledger is saved, and the banner says so');
// The reversal ledger with no balance row: saved as 0 only when the page says the month is empty.
ok(/const noRows = !bal && \(per\.empty[\s\S]{0,200}?: ledgerSaysNoRecords\(document\.body && document\.body\.innerText\)\);/.test(content)
  && /opening: bal \? \{ igst: bal\.igst, cgst: bal\.cgst, sgst: bal\.sgst \} : null, noRows: !bal,/.test(content),
  'an empty reversal month is saved as a pull with noRows, only when the portal says there are no records');
ok(/gate: \(job\.gstr3b && job\.gstr3b\.gate\) \|\| null/.test(content), 'finishGstr3b passes the gate to the Push History row');

// classifyLedgerRows, cut from content.js as test 07 does.
const sig = '\n  function classifyLedgerRows(';
const i = content.indexOf(sig);
const fnSrc = content.slice(i + 1, content.indexOf('\n  }\n', i) + 4);
const cx = vm.createContext({});
vm.runInContext(fnSrc + '\nthis.classifyLedgerRows = classifyLedgerRows;', cx);
const credit = { isDebit: false, text: 'ITC accrued through - Inputs Credit', igst: 0, cgst: 500, sgst: 500 };
const setoff = { isDebit: true, text: 'Debit Other than reverse charge', igst: 10, cgst: 200, sgst: 200 };
const drc = { isDebit: true, text: 'DRC-03 Debit', igst: 0, cgst: 7, sgst: 7 };
const rcm = { isDebit: true, text: 'Debit reverse charge', igst: 0, cgst: 99, sgst: 99 };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok(eq(cx.classifyLedgerRows([credit]).utilised, { igst: 0, cgst: 0, sgst: 0 }), 'rows read with no set-off debit: ITC utilised is 0');
ok(cx.classifyLedgerRows([]).utilised === null, 'no ledger row read: ITC utilised is not saved');
// ledgerSaysNoRecords, cut the same way.
{
  const sig2 = '\n  function ledgerSaysNoRecords(';
  const k = content.indexOf(sig2);
  const src2 = content.slice(k + 1, content.indexOf('\n  }\n', k) + 4);
  vm.runInContext(src2 + '\nthis.ledgerSaysNoRecords = ledgerSaysNoRecords;', cx);
  ok(cx.ledgerSaysNoRecords('Viewing details from 01/09/2026 To 30/09/2026 No Records Found') === true
    && cx.ledgerSaysNoRecords('No record(s) found for the selected period') === true
    && cx.ledgerSaysNoRecords('No data available') === true, 'the portal\'s "no records" words are read as an empty month');
  ok(cx.ledgerSaysNoRecords('Opening Balance 0 1,200 1,200 0 Closing Balance') === false && cx.ledgerSaysNoRecords('') === false
    && cx.ledgerSaysNoRecords(null) === false, 'a page without them is not');
}

// ── 0.21.8: a reco pull that saves nothing says why ────────────────────────
// NCP, Nov 2026: every Suspended Reco pull saved nothing and the app showed a
// bare "Not pulled". The other wording for an empty month is read as empty,
// and a reversal pull that saves nothing writes its reason (reco_pull_failed).
{
  const sig2 = '\n  function ledgerSaysNoRecords(';
  const k = content.indexOf(sig2);
  const src2 = content.slice(k + 1, content.indexOf('\n  }\n', k) + 4);
  const cxN = vm.createContext({});
  vm.runInContext(src2 + '\nthis.f = ledgerSaysNoRecords;', cxN);
  ok(cxN.f('Record(s) not found') === true && cxN.f('Data not available for the selected period') === true
    && cxN.f('Records are not found') === true, '0.21.8: "Record(s) not found" / "Data not available" are an empty month too');
  ok(cxN.f('Service not available, try later') === false, '0.21.8: a portal outage is not an empty month');

  const cut = (name, kw = 'async function') => {
    const j = content.indexOf('\n  ' + kw + ' ' + name + '(');
    return content.slice(j + 1, content.indexOf('\n  }\n', j) + 4);
  };
  const runNoRow = async (actorId) => {
    const saved = []; const failed = [];
    const ctx = vm.createContext({
      url: 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger',
      location: { pathname: '/returns/auth/ledger/revreclaimdetledger', href: '' },
      document: { body: { innerText: 'Electronic Credit Reversal and Re-claimed Statement  Something unexpected' } },
      $$: () => [],
      waitFor: async () => true,
      loadLedgerPeriod: async () => ({ ok: true, from: '01/11/2026', to: '30/11/2026' }),
      readLedgerBalance: async () => null,
      ledgerSaysNoRecords: () => false, shownPeriod: () => '01/11/2026 - 30/11/2026', debugPanel: () => {}, banner: () => {},
      sleep: async () => {}, inr: (n) => String(n), chainOrStop: async () => {}, proceedToLiabilityLedger: async () => {},
      headerShowsOther: async () => false,
      GSTKdb: {
        recordRecoPull: async (x) => { saved.push(x); },
        recordRecoPullFailed: async (x) => { failed.push(x); },
      },
    });
    vm.runInContext(cut('ledgerPageMessage', 'function') + '\n' + cut('reportRecoPullFailed') + '\n' + cut('handleReversal') + '\nthis.fn = handleReversal;', ctx);
    await ctx.fn({ period: '11/2026', actorId, mode: 'ledgers' }, { clientId: 'c1' }, '');
    return { saved, failed };
  };
  const r1 = await runNoRow('u-1');
  ok(r1.saved.length === 0 && r1.failed.length === 1 && r1.failed[0].reco === 'suspended' && r1.failed[0].clientId === 'c1'
    && r1.failed[0].actorId === 'u-1' && /No Closing Balance row/.test(r1.failed[0].reason)
    && /^Credit Reversal and Re-claimed Statement Something unexpected$/.test(r1.failed[0].page), '0.21.8: no balance row, page not empty: nothing saved, the reason and the page\'s words are written');
  // 0.21.10: Sitaram, Nov 2026: the month printed "No Data found for the
  // selected period" and no period line. The 12 months up to it are read; a
  // closing there is this month's, an empty wider range saves nil, a wider
  // range that does not load saves nothing and says why.
  const runEmpty = async (wideAns, wideBal) => {
    const saved = []; const failed = []; const loads = [];
    const ctx = vm.createContext({
      url: 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger',
      location: { pathname: '/returns/auth/ledger/revreclaimdetledger', href: '' },
      document: { body: { innerText: 'No Data found for the selected period' } },
      $$: () => [],
      waitFor: async () => true,
      loadLedgerPeriod: async (period, to, from) => {
        loads.push([period, to, from || null]);
        return from ? { from, to: '30/11/2026', ...wideAns } : { ok: true, empty: true, from: '01/11/2026', to: '30/11/2026' };
      },
      readLedgerBalance: async () => wideBal,
      shownPeriod: () => '', debugPanel: () => {}, banner: () => {},
      sleep: async () => {}, inr: (n) => String(n), chainOrStop: async () => {}, proceedToLiabilityLedger: async () => {},
      headerShowsOther: async () => false,
      GSTKdb: { recordRecoPull: async (x) => { saved.push(x); }, recordRecoPullFailed: async (x) => { failed.push(x); } },
    });
    vm.runInContext(src2 + '\n' + cut('ledgerPageMessage', 'function') + '\n' + cut('reportRecoPullFailed') + '\n' + cut('handleReversal') + '\nthis.fn = handleReversal;', ctx);
    await ctx.fn({ period: '11/2026', actorId: 'u-1', mode: 'ledgers' }, { clientId: 'c1' }, '');
    return { saved, failed, loads };
  };
  const e1 = await runEmpty({ ok: true, empty: true }, null);
  ok(e1.loads.length === 2 && e1.loads[1][2] === '01/12/2025', '0.21.10: a "No Data found" month reads the 12 months up to it (from 01/12/2025)');
  ok(e1.saved.length === 1 && e1.saved[0].noRows === true && e1.saved[0].opening === null && e1.failed.length === 0,
    '0.21.10: both empty: saved as a nil pull (noRows)');
  const e2 = await runEmpty({ ok: true }, { igst: 0, cgst: 1500, sgst: 1500, cess: 0, raw: [] });
  ok(e2.saved.length === 1 && e2.saved[0].noRows === false && e2.saved[0].opening.cgst === 1500,
    '0.21.10: a balance carried from before: the wider range\'s closing is saved, not 0');
  const e3 = await runEmpty({ ok: false, why: 'dates would not take' }, null);
  ok(e3.saved.length === 0 && e3.failed.length === 1 && /could not be checked for a carried balance \(dates would not take\)/.test(e3.failed[0].reason),
    '0.21.10: the wider range did not load: nothing saved, and the reason says so');
  // loadLedgerPeriod itself: "No Data found" that comes up after GO is a loaded, empty month.
  {
    const body = { innerText: 'Electronic Credit Reversal and Re-claimed Statement' };
    const inp = () => ({ value: '', hasAttribute: () => false });
    const fEl = inp(); const tEl = inp();
    const ctxL = vm.createContext({
      document: { body },
      findDateInputs: () => [fEl, tEl],
      setDateInput: (el, v) => { el.value = v; },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      $: () => ({ click: () => { setTimeout(() => { body.innerText = 'No Data found for the selected period'; }, 200); } }),
      $$: () => [],
      Date,
    });
    vm.runInContext(src2 + '\n' + cut('loadLedgerPeriod') + '\nthis.fn = loadLedgerPeriod;', ctxL);
    const got = await ctxL.fn('11/2026');
    ok(got.ok === true && got.empty === true && got.from === '01/11/2026' && got.to === '30/11/2026',
      '0.21.10: loadLedgerPeriod: "No Data found" after GO is the month loaded and empty');
  }
  const r2 = await runNoRow(null);
  ok(r2.failed.length === 0, '0.21.8: without an app user nothing is written');
  ok(/'recordRecoPullFailed'/.test(read('background.js')) && /rpc\('reco_pull_failed'/.test(read('background.js')),
    '0.21.8: background.js sends it to rpc/reco_pull_failed, and content.js may call it');
}
const c3 = cx.classifyLedgerRows([credit, setoff, drc, rcm]);
ok(eq(c3.utilised, { igst: 10, cgst: 200, sgst: 200 }) && eq(c3.drc, { igst: 0, cgst: 7, sgst: 7 }), 'the set-off debit is ITC utilised; other debits but reverse charge are DRC-03');

// ── Round 2: a pull saves only for the client the portal page shows ────────
// handleLedger and handleReversal, with headerShowsOther, cut from content.js
// and run with the page helpers stubbed. The header shows another GSTIN (a
// session switched by someone in this Chrome): nothing is saved and the job
// stops with the reason; the job's own GSTIN (or none shown) saves as before.
{
  const cut = (name) => {
    const k = content.indexOf('\n  async function ' + name + '(');
    return content.slice(k + 1, content.indexOf('\n  }\n', k) + 4);
  };
  const run = async (fn, shown) => {
    const saved = [];
    const stopped = [];
    const replaced = [];
    const ctx = vm.createContext({
      url: fn === 'handleLedger' ? 'https://return.gst.gov.in/returns/auth/ledger/detailedledger' : 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger',
      location: { pathname: '/returns/auth/ledger/x', href: '' },
      document: { body: { innerText: '' } },
      waitFor: async () => true,
      loadLedgerPeriod: async () => ({ ok: true, from: '01/09/2026', to: '30/09/2026' }),
      readLedgerBalance: async () => ({ igst: 0, cgst: 5, sgst: 5, cess: 0, raw: [] }),
      readLedgerRows: () => [],
      readAllLedgerRows: async () => [],
      classifyLedgerRows: () => ({ utilised: null, drc: { igst: 0, cgst: 0, sgst: 0 } }),
      ledgerSaysNoRecords: () => false, shownPeriod: () => '01/09/2026 - 30/09/2026', debugPanel: () => {}, banner: () => {},
      sleep: async () => {}, inr: (n) => String(n), setJob: async () => {}, chainOrStop: async () => {}, proceedToLiabilityLedger: async () => {},
      headerGstin: () => shown, otherLogin: async () => '',
      stopForIdentity: async (job, cur, progress, message) => { stopped.push(message); return 'stopped'; },
      GSTKdb: {
        recordRecoPull: async (x) => { saved.push(x); return { ok: true }; },
        replaceCreditLedgerTxns: async (...a) => { replaced.push(a); },
        recordPullFailure: async () => {},
      },
    });
    vm.runInContext(cut('headerShowsOther') + cut("saveCreditLedgerRows") + "\n" + cut("savePullRows") + "\n" + cut("notePullFailure") + '\n' + cut(fn) + '\nthis.fn = ' + fn + ';', ctx);
    await ctx.fn({ period: '09/2026', actorId: 'u-1', mode: 'ledgers' }, { clientId: 'c1', creds: { gstin: '24AAAAA0000A1Z5', name: 'CLIENT A' } }, '');
    return { saved, stopped, replaced };
  };
  for (const fn of ['handleReversal', 'handleLedger']) {
    const other = await run(fn, '24BBBBB9999B1Z5');
    ok(other.saved.length === 0 && other.replaced.length === 0, `${fn}: another client's GSTIN in the header: nothing saved`);
    ok(other.stopped.length === 1 && /logged in as 24BBBBB9999B1Z5, not CLIENT A \(24AAAAA0000A1Z5\), so nothing was saved for this client\..*pull again\./.test(other.stopped[0]),
      `${fn}: and the job stops saying so`);
    const same = await run(fn, '24AAAAA0000A1Z5');
    ok(same.saved.length === 1 && same.saved[0].clientId === 'c1' && same.stopped.length === 0, `${fn}: the job's own GSTIN in the header: saved`);
    const none = await run(fn, null);
    ok(none.saved.length === 1 && none.stopped.length === 0, `${fn}: no GSTIN in the header (cannot be checked): saved, as before`);
  }
}

// ── 0.18.7: the set-off is found by its Tax Period, not its date ────────────
// SUNRISE RENTAL SERVICES, credit ledger 01/09/2026 – 20/11/2026: the Aug-26
// return was filed on 30/10 and the Sep-26 return on 04/11. The October reco
// takes Sep-26's set-off (7,394 + 7,394), never Aug-26's (dated in October).
{
  // readLedgerRows, run on a stand-in for the portal's grid.
  const sigR = '\n  function readLedgerRows(';
  const r0 = content.indexOf(sigR);
  const srcR = content.slice(r0 + 1, content.indexOf('\n  }\n', r0) + 4);
  const td = (t) => ({ textContent: t });
  const tr = (cells) => ({
    textContent: cells.join(' '), children: cells.map(td), closest: () => null,
    querySelectorAll: (q) => (q === 'th' ? [] : cells.map(td)),
  });
  const rows = [
    tr(['1', '-', '-', '-', 'Opening Balance', '-', '-', '-', '-', '-', '-']),
    tr(['2', '30/10/2026', 'AC2408261329312', 'Aug-26', 'ITC accrued through - Inputs', 'Credit', '1.00', '4,982.00', '4,982.00', '0.00', '9,965.00', '1.00', '4,982.00', '4,982.00', '0.00', '9,965.00']),
    tr(['3', '30/10/2026', 'DI2410260851503', 'Aug-26', 'Other than reverse charge', 'Debit', '1.00', '4,982.00', '4,982.00', '0.00', '9,965.00', '0.00', '0.00', '0.00', '0.00', '0.00']),
    tr(['4', '04/11/2026', 'AC240926910869H', 'Sep-26', 'ITC accrued through - Inputs', 'Credit', '0.00', '7,394.00', '7,394.00', '0.00', '14,788.00', '0.00', '7,394.00', '7,394.00', '0.00', '14,788.00']),
    tr(['5', '04/11/2026', 'DI2411260007820', 'Sep-26', 'Other than reverse charge', 'Debit', '0.00', '7,394.00', '7,394.00', '0.00', '14,788.00', '0.00', '0.00', '0.00', '0.00', '0.00']),
    tr(['6', '15/10/2026', 'DC2410260000001', '-', 'DRC-03 payment', 'Debit', '0.00', '10.00', '10.00', '0.00', '20.00', '0.00', '0.00', '0.00', '0.00', '0.00']),
  ];
  const table = { querySelectorAll: () => rows };
  const cxR = vm.createContext({ $$: () => [table] });
  vm.runInContext(srcR + '\nthis.readLedgerRows = readLedgerRows;', cxR);
  const read = cxR.readLedgerRows();
  ok(read.length === 5 && read[1].date === '30/10/2026' && read[1].taxPeriod === 'Aug-26' && read[1].ref === 'DI2410260851503'
    && read[3].taxPeriod === 'Sep-26' && read[3].cgst === 7394, 'each ledger row carries its date, Tax Period and reference');
  const oct = cx.classifyLedgerRows(read, '10/2026');
  ok(eq(oct.utilised, { igst: 0, cgst: 7394, sgst: 7394 }), "the October reco's ITC utilised is Sep-26's set-off (dated 04/11), not Aug-26's (dated 30/10)");
  ok(eq(oct.drc, { igst: 0, cgst: 10, sgst: 10 }), 'DRC-03 counts the debits dated in October only');
  const sep = cx.classifyLedgerRows(read, '09/2026');
  ok(eq(sep.utilised, { igst: 1, cgst: 4982, sgst: 4982 }), "the September reco's is Aug-26's set-off, wherever it is dated");
  ok(eq(cx.classifyLedgerRows(read, '01/2027').utilised, { igst: 0, cgst: 0, sgst: 0 }), 'no set-off for the previous month yet: 0');
  ok(eq(cx.classifyLedgerRows([setoff], '10/2026').utilised, { igst: 10, cgst: 200, sgst: 200 }),
    'a row without a Tax Period falls back to the range, as before');
  ok(/const ledgerRows = await readAllLedgerRows\(\);\n    const \{ utilised, drc \} = classifyLedgerRows\(ledgerRows, job\.period\);/.test(content),
    'the pull reads every page and classifies by the reco month');
}

console.log(fail ? `\n${fail} check(s) FAILED` : '\nall checks passed');
process.exit(fail ? 1 : 0);

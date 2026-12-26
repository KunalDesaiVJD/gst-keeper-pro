// 0.21.13: a portal pull never costs data already held, and never says a failure
// is an answer. The ledgers, challans, statements and filed returns against a
// fake portal and a fake database, through the REAL background.js and content.js.
//   node test/32-pull-keeps-data.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';

// ── The fake database: every write is kept; the door can be missing or refuse ──
const db = { calls: [], door: 'ok', login: 'failed', saveFails: false };
async function dbFetch(url, init = {}) {
  const u = String(url).replace(DB + '/rest/v1/', '');
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === 'GET') return new Response(u.startsWith('client_sync_status') ? JSON.stringify([{ last_status: db.login }]) : '[]', { status: 200 });
  db.calls.push({ method, u, body });
  if (u === 'rpc/portal_pull_replace') {
    if (db.door === 'missing') return new Response('{"code":"PGRST202","message":"Could not find the function"}', { status: 404 });
    if (db.door === 'refuses' && !body.p_error) return new Response('{"message":"statement timeout"}', { status: 500 });
    return new Response('{"ok":true}', { status: 200 });
  }
  if (db.saveFails && u.startsWith('gst_filed_returns')) return new Response('{"message":"refused"}', { status: 500 });
  return new Response(u.startsWith('rpc/') ? '{}' : null, { status: u.startsWith('rpc/') ? 200 : 204 });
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
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: 'anon-key', APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });

// ── One page load of content.js on the portal tab (tab 1) ──────────────────
const contentSrc = read('content.js');
const banners = [];
function makeDocument() {
  const byId = {};
  const el = () => ({ style: {}, appendChild() {}, remove() {}, addEventListener() {}, dispatchEvent() {}, focus() {}, blur() {}, click() {},
    querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null, offsetParent: {}, value: '',
    set textContent(v) { this._t = v; if (this.id === 'gstk-banner') banners.push(v); }, get textContent() { return this._t || ''; } });
  return {
    getElementById: (id) => byId[id] || null,
    createElement: () => el(),
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { appendChild: (e) => { if (e && e.id) byId[e.id] = e; } },
    body: { appendChild() {}, innerText: '' },
    addEventListener() {},
  };
}
async function runPage(href, fetchFn, session = {}) {
  const document = makeDocument();
  const location = { get href() { return href; }, set href(v) { /* navigation is not followed */ }, get hostname() { return new URL(href).hostname; }, get pathname() { return new URL(href).pathname; }, reload() {} };
  const sandbox = {
    console, setTimeout: (f, ms, ...a) => setTimeout(f, (ms || 0) / 200, ...a), clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date, fetch: fetchFn, Number, String, Object, Array,
    Map, Set, RegExp, Error, isFinite, parseInt, parseFloat, URL, encodeURIComponent, Blob: class {}, File: class {},
    DataTransfer: class { constructor() { this.files = []; this.items = { add: (f) => this.files.push(f) }; } },
    Event: class { constructor(t) { this.type = t; } }, KeyboardEvent: class { constructor(t) { this.type = t; } },
    sessionStorage: { getItem: (k) => session[k] || null, setItem() {}, removeItem() {} }, TextDecoder, atob,
    chrome: chromeFor(1), document, location,
    // The page's own calls go to the real background worker.
    GSTKdb: new Proxy({}, { get: (_, fn) => (...args) => new Promise((res, rej) => bgListener({ gstk: true, fn, args: clone(args) },
      { tab: { id: 1 }, url: 'https://return.gst.gov.in/', origin: 'https://return.gst.gov.in' }, (r) => (r && r.error ? rej(new Error(r.error)) : res(r && r.data)))) }),
    jspdf: {},
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
  await vm.runInNewContext(contentSrc, vm.createContext(sandbox), { filename: 'content.js' });
  await new Promise((r) => setTimeout(r, 50));
}

let fail = 0;
const ok = (cond, name, info) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond || info === undefined ? '' : '\n     ' + JSON.stringify(info))); if (!cond) fail++; };
const now = Date.now();
const client = { clientId: 'c1', creds: { user: 'u', name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', selectedReturns: [] } };
const DASH = 'https://return.gst.gov.in/returns/auth/dashboard';
const API = 'https://return.gst.gov.in/returns/auth/api/gstr2a/';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });


const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, { tab: { id: 1 }, url: 'https://return.gst.gov.in/', origin: 'https://return.gst.gov.in' }, resolve));
const door = () => db.calls.filter((c) => c.u === 'rpc/portal_pull_replace').map((c) => c.body);
const filed = () => db.calls.filter((c) => c.u.startsWith('gst_filed_returns')).map((c) => (Array.isArray(c.body) ? c.body[0] : c.body));
const lastBanner = () => banners.filter((b) => !/finished|All done|complete/i.test(b)).slice(-1)[0] || '';
async function pull(step, href, fetchFn, { mode, period = '07/2026', session } = {}) {
  db.calls.length = 0; banners.length = 0;
  for (const k of Object.keys(storage)) delete storage[k];
  storage.gstk_active_job = { tabId: 1, mode: mode || step, step, clients: [client], idx: 0, period, periods: [period], periodIdx: 0, retries: 0, startedAt: now, lastActivityAt: now };
  await runPage(href, fetchFn, session);
}
const said = (re) => banners.some((b) => re.test(b));

// ── 1. The door (background.js) ─────────────────────────────────────────────
const row = { client_id: 'c1', period_month: '07/2026', is_debit: true, igst: 1, cgst: 0, sgst: 0, description: 'x', cess: 2, balance: 9 };
await bgCall('replaceCreditLedgerTxns', 'c1', '07/2026', [row]);
ok(db.calls.length === 1 && door()[0].p_area === 'credit_ledger' && door()[0].p_period === '07/2026' && door()[0].p_rows[0].cess === 2 && door()[0].p_error === null, 'the rows go through the door in one call', db.calls);
db.calls.length = 0; db.door = 'refuses';
const refused = await bgCall('replaceChallans', 'c1', [{ cpin: '1' }]);
ok(refused.error && !db.calls.some((c) => c.method === 'DELETE'), 'a save the database refuses: said, and nothing deleted', refused);
db.calls.length = 0; db.door = 'missing';
await bgCall('replaceCreditLedgerTxns', 'c1', '07/2026', [row]);
const posted = db.calls.find((c) => c.method === 'POST' && c.u === 'gst_credit_ledger_transactions');
ok(posted && !('cess' in posted.body[0]) && !('balance' in posted.body[0]) && posted.body[0].igst === 1, 'an older database: saved the old way, without the new columns', db.calls);
db.calls.length = 0;
await bgCall('recordPullFailure', 'challans', 'c1', 'all', 'HTTP 500');
ok(db.calls.length === 1, 'an older database: a failure writes and deletes nothing', db.calls);
db.door = 'ok'; db.calls.length = 0;
await bgCall('loginOk', 'c1', null);
ok(db.calls.some((c) => c.u === 'rpc/sync_log_step' && c.body.p_step === 'login' && c.body.p_status === 'ok') && db.calls.some((c) => c.u === 'client_sync_log'), 'a login that works clears the failed one on record', db.calls);
db.calls.length = 0; db.login = 'ok';
await bgCall('loginOk', 'c1', null);
ok(db.calls.length === 0, 'and writes nothing when none is on record');

// ── 2. Ledgers and statements ───────────────────────────────────────────────
const LIAB = 'https://return.gst.gov.in/returns/auth/ledger/taxdetailedledger';
await pull('liabilityledger', LIAB, async () => json({ status: 0, error: { errorCode: 'LG9', message: 'System error, try later' } }));
ok(door().length === 1 && /LG9 System error/.test(door()[0].p_error) && door()[0].p_rows === null && said(/could not read the portal API/), 'an error in a 200 answer: a failure, never an empty ledger', door());
await pull('liabilityledger', LIAB, async () => json({ gstin: 'x', op_bal: 1 }));
ok(/no transaction list.*gstin, op_bal/.test(door()[0].p_error), 'an answer without a list: a failure naming what it holds', door());
await pull('liabilityledger', LIAB, async () => json({ status: 0, error: { message: 'No records found' } }));
ok(door()[0].p_error === null && door()[0].p_rows.length === 0, "the portal's word that there is nothing: an empty ledger", door());
await pull('liabilityledger', LIAB, async () => json({ tr: [{ desc: 'GSTR-3B', dt: '20/08/2026', ref_no: 'AA1', ret_prd: '072026', tr_typ: 'Dr', igst: { tx: 10, intr: 1.5, fee: 0, pen: 2 }, cgst: { tx: 5, intr: '1,000.50' }, cess: null, tot_rng_bal: 7 }] }));
const L = (door()[0].p_rows || [])[0] || {};
ok(L.igst === 10 && L.cgst === 5 && L.interest === 1002 && L.penalty === 2 && L.late_fee === 0 && L.other_amount === 0 && L.heads.igst.intr === 1.5 && L.heads.cess.tx === 0 && L.reference_no === 'AA1' && L.entry_date === '2026-08-20' && L.balance === 7 && L.return_period === '07/2026', 'heads, interest, penalty, reference and period are read', L);
db.door = 'refuses';
await pull('liabilityledger', LIAB, async () => json({ tr: [] }));
ok(said(/read, but not saved: .*statement timeout.*held earlier stay/) && !said(/entries saved/), 'a save that fails is said, not shown as saved', banners);
db.door = 'ok';
const RET = 'https://return.gst.gov.in/returns/auth/dashboard';
await pull('revrclm_pull', RET, async () => json({ status: 0, error: { message: 'Something went wrong' } }));
ok(door()[0].p_area === 'credit_reversal' && door()[0].p_period === '2026-2027' && /Something went wrong/.test(door()[0].p_error), 'credit reversal: an error answer is a failure', door());
await pull('rcmliab_pull', RET, async () => json({ opnbal: { igst: 1 }, tr: [] }));
ok(door()[0].p_area === 'rcm_statement' && door()[0].p_error === null && door()[0].p_rows.length === 1, 'RCM statement: an opening balance alone is a good answer', door());

// ── 3. Challans ─────────────────────────────────────────────────────────────
const CH = 'https://payment.gst.gov.in/payment/auth/challanhistory';
let n = 0;
await pull('challans', CH, async () => { n++; return n === 2 ? json({}, 500) : json(n === 1 ? [{ cpin: '9', status: 'S', total_amt: 5 }, { cpin: '8', status: 'X' }] : []); });
ok(door()[0].p_error === null && door()[0].p_rows.length === 2 && door()[0].p_rows[0].status === 'PAID' && door()[0].p_rows[1].status === 'X', 'a date window that fails once is asked again and all is saved', door());
await pull('challans', CH, async (u) => (/fm_dt=01\/07\/2017/.test(u) ? json({}, 500) : json([{ cpin: '9', status: 'S' }])));
ok(door().length === 1 && /1 of \d+ date windows could not be read \(01\/07\/2017/.test(door()[0].p_error) && said(/held earlier stay/), 'a window that keeps failing: nothing replaced', door());

// ── 4. GSTR-3B and GSTR-1 ───────────────────────────────────────────────────
const two = (sum, form) => async (u) => (/formdetails/.test(u) ? form() : sum());
const FIL = () => json({ status: 1, data: { status: 'FIL', arn: 'AA24', fil_dt: '20-08-2026' } });
const NONE = () => json({ status: 0, error: { message: 'No Data Found' } });
const SUM = () => json({ status: 1, data: { x: 1 } });
const st = () => (filed()[0] || {}).status || '';
await pull('gstr3b_pull', RET, two(() => json({}, 500), () => json({}, 500)));
ok(/^PULL FAILED: GSTR-3B could not be read \(HTTP 500/.test(st()) && !('summary' in filed()[0]), '3B: HTTP 500 is a failure, never "not filed"', filed());
await pull('gstr3b_pull', RET, two(NONE, NONE));
ok(st() === 'NOT FILED / NOT FOUND', '3B: the portal says there is no data: not filed', filed());
await pull('gstr3b_pull', RET, two(() => json({ status: 0, error: { message: 'Session invalid' } }), () => json({ status: 0, error: { message: 'Session invalid' } })));
ok(/^PULL FAILED: .*Session invalid/.test(st()), '3B: any other error answer is a failure in its own words', filed());
await pull('gstr3b_pull', RET, two(() => json({}, 500), FIL));
ok(/^PULL FAILED: GSTR-3B is filed \(ARN AA24\)/.test(st()) && filed()[0].arn === 'AA24', '3B: filed, but its figures did not come', filed());
await pull('gstr3b_pull', RET, two(SUM, () => json({ status: 1, data: { status: 'NF' } })));
ok(st() === 'NF' && filed()[0].summary.x === 1 && said(/is not filed on the portal/), '3B: not filed, in the portal\'s own status', filed());
await pull('gstr3b_pull', RET, two(SUM, FIL));
ok(st() === 'Filed' && filed()[0].filed_date === '2026-08-20', '3B: filed', filed());
db.saveFails = true;
await pull('gstr3b_pull', RET, two(SUM, FIL));
ok(said(/read, but NOT saved/) && !said(/saved ✓/), '3B: a save that fails is never green', banners);
db.saveFails = false;
await pull('gstr1_pull', RET, two(SUM, () => json({}, 500)));
ok(st() === 'Figures pulled (filing not confirmed)' && !('arn' in filed()[0]) && filed()[0].summary.x === 1, 'GSTR-1: figures without proof of filing are not called Filed, and no ARN is blanked', filed());
await pull('gstr1_pull', RET, two(SUM, FIL));
ok(st() === 'Filed' && filed()[0].arn === 'AA24', 'GSTR-1: filed by the form details', filed());

// ── 5. GSTR-2A: a supplier that fails is asked again ────────────────────────
const tries = {};
await pull('gstr2a_pull', RET, async (url) => {
  const u = new URL(url); const c = u.searchParams.get('ctin');
  const sec = u.searchParams.get('section_name');
  if (sec) return json(sec === 'B2B' || sec === 'CDN' ? { cpty: [{ stin: 'A' }, { stin: 'B' }] } : { error: 'No data found' });
  const k = u.pathname.split('/').pop() + c; tries[k] = (tries[k] || 0) + 1;
  if (c === 'B' && tries[k] < 3) return json({}, 503);
  return json(/b2b$/.test(u.pathname) ? { b2b: [{ ctin: c, inv: [1] }] } : { cdn: [{ ctin: c, nt: [1] }] });
});
const A = filed()[0].summary;
ok(A.b2b.length === 2 && A.cdn.length === 2 && A._meta.failedCtins.length === 0 && A._meta.cdnFailedCtins.length === 0 && tries.b2bB === 3 && tries.cdnB === 3, 'a supplier that fails twice is read in the second round', { tries, m: A._meta });

// ── 6. GSTR-2B ──────────────────────────────────────────────────────────────
const TWOB = 'https://gstr2b.gst.gov.in/gstr2b/auth/gstr2b/summary';
await pull('gstr2b_pull', TWOB, async () => json({ status_cd: '0', error: { error_cd: 'X1', message: 'Service unavailable' } }));
ok(/^PULL FAILED: the portal answered: X1 Service unavailable/.test(st()), '2B: an error answer is a failure', filed());
await pull('gstr2b_pull', TWOB, async () => json({ error: { message: 'GSTR-2B for the period is not generated' } }));
ok(st() === 'NOT GENERATED / NOT FOUND', '2B: not generated when the portal says so', filed());
const big = (param) => async (u) => {
  const i = Number(new URL(u).searchParams.get(param));
  return json({ data: i ? { docdata: { b2b: [{ ctin: 'S' + i }] }, docRejdata: { b2b: [{ ctin: 'R' + i }] } } : { fc: 60, itcsumm: {} } });
};
await pull('gstr2b_pull', TWOB, big('flNo'), { session: { __gstk2B: JSON.stringify([
  { method: 'GET', url: 'https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=072026', status: 200, keys: 'data' },
  { method: 'GET', url: 'https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=072026&flNo=1', status: 200, keys: 'data', dd: true }]) } });
const B = filed()[0].summary;
ok(B.docdata.b2b.length === 60 && B.docRejdata.b2b.length === 60 && B._gstk.param === 'flNo' && B._gstk.parts === 60, "2B: read by the page's own parameter, all 60 parts, rejected documents too", B._gstk);
await pull('gstr2b_pull', TWOB, big('nobody'), { session: { __gstk2B: JSON.stringify([{ method: 'GET', url: 'https://gstr2b.gst.gov.in/gstr2b/auth/api/other?gstin=24ABCDE1234F1Z5&rtnprd=072026', status: 200, keys: 'x' }]) } });
const S = filed()[0].summary;
ok(!S.docdata && /no documents for part 1 of 60/.test(S._gstk.problem) && S._gstk.tried.length >= 7 && S._gstk.seen.length === 1 && !JSON.stringify(S._gstk).includes('24ABCDE') && said(/SUMMARY ONLY/), '2B: no way in: summary only, with what was tried and seen, and no GSTIN', S._gstk);

// ── 7. The pure parts ───────────────────────────────────────────────────────
const fnOf = (name) => { const k = contentSrc.search(new RegExp('\\n  (async )?function ' + name + '\\(')); return contentSrc.slice(k + 1, contentSrc.indexOf('\n  }\n', k) + 4); };
const { joinReturnParts } = new Function(fnOf('joinReturnParts') + 'return { joinReturnParts };')();
const J = joinReturnParts({ fp: '072026', b2b: [1], hsn: { hsn_b2b: [{ n: 1 }] }, doc_issue: { doc_det: [{ d: 1 }] } }, { fp: '072026', b2b: [1], hsn: { hsn_b2b: [{ n: 2 }], hsn_b2c: [{ n: 3 }] }, nil: { inv: [{ a: 1 }] }, doc_issue: { doc_det: [{ d: 1 }] } });
ok(J.b2b.length === 2 && J.hsn.hsn_b2b.length === 2 && J.hsn.hsn_b2c.length === 1 && J.nil.inv.length === 1 && J.doc_issue.doc_det.length === 1, 'a GSTR-1 in several files: HSN, nil and documents issued joined too', J);
const { fetch2bParts } = new Function(contentSrc.slice(contentSrc.indexOf('  // ── 2B parts (0.19.8) ──'), contentSrc.indexOf('  // ── end 2B parts ──')) + 'return { fetch2bParts, hinted2bParams };')();
const same = await fetch2bParts('072026', 2, async () => ({ data: { docdata: { b2b: [1] } } }));
ok(!same.docdata && /was part 1 again/.test(same.problem), 'a portal that gives part 1 for every part: nothing kept', same);
const { hinted2bParams } = new Function(contentSrc.slice(contentSrc.indexOf('  // ── 2B parts (0.19.8) ──'), contentSrc.indexOf('  // ── end 2B parts ──')) + 'return { hinted2bParams };')();
ok(hinted2bParams('x.get("/gstr2b/auth/api/gstr2b/getdata?rtnprd="+a+"&fileIdx="+b);').names.join() === 'fileIdx', "the parameter named in the page's script is found");

// The credit ledger's grid: a dash is a nil head; cess, date, reference, balance.
const td = (t) => ({ textContent: t });
const tr = (cells) => ({ textContent: cells.join(' '), children: cells.map(td), closest: () => null, querySelectorAll: (q) => (q === 'th' ? [] : cells.map(td)) });
const grid = [
  tr(['1', '20/07/2026', 'AC240726000001A', 'Jul-26', 'ITC accrued', 'Credit', '10.00', '-', '-', '3.00', '13.00', '10.00', '-', '-', '3.00', '13.00']),
  tr(['2', '21/07/2026', 'DI2407260000001', 'Jul-26', 'Other', 'Debit', 'see note']),
];
const cx = vm.createContext({ $$: () => [{ querySelectorAll: () => grid }] });
vm.runInContext(fnOf('readLedgerRows') + '\nthis.r = readLedgerRows();', cx);
ok(cx.r.length === 1 && cx.r[0].igst === 10 && cx.r[0].cgst === 0 && cx.r[0].cess === 3 && cx.r[0].balance === 13 && cx.r[0].ref === 'AC240726000001A' && cx.r.unread === 1, 'credit ledger: dashes, cess and balance read; a row not understood is counted', cx.r);

// ── Another client logged in, in the same browser, while a pull ran ─────────
const OTHER = '24ZZZZZ9999Z1Z5';
const own3b = (g) => json({ status: 1, data: { gstin: g, x: 1 } });
await pull('gstr3b_pull', RET, two(() => own3b(OTHER), FIL));
ok(filed().length === 1 && !('summary' in filed()[0]) && st().includes('logged in as ' + OTHER), "3B carrying another GSTIN: not saved, said", filed());
await pull('gstr3b_pull', RET, two(() => own3b(client.creds.gstin), FIL));
ok(st() === 'Filed' && filed()[0].summary.x === 1, '3B carrying its own GSTIN: saved', filed());
await pull('liabilityledger', LIAB, async (u) => (/gstr3b\/summary/.test(u) ? own3b(OTHER) : json({ tr: [] })));
ok(door().length === 1 && door()[0].p_rows === null && door()[0].p_error.includes(OTHER), 'a ledger read in another login: the rows held stay', door());
const TWOA = (g) => async (u) => (/gstr3b\/summary/.test(u) ? own3b(g) : /ctin\?/.test(u) ? json(/section_name=B2B$/.test(u) ? { cpty: [{ stin: '24SSSSS1111S1Z5', cname: 'S' }] } : { status: 0, error: { message: 'No Data Found' } }) : json({ b2b: [{ ctin: '24SSSSS1111S1Z5', inv: [{ inum: '1' }] }] }));
await pull('gstr2a_pull', RET, TWOA(OTHER));
ok(filed().length === 1 && !('summary' in filed()[0]) && /^PULL FAILED: .*another client/.test(st()), 'a GSTR-2A names no GSTIN: the login is asked, and it is not saved', filed());
await pull('gstr2a_pull', RET, TWOA(client.creds.gstin));
ok(st() === 'Pulled' && filed()[0].summary.b2b.length === 1, 'the same GSTR-2A in the right login: saved', filed());

console.log(fail ? `\n${fail} check(s) FAILED` : '\nall checks passed');
process.exit(fail ? 1 : 0);

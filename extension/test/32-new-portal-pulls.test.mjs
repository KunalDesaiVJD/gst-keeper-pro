// IMS, TDS / TCS credit received, Liability Register Part II and blocked credit
// (step newportal). Runs the shipped content.js and inject.js:
//  1. the reading (npRowsFromJson, npRefuses …) on made-up answers;
//  2. the whole walk in a real browser on made-up portal pages, when Playwright
//     is there: menu link, the page's own answers, tables on screen, paging, the
//     counts, and what is written when a page is not understood or was read before.
// The pages are written from the portal's public manuals; the live pages have not been seen.
//   node test/32-new-portal-pulls.test.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const src = read('content.js');
const bg = read('background.js');
let failed = 0;
const ok = (c, m, info) => { if (c) console.log('  ok   ' + m); else { failed++; console.log('  FAIL ' + m + (info === undefined ? '' : '  ' + JSON.stringify(info))); } };

const block = src.slice(src.indexOf('  function npKinds()'), src.indexOf('  // ── end new portal pulls ──'));
const T = new Function('normKey', 'oneLine', 'ledgerSaysNoRecords', block + '\nreturn { npRowsFromJson, npRefuses, npSaysNone, npShape, npKinds, npVerdict, npAction };')(
  (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, ''), (t) => String(t || '').replace(/\s+/g, ' ').trim(),
  (t) => /no\s+records?\s+found/i.test(t));

// ── reading ──
const G = '27AAAAA0000A1Z5';
let r = T.npRowsFromJson('IMS', { status: 1, data: { b2b: [{ stin: G, trdnm: 'ALPHA', inum: 'A-1', idt: '01-11-2026', action: 'N', rtnprd: '112026', srcform: 'R1', val: 118, txval: 100, iamt: 18, camt: 0, samt: 0, cess: 0 }], b2bcn: [{ stin: G, nt_num: 'CN-1', nt_dt: '02-11-2026', action: 'R', val: 11.8, txval: 10, camt: 0.9, samt: 0.9 }] } });
ok(r.length === 2 && r[0].section === 'b2b' && r[0].action === 'No action' && r[0].igst === 18 && r[0].name === 'ALPHA', 'IMS invoice read', r[0]);
ok(r[1].section === 'cn' && r[1].action === 'Rejected' && r[1].cgst === 0.9, 'IMS credit note read');
r = T.npRowsFromJson('IMS', { cpty: [{ ctin: G, trdnm: 'BETA', inv: [{ inum: '7', idt: '03-11-2026', val: 210, itms: [{ itm_det: { txval: 100, iamt: 5 } }, { itm_det: { txval: 100, iamt: 5 } }] }] }] }, 'b2b');
ok(r.length === 1 && r[0].gstin === G && r[0].taxable === 200 && r[0].igst === 10 && r[0].action === '', 'supplier fields carried down, lines added up, no action = left blank', r);
ok(T.npRowsFromJson('IMS', { summary: [{ section: 'b2b', na: 4, acc: 1, val: 900, iamt: 18 }] }).length === 0, 'a summary of counts is not a record');
r = T.npRowsFromJson('TDS_TCS_CREDIT', { data: { tds: [{ ctin: G, amt_ded: 5000, iamt: 0, camt: 50, samt: 50, flag: 'A' }], tcsa: [{ stin: G, txval: 100, iamt: 1 }] } });
ok(r.length === 2 && r[0].section === 'tds' && r[0].taxable === 5000 && r[0].cgst === 50 && r[0].action === 'Accepted' && r[1].section === 'tcsa', 'TDS and TCS read', r);
r = T.npRowsFromJson('LIABILITY_REG_2', { tr: [{ dt: '05/06/2026', refno: 'X1', demid: 'D9', desc: 'Demand', tr_typ: 'Dr', igst: { tx: 10, intr: 2, pen: 1, fee: 0, oth: 0, tot: 13 }, cgst: { tx: 0 }, tot_rng_bal: 13 }] });
ok(r.length === 1 && r[0].demandId === 'D9' && r[0].igst === 10 && r[0].interest === 2 && r[0].penalty === 1 && r[0].balance === 13, 'Part II row with tax, interest and penalty apart', r);
r = T.npRowsFromJson('BLOCKED_CREDIT', { data: [{ dt: '05/06/2026', refno: 'B1', desc: 'Credit blocked under Rule 86A', igst: 0, cgst: 500, sgst: 500, cess: 0 }, { dt: '09/06/2026', refno: 'B2', desc: 'Unblocked', cgst: 500, sgst: 500 }] });
ok(r.length === 2 && r[0].action === 'Blocked' && r[1].action === 'Unblocked', 'blocked and unblocked told apart', r);
ok(!/500|ALPHA/.test(T.npShape({ a: 500, b: ['ALPHA'] })), 'the note of an answer not understood holds names only');

// ── never presses anything that acts ──
const el = (tag, text, attrs = {}) => ({ tagName: tag, textContent: text, title: '', id: attrs.id || '', value: attrs.value, type: attrs.type, getAttribute: (a) => attrs[a] ?? null });
for (const t of ['Accept', 'Reject', 'SAVE', 'Submit', 'FILE TDS TCS CREDIT RECEIVED', 'RESET', 'GENERATE SUMMARY', 'COMPUTE GSTR-2B', 'PROCEED TO FILE', 'Sign']) ok(T.npRefuses(el('BUTTON', t)), 'refuses "' + t + '"');
ok(T.npRefuses(el('BUTTON', 'Go', { 'ng-click': 'saveAll()' })) && T.npRefuses(el('INPUT', '', { type: 'checkbox' })), 'refuses a save behind other words, and a tick box');
for (const t of ['VIEW', 'PREPARE ONLINE', 'B2B Invoices', 'TDS Credit Received Total Accepted Count 0', 'Next', 'BACK']) ok(!T.npRefuses(el('BUTTON', t)), 'may press "' + t + '"');
const kindClicks = block.match(/\.click\(\)/g).length;
ok(kindClicks === 4, 'every other press goes through npPress (npPress itself, the notice\'s OK, GO, SEARCH)', kindClicks);

// ── verdict ──
const V = (counts, rows, x = {}) => T.npVerdict({}, { counts }, { rows, ...x }, { bad: [] });
ok(V({ b2b: 2 }, [{ section: 'b2b' }, { section: 'b2b' }]).ok, 'counts tie: complete');
ok(!V({ b2b: 3 }, [{ section: 'b2b' }]).ok && /1 of 3/.test(V({ b2b: 3 }, [{ section: 'b2b' }]).short[0]), 'one of three: short');
ok(V({ b2b: 0 }, []).none && !V({}, []).ok && V({}, [], { saysNone: true }).none, 'nothing there only when the portal says so');

// ── wiring ──
ok(/job\.step === 'newportal' \|\| uploadSteps/.test(src) && /job\.step === 'newportal'\) await handleNewPortalPull/.test(src), 'bounce list and dispatch');
for (const m of Object.keys(T.npKinds())) ok(bg.split("'" + m + "'").length === 3, m + ' is queued and needs its month');

// ── the walk, in a browser ──
let chromium = null;
try { chromium = createRequire(import.meta.url)('playwright').chromium; }
catch (e) { try { chromium = createRequire('/usr/lib/node_modules/x.js')('playwright').chromium; } catch (e2) { console.log('  skip the walk: Playwright is not here'); } }

const menu = '<nav><a href="https://return.gst.gov.in/imsx/dash">Invoice Management System (IMS) Dashboard</a><a href="https://return.gst.gov.in/tdsx/dash">TDS and TCS credit received</a><a href="https://return.gst.gov.in/ledx/liab">Electronic Liability Register</a><a href="https://return.gst.gov.in/ledx/cred">Electronic Credit Ledger</a><a>Logout</a></nav>';
const bomb = '<button onclick="window.__acted(this.textContent)">SAVE</button><button onclick="window.__acted(this.textContent)">Accept</button><button onclick="window.__acted(this.textContent)">RESET</button>';
const inv = (i) => ({ stin: G, trdnm: 'ALPHA', inum: 'A-' + i, idt: '01-11-2026', action: i % 2 ? 'A' : 'P', val: 118, txval: 100, iamt: 18 });
const pages = (opt) => ({
  '/services/auth/fowelcome': menu,
  '/imsx/dash': menu + '<div><h4>Inward Supplies</h4><a href="/imsx/inward">VIEW</a></div><div><h4>Outward Supplies</h4><a href="/imsx/out">VIEW</a></div>',
  '/imsx/inward': menu + bomb + '<div class="modal"><p>Records are as on date</p><button onclick="this.parentNode.remove()">OKAY</button></div><ul><li><a role="tab" onclick="void 0">All other ITC</a></li></ul>'
    + '<table><tr><th>Category</th><th>No Action</th><th>Accepted</th></tr><tr><td><a href="/imsx/b2b">B2B - Invoices</a></td><td>0</td><td>' + (opt.count || 3) + '</td></tr><tr><td><a href="/imsx/cn">B2B - Credit Notes</a></td><td>1</td><td>0</td></tr><tr><td><a href="/imsx/dn">B2B - Debit Notes</a></td><td>0</td><td>0</td></tr></table>',
  '/imsx/b2b': menu + bomb + '<div id=l></div><button id=n>Next</button><button onclick="history.back()">BACK</button><script>let p=1;const go=()=>fetch("/api/b2b?p="+p).then(r=>r.json()).then(j=>{l.textContent=j.data.b2b.map(x=>x.inum).join(",")});n.onclick=()=>{p++;n.disabled=p>1;go()};go()</script>',
  '/imsx/cn': menu + '<table><thead><tr><th rowspan=2>GSTIN of supplier</th><th colspan=3>Credit note details</th><th rowspan=2>Taxable value</th><th rowspan=2>Integrated tax</th><th rowspan=2>Status</th></tr><tr><th>Note No.</th><th>Note Date</th><th>Note Value</th></tr></thead><tbody><tr><td>' + G + '</td><td>CN-9</td><td>03/11/2026</td><td>1,180.00</td><td>1,000.00</td><td>180.00</td><td>Pending</td></tr></tbody></table><button onclick="history.back()">BACK</button>',
  '/tdsx/dash': menu + '<select><option>x</option><option>2026-27</option></select><select><option>x</option><option>June</option></select><button class="btn srchbtn" onclick="tile.hidden=false">SEARCH</button><div id=tile hidden><p>TDS and TCS credit received</p><a href="/tdsx/info">PREPARE ONLINE</a></div>',
  '/tdsx/info': menu + '<p>Important Message</p><a href="/tdsx/sum">PREPARE ONLINE</a>',
  '/tdsx/sum': menu + '<button onclick="window.__acted(this.textContent)">GENERATE SUMMARY</button><a href="/tdsx/tds">TDS Credit Received Total Number of Records 1</a><a href="/tdsx/none">Amendments to TDS Credit Received Total Number of Records 0</a><a href="/tdsx/tcs">TCS Credit Received</a>',
  '/tdsx/tds': menu + bomb + '<script>fetch("/api/tds")</script><button onclick="history.back()">BACK</button>',
  '/tdsx/tcs': menu + '<p>' + (opt.silent ? 'Loading' : 'No records found') + '</p><button onclick="history.back()">BACK</button>',
  '/ledx/liab': menu + '<p>Part-I</p><a href="/ledx/liab2">Part-II: Other than return related liabilities</a><script>fetch("/api/part1")</script>',
  '/ledx/liab2': menu + '<input id=sumlg_frdt value=""><input id=sumlg_todt value=""><button id=g>GO</button><p id=m></p><script>fetch("/api/part2?default");g.onclick=()=>fetch("/api/part2?f="+sumlg_frdt.value).then(r=>r.json()).then(()=>m.textContent="done")</script>',
  '/ledx/cred': menu + '<a href="/ledx/blk">Blocked Credit Balance</a>',
  '/ledx/blk': menu + '<input id=sumlg_frdt><input id=sumlg_todt><button id=g>GO</button><p id=m></p><script>g.onclick=()=>{m.textContent=' + JSON.stringify(opt.blk || 'No records found for the selected period') + '}</script>',
});
const api = (path, q) => path === '/api/b2b' ? { data: { b2b: q === 'p=1' ? [inv(1), inv(2)] : [inv(3)] } }
  : path === '/api/tds' ? { data: { tds: [{ ctin: G, amt_ded: 5000, camt: 50, samt: 50, flag: 'N' }] } }
  : path === '/api/part1' ? { tr: [{ dt: '01/05/2026', refno: 'P1', desc: 'Return', igst: { tx: 999 } }] }
  : path === '/api/part2' ? { tr: q === 'default' ? [{ dt: '01/01/2020', refno: 'OLD', demid: 'D0', igst: { tx: 1 } }] : [{ dt: '05/06/2026', refno: 'X1', demid: 'D9', desc: 'Demand', tr_typ: 'Dr', cgst: { tx: 10, intr: 2 }, tot_rng_bal: 12 }] } : null;

async function run(browser, mode, opt = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const mem = { gstk_active_job: { mode, step: 'newportal', period: '06/2026', periods: ['06/2026'], startedAt: Date.now(), clients: [{ clientId: 'c1', creds: { name: 'Test', gstin: G } }] } };
  const calls = []; const acted = [];
  await ctx.exposeFunction('__acted', (t) => { acted.push(t); });
  await ctx.exposeFunction('__store', (op, a) => { if (op === 'get') return { [a]: mem[a] }; if (op === 'set') Object.assign(mem, JSON.parse(JSON.stringify(a))); else delete mem[a]; return null; });
  await ctx.exposeFunction('__msg', (m) => { calls.push(m); if (m.fn === 'getFiledReturnHead') return opt.head || null; if (m.fn === 'upsertFiledReturn' && opt.saveFails) return { __err: 'refused' }; return null; });
  await ctx.addInitScript({ content: read('inject.js') });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    const j = api(u.pathname, u.search.slice(1));
    if (j) return route.fulfill({ json: j });
    const h = pages(opt)[u.pathname];
    return route.fulfill({ status: h ? 200 : 404, contentType: 'text/html', body: '<!doctype html><html><body>' + (h || 'gone') + '</body></html>' });
  });
  const shim = `(() => { const chrome = { runtime: { getManifest: () => ({ version: '0' }), sendMessage: (m, cb) => { const p = window.__msg(m).then((r) => r && r.__err ? { ok: false, error: r.__err } : { ok: true, result: r, data: r }); if (cb) { p.then(cb); return; } return p; } , lastError: null, onMessage: { addListener() {} } },
    storage: { local: { get: (k) => window.__store('get', k), set: (o) => window.__store('set', o), remove: (k) => window.__store('remove', k) } } };\n`;
  page.on('load', () => { if (!mem.gstk_active_job) return; page.evaluate(shim + read('db.js') + '\n' + src + '\n})()').catch(() => {}); });
  await page.goto('https://services.gst.gov.in/services/auth/fowelcome');
  const t0 = Date.now();
  while (Date.now() - t0 < 110000 && !calls.some((c) => c.fn === 'upsertFiledReturn')) await new Promise((x) => setTimeout(x, 300));
  const saves = calls.filter((c) => c.fn === 'upsertFiledReturn').map((c) => c.args);
  await ctx.close();
  return { save: saves[0], acted, calls };
}
if (chromium) {
  let browser = null;
  try { browser = await chromium.launch(); } catch (e) { console.log('  skip the walk: no browser (' + String(e.message).split('\n')[0] + ')'); }
  if (browser) {
    const [ims, short, kept, liab, none, odd, tds, silent] = await Promise.all([
      run(browser, 'ims_pull'), run(browser, 'ims_pull', { count: 5 }), run(browser, 'ims_pull', { count: 5, head: { status: 'Pulled' } }),
      run(browser, 'liability2_pull'), run(browser, 'blockedcredit_pull'), run(browser, 'blockedcredit_pull', { blk: 'Something unexpected' }), run(browser, 'tdstcs_pull'), run(browser, 'tdstcs_pull', { silent: true }),
    ]);
    const p = (x) => (x.save && x.save[3]) || {};
    ok(ims.save && ims.save[2] === 'IMS' && p(ims).status === 'Pulled' && p(ims).pulled_at, 'IMS: Pulled', ims.save);
    const rows = (p(ims).summary || { rows: [] }).rows;
    ok(rows.filter((x) => x.section === 'b2b').length === 3, 'IMS: both pages of the invoices, from the page\'s own answers', rows);
    ok(rows.some((x) => x.section === 'cn' && x.docNo === 'CN-9' && x.taxable === 1000 && x.igst === 180 && x.action === 'Pending'), 'IMS: a list only on screen read from its table', rows.filter((x) => x.section === 'cn'));
    ok([ims, short, kept, liab, none, odd, tds, silent].every((x) => !x.acted.length), 'nothing that acts was pressed', ims.acted);
    ok(/^PARTLY READ: b2b: 3 of 5/.test(p(short).status) && p(short).summary._meta.complete === false, 'counts that do not tie: PARTLY READ', p(short).status);
    ok(/^PULL FAILED: only partly read.*earlier figures kept/.test(p(kept).status) && !('summary' in p(kept)) && !('pulled_at' in p(kept)), 'a part never written over an earlier good pull', p(kept));
    ok(tds.save && tds.save[1] === '06/2026' && p(tds).status === 'Pulled' && p(tds).summary.rows.length === 1 && p(tds).summary.rows[0].section === 'tds' && p(tds).summary._meta.counts.tcs === 0, 'TDS / TCS: month chosen, tile opened, an empty list told from an unread one', tds.save);
    ok(silent.save && /^PARTLY READ: tcs: opened, no record understood/.test(p(silent).status), 'a list opened on its own page that neither shows a record nor says it is empty is not called complete', silent.save);
    const L = p(liab);
    ok(liab.save && liab.save[1] === '03/2027' && L.status === 'Pulled' && L.summary.rows.length === 1 && L.summary.rows[0].demandId === 'D9' && L.summary.rows[0].interest === 2, 'Part II: only its own rows, of the year asked for, under the FY', liab.save);
    ok(/shows no records/.test(p(none).status) && p(none).summary._meta.noRecords === true, 'blocked credit: the portal says none', p(none));
    ok(/^PULL FAILED/.test(p(odd).status) && !('summary' in p(odd)), 'a page not understood is a failure, never "none"', p(odd));
    await browser.close();
  }
}
console.log(failed ? failed + ' FAILED' : 'all passed');
process.exit(failed ? 1 : 0);

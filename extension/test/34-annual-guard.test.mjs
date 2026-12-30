// 0.21.16: the portal's file button on GSTR-9 / 9C waits for the lock (annualguard.js). The shipped script in a real
// browser on made-up portal pages (from the portal's public manuals; the live pages have not been seen).
// Real mouse presses. What matters most: it holds only on proof, and anything unclear lets the press go on.
//   node test/34-annual-guard.test.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const src = read('annualguard.js');
const bg = read('background.js');
let failed = 0;
const ok = (c, m, info) => { if (c) console.log('  ok   ' + m); else { failed++; console.log('  FAIL ' + m + (info === undefined ? '' : '  ' + JSON.stringify(info))); } };

// ── wiring ──
const man = JSON.parse(read('manifest.json'));
const entry = man.content_scripts.find((c) => c.js.includes('annualguard.js'));
ok(entry && entry.js.length === 1 && entry.matches.join() === 'https://return.gst.gov.in/*' && !entry.world, 'its own entry, apart from content.js, on the returns site only');
const allow = bg.slice(bg.indexOf('const PORTAL_FNS'), bg.indexOf(']);', bg.indexOf('const PORTAL_FNS')));
for (const f of ['annualFilingLockState', 'annualFilingWarningPassed']) ok(allow.includes("'" + f + "'") && bg.includes('  ' + f + ': ('), f + ' may be asked from the portal tab');
ok(!/\.submit\(|PATCH|DELETE|method:/.test(src) && src.match(/\.click\(\)/g).length === 1, 'it sends nothing to the portal and presses only the button the person pressed');

let chromium = null;
try { chromium = createRequire(import.meta.url)('playwright').chromium; }
catch (e) { try { chromium = createRequire('/usr/lib/node_modules/x.js')('playwright').chromium; } catch (e2) { console.log('  skip the pages: Playwright is not here'); } }

const G = '27AAAAA0000A1Z5';
const LOCK = { state: 'not_locked', mode: 'strict', client: 'ALPHA <b>TRADERS</b>', stage: 'prepared', waiting_on: 'Gita' };
const B = (t, x = '') => `<button ${x} onclick="window.done.push(this.textContent.trim())">${t}</button>`;
const nine = (fy = '2025-26', body = '') => `<script>window.done=[]</script><h4>GSTR-9 Annual Return</h4><p>Financial Year - ${fy}</p>${body}${B('PREVIEW DRAFT GSTR9')}${B('COMPUTE LIABILITIES')}${B('<span>Proceed to File</span>')}${B('FILE GSTR-9')}${B('FILE GSTR-9C')}${B('FILE WITH EVC')}${B('FILE WITH DSC')}${B('UPLOAD')}`;

if (chromium) {
  const browser = await chromium.launch();
  // o: path, html, answer (lock state, or a function of the call number), portal (formdetails data / 'hang' / 'html'), app ('hang' / 'error')
  async function run(o, steps) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const asked = { portal: [], app: [] };
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.exposeFunction('__bg', async (msg) => {
      asked.app.push([msg.fn, ...msg.args]);
      if (o.app === 'hang') return new Promise(() => {});
      if (o.app === 'error') return { error: 'RPC annual_filing_lock_state -> 503' };
      const n = asked.app.filter((x) => x[0] === msg.fn).length;
      if (msg.fn === 'annualFilingWarningPassed') return { ok: true, data: null };
      return { ok: true, data: typeof o.answer === 'function' ? o.answer(n) : o.answer };
    });
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.includes('/formdetails')) {
        asked.portal.push(u.search);
        if (o.portal === 'hang') return;
        if (o.portal === 'html') { await r.fulfill({ contentType: 'text/html', body: '<html>Request Rejected</html>' }); return; }
        await r.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 1, data: o.portal || { gstin: G, status: 'NF' } }) });
        return;
      }
      if (/\/api\//.test(u.pathname)) { await r.fulfill({ contentType: 'application/json', body: '{"status":1,"data":{}}' }); return; }
      await r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + o.html });
    });
    await page.addInitScript({ content: read('inject.js') });
    await page.addInitScript(() => { window.chrome = { runtime: { lastError: undefined, sendMessage: (m, cb) => { window.__bg(m).then(cb); } } }; });
    await page.goto('https://return.gst.gov.in' + (o.path || '/returns2/auth/gstr9/dashboard'));
    if (o.before) await page.evaluate(o.before);
    await page.addScriptTag({ content: src });
    const h = {
      page, asked, errors,
      press: async (t) => page.getByRole('button', { name: t, exact: true }).click(),
      done: () => page.evaluate(() => window.done),
      box: () => page.evaluate(() => { const e = document.getElementById('gstk-annual-guard'); return e ? e.shadowRoot.textContent : ''; }),
      until: async (f, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; },
    };
    await steps(h);
    ok(errors.length === 0, '   no error on the page', errors);
    await ctx.close();
  }
  const held = async (h, t) => { await h.press(t); return (await h.until(async () => /Not locked in GST Keeper/.test(await h.box()))) && (await h.done()).length === 0; };
  const goes = async (h, t) => { await h.press(t); return h.until(async () => (await h.done()).length === 1); };

  console.log('held');
  for (const t of ['Proceed to File', 'FILE GSTR-9', 'FILE GSTR-9C', 'FILE WITH EVC', 'FILE WITH DSC']) {
    await run({ html: nine(), answer: LOCK }, async (h) => {
      ok(await held(h, t), t + ' does not reach the portal while not locked');
      if (t === 'Proceed to File') {
        const s = await h.box();
        ok(/ALPHA <b>TRADERS<\/b>/.test(s) && /Prepared, not verified/.test(s) && /Gita/.test(s) && /2025-26/.test(s) && s.includes(G), 'the box says client, GSTIN, year, stage and whom it waits for, as text', s);
        ok(h.asked.portal[0] === '?rtn_prd=032026&rtn_typ=GSTR9' && JSON.stringify(h.asked.app) === JSON.stringify([['annualFilingLockState', G, '2025-26']]), 'asked for this login and this year', h.asked);
        await h.page.getByRole('button', { name: 'Close', exact: true }).click();
        ok(await h.box() === '' && (await h.done()).length === 0, 'Close files nothing');
      }
    });
  }
  await run({ html: nine(), answer: (n) => (n === 1 ? LOCK : { state: 'ok', mode: 'strict' }) }, async (h) => {
    await held(h, 'FILE GSTR-9');
    await h.page.getByRole('button', { name: 'Close', exact: true }).click();
    ok(await goes(h, 'FILE GSTR-9'), 'locked meanwhile: the next press goes on at once');
  });
  await run({ html: nine(), answer: LOCK, path: '/returns2/auth/gstr9c/file' }, async (h) => { ok(await held(h, 'FILE GSTR-9C'), 'the GSTR-9C page too'); });
  await run({ html: nine('2025-26', '<select><option>Financial Year 2024-25</option><option>Financial Year 2025-26</option></select>'), answer: LOCK }, async (h) => { ok(await held(h, 'FILE GSTR-9'), 'a drop-down of years does not hide the page\'s own year'); });

  console.log('goes on');
  await run({ html: nine(), answer: { state: 'ok', mode: 'strict' } }, async (h) => {
    ok(await goes(h, 'Proceed to File'), 'locked: pressed once, reaches the portal once');
    await h.press('FILE GSTR-9');
    ok(JSON.stringify(await h.done()) === JSON.stringify(['Proceed to File', 'FILE GSTR-9']) && h.asked.app.length === 1, 'the answer stands for a minute, the next press is not touched');
  });
  for (const s of ['exception', 'no_working', 'no_client', 'not_covered', 'off']) {
    await run({ html: nine(s === 'not_covered' ? '2024-25' : '2025-26'), answer: { state: s, mode: 'strict' } }, async (h) => { ok(await goes(h, 'FILE GSTR-9') && await h.box() === '', s + ': goes on without a word'); });
  }
  for (const t of ['PREVIEW DRAFT GSTR9', 'COMPUTE LIABILITIES', 'UPLOAD']) {
    await run({ html: nine(), answer: LOCK }, async (h) => { await h.press(t); ok((await h.done()).length === 1 && !h.asked.app.length && !h.asked.portal.length, t + ' is never touched'); });
  }
  for (const p of ['/returns/auth/gstr3b', '/returns/auth/gstr1', '/returns2/auth/gstr9a/dashboard', '/returns/auth/dashboard', '/returns2/auth/gstr9b']) {
    await run({ html: nine(), answer: LOCK, path: p }, async (h) => { await h.press('Proceed to File'); ok((await h.done()).length === 1 && !h.asked.app.length, p + ' is never touched'); });
  }

  console.log('not sure: goes on, and says so');
  const unsure = async (name, o, re) => run({ html: nine(), answer: LOCK, ...o }, async (h) => {
    const t0 = Date.now();
    ok(await goes(h, 'FILE GSTR-9') && re.test(await h.box()), name + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)', await h.box());
    await h.press('FILE WITH EVC');
    ok((await h.done()).length === 2, '   and the next step is not held up again');
  });
  await unsure('no year on the page', { html: nine().replace('Financial Year - 2025-26', '') }, /financial year could not be read/);
  await unsure('two years on the page', { html: nine('2025-26', '<p>FY 2024-25</p>') }, /financial year could not be read/);
  await unsure('the page asked for another year than it shows', { before: () => fetch('/returns2/auth/api/gstr9/getDetails?ret_period=032025') .then(() => new Promise((r) => setTimeout(r, 100))) }, /financial year could not be read/);
  await unsure('the portal gives no GSTIN', { portal: { status: 'NF' } }, /whose return/);
  await unsure('the portal answers with a web page', { portal: 'html' }, /whose return/);
  await unsure('the portal does not answer', { portal: 'hang' }, /whose return/);
  await unsure('GST Keeper refuses or is down', { app: 'error' }, /did not answer/);
  await unsure('GST Keeper does not answer', { app: 'hang' }, /did not answer/);
  await run({ html: nine('2025-26', '<p>ITC of FY 2024-25 availed</p>'), answer: LOCK, before: () => fetch('/returns2/auth/api/gstr9/getDetails?gstin=x&ret_period=032026').then(() => new Promise((r) => setTimeout(r, 100))) }, async (h) => { ok(await held(h, 'FILE GSTR-9'), 'two years named, the page\'s own request says which: held for that one'); });
  await run({ html: nine(), answer: LOCK, before: () => { sessionStorage.setItem('__gstkG9', JSON.stringify([{ url: '/x?ret_period=032025', at: 5, body: {} }])); } }, async (h) => { ok(await held(h, 'FILE GSTR-9') && h.asked.app[0][2] === '2025-26', 'a request kept from an earlier page or client counts for nothing'); });

  console.log('warn');
  await run({ html: nine(), answer: { ...LOCK, mode: 'warn' } }, async (h) => {
    await held(h, 'FILE GSTR-9');
    const go = h.page.getByRole('button', { name: 'Go on with this reason', exact: true });
    await go.click();
    ok(/at least 10/.test(await h.box()) && (await h.done()).length === 0, 'no reason, no filing');
    await h.page.getByRole('textbox', { name: 'Reason' }).fill('Last day, partner told by phone');
    await go.click();
    ok(await h.until(async () => (await h.done()).length === 1), 'with a reason the press goes on, once');
    ok(JSON.stringify(h.asked.app[1]) === JSON.stringify(['annualFilingWarningPassed', G, '2025-26', 'Last day, partner told by phone']), 'and the reason is recorded', h.asked.app);
    await h.press('FILE WITH EVC');
    ok((await h.done()).length === 2, 'the next step does not ask again');
  });
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : 'All passed');
process.exit(failed ? 1 : 0);

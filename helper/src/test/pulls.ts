/* eslint-disable @typescript-eslint/no-explicit-any -- fakes mirror untyped portal JSON */
// Data-pull modes of the real extension, end to end inside the Helper:
// GST Keeper asks (window message, as the app does), the background opens a
// portal window, content.js logs in (the harness types the CAPTCHA like a
// person and presses LOGIN), runs the mode against faked portal JSON and
// writes to the faked database. Only the Helper's host and shim are under
// test; the fakes are shaped from what content.js reads.
import { BrowserWindow, WebContents } from 'electron';
import type { ExtHost } from '../main/extHost';

export type Res = { status?: number; type?: string; headers?: Record<string, string>; body: string | Buffer | null };
export type Route = (method: string, u: URL, h: Record<string, any>, body: string) => Res | null;

export interface PullCtx {
  ext: ExtHost;
  /** Runs code in the GST Keeper page (the Helper's own window, or Chrome through the local bridge). */
  appExec: (code: string) => Promise<any>;
  check: (name: string, fn: () => Promise<string | void>) => Promise<void>;
  until: <T>(fn: () => any, ms?: number, step?: number) => Promise<T>;
  sleep: (ms: number) => Promise<void>;
  dbCalls: { method: string; url: string; device: string | null; body?: string }[];
  portalReqs: { method: string; url: string; body?: string }[];
  addRoute: (r: Route) => void;
  client: { id: string; name: string; gstin: string; gst_user_id: string };
  inBg: (code: string) => Promise<any>;
}

const json = (v: any, status = 200): Res => ({ status, type: 'application/json', body: JSON.stringify(v) });
const html = (body: string, title = 'GST Portal'): Res => ({ type: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>` });

export async function runPullChecks(c: PullCtx) {
  const G = c.client.gstin;
  const header = `<header><nav><a href="/services/logout">Logout</a><span>${G}</span></nav></header>`;
  let loggedIn = false;

  // The portal's login, a logged-in landing page, the identity check and logout.
  c.addRoute((method, u) => {
    if (u.hostname === 'services.gst.gov.in' && u.pathname === '/services/login') {
      return html(`<form id="lf" onsubmit="event.preventDefault(); if (document.querySelector('#captcha').value === '123456') { document.cookie = 'AuthToken=tok123; domain=.gst.gov.in; path=/; secure'; location.href = '/services/auth/fowelcome'; } else { document.querySelector('#err').textContent = 'Enter valid Letters shown.'; }">
        <input id="username"><input id="user_pass" type="password">
        <img id="imgCaptcha" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><input id="captcha">
        <span id="err" class="err"></span><button type="submit">LOGIN</button></form>`, 'GST Portal login');
    }
    if (u.hostname === 'services.gst.gov.in' && u.pathname === '/services/auth/profile/detail') { loggedIn = true; return json({ gstin: G, lgnmbzpr: c.client.name }); }
    if (u.hostname === 'services.gst.gov.in' && u.pathname === '/services/logout') { loggedIn = false; return html('<p>You have logged out.</p>'); }
    if (/(^|\.)gst\.gov\.in$/.test(u.hostname) && /\/auth\//.test(u.pathname) && method === 'GET' && !/\/api\//.test(u.pathname)) {
      return html(`${header}<h1>Dashboard</h1><p>${u.pathname}</p>`);
    }
    return null;
  });

  const tabsOnLogin = () => BrowserWindow.getAllWindows().map((w) => w.webContents).filter((wc) => !wc.isDestroyed() && wc.getURL().includes('/services/login'));
  const activeJob = () => c.inBg("chrome.storage.local.get('gstk_active_job').then((o) => o.gstk_active_job || null)");
  const pageText = async (wc: WebContents) => { try { return String(await wc.executeJavaScript('location.href + " :: banner: " + ((document.getElementById("gstk-banner") || {}).textContent || "(none)") + " :: " + (document.body ? document.body.innerText : "")')).replace(/\s+/g, ' ').slice(0, 600); } catch { return '(page gone)'; } };
  await c.inBg("window.__jobs = []; chrome.storage.onChanged.addListener((ch) => { if (ch.gstk_active_job) { const v = ch.gstk_active_job.newValue; window.__jobs.push(v ? v.mode + ':' + v.step : '(cleared)'); if (window.__jobs.length > 60) window.__jobs.shift(); } }); true");

  // Types the CAPTCHA and presses LOGIN in the job's login window, like a person.
  async function personLogsIn(before: Set<number>) {
    const wc = await c.until<WebContents>(() => tabsOnLogin().find((w) => !before.has(w.id)) || null, 20000);
    await c.until(async () => (await wc.executeJavaScript("(document.querySelector('#user_pass') || {}).value || ''")) ? true : null, 20000);
    await c.sleep(600);
    await wc.executeJavaScript("(() => { const i = document.querySelector('#captcha'); i.focus(); i.value = '123456'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('button[type=submit]').click(); })()");
    return wc;
  }

  // Runs one mode: sends the app's message, logs in, waits for the job to end.
  const appMode = (m: any) => { const v: any = Object.values(m)[0]; return v.mode || (m.__gstkPull2B ? 'twob' : m.__gstkPullReturns ? 'returnpdf' : ''); };
  async function runMode(name: string, appMsg: any, done: () => any, ms = 45000) {
    await c.inBg('window.__jobs.splice(0)');
    const before = new Set(tabsOnLogin().map((w) => w.id));
    const dbStart = c.dbCalls.length;
    const prStart = c.portalReqs.length;
    await c.appExec(`postMessage(${JSON.stringify(appMsg)}, location.origin)`);
    const wc = await personLogsIn(before);
    try {
      const r = await c.until(async () => (await done()) || null, ms, 300);
      // The job ends a moment after its last write (as in Chrome); the next
      // check starts only then, or the old tab's end would clear the new job.
      try { await c.until(async () => { const j = await activeJob(); return !j || j.mode !== appMode(appMsg) ? true : null; }, 20000, 300); } catch { /* reported by the next check if it matters */ }
      return { wc, r, db: c.dbCalls.slice(dbStart), portal: c.portalReqs.slice(prStart) };
    } catch (e) {
      const job = await activeJob();
      const hist: string[] = await c.inBg('window.__jobs.splice(0)');
      const all = await Promise.all(BrowserWindow.getAllWindows().map(async (w) => w.webContents.isDestroyed() ? '' : w.webContents.id + '=' + w.webContents.getURL().slice(0, 80)));
      throw new Error(`${name}: ${(e as Error).message}; job step ${job ? job.step : '(none)'}; steps seen ${hist.filter((x, i) => x !== hist[i - 1]).join(' > ')}; tab ${wc.id}${wc.isDestroyed() ? ' (closed)' : ''} "${await pageText(wc)}"; windows ${all.filter(Boolean).join(' , ')}; portal: ${c.portalReqs.slice(prStart).map((p) => p.method + ' ' + p.url).join(' | ').slice(0, 900)}`);
    }
  }
  const only = process.env.GSTK_ONLY ? new RegExp(process.env.GSTK_ONLY) : null;
  const check = (name: string, fn: () => Promise<string | void>) => (only && !only.test(name) ? Promise.resolve() : c.check(name, fn));
  const wrote = (since: number, re: RegExp, bodyRe?: RegExp) => c.dbCalls.slice(since).find((d) => re.test(d.url) && d.method !== 'GET' && (!bodyRe || bodyRe.test(d.body || '')));

  // ── GSTR-3B (filed) ──────────────────────────────────────────────────────
  c.addRoute((_m, u) => {
    if (u.hostname !== 'return.gst.gov.in') return null;
    if (u.pathname === '/returns/auth/api/gstr3b/summary') return json({ status: 1, data: { ret_period: u.searchParams.get('rtn_prd'), sup_details: { osup_det: { txval: 1000, iamt: 180 } } } });
    if (u.pathname === '/returns/auth/api/formdetails') return json({ status: 1, data: { arn: 'AA2705250000001', fil_dt: '20-06-2025', status: 'FIL' } });
    return null;
  });
  await check('pull: GSTR-3B (gstr3b_pull) logs in, reads the portal API and saves to gst_filed_returns', async () => {
    const s = c.dbCalls.length;
    const { db } = await runMode('gstr3b_pull', { __gstkPullSection: { clientId: c.client.id, mode: 'gstr3b_pull', period_months: ['05/2025'], actorId: null } },
      () => wrote(s, /gst_filed_returns/, /AA2705250000001/));
    const w = wrote(s, /gst_filed_returns/, /AA2705250000001/)!;
    return `${w.method} ${w.url.split('?')[0]} after ${db.length} database calls`;
  });

  const appGot = async (key: string) => {
    const l: [string, string][] = JSON.parse(await c.appExec('JSON.stringify(window.__got || [])'));
    return l.filter((x) => x[0] === key);
  };

  // ── Electronic Cash Ledger (another portal host, payment.gst.gov.in) ────
  c.addRoute((_m, u) => {
    if (u.hostname === 'payment.gst.gov.in' && u.pathname === '/payment/auth/api/cashdetls') {
      return json({ tr: [
        { dpt_dt: '05/05/2025', desc: 'Deposit', tr_typ: 'Cr', igst: { tx: 500 }, cgst: { tx: 0 }, sgst: { tx: 0 }, cess: { tx: 0 }, tot_rng_bal: 500 },
        { dpt_dt: '20/05/2025', desc: 'Utilisation', tr_typ: 'Dr', igst: { tx: 300 }, cgst: { tx: 0 }, sgst: { tx: 0 }, cess: { tx: 0 }, tot_rng_bal: 200 },
      ] });
    }
    return null;
  });
  await check('pull: Electronic Cash Ledger (cashledger) crosses to payment.gst.gov.in and saves 2 entries', async () => {
    const s = c.dbCalls.length;
    await runMode('cashledger', { __gstkPullSection: { clientId: c.client.id, mode: 'cashledger', period_months: ['05/2025'] } },
      () => wrote(s, /rpc\/portal_pull_replace/, /Utilisation/));
    const w = wrote(s, /rpc\/portal_pull_replace/, /Utilisation/)!;
    const sent = JSON.parse(w.body || '{}');
    if (sent.p_area !== 'cash_ledger' || sent.p_period !== '05/2025' || sent.p_error || (sent.p_rows || []).length !== 2) throw new Error('unexpected save: ' + String(w.body).slice(0, 400));
    return `portal_pull_replace ${sent.p_area} ${sent.p_period}, ${sent.p_rows.length} rows in one call`;
  });

  // ── Notices & Orders (portal JSON + the notice PDF uploaded to storage) ──
  const fakePdf = (lines: string[]) => {
    const text = lines.map((l, i) => `BT /F1 12 Tf 50 ${750 - i * 20} Td (${l}) Tj ET`).join('\n');
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let out = '%PDF-1.4\n';
    const offs: number[] = [];
    objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return out;
  };
  c.addRoute((method, u) => {
    if (u.hostname !== 'services.gst.gov.in') return null;
    if (u.pathname === '/services/auth/api/get/notices' && method === 'POST') {
      return json([{ noticeOrderId: 'ZA2705250000011', type: 'ASMT-10', descr: 'Notice for intimating discrepancies', dtOfIssue: '10/05/2025', dueDate: '10/06/2025', status: 'Reply Pending', issuedBy: 'Range 1', docId: 'D1', applnId: 'A1' }]);
    }
    if (u.pathname === '/litserv/auth/api/case/task/get') return json([]);
    if (u.pathname === '/document/D1/A1') return { type: 'application/pdf', body: fakePdf(['FORM GST ASMT-10', 'Reference ZA2705250000011']) };
    return null;
  });
  await check('pull: Notices & Orders (notices) reads the list, uploads the notice PDF and saves through sync_ingest', async () => {
    const s = c.dbCalls.length;
    await runMode('notices', { __gstkPullSection: { clientId: c.client.id, mode: 'notices', period_months: ['05/2025'] } },
      () => wrote(s, /rpc\/sync_ingest/, /ZA2705250000011/));
    const up = c.dbCalls.slice(s).find((d) => /storage\/v1\/object\/return-pdfs\/notices\//.test(d.url));
    if (!up) throw new Error('notice PDF not uploaded to storage');
    if (!(up.body || '').startsWith('%PDF-')) throw new Error('uploaded body is not the PDF');
    const ing = wrote(s, /rpc\/sync_ingest/, /ZA2705250000011/)!;
    if (!/storage\/v1\/object\/public\/return-pdfs\/notices\//.test(ing.body || '')) throw new Error('ingest row has no pdf_url');
    return 'sync_ingest with the notice and its stored PDF';
  });

  // ── GSTR-2B (dashboard selects + tile, then the portal's file download
  //    re-fetched by the background's downloads hook, relayed to the app) ──
  const dashboard = `${header}<div class="row">
    <select id="fy"><option value="">Select</option><option value="2024">2024-25</option><option value="2025">2025-26</option></select>
    <select id="q"><option value="">Select</option></select>
    <select id="m"><option value="">Select</option></select>
    <button class="srchbtn" onclick="document.querySelector('#tiles').style.display='block'">SEARCH</button></div>
    <div id="tiles" style="display:none">
      <div class="col-sm-4"><p>GSTR-1</p><button>DOWNLOAD</button></div>
      <div class="col-sm-4"><p>Auto - drafted ITC Statement GSTR-2B</p><button onclick="location.href='https://gstr2b.gst.gov.in/gstr2b/auth/gstr2bdwld'">Download</button></div>
      <div class="col-sm-4"><p>GSTR-3B</p><button>PREPARE ONLINE</button></div>
    </div>
    <script>
      const q = document.querySelector('#q'), m = document.querySelector('#m');
      document.querySelector('#fy').addEventListener('change', () => { q.innerHTML = '<option value="">Select</option><option value="1">Quarter 1 (Apr - Jun)</option><option value="2">Quarter 2 (Jul - Sep)</option>'; });
      q.addEventListener('change', () => { m.innerHTML = q.value === '1' ? '<option value="">Select</option><option value="04">April</option><option value="05">May</option><option value="06">June</option>' : ''; });
    </script>`;
  const xlsx = Buffer.concat([Buffer.from('PK\x03\x04', 'binary'), Buffer.alloc(400, 7)]);
  c.addRoute((_m, u) => {
    if (u.hostname === 'return.gst.gov.in' && u.pathname === '/returns/auth/dashboard') return html(dashboard, 'Returns Dashboard');
    if (u.hostname === 'gstr2b.gst.gov.in' && u.pathname === '/gstr2b/auth/gstr2bdwld') {
      return html(`${header}<h3>GSTR-2B download</h3><button onclick="location.href='https://gstr2b.gst.gov.in/gstr2b/auth/api/download/GSTR2B_052025.xlsx'">GENERATE EXCEL FILE TO DOWNLOAD</button>`, 'GSTR-2B');
    }
    if (u.hostname === 'gstr2b.gst.gov.in' && u.pathname.endsWith('.xlsx')) {
      return { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', headers: { 'content-disposition': 'attachment; filename="GSTR2B_052025.xlsx"' }, body: xlsx };
    }
    return null;
  });
  await check('pull: GSTR-2B (twob) picks the period on the dashboard, downloads the Excel and GST Keeper receives the file', async () => {
    await runMode('twob', { __gstkPull2B: { clientId: c.client.id, period_month: '05/2025' } }, async () => (await appGot('__gstkPull2BResult')).length);
    const r = JSON.parse((await appGot('__gstkPull2BResult'))[0][1].replace(/"fileB64":"[^"]*$/, '"fileB64":""}'));
    if (!r.ok) throw new Error('app got ' + JSON.stringify(r).slice(0, 200));
    return `app received ${r.fileName || 'the file'} for ${r.period}`;
  });

  // ── Filed return + checked PDF (e-Filed Returns, a PDF the page builds as a Blob) ──
  const pdf3b = fakePdf(['FORM GSTR-3B', 'ARN AA2705250000001', 'Date of ARN 20/06/2025']);
  const efiled = `${header}
    <select id="fy"><option value="">Select</option><option>2025-26</option></select>
    <select id="per"><option value="">Select</option><option>Monthly</option><option>Quarterly</option></select>
    <select id="mon"><option value="">Select</option><option>April</option><option>May</option></select>
    <select id="typ"><option value="">Select</option><option>GSTR1</option><option>GSTR3B</option></select>
    <button class="btn btn-primary pull-right" onclick="document.querySelector('#res').style.display=''">SEARCH</button>
    <table id="res" style="display:none"><tbody><tr><td>GSTR3B</td><td>2025-26</td><td>May</td><td>AA2705250000001</td><td>20/06/2025</td>
      <td><a title="download" href="#" onclick="event.preventDefault(); dl();">Download</a></td></tr></tbody></table>
    <script>const PDF = ${JSON.stringify(pdf3b).replace(/</g, '\\u003c')};
      function dl() { const b = new Blob([PDF], { type: 'application/pdf' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'GSTR3B.pdf'; document.body.appendChild(a); a.click(); }</script>`;
  // 0.4.13: the PDF opens in a window the portal opens, which builds it as a Blob and shows it
  // (the filed GSTR-3B, 18 Dec 2026): only the Helper's download hands it to the pull.
  let popupPdf = false;
  const efiledPopup = efiled.replace("onclick=\"event.preventDefault(); dl();\"", "onclick=\"event.preventDefault(); window.open('/returns/auth/pdfwin');\"");
  const pdfWin = `<script>const PDF = ${JSON.stringify(pdf3b).replace(/</g, '\\u003c')};
      location.href = URL.createObjectURL(new Blob([PDF], { type: 'application/pdf' }));</script>`;
  c.addRoute((_m, u) => {
    if (u.hostname === 'return.gst.gov.in' && u.pathname === '/returns/auth/efiledReturns') return html(popupPdf ? efiledPopup : efiled, 'e-Filed Returns');
    if (u.hostname === 'return.gst.gov.in' && u.pathname === '/returns/auth/pdfwin') return html(pdfWin, 'PDF');
    return null;
  });
  await check('pull: filed GSTR-3B + checked PDF (returnpdf) finds the ARN, captures the page-built PDF and records it', async () => {
    const s = c.dbCalls.length;
    await runMode('returnpdf', { __gstkPullReturns: { items: [{ clientId: c.client.id, return_type: 'GSTR-3B', period_month: '05/2025' }], requestId: 'r1' } },
      () => wrote(s, /rpc\/filing_record_pull/, /AA2705250000001/));
    const up = c.dbCalls.slice(s).find((d) => /storage\/v1\/object\/return-pdfs\//.test(d.url));
    const rec0 = wrote(s, /rpc\/filing_record_pull/, /AA2705250000001/)!;
    if (!up) throw new Error('checked PDF not uploaded; recorded ' + (rec0.body || '').slice(0, 700));
    const rec = wrote(s, /rpc\/filing_record_pull/, /AA2705250000001/)!;
    if (!/storage\/v1\/object\/public\/return-pdfs\//.test(rec.body || '')) throw new Error('record has no PDF address: ' + (rec.body || '').slice(0, 300));
    return 'filing_record_pull with ARN and the checked PDF';
  });
  await check('pull: filed GSTR-3B whose PDF opens in a portal window: the Helper downloads it and the pull keeps it', async () => {
    popupPdf = true;
    try {
      const s = c.dbCalls.length;
      await runMode('returnpdf', { __gstkPullReturns: { items: [{ clientId: c.client.id, return_type: 'GSTR-3B', period_month: '05/2025' }], requestId: 'r2' } },
        () => wrote(s, /rpc\/filing_record_pull/, /AA2705250000001/));
      const up = c.dbCalls.slice(s).find((d) => /storage\/v1\/object\/return-pdfs\//.test(d.url));
      const rec = wrote(s, /rpc\/filing_record_pull/, /AA2705250000001/)!;
      if (!up) throw new Error('PDF from the window not uploaded; recorded ' + (rec.body || '').slice(0, 700));
      return 'filing_record_pull with the PDF the portal window showed';
    } finally { popupPdf = false; }
  });

  // ── Vendor GSTIN lookups (the logged-in Search Taxpayer page) ───────────
  const VENDOR = '29BBBBB1111B1Z5';
  c.addRoute((method, u) => {
    if (u.hostname !== 'services.gst.gov.in') return null;
    if (u.pathname === '/services/auth/searchtp') {
      return html(`${header}<h2>Search Taxpayer</h2><input id="for_gstin" name="gstin" type="text"><button id="lotsearch" onclick="go()">SEARCH</button><div id="out"></div>
        <script>async function go() {
          const g = document.querySelector('#for_gstin').value;
          const r = await fetch('/services/auth/api/search/tp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gstin: g }) });
          const j = await r.json();
          document.querySelector('#out').innerHTML = '<table><tr><td>Legal Name of Business</td><td>' + j.lgnm + '</td></tr><tr><td>GSTIN/UIN Status</td><td>' + j.sts + '</td></tr><tr><td>Taxpayer Type</td><td>' + j.dty + '</td></tr><tr><td>Effective Date of registration</td><td>' + j.rgdt + '</td></tr></table>';
        }</script>`, 'Search Taxpayer');
    }
    if (u.pathname === '/services/auth/api/search/tp' && method === 'POST') return json({ gstin: VENDOR, lgnm: 'VENDOR TRADERS PRIVATE LIMITED', sts: 'Active', dty: 'Regular', rgdt: '01/07/2017' });
    return null;
  });
  await check('pull: vendor GSTIN lookup (gstin_search) types the GSTIN on the portal page and saves the answer', async () => {
    const s = c.dbCalls.length;
    await runMode('gstin_search', { __gstkPullSection: { clientId: c.client.id, mode: 'gstin_search', period_months: [''], gstins: [VENDOR] } },
      () => wrote(s, /vendor_gstin_lookups|save_vendor_gstin_lookup|vendor_gstin/, new RegExp(VENDOR)), 90000);
    const w = wrote(s, /vendor_gstin_lookups|save_vendor_gstin_lookup|vendor_gstin/, new RegExp(VENDOR))!;
    const found = /VENDOR TRADERS/.test(w.body || '');
    return `${w.method} ${w.url.split('?')[0]}${found ? ', with the legal name read from the page' : ' (no legal name in the row)'}`;
  });

  // ── GSTR-9 Table 8A document details (Annual Return page, a ZIP the
  //    browser downloads; the background fetches it again with the session) ──
  const zip8a = Buffer.concat([Buffer.from('PK\x03\x04', 'binary'), Buffer.alloc(600, 3)]);
  c.addRoute((_m, u) => {
    if (u.hostname !== 'return.gst.gov.in') return null;
    if (u.pathname === '/returns2/auth/annualreturn') {
      return html(`${header}<h3>Annual Return</h3><select id="fy"><option value="">Select</option><option>2024-25</option><option>2025-26</option></select>
        <button onclick="document.querySelector('#t').style.display=''">SEARCH</button>
        <div id="t" style="display:none"><div class="tile"><h4>GSTR-9</h4><button onclick="location.href='/returns2/auth/gstr9/dashboard'">VIEW</button><button onclick="location.href='/returns2/auth/gstr9/dashboard'">PREPARE ONLINE</button></div></div>`, 'Annual Return');
    }
    if (u.pathname === '/returns2/auth/gstr9/dashboard') {
      return html(`${header}<h3>GSTR-9 dashboard</h3><button onclick="location.href='https://return.gst.gov.in/returns2/auth/api/gstr9/8a/download/GSTR9_8A_032025.zip'">DOWNLOAD TABLE 8A DOCUMENT DETAILS</button>`, 'GSTR-9');
    }
    if (u.pathname.endsWith('GSTR9_8A_032025.zip')) return { type: 'application/zip', headers: { 'content-disposition': 'attachment; filename="GSTR9_8A_032025.zip"' }, body: zip8a };
    return null;
  });
  await check('pull: GSTR-9 Table 8A (gstr9_8a_pull) opens the GSTR-9, downloads the ZIP and saves it as GSTR9_8A', async () => {
    const s = c.dbCalls.length;
    await runMode('gstr9_8a_pull', { __gstkPullSection: { clientId: c.client.id, mode: 'gstr9_8a_pull', period_months: ['03/2025'] } },
      () => wrote(s, /gst_filed_returns/, /gstk-8a-pull-v1/), 120000);
    const w = wrote(s, /gst_filed_returns/, /gstk-8a-pull-v1/)!;
    const body = JSON.parse(w.body || '{}');
    const row = Array.isArray(body) ? body[0] : body;
    const files = (row.summary && row.summary.files) || [];
    if (!files.length || !/UEsDB/.test(String(files[0].dataUrl || ''))) throw new Error('saved without the ZIP: ' + JSON.stringify(row.summary || row).slice(0, 400));
    return `${files.length} file(s), via ${files.map((f: any) => f.via).join(', ')}`;
  });

  // ── Two portal windows at once: each content script is told its own tab ──
  await check('two portal windows at once: messages and tab ids stay apart', async () => {
    const a = c.ext.openTab('https://services.gst.gov.in/services/auth/fowelcome', { show: true });
    const b = c.ext.openTab('https://return.gst.gov.in/returns/auth/dashboard', { show: true });
    await c.until(() => !a.webContents.isLoading() && !b.webContents.isLoading(), 15000);
    await c.sleep(800);
    const ask = (w: BrowserWindow) => w.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: "new Promise((res) => chrome.runtime.sendMessage({ gstk: true, fn: 'whoami', args: [] }, res))" }], true);
    const [ra, rb] = await Promise.all([ask(a), ask(b)]);
    if (!ra?.ok || !rb?.ok) throw new Error(JSON.stringify([ra, rb]));
    if (ra.data.tabId !== a.webContents.id || rb.data.tabId !== b.webContents.id) throw new Error(`tab ids ${ra.data.tabId}/${rb.data.tabId} for ${a.webContents.id}/${b.webContents.id}`);
    const tabs = await c.inBg("chrome.tabs.query({}).then((t) => t.map((x) => x.id + ' ' + (x.url || '').slice(0, 60)))");
    if (!tabs.some((t: string) => t.startsWith(a.webContents.id + ' ')) || !tabs.some((t: string) => t.startsWith(b.webContents.id + ' '))) throw new Error('tabs.query: ' + tabs.join(' | '));
    a.close(); b.close();
    return `tab ${ra.data.tabId} and tab ${rb.data.tabId}; tabs.query lists ${tabs.length}`;
  });

  // ── Closing the portal window mid-job: the background hears tabs.onRemoved
  //    with the job's tab id, as Chrome reports a closed tab ──
  await check('closing the portal window mid-job is reported like a closed Chrome tab', async () => {
    await c.inBg("window.__removed = []; chrome.tabs.onRemoved.addListener((id, info) => window.__removed.push([id, !!info.isWindowClosing])); true");
    const before = new Set(tabsOnLogin().map((w) => w.id));
    await c.appExec(`postMessage(${JSON.stringify({ __gstkPullSection: { clientId: c.client.id, mode: 'gstr3b_pull', period_months: ['06/2025'] } })}, location.origin)`);
    const wc = await c.until<WebContents>(() => tabsOnLogin().find((w) => !before.has(w.id)) || null, 20000);
    const job = await c.until<any>(async () => { const j = await activeJob(); return j && j.tabId === wc.id ? j : null; }, 15000);
    BrowserWindow.fromWebContents(wc)!.close();
    const removed: [number, boolean][] = await c.until(async () => { const r = await c.inBg('window.__removed'); return r.some((x: any) => x[0] === job.tabId) ? r : null; }, 10000);
    await c.sleep(1500);
    const after = await activeJob();
    // As the popup's Stop does, so the next check starts clean.
    await c.inBg("chrome.storage.local.remove('gstk_active_job')");
    return `onRemoved(${job.tabId}, isWindowClosing ${removed.find((x) => x[0] === job.tabId)![1]}); job afterwards: ${after ? after.mode + ' (kept, as Chrome keeps it until its watchdog)' : 'ended'}`;
  });

  // ── The scheduled-sync runner claims a queued job (portal_jobs) ──────────
  const JOB_ID = '99999999-8888-7777-6666-555555555555';
  let claimedOnce = false;
  c.addRoute((method, u) => {
    if (!/supabase\.co$/.test(u.hostname) || method !== 'POST') return null;
    const cors = { 'access-control-allow-origin': '*' };
    if (u.pathname === '/rest/v1/rpc/autopilot_heartbeat') return { ...json({ enabled: true, runner: 'chrome', serves: true, captcha_wait_secs: 120, max_attempts: 3, server_time: new Date().toISOString() }), headers: cors };
    if (u.pathname === '/rest/v1/rpc/portal_job_claim') {
      if (claimedOnce) return { ...json(null), headers: cors };
      claimedOnce = true;
      return { ...json({ id: JOB_ID, client_id: c.client.id, client_name: c.client.name, gstin: G, job_type: 'PULL_GSTR3B', attempts: 0, payload: { mode: 'gstr3b_pull', periods: ['07/2025'] } }), headers: cors };
    }
    if (u.pathname === '/rest/v1/rpc/portal_job_start') return { ...json(true), headers: cors };
    return null;
  });
  await check('scheduled sync: runner.js claims a queued job, opens its own window, runs it and reports it finished', async () => {
    // As in Chrome, the runner waits while someone has a portal tab open: close them first.
    for (const w of BrowserWindow.getAllWindows()) if (/gst\.gov\.in/.test(w.webContents.getURL())) w.close();
    await c.sleep(800);
    const s = c.dbCalls.length;
    const before = new Set(tabsOnLogin().map((w) => w.id));
    await c.inBg("chrome.storage.local.set({ gstk_runner: { enabled: true, id: 'helper-test', label: 'Helper test' } }).then(() => GSTK_RUNNER.tick('test'))");
    const claimed = await c.until(() => c.dbCalls.slice(s).some((d) => /portal_job_claim/.test(d.url)) || null, 20000).catch(async () => {
      throw new Error('no claim; runner state ' + JSON.stringify(await c.inBg("chrome.storage.local.get('gstk_runner_state').then((o) => o.gstk_runner_state)")).slice(0, 400));
    });
    void claimed;
    const wc = await personLogsIn(before);
    await c.until(() => wrote(s, /gst_filed_returns/, /07\/2025/) || null, 45000).catch(async () => {
      throw new Error(`no save; page "${await pageText(wc)}"; runner ${JSON.stringify(await c.inBg("chrome.storage.local.get('gstk_runner_state').then((o) => o.gstk_runner_state)")).slice(0, 300)}`);
    });
    await c.inBg("GSTK_RUNNER.tick('test')");
    const fin: any = await c.until(() => wrote(s, /rpc\/portal_job_finish/) || null, 60000, 500).catch(async () => {
      await c.inBg("GSTK_RUNNER.tick('test')");
      return c.until(() => wrote(s, /rpc\/portal_job_finish/) || null, 30000, 500);
    }).catch(async () => { throw new Error('no portal_job_finish; runner ' + JSON.stringify(await c.inBg("chrome.storage.local.get('gstk_runner_state').then((o) => o.gstk_runner_state)")).slice(0, 400)); });
    await c.inBg("chrome.storage.local.set({ gstk_runner: { enabled: false } }).then(() => GSTK_RUNNER.tick('test'))");
    return 'claimed, ran gstr3b_pull 07/2025, finished: ' + (fin.body || '').slice(0, 160);
  });
  // ── GSTR-9 / 9C is not filed before the lock (extension annualguard.js, 0.21.16) ──
  let lock: any = { state: 'not_locked', mode: 'strict', client: c.client.name, stage: 'prepared', waiting_on: 'Gita' };
  c.addRoute((_m, u) => {
    if (u.pathname === '/rest/v1/rpc/annual_filing_lock_state') return { ...json(lock), headers: { 'access-control-allow-origin': '*' } };
    if (u.hostname !== 'return.gst.gov.in') return null;
    if (u.pathname === '/returns/auth/api/formdetails' && u.searchParams.get('rtn_typ') === 'GSTR9') return json({ status: 1, data: { gstin: G, status: 'NF' } });
    if (u.pathname === '/returns2/auth/gstr9/dashboard') return html(header + '<p>Financial Year - 2025-26</p><button id="f" onclick="window.__filed = (window.__filed || 0) + 1">FILE GSTR-9</button>');
    return null;
  });
  for (const [name, state, filed] of [['not locked: held', lock, 0], ['locked: goes on', { state: 'ok', mode: 'strict' }, 1]] as [string, any, number][]) {
    await check('annual guard: the portal\'s FILE GSTR-9, ' + name, async () => {
      lock = state;
      const s = c.dbCalls.length;
      const win = c.ext.openTab('https://return.gst.gov.in/returns2/auth/gstr9/dashboard', { show: 'inactive' });
      const page = (code: string) => win.webContents.executeJavaScript(code);
      try {
        await c.until(() => page("!!document.getElementById('f')"), 15000);
        await c.sleep(1500);
        await page("document.getElementById('f').click()");
        const asked = await c.until(() => wrote(s, /rpc\/annual_filing_lock_state/) || null, 10000);
        await c.sleep(1000);
        const said = await page("(document.getElementById('gstk-annual-guard') || { shadowRoot: null }).shadowRoot?.textContent || ''");
        const n = await page('window.__filed || 0');
        if (n !== filed) throw new Error('pressed through ' + n + ' times; said ' + said);
        if (!filed && !/Not locked in GST Keeper/.test(said)) throw new Error('nothing said: ' + said);
        if (!(asked as any).device || !/2025-26/.test((asked as any).body || '')) throw new Error('asked wrongly: ' + JSON.stringify(asked));
        return filed ? 'reached the portal once' : 'did not reach the portal';
      } finally { win.destroy(); }
    });
  }
  return { runMode, wrote };
}

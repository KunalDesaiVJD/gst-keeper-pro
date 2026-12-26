#!/usr/bin/env node
// Checks the Reports Hub reports that add up a portal return: nothing counted
// twice, nothing left out in silence.
//  - GSTR-3B against GSTR-1: a quarterly filer by the quarter, amendments at
//    their net change, a GSTR-1A added, Table 8 apart, a month not pulled said;
//  - GSTR-2A reports, 3B against 2A and the PAN 2A / 2B: notes and amendments
//    net, an amendment whose first report is not held listed and not totalled,
//    a section not read named, 2B credit not available apart;
//  - GSTR-1 Rate Wise and Customer Wise: amendments net, advances, Tables 14/15;
//  - an older file kept while the latest pull waits or failed says so;
//  - RCM with import of services; refunds; additional notices; the ledgers with
//    and without the later columns; challans; the client profile.
//
//   node scripts/verify-portal-reports.mjs
//
// Fictional figures; Supabase is an in-memory table store, so nothing is read
// from or written to the live project. Exits 1 on any failure.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = process.env.GSTK_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { build } = createRequire(path.join(root, 'package.json'))('esbuild');

// Pages of 1,000 like PostgREST; a column named in globalThis.__absent answers 42703.
const STUB = `
class Q {
  constructor(t) { this.t = t; this.f = []; this.one = false; this.cols = null; this.r = null; }
  select(c) { this.cols = c && c.trim() !== '*' ? c.split(',').map((x) => x.trim()).filter(Boolean) : null; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  neq(c, v) { this.f.push((r) => r[c] !== v); return this; }
  in(c, a) { this.f.push((r) => a.includes(r[c])); return this; }
  is(c, v) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  not(c, op, v) { this.f.push((r) => (r[c] ?? null) !== v); return this; }
  order() { return this; }
  limit() { return this; }
  range(a, b) { this.r = [a, b]; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  exec() {
    const gone = (this.cols || []).find((c) => ((globalThis.__absent || {})[this.t] || []).includes(c));
    if (gone) return { data: null, error: { code: '42703', message: 'column ' + this.t + '.' + gone + ' does not exist' } };
    let rows = ((globalThis.__db || {})[this.t] || []).filter((r) => this.f.every((fn) => fn(r)))
      .map((r) => (this.cols ? Object.fromEntries(this.cols.map((k) => [k, r[k] ?? null])) : { ...r }));
    rows = this.r ? rows.slice(this.r[0], this.r[1] + 1) : rows.slice(0, 1000);
    return { data: this.one ? rows[0] ?? null : rows, error: null };
  }
  then(ok, ko) { return Promise.resolve().then(() => this.exec()).then(ok, ko); }
}
export const supabase = { from: (t) => new Q(t), rpc: async () => ({ data: null, error: null }) };
`;
const load = async (contents) => {
  const out = await build({
    stdin: { contents, resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
    plugins: [{
      name: 'stub',
      setup(b) {
        b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
        b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: STUB, loader: 'js' }));
      },
    }],
    define: { 'import.meta.env': '{}' },
    banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(path.join(root, 'package.json'))});` },
  });
  return import(`data:text/javascript;base64,${Buffer.from(`${out.outputFiles[0].text}\n//${Math.random()}`).toString('base64')}`);
};
const ALL = `
export * as G3 from './src/utils/gstr3bReports';
export * as F from './src/utils/filedReturnReports';
export * as A from './src/utils/gstr2aReports';
export * as B from './src/utils/gstr2bReports';
export * as G1 from './src/utils/gstr1Reports';
export * as TL from './src/utils/taxLiabilityReports';
export * as PAN from './src/utils/panReports';
export * as X from './src/utils/extraPortalReports';
export * as N from './src/utils/noticeRefundDrc03Reports';
export * as L from './src/utils/portalLedgerReports';
`;
const { G3, F, A, B, G1, TL, PAN, X, N, L } = await load(ALL);

const results = [];
const check = (group, name, cond, info = '') => results.push({ group, name, ok: !!cond, info: cond ? '' : typeof info === 'string' ? info : JSON.stringify(info) });
const run = async (group, fn) => { try { await fn((n, c, i) => check(group, n, c, i)); } catch (e) { check(group, 'runs', false, e?.stack ?? String(e)); } };
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.005;
const fails = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
const rowOf = (t, label, at = 0) => t.rows.find((r) => String(r[at]).trim().startsWith(label));
const cell = (t, r, head) => r?.[t.headers.findIndex((h) => (head instanceof RegExp ? head.test(h) : h === head))];

const CLIENT = { id: 'c1', name: 'FICTIONAL TRADERS', gstin: '24AAAAA0000A1Z5', registration_date: null };
const SUP = '27BBBBB0000B1Z5';
const filed = (return_type, period_month, o = {}) => ({ client_id: 'c1', return_type, period_month, arn: `A${return_type}${period_month}`, status: 'Filed', filed_date: null, summary: null, full_json: null, ...o });
const db = (o) => { globalThis.__db = { clients: [CLIENT], ...o }; };

const sec = (sec_nm, value, igst = 0, cgst = 0, sgst = 0, extra = {}) => ({ sec_nm, ttl_rec: 1, ttl_val: value, ttl_tax: value, ttl_igst: igst, ttl_cgst: cgst, ttl_sgst: sgst, ttl_cess: 0, ...extra });
const g1sum = (...secs) => ({ sec_sum: secs });
const g3sum = (o = {}) => ({
  sup_details: { osup_det: { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 }, osup_zero: {}, osup_nil_exmp: {}, osup_nongst: {}, isup_rev: {}, ...o.sup },
  itc_elg: { itc_avl: [], itc_rev: [], itc_inelg: [], itc_net: {}, ...o.itc }, tt_val: {}, ...o.top,
});
const b2bJson = (inum, idt, txval, camt, o = {}) => ({ ctin: SUP, inv: [{ inum, idt, val: txval + 2 * camt, pos: '24', rchrg: 'N', inv_typ: 'R', ...o, itms: [{ num: 1, itm_det: { rt: 18, txval, iamt: 0, camt, samt: camt, csamt: 0 } }] }] });

await run('GSTR-3B against GSTR-1: a quarterly filer', async (ok) => {
  const g3 = filed('GSTR3B', '09/2025', { summary: g3sum({ sup: { osup_det: { txval: 600, iamt: 0, camt: 54, samt: 54, csamt: 0 } } }) });
  const nf = (p) => filed('GSTR3B', p, { status: 'NF', arn: null });
  const iff = (p, v) => filed('GSTR1', p, { summary: g1sum(sec('B2B', v, 0, v * 0.09, v * 0.09), sec('TTL_LIAB', v, 0, v * 0.09, v * 0.09)) });
  db({ gst_filed_returns: [nf('07/2025'), nf('08/2025'), g3, iff('07/2025', 100), iff('08/2025', 200), iff('09/2025', 300)] });
  const t = await G3.buildGstr3bVsGstr1TaxReport('c1', '08/2025');
  ok('the quarter\'s IFFs and GSTR-1 together equal the quarter\'s GSTR-3B', near(rowOf(t, 'Taxable Value')[1], 600) && near(rowOf(t, 'Taxable Value')[3], 0) && near(rowOf(t, 'Total Tax')[3], 0), t.rows);
  ok('the subtitle names the quarter', /Quarter Jul 2025 to Sep 2025/.test(t.subtitle), t.subtitle);
  ok('each month\'s part is listed', rowOf(t, 'Jul 2025: taxable value in IFF')?.[1] === 100 && rowOf(t, 'Sep 2025: taxable value in GSTR-1')?.[1] === 300, t.rows);
  const three = await Promise.all(['07/2025', '08/2025', '09/2025'].map((m) => G3.buildGstr3bVsGstr1TaxReport('c1', m)));
  ok('the quarter picked as three months is printed once', t.merge(three, ['07/2025', '08/2025', '09/2025']).rows.filter((r) => r[0] === 'Total Tax').length === 1);
  globalThis.__db.gst_filed_returns.splice(3, 1);
  const short = await G3.buildGstr3bVsGstr1TaxReport('c1', '09/2025');
  ok('an IFF not pulled: said, and no variance shown', rowOf(short, 'Total Tax')[3] === '' && /IFF of Jul 2025 is not pulled/.test(short.subtitle), short.subtitle);
  const pan = await PAN.buildPanOutputLiabilityReport('c1', '09/2025');
  ok('PAN report: the GSTIN reads NOT PULLED, never a false variance', pan.rows[0].includes('NOT PULLED') && /not pulled: .*Jul 2025/.test(pan.subtitle), pan);
});

await run('GSTR-3B against GSTR-1: amendments, Table 8, GSTR-1A, older file', async (ok) => {
  const g3 = filed('GSTR3B', '05/2025', { summary: g3sum({ sup: { osup_det: { txval: 1100, iamt: 0, camt: 99, samt: 99, csamt: 0 }, osup_nil_exmp: { txval: 40 } } }) });
  // Net change of the amendment 100; its revised value is in act_*.
  const s = g1sum(sec('B2B', 1000, 0, 90, 90), sec('B2BA', 100, 0, 9, 9, { act_val: 700, act_tax: 700 }), { sec_nm: 'NIL', ttl_rec: 1, ttl_nilsup_amt: 40, ttl_expt_amt: 0, ttl_ngsup_amt: 0 }, sec('TTL_LIAB', 1140, 0, 99, 99));
  db({ gst_filed_returns: [g3, filed('GSTR1', '05/2025', { summary: s })] });
  const t = await G3.buildGstr3bVsGstr1TaxReport('c1', '05/2025');
  ok('an amendment counts by its net change; the nil rated value stands apart', near(rowOf(t, 'Taxable Value')[1], 1100) && near(rowOf(t, 'Taxable Value')[3], 0) && near(rowOf(t, 'Nil rated')[3], 0), t.rows);
  const cmp = await G3.buildGstr3bVsGstr1ComparisonReport('c1', '05/2025');
  ok('the comparison lists the amendment as a net change', cmp.rows.some((r) => String(r[1]).includes('net change') && r[3] === 100), cmp.rows);
  // The same month from the JSON alone: the earlier invoice is in 04/2025.
  const json = (fp, o) => ({ gstin: CLIENT.gstin, fp, ...o });
  const amended = json('052025', { b2b: [b2bJson('N1', '05-05-2025', 1000, 90)], b2ba: [{ ctin: SUP, inv: [{ ...b2bJson('O1', '05-04-2025', 700, 63).inv[0], oinum: 'O1', oidt: '05-04-2025' }] }] });
  const april = json('042025', { b2b: [b2bJson('O1', '05-04-2025', 600, 54)] });
  db({ gst_filed_returns: [g3, filed('GSTR1', '05/2025', { full_json: amended }), filed('GSTR1', '04/2025', { full_json: april })] });
  const j = await G3.buildGstr3bVsGstr1TaxReport('c1', '05/2025');
  ok('read from the filed JSON: the same figure', near(rowOf(j, 'Taxable Value')[1], 1100) && near(rowOf(j, 'Total Tax')[3], 0), j.rows);
  db({ gst_filed_returns: [g3, filed('GSTR1', '05/2025', { full_json: amended })] });
  const u = await G3.buildGstr3bVsGstr1TaxReport('c1', '05/2025');
  ok('the first report not held: counted in full and named', near(rowOf(u, 'Taxable Value')[1], 1700) && /amended, but the month first reported in is not held/.test(u.subtitle), u.subtitle);
  // GSTR-1A, and a held file whose latest pull failed.
  const stale = { last_error: 'PULL FAILED: portal timed out', last_error_at: '2026-12-20T05:00:00Z', pulled_at: '2026-11-05T05:00:00Z' };
  db({ gst_filed_returns: [g3, filed('GSTR1', '05/2025', { summary: g1sum(sec('B2B', 1000, 0, 90, 90), sec('TTL_LIAB', 1000, 0, 90, 90)), ...stale }), filed('GSTR1A', '05/2025', { full_json: json('052025', { b2b: [b2bJson('N2', '09-05-2025', 100, 9)] }) })] });
  const a = await G3.buildGstr3bVsGstr1TaxReport('c1', '05/2025');
  ok('a GSTR-1A held is added and said', near(rowOf(a, 'Taxable Value')[1], 1100) && /GSTR-1A of May 2025 is included/.test(a.subtitle), a.subtitle);
  ok('older figures kept after a failed pull say so, with their date', /the latest pull did not complete \(portal timed out\), so these figures are from an earlier pull of 05 Nov 2026/.test(a.subtitle), a.subtitle);
});

// ── GSTR-2A ─────────────────────────────────────────────────────────────────
const a2inv = (inum, idt, txval, iamt, o = {}) => ({ inum, idt, val: txval + iamt, pos: '24', rchrg: 'N', txval, iamt, camt: 0, samt: 0, csamt: 0, ...o });
const a2nt = (nt_num, ntty, nt_dt, txval, iamt, o = {}) => ({ nt_num, ntty, nt_dt, val: txval + iamt, pos: '24', rchrg: 'N', txval, iamt, camt: 0, samt: 0, csamt: 0, ...o });
const wrap = (o) => [{ ctin: SUP, trdnm: 'FICTIONAL SUPPLIER', ...o }];
const twoA = (o, sections) => ({ ...o, _meta: { sections, counterparties: 1, failed: 0, failedCtins: [] } });
await run('GSTR-2A reports', async (ok) => {
  const april = filed('GSTR2A', '04/2025', { summary: twoA({ b2b: wrap({ inv: [a2inv('P1', '05-04-2025', 500, 90)] }), cdn: [] }, ['b2b', 'cdn']) });
  const may = filed('GSTR2A', '05/2025', { summary: twoA({
    b2b: wrap({ inv: [a2inv('P2', '05-05-2025', 1000, 180)] }), cdn: wrap({ nt: [a2nt('C1', 'C', '09-05-2025', 200, 36)] }),
    b2ba: wrap({ inv: [a2inv('P1', '05-04-2025', 600, 108, { oinum: 'P1', oidt: '05-04-2025' }), a2inv('Z9', '05-02-2025', 900, 162, { oinum: 'Z9', oidt: '05-02-2025' })] }), cdna: [],
  }, ['b2b', 'cdn', 'b2ba', 'cdna']) });
  db({ gst_filed_returns: [april, may] });
  // 1,000 − 200 + (600 − 500); Z9's first report is not held.
  const doc = await A.buildFiledGstr2aReport('c1', '05/2025');
  const total = doc.rows.at(-1);
  ok('documents: the credit note minus, the amendment by its change', near(cell(doc, total, 'Taxable Value'), 900) && near(cell(doc, total, 'IGST'), 162), doc.rows);
  ok('an amendment of a document not held is on its own sheet and said, not totalled', doc.extraSheets?.[0].rows.length === 1 && doc.extraSheets[0].rows[0][3] === 'Z9' && /1 amended document is left out/.test(doc.subtitle), doc.subtitle);
  const rate = await A.buildGstr2aRateWiseReport('c1', '05/2025');
  const sup = await A.buildGstr2aSupplierWiseReport('c1', '05/2025');
  ok('Rate Wise and Supplier Wise give the same total', near(rate.rows.at(-1)[1], 900) && near(cell(sup, sup.rows.at(-1), 'Taxable Value'), 900), [rate.rows, sup.rows]);
  db({ gst_filed_returns: [filed('GSTR2A', '05/2025', { summary: { b2b: wrap({ inv: [a2inv('P2', '05-05-2025', 1000, 180)] }), _meta: { sections: ['b2b'], cdnProblem: 'the portal refused the notes', counterparties: 1, failed: 0 } } })] });
  const unread = await A.buildGstr2aRateWiseReport('c1', '05/2025');
  ok('notes not read are said, with the reason, never taken as nil', /credit and debit notes are not read \(the portal refused the notes\)/.test(unread.subtitle), unread.subtitle);
  // 3B against 2A, and the PAN roll-up with a 2B holding credit not available.
  const b2 = { docdata: {
    b2b: [{ ctin: SUP, trdnm: 'S', inv: [{ inum: 'P2', dt: '05-05-2025', val: 1180, pos: '24', rev: 'N', txval: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, itcavl: 'Y' }, { inum: 'P3', dt: '06-05-2025', val: 118, pos: '24', rev: 'N', txval: 100, igst: 18, cgst: 0, sgst: 0, cess: 0, itcavl: 'N', rsn: 'P' }] }],
    cdnr: [{ ctin: SUP, trdnm: 'S', nt: [{ ntnum: 'C1', typ: 'C', dt: '09-05-2025', val: 236, pos: '24', rev: 'N', txval: 200, igst: 36, cgst: 0, sgst: 0, cess: 0, itcavl: 'Y' }] }],
  } };
  db({ gst_filed_returns: [april, may, filed('GSTR2B', '05/2025', { summary: b2 }), filed('GSTR3B', '05/2025', { summary: g3sum({ itc: { itc_avl: [{ ty: 'OTH', iamt: 162, camt: 0, samt: 0, csamt: 0 }] } }) })] });
  const v = await G3.buildGstr3bVsGstr2aItcReport('c1', '05/2025');
  ok('3B against 2A: notes and amendments net', near(rowOf(v, 'IGST')?.[1], 162) && near(rowOf(v, 'IGST')?.[2], 162) && near(rowOf(v, 'IGST')?.[3], 0), v.rows);
  const pan = await PAN.buildPanMultipleCompany2A2BReport('c1', '05/2025');
  const p = pan.rows[0];
  ok('PAN 2A / 2B: credit not available apart from the available total', near(cell(pan, p, /not available/i), 18) && near(cell(pan, p, /2B.*(ITC|Tax).*available$/i) ?? cell(pan, p, /Available/), 144), [pan.headers, p]);
  const f2b = await F.buildFiledGstr2bReport('c1', '05/2025');
  ok('filed GSTR-2B: the two in columns of their own', near(cell(f2b, f2b.rows.at(-1), 'Tax: ITC Available'), 144) && near(cell(f2b, f2b.rows.at(-1), 'Tax: ITC Not Available'), 18), [f2b.headers, f2b.rows.at(-1)]);
  const s2b = await B.buildGstr2bSupplierWiseReport('c1', '05/2025');
  ok('GSTR-2B Supplier Wise: not available apart', near(cell(s2b, s2b.rows.at(-1), /not available/i), 18), [s2b.headers, s2b.rows.at(-1)]);
});

await run('A file of another GSTIN saved under this client', async (ok) => {
  const other = '24ZZZZZ0000Z1Z5';
  db({ gst_filed_returns: [filed('GSTR2B', '05/2025', { summary: { gstin: other, docdata: {} } }), filed('GSTR1', '05/2025', { full_json: { gstin: other, fp: '052025', b2b: [b2bJson('N1', '05-05-2025', 1000, 90)] } }), filed('GSTR3B', '05/2025', { summary: g3sum() })] });
  const said = /is of another GSTIN \(24ZZZZZ0000Z1Z5\), not this client's/;
  ok('is refused, naming both', said.test(await fails(B.buildGstr2bRateWiseReport('c1', '05/2025'))) && said.test(await fails(G3.buildGstr3bVsGstr1TaxReport('c1', '05/2025'))) && said.test(await fails(G1.buildGstr1RateWiseReport('c1', '05/2025'))));
  const pan = await PAN.buildPanMultipleCompany2A2BReport('c1', '05/2025');
  ok('PAN report: left out and noted, the others still shown', pan.rows[0].includes('NOT PULLED') && said.test(pan.subtitle), pan.subtitle);
});

await run('GSTR-1 Rate Wise and Customer Wise', async (ok) => {
  const json = {
    gstin: CLIENT.gstin, fp: '052025', b2b: [b2bJson('N1', '05-05-2025', 1000, 90)],
    b2ba: [{ ctin: SUP, inv: [{ ...b2bJson('O1', '05-04-2025', 700, 63).inv[0], oinum: 'O1', oidt: '05-04-2025' }] }],
    at: [{ pos: '24', sply_ty: 'INTRA', itms: [{ rt: 18, ad_amt: 50, camt: 4.5, samt: 4.5, csamt: 0 }] }],
    supeco: { clttx: [{ etin: '27EEEEE0000E1Z5', suppval: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0 }], paytx: [] },
  };
  db({ gst_filed_returns: [filed('GSTR1', '05/2025', { full_json: json }), filed('GSTR1', '04/2025', { full_json: { gstin: CLIENT.gstin, fp: '042025', b2b: [b2bJson('O1', '05-04-2025', 600, 54)] } })] });
  const r = await G1.buildGstr1RateWiseReport('c1', '05/2025');
  const tot = rowOf(r, 'TOTAL') ?? r.rows.at(-1);
  ok('rate wise: invoices, the amendment\'s change and the advance', near(tot[1], 1150) && near(tot[3], 103.5), r.rows);
  ok('Table 14 on its own sheet, not in the total', r.extraSheets?.some((x) => x.name === 'Tables 14 and 15' && x.rows.length === 1), r.extraSheets);
  const c = await G1.buildGstr1CustomerWiseReport('c1', '05/2025');
  ok('customer wise: the amendment\'s change goes to its customer', near(cell(c, c.rows[0], 'Taxable Value'), 1100), c.rows);
});

await run('GSTR-3B as filed', async (ok) => {
  const s = g3sum({
    sup: { isup_rev: { txval: 300, iamt: 54, camt: 0, samt: 0, csamt: 0 } },
    itc: { itc_avl: [{ ty: 'ISRC', iamt: 18, camt: 0, samt: 0, csamt: 0 }, { ty: 'IMPS', iamt: 36, camt: 0, samt: 0, csamt: 0 }] },
    top: { inter_sup: { unreg_details: [{ pos: '27', txval: 70, iamt: 12.6 }], comp_details: [], uin_details: [] }, inward_sup: { isup_details: [{ ty: 'GST', inter: 5, intra: 6 }] } },
  });
  db({ gst_filed_returns: [filed('GSTR3B', '05/2025', { summary: s, status: 'NF', arn: null })] });
  const r = await TL.buildRcmLiabilityVsItcReport('c1', '05/2025');
  ok('RCM: import of services credit counted, no false variance', near(cell(r, rowOf(r, 'Total'), /Import of Services/), 36) && near(cell(r, rowOf(r, 'Total'), 'Variance'), 0), r.rows);
  ok('a return the portal shows as not filed is called its draft', /not filed on the portal: the figures are its saved draft/.test(r.subtitle), r.subtitle);
  const f = await F.buildFiledGstr3bReport('c1', '05/2025');
  const has = (...v) => f.rows.some((x) => v.every((y) => x.some((z) => (typeof y === 'number' ? z === y : String(z).includes(y)))));
  ok('filed GSTR-3B lists Table 3.2 by place of supply and Table 5', has(70, 12.6) && f.rows.some((x) => String(x[0]).startsWith('3.2')) && f.rows.some((x) => String(x[0]).startsWith('5')), f.rows);
});

await run('Refunds', async (ok) => {
  const refund = (arn, refund_type, claimed_amount, status, o = {}) => ({ client_id: 'c1', arn, refund_type, source_ledger: null, filed_date: '2026-01-10', claimed_amount, sanctioned_amount: null, status, documents: [], ...o });
  const rfd06 = { client_id: 'c1', case_id: 'R2', folder_section: 'ORDRS', reference_number: 'ZO1', raw_json: { refdt: '10/03/2026', sdtls: { sancordervo: { sancamtdtl: { igst: { clmamt: { tx: 500 }, grsamt: { tx: 450 }, inadmamt: { tx: 50 } } } } } } };
  db({ gst_refund_applications: [refund('R1', 'EXBCL', 100, 'Refund Sanctioned'), refund('R2', 'EXPWOP', 500, 'Refund Sanctioned'), refund('R3', 'ANYOTH', null, 'Submitted')], gst_case_folder_items: [rfd06] });
  const t = await N.buildRefundFiledOnPortalReport('c1');
  const s = (arn) => cell(t, rowOf(t, arn), 'Sanctioned Amount');
  ok('the sanctioned amount: the RFD-06\'s when the list gives none, else "Not read", never 0', s('R1') === 'Not read' && s('R2') === 450 && cell(t, rowOf(t, 'R3'), 'Claimed Amount') === 'Not read', t.rows);
  ok('the source ledger by the refund type, and said so; another type is not guessed', /^Cash/.test(cell(t, rowOf(t, 'R1'), 'Source Ledger')) && /^ITC/.test(cell(t, rowOf(t, 'R2'), 'Source Ledger')) && cell(t, rowOf(t, 'R3'), 'Source Ledger') === 'Not read', t.rows);
  ok('the refund shown as sanctioned without its amount is named', /sanctioned amount of 1 refund/.test(t.subtitle), t.subtitle);
  const itc = await N.buildRefundClaimedFromItcLedgerReport('c1');
  ok('the ITC ledger report holds only its own', itc.rows.length === 2 && itc.rows[0][0] === 'R2' && /1 other refund/.test(itc.subtitle), itc);
});

await run('Additional notices and orders', async (ok) => {
  const paper = (ref, sec2, o = {}) => ({ id: ref, client_id: 'c1', case_id: 'K1', folder_section: sec2, reference_number: ref, raw_json: { refdt: '10/03/2026', type: 'GST DRC-01' }, attachments: [{ url: 'https://x/y.pdf' }], ...o });
  db({ gst_case_folder_items: [paper('N1', 'NOTCE'), paper('N2', 'ORDRS'), paper('N3', 'RPLY')], gst_notices: [{ id: 'n', client_id: 'c1', reference_number: 'n1' }] });
  const t = await N.buildAdditionalNoticesAndOrdersReport('c1');
  ok('a department paper not in the notices list, and only that', t.rows.length === 1 && t.rows[0][0] === 'N2' && t.rows[0][2] === 'Order', t.rows);
  globalThis.__db.gst_case_folder_items = [paper('N1', 'NOTCE')];
  ok('nothing additional is said as such', /every department paper in its case folders \(1\) is already in View Notice and Orders/.test(await fails(N.buildAdditionalNoticesAndOrdersReport('c1'))));
});

await run('Ledgers', async (ok) => {
  const row = (d, desc, deb, igst, balance, o = {}) => ({ id: d + desc, client_id: 'c1', period_month: '04/2025', entry_date: d, description: desc, is_debit: deb, igst, cgst: 0, sgst: 0, cess: 0, balance, ...o });
  const rows = [row('2025-04-05', 'Amount deposited', false, 100, 118, { reference_no: 'CP1', return_period: 'Mar-25', interest: 10, late_fee: 5, penalty: 2, other_amount: 1 }), row(null, 'PULL FAILED: session dropped', null, 0, 0)];
  db({ gst_cash_ledger_entries: rows });
  const t = await L.buildCashLedgerReport('c1', '04/2025');
  ok('reference, return period, interest, late fee, penalty and other shown', ['Reference No.', 'Return Period', 'Interest', 'Late Fee', 'Penalty', 'Other'].map((h) => cell(t, t.rows[0], h)).join() === 'CP1,Mar-25,10,5,2,1', [t.headers, t.rows]);
  ok('a failed pull\'s row is a problem line, not an entry', t.rows.length === 1 && /Apr 2025 \(session dropped\) did not complete/.test(t.subtitle), t.subtitle);
  globalThis.__db.gst_cash_ledger_entries = [rows[1]];
  ok('nothing but a failed pull: the error says so', /session dropped/.test(await fails(L.buildCashLedgerReport('c1', '04/2025'))));
  // A database without the new columns (a fresh bundle: which are missing is remembered).
  const old = await load(ALL);
  globalThis.__absent = { gst_cash_ledger_entries: ['reference_no'], gst_filed_returns: ['last_error'], gst_credit_ledger_transactions: ['cess'] };
  db({
    gst_cash_ledger_entries: [row('2025-04-05', 'Amount deposited', false, 100, 118)],
    gst_credit_ledger_transactions: [{ id: 1, client_id: 'c1', period_month: '04/2025', is_debit: false, igst: 10, cgst: 0, sgst: 0, description: '2 20/04/2025 AB0000000000001 Mar-25 ITC accrued through - Inputs Credit 10.00 0.00 0.00 7.00 17.00 10.00 0.00 0.00 7.00 17.00' }],
    gst_filed_returns: [filed('GSTR3B', '05/2025', { summary: g3sum() })],
  });
  const o = await old.L.buildCashLedgerReport('c1', '04/2025');
  ok('columns not on the database yet: the report builds and says what was not read', o.rows.length === 1 && !o.headers.includes('Interest') && /interest, late fee, penalty.*not read/.test(o.subtitle), o);
  const cr = await old.L.buildCreditLedgerTransactionsReport('c1', '04/2025');
  ok('credit ledger: cess and reference read out of the portal\'s row text', cell(cr, cr.rows[0], 'Cess') === 7 && cell(cr, cr.rows[0], 'Reference No.') === 'AB0000000000001' && cell(cr, cr.rows[0], 'Balance') === 17, cr.rows);
  ok('a filed return without the error columns still reads', (await old.G3.buildGstr3bLiabilityReport('c1', '05/2025')).rows.length > 5);
  globalThis.__absent = {};
  db({ gst_cash_ledger_entries: Array.from({ length: 1203 }, (_, i) => row(`2025-04-${String(1 + (i % 28)).padStart(2, '0')}`, `D${i}`, false, 1, null)) });
  ok('more than 1,000 rows are all read', (await L.buildCashLedgerReport('c1', '04/2025')).rows.length === 1203);
});

await run('Challans and the client profile', async (ok) => {
  ok('challan status in words; an unexplained code is not guessed', X.challanStatus('PAID') === 'Paid' && X.challanStatus('X') === 'Code X (not known)' && X.challanStatus(null) === 'Not read');
  db({ gst_challans: Array.from({ length: 1100 }, (_, i) => ({ id: i, client_id: 'c1', cpin: `C${i}`, challan_date: '2025-04-01', total_amount: 10, status: i < 3 ? 'PAID' : 'FAILED' })) });
  const t = await X.buildChallanSummaryReport('c1');
  ok('every challan past 1,000, and what was paid apart from the total', t.rows.length === 1101 && t.rows.at(-1)[7] === 11000 && /Paid: 30\.00 in 3 of 1100/.test(t.subtitle), t.subtitle);
  const profile = { client_id: 'c1', legal_name: 'F', gstin_status: 'Cancelled', cancellation_date: '2026-01-31', pulled_at: '2026-12-01T00:00:00Z', profile_json: { dty: 'Regular', adadr: [{ addr: { bno: '5', st: 'SOME ROAD', dst: 'SURAT' }, ntr: ['Warehouse'] }] } };
  db({ gst_taxpayer_profile: [profile] });
  const p = await X.buildTaxpayerInformationReport('c1');
  ok('status, cancellation date and additional places', rowOf(p, 'GSTIN Status')[1] === 'Cancelled' && rowOf(p, 'Cancellation Date')[1] === '2026-01-31' && rowOf(p, 'Additional Place of Business 1')[1] === '5, SOME ROAD, SURAT (Warehouse)', p.rows);
  profile.profile_json = { dty: 'Regular' };
  ok('places not in the pulled profile are said, not called none', rowOf(await X.buildTaxpayerInformationReport('c1'), 'Additional Places')[1] === 'Not in the profile pulled');
});

let group = '';
for (const r of results) {
  if (r.group !== group) { group = r.group; console.log(`\n${group}`); }
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.info ? `  [${r.info.slice(0, 1500)}]` : ''}`);
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);

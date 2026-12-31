#!/usr/bin/env node
// Checks the Vendor GSTIN Risk Report (src/lib/vendorRisk): the GSTIN check
// character (against the app's other implementation in notice-ai), the
// structural classification, the filing table and turnover slab readers, the
// conclusions (Act now, Your decision, Pull needed, Monitor, Cleared) and what
// each rests on: cancellation judged by invoice date, a quarterly filer's
// months, a return implied by a later one, a true rule 37A default, credit
// notes, bills looked for before a person is asked, missing data as a Pull,
// the thresholds; the e-invoice assessment (threshold eras, exempt classes,
// portal flag, IRP enablement, approaching / next FY, invoices without an IRN),
// the lookup queue and the report layout.
//
//   node scripts/verify-vendor-risk.mjs
//
// Fictional GSTINs (made valid by the algorithm itself); nothing is read from
// or written to Supabase. Prints pass / fail; exits 1 on any failure.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.GSTK_ROOT || path.resolve(here, '..');
const { build } = createRequire(path.join(root, 'package.json'))('esbuild');

const stub = {
  name: 'stub-supabase',
  setup(b) {
    b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const supabase = {};', loader: 'js' }));
    b.onResolve({ filter: /^jspdf$/ }, () => ({ path: path.join(root, 'node_modules', 'jspdf', 'dist', 'jspdf.es.min.js') }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  },
};
const out = await build({
  stdin: {
    contents: `
      export * from './src/lib/vendorRisk/gstin';
      export * from './src/lib/vendorRisk/engine';
      export * from './src/lib/vendorRisk/rules';
      export { thresholdOn, requiredOn, liableFromDate, readExemption, judgeVendorEinvoice, EINVOICE_ERAS } from './src/lib/vendorRisk/einvoice';
      export { ANSWERS, answersFor } from './src/lib/vendorRisk/decisions';
      export { vendorRiskTable } from './src/utils/vendorRiskReports';
      export { parseVendorLookupSheet } from './src/lib/vendorRisk/load';
      export { lookupQueue, isMissingLookup, neededFirst, lookupRefusal, GSTIN_SEARCH_VERSION } from './src/lib/vendorRisk/gstinSearchPull';
      export { gstinValid } from './supabase/functions/notice-ai/gstin';
      export { buildReportWorkbook } from './src/lib/reportExport/excel';
      export { buildReportPdf } from './src/lib/reportExport/pdf';
    `,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stub], logLevel: 'error',
  define: { 'import.meta.env': '{}' },
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
  banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(path.join(root, 'package.json'))});` },
});
const V = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const results = [];
const check = (group, name, cond, info = '') => results.push({ group, name, ok: !!cond, info: cond ? '' : String(info) });

// ── 1. GSTIN ────────────────────────────────────────────────────────────────
{
  const g = 'GSTIN';
  const bases = ['27AAACR5055K1Z', '29ABCDE1234F1Z', '07AAAPL1234C2Z', '24AABCT3518Q1Z', '33AAAFZ0001A1Z', '09AAACH7409R1Z', '19ZZZPS9999X9Z'];
  for (const b14 of bases) {
    const full = V.withCheckChar(b14);
    check(g, `${full}: valid, agrees with notice-ai's check`, V.checkGstin(full).valid && V.gstinValid(full), JSON.stringify(V.checkGstin(full)));
    const wrong = full.slice(0, 14) + (full[14] === 'A' ? 'B' : 'A');
    check(g, `${wrong}: fails the check character (and notice-ai agrees)`, !V.checkGstin(wrong).checkDigitOk && !V.gstinValid(wrong));
  }
  // Every single-character typo in the body is caught.
  const base = V.withCheckChar('27AAACR5055K1Z');
  let caught = 0, tried = 0;
  for (let i = 0; i < 14; i++) for (const c of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (c === base[i]) continue;
    const t = base.slice(0, i) + c + base.slice(i + 1);
    const r = V.checkGstin(t);
    if (!r.formatOk) continue;
    tried++; if (!r.checkDigitOk) caught++;
  }
  check(g, `every single-character typo of a well-formed GSTIN fails the check (${caught}/${tried})`, caught === tried && tried > 100);
  const c = V.checkGstin(base);
  check(g, 'state, PAN, holder, entity number', c.stateCode === '27' && c.state === 'Maharashtra' && c.pan === 'AAACR5055K' && c.panHolder === 'Company' && c.entityNumber === '1', JSON.stringify(c));
  check(g, 'normal kind (14th Z)', c.kind === 'normal');
  check(g, 'TCS (14th C)', V.checkGstin(V.withCheckChar('29AAICA3918J1C')).kind === 'tcs');
  check(g, 'TDS deductor (TAN-shaped, 14th D)', V.checkGstin(V.withCheckChar('27MUMA12345B1D')).kind === 'tds', JSON.stringify(V.checkGstin(V.withCheckChar('27MUMA12345B1D'))));
  check(g, 'UIN (…UN…)', V.checkGstin(V.withCheckChar('0717UNO00157UN')).kind === 'uin');
  check(g, 'NRTP (…NR…)', V.checkGstin(V.withCheckChar('0718USA00001NR')).kind === 'nrtp');
  check(g, 'OIDAR (99…OS…)', V.checkGstin(V.withCheckChar('9917USA29001OS')).kind === 'oidar');
  check(g, 'short GSTIN invalid', !V.checkGstin('27AAACR5055K1Z').valid && V.checkGstin('27AAACR5055K1Z').kind === 'invalid');
  check(g, 'bad state code invalid', !V.checkGstin(V.withCheckChar('45AAACR5055K1Z')).valid);
  check(g, 'spaces and case are ignored', V.checkGstin(` ${base.toLowerCase().slice(0, 7)} ${base.toLowerCase().slice(7)} `).valid);
}

// ── 2. Readers ──────────────────────────────────────────────────────────────
{
  const g = 'Readers';
  const s1 = V.parseSlab('Slab: Rs. 5 Cr. to 25 Cr.');
  check(g, 'slab 5–25 crore', s1 && s1.lo === 5e7 && s1.hi === 25e7, JSON.stringify(s1));
  const s2 = V.parseSlab('Slab: Rs. 1.5 Cr. to 5 Cr.');
  check(g, 'slab 1.5–5 crore', s2 && s2.lo === 1.5e7 && s2.hi === 5e7, JSON.stringify(s2));
  const s3 = V.parseSlab('Slab: Rs. 500 Cr. and above');
  check(g, 'slab 500 crore and above', s3 && s3.lo === 5e9 && s3.hi === null, JSON.stringify(s3));
  const s4 = V.parseSlab('Slab: Rs. 0 to 40 lakhs');
  check(g, 'slab 0–40 lakh', s4 && s4.lo === 0 && s4.hi === 4e6, JSON.stringify(s4));
  const s5 = V.parseSlab('Slab: Rs. 500 Cr. and above (FY 2024-25)');
  check(g, 'slab with its FY appended', s5 && s5.lo === 5e9 && s5.hi === null, JSON.stringify(s5));
  const s6 = V.parseSlab('Upto Rs. 40 lakhs (FY 2024-25)');
  check(g, 'slab "upto" with its FY', s6 && s6.lo === 0 && s6.hi === 4e6, JSON.stringify(s6));
  const months = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
  const all = months.map((m, i) => ({ rtntype: 'GSTR3B', fy: '2025-26', taxp: m, dof: `${i < 9 ? 18 : 19}/${String(((i + 4) % 12) + 1).padStart(2, '0')}/${i < 8 ? 2025 : 2026}`, status: 'Filed' }));
  const fa = V.analyseFilings(all, '2025-26', '2026-11-27', 'GSTR3B');
  check(g, 'monthly 3B: 12 of 12, none late', fa.state === 'ok' && !fa.quarterly && fa.filed.length === 12 && fa.missing.length === 0 && fa.late.length === 0, JSON.stringify(fa));
  const fb = V.analyseFilings(all.filter((f) => !['February', 'March'].includes(f.taxp)), '2025-26', '2026-11-27', 'GSTR3B');
  check(g, 'two months missing', fb.missing.length === 2 && fb.missing.includes('02/2026') && fb.missing.includes('03/2026'), JSON.stringify(fb.missing));
  const q = ['June', 'September', 'December', 'March'].map((m) => ({ rtntype: 'GSTR3B', fy: '2025-26', taxp: m, dof: null, status: 'Filed' }));
  const fq = V.analyseFilings(q, '2025-26', '2026-11-27', 'GSTR3B');
  check(g, 'quarterly filer read as quarterly, nothing missing', fq.quarterly && fq.missing.length === 0 && fq.due.length === 4, JSON.stringify(fq));
  check(g, 'no filing table → no_data', V.analyseFilings(null, '2025-26', '2026-11-27', 'GSTR3B').state === 'no_data' && V.analyseFilings([{ rtntype: 'GSTR3B', fy: '2024-25', taxp: 'April' }], '2025-26', '2026-11-27', 'GSTR3B').state === 'no_data');
  const late = V.analyseFilings([{ rtntype: 'GSTR3B', fy: '2025-26', taxp: 'April', dof: '05/06/2025', status: 'Filed' }], '2025-26', '2026-11-27', 'GSTR3B');
  check(g, 'late filing found', late.late.length === 1 && late.late[0].due === '2025-05-20', JSON.stringify(late.late));
  check(g, 'names: suffixes and case do not count', V.nameSimilarity('M/s. ABC Traders Pvt. Ltd.', 'ABC TRADERS PRIVATE LIMITED') === 1 && V.nameSimilarity('Sharma Steel', 'Gupta Textiles') < 0.5);
}

// ── 3. Banding ──────────────────────────────────────────────────────────────
const FY = '2025-26';
const TODAY = '2026-11-27';
const G = {
  cancelled: V.withCheckChar('27AAACC1111C1Z'),
  retro: V.withCheckChar('27AAACR2222R1Z'),
  composition: V.withCheckChar('27AAAPC3333C1Z'),
  nolookup: V.withCheckChar('24AAACN4444N1Z'),
  good: V.withCheckChar('29AAACG5555G1Z'),
  einv: V.withCheckChar('27AAACE6666E1Z'),
  mismatch: V.withCheckChar('27AAACM7777M1Z'),
  suspended: V.withCheckChar('27AAACS8888S1Z'),
  compclean: V.withCheckChar('27AAAPD9999D1Z'),
  nonfiler: V.withCheckChar('27AAACF1212F1Z'),
};
const BAD = '27AAACX1234X1ZQ'.slice(0, 14) + (V.withCheckChar('27AAACX1234X1Z')[14] === 'Q' ? 'R' : 'Q');
let n = 0;
const doc = (ctin, over = {}) => ({
  ref: `x${++n}`, source: '2B', statementPeriod: '07/2025', section: 'B2B', isAmendment: false, original: null, ctin,
  supplierName: 'Vendor', family: 'INV', number: `INV-${n}`, date: '2025-07-10', docValue: 11800, pos: '27', reverseCharge: false,
  taxable: 10000, igst: 0, cgst: 900, sgst: 900, cess: 0, supplierPeriod: '07/2025', supplierFiledOn: '2025-08-10', supplierFiled: true,
  supplier3bFiled: null, supplierCancelledFrom: null, itcAvailable: true, itcReason: null, imsStatus: null, bucket: 'available', irn: null, ...over,
});
const fullFilings = (rt) => ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March']
  .map((m) => ({ rtntype: rt, fy: '2025-26', taxp: m, dof: null, status: 'Filed' }));
const lookup = (gstin, over = {}) => ({
  gstin, status: 'ok', lookedUpAt: '2026-11-20T06:00:00Z', source: 'gst_portal_search_taxpayer', legalName: 'VENDOR PRIVATE LIMITED', tradeName: 'Vendor',
  regStatus: 'Active', regDate: '2018-04-01', cancelDate: null, cancelReason: null, taxpayerType: 'Regular', constitution: 'Private Limited Company',
  natureOfBusiness: null, atoSlab: 'Slab: Rs. 1.5 Cr. to 5 Cr.', einvoiceStatus: null, filings: [...fullFilings('GSTR1'), ...fullFilings('GSTR3B')], ...over,
});
const input = {
  client: { name: 'Fictional Client Pvt Ltd', gstin: V.withCheckChar('27AAACZ0000Z1Z') },
  fy: FY, today: TODAY,
  statements: ['04/2025', '05/2025', '06/2025', '07/2025', '08/2025', '09/2025', '10/2025', '11/2025', '12/2025', '01/2026', '02/2026', '03/2026']
    .flatMap((p) => ['2A', '2B'].map((source) => ({ source, period: p, state: 'ready', pulledAt: '2026-10-12' }))),
  docs2A: [doc(G.good, { source: '2A', supplier3bFiled: true, bucket: null, itcAvailable: null })],
  docs2B: [
    doc(G.cancelled, { date: '2025-05-01' }),
    doc(G.retro, { date: '2025-09-15' }),
    doc(G.composition),
    doc(G.nolookup),
    doc(G.good),
    doc(G.einv), doc(G.einv),
    doc(G.mismatch),
    doc(G.suspended, { date: '2025-12-01' }),
    doc(G.compclean, { cgst: 0, sgst: 0 }),
    doc(G.nonfiler),
  ],
  importDocs: [],
  books: [
    { id: 'b1', gstin: G.mismatch, name: 'Vendor', period: '08/2025', number: 'M-1', docType: 'Invoice', date: '2025-08-05', tax: 200000 },
    { id: 'b2', gstin: BAD, name: 'Typo Vendor', period: '08/2025', number: 'T-1', docType: 'Invoice', date: '2025-08-05', tax: 5000 },
  ],
  ledgerAsOf: '03/2026',
  notIn2B: [{ gstin: G.mismatch, name: 'Vendor', tax: 60000 }],
  notInBooks: [],
  recoPeriods: [], reco: [],
  master: [], masterFile: null,
  lookups: [
    lookup(G.cancelled, { regStatus: 'Cancelled', cancelDate: '2025-08-01', cancelReason: 'Non-filing of returns' }),
    lookup(G.retro, { regStatus: 'Cancelled', cancelDate: '2025-06-01' }),
    lookup(G.composition, { taxpayerType: 'Composition' }),
    lookup(G.good),
    lookup(G.einv, { atoSlab: 'Slab: Rs. 5 Cr. to 25 Cr.' }),
    lookup(G.mismatch),
    lookup(G.suspended, { regStatus: 'Suspended', cancelDate: '2025-11-01' }),
    lookup(G.compclean, { taxpayerType: 'Composition' }),
    lookup(G.nonfiler, { filings: [...fullFilings('GSTR1'), ...fullFilings('GSTR3B').slice(0, 9)] }),
  ],
};
const res = V.assessVendors(input);
const row = (g, r = res) => r.rows.find((x) => x.gstin === g);
const has = (g, code, r = res) => !!row(g, r)?.findings.some((f) => f.code === code);
const checkOf = (r, name) => r.checks.find((c) => c.name === name);
{
  const g = 'Conclusions';
  const one = (docs, over = {}) => V.assessVendors({ ...input, docs2A: [], docs2B: docs, books: [], notIn2B: [], lookups: [], ...over });
  check(g, 'client\'s own GSTIN is not a vendor', !res.rows.some((r) => r.gstin === input.client.gstin));
  check(g, 'cancelled after its last invoice → Cleared, and the row says why', row(G.cancelled).conclusion === 'Cleared' && /cancelled from 01-Aug-2025, after the last document/.test(checkOf(row(G.cancelled), 'Registration').text), JSON.stringify(row(G.cancelled).checks));
  check(g, 'invoices dated on or after the cancellation → Act now, with the amount', row(G.retro).conclusion === 'Act now' && has(G.retro, 'CANCELLED_AFTER') && row(G.retro).inQuestion === 1800 && /Keep ₹1,800 out of ITC/.test(row(G.retro).cells['What to Do']), JSON.stringify(row(G.retro).findings));
  check(g, 'the portal lookup and its date are the source', row(G.retro).findings[0].source === 'GST portal Search Taxpayer (20-Nov-2026)', row(G.retro).findings[0].source);
  const cnDoc = doc(G.retro, { family: 'CN', section: 'CDNR', date: '2025-09-20' });
  const netNil = one([doc(G.retro, { date: '2025-09-15' }), cnDoc], { lookups: [lookup(G.retro, { regStatus: 'Cancelled', cancelDate: '2025-06-01' })] });
  check(g, 'invoice after the cancellation taken back by a credit note → no ITC turns on it, Cleared', row(G.retro, netNil).conclusion === 'Cleared' && row(G.retro, netNil).itc === 0, JSON.stringify([row(G.retro, netNil).itc, row(G.retro, netNil).findings]));
  check(g, 'suspended with invoices after the date → Act now, on hold (rule 21A)', row(G.suspended).conclusion === 'Act now' && has(G.suspended, 'SUSPENDED_INVOICES') && /On hold/.test(row(G.suspended).cells['ITC Eligibility Status']));
  check(g, 'composition with tax charged → Your decision: only the opt-in date is asked', row(G.composition).conclusion === 'Your decision' && has(G.composition, 'COMPOSITION_TAX_CHARGED') && /only for the date/.test(row(G.composition).cells['What to Do']));
  check(g, 'composition without tax → Cleared, no ITC arises', row(G.compclean).conclusion === 'Cleared' && /no itc arises/i.test(row(G.compclean).cells['ITC Eligibility Status']));
  check(g, 'active, filed, no IRN needed → Cleared with every check worded', row(G.good).conclusion === 'Cleared' && row(G.good).checks.length === V.CHECKS.length && row(G.good).checks.every((c) => c.text) && row(G.good).cells['What to Do'] === 'Nothing', JSON.stringify(row(G.good).checks));
  check(g, 'below-threshold slab → e-invoice No', row(G.good).einvApplicable === 'No' && !row(G.good).findings.some((f) => /EINVOICE/.test(f.code)));
  check(g, 'small ITC without an IRN → Monitor, no work asked', row(G.einv).conclusion === 'Monitor' && has(G.einv, 'EINVOICE_NO_IRN') && row(G.einv).itc === 3600, JSON.stringify(row(G.einv).findings));
  check(g, 'every finding names its source, unless it is the missing lookup itself', res.rows.every((r) => r.findings.every((f) => f.code === 'NO_LOOKUP' || (f.source && f.source !== '-'))));
  check(g, 'rows in the order of work; counts add up', res.rows.every((r, i) => !i || V.CONCLUSION_RANK[res.rows[i - 1].conclusion] >= V.CONCLUSION_RANK[r.conclusion]) && Object.values(res.counts).reduce((a, b) => a + b, 0) === res.rows.length);
  check(g, 'a cleared vendor has nothing in question', res.rows.filter((r) => r.conclusion === 'Cleared').every((r) => r.inQuestion === 0 && !r.findings.length));

  // Missing data is a Pull, never a question and never a risk; and only where the money is worth it.
  const big = one([doc(G.nolookup, { cgst: 30000, sgst: 30000, taxable: 333333 })]);
  check(g, 'no lookup, ITC 60,000 → Pull needed, in the list to pull, nothing asked of anyone', row(G.nolookup, big).conclusion === 'Pull needed' && big.pullGstins.join() === G.nolookup && /nothing to ask/.test(row(G.nolookup, big).cells['What to Do']), JSON.stringify(row(G.nolookup, big).findings));
  const tiny = one([doc(G.nolookup, { cgst: 200, sgst: 200 })]);
  check(g, 'no lookup, ITC 400 → not worth a pull', row(G.nolookup, tiny).conclusion === 'Cleared' && !tiny.pullGstins.length);
  const silent = one([doc(G.nolookup)], { docs2A: [doc(G.nolookup, { source: '2A', number: 'S-1', bucket: null, itcAvailable: null, supplier3bFiled: true })] });
  check(g, 'no lookup, but the 2A pulled after the year shows no cancellation → settled below the material amount', row(G.nolookup, silent).conclusion === 'Cleared' && /carries no cancellation date/.test(checkOf(row(G.nolookup, silent), 'Registration').text), JSON.stringify(row(G.nolookup, silent).checks));
  const noView = V.assessVendors({ ...input, lookups: null });
  check(g, 'lookups view missing → a note says so, nobody is called non-compliant', noView.notes.some((x) => /not set up/.test(x)) && !noView.rows.some((r) => r.conclusion === 'Act now'), JSON.stringify(noView.rows.map((r) => r.conclusion)));
  const twoACancel = one([], { docs2A: [doc(G.nolookup, { source: '2A', bucket: null, supplierCancelledFrom: '2025-06-01', date: '2025-07-01' })] });
  check(g, 'no lookup, GSTR-2A prints a cancellation date before the invoice → Act now on 2A\'s own word', row(G.nolookup, twoACancel).conclusion === 'Act now' && /GSTR-2A/.test(row(G.nolookup, twoACancel).findings.find((f) => f.code === 'CANCELLED_AFTER').source));
  const quiet = V.withCheckChar('27AAACQ3434Q1Z');
  const mo = row(quiet, V.assessVendors({ ...input, master: [{ gstin: quiet, name: 'Quiet Vendor', code: 'V001' }], masterFile: { fileName: 'vendors.xlsx', uploadedAt: '2026-11-27T05:00:00Z' } }));
  check(g, 'vendor master only → "No purchases seen in FY", nothing asked', mo && /No purchases seen in FY/.test(mo.cells.Remarks) && mo.conclusion === 'Cleared');
}

// ── 3b. GSTR-3B and rule 37A ───────────────────────────────────────────────
{
  const g = 'GSTR-3B';
  const A = V.withCheckChar('27AAACQ1111Q1Z');
  const two = (p, filed, over = {}) => doc(A, { source: '2A', number: `Q-${p}`, bucket: null, itcAvailable: null, statementPeriod: p, supplierPeriod: p, date: `${p.slice(3)}-${p.slice(0, 2)}-10`, supplier3bFiled: filed, supplierFiled: false, cgst: 20000, sgst: 20000, ...over });
  const run3 = (docs2A, over = {}) => row(A, V.assessVendors({ ...input, docs2A, docs2B: docs2A.map((d) => ({ ...d, source: '2B', bucket: 'available' })), books: [], notIn2B: [], lookups: [lookup(A, { filings: null })], ...over }));
  const q = run3([two('07/2025', false), two('08/2025', false), two('09/2025', true)]);
  check(g, 'quarterly filer: July and August "N", September filed → filed for all three', !q.findings.some((f) => /RULE_37A|FILING|3B/.test(f.code)) && /quarterly/.test(checkOf(q, 'GSTR-3B (rule 37A)').text), JSON.stringify(checkOf(q, 'GSTR-3B (rule 37A)')));
  const later = run3([two('09/2025', false), two('12/2025', true)]);
  check(g, 'a later GSTR-3B filed implies the earlier one, and says it is an inference (s.39(10))', !later.findings.some((f) => f.code === 'RULE_37A_DUE') && /39\(10\)/.test(checkOf(later, 'GSTR-3B (rule 37A)').text), JSON.stringify(checkOf(later, 'GSTR-3B (rule 37A)')));
  const due = run3([two('09/2025', false)]);
  check(g, 'September not filed, nothing later, seen after 30 September 2026 → rule 37A, Act now, Table 4(B)(2)', due.conclusion === 'Act now' && due.findings[0].code === 'RULE_37A_DUE' && due.inQuestion === 40000 && /4\(B\)\(2\)/.test(due.findings[0].action), JSON.stringify(due.findings));
  const unseen = run3([two('07/2025', false)]);
  check(g, 'July alone "N": the quarter is not visible → Pull needed, never "not filed"', unseen.conclusion === 'Pull needed' && unseen.findings[0].code === 'FILING_UNSEEN', JSON.stringify(unseen.findings));
  const early = run3([two('09/2025', false)], { today: '2026-01-15', statements: input.statements.map((s) => ({ ...s, pulledAt: '2026-01-10' })) });
  check(g, 'the same before 30 September → no reversal yet: ask the vendor to file by the date', early.findings.some((f) => f.code === 'GSTR3B_PENDING' && /30-Sep-2026/.test(f.action)) && !early.findings.some((f) => f.code === 'RULE_37A_DUE'), JSON.stringify(early.findings));
}

// ── 3c. Bills looked for before a person is asked ──────────────────────────
{
  const g = 'Bills';
  const A = V.withCheckChar('27AAACK1111K1Z'), B = V.withCheckChar('27AAACL2222L1Z');
  const open = (over) => ({ gstin: A, name: 'Vendor', tax: 1800, number: 'KT/101', date: '2025-07-10', ...over });
  const runB = (bills, over = {}) => row(A, V.assessVendors({ ...input, docs2A: [], docs2B: [doc(A, { number: 'KT/900' }), doc(B, { number: 'ZZ/55', cgst: 1500, sgst: 1500 })], books: [], notIn2B: bills, lookups: [lookup(A), lookup(B)], ...over }));
  const codes = (r) => r.findings.map((f) => f.code).join();
  const closed = runB([open({ tax: 90000, closedIn: 'May 2026' })]);
  check(g, 'open at the year end, reclaimed since → settled', closed.conclusion === 'Cleared' && /reclaimed since \(May 2026\)/.test(checkOf(closed, 'Books and 2B').text), JSON.stringify(closed.findings));
  const found = runB([open()], { nearDocs: [doc(A, { number: 'KT-101', statementPeriod: '05/2026', date: '2025-07-10' })] });
  check(g, 'found in a later month\'s 2B → the month is named, only the link is asked', codes(found) === 'BILLS_FOUND' && /2B of May 2026/.test(found.findings[0].detail), JSON.stringify(found.findings));
  const under = runB([open({ number: 'ZZ/55', tax: 3000 })]);
  check(g, 'same number and tax under another GSTIN → that GSTIN is named', codes(under) === 'BILLS_OTHER_GSTIN' && under.findings[0].action.includes(B), JSON.stringify(under.findings));
  const rent = runB([open({ number: 'R-2026-02-01', date: '2026-02-01' })], { nearDocs: [doc(A, { number: 'R-2025-10-1', date: '2025-10-01' })] });
  check(g, 'the same rent of another month is not taken for the missing bill', codes(rent) === 'BILLS_NOT_REPORTED', JSON.stringify(rent.findings));
  const typo = runB([open({ number: 'KT/24-25/1348', date: '2025-07-12' })], { nearDocs: [doc(A, { number: 'KT/25-26/1348', date: '2025-07-15' })] });
  check(g, 'a number typed with the wrong year, same digits, tax and days → found', codes(typo) === 'BILLS_FOUND', JSON.stringify(typo.findings));
  const lost = runB([open({ tax: 60000 })]);
  check(g, 'found nowhere, 60,000 → Your decision; the vendor has until 30 November', lost.conclusion === 'Your decision' && /30-Nov-2026/.test(lost.findings[0].action));
  const lapsed = runB([open({ tax: 60000 })], { today: '2026-12-29' });
  check(g, 'after 30 November the ask is to recover, not to chase', /could report them only up to/.test(lapsed.findings[0].action), lapsed.findings[0].action);
  const small = runB([open({ tax: 700 })]);
  check(g, 'found nowhere, 700 → Monitor', small.conclusion === 'Monitor');
  const badG = B.slice(0, 14) + (B[14] === 'A' ? 'B' : 'A');
  const bad = V.assessVendors({ ...input, docs2A: [], docs2B: [doc(B, { number: 'ZZ/55', cgst: 1500, sgst: 1500, supplierName: 'Right Vendor' })], notIn2B: [], books: [{ id: 'z', gstin: badG, name: 'Right Vendor', period: '07/2025', number: 'ZZ/55', docType: 'Invoice', date: '2025-07-10', tax: 3000 }] });
  check(g, 'mistyped GSTIN → the right one is found by the same bill', row(badG, bad).conclusion === 'Your decision' && row(badG, bad).cells['What to Do'].includes(B), JSON.stringify(row(badG, bad)?.findings));
  const misname = (bills) => row(A, V.assessVendors({ ...input, docs2A: [], docs2B: [doc(A, { number: 'KT/900' })], notIn2B: [], books: bills, master: [{ gstin: A, name: 'Completely Different Industries', code: null }], masterFile: { fileName: 'v.csv', uploadedAt: '2026-11-27T05:00:00Z' }, lookups: [lookup(A)] }));
  const bk = (number, tax) => ({ id: number, gstin: A, name: 'Completely Different Industries', period: '07/2025', number, docType: 'Invoice', date: '2025-07-10', tax });
  check(g, 'another name, but its booked bill stands under the GSTIN in 2B → same vendor, no question', !misname([bk('KT/900', 1800)]).findings.some((f) => f.code === 'NAME_MISMATCH'));
  check(g, 'another name and none of its bills there → look at one bill', misname([bk('XX/1', 1800)]).findings.some((f) => f.code === 'NAME_MISMATCH' && f.level === 'Your decision'));
}

// ── 4. Coverage and gaps: every cell not filled says why ───────────────────
const NOW = '2026-11-27T10:00:00Z';
const run = (over = {}) => ({
  id: 'r1', status: 'done', stage: 'looking_up', requestedAt: '2026-11-27T09:00:00Z', requestedBy: 'Gita', planned: 2, gstins: [G.nolookup], found: 0, notFound: 0, failed: 0,
  stopReason: null, heartbeatAt: '2026-11-27T09:05:00Z', finishedAt: '2026-11-27T09:06:00Z', extensionVersion: '0.19.3', pageUrl: null, hasSnapshot: false, ...over,
});
{
  const g = 'Coverage';
  const notRetrieved = (r) => Object.entries(r.cells).filter(([, v]) => /^(Verification required|Not shown)$/.test(v));
  check(g, 'no cell of any row is a bare "Verification required" / "Not shown"', res.rows.every((r) => notRetrieved(r).length === 0), JSON.stringify(res.rows.map((r) => [r.gstin, notRetrieved(r)]).filter((x) => x[1].length)));
  const c = res.coverage;
  check(g, 'coverage counts: 11 vendors, 9 with registration, 2 without a lookup', c.vendors === 11 && c.regStatus === 9 && c.regDate === 9 && c.taxpayerType === 9 && c.notLookedUp === 2 && c.lookedUpPortal === 9 && c.lookedUpUpload === 0, JSON.stringify(c));
  check(g, 'coverage: 2A / 2B months, every due month pulled', c.months2A.due.length === 12 && c.months2A.missing.length === 0 && c.months2B.pulled.length === 12, JSON.stringify(c.months2A));
  check(g, 'coverage: filing data counted from the portal or 2A', c.filing >= c.filingPortal && c.filingPortal === 9, JSON.stringify(c));

  // A failed lookup names the failure and its date.
  const err = V.assessVendors({ ...input, now: NOW, lookupErrors: [{ gstin: G.nolookup, at: '2026-11-25T08:00:00Z', error: 'the portal\'s firewall answered "Request Rejected"', runId: 'r0' }] });
  const e = err.rows.find((r) => r.gstin === G.nolookup);
  check(g, 'lookup failed → "Not retrieved — the portal lookup failed on <date>: <error>"', /^Not retrieved — the portal lookup failed on 25-Nov-2026: the portal's firewall answered "Request Rejected"/.test(e.cells['GST Registration Status'])
    && e.lookupFailed && err.coverage.lookupFailed === 1 && /Not verified — the portal lookup failed/.test(e.cells['Date of Verification']), JSON.stringify(e.cells));

  // A run that never started / stalled / stopped before the GSTIN.
  const stalled = V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'planned', heartbeatAt: null, finishedAt: null, requestedAt: '2026-11-27T09:50:00Z' })] });
  check(g, 'a planned run silent for 10 min is stalled: "the extension never picked it up"', stalled.coverage.run.shown === 'stalled' && /never picked it up/.test(stalled.coverage.run.words)
    && /stalled before this GSTIN \(the extension never picked it up\)/.test(stalled.rows.find((r) => r.gstin === G.nolookup).cells['GST Registration Status']), JSON.stringify(stalled.coverage.run));
  const fresh = V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'running', heartbeatAt: '2026-11-27T09:59:00Z', finishedAt: null })] });
  check(g, 'a running run with a heartbeat a minute old is not stalled', fresh.coverage.run.shown === 'running' && /still running/.test(fresh.rows.find((r) => r.gstin === G.nolookup).cells['GST Registration Status']));
  const runningStale = V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'running', heartbeatAt: '2026-11-27T09:40:00Z', finishedAt: null })] });
  check(g, 'a running run whose heartbeat is 20 min old is stalled', runningStale.coverage.run.stalled && /stalled at looking_up/.test(runningStale.coverage.run.words), runningStale.coverage.run.words);
  const refused = V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'refused', stopReason: 'needs browser extension v0.19.3 or later and this one is v0.19.2' })] });
  check(g, 'a refused Pull: the reason on the row and the header', /did not start \(needs browser extension v0\.19\.3/.test(refused.rows.find((r) => r.gstin === G.nolookup).cells['GST Registration Status']) && refused.coverage.run.shown === 'refused');
  const stopped = V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'stopped', stopReason: 'the first vendor GSTIN could not be looked up on any page', pageUrl: 'https://services.gst.gov.in/services/auth/searchtp', hasSnapshot: true })] });
  check(g, 'a stopped run: its stop reason on the GSTINs it did not reach; the snapshot named', /stopped before this GSTIN \(the first vendor GSTIN could not be looked up on any page\)/.test(stopped.rows.find((r) => r.gstin === G.nolookup).cells['GST Registration Status'])
    && /snapshot of the portal page/.test(stopped.coverage.run.words));

  // The portal page did not show a field.
  const noDate = V.assessVendors({ ...input, lookups: input.lookups.map((l) => (l.gstin === G.good ? { ...l, regDate: null, taxpayerType: null } : l)) });
  const nd = noDate.rows.find((r) => r.gstin === G.good);
  check(g, 'a field the portal page did not show: "Not retrieved — the portal page did not show this field (lookup of <date>)"',
    nd.cells['Registration Date'] === 'Not retrieved — the portal page did not show this field (lookup of 20-Nov-2026)' && /^Not retrieved — the portal page did not show the taxpayer type/.test(nd.cells['Composition Scheme (Yes/No)'])
    && noDate.coverage.regDate === 8 && noDate.coverage.taxpayerType === 8, JSON.stringify(nd.cells));

  // 2A not pulled: the months named, and Pull named as the way to get them.
  const one2A = V.assessVendors({ ...input, statements: input.statements.filter((x) => x.source === '2B' || x.period === '10/2025') });
  const ol = one2A.rows.find((r) => r.gstin === G.nolookup);
  check(g, 'GSTR-2A of 11 months not pulled: the filing cells say which and that Pull fetches it', /GSTR-2A not pulled for Apr 2025, May 2025, Jun 2025, Jul 2025 and 7 more\. Pull fetches it/.test(ol.cells['GSTR-3B Filing Status'])
    && one2A.coverage.months2A.pulled.length === 1 && one2A.coverage.months2A.missing.length === 11 && one2A.notes.some((x) => /GSTR-2A not pulled for/.test(x)), ol.cells['GSTR-3B Filing Status']);

  // Not in any source: the portal table holds nothing of the FY, every 2A pulled, the vendor in none.
  const BOOKSONLY = V.withCheckChar('27AAACB5656B1Z');
  const none = V.assessVendors({ ...input, books: [...input.books, { id: 'b9', gstin: BOOKSONLY, name: 'Books Only', period: '09/2025', number: 'B-9', docType: 'Invoice', date: '2025-09-01', tax: 900 }],
    lookups: [...input.lookups, lookup(BOOKSONLY, { filings: [] })] });
  check(g, 'nothing anywhere: "not in any source for this vendor"', /^Not retrieved — not in any source for this vendor/.test(none.rows.find((r) => r.gstin === BOOKSONLY).cells['GSTR-3B Filing Status']), none.rows.find((r) => r.gstin === BOOKSONLY).cells['GSTR-3B Filing Status']);

  // The uploaded lookup sheet: its own source, a last-filed date never read as missing periods.
  const up = V.assessVendors({ ...input, lookups: [...input.lookups, lookup(G.nolookup, { source: 'manual_upload', uploadFile: 'pbw_lookup.xlsx', filings: null, lastGstr3bFiled: '2026-11-18', lastGstr1Filed: null, regDate: null })] });
  const u = up.rows.find((r) => r.gstin === G.nolookup);
  check(g, 'manual_upload: Data Source "Uploaded sheet (<file>, <date>)", its findings dated so', /Uploaded sheet \(pbw_lookup\.xlsx, 20-Nov-2026\)/.test(u.cells['Data Source']) && u.lookupSource === 'upload' && /uploaded sheet/.test(u.cells['Date of Verification']), JSON.stringify(u.cells));
  check(g, 'manual_upload: the last GSTR-3B date shown, never a non-filing finding', /^Last GSTR-3B filed 18-Nov-2026/.test(u.cells['GSTR-3B Filing Status']) && !u.findings.some((f) => /RULE_37A|GSTR3B/.test(f.code)) && u.cells['Last Return Filing Date'] === '18-Nov-2026', JSON.stringify([u.cells['GSTR-3B Filing Status'], u.findings.map((f) => f.code)]));
  check(g, 'manual_upload: a column the sheet left empty: "Not retrieved — not in the uploaded sheet (<file>)"', u.cells['Registration Date'] === 'Not retrieved — not in the uploaded sheet (pbw_lookup.xlsx)' && up.coverage.lookedUpUpload === 1, u.cells['Registration Date']);
  check(g, 'manual_upload: the report\'s sources name the sheet', up.sources.includes('Uploaded vendor lookup sheet'));
}

// ── 5. The sheet reader and the lookup queue ───────────────────────────────
{
  const g = 'Lookup sheet';
  const XLSX = createRequire(path.join(root, 'package.json'))('xlsx');
  const V1 = V.withCheckChar('24AAACP5599F1Z');
  const V2 = V.withCheckChar('27AAACR5055K1Z');
  const aoa = [
    ['PBW vendor lookups (typed from the portal)'],
    [],
    ['Sr', 'GSTIN / UIN', 'Legal Name of Business', 'Trade name', 'GSTIN Status', 'Date of Registration', 'Cancellation Date', 'Type of Taxpayer', 'Constitution of Business', 'Principal Place of Business', 'Last GSTR-1 filed', 'Last GSTR3B filed', 'E-Invoice'],
    [1, V1.toLowerCase(), 'FICTIONAL BEARINGS LLP', 'FB', 'Active', '01/07/2017', '', 'Regular', 'LLP', 'Rajkot', '11/11/2026', '20-Nov-2026', 'Y'],
    [2, V2, 'FICTIONAL STEEL', '', 'Cancelled', '2018-04-01', '31/03/2025', 'Composition', '', '', '', '', 'No'],
    [3, V2, 'repeat', '', '', '', '', '', '', '', '', '', ''],
    [4, V2.slice(0, 14) + (V2[14] === 'A' ? 'B' : 'A'), 'typo', '', '', '', '', '', '', '', '', '', ''],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Lookups');
  const p = V.parseVendorLookupSheet(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const a = p.rows[0] || {};
  check(g, 'header found under a title row; every column mapped by loose words', p.rows.length === 2 && p.columns.status === 'GSTIN Status' && p.columns.lastG3 === 'Last GSTR3B filed' && p.columns.gstin === 'GSTIN / UIN' && p.columns.regDate === 'Date of Registration', JSON.stringify(p.columns));
  check(g, 'a row: GSTIN upper-cased, dates to ISO (dd/mm/yyyy, dd-Mon-yyyy), e-invoice Y → Yes', a.gstin === V1 && a.legal_name === 'FICTIONAL BEARINGS LLP' && a.reg_status === 'Active' && a.reg_date === '2017-07-01'
    && a.last_gstr1_filed === '2026-11-11' && a.last_gstr3b_filed === '2026-11-20' && a.einvoice_status === 'Yes' && a.taxpayer_type === 'Regular' && a.address === 'Rajkot' && a.raw['Legal Name of Business'] === 'FICTIONAL BEARINGS LLP', JSON.stringify(a));
  check(g, 'repeated GSTIN kept once, a bad check character left out', p.duplicates === 1 && p.invalid.length === 1 && p.rows[1].cancel_date === '2025-03-31' && p.rows[1].einvoice_status === 'No', JSON.stringify(p));
  const csv = new TextEncoder().encode(`gstin,status,taxpayer type\n${V2},Active,Regular\n`);
  const q = V.parseVendorLookupSheet(csv);
  check(g, 'a CSV with GSTIN and two columns', q.rows.length === 1 && q.rows[0].reg_status === 'Active' && q.rows[0].taxpayer_type === 'Regular', JSON.stringify(q));
  let threw = '';
  try { V.parseVendorLookupSheet(new TextEncoder().encode('name,amount\nx,1\n')); } catch (e) { threw = e.message; }
  check(g, 'no GSTIN column: the error names the columns wanted', /GSTIN/.test(threw) && /Registration date/.test(threw), threw);
}
{
  const g = 'Lookup queue';
  const now = Date.parse('2026-11-28T00:00:00Z');
  const st = new Map([
    ['A', { answeredAt: '2026-11-20T00:00:00Z', erroredAt: null }],                       // fresh
    ['B', { answeredAt: '2026-09-01T00:00:00Z', erroredAt: null }],                       // stale
    ['C', { answeredAt: '2026-11-20T00:00:00Z', erroredAt: '2026-11-27T00:00:00Z' }],     // errored after its answer
    ['D', { answeredAt: null, erroredAt: '2026-11-27T00:00:00Z' }],                       // only errors
    ['E', { answeredAt: '2026-11-21T00:00:00Z', erroredAt: '2026-11-01T00:00:00Z' }],     // an old error, answered since
  ]);
  const all = ['A', 'B', 'C', 'D', 'E', 'F'];                                              // F never looked up
  const q = V.lookupQueue(all, st, now);
  check(g, 'missing (never looked up, errored-only, errored after its answer) first, then stale; fresh left out', JSON.stringify(q.queue) === JSON.stringify(['F', 'D', 'C', 'B']) && q.missing === 3 && q.stale === 1 && !q.refresh, JSON.stringify(q));
  const m = V.lookupQueue(all, st, now, 'missing');
  check(g, 'Re-pull missing: only the missing, never the stale', JSON.stringify(m.queue) === JSON.stringify(['F', 'D', 'C']), JSON.stringify(m));
  check(g, 'an error older than the answer is not missing', !V.isMissingLookup(st.get('E')) && V.isMissingLookup(st.get('C')) && V.isMissingLookup(undefined));
  const r = V.lookupQueue(['A', 'E'], st, now);
  check(g, 'nothing missing or stale: a refresh of all', r.refresh && r.queue.length === 2);
  const nf = V.neededFirst(q, ['E', 'F'], st, '0.21.14', false);
  check(g, 'what the report needs goes first, then the missing and the stale, each once', nf.queue.join('') === 'EFDCB' && nf.needed === 2, JSON.stringify(nf));
  check(g, 'only what is needed: nothing else', V.neededFirst(q, ['E', 'F'], st, '0.21.14', true).queue.join('') === 'EF');
  const oldX = V.neededFirst(q, ['E', 'F'], st, '0.21.13', true);
  check(g, 'an extension that cannot read the filing table is not sent back for it', oldX.queue.join('') === 'F' && oldX.tooOld === 1, JSON.stringify(oldX));
  check(g, 'the needs not known: the plain queue', V.neededFirst(q, null, st, '0.21.14', false).queue === q.queue);
  check(g, 'refusal: none answered, too old, new enough', /No GST Keeper browser extension/.test(V.lookupRefusal(null)) && /this one is v0\.19\.2/.test(V.lookupRefusal('0.19.2')) && V.lookupRefusal(V.GSTIN_SEARCH_VERSION) === null && V.GSTIN_SEARCH_VERSION === '0.19.3');
}

// ── 6. Layout ───────────────────────────────────────────────────────────────
{
  const g = 'Layout';
  const t = V.vendorRiskTable(res, { client: input.client, fy: FY, today: TODAY });
  check(g, 'what a person reads first stands first: conclusion, ITC, found, to do, settled', t.headers.slice(0, 8).join('|') === 'Vendor Name|GSTIN|Conclusion|ITC for the Year|ITC in Question|What Was Found|What to Do|What the Checks Settled' && t.headers.length === V.COLUMNS.length && t.headers[t.headers.length - 1] === 'Remarks');
  check(g, 'one row per GSTIN', t.rows.length === res.rows.length && new Set(t.rows.map((r) => r[1])).size === t.rows.length);
  check(g, 'column groups span every column', t.columnGroups.reduce((s, x) => s + x.span, 0) === t.headers.length);
  check(g, 'tones parallel to rows, on the Conclusion column', t.rowTones.length === t.rows.length && t.headers[t.toneColumn] === 'Conclusion');
  const LISTS = ['Act now', 'Your decision', 'Pull needed', 'Cancelled and suspended', 'Invoices to open', 'How each was checked', 'Monitor', 'E-Invoice Assessment', 'Data coverage', 'Recommendations'];
  check(g, 'management summary and the sheets, in the order of work', t.summary?.title === 'Management summary' && t.extraSheets.map((x) => x.name).join('|') === LISTS.join('|'), t.extraSheets.map((x) => x.name).join('|'));
  const act = t.extraSheets[0];
  const listed = act.rows.filter((_, i) => act.rowKinds[i] === 'data');
  check(g, 'a work list is grouped by question: heading, then its vendors; every finding at that level listed', act.rowKinds[0] === 'section' && listed.length === res.rows.flatMap((r) => r.findings).filter((f) => f.level === 'Act now').length && act.rowKinds.length === act.rows.length && act.rowTones.length === act.rows.length);
  const endedS = t.extraSheets.find((x) => x.name === 'Cancelled and suspended');
  const ended = res.rows.filter((r) => ['cancelled', 'suspended'].includes(r.regState));
  check(g, 'every cancelled or suspended vendor is listed, a Cleared one too, with its date', ended.length >= 3 && endedS.rows.length === ended.length && ended.every((r) => endedS.rows.some((x) => x[1] === r.gstin && /cancel|suspend/i.test(x[2]) && x[3])) && endedS.rows.every((r) => r.length === endedS.headers.length), JSON.stringify(endedS.rows));
  const lateCancel = V.assessVendors({ ...input, docs2B: [doc(G.cancelled, { date: '2025-05-01' })], lookups: [lookup(G.cancelled, { regStatus: 'Cancelled suo-moto', cancelDate: '2026-06-01' })] });
  const lateRow = lateCancel.rows.find((r) => r.gstin === G.cancelled);
  check(g, 'cancelled after the last purchase: Cleared, still listed, nothing after it', lateRow.conclusion === 'Cleared' && /Cancelled suo-moto from/.test(lateRow.cells['What Was Found']) && V.vendorRiskTable(lateCancel, { client: input.client, fy: FY, today: TODAY }).extraSheets.find((x) => x.name === 'Cancelled and suspended').rows[0][6] === 0, JSON.stringify(lateRow.cells));
  const how = t.extraSheets.find((x) => x.name === 'How each was checked');
  check(g, 'how each was checked: every vendor, every check, no blank', how.rows.length === res.rows.length && how.rows.every((r) => r.length === 3 + V.CHECKS.length && r.every((c) => c !== '')));
  check(g, 'summary: the five conclusions add up to the vendors', t.summary.rows.slice(0, 5).map((r) => r[0]).join() === V.CONCLUSION_ORDER.join() && t.summary.rows.slice(0, 5).reduce((s, r) => s + r[1], 0) === res.rows.length);
  check(g, 'the first alert says how many vendors need a person', /need a person|needs a person/.test(t.alerts[0].text), t.alerts[0].text);
  check(g, 'sheet names fit Excel (≤ 31)', t.extraSheets.every((s) => s.name.length <= 31));
  const wb = await V.buildReportWorkbook(t);
  const names = wb.worksheets.map((w) => w.name);
  check(g, 'Excel: Vendors, Summary and the list sheets', ['Vendors', ...LISTS].every((x) => names.includes(x)) && names.some((x) => /summary/i.test(x)), names.join(', '));
  const pdf = await V.buildReportPdf(t);
  check(g, 'PDF builds', pdf.getNumberOfPages() >= 2, pdf.getNumberOfPages());
  const cov = t.extraSheets.find((x) => x.name === 'Data coverage');
  check(g, 'a Data coverage sheet: fields, months, runs', cov && cov.rows.some((r) => r[0] === 'With registration status' && r[1] === 9 && r[2] === 11) && cov.rows.some((r) => r[0] === 'GSTR-2A months pulled') && cov.rows.some((r) => /Lookup runs/.test(String(r[0]))), JSON.stringify(cov?.rows));
  check(g, 'KPIs: registration known, filing data, 2A / 2B months', ['Registration known', 'Filing data', 'GSTR-2A months', 'GSTR-2B months'].every((k) => t.kpis.some((x) => x.label === k)));
  check(g, 'Excel carries the Data coverage sheet', names.includes('Data coverage'), names.join(', '));
  const st = V.vendorRiskTable(V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'planned', heartbeatAt: null, finishedAt: null, requestedAt: '2026-11-27T09:00:00Z' })] }), { client: input.client, fy: FY, today: TODAY });
  check(g, 'a stalled run: a bad alert on the report, and the header say stalled', st.alerts.some((a) => a.tone === 'bad' && /stalled/.test(a.text)) && st.meta.some((m) => m.label === 'Latest lookup run' && /^stalled/.test(m.value)), JSON.stringify(st.alerts));
  const stc = st.extraSheets.find((x) => x.name === 'Data coverage');
  check(g, 'the run is listed on the Data coverage sheet with who and the outcome', stc.rows.some((r) => /: stalled$/.test(String(r[0])) && /by Gita/.test(String(r[3]))), JSON.stringify(stc.rows.slice(-2)));
  const stPdf = await V.buildReportPdf(st);
  check(g, 'PDF builds with the coverage sheet', stPdf.getNumberOfPages() >= 2);
check(g, 'limitations: a blank IRN is not proof; a later return is an inference', ['blank IRN', '39\\(10\\)'].every((x) => t.extraSheets.find((y) => y.name === 'Recommendations').rows.some((r) => new RegExp(x).test(String(r[1])))));
}

// ── 7. E-invoice assessment ────────────────────────────────────────────────
{
  const g = 'E-invoice';
  check(g, 'threshold eras: none before 1 Oct 2020, 500 / 100 / 50 / 20 / 10 / 5 crore', V.thresholdOn('2020-09-30') === null
    && [['2020-10-01', 5e9], ['2021-01-01', 1e9], ['2021-04-01', 5e8], ['2022-04-01', 2e8], ['2022-10-01', 1e8], ['2023-07-31', 1e8], ['2023-08-01', 5e7], ['2026-11-29', 5e7]].every(([d, l]) => V.thresholdOn(d).limit === l)
    && /10\/2023/.test(V.thresholdOn('2023-08-01').notification) && /88\/2020/.test(V.thresholdOn('2021-02-01').notification) && /1\/2022/.test(V.thresholdOn('2022-05-01').notification));
  const ev30 = [{ fy: '2020-21', lo: 30e7, hi: 30e7, kind: 'slab', text: '₹30 crore', source: 't' }];
  check(g, '₹30 crore vendor: invoice of Mar 2022 (limit ₹50 crore) not required, Apr 2022 (₹20 crore) required', V.requiredOn('2022-03-15', ev30).state === 'below' && V.requiredOn('2022-04-10', ev30).state === 'required'
    && V.liableFromDate(ev30, '2026-03-31').date === '2022-04-01');
  const ev7 = [{ fy: '2022-23', lo: 7e7, hi: 7e7, kind: 'slab', text: '₹7 crore', source: 't' }];
  check(g, '₹7 crore vendor: invoice of Jul 2023 (limit ₹10 crore) not required, Aug 2023 (₹5 crore) required', V.requiredOn('2023-07-15', ev7).state === 'below' && V.requiredOn('2023-08-10', ev7).state === 'required'
    && V.liableFromDate(ev7, '2026-03-31').date === '2023-08-01');
  check(g, 'turnover of the same FY never decides that FY (preceding years only)', V.requiredOn('2023-09-01', [{ fy: '2023-24', lo: 9e8, hi: null, kind: 'purchases', text: 'x', source: 't' }]).state === 'unknown');

  const E = {
    sez: V.withCheckChar('27AAACZ1001Z1Z'), firm: V.withCheckChar('27AAACG1002G1Z'), bank: V.withCheckChar('27AAACB1003B1Z'), notEn: V.withCheckChar('27AAACN1004N1Z'),
    vol: V.withCheckChar('27AAACV1005V1Z'), appr: V.withCheckChar('27AAACA1006A1Z'), next: V.withCheckChar('27AAACX1007X1Z'), noirp: V.withCheckChar('27AAACI1008I1Z'),
    cn: V.withCheckChar('27AAACC1009C1Z'), psu: V.withCheckChar('27AAACP1010P1Z'),
  };
  const slab525 = 'Slab: Rs. 5 Cr. to 25 Cr. (FY 2024-25)';
  const irpRow = (gstin, over = {}) => ({ gstin, status: 'ok', lookedUpAt: '2026-11-25T06:00:00Z', source: 'irp_einvoice_status', enabled: null, enabledOn: null, statusText: null, exemption: null, exemptionNote: null, ...over });
  const ein = {
    ...input,
    docs2B: [
      doc(E.sez), doc(E.firm), doc(E.bank), doc(E.notEn), doc(E.vol), doc(E.noirp), doc(E.psu),
      doc(E.appr, { taxable: 4.2e7, cgst: 3.78e6, sgst: 3.78e6 }),
      doc(E.next, { taxable: 6e7, cgst: 5.4e6, sgst: 5.4e6 }),
      doc(E.cn, { irn: 'IRN1', date: '2025-05-01' }), doc(E.cn, { date: '2025-06-01' }), doc(E.cn, { section: 'CDNR', family: 'CN', date: '2025-07-01' }),
    ],
    lookups: [
      lookup(E.sez, { taxpayerType: 'SEZ Unit', atoSlab: slab525 }),
      lookup(E.firm, { atoSlab: slab525 }),
      lookup(E.bank, { legalName: 'FICTIONAL BANK LIMITED', tradeName: 'Fictional Bank', atoSlab: slab525 }),
      lookup(E.notEn, { atoSlab: slab525 }),
      lookup(E.vol), lookup(E.noirp, { atoSlab: slab525 }),
      lookup(E.appr, { atoSlab: null }), lookup(E.next, { atoSlab: null }),
      lookup(E.cn, { atoSlab: slab525 }),
      lookup(E.psu, { constitution: 'Public Sector Undertaking', atoSlab: slab525 }),
    ],
    einvLookups: [
      irpRow(E.firm, { source: 'manual_upload', uploadFile: 'vendors_einv.xlsx', exemption: 'gta', exemptionNote: 'confirmed by the vendor' }),
      irpRow(E.notEn, { enabled: false, statusText: 'Not Enabled' }),
      irpRow(E.vol, { enabled: true, enabledOn: '2024-04-01' }),
      irpRow(E.cn, { enabled: true, enabledOn: '2021-01-01' }),
    ],
    einvErrors: [], einvRuns: [],
  };
  // Every document large enough for a person's time.
  ein.docs2B = ein.docs2B.map((d) => (d.taxable === 10000 ? { ...d, taxable: 1e6, cgst: d.family === 'CN' ? 20000 : 90000, sgst: d.family === 'CN' ? 20000 : 90000 } : d));
  const er = V.assessVendors(ein);
  const R = (x, r = er) => r.rows.find((y) => y.gstin === x);
  const H = (x, code, r = er) => R(x, r).findings.some((f) => f.code === code);
  const asks = (x, r = er) => R(x, r).findings.some((f) => /^EINVOICE/.test(f.code) && f.level === 'Your decision');
  check(g, 'SEZ unit (portal taxpayer type) → exempt, nothing asked', R(E.sez).einv.applicability === 'exempt' && !asks(E.sez) && /^No — Exempt \(SEZ unit/.test(R(E.sez).cells['E-Invoice Applicable (Yes/No)']), JSON.stringify(R(E.sez).einv));
  check(g, "the firm's record of an exempt class (GTA) is authoritative and is not asked again", R(E.firm).einv.applicability === 'exempt' && /Firm record \(vendors_einv\.xlsx/.test(R(E.firm).einv.exemptionText) && !asks(E.firm), JSON.stringify(R(E.firm).einv.exemptionText));
  check(g, '"Bank" in the portal legal name → a licensed word: exempt, with the reason on the row', R(E.bank).einv.applicability === 'exempt' && !asks(E.bank) && /exempt/i.test(checkOf(R(E.bank), 'E-invoice').text), JSON.stringify(R(E.bank).einv));
  const finance = V.assessVendors({ ...ein, lookups: ein.lookups.map((l) => (l.gstin === E.bank ? { ...l, legalName: 'FICTIONAL FINANCIAL SERVICES LIMITED', tradeName: 'Fictional Finance' } : l)) });
  check(g, 'a finance company\'s name is only a pointer → one question: is it an exempt class?', H(E.bank, 'EINVOICE_EXEMPT_CONFIRM', finance) && !H(E.bank, 'EINVOICE_NO_IRN', finance) && /Record answer/.test(R(E.bank, finance).findings.find((f) => f.code === 'EINVOICE_EXEMPT_CONFIRM').action), JSON.stringify(R(E.bank, finance).findings));
  check(g, 'a PSU is not exempt (remark), required by slab', R(E.psu).einv.applicability === 'required' && /not an exempt class/.test(R(E.psu).cells.Remarks), R(E.psu).cells.Remarks);
  const ne = R(E.notEn);
  check(g, 'IRP Not enabled while slab 5–25 crore → required but not enabled, asked', ne.einv.applicability === 'required' && H(E.notEn, 'EINVOICE_NOT_ENABLED') && ne.einv.notEnabled && ne.conclusion === 'Your decision'
    && /^Not enabled \("Not Enabled"\) \[IRP e-invoice status check \(25-Nov-2026\)\]/.test(ne.cells['E-Invoice Enablement Status']) && /01-Apr-2025/.test(ne.einv.liableFromText), JSON.stringify([ne.findings, ne.einv.liableFromText]));
  const vo = R(E.vol);
  check(g, 'IRP enabled with slab 1.5–5 crore → voluntary, not required, nothing asked', vo.einv.applicability === 'not_required' && vo.einv.voluntary && !asks(E.vol) && /voluntary or auto-enabled/.test(vo.cells['E-Invoice Enablement Status']), JSON.stringify(vo.einv));
  check(g, 'approaching: purchases of FY at 84% of ₹5 crore → a remark, not a finding', R(E.appr).einv.watch === 'approaching' && /Approaching: purchases/.test(R(E.appr).cells.Remarks) && !asks(E.appr), JSON.stringify(R(E.appr).einv.watchText));
  check(g, 'next FY: purchases of FY above ₹5 crore → liable from 01-Apr-2026, a remark', R(E.next).einv.watch === 'next_fy' && /01-Apr-2026/.test(R(E.next).cells.Remarks) && !asks(E.next), JSON.stringify(R(E.next).findings));
  const flag = (status, over = {}) => V.assessVendors({ ...ein, lookups: [lookup(E.noirp, { atoSlab: null, einvoiceStatus: status })], docs2B: [doc(E.noirp, { number: 'F-1', taxable: 1e6, cgst: 90000, sgst: 90000 })], ...over });
  check(g, "portal flag Yes, no IRN → asked, worded as a pointer and not proof", H(E.noirp, 'EINVOICE_NO_IRN', flag('Yes')) && /not proof/.test(R(E.noirp, flag('Yes')).findings[0].detail), JSON.stringify(R(E.noirp, flag('Yes')).findings));
  check(g, 'portal flag No and no IRN anywhere → not required, Cleared', R(E.noirp, flag('No')).conclusion === 'Cleared' && /not required/.test(checkOf(R(E.noirp, flag('No')), 'E-invoice').text), JSON.stringify(R(E.noirp, flag('No')).findings));
  const on2A = flag('Yes', { docs2A: [doc(E.noirp, { source: '2A', number: 'F-1', taxable: 1e6, cgst: 90000, sgst: 90000, bucket: null, itcAvailable: null, irn: 'IRN-F1', supplier3bFiled: true })] });
  check(g, 'IRN on the 2A copy only → counted, nothing asked', !asks(E.noirp, on2A) && R(E.noirp, on2A).conclusion === 'Cleared', JSON.stringify(R(E.noirp, on2A).findings));
  const rcm = flag('Yes', { docs2B: [doc(E.noirp, { number: 'F-1', taxable: 1e6, cgst: 90000, sgst: 90000, reverseCharge: true })] });
  check(g, 'a reverse charge document is no IRN question', !asks(E.noirp, rcm));
  const asked = R(E.noirp, flag('Yes')).toCheck;
  check(g, 'the invoice to open is listed with its number, date and tax', asked.length === 1 && asked[0].number === 'F-1' && asked[0].date === '2025-07-10' && asked[0].tax === 180000, JSON.stringify(asked));
  const cn = R(E.cn);
  check(g, 'credit note without IRN is not an ITC risk; the invoice without IRN is', cn.einv.atRisk.length === 1 && cn.einv.atRisk[0].family === 'INV' && cn.einv.creditNotesWithoutIrn === 1, JSON.stringify(cn.einv.atRisk));
  check(g, 'a credit note takes the year\'s ITC down, not up', cn.itc === 180000 * 2 - 40000, cn.itc);
  check(g, 'no cell is a bare "Verification required"', er.rows.every((r) => !Object.values(r.cells).some((v) => v === 'Verification required' || v === '')), JSON.stringify(er.rows.map((r) => Object.entries(r.cells).filter(([, v]) => v === 'Verification required' || v === ''))));

  // The IRP check run stalled / failed: the reason names it.
  const stalledIrp = V.assessVendors({ ...ein, now: NOW, einvRuns: [run({ id: 'e1', status: 'running', heartbeatAt: '2026-11-27T09:10:00Z', finishedAt: null, gstins: [E.noirp] })] });
  check(g, 'IRP check run stalled → the assessment names the run', /IRP check run of 27-Nov-2026 stalled/.test(R(E.noirp, stalledIrp).einv.irp.text) && stalledIrp.coverage.einvRun.shown === 'stalled',
    R(E.noirp, stalledIrp).einv.irp.text);
  const failedIrp = V.assessVendors({ ...ein, einvErrors: [{ gstin: E.noirp, at: '2026-11-26T08:00:00Z', error: 'CAPTCHA not entered' }] });
  check(g, 'IRP check failed → "the last IRP check failed on <date>: <error>"', /the last IRP check failed on 26-Nov-2026: CAPTCHA not entered/.test(R(E.noirp, failedIrp).einv.irp.text) && failedIrp.coverage.irpFailed === 1);
  const noView = V.assessVendors({ ...ein, einvLookups: null });
  check(g, 'vendor_einvoice_latest missing → "not set up yet" and a note', /not set up yet/.test(R(E.notEn, noView).einv.irp.text) && noView.notes.some((x) => /vendor_einvoice_latest/.test(x)));

  // Eras through the engine: a ₹30 crore vendor by the client's own purchases of FY 2020-21.
  const V30 = V.withCheckChar('27AAACT3030T1Z');
  const era = (fy, date) => V.assessVendors({ ...input, fy, today: TODAY, docs2A: [], docs2B: [doc(V30, { taxable: 1e6, cgst: 90000, sgst: 90000, date, statementPeriod: `${date.slice(5, 7)}/${date.slice(0, 4)}` })], books: [], notIn2B: [], lookups: [lookup(V30, { atoSlab: null })], priorPurchases: [{ gstin: V30, fy: '2020-21', taxable: 30e7 }] }).rows.find((r) => r.gstin === V30);
  const mar = era('2021-22', '2022-03-15');
  const apr = era('2022-23', '2022-04-10');
  check(g, 'engine: invoice of Mar 2022 from a ₹30 crore vendor needs no IRN; Apr 2022 is at risk (Notification 1/2022-CT)', mar.einv.applicability !== 'required' && !mar.findings.some((f) => f.code === 'EINVOICE_NO_IRN')
    && apr.einv.applicability === 'required' && apr.einv.atRisk.length === 1 && apr.findings.some((f) => f.code === 'EINVOICE_NO_IRN' && /1\/2022-CT/.test(f.detail)), JSON.stringify([mar.einv.applicabilityText, apr.findings]));

  // The sheet, the summary, the KPIs and the coverage rows.
  // ── 8. Answers a person recorded (§8) ──────────────────────────────────────
  {
    const a = 'Answers';
    let id = 0;
    const ans = (gstin, answer, over = {}) => ({ id: ++id, fy: FY, gstin, point: 'EINVOICE', answer, note: null, exemption: null, amount: 180000, lookAgainOn: null, by: 'A Person', at: '2026-11-20T06:00:00Z', ...over });
    const run2 = (decisions, exemptions = [], base = ein) => V.assessVendors({ ...base, decisions, exemptions });
    const wordsOf = (r, x) => r.answers.find((y) => y.d.gstin === x)?.words ?? '';
    check(a, 'before any answer the vendor without an IRN is asked', asks(E.noirp) && er.answers.length === 0);
    const seen = run2([ans(E.noirp, 'irn_seen', { note: 'INV-1 to INV-3' })]);
    check(a, 'IRN seen → not asked again, cleared, who and the note on the row', !asks(E.noirp, seen) && R(E.noirp, seen).conclusion === 'Cleared' && /IRN seen/.test(checkOf(R(E.noirp, seen), 'E-invoice').text) && /A Person/.test(checkOf(R(E.noirp, seen), 'E-invoice').text), JSON.stringify(R(E.noirp, seen).checks));
    check(a, 'its invoices leave the list of copies to open', !JSON.stringify(seen.toCheck ?? R(E.noirp, seen).toCheck ?? []).includes(E.noirp));
    check(a, 'only that vendor and that point is settled', asks(E.notEn, seen) && asks(E.psu, seen));
    check(a, 'asked again once ITC of 25,000 more comes under it, saying why', asks(E.noirp, run2([ans(E.noirp, 'irn_seen', { amount: 155000 })])) && !asks(E.noirp, run2([ans(E.noirp, 'irn_seen', { amount: 155001 })])) && /Asked again: the ITC in question was/.test(wordsOf(run2([ans(E.noirp, 'irn_seen', { amount: 155000 })]), E.noirp)));
    check(a, 'a noted "stands" is asked again already at 1,000 more', asks(E.noirp, run2([ans(E.noirp, 'stands', { note: 'seen', amount: 179000 })])) && !asks(E.noirp, run2([ans(E.noirp, 'stands', { note: 'seen', amount: 179500 })])));
    const wait = run2([ans(E.noirp, 'waiting', { lookAgainOn: '2026-11-28' })]);
    check(a, 'waiting → Monitor until its day', !asks(E.noirp, wait) && R(E.noirp, wait).conclusion === 'Monitor' && wait.answers[0].state === 'waiting', JSON.stringify(R(E.noirp, wait).findings));
    check(a, 'on the day it comes back', asks(E.noirp, run2([ans(E.noirp, 'waiting', { lookAgainOn: TODAY })])));
    check(a, 'an answer taken back opens the point', asks(E.noirp, run2([ans(E.noirp, 'irn_seen'), ans(E.noirp, 'withdrawn')])) && run2([ans(E.noirp, 'irn_seen'), ans(E.noirp, 'withdrawn')]).answers.length === 0);
    const last = run2([ans(E.noirp, 'irn_seen', { fy: '2024-25' })]);
    check(a, "last year's answer does not settle this year, and is shown", asks(E.noirp, last) && /In FY 2024-25: /.test(R(E.noirp, last).findings.find((f) => /^EINVOICE/.test(f.code)).detail));
    const exRec = { gstin: E.noirp, exemption: 'gta', note: null, by: 'A Person', at: '2026-11-20T06:00:00Z' };
    const ex = run2([], [exRec]);
    check(a, 'an exempt vendor recorded in another client is not asked here, and is listed', R(E.noirp, ex).einv.applicability === 'exempt' && !asks(E.noirp, ex) && /every client/.test(wordsOf(ex, E.noirp)), JSON.stringify(R(E.noirp, ex).einv));
    check(a, 'an exemption taken back elsewhere opens the point here', asks(E.noirp, run2([ans(E.noirp, 'exempt', { exemption: 'gta' })], [])));
    const out = run2([ans(E.noirp, 'itc_out', { note: 'reversed in October' })]);
    check(a, 'ITC out → settled, and the ITC cell says it is out', !asks(E.noirp, out) && /recorded as/i.test(JSON.stringify(R(E.noirp, out).cells)), JSON.stringify(R(E.noirp, out).cells));
    check(a, 'a point waiting for a Pull is never settled by an answer', res.rows.flatMap((x) => x.findings).filter((f) => f.level === 'Pull needed').every((f) => V.assessVendors({ ...input, decisions: [ans(res.rows.find((x) => x.findings.includes(f)).gstin, 'stands', { point: f.code, amount: 1e9 })], exemptions: [] }).rows.some((x) => x.findings.some((y) => y.code === f.code && y.level === 'Pull needed'))));
    check(a, 'the ways to answer: e-invoice first "IRN seen"; "exempt" only there; reasons where the ITC stands or is out', V.answersFor('EINVOICE')[0].answer === 'irn_seen' && !V.answersFor('BILLS_FOUND').some((x) => x.answer === 'exempt') && V.ANSWERS.stands.noteRequired && V.ANSWERS.itc_out.noteRequired);
    const info = { client: ein.client, fy: FY, today: TODAY, answers: { clientId: 'c1', rebuild: async () => null } };
    const at = V.vendorRiskTable(seen, info);
    const sheet = at.extraSheets.find((x) => x.name === 'Answers');
    check(a, 'the Answers sheet: one row an answer, with the note', sheet?.rows.length === 1 && sheet.rows[0].includes('INV-1 to INV-3') && sheet.rows[0].length === sheet.headers.length && !('items' in sheet), JSON.stringify(sheet));
    check(a, 'every answerable list is parallel to its sheet', Object.entries(at.vendorAnswers.items).every(([n2, xs]) => { const s2 = at.extraSheets.find((x) => x.name === n2); return s2 && xs.length === s2.rows.length && xs.every((x, i) => !x || (s2.rows[i][1] === x.gstin || s2.rows[i].includes(x.gstin))); }), JSON.stringify(Object.entries(at.vendorAnswers.items).map(([n2, xs]) => [n2, xs.length, at.extraSheets.find((x) => x.name === n2)?.rows.slice(0, 2), xs.slice(0, 2)])));
    check(a, 'no Answers sheet while there are none, and none to give without the table', !V.vendorRiskTable(er, info).extraSheets.some((x) => x.name === 'Answers') && !V.vendorRiskTable(er, { client: ein.client, fy: FY, today: TODAY }).vendorAnswers);
    check(a, 'Excel carries the answers', (await V.buildReportWorkbook(at)).worksheets.some((w) => w.name === 'Answers'));
  }
  const t = V.vendorRiskTable(er, { client: input.client, fy: FY, today: TODAY });
  const es = t.extraSheets.find((x) => x.name === 'E-Invoice Assessment');
  check(g, 'E-Invoice Assessment sheet: one row per vendor, the columns asked', es && es.rows.length === er.rows.length && ['Applicability', 'Basis', 'Liable From', 'Threshold in Force', 'IRP Enablement (checked on)', 'Exemption', 'Approaching / Next FY', 'Invoices without IRN (tax)', 'Tax on Them', 'What to Do'].every((h) => es.headers.includes(h))
    && es.rowTones.length === es.rows.length && es.notes.some((x) => /10\/2023-CT/.test(x) && /88\/2020-CT/.test(x)), JSON.stringify(es?.headers));
  check(g, 'Data coverage carries the IRP status', er.coverage.irpChecked === 3 && t.extraSheets.find((x) => x.name === 'Data coverage').rows.some((r) => r[0] === 'With IRP e-invoice status' && r[1] === 3), JSON.stringify(er.coverage));
  const wb = await V.buildReportWorkbook(t);
  check(g, 'Excel carries the E-Invoice Assessment sheet', wb.worksheets.some((w) => w.name === 'E-Invoice Assessment'), wb.worksheets.map((w) => w.name).join(', '));
  const pdf = await V.buildReportPdf(t);
  check(g, 'PDF builds', pdf.getNumberOfPages() >= 2);
}

// A lookup's or run's time prints by its date in India (19:00 UTC on 30 Nov is 1 Dec in India).
check('dates', 'dmy of a timestamp is its India date', V.dmy('2026-11-30T19:00:00Z') === '01-Dec-2026' && V.dmy('2026-11-30T10:00:00+00:00') === '30-Nov-2026' && V.dmy('2026-11-30') === '30-Nov-2026', `${V.dmy('2026-11-30T19:00:00Z')} ${V.dmy('2026-11-30T10:00:00+00:00')}`);
check('dates', 'dmyTime of a timestamp in India time', V.dmyTime('2026-11-30T19:00:00Z') === '01-Dec-2026 00:30 IST', V.dmyTime('2026-11-30T19:00:00Z'));

let group = '';
for (const r of results) {
  if (r.group !== group) { group = r.group; console.log(`\n${group}`); }
  console.log(`  ${r.ok ? 'pass' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.info.slice(0, 900)}`}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

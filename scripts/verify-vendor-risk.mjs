#!/usr/bin/env node
// Checks the Vendor GSTIN Risk Report (src/lib/vendorRisk): the GSTIN check
// character (against the app's other implementation in notice-ai), the
// structural classification, the filing table and turnover slab readers, the
// risk banding (cancelled → Critical, retrospective cancellation, composition,
// missing lookup → No Data, active filer → Low, e-invoice without IRN,
// material 2B mismatch, invalid GSTIN), the e-invoice assessment (threshold
// eras, exempt classes, IRP enablement, approaching / next FY, documents at
// risk) and the report layout.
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
      export { vendorRiskTable } from './src/utils/vendorRiskReports';
      export { parseVendorLookupSheet } from './src/lib/vendorRisk/load';
      export { lookupQueue, isMissingLookup, lookupRefusal, GSTIN_SEARCH_VERSION } from './src/lib/vendorRisk/gstinSearchPull';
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
const row = (g) => res.rows.find((r) => r.gstin === g);
const has = (g, code) => row(g)?.findings.some((f) => f.code === code);
{
  const g = 'Banding';
  check(g, 'client\'s own GSTIN is not a vendor', !res.rows.some((r) => r.gstin === input.client.gstin));
  check(g, 'cancelled (invoices before the date) → Critical, potential, conditionally eligible',
    row(G.cancelled)?.band === 'Critical' && row(G.cancelled)?.nature === 'Potential risk' && has(G.cancelled, 'CANCELLED') && !has(G.cancelled, 'CANCELLED_RETRO')
    && /conditionally eligible/i.test(row(G.cancelled).cells['ITC Eligibility Status']) && row(G.cancelled).cells['Cancellation Reason'] === 'Non-filing of returns', JSON.stringify(row(G.cancelled)?.cells));
  check(g, 'retrospective cancellation → Critical, confirmed, potentially ineligible',
    row(G.retro)?.band === 'Critical' && row(G.retro)?.nature === 'Confirmed' && has(G.retro, 'CANCELLED_RETRO') && /potentially ineligible/i.test(row(G.retro).cells['ITC Eligibility Status']), JSON.stringify(row(G.retro)?.findings));
  check(g, 'composition with tax charged → High, potential', row(G.composition)?.band === 'High' && has(G.composition, 'COMPOSITION_TAX_CHARGED') && row(G.composition).composition === 'Yes', JSON.stringify(row(G.composition)?.findings));
  check(g, 'composition without tax → not ineligible (no ITC arises), Low', row(G.compclean)?.band === 'Low' && /no itc arises/i.test(row(G.compclean).cells['ITC Eligibility Status']), JSON.stringify(row(G.compclean)?.cells['ITC Eligibility Status']));
  check(g, 'missing lookup → No Data, verification required, never non-compliant; the data gap names its reason',
    row(G.nolookup)?.band === 'No Data' && row(G.nolookup)?.nature === 'Verification required'
    && /^Not retrieved — no portal lookup run yet\. Click Pull/.test(row(G.nolookup).cells['GST Registration Status']) && row(G.nolookup).cells['ITC Risk Category'] === 'No Data / Verification Required'
    && /^Not retrieved — no portal lookup run yet/.test(row(G.nolookup).cells['Composition Scheme (Yes/No)']), JSON.stringify(row(G.nolookup)?.cells));
  check(g, 'active filer → Low, eligible', row(G.good)?.band === 'Low' && /eligible, subject/i.test(row(G.good).cells['ITC Eligibility Status']) && /Filed 12 of 12/.test(row(G.good).cells['GSTR-3B Filing Status']), JSON.stringify(row(G.good)?.cells));
  check(g, 'e-invoice liable by slab, no IRN → High, risk Yes', row(G.einv)?.band === 'High' && has(G.einv, 'EINVOICE_MISSING_IRN') && row(G.einv).einvRisk === 'Yes' && row(G.einv).einvApplicable === 'Yes' && row(G.einv).einvNotEnabled, JSON.stringify(row(G.einv)?.findings));
  check(g, 'below-threshold slab → e-invoice No, risk No', row(G.good)?.einvApplicable === 'No' && row(G.good)?.einvRisk === 'No');
  check(g, 'material open Not in 2B → High', row(G.mismatch)?.band === 'High' && has(G.mismatch, 'MISMATCH_MATERIAL'), JSON.stringify(row(G.mismatch)?.findings));
  check(g, 'suspended with invoices after the date → Critical, hold list', row(G.suspended)?.band === 'Critical' && has(G.suspended, 'SUSPENDED_INVOICES'));
  check(g, 'three months of 3B missing → High (persistent non-filing, confirmed)', row(G.nonfiler)?.band === 'High' && has(G.nonfiler, 'NON_FILING_PERSISTENT') && row(G.nonfiler)?.nature === 'Confirmed', JSON.stringify(row(G.nonfiler)?.findings));
  check(g, 'invalid GSTIN with ITC booked → Critical', row(BAD)?.band === 'Critical' && has(BAD, 'INVALID_GSTIN'), JSON.stringify(row(BAD)?.findings));
  check(g, 'every finding names its source', res.rows.every((r) => r.findings.every((f) => f.code === 'NO_LOOKUP' || (f.source && f.source !== '-'))));
  check(g, 'portal findings carry the lookup date', /GST portal Search Taxpayer \(20-Nov-2026\)/.test(row(G.cancelled).cells['Reason for ITC Risk']), row(G.cancelled).cells['Reason for ITC Risk']);
  check(g, 'Critical rows first', res.rows[0].band === 'Critical' && res.rows[res.rows.length - 1].band !== 'Critical');
  check(g, 'counts per band add up', Object.values(res.bands).reduce((a, b) => a + b, 0) === res.rows.length);

  // View missing: every vendor verification required, unless the GSTIN / 2A shows something.
  const noView = V.assessVendors({ ...input, lookups: null });
  check(g, 'lookups view missing → good vendor is No Data, not Low', noView.rows.find((r) => r.gstin === G.good).band === 'No Data');
  check(g, 'lookups view missing → a note says so', noView.notes.some((x) => /not set up/.test(x)));
  const twoACancel = V.assessVendors({ ...input, lookups: [], docs2A: [doc(G.nolookup, { source: '2A', bucket: null, supplierCancelledFrom: '2025-06-01', date: '2025-07-01' })] });
  check(g, '2A cancellation date without a lookup → Critical (potential)', twoACancel.rows.find((r) => r.gstin === G.nolookup).band === 'Critical' && twoACancel.rows.find((r) => r.gstin === G.nolookup).nature === 'Potential risk');
  const masterOnly = V.assessVendors({ ...input, master: [{ gstin: V.withCheckChar('27AAACQ3434Q1Z'), name: 'Quiet Vendor', code: 'V001' }], masterFile: { fileName: 'vendors.xlsx', uploadedAt: '2026-11-27T05:00:00Z' } });
  const mo = masterOnly.rows.find((r) => r.name === 'Quiet Vendor');
  check(g, 'vendor master only → a row flagged "No purchases seen in FY"', mo && /No purchases seen in FY/.test(mo.cells.Remarks) && mo.band === 'No Data', JSON.stringify(mo?.cells));
  const nameMis = V.assessVendors({ ...input, master: [{ gstin: G.good, name: 'Completely Different Industries', code: null }], masterFile: { fileName: 'v.csv', uploadedAt: '2026-11-27T05:00:00Z' } });
  check(g, 'name differing from the portal → Medium', nameMis.rows.find((r) => r.gstin === G.good).band === 'Medium' && nameMis.rows.find((r) => r.gstin === G.good).findings.some((f) => f.code === 'NAME_MISMATCH'));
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
  check(g, 'manual_upload: the last GSTR-3B date shown, never a non-filing finding', /^Last GSTR-3B filed 18-Nov-2026/.test(u.cells['GSTR-3B Filing Status']) && !u.findings.some((f) => /NON_FILING/.test(f.code)) && u.cells['Last Return Filing Date'] === '18-Nov-2026', JSON.stringify([u.cells['GSTR-3B Filing Status'], u.findings.map((f) => f.code)]));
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
  check(g, 'refusal: none answered, too old, new enough', /No GST Keeper browser extension/.test(V.lookupRefusal(null)) && /this one is v0\.19\.2/.test(V.lookupRefusal('0.19.2')) && V.lookupRefusal(V.GSTIN_SEARCH_VERSION) === null && V.GSTIN_SEARCH_VERSION === '0.19.3');
}

// ── 6. Layout ───────────────────────────────────────────────────────────────
{
  const g = 'Layout';
  const t = V.vendorRiskTable(res, { client: input.client, fy: FY, today: TODAY });
  check(g, '26 columns in the order asked', t.headers.length === 26 && t.headers[0] === 'Vendor Name' && t.headers[25] === 'Remarks' && t.headers[19] === 'ITC Risk Category');
  check(g, 'one row per GSTIN', t.rows.length === res.rows.length && new Set(t.rows.map((r) => r[1])).size === t.rows.length);
  check(g, 'column groups span every column', t.columnGroups.reduce((s, x) => s + x.span, 0) === 26);
  check(g, 'tones parallel to rows', t.rowTones.length === t.rows.length && t.toneColumn === 19);
  check(g, 'management summary and the three lists', t.summary?.title === 'Management summary'
    && ['Immediate action', 'Obtain clarification', 'Hold before ITC', 'Recommendations'].every((s) => t.extraSheets.some((x) => x.name === s)));
  const hold = t.extraSheets.find((x) => x.name === 'Hold before ITC');
  check(g, 'hold list phrased "pending verification"', hold.rows.length > 0 && hold.rows.every((r) => /pending verification/.test(String(r[3]))));
  check(g, 'sheet names fit Excel (≤ 31)', t.extraSheets.every((s) => s.name.length <= 31));
  const wb = await V.buildReportWorkbook(t);
  const names = wb.worksheets.map((w) => w.name);
  check(g, 'Excel: Vendors, Summary and the list sheets', ['Vendors', 'Immediate action', 'Obtain clarification', 'Hold before ITC', 'Recommendations'].every((x) => names.includes(x)) && names.some((x) => /summary/i.test(x)), names.join(', '));
  const pdf = await V.buildReportPdf(t);
  check(g, 'PDF builds', pdf.getNumberOfPages() >= 2, pdf.getNumberOfPages());
  const cov = t.extraSheets.find((x) => x.name === 'Data coverage');
  check(g, 'a Data coverage sheet: fields, months, runs', cov && cov.rows.some((r) => r[0] === 'With registration status' && r[1] === 9 && r[2] === 11) && cov.rows.some((r) => r[0] === 'GSTR-2A months pulled') && cov.rows.some((r) => /Lookup runs/.test(String(r[0]))), JSON.stringify(cov?.rows));
  check(g, 'KPIs: registration retrieved, filing data, 2A / 2B months, the latest run', ['Registration retrieved', 'Filing data', 'GSTR-2A months', 'GSTR-2B months', 'Latest lookup run'].every((k) => t.kpis.some((x) => x.label === k)));
  check(g, 'Excel carries the Data coverage sheet', names.includes('Data coverage'), names.join(', '));
  const st = V.vendorRiskTable(V.assessVendors({ ...input, now: NOW, runs: [run({ status: 'planned', heartbeatAt: null, finishedAt: null, requestedAt: '2026-11-27T09:00:00Z' })] }), { client: input.client, fy: FY, today: TODAY });
  check(g, 'a stalled run: a bad alert on the report, the header and the KPI say stalled', st.alerts.some((a) => a.tone === 'bad' && /stalled/.test(a.text)) && st.meta.some((m) => m.label === 'Latest lookup run' && /^stalled/.test(m.value))
    && st.kpis.find((k) => k.label === 'Latest lookup run').tone === 'bad', JSON.stringify(st.alerts));
  const stc = st.extraSheets.find((x) => x.name === 'Data coverage');
  check(g, 'the run is listed on the Data coverage sheet with who and the outcome', stc.rows.some((r) => /: stalled$/.test(String(r[0])) && /by Gita/.test(String(r[3]))), JSON.stringify(stc.rows.slice(-2)));
  const stPdf = await V.buildReportPdf(st);
  check(g, 'PDF builds with the coverage sheet', stPdf.getNumberOfPages() >= 2);
  check(g, 'limitations name the IRP CAPTCHA', t.extraSheets.find((x) => x.name === 'Recommendations').rows.some((r) => /CAPTCHA/.test(String(r[1]))));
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
  const er = V.assessVendors(ein);
  const R = (x) => er.rows.find((r) => r.gstin === x);
  const H = (x, code) => R(x).findings.some((f) => f.code === code);
  check(g, 'SEZ unit (portal taxpayer type) → exempt, no ITC risk', R(E.sez).einv.applicability === 'exempt' && R(E.sez).einvRisk === 'No' && !H(E.sez, 'EINVOICE_MISSING_IRN') && /^No — Exempt \(SEZ unit/.test(R(E.sez).cells['E-Invoice Applicable (Yes/No)']), JSON.stringify(R(E.sez).einv));
  check(g, "the firm's record of an exempt class (GTA) is authoritative", R(E.firm).einv.applicability === 'exempt' && /Firm record \(vendors_einv\.xlsx/.test(R(E.firm).einv.exemptionText) && !H(E.firm, 'EINVOICE_MISSING_IRN'), JSON.stringify(R(E.firm).einv.exemptionText));
  check(g, '"Bank" in the name → Verify: possibly exempt, never a clearance (still required, still at risk)', R(E.bank).einv.applicability === 'required' && H(E.bank, 'EINVOICE_EXEMPT_VERIFY') && H(E.bank, 'EINVOICE_MISSING_IRN')
    && /^Verify: possibly exempt \(Insurer, banking/.test(R(E.bank).einv.exemptionText), JSON.stringify(R(E.bank).einv.exemptionText));
  check(g, 'a PSU is not exempt (remark), required by slab', R(E.psu).einv.applicability === 'required' && /not an exempt class/.test(R(E.psu).cells.Remarks), R(E.psu).cells.Remarks);
  const ne = R(E.notEn);
  check(g, 'IRP Not enabled while slab 5–25 crore → required but not enabled (High, potential)', ne.einv.applicability === 'required' && H(E.notEn, 'EINVOICE_NOT_ENABLED') && ne.einvNotEnabled && ne.band === 'High'
    && ne.findings.find((f) => f.code === 'EINVOICE_NOT_ENABLED').nature === undefined && /^Not enabled \("Not Enabled"\) \[IRP e-invoice status check \(25-Nov-2026\)\]/.test(ne.cells['E-Invoice Enablement Status'])
    && /01-Apr-2025/.test(ne.einv.liableFromText), JSON.stringify([ne.findings, ne.einv.liableFromText]));
  const vo = R(E.vol);
  check(g, 'IRP enabled with slab 1.5–5 crore → voluntary, not required, no risk', vo.einv.applicability === 'not_required' && vo.einv.voluntary && vo.einvRisk === 'No' && /voluntary or auto-enabled/.test(vo.cells['E-Invoice Enablement Status'])
    && !vo.findings.some((f) => /EINVOICE_(MISSING|NOT_ENABLED|VERIFY)/.test(f.code)), JSON.stringify(vo.einv));
  check(g, 'approaching: purchases of FY at 84% of ₹5 crore → watch (Low)', H(E.appr, 'EINVOICE_APPROACHING') && R(E.appr).einv.watch === 'approaching' && /Approaching: purchases/.test(R(E.appr).einv.watchText), JSON.stringify(R(E.appr).einv.watchText));
  check(g, 'approaching: slab 1.5–5 crore → watch', H(E.vol, 'EINVOICE_APPROACHING') || R(G.good).einv.watch === 'approaching');
  check(g, 'next FY: purchases of FY above ₹5 crore → liable from 01-Apr-2026', H(E.next, 'EINVOICE_NEXT_FY') && R(E.next).einv.watch === 'next_fy' && /01-Apr-2026/.test(R(E.next).einv.watchText), JSON.stringify(R(E.next).findings));
  const ni = R(E.noirp);
  check(g, 'no IRP check → "Not retrieved — not checked on the IRP yet: use Pull → Check e-invoice on IRP (extension 0.19.9) …"',
    ni.cells['E-Invoice Enablement Status'].startsWith("Not retrieved — not checked on the IRP yet: use Pull → Check e-invoice on IRP (extension 0.19.9), or the lookup sheet's 'E-invoice enabled from' / 'E-invoice exemption' columns")
    && ni.findings.find((f) => f.code === 'EINVOICE_NOT_ENABLED')?.nature === 'Verification required', JSON.stringify([ni.cells['E-Invoice Enablement Status'], ni.findings]));
  const cn = R(E.cn);
  check(g, 'credit note without IRN is not an ITC risk; the invoice without IRN is', cn.einv.atRisk.length === 1 && cn.einv.atRisk[0].family === 'INV' && cn.einv.creditNotesWithoutIrn === 1 && /credit note without an IRN: not an ITC risk/.test(cn.cells.Remarks), JSON.stringify(cn.einv.atRisk));
  check(g, 'no cell is a bare "Verification required"', er.rows.every((r) => !Object.values(r.cells).some((v) => v === 'Verification required' || v === '')), JSON.stringify(er.rows.map((r) => Object.entries(r.cells).filter(([, v]) => v === 'Verification required' || v === ''))));

  // The IRP check run stalled / failed: the reason names it.
  const stalledIrp = V.assessVendors({ ...ein, now: NOW, einvRuns: [run({ id: 'e1', status: 'running', heartbeatAt: '2026-11-27T09:10:00Z', finishedAt: null, gstins: [E.noirp] })] });
  check(g, 'IRP check run stalled → the enablement reason names the run', /^Not retrieved — the IRP check run of 27-Nov-2026 stalled/.test(stalledIrp.rows.find((r) => r.gstin === E.noirp).cells['E-Invoice Enablement Status']) && stalledIrp.coverage.einvRun.shown === 'stalled',
    stalledIrp.rows.find((r) => r.gstin === E.noirp).cells['E-Invoice Enablement Status']);
  const failedIrp = V.assessVendors({ ...ein, einvErrors: [{ gstin: E.noirp, at: '2026-11-26T08:00:00Z', error: 'CAPTCHA not entered' }] });
  check(g, 'IRP check failed → "the last IRP check failed on <date>: <error>"', /^Not retrieved — the last IRP check failed on 26-Nov-2026: CAPTCHA not entered/.test(failedIrp.rows.find((r) => r.gstin === E.noirp).cells['E-Invoice Enablement Status']) && failedIrp.coverage.irpFailed === 1);
  const noView = V.assessVendors({ ...ein, einvLookups: null });
  check(g, 'vendor_einvoice_latest missing → "not set up yet" and a note', /not set up yet/.test(noView.rows.find((r) => r.gstin === E.notEn).cells['E-Invoice Enablement Status']) && noView.notes.some((x) => /vendor_einvoice_latest/.test(x)));

  // Eras through the engine: a ₹30 crore vendor by the client's own purchases of FY 2020-21.
  const V30 = V.withCheckChar('27AAACT3030T1Z');
  const era = (fy, date) => V.assessVendors({ ...input, fy, today: TODAY, docs2A: [], docs2B: [doc(V30, { date, statementPeriod: `${date.slice(5, 7)}/${date.slice(0, 4)}` })], books: [], notIn2B: [], lookups: [lookup(V30, { atoSlab: null })], priorPurchases: [{ gstin: V30, fy: '2020-21', taxable: 30e7 }] }).rows.find((r) => r.gstin === V30);
  const mar = era('2021-22', '2022-03-15');
  const apr = era('2022-23', '2022-04-10');
  check(g, 'engine: invoice of Mar 2022 from a ₹30 crore vendor needs no IRN; Apr 2022 is at risk (Notification 1/2022-CT)', mar.einv.applicability !== 'required' && !mar.findings.some((f) => f.code === 'EINVOICE_MISSING_IRN')
    && apr.einv.applicability === 'required' && apr.einv.atRisk.length === 1 && apr.findings.some((f) => f.code === 'EINVOICE_MISSING_IRN' && /1\/2022-CT/.test(f.detail)), JSON.stringify([mar.einv.applicabilityText, apr.findings]));

  // The sheet, the summary, the KPIs and the coverage rows.
  const t = V.vendorRiskTable(er, { client: input.client, fy: FY, today: TODAY });
  const es = t.extraSheets.find((x) => x.name === 'E-Invoice Assessment');
  check(g, 'E-Invoice Assessment sheet: one row per vendor, the columns asked', es && es.rows.length === er.rows.length && ['Applicability', 'Basis', 'Liable From', 'Threshold in Force', 'IRP Enablement (checked on)', 'Exemption', 'Approaching / Next FY', 'Documents without IRN (tax)', 'Tax at Risk', 'Recommended Action'].every((h) => es.headers.includes(h))
    && es.rowTones.length === es.rows.length && es.notes.some((x) => /10\/2023-CT/.test(x) && /88\/2020-CT/.test(x)), JSON.stringify(es?.headers));
  check(g, 'still 26 columns on the Vendors sheet', t.headers.length === 26);
  check(g, 'summary: exempt, not enabled, approaching, IRP not retrieved', ['E-invoice exempt class', 'E-invoice liable, not enabled on the IRP / no IRN seen', 'E-invoice: approaching the limit / liable next FY', 'E-invoice: IRP enablement not retrieved'].every((l) => er.summary.some((x) => x.label === l))
    && er.summary.find((x) => x.label === 'E-invoice exempt class').count === 2, JSON.stringify(er.summary));
  check(g, 'KPIs and Data coverage carry the IRP status', t.kpis.some((k) => k.label === 'IRP e-invoice status' && k.value === `${er.coverage.irpChecked} of ${er.coverage.vendors}`) && er.coverage.irpChecked === 3
    && t.extraSheets.find((x) => x.name === 'Data coverage').rows.some((r) => r[0] === 'With IRP e-invoice status' && r[1] === 3), JSON.stringify(er.coverage));
  const wb = await V.buildReportWorkbook(t);
  check(g, 'Excel carries the E-Invoice Assessment sheet', wb.worksheets.some((w) => w.name === 'E-Invoice Assessment'), wb.worksheets.map((w) => w.name).join(', '));
  const pdf = await V.buildReportPdf(t);
  check(g, 'PDF builds with the E-Invoice Assessment', pdf.getNumberOfPages() >= 2);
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

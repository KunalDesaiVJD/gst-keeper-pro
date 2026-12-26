#!/usr/bin/env node
// Checks the GSTR 2B Supplier Wise report's invoice-wise sheets
// (src/utils/gstr2bInvoiceSheets.ts): one sheet per 2B section that holds
// documents, one row per document with month, FY, supplier, number, date,
// value, rate, taxable value and tax heads; credit notes negative; a TOTAL; the
// multi-month merge as one list; and the Big4 workbook carrying every sheet.
//
//   node scripts/verify-gstr2b-invoice-sheets.mjs [--out dir]   (--out writes the sample .xlsx)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.GSTK_ROOT || path.resolve(here, '..');
const requireRoot = createRequire(path.join(root, 'package.json'));
const { build } = requireRoot('esbuild');
const ExcelJS = requireRoot('exceljs');
globalThis.__verifyExcelJS = ExcelJS;
const outIdx = process.argv.indexOf('--out');
const outDir = outIdx > 0 ? path.resolve(process.argv[outIdx + 1] || '.') : null;

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const stubs = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
    b.onResolve({ filter: /^exceljs$/ }, () => ({ path: 'exceljs', namespace: 'stub' }));
    b.onResolve({ filter: /^@\/assets\/.*\.png$/ }, () => ({ path: 'png', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
      contents: a.path === 'exceljs' ? 'export default globalThis.__verifyExcelJS;'
        : a.path === 'png' ? `export default ${JSON.stringify(PNG_1PX)};`
          : `const q = (t) => { const f = {}; const o = { select: () => o, eq: (k, v) => { f[k] = v; return o; }, maybeSingle: async () => ({ data: globalThis.__verifyRow(t, f), error: null }) }; return o; }; export const supabase = { from: q };`,
      loader: 'js',
    }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  },
};
const out = await build({
  stdin: {
    contents: `
      export { buildInvoiceSheets, mergeInvoiceSheets } from './src/utils/gstr2bInvoiceSheets';
      export { buildGstr2bRateWiseReport, buildGstr2bSupplierWiseReport, buildGstr2bPyInCyReport } from './src/utils/gstr2bReports';
      export { buildFiledGstr2bReport } from './src/utils/filedReturnReports';
      export { buildGstr3bVsGstr2bItcReport } from './src/utils/gstr3bReports';
      export { parseGstr2b } from './src/lib/reply/portal';
      export { docsFrom2B } from './src/lib/itcReco/sources';
      export { buildReportWorkbook } from './src/lib/reportExport/excel';
      export { mergeTables } from './src/lib/reportPeriodMerge';
    `,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stubs], logLevel: 'error',
  loader: { '.png': 'dataurl' },
});
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const results = [];
const check = (name, cond, info = '') => results.push({ name, ok: !!cond, info: cond ? '' : String(info) });

// ── Fictional 2B getdata for two months (the shape the extension stores) ────
const item = (rt, txval, inter) => ({ num: 1, rt, txval, igst: inter ? +(txval * rt / 100).toFixed(2) : 0, cgst: inter ? 0 : +(txval * rt / 200).toFixed(2), sgst: inter ? 0 : +(txval * rt / 200).toFixed(2), cess: 0 });
const inv = (inum, dt, items, more = {}) => {
  const sum = (k) => +items.reduce((a, i) => a + i[k], 0).toFixed(2);
  return { inum, typ: 'R', dt, val: +(sum('txval') + sum('igst') + sum('cgst') + sum('sgst')).toFixed(2), pos: '24', rev: 'N', itcavl: 'Y', rsn: '', txval: sum('txval'), igst: sum('igst'), cgst: sum('cgst'), sgst: sum('sgst'), cess: 0, items, ...more };
};
const aprB2B = {
  gendt: '14-05-2025', rtnprd: '042025',
  docdata: {
    b2b: [
      { ctin: '24AAPFT2812A1ZK', trdnm: 'TRUANALYST SOLUTIONS LLP', supprd: '042025', supfildt: '11-05-2025', inv: [inv('TS/001', '05-04-2025', [item(18, 21730, false)])] },
      { ctin: '06AACCG0527D1Z8', trdnm: 'GOOGLE INDIA PVT LTD', supprd: '042025', supfildt: '10-05-2025', inv: [
        inv('G-11', '30-04-2025', [item(18, 1500, true)]),
        inv('G-12', '30-04-2025', [item(5, 1000, true), item(18, 481.5, true)], { itcavl: 'N', rsn: 'P' }),
      ] },
    ],
    cdnr: [{ ctin: '24AAPFT2812A1ZK', trdnm: 'TRUANALYST SOLUTIONS LLP', supprd: '042025', supfildt: '11-05-2025', nt: [
      { ntnum: 'CN-1', typ: 'C', suptyp: 'R', dt: '20-04-2025', val: 1180, pos: '24', rev: 'N', itcavl: 'Y', txval: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0, items: [item(18, 1000, false)] },
      { ntnum: 'DN-1', typ: 'D', suptyp: 'R', dt: '22-04-2025', val: 590, pos: '24', rev: 'N', itcavl: 'Y', txval: 500, igst: 0, cgst: 45, sgst: 45, cess: 0, items: [item(18, 500, false)] },
    ] }],
    isd: [{ ctin: '24AAACE1237C3ZD', trdnm: 'EMIRATES ISD', doclist: [{ doctyp: 'ISDI', docnum: 'ISD-7', docdt: '15-04-2025', itcelg: 'Y', igst: 100, cgst: 0, sgst: 0, cess: 0 }] }],
  },
};
const mayB2B = {
  gendt: '14-06-2025', rtnprd: '052025',
  docdata: {
    b2b: [{ ctin: '24AABCE6624L1ZM', trdnm: 'ETIHAD AIRWAYS', supprd: '052025', supfildt: '11-06-2025', inv: [inv('EY-9', '03-05-2025', [item(5, 104643, false)])] }],
    b2ba: [{ ctin: '24AAPFT2812A1ZK', trdnm: 'TRUANALYST SOLUTIONS LLP', supprd: '052025', supfildt: '11-06-2025', inv: [inv('TS/001A', '05-04-2025', [item(18, 22000, false)], { oinum: 'TS/001', oidt: '05-04-2025' })] }],
  },
};

const docsApr = R.docsFrom2B(aprB2B, '04/2025').docs;
const docsMay = R.docsFrom2B(mayB2B, '05/2025').docs;
const apr = R.buildInvoiceSheets(docsApr);
const may = R.buildInvoiceSheets(docsMay);
const col = (s, h) => s.headers.indexOf(h);
const sheet = (list, name) => list.find((s) => s.name === name);

check('April: sheets B2B, CDNR, ISD in order', apr.map((s) => s.name).join(',') === 'B2B,CDNR,ISD', apr.map((s) => s.name).join(','));
const b2b = sheet(apr, 'B2B');
check('B2B: one row per invoice plus TOTAL', b2b.rows.length === 4 && b2b.rowKinds[3] === 'total', b2b.rows.length);
check('B2B headers lead like the working paper', ['Sr. No.', 'Month', 'Financial Year', 'Supplier GSTIN', 'Trade / Legal Name'].every((h, i) => b2b.headers[i] === h), b2b.headers.join('|'));
for (const h of ['Invoice No.', 'Invoice Date', 'Invoice Value', 'Rate (%)', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax'])
  check(`B2B has ${h}`, col(b2b, h) >= 0, b2b.headers.join('|'));
check('B2B: Month April, FY 2025-26', b2b.rows[0][col(b2b, 'Month')] === 'April' && b2b.rows[0][col(b2b, 'Financial Year')] === '2025-26');
check('B2B: Sr numbered 1..3', b2b.rows.slice(0, 3).map((r) => r[0]).join() === '1,2,3');
const g12 = b2b.rows.find((r) => r[col(b2b, 'Invoice No.')] === 'G-12');
check('B2B: date DD-MM-YYYY', g12[col(b2b, 'Invoice Date')] === '30-04-2025', g12[col(b2b, 'Invoice Date')]);
check('B2B: two rates shown', g12[col(b2b, 'Rate (%)')] === '5 / 18', g12[col(b2b, 'Rate (%)')]);
check('B2B: ITC not available with reason', g12[col(b2b, 'ITC Availability')] === 'Not available' && /Place of supply/.test(g12[col(b2b, 'Reason')]));
const ts = b2b.rows.find((r) => r[col(b2b, 'Invoice No.')] === 'TS/001');
check('B2B: single rate is a number', ts[col(b2b, 'Rate (%)')] === 18);
check('B2B: TOTAL taxable', b2b.rows[3][col(b2b, 'Taxable Value')] === 21730 + 1500 + 1481.5, b2b.rows[3][col(b2b, 'Taxable Value')]);
check('B2B: no IRN column when no document has one', col(b2b, 'IRN') < 0);
check('B2B: no Original columns outside amendments', col(b2b, 'Original Invoice No.') < 0);

const cdnr = sheet(apr, 'CDNR');
const cn = cdnr.rows.find((r) => r[col(cdnr, 'Note No.')] === 'CN-1');
const dn = cdnr.rows.find((r) => r[col(cdnr, 'Note No.')] === 'DN-1');
check('CDNR: credit note negative, typed', cn[col(cdnr, 'Taxable Value')] === -1000 && cn[col(cdnr, 'Document Type')] === 'Credit Note');
check('CDNR: debit note positive', dn[col(cdnr, 'Taxable Value')] === 500 && dn[col(cdnr, 'Document Type')] === 'Debit Note');
check('CDNR: TOTAL net', cdnr.rows.at(-1)[col(cdnr, 'Taxable Value')] === -500);
check('CDNR: note explains the sign', cdnr.notes.some((n) => /minus sign/.test(n)));

const isd = sheet(apr, 'ISD');
check('ISD: ISD GSTIN and document', col(isd, 'ISD GSTIN') >= 0 && isd.rows[0][col(isd, 'Document No.')] === 'ISD-7' && isd.rows[0][col(isd, 'IGST')] === 100);

const b2ba = sheet(may, 'B2BA');
check('B2BA: original invoice no. and date', b2ba.rows[0][col(b2ba, 'Original Invoice No.')] === 'TS/001' && b2ba.rows[0][col(b2ba, 'Original Invoice Date')] === '05-04-2025');

const merged = R.mergeInvoiceSheets([apr, may]);
check('merge: sheets in section order', merged.map((s) => s.name).join(',') === 'B2B,CDNR,B2BA,ISD', merged.map((s) => s.name).join(','));
const mb2b = sheet(merged, 'B2B');
check('merge: B2B one list of 4 + TOTAL, renumbered', mb2b.rows.length === 5 && mb2b.rows[3][0] === 4 && mb2b.rows[3][col(mb2b, 'Month')] === 'May');
check('merge: B2B TOTAL across months', mb2b.rows[4][col(mb2b, 'Taxable Value')] === 21730 + 1500 + 1481.5 + 104643);
check('merge: a column one month has (Reason) kept for all', col(mb2b, 'Reason') >= 0 && mb2b.rows[3][col(mb2b, 'Reason')] === '');

// ── Amendments: the 2B counts the change, not the revised value (26 Dec 2026) ─
// Two invoices of last year revised from 847,458 in all to 5,000 each, and an
// amended credit note raised from 100 to 300: cpsumm states only the changes.
const V = { ctin: '24AAAPV0001A1Z1', trdnm: 'VISTA MOTOR GARAGE', supprd: '042025', supfildt: '11-05-2025' };
const K = { ctin: '24AAAPK0002B1Z2', trdnm: 'KITE PACKAGING', supprd: '042025', supfildt: '10-05-2025' };
const amended = {
  gendt: '14-05-2025', rtnprd: '042025',
  docdata: {
    b2b: [{ ...K, inv: [inv('K-1', '05-04-2025', [item(18, 10000, false)]), inv('K-2', '06-04-2025', [item(18, 1000, false)], { itcavl: 'N', rsn: 'P' })] }],
    b2ba: [{ ...V, inv: [inv('26/24-25', '17-01-2025', [item(18, 5000, false)], { oinum: '26/24-25', oidt: '17-01-2025' }), inv('27/24-25', '20-01-2025', [item(18, 5000, false)], { oinum: '27/24-25', oidt: '20-01-2025' })] }],
    cdnra: [{ ...K, nt: [{ ntnum: 'CN-5', typ: 'C', suptyp: 'R', dt: '10-04-2025', ontnum: 'CN-5', ontdt: '10-04-2025', val: 354, rev: 'N', itcavl: 'Y', txval: 300, igst: 0, cgst: 27, sgst: 27, cess: 0 }] }],
  },
  cpsumm: {
    b2b: [{ ...K, txval: 11000, igst: 0, cgst: 990, sgst: 990, cess: 0, ttldocs: 2 }],
    b2ba: [{ ...V, txval: -837458, igst: 0, cgst: -75371.22, sgst: -75371.22, cess: 0, ttldocs: 2 }],
    cdnra: [{ ...K, nttyp: 'C', txval: 200, igst: 0, cgst: 18, sgst: 18, cess: 0, ttldocs: 1 }],
  },
  itcsumm: { itcavl: { nonrevsup: { igst: 0, cgst: 900 - 75371.22, sgst: 900 - 75371.22, cess: 0 }, othersup: { igst: 0, cgst: 18, sgst: 18, cess: 0 } } },
};
const NET = 900 - 75371.22 - 18;
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.011;
const g3 = { itc_elg: { itc_avl: [{ ty: 'OTH', iamt: 0, camt: 900, samt: 900 }] } };
const rowsFor = { GSTR2B: amended, GSTR3B: g3 };
globalThis.__verifyRow = (t, f) => (t === 'clients' ? { id: 'c', name: 'Fictional Logistics', gstin: '24ABCDE1234F1Z5' } : { status: 'Generated', summary: rowsFor[f.return_type] });
const cell = (tb, r, h) => r[tb.headers.indexOf(h)];
{
  const st = R.docsFrom2B(amended, '04/2025');
  check('amendments: documents unchanged, one offset a group', st.docs.length === 5 && st.offsets.length === 2 && st.docs.every((d) => !d.offsetOf));
  const [sup, rate, py, filed, vs] = await Promise.all([
    R.buildGstr2bSupplierWiseReport('c', '04/2025'), R.buildGstr2bRateWiseReport('c', '04/2025'), R.buildGstr2bPyInCyReport('c', '04/2025'),
    R.buildFiledGstr2bReport('c', '04/2025'), R.buildGstr3bVsGstr2bItcReport('c', '04/2025')]);
  const a = sup.extraSheets.find((x) => x.name === 'B2BA');
  const t = a.rows.at(-1);
  check('B2BA sheet: total is the portal\'s change', cell(a, t, 'Taxable Value') === -837458 && cell(a, t, 'CGST') === -75371.22 && cell(a, t, 'Invoice No.') === '2 documents', JSON.stringify(t));
  const off = a.rows[2];
  check('B2BA sheet: offset row takes off 847,458, unnumbered', off[0] === '' && cell(a, off, 'Invoice No.') === 'Less: as first reported' && cell(a, off, 'Taxable Value') === -847458 && cell(a, off, 'Original Invoice No.') === '26/24-25, 27/24-25', JSON.stringify(off));
  const c = sup.extraSheets.find((x) => x.name === 'CDNRA');
  check('CDNRA sheet: a credit note raised by 200 nets to -200', cell(c, c.rows.at(-1), 'Taxable Value') === -200 && cell(c, c.rows.at(-1), 'CGST') === -18, JSON.stringify(c.rows));
  const again = R.mergeInvoiceSheets([sup.extraSheets, may]).find((x) => x.name === 'B2BA');
  check('merge: the offset row stays unnumbered, 3 documents', cell(again, again.rows.at(-1), 'Invoice No.') === '3 documents' && again.rows.filter((r) => r[0] === '').length === 2 && again.rows[3][0] === 3, JSON.stringify(again.rows.map((r) => r[0])));
  const vista = sup.rows.find((r) => r[2] === V.ctin);
  check('Supplier Wise: the supplier shows -8,37,458, 2 documents', cell(sup, vista, 'Taxable Value') === -837458 && cell(sup, vista, 'Tax: Amendments') === -150742.44 && cell(sup, vista, 'Document Count') === 2, JSON.stringify(vista));
  check('Supplier Wise: agrees with the 2B\'s own summary', /summary: agrees/.test(sup.subtitle), sup.subtitle);
  check('Rate Wise: net at 18%', rate.rows.length === 2 && rate.rows[0][0] === '18%' && near(rate.rows[0][1], 11000 - 837458 - 200), JSON.stringify(rate.rows));
  check('P.Y in C.Y: the two invoices, the offset and the total', py.rows.length === 4 && cell(py, py.rows[3], 'Taxable Value') === -837458 && cell(py, py.rows[3], 'Total Tax') === -150742.44, JSON.stringify(py.rows));
  check('Document-Level: every section, total as the 2B counts', filed.rows.length === 8 && near(cell(filed, filed.rows[7], 'CGST'), NET + 90) && cell(filed, filed.rows[1], 'ITC Available') === 'No' && /summary: agrees/.test(filed.subtitle), JSON.stringify(filed.rows));
  check('3B vs 2B ITC: the unreversed amendment is the variance', near(vs.rows[1][1], NET) && near(vs.rows[1][3], 900 - NET), JSON.stringify(vs.rows));
  const am = R.parseGstr2b(amended).amendments;
  check('reply working: amendments at the change', am.count === 3 && near(am.tax.cgst, -75371.22 - 18), JSON.stringify(am));
  const { cpsumm: _, ...bare } = amended;
  check('no supplier summary in the pull: no offset is made up', R.docsFrom2B(bare, '04/2025').offsets.length === 0);
  rowsFor.GSTR2B = { ...amended, itcsumm: { itcavl: { nonrevsup: { igst: 0, cgst: 1, sgst: 1, cess: 0 } } } };
  check('a summary that disagrees is said to differ', /summary: differs/.test((await R.buildGstr2bSupplierWiseReport('c', '04/2025')).subtitle));
}

// ── The workbook: supplier summary first, then every sheet ─────────────────
const base = (period, sheets) => ({
  title: 'GSTR 2B Supplier Wise Report',
  subtitle: `Client: Fictional Fabrics Pvt Ltd   |   GSTIN: 24ABCDE1234F1Z5   |   Period: ${period}`,
  headers: ['Sr No.', 'Supplier Name', 'Supplier GSTIN', 'Document Count', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Total Tax'],
  rows: [[1, 'X', '24X', 1, 100, 0, 9, 9, 18], ['', 'TOTAL', '', 1, 100, 0, 9, 9, 18]],
  sheetName: 'Supplier Wise', extraSheets: sheets, fileNameBase: 'GSTR2B_Supplier_Wise_test', columnWidths: [6, 30, 20, 12, 16, 14, 14, 14, 14],
});
const table = {
  ...R.mergeTables([base('Apr 2025', apr), base('May 2025', may)].map((t) => ({ ...t, extraSheets: undefined })), ['04/2025', '05/2025']),
  extraSheets: merged,
};
const wb = await R.buildReportWorkbook(table, { now: new Date(Date.UTC(2025, 5, 20, 8, 0)) });
const names = wb.worksheets.map((w) => w.name);
check('workbook: Supplier Wise then B2B, CDNR, B2BA, ISD', names.slice(0, 5).join(',') === 'Supplier Wise,B2B,CDNR,B2BA,ISD', names.join(','));
if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'GSTR2B_Supplier_Wise_sample.xlsx');
  fs.writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
  console.log('wrote', file);
}

let failed = 0;
for (const r of results) { if (!r.ok) failed++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  (${r.info})`}`); }
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

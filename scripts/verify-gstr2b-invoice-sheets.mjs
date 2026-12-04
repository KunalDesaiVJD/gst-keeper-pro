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
          : 'export const supabase = {};',
      loader: 'js',
    }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  },
};
const out = await build({
  stdin: {
    contents: `
      export { buildInvoiceSheets, mergeInvoiceSheets } from './src/utils/gstr2bInvoiceSheets';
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

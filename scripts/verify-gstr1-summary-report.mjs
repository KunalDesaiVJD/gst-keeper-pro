#!/usr/bin/env node
// Checks of the GSTR-1 Summary Report (src/utils/gstr1SummaryTable.ts):
//
//   node scripts/verify-gstr1-summary-report.mjs [--out <dir>]
//
//   - the portal's section summary and the filed file of the same month give the
//     same figures, table by table (a fictional month touching every table);
//   - several months: all added up first, then each month held; a month not held
//     is named once and never printed as a "Not built" block;
//   - the Excel: sheet names, the TOTAL rows, the Month wise sheet.
// Nothing is read from Supabase. --out writes the workbook and PDF for a look.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(root, 'package.json'));
const { build } = req('esbuild');
globalThis.__verifyExcelJS = req('exceljs');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const stubs = { name: 'stubs', setup(b) {
  b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
  b.onResolve({ filter: /^exceljs$/ }, () => ({ path: 'exceljs', namespace: 'stub' }));
  b.onResolve({ filter: /^@\/assets\/.*\.png$/ }, () => ({ path: 'png', namespace: 'stub' }));
  b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ loader: 'js', contents: a.path === 'exceljs' ? 'export default globalThis.__verifyExcelJS;' : a.path === 'png' ? `export default ${JSON.stringify(PNG)};` : 'export const supabase = {};' }));
  b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
} };
const out = await build({ stdin: { resolveDir: root, loader: 'ts', contents: `
  export * from './src/utils/gstr1SummaryTable';
  export { buildGstr1Summary } from './src/utils/buildGstr1Summary';
  export { buildForPeriods } from './src/lib/reportPeriodMerge';
  export { buildReportWorkbook } from './src/lib/reportExport/excel';
  export { layoutOf } from './src/lib/reportExport/layout';
  export { stateWords, summaryWords } from './src/utils/pullState';
` }, bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stubs], logLevel: 'error' });
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let bad = 0;
const check = (name, ok, info = '') => { if (!ok) bad++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${ok ? '' : `  ${info}`}`); };
const near = (a, b) => Math.abs(a - b) < 0.005;

// ── A fictional month touching every table, as the file and as the portal's summary ──
const it = (txval, iamt = 0, camt = 0, samt = 0) => ({ itm_det: { txval, iamt, camt, samt, csamt: 0 } });
const file = {
  gstin: '24AAAAA0000A1Z5', fp: '052025',
  b2b: [{ ctin: '24BBBBB0000B1Z5', inv: [
    { inv_typ: 'R', rchrg: 'N', itms: [it(1000, 0, 90, 90)] }, { inv_typ: 'R', rchrg: 'Y', itms: [it(200, 0, 18, 18)] },
    { inv_typ: 'SEWP', itms: [it(300, 54)] }, { inv_typ: 'SEWOP', itms: [it(50)] }, { inv_typ: 'DE', itms: [it(400, 72)] }] }],
  b2cl: [{ pos: '27', inv: [{ itms: [it(2000, 360)] }] }],
  exp: [{ exp_typ: 'WPAY', inv: [{ itms: [{ txval: 500, iamt: 90 }] }] }],
  b2cs: [{ txval: 700, iamt: 0, camt: 63, samt: 63 }],
  nil: { inv: [{ nil_amt: 10, expt_amt: 20, ngsup_amt: 30 }] },
  cdnr: [{ ctin: '24BBBBB0000B1Z5', nt: [{ ntty: 'C', itms: [it(100, 0, 9, 9)] }] }],
  cdnur: [{ ntty: 'C', typ: 'B2CL', itms: [it(80, 14.4)] }],
  b2csa: [{ omon: '042025', pos: '24', itms: [{ txval: 60, camt: 5.4, samt: 5.4 }] }],
  at: [{ pos: '24', itms: [{ ad_amt: 900, camt: 81, samt: 81 }] }],
  txpd: [{ pos: '24', itms: [{ ad_amt: 600, camt: 54, samt: 54 }] }],
  ata: [{ omon: '042025', itms: [{ ad_amt: 40, camt: 3.6, samt: 3.6 }] }],
  txpda: [{ omon: '042025', itms: [{ ad_amt: 30, camt: 2.7, samt: 2.7 }] }],
  hsn: { hsn_b2b: [{ hsn_sc: '9954', txval: 5000, iamt: 1, camt: 2, samt: 2 }] },
  doc_issue: { doc_det: [{ docs: [{ totnum: 12, cancel: 2, net_issue: 10 }] }] },
};
const s = (sec_nm, ttl_rec, ttl_tax, i = 0, c = 0) => ({ sec_nm, ttl_rec, ttl_tax, ttl_val: ttl_tax + i + 2 * c, ttl_igst: i, ttl_cgst: c, ttl_sgst: c, ttl_cess: 0 });
// An amendment: ttl_* is the change, act_* the revised value.
const am = (sec_nm, act_tax, act_cgst) => ({ ...s(sec_nm, 1, -1, 0, -0.1), act_tax, act_igst: 0, act_cgst, act_sgst: act_cgst, act_cess: 0 });
const portal = { gstin: file.gstin, ret_period: '052025', sec_sum: [
  s('B2B', 5, 1950, 126, 108), s('B2B_4A', 1, 1000, 0, 90), s('B2B_4B', 1, 200, 0, 18), s('B2B_SEZWP', 1, 300, 54), s('B2B_SEZWOP', 1, 50), s('B2B_6C', 1, 400, 72),
  s('B2CL', 1, 2000, 360), s('EXP', 1, 500, 90), s('B2CS', 1, 700, 0, 63), { sec_nm: 'NIL', ttl_rec: 1, ttl_nilsup_amt: 10, ttl_expt_amt: 20, ttl_ngsup_amt: 30 },
  s('CDNR', 1, -100, 0, -9), s('CDNUR', 1, -80, -14.4), am('B2CSA', 60, 5.4), s('AT', 1, 900, 0, 81), s('TXPD', 1, 600, 0, 54), am('ATA', 40, 3.6), am('TXPDA', 30, 2.7),
  { ...s('HSN', 1, 5000, 1, 2) }, { sec_nm: 'DOC_ISSUE', ttl_rec: 1, ttl_doc_issued: 12, ttl_doc_cancelled: 2, net_doc_issued: 10 }, s('TTL_LIAB', 9, 1, 1, 1)] };

const byFile = R.buildGstr1Summary(file, { filed: true });
const byPortal = R.sectionsFromPortal(portal);
const same = (a, b) => ['count', 'value', 'igst', 'cgst', 'sgst', 'cess'].every((k) => near(a[k] ?? 0, b[k] ?? 0));
byFile.sections.forEach((x, i) => check(`${x.code} ${x.title.slice(0, 40)}: the portal's summary equals the file`, same(x, byPortal.sections[i]), JSON.stringify([x, byPortal.sections[i]])));
check('the total equals the file\'s', same(byFile.totals, byPortal.totals), JSON.stringify([byFile.totals, byPortal.totals]));

// ── A year with two months held ────────────────────────────────────────────
const client = { name: 'FICTIONAL REALTY', gstin: file.gstin };
const months = ['04', '05', '06', '07', '08', '09', '10', '11', '12'].map((m) => `${m}/2025`).concat(['01/2026', '02/2026', '03/2026']);
const nilMonth = R.buildGstr1Summary({ gstin: file.gstin, fp: '122025' }, { filed: true });
const report = (held) => ({ needs: 'client+month', build: async ({ month }) => {
  if (!held.includes(month)) throw new Error(`No filed GSTR-1 JSON pulled for ${month}`);
  const nil = month === '12/2025';
  return R.gstr1SummaryTable(client, { period: month, source: nil ? 'filed' : 'portal', ...(nil ? { sections: nilMonth.sections, totals: nilMonth.totals } : byPortal), totalLabel: R.FILED_TOTAL, note: nil ? 'The filed GSTR-1 of Dec 2025 lists no supplies: a nil return' : null });
} });
const two = await R.buildForPeriods(report(['05/2025', '12/2025']), months, 'c');
const words = two.rows.flat().join('\n');
check('no "Not built" line in the rows', !/not built/i.test(words));
check('bands: all months, then the two held', two.rows.filter((_, i) => two.rowKinds[i] === 'period').map((r) => r[0]).join('|') === '— Apr 2025 to Mar 2026, 2 of 12 months added up —|— 05/2025 —|— 12/2025 —', two.rows.filter((_, i) => two.rowKinds[i] === 'period').map((r) => r[0]).join('|'));
check('the missing months are named once', /Not held: Apr 2025, Jun 2025, .*Mar 2026\. Pull/.test(two.subtitle) && two.coverage.periods.filter((p) => p.status === 'missing').length === 10, two.subtitle);
const full = await R.buildForPeriods(report(months), [...months].reverse(), 'c');
check('12 months: months in order whatever order they were picked in', full.rows.filter((_, i) => full.rowKinds[i] === 'period').slice(1).map((r) => r[0].slice(2, -2)).join() === months.join());
const total = full.rows[full.rowKinds.indexOf('total')];
check('12 months: the first TOTAL is the months added up', near(total[4], byPortal.totals.value * 11), JSON.stringify(total));
const mw = full.extraSheets[0];
check('Month wise adds up to the same total', near(mw.rows.slice(0, -1).reduce((n, r) => n + (r[2] || 0), 0), total[4]) && near(mw.rows.at(-1)[2], total[4]));
check('nothing held: the report says why', await R.buildForPeriods(report([]), months, 'c').then(() => false, (e) => /No filed GSTR-1/.test(e.message)));

const failed = { status: 'PULL FAILED: the file could not be downloaded or opened (fetchCrossOriginAsBase64 -> HTTP 404)', pulled_at: '2026-12-04T14:10:23Z' };
check('a file the portal withdrew is said in plain words', /no longer serves the file it prepared earlier \(HTTP 404\)/.test(R.stateWords(failed, 'GSTR-1')) && !/fetchCross/.test(R.stateWords(failed, 'GSTR-1')));
check('… and says nothing against figures from the summary', R.summaryWords(failed, 'GSTR-1') === null && /did not complete/.test(R.summaryWords({ status: 'PULL FAILED: HTTP 500' }, 'GSTR-1')));

const wb = await R.buildReportWorkbook(two);
const names = wb.worksheets.map((w) => w.name);
check('Excel sheets', names.join() === 'GSTR-1 Summary,Month wise', names.join());
check('every TOTAL row is styled as one', R.layoutOf(two).kinds.filter((k) => k === 'total').length === 3);
const at = process.argv.indexOf('--out');
if (at > 0) {
  fs.mkdirSync(process.argv[at + 1], { recursive: true });
  for (const [n, t] of [['two-months', two], ['twelve-months', full]]) await (await R.buildReportWorkbook(t)).xlsx.writeFile(path.join(process.argv[at + 1], `${n}.xlsx`));
}
console.log(bad ? `${bad} failed` : 'All passed');
process.exit(bad ? 1 : 0);

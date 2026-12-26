#!/usr/bin/env node
// Checks the four reports of extension 0.21.13's new pulls (src/utils/newPortalReports.ts):
// IMS, TDS / TCS credit, Liability Register Part II and blocked credit. Fictional records.
//
//   node scripts/verify-new-portal-reports.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.GSTK_ROOT || path.resolve(here, '..');
const requireRoot = createRequire(path.join(root, 'package.json'));
const { build } = requireRoot('esbuild');
const ExcelJS = requireRoot('exceljs');
globalThis.__verifyExcelJS = ExcelJS;
globalThis.__db = { clients: [{ id: 'c1', name: 'ALPHA', gstin: '27AAAAA0000A1Z5' }], gst_filed_returns: [] };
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
          : `const db = globalThis.__db;
            export const supabase = { from: (t) => { let rows = [...(db[t] || [])]; let one = false;
              const o = { select: () => o, eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return o; }, in: (k, v) => { rows = rows.filter((r) => v.includes(r[k])); return o; },
                order: (k, x) => { rows.sort((a, b) => String(a[k]).localeCompare(String(b[k])) * (x && x.ascending === false ? -1 : 1)); return o; }, limit: (n) => { rows = rows.slice(0, n); return o; },
                maybeSingle: () => { one = true; return o; }, then: (f, g) => Promise.resolve({ data: one ? rows[0] || null : rows, error: null }).then(f, g) };
              return o; } };`,
      loader: 'js',
    }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  },
};
const out = await build({
  stdin: {
    contents: `
      export * from './src/utils/newPortalReports';
      export { forcedPlan, loadPullCoverage, reportSources } from './src/lib/pullCoverage';
      export { buildReportWorkbook } from './src/lib/reportExport/excel';
    `,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stubs], logLevel: 'error', loader: { '.png': 'dataurl' },
});
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
let failed = 0;
const check = (name, cond, info) => { console.log(`${cond ? '  ok  ' : '  FAIL'} ${name}`); if (!cond) { failed += 1; console.log('       ', JSON.stringify(info)); } };
const err = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
const G = '27AAAAA0000A1Z5';
const put = (return_type, period_month, status, summary, at) => __db.gst_filed_returns.push({ id: String(Math.random()), client_id: 'c1', return_type, period_month, status, summary, pulled_at: /^PULL FAILED/.test(status) && !summary ? null : at, updated_at: at });
const meta = (x = {}) => ({ complete: true, short: [], counts: {}, noRecords: false, source: 'json', range: null, asOn: '2026-12-20T06:00:00Z', ...x });
const last = (t) => t.rows[t.rows.length - 1];

check('nothing held: says Pull, and that the pull is not confirmed live', /not pulled for ALPHA.*Click Pull.*no live pull/s.test(await err(R.buildImsReport('c1'))));
let plan = await R.planNewPortalPull('IMS')({ clientId: 'c1', periods: [], extVersion: '0.21.12' });
check('an older extension is refused, with the reason', !plan.jobs.length && /0\.21\.13/.test(plan.blocked), plan);
check('Re-pull all is refused there too', /0\.21\.13/.test(R.forcedPlan({ pull: { mode: 'tdstcs_pull' } }, { clients: [{ id: 'c1' }], sources: ['tdstcs'] }, ['06/2026'], '0.21.12').blocked));
plan = await R.planNewPortalPull('IMS')({ clientId: 'c1', periods: [], extVersion: '0.21.13' });
check('IMS: one job, marked not confirmed', plan.jobs.length === 1 && plan.jobs[0].mode === 'ims_pull' && plan.jobs[0].periods.length === 1 && /not confirmed/.test(plan.note), plan);
plan = await R.planNewPortalPull('LIABILITY_REG_2')({ clientId: 'c1', periods: ['04/2025', '05/2025', '04/2026'], extVersion: '0.22.0' });
check('a year register: one period per FY', plan.jobs[0].periods.length === 2, plan);

put('IMS', '11/2026', 'Pulled', { rows: [], _meta: meta({ noRecords: true }) }, '2026-11-20T06:00:00Z');
put('IMS', '12/2026', 'Pulled', { rows: [
  { section: 'b2b', gstin: G, name: 'BETA', docNo: '1', action: 'Accepted', taxable: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, value: 1180 },
  { section: 'cn', gstin: G, name: 'BETA', docNo: 'CN1', action: 'Pending', taxable: 100, igst: 18, cgst: 0, sgst: 0, cess: 0, value: null },
  { section: 'b2b', gstin: G, name: 'BETA', docNo: '2', action: '', taxable: 50, igst: 9, cgst: 0, sgst: 0, cess: 0, value: 59 }], _meta: meta() }, '2026-12-20T06:00:00Z');
const ims = await R.buildImsReport('c1');
check('IMS: the latest list; a credit note negative in rows, total and summary', ims.rows[1][8] === -100 && last(ims)[8] === 950 && last(ims)[9] === 171 && ims.summary.rows.find((r) => r[0] === 'Credit notes')[7] === -18, [ims.rows, ims.summary.rows]);
check('IMS: a status not read is said, never taken as no action', ims.rows[2][7] === 'Not read' && ims.kpis[1].value === 0, ims.kpis);
check('confirmed once a pull brought records', !(await R.planNewPortalPull('IMS')({ clientId: 'c1', periods: [], extVersion: '0.21.13' })).note);
put('IMS', '01/2027', 'PULL FAILED: the menu showed no link', null, '2027-01-02T06:00:00Z');
check('a later failure is said, the earlier list kept', /last Pull failed \(the menu showed no link\)/.test((await R.buildImsReport('c1')).subtitle));
let cov = await R.loadPullCoverage({ key: 'ims-inward', needs: 'client', pull: { mode: 'ims_pull' } }, { clientId: 'c1', periods: ['12/2026'] });
check('IMS coverage: the good reading, with its time', JSON.stringify(cov).includes('2026-12-20T06:00:00Z'), cov);

put('TDS_TCS_CREDIT', '06/2026', 'PARTLY READ: tcs: opened, no record understood', { rows: [
  { section: 'tds', gstin: G, action: 'Accepted', taxable: 5000, igst: 0, cgst: 50, sgst: 50 }, { section: 'tdsa', gstin: G, action: '', taxable: 6000, igst: 0, cgst: 60, sgst: 60 }], _meta: meta({ complete: false, short: ['tcs: opened, no record understood'] }) }, '2026-12-20T06:00:00Z');
const tds = await R.buildTdsTcsCreditReport('c1', '06/2026');
check('TDS / TCS: incomplete said, an amendment never added to its original', /INCOMPLETE/.test(tds.subtitle) && tds.kpis[0].value === 100 && tds.rows.length === 2, [tds.subtitle, tds.kpis]);
plan = await R.planNewPortalPull('TDS_TCS_CREDIT')({ clientId: 'c1', periods: ['06/2026'], extVersion: '0.21.13' });
check('a month partly read is fetched again', plan.jobs[0].periods[0] === '06/2026' && !/already pulled/.test(plan.note), plan);
cov = await R.loadPullCoverage({ key: 'tds-tcs-credit', needs: 'client+month', pull: { mode: 'tdstcs_pull', needsMonth: true } }, { clientId: 'c1', periods: ['06/2026'] });
check('its coverage reads partial', JSON.stringify(cov).includes('"partial"'), cov);

put('LIABILITY_REG_2', '03/2026', 'Pulled', { rows: [
  { date: '01/05/2025', demandId: 'D1', refNo: 'R1', desc: 'Demand', side: 'Dr', igst: 0, cgst: 100, sgst: 100, cess: 0, interest: 20, penalty: 10, balance: 230 },
  { date: '01/06/2025', demandId: 'D1', refNo: 'R2', desc: 'Paid', side: 'Cr', igst: 0, cgst: 100, sgst: 100, cess: 0, interest: 20, penalty: 10, balance: 0 }], _meta: meta({ range: { from: '01/04/2025', to: '31/03/2026' } }) }, '2026-12-20T06:00:00Z');
const liab = await R.buildLiabilityPart2Report('c1', '07/2025');
check('Part II: by demand, raised and paid with interest and penalty', liab.summary.rows[0][2] === 230 && liab.summary.rows[0][3] === 230 && liab.rows.length === 2, liab.summary.rows);
put('BLOCKED_CREDIT', '03/2026', 'Pulled (the portal shows no records)', { rows: [], _meta: meta({ noRecords: true }) }, '2026-12-20T06:00:00Z');
const blk = await R.buildBlockedCreditReport('c1', '07/2025');
check('Blocked credit: none, in the portal\'s words', !blk.rows.length && /shows no records/.test(blk.subtitle), blk.subtitle);
for (const [n, t] of Object.entries({ ims, tds, liab, blk })) {
  const e = await err((async () => { const wb = await R.buildReportWorkbook(t); await (wb.workbook ?? wb).xlsx.writeBuffer(); })());
  check(`${n}: every row as wide as the headers; the working paper builds`, !e && t.rows.every((r) => r.length === t.headers.length) && t.columnWidths.length === t.headers.length && t.summary.rows.every((r) => r.length === t.summary.headers.length), e);
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

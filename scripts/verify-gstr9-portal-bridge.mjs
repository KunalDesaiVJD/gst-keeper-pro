#!/usr/bin/env node
// Portal bridge (src/lib/gstr9/portalBridge.ts, §18 of docs/GSTR9_9C_WORKINGS.md): the system-computed
// GSTR-9 against the pulled GSTR-1 / GSTR-1A and the as-filed 3B, and the hints it gives each tab.
// Fixture: FY 2025-26, exports of Nov 2025 shown with IGST in GSTR-1 (4C) but under LUT in 3B;
// a GSTR-1A filed for Dec 2025 after the calc was pulled; a credit note of FY 2025-26 issued in
// May 2026; an amendment in Jun 2025 of a Mar 2025 invoice.
//
//   node scripts/verify-gstr9-portal-bridge.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({ entryPoints: [path.join(root, 'src/lib/gstr9/portalBridge.ts')], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@': path.join(root, 'src') } });
const B = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let failed = 0;
const eq = (label, got, want) => { const ok = Math.abs(got - want) < 0.011; if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`); };
const is = (label, got) => { if (!got) failed += 1; console.log(`${got ? 'ok  ' : 'FAIL'} ${label}`); };

const z = { t: 0, i: 0, c: 0, s: 0, x: 0 };
const fy = '2025-26';
const periods = B.periodsOfFy(fy);
eq('12 periods, Apr first', periods.length, 12); is('Apr 2025 first', periods[0] === '04/2025' && periods[11] === '03/2026');
is('next FY amend periods Apr..Nov 2026', B.nextFyAmendPeriods(fy).join() === '04/2026,05/2026,06/2026,07/2026,08/2026,09/2026,10/2026,11/2026');
is('fyOfDate 15-03-2025', B.fyOfDate('15-03-2025') === '2024-25');
is('fyOfDate 012026', B.fyOfDate('012026') === '2025-26');

// Each month: one B2B invoice 100,000 at 18% (CGST/SGST 9,000 each).
const b2b = (amt) => [{ ctin: '27AAAAA0000A1Z5', inv: [{ inum: 'X', idt: '10-05-2025', inv_typ: 'R', rchrg: 'N', itms: [{ num: 1, itm_det: { rt: 18, txval: amt, iamt: 0, camt: amt * 0.09, samt: amt * 0.09, csamt: 0 } }] }] }];
const month = (p, extra = {}) => ({ period: p, json: { gstin: 'X', fp: p.replace('/', ''), b2b: b2b(100000), ...extra }, filedDate: '2026-01-10', arn: 'A', status: 'Filed', pulledAt: '2026-01-20' });
const g1 = periods.map((p) => {
  if (p === '11/2025') return month(p, { exp: [{ exp_typ: 'WPAY', inv: [{ inum: 'E1', idt: '05-11-2025', itms: [{ rt: 18, txval: 500000, iamt: 90000, csamt: 0 }] }] }] });
  if (p === '06/2025') return month(p, { b2ba: [{ ctin: '27AAAAA0000A1Z5', inv: [{ oinum: 'O1', oidt: '15-03-2025', inum: 'O1', idt: '15-03-2025', itms: [{ itm_det: { txval: 1000, camt: 90, samt: 90 } }] }] }] });
  return month(p);
});
// GSTR-1A for Dec 2025: one more B2B invoice of 50,000, filed after the calc was pulled.
const g1a = [{ period: '12/2025', json: { b2b: b2b(50000), _gstk: { source: 'sections', complete: true, sections: {} } }, filedDate: '2026-02-01', arn: 'AA', status: 'Filed', pulledAt: '2026-02-02' },
  { period: '01/2026', json: null, filedDate: '2026-02-05', arn: 'AB', status: 'Filed', pulledAt: null }];
// Next FY: a credit note in May 2026 against a Feb 2026 invoice.
const g1Next = [{ period: '05/2026', json: { cdnr: [{ ctin: 'Y', nt: [{ ntty: 'C', nt_num: 'C1', nt_dt: '10-05-2026', oinum: 'I9', oidt: '10-02-2026', itms: [{ itm_det: { txval: 2000, camt: 180, samt: 180 } }] }] }] }, filedDate: '2026-06-10', arn: 'N', status: 'Filed', pulledAt: '2026-06-11' }];

// 3B: 18,000 tax every month; Nov carries no IGST on the exports (LUT).
const FYM = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const months = Object.fromEntries(FYM.map((m) => [m, { outTax: { i: 0, c: 9000 + (m === 'dec' ? 4500 : 0), s: 9000 + (m === 'dec' ? 4500 : 0), x: 0 }, itcExclRcm: { i: 0, c: 0, s: 0, x: 0 }, rcm: { t: 1000, i: 0, c: 90, s: 90, x: 0 }, itc4a5: { ...z }, itc4b1: { ...z }, itc4b2: { ...z }, itc4d: { ...z }, itc4aTotal: { ...z }, itc4dReclaim: m === 'aug' ? { i: 0, c: 500, s: 500, x: 0 } : undefined }]));

// Calc pulled 20 Jan 2026: B2B 12 lakh (GSTR-1A not in), exports 5 lakh in 4C, 4G 12,000.
const table4 = Object.fromEntries(['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'rchrg', 'ecom', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'].map((k) => [k, { ...z }]));
table4.b2b = { t: 1200000, i: 0, c: 108000, s: 108000, x: 0 };
table4.exp = { t: 500000, i: 90000, c: 0, s: 0, x: 0 };
table4.rchrg = { t: 12000, i: 0, c: 1080, s: 1080, x: 0 };
const table5 = Object.fromEntries(['zero_rtd', 'sez', 'rchrg', 'ecom_14', 'exmt', 'nil', 'non_gst', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'].map((k) => [k, 0]));
const calc = { table4, table5, t6A: { ...z }, t6G: { ...z }, t8A: { ...z }, table9: {} };

const r = B.buildPortalBridge({ financialYear: fy, calc, calcAt: '2026-01-20T10:00:00Z', g1, g1a, g1Next, months });
const row = (k) => r.rows.find((x) => x.key === k);
const has = (id) => r.findings.some((f) => f.id === id);

eq('GSTR-1 held 12', r.g1Held.length, 12);
eq('4B GSTR-1 sum', row('t4.b2b').g1.t, 1200000);
eq('4B GSTR-1A', row('t4.b2b').g1a.t, 50000);
eq('4B diff = −GSTR-1A not in calc', row('t4.b2b').diff.t, -50000);
is('4B cause names the GSTR-1A', /GSTR-1A is not in/.test(row('t4.b2b').cause || ''));
eq('4C GSTR-1 export with payment', row('t4.exp').g1.t, 500000);
eq('4C diff nil', row('t4.exp').diff.t, 0);
eq('4G diff vs 3B 3.1(d)', row('t4.rchrg').diff.t, 0);
is('4K not compared', !!row('t4.amd_pos').notCompared);

const nov = r.months.find((m) => m.period === '11/2025');
eq('Nov 3B − GSTR-1 IGST', nov.diff.i, -90000);
is('Nov cause names exports', /exports/i.test(nov.cause || ''));
const dec = r.months.find((m) => m.period === '12/2025');
eq('Dec ties with GSTR-1A', dec.diff.c, 0);

is('finding calc.stale (GSTR-1A filed after the pull)', has('calc.stale'));
is('finding g1a.filed on outward, names missing figures of Jan', r.findings.some((f) => f.id === 'g1a.filed' && /Jan 2026/.test(f.text)));
is('finding months.exp', has('months.exp'));
is('finding months.payables', has('months.payables'));
eq('prior FY amendments', r.priorFyAmendments.count, 1);
is('finding amend.prior', has('amend.prior'));
eq('next FY notes of this FY', r.nextFyAmendments.count, 1);
is('finding amend.next on gstr9', r.findings.some((f) => f.id === 'amend.next' && f.tab === 'gstr9'));
is('finding itc.6a.reclaim', has('itc.6a.reclaim'));
is('finding rcm.src (4G ties)', has('rcm.src'));

// B2B shown as B2C: calc has 50,000 more in 4A and 50,000 less in 4B than GSTR-1.
const swapCalc = { ...calc, table4: { ...table4, b2b: { t: 1150000, i: 0, c: 103500, s: 103500, x: 0 }, b2c: { t: 50000, i: 0, c: 4500, s: 4500, x: 0 } } };
const r2 = B.buildPortalBridge({ financialYear: fy, calc: swapCalc, calcAt: '2026-03-01T00:00:00Z', g1, g1a: [], g1Next: [], months });
is('finding swap.b2b_b2c', r2.findings.some((f) => f.id === 'swap.b2b_b2c'));
is('no stale calc when pulled after filings', !r2.findings.some((f) => f.id === 'calc.stale'));
is('next FY unread hint', r2.findings.some((f) => f.id === 'amend.next.unread'));

// GSTR-3B 3.1 totals. Months imported before 23 Nov 2026 hold no 3.1 values: (a)+(b) tax still compared, value not.
const ab = r.totals.find((x) => x.key === '3b.ab');
eq('3B values missing for 12 months', r.threeBValuesMissing.length, 12);
is('3.1(a)+(b) flagged as not fully compared', !!ab.notCompared);
// With 3.1 values: 1 lakh taxable a month (Dec 1.5 lakh with the GSTR-1A), Nov 5 lakh zero rated, 20,000 exempt in Jan.
const monthsT = Object.fromEntries(Object.entries(months).map(([m, v]) => [m, { ...v, turnover: { taxable: m === 'dec' ? 150000 : 100000, zero: m === 'nov' ? 500000 : 0, nilExempt: m === 'jan' ? 20000 : 0, nonGst: 0 } }]));
const calcT = { ...calc, table5: { ...table5, exmt: 20000 } };
const rT = B.buildPortalBridge({ financialYear: fy, calc: calcT, calcAt: '2026-01-20T10:00:00Z', g1, g1a, g1Next, months: monthsT });
const abT = rT.totals.find((x) => x.key === '3b.ab');
eq('3B 3.1(a)+(b) value', abT.threeB.t, 1750000);
eq('calc 4A..4L + 5A + 5B value', abT.calc.t, 1700000);
eq('3.1(a)+(b) value diff (GSTR-1A not in calc)', abT.diff.t, -50000);
eq('3.1(a)+(b) tax diff (export IGST not paid, GSTR-1A tax)', abT.diff.i + abT.diff.c + abT.diff.s + abT.diff.x, 81000);
is('3.1(a)+(b) compared with a cause', !abT.notCompared && !!abT.cause);
is('finding totals.3b', rT.findings.some((f) => f.id === 'totals.3b'));
const cT = rT.totals.find((x) => x.key === '3b.c');
eq('3.1(c) ties with 5D + 5E', cT.diff.t, 0);
is('3.1(c) has no tax', !cT.hasTax);

// No calc: one warning, no row compared.
const r3 = B.buildPortalBridge({ financialYear: fy, calc: null, calcAt: null, g1: [], g1a: [], g1Next: [], months: {} });
is('calc.none', r3.findings.some((f) => f.id === 'calc.none'));
is('rows not compared', r3.rows.filter((x) => x.key !== 't4.rchrg').every((x) => x.notCompared));

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall portal bridge checks passed');
process.exit(failed ? 1 : 0);

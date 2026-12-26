#!/usr/bin/env node
// Checks for the carpet-area Rule 42 / 43 working of a Partial ITC builder (src/lib/gstr9/builderCarpet.ts)
// and the completion working's carpet rules (src/utils/builderItcReversal.ts, positions A2 / A13).
//
//   node scripts/verify-builder-carpet.mjs

import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const C = await load('src/lib/gstr9/builderCarpet.ts');
const B = await load('src/utils/builderItcReversal.ts');

let failed = 0;
const eq = (label, got, want, tol = 0.011) => {
  const ok = Math.abs(got - want) < tol;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const T = (c = 0, s = c, i = 0) => ({ i, c, s, x: 0 });

// 1. Ratio from the client profile: residential 20946.44, commercial 18620.19 → 52.9397%.
const prof = C.carpetRatioOn({ projects: [], profile: { residential: 20946.44, commercial: 18620.19 } }, '2025-04-30');
eq('profile ratio %', prof.ratio * 100, 52.9397, 0.0001);

// 2. Projects: NEW_REP res 1000 / com 500 (100 kept after CC) and RREP 300 → E = 1100 + 300, F = 1500 + 300.
const data = {
  profile: { residential: 1, commercial: 1 },
  projects: [
    { id: 'a', name: 'A', scheme: 'NEW_REP', status: 'Active', current: { residential: 1000, commercial: 500, retained: 100 }, versions: [] },
    { id: 'b', name: 'B', scheme: 'RREP', status: 'Active', current: { residential: 300, commercial: 0, retained: 0 }, versions: [] },
  ],
};
eq('projects ratio', C.carpetRatioOn(data, '2025-04-30').ratio, 1400 / 1800, 1e-9);
// A dated version from 2025-06 changes project A to res 800 / com 700.
data.projects[0].versions = [{ from: '2025-06-01', residential: 800, commercial: 700, retained: 0 }];
eq('version not yet in force (May)', C.carpetRatioOn(data, '2025-05-31').ratio, 1400 / 1800, 1e-9);
eq('version in force (June)', C.carpetRatioOn(data, '2025-06-30').ratio, 1100 / 1800, 1e-9);

// 3. Year: ratio 0.5; Apr over-reverses 100, May short 150 → 100 covered, 50 payable with interest to the posting period.
const per = (key, months, period, c2, reversed) => ({
  key, label: key, months, period, ratio: 0.5, c2: T(c2), t2: T(), cg: T(), te: T(), reversed: T(reversed),
  reversed42Typed: null, reversed43Typed: null, notUtilised: false,
});
const y = C.computeCarpetYear({
  periods: [per('04', ['04'], '04/2025', 1000, 600), per('05', ['05'], '05/2025', 1000, 350)],
  postingPeriod: '09/2026',
});
eq('Apr due CGST', y.periods[0].due42.c, 500);
eq('Apr payable', y.periods[0].payable42.c, 0);
eq('May covered by Apr excess', y.periods[1].covered42.c, 100);
eq('May payable', y.periods[1].payable42.c, 50);
eq('held at year end', y.held42.c, 0);
// 20 Jun 2025 to 20 Oct 2026 = 487 days; 50 × 18% × 487 / 365 = 12.01
eq('May interest days', y.periods[1].interestDays, 487);
eq('May interest CGST', y.periods[1].interest.c, 12.01);
eq('7C = reversed + payable', y.t7C.c, 950 + 50);

// 4. Excess left at year end is held, never re-credited.
const y2 = C.computeCarpetYear({ periods: [per('04', ['04'], '04/2025', 1000, 700)], postingPeriod: '09/2026' });
eq('held excess', y2.held42.c, 200);
eq('no payable', y2.payable42.c, 0);

// 4b. A later catch-up settles earlier shorts (26 Dec 2026): Apr and May short 500 each, June reverses 1,700 against 500.
const c1 = C.computeCarpetYear({
  periods: [per('04', ['04'], '04/2025', 1000, 0), per('05', ['05'], '05/2025', 1000, 0), { ...per('06', ['06'], '06/2025', 1000, 1700), filedOn: '2025-08-01' }, per('07', ['07'], '07/2025', 1000, 300)],
  postingPeriod: '09/2026',
});
eq('April settled by June', c1.periods[0].settled42.c, 500);
eq('no tax payable', c1.payable42.c, 0);
eq('7C is the reversal once', c1.t7C.c, 2000);
eq('July covered by the rest', c1.periods[3].covered42.c, 200);
eq('nothing held', c1.held42.c, 0);
eq('April interest days: 20 May to the filing on 1 Aug 2025', c1.periods[0].interestDays, 73);
eq('interest CGST of both months', c1.interest.c, 18 + 10.36);
const c2 = C.computeCarpetYear({ periods: [per('04', ['04'], '04/2025', 1000, 0), per('05', ['05'], '05/2025', 1000, 700)], postingPeriod: '09/2026' });
eq('part settled: the rest stays payable', c2.payable42.c, 300);
eq('two interest lines', c2.interestLines.length, 2);

// 5. Completion working: credit 1,00,000 (CGST), ratio 52.94%, 52,940 reversed and reported in 7E.
const year = (carpetIn7E) => ({
  financialYear: '2024-25', isBuYear: false,
  inputsServices: T(100000), capitalGoods: T(), reversedR42: T(), reversedR43: T(),
  otherReversed: { a: T(), b: T(), e: T(52940), f: T(), g: T(), h: T() },
  gstr9Arn: 'X', gstr9Match: 'CONFIRMED', carpetIn7E,
});
const base = { completionDate: '2025-06-15', totalCarpet: 10000, exemptCarpet: 5294, postingPeriod: '09/2026', includeInterest: true, references: {} };
const old = B.computeItcReversal({ ...base, years: [year(null)] });
eq('old rule: over-reversal asked', old.years[0].netR42.c, 24913.56);
const neu = B.computeItcReversal({ ...base, carpetRule: true, years: [year(T(52940))] });
eq('carpet rule: nothing more to reverse', neu.years[0].netR42.c, 0);
// Interest from 1 Apr after the completion FY (1 Apr 2026) to 20 Oct 2026 = 202 days, for every year (A2).
const short = B.computeItcReversal({ ...base, carpetRule: true, years: [year(T(50000))] });
// Only 50,000 of the 52,940 in 7E is carpet: the other 2,940 stays out of the base.
eq('carpet rule: partly carpet', short.years[0].netR42.c, 1383.56);
eq('carpet rule: interest days from 1 Apr after completion FY', short.years[0].interestDays, 202);

// 6. Transitioned REP starts from 1 Jul 2017.
console.log(`${B.defaultStartFy('2016-05-01', true) === '2017-18' ? 'ok  ' : 'FAIL'} transitioned start FY: ${B.defaultStartFy('2016-05-01', true)}`);
if (B.defaultStartFy('2016-05-01', true) !== '2017-18') failed += 1;

// 7. Capital goods through the whole engine (26 Dec 2026): two months of credit, nothing reversed in April, May reversed
// as the GSTR-3B does (E/F × 4A net of 4B(2)). Purchases carries 6,000 of capital goods credit.
{
  const E = await load('src/lib/gstr9/engine.ts');
  const D = await load('src/lib/gstr9/defaults.ts');
  const G = await load('src/lib/gstr9/capitalGoods.ts');
  const run = (assets) => {
    const d = D.emptyDocs();
    d.portal.months.apr = { ...d.portal.months.apr, itc4aTotal: T(100000), itc4b1: T(), itc4b2: T(10000) };
    d.portal.months.may = { ...d.portal.months.may, itc4aTotal: T(300000), itc4b1: T(150000), itc4b2: T() };
    ['apr', 'may'].forEach((m) => { d.portal.monthMeta[m] = { source: 'as_filed_3b' }; });
    d.purchases.rows = [{ id: 'cg', ledger: 'Panel', head: null, section: 'capital_goods', taxable: 0, igst: 0, cgst: 6000, sgst: null, cess: 0, rate: 18, supplyType: 'intra' }];
    return E.computeWorkings(d, {
      clientName: 'C', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', partialItcBuilder: true, capitalGoods: assets,
      builderCarpet: { projects: [], profile: { residential: 1000, commercial: 1000 } },
    }).carpet;
  };
  const off = run([]);
  eq('not on the register: April due = E/F × (4A − 4B(2))', off.periods[0].due42.c, 45000);
  eq('not on the register: May due = the GSTR-3B reversal', off.periods[1].due42.c, 150000);
  eq('April short = April due', off.periods[0].payable42.c + off.periods[0].payable43.c, 45000);
  eq('nothing held from a month that reversed nothing', off.held43.c, 0);
  eq('warned', off.warnings.filter((x) => x.includes('not on the capital goods register')).length, 1);
  const on = run([{ ...G.newCgAsset('a'), description: 'Panel', invoiceDate: '2025-05-10', useClass: 'common', itcRoute: 'normal', itc: T(6000) }]);
  eq('on the register: April untouched', on.periods[0].due42.c, 45000);
  eq('on the register: May R42 due', on.periods[1].due42.c, 147000);
  eq('on the register: May Te = 6000 ÷ 60 × E/F', on.periods[1].due43.c, 50);
  eq('on the register: May R43 reversed upfront', on.periods[1].reversed43.c, 3000);
  eq('later Te covered by the upfront reversal', on.payable43.c, 0);
  eq('no register warning', on.warnings.filter((x) => x.includes('not on the capital goods register')).length, 0);
}

// Area split shown on Duties & Taxes › Input and in export paper B4.
{
  const months = ['Apr', 'May', 'Jun', 'Jul'].map((label) => ({ label }));
  const days = ['2025-04-30', '2025-05-31', '2025-06-30', '2025-07-31'];
  const one = C.carpetSplits(months, days.map((d) => C.carpetRatioOn({ projects: [], profile: { residential: 20946.44, commercial: 18620.19 } }, d)));
  eq('one split while the areas stay', one.length, 1);
  const rows = C.carpetSplitRows(one);
  eq('split: rows (residential, commercial, total)', rows.length, 3);
  eq('split: residential', rows[0].cells[0].area, 20946.44);
  eq('split: commercial', rows[1].cells[0].area, 18620.19);
  eq('split: total', rows[2].cells[0].area, 39566.63);
  eq('split: shares add to 100%', rows[0].cells[0].share + rows[1].cells[0].share, 1, 1e-9);
  // `data` (above): two projects, project A re-dated from 1 June.
  const two = C.carpetSplits(months, days.map((d) => C.carpetRatioOn(data, d)));
  eq('dated areas: two splits', two.length, 2);
  eq('dated areas: labels', two[0].label === 'Apr to May' && two[1].label === 'Jun to Jul' ? 1 : 0, 1);
  const all = C.carpetSplitRows(two);
  eq('several projects: a heading each and one for all', all.filter((r) => r.kind === 'project').length, 3);
  const kept = all.find((r) => r.key === 'all.kept');
  eq('kept to sell after completion, before the change', kept.cells[0].area, 100);
  eq('kept to sell after completion, after it', kept.cells[1].area, 0);
  eq('all projects total', all.find((r) => r.key === 'all.total').cells[1].area, 1800);
  eq('no area: total nil, share nil', C.carpetSplitRows(C.carpetSplits(months, days.map((d) => C.carpetRatioOn(null, d))))[2].cells[0].share, 0);
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nAll builder carpet checks passed.');

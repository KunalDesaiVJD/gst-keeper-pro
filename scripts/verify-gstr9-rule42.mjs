#!/usr/bin/env node
// Checks for the Rule 42 and Rule 43 workings of the Annual Return (src/lib/gstr9/rule42.ts
// and its wiring in engine.ts), on small hand-made workings. Needs no client data:
//
//   node scripts/verify-gstr9-rule42.mjs

import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
const R = await load('src/lib/gstr9/rule42.ts');
const PP = await load('src/lib/gstr9/portalParser.ts');
const R43 = await load('src/lib/gstr9/rule43.ts');
const RS = await load('src/lib/gstr9/rule4243Reasons.ts');
const J = await load('src/lib/gstr9/gstr9cJson.ts');
const LR = await load('src/lib/gstr9/lateReversal.ts');

const FY = '2024-25';
const ctx = { clientName: 'Test', gstin: '27AAAAA0000A1Z5', financialYear: FY, noItcBuilder: false };
let failed = 0;
const eq = (label, got, want) => {
  const ok = Math.abs(got - want) < 0.011;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const M = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const day = 86_400_000;
const daysBetween = (a, b) => Math.round((b - a) / day);

/** A year: each month 1,000 CGST + 1,000 SGST credit in 4A, 3.1 values taxable / exempt as given. */
const year = ({ taxable = 90000, exempt = 10000, partA = 1080000, partBExempt = 120000 } = {}) => {
  const d = D.emptyDocs();
  M.forEach((m) => {
    d.portal.months[m].itc4aTotal = { i: 0, c: 1000, s: 1000, x: 0 };
    d.portal.months[m].turnover = { taxable, zero: 0, nilExempt: exempt, nonGst: 0 };
    d.portal.monthMeta[m] = { source: 'as_filed_3b' };
  });
  d.sales.partA = [{ id: 'a', ledger: 'Sales', category: 'b2b', supplyType: 'intra', rate: 18, taxable: partA, igst: 0, cgst: partA * 0.09, sgst: null, cess: 0 }];
  d.sales.partB = [{ id: 'b', ledger: 'Exempt sales', nature: 'exempt', amount: partBExempt }];
  d.gstr9.r42 = D.emptyRule42();
  d.gstr9.r42.enabled = true;
  return d;
};

// 1. Steady ratio, one month not reversed.
{
  const d = year();
  M.forEach((m) => { d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  d.gstr9.r42.months.jun.reversed = null;
  const w = E.computeWorkings(d, ctx);
  eq('1 ratio of a month', w.r42.periods[0].ratio, 0.1);
  eq('1 D1 a month (CGST)', w.r42.periods[0].d1.c, 100);
  eq('1 provisional for the year (CGST)', w.r42.provisional.c, 1200);
  eq('1 final for the year (CGST)', w.r42.annual.final.c, 1200);
  eq('1 true-up nil', w.r42.trueUp.c, 0);
  eq('1 reversed in 3B', w.r42.reversed.c, 1100);
  eq('1 still due (CGST)', w.r42.payable.c, 100);
  eq('1 GSTR-9 7C = final', w.g9.t7.C.c, 1200);
  // June 3B due 20 Jul 2024; true-up posted in 09/2025, due 20 Oct 2025.
  const dJun = daysBetween(Date.UTC(2024, 6, 20), Date.UTC(2025, 9, 20));
  eq('1 interest days on June', w.r42.periods[2].interestDays, dJun);
  eq('1 interest on June (CGST)', w.r42.periods[2].interest.c, Math.round(100 * 0.18 * dJun / 365 * 100) / 100);
  const comp = w.payables.input.components.find((c) => c.key === 'r42');
  eq('1 Payables carries the reversal due', comp ? comp.value.c : -1, 100);
  is('1 posting period defaults to September after the year', w.r42.postingPeriod, '09/2025');
}

// 2. Annual ratio higher than the months: a true-up with interest from 1 April.
{
  const d = year({ partA: 960000, partBExempt: 240000 });
  M.forEach((m) => { d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  const w = E.computeWorkings(d, ctx);
  eq('2 final ratio', w.r42.annual.ratio, 0.2);
  eq('2 final (CGST)', w.r42.annual.final.c, 2400);
  eq('2 true-up (CGST)', w.r42.trueUp.c, 1200);
  const days = daysBetween(Date.UTC(2025, 3, 1), Date.UTC(2025, 9, 20));
  eq('2 true-up interest days', w.r42.trueUpInterestDays, days);
  eq('2 true-up interest (CGST)', w.r42.interestTrueUp.c, Math.round(1200 * 0.18 * days / 365 * 100) / 100);
  eq('2 no short months', w.r42.interestShort.c, 0);
  const f = w.diffs.find((x) => x.key === 'itc.r42F');
  is('2 F books vs periods matches', f ? f.open : null, false);
}

// 3. Annual ratio lower: a re-credit, nothing payable.
{
  const d = year({ partA: 1140000, partBExempt: 60000 });
  M.forEach((m) => { d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  const w = E.computeWorkings(d, ctx);
  eq('3 final (CGST)', w.r42.annual.final.c, 600);
  eq('3 re-credit (CGST)', w.r42.recredit.c, 600);
  eq('3 nothing payable', w.r42.payable.c, 0);
  eq('3 no true-up interest', w.r42.interestTrueUp.c, 0);
}

// 4. T4 tagged on Purchases, spread over the months.
{
  const d = year();
  d.purchases.rows = [{ id: 'p', section: 'expense', ledger: 'Export freight', supplyType: 'intra', rate: 18, taxable: 13333.33, igst: 0, cgst: 1200, sgst: null, cess: 0, head: null, use: 't4' }];
  const w = E.computeWorkings(d, ctx);
  eq('4 T4 a month (CGST)', w.r42.periods[0].t4.c, 100);
  eq('4 C2 a month (CGST)', w.r42.periods[0].c2.c, 900);
  eq('4 D1 a month (CGST)', w.r42.periods[0].d1.c, 90);
  eq('4 final (CGST)', w.r42.annual.final.c, 1080);
}

// 5. Capital goods credit leaves T; D2 on.
{
  const d = year();
  d.purchases.rows = [{ id: 'cg', section: 'capital_goods', ledger: 'Machine', supplyType: 'intra', rate: 18, taxable: 13333.33, igst: 0, cgst: 1200, sgst: null, cess: 0, head: null }];
  d.gstr9.r42.d2 = true;
  d.gstr9.r42.d2Reason = 'Office car used by directors';
  const w = E.computeWorkings(d, ctx);
  eq('5 T a month after capital goods (CGST)', w.r42.periods[0].t.c, 900);
  eq('5 D2 a month (CGST)', w.r42.periods[0].d2.c, 45);
  eq('5 final D1 + D2 (CGST)', w.r42.annual.final.c, 900 * 12 * 0.15);
}

// 6. A month with no turnover takes the last month's ratio.
{
  const d = year();
  d.portal.months.may.turnover = { taxable: 0, zero: 0, nilExempt: 0, nonGst: 0 };
  d.gstr9.r42.months.apr.e = 30000; d.gstr9.r42.months.apr.f = 100000;
  const w = E.computeWorkings(d, ctx);
  eq('6 April typed ratio', w.r42.periods[0].ratio, 0.3);
  is('6 May ratio source', w.r42.periods[1].ratioSource, 'carried');
  eq('6 May ratio carried', w.r42.periods[1].ratio, 0.3);
  is('6 F books vs periods needs a reason', w.diffs.find((x) => x.key === 'itc.r42F').open, true);
}

// 7. QRMP: four quarters, filed in the quarter's last month.
{
  const d = year();
  M.forEach((m, k) => {
    const end = k % 3 === 2;
    d.portal.months[m].itc4aTotal = end ? { i: 0, c: 3000, s: 3000, x: 0 } : { i: 0, c: 0, s: 0, x: 0 };
    d.portal.months[m].turnover = end ? { taxable: 270000, zero: 0, nilExempt: 30000, nonGst: 0 } : { taxable: 0, zero: 0, nilExempt: 0, nonGst: 0 };
  });
  const w = E.computeWorkings(d, { ...ctx, quarterly: true });
  is('7 four periods', w.r42.periods.length, 4);
  eq('7 D1 a quarter (CGST)', w.r42.periods[0].d1.c, 300);
  is('7 quarter filed in', w.r42.periods[0].period, '06/2024');
}

// 8. Switched off: 7C is what Table 7 holds, and 7E keeps it out of 4B(1).
{
  const d = year();
  d.gstr9.r42.enabled = false;
  d.gstr9.t7.r42 = { i: 0, c: 50, s: null, x: 0 };
  M.forEach((m) => { d.portal.months[m].itc4b1 = { i: 0, c: 100, s: 100, x: 0 }; });
  const w = E.computeWorkings(d, ctx);
  eq('8 7C as typed', w.g9.t7.C.c, 50);
  eq('8 7E = 4B(1) less typed 7C', w.g9.t7.E.c, 1150);
  is('8 no Payables line', w.payables.input.components.some((c) => c.key === 'r42'), false);
  is('8 typed 7C above the working\'s reversals: flagged, not carried', w.payables.notCarried.some((n) => n.key === 'r42' && /typed/.test(n.label)), w.r42.payable.c > 0.005 || w.r42.interest.c > 0.005);
}

// 9. Switched on: 7E keeps out only what the 3Bs reversed under Rule 42; override wins in 7C.
{
  const d = year();
  M.forEach((m) => { d.portal.months[m].itc4b1 = { i: 0, c: 150, s: 150, x: 0 }; d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  let w = E.computeWorkings(d, ctx);
  eq('9 7E = 4B(1) less Rule 42 reversed', w.g9.t7.E.c, 600);
  d.gstr9.r42.final7C = { i: 0, c: 1300, s: null, x: 0 };
  w = E.computeWorkings(d, ctx);
  eq('9 7C override', w.g9.t7.C.c, 1300);
  is('9 7C source', w.r42.t7CSource, 'override');
}

// 10. Sales classes: zero rated in F only, securities at 1%, interest on loans out of E.
{
  const d = year();
  d.sales.partB = [
    { id: 'e', ledger: 'Exempt', nature: 'exempt', amount: 100000 },
    { id: 'x', ledger: 'Exports', nature: 'export_wo', amount: 100000 },
    { id: 's', ledger: 'Shares sold', nature: 'non_gst', amount: 1000000, r42: 'securities' },
    { id: 'i', ledger: 'Interest on loans', nature: 'exempt', amount: 50000, r42: 'excluded_e' },
    { id: 'n', ledger: 'Dividend', nature: 'not_in_gstr9', amount: 70000 },
  ];
  const w = E.computeWorkings(d, ctx);
  eq('10 E books', w.r42.books.e, 110000);
  eq('10 F books', w.r42.books.f, 1080000 + 100000 + 100000 + 10000 + 50000);
}

// 11. The GSTR-3B parser keeps 3.1 values.
{
  const m = PP.parseGstr3bSummary({ sup_details: { osup_det: { txval: 500 }, osup_zero: { txval: 20 }, osup_nil_exmp: { txval: 30 }, osup_nongst: { txval: 7 } } });
  eq('11 3.1(c) nil and exempt', m.turnover.nilExempt, 30);
  eq('11 3.1(e) non-GST', m.turnover.nonGst, 7);
}

// 12. Spread keeps typed months and spreads the rest.
{
  const w = Object.fromEntries(M.map((m) => [m, { i: 0, c: 10, s: 10, x: 0 }]));
  const out = R.spreadTagged({ i: 0, c: 120, s: 120, x: 0 }, { apr: { i: 0, c: 32, s: 32, x: 0 } }, w);
  eq('12 typed month kept', out.apr.c, 32);
  eq('12 others spread', out.may.c, 8);
}

// ─── Rule 43 ────────────────────────────────────────────────────────────────
const asset = (o) => ({
  id: o.id ?? 'a1', description: o.description ?? 'Machine', hsn: '', invoiceNo: '', invoiceDate: o.invoiceDate, supplierGstin: '', putToUseDate: null,
  useClass: o.useClass ?? 'common', itc: o.itc ?? { i: 0, c: 60000, s: 60000, x: 0 }, itcRoute: o.itcRoute ?? 'normal', rule43Reversed: { i: 0, c: 0, s: 0, x: 0 },
  disposalType: o.disposalDate ? 'sale' : null, disposalDate: o.disposalDate ?? null, disposalInvoiceNo: '', buyerType: 'b2b', supplyType: 'intra', rate: 18,
  disposalValue: 0, outTax: null, scrapProviso: false, relatedParty: false, inSalesLedger: false, shortfallRoute: 'not_done', postedInBooks: false, note: '',
  useHistory: o.useHistory ?? [],
});

// 13. A common asset all year: Tm = Tc ÷ 60, Te = E ÷ F × Tr, 7D = Σ Te.
{
  const d = year();
  const w = E.computeWorkings(d, { ...ctx, capitalGoods: [asset({ invoiceDate: '2023-10-15' })] });
  eq('13 Tm (CGST)', w.r43.assets[0].tm.c, 1000);
  is('13 months in the year', w.r43.assets[0].monthsInYear, 12);
  eq('13 Tr a month', w.r43.periods[0].tr.c, 1000);
  eq('13 Te a month', w.r43.periods[0].te.c, 100);
  eq('13 7D = Σ Te', w.g9.t7.D.c, 1200);
  eq('13 payable (nothing reversed)', w.r43.payable.c, 1200);
  const pay = w.payables.input.components.find((x) => x.key === 'r43');
  eq('13 Payables carries Rule 43', pay ? pay.value.c : -1, 1200);
  // interest on April's 100 from 20 May 2024 to 20 Oct 2025
  eq('13 April interest', w.r43.periods[0].interest.c, Math.round(100 * 0.18 * daysBetween(Date.UTC(2024, 4, 20), Date.UTC(2025, 9, 20)) / 365 * 100) / 100);
}

// 14. Exempt-only to common: Tc less 5 points a quarter or part from the invoice.
{
  const a = asset({ invoiceDate: '2023-01-10', itc: { i: 0, c: 100000, s: 100000, x: 0 }, useHistory: [
    { fromDate: '2023-01-10', useClass: 'exempt_or_non_business' }, { fromDate: '2024-07-10', useClass: 'common' }] });
  const t = R43.tcOf(a);
  is('14 quarters to the change', t.quarters, 7);
  eq('14 Tc after 35 points', t.tc.c, 65000);
  const w = E.computeWorkings(year(), { ...ctx, capitalGoods: [a] });
  is('14 months common (Jul–Mar)', w.r43.assets[0].monthsInYear, 9);
  is('14 nothing in April', w.r43.periods[0].tr.c, 0);
}

// 15. Disposed of in December: out of Tr from that month; useful life ends.
{
  const w = E.computeWorkings(year(), { ...ctx, capitalGoods: [
    asset({ id: 's', invoiceDate: '2023-10-15', disposalDate: '2024-12-05' }),
    asset({ id: 'o', invoiceDate: '2019-04-01' }),
    asset({ id: 'l', invoiceDate: '2019-05-01' }),
    asset({ id: 't', invoiceDate: '2023-10-15', useClass: 'taxable' }),
    asset({ id: 'n', invoiceDate: '2023-10-15', itcRoute: 'not_taken' }),
  ] });
  const by = Object.fromEntries(w.r43.assets.map((a) => [a.id, a]));
  is('15 sold in Dec: Apr–Nov', by.s.monthsInYear, 8);
  is('15 life over', by.o.excluded, 'Useful life over');
  is('15 last month of life', by.l.monthsInYear, 1);
  is('15 taxable only out', by.t.excluded, 'Not in common use this year');
  is('15 no credit out', by.n.excluded, 'No credit taken');
}

// 16. 7E keeps out the Rule 43 reversal; override of 7D; working off = typed 7D.
{
  const d = year();
  M.forEach((m) => { d.portal.months[m].itc4b1 = { i: 0, c: 200, s: 200, x: 0 }; d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; d.gstr9.r42.months[m].reversed43 = { i: 0, c: 50, s: null, x: 0 }; });
  const c2 = { ...ctx, capitalGoods: [asset({ invoiceDate: '2023-10-15' })] };
  let w = E.computeWorkings(d, c2);
  eq('16 7E = 4B(1) less 42 and 43 reversed', w.g9.t7.E.c, 2400 - 1200 - 600);
  eq('16 still to reverse', w.r43.payable.c, 600);
  d.gstr9.r42.final7D = { i: 0, c: 900, s: null, x: 0 };
  w = E.computeWorkings(d, c2);
  eq('16 7D override', w.g9.t7.D.c, 900);
  d.gstr9.r42.enabled = false;
  d.gstr9.t7.r43 = { i: 0, c: 77, s: null, x: 0 };
  w = E.computeWorkings(d, c2);
  eq('16 working off: 7D as typed', w.g9.t7.D.c, 77);
}

// 17. Builder: the approved carpet-area working posted in this FY adds to 7C / 7D and is kept out of 7E.
{
  const d = year();
  M.forEach((m) => { d.portal.months[m].itc4b1 = { i: 0, c: 300, s: 300, x: 0 }; d.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  const bw = { id: 'b', project: 'Tower A', completionDate: '2024-11-20', postingPeriod: '01/2025', approvedAt: null,
    r42: { i: 0, c: 1000, s: 1000, x: 0 }, r43: { i: 0, c: 200, s: 200, x: 0 }, interest: { i: 0, c: 0, s: 0, x: 0 } };
  const other = { ...bw, id: 'o', postingPeriod: '01/2026' };
  const c2 = { ...ctx, builderReversals: [bw, other] };
  let w = E.computeWorkings(d, c2);
  is('17 only the year’s working', w.builderRev.workings.length, 1);
  // 4B(1) 3,600 less Rule 42 reversed 1,200 less builder 1,200 leaves 1,200 of s.17(5): T3, so C2 10,800 and the final 1,080.
  eq('17 T3 = 4B(1) left after Rule 42 and builder', w.r42.annual.t3.c, 1200);
  eq('17 7C = final + builder', w.g9.t7.C.c, 1080 + 1000);
  eq('17 legacy base: 7C = final + builder', E.computeWorkings(d, { ...c2, r42BaseLegacy: true }).g9.t7.C.c, 1200 + 1000);
  eq('17 7D = builder (no assets)', w.g9.t7.D.c, 200);
  eq('17 7E keeps out builder and Rule 42 reversed', w.g9.t7.E.c, 3600 - 1200 - 1000 - 200);
  d.gstr9.r42.turnover = false;
  w = E.computeWorkings(d, c2);
  eq('18 turnover off: 7C = builder only', w.g9.t7.C.c, 1000);
  is('18 turnover off: no Rule 42 payable line', w.payables.input.components.some((x) => x.key === 'r42'), false);
  w = E.computeWorkings(d, { ...c2, noItcBuilder: true });
  is('18 no-ITC builder ignores it', w.builderRev.workings.length, 0);
  const neg = E.computeWorkings(year(), { ...ctx, builderReversals: [{ ...bw, r42: { i: 0, c: -50, s: -50, x: 0 } }] });
  eq('18 re-credit not netted into 7C', neg.builderRev.recredit.c, 50);
}

// 20. Net-credit base (11 Dec 2026): 4B(2) off T, a reclaim back through 4A(5) in its month; legacy keeps 4A.
{
  const d = year();
  d.portal.months.apr.itc4b2 = { i: 0, c: 500, s: 500, x: 0 };
  d.portal.months.jun.itc4aTotal = { i: 0, c: 1500, s: 1500, x: 0 };
  d.portal.months.jun.itc4dReclaim = { i: 0, c: 500, s: 500, x: 0 };
  let w = E.computeWorkings(d, ctx);
  eq('20 April T = 4A less 4B(2)', w.r42.periods[0].t.c, 500);
  eq('20 April D1', w.r42.periods[0].d1.c, 50);
  eq('20 June T includes the reclaim', w.r42.periods[2].t.c, 1500);
  eq('20 June reclaim shown', w.r42.periods[2].reclaim.c, 500);
  eq('20 year net credit', w.r42.annual.net.c, 12000);
  eq('20 final once on the reclaimed credit', w.r42.annual.final.c, 1200);
  is('20 not legacy', w.r42.legacyBase, false);
  w = E.computeWorkings(d, { ...ctx, r42BaseLegacy: true });
  eq('20 legacy: 4B(2) not taken off', w.r42.annual.t.c, 12500);
  eq('20 legacy final', w.r42.annual.final.c, 1250);
  // 4B(1) holding only the Rule 42 reversal leaves no T3: the tags stay.
  const d2 = year();
  M.forEach((m) => { d2.portal.months[m].itc4b1 = { i: 0, c: 100, s: 100, x: 0 }; d2.gstr9.r42.months[m].reversed = { i: 0, c: 100, s: null, x: 0 }; });
  w = E.computeWorkings(d2, ctx);
  eq('20 4B(1) all Rule 42: T3 nil', w.r42.annual.t3.c, 0);
  is('20 T3 from tags', w.r42.periods[0].t3Source, 'tags');
  // A typed T3 wins over the 4B(1) residual.
  M.forEach((m) => { d2.portal.months[m].itc4b1 = { i: 0, c: 300, s: 300, x: 0 }; });
  d2.gstr9.r42.months.apr.t3 = { i: 0, c: 50, s: null, x: 0 };
  w = E.computeWorkings(d2, ctx);
  eq('20 typed T3 kept', w.r42.periods[0].t3.c, 50);
  eq('20 untyped T3 from 4B(1)', w.r42.periods[1].t3.c, 200);
  is('20 source 4b1', w.r42.periods[1].t3Source, '4b1');
  // The parser keeps 4D(1) as the reclaim from July 2022.
  const pm = PP.parseGstr3bSummary({ sup_details: {}, itc_elg: { itc_avl: [], itc_rev: [], itc_inelg: [{ ty: 'RUL', iamt: 0, camt: 70, samt: 70, csamt: 0 }, { ty: 'OTH', iamt: 0, camt: 5, samt: 5, csamt: 0 }] } }, '08/2024');
  eq('20 parser 4D(1) reclaim', pm.itc4dReclaim.c, 70);
  eq('20 parser 4D(2) ineligible', pm.itc4d.c, 5);
}

// 21. Non-GST supplies carry no reversal (the firm, 11 Dec 2026): 3.1(e) and 5F ledgers in neither E nor F.
{
  const d = year({ partBExempt: 120000 });
  M.forEach((m) => { d.portal.months[m].turnover.nonGst = 50000; });
  d.sales.partB.push({ id: 'n', ledger: 'Petrol sales', nature: 'non_gst', amount: 600000 });
  let w = E.computeWorkings(d, ctx);
  eq('21 month ratio ignores 3.1(e)', w.r42.periods[0].ratio, 0.1);
  eq('21 year E ignores 5F', w.r42.annual.e, 120000);
  eq('21 year F ignores 5F', w.r42.annual.f, 1200000);
  w = E.computeWorkings(d, { ...ctx, r42BaseLegacy: true });
  eq('21 legacy month ratio keeps 3.1(e)', w.r42.periods[0].ratio, 60000 / 150000);
  eq('21 legacy year E keeps 5F', w.r42.annual.e, 720000);
}

// 19. GSTR-9C Table 13 from the working: plain characters only; Table 16 carries what is payable.
{
  const d = year();
  const w = E.computeWorkings(d, ctx);
  const r = RS.rule4243Reason({ financialYear: FY, on: true, t7C: w.g9.t7.C, t7D: w.g9.t7.D, payable42: w.r42.payable, payable43: w.r43.payable,
    interest42: w.r42.interest, interest43: w.r43.interest, postingPeriod: w.r42.postingPeriod, builderR42: { i: 0, c: 10, s: 10, x: 0 }, builderR43: { i: 0, c: 0, s: 0, x: 0 } });
  is('19 reason lines', r.lines.length, 3);
  is('19 every line in the utility charset', r.lines.every((l) => J.REASON_CHARS_REGEX.test(l)), true);
  is('19 payable', r.hasPayable, true);
  eq('19 16A = CGST still due on Payables, Rule 42 included', w.gstr9c.t16.rows.A, w.payables.input.balance.c - w.r42.interest.c);
  eq('19 16E = interest', w.gstr9c.t16.rows.E, Math.round((w.r42.interest.i + w.r42.interest.c + w.r42.interest.s + w.r42.interest.x) * 100) / 100);
  is('19 off: nothing', RS.rule4243Reason({ ...r, on: false, financialYear: FY, t7C: w.g9.t7.C, t7D: w.g9.t7.D, payable42: w.r42.payable, payable43: w.r43.payable, interest42: w.r42.interest, interest43: w.r43.interest, postingPeriod: '09/2025', builderR42: w.g9.t7.C, builderR43: w.g9.t7.D }).lines.length, 0);
}

// 22. Payables carry Rule 43 on the register alone (12 Dec 2026): the Rule 42 switch decides 7C / 7D, not
// whether the client owes the reversal. Rule 42 off is flagged, not carried; a working locked before keeps the old rule.
{
  const d = year({ partBExempt: 120000 });
  d.gstr9.r42.enabled = false;
  const c2 = { ...ctx, capitalGoods: [asset({ invoiceDate: '2023-10-15' })] };
  let w = E.computeWorkings(d, c2);
  const p43 = w.payables.input.components.find((x) => x.key === 'r43');
  is('22 off: Rule 43 in Payables', !!p43, true);
  eq('22 off: Rule 43 still to reverse', p43 ? p43.value.c : -1, w.r43.payable.c);
  is('22 off: Rule 43 interest in Payables', !!w.payables.input.components.find((x) => x.key === 'r43Interest'), true);
  // 14 Dec 2026: Rule 42 follows Rule 43, carried with the switch off.
  is('22 off: Rule 42 shows a shortfall', w.r42.payable.c > 0, true);
  const p42 = w.payables.input.components.find((x) => x.key === 'r42');
  is('22 off: Rule 42 in Payables', !!p42, true);
  eq('22 off: Rule 42 still to reverse', p42 ? p42.value.c : -1, w.r42.payable.c);
  is('22 off: Rule 42 interest in Payables', !!w.payables.input.components.find((x) => x.key === 'r42Interest'), true);
  is('22 off: nothing flagged', w.payables.notCarried.length, 0);
  w = E.computeWorkings(d, { ...c2, payR42Legacy: true });
  is('22 locked before 14 Dec: Rule 42 not carried', !!w.payables.input.components.find((x) => x.key === 'r42'), false);
  is('22 locked before 14 Dec: Rule 42 flagged', w.payables.notCarried.map((n) => n.key).join(), 'r42');
  is('22 locked before 14 Dec: Rule 43 still carried', !!w.payables.input.components.find((x) => x.key === 'r43'), true);
  eq('22 balance includes Rule 43', w.payables.totals.balance.c >= (p43 ? p43.value.c : 0) - 0.005 ? 1 : 0, 1);
  w = E.computeWorkings(d, { ...c2, payR43Legacy: true });
  is('22 locked before: Rule 42 stays on the switch', !!w.payables.input.components.find((x) => x.key === 'r42'), false);
  is('22 locked before: Rule 43 stays on the switch', !!w.payables.input.components.find((x) => x.key === 'r43'), false);
  is('22 locked before: nothing flagged', w.payables.notCarried.length, 0);
  w = E.computeWorkings(d, ctx);
  is('22 no common asset: nothing carried', !!w.payables.input.components.find((x) => x.key === 'r43'), false);
}

// 23. Interest only while a reversal that was due stayed unreversed (31 Dec 2026, §70).
{
  const rev = (d, by) => M.forEach((m) => { d.gstr9.r42.months[m].reversed = { i: 0, c: by[m] ?? 0, s: null, x: 0 }; });
  const intr = (w) => w.payables.input.components.find((c) => c.key === 'r42Interest');
  const all = (v) => Object.fromEntries(M.map((m) => [m, v]));
  const upTo = (days) => Math.round(100 * 0.18 * days / 365 * 100) / 100;
  // a. One month shows exempt sales in its GSTR-3B, the books have none: final nil, so nothing due and no interest.
  let d = year({ exempt: 0, partBExempt: 0 });
  d.portal.months.apr.turnover = { taxable: 90000, zero: 0, nilExempt: 10000, nonGst: 0 };
  let w = E.computeWorkings(d, ctx);
  eq('23a April short in the month', w.r42.periods[0].short.c, 100);
  eq('23a nothing still due', w.r42.payable.c, 0);
  eq('23a no interest', intr(w).value.c, 0);
  is('23a the working says why', /not due for the year/.test(w.r42.interestLines[0].label), true);
  is('23a the mismatch with Sales is pointed out', w.r42.warnings.some((x) => /Sales has none/.test(x)), true);
  // A working locked before the rule keeps its interest as reviewed.
  eq('23a locked before: as reviewed', E.computeWorkings(d, { ...ctx, lateReversalLegacy: true }).r42.interest.c, upTo(daysBetween(Date.UTC(2024, 4, 20), Date.UTC(2025, 9, 20))));
  // Which locked workings keep it: only one already paid on it, never a lock alone.
  const lock = { status: 'locked', locked_at: '2026-12-31T12:21:04Z' };
  const paid = (o = {}) => [{ side: 'input', createdAt: '2026-12-23T08:30:00Z', deletedAt: null, ...o }];
  is('23a locked, nothing paid: the rule applies', LR.lateReversalLegacyFor(lock, []), false);
  is('23a locked and paid before: kept', LR.lateReversalLegacyFor(lock, paid()), true);
  is('23a output set-off only: the rule applies', LR.lateReversalLegacyFor(lock, paid({ side: 'output' })), false);
  is('23a set-off removed: the rule applies', LR.lateReversalLegacyFor(lock, paid({ deletedAt: '2026-12-24T00:00:00Z' })), false);
  is('23a paid after the rule: the rule applies', LR.lateReversalLegacyFor(lock, paid({ createdAt: '2027-01-02T00:00:00Z' })), false);
  is('23a not locked: the rule applies', LR.lateReversalLegacyFor({ status: 'verified' }, paid()), false);
  // b. A whole year reversed in March: each month carries interest to the March return only.
  d = year(); rev(d, { mar: 1200 });
  d.portal.monthMeta.mar = { source: 'as_filed_3b', filedDate: '2025-04-25' };
  w = E.computeWorkings(d, ctx);
  eq('23b April interest to the filing of March', w.r42.periods[0].interest.c, upTo(daysBetween(Date.UTC(2024, 4, 20), Date.UTC(2025, 3, 25))));
  eq('23b March none', w.r42.periods[11].interest.c, 0);
  is('23b Payables says only the delay is left', /only interest for the delay/.test(intr(w).label), true);
  // c. Reversed ahead: no interest.
  d = year(); rev(d, { apr: 1200 });
  eq('23c reversed ahead, no interest', E.computeWorkings(d, ctx).r42.interest.c, 0);
  // d. The final is higher and March already reversed it: no true-up interest.
  d = year({ partA: 960000, partBExempt: 240000 }); rev(d, { ...all(100), mar: 1300 });
  w = E.computeWorkings(d, ctx);
  eq('23d nothing still due', w.r42.payable.c, 0);
  eq('23d no interest', w.r42.interest.c, 0);
  // e. The final is half the provisional, nothing reversed: interest on half of each month.
  d = year({ partA: 1140000, partBExempt: 60000 });
  w = E.computeWorkings(d, ctx);
  eq('23e still due', w.r42.payable.c, 600);
  eq('23e interest runs on what is still due', w.r42.interestLines.filter((l) => l.days > 0).reduce((s, l) => s + l.base.c, 0), 600);
  eq('23e April on its half', w.r42.periods[0].interest.c, upTo(daysBetween(Date.UTC(2024, 4, 20), Date.UTC(2025, 9, 20)) / 2));
}

// 24. The final reversal typed over the computed one (§71).
{
  const over = (c, i = 0) => ({ t: { i, c, s: null, x: 0 }, reason: 'Purchases for taxable sales identified', computed: { i: 0, c: 1200, s: 1200, x: 0 }, by: 'A', at: '2025-12-01T00:00:00Z' });
  const on = (o42, o43, more = {}) => { const d = year(); Object.assign(d.gstr9.r42, { over42: o42, over43: o43, ...more }); return d; };
  const line = (w, k) => w.payables.input.components.find((c) => c.key === k)?.value.c ?? 0;
  const lineSum = (ls, f) => Math.round(ls.reduce((s, l) => s + f(l), 0) * 100) / 100;
  // a. Lower than computed, nothing reversed: 7C, Payables and interest follow; the computed one stays.
  let w = E.computeWorkings(on(over(600)), ctx);
  eq('24a 7C is the typed figure', w.g9.t7.C.c, 600);
  eq('24a SGST follows CGST', w.g9.t7.C.s, 600);
  eq('24a computed stays shown', w.r42.annual.final.c, 1200);
  eq('24a Payables', line(w, 'r42'), 600);
  eq('24a interest only on the typed figure', lineSum(w.r42.interestLines.filter((l) => l.days > 0), (l) => l.base.c), 600);
  eq('24a interest is half the computed one', line(w, 'r42Interest'), E.computeWorkings(year(), ctx).r42.interest.c / 2);
  // b. Typed nil: nothing due, no interest.
  w = E.computeWorkings(on(over(0)), ctx);
  eq('24b nil 7C', w.g9.t7.C.c, 0);
  eq('24b nothing in Payables', line(w, 'r42') + line(w, 'r42Interest'), 0);
  // c. Higher than computed: the excess is a true-up from 1 April.
  w = E.computeWorkings(on(over(1500)), ctx);
  eq('24c true-up', w.r42.trueUp.c, 300);
  eq('24c still due', line(w, 'r42'), 1500);
  // d. A head the working had nothing on: from 1 April.
  w = E.computeWorkings(on(over(1200, 100)), ctx);
  eq('24d IGST typed', w.g9.t7.C.i, 100);
  eq('24d IGST interest from 1 April', w.r42.interestTrueUp.i, Math.round(100 * 0.18 * w.r42.trueUpInterestDays / 365 * 100) / 100);
  // e. The switch or the turnover method off: a typed final counts all the same, 7D stays as typed on Table 7.
  let d = on(over(600), null, { enabled: false });
  d.gstr9.t7.r42 = { i: 0, c: 999, s: null, x: 0 }; d.gstr9.t7.r43 = { i: 0, c: 77, s: null, x: 0 };
  w = E.computeWorkings(d, ctx);
  eq('24e switched off: 7C', w.g9.t7.C.c, 600);
  eq('24e switched off: 7D as typed', w.g9.t7.D.c, 77);
  eq('24e switched off: Payables', line(w, 'r42'), 600);
  eq('24e turnover method off', line(E.computeWorkings(on(over(600), null, { turnover: false }), ctx), 'r42'), 600);
  // f. No reason, or a minus: does not count.
  eq('24f no reason', E.computeWorkings(on({ ...over(600), reason: 'x' }), ctx).g9.t7.C.c, 1200);
  eq('24f minus', E.computeWorkings(on(over(-5)), ctx).g9.t7.C.c, 1200);
  // g. Rule 43 with no asset: shared evenly over the months, each from its due date.
  w = E.computeWorkings(on(null, over(120)), ctx);
  eq('24g 7D', w.g9.t7.D.c, 120);
  eq('24g April share', w.r43.periods[0].need.c, 10);
  eq('24g Payables', line(w, 'r43'), 120);
  is('24g interest runs', line(w, 'r43Interest') > 0, true);
  // h. Taken off: the computed figures again.
  eq('24h back', E.computeWorkings(on(null, null), ctx).g9.t7.C.c, 1200);
  // i. No-ITC builder: nothing to type over.
  eq('24i no-ITC builder', E.computeWorkings(on(over(600)), { ...ctx, noItcBuilder: true }).g9.t7.C.c, 0);
  // j. GSTR-9C does not say the ratio gave a typed figure.
  const base = { financialYear: FY, on: true, t7C: w.g9.t7.C, t7D: w.g9.t7.D, payable42: w.r42.payable, payable43: w.r43.payable, interest42: w.r42.interest, interest43: w.r43.interest, postingPeriod: '09/2025', builderR42: w.builderRev.r42, builderR43: w.builderRev.r43 };
  is('24j reason line', /ratio/.test(RS.rule4243Reason({ ...base, typed: true }).lines[0]), false);
  // k. Carpet area: the typed figure is shared by period; 7C, Payables, interest and the books' reversal follow.
  const C = await load('src/lib/gstr9/builderCarpet.ts');
  const z = { i: 0, c: 0, s: 0, x: 0 };
  const per = (m, period, rev) => ({ key: m, label: m, months: [m], period, ratio: 0.5, c2: { i: 0, c: 1000, s: 1000, x: 0 }, t2: z, cg: z, te: z, reversed: { i: 0, c: rev, s: rev, x: 0 }, reversed42Typed: null, reversed43Typed: null, notUtilised: false });
  const run = (typed42) => C.computeCarpetYear({ postingPeriod: '09/2025', periods: [per('apr', '04/2024', 100), per('may', '05/2024', 500)], typed42 });
  let y = run({ i: 0, c: 700, s: 700, x: 0 });
  eq('24k carpet computed', y.computed42.c, 1000);
  eq('24k carpet 7C', y.t7C.c, 700);
  eq('24k carpet still due', y.payable42.c, 100);
  eq('24k books reverse as much less', y.typedLess[0].c + y.typedLess[1].c, -300);
  y = run(null);
  eq('24k carpet untouched', y.t7C.c, 1000);
  eq('24k carpet no change to the books', y.typedLess[0].c, 0);
  y = run(z);
  eq('24k carpet nil', y.t7C.c + y.payable42.c + y.interest.c, 0);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

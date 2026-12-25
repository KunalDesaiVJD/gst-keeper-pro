#!/usr/bin/env node
// ITC on RCM goes with the payment (§33 of docs/GSTR9_9C_WORKINGS.md, Kunal 25 Dec 2026): what this FY's GSTR-3Bs did
// not pay is out of every ITC figure of GSTR-9 / 9C, stays payable, and comes into the next FY's working when paid.
//
//   node scripts/verify-gstr9-rcm-paid.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, R] = await Promise.all(['engine', 'defaults', 'rcmPaid'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.006 : got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const MONTHS = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const base = { clientName: 'X', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const tx = (c, i = 0) => ({ i, c, s: c, x: 0 });
const cat = (id, rate, months, extra = {}) => ({
  id, name: id, rate, supplyType: 'intra', itcTable: '6C',
  months: Object.fromEntries(MONTHS.map((m) => [m, typeof months[m] === 'object' ? months[m] : { taxable: months[m] ?? 0 }])), ...extra,
});
/** A client with 10,000 + 10,000 of other ITC, both in the books and claimed; `paid` is 3.1(d) by month (tax per head, value). */
const make = (cats, paid, { fetched = MONTHS } = {}) => {
  const d = D.emptyDocs();
  d.purchases.rows = [{ id: 'p1', ledger: 'Purchase 18%', section: 'purchase', taxable: 20000 / 0.18, rate: 18, igst: 0, cgst: 10000, sgst: null, cess: 0 }];
  d.duties_input.months.apr.purchase = tx(10000);
  d.rcm.categories = cats;
  let rcmC = 0;
  fetched.forEach((m) => {
    d.portal.monthMeta[m] = { source: 'extension' };
    const [c, t] = paid[m] ?? [0, 0];
    rcmC += c;
    d.portal.months[m].rcm = { t, i: 0, c, s: c, x: 0 };
    const other = m === 'apr' || (fetched.length === 4 && m === 'jun') ? 10000 : 0;
    d.portal.months[m].itcExclRcm = tx(other);
    d.portal.months[m].itc4aTotal = tx(other + c);
  });
  d.portal.gstr9.t6A = tx(10000 + rcmC);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  return d;
};
const line = (w, k) => w.diffs.find((x) => x.key === k);

// 1. The client of 25 Dec 2026: quarterly GSTR-3Bs, three expenses, two March advocate bills (11,000 at 18%) not in the 3B.
const om = () => [
  cat('freight', 5, { apr: 5040, may: 14171.69, jun: 19160, jul: 7070, aug: 5160, sep: 5620, oct: 7680, nov: 1450, dec: 4890, jan: 5380, feb: 3600, mar: 4350 }),
  cat('advocate', 18, { apr: 21500, feb: 21900, mar: 11000 }),
  cat('tempo', 5, { apr: 14290, may: 13970, jun: 14420, jul: 14020, aug: 14600, sep: 14110, oct: 14360, nov: 14605, dec: 14340, jan: 15040, feb: 14530, mar: 14000 }),
];
const omPaid = { jun: [3962, 102552], sep: [1514, 60580], dec: [1433, 57325], mar: [3394, 78800] };
const omCtx = { ...base, quarterlyEnds: ['jun', 'sep', 'dec', 'mar'] };
{
  const d = make(om(), omPaid, { fetched: ['jun', 'sep', 'dec', 'mar'] });
  const w = E.computeWorkings(d, omCtx);
  is('1 books RCM unchanged', w.rcm.partB.c, 11292.42);
  is('1 6C = what the returns paid', w.g9.t6.C_is.c, 10303);
  is('1 6C value near 4G', Math.abs(w.rcm.byItcTable['6C'].t - 299257) < 10, true);
  is('1 left out: the advocate bills', Object.keys(w.rcm.unpaid.byCategory).join(), 'advocate');
  is('1 left out CGST', w.rcm.unpaidItc.c, 989.42);
  is('1 6B inputs, input services not squeezed', w.g9.t6.B_is.c, 0);
  is('1 6(O) ties to 6A2', w.g9.t6.O.c, 20303);
  is('1 7J = books', w.itc.residual.c, 0);
  is('1 7J', w.g9.t7J.c, 20303);
  is('1 Table 13 nil', w.g9.t13.c, 0);
  is('1 8C nil', w.g9.t8.C.c, 0);
  is('1 9C 12A', w.gstr9c.t12.A.c, 20303);
  is('1 9C 12C', w.gstr9c.t12.C.c, 0);
  is('1 9C 12F', w.gstr9c.t12.F.c, 0);
  is('1 9C Table 14 RCM row', w.c14.rows.P.c, 10303);
  is('1 9C 14T', w.c14.T.c, 0);
  is('1 P&L against Duties & Taxes ties', w.purchases.diffVsDt.c, 0);
  is('1 Annexure-2 RCM ITC', w.ann2.A1.c, 10303);
  is('1 liability kept: Annexure-1', w.ann1.D.c, 11292.42);
  is('1 liability kept: the March line', line(w, 'rcm.mar').diff.c, 989.5);
  const old = E.computeWorkings(d, { ...omCtx, rcmPaidLegacy: true });
  is('1 earlier rule: 6C the whole books RCM', old.g9.t6.C_is.c, 11292.42);
  is('1 liability the same under both rules', w.payables.output.payable.c, old.payables.output.payable.c);
}

// 2. Nothing unpaid: rounding within the tolerance moves nothing.
{
  const w = E.computeWorkings(make([cat('gta', 5, { mar: 10010 })], { mar: [250, 10010] }), base);
  is('2 6C the books', w.g9.t6.C_is.c, 250.25);
  is('2 nothing left out', w.rcm.unpaidItc.c, 0);
}

// 3. March paid in March's GSTR-3B (filed in April) is paid; April to March timing inside the year is paid too.
{
  const w = E.computeWorkings(make([cat('gta', 5, { may: 40000, mar: 40000 })], { sep: [1000, 40000], mar: [1000, 40000] }), base);
  is('3 late within the year', w.rcm.unpaidItc.c, 0);
  is('3 6C', w.g9.t6.C_is.c, 2000);
}

// 4. A month whose GSTR-3B is not fetched is not "unpaid".
{
  const w = E.computeWorkings(make([cat('gta', 5, { may: 40000, mar: 40000 })], { may: [1000, 40000] }, { fetched: MONTHS.slice(0, 6) }), base);
  is('4 not worked out', w.rcm.unpaidItc.c, 0);
  is('4 says which month', w.rcm.unpaid.missing.join(), 'mar');
}

// 5. Mixed expenses: 6D goods transport short, legal fees with no ITC; typed figures decide which.
{
  const cats = [cat('gta', 5, { mar: 40000 }, { itcTable: '6D' }), cat('blocked', 18, { mar: 10000 }, { itcTable: 'none' })];
  const w = E.computeWorkings(make(cats, { mar: [900, 10000] }), base);
  is('5 the 1,000 entry is the one unpaid', w.rcm.unpaid.byCategory.gta?.c, 1000);
  is('5 6D nil', w.g9.t6.D_is.c, 0);
  is('5 books and 3B ITC on RCM tie', w.dti.rcmDiff.c, 0);
  const w2 = E.computeWorkings(make(cats, { mar: [1000, 40000] }), base);
  is('5 No ITC expense unpaid: ITC untouched', w2.g9.t6.D_is.c, 1000);
  is('5 nothing for the next FY', R.rcmCarried(cats, w2.rcm.unpaid).length, 0);
  is('5 books and 3B ITC on RCM tie again', w2.dti.rcmDiff.c, 0);
  const typed = [{ ...cats[0], unpaidTax: 0 }, cats[1]];
  const w3 = E.computeWorkings(make(typed, { mar: [900, 10000] }), base);
  is('5 typed nil on gta', w3.g9.t6.D_is.c, 1000);
  is('5 the rest is shown as not placed', w3.rcm.unpaid.left.c, 100);
  const w4 = E.computeWorkings(make([{ ...cats[0], unpaidTax: 500 }, cats[1]], { mar: [1650, 40000] }), base);
  is('5 typed 500 = 250 a head', w4.g9.t6.D_is.c, 750);
}

// 6. Tax under the wrong head is paid, not unpaid.
{
  const d = make([cat('gta', 5, { mar: 40000 })], {});
  d.portal.months.mar.rcm = { t: 40000, i: 2000, c: 0, s: 0, x: 0 };
  const w = E.computeWorkings(d, base);
  is('6 wrong head', w.rcm.unpaidItc.c, 0);
  is('6 said on screen', w.rcm.unpaid.offset.c, 1000);
}

// 7. The next FY: brought in, paid in June 2026's GSTR-3B with this year's own RCM.
{
  const prev = om();
  const w0 = E.computeWorkings(make(prev, omPaid, { fetched: ['jun', 'sep', 'dec', 'mar'] }), omCtx);
  const carried = R.rcmCarried(prev, w0.rcm.unpaid);
  is('7 one expense carried', carried.length, 1);
  is('7 June from the set-off', R.rcmPaymentOf([{ side: 'output', method: 'gstr3b', gstr3bTable: '3.1(d)', gstr3bPeriod: '06/2026' }], '2026-27').month, 'jun');
  const row = R.carriedCategory(carried[0], 'n1', 'prev_3b', 'jun', '2025-26');
  const next = { ...base, financialYear: '2026-27' };
  const w = E.computeWorkings(make([cat('gta', 5, { jun: 40000 }), row], { jun: [1989.42, 50999] }), next);
  is('7 6C holds both', w.g9.t6.C_is.c, 1989.42);
  is('7 the June line ties', Math.abs(line(w, 'rcm.jun').diff.c) < 0.01, true);
  is('7 nothing unpaid', w.rcm.unpaidItc.c, 0);
  is('7 books ITC ties to 7J', w.itc.residual.c, 0);
  is('7 6A1 not used', w.g9.t6.A1.c, 0);
  // This year's own RCM short is not hidden by last year's payment.
  const w2 = E.computeWorkings(make([cat('gta', 5, { jun: 40000 }), row], { jun: [989.42, 10999] }), next);
  is('7 this year\'s own 1,000 unpaid', w2.rcm.unpaid.byCategory.gta?.c, 1000);
  // Paid by DRC-03: ITC only.
  const drc = R.carriedCategory(carried[0], 'n2', 'prev_drc03', 'jun', '2025-26');
  const d3 = make([cat('gta', 5, { jun: 40000 }), drc], { jun: [1000, 40000] });
  d3.portal.months.jun.itc4aTotal = tx(1989.42);
  d3.portal.gstr9.t6A = tx(11989.42);
  const w3 = E.computeWorkings(d3, next);
  is('7 DRC-03: ITC in 6C', w3.g9.t6.C_is.c, 1989.42);
  is('7 DRC-03: not in Part B', w3.rcm.partB.c, 1000);
  is('7 DRC-03: Annexure-1 without it', w3.ann1.D.c, 1000);
  is('7 DRC-03: books and 3B ITC tie', w3.dti.rcmDiff.c, 0);
  is('7 DRC-03: 7J ties', w3.itc.residual.c, 0);
}

// 8. Rule 42: a tagged expense counts only what was paid.
{
  const d = make([cat('gta', 5, { mar: 40000 }, { use: 't2' })], { mar: [400, 16000] });
  const w = E.computeWorkings(d, base);
  is('8 6C', w.g9.t6.C_is.c, 400);
}

// 9. Workings checked before the rule keep their reading.
is('9 locked before', R.rcmPaidLegacyFor({ status: 'locked', locked_at: '2026-12-20T00:00:00Z' }), true);
is('9 verified before', R.rcmPaidLegacyFor({ status: 'in_progress', verified_at: '2026-12-20T00:00:00Z' }), true);
is('9 in progress', R.rcmPaidLegacyFor({ status: 'in_progress' }), false);
is('9 locked after', R.rcmPaidLegacyFor({ status: 'locked', locked_at: '2026-12-26T00:00:00Z' }), false);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

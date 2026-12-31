#!/usr/bin/env node
// GSTR-9: tax paid in excess last year and adjusted by paying less in this year's GSTR-3B (Kunal, 31 Dec 2026; §62 of
// docs/GSTR9_9C_WORKINGS.md). It closes the line and leaves Payables; any other shortfall stays a hard stop. Made-up figures.
//
//   node scripts/verify-gstr9-prev-excess.mjs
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
const B = await load('src/lib/gstr9/bvpRule.ts');
const X = await load('src/lib/gstr9/prevExcess.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const has = (label, got, re) => is(label, re.test(got ?? '') || got, true);
const v = (t, i = 0, c = 0, s = c) => ({ t, i, c, s, x: 0 });
const ctx = { clientName: 'CLIENT', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', activeMonths: ['apr', 'may', 'jun', 'dec'] };
const by = { by: 'T', at: '2026-12-31T06:00:00Z' };

// Books 10,000 a head in each of four months; April's GSTR-3B paid 2,000 less a head.
const working = ({ paid = { apr: 8000, may: 10000, jun: 10000, dec: 10000 }, filed = {}, lines = {}, table4 = 'books' } = {}) => {
  const d = D.emptyDocs();
  let total = 0;
  for (const [m, c] of Object.entries(paid)) {
    d.portal.months[m] = { ...d.portal.months[m], outTax: { i: 0, c, s: c, x: 0 } };
    d.portal.monthMeta[m] = { source: 'as_filed_3b', status: 'Filed', filedDate: filed[m] ?? null };
    d.duties_output.months[m].sales = { i: 0, c: 10000, s: null, x: 0 };
    total += c;
  }
  const p = d.portal.gstr9;
  p.table4.b2b = v(444444.44, 0, 40000);
  for (const h of ['cgst', 'sgst']) p.table9[h] = { ...p.table9[h], payable: total, cash: total };
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-15T00:00:00Z', arn: null, filedDate: null };
  d.sales.partA = [{ id: 'a', ledger: 'Sales', taxable: 444444.44, rate: 18, igst: 0, cgst: 40000, sgst: null, cess: 0, category: 'b2b', supplyType: 'intra' }];
  for (const [k, l] of Object.entries(lines)) d.justifications.lines[k] = { ...by, ...l };
  return d;
};
const run = (d, c = ctx) => { const w = E.computeWorkings(d, c); return { w, at: (k) => w.diffs.find((x) => x.key === k), open: w.diffs.filter((x) => x.open).map((x) => x.key) }; };
const TEXT = 'CGST/SGST Rs. 2000 excess paid during FY 2024-25, adjusted in FY 2025-26';
const why = (n, text = TEXT, disposition = 'prev_excess') => ({ disposition, text, diffAt: v(0, 0, n) });
const pay = (r) => [r.w.payables.totals.balance.c, r.w.payables.totals.balance.s].map(Math.round);
const t11 = (r) => Math.round((r.w.c9 ?? r.w.gstr9c).t11.unpaid.c);

{
  const r = run(working());
  is('unexplained: the year\'s line is open', r.at('dto.year').open, true);
  is('... and 2,000 a head waits in Payables', pay(r), [2000, 2000]);
}
{
  const r = run(working({ lines: { 'dto.year': why(2000) } }));
  is('the reason closes the year\'s line, no month named: April alone is short by it', [r.at('dto.year').bvp.problem, r.at('dto.year').open], [null, false]);
  is('Annexure-1 paid closes with it', r.at('ann1.paid').open, false);
  is('GSTR-9C 9R reads the same remark', r.at('gstr9c.9R')?.open ?? false, false);
  is('nothing is left to pay', pay(r), [0, 0]);
  is('... and no line asks for a set-off', !!r.at('pay.balance'), false);
  is('Annexure-3 adds up', Math.round(r.w.ann3.clause9.c + r.w.ann3.prevExcess.c - r.w.ann3.total.c), 0);
  is('4N vs Table 9 is asked nothing the reason did not answer', [r.at('g9.4n9').open, r.at('g9.4n9').untied ?? false], [false, false]);
  is('nothing else is open for it', r.open.filter((k) => /^(dto|ann1|g9\.4n9|gstr9c\.9R)/.test(k)), []);
  is('GSTR-9C Table 11: 2,000 before, nil now', [t11(run(working())), t11(r)], [2000, 0]);
}
{
  const r = run(working({ lines: { 'dto.year': why(2000, 'Last year excess tax adjusted in GSTR-3B of April 2025'), 'ann1.paid': why(2000, 'old words', 'paid_more') } }));
  is('April named', r.at('dto.year').open, false);
  is('an older wrong reason on Annexure-1 does not hold it up', [r.at('ann1.paid').open, pay(r)], [false, [0, 0]]);
}
{
  const r = run(working({ lines: { 'dto.apr': why(2000) } }));
  is('the reason on the month alone', [r.at('dto.year').open, r.at('ann1.paid').open, pay(r)], [false, false, [0, 0]]);
  const both = run(working({ lines: { 'dto.apr': why(2000), 'dto.year': why(2000), 'ann1.paid': why(2000) } }));
  is('on month, year and Annexure-1: taken off once', [both.w.ann3.prevExcess.c, ...pay(both)], [-2000, 0, 0]);
}

// ---- it is not a way to pass a shortfall
const refused = (label, opts, re, key = 'dto.year', c = ctx) => {
  const r = run(working(opts), c);
  is(`${label}: stays open`, r.at(key).open, true);
  has('   and says why', r.at(key).bvp.problem, re);
  is('   Payables still asks for the tax', pay(r)[0] > 0, true);
};
refused('previous FY not named', { lines: { 'dto.year': why(2000, 'Adjusted in April 2025') } }, /FY 2024-25/);
refused('a month that is not short', { lines: { 'dto.year': why(2000, 'Excess of FY 2024-25 adjusted in GSTR-3B of June 2025') } }, /Apr/);
const two = { apr: 8000, may: 9500, jun: 10000, dec: 10000 };
refused('two months short, none named', { paid: two, lines: { 'dto.year': why(2500) } }, /Name the GSTR-3B month/);
refused('April named, May short too', { paid: two, lines: { 'dto.year': why(2500, 'Excess of FY 2024-25 adjusted in April 2025') } }, /2,000\.00 CGST less/);
refused('adjusted in December: after 30 November', { paid: { apr: 10000, may: 10000, jun: 10000, dec: 8000 }, lines: { 'dto.year': why(2000, 'Excess of FY 2024-25 adjusted in December 2025') } }, /30 November/);
refused('April\'s GSTR-3B filed after 30 November', { filed: { apr: '2025-12-04' }, lines: { 'dto.year': why(2000, 'Excess of FY 2024-25 adjusted in April 2025') } }, /30 November/);
{
  const r = run(working({ paid: { apr: 12000, may: 10000, jun: 10000, dec: 10000 }, lines: { 'dto.year': { ...why(-2000) } } }));
  has('return pays more: the wrong reason', r.at('dto.year').bvp.problem, /pays no less tax/);
}
{
  // May's 2,000 is timing: it is no evidence of last year's excess.
  const r = run(working({ paid: { apr: 9000, may: 8000, jun: 11000, dec: 10000 }, lines: { 'dto.may': { disposition: 'timing', text: 'Paid in June', diffAt: v(0, 0, 2000) }, 'dto.year': why(2000, 'Excess of FY 2024-25 adjusted in May 2025') } }));
  is('a month closed as timing is no evidence', r.at('dto.year').open, true);
}
{
  const split = (c) => ({ text: 'FY 2024-25 excess adjusted in April 2025; the rest by DRC-03 ARN AD2401260000001', diffAt: v(0, 0, 2500), split: [{ disposition: 'prev_excess', amount: v(0, 0, c) }, { disposition: 'drc03', amount: v(0, 0, 2500 - c) }] });
  const r = run(working({ paid: two, lines: { 'dto.year': split(2000) } }));
  is('split with a DRC-03: only the 500 is left to pay', [r.at('dto.year').open, r.at('dto.year').untied, ...pay(r)], [false, true, 500, 500]);
  is('... more than April adjusted is refused', run(working({ paid: two, lines: { 'dto.year': split(2300) } })).at('dto.year').open, true);
}
{
  // The GSTR-1 full, only the GSTR-3B less: Table 4 shows more tax than Table 9 and the same words answer it.
  const r = run(working({ lines: { 'g9.4n9': why(2000) } }));
  is('4N vs Table 9 closes on its own reason', r.at('g9.4n9').open, false);
}
is('offered on output tax lines only', ['dto.apr', 'dto.year', 'ann1.paid', 'g9.4n9', 'rcm.year', 'dti.year', 'itc.books', 'out.b2b'].filter((k) => B.bvpDispositionsFor(k).some((o) => o.key === 'prev_excess')), ['dto.apr', 'dto.year', 'ann1.paid', 'g9.4n9']);
is('months: "may be" is not May, March 2025 is not this year', [X.monthsNamed('may be adjusted, paid in March 2025', 2025), X.monthsNamed('Apr-25 and 05/2025', 2025), X.monthsNamed('FY 2024-25 Rs. 2000', 2025)], [[], ['apr', 'may'], []]);
is('previous FY words', ['FY 2024-25', '24-25', 'Previous Year Excess', 'last FY', 'FY 2025-26', 'adjusted'].map((t) => X.namesPrevFy(t, '2024-25')), [true, true, true, true, false, false]);
is('October to December is filed too late', X.inTimeForPrevFy('dec', null, 2025), false);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);

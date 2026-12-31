#!/usr/bin/env node
// ITC reco in plain words (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §49): the summary says what the workings, the
// reason and Payables say, and its rows add up.
//
//   node scripts/verify-gstr9-itc-plain.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, P] = await Promise.all(['src/lib/gstr9/engine.ts', 'src/lib/gstr9/defaults.ts', 'src/lib/gstr9/itcPlain.ts'].map(load));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const T = (i = 0, c = 0, s = c, x = 0) => ({ i, c, s, x });
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };

// IGST claimed 49,060.11 above the books with 825 of the books' ITC claimed next year; CGST / SGST 68,240.70 below;
// last year's ITC of 1,61,520 in April's GSTR-3B.
const BOOKS = T(1000000, 1000000);
const make = () => {
  const d = D.emptyDocs();
  d.duties_input.months.apr.purchase = BOOKS;
  d.duties_input.lastYearEffect = T(0, 161520);
  d.duties_input.months.dec.purchase = T(0, 100000);
  const claimed = { apr: T(1049060.11, 1000000 + 161520), dec: T(0, 100000 - 68240.7) };
  Object.entries(claimed).forEach(([m, v]) => {
    d.portal.months[m].itc4aTotal = v;
    d.portal.months[m].itcExclRcm = v;
    d.portal.monthMeta[m] = { source: 'extension', status: 'Filed' };
  });
  d.purchases.rows = [{ id: 'a', ledger: 'Purchase', section: 'purchase', supplyType: 'inter', rate: 18, head: null, taxable: 1, igst: 1000000, cgst: 1100000, sgst: 1100000, cess: 0 }];
  d.gstr9.t13 = T(825, 42228.7);
  return d;
};
const run = (d) => { const w = E.computeWorkings(d, ctx); return { w, p: P.itcPlain(w) }; };
const row = (p, key) => [...p.figures, ...p.difference, ...p.outcome].find((r) => r.key === key)?.value;
/** Books + more − less = claimed, and what happens adds up to the difference, on every head. */
const addsUp = (w, p) => ['i', 'c', 's', 'x'].every((h) => {
  const v = (k) => row(p, k)?.[h] ?? 0;
  const top = Math.abs(v('books') + v('more') - v('less') - v('claimed')) < 0.01;
  const steps = !row(p, 'g3b') || Math.abs(v('g3b') - v('lastYear') - v('reversed') + v('otherItc') - v('claimed')) < 0.01;
  const net = v('drc03') + v('reversedNext') - v('next') - v('lapsed') + v('rounding') + Math.sign(w.itc.residual[h]) * v('open');
  return top && steps && Math.abs(net - (v('more') - v('less'))) < 0.01;
});

{
  const d = make();
  let { w, p } = run(d);
  is('the difference is the working’s own', [row(p, 'more'), row(p, 'less')], [T(49060.11), T(0, 68240.7)]);
  is('without a reason, all of it is unexplained and stops sign-off', [row(p, 'open'), p.todo.some((t) => t.tone === 'stop')], [T(49060.11, 68240.7), true]);
  is('it adds up before the reason', addsUp(w, p), true);

  const line = w.diffs.find((x) => x.key === 'itc.books');
  d.justifications.lines['itc.books'] = {
    text: 'Paid through DRC-03; the rest is claimed next year or left out as time barred', diffAt: line.diff, by: 'A', at: '2026-12-30T00:00:00Z',
    split: [
      { disposition: 'drc03', amount: { t: 0, ...T(49885) } },
      { disposition: 't13', amount: { t: 0, ...T(-825, 42228.7) } },
      { disposition: 'lapsed', amount: { t: 0, ...T(0.11, 26012) } },
    ],
  };
  ({ w, p } = run(d));
  is('the line is closed by it', w.diffs.find((x) => x.key === 'itc.books').open, false);
  is('claimed next year is Table 13', row(p, 'next'), T(825, 42228.7));
  is('lapsed', row(p, 'lapsed'), T(0, 26012));
  is('paid back is the reason’s 49,885, not 49,060.11', row(p, 'drc03'), T(49885));
  is('Payables carries the same', p.payablesGap, null);
  is('it adds up after the reason', addsUp(w, p), true);
  is('what is left to do names the DRC-03', p.todo.filter((t) => t.tone === 'do').map((t) => t.text), ['Pay IGST 49,885.00 by DRC-03 with interest, and record it on Payables.']);
  is('in words', p.words, [
    'IGST: claimed 49,060.11 more than the books. 825.00 of the books’ ITC is claimed next year, so 49,885.00 is to be paid back by DRC-03.',
    'CGST and SGST (each): claimed 68,240.70 less than the books. 42,228.70 of the books’ ITC is claimed next year and 26,012.00 has lapsed.',
  ]);
}
{
  const d = make();
  delete d.portal.monthMeta.dec; d.portal.months.dec.itc4aTotal = T(); d.portal.months.dec.itcExclRcm = T(); d.duties_input.months.dec.purchase = T();
  d.purchases.rows[0].cgst = 1000000; d.purchases.rows[0].sgst = 1000000;
  d.portal.months.apr.itc4aTotal = BOOKS; d.portal.months.apr.itcExclRcm = BOOKS;
  d.duties_input.lastYearEffect = T(); d.gstr9.t13 = T();
  const { p } = run(d);
  is('books and GSTR-3B equal: nothing to do', [p.ties, p.todo, p.words, p.difference, p.outcome], [true, [], [], [], []]);
}
{
  // Partial-ITC builder (§48): 60% residential, books 10,000, April's GSTR-3B claimed 10,000 and reversed 4,000 of the 6,000.
  const d = D.emptyDocs();
  d.duties_input.months.apr.purchase = T(0, 10000);
  d.portal.months.apr = { ...d.portal.months.apr, itc4aTotal: T(0, 10000), itc4b1: T(0, 4000), itc4b2: T(), itcExclRcm: T(0, 6000) };
  d.portal.monthMeta.apr = { source: 'as_filed_3b' };
  const run2 = () => { const w = E.computeWorkings(d, { ...ctx, partialItcBuilder: true, builderCarpet: { projects: [], profile: { residential: 600, commercial: 400 } } }); return { w, p: P.itcPlain(w) }; };
  let { w, p } = run2();
  is('builder: books, less the residential reversal, is this year’s ITC', [row(p, 'bookLedger'), row(p, 'carpet'), row(p, 'books')], [T(0, 10000), T(0, 6000), T(0, 4000)]);
  is('builder: Table 7 has the reversal in full, so the books and the claim agree', [p.ties, row(p, 'claimed')], [true, T(0, 4000)]);
  is('builder: the 2,000 reversed short is still named as to pay', p.todo.filter((t) => t.tone === 'do').map((t) => t.text), ['The GSTR-3Bs reversed too little for the residential area (CGST 2,000.00, SGST 2,000.00): pay it with interest, see Payables.']);
  d.portal.months.apr = { ...d.portal.months.apr, itc4aTotal: T(0, 11000), itc4b1: T(0, 6000), itcExclRcm: T(0, 5000) };
  ({ w, p } = run2());
  d.justifications.lines['dti.year'] = { text: 'Paid through DRC-03 ARN AD241226000000A', disposition: 'drc03', diffAt: w.diffs.find((x) => x.key === 'dti.year').diff };
  ({ w, p } = run2());
  is('builder: a reason the engine does not take for this line leaves it not explained', [w.diffs.find((x) => x.key === 'itc.books').open, row(p, 'open')], [true, T(0, 400)]);
  d.justifications.lines['itc.books'] = { text: 'Paid through DRC-03 ARN AD241226000000A', disposition: 'drc03', diffAt: w.diffs.find((x) => x.key === 'itc.books').diff };
  ({ w, p } = run2());
  is('builder: 1,000 over-claimed is 400 after the reversal, paid back, and Payables agrees', [row(p, 'more'), row(p, 'drc03'), p.payablesGap], [T(0, 400), T(0, 400), null]);
}
{
  // Last year's excess ITC given back by a minus in 4(A)(5) (docs §80): never worded as ITC claimed.
  const d = make();
  const minus = (n) => { d.portal.months.apr.itc4aTotal = { ...BOOKS, i: 1000000 + n }; d.portal.months.apr.itcExclRcm = { ...BOOKS, i: 1000000 + n }; };
  minus(-50000);
  d.duties_input.lastYearEffect = T(-50000, 0);
  const { p } = run(d);
  is('a minus in 6A1 reads as given back', p.figures.find((r) => r.key === 'lastYear')?.label, 'Add: last year’s excess ITC given back this year');
  const L = await load('src/lib/gstr9/lastYearItc.ts');
  is('a plus still reads as claimed', L.lastYearLabel(T(0, 100)), 'Less: last year’s ITC claimed this year');
  is('both sides are told apart', L.lastYearWords(T(-50000, 100)), "Last year's ITC claimed in this year's GSTR-3Bs (Table 6A1): CGST 100.00, SGST 100.00. Last year's excess ITC given back in this year's GSTR-3Bs, netted as a minus in 4(A)(5) (Table 6A1 as a minus): IGST 50,000.00. This is ITC reversed, not ITC claimed.");
}
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);

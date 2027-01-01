#!/usr/bin/env node
// One layout for every difference of GSTR-9 / 9C, and a reason that reaches 12F / 14T though part of the money is in 12B / 12C
// (docs/GSTR9_9C_WORKINGS.md §86, Kunal 1 Jan 2027). Invented figures only.
//
//   node scripts/verify-gstr9-remark-view.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, V] = await Promise.all(['engine', 'defaults', 'remarkView'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const FY = '2025-26';
// 2. The working.
const GSTIN = '24AAAAA0000A1Z5';
const ctx = { clientName: 'X', gstin: GSTIN, financialYear: FY, noItcBuilder: false, no9c: false };
const tx = (c, i = 0) => ({ i, c, s: c, x: 0 });
const at = (c) => ({ t: 0, i: 0, c, s: c, x: 0 });
const make = (books, claimed, next) => {
  const d = D.emptyDocs();
  d.purchases.rows = [{ id: 'p1', ledger: 'Purchase 18%', section: 'purchase', taxable: (books * 200) / 18, rate: 18, igst: 0, cgst: books, sgst: null, cess: 0 }];
  d.duties_input.months.apr.purchase = tx(books);
  d.portal.gstr9.t6A = tx(claimed);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d.gstr9.t13 = tx(next);
  return d;
};
const line = (w, k) => w.diffs.find((x) => x.key === k);
const split = (parts) => parts.map(([disposition, c]) => ({ disposition, amount: { i: 0, c, s: c, x: 0 } }));
const say = (d, key, text, c, more = {}) => { d.justifications.lines[key] = { text, diffAt: at(c), by: 'A', at: '2026-12-20T00:00:00Z', ...more }; };
const opts = { tolerance: 10, financialYear: FY };
const adds = (v) => ['i', 'c', 's', 'x'].every((h) => Math.abs(v.diff[h] - v.causes.reduce((a, c) => a + c.amount[h], 0) - v.left[h]) < 0.011);

// Books 10,000, GSTR-3B 9,000 a head: 700 claimed next FY (Table 13, 12C), 300 given up.
{
  const d = make(10000, 9000, 700);
  say(d, 'itc.books', 'ITC of 700 claimed in next FY, 300 lapsed', -1000, { split: split([['t13', 700], ['lapsed', 300]]) });
  const w = E.computeWorkings(d, ctx);
  const f = line(w, 'gstr9c.12F');
  const t = line(w, 'gstr9c.14T');
  is('the reason at ITC reco stands', line(w, 'itc.books').open, false);
  is('12F reads it by itself', [f.open, !!f.shared?.closes], [false, true]);
  is('... only for the part that is its own', /300/.test(f.shared?.words ?? '') && !/700/.test(f.shared?.words ?? ''), true);
  is('... and it is what is filed', w.gstr9c.t13Reasons, f.shared?.words);
  is('... with no ITC claimed next FY in Table 13', /next|2026-27/i.test(w.gstr9c.t13Reasons), false);
  is('14T closes too', t.open, false);
  for (const k of ['itc.books', 'gstr9c.12F', 'gstr9c.14T']) { const v = V.remarkView(line(w, k), w.tolerance); is(`${k}: the rows add up and nothing is left`, [adds(v), v.open], [true, false]); }
  is('CGST and SGST that are the same are one column', V.remarkView(f, w.tolerance).columns.map((c) => c.label), ['CGST, SGST each']);
  is('the paper says the same', /Left: nil\.$/.test(V.walkOnPaper(f, w.tolerance)), true);
}
// The same money on one part, in words that may stand in Table 13: the person's own are read (§67), and the rows say from where.
{
  const d = make(10000, 9000, 700);
  say(d, 'itc.books', 'Bills lost, not claimed', -1000, { split: split([['t13', 700], ['lapsed', 300]]) });
  const w = E.computeWorkings(d, ctx);
  const f = line(w, 'gstr9c.12F');
  const v = V.remarkView(f, w.tolerance);
  is('a part that is 12F brings the person\'s words', [f.open, w.gstr9c.t13Reasons], [false, 'Bills lost, not claimed']);
  is('... and its rows add up', [adds(v), v.open], [true, false]);
}
// A reason that does not come to 12F is not carried.
{
  const d = make(10000, 9000, 500);
  say(d, 'itc.books', 'Checked', -1000, { split: split([['t13', 700], ['lapsed', 300]]) });
  const w = E.computeWorkings(d, ctx);
  is('parts that do not come to 12F are not carried', !!line(w, 'gstr9c.12F').shared?.closes, false);
  is('... and no figure is left unsaid', line(w, 'gstr9c.12F').open || !!line(w, 'gstr9c.12F').shared?.waits, true);
}
// Own words are never replaced.
{
  const d = make(10000, 9000, 700);
  say(d, 'itc.books', 'Checked with the client', -1000, { split: split([['t13', 700], ['lapsed', 300]]) });
  say(d, 'gstr9c.12F', 'ITC of 300 each lapsed, bill lost', -300);
  d.gstr9c.t13Reasons = 'ITC of 300 each lapsed, bill lost';
  const w = E.computeWorkings(d, ctx);
  is('a person\'s words stay', w.gstr9c.t13Reasons, 'ITC of 300 each lapsed, bill lost');
  d.gstr9c.t13Reasons = 'ITC of 300 claimed in next FY';
  say(d, 'gstr9c.12F', 'ITC of 300 claimed in next FY', -300);
  const x = line(E.computeWorkings(d, ctx), 'gstr9c.12F');
  is('stopped words still stop, with the reason at the source offered', [x.open, /300/.test(x.instead?.words ?? '')], [true, true]);
}
// One verdict, the gravest first.
{
  const w = E.computeWorkings(make(10000, 9000, 0), ctx);
  const f = line(w, 'gstr9c.12F');
  const of = (text, more) => V.remarkVerdict(f, text, { ...opts, tolerance: w.tolerance, ...more });
  is('next-FY ITC is stopped', [of('ITC of 1,000 each claimed in next FY').level, of('ITC of 1,000 each claimed in next FY').rule], ['stop', true]);
  is('... said, not stopped, when signed off before the rule', of('ITC of 1,000 each claimed in next FY', { signedBefore: true }).level, 'look');
  is('a blank is stopped', of('Paid by DRC-03 [ARN]').level, 'stop');
  is('figures that do not tally are to be looked at', of('ITC lapsed CGST 400 SGST 400').level, 'look');
  is('figures that tally say so', of('ITC lapsed CGST 1,000 SGST 1,000').level, 'ok');
  is('DRC-03 on ITC claimed short is questioned', of('Excess ITC paid by DRC-03').level, 'look');
  const up = E.computeWorkings(make(9000, 10000, 0), ctx);
  is('lapsed on ITC claimed in excess is questioned', V.remarkVerdict(line(up, 'gstr9c.12F'), 'ITC lapsed', { ...opts, tolerance: up.tolerance }).level, 'look');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

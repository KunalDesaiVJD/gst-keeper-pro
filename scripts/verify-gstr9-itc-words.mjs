#!/usr/bin/env node
// An ITC remark says what its reason holds, on ITC reco and on GSTR-9C 12F / 14T (docs/GSTR9_9C_WORKINGS.md §87, Kunal
// 1 Jan 2027). Invented figures only.
//
//   node scripts/verify-gstr9-itc-words.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({
  stdin: { contents: ['engine', 'defaults', 'remarkView', 'itcClaims', 'remarkTally', 'help', 'helpAnswers'].map((f) => `export * as ${f} from './src/lib/gstr9/${f}';`).join('\n'), resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { engine: E, defaults: D, remarkView: V, itcClaims: C, remarkTally: T, help: H, helpAnswers: A } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const FY = '2025-26';
const said = (t) => C.itcClaims(t, FY).map((c) => [c.kind, c.heads.join(''), c.amount]);

// 1. What the words say.
is('three matters in one sentence', said('IGST 900 excess claimed in Dec.25 to be reversed and 5,900 not claimed, it is lapsed and 700 of CGST/SGST claimed in June 26'),
  [['excess', 'i', 900], ['lapsed', 'i', 5900], ['next', 'cs', 700]]);
is('next FY by its year', said('Claimed in FY 2026-27')[0]?.[0], 'next');
is('excess in 2B, not claimed, is no excess claim', said('Excess ITC reflected in 2B which is not claimed').length, 0);
is('last year given back is last year', said('Excess ITC of FY 2024-25 given back in April 2025')[0]?.[0], 'prev');
is('RCM paid by DRC-03 says nothing about ITC', said('RCM paid through DRC-03').length, 0);
is('words that place nothing', said('Checked with the client, bills awaited').length, 0);
is('a point typed for a comma', T.figuresIn('IGST 11.222.50 lapsed').map((f) => f.amount), [11222.5]);

// 2. The working. Books 10,000 IGST; GSTR-3B 5,000, of which 900 is not in the books: so 5,900 was not claimed.
const ctx = { clientName: 'X', gstin: '24AAAAA0000A1Z5', financialYear: FY, noItcBuilder: false, no9c: false };
const make = (books = 10000, claimed = 5000) => {
  const d = D.emptyDocs();
  d.purchases.rows = [{ id: 'p1', ledger: 'Purchase 18%', section: 'purchase', taxable: (books * 100) / 18, rate: 18, igst: books, cgst: 0, sgst: null, cess: 0 }];
  d.duties_input.months.apr.purchase = { i: books, c: 0, s: 0, x: 0 };
  d.portal.gstr9.t6A = { i: claimed, c: 0, s: 0, x: 0 };
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d.gstr9.t13 = { i: 0, c: 0, s: 0, x: 0 };
  return d;
};
const line = (w, k) => w.diffs.find((x) => x.key === k);
const say = (d, key, text, i, more = {}) => { d.justifications.lines[key] = { text, diffAt: { t: 0, i, c: 0, s: 0, x: 0 }, by: 'A', at: '2027-01-02T00:00:00Z', ...more }; };
const WORDS = 'IGST 900 claimed in excess is to be paid by DRC-03. IGST 5,900 was not claimed in the year and has lapsed.';
{
  const d = make();
  say(d, 'itc.books', WORDS, -5000, { disposition: 'lapsed' });
  const w = E.computeWorkings(d, ctx);
  const b = line(w, 'itc.books');
  is('a lapse alone does not hold the 900 claimed in excess', [b.open, /900\.00/.test(b.bvp.problem ?? '')], [true, true]);
  is('the status says so', E.diffStatus(b, w.tolerance).label, 'Remark and reason differ');
  is('the split the remark tells', b.saysOther?.fix?.map((p) => [p.disposition, p.amount.i]), [['lapsed', 5900], ['drc03', -900]]);
  is('stopped while it is typed', V.wordsWhy(b, WORDS, 'lapsed', null, w), 'The remark and the reason must say the same.');
  is('... and not with the right split', V.wordsWhy(b, WORDS, null, b.saysOther.fix, w), null);
  is('signed off before the rule: left as it is', line(E.computeWorkings(d, { ...ctx, itcWordsLegacy: true }), 'itc.books').open, false);
  const f = H.buildHelp({ docs: d, workings: w }).find((x) => x.lineKey === 'itc.books');
  is('Help offers that split and nothing that drops it', A.answersFor({ docs: d, workings: w }, f).map((x) => x.label), ['Split the reason as the remark says']);

  say(d, 'itc.books', WORDS, -5000, { split: b.saysOther.fix });
  const x = E.computeWorkings(d, ctx);
  is('ITC in excess hidden behind a lapse can be entered', [line(x, 'itc.books').open, line(x, 'itc.books').bvp.problem], [false, null]);
  is('... and the 900 is to be paid', x.payables.input.components.find((c) => c.key === 'drc03Bvp')?.value.i, 900);
  for (const k of ['gstr9c.12F', 'gstr9c.14T']) is(`${k} reads the same reason`, [line(x, k).open, !!line(x, k).shared?.closes], [false, true]);

  // Words of its own on 9C.
  const nine = (text) => { const c = structuredClone(d); say(c, 'gstr9c.12F', text, -5000); c.gstr9c.t13Reasons = text; return line(E.computeWorkings(c, ctx), 'gstr9c.12F'); };
  const other = nine('ITC reversed under Rule 42');
  is('another reason on 12F is not accepted, and the one given is offered', [other.open, !!other.saysOther, /5,900/.test(other.instead?.words ?? '')], [true, true, true]);
  const same = nine('IGST 5,900 lapsed, 900 paid by DRC-03');
  is('the same reason in other words stands', [same.open, !!same.instead], [false, true]);
}
// 3. Table 13 still keeps what is claimed next FY out of the lapse.
{
  const d = make();
  d.gstr9.t13 = { i: 3000, c: 0, s: 0, x: 0 };
  say(d, 'itc.books', WORDS, -5000, { split: [{ disposition: 'lapsed', amount: { i: 5900 } }, { disposition: 'drc03', amount: { i: -900 } }] });
  is('claimed next FY is not lapsed too', /Table 13 says IGST 3,000/.test(line(E.computeWorkings(d, ctx), 'itc.books').bvp.problem ?? ''), true);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

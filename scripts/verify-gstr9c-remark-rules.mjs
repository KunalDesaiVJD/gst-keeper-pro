#!/usr/bin/env node
// What a GSTR-9C remark may and may not say (docs/GSTR9_9C_WORKINGS.md §84, Kunal 1 Jan 2027): this FY's ITC claimed in the next FY
// is no remark in Tables 6, 8, 10 and 13, whichever way it gets there; Table 15 takes it, and last year's ITC. Invented figures only.
//
//   node scripts/verify-gstr9c-remark-rules.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [R, E, D, J, S, T] = await Promise.all(['remarkRules', 'engine', 'defaults', 'gstr9cJson', 'solvedReasons', 'remarkTally'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.006 : JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const FY = '2025-26';
const stops = (t, s) => R.checkRemark(t, s, FY).some((x) => x.level === 'stop');
const notes = (t, s) => R.checkRemark(t, s, FY).filter((x) => x.level === 'note').map((x) => x.rule);

// 1. The words.
for (const t of ['13', '15']) {
  for (const s of ['ITC lapsed and CGST/SGST 7,500 Claimed in Next FY', 'ITC has been claimed in April 2026 GSTR 3B', 'IGST 500 Next Year Claim',
    'ITC of March-26, Direct Claimed in the month of April-26', 'credit taken in the month of june 2026', 'It was claimed in the GSTR-3B of May 2026',
    'ITC to be availed in F.Y. 2026-27', 'ITC of 1,000 will be claimed next year', 'ITC claimed in subsequent FY', 'claimed in GSTR-3B of 06/2026',
    'ITC OF BILLS NOT IN 2B CLAIMED NEXT YEAR', 'CY ITC claimed in next FY', 'ALL ITC REVERSED IN APRIL.26', 'Reversed In June 2026']) is(`${t} ${t === '15' ? 'takes' : 'stops'}: ${s}`, stops(t, s), t !== '15');
  for (const s of ['ITC of a debit note of July 2026 to be paid through DRC 03', 'EXCESS ITC CLAIMED IN JAN-26 PAID IN APR-26', 'not claimed till date', 'not claimed in the next FY either, lapsed',
    'ITC Lapsed', 'ITC of Aug-25 claimed in Dec-25', 'ITC claimed in March 2026', 'Excess ITC claimed, paid by DRC-03 dated 12/08/2026',
    'Excess ITC claimed in FY 2025-26 reversed by DRC-03 in June 2026']) is(`${t} takes: ${s}`, stops(t, s), false);
}
for (const t of ['6', '8', '10']) {
  is(`${t} stops ITC claimed next FY`, stops(t, 'ITC of 500 claimed in April 2026'), true);
  is(`${t} takes RCM paid next FY`, stops(t, 'RCM of FY 2025-26 of 500 paid through GSTR 3B of FY 2026-27'), false);
}
is('6 points to Table 10 / 11', notes('6', 'Invoice of March declared in GSTR-1 of April 2026'), ['next_supply']);
is('6 points to 5B / 5H', notes('6', 'Unbilled revenue of 5,000'), ['own_row']);
is('13 points to 12B', notes('13', 'ITC of FY 2024-25 claimed in April 2025'), ['last_year']);
is('15 takes last year\'s ITC without a word', notes('15', 'ITC of FY 2024-25 claimed in April 2025'), []);
is('15 still points unpaid RCM to Table 10', notes('15', 'RCM payable is pending'), ['rcm_in_itc']);
is('a GSTR-9 line is not restricted', R.remarkStop('itc.books', 'Claimed in next FY', FY), null);
is('the sentence is taken out', R.withoutStopped('13', 'ITC lapsed 500.\nITC 800 claimed in next FY', FY), 'ITC lapsed 500.');
is('one that says two things is left to the person', R.withoutStopped('13', 'ITC lapsed and 800 claimed in next FY', FY), null);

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
const line = (w, k) => w.diffs.find((x) => x.key === `gstr9c.${k}`);
const json = (d, w) => J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w, doc: d.gstr9c, tieGate: false });
const say = (d, key, field, text, c) => { d.justifications.lines[`gstr9c.${key}`] = { text, diffAt: at(c), by: 'A', at: '2026-12-20T00:00:00Z' }; d.gstr9c[field] = text; };
{
  const d = make(10000, 9000, 1000);
  let w = E.computeWorkings(d, ctx);
  is('14T as on the form', w.gstr9c.t14.T.c, -1000);
  is('14T needs no remark', [line(w, '14T').open, line(w, '14T').requiresReason], [false, false]);
  is('... and says where it is reported', E.diffStatus(line(w, '14T'), w.tolerance).label, 'Reported in 12C');
  is('... and files nothing in Table 15', w.gstr9c.t15Reasons, '');
  is('the JSON says Table 15 is blank on purpose', json(d, w).checks.filter((c) => c.table === '15').map((c) => [c.severity, /on purpose/.test(c.message)]), [['warning', true]]);
  say(d, '14T', 't15Reasons', 'ITC of 1,000 each claimed in next FY', -1000);
  w = E.computeWorkings(d, ctx);
  is('such a remark stands on 14T', [line(w, '14T').open, E.diffStatus(line(w, '14T'), w.tolerance).label], [false, 'Justified']);
  is('... tallies with it', T.tallyLine(line(w, '14T'), w.tolerance)?.status, 'tallies');
  is('... is filed in Table 15', w.gstr9c.t15Reasons, 'ITC of 1,000 each claimed in next FY');
  is('... with nothing on Table 15 in the JSON checks', json(d, w).checks.filter((c) => c.table === '15'), []);
  is('... and is not taken off by itself', [S.planSolvedReasons(d, w).clear, S.planSolvedReasons(d, w).tables], [[], []]);
  d.gstr9.t13 = tx(0); d.portal.gstr9.t6A = tx(10000);
  w = E.computeWorkings(d, ctx);
  is('... until 14T is nil', S.planSolvedReasons(d, w).tables, ['t15Reasons']);
}
{
  const d = make(10000, 9000, 700);
  say(d, '12F', 't13Reasons', 'ITC claimed in next FY', -300);
  const w = E.computeWorkings(d, ctx);
  is('on 12F it opens the line', [line(w, '12F').open, E.diffStatus(line(w, '12F'), w.tolerance).label], [true, 'Not for a 9C remark']);
  is('... and stops the JSON', json(d, w).checks.some((c) => c.table === '13' && c.rule === 'REMARK' && c.severity === 'error'), true);
  const old = E.computeWorkings(d, { ...ctx, c9RemarkLegacy: true });
  is('a working locked before is not opened again', !!line(old, '12F').stopped, false);
  is('... but its JSON waits', json(d, old).checks.some((c) => c.rule === 'REMARK' && c.severity === 'error'), true);
  is('no GSTR-9C, no rule', E.computeWorkings(d, { ...ctx, no9c: true }).diffs.some((x) => x.stopped), false);
}
{
  const d = make(10000, 9000, 700);
  let w = E.computeWorkings(d, ctx);
  is('only the rest of 14T is left', line(w, '14T').explained.residual.c, -300);
  is('... and is asked, here or once at its source', line(w, '14T').open || !!line(w, '14T').shared?.waits, true);
  say(d, '14T', 't15Reasons', 'ITC of 300 lapsed', -1000);
  say(d, '12F', 't13Reasons', 'ITC of 300 lapsed', -300);
  w = E.computeWorkings(d, ctx);
  is('a remark on the rest stands', [line(w, '14T').open, line(w, '12F').open], [false, false]);
  say(d, '12F', 't13Reasons', 'ITC of 300 claimed in next FY', -300);
  w = E.computeWorkings(d, ctx);
  is('12F refuses it too', line(w, '12F').open, true);
}
{
  // Right on the GSTR-9 line (7J vs books), never read into GSTR-9C.
  const d = make(10000, 9000, 1000);
  d.gstr9c.t12C = tx(0);
  d.justifications.lines['itc.books'] = { text: 'Claimed in GSTR-3B of April 2026, Table 13', disposition: 't13', diffAt: at(-1000), by: 'A', at: '2026-12-20T00:00:00Z' };
  const w = E.computeWorkings(d, ctx);
  is('a GSTR-9 remark is not shared into 12F', line(w, '12F').shared?.closes ?? false, false);
  is('... which still asks', line(w, '12F').open, true);
  is('... and files nothing', w.gstr9c.t13Reasons, '');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
// GSTR-9 / 9C: an unexplained ITC difference is a hard stop, and Table 13 is answered Yes or No (Kunal, 25 Dec 2026;
// docs/GSTR9_9C_WORKINGS.md §34).
//
//   node scripts/verify-gstr9-itc-stop.mjs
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
const S = await load('src/lib/gstr9/itcStop.ts');
const B = await load('src/lib/gstr9/bvpRule.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const T = (i = 0, c = 0, s = c, x = 0) => ({ i, c, s, x });
const r2 = (t) => Object.fromEntries(['i', 'c', 's', 'x'].map((h) => [h, Math.round(t[h] * 100) / 100 || 0]));
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const REMARK = 'Two supplier invoices never appeared in GSTR-2B, so the credit is written off';

// Shaped as the case reported: August's reversal was left out of 4A by the GSTR-3B; December's ITC is claimed next year.
const make = () => {
  const d = D.emptyDocs();
  const ms = d.duties_input.months;
  ms.aug.purchase = T(37200, 6000); ms.aug.suspRev = T(13050, 2475);
  ms.dec.purchase = T(0, 9000);
  const P = d.portal.months;
  P.aug.itc4aTotal = T(24150, 3525); P.aug.itcExclRcm = T(24150, 3525);
  P.dec.itc4aTotal = T(0, 1821.55); P.dec.itcExclRcm = T(0, 1821.55);
  ['aug', 'dec'].forEach((m) => { d.portal.monthMeta[m] = { source: 'extension', status: 'Filed' }; });
  return d;
};
const line = (w, k) => w.diffs.find((x) => x.key === k);
const stops = (w) => w.diffs.filter(S.isItcStop).map((x) => x.key).filter((k) => k !== 'purchases.dt');
const answer = (d, w, yes, text = REMARK) => {
  const a = S.itcAnswer(yes, w.itc.residual, w.g9.t12, w.g9.t13, w.tolerance);
  if (a.t13) d.gstr9.t13 = a.t13;
  d.justifications.lines['itc.books'] = { text, diffAt: line(w, 'itc.books').diff, by: 'A', at: '2026-12-25T00:00:00Z', ...(a.split ? { split: a.split } : { disposition: a.disposition }) };
  return a;
};

{
  const d = make();
  let w = E.computeWorkings(d, ctx);
  is('7J less books, with the reversal taken off twice', r2(w.itc.residual), T(-13050, -9653.45));
  is('the reversal already out of 4A is found', w.itc.insideA, T(13050, 2475));
  is('open, and it stops a 9C client', [stops(w), E.signoffBlockers(w).some((x) => x.key === 'itc.books')], [['itc.books'], true]);

  // What let it through: "lapsed" over the whole difference, with Table 13 filled.
  d.gstr9.t13 = T(0, 7182.02);
  d.justifications.lines['itc.books'] = { text: 'Difference due to reversal reclaim', diffAt: line(w, 'itc.books').diff, by: 'A', at: 'x', disposition: 'lapsed' };
  w = E.computeWorkings(d, ctx);
  is('"lapsed" no longer closes a reversal taken off twice', [line(w, 'itc.books').open, /already left this reversal out/.test(line(w, 'itc.books').bvp.problem)], [true, true]);
  is('a working locked before keeps it', [line(E.computeWorkings(d, { ...ctx, itcStopLegacy: true }), 'itc.books').open, E.signoffBlockers(E.computeWorkings(d, { ...ctx, itcStopLegacy: true })).length], [false, 0]);

  answer(d, w, true);
  w = E.computeWorkings(d, ctx);
  is('nor does Yes, before the figure is corrected', line(w, 'itc.books').open, true);
  d.gstr9.t13 = T(0, 7182.02);

  d.gstr9.t7.revInside4A = true;
  w = E.computeWorkings(d, ctx);
  is('taken out of 7H1: 7J rises by it', [r2(w.itc.reversal7H1), r2(w.itc.residual)], [T(), T(0, -7178.45)]);
  is('Annexure-2 follows', [r2(w.ann2.G1), Math.abs(w.ann2.J.i) < 0.01 || w.ann2.J.i], [T(), true]);
  is('Duties & Taxes keeps its own reversals', w.dti.reversals, T(13050, 2475));
  is('the old reason is to be checked again', line(w, 'itc.books').open, true);

  // Yes: Table 13 within tolerance of the figure stays as typed.
  const y = answer(d, w, true);
  w = E.computeWorkings(d, ctx);
  is('Yes keeps a Table 13 within tolerance', y.t13, T(0, 7182.02));
  is('Yes closes it', stops(w), []);

  // Table 13 changed afterwards to more than what is unclaimed: No, and a remark that says why.
  d.gstr9.t13 = T(0, 9000);
  w = E.computeWorkings(d, ctx);
  is('Table 13 above the unclaimed ITC stops', stops(w), ['itc.t13']);
  const why = (text) => { d.justifications.lines['itc.t13'] = { text, diffAt: line(w, 'itc.t13').diff, by: 'A', at: 'x' }; w = E.computeWorkings(d, ctx); };
  why('Rsvm');
  is('one word is not a remark', stops(w), ['itc.t13']);
  why('Includes import IGST of March booked in April 2026');
  is('a remark closes it', stops(w), []);
}
{
  // No: Table 13 is lower, the rest is given up, one remark for both parts.
  const d = make();
  d.gstr9.t7.revInside4A = true;
  d.gstr9.t13 = T(0, 5000);
  let w = E.computeWorkings(d, ctx);
  const a = answer(d, w, false, 'ITC lapsed');
  is('No splits Table 13 and not claimed', [a.t13, a.split.map((p) => [p.disposition, p.amount.c])], [null, [['t13', 5000], ['lapsed', 2178.45]]]);
  w = E.computeWorkings(d, ctx);
  is('No with "ITC lapsed" stays open', stops(w), ['itc.books']);
  d.justifications.lines['itc.books'].text = REMARK;
  w = E.computeWorkings(d, ctx);
  is('No with a real remark closes it', stops(w), []);
  d.gstr9.t13 = T(0, 7178.45);
  w = E.computeWorkings(d, ctx);
  is('Table 13 raised over a lapsed part: open again', stops(w), ['itc.books']);
}
{
  // Previous-FY ITC (6A1) reclaimed through the books: not "unclaimed" (Pride Drugs, 25 Dec 2026).
  const d = D.emptyDocs();
  const ms = d.duties_input.months; const P = d.portal.months;
  d.duties_input.lastYearEffect = T(1447, 2525);
  ms.apr.purchase = T(5000, 6000); ms.apr.suspReclaim = T(1417, 2520);
  P.apr.itc4aTotal = T(6447, 8525); P.apr.itcExclRcm = T(6447, 8525); // 30 / 5 of 6A1 not in the books
  ms.mar.purchase = T(9000, 1000); ms.mar.suspRev = T(55, 0); // import IGST claimed next year; 55 reversed only in the books
  P.mar.itc4aTotal = T(4300, 1050); P.mar.itcExclRcm = T(4300, 1050);
  ['apr', 'mar'].forEach((m) => { d.portal.monthMeta[m] = { source: 'extension', status: 'Filed' }; });
  let w = E.computeWorkings(d, ctx);
  const just = (key, disposition, text) => { d.justifications.lines[key] = { text, disposition, diffAt: line(w, key).diff, by: 'A', at: 'x' }; w = E.computeWorkings(d, ctx); };
  just('dti.apr', 'prev6a1', 'ITC of FY 2024-25 claimed in April 2025');
  is('6A1 the April books leave out is not taken off again', r2(w.itc.prevFyInBooks), T(1417, 2520));
  is('what is left is this year only', r2(w.itc.residual), T(-4700, 50));
  is('a month that differs for another reason names no reversal', w.itc.insideA, T());
  const a = answer(d, w, true, 'Import IGST of March 2026 claimed in April 2026. CGST / SGST 50 each paid through DRC-03.');
  is('Yes: Table 13 is only this year\'s ITC, the over-claimed heads go to DRC-03', [a.t13, a.split.map((p) => p.disposition)], [T(4700, 0), ['t13', 'drc03']]);
  w = E.computeWorkings(d, ctx);
  is('and it saves', stops(w), []);
  is('locked before the rule: books as they were', r2(E.computeWorkings(d, { ...ctx, itcStopLegacy: true }).itc.residual), T(-6117, -2470));
}
{
  // DRC-03 cannot answer ITC the return never claimed.
  const d = make();
  d.gstr9.t7.revInside4A = true;
  let w = E.computeWorkings(d, ctx);
  d.justifications.lines['itc.books'] = { text: 'Paid by DRC-03 ARN AD240000000001A', diffAt: line(w, 'itc.books').diff, by: 'A', at: 'x', disposition: 'drc03' };
  w = E.computeWorkings(d, ctx);
  is('DRC-03 refused where the return claims less', stops(w), ['itc.books']);
}
{
  // The return claims more on one head, less on the other.
  const a = S.itcAnswer(true, T(500, -2000), T(), T(), 10);
  is('mixed heads: Table 13 and DRC-03 parts', a.split.map((p) => p.disposition), ['t13', 'drc03']);
  is('mixed heads, Table 12 holds the excess', S.itcAnswer(true, T(500, -2000), T(500), T(), 10).split.map((p) => p.disposition), ['t13', 't12']);
}
{
  const p = (o) => S.reversedInside4A([{ fetched: true, reversed: T(100), rev4B2: T(), booksNet: T(400), asPer3B: T(400), ...o }], 10).i;
  is('reversal in 4B(2): not twice', p({ rev4B2: T(100) }), 0);
  is('return claims it still: not twice', p({ asPer3B: T(500) }), 0);
  is('GSTR-3B not fetched: nothing said', p({ fetched: false }), 0);
  is('left out of 4A: twice', p({}), 100);
}
{
  // Over-claimed head with some of the books' ITC claimed next year too (ACS Engitech, 29 Dec 2026).
  const a = S.itcAnswer(false, T(49060.11, -68240.7), T(), T(825, 42228.7), 10);
  const amt = (k) => { const p = a.split.find((x) => x.disposition === k).amount; return [p.i, p.c, p.s]; };
  is('No: the DRC-03 is the excess plus what Table 13 claims next year', amt('drc03'), [49885.11, 0, 0]);
  is('... Table 13 keeps its own part, IGST with a minus', amt('t13'), [-825, 42228.7, 42228.7]);
  is('... and the rest lapses', amt('lapsed'), [0, 26012, 26012]);
  is('Table 13 not on that head: DRC-03 as before', S.itcAnswer(false, T(500, -2000), T(), T(0, 1500), 10).split.find((x) => x.disposition === 'drc03').amount.i, 500);
}
{
  // What a picked reason starts with on a split: 6A1 1,61,520 on Duties & Taxes' year line, books − 3B.
  const V = (i, c) => ({ t: 0, i, c, s: c, x: 0 });
  const held = { prev6a1: T(0, 161520), t12: T(), t13: T(825, 42228.7) };
  const n2 = (n) => Math.round(n * 100) / 100 || 0;
  const fill = (key, res, picks) => {
    let left = V(Math.abs(res.i), Math.abs(res.c));
    return picks.map((k) => { const f = B.splitPartFill(key, k, res, left, held); left = V(n2(left.i - f.i), n2(left.c - f.c)); return [n2(f.i), n2(f.c)]; }).concat([[left.i, left.c]]);
  };
  is('year line: 6A1 whole, Table 13 and the lapse with a minus, nothing left', fill('dti.year', V(0, -93279.3), ['prev6a1', 't13', 'lapsed']), [[0, 161520], [0, -42228.7], [0, -26012], [0, 0]]);
  is('year line with IGST shown: 6A1 takes no IGST it does not hold, DRC-03 takes it all', fill('dti.year', V(-49060.11, -93279.3), ['prev6a1', 't13', 'lapsed', 'drc03']), [[0, 161520], [-825, -42228.7], [0, -26012], [49885.11, 0], [0, 0]]);
  is('7J vs books: each reason only on the heads it can explain', fill('itc.books', V(49060.11, -68240.7), ['t13', 'lapsed', 'drc03']), [[-825, 42228.7], [0, 26012], [49885.11, 0], [0, 0]]);
  is('any other line: what is left, as before', B.splitPartFill('dto.year', 'drc03', V(5, 5), V(5, 5), undefined), null);
}
is('locked before the rule', S.itcStopLegacyFor({ status: 'locked', locked_at: '2026-12-20T00:00:00Z' }), true);
is('verified, not locked: the new rule', S.itcStopLegacyFor({ status: 'in_progress', locked_at: null }), false);

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);

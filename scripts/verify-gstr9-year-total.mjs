#!/usr/bin/env node
// GSTR-9: on Duties & Taxes (output, input) and RCM the year's total asks for the reason, per tax head, and a month's
// reason is optional (Kunal, 25 Dec 2026; §36 of docs/GSTR9_9C_WORKINGS.md, src/lib/gstr9/yearTotal.ts).
//
//   node scripts/verify-gstr9-year-total.mjs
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
const Y = await load('src/lib/gstr9/yearTotal.ts');
const S = await load('src/lib/gstr9/solvedReasons.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const MONTHS = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const T = (i = 0, c = 0, s = c) => ({ i, c, s, x: 0 });
const v = (t, i = 0, c = 0, s = c) => ({ t, i, c, s, x: 0 });
const ctx = { clientName: 'CLIENT', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26' };
const run = (d, more = {}) => E.computeWorkings(d, { ...ctx, ...more });
const stops = (w) => E.signoffBlockers(w).map((x) => x.key).filter((k) => k !== 'purchases.dt');
const line = (w, k) => w.diffs.find((x) => x.key === k);
const why = (d, key, diff, rest) => { d.justifications.lines[key] = { text: 'Explained in full for the file and the officer', diffAt: diff, by: 'T', at: 'x', ...rest }; };

/** Books and GSTR-3B of 1,000 a head each month, on input, output and RCM, moved by `off` (books − 3B). */
const base = ({ dti = {}, dto = {}, rcm = {} } = {}) => {
  const d = D.emptyDocs();
  const cat = { id: 'f', name: 'Freight', rate: 5, supplyType: 'intra', itcTable: '6C', months: {} };
  MONTHS.forEach((m) => {
    const bi = dti[m] ?? [0, 0]; const bo = dto[m] ?? [0, 0];
    d.duties_input.months[m].purchase = { i: 1000 + bi[0], c: 1000 + bi[1], s: null, x: 0 };
    d.duties_output.months[m].sales = { i: 1000 + bo[0], c: 1000 + bo[1], s: null, x: 0 };
    cat.months[m] = { taxable: 10000 + (rcm[m] ?? 0) };
    d.portal.months[m] = { ...d.portal.months[m], itcExclRcm: T(1000, 1000), itc4aTotal: T(1000, 1250), outTax: T(1000, 1000), rcm: v(10000, 0, 250) };
    d.portal.monthMeta[m] = { source: 'as_filed_3b' };
  });
  d.rcm.categories = [cat];
  return d;
};
// The fixture has no P&L, so the P&L lines are left out.
const open = (w, re) => w.diffs.filter((x) => x.open && x.key !== 'dto.pl' && re.test(x.key))
  .map((x) => x.key);
const MONTH = /^(dto|dti|rcm)\.(?!year)/;

// ---- Months up and down, the year ties
{
  const w = run(base({ dti: { apr: [500, 0], sep: [-500, 0] }, dto: { may: [0, 300], jun: [0, -300] }, rcm: { jul: 4000, aug: -4000 } }));
  is('the year ties: nothing is asked', open(w, /^(dto|dti|rcm)\./), []);
  is('... and each month still shows its difference', [line(w, 'dti.apr').diff.i, line(w, 'dto.may').diff.c, line(w, 'rcm.jul').diff.t], [500, 300, 4000]);
  is('... marked optional', E.diffStatus(line(w, 'dti.apr'), w.tolerance).label, 'Reason optional');
  is('a working locked before still asks each month', open(run(base({ dti: { apr: [500, 0], sep: [-500, 0] } }), { yearTotalLegacy: true }), MONTH), ['dti.apr', 'dti.sep']);
  is('... and has no year line', !!line(run(base(), { yearTotalLegacy: true }), 'dti.year'), false);
}
// ---- The total does not tie: one line asks, per head
{
  const d = base({ dto: { may: [900, 0], jun: [0, -900] }, rcm: { jul: 4000 } });
  let w = run(d);
  is('output and RCM: only the year asks', open(w, /^(dto|rcm)\./), ['dto.year', 'rcm.year']);
  is('heads never net: IGST +900 and CGST −900 both stand', [line(w, 'dto.year').diff.i, line(w, 'dto.year').diff.c], [900, -900]);
  why(d, 'dto.year', v(0, 900, -900), { disposition: 'paid_more' });
  is('a reason that fits one head does not close the other', line(run(d), 'dto.year').open, true);
  why(d, 'dto.year', v(0, 900, -900), { text: 'IGST by DRC-03 AD2412250001234; CGST of FY 2024-25 paid in GSTR-3B of June 2025', split: [{ disposition: 'drc03', amount: v(0, 900) }, { disposition: 'prev_fy', amount: v(0, 0, 900) }] });
  w = run(d);
  is('a reason for each head closes it', line(w, 'dto.year').open, false);
  is('... and Payables carries only the DRC-03 part', w.payables.drc03Tax, T(900, 0));
  is('a remark alone does not close the total', (() => { why(d, 'rcm.year', v(4000, 0, 100), {}); return line(run(d), 'rcm.year').open; })(), true);
}
// ---- A month's reason comes off the total
{
  const d = base({ dto: { may: [0, 500], dec: [0, 200] } });
  why(d, 'dto.may', v(0, 0, 500), { disposition: 'drc03', text: 'Paid through DRC-03 AD2412250001234 dated 20-12-2026' });
  let w = run(d);
  is('May explained: the total asks for the rest', [line(w, 'dto.year').open, line(w, 'dto.year').bvp.residual.c], [true, 200]);
  is('May reads its own reason', E.diffStatus(line(w, 'dto.may'), w.tolerance).label !== 'Reason optional', true);
  why(d, 'dto.dec', v(0, 0, 200), { disposition: 'drc03', text: 'Paid through DRC-03 AD2412250001235 dated 20-12-2026' });
  w = run(d);
  is('both explained: the total needs nothing', [line(w, 'dto.year').open, line(w, 'dto.year').bvp.covered], [false, true]);
  is('... and the tax is in Payables once', w.payables.drc03Tax, T(0, 700));
  why(d, 'dto.dec', v(0, 0, 200), { text: 'Noted for the file only' });
  is('a month with a remark alone is not open, and not counted', [line(run(d), 'dto.dec').open, line(run(d), 'dto.year').bvp.residual.c], [false, 200]);
  why(d, 'dto.dec', v(0, 0, 200), { disposition: 'timing' });
  is('a timing month never blocks; the total asks for it', [line(run(d), 'dto.dec').open, line(run(d), 'dto.year').open], [false, true]);
  why(d, 'dto.dec', v(0, 0, 200), { disposition: 'drc03', text: 'paid later' });
  is('a DRC-03 month that names no DRC-03 stays open', line(run(d), 'dto.dec').open, true);
  const many = base({ dto: Object.fromEntries(MONTHS.map((m) => [m, [0, m === 'may' ? 5000 : 1.5]])) });
  many.settings.tolerance = 10;
  why(many, 'dto.may', v(0, 0, 5000), { disposition: 'drc03', text: 'Paid through DRC-03 AD2412250001234' });
  is('paise left on explained months ask nothing', line(run(many), 'dto.year').open, false);
}
// ---- Input: asked once, on 7J vs books, and still a hard stop
{
  const d = base({ dti: { may: [0, 800], jan: [0, -300] } });
  let w = run(d);
  is('7J vs books asks, the total points to it', [line(w, 'itc.books').open, line(w, 'dti.year').open, line(w, 'dti.year').bvp.askedOn], [true, false, 'itc.books']);
  is('a 9C client is still stopped', stops(w), ['itc.books']);
  d.gstr9.t13 = T(0, 500);
  why(d, 'itc.books', v(0, 0, -500), { disposition: 't13' });
  w = run(d);
  is('answered there: nothing is left', [open(w, /^(dti|itc)\./), stops(w)], [[], []]);
  // The whole difference explained on the total itself, where 7J vs books does not show it.
  const p = base({ dti: { may: [0, -700] } });
  p.duties_input.lastYearEffect = { i: 0, c: 700, s: null, x: 0 };
  w = run(p);
  is('last year\'s ITC comes off the 3B, not out of the books (docs §46): nothing to ask', [line(w, 'dti.year').diff.c, line(w, 'dti.year').b.c, line(w, 'dti.year').open, open(w, /^(dti|itc)\./)], [0, line(w, 'dti.year').a.c, false, []]);
  is('... and the reason sits on Total (incl. LYE), whose difference it is (docs §47)', [w.dti.yearOnTotal, line(w, 'dti.year').a.c, line(w, 'dti.year').b.c], [true, w.dti.totals.net.c, w.dti.totals.asPer3B.c]);
  is('no last year effect: on the total too', run(base({ dti: { may: [0, 800] } })).dti.yearOnTotal, true);
  const both = base({ dti: { may: [0, 800] } }); both.duties_input.lastYearEffect = { i: 0, c: 300, s: null, x: 0 };
  w = run(both);
  is("last year's ITC in the months' books too: a row of its own, not counted twice", [w.dti.yearOnTotal, line(w, 'dti.year').diff.c, w.dti.totals.diff.c], [false, 800, 1100]);
  const mth = base({ dti: { may: [0, -700], jun: [0, 200] } }); mth.duties_input.lastYearEffect = { i: 0, c: 700, s: null, x: 0 };
  why(mth, 'dti.may', v(0, 0, -700), { disposition: 'prev6a1' }); why(mth, 'dti.year', v(0, 0, -500), { disposition: 'lapsed' });
  w = run(mth);
  is("last year's ITC on a month's own reason: off the row too, and the reason is not asked again", [w.dti.yearOnTotal, line(w, 'dti.year').diff.c, line(w, 'dti.year').stale], [true, 200, false]);
  w = run(p);
  is('locked before: as it was', line(run(p, { reasonSideLegacy: true }), 'dti.year').diff.c, -700);
  why(p, 'dti.year', v(0, 0, -700), { disposition: 'prev6a1' });
  w = run(p);
  is('a 6A1 reason written before stays closed', [line(w, 'dti.year').open, line(w, 'itc.books').open, line(w, 'ann2.J').open], [false, false, false]);
  const late = base({ dti: { feb: [0, -700] } });
  late.duties_input.lastYearEffect = { i: 0, c: 700, s: null, x: 0 };
  why(late, 'dti.year', v(0, 0, -700), { disposition: 'prev6a1' });
  is('claimed in February it is time-barred (s.16(4)): 7J vs books still asks and stops', stops(run(late)), ['itc.books']);
  is('timing does not fit the total', B.bvpDispositionsFor('dti.year').some((o) => o.key === 'timing'), false);
}
// ---- One answer serves the year's total and 7J vs books (docs §41; ACS Engitech, 29 Dec 2026)
{
  const V = (i, c, s = c) => ({ t: 0, i, c, s, x: 0 });
  const p = (disposition, amount) => ({ disposition, amount });
  const say = 'DRC-03 dated 28-12-2026 for the excess IGST; the rest is claimed in FY 2026-27 or has lapsed';
  // Return − books: IGST +900 (950 paid back, 50 claimed next year); CGST +700 = 1,200 of last year − 400 next year − 100 lapsed.
  const make = () => {
    const d = base({ dti: { may: [-900, -1200], jan: [0, 500] } });
    d.duties_input.lastYearEffect = { i: 0, c: 1200, s: null, x: 0 };
    d.gstr9.t13 = T(50, 400);
    return d;
  };
  const parts = (drc = 950) => [p('prev6a1', V(0, 1200)), p('t13', V(-50, -400)), p('lapsed', V(0, -100)), p('drc03', V(drc, 0))];
  const old = V(-900, -700); // the difference as it was asked before §46, last year's ITC still in the 3B
  const saved = (split, text = say, at = old) => { const d = make(); why(d, 'dti.year', at, { text, split }); return run(d); };
  let w = run(make());
  is('unanswered: the box shows every head, IGST included', [line(w, 'dti.year').bvp.box?.i, line(w, 'dti.year').bvp.box?.c], [-900, 500]);
  w = saved(parts());
  is('answered on the total: nothing is asked on ITC reco, Table 13 included', [open(w, /^(dti|itc)\./), stops(w)], [[], []]);
  is('... 7J vs books names where it is explained', [line(w, 'itc.books').bvp.askedOn, line(w, 'itc.books').bvp.said], ['dti.year', say]);
  is('... and the DRC-03 is in Payables once', w.payables.drc03Tax, T(950, 0));
  is('... read without the 6A1 part, not asked again (docs §46)', [line(w, 'dti.year').stale, line(w, 'dti.year').justification.split.map((q) => [q.disposition, q.amount.i, q.amount.c])], [false, [['t13', -50, 400], ['lapsed', 0, 100], ['drc03', 950, 0]]]);
  const now = [p('drc03', V(950, 0)), p('t13', V(-50, 400)), p('lapsed', V(0, 100))];
  w = saved(now, say, line(run(make()), 'dti.year').diff);
  is('written after the change: the same answer', [open(w, /^(dti|itc)\./), stops(w), w.payables.drc03Tax.i], [[], [], 950]);
  w = saved([p('drc03', V(950, 0)), p('t13', V(-50, 400)), p('prev6a1', V(0, 100))], say, line(run(make()), 'dti.year').diff);
  is('6A1 put on top of it is refused, and says it is already off', /already taken off the GSTR-3B/.test(line(w, 'dti.year').bvp.problem ?? line(w, 'itc.books').bvp.notServed ?? '') || line(w, 'dti.year').bvp.problem, true);
  w = saved(parts(900));
  is('parts that do not add up: 7J vs books still asks', [line(w, 'itc.books').open, stops(w).includes('itc.books')], [true, true]);
  w = saved(parts(), 'DRC-03 paid');
  is('a lapse with no real remark still stops on ITC reco, and says why', [line(w, 'itc.books').open, /Say why/.test(line(w, 'itc.books').bvp.notServed ?? '')], [true, true]);
  const few = [p('prev6a1', V(0, 1200)), p('t13', V(0, -400)), p('lapsed', V(0, -100))];
  w = saved(few);
  // Without last year's ITC on this line, 7J vs books holds every head, and it asks them together.
  is('a reason without IGST does not answer ITC reco', [stops(w).includes('itc.books'), line(w, 'itc.books').bvp.residual.i, line(w, 'itc.books').bvp.residual.c], [true, 900, -500]);
  // The other way round.
  const b = base({ dti: { may: [-900, 0] } });
  why(b, 'itc.books', v(0, 900), { disposition: 'drc03', text: 'Paid through DRC-03 AD2412250001234' });
  w = run(b);
  is('answered on 7J vs books: the total asks nothing and offers no box', [line(w, 'dti.year').open, line(w, 'dti.year').requiresReason, line(w, 'dti.year').bvp.box], [false, false, undefined]);
}
// ---- Why a head is not asked, and what holds 6A1 back (Kunal, 29 Dec 2026, §42)
{
  const heads = (d, onBooks = false) => { const l = line(run(d), 'dti.year'); return Y.headsNotAsked(l.diff, l.bvp.box ?? l.bvp.residual, 10, onBooks); };
  is('IGST within ₹10: said so, never "the months explain it"', heads(base({ dti: { apr: [0.96, -900] } })), ['IGST: the difference is only 0.96, within ₹10, so no reason is needed.']);
  is('IGST ties: said so', heads(base({ dti: { apr: [0, -900] } })), ['IGST: books and return agree, so no reason is needed.']);
  is('every head asked: nothing to say', heads(base({ dti: { apr: [500, -900] } })), []);
  is('months explain part, and the whole', Y.headsNotAsked(v(0, 300, -900, -900), v(0, 0, -500, -900), 10, false), ["IGST: the months' own reasons explain the whole of it.", "CGST: the months' own reasons explain -400.00 of -900.00."]);
  is('reason on ITC reco', Y.headsNotAsked(v(0, 300, -900), v(0, 0, -900), 10, true), ['IGST: the reason is on ITC reco, 7J vs books.']);
  const d = base({ dti: { apr: [0, -900], jan: [0, -600] } });
  d.duties_input.lastYearEffect = { i: 0, c: 2000, s: null, x: 0 };
  why(d, 'dti.year', v(0, 0, -1500), { disposition: 'prev6a1' });
  const said = line(run(d), 'dti.year').bvp.problem ?? '';
  is('6A1 past the November limit: refused, names the limit and what fits', [/up to the November GSTR-3B/.test(said), /That 900\.00 is already taken off/.test(said), /months already on 6A1/.test(said)], [true, true, false]);
  // The previous FY's filed Table 13 (Annexure-4) proves the gross claim a month's net difference hides (docs §43).
  const t13d = (c13) => { const x = structuredClone(d); x.duties_input.lastYearEffect = { i: 0, c: 1500, s: null, x: 0 }; x.annexures.a4.c13 = { i: 0, c: c13, s: null, x: 0 }; why(x, 'dti.year', v(0, 0, -1500), { disposition: 'prev6a1' }); return line(run(x), 'dti.year'); };
  is('6A1 up to last year\'s filed Table 13: accepted', t13d(1500).open, false);
  is('Table 13 lower than the claim: refused, names Annexure-4', [t13d(1200).open, /clause 13\) is 1,200\.00/.test(t13d(1200).bvp.problem ?? '')], [true, true]);
  is('no Table 13: refused, says where to enter it', [t13d(0).open, /Annexure-4 \(clause 13\) first/.test(t13d(0).bvp.problem ?? '')], [true, true]);
  const big = structuredClone(d); big.duties_input.lastYearEffect = { i: 0, c: 9e8, s: null, x: 0 }; big.annexures.a4.c13 = { i: 0, c: 9e8, s: null, x: 0 };
  why(big, 'dti.year', v(0, 0, -1500), { split: [{ disposition: 'prev6a1', amount: v(0, 0, 9e8) }, { disposition: 'lapsed', amount: v(0, 0, 1500 - 9e8) }] });
  is('never above the ITC the GSTR-3Bs up to November claimed in all', /in all, so they cannot hold/.test(line(run(big), 'dti.year').bvp.problem ?? ''), true);
  const ask = (held, left) => B.bvpProblem({ key: 'dti.year', disposition: 'prev6a1', text: 'ITC of FY 2024-25', diff: v(0, 0, 900), hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, prev6a1: T(0, left), prev6a1Year: { held: T(0, held), left: T(0, left) } }) ?? '';
  const none = ask(500, 500);
  is('6A1 too small: says so without naming months', [/6A1 holds less/.test(none), /months already on 6A1/.test(none)], [true, false]);
  is('months already on 6A1: named only then', /months already on 6A1/.test(ask(700, 500)), true);
}
// ---- The previous FY's ITC booked in the months too: Annexure-2 leaves it out as 7J does
{
  const d = base(); d.duties_input.lastYearEffect = { i: 0, c: 400, s: null, x: 0 };
  const w = run(d);
  is('Annexure-2 J is nil', [w.ann2.A4.c, Math.abs(w.ann2.J.c) < 0.005], [400, true]);
}
// ---- Annexure-1 counts RCM only once its total is explained
{
  const d = base({ rcm: { jul: 4000 } });
  is('RCM total open: its months are not taken as explained', line(run(d), 'rcm.year').open && line(run(d), 'rcm.jul').open === false, true);
  is('Annexure-1 still asks', line(run(d), 'ann1.income').bvp.residual.t >= 4000, true);
}
// ---- A reason goes only when its own difference goes
{
  const d = base({ dti: { may: [0, 800] } });
  why(d, 'dti.year', v(0, 0, 800), { disposition: 'lapsed' });
  is('a standing reason on the total is not taken off', S.planSolvedReasons(d, run(d)).clear.length, 0);
  const done = base(); why(done, 'dti.year', v(0, 0, 800), { disposition: 'lapsed' });
  is('once the year ties it is', S.planSolvedReasons(done, run(done)).clear.map((c) => c.key), ['dti.year']);
}
// ---- A month that evens out within the year is no evidence of last year's ITC (Pride Drugs, 30 Dec 2026, docs §50)
{
  const d = base({ dti: { may: [0, -200], jul: [0, -300], aug: [0, 300], mar: [0, -900] } });
  d.duties_input.lastYearEffect = { i: 0, c: 5000, s: null, x: 0 };
  why(d, 'dti.may', v(0, 0, -200), { disposition: 'prev6a1' });
  why(d, 'dti.jul', v(0, 0, -300), { disposition: 'timing' });
  why(d, 'dti.aug', v(0, 0, 300), { disposition: 'timing' });
  is('only April to November excess with no other reason is last year\'s ITC', run(d).dti.lastYearOff.c, 200);
}
// ---- Rounding in a split (Softqube, 30 Dec 2026): paise need no part, and a part holding only paise stops nothing
{
  const S = (split, diff = v(0, 3532.21, -0.69)) => B.bvpProblem({ key: 'itc.books', split, text: 'IGST reversed next FY, the rest is rounding', diff, hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, t12: { i: 3532.21, c: 0, s: 0, x: 0 }, t13: { i: 0, c: 0, s: 0, x: 0 } });
  const p = (disposition, i, c = 0) => ({ disposition, amount: v(0, i, c) });
  is('paise on a reason of their own', S([p('t12', 3532.21), p('lapsed', 0, 0.69)]), null);
  is('paise left out', S([p('t12', 3530), p('lapsed', 2.21)]), null);
  is('an empty part is still refused', /holds no amount/.test(S([p('t12', 3532.21), p('lapsed', 0)]) ?? ''), true);
  is('an amount above the tolerance still needs its part', /in no part/.test(S([p('t12', 3500), p('lapsed', 0, 0.69)]) ?? ''), true);
  is('and still passes its own rule', /Table 12 holds less/.test(S([p('t12', 3600), p('lapsed', 0, 0.69)], v(0, 3600, -0.69)) ?? ''), true);
}
// ---- No minus, and no reason of the wrong side (ACS Engitech and all clients, 30 Dec 2026, docs §45)
{
  const p = (disposition, i, c = 0) => ({ disposition, amount: v(0, i, c) });
  const diff = v(0, -49060.11, -93279.3); // books − 3B: the 3B is higher
  const saved = [p('drc03', 49885), p('t13', -825, -42228.7), p('prev6a1', 0, 161520), p('lapsed', 0.11, -26012)];
  const shown = (q, h) => B.itcPartShown('dti.year', q.disposition, diff[h], q.amount[h]);
  is('ACS: every part reads as a plain amount', B.itcPartsOpened('dti.year', diff, saved).map((q) => [shown(q, 'i') || 0, shown(q, 'c') || 0]), [[49885, 0], [825, 42228.7], [0, 161520], [0, 26012]]);
  is('shown and stored are each other\'s inverse', ['prev6a1', 't12', 'drc03', 't13', 'rev3b', 'lapsed'].every((d) => [5, -5].every((x) => [100, -100].every((g) => ['dti.year', 'itc.books'].every((k) => B.itcPartShown(k, d, g, B.itcPartShown(k, d, g, x)) === x)))), true);
  is('a larger amount on the wrong side is shown as typed', shown(B.itcPartsOpened('dti.year', diff, [p('lapsed', 500)])[0], 'i'), 500);
  const words = B.splitWords('dti.year', { split: saved.map((q) => (q.disposition === 'lapsed' ? p('lapsed', 0, -26012) : q)) }, diff);
  is('the exports say it in words, with no minus', [words.includes('-'.concat('42,228')), /higher than the books: Paid through DRC-03: IGST 49,885\.00; Previous FY ITC/.test(words), /lower than the books: Claimed next FY \(Table 13\): IGST 825\.00, CGST 42,228\.70/.test(words)], [false, true, true]);
  is('a timing part and other lines keep their sign', [B.itcPartShown('dti.jun', 'timing', -5, -3), B.itcPartShown('ann1.paid', 'drc03', -5, -3)], [-3, -3]);
  const ask = (key, disposition, d, more = {}) => B.bvpProblem({ key, disposition, text: 'Paid through DRC-03 ARN AD241226000000A', diff: d, hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, reasonSide: {}, t12: T(1e6, 1e6), ...more });
  is('DRC-03 where the 3B claims less: nothing to pay', /nothing to pay by DRC-03/.test(ask('dti.year', 'drc03', v(0, -500)) ?? ''), true);
  is('DRC-03 where the return shows more output tax or RCM', ['dto.year', 'rcm.jul', 'ann1.paid', 'g9.4n9'].map((k) => /shows more tax/.test(ask(k, 'drc03', v(0, 0, -500)) ?? '')), [true, true, true, true]);
  is('DRC-03 on tax that is short: accepted', ['dti.year', 'dto.year', 'rcm.year', 'ann1.paid'].map((k) => ask(k, 'drc03', v(0, 500))), [null, null, null, null]);
  is('one head each way: split', /Split the line/.test(ask('dti.year', 'drc03', v(0, -500, 900)) ?? ''), true);
  is('locked before: as it was', ask('dti.year', 'drc03', v(0, -500), { reasonSide: undefined }), null);
  is('Table 12 with a DRC-03 remark', [/Table 12 holds only/.test(ask('dti.year', 't12', v(0, 500)) ?? ''), ask('dti.year', 't12', v(0, 500), { text: 'Reversed in the GSTR-3B of June 2026, not by DRC-03' })], [true, null]);
  is('the same ITC on Table 12 and on a DRC-03 (Revti)', [/on Table 12 \(reversed/.test(ask('itc.books', 'drc03', v(0, 0, 349066), { reasonSide: { t12Months: T(0, 199271) } }) ?? ''), ask('itc.books', 'drc03', v(0, 0, 349066), { reasonSide: { t12Months: T(0, 0) } })], [true, null]);
  const d = base({ rcm: { jul: -4000 } });
  why(d, 'rcm.jul', v(-4000, 0, -100), { text: 'Paid through DRC-03', disposition: 'drc03' });
  const w = run(d);
  is('a month\'s DRC-03 with nothing due is not counted: the year asks', [line(w, 'rcm.jul').open, line(w, 'rcm.year').open], [false, true]);
  is('locked before / after', [B.reasonSideLegacyFor({ status: 'locked', locked_at: '2026-12-29T00:00:00Z' }), B.reasonSideLegacyFor({ status: 'locked', locked_at: '2026-12-31T00:00:00Z' }), B.reasonSideLegacyFor({ status: 'in_progress' })], [true, false, false]);
}
is('locked before / after the rule', [Y.yearTotalLegacyFor({ status: 'locked', locked_at: '2026-12-20T00:00:00Z' }), Y.yearTotalLegacyFor({ status: 'locked', locked_at: '2027-01-02T00:00:00Z' }), Y.yearTotalLegacyFor({ status: 'in_progress' })], [true, false, false]);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

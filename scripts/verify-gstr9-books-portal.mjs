#!/usr/bin/env node
// GSTR-9 / 9C books vs portal (§16 of docs/GSTR9_9C_WORKINGS.md, Kunal 11 Dec 2026): a books-vs-portal
// difference closes only by tie or by a disposition (bvpRule.ts), a DRC-03 payment stays out of GSTR-9
// but must be named in the remark and set off in Payables, and 4N tax is compared with Table 9.
// (The fixture has no Duties & Taxes, so its P&L vs D&T line is open throughout; only books-vs-portal lines are counted.)
// The pattern of V J Desai & Co. LLP, FY 2025-26: 8,000 B2C (CGST / SGST 720) in the books and the
// GSTR-3B, missing from the portal's system-computed Table 4.
//
//   node scripts/verify-gstr9-books-portal.mjs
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
const J = await load('src/lib/gstr9/gstr9cJson.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = 0) => ({ t, i, c, s, x: 0 });
const line = (w, k) => w.diffs.find((d) => d.key === k);

const docs = D.emptyDocs();
const T4 = docs.portal.gstr9.table4;
T4.b2c = v(100000, 0, 9000, 9000);
docs.portal.gstr9.table9.cgst.payable = 9720; docs.portal.gstr9.table9.cgst.cash = 9720;
docs.portal.gstr9.table9.sgst.payable = 9720; docs.portal.gstr9.table9.sgst.cash = 9720;
docs.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
docs.sales.partA = [{ id: 'a', ledger: 'Fees 18%', taxable: 108000, rate: 18, igst: 0, cgst: 9720, sgst: null, cess: 0, category: 'b2c', supplyType: 'intra' }];
const ctx = { clientName: 'V J DESAI', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: true };
// Workings locked before the year's total asked (25 Dec 2026, yearTotal.ts) still answer each month: the month rules below.
const byMonth = { ...ctx, yearTotalLegacy: true };

const w0 = E.computeWorkings(docs, ctx);
is('4A books vs portal is a books-vs-portal line', !!line(w0, 'out.b2c')?.bvp, true);
is('4A open with no disposition', line(w0, 'out.b2c').open, true);
is('4N tax vs Table 9 is compared', !!line(w0, 'g9.4n9'), true);
is('4N vs Table 9 open (720 per head)', line(w0, 'g9.4n9').open, true);

// A free-text "Justified" alone no longer closes it.
const J1 = (k, text, disposition) => { docs.justifications.lines[k] = { text, diffAt: line(w0, k).diff, by: 'x', at: '2026-12-11T00:00:00Z', ...(disposition ? { disposition } : {}) }; };
J1('out.b2c', 'GSTR-1A B2C amendment');
let w = E.computeWorkings(docs, ctx);
is('a remark alone keeps 4A open', line(w, 'out.b2c').open, true);
is('the Table 4 total, which only shows the row again, waits for it (§67)', line(w, 'out.total').shared?.waits, true);
is('Annexure-1 G waits too', line(w, 'ann1.income').shared?.waits, true);

// Value only is refused while tax differs.
J1('out.b2c', 'GSTR-1A B2C amendment', 'value_only');
w = E.computeWorkings(docs, ctx);
is('value only with tax differing stays open', line(w, 'out.b2c').open, true);

// Table 10 needs Table 10 filled.
J1('out.b2c', 'Declared in Table 10', 't10');
w = E.computeWorkings(docs, ctx);
is('Table 10 disposition with Table 10 nil stays open', line(w, 'out.b2c').open, true);

// DRC-03: the remark must name it; then it closes, the total and Annexure-1 G close with it, but it is untied
// until Payables holds the DRC-03 set-off.
J1('out.b2c', 'Short reported, tax paid', 'drc03');
w = E.computeWorkings(docs, ctx);
is('DRC-03 disposition without naming it stays open', line(w, 'out.b2c').open, true);
J1('out.b2c', 'Short reported in GSTR-1; tax paid by DRC-03 ARN AD2412250001234 dt 10.12.2026, Rs 1,440', 'drc03');
// Table 9 holds more than Table 4 here, so nothing is due on this line: a DRC-03 is refused (docs §45).
J1('g9.4n9', 'Same 8,000: tax paid in GSTR-3B and by DRC-03 ARN AD2412250001234', 'drc03');
is('DRC-03 refused where the return shows more tax', /nothing to pay by DRC-03/.test(line(E.computeWorkings(docs, ctx), 'g9.4n9').bvp.problem ?? ''), true);
J1('g9.4n9', 'Same 8,000: its tax is in the GSTR-3B already, so Table 9 is higher', 'paid_more');
w = E.computeWorkings(docs, ctx);
is('DRC-03 named: 4A closes', line(w, 'out.b2c').open, false);
is('the Table 4 total is covered by the row', line(w, 'out.total').open, false);
is('Annexure-1 G is covered by the rows', line(w, 'ann1.income').open, false);
is('but 4A is untied until the DRC-03 is set off', line(w, 'out.b2c').untied, true);
is('Verify of a GSTR-9-only client is held', E.signoffBlockers(w).length > 0, true);
is('Verify of a GSTR-9C client is not held', E.signoffBlockers({ ...w, ctx: { ...w.ctx, no9c: false } }).length, 0);
is('Mark prepared is not held by the set-off', w.diffs.filter((d) => d.bvp && d.open).length, 0);

const wSet = E.computeWorkings(docs, { ...ctx, setOffs: [{ side: 'output', method: 'drc03', tax: { i: 0, c: 720, s: 720, x: 0 } }] });
is('with the DRC-03 set off, 4A is tied', line(wSet, 'out.b2c').untied, false);
is('no books-vs-portal line holds Verify', E.signoffBlockers(wSet).filter((d) => d.bvp).length, 0);

// Shreeji (18 Dec 2026): another difference nets the output side to nil (an excess paid, here a row 4 credit), so
// Payables carried nothing and the voluntary DRC-03 could not be set off. The DRC-03 lines' tax above the side's
// payable is now carried as its own line, and the set-off ties it.
{
  const dN = structuredClone(docs);
  dN.annexures.a3Other = [{ id: 'n', description: 'excess paid elsewhere', side: 'output', i: 0, c: -5000, s: -5000, x: 0 }];
  const wN = E.computeWorkings(dN, ctx);
  const carried = wN.payables.output.components.find((c) => c.key === 'drc03Bvp');
  is('nil side: the DRC-03 lines are carried as their own line', !!carried, true);
  is('nil side: carried once (720 CGST), not per line', carried?.value.c, 720);
  is('nil side: balance outstanding is the DRC-03 tax', wN.payables.totals.balance.c, 720);
  is('nil side: Annexure-3 shows the line', wN.ann3.drc03Bvp.c, 720);
  is('nil side: 4A untied until set off', line(wN, 'out.b2c').untied, true);
  const wNS = E.computeWorkings(dN, { ...ctx, setOffs: [{ side: 'output', method: 'drc03', tax: { i: 0, c: 720, s: 720, x: 0 } }] });
  is('nil side: with the DRC-03 set off, 4A is tied', line(wNS, 'out.b2c').untied, false);
  is('nil side: nothing left to pay', wNS.payables.totals.balance.c, 0);
  is('nil side: no books-vs-portal line holds Verify', E.signoffBlockers(wNS).filter((d) => d.bvp || d.key === 'pay.balance').length, 0);
  // RCM outside the books (Annexure-3 row 2) is other money: it never absorbs a DRC-03 line (18 Dec 2026 sweep).
  const dR = structuredClone(docs);
  dR.annexures.a3RcmToPay = { i: 0, c: 720, s: 720, x: 0 };
  const wR = E.computeWorkings(dR, ctx);
  is('row 2 RCM: the DRC-03 line is still carried on its own', wR.payables.output.components.find((c) => c.key === 'drc03Bvp')?.value.c, 720);
  is('row 2 RCM: payable is RCM + the DRC-03 line', wR.payables.output.payable.c, 1440);
  const wL = E.computeWorkings(dN, { ...ctx, payDrc03Legacy: true });
  is('locked before the change: not carried', wL.payables.output.components.some((c) => c.key === 'drc03Bvp'), false);
  // Side already carrying the tax: nothing added.
  dN.annexures.a3Other = [{ id: 'p', description: 'same tax typed in row 4', side: 'output', i: 0, c: 720, s: 720, x: 0 }];
  const wC = E.computeWorkings(dN, ctx);
  is('side already carrying it: nothing added', wC.payables.output.components.some((c) => c.key === 'drc03Bvp'), false);
  is('side already carrying it: payable stays 720', wC.payables.totals.payable.c, 720);
}

// The GSTR-1A effect ties the row by figure instead.
delete docs.justifications.lines['out.b2c'];
delete docs.justifications.lines['g9.4n9'];
docs.gstr9.g1a = { t4: { b2c: v(8000, 0, 720, 720) }, t5: {}, note: 'GSTR-1A B2C' };
w = E.computeWorkings(docs, ctx);
is('GSTR-1A effect: 4A ties', line(w, 'out.b2c').requiresReason, false);
is('GSTR-1A effect: 4N vs Table 9 ties', line(w, 'g9.4n9').requiresReason, false);
is('GSTR-1A effect: no books-vs-portal line open', w.diffs.filter((d) => d.bvp && d.open).length, 0);

// Timing within the year (Kunal, 11 Dec 2026): a month line evens out only while the year's total ties.
is('timing: refused without the year total', B.bvpProblem({ disposition: 'timing', text: 'x', diff: v(81000, 0, 2025, 2025), hasTax: true, hasTaxable: true, tol: 10, t10: 0, t11: 0, rowsTogether: 0, yearDiff: null }) !== null, true);
is('timing: allowed when the year ties', B.bvpProblem({ disposition: 'timing', text: 'April RCM paid in January', diff: v(81000, 0, 2025, 2025), hasTax: true, hasTaxable: true, tol: 10, t10: 0, t11: 0, rowsTogether: 0, yearDiff: v(0) }), null);
is('timing: refused when the year does not tie', B.bvpProblem({ disposition: 'timing', text: 'x', diff: v(81000, 0, 2025, 2025), hasTax: true, hasTaxable: true, tol: 10, t10: 0, t11: 0, rowsTogether: 0, yearDiff: v(5000, 0, 125, 125) }) !== null, true);
// 14 Dec 2026: the year's gap sits in a month closed on its own (Mar ITC claimed next FY, Table 13).
// ITC reading (return − books): Oct +710 CGST/SGST evens out with Nov; Mar's IGST −2,202.58 is Table 13.
{
  const base = { disposition: 'timing', text: 'Excess ITC claimed in Oct, reversed in Nov', diff: v(0, 0, 710, 710), hasTax: true, hasTaxable: false, tol: 1, t10: 0, t11: 0, rowsTogether: 0, key: 'dti.oct', yearDiff: v(0, -2202.58, 0, 0) };
  const msg = B.bvpProblem({ ...base, yearCarriers: [{ label: 'Nov', diff: v(0, 0, -710, -710) }, { label: 'Mar', diff: v(0, -2202.58, 0, 0) }] });
  is('timing: open year gap names the month carrying it', /Close Mar first/.test(msg ?? '') && /Table 13/.test(msg ?? '') && !/Nov/.test(msg ?? ''), true);
  is('timing: allowed once that month is closed on its own (Table 13)', B.bvpProblem({ ...base, yearCovered: v(0, -2202.58, 0, 0), yearCarriers: [{ label: 'Nov', diff: v(0, 0, -710, -710) }] }), null);
  is('timing: still refused when the covered month leaves a gap', B.bvpProblem({ ...base, yearCovered: v(0, -2000, 0, 0) }) !== null, true);
}
// The same through the engine: books vs GSTR-3B input tax, every month pulled.
{
  const d2 = D.emptyDocs();
  for (const m of Object.keys(d2.portal.monthMeta)) d2.portal.monthMeta[m] = { source: 'extension' };
  d2.duties_input.months.oct.purchase = { i: 0, c: 1800, s: 1800, x: 0 };
  d2.portal.months.oct.itcExclRcm = { i: 0, c: 2510, s: 2510, x: 0 };
  d2.duties_input.months.nov.purchase = { i: 0, c: 0, s: 0, x: 0 };
  d2.portal.months.nov.itcExclRcm = { i: 0, c: -710, s: -710, x: 0 };
  d2.duties_input.months.mar.purchase = { i: 2202.58, c: 0, s: 0, x: 0 };
  const c2 = { ...byMonth, financialYear: '2025-26' };
  const w1 = E.computeWorkings(d2, c2);
  const put = (k, text, disposition) => { d2.justifications.lines[k] = { text, diffAt: line(w1, k).diff, by: 'x', at: '2026-12-14T00:00:00Z', disposition }; };
  put('dti.oct', 'Excess ITC claimed in Oct-25, reversed in Nov-25', 'timing');
  put('dti.nov', 'Reversal of the Oct-25 excess', 'timing');
  let w2 = E.computeWorkings(d2, c2);
  is('engine: Oct timing open while Mar is not closed', line(w2, 'dti.oct').open, true);
  is('engine: the warning names Mar and Table 13', /Close Mar first.*Table 13/.test(line(w2, 'dti.oct').bvp.problem ?? ''), true);
  put('dti.mar', 'Mar-26 ITC claimed in Apr-26 GSTR-3B', 't13');
  w2 = E.computeWorkings(d2, c2);
  is('engine: Mar on Table 13 is open while Table 13 is nil', line(w2, 'dti.mar').open, true);
  is('engine: so Oct timing is still open', line(w2, 'dti.oct').open, true);
  d2.gstr9.t13 = { i: 2202.58, c: 0, s: 0, x: 0 };
  w2 = E.computeWorkings(d2, c2);
  is('engine: Mar closed by Table 13', line(w2, 'dti.mar').open, false);
  is('engine: Oct timing closes', line(w2, 'dti.oct').open, false);
  is('engine: Nov timing closes', line(w2, 'dti.nov').open, false);
}
// 18 Dec 2026 (Kunal): Mar split, IGST 6,104.20 on Table 12 and CGST / SGST 2,790 as timing against Aug 405 + Dec 2,385.
{
  const d4 = D.emptyDocs();
  for (const m of Object.keys(d4.portal.monthMeta)) d4.portal.monthMeta[m] = { source: 'extension' };
  d4.duties_input.months.aug.purchase = { i: 0, c: 405, s: 405, x: 0 };
  d4.duties_input.months.dec.purchase = { i: 0, c: 2385, s: 2385, x: 0 };
  d4.portal.months.mar.itcExclRcm = { i: 6104.2, c: 2790, s: 2790, x: 0 };
  d4.gstr9.t12 = { i: 6104.2, c: 0, s: 0, x: 0 };
  const c4 = { ...byMonth, financialYear: '2025-26' };
  const w0 = E.computeWorkings(d4, c4);
  const put = (k, text, extra) => { d4.justifications.lines[k] = { text, diffAt: line(w0, k).diff, by: 'x', at: '2026-12-18T00:00:00Z', ...extra }; };
  put('dti.aug', 'Aug ITC claimed in Mar 3B', { disposition: 'timing' });
  put('dti.dec', 'Dec ITC claimed in Mar 3B', { disposition: 'timing' });
  put('dti.mar', 'IGST reversed in June 2026 3B; CGST/SGST of Aug and Dec', { split: [{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'timing', amount: v(0, 0, 2790, 2790) }] });
  const w4 = E.computeWorkings(d4, c4);
  is('engine split: Mar (Table 12 + timing) closes', line(w4, 'dti.mar').open, false);
  is('engine split: Aug timing closes (Mar IGST covered by Table 12)', line(w4, 'dti.aug').open, false);
  is('engine split: Dec timing closes', line(w4, 'dti.dec').open, false);
  is('engine split: status names both reasons', E.diffStatus(line(w4, 'dti.mar'), 1).label, 'Split: Reversed next FY (Table 12) + Timing, evens out in the year');
  d4.gstr9.t12 = { i: 0, c: 0, s: 0, x: 0 };
  is('engine split: Table 12 nil reopens Mar', line(E.computeWorkings(d4, c4), 'dti.mar').open, true);
}
// 14 Dec 2026: Mar's ITC reversed straight in GSTR-3B 4B(1) under Rule 43, books silent (IGST 1,640, CGST / SGST 2,805).
{
  const d3 = D.emptyDocs();
  for (const m of Object.keys(d3.portal.monthMeta)) d3.portal.monthMeta[m] = { source: 'extension' };
  d3.portal.months.mar.itcExclRcm = { i: -1640, c: -2805, s: -2805, x: 0 };
  const w1 = E.computeWorkings(d3, byMonth);
  is('rev3b: offered on an ITC month line', B.bvpDispositionsFor('dti.mar').some((o) => o.key === 'rev3b'), true);
  is('rev3b: not on output months or the annual ITC line', [B.bvpDispositionsFor('dto.mar'), B.bvpDispositionsFor('itc.books')].some((l) => l.some((o) => o.key === 'rev3b')), false);
  d3.justifications.lines['dti.mar'] = { text: 'Directly reversed as per Rule 43 in GSTR-3B and paid', diffAt: line(w1, 'dti.mar').diff, by: 'x', at: '2026-12-14T00:00:00Z', disposition: 'rev3b' };
  let w2 = E.computeWorkings(d3, byMonth);
  is('rev3b: open while that 3B shows no 4B reversal', /4B\(1\) \+ 4B\(2\) reversed less/.test(line(w2, 'dti.mar').bvp.problem ?? ''), true);
  d3.portal.months.mar.itc4b1 = { i: 1640, c: 2805, s: 2805, x: 0 };
  w2 = E.computeWorkings(d3, byMonth);
  is('rev3b: closes when 4B(1) holds the difference', line(w2, 'dti.mar').open, false);
  d3.portal.months.mar.itc4b1 = { i: 1640, c: 2000, s: 2805, x: 0 };
  w2 = E.computeWorkings(d3, byMonth);
  is('rev3b: open when one head falls short', line(w2, 'dti.mar').open, true);
  is('rev3b: refused when the return claims more', B.bvpProblem({ disposition: 'rev3b', text: 'x', diff: v(0, 100, 0, 0), hasTax: true, hasTaxable: false, tol: 1, t10: 0, t11: 0, rowsTogether: 0, key: 'dti.mar', rev3b: { i: 500, c: 0, s: 0, x: 0 } }) !== null, true);
}
// 15 Dec 2026: Apr's GSTR-3B claimed ITC of the previous FY (CGST / SGST 549), books silent: 6A1.
{
  const d4 = D.emptyDocs();
  for (const m of Object.keys(d4.portal.monthMeta)) d4.portal.monthMeta[m] = { source: 'extension' };
  d4.portal.months.apr.itcExclRcm = { i: 0, c: 549, s: 549, x: 0 };
  const w1 = E.computeWorkings(d4, byMonth);
  is('prev6a1: offered on Apr', B.bvpDispositionsFor('dti.apr').some((o) => o.key === 'prev6a1'), true);
  is('prev6a1: not after November (s.16(4))', B.bvpDispositionsFor('dti.jan').some((o) => o.key === 'prev6a1'), false);
  is('prev6a1: a quarterly Oct-Dec return still counts', B.bvpDispositionsFor('dti.dec').some((o) => o.key === 'prev6a1'), true);
  is('prev6a1: not on output or the annual ITC line', [B.bvpDispositionsFor('dto.apr'), B.bvpDispositionsFor('itc.books')].some((l) => l.some((o) => o.key === 'prev6a1')), false);
  d4.justifications.lines['dti.apr'] = { text: 'ITC of Previous Year claimed in the current year', diffAt: line(w1, 'dti.apr').diff, by: 'x', at: '2026-12-15T00:00:00Z', disposition: 'prev6a1' };
  let w2 = E.computeWorkings(d4, byMonth);
  is('prev6a1: open while 6A1 is nil', /6A1 holds less/.test(line(w2, 'dti.apr').bvp.problem ?? ''), true);
  d4.duties_input.lastYearEffect = { i: 0, c: 549, s: 549, x: 0 };
  w2 = E.computeWorkings(d4, byMonth);
  is('prev6a1: closes once Last Year Effect (6A1) holds it', line(w2, 'dti.apr').open, false);
  is('prev6a1: 6A1 follows', w2.g9.t6.A1.c, 549);
  d4.portal.months.may.itcExclRcm = { i: 0, c: 100, s: 100, x: 0 };
  const w3 = E.computeWorkings(d4, byMonth);
  d4.justifications.lines['dti.may'] = { text: 'ITC of previous year', diffAt: line(w3, 'dti.may').diff, by: 'x', at: '2026-12-15T00:00:00Z', disposition: 'prev6a1' };
  w2 = E.computeWorkings(d4, byMonth);
  is('prev6a1: Apr keeps its share', line(w2, 'dti.apr').open, false);
  is('prev6a1: May finds 6A1 used up by Apr', line(w2, 'dti.may').open, true);
  is('prev6a1: refused when the books hold more', B.bvpProblem({ disposition: 'prev6a1', text: 'x', diff: v(0, -100, 0, 0), hasTax: true, hasTaxable: false, tol: 1, t10: 0, t11: 0, rowsTogether: 0, key: 'dti.apr', prev6a1: { i: 0, c: 500, s: 0, x: 0 } }) !== null, true);
  is('prev6a1: a recorded 6A1 effect stands for it', B.dispositionOf({ effect: { kind: 'prev_fy_itc', status: 'applied' } }), 'prev6a1');
}
is('a recorded timing effect stands for the disposition', B.dispositionOf({ effect: { kind: 'timing', status: 'applied' } }), 'timing');
is('a suggested effect does not', B.dispositionOf({ effect: { kind: 'timing', status: 'suggested' } }), undefined);
is('a picked disposition wins over the effect', B.dispositionOf({ disposition: 'drc03', effect: { kind: 'timing', status: 'applied' } }), 'drc03');

// Rule helpers.
is('DRC-03 named as "DRC 03"', B.namesDrc03('paid vide drc 03'), true);
is('DRC-03 not named', B.namesDrc03('paid in cash'), false);
is('a working locked before the rule keeps it', B.bvpLegacyFor({ status: 'locked', locked_at: '2026-12-01T00:00:00Z' }), true);
is('an unlocked working follows it', B.bvpLegacyFor({ status: 'prepared', locked_at: null }), false);
const wL = E.computeWorkings({ ...docs, gstr9: { ...docs.gstr9, g1a: undefined }, justifications: { lines: { 'out.b2c': { text: 'GSTR-1A', diffAt: v(8000, 0, 720, 720), by: 'x', at: 'x' } } } }, { ...ctx, bvpLegacy: true });
is('legacy: a remark alone closes 4A', line(wL, 'out.b2c').open, false);

// The 9C JSON waits while anything is untied.
docs.gstr9.g1a = undefined;
J1('out.b2c', 'Short reported; DRC-03 ARN AD2412250001234', 'drc03');
w = E.computeWorkings(docs, { ...ctx, no9c: false });
const b = J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: ctx.financialYear, workings: w, doc: docs.gstr9c });
is('9C JSON: held (BOOKSTIE)', b.checks.some((c) => c.rule === 'BOOKSTIE'), true);
is('9C JSON: BOOKSTIE leaves Mark prepared alone', J.prepareJsonErrors(b), b.errors - b.awaitingFiledG9 - b.awaitingTie);


// ---- 12 Dec 2026: the recheck (A to G) ----
const T = (i = 0, c = 0, s2 = 0) => ({ i, c, s: s2, x: 0 });
const P = (key, disposition, diff, extra = {}) => B.bvpProblem({ key, disposition, text: 'r', diff, hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, ...extra });
// A: ITC dispositions (diff = return − books).
is('A: Table 12 covers an excess', P('itc.books', 't12', v(0, 0, 5000, 5000), { t12: T(0, 5000, 5000) }), null);
is('A: Table 12 short is refused', P('itc.books', 't12', v(0, 0, 5000, 5000), { t12: T(0, 3000, 3000) }) !== null, true);
is('A: Table 13 covers ITC not claimed', P('itc.books', 't13', v(0, 0, -4000, -4000), { t13: T(0, 4000, 4000) }), null);
is('A: lapsed refused when the return claims more', P('itc.books', 'lapsed', v(0, 0, 100, 100)) !== null, true);
is('A: lapsed allowed when the books hold more', P('itc.books', 'lapsed', v(0, 0, -100, -100)), null);
is('A: Table 10 does not fit an ITC line', P('itc.books', 't10', v(0, 0, 100, 100), { t10: 100 }) !== null, true);
is('A: ITC line offers no Table 10', B.bvpDispositionsFor('itc.books').some((d) => d.key === 't10'), false);
is('A: output line offers no Table 12', B.bvpDispositionsFor('out.b2c').some((d) => d.key === 't12'), false);
is('B: timing offered on dto months only', [B.isMonthLine('dto.apr'), B.isMonthLine('dto.pl'), B.isMonthLine('dti.lye')].join(), 'true,false,false');
// C: Table 10 must hold the line's whole difference.
is('C: Table 10 smaller than the difference refused', B.bvpProblem({ key: 'out.b2c', disposition: 't10', text: 'r', diff: v(8000, 0, 720, 720), hasTax: true, hasTaxable: true, tol: 10, t10: 5000, t11: 0, t10v: v(5000, 0, 450, 450), rowsTogether: 0 }) !== null, true);
is('C: Table 10 holding it closes', B.bvpProblem({ key: 'out.b2c', disposition: 't10', text: 'r', diff: v(8000, 0, 720, 720), hasTax: true, hasTaxable: true, tol: 10, t10: 8000, t11: 0, t10v: v(8000, 0, 720, 720), rowsTogether: 0 }), null);

const d2 = D.emptyDocs();
d2.portal.gstr9.table4.b2c = v(100000, 0, 9000, 9000);
d2.portal.gstr9.table9.cgst.payable = 9000; d2.portal.gstr9.table9.cgst.cash = 9000;
d2.portal.gstr9.table9.sgst.payable = 9000; d2.portal.gstr9.table9.sgst.cash = 9000;
d2.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
d2.sales.partA = [{ id: 'a', ledger: 'Fees 18%', taxable: 108000, rate: 18, igst: 0, cgst: 9720, sgst: null, cess: 0, category: 'b2c', supplyType: 'intra' }];
d2.gstr9.t10 = v(8000, 0, 720, 720);
let w2 = E.computeWorkings(d2, ctx);
is('C: Table 14 payable is tax on 10 − 11, never typed', [w2.g9.t14.cgst.payable, w2.g9.t14.sgst.payable, !line(w2, 'g9.t14.payable')].join(), '720,720,true');
is('C: Table 14 not typed as paid is open', line(w2, 'g9.t14.paid')?.open, true);
d2.gstr9.t14.cgst = { payable: 0, paid: 720 }; d2.gstr9.t14.sgst = { payable: 0, paid: 720 };
w2 = E.computeWorkings(d2, ctx);
is('C: Table 14 paid ties to payable', line(w2, 'g9.t14.paid').open, false);
is('C: Table 14 paid without a DRC-03 set-off is open', line(w2, 'g9.t14.drc03')?.open, true);
w2 = E.computeWorkings(d2, { ...ctx, setOffs: [{ side: 'output', method: 'drc03', tax: T(0, 720, 720) }] });
is('C: with the DRC-03 set off, no Table 14 line open', w2.diffs.filter((d) => d.key.startsWith('g9.t14') && d.open).length, 0);
w2 = E.computeWorkings(d2, { ...ctx, setOffs: [{ side: 'output', method: 'gstr3b', gstr3bPeriod: '05/2026', tax: T(0, 720, 720) }] });
is('C: a next-FY GSTR-3B set-off backs Table 14 paid', w2.diffs.filter((d) => d.key.startsWith('g9.t14') && d.open).length, 0);
w2 = E.computeWorkings(d2, { ...ctx, setOffs: [{ side: 'output', method: 'gstr3b', gstr3bPeriod: '03/2026', tax: T(0, 720, 720) }] });
is('C: a GSTR-3B of this FY does not back Table 14 paid', line(w2, 'g9.t14.drc03')?.open, true);
w2 = E.computeWorkings(d2, { ...ctx, setOffs: [{ side: 'output', method: 'gstr3b', gstr3bPeriod: '05/2026', tax: T(0, 500, 500) }] });
is('C: a part set-off leaves the rest open', line(w2, 'g9.t14.drc03')?.open, true);
// D: a typed-over system figure opens a line.
const P2 = await load('src/lib/gstr9/portalImport.ts');
const typed = P2.applyHandEdits(d2.portal, [{ path: 'gstr9.table4.b2c.t', value: 108000 }]);
is('D: the system figure is kept', typed.system?.['gstr9.table4.b2c.t'], 100000);
w2 = E.computeWorkings({ ...d2, portal: typed }, ctx);
is('D: typed over opens a line', line(w2, 'typed.gstr9.table4.b2c.t')?.open, true);
// E: 5I against the portal.
d2.gstr9.t5Extra.dr_nt = 500;
w2 = E.computeWorkings(d2, ctx);
is('E: 5I books vs portal is a books-vs-portal line', !!line(w2, 'g9.t5.5I')?.bvp, true);
// G: 9C Table 11 above the clause 9 difference reaches Payables.
d2.gstr9c.t11.A = v(10000, 0, 900, 900);
w2 = E.computeWorkings(d2, { ...ctx, no9c: false });
is('G: 9C Table 11 extra in Payables', w2.payables.output.components.some((c) => c.key === 'c11'), true);
w2 = E.computeWorkings(d2, ctx);
is('G: not for a GSTR-9-only client', w2.payables.output.components.some((c) => c.key === 'c11'), false);

// Table 4 rows offsetting each other (15 Dec 2026): the portal shows the original invoice in 4B and its
// amendment in 4K−4L, the books net it in 4B; Table 4 ties in total, Table 5 may not.
{
  const W = (key, diff, extra = {}) => B.bvpProblem({ key, disposition: 'wrong_row', text: 'r', diff, hasTax: true, hasTaxable: true, tol: 10, t10: 0, t11: 0, rowsTogether: 5000, ...extra });
  is('wrong_row: 4B closes inside Table 4 even with Table 5 off', W('out.b2b', v(-180000, 0, -16200, -16200), { table4Diff: v(0) }), null);
  is('wrong_row: 4K−4L closes inside Table 4', W('out.amd', v(180000, 0, 16200, 16200), { table4Diff: v(0) }), null);
  is('wrong_row: refused while Table 4 tax differs', W('out.b2b', v(-180000, 0, -16200, -16200), { table4Diff: v(0, 0, 900, 900), rowsTogether: 0 }) !== null, true);
  is('wrong_row: move to Table 5 closes when 4 + 5 tie and Table 4 tax ties', W('out.b2b', v(10000), { table4Diff: v(10000), rowsTogether: 0 }), null);
  is('wrong_row: refused when 4 + 5 do not tie', W('out.b2b', v(10000), { table4Diff: v(10000) }) !== null, true);
  const rows = [
    { key: 'b2c', table: '4A', diff: v(0) },
    { key: 'b2b', table: '4B', diff: v(-180000, 0, -16200, -16200) },
    { key: 'amd', table: '4K−4L', diff: v(180000, 0, 16200, 16200) },
  ];
  const off = B.table4Offsets(rows, v(0), 10);
  is('table4Offsets: pairs 4B with 4K−4L', (off?.keys ?? []).join(','), 'out.b2b,out.amd');
  is('table4Offsets: remark names the amendment', /4K−4L/.test(off?.text ?? '') && /amendment/.test(off?.text ?? ''), true);
  is('table4Offsets: none while Table 4 does not tie', B.table4Offsets(rows, v(0, 0, 10, 10), 1), null);
}

// 16 Dec 2026: Aug's GSTR-3B not fetched (books CGST / SGST 405), Dec books 2,385 claimed in Mar's GSTR-3B
// (Mar books 30,642.84, 3B 33,432.84). Fetched months alone differ by 405, yet the year ties: the pulled
// GSTR-9's 6A equals the fetched months' 4A, so Aug's GSTR-3B claimed nil and joins the year at nil.
{
  const d5 = D.emptyDocs();
  for (const m of ['jun', 'sep', 'dec', 'mar']) d5.portal.monthMeta[m] = { source: 'as_filed_3b' };
  d5.duties_input.months.aug.purchase = { i: 0, c: 405, s: null, x: 0 };
  d5.duties_input.months.dec.purchase = { i: 0, c: 2385, s: null, x: 0 };
  d5.duties_input.months.mar.purchase = { i: 6104.2, c: 30642.84, s: null, x: 0 };
  const m3b = { i: 6104.2, c: 33432.84, s: 33432.84, x: 0 };
  Object.assign(d5.portal.months.mar, { itcExclRcm: m3b, itc4aTotal: m3b, itc4a5: m3b });
  d5.portal.gstr9.t6A = { ...m3b };
  d5.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T07:28:39Z', arn: null, filedDate: null };
  const w1 = E.computeWorkings(d5, byMonth);
  d5.justifications.lines['dti.dec'] = { text: '2025-26/321 ITC claimed in Mar-26', diffAt: line(w1, 'dti.dec').diff, by: 'x', at: '2026-12-16T00:00:00Z', disposition: 'timing' };
  d5.justifications.lines['dti.mar'] = { text: 'Invoices 2025-26/135 and 321 claimed in Mar-26', diffAt: line(w1, 'dti.mar').diff, by: 'x', at: '2026-12-16T00:00:00Z', disposition: 'timing' };
  let w2 = E.computeWorkings(d5, byMonth);
  is('unfetched: Dec timing closes (6A shows Aug claimed nil)', line(w2, 'dti.dec').open, false);
  is('unfetched: Mar timing closes', line(w2, 'dti.mar').open, false);
  d5.portal.gstr9.t6A = { i: 6104.2, c: 33837.84, s: 33837.84, x: 0 };
  w2 = E.computeWorkings(d5, byMonth);
  is('unfetched: open when 6A says Aug claimed ITC', line(w2, 'dti.dec').open, true);
  d5.portal.gstr9.t6A = { i: 0, c: 0, s: 0, x: 0 };
  d5.portal.gstr9Meta = { source: null };
  w2 = E.computeWorkings(d5, byMonth);
  is('unfetched: without GSTR-9 the warning says to fetch Aug', /GSTR-3B for Aug is not fetched/.test(line(w2, 'dti.dec').bvp.problem ?? ''), true);
}
// "Paid through DRC-03" counted once (18 Dec 2026, Hatish FY 2025-26): the same excess ITC closed as DRC-03 on its
// GSTR-3B month (dti.may) and on the year's 7J vs books (itc.books) is one DRC-03 of 40,233.90, not 80,467.80.
{
  const t = (c) => ({ i: 0, c, s: c, x: 0 });
  const once = B.drc03TaxOnce([{ key: 'dti.may', tax: t(20116.95) }, { key: 'itc.books', tax: t(20116.95) }]);
  is('drc03TaxOnce: month + year line of the same ITC counted once', once.c + once.s, 40233.9);
  const months = B.drc03TaxOnce([{ key: 'dti.may', tax: t(100) }, { key: 'dti.jun', tax: t(50) }, { key: 'itc.books', tax: t(120) }]);
  is('drc03TaxOnce: months add up, the larger view counts', months.c, 150);
  const out = B.drc03TaxOnce([{ key: 'dto.apr', tax: t(30) }, { key: 'ann1.paid', tax: t(30) }, { key: 'g9.4n9', tax: t(30) }]);
  is('drc03TaxOnce: output month, Annexure-1 paid and 4N vs 9 counted once', out.c, 30);
  const t4 = B.drc03TaxOnce([{ key: 'out.b2c', tax: t(720) }, { key: 'g9.4n9', tax: t(720) }]);
  is('drc03TaxOnce: a Table 4 row and 4N vs Table 9 counted once', t4.c, 720);
  const apart = B.drc03TaxOnce([{ key: 'dti.may', tax: t(10) }, { key: 'dto.may', tax: t(20) }, { key: 'rcm.annual', tax: t(5) }]);
  is('drc03TaxOnce: ITC, output and RCM are different differences', apart.c, 35);
  // 18 Dec 2026 sweep: RCM is part of what Annexure-1 paid and 4N vs Table 9 compare, so an RCM line and
  // ann1.paid closed DRC-03 are one difference; an output month and an RCM month still add up.
  const rcmOnce = B.drc03TaxOnce([{ key: 'rcm.may', tax: t(2500) }, { key: 'ann1.paid', tax: t(2500) }]);
  is('drc03TaxOnce: RCM month and Annexure-1 paid counted once', rcmOnce.c, 2500);
  const outRcm = B.drc03TaxOnce([{ key: 'dto.aug', tax: t(16000) }, { key: 'rcm.annual', tax: t(2500) }]);
  is('drc03TaxOnce: output month and RCM annual add up', outRcm.c, 18500);
  const outRcmWhole = B.drc03TaxOnce([{ key: 'dto.aug', tax: t(16000) }, { key: 'rcm.may', tax: t(2500) }, { key: 'ann1.paid', tax: t(18500) }, { key: 'g9.4n9', tax: t(18500) }]);
  is('drc03TaxOnce: output + RCM against Annexure-1 paid, the larger view', outRcmWhole.c, 18500);
  // Table 12 part of the excess ITC is not paid again by DRC-03.
  const part12 = B.drc03TaxOnce([{ key: 'itc.books', tax: t(20000) }, { key: 'dti.may', tax: t(20000) }], { lessItc: t(12500) });
  is('drc03TaxOnce: ITC less what Table 12 reversed next FY', part12.c, 7500);
  // Only the owed direction counts (wrong-head payment, ITC under-claim).
  const wrongHead = B.drc03Owed('dto.aug', { i: -32000, c: 16000, s: 16000, x: 0 });
  is('drc03Owed: IGST paid instead of CGST/SGST owes no IGST', wrongHead.i, 0);
  is('drc03Owed: the CGST still owed', wrongHead.c, 16000);
  const under = B.drc03Owed('dti.oct', { i: 0, c: 20000, s: 20000, x: 0 });
  is('drc03Owed: ITC month with books above the return owes nothing', under.c, 0);
  const over = B.drc03Owed('dti.may', { i: 0, c: -20000, s: -20000, x: 0 });
  is('drc03Owed: ITC month with the return above the books owes it', over.c, 20000);
}

// ---- 18 Dec 2026: one line split across reasons (Kunal: IGST reversed next FY in Table 12, CGST / SGST by DRC-03) ----
{
  // dti line, return − books (flipped): IGST 6,104.20, CGST 2,790, SGST 2,790 claimed above the books; Table 12 holds IGST only.
  const diff = v(0, 6104.2, 2790, 2790);
  const t12only = T(6104.2, 0, 0);
  const S = (split, text = 'IGST reversed in June 2026 3B; CGST/SGST paid by DRC-03 ARN AD240626000123', extra = {}) =>
    B.bvpProblem({ key: 'dti.mar', disposition: undefined, split, text, diff, hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, t12: t12only, ...extra });
  is('split: the whole line on Table 12 is refused (Table 12 short)', P('dti.mar', 't12', diff, { t12: t12only }) !== null, true);
  is('split: Table 12 IGST + DRC-03 CGST/SGST closes', S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 2790) }]), null);
  is('split: the DRC-03 part still needs the DRC-03 named', S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 2790) }], 'IGST reversed in June 2026').startsWith('Paid through DRC-03 part'), true);
  is('split: a head left in no part is refused', /SGST 2,790.00 of the difference is in no part/.test(S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 0) }]) ?? ''), true);
  is('split: parts above the difference are refused', /more than the difference/.test(S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 100, 2790, 2790) }]) ?? ''), true);
  is('split: each part checked on its own (Table 12 part too big)', /^Reversed next FY \(Table 12\) part: Table 12 holds less/.test(S([{ disposition: 't12', amount: v(0, 6104.2, 2790) }, { disposition: 'drc03', amount: v(0, 0, 0, 2790) }]) ?? ''), true);
  // Timing as one part (Kunal 18 Dec 2026): Mar CGST/SGST −2,790 evened by Aug 405 + Dec 2,385; IGST only in Mar, on Table 12.
  // Readings return − books: year = IGST 6,104.20 (Mar only), CGST / SGST 0.
  const yearDiff = v(0, 6104.2, 0, 0);
  const TS = (yearCovered) => S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'timing', amount: v(0, 0, 2790, 2790) }], 'IGST reversed in June 2026 3B; CGST/SGST claimed in Aug and Dec', { yearDiff, yearCovered });
  is('split: timing part evens out once the Table 12 part is left out', TS(undefined), null);
  is('split: timing part refused while the year still differs', /year still differs/.test(S([{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'timing', amount: v(0, 0, 2790, 2790) }], 'r', { yearDiff: v(0, 6104.2, 500, 500) }) ?? ''), true);
  is('split: a reason picked twice is refused', /picked twice/.test(S([{ disposition: 'drc03', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 2790) }]) ?? ''), true);
  const j = { text: 'x', split: [{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 2790) }] };
  is('split: dispositionOf is none (no single reason)', B.dispositionOf(j), undefined);
  is('split: hasDisposition finds the DRC-03 part', B.hasDisposition(j, 'drc03'), true);
  // Raw dti residual is books − return (negative): the DRC-03 part takes its sign, so drc03Owed reads CGST / SGST only.
  const drcPart = B.partDiffs(j, v(0, -6104.2, -2790, -2790)).find((p) => p.disposition === 'drc03').diff;
  const owed = B.drc03Owed('dti.mar', drcPart);
  is('split: Payables carries only the DRC-03 part (IGST 0)', owed.i, 0);
  is('split: Payables carries only the DRC-03 part (CGST 2,790)', owed.c, 2790);
  const t12Part = B.partDiffs(j, v(0, -6104.2, -2790, -2790)).find((p) => p.disposition === 't12').diff;
  is('split: Table 12 part is IGST alone', [B.drc03Owed('dti.mar', t12Part).i, B.drc03Owed('dti.mar', t12Part).c].join(), '6104.2,0');
}

// Table 4 rows that offset each other close by themselves (19 Dec 2026, Kunal: V J Desai, 4B −1,80,000 against
// 4K−4L +1,80,000, Table 4 tying): no disposition to pick, a stale DRC-03 pick on one row is ignored, no payable.
{
  const d2 = D.emptyDocs();
  const P4 = d2.portal.gstr9.table4;
  P4.b2b = v(200000, 0, 18000, 18000);
  P4.amd_neg = v(20000, 0, 1800, 1800);
  d2.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d2.sales.partA = [{ id: 'a', ledger: 'Fees 18%', taxable: 180000, rate: 18, igst: 0, cgst: 16200, sgst: 16200, cess: 0, category: 'b2b', supplyType: 'intra' }];
  d2.justifications.lines['out.amd'] = { text: 'reported in another row', disposition: 'drc03', by: 'x', at: '2026-12-15T00:00:00Z' };
  const wo = E.computeWorkings(d2, ctx);
  is('offset: 4B differs by -20,000', line(wo, 'out.b2b')?.diff.t, -20000);
  is('offset: 4B closes by itself', line(wo, 'out.b2b').open, false);
  is('offset: 4K−4L closes by itself despite the DRC-03 pick', line(wo, 'out.amd').open, false);
  is('offset: 4K−4L is not untied', !!line(wo, 'out.amd').untied, false);
  is('offset: status reads Offset in Table 4', E.diffStatus(line(wo, 'out.b2b'), wo.tolerance).label, 'Offset in Table 4');
  is('offset: Table 4 total closed', line(wo, 'out.total').open, false);
  is('offset: no DRC-03 payable from it', wo.payables.drc03Lines.length, 0);
  P4.amd_neg = v(20000, 0, 1700, 1700);
  const wn = E.computeWorkings(d2, ctx);
  is('offset: not closed while Table 4 tax differs', line(wn, 'out.b2b').open, true);
}

// RCM paid in the next FY's GSTR-3B (24 Dec 2026, Kunal): March 2026 RCM 49,136.7525 a side in the books, paid in the
// May 2026 GSTR-3B 3.1(d) and recorded in Payables. No DRC-03 exists; the RCM month and Annexure-1 payable vs paid are tied by it.
{
  const dr = D.emptyDocs();
  const P4 = dr.portal.gstr9.table4;
  P4.at = v(4772000, 0, 178950, 178950);
  ['cgst', 'sgst'].forEach((h) => { dr.portal.gstr9.table9[h].payable = 178950; dr.portal.gstr9.table9[h].cash = 178950; });
  dr.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-11-24T05:44:15Z', arn: null, filedDate: null };
  dr.portal.monthMeta.mar = { source: 'as_filed_3b', status: 'Filed', arn: 'X', fetchedAt: '2026-12-21T10:03:04Z', filedDate: '2026-04-22' };
  dr.sales.partA = [{ id: 'a', ledger: 'Flat advance', taxable: 4772000, rate: 7.5, igst: 0, cgst: 178950, sgst: null, cess: 0, category: 'at', supplyType: 'intra' }];
  dr.rcm.categories = [{ id: 'r', name: 'Carting RCM', rate: 5, itcTable: 'none', supplyType: 'intra', months: { mar: { taxable: 1965470.1 } } }];
  const cr = { ...ctx, noItcBuilder: true };
  const by = (setOffs) => E.computeWorkings(dr, { ...cr, setOffs });
  const so = (o) => ({ side: 'output', method: 'gstr3b', gstr3bPeriod: '05/2026', gstr3bTable: '3.1(d)', tax: { i: 0, c: 49136.76, s: 49136.76, x: 0 }, ...o });
  const wr0 = by([]);
  const J2 = (k, text) => { dr.justifications.lines[k] = { text, disposition: 'drc03', diffAt: line(wr0, k).diff, by: 'x', at: '2026-12-23T00:00:00Z' }; };
  J2('rcm.mar', 'RCM has been paid');
  J2('ann1.paid', 'RCM paid through GSTR 3B of May 2026');
  is('RCM: the remark must say how it was paid', line(by([so()]), 'rcm.mar').open, true);
  J2('rcm.mar', 'RCM has been paid through GSTR 3B of May 2026');
  const held = (w) => E.signoffBlockers(w).filter((d) => ['rcm.mar', 'ann1.paid', 'pay.balance'].includes(d.key)).map((d) => d.key).join();
  let wr = by([so()]);
  is('RCM: next FY 3B 3.1(d) set-off ties both lines', held(wr), '');
  is('RCM: counted in no untied line', wr.untiedCount, wr.openCount);
  is('RCM: status names the GSTR-3B', E.diffStatus(line(wr, 'rcm.mar'), wr.tolerance).label, 'Paid through next FY GSTR-3B');
  is('RCM: with no set-off all three hold', held(by([])), 'rcm.mar,ann1.paid,pay.balance');
  is('RCM: a part set-off still holds', held(by([so({ tax: { i: 0, c: 40000, s: 40000, x: 0 } })])), 'rcm.mar,ann1.paid,pay.balance');
  is('RCM: a GSTR-3B of this FY does not answer it', held(by([so({ gstr3bPeriod: '03/2026' })])), 'rcm.mar,ann1.paid');
  is('RCM: a 3.1(a) set-off does not answer it', held(by([so({ gstr3bTable: '3.1(a)' })])), 'rcm.mar,ann1.paid');
  is('RCM: the line says why', /Table 3\.1\(d\)/.test(E.untiedReason(line(by([so({ gstr3bTable: '3.1(a)' })]), 'rcm.mar'))), true);
  is('RCM: a DRC-03 still answers it', held(by([so({ method: 'drc03', gstr3bPeriod: null, gstr3bTable: null })])), '');
  // The same set-off never also stands for Table 14.
  dr.gstr9.t10 = v(1000000, 0, 49136.76, 49136.76);
  dr.gstr9.t14.cgst = { payable: 49136.76, paid: 49136.76 }; dr.gstr9.t14.sgst = { payable: 49136.76, paid: 49136.76 };
  is('RCM: its 3B set-off does not back Table 14 too', line(by([so()]), 'g9.t14.drc03')?.open, true);
  // Outward tax and ITC keep their own reasons.
  is('outward line: a 3B alone is not a DRC-03', B.paidIn3bLine('out.b2c') || B.paidIn3bLine('dto.mar') || B.paidIn3bLine('itc.books'), false);
  const wo3 = E.computeWorkings(docs, { ...ctx, setOffs: [so({ tax: { i: 0, c: 720, s: 720, x: 0 } })] });
  is('outward line closed DRC-03 with only a 3B set-off is held', line(wo3, 'out.b2c').untied || line(wo3, 'out.b2c').open, true);
}

// Credit notes (4I) are deducted in Table 4 (Kunal, 25 Dec 2026; Pride Drugs FY 2025-26): a March credit note in the
// books, reported in June's GSTR-1, makes 4I higher in books and the supply lower, so Table 11 is the right reason.
{
  const dc = D.emptyDocs();
  const P = dc.portal.gstr9;
  P.table4.b2b = v(10000000, 1800000); P.table4.cr_nt = v(1000, 0);
  P.table9.igst.payable = 1800000; P.table9.igst.cash = 1800000;
  dc.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-25T05:00:00Z', arn: null, filedDate: null };
  const L = (id, taxable, igst) => ({ id, ledger: id, taxable, rate: 18, igst, cgst: 0, sgst: null, cess: 0, category: 'b2b', supplyType: 'inter' });
  dc.sales.partA = [L('Sales', 10000000, 1800000), L('Sales return', -816530, -146975.4)];
  const cw = () => E.computeWorkings(dc, ctx);
  const why = (k, disposition, extra = {}) => { dc.justifications.lines[k] = { text: 'March 26 credit note in GSTR-1 of June 26, tax by DRC-03 ARN X', disposition, diffAt: line(cw(), k).diff, by: 'x', at: '2026-12-25T00:00:00Z', ...extra }; };
  const problem = (k) => line(cw(), k).bvp.problem ?? '';
  is('4I: books above the portal', line(cw(), 'out.cr_nt').diff.t, 815530);
  why('out.cr_nt', 't11');
  is('4I: Table 11 nil still refused', /Table 11 is nil/.test(problem('out.cr_nt')), true);
  dc.gstr9.t11 = v(800000, 146975.4);
  is('4I: Table 11 short refused', /Table 11 holds less/.test(problem('out.cr_nt')), true);
  dc.gstr9.t11 = v(815530, 146975.4);
  is('4I: Table 11 closes it', line(cw(), 'out.cr_nt').open, false);
  is('4I closed: the total is covered, not doubled', [line(cw(), 'out.total').open, Math.abs(line(cw(), 'out.total').bvp.residual.t) < 0.005, Math.abs(line(cw(), 'out.total').bvp.residual.i) < 0.005].join(), 'false,true,true');
  is('4I closed: Annexure-1 G is covered', line(cw(), 'ann1.income').open, false);
  why('out.total', 't11');
  is('4I and the total both with Table 11 stay closed', line(cw(), 'out.cr_nt').open || line(cw(), 'out.total').open, false);
  dc.gstr9.t10 = v(815530, 146975.4);
  why('out.cr_nt', 't10');
  is('4I: Table 10 refused, names Table 11', /Use Table 11/.test(problem('out.cr_nt')), true);
  why('out.cr_nt', 'paid_more');
  is('4I: "portal tax higher" fits', line(cw(), 'out.cr_nt').open, false);
  why('out.cr_nt', 'drc03');
  const owed = (k) => cw().payables.drc03Lines.find((l) => l.key === k)?.tax.i;
  is('4I: more credit notes in books owe nothing by DRC-03', owed('out.cr_nt'), 0);
  why('out.cr_nt', undefined, { split: [{ disposition: 't11', amount: v(815530, 100000) }, { disposition: 'paid_more', amount: v(0, 46975.4) }] });
  is('4I: a split with Table 11 closes', problem('out.cr_nt'), '');
  // The other way round: the portal holds more credit notes than the books.
  P.table4.cr_nt = v(1632060, 293950.8);
  delete dc.justifications.lines['out.total'];
  why('out.cr_nt', 't11');
  is('4I lower in books: Table 11 refused, names Table 10', /Use Table 10/.test(problem('out.cr_nt')), true);
  why('out.cr_nt', 't10');
  is('4I lower in books: Table 10 closes it', line(cw(), 'out.cr_nt').open, false);
  why('out.cr_nt', 'paid_more');
  is('4I lower in books: "portal tax higher" refused', line(cw(), 'out.cr_nt').open, true);
  why('out.cr_nt', 'drc03');
  is('4I lower in books: the tax is owed by DRC-03', owed('out.cr_nt'), 146975.4);
  // Previous FY supplies on 4I keep closing the line.
  is('prev FY on 4I', B.bvpProblem({ key: 'out.cr_nt', disposition: 'prev_fy', text: 'x', diff: v(500, 90), hasTax: true, hasTaxable: true, tol: 10, t10: 0, t11: 0, rowsTogether: 0, prevFy: { off: v(500, 90), leftOut: false } }), null);
  // Table 5: 5H and 5K are deducted, the other rows are not.
  const t5 = (key, disposition, t) => B.bvpProblem({ key, disposition, text: 'x', diff: v(t), hasTax: false, hasTaxable: true, tol: 10, t10: 9999, t11: 9999, rowsTogether: 0 });
  is('5H / 5K above the portal: Table 11', t5('g9.t5.5H', 't11', 500) ?? t5('g9.t5.5K', 't11', 500), null);
  is('5H below the portal: Table 10', t5('g9.t5.5H', 't10', -500), null);
  is('5D and 4K−4L keep the plain direction', !!t5('g9.t5.5D', 't11', 500) && !!t5('out.amd', 't11', 500), true);
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall books-vs-portal checks passed');

#!/usr/bin/env node
// Checks the Builder advance roll-forward of GSTR-9C Table 5
// (src/lib/gstr9/builderAdvances.ts and its wiring in engine.ts) on the firm's
// TURNOVER IN 9C sheet layout, on illustrative figures for three years:
//
//   node scripts/verify-gstr9-builder-adv.mjs

import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const B = await load('src/lib/gstr9/builderAdvances.ts');
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');

let failed = 0;
const eq = (label, got, want) => {
  const ok = Math.abs(got - want) < 0.011;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};

// FY 2022-23: first year of the chain.
const y1 = { ...B.emptyBuilderAdv(), closingAdvance: 41710985.84, revenue: 40400000 };
const r1 = B.rollForward(y1);
eq('22-23 advance received', r1.received, 82110985.84);
eq('22-23 unadjusted at end', r1.unadjustedEnd, 41710985.84);

const y2 = { ...B.emptyBuilderAdv(B.carryForward(y1)), closingAdvance: 68778986, revenue: 68188500 };
const r2 = B.rollForward(y2);
eq('23-24 opening = 22-23 closing', y2.openingAdvance, 41710985.84);
eq('23-24 advance received', r2.received, 95256500.16);
eq('23-24 received to date', r2.receivedToDate, 177367486);
eq('23-24 sales to date', r2.salesToDate, 108588500);
eq('23-24 unadjusted at end', r2.unadjustedEnd, 68778986);

const y3 = {
  ...B.emptyBuilderAdv(B.carryForward(y2)), closingAdvance: 183985.84, revenue: 170440000,
  adjustments: [{ id: 'a', row: 'O', label: 'Advance refunded to a cancelled member', amount: 751000, reason: 'x' }],
};
const r3 = B.rollForward(y3);
eq('24-25 advance received', r3.received, 101844999.84);
eq('24-25 received to date', r3.receivedToDate, 279212485.84);
eq('24-25 sales to date', r3.salesToDate, 279028500);
eq('24-25 unadjusted at end', r3.unadjustedEnd, 183985.84);
eq('24-25 5I', r3.t5.I, 68778986);
eq('24-25 5C', r3.t5.C, 183985.84);
eq('24-25 5O', r3.t5.O, 751000);

// Wired into the engine: 5A from the audit report, 5Q from the filed GSTR-9 pulled from the portal
// (ctx.filedG9, since 10 Dec 2026; 5Q is no longer typed).
const docs = D.emptyDocs();
docs.gstr9c.t5A = 170440000;
const filedG9 = { financialYear: '2024-25', turnover: 102596000.01, taxable: null, paid: null, itc: null, parts: {}, unread: [], pulledAt: null, arn: null, filedDate: null };
docs.gstr9c.t5.I = 999; // typed values of the rows the roll-forward fills are not used
docs.gstr9c.builderAdv = y3;
const w = E.computeWorkings(docs, { clientName: 'T', gstin: '27AAAAA0000A1Z5', financialYear: '2024-25', noItcBuilder: false, filedG9 });
eq('engine 5I from the roll-forward', w.gstr9c.t5.rows.I, 68778986);
eq('engine 5P', w.gstr9c.t5.P, 102595999.84);
eq('engine 5R (rounding only)', w.gstr9c.t5.R, 0.17);
is('engine exposes the roll-forward', !!w.gstr9c.builderAdv, true);
const off = D.emptyDocs();
off.gstr9c.t5.I = 5;
is('off: typed 5I kept', E.computeWorkings(off, { clientName: 'T', gstin: 'x', financialYear: '2024-25', noItcBuilder: false }).gstr9c.t5.rows.I, 5);

// Table 5 walk (table5Lines.ts): every row that feeds 5P, the utility's signs, so it adds up to 5P
// even with 5O's capital goods part and a typed row the roll-forward does not fill (2 Dec 2026).
const L = await load('src/lib/gstr9/table5Lines.ts');
const cgDocs = D.emptyDocs();
cgDocs.gstr9c.t5A = 86689361;
cgDocs.gstr9c.t5OCg = 200000;
cgDocs.gstr9c.t5.D = 1000;
cgDocs.gstr9c.builderAdv = { ...B.emptyBuilderAdv(), openingAdvance: 101399500, closingAdvance: 3802000, revenue: 229780000,
  adjustments: [{ id: 'j', row: 'J', label: 'Credit note in the books', amount: 5000, reason: 'x' }] };
const wc = E.computeWorkings(cgDocs, { clientName: 'T', gstin: '27AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false });
eq('5P = A + C − I + D + J + O(capital goods)', wc.gstr9c.t5.P, 86689361 + 3802000 - 101399500 + 1000 + 5000 + 200000);
const walk = L.table5Walk(wc.gstr9c.t5.rows, wc.gstr9c.t5.OCg, ['B', 'C', 'H', 'I']);
eq('walk adds up to 5P', walk.reduce((s, l) => s + l.effect, 0), wc.gstr9c.t5.P);
is('walk lists 5O capital goods', walk.some((l) => l.key === 'Ocg' && l.value === 200000), true);
is('walk lists a typed 5D', walk.some((l) => l.key === 'D'), true);
is('5J adds (utility sign)', walk.find((l) => l.key === 'J').sign, 1);
is('5I takes off', walk.find((l) => l.key === 'I').sign, -1);
const revLine = wc.diffs.find((d) => d.key === 'gstr9c.builder.5A');
is('5A vs revenue line raised', !!revLine, true);
eq('5A vs revenue gap', revLine.diff.t, 86689361 - 229780000);
const tied5A = E.computeWorkings({ ...cgDocs, gstr9c: { ...cgDocs.gstr9c, t5A: 229780000 } }, { clientName: 'T', gstin: '27AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false });
eq('5A = revenue: 5P = advance received + other rows', tied5A.gstr9c.t5.P, B.rollForward(cgDocs.gstr9c.builderAdv).received + 1000 + 5000 + 200000);

// The one-open-year rule.
const chain = [
  { fy: '2022-23', doc: y1, closed: true, closedHow: 'closed' },
  { fy: '2023-24', doc: y2, closed: true, closedHow: 'locked' },
  { fy: '2024-25', doc: y3, closed: false, closedHow: null },
];
is('open year editable', B.editableReason('2024-25', chain), null);
is('closed year refused', B.editableReason('2023-24', chain) !== null, true);
is('year before open refused', B.editableReason('2025-26', chain) !== null, true);
is('openings carried', B.openingsDiffer(y3, B.carryForward(y2)), false);
is('prevFy', B.prevFy('2025-26'), '2024-25');

// Tie-out typed from the collection register (GSTR-1 / 3B not prepared in the app).
const tied = B.rollForward({ ...y3, tieOut: { source: 'books', receipts: 96427564, gstIncluded: 2669935, chequeReturns: 450000, refunds: 751000, readAt: '', note: '' } });
eq('tie-out net = collected − GST − cheque returns − refunds', tied.tieOut.net, 92556629);
eq('tie-out difference against advance received', tied.tieOut.diff, 92556629 - 101844999.84);
is('old stored tie-out still reads (no GST / cheque fields)', B.normalizeBuilderAdv({ ...y3, tieOut: { receipts: 10, refunds: 1 } }).tieOut.gstIncluded, 0);

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll Builder advance roll-forward checks passed.');

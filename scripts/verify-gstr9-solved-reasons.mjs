#!/usr/bin/env node
// GSTR-9 / 9C: a solved difference takes its reason with it (Kunal, 22 Dec 2026; docs/GSTR9_9C_WORKINGS.md §28).
//
//   node scripts/verify-gstr9-solved-reasons.mjs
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
const S = await load('src/lib/gstr9/solvedReasons.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t = 0, i = 0, c = 0, s = 0, x = 0) => ({ t, i, c, s, x });
const line = (key, diff, more = {}) => ({ key, label: key, diff, hasTax: true, hasTaxable: false, ...more });
const why = (diffAt, more = {}) => ({ text: 'Because', diffAt, by: 'A', at: '2026-12-22T00:00:00Z', ...more });
const plan = (lines, diffs, { g = {}, seen, tolerance = 10, ctx = {} } = {}) =>
  S.planSolvedReasons({ justifications: { lines }, gstr9c: g }, { diffs, tolerance, ctx }, seen);
const cleared = (...a) => plan(...a).clear.map((c) => c.key);

// ── Through the engine: 5R and Table 6 ──
{
  const docs = D.emptyDocs();
  const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
  docs.gstr9c.t5A = 100000;
  let w = E.computeWorkings(docs, ctx);
  const d = w.diffs.find((x) => x.key === 'gstr9c.5R');
  docs.justifications.lines['gstr9c.5R'] = why(d.diff);
  docs.gstr9c.t6Reasons = 'Because';
  w = E.computeWorkings(docs, ctx);
  is('5R still differs: nothing goes', S.isNilPlan(S.planSolvedReasons(docs, w)), true);
  docs.gstr9c.t5A = 0;
  w = E.computeWorkings(docs, ctx);
  const p = S.planSolvedReasons(docs, w);
  is('5R solved: its reason goes', p.clear.map((c) => c.key), ['gstr9c.5R']);
  is('5R solved: Table 6 goes with it', p.tables, ['t6Reasons']);
}
// ── What counts as solved ──
is('nil', cleared({ 'dti.mar': why(v(0, 500)) }, [line('dti.mar', v())]), ['dti.mar']);
is('within the tolerance', cleared({ 'dti.mar': why(v(0, 500)) }, [line('dti.mar', v(0, 10))]), ['dti.mar']);
is('above the tolerance on one head', cleared({ 'dti.mar': why(v(0, 500)) }, [line('dti.mar', v(0, 0, 10.5))]), []);
is('a value the line does not compare is ignored', cleared({ 'dti.mar': why(v(0, 500)) }, [line('dti.mar', v(900))]), ['dti.mar']);
is('a value the line compares counts', cleared({ 'out.b2b': why(v(900)) }, [line('out.b2b', v(900), { hasTaxable: true })]), []);
is('a note written while it tied stays', cleared({ 'dti.mar': why(v(0, 4)) }, [line('dti.mar', v())]), []);
is('the tolerance raised over an unmoved difference', cleared({ 'dti.mar': why(v(0, 50)) }, [line('dti.mar', v(0, 50))], { tolerance: 100 }), []);
is('timing: the month still differs though the year ties',
  cleared({ 'dti.dec': why(v(0, 0, 2385), { disposition: 'timing' }) }, [line('dti.dec', v(0, 0, 2385)), line('dti.mar', v(0, 0, -2385))]), []);
// ── Lines no longer listed ──
is('month cleared from the portal data: unknown, stays', cleared({ 'dti.mar': why(v(0, 500)) }, [line('dti.apr', v())]), []);
is('GSTR-9 not fetched: Table 4 row stays', cleared({ 'out.b2b': why(v(500)) }, []), []);
is('Table 4 row nil on both sides', cleared({ 'out.b2b': why(v(500)) }, [line('out.total', v())]), ['out.b2b']);
is('missing GSTR-3B now fetched', cleared({ 'dti.no3b': why(v(0, 405)) }, [line('dti.aug', v())]), ['dti.no3b']);
is('all GSTR-3Bs cleared: 4B(1) line stays', cleared({ 'itc.7e4b1': why(v(0, 405)) }, []), []);
is('typed figure reset to the system one', cleared({ 'typed.gstr9.table4.b2b.t': why(v(500)) }, [line('out.total', v())]), ['typed.gstr9.table4.b2b.t']);
is('no audit report total: stays', cleared({ 'sales.audit': why(v(500)) }, [line('out.total', v())]), []);
// ── Effects standing in a table ──
const eff = (kind, status) => ({ effect: { kind, status, amount: v(0, 500) } });
is('applied to Table 12: held', cleared({ 'itc.books': why(v(0, 500), eff('next_fy_t12', 'applied')) }, [line('itc.books', v())]), []);
is('undone: goes', cleared({ 'itc.books': why(v(0, 500), eff('next_fy_t12', 'suggested')) }, [line('itc.books', v())]), ['itc.books']);
is('an effect with no table does not hold it', cleared({ 'itc.books': why(v(0, 500), eff('pay_drc03', 'applied')) }, [line('itc.books', v())]), ['itc.books']);
// ── Splits ──
const split = [{ disposition: 't12', amount: v(0, 6104.2) }, { disposition: 'drc03', amount: v(0, 0, 2790, 2790) }];
{
  const j = { 'dti.mar': why(v(0, -6104.2, -2790, -2790), { split }) };
  is('split, nothing solved', S.isNilPlan(plan(j, [line('dti.mar', v(0, -6104.2, -2790, -2790))])), true);
  const one = plan(j, [line('dti.mar', v(0, 0, -2790, -2790))]);
  is('split, IGST solved: reason stays', one.clear, []);
  is('split, IGST solved: DRC-03 is left as the disposition', [one.prune[0].next.disposition, one.prune[0].next.split ?? null, one.prune[0].dropped], ['drc03', null, ['t12']]);
  is('split, IGST solved: the difference it was written against is kept (Re-check)', one.prune[0].next.diffAt, v(0, -6104.2, -2790, -2790));
  is('the pruned reason is not pruned again', S.isNilPlan(plan({ 'dti.mar': one.prune[0].next }, [line('dti.mar', v(0, 0, -2790, -2790))])), true);
  is('split, all solved', cleared(j, [line('dti.mar', v())]), ['dti.mar']);
  is('what is left to check is named', S.leftToCheck(plan(j, [line('dti.mar', v())])),
    'Table 12 keeps its figures: check whether they are still right. Any DRC-03 set-off stays on Payables.');
}
// ── A reasons table filled before it was linked ──
{
  const g = { t13Reasons: 'Old text' };
  const open = line('gstr9c.12F', v(0, 500));
  const seen = new Map();
  S.noteOpenTables({ gstr9c: g }, { diffs: [open], tolerance: 10 }, seen);
  is('table text seen while 12F differed goes', plan({}, [line('gstr9c.12F', v())], { g, seen }).tables, ['t13Reasons']);
  is('table text of unknown origin stays', plan({}, [line('gstr9c.12F', v())], { g }).tables, []);
  is('table text written after it was solved stays', plan({}, [line('gstr9c.12F', v())], { g: { t13Reasons: 'New' }, seen }).tables, []);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('verify-gstr9-solved-reasons: all checks passed');

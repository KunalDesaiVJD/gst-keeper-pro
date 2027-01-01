#!/usr/bin/env node
// Checks the rules' reading of remarks and Apply / Undo (src/lib/gstr9/remarkEffects.ts, §10 of
// docs/GSTR9_9C_WORKINGS.md). Run: node scripts/verify-remark-effects.mjs
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
const built = buildSync({ entryPoints: [fileURLToPath(new URL('../src/lib/gstr9/remarkEffects.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false });
const m = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));

const line = (key, diff, o = {}) => ({ key, label: key, step: 'duties', diff: { t: 0, i: 0, c: 0, s: 0, x: 0, ...diff }, hasTax: true, hasTaxable: false, ...o });
const fy = '2025-26';
const kind = (l, r) => m.suggestFromRules(l, r, fy).kind;

// ITC of this FY availed / reversed in next FY.
assert.equal(kind(line('dti.03', { c: 900, s: 900 }), 'Invoice booked in March, ITC claimed in GSTR-3B of April 2026'), 'next_fy_t13');
assert.equal(kind(line('itc.books', { i: 500 }), 'Claimed in May-26 3B'), 'next_fy_t13');
assert.equal(kind(line('itc.books', { i: 500 }), 'ITC reversed in next FY return'), 'next_fy_t12');
// Outward of this FY declared / reduced in next FY.
assert.equal(kind(line('dto.03', { c: 90, s: 90 }), 'Invoice of 31 Mar declared in GSTR-1 of 04/2026'), 'next_fy_t10');
assert.equal(kind(line('out.b2b', { t: 1000, i: 180 }, { hasTaxable: true }), 'Credit note issued in FY 2026-27'), 'next_fy_t11');
// Previous FY ITC, DRC-03, timing.
assert.equal(kind(line('dti.04', { c: -50, s: -50 }), 'ITC of last year claimed this year'), 'prev_fy_itc');
assert.equal(kind(line('dto.05', { c: 50, s: 50 }), 'Short paid, paid via DRC-03'), 'pay_drc03');
// Reversed via DRC is a DRC-03 payment, never Table 12 (Kunal, 18 Dec 2026); a DRC-01 is not a payment.
assert.equal(kind(line('itc.books', { c: 100, s: 100 }), 'ITC Reversed in FY 2026-27 via DRC'), 'pay_drc03');
assert.notEqual(kind(line('itc.books', { c: 100, s: 100 }), 'Reply to DRC-01 filed in FY 2026-27'), 'pay_drc03');
assert.equal(kind(line('dto.05', { c: 50, s: 50 }), 'Booked in May 2025, shown in June 2025 3B'), 'timing');
assert.equal(kind(line('dto.05', { c: 50, s: 50 }), 'Rounding'), 'no_effect');

// Amounts: the difference, absolute; SGST = CGST; a named amount spread over the heads.
const d = m.suggestFromRules(line('dti.03', { c: -900, s: -900 }), 'claimed in April 2026', fy);
assert.deepEqual(d.amount, { t: 0, i: 0, c: 900, s: 900, x: 0 });
const s = m.suggestFromRules(line('dti.03', { c: 900, s: 900 }), 'Rs. 1,000 claimed in April 2026', fy);
assert.deepEqual(s.amount, { t: 0, i: 0, c: 500, s: 500, x: 0 });

// Apply then Undo leaves the doc as it was (Table 13 typed; Table 12 on its computed figure).
const doc = { t10: { t: 0, i: 0, c: 0, s: 0, x: 0 }, t11: { t: 0, i: 0, c: 0, s: 0, x: 0 }, t12: null, t13: { i: 10, c: 0, s: null, x: 0 } };
const amt = { t: 0, i: 5, c: 3, s: 3, x: 0 };
const on = m.writeEffect(doc, 't13', amt, 1, { i: 0, c: 0, s: 0, x: 0 });
assert.deepEqual(on.t13, { i: 15, c: 3, s: null, x: 0 });
assert.deepEqual(m.writeEffect(on, 't13', amt, -1, { i: 0, c: 0, s: 0, x: 0 }).t13, { i: 10, c: 0, s: null, x: 0 });
const t12 = m.writeEffect(doc, 't12', amt, 1, { i: 100, c: 0, s: 0, x: 0 }).t12;
assert.deepEqual(t12, { i: 105, c: 3, s: null, x: 0 });
const t10 = m.writeEffect(doc, 't10', { t: 1000, i: 0, c: 90, s: 90, x: 0 }, 1, { i: 0, c: 0, s: 0, x: 0 }).t10;
assert.deepEqual(t10, { t: 1000, i: 0, c: 90, s: 90, x: 0 });

// Next FY: only applied next-FY effects carry.
const eff = (kind, status) => ({ kind, status, amount: { t: 0, i: 5, c: 0, s: 0, x: 0 }, remark: 'r', summary: '', thisFy: '', nextFy: null, source: 'rules', confidence: 'low', suggestedAt: '' });
const carried = m.carriedEffects({ lines: {
  a: { text: 'claimed Apr 26', effect: eff('next_fy_t13', 'applied') },
  b: { text: 'x', effect: eff('next_fy_t12', 'suggested') },
  c: { text: 'y', effect: eff('timing', 'applied') },
} }, [{ key: 'a', label: 'Input tax Mar' }]);
assert.equal(carried.length, 1);
assert.equal(carried[0].lineLabel, 'Input tax Mar');
assert.equal(m.carriedFor('dti.04', carried).length, 1);
assert.equal(m.carriedFor('dto.04', carried).length, 0);
assert.match(m.carriedReason(carried, '2025-26'), /6A1/);
// A reason picked on Table 13 carries without a box being pressed (docs §87), once, and not beside an applied one.
{
  const v = { t: 0, i: 0, c: -700, s: -700, x: 0 };
  const l = (key) => ({ key, label: key, diff: v, bvp: { residual: v }, open: false, stale: false, requiresReason: true });
  const doc = { lines: { 'itc.books': { text: 'claimed', disposition: 't13' }, 'dti.year': { text: 'claimed', disposition: 't13' } } };
  const got = m.carriedEffects(doc, [l('dti.year'), l('itc.books')]);
  assert.deepEqual(got.map((x) => [x.lineKey, x.kind, x.amount.c]), [['itc.books', 'next_fy_t13', 700]]);
  doc.lines['itc.books'].effect = { ...eff('next_fy_t13', 'applied'), amount: { t: 0, i: 0, c: 700, s: 700, x: 0 } };
  assert.equal(m.carriedEffects(doc, [l('dti.year'), l('itc.books')]).length, 1);
}
// The box shows only where a table lacks the amount, and never on GSTR-9C.
{
  const e = { ...eff('next_fy_t13', 'suggested'), amount: { t: 0, i: 0, c: 700, s: 700, x: 0 } };
  const none = { t10: {}, t11: {}, t12: {}, t13: { i: 0, c: 0, s: 0, x: 0 } };
  const has = { ...none, t13: { i: 0, c: 700, s: 700, x: 0 } };
  const at = (key, disposition) => ({ key, bvp: {}, justification: { disposition } });
  assert.equal(m.effectToDo(at('itc.books', 't13'), e, none, 10), true);
  assert.equal(m.effectToDo(at('itc.books', 't13'), e, has, 10), false);
  assert.equal(m.effectToDo(at('itc.books', 'lapsed'), e, none, 10), false);
  assert.equal(m.effectToDo(at('gstr9c.14T'), e, none, 10), false);
  assert.equal(m.effectToDo(at('gstr9c.14T'), { ...e, status: 'applied' }, none, 10), true);
  assert.equal(m.effectToDo(at('itc.books', 'lapsed'), { ...e, kind: 'no_effect' }, none, 10), false);
}
console.log('verify-remark-effects: ok');

// The same money applied once (18 Dec 2026 sweep): Hatish-style month line + year line both applied to Table 12.
{
  const eff = (kind, c) => ({ text: 'x', effect: { kind, amount: { t: 0, i: 0, c, s: c, x: 0 }, status: 'applied' } });
  const lines = { 'dti.may': eff('next_fy_t12', 10058.47) };
  const d1 = m.effectDelta(lines, 't12', 'itc.books', { t: 0, i: 0, c: 10058.47, s: 10058.47, x: 0 });
  assert.equal(d1.c, 0, 'year line of the same ITC adds nothing to Table 12');
  const d2 = m.effectDelta(lines, 't12', 'dti.jun', { t: 0, i: 0, c: 500, s: 500, x: 0 });
  assert.equal(d2.c, 500, 'another month adds its own');
  const both = { ...lines, 'itc.books': eff('next_fy_t12', 10058.47) };
  assert.equal(m.effectDelta(both, 't12', 'dti.may', null).c, 0, 'undo of one leaves what the other still holds');
  assert.equal(m.effectsInTable(both, 't12').c, 10058.47, 'Table 12 holds the difference once');
  const t10 = { 'out.b2b': eff('next_fy_t10', 900), 'g9.4n9': eff('next_fy_t10', 900) };
  assert.equal(m.effectsInTable(t10, 't10').c, 900, 'Table 4 row and 4N vs Table 9 count once in Table 10');
}
// Credit notes (4I) are deducted: more in books is less supply, Table 11 (Pride Drugs, 25 Dec 2026).
{
  const cr = (t, i) => line('out.cr_nt', { t, i }, { hasTaxable: true });
  assert.equal(kind(cr(815530, 146975.4), 'March 26 note included in GSTR-1 of June 26'), 'next_fy_t11');
  assert.equal(kind(cr(-500, -90), 'Credit note in GSTR-1 of June 26'), 'next_fy_t10');
  // The row and its total carry the same reason: Table 11 takes the money once, whichever is applied first.
  const e = (t, i, k = 'next_fy_t11') => ({ text: 'x', diffAt: { t: -t, i: -i, c: 0, s: 0, x: 0 }, effect: { kind: k, amount: { t, i, c: 0, s: 0, x: 0 }, status: 'applied' } });
  const row = e(815530, 146975.4);
  const total = e(815529.32, 146975.41);
  assert.equal(m.effectsInTable({ 'out.cr_nt': row, 'out.total': total }, 't11').t, 815530, 'row and total once');
  assert.equal(m.effectsInTable({ 'out.cr_nt': row, 'out.total': total, 'ann1.income': total }, 't11').t, 815530, 'Annexure-1 G too');
  assert.equal(m.effectDelta({ 'out.total': total }, 't11', 'out.cr_nt', row.effect.amount).t, 0.68, 'total first, then the row');
  assert.equal(m.effectsInTable({ 'out.total': total }, 't11').t, 815529.32, 'the total alone keeps its amount');
  // Rows going opposite ways: +100 in Table 10, the total (-200) holds the other 300 of Table 11.
  const mixed = { 'out.b2b': e(100, 0, 'next_fy_t10'), 'out.total': { ...e(300, 0), diffAt: { t: -200, i: 0, c: 0, s: 0, x: 0 } }, 'out.cr_nt': e(50, 0) };
  assert.equal(m.effectsInTable(mixed, 't11').t, 300, 'opposite rows are added back');
}
console.log('remark effects: same money applied once ok');

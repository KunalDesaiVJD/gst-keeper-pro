// HSN, reasons and DRC-03 after the sign-off (docs/GSTR9_9C_WORKINGS.md §53):
//   node scripts/verify-after-signoff.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
const out = buildSync({ entryPoints: [fileURLToPath(new URL('../src/lib/gstr9/afterSignoff.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false });
const A = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n += 1; };
const all = { hsn: true, reasons: true };

// What a save may touch
const g9 = { t17: [{ id: 'a' }], t18: [], t13: { i: 5 } };
ok(A.signedChangeAllowed('gstr9', g9, { ...g9, t17: [] }, all), 'HSN opens');
ok(!A.signedChangeAllowed('gstr9', g9, { ...g9, t17: [] }, { hsn: false, reasons: true }), 'HSN needs its duty');
ok(!A.signedChangeAllowed('gstr9', g9, { ...g9, t17: [], t13: { i: 6 } }, all), 'Table 13 does not go along');
ok(A.signedChangeAllowed('gstr9c', { t6Reasons: 'a', t5: 1 }, { t6Reasons: 'b', t5: 1 }, all), '9C reasons open');
ok(!A.signedChangeAllowed('gstr9c', { t5: 1 }, { t5: 2 }, all), '9C figures stay');
ok(!A.signedChangeAllowed('sales', {}, { x: 1 }, all), 'sales stay');
const j = { lines: { a: { text: 'x' }, b: { text: 'y', effect: { status: 'applied', n: 1 } } } };
ok(A.signedChangeAllowed('justifications', j, { lines: { b: j.lines.b, c: { text: 'n' } } }, all), 'a reason is written and another cleared');
ok(!A.signedChangeAllowed('justifications', j, { lines: { a: j.lines.a } }, all), 'an applied effect is not taken off');

// The database's list is the same
const sql = readFileSync(new URL('../supabase/migrations/20261231100000_annual_return_after_pull_edits.sql', import.meta.url), 'utf8');
Object.entries(A.SIGNED_PARTS).filter(([k]) => k !== 'justifications').forEach(([k, p]) => {
  const list = new RegExp(`p_doc_key = '${k}' THEN\\s+v_keys := ARRAY\\[([^\\]]+)\\]`).exec(sql)?.[1].match(/\w+/g);
  assert.deepEqual([...list].sort(), [...p.keys].sort(), `${k}: the same parts in the database`); n += 1;
});

// HSN then and now
const row = (id, hsn, taxable, rate = 18) => ({ id, hsn, rate, taxable, qty: 0, igst: taxable * 0.18, cgst: 0, sgst: 0, cess: 0 });
const e = (id, path, oldValue, newValue, docKey = 'gstr9', x = {}) => ({ id, docKey, path, oldValue, newValue, kind: 'edit', action: 'Edited', changedBy: 'H', changedAt: `2026-12-30T10:00:0${id}Z`, ...x });
const now = { t17: [row('a', '9954', 120), row('n', '9973', 50)], t18: [] };
const log = [
  e(1, ['t17', '#a', 'taxable'], 100, 110), e(2, ['t17', '#a', 'taxable'], 110, 120), e(3, ['t17', '#a', 'igst'], 18, 21.6),
  e(4, ['t17', '#n'], null, row('n', '9973', 50)), e(5, ['t17', '#d'], row('d', '9985', 7), null),
];
const was = A.hsnBefore(now, log);
assert.deepEqual(was.t17.map((r) => [r.hsn, r.taxable]), [['9954', 100], ['9985', 7]]); n += 1;
const edits = A.signedEditsOf([...log,
  e(6, ['lines', 'out.4A', 'text'], 'a', 'b', 'justifications'), e(7, ['lines', 'gstr9c.5R'], null, { text: 'b' }, 'justifications'), e(8, ['t6Reasons'], '', 'b', 'gstr9c'),
  e(9, ['output', '#1'], {}, {}, 'payables', { kind: 'setoff', action: 'Removed set-off' })], now);
assert.deepEqual(edits.hsn.map((h) => [h.hsn, h.was?.taxable ?? null, h.now?.taxable ?? null]), [['9954', 100, 120], ['9973', null, 50], ['9985', 7, null]]); n += 1;
ok(edits.reasons === 2, 'a 9C reason and its form table are one'); ok(edits.setOffsRemoved === 1 && edits.last.at.endsWith('09Z'), 'the set-off, and the last change');
ok(A.signedEditsWords(edits) === '3 HSN lines · 2 reasons · 1 set-off removed', A.signedEditsWords(edits));
// The same figures imported again under new row ids are no change; nor is a figure put back.
ok(A.hsnChanges({ t17: [row('a', '1', 5)], t18: [] }, { t17: [row('z', '1', 5)], t18: [] }).length === 0, 're-import');
ok(!A.anySignedEdit(A.signedEditsOf([e(1, ['t17', '#a', 'taxable'], 120, 1), e(2, ['t17', '#a', 'taxable'], 1, 120)], now)), 'put back');

// Filed on a date (IST)
ok(A.filedHsnSince('2026-12-30', '2026-12-28T10:00:00Z') === '2026-12-29T18:30:00.000Z', 'from the day it was filed');
ok(A.filedHsnSince('2026-12-30', '2026-12-30T06:00:00Z') === '2026-12-30T06:00:00.000Z', 'locked the same day: from the lock');
ok(A.filedHsnSince('2026-12-30', '2026-12-31T06:00:00Z') === '2026-12-29T18:30:00.000Z', 'locked again later: from the day it was filed');
console.log(`after sign-off: ${n} checks passed`);

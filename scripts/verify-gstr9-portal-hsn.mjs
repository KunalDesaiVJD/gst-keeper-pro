#!/usr/bin/env node
// Checks the GSTR-9 Tables 17 / 18 rows read from the portal's auto-populated HSN summary
// (src/lib/gstr9/portalHsn.ts): the portal's shapes are read, a pull fills only an empty or
// untouched table, typed-over cells are named, and a table of the person's own rows is kept.
//
//   node --experimental-strip-types scripts/verify-gstr9-portal-hsn.mjs
import assert from 'node:assert/strict';

const H = await import('../src/lib/gstr9/portalHsn.ts');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };
let seq = 0;
const id = () => `id-${++seq}`;

const items = [
  { hsn_sc: '38220090', desc: 'Microcuvettes', uqc: 'pcs', qty: 70000, isconcstcd: 'N', rt: 12, txval: 1050000, iamt: 126000, camt: 0, samt: 0, csamt: 0 },
  { hsn_sc: '997113', desc: '', uqc: 'NA', qty: 0, rt: 0, txval: '2500.50', iamt: 0, camt: 0, samt: 0, csamt: 0 },
];
const summary = { table17: { items }, table18: { procRecord17: { items: [] } }, _hsnRead: { table17: 'ok (getDetails TABLE17)', table18: 'none' } };

t('reads Table 17 items, numbers and UQC', () => {
  const r = H.readPortalHsn(summary, 't17', id);
  assert.equal(r.read, true);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].hsn, '38220090');
  assert.equal(r.rows[0].uqc, 'PCS');
  assert.equal(r.rows[1].taxable, 2500.5);
  assert.equal(r.taxable, 1052500.5);
  assert.deepEqual(r.rows[0].portal.taxable, 1050000);
});
t('a nil Table 18 is read, with no rows', () => {
  const r = H.readPortalHsn(summary, 't18', id);
  assert.equal(r.read, true);
  assert.equal(r.rows.length, 0);
  assert.equal(H.hsnFillPlan([], r).kind, 'none');
});
t('an older pull (no table, no _hsnRead) is not read', () => {
  const r = H.readPortalHsn({ table4: {} }, 't17', id);
  assert.equal(r.read, false);
});
t('a bare list and hsn_sum wrapper are read', () => {
  assert.equal(H.readPortalHsn({ table17: items }, 't17', id).rows.length, 2);
  assert.equal(H.readPortalHsn({ table17: { hsn_sum: { data: items } } }, 't17', id).rows.length, 2);
});
const portal = H.readPortalHsn(summary, 't17', id);
t('an empty table is filled', () => assert.deepEqual(H.hsnFillPlan([], portal), { kind: 'fill', reason: 'empty' }));
t('the same rows are left alone', () => {
  const again = H.readPortalHsn(summary, 't17', id);
  assert.equal(H.hsnFillPlan(again.rows, portal).kind, 'same');
});
t('earlier untouched portal rows are refreshed', () => {
  const old = H.readPortalHsn({ table17: { items: [items[0]] } }, 't17', id).rows;
  assert.deepEqual(H.hsnFillPlan(old, portal), { kind: 'fill', reason: 'untouched' });
});
t('an edited portal row is kept and named', () => {
  const rows = H.readPortalHsn(summary, 't17', id).rows.map((r, i) => (i === 0 ? { ...r, taxable: 1000000 } : r));
  assert.deepEqual(H.hsnEdited(rows[0]), ['taxable']);
  assert.deepEqual(H.hsnFillPlan(rows, portal), { kind: 'offer', ownRows: 0, editedRows: 1 });
});
t('a typed row of the person\'s own is kept', () => {
  const own = [{ id: 'x', hsn: '8471', description: '', uqc: 'NOS', qty: 1, concessional: false, rate: 18, taxable: 100, igst: 18, cgst: 0, sgst: null, cess: 0 }];
  assert.deepEqual(H.hsnFillPlan(own, portal), { kind: 'offer', ownRows: 1, editedRows: 0 });
  assert.deepEqual(H.hsnEdited(own[0]), []);
});
t('SGST blank mirroring an equal CGST is no edit', () => {
  const r = H.readPortalHsn({ table17: { items: [{ hsn_sc: '1001', uqc: 'KGS', qty: 1, rt: 5, txval: 100, iamt: 0, camt: 2.5, samt: 2.5, csamt: 0 }] } }, 't17', id).rows[0];
  assert.deepEqual(H.hsnEdited({ ...r, sgst: null }), []);
});
t('a pull newer than the table\'s meta', () => {
  assert.equal(H.hsnPullNewer('2026-12-19T10:00:00Z', undefined), true);
  assert.equal(H.hsnPullNewer('2026-12-19T10:00:00Z', { pulledAt: '2026-12-19T10:00:00Z', appliedAt: 'x', rows: 1, taxable: 1 }), false);
  assert.equal(H.hsnPullNewer(null, undefined), false);
});
console.log(`verify-gstr9-portal-hsn: ${n} checks passed`);

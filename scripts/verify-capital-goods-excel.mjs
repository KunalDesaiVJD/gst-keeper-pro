#!/usr/bin/env node
// Checks the Capital goods sold Excel template and import (src/lib/gstr9/capitalGoodsExcel.ts):
// the template round-trips, every row is checked, errors refuse the row, Refs update in place.
//
//   node --experimental-strip-types scripts/verify-capital-goods-excel.mjs
import assert from 'node:assert/strict';

const C = await import('../src/lib/gstr9/capitalGoods.ts');
const X = await import('../src/lib/gstr9/capitalGoodsExcel.ts');

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
let seq = 0;
const opts = (existing = []) => ({ existing, financialYear: '2025-26', newId: () => `new-${++seq}` });
const heads = X.CG_COLUMNS.map((c) => c.header);
const grid = (...rows) => [['Title'], [], heads, ...rows.map((r) => heads.map((h) => r[h] ?? null))];

const existing = { ...C.newCgAsset('a-1'), description: 'Lathe', invoiceDate: '2022-06-15', itc: { i: 180000, c: 0, s: 0, x: 0 }, disposalDate: '2025-09-10', disposalValue: 400000, rate: 18, putToUseDate: '2022-07-01', useClass: 'common', useHistory: [{ fromDate: '2024-04-01', useClass: 'common' }] };

await t('template round-trips the year\'s assets unchanged', async () => {
  const buf = await X.cgTemplateBuffer({ firmName: 'Firm', clientName: 'Client & Co', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', preparedBy: 'Tester', assets: [existing], blankRows: 5 });
  const r = await X.parseCgWorkbook(buf, opts([existing]));
  assert.equal(r.fatal, null);
  assert.equal(r.refused, 0);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].update, true);
  assert.deepEqual(r.rows[0].asset, existing);
});

await t('new row: dates, choices by label or alias, SGST = CGST, output tax', () => {
  const r = X.parseCgGrid(grid({ Asset: 'Car', 'Purchase invoice date': '01/04/2023', ITC: 'ITC taken', 'ITC CGST': '9,000', 'ITC SGST': 9000, Disposal: 'sold', 'Date of sale': new Date(Date.UTC(2025, 11, 5)), Buyer: 'unregistered', Supply: 'Inter-State', 'Rate %': 0.18, 'Transaction value': 50000, 'Output IGST': 9000, 'In Sales ledgers': 'Y' }), opts());
  assert.equal(r.refused, 0, JSON.stringify(r.issues));
  const a = r.rows[0].asset;
  assert.equal(a.invoiceDate, '2023-04-01');
  assert.equal(a.disposalDate, '2025-12-05');
  assert.deepEqual(a.itc, { i: 0, c: 9000, s: 9000, x: 0 });
  assert.equal(a.disposalType, 'sale');
  assert.equal(a.buyerType, 'b2c');
  assert.equal(a.rate, 18);
  assert.deepEqual(a.outTax, { i: 9000, c: 0, s: 0, x: 0 });
  assert.equal(a.inSalesLedger, true);
  assert.equal(r.rows[0].update, false);
});

await t('blank output tax = worked from the rate (null)', () => {
  const r = X.parseCgGrid(grid({ Asset: 'Fan', ITC: 'not taken', Disposal: 'Sale', 'Date of sale': '10-10-2025', 'Rate %': 18, 'Transaction value': 100 }), opts());
  assert.equal(r.rows[0].asset.outTax, null);
});

await t('errors refuse the row, with row number and column', () => {
  const r = X.parseCgGrid(grid(
    { Asset: '', Disposal: 'Sale' },
    { Asset: 'X', Disposal: 'Gift', 'Purchase invoice date': '31-02-2024' },
    { Asset: 'Y', Disposal: 'Sale', 'Purchase invoice date': '01-04-2025', 'Date of sale': '01-03-2025', 'ITC IGST': -5 },
    { Asset: 'Good', Disposal: 'Sale', ITC: 'not taken', 'Date of sale': '01-05-2025', 'Rate %': 18, 'Transaction value': 10 },
  ), opts());
  assert.equal(r.refused, 3);
  assert.equal(r.rows.length, 1);
  const e = r.issues.filter((i) => i.level === 'error');
  assert.ok(e.some((i) => i.row === 4 && i.column === 'Asset'));
  assert.ok(e.some((i) => i.row === 5 && i.column === 'Disposal'));
  assert.ok(e.some((i) => i.row === 5 && i.column === 'Purchase invoice date'));
  assert.ok(e.some((i) => i.row === 6 && i.column === 'Date of sale'));
  assert.ok(e.some((i) => i.row === 6 && i.column === 'ITC IGST'));
});

await t('ITC taken needs the purchase invoice date', () => {
  const r = X.parseCgGrid(grid({ Asset: 'Z', Disposal: 'Sale', 'ITC IGST': 100, 'Date of sale': '01-05-2025' }), opts());
  assert.equal(r.refused, 1);
});

await t('warnings: other FY, bad GSTIN, odd rate, SGST differs, unknown Ref', () => {
  const r = X.parseCgGrid(grid({ Ref: 'zzz', Asset: 'W', 'Supplier GSTIN': 'abc', ITC: 'not taken', Disposal: 'Sale', 'Date of sale': '01-05-2024', 'Rate %': 17, 'Transaction value': 10, 'Output CGST': 1, 'Output SGST': 2 }), opts());
  assert.equal(r.refused, 0);
  const w = r.issues.map((i) => i.column);
  for (const c of ['Date of sale', 'Supplier GSTIN', 'Rate %', 'Output SGST', 'Ref']) assert.ok(w.includes(c), c);
  assert.equal(r.rows[0].update, false);
});

await t('duplicate Ref is refused; a moved column is still read', () => {
  const moved = [heads.slice().reverse(), ...[1, 2].map(() => heads.slice().reverse().map((h) => ({ Ref: 'a-1', Asset: 'Lathe', Disposal: 'Sale', ITC: 'not taken', 'Date of sale': '10-09-2025' })[h] ?? null))];
  const r = X.parseCgGrid(moved, opts([existing]));
  assert.equal(r.rows.length, 1);
  assert.equal(r.refused, 1);
  // Kept: the fields the sheet does not carry.
  assert.deepEqual(r.rows[0].asset.useHistory, existing.useHistory);
  assert.equal(r.rows[0].asset.useClass, 'common');
});

await t('no header row / missing required column → fatal', () => {
  assert.ok(X.parseCgGrid([['a', 'b'], [1, 2]], opts()).fatal);
  assert.ok(X.parseCgGrid([['Asset', 'HSN', 'Rate %', 'Note']], opts()).fatal);
});

await t('merge: updates in place, new at the end', () => {
  const other = { ...C.newCgAsset('a-2'), description: 'Other' };
  const upd = { ...existing, description: 'Lathe (corrected)' };
  const neu = { ...C.newCgAsset('n'), description: 'New' };
  const out = X.mergeCgImport([existing, other], [{ row: 9, asset: upd, update: true }, { row: 10, asset: neu, update: false }]);
  assert.deepEqual(out.map((a) => a.description), ['Lathe (corrected)', 'Other', 'New']);
});

await t('readDate / readAmount', () => {
  assert.equal(X.readDate('5-Dec-2025'), '2025-12-05');
  assert.equal(X.readDate(45996), '2025-12-05');
  assert.equal(X.readDate('2025-13-01'), undefined);
  assert.equal(X.readAmount('(1,234.50)'), -1234.5);
  assert.equal(X.readAmount('₹ 2,00,000'), 200000);
  assert.equal(X.readAmount('abc'), undefined);
});

console.log(`\n${n} checks passed.`);

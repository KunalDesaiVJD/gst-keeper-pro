#!/usr/bin/env node
// Checks the GSTR-9 Table 17 / 18 HSN Excel template and import (src/lib/gstr9/hsnExcel.ts):
// the template round-trips, columns are read by their heads, every row is checked, errors refuse the row.
//
//   node --experimental-strip-types scripts/verify-gstr9-hsn-excel.mjs
import assert from 'node:assert/strict';

const X = await import('../src/lib/gstr9/hsnExcel.ts');

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
let seq = 0;
const opts = () => ({ newId: () => `id-${++seq}` });
const heads = X.HSN_COLUMNS.map((c) => c.header);
const grid = (hs, ...rows) => [['Title'], [], hs, ...rows.map((r) => hs.map((h) => r[h] ?? null))];
const strip = ({ id, ...rest }) => rest;

const rows = [
  { id: 'a', hsn: '38220090', description: 'Dolphin HB Microcuvettes', uqc: 'PCS', qty: 70000, concessional: false, rate: 12, taxable: 1050000, igst: 126000, cgst: 0, sgst: null, cess: 0 },
  { id: 'b', hsn: '0401', description: 'Milk & cream', uqc: 'LTR', qty: 12.5, concessional: true, rate: 5, taxable: 1000, igst: 0, cgst: 25, sgst: null, cess: 0 },
  { id: 'c', hsn: '998314', description: 'IT services', uqc: 'NA', qty: 0, concessional: false, rate: 18, taxable: 100000, igst: 0, cgst: 9000, sgst: 9000.5, cess: 0 },
];

await t('template round-trips the table (Total and tie lines not read as rows)', async () => {
  const buf = await X.hsnTemplateBuffer({ table: 't17', firmName: 'Firm', clientName: 'Client & Co', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', preparedBy: 'Tester', rows, expectedTaxable: 1151000, blankRows: 5 });
  const r = await X.parseHsnWorkbook(buf, opts());
  assert.equal(r.fatal, null);
  assert.equal(r.refused, 0, JSON.stringify(r.issues));
  assert.deepEqual(r.rows.map((x) => strip(x.value)), rows.map(strip));
  assert.equal(X.hsnImportTaxable(r.rows), 1151000);
});

await t('Table 18 template has no tie lines and round-trips', async () => {
  const buf = await X.hsnTemplateBuffer({ table: 't18', firmName: 'F', clientName: 'C', gstin: 'G', financialYear: '2025-26', preparedBy: 'T', rows: rows.slice(0, 1) });
  const r = await X.parseHsnWorkbook(buf, opts());
  assert.equal(r.rows.length, 1);
});

await t('columns read by heads in any order, paste-order names accepted', () => {
  const hs = ['HSN', 'Description', 'UQC', 'Quantity', 'Concessional (Y/N)', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess'];
  const r = X.parseHsnGrid(grid(hs, { HSN: 85171300, Description: 'Phones', UQC: 'pieces', Quantity: '1,000', 'Concessional (Y/N)': 'N', Rate: '18%', 'Taxable value': '₹5,00,000', IGST: 90000 }), opts());
  assert.equal(r.refused, 0, JSON.stringify(r.issues));
  const v = r.rows[0].value;
  assert.equal(v.hsn, '85171300');
  assert.equal(v.uqc, 'PCS');
  assert.equal(v.qty, 1000);
  assert.equal(v.rate, 18);
  assert.equal(v.taxable, 500000);
  assert.equal(v.sgst, null);
});

await t('errors refuse the row: no HSN, bad HSN, bad amount, bad rate, bad Y/N', () => {
  const r = X.parseHsnGrid(grid(heads,
    { 'Taxable value': 100 },
    { HSN: '12AB', 'Taxable value': 100 },
    { HSN: '1234', 'Taxable value': 'abc' },
    { HSN: '1234', 'Taxable value': 1, 'Rate %': 140 },
    { HSN: '1234', 'Taxable value': 1, Concessional: 'maybe' },
    { HSN: '123456', 'Taxable value': 1, 'Rate %': 0.18, UQC: 'KGS' },
  ), opts());
  assert.equal(r.refused, 5);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].value.rate, 18);
  assert.deepEqual(r.issues.filter((i) => i.level === 'error').map((i) => i.row), [4, 5, 6, 7, 8]);
});

await t('warnings keep the row: leading 0 restored, unknown UQC, service qty, duplicate, SGST differs', () => {
  const r = X.parseHsnGrid(grid(heads,
    { HSN: 401, 'Taxable value': 10, UQC: 'kg' },
    { HSN: '1234', 'Taxable value': 10, UQC: 'FOO' },
    { HSN: '998314', 'Taxable value': 10, 'Total quantity': 5 },
    { HSN: '1234', 'Taxable value': 10, UQC: 'FOO' },
    { HSN: '5678', 'Taxable value': 10, UQC: 'NOS', CGST: 9, SGST: 8 },
  ), opts());
  assert.equal(r.refused, 0);
  assert.equal(r.rows[0].value.hsn, '0401');
  assert.equal(r.rows[0].value.uqc, 'KGS');
  assert.equal(r.rows[2].value.uqc, 'NA');
  assert.equal(r.rows[4].value.sgst, 8);
  const w = r.issues.map((i) => `${i.row}:${i.column}`);
  for (const k of ['4:HSN', '5:UQC', '6:Total quantity', '7:HSN', '8:SGST']) assert.ok(w.includes(k), k + ' in ' + w);
});

await t('no header row is fatal; missing Taxable value column is fatal', () => {
  assert.ok(X.parseHsnGrid([['a', 'b'], [1, 2]], opts()).fatal);
  assert.match(X.parseHsnGrid(grid(['HSN', 'Description', 'UQC'], { HSN: '1234' }), opts()).fatal, /Taxable value/);
});

console.log(`\n${n} checks passed.`);

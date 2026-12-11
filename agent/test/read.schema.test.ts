// The reader's answer schema (src/read/schema.ts), kept in step with the Edge
// Function's (supabase/functions/notice-ai/reader/schema.ts): small enough for
// the API to compile (400 "The compiled grammar is too large" from 27 Nov
// 2026), and an answer in its flat shape, or in the first nested shape, reads
// as the ReadingOut the checks have always had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coerceReading, headsFromLines, looksLikeReading, OUTPUT_SCHEMA, SCHEMA_BUDGET, schemaSize } from '../src/read/schema.js';

test('the schema stays within its budget: no unions, few numbers, shallow', () => {
  const size = schemaSize(OUTPUT_SCHEMA);
  assert.ok(size.properties <= SCHEMA_BUDGET.properties, `properties ${size.properties}`);
  assert.ok(size.numbers <= SCHEMA_BUDGET.numbers, `numbers ${size.numbers}`);
  assert.ok(size.depth <= SCHEMA_BUDGET.depth, `depth ${size.depth}`);
  assert.equal(size.unions, 0);
});

test('the flat shape: fields as a list, amounts as lines', () => {
  const r = coerceReading({
    fields: [
      { key: 'GSTIN', value: ' 24AAAAA0000A1Z5 ', page: 1, quote: 'GSTIN 24AAAAA0000A1Z5' },
      { key: 'gstin', value: '27BBBBB0000B1Z5', page: 2, quote: 'x' },
      { key: 'nonsense', value: 'x', page: 1, quote: 'x' },
    ],
    demand: { stated: true, lines: [{ head: 'CGST', component: 'Tax', amount: '1,000' }, { head: 'utgst', component: 'late fee', amount: 50 }, { head: 'vat', component: 'tax', amount: 9 }], page: 1, quote: 'q' },
    issues: [{ issue_code: 'OTHER', title: 't', lines: [{ head: 'igst', component: 'penalty', amount: 10 }], amount: 10, page: 2, para: '3', quote: 'q' }],
    documents_asked: ['books', ''],
    summary: ' s ',
  });
  assert.equal(r.gstin.value, '24AAAAA0000A1Z5', 'the first entry of a key stands');
  assert.equal(r.form_code.value, '');
  assert.equal(r.demand.cgst.tax, 1000);
  assert.equal(r.demand.sgst.fee, 50);
  assert.equal(r.demand.igst.tax, 0);
  assert.equal(r.issues[0].demand.igst.penalty, 10);
  assert.deepEqual(r.documents_asked, ['books']);
  assert.equal(r.summary, 's');
});

test('the first nested shape still reads', () => {
  const r = coerceReading({ gstin: { value: 'X', page: 1, quote: 'X' }, demand: { stated: true, cgst: { tax: 5 } }, issues: [{ demand: { sgst: { interest: 2 } } }] });
  assert.equal(r.gstin.value, 'X');
  assert.equal(r.demand.cgst.tax, 5);
  assert.equal(r.issues[0].demand.sgst.interest, 2);
  assert.equal(headsFromLines(null).cess.others, 0);
});

test('only an answer with fields, issues or a summary is a reading', () => {
  assert.equal(looksLikeReading({ answer: 42 }), false);
  assert.equal(looksLikeReading({ fields: [] }), true);
  assert.equal(looksLikeReading({ summary: '' }), true);
});

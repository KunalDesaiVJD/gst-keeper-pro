#!/usr/bin/env node
// Checks GSTR-9 Table 17's tie (src/lib/gstr9/hsnCheck.ts): 5N − 5F + 10 − 11, exempt and nil rated
// supplies on both sides, and the Part B ledgers a shortfall is made of named and offered as rows.
//
//   node --experimental-strip-types scripts/verify-gstr9-hsn-check.mjs
import assert from 'node:assert/strict';

const H = await import('../src/lib/gstr9/hsnCheck.ts');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };
const v = (x) => ({ t: x });
const F = 116349 + 165571.95;
const work = (rows) => ({ tolerance: 0, g9: { t5: { N: v(58536947.83 + F), F: v(F), D: v(24013.65 + 269441.4), E: v(6954163.3) }, t17: rows } });
const row = (hsn, taxable, rate, cgst = 0) => ({ id: hsn, hsn, description: '', uqc: 'KGS', qty: 1, concessional: false, rate, taxable, igst: 0, cgst, sgst: null, cess: 0 });
// The firm's case of 9 Dec 2026: taxed rows, nil rated and exempt goods at 0%, a 0.10 rounding, exempt interest left out.
const rows = [row('996111', 51289329.48 - 2160.3, 18, 4000000), row('713', 6954163.3 + 269441.4 + 2160.3 - 0.1, 0)];
const partB = [
  { id: 'i', ledger: 'Interest Income', nature: 'exempt', amount: 24013.65 },
  { id: 'n', ledger: 'Nil rated supply', nature: 'nil', amount: 6954163.3 },
  { id: 'r', ledger: 'Interest on IT Refund', nature: 'non_gst', amount: 116349 },
  { id: 'd', ledger: 'Discount on Purchase', nature: 'non_gst', amount: 165571.95 },
  { id: 'e', ledger: 'Exempt Supply', nature: 'exempt', amount: 269441.4 },
];

t('5N − 5F counts exempt and nil rated supplies; the shortfall is the interest ledger', () => {
  const h = H.hsnCheck(work(rows), partB);
  assert.equal(h.ok, false);
  assert.equal(Math.round(h.expected * 100) / 100, 58536947.83);
  assert.equal(Math.round(-h.diff * 100) / 100, 24013.75);
  assert.deepEqual(h.gapLedgers.map((l) => [l.ledger, l.amount, l.nature, l.sac]), [['Interest Income', 24013.65, 'exempt', '997113']]);
  assert.match(h.detail, /Interest Income \(₹24,013\.65, exempt 5D\)/);
  assert.equal(Math.round(h.split.noTaxRows * 100) / 100, 7225764.9);
});

t('without Part B the check is the same, only it names nothing', () => {
  const h = H.hsnCheck(work(rows));
  assert.equal(h.ok, false);
  assert.deepEqual(h.gapLedgers, []);
});

t('the offered row ties Table 17 (0.10 rounding within the ₹1 tolerance)', () => {
  const h = H.hsnCheck(work(rows), partB);
  const added = h.gapLedgers.map((l) => H.hsnRowForLedger(l, 'x'));
  assert.deepEqual([added[0].hsn, added[0].uqc, added[0].rate, added[0].taxable], ['997113', 'NA', 0, 24013.65]);
  assert.equal(H.hsnCheck(work([...rows, ...added]), partB).ok, true);
});

t('a ledger a row already holds is not offered again; nothing that does not fit is guessed', () => {
  const held = [...rows, row('997113', 24013.65, 0)];
  assert.deepEqual(H.hsnGapLedgers(24013.65, 1, partB, held), []);
  assert.deepEqual(H.hsnGapLedgers(5000, 1, partB, rows), []);
});

t('two ledgers that together make the shortfall are both named; a non-interest ledger has no SAC', () => {
  const g = H.hsnGapLedgers(24013.65 + 269441.4, 1, partB, []);
  assert.deepEqual(g.map((l) => [l.ledger, l.sac]), [['Interest Income', '997113'], ['Exempt Supply', null]]);
});

t('Tables 10 and 11 count: SBL-UK FY 2025-26, books HSN = 5N + Table 10 (11 Dec 2026)', () => {
  const w = { tolerance: 0, g9: { t5: { N: v(212168482), F: v(0), D: v(0), E: v(0) }, t10: v(78187467), t11: v(0), t17: [row('995424', 290355949, 18, 26132035.41)] } };
  const h = H.hsnCheck(w);
  assert.equal(h.expected, 290355949);
  assert.equal(h.ok, true);
  const w11 = { ...w, g9: { ...w.g9, t11: v(1000) } };
  assert.equal(H.hsnCheck(w11).ok, false);
  assert.equal(Math.round(H.hsnCheck(w11).diff), 1000);
});

t('an excess is never explained by ledgers', () => {
  const h = H.hsnCheck(work([...rows, row('1001', 50000, 0)]), partB);
  assert.equal(h.ok, false);
  assert.deepEqual(h.gapLedgers, []);
});

t('the value ties but a merged row lost its tax: named per head; reverse charge (4G) and rounding are left out', () => {
  const z = { t: 0, i: 0, c: 0, s: 0, x: 0 };
  const tw = (t17, more = {}) => ({ tolerance: 0, g9: { t5: { N: v(1000000), F: v(0), D: v(0), E: v(0) }, t17, t4: { N: { ...z, c: 95000, s: 95000 }, G: { ...z, c: 5000, s: 5000 }, G1: z }, ...more } });
  const short = tw([row('9954', 1000000, 18, 81000)]);
  assert.equal(H.hsnCheck(short).ok, true);
  assert.deepEqual(H.hsnTaxGaps(short).map((g) => [g.label, g.diff]), [['CGST', -9000], ['SGST', -9000]]);
  assert.match(H.hsnTaxNote(short), /CGST ₹81,000\.00 against ₹90,000\.00, less by ₹9,000\.00/);
  assert.equal(H.hsnTaxNote(tw([row('9954', 1000000, 18, 90004)])), null);
  assert.equal(H.hsnTaxNote(tw([row('9954', 1000000, 18, 99000)], { t10: { ...z, c: 9000, s: 9000 } })), null);
  assert.equal(H.hsnTaxNote(tw([])), null);
});

console.log(`\n${n} checks passed`);

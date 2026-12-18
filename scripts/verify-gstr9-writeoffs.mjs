#!/usr/bin/env node
// Checks the write-off working (src/lib/gstr9/writeOffItc.ts, §21 of docs/GSTR9_9C_WORKINGS.md):
// candidate ledgers, ITC from the rate, the GSTR-9 placement, Payables and interest.
// Run: node --experimental-strip-types scripts/verify-gstr9-writeoffs.mjs
import assert from 'node:assert/strict';
const m = await import('../src/lib/gstr9/writeOffItc.ts');

// Candidates by name; bad debts, round off and discount allowed are not.
for (const n of ['Kasar Vatav A/c', 'VATAV', 'Discount Received', 'Sundry Balances Written Back', 'Creditors written off', 'Rate Difference', 'Stock written off']) assert.ok(m.looksLikeWriteOff(n), n);
for (const n of ['Bad Debts', 'Round Off', 'Discount Allowed', 'Sales', 'Interest received']) assert.ok(!m.looksLikeWriteOff(n), n);

const docs = {
  sales: { partB: [{ ledger: 'Kasar Vatav', amount: 11800 }, { ledger: 'Interest on FD', amount: 5000 }] },
  purchases: { rows: [] },
  duties_input: { adjustments: [{ reason: 'ITC reversed on creditors written back', i: 0, c: 450, s: null, x: 0 }] },
  duties_output: { adjustments: [] },
};
const cands = m.findCandidates(docs);
assert.equal(cands.length, 2);
assert.equal(cands[1].itc.s, 450); // SGST mirrors CGST
assert.equal(m.rowFromCandidate(cands[1], 'x').treatment, 'in_books');

// Kasar of ₹11,800 incl. 18%: ITC 1,800 (900 + 900); DRC-03 → Payables with interest.
const row = { ...m.rowFromCandidate(cands[0], 'r1'), kind: 'kasar_vatav', treatment: 'drc03', rate: 18, taxIncl: true, remark: 'Kasar on early payment, no credit note', availedOn: '2025-10-20', settledOn: '2026-10-20' };
assert.deepEqual(m.itcOf(row), { i: 0, c: 900, s: 900, x: 0 });
const zero = { i: 0, c: 0, s: 0, x: 0 };
let s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [row] }, candidates: cands, t7A: zero, t12: zero });
assert.equal(s.undecided.length, 1);
assert.deepEqual(s.payable, { i: 0, c: 900, s: 900, x: 0 });
assert.equal(s.lines[0].interestDays, 365);
assert.deepEqual(s.interest, { i: 0, c: 162, s: 162, x: 0 });
assert.match(s.lines[0].gstr9, /Out of GSTR-9/);
assert.equal(s.open, 1);

// Reversed in this FY's 3B: no Payables tax, interest still, and 7A must hold it.
const r2 = { ...row, treatment: 'reversed_3b' };
s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [r2] }, candidates: [], t7A: zero, t12: zero });
assert.deepEqual(s.payable, zero);
assert.deepEqual(s.t7A, { i: 0, c: 900, s: 900, x: 0 });
assert.equal(s.checks.length, 1);
s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [r2] }, candidates: [], t7A: { i: 0, c: 900, s: 900, x: 0 }, t12: zero });
assert.equal(s.checks.length, 0);
assert.equal(s.open, 0);

// Next FY 3B: Table 12 check and Payables.
s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [{ ...row, treatment: 'next_3b' }] }, candidates: [], t7A: zero, t12: zero });
assert.deepEqual(s.t12, { i: 0, c: 900, s: 900, x: 0 });
assert.match(s.checks[0], /Table 12/);

// Rule 37 kinds cannot be "no reversal"; a remark is required; financial credit note needs none and carries no interest.
s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [{ ...row, treatment: 'no_reversal', remark: '' }] }, candidates: [], t7A: zero, t12: zero });
assert.equal(s.lines[0].problems.length, 2);
s = m.summariseWriteOffs({ financialYear: '2025-26', doc: { rows: [{ ...row, kind: 'discount_fin', treatment: 'no_reversal' }] }, candidates: [], t7A: zero, t12: zero });
assert.deepEqual(s.interest, zero);
assert.deepEqual(s.payable, zero);
assert.equal(s.open, 0);

// IGST and a value before tax.
assert.deepEqual(m.itcOf({ ...row, inter: true, taxIncl: false, amount: 1000, rate: 12 }), { i: 120, c: 0, s: 0, x: 0 });
// Locked before WOFF_FROM keeps the old register.
assert.equal(m.woffLegacyFor({ status: 'locked', locked_at: '2026-12-01T00:00:00Z' }), true);
assert.equal(m.woffLegacyFor({ status: 'in_progress', locked_at: null }), false);
// The engine: the working's DRC-03 ITC and interest reach Payables (input side) and Annexure-3 once.
const { buildSync } = await import('esbuild');
const path = await import('node:path');
const { fileURLToPath } = await import('node:url');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
const mk = () => {
  const docs = D.emptyDocs();
  docs.sales.partB.push({ id: 'a', ledger: 'Kasar Vatav', nature: 'not_in_gstr9', amount: 11800 });
  docs.gstr9.writeOffs = { rows: [row] };
  return docs;
};
const ctx = { clientName: 'X', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26' };
let w = E.computeWorkings(mk(), ctx);
assert.equal(w.writeOff.open, 0);
const keys = w.payables.input.components.filter((c) => c.key.startsWith('woff'));
assert.deepEqual(keys.map((c) => c.key), ['woff', 'woffInterest']);
assert.equal(w.ann3.writeOff.c, 900 + 162);
// Locked before WOFF_FROM: nothing reaches Payables.
w = E.computeWorkings(mk(), { ...ctx, woffLegacy: true });
assert.equal(w.payables.input.components.filter((c) => c.key.startsWith('woff')).length, 0);
console.log('verify-gstr9-writeoffs: ok');

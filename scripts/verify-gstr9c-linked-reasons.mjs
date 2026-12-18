#!/usr/bin/env node
// GSTR-9C difference lines and their form reasons tables are one remark (Kunal, 18 Dec 2026): 12F and Table 13,
// 5R / Table 6, 7G / Table 8, 9R / Table 10, 14T / Table 15 (src/lib/gstr9/linkedReasons.ts). A pair saying two
// different things keeps the line open ("12F and Table 13 differ"); the same words close it.
//
//   node scripts/verify-gstr9c-linked-reasons.mjs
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
const L = await load('src/lib/gstr9/linkedReasons.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};

is('same words, other spacing', L.sameReason('RCM  pending\npaid', ' RCM pending paid '), true);
is('one blank is not a difference', L.reasonsDiffer('x', ''), false);
is('two wordings differ', L.reasonsDiffer('Aakash Transport RCM pending', 'PAYABLE RCM ITC'), true);
is('every 9C reasons table is linked', Object.values(L.GSTR9C_LINKED_REASONS).map((x) => x.table).join(','), '6,8,10,13,15');

const docs = D.emptyDocs();
docs.gstr9c.t5A = 100000; // a 5R difference: P (audit report 1,00,000) vs Q (nothing in GSTR-9)
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const w0 = E.computeWorkings(docs, ctx);
const l0 = w0.diffs.find((d) => d.key === 'gstr9c.5R');
is('5R needs a reason', !!l0?.requiresReason, true);
if (l0) {
  const at = l0.diff;
  docs.justifications.lines['gstr9c.5R'] = { text: 'Unbilled revenue', diffAt: at, by: null, at: '2026-12-18T00:00:00Z' };
  docs.gstr9c.t6Reasons = 'Credit notes after March';
  let w = E.computeWorkings(docs, ctx);
  let l = w.diffs.find((d) => d.key === 'gstr9c.5R');
  is('two wordings: open', l.open, true);
  is('two wordings: flagged', l.remarkDiffers, '5R and Table 6');
  is('two wordings: status', E.diffStatus(l, w.tolerance).label, '5R and Table 6 differ');
  docs.gstr9c.t6Reasons = 'Unbilled  revenue';
  w = E.computeWorkings(docs, ctx);
  l = w.diffs.find((d) => d.key === 'gstr9c.5R');
  is('one wording: closed', l.open, false);
  is('one wording: Justified', E.diffStatus(l, w.tolerance).label, 'Justified');
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('verify-gstr9c-linked-reasons: all checks passed');

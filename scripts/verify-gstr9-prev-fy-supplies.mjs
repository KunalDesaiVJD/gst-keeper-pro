#!/usr/bin/env node
// GSTR-9 Tables 4 / 5 less an earlier FY's supplies declared in this FY's returns (§6 position 49 of
// docs/GSTR9_9C_WORKINGS.md, 17 Dec 2026). The firm's case (a builder, FY 2025-26): the April 2025
// GSTR-1 / 3B declared ₹53,33,333.33 (CGST and SGST ₹40,000 each, 4F advances) and ₹26,66,666.67 of
// non-GST land value, all of FY 2024-25. The system-computed Table 4 carried them, so 5N − 5F + 10 − 11
// was ₹53,33,333.33 against a Table 17 of ₹21,33,333.33 from the books (this year's own supply).
//
//   node scripts/verify-gstr9-prev-fy-supplies.mjs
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
const H = await load('src/lib/gstr9/hsnCheck.ts');
const V = await load('src/lib/gstr9/variance.ts');
const L = await load('src/lib/gstr9/sourceLock.ts');

let failed = 0;
const eq = (label, got, want) => {
  const ok = Math.abs(got - want) < 0.011;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = 0) => ({ t, i, c, s, x: 0 });
const holds = (duties) => (d) => duties.includes(d);

const docs = D.emptyDocs();
const P = docs.portal.gstr9;
P.table4.at = v(5333333.33, 0, 40000, 40000);
P.table5.non_gst = 2666666.67;
P.table9.cgst = { ...P.table9.cgst, payable: 40000, cash: 40000 };
P.table9.sgst = { ...P.table9.sgst, payable: 40000, cash: 40000 };
docs.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-16T12:25:44Z', arn: null, filedDate: null };
docs.sales.partA = [{ id: 'a', ledger: 'Sales Income', taxable: 2133333.33, rate: 1.5, igst: 0, cgst: 16000, sgst: null, cess: 0, category: 'b2c', supplyType: 'intra' }];
docs.sales.partB = [{ id: 'b', ledger: 'Advance from Flat', amount: 1066666.67, nature: 'non_gst' }];
docs.gstr9.t17 = [{ id: '1', hsn: '9954', description: 'Construction Services', uqc: '', qty: 0, concessional: false, rate: 1.5, taxable: 2133333.33, igst: 0, cgst: 16000, sgst: null, cess: 0 }];
const ctx = { clientName: 'BUILDER', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: true };

const before = E.computeWorkings(docs, ctx);
is('nothing in use', before.g9.prevFy.inUse, false);
eq('4F is the portal\'s (FY 2024-25 supplies in the April return)', before.g9.t4.F.t, 5333333.33);
eq('tie figure 5N − 5F + 10 − 11', H.hsnExpectedTaxable(before), 5333333.33);
const h0 = H.hsnCheck(before);
is('Table 17 does not tie', h0.ok, false);
eq('short by ₹32,00,000', -h0.diff, 3200000);
is('the check points at Previous FY supplies', /Previous FY supplies/.test(h0.detail), true);

// Take the FY 2024-25 supplies off.
docs.gstr9.prevFy = { t4: { at: v(5333333.33, 0, 40000, 40000) }, t5: { non_gst: 2666666.67 }, note: 'March 2025 receipts declared in the April 2025 3B; FY 2024-25 GSTR-9 Table 10, tax in Table 14' };
const after = E.computeWorkings(docs, ctx);
is('in use', after.g9.prevFy.inUse, true);
eq('4F = portal − previous FY', after.g9.t4.F.t, 0);
eq('4N tax nil', after.g9.t4.N.c, 0);
eq('previous FY tax (CGST)', after.g9.prevFy.tax.c, 40000);
eq('5F portal cross-check takes it off too', after.g9.t5Portal.non_gst, 0);
eq('Table 9 keeps the 3B payable', after.g9.t9.cgst.payable, 40000);
const l49 = after.diffs.find((d) => d.key === 'g9.4n9');
eq('4N + prev FY vs Table 9 ties (CGST)', l49 ? l49.diff.c : 0, 0);
const outAt = after.outward.rows.find((r) => r.key === 'at');
eq('Outward reco 4F ties (books nil)', outAt.diff.t, 0);
eq('tie figure now 5N − 5F (this year\'s own Table 4: nil)', H.hsnExpectedTaxable(after), 0);
const h1 = H.hsnCheck(after);
is('a Table 17 row for a supply kept out of Table 4 (DRC-03) is an excess', h1.ok, false);
is('the excess message says why', /DRC-03/.test(h1.detail), true);

// §6 position 50: declare this year's ₹21,33,333.33 (left out of GSTR-1 / 3B) in Table 4A, tax paid by DRC-03.
docs.gstr9.addl = { t4: { b2c: v(2133333.33, 0, 16000, 16000) }, note: 'B2C Aug 2025 not in GSTR-1 / 3B; DRC-03' };
const ad = E.computeWorkings(docs, ctx);
is('additional liability in use', ad.g9.addl.inUse, true);
eq('4A = portal + additional', ad.g9.t4.A.t, 2133333.33);
eq('4N tax = additional (CGST)', ad.g9.t4.N.c, 16000);
eq('Table 9 payable = 3B + additional (CGST)', ad.g9.t9.cgst.payable, 56000);
eq('Table 9 paid stays the 3B (CGST)', ad.g9.t9.cgst.paid, 40000);
const t9c = ad.diffs.find((d) => d.key === 'g9.t9.cgst');
is('Table 9 payable vs paid explained by the additional liability', t9c?.informational, true);
const l49b = ad.diffs.find((d) => d.key === 'g9.4n9');
eq('4N + prev FY vs Table 9 still ties (CGST)', l49b ? l49b.diff.c : 0, 0);
const outB2c = ad.outward.rows.find((r) => r.key === 'b2c');
eq('Outward reco 4A ties', outB2c.diff.t, 0);
eq('Outward reco 4A CGST ties', outB2c.diff.c, 0);
const h2 = H.hsnCheck(ad);
is('Table 17 (books) now ties', h2.ok, true);
const rem = V.gatherRemarks(docs, ad);
const c4a = V.systemVariances(docs, ad).find((c) => c.id === '4A.t');
is('4A explained by the additional liability', c4a ? V.isExplained(c4a, rem) : false, true);
const rlA = (duties) => L.dutyLockedChanges('gstr9', D.emptyDocs().gstr9, docs.gstr9, holds(duties));
is('the additional liability needs its own duty', rlA(['edit_annual_prior_fy_supplies']).includes('addl'), true);
is('a holder of both may', rlA(['edit_annual_prior_fy_supplies', 'edit_annual_additional_liability']).length, 0);
delete docs.gstr9.addl;

// Without it (the firm's DRC-03 rule, §16) this year's supply stays out of Table 4, so its Table 17 row goes too.
docs.gstr9.t17 = [];
is('with Table 17 empty the tie holds', H.hsnCheck(E.computeWorkings(docs, ctx)).ok, true);

// Variance against the system-computed GSTR-9: 4F explained by the previous FY remark.
const cells = V.systemVariances(docs, after);
const remarks = V.gatherRemarks(docs, after);
const c4 = cells.find((c) => c.id === '4F.t');
eq('4F differs from system-computed by the supplies taken off', c4?.diff ?? 0, -5333333.33);
is('4F explained by the previous FY supplies', c4 ? V.isExplained(c4, remarks) : false, true);

// Only holders of the duty may type it.
const rl = (duties) => L.dutyLockedChanges('gstr9', D.emptyDocs().gstr9, docs.gstr9, holds(duties));
is('a holder of the duty may', rl(['edit_annual_prior_fy_supplies']).length, 0);
is('the GSTR-1A duty alone may not', rl(['edit_annual_gstr1a_effect']).includes('prevFy'), true);
is('someone without it may not', rl([]).includes('prevFy'), true);

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall previous FY supplies checks passed');

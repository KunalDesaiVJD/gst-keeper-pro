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

// "Previous FY supply" as the reason of a books-vs-GSTR-9 line (24 Dec 2026, §30). An FY 2024-25 invoice of 21,466
// (IGST 3,864) paid in the October 2025 GSTR-3B; books for the year 8,00,000 (IGST 1,44,000) on 4B.
{
  const run = ({ books, portal, igst3B, off, line, row = 'b2b' }) => {
    const d = D.emptyDocs();
    d.portal.gstr9.table4.b2b = portal;
    d.portal.gstr9.table9.igst = { ...d.portal.gstr9.table9.igst, payable: igst3B, cash: igst3B };
    d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-24T05:00:00Z', arn: null, filedDate: null };
    d.sales.partA = [{ id: 'a', ledger: 'Sale-IGST', taxable: books.t, rate: 18, igst: books.i, cgst: 0, sgst: 0, cess: 0, category: 'b2b', supplyType: 'inter' }];
    if (off) d.gstr9.prevFy = { t4: { [row]: off }, t5: {}, note: 'Invoice of FY 2024-25' };
    if (line) d.justifications.lines = { 'out.b2b': { text: 'Invoice of FY 2024-25 in the October 2025 GSTR-1', by: 'T', at: '2026-12-24T05:00:00Z', ...line } };
    const w = E.computeWorkings(d, ctx);
    const of = (k) => w.diffs.find((x) => x.key === k);
    return { w, b2b: of('out.b2b'), total: of('out.total'), n9: of('g9.4n9') };
  };
  const inv = v(21466, 3864);
  const own = v(800000, 144000);
  const withInv = v(821466, 147864);
  const PF = { disposition: 'prev_fy' };

  // The books and the portal both carry the invoice; Table 4 leaves it out.
  const ok = run({ books: withInv, portal: withInv, igst3B: 147864, off: inv, line: PF });
  eq('books higher by the invoice taken off', ok.b2b.diff.t, 21466);
  is('portal held it: not left out', ok.w.g9.prevFy.leftOut, false);
  is('Previous FY supply closes the row', ok.b2b.open, false);
  is('and it is tied (Verify / JSON not held)', ok.b2b.untied, false);
  is('status reads the reason', E.diffStatus(ok.b2b, ok.w.tolerance).label, 'Previous FY supply');
  is('the total is covered by the row', ok.total.open, false);
  eq('nothing due on Payables', ok.w.payables.output.components.reduce((n, c) => n + (c.key === 'drc03Bvp' ? c.value.i : 0), 0), 0);
  is('no reason picked: still open', run({ books: withInv, portal: withInv, igst3B: 147864, off: inv }).b2b.open, true);
  is('nothing typed on Previous FY supplies: refused', run({ books: withInv, portal: own, igst3B: 144000, line: PF }).b2b.open, true);

  // Tax beyond the entry is never waved through.
  const more = v(871466, 156864);
  is('books higher by more than the entry: refused', /holds less/.test(run({ books: more, portal: withInv, igst3B: 147864, off: inv, line: PF }).b2b.bvp.problem ?? ''), true);
  is('split: the entry on its reason, the rest on DRC-03', run({ books: more, portal: withInv, igst3B: 147864, off: inv,
    line: { text: 'FY 2024-25 invoice; rest paid by DRC-03', split: [{ disposition: 'prev_fy', amount: inv }, { disposition: 'drc03', amount: v(50000, 9000) }] } }).b2b.bvp.problem, null);
  is('split: a previous FY part above the entry refused', run({ books: more, portal: withInv, igst3B: 147864, off: inv,
    line: { text: 'x DRC-03', split: [{ disposition: 'prev_fy', amount: v(71000, 12780) }, { disposition: 'drc03', amount: v(466, 84) }] } }).b2b.open, true);
  is('an entry on another row does not explain this one', run({ books: withInv, portal: own, igst3B: 144000, off: inv, line: PF, row: 'b2c' }).b2b.open, true);
  is('the entry the other way round does not explain it', run({ books: v(757068, 136272), portal: own, igst3B: 144000, off: inv, line: PF }).b2b.open, true);

  // The firm's case: the portal's Table 4 had left the invoice out (its tax short of the 3Bs by 3,864), books equal it.
  const out = run({ books: own, portal: own, igst3B: 147864, off: inv, line: PF });
  is('left out by the portal: detected', out.w.g9.prevFy.leftOut, true);
  is('left out by the portal: the reason is refused and says clear the entry', /Clear the entry/.test(out.b2b.bvp.problem ?? ''), true);
  is('whatever reason is picked', /Clear the entry/.test(run({ books: own, portal: own, igst3B: 147864, off: inv, line: { disposition: 'drc03', text: 'DRC-03' } }).b2b.bvp.problem ?? ''), true);
  const clear = run({ books: own, portal: own, igst3B: 147864 });
  is('entry cleared: 4B ties', clear.b2b.requiresReason, false);
  eq('entry cleared: the 3,864 shows on 4N vs Table 9, portal higher', clear.n9.diff.i, -3864);
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall previous FY supplies checks passed');

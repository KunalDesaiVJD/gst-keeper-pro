#!/usr/bin/env node
// Every amount in the GSTR-9 row its wording asks for (docs/GSTR9_9C_WORKINGS.md §77, src/lib/gstr9/rightRows.ts).
// Figures here are made up.
//
//   node scripts/verify-gstr9-right-rows.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'node_modules', '.cache', `gstr9-rows-${process.pid}.mjs`);
mkdirSync(path.dirname(tmp), { recursive: true });
buildSync({
  stdin: { contents: [['E', 'engine.ts'], ['D', 'defaults.ts'], ['R', 'rightRows.ts']].map(([k, f]) => `export * as ${k} from ${JSON.stringify(src(f))};`).join('\n'), resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const { E, D, R } = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const eq = (label, got, want) => { const ok = typeof got === 'number' && Math.abs(got - want) <= 0.011; if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`); };
const yes = (label, ok) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); };
const T = (i = 0, c = 0) => ({ i, c, s: c, x: 0 });
const In = (i = 0, c = 0) => ({ i, c, s: null, x: 0 });
const SRC = (o = {}) => ({ itc4a: { may: { goods: T(), services: T(), rcm: T(), ...o.may } }, rcm2b: o.rcm2b ?? null, filed: !!o.filed });

// May only: 4A of 1,00,000 IGST and 50,000 CGST / SGST, RCM of 5,000 IGST and 1,000 each on one expense.
const run = (doc, ctx) => {
  const d = D.emptyDocs();
  const four = T(100000, 50000);
  d.duties_input.months.may = { ...d.duties_input.months.may, purchase: In(95000, 49000) };
  d.portal.months.may = { ...d.portal.months.may, itc4aTotal: four, itc4a5: T(95000, 49000), itcExclRcm: T(95000, 49000), rcm: { t: 40000, ...T(5000, 1000) } };
  d.portal.monthMeta.may = { source: 'as_filed_3b' };
  d.portal.gstr9.t6A = four; d.portal.gstr9Meta = { source: 'extension' };
  doc?.(d);
  return E.computeWorkings(d, { clientName: 'C', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', ...(ctx ?? {}) });
};
const same = (label, a, b) => { ['i', 'c', 's'].forEach((h) => { eq(`${label}: 6O ${h}`, a.g9.t6.O[h], b.g9.t6.O[h]); eq(`${label}: 7J ${h}`, a.g9.t7J[h], b.g9.t7J[h]); }); };
const legacy = { rowsLegacy: true };

console.log('7A: the 180-day column, not 7H1');
const rev = (d) => { d.duties_input.months.may.suspRev = In(3000, 400); d.duties_input.months.may.suspRev180 = In(700, 90); };
let w = run(rev); let old = run(rev, legacy);
eq('7A IGST', w.g9.t7.A.i, 700); eq('7A SGST', w.g9.t7.A.s, 90); eq('7H1 IGST', w.itc.reversal7H1.i, 3000);
eq('Annexure-2 G1 + G2', w.ann2.G1.i + w.ann2.G2.i, old.ann2.G1.i + old.ann2.G2.i);
same('nothing else moves', w, old);
eq('locked before keeps 7A nil', old.g9.t7.A.i, 0); eq('and 7H1 whole', old.itc.reversal7H1.i, 3700);
w = run((d) => { rev(d); d.gstr9.t7.r37 = In(50); });
eq('typed in 7A adds', w.g9.t7.A.i, 750);

console.log('What the 3B left out of 4A comes off 7H1 first');
let s = R.splitReversals(T(3000), T(700), T(3200));
eq('7H1', s.h1.i, 0); eq('7A', s.a.i, 500);

console.log('6E: what 4(A)(1) claimed');
const imp = (d) => { d.purchases.rows = [{ ...(D.newPurchaseRow?.() ?? {}), id: 'p1', ledger: 'Import', section: 'purchase', head: 'imported_goods', rate: null, value: 100000, taxable: 100000, igst: 18000, cgst: 0, sgst: null, cess: 0 }]; };
w = run(imp, { rowSrc: SRC({ may: { goods: T(15000) } }) }); old = run(imp, legacy);
eq('tagged', old.g9.t6.E_ip.i, 18000);
eq('6E', w.g9.t6.E_ip.i, 15000); eq('8H follows', w.g9.t8.H.i, 15000); same('6E', w, old);
yes('said on Purchases', R.rowMessages(w.itc.rows).some((m) => m.id === 'rows.6Emore'));
w = run((d) => { imp(d); d.gstr9.t8H1 = In(3000); });
eq('3B not read: less the import claimed next year', w.g9.t6.E_ip.i, 15000);
w = run(imp, { rowSrc: SRC({ may: { goods: T(20000) } }) });
eq('3B claims more: never raised', w.g9.t6.E_ip.i, 18000); eq('pointed out', w.itc.rows.goodsUntagged.i, 2000);
w = run(imp, { rowSrc: { itc4a: { jun: { goods: T(), services: T(), rcm: T() } }, rcm2b: null, filed: false } });
eq('a month with ITC not read: left alone', w.g9.t6.E_ip.i, 18000);

console.log('6F: 4(A)(2), out of 6C');
const rcm = (d) => {
  d.rcm.categories = [{ ...(d.rcm.categories[0] ?? {}), id: 'k1', name: 'Consultancy', column: 'is', itcTable: '6C', months: { may: { t: 40000, i: 5000, c: 1000, s: null, x: 0 } } }];
};
old = run(rcm, legacy);
const c0 = old.g9.t6.C_is;
eq('6C before', c0.i, 5000);
w = run(rcm, { rowSrc: SRC({ may: { services: T(4600) } }) });
eq('6F', w.g9.t6.F.i, 4600); eq('6C', w.g9.t6.C_is.i, 400); eq('6C CGST stays', w.g9.t6.C_is.c, c0.c); same('6F', w, old);
w = run(rcm, { rowSrc: SRC({ may: { services: T(9000) } }) });
eq('never more than the RCM', w.g9.t6.F.i, 5000); eq('6C nil', w.g9.t6.C_is.i, 0);

console.log('6D and unpaid RCM: GSTR-2B');
w = run(rcm, { rowSrc: SRC({ rcm2b: T(300, 1000) }) });
eq('to 6D', w.itc.rows.registeredRcm.c, 1000); eq('nothing unpaid', w.itc.rows.unpaidRcm.c, 0);
eq('6D is a person\'s to set', w.g9.t6.D_is.c, 0);
w = run((d) => { rcm(d); d.rcm.categories[0].itcTable = '6D'; }, { rowSrc: SRC({ rcm2b: T(300, 1000) }) });
yes('set to 6D: nothing to say', !R.rowMessages(w.itc.rows).length);
w = run(rcm, { rowSrc: SRC({ rcm2b: T(300, 8000) }) });
eq('GSTR-2B above 3.1(d)', w.itc.rows.unpaidRcm.c, 7000);
yes('a working locked before says nothing', !R.rowMessages(run(rcm, { ...legacy, rowSrc: SRC({ rcm2b: T(300, 8000) }) }).itc.rows).length);

console.log('6C: RCM paid, ITC never claimed');
const never = (claim) => (d) => { rcm(d); for (const k of Object.keys(d.portal.months)) d.portal.months[k] = { ...d.portal.months[k], itc4aTotal: T(), itc4a5: T(), itcExclRcm: T() }; Object.assign(d.portal.months.may, { itc4aTotal: T(claim, claim), itcExclRcm: T(claim, claim), rcm: { t: 40000, i: 5000, c: 1000, s: 1000, x: 0 } }); d.portal.gstr9.t6A = T(claim, claim); d.purchases.rows = [{ id: 'p', ledger: 'P', section: 'purchase', supplyType: 'inter', rate: 18, head: null, taxable: 1, igst: 100, cgst: 100, sgst: 100, cess: 0 }]; };
w = run(never(100), { rowSrc: SRC() }); old = run(never(100), { ...legacy, rowSrc: SRC() });
eq('6B was below nil', old.g9.t6.B_is.i, -5000); eq('6C nil', w.g9.t6.C_is.i, 0); eq('6B nil, not a minus', w.g9.t6.B_is.i, 0); eq('CGST too', w.g9.t6.C_is.c, 0);
eq('6O the same', w.g9.t6.O.i, old.g9.t6.O.i); eq('7J the same', w.g9.t7J.i, old.g9.t7J.i); eq('8B is what was claimed', w.g9.t8.B.i, 100);
yes('said on RCM', R.rowMessages(w.itc.rows).some((m) => m.id === 'rows.6Cnever'));
{ // Part of a year's RCM ITC left out of one GSTR-3B (§79): 4(A)(5) is no more than the purchases' own ITC, so all of the unclaimed part leaves 6C.
  const X = (o) => R.rcmNotClaimed({ src: { itc4a: { may: { goods: T(0), services: T(0), rcm: T(600, 600) } }, rcm2b: null, filed: false }, claimed: (k) => (k === 'may' ? T(2500, 2600) : T(0)), rcm: T(1000, 1000), availed: T(2500, 2600), balancing: T(-300, 50), tolerance: 10, ...o });
  eq('unclaimed part of the RCM out', X({ all4A: T(2500, 2600), ownBooks: T(1900, 2000) }).i, 400);
  eq('on the other heads too', X({ all4A: T(2500, 2600), ownBooks: T(1900, 2000) }).c, 400);
  eq('may sit in 4(A)(5): stays', X({ all4A: T(2500, 2600), ownBooks: T(1500, 1500) }).i, 0);
  eq('nothing below nil: stays', X({ all4A: T(2500, 2600), ownBooks: T(1900, 2000), balancing: T(5, 50) }).i, 0);
}
eq('claimed in 4(A)(3): stays', run(never(100), { rowSrc: SRC({ may: { rcm: T(5000, 1000) } }) }).g9.t6.C_is.i, 5000);
eq('may sit in 4(A)(5): stays', run(never(5050), { rowSrc: SRC() }).g9.t6.C_is.i, 5000);

console.log('6H: an earlier year\'s reversal');
const m = (rv, rc, rc180 = 0) => ({ rev: T(rv), reclaim: T(rc), reclaim180: T(rc180) });
eq('reclaim before any reversal', R.reclaimedOfEarlierYears([m(0, 500), m(900, 0)]).i, 500);
eq('later in the year', R.reclaimedOfEarlierYears([m(900, 0), m(0, 500)]).i, 0);
eq('180 days stays', R.reclaimedOfEarlierYears([m(0, 0, 500)]).i, 0);
w = run((d) => { d.duties_input.months.may.suspReclaim = In(600, 0); });
eq('pointed out', w.itc.rows.earlierReclaim.i, 600); eq('6H as entered', w.g9.t6.H.i, 600);

console.log('5A: by the ledger\'s name');
const sales = { partB: [['Export Sales', 'non_gst'], ['Export of Services LUT', 'non_gst'], ['Sale to SEZ Unit', 'non_gst'], ['Exchange gain on export', 'non_gst'], ['Export Sales', 'export_wo'], ['Duty Drawback on Exports', 'non_gst'], ['Interest', 'non_gst']].map(([ledger, nature], k) => ({ id: `r${k}`, ledger, nature, amount: 100 })) };
eq('three rows', R.misnamedNonGst(sales).map((r) => r.id).join() === 'r0,r1,r2' ? 3 : -1, 3);

console.log('Filed or locked');
const before = { status: 'locked', locked_at: '2026-12-30T10:00:00Z' };
const after = { status: 'locked', locked_at: '2027-01-02T10:00:00Z' };
yes('locked before, filed: as filed', R.rowsAsLocked(before, SRC({ filed: true }), false) && R.rowsAsLocked(before, SRC({ filed: true }), true));
yes('locked before, not filed: by the firm\'s choice', R.rowsAsLocked(before, SRC(), true) && !R.rowsAsLocked(before, SRC(), false));
yes('locked before, filing not read: as it was', R.rowsAsLocked(before, null, false));
yes('locked after: reviewed and filed on the right rows', !R.rowsAsLocked(after, SRC({ filed: true })) && !R.rowsAsLocked(after, null));
yes('open: corrected', !R.rowsAsLocked({ status: 'draft' }, SRC({ filed: true })));
yes('4A read', R.read4A([{ ty: 'IMPG', iamt: 5 }, { ty: 'IMPS', iamt: '7' }]).services.i === 7 && R.read4A(null) === null);

console.log(failed ? `\n${failed} FAILED` : '\nAll good');
process.exit(failed ? 1 : 0);

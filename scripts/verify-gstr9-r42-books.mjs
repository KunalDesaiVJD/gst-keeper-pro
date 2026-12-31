// The Rule 42 / 43 reversal by turnover never asks a reason by itself (docs/GSTR9_9C_WORKINGS.md §79).
// Run: node scripts/verify-gstr9-r42-books.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'r42-books-'));
const load = async (f) => {
  const out = join(dir, f.replace(/\W/g, '_') + '.mjs');
  writeFileSync(out, buildSync({ entryPoints: [f], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.app.json' }).outputFiles[0].text);
  return import(out);
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
let bad = 0;
const eq = (n, a, b) => { const ok = typeof b === 'number' ? Math.abs(a - b) < 0.01 : a === b; if (!ok) { bad += 1; console.log(`FAIL ${n}: ${a}, expected ${b}`); } else console.log(`ok   ${n}`); };
const T = (i, c = 0) => ({ i, c, s: c, x: 0 });
const ctx = { clientName: 'Sample', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, setOffs: [], capitalGoods: [], builderReversals: [] };
// Books: purchases 1,000 IGST / 5,000 CGST and SGST, and the GSTR-3B claims `claim`.
const run = (claim, over, edit = () => {}) => {
  const d = D.emptyDocs();
  d.duties_input.months.may.purchase = { ...T(1000, 5000), s: null };
  d.purchases.rows = [{ id: 'a', ledger: 'Purchase', section: 'purchase', supplyType: 'inter', rate: 18, taxable: 5555, igst: 1000, cgst: 5000, sgst: null, cess: 0, head: null }];
  Object.assign(d.portal.months.may, { itc4aTotal: claim, itc4a5: claim, itcExclRcm: claim });
  if (over) d.gstr9.r42.over42 = { t: { ...over, s: null }, by: 'x', at: '2026-12-31T00:00:00Z', reason: 'as confirmed by the firm', computed: over };
  edit(d);
  return E.computeWorkings(d, ctx);
};
const line = (w, k) => w.diffs.find((d) => d.key === k);
let w = run(T(1000, 5000), T(100, 300));
eq('7C holds the reversal', w.g9.t7.C.c, 300); eq('7J is after it', w.g9.t7J.c, 4700);
eq('the books are after it too', w.itc.asPerBook.c, 4700); eq('no difference left', w.itc.residual.c, 0);
eq('7J vs books asks nothing', !!line(w, 'itc.books')?.open, false);
eq('12F shows it by the form', line(w, 'gstr9c.12F').diff.c, -300); eq('12F asks nothing', line(w, 'gstr9c.12F').open, false);
eq('14T asks nothing', line(w, 'gstr9c.14T').open, false);
eq('Table 13 names the amount', /CGST 300\.00/.test(w.gstr9c.itc12.autoReason ?? ''), true);
eq('Payables still carries it', w.r42.payable.c, 300);
eq('Annexure-2 ties', w.ann2.J.c, 0);
w = run(T(900, 4800), T(100, 300));
eq('ITC not claimed is still asked', line(w, 'itc.books').open, true); eq('only that part', w.itc.residual.c, -200);
eq('12F waits for that reason (§67)', !!line(w, 'gstr9c.12F').traced || !line(w, 'gstr9c.12F').open, true); eq('only that part on 12F', line(w, 'gstr9c.12F').explained.residual.c, -200);
w = run(T(1200, 5000), T(300, 300));
eq('an over-claim is not hidden by the reversal', w.itc.residual.i, 200);
w = run(T(1000, 5000), T(100, 300), (d) => { d.gstr9c.t12A = T(900, 4700); });
eq('12A typed after the reversal: nothing named', w.gstr9c.itc12.autoReason ?? null, null);
w = run(T(1000, 5000), null);
eq('no reversal: books as before', w.itc.asPerBook.c, 5000);
if (bad) { console.log(`${bad} failed`); process.exit(1); }
console.log('all good');

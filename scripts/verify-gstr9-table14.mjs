// GSTR-9 Table 14 as the portal works it out (docs/GSTR9_9C_WORKINGS.md §73): node scripts/verify-gstr9-table14.mjs
import path from 'node:path';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'scripts', `.t14-${process.pid}.mjs`);
await build({
  stdin: {
    contents: [`export * as E from ${JSON.stringify(src('engine.ts'))};`, `export * as D from ${JSON.stringify(src('defaults.ts'))};`, `export * as X from ${JSON.stringify(src('export/formTables.ts'))};`].join('\n'),
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const { E, D, X } = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0) => ({ t, i, c, s: c, x: 0 });
const ctx = { financialYear: '2025-26', registrationType: 'Regular', tolerance: 10, gstin: '24AAAAA0000A1Z5' };
const run = (d) => E.computeWorkings(d, ctx);
const row14 = (w) => X.gstr9FormTables(w).find((t) => t.no === '14');
const open14 = (w) => w.diffs.filter((x) => x.key.startsWith('g9.t14') && x.open).map((x) => x.key);

// An IGST credit note of the year given in the next FY: Table 11 only.
const base = () => {
  const d = D.emptyDocs();
  const p = d.portal.gstr9;
  p.table4.b2b = v(1000000, 180000);
  p.table9.igst = { ...p.table9.igst, payable: 180000, cash: 180000 };
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-24T11:21:57Z', arn: null, filedDate: null };
  d.sales.partA = [{ id: 'a', ledger: 'Sales', taxable: 900000, rate: 18, igst: 162000, cgst: 0, sgst: 0, cess: 0, category: 'b2b', supplyType: 'inter' }];
  return d;
};
const cn = base();
cn.gstr9.t11 = v(100000, 18000);
const w = run(cn);
is('payable is a minus, and Paid the same minus, as in the filed returns', w.g9.t14.igst, { payable: -18000, paid: -18000 });
is('the other heads are nil', [w.g9.t14.cgst.payable, w.g9.t14.sgst.payable, w.g9.t14.cess.payable], [0, 0, 0]);
is('nothing is asked of Table 14', open14(w), []);
is('the form prints Payable, Paid, Difference', [row14(w).head.length, row14(w).rows[0].cells], [3, [-18000, -18000, 0]]);
is('9Q is Table 9 payable less the credit note tax', w.gstr9c.t9.Q.i, 162000);

// The minus is no refund: nothing else in the working moves with it, and no figure crosses to another head.
const without = run(base());
is('Payables is worked, and does not take the minus', [!!w.payables.totals, JSON.stringify(w.payables.totals) === JSON.stringify(without.payables.totals)], [true, true]);
const mixed = base();
mixed.gstr9.t11 = v(100000, 18000); mixed.gstr9.t10 = v(50000, 0, 4500);
const m = run(mixed);
is('heads stay apart', [m.g9.t14.igst.payable, m.g9.t14.cgst.payable, m.g9.t14.sgst.payable], [-18000, 4500, 4500]);
is('the plus is still to be paid, the minus is not asked', [open14(m), m.diffs.find((x) => x.key === 'g9.t14.paid').diff], [['g9.t14.paid'], { t: 0, i: 0, c: -4500, s: -4500, x: 0 }]);

const paidOnMinus = base();
paidOnMinus.gstr9.t11 = v(100000, 18000); paidOnMinus.gstr9.t14.igst = { payable: 0, paid: 18000 };
is('a Paid typed before against a minus is not read', [run(paidOnMinus).g9.t14.igst.paid, open14(run(paidOnMinus))], [-18000, []]);

const old = base();
old.gstr9.t11 = v(100000, 18000); old.gstr9.t14.igst = { payable: 555, paid: 0 }; old.gstr9.t14.interest = { payable: 77, paid: 70 };
is('a payable typed before is not read; interest stays typed', [run(old).g9.t14.igst.payable, row14(run(old)).rows[4].cells], [-18000, [77, 70, 7]]);

// The credit note's tax is explained once, where it starts; 9R of GSTR-9C no longer holds it, so the filed GSTR-9 changes nothing.
const told = base();
told.gstr9.t11 = v(100000, 18000);
const TOLD = 'Credit note of this year given in the GSTR-1 and GSTR-3B of April 2026, Table 11.';
told.justifications.lines['out.b2b'] = { text: TOLD, disposition: 't11', diffAt: v(-100000, -18000), by: 'T', at: '2026-12-31T10:00:00Z' };
const r9 = run(told).diffs.find((x) => x.key === 'gstr9c.9R');
is('9R is nil before the pull', [r9.diff.i, r9.open], [0, false]);
const Z = { t: 0, i: 0, c: 0, s: 0, x: 0 };
const filed = (paid14) => E.computeWorkings(told, { ...ctx, filedG9: { financialYear: '2025-26', turnover: 900000, taxable: 900000, paid: { ...Z, i: 180000 + paid14 }, itc: Z, itc12: null, unread: [], pulledAt: '2026-12-31T12:00:00Z', arn: 'X' } });
const after = filed(-18000).diffs.find((x) => x.key === 'gstr9c.9R');
is('... and the same after it', [after.diff.i, after.open], [0, false]);
is('a return filed with Paid at nil: 9Q follows the filed return', filed(0).gstr9c.t9.Q.i, 180000);
if (failed) { console.log(`${failed} FAILED`); process.exit(1); }
console.log('All checks passed');

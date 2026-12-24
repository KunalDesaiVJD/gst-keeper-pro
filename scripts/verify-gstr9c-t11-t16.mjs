#!/usr/bin/env node
// GSTR-9C Tables 11 and 16 filled from Payables (§30 of docs/GSTR9_9C_WORKINGS.md, Kunal 24 Dec 2026): only tax
// found payable and not yet set off, on its own rate row; typed over by hand where a person says so; never counted
// twice in Payables; the same figures in the portal JSON.
//
//   node scripts/verify-gstr9c-t11-t16.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, C9, J] = await Promise.all(['engine', 'defaults', 'c9Additional', 'gstr9cJson'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.006 : got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const ctx = { clientName: 'X', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const setOff = (side, c, method = 'drc03', extra = {}) => ({ id: `${side}${c}`, side, method, tax: { i: 0, c, s: c, x: 0 }, ...extra });

/** Books: sales by rate. Portal: what the return declared and paid. */
const make = (books, paidC, b2c) => {
  const d = D.emptyDocs();
  d.sales.partA = books.map(([taxable, rate, category = 'b2c'], n) => ({ id: `a${n}`, ledger: `Sales ${rate}%`, taxable, rate, igst: 0, cgst: (taxable * rate) / 200, sgst: null, cess: 0, category, supplyType: 'intra' }));
  d.portal.gstr9.table4.b2c = { t: b2c[0], i: 0, c: b2c[1], s: b2c[1], x: 0 };
  ['cgst', 'sgst'].forEach((h) => { d.portal.gstr9.table9[h].payable = paidC; d.portal.gstr9.table9[h].cash = paidC; });
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  return d;
};
const tax11 = (w, h) => Object.values(w.gstr9c.t11.rows).reduce((s, r) => s + r[h], 0);

// 1. One rate: the short payment lands on 11C with its value.
{
  const d = make([[108000, 18]], 9000, [100000, 9000]);
  let w = E.computeWorkings(d, ctx);
  is('1 11C CGST = clause 9 short payment', w.gstr9c.t11.rows.C.c, 720);
  is('1 11C SGST', w.gstr9c.t11.rows.C.s, 720);
  is('1 11C value = tax / rate', w.gstr9c.t11.rows.C.t, 8000);
  is('1 total = Payables output balance', tax11(w, 'c'), w.payables.output.balance.c);
  is('1 nothing fed back into Payables', w.payables.output.components.some((x) => x.key === 'c11'), false);
  is('1 Table 16 nil', C9.T16_AUTO_KEYS.every((k) => w.gstr9c.t16.rows[k] === 0), true);
  w = E.computeWorkings(d, { ...ctx, setOffs: [setOff('output', 500)] });
  is('1 part set off: the rest', w.gstr9c.t11.rows.C.c, 220);
  w = E.computeWorkings(d, { ...ctx, setOffs: [setOff('output', 720)] });
  is('1 fully set off: nil', tax11(w, 'c'), 0);
  is('1 payable still shown', w.gstr9c.t11.payable.c, 720);
  // GSTR-9 only and old locked workings: not filled.
  is('1 GSTR-9 only: not filled', tax11(E.computeWorkings(d, { ...ctx, no9c: true }), 'c'), 0);
  const legacy = E.computeWorkings(d, { ...ctx, c9AutoLegacy: true });
  is('1 locked before: not filled', tax11(legacy, 'c'), 0);
  is('1 locked before: flag off', legacy.gstr9c.addAuto, false);
  is('1 legacy rule: locked early', C9.c9AutoLegacyFor({ status: 'locked', locked_at: '2026-12-20T00:00:00Z' }), true);
  is('1 legacy rule: verified is not locked', C9.c9AutoLegacyFor({ status: 'verified', locked_at: null }), false);
}

// 2. An un-reconciled turnover with no tax payable is not taxed.
{
  const d = make([[100000, 18]], 9000, [100000, 9000]);
  d.sales.auditReportTotal = 2500000;
  const w = E.computeWorkings(d, ctx);
  is('2 5R is not nil', Math.abs(w.gstr9c.t5.R) > 1000, true);
  is('2 Table 11 is nil', tax11(w, 'c'), 0);
  // Paid more than payable: nil, never negative.
  const w2 = E.computeWorkings(make([[100000, 18]], 9000.74, [100000, 9000]), ctx);
  is('2 paid in excess: nil', tax11(w2, 'c'), 0);
}

// 3. Several rates: the short row's own rate; what no line explains goes to Others, marked.
{
  const d = make([[100000, 18], [50000, 5, 'b2b']], 9000, [100000, 9000]);
  const w = E.computeWorkings(d, ctx);
  is('3 the 5% row', w.gstr9c.t11.rows.A.c, 1250);
  is('3 its value', w.gstr9c.t11.rows.A.t, 50000);
  is('3 nothing on 18%', w.gstr9c.t11.rows.C.c, 0);
  is('3 nothing untraced', w.gstr9c.t11.untraced.c, 0);
  const d2 = make([[100000, 18], [50000, 5]], 9000, [140000, 10000]);
  const w2 = E.computeWorkings(d2, ctx);
  is('3 mixed row: total kept', tax11(w2, 'c'), w2.payables.output.balance.c);
  is('3 mixed row: reported untraced', w2.gstr9c.t11.untraced.c, w2.gstr9c.t11.rows.G1.c);
  is('3 untraced is not nil', w2.gstr9c.t11.untraced.c > 0, true);
}

// 4. Table 16: ITC to pay back, tax first then interest.
{
  const d = make([[100000, 18]], 9000, [100000, 9000]);
  d.annexures.a3ExcessItc = { i: 100, c: 360, s: null, x: 0 };
  let w = E.computeWorkings(d, ctx);
  is('4 16A', w.gstr9c.t16.rows.A, 360);
  is('4 16B', w.gstr9c.t16.rows.B, 360);
  is('4 16C', w.gstr9c.t16.rows.C, 100);
  is('4 Table 11 untouched', tax11(w, 'c'), 0);
  w = E.computeWorkings(d, { ...ctx, setOffs: [setOff('input', 360)] });
  is('4 set off CGST: nil', w.gstr9c.t16.rows.A, 0);
  is('4 IGST still due', w.gstr9c.t16.rows.C, 100);
}
{
  const side = (paid) => ({ components: [
    { key: 'r42', value: { i: 0, c: 100, s: 100, x: 0 } }, { key: 'r42Interest', value: { i: 0, c: 18, s: 18, x: 0 } },
  ], setOff: { i: 0, c: paid, s: paid, x: 0 } });
  const run = (paid) => C9.c9Additional({ doc: D.emptyDocs().gstr9c, on: true, output: { components: [], setOff: { i: 0, c: 0, s: 0, x: 0 } }, input: side(paid), t9Rows: {}, lines: [] }).t16.rows;
  is('4 interest row, both heads', run(0).E, 36);
  is('4 paid 60: tax first', run(60).A, 40);
  is('4 paid 60: interest whole', run(60).E, 36);
  is('4 paid 110: tax nil', run(110).A, 0);
  is('4 paid 110: interest left', run(110).E, 16);
  const out = C9.c9Additional({ doc: D.emptyDocs().gstr9c, on: true, output: { components: [{ key: 'r86b', own: true, value: { i: 0, c: 500, s: 500, x: 0 } }], setOff: { i: 0, c: 0, s: 0, x: 0 } }, input: side(0), t9Rows: {}, lines: [] });
  is('4 Rule 86B stays out of Table 11', out.t11.unpaid.c, 0);
}

// 5. Typed over: the typed figure stands, and only what it adds reaches Payables.
{
  const d = make([[108000, 18]], 9000, [100000, 9000]);
  d.annexures.a3RcmToPay = { i: 0, c: 100, s: null, x: 0 };
  is('5 filled with RCM to be paid too', tax11(E.computeWorkings(d, ctx), 'c'), 820);
  d.gstr9c = C9.writeT11(d.gstr9c, 'C', { t: 9000, i: 0, c: 830, s: 830, x: 0 });
  let w = E.computeWorkings(d, ctx);
  is('5 typed figure stands', w.gstr9c.t11.rows.C.c, 830);
  is('5 Payables: 820 + 10, not twice', w.payables.output.payable.c, 830);
  d.gstr9c.t11.I = { t: 0, i: 0, c: 25, s: 25, x: 0 };
  w = E.computeWorkings(d, ctx);
  is('5 a typed late fee is added', w.payables.output.payable.c, 855);
  d.gstr9c = C9.writeT11(d.gstr9c, 'C', { t: 0, i: 0, c: 0, s: 0, x: 0 });
  is('5 typed nil stands', E.computeWorkings(d, ctx).gstr9c.t11.rows.C.c, 0);
  d.gstr9c = C9.writeT11(d.gstr9c, 'C', null);
  is('5 back to the working', E.computeWorkings(d, ctx).gstr9c.t11.rows.C.c, 820);
  is('5 nothing kept', d.gstr9c.t11Over, null);
  // A figure typed before 24 Dec 2026.
  d.gstr9c.t11.C = { t: 0, i: 0, c: 48.51, s: 48.51, x: 0 };
  w = E.computeWorkings(d, ctx);
  is('5 an earlier typed figure stands', w.gstr9c.t11.rows.C.c, 48.51);
  is('5 and is marked typed', w.gstr9c.t11.typed.join(), 'C');

  const e = make([[100000, 18]], 9000, [100000, 9000]);
  e.annexures.a3Other = [{ id: 'o', side: 'input', label: 'x', i: 0, c: 200, s: null, x: 0 }];
  e.gstr9c = C9.writeT16(e.gstr9c, 'A', 210);
  e.gstr9c = C9.writeT16(e.gstr9c, 'B', 210);
  is('5 Table 16 typed over: 210, not 410', E.computeWorkings(e, ctx).payables.input.payable.c, 210);
}

// 6. The portal JSON carries the same figures, and Part V is compared.
{
  const d = make([[108000, 18]], 9000, [100000, 9000]);
  d.annexures.a3ExcessItc = { i: 0, c: 360, s: null, x: 0 };
  // The filed GSTR-9 is another check's subject (verify-gstr9c-json.mjs): its own rule is left out here.
  const lc = { ...ctx, g9TieLegacy: true };
  const tieOf = E.computeWorkings(d, lc).gstr9c.g9Tie.working;
  d.gstr9c.filedG9 = { turnover: tieOf.turnover, paid: tieOf.paid };
  const w = E.computeWorkings(d, lc);
  const out = J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: '2025-26', workings: w, doc: d.gstr9c, tolerance: 0, tieGate: false });
  const at = out.payload.gstr9cdata.audited_data;
  is('6 JSON holds 11C', at.table11.rate.find((r) => r.cgst === 720)?.tax_val, 8000);
  is('6 JSON holds 16A', at.table16.cgst, 360);
  is('6 Part V nil: warned, not an error', out.checks.find((x) => x.rule === 'ADDLIAB')?.severity, 'warning');
  d.gstr9c.partV.C = { t: 8000, i: 0, c: 720, s: 720, x: 0 };
  d.gstr9c.partV.H = { t: 0, i: 0, c: 360, s: 360, x: 0 };
  is('6 Part V agreeing: gap nil', C9.partVGap(E.computeWorkings(d, ctx).gstr9c, d.gstr9c.partV).c, 0);
}

// 7. The firm's case of 24 Dec 2026: a debit note's ITC marked "to be paid by DRC-03". While GSTR-9 Table 12 shows the
// same ITC reversed in the next FY's GSTR-3B nothing is due; without it, Table 16 carries the whole of it.
{
  const d = make([[100000, 18]], 9000, [100000, 9000]);
  d.portal.gstr9.t6A = { i: 0, c: 5000, s: 5000, x: 0 };
  d.duties_input.months.jan.purchase = { i: 0, c: 5000, s: null, x: 0 };
  d.duties_input.months.jan.debitNote = { i: 0, c: 3600, s: null, x: 0 };
  d.gstr9.t12 = { i: 0, c: 3600, s: null, x: 0 };
  is('7 Table 12 filled: Table 16 nil', E.computeWorkings(d, ctx).gstr9c.t16.rows.A, 0);
  d.gstr9.t12 = { i: 0, c: 0, s: null, x: 0 };
  is('7 Table 12 nil: Table 16 carries it', E.computeWorkings(d, ctx).gstr9c.t16.rows.A, 3600);
}

console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
// Builder on Partial ITC: ITC reversed in a GSTR-3B at a full or partial BU (docs/GSTR9_9C_WORKINGS.md §69,
// src/lib/gstr9/buReversal.ts). Figures here are made up.
//
//   node scripts/verify-gstr9-bu-reversal.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'node_modules', '.cache', `gstr9-bu-${process.pid}.mjs`);
mkdirSync(path.dirname(tmp), { recursive: true });
buildSync({
  stdin: { contents: [`export * as E from ${JSON.stringify(src('engine.ts'))};`, `export * as D from ${JSON.stringify(src('defaults.ts'))};`, `export * as B from ${JSON.stringify(src('buReversal.ts'))};`, `export * as P from ${JSON.stringify(src('itcPlain.ts'))};`, `export * as H from ${JSON.stringify(src('help.ts'))};`, `export * as A from ${JSON.stringify(src('helpAnswers.ts'))};`].join('\n'), resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const { E, D, B, P, H, A } = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const eq = (label, got, want, tol = 0.011) => {
  const ok = typeof got === 'number' && Math.abs(got - want) <= tol;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const yes = (label, ok) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); };
const T = (c, i = 0) => ({ i, c, s: c, x: 0 });

// 60% residential. a: 4A(5) as filed, r: 4B(1), b2: 4B(2), b: books purchase, i*: IGST.
const run = (months, bu = [], o = {}) => {
  const d = D.emptyDocs();
  for (const [m, x] of Object.entries(months)) {
    const a = T(x.a ?? 0, x.ia ?? 0); const r = T(x.r ?? 0, x.ir ?? 0); const b2 = T(x.b2 ?? 0);
    d.duties_input.months[m] = { ...d.duties_input.months[m], purchase: { i: x.ib ?? 0, c: x.b ?? 0, s: null, x: 0 }, suspRev: { i: 0, c: x.b2 ?? 0, s: null, x: 0 } };
    d.portal.months[m] = { ...d.portal.months[m], itc4aTotal: a, itc4a5: a, itc4b1: r, itc4b2: b2, itcExclRcm: { i: a.i - r.i, c: a.c - r.c - b2.c, s: a.s - r.s - b2.s, x: 0 } };
    d.portal.monthMeta[m] = { source: 'as_filed_3b' };
  }
  if (o.g9) { d.portal.gstr9.t6A = Object.values(months).reduce((s, x) => ({ i: s.i + (x.ia ?? 0), c: s.c + (x.a ?? 0), s: s.s + (x.a ?? 0), x: 0 }), { i: 0, c: 0, s: 0, x: 0 }); d.portal.gstr9Meta = { source: 'extension' }; }
  d.duties_input.lastYearEffect = { i: 0, c: o.lye ?? 0, s: null, x: 0 };
  d.duties_input.buReversals = bu.map((r, k) => ({ ...B.emptyBuReversal(`b${k}`), project: 'Tower A', scope: 'full', buDate: '2025-05-10', reference: 'BU/1', shownIn: '4B1', creditOf: 'earlier', ...r }));
  o.doc?.(d);
  return E.computeWorkings(d, { clientName: 'C', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', partialItcBuilder: true, builderCarpet: { projects: [], profile: { residential: 600, commercial: 400 } }, ...(o.ctx ?? {}) });
};
const tx = (c, i = 0) => ({ i, c, s: null, x: 0 });
const line = (w, k) => w.diffs.find((d) => d.key === k);
// The reason is asked at the source or where the same money shows (§67): either way the sign-off is stopped.
const stops = (w) => open(w).some((k) => k === 'dti.year' || k === 'itc.books');
const open = (w) => w.diffs.filter((d) => /^(dti|itc|ann2)\./.test(d.key) && d.open).map((d) => d.key);

console.log('In Table 4(B)(1), earlier years');
const may = { apr: { b: 10000, a: 10000, r: 6000 }, may: { b: 20000, a: 20000, r: 512000, ir: 7000 } };
let w = run(may);
yes('without the entry it stops, as any reversal not explained', stops(w));
w = run(may, [{ month: 'may', tax: tx(500000, 7000) }]);
yes('entered: nothing asks', open(w).length === 0);
eq('month ties', w.dti.months.may.diff.c, 0); eq('... IGST too', w.dti.months.may.diff.i, 0);
eq('year ties', w.dti.totals.diff.c, 0);
eq('7J = this year only', w.g9.t7J.c, 12000); eq('7J vs books', w.itc.residual.c, 0);
eq('7C = the residential share only', w.g9.t7.C.c, 18000); eq('7E nil', w.g9.t7.E.c, 0);
eq('6A as filed', w.g9.t6.A.c, 30000); eq('6A1 not touched', w.g9.t6.A1.c, 0);
eq('Annexure-2 J nil', w.ann2.J.c, 0);
eq('nothing held as excess', w.carpet.held42.c, 0); eq('nothing payable', w.payables.input.balance.c, 0);
eq('GSTR-3B read from it: 500000', w.bu.rows[0].from3B.c, 500000);
eq('4(B)(1) as filed kept', w.g9.t7EAsFiled.c, 518000);

console.log('Too much, too little');
w = run(may, [{ month: 'may', tax: tx(480000, 7000) }]);
eq('20,000 less entered: still a difference', w.itc.residual.c, -20000);
yes('... and it stops', stops(w));
yes('... and the row says what the GSTR-3B points to', w.bu.rows[0].notes.some((n) => n.includes('5,00,000.00')));
w = run(may, [{ month: 'may', tax: tx(505000, 7000) }]);
eq('5,000 more entered: the residential share reversed is short, payable', w.payables.input.components.find((c) => c.key === 'carpet')?.value.c ?? w.payables.input.balance.c, 5000, 1000); yes('... stops', stops(w));
w = run(may, [{ month: 'may', tax: tx(600000, 7000) }]);
yes('more than 4(B)(1) holds: not counted', /holds CGST/.test(w.bu.rows[0].problem) && stops(w));

console.log('Whose ITC');
w = run(may, [{ month: 'may', tax: tx(500000, 7000), creditOf: 'both', thisYear: tx(8000) }]);
eq('this year\'s part goes to 7C', w.g9.t7.C.c, 26000); eq('7J less by it', w.g9.t7J.c, 4000); eq('ties', w.itc.residual.c, 0);
yes('nothing asks', open(w).length === 0); eq('Annexure-2 J nil', w.ann2.J.c, 0);
eq('9C 12F explained', line(w, 'gstr9c.12F').explained.residual.c, w.gstr9c.t12.F.c + 18000 + 8000);
w = run(may, [{ month: 'may', tax: tx(500000, 7000), creditOf: 'both' }]);
yes('both without the split: not counted', !!w.bu.rows[0].problem);

console.log('Netted in Table 4(A)(5)');
const jun = { apr: { b: 10000, a: 10000, r: 6000 }, jun: { b: 30000, ib: 900, a: 30000 - 400000, ia: 900 - 5000, r: 18000, ir: 540 } };
for (const g9 of [false, true]) {
  w = run(jun, [{ month: 'jun', shownIn: '4A5', tax: tx(400000, 5000) }], { g9 });
  const tag = g9 ? ' (6A from the portal)' : '';
  yes(`nothing asks${tag}`, open(w).length === 0);
  eq(`6A as filed${tag}`, w.g9.t6.A.c, -360000); eq('6A1 takes it out as a minus', w.g9.t6.A1.c, -400000); eq('6A2 = this year', w.g9.t6.A2.c, 40000);
  eq('6J nil', w.g9.t6.J.c, 0); eq('7C the residential share', w.g9.t7.C.c, 24000); eq('7J', w.g9.t7J.c, 16000); eq('7J IGST', w.g9.t7J.i, 360);
  eq('nothing payable', w.payables.input.balance.c, 0); eq('Annexure-2 J nil', w.ann2.J.c, 0); eq('9C 12B not the minus', w.gstr9c.t12.B.c, 0);
}
eq('worked back from 4(B)(1) ÷ E÷F', w.bu.rows[0].from3B.c, 400000); eq('... IGST', w.bu.rows[0].from3B.i, 5000);
w = run(jun, [{ month: 'jun', shownIn: '4A5', tax: tx(400000, 5000), creditOf: 'this' }]);
eq('this year\'s: 6A1 nil', w.g9.t6.A1.c, 0); eq('7J', w.g9.t7J.c, 16000 - 400000); eq('ties', w.itc.residual.c, 0);
eq('7C is not given it twice', w.g9.t7.C.c, 24000); yes('nothing asks', open(w).length === 0);
w = run(jun, [{ month: 'jun', shownIn: '4A5', tax: tx(400000, 5000) }], { lye: 0, doc: (d) => { d.gstr9.t6A1 = { i: 0, c: 0, s: null, x: 0 }; } });
eq('6A1 typed: the typed last-year ITC less the BU part', w.g9.t6.A1.c, -400000);

console.log('Several BUs, incomplete rows, other clients');
w = run({ ...may, jul: { b: 1000, a: 1000, r: 90600 } }, [{ month: 'may', scope: 'partial', tax: tx(500000, 7000) }, { month: 'jul', scope: 'partial', project: 'Tower B', tax: tx(90000) }]);
yes('two BUs in the year: nothing asks', open(w).length === 0); eq('total', w.bu.total.c, 590000);
w = run(may, [{ month: 'may', tax: tx(300000, 7000) }, { month: 'may', tax: tx(200000) }]);
yes('two rows in one GSTR-3B', open(w).length === 0);
w = run(may, [{ month: 'may', tax: tx(300000, 7000) }, { month: 'may', tax: tx(300000) }]);
yes('together above 4(B)(1): the second is not counted', !w.bu.rows[0].problem && !!w.bu.rows[1].problem);
for (const [k, v] of [['project', ''], ['buDate', ''], ['reference', ' '], ['creditOf', null], ['scope', null]]) {
  w = run(may, [{ month: 'may', tax: tx(500000, 7000), [k]: v }]);
  yes(`no ${k}: counted, nothing asks${k === 'creditOf' ? ', whose ITC still offered' : ''}`, !w.bu.rows[0].problem && w.bu.rows[0].todo.length === (k === 'creditOf' ? 1 : 0) && open(w).length === 0);
}
for (const [k, v] of [['shownIn', null], ['month', null], ['tax', tx(0)]]) {
  w = run(may, [{ month: 'may', tax: tx(500000, 7000), [k]: v }]);
  yes(`no ${k}: not counted, still stops`, /Not counted yet/.test(w.bu.rows[0].problem) && stops(w));
}
const posted = { builderReversals: [{ id: 'w', project: 'Tower A', completionDate: '2025-05-10', postingPeriod: '05/2025', approvedAt: '2025-06-01T00:00:00Z', r42: T(500000, 7000), r43: T(0), interest: T(0) }] };
w = run(may, [{ month: 'may', tax: tx(500000, 7000) }], { ctx: posted });
yes('an approved completion working in that GSTR-3B: the row is not counted again', /approved Builder/.test(w.bu.rows[0].problem));
eq('... and it ties by the working alone', w.itc.residual.c, 0);
w = run(may, [{ month: 'jun', tax: tx(500000) }]);
yes('a month with no GSTR-3B', /not on Portal data/.test(w.bu.rows[0].problem));
w = run(may, [{ month: 'may', tax: tx(500000, 7000) }], { ctx: { partialItcBuilder: false } });
yes('not a Partial-ITC builder: never read', w.bu === null);
w = run({ apr: { b: 10000, a: 10000, r: 6000 }, may: { b: 20000, a: 22000, r: 513200, ir: 7000 } }, [{ month: 'may', tax: tx(500000, 7000) }], { lye: 2000 });
eq('with last year\'s ITC too: 7J ties', w.itc.residual.c, 0); yes('nothing asks', open(w).length === 0);

console.log('One answer everywhere, and step 14 Help in one press (docs §74)');
const full = (d) => { const b = FY.reduce((n, m) => n + (d.duties_input.months[m].purchase.c || 0), 0); d.purchases.rows = [{ id: 'p', section: 'purchase', ledger: 'P', supplyType: 'intra', head: null, taxable: b * 11, rate: 18, cgst: b, sgst: b, igst: 0, cess: 0 }]; };
const FY = Object.keys(D.emptyDocs().duties_input.months);
const nine = (x) => x.diffs.filter((d) => /^gstr9c\.1[24]/.test(d.key) && (d.open || d.shared?.waits)).map((d) => d.key);
// 1,000 of ITC (400 after reversal) was never claimed; the reversal was explained as "not claimed" before it was entered.
const late = { apr: { b: 10000, a: 10000, r: 6000 }, may: { b: 21000, a: 20000, r: 512000 } };
const old = (d) => { full(d); d.justifications.lines['itc.books'] = { text: 'Reversed 5,00,400 on completion, not claimed.', disposition: 'lapsed', diffAt: { t: 0, i: 0, c: -500400, s: -500400, x: 0 }, by: 'X', at: '' }; };
for (const [name, rows] of [['nothing entered', []], ['an entry begun', [{ month: 'may', tax: tx(500000), project: '', scope: null, buDate: '', reference: '', creditOf: null }]]]) {
  let docs = null;
  w = run(late, rows, { doc: (d) => { old(d); docs = d; } });
  const list = H.buildHelp({ docs, workings: w, hsnRequired: false });
  const f = list.find((x) => x.id === 'bu.fix');
  const fix = f && A.answersFor({ docs, workings: w }, f)[0];
  yes(`${name}: Help lists it once, with one correction that must be confirmed`, !!fix?.sure && list.filter((x) => x.id.startsWith('bu.') || x.id === 'itc.twice').length === 1);
  const d2 = H.applyWrites(docs, fix.writes);
  const w2 = E.computeWorkings(d2, w.ctx);
  eq('... only the unclaimed 400 is left', w2.itc.residual.c, -400);
  yes('... 7J, the year, 12F and 14T ask nothing', open(w2).length === 0 && nine(w2).length === 0);
  yes('... Tables 13 and 15 name the reversal and the 400', [w2.gstr9c.t13Reasons, w2.gstr9c.t15Reasons].every((t) => /residential carpet area/.test(t) && /400\.00\) was not claimed/.test(t)));
  yes('... the item is gone', !H.buildHelp({ docs: d2, workings: w2, hsnRequired: false }).some((x) => x.id === 'bu.fix'));
  yes('... and undo puts all of it back', JSON.stringify(H.applyWrites(d2, H.undoWrites(docs, fix.writes)).justifications) === JSON.stringify(docs.justifications));
}
w = run(late, [{ month: 'may', tax: tx(500000) }], { doc: full });
yes('no answer given for the 400: 7J vs books asks once, 12F and 14T wait for it', open(w).join() === 'itc.books' && nine(w).length === 2 && w.diffs.filter((d) => /^gstr9c\.1[24]/.test(d.key)).every((d) => !d.open));
{
  let docs = null;
  w = run(late, [{ month: 'may', tax: tx(500000) }], { doc: (d) => { full(d); docs = d; } });
  yes('... and Help does not answer it for the person', !H.buildHelp({ docs, workings: w, hsnRequired: false }).some((x) => x.id === 'bu.fix'));
}
w = run(may, [], { doc: full, ctx: { c9KnownLegacy: true } });
yes('locked before: Table 15 as reviewed', w.gstr9c.t14.autoReason === null && w.gstr9c.t15Reasons === '');

console.log('Offers: what the GSTR-3Bs point to, and a reversal taken off twice');
const hint = (w2) => w2.buHints.map((h) => `${h.month} ${h.shownIn} ${h.tax.c} ${h.tax.i}`).join('; ');
yes('4(B)(1) far above the month\'s own ITC is offered', hint(run(may)) === 'may 4B1 500000 7000');
yes('4(A)(5) as a minus is offered', hint(run(jun)) === 'jun 4A5 400000 5000');
yes('entered: offered no more', run(may, [{ month: 'may', tax: tx(500000, 7000) }]).buHints.length === 0);
yes('an ordinary excess within the month\'s ITC is not', run({ apr: { b: 10000, a: 10000, r: 9000 } }).buHints.length === 0);
yes('other clients: never', run(may, [], { ctx: { partialItcBuilder: false } }).buHints.length === 0);
// Last year's ITC (300 + 700) sits in two months, so no month ties; June's suspended ITC of 5,000 was left out of 4A, with no 4(B)(2).
const twice = { apr: { b: 10000, a: 10300, r: 6180 }, jun: { b: 30000, a: 25700 - 400000, r: 15420 } };
const susp = (d) => { d.duties_input.months.jun.suspRev = { i: 0, c: 5000, s: null, x: 0 }; };
w = run(twice, [{ month: 'jun', shownIn: '4A5', tax: tx(400000) }], { lye: 1000, doc: susp });
eq('read on the year: 7H1 takes it off a second time', w.itc.insideA.c, 5000);
w = run(twice, [{ month: 'jun', shownIn: '4A5', tax: tx(400000) }], { lye: 1000, doc: (d) => { susp(d); d.gstr9.t7.revInside4A = true; } });
eq('taken out: 7J ties', w.itc.residual.c, 0);

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nAll BU reversal checks passed.');

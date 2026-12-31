#!/usr/bin/env node
// Every figure of the ITC table opens its source or its calculation, and every calculation adds up to the figure
// (31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §64).
//
//   node scripts/verify-gstr9-itc-figures.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// One bundle, so the engine and the figures share their modules; the app's screens' own imports are not run.
const out = buildSync({
  stdin: { contents: `export * as E from '@/lib/gstr9/engine'; export * as D from '@/lib/gstr9/defaults'; export * as C from '@/lib/gstr9/itcCase'; export * as F from '@/components/gstr9/reco/figureSources';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic', logLevel: 'error',
  define: { 'import.meta.env': '{}' }, alias: { '@supabase/supabase-js': 'node:util', '@': path.join(root, 'src') },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/x.js');" },
});
const { E, D, C, F } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64')).catch((e) => { console.log(String(e?.message ?? e).slice(0, 400)); process.exit(1); });

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const T = (i = 0, c = 0, s = c, x = 0) => ({ i, c, s, x });
const H = ['i', 'c', 's', 'x'];
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
/** Invented figures. Each month's books, and what its GSTR-3B claimed. */
const base = (months) => {
  const d = D.emptyDocs();
  for (const [m, [books, claim]] of Object.entries(months)) {
    d.duties_input.months[m].purchase = books;
    d.portal.months[m].itc4aTotal = claim;
    d.portal.months[m].itcExclRcm = claim;
    d.portal.monthMeta[m] = { source: 'extension', status: 'Filed' };
  }
  return d;
};
const answer = (d, key, j) => {
  const l = E.computeWorkings(d, ctx).diffs.find((x) => x.key === key);
  d.justifications.lines[key] = { by: 'T', at: '2026-12-30T00:00:00Z', diffAt: l.diff, ...j };
  return d;
};
const run = (d, o = {}) => {
  const w = E.computeWorkings(d, { ...ctx, ...o });
  const itcCase = C.buildItcCase({ docs: d, workings: w, setOffs: [], next3b: [], financialYear: '2025-26' });
  return { w, itcCase, figs: F.itcFigures({ docs: d, workings: w, itcCase }) };
};

const cases = {
  'excess, nothing said': run(base({ apr: [T(100000, 50000), T(103210.5, 50000)], may: [T(40000, 9000), T(39000, 9500)] })),
  'less than the books, nothing said': run(base({ apr: [T(100000, 50000), T(90000, 48000)] })),
  'monthly GSTR-3Bs, debit notes and suspended ITC': (() => {
    const d = base({ apr: [T(100000, 50000), T(95000, 47000)], jul: [T(60000, 20000), T(64000, 20000)] });
    d.duties_input.months.apr.debitNote = T(2000, 1000);
    d.duties_input.months.apr.suspRev = T(3000, 2000);
    d.duties_input.months.jul.suspReclaim = T(1000, 500);
    d.portal.months.apr.itc4b1 = T(700, 300);
    d.portal.months.jul.itc4b2 = T(3000, 2000);
    d.gstr9.t7.r37 = T(150, 0);
    d.gstr9.t6K = T(80, 0);
    return run(d);
  })(),
  'last year\'s ITC in the books and the GSTR-3B': (() => {
    const d = base({ apr: [T(100000, 50000), T(100000, 50000)] });
    d.duties_input.lastYearEffect = T(5000, 400);
    d.gstr9.t6A1 = T(5000, 400);
    return run(d);
  })(),
  'paid by DRC-03, with paise left': (() => {
    const d = answer(base({ apr: [T(100000, 50000), T(103210.71, 50000)] }), 'dti.year', { text: 'Excess ITC of 3,210.00 is paid through DRC-03.', disposition: null, split: null });
    const l = E.computeWorkings(d, ctx).diffs.find((x) => x.key === 'dti.year');
    d.justifications.lines['dti.year'] = { ...d.justifications.lines['dti.year'], disposition: 'drc03', diffAt: l.diff };
    return run(d);
  })(),
  'claimed next year': (() => {
    const d = base({ apr: [T(100000, 50000), T(90000, 48000)] });
    d.gstr9.t13 = T(10000, 2000);
    return run(answer(d, 'dti.year', { text: 'ITC of these bills was claimed in the GSTR-3B of June 2026.', disposition: 't13' }));
  })(),
  'part of the ITC on a residential area': (() => {
    const d = base({ apr: [T(0, 50000), T(0, 45000)], jun: [T(0, 30000), T(0, 52000)] });
    d.portal.months.jun.itc4b1 = T(0, 31000);
    d.portal.months.jun.itcExclRcm = T(0, 21000);
    d.duties_input.lastYearEffect = T(0, 2000);
    d.gstr9.t6A1 = T(0, 2000);
    return run(d, { partialItcBuilder: true, builderCarpet: { projects: [], profile: { residential: 600, commercial: 400 } } });
  })(),
  'builder on the no-ITC scheme': (() => {
    const d = base({ apr: [T(0, 10000), T(0, 10000)] });
    d.portal.months.apr.itc4b1 = T(0, 9000);
    d.portal.months.apr.itcExclRcm = T(0, 1000);
    return run(d, { noItcBuilder: true });
  })(),
};

for (const [name, { itcCase, figs }] of Object.entries(cases)) {
  const none = itcCase.rows.filter((r) => { const f = figs.get(r.id); return !f || !(f.calc || f.to); }).map((r) => r.id);
  is(`${name}: every row opens something`, none, []);
  const off = [...figs.values()].filter((f) => f.calc && H.some((h) => Math.abs(F.sumParts(f.calc.parts)[h] - f.value[h]) > 0.015)).map((f) => f.id);
  is(`${name}: every calculation adds up`, off, []);
  is(`${name}: the amounts are the table's`, itcCase.rows.filter((r) => H.some((h) => Math.abs(figs.get(r.id).value[h] - r.value[h]) > 0.004)).map((r) => r.id), []);
  is(`${name}: no part is left unnamed`, [...figs.values()].filter((f) => f.calc?.parts.some((p) => /Other items|^Rounding$/.test(p.label) && !p.open)).map((f) => f.id), []);
  is(`${name}: every part opens something`, [...figs.values()].flatMap((f) => (f.calc?.parts ?? []).filter((p) => !(p.to || figs.get(p.open))).map((p) => `${f.id}: ${p.label}`)), []);
  // No calculation leads back to itself.
  const loop = (id, up = []) => up.includes(id) || (figs.get(id)?.calc?.parts ?? []).some((p) => p.open && loop(p.open, [...up, id]));
  is(`${name}: no calculation leads back to itself`, [...figs.keys()].filter((id) => loop(id)), []);
}

const g = cases['excess, nothing said'].figs;
is('one source: the figure goes straight there', [!!g.get('books').to, g.get('books').to('i').col], [true, 'purchase.i']);
is('several months of GSTR-3B: a calculation', g.get('claimed').calc.parts.map((p) => p.label), ['April', 'May']);
is('the difference: claimed less books', g.get('more').calc.parts.map((p) => [p.label, p.sign, p.value.i]), [['This year’s ITC claimed', 1, 142210.5], ['Less: this year’s ITC as per books', -1, 140000]]);

const paid = cases['paid by DRC-03, with paise left'].figs;
is('DRC-03 to pay: the difference, and where the reason is', [paid.get('drc03')?.calc.parts[0].open, paid.get('drc03')?.calc.see.map((x) => x.label)], ['more', ['The reason, on Duties & Taxes', 'DRC-03 on Payables']]);

const find = F.amountFinder(g);
is('amounts in a sentence are found, a year, a rule or a table is not', F.splitAmounts('IGST ₹2,210.50 of FY 2025-26 under Rule 42 is above the books (Table 13), see 9,99,999.', find).filter((x) => x.at).map((x) => [x.text, x.at.id]), [['₹2,210.50', 'open']]);
is('the sentence reads the same in pieces', F.splitAmounts('IGST ₹2,210.50, then 500.00.', find).map((x) => x.text).join(''), 'IGST ₹2,210.50, then 500.00.');

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);

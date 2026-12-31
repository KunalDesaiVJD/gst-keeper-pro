#!/usr/bin/env node
// GSTR-9 Tables 8E and 8F from the ITC that lapsed (docs/GSTR9_9C_WORKINGS.md §73, src/lib/gstr9/table8Lapsed.ts).
// Figures here are made up.
//
//   node scripts/verify-gstr9-table8-lapsed.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'node_modules', '.cache', `gstr9-t8l-${process.pid}.mjs`);
mkdirSync(path.dirname(tmp), { recursive: true });
buildSync({
  stdin: { contents: [['E', 'engine.ts'], ['D', 'defaults.ts'], ['L', 'table8Lapsed.ts']].map(([k, f]) => `export * as ${k} from ${JSON.stringify(src(f))};`).join('\n'), resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const { E, D, L } = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const eq = (label, got, want) => { const ok = typeof got === 'number' && Math.abs(got - want) <= 0.011; if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`); };
const yes = (label, ok, why) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${why}`}`); };
const T = (c, i = 0) => ({ i, c, s: c, x: 0 });
const In = (c, i = 0) => ({ i, c, s: null, x: 0 });

// One month. b = books, a = 4A, r = reversed in 4(B)(2); a8 = 8A.
const run = ({ b = [0, 0], a = [0, 0], r = [0, 0], a8 = a, lye = 0, text = 'Bill found late, not claimed before the time limit', split, doc, ctx } = {}) => {
  const d = D.emptyDocs();
  d.duties_input.months.may = { ...d.duties_input.months.may, purchase: In(b[1], b[0]), suspRev: In(r[1], r[0]) };
  const four = T(a[1], a[0]);
  d.portal.months.may = { ...d.portal.months.may, itc4aTotal: four, itc4a5: four, itc4b2: T(r[1], r[0]), itcExclRcm: T(a[1] - r[1], a[0] - r[0]) };
  d.portal.monthMeta.may = { source: 'as_filed_3b' };
  d.portal.gstr9.t6A = four; d.portal.gstr9.t8A = T(a8[1], a8[0]); d.portal.gstr9Meta = { source: 'extension' };
  d.duties_input.lastYearEffect = In(0, lye);
  d.justifications.lines = { 'itc.books': split ? { text, split } : { text, disposition: 'lapsed' } };
  doc?.(d);
  return E.computeWorkings(d, { clientName: 'C', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', ...(ctx ?? {}) });
};
const lapsedLine = (w) => w.diffs.find((d) => d.key === 'itc.books');

console.log('The bill is in 8A and was not claimed');
const inA = { b: [50000, 20000], a: [48000, 19000], a8: [50000, 20000] };
let w = run(inA);
yes('the reason stands', !lapsedLine(w).open, 'open');
eq('8E IGST', w.g9.t8.E.i, 2000); eq('8E CGST', w.g9.t8.E.c, 1000); eq('8E SGST', w.g9.t8.E.s, 1000);
eq('8D fully explained', w.g9.t8Unsplit.i, 0); eq('8K', w.g9.t8.K.i, 2000); eq('8F nil', w.g9.t8.F.i, 0);
yes('8D asks nothing again', !w.diffs.find((d) => d.key === 'g9.8D').open, 'open');
yes('the row says where it is from', /^Lapsed ITC from ITC reco\.$/.test(L.t8LapsedNote(w, 'E') ?? ''), L.t8LapsedNote(w, 'E'));

console.log('Ineligible: 8F');
w = run({ ...inA, text: 'Ineligible ITC on motor car, not claimed' });
eq('8F IGST', w.g9.t8.F.i, 2000); eq('8E nil', w.g9.t8.E.i, 0); eq('8K', w.g9.t8.K.i, 2000);
w = run({ ...inA, text: 'Not ineligible, only missed by the client' });
eq('"not ineligible" stays 8E', w.g9.t8.E.i, 2000);

console.log('The bill is in the books only, not in 8A');
w = run({ b: [50000, 20000], a: [48000, 20000] });
eq('8D nil', w.g9.t8.D.i, 0); eq('8E nil', w.g9.t8.E.i, 0); eq('8K nil', w.g9.t8.K.i, 0);
yes('the row says why', /IGST 2,000\.00 is not 8E/.test(L.t8LapsedNote(w, 'E') ?? ''), L.t8LapsedNote(w, 'E'));

console.log('Claimed, then reversed: in 8B and Table 7 already; last year’s ITC in 6(B)');
const rev = { b: [64000, 0], a: [60000, 0], r: [4000, 0], a8: [50000, 0], text: 'Reversed in May and never claimed again' };
w = run({ ...rev, doc: (d) => { d.justifications.lines['g9.8D'] = { text: 'PREVIOUS YEAR ITC CLAIMED IN MAY' }; } });
eq('8D below nil', w.g9.t8.D.i, -10000); eq('8E nil, never a minus', w.g9.t8.E.i, 0);
eq('6A1 is what is missing', L.lastYearNotIn6A1(w)?.i ?? 0, 10000);
w = run({ ...rev, lye: 10000, doc: (d) => { d.justifications.lines['g9.8D'] = { text: 'PREVIOUS YEAR ITC CLAIMED IN MAY' }; } });
eq('entered as last year effect: 8D nil', w.g9.t8.D.i, 0); yes('nothing more to say on 6A1', L.lastYearNotIn6A1(w) === null, 'still asks');
w = run(rev);
yes('no reason on last year: no pointer', L.lastYearNotIn6A1(w) === null, 'asks');

console.log('Head by head, and only as far as 8D goes');
w = run({ b: [50000, 20000], a: [48000, 19000], a8: [48500, 18000] });
eq('8E IGST = what 8D holds', w.g9.t8.E.i, 500); eq('8E CGST nil', w.g9.t8.E.c, 0);
yes('the rest is named', /IGST 1,500\.00, CGST and SGST 1,000\.00 each is not 8E/.test(L.t8LapsedNote(w, 'E') ?? ''), L.t8LapsedNote(w, 'E'));
w = run({ ...inA, split: [{ disposition: 't13', amount: { t: 0, ...T(1000) } }, { disposition: 'lapsed', amount: { t: 0, ...T(0, 2000) } }], doc: (d) => { d.gstr9.t13 = In(1000); } });
eq('split: only the lapsed head', w.g9.t8.E.i, 2000); eq('... Table 13 in 8C, not 8E', w.g9.t8.E.c, 0); eq('... 8D closed', w.g9.t8Unsplit.c, 0);

console.log('A person’s figure stays');
w = run({ ...inA, doc: (d) => { d.gstr9.t8E = In(300, 700); } });
eq('typed 8E IGST', w.g9.t8.E.i, 700); eq('typed 8E CGST', w.g9.t8.E.c, 300);
yes('says what ITC reco gives', /^Typed, so it stays\. ITC reco gives IGST 2,000\.00/.test(L.t8LapsedNote(w, 'E') ?? ''), L.t8LapsedNote(w, 'E'));
w = run({ ...inA, doc: (d) => { d.gstr9.t8Typed = { E: true }; } });
eq('a typed nil stays nil', w.g9.t8.E.i, 0);
w = run({ ...inA, doc: (d) => { d.gstr9.t8F = In(0, 1500); } });
eq('8F typed leaves the rest for 8E', w.g9.t8.E.i, 500);

console.log('Locked or verified before the rule');
w = run({ ...inA, ctx: { t8LapsedLegacy: true } });
eq('8E as it was', w.g9.t8.E.i, 0); eq('8K as it was', w.g9.t8.K.i, 0);
yes('and it says so', /^Kept as it was checked/.test(L.t8LapsedNote(w, 'E') ?? ''), L.t8LapsedNote(w, 'E'));
const legacy = L.t8LapsedLegacyFor; const old = '2026-12-20T00:00:00Z'; const later = '2027-06-01T00:00:00Z';
yes('locked before', legacy({ status: 'locked', locked_at: old }), 'no'); yes('verified before', legacy({ status: 'in_progress', verified_at: old }), 'no');
yes('locked after', !legacy({ status: 'locked', locked_at: later, verified_at: later }), 'yes'); yes('open', !legacy({ status: 'in_progress' }), 'yes');

console.log('Nothing lapsed: nothing said');
w = run({ b: [48000, 0], a: [48000, 0], a8: [50000, 0], text: '' });
yes('no note, 8D left open as before', L.t8LapsedNote(w, 'E') === null && w.g9.t8Unsplit.i === 2000, 'changed');

console.log(failed ? `\n${failed} failed` : '\nAll good');
process.exit(failed ? 1 : 0);

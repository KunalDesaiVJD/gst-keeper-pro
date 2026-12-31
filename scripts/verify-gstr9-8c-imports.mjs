#!/usr/bin/env node
// GSTR-9 Table 8C never holds import of goods (docs/GSTR9_9C_WORKINGS.md §76, src/lib/gstr9/table8Imports.ts).
// Figures here are made up.
//
//   node scripts/verify-gstr9-8c-imports.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'node_modules', '.cache', `gstr9-8c-${process.pid}.mjs`);
mkdirSync(path.dirname(tmp), { recursive: true });
buildSync({
  stdin: { contents: [['E', 'engine.ts'], ['D', 'defaults.ts'], ['I', 'table8Imports.ts'], ['S', 'itcStop.ts'], ['H', 'help.ts'], ['A', 'helpAnswers.ts']].map(([k, f]) => `export * as ${k} from ${JSON.stringify(src(f))};`).join('\n'), resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const { E, D, I, S, H, A } = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const is = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };
const In = (i = 0, c = 0, x = 0) => ({ i, c, s: null, x });
const led = (ledger, head = null, igst = 9000) => ({ id: ledger, section: 'purchase', ledger, supplyType: 'inter', rate: 18, taxable: 50000, igst, cgst: 0, sgst: null, cess: 0, head });
const docs = (f) => { const d = D.emptyDocs(); d.gstr9.t13 = In(5000, 300); f?.(d); return d; };
const run = (d, ctx) => E.computeWorkings(d, { clientName: 'C', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', ...ctx });
const line = (w) => w.diffs.find((x) => x.key === I.T13_IMPORT_KEY);
const customs = (d) => { d.purchases.rows = [led('CUSTOM DUTY')]; };
const c8 = (w) => [w.g9.t8.C.i, w.g9.t8.C.c, w.g9.t8.C.s];

let w = run(docs());
is('no imports: 8C is Table 13, nothing asked', [c8(w), !!line(w)], [[5000, 300, 300], false]);

w = run(docs(customs));
is('a customs ledger: asked, and it stops the sign-off', [line(w)?.open, w.diffs.filter(S.isItcStop).some((x) => x.key === I.T13_IMPORT_KEY), E.diffStatus(line(w), 1).label], [true, true, 'Answer needed']);
is('a remark cannot close it', line(run(docs((d) => { customs(d); d.justifications.lines[I.T13_IMPORT_KEY] = { text: 'It is fine as it stands, nothing to do here' }; })))?.open, true);
is('tagged Imported goods: asked', !!line(run(docs((d) => { d.purchases.rows = [led('Raw material', 'imported_goods')]; }))), true);
is('a remark on import of goods: asked', !!line(run(docs((d) => { d.justifications.lines['dti.mar'] = { text: 'IMPORT OF GOODS ITC AVAILED IN APRIL' }; }))), true);
is('customers, import of services, a ledger with no IGST: not asked', ['Sales to customer', 'Import of services', 'Important purchases'].map((n) => !!line(run(docs((d) => { d.purchases.rows = [led(n)]; })))).concat(!!line(run(docs((d) => { d.purchases.rows = [led('Custom clearing', null, 0)]; })))), [false, false, false, false]);
is('CGST and SGST only in Table 13: not asked', !!line(run(docs((d) => { customs(d); d.gstr9.t13 = In(0, 300); }))), false);

const answer = (amount) => (d) => { customs(d); d.gstr9 = I.withT13Import(d.gstr9, amount, { i: 5000, x: 0 }); };
w = run(docs(answer({ i: 5000, x: 0 })));
is('all import: 8C IGST nil, CGST and SGST stay, 8H1 and 8G hold it, nothing lapses', [c8(w), w.g9.t8.H1.i, w.g9.t8.G.i, w.g9.t8.I.i, !!line(w)], [[0, 300, 300], 5000, 5000, 0, false]);
is('Table 13 stays whole, and so does 9C 12C', [w.g9.t13.i, w.gstr9c.t12.C.i], [5000, 5000]);
w = run(docs(answer({ i: 1200.5, x: 0 })));
is('a part is import', [c8(w)[0], w.g9.t8.H1.i, !!line(w)], [3799.5, 1200.5, false]);
w = run(docs(answer(null)));
is('none is import: 8C keeps it, not asked', [c8(w)[0], !!line(w)], [5000, false]);
is('none, then Table 13 grows: asked again', !!line(run(docs((d) => { answer(null)(d); d.gstr9.t13 = In(8000, 300); }))), true);
is('cess on import leaves 8C too', run(docs((d) => { d.gstr9.t13 = In(5000, 0, 70); d.gstr9 = I.withT13Import(d.gstr9, { i: 5000, x: 70 }, { i: 5000, x: 70 }); })).g9.t8.C.x, 0);

w = run(docs((d) => { answer({ i: 5000, x: 0 })(d); d.gstr9.t8C = In(5000, 300); }));
is('8C typed with the import still in it: twice', [line(w)?.open, line(w)?.diff.i], [true, 5000]);
w = run(docs((d) => { answer({ i: 5000, x: 0 })(d); d.gstr9.t8C = In(0, 300); }));
is('8C typed without it: fine', [c8(w), !!line(w)], [[0, 300, 300], false]);
w = run(docs((d) => { answer({ i: 7000, x: 0 })(d); }));
is('8H1 above Table 13: 8C nil, not below, and pointed out', [c8(w)[0], line(w)?.diff.i], [0, 2000]);
is('a negative Table 13 still shows below nil', run(docs((d) => { d.gstr9.t13 = In(-100); })).g9.t8.C.i, -100);

w = run(docs(customs), { t8ImportLegacy: true });
is('signed off before: not held, pointed out', [!!line(w), !!I.t13ImportProblem(w.g9.t13Import)], [false, true]);
is('no-ITC builder: not asked', !!line(run(docs(customs), { noItcBuilder: true })), false);
is('locked before and after', [I.t8ImportLegacyFor({ status: 'locked', locked_at: '2026-12-30T00:00:00Z' }), I.t8ImportLegacyFor({ status: 'locked', locked_at: '2027-01-02T00:00:00Z' }), I.t8ImportLegacyFor({ status: 'open' })], [true, false, false]);

const d = docs(customs);
w = run(d);
const x = { docs: d, workings: w };
const f = H.buildHelp(x).find((h) => h.lineKey === I.T13_IMPORT_KEY);
const fixes = f ? A.answersFor(x, f) : [];
is('Help offers both answers', fixes.map((a) => a.id), ['import-all', 'import-none']);
is('each closes the line', fixes.map((a) => !!line(run(H.applyWrites(d, a.writes)))), [false, false]);
is('Help never picks one by itself', A.settledFix(fixes), null);

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);

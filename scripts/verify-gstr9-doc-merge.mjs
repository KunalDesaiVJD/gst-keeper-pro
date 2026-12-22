#!/usr/bin/env node
// Two people saving one Annual Return sheet: src/lib/gstr9/docMerge.ts.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (p) => {
  const r = await build({ entryPoints: [path.join(ROOT, p)], bundle: true, write: false, format: 'esm', alias: { '@': path.join(ROOT, 'src') } });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
};
const { mergeDocs, keepMine, getAt, setAt, unsavedLeaves, REMOVED, same } = await load('src/lib/gstr9/docMerge.ts');
const { emptyDocs } = await load('src/lib/gstr9/defaults.ts');

let n = 0; const bad = [];
const ok = (c, msg) => { n++; if (!c) bad.push(msg); };
const eq = (a, b, msg) => ok(same(a, b), `${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const paths = (r) => r.clashes.map((c) => c.path.join('.'));

ok(same(emptyDocs(), emptyDocs()), 'an untouched sheet is the same on every load');

const row = (id, o = {}) => ({ id, ledger: `L${id}`, taxable: 100, igst: 0, cgst: 9, sgst: null, ...o });
const base = { ...emptyDocs().sales, partA: [row('1'), row('2'), row('3')] };
const edit = (doc, i, o) => ({ ...doc, partA: doc.partA.map((r, j) => (j === i ? { ...r, ...o } : r)) });

{ // Different figures: both stay, in different rows, in one row, and against an added row.
  const r = mergeDocs(base, edit(base, 0, { taxable: 500 }), edit(edit(base, 1, { cgst: 45 }), 0, { cgst: 10 }));
  eq(r.doc.partA, [row('1', { taxable: 500, cgst: 10 }), row('2', { cgst: 45 }), row('3')], 'different figures both stand');
  eq(r.clashes, [], 'and nothing is asked');
}
{ // The same figure: the saved one stands, mine is offered with its expression.
  const mine = edit(base, 0, { taxable: 500, f: { taxable: '=250*2' } });
  const r = mergeDocs(base, mine, edit(base, 0, { taxable: 700 }));
  eq(r.doc.partA[0].taxable, 700, 'the saved figure stands');
  eq(paths(r), ['partA.#1.taxable'], 'one clash'); eq(r.clashes[0].rowLabel, 'L1', 'named by its ledger'); eq(r.clashes[0].mine, 500, 'with mine');
  const k = keepMine(r.doc, r.clashes[0]);
  eq([k.partA[0].taxable, k.partA[0].f?.taxable], [500, '=250*2'], 'keep mine brings the figure and its expression');
  const other = mergeDocs(base, edit(base, 0, { taxable: 500 }), edit(base, 0, { taxable: 700, f: { taxable: '=7*100' } }));
  eq(keepMine(other.doc, other.clashes[0]).partA[0].f?.taxable, undefined, 'their expression does not stay behind on my figure');
  eq(mergeDocs(base, edit(base, 0, { taxable: 5 }), edit(base, 0, { taxable: 5 })).clashes, [], 'the same value twice is no clash');
}
{ // Expressions kept at the head of the sheet by path.
  const g = emptyDocs().gstr9;
  const m = { ...g, t10: { ...g.t10, c: 6 }, f: { 't10.c': '=3+3' } }, t = { ...g, t10: { ...g.t10, c: 8 }, f: { 't10.c': '=4+4' } };
  const r = mergeDocs(g, m, t);
  eq(paths(r), ['t10.c'], 'a form figure clashes once, not its expression'); eq(keepMine(r.doc, r.clashes[0]).f['t10.c'], '=3+3', 'and brings its expression');
}
{ // Rows added and removed.
  const mine = { ...base, partA: [row('1'), row('9'), row('2'), row('3')] };
  const theirs = { ...base, partA: [row('1'), row('2'), row('3'), row('8')] };
  eq(mergeDocs(base, mine, theirs).doc.partA.map((r) => r.id), ['1', '9', '2', '3', '8'], 'both new rows stay, in place');
  eq(mergeDocs(base, { ...base, partA: [row('1'), row('3')] }, edit(base, 0, { taxable: 7 })).doc.partA, [row('1', { taxable: 7 }), row('3')], 'my removal stands');
  const gone = mergeDocs(base, edit(base, 1, { taxable: 9 }), { ...base, partA: [row('1'), row('3')] });
  eq(gone.doc.partA.length, 2, 'they removed the row I was changing: it stays removed'); eq(paths(gone), ['partA.#2'], 'and I am asked');
  eq(keepMine(gone.doc, gone.clashes[0]).partA.find((r) => r.id === '2').taxable, 9, 'keep mine brings the row back');
  const del = mergeDocs(base, { ...base, partA: [row('1'), row('3')] }, edit(base, 1, { taxable: 9 }));
  eq(del.doc.partA.length, 3, 'I removed the row they were changing: it stays'); ok(del.clashes[0].mine === REMOVED, 'and I am asked');
  eq(keepMine(del.doc, del.clashes[0]).partA.map((r) => r.id), ['1', '3'], 'keep mine removes it');
}
{ // Two people bringing in the same rows do not double them.
  const h = (id, taxable) => ({ id, hsn: '7204', taxable, portal: { hsn: '7204', taxable } }); const g = { t17: [] };
  eq(mergeDocs(g, { t17: [h('a', 5), h('b', 6)] }, { t17: [h('c', 5), h('d', 6)] }).doc.t17.map((r) => r.id), ['c', 'd'], 'the portal HSN summary once');
  eq(mergeDocs(base, { ...base, partA: [...base.partA, row('x', { ledger: 'New' })] }, { ...base, partA: [...base.partA, row('y', { ledger: 'New' })] }).doc.partA.length, 4, 'one new ledger');
}
{ // A reason is one thing: never one person's text with the other's disposition.
  const j = { lines: { a: { text: 'old', diffAt: { t: 1 }, by: 'X', at: '1' } } };
  const m = { lines: { a: { text: 'mine', diffAt: { t: 1 }, by: 'M', at: '2' }, b: { text: 'new', by: 'M', at: '2' } } };
  const t = { lines: { a: { text: 'old', diffAt: { t: 1 }, by: 'T', at: '3', disposition: 'drc03' } } };
  const r = mergeDocs(j, m, t);
  eq(r.doc.lines.a, t.lines.a, 'their reason stands whole'); eq(r.doc.lines.b, m.lines.b, 'my other reason too'); eq(paths(r), ['lines.a'], 'one clash');
  eq(mergeDocs(j, { lines: {} }, j).doc, { lines: {} }, 'a cleared reason stays cleared');
  eq(mergeDocs(j, { lines: { a: { ...j.lines.a, by: 'M', at: '9' } } }, { lines: { a: { ...j.lines.a, by: 'T', at: '8' } } }).clashes, [], 'only the stamp differs');
}
{ // Portal data: two pulls of different months, and of the same month.
  const p = emptyDocs().portal;
  const pull = (m, v, at) => ({ ...p, months: { ...p.months, [m]: { ...p.months[m], outTax: { i: v, c: 0, s: 0, x: 0 } } }, monthMeta: { ...p.monthMeta, [m]: { source: 'extension', fetchedAt: at } } });
  const r = mergeDocs(p, pull('apr', 5, 'a'), pull('may', 6, 'b'));
  eq([r.doc.months.apr.outTax.i, r.doc.months.may.outTax.i, r.clashes.length], [5, 6, 0], 'two months pulled by two people');
  eq(mergeDocs(p, pull('apr', 5, 'a'), pull('apr', 5, 'b')).clashes, [], 'the same month pulled twice');
}
{ // The basis of it all, on random edits: no change of either is lost unless both changed that figure.
  const d = emptyDocs().duties_output; const months = Object.keys(d.months);
  let seed = 7; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let i = 0; i < 300; i++) {
    const change = (doc, v) => { let out = doc; const touched = new Set(); for (let j = 0; j < 4; j++) { const at = ['months', months[rnd(12)], rnd(2) ? 'sales' : 'creditNote', 'ic'[rnd(2)]]; out = setAt(out, at, v + j); touched.add(at.join('.')); } return [out, touched]; };
    const [m, tm] = change(d, 100), [t, tt] = change(d, 200);
    const r = mergeDocs(d, m, t);
    for (const p of tm) if (!tt.has(p)) eq(getAt(r.doc, p.split('.')), getAt(m, p.split('.')), 'mine kept');
    for (const p of tt) eq(getAt(r.doc, p.split('.')), getAt(t, p.split('.')), 'theirs kept');
    eq(paths(r).sort(), [...tm].filter((p) => tt.has(p)).sort(), 'exactly the shared figures clash');
  }
}
{ const l = unsavedLeaves(base, { ...edit(base, 0, { taxable: 5 }), partB: [{ id: 'z', ledger: 'New', amount: 3 }] });
  eq(l.map((x) => x.path.join('.')), ['partB.#z', 'partA.#1.taxable'].sort((a, b) => a.localeCompare(b)).reverse().sort((a, b) => (a.startsWith('partA') ? -1 : 1)), 'what is not saved is listed'); }

if (bad.length) { console.error(`verify-gstr9-doc-merge: ${bad.length} of ${n} FAILED`); bad.slice(0, 12).forEach((b) => console.error('  - ' + b)); process.exit(1); }
console.log(`verify-gstr9-doc-merge: ok, ${n} checks.`);

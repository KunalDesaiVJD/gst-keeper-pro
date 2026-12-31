#!/usr/bin/env node
// GSTR-9 / 9C: a remark that says the amount sits in another row (or evens out in another month) fills the other side by
// itself (Kunal, 31 Dec 2026; §66 of docs/GSTR9_9C_WORKINGS.md, src/lib/gstr9/otherSide.ts). Fictitious figures.
//
//   node scripts/verify-gstr9-other-side.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, S, O] = await Promise.all(['engine', 'defaults', 'sharedRemarks', 'otherSide'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = c) => ({ t, i, c, s, x: 0 });

// ---- The match on its own
const L = (key, left, how) => ({ key, left, marked: how === 'marked', blank: !how });
const run = (...l) => { const r = O.otherSides(l, 10); return { fills: Object.fromEntries(r.fills), mate: Object.fromEntries(r.mate), matched: [...r.matched].sort() }; };
is('one opposite: filled', run(L('a', v(0, 500), 'marked'), L('b', v(0, -500.66))).fills, { b: ['a'] });
is('no remark on either: only said which', run(L('a', v(0, 500)), L('b', v(0, -500))), { fills: {}, mate: { a: 'b', b: 'a' }, matched: [] });
is('two possible lines: asks', run(L('a', v(0, 500), 'marked'), L('b', v(0, -500)), L('c', v(0, -500))).fills, {});
is('two lines marked for one: together they do not cancel, asks', run(L('a', v(0, 500), 'marked'), L('b', v(0, 500), 'marked'), L('c', v(0, -500))).fills, {});
is('one head apart: asks', run(L('a', v(0, 500, 20), 'marked'), L('b', v(0, -500))).fills, {});
is('the value apart: asks', run(L('a', v(900, 500), 'marked'), L('b', v(0, -500))).fills, {});
is('a person’s own other remark is never filled', run(L('a', v(0, 500), 'marked'), L('b', v(0, -500), 'words')), { fills: {}, mate: {}, matched: [] });
is('several marked, one line takes them all', run(L('a', v(0, 100), 'marked'), L('b', v(0, 250), 'marked'), L('c', v(0, -350)), L('d', v(0, 70))).fills, { c: ['a', 'b'] });
is('... but not where it has its own words', run(L('a', v(0, 100), 'marked'), L('b', v(0, 250), 'marked'), L('c', v(0, -350), 'words')).fills, {});

// ---- Through the engine
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const line = (w, k) => w.diffs.find((d) => d.key === k);
const status = (w, k) => E.diffStatus(line(w, k), w.tolerance).label;
/** Books: B2C 60,000 above the portal; the portal shows an invoice's IGST in 4B and takes it back in 4K − 4L. */
const table4 = () => {
  const d = D.emptyDocs();
  const T = d.portal.gstr9.table4;
  T.b2c = v(100000, 0, 9000);
  T.b2b = v(200000, 41400.02);
  T.amd_neg = v(0, 5400.68);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d.sales.partA = [
    { id: 'a', ledger: 'Shop', taxable: 160000, rate: 18, igst: 0, cgst: 14400, sgst: 14400, cess: 0, category: 'b2c', supplyType: 'intra' },
    { id: 'b', ledger: 'Trade', taxable: 200000, rate: 18, igst: 36000, cgst: 0, sgst: 0, cess: 0, category: 'b2b', supplyType: 'inter' },
  ];
  const say = (key, text, disposition) => {
    if (!text) delete d.justifications.lines[key];
    else d.justifications.lines[key] = { text, disposition, diffAt: line(E.computeWorkings(d, ctx), key).diff, by: 'T', at: 'x' };
    return E.computeWorkings(d, ctx);
  };
  return { d, say };
};
{
  const { d, say } = table4();
  const w0 = E.computeWorkings(d, ctx);
  is('the sample: 4A, 4B and 4K−4L all ask', ['out.b2c', 'out.b2b', 'out.amd'].map((k) => line(w0, k).open), [true, true, true]);
  is('4B says which row is its other side', line(w0, 'out.b2b').bvp.otherRow, 'out.amd');
  let w = say('out.b2b', 'Invoice amended in GSTR-1, net in the books', 'wrong_row');
  is('4B said: 4K−4L is filled, though 4A still asks', ['out.b2c', 'out.b2b', 'out.amd'].map((k) => line(w, k).open), [true, false, false]);
  is('... with the reason, not "Same remark"', [status(w, 'out.b2b'), status(w, 'out.amd')], ['Reported in another row', 'Reported in another row']);
  is('... worded for its own side', S.sharedText(line(w, 'out.amd').shared), 'Reported in another row: the same amount sits in B2B (4B). Invoice amended in GSTR-1, net in the books');
  is('... and nothing written', d.justifications.lines['out.amd'], undefined);
  is('the total waits for the tax of 4A, asked on 4A', [line(w, 'out.total').shared?.waits, Math.round(line(w, 'out.total').bvp.residual.c)], [true, 5400]);
  w = say('out.b2c', 'Paid through DRC-03 AD240526000001 of 10 May 2026', 'drc03');
  is('4A paid by DRC-03: the total is covered', [line(w, 'out.total').open, status(w, 'out.total')], [false, 'Covered by the rows']);
  is('... Payables carries only 4A', w.payables.drc03Lines.map((x) => x.key), ['out.b2c']);
  w = say('out.b2b', 'Invoice amended in March', 'wrong_row');
  is('changed on 4B, changed on 4K−4L', line(w, 'out.amd').shared.sources[0].text, 'Invoice amended in March');
  w = say('out.amd', 'A person’s own words', 'wrong_row');
  is('own words on 4K−4L stand', [line(w, 'out.amd').shared, line(w, 'out.amd').open], [undefined, false]);
  say('out.amd', '');
  w = say('out.b2b', '');
  is('no remark on either, the rest of Table 4 ties: closes by itself, naming what is left out', [line(w, 'out.b2b').open, line(w, 'out.amd').open, /Leaving out 4A, closed by a reason of its own/.test(line(w, 'out.amd').bvp.autoOffset ?? '')], [false, false, true]);
}
{
  const { d, say } = table4();
  let w = say('out.b2b', 'Invoice amended in GSTR-1', 'wrong_row');
  d.sales.partA[1].igst = 36800;
  w = E.computeWorkings(d, ctx);
  is('the figures move: both sides ask again', [line(w, 'out.b2b').open, line(w, 'out.amd').open, line(w, 'out.amd').shared], [true, true, undefined]);
  d.sales.partA[1].igst = 36000;
  w = say('out.b2b', 'Reported in [row]', 'wrong_row');
  is('a remark with a blank fills nothing', line(w, 'out.amd').open, true);
  w = say('out.b2b', 'Paid through DRC-03 AD240526000001 of 10 May 2026', 'drc03');
  is('another reason fills nothing', line(w, 'out.amd').shared?.other, undefined);
}
// ---- Table 5: a value moved between two rows, 5H running the other way
{
  const { d } = table4();
  d.portal.gstr9.table5.nil = 5000;
  d.sales.partB = [{ id: 'x', ledger: 'Exempt sale', amount: 5000, nature: 'exempt' }];
  const w0 = E.computeWorkings(d, ctx);
  is('5D and 5E differ', [line(w0, 'g9.t5.5D')?.diff.t, line(w0, 'g9.t5.5E')?.diff.t], [5000, -5000]);
  d.justifications.lines['g9.t5.5D'] = { text: 'Shown as nil rated in GSTR-1', disposition: 'wrong_row', diffAt: v(5000), by: 'T', at: 'x' };
  const w = E.computeWorkings(d, ctx);
  is('5D said: 5E is filled', [line(w, 'g9.t5.5D').open, line(w, 'g9.t5.5E').open, status(w, 'g9.t5.5E')], [false, false, 'Reported in another row']);
}
// ---- Months of Duties & Taxes and RCM
{
  const d = D.emptyDocs();
  const put = (m, books, paid) => { d.duties_output.months[m].sales = { i: books, c: 0, s: null, x: 0 }; d.portal.monthMeta[m] = { source: 'as_filed_3b' }; d.portal.months[m].outTax = { i: paid, c: 0, s: 0, x: 0 }; };
  put('jun', 900, 0); put('jul', 400, 0); put('sep', 0, 1300);
  const diffs = E.computeWorkings(d, ctx).diffs.filter((x) => /^dto\.(jun|jul|sep)$/.test(x.key)).map((x) => x.diff.i);
  is('three months, one paid for the other two', diffs, [900, 400, -1300]);
  const say = (m, i) => { d.justifications.lines[`dto.${m}`] = { text: `Paid in September, ${m}`, disposition: 'timing', diffAt: v(0, i), by: 'T', at: 'x' }; return E.computeWorkings(d, ctx); };
  is('one said: September holds more, so it asks', line(say('jun', 900), 'dto.sep').shared, undefined);
  const w = say('jul', 400);
  is('both said: September is filled', [status(w, 'dto.sep'), line(w, 'dto.sep').shared?.sources.map((s) => s.key)], ['Timing, evens out in the year', ['dto.jun', 'dto.jul']]);
  is('... and the year still ties by itself', !!line(w, 'dto.year')?.open, false);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('verify-gstr9-other-side: all checks passed');

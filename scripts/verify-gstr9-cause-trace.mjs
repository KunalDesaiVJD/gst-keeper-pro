#!/usr/bin/env node
// GSTR-9 / 9C: a difference is explained once, where it starts, and every line that only shows it again reads that
// remark (Kunal, 31 Dec 2026; §67 of docs/GSTR9_9C_WORKINGS.md, src/lib/gstr9/causeTrace.ts). Invented figures only.
//
//   node scripts/verify-gstr9-cause-trace.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, S, C] = await Promise.all(['engine', 'defaults', 'sharedRemarks', 'causeTrace'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = c, x = 0) => ({ t, i, c, s, x });

// ---- The lines a difference is made of
const VALUE = /^(gstr9c\.(5R|7G|builder\.5A)|g9\.t5\..+|sales\.audit|typed\..+)$/;
const valued = (key) => VALUE.test(key) || /^(out\.|rcm\.|ann1\.income)/.test(key);
const find = (key, left, ...from) => {
  const r = C.trace({ key, left, hasTax: !VALUE.test(key), hasTaxable: valued(key) },
    from.map(([k, amount]) => ({ key: k, amount, hasTax: !VALUE.test(k), hasTaxable: valued(k), month: /\.(apr|dec|mar)$/.test(k), from: null })), 10, (k) => k === 'out.cr_nt');
  return r && [r.whole ? 'whole' : r.heads.join(''), r.atoms.map((a) => a.key).join('+')];
};
is('tax payable vs paid comes from 7J vs books', find('ann1.paid', v(0, -1000, -2000.5), ['itc.books', v(0, -1000, -2001)]), ['whole', 'itc.books']);
is('... from the RCM and the output tax added up', find('ann1.paid', v(0, 0, 50000), ['dto.year', v(0, 0, 60000)], ['rcm.year', v(-100000, 0, -10000)]), ['whole', 'dto.year+rcm.year']);
is('... cess from one line, CGST and SGST from another', find('gstr9c.9R', v(0, 0, -5000, -5000, 7000), ['ann1.income', v(200000, 0, 5000)], ['g9.4n9', v(0, 0, 0, 0, -7000)]), ['whole', 'ann1.income+g9.4n9']);
is('... one head only: the rest is still asked', find('g9.4n9', v(0, -3000, -9000), ['ann1.paid', v(0, -3000, -8000)]), ['i', 'ann1.paid']);
is('unreconciled turnover comes from a Table 4 row, the other way round', find('gstr9c.5R', v(-30000), ['out.b2c', v(30001)]), ['whole', 'out.b2c']);
is('a Table 5 row takes the P&L line’s value', find('g9.t5.5F', v(12000), ['gstr9c.builder.5A', v(12000)]), ['whole', 'gstr9c.builder.5A']);
is('... never one that carries tax', find('g9.t5.5H', v(100000), ['out.b2c', v(100000, 0, 9000)]), null);
is('a value under ₹100 is rounding, no cause', find('gstr9c.5R', v(50), ['out.b2c', v(-50)]), null);
is('two causes of the same amount are never matched with each other', find('out.b2b', v(50000, 0, 4500), ['rcm.year', v(50000, 0, 4500)]), null);
is('... nor 7J vs books with RCM', find('itc.books', v(0, 0, 4500), ['rcm.year', v(50000, 0, 4500)]), null);
is('near is not enough for sums to be added up', find('ann1.paid', v(0, 0, 90000), ['dto.year', v(0, 0, 60000)], ['itc.books', v(0, 0, 30009)]), null);
is('half of a CGST / SGST pair explains nothing', find('ann1.paid', v(0, 0, 5000, 9000), ['itc.books', v(0, 0, 5000, 300)]), null);

is('Table 9: SGST by the same amount as CGST is one difference', find('g9.t9.sgst', v(0, 0, 0, 7000), ['g9.t9.cgst', v(0, 0, 7000, 0)]), ['whole', 'g9.t9.cgst']);
is('... another amount is not', find('g9.t9.sgst', v(0, 0, 0, 7000), ['g9.t9.cgst', v(0, 0, 3000, 0)]), null);

// ---- What a remark closes
const L = (key, diff, text, more = {}) => ({
  key, step: 'gstr9', label: `Line ${key}`, a: diff, b: v(0), diff, direction: '', aLabel: '', bLabel: '', informational: false, requiresReason: true, stale: false,
  hasTax: !VALUE.test(key), hasTaxable: valued(key), open: !text, justification: text ? { text, diffAt: diff, by: 'T', at: 'x', ...(more.j ?? {}) } : null,
  ...(/^(out|dto|rcm|dti|ann1|itc\.books|g9\.(4n9|t5))/.test(key) ? { bvp: { problem: text ? null : 'pick', residual: diff, covered: false } } : {}), ...more,
});
const share = (lines, opts = {}) => { S.shareRemarks(lines, { tolerance: 10, check: () => null, tableText: () => '', ...opts }); return Object.fromEntries(lines.map((l) => [l.key, l])); };
const SUPPLY = v(200000, 0, 18000);
const RCM = v(20000, 1000);
const both = [v(220000, 1000, 18000), v(0, 1000, 18000), v(0, -1000, -18000)];
const chain = (rcm, supply) => share([L('rcm.year', RCM, rcm), L('out.b2c', SUPPLY, supply), L('ann1.income', both[0]), L('ann1.paid', both[1]), L('gstr9c.9R', both[2])]);
{
  const r = chain();
  is('no remark yet: two causes ask, the rest wait for them', Object.values(r).map((d) => [d.key, d.open]), [['rcm.year', true], ['out.b2c', true], ['ann1.income', false], ['ann1.paid', false], ['gstr9c.9R', false]]);
  is('... and say where', S.sharedText(r['ann1.income'].shared), 'The same difference as Line rcm.year and Line out.b2c. Answer it there once and this line closes by itself.');
  is('the cause says what it also answers', S.answersToo(Object.values(r), 'out.b2c').map((d) => d.key), ['ann1.income', 'ann1.paid', 'gstr9c.9R']);
}
{
  const r = chain('Freight, paid next year', 'Declared next year');
  is('both causes answered: every line down to GSTR-9C is closed', Object.values(r).some((d) => d.open || d.shared?.waits), false);
  is('... with both remarks', r['gstr9c.9R'].shared.sources.map((x) => x.text), ['Freight, paid next year', 'Declared next year']);
  is('... and nothing is written on them', r['gstr9c.9R'].justification, null);
}
{
  const r = share([L('out.b2c', SUPPLY, 'Declared next year', { j: { ready: true } }), L('gstr9c.5R', v(-200000)), L('g9.4n9', v(0, 0, 18000))]);
  is('the assistant’s words never reach GSTR-9C, down the chain too', [r['gstr9c.5R'].shared, r['gstr9c.5R'].open, r['g9.4n9'].open], [undefined, true, false]);
}
{
  const r = share([L('ann1.paid', v(0, -500), 'Paid twice'), L('g9.4n9', v(0, -500), 'My own words')]);
  is('a person’s own words stay', [r['g9.4n9'].justification.text, r['g9.4n9'].shared], ['My own words', undefined]);
}
{
  const r = share([L('ann1.paid', v(0, 0, 4000), 'Reversed'), L('itc.books', v(0, 0, 4000))], { check: () => 'pick' });
  is('ITC against the books is a cause: never closed from further down', [r['itc.books'].open, !!r['itc.books'].shared?.closes], [true, false]);
}
{
  const r = share([L('dti.mar', v(0, 1000, 2000), 'Reversed under Rule 43', { optional: true, j: { disposition: 'rev3b' } }), L('itc.books', v(0, -1000, -2000))], { check: () => 'does not fit' });
  is('ITC reversed in the GSTR-3B: 7J below the books by it is not asked again', [r['itc.books'].open, r['itc.books'].shared.sources[0].text], [false, 'Reversed under Rule 43']);
  const up = share([L('dti.mar', v(0, -1000), 'Reversed', { optional: true, j: { disposition: 'rev3b' } }), L('itc.books', v(0, 1000))], { check: () => 'does not fit' });
  is('... 7J above the books still stops', up['itc.books'].open, true);
}
{
  const r = share([L('typed.gstr9.table4.cr_nt.c', v(-450), 'Typed again after the party asked'), L('typed.gstr9.table4.cr_nt.t', v(-5000)), L('typed.gstr9.table4.b2b.t', v(900))]);
  is('figures typed over on one row have one reason', [r['typed.gstr9.table4.cr_nt.t'].open, r['typed.gstr9.table4.b2b.t'].open], [false, true]);
}
{
  const own = L('ann1.paid', v(0, -3000, 18000), 'IGST of last year', { open: true, j: { disposition: 'paid_more' } });
  own.bvp.problem = 'The books show more CGST';
  const r = share([L('out.b2c', SUPPLY, 'Declared next year'), own], { check: (d) => (d.bvp.residual.c > 10 ? 'The books show more CGST' : null) });
  is('a remark for the rest closes a line whose other heads are explained elsewhere', [r['ann1.paid'].open, r['ann1.paid'].bvp.residual.c, r['ann1.paid'].shared.heads], [false, 0, 'CGST, SGST']);
}
is('a remark on several amounts is offered where it names this one', S.sameAmountRemarks([L('sales.audit', v(9000000), 'Rs. 1,25,000 is scrap sold as exempt, the rest is stock')], L('g9.t5.5F', v(125000)), 10).map((o) => [o.key, o.names, o.disposition]), [['sales.audit', true, undefined]]);

// ---- Through the engine: a B2C supply left out of the returns, paid by DRC-03
{
  const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
  const d = D.emptyDocs();
  d.portal.gstr9.table4.b2c = v(100000, 0, 9000);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d.sales.partA = [{ id: 'a', ledger: 'Shop', taxable: 160000, rate: 18, igst: 0, cgst: 14400, sgst: 14400, cess: 0, category: 'b2c', supplyType: 'intra' }];
  const w0 = E.computeWorkings(d, ctx);
  const ask = (w) => w.diffs.filter((x) => x.open && x.key !== 'pay.balance').map((x) => x.key);
  const wait = (w) => w.diffs.filter((x) => x.shared?.waits && x.key !== 'g9.t9.sgst').map((x) => x.key);
  is('the row asks; what only shows it again does not', [ask(w0).includes('out.b2c'), ask(w0).includes('ann1.income'), wait(w0).includes('gstr9c.5R')], [true, false, true]);
  is('Table 9 CGST asks, SGST by the same amount waits for it', [ask(w0).includes('g9.t9.cgst'), w0.diffs.find((x) => x.key === 'g9.t9.sgst').shared?.sources.map((x) => x.key)], [true, ['g9.t9.cgst']]);
  is('... in words', E.diffStatus(w0.diffs.find((x) => x.key === 'gstr9c.5R'), 10).label, 'Asked once, at its source');
  d.justifications.lines['out.b2c'] = { text: 'Left out of GSTR-1, paid through DRC-03', disposition: 'drc03', diffAt: w0.diffs.find((x) => x.key === 'out.b2c').diff, by: 'T', at: 'x' };
  const w = E.computeWorkings(d, ctx);
  is('one remark: none of them waits or asks', w.diffs.filter((x) => wait(w0).includes(x.key) && (x.open || x.shared?.waits)).map((x) => x.key), []);
  is('... GSTR-9C Table 6 reads it', w.gstr9c.sharedReasons.t6Reasons, 'Left out of GSTR-1, paid through DRC-03');
  is('... and the DRC-03 is counted once', w.payables.drc03Lines.map((x) => [x.key, x.tax.c]), [['out.b2c', 5400]]);
}
console.log(failed ? `${failed} check(s) failed` : 'verify-gstr9-cause-trace: all checks passed');
process.exit(failed ? 1 : 0);

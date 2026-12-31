#!/usr/bin/env node
// GSTR-9: a genuine reason saves, an unexplained difference still does not (Kunal, 25 Dec 2026; §35 of
// docs/GSTR9_9C_WORKINGS.md). The case: 4N vs Table 9 of a client whose Table 10 tax (37,042 a head) Table 14 pays,
// and whose October 2025 GSTR-3B paid IGST 3,864 of FY 2024-25.
//
//   node scripts/verify-gstr9-reason-saves.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
const B = await load('src/lib/gstr9/bvpRule.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = c) => ({ t, i, c, s, x: 0 });
const near = (n) => Math.round(n * 100) / 100;
const ctx = { clientName: 'CLIENT', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26' };
const by = { by: 'T', at: '2026-12-25T10:00:00Z' };

// ---- 4N vs Table 9 with the client's own figures
const base = () => {
  const d = D.emptyDocs();
  const p = d.portal.gstr9;
  p.table4.b2b = v(81466090.88, 69154.02, 7297399.52);
  p.table4.b2c = v(1035463.16, 0, 93191.71);
  p.table4.cr_nt = v(191982, 0, 8147.38);
  p.table9.igst = { ...p.table9.igst, payable: 73018, cash: 73018 };
  p.table9.cgst = { ...p.table9.cgst, payable: 7382444, cash: 7382444 };
  p.table9.sgst = { ...p.table9.sgst, payable: 7382444, cash: 7382444 };
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-24T11:21:57Z', arn: null, filedDate: null };
  d.sales.partA = [
    { id: 'i', ledger: 'Sales IGST', taxable: 384189, rate: 18, igst: 69154.02, cgst: 0, sgst: 0, cess: 0, category: 'b2b', supplyType: 'inter' },
    { id: 'l', ledger: 'Sales local', taxable: 81081901.88, rate: 18, igst: 0, cgst: 7297399.52, sgst: 7297399.52, cess: 0, category: 'b2b', supplyType: 'intra' },
    { id: 'c', ledger: 'Sales B2C', taxable: 1447045.16, rate: 18, igst: 0, cgst: 130234.06, sgst: 130234.06, cess: 0, category: 'b2c', supplyType: 'intra' },
  ];
  d.gstr9.t10 = v(411582, 0, 37042);
  d.gstr9.t14 = { ...d.gstr9.t14, cgst: { payable: 37042, paid: 37042 }, sgst: { payable: 37042, paid: 37042 } };
  return d;
};
const n9 = (d) => E.computeWorkings(d, ctx).diffs.find((x) => x.key === 'g9.4n9');
const TEXT = 'IGST of 3864 adjustment of FY 24-25 paid through GSTR-3B of Oct-25.';
const reason = (d, line) => { d.justifications.lines['g9.4n9'] = { text: TEXT, diffAt: v(0, -3863.98), ...by, ...line }; return d; };
{
  const l = n9(base());
  is('Table 10 tax that Table 14 pays is not asked of Table 9', [near(l.diff.i), Math.abs(l.diff.c) <= 10, Math.abs(l.diff.s) <= 10], [-3863.98, true, true]);
  is('IGST still needs its reason, asked once on Annexure-1', [l.open || !!l.shared?.waits, l.requiresReason], [true, true]);
  is('the remark alone does not close it', n9(reason(base(), {})).open, true);
  is('Previous FY tax paid this year closes it', n9(reason(base(), { disposition: 'prev_fy' })).bvp.problem, null);
  is('... and the line is closed', n9(reason(base(), { disposition: 'prev_fy' })).open, false);
  is('it must name the GSTR-3B', n9(reason(base(), { disposition: 'prev_fy', text: 'Last year adjustment' })).open, true);
  is('Value only is refused', /compares tax only/.test(n9(reason(base(), { disposition: 'value_only' })).bvp.problem), true);
  is('Table 10 cannot cover the IGST paid above', n9(reason(base(), { disposition: 't10' })).open, true);
  const short = base();
  short.portal.gstr9.table9.cgst.payable -= 5000;
  const s = n9(reason(short, { disposition: 'prev_fy' }));
  is('a real CGST shortfall is not waved through on the IGST remark', [s.open, /CGST/.test(s.bvp.problem)], [true, true]);
  const t14nil = base();
  t14nil.gstr9.t14.cgst = { payable: 0, paid: 0 };
  is('Table 14 not typed yet: Table 9 ties without Table 10', Math.abs(n9(t14nil).diff.c) <= 10, true);
  const in3b = base();
  in3b.portal.gstr9.table9.cgst.payable += 37042;
  is('tax of a Table 10 supply this FY\'s GSTR-3B did pay still ties', Math.abs(n9(in3b).diff.c) <= 10, true);
}
{
  const z = { i: 0, c: 0, s: 0, x: 0 };
  const f = (rest, net, t14) => B.t10TaxInTable9({ ...z, i: rest }, { ...z, i: net }, { ...z, i: t14 }, 10).i;
  is('Table 11: tax was in Table 9, reduced next FY', f(0, -147637.8, 0), 0);
  is('neither ties: an untyped Table 14 keeps Table 10 in', f(500, 300, 0), 300);
  is('neither ties: what Table 14 pays stays out', f(500, 300, 300), 0);
}

// ---- One head, two matters of opposite direction
const chk = (key, split, diff, extra = {}) => B.bvpProblem({ key, disposition: undefined, split, text: 'IGST of FY 2024-25 paid in GSTR-3B of Oct 2025; RCM by DRC-03', diff, hasTax: true, hasTaxable: false, tol: 10, t10: 0, t11: 0, rowsTogether: 0, ...extra });
const two = [{ disposition: 'prev_fy', amount: v(0, 3863.98) }, { disposition: 'drc03', amount: v(0, -937.99, 251.18) }];
is('Annexure-1 paid: 3,864 of last year less RCM 938 closes', chk('ann1.paid', two, v(0, -2925.99, 251.18)), null);
{
  const drc = B.partDiffs({ split: two }, v(0, -2925.99, 251.18)).find((p) => p.disposition === 'drc03').diff;
  is('Payables carries the RCM still due on both heads', [B.drc03Owed('ann1.paid', drc).i, B.drc03Owed('ann1.paid', drc).c], [937.99, 251.18]);
}
is('parts short of the difference refused', chk('ann1.paid', [two[0], { disposition: 'drc03', amount: v(0, 0, 251.18) }], v(0, -2925.99, 251.18)) !== null, true);
{
  const t10v = v(411582, 0, 37042);
  const forced = [{ disposition: 'drc03', amount: v(0, 937.99, 251.18) }, { disposition: 't10', amount: v(0, 1988, 37036.2) }];
  is('IGST the return paid above the books cannot sit on Table 10', /Table 10 does not explain/.test(chk('ann1.paid', forced, v(0, -2925.99, 37287.38), { t10: 411582, t10v })), true);
}
{
  // RCM of December (1,21,000) paid in March, March's own 5,000 still unpaid: March shows −1,16,000.
  const mar = [{ disposition: 'timing', amount: v(121000, 0, 3025) }, { disposition: 'drc03', amount: v(-5000, 0, -450) }];
  const x = { hasTaxable: true, yearDiff: v(5000, 0, 450) };
  is('RCM month: paid late, less one bill unpaid', chk('rcm.mar', mar, v(-116000, 0, -2575), x), null);
  is('... refused while the year is short of more', chk('rcm.mar', mar, v(-116000, 0, -2575), { ...x, yearDiff: v(9000, 0, 810) }) !== null, true);
}

// ---- Which reasons are offered
const offered = (key) => B.bvpDispositionsFor(key).map((o) => o.key);
is('the year\'s tax lines do not offer Value only', ['g9.4n9', 'ann1.paid'].some((k) => offered(k).includes('value_only')), false);
is('... nor Another row', ['g9.4n9', 'ann1.paid'].some((k) => offered(k).includes('wrong_row')), false);
is('Table 4 / 5 rows still do', ['out.b2b', 'g9.t5.5D', 'ann1.income'].every((k) => offered(k).includes('wrong_row') && offered(k).includes('value_only')), true);
is('earlier FY tax offered on the year\'s tax lines', ['g9.4n9', 'ann1.paid', 'rcm.annual'].every((k) => offered(k).includes('prev_fy')), true);
is('... not on ITC lines', offered('dti.oct').includes('prev_fy') || offered('itc.books').includes('prev_fy'), false);

// ---- "Another row" beside a row closed for a reason of its own
{
  const d = D.emptyDocs();
  d.portal.gstr9.table4.b2b = v(500000, 0, 45000);
  d.portal.gstr9.table4.b2c = v(110000, 0, 9900);
  d.portal.gstr9.table5.nil = 536561;
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-24T11:21:57Z', arn: null, filedDate: null };
  d.sales.partA = [
    { id: 'b', ledger: 'B2B', taxable: 510000, rate: 18, igst: 0, cgst: 45900, sgst: 45900, cess: 0, category: 'b2b', supplyType: 'intra' },
    { id: 'c', ledger: 'B2C', taxable: 150000, rate: 18, igst: 0, cgst: 13500, sgst: 13500, cess: 0, category: 'b2c', supplyType: 'intra' },
  ];
  d.sales.partB = [{ id: 'x', ledger: 'Exempt sale', amount: 536561, nature: 'exempt' }, { id: 'n', ledger: 'Interest', amount: 80000, nature: 'non_gst' }];
  d.gstr9.t10 = v(50000, 0, 4500);
  const line = (key, diffAt, more) => { d.justifications.lines[key] = { text: 'Why', diffAt, ...by, ...more }; };
  const row = (key) => E.computeWorkings(d, ctx).diffs.find((x) => x.key === key);
  // 10,000 filed as B2C is B2B; B2C is also short by 50,000 declared next FY: 40,000 on the row.
  line('out.b2b', v(10000, 0, 900), { disposition: 'wrong_row' });
  is('B2B filed as B2C: open while the other 50,000 has no reason', row('out.b2b').open, true);
  line('out.b2c', v(40000, 0, 3600), { split: [{ disposition: 't10', amount: v(50000, 0, 4500) }, { disposition: 'wrong_row', amount: v(-10000, 0, -900) }] });
  is('... closes once that has its own', [row('out.b2b').bvp.problem, row('out.b2c').bvp.problem], [null, null]);
  line('g9.t5.5D', v(536561), { disposition: 'wrong_row' });
  line('g9.t5.5E', v(-536561), { disposition: 'wrong_row' });
  // Since 31 Dec 2026 (§66) a move whose two sides cancel to the rupee closes by itself; the row beside it still asks.
  is('exempt filed as nil rated: the pair closes, 5F still asks', [row('g9.t5.5D').open, row('g9.t5.5E').open, row('g9.t5.5F').open], [false, false, true]);
  line('g9.t5.5F', v(80000), { disposition: 'value_only' });
  is('... closes once 5F is closed as value only', [row('g9.t5.5D').open, row('g9.t5.5E').open], [false, false]);
  d.portal.gstr9.table5.nil = 500000;
  line('g9.t5.5E', v(-500000), { disposition: 'wrong_row' });
  is('a move that does not net off stays open', row('g9.t5.5E').open, true);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

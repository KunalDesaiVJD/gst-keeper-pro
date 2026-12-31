#!/usr/bin/env node
// Checks for the GSTR-9/9C audit fixes of 24 Oct 2026 (docs/GSTR9_9C_WORKINGS.md
// §6 positions 8, 10, 21–33), on small hand-made workings. Needs no client data:
//
//   node scripts/verify-gstr9-audit-fixes.mjs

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
const PP = await load('src/lib/gstr9/portalParser.ts');
const PY = await load('src/lib/gstr9/payables.ts');
const AP = await load('src/lib/gstr9/applicability.ts');
const ctx = { clientName: 'Test', gstin: '27AAAAA0000A1Z5', financialYear: '2024-25', noItcBuilder: false };

let failed = 0;
const same = (what, got, want) => eq(`${what} (${got})`, got === want ? 1 : 0, 1);
const eq = (label, got, want) => {
  const ok = Math.abs(got - want) < 0.005;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const sale = (id, category, taxable, cgst) => ({ id, ledger: id, category, supplyType: 'intra', rate: 18, taxable, igst: 0, cgst, sgst: null, cess: 0 });
const out = (w, key) => w.outward.rows.find((r) => r.key === key).books;

// 4F, 4G1 and 4J buckets; an advance adjusted nets 4F and is not a credit note.
{
  const d = D.emptyDocs();
  d.sales.partA.push(sale('adv', 'at', 500, 45), sale('adv-adj', 'at', -100, -9), sale('eco', 'ecom', 200, 18), sale('dn', 'dr_nt', 50, 4.5), sale('ret', 'b2b', -30, -2.7));
  d.gstr9.t4BooksExtra.at = { t: 10, i: 0, c: 1, s: 1, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('4F value (ledgers net of adjusted + extras)', out(w, 'at').t, 410);
  eq('4F CGST', out(w, 'at').c, 37);
  eq('4G1 value', out(w, 'ecom').t, 200);
  eq('4J value', out(w, 'dr_nt').t, 50);
  eq('4I value (only the B2B return)', out(w, 'cr_nt').t, 30);
  eq('advance adjusted is not a return', w.sales.rows['adv-adj'].isReturn ? 1 : 0, 0);
  eq('books total = Part A + extras', w.outward.booksTotal.t, w.sales.partA.t + 10);
}

// A bucket a saved doc does not know is B2B, not a crash.
{
  const d = D.emptyDocs();
  d.sales.partA.push({ ...sale('old', undefined, 100, 9) });
  const w = E.computeWorkings(d, ctx);
  eq('unknown bucket → 4B', out(w, 'b2b').t, 100);
}

// 7E: 4B(1) less 7A2 / 7C / 7D, never below nil.
{
  const d = D.emptyDocs();
  d.portal.months.apr.itc4b1 = { i: 1000, c: 100, s: 100, x: 0 };
  d.gstr9.t7.r42 = { i: 400, c: 150, s: null, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('7E IGST', w.g9.t7.E.i, 600);
  eq('7E CGST (floored)', w.g9.t7.E.c, 0);
  eq('7I IGST (no double count)', w.g9.t7I.i, 1000);
  eq('7E as filed', w.g9.t7EAsFiled.i, 1000);
}

// 6E capital goods, 8G = 8H + 8H1. The ledgers hold the whole year's imports, so the 50 claimed next year is 8H1, not 6E (§77).
{
  const d = D.emptyDocs();
  const row = (id, section) => ({ id, section, ledger: id, supplyType: 'inter', rate: 18, taxable: 1000, igst: 180, cgst: 0, sgst: null, cess: 0, head: 'imported_goods' });
  d.purchases.rows.push(row('goods', 'purchase'), row('machine', 'capital_goods'));
  d.gstr9.t8H1 = { i: 50, c: 0, s: null, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('6E inputs IGST', w.g9.t6.E_ip.i, 130);
  eq('6E capital goods IGST', w.g9.t6.E_cg.i, 180);
  eq('6B capital goods IGST', w.g9.t6.B_cg.i, 0);
  eq('8H IGST', w.g9.t8.H.i, 310);
  eq('8G IGST', w.g9.t8.G.i, 360);
  eq('8I IGST', w.g9.t8.I.i, 0);
  eq('8K IGST', w.g9.t8.K.i, 0);
}

// 5C1 is cross-checked against the portal's Table 5.
{
  const d = D.emptyDocs();
  d.sales.partB.push({ id: 'b', ledger: 'ECO sales', nature: 'ecom_95', amount: 300 });
  d.portal.gstr9Meta.source = 'upload';
  d.portal.gstr9.table5.ecom_14 = 250;
  const w = E.computeWorkings(d, ctx);
  const line = w.diffs.find((x) => x.key === 'g9.t5.5C1');
  eq('5C1 line difference', line ? line.diff.t : NaN, 50);
}

// 9C 9Q is the tax payable in GSTR-9 Table 9 (the form's instruction; until 26 Dec 2026 the tax paid).
{
  const d = D.emptyDocs();
  d.portal.gstr9Meta.source = 'upload';
  d.portal.gstr9.table9.cgst = { payable: 1000, cash: 300, itcI: 0, itcC: 500, itcS: 0, itcX: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('9Q CGST = Table 9 tax payable', w.gstr9c.t9.Q.c, 1000);
}

// RCM: No ITC stays in the liability, out of ITC; 6C/6D split by inputs / capital goods / services.
{
  const d = D.emptyDocs();
  const months = (taxable) => Object.fromEntries(['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'].map((m, k) => [m, { taxable: k === 0 ? taxable : 0 }]));
  d.rcm.categories.push(
    { id: 'svc', name: 'Legal', rate: 18, supplyType: 'intra', itcTable: '6C', months: months(1000) },
    { id: 'gds', name: 'Cashew', rate: 5, supplyType: 'intra', itcTable: '6C', itcType: 'ip', months: months(2000) },
    { id: 'cg', name: 'Machine', rate: 18, supplyType: 'intra', itcTable: '6D', itcType: 'cg', months: months(500) },
    { id: 'blk', name: 'Motor car rent', rate: 18, supplyType: 'intra', itcTable: 'none', months: months(100) },
  );
  const w = E.computeWorkings(d, ctx);
  eq('6C inputs CGST', w.g9.t6.C_ip.c, 50);
  eq('6C input services CGST', w.g9.t6.C_is.c, 90);
  eq('6D capital goods CGST', w.g9.t6.D_cg.c, 45);
  eq('RCM liability (Part B) CGST incl. no-ITC', w.rcm.partB.c, 194);
  eq('RCM ITC in P&L net ITC CGST', w.purchases.rcmCredit.c, 185);
  eq('RCM ITC in D&T CGST', w.dti.rcmBooks.c, 185);
  eq('9C 14P CGST', w.c14.rows.P.c, 185);
  eq('Annexure-1 D (tax paid) CGST', w.ann1.D.c, 194);
}

// QRMP: a quarter's 3B is compared with three months of books.
{
  const d = D.emptyDocs();
  ['apr', 'may', 'jun'].forEach((m) => { d.duties_output.months[m].sales = { i: 0, c: 100, s: null, x: 0 }; });
  d.portal.months.jun.outTax = { i: 0, c: 300, s: 300, x: 0 };
  d.portal.monthMeta.jun = { source: 'as_filed_3b' };
  const w = E.computeWorkings(d, { ...ctx, quarterly: true });
  const line = w.diffs.find((x) => x.key === 'dto.jun');
  eq('quarter line difference', line ? line.diff.c : NaN, 0);
  eq('no "not fetched" line for Apr/May', w.diffs.some((x) => x.key === 'dto.no3b') ? 1 : 0, 0);
  eq('Jun row difference', w.dto.months.jun.diff.c, 0);
  const wm = E.computeWorkings(d, ctx);
  eq('monthly client: Apr/May not fetched', wm.diffs.some((x) => x.key === 'dto.no3b') ? 1 : 0, 1);
}

// QRMP by the scheme then in force (17 Dec 2026): a client Regular from 10 Apr 2026 filed FY 2025-26 quarterly.
{
  const Q = await load('src/lib/gstr9/qrmpQuarters.ts');
  const hist = [{ old_scheme: 'IFF', new_scheme: 'Regular', effective_from_date: '2026-04-10' }];
  eq('left QRMP after the year: 4 quarters', Q.qrmpQuarterEnds('2025-26', 'Regular', hist).length, 4);
  eq('the next FY: monthly', Q.qrmpQuarterEnds('2026-27', 'Regular', hist).length, 0);
  eq('joined QRMP from Oct: 2 quarters', Q.qrmpQuarterEnds('2025-26', 'IFF', [{ old_scheme: 'Regular', new_scheme: 'IFF', effective_from_date: '2025-10-01' }]).length, 2);
  eq('no history: today\'s type', Q.qrmpQuarterEnds('2025-26', 'IFF', []).length, 4);
  // Books spread monthly, 3B paid per quarter: each quarter ties within the tolerance, so no reason is asked.
  const d = D.emptyDocs();
  d.settings.tolerance = 10;
  ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'].forEach((m) => { d.duties_output.months[m].sales = { i: 0, c: 2381.4, s: null, x: 0 }; });
  d.duties_output.months.mar.sales = { i: 0, c: 2381, s: null, x: 0 };
  ['jun', 'sep', 'dec', 'mar'].forEach((m) => { d.portal.months[m].outTax = { i: 0, c: 7144.2, s: 7144.2, x: 0 }; d.portal.monthMeta[m] = { source: 'as_filed_3b' }; });
  const c25 = { ...ctx, financialYear: '2025-26' };
  const wq = E.computeWorkings(d, { ...c25, quarterly: true, quarterlyEnds: Q.qrmpQuarterEnds('2025-26', 'Regular', hist) });
  eq('quarter lines: none open', wq.diffs.filter((x) => x.key.startsWith('dto.') && x.key !== 'dto.pl' && x.open).length, 0);
  eq('Jan–Mar off by 0.40 only', wq.diffs.find((x) => x.key === 'dto.mar').diff.c, -0.4);
  const wr = E.computeWorkings(d, { ...c25, quarterlyEnds: [], yearTotalLegacy: true });
  eq('read as monthly: quarter months open', wr.diffs.filter((x) => /^dto\.(jun|sep|dec|mar)$/.test(x.key) && x.open).length, 4);
}

// QRMP by the portal's own filing record (25 Dec 2026): the client master says Regular, the portal shows Apr and May unfiled.
{
  const Q = await load('src/lib/gstr9/qrmpQuarters.ts');
  const st = (o) => Object.entries(o).map(([period, status]) => ({ period, status }));
  const q1 = { '04/2025': 'NF', '05/2025': 'NF', '06/2025': 'Filed' };
  const n = (o, reg) => Q.portalQuarterEnds('2025-26', st(o), reg).join();
  same('Apr, May not filed and Jun filed: quarterly', n(q1, '2017-07-01'), 'jun');
  same('Jan–Mar of the FY reads the next year', n({ '01/2026': 'NF', '02/2026': 'NF', '03/2026': 'Filed' }), 'mar');
  same('a month never pulled proves nothing', n({ '05/2025': 'NF', '06/2025': 'Filed' }), '');
  same('a failed pull proves nothing', n({ ...q1, '04/2025': 'PULL FAILED: timeout' }), '');
  same('a month filed: monthly', n({ ...q1, '05/2025': 'Filed' }), '');
  same('the quarter not filed yet', n({ ...q1, '06/2025': 'NF' }), '');
  same('registered in the last month of the quarter: no proof', n(q1, '2025-06-24'), '');
  same('registered in its second month: May had to be filed first', n(q1, '2025-05-10'), 'jun');
  same('Apr is covered by Jun', Q.coveredByQuarter(['jun'], 'apr'), 'jun');
  same('Jun is its own', Q.coveredByQuarter(['jun'], 'jun'), null);
  same('Jul is not covered', Q.coveredByQuarter(['jun'], 'jul'), null);
  eq('verified before the rule: kept', Q.portalQuartersLegacyFor({ status: 'in_progress', verified_at: '2026-12-24T11:00:00Z' }) ? 1 : 0, 1);
  eq('open working: new rule', Q.portalQuartersLegacyFor({ status: 'in_progress', verified_at: null }) ? 1 : 0, 0);
  // RCM of a quarterly 3B: the quarter's three months of books against its 3.1(d).
  const d = D.emptyDocs();
  d.rcm.categories = [{ id: 'f', name: 'Freight', rate: 5, supplyType: 'intra', itcTable: '6C', months: { apr: { taxable: 1000 }, may: { taxable: 2000 }, jun: { taxable: 3000 }, jul: { taxable: 500 } } }];
  d.portal.months.jun.rcm = { t: 6000, i: 0, c: 150, s: 150, x: 0 };
  d.portal.monthMeta.jun = { source: 'as_filed_3b' };
  const c25 = { ...ctx, financialYear: '2025-26', quarterlyEnds: ['jun'] };
  const w = E.computeWorkings(d, c25);
  same('RCM lines: the quarter and July only', w.diffs.filter((x) => /^rcm\./.test(x.key)).map((x) => x.key).join(), 'rcm.jun,rcm.jul,rcm.year');
  eq('RCM quarter ties', w.diffs.find((x) => x.key === 'rcm.jun').diff.t, 0);
  eq('RCM Apr shows no difference', w.rcm.diffMonths.apr.t, 0);
  eq('RCM months still add up to the year', Object.values(w.rcm.diffMonths).reduce((s, v) => s + v.t, 0), w.rcm.diff.t);
  eq('verified earlier: RCM month by month', E.computeWorkings(d, { ...c25, rcmMonthwise: true }).diffs.filter((x) => /^rcm\./.test(x.key) && x.key !== 'rcm.year').length, 4);
}

// 8G typed from the bills of entry: what was paid and not availed lapses in 8J.
{
  const d = D.emptyDocs();
  d.purchases.rows.push({ id: 'g', section: 'purchase', ledger: 'Import', supplyType: 'inter', rate: 18, taxable: 1000, igst: 180, cgst: 0, sgst: null, cess: 0, head: 'imported_goods' });
  d.gstr9.t8G = { i: 200, c: 0, s: null, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('8G typed', w.g9.t8.G.i, 200);
  eq('8J not availed', w.g9.t8.J.i, 20);
}

// 9C 9K2 takes the 4G1 ledgers.
{
  const d = D.emptyDocs();
  d.sales.partA.push(sale('eco', 'ecom', 1000, 90), sale('b', 'b2b', 500, 45));
  const w = E.computeWorkings(d, ctx);
  eq('9K2 value', w.gstr9c.t9.rows.K2.t, 1000);
  eq('9E (18%) value', w.gstr9c.t9.rows.E.t, 500);
}

// Round 2. GSTR-3B 4(D): from July 2022 4D(1) is ITC reclaimed, not ineligible.
{
  const summary = { sup_details: {}, itc_elg: { itc_avl: [], itc_rev: [], itc_inelg: [
    { ty: 'RUL', iamt: 0, camt: 70, samt: 70, csamt: 0 },
    { ty: 'OTH', iamt: 0, camt: 30, samt: 30, csamt: 0 },
  ] } };
  eq('4D from 07/2022 = 4D(2) only', PP.parseGstr3bSummary(summary, '04/2024').itc4d.c, 30);
  eq('4D before 07/2022 = all of 4D', PP.parseGstr3bSummary(summary, '04/2022').itc4d.c, 100);
}

// Table 9: once the portal's Table 9 is in, a nil head stays nil (not 4N).
{
  const d = D.emptyDocs();
  d.sales.partA.push({ id: 'x', ledger: 'x', category: 'b2b', supplyType: 'inter', rate: 18, taxable: 1000, igst: 180, cgst: 0, sgst: null, cess: 0 });
  d.portal.gstr9Meta = { source: 'gstr9_pull' };
  d.portal.gstr9.table9.cgst = { payable: 50, cash: 50, itcI: 0, itcC: 0, itcS: 0, itcX: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('9A payable from the portal (nil)', w.g9.t9.igst.payable, 0);
  eq('9A source is the portal', w.g9.t9.igst.payableSource === 'portal' ? 1 : 0, 1);
  const d2 = D.emptyDocs();
  d2.portal.gstr9.table4.b2b = { t: 1000, i: 180, c: 0, s: 0, x: 0 };
  eq('no portal Table 9: 4N', E.computeWorkings(d2, ctx).g9.t9.igst.payable, 180);
}

// Set-offs through GSTR-3B: only tables that carry tax.
{
  eq('no 4(D) set-off', PY.GSTR3B_TABLES.input.includes('4(D)') ? 1 : 0, 0);
  eq('no 3.1(c) set-off', PY.GSTR3B_TABLES.output.includes('3.1(c)') ? 1 : 0, 0);
}

// 8C = Table 13 (not 13 − 12); typed 8C wins.
{
  const d = D.emptyDocs();
  d.gstr9.t13 = { i: 300, c: 0, s: null, x: 0 };
  d.gstr9.t12 = { i: 100, c: 0, s: null, x: 0 };
  eq('8C = Table 13', E.computeWorkings(d, ctx).g9.t8.C.i, 300);
  d.gstr9.t8C = { i: 250, c: 0, s: null, x: 0 };
  eq('8C typed', E.computeWorkings(d, ctx).g9.t8.C.i, 250);
}

// Table 15 refund rows carry interest etc. into the form export.
{
  const d = D.emptyDocs();
  d.gstr9.t15.refundClaimed = { i: 10, c: 0, s: 0, x: 0, interest: 5, penalty: 0, lateFee: 2, others: 1 };
  const FT = await load('src/lib/gstr9/export/formTables.ts');
  const t = FT.gstr9FormTables ? FT.gstr9FormTables(E.computeWorkings(d, ctx)) : null;
  const row = t && t.find((x) => x.no === '15').rows.find((r) => r.code === 'A');
  eq('15A interest exported', row ? row.cells[4] : NaN, 5);
  eq('15A late fee + others exported', row ? row.cells[6] : NaN, 3);
}

// Applicability by the scheme in force during the year.
{
  const base = { financialYear: '2024-25', registrationType: 'Regular', turnover: 3e7, gstr9OptIn: false, gstr9cOptIn: false };
  const toComp = [{ old_scheme: 'Regular', new_scheme: 'Composition', effective_from_date: '2025-04-01' }];
  eq('Regular in the year, Composition today: files', AP.applicability({ ...base, registrationType: 'Composition', schemeHistory: toComp }).file9 ? 1 : 0, 1);
  eq('FY 2025-26 under Composition: not applicable', AP.applicability({ ...base, financialYear: '2025-26', registrationType: 'Composition', schemeHistory: toComp }).gstr9 === 'not_applicable' ? 1 : 0, 1);
  const toReg = [{ old_scheme: 'Composition', new_scheme: 'Regular', effective_from_date: '2024-10-01' }];
  const a = AP.applicability({ ...base, schemeHistory: toReg });
  eq('left composition mid-year: files', a.file9 ? 1 : 0, 1);
  eq('part year noted', /from 01\/10\/2024/.test(a.partYear || '') ? 1 : 0, 1);
  eq('no history: today\'s type', AP.applicability({ ...base, registrationType: 'Composition' }).gstr9 === 'not_applicable' ? 1 : 0, 1);
}

// 8C below nil needs a reason.
{
  const d = D.emptyDocs();
  d.gstr9.t13 = { i: -100, c: 0, s: null, x: 0 };
  const w = E.computeWorkings(d, ctx);
  const line = w.diffs.find((x) => x.key === 'g9.8C');
  eq('8C negative line', line ? line.diff.i : NaN, -100);
  eq('8C line needs a reason', line && line.requiresReason ? 1 : 0, 1);
  eq('no 8C line when nil', E.computeWorkings(D.emptyDocs(), ctx).diffs.some((x) => x.key === 'g9.8C') ? 1 : 0, 0);
}

// Table 12 is typed (7 Dec 2026): a gap of 7J over the books is not a next-year reversal by itself.
// Untyped Table 12 is nil and the gap goes to Annexure-3 row 3 (DRC-03); a typed Table 12 takes its
// part off that row, so the same ITC is never in both. A working locked before the change keeps the
// old rule (Table 12 = MAX(7J − books, 0), row 3 = Table 12).
{
  const d = D.emptyDocs();
  d.portal.gstr9.t6A = { i: 0, c: 1089.38, s: 1089.38, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('gap 7J − books', w.itc.t12Suggested.c, 1089.38);
  eq('Table 12 untyped = nil', w.g9.t12.c, 0);
  eq('Table 12 source not_typed', w.g9.t12Source === 'not_typed' ? 1 : 0, 1);
  eq('gap not reversed → DRC-03 row 3', w.ann3.excessItcSuggested.c, 1089.38);
  d.gstr9.t12 = { i: 0, c: 400, s: 400, x: 0 };
  const w2 = E.computeWorkings(d, ctx);
  eq('Table 12 typed', w2.g9.t12.c, 400);
  eq('row 3 = gap − Table 12', w2.ann3.excessItcSuggested.c, 689.38);
  d.gstr9.t12 = { i: 0, c: 2000, s: 2000, x: 0 };
  eq('row 3 never below nil', E.computeWorkings(d, ctx).ann3.excessItcSuggested.c, 0);
  d.gstr9.t12 = null;
  const wl = E.computeWorkings(d, { ...ctx, t12Legacy: true });
  eq('legacy: Table 12 computed', wl.g9.t12.c, 1089.38);
  eq('legacy: row 3 = Table 12', wl.ann3.excessItcSuggested.c, 1089.38);
  const T = await load('src/lib/gstr9/t12Rule.ts');
  eq('locked before the change: legacy', T.t12LegacyFor({ status: 'locked', locked_at: '2026-12-01T10:00:00Z' }) ? 1 : 0, 1);
  eq('locked after the change: typed rule', T.t12LegacyFor({ status: 'locked', locked_at: '2026-12-08T10:00:00Z' }) ? 1 : 0, 0);
  eq('in progress: typed rule', T.t12LegacyFor({ status: 'in_progress', locked_at: null }) ? 1 : 0, 0);
}

// Table 8B (9 Dec 2026): FY 2024-25 on, 6(B) alone (Notification 13/2025-CT; 6(H) reclaims stay out).
// Figures of the case Kunal raised (FY 2025-26): 4A 58,340.06 / 96,982.11, reclaims 1,567.51 / 36,945;
// the portal's 8B is 56,772.55 / 60,037.11 and 8D 6,385.96 / 229.91.
{
  const d = D.emptyDocs();
  d.portal.months.apr.itc4aTotal = { i: 58340.06, c: 96982.11, s: null, x: 0 };
  d.portal.gstr9.t8A = { i: 63158.51, c: 60267.02, s: null, x: 0 };
  d.duties_input.months.apr.suspReclaim = { i: 0, c: 35100, s: null, x: 0 };
  d.duties_input.months.feb.suspReclaim = { i: 0, c: 1845, s: null, x: 0 };
  d.duties_input.months.jul.suspReclaim = { i: 858.51, c: 0, s: null, x: 0 };
  d.duties_input.months.dec.suspReclaim = { i: 306, c: 0, s: null, x: 0 };
  d.duties_input.months.jan.suspReclaim = { i: 403, c: 0, s: null, x: 0 };
  const g = E.computeWorkings(d, { ...ctx, financialYear: '2025-26' }).g9;
  eq('6H IGST = reclaims', g.t6.H.i, 1567.51);
  eq('6H CGST = reclaims', g.t6.H.c, 36945);
  eq('8B IGST = 6(B) alone, as the portal', g.t8.B.i, 56772.55);
  eq('8B CGST = 6(B) alone, as the portal', g.t8.B.c, 60037.11);
  eq('8D IGST as the portal', g.t8.D.i, 6385.96);
  eq('8D CGST as the portal', g.t8.D.c, 229.91);
  eq('8B six-B-only flag', g.t8BSixBOnly ? 1 : 0, 1);
  const g23 = E.computeWorkings(d, { ...ctx, financialYear: '2023-24' }).g9;
  eq('FY 2023-24: 8B = 6(B) + 6(H)', g23.t8.B.c, 96982.11);
  const FT = await load('src/lib/gstr9/export/formTables.ts');
  const t8 = FT.gstr9FormTables(E.computeWorkings(d, { ...ctx, financialYear: '2025-26' })).find((t) => t.no === '8');
  eq('export label: 6(B) above', t8.rows.find((r) => r.code === 'B').label === 'ITC as per sum total of 6(B) above' ? 1 : 0, 1);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');

#!/usr/bin/env node
// GSTR-9C 12B = GSTR-9 Table 6A1 and 12C = Table 13 less Table 12 (§32 of docs/GSTR9_9C_WORKINGS.md, Kunal 25 Dec 2026): from the
// filed GSTR-9 once pulled, 12B explained in Table 13 by itself, only the rest of 12F needing a reason.
//
//   node scripts/verify-gstr9c-t12-tie.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, R, T, J, S] = await Promise.all(['engine', 'defaults', 'c9Itc12', 'filedG9Ties', 'gstr9cJson', 'solvedReasons'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.006 : got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const GSTIN = '24AAAAA0000A1Z5';
const ctx = { clientName: 'X', gstin: GSTIN, financialYear: '2025-26', noItcBuilder: false, no9c: false };
const tx = (c, i = 0) => ({ i, c, s: c, x: 0 });

/** Books ITC `books` (CGST = SGST) this year; `prev` of last year's and `claimed` of this year's in the 3B; `next` in Table 13. */
const make = ({ books, prev, claimed, next }) => {
  const d = D.emptyDocs();
  d.purchases.rows = [{ id: 'p1', ledger: 'Purchase 18%', section: 'purchase', taxable: (books * 200) / 18, rate: 18, igst: 0, cgst: books, sgst: null, cess: 0 }];
  d.duties_input.months.apr.purchase = tx(books);
  d.duties_input.lastYearEffect = tx(prev);
  d.portal.gstr9.t6A = tx(prev + claimed);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  d.gstr9.t13 = tx(next);
  return d;
};
const lineOf = (w, k = 'gstr9c.12F') => w.diffs.find((x) => x.key === k);

// 1. Last year's 549 claimed this year, 1,000 of this year's to be claimed next year.
{
  const d = make({ books: 10000, prev: 549, claimed: 9000, next: 1000 });
  const w = E.computeWorkings(d, ctx);
  const t = w.gstr9c.t12;
  is('1 12A books', t.A.c, 10000);
  is('1 12B = 6A1', t.B.c, w.g9.t6.A1.c);
  is('1 12B', t.B.c, 549);
  is('1 12C = Table 13', t.C.c, 1000);
  is('1 12E = 7J', t.E.c, 9000);
  is('1 12F carries 12B', t.F.c, -549);
  const l = lineOf(w);
  is('1 nothing left to explain', l.explained.residual.c, 0);
  is('1 no reason needed', l.requiresReason || l.open, false);
  is('1 status', E.diffStatus(l, w.tolerance).label, 'Explained by 12B');
  is('1 reason names 6A1', /Table 6A1 of GSTR-9/.test(w.gstr9c.t13Reasons), true);
  is('1 reason in the utility\'s characters', J.badReasonChars(w.gstr9c.t13Reasons).length, 0);
  const b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: ctx.financialYear, workings: w, doc: d.gstr9c });
  is('1 JSON: Table 13 not missing', b.checks.some((c) => c.table === '13' && c.rule === 'REASON'), false);
}

// 2. A gap besides 12B still needs a person's reason; the reason kept from before is not stale.
{
  const d = make({ books: 10000, prev: 549, claimed: 9000, next: 700 });
  let w = E.computeWorkings(d, ctx);
  is('2 left after 12B', lineOf(w).explained.residual.c, -300);
  is('2 open', lineOf(w).open, true);
  d.justifications.lines['gstr9c.12F'] = { text: 'ITC lapsed', diffAt: { t: 0, i: 0, c: -300, s: -300, x: 0 }, by: null, at: '2026-12-01T00:00:00Z' };
  d.gstr9c.t13Reasons = 'ITC lapsed';
  w = E.computeWorkings(d, ctx);
  is('2 earlier reason stands', lineOf(w).open, false);
  is('2 both reasons filed', w.gstr9c.t13Reasons.split('\n').length, 2);
  is('2 not solved', S.planSolvedReasons(d, w).clear.length, 0);
  d.gstr9.t13 = tx(1000);
  w = E.computeWorkings(d, ctx);
  is('2 solved once Table 13 holds the rest', S.planSolvedReasons(d, w).clear.map((c) => c.key).join(), 'gstr9c.12F');
}

// 3. Typed over: no automatic reason, and its own line against GSTR-9.
{
  const d = make({ books: 10000, prev: 549, claimed: 9000, next: 1000 });
  d.gstr9c.t12C = tx(-188337);
  d.gstr9c.t12B = tx(0);
  const w = E.computeWorkings(d, ctx);
  is('3 12C line open', lineOf(w, 'gstr9c.12C')?.open, true);
  is('3 12B line open', lineOf(w, 'gstr9c.12B')?.open, true);
  is('3 no automatic reason', w.gstr9c.itc12.autoReason, null);
  is('3 GSTR-9 only: no such line', !!lineOf(E.computeWorkings(d, { ...ctx, no9c: true }), 'gstr9c.12C'), false);
}

// 4. The filed GSTR-9's figures once pulled.
{
  const h = (c) => ({ iamt: 0, camt: c, samt: c, csamt: 0, txval: 0 });
  const row = { arn: 'A', filed_date: null, status: 'F', summary: { table6: { itc_3b: h(9549), itc_otr: h(500), itc_net: h(9049) }, table7: { net_itc_aval: h(9049) }, g9cSections: { table10: { dbn_amd: h(0), cdn_amd: h(0), itc_availd: h(1200), itc_rvsl: h(200) } } } };
  const f = T.filedG9Ties(row, '2025-26');
  is('4 filed 6A1', f.t6A1.c, 500);
  is('4 filed Table 13', f.t13.c, 1200);
  const d = make({ books: 10000, prev: 549, claimed: 9000, next: 1000 });
  const w = E.computeWorkings(d, { ...ctx, filedG9: f });
  is('4 12B as filed', w.gstr9c.t12.B.c, 500);
  is('4 filed Table 12', f.t12.c, 200);
  is('4 12C as filed', w.gstr9c.t12.C.c, 1000);
  const half = { ...f, t12: null };
  is('4 Table 12 unread: both from the working', E.computeWorkings(d, { ...ctx, filedG9: half }).gstr9c.itc12.from.C, 'working');
  is('4 marked filed', w.gstr9c.itc12.from.B, 'filed');
  is('4 working vs filed shown', lineOf(w, 'gstr9c.g9vsfiled.13')?.diff.c, -200);
  const none = T.filedG9Ties({ ...row, summary: { table7: { net_itc_aval: h(9049) }, g9cSections: { table10: { tab4n: h(0) } } } }, '2025-26');
  is('4 left-out rows are unread, not nil', none.t6A1 === null && none.t13 === null, true);
  is('4 unread: the working stands', E.computeWorkings(d, { ...ctx, filedG9: none }).gstr9c.t12.C.c, 1000);
}

// 5. Locked before, and a form with no 6A1: as they were.
{
  const d = make({ books: 10000, prev: 549, claimed: 9000, next: 1000 });
  const old = E.computeWorkings(d, { ...ctx, c9Itc12Legacy: true });
  is('5 legacy 12B', old.gstr9c.t12.B.c, 0);
  is('5 legacy 12F', old.gstr9c.t12.F.c, 0);
  is('5 FY 2023-24 12B', E.computeWorkings(d, { ...ctx, financialYear: '2023-24' }).gstr9c.t12.B.c, 0);
  is('5 locked early', R.c9Itc12LegacyFor({ status: 'locked', locked_at: '2026-12-22T00:00:00Z' }), true);
  is('5 locked later', R.c9Itc12LegacyFor({ status: 'locked', locked_at: '2026-12-26T00:00:00Z' }), false);
  is('5 verified follows', R.c9Itc12LegacyFor({ status: 'in_progress', locked_at: null }), false);
}

// 6. Suspended this year, reclaimed next year: already in 12C, so never a remark (docs §84); no figure moved.
{
  const d = make({ books: 10000, prev: 0, claimed: 10000, next: 400 });
  d.duties_input.months.may.suspRev = tx(400);
  const w = E.computeWorkings(d, ctx);
  is('6 12A is after the reversal', w.gstr9c.t12.A.c, 9600);
  is('6 12C as reported', w.gstr9c.t12.C.c, 400);
  is('6 12F as on the form', w.gstr9c.t12.F.c, 400);
  is('6 said to be reported in 12C', /400\.00.*already reported in GSTR-9 Table 13 and GSTR-9C 12C/.test(lineOf(w).explained?.reported ?? ''), true);
  is('6 12F needs no reason', lineOf(w).open, false);
  is('6 nothing filed in Table 13 for it', w.gstr9c.t13Reasons, '');
}

// 7. ITC claimed above the books and reversed next FY (Table 12) is netted in 12C.
{
  const d = make({ books: 10000, prev: 0, claimed: 10360, next: 0 });
  d.gstr9.t12 = tx(360);
  let w = E.computeWorkings(d, ctx);
  is('7 12C negative', w.gstr9c.t12.C.c, -360);
  is('7 12F nil', w.gstr9c.t12.F.c, 0);
  is('7 said in words', /Table 13 \(nil\) less Table 12 \(CGST 360/.test(w.gstr9c.itc12.net12C), true);
  const b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: ctx.financialYear, workings: w, doc: d.gstr9c });
  is('7 JSON takes the negative', b.checks.some((c) => c.table === '12' && c.severity === 'error'), false);
  is('7 JSON schema takes it', b.checks.some((c) => c.rule === 'SCHEMA' || c.rule === 'AMT13'), false);
  // Part reversed next year, the rest by DRC-03: the rest stays in 12F.
  d.gstr9.t12 = tx(200); d.gstr9.t13 = tx(10);
  d.duties_input.months.apr.purchase = tx(10000);
  w = E.computeWorkings(d, ctx);
  is('7 12C net', w.gstr9c.t12.C.c, -190);
  is('7 12F the rest', w.gstr9c.t12.F.c, 170);
  is('7 rest needs a reason', lineOf(w).open, true);
  // 12C typed by hand to the rupee: no open line; cleared, its line goes with its reason.
  d.gstr9c.t12C = tx(-190.4);
  is('7 typed to the rupee ties', !!lineOf(E.computeWorkings(d, ctx), 'gstr9c.12C')?.open, false);
  d.gstr9c.t12C = tx(-500);
  d.justifications.lines['gstr9c.12C'] = { text: 'As audited', diffAt: { t: 0, i: 0, c: -310, s: -310, x: 0 }, by: null, at: '2026-12-25T00:00:00Z' };
  is('7 typed otherwise: reason kept', S.planSolvedReasons(d, E.computeWorkings(d, ctx)).clear.length, 0);
  d.gstr9c.t12C = null;
  is('7 cleared: reason goes', S.planSolvedReasons(d, E.computeWorkings(d, ctx)).clear.some((c) => c.key === 'gstr9c.12C'), true);
  is('7 locked early: Table 13 alone', E.computeWorkings(d, { ...ctx, c9Itc12Legacy: true }).gstr9c.t12.C.c, 10);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('verify-gstr9c-t12-tie: all checks passed');

#!/usr/bin/env node
// Builder on the no-ITC scheme (§63 of docs/GSTR9_9C_WORKINGS.md, 31 Dec 2026): ITC after reversal is nil on both sides,
// whatever the RCM rows are set to, and what is left un-reconciled is never silent. Made-up figures.
//
//   node scripts/verify-gstr9-no-itc.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, N, J, P] = await Promise.all(['engine', 'defaults', 'noItcBuilder', 'gstr9cJson', 'itcPlain'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.006 : got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const MONTHS = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const tx = (c) => ({ i: 0, c, s: c, x: 0 });
const ctx = { clientName: 'X', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: true, no9c: false };

/** Other ITC 10,000 a head in books and 4A; RCM paid 1,000 (April) + 5,000 (October), only April's claimed in 4A(3); all of 4A reversed but `kept`. */
const make = ({ table = '6C', kept = 0, books = true } = {}) => {
  const d = D.emptyDocs();
  if (books) {
    d.purchases.rows = [{ id: 'p1', ledger: 'Material', section: 'purchase', taxable: 111111.11, rate: 18, igst: 0, cgst: 10000, sgst: null, cess: 0 }];
    d.duties_input.months.apr.purchase = tx(10000);
  }
  d.rcm.categories = [{ id: 'r', name: 'RCM', rate: 18, supplyType: 'intra', itcTable: table,
    months: Object.fromEntries(MONTHS.map((m) => [m, { taxable: m === 'apr' ? 1000 / 0.09 : m === 'oct' ? 5000 / 0.09 : 0 }])) }];
  MONTHS.forEach((m) => {
    d.portal.monthMeta[m] = { source: 'extension' };
    const rcm = m === 'apr' ? 1000 : m === 'oct' ? 5000 : 0;
    d.portal.months[m].rcm = { t: rcm / 0.09, ...tx(rcm) };
    if (m !== 'apr') return;
    d.portal.months[m].itc4aTotal = tx(11000);
    d.portal.months[m].itc4b1 = tx(11000 - kept);
    d.portal.months[m].itcExclRcm = tx(10000 - (11000 - kept));
  });
  d.portal.gstr9.t6A = tx(11000);
  d.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-09T14:23:00Z', arn: null, filedDate: null };
  return d;
};
const line = (w, k) => w.diffs.find((x) => x.key === k);
const run = (d, more = {}) => E.computeWorkings(d, { ...ctx, ...more });

for (const table of ['6C', '6D', '6F', 'none']) {
  const w = run(make({ table }));
  is(`rows set to ${table}: 12A nil`, w.gstr9c.t12.A.c, 0);
  is(`rows set to ${table}: 12F nil`, w.gstr9c.t12.F.c, 0);
  is(`rows set to ${table}: 14R nil`, w.gstr9c.t14.R.c, 0);
  is(`rows set to ${table}: 14T nil`, w.gstr9c.t14.T.c, 0);
  is(`rows set to ${table}: 6C is the RCM claimed in 4A`, w.g9.t6.C_is.c, 1000);
  is(`rows set to ${table}: 6J nil`, w.g9.t6.J.c, 0);
  is(`rows set to ${table}: no ITC line open`, w.diffs.filter((x) => x.open && /itc|12F|14T/.test(x.key)).length, 0);
}
{
  const d = make();
  const w = run(d);
  is('expense value stays in Table 14', w.gstr9c.t14.rows.A2.t, 111111.11);
  is('RCM liability untouched (Part A)', w.rcm.partA.c, 6000);
  is('stored row not changed', d.rcm.categories[0].itcTable, '6C');
  is('plain words: books and GSTR-9 tie', P.itcPlain(w).ties, true);
}
{
  const w = run(make({ kept: 500 }));
  is('ITC kept: 7J', w.g9.t7J.c, 500);
  is('ITC kept: 7J vs books asks', line(w, 'itc.books').open, true);
  is('ITC kept: 12F waits for 7J vs books', line(w, 'gstr9c.12F').shared?.sources.map((s) => s.key).join(), 'itc.books');
}
{
  const d = make();
  d.gstr9c.t12A = tx(700);
  let w = run(d);
  is('typed 12A stands', w.gstr9c.t12.F.c, -700);
  is('typed 12A, no reason: open', line(w, 'gstr9c.12F').open, true);
  is('and named as Table 13', line(w, 'gstr9c.12F').remarkMissing, 'Table 13');
  const json = J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: ctx.financialYear, workings: w, doc: d.gstr9c, tolerance: 0 });
  is('9C JSON held', json.checks.some((c) => c.rule === 'BOOKSTIE' && /12F/.test(c.message ?? c.text ?? JSON.stringify(c))), true);
}
{
  const w = run(make(), { noItcLegacy: true });
  is('locked before: figures stay', w.gstr9c.t12.F.c, -16000);
  is('locked before: 12F is no longer silent', line(w, 'gstr9c.12F').open, true);
  is('locked before: 14T is no longer silent', line(w, 'gstr9c.14T').requiresReason && line(w, 'gstr9c.14T').shared?.sources.map((s) => s.key).join(), 'gstr9c.12F');
  is('locked before: books side still shown only', line(w, 'itc.books').informational, true);
}
{
  const w = run(make({ kept: 11000 }), { noItcBuilder: false });
  is('any other client: RCM ITC as before', w.gstr9c.t12.A.c, 16000);
  is('any other client: 6C as before', w.g9.t6.C_is.c, 6000);
}
is('lock rule', N.noItcLegacyFor({ status: 'locked', locked_at: '2026-12-30T00:00:00Z' }) && !N.noItcLegacyFor({ status: 'in_progress' }) && !N.noItcLegacyFor({ status: 'locked', locked_at: '2027-01-02T00:00:00Z' }), true);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

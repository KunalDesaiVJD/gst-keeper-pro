#!/usr/bin/env node
// Worked examples for the notified relief, the quarterly (QRMP) months, the
// GSTR-2A credit notes and the annexure export model of the evidence recipes
// (src/lib/reply/law/gstr3bRelief.ts, qrmp.ts, portal.ts, export.ts).
//
//   node scripts/verify-reply-relief.mjs
//
// Every expected figure is worked by hand from the notification text cited in
// gstr3bRelief.ts (docs/REPLY_FACTORY_POSITIONS.md §10). Builds the pure core
// with esbuild (Supabase stubbed); prints pass / fail; exits 1 on any failure.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
    b.onResolve({ filter: /^sonner$/ }, () => ({ path: 'sonner', namespace: 'stub' }));
    b.onLoad({ filter: /^supabase$/, namespace: 'stub' }, () => ({ contents: 'export const supabase = {};', loader: 'js' }));
    b.onLoad({ filter: /^sonner$/, namespace: 'stub' }, () => ({ contents: 'export const toast = { error() {}, info() {}, success() {} };', loader: 'js' }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  },
};
const out = await build({
  stdin: {
    contents: `
      export * from './src/lib/reply/law/gstr3bRelief';
      export { computeEvidence } from './src/lib/reply/evidence';
      export { parseGstr2a, allOtherItc2a, gstr2aNotesState } from './src/lib/reply/portal';
      export { unitsOf, returnMonthOf, isQuarterly } from './src/lib/reply/qrmp';
      export { annexureReport } from './src/lib/reply/export';
      export { layoutOf } from './src/lib/reportExport/layout';
    `,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stub], logLevel: 'error',
  external: ['exceljs', 'jspdf', 'jspdf-autotable'],
  loader: { '.png': 'dataurl' },
});
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const results = [];
const check = (name, actual, expected) => {
  const ok = typeof expected === 'number' ? Math.abs(Number(actual) - expected) < 0.006 : JSON.stringify(actual) === JSON.stringify(expected);
  results.push({ name, ok, actual, expected });
};
const tp = (over = {}) => ({ stateCode: '24', turnover: 'over5', aggregate: 6e7, quarterly: false, ...over });
const segs = (p, due, filed, t) => R.interestSegments(p, due, filed, t).segments.map((s) => [s.days, s.rate]);
const interest = (cash, p, due, filed, t) => Math.round(cash * R.rateDays(R.interestSegments(p, due, filed, t).segments) / 100 / 365 * 100) / 100;

// ── 1. Due dates (WB compilation of the CBIC notifications) ─────────────────
check('Due: Feb 2020, above ₹5 crore → 20 Mar 2020', R.gstr3bDueDate('02/2020', tp()).date, '2020-03-20');
check('Due: Feb 2020, ≤ ₹5 crore, Gujarat (group A) → 22 Mar 2020', R.gstr3bDueDate('02/2020', tp({ turnover: 'upto5', aggregate: 3e7 })).date, '2020-03-22');
check('Due: Feb 2020, ≤ ₹5 crore, West Bengal (group B) → 24 Mar 2020', R.gstr3bDueDate('02/2020', tp({ stateCode: '19', turnover: 'upto5', aggregate: 3e7 })).date, '2020-03-24');
check('Due: Feb 2020, turnover not typed → general date, flagged', [R.gstr3bDueDate('02/2020', tp({ turnover: 'unknown', aggregate: null })).date, !!R.gstr3bDueDate('02/2020', tp({ turnover: 'unknown', aggregate: null })).assumed], ['2020-03-20', true]);
check('Due: May 2020 above ₹5 crore → 27 Jun 2020', R.gstr3bDueDate('05/2020', tp()).date, '2020-06-27');
check('Due: May 2020 ≤ ₹5 crore, group B → 14 Jul 2020', R.gstr3bDueDate('05/2020', tp({ stateCode: '07', turnover: 'upto5', aggregate: 1e7 })).date, '2020-07-14');
check('Due: Jul 2018 Kerala → 5 Oct 2018', R.gstr3bDueDate('07/2018', tp({ stateCode: '32' })).date, '2018-10-05');
check('Due: Jul 2018 elsewhere → 24 Aug 2018', R.gstr3bDueDate('07/2018', tp()).date, '2018-08-24');
check('Due: Nov 2019 Assam → 31 Dec 2019', R.gstr3bDueDate('11/2019', tp({ stateCode: '18' })).date, '2019-12-31');
check('Due: Dec 2017 → 22 Jan 2018', R.gstr3bDueDate('12/2017', tp()).date, '2018-01-22');
check('Due: outside the table (Apr 2021) → none', R.gstr3bDueDate('04/2021', tp()), null);

// ── 2. Interest (N/N 51/2020-CT, 18/2021-CT) ───────────────────────────────
// Feb 2020, > ₹5 crore, due 20 Mar 2020, filed 30 Apr 2020: 41 days = 15 at nil + 26 at 9%.
check('Interest: Feb 2020 >5Cr filed 30 Apr 2020 → 15 d nil, 26 d 9%', segs('02/2020', '2020-03-20', '2020-04-30', tp()), [[15, 0], [26, 9]]);
check('Interest: Feb 2020 >5Cr filed 30 Apr 2020 on ₹1,00,000 → ₹641.10', interest(100000, '02/2020', '2020-03-20', '2020-04-30', tp()), 641.10);
// Filed 30 Jun 2020: 15 nil (21 Mar – 4 Apr), 9% 5 Apr – 24 Jun (81 d), 18% 25 – 30 Jun (6 d).
check('Interest: Feb 2020 >5Cr filed 30 Jun 2020 → 15/81/6 days', segs('02/2020', '2020-03-20', '2020-06-30', tp()), [[15, 0], [81, 9], [6, 18]]);
check('Interest: … on ₹1,00,000 → ₹2,293.15', interest(100000, '02/2020', '2020-03-20', '2020-06-30', tp()), 2293.15);
// Feb 2020, ≤ ₹5 crore, group A, due 22 Mar 2020, filed 15 Jul 2020: nil to 30 Jun (100 d), 9% 1 – 15 Jul (15 d).
check('Interest: Feb 2020 ≤5Cr group A filed 15 Jul 2020 → 100 d nil, 15 d 9%', segs('02/2020', '2020-03-22', '2020-07-15', tp({ turnover: 'upto5', aggregate: 3e7 })), [[100, 0], [15, 9]]);
// Mar 2020 group B nil to 5 Jul; group A nil to 3 Jul.
check('Interest: Mar 2020 ≤5Cr group B filed 5 Jul 2020 → nil throughout', segs('03/2020', '2020-04-24', '2020-07-05', tp({ stateCode: '19', turnover: 'upto5', aggregate: 3e7 })), [[72, 0]]);
check('Interest: Mar 2020 ≤5Cr group A filed 5 Jul 2020 → 72 d nil, 2 d 9%', segs('03/2020', '2020-04-22', '2020-07-05', tp({ turnover: 'upto5', aggregate: 3e7 })), [[72, 0], [2, 9]]);
// ≤ ₹5 crore filed after 30 Sep 2020: 18% from 1 Oct.
check('Interest: Jul 2020 ≤5Cr group A filed 10 Oct 2020 → nil to 27 Sep, 9% 28 – 30 Sep, 18% 1 – 10 Oct', segs('07/2020', '2020-08-22', '2020-10-10', tp({ turnover: 'upto5', aggregate: 3e7 })), [[36, 0], [3, 9], [10, 18]]);
check('Interest: Feb 2020 turnover not typed → 18% throughout, with a note', [segs('02/2020', '2020-03-20', '2020-04-30', tp({ turnover: 'unknown', aggregate: null })), !!R.interestSegments('02/2020', '2020-03-20', '2020-04-30', tp({ turnover: 'unknown', aggregate: null })).note], [[[41, 18]], true]);
check('Interest: May 2020 >5Cr → no relief (18%)', segs('05/2020', '2020-06-27', '2020-07-07', tp()), [[10, 18]]);
// 2021 (N/N 18/2021-CT).
check('Interest: Apr 2021 >5Cr filed 30 d late → 15 d 9%, 15 d 18%', segs('04/2021', '2021-05-20', '2021-06-19', tp()), [[15, 9], [15, 18]]);
check('Interest: Apr 2021 ≤5Cr filed 51 d late → 15 nil, 30 at 9%, 6 at 18%', segs('04/2021', '2021-05-20', '2021-07-10', tp({ turnover: 'upto5', aggregate: 3e7 })), [[15, 0], [30, 9], [6, 18]]);
check('Interest: Mar 2021 QRMP quarter filed 70 d late → 15 nil, 45 at 9%, 10 at 18%', segs('03/2021', '2021-04-22', '2021-07-01', tp({ turnover: 'upto5', aggregate: 3e7, quarterly: true })), [[15, 0], [45, 9], [10, 18]]);
check('Interest: Jun 2021 → 18% (no relief)', segs('06/2021', '2021-07-20', '2021-07-25', tp()), [[5, 18]]);

// ── 3. Late fee (per Act; SGST the same) ────────────────────────────────────
const fee = (type, p, due, filed, nil, t = tp()) => R.lateFeeFor(type, p, due, filed, nil, t).perHead;
check('Late fee: Jul 2017 GSTR-3B → waived (28/2017)', fee('GSTR3B', '07/2017', '2017-08-25', '2017-12-01', false), 0);
check('Late fee: Oct 2017 GSTR-3B filed 15 Jan 2019 → waived (76/2018 window)', fee('GSTR3B', '10/2017', '2017-11-20', '2019-01-15', false), 0);
check('Late fee: Oct 2017 GSTR-3B filed 15 Apr 2019 → ₹5,000 (s.47 cap)', fee('GSTR3B', '10/2017', '2017-11-20', '2019-04-15', false), 5000);
check('Late fee: Oct 2019 GSTR-3B filed 15 Aug 2020 → ₹250 (52/2020)', fee('GSTR3B', '10/2019', '2019-11-20', '2020-08-15', false), 250);
check('Late fee: Oct 2019 nil GSTR-3B filed 15 Aug 2020 → nil (52/2020)', fee('GSTR3B', '10/2019', '2019-11-20', '2020-08-15', true), 0);
check('Late fee: Jan 2020 GSTR-3B filed 1 Jul 2021 → ₹500 (amnesty 19/2021)', fee('GSTR3B', '01/2020', '2020-02-20', '2021-07-01', false), 500);
check('Late fee: Jan 2020 nil GSTR-3B filed 1 Nov 2021 → ₹250 (amnesty, 33/2021)', fee('GSTR3B', '01/2020', '2020-02-20', '2021-11-01', true), 250);
check('Late fee: Jan 2020 GSTR-3B filed 5 Dec 2021 → ₹5,000 (window closed)', fee('GSTR3B', '01/2020', '2020-02-20', '2021-12-05', false), 5000);
check('Late fee: Feb 2020 ≤5Cr group A filed 30 Jun 2020 → waived (52/2020)', fee('GSTR3B', '02/2020', '2020-03-22', '2020-06-30', false, tp({ turnover: 'upto5', aggregate: 3e7 })), 0);
check('Late fee: Feb 2020 >5Cr filed 15 Aug 2020 → ₹250 (57/2020)', fee('GSTR3B', '02/2020', '2020-03-20', '2020-08-15', false), 250);
check('Late fee: Mar 2021 >5Cr filed 20 d late → 5 d × ₹25 (15 d waived, 19/2021)', fee('GSTR3B', '03/2021', '2021-04-20', '2021-05-10', false), 125);
check('Late fee: Mar 2021 ≤5Cr filed 50 d late → nil (60 d waived)', fee('GSTR3B', '03/2021', '2021-04-22', '2021-06-11', false, tp({ turnover: 'upto5', aggregate: 3e7 })), 0);
check('Late fee: Jun 2021 ≤ ₹1.5 crore filed 100 d late → ₹1,000 cap', fee('GSTR3B', '06/2021', '2021-07-20', '2021-10-28', false, tp({ turnover: 'upto5', aggregate: 1e7 })), 1000);
check('Late fee: Jun 2021 nil filed 100 d late → ₹250 cap', fee('GSTR3B', '06/2021', '2021-07-20', '2021-10-28', true), 250);
check('Late fee: GSTR-1 Aug 2018 filed 1 Feb 2019 → waived (75/2018)', fee('GSTR1', '08/2018', '2018-09-11', '2019-02-01', false), 0);
check('Late fee: GSTR-1 Aug 2018 nil filed 1 May 2019 → 232 d × ₹10', fee('GSTR1', '08/2018', '2018-09-11', '2019-05-01', true), 2320);

// ── 4. GSTR-2A credit / debit notes ─────────────────────────────────────────
const twoA = {
  b2b: [{ ctin: '24BBBBB1111B1Z1', trdnm: 'S1', inv: [{ inum: 'I1', idt: '10-04-2021', rchrg: 'N', itms: [{ num: 1, itm_det: { txval: 10000, iamt: 1800, camt: 0, samt: 0, csamt: 0 } }] }] }],
  cdn: [{ ctin: '24BBBBB1111B1Z1', trdnm: 'S1', nt: [
    { ntty: 'C', nt_num: 'CN1', nt_dt: '20-04-2021', inum: 'I1', idt: '10-04-2021', rchrg: 'N', itms: [{ num: 1, itm_det: { txval: 2000, iamt: 360, camt: 0, samt: 0, csamt: 0 } }] },
    { ntty: 'D', nt_num: 'DN1', nt_dt: '25-04-2021', rchrg: 'N', itms: [{ num: 1, itm_det: { txval: 1000, iamt: 180, camt: 0, samt: 0, csamt: 0 } }] },
  ] }],
  _meta: { sections: ['b2b', 'cdn'] },
};
const docs2a = R.parseGstr2a(twoA);
check('2A: notes read with their own number and type', docs2a.map((d) => [d.number, d.type]), [['I1', 'INV'], ['CN1', 'CN'], ['DN1', 'DN']]);
check('2A: ITC = invoice − credit note + debit note (IGST)', R.allOtherItc2a(docs2a).igst, 1800 - 360 + 180);
check('2A: notes state read', R.gstr2aNotesState(twoA), { read: true, problem: null });
check('2A: cdnProblem reported', R.gstr2aNotesState({ b2b: [], _meta: { sections: ['b2b'], cdnProblem: 'cdn list failed' } }), { read: false, problem: 'cdn list failed' });
check('2A: an old pull (no notes) says so', R.gstr2aNotesState({ b2b: [] }).read, false);

// ── 5. QRMP (quarterly GSTR-3B / GSTR-2B) ───────────────────────────────────
const qClient = { id: 'q1', name: 'Quarterly Co', gstin: '27AAAAQ0000Q1Z5', dueDay1: 13, dueDay2: 22, registrationType: 'IFF', schemes: [] };
check('QRMP: Apr 2021 GSTR-3B is the June return', R.returnMonthOf(qClient, 'GSTR3B', '04/2021'), '06/2021');
check('QRMP: GSTR-1 stays monthly (IFF)', R.returnMonthOf(qClient, 'GSTR1', '04/2021'), '04/2021');
check('QRMP: Dec 2020 is before QRMP → monthly', R.returnMonthOf(qClient, 'GSTR3B', '12/2020'), '12/2020');
check('QRMP: a scheme change from Regular in Jul 2021', R.isQuarterly({ ...qClient, registrationType: 'IFF', schemes: [{ from: '2021-07-01', old: 'Regular', next: 'IFF' }] }, '06/2021'), false);
check('QRMP: units of Apr – May 2021', R.unitsOf(qClient, ['04/2021', '05/2021']), [{ key: '06/2021', members: ['04/2021', '05/2021', '06/2021'] }]);

const ah = (i, c, s) => ({ iamt: i, camt: c, samt: s, csamt: 0 });
const g1 = (i, c, s) => ({ sec_sum: [{ sec_nm: 'B2B', ttl_val: 1, ttl_igst: i, ttl_cgst: c, ttl_sgst: s, ttl_cess: 0 }, { sec_nm: 'TTL_LIAB', ttl_val: 1, ttl_igst: i, ttl_cgst: c, ttl_sgst: s, ttl_cess: 0 }] });
const g3 = (a, fee = [0, 0, 0]) => ({
  sup_details: { osup_det: { txval: 1, ...ah(...a) }, osup_zero: { txval: 0, ...ah(0, 0, 0) }, isup_rev: { txval: 0, ...ah(0, 0, 0) } },
  itc_elg: { itc_avl: [{ ty: 'OTH', ...ah(0, 0, 0) }], itc_rev: [], itc_net: ah(0, 0, 0), itc_inelg: [] },
  intr_ltfee: { intr_details: ah(0, 0, 0), ltfee_details: ah(...fee) },
});
let seq = 0;
const row = (type, period, summary, extra = {}) => ({ id: `r${++seq}`, period, type, arn: null, status: 'Filed', summary, filedDate: null, updatedAt: '2026-10-05T10:00:00Z', ...extra });
const qData = {
  filed: [
    row('GSTR1', '04/2021', g1(1000, 0, 0), { filedDate: '2021-05-13' }),
    row('GSTR1', '05/2021', g1(2000, 0, 0), { filedDate: '2021-06-13' }),
    row('GSTR1', '06/2021', g1(3000, 0, 0), { filedDate: '2021-07-13' }),
    row('GSTR3B', '06/2021', g3([6000, 0, 0]), { filedDate: '2021-07-22' }),
  ],
  gstr9: [], filingStatus: [], reclaims: [], reclaimFys: [], rcmStatement: [], drc03: [], turnover: [], annual: [], errors: [],
};
const TYPES = [['LIAB_GSTR1_V_3B', 'gstr1_vs_3b'], ['LATE_FEE_47', 'late_fee'], ['INTEREST_50', 'interest']]
  .map(([code, recipeKey]) => ({ code, title: code, recipeKey, documents: [], forms: [] }));
const notice = { id: 'n1', clientId: 'q1', formCode: 'DRC-01B', referenceNumber: 'Z1', issueDate: '2022-01-01', financialYear: null, periodFrom: '2021-04-01', periodTo: '2021-06-30', demand: null, demandTotal: null, amountOfDemand: null };
const issue = (code) => ({ id: `i-${code}`, seq: 1, title: code, issueCode: code, amount: 0, explainedAmount: 0, explainedBy: null, periodFrom: null, periodTo: null, demand: null, status: 'open' });
const qCard = (code, recipe, data = qData, client = qClient) => R.computeEvidence({ notice, client, issues: [issue(code)], types: TYPES, linkedDrc03: [], data, today: '2026-12-11' }).cards.find((c) => c.plan.recipe === recipe);
{
  const c = qCard('LIAB_GSTR1_V_3B', 'gstr1_vs_3b');
  const rows = c.result.tables[0].rows.filter((r) => r.kind === 'data');
  check('QRMP 1 v 3B: one row for the quarter', rows.map((r) => r.cells.month), ['Apr – Jun 2021 (quarter)']);
  check('QRMP 1 v 3B: IFF + GSTR-1 (6,000) against the quarter’s 3B (6,000): nothing to pay', c.result.summary.to_pay_total, 0);
  check('QRMP 1 v 3B: the quarter counts as the period compared', c.result.tables[0].rows.find((r) => r.kind === 'total').cells.treatment, '1 of 1 returns compared');
  const plan3b = c.result.readiness.plan.find((p) => p.mode === 'gstr3b_pull');
  check('QRMP: no GSTR-3B pull queued for months 1 – 2', (plan3b?.periods ?? []).filter((p) => p === '04/2021' || p === '05/2021'), []);
  const cells3b = c.result.readiness.sources.find((s) => s.key === 'GSTR3B').cells.map((x) => x.period);
  check('QRMP: readiness shows GSTR-3B only on quarter ends', cells3b.every((p) => ['03', '06', '09', '12'].includes(p.slice(0, 2))), true);
}
{
  // Monthly client, same data: April / May 3B not fetched → partial, pulls queued.
  const c = qCard('LIAB_GSTR1_V_3B', 'gstr1_vs_3b', qData, { ...qClient, registrationType: 'Regular' });
  check('Monthly client: Apr / May 3B are queued', (c.result.readiness.plan.find((p) => p.mode === 'gstr3b_pull')?.periods ?? []).filter((p) => p === '04/2021' || p === '05/2021'), ['04/2021', '05/2021']);
}

// ── 6. Late fee paid in the NEXT GSTR-3B ────────────────────────────────────
{
  const mData = {
    ...qData,
    filed: [
      row('GSTR3B', '07/2023', g3([100, 0, 0], [0, 999, 999]), { filedDate: '2023-09-04' }), // own 5.1 holds an earlier month's fee: not counted
      row('GSTR3B', '08/2023', g3([100, 0, 0], [0, 375, 375]), { filedDate: '2023-09-20' }), // pays July's 15 days
      row('GSTR1', '07/2023', g1(100, 0, 0), { filedDate: '2023-08-11' }),
    ],
    turnover: [{ id: 't', financialYear: '2022-23', aggregate: 3e7, exempt: 0, directExempt: 0, updatedAt: null }],
  };
  const n2 = { ...notice, periodFrom: '2023-07-01', periodTo: '2023-07-31' };
  const mClient = { ...qClient, registrationType: 'Regular', dueDay1: 11, dueDay2: 20 };
  const c = R.computeEvidence({ notice: n2, client: mClient, issues: [issue('LATE_FEE_47')], types: TYPES, linkedDrc03: [], data: mData, today: '2026-12-11' }).cards[0];
  check('Late fee: Jul 2023 3B 15 days late → ₹375 a head', c.result.summary.computed_total, 750);
  check('Late fee: paid from Aug 2023’s 5.1, not Jul’s own', c.result.summary.to_pay_total, 0);
  check('Late fee: the paid table names Aug 2023', c.result.tables.find((t) => t.key === 'late_fee_paid').rows.map((r) => r.cells.month), ['Aug 2023']);
}

// ── 7. Export model (Big4 kit) ─────────────────────────────────────────────
{
  const c = qCard('LIAB_GSTR1_V_3B', 'gstr1_vs_3b');
  const m = {
    title: c.result.title, status: 'Ready', periods: c.result.periods, summary: c.result.summary, tables: c.result.tables, readiness: c.result.readiness,
    client: { name: 'Quarterly Co', gstin: qClient.gstin }, notice: { reference: 'Z1', form: 'DRC-01B' }, version: { number: 3, by: 'Asha', at: '2026-12-10T10:00:00Z' }, annexureNo: 2,
  };
  const t = R.annexureReport(m);
  check('Export: title carries the annexure number', t.title.startsWith('Annexure 2 — '), true);
  check('Export: version 3 in the identification strip', t.meta.find((f) => f.label === 'Version').value.startsWith('3'), true);
  check('Export: unique headers', new Set(t.headers).size === t.headers.length, true);
  const l = R.layoutOf(t);
  check('Export: column groups add up (kit keeps them)', !!l.groups, true);
  check('Export: an unsaved working says so', R.annexureReport({ ...m, version: { number: null, by: null, at: null }, annexureNo: null }).meta.find((f) => f.label === 'Version').value, 'Not saved (computed when exported)');
}

// ── Report ─────────────────────────────────────────────────────────────────
const w = Math.max(...results.map((r) => r.name.length)) + 2;
console.log('Check'.padEnd(w) + 'Result');
console.log('-'.repeat(w + 8));
for (const r of results) {
  console.log(r.name.padEnd(w) + (r.ok ? 'pass' : 'FAIL'));
  if (!r.ok) console.log(`    expected ${JSON.stringify(r.expected)}\n    actual   ${JSON.stringify(r.actual)}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log('-'.repeat(w + 8));
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

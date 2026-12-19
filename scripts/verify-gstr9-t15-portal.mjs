#!/usr/bin/env node
// GSTR-9 Table 15 from the portal refunds and demand orders (§23 of docs/GSTR9_9C_WORKINGS.md,
// src/lib/gstr9/t15Portal.ts, 18 Dec 2026). Fixtures are the portal's own shapes as the Notices
// sync stores them (RFD-01 refClaim, RFD-04 proordervo, RFD-06 sancordervo, PMT-03 pmtordervo,
// gst_notices.demand of a DRC-07, APL-01 orddtl.paidamt), figures taken from live records.
//
//   node scripts/verify-gstr9-t15-portal.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({ entryPoints: [path.join(root, 'src/lib/gstr9/t15Portal.ts')], bundle: true, format: 'esm', platform: 'node', write: false });
const T = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let failed = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};
const cell = (p) => ({ i: 0, c: 0, s: 0, x: 0, interest: 0, penalty: 0, lateFee: 0, others: 0, ...p });
const h = (tax, rest = {}) => ({ fee: 0, oth: 0, pen: 0, tax, intr: 0, ...rest });
const heads = (pick) => ({ igst: pick(0), cgst: pick(1), sgst: pick(2), cess: pick(3) });

// 1. Export without payment, partly sanctioned: RFD-01 claim 11,38,806 each CGST/SGST, RFD-06 rejects 1,13,881 each.
const rfd01 = (arn, c, date, prd = '202609') => ({ case_id: arn, folder_section: 'APLCN', raw_json: {
  formNo: 'GST RFD-01', rfdSubDt: date, toRetPrd: prd,
  refClaim: { igrfclm: { tax: 0 }, cgrfclm: { tax: c }, sgrfclm: { tax: c }, csrfclm: { tax: 0 } } } });
const rfd06 = (arn, clm, inadm) => ({ case_id: arn, folder_section: 'ORDRS', raw_json: { refdt: '10-12-2026', sdtls: { sancordervo: {
  ordertype: 'Refund Sanction/Rejection Order(GST RFD-06)',
  sancamtdtl: heads((k) => (k === 1 || k === 2
    ? { clmamt: h(clm), inadmamt: h(inadm), grsamt: { fee: '0.00', oth: '0.00', pen: '0.00', tax: `${clm - inadm}.00`, intr: '0.00' }, netamt: h(0), provamt: h(0), adjamt: h(0) }
    : { clmamt: h(0), inadmamt: h(0), grsamt: h(0), netamt: h(0), provamt: h(0), adjamt: h(0) })),
} } } });
const rfd04 = (arn, clm, prov) => ({ case_id: arn, folder_section: 'ORDRS', raw_json: { refdt: '03-12-2026', sdtls: { proordervo: {
  ordertype: 'Auto-Issued Provisional Order(GST RFD-04)',
  proamtdtl: { clmamt: { cess: 0, cgst: clm, igst: 0, sgst: clm }, provamt: { cess: 0, cgst: prov, igst: 0, sgst: prov } } } } } });

const base = {
  financialYear: '2026-27', basis: 'in_fy',
  refunds: [
    { arn: 'AA1', refund_type: 'EXPWOP', status: 'Refund Sanctioned Partially', claimed_amount: 2277612, filed_date: '2026-11-25' },
    { arn: 'AA2', refund_type: 'INVITC', status: 'Refund Application filed', claimed_amount: 200000, filed_date: '2026-10-01' },
    { arn: 'AA3', refund_type: 'EXPWP', status: 'Refund Application Withdrawn', claimed_amount: 5000, filed_date: '2026-09-01' },
    { arn: 'AA4', refund_type: 'EXPWOP', status: 'Deficiency Memo Issued', claimed_amount: 7000, filed_date: '2026-08-01' },
    { arn: 'AA5', refund_type: 'EXPWOP', status: 'Refund Sanctioned', claimed_amount: 9000, filed_date: '2026-03-30' },
    { arn: 'AA6', refund_type: 'EXCESSBAL', status: 'Refund Application filed', claimed_amount: 4321, filed_date: '2026-06-01' },
  ],
  folder: [
    rfd01('AA1', 1138806, '25/11/2026 14:55:56'), rfd04('AA1', 1138806, 1024925), rfd06('AA1', 1138806, 113881),
    rfd01('AA2', 100000, '01/10/2026 10:00:00'), rfd04('AA2', 100000, 90000),
    rfd01('AA3', 2500, '01/09/2026 10:00:00'),
    rfd01('AA4', 3500, '01/08/2026 10:00:00'),
    rfd01('AA5', 4500, '30/03/2026 10:00:00', '202603'), rfd06('AA5', 4500, 0),
  ],
  orders: [
    { id: 'n1', case_id: 'AD1', reference_number: 'ZD1', form_code: 'DRC-07', issue_date: '2026-06-09', order_date: null, financial_year: '2019-20', amount_of_demand: 1610440,
      demand: { cgst: { fee: 0, tax: 254865, others: 0, penalty: 254865, interest: 295490 }, sgst: { fee: 0, tax: 254865, others: 0, penalty: 254865, interest: 295490 } } },
    { id: 'n2', case_id: 'AD2', reference_number: 'ZD2', form_code: 'DRC-07', issue_date: '2026-07-01', order_date: null, financial_year: '2020-21', amount_of_demand: 50000, demand: null },
    { id: 'n3', case_id: 'AD3', reference_number: 'ZD3', form_code: 'DRC-07', issue_date: '2025-12-05', order_date: null, financial_year: '2026-27', amount_of_demand: 10000,
      demand: { igst: { fee: 0, tax: 10000, others: 0, penalty: 0, interest: 0 } } },
  ],
  notices: [
    { id: 'n1', case_id: 'AD1', form_code: 'DRC-07', issue_date: '2026-06-09' },
    { id: 'n0', case_id: 'AD1', form_code: 'DRC-01', issue_date: '2025-09-26' },
  ],
  payments: [
    { notice_id: 'n0', kind: 'drc03', drc03_arn: 'AD-DRC', amount: 20000, paid_on: '2025-10-01' },
    { notice_id: 'n1', kind: 'pre_deposit', drc03_arn: null, amount: 50973, paid_on: '2026-08-01' },
  ],
  drc03: [{ arn: 'AD-DRC', igst_amount: 0, cgst_amount: 8000, sgst_amount: 8000, cess_amount: 0, interest_amount: 4000, penalty_amount: 0, late_fee_amount: 0, filed_date: '2025-10-01' }],
  appeals: [{ arn: 'AD-APL', orderRef: 'ZD1', status: 'Appeal Submitted', paid: { cgst: { tx: 25487, intr: 0, pen: 0, fee: 0, oth: 0, tot: 25487 }, sgst: { tx: 25487, intr: 0, pen: 0, fee: 0, oth: 0, tot: 25487 }, igst: { tx: 0 }, cess: { tx: 0 } } }],
};

const r = T.computeT15(base);
eq('15A claimed = AA1 + AA2 (AA3 withdrawn, AA4 deficiency memo, AA5 filed last FY, AA6 no RFD-01)', r.figures.refundClaimed, cell({ c: 1238806, s: 1238806 }));
eq('15B sanctioned = AA1 RFD-06 gross + AA2 RFD-04 provisional', r.figures.refundSanctioned, cell({ c: 1024925 + 90000, s: 1024925 + 90000 }));
eq('15C rejected = AA1 inadmissible', r.figures.refundRejected, cell({ c: 113881, s: 113881 }));
eq('15D pending = AA2 claimed less provisional', r.figures.refundPending, cell({ c: 10000, s: 10000 }));
eq('AA6 flagged: no head-wise claim', r.warnings.some((w) => w.startsWith('Refund AA6') && /head-wise claim/.test(w)), true);
eq('AA3 / AA4 left out with a reason', r.refunds.filter((l) => !l.included && /Withdrawn|Deficiency/.test(l.note ?? '')).map((l) => l.arn), ['AA3', 'AA4']);
eq('15E = the DRC-07 issued in the FY (ZD1); ZD2 has no heads, ZD3 last FY', r.figures.demandTotal, cell({ c: 254865, s: 254865, interest: 590980, penalty: 509730 }));
eq('15F = APL-01 pre-deposit + DRC-03 on the case (recorded pre-deposit not counted twice)', r.figures.demandPaid, cell({ c: 25487 + 8000, s: 25487 + 8000, interest: 4000 }));
eq('15G = E − F', r.figures.demandPending, cell({ c: 254865 - 33487, s: 254865 - 33487, interest: 586980, penalty: 509730 }));
eq('ZD2 flagged: heads not read', r.warnings.some((w) => w.startsWith('Order ZD2')), true);

// A live RFD-06 after a provisional refund: gross is only what it adds to the RFD-04 (claimed 81,449, provisional 73,304.10, gross 8,144.90).
const live06 = { case_id: 'AA7', folder_section: 'ORDRS', raw_json: { refdt: '04-12-2025', sdtls: { sancordervo: { sancamtdtl: {
  igst: { clmamt: { tax: 81449, intr: '0' }, grsamt: { tax: '8144.90' }, provamt: { tax: '73304.10' }, inadmamt: { tax: 0 } },
  cgst: { clmamt: { tax: 0 } }, sgst: { clmamt: { tax: 0 } }, cess: { clmamt: { tax: 0 } } } } } } };
const nil01 = { case_id: 'AA8', folder_section: 'APLCN', raw_json: { formNo: 'GST RFD-01', nilFile: true, formDesc: 'NIL Refund Application', ttlRfdAmt: '0.00', toRetPrd: '202411' } };
const lv = T.computeT15({ ...base, financialYear: '2025-26', refunds: [
  { arn: 'AA7', refund_type: 'EXPWP', status: 'Refund Sanctioned', claimed_amount: 81449, filed_date: '2025-12-04' },
  { arn: 'AA8', refund_type: 'EXPWP', status: 'Refund Application filed', claimed_amount: 0, filed_date: '2025-04-16' }], folder: [live06, nil01] });
eq('RFD-06 sanctioned = gross + provisional', lv.figures.refundSanctioned.i, 81449);
eq('nil refund application: left out, no warning', [lv.refunds[1].included, lv.warnings.length], [false, 0]);

// Basis "of the FY": refunds by their tax period, demands by their dispute year.
const o = T.computeT15({ ...base, basis: 'of_fy', financialYear: '2025-26' });
eq('of_fy 2025-26: AA5 (period 03/2026) claimed', o.figures.refundClaimed, cell({ c: 4500, s: 4500 }));
eq('of_fy 2025-26: no DRC-07 for FY 2025-26', o.figures.demandTotal, cell({}));
const o2 = T.computeT15({ ...base, basis: 'of_fy', financialYear: '2019-20' });
eq('of_fy 2019-20: the 2019-20 order', T.cellTotal(o2.figures.demandTotal), 1610440);

// Payments never exceed the order.
const big = T.computeT15({ ...base, appeals: [{ ...base.appeals[0], paid: { cgst: { tx: 999999 }, sgst: { tx: 999999 } } }] });
eq('15F capped at E per head', big.figures.demandPaid.c, 254865);
eq('15G not negative', big.figures.demandPending.c, 0);

// Statuses and amounts as the Notices & Litigation tab reads them (ledger from loadRefundLedger / moneyOf).
const L = (p) => ({ outcome: 'Sanctioned', stateLabel: null, claimed: 0, sanctioned: 0, appealed: 0, rejected: 0, awaiting: 0, withdrawn: 0, unread: 0, refiledAs: null, onAppealOf: null, nil: false, ...p });
const ledgerRun = (refunds, folder = base.folder) => T.computeT15({ ...base, refunds, folder });
const lg = ledgerRun([
  // Part rejected: tab's amounts equal the RFD-06's, so its own heads are used.
  { ...base.refunds[0], ledger: L({ outcome: 'Part rejected', claimed: 2277612, sanctioned: 2049850, rejected: 227762 }) },
  // With the officer: whole claim awaiting (the tab reads no provisional on this one).
  { ...base.refunds[1], ledger: L({ outcome: 'With the officer', claimed: 200000, awaiting: 200000 }) },
  // Rejected then allowed on appeal: 15B, split by the claim.
  { ...base.refunds[4], filed_date: '2026-04-30', ledger: L({ outcome: 'Allowed on appeal', claimed: 9000, appealed: 9000 }) },
  // EXPWP with no RFD-01: IGST.
  { arn: 'AB1', refund_type: 'EXPWP', status: 'Refund Sanctioned', claimed_amount: 3000, filed_date: '2026-05-01', ledger: L({ claimed: 3000, sanctioned: 3000 }) },
  // Deficiency memo re-filed, deficiency not re-filed, refund on an appeal order, nil, withdrawn.
  { arn: 'AB2', refund_type: 'EXPWOP', status: 'Deficiency Memo Issued', claimed_amount: 7000, filed_date: '2026-06-01', ledger: L({ outcome: 'Re-filed', claimed: 7000, refiledAs: 'AB9' }) },
  { arn: 'AB3', refund_type: 'EXPWOP', status: 'Deficiency Memo Issued', claimed_amount: 7000, filed_date: '2026-06-01', ledger: L({ outcome: 'Needs action', claimed: 7000, awaiting: 7000 }) },
  { arn: 'AB4', refund_type: 'EXPWOP', status: 'Refund Sanctioned', claimed_amount: 9000, filed_date: '2026-07-01', ledger: L({ claimed: 9000, sanctioned: 9000, onAppealOf: 'AA5' }) },
  { arn: 'AB5', refund_type: 'EXPWP', status: 'Refund Application filed', claimed_amount: 0, filed_date: '2026-07-01', ledger: L({ outcome: 'Nil application', nil: true }) },
  { arn: 'AB6', refund_type: 'EXPWP', status: 'Refund Application Withdrawn', claimed_amount: 500, filed_date: '2026-07-01', ledger: L({ outcome: 'Withdrawn', claimed: 500, withdrawn: 500 }) },
  // Decided, order not read: claimed counted, unread flagged.
  { arn: 'AB7', refund_type: 'EXPWP', status: 'Refund Sanctioned', claimed_amount: 1000, filed_date: '2026-07-01', ledger: L({ claimed: 1000, unread: 1000 }) },
], [...base.folder, rfd01('AA5b', 4500, '30/04/2026 10:00:00')].map((f) => (f.case_id === 'AA5b' ? { ...f, case_id: 'AA5' } : f)).filter((f) => !(f.case_id === 'AA5' && f.raw_json.toRetPrd === '202603')));
const inc = lg.refunds.filter((l) => l.included).map((l) => l.arn);
eq('ledger: counted refunds', inc, ['AA1', 'AA2', 'AA5', 'AB1', 'AB7']);
eq('ledger: 15A claimed', lg.figures.refundClaimed, cell({ i: 3000 + 1000, c: 1138806 + 100000 + 4500, s: 1138806 + 100000 + 4500 }));
eq('ledger: 15B sanctioned = RFD-06 heads + allowed on appeal + EXPWP IGST', lg.figures.refundSanctioned, cell({ i: 3000, c: 1024925 + 4500, s: 1024925 + 4500 }));
eq('ledger: 15C rejected = RFD-06 inadmissible', lg.figures.refundRejected, cell({ c: 113881, s: 113881 }));
eq('ledger: 15D pending = awaiting with the officer', lg.figures.refundPending, cell({ c: 100000, s: 100000 }));
eq('ledger: outcome word carried', lg.refunds.find((l) => l.arn === 'AA1').outcome, 'Part rejected');
eq('ledger: AB2 re-filed, AB3 deficiency, AB4 on appeal, AB5 nil, AB6 withdrawn left out',
  ['AB2', 'AB3', 'AB4', 'AB5', 'AB6'].map((a) => lg.refunds.find((l) => l.arn === a)?.included), [false, false, false, false, false]);
eq('ledger: AB3 flagged as not a claim until re-filed', lg.warnings.some((w) => /AB3/.test(w) && /not a claim until/.test(w)), true);
eq('ledger: AB7 unread flagged', lg.warnings.some((w) => /AB7/.test(w) && /not read/.test(w)), true);
eq('allocHeads splits by the claim, rounding to the largest head', T.allocHeads(100, cell({ c: 1, s: 2 })), cell({ c: 33.33, s: 66.67 }));

// Fallback (no ledger): a rejected refund with no order figures is all rejected.
const rj = T.computeT15({ ...base, refunds: [{ arn: 'AC1', refund_type: 'EXPWOP', status: 'Refund Rejected', claimed_amount: 4000, filed_date: '2026-06-01' }],
  folder: [rfd01('AC1', 2000, '01/06/2026 10:00:00')] });
eq('fallback: rejected status, no order = all rejected', rj.figures.refundRejected, cell({ c: 2000, s: 2000 }));

// Stored figures round to the rupee; typed-over cells are counted.
const doc = T.t15ForDoc(r.figures);
eq('typed over: none when the doc holds what was applied', T.typedOverCount(doc, doc), 0);
eq('typed over: one cell changed', T.typedOverCount({ ...doc, refundClaimed: { ...doc.refundClaimed, i: 5 } }, doc), 1);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll Table 15 checks passed');
process.exit(failed ? 1 : 0);

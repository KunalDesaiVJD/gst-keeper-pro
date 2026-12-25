#!/usr/bin/env node
// Rule 86B (src/lib/gstr9/rule86b.ts, §24 of docs/GSTR9_9C_WORKINGS.md): month by month, the exceptions and
// the cash short, from GSTR-3B summaries shaped as the portal returns them (tt_val, sup_details, intr_ltfee).
//
//   node scripts/verify-gstr9-rule86b.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({ entryPoints: [path.join(root, 'src/lib/gstr9/rule86b.ts')], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@': path.join(root, 'src') } });
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let failed = 0;
const eq = (label, got, want) => { const ok = Math.abs(got - want) < 0.011; if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`); };
const is = (label, got) => { if (!got) failed += 1; console.log(`${got ? 'ok  ' : 'FAIL'} ${label}`); };
const tot = (t) => t.i + t.c + t.s + t.x;

const fy = '2025-26';
// A summary: value, CGST = SGST = tax/2, cash and credit as the portal totals them.
const sum = ({ value, tax, cash, itc, rcm = 0, fee = 0, tt = true }) => ({
  sup_details: {
    osup_det: { txval: value, iamt: 0, camt: tax / 2, samt: tax / 2, csamt: 0 },
    osup_zero: { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    isup_rev: { txval: rcm * 5, iamt: 0, camt: rcm / 2, samt: rcm / 2, csamt: 0 },
  },
  intr_ltfee: { intr_details: { iamt: 0, camt: 0, samt: 0, csamt: 0 }, ltfee_details: { iamt: 0, camt: fee / 2, samt: fee / 2, csamt: 0 } },
  ...(tt ? { tt_val: { tt_pay: 0, tt_csh_pd: cash, tt_itc_pd: itc } } : {}),
});
const ret = (period, s) => R.read3bForR86b(s, period);

// 1. Parse: cash for output = cash − RCM − fee.
const p = ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 1_000 + 500, itc: 10_800_000 - 1_000, rcm: 1_000, fee: 500 }));
eq('value read', p.value, 60_000_000); eq('output tax read', tot(p.outTax), 10_800_000); eq('rcm read', p.rcm, 1_000); eq('fee read', p.interestFee, 500);

// 2. A company (PAN C) paying all by credit in a ₹6 crore month; another month below ₹50 lakh.
const base = { financialYear: fy, gstin: '24AABCP1234A1Z5', legalName: 'PBW BEARINGS PRIVATE LIMITED', refunds: [] };
let r = R.computeRule86B({ ...base, returns: [
  ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 })),
  ret('05/2025', sum({ value: 4_000_000, tax: 720_000, cash: 0, itc: 720_000 })),
] });
is('crossed', r.crossed);
eq('Apr short = 1% of 1.08 Cr', tot(r.months[0].shortfall), 108_000);
is('Apr status short', r.months[0].status === 'short');
is('May below', r.months[1].status === 'below');
is('split over CGST / SGST', Math.abs(r.shortfall.c - 54_000) < 0.01 && Math.abs(r.shortfall.s - 54_000) < 0.01);
eq('interest days 20 May 2025 → 31 Dec 2026', r.months[0].interestDays, 590);
eq('interest 18% × 590/365', tot(r.interest), Math.round(108_000 * 0.18 * 590 / 365 * 100) / 100);
is('AI asked (PAN C, short)', r.needsEntityAi);
is('Jun not pulled is a gap', r.gaps.some((g) => g.startsWith('Jun 2025')) === true);

// 3. The AI says PSU: whole year lifted.
r = R.computeRule86B({ ...base, returns: [ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 }))],
  doc: { entity: { kind: 'psu', reason: 'State owned', confidence: 'high', at: 'x', name: 'PBW BEARINGS PRIVATE LIMITED' } } });
eq('PSU: nothing short', tot(r.shortfall), 0); is('PSU: year exception', r.yearException?.key === 'e');
// A reading of another name is read again.
r = R.computeRule86B({ ...base, returns: [ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 }))],
  doc: { entity: { kind: 'psu', reason: 'x', confidence: 'high', at: 'x', name: 'OLD NAME' } } });
is('other name: read again', r.needsEntityAi && tot(r.shortfall) > 0);

// 4. A firm (PAN F) is never asked; Government (PAN G) lifts it.
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: [ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 }))] });
is('firm: no AI', !r.needsEntityAi); eq('firm short', tot(r.shortfall), 108_000);
r = R.computeRule86B({ ...base, gstin: '24AAAGM1234A1Z5', returns: [ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 }))] });
eq('Government PAN: nothing short', tot(r.shortfall), 0);

// 5. Exception (d): April paid 3% in cash, May all credit; cumulative still above 1% in May.
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: [
  ret('04/2025', sum({ value: 60_000_000, tax: 10_000_000, cash: 300_000, itc: 9_700_000 })),
  ret('05/2025', sum({ value: 60_000_000, tax: 10_000_000, cash: 0, itc: 10_000_000 })),
  ret('06/2025', sum({ value: 60_000_000, tax: 10_000_000, cash: 0, itc: 10_000_000 })),
  ret('07/2025', sum({ value: 60_000_000, tax: 10_000_000, cash: 0, itc: 10_000_000 })),
] });
is('Apr within', r.months[0].status === 'within' || r.months[0].status === 'cumulative_cash');
is('May covered by cumulative cash (1.5%)', r.months[1].status === 'cumulative_cash');
is('Jun: 1.0% exactly is not above 1%', r.months[2].status === 'short');
eq('Jun short = 1% of its tax', tot(r.months[2].shortfall), 100_000);
is('Jul short', r.months[3].status === 'short');

// 6. Cash for output read from the cash side when the totals do not tie (credit over-reported).
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: [ret('04/2025', sum({ value: 55_000_000, tax: 5_000_000, cash: 7_000_000, itc: 12_000_000, rcm: 4_500_000 }))] });
is('does not tie', r.months[0].ties === false);
eq('cash for output 25L', r.months[0].cashUsed, 2_500_000);
eq('nothing short', tot(r.shortfall), 0);

// 7. Refund above ₹1 lakh (inverted duty) sanctioned in FY 2024-25 lifts it; one rejected or of another year does not.
const ref = (o) => ({ arn: 'AA24', refundType: 'INVITC', status: 'Refund Sanctioned', filedDate: '2024-08-02', claimed: 2_740_768, sanctioned: null, ...o });
const apr = [ret('04/2025', sum({ value: 60_000_000, tax: 10_800_000, cash: 0, itc: 10_800_000 }))];
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr, refunds: [ref({})] });
eq('refund lifts', tot(r.shortfall), 0);
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr, refunds: [ref({ status: 'Refund Rejected' }), ref({ filedDate: '2025-06-01' }), ref({ refundType: 'EXPWP' }), ref({ claimed: 90_000 })] });
eq('rejected / later / with payment / small: no lift', tot(r.shortfall), 108_000);
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr, refunds: [ref({ filedDate: '2024-02-15', refundType: 'EXPWOP', status: 'Refund Sanctioned Partially' })] });
eq('filed 15 Feb 2024 (within 60 days of FY 2024-25), partly sanctioned: lifts', tot(r.shortfall), 0);

// 8. Recorded income-tax exception lifts it; taken off, it is back.
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr, doc: { recorded: { kind: 'income_tax', note: 'Partners A and B, ITR acks', by: 'Kunal', at: '2026-12-18T10:00:00Z' } } });
eq('income tax recorded: nothing short', tot(r.shortfall), 0);

// 8b. The client's decision not to pay (25 Dec 2026): still worked, not carried, not an exception.
const cd = { mailDate: '2026-12-24', mailFrom: 'accounts@client.example', mailSubject: 'Rule 86B', note: 'Does not wish to pay the shortfall', by: 'Kunal', at: '2026-12-25T05:00:00Z' };
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr, clientDecision: cd });
is('client decision: shortfall still worked', tot(r.shortfall) > 0);
is('client decision: not carried', r.carried === false && r.clientDecision !== null);
is('client decision: no exception met', r.yearException === null && r.exceptions.every((e) => e.met !== true));
is('client decision: summary says so', /client chose not to pay/.test(r.summary));
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: apr });
is('no decision: carried', r.carried === true);

// 9. Before 1 Jan 2021; summaries without tt_val; quarterly.
r = R.computeRule86B({ ...base, financialYear: '2020-21', gstin: '24AAAFM1234A1Z5', returns: [ret('04/2020', sum({ value: 60_000_000, tax: 10_000_000, cash: 0, itc: 10_000_000 }))] });
is('Apr 2020 before the rule', r.months[0].status === 'before_rule' && tot(r.shortfall) === 0);
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', returns: [ret('04/2025', sum({ value: 60_000_000, tax: 10_000_000, cash: 0, itc: 0, tt: false }))] });
is('no tt_val: no_split gap, nothing carried', r.months[0].status === 'no_split' && tot(r.shortfall) === 0 && r.gaps.length > 0);
r = R.computeRule86B({ ...base, gstin: '24AAAFM1234A1Z5', quarterlyEnds: ['jun', 'sep', 'dec', 'mar'], returns: [ret('06/2025', sum({ value: 9_000_000, tax: 10_000_000, cash: 0, itc: 10_000_000 }))] });
is('quarter of 90L: not split, not carried', r.months[2].status === 'quarterly_unknown' && tot(r.shortfall) === 0);
is('Apr / May of the quarter judged with it', r.months[0].status === 'below');

// 10. Not loaded yet: nothing.
r = R.computeRule86B({ ...base });
is('not loaded: nothing', !r.loaded && tot(r.shortfall) === 0 && r.gaps.length === 0);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll Rule 86B checks passed.');
process.exit(failed ? 1 : 0);

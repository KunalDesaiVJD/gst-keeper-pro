#!/usr/bin/env node
// The figures in a GSTR-9 / 9C remark against its difference (Kunal, 25 Dec 2026): src/lib/gstr9/remarkTally.ts,
// docs/GSTR9_9C_WORKINGS.md §37. The remarks are made up in the shapes staff write them; no client's words or figures.
//
//   node scripts/verify-gstr9-remark-tally.mjs
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const T = await load('src/lib/gstr9/remarkTally.ts');
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const v = (t = 0, i = 0, c = 0, s = c, x = 0) => ({ t, i, c, s, x });
const value = (remark, t) => T.tallyRemark(remark, { diff: v(t), hasTax: false, hasTaxable: true }, 10);
const tax = (remark, i, c, s = c) => T.tallyRemark(remark, { diff: v(0, i, c, s), hasTax: true, hasTaxable: false }, 10);
const both = (remark, t, i, c) => T.tallyRemark(remark, { diff: v(t, i, c), hasTax: true, hasTaxable: true }, 10);
const amounts = (r) => T.figuresIn(r).map((f) => f.sign * f.amount);

// Reading amounts, and what is not one.
is('Indian and plain grouping, /- and RS', amounts('Rs. 1,03,10,250/- and 2500.50, 610 RS.'), [10310250, 2500.5, 610]);
is('lakh and crore', amounts('₹ 72.5 lakh and Rs 1.2 crore'), [7250000, 12000000]);
is('dates, FY, months', amounts('Entry of 25-01-2026 in FY 2025-26, claimed in Nov-25, SEPT.25 and Jan 2026, 17.06.2025'), []);
is('bill, ARN, unit and form numbers', amounts('Invoice no. AB/2526/41, Bill No.XYZ2501234, Inv: 118 & 205, Office No. 77, ARN AD240100000001H, DRC-03, GSTR 3B, Rule 42 & 43, Table 14, C-0502, 4(B)(2)'), []);
is('a bill number list with commas', amounts('invoice no 214,226 and Invoice No. R-25-26/61,62,63'), []);
is('a rate is not an amount', amounts('rate change from 1.5% to 7.5 percent'), []);
is('list numbers', amounts('1. Rs. 4,00,000 refund\n2). Rs. 20,00,000 refund'), [400000, 2000000]);
is('an amount before a month keeps its paise', amounts('IGST 152480.80 MARCH.26 credit notes'), [152480.8]);

// GSTR-9C turnover (5R): Less / Add, totals, rounding.
const walk = 'Less: receivable from members Rs.7,00,10,500.\nAdd: advance received Rs.60,10,000.\nLess: refund Rs.15,00,000.\nLess: Kasar / Vatav Rs.1.';
is('Less / Add walk', value(walk, 65500500.67)?.status, 'tallies');
is('with its own total, not added again', value(`${walk}\nTotal is Rs.6,55,00,501.`, 65500500.67)?.status, 'tallies');
const off = value(walk, 65400500.67);
is('the same walk after the difference moves', [off?.status, off?.rows[0].left], ['differs', -100000.33]);
const extra = value('Less: turnover after BU Rs.40,00,000\nAdd: portion not received Rs.35,60,000\nAdd: capital gain Rs.41,300\nAdd: cheque return Rs.81,00,000\nTotal : Rs.77,01,300.', 7660000);
is('names the figure that does not belong', [extra?.status, /without 41,300\.00/.test(extra?.hint ?? '')], ['differs', true]);
// One figure beside a head and one bare: the remark comes to both, and the extra one is named (31 Dec 2026).
const two = 'CGST/SGST Rs. 3000 claimed in next FY and Rs. 5000.5 not claimed';
const twoFig = tax(two, 0, -5000.5);
is('a bare figure that is the difference is counted in what the remark says', [twoFig?.status, twoFig?.short, twoFig?.rows[0].said, /without 3,000\.00/.test(twoFig?.hint ?? '')], ['differs', 'Remark over by 3,000.00', 8000.5, true]);
const c12 = { key: 'gstr9c.12F', diff: { t: 0, i: -40, c: -9000.5, s: -9000.5, x: 0 }, hasTax: true, hasTaxable: false, explained: { residual: { t: 0, i: 0, c: -5000.5, s: -5000.5, x: 0 } }, takenOff: { where: 'row 12C (claimed in the next FY)', amount: { t: 0, i: 0, c: 3000, s: 3000, x: 0 } }, justification: { text: two } };
is('... already taken off in 12C: said', /^3,000\.00 is already taken off in row 12C/.test(T.tallyLine(c12, 10)?.hint ?? ''), true);
is('... and without it the remark tallies', T.tallyLine(c12, 10, 'CGST Rs. 5,000.50 and SGST Rs. 5,000.50 not claimed')?.status, 'tallies');
is('a stray 666', [value('Rs. 25,40,000 not yet received and Rs. 6,10,000 excess. Also, 666 Kasar Vatav', 3150000.33)?.short], ['Remark over by 665.67']);
is('points that do not come to the total written', /points come to/.test(value('Add: sale Rs. 1,00,000\nAdd: rent Rs. 20,000\nTotal Rs. 1,50,000', 150000)?.hint ?? ''), true);
is('remaining difference without an amount', value('Difference of Rs.3,45,600 due to interest income and remaining difference due to income of an earlier year', 2100000)?.status, 'partly');
is('lakhs written round', value('Advance of 72.5 lakh', 7248000)?.status, 'tallies');

// Tax heads.
is('(CGST+SGST) is each head', tax('• 1,20,345.60 (CGST+SGST) PY ITC\n• 80,250.40 (IGST) PY ITC\n• 3,10,500 (IGST) next FY', -390750.4, -120345.6)?.status, 'tallies');
const typo = tax('• 1,20,345.60 (CGST+SGST) PY ITC\n• 80,250.40 (IGST) PY ITC\n• 3,10,500 (IGST) next FY', -393697.4, -120345.6);
is('only the wrong head is short', typo?.rows.filter((r) => !r.ok).map((r) => [r.head, r.left]), [['i', 2947]]);
const igst = tax('IGST of 4120 adjustment of FY 24-25 paid through GSTR-3B of Oct-25.', -4119.98, 28410.5);
is('IGST right, CGST / SGST not named', [igst?.status, igst?.rows.map((r) => r.ok)], ['partly', [true, false]]);
is('one figure for CGST and SGST together', tax('Paid Rs. 1,80,420.60 extra', 0, 90210.3)?.status, 'tallies');
is('paid less to pay', tax('Rs. 52,000 last year tax paid and Rs. 21,000 to be paid through DRC 03', 0, 31000)?.status, 'tallies');
is('two figures, one for each head', tax('1. ITC of rs. 2840 reversed twice.\n2. The bill of ₹17,406.25 was ineligible.', 2840, 17406.25)?.status, 'tallies');
is('taxable value at a GST rate', tax('Freight income of Rs. 1500 not shown', 0, 135)?.status, 'tallies');
is('tax on the value, a few rupees off', tax('RCM amt 6000 not paid', 0, 537.25)?.status, 'tallies');
is('interest is not part of it', tax('IGST Rs. 1,94,400 paid with interest 88,140/-', 194400, 0)?.status, 'tallies');
is('a near tax is not passed on a big figure', tax('Taxable value Rs. 10,80,005.50 and IGST Rs. 1,94,400.99', -194352.37, 0)?.status, 'differs');
is('a few rupees on a small head are not rounding', tax('15.40 RS. debit note', 0, 12.5, 12.5)?.status, 'differs');
is('value and tax of one supply', both('Taxable value 8000 shown in June', 8000, 0, 720)?.status, 'tallies');

// Uncertain or silent remarks never read as a mismatch.
is('no amount', tax('RCM pending, will be paid through DRC 03', 0, 500)?.status, 'no_figure');
is('a bare number is left to a person', tax('ITC of 515 reversed at that time', 548.30, 0)?.status, 'unclear');
is('nothing to compare within the tolerance', tax('Rs. 5,000 of ITC', 0, 4), null);
is('only mismatches ask for a look', ['no_figure', 'unclear', 'tallies', 'partly', 'differs'].map((status) => T.tallyNeedsLook({ status })), [false, false, false, true, true]);

// The whole a reversal is part of is told, not added (31 Dec 2026, §78).
const whole = 'The total ITC availed up to the BU date amounted to ₹8,00,000 each under CGST and SGST, and ₹20,000 under IGST. Out of the above, ITC of ₹6,00,000 each under CGST and SGST, and ₹15,000 under IGST, was reversed, which is 75% of the area.';
is('out of the above: only the part counts', tax(whole, 15000, 600000)?.status, 'tallies');
is('and what is left is named', tax(whole, 15000, 650000)?.short, 'Remark short by 50,000.00');
is('of which', tax('ITC of CGST Rs 9,000 and SGST Rs 9,000 was taken, of which CGST Rs 4,000 and SGST Rs 4,000 was reversed', 0, 4000)?.status, 'tallies');
is('the part after it ends there: nothing to set aside', tax('CGST Rs 4,000 and SGST Rs 4,000 reversed out of the above', 0, 4000)?.status, 'tallies');

// On the working: a warning that moves nothing, with the figure of now.
const docs = D.emptyDocs();
docs.gstr9c.t5A = 100000;
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const line = (d) => E.computeWorkings(d, ctx).diffs.find((x) => x.key === 'gstr9c.5R');
const text = 'Unbilled revenue Rs. 1,00,000';
docs.justifications.lines['gstr9c.5R'] = { text, diffAt: line(docs).diff, by: null, at: '2026-12-25T00:00:00Z' };
docs.gstr9c.t6Reasons = text;
is('5R tallies', T.tallyLine(line(docs), 10)?.status, 'tallies');
const wrong = structuredClone(docs);
wrong.gstr9c.t6Reasons = wrong.justifications.lines['gstr9c.5R'].text = 'Unbilled revenue Rs. 90,000';
is('5R short by 10,000, and still closed (warning only)', [T.tallyLine(line(wrong), 10)?.short, line(wrong).open], ['Remark short by 10,000.00', false]);
const moved = structuredClone(docs);
moved.gstr9c.t5A = 150000;
is('the figure moved: compared with the new difference', T.tallyLine(line(moved), 10)?.short, 'Remark short by 50,000.00');
is('the 9C JSON and the engine never read the tally', ['gstr9cJson.ts', 'engine.ts', 'signoffFlow.ts', 'linkedReasons.ts'].some((f) => /remarkTally/.test(readFileSync(path.join(root, 'src/lib/gstr9', f), 'utf8'))), false);

console.log(failed ? `\n${failed} failed` : '\nAll remark tally checks passed');
process.exit(failed ? 1 : 0);

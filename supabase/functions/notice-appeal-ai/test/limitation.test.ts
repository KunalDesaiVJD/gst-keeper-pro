// notice-appeal-ai: the limitation calculator, the section 75 checks and the burden of section 155 (§43).
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { computedGrounds, fyOf, fysIn, isItcCase, itcBurden, limitationTest, limitationYear, s75Checks, sectionOf, shiftMonths } from '../limitation.ts';

Deno.test('limitation: months back and forth keep the month end', () => {
  assertEquals(shiftMonths('2024-04-30', -3), '2024-01-31', 'notification 56/2023: order by 30 April 2024, notice by 31 January 2024');
  assertEquals(shiftMonths('2024-08-31', -3), '2024-05-31');
  assertEquals(shiftMonths('2023-12-31', -3), '2023-09-30', 'notification 9/2023: FY 2017-18 notice by 30 September 2023');
  assertEquals(shiftMonths('2025-12-31', 42), '2029-06-30', 'section 74A(2), FY 2024-25');
  assertEquals(shiftMonths('2020-02-05', 36), '2023-02-05');
  assertEquals(shiftMonths('2024-03-15', -6), '2023-09-15');
});

Deno.test('limitation: financial years and sections read from the record', () => {
  assertEquals(fyOf('2019-20'), '2019-20');
  assertEquals(fyOf('FY 2019-2020'), '2019-20');
  assertEquals(fyOf('2019/20'), '2019-20');
  assertEquals(fyOf('2019-07-31'), '2019-20');
  assertEquals(fyOf('2020-03-31'), '2019-20');
  assertEquals(fyOf('2019-25'), null);
  assertEquals(fysIn('2018-19, 2019-20'), ['2018-19', '2019-20']);
  assertEquals(sectionOf(['73(9)'], '2019-20'), '73');
  assertEquals(sectionOf(['Section 74 of the CGST Act'], '2019-20'), '74');
  assertEquals(sectionOf([null, '74A(5)'], '2023-24'), '74A');
  assertEquals(sectionOf(['73'], '2024-25'), '74A', 'FY 2024-25 on is section 74A whatever the paper says');
  assertEquals(sectionOf([], '2020-21'), null);
});

Deno.test('limitation: the notified extensions of section 73 (13/2022, 9/2023, 56/2023)', () => {
  assertEquals(limitationYear('2017-18')?.s73_order_by, '2023-12-31');
  assertEquals(limitationYear('2018-19')?.s73_order_by, '2024-04-30');
  assertEquals(limitationYear('2019-20')?.s73_order_by, '2024-08-31');
  // A year the table does not hold follows the statute from 31 December of the next year.
  assertEquals(limitationYear('2026-27')?.s74a_scn_by, '2031-06-30');
  // The database's row wins.
  assertEquals(limitationYear('2019-20', [{ fy: '2019-20', annual_return_due: '2021-03-31', s73_order_by: '2024-06-30' }])?.s73_order_by, '2024-06-30');

  const ok = limitationTest({ fy: '2019-20', section: '73', scnDate: '2024-05-20', orderDate: '2024-08-28' })!;
  assertEquals(ok.scn_by, '2024-05-31');
  assertEquals(ok.order_by, '2024-08-31');
  assertEquals(ok.statutory_order_by, '2024-03-31');
  assertEquals(ok.scn_in_time, true);
  assertEquals(ok.order_in_time, true);
  assert(ok.findings.some((f) => f.includes('stands only by the extension of section 168A, notifications 9/2023 and 56/2023')), 'a ground on the extension itself is flagged');

  const late = limitationTest({ fy: '2018-19', section: '73', scnDate: '2024-02-10', orderDate: '2024-04-29' })!;
  assertEquals(late.scn_by, '2024-01-31');
  assertEquals(late.scn_in_time, false);
  assert(late.findings.some((f) => f.includes('time barred and the proceedings without jurisdiction')));

  const orderLate = limitationTest({ fy: '2020-21', section: '73', scnDate: '2024-11-01', orderDate: '2025-03-10' })!;
  assertEquals(orderLate.order_in_time, false);
  assert(orderLate.findings.some((f) => f.includes('deemed concluded (section 75(10))')));
});

Deno.test('limitation: section 74 (six months, five years) and the fall back to section 73', () => {
  const t = limitationTest({ fy: '2019-20', section: '74', scnDate: '2025-07-15', orderDate: '2026-02-10' })!;
  assertEquals(t.order_by, '2026-03-31');
  assertEquals(t.scn_by, '2025-09-30');
  assertEquals(t.scn_in_time, true);
  assertEquals(t.order_in_time, true);
  const fallback = t.findings.find((f) => f.includes('section 75(2)'))!;
  assertStringIncludes(fallback, 'a notice by 31 May 2024 and an order by 31 August 2024');
  assertStringIncludes(fallback, 'time barred, a ground to plead');
});

Deno.test('limitation: section 74A from FY 2024-25', () => {
  const t = limitationTest({ fy: '2024-25', section: null, scnDate: '2029-07-01', orderDate: '2030-05-01' })!;
  assertEquals(t.section, '74A');
  assertEquals(t.scn_by, '2029-06-30');
  assertEquals(t.scn_in_time, false);
  assertEquals(t.order_by, '2030-07-01');
  assertEquals(t.order_in_time, true);
});

Deno.test('section 75 and section 155 from the record; a refund order gets none', () => {
  const ctx = {
    appeal: { order_date: '2024-08-20', disputed_total: 250000 },
    order: { financial_year: '2019-20', section_of_law: '73(9)', amount_of_demand: 250000, reading: 'Input tax credit of a cancelled supplier disallowed.' },
    notices: [
      { form_code: 'DRC-01A', issue_date: '2024-01-10' },
      { form_code: 'DRC-01', issue_date: '2024-05-02', amount_of_demand: 200000, section_of_law: '73' },
    ],
    issues: [{ issue_code: 'ITC_CANCELLED_SUPPLIER' }],
    documents: [{ title: 'Purchase invoices', evidence: 'invoices' }, { title: 'Bank statement', evidence: 'payment proof' }],
  };
  const s75 = s75Checks(ctx);
  assert(s75.some((x) => x.startsWith('Section 75(7)') && x.includes('Rs. 2,50,000 against Rs. 2,00,000')));
  assert(s75.some((x) => x.startsWith('Section 75(4)')), 'no hearing on record');
  assertEquals(s75Checks({ ...ctx, notices: [{ ...ctx.notices[1], hearing_date: '2024-06-01' }], order: { ...ctx.order, amount_of_demand: 150000 }, appeal: {} }).length, 0);

  assert(isItcCase(ctx));
  const itc = itcBurden(ctx);
  assertStringIncludes(itc[0], 'Section 155');
  assert(itc.some((x) => x.startsWith('tax invoices') && x.includes('on record (Purchase invoices')));
  assert(itc.some((x) => x.startsWith('proof of receipt') && x.includes('not on record')));
  assert(itc.some((x) => x.startsWith('Issue ITC_CANCELLED_SUPPLIER')));

  const all = computedGrounds(ctx);
  assertEquals(all.limitation.length, 1);
  assertEquals(all.limitation[0].scn_date, '2024-05-02', 'the DRC 01, never the DRC 01A');
  assertEquals(all.limitation[0].section, '73');
  assert(all.lines[0].startsWith('Limitation, computed from the record'));

  const refund = computedGrounds({ ...ctx, appeal: { subject: 'refund' } });
  assertEquals(refund.limitation.length + refund.s75.length + refund.itc.length, 0);
  assert(computedGrounds({ appeal: {}, order: {} }).lines[0].includes('could not be tested'));
});

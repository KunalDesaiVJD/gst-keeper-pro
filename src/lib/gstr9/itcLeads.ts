// Where an ITC difference comes from (Kunal, 30 Dec 2026: "extra intelligent"; docs/GSTR9_9C_WORKINGS.md §52).
//
// Staff find a cause by hunting for the same amount: in another month, on a bill, in a row of the GSTR-3B. This does the
// same over everything held. A lead is a pointer to look at, never a figure, never a reason and never a proof: an equal
// amount can be a coincidence, so an amount many suppliers share is not offered at all.

import { list } from './itcPlain';
import { FY_MONTHS, type MonthKey, type PortalMonth, type Tax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
type Head = (typeof HEADS)[number];
/** Below this an equal amount says nothing. */
const MIN = 10;
const NEAR = 1;

export interface LeadDoc {
  /** books = in the books, not in the GSTR-2B; not_booked = in the GSTR-2B, not in the books; 2b = in the pulled GSTR-2B. */
  src: 'books' | 'not_booked' | '2b';
  period: string;
  number: string;
  supplier: string;
  date: string | null;
  note?: 'credit' | 'debit';
  tax: Tax;
  /** books: the month it was reversed and taken again; not_booked: the month it was booked. */
  reversedIn?: string | null;
  reclaimedIn?: string | null;
  bookedIn?: string | null;
}
export interface LeadLine {
  /** apr … mar for a month's line; null for the year. */
  month: MonthKey | null;
  /** GSTR-3B less books, per head: + claimed more than the books. */
  gap: Tax;
}

const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const inWords = (p: string | null | undefined): string => (p && /^\d{2}\/\d{4}$/.test(p) ? `${M[Number(p.slice(0, 2)) - 1]} ${p.slice(3)}` : '');
export const monthOfFy = (m: MonthKey, fy: string): string => {
  const k = FY_MONTHS.indexOf(m);
  return `${M[(k + 3) % 12]} ${Number(fy.slice(0, 4)) + (k > 8 ? 1 : 0)}`;
};
const on = (t: Tax): Head[] => HEADS.filter((h) => Math.abs(t[h]) > NEAR);
const pick = (t: Tax, hs: readonly Head[]): Tax => ({ i: 0, c: 0, s: 0, x: 0, ...Object.fromEntries(hs.map((h) => [h, t[h]])) });
const size = (t: Tax) => Math.max(...HEADS.map((h) => Math.abs(t[h])));
/** Same amount on every head asked, whichever way each side carries its sign, `times` over. */
const same = (a: Tax, b: Tax, hs: readonly Head[], times = 1) => {
  const signs = new Set(hs.map((h) => Math.sign(a[h]) * Math.sign(b[h])));
  return signs.size === 1 && hs.every((h) => Math.abs(Math.abs(a[h]) - times * Math.abs(b[h])) <= NEAR);
};
/** Nothing on the other heads: a bill with IGST is not the cause of a CGST and SGST gap alone. */
const nothingElse = (t: Tax, hs: readonly Head[]) => HEADS.every((h) => hs.includes(h) || Math.abs(t[h]) <= NEAR);
const billKey = (d: LeadDoc) => `${d.number.toUpperCase().replace(/[^A-Z0-9]/g, '')}|${d.supplier.toUpperCase().slice(0, 8)}`;

function billWords(d: LeadDoc, all: LeadDoc[]): string {
  const what = `${d.note === 'credit' ? 'credit note' : d.note === 'debit' ? 'debit note' : 'bill'} ${d.number || '(no number)'} of ${d.supplier || 'a supplier'}`;
  const twin = all.filter((x) => billKey(x) === billKey(d));
  const led = twin.find((x) => x.src !== '2b');
  const b2 = twin.find((x) => x.src === '2b');
  const says: string[] = [];
  if (led?.src === 'books') {
    says.push(`in the books of ${inWords(led.period)} but not in that month's GSTR-2B`);
    if (led.reversedIn) says.push(`reversed in ${inWords(led.reversedIn)}`);
    says.push(led.reclaimedIn ? `taken again in ${inWords(led.reclaimedIn)}` : 'not shown as taken again');
  }
  if (led?.src === 'not_booked') says.push(`in the GSTR-2B of ${inWords(led.period)} but not in that month's books`, led.bookedIn ? `booked in ${inWords(led.bookedIn)}` : 'not shown as booked since');
  if (b2 && !(led?.src === 'not_booked' && led.period === b2.period)) says.push(`in the GSTR-2B of ${inWords(b2.period)}`);
  return `${what} (${says.join('; ')})`;
}

function billLead(gap: Tax, hs: Head[], docs: LeadDoc[]): string | null {
  for (const times of [1, 2]) {
    const hit = docs.filter((d) => size(d.tax) >= MIN && nothingElse(d.tax, hs) && same(gap, d.tax, hs, times) && (times === 1 || d.note === 'credit'));
    const bills = [...new Map(hit.map((d) => [billKey(d), d])).values()];
    if (!bills.length) continue;
    const amount = list(pick(gap, hs));
    if (times === 2) {
      return bills.length > 2 ? null : `${amount} is twice the tax on ${bills.map((b) => billWords(b, docs)).join(' and ')}: a credit note added where it had to be taken off gives this.`;
    }
    if (bills.length <= 3) return `${amount} is the tax on ${bills.map((b) => billWords(b, docs)).join(', or on ')}.`;
    // The same amount again and again from one supplier is a monthly bill; from many it means nothing.
    if (new Set(bills.map((b) => b.supplier.toUpperCase())).size === 1) return `${amount} is the tax on one bill of ${bills[0].supplier}, who bills this amount again and again: check which month's bill was missed or taken twice.`;
    return null;
  }
  return null;
}

/** What else held here carries the very amount of this difference. At most four, the most telling first. */
export function leadsFor(line: LeadLine, months: ReadonlyArray<{ month: MonthKey; gap: Tax }>, docs: LeadDoc[], portal: Partial<Record<MonthKey, PortalMonth>>, fy: string): string[] {
  const { gap, month } = line;
  const all = on(gap);
  if (!all.length || size(gap) < MIN) return [];
  const out: string[] = [];

  // Taken under the wrong head: the total agrees.
  if (Math.abs(gap.i) >= MIN && Math.abs(gap.i + gap.c + gap.s) <= NEAR && Math.abs(gap.c - gap.s) <= NEAR) {
    out.push(`The total tax agrees: IGST is ${gap.i > 0 ? 'over' : 'under'} by ${list(pick(gap, ['i'])).replace('IGST ', '')} and CGST with SGST the other way by the same amount, so ITC was put under the wrong head on one side.`);
  }

  // The whole difference first; when nothing carries it, IGST and CGST with SGST apart: two causes often sit in one month.
  const find = (hs: Head[]): string[] => {
    if (!hs.length || size(pick(gap, hs)) < MIN) return [];
    const got: string[] = [];
    const amount = list(pick(gap, hs));
    if (month) {
      const back = months.filter((m) => m.month !== month && same(gap, m.gap, hs) && Math.sign(gap[hs[0]]) !== Math.sign(m.gap[hs[0]]));
      if (back.length === 1) got.push(`${amount} is the other way round in ${monthOfFy(back[0].month, fy)}, so between the two months it evens out.`);
    } else {
      const from = months.filter((m) => same(gap, m.gap, hs) && Math.sign(gap[hs[0]]) === Math.sign(m.gap[hs[0]]));
      if (from.length === 1) got.push(`The whole of ${amount} is in ${monthOfFy(from[0].month, fy)}.`);
    }
    const bill = billLead(gap, hs, docs);
    if (bill) got.push(bill);
    const p = month ? portal[month] : undefined;
    if (p && month) {
      const rows: Array<[Tax | undefined, string]> = [
        [p.itc4b1, 'the ITC reversed in Table 4(B)(1)'], [p.itc4b2, 'the ITC reversed in Table 4(B)(2)'],
        [p.itc4dReclaim, 'the ITC taken again, Table 4(D)(1)'], [p.rcm, 'the reverse charge tax, Table 3.1(d)'],
      ];
      rows.forEach(([t, what]) => { if (t && size(t) >= MIN && nothingElse(t, hs) && same(gap, t, hs)) got.push(`${amount} is ${what} of the GSTR-3B of ${monthOfFy(month, fy)}: check that the books treat it the same way.`); });
    }
    return got;
  };
  const whole = find(all);
  out.push(...whole);
  const both = all.some((h) => h === 'i' || h === 'x') && all.some((h) => h === 'c' || h === 's');
  if (!whole.length && both) out.push(...find(all.filter((h) => h === 'i')), ...find(all.filter((h) => h === 'c' || h === 's')));
  return [...new Set(out)].slice(0, 4);
}

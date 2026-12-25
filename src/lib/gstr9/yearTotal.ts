// GSTR-9 workings: on Duties & Taxes (output, input) and RCM the year's total asks for the reason, not each month
// (Kunal, 25 Dec 2026; docs/GSTR9_9C_WORKINGS.md §36).
//
// The months stay on screen with their differences, and a reason on a month is optional. The year's line (dto.year,
// dti.year, rcm.year) is compulsory per tax head: heads never net against each other. A month closed by its own
// reason takes its difference off what the total still asks, so nothing explained month by month is asked again.
// No runtime imports, so node --experimental-strip-types scripts can load it.

import type { Tax, ValTax } from './types';

/** Workings locked before this keep the month-by-month rule while locked. */
export const YEAR_TOTAL_FROM = '2026-12-25T18:00:00Z';

export function yearTotalLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(YEAR_TOTAL_FROM).getTime();
}

const KEYS = ['t', 'i', 'c', 's', 'x'] as const;
const TAX = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** One month line's difference and the part its own reason explains (null = none, or one that does not hold). */
export interface MonthDiff { diff: ValTax; explained: ValTax | null }

/**
 * What the year's total still asks, per head: nothing on a head whose total ties (whatever its months do), else the
 * total less what the months explain by their own reasons. An explained month running the other way adds to it: the
 * rest of the year then differs by that much more. Months explained one by one ask nothing for the paise and rupees
 * left on the other months, each within the tolerance.
 */
export function yearResidual(total: ValTax, months: MonthDiff[], tolerance: number): ValTax {
  const tol = tolerance + 1e-9;
  const out: ValTax = { t: 0, i: 0, c: 0, s: 0, x: 0 };
  KEYS.forEach((k) => {
    if (Math.abs(total[k]) <= tol) return;
    const said = months.some((m) => m.explained && Math.abs(m.explained[k]) > tol);
    if (said && months.every((m) => Math.abs(m.diff[k] - (m.explained?.[k] ?? 0)) <= tol)) return;
    out[k] = r2(total[k] - months.reduce((a, m) => a + (m.explained?.[k] ?? 0), 0));
  });
  return out;
}

/**
 * The input total already asked by 7J vs books (`books`, 7J − books), per head: the same way round and at least as
 * large. Those heads come off, so one difference is asked once. `apart`: heads kept on the total all the same.
 */
export function lessAskedOnBooks(rest: ValTax, books: Tax, tolerance: number, apart: (h: keyof Tax) => boolean): ValTax {
  const tol = tolerance + 1e-9;
  const out = { ...rest };
  TAX.forEach((h) => {
    const claimed = -rest[h]; // books − return, read as return − books
    if (Math.abs(claimed) <= tol || apart(h)) return;
    if (Math.sign(books[h]) === Math.sign(claimed) && Math.abs(books[h]) >= Math.abs(claimed) - tol) out[h] = 0;
  });
  return out;
}

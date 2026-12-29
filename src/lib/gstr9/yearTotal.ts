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
const HEAD = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const rs = (n: number) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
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

/**
 * Why a head is asked for less than its difference, or not at all, on the year's total (Kunal, 29 Dec 2026): it ties,
 * it is within the tolerance, its reason is on 7J vs books, or the months' own reasons explain it. One line per cause.
 */
export function headsNotAsked(total: ValTax, residual: ValTax, tolerance: number, onBooks: boolean): string[] {
  const tol = tolerance + 1e-9;
  const names = (hs: Array<(typeof TAX)[number]>) => hs.map((h) => HEAD[h]).join(' and ');
  const out: string[] = [];
  const ties = TAX.filter((h) => h !== 'x' && Math.abs(total[h]) < 0.005 && Math.abs(residual[h]) < 0.005);
  if (ties.length) out.push(`${names(ties)}: books and return agree, so no reason is needed.`);
  TAX.filter((h) => Math.abs(total[h]) >= 0.005 && Math.abs(total[h]) <= tol && Math.abs(residual[h]) < 0.005)
    .forEach((h) => out.push(`${HEAD[h]}: the difference is only ${rs(total[h])}, within ₹${tolerance}, so no reason is needed.`));
  const less = TAX.filter((h) => Math.abs(total[h]) > tol && Math.abs(total[h] - residual[h]) >= 0.005);
  const elsewhere = onBooks ? less.filter((h) => Math.abs(residual[h]) < 0.005) : [];
  if (elsewhere.length) out.push(`${names(elsewhere)}: the reason is on ITC reco, 7J vs books.`);
  less.filter((h) => !elsewhere.includes(h)).forEach((h) => out.push(Math.abs(residual[h]) < 0.005
    ? `${HEAD[h]}: the months' own reasons explain the whole of it.`
    : `${HEAD[h]}: the months' own reasons explain ${rs(r2(total[h] - residual[h]))} of ${rs(total[h])}.`));
  return out;
}

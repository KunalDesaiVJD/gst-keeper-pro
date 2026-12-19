// Which quarters of a financial year a client filed GSTR-3B quarterly (QRMP). Pure; no I/O.
//
// The scheme is the one in force for the quarter, read from the client's dated scheme changes
// (client_scheme_history) and only then from today's registration type: a client that left QRMP
// after the year (e.g. Regular from 10 Apr 2026) still filed FY 2025-26 quarterly (17 Dec 2026).
// A change counts from the first day of the month it takes effect in (as getEffectiveScheme), and
// a quarter is quarterly when the scheme at its first month is IFF (the QRMP option runs per quarter).
import type { SchemeChange } from './applicability';
import type { MonthKey } from './types';

const QUARTER_STARTS: Array<{ first: MonthKey; end: MonthKey; month: number; nextYear: boolean }> = [
  { first: 'apr', end: 'jun', month: 4, nextYear: false },
  { first: 'jul', end: 'sep', month: 7, nextYear: false },
  { first: 'oct', end: 'dec', month: 10, nextYear: false },
  { first: 'jan', end: 'mar', month: 1, nextYear: true },
];

/** The scheme in force on the first day of a month ("YYYY-MM"), from the dated changes, else today's type. */
export function schemeInMonth(ym: string, registrationType: string | null | undefined, history: SchemeChange[] | null | undefined): string | null {
  const hist = [...(history ?? [])].filter((h) => !!h.effective_from_date).sort((a, b) => a.effective_from_date.localeCompare(b.effective_from_date));
  if (!hist.length) return registrationType ?? null;
  let s: string | null = hist[0].old_scheme;
  for (const h of hist) {
    if (h.effective_from_date.slice(0, 7) <= ym) s = h.new_scheme; else break;
  }
  return s;
}

/** Quarter-end months (jun / sep / dec / mar) of the FY ("2025-26") whose GSTR-3B is quarterly. */
export function qrmpQuarterEnds(financialYear: string, registrationType: string | null | undefined, history: SchemeChange[] | null | undefined): MonthKey[] {
  const start = Number(financialYear.slice(0, 4));
  if (!Number.isFinite(start)) return registrationType === 'IFF' ? QUARTER_STARTS.map((q) => q.end) : [];
  return QUARTER_STARTS.filter((q) => {
    const y = q.nextYear ? start + 1 : start;
    // QRMP began with the quarter January – March 2021 (N/N 84/2020-CT).
    if (y * 100 + q.month < 202101) return false;
    return schemeInMonth(`${y}-${String(q.month).padStart(2, '0')}`, registrationType, history) === 'IFF';
  }).map((q) => q.end);
}

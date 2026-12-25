// Which quarters of a financial year a client filed GSTR-3B quarterly (QRMP). Pure; no I/O.
//
// The scheme is the one in force for the quarter, read from the client's dated scheme changes
// (client_scheme_history) and only then from today's registration type: a client that left QRMP
// after the year (e.g. Regular from 10 Apr 2026) still filed FY 2025-26 quarterly (17 Dec 2026).
// A change counts from the first day of the month it takes effect in (as getEffectiveScheme), and
// a quarter is quarterly when the scheme at its first month is IFF (the QRMP option runs per quarter).
//
// The portal's own record outranks both (25 Dec 2026): a GSTR-3B cannot be filed while an earlier period's is
// unfiled (s.39(10)), so a quarter whose last month is Filed and whose earlier months the portal shows "not filed"
// was filed quarterly, whatever the client master says (portalQuarterEnds).
import type { SchemeChange } from './applicability';
import { FY_MONTHS, type MonthKey } from './types';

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

/** One GSTR-3B period as the portal answered for it (gst_filed_returns). */
export interface Gstr3bState { period: string; status: string | null }

/**
 * Quarter-end months whose GSTR-3B the portal itself shows was quarterly: the last month Filed, the first two pulled
 * and answered "not filed". A month never pulled proves nothing, and neither does one before the registration (a
 * client registered in the quarter's last month has no earlier return to file).
 */
export function portalQuarterEnds(financialYear: string, states: Gstr3bState[] | null | undefined, registrationDate?: string | null): MonthKey[] {
  const start = Number(financialYear.slice(0, 4));
  if (!Number.isFinite(start) || !states?.length) return [];
  const byPeriod = new Map(states.map((s) => [s.period, s.status]));
  const registered = (registrationDate ?? '').slice(0, 7);
  return QUARTER_STARTS.filter((q) => {
    const y = q.nextYear ? start + 1 : start;
    if (y * 100 + q.month < 202101) return false;
    const status = (k: number) => byPeriod.get(`${String(q.month + k).padStart(2, '0')}/${y}`);
    if (!/^fil(ed)?$/i.test((status(2) ?? '').trim())) return false;
    if (![0, 1].every((k) => /^(nf|not filed)$/i.test((status(k) ?? '').trim()))) return false;
    return !registered || registered <= `${y}-${String(q.month + 1).padStart(2, '0')}`;
  }).map((q) => q.end);
}

/** Both readings together, in FY order. */
export const mergeQuarterEnds = (a: MonthKey[], b: MonthKey[]): MonthKey[] => FY_MONTHS.filter((m) => a.includes(m) || b.includes(m));

/** The quarter-end month whose GSTR-3B covers `m`, when `m` is one of that quarter's first two months; else null. */
export function coveredByQuarter(ends: MonthKey[], m: MonthKey): MonthKey | null {
  const end = FY_MONTHS[Math.floor(FY_MONTHS.indexOf(m) / 3) * 3 + 2];
  return end !== m && ends.includes(end) ? end : null;
}

/** Workings verified or locked before this keep their earlier reading (month-wise RCM, quarters by the scheme only). */
export const PORTAL_QUARTERS_FROM = '2026-12-25T10:30:00Z';

export function portalQuartersLegacyFor(period: { status?: string | null; locked_at?: string | null; verified_at?: string | null } | null | undefined): boolean {
  if (!period) return false;
  const before = (at: string) => new Date(at).getTime() < new Date(PORTAL_QUARTERS_FROM).getTime();
  if (period.status === 'locked') return !period.locked_at || before(period.locked_at);
  return !!period.verified_at && before(period.verified_at);
}

// Due date of a GSTR-3B, for interest u/s 50 (1 Jan 2027, docs/GSTR9_9C_WORKINGS.md §81): the 20th of the next month,
// the 22nd or 24th by state for a quarterly return, or the day a notification moved it to. A return filed by the
// extended day is not late, so an extension has to be added here or the working charges interest that is not due.

/** States whose quarterly GSTR-3B is due on the 22nd (the others: 24th). Same list as _shared/reminderPlan.ts. */
const STATES_22ND = new Set(['22', '23', '24', '25', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37']);

/** Extensions by notification, per return period: monthly, quarterly on the 22nd, quarterly on the 24th. */
const EXTENDED: Record<string, { monthly?: string; q22?: string; q24?: string }> = {
  '12/2024': { monthly: '2025-01-22', q22: '2025-01-24', q24: '2025-01-26' }, // N/N 2/2025-CT
  '09/2025': { monthly: '2025-10-25', q22: '2025-10-25', q24: '2025-10-25' }, // extended to 25 October 2025
  '03/2026': { monthly: '2026-04-21' }, // extended to 21 April 2026
};

/** UTC ms of the due date of the GSTR-3B for MM/YYYY. */
export function gstr3bDueMs(period: string, quarterly: boolean, gstin?: string | null): number {
  const on22 = STATES_22ND.has((gstin ?? '').slice(0, 2));
  const ext = EXTENDED[period]?.[quarterly ? (on22 ? 'q22' : 'q24') : 'monthly'];
  if (ext) return Date.parse(`${ext}T00:00:00Z`);
  const [m, y] = period.split('/').map(Number);
  return Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, quarterly ? (on22 ? 22 : 24) : 20);
}

/** MM/YYYY as a sortable number. */
export const periodNo = (p: string): number => { const [m, y] = p.split('/').map(Number); return y * 100 + m; };
/** The period `k` months after MM/YYYY. */
export function periodPlus(p: string, k: number): string {
  const [m, y] = p.split('/').map(Number);
  const n = y * 12 + (m - 1) + k;
  return `${String((n % 12) + 1).padStart(2, '0')}/${Math.floor(n / 12)}`;
}
/** The month (MM/YYYY) a day falls in. */
export const periodOfDay = (iso: string): string => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

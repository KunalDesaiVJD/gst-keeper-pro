// Payables found by the annual reconciliation, disclosed output-wise and
// input-wise, and how each was set off. A set-off is recorded only against
// evidence in the system (annual_return_payable_setoffs, database-enforced):
//  * a DRC-03 imported into the system — synced from the portal
//    (gst_drc03_filings) or its copy uploaded with ARN and date, or
//  * an effect given in a GSTR-3B — the return period, its filing date and
//    the filed GSTR-3B's copy.
// Set-offs are not blocked by the year's lock: DRC-03s are usually paid after
// GSTR-9/9C is filed.

import type { Tax } from './types';

export type PayableSide = 'output' | 'input';
export type SetOffMethod = 'drc03' | 'gstr3b';

/**
 * One threshold for "anything left": a balance above it can be set off (the Record a set-off
 * buttons show), a balance at or below it counts as fully set off (the step is done), and a
 * DRC-03 with no more than it left is fully used. Half a paisa, so any rupee remainder counts.
 */
export const PAYABLE_EPS = 0.005;

export const SIDE_LABEL: Record<PayableSide, string> = { output: 'Output tax', input: 'Input tax credit' };
export const METHOD_LABEL: Record<SetOffMethod, string> = { drc03: 'DRC-03', gstr3b: 'GSTR-3B' };

/**
 * Where a GSTR-3B effect is given, per side: only rows that carry tax. 3.1(c) and 3.1(e) hold
 * values without tax, and 4(D) only reports ITC, it does not reverse any; a reversal goes in 4(B).
 */
export const GSTR3B_TABLES: Record<PayableSide, string[]> = {
  output: ['3.1(a)', '3.1(b)', '3.1(d)'],
  input: ['4(B)(1)', '4(B)(2)'],
};

export interface SetOff {
  id: string;
  side: PayableSide;
  method: SetOffMethod;
  /** gst_drc03_filings.id when set off against a DRC-03 synced from the portal. */
  drc03Id: string | null;
  /** DRC-03 ARN, or the GSTR-3B ARN when given. */
  reference: string | null;
  /** DRC-03 date, or the GSTR-3B filing date. */
  docDate: string | null;
  /** "MM/YYYY" — the GSTR-3B in which the effect was given. */
  gstr3bPeriod: string | null;
  /** Table of the GSTR-3B the effect went into, e.g. "3.1(a)" or "4(B)(2)". */
  gstr3bTable: string | null;
  evidenceUrl: string | null;
  evidenceName: string | null;
  tax: Tax;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  deletedAt: string | null;
  deletedBy: string | null;
  deleteReason: string | null;
}

/** A DRC-03 as synced from the portal by the browser extension (gst_drc03_filings). */
export interface Drc03Filing {
  id: string;
  arn: string | null;
  filedDate: string | null;
  financialYear: string | null;
  cause: string | null;
  section: string | null;
  status: string | null;
  tax: Tax;
  interest: number;
  lateFee: number;
  penalty: number;
  pdfUrl: string | null;
}

/** What the engine needs of a set-off (live ones only). */
export type SetOffLite = Pick<SetOff, 'side' | 'method' | 'tax'> & Partial<Pick<SetOff, 'gstr3bPeriod' | 'gstr3bTable'>>;

/**
 * A GSTR-3B set-off given in a return period after the working's FY ends (April of the next FY onwards):
 * the tax of Table 10 supplies paid through a later year's GSTR-3B, which can back what GSTR-9 Table 14
 * shows paid (17 Dec 2026). `period` is "MM/YYYY", `financialYear` "2025-26".
 */
export const isAfterFyPeriod = (period: string | null | undefined, financialYear: string): boolean => {
  const m = /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(period ?? '');
  const start = Number(financialYear.slice(0, 4));
  if (!m || !Number.isFinite(start)) return false;
  return Number(m[2]) * 100 + Number(m[1]) > (start + 1) * 100 + 3;
};

/** A DRC-03's "Annual return" FY ("2023-2024") against the working's FY ("2023-24"). */
export const drc03MatchesFY = (drc03Fy: string | null | undefined, financialYear: string): boolean => {
  if (!drc03Fy) return false;
  return drc03Fy.slice(0, 4) === financialYear.slice(0, 4);
};

/** What a synced DRC-03 still has left after the (live) set-offs already made against it. */
export const drc03Available = (d: Drc03Filing, setOffs: SetOff[]): Tax => {
  const used = setOffs
    .filter((o) => !o.deletedAt && o.drc03Id === d.id)
    .reduce((a, o) => ({ i: a.i + o.tax.i, c: a.c + o.tax.c, s: a.s + o.tax.s, x: a.x + o.tax.x }), { i: 0, c: 0, s: 0, x: 0 });
  return {
    i: Math.max(d.tax.i - used.i, 0),
    c: Math.max(d.tax.c - used.c, 0),
    s: Math.max(d.tax.s - used.s, 0),
    x: Math.max(d.tax.x - used.x, 0),
  };
};

/** Interest a DRC-03 paid, still unused: what live set-offs took of it above its tax on any head (one figure for all heads, as the portal gives it). */
export const drc03InterestLeft = (d: Drc03Filing, setOffs: SetOff[]): number => {
  const used = setOffs.filter((o) => !o.deletedAt && o.drc03Id === d.id)
    .reduce((a, o) => ({ i: a.i + o.tax.i, c: a.c + o.tax.c, s: a.s + o.tax.s, x: a.x + o.tax.x }), { i: 0, c: 0, s: 0, x: 0 });
  const over = (['i', 'c', 's', 'x'] as const).reduce((n, h) => n + Math.max(used[h] - d.tax[h], 0), 0);
  return Math.max(Math.round((d.interest - over) * 100) / 100, 0);
};

/** Interest u/s 50 in a side's payable, in all: the most of a DRC-03's interest that side can take. */
export const sideInterest = (components: Array<{ key: string; value: Tax }>): number =>
  components.filter((c) => /Interest$/.test(c.key)).reduce((n, c) => n + Math.max(c.value.i, 0) + Math.max(c.value.c, 0) + Math.max(c.value.s, 0) + Math.max(c.value.x, 0), 0);

/** What a DRC-03 can settle of `due`: its tax head by head, then its interest over what is left. */
export const drc03Settles = (due: Tax, left: Tax, interest: number): Tax => {
  const out = { i: 0, c: 0, s: 0, x: 0 };
  let pool = interest;
  (['i', 'c', 's', 'x'] as const).forEach((h) => { out[h] = Math.max(0, Math.min(due[h], left[h])); });
  (['i', 'c', 's', 'x'] as const).forEach((h) => {
    const more = Math.min(Math.max(due[h], 0) - out[h], pool);
    if (more > 0) { out[h] = Math.round((out[h] + more) * 100) / 100; pool -= more; }
  });
  return out;
};

/**
 * When Rule 43's shortfall started reaching Payables on the capital goods register alone (not only with the
 * Rule 42 switch on). Workings locked before it keep the earlier rule while locked.
 */
export const PAY_R43_FROM = '2026-12-12T10:00:00Z';

/**
 * When Rule 42's still-to-reverse and interest started reaching Payables with the Rule 42 switch off too, as
 * Rule 43's do (14 Dec 2026). Workings locked before it keep the earlier rule while locked.
 */
export const PAY_R42_FROM = '2026-12-14T10:00:00Z';

export function payR42LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(PAY_R42_FROM).getTime();
}

/**
 * When a books-vs-portal line closed as "Paid through DRC-03" started reaching Payables by itself (18 Dec 2026):
 * the tax such lines hold above what the side already carries is added as its own line, so a voluntary DRC-03
 * can be set off even when the year's other differences net the side to nil. Workings locked before it keep the
 * earlier register while locked.
 */
export const PAY_DRC03_FROM = '2026-12-18T03:55:00Z';

export function payDrc03LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(PAY_DRC03_FROM).getTime();
}

export function payR43LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(PAY_R43_FROM).getTime();
}

/** When a capital goods (s.18(6)) shortfall paid by DRC-03 left GSTR-9 7H for Payables (Kunal, 18 Dec 2026). */
export const CG_DRC03_FROM = '2026-12-18T05:24:00Z';

export function cgDrc03LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(CG_DRC03_FROM).getTime();
}

/**
 * Rule 86B (18 Dec 2026): a month above ₹50 lakh whose output tax was paid more than 99% from the credit ledger
 * owes the shortfall in cash with interest u/s 50 (rule86b.ts). Workings locked before keep no such line.
 */
export const R86B_FROM = '2026-12-18T09:00:00Z';

export function r86bLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(R86B_FROM).getTime();
}

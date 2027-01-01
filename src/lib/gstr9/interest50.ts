// Interest u/s 50 in the GSTR-9 / 9C workings (19 Dec 2026, Kunal): every interest figure that reaches
// Payables (Rule 42 short periods and true-up, Rule 43, the carpet-area working, Rule 86B, write-offs) is
// shown line by line (amount, from, to, days, rate, interest), and runs up to one date per client and FY
// that a person with the duty set_annual_interest_date enters (annual_return_interest_dates). With no date
// entered each line keeps its own default: the due date of the GSTR-3B the true-up goes into (Rules 42 /
// 43, carpet), 31 December after the year (Rule 86B), the assumed settlement date (write-offs).
//
// Days are counted the way the workings always have: the date entered less the date interest runs from
// (the return's due date, or 1 April after the year for the Rule 42 true-up), so the due date itself is
// not counted and the date entered is. Interest = amount × 18% × days ÷ 365, per head, rounded to paise.
//
// The date is not a figure of the return: it lives outside annual_return_docs, so a verified or locked
// working keeps it open (docs/GSTR9_9C_WORKINGS.md §27).

import type { Tax } from './types';

export const INTEREST_RATE_50 = 0.18;

export interface InterestLine {
  key: string;
  /** What the interest runs on, e.g. "May 2025: short reversal". */
  label: string;
  /** The tax the interest runs on, per head. */
  base: Tax;
  /** ISO date interest runs from (not counted). */
  from: string;
  /** What `from` is, e.g. "GSTR-3B due date". */
  fromNote: string;
  /** ISO date interest runs to (counted). */
  to: string;
  days: number;
  rate: number;
  interest: Tax;
  /** No interest: the credit was not utilised (rule 88B(3)) — days 0. */
  notUtilised?: boolean;
  /** Settled by a later GSTR-3B of the year: runs to that return's filing date, not to the date entered. */
  settled?: boolean;
  /** The interest was typed over (write-offs): the formula is shown, the typed figure counts. */
  typed?: boolean;
  /** Interest already paid in a GSTR-3B, taken off: a minus amount, no days. */
  less?: boolean;
}

export interface InterestTo {
  /** ISO date the interest runs to. */
  iso: string;
  ms: number;
  /** A person entered it (else each working's default). */
  entered: boolean;
}

export const isoDate = (s: string | null | undefined): s is string =>
  !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`));
export const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const isoOfMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const daysBetween = (fromMs: number, toMs: number) => Math.max(0, Math.round((toMs - fromMs) / 86_400_000));
/** dd-mm-yyyy, as the workings print dates. */
export const fmtDay = (iso: string) => (isoDate(iso) ? iso.split('-').reverse().join('-') : iso);

/** The date entered, else the working's default. */
export function resolveInterestTo(entered: string | null | undefined, defaultMs: number): InterestTo {
  if (isoDate(entered)) return { iso: entered, ms: dayMs(entered), entered: true };
  return { iso: isoOfMs(defaultMs), ms: defaultMs, entered: false };
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** amount × 18% × days ÷ 365 per head (negative amounts carry none). */
export function interestOn(base: Tax, days: number, rate = INTEREST_RATE_50): Tax {
  const f = (v: number) => r2(Math.max(v, 0) * ((rate * days) / 365));
  return { i: f(base.i), c: f(base.c), s: f(base.s), x: f(base.x) };
}

export function interestLine(a: {
  key: string; label: string; base: Tax; fromMs: number; fromNote: string; to: InterestTo; notUtilised?: boolean;
}): InterestLine {
  const days = a.notUtilised ? 0 : daysBetween(a.fromMs, a.to.ms);
  return {
    key: a.key, label: a.label, base: a.base, from: isoOfMs(a.fromMs), fromNote: a.fromNote, to: a.to.iso,
    days, rate: INTEREST_RATE_50, interest: interestOn(a.base, days), notUtilised: !!a.notUtilised,
  };
}

export const hasTax = (t: Tax) => [t.i, t.c, t.s, t.x].some((v) => v > 0.005);

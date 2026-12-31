// Rule 42 / 43 reversal typed over the computed one (Kunal, 31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §71): the final
// reversal of the year, per tax head, for each rule. It replaces the working's own figure everywhere the final is read
// (GSTR-9 7C / 7D, 7J, Payables, interest u/s 50, GSTR-9C, the papers); the computed one stays shown beside it.
// Stored as gstr9.r42.over42 / over43, changed only with the duty override_annual_rule4243 (sourceLock.ts and, in the
// database, annual_return_docs_role_lock).

import type { Tax, TaxIn } from './types';

export const REVERSAL_OVERRIDE_DUTY = 'override_annual_rule4243';
export const REVERSAL_REASON_MIN = 10;

export interface ReversalOverride {
  /** The final reversal of the year typed, per head (SGST null = CGST). Nil is a figure too. */
  t: TaxIn;
  reason: string;
  /** What the working computed when it was typed. */
  computed: Tax;
  by: string;
  at: string;
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const taxOfIn = (t: TaxIn): Tax => ({ i: r2(num(t.i)), c: r2(num(t.c)), s: r2(num(t.s ?? t.c)), x: r2(num(t.x)) });

/** Why it cannot be saved (and does not count), or null. The database asks the same. */
export function reversalProblem(o: { t: TaxIn; reason: string }): string | null {
  if (HEADS.some((h) => taxOfIn(o.t)[h] < 0)) return 'A reversal cannot be a minus figure.';
  if (o.reason.trim().length < REVERSAL_REASON_MIN) return `Give the reason (at least ${REVERSAL_REASON_MIN} characters).`;
  return null;
}

/** The typed figure that counts, else null (the working's own is used). */
export const typedReversal = (o: ReversalOverride | null | undefined): Tax | null => (o?.t && !reversalProblem({ t: o.t, reason: o.reason ?? '' }) ? taxOfIn(o.t) : null);

/** Heads on which the typed figure is below the computed one: the firm's own position. */
export const belowComputed = (typed: Tax, computed: Tax): Tax => ({
  i: Math.max(0, r2(computed.i - typed.i)), c: Math.max(0, r2(computed.c - typed.c)), s: Math.max(0, r2(computed.s - typed.s)), x: Math.max(0, r2(computed.x - typed.x)),
});

export const OWN_POSITION = 'Lower than the computed figure: this is the firm’s own position. The department may ask for the difference with interest, so keep the working behind it.';
export const HOW_INTEREST = 'Interest u/s 50 runs only on what the typed figure leaves unreversed: Rule 42 on each short month’s share from its GSTR-3B due date, and on anything above the months’ provisional total from 1 April after the year; Rule 43 and the carpet area on each month’s share from its due date. Typed nil means nothing due and no interest.';

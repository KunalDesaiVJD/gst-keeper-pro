// GSTR-9 / 9C of a builder on the no-ITC scheme (Kunal, 31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §63).
//
// Such a builder keeps no ITC: whatever a GSTR-3B claims in 4A it reverses in 4B(1). So
//   - RCM paid is a liability only, whatever GSTR-9 table its row on the RCM step is set to;
//   - the books' ITC it is compared with is what is left after that reversal, nil. GSTR-9C 12A is "ITC availed
//     (after reversals)" by the form's own instruction, and Table 14 lists eligible ITC;
//   - ITC left in 7J, or a figure typed in 12A, is a real difference: it is asked for like any other client's.
//
// Pure; no I/O.

import type { RcmCategory, Tax } from './types';

/** Workings locked before this keep their figures as reviewed, while locked. An un-reconciled 9C line still asks for its reason. */
export const NO_ITC_FROM = '2026-12-31T07:05:00Z';

export function noItcLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(NO_ITC_FROM).getTime();
}

/** The no-ITC rule applies to this working. */
export const noItcRule = (ctx: { noItcBuilder?: boolean; noItcLegacy?: boolean }): boolean => !!ctx.noItcBuilder && !ctx.noItcLegacy;

/** Every RCM row read as "No ITC". What is stored is not changed. */
export const rcmWithoutItc = (rows: RcmCategory[]): RcmCategory[] =>
  rows.some((c) => c.itcTable !== 'none') ? rows.map((c) => ({ ...c, itcTable: 'none' as const })) : rows;

/** RCM the GSTR-3Bs claimed in 4A(2) / 4A(3) before reversing it, per head, never more than the RCM paid: GSTR-9 6C. */
export function rcmClaimedIn4A(claimed: Tax, paid: Tax): Tax {
  const one = (h: keyof Tax) => Math.round(Math.max(0, Math.min(claimed[h], paid[h])) * 100) / 100;
  return { i: one('i'), c: one('c'), s: one('s'), x: one('x') };
}

/** What the books' reversal line is called. */
export const booksReversalLabel = (ctx: { noItcBuilder?: boolean }): string =>
  (ctx.noItcBuilder ? 'reversal in full, no-ITC scheme' : 'reversal for the residential area');

/** The note shown on the ITC screens. */
export const NO_ITC_NOTE = 'Builder on the no-ITC scheme: all ITC is reversed, so the ITC as per books and as per GSTR-9 are both nil after reversal.';

// GSTR-9C Table 12B and 12C follow the client's own GSTR-9 (§32 of docs/GSTR9_9C_WORKINGS.md, Kunal, 25 Dec 2026:
// "12B & 12C of 9C has to be tallied logically with GSTR-09 reporting", fetched from the respective working).
//
//   12B  ITC booked in earlier FYs, claimed in this FY   = GSTR-9 Table 6A1 (preceding FY's ITC claimed this FY)
//   12C  ITC booked in this FY, to be claimed later      = GSTR-9 Table 13 less Table 12: this FY's ITC availed in
//        the next FY, net of this FY's ITC reversed in the next FY. ITC claimed this FY above the books and reversed
//        next year stands in 7J but not in 12A, so without Table 12 it would sit in 12F though GSTR-9 already reports
//        it (Kunal, 25 Dec 2026: "its net effect of claimed & reversal of gstr-09"). Negative when Table 12 is more;
//        the 9C utility takes negatives.
//
// Both come from the filed GSTR-9 once it is pulled (as 12E does), else from the working's GSTR-9.
//
// From FY 2024-25 Table 7J leaves 6A1 out, and the books' ITC of the year (12A) does not hold it either, so 12F
// carries 12B by the form's own design. GSTN's FAQ 28 on GSTR-9 / 9C for FY 2024-25 (17 Dec 2025) says so and asks
// for the reason in Table 13. The working writes that reason; only what is left of 12F after it is a difference.
//
// Pure; no I/O.

import type { Tax } from './types';
import { t8bSixBOnlyForm } from './t8bRule';

/** Workings locked before this keep 12B = Last Year Effect less 6A1, while locked. */
export const C9_ITC12_FROM = '2026-12-25T08:00:00Z';

export function c9Itc12LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(C9_ITC12_FROM).getTime();
}

/** Workings locked before this keep Tables 13 and 15 as reviewed: no reason of the working's own is added to them (docs §72). */
export const C9_KNOWN_FROM = '2026-12-31T15:00:00Z';
export const c9KnownLegacyFor = (period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean =>
  period?.status === 'locked' && (!period.locked_at || new Date(period.locked_at).getTime() < new Date(C9_KNOWN_FROM).getTime());

/** The GSTR-9 of this FY has Table 6A1 (FY 2024-25 onward, the same form change as 8B). */
export const hasTable6A1 = (financialYear: string | null | undefined): boolean => t8bSixBOnlyForm(financialYear);

const HEADS = ['i', 'c', 's', 'x'] as const;
const NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const amount = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const headsWords = (t: Tax) => HEADS.filter((h) => Math.abs(t[h]) >= 0.005).map((h) => `${NAME[h]} ${amount(t[h])}`).join(', ');

/** What 12C nets, in words; null when Table 12 is nil (12C is then Table 13 alone). */
export function net12CText(t13: Tax, t12: Tax): string | null {
  const less = headsWords(t12);
  return less ? `GSTR-9 Table 13 (${headsWords(t13) || 'nil'}) less Table 12 (${less})` : null;
}

/** The Table 13 reason for the part of 12F that is 12B, in the characters the 9C utility takes; null when 12B is nil. */
export function reason12B(t: Tax, financialYear: string): string | null {
  const words = headsWords(t);
  if (!words) return null;
  return `ITC of earlier financial years claimed in FY ${financialYear} (${words}) is reported in Table 12B and in Table 6A1 of GSTR-9. Table 7J of GSTR-9 does not include it, so it appears in Table 12F.`;
}

/** What is left once the rest is named: ITC the person said, on 7J vs books, was not claimed and is given up. */
export function reasonGivenUp(t: Tax, financialYear: string): string | null {
  const words = headsWords({ i: Math.abs(t.i), c: Math.abs(t.c), s: Math.abs(t.s), x: Math.abs(t.x) });
  return words ? `ITC of FY ${financialYear} in the books (${words}) was not claimed in the GSTR-3Bs and is given up.` : null;
}

/** The Table 13 text as filed: the working's own reason, then what a person wrote. */
export const table13Text = (auto: string | null | undefined, typed: string | null | undefined): string =>
  [auto?.trim(), typed?.trim()].filter(Boolean).join('\n');

/**
 * Table 13 also holds ITC reversed this FY and reclaimed in the next (GSTN FAQ 9), but 12A is already after
 * reversals, so 12C takes such ITC off a second time and 12F turns positive by it. The part of what is left of
 * 12F that this can explain, per head. A pointer for the person, never a figure of the form.
 */
export function reclaimIn13(left: Tax, t13: Tax, suspendedNet: Tax, tolerance: number): Tax | null {
  const out: Tax = { i: 0, c: 0, s: 0, x: 0 };
  HEADS.forEach((h) => {
    const v = Math.min(left[h], t13[h], suspendedNet[h]);
    if (v > tolerance) out[h] = Math.round(v * 100) / 100;
  });
  return HEADS.some((h) => out[h] > 0) ? out : null;
}

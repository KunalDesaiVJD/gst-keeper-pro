// GSTR-9 Table 8B: which rows of Table 6 it sums.
//
// From FY 2024-25 (Notification 13/2025-CT of 17 Sep 2025; GSTN FAQs 16 and 18 on GSTR-9 for
// FY 2024-25) Table 8B is "ITC as per sum total of 6(B) above": the portal fills it from 6(B)
// alone and it cannot be edited; 6(H) (ITC reclaimed) is no longer part of it. Earlier years keep
// the old form, "6(B) and 6(H)". Locked workings follow it too (unlike Table 12, t12Rule.ts): 8B is
// a figure the portal fixes, and 8D feeds no payable, so nothing reviewed moves but the 8D shown.
// docs/GSTR9_9C_WORKINGS.md §6 position 4.

/** First FY whose form sums 6(B) alone in 8B. */
export const T8B_SIX_B_ONLY_FY = 2024;

const fyStart = (fy: string | null | undefined): number => {
  const y = parseInt(String(fy ?? '').slice(0, 4), 10);
  return Number.isFinite(y) ? y : 0;
};

/** The form of this FY sums 6(B) alone in 8B (FY 2024-25 onward; an unknown FY takes the current form). */
export function t8bSixBOnlyForm(financialYear: string | null | undefined): boolean {
  const y = fyStart(financialYear);
  return y === 0 || y >= T8B_SIX_B_ONLY_FY;
}

export const T8B_LABEL_6B = 'ITC as per sum total of 6(B) above';
export const T8B_LABEL_6B_6H = 'ITC as per sum total of 6(B) and 6(H) above';
export const t8bLabel = (sixBOnly: boolean): string => (sixBOnly ? T8B_LABEL_6B : T8B_LABEL_6B_6H);

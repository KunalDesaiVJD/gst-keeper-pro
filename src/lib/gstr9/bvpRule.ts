// GSTR-9 / 9C: every books-vs-portal difference is disposed, never just "justified"
// (Kunal, 11 Dec 2026; docs/GSTR9_9C_WORKINGS.md §16).
//
// A books-vs-portal line (Tables 4 and 5 against the portal's computed GSTR-9, 4G against
// the books' RCM, Annexure-1, 4N tax against Table 9) closes only when its figures tie, or
// when its remark comes with a disposition that says what happened to the difference:
//   drc03       paid through DRC-03; stays out of GSTR-9, the remark names the DRC-03, and
//               the DRC-03 must be in Payables as a set-off (else the line is "untied")
//   t10 / t11   declared / reduced in Table 10 / 11 (that table must hold a figure)
//   wrong_row   reported in another row of Tables 4 / 5 (the rows together must tie)
//   value_only  a value difference with no tax (each tax head within tolerance)
//   paid_more   the portal shows more tax than the books (no tax due)
// A free-text remark alone no longer closes such a line.
//
// Gates: an undisposed line is open (stops Mark prepared). A DRC-03 line whose payment is not
// set off is "untied": it stops Verify and Lock for a client filing GSTR-9 alone, and the
// GSTR-9C JSON for a client filing both; Verify and Review & lock of a 9C client are never
// stopped (the JSON is the block). Workings locked before BVP_FROM keep the earlier rule.

import type { BvpDisposition, Justification } from './types';

/** When the rule took effect: workings locked before it keep the earlier (free-text) rule while locked. */
export const BVP_FROM = '2026-12-11T13:00:00Z';

export function bvpLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(BVP_FROM).getTime();
}

export const BVP_DISPOSITIONS: Array<{ key: BvpDisposition; label: string; hint: string }> = [
  { key: 'drc03', label: 'Paid through DRC-03', hint: 'Stays out of GSTR-9. Name the DRC-03 (ARN, date, amount) in the remark and record it in Payables as a set-off.' },
  { key: 't10', label: 'Declared in Table 10', hint: 'Books higher than the portal: the supply is shown in Table 10 (supplies declared through amendments). Table 10 must hold it.' },
  { key: 't11', label: 'Reduced in Table 11', hint: 'Portal higher than the books: the supply is reduced in Table 11. Table 11 must hold it.' },
  { key: 'wrong_row', label: 'Reported in another row', hint: 'The same supply sits in another row of Tables 4 / 5 (e.g. B2B filed as B2C); allowed while the rows together tie.' },
  { key: 'value_only', label: 'Value only, no tax', hint: 'A value difference with no tax effect (e.g. non-GST income not in GSTR-1). Not allowed while any tax head differs.' },
  { key: 'paid_more', label: 'Portal tax higher, nothing due', hint: 'The return shows more tax than the books; no tax is due. Not allowed while the books show more tax on any head.' },
  { key: 'timing', label: 'Timing, evens out in the year', hint: 'A month line whose difference reverses in another month of the same FY: allowed while the year\'s total ties on every head. Tax paid in a later month than due carries interest u/s 50; say in the remark whether it was paid.' },
];

/** A remark effect the preparer recorded stands for the disposition it names, when none was picked (11 Dec 2026). */
const EFFECT_DISPOSITION: Partial<Record<string, BvpDisposition>> = { timing: 'timing', pay_drc03: 'drc03', next_fy_t10: 't10', next_fy_t11: 't11' };

export function dispositionOf(j: Pick<Justification, 'disposition' | 'effect'> | null | undefined): BvpDisposition | undefined {
  if (!j) return undefined;
  if (j.disposition) return j.disposition;
  return j.effect && j.effect.status === 'applied' ? EFFECT_DISPOSITION[j.effect.kind] : undefined;
}

export const BVP_LABEL: Record<BvpDisposition, string> = Object.fromEntries(BVP_DISPOSITIONS.map((d) => [d.key, d.label])) as Record<BvpDisposition, string>;

/** The remark names the DRC-03 ("DRC-03", "DRC 03", "DRC03"). */
export const namesDrc03 = (text: string | null | undefined): boolean => /\bdrc[\s-]?0?3\b/i.test(text ?? '');

/** The line's step-by-step guide when a disposition cannot close it (null = it closes). */
export interface BvpCheckInput {
  disposition: BvpDisposition | undefined;
  text: string;
  /** books − portal, per head. */
  diff: { t: number; i: number; c: number; s: number; x: number };
  hasTax: boolean;
  hasTaxable: boolean;
  tol: number;
  t10: number;
  t11: number;
  /** Tables 4 and 5 rows together, books − portal, taxable value. */
  rowsTogether: number;
  /** Month lines only: the year's total difference (books − portal) of the same comparison; null elsewhere. */
  yearDiff?: { t: number; i: number; c: number; s: number; x: number } | null;
}

export function bvpProblem(x: BvpCheckInput): string | null {
  const taxMax = x.hasTax ? Math.max(...(['i', 'c', 's', 'x'] as const).map((h) => Math.abs(x.diff[h]))) : 0;
  const taxUp = x.hasTax ? Math.max(...(['i', 'c', 's', 'x'] as const).map((h) => x.diff[h])) : 0;
  const tol = x.tol + 1e-9;
  if (!x.disposition) return 'Pick what happened to this difference (books vs portal), then give the remark.';
  if (!x.text.trim()) return 'Give the remark for this difference.';
  switch (x.disposition) {
    case 'drc03':
      return namesDrc03(x.text) ? null : 'The remark must name the DRC-03 (ARN, date and amount).';
    case 't10':
      if (x.hasTaxable && x.diff.t < -tol) return 'Books are lower than the portal here; Table 10 adds supplies. Use Table 11.';
      return Math.abs(x.t10) > 0.004 ? null : 'Table 10 is nil. Enter the supply in GSTR-9 Table 10 first.';
    case 't11':
      if (x.hasTaxable && x.diff.t > tol) return 'Books are higher than the portal here; Table 11 reduces supplies. Use Table 10.';
      return Math.abs(x.t11) > 0.004 ? null : 'Table 11 is nil. Enter the reduction in GSTR-9 Table 11 first.';
    case 'wrong_row':
      return Math.abs(x.rowsTogether) <= tol ? null : `Tables 4 and 5 together still differ by ${x.rowsTogether.toFixed(2)}; another row only explains a move between rows.`;
    case 'value_only':
      return taxMax <= tol ? null : 'Tax differs on this line, so it is not a value-only difference.';
    case 'timing': {
      if (!x.yearDiff) return 'Only a month line can be a timing difference within the year.';
      const y = x.yearDiff;
      const off = Math.max(x.hasTaxable ? Math.abs(y.t) : 0, ...(['i', 'c', 's', 'x'] as const).map((h) => Math.abs(y[h])));
      return off <= tol ? null : `The year's total still differs by ${off.toFixed(2)}, so this does not even out within the year.`;
    }
    case 'paid_more':
      return taxUp <= tol ? null : 'The books show more tax than the return on this line, so tax may be due.';
    default:
      return 'Pick what happened to this difference.';
  }
}

// GSTR-9C Table 5 as an add / less walk from 5A to 5P, for every place that shows it
// in short (the Builder advance card, its paper D2A). Pure.
//
// The sign of each row is the government offline utility's (and the portal's):
//   5P = A + B + C + D − E + F − G − H − I + J − K − L + M + N + O
// (GSTR9C_T5_SUB; the printed form shows E as (+) and J as (−), the utility the other way round,
// and the utility's sum is what the portal checks annul_turn_adj against).
// Every row that feeds 5P is listed, so the walk always adds up to 5P: a row left out
// (5O's capital goods part, a typed 5D) is what made the card's sum look wrong (2 Dec 2026).

import { GSTR9C_T5_KEYS, GSTR9C_T5_SUB, type Gstr9cT5Key } from './types';

export const T5_SHORT: Record<'A' | Gstr9cT5Key, string> = {
  A: 'Turnover as per audited financial statements',
  B: 'Unbilled revenue at the beginning of the FY',
  C: 'Unadjusted advances at the end of the FY',
  D: 'Deemed supply under Schedule I',
  E: 'Credit notes issued after the FY but reflected in GSTR-9',
  F: 'Trade discounts in the books not permissible under GST',
  G: 'Turnover from April 2017 to June 2017',
  H: 'Unbilled revenue at the end of the FY',
  I: 'Unadjusted advances at the beginning of the FY',
  J: 'Credit notes in the books not permissible under GST',
  K: 'Supply of goods by SEZ units to DTA units',
  L: 'Turnover under the composition scheme',
  M: 'Adjustments under section 15 and its rules',
  N: 'Foreign exchange fluctuation',
  O: 'Other adjustments',
};

export interface T5Line {
  code: string;
  /** Row key ('A', 'B' … 'O'; 'Ocg' for 5O's capital goods part). */
  key: string;
  label: string;
  /** +1 the row adds to 5P, −1 it is taken off. */
  sign: 1 | -1;
  /** The row's value as the form holds it. */
  value: number;
  /** What it does to 5P (sign × value). */
  effect: number;
}

export const t5Sign = (k: Gstr9cT5Key): 1 | -1 => (GSTR9C_T5_SUB.includes(k) ? -1 : 1);
export const t5Verb = (sign: 1 | -1): string => (sign < 0 ? 'Less' : 'Add');

/**
 * 5A then every row 5B–5O that is not nil (and `always`), 5O split into its typed / roll-forward
 * part and its capital goods part (`oCg`, already inside rows.O). Σ effect = 5P.
 */
export function table5Walk(rows: Record<string, number>, oCg: number, always: Gstr9cT5Key[] = []): T5Line[] {
  const out: T5Line[] = [{ code: '5A', key: 'A', label: T5_SHORT.A, sign: 1, value: rows.A ?? 0, effect: rows.A ?? 0 }];
  GSTR9C_T5_KEYS.forEach((k) => {
    const sign = t5Sign(k);
    const v = rows[k] ?? 0;
    if (k === 'O' && Math.abs(oCg) >= 0.005) {
      const own = v - oCg;
      if (Math.abs(own) >= 0.005 || always.includes('O')) out.push({ code: '5O', key: 'O', label: T5_SHORT.O, sign, value: own, effect: own });
      out.push({ code: '5O', key: 'Ocg', label: 'Capital goods sold outside the P&L (Annexure-5)', sign, value: oCg, effect: oCg });
      return;
    }
    if (Math.abs(v) < 0.005 && !always.includes(k)) return;
    out.push({ code: `5${k}`, key: k, label: T5_SHORT[k], sign, value: v, effect: sign * v });
  });
  return out;
}

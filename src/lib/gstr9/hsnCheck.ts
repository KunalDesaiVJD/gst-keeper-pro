// GSTR-9 Table 17 (HSN-wise summary of outward supplies) is compulsory and its
// taxable value must tie to the outward supplies the return reports (Kunal,
// 1 Dec 2026). Checked when the preparer marks a working prepared (submits it
// for verification): the app refuses with the difference named, and the
// database re-checks the rows it holds (migration 20261201100000).
//
// What Table 17 must add up to (§15 of docs/GSTR9_9C_WORKINGS.md):
//   5N (the year's turnover in Tables 4 and 5) less 5F (non-GST supplies)
// that is, every outward supply the taxpayer makes and reports with an HSN /
// SAC: Table 4 A to F (B2C, B2B, exports and SEZ with tax, deemed exports,
// advances on which tax was paid) with its notes and amendments (4I to 4L),
// and Table 5 A to E (exports and SEZ without tax, supplies taxed under
// reverse charge or by an e-commerce operator, exempt, nil rated) with its
// notes and amendments (5H to 5K). Left out: 4G (the client's own inward
// reverse charge) and 4G1 (tax the e-commerce operator pays), which 5N
// already leaves out, and 5F (non-GST supplies, e.g. a builder's land value
// or a Schedule III sale), which carry no HSN. Pure; no I/O.

import type { Workings } from './engine';
import type { HsnRow } from './types';

/** Smallest tolerance on the taxable value (rupee rounding of the HSN rows). */
export const HSN_MIN_TOLERANCE = 1;

export interface HsnCheck {
  ok: boolean;
  /** Table 17 must be filled: there are outward supplies to summarise. */
  required: boolean;
  /** Rows with a taxable value or tax. */
  rows: number;
  /** Rows carrying a value but no HSN / SAC code. */
  blankCodes: number;
  hsnTotal: number;
  /** 5N − 5F. */
  expected: number;
  /** hsnTotal − expected. */
  diff: number;
  tolerance: number;
  /** One line for the preparer: what is wrong, or that it ties. */
  detail: string;
}

const inr = (n: number): string => `₹${(Math.round(n * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

const hasValue = (r: HsnRow): boolean =>
  [r.taxable, r.igst, r.cgst, r.sgst ?? 0, r.cess, r.qty].some((v) => Math.abs(n(v)) > 0.004);

/** The figure Table 17's taxable value must tie to: 5N − 5F. */
export const hsnExpectedTaxable = (w: Workings): number => n(w.g9.t5.N.t) - n(w.g9.t5.F.t);

export function hsnCheck(w: Workings): HsnCheck {
  const rows = (w.g9.t17 ?? []).filter(hasValue);
  const hsnTotal = rows.reduce((s, r) => s + n(r.taxable), 0);
  const expected = hsnExpectedTaxable(w);
  const tolerance = Math.max(HSN_MIN_TOLERANCE, n(w.tolerance));
  const diff = hsnTotal - expected;
  const required = Math.abs(expected) > tolerance;
  const blankCodes = rows.filter((r) => !String(r.hsn ?? '').trim()).length;
  const base = { required, rows: rows.length, blankCodes, hsnTotal, expected, diff, tolerance };

  if (required && rows.length === 0) {
    return { ...base, ok: false, detail: `Table 17 (HSN summary of outward supplies) is empty; it must be filled for ${inr(expected)} of outward supplies (5N less 5F).` };
  }
  if (blankCodes > 0) {
    return { ...base, ok: false, detail: `${blankCodes} Table 17 row${blankCodes === 1 ? ' has' : 's have'} a value but no HSN / SAC code.` };
  }
  if (Math.abs(diff) > tolerance) {
    return {
      ...base, ok: false,
      detail: `Table 17 taxable value ${inr(hsnTotal)} does not match outward supplies ${inr(expected)} (5N less 5F): ${diff > 0 ? 'excess' : 'short'} by ${inr(Math.abs(diff))}.`,
    };
  }
  return {
    ...base, ok: true,
    detail: required || rows.length
      ? `Table 17 taxable value ${inr(hsnTotal)} matches outward supplies (5N less 5F) ${inr(expected)}.`
      : 'No outward supplies to summarise, so Table 17 may stay empty.',
  };
}

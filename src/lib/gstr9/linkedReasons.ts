/**
 * GSTR-9C difference lines and the form's own reasons table for each (18 Dec 2026, Kunal: "2 different
 * remarks for 1 single matter can't be possible"). The justification on 5R, 7G, 9R, 12F or 14T and the
 * text of Table 6, 8, 10, 13 or 15 are one remark: writing either writes both (WorkspaceContext `justify`,
 * the ReasonsBox), and a pair saved before the link that says two different things keeps its line open
 * until one wording is chosen (engine `remarkDiffers`). The filed JSON and the exports read the table.
 */
import type { Gstr9cDoc } from './types';

export type Gstr9cReasonField = 't6Reasons' | 't8Reasons' | 't10Reasons' | 't13Reasons' | 't15Reasons';

export const GSTR9C_LINKED_REASONS: Record<string, { field: Gstr9cReasonField; table: string; line: string }> = {
  'gstr9c.5R': { field: 't6Reasons', table: '6', line: '5R' },
  'gstr9c.7G': { field: 't8Reasons', table: '8', line: '7G' },
  'gstr9c.9R': { field: 't10Reasons', table: '10', line: '9R' },
  'gstr9c.12F': { field: 't13Reasons', table: '13', line: '12F' },
  'gstr9c.14T': { field: 't15Reasons', table: '15', line: '14T' },
};

/** A line of GSTR-9C: its remark is a person's own words, never the assistant's (Kunal, 30 Dec 2026; docs §52). */
export const isGstr9cLine = (key: string): boolean => key.startsWith('gstr9c.');

/** The same remark, whatever the spacing or line breaks. */
export function sameReason(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

/** Both written and saying different things (one blank is not a difference: the blank one is simply missing). */
export function reasonsDiffer(justification: string | null | undefined, table: string | null | undefined): boolean {
  return !!(justification ?? '').trim() && !!(table ?? '').trim() && !sameReason(justification, table);
}

/** The table field a difference line writes to, if any. */
export function linkedReasonField(lineKey: string): Gstr9cReasonField | null {
  return GSTR9C_LINKED_REASONS[lineKey]?.field ?? null;
}

export type { Gstr9cDoc };

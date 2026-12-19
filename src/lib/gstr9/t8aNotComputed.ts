// GSTR-9 Table 8A not computed by the portal (17 Dec 2026).
//
// For some GSTINs the portal's system-computed GSTR-9 carries no Table 8 at all
// (Shree Maruti Infra, Leeba Infrastructure, FY 2025-26): the GSTR-9 form shows
// 8A as nil, while the "Table 8A document details" Excel on the same page lists
// the GSTR-2B ITC. 8A is auto-populated and cannot be edited on the portal, so
// the working keeps the portal's nil (the filed return will carry it) and 8D
// shows 8B + 8C as a negative difference. A negative 8D lapses nothing and goes
// to neither 8E nor 8F; it still needs a reason, for which this gives the text.

import type { PortalMeta, ValTax } from './types';
import { amountText } from './remarkEffects';

export const t8aNotComputed = (meta: PortalMeta | null | undefined): boolean => !!meta?.t8aNotComputed;

export const T8A_NOT_COMPUTED_SHORT = 'Not computed by the portal (no Table 8 in the system-computed GSTR-9); nil on the form too';

/** The ready reason for the 8D line when the portal has not computed 8A. `b` is 8B + 8C. */
export function t8aNotComputedReason(b: ValTax, financialYear: string): string {
  return [
    `8A is nil because the GST portal has not computed Table 8A of GSTR-9 for this GSTIN for FY ${financialYear}: the portal's system-computed GSTR-9 carries no Table 8, and 8A cannot be edited on the form.`,
    `The ITC availed in GSTR-3B (8B + 8C: ${amountText(b, false)}) is supported by GSTR-2B, as the portal's Table 8A document details (Excel downloaded from the GSTR-9 page) show.`,
    'A negative 8D lapses no ITC and needs no reversal; nothing is entered in 8E or 8F.',
    'Portal grievance / ticket no.: ',
  ].join(' ');
}

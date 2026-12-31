// GSTR-9 Table 14, differential tax paid on account of Tables 10 and 11 (docs/GSTR9_9C_WORKINGS.md §73).
//
// The portal greys Payable for the four taxes and works it out itself: Table 10 less Table 11, per head, a minus
// when Table 11 is the bigger one. So it is derived here too and never typed; a figure typed before 31 Dec 2026
// stays in the doc, unread. Paid is typed where there is tax to pay. Where Payable is a minus, Paid is the same minus:
// the filed returns pulled from the portal hold it in both columns, and GSTR-9C 9Q (which the portal matches with
// Table 9 payable + Table 14 paid) takes it. Paid kept at nil made 9Q and 9R wrong until the pull (31 Dec 2026).
// Interest is typed in both columns.
import type { Gstr9ManualDoc, Tax } from './types';

export type T14Key = 'igst' | 'cgst' | 'sgst' | 'cess' | 'interest';
export const T14_HEAD: Record<Exclude<T14Key, 'interest'>, keyof Tax> = { igst: 'i', cgst: 'c', sgst: 's', cess: 'x' };

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100 || 0;

export function table14(typed: Gstr9ManualDoc['t14'], t10: Tax, t11: Tax): Gstr9ManualDoc['t14'] {
  const row = (k: Exclude<T14Key, 'interest'>) => {
    const payable = r2(t10[T14_HEAD[k]] - t11[T14_HEAD[k]]);
    return { payable, paid: payable < 0 ? payable : typed[k].paid };
  };
  return { igst: row('igst'), cgst: row('cgst'), sgst: row('sgst'), cess: row('cess'), interest: { ...typed.interest } };
}

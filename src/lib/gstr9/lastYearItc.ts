// Last year's ITC in Table 6A1 / Last Year Effect, in words (31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §80). A plus is ITC of
// last year claimed in this year's GSTR-3Bs. A minus is the opposite: last year's excess ITC given back through a minus in
// 4(A)(5). The two must never read the same. Words only, no figure is made here.

import type { Tax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const amount = (n: number) => Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const part = (t: Tax, sign: 1 | -1) => HEADS.filter((h) => t[h] * sign > 0.004).map((h) => `${NAME[h]} ${amount(t[h])}`).join(', ');

/** "Less: last year’s ITC claimed this year", or given back, or both on different heads. */
export function lastYearLabel(t: Tax): string {
  const took = part(t, 1) !== '';
  const gave = part(t, -1) !== '';
  if (gave && took) return 'Less: last year’s ITC claimed this year (a minus is given back, so it is added)';
  return gave ? 'Add: last year’s excess ITC given back this year' : 'Less: last year’s ITC claimed this year';
}

/** What Table 6A1 holds, each head on its own side. '' = nothing. */
export function lastYearWords(t: Tax): string {
  const took = part(t, 1);
  const gave = part(t, -1);
  return [
    took ? `Last year's ITC claimed in this year's GSTR-3Bs (Table 6A1): ${took}.` : '',
    gave ? `Last year's excess ITC given back in this year's GSTR-3Bs, netted as a minus in 4(A)(5) (Table 6A1 as a minus): ${gave}. This is ITC reversed, not ITC claimed.` : '',
  ].filter(Boolean).join(' ');
}

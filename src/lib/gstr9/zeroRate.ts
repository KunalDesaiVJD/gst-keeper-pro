// Sales entered at 0% in Part A, taxable income (docs/GSTR9_9C_WORKINGS.md §68).
//
// Part A is the sales tax is charged on. A row there with a value and no tax is counted as a taxable supply everywhere:
// Table 4 and GSTR-9C 7E take it, Table 5 does not, and Rule 42 leaves it out of E (exempt supplies), so ITC that has to
// be reversed on exempt sales is worked out too low without a word. Such a row belongs in Part B under its nature. The app
// cannot know the nature (exempt, nil rated, non-GST, or no supply at all), so it asks; it never moves a row by itself and
// it stops nothing.
import { NON_TAX_NATURE_LABEL, rowTax } from './engine';
import type { NonTaxNature, NonTaxRow, SalesDoc, SalesRow } from './types';

/** A value, no tax, and 0% or no rate typed. A row with a rate and no tax is the rate check's; an advance (4F) is not a sale. */
export const isZeroRateRow = (r: SalesRow): boolean => {
  const t = rowTax(r);
  return Math.abs(Number(r.taxable) || 0) >= 1 && !r.rate && !t.i && !t.c && !t.s && !t.x && r.category !== 'at';
};
export const zeroRateRows = (sales: Pick<SalesDoc, 'partA'>): SalesRow[] => sales.partA.filter(isZeroRateRow);

/** The natures a row may be moved under: its bucket settles it for an export, SEZ or e-commerce row, a person otherwise. */
export function naturesFor(r: SalesRow): NonTaxNature[] {
  if (r.category === 'exp_wp') return ['export_wo'];
  if (r.category === 'sez_wp') return ['sez_wo'];
  if (r.category === 'ecom') return ['ecom_95'];
  return ['exempt', 'nil', 'non_gst', 'not_in_gstr9'];
}
/** What the person says by choosing it, and what Rule 42 then does with it. */
export const NATURE_SURE: Partial<Record<NonTaxNature, string>> = {
  exempt: 'A notification exempts these goods or services. Rule 42 then counts them as exempt.',
  nil: 'The tariff rate is nil. Rule 42 then counts them as exempt.',
  non_gst: 'Outside GST (petrol, diesel, liquor), or no supply under Schedule III. Rule 42 leaves it out.',
  not_in_gstr9: 'Income in the books that no GST return carries. Rule 42 leaves it out.',
};

/** The same ledger as a Part B row, with its remembered "=…" amount. */
export function asPartB(r: SalesRow, nature: NonTaxNature): NonTaxRow {
  const f = r.f?.taxable;
  return { id: r.id, ledger: r.ledger, nature, amount: r.taxable, ...(f ? { f: { amount: f } } : {}) };
}
export function moveToPartB(sales: SalesDoc, id: string, nature: NonTaxNature): SalesDoc {
  const r = sales.partA.find((x) => x.id === id);
  if (!r || !isZeroRateRow(r) || sales.partB.some((x) => x.id === id)) return sales;
  return { ...sales, partA: sales.partA.filter((x) => x.id !== id), partB: [...sales.partB, asPartB(r, nature)] };
}

export const ZERO_RATE_WHY = 'A sale at 0% is not a taxable sale. Here it is left out of Table 5 and of the exempt sales in Rule 42, so the ITC to reverse can come out too low.';

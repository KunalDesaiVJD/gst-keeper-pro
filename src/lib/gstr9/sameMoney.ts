// Which lines of the GSTR-9 workings are views of the same money (18 Dec 2026): Payables counts "Paid through
// DRC-03" tax once by it (bvpRule.ts drc03TaxOnce), and remark effects add the same difference to a table once
// (remarkEffects.ts effectsInTable). No runtime imports, so node --experimental-strip-types scripts can load it.

/** types.ts FY_MONTHS, April to March. */
const FY_MONTH_KEYS: readonly string[] = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];

/**
 * Which view of the same money a books-vs-portal line belongs to, for counting "Paid through DRC-03" tax once
 * (18 Dec 2026). The same excess ITC shows on its GSTR-3B month (dti.may) and again on the year's 7J vs books
 * (itc.books); the same short output tax on its month (dto.*), on its Table 4 row (out.*); RCM on its months or on
 * the annual 4G line. Annexure-1 payable vs paid and 4N vs Table 9 compare the books' whole output tax, RCM
 * included, with Table 9 (3.1(d) included), so they are a view of output tax and RCM together ("whole").
 * Lines of one part are views of one difference: the months add up to one view, and the part counts its largest
 * view, per head; the output family counts the larger of (output part + RCM part) and its largest whole view.
 * Any other line is its own family.
 */
export type Part = 'itc' | 'out' | 'rcm' | 'whole';
/** Which view of which money a line is (exported for remark effects: the same money applied to a table once). */
export function drc03View(key: string): { family: string; part: Part | null; view: string } {
  const m = /^(dti|dto|rcm)\.([a-z]+)$/.exec(key);
  // The year's total asks only for what its months' own reasons leave, so months and total add up to one view.
  if (m && (m[2] === 'year' || FY_MONTH_KEYS.includes(m[2]))) {
    return m[1] === 'dti' ? { family: 'itc', part: 'itc', view: 'months' } : { family: 'out', part: m[1] === 'dto' ? 'out' : 'rcm', view: 'months' };
  }
  if (key === 'itc.books') return { family: 'itc', part: 'itc', view: key };
  if (key === 'ann1.paid' || key === 'g9.4n9') return { family: 'out', part: 'whole', view: key };
  // Table 4 rows, their total and Annexure-1 income (each takes off the rows already closed) add up to one view.
  if (/^out\./.test(key) || key === 'ann1.income') return { family: 'out', part: 'out', view: 'table4' };
  if (key === 'rcm.annual') return { family: 'out', part: 'rcm', view: key };
  return { family: key, part: null, view: key };
}


/**
 * Rows Tables 4 / 5 take off the total, shown as positive figures (25 Dec 2026, Kunal): credit notes (4I, 5H) and
 * downward amendments (5K). Books above the portal there means LESS supply and less tax, the reverse of every other
 * row, so whatever reads a direction (Table 10 / 11, "portal tax higher", the tax a DRC-03 owes) reads them turned
 * round. 4K − 4L is one line already net of 4L, so it is not here.
 */
const DEDUCTED_LINE = /^(out\.cr_nt|g9\.t5\.5[HK])$/;
export const isDeductedLine = (key: string | undefined): boolean => !!key && DEDUCTED_LINE.test(key);

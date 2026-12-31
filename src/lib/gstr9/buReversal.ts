// Builder on Partial ITC: the ITC reversed in a GSTR-3B when a building's BU (completion) is received, full or
// partial (Kunal, 31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §69). It is entered once, on Duties & Taxes › Input,
// and clears the month, the year, 7J vs books and GSTR-9C 12F by itself: nothing asks a reason for it.
//
// Why it is not an ordinary difference: Rule 42(3) works the credit of the whole project, from its start, at
// completion. The GSTR-3B of the month reverses it in one sum, against ITC most of which is of earlier years.
//   Of an earlier year: GSTN's consolidated FAQ on GSTR-9 / 9C (17 Dec 2025, Q27, Q30) keeps a reversal of a
//     preceding year's ITC out of the whole return ("only current-year reversals go in Table 7"). So it comes off
//     what the GSTR-3B reversed, and is in no row of Table 7. Netted inside a minus 4A(5), it sits in the portal's
//     6A, so it is taken out there with 6A1 (preceding-year ITC inside 6A), as a minus.
//   Of this year: it belongs in 7C (Rule 42). Netted in 4A(5) it has already left 6B, so 7J is right without 7C.
// A row counts as soon as its money is known: the GSTR-3B month, where it is shown and the amount (Kunal, 31 Dec 2026:
// an entry already made is never asked for again). The project, the BU's date and number, and whose ITC it is are a
// to-do on the row (`todo`); not chosen, the ITC is taken as of earlier years. What the GSTR-3B
// reversed beyond the row, or short of it, stays a difference and stops the sign-off as any other.
// Pure; the engine (engine.ts) reads it, scripts/verify-gstr9-bu-reversal.mjs checks it.

import { FY_MONTHS, type MonthKey, type Tax, type TaxIn } from './types';

export interface BuReversal {
  id: string;
  /** The month whose GSTR-3B carries the reversal (the quarter's last month for a quarterly filer). */
  month: MonthKey | null;
  project: string;
  scope: 'full' | 'partial' | null;
  /** Date of the BU permission (or first occupation), YYYY-MM-DD. */
  buDate: string;
  /** BU permission number, or the completion working it is taken from. */
  reference: string;
  /** Table 4(B)(1), or netted inside 4(A)(5). */
  shownIn: '4B1' | '4A5' | null;
  /** The reversal, positive. */
  tax: TaxIn;
  /** Whose ITC was reversed. */
  creditOf: 'earlier' | 'this' | 'both' | null;
  /** The part that is this FY's ITC, when it is of both. */
  thisYear: TaxIn;
  note: string;
}

export const emptyBuReversal = (id: string): BuReversal => ({
  id, month: null, project: '', scope: null, buDate: '', reference: '', shownIn: null,
  tax: { i: 0, c: 0, s: null, x: 0 }, creditOf: null, thisYear: { i: 0, c: 0, s: null, x: 0 }, note: '',
});

const HEADS = ['i', 'c', 's', 'x'] as const;
const NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
/** An empty SGST follows CGST. */
const tin = (t: Partial<TaxIn> | null | undefined): Tax => {
  const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  return { i: n(t?.i), c: n(t?.c), s: t?.s === null || t?.s === undefined ? n(t?.c) : n(t.s), x: n(t?.x) };
};
const Z = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const map = (f: (h: (typeof HEADS)[number]) => number): Tax => ({ i: f('i'), c: f('c'), s: f('s'), x: f('x') });
const add = (a: Tax, b: Tax): Tax => map((h) => a[h] + b[h]);
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const holds = (t: Tax) => HEADS.some((h) => Math.abs(t[h]) > 0.004);
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const words = (t: Tax) => HEADS.filter((h) => Math.abs(t[h]) > 0.004).map((h) => `${NAME[h]} ${inr(t[h])}`).join(', ') || 'nil';

export const BU_SHOWN_LABEL = { '4B1': 'Table 4(B)(1)', '4A5': 'Netted in Table 4(A)(5)' } as const;
export const BU_SCOPE_LABEL = { full: 'Full BU', partial: 'Partial BU' } as const;
export const BU_CREDIT_LABEL = { earlier: 'Earlier years', this: 'This year', both: 'Both' } as const;

/** The month's GSTR-3B, as the rows are read against it. */
export interface BuMonth {
  present: boolean;
  itc4a: Tax;
  itc4b1: Tax;
  itc4b2: Tax;
  /** E ÷ F of the period. */
  ratio: number;
  /** Typed as reversed for another reason (Rule 42 working, T3), inside 4(B)(1). */
  other: Tax;
  /** An approved Builder › ITC Reversal working is posted in this GSTR-3B: the working counts it by itself. */
  posted: boolean;
}

export interface BuRow {
  id: string;
  row: BuReversal;
  tax: Tax;
  thisYear: Tax;
  earlier: Tax;
  /** Why it does not count yet; null = it counts. */
  problem: string | null;
  /** Counted, but still to be filled in on the row. */
  todo: string[];
  /** What the GSTR-3B itself points to, or null when it says nothing. Shown, never taken without a press. */
  from3B: Tax | null;
  /** To look at; never stops anything. */
  notes: string[];
}

export interface BuYear {
  rows: BuRow[];
  /** Rows that count, by month. */
  months: Record<MonthKey, { in4B1: Tax; in4A5: Tax; all: Tax }>;
  total: Tax;
  /** This FY's ITC reversed in 4(B)(1): GSTR-9 7C. */
  this4B1: Tax;
  /** This FY's ITC, both ways. */
  thisYear: Tax;
  /** Earlier years' ITC, both ways: in no row of Table 7. */
  earlier: Tax;
  /** Netted inside 4(A)(5): what the filed 4A (and the portal's 6A) is short by. */
  in4A5: Tax;
  /** Of it, earlier years' ITC: out of 6A through 6A1, as a minus. */
  earlier4A5: Tax;
}

/**
 * The reversal a GSTR-3B points to. In 4(B)(1): what it reversed beyond the month's own residential share.
 * Netted in 4(A)(5): 4(B)(1) is the residential share of the month's own ITC, so own ITC = 4(B)(1) ÷ E÷F, and
 * what 4A falls short of it is the reversal.
 */
export function buFrom3B(m: BuMonth, shownIn: '4B1' | '4A5'): Tax | null {
  if (!m.present) return null;
  const own = map((h) => Math.max(0, m.itc4b1[h] - m.other[h]));
  if (shownIn === '4B1') {
    const t = map((h) => r2(Math.max(0, own[h] - Math.max(0, m.itc4a[h] - m.itc4b2[h]) * m.ratio)));
    return holds(t) ? t : null;
  }
  if (!(m.ratio > 0)) return null;
  const t = map((h) => (own[h] > 0.004 || m.itc4a[h] < -0.004 ? r2(Math.max(0, own[h] / m.ratio + m.itc4b2[h] - m.itc4a[h])) : 0));
  return holds(t) ? t : null;
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function readBuReversals(rows: BuReversal[] | null | undefined, monthOf: (m: MonthKey) => BuMonth, tol = 1): BuYear {
  const months = Object.fromEntries(FY_MONTHS.map((m) => [m, { in4B1: Z(), in4A5: Z(), all: Z() }])) as BuYear['months'];
  const out: BuYear = { rows: [], months, total: Z(), this4B1: Z(), thisYear: Z(), earlier: Z(), in4A5: Z(), earlier4A5: Z() };
  for (const row of rows ?? []) {
    const tax = tin(row.tax);
    const typedThis = tin(row.thisYear);
    const thisYear = row.creditOf === 'this' ? tax : row.creditOf === 'both' ? typedThis : Z();
    const earlier = map((h) => r2(tax[h] - thisYear[h]));
    const at = row.month ? monthOf(row.month) : null;
    const from3B = at && row.shownIn ? buFrom3B(at, row.shownIn) : null;
    const missing = [!row.month && 'the GSTR-3B month', !row.shownIn && 'where the GSTR-3B shows it', !holds(tax) && 'the amount'].filter(Boolean) as string[];
    const todo = [
      !row.creditOf && 'whose ITC it is (taken as earlier years’ until chosen)', !row.project?.trim() && 'the project', !row.scope && 'full or partial BU',
      !isDate(row.buDate ?? '') && 'the BU date', !row.reference?.trim() && 'the BU number or working it is taken from',
    ].filter(Boolean) as string[];
    const over4B1 = row.month && at ? HEADS.find((h) => out.months[row.month!].in4B1[h] + tax[h] > at.itc4b1[h] + tol) : undefined;
    const problem = missing.length ? `Not counted yet. Enter ${missing.join(', ')}.`
      : HEADS.some((h) => tax[h] < -0.004 || thisYear[h] < -0.004) ? 'Not counted: enter the reversal without a minus.'
        : row.creditOf === 'both' && (!holds(typedThis) || HEADS.some((h) => thisYear[h] > tax[h] + 0.004)) ? 'Not counted: enter how much of it is this year’s ITC, not more than the reversal.'
          : !at!.present ? 'Not counted: the GSTR-3B of this month is not on Portal data. For a quarterly return, choose the last month of the quarter.'
            : at!.posted ? 'Not counted: an approved Builder › ITC Reversal working is posted in this GSTR-3B and is counted by itself. Remove this row.'
              : row.shownIn === '4B1' && over4B1 ? `Not counted: Table 4(B)(1) of this GSTR-3B holds ${NAME[over4B1]} ${inr(at!.itc4b1[over4B1])}, less than the reversal entered.`
                : null;
    const notes: string[] = [];
    if (!problem) {
      if (from3B && HEADS.some((h) => Math.abs(from3B[h] - tax[h]) > tol)) notes.push(`The GSTR-3B points to ${words(from3B)}. The rest stays a difference below.`);
      if (row.shownIn === '4A5') notes.push('By law this reversal goes in Table 4(B)(1), not inside 4(A)(5). The net ITC is the same.');
      if (row.shownIn === '4A5' && holds(earlier)) notes.push(`GSTR-9 6A holds it as a minus, so 6A1 takes ${words(earlier)} out, also as a minus. Check that the portal accepts 6A1 with a minus.`);
      notes.push('No approved Builder › ITC Reversal working is behind this amount. Rule 42(3) needs the final working at completion.');
      const mo = out.months[row.month!];
      mo[row.shownIn === '4B1' ? 'in4B1' : 'in4A5'] = add(mo[row.shownIn === '4B1' ? 'in4B1' : 'in4A5'], tax);
      mo.all = add(mo.all, tax);
      out.total = add(out.total, tax);
      out.thisYear = add(out.thisYear, thisYear);
      out.earlier = add(out.earlier, earlier);
      if (row.shownIn === '4B1') out.this4B1 = add(out.this4B1, thisYear);
      else { out.in4A5 = add(out.in4A5, tax); out.earlier4A5 = add(out.earlier4A5, earlier); }
    }
    out.rows.push({ id: row.id, row, tax, thisYear, earlier, problem, todo: problem ? [] : todo, from3B, notes });
  }
  return out;
}

/** Months whose GSTR-3B reads like a BU reversal that no row holds yet: 4(A)(5) as a minus, or far more in 4(B)(1) than the month's own share. */
export interface BuHint { month: MonthKey; shownIn: '4B1' | '4A5'; tax: Tax }
export const BU_HINT_MIN = 1000;
export function buHints(rows: BuReversal[] | null | undefined, monthOf: (m: MonthKey) => BuMonth): BuHint[] {
  return FY_MONTHS.flatMap((m): BuHint[] => {
    if ((rows ?? []).some((r) => r.month === m)) return [];
    const at = monthOf(m);
    if (!at.present || at.posted || !(at.ratio > 0)) return [];
    const shownIn = HEADS.some((h) => at.itc4a[h] < -0.004) ? '4A5' as const : '4B1' as const;
    const tax = buFrom3B(at, shownIn);
    if (!tax) return [];
    // Within the month's own ITC it is only an excess reversal, which the carpet working holds or settles.
    const beyond = HEADS.some((h) => tax[h] >= BU_HINT_MIN && (shownIn === '4A5' || tax[h] > Math.max(0, at.itc4a[h] - at.itc4b2[h])));
    return beyond ? [{ month: m, shownIn, tax }] : [];
  });
}

/** GSTR-9C Table 13: the part of 12F that is this FY's ITC reversed at a BU, in the characters the utility takes. */
export const reasonBu = (t: Tax, financialYear: string, [books, row]: readonly [string, string] = ['Table 12A', 'Table 12F']): string =>
  `ITC of FY ${financialYear} reversed under rule 42 on receipt of the building use permission (${words(t)}) is reported in Table 7 of GSTR-9 or is already net in Table 6. The books in ${books} show ITC before this reversal, so it appears in ${row}.`;

// GSTR-9 Tables 8E and 8F from the ITC that lapsed (§75 of docs/GSTR9_9C_WORKINGS.md, Kunal, 31 Dec 2026:
// "why ITC lapsed not linked to 8E?").
//
// Table 8 compares GSTR-2B with the return, never the books. The form: 8D = 8A less 8B less 8C; 8E is the ITC that was
// available (in 8A) and not availed, 8F the part not availed because it was ineligible, and "ideally, if 8D is
// positive, the sum of 8E and 8F shall be equal to 8D". ITC "Not claimed, lapsed" on ITC reco is measured against the
// books, so it goes to 8E only as far as 8D shows ITC of 8A left unclaimed on that head. The rest is not in 8A (the bill
// is not in GSTR-2B), or it was claimed and reversed and is in 8B and Table 7 already: it stays out, and the row says so.
// A figure a person typed stays. 8E / 8F feed only 8K.
//
// Pure; no I/O.

import type { Workings } from './engine';
import { hasDisposition } from './bvpRule';
import { itcPlain } from './itcPlain';
import { sharedText } from './sharedRemarks';
import type { AnnualReturnDocs, Tax, TaxIn } from './types';

/** Workings verified or locked before this keep the 8E and 8F they were checked with. */
export const T8_LAPSED_FROM = '2026-12-31T13:35:00Z';

export function t8LapsedLegacyFor(period: { status?: string | null; locked_at?: string | null; verified_at?: string | null } | null | undefined): boolean {
  if (!period) return false;
  const before = (at: string) => new Date(at).getTime() < new Date(T8_LAPSED_FROM).getTime();
  if (period.status === 'locked') return !period.locked_at || before(period.locked_at);
  return !!period.verified_at && before(period.verified_at);
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const EPS = 0.005;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const map = (f: (h: (typeof HEADS)[number]) => number): Tax => ({ i: r2(f('i')), c: r2(f('c')), s: r2(f('s')), x: r2(f('x')) });
const some = (t: Tax, eps = EPS) => HEADS.some((h) => Math.abs(t[h]) > eps);
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "IGST 500.00, CGST and SGST 90.00 each" */
const list = (t: Tax): string => {
  const both = Math.abs(t.c) > EPS && t.c === t.s;
  return HEADS.filter((h) => Math.abs(t[h]) > EPS && !(both && h === 's'))
    .map((h) => (both && h === 'c' ? `CGST and SGST ${money(t.c)} each` : `${NAME[h]} ${money(t[h])}`)).join(', ');
};

export type T8LapsedRow = 'E' | 'F';

export interface T8Lapsed {
  /** Where the lapsed ITC goes: 8F when its reason says it is ineligible, else 8E. */
  row: T8LapsedRow;
  /** ITC that lapsed, as the reason on ITC reco says. */
  lapsed: Tax;
  /** The part of it in 8D: what the row takes. */
  inTable: Tax;
  /** The part 8D has no room for. */
  outside: Tax;
  /** A person typed the row. */
  typed: Record<T8LapsedRow, boolean>;
  /** The row was filled from it. */
  filled: boolean;
  /** Verified or locked before the rule: left as it was checked. */
  kept: boolean;
}

const typedTax = (v: TaxIn | null | undefined): boolean => !!v && (Math.abs(v.i) > EPS || Math.abs(v.c) > EPS || Math.abs(v.s ?? 0) > EPS || Math.abs(v.x) > EPS);
/** 8E / 8F hold a person's figure. A nil counts only when it was typed (`t8Typed`): the sheet starts at nil. */
export const t8RowTyped = (g: AnnualReturnDocs['gstr9'], row: T8LapsedRow): boolean => typedTax(row === 'E' ? g.t8E : g.t8F) || !!g.t8Typed?.[row];

const INELIGIBLE = /\b(in-?eligible|not eligible|blocked (credit|itc)|(credit|itc) (is )?blocked|17\s*\(\s*5\s*\))/i;
const NOT_INELIGIBLE = /\bnot (an? )?(in-?eligible|blocked)\b/i;

/** Fills 8E / 8F (and 8K, and what 8D leaves open) of finished workings from the ITC that lapsed. */
export function fillTable8Lapsed(w: Workings, docs: AnnualReturnDocs, legacy: boolean): void {
  const lapsed = itcPlain(w).outcome.find((r) => r.key === 'lapsed')?.value;
  if (!lapsed || !some(lapsed)) return;
  const t8 = w.g9.t8;
  const said = w.diffs.filter((d) => d.key === 'itc.books' || d.key === 'dti.year')
    .flatMap((d) => [hasDisposition(d.justification, 'lapsed') ? d.justification?.text : '', d.shared?.closes ? sharedText(d.shared) : '']).join(' ');
  const row: T8LapsedRow = INELIGIBLE.test(said) && !NOT_INELIGIBLE.test(said) ? 'F' : 'E';
  const typed = { E: t8RowTyped(docs.gstr9, 'E'), F: t8RowTyped(docs.gstr9, 'F') };
  const other = row === 'E' ? t8.F : t8.E;
  const inTable = map((h) => Math.min(Math.max(0, lapsed[h]), Math.max(0, t8.D[h] - other[h])));
  const filled = !legacy && !typed[row] && some(inTable);
  if (filled) {
    t8[row] = inTable;
    t8.K = map((h) => t8.E[h] + t8.F[h] + t8.J[h]);
    w.g9.t8Unsplit = map((h) => t8.D[h] - t8.E[h] - t8.F[h]);
  }
  w.g9.t8Lapsed = { row, lapsed, inTable, outside: map((h) => Math.max(0, lapsed[h] - inTable[h])), typed, filled, kept: legacy };
}

/** The one line beside 8E or 8F: what the row took, or why the lapsed ITC is not in it. Null = nothing to say. */
export function t8LapsedNote(w: Workings, row: T8LapsedRow): string | null {
  const L = w.g9.t8Lapsed;
  if (!L || L.row !== row) return null;
  const tol = Math.max(1, w.tolerance);
  if (L.kept) {
    const differs = map((h) => L.inTable[h] - w.g9.t8[row][h]);
    if (some(differs, tol)) return `Kept as it was checked. Lapsed ITC of ${list(L.inTable)} on ITC reco belongs here: the working has to be reopened to take it.`;
    return some(L.outside, tol) ? outsideNote(w, row) : null;
  }
  if (L.typed[row]) {
    const differs = map((h) => L.inTable[h] - w.g9.t8[row][h]);
    return some(differs, tol) ? `Typed, so it stays. ITC reco gives ${list(L.inTable) || 'nil'}.` : null;
  }
  const took = L.filled ? `Lapsed ITC from ITC reco${row === 'F' ? ', ineligible as its reason says' : ''}.` : '';
  const left = some(L.outside, tol) ? outsideNote(w, row) : '';
  return [took, left].filter(Boolean).join(' ') || null;
}

function outsideNote(w: Workings, row: T8LapsedRow): string {
  const out = w.g9.t8Lapsed!.outside;
  if (!some(w.g9.t8.A)) return `Lapsed ITC of ${list(out)} is not here yet: 8A is nil. Pull the GSTR-9 figures first.`;
  return `Lapsed ITC of ${list(out)} is not 8${row}: 8D has no such ITC unclaimed in GSTR-2B. The bill is not in 2B, or was claimed and reversed (Table 7).`;
}

const LAST_YEAR = /\b(previous|prev\.?|last|earlier|prior|preceding|py|ly)[\s'’]*(financial\s+)?(year|fy|itc)/i;

/**
 * 8D below nil, its reason says last year's ITC was claimed this year, but Table 6A1 does not hold it: that ITC is still
 * in 6(B), so in 8B. The amount per head that 6A1 lacks, else null.
 */
export function lastYearNotIn6A1(w: Workings): Tax | null {
  if (!w.g9.t8BSixBOnly || w.ctx.noItcBuilder || !some(w.g9.t8.A)) return null;
  const d = w.diffs.find((x) => x.key === 'g9.8D');
  const j = d?.justification;
  if (!d || !j?.text?.trim() || !(LAST_YEAR.test(j.text) || j.effect?.kind === 'prev_fy_itc')) return null;
  const lacks = map((h) => (w.g9.t8.D[h] < -w.tolerance && Math.abs(w.g9.t6A1Own[h]) <= w.tolerance ? -w.g9.t8.D[h] : 0));
  return some(lacks) ? lacks : null;
}
export const lastYearNotIn6A1Text = (t: Tax): string => `The reason on 8D says last year’s ITC was claimed this year (${list(t)}), but Table 6A1 is nil, so it still sits in 6(B) and 8B. Enter it as the last year effect on Duties & Taxes › Input: 8D then closes by itself.`;

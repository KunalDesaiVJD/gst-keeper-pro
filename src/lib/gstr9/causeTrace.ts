/**
 * Where a difference comes from (Kunal, 31 Dec 2026: "when the user is entering any remarks against that difference, such
 * kind of similar difference is not getting that remarks automatically"; docs/GSTR9_9C_WORKINGS.md §67).
 *
 * The figures of GSTR-9 / 9C flow: a row of Table 4 into its total, into Annexure-1, into what was paid, into GSTR-9C.
 * FEEDS says which lines can carry their difference into which, and which way round. `trace` then finds, for one line, the
 * lines its difference is made of: one line, two or three added up, or a line of its own for each tax head. It only
 * compares amounts; sharedRemarks.ts decides what a match closes.
 *
 * A match is never by an amount alone: the two lines must be joined in the flow. Lines that are causes themselves (a row
 * of Table 4, a month, RCM, 7J against the books) are therefore never matched with one another.
 */
import type { ValTax } from './types';

export const TAX_HEADS = ['i', 'c', 's', 'x'] as const;
type Head = keyof ValTax;

/** What a line measures: output tax (books − return), ITC (books − return), tax payable − paid, or value alone. */
type Pool = 'output' | 'itc' | 'paid' | 'value';

const T9_HEAD = /^(?:g9\.t9|typed\.t9payable)\.(igst|cgst|sgst|cess)$/;
const TURNOVER = /^gstr9c\.(5R|7G)$/;
const T5 = /^g9\.t5\./;
/** Table 4 rows (4K, 4L and 4I turn round, given by the caller). */
export const isOutRowKey = (key: string): boolean => /^out\.(?!total$|portal$)/.test(key);

/** The line's pool and its sign there; null = the line is in no flow. */
function placeOf(key: string, deducted: (key: string) => boolean): { pool: Pool; dir: 1 | -1 } | null {
  if (key === 'dto.pl' || /^(dto|rcm)\.(year|annual|[a-z]{3})$/.test(key) || key === 'out.total' || key === 'ann1.income') return { pool: 'output', dir: 1 };
  if (isOutRowKey(key)) return { pool: 'output', dir: deducted(key) ? -1 : 1 };
  if (/^dti\.(year|[a-z]{3})$/.test(key) || key === 'purchases.dt' || key === 'g9.8D') return { pool: 'itc', dir: 1 };
  if (key === 'itc.books' || key === 'gstr9c.12F' || key === 'gstr9c.14T') return { pool: 'itc', dir: -1 };
  if (key === 'ann1.paid' || key === 'g9.4n9' || T9_HEAD.test(key)) return { pool: 'paid', dir: 1 };
  if (key === 'gstr9c.9R') return { pool: 'paid', dir: -1 };
  if (TURNOVER.test(key) || T5.test(key) || key === 'sales.audit' || key === 'gstr9c.builder.5A') return { pool: 'value', dir: 1 };
  return null;
}

const PAID = /^(ann1\.(paid|income)|g9\.4n9|out\..+|(dto|rcm|dti)\..+|itc\.books)$/;
const ITC = /^(itc\.books|dti\..+|purchases\.dt|gstr9c\.(12F|14T))$/;
const VALUE = /^(out\.(?!portal$).+|g9\.t5\..+|sales\.audit|gstr9c\.(5R|7G|builder\.5A))$/;

/** The lines whose difference can show again on `key`. */
function feeds(key: string): RegExp | null {
  if (key === 'out.total') return /^out\.(?!total$|portal$)/;
  if (key === 'ann1.income') return /^(out\.(?!portal$)|(rcm|dto)\.)/;
  if (key === 'ann1.paid' || key === 'g9.4n9' || key === 'gstr9c.9R') return new RegExp(`${PAID.source}|${T9_HEAD.source}`);
  if (T9_HEAD.test(key)) return new RegExp(`${PAID.source}|^gstr9c\\.9R$|${T9_HEAD.source}`);
  if (key === 'gstr9c.12F' || key === 'gstr9c.14T' || key === 'g9.8D' || key === 'purchases.dt') return ITC;
  if (key === 'dto.pl') return /^((dto|rcm)\.|out\.(?!portal$)|ann1\.income$)/;
  if (TURNOVER.test(key) || key === 'gstr9c.builder.5A' || key === 'sales.audit') return VALUE;
  if (T5.test(key)) return VALUE;
  return null;
}

/** Lines that only show again what other lines ask: they can wait for the answer given there (the rest are causes, and are asked). */
export const followsOthers = (key: string): boolean =>
  key === 'out.total' || key === 'ann1.income' || key === 'ann1.paid' || key === 'g9.4n9' || T9_HEAD.test(key)
  || TURNOVER.test(key) || key === 'gstr9c.9R' || key === 'gstr9c.12F' || key === 'gstr9c.14T';

const TYPED = /^(typed\..+?)(?:\.[ticsx])?$/;

/**
 * Figures typed over the portal's: the heads of one row are typed for one reason, and the same amount typed on another
 * row (moved, or added on one and taken off the other) is that move. `left` / `amount`: the difference on the line's head.
 */
export function sameTypedMatter(a: string, left: number, b: string, amount: number, tolerance: number): boolean {
  const x = TYPED.exec(a);
  const y = TYPED.exec(b);
  if (!x || !y || a === b || T9_HEAD.test(a) || T9_HEAD.test(b)) return false;
  return x[1] === y[1] || (Math.abs(left) >= SMALL && nearAmount(Math.abs(left), Math.abs(amount), tolerance));
}

/** Lines closed by their own rules: a cause traced to one of these closes the line that shows it again. */
export const isResult = (key: string): boolean => followsOthers(key) && !key.startsWith('gstr9c.');

/** One explained (or asked) difference that may show again elsewhere. */
export interface Atom<S> {
  key: string;
  amount: ValTax;
  hasTax: boolean;
  hasTaxable: boolean;
  /** A single month: matched alone, never added up with others. */
  month: boolean;
  /** Only a part of its line (one reason of a split). */
  part?: true;
  from: S;
}

export interface Traced<S> {
  atoms: Array<Atom<S>>;
  /** The heads they explain, of those that differ. */
  heads: Head[];
  /** They explain every head that differs. */
  whole: boolean;
  how: 'one' | 'sum' | 'heads';
}

export interface TraceLine { key: string; left: ValTax; hasTax: boolean; hasTaxable: boolean }

/** Two amounts are one: within ₹2 or 2%, never more than the working's tolerance. */
export const nearAmount = (a: number, b: number, tolerance: number): boolean =>
  Math.abs(a - b) <= Math.min(tolerance, Math.max(2, Math.abs(a) * 0.02)) + 1e-9;

/** Below this an amount is too common to add up or to look for head by head. */
const SMALL = 100;

/** Table 9 has a line for each head, and CGST and SGST are one tax: the same amount on both is one difference. */
function isOtherHalf(a: string, b: string): boolean {
  const pair = [T9_HEAD.exec(a)?.[1], T9_HEAD.exec(b)?.[1]].sort().join();
  return pair === 'cgst,sgst';
}

/** The amount of an atom as it reads on the line; null = that line does not feed this one. */
function readOn(line: TraceLine, a: Atom<unknown>, deducted: (key: string) => boolean): ValTax | null {
  if (a.key === line.key || !feeds(line.key)?.test(a.key)) return null;
  const to = placeOf(line.key, deducted);
  const from = placeOf(a.key, deducted);
  if (!to || !from) return null;
  // Value lines read one another's value, whichever way each is set up.
  const same = to.pool === from.pool || to.pool === 'value' ? 1 : from.pool === 'itc' ? -1 : 1;
  const k = to.dir * from.dir * same;
  const [c, s] = isOtherHalf(line.key, a.key) ? [a.amount.s, a.amount.c] : [a.amount.c, a.amount.s];
  return { t: k * a.amount.t, i: k * a.amount.i, c: k * c, s: k * s, x: k * a.amount.x };
}

/**
 * The lines the difference of `line` is made of, best first by the order of `atoms`. A line whose difference is value
 * alone also matches the other way round (a turnover line reads return − books, a Table 5 row books − return).
 */
export function trace<S>(line: TraceLine, atoms: Array<Atom<S>>, tolerance: number, deducted: (key: string) => boolean): Traced<S> | null {
  const heads: Head[] = [
    ...(line.hasTaxable && Math.abs(line.left.t) > tolerance + 1e-9 ? ['t' as const] : []),
    ...(line.hasTax ? TAX_HEADS.filter((h) => Math.abs(line.left[h]) > tolerance + 1e-9) : []),
  ];
  if (!heads.length) return null;
  const valueOnly = !line.hasTax;
  const read = atoms.flatMap((a) => {
    const v = readOn(line, a, deducted);
    if (!v || (heads.includes('t') && !a.hasTaxable) || !heads.some((h) => Math.abs(v[h]) > tolerance + 1e-9)) return [];
    // A supply with tax is never a Table 5 row's difference.
    if (T5.test(line.key) && a.hasTax && TAX_HEADS.some((h) => Math.abs(v[h]) > tolerance + 1e-9)) return [];
    return [{ a, v }];
  });
  // A small value alone is rounding somewhere, not a cause.
  if (valueOnly && Math.abs(line.left.t) < SMALL) return null;
  const meets = (h: Head, v: number) => nearAmount(line.left[h], v, tolerance) || (valueOnly && nearAmount(line.left[h], -v, tolerance));
  const one = read.find(({ v }) => heads.every((h) => meets(h, v[h])));
  if (one) return { atoms: [one.a], heads, whole: true, how: 'one' };

  const big = heads.some((h) => Math.abs(line.left[h]) >= SMALL);
  if (big) {
    // Two or three added up, to the rupee: with one figure to go by, two only.
    const figures = new Set(heads.map((h) => Math.round(Math.abs(line.left[h]))));
    const list = read.filter(({ a, v }) => !a.month && heads.some((h) => Math.abs(v[h]) > 2 * tolerance)).slice(0, 12);
    const adds = (...x: typeof list) => new Set(x.map((y) => y.a.key)).size === x.length
      && heads.every((h) => Math.abs(line.left[h] - x.reduce((s, y) => s + y.v[h], 0)) <= Math.min(tolerance, 2) + 1e-9);
    for (let p = 0; p < list.length; p += 1) {
      for (let q = p + 1; q < list.length; q += 1) {
        if (adds(list[p], list[q])) return { atoms: [list[p].a, list[q].a], heads, whole: true, how: 'sum' };
        for (let r = q + 1; figures.size > 1 && r < list.length; r += 1) {
          if (adds(list[p], list[q], list[r])) return { atoms: [list[p].a, list[q].a, list[r].a], heads, whole: true, how: 'sum' };
        }
      }
    }
  }
  // A line of its own for each head: IGST from one, CGST and SGST from another. Value goes with tax, never by itself.
  if (heads.includes('t')) return null;
  const found = new Map<Head, Atom<S>>();
  heads.forEach((h) => {
    const hit = Math.abs(line.left[h]) >= SMALL ? read.find(({ v }) => nearAmount(line.left[h], v[h], tolerance)) : undefined;
    if (hit) found.set(h, hit.a);
  });
  // CGST and SGST are one figure: half of the pair explains nothing.
  if (heads.includes('c') && heads.includes('s') && found.has('c') !== found.has('s')) { found.delete('c'); found.delete('s'); }
  if (!found.size) return null;
  return { atoms: [...new Set(found.values())], heads: [...found.keys()], whole: found.size === heads.length, how: 'heads' };
}

// ITC reco in plain words (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §49): ITC in the books, ITC claimed, the
// difference, and what happens to it. It only reads the workings and the reasons already saved: no figure, check or
// reason is made here. Shared by the desktop card and the phone.

import { lastYearLabel } from './lastYearItc';
import { booksReversalLabel } from './noItcBuilder';
import type { DiffLine, Workings } from './engine';
import { isItcStop } from './itcStop';
import { T13_IMPORT_KEY } from './table8Imports';
import { partDiffs, yearAnswerOnBooks } from './bvpRule';
import type { BvpDisposition, Tax, ValTax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
type Head = (typeof HEADS)[number];
const NAME: Record<Head, string> = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' };
const nil = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const map = (f: (h: Head) => number): Tax => ({ i: r2(f('i')), c: r2(f('c')), s: r2(f('s')), x: r2(f('x')) });
const holds = (t: Tax) => HEADS.some((h) => Math.abs(t[h]) > 0.004);
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type ItcPlainKey =
  | 'bookLedger' | 'carpet' | 'prevBooks' | 'cgBooks' | 'books'
  | 'buBooks' | 'r42Books' | 'g3b' | 'lastYear' | 'buEarlier' | 'reversed' | 'otherItc' | 'claimed'
  | 'more' | 'less'
  | 'next' | 'lapsed' | 'drc03' | 'reversedNext' | 'open' | 'rounding';

export interface ItcPlainRow { key: ItcPlainKey; label: string; value: Tax; kind?: 'total' | 'sub' }

export interface ItcPlain {
  /** Books, then the GSTR-3B, each down to this year's own ITC. */
  figures: ItcPlainRow[];
  /** Claimed more, or less, than the books. */
  difference: ItcPlainRow[];
  /** What happens to it: only the rows that hold something. */
  outcome: ItcPlainRow[];
  /** One sentence for each head that differs (heads that read the same are one sentence). */
  words: string[];
  /** What is left to do, in order; empty = nothing. */
  todo: Array<{ text: string; tone: 'stop' | 'do' }>;
  /** Payables holds another amount than the reason pays back, per head (Payables less the reason). */
  payablesGap: Tax | null;
  /** Every head ties within tolerance. */
  ties: boolean;
}

/** The lines that stop sign-off while open (itcStop.ts), in plain words. */
const STOP_WORDS: Record<string, string> = {
  'itc.books': 'Say why the books and the GSTR-3B differ',
  'itc.t13': 'Table 13 is more than the ITC left unclaimed: answer the question below',
  [T13_IMPORT_KEY]: 'Say how much of Table 13 is import of goods (ITC reco › Tables 8, 12 & 13)',
  'itc.6J': 'Table 6 does not add up to the GSTR-3B: see the full working',
  'itc.7e4b1': 'Reversals in GSTR-9 Table 7 and in the GSTR-3Bs differ',
  'purchases.dt': 'ITC on the Purchases step and on Duties & Taxes differ',
  'dti.year': 'Give the reason for the year on Duties & Taxes › Input',
};

const isLine = (key: string) => (d: DiffLine) => d.key === key;
/** A line closed by a reason that stands. */
const stands = (d: DiffLine | undefined): d is DiffLine => !!d && d.requiresReason && !d.open && !d.bvp?.problem;

export function itcPlain(w: Workings): ItcPlain {
  const I = w.itc;
  const g9 = w.g9;
  const tol = w.tolerance + 1e-9;
  const books = w.diffs.find(isLine('itc.books'));
  const year = w.diffs.find(isLine('dti.year'));

  // Down to this year's own ITC on each side; a step that holds nothing is not shown.
  const figures: ItcPlainRow[] = [];
  const push = (key: ItcPlainKey, label: string, value: Tax) => { if (holds(value)) figures.push({ key, label, value, kind: 'sub' }); };
  if (holds(I.carpetInBooks) || holds(I.prevFyInBooks) || holds(I.cgNotInBooks) || holds(I.buInBooks) || holds(I.r42InBooks)) {
    push('bookLedger', 'ITC in our books', I.asPerBookLedger);
    push('carpet', `Less: ${booksReversalLabel(w.ctx)}`, I.carpetInBooks);
    push('buBooks', 'Less: this year’s ITC reversed at BU', I.buInBooks);
    push('r42Books', 'Less: Rule 42 / 43 reversal in Table 7', I.r42InBooks);
    push('prevBooks', 'Less: last year’s ITC in the books', I.prevFyInBooks);
    push('cgBooks', 'Less: reversal on capital goods sold', I.cgNotInBooks);
  }
  figures.push({ key: 'books', label: figures.length ? 'This year’s ITC as per books' : 'ITC as per books', value: I.asPerBook, kind: 'total' });
  // Earlier years' ITC reversed at a BU inside 4(A)(5): out of 6A through 6A1 as a minus, so it is added back here (docs §69).
  const buEarlier = map((h) => g9.t6A1Own[h] - g9.t6.A1[h]);
  const otherItc = map((h) => I.total7J[h] - (g9.t6.A[h] - g9.t6.A1[h] - g9.t7I[h]));
  const steps = holds(g9.t6A1Own) || holds(buEarlier) || holds(g9.t7I) || holds(otherItc);
  if (steps) {
    push('g3b', 'ITC claimed in GSTR-3B', g9.t6.A);
    push('lastYear', lastYearLabel(g9.t6A1Own), g9.t6A1Own);
    push('buEarlier', 'Add: earlier years’ ITC reversed at BU inside 4(A)(5)', buEarlier);
    push('reversed', 'Less: ITC reversed (GSTR-9 Table 7)', g9.t7I);
    push('otherItc', 'Other ITC (transition credit, rounding)', otherItc);
  }
  figures.push({ key: 'claimed', label: steps ? 'This year’s ITC claimed' : 'ITC claimed in GSTR-3B', value: I.total7J, kind: 'total' });

  const more = map((h) => Math.max(0, I.residual[h]));
  const less = map((h) => Math.max(0, -I.residual[h]));
  const difference: ItcPlainRow[] = [];
  if (holds(more)) difference.push({ key: 'more', label: 'Claimed more than the books', value: more, kind: 'total' });
  if (holds(less)) difference.push({ key: 'less', label: 'Claimed less than the books', value: less, kind: 'total' });
  const ties = HEADS.every((h) => Math.abs(I.residual[h]) <= tol);

  // What the reason that stands says, head by head: this line's own, else the one on Duties & Taxes. With neither, not explained.
  const by: Record<'next' | 'lapsed' | 'drc03' | 'reversedNext' | 'open', Tax> = { next: nil(), lapsed: nil(), drc03: nil(), reversedNext: nil(), open: nil() };
  const asked = !!books?.bvp && !books.informational;
  const put = (h: Head, disposition: BvpDisposition | undefined, v: number) => {
    // v is return − books. A part of ₹1 or less is rounding.
    if (Math.abs(v) <= 1) return;
    if (disposition === 't13') by.next[h] += -v;
    else if (disposition === 'lapsed') by.lapsed[h] += -v;
    else if (disposition === 'drc03') by.drc03[h] += v;
    else if (disposition === 't12') by.reversedNext[h] += v;
    else by.open[h] += Math.abs(v);
  };
  if (asked && books) {
    // A month's reason for the same money serves here too (sharedRemarks.ts).
    const lent = books.shared?.closes && !books.requiresReason && !books.bvp!.covered ? books.shared : null;
    const own = lent ? partDiffs({ disposition: lent.disposition, split: lent.split }, books.bvp!.residual)
      : stands(books) ? partDiffs(books.justification, books.bvp!.residual) : [];
    const said = stands(year) && year.bvp
      ? yearAnswerOnBooks(year.justification, neg(year.bvp.residual), I.residual, w.tolerance) : [];
    HEADS.forEach((h) => {
      const d = I.residual[h];
      if (Math.abs(d) <= tol) return;
      if (Math.abs(books.bvp!.residual[h]) > 0.004) {
        if (own.length) own.forEach((p) => put(h, p.disposition, p.diff[h]));
        else by.open[h] = Math.abs(d);
        return;
      }
      const s = said.find((x) => x.head === h);
      if (!s) { by.open[h] = Math.abs(d); return; }
      partDiffs({ disposition: s.disposition, split: s.split }, s.diff).forEach((p) => put(h, p.disposition, p.diff[h]));
    });
  }
  const rounding = asked ? map((h) => {
    if (Math.abs(I.residual[h]) <= tol || by.open[h]) return 0;
    return I.residual[h] - (by.drc03[h] + by.reversedNext[h] - by.next[h] - by.lapsed[h]);
  }) : nil();
  const paidBy = stands(books) && hasDrc(books) ? books : stands(year) && hasDrc(year) ? year : undefined;
  const paid = !!paidBy && !paidBy.untied;
  const outcome: ItcPlainRow[] = ([
    ['next', 'Claimed in next year’s GSTR-3B'],
    ['lapsed', 'Lapsed, will not be claimed'],
    ['reversedNext', 'Reversed in next year’s GSTR-3B'],
    ['drc03', paid ? 'Paid back by DRC-03' : 'To be paid back by DRC-03, with interest'],
    ['open', 'Not explained yet'],
  ] as const).map(([key, label]) => ({ key, label, value: map((h) => by[key][h]) })).filter((r) => holds(r.value));
  if (holds(rounding)) outcome.push({ key: 'rounding', label: 'Rounding', value: rounding, kind: 'sub' });

  // One sentence a head; heads that say the same are named together.
  const said = new Map<string, string[]>();
  HEADS.forEach((h) => {
    const d = I.residual[h];
    if (Math.abs(d) <= tol) return;
    const parts = [
      by.next[h] ? `${money(by.next[h])} of the books’ ITC is claimed next year` : '',
      by.lapsed[h] ? `${money(by.lapsed[h])} has lapsed` : '',
      by.reversedNext[h] ? `${money(by.reversedNext[h])} is reversed next year` : '',
      by.drc03[h] ? `${money(by.drc03[h])} ${paid ? 'is' : 'is to be'} paid back by DRC-03` : '',
      by.open[h] ? 'the reason is not given yet' : '',
    ].filter(Boolean);
    // "825 is claimed next year, so 49,885 is to be paid back": the two run opposite ways on one head.
    const last = parts.pop();
    const tail = !last ? '' : !parts.length ? last : `${parts.join(', ')}${by.drc03[h] && by.next[h] ? ', so' : ' and'} ${last}`;
    const text = `claimed ${money(Math.abs(d))} ${d > 0 ? 'more' : 'less'} than the books.${tail ? ` ${tail.charAt(0).toUpperCase()}${tail.slice(1)}.` : ''}`;
    said.set(text, [...(said.get(text) ?? []), NAME[h]]);
  });
  const words = [...said].map(([text, heads]) => `${heads.length > 1 ? `${heads.slice(0, -1).join(', ')} and ${heads[heads.length - 1]} (each)` : heads[0]}: ${text}`);

  const todo: ItcPlain['todo'] = [];
  w.diffs.filter(isItcStop).forEach((d) => todo.push({ text: `${STOP_WORDS[d.key] ?? d.label} (${list(d.diff)}).`, tone: 'stop' }));
  if (holds(by.drc03) && paidBy && !paid) todo.push({ text: `Pay ${list(map((h) => by.drc03[h]))} by DRC-03 with interest, and record it on Payables.`, tone: 'do' });
  // Partial-ITC builder: a reversal the GSTR-3Bs made short is no difference with the books (Table 7 has it in full), but is still to pay.
  const short = w.payables.input.components.find((c) => c.key === 'carpet')?.value ?? nil();
  const owed = map((h) => (w.payables.input.balance[h] > tol ? Math.max(0, short[h]) : 0));
  if (HEADS.some((h) => owed[h] > tol)) todo.push({ text: `The GSTR-3Bs reversed too little for the residential area (${list(owed)}): pay it with interest, see Payables.`, tone: 'do' });
  // Payables carries the same money on more than one line: Annexure-3 row 3, 9C Table 16 and what the reasons add to them.
  const carried = w.payables.input.components.filter((c) => ['excessItc', 'c16', 'drc03Bvp'].includes(c.key));
  const gap = map((h) => (by.drc03[h] ? carried.reduce((a, c) => a + c.value[h], 0) - by.drc03[h] : 0));
  const payablesGap = !I.t12Legacy && HEADS.some((h) => Math.abs(gap[h]) > tol) ? gap : null;
  return { figures, difference, outcome, words, todo, payablesGap, ties };
}

const neg = (v: ValTax): ValTax => ({ t: -v.t, i: -v.i, c: -v.c, s: -v.s, x: -v.x });
const hasDrc = (d: DiffLine) => partDiffs(d.justification, neg(d.diff)).some((p) => p.disposition === 'drc03');
/** "IGST 49,885.00, CGST 10.00" */
export const list = (t: Tax): string => HEADS.filter((h) => Math.abs(t[h]) > 0.004).map((h) => `${NAME[h]} ${money(Math.abs(t[h]))}`).join(', ');

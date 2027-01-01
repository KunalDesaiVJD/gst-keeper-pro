// The one question on ITC the books hold above 7J (Kunal, 25 Dec 2026; docs §34): is Table 13 the whole of it? Yes or
// No, with a remark, written on 7J vs books and Table 13 together. Shared by the desktop card and the phone.
import { useCallback, useMemo } from 'react';
import { itcAnswer, saysWhy, SAY_WHY } from '@/lib/gstr9/itcStop';
import { hasDisposition, namesDrc03 } from '@/lib/gstr9/bvpRule';
import { blanksWhy, hasBlanks } from '@/lib/gstr9/remarkBlanks';
import type { Tax } from '@/lib/gstr9/types';
import type { DiffLine } from '@/lib/gstr9/engine';
import type { ReasonPick } from '@/lib/gstr9/itcClaims';
import { wordsWhy } from '@/lib/gstr9/remarkView';
import { useWorkspace } from '../WorkspaceContext';
import { taxToIn } from './helpers';

const HEADS = ['i', 'c', 's', 'x'] as const;
const HEAD_NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;

/** "2025-26" → "2026-27". */
const nextFy = (fy: string) => {
  const y = Number(fy.slice(0, 4)) + 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
};

export interface ItcAnswerState {
  /** The question applies: ITC is left unclaimed, or Table 13 holds more than that. */
  asked: boolean;
  /** ITC left unclaimed this year (books − 7J, where positive). */
  unclaimed: Tax;
  t13: Tax;
  /** Unclaimed less Table 13. */
  gap: Tax;
  /** The answer that stands; null while a line is open. */
  answer: 'yes' | 'no' | null;
  /** The answer is the reason given on Duties & Taxes (docs §41). */
  fromDuties: boolean;
  remark: string;
  yesRemark: string;
  /** What is wrong with the answer that stands, in words. */
  problem: string | null;
  /** Reversals the GSTR-3B had already left out of 4A, still in 7H1. */
  insideA: Tax | null;
  insideAOut: Tax | null;
  save: (yes: boolean, remark: string) => void;
  /** Keep those reversals out of 7H1, or put them back. */
  setInsideA: (on: boolean) => void;
  /** What the answer writes on 7J vs books: the line and its reason, for the check of the words. */
  line: DiffLine | undefined;
  pickFor: (yes: boolean) => ReasonPick;
  /** Why this remark cannot be saved; null = it can. */
  remarkProblem: (yes: boolean, remark: string) => string | null;
}

export function useItcAnswer(): ItcAnswerState {
  const { workings: w, justify, update, financialYear } = useWorkspace();
  const I = w.itc;
  const tol = w.tolerance;
  const books = w.diffs.find((d) => d.key === 'itc.books');
  const over = w.diffs.find((d) => d.key === 'itc.t13');
  const on = !w.ctx.itcStopLegacy && !w.ctx.noItcBuilder && !!books?.bvp;
  const above = (t: Tax) => HEADS.some((h) => t[h] > tol + 1e-9);
  const unclaimed = I.t13Suggested;
  const t13 = w.g9.t13;
  const short = above(unclaimed);

  const keepsReason = useCallback((yes: boolean) => !yes && !!books && !books.stale && books.requiresReason && !!books.justification?.text?.trim()
    && (!books.open || !!books.saysOther) && (hasDisposition(books.justification, 'lapsed') || !!over), [books, over]);
  const pickFor = useCallback((yes: boolean): ReasonPick => {
    if (keepsReason(yes)) return { disposition: books!.justification!.disposition, split: books!.justification!.split };
    const a = itcAnswer(yes, I.residual, w.g9.t12, w.g9.t13, tol);
    return { disposition: a.split ? undefined : a.disposition ?? undefined, split: a.split ?? undefined };
  }, [keepsReason, books, I.residual, w.g9.t12, w.g9.t13, tol]);

  const save = useCallback((yes: boolean, remark: string) => {
    if (!books) return;
    // Only the words change on a No that stands: a reason split further than this card asks (ITC in excess on DRC-03, say) is kept.
    if (keepsReason(yes)) {
      justify('itc.books', remark, books.diff);
      if (over) justify('itc.t13', remark, over.diff);
      return;
    }
    const a = itcAnswer(yes, I.residual, w.g9.t12, w.g9.t13, tol);
    const next = a.t13;
    if (next && HEADS.some((h) => next[h] !== w.g9.t13[h])) update('gstr9', (d) => ({ ...d, t13: taxToIn(next) }), { action: 'Table 13 answered Yes' });
    if (a.disposition || a.split) justify('itc.books', remark, books.diff, a.split ? null : a.disposition, a.split);
    // Table 13 is now the answer: an amount the GSTR-9 effect had added there is no longer its own to undo or carry forward.
    if (next && books.justification?.effect?.status === 'applied' && books.justification.effect.kind === 'next_fy_t13') {
      update('justifications', (j) => {
        const { effect: _effect, ...rest } = j.lines['itc.books'];
        return { ...j, lines: { ...j.lines, 'itc.books': rest } };
      }, { action: 'Table 13 answered Yes' });
    }
    if (over && !yes) justify('itc.t13', remark, over.diff);
  }, [books, over, I.residual, w.g9.t12, w.g9.t13, tol, justify, update, keepsReason]);

  const setInsideA = useCallback((v: boolean) => {
    update('gstr9', (d) => ({ ...d, t7: { ...d.t7, revInside4A: v } }), { action: v ? 'Reversals already out of 4A taken out of 7H1' : 'Reversals put back in 7H1' });
  }, [update]);

  return useMemo(() => {
    // Answered on Duties & Taxes: that reason is the answer here, until one is given on this card.
    const year = w.diffs.find((d) => d.key === 'dti.year')?.justification ?? null;
    const served = books?.bvp?.askedOn === 'dti.year' && !books.requiresReason;
    // The reason of the same money on another line serves here too (sharedRemarks.ts).
    const shared = books?.shared?.closes && !books.requiresReason ? w.diffs.find((d) => d.key === books.shared!.sources[0]?.key)?.justification ?? null : null;
    const by = served ? year : books?.justification ?? shared;
    const j = short ? by : over?.justification ?? (over?.explained ? by : null);
    const open = (short && !!books?.open) || !!over?.open;
    // Heads where the return claims more than the books, not in Table 12: the same remark names their DRC-03.
    const paid = HEADS.map((h) => ({ h, v: Math.max(0, I.residual[h] - w.g9.t12[h]) })).filter((p) => I.residual[p.h] > tol + 1e-9);
    const aboveBooks = paid.some((p) => p.v > tol + 1e-9) ? paid.map((p) => `${HEAD_NAME[p.h]} ${I.residual[p.h].toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(', ') : '';
    const drc03Said = w.diffs.some((d) => d.key.startsWith('dti.') && !d.open && hasDisposition(d.justification, 'drc03'));
    return {
      asked: on && (short || !!over),
      unclaimed, t13,
      gap: { i: unclaimed.i - t13.i, c: unclaimed.c - t13.c, s: unclaimed.s - t13.s, x: unclaimed.x - t13.x },
      answer: open ? null : over || hasDisposition(by, 'lapsed') ? 'no' : 'yes',
      fromDuties: !open && !!j && (served ? j === year : j === shared),
      remark: j?.text ?? '',
      yesRemark: `ITC of FY ${financialYear} not claimed in this year's GSTR-3B; claimed in the GSTR-3B of FY ${nextFy(financialYear)} (Table 13).${aboveBooks && drc03Said ? ` ${aboveBooks} claimed above the books is paid through DRC-03, as on Duties & Taxes.` : ''}`,
      problem: open ? (j?.text && short ? books?.bvp?.problem ?? null : null) : null,
      insideA: on && stillTwice(I.insideA, I.insideAOut, I.residual, tol) ? I.insideA : null,
      insideAOut: on && above(I.insideAOut) ? I.insideAOut : null,
      save, setInsideA, line: books, pickFor,
      remarkProblem: (yes, remark) => (!remark.trim() ? 'Write the remark.' : hasBlanks(remark) ? blanksWhy(remark) : !yes && !saysWhy(remark) ? SAY_WHY
        : aboveBooks && !namesDrc03(remark) ? `The return claims ${aboveBooks} above the books: name its DRC-03 in the remark too.`
        : books && short ? wordsWhy(books, remark, pickFor(yes).disposition ?? null, pickFor(yes).split ?? null, w) : null),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, short, books, over, unclaimed, t13, financialYear, I.insideA, I.insideAOut, I.residual, w.g9.t12, w.diffs, tol, save, setInsideA, pickFor]);
}

/** Some of it is still in 7H1, on a head where 7J is below the books (else nothing is understated). */
const stillTwice = (found: Tax, out: Tax, residual: Tax, tol: number) => HEADS.some((h) => found[h] - out[h] > tol + 1e-9 && residual[h] < -tol);

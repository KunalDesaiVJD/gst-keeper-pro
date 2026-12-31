// GSTR-9 / 9C: an ITC difference nobody has explained is a hard stop (Kunal, 25 Dec 2026; docs/GSTR9_9C_WORKINGS.md §34).
//
// 6B input services is the working's balancing figure, so Table 6 always ties and the ITC the return and the books
// do not agree on shows only as 7J vs books. That line now closes only on what really happened, and while one of the
// lines below is open the working cannot be marked prepared, verified or locked, a GSTR-9C client included.
//
// Table 13 is answered Yes or No, never "suggested": Yes = Table 13 is the whole ITC left unclaimed this year
// (books − 7J), No = it is not, and the remark says why. One answer closes 7J vs books and Table 13 together.

import { T13_IMPORT_KEY } from './table8Imports';
import type { BvpDisposition, BvpSplitPart, Tax } from './types';

/** Workings locked before this keep the earlier rule while locked. */
export const ITC_STOP_FROM = '2026-12-25T12:00:00Z';

export function itcStopLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(ITC_STOP_FROM).getTime();
}

/** The ITC lines that stop Mark prepared, Verify and Review & lock of every client while open. */
export const ITC_STOP_KEYS: readonly string[] = ['itc.books', 'itc.t13', 'itc.6J', 'itc.7e4b1', 'purchases.dt', 'dti.year', T13_IMPORT_KEY];
export const isItcStop = (d: { key: string; open: boolean }): boolean => d.open && ITC_STOP_KEYS.includes(d.key);

/** A remark that says something: "Rsvm" or "ITC lapsed" does not. */
export const MIN_ITC_REMARK = 20;
export const saysWhy = (text: string | null | undefined): boolean => {
  const t = (text ?? '').trim();
  return t.length >= MIN_ITC_REMARK && t.split(/\s+/).length >= 3;
};
export const SAY_WHY = `Say why in the remark (at least ${MIN_ITC_REMARK} characters), as it should read to an officer.`;

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100;
const nil = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });

/**
 * Suspended ITC the books reversed that the GSTR-3B had already left out of Table 4A (no 4B(2) for it). Taking it off
 * again in 7H1 understates 7J. Shown by the return itself: in that period the GSTR-3B's net ITC equals the books' net
 * ITC, which is after the reversal. Where the two differ for another reason (e.g. an import claimed next year), nothing
 * is shown either way and no reversal is named. Per head and period; a period whose GSTR-3B is not fetched shows nothing.
 */
export function reversedInside4A(
  periods: Array<{ fetched: boolean; reversed: Tax; rev4B2: Tax; booksNet: Tax; asPer3B: Tax }>, tolerance: number,
): Tax {
  const out = nil();
  periods.forEach((p) => {
    if (!p.fetched) return;
    HEADS.forEach((h) => {
      const more = p.reversed[h] - Math.max(0, p.rev4B2[h]);
      if (more > 0.004 && Math.abs(p.asPer3B[h] - p.booksNet[h]) <= tolerance + 1e-9) out[h] = r2(out[h] + more);
    });
  });
  return out;
}

export interface ItcAnswer {
  /** Table 13 to write (Yes), or null to leave it as typed (No). */
  t13: Tax | null;
  disposition: BvpDisposition | null;
  split: BvpSplitPart[] | null;
}

/**
 * What a Yes or No writes on 7J vs books. `residual` is 7J − books. Yes: the ITC left unclaimed is Table 13 (a typed
 * figure within tolerance stays). No: Table 13 keeps what it holds and the rest is not claimed. Heads where the
 * return claims more than the books are never part of the question: Table 12 if it holds them, else DRC-03. On a No,
 * ITC such a head still has in Table 13 is kept as its own part with a minus, and the excess is that much more (29 Dec
 * 2026: IGST 49,060 over, 825 of the books claimed next year, so 49,885 is paid back).
 */
export function itcAnswer(yes: boolean, residual: Tax, t12: Tax, t13: Tax, tolerance: number): ItcAnswer {
  const tol = tolerance + 1e-9;
  const next = nil(); const claimed = nil(); const lapsed = nil(); const above = nil();
  HEADS.forEach((h) => {
    const need = Math.max(0, -residual[h]);
    next[h] = r2(Math.abs(t13[h] - need) <= tol ? t13[h] : need);
    if (residual[h] > tol) above[h] = r2(residual[h]);
    if (!yes && residual[h] > tol && t13[h] > 0.004) {
      above[h] = r2(residual[h] + t13[h]);
      claimed[h] = -r2(t13[h]);
      return;
    }
    claimed[h] = yes ? r2(need) : r2(Math.min(need, Math.max(0, t13[h])));
    lapsed[h] = r2(need - claimed[h]);
    // Paise left beside Table 13 are not a lapse of their own.
    if (lapsed[h] <= tol && claimed[h] > tol) { claimed[h] = r2(need); lapsed[h] = 0; }
  });
  const holds = (x: Tax) => HEADS.some((h) => Math.abs(x[h]) > tol);
  const parts: BvpSplitPart[] = [];
  if (holds(claimed)) parts.push({ disposition: 't13', amount: { t: 0, ...claimed } });
  if (holds(lapsed)) parts.push({ disposition: 'lapsed', amount: { t: 0, ...lapsed } });
  if (holds(above)) parts.push({ disposition: HEADS.every((h) => above[h] - t12[h] <= tol) ? 't12' : 'drc03', amount: { t: 0, ...above } });
  return {
    t13: yes ? next : null,
    disposition: parts.length === 1 ? parts[0].disposition : null,
    split: parts.length > 1 ? parts : null,
  };
}

// Interest on a Rule 42 / 43 reversal made short or late (31 Dec 2026, docs/GSTR9_9C_WORKINGS.md §70). Interest is
// for the time a reversal that was due stayed unreversed, so to the interest date it runs only on what is still
// unreversed (Payables' "still due"). What a later GSTR-3B of the year reversed carries interest to that return's
// filing only, and what an earlier GSTR-3B had already over-reversed carries none.

import { hasTax, interestLine, isoDate, resolveInterestTo, type InterestLine, type InterestTo } from './interest50';
import type { Tax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const nil = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const short = (p: { need: Tax; reversed: Tax }): Tax => {
  const f = (h: (typeof HEADS)[number]) => Math.max(0, r2(p.need[h] - p.reversed[h]));
  return { i: f('i'), c: f('c'), s: f('s'), x: f('x') };
};

export interface ReversalPeriod {
  key: string;
  label: string;
  /** MM/YYYY of its GSTR-3B. */
  period: string;
  /** Due date of that GSTR-3B (UTC ms). */
  dueMs: number;
  /** The day it was filed (ISO); its due date when not known. */
  filedOn?: string | null;
  /** What the period had to reverse, and what its GSTR-3B reversed. */
  need: Tax;
  reversed: Tax;
  notUtilised: boolean;
}

/** When the rule took effect: a working locked before it, whose input payables were already paid, keeps its interest. */
export const LATE_REVERSAL_FROM = '2026-12-31T13:00:00Z';

/**
 * A lock alone never keeps interest that is not due (a working locked minutes before the rule went on asking for it).
 * Only one that also had an input set-off recorded by then does: it was paid on the interest as it stood.
 */
export function lateReversalLegacyFor(
  period: { status?: string | null; locked_at?: string | null } | null | undefined,
  setOffs: Array<{ side: string; createdAt: string; deletedAt: string | null }>,
): boolean {
  if (!period || period.status !== 'locked') return false;
  const from = new Date(LATE_REVERSAL_FROM).getTime();
  if (period.locked_at && new Date(period.locked_at).getTime() >= from) return false;
  return setOffs.some((o) => o.side === 'input' && !o.deletedAt && new Date(o.createdAt).getTime() < from);
}

export interface LateReversal {
  /** Interest lines of each period, in the order given. */
  lines: InterestLine[][];
  /** Reversed over the need and not used against any short of the year. */
  held: Tax;
}

export function lateReversalInterest(all: ReversalPeriod[], a: { prefix: string; what: string; to: InterestTo; legacy?: boolean }): LateReversal {
  // Before the rule every period stood alone: its short to the interest date, whatever the other returns reversed.
  const periods = a.legacy ? all.map((p) => ({ ...p, need: short(p), reversed: nil() })) : all;
  const held = nil();
  const open = periods.map(nil);
  const settled: Array<{ of: number; by: number; base: Tax }> = [];
  periods.forEach((p, k) => {
    HEADS.forEach((h) => {
      const diff = r2(p.need[h] - p.reversed[h]);
      if (diff >= 0) {
        const c = Math.min(diff, held[h]);
        held[h] = r2(held[h] - c);
        open[k][h] = r2(diff - c);
        return;
      }
      let left = -diff;
      for (let e = 0; e < k && left > 0; e++) {
        const c = r2(Math.min(open[e][h], left));
        if (!(c > 0)) continue;
        open[e][h] = r2(open[e][h] - c);
        left = r2(left - c);
        let s = settled.find((x) => x.of === e && x.by === k);
        if (!s) settled.push(s = { of: e, by: k, base: nil() });
        s.base[h] = c;
      }
      held[h] = r2(held[h] + left);
    });
  });
  const lines = periods.map((p, k) => {
    const from = { fromMs: p.dueMs, fromNote: `${p.period} GSTR-3B due date`, notUtilised: p.notUtilised };
    const out: InterestLine[] = settled.filter((s) => s.of === k).map((s) => {
      const by = periods[s.by];
      const filed = isoDate(by.filedOn);
      return {
        ...interestLine({
          key: `${a.prefix}-${p.key}-${by.key}`, base: s.base, ...from, to: resolveInterestTo(filed ? by.filedOn : null, by.dueMs),
          label: `${p.label} (${p.period}): ${a.what}, reversed late in the ${by.period} GSTR-3B${filed ? '' : ' (filing date not known: its due date)'}`,
        }),
        settled: true,
      };
    });
    if (hasTax(open[k])) out.push(interestLine({ key: `${a.prefix}-${p.key}`, label: `${p.label} (${p.period}): ${a.what}`, base: open[k], ...from, to: a.to }));
    return out;
  });
  return { lines, held };
}

/**
 * Each period's part of a year's figure in proportion to `parts`, to the paisa: the parts add up to `year`.
 * `even` (a figure typed over the working, §71): a head with nothing in `parts` is shared evenly instead of dropped.
 */
export function shareOfYear(given0: Tax[], year: Tax, even = false): Tax[] {
  const out = given0.map(nil);
  HEADS.forEach((h) => {
    const flat = even && !(given0.reduce((s, p) => s + p[h], 0) > 0);
    const parts = flat ? given0.map((p) => ({ ...p, [h]: 1 })) : given0;
    const sum = parts.reduce((s, p) => s + p[h], 0);
    if (!(sum > 0)) return;
    let run = 0;
    let given = 0;
    parts.forEach((p, k) => {
      run += p[h];
      const upTo = r2((year[h] * run) / sum);
      out[k][h] = r2(upTo - given);
      given = upTo;
    });
  });
  return out;
}

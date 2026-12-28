// ITC on reverse charge goes with the payment (§33 of docs/GSTR9_9C_WORKINGS.md, Kunal, 25 Dec 2026):
// RCM of this FY not paid in this FY's GSTR-3Bs carries no ITC anywhere in this FY's GSTR-9 / 9C; the ITC is
// the next FY's, in the year of payment (CBIC press release of 3 July 2019, para (g); GSTN FAQ 26 on GSTR-9 / 9C
// for FY 2024-25: liability and ITC both go in the GSTR-9 of the year of payment).
//
//   Out of this FY   books RCM (Part B) above 3.1(d) of this FY's returns (Part A), per tax head, shared to the
//                    expenses that make it; or as typed per expense.
//   Into the next FY an RCM expense marked as the previous FY's (`paidFor`), entered in the month it was paid.
//
// March's RCM paid in March's GSTR-3B, filed in April, is in Part A and so is paid for the year.
//
// Since 28 Dec 2026 (Kunal, §39) the ITC is Part A itself, per tax head and in both directions, less what was paid on
// the expenses with no ITC: `rcmAsPaid`. The books only say which GSTR-9 table and credit use it belongs to. RCM paid
// by DRC-03 carries no ITC in any year. `computeRcmUnpaid` now decides only what the next FY may pay in its GSTR-3B.
// Only ITC moves: the unpaid tax stays in Part B, Annexure-1, 9C Table 9 and Payables. Pure; no I/O.

import { FY_MONTHS, type MonthKey, type RcmCategory, type Tax, type ValTax } from './types';

/** Workings verified or locked before this keep the ITC of the whole Part B, as when they were checked. */
export const RCM_PAID_FROM = '2026-12-25T09:30:00Z';

export function rcmPaidLegacyFor(period: { status?: string | null; locked_at?: string | null; verified_at?: string | null } | null | undefined): boolean {
  if (!period) return false;
  const before = (at: string) => new Date(at).getTime() < new Date(RCM_PAID_FROM).getTime();
  if (period.status === 'locked') return !period.locked_at || before(period.locked_at);
  return !!period.verified_at && before(period.verified_at);
}

/** Workings verified or locked before this keep the ITC of the books RCM less what was not paid (§33), as when they were checked. */
export const RCM_PORTAL_FROM = '2026-12-28T08:00:00Z';

export function rcmPortalLegacyFor(period: { status?: string | null; locked_at?: string | null; verified_at?: string | null } | null | undefined): boolean {
  if (!period) return false;
  const before = (at: string) => new Date(at).getTime() < new Date(RCM_PORTAL_FROM).getTime();
  if (period.status === 'locked') return !period.locked_at || before(period.locked_at);
  return !!period.verified_at && before(period.verified_at);
}

type Head = keyof Tax;
const HEADS: Head[] = ['i', 'c', 's', 'x'];
const r2 = (n: number) => Math.round(n * 100) / 100;
const zeroV = (): ValTax => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const taxSum = (v: Tax) => v.i + v.c + v.s + v.x;

/** Previous FY's RCM paid by DRC-03: in no GSTR-3B 3.1(d), so not in Part B and, since 28 Dec 2026, with no ITC. */
export const isPrevDrc03 = (c: Pick<RcmCategory, 'paidFor'>): boolean => c.paidFor === 'prev_drc03';
export const isPrevFy = (c: Pick<RcmCategory, 'paidFor'>): boolean => c.paidFor === 'prev_3b' || c.paidFor === 'prev_drc03';

/** A compared line: one month, or a quarter's three months against its quarterly GSTR-3B. */
export interface RcmGapLine { months: MonthKey[]; diff: ValTax }

export interface RcmUnpaid {
  /** Per expense id: the value and tax whose ITC stays out of this FY. */
  byCategory: Record<string, ValTax>;
  total: ValTax;
  /** Books above the portal for the year, per head: what the typed figures are read against. */
  gap: Tax;
  /** Part of the gap no expense carries (typed figures hold less): ITC still taken on RCM the portal does not show paid. */
  left: Tax;
  /** Books above the portal on a head, taken as paid because other heads were paid above the books (wrong head, or last year's RCM). */
  offset: Tax;
  /** Months whose GSTR-3B is not fetched though the books hold RCM: nothing is worked out by itself until they are. */
  missing: MonthKey[];
}

export const noUnpaid = (): RcmUnpaid => ({ byCategory: {}, total: zeroV(), gap: { i: 0, c: 0, s: 0, x: 0 }, left: { i: 0, c: 0, s: 0, x: 0 }, offset: { i: 0, c: 0, s: 0, x: 0 }, missing: [] });

/** Share `need` over `weights`, never above `caps`; to the paisa. */
function share(need: number, weights: number[], caps: number[]): number[] {
  const out = weights.map(() => 0);
  let left = r2(need);
  let w = weights.map((v, k) => (caps[k] > 0.004 ? v : 0));
  for (let round = 0; round < 3 && left > 0.004; round += 1) {
    let sum = w.reduce((a, b) => a + b, 0);
    if (sum <= 0) { // the weighted expenses are full: the rest goes on what remains of the others
      w = caps.map((c, k) => Math.max(0, c - out[k]));
      sum = w.reduce((a, b) => a + b, 0);
      if (sum <= 0) break;
    }
    const start = left;
    const lastK = w.reduce((a, v, k) => (v > 0 ? k : a), -1);
    w.forEach((v, k) => {
      if (v <= 0) return;
      const part = Math.min(k === lastK ? left : r2((start * v) / sum), r2(caps[k] - out[k]), left);
      out[k] = r2(out[k] + part);
      left = r2(left - part);
    });
    w = w.map((v, k) => (caps[k] - out[k] > 0.004 ? v : 0));
  }
  return out;
}

export function computeRcmUnpaid(x: {
  categories: RcmCategory[];
  /** The engine's figures per expense id. */
  figures: Record<string, { months: Record<MonthKey, ValTax>; total: ValTax }>;
  /** Books (Part B) less portal (Part A) for the year. */
  diff: ValTax;
  lines: RcmGapLine[];
  /** False when no 3.1(d) figure is there at all. */
  portalKnown: boolean;
  missing: MonthKey[];
  tolerance: number;
}): RcmUnpaid {
  const out = noUnpaid();
  out.missing = x.missing;
  const cats = x.categories.filter((c) => !isPrevDrc03(c) && x.figures[c.id]);
  const totals = cats.map((c) => x.figures[c.id].total);
  const alloc = cats.map(() => ({ i: 0, c: 0, s: 0, x: 0 }));
  const typed = cats.map((c) => c.unpaidTax !== null && c.unpaidTax !== undefined);

  // Typed on an expense: the total tax, split over heads as the expense's own tax is.
  cats.forEach((c, k) => {
    if (!typed[k]) return;
    const all = taxSum(totals[k]);
    const part = all > 0 ? Math.min(1, Math.max(0, Number(c.unpaidTax) || 0) / all) : 0;
    HEADS.forEach((h) => { alloc[k][h] = r2(totals[k][h] * part); });
  });

  if (x.portalKnown && !x.missing.length) {
    const up = HEADS.reduce((a, h) => a + (x.diff[h] > 0 ? x.diff[h] : 0), 0);
    const net = HEADS.reduce((a, h) => a + x.diff[h], 0);
    const big = Math.max(...HEADS.map((h) => x.diff[h]));
    // Tax paid under another head is not unpaid: only the net shortfall counts.
    if (big > x.tolerance + 1e-9 && net > x.tolerance + 1e-9) {
      HEADS.forEach((h) => { out.gap[h] = x.diff[h] > 0 ? r2((x.diff[h] * Math.min(net, up)) / up) : 0; });
    }
    if (up - Math.max(0, net) > x.tolerance + 1e-9) HEADS.forEach((h) => { out.offset[h] = Math.max(0, r2(x.diff[h] - out.gap[h])); });
    HEADS.forEach((h) => {
      const held = alloc.reduce((a, t, k) => a + (typed[k] ? t[h] : 0), 0);
      const need = Math.max(0, r2(out.gap[h] - held));
      if (need <= 0.004) return;
      const weights = cats.map(() => 0);
      x.lines.forEach((l) => {
        const d = l.diff[h];
        if (d <= x.tolerance + 1e-9) return;
        // One entry of the month that is the whole difference is the one left out; else the month is shared.
        const exact = cats.findIndex((c, k) => !typed[k] && l.months.some((m) => Math.abs(x.figures[c.id].months[m][h] - d) <= 1));
        if (exact >= 0) { weights[exact] += d; return; }
        const cells = cats.map((c, k) => (typed[k] ? 0 : Math.max(0, l.months.reduce((a, m) => a + x.figures[c.id].months[m][h], 0))));
        const sum = cells.reduce((a, b) => a + b, 0);
        if (sum > 0) cells.forEach((v, k) => { weights[k] += (d * v) / sum; });
      });
      const caps = cats.map((_, k) => (typed[k] ? 0 : Math.max(0, totals[k][h])));
      const parts = share(need, weights, caps);
      parts.forEach((p, k) => { alloc[k][h] = r2(alloc[k][h] + p); });
      out.left[h] = Math.max(0, r2(need - parts.reduce((a, b) => a + b, 0)));
    });
  }

  // Value goes with the tax, at the expense's own rate.
  cats.forEach((c, k) => {
    const tx = taxSum(alloc[k]);
    if (tx <= 0.004) return;
    const all = taxSum(totals[k]);
    const v: ValTax = { ...alloc[k], t: r2((totals[k].t * tx) / all) };
    out.byCategory[c.id] = v;
    (['t', ...HEADS] as const).forEach((h) => { out.total[h] = r2(out.total[h] + v[h]); });
  });
  return out;
}

type ItcBasis = { itcBasis: 'portal' | 'books'; partASource: string };
/** What the RCM ITC figure is read from, for the rows that show it. */
export const rcmItcSource = (r: ItcBasis): string =>
  (r.itcBasis === 'portal' ? 'as per portal, paid in the year (RCM Part A)'
    : r.partASource === 'none' ? 'as per books, GSTR-3B not fetched (RCM Part B)' : 'as per books, paid in the year (RCM Part B)');

export interface RcmAsPaid {
  /** Per expense id: its share of the RCM the year's GSTR-3Bs paid. */
  byCategory: Record<string, ValTax>;
  /** Paid on the portal with no expense in the books to carry it. */
  unplaced: ValTax;
}

/**
 * The RCM paid through the year's GSTR-3Bs, on the expenses of the books. The expenses add up to `target` on every
 * head: each starts at its books figure less what is not paid, and what still differs (rounding, an entry of another
 * amount, another tax head) goes to the expenses of the months that differ. More paid than booked goes to the
 * expenses with ITC first, as that RCM was paid; less paid comes off the expenses nobody typed a figure for first.
 */
export function rcmAsPaid(x: {
  categories: RcmCategory[];
  figures: Record<string, { months: Record<MonthKey, ValTax>; total: ValTax }>;
  unpaid: RcmUnpaid;
  target: ValTax;
  /** Books less portal, by compared period. */
  lines: RcmGapLine[];
}): RcmAsPaid {
  const cats = x.categories.filter((c) => !isPrevDrc03(c) && x.figures[c.id]);
  const cut = (c: RcmCategory) => x.unpaid.byCategory[c.id] ?? zeroV();
  const paid = cats.map((c) => {
    const v = zeroV();
    (['t', ...HEADS] as const).forEach((h) => { v[h] = r2(x.figures[c.id].total[h] - cut(c)[h]); });
    return v;
  });
  const unplaced = zeroV();
  const withItc = cats.map((c) => c.itcTable !== 'none');
  const typed = cats.map((c) => c.unpaidTax !== null && c.unpaidTax !== undefined);
  const size = (v: ValTax) => Math.max(0, taxSum(v)) || Math.max(0, v.t);
  // By the head itself where an expense has it, so CGST does not land on an inter-state expense.
  const sized = (vs: ValTax[], h: 't' | Head) => (vs.some((v) => v[h] > 0) ? vs.map((v) => Math.max(0, v[h])) : vs.map(size));
  const pick = (w: number[], ok: boolean[]) => (w.some((v, k) => v > 0 && ok[k]) ? w.map((v, k) => (ok[k] ? v : 0)) : w);

  (['t', ...HEADS] as const).forEach((h) => {
    const need = r2(x.target[h] - paid.reduce((a, v) => a + v[h], 0));
    if (Math.abs(need) < 0.005) return;
    if (!cats.length) { unplaced[h] = need; return; }
    const more = need > 0;
    const weights = cats.map(() => 0);
    x.lines.forEach((l) => {
      const d = l.diff[h];
      if (more ? d >= -0.004 : d <= 0.004) return;
      const sums = cats.map((c) => l.months.reduce((a, m) => {
        (['t', ...HEADS] as const).forEach((k) => { a[k] += x.figures[c.id].months[m][k]; });
        return a;
      }, zeroV()));
      const cells = more ? sized(sums, h) : sums.map((v) => Math.max(0, v[h]));
      const of = more ? pick(cells, withItc) : cells;
      const sum = of.reduce((a, b) => a + b, 0);
      if (sum > 0) of.forEach((v, k) => { weights[k] += (Math.abs(d) * v) / sum; });
    });
    if (more) {
      let w = weights;
      if (!w.some((v) => v > 0)) w = pick(sized(cats.map((c) => x.figures[c.id].total), h), withItc);
      if (!w.some((v) => v > 0)) w = withItc.map((v) => (v || !withItc.includes(true) ? 1 : 0));
      share(need, w, w.map((v) => (v > 0 ? need : 0))).forEach((p, k) => { paid[k][h] = r2(paid[k][h] + p); });
      return;
    }
    let left = -need;
    [typed.map((v) => !v), typed.map(() => true)].forEach((ok) => {
      if (left <= 0.004) return;
      const parts = share(left, weights.map((v, k) => (ok[k] ? v : 0)), paid.map((v, k) => (ok[k] ? Math.max(0, v[h]) : 0)));
      parts.forEach((p, k) => { paid[k][h] = r2(paid[k][h] - p); left = r2(left - p); });
    });
    if (left > 0.004) { // the returns' own figure is negative: it stays on the largest expense
      const big = cats.reduce((a, c, k) => (size(x.figures[c.id].total) > size(x.figures[cats[a].id].total) ? k : a), 0);
      paid[big][h] = r2(paid[big][h] - left);
    }
  });
  return { byCategory: Object.fromEntries(cats.map((c, k) => [c.id, paid[k]])), unplaced };
}

/** What the previous FY's working leaves for this one: ITC-bearing RCM not paid in that FY, per expense. */
export interface RcmCarried { id: string; name: string; rate: number; supplyType: RcmCategory['supplyType']; itcTable: RcmCategory['itcTable']; itcType?: RcmCategory['itcType']; use?: RcmCategory['use']; unpaid: ValTax }

export function rcmCarried(categories: RcmCategory[], unpaid: RcmUnpaid): RcmCarried[] {
  return categories
    .filter((c) => c.itcTable !== 'none' && unpaid.byCategory[c.id])
    .map((c) => ({
      id: c.id, name: c.name?.trim() || 'RCM expense', rate: c.rate, supplyType: c.supplyType, itcTable: c.itcTable,
      ...(c.itcType ? { itcType: c.itcType } : {}), ...(c.use ? { use: c.use } : {}), unpaid: unpaid.byCategory[c.id],
    }));
}

/** Months of `fy` ("2026-27") as the set-off register writes a period ("06/2026"). */
export const fyMonthOf = (period: string | null | undefined, fy: string): MonthKey | null => {
  const m = /^(\d{2})\/(\d{4})$/.exec(period ?? '');
  const start = Number(fy.slice(0, 4));
  if (!m || !start) return null;
  const mm = Number(m[1]);
  const yy = Number(m[2]);
  if (yy !== (mm >= 4 ? start : start + 1)) return null;
  return FY_MONTHS[(mm + 8) % 12];
};

/** How the previous FY's unpaid RCM was paid, from that FY's set-off register: the 3.1(d) month, else a DRC-03. */
export function rcmPaymentOf(
  setOffs: Array<{ side: string; method: string; gstr3bPeriod?: string | null; gstr3bTable?: string | null; docDate?: string | null; deletedAt?: string | null }>,
  fy: string,
): { paidFor: 'prev_3b' | 'prev_drc03'; month: MonthKey | null } | null {
  const live = setOffs.filter((o) => o.side === 'output' && !o.deletedAt);
  const by3b = live.find((o) => o.method === 'gstr3b' && o.gstr3bTable === '3.1(d)' && fyMonthOf(o.gstr3bPeriod, fy));
  if (by3b) return { paidFor: 'prev_3b', month: fyMonthOf(by3b.gstr3bPeriod, fy) };
  const drc = live.find((o) => o.method === 'drc03');
  if (!drc) return null;
  const d = /^(\d{4})-(\d{2})/.exec(drc.docDate ?? '');
  return { paidFor: 'prev_drc03', month: d ? fyMonthOf(`${d[2]}/${d[1]}`, fy) : null };
}

/** The previous FY's expense as a row of this FY, its tax typed in the month it was paid. */
export function carriedCategory(c: RcmCarried, id: string, paidFor: 'prev_3b' | 'prev_drc03', month: MonthKey, prevFy: string): RcmCategory {
  return {
    id, name: `${c.name} (FY ${prevFy})`, rate: c.rate, supplyType: c.supplyType, itcTable: c.itcTable,
    ...(c.itcType ? { itcType: c.itcType } : {}), ...(c.use ? { use: c.use } : {}),
    paidFor, prevId: c.id,
    months: Object.fromEntries(FY_MONTHS.map((m) => [m, m === month
      ? { taxable: c.unpaid.t, i: c.unpaid.i, c: c.unpaid.c, s: c.unpaid.s, x: c.unpaid.x }
      : { taxable: 0 }])) as RcmCategory['months'],
  };
}

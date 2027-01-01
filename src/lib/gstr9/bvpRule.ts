// GSTR-9 / 9C: every books-vs-portal difference is disposed, never just "justified"
// (Kunal, 11 Dec 2026; docs/GSTR9_9C_WORKINGS.md §16).
//
// A books-vs-portal line (Tables 4 and 5 against the portal's computed GSTR-9, 4G against
// the books' RCM, Annexure-1, 4N tax against Table 9) closes only when its figures tie, or
// when its remark comes with a disposition that says what happened to the difference:
//   drc03       paid through DRC-03; stays out of GSTR-9, the remark names the DRC-03, and
//               the DRC-03 must be in Payables as a set-off (else the line is "untied"). RCM of this FY paid in
//               the next FY's GSTR-3B is the same case (24 Dec 2026, Kunal): on an RCM line, and on the lines
//               holding the year's whole tax, a 3.1(d) set-off of that GSTR-3B answers it as a DRC-03 does
//   t10 / t11   declared / reduced in Table 10 / 11 (that table must hold a figure)
//   wrong_row   reported in another row of Tables 4 / 5: Table 4 ties on value and tax (a move inside Table 4,
//               e.g. an amendment the portal shows in 4K−4L), or Tables 4 + 5 tie on value with Table 4
//               tying on tax (15 Dec 2026)
//   value_only  a value difference with no tax (each tax head within tolerance)
//   paid_more   the portal shows more tax than the books (no tax due)
//   prev_fy     a supply of an earlier FY the books carry in this year, taken off Table 4 / 5 on Outward reco ›
//               Previous FY supplies: that entry must hold the difference on this row, per head, and the portal's
//               Table 4 must really have carried the supply (prevFyLeftOut; 24 Dec 2026)
//               On a year's tax line (annual RCM, Annexure-1 payable vs paid, 4N vs Table 9; 25 Dec 2026) the same
//               reason says the return paid an earlier FY's tax this year: only where the return shows more tax
//   prev_excess the previous FY's tax paid in excess, adjusted by paying less in this year's GSTR-3B (31 Dec 2026, §62):
//               output tax lines only, books above the return; the GSTR-3B that paid less must bear it out, filed by
//               30 November (prevExcess.ts). Payables takes it off, so no DRC-03 is asked for it
//   timing      a month line that evens out within the year (the year's total ties, leaving out
//               month lines closed on their own, e.g. March's ITC claimed next FY in Table 13; 14 Dec 2026)
// ITC lines (7J against the books, the monthly input tax against the 3B; 12 Dec 2026):
//   t12         ITC claimed above the books, reversed in the next FY's GSTR-3B (Table 12 must hold it)
//   t13         ITC in the books not claimed this FY, claimed in the next FY (Table 13 must hold it)
//   lapsed      ITC in the books not claimed and not to be claimed (lapses; no tax due)
//   rev3b       a month's ITC reversed straight in that GSTR-3B (4B(1) Rule 38 / 42 / 43 / s.17(5), or
//               4B(2)) and not in the books; that month's 4B must hold at least the difference (14 Dec 2026)
//   prev6a1     a month's GSTR-3B claimed ITC of the previous FY (reported in that FY's GSTR-9 Table 8C / 13);
//               this FY shows it in 6A1, out of 6B, 7J and 8B (year's total: docs §43). 6A1 must hold the difference after earlier
//               months' share, and only a GSTR-3B up to November (s.16(4)) may carry it (15 Dec 2026)
// Tables 10 / 11 must hold at least this line's own difference (12 Dec 2026), not merely a figure.
// Split (18 Dec 2026, Kunal): one line may carry two or more dispositions, each for part of the difference per
// head (e.g. IGST reversed next FY in Table 12, CGST / SGST paid through DRC-03). Each part is checked on its own
// amount exactly as a whole-line disposition is, the parts must add up to the whole difference on every head,
// a reason is picked once; a "timing" part must even out within the year once the line's other parts and the months
// closed on their own are left out (18 Dec 2026, Kunal: IGST on Table 12, CGST / SGST timing). Payables carries only
// the DRC-03 part, Table 12 / 13 / 6A1 hold only their parts.
// A part may run the other way (25 Dec 2026): one head can hold two matters of opposite direction, e.g. last year's
// IGST 3,864 paid this year less RCM IGST 938 still to pay = 2,926. Its amount carries a minus, so the parts still add
// up to the difference, and each is checked in its own direction.
// The year's total asks, not each month (25 Dec 2026, Kunal; docs §36): on Duties & Taxes and RCM the compulsory reason
// is on the year's line per head (dto.year, dti.year, rcm.year), less what the months' own reasons explain. A month's
// reason is optional, so it never has to even out within the year.
// A free-text remark alone no longer closes such a line. A books error is corrected in the books
// (Duties & Taxes / Sales), which takes the difference away; it is not a disposition.
//
// Gates: an undisposed line is open (stops Mark prepared). A DRC-03 line whose payment is not
// set off is "untied": it stops Verify and Lock for a client filing GSTR-9 alone, and the
// GSTR-9C JSON for a client filing both; Verify and Review & lock of a 9C client are never
// stopped by these lines (the JSON is the block). Workings locked before BVP_FROM keep the earlier rule.
// ITC is stricter since 25 Dec 2026 (itcStop.ts, §34): its open lines stop Verify and Lock of every client.

import { SAY_WHY, saysWhy } from './itcStop.ts';
import { prevExcessProblem, type PrevExcessEvidence } from './prevExcess.ts';
import { FY_MONTHS, type BvpDisposition, type BvpSplitPart, type Justification } from './types';

/** When the rule took effect: workings locked before it keep the earlier (free-text) rule while locked. */
export const BVP_FROM = '2026-12-11T13:00:00Z';

export function bvpLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(BVP_FROM).getTime();
}

/** Reasons that run against the difference are refused (30 Dec 2026, docs §45); a working locked before keeps its reasons. */
export const REASON_SIDE_FROM = '2026-12-30T12:00:00Z';

export function reasonSideLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(REASON_SIDE_FROM).getTime();
}

export const BVP_DISPOSITIONS: Array<{ key: BvpDisposition; label: string; hint: string }> = [
  { key: 'drc03', label: 'Paid through DRC-03', hint: 'Stays out of GSTR-9. Name the DRC-03 (ARN, date, amount) in the remark and record it in Payables as a set-off.' },
  { key: 't10', label: 'Declared in Table 10', hint: 'Books higher than the portal: the supply is shown in Table 10 (supplies declared through amendments). Table 10 must hold it.' },
  { key: 't11', label: 'Reduced in Table 11', hint: 'Portal higher than the books: the supply is reduced in Table 11. Table 11 must hold it.' },
  { key: 'wrong_row', label: 'Reported in another row', hint: 'The same supply sits in another row of Tables 4 / 5 (e.g. B2B filed as B2C, or the portal shows the original invoice in 4B and its amendment in 4K−4L while the books net it in 4B); allowed while Table 4 ties on value and tax, or Tables 4 and 5 together tie on value with Table 4 tying on tax.' },
  { key: 'value_only', label: 'Value only, no tax', hint: 'A value difference with no tax effect (e.g. non-GST income not in GSTR-1). Not allowed while any tax head differs.' },
  { key: 'paid_more', label: 'Portal tax higher, nothing due', hint: 'The return shows more tax than the books; no tax is due. Not allowed while the books show more tax on any head.' },
  { key: 'prev_fy', label: 'Previous FY supply', hint: 'A supply of an earlier FY that this year\'s books also carry, taken off this row on Outward reco › Previous FY supplies. That entry must hold at least this difference on every head; anything more needs its own reason. If the books do not carry it, correct the figure on Sales instead.' },
  { key: 'prev_excess', label: 'Previous FY excess tax adjusted', hint: 'Tax paid in excess in the previous FY, adjusted by paying less in this year\'s GSTR-3B, so the books show more tax than the return and nothing is due. Say in the remark that it is the previous FY\'s excess and name the GSTR-3B month; that GSTR-3B must be short of the books by at least this much and be filed by 30 November (s.39(9)). No DRC-03: Payables takes it off. The previous FY\'s GSTR-9 should show the reduction in its Table 11.' },
  { key: 't12', label: 'Reversed next FY (Table 12)', hint: 'ITC claimed above the books, reversed in the next FY\'s GSTR-3B (Table 4B, up to the s.16(4) cut-off). Table 12 must hold at least this difference on every head; what is not reversed is paid by DRC-03.' },
  { key: 't13', label: 'Claimed next FY (Table 13)', hint: 'ITC in the books not claimed this year, claimed in the next FY\'s GSTR-3B. Table 13 must hold at least this difference on every head.' },
  { key: 'lapsed', label: 'Not claimed, lapsed', hint: 'ITC in the books that was not claimed and will not be (time-barred or left out). No tax is due; not allowed while the return claims more than the books on any head.' },
  { key: 'rev3b', label: 'Reversed in GSTR-3B (Rule 42/43)', hint: 'ITC reversed straight in this month\'s GSTR-3B (4B(1): Rules 38 / 42 / 43, s.17(5); or 4B(2)) and not in the books. That month\'s 4B must hold at least this difference on every head, and GSTR-9 Table 7 must show it (the Table 7 vs 4B(1) line checks that).' },
  { key: 'prev6a1', label: 'Previous FY ITC claimed or given back (6A1)', hint: 'Where the GSTR-3B is less than the books because last year\'s excess ITC was given back by a minus in 4(A)(5), Last Year Effect holds it as a minus. Otherwise: this month\'s GSTR-3B claimed ITC of the previous FY (shown in that year\'s GSTR-9 Table 8C / 13). This year\'s GSTR-9 shows it in 6A1, so it stays out of 6B, 7J and 8B. 6A1 (Last Year Effect on Duties & Taxes › Input, or typed on ITC reco) must hold at least this difference on every head, after the earlier months that use it. Only a GSTR-3B up to November may carry it (s.16(4)).' },
  { key: 'timing', label: 'Timing, evens out in the year', hint: 'A month line whose difference reverses in another month of the same FY: allowed while the year\'s total ties on every head, leaving out a month closed on its own (e.g. ITC claimed next FY, Table 13). Tax paid in a later month than due carries interest u/s 50; say in the remark whether it was paid.' },
];

/** A remark effect the preparer recorded stands for the disposition it names, when none was picked (11 Dec 2026). */
const EFFECT_DISPOSITION: Partial<Record<string, BvpDisposition>> = { timing: 'timing', pay_drc03: 'drc03', next_fy_t10: 't10', next_fy_t11: 't11', next_fy_t12: 't12', next_fy_t13: 't13', prev_fy_itc: 'prev6a1' };

export function dispositionOf(j: Pick<Justification, 'disposition' | 'effect' | 'split'> | null | undefined): BvpDisposition | undefined {
  if (!j) return undefined;
  if (splitOf(j)) return undefined;
  if (j.disposition) return j.disposition;
  return j.effect && j.effect.status === 'applied' ? EFFECT_DISPOSITION[j.effect.kind] : undefined;
}

/** The line's split, when it has two or more parts (else undefined: one disposition, or none). */
export function splitOf(j: Pick<Justification, 'split'> | null | undefined): BvpSplitPart[] | undefined {
  return j?.split && j.split.length >= 2 ? j.split : undefined;
}

type VT = { t: number; i: number; c: number; s: number; x: number };
const sgn = (n: number) => (n < 0 ? -1 : 1);

/**
 * The line's difference by disposition, in the reading of `diff` (whatever sign it carries): one entry with the
 * whole difference for a single disposition, one per part for a split (the part's amount read along `diff`: a minus
 * amount runs against it).
 */
export function partDiffs(j: Pick<Justification, 'disposition' | 'effect' | 'split'> | null | undefined, diff: VT): Array<{ disposition: BvpDisposition | undefined; diff: VT }> {
  const split = splitOf(j);
  if (!split) return [{ disposition: dispositionOf(j), diff }];
  return split.map((p) => ({
    disposition: p.disposition,
    diff: { t: sgn(diff.t) * (p.amount.t ?? 0), i: sgn(diff.i) * (p.amount.i ?? 0), c: sgn(diff.c) * (p.amount.c ?? 0), s: sgn(diff.s) * (p.amount.s ?? 0), x: sgn(diff.x) * (p.amount.x ?? 0) },
  }));
}

/**
 * The year's input reason once last year's ITC comes off the 3B (30 Dec 2026, Kunal; docs §46): one written before,
 * with last year's ITC as a part of its own (6A1), reads without what came off; the rest keeps its amounts, now along
 * the new difference. `was` / `now`: the difference asked before and after, books − 3B; `shown`: the row's difference
 * before, `onMonths`: 6A1 the months' own reasons use, which the row leaves out too (docs §47). One with no such part is as written.
 */
export function withoutLastYear(j: Justification, was: VT, now: VT, off: VT, shown: VT, onMonths: VT): Justification {
  const HS = ['i', 'c', 's', 'x'] as const;
  const moved = (by: VT) => (j.diffAt ? { ...j.diffAt, i: (j.diffAt.i ?? 0) + by.i, c: (j.diffAt.c ?? 0) + by.c, s: (j.diffAt.s ?? 0) + by.s, x: (j.diffAt.x ?? 0) + by.x } : j.diffAt);
  // Written after the change (its figures fit the new difference): as written.
  const whole = { ...off, i: off.i + onMonths.i, c: off.c + onMonths.c, s: off.s + onMonths.s, x: off.x + onMonths.x };
  if (j.diffAt && HS.every((h) => Math.abs(whole[h]) <= 0.004 || Math.abs((j.diffAt![h] ?? 0) - shown[h] - whole[h]) < Math.abs((j.diffAt![h] ?? 0) - shown[h]))) return j;
  if (!hasDisposition(j, 'prev6a1')) return { ...j, diffAt: moved(onMonths) };
  // 6A1 the GSTR-3Bs do not prove stays as a part, so its own rule still says why; a part never turns round.
  const restOf = (d: number, o: number) => (Math.abs(o) <= 0.004 ? d : Math.sign(d + o) === Math.sign(d) && Math.abs(d + o) > 0.004 ? d + o : 0);
  const parts = partDiffs(j, was)
    .map((p) => (p.disposition === 'prev6a1' ? { ...p, diff: { ...p.diff, i: restOf(p.diff.i, off.i), c: restOf(p.diff.c, off.c), s: restOf(p.diff.s, off.s), x: restOf(p.diff.x, off.x) } } : p))
    .filter((p) => (['i', 'c', 's', 'x'] as const).some((h) => Math.abs(p.diff[h]) > 0.004));
  const at = moved(whole);
  const split = parts.map((p) => ({
    disposition: p.disposition!,
    amount: { t: 0, i: sgn(now.i) * p.diff.i, c: sgn(now.c) * p.diff.c, s: sgn(now.s) * p.diff.s, x: sgn(now.x) * p.diff.x },
  }));
  return { ...j, diffAt: at, split: split.length > 1 ? split : undefined, disposition: split.length === 1 ? split[0].disposition : undefined };
}

/** What GSTR-9 6A1 and Tables 12 / 13 hold, per head. */
export type SplitHeld = Partial<Record<'prev6a1' | 't12' | 't13', { i: number; c: number; s: number; x: number }>>;

/** ITC reasons by the side they explain: the return claims more than the books (1), or less (-1). */
const ITC_SIDE: Partial<Record<BvpDisposition, 1 | -1>> = { prev6a1: 1, t12: 1, drc03: 1, t13: -1, rev3b: -1, lapsed: -1 };

/** The return's ITC against the books' on one head of an ITC line: 1 = above, -1 = below, 0 = equal. */
export const itcAbove = (key: string, diffHead: number): 1 | -1 | 0 =>
  (Math.abs(diffHead) <= 0.004 ? 0 : (sgn(diffHead) * (/^dti\./.test(key) ? -1 : 1)) as 1 | -1);

/** Whether a reason makes the return's ITC higher (1) or lower (-1) than the books'; null = either way (timing), or not an ITC line. */
export const itcSideOf = (key: string, disposition: BvpDisposition): 1 | -1 | null => (isItcLine(key) ? ITC_SIDE[disposition] ?? null : null);

/**
 * How an ITC line's split part reads (30 Dec 2026, Kunal; docs §45): nobody types or sees a minus. An amount is stored
 * along the difference (partDiffs), so a reason of the other side carries a minus there; on screen and on paper it is
 * a plain amount under the side it belongs to. Its own inverse: shown <-> stored. A minus left after this is a part
 * whose stored sign says the opposite of its reason.
 */
export function itcPartShown(key: string, disposition: BvpDisposition, diffHead: number, amount: number): number {
  const side = itcSideOf(key, disposition);
  return side && amount ? side * (itcAbove(key, diffHead) || 1) * amount : amount;
}

/** A saved split as its box opens it: paise on a reason of the wrong side are rounding and go; more is shown as typed, so the box does not add up until it is put right. */
export function itcPartsOpened(key: string, diff: VT, split: BvpSplitPart[]): BvpSplitPart[] {
  return split.map((p) => {
    const amount = { ...p.amount };
    if (itcSideOf(key, p.disposition)) {
      (['i', 'c', 's', 'x'] as const).forEach((h) => {
        if (itcPartShown(key, p.disposition, diff[h], amount[h] ?? 0) < 0) amount[h] = Math.abs(amount[h] ?? 0) <= 1 ? 0 : -(amount[h] ?? 0);
      });
    }
    return { ...p, amount };
  });
}

/** A split in words, for the exports: each reason with its amounts, and on ITC lines whether it makes the return higher or lower. */
export function splitWords(key: string, j: Pick<Justification, 'split'> | null | undefined, diff: VT): string {
  const split = splitOf(j);
  if (!split) return '';
  const part = (p: BvpSplitPart): string => {
    const amounts = ([['t', 'value'], ['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']] as const)
      .map(([k, n]) => [n, itcPartShown(key, p.disposition, diff[k], p.amount[k] ?? 0)] as const)
      .filter(([, v]) => Math.abs(v) > 0.004).map(([n, v]) => `${n} ${f2(v)}`);
    return `${BVP_LABEL[p.disposition]}: ${amounts.join(', ') || 'nil'}`;
  };
  if (!isItcLine(key)) return `${split.map(part).join('; ')}.`;
  const ret = /^dti\./.test(key) ? 'GSTR-3B' : 'GSTR-9 7J';
  const group = (side: 1 | -1 | null) => split.filter((p) => itcSideOf(key, p.disposition) === side).map(part).join('; ');
  return ([[1, `Makes the ${ret} higher than the books`], [-1, `Makes the ${ret} lower than the books`], [null, 'Either way']] as const)
    .map(([side, title]) => [title, group(side)]).filter(([, g]) => g).map(([title, g]) => `${title}: ${g}.`).join(' ');
}

/**
 * The amount a reason starts with when it is picked on a split of the year's ITC (dti.year, itc.books; 29 Dec 2026):
 * what its table holds, a minus where it runs against the difference (ACS Engitech: 6A1 1,61,520 on a difference of
 * 93,279.30, so Table 13 and the lapse come off it), else what is left on the heads that side can explain. Only a
 * starting figure: it is typed over freely, and the parts must still add up. null = not such a line: what is left.
 */
export function splitPartFill(key: string, disposition: BvpDisposition, residual: VT, left: VT, held: SplitHeld | undefined): VT | null {
  if (!held) return null;
  const side = ITC_SIDE[disposition];
  if (!side) return null;
  const out: VT = { t: 0, i: 0, c: 0, s: 0, x: 0 };
  const table = held[disposition as keyof SplitHeld];
  // A table that holds some heads says nothing of the others: they wait for their own reason.
  const holds = !!table && (['i', 'c', 's', 'x'] as const).some((h) => table[h] > 0.004 && Math.abs(residual[h]) > 0.004);
  (['i', 'c', 's', 'x'] as const).forEach((h) => {
    if (Math.abs(residual[h]) <= 0.004) return;
    // The side of a positive amount on this head: the return above the books, or below.
    const up = sgn(residual[h]) * (/^dti\./.test(key) ? -1 : 1);
    const has = Math.max(0, table?.[h] ?? 0);
    if (has > 0.004) out[h] = Math.round(side * up * has * 100) / 100;
    else if (!holds && side * up * left[h] > 0) out[h] = left[h];
  });
  return out;
}

type TaxOnly = { i: number; c: number; s: number; x: number };

/**
 * One answer serves both of the year's ITC lines (Kunal, 29 Dec 2026; docs §41). The reason given on Duties & Taxes'
 * year line, read as an answer to 7J vs books: `diff` is the year's difference as return − books, `books` is 7J − books.
 * Previous FY ITC (6A1) is out of 7J, so its part stays behind; a head is served only while its other parts add up to
 * 7J − books. Each head comes back as a reason of its own (whole = one disposition, else signed parts), to be checked
 * by the rules of 7J vs books. A head with a GSTR-3B reversal (rev3b) is not served: that line does not take it.
 */
export function yearAnswerOnBooks(
  j: Pick<Justification, 'disposition' | 'effect' | 'split'> | null | undefined, diff: VT, books: TaxOnly, tolerance: number,
): Array<{ head: keyof TaxOnly; diff: VT; disposition?: BvpDisposition; split?: BvpSplitPart[] }> {
  const tol = tolerance + 1e-9;
  const zero = (): VT => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
  const parts = partDiffs(j, diff);
  return (['i', 'c', 's', 'x'] as const).flatMap((h) => {
    if (Math.abs(books[h]) <= tol) return [];
    const on = parts.filter((p) => Math.abs(p.diff[h]) > 0.004);
    if (on.some((p) => !p.disposition || !['prev6a1', 't12', 't13', 'lapsed', 'drc03'].includes(p.disposition))) return [];
    const own = on.filter((p) => p.disposition !== 'prev6a1' && Math.abs(p.diff[h]) > tol);
    const sum = own.reduce((a, p) => a + p.diff[h], 0);
    if (!own.length || Math.abs(sum - books[h]) > tol) return [];
    const d = { ...zero(), [h]: books[h] };
    return [own.length === 1 ? { head: h, diff: d, disposition: own[0].disposition }
      : { head: h, diff: d, split: own.map((p) => ({ disposition: p.disposition!, amount: { ...zero(), [h]: sgn(books[h]) * p.diff[h] } })) }];
  });
}

/** ITC a reason says is claimed next FY (Table 13), per head; `diff` as return − books. */
export function claimedNextFy(j: Pick<Justification, 'disposition' | 'effect' | 'split'> | null | undefined, diff: VT): TaxOnly {
  const p = partDiffs(j, diff).find((x) => x.disposition === 't13')?.diff;
  return { i: -(p?.i ?? 0), c: -(p?.c ?? 0), s: -(p?.s ?? 0), x: -(p?.x ?? 0) };
}

/** The line is closed (wholly or in part) with this disposition. */
export function hasDisposition(j: Pick<Justification, 'disposition' | 'effect' | 'split'> | null | undefined, key: BvpDisposition): boolean {
  const split = splitOf(j);
  return split ? split.some((p) => p.disposition === key) : dispositionOf(j) === key;
}

const MONTH_LINE = new RegExp(`^(rcm|dto|dti)\\.(${FY_MONTHS.join('|')})$`);
/** A month line (RCM, output tax, input tax against the GSTR-3B): the only kind a timing disposition fits. */
export const isMonthLine = (key: string): boolean => MONTH_LINE.test(key);
/** ITC month lines whose GSTR-3B is filed after the s.16(4) cut-off for the previous FY's ITC (the November return;
 *  a quarterly filer's Oct–Dec return, keyed dti.dec, still counts). */
const LATE_FOR_PREV_FY = /^dti\.(jan|feb|mar)$/;
/** An ITC line: Table 12 / 13 / lapsed apply, Tables 10 / 11 and another row do not. */
export const isItcLine = (key: string): boolean => key === 'itc.books' || /^dti\./.test(key);
/** The year's total of the month lines (25 Dec 2026, yearTotal.ts): the line that asks, its months being optional. */
export const isYearTotalLine = (key: string | undefined): boolean => !!key && /^(rcm|dto|dti)\.year$/.test(key);

import { drc03View, isDeductedLine } from './sameMoney.ts';

/** Lines Previous FY supplies can change: the Table 4 rows and the Table 5 rows it offers (§6 position 49). */
const PREV_FY_LINE = /^(out\.(b2c|b2b|exp|sez|deemed|at|dr_nt|cr_nt|amd)|g9\.t5\.5[ABDEFHJK])$/;
export const isPrevFyLine = (key: string): boolean => PREV_FY_LINE.test(key);

/** The year's lines that compare tax with the GSTR-3Bs: an earlier FY's tax paid this year shows there (25 Dec 2026). */
const PREV_FY_TAX_LINE = /^(rcm\.annual|rcm\.year|dto\.year|ann1\.paid|g9\.4n9)$/;
export const isPrevFyTaxLine = (key: string | undefined): boolean => !!key && PREV_FY_TAX_LINE.test(key);
/** Output tax against the GSTR-3Bs or Table 9, where last year's excess adjusted this year shows (31 Dec 2026, docs §62). */
const PREV_EXCESS_LINE = new RegExp(`^(dto\\.(year|${FY_MONTHS.join('|')})|ann1\\.paid|g9\\.4n9)$`);
/** The year's whole tax against the GSTR-3Bs or Table 9: tax alone, so neither "Value only" nor another row can explain it. */
const isYearTaxLine = (key: string | undefined): boolean => key === 'ann1.paid' || key === 'g9.4n9' || key === 'dto.year';

/**
 * How much of the tax on Tables 10 − 11 the 4N vs Table 9 comparison counts, per head (25 Dec 2026). That tax is
 * normally Table 14's (Table 10, paid in the next FY's return) or falls in the next FY's return (Table 11), so
 * Table 9 does not hold it; but a supply left out of the GSTR-1 whose tax this FY's GSTR-3B did pay is in Table 9.
 * `rest` is 4N less Table 9: tying alone counts none of it, tying only with it counts all of it. Where neither ties,
 * what Table 14 already pays, and a reduction in Table 11, are not Table 9's. One rounding never hides the rest.
 */
export function t10TaxInTable9(rest: Tax4, net: Tax4, table14Paid: Tax4, tolerance: number): Tax4 {
  const tol = tolerance + 1e-9;
  const of = (h: keyof Tax4): number => {
    if (Math.abs(rest[h]) <= tol) return 0;
    if (Math.abs(rest[h] + net[h]) <= tol) return net[h];
    return net[h] > 0 ? net[h] - Math.min(net[h], Math.max(0, table14Paid[h])) : 0;
  };
  return { i: of('i'), c: of('c'), s: of('s'), x: of('x') };
}

/** A line's difference as it moves the total: turned round on a deducted row. */
export const asSupply = <V extends VT>(key: string | undefined, d: V): V =>
  (isDeductedLine(key) ? { ...d, t: -d.t, i: -d.i, c: -d.c, s: -d.s, x: -d.x } : d);

/**
 * The portal's Table 4 never carried the supplies typed on Previous FY supplies (24 Dec 2026): its own tax already
 * falls short of the GSTR-3Bs' (Table 9 payable) by exactly the tax taken off, on every head the entry holds. Taking
 * them off again would understate this year's Table 4. False when the entry holds no tax (nothing to test it by).
 */
export function prevFyLeftOut(off: Tax4, portalTax: Tax4, table9: Tax4, tolerance: number): boolean {
  const heads = (['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(off[h]) > tolerance + 1e-9);
  return heads.length > 0 && heads.every((h) => Math.abs(table9[h] - portalTax[h] - off[h]) <= tolerance + 1e-9);
}
type Tax4 = { i: number; c: number; s: number; x: number };

type T4 = { i: number; c: number; s: number; x: number };
const T4_HEADS = ['i', 'c', 's', 'x'] as const;

/**
 * The tax a line closed as "Paid through DRC-03" holds in the direction that is owed, per head (18 Dec 2026).
 * `residual` is the line's a − b: books − return on output, RCM and Annexure-1 lines and on 4N vs Table 9; return − books
 * on 7J vs books and Table 7 vs 4B(1); books − return on a GSTR-3B month's input tax (dti.*), which owes when the return
 * claimed more, so it is read the other way round, as is a deducted row (4I: more credit notes on the return than in the
 * books is tax owed). A head running the other way (the return paid more output tax, or
 * claimed less ITC; or a payment made under the wrong head) owes nothing and is never turned into tax due.
 */
export function drc03Owed(key: string, residual: T4): T4 {
  const flip = /^dti\./.test(key) || isDeductedLine(key) ? -1 : 1;
  const o = { i: 0, c: 0, s: 0, x: 0 };
  T4_HEADS.forEach((h) => { o[h] = Math.max(0, flip * residual[h]); });
  return o;
}

/**
 * The tax of the lines closed as "Paid through DRC-03", each difference counted once (drc03View).
 * `lessItc`: what of the ITC family's excess is not paid by DRC-03 because it was reversed in the next FY's GSTR-3B
 * (GSTR-9 Table 12): the month and year lines carry the whole excess, but only the rest is a DRC-03 (Kunal,
 * 18 Dec 2026: ITC paid back by DRC-03 is never Table 12, and Table 12 is never paid again by DRC-03).
 */
export function drc03TaxOnce(lines: Array<{ key: string; tax: T4 }>, opts: { lessItc?: T4 } = {}): T4 {
  const fam = new Map<string, Map<string, Map<string, T4>>>();
  lines.forEach((l) => {
    const { family, part, view } = drc03View(l.key);
    const parts = fam.get(family) ?? new Map<string, Map<string, T4>>();
    const pk = part ?? family;
    const views = parts.get(pk) ?? new Map<string, T4>();
    const t = views.get(view) ?? { i: 0, c: 0, s: 0, x: 0 };
    views.set(view, { i: t.i + l.tax.i, c: t.c + l.tax.c, s: t.s + l.tax.s, x: t.x + l.tax.x });
    parts.set(pk, views);
    fam.set(family, parts);
  });
  const maxOf = (views: Map<string, T4> | undefined, h: (typeof T4_HEADS)[number]) =>
    views && views.size ? Math.max(...[...views.values()].map((v) => v[h])) : 0;
  const out = { i: 0, c: 0, s: 0, x: 0 };
  fam.forEach((parts, family) => {
    T4_HEADS.forEach((h) => {
      if (family === 'out') {
        out[h] += Math.max(maxOf(parts.get('out'), h) + maxOf(parts.get('rcm'), h), maxOf(parts.get('whole'), h));
      } else if (family === 'itc') {
        out[h] += Math.max(0, maxOf(parts.get('itc'), h) - Math.max(0, opts.lessItc?.[h] ?? 0));
      } else {
        parts.forEach((views) => { out[h] += maxOf(views, h); });
      }
    });
  });
  T4_HEADS.forEach((h) => { out[h] = Math.round(out[h] * 100) / 100; });
  return out;
}

/** "Paid through DRC-03" as it reads on a line the next FY's GSTR-3B can answer too (paidIn3bLine). */
const DRC03_OR_3B: (typeof BVP_DISPOSITIONS)[number] = {
  key: 'drc03',
  label: 'Paid through DRC-03 / next FY GSTR-3B (RCM)',
  hint: 'Stays out of GSTR-9. Say in the remark how it was paid, and record it in Payables as a set-off: the DRC-03, or, for RCM, the next FY\'s GSTR-3B (Table 3.1(d), with the filed copy).',
};

/** How the direction reads on a deducted row (isDeductedLine). */
const DEDUCTED_HINT: Partial<Record<BvpDisposition, string>> = {
  t10: 'This row is deducted: the books hold less here than the portal, so the supply is higher. It is shown in Table 10, which must hold it.',
  t11: 'This row is deducted: the books hold more here than the portal (e.g. a March credit note reported in the next FY\'s GSTR-1), so the supply is lower. It is reduced in Table 11, which must hold it.',
  paid_more: 'This row is deducted: the books hold more here than the portal, so the return shows more tax than the books and no tax is due. Not allowed while the return deducts more tax than the books on any head.',
};

const PREV_FY_TAX: (typeof BVP_DISPOSITIONS)[number] = {
  key: 'prev_fy',
  label: 'Previous FY tax paid this year',
  hint: 'Tax of an earlier FY paid in this year\'s GSTR-3B, so the return shows more tax than this year\'s own supplies; it belongs to that year\'s GSTR-9 (Tables 10 and 14). Name the GSTR-3B month in the remark. Only for a head where the return shows more tax; split the line if another head differs for its own reason.',
};

/** How a month's reason reads on the year's total. */
const YEAR_ITC_HINT: Partial<Record<BvpDisposition, string>> = {
  rev3b: 'ITC reversed straight in the year\'s GSTR-3Bs (4B(1): Rules 38 / 42 / 43, s.17(5); or 4B(2)) and not in the books. Their 4B must hold at least this difference on every head, and GSTR-9 Table 7 must show it (the Table 7 vs 4B(1) line checks that).',
  prev6a1: 'The GSTR-3Bs up to November claimed ITC of the previous FY (shown in that year\'s GSTR-9 Table 8C / 13), which the books\' months do not hold. This year\'s GSTR-9 shows it in 6A1, so it stays out of 6B, 7J and 8B. 6A1 (Last Year Effect on Duties & Taxes › Input, or typed on ITC reco) must hold at least this difference on every head, after the months that use it.',
};

/** The dispositions offered on a line (the rest cannot close it). */
export function bvpDispositionsFor(key: string): typeof BVP_DISPOSITIONS {
  // Table 7 against 4B(1): more reversed in GSTR-9 than in the 3Bs is paid by DRC-03; less is nothing due.
  // Less reversed in GSTR-9 is a figure to correct (7E), not a disposition.
  if (key === 'itc.7e4b1') return BVP_DISPOSITIONS.filter((d) => d.key === 'drc03');
  const itc = isItcLine(key);
  const month = isMonthLine(key);
  const year = isYearTotalLine(key);
  return BVP_DISPOSITIONS.filter((d) => {
    if (d.key === 'timing') return month;
    if (d.key === 'prev_fy') return isPrevFyLine(key) || isPrevFyTaxLine(key);
    if (d.key === 'prev_excess') return PREV_EXCESS_LINE.test(key);
    if (d.key === 'rev3b') return itc && (month || year);
    if (d.key === 'prev6a1') return itc && (month || year) && !LATE_FOR_PREV_FY.test(key);
    if (d.key === 't12' || d.key === 't13' || d.key === 'lapsed') return itc;
    if (d.key === 'wrong_row' || d.key === 'value_only') return !itc && !isYearTaxLine(key);
    if (d.key === 't10' || d.key === 't11' || d.key === 'paid_more') return !itc;
    return true;
  }).map((d) => (d.key === 'drc03' && paidIn3bLine(key) ? DRC03_OR_3B
    : d.key === 'prev_fy' && isPrevFyTaxLine(key) ? PREV_FY_TAX
    : year && itc && YEAR_ITC_HINT[d.key] ? { ...d, hint: YEAR_ITC_HINT[d.key]! }
    : isDeductedLine(key) && DEDUCTED_HINT[d.key] ? { ...d, hint: DEDUCTED_HINT[d.key]! } : d));
}

export const BVP_LABEL: Record<BvpDisposition, string> = Object.fromEntries(BVP_DISPOSITIONS.map((d) => [d.key, d.label])) as Record<BvpDisposition, string>;

/** The remark names the DRC-03 ("DRC-03", "DRC 03", "DRC03"). */
export const namesDrc03 = (text: string | null | undefined): boolean => /\bdrc[\s-]?0?3\b/i.test(text ?? '');

/** The remark names a GSTR-3B ("GSTR-3B", "GSTR 3B", "3B"). */
export const namesGstr3b = (text: string | null | undefined): boolean => /\b(gstr[\s-]*)?3b\b/i.test(text ?? '');

/**
 * Lines whose "Paid through DRC-03" may be answered by the next FY's GSTR-3B instead (24 Dec 2026, Kunal): RCM, and
 * the lines that hold the year's whole output tax with RCM in it (Annexure-1 payable vs paid, 4N vs Table 9). Outward
 * tax paid in the next FY's GSTR-3B is Table 10 / 14, and ITC reversed there is Table 12, so their lines are not here.
 */
export const paidIn3bLine = (key: string | undefined): boolean => {
  if (!key) return false;
  const { part } = drc03View(key);
  return part === 'rcm' || part === 'whole';
};

/** The line's step-by-step guide when a disposition cannot close it (null = it closes). */
export interface BvpCheckInput {
  disposition: BvpDisposition | undefined;
  /** The difference split across dispositions (types.ts Justification.split); `disposition` is then ignored. */
  split?: BvpSplitPart[];
  text: string;
  /** books − portal, per head. */
  diff: { t: number; i: number; c: number; s: number; x: number };
  hasTax: boolean;
  hasTaxable: boolean;
  tol: number;
  /** Table 10 / 11 taxable value. */
  t10: number;
  t11: number;
  /** Tables 10 / 11 / 12 / 13 per head (value, tax): a disposition naming one must cover the difference. */
  t10v?: { t: number; i: number; c: number; s: number; x: number };
  t11v?: { t: number; i: number; c: number; s: number; x: number };
  t12?: { i: number; c: number; s: number; x: number };
  t13?: { i: number; c: number; s: number; x: number };
  /** ITC month lines: that GSTR-3B's reversal, 4B(1) + 4B(2), per head (a rev3b disposition must be within it). */
  rev3b?: { i: number; c: number; s: number; x: number };
  /** ITC month lines: GSTR-9 6A1 per head left for this line after the earlier months disposed the same way
   *  (a prev6a1 disposition must be within it). */
  prev6a1?: { i: number; c: number; s: number; x: number };
  /** The input year's total: 6A1 as entered, what the months' own reasons leave of it before the November limit, the
   *  previous FY's filed Table 13 (Annexure-4) and the ITC (4A) the GSTR-3Bs up to November claimed (docs §43). */
  prev6a1Year?: {
    /** What of 6A1 the year's row already takes off the GSTR-3B (docs §46). */
    off?: { i: number; c: number; s: number; x: number };
    held: { i: number; c: number; s: number; x: number }; left: { i: number; c: number; s: number; x: number };
    prevT13?: { i: number; c: number; s: number; x: number }; claimed?: { i: number; c: number; s: number; x: number };
  };
  /** Tables 4 / 5 rows: what Previous FY supplies took off this row, as it moves books − return (value, tax), and
   *  whether the portal's Table 4 had left those supplies out by itself (prevFyLeftOut). Absent = nothing taken off. */
  prevFy?: { off: { t: number; i: number; c: number; s: number; x: number }; leftOut: boolean };
  /** Output tax lines: the year's GSTR-3Bs that paid less than the books, for a prev_excess disposition (prevExcess.ts). */
  prevExcess?: PrevExcessEvidence;
  /** 7J vs books under the hard stop (itcStop.ts, 25 Dec 2026); absent = the earlier rule. `insideA`: reversals the
   *  GSTR-3B already left out of 4A, still taken off again in 7H1. */
  itcStop?: { insideA: { i: number; c: number; s: number; x: number } };
  /** The reason must run the way the difference does (30 Dec 2026, docs §45); absent = locked before. `t12Months`: what
   *  Duties & Taxes puts on Table 12, for 7J vs books. */
  reasonSide?: { t12Months?: { i: number; c: number; s: number; x: number } };
  /** A split's whole difference, while one of its parts is checked. */
  whole?: { i: number; c: number; s: number; x: number };
  /** A split's parts that make the return lower than the books, added up per head. */
  notClaimed?: { i: number; c: number; s: number; x: number };
  /** The line's key: an ITC line takes t12 / t13 / lapsed, a month line timing (bvpDispositionsFor).
   *  On an ITC line `diff` is the return's ITC less the books' (positive = claimed above the books). */
  key?: string;
  /** Tables 4 and 5 rows together, books − portal, taxable value, less the rows (or parts of rows) closed by a
   *  reason of their own (25 Dec 2026: other income in 5F, say, no longer keeps a move between two rows open). */
  rowsTogether: number;
  /** The same for Table 4 alone (the outward total), books − portal, value and every tax head (15 Dec 2026):
   *  "another row" closes a line only while the rows together tie on tax too, and a move inside Table 4
   *  (e.g. the portal's original invoice in 4B and its amendment in 4K−4L) needs Table 4 alone to tie. */
  table4Diff?: { t: number; i: number; c: number; s: number; x: number };
  /** Locked before 25 Dec 2026: a Table 5 row still closes as "another row" while Table 4 ties, as it did then. */
  lockedBefore?: boolean;
  /** Month lines only: the year's total difference (books − portal) of the same comparison; null elsewhere. */
  yearDiff?: { t: number; i: number; c: number; s: number; x: number } | null;
  /** Month lines whose year's total is a line of its own (docs §36): it asks for what does not even out, so a timing
   *  reason stands by itself. */
  yearAsks?: boolean;
  /** Month lines with a timing disposition: the other month lines of the year closed on their own
   *  (e.g. ITC claimed next FY, Table 13), whose differences no longer have to even out (14 Dec 2026). */
  yearCovered?: { t: number; i: number; c: number; s: number; x: number };
  /** The other month lines not closed on their own, with their difference (same reading as `diff`). */
  yearCarriers?: Array<{ label: string; diff: { t: number; i: number; c: number; s: number; x: number } }>;
  /** Months left out of the year's total because their GSTR-3B is not fetched, with their books figures
   *  (same reading as `diff`): a gap they would fill is named, with Portal data as the way to close it. */
  yearUnfetched?: { label: string; books: { t: number; i: number; c: number; s: number; x: number } };
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const HEAD_NAME: Record<(typeof HEADS)[number], string> = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' };
const f2 = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The first head (or the value) where `have` falls short of `need` (both ≥ 0), or null. */
function shortOf(need: { t?: number; i: number; c: number; s: number; x: number }, have: { t?: number; i: number; c: number; s: number; x: number } | undefined, withValue: boolean, withTax: boolean, tol: number): string | null {
  const h = have ?? { t: 0, i: 0, c: 0, s: 0, x: 0 };
  if (withValue && (need.t ?? 0) - (h.t ?? 0) > tol) return `taxable value ${f2(h.t ?? 0)} against ${f2(need.t ?? 0)}`;
  if (withTax) for (const k of HEADS) if (need[k] - h[k] > tol) return `${HEAD_NAME[k]} ${f2(h[k])} against ${f2(need[k])}`;
  return null;
}

/** Why the input year's total cannot take this much as 6A1: the November limit, the months already on 6A1, or 6A1 itself. */
function prev6a1YearShort(x: BvpCheckInput, more: { i: number; c: number; s: number; x: number }, shortMore: string, tol: number): string {
  const h = HEADS.find((k) => more[k] - (x.prev6a1?.[k] ?? 0) > tol)!;
  // What the row already takes off the GSTR-3B counts on both sides (docs §46).
  const off = Math.max(0, x.prev6a1Year?.off?.[h] ?? 0);
  const have = (x.prev6a1?.[h] ?? 0) + off;
  const left = (x.prev6a1Year?.left[h] ?? x.prev6a1?.[h] ?? 0) + off;
  const need = { ...more, [h]: more[h] + off };
  const short = off ? `${HEAD_NAME[h]} ${f2(have)} against ${f2(need[h])}` : shortMore;
  const onMonths = (x.prev6a1Year?.held[h] ?? left) - left > 0.005;
  if (left - have > 0.005) {
    const claimed = x.prev6a1Year?.claimed?.[h];
    if (claimed != null && need[h] - claimed > tol) {
      return `Too much on 6A1 (${short}). The GSTR-3Bs up to November (s.16(4)) claimed only ${f2(claimed)} ${HEAD_NAME[h]} in all, so they cannot hold ${f2(need[h])} of the previous FY's ITC. Correct 6A1 (Last Year Effect on Duties & Taxes › Input).`;
    }
    const t13 = x.prev6a1Year?.prevT13?.[h] ?? 0;
    const proof = t13 > 0.005 ? `The previous FY's Table 13 in Annexure-4 (clause 13) is ${f2(t13)}, so it supports no more.`
      : 'If they claimed more of it, with this year\'s ITC left out in the same returns, enter the previous FY\'s filed Table 13 in Annexure-4 (clause 13) first.';
    return `Too much on 6A1 (${short}). ITC of the previous FY can be claimed only up to the November GSTR-3B (s.16(4)), and the GSTR-3Bs up to November claimed only ${f2(have)} ${HEAD_NAME[h]} more than the books, though 6A1 ${onMonths ? 'still holds' : 'holds'} ${f2(left)}. ${proof} ${off ? `That ${f2(have)} is already taken off the GSTR-3B in this row, so give the rest its own reason.` : `Otherwise split the line: up to ${f2(have)} on 6A1, the rest on its own reason.`}`;
  }
  return `GSTR-9 6A1 holds less than this difference (${short}${onMonths ? ', after the months already on 6A1' : ''}). Enter the previous FY's ITC in Last Year Effect (Duties & Taxes › Input) or type 6A1 on ITC reco, or split the line and give the rest its own reason.`;
}

/** The first head (or the value) of `diff` that `off` does not hold the same way round, or null. */
function beyondPrevFy(x: BvpCheckInput, tol: number): string | null {
  const off = x.prevFy?.off ?? { t: 0, i: 0, c: 0, s: 0, x: 0 };
  const keys: Array<'t' | (typeof HEADS)[number]> = [...(x.hasTaxable ? (['t'] as const) : []), ...(x.hasTax ? HEADS : [])];
  for (const k of keys) {
    const held = Math.max(0, sgn(x.diff[k]) * off[k]);
    if (Math.abs(x.diff[k]) - held > tol) return `${k === 't' ? 'taxable value' : HEAD_NAME[k]} ${f2(held)} against ${f2(Math.abs(x.diff[k]))}`;
  }
  return null;
}

export const PREV_FY_LEFT_OUT = 'The portal had already left this supply out of its Table 4: its tax is short of Table 9 (the GSTR-3Bs) by the same amount. Taking it off again removes this year\'s own supplies. Clear the entry on Outward reco › Previous FY supplies; this line then ties and needs no reason.';

/** Part of the difference is a reversal 7H1 takes off a second time (itcStop.ts): a figure to correct, not to explain. */
function takenOffTwice(x: BvpCheckInput, tol: number): string | null {
  const h = x.itcStop && HEADS.find((k) => Math.min(-x.diff[k], x.itcStop!.insideA[k]) > tol);
  return h ? `${HEAD_NAME[h]} ${f2(x.itcStop!.insideA[h])} is not ITC left unclaimed: the GSTR-3B had already left this reversal out of Table 4A, and 7H1 takes it off again. Use "Take it out of 7H1" on ITC reco first.` : null;
}

export function bvpProblem(x: BvpCheckInput): string | null {
  // A deducted row is judged as it moves the supply; Previous FY supplies' entry on it turns round with it.
  if (!isDeductedLine(x.key)) return problemOf(x);
  return problemOf({ ...x, diff: asSupply(x.key, x.diff), ...(x.prevFy ? { prevFy: { ...x.prevFy, off: asSupply(x.key, x.prevFy.off) } } : {}) });
}

function doesNotFit(d: BvpDisposition, key: string): string {
  if (d === 'value_only' && isYearTaxLine(key)) return 'This line compares tax only, so "Value only, no tax" cannot explain it. Pick what happened to the tax on each head; split the line if the heads differ for different reasons.';
  return `"${BVP_LABEL[d] ?? d}" does not fit this line. Pick one of the choices shown.`;
}

/** The head on which the difference runs against the reason picked, which it therefore does not explain. */
function otherWay(x: BvpCheckInput, dir: 1 | -1, table: string, tol: number): string | null {
  const h = x.hasTax && HEADS.find((k) => dir * x.diff[k] < -tol);
  return h ? `The ${dir > 0 ? 'return shows more tax than the books' : 'books show more tax than the return'} on ${HEAD_NAME[h]} (${f2(Math.abs(x.diff[h]))}), which ${table} does not explain. Split the line and give that head its own reason.` : null;
}

/**
 * A DRC-03 pays tax that is short (30 Dec 2026, docs §45): on a head where the return shows more tax than the books, or
 * claims less ITC, nothing is due, and the reason is the opposite of what happened. null = it runs the right way.
 */
function drc03WrongWay(x: BvpCheckInput, tol: number): string | null {
  if (!x.reasonSide || !x.hasTax) return null;
  const over = HEADS.filter((h) => -x.diff[h] > tol);
  if (over.length) {
    const what = `${over.map((h) => `${HEAD_NAME[h]} (${f2(-x.diff[h])})`).join(', ')}`;
    const itc = !!x.key && isItcLine(x.key);
    const said = itc ? `The return claims less ITC than the books on ${what}, so there is nothing to pay by DRC-03 there.`
      : `The return shows more tax than the books on ${what}, so there is nothing to pay by DRC-03 there.`;
    const pick = itc ? '"Claimed next FY (Table 13)" or "Not claimed, lapsed"' : '"Portal tax higher, nothing due" or the reason that fits';
    return HEADS.some((h) => x.diff[h] > tol) ? `${said} Split the line and give that head its own reason: ${pick}.` : `${said} Pick ${pick}.`;
  }
  // The same ITC cannot be reversed in the next GSTR-3B and paid by DRC-03 too (one reason for the whole line; a split
  // says itself how much is on each).
  const t12 = x.reasonSide.t12Months;
  const twice = x.key === 'itc.books' && !x.whole && t12 && HEADS.find((h) => t12[h] > tol && t12[h] <= x.diff[h] + tol);
  return twice ? `Duties & Taxes puts ${HEAD_NAME[twice]} ${f2(t12![twice])} of this on Table 12 (reversed in the next FY's GSTR-3B), so a DRC-03 cannot pay it too. Split the line: that much on Table 12, only the rest on DRC-03.` : null;
}

/** bvpProblem with `diff` read as supply (books − portal, deducted rows already turned round). */
function problemOf(x: BvpCheckInput): string | null {
  // The difference is only the Previous FY supplies entry, and the portal never carried those supplies: no reason fits.
  if (x.prevFy?.leftOut && !beyondPrevFy(x, x.tol + 1e-9)) return PREV_FY_LEFT_OUT;
  if (x.split && x.split.length >= 2) return splitProblem(x, x.split);
  if (x.disposition && x.key && !bvpDispositionsFor(x.key).some((d) => d.key === x.disposition)) {
    return doesNotFit(x.disposition, x.key);
  }
  const taxMax = x.hasTax ? Math.max(...(['i', 'c', 's', 'x'] as const).map((h) => Math.abs(x.diff[h]))) : 0;
  const taxUp = x.hasTax ? Math.max(...(['i', 'c', 's', 'x'] as const).map((h) => x.diff[h])) : 0;
  const tol = x.tol + 1e-9;
  if (!x.disposition) return 'Pick what happened to this difference (books vs portal), then give the remark.';
  if (!x.text.trim()) return 'Give the remark for this difference.';
  switch (x.disposition) {
    case 'drc03':
      if (x.itcStop) {
        if (taxUp <= tol) return 'The return claims less ITC than the books here, so there is nothing to pay by DRC-03. Answer Yes or No for Table 13 on ITC reco.';
        const less = HEADS.find((h) => -x.diff[h] > tol);
        if (less) return `The return claims less than the books on ${HEAD_NAME[less]} (${f2(-x.diff[less])}), which a DRC-03 does not explain. Split the line and give that head its own reason.`;
      }
      {
        const wrong = drc03WrongWay(x, tol);
        if (wrong) return wrong;
      }
      if (x.key === 'itc.7e4b1' && taxUp <= tol) return 'GSTR-9 reverses less than the GSTR-3Bs did. Correct 7E (or 7A2 / 7C / 7D) so Table 7 holds what 4B(1) reversed.';
      if (paidIn3bLine(x.key)) {
        return namesDrc03(x.text) || namesGstr3b(x.text) ? null
          : 'The remark must say how the tax was paid: the DRC-03 (ARN, date and amount), or, for RCM, the next FY\'s GSTR-3B (month).';
      }
      return namesDrc03(x.text) ? null : 'The remark must name the DRC-03 (ARN, date and amount).';
    case 't10':
      if (x.hasTaxable && x.diff.t < -tol) {
        return isDeductedLine(x.key) ? 'Books deduct more than the portal here, so the supply is lower; Table 10 adds supplies. Use Table 11.'
          : 'Books are lower than the portal here; Table 10 adds supplies. Use Table 11.';
      }
      if (Math.abs(x.t10) <= 0.004) return 'Table 10 is nil. Enter the supply in GSTR-9 Table 10 first.';
      if (x.t10v) {
        const need = { t: Math.max(0, x.diff.t), i: Math.max(0, x.diff.i), c: Math.max(0, x.diff.c), s: Math.max(0, x.diff.s), x: Math.max(0, x.diff.x) };
        const short = shortOf(need, x.t10v, x.hasTaxable, x.hasTax, tol);
        if (short) return `Table 10 holds less than this difference (${short}). Table 10 must hold the whole supply.`;
      }
      return otherWay(x, 1, 'Table 10', tol);
    case 't11':
      if (x.hasTaxable && x.diff.t > tol) {
        return isDeductedLine(x.key) ? 'Books deduct less than the portal here, so the supply is higher; Table 11 reduces supplies. Use Table 10.'
          : 'Books are higher than the portal here; Table 11 reduces supplies. Use Table 10.';
      }
      if (Math.abs(x.t11) <= 0.004) return 'Table 11 is nil. Enter the reduction in GSTR-9 Table 11 first.';
      if (x.t11v) {
        const need = { t: Math.max(0, -x.diff.t), i: Math.max(0, -x.diff.i), c: Math.max(0, -x.diff.c), s: Math.max(0, -x.diff.s), x: Math.max(0, -x.diff.x) };
        const short = shortOf(need, x.t11v, x.hasTaxable, x.hasTax, tol);
        if (short) return `Table 11 holds less than this difference (${short}). Table 11 must hold the whole reduction.`;
      }
      return otherWay(x, -1, 'Table 11', tol);
    case 't12': {
      if (taxUp <= tol) return 'The return does not claim more than the books here; Table 12 is for ITC claimed above the books.';
      // The remark of a split speaks for its other parts too.
      if (x.reasonSide && !x.whole && namesDrc03(x.text) && !namesGstr3b(x.text)) {
        return 'The remark says DRC-03, but Table 12 holds only ITC reversed in the next FY\'s GSTR-3B. Pick "Paid through DRC-03", or name the GSTR-3B that reversed it.';
      }
      const need = { i: Math.max(0, x.diff.i), c: Math.max(0, x.diff.c), s: Math.max(0, x.diff.s), x: Math.max(0, x.diff.x) };
      const short = shortOf(need, x.t12, false, true, tol);
      return short ? `Table 12 holds less than this difference (${short}). If only part was reversed next year, pick DRC-03: Payables carries the rest.` : null;
    }
    case 't13': {
      const taxDown = Math.max(...HEADS.map((h) => -x.diff[h]));
      if (taxDown <= tol) return 'The books do not hold more ITC than the return here; Table 13 is for ITC in the books claimed next year.';
      if (taxUp > tol) {
        return x.itcStop ? 'The return claims more than the books on another head, which Table 13 does not explain. Answer Yes or No for Table 13 on ITC reco: it puts that head on Table 12 or DRC-03 by itself.'
          : 'The return claims more than the books on another head; dispose of that part (Table 12 or DRC-03) first.';
      }
      const twice = takenOffTwice(x, tol);
      if (twice) return twice;
      const need = { i: Math.max(0, -x.diff.i), c: Math.max(0, -x.diff.c), s: Math.max(0, -x.diff.s), x: Math.max(0, -x.diff.x) };
      const short = shortOf(need, x.t13, false, true, tol);
      return short ? `Table 13 holds less than this difference (${short}). If the rest is not to be claimed, pick "Not claimed, lapsed".` : null;
    }
    case 'rev3b': {
      if (taxUp > tol) return 'The return claims more ITC than the books on this line; a reversal in GSTR-3B only explains the return claiming less.';
      const need = { i: Math.max(0, -x.diff.i), c: Math.max(0, -x.diff.c), s: Math.max(0, -x.diff.s), x: Math.max(0, -x.diff.x) };
      const short = shortOf(need, x.rev3b, false, true, tol);
      return short ? `${isYearTotalLine(x.key) ? 'The year\'s GSTR-3Bs\'' : 'This month\'s GSTR-3B'} 4B(1) + 4B(2) reversed less than this difference (${short}). Check the GSTR-3B on Portal › As-filed 3B, or pick another reason.` : null;
    }
    case 'prev6a1': {
      const taken = x.key === 'dti.year' && HEADS.find((h) => (x.prev6a1Year?.off?.[h] ?? 0) > tol && (x.prev6a1Year?.left[h] ?? 0) <= tol && Math.abs(x.diff[h]) > tol);
      if (taken) return `Last year's ITC (${HEAD_NAME[taken]} ${f2(x.prev6a1Year!.off![taken])}) is already taken off the GSTR-3B in this row, so it needs no reason. Take this part out and explain only what is left.`;
      const taxDown = Math.max(...HEADS.map((h) => -x.diff[h]));
      if (taxUp <= tol) return 'The return does not claim more ITC than the books on this line; ITC of the previous FY only explains the return claiming more.';
      if (taxDown > tol) return 'The books hold more ITC than the return on another head; dispose of that part (Table 13, Rule 42/43 or lapsed) on its own.';
      if (x.key && LATE_FOR_PREV_FY.test(x.key)) return 'ITC of the previous FY can be claimed only up to the November GSTR-3B (s.16(4)); claimed later it is time-barred. Pick "Paid through DRC-03".';
      const need = { i: Math.max(0, x.diff.i), c: Math.max(0, x.diff.c), s: Math.max(0, x.diff.s), x: Math.max(0, x.diff.x) };
      const short = shortOf(need, x.prev6a1, false, true, tol);
      if (short && isYearTotalLine(x.key)) return prev6a1YearShort(x, need, short, tol);
      return short ? `GSTR-9 6A1 holds less than this difference (${short}, after earlier months on 6A1). Enter the previous FY's ITC in Last Year Effect (Duties & Taxes › Input) or type 6A1 on ITC reco.` : null;
    }
    case 'lapsed': {
      if (taxUp > tol) return 'The return claims more ITC than the books on this line, so it is not a lapse: tax may be due. A lapse is ITC claimed less than the books. Pick "Paid through DRC-03", or the reason that explains the extra claim.';
      if (!x.itcStop) return null;
      const lost = HEADS.filter((h) => -x.diff[h] > tol);
      const twice = takenOffTwice(x, tol);
      if (twice) return twice;
      // What was not claimed: the difference, and above it whatever a part of the other side (DRC-03, Table 12, 6A1) hides in it (docs §87).
      const next = lost.find((h) => (x.t13?.[h] ?? 0) + -x.diff[h] - Math.max(Math.abs((x.whole ?? x.diff)[h]), x.notClaimed?.[h] ?? 0) > tol);
      if (next) return `Table 13 says ${HEAD_NAME[next]} ${f2(x.t13?.[next] ?? 0)} is claimed next FY, so it is not lapsed too. Answer Yes or No for Table 13 on ITC reco; only the rest is not claimed.`;
      return saysWhy(x.text) ? null : `This ITC is given up. ${SAY_WHY}`;
    }
    case 'wrong_row': {
      const t4 = x.table4Diff;
      if (t4) {
        const off = HEADS.filter((h) => Math.abs(t4[h]) > tol);
        if (off.length) return `Table 4 rows not closed by a reason of their own still differ in tax (${off.map((h) => `${HEAD_NAME[h]} ${f2(t4[h])}`).join(', ')}); another row only explains a move between rows, so dispose of the tax on its own line first.`;
        // A move inside Table 4: Table 4 ties by itself, whatever Table 5 holds. It says nothing about a Table 5 row.
        if (Math.abs(t4.t) <= tol && (x.lockedBefore || !/^g9\.t5\./.test(x.key ?? ''))) return null;
      }
      return Math.abs(x.rowsTogether) <= tol ? null : `Tables 4 and 5 rows not closed by a reason of their own still differ by ${f2(x.rowsTogether)}; another row only explains a move between rows.`;
    }
    case 'prev_fy': {
      if (isPrevFyTaxLine(x.key)) {
        const up = HEADS.find((h) => x.diff[h] > tol);
        if (up) return `The books show more tax than the return on ${HEAD_NAME[up]} (${f2(x.diff[up])}), which an earlier FY's tax paid this year does not explain. If the tax was paid in excess in the previous FY and adjusted here, pick "${BVP_LABEL.prev_excess}"; else split the line and give that head its own reason.`;
        if (taxMax <= tol) return 'The return shows no more tax than the books here, so no earlier FY\'s tax is in it.';
        return namesGstr3b(x.text) ? null : 'The remark must name the GSTR-3B (month) that paid the earlier FY\'s tax.';
      }
      if (!x.prevFy) return 'Previous FY supplies holds nothing on this row. Enter the earlier year\'s supply on Outward reco › Previous FY supplies first.';
      if (x.prevFy.leftOut) return PREV_FY_LEFT_OUT;
      const short = beyondPrevFy(x, tol);
      return short ? `Previous FY supplies holds less than this difference on this row (${short}). Split the line and give the rest its own reason.` : null;
    }
    case 'prev_excess': {
      if (taxUp <= tol) return 'The return pays no less tax than the books here, so no previous FY excess is adjusted in it. If it pays more, pick "Portal tax higher, nothing due" or "Previous FY tax paid this year".';
      const other = otherWay(x, 1, 'the previous FY\'s excess', tol);
      if (other) return other;
      const need = { i: Math.max(0, x.diff.i), c: Math.max(0, x.diff.c), s: Math.max(0, x.diff.s), x: Math.max(0, x.diff.x) };
      return prevExcessProblem(need, x.text, x.prevExcess, tol, !!x.key && isMonthLine(x.key));
    }
    case 'value_only':
      return taxMax <= tol ? null : 'Tax differs on this line, so it is not a value-only difference.';
    case 'timing': {
      if (x.yearAsks) return null;
      if (!x.yearDiff) return 'Only a month line can be a timing difference within the year.';
      const cov = x.yearCovered ?? { t: 0, i: 0, c: 0, s: 0, x: 0 };
      const y = { t: x.yearDiff.t - cov.t, i: x.yearDiff.i - cov.i, c: x.yearDiff.c - cov.c, s: x.yearDiff.s - cov.s, x: x.yearDiff.x - cov.x };
      const off = Math.max(x.hasTaxable ? Math.abs(y.t) : 0, ...HEADS.map((h) => Math.abs(y[h])));
      if (off <= tol) return null;
      const heads = HEADS.filter((h) => Math.abs(y[h]) > tol);
      const gap = heads.map((h) => `${HEAD_NAME[h]} ${f2(y[h])}`).join(', ') || `taxable value ${f2(y.t)}`;
      // The lines that may carry the gap: a difference on a head the gap is on, the same way round.
      const carriers = (x.yearCarriers ?? []).filter((l) => heads.some((h) => Math.sign(l.diff[h]) === Math.sign(y[h]) && Math.abs(l.diff[h]) > tol)
        || (!heads.length && Math.sign(l.diff.t) === Math.sign(y.t) && Math.abs(l.diff.t) > tol));
      const itc = !!x.key && isItcLine(x.key);
      const how = itc
        ? (heads.some((h) => y[h] < 0) ? '"Claimed next FY (Table 13)" (or "Reversed in GSTR-3B (Rule 42/43)", "Not claimed, lapsed")' : '"Previous FY ITC claimed this year (6A1)", "Reversed next FY (Table 12)" or "Paid through DRC-03"')
        : 'its own disposition (e.g. "Paid through DRC-03")';
      // A gap that the months with no fetched GSTR-3B would fill (their books, at a nil GSTR-3B, the other way round).
      const u = x.yearUnfetched;
      if (u && heads.length && heads.every((h) => Math.sign(u.books[h]) === -Math.sign(y[h]) && Math.abs(u.books[h]) + tol >= Math.abs(y[h]))) {
        return `The year still differs by ${gap} because the GSTR-3B for ${u.label} is not fetched, so the ITC booked there is outside the year's comparison. Fetch it on Portal data (or pull the filed GSTR-9, whose 6A shows what every GSTR-3B claimed); then this timing reason stands.`;
      }
      const where = carriers.length
        ? `Close ${carriers.map((l) => l.label).join(' / ')} first with ${how}; then this timing reason stands.`
        : `Close the month that carries it with ${how}; then this timing reason stands.`;
      return `After the months closed on their own, the year still differs by ${gap}, so this does not even out within the year. ${where}`;
    }
    case 'paid_more':
      return taxUp <= tol ? null : (isDeductedLine(x.key) ? 'The return deducts more tax than the books on this line, so tax may be due.' : 'The books show more tax than the return on this line, so tax may be due.');
    default:
      return 'Pick what happened to this difference.';
  }
}

/** The largest figure a part holds, on the figures the line compares. */
const partSize = (x: Pick<BvpCheckInput, 'hasTaxable' | 'hasTax'>, p: BvpSplitPart): number =>
  Math.max(0, x.hasTaxable ? Math.abs(p.amount.t ?? 0) : 0, ...(x.hasTax ? HEADS.map((h) => Math.abs(p.amount[h] ?? 0)) : []));

/** A split line: the parts cover the whole difference, each closes its own part (18 Dec 2026). */
function splitProblem(x: BvpCheckInput, split: BvpSplitPart[]): string | null {
  const tol = x.tol + 1e-9;
  if (!x.text.trim()) return 'Give the remark for this difference.';
  const seen = new Set<BvpDisposition>();
  for (const p of split) {
    if (x.key && !bvpDispositionsFor(x.key).some((d) => d.key === p.disposition)) return doesNotFit(p.disposition, x.key);
    if (seen.has(p.disposition)) return `"${BVP_LABEL[p.disposition]}" is picked twice. Pick each reason once and put its whole amount on it.`;
    seen.add(p.disposition);
    if (partSize(x, p) < 0.005) return `"${BVP_LABEL[p.disposition]}" holds no amount. Enter its part of the difference, or take it out of the split.`;
  }
  // The parts add up to the whole difference, per head (and value).
  const keys: Array<'t' | (typeof HEADS)[number]> = [...(x.hasTaxable ? (['t'] as const) : []), ...(x.hasTax ? HEADS : [])];
  for (const k of keys) {
    const placed = split.reduce((a, p) => a + (p.amount[k] ?? 0), 0);
    const whole = Math.abs(x.diff[k]);
    const name = k === 't' ? 'taxable value' : HEAD_NAME[k];
    if (placed - whole > tol) return `The parts add up to ${name} ${f2(placed)}, more than the difference of ${f2(whole)}. ${x.key && isItcLine(x.key) ? 'Reduce a part, or add the reason that runs the other way.' : 'Reduce a part, or, if another matter runs the other way on this head, put the excess on its reason with a minus.'}`;
    if (whole - placed > tol) return `${name} ${f2(whole - placed)} of the difference is in no part. Put it on one of the reasons (e.g. "Paid through DRC-03").`;
  }
  const parts = partDiffs({ split }, x.diff);
  const below = (h: (typeof HEADS)[number]) => parts.reduce((a, q) => a + Math.max(0, -q.diff[h]), 0);
  const notClaimed = { i: below('i'), c: below('c'), s: below('s'), x: below('x') };
  for (const [n, p] of parts.entries()) {
    // Rounding (30 Dec 2026, Softqube): paise put on a reason so the box adds up. Within the tolerance nothing is asked.
    if (partSize(x, split[n]) <= tol) continue;
    // A timing part (month lines): the year must even out once this line's other parts and the months closed on
    // their own are left out, so the line's own other parts count as covered (18 Dec 2026, Kunal).
    let yearCovered = x.yearCovered;
    if (p.disposition === 'timing') {
      const c = x.yearCovered ?? { t: 0, i: 0, c: 0, s: 0, x: 0 };
      const others = parts.filter((q) => q !== p);
      yearCovered = { t: c.t, i: c.i, c: c.c, s: c.s, x: c.x };
      others.forEach((q) => { (['t', ...HEADS] as const).forEach((k) => { yearCovered![k] += q.diff[k]; }); });
    }
    const problem = problemOf({ ...x, split: undefined, disposition: p.disposition, diff: p.diff, whole: x.diff, notClaimed, yearCovered });
    if (problem) return `${BVP_LABEL[p.disposition!]} part: ${problem}`;
  }
  return null;
}

/**
 * The part of a month line's difference closed on its own (not by timing), in the line's a − b reading; null = none.
 * A split with a timing part covers only its other parts, each checked alone (18 Dec 2026). `flip`: an ITC line whose
 * a − b is books − return.
 */
export function closedOnItsOwn<V extends VT>(
  j: Pick<Justification, 'disposition' | 'effect' | 'split' | 'text' | 'diffAt'> | null | undefined,
  diff: V, flip: boolean, base: Omit<BvpCheckInput, 'disposition' | 'split' | 'text' | 'diff'>,
): V | null {
  const disposition = dispositionOf(j);
  const split = splitOf(j);
  const text = (j?.text ?? '').trim();
  if ((!disposition && !split) || disposition === 'timing' || !text) return null;
  const tol = base.tol + 1e-9;
  if (j?.diffAt && (HEADS.some((h) => Math.abs(diff[h] - (j.diffAt![h] ?? 0)) > tol) || (base.hasTaxable && Math.abs(diff.t - (j.diffAt.t ?? 0)) > tol))) return null;
  const turned = (d: VT): VT => (flip ? { t: -d.t, i: -d.i, c: -d.c, s: -d.s, x: -d.x } : d);
  if (split && split.some((p) => p.disposition === 'timing')) {
    const own = partDiffs(j, diff).filter((p) => p.disposition !== 'timing');
    if (!own.length || own.some((p) => bvpProblem({ ...base, text, disposition: p.disposition, diff: turned(p.diff) }))) return null;
    const sum = { ...diff, t: 0, i: 0, c: 0, s: 0, x: 0 };
    own.forEach((p) => (['t', ...HEADS] as const).forEach((k) => { sum[k] += p.diff[k]; }));
    return sum;
  }
  return bvpProblem({ ...base, text, disposition, split, diff: turned(diff) }) ? null : diff;
}

/**
 * Table 4 rows that offset each other (15 Dec 2026): when Table 4 ties in total on value and every tax head,
 * the rows that still differ hold the same supply in different rows (typically the portal's original invoice
 * in 4B and its amendment in 4K−4L, while the books net it in 4B). They close together as "Reported in
 * another row" with one remark naming each row; null when Table 4 does not tie or fewer than two rows differ.
 */
export function table4Offsets(
  rows: Array<{ key: string; table: string; diff: { t: number; i: number; c: number; s: number; x: number } }>,
  total: { t: number; i: number; c: number; s: number; x: number },
  tolerance: number,
  /** Rows closed by a reason of their own, left out of `rows` and `total` (31 Dec 2026, docs §66). */
  leftOut: string[] = [],
): { keys: string[]; text: string } | null {
  const tol = tolerance + 1e-9;
  if (Math.abs(total.t) > tol || HEADS.some((h) => Math.abs(total[h]) > tol)) return null;
  const off = rows.filter((r) => Math.abs(r.diff.t) > tol || HEADS.some((h) => Math.abs(r.diff[h]) > tol));
  if (off.length < 2) return null;
  const amd = off.some((r) => r.key === 'amd');
  const parts = off.map((r) => {
    const tax = HEADS.filter((h) => Math.abs(r.diff[h]) > tol).map((h) => `${HEAD_NAME[h]} ${f2(r.diff[h])}`);
    return `${r.table} ${f2(r.diff.t)}${tax.length ? ` (${tax.join(', ')})` : ''}`;
  });
  const why = amd
    ? 'The portal shows the original invoice in its own row and the amendment made through GSTR-1 in 4K−4L, while the books carry the amended figure in one row.'
    : 'The portal shows this supply in a different row of Table 4 than the books.';
  return {
    keys: off.map((r) => `out.${r.key}`),
    text: `Reported in another row. ${why} Differences, books less GSTR-9: ${parts.join('; ')}. ${leftOut.length ? `Leaving out ${leftOut.join(', ')}, closed by ${leftOut.length > 1 ? 'reasons' : 'a reason'} of ${leftOut.length > 1 ? 'their' : 'its'} own, these rows tie on value and every tax head, so no tax is due on them.` : 'Table 4 ties in total on value and every tax head, so no tax is due.'}`,
  };
}

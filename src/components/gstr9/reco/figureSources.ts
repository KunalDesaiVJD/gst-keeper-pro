// Where every figure of the ITC table comes from (Kunal, 31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §64).
//
// A figure with one source opens that source. A figure worked out from several opens its calculation: the parts, each
// with its own amount and its own way to its source, adding up to the figure. It only reads the workings: no figure is
// made here, and a calculation that does not add up says so on a line of its own instead of hiding it.
// Pure: shared by the desktop pop-up and the phone, and checked by scripts/verify-gstr9-itc-figures.mjs.

import { lastYearLabel } from '@/lib/gstr9/lastYearItc';
import type { Workings } from '@/lib/gstr9/engine';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import type { ItcCase } from '@/lib/gstr9/itcCase';
import { itcPlain, type ItcPlainKey } from '@/lib/gstr9/itcPlain';
import { FY_MONTHS, type AnnualReturnDocs, type MonthKey, type Tax } from '@/lib/gstr9/types';
import { portal3b } from '../figure/targetsData';
import { diffTarget, itcNextYear, payableComponent, payablesRegister } from '../figure/targetsFinish';
import {
  dutiesLye, dutiesSuspended, itc6A1, itcTable7Tab, itcWorkingRow, portal3bMonth, portal3bTotal, portalItc, rcmEligible, salesCgSold,
} from '../figure/targetsReco';
import { itcBuilderReversal, itcEntry6, itcT7, itcT7Extra, type T7EntryRow } from '../gstr9form/sourceTargets';

export type FigHead = 'i' | 'c' | 's' | 'x';
export const FIG_HEADS: FigHead[] = ['i', 'c', 's', 'x'];
type Go = (h: FigHead) => FigTarget | undefined;

export interface FigurePart {
  label: string;
  /** Added or taken off. */
  sign: 1 | -1;
  value: Tax;
  /** Its own source. */
  to?: Go;
  /** Another figure of the table, with a calculation or a source of its own. */
  open?: string;
}
export interface ItcFigure {
  id: string;
  title: string;
  value: Tax;
  /** One source: the figure opens it. */
  to?: Go;
  /** Several: the figure opens this. */
  calc?: { says: string; parts: FigurePart[]; see?: FigTarget[] };
}

const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const map = (f: (h: FigHead) => number): Tax => ({ i: r2(f('i')), c: r2(f('c')), s: r2(f('s')), x: r2(f('x')) });
const holds = (t: Tax) => FIG_HEADS.some((h) => Math.abs(t[h]) > 0.004);
const minus = (a: Tax, b: Tax) => map((h) => a[h] - b[h]);
/** What the parts come to. */
export const sumParts = (parts: FigurePart[]): Tax => map((h) => parts.reduce((a, p) => a + p.sign * p.value[h], 0));
const same = (a: Tax, b: Tax) => FIG_HEADS.every((h) => Math.abs(a[h] - b[h]) < 0.015);

const INPUT_GRID = 'Input tax credit by month';
/** A cell of Duties & Taxes › Input: a month, or the year's total. */
const duties = (row: MonthKey | 'footer:total', col: string, label: string): Go => (h) => ({
  step: 'duties', tab: { dutiestab: 'input' }, table: INPUT_GRID, row, col: `${col}.${h}`, label: `Duties & Taxes › ${label}`,
});
const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
export const isMonth = (m: string): m is MonthKey => FY_MONTHS.includes(m as MonthKey);
export const monthName = (m: string): string => MONTHS[FY_MONTHS.indexOf(m as MonthKey)] ?? m;
const T7_ENTRY: Record<string, T7EntryRow> = { A: 'r37', A1: 'r37A', A2: 'r38', B: 'r39', C: 'r42', D: 'r43', E: 's17_5', F: 'tran1', G: 'tran2' };

/** The line whose reason says what happens to the difference: ITC reco's own, else the year's on Duties & Taxes. */
const reasonAt = (w: Workings): FigTarget | undefined => {
  const at = (key: string) => w.diffs.find((d) => d.key === key && (d.justification?.disposition || d.justification?.split));
  if (at('itc.books')) return { ...itcWorkingRow('res'), label: 'The reason, on ITC reco' };
  if (at('dti.year')) {
    return { step: 'duties', tab: { dutiestab: 'input' }, table: INPUT_GRID, row: w.dti.yearOnTotal ? 'footer:total' : 'footer:year', label: 'The reason, on Duties & Taxes' };
  }
  return undefined;
};

export function itcFigures({ docs, workings: w, itcCase: c }: { docs: AnnualReturnDocs; workings: Workings; itcCase: Pick<ItcCase, 'rows'> }): Map<string, ItcFigure> {
  const I = w.itc;
  const g9 = w.g9;
  const p = itcPlain(w);
  const out = new Map<string, ItcFigure>();
  const rows = new Map(c.rows.map((r) => [r.id, r]));
  const valueOf = (id: string): Tax => rows.get(id)?.value ?? { i: 0, c: 0, s: 0, x: 0 };

  /** A figure from its parts: one plain part is its source, several are a calculation. */
  const put = (id: string, title: string, value: Tax, says: string, all: FigurePart[], see?: Array<FigTarget | undefined>) => {
    const parts = all.map((x) => ({ ...x, value: map((h) => x.value[h]) })).filter((x) => holds(x.value));
    const rest = minus(value, sumParts(parts));
    if (!same(rest, { i: 0, c: 0, s: 0, x: 0 })) parts.push({ label: FIG_HEADS.every((h) => Math.abs(rest[h]) <= 1) ? 'Rounding' : 'Other items of the working', sign: 1, value: rest, to: (h) => itcWorkingRow('res', h) });
    const seen = (see ?? []).filter((x): x is FigTarget => !!x);
    if (parts.length === 1 && parts[0].sign === 1 && !seen.length) {
      const only = parts[0];
      const inner = only.open ? out.get(only.open) : undefined;
      if (only.to) { out.set(id, { id, title, value, to: only.to }); return; }
      if (inner) { out.set(id, { ...inner, id, title, value }); return; }
    }
    out.set(id, { id, title, value, calc: { says, parts, ...(seen.length ? { see: seen } : {}) } });
  };
  const link = (id: string, title: string, value: Tax, to: Go) => out.set(id, { id, title, value, to });
  /** Tries a calculation; false when it does not come to the figure. */
  const fits = (value: Tax, parts: FigurePart[]) => same(sumParts(parts), value);
  const T = (id: string) => rows.get(id)?.label ?? id;
  const has = (id: string) => rows.has(id);

  // ---- The books
  const t = w.dti.totals;
  const booksParts: FigurePart[] = [
    { label: 'ITC on purchases', sign: 1, value: t.purchase, to: duties('footer:total', 'purchase', 'Purchase') },
    { label: 'Less: ITC on debit notes', sign: -1, value: t.dn, to: duties('footer:total', 'debitNote', 'Debit note') },
    { label: 'Less: ITC suspended (reversed for now)', sign: -1, value: t.sr, to: duties('footer:total', 'suspRev', 'Suspended ITC reversed') },
    { label: 'Less: reversed, supplier unpaid for 180 days', sign: -1, value: t.sr180, to: duties('footer:total', 'suspRev180', 'Reversed, 180 days') },
    { label: 'Suspended ITC taken again', sign: 1, value: t.rc, to: duties('footer:total', 'suspReclaim', 'Suspended ITC reclaimed') },
    { label: 'Taken again, supplier paid after 180 days', sign: 1, value: t.rc180, to: duties('footer:total', 'suspReclaim180', 'Reclaimed, 180 days') },
    { label: 'ITC on reverse charge (RCM)', sign: 1, value: w.dti.rcmBooks, to: (h) => rcmEligible(h) },
  ];
  const booksSay = 'Purchases of all twelve months, less what was returned or reversed, plus what was taken again.';
  if (has('bookLedger')) put('bookLedger', T('bookLedger'), valueOf('bookLedger'), booksSay, booksParts);
  if (has('carpet') && w.ctx.noItcBuilder) {
    put('carpet', T('carpet'), valueOf('carpet'), 'A builder on the no-ITC scheme keeps no ITC, so all of the books’ ITC is reversed.', [
      { label: 'ITC in our books', sign: 1, value: I.asPerBookLedger, open: 'bookLedger' },
      { label: 'Less: last year’s ITC', sign: -1, value: I.prevFyInBooks, open: 'prevBooks' },
      { label: 'Less: capital goods sold', sign: -1, value: I.cgNotInBooks, open: 'cgBooks' },
    ], [{ ...itcWorkingRow('carpetBooks'), label: 'Full working' }]);
  } else if (has('carpet')) {
    // The months' reversal, last year's share of it, and the RCM share: what no month or year row holds is the RCM one.
    const months = map((h) => FY_MONTHS.reduce((a, m) => a + w.dti.months[m].carpet[h], 0));
    put('carpet', T('carpet'), valueOf('carpet'), 'ITC on the residential area is not allowed, so it comes off the books before they are compared.', [
      { label: 'Reversal of the twelve months', sign: 1, value: months, to: duties('footer:total', 'resRev', 'Residential-area reversal') },
      { label: 'Reversal on last year’s ITC and on reverse charge', sign: 1, value: minus(I.carpetInBooks, months), to: () => itcBuilderReversal },
    ]);
  }
  const buRows: Go = () => ({ step: 'duties', tab: { dutiestab: 'input' }, label: 'Duties & Taxes › Input › BU reversal' });
  const last6A1: Go = (h) => (docs.gstr9.t6A1 != null ? itc6A1(h) : dutiesLye(h));
  if (has('prevBooks')) {
    const v = valueOf('prevBooks');
    put('prevBooks', T('prevBooks'), v, 'Last year’s ITC that this year’s books also hold. It is not this year’s ITC, so it comes off before the two are compared.', [
      { label: 'Last year’s ITC claimed this year (Table 6A1)', sign: 1, value: g9.t6A1Own, to: last6A1 },
      { label: 'Less: the part this year’s books do not hold', sign: -1, value: minus(g9.t6A1Own, v), to: (h) => duties('footer:total', 'diff', 'Books less GSTR-3B')(h) },
    ]);
  }
  if (has('cgBooks')) link('cgBooks', T('cgBooks'), valueOf('cgBooks'), () => salesCgSold);
  if (has('bookLedger')) {
    put('books', T('books'), valueOf('books'), 'ITC in the books, down to what belongs to this year.', [
      { label: 'ITC in our books', sign: 1, value: I.asPerBookLedger, open: 'bookLedger' },
      { label: w.ctx.noItcBuilder ? 'Less: reversed in full, no-ITC scheme' : 'Less: residential area', sign: -1, value: I.carpetInBooks, open: 'carpet' },
      { label: 'Less: this year’s ITC reversed at BU', sign: -1, value: I.buInBooks, open: 'buBooks' },
      { label: 'Less: Rule 42 / 43 reversal in Table 7', sign: -1, value: I.r42InBooks, open: 'r42Books' },
      { label: 'Less: last year’s ITC', sign: -1, value: I.prevFyInBooks, open: 'prevBooks' },
      { label: 'Less: capital goods sold', sign: -1, value: I.cgNotInBooks, open: 'cgBooks' },
    ]);
  } else put('books', T('books'), valueOf('books'), booksSay, booksParts);

  // ---- The GSTR-3B
  const claimed6A = map((h) => g9.t6.A[h]);
  const g3b = (id: string) => {
    if (g9.t6ASource === 'gstr9') link(id, T(id), claimed6A, (h) => portalItc('t6A', h));
    else if (g9.t6ASource === 'monthly_3b') {
      put(id, T(id), claimed6A, 'Table 4A of each GSTR-3B of the year, added up.', FY_MONTHS.map((m) => ({
        label: monthName(m), sign: 1 as const, value: docs.portal.months[m].itc4aTotal, to: (h: FigHead) => portal3bMonth(m, 'itc4aTotal', h),
      })), [{ ...portal3bTotal('itc4aTotal', 'i'), label: 'All months, on Portal data' }]);
    } else link(id, T(id), claimed6A, (h) => portal3bTotal('itc4aTotal', h));
  };
  if (has('g3b')) g3b('g3b');
  if (has('r42Books')) link('r42Books', T('r42Books'), valueOf('r42Books'), () => ({ step: 'itc', tab: { itctab: 'rule42' }, label: 'ITC reco › Rule 42/43' }));
  if (has('buBooks')) link('buBooks', T('buBooks'), valueOf('buBooks'), buRows);
  if (has('buEarlier')) link('buEarlier', T('buEarlier'), valueOf('buEarlier'), buRows);
  if (has('lastYear')) link('lastYear', T('lastYear'), valueOf('lastYear'), last6A1);

  // ---- Table 7, row by row
  const suspended = map((h) => w.dti.reversals[h]);
  const bu4B1 = map((h) => (w.bu ? w.bu.earlier[h] - w.bu.earlier4A5[h] : 0));
  const r42Tab: Go = () => ({ step: 'itc', tab: { itctab: 'rule42' }, label: 'ITC reco › Rule 42/43' });
  const table7: FigurePart[] = [];
  (Object.keys(T7_ENTRY) as Array<keyof typeof g9.t7>).forEach((k) => {
    const value = map((h) => g9.t7[k][h]);
    if (!holds(value)) return;
    const id = `t7.${k}`;
    const title = rows.get(id)?.label ?? `Table 7${k}`;
    if (k === 'E' && docs.gstr9.t7.s17_5 == null) {
      put(id, title, value, 'What the GSTR-3Bs reversed in Table 4(B)(1), less the part shown on its own rows of Table 7.', [
        { label: 'Reversed in the GSTR-3Bs, Table 4(B)(1)', sign: 1, value: g9.t7EAsFiled, to: (h) => portal3bTotal('itc4b1', h) },
        { label: 'Less: earlier years’ ITC reversed at BU, not in Table 7', sign: -1, value: bu4B1, to: buRows },
        { label: 'Less: shown under Rules 38, 42 and 43', sign: -1, value: minus(minus(g9.t7EAsFiled, bu4B1), value), to: () => itcTable7Tab },
      ]);
    } else if (k === 'A' && holds(I.rows.rule37)) {
      put(id, title, value, 'ITC reversed because the supplier was not paid within 180 days.', [
        { label: 'Reversed in the books, 180 days', sign: 1, value: w.dti.totals.sr180, to: (h) => dutiesSuspended('rev180', h) },
        { label: 'Less: already left out of Table 4A', sign: -1, value: minus(w.dti.totals.sr180, I.rows.rule37), to: () => itcTable7Tab },
        { label: 'Typed in Table 7', sign: 1, value: minus(value, I.rows.rule37), to: (h) => itcT7('r37', h) },
      ]);
    } else if ((k === 'C' || k === 'D') && (w.carpet || w.r42.enabled || (k === 'C' ? w.r42 : w.r43).typedFinal)) link(id, title, value, r42Tab);
    else link(id, title, value, (h) => itcT7(T7_ENTRY[k], h));
    table7.push({ label: title, sign: 1, value, open: id });
  });
  g9.t7H.filter((r) => holds(r.tax)).forEach((r, n) => {
    const id = `t7.H${n + 1}`;
    const title = rows.get(id)?.label ?? `7H ${r.description}`;
    if (r.id === 'h1') {
      put(id, title, r.tax, 'ITC the books suspended or reversed, less what the GSTR-3B had already left out.', [
        { label: 'Suspended ITC reversed in the books', sign: 1, value: I.rows.on ? map((h) => w.dti.totals.sr[h]) : suspended, to: (h) => dutiesSuspended('rev', h) },
        { label: 'Less: already left out of Table 4A', sign: -1, value: I.rows.on ? minus(map((h) => w.dti.totals.sr[h]), r.tax) : I.insideAOut, to: () => itcTable7Tab },
      ]);
    } else link(id, title, r.tax, r.id === 'cg186' ? () => salesCgSold : (h) => itcT7Extra(r.id, h));
    table7.push({ label: title, sign: 1, value: map((h) => r.tax[h]), open: id });
  });
  if (has('t7.rest')) link('t7.rest', T('t7.rest'), valueOf('t7.rest'), () => itcTable7Tab);
  const reversedSay = 'Every reversal of the year, as Table 7 of GSTR-9 shows it.';
  if (has('reversed')) put('reversed', T('reversed'), valueOf('reversed'), reversedSay, table7);
  if (has('t7.I')) put('t7.I', T('t7.I'), valueOf('t7.I'), reversedSay, table7);
  if (has('otherItc')) {
    put('otherItc', T('otherItc'), valueOf('otherItc'), 'The small lines of Table 6 that no GSTR-3B carries.', [
      { label: 'Transition credit (6K)', sign: 1, value: g9.t6.K, to: itcEntry6('6K') },
      { label: 'Transition credit (6L)', sign: 1, value: g9.t6.L, to: itcEntry6('6L') },
      { label: 'Other ITC (6M)', sign: 1, value: g9.t6.M, to: itcEntry6('6M') },
      { label: 'Table 6 less the GSTR-3B (6J)', sign: 1, value: g9.t6.J, to: (h) => itcWorkingRow('6J', h) },
    ]);
  }
  if (has('g3b') || has('lastYear') || has('reversed') || has('otherItc')) {
    put('claimed', T('claimed'), valueOf('claimed'), 'What the GSTR-3Bs claimed, down to what belongs to this year. This is Table 7J of GSTR-9.', [
      { label: 'ITC claimed in GSTR-3B', sign: 1, value: claimed6A, open: 'g3b' },
      { label: lastYearLabel(g9.t6A1Own), sign: -1, value: g9.t6A1Own, open: 'lastYear' },
      { label: 'Add: earlier years’ ITC reversed at BU', sign: 1, value: valueOf('buEarlier'), open: 'buEarlier' },
      { label: 'Less: ITC reversed', sign: -1, value: g9.t7I, open: 'reversed' },
      { label: 'Other ITC', sign: 1, value: valueOf('otherItc'), open: 'otherItc' },
    ]);
  } else g3b('claimed');

  // ---- The difference, and what happens to it
  const only = (v: Tax, on: (h: FigHead) => boolean) => map((h) => (on(h) ? v[h] : 0));
  const diffOf = (id: 'more' | 'less', side: 1 | -1) => {
    if (!has(id)) return;
    const v = valueOf(id);
    const on = (h: FigHead) => Math.abs(v[h]) > 0.004;
    const claimed: FigurePart = { label: side === 1 ? 'This year’s ITC claimed' : 'Less: this year’s ITC claimed', sign: side, value: only(I.total7J, on), open: 'claimed' };
    const books: FigurePart = { label: side === 1 ? 'Less: this year’s ITC as per books' : 'This year’s ITC as per books', sign: side === 1 ? -1 : 1, value: only(I.asPerBook, on), open: 'books' };
    put(id, T(id), v, side === 1 ? 'The GSTR-3Bs claimed more than the books support.' : 'The books hold more ITC than the GSTR-3Bs claimed.', side === 1 ? [claimed, books] : [books, claimed]);
  };
  diffOf('more', 1);
  diffOf('less', -1);

  const SAYS: Partial<Record<ItcPlainKey, string>> = {
    next: 'The part of the difference that next year’s GSTR-3B claims, as the reason says.',
    lapsed: 'The part of the difference that will not be claimed, as the reason says.',
    reversedNext: 'The part of the difference that next year’s GSTR-3B reverses, as the reason says.',
    drc03: 'The part of the difference that is paid back by DRC-03, as the reason says.',
    open: 'The part of the difference that no reason explains yet.',
    rounding: 'What is left after the reasons: paise, or the books in paise against GSTR-3Bs in whole rupees.',
  };
  /** Whether a row adds to the claim over the books, or takes from it. */
  const SIDE: Partial<Record<ItcPlainKey, 1 | -1>> = { drc03: 1, reversedNext: 1, rounding: 1, next: -1, lapsed: -1 };
  const outcome = p.outcome.map((r) => ({ key: r.key, label: r.label, value: r.value }));
  outcome.forEach((r) => {
    const v = r.value;
    const at = FIG_HEADS.filter((h) => Math.abs(v[h]) > 0.004);
    // "Not explained" is an amount without a side; it is the side its head is on.
    const mine = (h: FigHead) => SIDE[r.key] ?? (I.residual[h] < 0 ? -1 : 1);
    const parts: FigurePart[] = [];
    const add = (label: string, open: string, signed: (h: FigHead) => number) => {
      // One line for the heads it adds to, another for those it takes from.
      ([1, -1] as const).forEach((sign) => {
        const value = map((h) => (at.includes(h) && signed(h) * sign > 0.004 ? Math.abs(signed(h)) : 0));
        if (holds(value)) parts.push({ label: sign === 1 ? label : `Less: ${label.charAt(0).toLowerCase()}${label.slice(1)}`, sign, value, open });
      });
    };
    add('Claimed more than the books', 'more', (h) => (I.residual[h] > 0 ? mine(h) * I.residual[h] : 0));
    add('Claimed less than the books', 'less', (h) => (I.residual[h] < 0 ? mine(h) * I.residual[h] : 0));
    outcome.filter((o) => o.key !== r.key).forEach((o) => add(o.label, o.key, (h) => -mine(h) * (SIDE[o.key] ?? (I.residual[h] < 0 ? -1 : 1)) * o.value[h]));
    const see = r.key === 'open' ? [diffTarget({ key: 'itc.books', step: 'itc' })].map((x) => ({ ...x, label: 'Give the reason' }))
      : [reasonAt(w),
        r.key === 'next' ? { ...itcNextYear('t13'), label: 'Table 13' } : undefined,
        r.key === 'reversedNext' ? { ...itcNextYear('t12'), label: 'Table 12' } : undefined,
        r.key === 'drc03' ? { ...payablesRegister, label: 'DRC-03 on Payables' } : undefined];
    put(r.key, T(r.key), v, SAYS[r.key] ?? '', parts, see);
  });

  // ---- Months
  const g9Months = c.rows.filter((r) => /^m\.(?!net)/.test(r.id));
  g9Months.forEach((r) => {
    const m = r.id.slice(2);
    if (!isMonth(m)) {
      // The last year effect, reverse charge, or months without a GSTR-3B: one line of its own on Duties & Taxes.
      link(r.id, r.label, r.value, () => ({ ...diffTarget({ key: `dti.${m}`, step: 'duties' }), label: 'Duties & Taxes › Input' }));
      return;
    }
    const per3b = map((h) => w.dti.months[m].asPer3B[h]);
    const books = minus(per3b, r.value);
    const own = same(books, map((h) => w.dti.months[m].after[h]));
    const mm = w.dti.months[m];
    if (own) {
      put(`mb.${m}`, `Books of ${monthName(m)}`, books, 'The month’s own entries on Duties & Taxes.', [
        { label: 'ITC on purchases', sign: 1, value: mm.purchase, to: duties(m, 'purchase', 'Purchase') },
        { label: 'Less: ITC on debit notes', sign: -1, value: mm.dn, to: duties(m, 'debitNote', 'Debit note') },
        { label: 'Less: suspended ITC, net', sign: -1, value: mm.suspNet, to: duties(m, 'susp', 'Suspended ITC') },
        { label: 'Less: residential area', sign: -1, value: mm.carpet, to: duties(m, 'resRev', 'Residential-area reversal') },
      ]);
    } else {
      const k = FY_MONTHS.indexOf(m);
      put(`mb.${m}`, `Books of the quarter to ${monthName(m)}`, books, 'The GSTR-3B is quarterly, so the three months are taken together.', FY_MONTHS.slice(Math.max(0, k - 2), k + 1).map((q) => ({
        label: monthName(q), sign: 1 as const, value: w.dti.months[q].after, to: duties(q, 'net', 'Books'),
      })));
    }
    put(r.id, `${r.label}: GSTR-3B less books`, r.value, `What the GSTR-3B of ${monthName(m)} claimed, less what the books hold. A minus means the GSTR-3B claimed less.`, [
      { label: `GSTR-3B of ${monthName(m)}`, sign: 1, value: minus(per3b, map((h) => mm.bu[h])), to: (h) => portal3b('itcExclRcm', m, h) },
      { label: 'Add: reversed at BU', sign: 1, value: map((h) => mm.bu[h]), to: buRows },
      { label: own ? `Less: books of ${monthName(m)}` : 'Less: books of the quarter', sign: -1, value: books, open: `mb.${m}` },
    ]);
  });
  if (has('m.net')) put('m.net', T('m.net'), valueOf('m.net'), 'The months above, added up.', g9Months.map((r) => ({ label: r.label, sign: 1 as const, value: r.value, open: r.id })));

  // ---- Payables
  const pay = w.payables.input;
  const parts = pay.components.filter((x) => holds(x.value)).map((x): FigurePart => {
    const id = `p.${x.key}`;
    const title = rows.get(id)?.label ?? x.label;
    const value = map((h) => x.value[h]);
    const to: Go = (h) => payableComponent('input', x.key, h) ?? { step: 'payables', label: 'Payables' };
    const from: FigurePart[] = x.key === 'excessItc' && docs.annexures.a3ExcessItc == null ? [
      { label: 'Claimed more than the books', sign: 1, value: only(I.residual, (h) => I.residual[h] > 0), open: 'more' },
      { label: 'Less: reversed next year (Table 12)', sign: -1, value: map((h) => g9.t12[h]), to: (h) => itcNextYear('t12', h) },
    ] : [];
    if (from.length && has('more') && holds(from[1].value) && fits(value, from)) put(id, title, value, 'Excess ITC not reversed next year has to be paid back.', from, [{ step: 'annexures', label: 'Annexure-3 row 3', ...payableComponent('input', 'excessItc') }]);
    else if (x.key === 'carpet') link(id, title, value, r42Tab);
    else link(id, title, value, to);
    return { label: title, sign: 1, value, open: id };
  });
  if (has('p.payable')) put('p.payable', T('p.payable'), valueOf('p.payable'), 'Every line the client pays back on ITC.', parts);
  if (has('p.setoff')) link('p.setoff', T('p.setoff'), valueOf('p.setoff'), () => payablesRegister);
  if (has('p.balance')) {
    const over = map((h) => pay.balance[h] - (pay.payable[h] - pay.setOff[h]));
    put('p.balance', T('p.balance'), valueOf('p.balance'), 'What is due, less what is paid and recorded.', [
      { label: 'To be paid', sign: 1, value: pay.payable, open: 'p.payable' },
      { label: 'Less: paid and recorded on Payables', sign: -1, value: pay.setOff, open: 'p.setoff' },
      { label: 'Paid over what is due (not carried here)', sign: 1, value: over, open: 'p.setoff' },
    ]);
  }

  // ---- Amounts named in the sentences only
  if (p.payablesGap) {
    const reason = outcome.find((o) => o.key === 'drc03')?.value ?? { i: 0, c: 0, s: 0, x: 0 };
    put('x.gap', 'Payables less the reason', p.payablesGap, 'What Payables carries for this ITC, less the DRC-03 the reason names.', [
      { label: 'Carried on Payables', sign: 1, value: map((h) => p.payablesGap![h] + (p.payablesGap![h] ? reason[h] : 0)), to: (h) => payableComponent('input', 'excessItc', h) },
      { label: 'Less: DRC-03 as the reason says', sign: -1, value: only(reason, (h) => !!p.payablesGap![h]), open: 'drc03' },
    ]);
  }
  if (holds(map((h) => g9.t13[h]))) link('x.t13', 'Table 13', map((h) => g9.t13[h]), (h) => itcNextYear('t13', h));
  if (holds(map((h) => g9.t12[h]))) link('x.t12', 'Table 12', map((h) => g9.t12[h]), (h) => itcNextYear('t12', h));
  w.diffs.filter((d) => /^(itc\.|dti\.|purchases\.dt$)/.test(d.key) && !d.informational).forEach((d) => {
    link(`d.${d.key}`, d.label, map((h) => Math.abs(d.diff[h])), () => (d.key === 'dti.year' && w.dti.yearOnTotal
      ? { ...diffTarget(d), table: INPUT_GRID, row: 'footer:total' } : diffTarget(d)));
  });
  return out;
}

/** An amount in a sentence: a comma or paise, so a year, a table or a rule is never taken for one. */
const AMOUNT = /(?:₹\s?)?(?:\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{2})(?![\d,]*\d)/g;
const RANK = ['drc03', 'next', 'lapsed', 'reversedNext', 'open', 'more', 'less', 'books', 'claimed', 'lastYear', 'reversed', 'prevBooks', 'bookLedger', 'g3b', 'otherItc', 'carpet', 'cgBooks', 'x.gap'];
export interface AmountAt { id: string; head: FigHead }

/** Which figure an amount named in a sentence is: `first` (the remark's own line) before the table's rows. */
export function amountFinder(figures: Map<string, ItcFigure>, first: string[] = []): (n: number) => AmountAt | null {
  const at = new Map<number, AmountAt>();
  const all = [...figures.keys()];
  const order = [...first, ...RANK, ...all.filter((id) => !RANK.includes(id) && !id.startsWith('d.')), ...all.filter((id) => id.startsWith('d.'))];
  order.forEach((id) => {
    const f = figures.get(id);
    if (f) FIG_HEADS.forEach((h) => { const k = Math.round(Math.abs(f.value[h]) * 100); if (k > 100 && !at.has(k)) at.set(k, { id, head: h }); });
  });
  return (n) => at.get(Math.round(n * 100)) ?? null;
}

/** The sentence in pieces, each amount the table holds marked with its figure. */
export function splitAmounts(text: string, find: (n: number) => AmountAt | null): Array<{ text: string; at?: AmountAt }> {
  const out: Array<{ text: string; at?: AmountAt }> = [];
  let from = 0;
  for (const m of text.matchAll(AMOUNT)) {
    const at = find(Number(m[0].replace(/[₹,\s]/g, '')));
    if (!at) continue;
    if (m.index! > from) out.push({ text: text.slice(from, m.index) });
    out.push({ text: m[0], at });
    from = m.index! + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

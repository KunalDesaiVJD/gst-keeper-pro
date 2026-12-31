// Rule 42 of the CGST Rules — common credit on inputs and input services used
// partly for exempt supplies (s.17(2)/(3)), as the Annual Return working
// computes it. Pure: computeWorkings() prepares the inputs and reads the result
// into GSTR-9 Table 7C, Payables and the review list. The positions are in
// docs/GSTR9_9C_WORKINGS.md §6 ("Rule 42 working") and the plan in the
// Rule 42/43 roadmap doc.
//
// Per tax period (a month, or a quarter for a QRMP client), per head:
//
//   C1 = T − (T1 + T2 + T3)      T  = input tax on inputs and input services credited
//   C2 = C1 − T4                 T1 = non-business only, T2 = exempt only,
//   D1 = E ÷ F × C2              T3 = blocked u/s 17(5), T4 = taxable only (zero rated included)
//   D2 = 5% × C2 (only when common credit is also used for non-business purposes)
//
// The annual final is the same chain on the year's T to T4 with the year's
// E ÷ F (rule 42(2)). Final over provisional is reversed by the September
// return after the year, with interest u/s 50(1) from 1 April of the next
// year; provisional over final is taken back as credit in the same window.
// A period with no turnover takes E ÷ F from the last period that had one.
//
// T is the credit credited to the ledger in the month (rule 42(1)(a), (d)):
// the GSTR-3B 4A total as filed (imports, RCM 4A(2)/4A(3), ISD and all other
// ITC, reclaims of earlier 4B(2) reversals included in 4A(5); never the app's
// own GSTR-3B, docs/GSTR9_9C_WORKINGS.md §5) less the month's 4B(2) reversals
// (Rules 37 / 37A, s.16(2): off the ledger until reclaimed, so not apportioned
// twice), less the capital goods credit inside it, which is Rule 43's. Untyped
// T3 is the month's 4B(1) left after the Rule 42 / 43 and builder reversals
// (s.17(5) credit is reversed there, Circular 170/02/2022), else the tags.
// A working locked before 11 Dec 2026 keeps the 4A total base (r42BaseRule.ts). T1 to T4 and that capital goods credit come from the
// Purchases and RCM tags for the year, spread over the months by their share
// of T, unless typed for a month.

import { FY_MONTHS } from './types';
import { interestLine, resolveInterestTo, hasTax, type InterestLine } from './interest50';
import { lateReversalInterest, shareOfYear } from './lateReversal';
import { typedReversal } from './reversalOverride';
import type { MonthKey, PortalTurnover, Rule42Doc, Rule42Month, Tax, TaxIn } from './types';

// ─── Small arithmetic (local: engine.ts imports this module) ────────────────

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const n0 = (v: unknown) => { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : 0; };
const T = (i = 0, c = 0, s = 0, x = 0): Tax => ({ i, c, s, x });
const HEADS = ['i', 'c', 's', 'x'] as const;
type Head = (typeof HEADS)[number];
const map = (a: Tax, f: (v: number, h: Head) => number): Tax => T(f(a.i, 'i'), f(a.c, 'c'), f(a.s, 's'), f(a.x, 'x'));
const add = (...xs: Tax[]): Tax => xs.reduce((a, b) => T(a.i + b.i, a.c + b.c, a.s + b.s, a.x + b.x), T());
const sub = (a: Tax, ...bs: Tax[]): Tax => bs.reduce((p, b) => T(p.i - b.i, p.c - b.c, p.s - b.s, p.x - b.x), a);
const scale = (a: Tax, k: number): Tax => map(a, (v) => v * k);
const pos = (a: Tax): Tax => map(a, (v) => Math.max(v, 0));
const round = (a: Tax): Tax => map(a, r2);
const total = (a: Tax) => a.i + a.c + a.s + a.x;
/** A typed cell: SGST null mirrors CGST (the workings' SGST lock). */
const tin = (t: Partial<TaxIn> | null | undefined): Tax => {
  if (!t) return T();
  const c = n0(t.c);
  return T(n0(t.i), c, t.s === null || t.s === undefined ? c : n0(t.s), n0(t.x));
};

export { INTEREST_RATE_50 } from './interest50';
export const D2_RATE = 0.05;
const QUARTERS: MonthKey[][] = [['apr', 'may', 'jun'], ['jul', 'aug', 'sep'], ['oct', 'nov', 'dec'], ['jan', 'feb', 'mar']];
const MONTH_NAME: Record<MonthKey, string> = {
  apr: 'Apr', may: 'May', jun: 'Jun', jul: 'Jul', aug: 'Aug', sep: 'Sep', oct: 'Oct', nov: 'Nov', dec: 'Dec', jan: 'Jan', feb: 'Feb', mar: 'Mar',
};

/** The tagged keys spread over the months. */
export type R42Tag = 't1' | 't2' | 't3' | 't4' | 'cg';
export const R42_TAGS: R42Tag[] = ['t1', 't2', 't3', 't4', 'cg'];

// ─── Dates ──────────────────────────────────────────────────────────────────

const fyStart = (fy: string) => Number(fy.slice(0, 4));
/** MM/YYYY of a month of the FY. */
export const periodOf = (fy: string, m: MonthKey): string => {
  const k = FY_MONTHS.indexOf(m);
  const month = ((k + 3) % 12) + 1;
  return `${String(month).padStart(2, '0')}/${k < 9 ? fyStart(fy) : fyStart(fy) + 1}`;
};
/** The latest GSTR-3B the true-up may go into: September after the FY (rule 42(2)). */
export const latestTrueUpPeriod = (fy: string) => `09/${fyStart(fy) + 1}`;
const periodKey = (p: string) => { const [m, y] = p.split('/').map(Number); return y * 100 + m; };
export const validPeriod = (p: string | null | undefined): p is string => !!p && /^(0[1-9]|1[0-2])\/\d{4}$/.test(p);
/** Due date (UTC ms) of a period's GSTR-3B: the 20th of the next month, the 22nd for a quarterly return. */
const dueOf = (period: string, quarterly: boolean): number => {
  const [m, y] = period.split('/').map(Number);
  return Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, quarterly ? 22 : 20);
};

// ─── Inputs and result ──────────────────────────────────────────────────────

export interface Rule42MonthInput {
  /** T before the capital goods credit is taken out: the as-filed GSTR-3B 4A total. */
  itc: Tax;
  /** The as-filed GSTR-3B 3.1 values, when the month was imported with them. */
  turnover: PortalTurnover | null;
  /** As-filed 4B(1) (Rules 38/42/43, s.17(5)): its part after Rule 42/43 and builder reversals is T3's default. */
  rev4B1?: Tax;
  /** As-filed 4B(2) (Rules 37/37A, s.16(2) and other reversals that may be reclaimed): taken off T. */
  rev4B2?: Tax;
  /** As-filed 4D(1) from July 2022: ITC reclaimed (already inside 4A(5)); shown for information. */
  reclaim4D1?: Tax;
  /** The day the month's GSTR-3B was filed (ISO), when known: a late reversal carries interest to it. */
  filedOn?: string | null;
}

export interface Rule42Input {
  financialYear: string;
  quarterly: boolean;
  doc: Rule42Doc;
  months: Record<MonthKey, Rule42MonthInput>;
  /** The year's credit tagged T1 to T4 on Purchases and RCM, and the capital goods credit (Purchases capital goods section). */
  tagged: Record<R42Tag, Tax>;
  /**
   * Carpet-area builders (builderCarpet.ts): the capital goods credit that Rule 43 takes, in the month it was
   * credited. Given, it replaces the spread of `tagged.cg`; a typed month still wins.
   */
  cgByMonth?: Record<MonthKey, Tax>;
  /** E and F for the year from the Sales classification (Part A + Part B). */
  books: { e: number; f: number };
  /**
   * Working locked before 11 Dec 2026 (r42BaseRule.ts): T is the 4A total less capital goods only and
   * T3 comes from the tags alone. Absent/false = the net-credit base.
   */
  legacyBase?: boolean;
  /** Locked before the interest rule of lateReversal.ts: each short period runs to the interest date on its own. */
  lateLegacy?: boolean;
  /** The builder's Rule 42 + 43 reversal posted in this FY, inside 4B(1): kept out of T3's default. */
  builder4B1?: Tax;
  /** Interest u/s 50 up to this ISO date (interest50.ts); absent = the due date of the posting period's GSTR-3B. */
  interestTo?: string | null;
}

export type RatioSource = 'typed' | 'portal' | 'carried' | 'annual' | 'none';

export interface Rule42Period {
  key: string;
  label: string;
  months: MonthKey[];
  /** MM/YYYY of the GSTR-3B the period was filed in (the quarter's last month for QRMP). */
  period: string;
  itc: Tax;
  /** 4B(2) reversals of the period taken off T (nil on the legacy base). */
  rev4B2: Tax;
  /** 4D(1) reclaims of the period (inside 4A(5)); information only. */
  reclaim: Tax;
  /** 4A − 4B(2): the credit on the ledger before capital goods come out. */
  net: Tax;
  t: Tax;
  t1: Tax; t2: Tax; t3: Tax; t4: Tax; cg: Tax;
  /** Which of T1 to T4 / CG were typed for this period (else spread). */
  typed: Record<R42Tag, boolean>;
  /** Where T3 came from: typed, the 3B's 4B(1) residual, or the Purchases tags. */
  t3Source: 'typed' | '4b1' | 'tags';
  c1: Tax;
  c2: Tax;
  e: number | null;
  f: number | null;
  ratio: number;
  ratioSource: RatioSource;
  d1: Tax;
  d2: Tax;
  provisional: Tax;
  reversed: Tax;
  /** provisional − reversed: positive = reversed short. */
  short: Tax;
  notUtilised: boolean;
  interestDays: number;
  interest: Tax;
}

export interface Rule42Annual {
  itc: Tax; rev4B2: Tax; reclaim: Tax; net: Tax;
  t: Tax; t1: Tax; t2: Tax; t3: Tax; t4: Tax; cg: Tax;
  c1: Tax; c2: Tax;
  e: number; f: number; ratio: number; ratioSource: 'books' | 'periods' | 'none';
  d1: Tax; d2: Tax;
  final: Tax;
}

export interface Rule42Result {
  enabled: boolean;
  /** Exempt supplies and credit both exist in the year: the rule applies. */
  applies: boolean;
  periods: Rule42Period[];
  annual: Rule42Annual;
  provisional: Tax;
  reversed: Tax;
  /** The year's final reversal that counts: typed over (§72), else `annual.final`. */
  final: Tax;
  /** The final is typed over the computed one. */
  typedFinal: boolean;
  /** final − provisional, per head (positive = reverse more, negative = take back). */
  trueUp: Tax;
  /** final − reversed in the GSTR-3Bs: what is still to settle. */
  net: Tax;
  payable: Tax;
  recredit: Tax;
  postingPeriod: string;
  latestPeriod: string;
  postingLate: boolean;
  trueUpInterestDays: number;
  interestTrueUp: Tax;
  interestShort: Tax;
  interest: Tax;
  /** ISO date the interest runs to, and whether a person entered it. */
  interestTo: string;
  interestToEntered: boolean;
  /** The working behind `interest`, line by line. */
  interestLines: InterestLine[];
  /** What GSTR-9 7C takes: the override, else the final figure. */
  t7C: Tax;
  t7CSource: 'working' | 'override';
  /** Σ E and Σ F of the periods, against the books. */
  periodsE: number;
  periodsF: number;
  /** The working keeps the 4A total base (locked before 11 Dec 2026). */
  legacyBase: boolean;
  warnings: string[];
}

// ─── Spread of the year's tagged credit over the months ─────────────────────

/**
 * Months typed keep their figure; the rest of the year's tagged amount is
 * spread over the other months by their share of the month's credit, head by
 * head (evenly when those months have no credit on that head).
 */
export function spreadTagged(
  annual: Tax,
  typed: Partial<Record<MonthKey, Tax>>,
  weight: Record<MonthKey, Tax>,
): Record<MonthKey, Tax> {
  const out = {} as Record<MonthKey, Tax>;
  const open = FY_MONTHS.filter((m) => !typed[m]);
  const rest = sub(annual, ...FY_MONTHS.filter((m) => typed[m]).map((m) => typed[m] as Tax));
  FY_MONTHS.forEach((m) => { out[m] = typed[m] ?? T(); });
  HEADS.forEach((h) => {
    const left = rest[h];
    if (!open.length || Math.abs(left) < 0.005) return;
    const w = open.reduce((s, m) => s + Math.max(weight[m][h], 0), 0);
    open.forEach((m) => {
      out[m][h] = w > 0 ? (left * Math.max(weight[m][h], 0)) / w : left / open.length;
    });
  });
  FY_MONTHS.forEach((m) => { out[m] = round(out[m]); });
  return out;
}

// ─── The computation ────────────────────────────────────────────────────────

const chain = (t: Tax, t1: Tax, t2: Tax, t3: Tax, t4: Tax, ratio: number, d2On: boolean) => {
  const c1 = sub(t, t1, t2, t3);
  const c2 = pos(sub(c1, t4));
  const d1 = round(scale(c2, ratio));
  const d2 = d2On ? round(scale(c2, D2_RATE)) : T();
  return { c1: round(c1), c2: round(c2), d1, d2 };
};

// POSITION (the firm, Kunal 11 Dec 2026): no ITC is reversed on non-GST supplies, so 3.1(e) is in neither
// E nor F (a working locked before 11 Dec 2026 keeps it in both, as reviewed).
const monthE = (mm: Rule42Month, inp: Rule42MonthInput, legacy: boolean): number | null =>
  mm.e !== null && mm.e !== undefined ? n0(mm.e) : inp.turnover ? n0(inp.turnover.nilExempt) + (legacy ? n0(inp.turnover.nonGst) : 0) : null;
const monthF = (mm: Rule42Month, inp: Rule42MonthInput, legacy: boolean): number | null =>
  mm.f !== null && mm.f !== undefined
    ? n0(mm.f)
    : inp.turnover ? n0(inp.turnover.taxable) + n0(inp.turnover.zero) + n0(inp.turnover.nilExempt) + (legacy ? n0(inp.turnover.nonGst) : 0) : null;

export function computeRule42(input: Rule42Input): Rule42Result {
  const { doc, financialYear: fy, quarterly } = input;
  const warnings: string[] = [];
  const mm = (m: MonthKey): Rule42Month => doc.months?.[m] ?? ({} as Rule42Month);

  // T before CG for each month, and the year's tags spread.
  const itcM = Object.fromEntries(FY_MONTHS.map((m) => [m, round(input.months[m]?.itc ?? T())])) as Record<MonthKey, Tax>;
  const spread = Object.fromEntries(R42_TAGS.map((k) => {
    const typed: Partial<Record<MonthKey, Tax>> = {};
    FY_MONTHS.forEach((m) => { const v = mm(m)[k]; if (v) typed[m] = tin(v); });
    if (k === 'cg' && input.cgByMonth) {
      const dated = input.cgByMonth;
      return [k, { values: Object.fromEntries(FY_MONTHS.map((m) => [m, round(typed[m] ?? dated[m] ?? T())])), typed }];
    }
    return [k, { values: spreadTagged(input.tagged[k] ?? T(), typed, itcM), typed }];
  })) as Record<R42Tag, { values: Record<MonthKey, Tax>; typed: Partial<Record<MonthKey, Tax>> }>;

  const groups: MonthKey[][] = quarterly ? QUARTERS : FY_MONTHS.map((m) => [m]);
  const legacy = !!input.legacyBase;
  const rev2M = Object.fromEntries(FY_MONTHS.map((m) => [m, legacy ? T() : round(input.months[m]?.rev4B2 ?? T())])) as Record<MonthKey, Tax>;
  const reclaimM = Object.fromEntries(FY_MONTHS.map((m) => [m, round(input.months[m]?.reclaim4D1 ?? T())])) as Record<MonthKey, Tax>;
  // T3's default: the month's 4B(1) less the Rule 42 and 43 parts typed as reversed, the builder's reversal
  // (a year figure) taken off the months in proportion to what is left, never below nil.
  const resid0 = Object.fromEntries(FY_MONTHS.map((m) => [m,
    pos(sub(round(input.months[m]?.rev4B1 ?? T()), tin(mm(m).reversed), tin(mm(m).reversed43 ?? null)))])) as Record<MonthKey, Tax>;
  const resid4B1 = {} as Record<MonthKey, Tax>;
  {
    const b = pos(input.builder4B1 ?? T());
    const tot = add(...FY_MONTHS.map((m) => resid0[m]));
    FY_MONTHS.forEach((m) => {
      resid4B1[m] = legacy ? T() : round(map(resid0[m], (v, h) => (tot[h] > 0 ? Math.max(v - (b[h] * v) / tot[h], 0) : v)));
    });
  }

  // E ÷ F of the year, the fallback for a period with no data.
  const periodsE0 = groups.map((g) => g.map((m) => monthE(mm(m), input.months[m], legacy)));
  const periodsF0 = groups.map((g) => g.map((m) => monthF(mm(m), input.months[m], legacy)));
  const sumKnown = (xs: (number | null)[]) => (xs.some((x) => x !== null) ? xs.reduce<number>((s, x) => s + (x ?? 0), 0) : null);
  const pE = periodsE0.map(sumKnown);
  const pF = periodsF0.map(sumKnown);
  const periodsE = pE.reduce<number>((s, x) => s + (x ?? 0), 0);
  const periodsF = pF.reduce<number>((s, x) => s + (x ?? 0), 0);
  const booksF = n0(input.books.f);
  const annualRatio = booksF > 0
    ? { e: n0(input.books.e), f: booksF, ratio: n0(input.books.e) / booksF, src: 'books' as const }
    : periodsF > 0 ? { e: periodsE, f: periodsF, ratio: periodsE / periodsF, src: 'periods' as const }
      : { e: 0, f: 0, ratio: 0, src: 'none' as const };

  let lastRatio: number | null = null;
  const missing: string[] = [];
  const periods: Rule42Period[] = groups.map((g, gi) => {
    const label = quarterly ? `Q${gi + 1} (${MONTH_NAME[g[0]]}–${MONTH_NAME[g[2]]})` : MONTH_NAME[g[0]];
    const itc = add(...g.map((m) => itcM[m]));
    const rev4B2 = round(add(...g.map((m) => rev2M[m])));
    const reclaim = round(add(...g.map((m) => reclaimM[m])));
    const net = round(sub(itc, rev4B2));
    const tagOf = (k: R42Tag) => round(add(...g.map((m) => spread[k].values[m])));
    const typed = Object.fromEntries(R42_TAGS.map((k) => [k, g.some((m) => !!spread[k].typed[m])])) as Record<R42Tag, boolean>;
    const cg = tagOf('cg');
    const t = round(sub(net, cg));
    const t1 = tagOf('t1'); const t2 = tagOf('t2'); const t4 = tagOf('t4');
    // POSITION (position 39, 11 Dec 2026): untyped T3 is the 3B's 4B(1) residual (s.17(5) reversed there,
    // Circular 170), the Purchases tags only where that residual is nil. Typed months keep their figure.
    const resid = round(add(...g.map((m) => resid4B1[m])));
    const tags3 = tagOf('t3');
    let t3: Tax; let t3Source: Rule42Period['t3Source'];
    if (typed.t3 || legacy || total(resid) <= 0.004) { t3 = tags3; t3Source = typed.t3 ? 'typed' : 'tags'; }
    else { t3 = round(map(resid, (v, h) => (v > 0 ? v : tags3[h]))); t3Source = '4b1'; }
    const e = pE[gi];
    const f = pF[gi];
    const anyTyped = g.some((m) => (mm(m).e ?? null) !== null || (mm(m).f ?? null) !== null);
    let ratio: number;
    let ratioSource: RatioSource;
    if (f !== null && f > 0) {
      ratio = Math.min(Math.max((e ?? 0) / f, 0), 1);
      ratioSource = anyTyped ? 'typed' : 'portal';
      lastRatio = ratio;
    } else if (f !== null && lastRatio !== null) {
      ratio = lastRatio; ratioSource = 'carried';
    } else {
      if (f === null) missing.push(label);
      ratio = Math.min(Math.max(annualRatio.ratio, 0), 1);
      ratioSource = annualRatio.src === 'none' ? 'none' : 'annual';
    }
    const { c1, c2, d1, d2 } = chain(t, t1, t2, t3, t4, ratio, doc.d2);
    const provisional = add(d1, d2);
    const reversed = round(add(...g.map((m) => tin(mm(m).reversed))));
    const short = round(sub(provisional, reversed));
    const periodEnd = periodOf(fy, g[g.length - 1]);
    const notUtilised = !!mm(g[g.length - 1]).notUtilised;
    return {
      key: g.join('-'), label, months: g, period: periodEnd, itc, rev4B2, reclaim, net, t, t1, t2, t3, t4, cg, typed, t3Source, c1, c2,
      e, f, ratio, ratioSource, d1, d2, provisional, reversed, short, notUtilised, interestDays: 0, interest: T(),
    };
  });
  if (missing.length) {
    warnings.push(`No GSTR-3B 3.1 values for ${missing.join(', ')}: the year's ratio is used there. Re-import the GSTR-3B months, or type E and F.`);
  }

  // Annual final.
  const yr = (k: 't' | 'itc' | 'rev4B2' | 'reclaim' | 'net' | R42Tag) => round(add(...periods.map((p) => p[k])));
  const aT = yr('t');
  const a = chain(aT, yr('t1'), yr('t2'), yr('t3'), yr('t4'), Math.min(Math.max(annualRatio.ratio, 0), 1), doc.d2);
  const annual: Rule42Annual = {
    itc: yr('itc'), rev4B2: yr('rev4B2'), reclaim: yr('reclaim'), net: yr('net'),
    t: aT, t1: yr('t1'), t2: yr('t2'), t3: yr('t3'), t4: yr('t4'), cg: yr('cg'), c1: a.c1, c2: a.c2,
    e: r2(annualRatio.e), f: r2(annualRatio.f), ratio: annualRatio.ratio, ratioSource: annualRatio.src,
    d1: a.d1, d2: a.d2, final: add(a.d1, a.d2),
  };

  const provisional = round(add(...periods.map((p) => p.provisional)));
  const reversed = round(add(...periods.map((p) => p.reversed)));
  // POSITION (31 Dec 2026, §72): a final typed by the firm takes the computed final's place in everything below.
  const typedOver = typedReversal(doc.over42);
  const final = typedOver ?? annual.final;
  const trueUp = round(sub(final, provisional));
  const net = round(sub(final, reversed));

  // Posting and interest.
  const latestPeriod = latestTrueUpPeriod(fy);
  const postingPeriod = validPeriod(doc.postingPeriod) ? doc.postingPeriod : latestPeriod;
  const postingLate = periodKey(postingPeriod) > periodKey(latestPeriod);
  if (postingLate) warnings.push(`The true-up is posted in ${postingPeriod}, after ${latestPeriod}: rule 42(2) wants it by the September return after the year.`);
  const postingDue = dueOf(postingPeriod, false);
  const to = resolveInterestTo(input.interestTo, postingDue);
  const interestLines: InterestLine[] = [];
  // POSITION (31 Dec 2026, §70): the year's final replaces the periods' provisional figures (rule 42(2)). Where it is
  // lower, the difference is credit the client may keep (42(2)(b)), so a period counts as short only of its share of the
  // final; where it is higher, the excess is the true-up, with its own interest from 1 April (42(2)(a)).
  const capped = map(provisional, (v, h) => (input.lateLegacy ? v : Math.min(v, final[h])));
  const needs = shareOfYear(periods.map((p) => p.provisional), capped);
  const late = lateReversalInterest(periods.map((p, k) => ({
    key: p.key, label: p.label, period: p.period, dueMs: dueOf(p.period, quarterly), need: needs[k], reversed: p.reversed,
    filedOn: input.months[p.months[p.months.length - 1]]?.filedOn, notUtilised: p.notUtilised,
  })), { prefix: 'short', what: 'short reversal', to, legacy: input.lateLegacy });
  periods.forEach((p, k) => {
    interestLines.push(...late.lines[k]);
    p.interestDays = Math.max(0, ...late.lines[k].map((l) => l.days));
    p.interest = round(add(...late.lines[k].map((l) => l.interest)));
  });
  // What the GSTR-3Bs of the year reversed over the provisional is already part of the true-up.
  const tu = interestLine({
    key: 'trueup', label: 'True-up: final for the year less provisional', base: pos(round(sub(pos(trueUp), late.held))),
    fromMs: Date.UTC(fyStart(fy) + 1, 3, 1), fromNote: '1 April after the year (rule 42(2))', to,
  });
  const trueUpInterestDays = tu.days;
  const interestTrueUp = tu.interest;
  if (hasTax(tu.base)) interestLines.push(tu);
  // Short in the months yet not due for the year: shown with no interest, so the nil explains itself.
  const notDue = periods.map((p, k) => ({ p, v: round(sub(pos(p.short), pos(sub(needs[k], p.reversed)))) })).filter((x) => hasTax(x.v));
  if (notDue.length) {
    const names = notDue.length > 3 ? `${notDue.length} periods` : notDue.map((x) => `${x.p.label} (${x.p.period})`).join(', ');
    interestLines.push({
      ...interestLine({
        key: 'not-due', label: `${names}: short in the period but not due for the year, ${typedOver ? 'the final typed is lower' : 'the final is lower (rule 42(2)(b))'}: no interest`,
        base: round(add(...notDue.map((x) => x.v))), fromMs: dueOf(notDue[0].p.period, quarterly), fromNote: `${notDue[0].p.period} GSTR-3B due date`, to,
      }),
      days: 0, interest: T(),
    });
  }
  const interestShort = round(add(...periods.map((p) => p.interest)));

  if (!legacy) {
    const tags3 = add(...FY_MONTHS.map((m) => spread.t3.values[m]));
    const res3 = add(...FY_MONTHS.map((m) => resid4B1[m]));
    if (total(tags3) > 0.5 && total(res3) > 0.5 && Math.abs(total(tags3) - total(res3)) > 1) {
      warnings.push(`T3: the Purchases tags (${total(tags3).toFixed(2)}) and the GSTR-3B 4B(1) left after the Rule 42/43 reversals (${total(res3).toFixed(2)}) differ; T3 follows 4B(1) where it has a figure. Type T3 for a period to settle it.`);
    }
  }
  if (!legacy && periods.some((p) => p.t3Source === '4b1') && total(reversed) <= 0.004) {
    warnings.push('T3 is read from the GSTR-3B 4B(1), but no Rule 42 reversal is typed as Reversed: if the GSTR-3Bs reversed Rule 42 / 43 in 4B(1), type that part per period, else it is read as blocked credit (T3).');
  }
  if (!legacy && total(add(...periods.map((p) => p.rev4B2))) > 0.5 && total(add(...periods.map((p) => p.cg))) > 0.5) {
    warnings.push('The GSTR-3Bs reversed credit in 4B(2) and the year has capital goods credit: if any 4B(2) reversal (Rule 37) is on a capital asset in common use, reduce that asset’s ITC in the register so Rule 43’s Tc follows.');
  }
  if (doc.d2 && !doc.d2Reason.trim()) warnings.push('D2 (5% for non-business use) is on without a reason.');
  periods.forEach((p) => {
    const tagged = add(p.t1, p.t2, p.t3, p.t4);
    if (HEADS.some((h) => tagged[h] - p.t[h] > 0.5)) warnings.push(`${p.label}: T1 to T4 add up to more than T.`);
    if (!legacy && HEADS.some((h) => p.rev4B2[h] - p.itc[h] > 0.5)) {
      warnings.push(`${p.label}: 4B(2) reversals are more than the 4A credit, so T is below nil on a head; check the GSTR-3B.`);
    }
    if (p.notUtilised && !mm(p.months[p.months.length - 1]).notUtilisedReason?.trim()) {
      warnings.push(`${p.label}: no interest on the short reversal is claimed without a reason.`);
    }
  });

  if (annualRatio.src === 'books' && annualRatio.e <= 0.5 && periodsE > 0.5) {
    const where = periods.filter((p) => (p.e ?? 0) > 0.5).map((p) => p.label).join(', ');
    warnings.push(`The GSTR-3Bs show exempt or nil rated supplies of ${periodsE.toFixed(2)} (${where}) but Sales has none for the year, so the ${typedOver ? 'computed ' : ''}final reversal is nil. If the supply is real, enter it on Sales, Part B; if the GSTR-3B is wrong, nothing is to be reversed.`);
  }

  const override = typedOver ?? (doc.final7C ? tin(doc.final7C) : null);
  const applies = annual.e > 0 && total(aT) > 0;
  return {
    enabled: !!doc.enabled,
    applies,
    periods,
    annual,
    provisional,
    reversed,
    final,
    typedFinal: !!typedOver,
    trueUp,
    net,
    payable: pos(net),
    recredit: pos(map(net, (v) => -v)),
    postingPeriod,
    latestPeriod,
    postingLate,
    trueUpInterestDays,
    interestTrueUp,
    interestShort,
    interest: round(add(interestTrueUp, interestShort)),
    interestTo: to.iso,
    interestToEntered: to.entered,
    interestLines,
    t7C: override ?? annual.final,
    t7CSource: override ? 'override' : 'working',
    periodsE: r2(periodsE),
    periodsF: r2(periodsF),
    legacyBase: legacy,
    warnings,
  };
}

/** Where a non-taxable ledger counts: in E and F, F only, or neither. */
/** Before 11 Dec 2026 non-GST (non-taxable) supplies were in E and F; locked workings keep that. */
export const R42_NON_TAXABLE_LEGACY = { e: true, f: true, factor: 1 };
export const R42_CLASS_COUNTS: Record<import('./types').R42Class, { e: boolean; f: boolean; factor: number }> = {
  taxable: { e: false, f: true, factor: 1 },
  zero_rated: { e: false, f: true, factor: 1 },
  exempt: { e: true, f: true, factor: 1 },
  nil: { e: true, f: true, factor: 1 },
  // POSITION (the firm, 11 Dec 2026): non-GST supplies carry no reversal, in neither E nor F.
  non_taxable: { e: false, f: false, factor: 1 },
  rcm_outward: { e: true, f: true, factor: 1 },
  sch3_para5: { e: true, f: true, factor: 1 },
  securities: { e: true, f: true, factor: 0.01 },
  excluded_e: { e: false, f: true, factor: 1 },
  not_turnover: { e: false, f: false, factor: 1 },
};

export const R42_CLASS_LABEL: Record<import('./types').R42Class, string> = {
  taxable: 'Taxable (F only)',
  zero_rated: 'Zero rated (F only)',
  exempt: 'Exempt (E)',
  nil: 'Nil rated (E)',
  non_taxable: 'Non-GST supply (neither, firm position)',
  rcm_outward: 'Reverse charge outward (E)',
  sch3_para5: 'Land / building after completion (E)',
  securities: 'Securities, at 1% (E)',
  excluded_e: 'Interest on loans, Entry 84/92A (F only)',
  not_turnover: 'Not a supply (neither)',
};

export const CREDIT_USE_LABEL: Record<import('./types').CreditUse, string> = {
  common: 'Common',
  t1: 'T1 non-business',
  t2: 'T2 exempt only',
  t3: 'T3 blocked 17(5)',
  t4: 'T4 taxable only',
};

const HEAD_WORD = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
/** The reason the working writes in GSTR-9C Table 13 / 15 for the turnover method's reversal (docs §79). */
export function reasonRule42Books(t: Tax, financialYear: string, [books, row]: readonly [string, string] = ['Table 12A', 'Table 12F']): string {
  const heads = (['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(t[h]) >= 0.005)
    .map((h) => `${HEAD_WORD[h]} ${t[h].toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(', ');
  return `ITC attributable to exempt supplies for FY ${financialYear} (${heads}) is reversed under rules 42 and 43 and reported in Table 7 of GSTR-9. The books in ${books} show ITC before this reversal, so it appears in ${row}.`;
}

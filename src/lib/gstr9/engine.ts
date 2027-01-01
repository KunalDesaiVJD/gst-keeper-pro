// The Annual Return computation engine — one pure function from the stored
// docs to every figure the firm's MASTER_PMS.xlsx computes, sheet by sheet,
// per tax head (IGST / CGST / SGST / Cess). No I/O: the UI, the exports and
// the golden test (scripts/verify-gstr9-engine.mjs) all call computeWorkings().
//
// Cell references in comments ("PL-INPUT E79") point at the firm's workbook.
// Where this engine deliberately departs from the workbook, the comment says
// "POSITION" and docs/GSTR9_9C_WORKINGS.md §6 records why.

import { table14 } from './table14';
import { AUTO_INTEREST_LABEL, computeAutoInterest, INTEREST_LINE_KEYS, INTEREST_SIDE, type AutoInterest, type InterestKey, type InterestOverride } from './autoInterest';
import { r86bPeriodOf } from './rule86b';
import { noItcRule, rcmClaimedIn4A, rcmWithoutItc } from './noItcBuilder';
import { isItcStop, reversedInside4A, saysWhy } from './itcStop.ts';
import { lessAskedOnBooks, yearResidual, type MonthDiff } from './yearTotal.ts';
import { inTimeForPrevFy, previousFy, type PrevExcessEvidence } from './prevExcess';
import { asSupply, BVP_LABEL, bvpProblem, claimedNextFy, closedOnItsOwn, dispositionOf, drc03Owed, drc03TaxOnce, hasDisposition, isItcLine, isYearTotalLine, paidIn3bLine, partDiffs, prevFyLeftOut, splitOf, t10TaxInTable9, table4Offsets, withoutLastYear, yearAnswerOnBooks, type SplitHeld } from './bvpRule';
import {
  AnnualReturnDocs,
  ExpenseHead,
  FY_MONTHS,
  Gstr9ManualDoc,
  HsnRow,
  GSTR9C_T5_KEYS,
  GSTR9C_T5_SUB,
  GSTR9C_T9_OTHER_KEYS,
  GSTR9C_T9_RATE_KEYS,
  Gstr9cT9RateKey,
  InputSection,
  Justification,
  MonthKey,
  NonTaxNature,
  OutwardCategory,
  PortalMonth,
  PurchaseRow,
  RateWiseRow,
  RcmCategory,
  RcmCell,
  RcmItcTable,
  RcmItcType,
  SalesRow,
  T4Key,
  T5Key,
  G1AT4Key,
  G1AT5Key,
  G1A_T4_KEYS,
  G1A_T5_KEYS,
  PrevFyT4Key,
  PrevFyT5Key,
  PREV_FY_T4_KEYS,
  T4_KEYS,
  PREV_FY_T5_KEYS,
  TABLE9_HEADS,
  Table9Head,
  Tax,
  TaxIn,
  ValTax,
  WorkspaceContext,
  R42_CLASS_DEFAULT,
} from './types';
import { emptyRule42 } from './defaults';
import { getPath, pnum, portalPathLabel } from './portalParser';
import { computeRule42, R42_CLASS_COUNTS, R42_NON_TAXABLE_LEGACY, type R42Tag, type Rule42Result } from './rule42';
import { normalizeBuilderAdv, rollForward, type BuilderRollForward } from './builderAdvances';
import { summariseCgYear, type CgYearSummary } from './capitalGoods';
import { computeRule86B, type Rule86BResult } from './rule86b';
import { fmtDay, type InterestLine } from './interest50';
import { c9Additional, T11_AUTO_KEYS, T16_AUTO_KEYS, typedT11, typedT16, type C9Additional } from './c9Additional';
import { hasTable6A1, net12CText, reason12B, reasonGivenUp, table13Text } from './c9Itc12';
import { judgeItcWords, type ItcReason, type WordsProblem } from './itcClaims';
import { remarkStop, reportedIn12F, reportedIn14 } from './remarkRules';
import { computeRule43, type Rule43Result } from './rule43';
import { typedReversal } from './reversalOverride';
import { emptyBuilderReversal, summariseBuilderReversal, type BuilderReversalYear } from './builderReversal';
import { carpetBooksReversal, carpetCgByMonth, carpetRatioOn, computeCarpetYear, lastDayOf, reasonCarpetBooks, type CarpetRatio, type CarpetYear } from './builderCarpet';
import { periodOf as periodOfMonth, reasonRule42Books } from './rule42';
import { buHints, readBuReversals, reasonBu, type BuHint, type BuMonth, type BuYear } from './buReversal';
import { t8bSixBOnlyForm } from './t8bRule';
import { t13Import, t13ImportProblem, T13_IMPORT_KEY, t8CFrom, type T13Import } from './table8Imports';
import { fillTable8Lapsed, type T8Lapsed } from './table8Lapsed';
import { importRows, rcmNotClaimed, reclaimedOfEarlierYears, splitReversals, type RowsCheck } from './rightRows';
import { isAfterFyPeriod } from './payables';
import { computeRcmUnpaid, isPrevDrc03, noUnpaid, rcmAsPaid, type RcmUnpaid } from './rcmPaid';
import { findCandidates, summariseWriteOffs, type WriteOffSummary } from './writeOffItc';
import { GSTR9C_LINKED_REASONS, reasonsDiffer, type Gstr9cReasonField } from './linkedReasons';
import { blanksWhy, hasBlanks } from './remarkBlanks';
import { otherSides } from './otherSide';
import { otherSideOf, shareRemarks, sharedTableText, type SharedRemark } from './sharedRemarks';

// ---------------------------------------------------------------------------
// Arithmetic helpers
// ---------------------------------------------------------------------------

export const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const tax = (i = 0, c = 0, s = 0, x = 0): Tax => ({ i, c, s, x });
export const val = (t = 0, i = 0, c = 0, s = 0, x = 0): ValTax => ({ t, i, c, s, x });
export const ZT: Tax = Object.freeze(tax()) as Tax;
export const ZV: ValTax = Object.freeze(val()) as ValTax;

/** Resolve a typed cell: SGST null → mirrors CGST. */
export const tin = (t: Partial<TaxIn> | null | undefined): Tax => {
  if (!t) return tax();
  const c = num(t.c);
  return tax(num(t.i), c, t.s === null || t.s === undefined ? c : num(t.s), num(t.x));
};

export const addT = (...xs: Tax[]): Tax =>
  xs.reduce((a, b) => tax(a.i + num(b.i), a.c + num(b.c), a.s + num(b.s), a.x + num(b.x)), tax());
export const subT = (a: Tax, ...bs: Tax[]): Tax =>
  bs.reduce((acc, b) => tax(acc.i - num(b.i), acc.c - num(b.c), acc.s - num(b.s), acc.x - num(b.x)), tax(a.i, a.c, a.s, a.x));
export const negT = (a: Tax): Tax => tax(-a.i, -a.c, -a.s, -a.x);
export const mapT = (a: Tax, f: (v: number) => number): Tax => tax(f(a.i), f(a.c), f(a.s), f(a.x));
export const maxT0 = (a: Tax): Tax => mapT(a, (v) => Math.max(v, 0));
const mapHeads = (f: (h: 'i' | 'c' | 's' | 'x') => number): Tax => tax(f('i'), f('c'), f('s'), f('x'));
const scaleT = (a: Tax, k: number): Tax => mapT(a, (v) => v * k);
const r2T = (a: Tax): Tax => mapT(a, (v) => Math.round((v + Number.EPSILON) * 100) / 100);
export const minT0 = (a: Tax): Tax => mapT(a, (v) => Math.min(v, 0));
export const totalTax = (a: Tax): number => a.i + a.c + a.s + a.x;

export const addV = (...xs: ValTax[]): ValTax =>
  xs.reduce((a, b) => val(a.t + num(b.t), a.i + num(b.i), a.c + num(b.c), a.s + num(b.s), a.x + num(b.x)), val());
export const subV = (a: ValTax, ...bs: ValTax[]): ValTax =>
  bs.reduce(
    (acc, b) => val(acc.t - num(b.t), acc.i - num(b.i), acc.c - num(b.c), acc.s - num(b.s), acc.x - num(b.x)),
    val(a.t, a.i, a.c, a.s, a.x),
  );
export const negV = (a: ValTax): ValTax => val(-a.t, -a.i, -a.c, -a.s, -a.x);
export const withT = (t: number, a: Tax): ValTax => val(t, a.i, a.c, a.s, a.x);
export const taxOf = (a: ValTax): Tax => tax(a.i, a.c, a.s, a.x);

const isNonZeroT = (a: Tax, eps = 0.005) => Math.abs(a.i) > eps || Math.abs(a.c) > eps || Math.abs(a.s) > eps || Math.abs(a.x) > eps;
const isNonZeroV = (a: ValTax, eps = 0.005) => Math.abs(a.t) > eps || isNonZeroT(a, eps);

/** Largest absolute per-head difference (taxable value included when asked). */
export const maxAbs = (d: ValTax | Tax, withTaxable = false): number => {
  const heads = [Math.abs(d.i), Math.abs(d.c), Math.abs(d.s), Math.abs(d.x)];
  if (withTaxable && 't' in d) heads.push(Math.abs((d as ValTax).t));
  return Math.max(...heads);
};

const byMonth = <T,>(f: (m: MonthKey) => T): Record<MonthKey, T> =>
  Object.fromEntries(FY_MONTHS.map((m) => [m, f(m)])) as Record<MonthKey, T>;
const sumMonths = (rec: Record<MonthKey, Tax>): Tax => addT(...FY_MONTHS.map((m) => rec[m]));
const sumMonthsV = (rec: Record<MonthKey, ValTax>): ValTax => addV(...FY_MONTHS.map((m) => rec[m]));

// ---------------------------------------------------------------------------
// Row helpers shared by the grids
// ---------------------------------------------------------------------------

export const rowTax = (r: { igst: number; cgst: number; sgst: number | null; cess: number }): Tax =>
  tin({ i: r.igst, c: r.cgst, s: r.sgst, x: r.cess });

/** PL-OUTPUT H / PL-INPUT H: (IGST+CGST+SGST)×100 / value. Cess is not part of the rate. */
export const impliedRate = (taxable: number, t: Tax): number | null => {
  if (!taxable) return null;
  return ((t.i + t.c + t.s) * 100) / taxable;
};

/** Rate check tolerance: 0.05 percentage points (covers paisa rounding on real ledgers). */
export const RATE_TOLERANCE = 0.05;
export const rateMismatch = (rate: number | null, implied: number | null): boolean =>
  rate !== null && implied !== null && Math.abs(Math.abs(implied) - rate) > RATE_TOLERANCE;

/** A sales-return / debit-note row: negative value (sheet note PL-OUTPUT B35), or zero value with negative tax. */
export const isReturnRow = (taxable: number, t: Tax): boolean => taxable < 0 || (taxable === 0 && t.i + t.c + t.s + t.x < 0);

/**
 * The Table 4 bucket a Part A row is reported in. A negative row is a credit
 * note (4I), except in 4F: there it is an advance adjusted against an invoice,
 * and 4F is reported net of it. A bucket a saved doc does not know is B2B.
 */
export const salesBucket = (category: unknown, isReturn: boolean): OutwardCategory | 'cr_nt' => {
  const c: OutwardCategory = typeof category === 'string' && category in OUTWARD_CATEGORY_LABEL ? (category as OutwardCategory) : 'b2b';
  return isReturn && c !== 'at' ? 'cr_nt' : c;
};

export const DEFAULT_HEAD: Record<InputSection, ExpenseHead> = {
  purchase: 'purchases',
  expense: 'other2',
  capital_goods: 'capital_goods',
};
export const resolveHead = (r: Pick<PurchaseRow, 'head' | 'section'>): ExpenseHead => r.head ?? DEFAULT_HEAD[r.section];

/** RCM Part B cell: tax from the category rate unless typed (RCM F52 `=D52*2.5%`, G52 `=+F52`). */
export const rcmCellTax = (cat: Pick<RcmCategory, 'rate' | 'supplyType'>, cell: RcmCell | undefined): ValTax => {
  const taxable = num(cell?.taxable);
  const rate = num(cat.rate) / 100;
  const auto = (v: number | null | undefined, computed: number) => (v === null || v === undefined ? computed : num(v));
  if (cat.supplyType === 'inter') {
    const i = auto(cell?.i, taxable * rate);
    const c = auto(cell?.c, 0);
    return val(taxable, i, c, auto(cell?.s, c), auto(cell?.x, 0));
  }
  const c = auto(cell?.c, (taxable * rate) / 2);
  return val(taxable, auto(cell?.i, 0), c, auto(cell?.s, c), auto(cell?.x, 0));
};

// ---------------------------------------------------------------------------
// Output shape
// ---------------------------------------------------------------------------

export type StepKey =
  | 'overview'
  | 'portal'
  | 'sales'
  | 'purchases'
  | 'duties'
  | 'rcm'
  | 'outward'
  | 'itc'
  | 'annexures'
  | 'gstr9'
  | 'gstr9c'
  | 'notice'
  | 'review'
  | 'payables'
  // 14 Help (docs §58) lists what looks wrong on the other steps; no difference line sits on it.
  | 'help';

/** One thing the working explains by itself: what, the row that reports it, and its amount on the line's own side. */
export interface ExplainedPart { label: string; where: string; amount: Tax }

export interface DiffLine {
  /** Stable key — justifications are stored against it. */
  key: string;
  step: StepKey;
  label: string;
  /** Left side (books / as per P&L / as per report …). */
  a: ValTax;
  /** Right side (portal / 3B / GSTR-9 …). */
  b: ValTax;
  /** a − b, per head. */
  diff: ValTax;
  /** How the difference is read on screen, e.g. "Books − 3B". */
  direction: string;
  aLabel: string;
  bLabel: string;
  /** Whether the taxable-value column is meaningful for this line. */
  hasTaxable: boolean;
  /** Whether the tax heads are meaningful for this line. */
  hasTax: boolean;
  /** Informational lines are shown but never block the lock. */
  informational: boolean;
  /** |diff| on some head exceeds tolerance and the line isn't informational. */
  requiresReason: boolean;
  justification: Justification | null;
  /** A justification exists but the difference has since moved by more than tolerance. */
  stale: boolean;
  /**
   * GSTR-9C lines only: the form's own reasons table for this difference (Table 6, 8, 10, 13
   * or 15), e.g. "Table 6", when it is blank while the line needs a reason. The filed 9C
   * carries those reasons, so the line stays open until they are typed.
   */
  remarkMissing?: string;
  /**
   * GSTR-9C lines only: the justification and the form's reasons table (e.g. "12F and Table 13")
   * say two different things (saved before they were linked, 18 Dec 2026, linkedReasons.ts). One
   * matter has one remark, so the line stays open until one wording is kept.
   */
  remarkDiffers?: string;
  /**
   * A line the GST portal checks for equality (GSTR-9C 5Q and 9Q against the GSTR-9): no
   * reason closes it, only the figure. Holds what to fix, shown instead of the reason editor.
   */
  mustTie?: string;
  /**
   * 12F only (c9Itc12.ts): the part of the difference the form itself makes (12B), with the reason the working
   * writes in Table 13. Only `residual` is judged, justified or solved; `diff` stays the form's figure.
   * `reported` (12F, 14T): the part 12C already reports, for which no remark is asked (remarkRules.ts, docs §84). It is
   * said on screen and in the working papers, never written in Table 13 or 15 by the working.
   * `mayWrite` (14T): what a person may still give a remark for, that part included; the remark stays while this differs.
   */
  explained?: { text: string; residual: ValTax; reported?: string; mayWrite?: ValTax; parts?: ExplainedPart[] };
  /** The remark holds what the rules keep out of a GSTR-9C remark (remarkRules.ts, docs §84): why. The line stays open. */
  stopped?: string;
  /** The ITC lines: the remark says something the reason does not hold (itcClaims.ts, docs §87). The line stays open. */
  saysOther?: WordsProblem;
  /** The ITC lines: what their words are compared with. */
  itcReason?: ItcReason;
  /** 12F only: ITC the form has already taken off on a row of its own (12C), so a remark on what is left must not name it. */
  takenOff?: { where: string; amount: ValTax };
  /** requiresReason && (no justification || stale || remarkMissing); a mustTie line: any difference. */
  open: boolean;
  /**
   * A month of Duties & Taxes or RCM (25 Dec 2026, yearTotal.ts): its year's total asks for the reason, so this line
   * never has to be answered. A reason given on it still counts, and takes its difference off the total. Only a
   * "Paid through DRC-03" that does not hold keeps it open, as that puts tax in Payables.
   */
  optional?: boolean;
  /**
   * A books-vs-portal line (bvpRule.ts, 11 Dec 2026): it closes by tie or by a disposition, never by a remark alone.
   * Absent on other lines and on workings locked before the rule (ctx.bvpLegacy).
   */
  bvp?: {
    /** Why the disposition (or its absence) does not close it; null = it closes. */
    problem: string | null;
    /** The difference left after the lines under it that are closed (Table 4 total, Annexure-1 G); else `diff`. */
    residual: ValTax;
    /** The lines under it close the whole difference (Table 4 total, Annexure-1 G). */
    covered: boolean;
    /**
     * Table 4 rows that offset each other (19 Dec 2026, Kunal): Table 4 ties in total on value and every tax head,
     * so a row's difference only sits in another Table 4 row (the portal's original invoice in 4B and its amendment
     * in 4K−4L, the books netting it in 4B). The row closes by itself, whatever was picked on it; this is the remark
     * it closes with (table4Offsets). Absent elsewhere.
     */
    autoOffset?: string;
    /** The one line this difference cancels with, neither having a remark yet: a reason that says the amount moved there fills both (otherSide.ts, §66). */
    otherRow?: string;
    /** The line that asks for this same difference (yearTotal.ts): this one needs no reason of its own. */
    askedOn?: string;
    /** The difference its box places, where that is more than what the line itself still asks (29 Dec 2026, docs §41): the
     *  year's input tax shows every head, those 7J vs books asks included, so one answer can be given for all of them. */
    box?: ValTax;
    /** The reason on the other line (`askedOn`) that explains this one, as it is written there. */
    said?: string;
    /** 7J vs books: a reason given on Duties & Taxes that says how the same ITC is explained does not serve here, and why. */
    notServed?: string;
    /** The year's ITC lines: what 6A1 and Tables 12 / 13 hold, offered as that part when the line is split (splitPartFill). */
    held?: SplitHeld;
  };
  /**
   * Not tied yet, though it may be closed: open, or paid through DRC-03 (RCM: or the next FY's GSTR-3B) with the
   * payment not set off in Payables. Stops Verify and Lock of a GSTR-9-only client and the GSTR-9C JSON (bvpRule.ts).
   */
  untied?: boolean;
  /** Why a closed line is still untied: what Payables holds, or lacks, for it. Set only when untied and not open. */
  untiedWhy?: string;
  /** Closed as "Paid through DRC-03" and answered by the next FY's GSTR-3B 3.1(d) set-off, no DRC-03 (RCM, 24 Dec 2026). */
  paidIn3b?: boolean;
  /** The remark written on another line for the same money (sharedRemarks.ts, 30 Dec 2026, docs §55). Only while this line has none of its own. */
  shared?: SharedRemark;
  /** Its own remark cannot stay, and the reason at the source would serve once it is taken out (docs §86). */
  instead?: { words: string; sources: SharedRemark['sources'] };
  /** The remark still holds a blank ("[ARN]"), so it closes nothing (remarkBlanks.ts, docs §56): what to fill. */
  blanks?: string;
}

export interface SalesRowCalc {
  id: string;
  tax: Tax;
  impliedRate: number | null;
  rateMismatch: boolean;
  isReturn: boolean;
}

export interface PurchaseRowCalc {
  id: string;
  tax: Tax;
  impliedRate: number | null;
  rateMismatch: boolean;
  head: ExpenseHead;
}

export interface DtoMonthCalc {
  sales: Tax;
  cn: Tax;
  net: Tax;
  asPer3B: Tax;
  diff: Tax;
}

export interface DtiMonthCalc {
  purchase: Tax;
  dn: Tax;
  sr: Tax;
  sr180: Tax;
  rc: Tax;
  rc180: Tax;
  /** Suspended ITC net for the month: I + L − O − R. */
  suspNet: Tax;
  net: Tax;
  /** Builder on Partial ITC: the residential-area reversal worked on the books' own ITC of the month (docs §48); nil for others. */
  carpet: Tax;
  /** net less carpet: what is compared with the GSTR-3B. */
  after: Tax;
  /** Builder on Partial ITC: reversed in this GSTR-3B at a BU (buReversal.ts, docs §69). `asPer3B` is without it: as filed = asPer3B less bu. */
  bu: Tax;
  asPer3B: Tax;
  diff: Tax;
}

export type Table7Key = 'A' | 'A1' | 'A2' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

export interface Table9Calc {
  payable: number;
  payableSource: 'override' | 'portal' | '4N';
  cash: number;
  itcI: number;
  itcC: number;
  itcS: number;
  itcX: number;
  paid: number;
  diff: number;
}

export interface PayableSideWorking {
  /** The Annexure-3 rows that make up this side, signed. */
  /** `own`: owed on its own, not netted against an excess on the side (DRC-03 lines' shortfall). */
  /** `notes`: what an interest figure rests on. `override`: left out or typed by a person; `computed` is then the working's own. */
  components: Array<{ key: string; label: string; value: Tax; own?: boolean; lines?: InterestLine[]; notes?: string[]; override?: InterestOverride; computed?: Tax }>;
  net: Tax;
  /** Positive heads of net — the payable. */
  payable: Tax;
  /** Negative heads of net, shown positive — paid / reversed in excess; not a payable. */
  excess: Tax;
  setOffDrc03: Tax;
  setOffGstr3b: Tax;
  setOff: Tax;
  /** MAX(payable − set off, 0). */
  balance: Tax;
  /** Set off beyond the payable (a head over-covered). */
  overSetOff: Tax;
}

export interface Workings {
  /** Rule 42 working (ITC reco › Rule 42/43); computed whether or not it is switched on. */
  r42: Rule42Result & { tagged: Record<R42Tag, Tax>; books: { e: number; f: number } };
  /** Rule 43 working (capital goods in common use), on the same switch as Rule 42. */
  r43: Rule43Result;
  /** Rule 86B (rule86b.ts): month by month, the exceptions and the shortfall in cash; null for a working locked before R86B_FROM. */
  r86b: Rule86BResult | null;
  /** Builder clients: the approved Builder ITC Reversal workings posted in this FY (7C / 7D with the working on). */
  builderRev: BuilderReversalYear;
  /** The turnover method (E ÷ F) of the working is used (off: builder project credit only, or carpet mode). */
  r42Turnover: boolean;
  /** Builder on Partial ITC: the carpet-area working (builderCarpet.ts); null when not in carpet mode. */
  carpet: CarpetYear | null;
  /** Builder on Partial ITC: the BU reversals entered on Duties & Taxes › Input (buReversal.ts, docs §69); null = none. */
  bu: BuYear | null;
  /** GSTR-3Bs that read like a BU reversal no row holds yet: an offer to enter it, never a figure. */
  buHints: BuHint[];
  /** The carpet E ÷ F of each Rule 42 period (same order as r42.periods); empty when not in carpet mode. */
  carpetRatios: CarpetRatio[];
  ctx: WorkspaceContext;
  tolerance: number;

  sales: {
    rows: Record<string, SalesRowCalc>;
    partA: ValTax; // PL-OUTPUT D33:G33
    partATaxable: number;
    partBTotal: number; // D50
    partBByNature: Record<NonTaxNature, { pos: number; neg: number }>;
    total: number; // D52
    auditReportTotal: number | null; // D54
    auditDiff: number | null; // D56 = D54 − D52
    byRate: Record<string, ValTax>; // for GSTR-9C Table 9
  };

  purchases: {
    rows: Record<string, PurchaseRowCalc>;
    sections: Record<InputSection, ValTax>; // rows 30 / 58 / 69
    totalPl: ValTax; // row 71
    suspended: Tax; // row 73
    otherAdj: Tax; // row 75
    rcmCredit: ValTax; // row 77
    netItc: ValTax; // row 79
    dtNet: Tax; // row 80 (= D&T-INPUT U26)
    diffVsDt: Tax; // row 81
  };

  dto: {
    months: Record<MonthKey, DtoMonthCalc>;
    totals: DtoMonthCalc; // row 20
    adjustments: Tax; // row 28
    totalCrSide: Tax; // row 30
    asPerPl: Tax; // I22:K22
    plDiff: Tax; // I24:K24 = P&L − D&T net
  };

  dti: {
    lye: Tax; // row 9
    /** Builder on Partial ITC: books are compared after the residential-area reversal (docs §48). */
    carpetOn: boolean;
    /** The residential share of the last year effect, reversed by the GSTR-3B that claimed it (in totals.carpet). */
    carpetLye: Tax;
    /** The residential share of RCM ITC of the books that no GSTR-3B took in 4A (the RCM it took is in the months). */
    carpetRcm: Tax;
    /** Before any residential-area reversal: 4A less 4B(2) of the GSTR-3Bs less the books' ITC (shown, never asked for). */
    carpetGross: Tax;
    /** Last year's ITC (6A1) the year's difference leaves out, the months' own 6A1 included (dti.year; docs §46, §47). */
    lastYearOff: Tax;
    /** The year's difference (dti.year) is the one on Total (incl. LYE), so its reason sits on that row (docs §47). */
    yearOnTotal: boolean;
    months: Record<MonthKey, DtiMonthCalc>;
    totals: DtiMonthCalc; // row 22 (net includes LYE, as U22 = SUM(U9:U21))
    rcmBooks: Tax; // U23
    rcmPortal: Tax; // X23
    rcmDiff: Tax; // AA23
    totalItcBooks: Tax; // U24
    totalItcPortal: Tax; // X24
    totalItcDiff: Tax; // AA24
    net: Tax; // U26 = U24 − LYE
    asPerPl: Tax; // U28
    plDiff: Tax; // U29 = U28 − U26
    adjustments: Tax; // row 34
    totalDr: Tax; // row 36
    suspendedNet: Tax; // I+L−O−R (PL-INPUT row 73)
    reversals: Tax; // I+L (GSTR-9 7H1, the 180-day part 7A)
    reclaims: Tax; // O+R (GSTR-9 6H)
  };

  rcm: {
    categories: Record<string, { months: Record<MonthKey, ValTax>; total: ValTax }>;
    partBMonths: Record<MonthKey, ValTax>;
    partB: ValTax; // RCM D41:G41
    partAMonths: Record<MonthKey, ValTax>;
    partA: ValTax; // RCM D22:G22
    partASource: 'monthly' | 'gstr9' | 'none';
    diffMonths: Record<MonthKey, ValTax>; // books − portal
    diff: ValTax;
    /**
     * What the ITC follows: 3.1(d) of the year's GSTR-3Bs ('portal', §39), or the books, when no GSTR-3B is fetched and
     * in a working checked on an earlier rule.
     */
    itcBasis: 'portal' | 'books';
    /** On the portal basis: books RCM of the months whose GSTR-3B is not fetched, taken until it is. */
    notFetched: ValTax;
    /** On the portal basis, per expense: the RCM paid through the year's GSTR-3Bs. */
    paid: Record<string, ValTax>;
    /** ITC by GSTR-9 table, as paid in this FY; `none` is the tax with no ITC (paid; on an earlier rule the whole of it). */
    byItcTable: Record<RcmItcTable, ValTax>;
    /** RCM on which ITC is taken this FY: paid in the year, every table but `none`. */
    eligible: ValTax;
    /** RCM of this FY not paid in this FY's GSTR-3Bs (rcmPaid.ts); nil in a working on the earlier rule. */
    unpaid: RcmUnpaid;
    /** Its ITC-bearing part: out of every ITC figure of this FY, the next FY's on payment. */
    unpaidItc: ValTax;
    /** Previous FY's RCM paid by DRC-03 in this FY: ITC only, outside Part B. */
    prevDrc03: ValTax;
    /** RCM Part B paid with no ITC (`none`). */
    blocked: ValTax;
  };

  /** GSTR 9-OUTPUT — books (A) vs GSTR-9 auto-populated (B). */
  outward: {
    rows: Array<{ key: string; label: string; table: string; books: ValTax; portal: ValTax; diff: ValTax; subtract: boolean }>;
    booksTotal: ValTax;
    portalTotal: ValTax;
    diffTotal: ValTax;
  };

  /** GSTR 9-INPUT — ITC working for GSTR-9. */
  itc: {
    inputs: ValTax; // row 9
    inputServices: ValTax; // row 10 (tax = balancing figure)
    inputServicesBooks: Tax; // books ITC of the same ledgers (the figure the plug hides)
    importGoods: ValTax; // row 11
    capitalGoods: ValTax; // row 12
    rcm: ValTax; // row 13
    reclaim: Tax; // row 14
    isd: Tax;
    t6N: Tax;
    asPer3B: Tax; // row 16 = 6A2
    total: ValTax; // row 18 (= 6O)
    /** What moved to its own row by the form, and what a person must look at (§77, rightRows.ts). */
    rows: RowsCheck;
    reversal7H1: Tax; // row 20
    /** Of the books' reversals, what the GSTR-3B had already left out of 4A (itcStop.ts), and what of it is kept out of 7H1. */
    insideA: Tax;
    insideAOut: Tax;
    /** s.18(6) shortfall in Table 7H that the books' ITC ledger does not carry (Annexure-5) — taken off the book figure. */
    cgNotInBooks: Tax;
    /** Previous-FY ITC (6A1) the books' months hold too — taken off the book figure, as 7J leaves it out. */
    prevFyInBooks: Tax;
    /** Builder on Partial ITC: the residential-area reversal of the books' ITC, taken off the book figure (docs §48).
     *  Builder on the no-ITC scheme: the whole of it (docs §63). */
    carpetInBooks: Tax;
    /** Builder on Partial ITC: this FY's ITC reversed at a BU, out of 7J and so off the book figure (docs §69). */
    buInBooks: Tax;
    /** Turnover method: the Rule 42 / 43 reversal in 7C / 7D, out of 7J and so off the book figure (docs §79). */
    r42InBooks: Tax;
    /** D&T net before that adjustment (row 25 as typed). */
    asPerBookLedger: Tax;
    s17_5: Tax; // row 21
    otherReversals: Tax; // rest of Table 7
    total7J: Tax; // row 23
    asPerBook: Tax; // row 25 (POSITION: D&T-INPUT U26, net of Last Year Effect)
    residual: Tax; // 7J − book
    t12Suggested: Tax; // row 27 MAX(…,0): ITC claimed above the books, to explain
    t13Suggested: Tax; // −row 28
    /** Working locked under the old rule: Table 12 still computed MAX(7J − books, 0). */
    t12Legacy: boolean;
    /** The gap above the books less Table 12 (never below nil): to pay by DRC-03 unless a books error. */
    gapNotReversed: Tax;
  };

  /** The firm's "GSTR 9C" sheet — ITC by expense head (GSTR-9C Table 14). */
  c14: {
    rows: Record<string, ValTax>; // A, A1, A2, B..Q, R
    qTagged: ValTax;
    qBalancing: ValTax;
    check: ValTax; // PL NET ITC − R (row 30) — 0 by construction
    S: Tax; // ITC claimed in GSTR-9 (7J)
    T: Tax; // R − S
  };

  g9: {
    t4: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'G1' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N', ValTax>;
    t4Source: 'portal' | 'none';
    t5: Record<'A' | 'B' | 'C' | 'C1' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N', ValTax>;
    t5Portal: Record<string, number>;
    /** Portal Table 5 sub-totals (5G, 5L, 5M) built from the auto-populated rows. */
    t5PortalTotals: { G: number; L: number; M: number };
    /** The GSTR-1A effect added to the portal's Tables 4 and 5 (t4 / t5Portal / t5PortalTotals include it). */
    g1a: { inUse: boolean; t4: Record<G1AT4Key, ValTax>; t5: Record<G1AT5Key, number> };
    /**
     * Supplies of an earlier FY declared in this FY's returns, taken off the portal's Tables 4 and 5
     * (t4 / t5Portal / t5PortalTotals are net of it; §6 position 49). Table 9 keeps their tax.
     */
    prevFy: {
      inUse: boolean; t4: Record<PrevFyT4Key, ValTax>; t5: Record<PrevFyT5Key, number>; tax: Tax;
      /** The portal's Table 4 had left them out by itself, so the entry should be cleared (bvpRule.ts prevFyLeftOut). */
      leftOut: boolean;
    };
    /** This FY's supplies left out of GSTR-1 / 3B, declared in Table 4 and Table 9 payable (§6 position 50). */
    addl: { inUse: boolean; t4: Record<G1AT4Key, ValTax>; tax: Tax };
    /** 8D not yet explained by 8E + 8F. */
    t8Unsplit: Tax;
    /** The import of goods in Table 13, kept out of 8C (table8Imports.ts, docs §76). */
    t13Import: T13Import;
    /** The ITC that lapsed and what of it 8E / 8F took (table8Lapsed.ts, docs §75); absent = nothing lapsed. */
    t8Lapsed?: T8Lapsed;
    /** 8G when not typed: 8H + 8H1. */
    t8GDefault: Tax;
    /** 8C when not typed: Table 13. */
    t8CDefault: Tax;
    t6: Record<
      | 'A' | 'A1' | 'A2'
      | 'B_ip' | 'B_cg' | 'B_is'
      | 'C_ip' | 'C_cg' | 'C_is'
      | 'D_ip' | 'D_cg' | 'D_is'
      | 'E_ip' | 'E_cg'
      | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O',
      Tax
    >;
    /** Last year's ITC claimed this year; `t6.A1` is it less the earlier years' ITC a BU reversal netted inside 6A (docs §69). */
    t6A1Own: Tax;
    t6ASource: 'gstr9' | 'monthly_3b' | 'none';
    t7: Record<Table7Key, Tax>;
    t7H: Array<{ id: string; description: string; tax: Tax; computed: boolean }>;
    t7I: Tax;
    /** 7E as the as-filed GSTR-3B gives it (4B(1) less 7A2, 7C, 7D) — what "use as-filed 3B" reverts to. */
    t7EPortal: Tax;
    /** Σ 4B(1) of the as-filed GSTR-3B, before 7A2 / 7C / 7D are taken out. */
    t7EAsFiled: Tax;
    t7J: Tax;
    t8: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'H1' | 'I' | 'J' | 'K', Tax>;
    /** 8B sums 6(B) alone (FY 2024-25 onward, Notification 13/2025-CT); false = 6(B) + 6(H) (earlier FYs). */
    t8BSixBOnly: boolean;
    t9: Record<Table9Head, Table9Calc>;
    t9Other: Record<'interest' | 'lateFee' | 'penalty' | 'other', { payable: number; cash: number; diff: number }>;
    t10: ValTax;
    t11: ValTax;
    t12: Tax;
    /** override = typed; computed = MAX(7J − books, 0) (legacy, locked workings only); not_typed = nil. */
    t12Source: 'computed' | 'override' | 'not_typed';
    t13: Tax;
    totalTurnover: ValTax; // 5N + 10 − 11
    /** Tables 14–19 are typed on the GSTR-9 step; passed through so exports read everything from workings. */
    t14: Gstr9ManualDoc['t14'];
    t15: Gstr9ManualDoc['t15'];
    /** Where Table 15 was filled from the portal (t15Portal.ts), for the exports' note. */
    t15Portal: Gstr9ManualDoc['t15Portal'] | null;
    t16: Gstr9ManualDoc['t16'];
    t17: Array<HsnRow & { tax: Tax }>;
    t18: Array<HsnRow & { tax: Tax }>;
    t19: Gstr9ManualDoc['t19'];
  };

  ann1: {
    A: ValTax;
    nonGst: number;
    /** Capital goods sold outside the P&L revenue (Annexure-5): value and output tax. */
    CG: ValTax;
    B: ValTax;
    C: ValTax;
    D: ValTax;
    E: ValTax;
    F: ValTax;
    G: ValTax;
    payable: Tax;
    paid: Tax;
    payDiff: Tax;
  };

  ann2: Record<'A' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'A7' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G1' | 'G2' | 'H' | 'H1' | 'I' | 'J', Tax>;

  ann3: {
    clause9: Tax;
    rcmToPay: Tax;
    rcmToPaySuggested: Tax;
    /** Books RCM not paid on the portal — already inside clause 9 (row 1); a hint, not a default. */
    rcmGap: Tax;
    excessItc: Tax;
    excessItcSuggested: Tax;
    other: Tax;
    /** s.18(6) shortfall on capital goods sold not yet reversed in the year (Annexure-5). */
    cg186: Tax;
    /** Rule 42 / 43 reversal still due with its interest u/s 50 (the Rule 42 working, input side). */
    rule4243: Tax;
    /** ITC on kasar / vatav, discounts and write-offs to pay back (DRC-03 / next FY GSTR-3B) with its interest u/s 50 (writeOffItc.ts), input side. */
    writeOff: Tax;
    /** Books-vs-portal lines closed as "Paid through DRC-03" above what each side carries (18 Dec 2026), both sides. */
    drc03Bvp: Tax;
    /** Previous FY's excess tax adjusted this year, taken off (negative; docs §62). */
    prevExcess: Tax;
    /** GSTR-9C Tables 11 and 16: additional amount payable above clause 9 / row 3 (Payables c11 + c16), both sides. */
    c9c: Tax;
    /** Rule 86B shortfall in cash with its interest u/s 50 (Payables r86b + r86bInterest, output side). */
    r86b?: Tax;
    /** Interest u/s 50 the working found by itself: late GSTR-3Bs, tax paid late or unpaid, s.18(6), excess ITC (docs §81). */
    autoInterest: Tax;
    total: Tax; // signed, as the Excel's D46: payables.output.net + payables.input.net
    payable: Tax; // = payables.totals.payable: MAX(net, 0) per side and head
    excessPaid: Tax; // MIN(net, 0) per side and head, shown positive
    /** Set off so far — the payable register (DRC-03 imported / GSTR-3B effect), both sides. */
    alreadyPaid: Tax;
    balance: Tax; // = payables.totals.balance: MAX(payable − set off, 0) per side and head
  };

  /**
   * The same payables disclosed output-wise and input-wise (no netting across
   * the two), and how much of each is set off. Heads are never netted either.
   */
  payables: Record<'output' | 'input', PayableSideWorking> & {
    totals: { payable: Tax; setOff: Tax; balance: Tax };
    /** A shortfall a working computes that Payables does not carry (Rule 42 with its switch off): shown as a warning. */
    /** `why`: interest the working found but does not add: 'pull' = a pull settles it, 'locked' = found after the lock. */
    notCarried: Array<{ key: string; label: string; value: Tax; why?: 'pull' | 'locked' }>;
    /** The interest the working found by itself (autoInterest.ts); null until its sources are read. */
    autoInterest: AutoInterest | null;
    /** Books-vs-portal lines closed as "Paid through DRC-03", with the tax of each (beside the payable, not added). */
    drc03Lines: Array<{ key: string; step: StepKey; label: string; tax: Tax }>;
    /** Their tax with each difference counted once: a month line and the year line of the same ITC / output tax are one difference (bvpRule.ts drc03TaxOnce). */
    drc03Tax: Tax;
  };

  gstr9c: {
    t5: { A: number; P: number; Q: number; R: number; rows: Record<string, number>; /** 5O: the part that is capital goods sold outside the P&L. */ OCg: number };
    /** Builder clients: the advance roll-forward of the year (null = not used). */
    builderAdv: BuilderRollForward | null;
    t7: { A: number; B: number; C: number; D: number; D1: number; E: number; F: number; G: number };
    t9: {
      rows: Record<string, RateWiseRow>;
      /** true = the row is not overridden (shows the books figure, or 0 when books have none). */
      derived: Record<string, boolean>;
      /** Where a rate row's figure comes from. */
      source: Record<string, 'sales' | 'rcm' | 'sales+rcm' | 'none' | 'typed'>;
      P: RateWiseRow;
      Q: Tax;
      R: Tax;
    };
    /** Tables 11 and 16: typed over, else filled with what Payables shows unpaid (c9Additional.ts). */
    t11: C9Additional['t11'];
    t16: C9Additional['t16'];
    /** Tables 11 and 16 are filled by the working (false: GSTR-9 only, or locked before C9_AUTO_FROM). */
    addAuto: boolean;
    t12: { A: Tax; B: Tax; C: Tax; D: Tax; E: Tax; F: Tax };
    /** 12B / 12C follow GSTR-9 Table 6A1 / 13 less 12 (false: locked before C9_ITC12_FROM, or an FY whose form has no 6A1). */
    itc12: { on: boolean; from: { B: 'filed' | 'working'; C: 'filed' | 'working' }; autoReason: string | null; /** What 12C nets, when Table 12 holds something and 12C is not typed. */ net12C: string | null };
    /** Table 13 as filed: the working's own reason for 12B, then the typed text. */
    t13Reasons: string;
    /** Table 15 as filed: the working's own reason for 14T, then what a person wrote. */
    t15Reasons: string;
    /** What each reasons table (6, 8, 10, 13, 15) left blank reads from the same difference elsewhere (docs §55); '' = nothing. */
    sharedReasons: Record<Gstr9cReasonField, string>;
    t14: { rows: Record<string, ValTax>; R: ValTax; S: Tax; /** S − R, as the form reads (the firm's sheet `c14.T` is R − S). */ T: Tax; autoReason: string | null };
    /** The computed value of every "computed unless typed" 9C cell, whether or not it is overridden. */
    defaults: {
      t5A: number;
      /** 5O's capital goods part when not typed: sale value outside the P&L (Annexure-5). */
      t5OCg: number;
      t5Q: number;
      t7: { B: number; C: number; D: number; D1: number; F: number };
      t9: Record<string, RateWiseRow>;
      t9Q: Tax;
      t12: { A: Tax; B: Tax; C: Tax };
    };
    /**
     * The GSTR-9 the portal checks 5Q and 9Q against: as filed when typed (Gstr9cDoc.filedG9),
     * else the working's. `missing` = a 9C client without the filed figures: verify, lock and
     * the portal JSON wait for them.
     */
    g9Tie: {
      /** What 5Q / 9Q / 7F / 12E (and 14S) hold: the filed GSTR-9 when pulled, else the working's. */
      turnover: number; paid: Tax; taxable: number; itc: Tax;
      working: { turnover: number; paid: Tax; taxable: number; itc: Tax };
      filed: { turnover: number | null; paid: Tax | null; taxable: number | null; itc: Tax | null };
      missing: boolean;
      /** Locked before 10 Dec 2026: 5Q / 9Q were typed from the filed return (filedG9), 7F / 12E from the working. */
      legacy: boolean;
      /** The pulled filed GSTR-9 these came from (ctx.filedG9), or null when none is pulled. */
      pull: { pulledAt: string | null; arn: string | null; filedDate: string | null; unread: string[] } | null;
    };
  };

  notice: {
    outward: Record<'r1' | 'r2' | 'r3' | 'r4' | 'r5' | 'r6' | 'r7' | 'r8' | 'r9' | 'r10' | 'r11', Tax>;
    inward: Record<'r1' | 'r2' | 'r3' | 'r4' | 'r5' | 'r6' | 'r7' | 'r8' | 'r9', Tax>;
    /** What each overridable row shows when not typed (GSTR-9 Tables 15/16, Annexure-4, as-filed 3B). */
    defaults: Record<'deemed' | 'unreturned' | 'pending' | 'prev8C' | 'ineligible4D' | 'itcUsed4A5' | 'reversed4B2', Tax>;
  };

  /** Which months have 3B figures in the working: any figure, output side, ITC side. */
  monthsPresent: Record<MonthKey, { any: boolean; out: boolean; itc: boolean }>;
  /** The months the client was active (ctx.activeMonths; all twelve when not limited). */
  activeMonths: MonthKey[];
  /** Months outside the active period that still hold books or GSTR-3B figures. */
  outsidePeriod: MonthKey[];
  /** Quarter-end months whose quarterly GSTR-3B (QRMP) is compared with three months of books, per side. */
  quarterly: { out: MonthKey[]; itc: MonthKey[]; rcm: MonthKey[] };
  /** Capital goods sold in the year — s.18(6) (Annexure-5, capitalGoods.ts). */
  cg: CgYearSummary;
  diffs: DiffLine[];
  openCount: number;
  /** ITC on kasar / vatav, discounts received and balances written off (writeOffItc.ts). */
  writeOff: WriteOffSummary;
  /** Lines not tied yet (open, or DRC-03 not set off): stop the GSTR-9C JSON, and Verify / Lock of a GSTR-9-only client (bvpRule.ts). */
  untiedCount: number;
  stepOpen: Record<StepKey, number>;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const MONTH_LABEL: Record<MonthKey, string> = {
  apr: 'Apr', may: 'May', jun: 'Jun', jul: 'Jul', aug: 'Aug', sep: 'Sep',
  oct: 'Oct', nov: 'Nov', dec: 'Dec', jan: 'Jan', feb: 'Feb', mar: 'Mar',
};

export const EXPENSE_HEAD_LABEL: Record<ExpenseHead, string> = {
  purchases: 'A · Purchases',
  freight: 'B · Freight / carriage',
  power_fuel: 'C · Power and fuel',
  imported_goods: 'D · Imported goods (incl. from SEZ)',
  rent_insurance: 'E · Rent and insurance',
  goods_lost: 'F · Goods lost, stolen, destroyed, gifted',
  royalty: 'G · Royalty',
  employees_cost: "H · Employees' cost",
  conveyance: 'I · Conveyance charges',
  bank_charges: 'J · Bank charges',
  entertainment: 'K · Entertainment charges',
  stationery: 'L · Stationery (incl. postage)',
  repair_maintenance: 'M · Repair and maintenance',
  other_misc: 'N · Other miscellaneous expenses',
  capital_goods: 'O · Capital goods',
  other2: 'Q · Any other expense 2',
};

/** 9C Table 14 row letter of each head (P is RCM, R total). */
export const EXPENSE_HEAD_ROW: Record<ExpenseHead, string> = {
  purchases: 'A', freight: 'B', power_fuel: 'C', imported_goods: 'D', rent_insurance: 'E', goods_lost: 'F',
  royalty: 'G', employees_cost: 'H', conveyance: 'I', bank_charges: 'J', entertainment: 'K', stationery: 'L',
  repair_maintenance: 'M', other_misc: 'N', capital_goods: 'O', other2: 'Q',
};

export const OUTWARD_CATEGORY_LABEL: Record<OutwardCategory, string> = {
  b2b: 'B2B (4B)',
  b2c: 'B2C (4A)',
  exp_wp: 'Export with tax (4C)',
  sez_wp: 'SEZ with tax (4D)',
  deemed: 'Deemed export (4E)',
  at: 'Advances, tax paid (4F)',
  ecom: 'E-commerce operator u/s 9(5) (4G1)',
  dr_nt: 'Debit notes (4J)',
};

export const NON_TAX_NATURE_LABEL: Record<NonTaxNature, string> = {
  export_wo: 'Export without tax (5A)',
  sez_wo: 'SEZ without tax (5B)',
  rcm_outward: 'Reverse charge — recipient pays (5C)',
  ecom_95: 'E-commerce operator pays u/s 9(5) (5C1)',
  exempt: 'Exempted (5D)',
  nil: 'Nil rated (5E)',
  non_gst: 'Non-GST / no supply (5F)',
  not_in_gstr9: 'Not reportable in GSTR-9',
};

// ---------------------------------------------------------------------------
// The computation
// ---------------------------------------------------------------------------

const portalMonthPresent = (docs: AnnualReturnDocs, m: MonthKey): boolean => {
  const pm: PortalMonth = docs.portal.months[m];
  const meta = docs.portal.monthMeta[m];
  return (
    !!meta?.source ||
    isNonZeroT(pm.outTax) ||
    isNonZeroT(pm.itcExclRcm) ||
    isNonZeroV(pm.rcm) ||
    isNonZeroT(pm.itc4aTotal)
  );
};

export const gstr9PortalPresent = (docs: AnnualReturnDocs): boolean => {
  const g = docs.portal.gstr9;
  if (docs.portal.gstr9Meta?.source) return true;
  return (
    Object.values(g.table4).some((v) => isNonZeroV(v)) ||
    isNonZeroT(g.t6A) ||
    isNonZeroT(g.t8A) ||
    TABLE9_HEADS.some((h) => g.table9[h].payable || g.table9[h].cash || g.table9[h].itcI || g.table9[h].itcC || g.table9[h].itcS)
  );
};

export function computeWorkings(saved: AnnualReturnDocs, ctx: WorkspaceContext): Workings {
  // A builder on the no-ITC scheme takes no ITC on RCM, whatever table a row is set to (docs §63).
  const noItc = noItcRule(ctx);
  const docs = noItc ? { ...saved, rcm: { ...saved.rcm, categories: rcmWithoutItc(saved.rcm.categories) } } : saved;
  const tol = Math.max(0, num(docs.settings.tolerance));
  // A copy: the year's input reason is read as if written after last year's ITC came off the 3B (withoutLastYear).
  const J = { ...(docs.justifications.lines || {}) };
  const filed = docs.portal;
  const monthsPresent = byMonth((m) => portalMonthPresent(docs, m));
  // Per side: a pulled/filed 3B counts for every figure in the month (a filed zero is a real zero);
  // a hand-typed month only for the figures actually typed or non-zero on that side.
  const sidePresent = (m: MonthKey, field: 'outTax' | 'itcExclRcm'): boolean => {
    const src = filed.monthMeta[m]?.source;
    if (src && src !== 'manual') return true;
    if (isNonZeroT(filed.months[m][field])) return true;
    const prefix = `months.${m}.${field}.`;
    return Object.keys(filed.manual || {}).some((k) => k.startsWith(prefix));
  };
  const outPresent = byMonth((m) => sidePresent(m, 'outTax'));
  const itcPresent = byMonth((m) => sidePresent(m, 'itcExclRcm'));
  // POSITION (Kunal, 31 Dec 2026; docs §69): a Partial-ITC builder's reversal at a full or partial BU is entered once
  // (buReversal.ts) and is taken out of the GSTR-3B of its month before anything is compared or worked on it: 4(B)(1)
  // less what is in it, 4(A) with what was netted inside it put back. Below, `P` is the GSTR-3B without it, and `filed`
  // the GSTR-3B as filed. GSTR-9 6A stays as filed.
  const buMonth = (m: MonthKey): BuMonth => ({
      present: itcPresent[m], itc4a: filed.months[m].itc4aTotal, itc4b1: filed.months[m].itc4b1, itc4b2: filed.months[m].itc4b2,
      ratio: carpetRatioOn(ctx.builderCarpet, lastDayOf(periodOfMonth(ctx.financialYear, m))).ratio,
      other: tin(docs.gstr9.r42?.months?.[m]?.t3 ?? null),
      posted: (ctx.builderReversals ?? []).some((w) => w.postingPeriod === periodOfMonth(ctx.financialYear, m)),
  });
  const buClient = !!ctx.partialItcBuilder && !ctx.noItcBuilder;
  const bu: BuYear | null = buClient && docs.duties_input.buReversals?.length ? readBuReversals(docs.duties_input.buReversals, buMonth, tol) : null;
  const buOn = !!bu && isNonZeroT(bu.total);
  const P: typeof filed = buOn ? {
    ...filed,
    months: byMonth((m) => {
      const pm = filed.months[m];
      const b = bu!.months[m];
      return isNonZeroT(b.all)
        ? { ...pm, itc4b1: subT(pm.itc4b1, b.in4B1), itc4aTotal: addT(pm.itc4aTotal, b.in4A5), itcExclRcm: addT(pm.itcExclRcm, b.all) } : pm;
    }),
    gstr9: isNonZeroT(filed.gstr9.t6A) ? { ...filed.gstr9, t6A: addT(filed.gstr9.t6A, bu!.in4A5) } : filed.gstr9,
  } : filed;
  const buNetted = buOn ? bu!.in4A5 : tax();
  const buEarlier4A5 = buOn ? bu!.earlier4A5 : tax();
  const anyMonthPresent = FY_MONTHS.some((m) => monthsPresent[m]);
  // The client's active months (part-year working, activePeriod.ts); all twelve when not limited.
  const active: MonthKey[] = ctx.activeMonths?.length ? FY_MONTHS.filter((m) => ctx.activeMonths!.includes(m)) : [...FY_MONTHS];
  // QRMP: a quarterly GSTR-3B is filed for the quarter's last month only. For a quarterly client, a
  // quarter whose last month has a 3B on a side and whose first two months have none is compared as
  // a quarter: books of the three months against that one 3B (the last month carries the difference).
  const quarterEnds = (present: Record<MonthKey, boolean>): MonthKey[] =>
    QUARTERS.filter(([a, b, c]) => (ctx.quarterlyEnds ? ctx.quarterlyEnds.includes(c) : !!ctx.quarterly)
      && present[c] && !present[a] && !present[b]).map((q) => q[2]);
  const qOut = quarterEnds(outPresent);
  const qItc = quarterEnds(itcPresent);
  const inQuarter = (ends: MonthKey[], m: MonthKey) => QUARTERS.some((q) => ends.includes(q[2]) && q.includes(m));
  const gstr9Present = gstr9PortalPresent(docs);

  // ------------------------------------------------------------ Sales (PL-OUTPUT)
  const salesRows: Record<string, SalesRowCalc> = {};
  let partA = val();
  const byRate: Record<string, ValTax> = {};
  const outwardBooks: Record<OutwardCategory | 'cr_nt', ValTax> = {
    b2b: val(), b2c: val(), exp_wp: val(), sez_wp: val(), deemed: val(), at: val(), ecom: val(), dr_nt: val(), cr_nt: val(),
  };
  docs.sales.partA.forEach((r: SalesRow) => {
    const t = rowTax(r);
    const taxable = num(r.taxable);
    const implied = impliedRate(taxable, t);
    const bucket = salesBucket(r.category, isReturnRow(taxable, t));
    const ret = bucket === 'cr_nt';
    salesRows[r.id] = { id: r.id, tax: t, impliedRate: implied, rateMismatch: rateMismatch(r.rate, implied), isReturn: ret };
    const v = withT(taxable, t);
    partA = addV(partA, v);
    outwardBooks[bucket] = addV(outwardBooks[bucket], ret ? negV(v) : v);
    // GSTR-9C Table 9 is rate-wise tax actually payable: net of returns, keyed by rate; an e-commerce
    // operator's u/s 9(5) supplies (4G1) are their own row, 9K2, whatever the rate.
    const typedRate = r.rate !== null && r.rate !== undefined ? num(r.rate) : null;
    const rateKey =
      salesBucket(r.category, false) === 'ecom' ? ECOM_95_RATE_KEY
        : typedRate !== null && STANDARD_RATES.includes(typedRate) ? String(typedRate) : snapRate(typedRate ?? implied);
    byRate[rateKey] = addV(byRate[rateKey] || val(), v);
  });

  // Capital goods sold (s.18(6), Annexure-5): a sale not in a Sales ledger is added to Table 4 (4B
  // registered buyer, 4A otherwise) and to the 9C Table 9 rate rows. POSITION (§6 item 34).
  const cg = summariseCgYear(ctx.capitalGoods ?? [], ctx.financialYear, { drc03In7H: !!ctx.cgDrc03Legacy });
  outwardBooks.b2b = addV(outwardBooks.b2b, cg.table4.b2b);
  outwardBooks.b2c = addV(outwardBooks.b2c, cg.table4.b2c);
  Object.entries(cg.byRate).forEach(([k, v]) => {
    const r = k === 'unknown' ? null : Number(k);
    const key = r !== null && STANDARD_RATES.includes(r) ? String(r) : snapRate(r);
    byRate[key] = addV(byRate[key] || val(), v);
  });

  const natures: NonTaxNature[] = ['export_wo', 'sez_wo', 'rcm_outward', 'ecom_95', 'exempt', 'nil', 'non_gst', 'not_in_gstr9'];
  const partBByNature = Object.fromEntries(natures.map((k) => [k, { pos: 0, neg: 0 }])) as Record<NonTaxNature, { pos: number; neg: number }>;
  let partBTotal = 0;
  docs.sales.partB.forEach((r) => {
    const a = num(r.amount);
    partBTotal += a;
    const bucket = partBByNature[r.nature] || partBByNature.non_gst;
    if (a < 0) bucket.neg += a;
    else bucket.pos += a;
  });
  const salesTotal = partA.t + partBTotal; // D52
  const auditReportTotal = docs.sales.auditReportTotal === null || docs.sales.auditReportTotal === undefined ? null : num(docs.sales.auditReportTotal);
  const auditDiff = auditReportTotal === null ? null : auditReportTotal - salesTotal; // D56 = D54 − D52

  // ------------------------------------------------------------ Duties & Taxes — Input (needed by PL-INPUT row 73)
  const DI = docs.duties_input;
  const dtiMonths = byMonth<DtiMonthCalc>((m) => {
    const mm = DI.months[m];
    const purchase = tin(mm.purchase);
    const dn = tin(mm.debitNote);
    const sr = tin(mm.suspRev);
    const sr180 = tin(mm.suspRev180);
    const rc = tin(mm.suspReclaim);
    const rc180 = tin(mm.suspReclaim180);
    const net = addT(subT(purchase, dn, sr, sr180), rc, rc180); // U = C − F − I − L + O + R
    const asPer3B = P.months[m].itcExclRcm;
    return { purchase, dn, sr, sr180, rc, rc180, suspNet: subT(addT(sr, sr180), rc, rc180), net, carpet: tax(), after: net, bu: buOn ? bu!.months[m].all : tax(), asPer3B, diff: subT(net, asPer3B) };
  });
  qItc.forEach((e) => {
    const q = QUARTERS.find((x) => x[2] === e)!;
    q.slice(0, 2).forEach((m) => { dtiMonths[m].diff = tax(); });
    dtiMonths[e].diff = subT(addT(...q.map((m) => dtiMonths[m].net)), dtiMonths[e].asPer3B);
  });
  const dtiBooksOf = (m: MonthKey) => {
    const q = qItc.includes(m) ? QUARTERS.find((x) => x[2] === m)! : null;
    return q ? addT(...q.map((k) => dtiMonths[k].after)) : dtiMonths[m].after;
  };
  const lye = tin(DI.lastYearEffect);
  const dtiSum = (k: keyof DtiMonthCalc) => sumMonths(byMonth((m) => dtiMonths[m][k]));
  const dtiNetMonths = dtiSum('net');
  const dtiTotals: DtiMonthCalc = {
    purchase: dtiSum('purchase'),
    dn: dtiSum('dn'),
    sr: dtiSum('sr'),
    sr180: dtiSum('sr180'),
    rc: dtiSum('rc'),
    rc180: dtiSum('rc180'),
    suspNet: dtiSum('suspNet'),
    net: addT(dtiNetMonths, lye), // U22 = SUM(U9:U21)
    carpet: tax(),
    after: addT(dtiNetMonths, lye),
    bu: dtiSum('bu'),
    asPer3B: dtiSum('asPer3B'), // X22 (X9 is blank)
    diff: tax(),
  };
  dtiTotals.diff = subT(dtiTotals.net, dtiTotals.asPer3B); // AA22 = U22 − X22
  const suspendedNet = subT(addT(dtiTotals.sr, dtiTotals.sr180), dtiTotals.rc, dtiTotals.rc180); // I+L−O−R
  const reversals = addT(dtiTotals.sr, dtiTotals.sr180);
  const reclaims = addT(dtiTotals.rc, dtiTotals.rc180);
  // Reversals the GSTR-3B had already left out of 4A (no 4B(2) for them): 7H1 would take them off a second time
  // (25 Dec 2026, itcStop.ts). Quarterly filers are read by quarter. Taken out only when the preparer says so.
  const itcStop = !ctx.itcStopLegacy && !ctx.noItcBuilder;
  const inQItc = new Set<MonthKey>(qItc.flatMap((e) => QUARTERS.find((x) => x[2] === e)!));
  const revPeriods = [...FY_MONTHS.filter((m) => !inQItc.has(m)).map((m) => [m]), ...qItc.map((e) => [...QUARTERS.find((x) => x[2] === e)!])];
  const insideByMonth = itcStop ? reversedInside4A(revPeriods.map((ms) => ({
    fetched: itcPresent[ms[ms.length - 1]],
    reversed: addT(...ms.map((m) => addT(dtiMonths[m].sr, dtiMonths[m].sr180))),
    rev4B2: addT(...ms.map((m) => P.months[m].itc4b2)),
    booksNet: addT(...ms.map((m) => dtiMonths[m].net)),
    // With a BU reversal the two are put before the residential-area reversal, which the books' net does not have off yet.
    asPer3B: addT(...ms.map((m) => addT(dtiMonths[m].asPer3B, buOn ? P.months[m].itc4b1 : tax()))),
  })), tol) : tax();
  // A builder with a BU reversal whose last year's ITC sits in several months: no month ties, the year does. The year is
  // read before the residential-area reversal, so its tolerance is what the tolerance after it comes to (docs §69).
  const buYearRatio = Math.min(0.95, carpetRatioOn(ctx.builderCarpet, lastDayOf(periodOfMonth(ctx.financialYear, 'mar'))).ratio);
  const insideA = itcStop && buOn && !isNonZeroT(insideByMonth) ? reversedInside4A([{
    fetched: true, reversed: reversals, rev4B2: sumMonths(byMonth((m) => P.months[m].itc4b2)), booksNet: dtiTotals.net,
    asPer3B: addT(dtiTotals.asPer3B, sumMonths(byMonth((m) => P.months[m].itc4b1))),
  }], tol / (1 - buYearRatio)) : insideByMonth;
  const insideAOut = itcStop && docs.gstr9.t7.revInside4A ? insideA : tax();
  // Rule 37 (180 days) goes to 7A, the rest to 7H1; a working locked before keeps its rows (§77, rightRows.ts).
  const rowsOn = !ctx.rowsLegacy;
  const revSplit = splitReversals(dtiTotals.sr, dtiTotals.sr180, insideAOut);
  const rev7H1 = rowsOn ? revSplit.h1 : subT(reversals, insideAOut);
  const rev7A = rowsOn ? revSplit.a : tax();

  // ------------------------------------------------------------ RCM
  const rcmCats: Workings['rcm']['categories'] = {};
  const byItcTable: Record<RcmItcTable, ValTax> = { '6C': val(), '6D': val(), '6F': val(), none: val() };
  const rcmCols = { C: { ip: tax(), cg: tax(), is: tax() }, D: { ip: tax(), cg: tax(), is: tax() } } as Record<'C' | 'D', Record<RcmItcType, Tax>>;
  docs.rcm.categories.forEach((cat) => {
    const months = byMonth((m) => rcmCellTax(cat, cat.months?.[m]));
    const total = sumMonthsV(months);
    rcmCats[cat.id] = { months, total };
  });
  // The previous FY's RCM paid by DRC-03 is in no GSTR-3B: its ITC counts here, not its tax.
  const liableCats = docs.rcm.categories.filter((c) => !isPrevDrc03(c));
  const partBMonths = byMonth((m) => addV(...liableCats.map((c) => rcmCats[c.id].months[m])));
  const rcmPartB = sumMonthsV(partBMonths); // RCM D41:G41 — POSITION: all blocks (the sheet's D28:D39 adds only two)
  // RCM 3.1(d) is its own side: a pulled 3B counts (a filed zero is a real zero); a hand-typed
  // month counts only if its RCM figures were typed — typing that month's output 3B doesn't.
  const rcmPresent = byMonth((m) => {
    const src = P.monthMeta[m]?.source;
    if (src && src !== 'manual') return true;
    if (isNonZeroV(P.months[m].rcm)) return true;
    return Object.keys(P.manual || {}).some((k) => k.startsWith(`months.${m}.rcm.`));
  });
  const rcmMonthlyPresent = FY_MONTHS.some((m) => rcmPresent[m]);
  let partASource: Workings['rcm']['partASource'] = 'none';
  let partAMonths = byMonth((m) => P.months[m].rcm);
  let rcmPartA = sumMonthsV(partAMonths);
  if (rcmMonthlyPresent) partASource = 'monthly';
  else if (gstr9Present && isNonZeroV(P.gstr9.table4.rchrg)) {
    partASource = 'gstr9';
    rcmPartA = P.gstr9.table4.rchrg;
    partAMonths = byMonth(() => val());
  }
  // A quarterly GSTR-3B's 3.1(d) holds the quarter's RCM: compared with its three months of books, as output and input tax.
  const qRcm = partASource === 'monthly' && !ctx.rcmMonthwise ? quarterEnds(rcmPresent) : [];
  const rcmBooksOf = (m: MonthKey): ValTax =>
    (qRcm.includes(m) ? addV(...QUARTERS.find((q) => q[2] === m)!.map((k) => partBMonths[k])) : partBMonths[m]);
  const rcmDiffMonths = byMonth((m) => (inQuarter(qRcm, m) && !qRcm.includes(m) ? val() : subV(rcmBooksOf(m), partAMonths[m])));
  const rcmDiff = subV(rcmPartB, rcmPartA);
  // POSITION (25 Dec 2026, Kunal; GSTN FAQ 26): ITC on RCM goes with the payment. What this FY's GSTR-3Bs did not
  // pay is out of every ITC figure below, and is the next FY's ITC; the liability side keeps it (rcmPaid.ts).
  const rcmMissing = partASource === 'monthly'
    ? FY_MONTHS.filter((m) => isNonZeroV(partBMonths[m]) && !rcmPresent[m] && !(!ctx.rcmMonthwise && inQuarter(qRcm, m)))
    : [];
  const rcmGapLines = FY_MONTHS.filter((m) => qRcm.includes(m) || !inQuarter(qRcm, m))
    .map((m) => ({ months: qRcm.includes(m) ? QUARTERS.find((q) => q[2] === m)! : [m], diff: partASource === 'gstr9' ? val() : rcmDiffMonths[m] }));
  const rcmUnpaid: RcmUnpaid = ctx.rcmPaidLegacy ? noUnpaid() : computeRcmUnpaid({
    categories: docs.rcm.categories, figures: rcmCats, diff: rcmDiff, lines: rcmGapLines,
    portalKnown: partASource !== 'none', missing: rcmMissing, tolerance: tol,
  });
  // POSITION (28 Dec 2026, Kunal, §39): the RCM whose ITC counts is Part A itself, what the year's GSTR-3Bs paid on each
  // head, above or below the books alike. A month whose GSTR-3B is not fetched is not nil: its books stand until it is.
  const rcmOnPortal = !ctx.rcmPaidLegacy && !ctx.rcmPortalLegacy && partASource !== 'none';
  const rcmNotFetched = rcmOnPortal ? addV(...rcmMissing.map((m) => partBMonths[m])) : val();
  const rcmPaid = rcmOnPortal
    ? rcmAsPaid({
      categories: docs.rcm.categories, figures: rcmCats, unpaid: rcmUnpaid, target: addV(rcmPartA, rcmNotFetched),
      lines: rcmGapLines.filter((l) => !l.months.some((m) => rcmMissing.includes(m))),
    })
    : { byCategory: {} as Record<string, ValTax>, unplaced: val() };
  const rcmPrevDrc03NoItc = !ctx.rcmPaidLegacy && !ctx.rcmPortalLegacy;
  /** An expense's RCM on which ITC may be taken this FY. */
  const rcmPaidOf = (id: string): ValTax => (rcmOnPortal
    ? rcmPaid.byCategory[id] ?? val()
    : subV(rcmCats[id].total, rcmUnpaid.byCategory[id] ?? val()));
  let rcmUnpaidItc = val();
  let rcmBlockedPaid = val();
  let rcmPrevDrc03 = val();
  docs.rcm.categories.forEach((cat) => {
    if (rcmPrevDrc03NoItc && isPrevDrc03(cat)) return; // paid by DRC-03, not through a GSTR-3B: no ITC
    const tbl: RcmItcTable = cat.itcTable && cat.itcTable in byItcTable ? cat.itcTable : '6C';
    const paid = rcmPaidOf(cat.id);
    if (tbl === 'none') {
      if (isPrevDrc03(cat)) return; // neither a liability of this FY nor ITC
      byItcTable.none = addV(byItcTable.none, rcmOnPortal ? paid : rcmCats[cat.id].total);
      rcmBlockedPaid = addV(rcmBlockedPaid, paid);
      return;
    }
    byItcTable[tbl] = addV(byItcTable[tbl], paid);
    rcmUnpaidItc = addV(rcmUnpaidItc, rcmUnpaid.byCategory[cat.id] ?? val());
    if (isPrevDrc03(cat)) rcmPrevDrc03 = addV(rcmPrevDrc03, paid);
    if (tbl === '6C' || tbl === '6D') {
      const col: RcmItcType = cat.itcType === 'ip' || cat.itcType === 'cg' ? cat.itcType : 'is';
      const k = tbl === '6C' ? 'C' : 'D';
      rcmCols[k][col] = addT(rcmCols[k][col], taxOf(paid));
    }
  });
  // RCM the returns paid with no expense entered: 6C input services, the sheet's default, until the expenses say otherwise.
  if (isNonZeroV(rcmPaid.unplaced) && !ctx.noItcBuilder) {
    byItcTable['6C'] = addV(byItcTable['6C'], rcmPaid.unplaced);
    rcmCols.C.is = addT(rcmCols.C.is, taxOf(rcmPaid.unplaced));
  } else if (ctx.noItcBuilder) {
    byItcTable.none = addV(byItcTable.none, rcmPaid.unplaced);
    rcmBlockedPaid = addV(rcmBlockedPaid, rcmPaid.unplaced);
  }
  // POSITION: RCM paid with no ITC (category "No ITC") is liability only — out of every ITC figure.
  const rcmBlocked = byItcTable.none;
  const rcmEligible = addV(byItcTable['6C'], byItcTable['6D'], byItcTable['6F']);

  const dtiRcmBooks = taxOf(rcmEligible); // U23 = RCM!E41 (ITC only)
  // X23 = RCM!E22: 3.1(d) as paid, less the paid RCM with no ITC, which is not taken in 4A; plus the ITC on the
  // previous FY's RCM paid by DRC-03, which 4A(3) takes and 3.1(d) does not show.
  const dtiRcmPortal = addT(subT(taxOf(rcmPartA), taxOf(rcmBlockedPaid)), taxOf(rcmPrevDrc03));
  const totalItcBooks = addT(dtiTotals.net, dtiRcmBooks); // U24
  const totalItcPortal = addT(dtiTotals.asPer3B, dtiRcmPortal); // X24
  const dtiNet = subT(totalItcBooks, lye); // U26 = U24 − U25

  // ------------------------------------------------------------ Purchases (PL-INPUT)
  const purchaseRows: Record<string, PurchaseRowCalc> = {};
  // Imported goods split by section: a capital-goods ledger is 6E capital goods, any other 6E inputs.
  let importCapitalGoods = val();
  const sections: Record<InputSection, ValTax> = { purchase: val(), expense: val(), capital_goods: val() };
  const byHead: Record<ExpenseHead, ValTax> = Object.fromEntries(
    (Object.keys(EXPENSE_HEAD_LABEL) as ExpenseHead[]).map((h) => [h, val()]),
  ) as Record<ExpenseHead, ValTax>;
  docs.purchases.rows.forEach((r) => {
    const t = rowTax(r);
    const taxable = num(r.taxable);
    const implied = impliedRate(taxable, t);
    const head = resolveHead(r);
    purchaseRows[r.id] = {
      id: r.id,
      tax: t,
      impliedRate: implied === null ? null : Math.round(implied * 100) / 100, // PL-INPUT H: ROUND(…,2)
      rateMismatch: rateMismatch(r.rate, implied),
      head,
    };
    const v = withT(taxable, t);
    sections[r.section] = addV(sections[r.section], v);
    byHead[head] = addV(byHead[head], v);
    if (head === 'imported_goods' && r.section === 'capital_goods') importCapitalGoods = addV(importCapitalGoods, v);
  });
  const totalPl = addV(sections.purchase, sections.expense, sections.capital_goods); // row 71
  const otherAdj = tin(docs.purchases.suspendedOtherAdj); // row 75
  // Row 79: value = D71 − D73 + D77 (D73 is 0: suspended ITC carries no value); tax = 71 − 73 + 77 − 75.
  const netItc = withT(totalPl.t + rcmEligible.t, addT(subT(taxOf(totalPl), suspendedNet, otherAdj), taxOf(rcmEligible)));
  const purchasesDiffVsDt = subT(taxOf(netItc), dtiNet); // row 81 = 79 − 80

  // ------------------------------------------------------------ Duties & Taxes — Output
  const DO = docs.duties_output;
  const dtoMonths = byMonth<DtoMonthCalc>((m) => {
    const sales = tin(DO.months[m].sales);
    const cn = tin(DO.months[m].creditNote);
    const net = subT(sales, cn); // I = C − F
    const asPer3B = P.months[m].outTax;
    return { sales, cn, net, asPer3B, diff: subT(net, asPer3B) }; // O = I − L
  });
  qOut.forEach((e) => {
    const q = QUARTERS.find((x) => x[2] === e)!;
    q.slice(0, 2).forEach((m) => { dtoMonths[m].diff = tax(); });
    dtoMonths[e].diff = subT(addT(...q.map((m) => dtoMonths[m].net)), dtoMonths[e].asPer3B);
  });
  const dtoSum = (k: keyof DtoMonthCalc) => sumMonths(byMonth((m) => dtoMonths[m][k]));
  const dtoTotals: DtoMonthCalc = { sales: dtoSum('sales'), cn: dtoSum('cn'), net: dtoSum('net'), asPer3B: dtoSum('asPer3B'), diff: dtoSum('diff') };
  const dtoAdj = addT(...DO.adjustments.map((a) => tin(a)));
  // I22 = PL-OUTPUT E33 (mapped by head, not column position), plus the output tax on capital goods sold
  // outside the P&L revenue: the Duties & Taxes output ledger carries it, the Sales ledgers do not.
  const dtoAsPerPl = addT(taxOf(partA), cg.outTaxOutsidePl);
  const dtoPlDiff = subT(dtoAsPerPl, dtoTotals.net); // I24 = I22 − I20
  const dtiAdj = addT(...DI.adjustments.map((a) => tin(a)));

  // ------------------------------------------------------------ GSTR-9 Table 4 (portal) and 9-OUTPUT
  // POSITION (§6 position 48): Table 4 is the portal's system-computed figure plus the GSTR-1A
  // effect the Firm Admin types (Outward reco › GSTR-1A effect), where the portal's figure leaves
  // out a GSTR-1A that moved or changed a supply (e.g. exports moved from 4C to 5A). Table 5 is the
  // books' already; its portal cross-check takes the same effect (t5Portal below).
  const G1A = docs.gstr9.g1a;
  const g1aV = (v: Partial<ValTax> | undefined): ValTax => val(num(v?.t), num(v?.i), num(v?.c), num(v?.s), num(v?.x));
  const g1a4 = Object.fromEntries(G1A_T4_KEYS.map((k) => [k, g1aV(G1A?.t4?.[k])])) as Record<G1AT4Key, ValTax>;
  const g1a5 = Object.fromEntries(G1A_T5_KEYS.map((k) => [k, num(G1A?.t5?.[k])])) as Record<G1AT5Key, number>;
  const g1aInUse = G1A_T4_KEYS.some((k) => isNonZeroV(g1a4[k])) || G1A_T5_KEYS.some((k) => Math.abs(g1a5[k]) > 0.004);
  // POSITION (§6 position 49, 17 Dec 2026): Tables 4 to 7 report the year's own values only (the form's
  // instructions). The portal's system-computed Table 4 / 5 sums this FY's GSTR-1s, so a supply of an earlier FY
  // declared in them (e.g. March's supplies in the April return) sits there too; the preparer takes it off on
  // Outward reco › Previous FY supplies. Its tax stays in Table 9 (tax paid in the returns filed during the FY).
  const PY = docs.gstr9.prevFy;
  const py4 = Object.fromEntries(PREV_FY_T4_KEYS.map((k) => [k, g1aV(PY?.t4?.[k])])) as Record<PrevFyT4Key, ValTax>;
  const py5 = Object.fromEntries(PREV_FY_T5_KEYS.map((k) => [k, num(PY?.t5?.[k])])) as Record<PrevFyT5Key, number>;
  const pyInUse = PREV_FY_T4_KEYS.some((k) => isNonZeroV(py4[k])) || PREV_FY_T5_KEYS.some((k) => Math.abs(py5[k]) > 0.004);
  // Tax the earlier FY's supplies carry in Table 4 (credit notes and 4L amendments take it off).
  const pyTax = subT(addT(...PREV_FY_T4_KEYS.filter((k) => k !== 'cr_nt' && k !== 'amd_neg').map((k) => taxOf(py4[k]))), taxOf(py4.cr_nt), taxOf(py4.amd_neg));
  const T4: Record<T4Key, ValTax> = { ...P.gstr9.table4 };
  G1A_T4_KEYS.forEach((k) => { T4[k] = addV(P.gstr9.table4[k], g1a4[k]); });
  // Did the portal's Table 4 (with the GSTR-1A effect, before this entry) carry them at all? Its tax against Table 9's.
  const t4PortalTax = subT(addT(...T4_KEYS.filter((k) => k !== 'cr_nt' && k !== 'amd_neg').map((k) => taxOf(T4[k]))), taxOf(T4.cr_nt), taxOf(T4.amd_neg));
  const p9 = P.gstr9.table9;
  const pyLeftOut = prevFyLeftOut(pyTax, t4PortalTax, tax(num(p9.igst.payable), num(p9.cgst.payable), num(p9.sgst.payable), num(p9.cess.payable)), tol);
  PREV_FY_T4_KEYS.forEach((k) => { T4[k] = subV(T4[k], py4[k]); });
  // POSITION (§6 position 50, 17 Dec 2026, Kunal): a supply of the year the GSTR-1 / 3B never declared may be declared
  // in GSTR-9 Table 4 (the form's note on Part II), its tax paid by DRC-03. Added to Table 4 here and to Table 9's
  // payable below; Table 9 paid stays the 3B's, so the clause-9 difference in Payables still asks the DRC-03.
  const AD = docs.gstr9.addl;
  const ad4 = Object.fromEntries(G1A_T4_KEYS.map((k) => [k, g1aV(AD?.t4?.[k])])) as Record<G1AT4Key, ValTax>;
  const adInUse = G1A_T4_KEYS.some((k) => isNonZeroV(ad4[k]));
  const adTax = subT(addT(...G1A_T4_KEYS.filter((k) => k !== 'cr_nt').map((k) => taxOf(ad4[k]))), taxOf(ad4.cr_nt));
  G1A_T4_KEYS.forEach((k) => { T4[k] = addV(T4[k], ad4[k]); });
  const T5P: Record<T5Key, number> = { ...P.gstr9.table5 };
  G1A_T5_KEYS.forEach((k) => { T5P[k] = num(P.gstr9.table5[k]) + g1a5[k]; });
  PREV_FY_T5_KEYS.forEach((k) => { T5P[k] = num(T5P[k]) - py5[k]; });
  const g4 = {
    A: T4.b2c, B: T4.b2b, C: T4.exp, D: T4.sez, E: T4.deemed, F: T4.at,
    G: rcmPartA, // 4G = RCM!D22 (Part A)
    G1: T4.ecom,
    I: T4.cr_nt, J: T4.dr_nt, K: T4.amd_pos, L: T4.amd_neg,
  } as Record<string, ValTax>;
  g4.H = addV(g4.A, g4.B, g4.C, g4.D, g4.E, g4.F, g4.G, g4.G1);
  g4.M = subV(addV(g4.J, g4.K), g4.I, g4.L); // F20 = J + K − I − L
  g4.N = addV(g4.H, g4.M);

  const X = docs.gstr9.t4BooksExtra;
  const outwardRows: Workings['outward']['rows'] = [
    { key: 'b2c', label: 'B2C', table: '4A', books: outwardBooks.b2c, portal: T4.b2c, diff: val(), subtract: false },
    { key: 'b2b', label: 'B2B', table: '4B', books: outwardBooks.b2b, portal: T4.b2b, diff: val(), subtract: false },
    { key: 'exp', label: 'Exports with payment of tax', table: '4C', books: outwardBooks.exp_wp, portal: T4.exp, diff: val(), subtract: false },
    { key: 'sez', label: 'SEZ with payment of tax', table: '4D', books: outwardBooks.sez_wp, portal: T4.sez, diff: val(), subtract: false },
    { key: 'deemed', label: 'Deemed exports', table: '4E', books: outwardBooks.deemed, portal: T4.deemed, diff: val(), subtract: false },
    // 4F and 4J: the Sales ledgers tagged to them plus the books-side extras typed on the Outward reco step.
    { key: 'at', label: 'Advances (tax paid, invoice not issued)', table: '4F', books: addV(outwardBooks.at, X.at), portal: T4.at, diff: val(), subtract: false },
    { key: 'ecom', label: 'E-commerce operator u/s 9(5)', table: '4G1', books: outwardBooks.ecom, portal: T4.ecom, diff: val(), subtract: false },
    { key: 'dr_nt', label: 'Debit notes', table: '4J', books: addV(outwardBooks.dr_nt, X.dr_nt), portal: T4.dr_nt, diff: val(), subtract: false },
    { key: 'amd', label: 'Net amendments (4K − 4L)', table: '4K−4L', books: subV(X.amd_pos, X.amd_neg), portal: subV(T4.amd_pos, T4.amd_neg), diff: val(), subtract: false },
    { key: 'cr_nt', label: 'Credit notes', table: '4I', books: outwardBooks.cr_nt, portal: T4.cr_nt, diff: val(), subtract: true },
  ];
  outwardRows.forEach((r) => { r.diff = subV(r.books, r.portal); });
  const signedSum = (pick: (r: (typeof outwardRows)[number]) => ValTax) =>
    outwardRows.reduce((acc, r) => (r.subtract ? subV(acc, pick(r)) : addV(acc, pick(r))), val());
  const outwardBooksTotal = signedSum((r) => r.books); // C17 = SUM(C9:C14) − C15
  const outwardPortalTotal = signedSum((r) => r.portal); // I17
  const outwardDiffTotal = subV(outwardBooksTotal, outwardPortalTotal); // D32

  // ------------------------------------------------------------ GSTR-9 Table 5 (books, PL-OUTPUT Part B)
  const pos = (k: NonTaxNature) => partBByNature[k].pos;
  const g5 = {} as Workings['g9']['t5'];
  g5.A = val(pos('export_wo')); // F24 = PL-OUTPUT D41
  g5.B = val(pos('sez_wo')); // F25 = D43
  g5.C = val(pos('rcm_outward'));
  g5.C1 = val(pos('ecom_95'));
  g5.D = val(pos('exempt'));
  g5.E = val(pos('nil'));
  g5.F = val(pos('non_gst')); // F30 = SUM(D44:D48)
  g5.G = addV(g5.A, g5.B, g5.C, g5.C1, g5.D, g5.E, g5.F);
  const t5Neg = natures.filter((k) => k !== 'not_in_gstr9').reduce((s, k) => s + partBByNature[k].neg, 0);
  g5.H = val(-t5Neg); // F32 = −D42 (credit notes, entered as negative rows)
  g5.I = val(num(docs.gstr9.t5Extra.dr_nt));
  g5.J = val(num(docs.gstr9.t5Extra.amd_pos));
  g5.K = val(num(docs.gstr9.t5Extra.amd_neg));
  g5.L = subV(addV(g5.I, g5.J), g5.H, g5.K); // F36 = I + J − H − K
  g5.M = addV(g5.G, g5.L); // F37
  g5.N = subV(addV(g4.N, g5.M), g4.G, g4.G1); // 5N = 4N + 5M − 4G − 4G1 (the sheet types F38)

  // ------------------------------------------------------------ GSTR-9 Table 6 / GSTR 9-INPUT
  const G = docs.gstr9;
  const monthly4A = sumMonths(byMonth((m) => P.months[m].itc4aTotal));
  let t6ASource: Workings['g9']['t6ASource'] = 'none';
  let t6A = tax();
  // Per figure: the GSTR-9 6A when it is there (non-zero or typed), else Σ 4A of the as-filed 3B.
  const t6AFromGstr9 = isNonZeroT(P.gstr9.t6A) || Object.keys(P.manual || {}).some((k) => k.startsWith('gstr9.t6A.'));
  if (t6AFromGstr9) { t6A = P.gstr9.t6A; t6ASource = 'gstr9'; }
  else if (anyMonthPresent && isNonZeroT(monthly4A)) { t6A = monthly4A; t6ASource = 'monthly_3b'; }
  else if (gstr9Present) { t6A = P.gstr9.t6A; t6ASource = 'gstr9'; }
  const t6A1 = G.t6A1 === null || G.t6A1 === undefined ? lye : tin(G.t6A1); // POSITION: defaults to Last Year Effect
  // As filed, 6A is short by the BU reversal netted inside 4(A)(5): the earlier years' part of it leaves with 6A1, as a minus.
  t6A = subT(t6A, buNetted);
  const t6A2 = subT(t6A, t6A1, negT(buEarlier4A5));

  const inputs = byHead.purchases; // 9-INPUT row 9 = 9C row A
  const capitalGoods = byHead.capital_goods; // row 12 = 9C row O
  const importGoods = byHead.imported_goods; // row 11 = 9C row D
  const isd = G.t6G === null || G.t6G === undefined ? P.gstr9.t6G : tin(G.t6G);
  // No-ITC builder: 6A is before reversal, so the RCM the GSTR-3Bs claimed in 4A and reversed stays in 6C (docs §63).
  const rcmItc = noItc
    ? rcmClaimedIn4A(addT(...FY_MONTHS.map((m) => subT(P.months[m].itc4aTotal, P.months[m].itc4b1, P.months[m].itc4b2, P.months[m].itcExclRcm))), taxOf(rcmPartA))
    : taxOf(rcmEligible);
  if (noItc) rcmCols.C.is = rcmItc;
  const inputServicesTaxable = (Object.keys(byHead) as ExpenseHead[])
    .filter((h) => h !== 'purchases' && h !== 'capital_goods' && h !== 'imported_goods')
    .reduce((s, h) => s + byHead[h].t, 0);
  const inputServicesBooks = (Object.keys(byHead) as ExpenseHead[])
    .filter((h) => h !== 'purchases' && h !== 'capital_goods' && h !== 'imported_goods')
    .reduce((acc, h) => addT(acc, taxOf(byHead[h])), tax());
  // 6E and 6F follow the GSTR-3B's own rows, 4(A)(1) and 4(A)(2): what the books' tags put elsewhere moves, no total does (§77).
  const rowMoves = importRows({
    src: rowsOn ? ctx.rowSrc : null, claimed: (m) => P.months[m].itc4aTotal, tagged: taxOf(importGoods), nextYear: rowsOn ? tin(G.t8H1) : tax(),
    rcm: addT(rcmCols.C.is, rcmCols.D.is), services: taxOf(byItcTable['6F']), tolerance: tol,
  });
  const goodsLeft = subT(taxOf(importGoods), rowMoves.goodsOut);
  const E_cg = mapHeads((h) => (goodsLeft[h] < 0 ? num(importCapitalGoods[h]) : Math.min(num(importCapitalGoods[h]), goodsLeft[h])));
  const servicesFromC = mapHeads((h) => Math.min(rowMoves.servicesIn[h], Math.max(rcmCols.C.is[h], 0)));
  // 9-INPUT D10 = D16 − D9 − D12 − D13 − D11 − D14: input services is the balancing figure, so 6O ties to 6A2.
  const balancing = subT(t6A2, taxOf(inputs), taxOf(capitalGoods), rcmItc, goodsLeft, reclaims, isd);
  // RCM paid whose ITC no GSTR-3B claimed is in no row of Table 6: it would push 6B below nil (§78).
  const rcmNever = rowsOn && !noItc
    ? rcmNotClaimed({ src: ctx.rowSrc, claimed: (m) => P.months[m].itc4aTotal, rcm: addT(rcmCols.C.is, rcmCols.D.is, rcmCols.C.ip, rcmCols.D.ip, rcmCols.C.cg, rcmCols.D.cg, taxOf(byItcTable['6F'])), availed: t6A2, balancing, tolerance: tol,
      all4A: addT(...FY_MONTHS.map((m) => P.months[m].itc4aTotal)),
      // The lower of the ITC ledger and the P&L side, before suspended ITC goes out.
      ownBooks: mapHeads((h) => Math.min(dtiTotals.net[h] + reversals[h], num(totalPl[h]) + reclaims[h])) })
    : tax();
  let leftOut = rcmNever;
  ([['C', 'is'], ['D', 'is'], ['C', 'ip'], ['D', 'ip'], ['C', 'cg'], ['D', 'cg']] as const).forEach(([k, col]) => {
    const off = mapHeads((h) => Math.min(leftOut[h], Math.max(rcmCols[k][col][h], 0)));
    rcmCols[k][col] = subT(rcmCols[k][col], off);
    leftOut = subT(leftOut, off);
  });
  const inputServicesTax = addT(balancing, subT(rcmNever, leftOut));
  const inputServices = withT(inputServicesTaxable, inputServicesTax);

  const t6: Workings['g9']['t6'] = {
    A: t6A, A1: subT(t6A1, buEarlier4A5), A2: t6A2,
    B_ip: taxOf(inputs), B_cg: taxOf(capitalGoods), B_is: inputServicesTax,
    C_ip: rcmCols.C.ip, C_cg: rcmCols.C.cg, C_is: subT(rcmCols.C.is, servicesFromC),
    D_ip: rcmCols.D.ip, D_cg: rcmCols.D.cg, D_is: subT(rcmCols.D.is, subT(rowMoves.servicesIn, servicesFromC)),
    E_ip: subT(goodsLeft, E_cg), E_cg,
    F: addT(taxOf(byItcTable['6F']), rowMoves.servicesIn),
    G: isd,
    H: reclaims,
    I: tax(), J: tax(), K: tin(G.t6K), L: tin(G.t6L), M: tin(G.t6M), N: tax(), O: tax(),
  };
  const registeredRcm = rowsOn && ctx.rowSrc?.rcm2b && !noItc
    ? mapHeads((h) => {
      const inD = t6.D_ip[h] + t6.D_cg[h] + t6.D_is[h];
      const gap = Math.min(ctx.rowSrc!.rcm2b![h] - inD, t6.C_ip[h] + t6.C_cg[h] + t6.C_is[h]);
      return gap > tol ? gap : 0;
    }) : tax();
  const rowsCheck: RowsCheck = {
    ...rowMoves, on: rowsOn, rule37: rev7A, registeredRcm, rcmNever,
    unpaidRcm: rowsOn && ctx.rowSrc?.rcm2b ? mapT(subT(ctx.rowSrc.rcm2b, taxOf(rcmPartA)), (v) => (v > tol ? v : 0)) : tax(),
    earlierReclaim: rowsOn ? mapT(reclaimedOfEarlierYears(FY_MONTHS.map((m) => ({
      rev: addT(dtiMonths[m].sr, dtiMonths[m].sr180), reclaim: dtiMonths[m].rc, reclaim180: dtiMonths[m].rc180,
    }))), (v) => (v > tol ? v : 0)) : tax(),
  };
  t6.I = addT(t6.B_ip, t6.B_cg, t6.B_is, t6.C_ip, t6.C_cg, t6.C_is, t6.D_ip, t6.D_cg, t6.D_is, t6.E_ip, t6.E_cg, t6.F, t6.G, t6.H);
  t6.J = subT(t6.I, t6.A2);
  t6.N = addT(t6.K, t6.L, t6.M);
  t6.O = addT(t6.I, t6.N);

  // ------------------------------------------------------------ Table 7
  // ------------------------------------------------------------ Rule 42 (common credit, exempt supplies)
  const R42 = ctx.noItcBuilder && (G.r42?.over42 || G.r42?.over43) ? { ...G.r42, over42: null, over43: null } : G.r42 ?? emptyRule42();
  const r42Tagged: Record<R42Tag, Tax> = { t1: tax(), t2: tax(), t3: tax(), t4: tax(), cg: tax() };
  docs.purchases.rows.forEach((r) => {
    const t = rowTax(r);
    if (r.section === 'capital_goods') { r42Tagged.cg = addT(r42Tagged.cg, t); return; }
    const u = r.use;
    if (u === 't1' || u === 't2' || u === 't3' || u === 't4') r42Tagged[u] = addT(r42Tagged[u], t);
  });
  docs.rcm.categories.forEach((cat) => {
    const tbl: RcmItcTable = cat.itcTable && cat.itcTable in byItcTable ? cat.itcTable : '6C';
    if (tbl === 'none') return; // no credit taken, so none in T
    const t = taxOf(rcmPaidOf(cat.id)); // the ITC of this FY only
    if (cat.itcType === 'cg') { r42Tagged.cg = addT(r42Tagged.cg, t); return; }
    const u = cat.use;
    if (u === 't1' || u === 't2' || u === 't3' || u === 't4') r42Tagged[u] = addT(r42Tagged[u], t);
  });
  const r42Books = { e: 0, f: partA.t };
  docs.sales.partB.forEach((r) => {
    const cls = r.r42 ?? R42_CLASS_DEFAULT[r.nature] ?? 'non_taxable';
    const k = cls === 'non_taxable' && ctx.r42BaseLegacy ? R42_NON_TAXABLE_LEGACY : (R42_CLASS_COUNTS[cls] ?? R42_CLASS_COUNTS.non_taxable);
    const v = (r.r42Value === null || r.r42Value === undefined ? num(r.amount) : num(r.r42Value)) * k.factor;
    if (k.f) r42Books.f += v;
    if (k.e) r42Books.e += v;
  });
  const builderRev = ctx.noItcBuilder ? emptyBuilderReversal() : summariseBuilderReversal(ctx.builderReversals ?? [], ctx.financialYear, { netAcrossWorkings: !!ctx.payDrc03Legacy });
  // ------------------------------------------------------------ Carpet area (builder on Partial ITC)
  // POSITION (position 45, Kunal 18 Dec 2026): a Partial-ITC builder's Rules 42 / 43 go by carpet area per project
  // (Rule 42(1) / 43(1) provisos for para 5(b)); no yearly true-up (Rule 42(2) excepts para 5(b)). The month's
  // carpet reversal is 4(B)(1) as filed less the typed T3 (s.17(5) and other) and the completion working posted
  // then: it reaches 7C / 7D (not 7E), and is kept out of the Rule 42 working's untyped T3. Workings locked before
  // CARPET_FROM keep 7C / 7D / 7E as reviewed.
  const carpetOn = !!ctx.partialItcBuilder && !ctx.noItcBuilder && !ctx.carpetLegacy && R42.carpet !== false;
  const builderPostedBy: Partial<Record<MonthKey, Tax>> = {};
  if (carpetOn) {
    builderRev.workings.forEach((w) => {
      const m = FY_MONTHS.find((k) => periodOfMonth(ctx.financialYear, k) === w.postingPeriod);
      if (!m) return;
      const pos0 = (t: Tax): Tax => ({ i: Math.max(0, t.i), c: Math.max(0, t.c), s: Math.max(0, t.s), x: Math.max(0, t.x) });
      builderPostedBy[m] = addT(builderPostedBy[m] ?? tax(), pos0(w.r42), pos0(w.r43));
    });
  }
  const carpetRevBy = byMonth((m) => (carpetOn
    ? maxT0(subT(P.months[m].itc4b1, tin(R42.months?.[m]?.t3 ?? null), builderPostedBy[m] ?? tax()))
    : tax()));
  const carpetRevYear = sumMonths(carpetRevBy);
  const r42 = computeRule42({
    financialYear: ctx.financialYear,
    quarterly: !!ctx.quarterly,
    doc: R42,
    months: byMonth((m) => ({
      itc: P.months[m].itc4aTotal,
      turnover: P.months[m].turnover ?? null,
      rev4B1: P.months[m].itc4b1,
      rev4B2: P.months[m].itc4b2,
      reclaim4D1: P.months[m].itc4dReclaim,
      filedOn: P.monthMeta?.[m]?.filedDate ?? null,
    })),
    tagged: r42Tagged,
    // POSITION (position 51, 26 Dec 2026): with no yearly true-up a spread of the capital goods credit over the months
    // is never put right, so in carpet mode only assets on the register leave C2, in their invoice month.
    cgByMonth: carpetOn ? carpetCgByMonth(ctx.capitalGoods ?? [], ctx.financialYear) : undefined,
    books: r42Books,
    legacyBase: !!ctx.r42BaseLegacy,
    lateLegacy: !!ctx.lateReversalLegacy,
    builder4B1: addT(builderRev.r42, builderRev.r43, carpetRevYear),
    interestTo: ctx.interestTo,
  });
  const carpetRatios = carpetOn
    ? r42.periods.map((p) => carpetRatioOn(ctx.builderCarpet, lastDayOf(p.period)))
    : [];
  const r42On = (!!R42.enabled || carpetOn) && !ctx.noItcBuilder;
  // POSITION (31 Dec 2026, §72): a final typed over the working counts whether or not the switch or the turnover method is on.
  const on42 = r42On || r42.typedFinal;
  // POSITION (Rule 42 working): 7C is the year's final figure; 7E keeps out only what the GSTR-3Bs reversed under Rule 42.
  // POSITION (position 42): a builder's approved carpet-area reversal posted in this FY's GSTR-3B adds to 7C / 7D
  // and is already in that 4(B)(1); the turnover method may be switched off when all credit is project credit.
  // In carpet mode the turnover method is not used: every credit of the GSTIN is project credit unless tagged
  // T4 (kept) or T2 (reversed in full) on the carpet working.
  const r42Turnover = R42.turnover !== false && !carpetOn;
  // ------------------------------------------------------------ Rule 43 (capital goods in common use)
  // POSITION (position 40): the register's common assets, Tc ÷ 60 a month for 60 months from the invoice,
  // Te at the Rule 42 period's E ÷ F; 7D is Σ Te (no annual re-computation), 7E keeps out what was reversed.
  // In carpet mode E ÷ F is the period's carpet ratio.
  const r43 = computeRule43({
    financialYear: ctx.financialYear,
    quarterly: !!ctx.quarterly,
    doc: R42,
    assets: ctx.capitalGoods ?? [],
    periods: r42.periods.map((p, k) => ({ key: p.key, label: p.label, months: p.months, period: p.period, ratio: carpetOn ? carpetRatios[k].ratio : p.ratio, filedOn: P.monthMeta?.[p.months[p.months.length - 1]]?.filedDate ?? null })),
    postingPeriod: r42.postingPeriod,
    cgTagged: r42.annual.cg,
    lateLegacy: !!ctx.lateReversalLegacy,
    interestTo: ctx.interestTo,
  });
  const on43 = r42On || r43.typedFinal;
  const carpet: CarpetYear | null = carpetOn
    ? computeCarpetYear({
      postingPeriod: r42.postingPeriod,
      interestTo: ctx.interestTo,
      cgNotOnRegister: subT(r42Tagged.cg, r42.annual.cg),
      typed42: typedReversal(R42.over42),
      typed43: typedReversal(R42.over43),
      ratioSource: carpetRatios.length ? carpetRatios[carpetRatios.length - 1].source : 'none',
      periods: r42.periods.map((p, k) => {
        const typed = (f: 'reversed' | 'reversed43') => {
          const vals = p.months.map((m) => R42.months?.[m]?.[f]).filter((v) => v !== null && v !== undefined) as TaxIn[];
          return vals.length ? addT(...vals.map((v) => tin(v))) : null;
        };
        return {
          key: p.key, label: p.label, months: p.months, period: p.period, ratio: carpetRatios[k].ratio,
          c2: p.c2, t2: p.t2, cg: p.cg,
          te: r43.periods[k]?.te ?? tax(),
          reversed: addT(...p.months.map((m) => carpetRevBy[m])),
          reversed42Typed: typed('reversed'),
          reversed43Typed: typed('reversed43'),
          notUtilised: p.notUtilised,
          filedOn: P.monthMeta?.[p.months[p.months.length - 1]]?.filedDate ?? null,
        };
      }),
    })
    : null;
  // POSITION (30 Dec 2026, Kunal; docs §48): the books are compared with the GSTR-3B after the residential-area
  // reversal. The same rule as `due`, worked on the books' own credit (purchase less debit note less suspended ITC, and
  // the RCM ITC the GSTR-3B took), so a reversal alone is never a difference; only ITC claimed more or less than the
  // books allow is. 7C / 7D and Payables stay on the GSTR-3B as filed.
  const carpetBooksOn = !!carpet && !ctx.carpetBooksLegacy;
  let carpetLye = tax();
  let carpetRcm = tax();
  let carpetGross = tax();
  /** 1 less the residential share, for last year's ITC: the GSTR-3B that claimed it reversed that share of it. */
  let keepLye = 1;
  if (carpet && carpetBooksOn) {
    carpet.periods.forEach((p, k) => {
      const last = p.months[p.months.length - 1];
      // A figure typed over the carpet area moves the books' own reversal by the same amount (§72).
      const own = addT(carpetBooksReversal(p, r42.periods.find((x) => x.key === p.key)!, addT(...p.months.map((m) => builderPostedBy[m] ?? tax()))), carpet.typedLess[k]);
      p.months.forEach((m) => {
        const rcm = subT(P.months[m].itc4aTotal, P.months[m].itc4b1, P.months[m].itc4b2, P.months[m].itcExclRcm); // 4A(2) + 4A(3)
        const base = addT(dtiMonths[m].net, rcm);
        const rev = r2T(addT(scaleT(base, p.ratio), m === last ? own : tax()));
        dtiMonths[m].carpet = rev;
        dtiMonths[m].after = subT(dtiMonths[m].net, rev);
        dtiMonths[m].diff = subT(dtiMonths[m].after, dtiMonths[m].asPer3B);
        carpetRcm = addT(carpetRcm, rcm);
      });
    });
    qItc.forEach((e) => {
      const q = QUARTERS.find((x) => x[2] === e)!;
      q.slice(0, 2).forEach((m) => { dtiMonths[m].diff = tax(); });
      dtiMonths[e].diff = subT(dtiBooksOf(e), dtiMonths[e].asPer3B);
    });
    const first = carpet.periods.find((p) => p.months.some((m) => itcPresent[m])) ?? carpet.periods[0];
    const share = first?.ratio ?? 0;
    keepLye = 1 - share;
    carpetLye = r2T(scaleT(lye, share));
    carpetRcm = r2T(scaleT(subT(dtiRcmBooks, carpetRcm), carpet.periods[carpet.periods.length - 1]?.ratio ?? 0));
    carpetGross = r2T(subT(addT(...FY_MONTHS.map((m) => subT(P.months[m].itc4aTotal, P.months[m].itc4b2))), totalItcBooks));
    dtiTotals.carpet = addT(dtiSum('carpet'), carpetLye);
    dtiTotals.after = subT(dtiTotals.net, dtiTotals.carpet);
    dtiTotals.diff = subT(dtiTotals.after, dtiTotals.asPer3B);
  }
  // POSITION A (position 42, 26 Nov 2026): the builder's reversal reaches 7C / 7D whether or not the Rule 42
  // switch is on, so with it off it adds to the typed 7C / 7D and is kept out of 7E, never counted there.
  // This FY's part of a BU reversal in 4(B)(1) is Rule 42's own: 7C. What is of earlier years is in no row of Table 7.
  const bu7C = buOn ? bu!.this4B1 : tax();
  const t7C = carpet
    ? (R42.final7C && !carpet.typed42 ? tin(R42.final7C) : addT(carpet.t7C, builderRev.r42, bu7C))
    : on42
      ? (R42.final7C && !r42.typedFinal ? tin(R42.final7C) : addT(r42Turnover || r42.typedFinal ? r42.final : tax(), builderRev.r42, bu7C))
      : addT(tin(G.t7.r42), builderRev.r42, bu7C);
  const r42In4B1 = carpet ? addT(carpet.reversed42, builderRev.r42) : on42 ? addT(r42.reversed, builderRev.r42) : addT(tin(G.t7.r42), builderRev.r42);
  const t7D = carpet
    ? (R42.final7D && !carpet.typed43 ? tin(R42.final7D) : addT(carpet.t7D, builderRev.r43))
    : on43
      ? (R42.final7D && !r43.typedFinal ? tin(R42.final7D) : addT(r42Turnover || r43.typedFinal ? r43.final : tax(), builderRev.r43))
      : addT(tin(G.t7.r43), builderRev.r43);
  const r43In4B1 = carpet ? addT(carpet.reversed43, builderRev.r43) : on43 ? addT(r43.reversed, builderRev.r43) : addT(tin(G.t7.r43), builderRev.r43);

  const monthly4B1 = sumMonths(byMonth((m) => P.months[m].itc4b1));
  // POSITION: 3B 4B(1) holds the Rule 38, 42 and 43 reversals as well as s.17(5). 7E defaults to
  // 4B(1) less what is typed in 7A2, 7C and 7D (never below nil), so they are not counted twice;
  // the sheet's 9-INPUT E21 takes all of 4B(1).
  const t7E4B1 = maxT0(subT(monthly4B1, tin(G.t7.r38), r42In4B1, r43In4B1));
  const t7: Record<Table7Key, Tax> = {
    A: addT(tin(G.t7.r37), rev7A), A1: tin(G.t7.r37A), A2: tin(G.t7.r38), B: tin(G.t7.r39), C: t7C, D: t7D,
    E: G.t7.s17_5 === null || G.t7.s17_5 === undefined ? t7E4B1 : tin(G.t7.s17_5),
    F: tin(G.t7.tran1), G: tin(G.t7.tran2),
  };
  const t7H: Workings['g9']['t7H'] = [
    { id: 'h1', description: G.t7.otherDesc || 'Other reversal', tax: rev7H1, computed: true }, // 7H1 = 9-INPUT D20 = D&T I+L
    ...G.t7.otherExtra.map((o) => ({ id: o.id, description: o.description, tax: tin(o), computed: false })),
  ];
  // s.18(6): the shortfall on capital goods sold, unless it was paid as output tax on the invoice (then Table 4).
  if (isNonZeroT(cg.reversal)) t7H.push({ id: 'cg186', description: 'Reversal u/s 18(6): capital goods sold (Annexure-5)', tax: cg.reversal, computed: true });
  const t7I = addT(...(Object.values(t7) as Tax[]), ...t7H.map((h) => h.tax));
  const t7J = subT(t6.O, t7I);

  // ------------------------------------------------------------ ITC reco (GSTR 9-INPUT) rows 25–28
  // POSITION: U26 (net of Last Year Effect) — the sheet reads U24. Less the s.18(6) shortfall in 7H that the
  // books' ITC ledger does not carry yet (Annexure-5), so it is not taken for ITC to be claimed next year.
  // 6A1 is shared out month by month in FY order: each line disposed "Previous FY ITC claimed this year"
  // takes what the earlier ones left (return − books, per head, only where the return claims more).
  /** ITC month lines: 6A1 left for that disposition after earlier months. */
  const prev6a1ByKey: Record<string, Tax> = {};
  let prev6a1Year: { held: Tax; left: Tax; off?: Tax; prevT13: Tax; claimed: Tax } | undefined;
  /** ITC month lines: reversed in that period's GSTR-3B (4B(1) + 4B(2)). */
  const rev3bByKey: Record<string, Tax> = {};
  // The year's total asks, a month's reason being optional (25 Dec 2026, yearTotal.ts, docs §36).
  const yearAsks = !ctx.yearTotalLegacy && !ctx.bvpLegacy;
  /** A reason must run the way its difference does (30 Dec 2026, bvpRule.ts, docs §45). */
  const sideRule = ctx.reasonSideLegacy ? {} : { reasonSide: {} };
  const itcMonths = FY_MONTHS.filter((m) => itcPresent[m]);
  const dtiDiffOf = (m: MonthKey) => withT(0, subT(dtiBooksOf(m), dtiMonths[m].asPer3B));
  // Months whose GSTR-3B is not fetched but whose books hold ITC (the "not fetched" line, dti.no3b) sit outside
  // the year's comparison. When the pulled GSTR-9's 6A (every filed GSTR-3B's 4A, auto-filled by the portal)
  // equals the fetched months' 4A on every head, those GSTR-3Bs claimed no ITC: they join the year's total
  // at nil, so a month's timing reason can lean on them (16 Dec 2026). Otherwise a timing reason names them.
  const dtiMissing = active.filter((m) => !itcPresent[m] && !inQuarter(qItc, m) && isNonZeroT(dtiMonths[m].net));
  const dti3bNilProven = dtiMissing.length > 0 && gstr9Present && isNonZeroT(P.gstr9.t6A)
    && !Object.keys(P.manual || {}).some((k) => k.startsWith('gstr9.t6A.'))
    && maxAbs(withT(0, subT(P.gstr9.t6A, addT(...itcMonths.map((m) => P.months[m].itc4aTotal))))) <= tol + 1e-9;
  const dtiMissingBooks = withT(0, addT(...dtiMissing.map((m) => dtiMonths[m].after)));
  const dtiYear = withT(0, addT(...itcMonths.map((m) => taxOf(dtiDiffOf(m))), ...(dti3bNilProven ? [taxOf(dtiMissingBooks)] : [])));
  // Last year's ITC as the GSTR-3B holds it: after its own residential-area reversal (docs §48).
  const kept6A1 = carpetBooksOn ? r2T(scaleT(t6A1, keepLye)) : t6A1;
  let left6A1 = kept6A1;
  /** What the months' own reasons explain of the input total, and what of the GSTR-3Bs' reversals they use. */
  const dtiExplained: MonthDiff[] = [];
  let rev3bUsed = tax();
  /** Months whose own reason stands, or says it evens out in the year, and is not last year's ITC: no evidence of it (Pride Drugs, 30 Dec 2026, docs §46). */
  const ownReason = new Set<MonthKey>();
  itcMonths.forEach((m) => {
    const key = `dti.${m}`;
    prev6a1ByKey[key] = left6A1;
    const q = qItc.includes(m) ? QUARTERS.find((x) => x[2] === m)! : [m];
    rev3bByKey[key] = addT(...q.map((k) => addT(P.months[k].itc4b1, P.months[k].itc4b2)));
    // The residential-area reversal is off the books already: only the rest of 4B can explain a difference.
    if (carpetBooksOn) rev3bByKey[key] = maxT0(subT(rev3bByKey[key], ...q.map((k) => dtiMonths[k].carpet)));
    const closed = yearAsks ? closedOnItsOwn(J[key], dtiDiffOf(m), true, {
      key, hasTax: true, hasTaxable: false, tol, t10: 0, t11: 0, t12: tin(G.t12), t13: tin(G.t13), rev3b: rev3bByKey[key], prev6a1: left6A1, rowsTogether: 0, ...sideRule,
    }) : null;
    dtiExplained.push({ diff: dtiDiffOf(m), explained: closed });
    // A month's reason is optional, so one that does not hold uses nothing.
    if (!hasDisposition(J[key], 'prev6a1') && (closed || hasDisposition(J[key], 'timing'))) ownReason.add(m);
    if (yearAsks && !closed) return;
    /** A split line's own part of a reason, return − books (18 Dec 2026). */
    const partOf = (d: 'prev6a1' | 'rev3b'): Tax => (hasDisposition(J[key], d) ? negT(partDiffs(J[key], dtiDiffOf(m)).find((p) => p.disposition === d)!.diff) : tax());
    left6A1 = subT(left6A1, maxT0(partOf('prev6a1')));
    rev3bUsed = addT(rev3bUsed, maxT0(negT(partOf('rev3b'))));
  });
  if (dti3bNilProven) dtiExplained.push({ diff: dtiMissingBooks, explained: null });
  let dtiRest = yearResidual(dtiYear, dtiExplained, tol);
  // Last year's ITC taken off the 3B on the year's row, per head (30 Dec 2026, Kunal; docs §46).
  let lastYearOff = tax();
  /** The same with what the months' own reasons put on 6A1. */
  let lastYearOut = tax();
  if (yearAsks) {
    // The total's own 6A1: what the months left, and no more than the GSTR-3Bs up to November (a quarterly filer's
    // October to December return) claimed above the books (s.16(4)).
    const excessToNov = addT(...itcMonths.filter((m) => !(['jan', 'feb', 'mar'] as MonthKey[]).includes(m) && !(m === 'dec' && !qItc.includes(m)) && (ctx.reasonSideLegacy || !ownReason.has(m)))
      .map((m) => maxT0(negT(taxOf(dtiDiffOf(m))))));
    // What the months' own reasons already put on 6A1 is not proof a second time (30 Dec 2026).
    const upToNov = ctx.reasonSideLegacy ? excessToNov : maxT0(subT(excessToNov, subT(kept6A1, left6A1)));
    // A month's excess is net: this year's ITC the same GSTR-3B left out hides part of last year's (Sorath, 29 Dec 2026).
    // The previous FY's filed Table 13 (Annexure-4, clause 13) shows the gross figure, so it counts too, less what the
    // months' own reasons use, and never above the ITC those GSTR-3Bs claimed in all (4A).
    const toNov = itcMonths.filter((m) => !(['jan', 'feb', 'mar'] as MonthKey[]).includes(m) && !(m === 'dec' && !qItc.includes(m)));
    const claimedToNov = scaleT(maxT0(addT(...toNov.map((m) => P.months[m].itc4aTotal))), keepLye);
    const prevT13 = maxT0(subT(scaleT(maxT0(tin(docs.annexures.a4.c13)), keepLye), subT(kept6A1, left6A1)));
    const cap6A1 = (h: 'i' | 'c' | 's' | 'x') => Math.min(left6A1[h], Math.max(upToNov[h], Math.min(prevT13[h], claimedToNov[h])));
    if (!ctx.reasonSideLegacy && !ctx.noItcBuilder) {
      const used = maxT0(subT(kept6A1, left6A1));
      const onMonths = tax(...(['i', 'c', 's', 'x'] as const).map((h) => Math.min(used[h], Math.max(0, kept6A1[h]))) as [number, number, number, number]); // paise over 6A1 are not last year's
      const off = (h: 'i' | 'c' | 's' | 'x') => (left6A1[h] > 0 && dtiRest[h] < -tol ? Math.max(0, cap6A1(h))
        // Typed with a minus: last year's excess, which this year's GSTR-3B left out of its claim.
        : left6A1[h] < -tol && dtiRest[h] > tol ? left6A1[h] : 0);
      lastYearOff = tax(off('i'), off('c'), off('s'), off('x'));
      lastYearOut = addT(onMonths, lastYearOff);
      if (isNonZeroT(lastYearOut)) {
        const was = dtiRest;
        dtiRest = addV(dtiRest, withT(0, lastYearOff));
        left6A1 = subT(left6A1, lastYearOff);
        if (J['dti.year']) J['dti.year'] = withoutLastYear(J['dti.year'], was, dtiRest, withT(0, lastYearOff), dtiYear, withT(0, onMonths));
      }
    }
    prev6a1Year = { held: kept6A1, left: left6A1, off: lastYearOff, prevT13: scaleT(maxT0(tin(docs.annexures.a4.c13)), keepLye), claimed: claimedToNov };
    // Of the proof (the November limit), what the row has already taken off supports no more.
    const capLeft = (h: 'i' | 'c' | 's' | 'x') => (lastYearOff[h] > 0 ? Math.max(0, Math.min(left6A1[h], Math.max(upToNov[h], Math.min(prevT13[h], claimedToNov[h])) - lastYearOff[h])) : cap6A1(h));
    prev6a1ByKey['dti.year'] = tax(capLeft('i'), capLeft('c'), capLeft('s'), capLeft('x'));
    rev3bByKey['dti.year'] = maxT0(subT(addT(...itcMonths.map((m) => rev3bByKey[`dti.${m}`])), rev3bUsed));
    const jy = J['dti.year'];
    if (hasDisposition(jy, 'prev6a1') && maxAbs(dtiRest) > tol) {
      const over = maxT0(negT(partDiffs(jy, dtiRest).find((p) => p.disposition === 'prev6a1')!.diff));
      const have = prev6a1ByKey['dti.year'];
      if (maxAbs(withT(0, maxT0(subT(over, have)))) <= tol + 1e-9) left6A1 = subT(left6A1, over);
    }
  }
  // The previous FY's ITC the books' months hold too (25 Dec 2026, itcStop.ts): the GSTR-3Bs claimed 6A1, so a month
  // whose books leave it out is short by it and is closed as 6A1; whatever 6A1 no month needed is in the books as well
  // (usually among the reclaims). 7J leaves 6A1 out, so the books it is compared with leave the same ITC out.
  const prevFyInBooks = itcStop ? maxT0(left6A1) : tax();
  // 7J leaves last year's ITC out of Table 6 but its residential-area reversal is in 7C, so that share comes off too.
  // A no-ITC builder reverses the whole of it, so the books' ITC after reversal is nil (docs §63).
  const carpetInBooks = noItc ? subT(dtiNet, cg.notInBooks, prevFyInBooks)
    : carpetBooksOn ? addT(dtiSum('carpet'), subT(t6A1, kept6A1), carpetRcm) : tax();
  const buInBooks = buOn ? bu!.thisYear : tax(); // this FY's ITC reversed at a BU: out of 7J, so out of the books too
  // Turnover method: the ITC ledger is before the Rule 42 / 43 reversal and 7J after it, so the reversal alone asks no reason (docs §79).
  const r42InBooks = carpet || ctx.noItcBuilder ? tax() : subT(addT(t7C, t7D), builderRev.r42, builderRev.r43, bu7C);
  const asPerBook = subT(dtiNet, cg.notInBooks, prevFyInBooks, carpetInBooks, buInBooks, r42InBooks);
  const residual = subT(t7J, asPerBook);
  // ITC claimed above the books (7J > books): a gap to explain, not of itself a next-year reversal.
  const t12Suggested = maxT0(residual); // D27 = IF(D23 − D25 > 0, …, 0)
  const t13Suggested = negT(minT0(residual)); // −D28
  // POSITION (7 Dec 2026): Table 12 is the ITC of this FY actually reversed in the next FY's GSTR-3B
  // (Table 4B, April to the s.16(4) cut-off) — a fact read from those returns, so it is typed, like Table 13.
  // The gap above is what to explain: reversed next year (Table 12), paid by DRC-03 (Table 7H, Annexure-3
  // row 3) or a books error. Only a working locked under the old rule (ctx.t12Legacy) still takes
  // MAX(7J − books, 0) as Table 12, so a reviewed working is never changed by this.
  const t12Legacy = !!ctx.t12Legacy;
  const t12Typed = G.t12 !== null && G.t12 !== undefined;
  const t12 = t12Typed ? tin(G.t12) : t12Legacy ? t12Suggested : tax();
  const t12Source: Workings['g9']['t12Source'] = t12Typed ? 'override' : t12Legacy ? 'computed' : 'not_typed';
  // The gap not reversed in the next FY's GSTR-3B: ITC to pay back by DRC-03 (Annexure-3 row 3).
  const gapNotReversed = t12Legacy ? tax() : maxT0(subT(t12Suggested, t12));
  const t13 = tin(G.t13);

  // ------------------------------------------------------------ Table 8
  const t8 = {} as Workings['g9']['t8'];
  t8.A = P.gstr9.t8A;
  // 8B is what the portal fills and locks: from FY 2024-25 "ITC as per sum total of 6(B) above" (Notification
  // 13/2025-CT; GSTN FAQ 18: 6(H) is not part of 8B), before it 6(B) + 6(H) (t8bRule.ts). Locked workings
  // too: the portal fixes 8B and 8D feeds no payable.
  const t8BSixBOnly = t8bSixBOnlyForm(ctx.financialYear);
  const t6B = addT(t6.B_ip, t6.B_cg, t6.B_is);
  t8.B = t8BSixBOnly ? t6B : addT(t6B, t6.H);
  // POSITION: 8C is the ITC of this year's purchases availed next year, i.e. Table 13 less its import of goods, which
  // the form puts in 8H1 and 8G (31 Dec 2026, table8Imports.ts). RCM paid next year is not in Table 13 at all (§33).
  // The sheet nets Table 12 (G83 = G111 − G110), a reversal.
  t8.H1 = tin(G.t8H1);
  const t8CDefault = t8CFrom(t13, t8.H1);
  t8.C = G.t8C === null || G.t8C === undefined ? t8CDefault : tin(G.t8C);
  t8.D = subT(t8.A, t8.B, t8.C);
  t8.E = tin(G.t8E);
  t8.F = tin(G.t8F);
  // 8H = 6E (inputs and capital goods). POSITION: 8G is typed from the bills of entry (ICEGATE); left
  // blank it is 8H + 8H1, so nothing lapses (the sheet: 8G = 8H = 6E inputs, so a typed 8H1 was a negative lapse).
  const t6E = addT(t6.E_ip, t6.E_cg);
  t8.H = tax(t6E.i, 0, 0, t6E.x);
  const t8GDefault = addT(t8.H, tax(t8.H1.i, 0, 0, t8.H1.x));
  t8.G = G.t8G === null || G.t8G === undefined ? t8GDefault : tax(tin(G.t8G).i, 0, 0, tin(G.t8G).x);
  t8.I = subT(t8.G, t8.H, t8.H1);
  t8.J = t8.I;
  t8.K = addT(t8.E, t8.F, t8.J);
  const t8Unsplit = subT(t8.D, t8.E, t8.F);
  const importIn13 = t13Import(docs, t13, t8, tol, !!ctx.t8ImportLegacy);
  const t5PG = num(T5P.zero_rtd) + num(T5P.sez) + num(T5P.rchrg) + num(T5P.ecom_14) + num(T5P.exmt) + num(T5P.nil) + num(T5P.non_gst);
  const t5PL = num(T5P.dr_nt) + num(T5P.amd_pos) - num(T5P.cr_nt) - num(T5P.amd_neg);
  const t5PortalTotals = { G: t5PG, L: t5PL, M: t5PG + t5PL };

  // ------------------------------------------------------------ Table 9
  const T9 = P.gstr9.table9;
  const g4NTax = taxOf(g4.N);
  const headOf: Record<Table9Head, keyof Tax> = { igst: 'i', cgst: 'c', sgst: 's', cess: 'x' };
  const t9 = {} as Workings['g9']['t9'];
  // POSITION: once the portal's Table 9 is in, its payable stands for every head, a nil head included;
  // 4N fills in only while the portal's Table 9 is missing.
  const t9Portal = gstr9Present && TABLE9_HEADS.some((h) => {
    const r = T9[h];
    return num(r.payable) || num(r.cash) || num(r.itcI) || num(r.itcC) || num(r.itcS) || num(r.itcX);
  });
  TABLE9_HEADS.forEach((h) => {
    const row = T9[h];
    const override = G.t9Payable?.[h];
    let payable: number;
    let payableSource: Table9Calc['payableSource'];
    if (override !== null && override !== undefined) { payable = num(override); payableSource = 'override'; }
    else if (t9Portal) { payable = num(row.payable) + adTax[headOf[h]]; payableSource = 'portal'; }
    else { payable = g4NTax[headOf[h]]; payableSource = '4N'; }
    const paid = num(row.cash) + num(row.itcI) + num(row.itcC) + num(row.itcS) + num(row.itcX);
    t9[h] = { payable, payableSource, cash: num(row.cash), itcI: num(row.itcI), itcC: num(row.itcC), itcS: num(row.itcS), itcX: num(row.itcX), paid, diff: payable - paid };
  });
  const t9Other = {} as Workings['g9']['t9Other'];
  (['interest', 'lateFee', 'penalty', 'other'] as const).forEach((k) => {
    const r = T9[k];
    t9Other[k] = { payable: num(r.payable), cash: num(r.cash), diff: num(r.payable) - num(r.cash) };
  });

  const t10 = G.t10;
  const t11 = G.t11;
  const totalTurnover = subV(addV(g5.N, t10), t11); // F112 = F38 + F108 − F109

  // ------------------------------------------------------------ 9C expense-head working (the firm's "GSTR 9C" sheet)
  const c14: Record<string, ValTax> = {};
  c14.A = byHead.purchases; // D8 = PL-INPUT D30 (purchase-section ledgers)
  c14.A1 = withT(0, suspendedNet); // D9 = 0, E9 = PL-INPUT E73
  c14.A2 = subV(c14.A, c14.A1);
  (['freight', 'power_fuel', 'imported_goods', 'rent_insurance', 'goods_lost', 'royalty', 'employees_cost', 'conveyance', 'bank_charges', 'entertainment', 'stationery', 'repair_maintenance', 'other_misc', 'capital_goods'] as ExpenseHead[])
    .forEach((h) => { c14[EXPENSE_HEAD_ROW[h]] = byHead[h]; });
  c14.P = rcmEligible; // D25 = PL-INPUT D77 = RCM with ITC, as paid (§39; the sheet reads RCM Part B)
  const qTagged = byHead.other2;
  const beforeQ = addV(c14.A2, ...['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P'].map((k) => c14[k]));
  c14.Q = subV(netItc, beforeQ); // D26 = PL-INPUT D79 − SUM(D10:D25)
  const qBalancing = subV(c14.Q, qTagged);
  c14.R = addV(beforeQ, c14.Q); // D28
  // Table 14 is eligible ITC: a no-ITC builder has none on any head, the expense values stay (docs §63).
  if (noItc) Object.keys(c14).forEach((k) => { c14[k] = val(c14[k].t); });
  const c14Check = noItc ? val(netItc.t - c14.R.t) : subV(netItc, c14.R); // D30
  // The filed GSTR-9 as pulled from the portal (filedG9Ties.ts): 5Q, 7F, 9Q, 12E and 14S follow it
  // and cannot be typed (10 Dec 2026). A working locked before that keeps its typed figures (g9TieLegacy).
  const g9Legacy = !!ctx.g9TieLegacy;
  const PF = !g9Legacy && ctx.filedG9 && ctx.filedG9.financialYear === ctx.financialYear ? ctx.filedG9 : null;
  const pulledItc = PF?.itc ? tin(PF.itc) : null;
  const c14S = pulledItc ?? t7J;
  const c14T = subT(taxOf(c14.R), c14S); // the firm's sheet: R − S
  // The form (and the 9C offline utility, H25 = H24 − H23): 14T = S − R.
  const t14FormT = subT(c14S, taxOf(c14.R));

  // ------------------------------------------------------------ Annexure-1 (income reco)
  const A = docs.annexures;
  const ann1A = partA; // D8 = PL-OUTPUT D33
  const ann1NonGst = num(A.a1NonGstIncome); // D9
  const ann1B = A.a1SaleReturn; // D10
  // Capital goods sold outside the P&L revenue (Annexure-5): their value and output tax.
  const ann1CG = withT(cg.valueOutsidePl, cg.outTaxOutsidePl);
  const ann1C = subV(addV(ann1A, val(ann1NonGst), ann1CG), ann1B); // D11 = D8 + D9 − D10 (+ capital goods sold)
  const ann1D = rcmPartB; // D12 = RCM!D41
  const ann1E = addV(ann1C, ann1D); // D13
  const ann1F = addV(outwardPortalTotal, rcmPartA); // D14 = 'GSTR 9-OUTPUT'!I17 + RCM!D22
  const ann1G = subV(ann1E, ann1F); // D15
  const ann1Payable = taxOf(ann1E); // D19:D21 (POSITION: SGST from its own head; the sheet copies CGST)
  const ann1Paid = tax(t9.igst.paid, t9.cgst.paid, t9.sgst.paid, t9.cess.paid); // E19:E21 = GSTR-9 J97:J99
  const ann1PayDiff = subT(ann1Payable, ann1Paid); // F19:F21

  // ------------------------------------------------------------ Annexure-2 (ITC reco)
  const ann2 = {} as Workings['ann2'];
  ann2.A = dtiTotals.purchase; // D26 = D&T C22
  ann2.A1 = dtiRcmBooks; // D27 = D&T U23
  ann2.A2 = dtiTotals.dn; // D28 = D&T F22
  ann2.A3 = cg.notInBooks; // s.18(6) shortfall in 7H not in the ITC ledger (Annexure-5)
  ann2.A4 = prevFyInBooks; // the previous FY's ITC the books' months hold too: out of 7J, so out of here (25 Dec 2026)
  ann2.A5 = carpetInBooks; // builder on Partial ITC: the residential-area reversal of the books' ITC (docs §48)
  ann2.A6 = buInBooks; // builder on Partial ITC: this year's ITC reversed at a BU (docs §69)
  ann2.A7 = r42InBooks; // turnover method: Rule 42 / 43 reversal in 7C / 7D (docs §79)
  ann2.B = suspendedNet; // D29
  ann2.C = subT(addT(ann2.A, ann2.A1), ann2.A2, ann2.A3, ann2.A4, ann2.A5, ann2.A6, ann2.A7, ann2.B); // D30
  ann2.D = residual; // D31 = 9-INPUT D27 + D28
  ann2.E = addT(ann2.C, ann2.D); // D32
  ann2.F = t6A; // D33 = GSTR-9 6A
  ann2.G1 = rev7H1; // D34 = 7H1
  ann2.G2 = subT(t7I, rev7H1); // POSITION: rest of Table 7 (7A–7G + other 7H lines) — the sheet leaves it out
  ann2.H = lye; // D35 = D&T U25
  ann2.H1 = buEarlier4A5; // earlier years' ITC reversed at a BU inside 4(A)(5), so inside 6A as a minus
  ann2.I = addT(subT(ann2.F, ann2.G1, ann2.G2, ann2.H), ann2.H1); // D36
  ann2.J = subT(ann2.E, ann2.I); // D37

  // ------------------------------------------------------------ Annexure-3 (DRC-03)
  // Row 1 (clause 9) already compares books payable INCLUDING RCM Part B with Table 9 paid
  // INCLUDING 3.1(d), so books RCM not paid on the portal is already in it. Row 2 is for RCM
  // outside the books; it defaults to nil. rcmGap is shown only as a hint.
  const rcmGap = maxT0(taxOf(rcmDiff));
  const rcmToPaySuggested = tax();
  const rcmToPay = A.a3RcmToPay === null || A.a3RcmToPay === undefined ? rcmToPaySuggested : tin(A.a3RcmToPay);
  // Legacy (locked before 7 Dec 2026): row 3 was prefilled with Table 12. Now: the gap above the books
  // that Table 12 does not show reversed in the next FY's GSTR-3B — the same ITC is never counted in both.
  const excessItcSuggested = t12Legacy ? t12 : gapNotReversed;
  const excessItc = A.a3ExcessItc === null || A.a3ExcessItc === undefined ? excessItcSuggested : tin(A.a3ExcessItc);
  const a3Other = addT(...A.a3Other.map((o) => tin(o)));
  // Payables, output-wise and input-wise (Annexure-3 rows by nature), and their set-offs.
  const liveSetOffs = ctx.setOffs ?? [];
  const setOffOf = (side: 'output' | 'input', method?: 'drc03' | 'gstr3b') =>
    addT(...liveSetOffs.filter((o) => o.side === side && (!method || o.method === method)).map((o) => o.tax));
  const otherOf = (side: 'output' | 'input') => addT(...A.a3Other.filter((o) => (o.side ?? 'output') === side).map((o) => tin(o)));
  const payableSide = (side: 'output' | 'input', components: PayableSideWorking['components']): PayableSideWorking => {
    // A line marked `own` (DRC-03 lines' shortfall, 18 Dec 2026) is owed on its own: an excess elsewhere on the
    // side does not absorb it, so it is added after the netting.
    const netted = addT(...components.filter((c) => !c.own).map((c) => c.value));
    const own = addT(...components.filter((c) => c.own).map((c) => c.value));
    const net = addT(netted, own);
    const payable = addT(maxT0(netted), own);
    const setOffDrc03 = setOffOf(side, 'drc03');
    const setOffGstr3b = setOffOf(side, 'gstr3b');
    const setOff = addT(setOffDrc03, setOffGstr3b);
    return {
      components, net, payable, excess: negT(minT0(netted)), setOffDrc03, setOffGstr3b, setOff,
      balance: maxT0(subT(payable, setOff)), overSetOff: maxT0(subT(setOff, payable)),
    };
  };
  // GSTR-9C Tables 11 and 16 (additional amount payable, 12 Dec 2026): what the 9C declares payable is in
  // Payables. Table 11 is the un-reconciled payment (9R), the same tax as the clause-9 difference, and Table 16
  // the un-reconciled ITC, the same as Annexure-3 row 3: only what the 9C declares above those rows is added,
  // so nothing is counted twice. Workings locked before BVP_FROM keep the earlier register.
  const c9cOn = !ctx.no9c && !ctx.bvpLegacy;
  // Only what a person typed counts here: the rows the working fills come from this register (c9Additional.ts).
  // A row typed over starts from this register, so it is measured against the side's whole tax (RCM, Rule 42 / 43
  // and the rest), not against clause 9 / row 3 alone, or the same tax would be counted twice (24 Dec 2026).
  const c11Tax = c9cOn ? addT(...T11_AUTO_KEYS.map((k) => taxOf(typedT11(docs.gstr9c, k) ?? val()))) : tax();
  const c11Other = c9cOn ? addT(...(['H', 'I', 'J', 'K'] as const).map((k) => taxOf(docs.gstr9c.t11?.[k] ?? val()))) : tax();
  const c16 = Object.fromEntries(T16_AUTO_KEYS.map((k) => [k, typedT16(docs.gstr9c, k) ?? 0]));
  const c16Tax = c9cOn ? tax(c16.C, c16.A, c16.B, c16.D) : tax();
  const c11Extra = ctx.c9AutoLegacy
    ? maxT0(subT(addT(c11Tax, c11Other), maxT0(ann1PayDiff)))
    : addT(maxT0(subT(c11Tax, maxT0(addT(ann1PayDiff, rcmToPay, otherOf('output'))))), c11Other);
  const outputComponents: PayableSideWorking['components'] = [
    { key: 'clause9', label: 'Clause 9 difference — tax payable as per books less paid in GSTR-9 Table 9 (Annexure-3 row 1)', value: ann1PayDiff },
    ...(isNonZeroT(c11Extra) ? [{ key: 'c11', label: 'GSTR-9C Table 11: additional tax payable above what this side already carries', value: c11Extra }] : []),
    { key: 'rcm', label: 'RCM to be paid (Annexure-3 row 2)', value: rcmToPay },
    { key: 'other', label: 'Other payments — output (Annexure-3 row 4)', value: otherOf('output') },
  ];
  // Rule 86B (18 Dec 2026): a month above ₹50 lakh whose output tax was paid more than 99% from the credit
  // ledger, with no exception, owes the shortfall in cash with interest u/s 50. Its own money: an excess paid
  // elsewhere on the output side does not pay it (own), and no DRC-03 line of the books-vs-portal family absorbs
  // it (sameMoney below names only clause 9, Table 11 and row 4). Locked before R86B_FROM: not checked.
  const r86b = ctx.r86bLegacy ? null : computeRule86B({
    financialYear: ctx.financialYear, gstin: ctx.gstin, legalName: ctx.clientName,
    returns: ctx.r86bReturns, refunds: ctx.r86bRefunds, doc: G.r86b ?? null, clientDecision: G.r86bClient ?? null,
    quarterlyEnds: ctx.quarterlyEnds ?? (ctx.quarterly ? ['jun', 'sep', 'dec', 'mar'] : []), activeMonths: ctx.activeMonths,
    interestTo: ctx.interestTo,
  });
  // A client's recorded decision not to pay (gstr9.r86bClient, 25 Dec 2026) keeps the line off Payables; the
  // shortfall stays worked on the card and the paper.
  if (r86b && r86b.carried && isNonZeroT(r86b.shortfall)) {
    outputComponents.push(
      { key: 'r86b', label: 'Rule 86B: output tax paid from the credit ledger above 99% in months above ₹50 lakh, to be paid in cash', value: r86b.shortfall, own: true },
      { key: 'r86bInterest', label: `Interest u/s 50 on the Rule 86B shortfall (each month from its GSTR-3B due date to ${fmtDay(r86b.interestTo)})`, value: r86b.interest, own: true, lines: r86b.interestLines },
    );
  }
  let payOutput = payableSide('output', outputComponents);
  // POSITION (12 Dec 2026): Rule 43 runs on the capital goods register's common-use assets, so its shortfall and
  // interest reach Payables whenever the register holds one in the year, whether or not the Rule 42 switch
  // ("Use for GSTR-9 7C / 7D") is on: the switch decides what 7C / 7D report, not whether the client owes the
  // reversal. POSITION (14 Dec 2026, Kunal): Rule 42 follows the same rule: its still-to-reverse and interest
  // reach Payables with the switch off too (a liability either way; the switch decides only what 7C reports).
  // Workings locked before PAY_R43_FROM keep both on the switch, and those locked before PAY_R42_FROM keep
  // Rule 42 on the switch (flagged "not carried" when off), while locked.
  const r43Carried = !carpetOn && !ctx.noItcBuilder && (r43.typedFinal || (r42Turnover && (r42On || (!ctx.payR43Legacy && r43.commonCount > 0))));
  // With the switch off, a Rule 42 reversal typed in Table 7 (7C) above what the working's periods show as
  // reversed in the GSTR-3Bs means the per-period reversals were never typed: the shortfall would count that
  // reversal again, so it is flagged (type the reversals per period) and not carried.
  const r42Typed7C = tin(G.t7.r42);
  const r42Untyped = !on42 && totalTax(r42Typed7C) > totalTax(r42.reversed) + 0.005;
  const r42Carried = !carpetOn && !ctx.noItcBuilder && (r42.typedFinal || (r42Turnover && !r42Untyped && (r42On || (!ctx.payR43Legacy && !ctx.payR42Legacy))));
  const payNotCarried: Workings['payables']['notCarried'] = [];
  if (!r42Carried && r42Turnover && !ctx.noItcBuilder && !ctx.payR43Legacy) {
    const v = addT(r42.payable, r42.interest);
    if (maxAbs(withT(0, v)) > 0.005) {
      payNotCarried.push({ key: 'r42', label: r42Untyped
        ? 'Rule 42 reversal still due with its interest u/s 50: Table 7C is typed but the Rule 42 working shows less reversed in the GSTR-3Bs; type each period’s reversal (ITC reco › 7C/7D · Rule 42/43) to carry it'
        : 'Rule 42 reversal still due with its interest u/s 50 (ITC reco › 7C/7D · Rule 42/43), working switched off', value: v });
    }
  }
  // Rule 86B with the client's decision not to pay recorded (gstr9.r86bClient, 25 Dec 2026): worked, not carried.
  if (r86b && !r86b.carried && r86b.clientDecision && isNonZeroT(addT(r86b.shortfall, r86b.interest))) {
    payNotCarried.push({ key: 'r86b', label: `Rule 86B shortfall in cash with its interest u/s 50: the client chose not to pay it (mail of ${r86b.clientDecision.mailDate} from ${r86b.clientDecision.mailFrom}); not an exception of the rule`, value: addT(r86b.shortfall, r86b.interest) });
  }
  // ITC on kasar / vatav, discounts received and balances written off (18 Dec 2026, §21): what is paid back by
  // DRC-03 or reversed in the next FY's GSTR-3B reaches Payables once, with its interest u/s 50; what was reversed
  // in this FY's GSTR-3B is checked against 7A / Table 12 only. Other money: never absorbs the DRC-03 lines.
  // Workings locked before WOFF_FROM keep the earlier register while locked.
  const writeOff = summariseWriteOffs({
    financialYear: ctx.financialYear, doc: G.writeOffs, candidates: findCandidates(docs), t7A: t7.A, t12, legacy: !!ctx.woffLegacy, interestTo: ctx.interestTo,
  });
  const woffOn = !ctx.woffLegacy && !ctx.noItcBuilder;
  const lateOnly = (r: { payable: Tax; interest: Tax }) => isNonZeroT(r.interest) && !isNonZeroT(r.payable);
  const inputComponents: PayableSideWorking['components'] = [
    { key: 'excessItc', label: 'Excess ITC claimed as per reconciliation (Annexure-3 row 3)', value: excessItc },
    { key: 'other', label: 'Other payments — input (Annexure-3 row 4)', value: otherOf('input') },
    ...(r42Carried ? [
      { key: 'r42', label: `Rule 42 reversal still due: final for the year${r42.typedFinal ? ' (typed by the firm)' : ''} less reversed in the GSTR-3Bs`, value: r42.payable },
      { key: 'r42Interest', label: lateOnly(r42) ? 'Interest u/s 50 on Rule 42: reversed in the year but late, so only interest for the delay is left' : `Interest u/s 50 on Rule 42 (true-up from 1 April, short months from their due dates) to ${fmtDay(r42.interestTo)}`, value: r42.interest, lines: r42.interestLines },
    ] : []),
    ...(carpet && isNonZeroT(addT(carpet.payable42, carpet.payable43)) ? [
      { key: 'carpet', label: `Rule 42 / 43 by carpet area (para 5(b))${carpet.typed42 || carpet.typed43 ? ', final typed by the firm' : ''}: reversed short in the GSTR-3Bs, not settled by any other month of the year`, value: addT(carpet.payable42, carpet.payable43) },
    ] : []),
    ...(carpet && isNonZeroT(carpet.interest) ? [
      { key: 'carpetInterest', label: `Interest u/s 50 on the carpet-area short reversal (each period from its due date, to the filing of the GSTR-3B that settled it, else to ${fmtDay(carpet.interestTo)})`, value: carpet.interest, lines: carpet.interestLines },
    ] : []),
    ...(r43Carried ? [
      { key: 'r43', label: `Rule 43 reversal still due: ${r43.typedFinal ? 'final for the year (typed by the firm)' : 'Σ Te'} less reversed in the GSTR-3Bs`, value: r43.payable },
      { key: 'r43Interest', label: lateOnly(r43) ? 'Interest u/s 50 on Rule 43: reversed in the year but late, so only interest for the delay is left' : `Interest u/s 50 on Rule 43 (each period from its due date) to ${fmtDay(r43.interestTo)}`, value: r43.interest, lines: r43.interestLines },
    ] : []),
    ...(isNonZeroT(cg.notDone)
      ? [{ key: 'cg186', label: 'Capital goods sold u/s 18(6): shortfall not yet reversed (Annexure-5)', value: cg.notDone }]
      : []),
    ...(isNonZeroT(cg.drc03Payable)
      ? [{ key: 'cg186drc03', label: 'Capital goods sold u/s 18(6): shortfall paid by DRC-03, out of GSTR-9 7H (Annexure-5)', value: cg.drc03Payable }]
      : []),
    ...(woffOn && isNonZeroT(writeOff.payable)
      ? [{ key: 'woff', label: 'ITC on kasar / vatav, discounts and balances written off: paid back by DRC-03 or reversed in the next FY’s GSTR-3B (ITC reco › Write-offs)', value: writeOff.payable }]
      : []),
    ...(woffOn && isNonZeroT(writeOff.interest)
      ? [{ key: 'woffInterest', label: 'Interest u/s 50 on the write-off ITC (from availment to reversal or payment)', value: writeOff.interest, lines: writeOff.interestLines }]
      : []),
  ];
  const c16Extra = maxT0(subT(c16Tax, maxT0(ctx.c9AutoLegacy ? excessItc
    : addT(...inputComponents.filter((c) => !/Interest$/.test(c.key)).map((c) => c.value)))));
  if (isNonZeroT(c16Extra)) {
    inputComponents.splice(1, 0, { key: 'c16', label: 'GSTR-9C Table 16: additional liability for ITC not reconciled, above what this side already carries', value: c16Extra });
  }
  let payInput = payableSide('input', inputComponents);
  let alreadyPaid = addT(payOutput.setOff, payInput.setOff);
  // Annexure-3 is the same register as Payables: the same lines (Rule 42 / 43 and their interest included),
  // the same set-offs, the payable and balance side by side (no netting of output against input).
  // POSITION (§6 item 7): the total stays the sheet's signed D46, payable − excess paid.
  let ann3Rule4243 = addT(...payInput.components.filter((c) => /^(r4[23]|carpet)/.test(c.key)).map((c) => c.value));
  let ann3Total = addT(payOutput.net, payInput.net); // D46 (+ s.18(6) not yet reversed, + Rule 42 / 43 still due)
  let ann3Payable = addT(payOutput.payable, payInput.payable);
  let ann3Excess = addT(payOutput.excess, payInput.excess);
  let ann3Balance = addT(payOutput.balance, payInput.balance);

  // ------------------------------------------------------------ GSTR-9C official tables
  const C = docs.gstr9c;
  const t5ADefault = auditReportTotal ?? salesTotal;
  const t5A = C.t5A === null || C.t5A === undefined ? t5ADefault : num(C.t5A);
  const t5Rows: Record<string, number> = { A: t5A };
  GSTR9C_T5_KEYS.forEach((k) => { t5Rows[k] = num(C.t5[k]); });
  // Builder clients: the advance roll-forward fills 5B, 5C, 5H, 5I, 5J and 5O.
  const builderAdvDoc = normalizeBuilderAdv(C.builderAdv);
  const builderAdv = builderAdvDoc ? rollForward(builderAdvDoc) : null;
  if (builderAdv) {
    (Object.keys(builderAdv.t5) as Array<keyof typeof builderAdv.t5>).forEach((k) => { t5Rows[k] = builderAdv.t5[k]; });
  }
  // 5O "reasons not listed above" also carries capital goods sold outside the P&L revenue (Annexure-5),
  // the register's figure unless typed (t5OCg). POSITION (§6 item 37).
  const t5OCgDefault = cg.valueOutsidePl;
  const t5OCg = C.t5OCg === null || C.t5OCg === undefined ? t5OCgDefault : num(C.t5OCg);
  t5Rows.O += t5OCg;
  const t5P = GSTR9C_T5_KEYS.reduce((s, k) => s + (GSTR9C_T5_SUB.includes(k) ? -t5Rows[k] : t5Rows[k]), t5A);
  // The GSTR-9 as filed (typed from its summary): the portal checks 5Q and 9Q against it, not the working.
  // Legacy (locked before 10 Dec 2026): typed in the 5Q / 9Q cells (the first layout's separate box is still read).
  const FG = g9Legacy ? C.filedG9 ?? null : null;
  const filedTurnover = !g9Legacy ? PF?.turnover ?? null
    : FG && FG.turnover !== null && FG.turnover !== undefined ? num(FG.turnover)
    : FG && FG.t5N !== null && FG.t5N !== undefined ? num(FG.t5N) + num(FG.t10) - num(FG.t11) : null;
  const t5QDefault = filedTurnover ?? totalTurnover.t;
  // Only a legacy working reads a typed-over 5Q; otherwise it is the filed GSTR-9's (or, until pulled, the working's).
  const t5Q = !g9Legacy || C.t5Q === null || C.t5Q === undefined ? t5QDefault : num(C.t5Q);
  const filedTaxable = PF?.taxable ?? null;
  const pick = (v: number | null | undefined, d: number) => (v === null || v === undefined ? d : num(v));
  // Net of Part B credit notes: 7A (= 5P) starts from turnover that is already net of them.
  const netNature = (k: NonTaxNature) => partBByNature[k].pos + partBByNature[k].neg;
  const t7Default = {
    B: netNature('exempt') + netNature('nil') + netNature('non_gst'),
    C: netNature('export_wo') + netNature('sez_wo'),
    D: netNature('rcm_outward'),
    D1: netNature('ecom_95'),
    F: filedTaxable ?? g4.N.t - g4.G.t - g4.G1.t + t10.t - t11.t,
  };
  const workingTaxable = g4.N.t - g4.G.t - g4.G1.t + t10.t - t11.t;
  const c7 = {
    A: t5P,
    B: pick(C.t7.B, t7Default.B),
    C: pick(C.t7.C, t7Default.C),
    D: pick(C.t7.D, t7Default.D),
    D1: pick(C.t7.D1, t7Default.D1),
    E: 0,
    F: g9Legacy ? pick(C.t7F, t7Default.F) : t7Default.F,
    G: 0,
  };
  c7.E = c7.A - c7.B - c7.C - c7.D - c7.D1;
  c7.G = c7.F - c7.E;

  const rateKeyFor: Record<string, Gstr9cT9RateKey> = { [ECOM_95_RATE_KEY]: 'K2', '5': 'A', '6': 'B1', '12': 'C', '18': 'E', '28': 'G', '40': 'H1', '3': 'I', '0.25': 'J', '0.1': 'K' };
  const rcKeyFor: Record<string, Gstr9cT9RateKey> = { '5': 'B', '12': 'D', '18': 'F', '28': 'H', '40': 'H2' };
  const derivedT9: Partial<Record<Gstr9cT9RateKey, RateWiseRow>> = {};
  const t9Source: Record<string, 'sales' | 'rcm' | 'sales+rcm' | 'none' | 'typed'> = {};
  const markSource = (k: string, src: 'sales' | 'rcm') => {
    const cur = t9Source[k];
    t9Source[k] = !cur || cur === src ? src : 'sales+rcm';
  };
  Object.entries(byRate).forEach(([rate, v]) => {
    const k = rateKeyFor[rate] ?? 'K1';
    derivedT9[k] = addV(derivedT9[k] || val(), v);
    markSource(k, 'sales');
  });
  liableCats.forEach((cat) => {
    const k = rcKeyFor[String(num(cat.rate))] ?? 'K1';
    derivedT9[k] = addV(derivedT9[k] || val(), rcmCats[cat.id].total);
    markSource(k, 'rcm');
  });
  const c9rows: Record<string, RateWiseRow> = {};
  const c9derived: Record<string, boolean> = {};
  const c9defaults: Record<string, RateWiseRow> = {};
  GSTR9C_T9_RATE_KEYS.forEach((k) => {
    const o = C.t9[k];
    c9derived[k] = o === null || o === undefined;
    c9defaults[k] = derivedT9[k] || val();
    c9rows[k] = c9derived[k] ? c9defaults[k] : { ...val(), ...o };
    t9Source[k] = c9derived[k] ? t9Source[k] ?? 'none' : 'typed';
  });
  GSTR9C_T9_OTHER_KEYS.forEach((k) => { c9rows[k] = withT(0, C.t9Other[k] || tax()); });
  const c9P = addV(...Object.values(c9rows));
  // POSITION (26 Dec 2026): 9Q is GSTR-9 Table 9's tax PAYABLE plus Table 14's differential tax paid on
  // Tables 10 / 11, per head, as the form's instruction and the 9C utility's help say ("the amount payable as
  // declared in Table 9"; the row label alone says "paid"). Table 9 paid was taken from 24 Oct 2026; the two
  // are equal unless the payable is edited. Table 14 is in it: the portal refused a 9C without it (27 Nov 2026).
  const T14 = table14(G.t14, taxOf(t10), taxOf(t11)); // payable as the portal works it out, minus included (docs §73)
  const t14Paid = tax(T14.igst.paid, T14.cgst.paid, T14.sgst.paid, T14.cess.paid);
  const g9For9Q = addT(tax(t9.igst.payable, t9.cgst.payable, t9.sgst.payable, t9.cess.payable), t14Paid);
  const filedPaid = !g9Legacy ? (PF?.paid ? tin(PF.paid) : null)
    : FG && FG.paid ? tin(FG.paid) : FG && FG.paid9 ? addT(tin(FG.paid9), tin(FG.paid14 ?? tax())) : null;
  const c9QDefault = filedPaid ?? g9For9Q;
  const c9Q = !g9Legacy || C.t9Q === null || C.t9Q === undefined ? c9QDefault : tin(C.t9Q);
  const c9R = subT(c9Q, taxOf(c9P));

  // POSITION (25 Dec 2026, Kunal; c9Itc12.ts): 12B is GSTR-9 Table 6A1 and 12C is Table 13 less Table 12, from the
  // filed GSTR-9 once pulled. 12E (7J) leaves 6A1 out, so 12F carries 12B and Table 13 says why (GSTN FAQ 28). Before, and for
  // a form with no 6A1, 12B was the last-year effect not already in 6A1.
  const itc12On = !ctx.c9Itc12Legacy && hasTable6A1(ctx.financialYear);
  const filed6A1 = itc12On && PF?.t6A1 ? addT(tin(PF.t6A1), buEarlier4A5) : null; // last year's ITC claimed, without a BU reversal
  // Tables 12 and 13 are taken from one place: both as filed, or both the working's.
  const filedNext = itc12On && PF?.t13 && PF?.t12 ? { t13: tin(PF.t13), t12: tin(PF.t12) } : null;
  const next12C = filedNext ?? { t13, t12: ctx.c9Itc12Legacy ? tax() : t12 };
  // 12A is "ITC availed (after reversals)" by the form's instruction: nil for a no-ITC builder (docs §63).
  const c12Default = { A: noItc ? tax() : taxOf(netItc), B: itc12On ? filed6A1 ?? t6A1 : subT(lye, t6A1), C: subT(next12C.t13, next12C.t12) };
  const c12A = C.t12A === null || C.t12A === undefined ? c12Default.A : tin(C.t12A);
  const c12B = C.t12B === null || C.t12B === undefined ? c12Default.B : tin(C.t12B);
  const c12C = C.t12C === null || C.t12C === undefined ? c12Default.C : tin(C.t12C);
  const c12D = subT(addT(c12A, c12B), c12C);
  const c12E = pulledItc ?? t7J;
  const c12F = subT(c12E, c12D);
  // Only a 12B that follows GSTR-9 is explained by itself; a typed-over one is the person's to explain.
  const c12BAuto = itc12On && (C.t12B === null || C.t12B === undefined);
  const c13Of12B = c12BAuto ? reason12B(c12B, ctx.financialYear, !!ctx.c9RemarkLegacy) : null;
  // The books (12A) hold the ITC before the residential-area reversal, 12E after it: Table 13 says so by itself (docs §48).
  const c13OfCarpet = carpetBooksOn ? reasonCarpetBooks(carpetInBooks, ctx.financialYear) : null;
  const c13OfBu = isNonZeroT(buInBooks) ? reasonBu(buInBooks, ctx.financialYear) : null;
  // Same for the Rule 42 / 43 reversal by turnover. A typed 12A may already be after it, so then the person says why.
  const r42Named = isNonZeroT(r42InBooks) && (C.t12A === null || C.t12A === undefined);
  const c13OfR42 = r42Named ? reasonRule42Books(r42InBooks, ctx.financialYear) : null;
  const c9Known = !noItc && !ctx.c9KnownLegacy && !ctx.c9Itc12Legacy;
  const c12Named = addT(c12F, c13Of12B ? c12B : tax(), c13OfCarpet ? carpetInBooks : tax(), c13OfBu ? buInBooks : tax(), c13OfR42 ? r42InBooks : tax());
  // 14T compares the same books with the same 7J, so what explains 12F explains it (31 Dec 2026, docs §74).
  const at14 = ['Table 14', 'Table 14T'] as const;
  const c15Known = c9Known ? [
    c13OfCarpet ? reasonCarpetBooks(carpetInBooks, ctx.financialYear, at14) : null, c13OfBu ? reasonBu(buInBooks, ctx.financialYear, at14) : null,
    c13OfR42 ? reasonRule42Books(r42InBooks, ctx.financialYear, at14) : null,
  ].filter(Boolean) : [];
  const c14Named = c15Known.length ? addT(t14FormT, c13OfCarpet ? carpetInBooks : tax(), c13OfBu ? buInBooks : tax(), c13OfR42 ? r42InBooks : tax()) : t14FormT;
  // The rest is 7J vs books, where a person has said the ITC is given up in the app's own words: said once, it is not
  // asked again on GSTR-9C. Their own words, when they wrote some, are carried by sharedRemarks.ts instead.
  const jBooks = J['itc.books'];
  const givenUp = c9Known && !!bu && !!jBooks?.ready && dispositionOf(jBooks) === 'lapsed' && !!jBooks.text?.trim() && !!jBooks.diffAt
    && maxAbs(withT(0, subT(residual, taxOf({ ...val(), ...jBooks.diffAt })))) <= tol + 1e-9 && maxAbs(withT(0, minT0(residual))) > tol && maxAbs(withT(0, maxT0(residual))) <= tol;
  const isRest = (left: Tax) => givenUp && maxAbs(withT(0, subT(left, residual))) <= tol + 1e-9;
  const restText = isRest(c12Named) || isRest(c14Named) ? reasonGivenUp(tax(...(['i', 'c', 's', 'x'] as const).map((h) => (Math.abs(residual[h]) > tol ? residual[h] : 0)) as [number, number, number, number]), ctx.financialYear) : null;
  const c13Auto = [c13Of12B, c13OfCarpet, c13OfBu, c13OfR42, isRest(c12Named) ? restText : null].filter(Boolean).join('\n') || null;
  const c12Left = isRest(c12Named) ? subT(c12Named, residual) : c12Named;
  const c15Auto = [...c15Known, isRest(c14Named) ? restText : null].filter(Boolean).join('\n') || null;
  const c14Left = isRest(c14Named) ? subT(c14Named, residual) : c14Named;
  // POSITION (1 Jan 2027, Kunal; remarkRules.ts, docs §84): this FY's ITC claimed or reversed next FY is 12C, so the
  // part of 12F and 14T that is 12C asks for no remark and the working files nothing for it. On 12F a remark may not
  // name it; on 14T, which has no row for it, a person may.
  const said12F = noItc ? null : reportedIn12F(c12Left, c12C, next12C.t13, suspendedNet, ctx.financialYear);
  const said14T = noItc ? null : reportedIn14(c14Left, c12C, ctx.financialYear);

  // The same, as rows with amounts on the line's own side, for the one layout every difference has (remarkView.ts, docs §86).
  const knownParts = (b12: boolean, rest: boolean): ExplainedPart[] => [
    ...(b12 && c13Of12B ? [{ label: 'Earlier FY\'s ITC, claimed or given back this year', where: '12B', amount: negT(c12B) }] : []),
    ...(c13OfCarpet ? [{ label: 'Residential-area reversal', where: '7C / 7D', amount: negT(carpetInBooks) }] : []),
    ...(c13OfBu ? [{ label: 'Reversed on BU', where: 'Duties & Taxes', amount: negT(buInBooks) }] : []),
    ...(c13OfR42 ? [{ label: 'Rule 42 / 43 reversal', where: '7C / 7D', amount: negT(r42InBooks) }] : []),
    ...(rest ? [{ label: 'ITC given up', where: 'ITC reco', amount: residual }] : []),
  ];
  const c12Parts = [...knownParts(true, isRest(c12Named)), ...(said12F ? [{ label: 'Claimed next FY', where: '12C', amount: said12F.part }] : [])];
  const c14Parts = [...(c15Known.length ? knownParts(false, false) : []), ...(isRest(c14Named) ? [{ label: 'ITC given up', where: 'ITC reco', amount: residual }] : []),
    ...(said14T ? [{ label: 'Claimed or reversed next FY', where: '12C', amount: negT(said14T.part) }] : [])];

  // ------------------------------------------------------------ Notice format
  const N = docs.notice;
  const t16Deemed = taxOf(G.t16.deemedSupply);
  const t16Approval = taxOf(G.t16.approvalNotReturned);
  const t15Pending = tax(G.t15.demandPending.i, G.t15.demandPending.c, G.t15.demandPending.s, G.t15.demandPending.x);
  const o = {} as Workings['notice']['outward'];
  o.r1 = g4NTax; // 4N
  o.r2 = subT(taxOf(t10), taxOf(t11)); // 10 − 11 (the sheet shifts these one column)
  o.r3 = N.deemedSupplies ? tin(N.deemedSupplies) : t16Deemed; // 16B
  o.r4 = N.unreturnedGoods ? tin(N.unreturnedGoods) : t16Approval; // 16C
  o.r5 = N.pendingDemands ? tin(N.pendingDemands) : t15Pending; // 15G
  o.r6 = addT(o.r1, o.r2, o.r3, o.r4, o.r5);
  o.r7 = tax(t9.igst.cash, t9.cgst.cash, t9.sgst.cash, t9.cess.cash);
  o.r8 = tax(
    t9.igst.itcI + t9.igst.itcC + t9.igst.itcS + t9.igst.itcX,
    t9.cgst.itcI + t9.cgst.itcC + t9.cgst.itcS + t9.cgst.itcX,
    t9.sgst.itcI + t9.sgst.itcC + t9.sgst.itcS + t9.sgst.itcX,
    t9.cess.itcI + t9.cess.itcC + t9.cess.itcS + t9.cess.itcX,
  );
  o.r9 = t14Paid;
  o.r10 = tin(N.prevYearT14);
  o.r11 = addT(subT(o.r6, o.r7, o.r8, o.r9), o.r10);

  const inw = {} as Workings['notice']['inward'];
  const noticeDefaults: Workings['notice']['defaults'] = {
    deemed: t16Deemed,
    unreturned: t16Approval,
    pending: t15Pending,
    prev8C: tin(A.a4.c8),
    ineligible4D: sumMonths(byMonth((m) => P.months[m].itc4d)),
    itcUsed4A5: sumMonths(byMonth((m) => P.months[m].itc4a5)),
    reversed4B2: sumMonths(byMonth((m) => P.months[m].itc4b2)),
  };
  inw.r1 = t8.A;
  inw.r2 = N.prevYear8C ? tin(N.prevYear8C) : tin(A.a4.c8);
  inw.r3 = t8.C;
  inw.r4 = N.ineligible4D ? tin(N.ineligible4D) : sumMonths(byMonth((m) => P.months[m].itc4d));
  inw.r5 = tin(N.ineligible164);
  inw.r6 = subT(addT(inw.r1, inw.r2), inw.r3, inw.r4, inw.r5); // E28 = 1 + 2 − 3 − 4 − 5
  inw.r7 = N.itcUsed4A5 ? tin(N.itcUsed4A5) : sumMonths(byMonth((m) => P.months[m].itc4a5));
  inw.r8 = N.reversed4B2 ? tin(N.reversed4B2) : sumMonths(byMonth((m) => P.months[m].itc4b2));
  inw.r9 = subT(inw.r7, inw.r6, inw.r8); // E31 = 7 − 6 − 8 (positive = ITC used in excess)

  // ------------------------------------------------------------ Difference lines (the review list)
  const diffs: DiffLine[] = [];
  const bvpLegacy = !!ctx.bvpLegacy;
  /** Whether a DRC-03 reason puts any tax in Payables: one on a difference with nothing due puts none (docs §45). */
  const drc03Puts = (key: string, j: Justification | null, diff: ValTax) =>
    partDiffs(j, diff).some((p) => p.disposition === 'drc03' && maxAbs(withT(0, drc03Owed(key, p.diff))) > tol + 1e-9);
  // A DRC-03 disposition is tied only once Payables holds a DRC-03 set-off and nothing is left to set off.
  const drc03SetOff = addT(payOutput.setOffDrc03, payInput.setOffDrc03);
  const isOutRow = (k: string) => /^out\./.test(k) && k !== 'out.total' && k !== 'out.portal';
  // Table 4 rows that offset each other close by themselves (19 Dec 2026, Kunal: no disposition to pick when the
  // rows net to nil on value and every tax head).
  const t4Offset = gstr9Present && !bvpLegacy ? table4Offsets(outwardRows, outwardDiffTotal, tol) : null;
  let drc03Unpaid = maxAbs(withT(0, drc03SetOff)) < 0.005 || maxAbs(withT(0, ann3Balance)) > tol + 1e-9;
  // A month line closed on its own by a disposition other than timing (e.g. March's ITC claimed next FY,
  // Table 13): its difference no longer has to even out within the year (14 Dec 2026).
  /** ITC month lines: that GSTR-3B's 4B(1) + 4B(2), for a "Reversed in GSTR-3B" disposition (filled with the dti lines). */
  /** Table 4 / 5 rows: what Previous FY supplies took off, as it moves books − return (a "Previous FY supply" disposition). */
  const prevFyByKey: Record<string, { off: ValTax; leftOut: boolean }> = {};
  if (pyInUse && gstr9Present) {
    const put = (key: string, off: ValTax) => { if (isNonZeroV(off)) prevFyByKey[key] = { off, leftOut: pyLeftOut }; };
    G1A_T4_KEYS.forEach((k) => put(`out.${k}`, py4[k]));
    put('out.amd', subV(py4.amd_pos, py4.amd_neg));
    ([['5A', 'zero_rtd'], ['5B', 'sez'], ['5D', 'exmt'], ['5E', 'nil'], ['5F', 'non_gst'], ['5H', 'cr_nt'], ['5J', 'amd_pos'], ['5K', 'amd_neg']] as Array<[string, PrevFyT5Key]>)
      .forEach(([code, k]) => { if (Math.abs(py5[k]) > 0.004) prevFyByKey[`g9.t5.${code}`] = { off: val(py5[k]), leftOut: false }; });
  }
  // A move between rows (25 Dec 2026): Tables 4 / 5 rows, books − portal, less what is closed by another reason of its
  // own (a row's Table 10 part, other income in 5F as value only), else that reason would keep the move open for good.
  const t5Diffs: Array<[string, number]> = gstr9Present ? [
    ['5A', g5.A.t - num(T5P.zero_rtd)], ['5B', g5.B.t - num(T5P.sez)], ['5C', g5.C.t - num(T5P.rchrg)], ['5C1', g5.C1.t - num(T5P.ecom_14)],
    ['5D', g5.D.t - num(T5P.exmt)], ['5E', g5.E.t - num(T5P.nil)], ['5F', g5.F.t - num(T5P.non_gst)], ['5H', g5.H.t - num(T5P.cr_nt)],
    ['5I', g5.I.t - num(T5P.dr_nt)], ['5J', g5.J.t - num(T5P.amd_pos)], ['5K', g5.K.t - num(T5P.amd_neg)],
  ] : [];
  /** The part of a row's difference closed by a reason other than "another row", in the row's own reading. */
  const closedApart = (key: string, diff: ValTax, hasTax: boolean): ValTax => {
    const jb = J[key];
    const text = (jb?.text ?? '').trim();
    if (!jb || !text) return val();
    const at = jb.diffAt ? subV(diff, { ...val(), ...jb.diffAt }) : val();
    if (Math.max(hasTax ? maxAbs(at) : 0, Math.abs(at.t)) > tol + 1e-9) return val();
    return addV(val(), ...partDiffs(jb, diff)
      .filter((p) => p.disposition && p.disposition !== 'wrong_row' && !bvpProblem({
        key, disposition: p.disposition, text, diff: p.diff, hasTax, hasTaxable: true, tol,
        t10: t10.t, t11: t11.t, t10v: t10, t11v: t11, rowsTogether: 0, prevFy: prevFyByKey[key], ...sideRule,
      }))
      .map((p) => p.diff as ValTax));
  };
  const t4Rest = subV(outwardDiffTotal, val(), ...(bvpLegacy ? [] : outwardRows.map((r) => {
    const c = closedApart(`out.${r.key}`, r.diff, true);
    return r.subtract ? negV(c) : c;
  })));
  const rowsTogether = t4Rest.t + t5Diffs.reduce((acc, [code, t]) => {
    const rest = t - (bvpLegacy ? 0 : closedApart(`g9.t5.${code}`, val(t), false).t);
    return acc + (code === '5H' || code === '5K' ? -rest : rest);
  }, 0);
  /** Table 4 rows together, value and tax (only once the portal's Table 4 is in). */
  const table4Diff = gstr9Present ? t4Rest : undefined;
  // The other side of a move between rows is filled by itself (31 Dec 2026, Kunal; otherSide.ts, docs §66).
  const movedRows = otherSides(!gstr9Present || bvpLegacy ? [] : [
    ...outwardRows.map((r) => ({ key: `out.${r.key}`, diff: r.diff, hasTax: true })),
    ...t5Diffs.map(([code, t]) => ({ key: `g9.t5.${code}`, diff: val(t), hasTax: false })),
  ].map(({ key, diff, hasTax }) => {
    const text = (J[key]?.text ?? '').trim();
    const at = J[key]?.diffAt ? subV(diff, { ...val(), ...J[key].diffAt }) : val();
    return {
      key, left: asSupply(key, subV(diff, closedApart(key, diff, hasTax))), blank: !text,
      marked: !!text && !hasBlanks(text) && hasDisposition(J[key], 'wrong_row') && Math.max(hasTax ? maxAbs(at) : 0, Math.abs(at.t)) <= tol + 1e-9,
    };
  }), tol);
  // What Table 4 still differs by once the rows closed by a reason of their own are left out: when it ties, the rows
  // left offset each other, as they do when the whole of Table 4 ties (table4Offsets).
  const t4LeftOut = !gstr9Present || bvpLegacy || t4Offset ? [] : outwardRows.filter((r) => maxAbs(closedApart(`out.${r.key}`, r.diff, true), true) > tol + 1e-9);
  const t4RestOffset = t4LeftOut.length ? table4Offsets(
    outwardRows.map((r) => ({ ...r, diff: subV(r.diff, closedApart(`out.${r.key}`, r.diff, true)) })), t4Rest, tol, t4LeftOut.map((r) => r.table),
  ) : null;
  /** What a "Reported in another row" reason is judged on: a move whose other side is found leaves nothing between the rows. */
  const rowsFor = (key: string) => (movedRows.matched.has(key) ? { rowsTogether: 0, table4Diff: table4Diff && val() } : { rowsTogether, table4Diff });
  // Last year's excess tax adjusted in this year's GSTR-3Bs (31 Dec 2026, docs §62): each GSTR-3B's shortfall against the
  // books, less what another reason of that month already explains. The year's line also leaves out what the months'
  // own "Previous FY excess tax adjusted" has used.
  const prevExcessFor = (key: string): PrevExcessEvidence | undefined => {
    const own = /^dto\.([a-z]{3})$/.exec(key)?.[1];
    if (!own && !['dto.year', 'ann1.paid', 'g9.4n9'].includes(key)) return undefined;
    const { startYear, prevFy } = previousFy(ctx.financialYear);
    const rows = FY_MONTHS.filter((m) => outPresent[m] && (!own || m === own)).map((m) => {
      const line = `dto.${m}`;
      const diff = withT(0, subT(dtoBooksOf(m), dtoMonths[m].asPer3B));
      const evidence = (short: Tax): PrevExcessEvidence['months'][number] => ({
        months: qOut.includes(m) ? [...QUARTERS.find((x) => x[2] === m)!] : [m], label: dtoLabelOf(m), short,
        inTime: inTimeForPrevFy(m, P.monthMeta[m]?.filedDate, startYear),
      });
      if (own) return evidence(taxOf(diff));
      const jm = J[line];
      const text = (jm?.text ?? '').trim();
      const at = jm?.diffAt ? subV(diff, { ...val(), ...jm.diffAt }) : val();
      const used = jm && text && maxAbs(at) <= tol + 1e-9 ? partDiffs(jm, diff).filter((p) => {
        if (!p.disposition || (p.disposition === 'prev_excess' && key !== 'dto.year')) return false;
        return p.disposition === 'timing' || !bvpProblem({
          key: line, disposition: p.disposition, text, diff: p.diff, hasTax: true, hasTaxable: false, tol,
          t10: t10.t, t11: t11.t, t10v: t10, t11v: t11, rowsTogether: 0, prevExcess: { startYear, prevFy, months: [evidence(taxOf(diff))] }, ...sideRule,
        });
      }) : [];
      return evidence(maxT0(subT(taxOf(diff), taxOf(addV(val(), ...used.map((p) => p.diff as ValTax))))));
    });
    return { startYear, prevFy, months: rows };
  };
  /** The part of a month line's difference closed on its own (not by timing), in the line's a − b reading; null = none.
   *  A split with a timing part covers only its other parts, each checked alone (18 Dec 2026). */
  const coveredOnItsOwn = (key: string, diff: ValTax, hasTaxable: boolean, itcFlip: boolean): ValTax | null => closedOnItsOwn(J[key], diff, itcFlip, {
    key, hasTax: true, hasTaxable, tol,
    t10: t10.t, t11: t11.t, t10v: t10, t11v: t11, t12, t13, rev3b: rev3bByKey[key], prev6a1: prev6a1ByKey[key], rowsTogether, table4Diff, lockedBefore: ctx.itcStopLegacy, prevFy: prevFyByKey[key], prevExcess: prevExcessFor(key), yearDiff: null, ...sideRule,
  });
  // What Duties & Taxes puts on Table 12: the year's line, or its months, whichever says more (docs §45).
  const t12On = (key: string, diff: ValTax): Tax => {
    const p = (J[key]?.text ?? '').trim() ? partDiffs(J[key], diff).find((q) => q.disposition === 't12')?.diff : undefined;
    return p ? maxT0({ i: -p.i, c: -p.c, s: -p.s, x: -p.x }) : tax();
  };
  const t12InMonths = addT(tax(), ...itcMonths.map((m) => t12On(`dti.${m}`, withT(0, subT(dtiBooksOf(m), dtiMonths[m].asPer3B)))));
  const t12InYear = t12On('dti.year', dtiRest);
  const t12Months: Tax = { i: Math.max(t12InMonths.i, t12InYear.i), c: Math.max(t12InMonths.c, t12InYear.c), s: Math.max(t12InMonths.s, t12InYear.s), x: Math.max(t12InMonths.x, t12InYear.x) };
  // A no-ITC builder: the books' side of the ITC is shown only. What is left in 7J, and 9C 12F / 14T, are never
  // silent (docs §63); 12F / 14T also on a working locked before, whose figures stay.
  const itcLine = (key: string) => ctx.noItcBuilder && /^(purchases|dti|itc|ann2|g9\.8D)/.test(key) && !(noItc && key === 'itc.books');
  const push = (
    key: string,
    step: StepKey,
    label: string,
    a: ValTax,
    b: ValTax,
    opts: {
      direction: string; aLabel: string; bLabel: string; hasTaxable?: boolean; hasTax?: boolean; informational?: boolean; legacyFlip?: boolean;
      /** The form's own reasons box for this line (GSTR-9C) and its table: blank = open. */
      remark?: { table: string; text: string | null | undefined };
      /** The remark must say why, not one word (itcStop.ts). */
      sayWhy?: boolean;
      /** The part of the difference the form itself makes, and the reason the working writes for it (12B in 12F). */
      explained?: { text: string; residual: ValTax; reported?: string; parts?: ExplainedPart[] };
      /** ITC already taken off on a row of the form, not part of this difference (12C in 12F). */
      takenOff?: { where: string; amount: ValTax };
      /** The portal checks this line for equality: open on any difference, whatever reason is given. */
      mustTie?: string;
      /** A books-vs-portal line: closes by tie or by a disposition (bvpRule.ts). */
      bvp?: boolean;
      /** The lines already pushed whose closed differences this line's difference is the sum of (Table 4 total, Annexure-1 G). */
      children?: (key: string) => boolean;
      /** Month lines: the year's total difference of the same comparison (a timing disposition needs it to tie). */
      yearDiff?: ValTax;
      /** An ITC line whose a − b is books − return: the disposition reads it the other way round (return − books). */
      itcFlip?: boolean;
      /** Month lines: every month line of the same comparison, so a timing line may leave out those closed on their own. */
      yearLines?: Array<{ key: string; label: string; diff: ValTax }>;
      /** Month lines: months left out of the year's comparison because their GSTR-3B is not fetched (books figures). */
      yearUnfetched?: { label: string; books: ValTax };
      /** Month lines whose year's total asks: a reason here is optional. */
      optional?: boolean;
      /** The year's total: what its months' own reasons leave, per head (yearResidual). */
      residual?: ValTax;
      /** The part of a difference another line already asks for: what is left here without it, used only while this
       *  line has no reason of its own that holds.
       *  `box`: its box still places the whole difference. `said`: the other line's reason, as written there. */
      elsewhere?: { on: string; less: (rest: ValTax) => ValTax; box?: boolean; said?: string };
      /** 7J vs books: why the reason on Duties & Taxes does not serve here. */
      notServed?: string;
      /** What a change of rule moved this line by: a reason recorded against the earlier figure still fits. */
      ruleMoved?: ValTax;
    },
  ) => {
    const hasTaxable = opts.hasTaxable ?? false;
    const hasTax = opts.hasTax ?? true;
    const diff = subV(a, b);
    const mag = Math.max(hasTax ? maxAbs(diff) : 0, hasTaxable ? Math.abs(diff.t) : 0);
    const informational = !!opts.informational || itcLine(key);
    if (opts.mustTie) {
      // The portal compares to the paisa (rounded to two places), so no tolerance applies.
      const off = mag >= 0.005;
      diffs.push({
        key, step, label, a, b, diff,
        direction: opts.direction, aLabel: opts.aLabel, bLabel: opts.bLabel,
        hasTaxable, hasTax, informational: false, requiresReason: off,
        justification: null, stale: false, mustTie: opts.mustTie, open: off,
      });
      return;
    }
    if (opts.bvp && !bvpLegacy) {
      // Books vs portal (11 Dec 2026): closes by tie or by a disposition, never by a remark alone.
      // A deducted row (credit notes, 4I) moves the total the other way round (25 Dec 2026).
      const kids = opts.children ? diffs.filter((d) => opts.children!(d.key) && !d.open) : [];
      const whole = opts.residual ?? (kids.length ? subV(diff, ...kids.map((d) => asSupply(d.key, d.diff))) : diff);
      const differs = (v: ValTax) => Math.max(hasTax ? maxAbs(v) : 0, hasTaxable ? Math.abs(v.t) : 0) > tol + 1e-9;
      const jb = J[key] || null;
      const textB = (jb?.text ?? '').trim();
      let staleB = false;
      if (jb && jb.diffAt && textB) {
        const at = { ...val(), ...jb.diffAt };
        const moved = (d: ValTax) => Math.max(hasTax ? maxAbs(subV(d, at)) : 0, hasTaxable ? Math.abs(d.t - at.t) : 0) > tol + 1e-9;
        staleB = moved(diff) && (!opts.ruleMoved || moved(subV(diff, opts.ruleMoved)));
      }
      let yearCovered: ValTax | undefined;
      let yearCarriers: Array<{ label: string; diff: ValTax }> | undefined;
      if (!yearAsks && differs(whole) && opts.yearLines && hasDisposition(jb, 'timing')) {
        const others = opts.yearLines.filter((l) => l.key !== key);
        const cover = others.map((l) => ({ l, c: coveredOnItsOwn(l.key, l.diff, hasTaxable, !!opts.itcFlip) }));
        const closed = cover.filter((x) => x.c).map((x) => x.l);
        yearCovered = closed.length ? addV(...cover.filter((x) => x.c).map((x) => x.c!)) : val();
        // A line closed only in part still carries what its timing part holds.
        const fully = cover.filter((x) => x.c && Math.max(maxAbs(subV(x.l.diff, x.c)), hasTaxable ? Math.abs(x.l.diff.t - x.c.t) : 0) <= tol + 1e-9).map((x) => x.l);
        yearCarriers = others
          .filter((l) => !fully.includes(l) && Math.max(maxAbs(l.diff), hasTaxable ? Math.abs(l.diff.t) : 0) > tol + 1e-9)
          .map((l) => ({ label: l.label, diff: opts.itcFlip ? negV(l.diff) : l.diff }));
      }
      const blanksB = blanksWhy(textB);
      const problemWith = (residual: ValTax) => (differs(residual)
        ? blanksB ?? bvpProblem({
          yearAsks: yearAsks && opts.optional,
          yearCovered: yearCovered && opts.itcFlip ? negV(yearCovered) : yearCovered, yearCarriers,
          yearUnfetched: opts.yearUnfetched && { label: opts.yearUnfetched.label, books: opts.itcFlip ? negV(opts.yearUnfetched.books) : opts.yearUnfetched.books },
          key, disposition: dispositionOf(jb), split: splitOf(jb), text: textB, diff: opts.itcFlip ? negV(residual) : residual, hasTax, hasTaxable, tol,
          t10: t10.t, t11: t11.t, t10v: t10, t11v: t11, t12, t13, rev3b: rev3bByKey[key], prev6a1: prev6a1ByKey[key], ...rowsFor(key), lockedBefore: ctx.itcStopLegacy, prevFy: prevFyByKey[key], prevExcess: prevExcessFor(key),
          ...(key === 'dti.year' ? { prev6a1Year } : {}),
          ...sideRule, ...(!ctx.reasonSideLegacy && key === 'itc.books' ? { reasonSide: { t12Months } } : {}),
          ...(itcStop && key === 'itc.books' ? { itcStop: { insideA: subT(insideA, insideAOut) } } : {}),
          yearDiff: opts.yearDiff ? (opts.itcFlip ? negV(opts.yearDiff) : opts.yearDiff) : null,
        })
        : null);
      let residual = whole;
      let problem = problemWith(whole);
      let askedOn: string | undefined;
      if (opts.elsewhere && differs(whole) && (problem || staleB)) {
        // Asked once: the heads the other line already asks for come off (25 Dec 2026, docs §36).
        const rest = opts.elsewhere.less(whole);
        if (maxAbs(subV(whole, rest), true) > tol + 1e-9) {
          residual = rest;
          // A reason that also speaks for a head shown in the box is judged on the whole of it, so what is wrong reads right.
          const speaksForAll = !!opts.elsewhere.box && !!splitOf(jb)?.some((p) => (['i', 'c', 's', 'x'] as const).some((h) => whole[h] !== rest[h] && Math.abs(p.amount[h] ?? 0) > 0.004));
          problem = speaksForAll ? problem : problemWith(rest);
          askedOn = opts.elsewhere.on;
        }
      }
      // A month's reason is optional: with none given nothing is asked, and one that does not hold is only not counted
      // (the total asks for it), but for a DRC-03, which puts tax in Payables.
      const optional = !!opts.optional && yearAsks;
      const needs = differs(residual) && (!optional || !!textB);
      const offsets = t4Offset ?? (textB ? null : t4RestOffset);
      const from = needs && !(t4Offset && isOutRow(key)) ? movedRows.fills.get(key) : undefined;
      if (from) {
        // The other side of a move a person has already explained: it reads that remark, and asks nothing (docs §66).
        diffs.push({
          key, step, label, a, b, diff, direction: opts.direction, aLabel: opts.aLabel, bLabel: opts.bLabel,
          hasTaxable, hasTax, informational: false, requiresReason: false, justification: jb, stale: false, open: false, untied: false,
          bvp: { problem: null, residual, covered: false }, shared: otherSideOf(from, 'row'),
        });
        return;
      }
      const autoOffset = needs && offsets && isOutRow(key) && offsets.keys.includes(key) ? offsets.text : undefined;
      const mate = needs && !autoOffset ? movedRows.mate.get(key) : undefined;
      const open = !autoOffset && needs && (!!problem || staleB) && (!optional || (hasDisposition(jb, 'drc03') && (!!ctx.reasonSideLegacy || drc03Puts(key, jb, residual))));
      diffs.push({
        key, step, label, a, b, diff,
        direction: opts.direction, aLabel: opts.aLabel, bLabel: opts.bLabel,
        hasTaxable, hasTax, informational: false, requiresReason: needs,
        // The figures moving matters only while a reason is needed: a difference back within tolerance asks nothing.
        justification: jb, stale: autoOffset ? false : needs && staleB,
        open,
        ...(optional ? { optional } : {}),
        ...(blanksB && differs(residual) ? { blanks: blanksB } : {}),
        bvp: {
          problem: autoOffset || (optional && !needs) ? null : problem, residual,
          covered: (kids.length > 0 || !!opts.residual || !!askedOn) && mag > tol + 1e-9 && !needs,
          ...(autoOffset ? { autoOffset } : {}), ...(mate ? { otherRow: mate } : {}), ...(askedOn ? { askedOn } : {}),
          ...(askedOn && opts.elsewhere?.box ? { box: whole } : {}), ...(askedOn && opts.elsewhere?.said ? { said: opts.elsewhere.said } : {}), ...(opts.notServed && needs ? { notServed: opts.notServed } : {}),
          ...(key === 'dti.year' || key === 'itc.books' ? { held: { t12, t13, ...(prev6a1ByKey[key] ? { prev6a1: prev6a1ByKey[key] } : {}) } } : {}),
        },
        untied: open || (!autoOffset && needs && hasDisposition(jb, 'drc03') && drc03Unpaid && (!optional || !!ctx.reasonSideLegacy || drc03Puts(key, jb, residual))),
      });
      return;
    }
    const left = opts.explained?.residual ?? diff;
    const requiresReason = !informational && Math.max(hasTax ? maxAbs(left) : 0, hasTaxable ? Math.abs(left.t) : 0) > tol + 1e-9;
    const j = J[key] || null;
    let stale = false;
    if (j && j.diffAt) {
      const at = { ...val(), ...j.diffAt };
      const movedBy = (m: ValTax) => Math.max(hasTax ? maxAbs(m) : 0, hasTaxable ? Math.abs(m.t) : 0);
      stale = movedBy(subV(diff, at)) > tol + 1e-9;
      // A line whose direction was turned round: a reason recorded against the old sign still fits.
      if (stale && opts.legacyFlip) stale = movedBy(addV(diff, at)) > tol + 1e-9;
      // Written before 12B was explained by itself: it was a reason for what is left.
      if (stale && opts.explained) stale = movedBy(subV(left, at)) > tol + 1e-9;
    }
    const hasText = !!j && !!j.text && !!j.text.trim();
    const remarkMissing = requiresReason && opts.remark && !ctx.no9c && !(opts.remark.text ?? '').trim() ? `Table ${opts.remark.table}` : undefined;
    // Workings locked before the 11 Dec 2026 rule keep the earlier reading.
    const remarkDiffers = requiresReason && opts.remark && !ctx.no9c && !bvpLegacy && hasText && reasonsDiffer(j!.text, opts.remark.text)
      ? `${GSTR9C_LINKED_REASONS[key]?.line ?? 'Line'} and Table ${opts.remark.table}` : undefined;
    const blanks = requiresReason ? blanksWhy(j?.text) ?? (ctx.no9c ? null : blanksWhy(opts.remark?.text)) : null;
    // What GSTR-9 / 9C reports in its own table is no remark, whether the line still needs one or not.
    const stopped = ctx.no9c || ctx.c9RemarkLegacy ? null : remarkStop(key, j?.text, ctx.financialYear) ?? remarkStop(key, opts.remark?.text, ctx.financialYear);
    diffs.push({
      key, step, label, a, b, diff,
      direction: opts.direction, aLabel: opts.aLabel, bLabel: opts.bLabel,
      hasTaxable, hasTax, informational, requiresReason,
      justification: j, stale: requiresReason && hasText && stale,
      ...(opts.explained ? { explained: opts.explained } : {}),
      ...(opts.takenOff ? { takenOff: opts.takenOff } : {}),
      ...(remarkMissing ? { remarkMissing } : {}),
      ...(remarkDiffers ? { remarkDiffers } : {}),
      ...(blanks ? { blanks } : {}),
      ...(stopped ? { stopped } : {}),
      open: !!stopped || requiresReason && (!hasText || stale || !!blanks || !!remarkMissing || !!remarkDiffers || (!!opts.sayWhy && !saysWhy(j?.text))),
    });
  };

  if (auditReportTotal !== null) {
    push('sales.audit', 'sales', 'Total income: audit report vs books (PL-OUTPUT D56)', val(auditReportTotal), val(salesTotal), {
      direction: 'Report − Books', aLabel: 'As per audit report', bLabel: 'Books (Part A + B)', hasTaxable: true, hasTax: false,
    });
  }
  push('purchases.dt', 'purchases', 'Net ITC: P&L vs Duties & Taxes (PL-INPUT row 81)', withT(0, taxOf(netItc)), withT(0, dtiNet), {
    direction: 'P&L − D&T', aLabel: 'Net ITC as per P&L', bLabel: 'Duties & Taxes net',
  });
  if (carpet) {
    push('itc.carpet', 'itc', 'Rule 42 / 43 by carpet area: due vs reversed in the GSTR-3Bs (short settled in Payables, excess held for completion)',
      withT(0, addT(carpet.due42, carpet.due43)), withT(0, addT(carpet.reversed42, carpet.reversed43)), {
        direction: 'Due − reversed', aLabel: 'Due (E ÷ F × C2 + T2, and Te)', bLabel: 'Reversed in 4(B)(1)', informational: true,
      });
  }
  if (r42On && !carpet) {
    push('itc.r42F', 'itc', 'Rule 42: total turnover F, books vs the periods', val(r42Books.f), val(r42.periodsF), {
      direction: 'Books − periods', aLabel: 'Books (Sales)', bLabel: 'Σ periods (3B / typed)', hasTaxable: true, hasTax: false,
    });
    push('itc.r42E', 'itc', 'Rule 42: exempt supplies E, books vs the periods', val(r42Books.e), val(r42.periodsE), {
      direction: 'Books − periods', aLabel: 'Books (Sales)', bLabel: 'Σ periods (3B / typed)', hasTaxable: true, hasTax: false,
    });
  }
  if (on42 && !carpet) {
    push('itc.r42Net', 'itc', 'Rule 42: final for the year vs reversed in the GSTR-3Bs (settled in Payables)', withT(0, r42.final), withT(0, r42.reversed), {
      direction: 'Final − reversed', aLabel: r42.typedFinal ? 'Final (typed by the firm)' : 'Final (rule 42(2))', bLabel: 'Reversed in 4(B)(1)', informational: true,
    });
  }
  if (on43 && !carpet) {
    push('itc.r43Net', 'itc', `Rule 43: ${r43.typedFinal ? 'final typed' : 'Σ Te'} vs reversed in the GSTR-3Bs (settled in Payables)`, withT(0, r43.final), withT(0, r43.reversed), {
      direction: r43.typedFinal ? 'Final − reversed' : 'Te − reversed', aLabel: r43.typedFinal ? 'Final (typed by the firm)' : 'Σ Te (rule 43)', bLabel: 'Reversed in 4(B)(1)', informational: true,
    });
  }
  // "Not fetched" lines belong to the Portal data step, where the return is fetched; the Duties and
  // Outward reco steps still show them (PortalNote, the outward compare) by key.
  // Months after the active period holding figures. A quarterly GSTR-3B filed in a quarter-end month
  // that is not active still covers the quarter's active months, so it is not "outside".
  const quarterHasActive = (m: MonthKey) => QUARTERS.some((q) => q[2] === m && q.some((k) => active.includes(k)));
  const outsidePeriod = FY_MONTHS.filter((m) => !active.includes(m) && (
    isNonZeroT(dtoMonths[m].net) || isNonZeroT(dtiMonths[m].net)
    || ((monthsPresent[m] || isNonZeroT(dtoMonths[m].asPer3B) || isNonZeroT(dtiMonths[m].asPer3B)) && !quarterHasActive(m))
  ));
  const missingLine = (key: string, step: StepKey, what: string, months: MonthKey[], books: Tax) => {
    if (!months.length) return;
    push(key, step, `${what}: GSTR-3B not fetched for ${months.map((m) => MONTH_LABEL[m]).join(', ')}`, withT(0, books), val(), {
      direction: 'Books − 3B', aLabel: 'Books (those months)', bLabel: 'Not fetched',
    });
  };
  const dtoMissing = active.filter((m) => !outPresent[m] && !inQuarter(qOut, m) && isNonZeroT(dtoMonths[m].net));
  missingLine('dto.no3b', 'portal', 'Output tax', dtoMissing, addT(...dtoMissing.map((m) => dtoMonths[m].net)));
  // Month lines against the GSTR-3B are books-vs-portal lines (12 Dec 2026): a disposition closes them,
  // a timing one only while the year's total of the compared months ties.
  const dtoBooksOf = (m: MonthKey) => {
    const q = qOut.includes(m) ? QUARTERS.find((x) => x[2] === m)! : null;
    return q ? addT(...q.map((k) => dtoMonths[k].net)) : dtoMonths[m].net;
  };
  const dtoLabelOf = (m: MonthKey) => (qOut.includes(m) ? `${MONTH_LABEL[QUARTERS.find((x) => x[2] === m)![0]]}–${MONTH_LABEL[m]}` : MONTH_LABEL[m]);
  const dtoYear = withT(0, addT(...FY_MONTHS.filter((m) => outPresent[m]).map((m) => subT(dtoBooksOf(m), dtoMonths[m].asPer3B))));
  const dtoLines = FY_MONTHS.filter((m) => outPresent[m]).map((m) => ({
    key: `dto.${m}`, label: dtoLabelOf(m), diff: withT(0, subT(dtoBooksOf(m), dtoMonths[m].asPer3B)),
  }));
  FY_MONTHS.forEach((m) => {
    if (!outPresent[m]) return;
    const q = qOut.includes(m) ? QUARTERS.find((x) => x[2] === m)! : null;
    const books = dtoBooksOf(m);
    const label = q ? `${MONTH_LABEL[q[0]]}–${MONTH_LABEL[m]} (quarterly GSTR-3B)` : MONTH_LABEL[m];
    push(`dto.${m}`, 'duties', `Output tax ${label}: books vs GSTR-3B`, withT(0, books), withT(0, dtoMonths[m].asPer3B), {
      direction: 'Books − 3B', aLabel: q ? 'Net sales tax (books, quarter)' : 'Net sales tax (books)', bLabel: 'As per GSTR-3B',
      bvp: true, yearDiff: dtoYear, yearLines: dtoLines, optional: true,
    });
  });
  /** The year's total of the month lines: the line that asks, less what the months explain by their own reasons. */
  const explainedBy = (lines: Array<{ key: string; diff: ValTax }>, hasTaxable: boolean): MonthDiff[] =>
    lines.map((l) => ({ diff: l.diff, explained: coveredOnItsOwn(l.key, l.diff, hasTaxable, false) }));
  if (yearAsks && dtoLines.length) {
    const months = FY_MONTHS.filter((m) => outPresent[m]);
    push('dto.year', 'duties', 'Output tax for the year: books vs GSTR-3B', withT(0, addT(...months.map(dtoBooksOf))), withT(0, addT(...months.map((m) => dtoMonths[m].asPer3B))), {
      direction: 'Books − 3B', aLabel: 'Net sales tax (books, year)', bLabel: 'As per GSTR-3B (year)',
      bvp: true, residual: yearResidual(dtoYear, explainedBy(dtoLines, false), tol),
    });
  }
  push('dto.pl', 'duties', 'Output tax: P&L vs Duties & Taxes (annual)', withT(0, dtoAsPerPl), withT(0, dtoTotals.net), {
    direction: 'P&L − D&T', aLabel: 'As per P&L (Part A)', bLabel: 'Duties & Taxes net',
  });
  missingLine('dti.no3b', 'portal', 'Input tax', dtiMissing, addT(...dtiMissing.map((m) => dtiMonths[m].after)));
  // A part-year working (client inactive or cancelled during the year): figures after the active
  // period are not dropped; they open a line to explain (e.g. a final return period) or remove.
  if (outsidePeriod.length) {
    const names = outsidePeriod.map((m) => MONTH_LABEL[m]).join(', ');
    push('period.outside.out', 'portal', `Output tax after the active period (${names}): books vs GSTR-3B`,
      withT(0, addT(...outsidePeriod.map((m) => dtoMonths[m].net))), withT(0, addT(...outsidePeriod.map((m) => dtoMonths[m].asPer3B))), {
        direction: 'Books − 3B', aLabel: 'Books (months not active)', bLabel: 'As per GSTR-3B',
      });
    push('period.outside.itc', 'portal', `Input tax after the active period (${names}): books vs GSTR-3B`,
      withT(0, addT(...outsidePeriod.map((m) => dtiMonths[m].after))), withT(0, addT(...outsidePeriod.map((m) => dtiMonths[m].asPer3B))), {
        direction: 'Books − 3B', aLabel: 'Books (months not active)', bLabel: 'As per GSTR-3B (excl. RCM)',
      });
  }
  const afterCarpet = carpetBooksOn ? ', after residential-area reversal' : '';
  const dtiMissingLabel = dtiMissing.map((m) => MONTH_LABEL[m]).join(', ');
  const dtiLines = FY_MONTHS.filter((m) => itcPresent[m]).map((m) => ({
    key: `dti.${m}`,
    label: qItc.includes(m) ? `${MONTH_LABEL[QUARTERS.find((x) => x[2] === m)![0]]}–${MONTH_LABEL[m]}` : MONTH_LABEL[m],
    diff: withT(0, subT(dtiBooksOf(m), dtiMonths[m].asPer3B)),
  })).concat(dti3bNilProven ? [{ key: 'dti.no3b', label: `${dtiMissingLabel} (GSTR-3B not fetched; GSTR-9 6A shows it claimed nil)`, diff: dtiMissingBooks }] : []);
  FY_MONTHS.forEach((m) => {
    if (!itcPresent[m]) return;
    const q = qItc.includes(m) ? QUARTERS.find((x) => x[2] === m)! : null;
    const books = dtiBooksOf(m);
    const label = q ? `${MONTH_LABEL[q[0]]}–${MONTH_LABEL[m]} (quarterly GSTR-3B)` : MONTH_LABEL[m];
    push(`dti.${m}`, 'duties', `Input tax ${label}: books vs GSTR-3B`, withT(0, books), withT(0, dtiMonths[m].asPer3B), {
      direction: 'Books − 3B', aLabel: `${q ? 'Net purchase ITC (books, quarter)' : 'Net purchase ITC (books)'}${afterCarpet}`, bLabel: 'As per GSTR-3B (excl. RCM)',
      bvp: !ctx.noItcBuilder, yearDiff: dtiYear, yearLines: dtiLines, itcFlip: true, optional: true,
      yearUnfetched: dtiMissing.length && !dti3bNilProven ? { label: dtiMissingLabel, books: dtiMissingBooks } : undefined,
    });
  });
  let yearOnTotal = false;
  if (yearAsks && !ctx.noItcBuilder && itcMonths.length) {
    // One difference is asked once: 7J vs books (the hard stop) holds the same ITC wherever it differs the same way
    // round by as much. A head the GSTR-3Bs over-claim while 6A1 is still free is asked here too, as only this line
    // can say it was the previous FY's; once 7J vs books has its own reason, that stands for both.
    const gap = subT(t7J, asPerBook);
    const booksClosed = !!closedOnItsOwn(J['itc.books'], withT(0, gap), false, {
      key: 'itc.books', hasTax: true, hasTaxable: false, tol, t10: 0, t11: 0, t12, t13, rowsTogether: 0, ...(itcStop ? { itcStop: { insideA: subT(insideA, insideAOut) } } : {}), ...(ctx.reasonSideLegacy ? {} : { reasonSide: { t12Months } }),
    });
    // Where part of last year's ITC came off the 3B but the rest is not proved, this line says why.
    const proved = prev6a1ByKey['dti.year'];
    const free6A1 = tax(...(['i', 'c', 's', 'x'] as const).map((h) => (lastYearOff[h] > 0 ? left6A1[h] : proved[h])) as [number, number, number, number]);
    const books = addT(...itcMonths.map(dtiBooksOf), ...(dti3bNilProven ? [taxOf(dtiMissingBooks)] : []));
    const per3B = addT(...itcMonths.map((m) => dtiMonths[m].asPer3B));
    // Total (incl. LYE) holds last year's ITC on both sides, so its difference is this year's own: the reason sits there.
    yearOnTotal = maxAbs(withT(0, subT(dtiTotals.diff, subT(addT(books, lastYearOut), per3B)))) < 0.01;
    push('dti.year', 'duties', 'Input tax for the year: books vs GSTR-3B', withT(0, yearOnTotal ? dtiTotals.after : books), withT(0, yearOnTotal ? dtiTotals.asPer3B : subT(per3B, lastYearOut)), {
      direction: 'Books − 3B', aLabel: `${yearOnTotal && isNonZeroT(lye) ? 'Net purchase ITC (books, year, incl. last year effect)' : 'Net purchase ITC (books, year)'}${afterCarpet}`, bLabel: isNonZeroT(lastYearOut) && !yearOnTotal ? 'As per GSTR-3B (year, excl. RCM), less last year\'s ITC' : 'As per GSTR-3B (year, excl. RCM)',
      bvp: true, itcFlip: true, residual: dtiRest,
      elsewhere: { on: 'itc.books', less: (v) => lessAskedOnBooks(v, gap, tol, (h) => !booksClosed && v[h] < 0 && free6A1[h] > tol),
        // One answer serves both lines (29 Dec 2026, docs §41): the box shows every head until 7J vs books is answered.
        box: !booksClosed,
      },
    });
  }
  if (isNonZeroT(lye)) {
    push('dti.lye', 'duties', 'Last year effect (books; no 3B month)', withT(0, lye), val(), {
      direction: 'Books − 3B', aLabel: 'Last year effect', bLabel: '—', informational: true,
    });
  }
  push('dti.rcm', 'duties', 'RCM ITC: books vs GSTR-3B', withT(0, dtiRcmBooks), withT(0, dtiRcmPortal), {
    direction: 'Books − 3B', aLabel: rcmOnPortal ? 'RCM with ITC, paid in the year' : 'RCM with ITC, paid in the year (books)', bLabel: '3.1(d) less paid RCM with no ITC', informational: true,
  });
  // ITC P&L vs Duties & Taxes is one line, 'purchases.dt' (PL-INPUT row 81); the D&T input sheet's U29 is the same figure.
  const rcmLines = partASource === 'gstr9' ? [] : FY_MONTHS
    .filter((m) => (qRcm.includes(m) || !inQuarter(qRcm, m)) && (isNonZeroV(rcmBooksOf(m)) || isNonZeroV(partAMonths[m])))
    .map((m) => ({ key: `rcm.${m}`, label: qRcm.includes(m) ? `${MONTH_LABEL[QUARTERS.find((q) => q[2] === m)![0]]}–${MONTH_LABEL[m]}` : MONTH_LABEL[m], diff: rcmDiffMonths[m] }));
  // Only the annual 4G figure exists (partASource 'gstr9'): no month lines, compared once by rcm.annual.
  rcmLines.forEach(({ key, label }) => {
    const m = key.slice(4) as MonthKey;
    const q = qRcm.includes(m);
    push(key, 'rcm', `RCM ${label}${q ? ' (quarterly GSTR-3B)' : ''}: books vs portal`, rcmBooksOf(m), partAMonths[m], {
      direction: 'Books − Portal', aLabel: q ? 'Part B (books, quarter)' : 'Part B (books)', bLabel: 'Part A (portal)', hasTaxable: true, bvp: true, yearDiff: rcmDiff, yearLines: rcmLines, optional: true,
    });
  });
  if (yearAsks && rcmLines.length) {
    push('rcm.year', 'rcm', 'RCM for the year: books vs portal', rcmPartB, rcmPartA, {
      direction: 'Books − Portal', aLabel: 'Part B (books, year)', bLabel: 'Part A (portal, year)', hasTaxable: true,
      bvp: true, residual: yearResidual(rcmDiff, explainedBy(rcmLines, true), tol),
    });
  }
  if (partASource === 'gstr9') {
    push('rcm.annual', 'rcm', 'RCM (annual): books vs GSTR-9 4G', rcmPartB, rcmPartA, {
      direction: 'Books − Portal', aLabel: 'Part B (books)', bLabel: 'GSTR-9 4G', hasTaxable: true, bvp: true,
    });
  }
  if (!gstr9Present) {
    if (isNonZeroV(outwardBooksTotal)) {
      push('out.portal', 'portal', 'GSTR-9 Table 4 not fetched from the portal', outwardBooksTotal, val(), {
        direction: 'Books − GSTR-9', aLabel: 'As per books', bLabel: 'Not fetched', hasTaxable: true,
      });
    }
  } else outwardRows.forEach((r) => {
    if (!isNonZeroV(r.books) && !isNonZeroV(r.portal)) return;
    push(`out.${r.key}`, 'outward', `${r.label} (${r.table}): books vs GSTR-9`, r.books, r.portal, {
      direction: 'Books − GSTR-9', aLabel: 'As per books', bLabel: 'Auto-populated GSTR-9', hasTaxable: true, bvp: true,
    });
  });
  if (gstr9Present) {
    push('out.total', 'outward', 'Total outward supplies: books vs GSTR-9', outwardBooksTotal, outwardPortalTotal, {
      direction: 'Books − GSTR-9', aLabel: 'As per books', bLabel: 'Auto-populated GSTR-9', hasTaxable: true,
      bvp: true, children: isOutRow,
    });
  }
  push('itc.6J', 'itc', 'Table 6J: ITC availed (6I) vs 6A2', withT(0, t6.I), withT(0, t6.A2), {
    direction: '6I − 6A2', aLabel: '6I', bLabel: '6A2',
  });
  // 7J against the books is the ITC side's books-vs-portal line (12 Dec 2026): 6J and Annexure-2 J are nil by
  // construction (6B input services balances to 6A2), so this is where a difference in ITC shows. Claimed above
  // the books: Table 12 or DRC-03 (Payables carries the gap not in Table 12); below: Table 13 or lapsed.
  // The reason on Duties & Taxes' year line serves here too, head by head, where it explains this same ITC and holds by
  // this line's own rules (29 Dec 2026, Kunal; docs §41).
  const books7J = withT(0, subT(t7J, asPerBook));
  const yearLine = ctx.noItcBuilder || bvpLegacy ? undefined : diffs.find((d) => d.key === 'dti.year');
  const yearHolds = !!yearLine && yearLine.requiresReason && !yearLine.open && !yearLine.bvp?.problem;
  const checkBooks = (r: Pick<Parameters<typeof bvpProblem>[0], 'disposition' | 'split' | 'diff'>, text: string) => bvpProblem({
    key: 'itc.books', hasTax: true, hasTaxable: false, tol, t10: 0, t11: 0, t12, t13, rowsTogether: 0, text, ...r,
    ...(itcStop ? { itcStop: { insideA: subT(insideA, insideAOut) } } : {}),
  });
  const yearSays = yearHolds
    ? yearAnswerOnBooks(yearLine!.justification, negV(yearLine!.bvp!.residual), taxOf(books7J), tol)
      .map((x) => ({ ...x, problem: checkBooks({ disposition: x.disposition, split: x.split, diff: { ...val(), ...x.diff } }, yearLine!.justification?.text ?? '') }))
    : [];
  const served = yearSays.filter((x) => !x.problem);
  const notServed = yearSays.find((x) => x.problem)?.problem ?? undefined;
  push('itc.books', 'itc', 'ITC for the year: GSTR-9 7J vs books', withT(0, t7J), withT(0, asPerBook), {
    direction: '7J − Books', aLabel: 'Table 7J', bLabel: noItc ? 'As per books, after reversal in full (no-ITC scheme)' : `As per books (D&T net${afterCarpet})`, informational: bvpLegacy, bvp: noItc || !ctx.noItcBuilder, ruleMoved: withT(0, prevFyInBooks),
    ...(served.length ? { elsewhere: { on: 'dti.year', less: (v: ValTax) => {
      const rest = { ...v };
      served.forEach((x) => { rest[x.head] = 0; });
      return rest;
    }, said: (yearLine!.justification?.text ?? '').trim() } } : {}),
    ...(notServed ? { notServed } : {}),
  });
  // Table 13 above the ITC left unclaimed (25 Dec 2026): the answer is No, and the remark says why. Below it, 7J vs
  // books above asks. Only the heads above are compared.
  if (itcStop) {
    const above = (['i', 'c', 's', 'x'] as const).filter((h) => t13[h] - t13Suggested[h] > tol + 1e-9);
    const only = (t: Tax) => tax(...(['i', 'c', 's', 'x'] as const).map((h) => (above.includes(h) ? t[h] : 0)) as [number, number, number, number]);
    if (above.length) {
      // A reason that puts the whole of a head's Table 13 on "claimed next FY" has said why already (29 Dec 2026): not
      // asked again here, unless this line has a remark of its own.
      const bl = diffs.find((d) => d.key === 'itc.books');
      const ownSays = bl?.bvp && bl.requiresReason && !bl.open && !bl.bvp.problem ? claimedNextFy(bl.justification, bl.bvp.residual) : null;
      const yearT13 = yearHolds ? claimedNextFy(yearLine!.justification, negV(yearLine!.bvp!.residual)) : null;
      const by = (h: keyof Tax): string | null => {
        const fits = (v: Tax | null) => !!v && Math.abs(v[h] - t13[h]) <= tol + 1e-9;
        if (fits(ownSays) && saysWhy(bl!.justification?.text)) return bl!.justification!.text.trim();
        return served.some((x) => x.head === h) && fits(yearT13) && saysWhy(yearLine!.justification?.text) ? yearLine!.justification!.text.trim() : null;
      };
      const said = above.filter((h) => by(h));
      const saidRest = said.length && !(J['itc.t13']?.text ?? '').trim() ? {
        text: [...new Set(said.map((h) => by(h)!))].join(' '),
        residual: withT(0, tax(...(['i', 'c', 's', 'x'] as const).map((h) => (above.includes(h) && !said.includes(h) ? t13[h] - t13Suggested[h] : 0)) as [number, number, number, number])),
      } : undefined;
      push('itc.t13', 'itc', 'Table 13 vs ITC left unclaimed this year (books − 7J)', withT(0, only(t13)), withT(0, only(t13Suggested)), {
        direction: 'Table 13 − unclaimed', aLabel: 'Table 13', bLabel: 'Books − 7J', sayWhy: true,
        ...(saidRest ? { explained: saidRest } : {}),
      });
    }
  }
  // Import of goods in Table 13 never sits in 8C (31 Dec 2026): how much of it is import is said, never assumed.
  const importProblem = ctx.noItcBuilder || importIn13.kept ? null : t13ImportProblem(importIn13);
  if (importProblem) {
    const m = importIn13;
    push(T13_IMPORT_KEY, 'itc', m.unanswered ? 'Table 13: how much of the IGST is import of goods (8H1), not 8C' : '8C and 8H1 against Table 13: import of goods counted twice',
      withT(0, m.unanswered ? tax(m.t13.i, 0, 0, m.t13.x) : tax(m.over!.i, 0, 0, m.over!.x)), val(), {
        direction: m.unanswered ? 'To be split' : 'Above Table 13', aLabel: m.unanswered ? 'Table 13, IGST and cess' : '8C + 8H1 above Table 13', bLabel: 'Nil', mustTie: importProblem,
      });
  }
  // 4B(1) of the GSTR-3Bs against what GSTR-9 says it held (7A2, Rule 42 / 43 as reversed, 7E): equal unless
  // 7E (or 7A2 / 7C / 7D above 4B(1)) was typed.
  const t7In4B1 = addT(t7.A2, r42In4B1, r43In4B1, t7.E);
  if (!bvpLegacy && !ctx.noItcBuilder && (anyMonthPresent || isNonZeroT(monthly4B1)) && maxAbs(withT(0, subT(t7In4B1, monthly4B1))) > tol + 1e-9) {
    push('itc.7e4b1', 'itc', 'Table 7 (7A2 + Rule 42 / 43 + 7E) vs reversed in GSTR-3B 4B(1)', withT(0, t7In4B1), withT(0, monthly4B1), {
      direction: 'GSTR-9 − 3B', aLabel: '7A2 + 7C/7D reversed + 7E', bLabel: 'GSTR-3B 4B(1)', bvp: true,
    });
  }
  push('ann1.income', 'annexures', 'Annexure-1: income as per books vs GSTR-9', ann1E, ann1F, {
    direction: 'Books − GSTR-9', aLabel: 'Total as per books (E)', bLabel: 'Auto-calculated GSTR-9 (F)', hasTaxable: true,
    bvp: true, children: (k) => isOutRow(k) || (yearAsks ? /^rcm\.(year|annual)$/ : /^rcm\./).test(k),
  });
  push('ann1.paid', 'annexures', 'Annexure-1: tax payable (books) vs paid (Table 9)', withT(0, ann1Payable), withT(0, ann1Paid), {
    direction: 'Payable − Paid', aLabel: 'Payable (books)', bLabel: 'Paid (GSTR-9 Table 9)', bvp: true,
    // The year's output tax and RCM against the GSTR-3Bs, seen once more: explained there, it is not asked again.
    ...(yearAsks ? { elsewhere: { on: 'dto.year', less: (v: ValTax) => {
      const year = diffs.filter((d) => /^(dto\.year|rcm\.(year|annual))$/.test(d.key));
      if (!year.some((d) => d.key === 'dto.year') || year.some((d) => d.open)) return v;
      const said = addV(...year.map((d) => d.diff));
      const rest = { ...v };
      (['i', 'c', 's', 'x'] as const).forEach((h) => { if (Math.abs(v[h] - said[h]) <= tol + 1e-9) rest[h] = 0; });
      return rest;
    } } } : {}),
  });
  push('ann2.J', 'annexures', 'Annexure-2: excess ITC claimed / to be claimed (J)', withT(0, ann2.E), withT(0, ann2.I), {
    direction: 'E − I', aLabel: 'Total (E)', bLabel: 'Net ITC as per portal (I)',
  });
  if (gstr9Present) {
    // Table 5 against the portal's auto-populated Table 5 — a cross-check only (Table 5 is filed from books).
    const t5Pairs: Array<[string, string, number, number]> = [
      ['5A', 'Zero rated (export) without tax', g5.A.t, num(T5P.zero_rtd)],
      ['5B', 'SEZ without tax', g5.B.t, num(T5P.sez)],
      ['5C', 'Reverse charge (recipient pays)', g5.C.t, num(T5P.rchrg)],
      ['5C1', 'E-commerce operator pays u/s 9(5)', g5.C1.t, num(T5P.ecom_14)],
      ['5D', 'Exempted', g5.D.t, num(T5P.exmt)],
      ['5E', 'Nil rated', g5.E.t, num(T5P.nil)],
      ['5F', 'Non-GST supply', g5.F.t, num(T5P.non_gst)],
      ['5H', 'Credit notes', g5.H.t, num(T5P.cr_nt)],
      ...(bvpLegacy ? [] : [
        ['5I', 'Debit notes', g5.I.t, num(T5P.dr_nt)],
        ['5J', 'Amendments (+)', g5.J.t, num(T5P.amd_pos)],
        ['5K', 'Amendments (−)', g5.K.t, num(T5P.amd_neg)],
      ] as Array<[string, string, number, number]>),
    ];
    t5Pairs.forEach(([code, label, books, portal]) => {
      if (Math.abs(books) < 0.005 && Math.abs(portal) < 0.005) return;
      push(`g9.t5.${code}`, 'gstr9', `Table ${code} ${label}: books vs portal`, val(books), val(portal), {
        direction: 'Books − Portal', aLabel: 'As per books (Part B)', bLabel: 'Auto-populated Table 5', hasTaxable: true, hasTax: false, informational: true, bvp: true,
      });
    });
    if (t9Portal && !bvpLegacy) {
      // The tax Table 4 (with 10 and 11) declares against the tax payable in Table 9 (the GSTR-3Bs), per head
      // (11 Dec 2026): a supply left out of Table 4 whose tax was paid in a 3B shows here.
      // Table 9 also holds the tax of an earlier FY's supplies declared in this FY's 3Bs (taken off Table 4, §6 position 49).
      // The tax on 10 − 11 counts only where Table 9 can hold it (t10TaxInTable9, 25 Dec 2026): what Table 14 pays,
      // or the next FY's return reduces, was never in this FY's GSTR-3Bs.
      const payable9 = tax(t9.igst.payable, t9.cgst.payable, t9.sgst.payable, t9.cess.payable);
      const own = addT(taxOf(g4.N), pyTax);
      const net1011 = subT(taxOf(t10), taxOf(t11));
      const in9 = t10TaxInTable9(subT(own, payable9), net1011, t14Paid, tol);
      const declared = addT(own, in9);
      const apart = maxAbs(withT(0, subT(net1011, in9))) > 0.004 ? ', less what Table 14 or the next FY\'s return carries' : '';
      push('g9.4n9', 'gstr9', `Tax in Table 4N (+ 10 − 11${pyInUse ? ' + previous FY supplies' : ''}) vs tax payable in Table 9`, withT(0, declared), withT(0, payable9), {
        direction: `4N + 10 − 11${pyInUse ? ' + prev FY' : ''} − Table 9`, aLabel: `4N + 10 − 11${pyInUse ? ' + previous FY supplies' : ''} (tax${apart})`, bLabel: 'Table 9 payable (GSTR-3B)', bvp: true,
      });
    }
  }
  // The earlier FY's supplies taken off Table 4 against the previous FY's GSTR-9 Tables 10 − 11 (Annexure-4), tax:
  // what this year's returns declared for that year should be what that year's GSTR-9 reported (§6 position 49).
  const prevT10net = subT(tin(A.a4.c10), tin(A.a4.c11));
  if (pyInUse && (isNonZeroT(prevT10net) || isNonZeroT(pyTax))) {
    push('ann4.prevfy', 'annexures', 'Previous FY Tables 10 − 11 vs previous FY supplies taken off Table 4 (tax)', withT(0, prevT10net), withT(0, pyTax), {
      direction: 'Prev 10 − 11 − taken off', aLabel: 'Previous FY GSTR-9 Tables 10 − 11', bLabel: 'Taken off this year\'s Table 4', informational: true,
    });
  }
  if (isNonZeroT(tin(A.a4.c13)) || isNonZeroT(t6A1)) {
    push('ann4.c13', 'annexures', 'Previous FY Table 13 vs this FY 6A1', withT(0, tin(A.a4.c13)), withT(0, t6A1), {
      direction: 'Prev 13 − 6A1', aLabel: 'Previous FY GSTR-9 Table 13', bLabel: 'This FY 6A1', informational: true,
    });
  }
  // The portal takes no negative 8C (a negative Table 13, or a typed 8C below nil).
  const t8CNeg = minT0(t8.C);
  if (isNonZeroT(t8CNeg)) {
    push('g9.8C', 'gstr9', 'Table 8C below nil: the portal takes no negative 8C', withT(0, t8CNeg), val(), {
      direction: '8C below nil', aLabel: '8C (negative part)', bLabel: 'Nil',
    });
  }
  // Table 14 is the differential tax on Tables 10 and 11 (12 Dec 2026): its payable is the tax on 10 less 11
  // (table14.ts; a minus when a credit note of Table 11 is the bigger one, whose Paid is the same minus by itself,
  // 31 Dec 2026), all of it paid, and what is paid stands behind a set-off in Payables (the clause-9
  // payable already carries the tax of a supply declared only in Table 10, as Table 9 does not hold it).
  // POSITION (17 Dec 2026, Kunal): Table 10 supplies are declared in the next FY's GSTR-1 and their tax is
  // usually paid in that year's GSTR-3B, never by DRC-03. So a GSTR-3B set-off (output side, its filed copy on
  // record) in a return period after this FY ends backs Table 14 paid as a DRC-03 does. A GSTR-3B of this FY
  // does not: that tax is already in Table 9.
  let t14Backing: { paid: Tax; next3b: Tax } | null = null;
  if (!bvpLegacy) {
    const t14ToPay = tax(T14.igst.payable, T14.cgst.payable, T14.sgst.payable, T14.cess.payable);
    if (isNonZeroT(t14ToPay) || isNonZeroT(t14Paid)) {
      push('g9.t14.paid', 'gstr9', 'Table 14 paid vs payable (tax on Table 10 less Table 11)', withT(0, t14Paid), withT(0, t14ToPay), {
        direction: 'Paid − Payable', aLabel: 'Table 14 paid', bLabel: 'Table 14 payable',
        mustTie: 'Pay the whole of Table 14 payable (in a GSTR-3B of the next FY or by DRC-03) before filing, and type it as paid. Where payable is a minus, Paid is the same minus by itself.',
      });
      const fyEnd = ctx.financialYear ?? '';
      const setOffNext3b = addT(...liveSetOffs
        .filter((o) => o.side === 'output' && o.method === 'gstr3b' && isAfterFyPeriod(o.gstr3bPeriod, fyEnd))
        .map((o) => o.tax));
      // Pushed once the DRC-03 lines are known: a DRC-03 set off against output lines closed as "Paid through
      // DRC-03" pays those lines, so it backs Table 14 only above their tax (18 Dec 2026 sweep).
      t14Backing = { paid: t14Paid, next3b: setOffNext3b };
    }
  }
  // A system-computed GSTR-9 figure typed over by hand (12 Dec 2026): the books are compared with the typed
  // figure, so the change itself needs a reason against what the portal computed. Cells typed before the
  // system figure was kept (PortalDoc.system) carry none and show no line.
  if (!bvpLegacy) {
    Object.entries(P.system ?? {}).forEach(([path, sys]) => {
      if (!P.manual?.[path]) return;
      const now = pnum(getPath(P, path));
      if (Math.abs(now - num(sys)) < 0.005) return;
      push(`typed.${path}`, 'portal', `Typed over the system-computed GSTR-9: ${portalPathLabel(path)}`, val(now), val(num(sys)), {
        direction: 'Typed − System', aLabel: 'Typed', bLabel: 'System-computed', hasTaxable: true, hasTax: false,
      });
    });
    if (t9Portal) TABLE9_HEADS.forEach((h) => {
      const o = G.t9Payable?.[h];
      if (o === null || o === undefined || Math.abs(num(o) - num(T9[h].payable)) < 0.005) return;
      push(`typed.t9payable.${h}`, 'gstr9', `Table 9 ${h.toUpperCase()} payable typed over the system-computed figure`, withT(0, headT(h, num(o))), withT(0, headT(h, num(T9[h].payable))), {
        direction: 'Typed − System', aLabel: 'Typed', bLabel: 'System-computed',
      });
    });
  }
  push('g9.8D', 'gstr9', 'Table 8D: ITC in GSTR-2B not availed [8A − (8B + 8C)]', withT(0, t8.A), withT(0, addT(t8.B, t8.C)), {
    direction: '8A − (8B + 8C)', aLabel: '8A', bLabel: '8B + 8C',
  });
  TABLE9_HEADS.forEach((h) => {
    // Table 9 payable carries the additional liability declared in Table 4 (§6 position 50), paid by DRC-03 outside
    // Table 9: that much of the gap is explained (the DRC-03 itself is asked by Payables' clause-9 difference).
    const adH = adTax[headOf[h]];
    const adExplains = adInUse && Math.abs(adH) > 0.005 && Math.abs(t9[h].payable - t9[h].paid - adH) <= Math.max(1, tol);
    push(`g9.t9.${h}`, 'gstr9', `Table 9 ${h.toUpperCase()}: payable vs paid${adExplains ? ' (additional liability paid by DRC-03)' : ''}`, withT(0, headT(h, t9[h].payable)), withT(0, headT(h, t9[h].paid)), {
      direction: 'Payable − Paid', aLabel: 'Tax payable', bLabel: 'Total paid', ...(adExplains ? { informational: true } : {}),
    });
  });
  // GSTR-9C not enabled for the client and year: none of its lines exist (§38). What is typed there stays saved.
  if (!ctx.no9c) push('gstr9c.5R', 'gstr9c', 'GSTR-9C 5R: un-reconciled turnover (Q − P)', val(t5Q), val(t5P), {
    direction: 'Q − P', aLabel: 'As per GSTR-9 (Q)', bLabel: 'After adjustments (P)', hasTaxable: true, hasTax: false, remark: { table: '6', text: C.t6Reasons },
  });
  if (!ctx.no9c && builderAdv) {
    // A builder's Table 5 turns the books into the advance received (closing − opening + revenue) only
    // when 5A is the revenue the roll-forward recognises; any gap lands in 5P unexplained (2 Dec 2026).
    push('gstr9c.builder.5A', 'gstr9c', 'Builder: 5A (audit report) vs revenue recognised in the advance roll-forward', val(t5A), val(builderAdv.revenue), {
      direction: '5A − revenue', aLabel: '5A turnover as per audit report', bLabel: 'Revenue recognised (Sales › Advances)', hasTaxable: true, hasTax: false,
    });
  }
  if (!ctx.no9c) {
    // The portal refuses the 9C upload when 5Q or 9Q differs from the GSTR-9 (annul_turn_decl,
    // tot_amt_paid), and then 5R / 9R with them (unrec_turnovr, unrec_tax_turn). No reason closes these.
    const asFiled = filedTurnover !== null ? 'GSTR-9 as filed' : 'GSTR-9 working';
    push('gstr9c.5Q', 'gstr9c', 'GSTR-9C 5Q: annual turnover declared vs GSTR-9 (5N + 10 − 11)', val(t5Q), val(t5QDefault), {
      direction: '9C 5Q − GSTR-9', aLabel: 'GSTR-9C 5Q', bLabel: `${asFiled} 5N + 10 − 11`, hasTaxable: true, hasTax: false,
      mustTie: '5Q was typed over and differs from the filed GSTR-9; the portal refuses it. Reset it.',
    });
    push('gstr9c.9Q', 'gstr9c', 'GSTR-9C 9Q: total amount paid vs GSTR-9 (Table 9 payable + Table 14 paid)', withT(0, c9Q), withT(0, c9QDefault), {
      direction: '9C 9Q − GSTR-9', aLabel: 'GSTR-9C 9Q', bLabel: `${filedPaid ? 'GSTR-9 as filed' : 'GSTR-9 working'} Table 9 payable + 14 paid`,
      mustTie: '9Q was typed over and differs from the filed GSTR-9; the portal refuses it. Reset it.',
    });
  }
  if (!ctx.no9c) {
    // A cell the portal checks against the filed GSTR-9 that has not come from it yet. GSTR-9 and 9C are
    // prepared together, so before the GSTR-9 is filed the cell shows the working's GSTR-9, marked
    // provisional: it does not stop Mark prepared, Verify or Review & lock; only the portal JSON
    // waits for the pull (Kunal, 11 Dec 2026). Legacy (locked before 10 Dec 2026): open until typed.
    const missing = (key: string, label: string, a: ValTax, hasTax: boolean) => diffs.push({
      key, step: 'gstr9c', label, a, b: val(), diff: val(), direction: 'Filed GSTR-9', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed',
      hasTaxable: !hasTax, hasTax, informational: !g9Legacy, requiresReason: g9Legacy, justification: null, stale: false,
      mustTie: g9Legacy ? 'Type it from the filed GSTR-9, paise included.' : G9_PROVISIONAL_NOTE, open: g9Legacy,
    });
    const verb = g9Legacy ? 'confirm' : 'pull';
    if (filedTurnover === null) missing('gstr9c.g9filed.5Q', `GSTR-9C 5Q: ${verb} the turnover from the filed GSTR-9`, val(totalTurnover.t), false);
    if (!filedPaid) missing('gstr9c.g9filed.9Q', `GSTR-9C 9Q: ${verb} the amount paid from the filed GSTR-9`, withT(0, g9For9Q), true);
    if (!g9Legacy && filedTaxable === null) missing('gstr9c.g9filed.7F', 'GSTR-9C 7F: pull the taxable turnover from the filed GSTR-9', val(workingTaxable), false);
    if (!g9Legacy && !pulledItc) missing('gstr9c.g9filed.12E', 'GSTR-9C 12E / 14S: pull the ITC claimed (7J) from the filed GSTR-9', withT(0, t7J), true);
  }
  if (!ctx.no9c && filedTaxable !== null) {
    push('gstr9c.g9vsfiled.taxable', 'gstr9c', 'GSTR-9 working vs GSTR-9 as filed: taxable turnover (4N − 4G − 4G1 + 10 − 11)', val(workingTaxable), val(filedTaxable), {
      direction: 'Working − filed', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed', hasTaxable: true, hasTax: false, informational: true,
    });
  }
  if (!ctx.no9c && pulledItc) {
    push('gstr9c.g9vsfiled.itc', 'gstr9c', 'GSTR-9 working vs GSTR-9 as filed: ITC claimed (7J)', withT(0, t7J), withT(0, pulledItc), {
      direction: 'Working − filed', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed', informational: true,
    });
  }
  if (!ctx.no9c && filedTurnover !== null) {
    push('gstr9c.g9vsfiled.turnover', 'gstr9c', 'GSTR-9 working vs GSTR-9 as filed: total turnover (5N + 10 − 11)', val(totalTurnover.t), val(filedTurnover), {
      direction: 'Working − filed', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed', hasTaxable: true, hasTax: false, informational: true,
    });
  }
  if (!ctx.no9c && filedPaid) {
    push('gstr9c.g9vsfiled.paid', 'gstr9c', 'GSTR-9 working vs GSTR-9 as filed: 9Q (Table 9 payable + Table 14 paid)', withT(0, g9For9Q), withT(0, filedPaid), {
      direction: 'Working − filed', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed', informational: true,
    });
  }
  if (!ctx.no9c) push('gstr9c.7G', 'gstr9c', 'GSTR-9C 7G: un-reconciled taxable turnover (F − E)', val(c7.F), val(c7.E), {
    direction: 'F − E', aLabel: 'As per GSTR-9 (F)', bLabel: 'After adjustments (E)', hasTaxable: true, hasTax: false, remark: { table: '8', text: C.t8Reasons },
  });
  if (!ctx.no9c) push('gstr9c.9R', 'gstr9c', 'GSTR-9C 9R: un-reconciled payment (Q − P)', withT(0, c9Q), withT(0, taxOf(c9P)), {
    direction: 'Q − P', aLabel: 'As per GSTR-9 (Q)', bLabel: 'Rate-wise (P)', remark: { table: '10', text: C.t10Reasons },
  });
  if (!ctx.no9c) push('gstr9c.12F', 'gstr9c', 'GSTR-9C 12F: un-reconciled ITC (E − D)', withT(0, c12E), withT(0, c12D), {
    direction: 'E − D', aLabel: 'Claimed in GSTR-9 (E)', bLabel: 'As per books (D)', remark: { table: '13', text: C.t13Reasons },
    ...(c13Auto || said12F ? { explained: { text: c13Auto ?? '', parts: c12Parts, residual: withT(0, said12F ? subT(c12Left, said12F.part) : c12Left), ...(said12F ? { reported: said12F.text } : {}) } } : {}),
    takenOff: { where: 'row 12C (claimed in the next FY)', amount: withT(0, c12C) },
  });
  if (!ctx.no9c && itc12On) {
    // A typed-over 12B / 12C that no longer says what GSTR-9 reports needs its own reason.
    ([['B', 'Table 6A1', c12B, c12Default.B, C.t12B], ['C', 'Table 13 less Table 12', c12C, c12Default.C, C.t12C]] as const).forEach(([k, tbl, v, g9v, typed]) => {
      if (typed === null || typed === undefined) return;
      push(`gstr9c.12${k}`, 'gstr9c', `GSTR-9C 12${k} (typed) vs GSTR-9 ${tbl}`, withT(0, v), withT(0, g9v), {
        direction: `12${k} − ${tbl}`, aLabel: `12${k} as typed`, bLabel: `GSTR-9 ${tbl}`,
      });
    });
    // GSTR-9 as filed against the working, as for the figures the portal checks.
    ([['6A1', 'preceding FY ITC claimed this FY (6A1)', t6A1, filed6A1], ['13', 'ITC availed in the next FY (Table 13)', t13, filedNext?.t13], ['12', 'ITC reversed in the next FY (Table 12)', t12, filedNext?.t12]] as const).forEach(([k, what, w9, f9]) => {
      if (!f9) return;
      push(`gstr9c.g9vsfiled.${k}`, 'gstr9c', `GSTR-9 working vs GSTR-9 as filed: ${what}`, withT(0, w9), withT(0, f9), {
        direction: 'Working − filed', aLabel: 'GSTR-9 working', bLabel: 'GSTR-9 as filed', informational: true,
      });
    });
  }
  // 14T is S − R as the form and the 9C utility read it (it was R − S before 23 Nov 2026; a
  // justification recorded against the old sign still stands, see `legacyFlip`).
  if (!ctx.no9c) push('gstr9c.14T', 'gstr9c', 'GSTR-9C 14T: un-reconciled ITC by expense head (S − R)', withT(0, c14S), withT(0, taxOf(c14.R)), {
    direction: 'S − R', aLabel: 'Claimed in GSTR-9 (S)', bLabel: 'Eligible ITC by head (R)', legacyFlip: true, remark: { table: '15', text: C.t15Reasons },
    ...(c15Auto || said14T ? { explained: { text: c15Auto ?? '', parts: c14Parts, residual: withT(0, said14T ? addT(c14Left, said14T.part) : c14Left), ...(said14T ? { reported: said14T.text, mayWrite: withT(0, c14Left) } : {}) } } : {}),
  });

  // One remark for one difference (30 Dec 2026, docs §55): a line with none reads the one written where the same money
  // shows. Before the DRC-03 lines are taken, which read a line's own reason only, so nothing is paid twice.
  // Workings locked before the 11 Dec 2026 rule keep the earlier reading.
  // What an ITC remark says is what its reason holds, here and on 12F / 14T (1 Jan 2027, docs §87).
  if (!bvpLegacy) judgeItcWords(diffs, { financialYear: ctx.financialYear, tolerance: tol, legacy: !!ctx.itcWordsLegacy, t12, t13 });
  if (!bvpLegacy) shareRemarks(diffs, {
    tolerance: tol,
    financialYear: ctx.financialYear,
    // "Claimed next FY, Table 13" is right on a GSTR-9 line and never goes to a GSTR-9C one but 14T (docs §84).
    stopped: (key, text) => !ctx.c9RemarkLegacy && !!remarkStop(key, text, ctx.financialYear),
    tableText: (key) => { const f = GSTR9C_LINKED_REASONS[key]?.field; return f ? C[f] ?? '' : ''; },
    check: (d, j) => {
      const flip = /^dti\./.test(d.key);
      const read = (v: ValTax) => (flip ? negV(v) : v);
      return bvpProblem({
        key: d.key, disposition: j.disposition, split: j.split, text: j.text, diff: read(d.bvp!.residual), hasTax: d.hasTax, hasTaxable: d.hasTaxable, tol,
        t10: t10.t, t11: t11.t, t10v: t10, t11v: t11, t12, t13, rev3b: rev3bByKey[d.key], prev6a1: prev6a1ByKey[d.key], ...rowsFor(d.key), lockedBefore: ctx.itcStopLegacy, prevFy: prevFyByKey[d.key], prevExcess: prevExcessFor(d.key),
        ...(d.key === 'dti.year' ? { prev6a1Year } : {}),
        ...sideRule, ...(!ctx.reasonSideLegacy && d.key === 'itc.books' ? { reasonSide: { t12Months } } : {}),
        ...(itcStop && d.key === 'itc.books' ? { itcStop: { insideA: subT(insideA, insideAOut) } } : {}),
        yearDiff: null,
      });
    },
  });

  /** Annexure-3 and the balance, after a line was put on a side of Payables below. */
  const retotalPayables = () => {
    alreadyPaid = addT(payOutput.setOff, payInput.setOff);
    ann3Rule4243 = addT(...payInput.components.filter((c) => /^(r4[23]|carpet)/.test(c.key)).map((c) => c.value));
    ann3Total = addT(payOutput.net, payInput.net);
    ann3Payable = addT(payOutput.payable, payInput.payable);
    ann3Excess = addT(payOutput.excess, payInput.excess);
    ann3Balance = addT(payOutput.balance, payInput.balance);
    drc03Unpaid = maxAbs(withT(0, drc03SetOff)) < 0.005 || maxAbs(withT(0, ann3Balance)) > tol + 1e-9;
  };
  // Last year's excess tax adjusted in this year's GSTR-3B (31 Dec 2026, docs §62): the clause 9 difference holds it as
  // tax payable, though last year paid it, so it comes off once, never below nil, before the DRC-03 lines are measured.
  const prevExcessTaken = bvpLegacy ? tax() : drc03TaxOnce(diffs
    .filter((d) => d.bvp && !d.open && !d.stale && !d.bvp.problem && d.requiresReason && hasDisposition(d.justification, 'prev_excess'))
    .map((d) => ({ key: d.key, tax: maxT0(taxOf(partDiffs(d.justification, d.bvp!.residual).find((p) => p.disposition === 'prev_excess')!.diff as ValTax)) })));
  if (isNonZeroT(prevExcessTaken)) {
    const inClause9 = maxT0(ann1PayDiff);
    const off = tax(Math.min(prevExcessTaken.i, inClause9.i), Math.min(prevExcessTaken.c, inClause9.c), Math.min(prevExcessTaken.s, inClause9.s), Math.min(prevExcessTaken.x, inClause9.x));
    // Paise left on the head are the year's rounding, not tax to pay.
    (['i', 'c', 's', 'x'] as const).forEach((h) => { if (off[h] > 0.004 && inClause9[h] - off[h] <= tol + 1e-9) off[h] = inClause9[h]; });
    if (isNonZeroT(off)) {
      outputComponents.push({ key: 'prevExcess', label: 'Less: previous FY\'s excess tax already paid, adjusted in this year\'s GSTR-3B', value: negT(off) });
      payOutput = payableSide('output', outputComponents);
      retotalPayables();
    }
  }

  // Books-vs-portal lines closed as "Paid through DRC-03": their tax is what the client pays by DRC-03.
  // Each line's tax is the part owed, per head (drc03Owed, 18 Dec 2026): a head running the other way (output
  // paid above the books, ITC claimed below them, a payment under the wrong head) is never tax due. Workings
  // locked before PAY_DRC03_FROM keep the earlier reading (every head, either way) while locked.
  const drc03Lines: Workings['payables']['drc03Lines'] = bvpLegacy ? [] : diffs
    .filter((d) => d.bvp && !d.bvp.autoOffset && d.requiresReason && hasDisposition(d.justification, 'drc03'))
    .map((d) => {
      // A split line carries only its DRC-03 part (18 Dec 2026).
      const r = partDiffs(d.justification, d.bvp!.residual).find((p) => p.disposition === 'drc03')!.diff;
      const tax = ctx.payDrc03Legacy
        ? { i: Math.abs(r.i), c: Math.abs(r.c), s: Math.abs(r.s), x: Math.abs(r.x) }
        : drc03Owed(d.key, r);
      return { key: d.key, step: d.step, label: d.label, tax };
    });
  // The ITC lines carry the whole excess over the books; what Table 12 shows reversed in the next FY's GSTR-3B is
  // not paid by DRC-03 (and Annexure-3 row 3 already carries only the rest), so it is taken off once (18 Dec 2026):
  // the part of Table 12 not already standing for ITC lines closed as "Reversed next FY (Table 12)".
  const t12Used = drc03TaxOnce(diffs
    .filter((d) => d.bvp && d.requiresReason && !(d.optional && d.bvp.problem) && isItcLine(d.key) && hasDisposition(d.justification, 't12'))
    .map((d) => ({ key: d.key, tax: drc03Owed(d.key, partDiffs(d.justification, d.bvp!.residual).find((p) => p.disposition === 't12')!.diff) })));
  const drc03LessItc = ctx.payDrc03Legacy || t12Legacy ? undefined : maxT0(subT(t12, t12Used));
  const isInputLine = (k: string) => /^(dti|itc|ann2)\./.test(k);
  const drc03Side = (side: 'output' | 'input') =>
    drc03TaxOnce(drc03Lines.filter((l) => isInputLine(l.key) === (side === 'input')), { lessItc: drc03LessItc });
  // POSITION (18 Dec 2026, Kunal): a line closed as "Paid through DRC-03" is tax the client pays by DRC-03, even
  // when the year's other differences net its side of Payables to nil (e.g. last year's tax paid in April's
  // GSTR-3B against August's books tax not paid): an excess paid on one return is not a payment of another.
  // So the tax such lines hold above what the side already carries for the SAME money is its own line in
  // Payables, per head, and the voluntary DRC-03 is set off against it in the register. The same money is the
  // clause 9 difference, GSTR-9C Table 11 and Annexure-3 row 4 on the output side, and Annexure-3 row 3 (excess
  // ITC), GSTR-9C Table 16 and row 4 on the input side. RCM outside the books (row 2), Rule 42 / 43, their
  // interest and s.18(6) capital goods are other money and never absorb it (18 Dec 2026 sweep). Workings locked
  // before PAY_DRC03_FROM keep the lines listed beside the payable only, while locked.
  const sameMoney = (side: 'output' | 'input') => maxT0(addT(...(side === 'output' ? outputComponents : inputComponents)
    .filter((c) => !c.own && (side === 'output' ? ['clause9', 'c11', 'other', 'prevExcess'] : ['excessItc', 'c16', 'other', ...(carpetBooksOn ? ['carpet'] : [])]).includes(c.key))
    .map((c) => c.value)));
  if (!bvpLegacy && !ctx.payDrc03Legacy && drc03Lines.length) {
    const shortOut = maxT0(subT(drc03Side('output'), sameMoney('output')));
    const shortIn = maxT0(subT(drc03Side('input'), sameMoney('input')));
    const drc03Label = 'Books-vs-portal lines closed as “Paid through DRC-03”, above what this side already carries for them (voluntary DRC-03)';
    if (isNonZeroT(shortOut)) {
      outputComponents.push({ key: 'drc03Bvp', label: drc03Label, value: shortOut, own: true });
      payOutput = payableSide('output', outputComponents);
    }
    if (isNonZeroT(shortIn)) {
      inputComponents.push({ key: 'drc03Bvp', label: drc03Label, value: shortIn, own: true });
      payInput = payableSide('input', inputComponents);
    }
    if (isNonZeroT(shortOut) || isNonZeroT(shortIn)) retotalPayables();
  }
  // ---------------------------------------------------------------- interest the working finds (1 Jan 2027, docs §81)
  // Late GSTR-3Bs, tax and RCM paid late or still payable, s.18(6) and excess ITC: each its own money (own), placed
  // after every tax line is known and before the set-offs are judged.
  let autoInterest: AutoInterest | null = null;
  let r42Out = r42;
  let r43Out = r43;
  let carpetOut = carpet;
  if (ctx.interestSrc && ctx.financialYear) {
    const valueOf = (side: 'output' | 'input', keys: string[]) =>
      addT(tax(), ...(side === 'output' ? outputComponents : inputComponents).filter((c) => keys.includes(c.key)).map((c) => c.value));
    // Annexure-3 row 4 may hold interest, fee or penalty typed by hand: no interest on those.
    const otherTax = (side: 'output' | 'input') =>
      addT(tax(), ...A.a3Other.filter((o) => (o.side ?? 'output') === side && !/interest|late fee|penalt/i.test(o.description ?? '')).map((o) => tin(o)));
    // RCM closed as DRC-03 on its own lines and again inside Annexure-1's income line is one tax: interest runs on it once.
    const outDrc = valueOf('output', ['drc03Bvp']);
    const outLinesDrc = drc03Lines.filter((l) => !isInputLine(l.key));
    const twice = outLinesDrc.some((l) => /^rcm\./.test(l.key)) && outLinesDrc.some((l) => l.key === 'ann1.income');
    let drcOnce = outDrc;
    if (twice) {
      const a = drc03TaxOnce(outLinesDrc.filter((l) => l.key !== 'ann1.income'));
      const b = drc03TaxOnce(outLinesDrc.filter((l) => !/^rcm\./.test(l.key)));
      const once = maxT0(subT(tax(Math.max(a.i, b.i), Math.max(a.c, b.c), Math.max(a.s, b.s), Math.max(a.x, b.x)), sameMoney('output')));
      drcOnce = tax(Math.min(once.i, outDrc.i), Math.min(once.c, outDrc.c), Math.min(once.s, outDrc.s), Math.min(once.x, outDrc.x));
    }
    const c11TaxPart = maxT0(subT(valueOf('output', ['c11']), c11Other));
    const outDue = addT(maxT0(addT(valueOf('output', ['clause9', 'rcm', 'prevExcess']), c11TaxPart, otherTax('output'))), drcOnce);
    const itcDue = addT(maxT0(addT(valueOf('input', ['excessItc', 'c16']), otherTax('input'))), valueOf('input', ['drc03Bvp']));
    const label = (m: MonthKey, q: MonthKey[]) => (q.includes(m) ? `${MONTH_LABEL[QUARTERS.find((x) => x[2] === m)![0]]}–${MONTH_LABEL[m]}` : MONTH_LABEL[m]);
    const paidOf = (side: 'output' | 'input') => liveSetOffs.filter((o) => o.side === side)
      .map((o) => ({ iso: o.docDate ?? null, tax: o.tax, note: o.method === 'drc03' ? `DRC-03 ${o.reference ?? ''}`.trim() : `the ${o.gstr3bPeriod ?? ''} GSTR-3B` }));
    const period = (m: MonthKey) => r86bPeriodOf(ctx.financialYear!, m);
    const taxOnly = (cs: PayableSideWorking['components']) => maxT0(addT(tax(), ...cs.filter((c) => !/Interest$/.test(c.key)).map((c) => maxT0(c.value))));
    autoInterest = computeAutoInterest({
      financialYear: ctx.financialYear, gstin: ctx.gstin, interestTo: ctx.interestTo, src: ctx.interestSrc, tolerance: tol,
      quarterlyEnds: ctx.quarterlyEnds ?? (ctx.quarterly ? ['jun', 'sep', 'dec', 'mar'] : []),
      out: FY_MONTHS.filter((m) => outPresent[m]).map((m) => ({ key: m, label: label(m, qOut), period: period(m), books: dtoBooksOf(m), paid: dtoMonths[m].asPer3B })),
      rcm: partASource !== 'monthly' ? [] : FY_MONTHS.filter((m) => rcmPresent[m] && (qRcm.includes(m) || !inQuarter(qRcm, m)))
        .map((m) => ({ key: m, label: label(m, qRcm), period: period(m), books: taxOf(rcmBooksOf(m)), paid: taxOf(partAMonths[m]) })),
      outDue, outPaid: paidOf('output'), outputTax: taxOnly(outputComponents),
      cg: cg.assets.filter((a) => a.shortfallRoute !== 'output_tax' && a.shortfallRoute !== 'reversed_4b2' && !(a.shortfallRoute === 'drc03' && ctx.cgDrc03Legacy))
        .map((a) => ({ key: a.id, label: `${a.description || 'Capital goods'} sold: s.18(6) shortfall`, soldOn: a.disposalDate, tax: cg.calc[a.id].basis === 'written_off' ? tax() : cg.calc[a.id].shortfall })),
      itc: noItc ? [] : FY_MONTHS.filter((m) => itcPresent[m]).map((m) => ({ key: m, label: label(m, qItc), period: period(m), books: dtiBooksOf(m), paid: dtiMonths[m].asPer3B })),
      itcDue: noItc ? tax() : itcDue, inPaid: paidOf('input'), inputTax: taxOnly(inputComponents),
      tested: inputComponents.filter((c) => ['r42Interest', 'r43Interest', 'carpetInterest'].includes(c.key) && c.lines?.length).map((c) => ({ key: c.key, lines: c.lines! })),
    });
    if (ctx.interestAutoLegacy) {
      autoInterest.lines.forEach((l) => payNotCarried.push({ key: l.key, label: `${AUTO_INTEREST_LABEL[l.key]}: found after this working was locked, so not added to it`, value: l.value, why: 'locked' }));
    } else {
      autoInterest.lines.forEach((l) => {
        (INTEREST_SIDE[l.key] === 'output' ? outputComponents : inputComponents)
          .push({ key: l.key, label: AUTO_INTEREST_LABEL[l.key], value: l.value, own: true, lines: l.lines, notes: l.notes });
      });
      // Rule 42 / 43 and the carpet months: only what the credit ledger shows was used.
      const t = autoInterest.tested;
      if (t) {
        inputComponents.forEach((c) => { if (t[c.key]) { c.lines = t[c.key].lines; c.value = t[c.key].value; } });
        const per = <P extends { key: string; interest: Tax; interestDays: number }>(ps: P[], prefix: string, lines: InterestLine[]): P[] => ps.map((p) => {
          const own = lines.filter((l) => l.key === `${prefix}-${p.key}` || l.key.startsWith(`${prefix}-${p.key}-`));
          return { ...p, interest: addT(tax(), ...own.map((l) => l.interest)), interestDays: Math.max(0, ...own.map((l) => l.days)) };
        });
        if (t.r42Interest) {
          const periods = per(r42.periods, 'short', t.r42Interest.lines);
          r42Out = { ...r42, periods, interestLines: t.r42Interest.lines, interest: t.r42Interest.value, interestShort: addT(tax(), ...periods.map((p) => p.interest)) };
        }
        if (t.r43Interest) r43Out = { ...r43, periods: per(r43.periods, 'r43', t.r43Interest.lines), interestLines: t.r43Interest.lines, interest: t.r43Interest.value };
        if (carpet && t.carpetInterest) carpetOut = { ...carpet, periods: per(carpet.periods, 'carpet', t.carpetInterest.lines), interestLines: t.carpetInterest.lines, interest: t.carpetInterest.value };
      }
    }
    autoInterest.waiting.forEach((n) => payNotCarried.push({ key: n.key, label: n.label, value: n.value, why: 'pull' }));
  }
  // Left out for good, or the amount typed, by a person with the duty: over whatever the working makes of the line.
  INTEREST_LINE_KEYS.forEach((key) => {
    const ov = ctx.interestOverrides?.[key];
    if (!ov) return;
    const list = /^(late3b|out|r86b)Interest$/.test(key) ? outputComponents : inputComponents;
    let c = list.find((x) => x.key === key);
    if (!c) {
      c = { key, label: AUTO_INTEREST_LABEL[key as InterestKey] ?? 'Interest u/s 50', value: tax(), own: true };
      list.push(c);
    }
    c.computed = c.value;
    c.override = ov;
    c.value = ov.action === 'exclude' ? tax() : tin(ov.amount ?? tax());
    for (let k = payNotCarried.length - 1; k >= 0; k--) if (payNotCarried[k].key === key) payNotCarried.splice(k, 1);
  });
  // Interest typed in GSTR-9C 11H is the same interest: only what it holds above the computed one is added.
  const c11Line = outputComponents.find((c) => c.key === 'c11');
  if (c11Line && c9cOn) {
    const typedH = taxOf(docs.gstr9c.t11?.H ?? val());
    const found = addT(tax(), ...outputComponents.filter((c) => c.key === 'late3bInterest' || c.key === 'outInterest').map((c) => c.value));
    c11Line.value = maxT0(subT(c11Line.value, tax(Math.min(typedH.i, found.i), Math.min(typedH.c, found.c), Math.min(typedH.s, found.s), Math.min(typedH.x, found.x))));
  }
  if (ctx.interestSrc || ctx.interestOverrides) {
    payOutput = payableSide('output', outputComponents);
    payInput = payableSide('input', inputComponents);
    retotalPayables();
  }
  // POSITION (24 Dec 2026, Kunal): RCM of this FY paid in the next FY's GSTR-3B needs no DRC-03. Its set-off in
  // Payables (output side, Table 3.1(d), a return period after the FY, filed copy on record) answers the RCM lines, and
  // the lines holding the year's whole tax, while it covers their tax on every head and nothing is left to set off.
  // Outward tax paid that way is Table 10 / 14 (17 Dec 2026) and ITC reversed that way is Table 12, so a GSTR-3B
  // set-off never answers those lines here; a GSTR-3B of this FY is already in Table 9.
  const out3b = liveSetOffs.filter((o) => o.side === 'output' && o.method === 'gstr3b');
  const rcmNext3b = addT(...out3b
    .filter((o) => o.gstr3bTable === '3.1(d)' && isAfterFyPeriod(o.gstr3bPeriod, ctx.financialYear ?? ''))
    .map((o) => o.tax));
  const drc03OutputLines = drc03Lines.filter((l) => !isInputLine(l.key));
  if (drc03Lines.length) {
    const left = maxAbs(withT(0, ann3Balance)) > tol + 1e-9;
    const rcmTax = drc03TaxOnce(drc03OutputLines.filter((l) => /^rcm\./.test(l.key)));
    const outTax = drc03TaxOnce(drc03OutputLines);
    diffs.forEach((d) => {
      if (!d.bvp || d.bvp.autoOffset || !d.requiresReason || !hasDisposition(d.justification, 'drc03')) return;
      const shortBy = maxT0(subT(/^rcm\./.test(d.key) ? rcmTax : outTax, rcmNext3b));
      const by3b = paidIn3bLine(d.key) && !left && isNonZeroT(rcmNext3b) && maxAbs(withT(0, shortBy)) <= tol + 1e-9;
      d.paidIn3b = !d.open && drc03Unpaid && by3b;
      d.untied = d.open || (drc03Unpaid && !by3b);
      if (d.open || !d.untied) return;
      d.untiedWhy = left ? 'Payables still has a balance to set off.'
        : isInputLine(d.key) ? 'Payables holds no DRC-03 set-off. ITC reversed in the next FY\'s GSTR-3B is "Reversed next FY (Table 12)", not this reason.'
          : !paidIn3bLine(d.key) ? (out3b.length
            ? 'Payables holds only a GSTR-3B set-off. Outward tax paid in the next FY\'s GSTR-3B is "Declared in Table 10" (Table 14 shows it paid), not this reason.'
            : 'Payables holds no DRC-03 set-off for it.')
            : isNonZeroT(rcmNext3b) ? 'The next FY\'s GSTR-3B 3.1(d) set-off in Payables is less than this tax.'
              : out3b.length ? 'The GSTR-3B set-off in Payables is not RCM paid in the next FY: it must be Table 3.1(d) of a return period after this FY.'
                : 'Payables holds no set-off for it: record the DRC-03, or, for RCM, the next FY\'s GSTR-3B (3.1(d)).';
    });
  }
  if (t14Backing) {
    const drc03ForT14 = ctx.payDrc03Legacy ? payOutput.setOffDrc03 : maxT0(subT(payOutput.setOffDrc03, drc03Side('output')));
    // An RCM GSTR-3B set-off that answers lines closed as "Paid through DRC-03" pays those lines, so it backs Table 14
    // only above their tax not paid by a DRC-03 (24 Dec 2026).
    const linesNotDrc03 = maxT0(subT(drc03Side('output'), payOutput.setOffDrc03));
    const usedByLines = ctx.payDrc03Legacy ? tax() : tax(
      Math.min(rcmNext3b.i, linesNotDrc03.i), Math.min(rcmNext3b.c, linesNotDrc03.c),
      Math.min(rcmNext3b.s, linesNotDrc03.s), Math.min(rcmNext3b.x, linesNotDrc03.x),
    );
    const notBacked = maxT0(subT(t14Backing.paid, addT(drc03ForT14, maxT0(subT(t14Backing.next3b, usedByLines)))));
    if (isNonZeroT(notBacked)) {
      push('g9.t14.drc03', 'gstr9', 'Table 14 paid not backed by a set-off in Payables (next FY GSTR-3B or DRC-03)', withT(0, notBacked), val(), {
        direction: 'Paid − set off', aLabel: 'Paid without a set-off', bLabel: 'Nil',
        mustTie: 'Record how Table 14 was paid on Payables (output side) as a set-off: GSTR-3B (the next FY month whose 3.1 carried the tax, with the filed copy) or DRC-03. A DRC-03 set off for lines closed as “Paid through DRC-03” backs Table 14 only above their tax.',
      });
    }
  }
  if (!bvpLegacy && maxAbs(withT(0, ann3Balance)) > tol + 1e-9) {
    // Payables not yet set off (DRC-03 or a GSTR-3B effect): it does not stop Mark prepared, but it is not tied, so it
    // stops the GSTR-9C JSON, and Verify / Lock of a GSTR-9-only client (11 Dec 2026). DRC-03 stays out of GSTR-9.
    const due = withT(0, ann3Payable);
    const set = withT(0, alreadyPaid);
    diffs.push({
      key: 'pay.balance', step: 'payables', label: 'Payables: additional tax not yet set off (DRC-03 or a GSTR-3B effect)', a: due, b: set, diff: subV(due, set),
      direction: 'Payable − set off', aLabel: 'Payable', bLabel: 'Set off', hasTaxable: false, hasTax: true,
      informational: false, requiresReason: true, justification: null, stale: false, open: false,
      bvp: { problem: null, residual: withT(0, ann3Balance), covered: false }, untied: true,
    });
  }
  // Capital goods sold that cannot be computed as typed (Annexure-5).
  cg.assets.forEach((a) => {
    const c = cg.calc[a.id];
    if (!c || !c.issues.length) return;
    push(`cg.${a.id}`, 'sales', `Capital goods sold — ${a.description || 'asset'}: ${c.issues.join('; ')}`, val(num(a.disposalValue)), val(), {
      direction: 'Incomplete', aLabel: 'Sale value', bLabel: 'Not computed', hasTaxable: true, hasTax: false,
    });
  });

  // GSTR-9C Tables 11 and 16 (24 Dec 2026): what Payables still shows unpaid, output side and input side.
  const c9Add = c9Additional({
    doc: C,
    on: !ctx.no9c && !ctx.c9AutoLegacy,
    output: payOutput,
    input: payInput,
    t9Rows: c9rows,
    lines: [rcmDiff, ...outwardRows.map((r) => (r.subtract ? subV(val(), r.diff) : r.diff))],
  });

  const stepOpen = {
    overview: 0, portal: 0, sales: 0, purchases: 0, duties: 0, rcm: 0, outward: 0, itc: 0,
    annexures: 0, gstr9: 0, gstr9c: 0, notice: 0, review: 0, payables: 0, help: 0,
  } as Record<StepKey, number>;
  diffs.forEach((d) => { if (d.open) { stepOpen[d.step] += 1; stepOpen.review += 1; } });
  const untiedCount = diffs.filter((d) => d.open || d.untied).length;

  const out: Workings = {
    ctx,
    tolerance: tol,
    r43: r43Out,
    r86b,
    builderRev,
    r42Turnover,
    carpet: carpetOut,
    bu,
    buHints: buClient && carpetOn ? buHints(docs.duties_input.buReversals, buMonth) : [],
    carpetRatios,
    r42: { ...r42Out, enabled: r42On, tagged: r42Tagged, books: { e: Math.round(r42Books.e * 100) / 100, f: Math.round(r42Books.f * 100) / 100 } },
    sales: {
      rows: salesRows, partA, partATaxable: partA.t, partBTotal, partBByNature,
      total: salesTotal, auditReportTotal, auditDiff, byRate,
    },
    purchases: {
      rows: purchaseRows, sections, totalPl, suspended: suspendedNet, otherAdj,
      rcmCredit: rcmEligible, netItc, dtNet: dtiNet, diffVsDt: purchasesDiffVsDt,
    },
    dto: { months: dtoMonths, totals: dtoTotals, adjustments: dtoAdj, totalCrSide: addT(dtoTotals.sales, dtoAdj), asPerPl: dtoAsPerPl, plDiff: dtoPlDiff },
    dti: {
      lye, carpetOn: carpetBooksOn, carpetLye, carpetRcm, carpetGross, lastYearOff: lastYearOut, yearOnTotal, months: dtiMonths, totals: dtiTotals,
      rcmBooks: dtiRcmBooks, rcmPortal: dtiRcmPortal, rcmDiff: subT(dtiRcmBooks, dtiRcmPortal),
      totalItcBooks, totalItcPortal, totalItcDiff: subT(totalItcBooks, dtiTotals.carpet, carpetRcm, totalItcPortal),
      net: dtiNet, asPerPl: taxOf(netItc), plDiff: subT(taxOf(netItc), dtiNet),
      adjustments: dtiAdj, totalDr: addT(dtiTotals.purchase, dtiAdj),
      suspendedNet, reversals, reclaims,
    },
    rcm: {
      categories: rcmCats, partBMonths, partB: rcmPartB, partAMonths, partA: rcmPartA, partASource,
      diffMonths: rcmDiffMonths, diff: rcmDiff, itcBasis: rcmOnPortal ? 'portal' : 'books', notFetched: rcmNotFetched, paid: rcmPaid.byCategory, byItcTable, eligible: rcmEligible, blocked: rcmBlocked,
      unpaid: rcmUnpaid, unpaidItc: rcmUnpaidItc, prevDrc03: rcmPrevDrc03,
    },
    outward: { rows: outwardRows, booksTotal: outwardBooksTotal, portalTotal: outwardPortalTotal, diffTotal: outwardDiffTotal },
    itc: {
      inputs, inputServices, inputServicesBooks, importGoods: withT(importGoods.t, goodsLeft), capitalGoods, rcm: noItc ? withT(0, rcmItc) : rcmEligible, reclaim: reclaims,
      isd, t6N: t6.N, asPer3B: t6A2, total: withT(inputs.t + inputServices.t + importGoods.t + capitalGoods.t + rcmEligible.t, t6.O),
      rows: rowsCheck,
      reversal7H1: rev7H1, insideA, insideAOut, cgNotInBooks: cg.notInBooks, prevFyInBooks, carpetInBooks, buInBooks, r42InBooks, asPerBookLedger: dtiNet, s17_5: t7.E, otherReversals: subT(t7I, rev7H1, t7.E), total7J: t7J,
      asPerBook, residual, t12Suggested, t13Suggested, t12Legacy, gapNotReversed,
    },
    c14: { rows: c14, qTagged, qBalancing, check: c14Check, S: c14S, T: c14T },
    g9: {
      t4: g4 as Workings['g9']['t4'], t4Source: gstr9Present ? 'portal' : 'none',
      t5: g5, t5Portal: { ...T5P }, t5PortalTotals, g1a: { inUse: g1aInUse, t4: g1a4, t5: g1a5 }, prevFy: { inUse: pyInUse, t4: py4, t5: py5, tax: pyTax, leftOut: pyLeftOut }, addl: { inUse: adInUse, t4: ad4, tax: adTax }, t8Unsplit, t8GDefault, t8CDefault, t13Import: importIn13,
      t6, t6A1Own: t6A1, t6ASource, t7, t7H, t7I, t7EPortal: t7E4B1, t7EAsFiled: sumMonths(byMonth((m) => filed.months[m].itc4b1)), t7J, t8, t9, t9Other,
      t8BSixBOnly, t10, t11, t12, t12Source, t13, totalTurnover,
      t14: T14, t15: G.t15, t15Portal: G.t15Portal ?? null, t16: G.t16,
      t17: (G.t17 || []).map((r) => ({ ...r, tax: rowTax(r) })),
      t18: (G.t18 || []).map((r) => ({ ...r, tax: rowTax(r) })),
      t19: G.t19,
    },
    ann1: { A: ann1A, nonGst: ann1NonGst, CG: ann1CG, B: ann1B, C: ann1C, D: ann1D, E: ann1E, F: ann1F, G: ann1G, payable: ann1Payable, paid: ann1Paid, payDiff: ann1PayDiff },
    ann2,
    ann3: {
      clause9: ann1PayDiff, rcmToPay, rcmToPaySuggested, rcmGap, excessItc, excessItcSuggested, other: a3Other, cg186: addT(cg.notDone, cg.drc03Payable),
      rule4243: ann3Rule4243,
      writeOff: addT(...payInput.components.filter((c) => c.key === 'woff' || c.key === 'woffInterest').map((c) => c.value)),
      drc03Bvp: addT(...[...payOutput.components, ...payInput.components].filter((c) => c.key === 'drc03Bvp').map((c) => c.value)),
      prevExcess: addT(...payOutput.components.filter((c) => c.key === 'prevExcess').map((c) => c.value)),
      c9c: addT(...[...payOutput.components, ...payInput.components].filter((c) => c.key === 'c11' || c.key === 'c16').map((c) => c.value)),
      r86b: addT(...payOutput.components.filter((c) => c.key === 'r86b' || c.key === 'r86bInterest').map((c) => c.value)),
      autoInterest: addT(tax(), ...[...payOutput.components, ...payInput.components].filter((c) => c.key in INTEREST_SIDE).map((c) => c.value)),
      total: ann3Total, payable: ann3Payable, excessPaid: ann3Excess, alreadyPaid,
      balance: ann3Balance,
    },
    payables: {
      output: payOutput,
      input: payInput,
      totals: {
        payable: ann3Payable,
        setOff: alreadyPaid,
        balance: ann3Balance,
      },
      notCarried: payNotCarried,
      autoInterest,
      drc03Lines,
      drc03Tax: drc03TaxOnce(drc03Lines, { lessItc: drc03LessItc }),
    },
    gstr9c: {
      t5: { A: t5A, P: t5P, Q: t5Q, R: t5Q - t5P, rows: t5Rows, OCg: t5OCg },
      builderAdv,
      t7: c7,
      t9: { rows: c9rows, derived: c9derived, source: t9Source, P: c9P, Q: c9Q, R: c9R },
      t11: c9Add.t11,
      t16: c9Add.t16,
      addAuto: c9Add.on,
      t12: { A: c12A, B: c12B, C: c12C, D: c12D, E: c12E, F: c12F },
      itc12: {
        on: itc12On,
        from: { B: filed6A1 ? 'filed' : 'working', C: filedNext ? 'filed' : 'working' },
        autoReason: c13Auto,
        net12C: C.t12C === null || C.t12C === undefined ? net12CText(next12C.t13, next12C.t12) : null,
      },
      t13Reasons: table13Text(c13Auto, C.t13Reasons?.trim() ? C.t13Reasons : sharedTableText(diffs, 'gstr9c.12F')),
      sharedReasons: Object.fromEntries(Object.entries(GSTR9C_LINKED_REASONS).map(([k, l]) => [l.field, sharedTableText(diffs, k)])) as Record<Gstr9cReasonField, string>,
      t14: { rows: c14, R: c14.R, S: c14S, T: t14FormT, autoReason: c15Auto },
      t15Reasons: table13Text(c15Auto, C.t15Reasons?.trim() ? C.t15Reasons : sharedTableText(diffs, 'gstr9c.14T')),
      g9Tie: {
        turnover: t5QDefault, paid: c9QDefault, taxable: t7Default.F, itc: c12E,
        working: { turnover: totalTurnover.t, paid: g9For9Q, taxable: workingTaxable, itc: t7J },
        filed: { turnover: filedTurnover, paid: filedPaid, taxable: g9Legacy ? null : filedTaxable, itc: g9Legacy ? null : pulledItc },
        missing: !ctx.no9c && (filedTurnover === null || !filedPaid || (!g9Legacy && (filedTaxable === null || !pulledItc))),
        legacy: g9Legacy,
        pull: PF ? { pulledAt: PF.pulledAt, arn: PF.arn, filedDate: PF.filedDate, unread: PF.unread } : null,
      },
      defaults: { t5A: t5ADefault, t5OCg: t5OCgDefault, t5Q: t5QDefault, t7: t7Default, t9: c9defaults, t9Q: c9QDefault, t12: c12Default },
    },
    notice: { outward: o, inward: inw, defaults: noticeDefaults },
    monthsPresent: byMonth((m) => ({ any: monthsPresent[m], out: outPresent[m], itc: itcPresent[m] })),
    activeMonths: active,
    outsidePeriod,
    quarterly: { out: qOut, itc: qItc, rcm: qRcm },
    cg,
    diffs,
    openCount: stepOpen.review,
    writeOff,
    untiedCount,
    stepOpen,
  };
  // 8E / 8F take the ITC that lapsed (docs §75). Last, for it reads the reasons as they stand; nothing but 8K reads them.
  fillTable8Lapsed(out, docs, !!ctx.t8LapsedLegacy);
  return out;
}

/** The four quarters of the FY, months in order (QRMP). */
const QUARTERS: MonthKey[][] = [['apr', 'may', 'jun'], ['jul', 'aug', 'sep'], ['oct', 'nov', 'dec'], ['jan', 'feb', 'mar']];

/** The workings.sales.byRate key of Part A ledgers tagged 4G1 (GSTR-9C 9K2). */
export const ECOM_95_RATE_KEY = 'ecom_9_5';

/** GST rates in force (percent). */
export const STANDARD_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

/** Snap an implied rate to the nearest standard rate within 0.5 points, else "unknown". */
function snapRate(implied: number | null): string {
  if (implied === null) return 'unknown';
  const a = Math.abs(implied);
  let best: number | null = null;
  STANDARD_RATES.forEach((r) => { if (Math.abs(a - r) <= 0.5 && (best === null || Math.abs(a - r) < Math.abs(a - best))) best = r; });
  return best === null ? 'unknown' : String(best);
}

/**
 * The note on a GSTR-9C cell that will come from the filed GSTR-9 but shows the working's GSTR-9 until the
 * return is filed and pulled (provisional; 11 Dec 2026).
 */
export const G9_PROVISIONAL_NOTE = 'Provisional: shows the working’s GSTR-9 until the GSTR-9 is filed and pulled. Mark prepared, Verify and Review & lock go ahead on it; only the portal JSON waits for “Pull filed GSTR-9”.';

/**
 * The lines that stop Verify and Review & lock (11 Dec 2026): for a client filing GSTR-9 alone, every line
 * not tied yet (open, or a DRC-03 not set off); for a client filing GSTR-9C too the GSTR-9C
 * portal JSON is where everything must tie, except an open ITC line, which stops them too (25 Dec 2026,
 * itcStop.ts). Mark prepared still stops on any open line.
 */
export function signoffBlockers(w: Pick<Workings, 'diffs' | 'ctx'>): DiffLine[] {
  if (!w.ctx.no9c) return w.ctx.itcStopLegacy ? [] : w.diffs.filter(isItcStop);
  return w.diffs.filter((d) => d.open || d.untied);
}

/** One line's own reason for holding Verify, the GSTR-9C JSON or the lock (what the list of blockers says). */
export function untiedReason(d: DiffLine): string {
  if (d.key === 'pay.balance') return 'Record the DRC-03 or the GSTR-3B effect on Payables.';
  if (!d.open) return d.untiedWhy ?? 'Not set off in Payables.';
  if (d.stopped) return d.stopped;
  if (d.blanks) return d.blanks;
  if (d.stale) return 'The figures moved since the reason was given: check it again.';
  return d.bvp?.problem ?? d.mustTie ?? 'It needs a reason.';
}

export type DiffStatusKind = 'recheck' | 'open' | 'justified' | 'matched' | 'info' | 'within';

/** The reason was given for a figure more than the tolerance away from the difference as it is now. */
function movedSince(d: DiffLine, tolerance: number): boolean {
  const at = d.justification?.diffAt;
  if (!at) return false;
  const by = subV(d.diff, { ...val(), ...at });
  return Math.max(d.hasTax ? maxAbs(by) : 0, d.hasTaxable ? Math.abs(by.t) : 0) > tolerance + 1e-9;
}

/** The part of a line the working explains by itself, in words: its own reason, then what the form already reports in 12C. */
export const explainedWords = (d: Pick<DiffLine, 'explained'>): string => [d.explained?.text, d.explained?.reported].filter(Boolean).join(' ');

/** The one definition of a difference line's status, shared by the screen and the exports. */
export function diffStatus(d: DiffLine, tolerance: number): { kind: DiffStatusKind; label: string } {
  const text = d.justification?.text?.trim() ?? '';
  if (d.shared?.waits) return { kind: 'info', label: 'Asked once, at its source' };
  // The remark of the same money elsewhere: the line is explained, and says so. A line others already closed keeps its own words.
  if (d.shared?.closes && !d.open && !d.bvp?.covered && !d.bvp?.askedOn) {
    return { kind: 'justified', label: d.shared.other ? BVP_LABEL[d.shared.other === 'row' ? 'wrong_row' : 'timing'] : d.shared.partial ? 'Same remark + own' : 'Same remark' };
  }
  const mag = Math.max(d.hasTax ? maxAbs(d.diff) : 0, d.hasTaxable ? Math.abs(d.diff.t) : 0);
  if (d.saysOther && d.open) return { kind: 'open', label: 'Remark and reason differ' };
  if (d.stopped && d.open) return { kind: 'open', label: 'Not for a 9C remark' };
  if (d.blanks && d.open) return { kind: 'open', label: 'Fill the blanks' };
  if (d.stale && !(d.optional && !d.open) && !d.bvp?.covered) return { kind: 'recheck', label: 'Re-check' };
  if (!d.open && d.mustTie === G9_PROVISIONAL_NOTE) return { kind: 'info', label: 'Provisional · GSTR-9 not filed' };
  if (d.open && d.mustTie) {
    // A not-yet-pulled cell says "Pull filed GSTR-9"; a legacy (locked before 10 Dec 2026) one still asks to confirm it.
    const g9 = d.key.startsWith('gstr9c.g9filed.');
    return { kind: 'open', label: d.key === T13_IMPORT_KEY ? 'Answer needed' : !g9 ? (d.key.startsWith('gstr9c.') ? 'Must match GSTR-9' : 'Must tie') : /^Pull/.test(d.mustTie) ? 'Pull filed GSTR-9' : 'Confirm from filed GSTR-9' };
  }
  if (d.optional && !d.open) {
    // A month whose year's total asks (yearTotal.ts): a reason here counts only while it holds.
    if (mag < 0.005) return { kind: 'matched', label: 'Matched' };
    if (mag <= tolerance + 1e-9) return { kind: 'within', label: `Within ₹${tolerance}` };
    if (!text) return { kind: 'info', label: 'Reason optional' };
    if (d.stale) return { kind: 'info', label: 'Figures moved, not counted' };
    if (d.bvp?.problem) return { kind: 'info', label: dispositionOf(d.justification) || splitOf(d.justification) ? 'Reason not counted' : 'Noted' };
  }
  if (d.bvp) {
    // Books vs portal (bvpRule.ts): what happened to the difference, never just "Justified".
    const disp = dispositionOf(d.justification);
    const split = splitOf(d.justification);
    if (d.bvp.autoOffset) return { kind: 'justified', label: 'Offset in Table 4' };
    if (d.open) return { kind: 'open', label: disp || split ? 'Disposition incomplete' : 'Disposition needed' };
    if (d.untied) return { kind: 'recheck', label: d.key === 'pay.balance' ? 'Not set off' : 'Not set off in Payables' };
    if (d.paidIn3b && !split) return { kind: 'justified', label: 'Paid through next FY GSTR-3B' };
    if (d.requiresReason && split) return { kind: 'justified', label: `Split: ${split.map((p) => BVP_LABEL[p.disposition]).join(' + ')}` };
    if (d.requiresReason && disp) return { kind: 'justified', label: BVP_LABEL[disp] };
    if (d.bvp.covered && isYearTotalLine(d.key)) return { kind: 'info', label: d.bvp.askedOn ? 'Asked on 7J vs books' : 'Explained by the months' };
    if (d.bvp.askedOn && !d.requiresReason) return { kind: 'info', label: d.key === 'itc.books' ? 'Explained on Duties & Taxes' : 'Explained on Duties & Taxes / RCM' };
    if (d.bvp.covered) return { kind: 'info', label: 'Covered by the rows' };
  }
  if (d.open && d.remarkDiffers && !d.stale) return { kind: 'open', label: `${d.remarkDiffers} differ` };
  if (d.open) return { kind: 'open', label: d.remarkMissing && text ? `${d.remarkMissing} reasons needed` : 'Reason needed' };
  // A reason whose difference has since come back within tolerance (a pull, an edit) explains nothing any more.
  if (text && !(d.requiresReason === false && !d.informational && mag <= tolerance + 1e-9 && movedSince(d, tolerance))) return { kind: 'justified', label: 'Justified' };
  if (d.explained && !d.informational) return { kind: 'justified', label: d.key === 'itc.t13' ? 'Explained by the ITC reason' : d.explained.reported && !d.explained.text ? 'Reported in 12C' : 'Explained by 12B' };
  if (mag < 0.005) return { kind: 'matched', label: 'Matched' };
  if (d.informational) return { kind: 'info', label: 'For information' };
  return { kind: 'within', label: `Within ₹${tolerance}` };
}

function headT(h: Table9Head, v: number): Tax {
  if (h === 'igst') return tax(v, 0, 0, 0);
  if (h === 'cgst') return tax(0, v, 0, 0);
  if (h === 'sgst') return tax(0, 0, v, 0);
  return tax(0, 0, 0, v);
}

/** Table 4 portal row keys in form order, for the Portal step grid. */
export const T4_ROWS: Array<{ key: T4Key; table: string; label: string }> = [
  { key: 'b2c', table: '4A', label: 'Supplies to unregistered persons (B2C)' },
  { key: 'b2b', table: '4B', label: 'Supplies to registered persons (B2B)' },
  { key: 'exp', table: '4C', label: 'Zero rated supply (export) on payment of tax' },
  { key: 'sez', table: '4D', label: 'Supply to SEZs on payment of tax' },
  { key: 'deemed', table: '4E', label: 'Deemed exports' },
  { key: 'at', table: '4F', label: 'Advances on which tax paid, invoice not issued' },
  { key: 'rchrg', table: '4G', label: 'Inward supplies on which tax is paid on reverse charge' },
  { key: 'ecom', table: '4G1', label: 'Supplies on which e-commerce operator pays tax u/s 9(5)' },
  { key: 'cr_nt', table: '4I', label: 'Credit notes (−)' },
  { key: 'dr_nt', table: '4J', label: 'Debit notes (+)' },
  { key: 'amd_pos', table: '4K', label: 'Supplies / tax declared through amendments (+)' },
  { key: 'amd_neg', table: '4L', label: 'Supplies / tax reduced through amendments (−)' },
];

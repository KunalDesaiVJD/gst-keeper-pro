// GSTR-8A vs GSTR-2A vs GSTR-2B for one financial year: every document of the
// year in any of the three statements, side by side, with the reason the three
// differ and a final judgment of the ITC the year can take for it, summed into
// the year's final available ITC. Pure: no Supabase, no React, no clock.
//
// The judgment follows the law as engineering reads it (positions doc §5),
// never the books (the app does not hold them here):
//  - s.16(2)(aa): ITC only on a document the 2B shows with ITC available. The
//    2B's figures are the basis; a 2A or 8A that differs is flagged, not used.
//  - s.16(4): only a 2B of April of the year to October of the next counts; a
//    document that first reaches a later 2B is time-barred.
//  - rejected in IMS, "ITC not available" (place of supply, time limit): no ITC.
//  - Rule 37A: a 2B ITC reversal entry reduces the year's ITC.
//  - imports and ISD credits are eligible but outside 8A (Tables 6E, 6G).
//  - reverse charge: never through 2B / 8A; the ITC follows payment of the tax,
//    so it is listed apart and not in the final figure.
//  - a document no pulled 2B shows, while some 2B of the year is not pulled
//    (or is not out yet), is "to confirm", never eligible and never refused.
// Positions: docs/GSTR8A_RECO_POSITIONS.md.
import type { ColumnGroup, ReportKpi, ReportMetaField, ReportSheet, ReportTable, RowKind, RowTone } from '@/utils/allClientsReports';
import { fyStartYear, periodIndex } from '@/lib/reply/periods';
import { dayLabel, monthLabel, portalDate, stampLabel } from './dates';
import { compareFigures, matchSources } from './engine';
import { monthsWords, type FySide, type FyStatements } from './fy8a';
import { eightAWords, missingFor, sourceSets } from './reasons8A';
import { docSign, EIGHT_A_SECTIONS, sectionLabel } from './sources';
import type { DocFamily, RecoDoc } from './types';

const r2 = (n: number): number => {
  const v = Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
  return v === 0 ? 0 : v;
};
const fmt = (n: number) => r2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const before = (a: string, b: string) => periodIndex(a) < periodIndex(b);
const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// ── Rows ────────────────────────────────────────────────────────────────────

/** Where the document is: in which of the three statements, and whether their figures agree. */
/** The GSTR-9 table a credit outside Table 8A belongs to. */
const gstr9TableOf = (section: string): string =>
  section.startsWith('IMPG') ? 'GSTR-9 Table 6E (imports)'
    : section.startsWith('ISD') ? 'GSTR-9 Table 6G (ISD)'
      : /^ECOA?$/.test(section) ? 'GSTR-9 Table 6B (supplies through an e-commerce operator, tax paid by it u/s 9(5))'
        : 'GSTR-9 Table 6B';

export type ThreeStatus = 'in_all' | 'in_all_differs' | 'not_in_8a' | 'not_in_2a' | 'not_in_2b' | 'only_2a' | 'only_2b' | 'only_8a' | 'outside_8a';

export const THREE_STATUS_LABEL: Record<ThreeStatus, string> = {
  in_all: 'In 2A, 2B and 8A',
  in_all_differs: 'In all three, figures differ',
  not_in_8a: 'In 2A and 2B, not in 8A',
  not_in_2a: 'In 2B and 8A, not in 2A',
  not_in_2b: 'In 2A and 8A, not in 2B',
  only_2a: 'Only in 2A',
  only_2b: 'Only in 2B',
  only_8a: 'Only in 8A',
  outside_8a: 'Outside 8A (imports, ISD)',
};
const STATUS_ORDER: ThreeStatus[] = ['only_2a', 'only_2b', 'only_8a', 'not_in_8a', 'not_in_2b', 'not_in_2a', 'in_all_differs', 'outside_8a', 'in_all'];

/** The final judgment on a document's ITC for the year. */
export type Verdict = 'eligible' | 'eligible_outside_8a' | 'reverse_37a' | 'reverse_37a_3b' | 'rcm' | 'to_confirm' | 'rejected' | 'itc_na' | 'time_barred' | 'not_in_2b' | 'not_filed';

export const VERDICTS: Record<Verdict, { label: string; tone: RowTone; counts: boolean }> = {
  eligible: { label: 'Eligible', tone: 'good', counts: true },
  eligible_outside_8a: { label: 'Eligible (outside 8A)', tone: 'good', counts: true },
  reverse_37a: { label: 'Reverse (Rule 37A)', tone: 'warn', counts: true },
  reverse_37a_3b: { label: "Reverse (Rule 37A): supplier's GSTR-3B not filed", tone: 'warn', counts: false },
  rcm: { label: 'Reverse charge: on payment', tone: 'info', counts: false },
  to_confirm: { label: 'To confirm', tone: 'warn', counts: false },
  rejected: { label: 'Not available: rejected in IMS', tone: 'bad', counts: false },
  itc_na: { label: 'Not available: 2B says no ITC', tone: 'bad', counts: false },
  time_barred: { label: 'Not available: time-barred u/s 16(4)', tone: 'bad', counts: false },
  not_in_2b: { label: 'Not available: not in any 2B', tone: 'bad', counts: false },
  not_filed: { label: 'Not available: supplier did not file GSTR-1', tone: 'bad', counts: false },
};
const VERDICT_ORDER: Verdict[] = ['eligible', 'eligible_outside_8a', 'reverse_37a', 'reverse_37a_3b', 'rcm', 'to_confirm', 'rejected', 'itc_na', 'time_barred', 'not_in_2b', 'not_filed'];

export interface Amounts { taxable: number; igst: number; cgst: number; sgst: number; cess: number; tax: number }
const ZERO: Amounts = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, tax: 0 };
/** A document's figures, signed (a credit note and an ITC reversal entry count −1). */
export const amountsOf = (d: RecoDoc | undefined): Amounts => {
  if (!d) return ZERO;
  const s = docSign(d);
  return { taxable: r2(s * d.taxable), igst: r2(s * d.igst), cgst: r2(s * d.cgst), sgst: r2(s * d.sgst), cess: r2(s * d.cess), tax: r2(s * (d.igst + d.cgst + d.sgst + d.cess)) };
};
const add = (a: Amounts, b: Amounts): Amounts => ({
  taxable: r2(a.taxable + b.taxable), igst: r2(a.igst + b.igst), cgst: r2(a.cgst + b.cgst), sgst: r2(a.sgst + b.sgst), cess: r2(a.cess + b.cess), tax: r2(a.tax + b.tax),
});

export interface ThreeRow {
  a?: RecoDoc;
  b?: RecoDoc;
  e?: RecoDoc;
  status: ThreeStatus;
  verdict: Verdict;
  /** The reason the three statements differ (or agree), in words: `head`, then this document's own detail. */
  reason: string;
  /** The reason without the document's detail: the summary groups by it. */
  head: string;
  action: string;
  evidence: string;
  /** false = inferred (a statement it depends on is not pulled). */
  confirmed: boolean | null;
  /** The ITC the year takes for it (zero unless the verdict counts). */
  final: Amounts;
  /** The figures the judgment is about: the 2B's, else the 8A's, else the 2A's. */
  basis: Amounts;
  basisSource: '2A' | '2B' | '8A';
  notes: string[];
}

const FAMILY_LABEL: Record<DocFamily, string> = { INV: 'Invoice', DN: 'Debit note', CN: 'Credit note', ISD: 'ISD credit', BOE: 'Bill of entry', OTHER: 'Other' };

const statusOf = (a: RecoDoc | undefined, b: RecoDoc | undefined, e: RecoDoc | undefined, outside: boolean, same: boolean): ThreeStatus => {
  if (outside) return 'outside_8a';
  if (a && b && e) return same ? 'in_all' : 'in_all_differs';
  if (a && b) return 'not_in_8a';
  if (b && e) return 'not_in_2a';
  if (a && e) return 'not_in_2b';
  if (a) return 'only_2a';
  if (b) return 'only_2b';
  return 'only_8a';
};

const naWords = (d: RecoDoc): string => {
  const r = d.itcReason?.toUpperCase();
  return r === 'P' ? 'place of supply' : r === 'C' ? 'time limit u/s 16(4)' : d.itcReason ? `reason ${d.itcReason}` : 'no reason given';
};

/** Differences between the figures of the statements that hold the document, in words. */
const figureWords = (a?: RecoDoc, b?: RecoDoc, e?: RecoDoc): string => {
  const parts: string[] = [];
  const say = (x: RecoDoc | undefined, y: RecoDoc | undefined, X: string, Y: string) => {
    if (!x || !y) return;
    const d = compareFigures(x, y, 1);
    if (!d.same) parts.push(`${Y} tax ${d.tax >= 0 ? 'more' : 'less'} than ${X} by ${fmt(Math.abs(d.tax))}${Math.abs(d.taxable) > 1 ? ` (taxable ${d.taxable >= 0 ? '+' : '−'}${fmt(Math.abs(d.taxable))})` : ''}`);
  };
  say(b, e, '2B', '8A');
  say(b, a, '2B', '2A');
  if (!b) say(e, a, '8A', '2A');
  return parts.join('; ');
};

/** Judges one document group. The first rule that applies decides; notes add flags. */
function judge(st: FyStatements, a: RecoDoc | undefined, b: RecoDoc | undefined, e: RecoDoc | undefined): Omit<ThreeRow, 'a' | 'b' | 'e' | 'status' | 'notes'> {
  const portal8A = st.eightA.origin === 'portal';
  const d = (b ?? e ?? a) as RecoDoc;
  const cn = d.family === 'CN';
  const figs = figureWords(a, b, e);
  const basis = b ? amountsOf(b) : e ? amountsOf(e) : amountsOf(a);
  const basisSource: ThreeRow['basisSource'] = b ? '2B' : e ? '8A' : '2A';
  const out = (verdict: Verdict, [head, detail]: [string, string], action: string, evidence = '', confirmed: boolean | null = null) => ({
    verdict, head, reason: detail ? `${head}: ${detail}` : head, action, evidence, confirmed, basis, basisSource, final: VERDICTS[verdict].counts ? basis : ZERO,
  });

  if (b?.bucket === 'reversal') {
    return out('reverse_37a', ['ITC reversal entry (Rule 37A)', `2B of ${monthLabel(b.statementPeriod)}`],
      'Reverse this ITC (GSTR-3B 4(B)(2); GSTR-9 Table 7); reclaim it once the supplier files its GSTR-3B.', "The 2B's ITC reversal section", true);
  }
  if (a?.reverseCharge || b?.reverseCharge || e?.reverseCharge) {
    return out('rcm', ['Reverse charge: never in 2B ITC or 8A', ''],
      'Pay the tax in GSTR-3B 3.1(d), then claim the ITC in 4(A)(3); GSTR-9 Table 6C / 6D. Check the payment against your books.');
  }
  if (b && b.bucket === 'rejected') {
    return out('rejected', ['Rejected in IMS', `2B of ${monthLabel(b.statementPeriod)}${e ? '; the 8A still holds it' : ''}`],
      'No ITC as the 2B stands. If rejected by mistake, ask the supplier to report it again (GSTR-1A or amendment) and accept it before 30 November after the year.', 'The 2B lists it as rejected', true);
  }
  if (b && (b.bucket === 'not_available' || b.itcAvailable === false)) {
    const time = b.itcReason?.toUpperCase() === 'C';
    return out(time ? 'time_barred' : 'itc_na', ['2B says ITC not available', `${naWords(b)}, 2B of ${monthLabel(b.statementPeriod)}`],
      time ? 'No ITC: the time limit u/s 16(4) has passed.' : 'No ITC as the 2B stands; ask the supplier to correct a wrong place of supply.', `2B of ${monthLabel(b.statementPeriod)}`, true);
  }
  if (b && before(st.windowEnd, b.statementPeriod)) {
    return out('time_barred', [`First in a 2B after ${monthLabel(st.windowEnd)}`, `2B of ${monthLabel(b.statementPeriod)}`],
      'Time-barred u/s 16(4): no ITC for the year. Reverse it if it was claimed.', `2B of ${monthLabel(b.statementPeriod)}`, true);
  }
  if (b && !EIGHT_A_SECTIONS.includes(b.section)) {
    return out('eligible_outside_8a', [`${sectionLabel(b.section).charAt(0).toUpperCase()}${sectionLabel(b.section).slice(1)}: never in 8A`, `2B of ${monthLabel(b.statementPeriod)}`],
      `Eligible as the 2B shows it: ${gstr9TableOf(b.section)}.`, `2B of ${monthLabel(b.statementPeriod)}`, true);
  }
  if (b) {
    const where = `2B of ${monthLabel(b.statementPeriod)}`;
    const reason: [string, string] = !e && portal8A ? ["In 2B with ITC, not in the portal's 8A", where]
      : !a ? [`In 2B with ITC, not in the 2A${st.twoA.sectionsRead.includes(b.section) ? '' : ` (the 2A pulls do not read ${sectionLabel(b.section)})`}`, where]
        : figs ? ['In 2B with ITC; figures differ', `${figs}; ${where}`] : [e ? 'In 2B with ITC; 2A and 8A agree' : 'In 2B with ITC', where];
    const action = cn
      ? 'Reduce the ITC by this credit note as the 2B shows it.'
      : figs ? 'Eligible at the 2B figures; check them against your books and take the lower.'
        : !e && portal8A ? "Eligible as the 2B shows it; the portal's 8A should hold it: download the 8A again."
          : 'Eligible as the 2B shows it.';
    return out('eligible', reason, action, `2B of ${monthLabel(b.statementPeriod)}`, true);
  }
  // Not in any 2B of the year that was read.
  const miss = missingFor(st.twoB, d);
  const notDue = st.twoB.notDue;
  if (e) {
    return out('to_confirm', [miss.length ? 'In 8A; its 2B is not pulled' : 'In 8A, but in no 2B pulled', `${eightAWords(st)}${miss.length ? `; 2B of ${monthsWords(miss, monthLabel)} not pulled` : ''}`],
      miss.length ? `Pull the 2B of ${monthsWords(miss, monthLabel)}; until a 2B shows it, do not count it.` : 'Find it in the 2B on the portal (it may be under another number or GSTIN); until a 2B shows it, do not count it.',
      miss.length ? `2B of ${monthsWords(miss, monthLabel)} not pulled` : 'Every 2B of the year pulled', false);
  }
  const ad = a as RecoDoc;
  if (ad.supplierFiled === false || (ad.supplierFiled === null && !ad.supplierFiledOn)) {
    return out('not_filed', ['Only in 2A: saved by the supplier, GSTR-1 / IFF not filed', ''],
      'No ITC until the supplier files and the document reaches a 2B by October after the year; ask the supplier to file.', ad.supplierFiled === false ? '2A shows GSTR-1 / IFF not filed' : '2A shows no filing date', null);
  }
  if (miss.length || notDue.length) {
    const ps = [...miss, ...notDue];
    return out('to_confirm', miss.length ? ['Only in 2A; a 2B of the year is not pulled', `2B of ${monthsWords(miss, monthLabel)} not pulled`] : ['Only in 2A; the year is still open', `the 2B of ${monthsWords(notDue, monthLabel)} is not out yet`],
      miss.length ? `Pull the 2B of ${monthsWords(miss, monthLabel)}.` : `It can still reach the 2B of ${monthsWords(ps, monthLabel)}: check IMS (pending) and ask the supplier.`,
      miss.length ? `2B of ${monthsWords(miss, monthLabel)} not pulled` : 'Year still open', false);
  }
  return out('not_in_2b', ["Only in 2A: in none of the year's 2Bs (pending or rejected in IMS, or reported too late)", ad.supplierFiledOn ? `filed on ${dayLabel(ad.supplierFiledOn)}` : ''],
    "No ITC (s.16(2)(aa)). Check IMS for it; if it was claimed, reverse it. It is lost once October's 2B after the year has passed without it.", 'Every 2B of the year pulled', true);
}

/** 30 September after the year: the supplier's last day to file GSTR-3B before Rule 37A bites. */
export const rule37ADeadline = (fy: string): string => `${fyStartYear(fy) + 1}-09-30`;

/**
 * Rule 37A (supplier's GSTR-3B): a document the 2B makes eligible whose
 * supplier, as the 2A pulled after 30 September of the next year shows, had
 * not filed the GSTR-3B for its period is reversed (by 30 November). A 2A
 * pulled earlier only flags it (Also note); the ITC stays in A.
 */
function rule37A3B(st: FyStatements, a: RecoDoc | undefined, j: ReturnType<typeof judge>): ReturnType<typeof judge> {
  if (j.verdict !== 'eligible' || !a || a.supplier3bFiled !== false) return j;
  const pulled = st.twoA.metas.get(a.statementPeriod)?.pulledAt;
  const deadline = rule37ADeadline(st.fy);
  if (!pulled || pulled <= deadline) return j;
  const head = "Supplier's GSTR-3B not filed by " + dayLabel(deadline);
  const detail = `2A of ${monthLabel(a.statementPeriod)} pulled ${dayLabel(pulled)}`;
  return {
    ...j,
    verdict: 'reverse_37a_3b',
    head,
    reason: `${head}: ${detail}`,
    action: "Reverse this ITC under Rule 37A by 30 November (GSTR-3B 4(B)(2)); re-claim it once the supplier files the GSTR-3B.",
    evidence: `2A of ${monthLabel(a.statementPeriod)}: GSTR-3B filing status N`,
    confirmed: true,
    final: ZERO,
  };
}

const notesOf = (st: FyStatements, a?: RecoDoc, b?: RecoDoc, e?: RecoDoc): string[] => {
  const out: string[] = [];
  const any = [a, b, e].filter(Boolean) as RecoDoc[];
  const cancelled = any.find((x) => x.supplierCancelledFrom)?.supplierCancelledFrom;
  const d = any[0];
  if (cancelled && d.date && d.date >= cancelled) out.push(`Supplier registration cancelled from ${dayLabel(cancelled)}`);
  if (a?.supplier3bFiled === false) {
    const deadline = `${fyStartYear(st.fy) + 1}-09-30`;
    const pulled = st.twoA.metas.get(a.statementPeriod)?.pulledAt;
    out.push(pulled && pulled > deadline
      ? `Supplier had not filed GSTR-3B by ${dayLabel(deadline)}: reverse under Rule 37A`
      : `Supplier's GSTR-3B not filed as of the 2A pull${pulled ? ` (${dayLabel(pulled)})` : ''}`);
  }
  if (any.some((x) => x.isAmendment)) out.push('Amended by the supplier: figures as last reported');
  const dates = [...new Set(any.map((x) => x.date).filter(Boolean))];
  if (dates.length > 1) out.push(`Dates differ: ${dates.map((x) => dayLabel(x)).join(' / ')}`);
  return out;
};

export interface ThreeWayResult {
  fy: string;
  rows: ThreeRow[];
  notes: string[];
}

/**
 * Every document of the year in 2A, 2B or 8A, judged. With `portal8A` (GSTR-9's
 * system-computed Table 8A), the documents that make up a gap between it and the
 * 8A file are named; the final ITC follows the 8A file (positions doc §5a).
 */
export function reconcileThreeWay(st: FyStatements, portal8A: Portal8ATotal | null = null): ThreeWayResult {
  const sets = sourceSets(st);
  // 2B first (the basis), then 8A (built from it), then 2A: each group's representative is its 2B copy.
  const groups = matchSources([sets['2B'], sets['8A'], sets['2A']]);
  const rows: ThreeRow[] = groups.map((g) => {
    const a = g.docs['2A'];
    const b = g.docs['2B'];
    const e = g.docs['8A'];
    const outside = !!b && !EIGHT_A_SECTIONS.includes(b.section);
    const present = [a, b, e].filter(Boolean) as RecoDoc[];
    const same = present.every((x) => compareFigures(present[0], x, 1).same);
    const j = rule37A3B(st, a, judge(st, a, b, e));
    return { a, b, e, status: statusOf(a, b, e, outside, same && !g.dateDiffers), ...j, notes: notesOf(st, a, b, e) };
  });
  rows.sort((x, y) => STATUS_ORDER.indexOf(x.status) - STATUS_ORDER.indexOf(y.status) || Math.abs(y.basis.tax) - Math.abs(x.basis.tax));
  const gstr9 = portal8A && st.eightA.origin === 'portal' ? nameGstr9Gap(rows, portal8A) : null;
  return { fy: st.fy, rows, notes: [...explainThree(st, rows), ...(gstr9 ? [gstr9] : [])] };
}

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;

/**
 * The 2B months whose 8A documents make up the gap between the 8A file and
 * GSTR-9's Table 8A, head by head to the rupee: the fewest months that do, and
 * only when no other set of as many months does too. null when none or two do.
 */
export function gstr9GapMonths(rows: ThreeRow[], portal8A: Portal8ATotal): { months: string[]; gap: Amounts } | null {
  let file = ZERO;
  const byMonth = new Map<string, Amounts>();
  for (const r of rows) {
    if (!r.e) continue;
    const v = amountsOf(r.e);
    file = add(file, v);
    if (r.b) byMonth.set(r.b.statementPeriod, add(byMonth.get(r.b.statementPeriod) ?? ZERO, v));
  }
  const gap: Amounts = { taxable: 0, igst: r2(file.igst - portal8A.igst), cgst: r2(file.cgst - portal8A.cgst), sgst: r2(file.sgst - portal8A.sgst), cess: r2(file.cess - portal8A.cess), tax: 0 };
  gap.tax = r2(gap.igst + gap.cgst + gap.sgst + gap.cess);
  if (HEADS.every((h) => Math.abs(gap[h]) <= 1)) return { months: [], gap };
  const months = [...byMonth.keys()].sort((a, b) => periodIndex(a) - periodIndex(b));
  if (months.length > 16) return null;
  let best: string[][] = [];
  for (let mask = 1; mask < 1 << months.length; mask++) {
    const pick = months.filter((_, i) => mask & (1 << i));
    if (best.length && pick.length > best[0].length) continue;
    const t = pick.reduce((s, m) => add(s, byMonth.get(m) as Amounts), ZERO);
    if (!HEADS.every((h) => Math.abs(t[h] - gap[h]) <= 1)) continue;
    best = best.length && pick.length < best[0].length ? [pick] : [...best, pick];
  }
  return best.length === 1 ? { months: best[0], gap } : null;
}

/** Flags the documents GSTR-9's Table 8A leaves out (the final ITC still counts them); returns the note that says so. */
function nameGstr9Gap(rows: ThreeRow[], portal8A: Portal8ATotal): string | null {
  const fit = gstr9GapMonths(rows, portal8A);
  const heads = (a: Amounts) => `IGST ${fmt(a.igst)}, CGST ${fmt(a.cgst)}, SGST ${fmt(a.sgst)}${a.cess ? `, cess ${fmt(a.cess)}` : ''}`;
  if (!fit) {
    return "GSTR-9's Table 8A and the 8A file differ, and no whole 2B month accounts for it: the final ITC follows the 8A file; compare the 8A lines on the Final ITC sheet.";
  }
  if (!fit.months.length) return null;
  const words = monthsWords(fit.months, monthLabel);
  const out = new Set(fit.months);
  let n = 0;
  for (const r of rows) {
    if (!r.e || !r.b || !out.has(r.b.statementPeriod)) continue;
    n += 1;
    r.notes.push(`GSTR-9's Table 8A leaves out the 2B of ${words}; the 8A file holds it and the final ITC counts it`);
  }
  return `GSTR-9's Table 8A (the portal's computed figure) is below the portal's 8A file by ${heads(fit.gap)}, which is exactly the ${plural(n, 'document')} of the 2B of ${words}. The final ITC follows the 8A file and counts ${n === 1 ? 'it' : 'them'}; ${n === 1 ? 'it is' : 'they are'} flagged under Also note.`;
}

function explainThree(st: FyStatements, rows: ThreeRow[]): string[] {
  const out: string[] = [];
  out.push(st.eightA.origin === 'portal'
    ? `8A: the portal's Table 8A document details${st.eightA.stored?.fileName ? ` (${st.eightA.stored.fileName})` : ''}, ${st.eightA.stored?.via === 'pull' ? 'pulled from the portal' : 'uploaded'} ${dayLabel(st.eightA.meta.pulledAt)}${st.eightA.meta.generatedOn ? `, generated ${dayLabel(st.eightA.meta.generatedOn)}` : ''}.`
    : `8A is not pulled or uploaded, so it is rebuilt from the year's ${st.eightA.basis} the way the portal builds it. Pull (extension 0.18.0 fetches the portal's Table 8A document details) or Upload 8A to compare with the portal's own 8A.`);
  if (st.eightA.origin === 'rebuilt' && st.eightA.meta.status) out.push(`The portal's 8A: ${st.eightA.meta.status}`);
  for (const side of [st.twoA, st.twoB]) {
    if (side.missing.length) out.push(`${side.source} of ${monthsWords(side.missing, monthLabel)} not pulled: use Pull.`);
    if (side.earlierFy) out.push(`${plural(side.earlierFy, 'document')} of an earlier year in the year's ${side.source}s left out (they belong to that year).`);
  }
  if (st.twoB.notDue.length) out.push(`The year is still open: the 2B of ${monthsWords(st.twoB.notDue, monthLabel)} ${st.twoB.notDue.length === 1 ? 'is' : 'are'} not out yet, so the final ITC can still change.`);
  if (fyStartYear(st.fy) < 2022) out.push('Before 1 January 2022 the ITC did not depend on GSTR-2B (s.16(2)(aa)); for this year the judgment is stricter than the law then.');
  const rcm = rows.filter((r) => r.verdict === 'rcm');
  if (rcm.length) out.push(`${plural(rcm.length, 'reverse charge document')} (tax ${fmt(rcm.reduce((t, r) => t + r.basis.tax, 0))}) ${rcm.length === 1 ? 'is' : 'are'} not in the final ITC: their ITC follows the payment of the tax (GSTR-9 Table 6C / 6D).`);
  return out;
}

// ── Judgment ────────────────────────────────────────────────────────────────

export interface JudgementLine { key: string; label: string; docs: number | ''; amounts: Amounts | null; note: string; kind: RowKind; tone: RowTone | null }

/** The GSTR-9 system figure of Table 8A (GSTR9_CALC), and what to say beside it. */
export interface Portal8ATotal {
  igst: number; cgst: number; sgst: number; cess: number; note?: string;
  /** When the GSTR-9 figures were pulled (gst_filed_returns.pulled_at, else updated_at). */
  pulledAt?: string | null;
  /** Pulled before the 8A file now saved. */
  stale?: boolean;
}

const NOT_AVAILABLE: Verdict[] = ['rejected', 'itc_na', 'time_barred', 'not_in_2b', 'not_filed'];
const neg = (a: Amounts): Amounts => ({ taxable: r2(-a.taxable), igst: r2(-a.igst), cgst: r2(-a.cgst), sgst: r2(-a.sgst), cess: r2(-a.cess), tax: r2(-a.tax) });
const sub = (a: Amounts, b: Amounts): Amounts => add(a, neg(b));
const isNil = (a: Amounts): boolean => HEADS.every((h) => Math.abs(a[h]) < 0.005);
const totalOf = <T>(items: T[], f: (x: T) => Amounts | null | undefined): Amounts => items.reduce((t, x) => { const v = f(x); return v ? add(t, v) : t; }, ZERO);
const portalAmounts = (p: Portal8ATotal): Amounts => ({ taxable: 0, igst: r2(p.igst), cgst: r2(p.cgst), sgst: r2(p.sgst), cess: r2(p.cess), tax: r2(p.igst + p.cgst + p.sgst + p.cess) });

/** A 2B document with ITC available, in a 2B of the window (the "2B tax" figure). */
const avail2B = (st: FyStatements, b: RecoDoc | undefined): boolean =>
  !!b && b.bucket !== 'rejected' && b.bucket !== 'reversal' && b.bucket !== 'not_available' && b.itcAvailable !== false && st.window.includes(b.statementPeriod);

/** The final ITC's parts, from the judged rows: every figure the report prints is one of these sums. */
export interface FinalParts {
  /** A: eligible B2B, before Rule 37A on the supplier's GSTR-3B. */
  A: { t: Amounts; n: number };
  B: { t: Amounts; n: number };
  /** C1: the 2B's ITC reversal entries (negative). */
  C1: { t: Amounts; n: number };
  /** C2: Rule 37A, supplier's GSTR-3B not filed by 30 September (negative). */
  C2: { t: Amounts; n: number };
  D: { t: Amounts; n: number };
}

export function finalParts(res: ThreeWayResult): FinalParts {
  const s = (pred: (r: ThreeRow) => boolean, f: (r: ThreeRow) => Amounts) => {
    const rs = res.rows.filter(pred);
    return { t: totalOf(rs, f), n: rs.length };
  };
  const A = s((r) => r.verdict === 'eligible' || r.verdict === 'reverse_37a_3b', (r) => r.basis);
  const B = s((r) => r.verdict === 'eligible_outside_8a', (r) => r.basis);
  const C1 = s((r) => r.verdict === 'reverse_37a', (r) => r.basis);
  const C2 = s((r) => r.verdict === 'reverse_37a_3b', (r) => neg(r.basis));
  // D straight from the rows' own final ITC: the proof checks A + B + C1 + C2 against it.
  const D = s((r) => VERDICTS[r.verdict].counts, (r) => r.final);
  return { A, B, C1, C2, D };
}

/** The year's final available ITC and how it is reached, line by line. `portal8A` is the GSTR-9 system figure, when pulled. */
export function judgement(res: ThreeWayResult, st: FyStatements, portal8A: Portal8ATotal | null): JudgementLine[] {
  const sum = (pick: (r: ThreeRow) => RecoDoc | Amounts | undefined | null, where: (r: ThreeRow) => boolean) => {
    let t = ZERO;
    let n = 0;
    for (const r of res.rows) {
      if (!where(r)) continue;
      const v = pick(r);
      if (!v) continue;
      t = add(t, 'ref' in (v as object) ? amountsOf(v as RecoDoc) : v as Amounts);
      n += 1;
    }
    return { t, n };
  };
  const lines: JudgementLine[] = [];
  const line = (key: string, label: string, s: { t: Amounts; n: number } | null, note: string, kind: RowKind = 'data', tone: RowTone | null = null) =>
    lines.push({ key, label, docs: s ? s.n : '', amounts: s ? s.t : null, note, kind, tone });
  const lastB = st.twoB.metas.size ? [...st.twoB.metas.keys()].slice(-1)[0] : st.windowEnd;

  line('h1', 'As the statements show it', null, '', 'section');
  line('2a', 'ITC as per GSTR-2A', sum((r) => r.a, (r) => !!r.a), `Documents dated in FY ${st.fy}, 2A of ${monthLabel(st.window[0])} to ${monthLabel(st.windowEnd)}, reverse charge included.`);
  line('2b_all', 'GSTR-2B: every document of the year read', sum((r) => r.b, (r) => !!r.b),
    `Documents dated in FY ${st.fy}, 2B of ${monthLabel(st.window[0])} to ${monthLabel(lastB)}: rejected, ITC not available, late and reversal entries included (credit notes and reversals negative).`);
  line('2b', 'ITC as per GSTR-2B (ITC available)', sum((r) => r.b, (r) => avail2B(st, r.b)),
    `ITC available in a 2B of ${monthLabel(st.window[0])} to ${monthLabel(st.windowEnd)}; imports, ISD and reverse charge included. Proof 2 walks it to the final ITC.`);
  line('8a', st.eightA.origin === 'portal' ? "ITC as per GSTR-8A (portal's Table 8A document details)" : `ITC as per GSTR-8A (rebuilt from the year's ${st.eightA.basis}, not pulled or uploaded)`,
    sum((r) => r.e, (r) => !!r.e), st.eightA.origin === 'portal' ? 'B2B invoices and notes only.' : `B2B invoices and notes with ITC available in the ${st.eightA.basis}s read; short of the portal's 8A by any ${st.eightA.basis} not pulled.`);
  if (portal8A) {
    lines.push({ key: '8a_portal', label: 'GSTR-9 Table 8A as the portal computed it', docs: '', amounts: portalAmounts(portal8A), note: portal8A.note ?? 'From the GSTR-9 system-computed figures (GSTR-9 pull).', kind: 'data', tone: null });
  }

  const P = finalParts(res);
  const deadline = dayLabel(rule37ADeadline(st.fy));
  line('h2', 'Final ITC', null, '', 'section');
  line('A', 'A. Eligible: B2B invoices and notes (8A basis)', P.A, 'In a 2B of the window with ITC available, no reverse charge; at the 2B figures; credit notes reduce it. Proof 3 walks the 8A to it.', 'data', 'good');
  line('B', 'B. Eligible outside 8A: imports and ISD', P.B, P.B.n ? 'GSTR-9 Table 6E (imports), 6G (ISD) and 6B (e-commerce operators).' : 'None in the 2Bs read.', 'data', 'good');
  line('C', 'C1. Less: ITC reversal entries in 2B (Rule 37A)', P.C1, P.C1.n ? "The 2B's ITC reversal section, shown negative." : "None: no 2B read holds an ITC reversal entry.", 'data', P.C1.n ? 'warn' : null);
  line('C2', `C2. Less: Rule 37A, supplier's GSTR-3B not filed by ${deadline}`, P.C2,
    P.C2.n ? `Eligible in 2B, but the 2A pulled after ${deadline} shows the supplier's GSTR-3B not filed; shown negative.` : `None: no 2A pulled after ${deadline} shows a supplier's GSTR-3B not filed for an eligible document.`, 'data', P.C2.n ? 'warn' : null);
  const notReady = st.twoB.notDue.length || st.twoB.missing.length;
  line('D', `FINAL ITC AVAILABLE FOR FY ${st.fy} (A + B − C1 − C2)`, P.D, notReady ? 'Can still change: see To confirm below.' : 'As the 2Bs of the year stand; check it against your books.', 'total', 'good');

  line('h3', 'Not in the final ITC', null, '', 'section');
  const by = (v: Verdict) => sum((r) => r.basis, (r) => r.verdict === v);
  line('rcm', 'Reverse charge: ITC once the tax is paid', by('rcm'), 'GSTR-9 Table 6C / 6D; not from 2B or 8A.', 'data', 'info');
  line('to_confirm', 'To confirm: no 2B pulled shows it yet', by('to_confirm'), st.twoB.missing.length
    ? `2B of ${monthsWords(st.twoB.missing, monthLabel)} not pulled: Pull them; until a 2B shows a document, it is not counted.`
    : 'Not in any 2B pulled; until a 2B shows it, it is not counted.', 'data', 'warn');
  for (const v of NOT_AVAILABLE) line(v, VERDICTS[v].label, by(v), '', 'data', 'bad');
  const watch = res.rows.filter((r) => r.verdict === 'eligible' && r.a?.supplier3bFiled === false);
  if (watch.length) {
    line('watch_37a', `Memo: in A, supplier's GSTR-3B not filed as of the 2A pull`, { t: totalOf(watch, (r) => r.basis), n: watch.length },
      `2A pulled before ${deadline}: reverse under Rule 37A if still not filed then. Pull the 2A again after ${deadline}.`, 'data', 'warn');
  }

  const e = lines.find((l) => l.key === '8a')?.amounts ?? ZERO;
  line('h4', 'Against 8A', null, '', 'section');
  const d8 = sub(P.A.t, e);
  lines.push({
    key: 'A_minus_8a', label: 'A minus GSTR-8A', docs: '', amounts: d8,
    note: 'Eligible B2B ITC against the 8A: Proof 3 lists every document behind the difference.', kind: 'data', tone: Math.abs(d8.tax) > 1 ? 'warn' : 'good',
  });
  const p = lines.find((l) => l.key === '8a_portal')?.amounts;
  if (p) {
    const d = sub(P.A.t, p);
    lines.push({
      key: 'A_minus_8a_portal', label: "A minus GSTR-9's Table 8A", docs: '', amounts: { ...d, taxable: 0 },
      note: Math.abs(d.tax) > 1 ? "Eligible B2B ITC against the figure GSTR-9 shows: Proof 5 explains the gap between GSTR-9's 8A and the 8A read." : 'Eligible B2B ITC agrees with the figure GSTR-9 shows.',
      kind: 'data', tone: Math.abs(d.tax) > 1 ? 'warn' : 'good',
    });
  }
  return lines;
}

// ── Proof: every statement walked to the final ITC ──────────────────────────

export interface ProofCheck { key: string; label: string; ties: boolean; diff: Amounts; docsDiff: number }
export interface ProofResult { lines: JudgementLine[]; checks: ProofCheck[]; ties: boolean }

const signedDocs = (n: number, sign: 1 | -1): number => (n ? sign * n : 0);

/**
 * Four walks, each from a statement's own total, adding and taking away every
 * category of document by name, to the figure the report gives:
 *   1. GSTR-2A → final ITC;  2. GSTR-2B (every document read) → final ITC;
 *   3. GSTR-8A → A (eligible B2B);  4. A + B − C1 − C2 → final ITC.
 * Each ends with "Difference (must be nil)", amounts head by head and the
 * document count, against the final figure summed independently from the rows.
 * GSTR-9's own Table 8A against the 8A read is explained (Proof 5), as far as
 * the documents read can explain it; the rest is named as unexplained.
 */
export function proofOf(res: ThreeWayResult, st: FyStatements, portal8A: Portal8ATotal | null): ProofResult {
  const lines: JudgementLine[] = [];
  const checks: ProofCheck[] = [];
  const P = finalParts(res);
  const push = (key: string, label: string, docs: number | '', amounts: Amounts | null, note = '', kind: RowKind = 'data', tone: RowTone | null = null) =>
    lines.push({ key, label, docs, amounts, note, kind, tone });
  const close = (key: string, walkT: Amounts, walkN: number, endLabel: string, end: { t: Amounts; n: number }) => {
    push(`${key}_walk`, 'Per this walk', walkN, walkT, '', 'subtotal');
    push(`${key}_end`, endLabel, end.n, end.t, 'Summed independently from the documents judged.');
    const diff = sub(walkT, end.t);
    const docsDiff = walkN - end.n;
    const ties = isNil(diff) && docsDiff === 0;
    push(`${key}_diff`, 'Difference (must be nil)', docsDiff, diff, ties ? 'Ties: nil difference in every head and in the document count.' : 'DOES NOT TIE: report this to the developers with the Excel.', 'total', ties ? 'good' : 'bad');
    checks.push({ key, label: endLabel, ties, diff, docsDiff });
  };
  const verdictLines = (key: string, rows: ThreeRow[], pick: (r: ThreeRow) => Amounts, sign: 1 | -1, label: (v: Verdict) => string, note: (v: Verdict, rs: ThreeRow[]) => string = () => '') => {
    let t = ZERO;
    let n = 0;
    for (const v of VERDICT_ORDER) {
      const rs = rows.filter((r) => r.verdict === v);
      if (!rs.length) continue;
      const a = totalOf(rs, pick);
      const s = sign === 1 ? a : neg(a);
      push(`${key}_${v}`, label(v), signedDocs(rs.length, sign), s, note(v, rs), 'data', sign === 1 ? 'good' : VERDICTS[v].tone);
      t = add(t, s);
      n += sign * rs.length;
    }
    return { t, n };
  };
  const figureLine = (key: string, rows: ThreeRow[], from: (r: ThreeRow) => Amounts, to: (r: ThreeRow) => Amounts, label: string, note: string) => {
    const diffs = rows.map((r) => sub(to(r), from(r))).filter((d) => !isNil(d) || Math.abs(d.taxable) >= 0.005);
    const t = totalOf(diffs, (d) => d);
    if (diffs.length) push(`${key}_fig`, label, '', t, `${plural(diffs.length, 'document')}: ${note}`, 'data', isNil(t) ? null : 'warn');
    return t;
  };
  const counts = (r: ThreeRow) => VERDICTS[r.verdict].counts;

  // 0. Every document of the three statements, once, by judgment.
  {
    push('p0', 'Proof 0: every document once, by judgment', '', null, '', 'section');
    for (const [k, label, read, inCmp] of [
      ['2a', 'GSTR-2A', st.twoA.docs.length, res.rows.filter((r) => r.a).length],
      ['2b', 'GSTR-2B', st.twoB.docs.length, res.rows.filter((r) => r.b).length],
      ['8a', 'GSTR-8A', st.eightA.docs.length, res.rows.filter((r) => r.e).length],
    ] as [string, string, number, number][]) {
      const ok = read === inCmp;
      push(`p0_${k}`, `${label}: documents of the year read`, read, null, ok ? `All ${read} in the comparison.` : `Only ${inCmp} in the comparison: DOES NOT TIE.`, 'data', ok ? null : 'bad');
      if (!ok) checks.push({ key: `p0_${k}`, label: `${label} documents`, ties: false, diff: ZERO, docsDiff: inCmp - read });
    }
    let t = ZERO;
    for (const v of VERDICT_ORDER) {
      const rs = res.rows.filter((r) => r.verdict === v);
      if (!rs.length) continue;
      const a = totalOf(rs, (r) => r.basis);
      t = add(t, a);
      push(`p0_${v}`, VERDICTS[v].label, rs.length, a, VERDICTS[v].counts ? 'In the final ITC.' : 'Not in the final ITC.', 'data', VERDICTS[v].tone);
    }
    push('p0_total', 'Documents compared (each at its 2B figure, else 8A, else 2A)', res.rows.length, t, 'Every document of 2A, 2B or 8A once; the lines above add up to it.', 'subtotal');
  }
  const minusWords = (v: Verdict) => `Less: ${VERDICTS[v].label}`;
  const D = { t: P.D.t, n: P.D.n };

  // 1. GSTR-2A → final ITC.
  {
    const inA = res.rows.filter((r) => r.a);
    const start = totalOf(inA, (r) => amountsOf(r.a));
    push('p1', `Proof 1: GSTR-2A to the final ITC`, '', null, '', 'section');
    push('p1_start', 'ITC as per GSTR-2A', inA.length, start, 'Every 2A document of the year.', 'subtotal');
    const less = verdictLines('p1', inA.filter((r) => !counts(r)), (r) => amountsOf(r.a), -1, minusWords);
    const fig = figureLine('p1', inA.filter(counts), (r) => amountsOf(r.a), (r) => r.final, 'Add / (less): figures differ, the 2B figure taken over the 2A', 'eligible in both, counted at the 2B figure.');
    const plus = verdictLines('p1_add', res.rows.filter((r) => !r.a && counts(r)), (r) => r.final, 1,
      (v) => (v === 'eligible' ? 'Add: eligible in 2B, not in 2A' : v === 'eligible_outside_8a' ? 'Add: imports and ISD (never in 2A)' : v === 'reverse_37a' ? 'Add: 2B ITC reversal entries (C1, negative; never in 2A)' : `Add: ${VERDICTS[v].label}`));
    const walk = add(add(add(start, less.t), fig), plus.t);
    close('p1', walk, inA.length + less.n + plus.n, 'Final ITC (A + B − C1 − C2)', D);
  }
  // 2. GSTR-2B → final ITC, through the "2B (ITC available)" figure.
  {
    const inB = res.rows.filter((r) => r.b);
    const start = totalOf(inB, (r) => amountsOf(r.b));
    push('p2', 'Proof 2: GSTR-2B to the final ITC', '', null, '', 'section');
    push('p2_start', 'GSTR-2B: every document of the year read', inB.length, start, 'Credit notes and ITC reversal entries negative.', 'subtotal');
    let t = start;
    let n = inB.length;
    const take = (key: string, label: string, rs: ThreeRow[], note = '', tone: RowTone | null = 'bad') => {
      if (!rs.length) return;
      const a = neg(totalOf(rs, (r) => amountsOf(r.b)));
      push(key, label, -rs.length, a, note, 'data', tone);
      t = add(t, a);
      n -= rs.length;
    };
    const outOfAvail = inB.filter((r) => !avail2B(st, r.b));
    take('p2_rej', 'Less: rejected in IMS', outOfAvail.filter((r) => r.b?.bucket === 'rejected'));
    take('p2_na', 'Less: 2B says ITC not available', outOfAvail.filter((r) => r.b?.bucket === 'not_available' || (r.b?.itcAvailable === false && r.b?.bucket !== 'rejected' && r.b?.bucket !== 'reversal')));
    take('p2_late', `Less: first in a 2B after ${monthLabel(st.windowEnd)} (time-barred)`, outOfAvail.filter((r) => r.b && !st.window.includes(r.b.statementPeriod) && r.b.bucket !== 'rejected' && r.b.bucket !== 'reversal' && r.b.bucket !== 'not_available' && r.b.itcAvailable !== false));
    take('p2_rev', 'Less: ITC reversal entries (taken to C1)', outOfAvail.filter((r) => r.b?.bucket === 'reversal'), '', 'warn');
    const avail = { t: totalOf(inB.filter((r) => avail2B(st, r.b)), (r) => amountsOf(r.b)), n: inB.filter((r) => avail2B(st, r.b)).length };
    push('p2_avail', 'ITC as per GSTR-2B (ITC available)', n, t, isNil(sub(t, avail.t)) && n === avail.n ? 'Agrees with the 2B figure above.' : 'DOES NOT AGREE with the 2B figure above.', 'subtotal', isNil(sub(t, avail.t)) && n === avail.n ? null : 'bad');
    if (!isNil(sub(t, avail.t)) || n !== avail.n) checks.push({ key: 'p2_avail', label: 'ITC as per GSTR-2B (ITC available)', ties: false, diff: sub(t, avail.t), docsDiff: n - avail.n });
    const inAvail = inB.filter((r) => avail2B(st, r.b));
    take('p2_rcm', 'Less: reverse charge (ITC once the tax is paid)', inAvail.filter((r) => r.verdict === 'rcm'), 'GSTR-9 Table 6C / 6D.', 'info');
    take('p2_37a', `Less: Rule 37A, supplier's GSTR-3B not filed (C2)`, inAvail.filter((r) => r.verdict === 'reverse_37a_3b'), '', 'warn');
    const odd = inAvail.filter((r) => !counts(r) && r.verdict !== 'rcm' && r.verdict !== 'reverse_37a_3b');
    take('p2_other', 'Less: other documents not counted', odd);
    const rev = inB.filter((r) => r.verdict === 'reverse_37a');
    if (rev.length) {
      const a = totalOf(rev, (r) => r.final);
      push('p2_c1', 'Add: ITC reversal entries (C1, negative)', rev.length, a, '', 'data', 'warn');
      t = add(t, a);
      n += rev.length;
    }
    // Every counted document is in a 2B; a figure that is not the 2B's own would show here.
    const fig = figureLine('p2', inB.filter(counts), (r) => amountsOf(r.b), (r) => r.final, 'Add / (less): counted at other than the 2B figure', 'should be none.');
    close('p2', add(t, fig), n, 'Final ITC (A + B − C1 − C2)', D);
  }
  // 3. GSTR-8A → A.
  {
    const inE = res.rows.filter((r) => r.e);
    const start = totalOf(inE, (r) => amountsOf(r.e));
    const isA = (r: ThreeRow) => r.verdict === 'eligible' || r.verdict === 'reverse_37a_3b';
    push('p3', `Proof 3: GSTR-8A (${st.eightA.origin === 'portal' ? 'portal file' : `rebuilt from ${st.eightA.basis}`}) to A`, '', null, '', 'section');
    push('p3_start', 'ITC as per GSTR-8A', inE.length, start, '', 'subtotal');
    const less = verdictLines('p3', inE.filter((r) => !isA(r)), (r) => amountsOf(r.e), -1, (v) => `Less: in 8A, ${VERDICTS[v].label.charAt(0).toLowerCase()}${VERDICTS[v].label.slice(1)}`);
    const fig = figureLine('p3', inE.filter(isA), (r) => amountsOf(r.e), (r) => r.basis, 'Add / (less): figures differ, the 2B figure taken over the 8A', 'eligible, counted at the 2B figure.');
    const extra = res.rows.filter((r) => !r.e && isA(r));
    let plus = ZERO;
    if (extra.length) {
      plus = totalOf(extra, (r) => r.basis);
      push('p3_add', 'Add: eligible in 2B, not in 8A', extra.length, plus, st.eightA.origin === 'portal' ? "The portal's 8A should hold them: download the 8A again." : '', 'data', 'good');
    }
    close('p3', add(add(add(start, less.t), fig), plus), inE.length + less.n + extra.length, 'A. Eligible: B2B invoices and notes', P.A);
  }
  // 4. A + B − C1 − C2 → final ITC.
  {
    push('p4', 'Proof 4: A + B − C1 − C2 to the final ITC', '', null, '', 'section');
    push('p4_A', 'A. Eligible: B2B invoices and notes', P.A.n, P.A.t, '', 'subtotal');
    push('p4_B', 'Add: B. imports and ISD', P.B.n, P.B.t);
    push('p4_C1', 'Add: C1. ITC reversal entries (negative)', P.C1.n, P.C1.t);
    push('p4_C2', `Less: C2. Rule 37A, supplier's GSTR-3B not filed`, P.C2.n ? -P.C2.n : 0, P.C2.t);
    const walk = add(add(add(P.A.t, P.B.t), P.C1.t), P.C2.t);
    // C2's documents are in A and leave it, so they take nothing off the count.
    close('p4', walk, P.A.n + P.B.n + P.C1.n - P.C2.n, 'Final ITC (A + B − C1 − C2)', D);
  }
  // 5. GSTR-9's own Table 8A against the 8A read: explained as far as the documents go.
  if (portal8A) {
    const g9 = portalAmounts(portal8A);
    const e = totalOf(res.rows.filter((r) => r.e), (r) => amountsOf(r.e));
    const gap = sub(g9, e);
    push('p5', "Proof 5: GSTR-9's Table 8A to the 8A read", '', null, '', 'section');
    push('p5_start', 'GSTR-9 Table 8A as the portal computed it', '', g9, portal8A.pulledAt ? `GSTR-9 pulled ${stampLabel(portal8A.pulledAt)}${portal8A.stale ? ', before the 8A file now saved' : ''}.` : '', 'subtotal');
    push('p5_8a', `Less: GSTR-8A read (${st.eightA.origin === 'portal' ? 'portal file' : `rebuilt from ${st.eightA.basis}`})`, '', neg(e));
    push('p5_gap', 'Gap', '', gap, isNil(gap) ? 'None.' : '', 'subtotal', isNil(gap) ? 'good' : 'warn');
    let explained = ZERO;
    if (!isNil(gap)) {
      if (st.eightA.origin === 'portal') {
        const fit = gstr9GapMonths(res.rows, portal8A);
        if (fit?.months.length) {
          explained = neg(fit.gap);
          push('p5_months', `Less: 8A documents of the 2B of ${monthsWords(fit.months, monthLabel)}, which GSTR-9's figure leaves out`, '', explained, 'The 8A file is followed (positions §5a).', 'data', 'info');
        }
      } else {
        // GSTR-9's 8A counts what the 2Bs not pulled hold: the 2A shows most of it.
        const likely = res.rows.filter((r) => r.verdict === 'to_confirm' && r.a && !r.b && !r.e && EIGHT_A_SECTIONS.includes(r.a.section) && !r.a.reverseCharge && r.confirmed === false);
        if (likely.length) {
          explained = totalOf(likely, (r) => amountsOf(r.a));
          push('p5_missing', `Less: in 2A, its 2B not pulled (To confirm), B2B, no reverse charge`, -likely.length, neg(explained),
            st.twoB.missing.length ? `2B of ${monthsWords(st.twoB.missing, monthLabel)} not pulled; GSTR-9's 8A holds what they hold.` : '', 'data', 'warn');
          explained = neg(explained);
        }
      }
    }
    const rest = add(gap, explained);
    push('p5_rest', 'Not explained by the documents read', '', rest,
      isNil(rest) ? 'Nil: the gap is explained.'
        : st.eightA.origin === 'portal' ? "GSTR-9's figure and the 8A file differ beyond whole months: compare them on the portal; the final ITC follows the 8A file."
          : `The 8A is rebuilt, so this part cannot be proved document by document: Pull fetches the portal's 8A document details${st.twoB.missing.length ? ' and the 2Bs not pulled' : ''}, after which Proof 3 accounts for every document.`,
      'total', isNil(rest) ? 'good' : 'warn');
  }
  return { lines, checks, ties: checks.every((c) => c.ties) };
}

/** Each statement's months: state, when pulled, documents of the year read and their tax. */
export interface SourceLine { label: string; period: string; state: string; pulledAt: string | null; docs: number | ''; tax: number | ''; status: string }

const STATE_WORDS: Record<string, string> = { ready: 'Pulled', not_pulled: 'Not pulled', not_generated: 'Not generated by the portal', failed: 'Pull failed' };

export interface SummaryCheck { period: string; read: number; portal: number; diff: number; summaryOnly: number | null }

/** Each 2B month: its documents read (ITC available, signed) against the 2B's own summary, total tax. */
export function twoBSummaryChecks(st: FyStatements): SummaryCheck[] {
  const out: SummaryCheck[] = [];
  for (const [p, m] of st.twoB.metas) {
    if (m.state !== 'ready' || !m.portalItc) continue;
    const r = st.twoB.readAvail?.get(p);
    const read = r ? r2(r.igst + r.cgst + r.sgst + r.cess) : 0;
    const portal = r2(m.portalItc.igst + m.portalItc.cgst + m.portalItc.sgst + m.portalItc.cess);
    out.push({ period: p, read, portal, diff: r2(read - portal), summaryOnly: m.summaryOnly ?? null });
  }
  return out.sort((x, y) => periodIndex(x.period) - periodIndex(y.period));
}

export function sourcesOf(st: FyStatements, portal8A: Portal8ATotal | null): { months: (string | number)[][]; last: Record<'2A' | '2B' | '8A' | 'GSTR-9', string> } {
  const latest = (ts: (string | null | undefined)[]) => ts.filter(Boolean).sort().slice(-1)[0] ?? null;
  const byPeriod = (docs: RecoDoc[]) => {
    const m = new Map<string, { n: number; tax: number }>();
    for (const d of docs) {
      const g = m.get(d.statementPeriod) ?? { n: 0, tax: 0 };
      g.n += 1;
      g.tax = r2(g.tax + amountsOf(d).tax);
      m.set(d.statementPeriod, g);
    }
    return m;
  };
  const a = byPeriod(st.twoA.docs);
  const b = byPeriod(st.twoB.docs);
  const periods = [...new Set([...st.twoA.metas.keys(), ...st.twoB.metas.keys()])].sort((x, y) => periodIndex(x) - periodIndex(y));
  const word = (side: FySide, p: string) => {
    const m = side.metas.get(p);
    if (!m) return '';
    if (side.notDue.includes(p) && m.state !== 'ready') return 'Not out yet';
    if (!st.window.includes(p) && m.state !== 'ready') return 'Not pulled (after the window)';
    if (m.state === 'ready' && m.suspectEmpty) return 'Pulled, looks empty';
    if (m.state === 'ready' && m.summaryOnly) return `Summary only: documents not read (${plural(m.summaryOnly, 'file')})`;
    return STATE_WORDS[m.state] ?? m.state;
  };
  const checks = new Map(twoBSummaryChecks(st).map((c) => [c.period, c]));
  const summaryCols = (p: string): (string | number)[] => {
    const c = checks.get(p);
    return c ? [c.read, c.portal, c.diff] : ['', '', ''];
  };
  const months: (string | number)[][] = periods.map((p) => [
    monthLabel(p) + (st.window.includes(p) ? '' : ' (after the window)'),
    word(st.twoA, p), stampLabel(st.twoA.metas.get(p)?.pulledAtTs ?? null), st.twoA.metas.has(p) ? a.get(p)?.n ?? 0 : '', st.twoA.metas.has(p) ? a.get(p)?.tax ?? 0 : '',
    word(st.twoB, p), stampLabel(st.twoB.metas.get(p)?.pulledAtTs ?? null), b.get(p)?.n ?? 0, b.get(p)?.tax ?? 0,
    ...summaryCols(p),
  ]);
  const t = (rows: (string | number)[][], c: number) => r2(rows.reduce((s, r) => s + (typeof r[c] === 'number' ? (r[c] as number) : 0), 0));
  months.push(['TOTAL', '', '', t(months, 3), t(months, 4), '', '', t(months, 7), t(months, 8), t(months, 9), t(months, 10), t(months, 11)]);
  const count = (side: FySide) => {
    const due = st.window.filter((p) => !side.notDue.includes(p));
    const got = due.filter((p) => side.metas.get(p)?.state === 'ready' || side.metas.get(p)?.state === 'not_generated').length;
    return `${got} of ${due.length} months due`;
  };
  const lastOf = (side: FySide) => {
    const ts = latest([...side.metas.values()].map((m) => m.pulledAtTs));
    return ts ? `${stampLabel(ts)} (${count(side)})` : `never (${count(side)})`;
  };
  const e8 = st.eightA;
  const e8ts = e8.origin === 'portal' ? (e8.meta.pulledAtTs ?? e8.stored?.uploadedAt ?? null) : null;
  const eightWord = e8.origin === 'portal'
    ? `${e8.stored?.via === 'pull' ? 'pulled' : 'uploaded'} ${stampLabel(e8ts)}`
    : `not pulled: rebuilt from ${e8.basis}${e8.meta.pulledAtTs ? `; last attempt ${stampLabel(e8.meta.pulledAtTs)}${e8.meta.status ? ` (${e8.meta.status})` : ''}` : ''}`;
  return {
    months,
    last: {
      '2A': lastOf(st.twoA),
      '2B': lastOf(st.twoB),
      '8A': eightWord,
      'GSTR-9': portal8A ? `${portal8A.pulledAt ? stampLabel(portal8A.pulledAt) : 'pulled'}${portal8A.stale ? ' (before the 8A file)' : ''}` : 'not pulled',
    },
  };
}

// ── The report ──────────────────────────────────────────────────────────────

export interface ThreeWayInfo {
  client: { name: string; gstin: string | null };
  /** GSTR-9 Table 8A as the portal computed it (GSTR9_CALC), when pulled. */
  portal8A: Portal8ATotal | null;
}

const itcIn2B = (b?: RecoDoc): string => {
  if (!b) return '';
  if (b.bucket === 'rejected') return 'Rejected';
  if (b.bucket === 'reversal') return 'Reversal';
  if (b.bucket === 'not_available' || b.itcAvailable === false) return `No (${naWords(b)})`;
  return 'Yes';
};
const kinds = (n: number, total: boolean): RowKind[] => [...Array(n).fill('data' as RowKind), ...(total ? ['total' as RowKind] : [])];
const sumCol = (rows: (string | number)[][], c: number): number => r2(rows.reduce((s, r) => s + (typeof r[c] === 'number' ? (r[c] as number) : 0), 0));
const amt = (d: RecoDoc | undefined, k: keyof Amounts): number | '' => (d ? amountsOf(d)[k] : '');

/** The three-way report: the judgment, the documents side by side, the summary by reason and the analysis sheets. */
export function threeWayReportTable(res: ThreeWayResult, st: FyStatements, info: ThreeWayInfo): ReportTable {
  const name = info.client.name || 'Client';
  const gstin = info.client.gstin || 'not on record';
  const lines = judgement(res, st, info.portal8A);
  const proof = proofOf(res, st, info.portal8A);
  const src = sourcesOf(st, info.portal8A);
  const sChecks = twoBSummaryChecks(st);
  const off = sChecks.filter((c) => c.summaryOnly || Math.abs(c.diff) > 1);
  const summaryNotes = off.length
    ? [`2B documents not fully read for ${monthsWords(off.map((c) => c.period), monthLabel)}: ${off.map((c) => `${monthLabel(c.period)} read ${fmt(c.read)} against the 2B's own ${fmt(c.portal)}${c.summaryOnly ? ` (the portal gave its summary only, ${plural(c.summaryOnly, 'file')})` : ''}`).join('; ')}.`]
    : sChecks.length ? [`Every 2B month's documents add up to the 2B's own summary (${sChecks.length} months).`] : [];
  const rows = [...res.rows].sort((x, y) => STATUS_ORDER.indexOf(x.status) - STATUS_ORDER.indexOf(y.status)
    || ((x.b ?? x.e ?? x.a)?.supplierName || '￿').localeCompare((y.b ?? y.e ?? y.a)?.supplierName || '￿', 'en', { sensitivity: 'base' })
    || ((x.b ?? x.e ?? x.a)?.date ?? '').localeCompare((y.b ?? y.e ?? y.a)?.date ?? ''));

  const final = lines.find((l) => l.key === 'D')?.amounts ?? ZERO;
  const pending = lines.find((l) => l.key === 'to_confirm');
  const notAvail = lines.filter((l) => (NOT_AVAILABLE as string[]).includes(l.key));
  const notAvailTax = r2(notAvail.reduce((t, l) => t + (l.amounts?.tax ?? 0), 0));
  const notAvailDocs = notAvail.reduce((t, l) => t + (typeof l.docs === 'number' ? l.docs : 0), 0);
  const tax = (k: string) => lines.find((l) => l.key === k)?.amounts?.tax ?? 0;
  const inAll = rows.filter((r) => r.status === 'in_all').length;

  const meta: ReportMetaField[] = [
    { label: 'Client', value: name },
    { label: 'GSTIN', value: gstin },
    { label: 'Financial year', value: `FY ${st.fy}` },
    { label: 'Statements', value: `2A and 2B of ${monthLabel(st.window[0])} to ${monthLabel(st.windowEnd)}` },
    { label: '2A last pulled', value: src.last['2A'] },
    { label: '2B last pulled', value: src.last['2B'] },
    { label: '8A', value: src.last['8A'] },
    { label: 'GSTR-9 last pulled', value: src.last['GSTR-9'] },
  ];
  const lineOf = (k: string) => lines.find((l) => l.key === k);
  const c = { t: add(lineOf('C')?.amounts ?? ZERO, lineOf('C2')?.amounts ?? ZERO), n: Number(lineOf('C')?.docs || 0) + Number(lineOf('C2')?.docs || 0) };
  const failed = proof.checks.filter((x) => !x.ties);
  const kpis: ReportKpi[] = [
    { label: 'Documents', value: rows.length, note: `${rows.filter((r) => r.a).length} in 2A, ${rows.filter((r) => r.b).length} in 2B, ${rows.filter((r) => r.e).length} in 8A` },
    { label: 'In all three, same', value: inAll, note: rows.length ? `${Math.round((inAll / rows.length) * 1000) / 10}%` : undefined, tone: 'good' },
    { label: `Final ITC, FY ${st.fy}`, value: final.tax, note: 'A + B − C1 − C2', tone: 'good' },
    { label: 'Proof', value: proof.ties ? 'Ties' : 'Does not tie', note: proof.ties ? `${proof.checks.length} walks, nil difference` : `${failed.length} of ${proof.checks.length} walks differ`, tone: proof.ties ? 'good' : 'bad' },
    ...(sChecks.length ? [{ label: '2B read vs 2B summary', value: off.length ? `${off.length} short` : 'Agrees', note: off.length ? `${fmt(off.reduce((t, c) => t + c.portal - c.read, 0))} not read` : `${sChecks.length} months`, tone: (off.length ? 'bad' : 'good') as RowTone }] : []),
    { label: 'To confirm', value: pending?.amounts?.tax ?? 0, note: `${pending?.docs || 0} documents`, tone: pending?.docs ? 'warn' : 'good' },
    { label: 'Not available', value: notAvailTax, note: `${notAvailDocs} documents`, tone: notAvailDocs ? 'bad' : 'good' },
    { label: 'Reverse charge', value: tax('rcm'), note: `${lineOf('rcm')?.docs || 0} documents, on payment`, tone: 'info' },
    { label: 'Rule 37A reversal', value: c.t.tax, note: `${c.n} documents`, tone: c.n ? 'warn' : 'good' },
    { label: '2A tax', value: tax('2a') },
    { label: '2B tax (ITC available)', value: tax('2b') },
    { label: st.eightA.origin === 'portal' ? '8A tax' : '8A tax (rebuilt)', value: tax('8a') },
    ...(info.portal8A ? [{ label: "GSTR-9 Table 8A", value: tax('8a_portal'), note: info.portal8A.stale ? 'pulled before the 8A file' : undefined }] : []),
  ];

  const headers = [
    'Sr.', 'Doc Month', 'Supplier GSTIN', 'Supplier Name', 'Doc Type', 'Doc No.', 'Doc Date', 'Section',
    '2A Taxable Value', '2A Total Tax', '2A Filed On',
    '2B Taxable Value', '2B Total Tax', '2B Month', 'ITC in 2B',
    '8A Taxable Value', '8A Total Tax',
    'Found In', 'Status', 'Reason',
    'Final ITC', 'Final IGST', 'Final CGST', 'Final SGST', 'Final Cess', 'Final Total ITC',
    'What to do', 'Evidence', 'Also note',
  ];
  const headerLabels = [
    'Sr.', 'Month', 'Supplier GSTIN', 'Supplier name', 'Doc type', 'Doc no.', 'Doc date', 'Section',
    'Taxable value', 'Total tax', 'Filed on',
    'Taxable value', 'Total tax', '2B month', 'ITC',
    'Taxable value', 'Total tax',
    'Found in', 'Status', 'Reason',
    'Judgment', 'IGST', 'CGST', 'SGST', 'Cess', 'Total ITC',
    'What to do', 'Evidence', 'Also note',
  ];
  const columnGroups: ColumnGroup[] = [
    { label: 'Document', span: 8 }, { label: 'GSTR-2A', span: 3 }, { label: 'GSTR-2B', span: 4 }, { label: 'GSTR-8A', span: 2 },
    { label: 'Reconciliation', span: 3 }, { label: `Final ITC for FY ${st.fy}`, span: 6 }, { label: 'Notes', span: 3 },
  ];
  const body: (string | number)[][] = rows.map((r, i) => {
    const d = (r.b ?? r.e ?? r.a) as RecoDoc;
    const found = [r.a && '2A', r.b && '2B', r.e && '8A'].filter(Boolean).join(', ');
    const numbers = [...new Set([r.a, r.b, r.e].filter(Boolean).map((x) => (x as RecoDoc).number))].join(' / ');
    return [
      i + 1, d.date ? monthLabel(`${d.date.slice(5, 7)}/${d.date.slice(0, 4)}`) : '', d.ctin, d.supplierName ?? r.a?.supplierName ?? '',
      `${FAMILY_LABEL[d.family]}${d.isAmendment ? ' (amended)' : ''}`, numbers, portalDate(d.date), d.section,
      amt(r.a, 'taxable'), amt(r.a, 'tax'), r.a ? portalDate(r.a.supplierFiledOn) : '',
      amt(r.b, 'taxable'), amt(r.b, 'tax'), r.b ? monthLabel(r.b.statementPeriod) : '', itcIn2B(r.b),
      amt(r.e, 'taxable'), amt(r.e, 'tax'),
      found, THREE_STATUS_LABEL[r.status], r.confirmed === false ? `${r.reason} (not confirmed)` : r.reason,
      VERDICTS[r.verdict].label, r.final.igst, r.final.cgst, r.final.sgst, r.final.cess, r.final.tax,
      r.action, r.evidence, r.notes.join('; '),
    ];
  });
  const AMOUNT_COLS = [8, 9, 11, 12, 15, 16, 21, 22, 23, 24, 25];
  const total: (string | number)[] = headers.map(() => '');
  total[1] = 'TOTAL';
  for (const c of AMOUNT_COLS) total[c] = sumCol(body, c);

  // ── Summary by reason (status, judgment) ──
  const groups = new Map<string, { status: ThreeStatus; verdict: Verdict; reason: string; rows: ThreeRow[] }>();
  for (const r of rows) {
    const k = `${r.status}|${r.verdict}|${r.head}`;
    const g = groups.get(k) ?? { status: r.status, verdict: r.verdict, reason: r.head, rows: [] };
    g.rows.push(r);
    groups.set(k, g);
  }
  const sum = (rs: ThreeRow[], f: (r: ThreeRow) => number) => r2(rs.reduce((t, r) => t + f(r), 0));
  const glist = [...groups.values()].sort((x, y) => STATUS_ORDER.indexOf(x.status) - STATUS_ORDER.indexOf(y.status) || VERDICT_ORDER.indexOf(x.verdict) - VERDICT_ORDER.indexOf(y.verdict) || y.rows.length - x.rows.length);
  const sRows: (string | number)[][] = glist.map((g) => [
    THREE_STATUS_LABEL[g.status], g.reason, VERDICTS[g.verdict].label, g.rows.length,
    sum(g.rows, (r) => amountsOf(r.a).tax), sum(g.rows, (r) => amountsOf(r.b).tax), sum(g.rows, (r) => amountsOf(r.e).tax), sum(g.rows, (r) => r.final.tax),
    g.rows[0].action,
  ]);
  sRows.push(['', 'TOTAL', '', rows.length, sumCol(sRows, 4), sumCol(sRows, 5), sumCol(sRows, 6), sumCol(sRows, 7), '']);

  // ── Final ITC sheet ──
  const jRows: (string | number)[][] = lines.map((l) => [l.label, l.docs, l.amounts?.igst ?? '', l.amounts?.cgst ?? '', l.amounts?.sgst ?? '', l.amounts?.cess ?? '', l.amounts?.tax ?? '', l.note]);
  const judgementSheet: ReportSheet = {
    name: 'Final ITC',
    title: `Final available ITC, FY ${st.fy}`,
    headers: ['Line', 'Documents', 'IGST', 'CGST', 'SGST', 'Cess', 'Total ITC', 'Note'],
    rows: jRows,
    rowTones: lines.map((l) => l.tone),
    rowKinds: lines.map((l) => l.kind),
    toneColumn: 0,
    columnWidths: [46, 10, 14, 14, 14, 11, 15, 60],
  };

  // ── Proof sheet: every statement walked to the final ITC ──
  const proofSheet: ReportSheet = {
    name: 'Proof',
    title: `Proof of reconciliation, FY ${st.fy}`,
    headers: ['Line', 'Documents', 'IGST', 'CGST', 'SGST', 'Cess', 'Total ITC', 'Note'],
    rows: proof.lines.map((l) => [l.label, l.docs, l.amounts?.igst ?? '', l.amounts?.cgst ?? '', l.amounts?.sgst ?? '', l.amounts?.cess ?? '', l.amounts?.tax ?? '', l.note]),
    rowTones: proof.lines.map((l) => l.tone),
    rowKinds: proof.lines.map((l) => l.kind),
    toneColumn: 0,
    columnWidths: [52, 10, 14, 14, 14, 11, 15, 60],
    notes: [
      'Each proof starts at a statement\'s own total, takes away or adds every category of document by name, and ends at the figure the report gives, summed independently from the documents judged; the difference must be nil in every head and in the document count.',
      'Documents: a negative count is documents taken away. Figure differences change amounts, not the count.',
    ],
  };

  // ── Sources: each statement's months, when pulled, what was read ──
  const sourcesSheet: ReportSheet = {
    name: 'Sources and pulls',
    title: 'Sources and last pulls',
    headers: ['Month', 'GSTR-2A', '2A Pulled On', '2A Documents', '2A Total Tax', 'GSTR-2B', '2B Pulled On', '2B Documents', '2B Total Tax', '2B ITC Read', '2B ITC per 2B Summary', 'Read less Summary'],
    rows: src.months,
    rowKinds: kinds(src.months.length - 1, true),
    rowTones: [...src.months.slice(0, -1).map((r): RowTone | null => (/Summary only/.test(String(r[5])) || (typeof r[11] === 'number' && Math.abs(r[11]) > 1) ? 'bad'
      : /Not pulled(?! \(after)|failed|empty/.test(`${r[1]} ${r[5]}`) ? 'warn' : null)), null],
    toneColumn: 0,
    columnWidths: [22, 16, 20, 10, 14, 20, 20, 10, 14, 14, 14, 13],
    notes: [
      `GSTR-2A: last pulled ${src.last['2A']}.`,
      `GSTR-2B: last pulled ${src.last['2B']}.`,
      `GSTR-8A: ${src.last['8A']}.`,
      `GSTR-9 (Table 8A as the portal computed it): ${src.last['GSTR-9']}.`,
      'Documents and tax per month are the documents dated in the year read from that statement, each once (an amendment or a later copy counts in the month that last reported it).',
      "2B ITC read is every document the month's 2B lists with ITC available (any year, credit notes negative); 2B ITC per 2B Summary is the 2B's own ITC-available summary (Part A less Part B). A difference means the 2B's documents were not all read: Pull that month again.",
      ...summaryNotes,
    ],
  };

  // ── By supplier ──
  const sup = new Map<string, { ctin: string; name: string; rows: ThreeRow[] }>();
  for (const r of rows) {
    const d = (r.b ?? r.e ?? r.a) as RecoDoc;
    const k = d.ctin || `~${d.supplierName ?? ''}`;
    const g = sup.get(k) ?? { ctin: d.ctin, name: d.supplierName ?? '', rows: [] };
    if (!g.name && d.supplierName) g.name = d.supplierName;
    g.rows.push(r);
    sup.set(k, g);
  }
  const supList = [...sup.values()].map((g) => ({
    ...g,
    a: sum(g.rows, (r) => amountsOf(r.a).tax), b: sum(g.rows, (r) => amountsOf(r.b).tax), e: sum(g.rows, (r) => amountsOf(r.e).tax),
    f: sum(g.rows, (r) => r.final.tax),
    pending: sum(g.rows.filter((r) => r.verdict === 'to_confirm'), (r) => r.basis.tax),
    na: sum(g.rows.filter((r) => ['rejected', 'itc_na', 'time_barred', 'not_in_2b', 'not_filed'].includes(r.verdict)), (r) => r.basis.tax),
  })).sort((x, y) => Math.abs(y.a - y.f) + Math.abs(y.e - y.f) - (Math.abs(x.a - x.f) + Math.abs(x.e - x.f)) || x.name.localeCompare(y.name));
  const supRows: (string | number)[][] = supList.map((g) => [g.ctin, g.name || (g.ctin ? '' : 'Imports (no GSTIN)'), g.rows.length, g.a, g.b, g.e, g.f, g.pending, g.na]);
  const supTotal: (string | number)[] = ['', 'TOTAL'];
  for (let c = 2; c < 9; c++) supTotal.push(sumCol(supRows, c));
  const supplierSheet: ReportSheet = {
    name: 'By supplier',
    title: 'By supplier',
    headers: ['Supplier GSTIN', 'Supplier Name', 'Documents', '2A Total Tax', '2B Total Tax', '8A Total Tax', 'Final ITC', 'To Confirm', 'Not Available'],
    rows: [...supRows, supTotal],
    rowKinds: kinds(supRows.length, true),
    toneColumn: -1,
    freezeColumns: 2,
    columnWidths: [17, 32, 10, 14, 14, 14, 14, 13, 13],
  };

  const flagged = rows.filter((r) => r.notes.length || r.confirmed === false);
  const notesSheet: ReportSheet = {
    name: 'Notes and evidence',
    title: 'Notes and evidence',
    pdf: false,
    headers: ['Supplier GSTIN', 'Supplier Name', 'Doc No.', 'Status', 'Reason', 'Final ITC', 'Evidence', 'Also note'],
    rows: flagged.map((r) => {
      const d = (r.b ?? r.e ?? r.a) as RecoDoc;
      return [d.ctin, d.supplierName ?? '', d.number, THREE_STATUS_LABEL[r.status], r.reason, VERDICTS[r.verdict].label, r.evidence, r.notes.join('; ')];
    }),
    rowTones: flagged.map((r) => VERDICTS[r.verdict].tone),
    rowKinds: kinds(flagged.length, false),
    toneColumn: 5,
    freezeColumns: 3,
    columnWidths: [17, 28, 14, 22, 44, 24, 30, 40],
  };

  const common = `Client: ${name}   |   GSTIN: ${gstin}`;
  return {
    title: 'GSTR-8A vs GSTR-2A vs GSTR-2B Reconciliation',
    subtitle: [common, `FY ${st.fy}`, `8A: ${st.eightA.origin === 'portal' ? 'portal file' : `rebuilt from ${st.eightA.basis}`}`, `Proof: ${proof.ties ? 'ties' : 'does not tie'}`].join('   |   '),
    meta,
    kpis,
    headers,
    headerLabels,
    columnGroups,
    rows: [...body, total],
    rowTones: [...rows.map((r) => VERDICTS[r.verdict].tone), null],
    rowKinds: kinds(rows.length, true),
    toneColumn: headers.indexOf('Final ITC'),
    freezeColumns: 4,
    sheetName: 'Documents',
    fileNameBase: `GSTR8A_vs_2A_vs_2B_${fileSafe(name)}_FY_${st.fy}`,
    columnWidths: [5, 9, 17, 26, 12, 16, 10, 8, 13, 12, 10, 13, 12, 9, 11, 13, 12, 12, 20, 40, 22, 11, 11, 11, 9, 12, 36, 26, 30],
    // Supplier, number, date, the three taxes, status, reason, judgment and its ITC: a landscape page.
    pdfColumns: [3, 5, 6, 9, 12, 16, 18, 19, 20, 25],
    summary: {
      title: 'Summary by reason',
      headers: ['Status', 'Reason', 'Final ITC', 'Documents', '2A Total Tax', '2B Total Tax', '8A Total Tax', 'Final Total ITC', 'What to do'],
      rows: sRows,
      rowTones: [...glist.map((g) => VERDICTS[g.verdict].tone), null],
      rowKinds: kinds(glist.length, true),
      toneColumn: 2,
      columnWidths: [20, 40, 22, 9, 13, 13, 13, 13, 36],
      notes: [
        proof.ties ? `Proof: every walk ties (${proof.checks.length} walks, nil difference in every head and in the document count): see the Proof sheet.` : `Proof: ${failed.map((x) => x.label).join('; ')} does not tie: see the Proof sheet.`,
        ...res.notes,
      ],
    },
    extraSheets: [judgementSheet, proofSheet, sourcesSheet, supplierSheet, notesSheet],
  };
}

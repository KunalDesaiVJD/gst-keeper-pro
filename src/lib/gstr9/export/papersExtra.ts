// What the Annual Return workspace shows beyond the MASTER_PMS sheets (Kunal, 31 Dec 2026: "the export should cover the
// entire workings and nothing to be left"). papers.ts keeps each sheet's own layout, row ids and links; this file adds
// what a step's sub-tabs, notes and statuses say under it (supplement, called by paper()), and the papers for screens
// that have no sheet of their own: A4, A5, B7, B8, B9, B10, B11, B12, C1A, D1A, D2B and F2.
// Rules: a figure is read from the working (docs / Workings) or from PaperExtras, never worked again here; nothing calls
// the AI; what AI or a rule worded is labelled so and never printed as a GSTR-9C remark; a part that could not be read
// is said so on its paper. docs/GSTR9_9C_WORKINGS.md §65.

import { PAPER_STATUS_WORDS, PAPER_TYPES, paperCaution, paperGaps, papersLine } from '../papers/papers';
import { grouped, RESULT_WORDS, type PullCell } from '../annualPull';
import { SOURCE_WORDS, standing, STATE_WORDS, valueWords } from '../lastYear';
import { booksForPaper, booksPoints, STATUS_WORDS } from '../books/books';
import { lastYearNotIn6A1, lastYearNotIn6A1Text, t8LapsedNote } from '../table8Lapsed';
import { relevantFindings } from '../bridgeRelevance';
import {
  ALL_HEADS, HEAD_LABEL, MONTH_FULL, MONTH_SHORT, PaperBuilder, SECTION_TITLE, T5_LABEL, fmtHeads, int, muted, nz, paper, rate, round2,
  readyWords, stepName, taxCells, totalOf, type Ctx, type Head, type Spec, type TableBuilder,
} from './papers';
import { fmtDate, fmtDateTime, type Cell, type WorkingPaper, type WpBlock, type WpCell } from './model';
import { EXPENSE_HEAD_LABEL, OUTWARD_CATEGORY_LABEL, NON_TAX_NATURE_LABEL, signoffBlockers, untiedReason, type StepKey, type Workings } from '../engine';
import { CREDIT_USE_LABEL, R42_CLASS_LABEL } from '../rule42';
import { USE_CLASS_LABEL } from '../rule43';
import { CARPET_SOURCE_LABEL, carpetPct } from '../builderCarpet';
import { ITC_ROUTE_LABEL } from '../capitalGoods';
import { KIND_LABEL, TREATMENT_LABEL } from '../writeOffItc';
import { SHEET_LABEL, describePlace } from '../audit';
import { hsnCheck, hsnTaxNote } from '../hsnCheck';
import { hsnEdited } from '../portalHsn';
import { itcPlain } from '../itcPlain';
import { submittedItcRemarks } from '../itcRemarkAnswers';
import { changesSinceSignoff } from '../signoffFlow';
import { buildGstr9cPortalJson } from '../gstr9cJson';
import { partVGap } from '../c9Additional';
import { LEVEL_LABEL, rs } from '../help';
import { zeroRateRows } from '../zeroRate';
import { misnamedNonGst, MISNAMED_WHY, rowMessages, type RowMessage } from '../rightRows';
import { T15_COLS, type T15Cell, type T15Key } from '../t15Portal';
import { FY_MONTHS, R42_CLASS_DEFAULT, type DocKey, type MonthKey, type Tax, type ValTax } from '../types';
import type { InterestLine } from '../interest50';
import { interestPeriods, ledgerBook, ledgerMonthName, ledgerStateWords, type LedgerMonth } from '../ledgerMonths';

// ─── Layout: a table of its own columns on a paper whose column widths are already set ──────────────

/** Logical columns laid over the paper's own Excel columns (spans); columns the paper does not have are added at its right. */
class Grid {
  private spans: number[] = [];
  constructor(s: Spec, p: PaperBuilder, cols: Array<[string, number]>, opts: { keyCols?: number; plain?: boolean } = {}) {
    let at = 0;
    cols.forEach(([, want]) => {
      let have = 0;
      let n = 0;
      while (have < want * 0.85) {
        if (at >= s.widths.length) s.widths.push(want - have);
        have += s.widths[at];
        at += 1;
        n += 1;
      }
      this.spans.push(n);
    });
    this.t = p.table(opts.plain ? [] : [this.fit(cols.map(([h]) => h), true)], { keyCols: opts.keyCols ?? 1, plain: opts.plain });
  }
  readonly t: TableBuilder;
  private fit(cells: Cell[], head = false): Cell[] {
    return this.spans.map((span, i): Cell => {
      const c = cells[i];
      const cell: WpCell = typeof c === 'object' && c !== null ? { ...(c as WpCell) } : { v: c as WpCell['v'] };
      if (span > 1) cell.span = span;
      if (head) cell.align ??= 'center';
      return cell;
    });
  }
  data(...c: Cell[]): this { this.t.data(...this.fit(c)); return this; }
  sub(...c: Cell[]): this { this.t.sub(...this.fit(c)); return this; }
  total(...c: Cell[]): this { this.t.total(...this.fit(c)); return this; }
  band(text: string): this { this.t.band(text); return this; }
}

const taxCols = (heads: Head[]): Array<[string, number]> => heads.map((h) => [HEAD_LABEL[h], 15]);
const valCols = (heads: Head[]): Array<[string, number]> => [['TAXABLE VALUE', 17], ...taxCols(heads)];
const vals = (v: ValTax, heads: Head[]): number[] => [v.t, ...taxCells(v, heads)];
const minus = (a: ValTax, b: ValTax): ValTax => ({ t: a.t - b.t, i: a.i - b.i, c: a.c - b.c, s: a.s - b.s, x: a.x - b.x });
const less = (a: Tax, b: Tax): Tax => ({ i: a.i - b.i, c: a.c - b.c, s: a.s - b.s, x: a.x - b.x });
const rowSays = (w: Workings, step: RowMessage['step']): string[] => rowMessages(w.itc.rows).filter((m) => m.step === step).map((m) => m.text);
const zeroV = (): ValTax => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const nzv = (v: ValTax): boolean => nz(v) || Math.abs(v.t) >= 0.005;
const yes = (b: boolean): string => (b ? 'Yes' : 'No');
const fy = (c: Ctx): string => c.meta.financialYear;
const day = (v: string | null | undefined): string => (v ? fmtDate(v) : '');
const monthsText = (ms: MonthKey[]): string => ms.map((m) => MONTH_SHORT[m]).join(', ');
const partOf = (v: Partial<ValTax> | null | undefined): ValTax => ({ ...zeroV(), ...(v ?? {}) });
/** A TaxIn typed on the working (SGST left blank follows CGST). */
const tin = (v: { i: number; c: number; s: number | null; x: number } | null | undefined): Tax => ({ i: v?.i ?? 0, c: v?.c ?? 0, s: v?.s ?? v?.c ?? 0, x: v?.x ?? 0 });

/** Label and amount per head, nothing printed when no line says anything. */
function taxTable(s: Spec, p: PaperBuilder, heads: Head[], title: string, rows: Array<[string, Tax | null | undefined, string?]>, head = 'PARTICULARS'): void {
  const shown = rows.filter((r): r is [string, Tax, string?] => !!r[1]);
  if (!shown.length) return;
  p.h2(title);
  const why = shown.some((r) => r[2]);
  const g = new Grid(s, p, [[head, 46], ...taxCols(heads), ...(why ? [['NOTE', 46] as [string, number]] : [])]);
  shown.forEach(([l, v, n]) => g.data(l, ...taxCells(v, heads), ...(why ? [n ?? ''] : [])));
}

/** Points said on screen (warnings, checks), one a row, so a long one wraps. */
function points(s: Spec, p: PaperBuilder, title: string, texts: Array<string | null | undefined | false>): void {
  const said = texts.filter((t): t is string => !!t && !!t.trim());
  if (!said.length) return;
  p.h2(title);
  const g = new Grid(s, p, [['SR', 6], ['POINT', 120]]);
  said.forEach((t, i) => g.data(int(i + 1), t));
}

function facts(s: Spec, p: PaperBuilder, title: string, rows: Array<[string, Cell] | null | false | undefined>): void {
  const shown = rows.filter((r): r is [string, Cell] => !!r);
  if (!shown.length) return;
  p.h2(title);
  const g = new Grid(s, p, [['PARTICULARS', 50], ['DETAIL', 70]]);
  // Words and counts: left, as text.
  shown.forEach(([k, v]) => { const x = v !== null && typeof v === 'object' ? v.v : v; g.data(k, typeof x === 'number' ? String(x) : v); });
}

function interestLines(s: Spec, p: PaperBuilder, heads: Head[], title: string, lines: InterestLine[]): void {
  if (!lines.length) return;
  p.h2(title);
  const g = new Grid(s, p, [['INTEREST RUNS ON', 44], ['AMOUNT', 16], ['FROM', 13], ['FROM (WHAT)', 26], ['TO', 13], ['DAYS', 8], ['RATE', 8], ['INTEREST', 16]]);
  const sum = (t: Tax) => heads.reduce((a, h) => a + t[h], 0);
  lines.forEach((l) => (l.less ? g.data(l.label, null, day(l.from), null, null, null, null, sum(l.interest)) : g.data(
    `${l.label}${l.notUtilised ? ' (credit not utilised, rule 88B(3))' : l.typed ? ' (interest typed over)' : ''}`,
    sum(l.base), day(l.from), l.fromNote, day(l.to), int(l.days), `${(l.rate * 100).toFixed(0)}%`, sum(l.interest),
  )));
  g.total('TOTAL', null, null, null, null, null, null, lines.reduce((a, l) => a + sum(l.interest), 0));
}

const NO_ITC = 'No-ITC builder: input tax credit is nil after reversal on both sides, and RCM is read as carrying no ITC.';

// ─── What each paper gains ──────────────────────────────────────────────────────────────────────────

type Sup = (s: Spec, p: PaperBuilder, c: Ctx) => void;

const SUPPLEMENT: Record<string, Sup> = {
  A3(s, p, c) {
    // Before the signature lines, which close the paper.
    const at = p.blocks.findIndex((b) => b.type === 'heading' && b.text === 'Signatures');
    const tail: WpBlock[] = at >= 0 ? p.blocks.splice(at) : [];
    const { w } = c;
    const sub = c.docs.selfcheck?.submitted;
    if (!c.forClient) {
      const S = c.signoff;
      const since = changesSinceSignoff(S);
      facts(s, p, 'Where the sign-off stands', [
        S.review && ['Review in progress', `${S.review.by.name} since ${fmtDateTime(S.review.at)} (${S.review.step === 'lock' ? 'final review' : 'verification'})`],
        S.returned && ['Returned for changes', `To ${S.returned.person?.name ?? S.returned.to} by ${S.returned.by} on ${fmtDateTime(S.returned.at)}${S.returned.note ? `: ${S.returned.note}` : ''}`],
        since > 0 && ['Figures changed since the last sign-off', int(since)],
        !!c.x.signedEdits && ['Changed after the sign-off, by duty', c.x.signedEdits],
        sub && ['Self-validation submitted', `${fmtDateTime(sub.at)}${sub.by ? ` by ${sub.by}` : ''}; ${sub.open} open difference(s) then, ${sub.jsonErrors} GSTR-9C JSON error(s)${sub.hsn ? `; HSN check ${sub.hsn.ok ? 'met' : 'not met'} (expected ${INR(sub.hsn.expected)})` : ''}${sub.writeoffOpen ? `; ${sub.writeoffOpen} write-off(s) undecided` : ''}`],
      ]);
    }
    const stops = signoffBlockers(w);
    if (stops.length) {
      p.h2(w.ctx.no9c ? 'What holds Verify and Lock' : 'ITC lines that hold Mark prepared, Verify and Lock');
      const g = new Grid(s, p, [['LINE', 50], ['WHAT IS NEEDED', 70]]);
      stops.forEach((d) => g.data(d.label, untiedReason(d)));
    }
    const kept = submittedItcRemarks(c.docs);
    if (kept?.wrong.length && !c.forClient) {
      p.h2('ITC remarks kept with a reason at Mark prepared');
      const g = new Grid(s, p, [['LINE', 30], ['REMARK', 50], ['WHY IT WAS QUESTIONED (app / AI)', 50], ['THE PREPARER’S REASON', 50]]);
      kept.wrong.forEach((r) => g.data(r.label, r.remark, r.why, r.answer));
    }
    const answers = Object.entries(c.docs.selfcheck?.remarkAnswers ?? {});
    if (answers.length && !kept?.wrong.length && !c.forClient) {
      p.h2('ITC remarks kept with a reason');
      const g = new Grid(s, p, [['LINE', 40], ['THE PREPARER’S REASON', 60], ['GIVEN', 24]]);
      answers.forEach(([k, a]) => g.data(w.diffs.find((d) => d.key === k)?.label ?? k, a.note, `${a.by ?? ''} ${fmtDateTime(a.at)}`.trim()));
    }
    p.blocks.push(...tail);
  },

  B1(s, p, c) {
    const { docs, w } = c;
    points(s, p, 'Rows to look at', docs.sales.partA.filter((r) => w.sales.rows[r.id]?.rateMismatch)
      .map((r) => `${r.ledger}: the tax does not agree with the rate typed (${r.rate ?? '—'}%); the tax works out to ${w.sales.rows[r.id]?.impliedRate?.toFixed(2) ?? '—'}%.`));
    points(s, p, 'Sales at 0% in Part A, not counted as exempt in Table 5 or Rule 42', zeroRateRows(docs.sales)
      .map((r) => `${r.ledger || 'A ledger with no name'}: ${rs(r.taxable)} with no tax. To be moved to Part B under its nature.`));
    points(s, p, 'Export or SEZ ledgers under Non-GST (5F)', misnamedNonGst(docs.sales).map((r) => `${r.ledger}: ${rs(r.amount)}. ${MISNAMED_WHY}`));
    const back = docs.sales.partA.filter((r) => w.sales.rows[r.id]?.isReturn);
    if (back.length) {
      p.h2('Returns and credit notes: the supply they reduce');
      const g = new Grid(s, p, [['LEDGER', 48], ['CATEGORY', 40], ['TAXABLE VALUE', 18]]);
      back.forEach((r) => g.data(r.ledger, OUTWARD_CATEGORY_LABEL[r.category], r.taxable));
    }
    if (docs.sales.partB.length && c.w.r42.applies) {
      p.h2('Rule 42: how each Part B ledger counts in E and F');
      const g = new Grid(s, p, [['LEDGER', 48], ['NATURE', 26], ['RULE 42 CLASS', 40], ['VALUE TAKEN', 18]]);
      docs.sales.partB.forEach((r) => g.data(r.ledger, NON_TAX_NATURE_LABEL[r.nature], `${R42_CLASS_LABEL[r.r42 ?? R42_CLASS_DEFAULT[r.nature]] ?? ''}${r.r42 ? '' : ' (default)'}`, r.r42Value ?? r.amount));
    }
  },

  B2(s, p, c) {
    const { docs, w } = c;
    points(s, p, 'GSTR-9 Table 6E, import of goods', rowSays(w, 'purchases'));
    points(s, p, 'Rows to look at', docs.purchases.rows.filter((r) => w.purchases.rows[r.id]?.rateMismatch)
      .map((r) => `${r.ledger} (${SECTION_TITLE[r.section][1]}): the tax does not agree with the rate typed (${r.rate ?? '—'}%); it works out to ${w.purchases.rows[r.id]?.impliedRate?.toFixed(2) ?? '—'}%.`));
    if (docs.purchases.rows.length) {
      p.h2('GSTR-9C Table 14 head and Rule 42 use of each ledger');
      const g = new Grid(s, p, [['LEDGER', 48], ['SECTION', 26], ['GSTR-9C HEAD', 42], ['RULE 42 USE', 24]]);
      docs.purchases.rows.forEach((r) => g.data(r.ledger, SECTION_TITLE[r.section][1], `${EXPENSE_HEAD_LABEL[w.purchases.rows[r.id]?.head]}${r.head === null ? ' (default)' : ''}`, `${CREDIT_USE_LABEL[r.use ?? 'common']}${r.use ? '' : ' (default)'}`));
    }
    if (w.ctx.noItcBuilder) p.note(NO_ITC);
  },

  B3(s, p, c) {
    monthsNote(s, p, c, 'out');
    rateWise(s, p, c, 'out');
  },

  B4(s, p, c) {
    const { w, docs, heads } = c;
    monthsNote(s, p, c, 'itc');
    rateWise(s, p, c, 'in');
    const D = w.dti;
    // Table 6A of GSTR-9 is 4(A) gross; "As per 3B" here is net of 4(B)(1) and 4(B)(2) and without RCM.
    const sum = (f: (m: MonthKey) => Tax): Tax => FY_MONTHS.reduce((a, m) => { const t = f(m); return { i: a.i + t.i, c: a.c + t.c, s: a.s + t.s, x: a.x + t.x }; }, zeroV() as Tax);
    const M = docs.portal.months;
    const ex = sum((m) => M[m].itcExclRcm);
    const b1 = sum((m) => M[m].itc4b1);
    const b2 = sum((m) => M[m].itc4b2);
    const rc = sum((m) => M[m].rcm);
    const total = sum((m) => M[m].itc4aTotal);
    if (nz(b1) || nz(b2) || nz(rc)) {
      taxTable(s, p, heads, 'Bridge: “As per 3B” to GSTR-3B Table 4(A) (GSTR-9 6A)', [
        ['ITC as per 3B in this paper (net of 4(B), without RCM)', ex], ['Add: 4(B)(1) reversals', b1], ['Add: 4(B)(2) reversals', b2], ['Add: RCM', rc], ['4(A) as filed', total],
        ['Reclaimed in the year, 4(D)(1), inside 4(A)(5)', nz(sum((m) => M[m].itc4dReclaim ?? zeroV())) ? sum((m) => M[m].itc4dReclaim ?? zeroV()) : null],
      ]);
    }
    points(s, p, 'GSTR-9 Table 6H, ITC reclaimed', rowSays(w, 'duties'));
    if (nz(D.reversals) || nz(D.reclaims)) taxTable(s, p, heads, 'Suspended ITC of the year', [...(w.itc.rows.on && nz(D.totals.sr180) ? [['Reversed, other than 180 days (Table 7H)', D.totals.sr], ['Reversed, supplier unpaid for 180 days (Table 7A)', D.totals.sr180]] as Array<[string, Tax]> : []), ['Reversed', D.reversals], ['Reclaimed', D.reclaims], ['Net', D.suspendedNet]]);
    if (nz(D.lye) || nz(D.lastYearOff)) taxTable(s, p, heads, 'Last year’s ITC', [[heads.some((h) => D.lye[h] < -0.004) ? 'Last year effect (a minus is excess ITC given back this year)' : 'Taken in this year’s books / 3B (last year effect)', D.lye], ['Taken off the 3B on the year’s row', D.lastYearOff]]);
    if (D.carpetOn) taxTable(s, p, heads, 'Residential area (carpet) in this comparison', [['Reversal compared before last year and RCM', D.carpetGross], ['Of it on last year’s ITC', D.carpetLye], ['Of it on RCM', D.carpetRcm]]);
    carpetDetail(s, p, c);
    const why = c.just('dti.lye');
    if (why) facts(s, p, 'Last year effect: reason', [['Reason', why]]);
    if (w.ctx.noItcBuilder) p.note(NO_ITC);
  },

  B5(s, p, c) {
    const { w, docs, heads } = c;
    monthsNote(s, p, c, 'rcm');
    const R = w.rcm;
    if (R.partASource === 'none') p.note('RCM as per portal is not fetched: Part A is nil because it was never read.');
    points(s, p, 'GSTR-9 Tables 6C, 6D and 6F', rowSays(w, 'rcm'));
    p.h2('Where RCM goes in the returns');
    const g = new Grid(s, p, [['PARTICULARS', 52], ...valCols(heads)]);
    g.data('GSTR-9 Table 4G, tax payable on reverse charge', ...vals(w.g9.t4.G, heads));
    (Object.keys(R.byItcTable) as Array<keyof typeof R.byItcTable>).filter((k) => nzv(R.byItcTable[k]))
      .forEach((k) => g.data(k === 'none' ? 'No ITC' : `GSTR-9 Table ${k}`, ...vals(R.byItcTable[k], heads)));
    g.data('RCM with ITC, as paid through GSTR-3B', ...vals(R.eligible, heads));
    if (nzv(R.unpaidItc)) g.data('Books RCM not paid in the year: payable, ITC only on payment', ...vals(R.unpaidItc, heads));
    if (nzv(R.blocked)) g.data('RCM carrying no ITC', ...vals(R.blocked, heads));
    if (nzv(R.prevDrc03)) g.data('Last year’s RCM paid by DRC-03 (no ITC)', ...vals(R.prevDrc03, heads));
    if (nzv(R.notFetched)) g.data('Books RCM of months not fetched', ...vals(R.notFetched, heads));
    taxTable(s, p, heads, 'RCM payable', [['Annexure-3, RCM to pay', w.ann3.rcmToPay], ['Suggested by the working', w.ann3.rcmToPaySuggested], ['Books above portal', R.unpaid.gap], ['Of it set off across months', R.unpaid.offset], ['Not placed on an expense', R.unpaid.left]].filter((r) => nz(r[1] as Tax)) as Array<[string, Tax]>);
    if (R.unpaid.missing.length) p.note(`Months whose GSTR-3B RCM is not fetched: ${monthsText(R.unpaid.missing)}.`);
    if (docs.rcm.categories.length) {
      p.h2('RCM expenses');
      const t = new Grid(s, p, [['EXPENSE', 40], ['RATE', 8], ['ITC TABLE', 22], ['RULE 42 USE', 18], ['PAID FOR', 26], ...valCols(heads), ['NOT PAID (TYPED)', 16]]);
      docs.rcm.categories.forEach((k) => t.data(
        k.name, rate(k.rate), k.itcTable === 'none' ? 'No ITC' : `${k.itcTable} ${{ ip: 'inputs', cg: 'capital goods', is: 'input services' }[k.itcType ?? 'is']}`, CREDIT_USE_LABEL[k.use ?? 'common'],
        k.paidFor === 'prev_3b' ? 'Last year’s, paid in this year’s 3B' : k.paidFor === 'prev_drc03' ? 'Last year’s, paid by DRC-03' : 'This year', ...vals(R.categories[k.id]?.total ?? zeroV(), heads), k.unpaidTax ?? null,
      ));
    }
    const carried = c.x.rcmCarried;
    if (carried?.length) {
      p.h2('Last year’s RCM whose ITC waited for payment');
      const t = new Grid(s, p, [['EXPENSE', 40], ['RATE', 8], ...valCols(heads), ['BROUGHT IN', 14]]);
      carried.forEach((k) => t.data(k.name, rate(k.rate), ...vals(k.unpaid, heads), yes(docs.rcm.categories.some((r) => r.prevId === k.id))));
    } else if (carried === undefined) p.note('Last year’s RCM waiting for payment was not read for this file.');
    if (w.ctx.noItcBuilder) p.note(NO_ITC);
  },

  B6(s, p, c) {
    const { docs, w, heads } = c;
    const P = docs.portal;
    const t = FY_MONTHS.filter((m) => P.months[m].turnover);
    if (t.length) {
      p.h2('GSTR-3B Table 3.1: values');
      const g = new Grid(s, p, [['MONTH', 16], ['3.1(a) TAXABLE', 18], ['3.1(b) ZERO RATED', 18], ['3.1(c) NIL / EXEMPT', 18], ['3.1(e) NON-GST', 18]]);
      t.forEach((m) => { const v = P.months[m].turnover!; g.data(MONTH_FULL[m], v.taxable, v.zero, v.nilExempt, v.nonGst); });
      const sum = (k: 'taxable' | 'zero' | 'nilExempt' | 'nonGst') => t.reduce((a, m) => a + P.months[m].turnover![k], 0);
      g.total('TOTAL', sum('taxable'), sum('zero'), sum('nilExempt'), sum('nonGst'));
    }
    facts(s, p, 'State of the pulled figures', [
      ['Table 6A comes from', w.g9.t6ASource === 'gstr9' ? 'The system-computed GSTR-9' : w.g9.t6ASource === 'monthly_3b' ? 'The year’s GSTR-3Bs' : 'Not fetched'],
      P.gstr9Meta.t8aNotComputed && ['Table 8A', 'The portal has not computed Table 8A for this client: nil here means not computed.'],
      w.outsidePeriod.length > 0 && ['Months outside the registration', monthsText(w.outsidePeriod)],
      ['Months with no figures', monthsText(w.activeMonths.filter((m) => !w.monthsPresent[m].any)) || 'None'],
    ]);
    const held = c.x.onRecord;
    if (held) {
      p.h2('GSTR-3Bs held from the portal now');
      const g = new Grid(s, p, [['PERIOD', 16], ['STATUS', 16], ['ARN', 24], ['FILED ON', 16], ['PULLED', 22]]);
      held.forEach((r) => g.data(r.period, r.status ?? '', r.arn ?? '', day(r.filedDate), r.updatedAt ? fmtDateTime(r.updatedAt) : ''));
      if (!held.length) g.data(muted('None held'));
    } else p.note('The list of GSTR-3Bs held from the portal was not read for this file.');
    const over = Object.entries(P.system ?? {});
    if (over.length) {
      p.h2('Portal figures typed over on this step');
      const g = new Grid(s, p, [['FIGURE', 70], ['AS PER PORTAL', 18], ['USED IN THE WORKING', 18], ['DIFFERENCE', 18]]);
      over.forEach(([path, was]) => {
        const now = pick(P, path.split('.'));
        const n = typeof now === 'number' ? now : 0;
        g.data(describePlace({ docKey: 'portal', path: path.split('.'), rowLabel: null }), was, n, n - was);
      });
    }
  },

  C2(s, p, c) {
    const { w, docs, heads } = c;
    const v = itcPlain(w);
    p.h2('In plain words');
    const g = new Grid(s, p, [['PARTICULARS', 66], ...taxCols(heads)]);
    ([['The figures', v.figures], ['The difference', v.difference], ['What happens to it', v.outcome]] as const).forEach(([title, rows]) => {
      if (!rows.length) return;
      g.band(title.toUpperCase());
      rows.forEach((r) => (r.kind === 'total' ? g.total(r.label, ...taxCells(r.value, heads)) : r.kind === 'sub' ? g.sub(r.label, ...taxCells(r.value, heads)) : g.data(r.label, ...taxCells(r.value, heads))));
    });
    points(s, p, 'What the difference comes to', v.words);
    points(s, p, 'What is left to do', v.todo.map((x) => `${x.tone === 'stop' ? 'Before Mark prepared: ' : ''}${x.text}`));
    const T6 = w.g9.t6;
    const minus6A1 = heads.some((h) => T6.A1[h] < -0.004);
    taxTable(s, p, heads, 'GSTR-9 Table 6: how the ITC availed is made up', ([
      ['6A  Total ITC availed through GSTR-3B', T6.A], [minus6A1 ? '6A1  ITC of the preceding FY availed (a minus is excess ITC given back this year)' : '6A1  ITC of the preceding FY availed this year', T6.A1], ['6A2  Net ITC of this year', T6.A2],
      ['6B  Inputs', T6.B_ip], ['6B  Capital goods', T6.B_cg], ['6B  Input services', T6.B_is],
      ['6C  RCM from unregistered, inputs', T6.C_ip], ['6C  RCM from unregistered, capital goods', T6.C_cg], ['6C  RCM from unregistered, input services', T6.C_is],
      ['6D  RCM from registered, inputs', T6.D_ip], ['6D  RCM from registered, capital goods', T6.D_cg], ['6D  RCM from registered, input services', T6.D_is],
      ['6E  Import of goods, inputs', T6.E_ip], ['6E  Import of goods, capital goods', T6.E_cg], ['6F  Import of services', T6.F], ['6G  ISD', T6.G], ['6H  Reclaimed', T6.H],
      ['6I  Sub-total', T6.I], ['6J  Difference (6I less 6A2)', T6.J], ['6K  TRAN-1', T6.K], ['6L  TRAN-2', T6.L], ['6M  Any other ITC', T6.M], ['6N  Sub-total', T6.N], ['6O  Total ITC availed', T6.O],
    ] as Array<[string, Tax]>).filter(([l, t]) => nz(t) || /^6[AIJNO] /.test(l)));
    const h = w.g9.t7H.filter((r) => nz(r.tax));
    if (h.length) taxTable(s, p, heads, 'Table 7H: the reversals in it', h.map((r) => [r.description, r.tax, r.computed ? 'Worked by the app' : 'Typed']));
    const I = w.itc;
    taxTable(s, p, heads, 'Table 12 and Table 13', ([
      ['Table 12, ITC of the year reversed in the next FY’s GSTR-3B', w.g9.t12, w.g9.t12Source === 'override' ? 'Typed' : w.g9.t12Source === 'computed' ? 'Worked by the app' : 'Not typed'],
      ['Table 13, ITC of the year availed in the next FY', w.g9.t13, 'Typed'], ['Suggested for Table 12', I.t12Suggested], ['Suggested for Table 13', I.t13Suggested],
      ['Books difference left', I.residual], ['Gap not reversed in Table 12: Payables', I.gapNotReversed],
    ] as Array<[string, Tax, string?]>).filter(([l, t]) => nz(t) || /^Table/.test(l)));
    taxTable(s, p, heads, 'Table 8: what is behind 8C and 8G', ([
      ['8C typed', docs.gstr9.t8C ? w.g9.t8.C : null], ['8C as the working makes it, Table 13 less import of goods', w.g9.t8CDefault], ['8H1, import of goods in Table 13', nz(w.g9.t8.H1) ? w.g9.t8.H1 : null],
      ['Table 13 confirmed as holding no import of goods', docs.gstr9.t8NoImport ? { i: docs.gstr9.t8NoImport.i, c: 0, s: 0, x: docs.gstr9.t8NoImport.x } : null], ['8G as the working makes it', w.g9.t8GDefault], ['8D not yet split into 8E and 8F', nz(w.g9.t8Unsplit) ? w.g9.t8Unsplit : null],
      ['ITC that lapsed, on ITC reco', w.g9.t8Lapsed?.lapsed ?? null], [`Of it in 8${w.g9.t8Lapsed?.row ?? 'E'}, as far as 8D holds it`, w.g9.t8Lapsed?.inTable ?? null],
    ] as Array<[string, Tax | null]>));
    (['E', 'F'] as const).forEach((row) => { const said = t8LapsedNote(w, row); if (said) p.note(`8${row}: ${said}`); });
    const lastYear = lastYearNotIn6A1(w);
    if (lastYear) p.note(lastYearNotIn6A1Text(lastYear));
    if (docs.portal.gstr9Meta.t8aNotComputed) p.note('8A is nil because the portal has not computed it for this client.');
    const F = c.x.itcFigures;
    if (F?.length) {
      p.h2('How each ITC figure is worked out');
      const g = new Grid(s, p, [['FIGURE', 66], ...taxCols(heads), ['HOW', 46]]);
      F.forEach((f) => {
        g.sub(f.title, ...taxCells(f.value, heads), f.says);
        f.parts.forEach((x) => g.data(`   ${x.label}`, ...heads.map((h) => (x.sign < 0 && x.value[h] ? -x.value[h] : x.value[h])), ''));
      });
    } else if (!F) p.note('How each ITC figure is worked out was not read for this file.');
    if (w.ctx.noItcBuilder) p.note(NO_ITC);
    if (c.x.itcCaseFailed) p.note('The ITC table prepared with the AI assistant (C2D) could not be read for this file: export again to include it.');
  },

  C2A(s, p, c) {
    const { w, heads, docs } = c;
    const R = w.r42;
    const moved = R.periods.filter((r) => nz(r.t1) || nz(r.t2) || nz(r.t3) || nz(r.t4) || nz(r.cg) || nz(r.reclaim) || nz(r.d2));
    if (moved.length) {
      p.h2('T1 to T4, D1 and D2, period by period');
      const g = new Grid(s, p, [['PERIOD', 16], ['PART', 34], ...taxCols(heads), ['BASIS', 24]]);
      moved.forEach((r) => ([
        ['T1 non-business', r.t1, r.typed.t1 ? 'Typed' : 'Tagged ledgers'], ['T2 exempt only', r.t2, r.typed.t2 ? 'Typed' : 'Tagged ledgers'],
        ['T3 blocked 17(5)', r.t3, r.t3Source === 'typed' ? 'Typed' : r.t3Source === '4b1' ? 'From 4(B)(1)' : 'Tagged ledgers'], ['T4 taxable only', r.t4, r.typed.t4 ? 'Typed' : 'Tagged ledgers'],
        ['Capital goods', r.cg, r.typed.cg ? 'Typed' : 'Tagged ledgers'], ['Reclaimed 4(D)(1)', r.reclaim, 'GSTR-3B'], ['D1 exempt share', r.d1, `Ratio: ${r.ratioSource}`], ['D2 non-business 5%', r.d2, ''],
      ] as Array<[string, Tax, string]>).filter((x) => nz(x[1])).forEach(([l, t, b], i) => g.data(i ? '' : r.label, l, ...taxCells(t, heads), b)));
    }
    const D = docs.gstr9.r42;
    if (D) {
      facts(s, p, 'Rule 42 / 43 settings', [
        ['Working', D.enabled ? 'On' : 'Off'], ['D2 (5% non-business)', D.d2 ? 'Applied' : `Not applied${D.d2Reason ? `: ${D.d2Reason}` : ''}`],
        ['True-up posted in the GSTR-3B of', R.postingPeriod], D.turnover !== undefined && ['Exempt turnover working', D.turnover ? 'On' : 'Off'], D.carpet !== undefined && ['Carpet area working', D.carpet ? 'On' : 'Off'],
        !!D.note?.trim() && ['Note', D.note],
        ...FY_MONTHS.filter((m) => (D.months[m] as { notUtilisedReason?: string })?.notUtilisedReason?.trim())
          .map((m): [string, string] => [`Credit not utilised, ${MONTH_FULL[m]}`, (D.months[m] as { notUtilisedReason?: string }).notUtilisedReason!]),
      ]);
    }
    const reg = new Map(w.cg.assets.map((a) => [a.id, a]));
    if (w.r43.assets.length) {
      p.h2('Rule 43: the capital goods read from the register');
      const g = new Grid(s, p, [['ASSET', 32], ['INVOICE', 20], ['USE', 26], ['ITC', 14], ...taxCols(heads), ['USE CHANGED', 26], ['NOTE', 40]]);
      w.r43.assets.forEach((a) => {
        const r = reg.get(a.id);
        g.data(a.description, `${r?.invoiceNo ?? ''} ${day(a.invoiceDate)}`.trim(), USE_CLASS_LABEL[a.useClass], r ? ITC_ROUTE_LABEL[r.itcRoute] : '', ...taxCells(r?.itc ?? a.tc, heads),
          (r?.useHistory ?? []).map((u) => `${day(u.fromDate)}: ${USE_CLASS_LABEL[u.useClass]}`).join('; '), [a.excluded, ...a.issues].filter(Boolean).join('; '));
      });
    }
    points(s, p, 'To check', [...R.warnings, ...w.r43.warnings]);
    carpetDetail(s, p, c);
  },

  C2C(s, p, c) {
    const S = c.w.writeOff;
    if (S.lines.length) {
      p.h2('Each write-off: basis and what the assistant read');
      const g = new Grid(s, p, [['LEDGER', 30], ['TAX BASIS', 30], ['PAYABLE', 16], ['INTEREST', 34], ['TO COMPLETE', 36], ['AI READING (kind, treatment)', 40], ['AI REASONING', 50]]);
      S.lines.forEach((l) => g.data(
        l.row.ledger, l.row.itc ? 'ITC typed' : `${l.row.rate ?? '—'}% ${l.row.taxIncl ? 'inside the amount' : 'on the amount'}, ${l.row.inter ? 'IGST' : 'CGST and SGST'}`, totalOf(l.payable), nz(l.interest) ? fmtHeads(l.interest) : '', l.problems.join('; '),
        l.row.ai ? `${KIND_LABEL[l.row.ai.kind]}; ${TREATMENT_LABEL[l.row.ai.treatment]} (${l.row.ai.confidence})` : '', l.row.ai ? [l.row.ai.reasoning, l.row.ai.question && `Asked: ${l.row.ai.question}`].filter(Boolean).join(' ') : '',
      ));
    }
    if (S.open) p.note(`${S.open} write-off(s) still to be decided.`);
  },

  C3(s, p, c) {
    const C = c.w.c14;
    if (!nzv(C.qTagged) && !nzv(C.qBalancing) && !nzv(C.check)) return;
    p.h2('Row Q “Any other expense”: how it is made up');
    const g = new Grid(s, p, [['PARTICULARS', 66], ...valCols(c.heads)]);
    g.data('Ledgers tagged to Q', ...vals(C.qTagged, c.heads));
    g.data('Balancing amount', ...vals(C.qBalancing, c.heads));
    g.data('Check against the books', ...vals(C.check, c.heads));
  },

  C4(s, p, c) {
    const { w, docs, heads } = c;
    const A = w.ann3;
    taxTable(s, p, heads, 'Annexure-3: typed against what the working suggests', ([
      ['RCM to pay, as used', A.rcmToPay, docs.annexures.a3RcmToPay ? 'Typed' : 'Worked by the app'], ['RCM to pay, suggested', A.rcmToPaySuggested], ['RCM difference still open', A.rcmGap],
      ['Excess ITC, as used', A.excessItc, docs.annexures.a3ExcessItc ? 'Typed' : 'Worked by the app'], ['Excess ITC, suggested', A.excessItcSuggested],
    ] as Array<[string, Tax, string?]>).filter((r) => nz(r[1])));
    const others = docs.annexures.a3Other as Array<{ description?: string; side?: string } & Tax>;
    if (others.length) taxTable(s, p, heads, 'Annexure-3: other payments', others.map((o) => [o.description || 'Other', tin(o), o.side === 'input' ? 'Input tax credit side' : 'Output tax side']));
    const typed13 = tin(docs.annexures.a4.c13);
    if (nz(typed13) || nz(w.g9.t6A1Own)) taxTable(s, p, heads, 'Annexure-4 row 13 against GSTR-9 6A1', [['Previous FY’s Table 13, typed', typed13], [heads.some((h) => w.g9.t6A1Own[h] < -0.004) ? 'GSTR-9 6A1, last year’s ITC (a minus is given back)' : 'GSTR-9 6A1, last year’s ITC claimed', w.g9.t6A1Own], ['Difference', less(typed13, w.g9.t6A1Own)]]);
    const E = c.x.carried;
    if (E?.length) {
      p.h2('Effects of last year’s remarks on this year');
      const g = new Grid(s, p, [['LAST YEAR’S LINE', 40], ['REMARK', 50], ['WHAT TO DO THIS YEAR', 50], ...valCols(heads)]);
      E.forEach((e) => g.data(e.lineLabel, e.remark, e.effect, ...vals(e.amount, heads)));
    } else if (!E) p.note('Last year’s remark effects were not read for this file.');
  },

  C5(s, p, c) {
    // Reasons still kept on a line that asks for none now (it ties, or the figures it compares are not there).
    const by = new Map(c.w.diffs.map((d) => [d.key, d]));
    const kept = Object.entries(c.docs.justifications?.lines ?? {}).filter(([k, j]) => {
      const d = by.get(k);
      if (!j?.text?.trim() || (c.w.ctx.no9c && k.startsWith('gstr9c.'))) return false;
      if (c.steps.length && !c.steps.includes('review') && !c.steps.includes('overview') && !(d && c.steps.includes(d.step))) return false;
      return !d || !d.justification?.text?.trim() || !!d.bvp?.autoOffset;
    });
    if (!kept.length) return;
    p.h2('Reasons kept on lines that ask for none now');
    const g = new Grid(s, p, [['LINE', 60], ['REASON', 80], ['BY', 20], ['WHEN', 18]]);
    kept.forEach(([k, j]) => g.data(by.get(k)?.label ?? k, readyWords(j), c.forClient ? '' : j.by ?? '', fmtDateTime(j.at)));
  },

  C6(s, p, c) {
    const list = c.w.cg.assets.filter((a) => a.disposalType);
    if (!list.length) return;
    p.h2('Buyer, books and points to complete');
    const g = new Grid(s, p, [['ASSET', 40], ['BUYER', 10], ['SUPPLY', 12], ['IN SALES LEDGER', 14], ['REVERSAL IN BOOKS', 14], ['TO COMPLETE', 50]]);
    list.forEach((a) => g.data(a.description, a.buyerType.toUpperCase(), a.supplyType === 'inter' ? 'Inter-state' : 'Intra-state', yes(a.inSalesLedger), yes(a.postedInBooks),
      [!a.disposalDate && 'Date of disposal is not typed', ...(c.w.cg.calc[a.id]?.issues ?? [])].filter(Boolean).join('; ')));
  },

  D2A(s, p, c) {
    const chain = c.x.builderChain;
    const B = c.docs.gstr9c.builderAdv;
    const adj = (B?.adjustments ?? []) as Array<{ row: string; label: string; amount: number; reason: string }>;
    if (adj.length) {
      p.h2('Adjustments, each with its reason');
      const g = new Grid(s, p, [['ADJUSTMENT', 60], ['ROW', 10], ['AMOUNT', 18], ['REASON', 50]]);
      adj.forEach((a) => g.data(a.label, `5${a.row}`, a.amount, a.reason));
    }
    if (chain === undefined) { p.note('The years of the roll-forward before and after this one were not read for this file.'); return; }
    if (!chain.length) return;
    p.h2('The roll-forward, year by year');
    const g = new Grid(s, p, [['FY', 12], ['OPENING ADVANCE', 18], ['CLOSING ADVANCE', 18], ['REVENUE', 18], ['CLOSING UNBILLED', 18], ['STATE', 44]]);
    chain.forEach((y) => g.data(y.fy, y.doc.openingAdvance, y.doc.closingAdvance, y.doc.revenue, y.doc.closingUnbilled,
      y.closed ? `Closed${y.closedHow === 'locked' ? ' with the lock' : ''}${y.closedAt ? ` on ${day(y.closedAt)}` : ''}${y.closedBy && !c.forClient ? ` by ${y.closedBy}` : ''}${y.closeReason ? `: ${y.closeReason}` : ''}` : 'Open'));
  },

  D3(s, p, c) {
    const { w, docs, heads } = c;
    const N = docs.notice;
    const D = w.notice.defaults;
    const rows: Array<[string, keyof typeof D, unknown]> = [
      ['Deemed supplies', 'deemed', N.deemedSupplies], ['Goods sent on approval, not returned', 'unreturned', N.unreturnedGoods], ['Pending demands', 'pending', N.pendingDemands], ['Last year’s 8C', 'prev8C', N.prevYear8C],
      ['Ineligible ITC, 4(D)', 'ineligible4D', N.ineligible4D], ['ITC used, 4(A)(5)', 'itcUsed4A5', N.itcUsed4A5], ['Reversed, 4(B)(2)', 'reversed4B2', N.reversed4B2],
    ];
    const typedRows = rows.filter((r) => r[2]);
    if (typedRows.length) taxTable(s, p, heads, 'Figures typed over what the working brings', typedRows.map(([l, k]) => [`${l}: as the working brings it`, D[k]]));
    points(s, p, 'To read with this paper', [
      w.g9.t4Source === 'none' && 'The system-computed GSTR-9 is not fetched: its figures are nil because they were never read.',
      `ITC of FY ${fy(c)} can be taken up to 30 November ${Number(fy(c).slice(0, 4)) + 1} or the day the annual return is filed, whichever is earlier (section 16(4)).`,
      w.ctx.noItcBuilder && NO_ITC,
    ]);
  },

  E1(s, p, c) {
    const { w, heads } = c;
    const I = c.x.interestDate;
    if (I?.interestTo) facts(s, p, 'Interest u/s 50', [['Runs up to', day(I.interestTo)], !c.forClient && I.setByName ? ['Date set by', `${I.setByName}${I.setAt ? ` on ${fmtDateTime(I.setAt)}` : ''}`] : null]);
    (['output', 'input'] as const).forEach((k) => interestLines(s, p, heads, `Interest in ${k === 'output' ? 'output' : 'input'} payables, line by line`, w.payables[k].components.flatMap((x) => x.lines ?? [])));
    const A = w.payables.autoInterest;
    if (A?.cashUsed.length) {
      p.h2('Cash ledger balance used for each GSTR-3B filed late');
      const g = new Grid(s, p, [['GSTR-3B', 14], ['DUE ON', 13], ['FILED ON', 13], ['TAX PAID IN CASH', 17], ['LOWEST BALANCE', 17], ['ON', 13], ['NO INTEREST ON', 17], ['REMARK', 30]]);
      A.cashUsed.forEach((x) => g.data(ledgerMonthName(x.period), day(x.due), day(x.filed), x.cash, x.balance, day(x.on), x.balance === null ? null : x.used, x.why ?? ''));
    }
    if (A?.creditUsed) facts(s, p, 'Credit ledger balance tested for excess ITC', [['From, to', `${day(A.creditUsed.from)} to ${day(A.creditUsed.to)}`], ['Lowest balance (IGST, CGST, SGST)', A.creditUsed.balance.toLocaleString('en-IN', { minimumFractionDigits: 2 })], ['On', day(A.creditUsed.on)]]);
    if (w.ctx.interestSrc) {
      const book = ledgerBook(w.ctx.interestSrc, interestPeriods(fy(c), new Date(w.ctx.interestSrc.readAt)));
      ([['Electronic cash ledger', book.cash], ['Electronic credit ledger', book.credit]] as Array<[string, LedgerMonth[]]>).forEach(([title, list]) => {
        if (list.every((m) => m.state === 'not_pulled')) { p.note(`${title}: not pulled from the portal for any month of this span.`); return; }
        p.h2(`${title}, running balance`);
        const g = new Grid(s, p, [['MONTH', 14], ['OPENING', 17], ['CREDITED', 17], ['DEBITED', 17], ['CLOSING', 17], ['ENTRIES', 10], ['PULLED ON', 14], ['STATE', 34]]);
        list.forEach((m) => g.data(ledgerMonthName(m.period), m.opening, m.credits, m.debits, m.closing, int(m.entries), day(m.pulledAt?.slice(0, 10)), ledgerStateWords(m) || 'Held'));
      });
    }
    const parts = [...w.payables.output.components, ...w.payables.input.components];
    const decided = parts.filter((x) => x.override);
    if (decided.length) {
      taxTable(s, p, heads, 'Interest left out or amended by the firm', decided.flatMap((x): Array<[string, Tax]> => [[`${x.label}: as worked out`, x.computed ?? x.value], [`${x.label}: as used`, x.value]]));
      facts(s, p, 'Why', decided.map((x) => [x.label, `${x.override!.action === 'exclude' ? 'Left out' : 'Amount amended'}${c.forClient ? '' : ` by ${x.override!.byName}`} on ${day(x.override!.at.slice(0, 10))}: ${x.override!.reason}`]));
    }
    points(s, p, 'To read with the interest', [
      ...parts.flatMap((x) => x.notes ?? []),
      parts.some((x) => x.key === 'late3bInterest') && 'A GSTR-3B filed late: interest on the tax paid in cash only, less what lay in the electronic cash ledger from the due date to the filing (section 50(1) proviso, rule 88B(1)).',
      parts.some((x) => x.key === 'outInterest') && 'Tax left out of its month’s GSTR-3B: interest on the whole tax, whatever lay in the ledgers (rule 88B(2)).',
      parts.some((x) => x.key === 'itcInterest') && 'Excess ITC: interest only from the day, and to the extent, the credit ledger fell below it (section 50(3), rule 88B(3)).',
      !!w.payables.autoInterest && totalOf(w.payables.autoInterest.paidMore) >= 1 && `The GSTR-3Bs paid more interest than the working finds by ${fmtHeads(w.payables.autoInterest.paidMore)}.`,
    ]);
    if (w.payables.notCarried.length) taxTable(s, p, heads, 'Not carried into Payables', w.payables.notCarried.map((x) => [x.label, x.value]));
    const gap = less(w.payables.drc03Tax, w.payables.totals.payable);
    if (ALL_HEADS.some((h) => gap[h] > w.tolerance)) p.note(`DRC-03 named in the remarks comes to more than the payable by ${fmtHeads(gap)}.`);
  },
};

/** Everything the step shows beyond the sheet, under it (before a paper's signature lines). */
export function supplement(s: Spec, p: PaperBuilder, c: Ctx): void {
  SUPPLEMENT[s.ref]?.(s, p, c);
}

// ─── Parts more than one paper needs ────────────────────────────────────────────────────────────────

const INR_FMT = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INR = (n: number): string => INR_FMT.format(n);

const pick = (o: unknown, path: string[]): unknown => path.reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);

function monthsNote(s: Spec, p: PaperBuilder, c: Ctx, kind: 'out' | 'itc' | 'rcm'): void {
  const { w } = c;
  const q = w.quarterly[kind];
  const gone = kind === 'rcm' ? [] : w.activeMonths.filter((m) => !w.monthsPresent[m][kind]);
  points(s, p, 'About the months', [
    q.length > 0 && `GSTR-3B is filed quarterly for ${monthsText(q)}: those months are compared at the quarter, not one by one.`,
    gone.length > 0 && `GSTR-3B not fetched for ${monthsText(gone)}: nil there means not read.`,
    w.outsidePeriod.length > 0 && `Outside the registration: ${monthsText(w.outsidePeriod)}.`,
  ]);
}

/** Duties & Taxes entered rate by rate: the lines behind each month's figure. */
function rateWise(s: Spec, p: PaperBuilder, c: Ctx, side: 'out' | 'in'): void {
  const doc = side === 'out' ? c.docs.duties_output : c.docs.duties_input;
  const LABEL: Record<string, string> = { sales: 'Sales', creditNote: 'Credit notes', purchase: 'Purchases', debitNote: 'Debit notes' };
  type Line = { rate: number | null; supplyType: string; taxable: number; igst: number; cgst: number; sgst: number | null; cess: number; receipt?: number | null; rateCode?: string | null };
  const rows: Array<[MonthKey, string, Line]> = [];
  FY_MONTHS.forEach((m) => Object.entries((doc.months[m] as { rateWise?: Record<string, unknown> }).rateWise ?? {}).forEach(([k, v]) => {
    const lines = Array.isArray(v) ? v : (v as { rows?: unknown } | null)?.rows;
    if (Array.isArray(lines)) (lines as Line[]).forEach((l) => rows.push([m, LABEL[k] ?? k, l]));
  }));
  if (!rows.length) return;
  p.h2('Rate-wise entries behind the months');
  const g = new Grid(s, p, [['MONTH', 16], ['ENTRY', 16], ['RATE', 9], ['SUPPLY', 14], ...valCols(c.heads), ['RECEIPT', 16]], { keyCols: 2 });
  rows.forEach(([m, k, l]) => g.data(MONTH_FULL[m], k, rate(l.rate), l.supplyType === 'inter' ? 'Inter-state' : 'Intra-state', l.taxable, ...taxCells({ i: l.igst, c: l.cgst, s: l.sgst ?? l.cgst, x: l.cess }, c.heads), l.receipt ?? null));
}

function carpetDetail(s: Spec, p: PaperBuilder, c: Ctx): void {
  const C = c.w.carpet;
  if (!C) return;
  const { heads } = c;
  p.h2('Carpet area: Rule 42 and Rule 43 parts, period by period');
  const g = new Grid(s, p, [['PERIOD', 16], ['RESIDENTIAL SHARE', 16], ['PART', 36], ...taxCols(heads)], { keyCols: 3 });
  C.periods.forEach((r) => ([
    ['Rule 42: to reverse', r.due42], ['Rule 42: reversed', r.reversed42], ['Rule 42: covered by another period', r.covered42], ['Rule 42: settled later', r.settled42], ['Rule 42: payable', r.payable42],
    ['Rule 43: to reverse', r.due43], ['Rule 43: reversed', r.reversed43], ['Rule 43: covered by another period', r.covered43], ['Rule 43: settled later', r.settled43], ['Rule 43: payable', r.payable43], ['Interest', r.interest],
  ] as Array<[string, Tax]>).filter((x) => nz(x[1])).forEach(([l, t], i) => g.data(i ? '' : r.label, i ? '' : carpetPct(r.ratio), l, ...taxCells(t, heads))));
  g.total('YEAR', '', 'To GSTR-9 7C', ...taxCells(C.t7C, heads));
  g.total('', '', 'To GSTR-9 7D', ...taxCells(C.t7D, heads));
  if (nz(C.held42) || nz(C.held43)) g.data('', '', 'Excess reversal held back', ...taxCells({ i: C.held42.i + C.held43.i, c: C.held42.c + C.held43.c, s: C.held42.s + C.held43.s, x: C.held42.x + C.held43.x }, heads));
  const src = c.w.carpetRatios[0]?.source;
  if (src) p.note(`Areas from: ${CARPET_SOURCE_LABEL[src]}.`);
  points(s, p, 'Carpet area: to check', C.warnings);
}

// ─── Papers of their own ────────────────────────────────────────────────────────────────────────────

export interface ExtraPaper { A4(): WorkingPaper; A5(): WorkingPaper; B7(): WorkingPaper; B8(): WorkingPaper; B9(): WorkingPaper; B10(): WorkingPaper; B11(): WorkingPaper; B12(): WorkingPaper; C1A(): WorkingPaper; D1A(): WorkingPaper; D2B(): WorkingPaper; F2(): WorkingPaper }

const G1A_ROWS: Array<[string, string]> = [
  ['b2c', '4A  B2C supplies'], ['b2b', '4B  B2B supplies'], ['exp', '4C  Exports on payment of tax'], ['sez', '4D  SEZ on payment of tax'], ['deemed', '4E  Deemed exports'],
  ['at', '4F  Advances on which tax is paid'], ['cr_nt', '4I  Credit notes (positive figure)'], ['dr_nt', '4J  Debit notes'], ['amd_pos', '4K  Amendments (+)'], ['amd_neg', '4L  Amendments (−)'],
];
const T5_ROWS: Array<[string, string]> = [
  ['zero_rtd', '5A  Exports without payment of tax'], ['sez', '5B  SEZ without payment of tax'], ['rchrg', '5C  Reverse charge by recipient'], ['ecom_14', '5C1  E-commerce, section 9(5)'], ['exmt', '5D  Exempted'], ['nil', '5E  Nil rated'], ['non_gst', '5F  Non-GST supply'],
  ['cr_nt', '5H  Credit notes (positive figure)'], ['dr_nt', '5I  Debit notes'], ['amd_pos', '5J  Amendments (+)'], ['amd_neg', '5K  Amendments (−)'],
];
const T15_ROW: Record<T15Key, string> = {
  refundClaimed: '15A  Refund claimed', refundSanctioned: '15B  Refund sanctioned', refundRejected: '15C  Refund rejected', refundPending: '15D  Refund pending',
  demandTotal: '15E  Demand of taxes', demandPaid: '15F  Taxes paid on demand', demandPending: '15G  Demand pending',
};

export function extraPapers(c: Ctx): ExtraPaper {
  const { w, docs, heads, x } = c;
  const no9c = w.ctx.no9c;

  return {
    A4() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'A4', title: 'PROGRESS — Steps, points holding the sign-off, filing status', sheet: 'A4 PROGRESS', phase: 'summary', master: '—',
        source: 'Source: the workspace’s Overview; the portal’s status of the returns as last pulled', widths: [36, 26, 60, 18, 18],
      };
      p.h1('WHERE EACH STEP STANDS');
      if (x.steps) {
        const g = new Grid(s, p, [['STEP', 36], ['STATUS', 26], ['DETAIL', 60]]);
        x.steps.forEach((k) => g.data(stepName(k.key, no9c), { v: k.label, fill: k.tone === 'good' || k.tone === 'success' ? 'good' : k.tone === 'bad' || k.tone === 'destructive' ? 'bad' : undefined }, k.detail));
      } else p.note('The step checklist was not read for this file.');
      const left = w.diffs.filter((d) => d.open);
      facts(s, p, 'Difference lines', [
        ['Lines listed', int(w.diffs.length)], ['Open, reason or correction needed', int(left.length)], ['With a reason', int(w.diffs.filter((d) => d.justification?.text?.trim() && !d.open).length)],
        ['Books vs portal lines not tied', int(w.untiedCount)], w.ctx.noItcBuilder ? ['Scheme', NO_ITC] : null, no9c ? ['GSTR-9C', 'Not enabled for this client and year: no GSTR-9C working is asked for or printed.'] : null,
      ]);
      taxTable(s, p, heads, 'Headline figures', [
        ['GSTR-9 Table 4N, tax on outward supplies', w.g9.t4.N], ['GSTR-9 Table 6O, ITC availed', w.g9.t6.O], ['GSTR-9 Table 7J, net ITC', w.g9.t7J], ['Payable', w.payables.totals.payable], ['Set off', w.payables.totals.setOff], ['Still payable', w.payables.totals.balance],
      ]);
      const F = x.filings;
      if (F === undefined) p.note('The portal’s filing status was not read for this file.');
      else {
        p.h2('Filing status on the portal');
        const g = new Grid(s, p, [['RETURN', 36], ['STATUS', 26], ['ARN / NOTE', 60], ['FILED ON', 18], ['PULLED', 18]]);
        const say = { filed: 'Filed', not_filed: 'Not filed', other: 'Other', failed: 'Pull failed' };
        ([['GSTR-9', F?.g9], ...(no9c ? [] : [['GSTR-9C', F?.g9c]])] as Array<[string, typeof x.filings extends infer _ ? { state: keyof typeof say; arn: string | null; filedOn: string | null; pulledAt: string | null; note: string | null } | null | undefined : never]>)
          .forEach(([k, f]) => g.data(k, f ? say[f.state] : 'Not pulled', f ? [f.arn, f.note].filter(Boolean).join('; ') : '', day(f?.filedOn), f?.pulledAt ? fmtDateTime(f.pulledAt) : ''));
      }
      if (x.exception && !c.forClient) facts(s, p, 'Filing allowed before the lock', [['Reason', x.exception.reason], ['Allowed by', `${x.exception.given_by_name ?? ''} on ${fmtDateTime(x.exception.given_at)}`], ['Valid until', fmtDateTime(x.exception.valid_until)]]);
      return paper(c, s, p);
    },

    A5() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'A5', title: 'HELP — Points that look wrongly entered', sheet: 'A5 HELP', phase: 'summary', master: '—',
        source: 'Source: the app’s own checks (step 14 · Help), with the assistant’s last kept reading where one was asked for. Suggestions only: no gate reads this list', widths: [26, 16, 44, 70, 16, 60, 44], freezeCols: 1,
      };
      const H = x.help;
      p.h1('POINTS TO LOOK AT');
      if (!H) p.note('Help was not read for this file: open step 14 in the workspace.');
      else {
        if (H.summary) { p.h2('Summary by the AI assistant'); new Grid(s, p, [['AI WORDING, NOT A PERSON’S REMARK', 200]]).data(`${H.summary}${H.at ? ` (${fmtDateTime(H.at)})` : ''}`); }
        p.h2('Open points');
        const g = new Grid(s, p, [['STEP', 26], ['LEVEL', 16], ['POINT', 44], ['WHAT IT IS', 70], ['AMOUNT', 16], ['CORRECTION OFFERED', 60], ['WHY', 44]]);
        H.items.forEach((i) => g.data(stepName(i.step, no9c), LEVEL_LABEL[i.level], i.title, i.what, i.amount, i.fixes.find((f) => f.id === i.pick)?.label ?? i.fixes.map((f) => f.label).join('; '), i.why ? `${i.ai ? 'AI: ' : ''}${i.why}` : ''));
        if (!H.items.length) g.data(muted('None'));
        if (H.aside.length) {
          p.h2('Marked “not a mistake”');
          const a = new Grid(s, p, [['STEP', 26], ['LEVEL', 16], ['POINT', 44], ['REASON GIVEN', 70], ['BY', 16], ['ON', 24]]);
          H.aside.forEach(({ item, mark }) => a.data(stepName(item.step, no9c), LEVEL_LABEL[item.level], item.title, mark.reason, mark.by ?? '', fmtDateTime(mark.at)));
        }
      }
      return paper(c, s, p);
    },

    B7() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B7', title: 'PORTAL — System-computed GSTR-9 against GSTR-1 / GSTR-1A / GSTR-3B', sheet: 'B7 PORTAL BRIDGE', phase: 'collect', master: '—',
        source: 'Source: the filed GSTR-1, GSTR-1A and GSTR-3B pulled from the portal. Pointers only: no figure of the return is taken from this paper', widths: [40, 24, ...Array(1 + heads.length).fill(16), 60], freezeCols: 2,
      };
      const B = x.bridge;
      p.h1('WHY THE SYSTEM-COMPUTED GSTR-9 DIFFERS');
      if (!B) {
        p.note(B === null ? 'No filed GSTR-1 figures are held from the portal for this year, so there is nothing to compare.' : 'The filed GSTR-1 figures were not read for this file.');
        return paper(c, s, p);
      }
      const g = new Grid(s, p, [['ROW', 40], ['FIGURE', 24], ...valCols(heads), ['POSSIBLE CAUSE', 60]], { keyCols: 2 });
      const put = (r: Pick<(typeof B.rows)[number], 'label' | 'calc' | 'g1' | 'g1a' | 'threeB' | 'diff' | 'cause' | 'notCompared'>) => {
        if (r.notCompared) { if (r.calc && nzv(r.calc)) g.data(r.label, 'GSTR-9 (system)', ...vals(r.calc, heads), r.notCompared); return; }
        const lines = ([['GSTR-9 (system)', r.calc], ['GSTR-1', r.g1], ['GSTR-1A', r.g1a], ['GSTR-3B', r.threeB], ['Difference', r.diff]] as Array<[string, ValTax | null]>).filter(([l, v]) => v && (nzv(v) || l !== 'GSTR-1A'));
        if (!lines.some(([, v]) => v && nzv(v))) return;
        lines.forEach(([l, v], i) => (l === 'Difference' ? g.sub : g.data).call(g, i ? '' : r.label, l, ...vals(v!, heads), l === 'Difference' || i === lines.length - 1 ? r.cause ?? '' : ''));
      };
      B.rows.forEach(put);
      if (B.totals.length) { g.band('AGAINST GSTR-3B TABLE 3.1'); B.totals.forEach(put); }
      p.h2('Tax, month by month');
      const m = new Grid(s, p, [['MONTH', 40], ['GSTR-1', 18], ['GSTR-1A', 18], ['GSTR-3B', 18], ['DIFFERENCE', 18], ['POSSIBLE CAUSE', 60]]);
      const tx = (v: ValTax | null) => (v ? round2(totalOf(v)) : 'Not held');
      B.months.forEach((r) => m.data(MONTH_FULL[r.month], tx(r.g1Tax), r.g1aTax ? tx(r.g1aTax) : '', tx(r.threeBTax), r.diff ? round2(totalOf(r.diff)) : '', r.cause ?? ''));
      points(s, p, 'What the returns show', relevantFindings(B.findings, w).map((f) => `${f.title}: ${f.text}`));
      facts(s, p, 'What was compared', [
        ['GSTR-1 held', B.g1Held.join(', ') || 'None'], ['GSTR-1 not held', B.g1Missing.join(', ') || 'None'], ['Next FY’s GSTR-1 held (April to November)', B.g1NextHeld.join(', ') || 'None'], ['Next FY’s GSTR-1 not held', B.g1NextMissing.join(', ') || 'None'],
        ['GSTR-1A filed', B.g1aFiled.map((r) => `${r.period}${r.figures ? '' : ' (figures not pulled)'}`).join(', ') || 'None'],
        ['Amended in next FY’s GSTR-1', `${B.nextFyAmendments.count} document(s), taxable value ${INR(B.nextFyAmendments.value.t)}`],
        ['Amendments of last FY’s documents', `${B.priorFyAmendments.count} document(s), taxable value ${INR(B.priorFyAmendments.value.t)}`],
        ['Last FY’s documents reported this year', `${B.priorFyDocs.count} document(s), taxable value ${INR(B.priorFyDocs.value.t)}`],
        B.threeBValuesMissing.length > 0 && ['GSTR-3B values not held', B.threeBValuesMissing.join(', ')],
      ]);
      return paper(c, s, p);
    },

    B8() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B8', title: 'BOOKS — Ledgers read from Tally', sheet: 'B8 BOOKS TALLY', phase: 'collect', master: '—',
        source: 'Source: the client’s Tally, read by the GST Keeper Helper. No figure of the return is taken from this paper', widths: [50, 44, 20, 20, 20, 20], freezeCols: 1,
      };
      const B = x.books;
      p.h1('BOOKS READ FROM TALLY');
      if (!B) {
        p.note(B === null ? 'The client’s books were not read from Tally for this year.' : 'The books read from Tally were not loaded for this file.');
        return paper(c, s, p);
      }
      facts(s, p, 'What was read', [
        ['Tally company', B.read.companyName], ['GSTIN', B.read.gstin], ['Entries read', B.read.entries.toLocaleString('en-IN')],
        ['Trial balance', STATUS_WORDS[B.read.status]], ['Read by', `${B.read.by ?? 'Staff'}, ${fmtDateTime(B.read.finishedAt ?? B.read.startedAt)}`],
      ]);
      points(s, p, 'What the read says', booksPoints(B.read).map((q) => `${q.short}. ${q.text}`));
      p.h2('Trial balance: income, expense, fixed asset and tax ledgers one by one; other groups in total');
      const g = new Grid(s, p, [['LEDGER', 50], ['GROUP', 44], ['OPENING', 20], ['DEBIT', 20], ['CREDIT', 20], ['CLOSING', 20]]);
      const { rows, total } = booksForPaper(B.ledgers);
      rows.forEach((r) => g.data(r.name, r.group, r.opening, r.debit, r.credit, r.closing));
      g.sub('TOTAL', '', total.opening, total.debit, total.credit, total.closing);
      p.note('Debit plus, credit in brackets. Opening and closing are of the whole Tally company; debit and credit are of this GSTIN.');
      return paper(c, s, p);
    },

    B9() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B9', title: 'PAPERS — Supporting papers and what was not read', sheet: 'B9 SUPPORTING PAPERS', phase: 'collect', master: '—',
        source: 'Source: Portal data › Papers. Each paper as uploaded by the firm’s staff. No figure of the return is taken from this paper', widths: [48, 30, 16, 60, 30], freezeCols: 1,
      };
      const list = x.papers;
      p.h1('SUPPORTING PAPERS');
      if (!list?.length) {
        p.note(list ? 'No supporting paper was uploaded for this year.' : list === null ? 'Supporting papers are not kept in this database yet.' : 'The supporting papers were not loaded for this file.');
        return paper(c, s, p);
      }
      p.h2(`${list.length} paper${list.length === 1 ? '' : 's'}: ${papersLine(list)}`);
      const g = new Grid(s, p, [['PAPER', 48], ['WHAT IT IS', 30], ['READING', 16], ['NOT READ, AND WHY', 60], ['ADDED BY', 30]]);
      list.forEach((q) => g.data(q.fromZip ? `${q.name} (from ${q.fromZip})` : q.name, q.type ? PAPER_TYPES[q.type] ?? 'Something else' : 'Not said', PAPER_STATUS_WORDS[q.status],
        [paperCaution(q, c.meta.gstin), paperGaps(q)].filter(Boolean).join('. '), `${q.by ?? 'Staff'}, ${fmtDateTime(q.at)}`));
      return paper(c, s, p);
    },

    B10() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B10', title: 'PREPARED FROM TALLY — What the books filled, the answers and the figures kept as typed', sheet: 'B10 PREPARED FROM TALLY', phase: 'collect', master: '—',
        source: 'Source: Portal data › Prepare 9/9C. Blank cells of B1 to B5 filled from the Tally entries of B8; figures typed by staff were not touched', widths: [48, 52, 22, 22, 44], freezeCols: 1,
      };
      const D = x.draft;
      p.h1('PREPARED FROM TALLY');
      if (!D?.live || !D.summary) {
        p.note(D === undefined ? 'Whether the working was prepared from Tally was not loaded for this file.' : 'No figure of this working was filled from Tally.');
        return paper(c, s, p);
      }
      const S = D.summary;
      facts(s, p, 'The draft', [['Put in by', `${D.by ?? 'Staff'}, ${fmtDateTime(D.at)}`], ['Figures and rows filled', String(S.count)], ['Entries worked', S.facts.entries.toLocaleString('en-IN')],
        ['Entries left for a person', String(S.facts.undecided)]]);
      const W = D.written;
      const f = new Grid(s, p, [['LEDGER', 48], ['WHERE', 52], ['VALUE', 22], ['TAX', 22], ['RATE', 44]]);
      const tax = (r: { igst: number; cgst: number; sgst: number | null; cess: number }) => r.igst + r.cgst + (r.sgst ?? r.cgst) + r.cess;
      W.partA.forEach((r) => f.data(r.ledger, 'Sales, taxed', r.taxable, tax(r), r.rate === null ? 'More than one' : `${r.rate}%`));
      W.partB.forEach((r) => f.data(r.ledger, 'Sales, without GST', r.amount, null, ''));
      W.purchases.forEach((r) => f.data(r.ledger, 'Purchases & ITC', r.taxable, tax(r), r.rate === null ? 'More than one' : `${r.rate}%`));
      W.rcm.forEach((r) => f.data(r.name, 'RCM', Object.values(r.months).reduce((a, m) => a + (Number(m.taxable) || 0), 0), null, `${r.rate}%`));
      const months = Object.keys(W.dto).length + Object.keys(W.dti).length;
      if (months) p.note(`${months} month figures of Duties & Taxes (B3, B4) were filled too.`);
      const said = S.questions.filter((q) => q.kind !== 'audited');
      if (said.length) {
        p.h2('What Tally did not settle, and the answer given');
        const g = new Grid(s, p, [['LEDGER', 48], ['QUESTION', 52], ['AMOUNT', 22], ['', 22], ['ANSWER', 44]]);
        said.forEach((q) => g.data(q.title, q.why, q.amount, null, q.kind === 'person' ? 'Entered by hand' : q.options.find((o) => o.v === q.answer)?.label ?? 'Not answered'));
      }
      if (S.kept.length) {
        p.h2('Figures kept as typed, with Tally’s beside them');
        const g = new Grid(s, p, [['PLACE', 48], ['SHEET', 52], ['TYPED', 22], ['TALLY', 22], ['DIFFERENCE', 44]]);
        S.kept.forEach((k) => g.data(k.place, k.sheet, k.typed, k.tally, k.typed - k.tally));
      }
      return paper(c, s, p);
    },

    B11() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B11', title: 'BROUGHT FROM LAST YEAR — What last year’s GSTR-9 and GSTR-9C settle in this working', sheet: 'B11 BROUGHT FROM LAST YEAR', phase: 'collect', master: '—',
        source: 'Source: last year’s GSTR-9 and GSTR-9C as filed on the portal, else the firm’s locked working of that year', widths: [44, 32, 34, 34, 22, 60], freezeCols: 1,
      };
      const L = x.lastYear;
      p.h1('BROUGHT FROM LAST YEAR');
      if (!L) { p.note('What last year’s return brought in was not read for this file.'); return paper(c, s, p); }
      facts(s, p, `Last year’s returns, FY ${L.lastFy}`, [['GSTR-9', L.g9], no9c ? null : ['GSTR-9C', L.c9]]);
      const rows = L.items.filter((i) => i.state !== 'off');
      p.h2('Figures, frozen once filled');
      const g = new Grid(s, p, [['THIS YEAR', 44], ['LAST YEAR', 32], ['LAST YEAR’S FIGURE', 34], ['IN THIS WORKING', 34], ['STATUS', 22], ['NOTE', 60]]);
      rows.forEach((i) => g.data(
        i.place.label, `${i.place.from}${i.source ? `, ${SOURCE_WORDS[i.source].toLowerCase()}${i.arn ? `, ARN ${i.arn}` : ''}` : ''}`, valueWords(i.last ?? i.row?.value ?? null), valueWords(i.here),
        { v: STATE_WORDS[i.state], fill: i.state === 'filled' ? 'good' : i.state === 'ask' || i.state === 'differs' ? 'bad' : undefined },
        i.row ? `${i.why}${i.row.changed ? ` Last year’s figure ${valueWords(i.row.value)}, used here ${valueWords(standing(i.row))}, changed on ${fmtDate(i.row.changed.at)}.` : ` Filled by ${i.row.filledBy ?? 'Staff'}, ${fmtDate(i.row.filledAt)}.`}` : i.why,
      ));
      points(s, p, 'To look at, nothing is filled', L.pointers.map((t) => t.text));
      return paper(c, s, p);
    },
    B12() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'B12', title: 'PORTAL DATA PULLED — Every item and period held for this working', sheet: 'B12 PORTAL DATA PULLED', phase: 'collect', master: '—',
        source: 'Source: Portal data › Pull everything for 9/9C; the last pull of each item and period', widths: [44, 44, 34, 40, 40, 24], freezeCols: 1,
      };
      const U = x.pulled;
      p.h1('PORTAL DATA PULLED');
      if (!U) { p.note('What is held from the portal was not read for this file.'); return paper(c, s, p); }
      const word = (k: PullCell): string => (k.na ? 'Not applicable' : k.held?.result === 'saved' ? (k.need ? 'Saved, to be pulled again' : 'Saved') : RESULT_WORDS[k.held?.result ?? 'not_asked']);
      const note = (k: PullCell): string => (k.na ? k.na : (k.held?.result === 'saved' ? k.need : k.held?.note) ?? '');
      const g = new Grid(s, p, [['DATA', 44], ['USED FOR', 44], ['PERIODS', 34], ['STATUS', 40], ['NOTE', 40], ['LAST PULLED', 24]]);
      U.lines.forEach((l) => grouped(l.cells, (k) => `${word(k)}|${note(k)}`).forEach((q) => {
        const cells = l.cells.filter((k) => `${word(k)}|${note(k)}` === q.word);
        const at = cells.map((k) => k.held?.pulledAt ?? null).filter((v): v is string => !!v).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
        const state = cells[0].na ? null : cells[0].held?.result;
        g.data(l.label, l.use, q.periods || 'Whole list', { v: word(cells[0]), fill: state === 'saved' && !cells[0].need ? 'good' : state === 'failed' ? 'bad' : undefined }, note(cells[0]), at ? fmtDateTime(at) : '');
      }));
      if (U.last) {
        facts(s, p, 'The last pull', [['Made by', `${U.last.by ?? 'Staff'}, ${fmtDateTime(U.last.at)}`], ['Figures put in the working', String(U.last.filled)], ['Typed figures kept', String(U.last.kept.length)]]);
        if (U.last.kept.length) {
          p.h2('Typed figures kept although the portal differs');
          const k = new Grid(s, p, [['FIGURE', 88], ['IN THE WORKING', 34], ['ON THE PORTAL', 40]]);
          U.last.kept.forEach((f) => k.data(f.label, f.held, f.portal));
        }
      }
      return paper(c, s, p);
    },
    C1A() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'C1A', title: 'OUTWARD — Adjustments behind the portal column (GSTR-1A, previous FY, additional liability)', sheet: 'C1A OUTWARD ADJUSTMENTS', phase: 'reconcile', master: '—',
        source: 'Source: Outward reco › GSTR-1A effect, Previous FY supplies and Additional liability', widths: [54, ...Array(1 + heads.length).fill(17), 44], freezeCols: 1,
      };
      const G = docs.gstr9;
      p.h1('GSTR-9 TABLES 4 AND 5: WHAT THE WORKING ADDS TO THE PORTAL’S FIGURES');
      const part = (title: string, on: boolean, t4: object | undefined, t5: object | undefined, note: string | undefined, sign: string) => {
        p.h2(title);
        const g = new Grid(s, p, [['TABLE', 54], ...valCols(heads)]);
        const rows4 = G1A_ROWS.map(([k, l]) => [l, partOf((t4 as Record<string, Partial<ValTax>> | undefined)?.[k])] as const).filter(([, v]) => nzv(v));
        const rows5 = T5_ROWS.map(([k, l]) => [l, { ...zeroV(), t: Number((t5 as Record<string, number> | undefined)?.[k] ?? 0) }] as const).filter(([, v]) => nzv(v));
        [...rows4, ...rows5].forEach(([l, v]) => g.data(l, ...vals(v, heads)));
        if (!rows4.length && !rows5.length) g.data(muted(on ? 'No figure typed' : 'Nothing entered'));
        p.note(sign);
        if (note?.trim()) facts(s, p, `${title}: note`, [['Note', note]]);
      };
      part('GSTR-1A effect', w.g9.g1a.inUse, G.g1a?.t4, G.g1a?.t5, G.g1a?.note, 'Added to the portal’s Tables 4 and 5.');
      part('Previous FY’s supplies in this year’s returns', w.g9.prevFy.inUse, G.prevFy?.t4, G.prevFy?.t5, G.prevFy?.note, 'Taken off Tables 4 and 5: they belong to last year.');
      if (w.g9.prevFy.leftOut) p.note('Their tax is not yet left out of the comparison with Table 9.');
      part('Additional liability declared', w.g9.addl.inUse, G.addl?.t4, undefined, G.addl?.note, 'Added to Table 4.');
      const X = G.t4BooksExtra;
      const extra = ([['Advances', X.at], ['Debit notes', X.dr_nt], ['Amendments (+)', X.amd_pos], ['Amendments (−)', X.amd_neg]] as Array<[string, ValTax]>).filter(([, v]) => nzv(v));
      if (extra.length) {
        p.h2('Books figures typed for Table 4 rows the sales ledger does not give');
        const g = new Grid(s, p, [['ROW', 54], ...valCols(heads)]);
        extra.forEach(([l, v]) => g.data(l, ...vals(v, heads)));
      }
      return paper(c, s, p);
    },

    D1A() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'D1A', title: 'GSTR-9 — Support: HSN, Table 5, Table 9, Tables 14 / 15 / 19', sheet: 'D1A GSTR-9 SUPPORT', phase: 'returns', master: '—',
        source: 'Source: GSTR-9 step; HSN summary, refund applications and demand orders pulled from the portal', widths: [46, 20, ...Array(7).fill(16), 50], freezeCols: 1,
      };
      const G = docs.gstr9;
      const g9 = w.g9;
      p.h1('SUPPORT FOR THE GSTR-9 TABLES');
      const h = hsnCheck(w, docs.sales.partB);
      facts(s, p, 'Table 17: the HSN check', [
        ['Result', h.ok ? 'Tallies' : 'To correct'], ['Rows', int(h.rows)], h.blankCodes > 0 && ['Rows with no code', int(h.blankCodes)], ['Taxable value in Table 17', INR(h.hsnTotal)], ['Expected (5N less 5F)', INR(h.expected)], ['Difference', INR(h.diff)], ['What it says', h.detail],
        h.rows > 0 && ['Tax in Table 17 against Table 4', hsnTaxNote(w) ?? 'Matches'],
        x.hsnRequired !== undefined && ['Compulsory at Mark prepared', yes(x.hsnRequired)], ...h.gapLedgers.map((l): [string, string] => [`Ledger with no HSN row: ${l.ledger}`, `${INR(l.amount)} (${l.nature}${l.sac ? `, SAC ${l.sac}` : ''})`]),
      ]);
      (['t17', 't18'] as const).forEach((k) => {
        const meta = G.hsnPortal?.[k];
        const edited = G[k].filter((r) => r.portal && hsnEdited(r).length);
        const byHand = meta ? G[k].filter((r) => !r.portal) : [];
        if (!meta && !edited.length) return;
        facts(s, p, `Table ${k === 't17' ? '17' : '18'}: filled from the portal`, [meta && ['Portal HSN summary', `${meta.rows} row(s), taxable value ${INR(meta.taxable)}${meta.pulledAt ? `, pulled ${fmtDateTime(meta.pulledAt)}` : ''}`], byHand.length > 0 && ['Rows added by hand', byHand.map((r) => r.hsn || '(no code)').join(', ')]]);
        if (edited.length) {
          p.h2(`Table ${k === 't17' ? '17' : '18'}: rows changed after the portal filled them`);
          const g = new Grid(s, p, [['HSN AND WHAT CHANGED', 46], ['FIGURE', 20], ['TAXABLE VALUE', 16], ['IGST', 16], ['CGST', 16], ['SGST', 16], ['CESS', 16], ['QUANTITY', 16]]);
          edited.forEach((r) => {
            const o = r.portal!;
            g.data(`${r.hsn} ${r.description}: ${hsnEdited(r).join(', ')}`, 'Portal', o.taxable, o.igst, o.cgst, o.sgst ?? o.cgst, o.cess, o.qty);
            g.data('', 'Used', r.taxable, r.igst, r.cgst, r.sgst ?? r.cgst, r.cess, r.qty);
          });
        }
      });
      p.h2('Table 5: the working against the portal');
      const t5 = new Grid(s, p, [['ROW', 46], ['WORKING', 20], [w.g9.g1a.inUse || w.g9.prevFy.inUse ? 'PORTAL, WITH C1A' : 'PORTAL', 16], ['DIFFERENCE', 16]]);
      ([['A', 'zero_rtd'], ['B', 'sez'], ['C', 'rchrg'], ['C1', 'ecom_14'], ['D', 'exmt'], ['E', 'nil'], ['F', 'non_gst'], ['H', 'cr_nt'], ['I', 'dr_nt'], ['J', 'amd_pos'], ['K', 'amd_neg']] as Array<[keyof typeof g9.t5, string]>)
        .forEach(([row, k]) => { const a = g9.t5[row].t; const b = g9.t5Portal[k] ?? 0; if (a || b) t5.data(T5_ROWS.find((r) => r[0] === k)?.[1] ?? `5${row}`, a, b, round2(a - b)); });
      (['G', 'L', 'M'] as const).forEach((k) => t5.total(`5${k}`, g9.t5[k].t, g9.t5PortalTotals[k], round2(g9.t5[k].t - g9.t5PortalTotals[k])));
      if (w.g9.t4Source === 'none') p.note('Portal column: the system-computed GSTR-9 is not fetched.');
      p.h2('Table 9: tax payable, how it was arrived at and paid');
      const t9 = new Grid(s, p, [['HEAD', 46], ['TAX PAYABLE', 20], ['4N OF GSTR-9', 16], ['9 LESS 4N', 16], ['PAID IN CASH', 16], ['PAID BY ITC', 16], ['DIFFERENCE', 16], ['SOURCE', 34]]);
      const N = g9.t4.N;
      ([['igst', 'i'], ['cgst', 'c'], ['sgst', 's'], ['cess', 'x']] as Array<[keyof typeof g9.t9, Head]>).forEach(([k, hd]) => {
        const r = g9.t9[k];
        t9.data(HEAD_LABEL[hd], r.payable, N[hd], round2(r.payable - N[hd]), r.cash, round2(r.itcI + r.itcC + r.itcS + r.itcX), r.diff, r.payableSource === 'override' ? 'Typed over' : r.payableSource === 'portal' ? 'Portal' : 'Table 4N');
      });
      p.h2('Tables 14 and 19: payable less paid');
      const t14 = new Grid(s, p, [['PARTICULARS', 46], ['PAYABLE', 20], ['PAID', 16], ['DIFFERENCE', 16]]);
      (['igst', 'cgst', 'sgst', 'cess', 'interest'] as const).forEach((k) => t14.data(`14  ${k === 'interest' ? 'Interest' : k.toUpperCase()}`, g9.t14[k].payable, g9.t14[k].paid, round2(g9.t14[k].payable - g9.t14[k].paid)));
      (['cgst', 'sgst'] as const).forEach((k) => t14.data(`19  Late fee, ${k.toUpperCase()}`, g9.t19[k].payable, g9.t19[k].paid, round2(g9.t19[k].payable - g9.t19[k].paid)));
      const ext = (Object.keys(T15_ROW) as T15Key[]).filter((k) => g9.t15[k].lateFee || g9.t15[k].others);
      if (ext.length) {
        p.h2('Table 15: late fee and others, one column on the form');
        const g = new Grid(s, p, [['ROW', 46], ['LATE FEE', 20], ['OTHERS', 16]]);
        ext.forEach((k) => g.data(T15_ROW[k], g9.t15[k].lateFee ?? 0, g9.t15[k].others ?? 0));
      }
      this15(s, p);
      const V = G.varianceSummary;
      if (V?.note?.trim()) facts(s, p, 'Note on the differences', [['Note', V.note]]);
      return paper(c, s, p);

      function this15(sp: Spec, pb: PaperBuilder): void {
        const meta = g9.t15Portal;
        if (meta) facts(sp, pb, 'Table 15: filled from the portal', [['Filled on', fmtDateTime(meta.appliedAt)], ['Basis', meta.basis === 'in_fy' ? 'Refunds filed and demands issued in the year' : 'Refunds and demands of the year’s periods'], ['Refund applications', int(meta.refunds)], ['Demand orders', int(meta.demands)], meta.syncedAt && ['Notices data as of', fmtDateTime(meta.syncedAt)]]);
        const T = x.t15;
        if (!T) { if (T === undefined) pb.note('The refund applications and demand orders behind Table 15 were not read for this file.'); return; }
        const cols: Array<[string, number]> = [['REFERENCE', 46], ['PART', 20], ['IGST', 16], ['CGST', 16], ['SGST', 16], ['CESS', 16], ['INTEREST', 16], ['PENALTY', 16], ['LATE FEE', 16], ['OTHERS', 16], ['NOTE', 50]];
        const cell = (v: T15Cell) => T15_COLS.map((k) => v[k]);
        const some = (v: T15Cell) => T15_COLS.some((k) => Math.abs(v[k]) >= 0.005);
        if (T.refunds.length || T.demands.length) {
          pb.h2('Table 15: the applications and orders behind it');
          const g = new Grid(sp, pb, cols, { keyCols: 2 });
          T.refunds.forEach((r) => ([['Claimed', r.claimed], ['Sanctioned', r.sanctioned], ['Rejected', r.rejected], ['Pending', r.pending]] as Array<[string, T15Cell]>).filter(([l, v]) => l === 'Claimed' || some(v))
            .forEach(([l, v], i) => g.data(i ? '' : `${r.arn} ${r.type ?? ''}, filed ${day(r.filedOn)}`, l, ...cell(v), i ? '' : [r.included ? 'Counted' : 'Not counted', r.outcome, r.status, r.note].filter(Boolean).join('; '))));
          T.demands.forEach((r) => ([['Demand', r.demand], ['Paid', r.paid], ['Pending', r.pending]] as Array<[string, T15Cell]>).filter(([l, v]) => l === 'Demand' || some(v))
            .forEach(([l, v], i) => g.data(i ? '' : `${r.ref ?? r.caseId ?? 'Order'}, issued ${day(r.issuedOn)}`, l, ...cell(v), i ? '' : [r.included ? 'Counted' : 'Not counted', r.disputeFy && `FY ${r.disputeFy}`, ...r.payments, r.note].filter(Boolean).join('; '))));
          (Object.keys(T15_ROW) as T15Key[]).filter((k) => some(T.figures[k])).forEach((k) => g.total(T15_ROW[k], 'As per portal', ...cell(T.figures[k]), ''));
        }
        points(sp, pb, 'Table 15: to check', T.warnings);
      }
    },

    D2B() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'D2B', title: 'GSTR-9C — Portal JSON checks and where the typed cells stand', sheet: 'D2B GSTR-9C CHECKS', phase: 'returns', master: '—',
        source: 'Source: GSTR-9C step › Portal JSON (the checks of the government’s offline utility) and the filed GSTR-9 pulled from the portal', widths: [40, 18, 18, 18, 18, 18, 60], freezeCols: 1,
      };
      const W = w.gstr9c;
      const C = docs.gstr9c;
      p.h1('GSTR-9C: CHECKS BEFORE THE FILE');
      const J = buildGstr9cPortalJson({ gstin: c.meta.gstin, financialYear: fy(c), workings: w, doc: C, tolerance: w.tolerance });
      p.h2('Portal JSON');
      const g = new Grid(s, p, [['TABLE / ROW', 40], ['TYPE', 18], ['CHECK', 18], ['MESSAGE', 114]]);
      J.checks.forEach((k) => g.data(`${k.table}${k.row ? ` ${k.row}` : ''}`, { v: k.severity === 'error' ? 'Error' : 'Warning', fill: k.severity === 'error' ? 'bad' : 'info' }, k.rule, k.message));
      if (!J.checks.length) g.data(muted('Every check of the utility is met'));
      const T = W.g9Tie;
      p.h2('Figures that come from the filed GSTR-9');
      const t = new Grid(s, p, [['CELL', 40], ['WORKING', 18], ['FILED GSTR-9', 18], ['USED', 18], ['STATUS', 78]]);
      const state = T.legacy ? 'Typed before 10 Dec 2026, kept with the lock' : T.pull ? `Pulled${T.pull.pulledAt ? ` ${fmtDateTime(T.pull.pulledAt)}` : ''}${T.pull.arn ? `, ARN ${T.pull.arn}` : ''}` : 'Provisional: the filed GSTR-9 is not pulled yet';
      t.data('5Q  Turnover', T.working.turnover, T.filed.turnover, T.turnover, state);
      t.data('7F  Taxable turnover', T.working.taxable, T.filed.taxable, T.taxable, '');
      t.data('9Q  Tax paid', round2(totalOf(T.working.paid)), T.filed.paid ? round2(totalOf(T.filed.paid)) : null, round2(totalOf(T.paid)), '');
      t.data('12E / 14S  ITC', round2(totalOf(T.working.itc)), T.filed.itc ? round2(totalOf(T.filed.itc)) : null, round2(totalOf(T.itc)), '');
      if (T.pull?.unread.length) p.note(`Not readable in the pull: ${T.pull.unread.join(', ')}.`);
      const D = W.defaults;
      const over: Array<[string, number, number]> = [];
      if (typeof C.t5A === 'number') over.push([`5A  ${T5_LABEL.A}`, C.t5A, D.t5A]);
      if (typeof C.t5OCg === 'number') over.push(['5O  of which capital goods', C.t5OCg, D.t5OCg]);
      (['B', 'C', 'D', 'D1'] as const).forEach((k) => { const v = C.t7[k]; if (typeof v === 'number') over.push([`7${k}`, v, D.t7[k]]); });
      ([['12A', C.t12A, D.t12.A], ['12B', C.t12B, D.t12.B], ['12C', C.t12C, D.t12.C]] as Array<[string, Tax | null, Tax]>).forEach(([k, v, d]) => { if (v) over.push([k, round2(totalOf(v)), round2(totalOf(d))]); });
      if (over.length) {
        p.h2('Cells typed over what the working brings');
        const o = new Grid(s, p, [['CELL', 58], ['TYPED', 18], ['AS THE WORKING BRINGS IT', 18], ['DIFFERENCE', 18]]);
        over.forEach(([l, a, b]) => o.data(l, a, b, round2(a - b)));
      }
      const pv = partVGap(W, C.partV);
      if (W.addAuto && ALL_HEADS.some((h) => Math.abs(pv[h]) > Math.max(w.tolerance, 0.05))) p.note(`Part V does not come to Tables 11 and 16: difference ${fmtHeads(pv)}.`);
      const from = Object.entries(W.t9.source).filter(([k]) => { const r = W.t9.rows[k] as unknown as Record<string, number> | undefined; return !!r && Object.values(r).some((n) => typeof n === 'number' && Math.abs(n) >= 0.005); });
      facts(s, p, 'Where the figures come from', [
        W.t5.OCg ? ['5O, of which capital goods', INR(W.t5.OCg)] : null, ...from.map(([k, v]): [string, string] => [`Table 9, row ${k}`, { sales: 'Sales ledger', rcm: 'RCM', 'sales+rcm': 'Sales ledger and RCM', none: 'Not placed', typed: 'Typed' }[v]]),
        W.itc12.on && ['12B and 12C', `From the ${W.itc12.from.B === 'filed' ? 'filed GSTR-9' : 'working'} (6A1) and the ${W.itc12.from.C === 'filed' ? 'filed GSTR-9' : 'working'} (Table 13 less Table 12)`],
        W.itc12.net12C && ['12C', W.itc12.net12C], ...(['12F', '14T'] as const).map((k): false | [string, string] => { const e = w.diffs.find((d) => d.key === `gstr9c.${k}`)?.explained; return !!e?.reported && [`${k}: ${e.mayWrite ? 'a remark is optional' : 'no remark needed'}`, e.reported]; }),
        W.itc12.autoReason && ['12F, reason written by the working', W.itc12.autoReason], W.t14.autoReason && ['14T, reason written by the working', W.t14.autoReason], ['Tables 11 and 16', W.addAuto ? 'Filled from Payables after set-offs' : 'As typed'], !!C.actName?.trim() && ['Act the accounts are audited under', C.actName],
      ]);
      const ask = w.diffs.filter((d) => d.key.startsWith('gstr9c.') && (d.remarkMissing || d.remarkDiffers || d.stopped || d.blanks || d.justification?.ready));
      if (ask.length) {
        p.h2('Reasons still to be written or corrected by a person');
        const r = new Grid(s, p, [['LINE', 58], ['WHAT IS NEEDED', 114]]);
        ask.forEach((d) => r.data(d.label, [d.remarkMissing, d.remarkDiffers && `Two different remarks: ${d.remarkDiffers}`, d.stopped, d.blanks, d.justification?.ready && 'Ready wording of the app / AI assistant stands there: it is not printed as a remark'].filter(Boolean).join('. ')));
      }
      return paper(c, s, p);
    },

    F2() {
      const p = new PaperBuilder();
      const s: Spec = {
        ref: 'F2', title: 'TYPED EXPRESSIONS — Every “=a+b” behind a figure', sheet: 'F2 EXPRESSIONS', phase: 'returns', master: '—',
        source: 'Source: the expression staff typed in a cell, as kept with the working', widths: [28, 74, 70, 20], freezeCols: 1,
      };
      p.h1('FIGURES TYPED AS A CALCULATION');
      const g = new Grid(s, p, [['SHEET', 28], ['FIGURE', 74], ['TYPED AS', 70], ['VALUE', 20]]);
      let n = 0;
      expressions(c).forEach((e) => { n += 1; g.data(SHEET_LABEL[e.doc] ?? e.doc, e.place, e.expr, e.value); });
      if (!n) g.data(muted('No figure was typed as a calculation'));
      return { ...paper(c, s, p), empty: !n };
    },
  };
}

const DOC_STEPS: Partial<Record<DocKey, StepKey[]>> = {
  sales: ['sales'], purchases: ['purchases'], duties_output: ['duties'], duties_input: ['duties'], rcm: ['rcm'], portal: ['portal'], gstr9: ['outward', 'itc', 'gstr9'], annexures: ['annexures'], gstr9c: ['gstr9c', 'sales'], notice: ['notice'],
};

function expressions(c: Ctx): Array<{ doc: string; place: string; expr: string; value: number | null }> {
  const out: Array<{ doc: string; place: string; expr: string; value: number | null }> = [];
  const walk = (doc: DocKey, o: unknown, path: string[], label: string | null): void => {
    if (!o || typeof o !== 'object') return;
    const r = o as Record<string, unknown>;
    const name = [r.ledger, r.name, r.description, r.label, r.hsn].find((v): v is string => typeof v === 'string' && !!v.trim()) ?? label;
    if (r.f && typeof r.f === 'object') {
      Object.entries(r.f as Record<string, unknown>).forEach(([k, expr]) => {
        if (typeof expr !== 'string' || !expr) return;
        // A row's tax is kept as igst / cgst / sgst / cess, its expression under tax.i … tax.x.
        const alias: Record<string, string> = { 'tax.i': 'igst', 'tax.c': 'cgst', 'tax.s': 'sgst', 'tax.x': 'cess' };
        const v = pick(r, k.split('.')) ?? r[k] ?? (alias[k] ? r[alias[k]] : undefined);
        out.push({ doc, place: describePlace({ docKey: doc, path: [...path, ...(alias[k] ?? k).split('.')], rowLabel: name }), expr: expr.startsWith('=') ? expr : `=${expr}`, value: typeof v === 'number' ? v : null });
      });
    }
    Object.entries(r).forEach(([k, v]) => { if (k !== 'f') walk(doc, v, [...path, Array.isArray(o) && (v as { id?: string } | null)?.id ? String((v as { id: string }).id) : k], name); });
  };
  (Object.keys(DOC_STEPS) as DocKey[])
    .filter((k) => !(k === 'gstr9c' && c.w.ctx.no9c) && (!c.steps.length || DOC_STEPS[k]!.some((st) => c.steps.includes(st))))
    .forEach((k) => walk(k, c.docs[k], [], null));
  return out;
}


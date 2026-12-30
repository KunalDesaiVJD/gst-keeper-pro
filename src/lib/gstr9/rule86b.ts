// Rule 86B of the CGST Rules (restriction on the use of the electronic credit ledger), as the Annual
// Return working checks it. Pure: the workspace hands it the as-filed GSTR-3B summaries of the FY pulled
// from the portal (gst_filed_returns, GSTR3B), the client's refund applications (gst_refund_applications),
// the PAN inside the GSTIN, the AI's reading of what kind of body the client is, and anything recorded on
// the working; computeWorkings() carries the shortfall and its interest into Payables (output side).
// Positions: docs/GSTR9_9C_WORKINGS.md §24.
//
// The rule (inserted by N/N 94/2020-CT, in force from 1 January 2021; not amended since):
//   Where the value of taxable supply, other than exempt and zero-rated supply, in a month exceeds
//   ₹50 lakh, the electronic credit ledger may discharge at most 99% of the output tax liability.
//   It does not apply where
//     (a) the person, or its proprietor / karta / managing director / any two partners / whole-time
//         directors / members of the managing committee / board of trustees, paid more than ₹1 lakh as
//         income tax in each of the last two financial years whose s.139(1) return time has expired;
//     (b) a refund of more than ₹1 lakh of unutilised ITC on zero-rated supplies without tax
//         (s.54(3) first proviso (i)) was received in the preceding FY;
//     (c) a refund of more than ₹1 lakh of unutilised ITC on an inverted duty structure
//         (s.54(3) first proviso (ii)) was received in the preceding FY;
//     (d) output tax discharged through the electronic cash ledger exceeds 1% of the total output tax
//         liability, applied cumulatively up to the month in the current FY;
//     (e) the person is a Government Department, a Public Sector Undertaking, a local authority or a
//         statutory body;
//   and the Commissioner may remove the restriction after verification (second proviso).
//
// What the GSTR-3B summary gives (checked on 1,141 live summaries, 18 Dec 2026): tt_val.tt_csh_pd +
// tt_val.tt_itc_pd = 3.1(a) + 3.1(b) + 3.1(d) tax + interest + late fee for 98% of them. Credit can pay
// neither RCM (s.49(4) read with s.2(82): RCM is not output tax), interest nor late fee, so the cash that
// paid the output tax is tt_csh_pd less those, and the credit that paid it the rest of the output tax.
// Reading it from the cash side holds also for the 2% whose totals do not tie.

import { FY_MONTHS } from './types';
import type { MonthKey, Tax } from './types';
import { fmtDay, interestLine, resolveInterestTo, type InterestLine } from './interest50';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const n0 = (v: unknown) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') { const n = Number(v.replace(/,/g, '').trim()); return Number.isFinite(n) ? n : 0; }
  return 0;
};
const T = (i = 0, c = 0, s = 0, x = 0): Tax => ({ i, c, s, x });
const add = (...xs: Tax[]): Tax => xs.reduce((a, b) => T(a.i + b.i, a.c + b.c, a.s + b.s, a.x + b.x), T());
const total = (a: Tax) => a.i + a.c + a.s + a.x;
const roundT = (a: Tax): Tax => T(r2(a.i), r2(a.c), r2(a.s), r2(a.x));
type AnyObj = Record<string, unknown>;
const isObj = (v: unknown): v is AnyObj => typeof v === 'object' && v !== null && !Array.isArray(v);
const tax = (o: unknown): Tax => (isObj(o) ? T(n0(o.iamt), n0(o.camt), n0(o.samt), n0(o.csamt)) : T());

/** Value of taxable supply in a month above which the rule bites (₹50 lakh). */
export const R86B_THRESHOLD = 5_000_000;
/** The most of the output tax the credit ledger may pay. */
export const R86B_ITC_SHARE = 0.99;
/** Income tax (a) and refunds (b), (c): more than ₹1 lakh. */
export const R86B_ONE_LAKH = 100_000;
/** The rule is in force from the return for January 2021. */
export const R86B_FIRST_PERIOD = '01/2021';
/** Interest u/s 50 on tax not paid as the rule requires (18%, s.50(1)). */
export const R86B_INTEREST_RATE = 0.18;
/** Rule 91(2): a refund order within 60 days of the application, so a refund filed this many days before the FY was received in it at the latest. */
export const R86B_REFUND_LAG_DAYS = 60;

// ─── Dates ──────────────────────────────────────────────────────────────────

const fyStart = (fy: string) => Number(fy.slice(0, 4));
export const r86bPeriodOf = (fy: string, m: MonthKey): string => {
  const k = FY_MONTHS.indexOf(m);
  const month = ((k + 3) % 12) + 1;
  return `${String(month).padStart(2, '0')}/${k < 9 ? fyStart(fy) : fyStart(fy) + 1}`;
};
const periodKey = (p: string) => { const [m, y] = p.split('/').map(Number); return y * 100 + m; };
const MONTH_NAME = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const r86bPeriodLabel = (p: string) => { const [m, y] = p.split('/').map(Number); return `${MONTH_NAME[m - 1]} ${y}`; };
/** Due date (UTC ms) of a period's GSTR-3B: the 20th of the next month, the 22nd for a quarterly return. */
const dueOf = (period: string, quarterly: boolean): number => {
  const [m, y] = period.split('/').map(Number);
  return Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, quarterly ? 22 : 20);
};
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The GSTR-9 due date (31 December after the FY): interest is shown to it, the DRC-03 recomputes to the day paid. */
export const r86bInterestTo = (fy: string) => `${fyStart(fy) + 1}-12-31`;

// ─── Inputs ─────────────────────────────────────────────────────────────────

/** One as-filed GSTR-3B, read for the rule. */
export interface R86bReturn {
  /** MM/YYYY of the return (for a quarterly return, the quarter's last month). */
  period: string;
  /** 3.1(a) taxable value: taxable supply other than exempt and zero-rated (and other than RCM-inward). */
  value: number;
  /** Output tax: 3.1(a) + 3.1(b) tax, by head. */
  outTax: Tax;
  /** 3.1(d) tax (RCM), paid in cash and not output tax. */
  rcm: number;
  /** Interest and late fee of 5.1, paid in cash. */
  interestFee: number;
  /** 6.1 totals as the portal summary gives them (tt_val); null when the pull holds none. */
  cashPaid: number | null;
  itcPaid: number | null;
  pulledAt?: string | null;
}

/** Read one GSTR-3B summary (gst_filed_returns.summary) for the rule; null when it is not a 3B summary. */
export function read3bForR86b(raw: unknown, period: string, pulledAt?: string | null): R86bReturn | null {
  let d: unknown = raw;
  for (let k = 0; k < 4 && isObj(d) && !('sup_details' in d) && isObj(d.data); k++) d = d.data;
  if (!isObj(d) || !isObj(d.sup_details)) return null;
  const sup = d.sup_details;
  const il = isObj(d.intr_ltfee) ? d.intr_ltfee : {};
  const tt = isObj(d.tt_val) ? d.tt_val : null;
  const hasTt = !!tt && ('tt_csh_pd' in tt || 'tt_itc_pd' in tt);
  return {
    period,
    value: isObj(sup.osup_det) ? n0(sup.osup_det.txval) : 0,
    outTax: add(tax(sup.osup_det), tax(sup.osup_zero)),
    rcm: total(tax(sup.isup_rev)),
    interestFee: total(tax(il.intr_details)) + total(tax(il.ltfee_details)),
    cashPaid: hasTt ? n0(tt!.tt_csh_pd) : null,
    itcPaid: hasTt ? n0(tt!.tt_itc_pd) : null,
    pulledAt: pulledAt ?? null,
  };
}

/** A refund application as synced from the portal (gst_refund_applications). */
export interface R86bRefund {
  arn: string | null;
  refundType: string | null;
  status: string | null;
  filedDate: string | null;
  claimed: number | null;
  sanctioned: number | null;
}

/** What kind of body the client is, for exception (e). */
export type R86bEntityKind = 'government_department' | 'psu' | 'local_authority' | 'statutory_body' | 'none';
export const R86B_ENTITY_LABEL: Record<R86bEntityKind, string> = {
  government_department: 'a Government Department',
  psu: 'a Public Sector Undertaking',
  local_authority: 'a local authority',
  statutory_body: 'a statutory body',
  none: 'none of these',
};
export interface R86bEntityReading {
  kind: R86bEntityKind;
  reason: string;
  confidence: 'high' | 'medium' | 'low';
  at: string;
  /** The legal name the reading was made on (read again when it changes). */
  name: string;
}

/** Kept on the GSTR-9 sheet (Gstr9ManualDoc.r86b). */
export interface R86bDoc {
  /** The AI's reading of the client's kind of body (exception (e)), when the PAN alone does not tell. */
  entity?: R86bEntityReading | null;
  /**
   * An exception the app cannot see in its own data, recorded on the working with its evidence:
   * (a) income tax paid, or the Commissioner's removal of the restriction (second proviso).
   */
  recorded?: { kind: 'income_tax' | 'commissioner'; note: string; by: string; at: string } | null;
}

/**
 * The client's own decision not to pay the Rule 86B shortfall (Kunal, 25 Dec 2026), kept on the GSTR-9 sheet as
 * gstr9.r86bClient under the duty exempt_annual_rule86b. It is NOT an exception of Rule 86B: the months, the
 * shortfall and the interest are still worked and shown, but they are not carried to Payables, and the papers
 * say whose decision it was and the mail that confirmed it.
 */
export interface R86bClientDecision {
  /** The client's confirming mail: its date (ISO yyyy-mm-dd), sender and subject. */
  mailDate: string;
  mailFrom: string;
  mailSubject: string;
  /** What the client said, in the preparer's words. */
  note: string;
  by: string;
  at: string;
}

/** The plain sentence for a client's decision (cards, papers, Payables). */
export function r86bClientDecisionText(d: R86bClientDecision): string {
  return `The client chose not to pay the Rule 86B shortfall (mail of ${d.mailDate} from ${d.mailFrom}, "${d.mailSubject}"; recorded by ${d.by} on ${d.at.slice(0, 10)}): ${d.note}`;
}

export interface R86bInput {
  financialYear: string;
  gstin: string;
  legalName: string;
  /** The pulled GSTR-3Bs of the FY (any order). Undefined = not loaded yet. */
  returns?: R86bReturn[];
  refunds?: R86bRefund[];
  doc?: R86bDoc | null;
  /** The client's decision not to pay (gstr9.r86bClient): the shortfall is worked but not carried to Payables. */
  clientDecision?: R86bClientDecision | null;
  /** Quarter-end months whose GSTR-3B is quarterly (QRMP). */
  quarterlyEnds?: MonthKey[];
  /** Months the client was active; all when omitted. */
  activeMonths?: MonthKey[];
  /** Interest u/s 50 up to this ISO date (interest50.ts); absent = 31 December after the year. */
  interestTo?: string | null;
}

// ─── Exceptions ─────────────────────────────────────────────────────────────

export type R86bExceptionKey = 'a' | 'bc' | 'd' | 'e' | 'commissioner';
export interface R86bException {
  key: R86bExceptionKey;
  label: string;
  /** true = met (the rule does not apply); false = not met; null = cannot be told yet. */
  met: boolean | null;
  reason: string;
  /** Applies to the whole year (a, b/c, e, commissioner) or month by month (d). */
  scope: 'year' | 'month';
}

/** PAN's fourth character (GSTIN's sixth): the holder's status. */
export const panStatusOf = (gstin: string): string => (gstin ?? '').trim().toUpperCase().charAt(5);
const PAN_STATUS: Record<string, string> = {
  P: 'an individual', H: 'a Hindu undivided family', F: 'a firm', E: 'a limited liability partnership', C: 'a company',
  A: 'an association of persons', B: 'a body of individuals', T: 'a trust', J: 'an artificial juridical person',
  G: 'a Government body', L: 'a local authority',
};
/** PAN statuses that may be a PSU or a statutory body, which the name or constitution has to tell: the AI reads them. */
export const R86B_AI_PAN = new Set(['C', 'J', 'A', 'B', 'T']);

function entityException(gstin: string, legalName: string, reading: R86bEntityReading | null | undefined): R86bException & { needsAi: boolean } {
  const st = panStatusOf(gstin);
  const who = PAN_STATUS[st] ?? 'unknown';
  const base = { key: 'e' as const, label: '(e) Government Department, PSU, local authority or statutory body', scope: 'year' as const };
  if (st === 'G') return { ...base, met: true, needsAi: false, reason: `The PAN in the GSTIN (4th character G) is a Government's: a Government Department.` };
  if (st === 'L') return { ...base, met: true, needsAi: false, reason: `The PAN in the GSTIN (4th character L) is a local authority's.` };
  if (!R86B_AI_PAN.has(st)) return { ...base, met: false, needsAi: false, reason: `The PAN in the GSTIN (4th character ${st || '?'}) is ${who}'s, which cannot be any of these.` };
  if (!reading || reading.name.trim().toUpperCase() !== legalName.trim().toUpperCase()) {
    return { ...base, met: null, needsAi: true, reason: `The PAN (4th character ${st}) is ${who}'s, which may be a PSU or a statutory body: its name is to be read.` };
  }
  const met = reading.kind !== 'none';
  return {
    ...base, met, needsAi: false,
    reason: `The PAN (4th character ${st}) is ${who}'s. AI reading of “${reading.name}” (${reading.confidence} confidence): ${met ? R86B_ENTITY_LABEL[reading.kind] : 'not a Government Department, PSU, local authority or statutory body'}. ${reading.reason}`.trim(),
  };
}

const REFUND_TYPES: Record<string, string> = {
  EXPWOP: 'unutilised ITC on exports without payment of tax (s.54(3)(i))',
  SEZWOP: 'unutilised ITC on supplies to a SEZ without payment of tax (s.54(3)(i))',
  INVITC: 'unutilised ITC on an inverted duty structure (s.54(3)(ii))',
};
const isSanctioned = (s: string | null) => !!s && /sanction|processed|refund (?:order|paid)|disburs/i.test(s) && !/reject|withdraw/i.test(s);
const isPartial = (s: string | null) => !!s && /partial/i.test(s);

function refundException(fy: string, refunds: R86bRefund[] | undefined): R86bException {
  const base = { key: 'bc' as const, label: '(b) / (c) Refund above ₹1 lakh of unutilised ITC (zero-rated or inverted duty) in the preceding FY', scope: 'year' as const };
  const prevStart = Date.UTC(fyStart(fy) - 1, 3, 1);
  const prevEnd = Date.UTC(fyStart(fy), 2, 31);
  const from = prevStart - R86B_REFUND_LAG_DAYS * 86_400_000;
  const prevLabel = `${fyStart(fy) - 1}-${String(fyStart(fy) % 100).padStart(2, '0')}`;
  if (!refunds) return { ...base, met: null, reason: 'The refund applications could not be read.' };
  const hits = refunds
    .filter((r) => r.refundType && REFUND_TYPES[r.refundType.toUpperCase()] && isSanctioned(r.status) && r.filedDate)
    .filter((r) => { const t = Date.parse(r.filedDate!); return Number.isFinite(t) && t >= from && t <= prevEnd; })
    .map((r) => {
      const amount = r.sanctioned !== null && r.sanctioned > 0 ? r.sanctioned : r.claimed ?? 0;
      return { r, amount, assumed: !(r.sanctioned !== null && r.sanctioned > 0) && isPartial(r.status) };
    })
    .filter((h) => h.amount > R86B_ONE_LAKH);
  if (!hits.length) {
    return { ...base, met: false, reason: `No refund of unutilised ITC (zero-rated or inverted duty) above ₹1 lakh sanctioned for FY ${prevLabel} among the refunds synced from the portal.` };
  }
  const h = hits.sort((a, b) => b.amount - a.amount)[0];
  const amt = `₹${Math.round(h.amount).toLocaleString('en-IN')}`;
  return {
    ...base, met: true,
    reason: `Refund ${h.r.arn ?? ''} of ${REFUND_TYPES[h.r.refundType!.toUpperCase()]}, filed ${h.r.filedDate}, ${h.r.status}: ${h.assumed
      ? `claimed ${amt}; the amount sanctioned is not on the portal record, taken as above ₹1 lakh`
      : `${amt}`}. Received in FY ${prevLabel} (a refund order follows the application within 60 days, rule 91(2)).`.replace(/\s+/g, ' '),
  };
}

function recordedExceptions(doc: R86bDoc | null | undefined): R86bException[] {
  const rec = doc?.recorded;
  const a: R86bException = {
    key: 'a', label: '(a) Income tax above ₹1 lakh paid in each of the last two FYs (person, proprietor, karta, MD, two partners, whole-time directors, trustees)', scope: 'year',
    met: false,
    reason: 'The app holds no income-tax records; nothing is recorded on this working. Record it below with the ITR / challan reference when it applies, and the line comes off Payables.',
  };
  const c: R86bException = { key: 'commissioner', label: 'Second proviso: restriction removed by the Commissioner', scope: 'year', met: false, reason: 'No removal order recorded.' };
  if (rec?.kind === 'income_tax') { a.met = true; a.reason = `Recorded by ${rec.by} on ${rec.at.slice(0, 10)}: ${rec.note}`; }
  if (rec?.kind === 'commissioner') { c.met = true; c.reason = `Recorded by ${rec.by} on ${rec.at.slice(0, 10)}: ${rec.note}`; }
  return [a, c];
}

// ─── Result ─────────────────────────────────────────────────────────────────

export type R86bMonthStatus =
  | 'before_rule' | 'inactive' | 'not_pulled' | 'no_split' | 'below' | 'quarterly_unknown'
  | 'year_exception' | 'cumulative_cash' | 'within' | 'short';

export interface R86bMonth {
  month: MonthKey;
  period: string;
  label: string;
  status: R86bMonthStatus;
  value: number;
  outTax: number;
  cashUsed: number;
  itcUsed: number;
  /** 1% of the month's output tax: the least cash the rule asks. */
  cashRequired: number;
  /** Cumulative to the month, for exception (d). */
  cumCash: number;
  cumOut: number;
  shortfall: Tax;
  dueDate: string | null;
  interestDays: number;
  interest: Tax;
  /** tt_val's cash + credit equal the return's liability (else read from the cash side). */
  ties: boolean | null;
  explain: string;
}

export interface Rule86BResult {
  months: R86bMonth[];
  exceptions: R86bException[];
  /** The year-level exception that switches the rule off, if any. */
  yearException: R86bException | null;
  /** At least one month above ₹50 lakh (the rule's own test, before any exception). */
  crossed: boolean;
  shortfall: Tax;
  interest: Tax;
  interestTo: string;
  interestToEntered: boolean;
  /** The working behind `interest`, line by line. */
  interestLines: InterestLine[];
  /** The entity has to be read by the AI before the result is final. */
  needsEntityAi: boolean;
  /** A month above ₹50 lakh whose return is not pulled, or a quarter that cannot be split: what to fetch. */
  gaps: string[];
  /** One plain sentence for the cards and exports. */
  summary: string;
  loaded: boolean;
  /** The client's decision not to pay, when recorded (not an exception of the rule). */
  clientDecision: R86bClientDecision | null;
  /** The shortfall and its interest go to Payables: a shortfall, and no client's decision recorded. */
  carried: boolean;
}

const rupee = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function computeRule86B(input: R86bInput): Rule86BResult {
  const { financialYear: fy } = input;
  const to = resolveInterestTo(input.interestTo, Date.parse(`${r86bInterestTo(fy)}T00:00:00Z`));
  const interestTo = to.iso;
  const interestLines: InterestLine[] = [];
  const ent = entityException(input.gstin, input.legalName, input.doc?.entity);
  const exceptions: R86bException[] = [...recordedExceptions(input.doc), refundException(fy, input.refunds), ent];
  const byPeriod = new Map((input.returns ?? []).map((r) => [r.period, r]));
  const qEnds = new Set(input.quarterlyEnds ?? []);
  const active = input.activeMonths ? new Set(input.activeMonths) : null;
  const loaded = !!input.returns;

  // A quarterly return covers its quarter: the quarter's last month holds it.
  const months: R86bMonth[] = [];
  let cumCash = 0;
  let cumOut = 0;
  let crossed = false;
  const gaps: string[] = [];
  FY_MONTHS.forEach((m, k) => {
    const period = r86bPeriodOf(fy, m);
    const base: R86bMonth = {
      month: m, period, label: r86bPeriodLabel(period), status: 'not_pulled', value: 0, outTax: 0, cashUsed: 0, itcUsed: 0,
      cashRequired: 0, cumCash, cumOut, shortfall: T(), dueDate: null, interestDays: 0, interest: T(), ties: null, explain: '',
    };
    const quarterEnd = qEnds.has(m);
    const inQuarter = !quarterEnd && qEnds.has(FY_MONTHS[Math.min(11, k - (k % 3) + 2)]);
    if (periodKey(period) < periodKey(R86B_FIRST_PERIOD)) { months.push({ ...base, status: 'before_rule', explain: 'Before Rule 86B came into force (1 January 2021).' }); return; }
    if (active && !active.has(m)) { months.push({ ...base, status: 'inactive', explain: 'The client was not active this month.' }); return; }
    if (inQuarter) { months.push({ ...base, status: 'below', explain: 'Quarterly GSTR-3B: judged with the quarter.' }); return; }
    const r = byPeriod.get(period);
    if (!r) {
      months.push({ ...base, explain: loaded ? 'GSTR-3B not pulled from the portal: pull it on Portal data.' : 'Reading the GSTR-3Bs…' });
      if (loaded) gaps.push(`${base.label}: GSTR-3B not pulled`);
      return;
    }
    const outTax = total(r.outTax);
    const liability = outTax + r.rcm + r.interestFee;
    const ties = r.cashPaid === null || r.itcPaid === null ? null : Math.abs(r.cashPaid + r.itcPaid - liability) <= 5;
    const cashUsed = r.cashPaid === null ? 0 : Math.min(outTax, Math.max(0, r.cashPaid - r.rcm - r.interestFee));
    const itcUsed = r.cashPaid === null ? 0 : Math.max(0, outTax - cashUsed);
    cumCash += cashUsed;
    cumOut += outTax;
    const row: R86bMonth = {
      ...base, value: r.value, outTax: r2(outTax), cashUsed: r2(cashUsed), itcUsed: r2(itcUsed),
      cashRequired: r2(outTax * (1 - R86B_ITC_SHARE)), cumCash: r2(cumCash), cumOut: r2(cumOut), ties,
      dueDate: isoOf(dueOf(period, quarterEnd)),
    };
    const limit = quarterEnd ? R86B_THRESHOLD * 3 : R86B_THRESHOLD;
    if (r.value <= R86B_THRESHOLD) { months.push({ ...row, status: 'below', explain: `Taxable value ${rupee(r.value)} is not above ₹50 lakh: the rule does not apply.` }); return; }
    if (quarterEnd && r.value <= limit) {
      months.push({ ...row, status: 'quarterly_unknown', explain: `Quarterly GSTR-3B of ${rupee(r.value)}: a month of the quarter may have been above ₹50 lakh, which the quarterly return cannot show. Checked against the quarter: not carried.` });
      gaps.push(`${base.label}: quarterly return, month-wise value not known`);
      crossed = true;
      return;
    }
    crossed = true;
    if (r.cashPaid === null) {
      months.push({ ...row, status: 'no_split', explain: 'The pulled GSTR-3B has no 6.1 payment totals: pull it again on Portal data.' });
      gaps.push(`${base.label}: GSTR-3B pulled without its payment totals`);
      return;
    }
    if (outTax <= 0) { months.push({ ...row, status: 'within', explain: 'No output tax this month.' }); return; }
    const year = exceptions.find((e) => e.scope === 'year' && e.met === true);
    if (year) { months.push({ ...row, status: 'year_exception', explain: `Above ₹50 lakh, but the restriction does not apply: ${year.label}.` }); return; }
    const pct = cumOut > 0 ? (cumCash / cumOut) * 100 : 0;
    if (cumCash > cumOut * (1 - R86B_ITC_SHARE)) {
      months.push({ ...row, status: 'cumulative_cash', explain: `Above ₹50 lakh, but cash paid ${pct.toFixed(2)}% of the output tax from April to this month, more than 1% (exception (d)).` });
      return;
    }
    const short = r2(Math.max(0, itcUsed - outTax * R86B_ITC_SHARE));
    if (short <= 0.005) {
      months.push({ ...row, status: 'within', explain: `Above ₹50 lakh; cash paid ${rupee(cashUsed)}, at least 1% of the output tax.` });
      return;
    }
    // The shortfall is the month's own (an excess of cash in a later month does not pay an earlier one), split
    // over the heads in the proportion of their output tax.
    const k1 = short / outTax;
    const shortfall = roundT(T(r.outTax.i * k1, r.outTax.c * k1, r.outTax.s * k1, r.outTax.x * k1));
    const line = interestLine({
      key: `r86b-${m}`, label: `${base.label}: Rule 86B shortfall in cash`, base: shortfall, fromMs: dueOf(period, quarterEnd),
      fromNote: `${period} GSTR-3B due date`, to,
    });
    interestLines.push(line);
    const interestDays = line.days;
    const interest = line.interest;
    months.push({
      ...row, status: 'short', shortfall, interestDays, interest,
      explain: `Taxable value ${rupee(r.value)} above ₹50 lakh; ${rupee(itcUsed)} of ${rupee(outTax)} output tax paid from the credit ledger, cash ${rupee(cashUsed)} below the 1% (${rupee(outTax * 0.01)}); cash to April only ${pct.toFixed(2)}%. Short in cash: ${rupee(short)}.`,
    });
  });

  const shortfall = roundT(add(...months.map((m) => m.shortfall)));
  const interest = roundT(add(...months.map((m) => m.interest)));
  const yearException = exceptions.find((e) => e.scope === 'year' && e.met === true) ?? null;
  const shortMonths = months.filter((m) => m.status === 'short');
  const summary = !loaded ? 'Reading the GSTR-3Bs pulled from the portal…'
    : !crossed ? 'No month’s taxable value was above ₹50 lakh: Rule 86B did not apply in the year.'
    : yearException ? `Rule 86B does not apply in the year: ${yearException.label.replace(/^\([a-e/ ]+\) /, '')}.`
    : shortMonths.length
      ? `${shortMonths.length === 1 ? '1 month' : `${shortMonths.length} months`} above ₹50 lakh paid less than 1% of the output tax in cash: ${rupee(total(shortfall))} short in cash, with ${rupee(total(interest))} interest u/s 50 to ${fmtDay(interestTo)}.`
      : 'Every month above ₹50 lakh paid at least 1% of its output tax in cash, or was covered by an exception.';
  const clientDecision = input.clientDecision ?? null;
  const hasShort = total(shortfall) > 0.005 || total(interest) > 0.005;
  const summaryOut = loaded && hasShort && clientDecision
    ? `${summary} Not carried to Payables: the client chose not to pay it (mail of ${clientDecision.mailDate} from ${clientDecision.mailFrom}). This is the client's decision, not an exception of Rule 86B; the liability stays as worked here.`
    : summary;
  return {
    months, exceptions, yearException, crossed, shortfall, interest, interestTo, interestToEntered: to.entered, interestLines,
    needsEntityAi: ent.needsAi && crossed && !yearException && shortMonths.length > 0,
    gaps, summary: summaryOut, loaded,
    clientDecision, carried: hasShort && !clientDecision,
  };
}

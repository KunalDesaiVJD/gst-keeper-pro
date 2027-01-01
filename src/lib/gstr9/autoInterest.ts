// Interest u/s 50 the working finds by itself for Payables (Kunal, 1 Jan 2027, docs/GSTR9_9C_WORKINGS.md §81).
// Until then only Rules 42 / 43 / 86B, the carpet working and write-offs carried interest. Here:
//
//  late3bInterest  A GSTR-3B filed after its due date: interest on the tax it paid in CASH only, less what lay in the
//                  electronic cash ledger from the due date to the filing (s.50(1) proviso, rule 88B(1)), less the
//                  interest the GSTR-3Bs paid (Table 5.1).
//  outInterest     Output tax and RCM the month's GSTR-3B left out, paid in a later GSTR-3B or still payable: on the
//                  WHOLE tax, whatever lay in either ledger (rule 88B(2); the cash-only relief is for supplies
//                  declared in that period's own return).
//  cg186Interest   The s.18(6) amount not paid with the return of the month of sale: the same.
//  itcInterest     Excess ITC: only from the day, and to the extent, the credit ledger (IGST, CGST, SGST together,
//                  cess left out) fell below the wrong credit (s.50(3), rule 88B(3), Circular 192/04/2023).
//
// The same credit ledger test is applied to the Rule 42 / 43 and carpet short months. What a ledger not pulled leaves
// unknown is said, never filled in. Pure: computeWorkings() hands it everything.

import {
  daysBetween, dayMs, hasTax, interestLine, interestOn, isoDate, isoOfMs, resolveInterestTo, type InterestLine, type InterestTo,
} from './interest50';
import { gstr3bDueMs, periodNo, periodPlus } from './gstr3bDue';
import { lateReversalInterest, type ReversalPeriod } from './lateReversal';
import { cashHeldFrom, readCreditLedger, type LedgerRow } from './ledgerBalance';
import type { PulledMonths } from './ledgerMonths';
import { FY_MONTHS, type MonthKey, type Tax } from './types';

/** Workings locked before this keep their payable while locked; the interest is shown beside it, not added. */
export const INTEREST_AUTO_FROM = '2027-01-01T09:30:00Z';
export function interestAutoLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  return !period.locked_at || new Date(period.locked_at).getTime() < new Date(INTEREST_AUTO_FROM).getTime();
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const nil = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const each = (f: (h: keyof Tax) => number): Tax => ({ i: f('i'), c: f('c'), s: f('s'), x: f('x') });
const sum = (...ts: Tax[]): Tax => each((h) => r2(ts.reduce((s, t) => s + t[h], 0)));
const total = (t: Tax) => r2(t.i + t.c + t.s + t.x);
const pos = (t: Tax) => each((h) => Math.max(0, r2(t[h])));
/** Interest within this of what the returns paid is their rounding, not a shortfall. */
const ROUNDING = 5;

// ------------------------------------------------------------------ inputs

/** One filed GSTR-3B (gst_filed_returns), this FY's, the March before it and those after it. */
export interface InterestReturn {
  period: string;
  filedOn: string | null;
  /** 3.1(a) + 3.1(b) tax, and 3.1(d). */
  outTax: Tax;
  rcm: Tax;
  /** Table 5.1: interest per head, late fee in all. */
  interestPaid: Tax;
  lateFee: number;
  /** Table 6.1: everything paid in cash; null when the pull holds no payment. */
  cashPaid: number | null;
}
export interface InterestSources {
  returns: InterestReturn[];
  cash: LedgerRow[] | null;
  credit: LedgerRow[] | null;
  /** Each ledger's months pulled whole, so "no entries" is told from "not pulled". */
  pulled?: { cash: PulledMonths; credit: PulledMonths };
  /** When they were read (ISO). */
  readAt: string;
}

export type InterestKey = 'late3bInterest' | 'outInterest' | 'cg186Interest' | 'itcInterest';
export const INTEREST_SIDE: Record<InterestKey, 'output' | 'input'> = {
  late3bInterest: 'output', outInterest: 'output', cg186Interest: 'input', itcInterest: 'input',
};
export const AUTO_INTEREST_LABEL: Record<InterestKey, string> = {
  late3bInterest: 'Interest u/s 50 on GSTR-3Bs filed late: tax paid in cash, less interest already paid in the GSTR-3Bs',
  outInterest: 'Interest u/s 50 on output tax and RCM paid after the month they were due, or still to be paid',
  cg186Interest: 'Interest u/s 50 on the capital goods s.18(6) shortfall, from the month of sale',
  itcInterest: 'Interest u/s 50(3) on excess ITC, from the day the credit was used',
};

export interface BooksMonth { key: string; label: string; period: string; books: Tax; paid: Tax }
export interface PaidOn { iso: string | null; tax: Tax; note: string }

export interface AutoInterestInput {
  financialYear: string;
  gstin?: string | null;
  interestTo?: string | null;
  quarterlyEnds: MonthKey[];
  src: InterestSources;
  tolerance: number;
  /** Books vs GSTR-3B of each return, output tax and RCM apart; `paid` is the GSTR-3B's. */
  out: BooksMonth[];
  rcm: BooksMonth[];
  /** Output tax and RCM Payables still carries (no interest in it, nothing twice), and the set-offs of that side. */
  outDue: Tax;
  outPaid: PaidOn[];
  cg: Array<{ key: string; label: string; soldOn: string | null; tax: Tax }>;
  /** ITC per return: `books` the ITC the client may take, `paid` what the GSTR-3B claimed. */
  itc: BooksMonth[];
  itcDue: Tax;
  inPaid: PaidOn[];
  /** All tax of each side: a set-off is shared over it. */
  outputTax: Tax;
  inputTax: Tax;
  /** Rule 42 / 43 / carpet interest lines, to be tested against the credit ledger. */
  tested: Array<{ key: string; lines: InterestLine[] }>;
}

export interface AutoLine {
  key: InterestKey;
  value: Tax;
  lines: InterestLine[];
  /** What the figure rests on, said under it. */
  notes: string[];
}
/** The cash ledger balance each late GSTR-3B was tested against. */
export interface CashUsed { period: string; due: string; filed: string; cash: number; balance: number | null; on: string | null; used: number; why: string | null }
/** The lowest credit ledger balance (IGST + CGST + SGST) over the days wrong credit was tested. */
export interface CreditUsed { from: string; to: string; balance: number; on: string }

export interface AutoInterest {
  cashUsed: CashUsed[];
  creditUsed: CreditUsed | null;
  lines: AutoLine[];
  /** Interest the working cannot settle without a pull: the most it can be, and what is missing. */
  waiting: Array<{ key: InterestKey; label: string; value: Tax }>;
  /** Rule 42 / 43 / carpet lines after the credit ledger test; null = not tested, left as they were. */
  tested: Record<string, { lines: InterestLine[]; value: Tax }> | null;
  /** Why the credit ledger could not be read, when it matters. */
  creditWhy: string | null;
  /** Interest the GSTR-3Bs paid above what the working finds. */
  paidMore: Tax;
  /** What a pull would settle. */
  missing: { cash: string[]; credit: string[]; returns: string[] };
}

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nameOf = (p: string) => `${MONTH[Number(p.slice(0, 2)) - 1]} ${p.slice(3)}`;
const dmy = (iso: string) => iso.split('-').reverse().join('-');
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ------------------------------------------------------------------- pieces

/** `amount` over the heads: RCM first (only cash can pay it), the rest in proportion to the output tax. */
function splitCash(amount: number, rcm: Tax, out: Tax): Tax {
  const part = (v: number, by: Tax): Tax => {
    const t = total(by);
    if (!(t > 0) || !(v > 0)) return nil();
    const res = each((h) => r2((v * by[h]) / t));
    const big = HEADS.reduce((a, h) => (by[h] > by[a] ? h : a), 'i' as keyof Tax);
    res[big] = r2(res[big] + v - total(res));
    return res;
  };
  const r = Math.min(amount, total(pos(rcm)));
  const rest = r2(amount - r);
  const o = pos(out);
  return sum(part(r, pos(rcm)), rest > 0 ? (total(o) > 0 ? part(rest, o) : part(rest, { i: 1, c: 0, s: 0, x: 0 })) : nil());
}

interface OpenTax { key: string; label: string; base: Tax; fromMs: number; fromNote: string; period: string }

/** The open months made to agree with what is still payable: the earliest are met first, the rest is dated March. */
function fitToDue(open: OpenTax[], due: Tax, rest: Omit<OpenTax, 'base'>): OpenTax[] {
  const left = pos(due);
  const kept = [...open].reverse().map((o) => {
    const base = each((h) => { const v = r2(Math.min(o.base[h], left[h])); left[h] = r2(left[h] - v); return v; });
    return { ...o, base };
  }).reverse().filter((o) => hasTax(o.base));
  return hasTax(left) ? [...kept, { ...rest, base: left }] : kept;
}

/** Each open tax to the day a set-off paid it, oldest first; the rest to the interest date. */
function toPayment(open: OpenTax[], paid: PaidOn[], share: Tax, to: InterestTo): Array<OpenTax & { to: InterestTo; paidNote: string | null }> {
  const pays = paid.filter((p) => isoDate(p.iso)).sort((a, b) => a.iso!.localeCompare(b.iso!))
    .map((p) => ({ ...p, left: each((h) => r2(Math.max(0, p.tax[h]) * Math.min(1, Math.max(0, share[h])))) }));
  const out: Array<OpenTax & { to: InterestTo; paidNote: string | null }> = [];
  open.forEach((o) => {
    const left = { ...o.base };
    pays.forEach((p, k) => {
      const part = each((h) => { const v = r2(Math.min(left[h], p.left[h])); left[h] = r2(left[h] - v); p.left[h] = r2(p.left[h] - v); return v; });
      if (hasTax(part)) out.push({ ...o, key: `${o.key}-p${k}`, base: part, to: { iso: p.iso!, ms: dayMs(p.iso!), entered: true }, paidNote: p.note });
    });
    if (hasTax(left)) out.push({ ...o, base: left, to, paidNote: null });
  });
  return out;
}

// --------------------------------------------------------- credit ledger test

interface Claim { key: string; label: string; base: Tax; from: number; active: string; to: string; settled?: boolean }

/** Interest on wrong credit only from the day, and to the extent, the credit ledger fell below it. */
function utilised(claims: Claim[], ledger: { opening: number; events: Array<{ date: string; debit: boolean; balance: number; period: string | null; returnPayment: boolean }> }, dueOf: (p: string) => number): Map<string, InterestLine[]> {
  const t3 = (t: Tax) => r2(t.i + t.c + t.s);
  const state = [...claims].sort((a, b) => a.active.localeCompare(b.active) || a.from - b.from)
    .map((c) => ({ c, used: 0, parts: [] as Array<{ amount: number; from: number; note: string }> }));
  const test = (day: string, balance: number, from: number, note: string) => {
    const live = state.filter((s) => s.c.active <= day && day < s.c.to && t3(s.c.base) > 0);
    let need = r2(live.reduce((n, s) => n + t3(s.c.base) - s.used, 0) - Math.max(0, balance));
    for (const s of live) {
      if (need <= 0.005) break;
      const a = r2(Math.min(need, t3(s.c.base) - s.used));
      if (!(a > 0)) continue;
      s.used = r2(s.used + a);
      need = r2(need - a);
      s.parts.push({ amount: a, from, note });
    }
  };
  const days = [...new Set([...state.map((s) => s.c.active), ...ledger.events.map((e) => e.date)])].sort();
  let bal = ledger.opening;
  days.forEach((d) => {
    ledger.events.filter((e) => e.date === d).forEach((e) => {
      bal = e.balance;
      if (!e.debit) return;
      const by = e.returnPayment && e.period;
      test(d, e.balance, by ? Math.min(dueOf(e.period!), dayMs(d)) : dayMs(d), by ? `credit used in the ${e.period} GSTR-3B` : 'credit used that day');
    });
    test(d, bal, dayMs(d), 'credit used that day');
  });
  return new Map(state.map(({ c, parts, used }) => {
    const all = t3(c.base);
    const to = { iso: c.to, ms: dayMs(c.to), entered: true };
    const lines: InterestLine[] = parts.map((p, k) => ({
      ...interestLine({ key: `${c.key}-u${k}`, label: c.label, base: each((h) => r2((c.base[h] * p.amount) / all)), fromMs: p.from, fromNote: p.note, to }),
      ...(c.settled ? { settled: true } : {}),
    }));
    const left = r2(all - used);
    if (left > 0.005) lines.push(interestLine({ key: `${c.key}-nu`, label: `${c.label}: lay unused in the credit ledger`, base: each((h) => r2((c.base[h] * left) / all)), fromMs: c.from, fromNote: 'GSTR-3B due date', to, notUtilised: true }));
    return [c.key, lines];
  }));
}

// -------------------------------------------------------------------- the year

export function computeAutoInterest(x: AutoInterestInput): AutoInterest {
  const start = Number(x.financialYear.slice(0, 4));
  const march = `03/${start + 1}`;
  const quarterly = (p: string) => x.quarterlyEnds.includes(FY_MONTHS[(Number(p.slice(0, 2)) + 8) % 12]);
  const dueOf = (p: string) => gstr3bDueMs(p, quarterly(p), x.gstin);
  const held = new Map(x.src.returns.map((r) => [r.period, r]));
  const filedOf = (p: string): string | null => { const f = held.get(p)?.filedOn; return isoDate(f) ? f : null; };
  // The GSTR-9 due date, as Rule 86B: a figure to show, recomputed to the day paid by the interest date.
  const to = resolveInterestTo(x.interestTo, Date.UTC(start + 1, 11, 31));
  const inFy = (p: string) => periodNo(p) >= start * 100 + 4 && periodNo(p) <= (start + 1) * 100 + 3;
  const missing: AutoInterest['missing'] = { cash: [], credit: [], returns: [] };
  const waiting: AutoInterest['waiting'] = [];
  const lines: AutoLine[] = [];

  // 1. GSTR-3Bs filed late.
  const returns = [...x.src.returns].sort((a, b) => periodNo(a.period) - periodNo(b.period));
  const noRelief: string[] = [];
  const noPayment: string[] = [];
  const cashUsed: CashUsed[] = [];
  const late: Array<{ period: string; line: InterestLine; left: Tax; less: InterestLine[] }> = [];
  returns.forEach((r) => {
    const filed = filedOf(r.period);
    const due = dueOf(r.period);
    if (!filed || dayMs(filed) <= due) return;
    if (r.cashPaid === null) { if (inFy(r.period) && total(sum(r.outTax, r.rcm)) > 0) noPayment.push(r.period); return; }
    const cash = r2(r.cashPaid - total(r.interestPaid) - r.lateFee);
    if (cash < 1) return;
    const lay = cashHeldFrom(x.src.cash, isoOfMs(due), filed);
    if (!lay.ok && inFy(r.period)) { noRelief.push(r.period); for (let m = periodPlus(r.period, 1); periodNo(m) <= Number(filed.slice(0, 4)) * 100 + Number(filed.slice(5, 7)); m = periodPlus(m, 1)) missing.cash.push(m); }
    const relief = lay.ok ? Math.min(cash, lay.balance) : 0;
    cashUsed.push({ period: r.period, due: isoOfMs(due), filed, cash, balance: lay.ok ? lay.balance : null, on: lay.ok ? lay.on : null, used: relief, why: lay.ok === false ? lay.why : null });
    const base = splitCash(r2(cash - relief), r.rcm, r.outTax);
    if (!hasTax(base)) return;
    const line: InterestLine = {
      ...interestLine({
        key: `late-${r.period}`, base, fromMs: due, fromNote: `${r.period} GSTR-3B due date`, to: resolveInterestTo(filed, due),
        label: `${nameOf(r.period)} GSTR-3B filed ${daysBetween(due, dayMs(filed))} day(s) late: tax paid in cash ${inr(cash)}${lay.ok ? `, less ${inr(relief)} that lay in the cash ledger from the due date` : ', cash ledger balance not known'}`,
      }),
      settled: true,
    };
    late.push({ period: r.period, line, left: { ...line.interest }, less: [] });
  });
  // The interest the GSTR-3Bs paid: the portal puts a late return's interest in the next GSTR-3B, so each payment goes
  // to the oldest late return up to its own period; what is left goes to tax declared late.
  const pool = returns.map((r) => ({ period: r.period, filed: filedOf(r.period), left: pos(r.interestPaid) })).filter((p) => hasTax(p.left));
  const lessLine = (key: string, p: { period: string; filed: string | null }, took: Tax): InterestLine => ({
    key, label: `Less: interest paid in the ${nameOf(p.period)} GSTR-3B (Table 5.1)`, base: nil(), from: p.filed ?? isoOfMs(dueOf(p.period)), fromNote: 'paid',
    to: p.filed ?? isoOfMs(dueOf(p.period)), days: 0, rate: 0.18, interest: each((h) => (took[h] ? -took[h] : 0)), less: true,
  });
  pool.forEach((p) => late.filter((l) => periodNo(l.period) <= periodNo(p.period)).forEach((l) => {
    const took = each((h) => Math.min(l.left[h], p.left[h]));
    HEADS.forEach((h) => { l.left[h] = r2(l.left[h] - took[h]); p.left[h] = r2(p.left[h] - took[h]); });
    // The heads of the cash tax are worked out in proportion, so a payment of one head answers another's here.
    HEADS.forEach((a) => HEADS.forEach((b) => {
      const v = r2(Math.min(l.left[a], p.left[b]));
      if (!(v > 0)) return;
      l.left[a] = r2(l.left[a] - v); p.left[b] = r2(p.left[b] - v); took[a] = r2(took[a] + v);
    }));
    if (hasTax(took)) l.less.push(lessLine(`${l.line.key}-less-${p.period}`, p, took));
  }));
  // Is the return that would carry the interest held? Without it, paid or not cannot be told.
  const nextOf = (p: string) => periodPlus(p, quarterly(p) ? 3 : 1);
  const lateOpen = late.filter((l) => inFy(l.period) && total(l.left) > ROUNDING);
  const unseen = lateOpen.filter((l) => !held.has(nextOf(l.period)));
  const known = lateOpen.filter((l) => held.has(nextOf(l.period)));
  const reliefNote = (ps: string[]) => `Cash ledger not pulled for ${ps.map(nameOf).join(', ')}: the interest is on the whole cash tax, the most it can be. Pull the cash ledger to take off what lay there from the due date.`;
  if (known.length) {
    const ls = known.flatMap((l) => [l.line, ...l.less]);
    const nr = known.filter((l) => noRelief.includes(l.period)).map((l) => l.period);
    lines.push({ key: 'late3bInterest', value: sum(...ls.map((l) => l.interest)), lines: ls, notes: nr.length ? [reliefNote(nr)] : [] });
  }
  if (unseen.length) {
    const need = [...new Set(unseen.map((l) => nextOf(l.period)))];
    missing.returns.push(...need);
    waiting.push({ key: 'late3bInterest', value: sum(...unseen.map((l) => l.left)), label: `Interest on the late GSTR-3B of ${unseen.map((l) => nameOf(l.period)).join(', ')}: it may have been paid in the GSTR-3B of ${need.map(nameOf).join(', ')}, which is not pulled` });
  }
  if (noPayment.length) {
    missing.returns.push(...noPayment);
    waiting.push({ key: 'late3bInterest', value: nil(), label: `Interest on the late GSTR-3B of ${noPayment.map(nameOf).join(', ')}: its tax paid in cash is not in the pull, pull the GSTR-3B again` });
  }

  // 2. Output tax and RCM declared late, or still to be paid: the whole tax.
  const marchRest = { key: 'rest', label: 'Payable not seen in any one month: counted from the March return, the latest it can be', fromMs: dueOf(march), fromNote: `${march} GSTR-3B due date`, period: march };
  const monthsOf = (list: BooksMonth[]): ReversalPeriod[] => list.map((m) => {
    const same = HEADS.every((h) => Math.abs(m.books[h] - m.paid[h]) <= x.tolerance + 0.005);
    return { key: m.key, label: m.label, period: m.period, dueMs: dueOf(m.period), filedOn: filedOf(m.period), need: same ? m.paid : m.books, reversed: m.paid, notUtilised: false };
  });
  const settledLate: InterestLine[] = [];
  const open: OpenTax[] = [];
  ([['out', 'output tax not in its GSTR-3B', x.out], ['rcm', 'RCM not in its GSTR-3B', x.rcm]] as const).forEach(([prefix, what, list]) => {
    const ps = monthsOf(list);
    lateReversalInterest(ps, { prefix, what, to }).lines.forEach((ls, k) => ls.forEach((l) => {
      if (l.settled) settledLate.push({ ...l, label: l.label.replace('reversed late in', 'paid late in') });
      else open.push({ key: l.key, label: l.label, base: l.base, fromMs: ps[k].dueMs, fromNote: l.fromNote, period: ps[k].period });
    }));
  });
  open.sort((a, b) => a.fromMs - b.fromMs);
  const shareOf = (t: Tax, all: Tax) => each((h) => (all[h] > 0.005 ? Math.min(1, t[h] / all[h]) : 0));
  const asLines = (list: ReturnType<typeof toPayment>): InterestLine[] => list.map((o) => interestLine({
    key: o.key, label: `${o.label}${o.paidNote ? `, paid by ${o.paidNote}` : ''}`, base: o.base, fromMs: o.fromMs, fromNote: o.fromNote, to: o.to,
  }));
  const outDue = total(pos(x.outDue)) > x.tolerance ? pos(x.outDue) : nil();
  const outLines = [...settledLate.filter((l) => l.days > 0), ...asLines(toPayment(fitToDue(open, outDue, { ...marchRest, key: 'out-rest' }), x.outPaid, shareOf(outDue, x.outputTax), to))];
  const outAll = sum(...outLines.map((l) => l.interest));
  const outLess: InterestLine[] = [];
  const left = { ...outAll };
  pool.forEach((p) => {
    const took = each((h) => Math.min(left[h], p.left[h]));
    if (!hasTax(took)) return;
    HEADS.forEach((h) => { left[h] = r2(left[h] - took[h]); p.left[h] = r2(p.left[h] - took[h]); });
    outLess.push(lessLine(`out-less-${p.period}`, p, took));
  });
  if (total(left) > ROUNDING) lines.push({ key: 'outInterest', value: left, lines: [...outLines, ...outLess], notes: [] });

  // 3. s.18(6).
  const cgTax = sum(nil(), ...x.cg.map((c) => pos(c.tax)));
  if (hasTax(cgTax)) {
    const qEnd = (p: string) => { for (let k = 0; k < 3; k++) { const e = periodPlus(p, k); if (Number(e.slice(0, 2)) % 3 === 0) return quarterly(e) ? e : p; } return p; };
    const items = x.cg.filter((c) => hasTax(c.tax)).map((c): OpenTax => {
      const p = isoDate(c.soldOn) ? qEnd(`${c.soldOn.slice(5, 7)}/${c.soldOn.slice(0, 4)}`) : march;
      return { key: `cg-${c.key}`, label: c.label, base: pos(c.tax), fromMs: dueOf(p), fromNote: `${p} GSTR-3B due date`, period: p };
    }).sort((a, b) => a.fromMs - b.fromMs);
    const ls = asLines(toPayment(items, x.inPaid, shareOf(cgTax, x.inputTax), to));
    const v = sum(...ls.map((l) => l.interest));
    if (hasTax(v)) lines.push({ key: 'cg186Interest', value: v, lines: ls, notes: [] });
  }

  // 4. Excess ITC, and the Rule 42 / 43 / carpet months: against the credit ledger.
  const itcOpen: OpenTax[] = [];
  const itcDue = total(pos(x.itcDue)) > x.tolerance ? pos(x.itcDue) : nil();
  if (hasTax(itcDue)) {
    const ps = monthsOf(x.itc).map((p) => ({ ...p, need: p.reversed, reversed: p.need }));
    lateReversalInterest(ps, { prefix: 'itc', what: 'ITC claimed above the books', to }).lines.forEach((ls, k) => ls.filter((l) => !l.settled).forEach((l) => {
      itcOpen.push({ key: l.key, label: l.label, base: l.base, fromMs: ps[k].dueMs, fromNote: l.fromNote, period: ps[k].period });
    }));
  }
  const itcItems = toPayment(hasTax(itcDue) ? fitToDue(itcOpen, itcDue, { ...marchRest, key: 'itc-rest' }) : [], x.inPaid, shareOf(itcDue, x.inputTax), to);
  const activeDay = (p: string, ms: number) => { const f = filedOf(p); return f ?? isoOfMs(ms); };
  const claims: Claim[] = itcItems.map((o) => ({ key: o.key, label: `${o.label}${o.paidNote ? `, paid by ${o.paidNote}` : ''}`, base: o.base, from: o.fromMs, active: activeDay(o.period, o.fromMs), to: o.to.iso }));
  const testable = (l: InterestLine) => / GSTR-3B due date$/.test(l.fromNote) && l.days > 0 && !l.notUtilised && !l.typed && l.base.x < 0.005;
  x.tested.forEach((t) => t.lines.filter(testable).forEach((l) => {
    const p = l.fromNote.slice(0, 7);
    claims.push({ key: `${t.key}|${l.key}`, label: l.label, base: l.base, from: dayMs(l.from), active: activeDay(p, dayMs(l.from)), to: l.to, settled: l.settled });
  }));
  let creditWhy: string | null = null;
  let tested: AutoInterest['tested'] = null;
  let creditUsed: CreditUsed | null = null;
  if (claims.length) {
    const from = claims.reduce((m, c) => (c.active < m ? c.active : m), claims[0].active);
    const last = claims.reduce((m, c) => (c.to > m ? c.to : m), claims[0].to);
    const until = [last, x.src.readAt.slice(0, 10)].sort()[0];
    const led = readCreditLedger(x.src.credit, from, x.src.pulled?.credit);
    creditWhy = led.ok === false ? led.why : daysBetween(dayMs(led.to), dayMs(until)) > 62 ? `the electronic credit ledger is pulled only up to ${dmy(led.to)}` : null;
    if (creditWhy || led.ok === false) {
      for (let m = `${from.slice(5, 7)}/${from.slice(0, 4)}`; periodNo(m) <= Number(until.slice(0, 4)) * 100 + Number(until.slice(5, 7)); m = periodPlus(m, 1)) missing.credit.push(m);
      const most = sum(nil(), ...itcItems.map((o) => interestOn(o.base, daysBetween(o.fromMs, o.to.ms))));
      if (hasTax(most)) waiting.push({ key: 'itcInterest', value: most, label: `Interest u/s 50(3) on excess ITC, at most: it is due only if the credit was used, and ${creditWhy}` });
    } else {
      const got = utilised(claims, led, dueOf);
      let low = led.events.filter((e) => e.date <= from).pop()?.balance ?? led.opening;
      let on = from;
      led.events.filter((e) => e.date > from && e.date <= until).forEach((e) => { if (e.balance < low) { low = e.balance; on = e.date; } });
      creditUsed = { from, to: led.to < until ? led.to : until, balance: low, on };
      const ls = itcItems.flatMap((o) => got.get(o.key) ?? []);
      const v = sum(nil(), ...ls.map((l) => l.interest));
      if (hasTax(v)) lines.push({ key: 'itcInterest', value: v, lines: ls, notes: [`Tested against the credit ledger pulled up to ${dmy(led.to)}.`] });
      tested = {};
      x.tested.forEach((t) => {
        const ls2 = t.lines.flatMap((l) => (testable(l) ? got.get(`${t.key}|${l.key}`) ?? [l] : [l]));
        tested![t.key] = { lines: ls2, value: sum(nil(), ...ls2.map((l) => l.interest)) };
      });
    }
  }
  const uniq = (a: string[]) => [...new Set(a)].sort((p, q) => periodNo(p) - periodNo(q));
  return {
    lines, waiting, tested, creditWhy, cashUsed, creditUsed,
    paidMore: sum(nil(), ...pool.map((p) => p.left)),
    missing: { cash: uniq(missing.cash), credit: uniq(missing.credit), returns: uniq(missing.returns) },
  };
}

// ------------------------------------------------------------ left out, amended

/**
 * One interest line of Payables left out for good, or its amount typed, by a person with the duty and with a reason
 * (annual_return_interest_overrides, 20270101120000). Kept outside the working's sheets: it stays through every
 * recalculation and pull, and is open on a verified or locked working, until somebody with the duty takes it off.
 */
export interface InterestOverride {
  line: string;
  action: 'exclude' | 'amend';
  amount: Tax | null;
  reason: string;
  /** What the working made it when it was set. */
  computed: Tax;
  byName: string;
  at: string;
}
/** Every interest line of Payables that can be left out or amended. */
export const INTEREST_LINE_KEYS = ['late3bInterest', 'outInterest', 'r86bInterest', 'itcInterest', 'r42Interest', 'r43Interest', 'carpetInterest', 'cg186Interest', 'woffInterest'] as const;
export const isInterestLine = (key: string): boolean => (INTEREST_LINE_KEYS as readonly string[]).includes(key);
export const EXCLUDE_INTEREST_DUTY = 'exclude_annual_interest';
export const AMEND_INTEREST_DUTY = 'amend_annual_interest';

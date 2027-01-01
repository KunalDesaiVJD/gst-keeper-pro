// The electronic credit and cash ledgers as pulled from the portal, read for interest u/s 50 (1 Jan 2027, docs §81).
// A balance is used only where the pulled entries prove it: each entry's running balance must follow from the one
// before it. A gap, or months not pulled, is reported and never filled with a guess. Pure.

import { periodNo, periodOfDay, periodPlus } from './gstr3bDue';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) <= 1;

export interface LedgerRow {
  /** ISO day; null = the month's opening / closing balance row. */
  date: string | null;
  /** MM/YYYY the row was pulled for. */
  month: string;
  debit: boolean | null;
  /** Everything the entry moved, all heads. */
  amount: number;
  /** Running balance after the entry, as the portal shows it. */
  balance: number;
  text: string;
  pulledAt: string | null;
}

// ------------------------------------------------------------ credit ledger

export interface CreditEvent {
  date: string;
  debit: boolean;
  /** IGST + CGST + SGST balance after the entry (cess left out: Circular 192/04/2023). */
  balance: number;
  /** MM/YYYY the entry is for, when the portal says so. */
  period: string | null;
  /** Tax paid through a return. */
  returnPayment: boolean;
}
export type CreditLedger =
  | { ok: true; from: string; to: string; opening: number; events: CreditEvent[] }
  | { ok: false; why: string };

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The ten figures a credit ledger row ends with: amounts, then balances (IGST, CGST, SGST, Cess, Total). */
function tail(text: string): number[] | null {
  const t = text.replace(/\s+/g, ' ').trim().split(' ');
  const nums: number[] = [];
  for (let k = t.length - 1; k >= 0 && nums.length < 10; k--) {
    if (!/^-?[\d,]+(\.\d+)?$/.test(t[k])) break;
    nums.unshift(Number(t[k].replace(/,/g, '')));
  }
  return nums.length === 10 ? nums : null;
}

/** Same-day entries in the order their running balances follow each other; null when they do not. */
export function chainLedger(rows: LedgerRow[], start: number | null): LedgerRow[] | null {
  const signed = (r: LedgerRow) => (r.debit ? -r.amount : r.amount);
  const tryFrom = (b: number): LedgerRow[] | null => {
    const left = [...rows];
    const out: LedgerRow[] = [];
    let cur = b;
    while (left.length) {
      const k = left.findIndex((r) => near(r2(cur + signed(r)), r.balance));
      if (k < 0) return null;
      cur = left[k].balance;
      out.push(...left.splice(k, 1));
    }
    return out;
  };
  if (start !== null) return tryFrom(start);
  for (const r of rows) {
    const got = tryFrom(r2(r.balance - signed(r)));
    if (got) return got;
  }
  return null;
}

/** The credit ledger from the last entry on or before `from` onwards, when the pulled entries prove it. */
export function readCreditLedger(all: LedgerRow[] | null | undefined, from: string, wholeMonths: Record<string, { at: string | null }> = {}): CreditLedger {
  const rows = (all ?? []).filter((r) => r.date);
  if (!rows.length) return { ok: false, why: 'the electronic credit ledger is not pulled' };
  const seen = new Set<string>();
  const days = new Map<string, LedgerRow[]>();
  rows.forEach((r) => {
    const id = [r.date, r.debit, r.amount, r.balance, r.text.replace(/\s+/g, ' ').trim()].join('|');
    if (seen.has(id)) return;
    seen.add(id);
    days.set(r.date!, [...(days.get(r.date!) ?? []), r]);
  });
  const order = [...days.keys()].sort();
  const before = order.filter((d) => d <= from);
  if (!before.length) return { ok: false, why: `the electronic credit ledger is pulled only from ${fmt(order[0])}; it is needed from ${fmt(from)}` };
  const use = order.slice(before.length - 1);
  let bal: number | null = null;
  let opening = 0;
  const events: CreditEvent[] = [];
  for (const d of use) {
    const got = chainLedger(days.get(d)!, bal);
    if (!got) return { ok: false, why: `the electronic credit ledger pulled has a gap before ${fmt(d)}` };
    for (const r of got) {
      const t = tail(r.text);
      if (!t || !near(t[9], r.balance)) return { ok: false, why: `the cess balance of the ledger entry of ${fmt(d)} could not be read` };
      const bal3 = r2(t[9] - t[8]);
      if (bal === null) opening = r2(bal3 + (r.debit ? 1 : -1) * (t[0] + t[1] + t[2]));
      bal = r.balance;
      const p = /\b([A-Za-z]{3})-(\d{2})\b/.exec(r.text);
      const m = p ? MON.indexOf(p[1].toLowerCase()) : -1;
      events.push({
        date: d, debit: !!r.debit, balance: bal3, period: m < 0 ? null : `${String(m + 1).padStart(2, '0')}/20${p![2]}`,
        returnPayment: /other than reverse charge/i.test(r.text),
      });
    }
  }
  // Months pulled whole after the last entry: nothing moved in them, so the balance stands to their end.
  let to = use[use.length - 1];
  for (let m = periodOfDay(to); wholeMonths[m]?.at; m = periodPlus(m, 1)) {
    const end = new Date(Date.UTC(Number(m.slice(3)), Number(m.slice(0, 2)), 0)).toISOString().slice(0, 10);
    const day = [end, wholeMonths[m].at!.slice(0, 10)].sort()[0];
    if (day > to) to = day;
  }
  return { ok: true, from: use[0], to, opening, events };
}

// -------------------------------------------------------------- cash ledger

export type CashRelief =
  | { ok: true; balance: number; on: string }
  | { ok: false; why: string };

/**
 * The lowest cash ledger balance from the end of the due date to the filing (proviso to rule 88B(1)): what lay there
 * the whole time carries no interest. Every month of the span must be pulled, with its opening balance.
 */
export function cashHeldFrom(all: LedgerRow[] | null | undefined, due: string, filed: string): CashRelief {
  const rows = all ?? [];
  if (!rows.length) return { ok: false, why: 'cash ledger not pulled' };
  const months: string[] = [];
  for (let m = periodOfDay(due); periodNo(m) <= periodNo(periodOfDay(filed)); m = periodPlus(m, 1)) months.push(m);
  const openingOf = (m: string) => rows.find((r) => !r.date && r.month === m && /opening/i.test(r.text));
  for (const m of months) {
    const o = openingOf(m);
    if (!o) return { ok: false, why: `cash ledger of ${m} not pulled` };
    if (o.pulledAt && months[months.length - 1] === m && o.pulledAt.slice(0, 10) < filed) return { ok: false, why: `cash ledger of ${m} was pulled before the filing` };
  }
  // The end-of-day balance; where the day's order cannot be told, its lowest, so the relief is never overstated.
  const dayEnd = (list: LedgerRow[], start: number | null): number => {
    const got = chainLedger(list, start) ?? null;
    return got ? got[got.length - 1].balance : Math.min(...list.map((r) => r.balance));
  };
  const byDay = new Map<string, LedgerRow[]>();
  rows.filter((r) => r.date && months.includes(r.month)).forEach((r) => byDay.set(r.date!, [...(byDay.get(r.date!) ?? []), r]));
  let bal = openingOf(months[0])!.balance;
  let low: { balance: number; on: string } | null = null;
  const days = [...byDay.keys()].sort();
  for (const d of days.filter((x) => x < filed)) {
    const list = byDay.get(d)!;
    if (d > due && !low) low = { balance: bal, on: due };
    const end = dayEnd(list, bal);
    if (d > due) {
      const dayLow = chainLedger(list, bal) ? Math.min(...list.map((r) => r.balance)) : end;
      if (dayLow < low!.balance) low = { balance: dayLow, on: d };
    }
    bal = end;
  }
  if (!low) low = { balance: bal, on: due };
  return { ok: true, balance: Math.max(0, r2(low.balance)), on: low.on };
}

const fmt = (iso: string) => iso.split('-').reverse().join('-');

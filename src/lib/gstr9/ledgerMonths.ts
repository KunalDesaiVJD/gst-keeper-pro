// The electronic cash and credit ledgers month by month: opening, what came in, what went out, closing (docs §89).
// A month nothing moved in reads "no entries" and keeps its balance; a month never pulled reads "not pulled" and has no
// figure. A closing balance is shown only where the entries prove it. Used by Payables, the 9 / 9C papers and the
// Cash Ledger and Credit Ledger reports. Pure.
import { periodNo, periodPlus } from './gstr3bDue';
import { chainLedger, type LedgerRow } from './ledgerBalance';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) <= 1;

/** The last whole pull of each month, from gst_pull_status; empty where it is not kept yet. */
export type PulledMonths = Record<string, { at: string | null; error: string | null }>;

/** held: entries read. none: pulled, nothing moved. gap: entries read, but their balances do not follow. */
export type LedgerMonthState = 'held' | 'none' | 'gap' | 'not_pulled' | 'failed';
export interface LedgerMonth {
  period: string;
  state: LedgerMonthState;
  opening: number | null;
  credits: number;
  debits: number;
  closing: number | null;
  entries: number;
  pulledAt: string | null;
  note: string | null;
}
export const LEDGER_STATE_WORD: Record<LedgerMonthState, string> = {
  held: '', none: 'No entries', gap: 'Entries do not follow: pull again', not_pulled: 'Not pulled', failed: 'Pull failed',
};
export const ledgerStateWords = (m: LedgerMonth): string => [LEDGER_STATE_WORD[m.state], m.note].filter(Boolean).join(': ');

const OPENING = /^\s*opening\s+balance\b/i;
const CLOSING = /^\s*closing\s+balance\b/i;
const FAILED = /^\s*PULL FAILED\s*:?\s*/i;
const signed = (r: LedgerRow) => (r.debit ? -r.amount : r.amount);

/** A month's entries in the order their balances prove, day by day; null where they do not follow. */
function inOrder(rows: LedgerRow[], start: number | null): LedgerRow[] | null {
  const days = new Map<string, LedgerRow[]>();
  const seen = new Set<string>();
  rows.forEach((r) => {
    const id = [r.date, r.debit, r.amount, r.balance, r.text.replace(/\s+/g, ' ').trim()].join('|');
    if (seen.has(id)) return;
    seen.add(id);
    days.set(r.date!, [...(days.get(r.date!) ?? []), r]);
  });
  let bal = start;
  const out: LedgerRow[] = [];
  for (const d of [...days.keys()].sort()) {
    const got = chainLedger(days.get(d)!, bal);
    if (!got) return null;
    out.push(...got);
    bal = got[got.length - 1].balance;
  }
  return out;
}

export function ledgerMonths(all: LedgerRow[] | null | undefined, months: string[], pulled: PulledMonths = {}): LedgerMonth[] {
  const rows = all ?? [];
  const list = [...months].sort((a, b) => periodNo(a) - periodNo(b)).map((period): LedgerMonth => {
    const mine = rows.filter((r) => r.month === period);
    const failed = mine.find((r) => FAILED.test(r.text));
    const good = mine.filter((r) => r !== failed && !FAILED.test(r.text));
    const open = good.find((r) => !r.date && OPENING.test(r.text));
    const close = good.find((r) => !r.date && CLOSING.test(r.text));
    const entries = good.filter((r) => r.date);
    const p = pulled[period];
    const at = p?.at ?? good.reduce<string | null>((a, r) => (r.pulledAt && (!a || r.pulledAt > a) ? r.pulledAt : a), null);
    const m: LedgerMonth = { period, state: 'held', opening: open ? open.balance : null, credits: 0, debits: 0, closing: null, entries: entries.length, pulledAt: at, note: null };
    const err = p?.error ?? (failed ? failed.text.replace(FAILED, '').trim() || 'no reason given' : null);
    if (!entries.length) {
      if (open || close || p?.at) {
        const b = open?.balance ?? close?.balance ?? null;
        return { ...m, state: 'none', opening: b, closing: b, note: err ? `a later pull failed (${err})` : null };
      }
      return err ? { ...m, state: 'failed', note: err } : { ...m, state: 'not_pulled' };
    }
    const order = inOrder(entries, open ? open.balance : null);
    m.credits = r2((order ?? entries).reduce((s, r) => s + (r.debit ? 0 : r.amount), 0));
    m.debits = r2((order ?? entries).reduce((s, r) => s + (r.debit ? r.amount : 0), 0));
    if (err) m.note = `a later pull failed (${err})`;
    if (!order) return { ...m, state: 'gap', closing: close ? close.balance : null };
    m.opening = open ? open.balance : r2(order[0].balance - signed(order[0]));
    m.closing = order[order.length - 1].balance;
    if (close && !near(close.balance, m.closing)) return { ...m, state: 'gap', closing: close.balance };
    return m;
  });
  // A month pulled without a balance row: nothing moved, so the balance is its neighbour's. One never pulled stays unknown.
  list.forEach((m, k) => {
    const before = list[k - 1];
    if (!before || before.closing === null || periodPlus(before.period, 1) !== m.period) return;
    if (m.state === 'none' && m.opening === null) { m.opening = before.closing; m.closing = before.closing; }
  });
  for (let k = list.length - 2; k >= 0; k--) {
    const m = list[k];
    const after = list[k + 1];
    if (m.state === 'none' && m.closing === null && after.opening !== null && periodPlus(m.period, 1) === after.period) { m.opening = after.opening; m.closing = after.opening; }
  }
  list.forEach((m, k) => {
    const before = list[k - 1];
    if ((m.state === 'held' || m.state === 'none') && before && before.closing !== null && m.opening !== null && periodPlus(before.period, 1) === m.period && !near(before.closing, m.opening)) {
      m.state = 'gap';
      m.note = `opens with ${m.opening.toLocaleString('en-IN')}, the month before closed with ${before.closing.toLocaleString('en-IN')}`;
    }
  });
  return list;
}

/** The latest balance the months prove, and its month. */
export const latestBalance = (list: LedgerMonth[]): { period: string; balance: number } | null => {
  const m = [...list].reverse().find((x) => x.closing !== null && x.state !== 'gap');
  return m ? { period: m.period, balance: m.closing! } : null;
};
export const notPulled = (list: LedgerMonth[]): string[] => list.filter((m) => m.state === 'not_pulled' || m.state === 'failed').map((m) => m.period);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const ledgerMonthName = (p: string): string => `${MON[Number(p.slice(0, 2)) - 1]} ${p.slice(3)}`;

export interface LedgerBook { cash: LedgerMonth[]; credit: LedgerMonth[] }
/** Both ledgers over the months the interest reads. */
export const ledgerBook = (src: { cash: LedgerRow[] | null; credit: LedgerRow[] | null; pulled?: { cash: PulledMonths; credit: PulledMonths } }, months: string[]): LedgerBook => ({
  cash: ledgerMonths(src.cash, months, src.pulled?.cash),
  credit: ledgerMonths(src.credit, months, src.pulled?.credit),
});

/** The March before the FY up to this month (at most the September after the next FY). */
export function interestPeriods(financialYear: string, today = new Date()): string[] {
  const y = Number(financialYear.slice(0, 4));
  const last = Math.min(today.getFullYear() * 100 + today.getMonth() + 1, (y + 2) * 100 + 9);
  const out: string[] = [];
  for (let p = `03/${y}`; periodNo(p) <= last; p = periodPlus(p, 1)) out.push(p);
  return out;
}

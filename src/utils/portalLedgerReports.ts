// The 3 remaining Ledger reports. Credit Ledger (full transaction detail —
// distinct from the existing opening-balance-only "Credit Ledger — All
// Clients"/"— One Client" reports on this Hub) reads
// gst_credit_ledger_transactions; the Liability Ledger and the Cash Ledger
// read gst_liability_ledger_entries and gst_cash_ledger_entries. All three are
// filled by the extension's pulls.
//
// The reference number, return period, interest, late fee, penalty and other
// amounts came with a later release: a database or a pull without them still
// builds the report, which says they were not read. A row a failed pull left
// ("PULL FAILED: …") is never an entry: it is said as a problem.
//
// Each covers a financial year of monthly pulls, so the rows are put in the
// ledger's own order by ./ledgerOrder (month by month, each month's Opening
// Balance first and Closing Balance last, one day's entries in the order
// their running balances prove), and every row names its month: the tables
// keep no sequence of their own, and a balance row has no date to say which
// month it closes.

import { supabase } from '@/integrations/supabase/client';
import type { ReportSheet, ReportTable, RowKind, RowTone } from './allClientsReports';
import { fyMonthsForKey, formatMonthLabel } from './allClientsReports';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { readOptional } from '@/lib/optionalColumns';
import { withNotes } from './pullState';
import { pulledMonths } from '@/lib/gstr9/interestLoad';
import { ledgerMonths, ledgerStateWords, notPulled } from '@/lib/gstr9/ledgerMonths';
import { periodNo } from '@/lib/gstr9/gstr3bDue';
import type { LedgerRow } from '@/lib/gstr9/ledgerBalance';
import { todayIST } from '@/lib/gstr9/filedStatus';
import { creditLedgerDetails, orderLedger, readCreditLedgerText, type LedgerLine, type LedgerOrderOptions, type UnsettledDay } from './ledgerOrder';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m && +m[2] >= 1 && +m[2] <= 12 ? `${m[3]}-${MON[+m[2] - 1]}-${m[1]}` : iso;
};

const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

/**
 * The subtitle's word on days the balances could not order, so a reader
 * cross-checking against the portal knows which days to look at. Empty when
 * every day was settled.
 */
const unsettledNote = (days: UnsettledDay[]): string => {
  if (!days.length) return '';
  const named = days.slice(0, 3).map((d) => dayLabel(d.date)).join(', ');
  return `Same-day order: ${days.length} ${days.length === 1 ? 'day' : 'days'} the running balance does not put in one order (${named}${days.length > 3 ? ', …' : ''}), listed as the portal gave them unless the balances fit another order better`;
};

type LedgerTable = 'gst_credit_ledger_transactions' | 'gst_liability_ledger_entries' | 'gst_cash_ledger_entries';

/**
 * A client's rows of a year. No order is asked of the database: the rows are
 * ordered below, and the order they come back in (as the pull wrote them) is
 * only the last tie-break. Past one page they are read again in pages, which
 * need an order of their own.
 */
const readLedger = async <R,>(table: LedgerTable, base: string, optional: readonly string[], clientId: string, months: string[]): Promise<R[]> =>
  readOptional(table, base, optional, async (cols) => {
    const { data, error } = await supabase.from(table).select(cols).eq('client_id', clientId).in('period_month', months);
    if (error) throw error;
    if ((data?.length ?? 0) < 1000) return (data ?? []) as unknown as R[];
    return fetchAllRows<R>(table, cols, (q) => q.eq('client_id', clientId).in('period_month', months).order('id'));
  });

const FAILED_RE = /^\s*PULL FAILED\s*:?\s*/i;

/** The entries, and what the rows a failed pull left say. */
const splitFailed = <R extends { period_month: string; description: string | null }>(rows: R[]): { entries: R[]; problem: string | null } => {
  const failed = rows.filter((r) => FAILED_RE.test(r.description ?? ''));
  if (!failed.length) return { entries: rows, problem: null };
  const named = failed.map((r) => `${formatMonthLabel(r.period_month)} (${(r.description ?? '').replace(FAILED_RE, '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'no reason given'})`);
  return {
    entries: rows.filter((r) => !failed.includes(r)),
    problem: `the pull of ${[...new Set(named)].slice(0, 4).join('; ')} did not complete, so ${failed.length === 1 ? 'that month' : 'those months'} may be short: pull again`,
  };
};

// ─────────────────── Month-wise balance ───────────────────────────────────

export const MONTH_SHEET = 'Month-wise balance';

/**
 * Opening, in, out and closing of each month to date, as the entries prove them:
 * a month nothing moved in reads "No entries", one never pulled "Not pulled"
 * (the same reading as the interest on GSTR-9 / 9C Payables, ledgerMonths.ts).
 */
const monthSheet = async (area: 'cash_ledger' | 'credit_ledger', clientId: string, months: string[], rows: LedgerRow[]): Promise<ReportSheet> => {
  const now = Number(todayIST().slice(0, 7).replace('-', ''));
  const list = ledgerMonths(rows, months.filter((m) => periodNo(m) <= now), await pulledMonths(area, clientId));
  const first = list.find((m) => m.opening !== null);
  const last = [...list].reverse().find((m) => m.closing !== null);
  const whole = !!list.length && list.every((m) => m.state === 'held' || m.state === 'none');
  const sum = (k: 'credits' | 'debits') => Math.round(list.reduce((a, m) => a + m[k], 0) * 100) / 100;
  const tones = list.map((m): RowTone | null => (m.state === 'held' ? 'good' : m.state === 'none' ? 'info' : m.state === 'not_pulled' ? 'warn' : 'bad'));
  const gone = notPulled(list);
  return {
    name: MONTH_SHEET, title: 'Month-wise opening and closing balance',
    headers: ['Month', 'Opening', 'Credited', 'Debited', 'Closing', 'Entries', 'Status'],
    rows: [
      ...list.map((m): (string | number)[] => {
        const unread = m.state === 'not_pulled' || m.state === 'failed';
        return [formatMonthLabel(m.period), m.opening ?? '', unread ? '' : m.credits, unread ? '' : m.debits, m.closing ?? '', unread ? '' : m.entries, ledgerStateWords(m) || 'Held'];
      }),
      // A total over a gap would read as the year's own.
      ...(whole ? [['TOTAL', first?.opening ?? '', sum('credits'), sum('debits'), last?.closing ?? '', list.reduce((a, m) => a + m.entries, 0), '']] : []),
    ],
    rowKinds: [...list.map((): RowKind => 'data'), ...(whole ? ['total' as RowKind] : [])],
    rowTones: [...tones, ...(whole ? [null] : [])], toneColumn: 6,
    columnWidths: [14, 16, 16, 16, 16, 10, 44],
    notes: ['All heads together, as the portal shows its total balance.', ...(gone.length ? [`Not pulled: ${gone.map(formatMonthLabel).join(', ')}. No balance is assumed for ${gone.length === 1 ? 'it' : 'them'}.`] : [])],
  };
};

// ─────────────────── Credit Ledger (full transaction detail) ──────────────

interface CreditRow {
  period_month: string; is_debit: boolean; description: string | null;
  igst: number | null; cgst: number | null; sgst: number | null;
  cess?: number | null; entry_date?: string | null; reference_no?: string | null; balance?: number | null;
}
const has = (v: unknown): boolean => v !== null && v !== undefined;

export const buildCreditLedgerTransactionsReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { entries, problem } = splitFailed(await readLedger<CreditRow>('gst_credit_ledger_transactions',
    'period_month, is_debit, description, igst, cgst, sgst', ['cess', 'entry_date', 'reference_no', 'balance'], clientId, months));
  if (entries.length === 0) {
    throw new Error(`No credit-ledger transaction detail on record for ${client.name} in ${fyLabel}${problem ? `: ${problem}.` : '. Use "Pull" on this report: it fetches every month of the year not yet pulled.'}`);
  }

  // The scraped row text carries the portal's serial number, date and running
  // balance; they order the rows (the serial first, as the portal printed it).
  // It carries the reference and the cess too, for a pull made before they had
  // columns of their own.
  const order = orderLedger(entries.map((r): LedgerLine<CreditRow> => {
    const t = readCreditLedgerText(r.description);
    return {
      row: r, period: r.period_month, role: 'entry', date: r.entry_date ?? t.date, isDebit: !!r.is_debit,
      amount: t.amount ?? num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess), balance: has(r.balance) ? num(r.balance) : t.balance, serial: t.serial,
    };
  }), { convention: 'credit-adds' });

  let noCess = 0;
  const tot = { i: 0, c: 0, s: 0, x: 0 };
  const tableRows: (string | number)[][] = order.lines.map((l) => {
    const r = l.row;
    const read = creditLedgerDetails(r.description);
    const cess = has(r.cess) ? num(r.cess) : read?.cess ?? null;
    if (cess === null) noCess += 1;
    const i = num(r.igst), c = num(r.cgst), s = num(r.sgst);
    const m = r.is_debit ? -1 : 1;
    tot.i += m * i; tot.c += m * c; tot.s += m * s; tot.x += m * (cess ?? 0);
    return [
      formatMonthLabel(r.period_month), r.is_debit ? 'Debit' : 'Credit', read?.words || r.description || '—',
      l.date ? dayLabel(l.date) : '—', r.reference_no || read?.reference || '—', i, c, s, cess ?? 'Not read', l.balance ?? '',
    ];
  });
  tableRows.push(['', '', 'NET (Credit − Debit)', '', '', tot.i, tot.c, tot.s, tot.x, '']);

  const byMonth = await monthSheet('credit_ledger', clientId, months, order.lines.map((l): LedgerRow => ({
    date: l.date ? l.date.slice(0, 10) : null, month: l.row.period_month, debit: !!l.row.is_debit, amount: l.amount,
    // No running balance read: the month is never called proved.
    balance: l.balance ?? NaN, text: l.row.description ?? '', pulledAt: null,
  })));
  const note = unsettledNote(order.unsettled);
  return {
    title: 'Credit Ledger (Transaction Detail)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   Every transaction row from the portal's Electronic Credit Ledger, not just the opening balance the other Credit Ledger reports use. Balance is the credit of all heads together after the entry.${note ? `   |   ${note}` : ''}`, [
      problem, noCess ? `the cess of ${noCess} ${noCess === 1 ? 'entry' : 'entries'} was not read by the pull` : null,
    ]),
    headers: ['Month', 'Type', 'Description', 'Date', 'Reference No.', 'IGST', 'CGST', 'SGST', 'Cess', 'Balance'],
    rows: tableRows,
    fileNameBase: `Credit_Ledger_Detail_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    columnWidths: [14, 10, 40, 13, 20, 14, 14, 14, 12, 16],
    extraSheets: [byMonth],
  };
};

// ─────────────────── Liability and Cash Ledgers ───────────────────────────
// One shape: the portal's retdtl / cashdetls API rows (content.js
// parseLedgerTxns), a lead "Opening Balance" and a closing "Closing Balance"
// row per month with no date and no Dr/Cr, and the total running balance
// after each row.

interface RegisterRow {
  period_month: string;
  entry_date: string | null;
  description: string | null;
  is_debit: boolean | null;
  igst: number | null; cgst: number | null; sgst: number | null; cess: number | null;
  balance: number | null;
  /** From a later release: absent on an older database, null on an older pull. */
  reference_no?: string | null; return_period?: string | null;
  interest?: number | null; late_fee?: number | null; penalty?: number | null; other_amount?: number | null;
}
const EXTRA_AMOUNTS = ['interest', 'late_fee', 'penalty', 'other_amount'] as const;
const REGISTER_OPTIONAL = ['reference_no', 'return_period', ...EXTRA_AMOUNTS] as const;
const hasExtras = (r: RegisterRow): boolean => REGISTER_OPTIONAL.some((k) => has(r[k]));

const OPENING_RE = /^opening\s+balance\b/i;
const CLOSING_RE = /^closing\s+balance\b/i;

/** A balance row: undated or without a direction, and named so. */
const roleOf = (r: RegisterRow): LedgerLine['role'] => {
  const d = (r.description || '').trim();
  if (r.is_debit !== null && r.entry_date) return 'entry';
  if (OPENING_RE.test(d)) return 'opening';
  if (CLOSING_RE.test(d)) return 'closing';
  return 'entry';
};

/** The register's rows in its own order (exported for scripts/verify-ledger-order.mjs). */
export const orderRegisterRows = <R extends RegisterRow>(rows: R[], options: LedgerOrderOptions) => orderLedger(rows.map((r): LedgerLine<R> => ({
  row: r,
  period: r.period_month,
  role: roleOf(r),
  date: r.entry_date,
  isDebit: r.is_debit,
  amount: num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess) + EXTRA_AMOUNTS.reduce((a, k) => a + num(r[k]), 0),
  balance: r.balance === null || r.balance === undefined ? null : num(r.balance),
})), options);

/**
 * The register's table rows: Month first, so every row (a balance row too)
 * names its month. `wide`: with the reference, the return period and the
 * amounts beside the tax, "Not read" where an older pull did not bring them.
 */
export const registerTableRows = (rows: RegisterRow[], wide = false): (string | number)[][] => rows.map((r) => {
  const head = [formatMonthLabel(r.period_month), r.entry_date || '—', r.description || '—', r.is_debit === true ? 'Debit' : r.is_debit === false ? 'Credit' : ''];
  const tax = [num(r.igst), num(r.cgst), num(r.sgst), num(r.cess)];
  if (!wide) return [...head, ...tax, num(r.balance)];
  const missing = roleOf(r) === 'entry' ? 'Not read' : '';
  const more = hasExtras(r) ? EXTRA_AMOUNTS.map((k) => num(r[k])) : EXTRA_AMOUNTS.map(() => missing);
  return [...head, r.reference_no || '—', r.return_period || '—', ...tax, ...more, num(r.balance)];
});

const REGISTER_HEADERS = ['Month', 'Date', 'Description', 'Type', 'IGST', 'CGST', 'SGST', 'Cess', 'Balance'];
const REGISTER_WIDTHS = [11, 12, 34, 10, 14, 14, 14, 12, 14];
const WIDE_HEADERS = ['Month', 'Date', 'Description', 'Type', 'Reference No.', 'Return Period', 'IGST', 'CGST', 'SGST', 'Cess', 'Interest', 'Late Fee', 'Penalty', 'Other', 'Balance'];
const WIDE_WIDTHS = [11, 12, 34, 10, 20, 14, 14, 14, 14, 12, 12, 12, 12, 12, 14];

const buildRegister = async (
  clientId: string, anyMonthInFy: string,
  spec: { table: 'gst_liability_ledger_entries' | 'gst_cash_ledger_entries'; title: string; file: string; area?: 'cash_ledger'; empty: (client: string, fy: string) => string; options: LedgerOrderOptions },
): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { entries: fetched, problem } = splitFailed(await readLedger<RegisterRow>(spec.table,
    'period_month, entry_date, description, is_debit, igst, cgst, sgst, cess, balance', REGISTER_OPTIONAL, clientId, months));
  if (fetched.length === 0) throw new Error(problem ? `No ${spec.title} entries on record for ${client.name} in ${fyLabel}: ${problem}.` : spec.empty(client.name, fyLabel));
  const wide = fetched.some(hasExtras);
  const short = [...new Set(fetched.filter((r) => roleOf(r) === 'entry' && !hasExtras(r)).map((r) => r.period_month))];

  const order = orderRegisterRows(fetched, spec.options);
  const byMonth = spec.area ? await monthSheet(spec.area, clientId, months, order.lines.map((l): LedgerRow => ({
    date: l.date ? l.date.slice(0, 10) : null, month: l.row.period_month, debit: l.row.is_debit, amount: l.amount, balance: l.balance ?? NaN, text: l.row.description ?? '', pulledAt: null,
  }))) : null;
  const note = unsettledNote(order.unsettled);
  return {
    title: spec.title,
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}${note ? `   |   ${note}` : ''}`, [
      problem,
      short.length ? `interest, late fee, penalty, other amounts and reference numbers were not read for ${short.length === months.length ? 'any month' : short.map(formatMonthLabel).join(', ')}, though the Balance includes them: pull again to see them` : null,
    ]),
    headers: wide ? WIDE_HEADERS : REGISTER_HEADERS,
    rows: registerTableRows(order.lines.map((l) => l.row), wide),
    fileNameBase: `${spec.file}_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    columnWidths: wide ? WIDE_WIDTHS : REGISTER_WIDTHS,
    ...(byMonth ? { extraSheets: [byMonth] } : {}),
  };
};

// ─────────────────── Liability Ledger ──────────────────────────────────────

/**
 * What is owed: a debit (the return's liability) raises the balance and a
 * credit (its discharge) lowers it, as the portal's own rows chain. Tried both
 * ways all the same, keeping whichever the balances bear out.
 */
export const LIABILITY_ORDER: LedgerOrderOptions = { convention: 'auto', prefer: 'debit-adds' };

export const buildLiabilityLedgerReport = (clientId: string, anyMonthInFy: string): Promise<ReportTable> => buildRegister(clientId, anyMonthInFy, {
  table: 'gst_liability_ledger_entries',
  title: 'Liability Ledger',
  file: 'Liability_Ledger',
  empty: (name, fy) => `No Liability Ledger entries on record for ${name} in ${fy}. Use "Pull" on this report: it fetches every month of the year not yet pulled.`,
  options: LIABILITY_ORDER,
});

// ─────────────────── Cash Ledger ───────────────────────────────────────────

/** Money held: a credit (a deposit) adds to the balance, a debit (its use) takes from it. */
export const CASH_ORDER: LedgerOrderOptions = { convention: 'credit-adds' };

export const buildCashLedgerReport = (clientId: string, anyMonthInFy: string): Promise<ReportTable> => buildRegister(clientId, anyMonthInFy, {
  table: 'gst_cash_ledger_entries',
  title: 'Cash Ledger',
  area: 'cash_ledger',
  file: 'Cash_Ledger',
  empty: (name, fy) => `No Cash Ledger entries on record for ${name} in ${fy}. Use "Pull" on this report: it fetches every month of the year not yet pulled.`,
  options: CASH_ORDER,
});

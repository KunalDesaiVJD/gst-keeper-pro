// A client's books as read from Tally (docs/GSTR9_9C_WORKINGS.md §82): what the database holds and the words
// the screens, the phone and the papers say about it. Nothing here changes a working.

export const MATCH_TALLY_DUTY = 'match_tally_company';
export const READ_TALLY_DUTY = 'read_tally_books';

export interface TallyMatch {
  id: string; companyGuid: string; companyName: string; gstin: string; on: 'gstin' | 'pan' | 'name'; reason: string | null; by: string | null; at: string;
}
export interface BooksChecks {
  untied: number;
  untied_list: Array<{ name: string; diff: number }>;
  unknown: string[];
  unbalanced: number;
  unbalanced_list: Array<{ d: string; t: string; n: string }>;
  no_gstin: number;
  others: Record<string, number>;
  left_out: Record<string, number>;
  ledgers: number;
  opening_gap: number;
  own: number;
}
export type BooksStatus = 'reading' | 'complete' | 'untied' | 'stopped';
export interface BooksRead {
  id: string; companyName: string; gstin: string; status: BooksStatus; monthsDone: string[]; entries: number;
  checks: Partial<BooksChecks>; note: string | null; by: string | null; startedAt: string; finishedAt: string | null;
  /** Set 90 days after filing: only the entries behind a figure are left (§85). */
  entriesDeletedAt?: string | null;
}
/** Debit plus. opening, closing, diff: the whole company; debits / credits: April to March, this GSTIN. */
export interface BooksLedger { name: string; path: string[]; opening: number; closing: number; diff: number; debits: number[]; credits: number[]; gstin: string | null; dutyHead: string | null }
export interface BooksEntry { g: string; d: string; t: string; n: string; p: string; x: string; a: number; e: Array<[string, number]> }
/** match: the company now matched; read: the last finished read; running: one still open. */
export interface BooksState { match: TallyMatch | null; read: BooksRead | null; running: BooksRead | null }

/** '2025-04' … '2026-03' of '2025-26'. */
export const booksMonths = (fy: string): string[] => Array.from({ length: 12 }, (_, i) => `${Number(fy.slice(0, 4)) + (i > 8 ? 1 : 0)}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthWords = (m: string): string => `${MON[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

const inr = (n: number) => `₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
const listed = (o: Record<string, number> | undefined) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n.toLocaleString('en-IN')} ${k}`).join(', ');

export interface BooksPoint { key: string; stop: boolean; short: string; text: string }
/** What the read says about itself. stop = the books cannot be used for a draft until it is put right and read again. */
export function booksPoints(r: BooksRead): BooksPoint[] {
  const c = r.checks;
  const out: BooksPoint[] = [];
  const others = Object.keys(c.others ?? {}).length > 0;
  if (c.untied) {
    out.push({ key: 'untied', stop: true, short: `${count(c.untied, 'ledger')} did not tie`,
      text: `Opening balance plus the entries read is not Tally's closing balance: ${(c.untied_list ?? []).slice(0, 5).map((l) => `${l.name} by ${inr(l.diff)}`).join(', ')}${c.untied > 5 ? ` and ${c.untied - 5} more` : ''}. Someone may have been posting in Tally during the read. Read Tally again.` });
  }
  if (c.unbalanced) {
    out.push({ key: 'unbalanced', stop: true, short: `${count(c.unbalanced, 'entry', 'entries')} did not balance`,
      text: `Debit and credit differ: ${(c.unbalanced_list ?? []).slice(0, 5).map((v) => `${v.t} ${v.n || 'without number'} of ${v.d.split('-').reverse().join('-')}`).join(', ')}. Open them in Tally, then read again.` });
  }
  if (c.unknown?.length) out.push({ key: 'unknown', stop: true, short: `${count(c.unknown.length, 'ledger')} not in Tally's list`, text: `Entries name ledgers Tally did not list: ${c.unknown.slice(0, 5).join(', ')}. Read Tally again.` });
  if (!r.entries) out.push({ key: 'none', stop: true, short: 'No entries of this GSTIN', text: others ? `Tally's entries are booked under ${Object.keys(c.others!).join(', ')}, none under ${r.gstin}.` : 'Tally holds no posted entries for this year.' });
  if (others && c.no_gstin) out.push({ key: 'nogstin', stop: true, short: `${count(c.no_gstin, 'entry', 'entries')} without a GST registration`, text: `This company holds more than one GSTIN, and ${count(c.no_gstin, 'sales, purchase, note or journal entry', 'sales, purchase, note or journal entries')} do not say which one they belong to. Set the GST registration on them in Tally, then read again.` });
  else if (others && r.entries) out.push({ key: 'others', stop: false, short: 'Entries of other GSTINs left out', text: `This company holds more than one GSTIN. Only the entries of ${r.gstin} are kept; left out: ${listed(c.others)}. Opening and closing balances are of the whole company.` });
  if (c.left_out && Object.keys(c.left_out).length) out.push({ key: 'left', stop: false, short: 'Entries that post nothing left out', text: `Not accounting entries, so they change no ledger: ${listed(c.left_out)}. Cancelled and optional entries are not read either.` });
  if (c.opening_gap && Math.abs(c.opening_gap) > 0.05) out.push({ key: 'opening', stop: false, short: `Opening balances differ by ${inr(c.opening_gap)}`, text: 'Tally itself shows this as "Difference in opening balances". It is in the client\'s books, not a fault of the read, and needs no GSTR-9 figure.' });
  return out;
}

export const STATUS_WORDS: Record<BooksStatus, string> = { complete: 'Trial balance ties', untied: 'Does not tie', reading: 'Not finished', stopped: 'Stopped' };

/** What changed between two reads of the same year, by ledger movement. */
export const movement = (l: BooksLedger): number => Math.round((l.debits.reduce((a, b) => a + b, 0) - l.credits.reduce((a, b) => a + b, 0)) * 100) / 100;

/** Tally's own groups whose ledgers GSTR-9 / 9C is prepared from. */
const GST_GROUPS = new Set(['Sales Accounts', 'Purchase Accounts', 'Direct Incomes', 'Indirect Incomes', 'Direct Expenses', 'Indirect Expenses', 'Fixed Assets', 'Duties & Taxes', 'Income (Direct)', 'Income (Indirect)', 'Expenses (Direct)', 'Expenses (Indirect)']);
export interface BooksPaperRow { name: string; group: string; opening: number; debit: number; credit: number; closing: number }
/** The trial balance for the papers: the groups above ledger by ledger, every other group as one line. */
export function booksForPaper(ledgers: BooksLedger[]): { rows: BooksPaperRow[]; total: BooksPaperRow } {
  const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
  const named: BooksPaperRow[] = [];
  const grouped = new Map<string, BooksPaperRow>();
  const total: BooksPaperRow = { name: 'TOTAL', group: '', opening: 0, debit: 0, credit: 0, closing: 0 };
  const add = (to: BooksPaperRow, r: BooksPaperRow) => { for (const k of ['opening', 'debit', 'credit', 'closing'] as const) to[k] = r2(to[k] + r[k]); };
  for (const l of ledgers) {
    const r: BooksPaperRow = { name: l.name, group: l.path.join(' › '), opening: l.opening, debit: r2(l.debits.reduce((a, b) => a + b, 0)), credit: r2(l.credits.reduce((a, b) => a + b, 0)), closing: l.closing };
    // Tally gives its own Profit & Loss A/c no closing balance, entries or not: what the entries make it, or the total is out by that.
    if (r.name === 'Profit & Loss A/c' && !r.closing) r.closing = r2(r.opening + r.debit - r.credit);
    if (!r.opening && !r.debit && !r.credit && !r.closing) continue;
    add(total, r);
    if (l.path.some((g) => GST_GROUPS.has(g))) { named.push(r); continue; }
    const top = l.path[l.path.length - 1] ?? 'No group';
    const row = grouped.get(r.group) ?? { name: `${top} (all ledgers)`, group: r.group, opening: 0, debit: 0, credit: 0, closing: 0 };
    add(row, r);
    grouped.set(r.group, row);
  }
  const by = (a: BooksPaperRow, b: BooksPaperRow) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name);
  return { rows: [...named.sort(by), ...[...grouped.values()].sort(by)], total };
}

// The books read from Tally, loaded from the database (docs/GSTR9_9C_WORKINGS.md §82); what they mean is in books.ts.
import { supabase } from '@/integrations/supabase/client';
import type { BooksChecks, BooksEntry, BooksLedger, BooksRead, BooksState, BooksStatus } from './books';

const notThere = (e: { code?: string; message: string }) => e.code === 'PGRST205' || e.code === '42P01' || /does not exist|schema cache/i.test(e.message);
export const booksError = (e: { message: string }): Error => new Error(e.message.replace(/^ANNUAL_BOOKS:\s*/, '').replace(/^./, (c) => c.toUpperCase()));

/** null: the database does not hold the books tables yet. */
export async function loadBooksState(clientId: string, fy: string): Promise<BooksState | null> {
  const [m, r] = await Promise.all([
    supabase.from('tally_company_matches').select('id, company_guid, company_name, gstin, matched_on, reason, matched_by_name, matched_at').eq('client_id', clientId).is('removed_at', null).maybeSingle(),
    supabase.from('annual_books_reads').select('id, company_name, gstin, status, months_done, entries, checks, note, started_by_name, started_at, finished_at, entries_deleted_at')
      .eq('client_id', clientId).eq('financial_year', fy).order('started_at', { ascending: false }).limit(6),
  ]);
  for (const x of [m, r]) if (x.error) { if (notThere(x.error)) return null; throw x.error; }
  const reads = (r.data ?? []).map((x): BooksRead => ({
    id: x.id, companyName: x.company_name, gstin: x.gstin, status: x.status as BooksStatus, monthsDone: x.months_done ?? [], entries: x.entries,
    checks: (x.checks ?? {}) as Partial<BooksChecks>, note: x.note, by: x.started_by_name, startedAt: x.started_at, finishedAt: x.finished_at, entriesDeletedAt: x.entries_deleted_at,
  }));
  return {
    match: m.data ? { id: m.data.id, companyGuid: m.data.company_guid, companyName: m.data.company_name, gstin: m.data.gstin, on: m.data.matched_on as 'gstin' | 'pan' | 'name', reason: m.data.reason, by: m.data.matched_by_name, at: m.data.matched_at } : null,
    read: reads.find((x) => x.status === 'complete' || x.status === 'untied') ?? null,
    running: reads.find((x) => x.status === 'reading') ?? null,
  };
}

const PAGE = 1000;
export async function loadBooksLedgers(readId: string): Promise<BooksLedger[]> {
  const out: BooksLedger[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('annual_books_ledgers').select('name, path, opening, closing, diff, debits, credits, gstin, duty_head')
      .eq('read_id', readId).order('name').range(from, from + PAGE - 1);
    if (error) throw error;
    for (const x of data ?? []) {
      out.push({ name: x.name, path: x.path ?? [], opening: Number(x.opening), closing: Number(x.closing), diff: Number(x.diff),
        debits: (x.debits ?? []).map(Number), credits: (x.credits ?? []).map(Number), gstin: x.gstin, dutyHead: x.duty_head });
    }
    if ((data ?? []).length < PAGE) return out;
  }
}

export async function loadBooksEntries(readId: string, ledger: string, month: string): Promise<BooksEntry[]> {
  const { data, error } = await supabase.rpc('annual_books_entries', { p_read_id: readId, p_ledger: ledger, p_month: month });
  if (error) throw booksError(error);
  return (data as unknown as BooksEntry[]) ?? [];
}

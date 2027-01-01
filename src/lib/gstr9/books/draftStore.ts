// Prepare 9/9C from Tally: reading the entries, keeping the answers, writing the draft (docs/GSTR9_9C_WORKINGS.md §84).
// What the draft is: draft.ts. What it may change: apply.ts. Who may: annual_draft_apply in the database.
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { loadWorkspace } from '../store';
import { booksMonths, type BooksLedger } from './books';
import { booksError } from './booksStore';
import { applyDraft, changedSheets, nothingWritten, writtenCount, type Kept, type Written } from './apply';
import type { Answers, Draft, Question, Voucher } from './draft';

export const DRAFT_POLICY = 'annual_draft_from_tally';

/** What a run leaves behind for the next visit, the phone and the papers. No narration or party: those go with the entries. */
export interface DraftSummary { count: number; kept: Kept[]; questions: Question[]; facts: Draft['facts'] }
export interface DraftRow { readId: string | null; live: boolean; written: Written; summary: DraftSummary | null; by: string | null; at: string }

export async function loadDraft(clientId: string, fy: string): Promise<DraftRow | null> {
  const { data, error } = await supabase.from('annual_drafts').select('read_id, status, written, summary, by_name, at').eq('client_id', clientId).eq('financial_year', fy).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const live = data.status === 'live';
  return { readId: data.read_id, live, written: { ...nothingWritten(), ...(data.written as object) }, summary: live ? (data.summary as unknown as DraftSummary) : null, by: data.by_name, at: data.at };
}

export async function loadAnswers(clientId: string): Promise<Answers> {
  const out: Answers = {};
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('annual_ledger_choices').select('key, value').eq('client_id', clientId).order('key').range(from, from + 999);
    if (error) throw error;
    for (const r of data ?? []) out[r.key] = r.value;
    if ((data ?? []).length < 1000) return out;
  }
}

export async function saveAnswers(clientId: string, answers: Record<string, string | null>): Promise<void> {
  const { error } = await supabase.rpc('annual_draft_answer', { p_client_id: clientId, p_answers: answers as Json });
  if (error) throw booksError(error);
}

/** Every entry of the read, a month at a time and a few rows a call, so a large company stays inside the time limit. */
export async function loadVouchers(readId: string, fy: string, on?: (month: number) => void): Promise<Voucher[]> {
  const out: Voucher[] = [];
  for (const [i, month] of booksMonths(fy).entries()) {
    on?.(i + 1);
    for (let from = 0; ; from += 4) {
      const { data, error } = await supabase.from('annual_books_chunks').select('vouchers').eq('read_id', readId).eq('month', month).order('seq').range(from, from + 3);
      if (error) throw error;
      for (const r of data ?? []) out.push(...(r.vouchers as unknown as Voucher[]));
      if ((data ?? []).length < 4) break;
    }
  }
  return out;
}

/** Put the draft into the working as it is stored now, or take it out (draft null). Everything or nothing. */
export async function writeDraft(clientId: string, fy: string, readId: string | null, draft: Draft | null, ledgers: BooksLedger[]): Promise<{ count: number; kept: Kept[] }> {
  const [ws, row] = await Promise.all([loadWorkspace(clientId, fy), loadDraft(clientId, fy)]);
  const r = applyDraft(ws.docs, draft, row?.written ?? nothingWritten(), ledgers.map((l) => l.name));
  const count = writtenCount(r.written);
  const summary: DraftSummary | null = draft && { count, kept: r.kept, questions: draft.questions.map((q) => ({ ...q, examples: [] })), facts: draft.facts };
  const { error } = await supabase.rpc('annual_draft_apply', {
    p_client_id: clientId, p_financial_year: fy, p_read_id: (draft ? readId : null) as string,
    p_docs: changedSheets(ws.docs, r.docs).map((key) => ({ key, version: ws.versions[key], data: r.docs[key] })) as unknown as Json,
    p_draft: { written: r.written, summary, ledgers: draft?.ledgers ?? [] } as unknown as Json,
  });
  if (error) {
    if (/VERSION_CONFLICT/.test(error.message)) throw new Error('Someone saved this working at the same moment. Nothing was written. Press it again.');
    throw booksError({ message: error.message.replace(/^ANNUAL_RETURN_\w+:\s*/, '') });
  }
  return { count, kept: r.kept };
}

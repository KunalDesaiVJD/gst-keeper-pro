import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { READ_TALLY_DUTY } from '@/lib/gstr9/books/books';
import { buildDraft, type Draft, type Question, type Voucher } from '@/lib/gstr9/books/draft';
import { DRAFT_POLICY, loadAnswers, loadDraft, loadVouchers, saveAnswers, writeDraft } from '@/lib/gstr9/books/draftStore';
import { useLiveChanges } from '@/lib/live/useLive';
import { usePolicy } from '@/lib/policies';
import { useWorkspace } from '../WorkspaceContext';
import { useBooks } from './useBooks';

/** Portal data › Prepare 9/9C, desktop and phone (docs/GSTR9_9C_WORKINGS.md §85). */
export function useDraft() {
  const { client, financialYear: fy, flush, reload, readOnly } = useWorkspace();
  const { can } = useAuth();
  const qc = useQueryClient();
  const { state, ledgers } = useBooks();
  const books = state.data?.read ?? null;
  const on = usePolicy<string>(DRAFT_POLICY, client.id, 'test') === 'on';
  const key = ['annual-draft', client.id, fy] as const;
  const row = useQuery({ queryKey: key, queryFn: () => loadDraft(client.id, fy), retry: false });
  const answers = useQuery({ queryKey: ['annual-draft-answers', client.id], queryFn: () => loadAnswers(client.id), retry: false });
  const refetch = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['annual-draft-answers', client.id] }); };
  useLiveChanges(['annual_drafts', 'annual_ledger_choices'], { clientId: client.id }, refetch);

  const [busy, setBusy] = useState<string | null>(null);
  /** This visit's draft, with the entries behind each question. */
  const [made, setMade] = useState<{ readId: string; draft: Draft } | null>(null);
  const entries = useRef<{ readId: string; list: Voucher[] } | null>(null);
  const draft = made && made.readId === books?.id ? made.draft : null;

  const held = row.data?.live ? row.data : null;
  const builder = client.regular_sub_type === 'Builder';
  const mayUse = can(READ_TALLY_DUTY, client.id);
  /** Why nothing can be written now; null = it can. */
  const stop = !books ? 'Read the client’s books from Tally first, under Books (Tally).'
    : books.status !== 'complete' ? 'The books do not tie. Put right what Books (Tally) lists and read Tally again.'
      : books.entriesDeletedAt ? 'The entries of this year were deleted 90 days after filing. Read Tally again to prepare from them.' : null;

  const job = async (words: string, f: () => Promise<void>) => {
    setBusy(words);
    try { await f(); } catch (e) { toast.error((e as Error).message, { duration: 12_000 }); } finally { setBusy(null); refetch(); }
  };
  const write = on && !readOnly && !builder;

  /** Work the draft out from the entries; where it may, fill the working's blanks with it. */
  const prepare = (given: Record<string, string | null> = {}) => job('Starting', async () => {
    if (Object.keys(given).length) await saveAnswers(client.id, given);
    if (!books || stop || !ledgers.data) return;
    if (entries.current?.readId !== books.id) entries.current = { readId: books.id, list: await loadVouchers(books.id, fy, (m) => setBusy(`Reading the entries, month ${m} of 12`)) };
    setBusy('Working out the figures');
    const d = buildDraft(fy, ledgers.data, entries.current.list, await loadAnswers(client.id));
    setMade({ readId: books.id, draft: d });
    if (!write) return;
    setBusy('Filling the blanks');
    if (!(await flush()).ok) throw new Error('Your last typing could not be saved, so nothing was filled. Save it first.');
    const r = await writeDraft(client.id, fy, books.id, d, ledgers.data);
    await reload();
    toast.success(`${r.count} figures and rows are from Tally now.${r.kept.length ? ` ${r.kept.length} typed figures were kept.` : ''}`);
  });
  const undo = () => job('Taking the draft out', async () => {
    if (!(await flush()).ok) throw new Error('Your last typing could not be saved, so nothing was taken out. Save it first.');
    await writeDraft(client.id, fy, null, null, ledgers.data ?? []);
    setMade(null);
    await reload();
    toast.success('The draft is out. Figures typed or changed by people stayed.');
  });
  const answerOnly = (given: Record<string, string | null>) => job('Saving the answers', () => saveAnswers(client.id, given));

  const said = answers.data ?? {};
  const questions: Question[] = (draft?.questions ?? held?.summary?.questions ?? []).map((q) => (q.kind === 'person' ? q : { ...q, answer: said[q.key] ?? null }));
  return {
    books, ledgers: ledgers.data, held, draft, questions, busy, stop, on, write, builder, mayUse, readOnly,
    ready: !row.isLoading && !answers.isLoading && !state.isLoading,
    error: (row.error ?? answers.error ?? state.error) as Error | null,
    newer: !!held && !!books && held.readId !== books.id,
    prepare, undo, answerOnly,
  };
}

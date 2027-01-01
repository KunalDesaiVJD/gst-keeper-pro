import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { READ_TALLY_DUTY } from '@/lib/gstr9/books/books';
import { auditedFrom, type AuditedFound } from '@/lib/gstr9/books/auditedPaper';
import { aiQuestions, readTotalWithAi, suggestWithAi, withPicks, type AiPicks } from '@/lib/gstr9/books/draftAi';
import { buildDraft, openQuestions, type Draft, type Question, type Voucher } from '@/lib/gstr9/books/draft';
import { DRAFT_POLICY, loadAnswers, loadDraft, loadVouchers, saveAnswers, writeDraft } from '@/lib/gstr9/books/draftStore';
import { loadPaperParts, loadPapers } from '@/lib/gstr9/papers/papersStore';
import { supabase } from '@/integrations/supabase/client';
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

  /** What the assistant suggested, by question; never an answer until a person takes it. */
  const picks = useRef<AiPicks>({});
  const consent = useQuery({
    queryKey: ['annual-draft-consent', client.id], staleTime: 60_000,
    queryFn: async () => { const { data, error } = await supabase.from('clients').select('ai_consent_at, ai_opt_out').eq('id', client.id).maybeSingle(); if (error) throw error; return !!data?.ai_consent_at && !data.ai_opt_out; },
  }).data === true;
  /** The total income the papers print: typed papers by rule, a scan only when a person asks. */
  const papers = useQuery({
    queryKey: ['annual-draft-papers', client.id, fy], staleTime: 60_000,
    queryFn: async () => {
      const list = ((await loadPapers(client.id, fy)) ?? []).filter((p) => p.type === 'audit_report' || p.type === 'profit_loss');
      const found: AuditedFound[] = [];
      for (const p of list.filter((x) => x.parts).slice(0, 5)) found.push(...auditedFrom(p.name, await loadPaperParts(p.id)));
      return { found, scans: list.filter((p) => p.scanPages.length || (p.status === 'not_read' && /\.(jpe?g|png|webp)$/i.test(p.path))) };
    },
  }).data;
  const [scanned, setScanned] = useState<AuditedFound[]>([]);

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
    let d = buildDraft(fy, ledgers.data, entries.current.list, await loadAnswers(client.id));
    if (!Object.keys(picks.current).length) for (const q of held?.summary?.questions ?? []) if (q.hintWhy && q.hint) picks.current[q.key] = { v: q.hint, why: q.hintWhy };
    // Only the Prepare button itself asks the assistant, and only for what no rule settles.
    const ask = aiQuestions(d);
    if (!Object.keys(given).length && consent && openQuestions(d).some((q) => ask.includes(q))) {
      setBusy('Asking the assistant about what the rules do not settle');
      const r = await suggestWithAi(client.id, fy, ask, entries.current.list, ledgers.data);
      if ('error' in r) toast.warning(`${r.error} The draft goes on without suggestions.`); else picks.current = r.picks;
    }
    d = withPicks(d, picks.current);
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
  const readScan = (paperId: string, name: string) => job(`Reading ${name}`, async () => {
    const r = await readTotalWithAi(client.id, fy, paperId);
    if ('error' in r) throw new Error(r.error);
    if (!r.found) { toast.info(`No total income could be read for certain in ${name}. Type it from the paper.`); return; }
    setScanned((l) => [...l.filter((x) => x.paper !== name), { ...r.found!, paper: name }]);
  });
  const answerOnly = (given: Record<string, string | null>) => job('Saving the answers', () => saveAnswers(client.id, given));

  const said = answers.data ?? {};
  const questions: Question[] = (draft?.questions ?? held?.summary?.questions ?? []).map((q) => (q.kind === 'person' ? q : { ...q, answer: said[q.key] ?? null }));
  return {
    books, ledgers: ledgers.data, held, draft, questions, busy, stop, on, write, builder, mayUse, readOnly,
    ready: !row.isLoading && !answers.isLoading && !state.isLoading,
    error: (row.error ?? answers.error ?? state.error) as Error | null,
    newer: !!held && !!books && held.readId !== books.id,
    consent, audited: [...(papers?.found ?? []), ...scanned], scans: consent ? (papers?.scans ?? []).filter((p) => !scanned.some((x) => x.paper === p.name)) : [],
    prepare, undo, answerOnly, readScan,
  };
}

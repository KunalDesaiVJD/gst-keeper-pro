import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLiveChanges } from '@/lib/live/useLive';
import { loadBooksLedgers, loadBooksState } from '@/lib/gstr9/books/booksStore';
import { useWorkspace } from '../WorkspaceContext';

/** The books read from Tally for the open client and year, kept current while another person reads. */
export function useBooks(withLedgers = true) {
  const { client, financialYear } = useWorkspace();
  const qc = useQueryClient();
  const key = ['annual-books', client.id, financialYear] as const;
  const state = useQuery({ queryKey: key, queryFn: () => loadBooksState(client.id, financialYear) });
  const readId = state.data?.read?.id;
  const ledgers = useQuery({ queryKey: ['annual-books-ledgers', readId], queryFn: () => loadBooksLedgers(readId!), enabled: withLedgers && !!readId, staleTime: Infinity });
  const refetch = () => qc.invalidateQueries({ queryKey: key });
  useLiveChanges(['annual_books_reads', 'tally_company_matches'], { clientId: client.id, own: true, minGapMs: 3_000 }, refetch);
  return { state, ledgers, refetch };
}

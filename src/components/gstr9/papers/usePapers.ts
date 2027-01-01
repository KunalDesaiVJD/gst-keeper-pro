import { useState } from 'react';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLiveChanges } from '@/lib/live/useLive';
import { addPapers, loadPapers, type PaperProblem } from '@/lib/gstr9/papers/papersStore';
import { useWorkspace } from '../WorkspaceContext';

/** The supporting papers of the open client and year, and adding to them (desktop and phone). */
export function usePapers() {
  const { client, financialYear } = useWorkspace();
  const qc = useQueryClient();
  const key = ['annual-papers', client.id, financialYear] as const;
  const papers = useQuery({ queryKey: key, queryFn: () => loadPapers(client.id, financialYear) });
  const refetch = () => qc.invalidateQueries({ queryKey: key });
  useLiveChanges(['annual_papers'], { clientId: client.id, own: true, minGapMs: 3_000 }, refetch);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<PaperProblem[]>([]);
  const add = async (files: File[]) => {
    if (!files.length || busy) return;
    setProblems([]);
    setBusy('Reading');
    try {
      const r = await addPapers(client.id, financialYear, files, (at, of, name) => setBusy(`Reading ${at} of ${of}: ${name}`));
      setProblems(r.problems);
      if (r.added) toast.success(`${r.added} paper${r.added === 1 ? '' : 's'} added`);
      else if (r.problems.length) toast.error('No paper was added');
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); void refetch(); }
  };
  return { papers, refetch, add, busy, problems };
}

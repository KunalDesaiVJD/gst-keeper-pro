import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { buildItcCase, itcCaseView, type ItcCase, type ItcCaseView, type Next3b } from '@/lib/gstr9/itcCase';
import { loadItcCase, loadNext3b, prepareItcCase, type SavedItcCase } from '@/lib/gstr9/itcCaseApi';
import { loadLeadDocs } from '@/lib/gstr9/itcLeadsLoad';
import type { LeadDoc } from '@/lib/gstr9/itcLeads';
import { useWorkspace } from '../WorkspaceContext';

/** What the screen says when the kept answer is of an earlier case. */
export const outdatedText = (o: SavedItcCase): string => {
  const at = new Date(o.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return `The figures or remarks changed after it was prepared on ${at}${o.by ? ` for ${o.by}` : ''}. Below is the app’s own table. Press Prepare again when your changes are complete.`;
};

export interface UseItcCase {
  itcCase: ItcCase;
  view: ItcCaseView;
  saved: SavedItcCase | null;
  /** The kept answer when the figures, evidence or remarks changed since: said, never shown as this case's. */
  outdated: SavedItcCase | null;
  /** loading the kept one, being prepared, prepared for these figures, or the app's own table. */
  state: 'loading' | 'working' | 'ready' | 'rules';
  error: string | null;
  /** Ask (again); null where it may not be asked (a client login, nothing to read). */
  ask: (() => void) | null;
}

/**
 * The ITC table for this case (docs §51 and §54): what is kept, for everyone. Opening, refreshing or typing never asks the
 * assistant; `ask` is for a button, and Mark prepared asks once by itself (WorkspaceContext).
 */
export function useItcCase(): UseItcCase {
  const { docs, workings, client, financialYear, setOffs, isStaff, inputsReady } = useWorkspace();
  const [next3b, setNext3b] = useState<Next3b[] | null>(null);
  const [leadDocs, setLeadDocs] = useState<LeadDoc[] | null>(null);
  const [saved, setSaved] = useState<SavedItcCase | null>(null);
  const [read, setRead] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<{ digest: string; text: string } | null>(null);
  const scope = `${client.id}|${financialYear}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    if (!isStaff) { setNext3b([]); setLeadDocs([]); setRead(true); return; }
    const mine = scope;
    const [k, n, l] = await Promise.allSettled([loadItcCase(client.id, financialYear), loadNext3b(client.id, financialYear), loadLeadDocs(client.id, financialYear)]);
    if (!alive.current || scopeRef.current !== mine) return;
    if (k.status === 'fulfilled') setSaved(k.value);
    // A failed read is not "none pulled": the assistant is not asked on it.
    if (n.status === 'fulfilled') setNext3b(n.value);
    // Bills are pointers only: without them the table is still prepared.
    setLeadDocs(l.status === 'fulfilled' ? l.value : []);
    setRead(true);
  }, [scope, client.id, financialYear, isStaff]);
  useEffect(() => { setSaved(null); setNext3b(null); setLeadDocs(null); setRead(false); setError(null); void reload(); }, [reload]);
  useLiveChanges(['annual_return_ai_tables', 'gst_filed_returns'], { clientId: client.id, own: true, minGapMs: 5_000 }, reload);

  const itcCase = useMemo(
    () => buildItcCase({ docs, workings, setOffs, next3b: next3b ?? [], leadDocs: leadDocs ?? [], financialYear }),
    [docs, workings, setOffs, next3b, leadDocs, financialYear],
  );
  const current = saved && saved.digest === itcCase.digest ? saved : null;
  const view = useMemo(() => itcCaseView(itcCase, current?.answer ?? null, docs.selfcheck?.remarkAnswers), [itcCase, current, docs.selfcheck?.remarkAnswers]);

  const can = isStaff && !itcCase.quiet && next3b !== null && leadDocs !== null && inputsReady;
  const caseRef = useRef(itcCase);
  caseRef.current = itcCase;
  const run = useCallback(async (again: boolean) => {
    const c = caseRef.current;
    const mine = scopeRef.current;
    setWorking(c.digest);
    setError(null);
    const r = await prepareItcCase(client.id, c, { trigger: 'button', again }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!alive.current || scopeRef.current !== mine) return;
    setWorking((w) => (w === c.digest ? null : w));
    if (r.ok === true) setSaved(r.saved);
    else setError({ digest: c.digest, text: r.error });
  }, [client.id]);

  return {
    itcCase, view, saved: current,
    outdated: saved && !current && read && can ? saved : null,
    state: working === itcCase.digest ? 'working' : current ? 'ready' : !read ? 'loading' : 'rules',
    error: error && error.digest === itcCase.digest ? error.text : null,
    ask: can && !working ? () => void run(!!current) : null,
  };
}

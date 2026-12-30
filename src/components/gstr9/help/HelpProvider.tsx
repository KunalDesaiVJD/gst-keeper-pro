import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { useHsnRequired } from '@/lib/policies';
import { newId } from '@/lib/gstr9/defaults';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import {
  buildHelp, fixRefusal, previewFix, readPath, setAside, sheetsOf, stillAsWritten, undoWrites, writeSheet,
  type HelpFix, type HelpInput, type HelpMark, type HelpPreview, type HelpWrite,
} from '@/lib/gstr9/help';
import { askHelp, loadHelp, markHelp, type SavedHelp } from '@/lib/gstr9/helpApi';
import { helpAsk, helpItems, type HelpItem } from '@/lib/gstr9/helpCase';
import { buildItcCase, remarkPrint, type Next3b } from '@/lib/gstr9/itcCase';
import { loadNext3b } from '@/lib/gstr9/itcCaseApi';
import { readPortalHsn } from '@/lib/gstr9/portalHsn';
import { loadGstr9Calc } from '@/lib/gstr9/store';
import { diffTarget } from '../figure/targetsFinish';
import { stepMeta } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';

export interface HelpDone { id: string; title: string; label: string; writes: HelpWrite[]; undo: HelpWrite[]; at: Date }
export interface HelpOpened { item: HelpItem; fix: HelpFix; preview: HelpPreview; before: unknown[] }

export interface HelpValue {
  items: HelpItem[];
  aside: Array<{ item: HelpItem; mark: HelpMark }>;
  loading: boolean;
  /** The kept review; `stale` when something changed since. */
  saved: SavedHelp | null;
  stale: boolean;
  asking: boolean;
  error: string | null;
  ask: (() => void) | null;
  targetOf: (i: HelpItem) => FigTarget;
  /** Why this person cannot make the correction; null = they can. */
  refusal: (fix: HelpFix) => string | null;
  /** The correction with what it does to the whole working, before anything is saved. */
  openFix: (item: HelpItem, fix: HelpFix) => HelpOpened;
  applyFix: (o: HelpOpened) => boolean;
  done: HelpDone[];
  undoable: (d: HelpDone) => boolean;
  undo: (d: HelpDone) => void;
  mark: (item: HelpItem, reason: string | null) => Promise<boolean>;
}

const Ctx = createContext<HelpValue | null>(null);
export const useHelp = (): HelpValue | null => useContext(Ctx);

/**
 * 14 Help (docs §58) for the open working: the list, kept in step with every change, for the step itself and its badge.
 * Nothing here calls the AI but `ask`, and nothing here is read by a sign-off, the lock or an export.
 */
export const HelpProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ws = useWorkspace();
  const { docs, workings, client, financialYear, isStaff, setOffs, update, readOnly, canEditSource, canEditHsn, canEditReasons, inputsReady } = ws;
  const { can } = useAuth();
  const hsnRequired = useHsnRequired(client.id, financialYear);
  const [saved, setSaved] = useState<SavedHelp | null>(null);
  const [marks, setMarks] = useState<Record<string, HelpMark>>({});
  const [next3b, setNext3b] = useState<Next3b[] | null>(null);
  const [portalHsn, setPortalHsn] = useState<HelpInput['portalHsn']>(null);
  const [read, setRead] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<HelpDone[]>([]);
  // The provider lives and dies with one client and year (keyed above it), so a late answer only needs this.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    if (!isStaff) { setRead(true); return; }
    const [h, n, p] = await Promise.allSettled([loadHelp(client.id, financialYear), loadNext3b(client.id, financialYear), loadGstr9Calc(client.id, financialYear)]);
    if (!alive.current) return;
    if (h.status === 'fulfilled') { setSaved(h.value.saved); setMarks(h.value.marks); }
    if (n.status === 'fulfilled') setNext3b(n.value);
    if (p.status === 'fulfilled') {
      const r = p.value ? readPortalHsn(p.value.summary, 't17', newId) : null;
      setPortalHsn(r?.read ? { read: r, pulledAt: p.value!.updatedAt } : null);
    }
    setRead(true);
  }, [client.id, financialYear, isStaff]);
  useEffect(() => { void reload(); }, [reload]);
  useLiveChanges(['annual_return_ai_tables', 'gst_filed_returns'], { clientId: client.id, own: true, minGapMs: 5_000 }, reload);

  const findings = useMemo(() => {
    if (!isStaff || ws.loading) return [];
    const itc = next3b ? buildItcCase({ docs, workings, setOffs, next3b, leadDocs: [], financialYear }) : null;
    // Only what is wrong, never missing proof, and not one the preparer kept with a reason (§57).
    const answers = docs.selfcheck?.remarkAnswers;
    const remarkFloors = itc?.remarks.flatMap((r) => (r.floor && answers?.[r.id]?.of !== remarkPrint(r) ? [{ id: r.id, label: r.label, why: `${r.floor.why} ${r.floor.fix}`.trim() }] : []));
    return buildHelp({ docs, workings, portalHsn, hsnRequired, remarkFloors });
  }, [isStaff, ws.loading, docs, workings, setOffs, next3b, financialYear, portalHsn, hsnRequired]);
  const all = useMemo(() => helpItems(docs, findings, saved?.answer ?? null, !!workings.ctx.no9c), [docs, findings, saved, workings.ctx.no9c]);
  const items = useMemo(() => all.filter((i) => !setAside(i, marks)), [all, marks]);
  const aside = useMemo(() => all.flatMap((item) => { const m = setAside(item, marks); return m ? [{ item, mark: m }] : []; }), [all, marks]);
  const digest = useMemo(() => (saved ? helpAsk(docs, workings, findings, false).digest : ''), [saved, docs, workings, findings]);

  const now = useRef({ docs, workings, findings });
  now.current = { docs, workings, findings };
  const ask = useCallback(async (again: boolean) => {
    setAsking(true);
    setError(null);
    const n = now.current;
    const r = await askHelp(client.id, helpAsk(n.docs, n.workings, n.findings, true), again).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if (!alive.current) return;
    setAsking(false);
    if ('error' in r) setError(r.error); else setSaved(r.saved);
  }, [client.id]);

  const refusal = useCallback((fix: HelpFix) => (isStaff ? fixRefusal(docs, fix, { readOnly, canEditSource, canEditHsn, canEditReasons, can: (d) => can(d, client.id) }) : 'Only the firm’s staff correct the working.'),
    [docs, isStaff, readOnly, canEditSource, canEditHsn, canEditReasons, can, client.id]);
  const openFix = useCallback((item: HelpItem, fix: HelpFix): HelpOpened =>
    ({ item, fix, preview: previewFix(docs, workings, fix.writes), before: fix.writes.map((w) => readPath(docs[w.doc], w.path)) }), [docs, workings]);

  const write = useCallback((writes: HelpWrite[], action: string) => {
    sheetsOf(writes).forEach((key) => update(key, (d) => writeSheet(key, d, writes), { action }));
  }, [update]);
  const applyFix = useCallback((o: HelpOpened): boolean => {
    const d = now.current.docs;
    if (o.fix.writes.some((w, i) => JSON.stringify(readPath(d[w.doc], w.path) ?? null) !== JSON.stringify(o.before[i] ?? null))) {
      toast.error('This figure was changed while the box was open, so nothing was changed. Look at it again.');
      return false;
    }
    const undo = undoWrites(d, o.fix.writes);
    write(o.fix.writes, `Help: ${o.fix.label} (${o.item.title})`.slice(0, 200));
    setDone((x) => [{ id: newId(), title: o.item.title, label: o.fix.label, writes: o.fix.writes, undo, at: new Date() }, ...x]);
    toast.success(`Corrected on ${stepMeta(o.item.step).label}. Undo is on the Help step.`);
    return true;
  }, [write]);
  const undoable = useCallback((d: HelpDone) => stillAsWritten(docs, d.writes) && !fixRefusal(docs, { id: '', label: '', shows: [], writes: d.undo }, { readOnly, canEditSource, canEditHsn, canEditReasons, can: (x) => can(x, client.id) }),
    [docs, readOnly, canEditSource, canEditHsn, canEditReasons, can, client.id]);
  const undo = useCallback((d: HelpDone) => {
    if (!stillAsWritten(now.current.docs, d.writes)) { toast.error('This was changed again since, so it cannot be undone from here.'); return; }
    write(d.undo, `Help: undone (${d.label}, ${d.title})`.slice(0, 200));
    setDone((x) => x.filter((y) => y.id !== d.id));
  }, [write]);
  const mark = useCallback(async (item: HelpItem, reason: string | null) => {
    const r = await markHelp(client.id, financialYear, item.id, item.sig, reason).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if ('error' in r) { toast.error(r.error); return false; }
    if (alive.current) setMarks(r.marks);
    return true;
  }, [client.id, financialYear]);

  const targetOf = useCallback((i: HelpItem): FigTarget => {
    if (i.target) return i.target;
    const line = i.lineKey ? workings.diffs.find((d) => d.key === i.lineKey) : undefined;
    return line ? diffTarget(line) : { step: i.step, label: stepMeta(i.step).label };
  }, [workings.diffs]);

  const value: HelpValue = {
    items, aside, loading: !read, saved, stale: !!saved && saved.digest !== digest, asking, error,
    ask: isStaff && read && inputsReady && !asking ? () => void ask(!!saved && saved.digest === digest) : null,
    targetOf, refusal, openFix, applyFix, done, undoable, undo, mark,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

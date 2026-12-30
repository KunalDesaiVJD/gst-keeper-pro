import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { useHsnRequired } from '@/lib/policies';
import { newId } from '@/lib/gstr9/defaults';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import {
  buildHelp, fixRefusal, previewFix, readPath, setAside, sheetsOf, stillAsWritten, undoWrites, writeSheet,
  stamped, type HelpFinding, type HelpFix, type HelpInput, type HelpMark, type HelpPreview, type HelpWrite,
} from '@/lib/gstr9/help';
import { correctAll, settledFix, withAnswers, withWords, wordsFix, type AnswerInput, type Pick as FixPick } from '@/lib/gstr9/helpAnswers';
import { askHelp, loadHelp, markHelp, type SavedHelp } from '@/lib/gstr9/helpApi';
import { helpAsk, helpItems, type HelpItem } from '@/lib/gstr9/helpCase';
import { buildItcCase, remarkPrint, type Next3b } from '@/lib/gstr9/itcCase';
import { loadNext3b } from '@/lib/gstr9/itcCaseApi';
import { readPortalHsn } from '@/lib/gstr9/portalHsn';
import { addSetOff, loadAsFiledGstr3b, loadGstr9Calc, removeSetOff, type AsFiledReturn } from '@/lib/gstr9/store';
import type { Workings } from '@/lib/gstr9/engine';
import type { AnnualReturnDocs } from '@/lib/gstr9/types';
import { diffTarget } from '../figure/targetsFinish';
import { stepMeta } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';

export interface HelpDone { id: string; title: string; label: string; effect: string; shows: HelpFix['shows']; writes: HelpWrite[]; undo: HelpWrite[]; at: Date; setOffId?: string }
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
  /** One press: made at once. Handed back only when it would open a new difference, to be looked at first. */
  oneClick: (item: HelpItem, fix: HelpFix) => HelpOpened | null;
  /** The correction to use: the assistant's pick, else the app's first. */
  best: (item: HelpItem) => HelpFix | null;
  /** The working's own figures settle it, so it may be made with the others. */
  settled: (item: HelpItem) => boolean;
  /** Every correction chosen, in one go and one undo. */
  applyAll: (picks: FixPick[]) => void;
  /** The Help step is on screen: work out the corrections. */
  watch: () => () => void;
  /** Something is being saved. */
  busy: boolean;
  portalHsnRead: boolean;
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
  const { userName, reloadPayables, drc03s } = ws;
  const { can } = useAuth();
  const hsnRequired = useHsnRequired(client.id, financialYear);
  const [saved, setSaved] = useState<SavedHelp | null>(null);
  const [marks, setMarks] = useState<Record<string, HelpMark>>({});
  const [next3b, setNext3b] = useState<Next3b[] | null>(null);
  const [portalHsn, setPortalHsn] = useState<HelpInput['portalHsn']>(null);
  const [pulled3b, setPulled3b] = useState<AsFiledReturn[] | null>(null);
  const [watching, setWatching] = useState(0);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<HelpDone[]>([]);
  // The provider lives and dies with one client and year (keyed above it), so a late answer only needs this.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    if (!isStaff) { setRead(true); return; }
    const [h, n, p, a] = await Promise.allSettled([loadHelp(client.id, financialYear), loadNext3b(client.id, financialYear), loadGstr9Calc(client.id, financialYear), loadAsFiledGstr3b(client.id, financialYear)]);
    if (!alive.current) return;
    if (h.status === 'fulfilled') { setSaved(h.value.saved); setMarks(h.value.marks); }
    if (n.status === 'fulfilled') setNext3b(n.value);
    if (a.status === 'fulfilled') setPulled3b(a.value);
    if (p.status === 'fulfilled') {
      const r = p.value ? readPortalHsn(p.value.summary, 't17', newId) : null;
      setPortalHsn(r?.read ? { read: r, pulledAt: p.value!.updatedAt } : null);
    }
    setRead(true);
  }, [client.id, financialYear, isStaff]);
  useEffect(() => { void reload(); }, [reload]);
  useLiveChanges(['annual_return_ai_tables', 'gst_filed_returns'], { clientId: client.id, own: true, minGapMs: 5_000 }, reload);

  const findIn = useCallback((docs: AnnualReturnDocs, workings: Workings): HelpFinding[] => {
    const itc = next3b ? buildItcCase({ docs, workings, setOffs, next3b, leadDocs: [], financialYear }) : null;
    // Only what is wrong, never missing proof, and not one the preparer kept with a reason (§57).
    const answers = docs.selfcheck?.remarkAnswers;
    const remarkFloors = itc?.remarks.flatMap((r) => (r.floor && answers?.[r.id]?.of !== remarkPrint(r) ? [{ id: r.id, label: r.label, why: `${r.floor.why} ${r.floor.fix}`.trim() }] : []));
    return buildHelp({ docs, workings, portalHsn, hsnRequired, remarkFloors });
  }, [setOffs, next3b, financialYear, portalHsn, hsnRequired]);
  const plain = useMemo(() => (isStaff && !ws.loading ? findIn(docs, workings) : []), [isStaff, ws.loading, findIn, docs, workings]);
  const input = useMemo<AnswerInput>(() => ({ docs, workings, next3b, drc03s, setOffs, pulled3b }), [docs, workings, next3b, drc03s, setOffs, pulled3b]);
  // Trying the corrections takes a moment, so it is done only while the step is on screen.
  const findings = useMemo(() => (watching ? withAnswers(input, plain) : plain), [watching, input, plain]);
  const all = useMemo(() => helpItems(docs, findings, saved?.answer ?? null, !!workings.ctx.no9c), [docs, findings, saved, workings.ctx.no9c]);
  const items = useMemo(() => all.filter((i) => !setAside(i, marks)).map((i) => {
    // The words of the assistant go with the correction it recommends, where they stand on the working too.
    const own = i.ready && watching && !i.fixes.length ? wordsFix(input, i.lineKey, i.ready) : null;
    if (own) return { ...i, pick: own.id, fixes: [own] };
    const k = i.ready && watching ? i.fixes.findIndex((f) => f.id === i.pick) : -1;
    return k < 0 ? i : { ...i, fixes: i.fixes.map((f, n) => (n === k ? withWords(input, f, i.ready) : f)) };
  }), [all, marks, watching, input]);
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
  const best = useCallback((i: HelpItem) => i.fixes.find((f) => f.id === i.pick) ?? i.fixes[0] ?? null, []);
  const settled = useCallback((i: HelpItem) => { const f = best(i); return !!f && !f.setOff && settledFix([f]) === f; }, [best]);
  const watch = useCallback(() => { setWatching((n) => n + 1); return () => setWatching((n) => n - 1); }, []);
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
    const writes = stamped(o.fix.writes, userName, new Date().toISOString());
    const made: HelpDone = { id: newId(), title: o.item.title, label: o.fix.label, effect: o.fix.effect ?? '', shows: o.fix.shows, writes, undo: undoWrites(d, writes), at: new Date() };
    write(writes, `Help: ${o.fix.label} (${o.item.title})`.slice(0, 200));
    setDone((x) => [made, ...x]);
    toast.success(`Corrected on ${stepMeta(o.item.step).label}. ${o.fix.effect ?? ''}`.trim());
    return true;
  }, [write, userName]);
  const recordSetOff = useCallback(async (item: HelpItem, fix: HelpFix) => {
    const s = fix.setOff!;
    setBusy(true);
    try {
      const id = await addSetOff(client.id, financialYear, userName, { side: s.side, method: s.method, tax: s.tax, drc03Id: s.drc03Id });
      await reloadPayables();
      if (!alive.current) return;
      setDone((x) => [{ id: newId(), title: item.title, label: fix.label, effect: fix.effect ?? '', shows: fix.shows, writes: [], undo: [], at: new Date(), setOffId: id }, ...x]);
      toast.success(`Set off on Payables. ${fix.effect ?? ''}`.trim());
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { if (alive.current) setBusy(false); }
  }, [client.id, financialYear, userName, reloadPayables]);
  const oneClick = useCallback((item: HelpItem, fix: HelpFix): HelpOpened | null => {
    if (fix.setOff) { void recordSetOff(item, fix); return null; }
    const o = openFix(item, fix);
    // A GSTR-9C line it opens is named under the button already (helpAnswers.ts).
    if (o.preview.opens.length && !fix.effect) return o;
    applyFix(o);
    return null;
  }, [openFix, applyFix, recordSetOff]);
  const applyAll = useCallback((picks: FixPick[]) => {
    const n = now.current;
    const words = new Map(items.map((i) => [i.id, i]));
    const r = correctAll({ ...input, docs: n.docs, workings: n.workings }, picks, findIn, (f, fix, y) => {
      const i = words.get(f.id);
      if (!fix) return i?.pick === 'ai-words' ? wordsFix(y, i.lineKey, i.ready) : null;
      return i && i.pick === fix.id && i.ready ? withWords(y, fix, i.ready) : fix;
    });
    if (!r.writes.length) { toast.info('Nothing was left to correct.'); return; }
    const writes = stamped(r.writes, userName, new Date().toISOString());
    write(writes, `Help: ${r.made} corrections together`);
    setDone((x) => [{ id: newId(), title: 'made together', label: `${r.made} correction${r.made === 1 ? '' : 's'}`, effect: '', shows: [], writes, undo: r.undo, at: new Date() }, ...x]);
    toast.success(`${r.made} corrected.${r.left ? ` ${r.left} no longer applied and ${r.left === 1 ? 'is' : 'are'} still listed.` : ''} One Undo takes them all back.`);
  }, [items, input, findIn, userName, write]);
  const undoable = useCallback((d: HelpDone) => (d.setOffId ? setOffs.some((o) => o.id === d.setOffId && !o.deletedAt) : stillAsWritten(docs, d.writes) && !fixRefusal(docs, { id: '', label: '', shows: [], writes: d.undo }, { readOnly, canEditSource, canEditHsn, canEditReasons, can: (x) => can(x, client.id) })),
    [docs, setOffs, readOnly, canEditSource, canEditHsn, canEditReasons, can, client.id]);
  const undo = useCallback((d: HelpDone) => {
    if (d.setOffId) {
      setBusy(true);
      void removeSetOff(d.setOffId, userName, 'Undone on the Help step').then(reloadPayables)
        .then(() => { if (alive.current) setDone((x) => x.filter((y) => y.id !== d.id)); })
        .catch((e: unknown) => { toast.error(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (alive.current) setBusy(false); });
      return;
    }
    if (!stillAsWritten(now.current.docs, d.writes)) { toast.error('This was changed again since, so it cannot be undone from here.'); return; }
    write(d.undo, `Help: undone (${d.label}, ${d.title})`.slice(0, 200));
    setDone((x) => x.filter((y) => y.id !== d.id));
  }, [write, userName, reloadPayables]);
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
    targetOf, refusal, openFix, applyFix, oneClick, best, settled, applyAll, watch, busy, portalHsnRead: !!portalHsn, done, undoable, undo, mark,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

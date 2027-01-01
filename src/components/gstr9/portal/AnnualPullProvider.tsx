import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { portalAllowed } from '@/lib/device';
import { noPortalLinkToast } from '@/lib/portalLinkToast';
import {
  jobsOfRun, pullItems, pullJobs, pullLines, pullPayload, runItems, runsOnePull, tally, tallyWords, ONE_PULL_VERSION,
  type HeldMap, type JobState, type PullChoice, type PullItem, type PullJobOut, type PullKey, type PullLine, type RunItem,
} from '@/lib/gstr9/annualPull';
import { loadHeld, loadRuns, saveRun, type KeptFigure, type PullRun } from '@/lib/gstr9/annualPullLoad';
import {
  clearFormulas, describePath, gstr3bIncoming, gstr9FileMismatch, gstr9Incoming, gstr9RawMeta, isPullFailed, newerThanApplied,
} from '@/lib/gstr9/portalImport';
import { applyPortalImport, diffPortalImport, parseGstr9Calc, periodsForFY } from '@/lib/gstr9/portalParser';
import { loadAsFiledGstr3b, loadGstr9Calc } from '@/lib/gstr9/store';
import { FY_MONTHS, type PortalDoc } from '@/lib/gstr9/types';
import { todayIST } from '@/lib/gstr9/filedStatus';
import { useLiveChanges } from '@/lib/live/useLive';
import { useT15Portal } from '../gstr9form/T15Portal';
import { useWorkspace } from '../WorkspaceContext';
import { AnnualPullDialog } from './AnnualPullDialog';
import { AnnualPullCtx, type ActiveRun, type AnnualPull } from './annualPullContext';
import { useExtensionBridge } from './useExtensionBridge';
import { usePortalHsn } from './usePortalHsn';

const POLL_MS = 10_000;
/** The portal may take 20 minutes over a GSTR-1 file: silence longer than this ends the wait. */
const SILENT_MS = 25 * 60_000;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const store = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const keep = (k: string, v: string | null) => { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* private window */ } };

/** The one portal pull of GSTR-9 / 9C (annualPull.ts, docs §88): what is held, the run, and its figures put in the working. */
export const AnnualPullProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ws = useWorkspace();
  const { client, financialYear, workings, locked, readOnly, isStaff, update, reloadFiledG9, refreshLive } = ws;
  const bridge = useExtensionBridge(client.id);
  const hsn = usePortalHsn();
  const t15 = useT15Portal();
  const live = useRef({ docs: ws.docs, readOnly, hsn, t15 });
  live.current = { docs: ws.docs, readOnly, hsn, t15 };
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const quarterly = workings.ctx.quarterlyEnds;
  const items = useMemo<PullItem[]>(() => {
    const ps = periodsForFY(financialYear);
    return pullItems({
      financialYear, today: todayIST(), locked, registrationDate: client.registration_date,
      cancellationDate: client.registration_cancellation_date, quarterEnds: (quarterly ?? []).map((m) => ps[FY_MONTHS.indexOf(m)]),
    });
  }, [financialYear, locked, client.registration_date, client.registration_cancellation_date, quarterly]);

  const [held, setHeld] = useState<HeldMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<ActiveRun | null>(null);
  const [runs, setRuns] = useState<PullRun[]>([]);
  const [kept, setKept] = useState<KeptFigure[]>([]);
  const [asked, setAsked] = useState<PullKey[] | null>(null);
  const [showing, setShowing] = useState(false);
  const runRef = useRef<ActiveRun | null>(null);
  const heldRef = useRef<HeldMap | null>(null);
  const totals = useRef({ filled: 0, kept: new Map<string, KeptFigure>() });
  const lastNews = useRef(0);
  const mine = `gstk_annual_pull:${client.id}|${financialYear}`;

  const lines = useMemo(() => (held ? pullLines(items, held, Date.now()) : null), [items, held]);

  const read = useCallback(async (only?: PullKey[]): Promise<HeldMap | null> => {
    try {
      const fresh = await loadHeld(client.id, financialYear, items, only);
      if (!alive.current) return null;
      const next: HeldMap = only ? new Map([...(heldRef.current ?? new Map())].filter(([k]) => !only.includes(k.split('|')[0] as PullKey))) : new Map();
      fresh.forEach((v, k) => next.set(k, v));
      heldRef.current = next;
      setHeld(next);
      setError(null);
      return next;
    } catch (e) {
      if (alive.current) setError(errMsg(e));
      return null;
    }
  }, [client.id, financialYear, items]);

  const readRuns = useCallback(async () => {
    try { const l = await loadRuns(client.id, financialYear); if (alive.current) setRuns(l); return l; } catch { return []; }
  }, [client.id, financialYear]);

  // ── Figures into the working ──────────────────────────────────────────────
  /** Blank cells and earlier portal figures take the pulled ones; a figure a person typed stays, and is listed. */
  const putIn = useCallback(async (final: boolean) => {
    const L = live.current;
    if (L.readOnly) return;
    const note = (path: string, was: number, portal: number) =>
      totals.current.kept.set(path, { label: describePath(path, financialYear).label, held: was, portal });
    const [calc, months] = await Promise.all([loadGstr9Calc(client.id, financialYear).catch(() => null), loadAsFiledGstr3b(client.id, financialYear).catch(() => [])]);
    if (!alive.current || live.current.readOnly) return;
    const doc = live.current.docs.portal;

    if (calc?.summary && !isPullFailed(calc.status) && !/^uploaded/i.test(calc.status ?? '') && newerThanApplied(calc.updatedAt, doc.gstr9Meta)) {
      try {
        const parsed = parseGstr9Calc(calc.summary, financialYear);
        const wrong = gstr9FileMismatch(parsed, client.gstin, financialYear);
        if (wrong) { if (final) toast.error(wrong); } else if (Object.values(parsed.found).some(Boolean)) {
          const all = diffPortalImport(doc, gstr9Incoming(parsed), (p) => p);
          all.filter((c) => c.manual).forEach((c) => note(c.path, c.current, c.incoming));
          const put = all.filter((c) => !c.manual);
          const raw = gstr9RawMeta(calc.summary);
          update('portal', (d) => ({
            ...clearFormulas(applyPortalImport(d, put), put.map((c) => c.path)),
            gstr9Meta: { source: 'extension', arn: calc.arn ?? raw.arn, filedDate: calc.filedDate ?? raw.filedDate, status: calc.status, fetchedAt: calc.updatedAt, t8aNotComputed: !parsed.found.t8A },
          }), { action: 'GSTR-9 system-computed figures from the one portal pull' });
          totals.current.filled += put.length;
        }
      } catch (e) { if (final) toast.error(errMsg(e)); }
      live.current.hsn.fromPull(calc);
    }

    const imp = gstr3bIncoming(months, financialYear);
    const fresh = imp.months.filter((m) => doc.monthMeta[m]?.source !== 'as_filed_3b' || newerThanApplied(imp.metas[m]?.fetchedAt ?? null, doc.monthMeta[m]));
    if (fresh.length) {
      const only = { months: Object.fromEntries(fresh.map((m) => [m, imp.incoming.months![m]])) as PortalDoc['months'] };
      const all = diffPortalImport(doc, only, (p) => p);
      all.filter((c) => c.manual).forEach((c) => note(c.path, c.current, c.incoming));
      const put = all.filter((c) => !c.manual);
      update('portal', (d) => {
        const next = clearFormulas(applyPortalImport(d, put), put.map((c) => c.path));
        const monthMeta = { ...next.monthMeta };
        fresh.forEach((m) => { monthMeta[m] = { ...imp.metas[m]! }; });
        return { ...next, monthMeta };
      }, { action: 'As-filed GSTR-3B from the one portal pull' });
      totals.current.filled += put.length;
    }
    setKept([...totals.current.kept.values()]);
  }, [client.id, client.gstin, financialYear, update]);

  // ── The run ───────────────────────────────────────────────────────────────
  const record = useCallback(async (r: ActiveRun, h: HeldMap, over: boolean): Promise<RunItem[]> => {
    const list = runItems(r.jobs, pullLines(items, h, Date.now()), r.since, r.states, over);
    try {
      await saveRun(client.id, financialYear, { id: r.id, items: list, kept: [...totals.current.kept.values()], filled: totals.current.filled, extVersion: r.ext }, over);
    } catch (e) { if (over && !/annual_pull_run_save|already recorded/.test(errMsg(e))) toast.error(`The record of this pull was not kept: ${errMsg(e)}`); }
    return list;
  }, [client.id, financialYear, items]);

  const ending = useRef(false);
  const finish = useCallback(async () => {
    const r = runRef.current;
    if (!r || ending.current) return;
    ending.current = true;
    try {
      const h = (await read()) ?? heldRef.current ?? new Map();
      await putIn(true);
      if (!alive.current) return;
      const list = await record(r, h, true);
      runRef.current = null;
      setRun(null);
      keep(mine, null);
      await Promise.all([readRuns(), reloadFiledG9(), refreshLive()]);
      if (r.jobs.some((j) => j.key === 'refunds') && !live.current.readOnly) void live.current.t15.run({ auto: true });
      const t = tally(list);
      (t.failed || t.waiting ? toast.warning : toast.success)(`Portal pull over: ${tallyWords(t)}.`, { duration: 12000, action: { label: 'See', onClick: () => setShowing(true) } });
    } finally { ending.current = false; }
  }, [read, putIn, record, readRuns, reloadFiledG9, refreshLive, mine]);
  const finishRef = useRef(finish);
  finishRef.current = finish;

  const setBoth = (r: ActiveRun | null) => { runRef.current = r; setRun(r); };

  // What the extension says of each job, and the end.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window || !runRef.current) return;
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      const r = runRef.current;
      const mark = (label: unknown, state: unknown, n: unknown): ActiveRun => {
        const job = r.jobs.find((j) => j.label === label);
        if (!job) return r;
        const s: JobState['state'] = state === 'started' ? 'running' : state === 'done' || state === 'failed' || state === 'not_run' ? state : 'waiting';
        r.states = { ...r.states, [job.key]: { state: s, note: typeof n === 'string' ? n : null } };
        return r;
      };
      const q = d.__gstkPullQueueProgress as { label?: string; state?: string; note?: string } | undefined;
      if (q) {
        mark(q.label, q.state, q.note);
        lastNews.current = Date.now();
        setBoth({ ...r, now: q.state === 'started' ? q.label ?? null : r.now });
      }
      const done = d.__gstkPullQueueDone as { results?: Array<{ label?: string; state?: string; note?: string }> } | undefined;
      if (done) {
        const res = done.results ?? [];
        // Another Pull's end (the Reports Hub in this browser) names none of these jobs.
        if (!res.some((x) => r.jobs.some((j) => j.label === x.label))) return;
        res.forEach((x) => mark(x.label, x.state, x.note));
        setBoth({ ...r });
        void finishRef.current();
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const active = !!run;
  useEffect(() => {
    if (!active) return;
    let seen = '';
    const t = setInterval(async () => {
      const r = runRef.current;
      if (!r || ending.current) return;
      const h = await read(r.jobs.map((j) => j.key));
      if (!h || runRef.current?.id !== r.id || ending.current) return;
      const now = [...h].map(([k, v]) => `${k}:${v.triedAt ?? ''}`).sort().join(';');
      if (seen && now !== seen) {
        lastNews.current = Date.now();
        await putIn(false);
        void record(runRef.current ?? r, h, false);
      }
      seen = now;
      if (Date.now() - lastNews.current > SILENT_MS) void finishRef.current();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [active, read, putIn, record]);

  // Opened again while this tab's own run goes on: follow it from its record.
  useEffect(() => {
    if (!isStaff) return;
    void readRuns().then((l) => {
      const id = store(mine);
      const r = id ? l.find((x) => x.id === id && !x.finishedAt) : null;
      if (!r || runRef.current || !alive.current) { if (id && !r) keep(mine, null); return; }
      totals.current = { filled: r.filled, kept: new Map(r.kept.map((k) => [k.label, k])) };
      setKept(r.kept);
      lastNews.current = Date.now();
      setBoth({ id: r.id, since: Date.parse(r.startedAt) - 60_000, jobs: jobsOfRun(r.items), states: {}, now: null, ext: r.extVersion });
    });
  }, [isStaff, mine, readRuns]);
  useLiveChanges(['annual_pull_runs'], { clientId: client.id, fy: financialYear, enabled: isStaff, minGapMs: 10_000 }, async () => { await readRuns(); });

  const open = useCallback((keys?: PullKey[]) => {
    if (!portalAllowed() || !isStaff) return;
    setAsked(keys ?? null);
    setShowing(true);
    if (!runRef.current) void read();
  }, [isStaff, read]);

  const start = useCallback((choice: PullChoice) => {
    if (!portalAllowed() || runRef.current) return;
    if (!bridge.ready) { noPortalLinkToast('pull from the portal'); return; }
    if (!runsOnePull(bridge.version)) {
      toast.error(`The GST Keeper Helper on this PC is ${bridge.version ? `at ${bridge.version}` : 'an old version'}. This pull needs ${ONE_PULL_VERSION} or later: update the Helper, then try again.`);
      return;
    }
    const jobs = heldRef.current ? pullJobs(pullLines(items, heldRef.current, Date.now()), choice) : [];
    if (!jobs.length) { toast.info('Nothing to fetch with this choice.'); return; }
    const r: ActiveRun = { id: crypto.randomUUID(), since: Date.now() - 30_000, jobs, states: {}, now: jobs[0].label, ext: bridge.version };
    totals.current = { filled: 0, kept: new Map() };
    setKept([]);
    lastNews.current = Date.now();
    bridge.start(pullPayload(jobs), (ok, err) => {
      if (!ok) { toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`); return; }
      setBoth(r);
      keep(mine, r.id);
      void record(r, heldRef.current!, false);
      toast.success('A GST portal tab is opening. Type the CAPTCHA there once; everything else goes on by itself.');
    });
  }, [bridge, items, mine, record]);

  const stopWatching = useCallback(() => { void finish(); }, [finish]);

  const last = runs[0] ?? null;
  const results = useMemo(() => (run && lines ? runItems(run.jobs, lines, run.since, run.states, false) : last?.items ?? null), [run, lines, last]);
  const value = useMemo<AnnualPull>(() => ({
    ready: bridge.ready, version: bridge.version, lines, error, run, results, last, kept: run ? kept : last?.kept ?? [], open, start, stopWatching,
  }), [bridge.ready, bridge.version, lines, error, run, results, last, kept, open, start, stopWatching]);

  return (
    <AnnualPullCtx.Provider value={value}>
      {children}
      {t15.dialog}
      <AnnualPullDialog open={showing} onOpenChange={setShowing} asked={asked} onAsk={setAsked} />
    </AnnualPullCtx.Provider>
  );
};

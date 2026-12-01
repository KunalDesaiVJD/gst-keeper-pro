import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CloudDownload, Download, Loader2, RefreshCw, Search, ShieldAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs } from '@/components/ui/tabs';
import { useAuth } from '@/contexts/AuthContext';
<<<<<<< HEAD
import { cn } from '@/lib/utils';
import { formatPulledAt } from '@/lib/pullStamp';
import {
  dmy, filingVerdict, verdictFilter,
=======
import { supabase } from '@/integrations/supabase/client';
import { currentActorId } from '@/lib/changeLogHeaders';
import { cn } from '@/lib/utils';
import { formatPulledAt } from '@/lib/pullStamp';
import {
  annualPeriodOf, dmy, filingVerdict, verdictFilter,
>>>>>>> origin/claude/project-thread-6dpbqh
  type FilingFilter, type FilingTone, type FilingVerdict, type PortalFiling,
} from '@/lib/gstr9/filedStatus';
import { loadAnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import { accentClass, FilingStatusCell, filingTitle } from './FilingStatusCell';
import { FilingPullDialog, type FilingPullRow } from './FilingPullDialog';
<<<<<<< HEAD
import { useAnnualStatusPull } from './useAnnualStatusPull';
=======
>>>>>>> origin/claude/project-thread-6dpbqh
import { applicability, croreText, panOf, thresholdsFor, type Applicability, type ApplicabilityInput, type Override, type SchemeChange } from '@/lib/gstr9/applicability';
import { dmyOf } from '@/lib/gstr9/activePeriod';
import { renderReportToExcel, type ReportTable, type RowTone } from '@/utils/allClientsReports';
import { useStaffList } from '@/hooks/useStaffList';
import { loadRegister, saveTurnover, signoffStateOf, type RegisterClient, type TurnoverPatch } from '@/lib/gstr9/register';
import {
  changesSinceSignoff, daysInStage, displayName, isMine, isMyTurn, loadsOf, nextSentence, ownerOf, STAGE_META, toSignoffState,
  type SignoffState,
} from '@/lib/gstr9/signoffFlow';
import { loadSignoffRow } from '@/lib/gstr9/store';
import { SheetGrid, type GridColumn } from '../grid/SheetGrid';
import { KpiTile, Note } from '../ui';
import { CountBadge, StepTab, StepTabsList, ViewSwitch } from '../reco/StepTabs';
import { fmtWhen } from '../overview/steps';
import { useSignoffActor } from '../signoff/useSignoffActor';
import { BulkAllotDialog } from './BulkAllotDialog';
import { RegisterSignoffContext, type PersonFilter, type RegisterSignoffValue, type SignoffRowInfo, type StageFilter } from './signoffContext';
import { SignoffCell, signoffLabel, signoffTitle } from './SignoffCell';
import { SignoffHeader, stageFilterLabel } from './SignoffHeader';
import { useInvalidateApplicability } from './useApplicability';
import { OverrideDialog, type OverrideTarget } from './OverrideDialog';

/** What staff decide per client and year (client_annual_turnover). */
interface Entry {
  turnover: number | null;
  opt9: boolean;
  opt9c: boolean;
  note: string;
  /** The superadmin's override over the turnover rule (null = auto), and who set it when. */
  ovr9: Override | null;
  ovr9c: Override | null;
  ovrReason: string;
  ovrBy: string | null;
  ovrAt: string | null;
}

interface Row extends Entry, SignoffRowInfo {
  c: RegisterClient;
  type: string;
  /** Other clients with the same PAN — aggregate turnover is the PAN's. */
  siblings: string[];
  a: Applicability;
  /** What the engine was given (without changes), for the override dialog. */
  input: ApplicabilityInput;
  inactive: boolean;
  /** Deactivated during this FY: the working covers the months before the date. */
  inactivePart: boolean;
  /** What the GST portal last said about the year's GSTR-9 / 9C (filedStatus.ts), and its verdict. */
  f9: PortalFiling | null;
  f9c: PortalFiling | null;
  v9: FilingVerdict;
  v9c: FilingVerdict;
}

const TONE_RANK: Record<FilingTone, number> = { bad: 4, warn: 3, good: 2, info: 1, muted: 0 };
/** The worse of a row's two returns, for its accent. */
const rowFilingTone = (r: Pick<Row, 'v9' | 'v9c'>): FilingTone | null => {
  const t = TONE_RANK[r.v9.tone] >= TONE_RANK[r.v9c.tone] ? r.v9.tone : r.v9c.tone;
  return t === 'muted' || t === 'info' ? null : t;
};
/** A row's portal-status filter: the worse return that is filed at all decides. */
const inFilingFilter = (r: Pick<Row, 'v9' | 'v9c' | 'a' | 'f9c'>, f: FilingFilter): boolean => {
  const a = verdictFilter(r.v9.key);
  const b = r.a.file9c || r.f9c ? verdictFilter(r.v9c.key) : null;
  if (f === 'filed') return a === 'filed' && (b === null || b === 'filed');
  return a === f || b === f;
};
const FILING_FILTER_LABEL: Record<FilingFilter, string> = { filed: 'Filed on the portal', pending: 'Pending (not yet due)', overdue: 'Overdue', not_pulled: 'Not pulled / pull failed' };

type Filter = 'all' | 'file' | 'needed' | 'exempt' | 'na';
/** Whose work: everyone's, allotted to me, or waiting on me now. */
type View = 'all' | 'mine' | 'turn';

const NOT_STARTED = toSignoffState(null);

const EMPTY: Entry = { turnover: null, opt9: false, opt9c: false, note: '', ovr9: null, ovr9c: null, ovrReason: '', ovrBy: null, ovrAt: null };

const typeLabel = (c: RegisterClient): string => {
  if (c.registration_type === 'Regular' || !c.registration_type) return c.regular_sub_type === 'Builder' ? 'Regular · Builder' : 'Regular';
  if (c.registration_type === 'IFF') return 'Regular (QRMP · IFF)';
  return c.registration_type;
};

const crore = (n: number | null): string => (n === null ? '' : `₹${(n / 1_00_00_000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} crore`);

const OVR_TEXT: Record<Override, string> = { required: 'Required (superadmin)', not_required: 'Not required (superadmin)' };

const overrideText = (r: Row): string =>
  !r.ovr9 && !r.ovr9c ? 'Auto'
    : [r.ovr9 ? `9: ${r.ovr9 === 'required' ? 'Required' : 'Not required'}` : '', r.ovr9c ? `9C: ${r.ovr9c === 'required' ? 'Required' : 'Not required'}` : ''].filter(Boolean).join(' · ');

const overrideTitle = (r: Row): string | undefined =>
  !r.ovr9 && !r.ovr9c ? undefined
    : [`Overridden by ${r.ovrBy ?? 'the superadmin'}${r.ovrAt ? ` on ${dayText(r.ovrAt)}` : ''}`, r.ovrReason ? `Reason: ${r.ovrReason}` : '',
      r.a.gstr9 === 'not_applicable' ? `Not applied: ${r.a.notApplicable}` : ''].filter(Boolean).join(' · ');

const g9Label = (r: Row): string => {
  if (r.a.gstr9 === 'not_applicable') return 'Not applicable';
  if (r.a.overridden9) return OVR_TEXT[r.a.overridden9];
  if (r.a.gstr9 === 'unknown') return 'Turnover needed';
  if (r.a.gstr9 === 'required') return 'Required';
  return r.a.file9 ? 'Exempt — filing (client wishes)' : 'Exempt — not filing';
};

const g9cLabel = (r: Row): string => {
  if (r.a.gstr9c === 'not_applicable') return '—';
  if (r.a.overridden9c) return OVR_TEXT[r.a.overridden9c];
  if (r.a.gstr9c === 'unknown') return '—';
  if (r.a.gstr9c === 'required') return 'Required';
  if (!r.a.file9) return 'Not required';
  return r.a.file9c ? 'Preparing (client wishes)' : 'Not required';
};

const inFilter = (r: Row, f: Filter): boolean =>
  f === 'all' ? true
    : f === 'file' ? r.a.file9 || r.a.file9c
      : f === 'needed' ? r.a.gstr9 === 'unknown'
        : f === 'exempt' ? r.a.gstr9 === 'exempt' && !r.a.file9
          : r.a.gstr9 === 'not_applicable';

const returnsText = (a: Applicability): string =>
  a.file9 ? (a.file9c ? 'GSTR-9 + 9C' : 'GSTR-9 only')
    : a.gstr9 === 'unknown' ? 'Turnover not typed'
      : a.gstr9 === 'not_applicable' ? 'Not applicable' : 'Exempt — not filing';

const inStageFilter = (r: SignoffRowInfo, f: StageFilter): boolean => {
  if (f === 'unallotted') return !r.s.preparer && r.s.stage !== 'locked';
  if (f === 'changed') return changesSinceSignoff(r.s) > 0;
  if (f === 'stuck') return (daysInStage(r.s) ?? 0) >= 14;
  return r.s.stage === f;
};

const holds = (r: SignoffRowInfo, id: string) => [r.s.preparer, r.s.verifier, r.s.reviewer].some((p) => p?.id === id);

const dayText = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** A return decided by the superadmin's override, not the turnover. */
const OverrideBadge: React.FC<{ o: Override }> = ({ o }) => (
  <Badge variant={o === 'required' ? 'default' : 'secondary'} className="gap-1 text-[10px]">
    <ShieldAlert className="h-3 w-3" aria-hidden />{o === 'required' ? 'Required' : 'Not required'} · override
  </Badge>
);

const VIEW_KEY = (userId: string) => `ar-register-view:${userId}`;

/**
 * The Annual Return home: every client for the year, its aggregate turnover
 * (typed or pasted here, one figure per PAN), and what that means — GSTR-9
 * required above ₹2 crore, GSTR-9C above ₹5 crore (applicability.ts). Below a
 * threshold the return is exempt and is prepared only if the client wishes,
 * which is ticked here per return. Opens each client's working.
 */
export const ApplicabilityRegister: React.FC<{ financialYear: string; onOpen: (clientId: string, extra?: Record<string, string>) => void }> = ({ financialYear, onOpen }) => {
  const { user, isStaffRole } = useAuth();
  const by = user?.firstName || user?.email || 'staff';
  const readOnly = !isStaffRole();
  const invalidate = useInvalidateApplicability();
  const me = useSignoffActor();
  const { staff, loading: staffLoading, error: staffError, reload: reloadStaff } = useStaffList();

  const [clients, setClients] = useState<RegisterClient[]>([]);
  const [entries, setEntries] = useState<Map<string, Entry>>(new Map());
  const [working, setWorking] = useState<Map<string, SignoffState>>(new Map());
  const [schemes, setSchemes] = useState<Map<string, SchemeChange[]>>(new Map());
  const [view, setViewState] = useState<View>(() => {
    try {
      const v = me.id ? localStorage.getItem(VIEW_KEY(me.id)) : null;
      return v === 'mine' || v === 'turn' || v === 'all' ? v : 'all';
    } catch { return 'all'; }
  });
  const viewChosen = useRef(false);
  const setView = useCallback((v: View) => {
    viewChosen.current = true;
    setViewState(v);
    try { if (me.id) localStorage.setItem(VIEW_KEY(me.id), v); } catch { /* storage unavailable */ }
  }, [me.id]);
  const [stageFilter, setStageFilter] = useState<StageFilter | null>(null);
  const [personFilter, setPersonFilter] = useState<PersonFilter | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const restoreFocusRef = useRef<(() => void) | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const isSuper = !readOnly && me.isSuperadmin;
  const [overrideFor, setOverrideFor] = useState<OverrideTarget | null>(null);
  const openOverride = useCallback((r: Row) => setOverrideFor({
    clientId: r.id, name: r.c.name, gstin: r.c.gstin, input: r.input,
    current9: r.ovr9, current9c: r.ovr9c, reason: r.ovrReason, by: r.ovrBy, at: r.ovrAt,
  }), []);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [filings, setFilings] = useState<Map<string, { g9: PortalFiling | null; g9c: PortalFiling | null }>>(new Map());
  const [filingFilter, setFilingFilter] = useState<FilingFilter | null>(null);
  const seq = useRef(0);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const d = await loadRegister(financialYear);
      if (mine !== seq.current) return;
      setClients(d.clients);
      setWorking(d.working);
      setSchemes(d.schemes);
      setEntries(new Map([...d.turnover].map(([id, t]) => [id, {
        turnover: t.aggregate_turnover === null ? null : Number(t.aggregate_turnover),
        opt9: t.gstr9_opt_in,
        opt9c: t.gstr9c_opt_in,
        note: t.applicability_note ?? '',
        ovr9: t.gstr9_override ?? null,
        ovr9c: t.gstr9c_override ?? null,
        ovrReason: t.override_reason ?? '',
        ovrBy: t.override_by_name ?? null,
        ovrAt: t.override_at ?? null,
      }])));
    } catch (e) {
      if (mine === seq.current) toast.error('Could not load the clients: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [financialYear]);

  useEffect(() => { void load(); }, [load]);

  // What the GST portal last said about each client's GSTR-9 / 9C (read apart: a failure here never hides the register).
  const loadFilings = useCallback(async () => {
    try {
      setFilings(await loadAnnualFilings(financialYear));
    } catch (e) {
      toast.error('Could not read the GSTR-9 / 9C filed status: ' + (e instanceof Error ? e.message : String(e)));
    }
  }, [financialYear]);
  useEffect(() => { setFilings(new Map()); void loadFilings(); }, [loadFilings]);
<<<<<<< HEAD
  const pull = useAnnualStatusPull(financialYear, filings, loadFilings);
  const { pulling } = pull;

=======

  // The browser extension (it and this page can load in either order).
  const [ext, setExt] = useState<{ ready: boolean; version: string | null }>({ ready: false, version: null });
  const [pullDialog, setPullDialog] = useState<{ loading: boolean; rows: FilingPullRow[] } | null>(null);
  const [pulling, setPulling] = useState<{ ids: string[]; since: number } | null>(null);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) setExt({ ready: true, version: typeof d.version === 'string' ? d.version : null });
      const res = d.__gstkPullSectionAllClientsResult as { ok?: boolean; error?: string; count?: number } | undefined;
      if (res && e.source === window) {
        if (res.ok) toast.info(`Portal tab opened: ${res.count ?? ''} client${res.count === 1 ? '' : 's'} to log in. Type each CAPTCHA; the status fills in here as each is read.`);
        else { toast.error('The pull did not start: ' + (res.error || 'the extension gave no reason')); setPulling(null); }
      }
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, '*');
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    return () => { window.removeEventListener('message', onMsg); clearTimeout(t1); clearTimeout(t2); };
  }, []);
  // While a pull runs, read the status again every 15 s until each client picked has been tried (at most ~2 min a client).
  useEffect(() => {
    if (!pulling) return;
    const until = pulling.since + Math.max(5, pulling.ids.length * 2) * 60_000;
    const t = setInterval(() => {
      if (Date.now() > until) { setPulling(null); return; }
      void loadFilings();
    }, 15_000);
    return () => clearInterval(t);
  }, [pulling, loadFilings]);
>>>>>>> origin/claude/project-thread-6dpbqh

  const byPan = useMemo(() => {
    const m = new Map<string, string[]>();
    clients.forEach((c) => {
      const p = panOf(c.gstin);
      if (p) m.set(p, [...(m.get(p) ?? []), c.id]);
    });
    return m;
  }, [clients]);

  const allRows = useMemo<Row[]>(() => clients.map((c) => {
    const e = entries.get(c.id) ?? EMPTY;
    const pan = panOf(c.gstin);
    const input: ApplicabilityInput = {
      financialYear,
      registrationType: c.registration_type,
      schemeHistory: schemes.get(c.id),
      registrationDate: c.registration_date,
      cancellationDate: c.cancellation_date || c.registration_cancellation_date,
      registrationCancellationDate: c.registration_cancellation_date,
      inactiveFrom: c.inactive_from,
      turnover: e.turnover,
      gstr9OptIn: e.opt9,
      gstr9cOptIn: e.opt9c,
      gstr9Override: e.ovr9,
      gstr9cOverride: e.ovr9c,
    };
    const a = applicability(input);
    const st = working.get(c.id) ?? NOT_STARTED;
    const fl = filings.get(c.id);
    const f9 = fl?.g9 ?? null;
    const f9c = fl?.g9c ?? null;
    return {
      f9,
      f9c,
      v9: filingVerdict('GSTR-9', a, f9, financialYear),
      v9c: filingVerdict('GSTR-9C', a, f9c, financialYear),
      ...e,
      id: c.id,
      name: c.name,
      gstin: c.gstin,
      c,
      type: a.partYear ? `${typeLabel(c)} · part year` : typeLabel(c),
      pan,
      siblings: pan ? (byPan.get(pan) ?? []).filter((id) => id !== c.id) : [],
      a,
      input,
      s: st,
      returns: returnsText(a),
      inScope: a.file9 || a.gstr9 === 'unknown' || st.sheets > 0 || (st.stage !== 'not_started' && st.stage !== 'preparing'),
      // Inactive with a date: only the years after it count as inactive; the year it falls in is a
      // part-year working (activePeriod.ts), and earlier years are full years.
      inactive: !!c.inactive_at_hand && (!c.inactive_from || a.period.months.length === 0),
      inactivePart: !!c.inactive_at_hand && !!c.inactive_from && a.period.months.length > 0 && !!a.period.endReason,
    };
  }), [clients, entries, working, schemes, byPan, financialYear, filings]);

  const visible = useMemo(() => allRows.filter((r) => showInactive || !r.inactive || r.a.file9), [allRows, showInactive]);
  const counts = useMemo(() => {
    const n = (f: Filter) => visible.filter((r) => inFilter(r, f)).length;
    return { all: visible.length, file: n('file'), needed: n('needed'), exempt: n('exempt'), na: n('na') };
  }, [visible]);
  const needle = q.trim().toLowerCase();
  const inView = useCallback((r: Row, v: View) => (v === 'all' ? true : v === 'mine' ? isMine(r.s, me) : r.inScope && isMyTurn(r.s, me)), [me]);
  // The register before the Sign-off column's own filters: what their counts are taken over.
  const base = useMemo(
    () => visible.filter((r) => inFilter(r, filter) && inView(r, view) && (!filingFilter || inFilingFilter(r, filingFilter))
      && (!needle || `${r.c.name} ${r.c.gstin ?? ''}`.toLowerCase().includes(needle))),
    [visible, filter, needle, view, inView, filingFilter],
  );
  const baseIds = useMemo(() => new Set(base.map((r) => r.id)), [base]);
  const rows = useMemo(
    () => visible.filter((r) => r.id === openFor || (baseIds.has(r.id) && (!stageFilter || (r.inScope && inStageFilter(r, stageFilter)))
      && (!personFilter || (personFilter === 'unallotted' ? r.inScope && inStageFilter(r, 'unallotted') : holds(r, personFilter === 'me' ? me.id : personFilter))))),
    // The row whose popover is open stays while it is open: acting on it (in "My turn") must not pull it away mid-action.
    [visible, baseIds, stageFilter, personFilter, me.id, openFor],
  );
  // Counted on the tab shown, like the rows the switch then shows.
  const viewCounts = useMemo(() => {
    const onTab = visible.filter((r) => inFilter(r, filter));
    return {
      mine: onTab.filter((r) => isMine(r.s, me)).length,
      turn: onTab.filter((r) => r.inScope && isMyTurn(r.s, me)).length,
    };
  }, [visible, filter, me]);
  const turnAnywhere = useMemo(() => visible.filter((r) => r.inScope && isMyTurn(r.s, me)).length, [visible, me]);
  // An employee with work waiting starts on "My turn" — decided once, on the first load; later changes never switch the view.
  const firstLoadDone = useRef(false);
  useEffect(() => {
    if (loading || firstLoadDone.current || !me.id) return;
    firstLoadDone.current = true;
    if (viewChosen.current || me.isManager) return;
    let stored: string | null = null;
    try { stored = localStorage.getItem(VIEW_KEY(me.id)); } catch { /* storage unavailable */ }
    if (!stored && turnAnywhere > 0) { viewChosen.current = true; setFilter('all'); setViewState('turn'); }
  }, [loading, me.isManager, me.id, turnAnywhere]);

  const stageCounts = useMemo(() => {
    const c: Partial<Record<StageFilter, number>> = {};
    const fs: StageFilter[] = ['unallotted', 'not_started', 'preparing', 'sent_back', 'prepared', 'verified', 'locked', 'changed', 'stuck'];
    const scoped = base.filter((r) => r.inScope);
    fs.forEach((f) => { c[f] = scoped.filter((r) => inStageFilter(r, f)).length; });
    return c;
  }, [base]);
  const personCounts = useMemo(() => {
    const m = new Map<string, number>();
    base.forEach((r) => {
      new Set([r.s.preparer?.id, r.s.verifier?.id, r.s.reviewer?.id].filter((x): x is string => !!x))
        .forEach((id) => m.set(id, (m.get(id) ?? 0) + 1));
    });
    return m;
  }, [base]);
  // Open work each person holds, over the workings being prepared this year (not those no longer filed).
  const loads = useMemo(() => loadsOf(allRows.filter((r) => r.inScope).map((r) => r.s)), [allRows]);
  const staffById = useMemo(() => new Map(staff.map((x) => [x.userId, x])), [staff]);
  const allotScope = useMemo(() => rows.filter((r) => r.inScope && r.s.stage !== 'locked'), [rows]);

  const patchRow = useCallback((clientId: string, st: SignoffState) => {
    setWorking((m) => { const n = new Map(m); n.set(clientId, st); return n; });
  }, []);
  const refreshRow = useCallback(async (clientId: string) => {
    const row = await loadSignoffRow(clientId, financialYear);
    if (!row) return null;
    const st = signoffStateOf(row);
    patchRow(clientId, st);
    return st;
  }, [financialYear, patchRow]);
  const openSignoff = useCallback((id: string, restore: () => void) => {
    restoreFocusRef.current = restore;
    setOpenFor(id);
  }, []);

  const signoffCtx = useMemo<RegisterSignoffValue>(() => ({
    me, financialYear, staff, staffById, staffLoading, staffError, reloadStaff, loads,
    openFor, setOpenFor, restoreFocusRef, patchRow, refreshRow, onOpen,
    stageFilter, setStageFilter, personFilter, setPersonFilter, stageCounts, personCounts,
    allotScope, openBulk: () => setBulkOpen(true),
  }), [me, financialYear, staff, staffById, staffLoading, staffError, reloadStaff, loads, openFor, patchRow, refreshRow, onOpen,
    stageFilter, personFilter, stageCounts, personCounts, allotScope]);

  const th = thresholdsFor(financialYear);
  const applicable = visible.filter((r) => r.a.gstr9 !== 'not_applicable');
  const entered = applicable.filter((r) => r.turnover !== null).length;
  const file9 = visible.filter((r) => r.a.file9);
  const file9c = visible.filter((r) => r.a.file9c);
  const allotted = file9.filter((r) => r.s.preparer || ['prepared', 'verified', 'locked'].includes(r.s.stage)).length;
  const at = (st: SignoffState['stage'][]) => file9.filter((r) => st.includes(r.s.stage)).length;
  const lockedN = at(['locked']);
  const toPrepare = at(['not_started', 'preparing']) + file9.filter((r) => r.s.stage === 'sent_back' && r.s.returned?.to === 'preparer').length;
  const toVerify = at(['prepared']) + file9.filter((r) => r.s.stage === 'sent_back' && r.s.returned?.to === 'verifier').length;
  const toReview = at(['verified']);
  const sentBack = at(['sent_back']);
  const changedN = file9.filter((r) => changesSinceSignoff(r.s) > 0).length;
  const stuck = file9.filter((r) => (daysInStage(r.s) ?? 0) >= 14).length;
  // The portal's filed status over the clients that file (or that the portal shows filed anyway).
  const filingRows = visible.filter((r) => r.a.file9 || r.v9.key === 'filed' || r.v9.key === 'filed_late');
  const filingN = (f: FilingFilter) => filingRows.filter((r) => inFilingFilter(r, f)).length;
  const filedN = filingN('filed');
  const overdueN = filingN('overdue');
  const pendingN = filingN('pending');
  const notPulledN = filingN('not_pulled');
  const lastRead = filingRows.flatMap((r) => [r.f9?.pulledAt, r.f9c?.pulledAt]).filter((x): x is string => !!x).sort().pop() ?? null;
  const pickFilingFilter = (f: FilingFilter) => { setFilingFilter(f); setFilter('all'); };
<<<<<<< HEAD
  const pullRowOf = (r: Row): FilingPullRow => ({
    id: r.id, name: r.c.name, gstin: r.c.gstin, g9: r.f9, g9c: r.f9c, v9: r.v9, v9c: r.v9c, files9c: r.a.file9c, blocked: null,
  });
  /** Every client that files, in this view. */
  const openPull = () => void pull.open(visible.filter((r) => r.a.file9 || r.a.file9c).map(pullRowOf));

=======

  // A pull is over once every client it took has been tried since it started.
  useEffect(() => {
    if (!pulling) return;
    const done = pulling.ids.filter((id) => {
      const fl = filings.get(id);
      const t = Math.max(Date.parse(fl?.g9?.triedAt ?? '') || 0, Date.parse(fl?.g9?.pulledAt ?? '') || 0);
      return t >= pulling.since - 60_000;
    }).length;
    if (done >= pulling.ids.length) { setPulling(null); toast.success(`GSTR-9 / 9C filed status read for ${done} client${done === 1 ? '' : 's'}.`); }
  }, [filings, pulling]);

  const openPull = async () => {
    const cands = visible.filter((r) => r.a.file9 || r.a.file9c);
    const base0: FilingPullRow[] = cands.map((r) => ({
      id: r.id, name: r.c.name, gstin: r.c.gstin, g9: r.f9, g9c: r.f9c, v9: r.v9, v9c: r.v9c, files9c: r.a.file9c, blocked: null,
    }));
    setPullDialog({ loading: true, rows: base0 });
    try {
      const creds = new Map<string, { gst_user_id: string | null; portal_login_issue: string | null }>();
      const ids = cands.map((r) => r.id);
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase.from('clients').select('id, gst_user_id, portal_login_issue').in('id', ids.slice(i, i + 200));
        if (error) throw new Error(error.message);
        (data ?? []).forEach((c) => creds.set(c.id, c));
      }
      setPullDialog({
        loading: false,
        rows: base0.map((r) => {
          const c = creds.get(r.id);
          return { ...r, blocked: !c?.gst_user_id ? 'No saved GST portal login' : c.portal_login_issue ? 'Portal password refused: fix it in Notices · Settings' : null };
        }),
      });
    } catch (e) {
      toast.error('Could not read the clients’ portal logins: ' + (e instanceof Error ? e.message : String(e)));
      setPullDialog({ loading: false, rows: base0 });
    }
  };
  const startPull = (ids: string[]) => {
    setPullDialog(null);
    const period = annualPeriodOf(financialYear);
    if (!period || !ids.length) return;
    setPulling({ ids, since: Date.now() });
    window.postMessage({ __gstkPullSectionAllClients: { mode: 'annual_status_pull', period_month: period, clientIds: ids, actorId: currentActorId() } }, '*');
    toast.info(`Pulling the GSTR-9 / 9C filed status of ${ids.length} client${ids.length === 1 ? '' : 's'} in one portal tab: type each client's CAPTCHA at login.`);
  };
>>>>>>> origin/claude/project-thread-6dpbqh
  const allotUnallotted = () => {
    setFilter('file');
    setView('all');
    setPersonFilter(null);
    setStageFilter('unallotted');
    setQ('');
    setBulkOpen(true);
  };
  const turnoverOf = (id: string) => (entries.get(id) ?? EMPTY).turnover;

  const persist = useCallback(async (patches: TurnoverPatch[], undo: Map<string, Entry>) => {
    try {
      await saveTurnover(financialYear, patches, by);
      invalidate();
    } catch (e) {
      toast.error('Not saved: ' + (e instanceof Error ? e.message : String(e)));
      setEntries(undo);
    }
  }, [financialYear, by, invalidate]);

  const onRowsChange = (next: Row[]) => {
    const prevById = new Map(rows.map((r) => [r.id, r]));
    const patches: TurnoverPatch[] = [];
    const after = new Map(entries);
    next.forEach((r) => {
      const prev = prevById.get(r.id);
      if (!prev || prev === r) return;
      const p: TurnoverPatch = { clientId: r.id };
      const e: Entry = { ...(entries.get(r.id) ?? EMPTY), turnover: r.turnover, opt9: r.opt9, opt9c: r.opt9c, note: r.note };
      if (r.turnover !== prev.turnover) p.aggregate_turnover = r.turnover;
      if (r.opt9 !== prev.opt9) {
        p.gstr9_opt_in = r.opt9;
        // 9C reconciles the GSTR-9 it goes with: no GSTR-9, no 9C by choice either.
        if (!r.opt9 && prev.opt9c) { p.gstr9c_opt_in = false; e.opt9c = false; }
      }
      if (r.opt9c !== prev.opt9c) p.gstr9c_opt_in = r.opt9c;
      if (r.note !== prev.note) p.applicability_note = r.note.trim() || null;
      if (Object.keys(p).length > 1) {
        patches.push(p);
        after.set(r.id, e);
      }
    });
    if (!patches.length) return;
    const undo = entries;
    setEntries(after);
    void persist(patches, undo);

    // Aggregate turnover is the PAN's: offer it to the PAN's other GSTINs that have none yet.
    if (patches.length === 1 && patches[0].aggregate_turnover != null) {
      const row = next.find((r) => r.id === patches[0].clientId);
      const blank = (row?.siblings ?? []).filter((id) => turnoverOf(id) === null);
      if (row && blank.length) {
        const v = patches[0].aggregate_turnover;
        toast(`Aggregate turnover is for the whole PAN ${row.pan}.`, {
          description: `${blank.length} other GSTIN${blank.length === 1 ? '' : 's'} of this PAN ${blank.length === 1 ? 'has' : 'have'} no turnover for FY ${financialYear} yet.`,
          action: {
            label: `Use ${crore(v)} for ${blank.length === 1 ? 'it' : 'them'}`,
            onClick: () => {
              const cur = entriesRef.current;
              const m = new Map(cur);
              blank.forEach((id) => m.set(id, { ...(m.get(id) ?? EMPTY), turnover: v }));
              setEntries(m);
              void persist(blank.map((id) => ({ clientId: id, aggregate_turnover: v })), cur);
            },
          },
        });
      }
    }
  };

  const columns = useMemo<GridColumn<Row>[]>(() => [
    {
      key: 'client',
      header: 'Client',
      type: 'display',
      align: 'left',
      width: 240,
      sticky: true,
      value: (r) => r.c.name,
      title: (r) => r.c.name,
      render: (r) => (
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={() => onOpen(r.id)}
          className={cn('block max-w-[228px] truncate rounded border-l-[3px] border-l-transparent pl-1.5 text-left font-medium hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', accentClass(rowFilingTone(r)))}
          title={`Open the working of ${r.c.name}`}
        >
          {r.c.name}
        </button>
      ),
    },
    {
      key: 'signoff',
      header: <SignoffHeader />,
      type: 'display',
      align: 'left',
      width: 232,
      value: (r) => signoffLabel(r),
      title: (r) => signoffTitle(r),
      activate: (r, restore) => { if (r.inScope || r.s.preparer || r.s.verifier || r.s.reviewer) openSignoff(r.id, restore); },
      render: (r) => <SignoffCell row={r} />,
    },
    {
      key: 'gstin',
      header: 'GSTIN',
      type: 'display',
      align: 'left',
      width: 172,
      value: (r) => r.c.gstin ?? '',
      title: (r) => (r.siblings.length ? `PAN ${r.pan} has ${r.siblings.length + 1} GSTINs here — aggregate turnover is the PAN's, all GSTINs together` : undefined),
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          <span className="font-mono text-[11px]">{r.c.gstin}</span>
          {r.siblings.length > 0 && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">PAN ×{r.siblings.length + 1}</span>}
        </span>
      ),
    },
    {
      key: 'type',
      header: 'Registration',
      type: 'display',
      align: 'left',
      width: 136,
      value: (r) => r.type,
      title: (r) => r.a.partYear ? `Part year: ${r.a.partYear}. GSTR-9 covers only that part of the year.` : undefined,
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          <span>{r.type}</span>
          {r.inactive && <span className="text-[10px] text-muted-foreground">· inactive</span>}
          {r.inactivePart && <span className="text-[10px] text-muted-foreground">· inactive from {dmyOf(r.c.inactive_from)}</span>}
        </span>
      ),
    },
    {
      key: 'turnover',
      header: 'Aggregate turnover (₹)',
      type: 'money',
      width: 160,
      value: (r) => r.turnover,
      editable: (r) => r.a.gstr9 !== 'not_applicable',
      onEdit: (r, e) => ({ ...r, turnover: e.num === null ? null : Math.round(e.num * 100) / 100 }),
      tone: (r) => {
        if (r.turnover === null) return r.a.gstr9 === 'unknown' ? 'warn' : undefined;
        const other = r.siblings.map(turnoverOf).find((v) => v !== null && Math.abs((v ?? 0) - (r.turnover ?? 0)) > 0.5);
        return other !== undefined ? 'warn' : undefined;
      },
      title: (r) => {
        if (r.a.gstr9 === 'not_applicable') return r.a.notApplicable;
        if (r.turnover === null) return 'Type the aggregate turnover of the year — all GSTINs of the PAN together';
        const other = r.siblings.map((id) => ({ id, v: turnoverOf(id) })).find((x) => x.v !== null && Math.abs((x.v ?? 0) - (r.turnover ?? 0)) > 0.5);
        const name = other ? clients.find((c) => c.id === other.id)?.gstin : null;
        return [crore(r.turnover), other ? `Differs from ${name} (${crore(other.v)}) — aggregate turnover is the PAN's, the same for every GSTIN` : ''].filter(Boolean).join(' · ');
      },
    },
    {
      key: 'g9',
      header: 'GSTR-9',
      type: 'select',
      width: 196,
      align: 'left',
      options: [
        { value: 'no', label: 'Exempt — not filing', aliases: ['no', 'n', 'not filing', 'exempt'] },
        { value: 'yes', label: 'Exempt — filing (client wishes)', aliases: ['yes', 'y', 'file', 'filing'] },
      ],
      value: (r) => (r.a.gstr9 === 'exempt' && !r.a.overridden9 ? (r.opt9 ? 'yes' : 'no') : g9Label(r)),
      editable: (r) => r.a.gstr9 === 'exempt' && !r.a.overridden9,
      onEdit: (r, e) => (e.text ? { ...r, opt9: e.text === 'yes' } : r),
      title: (r) =>
        r.a.gstr9 === 'not_applicable' ? r.a.notApplicable
          : r.a.overridden9 ? overrideTitle(r)
          : r.a.gstr9 === 'unknown' ? 'Type the turnover to decide'
            : r.a.gstr9 === 'required' ? `Aggregate turnover above ${croreText(th.gstr9)}`
              : `Up to ${croreText(th.gstr9)}: exempt (${th.gstr9Basis}). Choose “filing” if the client wishes it filed.`,
      render: (r) => {
        const l = g9Label(r);
        if (r.a.gstr9 !== 'not_applicable' && r.a.overridden9) return <OverrideBadge o={r.a.overridden9} />;
        if (r.a.gstr9 === 'required') return <Badge className="text-[10px]">Required</Badge>;
        if (r.a.gstr9 === 'unknown') return <Badge variant="warning" className="text-[10px] font-normal">Turnover needed</Badge>;
        if (r.a.gstr9 === 'not_applicable') return <span className="text-[11px] text-muted-foreground">Not applicable</span>;
        return r.a.file9
          ? <Badge variant="info" className="text-[10px] font-normal">{l}</Badge>
          : <span className="text-[11px] text-muted-foreground">{l}</span>;
      },
    },
    {
      key: 'g9c',
      header: 'GSTR-9C',
      type: 'select',
      width: 172,
      align: 'left',
      options: [
        { value: 'no', label: 'Not required', aliases: ['no', 'n'] },
        { value: 'yes', label: 'Preparing (client wishes)', aliases: ['yes', 'y', 'prepare', 'preparing'] },
      ],
      value: (r) => (r.a.gstr9c === 'exempt' && r.a.file9 && !r.a.overridden9c ? (r.opt9c ? 'yes' : 'no') : g9cLabel(r)),
      editable: (r) => r.a.gstr9c === 'exempt' && r.a.file9 && !r.a.overridden9c,
      onEdit: (r, e) => (e.text ? { ...r, opt9c: e.text === 'yes' } : r),
      title: (r) =>
        r.a.gstr9c !== 'not_applicable' && r.a.overridden9c ? overrideTitle(r)
        : r.a.gstr9c === 'required' ? `Aggregate turnover above ${croreText(th.gstr9c)} — ${th.gstr9cBasis}`
          : r.a.gstr9c === 'exempt' ? (r.a.file9 ? `Up to ${croreText(th.gstr9c)}: not required. Choose “preparing” if the client wishes it.` : 'GSTR-9 is not being filed, so there is no 9C')
            : undefined,
      render: (r) => {
        if (r.a.gstr9c !== 'not_applicable' && r.a.overridden9c) return <OverrideBadge o={r.a.overridden9c} />;
        if (r.a.gstr9c === 'required') return <Badge className="text-[10px]">Required</Badge>;
        if (r.a.file9c) return <Badge variant="info" className="text-[10px] font-normal">{g9cLabel(r)}</Badge>;
        return <span className="text-[11px] text-muted-foreground">{g9cLabel(r)}</span>;
      },
    },
    {
      key: 'f9',
      header: 'GSTR-9 on portal',
      type: 'display',
      align: 'left',
      width: 172,
      value: (r) => r.v9.label,
      title: (r) => filingTitle(r.v9, r.f9),
      render: (r) => <FilingStatusCell v={r.v9} f={r.f9} />,
    },
    {
      key: 'f9c',
      header: 'GSTR-9C on portal',
      type: 'display',
      align: 'left',
      width: 172,
      value: (r) => r.v9c.label,
      title: (r) => filingTitle(r.v9c, r.f9c),
      render: (r) => <FilingStatusCell v={r.v9c} f={r.f9c} />,
    },
    {
<<<<<<< HEAD
      key: 'pull',
      header: 'Pull',
      type: 'display',
      align: 'center',
      width: 56,
      value: () => '',
      title: (r) => (readOnly ? undefined : `Pull ${r.c.name}'s GSTR-9 / 9C filed status from the GST portal`),
      activate: (r) => { if (!readOnly && !pulling) void pull.open([pullRowOf(r)]); },
      render: (r) => (readOnly ? null : (
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={() => void pull.open([pullRowOf(r)])}
          disabled={!!pulling}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-primary hover:bg-primary/10 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Pull ${r.c.name}'s GSTR-9 / 9C filed status from the GST portal`}
        >
          {pulling?.ids.includes(r.id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
        </button>
      )),
    },
    {
=======
>>>>>>> origin/claude/project-thread-6dpbqh
      key: 'override',
      header: 'Override',
      type: 'display',
      align: 'left',
      width: 168,
      value: (r) => overrideText(r),
      title: (r) => overrideTitle(r) ?? (isSuper ? 'Decided by the turnover. Open to set Required / Not required (superadmin)' : 'Decided by the turnover; only the superadmin can override'),
      activate: (r) => { if (isSuper) openOverride(r); },
      render: (r) => {
        const on = !!(r.ovr9 || r.ovr9c);
        const body = on
          ? <span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10px] font-medium text-foreground"><ShieldAlert className="h-3 w-3 text-warning" aria-hidden />{overrideText(r)}</span>
          : <span className="text-[11px] text-muted-foreground">{isSuper ? 'Auto · override…' : 'Auto'}</span>;
        if (!isSuper) return body;
        return (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={() => openOverride(r)}
            className="rounded-full text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Override GSTR-9 / 9C applicability of ${r.c.name}`}
          >
            {body}
          </button>
        );
      },
    },
    {
      key: 'note',
      header: 'Note',
      type: 'text',
      align: 'left',
      width: 176,
      value: (r) => r.note,
      onEdit: (r, e) => ({ ...r, note: e.text.slice(0, 300) }),
      title: (r) => r.note || 'e.g. why the client wishes the return filed',
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [th, onOpen, entries, clients, openSignoff, isSuper, openOverride, pulling, readOnly, pull.open]);

  /** The sign-off as spreadsheet columns (no notes — they stay in the working). */
  const signoffExport = (r: Row): Record<string, string | number> => {
    const st = r.s;
    const out = !r.inScope && !st.preparer && !st.verifier && !st.reviewer;
    const o = ownerOf(st);
    const name = (p: { name: string } | null | undefined) => (p ? displayName(p.name) : '');
    return {
      Stage: out ? '' : !r.inScope ? 'Not filing' : STAGE_META[st.stage].label,
      With: out || !r.inScope ? '' : o.kind === 'person' ? displayName(o.person.name) : o.kind === 'managers' ? 'Any GST manager' : o.kind === 'unallotted' ? 'Unallotted' : '',
      'Days in stage': daysInStage(st) ?? '',
      Preparer: name(st.preparer),
      'Prepared by': name(st.prepared),
      'Prepared on': dayText(st.prepared?.at),
      Verifier: name(st.verifier),
      'Verified by': name(st.verified),
      'Verified on': dayText(st.verified?.at),
      Reviewer: name(st.reviewer),
      'Locked by': name(st.locked),
      'Locked on': dayText(st.locked?.at),
      'Changes since sign-off': changesSinceSignoff(st) || '',
      Next: out || !r.inScope ? '' : nextSentence(st) ?? '',
      'Last saved': st.lastSavedAt ? fmtWhen(st.lastSavedAt) : '',
    };
  };

  const exportXlsx = () => {
    const data = rows.map((r) => ({
      Client: r.c.name,
      GSTIN: r.c.gstin ?? '',
      PAN: r.pan ?? '',
      Registration: r.type + (r.inactive ? ' (inactive)' : ''),
      Period: r.a.period.partial ? r.a.period.label : '',
      'Aggregate turnover (₹)': r.turnover ?? '',
      'GSTR-9': g9Label(r),
      'GSTR-9C': g9cLabel(r),
      Override: overrideText(r),
      'Override reason': r.ovr9 || r.ovr9c ? r.ovrReason : '',
      'Override by': r.ovr9 || r.ovr9c ? r.ovrBy ?? '' : '',
      'Override on': r.ovr9 || r.ovr9c ? dayText(r.ovrAt) : '',
      'GSTR-9 on portal': r.v9.label,
      'GSTR-9 ARN': r.f9?.state === 'filed' ? r.f9.arn ?? '' : '',
      'GSTR-9 filed on': r.f9?.state === 'filed' ? dmy(r.f9.filedOn) : '',
      'GSTR-9C on portal': r.v9c.label,
      'GSTR-9C ARN': r.f9c?.state === 'filed' ? r.f9c.arn ?? '' : '',
      'GSTR-9C filed on': r.f9c?.state === 'filed' ? dmy(r.f9c.filedOn) : '',
      'Portal read (IST)': formatPulledAt([r.f9?.pulledAt, r.f9c?.pulledAt].filter(Boolean).sort().pop() ?? null, ''),
      'Filing remark': [r.v9.key === 'not_pulled' || r.v9.key === 'exempt' || r.v9.key === 'not_applicable' ? '' : r.v9.detail, r.a.file9c && r.v9c.key !== 'not_pulled' ? `9C: ${r.v9c.detail}` : ''].filter(Boolean).join(' '),
      Note: r.note,
      ...signoffExport(r),
    }));
    const TONE_X: Record<FilingTone, RowTone | null> = { good: 'good', warn: 'warn', bad: 'bad', info: 'info', muted: null };
    const headers = data.length ? Object.keys(data[0]) : [];
    const table: ReportTable = {
      title: 'GSTR-9 / 9C applicability',
      subtitle: `Financial year: ${financialYear} | Clients: ${rows.length} | GSTR-9 above: ${croreText(th.gstr9)} | GSTR-9C above: ${croreText(th.gstr9c)}`,
      headers,
      rows: data.map((d) => Object.values(d) as (string | number)[]),
      fileNameBase: `GSTR-9 9C applicability FY ${financialYear}`,
      columnWidths: [40, 17, 12, 22, 20, 30, 26, 22, 36, 16, 12, 16, 18, 14, 16, 18, 14, 24, 60, 30,
        12, 18, 8, 14, 14, 12, 14, 14, 12, 14, 14, 12, 10, 36, 18],
      // The GSTR-9 portal status cell carries the row's colour (the worse of 9 and 9C), as on the screen.
      toneColumn: headers.indexOf('GSTR-9 on portal'),
      rowTones: rows.map((r) => TONE_X[rowFilingTone(r) ?? 'muted']),
      kpis: [
        { label: 'Filed on the GST portal', value: `${filedN} / ${filingRows.length}`, tone: filingRows.length && filedN === filingRows.length ? 'good' : 'info' },
        { label: 'Overdue', value: overdueN, tone: overdueN ? 'bad' : 'good' },
        { label: 'Pending (not yet due)', value: pendingN, tone: pendingN ? 'warn' : 'good' },
        { label: 'Not pulled / pull failed', value: notPulledN, tone: notPulledN ? 'warn' : 'good' },
        { label: 'Portal last read', value: lastRead ? formatPulledAt(lastRead) : 'Never' },
      ],
    };
    void renderReportToExcel(table).catch((e) => toast.error('Excel not written: ' + (e instanceof Error ? e.message : String(e))));
  };

  const onOverrideSaved = (clientId: string, p: { gstr9_override: Override | null; gstr9c_override: Override | null; override_reason: string | null; override_by_name: string | null; override_at: string | null }) => {
    setEntries((m) => {
      const n = new Map(m);
      n.set(clientId, { ...(m.get(clientId) ?? EMPTY), ovr9: p.gstr9_override, ovr9c: p.gstr9c_override, ovrReason: p.override_reason ?? '', ovrBy: p.override_by_name, ovrAt: p.override_at });
      return n;
    });
    invalidate();
  };
  const overriddenN = visible.filter((r) => r.ovr9 || r.ovr9c).length;

  const fmtCount = (a: number, b?: number) => (b === undefined ? a : `${a} / ${b}`);

  return (
    <RegisterSignoffContext.Provider value={signoffCtx}>
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-heading text-lg font-semibold leading-tight">All clients · FY {financialYear}</h2>
        <p className="min-w-[14rem] flex-1 text-xs leading-snug text-muted-foreground">
          Type each client&apos;s aggregate turnover for the year (paste a column from Excel works). GSTR-9 is required above {croreText(th.gstr9)},
          GSTR-9C above {croreText(th.gstr9c)}; below that the return is exempt and is prepared only if the client wishes. Allot each working and
          follow it through Prepared → Verified → Reviewed &amp; locked in the Sign-off column.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile
          label="Turnover entered"
          value={fmtCount(entered, applicable.length)}
          hint={applicable.length - entered ? `${applicable.length - entered} still to type` : 'Every client that files has a turnover'}
          tone={applicable.length - entered ? 'warn' : 'ok'}
        />
        <KpiTile label="GSTR-9 to file" value={file9.length} hint={`${file9.filter((r) => r.a.gstr9 === 'required').length} required · ${file9.filter((r) => r.a.gstr9 === 'exempt').length} at the client's wish${overriddenN ? ` · ${overriddenN} overridden` : ''}`} />
        <KpiTile label="GSTR-9C to prepare" value={file9c.length} hint={`${file9c.filter((r) => r.a.gstr9c === 'required').length} required · ${file9c.filter((r) => r.a.gstr9c === 'exempt').length} at the client's wish`} />
        <KpiTile
          label="Allotted"
          value={fmtCount(allotted, file9.length)}
          hint={allotted < file9.length
            ? me.isManager
              ? <button type="button" onClick={allotUnallotted} className="font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Allot {file9.length - allotted} without a preparer →</button>
              : `${file9.length - allotted} without a preparer`
            : file9.length ? 'Every working has a preparer' : 'Nothing to file yet'}
          tone={allotted < file9.length ? 'warn' : file9.length ? 'ok' : 'neutral'}
        />
        <KpiTile
          label="Sign-off"
          value={`${lockedN} / ${file9.length} locked`}
          hint={`${toPrepare} to prepare · ${toVerify} to verify · ${toReview} to review${sentBack ? ` · ${sentBack} sent back` : ''}${changedN ? ` · ${changedN} changed since` : ''}${stuck ? ` · ${stuck} stuck 14d+` : ''}`}
          tone={file9.length && lockedN === file9.length ? 'ok' : sentBack || changedN || stuck ? 'warn' : 'neutral'}
        />
        <KpiTile
          label="Filed on the GST portal"
          value={`${filedN} / ${filingRows.length}`}
          hint={
            <span className="flex flex-wrap gap-x-1.5">
              {([['overdue', overdueN, 'overdue', 'text-destructive'], ['pending', pendingN, 'pending', 'text-foreground'], ['not_pulled', notPulledN, 'not pulled', 'text-muted-foreground']] as const)
                .filter(([, n]) => n > 0)
                .map(([k, n, w, c]) => (
                  <button key={k} type="button" onClick={() => pickFilingFilter(k)} className={cn('font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', c)}>
                    {n} {w}
                  </button>
                ))}
              {!overdueN && !pendingN && !notPulledN && <span>{filingRows.length ? 'Every return filed' : 'Nothing to file yet'}</span>}
              <span className="text-muted-foreground">· {lastRead ? `read ${formatPulledAt(lastRead)}` : 'never pulled'}</span>
            </span>
          }
          tone={overdueN ? 'error' : filingRows.length && filedN === filingRows.length ? 'ok' : pendingN || notPulledN ? 'warn' : 'neutral'}
        />
      </div>

      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)} className="space-y-2">
        <StepTabsList
          label="Show"
          value={filter}
          actions={
            <>
              <ViewSwitch<View>
                label="Whose work"
                value={view}
                onChange={setView}
                options={[
                  { value: 'all', label: 'Everyone' },
                  { value: 'mine', label: `Mine${viewCounts.mine ? ` (${viewCounts.mine})` : ''}`, title: 'Allotted to me — to prepare, verify or review — and not yet locked' },
                  { value: 'turn', label: `My turn${viewCounts.turn ? ` (${viewCounts.turn})` : ''}`, title: 'Waiting on me now' },
                ]}
              />
              <div className="relative w-56">
                <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client or GSTIN…" className="h-8 pl-7 text-xs" aria-label="Search clients" />
              </div>
              <div className="flex items-center gap-2">
                <Switch id="ar-show-inactive" checked={showInactive} onCheckedChange={setShowInactive} />
                <Label htmlFor="ar-show-inactive" className="text-xs font-normal">Show inactive</Label>
              </div>
              {!readOnly && (
<<<<<<< HEAD
                <Button type="button" size="sm" variant="outline" className="h-8" onClick={openPull} disabled={loading || !!pulling}
=======
                <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => void openPull()} disabled={loading || !!pulling}
>>>>>>> origin/claude/project-thread-6dpbqh
                  title="Read each client's GSTR-9 / 9C filed status, ARN and date of filing from the GST portal (browser extension)">
                  {pulling ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="mr-1 h-3.5 w-3.5" />}
                  {pulling ? `Pulling ${pulling.ids.length}…` : 'Pull filed status'}
                </Button>
              )}
              <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => { void load(); void loadFilings(); }} disabled={loading} aria-label="Reload">
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              </Button>
              <Button type="button" size="sm" variant="outline" className="h-8" onClick={exportXlsx} disabled={!rows.length}>
                <Download className="mr-1 h-3.5 w-3.5" /> Excel
              </Button>
            </>
          }
        >
          <StepTab value="all">All <CountBadge n={counts.all} label="clients" /></StepTab>
          <StepTab value="file">To file <CountBadge n={counts.file} label="clients" /></StepTab>
          <StepTab value="needed">Turnover needed <CountBadge n={counts.needed} label="clients" /></StepTab>
          <StepTab value="exempt">Exempt — not filing <CountBadge n={counts.exempt} label="clients" /></StepTab>
          <StepTab value="na">Not applicable <CountBadge n={counts.na} label="clients" /></StepTab>
        </StepTabsList>

        {filingFilter && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">GST portal:</span>
            <button type="button" onClick={() => setFilingFilter(null)} aria-label={`Remove the filter ${FILING_FILTER_LABEL[filingFilter]}`}
              className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {FILING_FILTER_LABEL[filingFilter]} <X className="h-3 w-3" aria-hidden />
            </button>
          </div>
        )}
        {(stageFilter || personFilter) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Sign-off:</span>
            {stageFilter && (
              <button type="button" onClick={() => setStageFilter(null)} aria-label={`Remove the filter ${stageFilterLabel(stageFilter)}`}
                className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {stageFilterLabel(stageFilter)} <X className="h-3 w-3" aria-hidden />
              </button>
            )}
            {personFilter && (
              <button type="button" onClick={() => setPersonFilter(null)} aria-label="Remove the person filter"
                className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {personFilter === 'me' ? 'Allotted to me' : personFilter === 'unallotted' ? 'No preparer' : `Allotted to ${displayName(staffById.get(personFilter)?.name ?? 'someone')}`}
                <X className="h-3 w-3" aria-hidden />
              </button>
            )}
          </div>
        )}

        <SheetGrid<Row>
          label={`GSTR-9 / 9C applicability, FY ${financialYear}`}
          rows={rows}
          columns={columns}
          getRowId={(r) => r.id}
          onRowsChange={readOnly ? undefined : onRowsChange}
          readOnly={readOnly}
          rowTone={(r) => (r.inactive || r.a.gstr9 === 'not_applicable' ? 'muted' : undefined)}
          pasteOrder={['turnover', 'g9', 'g9c', 'note']}
          maxHeight="max(360px, calc(100vh - 330px))"
          emptyText={loading ? 'Loading clients…' : needle ? 'No client matches the search.' : filingFilter ? `No client is ${FILING_FILTER_LABEL[filingFilter].toLowerCase()} in this view.` : stageFilter || personFilter ? 'No working matches these sign-off filters.' : view !== 'all' ? (filter !== 'all' ? `Nothing ${view === 'turn' ? 'waiting on you' : 'allotted to you'} on this tab — see All.` : view === 'turn' ? 'Nothing is waiting on you.' : 'Nothing is allotted to you.') : 'No client in this view.'}
        />
      </Tabs>
      <BulkAllotDialog open={bulkOpen} onOpenChange={setBulkOpen} rows={allotScope} />
<<<<<<< HEAD
      <FilingPullDialog {...pull.dialogProps} />
=======
      <FilingPullDialog
        open={!!pullDialog}
        loading={!!pullDialog?.loading}
        financialYear={financialYear}
        rows={pullDialog?.rows ?? []}
        extReady={ext.ready}
        extVersion={ext.version}
        onCancel={() => setPullDialog(null)}
        onConfirm={startPull}
      />
>>>>>>> origin/claude/project-thread-6dpbqh
      {isSuper && (
        <OverrideDialog target={overrideFor} financialYear={financialYear} actorId={me.id} onClose={() => setOverrideFor(null)} onSaved={onOverrideSaved} />
      )}

      <Note tone="position">
        FY {financialYear}: GSTR-9 is required above {croreText(th.gstr9)} of aggregate turnover — up to that the year is exempt ({th.gstr9Basis}).
        GSTR-9C is required above {croreText(th.gstr9c)} ({th.gstr9cBasis}). Aggregate turnover is the PAN&apos;s (all its GSTINs together: taxable,
        exempt, exports and inter-state supplies, without the taxes and reverse-charge inward supplies), so GSTINs of one PAN carry the same figure.
        Composition taxpayers (GSTR-4), tax deductors (GSTR-7) and ISDs do not file GSTR-9. The superadmin may override a client&apos;s year to
        Required or Not required whatever the turnover (Override column, with a reason; Auto goes back to the rule). The turnover is the same figure as on the client&apos;s page
        (late-fee slab), typed once.
      </Note>
    </div>
    </RegisterSignoffContext.Provider>
  );
};

export default ApplicabilityRegister;

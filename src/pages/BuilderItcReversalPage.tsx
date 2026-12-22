import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, ChevronDown, ChevronRight, CloudDownload, Loader2, Plus, Save, Send, Undo2, RotateCcw,
} from 'lucide-react';
import { useExtensionBridge } from '@/components/gstr9/portal/useExtensionBridge';
import { compareVersions } from '@/lib/extensionVersion';
import { useBuilderEmbedded, useBuilderProjectId } from '@/contexts/BuilderWorkspaceContext';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { BuilderSectionHeader } from '@/components/builder/BuilderSectionHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/gstr9/badge';
import { Note, SectionCard } from '@/components/gstr9/ui';
import { InfoBanner, KpiStrip } from '@/components/page';
import {
  WS_BTN, WS_CONTROL, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR, WS_TR_TOTAL,
} from '@/components/workspace/theme';
import {
  HEADS, HEAD_LABEL, T7_KEYS, T7_LABEL, ZERO, add, computeItcReversal, fyLabel, fyRange, latestPostingPeriod, t7, tax, total,
  type T7Key, type Tax, type YearReference, type YearResult,
} from '@/utils/builderItcReversal';
import {
  approveWorking, createWorking, fetchBuEvents, fetchCarpetBasis, fetchFiledGstr9, fetchReferences, fetchWorking, isLocked, needsPortalFill, carpetRuleFor,
  PORTAL_SOURCE_LABEL, fillYearFromPortal, gstr9PeriodOf, saveWorking, saveYear, setStartFy, submitWorking, toYearInput, withdrawWorking,
  type BuEventOption, type CarpetBasis, type FiledGstr9, type LockField, type WorkingRow, type YearRow,
} from '@/lib/builderItcReversalData';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { keepRows, mergeForm, sameValue } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { noPortalLinkToast } from '@/lib/portalLinkToast';

/**
 * Builder › ITC Reversal — the final Rule 42/43 reversal at completion.
 * Engine and positions: src/utils/builderItcReversal.ts,
 * docs/BUILDER_GST_POSITIONS.md §7A.
 */

const inr = (n: number) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
type Field = 'inputs_services' | 'capital_goods' | 'reversed_r42' | 'reversed_r43';
/** One line of a year's GSTR-9 Tables 6 and 7: typed (a column, or a Table 7 head) or worked out. */
type Line =
  | { kind: 'field'; field: Field; label: string; hint: string }
  | { kind: 't7'; key: T7Key; label: string }
  | { kind: 'calc'; label: string; hint?: string; value: (r: YearResult) => Tax; strong?: boolean };
const LINES: Line[] = [
  { kind: 'field', field: 'inputs_services', label: 'Inputs & input services', hint: 'Table 6 (ip + is) — Rule 42' },
  { kind: 'field', field: 'capital_goods', label: 'Capital goods', hint: 'Table 6 (cg) — Rule 43' },
  { kind: 'calc', label: '6O — Total ITC availed', value: (r) => r.availed, strong: true },
  { kind: 't7', key: 'a', label: T7_LABEL.a },
  { kind: 't7', key: 'b', label: T7_LABEL.b },
  { kind: 'field', field: 'reversed_r42', label: '7C — Rule 42', hint: 'already reversed under Rule 42' },
  { kind: 'field', field: 'reversed_r43', label: '7D — Rule 43', hint: 'already reversed under Rule 43' },
  { kind: 't7', key: 'e', label: T7_LABEL.e },
  { kind: 't7', key: 'f', label: T7_LABEL.f },
  { kind: 't7', key: 'g', label: T7_LABEL.g },
  { kind: 't7', key: 'h', label: T7_LABEL.h },
  { kind: 'calc', label: '7I — Total ITC reversed (7A to 7H)', value: (r) => r.t7i, strong: true },
  { kind: 'calc', label: '7J — Net ITC available (6O − 7I)', value: (r) => r.t7j, strong: true },
  { kind: 'calc', label: 'Common credit for Rules 42/43', hint: '7J + 7C + 7D', value: (r) => add(r.baseR42, r.baseR43) },
];
const STATUS_VARIANT = { DRAFT: 'secondary', SUBMITTED: 'warning', APPROVED: 'success' } as const;
/** First extension version that reads the filed GSTR-9's Tables 6 and 7 from the portal's own GSTR-9 page. */
const FILED_GSTR9_MIN_VERSION = '0.12.0';
const POLL_MS = 10_000;
const POLL_MAX = 36;

/** A year with every figure written out, so two readings of the same amounts compare as equal. */
const even = (y: YearRow): YearRow => ({
  ...y, inputs_services: tax(y.inputs_services), capital_goods: tax(y.capital_goods), reversed_r42: tax(y.reversed_r42),
  reversed_r43: tax(y.reversed_r43), t7_other: t7(y.t7_other), carpet_in_7e: y.carpet_in_7e ? tax(y.carpet_in_7e) : null,
});
const YEAR_FIELD: Partial<Record<keyof YearRow, string>> = {
  inputs_services: 'inputs and input services', capital_goods: 'capital goods', reversed_r42: '7C', reversed_r43: '7D', t7_other: 'Table 7',
  carpet_in_7e: 'carpet reversal in 7E', gstr9_arn: 'ARN', gstr9_filed_on: 'filing date', gstr9_match: 'GSTR-9 check', remarks: 'remarks',
};

/** A year nobody has entered yet. */
const isBlank = (y: YearRow) => y.gstr9_match === 'UNVERIFIED'
  && [y.inputs_services, y.capital_goods, y.reversed_r42, y.reversed_r43].every((t) => total(tax(t)) === 0)
  && total(Object.values(t7(y.t7_other)).reduce(add, ZERO)) === 0;

/** A numbered section title (v3): the step's number in a navy tint disc. */
const Numbered: React.FC<{ n: number; children: React.ReactNode }> = ({ n, children }) => (
  <span className="flex flex-wrap items-center gap-2">
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{n}</span>
    {children}
  </span>
);

const BuilderItcReversalPage: React.FC = () => {
  const projectId = useBuilderProjectId();
  const embedded = useBuilderEmbedded();
  const { user, can, canPostBuEvent } = useAuth();
  const canCorrectFetched = can('edit_builder_locked_fields');
  const canApproveReversal = can('approve_builder_itc_reversal');
  const canEdit = canPostBuEvent();

  const [project, setProject] = useState<{ id: string; name: string; client_id: string } | null>(null);
  const [registrationDate, setRegistrationDate] = useState<string | null>(null);
  const [events, setEvents] = useState<BuEventOption[]>([]);
  const [eventId, setEventId] = useState('');
  const [basis, setBasis] = useState<CarpetBasis | null>(null);
  const [working, setWorking] = useState<WorkingRow | null>(null);
  const [years, setYears] = useState<YearRow[]>([]);
  const [refs, setRefs] = useState<Record<string, YearReference>>({});
  const [filed, setFiled] = useState<Record<string, FiledGstr9>>({});
  const [polling, setPolling] = useState<number | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  // Year cards start collapsed; the working can show each tax head.
  const [openYears, setOpenYears] = useState<Set<string>>(new Set());
  const [byHead, setByHead] = useState(false);
  const toggleYear = (id: string) => setOpenYears((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // The posting period while it is typed, with the working it was typed over.
  const [periodDraft, setPeriodDraft] = useState<{ value: string; from: WorkingRow } | null>(null);

  const event = events.find((e) => e.id === eventId) || null;
  const editable = canEdit && working?.status === 'DRAFT';

  // ── What the database held when this screen last read it, per year: typing
  // is kept on top of it, and a save goes only onto it. ────────────────────
  const baseYears = useRef<Map<string, YearRow>>(new Map());
  const asRead = useRef('');
  const scope = useRef('');
  const seq = useRef(0);
  const yearsRef = useRef(years);
  yearsRef.current = years;
  const dirtyRef = useRef<Set<string>>(new Set());
  const markDirty = useCallback((next: Set<string>) => { dirtyRef.current = next; setDirty(next); }, []);
  const [clash, setClash] = useState<{ who: string | null; latest: YearRow[]; fields: string[]; closed: boolean } | null>(null);

  const placeYears = useCallback((theirs: YearRow[], status: string | undefined, key: string, who: string | null) => {
    const same = scope.current === key;
    scope.current = key;
    const base = new Map<string, YearRow>();
    const kept = new Set<string>();
    const clashing: string[] = [];
    const rows = theirs.map((t) => {
      const mine = yearsRef.current.find((y) => y.id === t.id);
      const was = baseYears.current.get(t.id);
      if (!same || !dirtyRef.current.has(t.id) || !mine || !was) { base.set(t.id, t); return t; }
      kept.add(t.id);
      const m = mergeForm(even(was), even(mine), even(t));
      // Stamps and locks are never typed: the database's.
      m.form.updated_at = t.updated_at;
      m.form.portal = t.portal;
      m.clashes = m.clashes.filter((k) => k in YEAR_FIELD);
      if (m.clashes.length) {
        clashing.push(...m.clashes.map((k) => `${t.financial_year} ${YEAR_FIELD[k]}`));
        // The save stamp stays the old one: nothing is saved until they choose.
        base.set(t.id, { ...t, ...Object.fromEntries(m.clashes.map((k) => [k, was[k]])), updated_at: was.updated_at });
      } else base.set(t.id, t);
      return m.form;
    });
    baseYears.current = base;
    yearsRef.current = rows;
    setYears(rows);
    markDirty(kept);
    const closed = kept.size > 0 && status !== 'DRAFT';
    setClash(clashing.length || closed ? { who, latest: theirs, fields: clashing, closed } : null);
  }, [markDirty]);
  const takeLatest = () => {
    if (!clash) return;
    if (clash.closed) {
      baseYears.current = new Map(clash.latest.map((y) => [y.id, y]));
      yearsRef.current = clash.latest;
      setYears(clash.latest);
      markDirty(new Set());
    } else {
      const rows = yearsRef.current.map((y) => {
        const was = baseYears.current.get(y.id), t = clash.latest.find((l) => l.id === y.id);
        if (!was || !t || was.updated_at === t.updated_at) return y;
        // Only what both changed is given up; the rest typed in that year stays.
        const both = mergeForm(even(was), even(y), even(t)).clashes.filter((k) => k in YEAR_FIELD);
        return { ...y, ...Object.fromEntries(both.map((k) => [k, t[k]])) };
      });
      baseYears.current = new Map(clash.latest.map((y) => [y.id, y]));
      yearsRef.current = rows;
      setYears(rows);
    }
    setClash(null);
  };
  const keepMine = () => {
    if (clash) baseYears.current = new Map(clash.latest.map((y) => [y.id, y]));
    setClash(null);
  };

  useEffect(() => { setPeriodDraft(null); }, [eventId]);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  /** quiet: another person's change. No spinner; a failed read is thrown so it is tried again. */
  const loadProject = useCallback(async (quiet = false) => {
    if (!projectId) return;
    if (!quiet) setLoading(true);
    try {
      const { data: p, error } = await supabase.from('builder_projects')
        .select('id, name, client_id, itc_scheme, commenced_on').eq('id', projectId).maybeSingle();
      if (error) throw error;
      const proj = p as { id: string; name: string; client_id: string; itc_scheme?: string | null; commenced_on?: string | null } | null;
      let regDate: string | null = null;
      let evs: BuEventOption[] = [];
      if (proj) {
        const { data: c, error: cErr } = await supabase.from('clients').select('registration_date').eq('id', proj.client_id).maybeSingle();
        if (cErr) throw cErr;
        // The working starts from the project's commencement when recorded, else the GSTIN's registration.
        regDate = proj.commenced_on || ((c as { registration_date: string | null } | null)?.registration_date ?? null);
        evs = await fetchBuEvents(projectId);
      }
      if (projectRef.current !== projectId) return;
      setProject((was) => (sameValue(was, proj) ? was : proj));
      setRegistrationDate(regDate);
      setEvents((was) => keepRows(was, evs));
      setEventId((cur) => (evs.some((e) => e.id === cur) ? cur : evs[evs.length - 1]?.id || ''));
    } catch (e) {
      if (quiet) throw e;
      toast.error('Could not load: ' + (e as Error).message);
    } finally {
      if (projectRef.current === projectId) setLoading(false);
    }
  }, [projectId]);

  /** True when it brought anything new. What is typed and not saved is always kept (placeYears). */
  const loadWorking = useCallback(async (quiet = false, who: string | null = null): Promise<boolean> => {
    if (!projectId || !eventId || !project) return false;
    const mine = ++seq.current;
    const current = () => mine === seq.current;
    const key = `${projectId}|${eventId}`;
    try {
      const read = async () => {
        const [b, w] = await Promise.all([fetchCarpetBasis(eventId, project.client_id), fetchWorking(projectId, eventId)]);
        const fys = w.years.map((y) => y.financial_year);
        const [appRefs, portal] = await Promise.all([
          fetchReferences(project.client_id, fys),
          fetchFiledGstr9(project.client_id, fys.filter((fy) => fy !== w.working?.bu_fy)),
        ]);
        return { b, w, appRefs, portal };
      };
      const { b, w, appRefs, portal } = await read();
      if (!current()) return false;
      const now = JSON.stringify([key, b, w, appRefs, portal]);
      const moved = now !== asRead.current;
      if (quiet && !moved) return false;
      asRead.current = now;
      setBasis(b);
      setWorking(w.working);
      placeYears(w.years, w.working?.status, key, who);
      // The filed GSTR-9 is the reference wherever the portal gave it.
      const merged = { ...appRefs };
      for (const f of Object.values(portal)) {
        merged[f.financialYear] = {
          financialYear: f.financialYear,
          availed: f.itc.availed,
          source: f.source === 'GSTR9_FILED' || f.source === 'GSTR9_FILED_TOTALS' ? 'GSTR-9 as filed (portal)' : f.source === 'GSTR9_COMPUTED' ? 'GSTR-9 Table 6A' : 'GSTR-3B Table 4A (as filed)',
          months: 12,
        };
      }
      setRefs(merged);
      setFiled(portal);
      // Past years are filled from the portal at once: a filed GSTR-9 locks
      // what it gave; a year not filed yet is only prefilled while blank. This
      // writes, so only for the person who opened the working or fetched it,
      // never because someone else's change arrived here.
      if (!quiet && w.working?.status === 'DRAFT') {
        const blanks = w.years.filter((y) => !y.is_bu_year && portal[y.financial_year] && needsPortalFill(y, portal[y.financial_year], isBlank(y)));
        if (blanks.length) {
          for (const y of blanks) await fillYearFromPortal(y.id, portal[y.financial_year], user?.id ?? null);
          const again = await fetchWorking(projectId, eventId);
          if (!current()) return true;
          asRead.current = JSON.stringify([key, b, again, appRefs, portal]);
          toast.success(`Filled ${blanks.length} year(s) from the portal`);
          setWorking(again.working);
          placeYears(again.years, again.working?.status, key, null);
        }
      }
      return moved;
    } catch (e) {
      if (quiet) throw e;
      toast.error('Could not load the working: ' + (e as Error).message);
      return false;
    }
  }, [projectId, eventId, project, user?.id, placeYears]);
  // Someone else's save, or a pull that landed.
  useLiveChanges([
    'builder_projects', 'builder_bu_events', 'builder_bu_event_units', 'builder_itc_reversal_workings', 'builder_itc_reversal_years',
    'gst_filed_returns', 'annual_return_docs',
  ], { clientId: project?.client_id, enabled: !!projectId, minGapMs: 4000 }, async (e) => {
    await loadProject(true);
    if (await loadWorking(true, whoChanged(e.changes))) noteLiveUpdate(e, 'ITC reversal working');
  });
  /** Refuses a step when the working on screen is no longer the one stored. */
  const stillAsShown = async () => {
    if (await loadWorking(true)) throw new Error('Nothing was changed: this working was changed by someone else meanwhile. The latest is shown now; check it and try again.');
  };

  useEffect(() => { void loadProject(); }, [loadProject]);

  // ── Fetch past years' GSTR-9 from the portal through the extension ──────
  const bridge = useExtensionBridge(project?.client_id || '');
  const pastYears = useMemo(() => years.filter((y) => !y.is_bu_year), [years]);
  const fetchFromPortal = () => {
    if (!project || !pastYears.length) return;
    if (!bridge.ready) {
      noPortalLinkToast('do this');
      return;
    }
    if (!bridge.version || compareVersions(bridge.version, FILED_GSTR9_MIN_VERSION) < 0) {
      toast.error(`Extension ${bridge.version ? `v${bridge.version}` : '(old)'} cannot read Table 7 of the filed GSTR-9. Update it to v${FILED_GSTR9_MIN_VERSION} (chrome://extensions → Reload), then try again.`);
      return;
    }
    const periods = pastYears.map((y) => gstr9PeriodOf(y.financial_year));
    bridge.start({ mode: 'gstr9_pull', period_month: periods[0], period_months: periods }, (ok, err) => {
      if (ok) toast.success(`A GST portal tab is opening for ${periods.length} year(s) — type the CAPTCHA there. The figures fill in here when they arrive.`);
      else { toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`); setPolling(null); }
    });
    setPolling(0);
  };
  useEffect(() => {
    if (polling === null || !project) return;
    if (polling >= POLL_MAX) { setPolling(null); toast.message('Stopped waiting for the portal. Years that came back are filled; fetch again for the rest.'); return; }
    const t = setTimeout(async () => {
      try {
        const got = await fetchFiledGstr9(project.client_id, pastYears.map((y) => y.financial_year));
        if (Object.keys(got).length > Object.keys(filed).length) await loadWorking();
        if (pastYears.every((y) => got[y.financial_year])) { setPolling(null); return; }
      } catch { /* keep waiting */ }
      setPolling((n) => (n === null ? null : n + 1));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [polling, project, pastYears, filed, loadWorking]);
  useEffect(() => { void loadWorking(); }, [loadWorking]);

  const result = useMemo(() => {
    if (!working) return null;
    return computeItcReversal({
      completionDate: working.completion_date,
      totalCarpet: Number(working.total_carpet_sqm) || 0,
      exemptCarpet: Number(working.exempt_carpet_sqm) || 0,
      postingPeriod: working.posting_period,
      includeInterest: working.include_interest,
      years: years.map(toYearInput),
      references: refs,
      carpetRule: carpetRuleFor(working),
    });
  }, [working, years, refs]);

  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      await loadWorking();
    } catch (e) {
      toast.error((e as Error).message);
      await loadWorking(true).catch(() => { /* the message above stands; the next change reads again */ });
    } finally {
      setBusy(false);
    }
  };

  const start = () => run(async () => {
    if (!project || !event || !basis) return;
    await createWorking({
      clientId: project.client_id, projectId: project.id, event, basis, registrationDate, actorId: user?.id ?? null,
      transitioned: (project as { itc_scheme?: string | null }).itc_scheme === 'TRANSITIONED_REP',
    });
  }, 'Working started — enter each year\'s figures');

  const setYearField = (id: string, field: Field, head: keyof Tax, value: string) => {
    setYears((ys) => ys.map((y) => (y.id === id ? { ...y, [field]: { ...tax(y[field]), [head]: Number(value) || 0 } } : y)));
    markDirty(new Set(dirtyRef.current).add(id));
  };
  const setT7 = (id: string, key: T7Key, head: keyof Tax, value: string) => {
    setYears((ys) => ys.map((y) => {
      if (y.id !== id) return y;
      const cur = t7(y.t7_other);
      return { ...y, t7_other: { ...cur, [key]: { ...cur[key], [head]: Number(value) || 0 } } };
    }));
    markDirty(new Set(dirtyRef.current).add(id));
  };
  const setYearMeta = (id: string, patch: Partial<YearRow>) => {
    setYears((ys) => ys.map((y) => (y.id === id ? { ...y, ...patch } : y)));
    markDirty(new Set(dirtyRef.current).add(id));
  };

  const saveAll = () => run(async () => {
    if (clash) throw new Error('Someone else changed the same figures. Choose which to keep first.');
    const refused: string[] = [];
    for (const y of years.filter((yy) => dirty.has(yy.id))) {
      const ok = await saveYear(y.id, {
        inputs_services: tax(y.inputs_services), capital_goods: tax(y.capital_goods),
        reversed_r42: tax(y.reversed_r42), reversed_r43: tax(y.reversed_r43), t7_other: t7(y.t7_other),
        gstr9_arn: y.gstr9_arn, gstr9_filed_on: y.gstr9_filed_on, gstr9_match: y.gstr9_match, remarks: y.remarks,
        ...(y.carpet_in_7e ? { carpet_in_7e: tax(y.carpet_in_7e) } : {}),
      }, user?.id ?? null, baseYears.current.get(y.id)?.updated_at ?? null);
      if (!ok) { refused.push(fyLabel(y.financial_year)); continue; }
      const left = new Set(dirtyRef.current);
      left.delete(y.id);
      markDirty(left);
    }
    if (refused.length) throw new Error(`Not saved: ${refused.join(', ')} was changed by someone else meanwhile. Their figures are merged with what you typed; check and save again.`);
  }, 'Saved');

  const saveSetting = async (loaded: WorkingRow, patch: Parameters<typeof saveWorking>[1]) => {
    if (!(await saveWorking(loaded, patch))) throw new Error('Nothing was saved: someone else changed this setting meanwhile. The latest is shown now.');
  };

  const submit = () => run(async () => {
    if (!working || !result) return;
    if (dirty.size) throw new Error('Save your changes first.');
    if (result.problems.length) throw new Error(result.problems[0]);
    await stillAsShown();
    await submitWorking(working.id, result, user?.id ?? null);
  }, 'Submitted for the Firm Admin\'s approval');

  const approve = () => run(async () => {
    if (!working || !user?.id) return;
    const frozen = working.result ?? result;
    if (!frozen) return;
    const lines = frozen.lines.map((l) => `${l.tableRef}: ${HEADS.filter((h) => l.amount[h]).map((h) => `${HEAD_LABEL[h]} ₹${inr(l.amount[h])}`).join(', ')}`).join('\n');
    if (!window.confirm(`Approve and post into the GSTR-3B for ${working.posting_period}?\n\n${lines || 'No amounts.'}`)) return;
    await stillAsShown();
    await approveWorking(working.id, user.id, frozen);
  }, 'Approved — the reversal is in the GSTR-3B draft');

  const withdraw = () => run(async () => {
    if (!working || !user?.id) return;
    const what = working.status === 'APPROVED'
      ? 'Withdraw the approval? The GSTR-3B rows it wrote are removed and the working goes back to draft.'
      : 'Send the working back to draft?';
    if (!window.confirm(what)) return;
    await stillAsShown();
    await withdrawWorking(working.id, user.id);
  }, 'Back to draft');

  if (loading) {
    return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  const buFy = working?.bu_fy;
  const fyOptions = buFy ? fyRange('2019-20', buFy) : [];
  const totals = result?.years.reduce((a, y) => ({
    base: add(a.base, add(y.baseR42, y.baseR43)),
    attributable: add(a.attributable, add(y.attributableR42, y.attributableR43)),
  }), { base: ZERO, attributable: ZERO });
  // A working figure: its total, or (By tax head) each head that is not nil.
  const amt = (t: Tax) => (byHead ? (
    <span className="block space-y-0.5">
      {HEADS.filter((h) => h !== 'x' || t.x).map((h) => (
        <span key={h} className="block whitespace-nowrap"><span className="text-[11px] text-muted-foreground">{HEAD_LABEL[h]}</span> {inr(t[h])}</span>
      ))}
    </span>
  ) : inr(total(t)));

  return (
    <div className={WS_PAGE}>
      <BuilderSectionHeader
        compact
        embedded={embedded}
        title="ITC reversal at completion"
        subtitle="Rules 42 and 43 · final determination at BU"
        icon={<RotateCcw />}
        actions={working && (
          <Badge variant={STATUS_VARIANT[working.status]} className="text-[11px]">{working.status}</Badge>
        )}
      />

      {!events.length ? (
        <InfoBanner tone="warn" lead="No BU event yet.">Record the BU on the BU Working tab first.</InfoBanner>
      ) : (
        <SectionCard
          title={<Numbered n={1}>Basis</Numbered>}
          description="Te / Tt by carpet area, from the BU event's frozen unit snapshot"
          actions={(
            <Select value={eventId} onValueChange={setEventId}>
              <SelectTrigger className={cn(WS_CONTROL, 'w-64')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {events.map((e) => (
                  <SelectItem key={e.id} value={e.id}>BU {e.buDate} · {e.status.toLowerCase()} · posts {e.postingPeriod}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        >
          {basis && (
            <KpiStrip
              items={[
                { key: 'tt', label: 'Total carpet (Tt)', value: `${inr(Number(working?.total_carpet_sqm ?? basis.totalCarpet))} sq m`, hint: `${basis.units} units` },
                { key: 'te', label: 'Exempt carpet (Te)', value: `${inr(Number(working?.exempt_carpet_sqm ?? basis.exemptCarpet))} sq m`, hint: `${basis.unbookedUnits} unbooked at completion` },
                { key: 'share', label: 'Exempt share', value: `${((result?.ratio ?? (basis.totalCarpet ? basis.exemptCarpet / basis.totalCarpet : 0)) * 100).toFixed(4)}%`, hint: 'Te ÷ Tt', tone: 'warn' },
                { key: 'itc', label: 'ITC type', value: basis.itcType === 'PARTIAL_ITC' ? 'Partial ITC' : basis.itcType === 'CLAIM_ITC' ? 'Full ITC' : basis.itcType === 'NO_ITC' ? 'No ITC' : '—' },
              ]}
            />
          )}
          {basis?.itcType === 'NO_ITC' && (
            <InfoBanner tone="warn" lead="This client takes no ITC.">Every month's credit is already reversed in full, so there is nothing to reverse at completion.</InfoBanner>
          )}
          {basis && <p className="text-xs text-muted-foreground">{working?.basis_note || basis.note}</p>}
          {!working && event && (
            <div>
              <Button size="sm" className={WS_BTN} onClick={() => void start()} disabled={!canEdit || busy || !basis}>
                <Plus className="h-3.5 w-3.5" /> Start the working for BU {event.buDate}
              </Button>
              {!canEdit && <p className="mt-1 text-xs text-muted-foreground">Needs the Post BU events permission.</p>}
            </div>
          )}
        </SectionCard>
      )}

      {working && result && (
        <>
          <SectionCard
            title={<Numbered n={2}>Settings</Numbered>}
            description={`Completion ${working.completion_date} · BU year ${fyLabel(working.bu_fy)}`}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-xs">First financial year of the project</Label>
                <Select
                  value={working.start_fy}
                  disabled={!editable || busy}
                  onValueChange={(v) => void run(async () => { await stillAsShown(); await setStartFy(working, years, v, user?.id ?? null); })}
                >
                  <SelectTrigger className={WS_CONTROL}><SelectValue /></SelectTrigger>
                  <SelectContent>{fyOptions.map((f) => <SelectItem key={f} value={f}>{fyLabel(f)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">GSTR-3B period it goes into (MM/YYYY)</Label>
                <Input
                  className={WS_CONTROL} value={periodDraft?.value ?? working.posting_period} disabled={!editable || busy}
                  onChange={(e) => setPeriodDraft((d) => ({ value: e.target.value, from: d?.from ?? working }))}
                  onBlur={() => {
                    if (!periodDraft) return;
                    const v = periodDraft.value.trim();
                    if (v === working.posting_period) { setPeriodDraft(null); return; }
                    if (/^\d{2}\/\d{4}$/.test(v)) void run(() => saveSetting(periodDraft.from, { posting_period: v })).then(() => setPeriodDraft(null));
                  }}
                />
                <p className="text-[11px] text-muted-foreground">Not later than {latestPostingPeriod(working.bu_fy)}.</p>
              </div>
              <label className="flex items-start gap-2 pt-5 text-sm">
                <Checkbox
                  checked={working.include_interest} disabled={!editable || busy}
                  onCheckedChange={(c) => void run(() => saveSetting(working, { include_interest: !!c }))}
                />
                <span>
                  Work out interest u/s 50 on past years (18% from 1 April after each year)
                  <span className="block text-[11px] text-muted-foreground">Shown for payment through Table 5.1 / DRC-03 — not written into the return.</span>
                </span>
              </label>
            </div>
          </SectionCard>

          <SectionCard
            title={<Numbered n={3}>Credit by financial year</Numbered>}
            description="Figures fetched from a filed GSTR-9 are locked (a Firm Admin can correct them); a year whose GSTR-9 is not filed, and the BU year (April to the BU month), are entered here"
            actions={editable ? (
              <>
                <Button variant="outline" size="sm" className={WS_BTN} onClick={fetchFromPortal} disabled={busy || polling !== null || !pastYears.length}>
                  {polling !== null ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
                  {polling !== null ? 'Waiting for the portal…' : 'Fetch past years from portal'}
                </Button>
                <Button size="sm" variant={dirty.size ? 'default' : 'outline'} className={WS_BTN} onClick={() => void saveAll()} disabled={busy || !dirty.size}>
                  <Save className="h-3.5 w-3.5" /> Save{dirty.size ? ` (${dirty.size})` : ''}
                </Button>
              </>
            ) : undefined}
          >
            <div className="space-y-3">
              <ChangedElsewhere<Record<string, unknown>>
                clash={clash} what={clash?.closed ? 'This working is no longer a draft. It' : 'This working'}
                fieldName={(k) => String(k)} onLatest={takeLatest} onKeep={clash?.closed ? undefined : keepMine}
              />
              {years.map((y) => {
                const yr = result.years.find((r) => r.financialYear === y.financial_year);
                const portal = !y.is_bu_year ? filed[y.financial_year] : undefined;
                // What a filed GSTR-9 gave is the Firm Admin's to change (the DB
                // refuses anyone else); a year whose GSTR-9 is not filed stays editable.
                const canType = (f: LockField) => editable && (!isLocked(y, f) || canCorrectFetched);
                const lockedAll = !y.is_bu_year && !!y.portal && (['inputs_services', 'capital_goods', 'reversed_r42', 'reversed_r43', 't7_other'] as LockField[]).every((f) => isLocked(y, f));
                const cell = (value: number, typable: boolean, onChange: (v: string) => void, key: string) => (
                  <td key={key} className={cn(WS_TD, 'p-0')}>
                    {typable ? (
                      <Input
                        type="number" step="0.01" inputMode="decimal"
                        className="h-9 rounded-none border-0 bg-transparent text-right tabular-nums shadow-none"
                        value={value || ''}
                        onChange={(e) => onChange(e.target.value)}
                      />
                    ) : (
                      <span className="block px-2 py-1.5 text-right tabular-nums">{inr(value)}</span>
                    )}
                  </td>
                );
                return (
                  <div key={y.id} className="rounded-md border">
                    <div
                      role="button" tabIndex={0} aria-expanded={openYears.has(y.id)}
                      onClick={() => toggleYear(y.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleYear(y.id); } }}
                      className={cn('flex cursor-pointer flex-wrap items-center justify-between gap-2 bg-muted/50 px-3 py-1.5', openYears.has(y.id) && 'border-b')}
                    >
                      <span className="flex items-center gap-1 text-sm font-semibold">
                        {openYears.has(y.id) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        {fyLabel(y.financial_year)}
                        {yr && <span className="ml-2 text-xs font-normal text-muted-foreground">common credit ₹{inr(total(add(yr.baseR42, yr.baseR43)))}</span>}
                        {y.is_bu_year && <Badge variant="warning" className="ml-2 text-[10px]">BU year · enter by hand</Badge>}
                      </span>
                      {portal && (
                        <span className="flex items-center gap-2">
                          <Badge variant={portal.source === 'GSTR9_FILED' ? 'success' : 'warning'} className="text-[10px]">
                            {PORTAL_SOURCE_LABEL[portal.source]}{portal.arn ? ` · ARN ${portal.arn}` : ''}
                          </Badge>
                        </span>
                      )}
                      {!y.is_bu_year && !portal && (
                        <Badge
                          variant={y.gstr9_match === 'UNVERIFIED' ? 'destructive' : 'success'}
                          className="text-[10px]"
                        >
                          {y.gstr9_match === 'UNVERIFIED' ? 'GSTR-9 not matched' : y.gstr9_match === 'MATCHED_DATA' ? 'Matches the app\'s GSTR-9 data' : 'Confirmed with filed GSTR-9'}
                        </Badge>
                      )}
                    </div>
                    {openYears.has(y.id) && (<>
                    <div className={cn(WS_TABLE_WRAP, 'rounded-none border-0')}>
                      <table className={WS_TABLE}>
                        <thead>
                          <tr>
                            <th className={WS_TH}>{y.is_bu_year ? 'April to the BU month (books / GSTR-3B)' : 'GSTR-9 Tables 6 and 7'}</th>
                            {HEADS.map((h) => <th key={h} className={cn(WS_TH, 'text-right')}>{HEAD_LABEL[h]}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {LINES.map((l) => {
                            if (l.kind === 'calc') {
                              if (!yr) return null;
                              const v = l.value(yr);
                              return (
                                <tr key={l.label} className={cn(WS_TR, 'bg-muted/30', l.strong && 'font-medium')}>
                                  <td className={WS_TD}>{l.label}{l.hint && <span className="block text-[11px] font-normal text-muted-foreground">{l.hint}</span>}</td>
                                  {HEADS.map((h) => <td key={h} className={WS_TD_NUM}>{inr(v[h])}</td>)}
                                </tr>
                              );
                            }
                            if (l.kind === 't7') {
                              const v = t7(y.t7_other)[l.key];
                              const typable = canType('t7_other');
                              return (
                                <tr key={l.key} className={WS_TR}>
                                  <td className={WS_TD}>{l.label}{isLocked(y, 't7_other') && <span className="block text-[11px] text-muted-foreground">{canCorrectFetched ? 'fetched (filed GSTR-9); you may correct it' : 'locked (filed GSTR-9); needs the duty Correct fetched builder figures'}</span>}</td>
                                  {HEADS.map((h) => cell(v[h], typable, (val) => setT7(y.id, l.key, h, val), h))}
                                </tr>
                              );
                            }
                            const v = tax(y[l.field]);
                            const typable = canType(l.field);
                            return (
                              <tr key={l.field} className={WS_TR}>
                                <td className={WS_TD}>
                                  {l.label}
                                  <span className="block text-[11px] text-muted-foreground">{l.hint}{isLocked(y, l.field) ? (canCorrectFetched ? ' · fetched (filed GSTR-9); you may correct it' : ' · locked (filed GSTR-9); needs the duty Correct fetched builder figures') : ''}</span>
                                </td>
                                {HEADS.map((h) => cell(v[h], typable, (val) => setYearField(y.id, l.field, h, val), h))}
                              </tr>
                            );
                          })}
                          {!y.is_bu_year && working && carpetRuleFor(working) && (
                            <tr className={WS_TR}>
                              <td className={WS_TD}>
                                Of 7E / 7H: carpet-area reversal (Rule 42, Partial ITC)
                                <span className="block text-[11px] text-muted-foreground">The monthly carpet reversal reported in 7E / 7H that year. It is common credit already reversed, so it counts as 7C here and is not taken out of the base again.</span>
                              </td>
                              {HEADS.map((h) => cell(tax(y.carpet_in_7e)[h], editable, (val) => setYearMeta(y.id, { carpet_in_7e: { ...tax(y.carpet_in_7e), [h]: Number(val) || 0 } }), h))}
                            </tr>
                          )}
                          {yr?.filed7i && !isLocked(y, 't7_other') && (
                            <tr className={cn(WS_TR, 'text-xs text-muted-foreground')}>
                              <td className={WS_TD}>7I as in the filed GSTR-9 (portal) — the rows above must add up to it</td>
                              {HEADS.map((h) => <td key={h} className={WS_TD_NUM}>{inr(yr.filed7i![h])}</td>)}
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    {portal?.note && !lockedAll && (
                      <p className="border-t px-3 py-2 text-xs text-muted-foreground">{portal.note}</p>
                    )}
                    {!y.is_bu_year && (portal?.source === 'GSTR9_COMPUTED' || portal?.source === 'GSTR9_FILED_TOTALS') && (
                      <label className="flex items-center gap-2 border-t px-3 py-2 text-sm">
                        <Checkbox
                          checked={y.gstr9_match !== 'UNVERIFIED'} disabled={!editable}
                          onCheckedChange={(c) => setYearMeta(y.id, { gstr9_match: c ? 'CONFIRMED' : 'UNVERIFIED' })}
                        />
                        Table 7 above is as in the GSTR-9 filed for {fyLabel(y.financial_year)}
                      </label>
                    )}
                    {!y.is_bu_year && !portal && (
                      <div className="grid gap-2 p-3 sm:grid-cols-4">
                        <div className="space-y-1">
                          <Label className="text-xs">GSTR-9 ARN</Label>
                          <Input className={WS_CONTROL} value={y.gstr9_arn || ''} disabled={!editable}
                            onChange={(e) => setYearMeta(y.id, { gstr9_arn: e.target.value })} />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Filed on</Label>
                          <Input type="date" className={WS_CONTROL} value={y.gstr9_filed_on || ''} disabled={!editable}
                            onChange={(e) => setYearMeta(y.id, { gstr9_filed_on: e.target.value || null })} />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label className="text-xs">Remarks (explain any difference from the app's figure)</Label>
                          <Input className={WS_CONTROL} value={y.remarks || ''} disabled={!editable}
                            onChange={(e) => setYearMeta(y.id, { remarks: e.target.value })} />
                        </div>
                        <label className="flex items-center gap-2 text-sm sm:col-span-4">
                          <Checkbox
                            checked={y.gstr9_match !== 'UNVERIFIED'} disabled={!editable}
                            onCheckedChange={(c) => setYearMeta(y.id, {
                              gstr9_match: c
                                ? (yr?.referenceDiff && HEADS.every((h) => Math.abs(yr.referenceDiff![h]) <= 1) ? 'MATCHED_DATA' : 'CONFIRMED')
                                : 'UNVERIFIED',
                            })}
                          />
                          I have checked these figures against the GSTR-9 filed for {fyLabel(y.financial_year)}
                        </label>
                      </div>
                    )}
                    </>)}
                  </div>
                );
              })}
            </div>
          </SectionCard>

          <SectionCard
            title={<Numbered n={4}>Working</Numbered>}
            description="Per year: common credit (GSTR-9 7J + 7C + 7D) × exempt share, less what 7C/7D already reversed"
            actions={(
              <label className="flex items-center gap-2 text-xs">
                <Checkbox checked={byHead} onCheckedChange={(c) => setByHead(!!c)} />
                IGST / CGST / SGST break-up
              </label>
            )}
          >
            <div className={WS_TABLE_WRAP}>
              <table className={WS_TABLE} aria-label="Rule 42/43 working">
                <thead>
                  <tr>
                    <th className={WS_TH}>Year</th>
                    <th className={cn(WS_TH, 'text-right')}>Common credit (7J + 7C + 7D)</th>
                    <th className={cn(WS_TH, 'text-right')}>Attributable to exempt</th>
                    <th className={cn(WS_TH, 'text-right')}>Net now</th>
                    {working.include_interest && <th className={cn(WS_TH, 'text-right')}>Interest (days)</th>}
                  </tr>
                </thead>
                <tbody>
                  {result.years.map((y) => (
                    <tr key={y.financialYear} className={WS_TR}>
                      <td className={WS_TD}>{fyLabel(y.financialYear)}</td>
                      <td className={WS_TD_NUM}>{amt(add(y.baseR42, y.baseR43))}</td>
                      <td className={WS_TD_NUM}>{amt(add(y.attributableR42, y.attributableR43))}</td>
                      <td className={cn(WS_TD_NUM, 'font-medium')}>{amt(y.net)}</td>
                      {working.include_interest && <td className={WS_TD_NUM}>{amt(y.interest)} ({y.interestDays} days)</td>}
                    </tr>
                  ))}
                  {totals && (
                    <tr className={WS_TR_TOTAL}>
                      <td className={WS_TD}>Total</td>
                      <td className={WS_TD_NUM}>{amt(totals.base)}</td>
                      <td className={WS_TD_NUM}>{amt(totals.attributable)}</td>
                      <td className={WS_TD_NUM}>{amt(result.totalNet)}</td>
                      {working.include_interest && <td className={WS_TD_NUM}>{amt(result.totalInterest)}</td>}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5">
              <p className="text-sm font-semibold">Into GSTR-3B for {working.posting_period}</p>
              {result.lines.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing to post.</p>
              ) : result.lines.map((l) => (
                <p key={l.tableRef} className="text-sm">
                  <Badge variant="outline" className="mr-2 text-[10px]">Table {l.tableRef}</Badge>
                  {HEADS.filter((h) => l.amount[h]).map((h) => `${HEAD_LABEL[h]} ₹${inr(l.amount[h])}`).join(' · ')}
                  <span className="block text-xs text-muted-foreground">{l.reason}</span>
                </p>
              ))}
              {result.lines.some((l) => l.amount.x > 0) && (
                <InfoBanner tone="warn" lead="No cess on ITC lines yet.">The GSTR-3B draft carries none: pay any cess shown here by hand.</InfoBanner>
              )}
            </div>

            {result.problems.length > 0 && (
              <Note tone="warn">
                <span className="font-medium">Before it can be submitted:</span>
                <ul className="ml-4 list-disc">{result.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              </Note>
            )}
            {result.warnings.length > 0 && (
              <Note tone="info" open>
                <ul className="ml-4 list-disc">{result.warnings.map((p) => <li key={p}>{p}</li>)}</ul>
              </Note>
            )}

            {/* Save bar: where the working stands and its next action. */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
              <Badge variant={STATUS_VARIANT[working.status]} className="text-[11px]">{working.status}</Badge>
              {working.status === 'DRAFT' && canEdit && (
                <Button size="sm" className={WS_BTN} disabled={busy || result.problems.length > 0 || dirty.size > 0} onClick={() => void submit()}>
                  <Send className="h-3.5 w-3.5" /> Submit for approval
                </Button>
              )}
              {working.status === 'SUBMITTED' && canApproveReversal && (
                <Button size="sm" className={WS_BTN} disabled={busy} onClick={() => void approve()}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve and post to GSTR-3B
                </Button>
              )}
              {working.status === 'SUBMITTED' && !canApproveReversal && (
                <span className="text-sm text-muted-foreground">Waiting for the Firm Admin's approval.</span>
              )}
              {((working.status === 'SUBMITTED' && canEdit) || (working.status === 'APPROVED' && canApproveReversal)) && (
                <Button variant="outline" size="sm" className={WS_BTN} disabled={busy} onClick={() => void withdraw()}>
                  <Undo2 className="h-3.5 w-3.5" /> {working.status === 'APPROVED' ? 'Withdraw approval' : 'Back to draft'}
                </Button>
              )}
              {working.status === 'APPROVED' && (
                <span className="text-sm text-muted-foreground">
                  Approved {working.approved_at ? new Date(working.approved_at).toLocaleDateString('en-IN') : ''} — in the GSTR-3B draft for {working.posting_period} (GSTR-3B Adjustments).
                </span>
              )}
            </div>
          </SectionCard>
        </>
      )}
    </div>
  );
};

export default BuilderItcReversalPage;

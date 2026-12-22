/**
 * The Builder workspace.
 *
 * Four steps in one pinned step bar and nothing else — no rail, no sub-strip.
 *
 *   Ledger      one table, one row per unit, every derived column on it, every
 *               action on the row. Masters, corrections and the deed register
 *               are not places you go: they are things you do to a row.
 *   BU Working  the cut-off event and the differential.
 *   TDR / FSI   project-level reverse charge and the consent gate. It is the one
 *               thing with no unit row to live on, so it keeps a tab.
 *   Returns     assemble the period and hand it to GSTR-1.
 *
 * The sub-navigation is gone because it was never navigation. "Unit overview"
 * was derived columns, "Units & masters" was editing two of them, "Dastavej"
 * was a single date field, and "Corrections" were things that had happened to a
 * unit. All four were facets of one row, split apart because that was how the
 * code was organised rather than how the work is. Putting per-unit facts on the
 * unit row and per-unit actions on the row menu leaves nothing to navigate to.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { BuilderWorkspaceProvider } from '@/contexts/BuilderWorkspaceContext';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/gstr9/badge';
import {
  ContextBar, KpiStrip, MoreMenu, TableCard, type KpiItem, type MenuAction,
} from '@/components/page';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/layout/PageHeader';
import {
  WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Building, Layers, CalendarCheck, FileSpreadsheet, AlertTriangle, Settings2, Landmark,
  Wallet, Loader2, ChevronLeft, ChevronRight, RotateCcw, MapPin,
} from 'lucide-react';
import { toast } from 'sonner';
import { prettyPeriodLabel } from '@/utils/builderLedger';
import { formatINR } from '@/utils/builderRates';
import { isFsiConsentBlocked } from '@/lib/builderFsiData';
import {
  fetchClientBulkOpeningUnits, fetchClientBulkReceiptUnits, fetchClientUnitPositions,
} from '@/lib/builderClientBulkData';

import BuilderSettingsPage from './BuilderSettingsPage';
import BuilderProjectsPage from './BuilderProjectsPage';
import BuilderBookingsPage from './BuilderBookingsPage';
import BuilderBuEventsPage from './BuilderBuEventsPage';
import BuilderFsiPage from './BuilderFsiPage';
import BuilderReturnsPage from './BuilderReturnsPage';
import BuilderItcReversalPage from './BuilderItcReversalPage';
import BuilderProjectSettingsDialog, {
  type BuilderProjectFormRow,
} from '@/components/builder/BuilderProjectSettingsDialog';
import BulkReceiptsDialog, { type BulkReceiptUnit } from '@/components/builder/BulkReceiptsDialog';
import BulkOpeningBalancesDialog, { type BulkOpeningUnit } from '@/components/builder/BulkOpeningBalancesDialog';
import { useDevice } from '@/lib/device';
import { useLiveChanges } from '@/lib/live/useLive';
import { LIVE_TABLES } from '@/lib/live/tables';
import { allOk } from '@/lib/liveForm';
import { BuilderHubPhone } from '@/components/phone/views/builder/BuilderPhoneProjects';

const TABS = [
  { key: 'ledger', label: 'Ledger', caption: 'Units, receipts, invoices', icon: <Layers className="h-3.5 w-3.5" /> },
  { key: 'bu', label: 'BU Working', caption: 'Completion & differential', icon: <CalendarCheck className="h-3.5 w-3.5" /> },
  { key: 'fsi', label: 'TDR / FSI', caption: 'Reverse charge, 3.1(d)', icon: <Landmark className="h-3.5 w-3.5" /> },
  { key: 'itc', label: 'ITC Reversal', caption: 'Rules 42 / 43 at BU', icon: <RotateCcw className="h-3.5 w-3.5" /> },
  { key: 'returns', label: 'Returns', caption: 'GSTR-1 & 3B for the month', icon: <FileSpreadsheet className="h-3.5 w-3.5" /> },
];

/** How the client's credit is treated, in the words staff use (positions §7). */
const ITC_TYPE: Record<string, { label: string; hint: string }> = {
  NO_ITC: { label: 'No ITC', hint: 'Every month\'s credit is reversed in full (1% / 5% scheme)' },
  PARTIAL_ITC: { label: 'Partial ITC', hint: 'Credit apportioned by carpet area, commercial share kept' },
  CLAIM_ITC: { label: 'Claims ITC', hint: 'Credit claimed in full' },
};

interface ClientRow { id: string; name: string; gstin: string | null; builder_itc_type: string | null }

interface Snapshot {
  units: number; booked: number; closed: number;
  agreement: number; valueTaxed: number; openAdvance: number; balanceToTax: number; overTaxed: number;
}
type ProjectRow = BuilderProjectFormRow;

const BuilderWorkspacePageDesktop: React.FC = () => {
  const { canViewBuilderReports, canManageBuilderProjects, canEnterBuilderReceipts, canManageBuilderUnits } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const [params, setParams] = useSearchParams();

  const [clients, setClients] = useState<ClientRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [fsiBlocked, setFsiBlocked] = useState(false);
  const [postingCount, setPostingCount] = useState(0);
  const [periodTax, setPeriodTax] = useState(0);
  const [showSetup, setShowSetup] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false);
  const [clientSearch, setClientSearch] = useState('');

  // Client-wide bulk runs — every project the client has, in one grid.
  const [clientReceiptsOpen, setClientReceiptsOpen] = useState(false);
  const [clientReceiptUnits, setClientReceiptUnits] = useState<BulkReceiptUnit[]>([]);
  const [clientOpeningsOpen, setClientOpeningsOpen] = useState(false);
  const [clientOpeningUnits, setClientOpeningUnits] = useState<BulkOpeningUnit[]>([]);
  const [bulkLoading, setBulkLoading] = useState<'' | 'receipts' | 'openings'>('');

  const openClientReceipts = useCallback(async () => {
    if (!selectedClientId) return;
    setBulkLoading('receipts');
    try {
      const { units } = await fetchClientBulkReceiptUnits(selectedClientId);
      if (!units.length) { toast.info('No units available to collect against yet — add units to a project first.'); return; }
      setClientReceiptUnits(units);
      setClientReceiptsOpen(true);
    } catch (e) {
      toast.error(`Could not load receipts: ${(e as Error).message}`);
    } finally {
      setBulkLoading('');
    }
  }, [selectedClientId]);

  const openClientOpenings = useCallback(async () => {
    if (!selectedClientId) return;
    setBulkLoading('openings');
    try {
      const units = await fetchClientBulkOpeningUnits(selectedClientId);
      if (!units.length) { toast.info('No units on any project for this client yet.'); return; }
      setClientOpeningUnits(units);
      setClientOpeningsOpen(true);
    } catch (e) {
      toast.error(`Could not load opening balances: ${(e as Error).message}`);
    } finally {
      setBulkLoading('');
    }
  }, [selectedClientId]);

  // Tab and project live in the URL, so a view is linkable and survives a
  // refresh — an employee mid-period keeps their place.
  const tab = params.get('tab') || 'ledger';
  const projectId = params.get('project') || '';

  const patch = useCallback((kv: Record<string, string>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      Object.entries(kv).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
      return next;
    }, { replace: true });
  }, [setParams]);

  const selectProject = useCallback(
    (id: string) => patch({ project: id, tab: 'ledger' }),
    [patch],
  );

  const loadClients = useCallback(async () => {
    const { data, error } = await supabase
      .from('clients').select('id, name, gstin, builder_itc_type')
      .eq('regular_sub_type', 'Builder').order('name');
    if (error) throw error;
    setClients((data || []) as ClientRow[]);
  }, []);
  useEffect(() => { loadClients().catch((e) => toast.error(`Could not load the builder clients: ${(e as Error).message}`)); }, [loadClients]);
  useLiveChanges(['clients'], { minGapMs: 10000 }, loadClients);

  const loadProjects = useCallback(async (clientId: string) => {
    const { data, error } = await supabase
      .from('builder_projects').select('*')
      .eq('client_id', clientId).order('name');
    if (error) throw error;
    return (data || []) as unknown as ProjectRow[];
  }, []);

  useEffect(() => {
    if (!selectedClientId) { setProjects([]); return; }
    let live = true;
    (async () => {
      const rows = await loadProjects(selectedClientId);
      if (!live) return;
      setProjects(rows);
      // A project belonging to another client must not survive a client change,
      // or a tab would quietly render foreign data under the new heading.
      if (projectId && !rows.some((p) => p.id === projectId)) patch({ project: '' });
      else if (!projectId && rows.length === 1) patch({ project: rows[0].id });
    })().catch((e) => toast.error(`Could not load the projects: ${(e as Error).message}`));
    return () => { live = false; };
  }, [selectedClientId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The client and project on screen now: an answer for an earlier one is dropped.
  const scope = `${selectedClientId}|${projectId}|${selectedMonth}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const projectScopeRef = useRef('');
  projectScopeRef.current = `${selectedClientId}|${projectId}`;
  useLiveChanges(['builder_projects'], { clientId: selectedClientId || undefined, enabled: !!selectedClientId }, async () => {
    const was = scopeRef.current;
    const rows = await loadProjects(selectedClientId);
    if (was !== scopeRef.current) return;
    setProjects(rows);
    if (projectId && !rows.some((p) => p.id === projectId)) patch({ project: '' });
  });

  const loadPeriod = useCallback(async () => {
    if (!selectedClientId || !selectedMonth) {
      setFsiBlocked(false); setPostingCount(0); setPeriodTax(0);
      return;
    }
    const was = scopeRef.current;
    const [{ data: rows }, blocked] = allOk(await Promise.all([
      supabase.from('builder_period_postings').select('cgst, sgst')
        .eq('client_id', selectedClientId).eq('period_month', selectedMonth),
      isFsiConsentBlocked(selectedClientId, selectedMonth),
    ]));
    if (was !== scopeRef.current) return;
    const list = (rows || []) as { cgst: number; sgst: number }[];
    setPostingCount(list.length);
    setPeriodTax(list.reduce((s, r) => s + (Number(r.cgst) || 0) + (Number(r.sgst) || 0), 0));
    setFsiBlocked(blocked === true);
  }, [selectedClientId, selectedMonth]);
  useEffect(() => { loadPeriod().catch((e) => toast.error(`Could not load the period: ${(e as Error).message}`)); }, [loadPeriod, tab]);

  // The project's position at a glance, read through the same loader the bulk
  // runs use, so it agrees with the Ledger to the rupee. Refreshed whenever the
  // Ledger reloads (every save there ends in one) or a bulk run writes.
  const loadSnapshot = useCallback(async (quiet = false) => {
    if (!selectedClientId || !projectId) { setSnapshot(null); return; }
    const was = projectScopeRef.current;
    try {
      const units = await fetchClientUnitPositions(selectedClientId, projectId);
      if (was !== projectScopeRef.current) return;
      const sum = (f: (u: typeof units[number]) => number) => units.reduce((a, u) => a + f(u), 0);
      setSnapshot({
        units: units.length,
        booked: units.filter((u) => !!u.bookingDate && u.status !== 'Cancelled').length,
        closed: units.filter((u) => u.closedAtBu || u.closedPreOnboarding).length,
        agreement: sum((u) => u.agreementValue),
        valueTaxed: sum((u) => u.valueTaxed),
        openAdvance: sum((u) => u.openAdvance),
        balanceToTax: sum((u) => Math.max(0, u.balanceToTax)),
        overTaxed: units.filter((u) => u.balanceToTax < -1).length,
      });
    } catch (e) {
      if (quiet) throw e;
      if (was === projectScopeRef.current) setSnapshot(null);
    }
  }, [selectedClientId, projectId]);
  // Another person's booking, receipt, invoice, BU working or consent: the strip and the period follow.
  useLiveChanges(LIVE_TABLES.builder, { clientId: selectedClientId || undefined, enabled: !!selectedClientId, minGapMs: 8000 }, async () => {
    await Promise.all([loadSnapshot(true), loadPeriod()]);
  });

  useEffect(() => { void loadSnapshot(); }, [loadSnapshot, tab]);
  useEffect(() => {
    const again = () => { void loadSnapshot(); };
    window.addEventListener('builder:ledger-loaded', again);
    window.addEventListener('builder:data-changed', again);
    return () => {
      window.removeEventListener('builder:ledger-loaded', again);
      window.removeEventListener('builder:data-changed', again);
    };
  }, [loadSnapshot]);

  // The getting-started steps open the panels this page owns.
  useEffect(() => {
    const setup = () => setShowSetup(true);
    const settings = () => setProjectSettingsOpen(true);
    window.addEventListener('builder:open-setup', setup);
    window.addEventListener('builder:open-project-settings', settings);
    return () => {
      window.removeEventListener('builder:open-setup', setup);
      window.removeEventListener('builder:open-project-settings', settings);
    };
  }, []);

  const monthOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const now = new Date();
    for (let i = -18; i <= 2; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const v = `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      out.push({ value: v, label: prettyPeriodLabel(v) });
    }
    return out;
  }, []);

  // On a narrow screen the step bar scrolls: keep the open step in view.
  // Before the permission check: hooks must run whether or not it passes, and a permission can change while the page is open.
  useEffect(() => {
    document.querySelector<HTMLElement>(`[data-builder-step="${tab}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tab]);

  if (!canViewBuilderReports()) {
    return (
      <Card>
        <CardContent className="px-4 py-8 text-center text-sm text-muted-foreground">
          You do not have permission to view the builder module.
        </CardContent>
      </Card>
    );
  }

  // A step that works on one project offers the client's projects right here,
  // rather than sending the eye back up to the selector.
  const needsProject = (
    <section className="rounded-xl border bg-card px-4 py-8 text-center shadow-sm">
      <Building className="mx-auto mb-2 h-6 w-6 text-muted-foreground/50" />
      <p className="text-sm font-semibold text-foreground">This step works on one project. Which one?</p>
      {projects.length > 0 ? (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {projects.map((p) => (
            <Button key={p.id} variant="outline" size="sm" className={WS_BTN} onClick={() => patch({ project: p.id })}>
              <Building className="h-3.5 w-3.5" /> {p.name}
            </Button>
          ))}
        </div>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">This client has no projects yet: add one on the Ledger step.</p>
      )}
    </section>
  );

  const tabIdx = Math.max(0, TABS.findIndex((t) => t.key === tab));
  const activeProject = projects.find((p) => p.id === projectId);
  const activeClient = clients.find((c) => c.id === selectedClientId);
  const itcType = activeClient?.builder_itc_type ? ITC_TYPE[activeClient.builder_itc_type] : null;

  // The client list shown before a client is chosen (v3 BdEmpty): the same
  // builder clients the picker offers, searchable, one click to open.
  const clientQuery = clientSearch.trim().toLowerCase();
  const listedClients = clientQuery
    ? clients.filter((c) => c.name.toLowerCase().includes(clientQuery) || (c.gstin || '').toLowerCase().includes(clientQuery))
    : clients;

  const snapshotTiles: KpiItem[] = snapshot ? [
    { key: 'units', label: 'Units', value: snapshot.units, hint: `${snapshot.booked} booked · ${snapshot.units - snapshot.booked} unbooked` },
    { key: 'agreement', label: 'Agreement value', value: formatINR(snapshot.agreement) },
    { key: 'taxed', label: 'Value taxed to date', value: formatINR(snapshot.valueTaxed) },
    { key: 'advance', label: 'Open advance', value: formatINR(snapshot.openAdvance), hint: 'Taxed, not yet invoiced' },
    { key: 'balance', label: 'Balance to tax', value: formatINR(snapshot.balanceToTax), hint: 'Falls due at BU' },
    {
      key: 'flags',
      label: 'Closed / flags',
      value: `${snapshot.closed} closed`,
      hint: snapshot.overTaxed ? `${snapshot.overTaxed} taxed above agreement` : 'No unit taxed above agreement',
      tone: snapshot.overTaxed ? 'error' : 'neutral',
    },
  ] : [];

  const moreActions: MenuAction[] = [
    {
      key: 'openings',
      label: bulkLoading === 'openings' ? 'Opening balances (loading…)' : 'Opening balances',
      icon: <Layers />,
      onSelect: () => { void openClientOpenings(); },
      disabled: !selectedClientId || bulkLoading !== '',
      reason: !selectedClientId ? 'Choose a builder client first' : undefined,
      hidden: !canManageBuilderUnits(),
    },
  ];

  return (
    <BuilderWorkspaceProvider projectId={projectId || undefined} selectProject={selectProject}>
      <div className={WS_PAGE}>
        {/* ── One header row ──────────────────────────────────────────────── */}
        <PageHeader
          compact
          title="Builder"
          subtitle="GST on real estate projects"
          icon={<Building />}
          actions={(
            <Button
              variant={showSetup ? 'secondary' : 'outline'} size="sm" className={cn(WS_BTN, showSetup && 'ring-2 ring-primary/30')}
              onClick={() => setShowSetup((v) => !v)}
              disabled={!selectedClientId}
              aria-pressed={showSetup}
            >
              <Settings2 className="h-3.5 w-3.5" />
              Client setup
            </Button>
          )}
        />

        {/* ── Context, chosen once and inherited by every step ─────────────── */}
        <ContextBar
          pickers={(
            <>
              <label className="w-full min-w-0 space-y-0.5 sm:w-64">
                <span className={WS_FILTER_LABEL}>Builder client</span>
                <SearchableSelect
                  options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin || undefined }))}
                  value={selectedClientId || ''}
                  onValueChange={setSelectedClientId}
                  placeholder="Search builder client..."
                  searchPlaceholder="Type to search..."
                  emptyText="No builder clients found."
                  className={WS_CONTROL}
                />
              </label>
              <label className="w-full min-w-0 space-y-0.5 sm:w-48">
                <span className={WS_FILTER_LABEL}>Project</span>
                <Select
                  value={projectId || 'NONE'}
                  onValueChange={(v) => patch({ project: v === 'NONE' ? '' : v })}
                  disabled={!selectedClientId}
                >
                  <SelectTrigger className={WS_CONTROL} aria-label="Project"><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">
                      {!selectedClientId ? 'No client chosen' : projects.length ? 'All projects' : 'No projects yet'}
                    </SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <label className="w-full min-w-0 space-y-0.5 sm:w-40">
                <span className={WS_FILTER_LABEL}>Period</span>
                <SearchableMonthSelect
                  options={monthOptions}
                  value={selectedMonth}
                  onValueChange={setSelectedMonth}
                  placeholder="Period"
                  className={WS_CONTROL}
                />
              </label>
            </>
          )}
          chips={activeClient ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] sm:mt-4">
              {activeClient.gstin && (
                <span className="rounded-full border bg-muted/60 px-2 py-0.5 font-mono text-muted-foreground">{activeClient.gstin}</span>
              )}
              {itcType ? (
                <Badge variant="outline" className="text-[11px] font-medium" title={itcType.hint}>{itcType.label}</Badge>
              ) : (
                <Badge variant="warning" className="text-[11px] font-medium" title="Set it on the client master: it decides GSTR-3B Table 4">
                  ITC treatment not set
                </Badge>
              )}
              <span className="rounded-full border px-2 py-0.5 text-muted-foreground">
                {projects.length} project{projects.length === 1 ? '' : 's'}
              </span>
              {activeProject && (
                <span className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-muted-foreground">
                  <MapPin className="h-3 w-3" />
                  {activeProject.is_metro ? 'Metro (60 sq m limit)' : 'Non-metro (90 sq m limit)'}
                </span>
              )}
              {activeProject?.rera_number && (
                <span className="rounded-full border px-2 py-0.5 text-muted-foreground">RERA {activeProject.rera_number}</span>
              )}
              {fsiBlocked && (
                <Badge variant="warning" className="gap-1 text-[11px] font-medium">
                  <AlertTriangle className="h-3 w-3 text-warning" /> FSI consent pending
                </Badge>
              )}
            </div>
          ) : undefined}
          actions={(canEnterBuilderReceipts() || canManageBuilderUnits()) ? (
            <div className="flex items-center gap-2 sm:mt-4">
              {canEnterBuilderReceipts() && (
                <Button
                  size="sm" className={WS_BTN}
                  onClick={openClientReceipts}
                  disabled={!selectedClientId || bulkLoading !== ''}
                  title="Record this month's receipts across every project this client has, block by block"
                >
                  {bulkLoading === 'receipts'
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <Wallet className="h-3.5 w-3.5" />}
                  Record receipts
                </Button>
              )}
              <MoreMenu items={moreActions} className="h-8 w-8" />
            </div>
          ) : undefined}
        />

        {/* Setup is a panel, not a step — opened when something changes, which
            for most clients is once, at onboarding. */}
        {showSetup && selectedClientId && (
          <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/[0.03] p-3">
            {/* Project masters belong here rather than on the ledger toolbar:
                importing units, naming phases and keying opening balances are
                onboarding jobs done once, and a button for them sat on screen
                every day for the sake of a few minutes at the start. Editing a
                single unit's charge heads is still on that unit's row menu,
                which is where it is actually needed — a charge added later is
                what pushes a unit past ₹45 lakh. */}
            {projectId && (
              <section className="divide-y rounded-xl border bg-card shadow-sm">
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <Layers className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium">Project masters</p>
                    <p className="text-[11px] text-muted-foreground">
                      Units, phases and opening balances for{' '}
                      {activeProject?.name || 'this project'}.
                    </p>
                  </div>
                  <Button
                    variant="outline" size="sm" className={WS_BTN}
                    onClick={() => window.dispatchEvent(new CustomEvent('builder:open-masters'))}
                  >
                    Open
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <Settings2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium">Project settings</p>
                    <p className="text-[11px] text-muted-foreground">
                      Metro status, carpet-area source, doc series, opening cut-off and FSI treatment for{' '}
                      {activeProject?.name || 'this project'}.
                    </p>
                  </div>
                  <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setProjectSettingsOpen(true)}>
                    Edit
                  </Button>
                </div>
              </section>
            )}
            <BuilderSettingsPage />
          </div>
        )}

        {!selectedClientId ? (
          <TableCard
            title="Builder clients"
            count={clients.length}
            description="Clients marked Builder in Edit client."
            search={{ value: clientSearch, onChange: setClientSearch, placeholder: 'Client or GSTIN', width: 240 }}
            bodyClassName="px-0 pb-0"
          >
            <div className="border-t px-4 py-6 text-center">
              <Building className="mx-auto mb-2 h-6 w-6 text-muted-foreground/50" />
              <p className="text-sm font-semibold text-foreground">Choose a builder client to open the workspace</p>
              <p className="text-xs text-muted-foreground">The steps open once a client is chosen: pick one above or below.</p>
            </div>
            {listedClients.length > 0 && (
              <div className={cn(WS_TABLE_WRAP, 'max-h-[60vh] rounded-none border-x-0 border-b-0')}>
                <table className={WS_TABLE}>
                  <thead>
                    <tr>
                      <th className={WS_TH}>Client</th>
                      <th className={WS_TH}>GSTIN</th>
                      <th className={WS_TH}>ITC treatment</th>
                      <th className={cn(WS_TH, 'w-12 border-r-0')}><span className="sr-only">Open</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {listedClients.map((c) => {
                      const itc = c.builder_itc_type ? ITC_TYPE[c.builder_itc_type] : null;
                      return (
                        <tr key={c.id} className={cn(WS_TR, 'cursor-pointer')} onClick={() => setSelectedClientId(c.id)}>
                          <td className={cn(WS_TD, 'font-medium text-foreground')}>
                            <span className="flex items-center gap-1.5">
                              <Building className="h-3.5 w-3.5 shrink-0 text-primary" />
                              {c.name}
                            </span>
                          </td>
                          <td className={cn(WS_TD, 'font-mono text-xs text-muted-foreground')}>{c.gstin || '—'}</td>
                          <td className={WS_TD}>
                            {itc
                              ? <Badge variant="outline" className="text-[11px] font-medium" title={itc.hint}>{itc.label}</Badge>
                              : <Badge variant="warning" className="text-[11px] font-medium">Not set</Badge>}
                          </td>
                          <td className={cn(WS_TD, 'border-r-0 py-0.5 text-right')}>
                            <Button
                              variant="ghost" size="icon" className="h-7 w-7"
                              aria-label={`Open ${c.name}`}
                              onClick={(e) => { e.stopPropagation(); setSelectedClientId(c.id); }}
                            >
                              <ChevronRight className="h-4 w-4" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TableCard>
        ) : (
          <>
            {/* Step bar: pinned while scrolling, so every step is one click away. */}
            <div className="sticky top-0 z-30 -mx-1 bg-background/95 px-1 py-1 backdrop-blur supports-[backdrop-filter]:bg-background/80">
              <nav aria-label="Builder steps" className="flex items-center gap-1 rounded-xl border bg-card p-1.5 shadow-sm md:mr-12">
                <Button
                  variant="ghost" size="icon" className="h-8 w-8 shrink-0"
                  disabled={tabIdx === 0}
                  onClick={() => patch({ tab: TABS[tabIdx - 1].key })}
                  aria-label={tabIdx > 0 ? `Previous: ${TABS[tabIdx - 1].label}` : 'Previous'}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="min-w-0 flex-1 overflow-x-auto">
                  <ol className="flex min-w-max items-center gap-1" role="tablist">
                    {TABS.map((t, i) => {
                      const on = t.key === tab;
                      const done = i < tabIdx;
                      return (
                        <li key={t.key} className="flex flex-1 items-center gap-1">
                          {i > 0 && <span aria-hidden className={cn('h-px w-3 shrink-0', done || on ? 'bg-primary/60' : 'bg-border')} />}
                          <button
                            type="button" role="tab" aria-selected={on} data-builder-step={t.key}
                            aria-current={on ? 'step' : undefined}
                            onClick={() => patch({ tab: t.key })}
                            className={cn(
                              'flex flex-1 items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              on ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground hover:bg-muted',
                            )}
                          >
                            <span
                              className={cn(
                                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold',
                                on ? 'bg-primary-foreground/20' : done ? 'border border-primary/30 bg-primary/10 text-primary' : 'border bg-muted text-muted-foreground',
                              )}
                            >
                              {i + 1}
                            </span>
                            <span className="flex min-w-0 flex-col leading-tight">
                              <span className="flex items-center gap-1.5 text-sm font-semibold">
                                {t.icon}{t.label}
                                {(t.key === 'returns' || t.key === 'fsi') && fsiBlocked && (
                                  <AlertTriangle className={cn('h-3.5 w-3.5', on ? 'text-primary-foreground' : 'text-warning')} aria-label="FSI consent pending" />
                                )}
                              </span>
                              <span className={cn('hidden text-[11px] xl:block', on ? 'text-primary-foreground/75' : 'text-muted-foreground')}>
                                {t.caption}
                              </span>
                            </span>
                            {t.key === 'returns' && postingCount > 0 && (
                              <span
                                className={cn(
                                  'ml-auto rounded-full px-2 text-[11px] font-semibold leading-5 tabular-nums',
                                  on ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-foreground/80',
                                )}
                              >
                                {formatINR(periodTax)}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>
                <Button
                  variant="ghost" size="icon" className="h-8 w-8 shrink-0"
                  disabled={tabIdx === TABS.length - 1}
                  onClick={() => patch({ tab: TABS[tabIdx + 1].key })}
                  aria-label={tabIdx < TABS.length - 1 ? `Next: ${TABS[tabIdx + 1].label}` : 'Next'}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </nav>
            </div>

            {/* The project at a glance: the figures every step works from. The
                Ledger shows its own, as of the chosen period, so not twice there. */}
            {selectedClientId && projectId && tab !== 'ledger' && snapshot && snapshot.units > 0 && (
              <KpiStrip items={snapshotTiles} />
            )}

            <div>
              {tab === 'ledger' && (projectId ? <BuilderBookingsPage /> : <BuilderProjectsPage />)}
              {tab === 'bu' && (projectId ? <BuilderBuEventsPage /> : needsProject)}
              {tab === 'fsi' && (projectId ? <BuilderFsiPage /> : needsProject)}
              {tab === 'itc' && (projectId ? <BuilderItcReversalPage /> : needsProject)}
              {tab === 'returns' && <BuilderReturnsPage />}
            </div>
          </>
        )}
        <BuilderProjectSettingsDialog
          open={projectSettingsOpen}
          onOpenChange={setProjectSettingsOpen}
          clientId={selectedClientId || ''}
          project={projects.find((p) => p.id === projectId) || null}
          readOnly={!canManageBuilderProjects()}
          onSaved={async () => {
            if (selectedClientId) setProjects(await loadProjects(selectedClientId));
          }}
          onDeleted={async () => {
            patch({ project: '' });
            if (selectedClientId) setProjects(await loadProjects(selectedClientId));
          }}
        />

        <BulkReceiptsDialog
          open={clientReceiptsOpen}
          onOpenChange={setClientReceiptsOpen}
          units={clientReceiptUnits}
          docSeriesPrefix={null}
          defaultMonth={selectedMonth}
          onSaved={async () => {
            // Re-pull so a re-opened dialog reflects the balances just recorded.
            if (selectedClientId) {
              const { units } = await fetchClientBulkReceiptUnits(selectedClientId);
              setClientReceiptUnits(units);
            }
            // The Ledger tab (BuilderBookingsPage) loaded its own copy of this
            // data on mount and has no other way to learn this dialog — a
            // sibling under the workspace, not a child — just wrote to it.
            window.dispatchEvent(new CustomEvent('builder:data-changed'));
          }}
        />

        <BulkOpeningBalancesDialog
          open={clientOpeningsOpen}
          onOpenChange={setClientOpeningsOpen}
          units={clientOpeningUnits}
          defaultAsAtDate={null}
          onSaved={async () => {
            if (selectedClientId) setClientOpeningUnits(await fetchClientBulkOpeningUnits(selectedClientId));
            window.dispatchEvent(new CustomEvent('builder:data-changed'));
          }}
        />
      </div>
    </BuilderWorkspaceProvider>
  );
};

/** Below 768 px the phone view (phone app, phase 4); the desktop page otherwise. */
const BuilderWorkspacePage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <BuilderHubPhone /> : <BuilderWorkspacePageDesktop />;
};

export default BuilderWorkspacePage;

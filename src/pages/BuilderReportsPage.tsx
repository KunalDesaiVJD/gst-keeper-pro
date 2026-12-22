/**
 * Builder Reports: the builder working papers as an audit file.
 *
 * Every paper is one ReportTable, built once and used twice: the preview on
 * this page renders it, and the Excel / PDF exports lay out the very same
 * object through the firm's Big-4 house style (src/lib/reportExport). So what
 * staff check on screen is exactly what is filed, figure for figure.
 *
 * Four working papers and one client statement, picked from a tab bar. A
 * schedule that reads the same data as a paper is one of its sheets rather
 * than a paper of its own (the project liability is the return filtered to a
 * project, a unit's ledger is the register narrowed to one unit, the FSI and
 * Rule 42 / 43 workings hang off the BU event), and the preview shows every
 * sheet. Each paper carries a W/P reference, its preparer and a sign-off sheet.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { LIVE_TABLES } from '@/lib/live/tables';
import { keepRows, sameValue } from '@/lib/liveForm';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { ContextBar, KpiStrip, TableCard, type KpiItem } from '@/components/page';
import {
  WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TAB, WS_TAB_ACTIVE, WS_TABLE_WRAP, WS_TABS_LIST, WS_TR_TOTAL,
} from '@/components/workspace/theme';
import { B_TABLE, B_TD, B_TD_NUM, B_TH, B_TH_NUM, B_TR, B_TR_HEAD } from '@/components/builder/theme';
import { cn } from '@/lib/utils';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import {
  CalendarCheck, Download, FileText, FolderDown, Layers, Loader2, ScrollText, UserRound, Wallet,
  type LucideIcon,
} from 'lucide-react';
import { formatINR } from '@/utils/builderRates';
import { prettyPeriodLabel } from '@/utils/builderLedger';
import {
  REPORT_DESCRIPTION, REPORT_LABEL, fetchAdvanceRollforward, fetchBuWorking, fetchBuilderClients,
  fetchDrc03Register, fetchFsiWorking, fetchItcReversalEvents, fetchItcReversalReport, fetchPeriodReport,
  fetchPostedBuEvents, fetchProjectUnits, fetchProjects, fetchUnitLedger, fetchUnitRegister,
  type ReportContext, type ReportKind,
} from '@/lib/builderReportData';
import {
  WP_REF, advanceRollforwardTable, completionTable, memberStatementTable, projectLiabilityTable,
  returnWorkpaperTable, unitLedgerTable, unitsTable, withWorkingPaperFrame,
} from '@/utils/builderReportTables';
import type { ReportSheet, ReportTable } from '@/utils/allClientsReports';
import { downloadReportXlsx } from '@/lib/reportExport/excel';
import { downloadReportPdf } from '@/lib/reportExport/pdf';
import { useDevice } from '@/lib/device';
import { BuilderReportsPhone } from '@/components/phone/views/builder/BuilderPhoneReturns';

type Client = { id: string; name: string; gstin: string | null };
type Project = { id: string; name: string; rera_number: string | null };
type BuEvent = { id: string; label: string };
type Unit = { id: string; unit_no: string; unit_type: string };

/** The tabs, in the order a period's work runs. The member statement is the Units tab's client copy. */
const TABS: { kind: ReportKind; icon: LucideIcon }[] = [
  { kind: 'MONTHLY_RETURN', icon: FileText },
  { kind: 'UNITS', icon: Layers },
  { kind: 'ADVANCES', icon: Wallet },
  { kind: 'COMPLETION', icon: CalendarCheck },
];

const PREVIEW_ROWS = 200;

/** The current financial year and the five before it, 'YYYY-YY'. */
const fyOptions = (): string[] => {
  const d = new Date();
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return Array.from({ length: 6 }, (_, i) => {
    const y = start - i;
    return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
  });
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const PLAIN = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
/** Rates, areas, days and counts are not money: no forced paise. */
const NOT_MONEY = /%|rate|carpet|sq m|days|units|documents|count|booked|key/i;
const cellText = (v: string | number, header = ''): string => (
  isNum(v) ? (NOT_MONEY.test(header) ? PLAIN.format(v) : formatINR(v)) : String(v ?? ''));
/** A stat-band figure: money unless it is a whole count or its label says otherwise. */
const kpiText = (label: string, v: string | number): string => (
  isNum(v) ? (NOT_MONEY.test(label) || (Number.isInteger(v) && Math.abs(v) < 10000) ? PLAIN.format(v) : formatINR(v)) : v);

const BuilderReportsPageDesktop: React.FC = () => {
  const { canViewBuilderReports, user } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const { selectedMonth, setSelectedMonth } = useMonth();

  const [clients, setClients] = useState<Client[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [events, setEvents] = useState<BuEvent[]>([]);
  const [deedPostings, setDeedPostings] = useState(0);
  const [units, setUnits] = useState<Unit[]>([]);

  const [tab, setTab] = useState<ReportKind>('MONTHLY_RETURN');
  /** Units with a unit chosen: the working (ledger) or the member's statement. */
  const [statement, setStatement] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [eventId, setEventId] = useState('');
  const [unitId, setUnitId] = useState('');
  const fys = useMemo(fyOptions, []);
  const [fy, setFy] = useState(fys[0]);

  const [table, setTable] = useState<ReportTable | null>(null);
  const [sheet, setSheet] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState<'' | 'pdf' | 'xlsx'>('');

  const kind: ReportKind = tab === 'UNITS' && unitId && statement ? 'MEMBER_STATEMENT' : tab;
  /** Project: needed by Units and Completion, a filter on the monthly return and the advances. */
  const projectNeeded = tab === 'UNITS' || tab === 'COMPLETION';

  useEffect(() => {
    void fetchBuilderClients().then(setClients).catch((e) => toast.error(`Could not load the clients: ${(e as Error).message}`));
  }, []);
  // A builder client added or renamed by someone else.
  useLiveChanges(['clients'], { minGapMs: 15_000 }, async () => {
    const now = await fetchBuilderClients();
    setClients((was) => keepRows(was, now));
  });

  useEffect(() => {
    if (!selectedClientId) { setProjects([]); setProjectId(''); return; }
    let live = true;
    void fetchProjects(selectedClientId).then((p) => {
      if (!live) return;
      setProjects(p);
      setProjectId(p.length === 1 ? p[0].id : '');
    }).catch((e) => { if (live) toast.error(`Could not load the projects: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [selectedClientId]);

  /** The project's BU events and units, as the pickers list them. */
  const readPickers = useCallback(async (id: string) => {
    const [e, u, w] = await Promise.all([fetchPostedBuEvents(id), fetchProjectUnits(id), fetchItcReversalEvents(id)]);
    // Posted BU events, plus any event an ITC reversal working hangs off that is not posted yet.
    const posted = e.map((x) => ({ id: x.id, label: `${x.bu_date}${x.bu_ref_no ? ` · ${x.bu_ref_no}` : ''}` }));
    const seen = new Set(posted.map((x) => x.id));
    const itcOnly = w.filter((x) => !seen.has(x.bu_event_id))
      .map((x) => ({ id: x.bu_event_id, label: `Completion ${x.completion_date} · ITC working only` }));
    return { events: [...posted, ...itcOnly], deedPostings: e.deedPostings, units: u };
  }, []);
  useEffect(() => {
    setEventId(''); setUnitId('');
    if (!projectId) { setEvents([]); setUnits([]); return; }
    let live = true;
    readPickers(projectId).then((r) => { if (live) { setEvents(r.events); setDeedPostings(r.deedPostings); setUnits(r.units); } })
      .catch((e) => { if (live) toast.error(`Could not load the project: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [projectId, readPickers]);

  const client = useMemo(() => clients.find((c) => c.id === selectedClientId), [clients, selectedClientId]);
  const project = useMemo(() => projects.find((p) => p.id === projectId), [projects, projectId]);

  const ctx: ReportContext | null = useMemo(() => (client ? {
    clientName: client.name,
    clientGstin: client.gstin || '',
    projectName: project?.name,
    reraNumber: project?.rera_number || undefined,
    periodMonth: tab === 'MONTHLY_RETURN' ? selectedMonth : undefined,
    financialYear: tab === 'ADVANCES' ? fy : undefined,
    preparedBy: user?.firstName || user?.email || undefined,
  } : null), [client, project, selectedMonth, fy, tab, user]);

  const missing = !client ? 'Choose a builder client'
    : projectNeeded && !projectId ? 'Choose a project'
      : tab === 'COMPLETION' && !eventId ? 'Choose a BU event'
        : tab === 'MONTHLY_RETURN' && !selectedMonth ? 'Choose a period' : '';
  const ready = !missing;

  /** Build the paper — the same object the preview shows and the exports lay out. */
  const build = useCallback(async (): Promise<ReportTable | null> => {
    if (!ready || !ctx || !selectedClientId) return null;
    let t: ReportTable | null = null;
    switch (kind) {
      case 'MONTHLY_RETURN': {
        const r = await fetchPeriodReport({ clientId: selectedClientId, periodMonth: selectedMonth, projectId: projectId || undefined });
        t = projectId ? projectLiabilityTable(ctx, r) : returnWorkpaperTable(ctx, r); break;
      }
      case 'UNITS':
        if (unitId) {
          const r = await fetchUnitLedger(unitId);
          t = r ? unitLedgerTable(ctx, r) : null;
        } else {
          const [reg, drc] = await Promise.all([fetchUnitRegister(selectedClientId, projectId), fetchDrc03Register(projectId)]);
          t = unitsTable(ctx, reg, drc);
        }
        break;
      case 'MEMBER_STATEMENT': {
        const r = await fetchUnitLedger(unitId);
        t = r ? memberStatementTable(ctx, r) : null; break;
      }
      case 'ADVANCES':
        t = advanceRollforwardTable(ctx, await fetchAdvanceRollforward({ clientId: selectedClientId, fy, projectId: projectId || undefined })); break;
      case 'COMPLETION': {
        const [bu, fsi, itc] = await Promise.all([
          fetchBuWorking(eventId), fetchFsiWorking(projectId), fetchItcReversalReport(projectId, eventId),
        ]);
        t = bu ? completionTable(ctx, bu, fsi, itc) : null; break;
      }
    }
    return t ? withWorkingPaperFrame(t, kind, ctx) : null;
  }, [ready, ctx, kind, eventId, unitId, projectId, selectedClientId, selectedMonth, fy]);

  useEffect(() => {
    let live = true;
    if (!ready) { setTable(null); return; }
    setIsLoading(true);
    build()
      .then((t) => { if (live) { setTable(t); setSheet(0); } })
      .catch((e) => { if (live) { toast.error(`Could not build the paper: ${(e as Error).message}`); setTable(null); } })
      .finally(() => { if (live) setIsLoading(false); });
    return () => { live = false; };
  }, [build, ready]);

  // Another person's change: the pickers and the paper follow without a
  // spinner, while the choices and the open sheet stay.
  const buildRef = useRef(build);
  buildRef.current = build;
  useLiveChanges(LIVE_TABLES.builder, { clientId: selectedClientId || undefined, enabled: !!selectedClientId, minGapMs: 10_000 }, async (e) => {
    const [ps, picks, t] = await Promise.all([fetchProjects(selectedClientId), projectId ? readPickers(projectId) : null, build()]);
    if (buildRef.current !== build) return;
    setProjects((was) => keepRows(was, ps));
    if (picks) {
      setEvents((was) => keepRows(was, picks.events));
      setUnits((was) => keepRows(was, picks.units));
      setDeedPostings(picks.deedPostings);
    }
    if (!ready || sameValue(table, t)) return;
    setTable(t);
    noteLiveUpdate(e, 'Paper');
  });

  const exportAs = async (format: 'pdf' | 'xlsx') => {
    if (!table) return;
    setIsExporting(format);
    try {
      await (format === 'pdf' ? downloadReportPdf : downloadReportXlsx)(table);
      toast.success(`${REPORT_LABEL[kind]} exported`);
    } catch (e) {
      toast.error(`Export failed: ${(e as Error).message}`);
    } finally {
      setIsExporting('');
    }
  };

  const monthOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const now = new Date();
    for (let i = -18; i <= 2; i += 1) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const v = `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      out.push({ value: v, label: prettyPeriodLabel(v) });
    }
    return out;
  }, []);

  if (!canViewBuilderReports()) {
    return (
      <Card>
        <CardContent className="px-4 py-8 text-center text-sm text-muted-foreground">
          You do not have permission to view builder reports.
        </CardContent>
      </Card>
    );
  }

  /** The main schedule and every sheet folded into the paper, as the export lays them out (sign-off aside). */
  const views: ReportSheet[] = table ? [
    { name: table.sheetName || 'Report', title: table.title, headers: table.headers, rows: table.rows,
      columnWidths: table.columnWidths, rowKinds: table.rowKinds },
    ...(table.extraSheets || []).filter((x) => x.name !== 'Sign-off'),
  ] : [];
  const view = views[Math.min(sheet, Math.max(views.length - 1, 0))];
  const numericCols = view ? view.headers.map((_, ci) => view.rows.some((r) => isNum(r[ci]))) : [];
  const shownRows = view ? view.rows.slice(0, PREVIEW_ROWS) : [];
  const isTotalRow = (row: (string | number)[], ri: number) =>
    view?.rowKinds?.[ri] === 'total' || String(row[0]).toLowerCase() === 'total';

  const projectOptional = tab === 'MONTHLY_RETURN' || tab === 'ADVANCES';

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Builder Reports"
        subtitle="Audit-style working papers"
        icon={<FolderDown />}
        tabs={(
          <nav aria-label="Working papers" className="max-w-full overflow-x-auto">
            <div className={WS_TABS_LIST} role="tablist">
              {TABS.map(({ kind: k, icon: Icon }) => {
                const on = tab === k;
                return (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setTab(k)}
                    className={cn(WS_TAB, on && WS_TAB_ACTIVE)}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {REPORT_LABEL[k]}
                    <span className={cn('rounded px-1.5 py-0.5 font-mono text-[10px]', on ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>
                      {WP_REF[k]}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      />

      <div className="min-w-0 space-y-3">
        {/* v3: the pickers in one context bar with Excel and Export PDF (the one primary). */}
        <ContextBar
          pickers={(
            <>
              <div className="w-full min-w-0 sm:w-72" aria-label="Builder client">
                <SearchableSelect
                  options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin || undefined }))}
                  value={selectedClientId || ''}
                  onValueChange={setSelectedClientId}
                  placeholder="Search builder client..."
                  searchPlaceholder="Type to search..."
                  emptyText="No builder clients found."
                  className={WS_CONTROL}
                />
              </div>

              <Select
                value={projectId || (projectOptional ? 'ALL' : '')}
                onValueChange={(v) => setProjectId(v === 'ALL' ? '' : v)}
              >
                <SelectTrigger className={cn(WS_CONTROL, 'w-full sm:w-64')} aria-label={`Project${projectOptional ? ' (optional)' : ''}`}>
                  <span className="mr-1 whitespace-nowrap text-muted-foreground">Project{projectOptional ? ' (optional)' : ''}</span>
                  <SelectValue placeholder="Select project" />
                </SelectTrigger>
                <SelectContent>
                  {projectOptional && <SelectItem value="ALL">All projects</SelectItem>}
                  {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>

              {tab === 'MONTHLY_RETURN' && (
                <div className="w-full min-w-0 sm:w-44" aria-label="Period">
                  <SearchableMonthSelect
                    options={monthOptions}
                    value={selectedMonth}
                    onValueChange={setSelectedMonth}
                    placeholder="Select period"
                    className={WS_CONTROL}
                  />
                </div>
              )}

              {tab === 'ADVANCES' && (
                <Select value={fy} onValueChange={setFy}>
                  <SelectTrigger className={cn(WS_CONTROL, 'w-full sm:w-36')} aria-label="Financial year"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {fys.map((f) => <SelectItem key={f} value={f}>FY {f}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}

              {tab === 'COMPLETION' && (
                <EventPicker label="BU event" value={eventId} onChange={setEventId} options={events}
                  empty={projectId ? 'No posted BU events in this project.' : ''} />
              )}

              {tab === 'UNITS' && (
                <div className="w-full min-w-0 sm:w-52" aria-label="Unit (optional)">
                  <SearchableSelect
                    options={[
                      { value: 'ALL', label: 'All units', sublabel: 'register' },
                      ...units.map((u) => ({ value: u.id, label: u.unit_no, sublabel: u.unit_type })),
                    ]}
                    value={unitId || 'ALL'}
                    onValueChange={(v) => setUnitId(v === 'ALL' ? '' : v)}
                    placeholder="All units"
                    searchPlaceholder="Type a unit number..."
                    emptyText="No units."
                    className={WS_CONTROL}
                  />
                </div>
              )}

              {tab === 'UNITS' && unitId && (
                <div className={cn(WS_TABS_LIST, 'flex')} role="tablist" aria-label="Unit paper">
                  {[
                    { on: !statement, label: 'Unit ledger', icon: Layers, set: false },
                    { on: statement, label: 'Member statement (C-1)', icon: UserRound, set: true },
                  ].map((o) => (
                    <button key={o.label} type="button" role="tab" aria-selected={o.on}
                      onClick={() => setStatement(o.set)}
                      className={cn(WS_TAB, 'h-7 px-3 text-xs', o.on && WS_TAB_ACTIVE)}>
                      <o.icon className="h-3.5 w-3.5" />{o.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          chips={tab === 'COMPLETION' && deedPostings > 0 ? (
            <span className="text-[11px] text-muted-foreground">
              {deedPostings} unit{deedPostings === 1 ? '' : 's'} taxed at their own dastavej: see BU Working → Dastavej and each unit's papers.
            </span>
          ) : undefined}
          actions={(
            <>
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => exportAs('xlsx')} disabled={!table || !!isExporting}>
                {isExporting === 'xlsx' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                Excel
              </Button>
              <Button size="sm" className={WS_BTN} onClick={() => exportAs('pdf')} disabled={!table || !!isExporting}>
                {isExporting === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                Export PDF
              </Button>
            </>
          )}
        />

        {!ready && (
          <Card>
            <CardContent className="px-4 py-10 text-center text-sm text-muted-foreground">
              <FolderDown className="mx-auto mb-2 h-6 w-6 opacity-40" />
              {missing} to build this paper.
            </CardContent>
          </Card>
        )}

        {ready && isLoading && (
          <Card>
            <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Building the paper…
            </CardContent>
          </Card>
        )}

        {ready && !isLoading && !table && (
          <Card>
            <CardContent className="px-4 py-8 text-center text-sm text-muted-foreground">
              Nothing found for this selection.
            </CardContent>
          </Card>
        )}

        {ready && !isLoading && table && view && (
          <TableCard
            title={(
              <span className="flex flex-wrap items-center gap-1.5">
                <ScrollText className="h-4 w-4 shrink-0 text-primary" />
                {REPORT_LABEL[kind]}
                <span className="font-mono text-xs font-normal text-muted-foreground">W/P {WP_REF[kind]}</span>
              </span>
            )}
            description={REPORT_DESCRIPTION[kind]}
            footer={(
              <>
                Every figure is read back from what the engines already computed and stored, so a working paper cannot
                disagree with the return it supports. Each export carries every sheet above, its W/P reference, preparer
                and a sign-off sheet for the reviewer and partner.
              </>
            )}
            bodyClassName="space-y-3"
          >
            {/* Identification strip, as the exported paper prints it. */}
            {table.meta && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md border bg-muted/40 px-3 py-1.5 text-xs">
                {table.meta.map((m) => (
                  <span key={m.label}><span className="text-muted-foreground">{m.label}:</span> <span className="font-medium">{m.value}</span></span>
                ))}
              </div>
            )}

            {table.kpis && table.kpis.length > 0 && (
              <KpiStrip
                items={table.kpis.map((k): KpiItem => ({
                  key: k.label,
                  label: k.label,
                  value: kpiText(k.label, k.value),
                  hint: k.note,
                  tone: k.tone === 'bad' ? 'error' : k.tone === 'warn' ? 'warn' : k.tone === 'good' ? 'ok' : 'neutral',
                }))}
              />
            )}

            {/* The sheets of the file, as the Excel copy names them. */}
            {views.length > 1 && (
              <div className="overflow-x-auto">
                <div className={WS_TABS_LIST} role="tablist" aria-label="Sheets">
                  {views.map((v, i) => (
                    <button key={v.name} type="button" role="tab" aria-selected={view === v}
                      onClick={() => setSheet(i)}
                      className={cn(WS_TAB, 'h-7 px-3 text-xs', view === v && WS_TAB_ACTIVE)}>
                      {v.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                {view.title}
                <Badge variant="outline" className="text-[10px] font-medium">Preview</Badge>
                <span className="text-xs font-normal text-muted-foreground">
                  {view.rows.length > PREVIEW_ROWS
                    ? `First ${PREVIEW_ROWS} of ${view.rows.length} rows. The export carries every row and column.`
                    : 'Exactly the figures the export carries. The Excel copy keeps numbers as numbers, so it foots and pivots.'}
                </span>
              </p>
              {shownRows.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">Nothing to report for this selection.</p>
              ) : (
                <Table className={B_TABLE} containerClassName={cn(WS_TABLE_WRAP, 'max-h-[65vh]')}>
                  <TableHeader>
                    <TableRow className={B_TR_HEAD}>
                      {view.headers.map((h, ci) => (
                        <TableHead key={`${h}-${ci}`} className={cn(numericCols[ci] ? B_TH_NUM : B_TH, ci === 0 && 'sticky left-0 z-20 bg-muted')}>{h}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shownRows.map((row, ri) => (
                      <TableRow key={ri} className={cn(B_TR, isTotalRow(row, ri) && WS_TR_TOTAL)}>
                        {row.map((cell, ci) => (
                          <TableCell key={ci} className={cn(numericCols[ci] ? B_TD_NUM : B_TD, view.headers.length > 1 && 'whitespace-nowrap', ci === 0 && view.headers.length > 6 && 'sticky left-0 z-10 bg-card')}>
                            {cellText(cell, view.headers[ci])}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {view.notes && view.notes.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                  {view.notes.map((n) => <li key={n}>{n}</li>)}
                </ul>
              )}
            </div>
          </TableCard>
        )}
      </div>
    </div>
  );
};

const EventPicker: React.FC<{
  label: string; value: string; onChange: (v: string) => void; options: BuEvent[]; empty: string;
}> = ({ label, value, onChange, options, empty }) => (
  <label className="w-64 space-y-0.5">
    <span className={WS_FILTER_LABEL}>{label}</span>
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={WS_CONTROL} aria-label={label}><SelectValue placeholder={`Select ${label.toLowerCase()}`} /></SelectTrigger>
      <SelectContent>
        {options.map((e) => <SelectItem key={e.id} value={e.id}>{e.label}</SelectItem>)}
      </SelectContent>
    </Select>
    {options.length === 0 && empty && <span className="block text-[11px] text-muted-foreground">{empty}</span>}
  </label>
);

/** Below 768 px the phone view (phone app, phase 4); the desktop page otherwise. */
const BuilderReportsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <BuilderReportsPhone /> : <BuilderReportsPageDesktop />;
};

export default BuilderReportsPage;

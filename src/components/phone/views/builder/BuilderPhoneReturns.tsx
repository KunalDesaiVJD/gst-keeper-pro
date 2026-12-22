// Builder on the phone (PBdHub returns card, PBdReports board): the period's
// outward postings as they go into GSTR-1 and GSTR-3B, read only, and the
// builder working papers. Every paper is the desktop's own ReportTable
// (builderReportTables + withWorkingPaperFrame) laid out by the firm's Big-4
// exporters (downloadReportXlsx / downloadReportPdf), so the phone's download
// is the desktop's file. Saving the period into GSTR-1 and the push to the
// portal stay on the desktop.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, TableCard,
} from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import {
  REPORT_DESCRIPTION, REPORT_LABEL, fetchAdvanceRollforward, fetchBuWorking, fetchDrc03Register, fetchFsiWorking,
  fetchItcReversalEvents, fetchItcReversalReport, fetchPeriodReport, fetchPostedBuEvents, fetchProjectUnits, fetchProjects,
  fetchUnitLedger, fetchUnitRegister, type PeriodReport, type ReportContext, type ReportKind,
} from '@/lib/builderReportData';
import { fetchGstr1Status, type Gstr1Status } from '@/lib/builderGstr1Data';
import {
  advanceRollforwardTable, completionTable, memberStatementTable, projectLiabilityTable, returnWorkpaperTable,
  unitLedgerTable, unitsTable, withWorkingPaperFrame,
} from '@/utils/builderReportTables';
import type { ReportTable } from '@/utils/allClientsReports';
import { downloadReportXlsx } from '@/lib/reportExport/excel';
import { downloadReportPdf } from '@/lib/reportExport/pdf';
import { prettyPeriodLabel, type RateBucket } from '@/utils/builderLedger';
import { useLiveChanges } from '@/lib/live/useLive';
import { LIVE_TABLES } from '@/lib/live/tables';
import { keepRows, sameValue } from '@/lib/liveForm';
import { BuilderClientChip, useBuilderClient } from './BuilderPhoneProjects';
import { dayText, inr, PickSheet, ToneBadge } from '../phase4Ui';

/** Twenty-one periods around today, newest first, as MM/YYYY. */
function monthChoices(): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  const now = new Date();
  for (let i = 2; i >= -18; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const v = `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    out.push({ key: v, label: prettyPeriodLabel(v) });
  }
  return out;
}

/** The current financial year and the five before it, 'YYYY-YY'. */
function fyChoices(): string[] {
  const d = new Date();
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return Array.from({ length: 6 }, (_, i) => `${start - i}-${String((start - i + 1) % 100).padStart(2, '0')}`);
}

/** A chip-like row that opens a pick sheet. */
const PickerRow: React.FC<{ label: string; value: string; onClick: () => void; icon?: React.ReactNode }> = ({ label, value, onClick, icon }) => (
  <button type="button" onClick={onClick}
    className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-2 text-left">
    {icon}
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="truncate text-[15px] font-semibold">{value}</span>
    </span>
    <ChevronDown className="h-5 w-5 flex-none text-muted-foreground" aria-hidden />
  </button>
);

/** Excel and PDF of one paper through the Big-4 exporters. */
const ExportButtons: React.FC<{ table: ReportTable | null; label: string }> = ({ table, label }) => {
  const [busy, setBusy] = useState<'' | 'xlsx' | 'pdf'>('');
  const go = async (format: 'xlsx' | 'pdf') => {
    if (!table) return;
    setBusy(format);
    try {
      await (format === 'pdf' ? downloadReportPdf : downloadReportXlsx)(table);
      toast.success(`${label} downloaded`);
    } catch (e) {
      toast.error(`Export failed: ${(e as Error).message}`);
    } finally { setBusy(''); }
  };
  return (
    <div className="flex gap-2.5">
      {(['xlsx', 'pdf'] as const).map((f) => (
        <button key={f} type="button" disabled={!table || !!busy} onClick={() => void go(f)}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-input bg-card text-base font-semibold disabled:opacity-50">
          {busy === f ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            : f === 'xlsx' ? <FileSpreadsheet className="h-4 w-4" aria-hidden /> : <FileText className="h-4 w-4" aria-hidden />}
          {f === 'xlsx' ? 'Excel' : 'PDF'}
        </button>
      ))}
    </div>
  );
};

const bucketWord = (b: RateBucket) => `${b.ratePct}%${b.effectiveRatePct !== b.ratePct ? ` (eff. ${b.effectiveRatePct}%)` : ''}`;

// ── Returns ──────────────────────────────────────────────────────────────
export const BuilderReturnsPhone: React.FC = () => {
  const { clients, client, setClient } = useBuilderClient();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const { user } = useAuth();
  const months = useMemo(monthChoices, []);
  const [pickMonth, setPickMonth] = useState(false);
  const [period, setPeriod] = useState<PeriodReport | null>(null);
  const [gstr1, setGstr1] = useState<Gstr1Status | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setPeriod(null); setGstr1(undefined);
    if (!client || !selectedMonth) return;
    setLoading(true);
    Promise.all([fetchPeriodReport({ clientId: client.id, periodMonth: selectedMonth }), fetchGstr1Status(client.id, selectedMonth)])
      .then(([p, g]) => { if (live) { setPeriod(p); setGstr1(g); } })
      .catch((e) => { if (live) toast.error(`Could not load the period: ${(e as Error).message}`); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [client, selectedMonth]);
  const shownFor = `${client?.id}|${selectedMonth}`;
  const shownRef = useRef(shownFor);
  shownRef.current = shownFor;
  useLiveChanges([...LIVE_TABLES.builder, 'gstr1_data'], { clientId: client?.id, enabled: !!client && !!selectedMonth, minGapMs: 8000 }, async () => {
    if (!client || !selectedMonth) return;
    const [p, g] = await Promise.all([fetchPeriodReport({ clientId: client.id, periodMonth: selectedMonth }), fetchGstr1Status(client.id, selectedMonth, true)]);
    if (shownRef.current !== shownFor) return;
    setPeriod((was) => (sameValue(was, p) ? was : p));
    setGstr1((was) => (sameValue(was, g) && was !== undefined ? was : g));
  });

  const table = useMemo(() => {
    if (!client || !period) return null;
    const ctx: ReportContext = {
      clientName: client.name, clientGstin: client.gstin || '', periodMonth: selectedMonth,
      preparedBy: user?.firstName || user?.email || undefined,
    };
    return withWorkingPaperFrame(returnWorkpaperTable(ctx, period), 'MONTHLY_RETURN', ctx);
  }, [client, period, selectedMonth, user]);

  const s = period?.summary;
  return (
    <PhonePage title="Builder returns" back="/builder">
      <BuilderClientChip clients={clients} client={client} onPick={setClient} />
      <PickerRow label="Period" value={selectedMonth ? prettyPeriodLabel(selectedMonth) : 'Choose a period'} onClick={() => setPickMonth(true)}
        icon={<CalendarDays className="h-5 w-5 flex-none text-primary" aria-hidden />} />
      <PickSheet open={pickMonth} onOpenChange={setPickMonth} title="Period" options={months} value={selectedMonth || null} onPick={setSelectedMonth} />
      {!client ? (
        clients === null ? <SkeletonList rows={3} /> : <EmptyState title="Choose a builder client" />
      ) : loading || !s ? <SkeletonList rows={4} /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Tax, 3.1(a)" value={inr(s.totals.totalTax)} sub={`${period.documents.length} document${period.documents.length === 1 ? '' : 's'}`} />
            <KpiTile label="Taxable value" value={inr(s.totals.taxableValue)} sub={s.totals.landDeduction ? `Land ${inr(s.totals.landDeduction)} off` : undefined} />
          </div>
          {period.fsiTotal > 0 ? <KpiTile label="TDR / FSI reverse charge, 3.1(d)" value={inr(period.fsiTotal)} /> : null}
          {s.outward.length ? (
            <TableCard title="GSTR-3B 3.1(a) by rate" rows={s.outward} rowKey={(b) => `${b.rateCode}|${b.ratePct}`}
              columns={[
                { key: 'r', header: 'Rate', cell: (b) => bucketWord(b) },
                { key: 'v', header: 'Taxable', numeric: true, cell: (b) => inr(b.taxableValue) },
                { key: 't', header: 'CGST + SGST', numeric: true, cell: (b) => inr(b.totalTax) },
                { key: 'n', header: 'Docs', numeric: true, cell: (b) => b.count },
              ]} />
          ) : <EmptyState title="Nothing posted in this period" body="Receipts, invoices and BU postings of the period appear here once entered." />}
          <KeyValueCard title="GSTR-1 tables" rows={[
            { label: 'Table 7, B2CS', value: inr(s.table7.reduce((a, b) => a + b.totalTax, 0)), numeric: true },
            { label: 'Table 11A, advances', value: inr(s.table11A.reduce((a, b) => a + b.totalTax, 0)), numeric: true },
            { label: 'Table 11B, adjusted', value: inr(s.table11B.reduce((a, b) => a + b.totalTax, 0)), numeric: true },
          ]} note="Tax shown; the export carries each rate and document." />
          <ListGroup label="GSTR-1 data for this period">
            {gstr1 ? (
              <ListRow title={gstr1.fromBuilder ? 'Saved from Builder Returns' : 'Uploaded GSTR-1 data'}
                sub={[gstr1.importedAt ? `Saved ${dayText(gstr1.importedAt)}` : null, gstr1.lastPushedAt ? `Pushed ${dayText(gstr1.lastPushedAt)}` : null].filter(Boolean).join(' · ') || undefined}
                trailing={<ToneBadge tone={gstr1.lastPushStatus === 'ok' || gstr1.lastPushedAt ? 'ok' : 'warn'}>{gstr1.lastPushedAt ? 'Pushed' : 'Not pushed'}</ToneBadge>} />
            ) : <ListRow title="Not saved into GSTR-1 yet" sub="Saved from Builder Returns on the desktop" trailing={<ToneBadge tone="muted">None</ToneBadge>} />}
          </ListGroup>
          <DeskOnlyNote kind="push" />
          <ListGroup label={`Working paper · ${REPORT_LABEL.MONTHLY_RETURN}`}>
            <div className="p-3"><ExportButtons table={table} label={REPORT_LABEL.MONTHLY_RETURN} /></div>
          </ListGroup>
        </>
      )}
    </PhonePage>
  );
};

// ── Reports ──────────────────────────────────────────────────────────────
type Paper = 'MONTHLY_RETURN' | 'UNITS' | 'ADVANCES' | 'COMPLETION';
type Pick = '' | 'month' | 'project' | 'unit' | 'event' | 'fy';
const PREVIEW_ROWS = 50;

export const BuilderReportsPhone: React.FC = () => {
  const { canViewBuilderReports, user } = useAuth();
  const { clients, client, setClient } = useBuilderClient();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const months = useMemo(monthChoices, []);
  const fys = useMemo(fyChoices, []);
  const [paper, setPaper] = useState<Paper>('MONTHLY_RETURN');
  const [statement, setStatement] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string; rera_number: string | null }[]>([]);
  const [projectId, setProjectId] = useState('');
  const [events, setEvents] = useState<{ id: string; label: string }[]>([]);
  const [units, setUnits] = useState<{ id: string; unit_no: string; unit_type: string }[]>([]);
  const [eventId, setEventId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [fy, setFy] = useState(fys[0]);
  const [pick, setPick] = useState<Pick>('');
  const [table, setTable] = useState<ReportTable | null>(null);
  const [loading, setLoading] = useState(false);

  const kind: ReportKind = paper === 'UNITS' && unitId && statement ? 'MEMBER_STATEMENT' : paper;
  const projectNeeded = paper === 'UNITS' || paper === 'COMPLETION';

  useEffect(() => {
    if (!client) { setProjects([]); setProjectId(''); return; }
    let live = true;
    void fetchProjects(client.id).then((p) => { if (live) { setProjects(p); setProjectId(p.length === 1 ? p[0].id : ''); } })
      .catch((e) => { if (live) toast.error(`Could not load projects: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [client]);

  /** The project's BU events and units, as the pickers list them. */
  const readPickers = useCallback(async (id: string) => {
    const [e, u, w] = await Promise.all([fetchPostedBuEvents(id), fetchProjectUnits(id), fetchItcReversalEvents(id)]);
    const posted = e.map((x) => ({ id: x.id, label: `${x.bu_date}${x.bu_ref_no ? ` · ${x.bu_ref_no}` : ''}` }));
    const seen = new Set(posted.map((x) => x.id));
    const itcOnly = w.filter((x) => !seen.has(x.bu_event_id))
      .map((x) => ({ id: x.bu_event_id, label: `Completion ${x.completion_date} · ITC working only` }));
    return { events: [...posted, ...itcOnly], units: u };
  }, []);
  useEffect(() => {
    setEventId(''); setUnitId('');
    if (!projectId) { setEvents([]); setUnits([]); return; }
    let live = true;
    readPickers(projectId).then((r) => { if (live) { setEvents(r.events); setUnits(r.units); } })
      .catch((e) => { if (live) toast.error(`Could not load the project: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [projectId, readPickers]);

  const project = projects.find((p) => p.id === projectId);
  const ctx: ReportContext | null = useMemo(() => (client ? {
    clientName: client.name,
    clientGstin: client.gstin || '',
    projectName: project?.name,
    reraNumber: project?.rera_number || undefined,
    periodMonth: paper === 'MONTHLY_RETURN' ? selectedMonth : undefined,
    financialYear: paper === 'ADVANCES' ? fy : undefined,
    preparedBy: user?.firstName || user?.email || undefined,
  } : null), [client, project, selectedMonth, fy, paper, user]);

  const missing = !client ? 'Choose a builder client'
    : projectNeeded && !projectId ? 'Choose a project'
      : paper === 'COMPLETION' && !eventId ? 'Choose a BU event'
        : paper === 'MONTHLY_RETURN' && !selectedMonth ? 'Choose a period' : '';

  /** The same build as the desktop's Builder Reports. */
  const build = useCallback(async (): Promise<ReportTable | null> => {
    if (missing || !ctx || !client) return null;
    let t: ReportTable | null = null;
    switch (kind) {
      case 'MONTHLY_RETURN': {
        const r = await fetchPeriodReport({ clientId: client.id, periodMonth: selectedMonth, projectId: projectId || undefined });
        t = projectId ? projectLiabilityTable(ctx, r) : returnWorkpaperTable(ctx, r); break;
      }
      case 'UNITS':
        if (unitId) {
          const r = await fetchUnitLedger(unitId);
          t = r ? unitLedgerTable(ctx, r) : null;
        } else {
          const [reg, drc] = await Promise.all([fetchUnitRegister(client.id, projectId), fetchDrc03Register(projectId)]);
          t = unitsTable(ctx, reg, drc);
        }
        break;
      case 'MEMBER_STATEMENT': {
        const r = await fetchUnitLedger(unitId);
        t = r ? memberStatementTable(ctx, r) : null; break;
      }
      case 'ADVANCES':
        t = advanceRollforwardTable(ctx, await fetchAdvanceRollforward({ clientId: client.id, fy, projectId: projectId || undefined })); break;
      case 'COMPLETION': {
        const [bu, fsi, itc] = await Promise.all([fetchBuWorking(eventId), fetchFsiWorking(projectId), fetchItcReversalReport(projectId, eventId)]);
        t = bu ? completionTable(ctx, bu, fsi, itc) : null; break;
      }
      default: break;
    }
    return t ? withWorkingPaperFrame(t, kind, ctx) : null;
  }, [missing, ctx, client, kind, selectedMonth, projectId, unitId, fy, eventId]);

  useEffect(() => {
    let live = true;
    setTable(null);
    if (missing) return;
    setLoading(true);
    build()
      .then((t) => { if (live) setTable(t); })
      .catch((e) => { if (live) toast.error(`Could not build the paper: ${(e as Error).message}`); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [build, missing]);

  // Another person's change: the pickers and the paper follow without a
  // spinner, while what is chosen stays.
  const buildRef = useRef(build);
  buildRef.current = build;
  useLiveChanges(LIVE_TABLES.builder, { clientId: client?.id, enabled: !!client, minGapMs: 10_000 }, async () => {
    if (!client) return;
    const [ps, picks, t] = await Promise.all([fetchProjects(client.id), projectId ? readPickers(projectId) : null, build()]);
    if (buildRef.current !== build) return;
    setProjects((was) => keepRows(was, ps));
    if (picks) { setEvents((was) => keepRows(was, picks.events)); setUnits((was) => keepRows(was, picks.units)); }
    if (!missing) setTable((was) => (sameValue(was, t) ? was : t));
  });

  if (!canViewBuilderReports()) {
    return (
      <PhonePage title="Builder reports" back="/builder">
        <EmptyState title="No access" body="Your role does not include builder reports." />
      </PhonePage>
    );
  }

  const unit = units.find((u) => u.id === unitId);
  const event = events.find((e) => e.id === eventId);
  const previewCols = table ? table.headers.slice(0, 4).map((h, i) => ({ h, i })) : [];
  const previewRows = table ? table.rows.slice(0, PREVIEW_ROWS) : [];
  const cell = (v: string | number | undefined) => (typeof v === 'number' ? inr(v, true) : String(v ?? ''));

  return (
    <PhonePage title="Builder reports" back="/builder">
      <BuilderClientChip clients={clients} client={client} onPick={setClient} />
      <Segmented label="Paper" value={paper} onChange={(k) => { setPaper(k as Paper); setStatement(false); }} options={[
        { key: 'MONTHLY_RETURN', label: 'Return' },
        { key: 'UNITS', label: 'Units' },
        { key: 'ADVANCES', label: 'Advances' },
        { key: 'COMPLETION', label: 'BU' },
      ]} />
      <p className="px-1 text-[13px] text-muted-foreground">{REPORT_DESCRIPTION[kind]}</p>
      {client ? (
        <div className="flex flex-col gap-2">
          {paper === 'MONTHLY_RETURN' ? <PickerRow label="Period" value={selectedMonth ? prettyPeriodLabel(selectedMonth) : 'Choose'} onClick={() => setPick('month')} /> : null}
          {paper === 'ADVANCES' ? <PickerRow label="Financial year" value={fy} onClick={() => setPick('fy')} /> : null}
          <PickerRow label={projectNeeded ? 'Project' : 'Project (optional)'} value={project?.name ?? (projectNeeded ? 'Choose a project' : 'All projects')} onClick={() => setPick('project')} />
          {paper === 'UNITS' && projectId ? <PickerRow label="Unit (optional)" value={unit ? `${unit.unit_no} · ${unit.unit_type}` : 'Every unit'} onClick={() => setPick('unit')} /> : null}
          {paper === 'UNITS' && unitId ? (
            <Segmented label="Unit paper" value={statement ? 's' : 'w'} onChange={(k) => setStatement(k === 's')} options={[
              { key: 'w', label: 'Working' }, { key: 's', label: "Member's statement" },
            ]} />
          ) : null}
          {paper === 'COMPLETION' && projectId ? <PickerRow label="BU event" value={event?.label ?? (events.length ? 'Choose a BU event' : 'No posted BU event')} onClick={() => setPick('event')} /> : null}
        </div>
      ) : null}

      <PickSheet open={pick === 'month'} onOpenChange={(o) => { if (!o) setPick(''); }} title="Period" options={months} value={selectedMonth || null} onPick={setSelectedMonth} />
      <PickSheet open={pick === 'fy'} onOpenChange={(o) => { if (!o) setPick(''); }} title="Financial year" options={fys.map((f) => ({ key: f, label: f }))} value={fy} onPick={setFy} />
      <PickSheet open={pick === 'project'} onOpenChange={(o) => { if (!o) setPick(''); }} title="Project" value={projectId || '__all'}
        options={[...(projectNeeded ? [] : [{ key: '__all', label: 'All projects' }]), ...projects.map((p) => ({ key: p.id, label: p.name, sub: p.rera_number ?? undefined }))]}
        onPick={(k) => setProjectId(k === '__all' ? '' : k)} />
      <PickSheet open={pick === 'unit'} onOpenChange={(o) => { if (!o) setPick(''); }} title="Unit" searchable value={unitId || '__all'}
        options={[{ key: '__all', label: 'Every unit' }, ...units.map((u) => ({ key: u.id, label: u.unit_no, sub: u.unit_type }))]}
        onPick={(k) => { setUnitId(k === '__all' ? '' : k); if (k === '__all') setStatement(false); }} />
      <PickSheet open={pick === 'event'} onOpenChange={(o) => { if (!o) setPick(''); }} title="BU event" value={eventId || null}
        options={events.map((e) => ({ key: e.id, label: e.label }))} onPick={setEventId} />

      {missing ? (
        clients === null ? <SkeletonList rows={3} /> : <EmptyState title={missing} />
      ) : loading ? <SkeletonList rows={4} /> : table ? (
        <>
          {table.kpis?.length ? (
            <div className="grid grid-cols-2 gap-2.5">
              {table.kpis.slice(0, 4).map((k) => (
                <KpiTile key={k.label} label={k.label} value={typeof k.value === 'number' ? inr(k.value) : String(k.value)} />
              ))}
            </div>
          ) : null}
          {previewCols.length ? (
            <TableCard title={table.title} rows={previewRows} rowKey={(_, i) => String(i)}
              columns={previewCols.map(({ h, i }) => ({
                key: String(i), header: h, numeric: previewRows.some((r) => typeof r[i] === 'number'), cell: (r: (string | number)[]) => cell(r[i]),
              }))}
              footer={<span className="text-xs text-muted-foreground">
                {table.rows.length > PREVIEW_ROWS ? `First ${PREVIEW_ROWS} of ${table.rows.length} rows, first columns. ` : 'First columns. '}
                The download carries every row, column and sheet with its W/P reference and sign-off.
              </span>} />
          ) : null}
          <ExportButtons table={table} label={REPORT_LABEL[kind]} />
        </>
      ) : <EmptyState title="Nothing to show" body="This paper has no rows for the choice made." />}
    </PhonePage>
  );
};

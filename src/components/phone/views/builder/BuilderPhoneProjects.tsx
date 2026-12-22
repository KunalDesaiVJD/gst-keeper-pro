// Builder on the phone (PBdHub board): the workspace for a builder client, its
// projects with the 15% RREP test (testRrep, the desktop's own), one project
// with its units, and the client's setup as read. Units are added, edited and
// imported in bulk on the desktop; on the phone they are looked up.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building, CalendarCheck, ChevronDown, FileSpreadsheet, FolderDown, Landmark, Layers, Settings2, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import {
  ChipRow, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList, TableCard,
} from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { LIVE_TABLES } from '@/lib/live/tables';
import { keepRows, sameValue } from '@/lib/liveForm';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { fetchBuilderClients, fetchPeriodReport, type PeriodReport } from '@/lib/builderReportData';
import {
  DELAY_INTEREST_LABEL, EXCESS_TAX_LABEL, EXTRA_WORK_LABEL, FSI_TREATMENT_LABEL, fetchBuilderSettings, type BuilderClientSettings,
} from '@/lib/builderSettings';
import { prettyPeriodLabel } from '@/utils/builderLedger';
import { formatPct, formatSqM, testRrep } from '@/utils/builderRates';
import { loadPhoneProject, loadPhoneProjects, loadPhoneUnits, type PhoneProject, type PhoneUnit } from './builderPhoneData';
import { dayText, inr, PickSheet, SearchField, ToneBadge, type Tone } from '../phase4Ui';

type BClient = { id: string; name: string; gstin: string | null };

/** The builder clients, and the one chosen (the app-wide selected client). */
export function useBuilderClient(): { clients: BClient[] | null; client: BClient | null; setClient: (id: string) => void } {
  const { selectedClientId, setSelectedClientId } = useClient();
  const [clients, setClients] = useState<BClient[] | null>(null);
  useEffect(() => { void fetchBuilderClients().then(setClients).catch(() => setClients([])); }, []);
  // A builder client added or renamed by someone else.
  useLiveChanges(['clients'], { minGapMs: 15_000 }, async () => {
    const now = await fetchBuilderClients();
    setClients((was) => keepRows(was, now));
  });
  const client = clients?.find((c) => c.id === selectedClientId) ?? null;
  return { clients, client, setClient: setSelectedClientId };
}

/** The chosen builder client as a chip; tapping it opens the list. */
export const BuilderClientChip: React.FC<{ clients: BClient[] | null; client: BClient | null; onPick: (id: string) => void }> = ({ clients, client, onPick }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Change the builder client"
        className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-2 text-left">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-muted-foreground">Builder client</span>
          <span className="truncate text-[15px] font-semibold">{client?.name ?? 'Choose a builder client'}</span>
        </span>
        <ChevronDown className="h-5 w-5 flex-none text-muted-foreground" aria-hidden />
      </button>
      <PickSheet open={open} onOpenChange={setOpen} title="Builder client" searchable value={client?.id ?? null}
        options={(clients ?? []).map((c) => ({ key: c.id, label: c.name, sub: c.gstin ?? undefined }))} onPick={onPick} />
    </>
  );
};

const rrepOf = (p: PhoneProject) => testRrep(p.residential_sqm, p.commercial_sqm);
const classWord = (p: PhoneProject): { word: string; tone: Tone } => {
  const r = rrepOf(p);
  return r.isIndeterminate ? { word: 'No area yet', tone: 'muted' } : r.isRrep ? { word: 'RREP', tone: 'ok' } : { word: 'REP other', tone: 'warn' };
};

function useProjects(clientId: string | null) {
  const [projects, setProjects] = useState<PhoneProject[] | null>(null);
  const idRef = useRef(clientId);
  idRef.current = clientId;
  useEffect(() => {
    if (!clientId) { setProjects([]); return; }
    setProjects(null);
    const current = () => idRef.current === clientId;
    loadPhoneProjects(clientId).then((p) => { if (current()) setProjects(p); })
      .catch((e) => { if (current()) { toast.error(`Could not load projects: ${(e as Error).message}`); setProjects([]); } });
  }, [clientId]);
  useLiveChanges(['builder_projects', 'builder_units'], { clientId: clientId ?? undefined, enabled: !!clientId, minGapMs: 4000 }, async () => {
    if (!clientId) return;
    const now = await loadPhoneProjects(clientId);
    if (idRef.current === clientId) setProjects((was) => keepRows(was, now));
  });
  return projects;
}

const ProjectRows: React.FC<{ projects: PhoneProject[] }> = ({ projects }) => (
  <>
    {projects.map((p) => {
      const c = classWord(p);
      return (
        <ListRow key={p.id} to={`/builder-projects/${p.id}`} leading={<Building className="h-5 w-5 text-primary" aria-hidden />}
          title={p.name} sub={[p.city, `${p.unit_count} unit${p.unit_count === 1 ? '' : 's'}`, p.status !== 'Active' ? p.status : null].filter(Boolean).join(' · ')}
          trailing={<ToneBadge tone={c.tone}>{c.word}</ToneBadge>} />
      );
    })}
  </>
);

// ── /builder ─────────────────────────────────────────────────────────────
export const BuilderHubPhone: React.FC = () => {
  const { clients, client, setClient } = useBuilderClient();
  const { selectedMonth } = useMonth();
  const projects = useProjects(client?.id ?? null);
  const [period, setPeriod] = useState<PeriodReport | null>(null);
  useEffect(() => {
    setPeriod(null);
    if (!client || !selectedMonth) return;
    let live = true;
    fetchPeriodReport({ clientId: client.id, periodMonth: selectedMonth }).then((r) => { if (live) setPeriod(r); }).catch(() => { if (live) setPeriod(null); });
    return () => { live = false; };
  }, [client, selectedMonth]);
  const shownFor = `${client?.id}|${selectedMonth}`;
  const shownRef = useRef(shownFor);
  shownRef.current = shownFor;
  useLiveChanges(LIVE_TABLES.builder, { clientId: client?.id, enabled: !!client && !!selectedMonth, minGapMs: 8000 }, async () => {
    if (!client || !selectedMonth) return;
    const now = await fetchPeriodReport({ clientId: client.id, periodMonth: selectedMonth });
    if (shownRef.current === shownFor) setPeriod((was) => (sameValue(was, now) ? was : now));
  });
  const tiles = [
    { to: '/builder-projects', label: 'Projects', sub: 'Units, bookings, BU events, FSI', icon: <Layers className="h-5 w-5 text-primary" aria-hidden /> },
    { to: '/builder-returns', label: 'Returns', sub: 'This period into GSTR-1 and 3B', icon: <FileSpreadsheet className="h-5 w-5 text-primary" aria-hidden /> },
    { to: '/builder-reports', label: 'Reports', sub: 'Working papers, Excel and PDF', icon: <FolderDown className="h-5 w-5 text-primary" aria-hidden /> },
    { to: '/builder-setup', label: 'Client setup', sub: 'Charges, rates and positions elected', icon: <Settings2 className="h-5 w-5 text-primary" aria-hidden /> },
  ];
  return (
    <PhonePage title="Builder" subtitle={selectedMonth ? `${prettyPeriodLabel(selectedMonth)} · all projects` : undefined}>
      <BuilderClientChip clients={clients} client={client} onPick={setClient} />
      {!client ? (
        clients === null ? <SkeletonList rows={3} /> : <EmptyState icon={<Building className="h-6 w-6" />} title="Choose a builder client" body="Clients set up as Builder (Edit Client → Regular → Builder) are listed." />
      ) : (
        <>
          <KpiTile label="Tax into GSTR-3B 3.1(a)" value={period ? inr(period.summary.totals.totalTax) : '…'}
            sub={period ? `${period.documents.length} document${period.documents.length === 1 ? '' : 's'} · taxable ${inr(period.summary.totals.taxableValue)}` : undefined} />
          {period && period.fsiTotal > 0 ? <KpiTile label="TDR / FSI reverse charge, 3.1(d)" value={inr(period.fsiTotal)} /> : null}
          <ListGroup label="Workspace">
            {tiles.map((t) => <ListRow key={t.to} to={t.to} leading={t.icon} title={t.label} sub={t.sub} />)}
          </ListGroup>
          <ListGroup label={`Projects${projects ? ` · ${projects.length}` : ''}`}>
            {projects === null ? <SkeletonList rows={2} className="border-0" /> : projects.length ? <ProjectRows projects={projects} />
              : <ListRow title="No projects yet" sub="Projects are set up on the desktop" />}
          </ListGroup>
          <p className="px-1 text-xs text-muted-foreground">Receipts and opening balances across every project, units in bulk and the ITC reversal working are entered on the desktop.</p>
        </>
      )}
    </PhonePage>
  );
};

// ── /builder-projects ────────────────────────────────────────────────────
type ClassChip = 'all' | 'rrep' | 'rep' | 'none';

export const BuilderProjectsPhone: React.FC = () => {
  const { clients, client, setClient } = useBuilderClient();
  const projects = useProjects(client?.id ?? null);
  const [chip, setChip] = useState<ClassChip>('all');
  const [q, setQ] = useState('');
  const kindOf = (p: PhoneProject): ClassChip => { const r = rrepOf(p); return r.isIndeterminate ? 'none' : r.isRrep ? 'rrep' : 'rep'; };
  const list = projects ?? [];
  const needle = q.trim().toLowerCase();
  const shown = list.filter((p) => (chip === 'all' || kindOf(p) === chip) && (!needle || `${p.name} ${p.rera_number ?? ''}`.toLowerCase().includes(needle)));
  return (
    <PhonePage title="Projects" back="/builder">
      <BuilderClientChip clients={clients} client={client} onPick={setClient} />
      {client ? (
        <>
          <SearchField value={q} onChange={setQ} placeholder="Project or RERA no." />
          <ChipRow label="Classification" value={chip} onChange={(k) => setChip(k as ClassChip)} chips={[
            { key: 'all', label: 'All', count: list.length },
            { key: 'rrep', label: 'RREP', count: list.filter((p) => kindOf(p) === 'rrep').length },
            { key: 'rep', label: 'REP other', count: list.filter((p) => kindOf(p) === 'rep').length },
            { key: 'none', label: 'Not classified', count: list.filter((p) => kindOf(p) === 'none').length },
          ]} />
          {projects === null ? <SkeletonList rows={4} /> : shown.length ? <ListGroup><ProjectRows projects={shown} /></ListGroup>
            : <EmptyState title="No project here" body="New projects are set up on the desktop." />}
          <p className="px-1 text-xs text-muted-foreground">A project is an RREP while commercial carpet stays at or under 15% of the total.</p>
        </>
      ) : null}
    </PhonePage>
  );
};

// ── /builder-projects/:projectId ─────────────────────────────────────────
export function useProject(projectId: string | undefined) {
  const [project, setProject] = useState<PhoneProject | null | undefined>(undefined);
  const [units, setUnits] = useState<PhoneUnit[] | null>(null);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  /** quiet: another person's change; a failed read is thrown so it is tried again. */
  const reload = useCallback(async (quiet = false) => {
    if (!projectId) return;
    try {
      const [p, u] = await Promise.all([loadPhoneProject(projectId), loadPhoneUnits(projectId)]);
      if (idRef.current !== projectId) return;
      setProject((was) => (sameValue(was, p) && was !== undefined ? was : p));
      setUnits((was) => keepRows(was, u));
    } catch (e) {
      if (quiet) throw e;
      if (idRef.current !== projectId) return;
      toast.error(`Could not load the project: ${(e as Error).message}`);
      setProject(null); setUnits([]);
    }
  }, [projectId]);
  useEffect(() => { void reload(); }, [reload]);
  useLiveChanges([
    'builder_projects', 'builder_units', 'builder_bookings', 'builder_receipts', 'builder_invoices', 'builder_opening_balances',
    'builder_credit_notes', 'builder_cancellations', 'builder_bounce_reversals',
  ], { enabled: !!projectId, minGapMs: 4000 }, () => reload(true));
  return { project, units, reload };
}

const STATUS_TONE: Record<string, Tone> = { Available: 'muted', Booked: 'info', Cancelled: 'bad', Converted: 'warn', Closed: 'ok' };

export const BuilderProjectPhone: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { project, units } = useProject(projectId);
  const [chip, setChip] = useState('all');
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    (units ?? []).forEach((u) => { m[u.status] = (m[u.status] ?? 0) + 1; });
    return m;
  }, [units]);
  if (project === undefined) return <PhonePage title="Project" back="/builder-projects"><SkeletonList rows={5} /></PhonePage>;
  if (project === null) return <PhonePage title="Project" back="/builder-projects"><EmptyState title="Project not found" /></PhonePage>;
  const r = rrepOf(project);
  const c = classWord(project);
  const list = (units ?? []).filter((u) => chip === 'all' || u.status === chip);
  const totals = (units ?? []).reduce((a, u) => ({ agreed: a.agreed + u.base_consideration, received: a.received + u.received, open: a.open + u.openAdvance }), { agreed: 0, received: 0, open: 0 });
  const base = `/builder-projects/${projectId}`;
  return (
    <PhonePage title={project.name} back="/builder-projects">
      <div className="flex flex-wrap items-center gap-2">
        <ToneBadge tone={c.tone}>{c.word}</ToneBadge>
        <span className="text-[13px] text-muted-foreground">{project.is_metro ? 'Metro, 60 sq m' : 'Non-metro, 90 sq m'}{project.rera_number ? ` · ${project.rera_number}` : ''}</span>
      </div>
      <KeyValueCard rows={[
        { label: 'Units', value: (units ?? []).length, numeric: true },
        { label: 'Base consideration', value: inr(totals.agreed), numeric: true },
        { label: 'Received to date', value: inr(totals.received), numeric: true },
        { label: 'Open advance, 11A', value: inr(totals.open), numeric: true },
        { label: 'Commercial share', value: r.isIndeterminate ? 'No area yet' : formatPct(r.commercialShare), numeric: true },
        { label: 'Carpet, residential / commercial', value: `${formatSqM(r.residentialSqM)} / ${formatSqM(r.commercialSqM)}`, numeric: true },
      ]} />
      <ListGroup label="Work on this project">
        <ListRow to={`${base}/bookings`} leading={<Wallet className="h-5 w-5 text-primary" aria-hidden />} title="Bookings & receipts" sub="What each unit has paid and what is open" />
        <ListRow to={`${base}/bu-events`} leading={<CalendarCheck className="h-5 w-5 text-primary" aria-hidden />} title="BU events" sub="The differential and agreement value confirmations" />
        <ListRow to={`${base}/adjustments`} leading={<Layers className="h-5 w-5 text-primary" aria-hidden />} title="Adjustments" sub="Re-rating, bounces, credit notes, cancellations" />
        <ListRow to={`${base}/fsi`} leading={<Landmark className="h-5 w-5 text-primary" aria-hidden />} title="TDR / FSI" sub="Reverse charge, 3.1(d), and the client's consent" />
      </ListGroup>
      <ChipRow label="Unit status" value={chip} onChange={setChip}
        chips={[{ key: 'all', label: 'All', count: (units ?? []).length }, ...Object.keys(counts).map((k) => ({ key: k, label: k, count: counts[k] }))]} />
      {units === null ? <SkeletonList rows={4} /> : list.length ? (
        <TableCard title="Units" rowKey={(u) => u.id} rows={list}
          columns={[
            { key: 'no', header: 'Unit', cell: (u) => u.unit_no },
            { key: 'st', header: 'Status', cell: (u) => <ToneBadge tone={STATUS_TONE[u.status] ?? 'muted'}>{u.status}</ToneBadge> },
            { key: 'type', header: 'Type', cell: (u) => u.unit_type },
            { key: 'rec', header: 'Received', numeric: true, cell: (u) => inr(u.received) },
            { key: 'tax', header: 'Value taxed', numeric: true, cell: (u) => inr(u.valueTaxed) },
            { key: 'adv', header: 'Open adv.', numeric: true, cell: (u) => inr(u.openAdvance) },
            { key: 'dv', header: 'Dastavej', cell: (u) => dayText(u.dastavej_date) || '' },
          ]}
          footer="Scroll sideways for value taxed, the open advance and the dastavej. Units are added and edited on the desktop." />
      ) : <EmptyState title="No unit yet" body="Units are added on the desktop (one by one or from the template)." />}
    </PhonePage>
  );
};

// ── /builder-setup ───────────────────────────────────────────────────────
export const BuilderSetupPhone: React.FC = () => {
  const { clients, client, setClient } = useBuilderClient();
  const navigate = useNavigate();
  const { canManageBuilderProjects } = useAuth();
  const [s, setS] = useState<BuilderClientSettings | null>(null);
  useEffect(() => {
    setS(null);
    if (!client) return;
    let live = true;
    void fetchBuilderSettings(client.id).then((r) => { if (live) setS(r); }).catch(() => { if (live) setS(null); });
    return () => { live = false; };
  }, [client]);
  const clientRef = useRef(client?.id);
  clientRef.current = client?.id;
  useLiveChanges(['builder_client_settings'], { clientId: client?.id, enabled: !!client }, async () => {
    if (!client) return;
    const now = await fetchBuilderSettings(client.id, true);
    if (clientRef.current === client.id) setS((was) => (sameValue(was, now) ? was : now));
  });
  return (
    <PhonePage title="Client setup" back="/builder">
      <BuilderClientChip clients={clients} client={client} onPick={setClient} />
      {client && !s ? <SkeletonList rows={4} /> : null}
      {s ? (
        <>
          <KeyValueCard title="Positions elected" rows={[
            { label: 'Raises milestone invoices', value: s.raises_invoices ? 'Yes' : 'No' },
            { label: 'New projects', value: s.default_is_metro ? 'Metro' : 'Non-metro' },
            { label: 'Extra work', value: EXTRA_WORK_LABEL[s.extra_work_rate] },
            { label: 'Delay interest', value: DELAY_INTEREST_LABEL[s.delay_interest_basis] },
            { label: 'Excess tax', value: EXCESS_TAX_LABEL[s.excess_tax_treatment] },
            { label: 'TDR / FSI', value: FSI_TREATMENT_LABEL[s.default_fsi_treatment] },
          ]} />
          <KeyValueCard title="Client's confirmation of the setup" rows={[
            { label: 'Sent', value: dayText(s.confirmation_sent_at) || 'Not sent' },
            { label: 'Received', value: dayText(s.confirmation_received_at) || 'Not yet' },
          ]} />
          <p className="px-1 text-xs text-muted-foreground">{canManageBuilderProjects() ? 'The setup is changed on the desktop: it re-rates units and must be confirmed by the client.' : 'Read only.'}</p>
          <button type="button" className="text-left text-sm font-medium text-primary" onClick={() => navigate('/builder-projects')}>See the projects</button>
        </>
      ) : null}
    </PhonePage>
  );
};

// Reports Hub on the phone. Pick a report (search, chips by category), choose
// the client and the period, View builds the very table the desktop previews
// (ReportsPage's own handlePreview, buildForPeriods), shown as its KPIs and a
// read-only TableCard; Excel and PDF are the same Big4 working papers
// (renderReportToExcel / renderReportToPdf through the page). A report's Pull
// never starts on a phone: the standard desk-only note stands in its place.
import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, FileText, Eye } from 'lucide-react';
import {
  ActionBar, ChipRow, DeskOnlyNote, EmptyState, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList, TableCard,
} from '@/components/phone';
import { REPORT_CATEGORY_LABELS, REPORT_CATEGORY_ORDER, type ReportDefinition } from '@/lib/reportRegistry';
import type { ReportTable } from '@/utils/allClientsReports';
import { DataChangedLine, type DataChanged } from '@/components/reports/DataChangedLine';
import { VendorRiskPhoneList } from '@/components/reports/VendorRiskPhoneList';
import { Hint, IconTile, SearchField } from './parts';

const ROW_CAP = 200;

const cellText = (v: unknown): string =>
  typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : v == null ? '' : String(v);

export interface ReportsPhoneProps {
  reports: ReportDefinition[];
  openKey: string | null;
  onOpen: (key: string | null) => void;
  clients: { id: string; name: string; gstin: string }[];
  clientId: string | null;
  onClient: (id: string) => void;
  months: { value: string; label: string }[];
  periods: string[];
  onPeriods: (p: string[]) => void;
  onView: (r: ReportDefinition) => void;
  table: ReportTable | null;
  tableKey: string | null;
  loading: boolean;
  error: string | null;
  exportBusy: 'xlsx' | 'pdf' | null;
  onExport: (format: 'xlsx' | 'pdf') => void;
  /** The report built again from the same data (an answer recorded on a vendor). */
  onTable: (t: ReportTable) => void;
  /** Someone changed the data after the report was built: a line with Refresh. */
  changed: DataChanged | null;
  onRefresh: () => void;
  refreshing: boolean;
}

export const ReportsPhone: React.FC<ReportsPhoneProps> = (p) => {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('all');
  const open = p.openKey ? p.reports.find((r) => r.key === p.openKey) ?? null : null;
  const cats = useMemo(() => REPORT_CATEGORY_ORDER.filter((c) => p.reports.some((r) => r.category === c)), [p.reports]);

  if (open) {
    const Icon = open.icon;
    const needsClient = open.needs === 'client' || open.needs === 'client+month';
    const needsMonth = open.needs === 'month' || open.needs === 'client+month';
    const built = p.tableKey === open.key ? p.table : null;
    const dataRows = built ? built.rows.filter((_, i) => !built.rowKinds || (built.rowKinds[i] ?? 'data') !== 'blank') : [];
    const cols = built ? built.headers.slice(0, 4).map((h, i) => ({
      key: String(i), header: h, numeric: dataRows.some((r) => typeof r[i] === 'number'),
      cell: (r: (string | number)[]) => <span className={i === 0 ? 'block max-w-[11rem] truncate' : undefined}>{cellText(r[i])}</span>,
    })) : [];
    const ready = (!needsClient || !!p.clientId) && (!needsMonth || p.periods.length > 0);
    return (
      <PhonePage title={open.title} back
        actionBar={built ? (
          <ActionBar
            secondary={{ label: 'PDF', icon: <FileText className="h-5 w-5" aria-hidden />, onClick: () => p.onExport('pdf'), busy: p.exportBusy === 'pdf' }}
            primary={{ label: 'Excel', icon: <FileSpreadsheet className="h-5 w-5" aria-hidden />, onClick: () => p.onExport('xlsx'), busy: p.exportBusy === 'xlsx' }} />
        ) : (
          <ActionBar primary={{ label: 'View report', icon: <Eye className="h-5 w-5" aria-hidden />, onClick: () => p.onView(open), disabled: !ready, busy: p.loading }} />
        )}>
        <ListGroup>
          <ListRow leading={<IconTile><Icon /></IconTile>} title={REPORT_CATEGORY_LABELS[open.category]} sub={open.description} />
        </ListGroup>
        {needsClient || needsMonth ? (
          <section className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card px-4 py-4">
            {needsClient ? (
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">Client
                <select value={p.clientId ?? ''} onChange={(e) => p.onClient(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
                  <option value="">Choose a client</option>
                  {p.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            ) : null}
            {needsMonth ? (
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">Period
                <select value={p.periods[0] ?? ''} onChange={(e) => p.onPeriods(e.target.value ? [e.target.value] : [])} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
                  <option value="">Choose a period</option>
                  {p.months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
                {p.periods.length > 1 ? <span className="text-xs font-normal text-muted-foreground">{p.periods.length} periods chosen on the desktop; choosing here keeps one.</span> : null}
              </label>
            ) : null}
          </section>
        ) : null}
        {open.pull ? <DeskOnlyNote kind="pull" fact={built?.pulls?.length ? 'What is held is listed in every export.' : undefined} /> : null}
        {p.loading ? <SkeletonList rows={5} /> : p.error && p.tableKey === open.key ? (
          <Hint className="text-destructive">{p.error}</Hint>
        ) : built ? (
          <>
            <DataChangedLine changed={p.changed} onRefresh={p.onRefresh} refreshing={p.refreshing} />
            {built.kpis?.length ? (
              <div className="grid grid-cols-2 gap-2.5">
                {built.kpis.slice(0, 6).map((k) => <KpiTile key={k.label} label={k.label} value={cellText(k.value)} sub={k.note} />)}
              </div>
            ) : null}
            {open.viewKind === 'vendor-risk' ? <VendorRiskPhoneList table={built} onTable={p.onTable} /> : null}
            {dataRows.length === 0 ? <EmptyState title="Nothing in this report" body="No rows for the client and period chosen." /> : (
              <TableCard title={built.title} columns={cols} rows={dataRows.slice(0, ROW_CAP)} rowKey={(_, i) => String(i)}
                footer={`${Math.min(dataRows.length, ROW_CAP)} of ${dataRows.length} rows · ${built.headers.length} columns in the Excel and PDF`} />
            )}
            <button type="button" onClick={() => p.onView(open)} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold">Build again</button>
          </>
        ) : <Hint>View builds the report from what GST Keeper holds now.</Hint>}
      </PhonePage>
    );
  }

  const n = q.trim().toLowerCase();
  const shown = p.reports.filter((r) => (cat === 'all' || r.category === cat)
    && (!n || r.title.toLowerCase().includes(n) || r.description.toLowerCase().includes(n)));
  return (
    <PhonePage title="Reports" subtitle={`${p.reports.length} reports`}>
      <SearchField value={q} onChange={setQ} placeholder="Find a report" />
      <ChipRow label="Category" value={cat} onChange={setCat}
        chips={[{ key: 'all', label: 'All', count: p.reports.length }, ...cats.map((c) => ({ key: c, label: REPORT_CATEGORY_LABELS[c].replace(/ Reports$/, ''), count: p.reports.filter((r) => r.category === c).length }))]} />
      {shown.length === 0 ? <EmptyState title="No report matches" /> : (cat === 'all' ? cats : [cat]).map((c) => {
        const rows = shown.filter((r) => r.category === c);
        if (!rows.length) return null;
        return (
          <ListGroup key={c} label={REPORT_CATEGORY_LABELS[c as keyof typeof REPORT_CATEGORY_LABELS]}>
            {rows.map((r) => {
              const Icon = r.icon;
              return <ListRow key={r.key} onClick={() => p.onOpen(r.key)} leading={<IconTile><Icon /></IconTile>} title={r.title} sub={r.description} />;
            })}
          </ListGroup>
        );
      })}
    </PhonePage>
  );
};

export default ReportsPhone;

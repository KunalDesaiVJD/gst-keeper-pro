import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import * as XLSX from 'xlsx';
import { History, FileSpreadsheet, RefreshCw, X, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InfoBanner, TableCard } from '@/components/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { Badge } from '@/components/gstr9/badge';
import { PageHeader } from '@/components/layout/PageHeader';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import { useLiveChanges } from '@/lib/live/useLive';
import { LIVE_TABLES, type LiveTable } from '@/lib/live/tables';
import ChangeHistoryPhone from '@/pages/phone/admin/ChangeHistoryPhone';
import {
  WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import {
  DEFAULT_DAYS, HISTORY_PAGES, allowanceIdsOf, clientLabel, describeChange, exportRows, filtersFromSearch, filtersToSearch, formatStamp,
  historyClients, loadAllChangeHistory, loadAllowances, loadChangeHistory, loadDeletedClients, monthLabel, pageOfTable, sourceLabel,
  tableLabel, whoLabel, whoNote, withDefaultRange,
  type AllowanceSource, type DeletedClientSource, type HistoryCursor, type HistoryFilters, type HistoryRow, type HistorySource,
} from '@/lib/changeHistory';

const ALL = '__all__';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LINES_SHOWN = 6;
const EXPORT_LIMIT = 5000;

/** The last 36 months and the next two, newest first. */
function monthOptions() {
  const now = new Date();
  const out: { value: string; label: string }[] = [{ value: ALL, label: 'Any month' }];
  for (let i = 2; i >= -36; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    out.push({ value: `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}` });
  }
  return out;
}

/** Financial years from 2017-18 to this one, newest first. */
function fyOptions() {
  const now = new Date();
  const last = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const out: string[] = [];
  for (let y = last; y >= 2017; y--) out.push(`${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  return out;
}

/**
 * Rows saved together (v3, presentation only): consecutive loaded rows of the
 * same request, row, action, client and period show as one row of the table.
 * Nothing is read differently; the rows are the ones already loaded.
 */
function groupSavedTogether(rows: HistoryRow[]): HistoryRow[][] {
  const out: HistoryRow[][] = [];
  const same = (a: HistoryRow, b: HistoryRow) =>
    !!a.request_id && a.request_id === b.request_id && a.table_name === b.table_name && a.row_id === b.row_id
    && a.row_label === b.row_label && a.op === b.op && a.client_id === b.client_id && a.period_month === b.period_month
    && a.financial_year === b.financial_year && a.actor_id === b.actor_id && a.actor_name === b.actor_name;
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && same(last[0], r)) last.push(r); else out.push([r]);
  }
  return out;
}

const OP_BADGE: Record<string, 'success' | 'info' | 'destructive' | 'outline'> = {
  INSERT: 'success', UPDATE: 'info', DELETE: 'destructive', TRUNCATE: 'destructive',
};

const source = supabase as unknown as HistorySource;
const allowanceSource = supabase as unknown as AllowanceSource;
const deletedSource = supabase as unknown as DeletedClientSource;

/** The tables this page shows that announce their changes. */
const HISTORY_TABLES: readonly LiveTable[] = (Object.values(LIVE_TABLES).flat() as LiveTable[]).filter((t) => pageOfTable(t));

const ChangeHistoryPage: React.FC = () => {
  const { canViewChangeHistory, canExportData } = useAuth();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromSearch(params), [params]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [exporting, setExporting] = useState(false);
  const allowed = canViewChangeHistory();
  const { isPhoneLayout } = useDevice();

  const setFilters = (patch: Partial<HistoryFilters>) => {
    const next = { ...filters, ...patch };
    setParams(filtersToSearch(next), { replace: true });
  };

  const clientsQ = useQuery({
    queryKey: ['change-history-clients'],
    enabled: allowed,
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, name, gstin').order('name');
      if (error) throw error;
      return data ?? [];
    },
  });
  // Clients deleted since the log began: named as their delete kept them.
  const deletedQ = useQuery({
    queryKey: ['change-history-deleted-clients'],
    enabled: allowed,
    queryFn: () => loadDeletedClients(deletedSource),
  });
  const staffQ = useQuery({
    queryKey: ['change-history-staff'],
    enabled: allowed,
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('user_id, first_name').order('first_name');
      if (error) throw error;
      return data ?? [];
    },
  });
  // What this browser's own changes are recorded as (the header reaches the database).
  const whoamiQ = useQuery({
    queryKey: ['change-history-whoami'],
    enabled: allowed,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('gst_change_log_whoami');
      if (error) throw error;
      return data as { actor_id: string | null; actor_name: string | null; source: string } | null;
    },
  });

  const names = useMemo(() => Object.fromEntries((staffQ.data ?? []).map((p) => [p.user_id, p.first_name])), [staffQ.data]);
  const clients = useMemo(() => historyClients(clientsQ.data ?? [], deletedQ.data ?? []), [clientsQ.data, deletedQ.data]);
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const clientName = useMemo(() => (id: string | null) => clientLabel(id ? clientById.get(id) : undefined, id), [clientById]);
  const clientGstin = useMemo(() => (id: string | null) => (id ? clientById.get(id)?.gstin ?? '' : ''), [clientById]);
  // Nothing narrowing the history (no client, month, year or dates): the last 30 days.
  const effective = useMemo(() => withDefaultRange(filters), [filters]);
  const { defaulted, ...queryFilters } = effective;

  const historyQ = useInfiniteQuery({
    queryKey: ['change-history', queryFilters],
    enabled: allowed,
    initialPageParam: null as HistoryCursor | null,
    queryFn: ({ pageParam }) => loadChangeHistory(source, queryFilters, pageParam),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  // Live while only the newest page is shown. With older pages loaded the list
  // stays as it is being read, and a line offers the new changes instead.
  const qc = useQueryClient();
  const historyKey = ['change-history', queryFilters];
  const keyText = JSON.stringify(queryFilters);
  const [newer, setNewer] = useState<string | null>(null);
  const hasNewer = newer === keyText;
  const onFirstPage = (historyQ.data?.pages.length ?? 0) <= 1;
  const liveTables = useMemo(
    () => (filters.page ? HISTORY_TABLES.filter((t) => pageOfTable(t)?.key === filters.page) : HISTORY_TABLES), [filters.page]);
  const readNewest = async () => {
    const r = await historyQ.refetch();
    if (r.error) throw r.error;
    setNewer(null);
  };
  useLiveChanges(liveTables, { enabled: allowed && !!historyQ.data, clientId: queryFilters.clientId ?? undefined, own: true, minGapMs: 10000 }, async () => {
    if (onFirstPage) await readNewest(); else setNewer(keyText);
  });
  const showNewer = () => {
    qc.setQueryData(historyKey, (d: typeof historyQ.data) => (d ? { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) } : d));
    void readNewest().catch((e) => toast.error('The new changes could not be read: ' + (e instanceof Error ? e.message : String(e))));
  };
  const rows: HistoryRow[] = useMemo(() => (historyQ.data?.pages ?? []).flatMap((p) => p.rows), [historyQ.data]);
  const groups = useMemo(() => groupSavedTogether(rows), [rows]);
  // The allowances these rows were entered under, for the "manual (allowed by X: reason)" badge.
  const allowanceIds = useMemo(() => allowanceIdsOf(rows), [rows]);
  const allowancesQ = useQuery({
    queryKey: ['change-history-allowances', allowanceIds],
    enabled: allowed && allowanceIds.length > 0,
    queryFn: () => loadAllowances(allowanceSource, allowanceIds),
  });
  const allowances = allowancesQ.data ?? {};

  useEffect(() => { setExpanded({}); }, [params]);

  const handleExport = async () => {
    setExporting(true);
    try {
      // Pages of 500, each starting below the last row read, so a busy month is never cut at the API's 1,000-row reply.
      const { rows: all, capped } = await loadAllChangeHistory(source, queryFilters, EXPORT_LIMIT);
      if (!all.length) { toast.info('Nothing to export for these filters.'); return; }
      const exportAllowances = await loadAllowances(allowanceSource, allowanceIdsOf(all));
      const sheetRows = exportRows(all, { clientName, clientGstin, names, allowances: exportAllowances });
      const ws = XLSX.utils.json_to_sheet(sheetRows);
      ws['!cols'] = [18, 22, 22, 26, 17, 10, 18, 22, 26, 14, 30, 24, 24, 30, 24].map((wch) => ({ wch }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Change history');
      const about = [
        ['Change history', ''],
        ['Exported on', formatStamp(new Date().toISOString())],
        ['Client', queryFilters.clientId ? clientName(queryFilters.clientId) : 'All clients'],
        ['Month', queryFilters.month ? monthLabel(queryFilters.month) : queryFilters.financialYear ? `FY ${queryFilters.financialYear}` : 'Any'],
        ['Page', HISTORY_PAGES.find((p) => p.key === queryFilters.page)?.label ?? 'All pages'],
        ['Person', queryFilters.actorId ? names[queryFilters.actorId] ?? queryFilters.actorId : 'Anyone'],
        ['From', queryFilters.from ?? ''],
        ['To', queryFilters.to ?? ''],
        ['Changes', all.length.toLocaleString('en-IN')],
        ['Complete', capped ? `No. Only the newest ${EXPORT_LIMIT.toLocaleString('en-IN')} changes are in this file. Narrow the filters for the rest.` : 'Yes'],
      ];
      const aboutWs = XLSX.utils.aoa_to_sheet(about);
      aboutWs['!cols'] = [{ wch: 14 }, { wch: 80 }];
      XLSX.utils.book_append_sheet(wb, aboutWs, 'About');
      const parts = ['Change history', queryFilters.clientId ? clientName(queryFilters.clientId) : '', queryFilters.month ? monthLabel(queryFilters.month) : queryFilters.financialYear ?? '']
        .filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g, '-');
      XLSX.writeFile(wb, `${parts}.xlsx`);
      if (capped) toast.info(`Only the newest ${EXPORT_LIMIT.toLocaleString('en-IN')} changes were exported. Narrow the filters for the rest.`);
    } catch (e) {
      toast.error('Export failed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExporting(false);
    }
  };

  if (isPhoneLayout) {
    return (
      <ChangeHistoryPhone
        allowed={allowed} rows={rows} loading={historyQ.isLoading}
        error={historyQ.isError ? (historyQ.error instanceof Error ? historyQ.error.message : String(historyQ.error)) : null}
        hasNext={!!historyQ.hasNextPage} fetchingNext={historyQ.isFetchingNextPage} onNext={() => void historyQ.fetchNextPage()}
        view={(r) => describeChange(r, names, allowances)}
        clientName={clientName} clients={clients} staff={staffQ.data ?? []}
        months={monthOptions().filter((m) => m.value !== ALL)}
        filters={filters} onFilters={setFilters} onClear={() => setParams(new URLSearchParams(), { replace: true })}
        hasNewer={hasNewer} onShowNewer={showNewer}
        defaulted={!!defaulted} canExport={canExportData()} exporting={exporting} onExport={() => void handleExport()}
      />
    );
  }

  if (!allowed) {
    return (
      <div className={WS_PAGE}>
        <PageHeader compact title="Change history" icon={<History />} />
        <Card><CardContent className="p-4 text-sm text-muted-foreground">
          Change history is open to the GST Manager and the Firm Admin, and to staff whose position includes Change history.
        </CardContent></Card>
      </div>
    );
  }

  const hasFilters = Object.values(filters).some(Boolean);
  const whoami = whoamiQ.data;

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Change history"
        subtitle="Who changed what, and when"
        icon={<History />}
        actions={
          <>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => historyQ.refetch()} disabled={historyQ.isFetching}>
              <RefreshCw className={cn('h-3.5 w-3.5', historyQ.isFetching && 'animate-spin')} />
              Refresh
            </Button>
            <Button
              size="sm"
              className={WS_BTN}
              onClick={handleExport}
              disabled={!canExportData() || exporting}
              title={canExportData() ? undefined : 'Needs the Export data permission. Ask a GST Manager to add it to your position.'}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {exporting ? 'Exporting...' : 'Export Excel'}
            </Button>
          </>
        }
      />

      {/* v3: the two caption lines as one notice. */}
      {(whoami || defaulted) && (
        <InfoBanner tone={whoami && !whoami.actor_id ? 'warn' : 'info'}>
          {whoami && (whoami.actor_id
            ? <>Your changes are recorded as <b className="font-semibold">{whoami.actor_name ?? whoami.actor_id.slice(0, 8)}</b>, from the {sourceLabel(whoami.source).toLowerCase()}.</>
            : <>Your changes reach the database without your name. Sign out and in again.</>)}
          {whoami && defaulted && ' '}
          {defaulted && <>Showing the last {DEFAULT_DAYS} days; pick a client, a month or dates to see more.</>}
        </InfoBanner>
      )}

      {historyQ.isError && (
        <InfoBanner tone="error" lead="Not loaded.">
          The change history could not be loaded: {historyQ.error instanceof Error ? historyQ.error.message : String(historyQ.error)}
        </InfoBanner>
      )}

      {hasNewer && (
        <InfoBanner tone="info">
          New changes were made since this list was read.{' '}
          <button type="button" className="font-semibold text-primary hover:underline" onClick={showNewer}>Show them</button>
        </InfoBanner>
      )}

      {/* v3: the filter card is the table card's header. */}
      <TableCard
        bodyClassName="px-0 pb-0"
        tabs={
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-full min-w-0 space-y-0.5 sm:w-60">
              <span className={WS_FILTER_LABEL}>Client</span>
              <SearchableSelect
                options={[{ value: ALL, label: 'All clients' }, ...clients.map((c) => ({ value: c.id, label: clientLabel(c, c.id), sublabel: c.gstin ?? undefined }))]}
                value={filters.clientId ?? ALL}
                onValueChange={(v) => setFilters({ clientId: v === ALL ? null : v })}
                placeholder="All clients"
                searchPlaceholder="Type to search clients..."
                emptyText="No clients found."
                className={WS_CONTROL}
              />
            </label>
            <label className="w-36 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Month</span>
              <SearchableMonthSelect
                options={monthOptions()}
                value={filters.month ?? ALL}
                onValueChange={(v) => setFilters({ month: v === ALL ? null : v, financialYear: null })}
                placeholder="Any month"
                className={WS_CONTROL}
              />
            </label>
            <label className="w-32 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Financial year</span>
              <Select value={filters.financialYear ?? ALL} onValueChange={(v) => setFilters({ financialYear: v === ALL ? null : v, month: null })}>
                <SelectTrigger className={WS_CONTROL}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Any year</SelectItem>
                  {fyOptions().map((fy) => <SelectItem key={fy} value={fy}>{fy}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="w-44 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Page</span>
              <Select value={filters.page ?? ALL} onValueChange={(v) => setFilters({ page: v === ALL ? null : (v as HistoryFilters['page']), table: null })}>
                <SelectTrigger className={WS_CONTROL}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All pages</SelectItem>
                  {HISTORY_PAGES.map((p) => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="w-36 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Person</span>
              <Select value={filters.actorId ?? ALL} onValueChange={(v) => setFilters({ actorId: v === ALL ? null : v })}>
                <SelectTrigger className={WS_CONTROL}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Anyone</SelectItem>
                  {(staffQ.data ?? []).map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.first_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <div className="min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Dates</span>
              <div className="flex items-center gap-1">
                <Input type="date" aria-label="From" className={cn(WS_CONTROL, 'w-36')} value={filters.from ?? (defaulted ? queryFilters.from ?? '' : '')} onChange={(e) => setFilters({ from: e.target.value || null })} />
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="date" aria-label="To" className={cn(WS_CONTROL, 'w-36')} value={filters.to ?? ''} onChange={(e) => setFilters({ to: e.target.value || null })} />
              </div>
            </div>
            {hasFilters && (
              <Button variant="ghost" size="sm" className={WS_BTN} onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                <X className="h-3.5 w-3.5" />
                Clear filters
              </Button>
            )}
          </div>
        }
        actions={rows.length > 0 ? (
          <span className="self-end pb-2 text-xs text-muted-foreground">
            {rows.length.toLocaleString('en-IN')} change{rows.length === 1 ? '' : 's'} shown{historyQ.hasNextPage ? ', more below' : ''} · newest first
          </span>
        ) : undefined}
        footer={
          <div className="flex flex-wrap items-center gap-2">
            <span>Changes saved together show as one row. The record cannot be edited or deleted.</span>
            <span className="flex-1" />
            {historyQ.hasNextPage && (
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => historyQ.fetchNextPage()} disabled={historyQ.isFetchingNextPage}>
                {historyQ.isFetchingNextPage ? 'Loading...' : 'Load older changes'}
              </Button>
            )}
          </div>
        }
      >
      <div className={cn(WS_TABLE_WRAP, 'max-h-[72vh] rounded-none border-x-0 border-b-0')}>
        <table className={cn(WS_TABLE, 'min-w-[960px] [&_tr>*:last-child]:border-r-0')}>
          <thead>
            <tr>
              <th className={WS_TH}>When</th>
              <th className={WS_TH}>Who</th>
              <th className={WS_TH}>Client</th>
              <th className={WS_TH}>Period</th>
              <th className={WS_TH}>Page</th>
              <th className={WS_TH}>Action</th>
              <th className={cn(WS_TH, 'min-w-[22rem]')}>What changed</th>
            </tr>
          </thead>
          <tbody>
            {historyQ.isLoading && (
              <tr><td colSpan={7} className={cn(WS_TD, 'text-center text-muted-foreground')}>Loading...</td></tr>
            )}
            {!historyQ.isLoading && rows.length === 0 && (
              <TableEmptyState colSpan={7} icon={<History className="h-5 w-5" />} title="No changes recorded"
                description={hasFilters ? 'Nothing matches these filters.' : 'Changes appear here as soon as anyone saves.'} />
            )}
            {groups.map((group) => {
              const r = group[0];
              const views = group.map((g) => describeChange(g, names, allowances));
              const view = views[0];
              const allLines = views.flatMap((v, gi) => v.lines.map((l) => ({ ...l, k: `${gi}:${l.field}` })));
              const notes = [...new Set(views.map((v) => v.note).filter((n): n is string => !!n))];
              const badges = [...new Set(views.map((v) => v.badge).filter((b): b is string => !!b))];
              const open = !!expanded[r.key];
              const lines = open ? allLines : allLines.slice(0, LINES_SHOWN);
              const note = whoNote(r);
              const pageLabel = pageOfTable(r.table_name)?.label ?? tableLabel(r.table_name);
              const sub = [tableLabel(r.table_name) !== pageLabel ? tableLabel(r.table_name) : null, r.row_label].filter(Boolean).join(' · ');
              const [day, ...time] = formatStamp(r.at).split(', ');
              return (
                <tr key={r.key} className={cn(WS_TR, 'align-top')}>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                    <div>{day}</div>
                    {time.length > 0 && <div className="text-[11px] text-muted-foreground">{time.join(', ')}</div>}
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>
                    <div className="font-medium">{whoLabel(r)}</div>
                    {note && <div className="text-[11px] text-muted-foreground">{note}</div>}
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>
                    <div className="font-medium">{clientName(r.client_id)}</div>
                    {r.client_id && clientById.get(r.client_id)?.deleted && clientGstin(r.client_id) && (
                      <div className="font-mono text-[11px] text-muted-foreground">{clientGstin(r.client_id)}</div>
                    )}
                  </td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                    {r.period_month ? monthLabel(r.period_month) : r.financial_year ? `FY ${r.financial_year}` : ''}
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>
                    <div className="font-medium">{pageLabel}</div>
                    {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
                  </td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                    <Badge variant={OP_BADGE[r.op] ?? 'outline'} className="whitespace-nowrap text-[11px] font-medium">{view.action}</Badge>
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>
                    <ul className="space-y-0.5">
                      {lines.map((l) => (
                        <li key={l.k} className="flex flex-wrap items-baseline gap-x-1.5">
                          <span className="text-muted-foreground">{l.label}</span>
                          {r.op === 'UPDATE'
                            ? <>
                                <span className="text-muted-foreground line-through decoration-muted-foreground/60">{l.old}</span>
                                <ArrowRight className="h-3 w-3 shrink-0 self-center text-muted-foreground" aria-label="to" />
                                <span className="font-medium">{l.new}</span>
                              </>
                            : <span className={r.op === 'DELETE' ? 'text-muted-foreground line-through decoration-muted-foreground/60' : 'font-medium'}>{l.old || l.new}</span>}
                        </li>
                      ))}
                    </ul>
                    {allLines.length > LINES_SHOWN && (
                      <button type="button" className="mt-0.5 text-[11px] text-primary hover:underline"
                        onClick={() => setExpanded((e) => ({ ...e, [r.key]: !open }))}>
                        {open ? 'Show fewer' : `Show all ${allLines.length}`}
                      </button>
                    )}
                    {badges.map((b) => <Badge key={b} variant="warning" className="mt-1 whitespace-normal text-[11px] font-normal">{b}</Badge>)}
                    {notes.map((n) => <p key={n} className="mt-0.5 text-[11px] text-muted-foreground">{n}</p>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </TableCard>
    </div>
  );
};

export default ChangeHistoryPage;

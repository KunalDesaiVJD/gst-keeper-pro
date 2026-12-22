// Notices & Litigation · All notices (roadmap Phase 2; audit U-20..U-34).
// Every dashboard number opens this list with the same filter, and the URL
// carries every filter, so the two always agree and a link reproduces the
// view. The database filters, sorts and pages (lib/noticeQueries), so it stays
// quick at 5,000 notices. A row opens the notice workspace (/notices/:id);
// old ?noticeId= links (e-mails, the bell) go there too. Opened from the
// command centre the list carries dash=1 (the dashboard's notice types only,
// shown as a removable chip); every row shows its type's reply need.
// v3 (19 Dec 2026, board NtAll): Add notice is the one primary, Export beside
// it; five Show tiles filter the list; search and filters sit on the table
// card's header, the pages at its foot.
import React, { useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoBanner, TableCard } from '@/components/page';
import { KpiRow, type KpiRowItem } from '@/components/notices/v3/A/KpiRow';
import { useNoticeShowCounts, type ShowTile } from '@/components/notices/v3/A/useNoticeShowCounts';
import { WS_BTN } from '@/components/workspace/theme';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { NoticeFilterBar } from '@/components/notices/NoticeFilterBar';
import { NoticeTable } from '@/components/notices/NoticeTable';
import { Pager } from '@/components/notices/Pager';
import { AddNoticeDialog } from '@/components/notices/AddNoticeDialog';
import {
  defaultSort, fetchNoticePage, fetchNoticeRows, fetchNoticeSelectable, fetchNoticeSum, filterDef, listSearch, parseListParams, PAGE_SIZE,
  type NoticeListParams, type SortKey, SORTS,
} from '@/lib/noticeQueries';
import { stageLabel } from '@/lib/noticeStages';
import { closeReasonText, fmtDate, fmtFy, noticeTitle } from '@/lib/noticeFormat';
import { responseNeedDef } from '@/lib/noticeTypes';
import { disputeYearText, loadNoticeDisputeYears } from '@/lib/noticeDisputeYears';
import { useDevice } from '@/lib/device';
import { AllNoticesPhone } from '@/pages/phone/notices/NoticesListPhone';

const AllClientsNoticesDesktop: React.FC = () => {
  const { isStaffRole, user, canEditNoticeStatus, canExportData } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const params = useMemo(() => parseListParams(sp), [sp]);
  const meId = user?.id ?? null;
  const [exporting, setExporting] = useState(false);

  const list = useQuery({
    queryKey: ['notice-list', listSearch(params), meId],
    queryFn: () => fetchNoticePage(params, meId),
    placeholderData: (prev) => prev,
  });
  const exposureTotal = useQuery({
    queryKey: ['notice-list-sum', listSearch(params), meId],
    enabled: params.filter === 'exposure',
    queryFn: () => fetchNoticeSum(params, meId, 'exposure_amount'),
  });
  const showCounts = useNoticeShowCounts(params, meId);
  const client = useQuery({
    queryKey: ['client-name', params.client],
    enabled: !!params.client,
    queryFn: async () => (await supabase.from('clients').select('name, gstin').eq('id', params.client as string).maybeSingle()).data,
  });

  const legacyNotice = sp.get('noticeId');
  if (legacyNotice) return <Navigate to={`/notices/${legacyNotice}`} replace />;
  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;

  const update = (patch: Partial<NoticeListParams>) => {
    const next = { ...params, ...patch };
    setSp(new URLSearchParams(listSearch(next).slice(1)), { replace: false });
  };
  const sortKey: SortKey = params.sort ?? defaultSort(params.filter);
  const sortDir: 'asc' | 'desc' = params.dir ?? (SORTS[sortKey].ascending ? 'asc' : 'desc');
  const onSort = (k: SortKey) => {
    if (k === sortKey) update({ sort: k, dir: sortDir === 'asc' ? 'desc' : 'asc', page: 1 });
    else update({ sort: k, dir: undefined, page: 1 });
  };
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notice-list'] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-plan-top'] });
  };

  const exportXlsx = async () => {
    setExporting(true);
    try {
      const rows = await fetchNoticeRows(params, meId);
      const years = await loadNoticeDisputeYears(rows.map((r) => r.id as string)).catch(() => new Map());
      const data = rows.map((r) => ({
        Client: r.client_name, GSTIN: r.client_gstin, Notice: noticeTitle(r, { fy: false }), Form: r.form_code ?? '', Reference: r.reference_number ?? '',
        'Dispute year': disputeYearText(years.get(r.id as string)),
        Case: r.case_id ?? '', Issued: fmtDate(r.issue_date), 'Due': fmtDate(r.effective_due), 'Due basis': r.due_basis ?? '',
        'Days to due': r.is_open && !r.is_replied ? r.days_to_due ?? '' : '', 'Reply need': responseNeedDef(r.response_need).label,
        Stage: stageLabel(r.stage), Owner: r.assign_to ?? '',
        Priority: r.effective_priority ?? '', 'Demand (₹)': r.amount_of_demand ?? '', 'Exposure (₹)': r.exposure_amount ?? '',
        'Replied on': fmtDate(r.reply_date), 'Order on': fmtDate(r.order_date), Category: r.category ?? '', 'FY on the notice': fmtFy(r.financial_year),
        'Close reason': closeReasonText(r.close_reason), Description: r.description ?? '',
      }));
      const XLSX = await import('xlsx');
      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Notices');
      XLSX.writeFile(wb, `Notices — ${filterDef(params.filter).title}${client.data?.name ? ` — ${client.data.name}` : ''}.xlsx`);
      toast.success(`Exported ${rows.length} notice${rows.length === 1 ? '' : 's'}`);
    } catch (e) {
      toast.error(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setExporting(false); }
  };

  const total = list.data?.total ?? 0;
  const heading = `${filterDef(params.filter).title}${client.data?.name ? ` · ${client.data.name}` : ''}`;
  const sc = showCounts.data;
  const tile = (key: ShowTile, label: string, hint: string, tone?: KpiRowItem['tone']): KpiRowItem => ({
    key, label, hint, value: (sc?.[key] ?? 0).toLocaleString('en-IN'), loading: !sc && !showCounts.isLoadingError,
    tone: tone && (sc?.[key] ?? 0) > 0 ? tone : 'neutral',
    active: params.filter === key,
    // Picking the tile in force again shows every notice (Open) or goes back to Open.
    onSelect: () => update({ filter: params.filter === key ? (key === 'open' ? 'all' : 'open') : key, page: 1 }),
  });
  const tiles: KpiRowItem[] = [
    tile('open', 'Open notices', 'Not yet closed'),
    tile('overdue', 'Overdue', 'Reply date passed', 'error'),
    tile('due7', 'Due in 7 days', 'Not yet replied', 'warn'),
    tile('unassigned', 'Unassigned', 'No owner yet'),
    tile('exposure', 'With demand', 'Each dispute counted once'),
  ];

  return (
    <NoticesShell
      section="All notices"
      master
      actions={<>
        {canExportData() && (
          <Button size="sm" variant="outline" className={WS_BTN} onClick={exportXlsx} disabled={exporting || !total}>
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />} Export to Excel
          </Button>
        )}
        {canEditNoticeStatus() && <AddNoticeDialog onSuccess={refresh} primary />}
      </>}
    >
      <KpiRow items={tiles} label="Show" />
      <TableCard
        tabs={<NoticeFilterBar master params={params} onChange={update} clientName={client.data?.name ?? null} />}
        description={
          <span className="flex flex-wrap items-baseline gap-x-2" aria-live="polite">
            <span>{heading} · <span className="font-semibold tabular-nums text-foreground">{list.isLoading ? '…' : total.toLocaleString('en-IN')}</span></span>
            {params.client && (
              <span className="text-xs">
                <Link to={`/notices-company/${params.client}`} className="text-primary hover:underline">Client profile</Link>
                {' · '}<Link to={`/refunds-all?client=${params.client}`} className="text-primary hover:underline">Refunds</Link>
                {' · '}<Link to={`/drc03-all?client=${params.client}`} className="text-primary hover:underline">DRC-03</Link>
              </span>
            )}
          </span>
        }
        actions={<Button size="icon" variant="outline" className="h-8 w-8" onClick={() => list.refetch()} aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>}
        banner={params.filter === 'exposure' && total > 0 ? (
          <InfoBanner lead="Each open dispute is counted once:" action={<Link to="/litigation">See Matters</Link>}>
            its latest notice carries the demand. The dashboard's exposure also adds open matters' outstanding.
          </InfoBanner>
        ) : undefined}
        footer={total > PAGE_SIZE ? <Pager page={params.page} pageSize={PAGE_SIZE} total={total} onPage={(p) => update({ page: p })} /> : undefined}
      >
        {list.isLoadingError ? (
          <InfoBanner tone="warn" lead="Couldn't load the notices:"
            action={<Button variant="link" className="h-auto p-0 text-sm" onClick={() => list.refetch()}>Retry</Button>}>
            {list.error instanceof Error ? list.error.message : String(list.error)}
          </InfoBanner>
        ) : list.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : total === 0 ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            No notices match. {params.filter !== 'all' && <button type="button" className="text-primary hover:underline" onClick={() => update({ filter: 'all', page: 1 })}>Show all notices</button>}
          </div>
        ) : (
          <NoticeTable rows={list.data?.rows ?? []} canEdit={canEditNoticeStatus()} sort={sortKey} dir={sortDir} onSort={onSort}
            onChanged={refresh} showClient={!params.client}
            loadAll={() => fetchNoticeSelectable(params, meId)} total={total} filterKey={`${listSearch({ ...params, page: 1 })}|${meId}`}
            footerTotal={params.filter === 'exposure' && exposureTotal.data !== undefined
              ? { label: `Total exposure across ${total.toLocaleString('en-IN')} notice${total === 1 ? '' : 's'}`, amount: exposureTotal.data } : null} />
        )}
      </TableCard>
    </NoticesShell>
  );
};

const AllClientsNoticesPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <AllNoticesPhone /> : <AllClientsNoticesDesktop />;
};

export default AllClientsNoticesPage;

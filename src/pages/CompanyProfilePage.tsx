// Notices & Litigation · Client profile (/notices-company/:clientId; roadmap
// Phase 2). Fixes audit U-56-1..6, U-57-1..3 and the cross-cutting house-style,
// date, title and linking findings for this screen: is this client's portal
// data fresh (and the one fix when it is not), what is at stake (the command
// centre's tiles for this client, each opening a list with the same count),
// the client's notices in the shared notice table with the canonical
// categories, refunds and DRC-03 in their own lists, the case folders, and the
// registration facts a reply needs. Filters, sort and page live in the URL.
import React, { useMemo } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, DownloadCloud, Pencil, RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/gstr9/badge';
import { Note } from '@/components/gstr9/ui';
import { InfoBanner, TableCard } from '@/components/page';
import { WS_BTN } from '@/components/workspace/theme';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { NoticeTable } from '@/components/notices/NoticeTable';
import { FilterPill } from '@/components/notices/FilterPill';
import { Pager } from '@/components/notices/Pager';
import { FilterTile } from '@/components/notices/clients/FilterTile';
import { PortalLoginPopover } from '@/components/notices/clients/PortalLoginPopover';
import { ClientProfileCard } from '@/components/notices/clients/ClientProfileCard';
import { ReturnStrip } from '@/components/notices/clients/ReturnStrip';
import { PortalApplicationsCard } from '@/components/notices/autopilot/PortalApplicationsCard';
import { CasesTable } from '@/components/notices/cases/CasesTable';
import { Drc03List } from '@/components/notices/clients/ClientLedgers';
import { ClientRefunds } from '@/components/notices/clients/ClientRefunds';
import { useClientSync } from '@/components/notices/clients/useClientSync';
import { loadClientProfile, matterOutstanding, refundNeedsReply, type ClientProfileData } from '@/components/notices/clients/profileData';
import { OFF_LABEL, reasonDef, type ClientHealth, type FailureRun } from '@/components/notices/clients/syncHealth';
import { summarizeCase } from '@/components/notices/clients/caseFolder';
import { LIST_FILTERS, SORTS, defaultSort, filterDef, noticesListHref, type ListFilter, type SortKey } from '@/lib/noticeQueries';
import { daysBetween, istToday, type NoticeFact } from '@/lib/noticeFacts';
import { fmtAgo, fmtDay, fmtInrShort, plural } from '@/lib/noticeFormat';
import { cn } from '@/lib/utils';
import { caseHref, loadCases, noticeCaseHref } from '@/lib/noticeCases';
import { useDevice } from '@/lib/device';
import { ClientNoticesPhone } from '@/pages/phone/notices/MorePhone';

/** ['a', 'b', 'c'] → 'a, b or c'. */
const orList = (w: string[]) => (w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} or ${w[w.length - 1]}`);

const PAGE = 50;
const SHOW: ListFilter[] = ['open', 'overdue', 'due7', 'new', 'unassigned', 'exposure', 'nodue', 'issued15', 'replied', 'submitted', 'closed', 'auto_closed', 'all'];

/** The All notices list's filters (lib/noticeQueries applyListFilters), on the client's rows. */
function matchesFilter(f: NoticeFact, filter: ListFilter, issuedFrom: string): boolean {
  switch (filter) {
    case 'open': return !!f.is_open;
    case 'overdue': return !!f.is_overdue;
    case 'due7': return !!f.is_due_in_7;
    case 'new': return !!f.is_new;
    case 'unassigned': return !!f.is_unassigned;
    case 'exposure': return !!f.is_open && Number(f.exposure_amount) > 0;
    case 'nodue': return !!f.is_open && !f.effective_due;
    case 'issued15': return !!f.issue_date && f.issue_date >= issuedFrom;
    case 'replied': return !!f.is_replied;
    case 'submitted': return !!(f.submission_date || f.submission_arn);
    case 'closed': return !f.is_open;
    case 'auto_closed': return !f.is_open && /^auto:/.test(f.close_reason ?? '');
    default: return true;
  }
}

function sortRows(rows: NoticeFact[], key: SortKey, dir: 'asc' | 'desc'): NoticeFact[] {
  const col = SORTS[key].column as keyof NoticeFact;
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[col] as unknown; const bv = b[col] as unknown;
    if (av === null || av === undefined) return bv === null || bv === undefined ? String(a.id).localeCompare(String(b.id)) : 1;
    if (bv === null || bv === undefined) return -1;
    const c = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
    // Issued the same day: the one the portal sync brought in last comes first (as in the lists).
    const seen = key === 'issued' ? String(a.first_seen_at ?? '').localeCompare(String(b.first_seen_at ?? '')) : 0;
    return sign * c || sign * seen || String(a.id).localeCompare(String(b.id));
  });
}

/** Is this client's portal data fresh, and the one fix when it is not (U-56-1). */
const SyncStrip: React.FC<{
  h: ClientHealth; run: FailureRun | null; canSync: boolean; canEditClients: boolean; busy: boolean;
  onSync: () => void; onSaved: (retry: boolean) => void;
}> = ({ h, run, canSync, canEditClients, busy, onSync, onSaved }) => {
  const n = h.steps.notices;
  const dot = h.state === 'fresh' ? 'bg-success' : h.state === 'failed' ? 'bg-destructive' : h.state === 'off' ? 'bg-muted-foreground' : 'bg-warning';
  const login = (label: string) => canEditClients && <PortalLoginPopover client={h.client} label={label} align="start" onSaved={({ retry }) => onSaved(retry)} />;
  return (
    <div aria-live="polite"
      className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3.5 py-2 text-xs text-muted-foreground',
        h.state === 'failed' ? 'border-destructive/30 bg-destructive/5' : h.state === 'fresh' ? 'bg-card' : 'border-warning/40 bg-warning/10')}>
      <span className={cn('inline-block h-2 w-2 rounded-full', dot)} aria-hidden />
      {h.state === 'off' && h.off ? (
        <span className="font-medium text-foreground">Not synced by the app: {OFF_LABEL[h.off].toLowerCase()}</span>
      ) : h.state === 'failed' ? (
        <span className="font-medium text-destructive-strong">
          {reasonDef(h.failReason).long} {fmtAgo(h.failAt)}{run ? ` · failing since ${fmtAgo(run.since)}, ${plural(run.tries, 'try', 'tries')}` : ''}
        </span>
      ) : h.never ? (
        <span className="font-medium text-foreground">Never synced from the portal</span>
      ) : (
        <span className={cn('font-medium', h.fresh ? 'text-foreground' : 'text-destructive-strong')}>Portal: last good pull {fmtAgo(h.lastSuccessAt)}{h.fresh ? '' : ' (over 24 h)'}</span>
      )}
      {n?.last_success_at && <span>· {n.rows_seen ?? 0} on the portal, {n.rows_new ?? 0} new{n.last_ext_version ? ` · extension v${n.last_ext_version}` : ''}</span>}
      <span aria-hidden>·</span>
      <Link to={`/notices-portal-sync?tab=log&client=${h.client.id}`} className="text-primary underline-offset-2 hover:underline">Sync log</Link>
      {h.state === 'failed' && reasonDef(h.failReason).action === 'password' && login('Update password')}
      {h.state === 'off' && h.off === 'no_user_id' && login('Add portal user ID')}
      {canSync && h.eligible && !h.fresh && reasonDef(h.failReason).action !== 'password' && (
        <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy} onClick={onSync}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> {h.state === 'failed' ? 'Retry' : 'Sync now'}
        </Button>
      )}
    </div>
  );
};

/** The command centre's tiles for this client; each opens the list it counts (U-56-1, U-56-5, U-57-1). */
/** The client's cases first (the UX audit of 25 October 2026): open ones, every kind the firm acts on. */
const ClientOpenCases: React.FC<{ clientId: string }> = ({ clientId }) => {
  const q = useQuery({
    queryKey: ['notice-cases', 'client', clientId],
    queryFn: () => loadCases({ track: 'work', show: 'open', q: '', master: { client: clientId }, meId: null }, 1, 50),
  });
  const rows = q.data?.rows ?? [];
  return (
    <TableCard title="Open cases" count={q.data ? q.data.total : undefined} description="Notices and demands, refunds and registration; each opens its case"
      actions={<Link to={`/notices-cases?client=${clientId}&show=all`} className="text-xs font-medium text-primary hover:underline">Every case →</Link>}>
      {q.isLoading ? <Skeleton className="h-32 w-full" />
        : q.isLoadingError ? <Note tone="warn">Couldn't load the cases.</Note>
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">No open case.</p>
        : <CasesTable rows={rows} track="all" compact showKind />}
    </TableCard>
  );
};

const ClientTiles: React.FC<{ d: ClientProfileData; clientId: string; today: string }> = ({ d, clientId, today }) => {
  const f = d.notices;
  const open = f.filter((n) => n.is_open);
  const overdue = f.filter((n) => n.is_overdue);
  const due7 = f.filter((n) => n.is_due_in_7);
  const exposure = f.filter((n) => n.is_open && Number(n.exposure_amount) > 0);
  const fresh = f.filter((n) => n.is_new).length;
  const oldest = overdue.reduce((m, n) => Math.max(m, -(n.days_to_due ?? 0)), 0);
  const next = due7.map((n) => n.effective_due).filter(Boolean).sort()[0] ?? null;
  const outstanding = d.matters.reduce((s, m) => s + matterOutstanding(m), 0);
  // Hearings fixed on notices or matters, and those only the portal's case folders show.
  const folderHearings = [...new Set(d.folders.map((x) => x.case_id))].map((caseId) => {
    const s = summarizeCase(d.folders.filter((x) => x.case_id === caseId), { today });
    return s.nextHearing ? { date: s.nextHearing.date, title: s.nextHearing.event.title, to: caseHref(clientId, caseId) } : null;
  }).filter((x): x is { date: string; title: string; to: string } => !!x);
  const hearing = [
    ...d.hearings.map((h) => ({ date: h.hearing_on, title: h.title ?? 'Hearing', to: h.notice_id ? noticeCaseHref({ id: h.notice_id }) : `/litigation/${h.matter_id}` })),
    ...folderHearings,
  ].sort((a, b) => a.date.localeCompare(b.date))[0];
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
      <FilterTile to={noticesListHref({ client: clientId })} label="Open notices" accent="primary" value={open.length}
        hint={`of ${f.length} on record${fresh ? ` · ${fresh} new in 24 h` : ''}`} />
      <FilterTile to={noticesListHref({ filter: 'overdue', client: clientId })} label="Overdue & still open" accent="destructive" strong={overdue.length > 0}
        value={overdue.length} hint={overdue.length ? `oldest ${oldest} d late` : 'nothing overdue'} />
      <FilterTile to={noticesListHref({ filter: 'due7', client: clientId })} label="Due in next 7 days" accent="warning" value={due7.length}
        hint={next ? `next ${fmtDay(next)}` : 'nothing due this week'} />
      <FilterTile to={noticesListHref({ filter: 'exposure', client: clientId })} label="Exposure under dispute" accent="muted"
        value={fmtInrShort(exposure.reduce((s, n) => s + Number(n.exposure_amount ?? 0), 0))} hint={plural(exposure.length, 'notice')} />
      <FilterTile to={hearing?.to ?? '/notices-calendar?view=agenda'} label="Next hearing" accent="info" value={hearing ? fmtDay(hearing.date) : 'None'}
        hint={hearing ? `${daysBetween(today, hearing.date) === 0 ? 'today' : `in ${daysBetween(today, hearing.date)} d`} · ${hearing.title}` : 'none fixed'} />
      <FilterTile to={`/litigation?client=${clientId}`} label="Open matters" accent="warning" value={d.matters.length}
        hint={d.matters.length ? `${fmtInrShort(outstanding)} outstanding` : 'no litigation'} />
    </div>
  );
};

const CompanyProfileDesktop: React.FC = () => {
  const { clientId = '' } = useParams<{ clientId: string }>();
  const { isStaffRole, canEditNoticeStatus, canAddEditClients } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const sync = useClientSync();
  const today = istToday();
  const q = useQuery({ queryKey: ['client-profile', clientId], enabled: !!clientId, queryFn: () => loadClientProfile(clientId) });
  const d = q.data;

  const show: ListFilter = SHOW.find((s) => s === sp.get('show')) ?? 'open';
  const cat = sp.get('cat');
  const sort: SortKey = (Object.keys(SORTS) as SortKey[]).find((k) => k === sp.get('sort')) ?? defaultSort(show);
  const dir: 'asc' | 'desc' = sp.get('dir') === 'asc' || sp.get('dir') === 'desc' ? (sp.get('dir') as 'asc' | 'desc') : SORTS[sort].ascending ? 'asc' : 'desc';
  const page = Math.max(1, Number(sp.get('page')) || 1);

  const categories = useMemo(() => [...new Set((d?.notices ?? []).map((n) => n.category).filter((c): c is string => !!c))].sort(), [d]);
  const rows = useMemo(() => {
    const issuedFrom = new Date(Date.now() - 15 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return sortRows((d?.notices ?? []).filter((n) => matchesFilter(n, show, issuedFrom) && (!cat || n.category === cat)), sort, dir);
  }, [d, show, cat, sort, dir]);
  const caseIds = useMemo(() => new Set((d?.folders ?? []).map((f) => f.case_id)), [d]);
  // A refund's portal case is shown under Refunds, not again among the case folders.

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;
  if (!clientId) return <Navigate to="/notices-company-list" replace />;

  const set = (patch: Record<string, string | null>, keepPage = false) => {
    const next = new URLSearchParams(sp);
    Object.entries(patch).forEach(([k, v]) => { if (v === null || v === '') next.delete(k); else next.set(k, v); });
    if (!keepPage) next.delete('page');
    setSp(next);
  };
  const reload = () => {
    qc.invalidateQueries({ queryKey: ['client-profile', clientId] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['client-sync-health'] });
  };
  const onSort = (k: SortKey) => {
    if (k === sort) set({ sort: k, dir: dir === 'asc' ? 'desc' : 'asc' });
    else set({ sort: k, dir: null });
  };
  const canSync = canEditNoticeStatus();
  const syncNow = () => { sync.start([clientId]).then((ok) => { if (ok) reload(); }); };
  const fetchProfile = () => { sync.start([clientId], 'taxpayerprofile'); };

  if (q.isLoading) {
    return (
      <NoticesShell section="Clients">
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-7 w-80 max-w-full" />
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[70px]" />)}</div>
          <Skeleton className="h-96 w-full" />
        </div>
      </NoticesShell>
    );
  }
  if (q.isLoadingError || !d) {
    return (
      <NoticesShell section="Clients">
        <InfoBanner tone="warn" lead="Couldn't load the client.">{q.error instanceof Error ? q.error.message : String(q.error)}</InfoBanner>
        <Button size="sm" variant="outline" className={WS_BTN} onClick={() => q.refetch()}><RefreshCw className="h-3.5 w-3.5" aria-hidden /> Retry</Button>
      </NoticesShell>
    );
  }
  if (!d.client || !d.health) {
    return (
      <NoticesShell section="Clients">
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          This client is not on record; it may have been deleted. <Link to="/notices-company-list" className="text-primary underline underline-offset-2">All clients</Link>
        </div>
      </NoticesShell>
    );
  }

  const c = d.client;
  const h = d.health;
  const refundsWaiting = d.refunds.filter(refundNeedsReply).length;
  const hasCases = d.folders.length > 0 || d.notices.some((n) => !!n.case_id);
  const nothing = [!hasCases && 'case folder', d.refunds.length === 0 && 'refund application', d.drc03.length === 0 && 'DRC-03 payment']
    .filter((x): x is string => !!x);
  const total = rows.length;
  const pageRows = rows.slice((page - 1) * PAGE, page * PAGE);
  const listHref = noticesListHref({ filter: show, client: clientId, category: cat ?? undefined });

  return (
    <NoticesShell
      section="Clients" record clientId={clientId} crumbs={[{ label: 'Clients', to: '/notices-company-list' }, { label: c.name }]}
      status={<SyncStrip h={h} run={d.failRun} canSync={canSync} canEditClients={canAddEditClients()} busy={sync.busy}
        onSync={syncNow} onSaved={(retry) => { reload(); if (retry) syncNow(); }} />}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Button asChild size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Back to clients">
          <Link to="/notices-company-list"><ArrowLeft className="h-4 w-4" aria-hidden /></Link>
        </Button>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="min-w-0 break-words font-heading text-xl font-bold leading-tight">{c.name}</h1>
          <span className="font-mono text-xs text-muted-foreground">{c.gstin}</span>
          {c.assigned_accountant && <span className="text-xs text-muted-foreground">Owner {c.assigned_accountant}</span>}
          {c.inactive_at_hand && <Badge variant="secondary" className="text-[11px]">Inactive at hand</Badge>}
          {c.notices_sync_excluded && <Badge variant="secondary" className="text-[11px]">Excluded from notices sync</Badge>}
          {refundsWaiting > 0 && (
            <a href="#client-refunds" className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Badge variant="warning" className="text-[11px]">{plural(refundsWaiting, 'refund')} waiting for a reply</Badge>
            </a>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canAddEditClients() && (
          <Button size="sm" variant="outline" className={WS_BTN} asChild><Link to={`/edit-client/${c.id}`}><Pencil className="h-3.5 w-3.5" aria-hidden /> Edit client</Link></Button>
        )}
        {canSync && c.gst_user_id && (
          <Button size="sm" variant="outline" className={WS_BTN} onClick={fetchProfile} disabled={sync.busy}><DownloadCloud className="h-3.5 w-3.5" aria-hidden /> Fetch profile</Button>
        )}
        {canSync && c.gst_user_id && !c.notices_sync_excluded && (
          <Button size="sm" className={WS_BTN} onClick={syncNow} disabled={sync.busy}><RefreshCw className="h-3.5 w-3.5" aria-hidden /> Sync this client</Button>
        )}
      </div>
      </div>

      <ClientTiles d={d} clientId={clientId} today={today} />

      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          <ClientOpenCases clientId={clientId} />
          <TableCard title={filterDef(show).title} count={total}
            description="Each opens its workspace; the stage and owner change in place"
            filters={(
              <>
                <FilterPill label="Show" allLabel="All" value={show === 'all' ? 'all' : show}
                  onChange={(v) => set({ show: v === 'open' ? null : v, sort: null, dir: null })}
                  options={[]} extraOptions={LIST_FILTERS.filter((x) => x.key !== 'all').map((x) => ({ value: x.key, label: x.label }))} />
                {categories.length > 0 && (
                  <FilterPill label="Category" allLabel="Any" value={cat ?? 'all'} onChange={(v) => set({ cat: v === 'all' ? null : v })} options={categories} />
                )}
              </>
            )}
            actions={<Link to={listHref} className="text-xs font-medium text-primary hover:underline">Open in All notices →</Link>}>
            {total === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                No {filterDef(show).label.toLowerCase()} notices{cat ? ` in ${cat}` : ''}.{' '}
                {(show !== 'all' || cat) && <button type="button" className="text-primary underline underline-offset-2" onClick={() => set({ show: 'all', cat: null })}>Show every notice</button>}
              </p>
            ) : (
              <>
                <NoticeTable rows={pageRows} canEdit={canSync} sort={sort} dir={dir} onSort={onSort} onChanged={reload} showClient={false} />
                <Pager page={page} pageSize={PAGE} total={total} onPage={(p) => set({ page: String(p) }, true)} />
              </>
            )}
          </TableCard>

          {d.refunds.length > 0 || d.drc03.length > 0 ? (
            <div className={cn('grid grid-cols-1 items-stretch gap-3', d.refunds.length > 0 && d.drc03.length > 0 && '2xl:grid-cols-2')}>
              {d.refunds.length > 0 && <div id="client-refunds" className="scroll-mt-4"><ClientRefunds clientId={clientId} /></div>}
              {d.drc03.length > 0 && <Drc03List clientId={clientId} rows={d.drc03} caseIds={caseIds} limit={5} />}
            </div>
          ) : null}
          {nothing.length > 0 && (
            <p className="px-1 text-xs text-muted-foreground">No {orList(nothing)} on record.</p>
          )}
        </div>
        <aside className="min-w-0 space-y-3" aria-label="Client facts">
          <ClientProfileCard client={c} extras={d.extras} profile={d.profile} busy={sync.busy}
            onFetchProfile={canSync && c.gst_user_id ? fetchProfile : undefined} />
          <ReturnStrip filings={d.filings} extras={d.extras} today={today} />
          <PortalApplicationsCard clientId={clientId} />
        </aside>
      </div>
    </NoticesShell>
  );
};

const CompanyProfilePage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <ClientNoticesPhone /> : <CompanyProfileDesktop />;
};

export default CompanyProfilePage;

// Notices & Litigation · Clients: portal sync health per client (roadmap Phase 2;
// target-sync.png "Freshness by client"). Fixes audit U-50-1..6, U-51-1..3,
// U-52-1..3, U-53-1..3, U-54-2..4 and the cross-cutting house-style, wording,
// machine-text and number findings for this screen. Every count is the command
// centre's (components/notices/clients/syncHealth.ts mirrors its SQL), the
// filters live in the URL (?status=fresh|stale|never|failed|off&reason=…), a
// failure says what went wrong with its one fix, and the sync log is a tab.
import React, { useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Note } from '@/components/gstr9/ui';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { InfoBanner, KpiStrip, MoreMenu, TableCard, type KpiItem, type MenuAction } from '@/components/page';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { SyncNowButton } from '@/components/notices/SyncNowButton';
import { FilterPill } from '@/components/notices/FilterPill';
import { Pager } from '@/components/notices/Pager';
import { ClientSyncTable, type ClientSort, type RowHandlers } from '@/components/notices/clients/ClientSyncTable';
import { SyncLogTab } from '@/components/notices/clients/SyncLogTab';
import { SyncSettingDialog } from '@/components/notices/clients/SyncSettingDialog';
import { DeleteClientDialog } from '@/components/notices/clients/DeleteClientDialog';
import { ImportPortalIdsDialog } from '@/components/notices/clients/ImportPortalIdsDialog';
import { useClientSync } from '@/components/notices/clients/useClientSync';
import {
  REASONS, countHealth, isRetryable, loadClientHealth, loadFailureRuns, loadOpenCounts, loadRuns, matchesStatus, reasonDef, tsCmp,
  type ClientHealth, type HealthCounts, type StatusFilter, type SyncRun, type SyncState,
} from '@/components/notices/clients/syncHealth';
import { plural } from '@/lib/noticeFormat';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import { PortalSyncPhone } from '@/pages/phone/notices/MorePhone';

const PAGE = 50;
const STATUSES: StatusFilter[] = ['all', 'fresh', 'stale', 'never', 'failed', 'off'];
const STATUS_LABEL: Record<StatusFilter, string> = {
  all: 'Every synced client', fresh: 'Synced in 24 h', stale: 'Not synced in 24 h', never: 'Not synced yet', failed: 'Failing',
  off: 'Not synced by the app',
};
const RANK: Record<SyncState, number> = { failed: 0, never: 1, stale: 2, fresh: 3, off: 4 };
const DEFAULT_DIR: Record<ClientSort, 'asc' | 'desc'> = { attention: 'asc', client: 'asc', pull: 'asc', open: 'desc' };

function parseStatus(v: string | null): StatusFilter {
  if (v === 'success') return 'fresh';
  return STATUSES.includes(v as StatusFilter) ? (v as StatusFilter) : 'all';
}

/**
 * Under the module tabs (v3): one banner, only while a sync runs or when
 * clients are failing, with a link to the failing ones.
 */
const SyncLine: React.FC<{ c: HealthCounts; run: SyncRun | undefined; polling: boolean; loginFails: number }> = ({ c, run, loginFails }) => {
  const running = run?.status === 'running';
  if (!running && c.failed === 0) return null;
  const runText = running ? `Sync running${run?.clients_total ? `: ${run.clients_done} of ${plural(run.clients_total, 'client')}` : ''}.` : '';
  if (c.failed === 0) return <div aria-live="polite"><InfoBanner tone="info" lead={runText} /></div>;
  const allLogin = loginFails === c.failed;
  return (
    <div aria-live="polite">
      <InfoBanner
        tone="error"
        lead={`${plural(c.failed, 'client')} failing${allLogin ? ', all at login' : ''}.`}
        action={<Link to="/notices-portal-sync?status=failed" className="text-destructive-strong">Show the {c.failed}</Link>}
      >
        {runText}{runText ? ' ' : ''}{loginFails > 0 ? 'Update each password, then sync again.' : 'Open each one for its fix.'}
      </InfoBanner>
    </div>
  );
};

const CompanyListDesktop: React.FC = () => {
  const { isStaffRole, canAddEditClients, canDeleteClients, canEditNoticeStatus, canExportData } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const sync = useClientSync();
  const [pollFrom, setPollFrom] = useState<number | null>(null);
  const [settingFor, setSettingFor] = useState<ClientHealth[] | null>(null);
  const [deleting, setDeleting] = useState<ClientHealth | null>(null);

  const tab = sp.get('tab') === 'log' ? 'log' : 'clients';
  const status = parseStatus(sp.get('status'));
  const reason = status === 'failed' ? sp.get('reason') : null;
  const q = sp.get('q') ?? '';
  const owner = sp.get('owner');
  const sort: ClientSort = (['attention', 'client', 'pull', 'open'] as const).find((k) => k === sp.get('sort')) ?? 'attention';
  const dir: 'asc' | 'desc' = sp.get('dir') === 'desc' ? 'desc' : sp.get('dir') === 'asc' ? 'asc' : DEFAULT_DIR[sort];
  const page = Math.max(1, Number(sp.get('page')) || 1);

  // Poll while a run is going or one was just started from here (U-50-4).
  const [pollMs, setPollMs] = useState<number | false>(false);
  const runs = useQuery({ queryKey: ['client-sync-runs'], queryFn: () => loadRuns(12), refetchInterval: pollMs });
  const health = useQuery({ queryKey: ['client-sync-health'], queryFn: loadClientHealth, refetchInterval: pollMs });
  const counts = useQuery({ queryKey: ['client-open-counts'], queryFn: loadOpenCounts, staleTime: 60_000 });
  const all = useMemo(() => health.data ?? [], [health.data]);
  const failing = useMemo(() => all.filter((h) => h.failReason), [all]);
  const failRuns = useQuery({
    queryKey: ['client-fail-runs', failing.map((f) => `${f.client.id}:${f.lastSuccessAt}`).join(',')],
    enabled: health.isSuccess,
    queryFn: () => loadFailureRuns(failing),
    placeholderData: keepPreviousData,
  });

  const startedAt = sync.started?.at ?? pollFrom;
  const pending = sync.started
    ? all.filter((h) => sync.started?.ids.has(h.client.id) && !(h.lastAttemptAt && tsCmp(h.lastAttemptAt, new Date(sync.started.at).toISOString()) > 0)).length
    : 0;
  const running = runs.data?.[0]?.status === 'running';
  const wantPoll = running || (!!startedAt && Date.now() - startedAt < 30 * 60_000 && (pending > 0 || !sync.started));
  React.useEffect(() => { setPollMs(wantPoll ? 10_000 : false); }, [wantPoll]);

  const c = useMemo(() => countHealth(all), [all]);
  const owners = useMemo(() => [...new Set(all.map((h) => h.client.assigned_accountant).filter((o): o is string => !!o))].sort(), [all]);
  const names = useMemo(() => new Map(all.map((h) => [h.client.id, { name: h.client.name, gstin: h.client.gstin }])), [all]);

  const list = useMemo(() => {
    const cnt = counts.data;
    const term = q.trim().toLowerCase();
    const urgent = (id: string) => (cnt?.get(id)?.overdue ?? 0) + (cnt?.get(id)?.due7 ?? 0);
    const pull = (h: ClientHealth) => (h.lastSuccessAt ? Date.parse(h.lastSuccessAt) : 0);
    const rows = all.filter((h) => matchesStatus(h, status, reason)
      && (!owner || (owner === 'none' ? !h.client.assigned_accountant : h.client.assigned_accountant === owner))
      && (!term || h.client.name.toLowerCase().includes(term) || h.client.gstin.toLowerCase().includes(term)
        || (h.client.gst_user_id ?? '').toLowerCase().includes(term)));
    const sign = dir === 'asc' ? 1 : -1;
    const byName = (a: ClientHealth, b: ClientHealth) => a.client.name.localeCompare(b.client.name);
    // Failing, then never synced, then stale (most urgent notices, oldest pull first), then fresh (U-50-5, U-51-3).
    const cmp: Record<ClientSort, (a: ClientHealth, b: ClientHealth) => number> = {
      attention: (a, b) => RANK[a.state] - RANK[b.state] || urgent(b.client.id) - urgent(a.client.id) || pull(a) - pull(b),
      client: byName,
      pull: (a, b) => pull(a) - pull(b),
      open: (a, b) => (cnt?.get(a.client.id)?.open ?? 0) - (cnt?.get(b.client.id)?.open ?? 0),
    };
    return rows.sort((a, b) => sign * cmp[sort](a, b) || byName(a, b));
  }, [all, counts.data, status, reason, owner, q, sort, dir]);

  const set = (patch: Record<string, string | null>, keepPage = false) => {
    const next = new URLSearchParams(sp);
    Object.entries(patch).forEach(([k, v]) => { if (v === null || v === '') next.delete(k); else next.set(k, v); });
    if (!keepPage) next.delete('page');
    setSp(next);
  };
  const [search, setSearch] = useState(q);
  React.useEffect(() => { setSearch(q); }, [q]);
  React.useEffect(() => {
    if (search === q) return;
    const t = setTimeout(() => set({ q: search || null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['client-sync-health'] });
    qc.invalidateQueries({ queryKey: ['client-sync-runs'] });
    qc.invalidateQueries({ queryKey: ['client-open-counts'] });
    qc.invalidateQueries({ queryKey: ['client-fail-runs'] });
    qc.invalidateQueries({ queryKey: ['sync-log-items'] });
    qc.invalidateQueries({ queryKey: ['sync-log-messages'] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
  };
  const canSync = canEditNoticeStatus();
  const handlers: RowHandlers = {
    canSync,
    canEditClients: canAddEditClients(),
    canDelete: canDeleteClients(),
    onSync: (ids) => { sync.start(ids).then((ok) => { if (ok) refresh(); }); },
    onFetchProfile: (ids) => { sync.start(ids, 'taxpayerprofile'); },
    onSetting: (rows) => setSettingFor(rows),
    onDelete: (h) => setDeleting(h),
    onChanged: refresh,
  };
  const onSort = (k: ClientSort) => {
    if (k === sort) set({ sort: k, dir: dir === 'asc' ? 'desc' : 'asc' });
    else set({ sort: k === 'attention' ? null : k, dir: null });
  };
  const retryIds = failing.filter(isRetryable).map((h) => h.client.id);
  const total = list.length;
  const pageRows = list.slice((page - 1) * PAGE, page * PAGE);
  const loginFails = c.reasons.login_failed ?? 0;
  const reasonHint = Object.entries(c.reasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([r, n]) => `${n} ${reasonDef(r).short}`).join(' · ');

  const chips: { key: string; label: string; clear: Record<string, null> }[] = [];
  if (status !== 'all') chips.push({ key: 'status', label: `Status: ${STATUS_LABEL[status]}`, clear: { status: null, reason: null } });
  if (reason) chips.push({ key: 'reason', label: `Reason: ${reasonDef(reason).long}`, clear: { reason: null } });
  if (owner) chips.push({ key: 'owner', label: `Owner: ${owner === 'none' ? 'nobody' : owner}`, clear: { owner: null } });
  if (q) chips.push({ key: 'q', label: `Search: ${q}`, clear: { q: null } });

  const tiles: KpiItem[] = [
    { key: 'all', label: 'Synced clients', value: c.all.toLocaleString('en-IN'), hint: 'With a portal user ID, active' },
    { key: 'fresh', label: 'Synced in 24 h', value: <>{c.fresh}<span className="text-base font-medium text-muted-foreground"> / {c.all}</span></>, hint: 'Good pull in the last 24 h', tone: 'ok' },
    { key: 'stale', label: 'Not synced in 24 h', value: c.stale, hint: c.never ? `${c.never} of them never synced` : 'Oldest first', tone: 'warn' },
    { key: 'never', label: 'Never synced', value: c.never, hint: 'No attempt on record', tone: 'warn' },
    { key: 'failed', label: 'Failing', value: c.failed, hint: reasonHint || 'Nothing failing', tone: c.failed > 0 ? 'error' : 'neutral' },
    { key: 'off', label: 'Not synced by the app', value: c.off, hint: 'No user ID, inactive or excluded' },
  ];
  // A tile opens its list afresh, as its link did (every other filter cleared).
  const onTile = (k: string | null) => {
    const s = (k ?? 'all') as StatusFilter;
    setSp(s === 'all' ? new URLSearchParams() : new URLSearchParams({ status: s }));
  };
  const moreItems: MenuAction[] = [
    {
      key: 'retry', label: `Retry failed (${retryIds.length})`, icon: <RefreshCw />,
      hidden: !(canSync && retryIds.length > 0), disabled: sync.busy,
      reason: loginFails ? `Leaves out ${plural(loginFails, 'failed login')}: update those passwords first.` : undefined,
      onSelect: () => handlers.onSync(retryIds),
    },
    { key: 'refresh', label: 'Refresh the list', icon: <RefreshCw />, onSelect: refresh, disabled: health.isFetching },
  ];
  const viewTabs = (
    <TabsList className={TAB_LIST_CLASS} aria-label="Clients view">
      <TabsTrigger value="clients" className={cn(TAB_TRIGGER_CLASS, 'h-8 px-3')}>By client</TabsTrigger>
      <TabsTrigger value="log" className={cn(TAB_TRIGGER_CLASS, 'h-8 px-3')}>Sync log</TabsTrigger>
    </TabsList>
  );

  return (
    <NoticesShell
      section="Portal sync"
      status={health.data ? <SyncLine c={c} run={runs.data?.[0]} polling={pollMs !== false} loginFails={loginFails} /> : <Skeleton className="h-4 w-96 max-w-full" />}
      actions={<>
        {canAddEditClients() && <ImportPortalIdsDialog clients={all.map((h) => h.client)} onDone={refresh} />}
        {canSync && <SyncNowButton onStarted={() => { setPollFrom(Date.now()); refresh(); }} />}
        <MoreMenu items={moreItems} />
      </>}
    >
      {health.data ? (
        <KpiStrip items={tiles} activeKey={tab === 'clients' ? status : null} onSelect={onTile} />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[78px]" />)}</div>
      )}

      <Tabs value={tab} onValueChange={(v) => set({ tab: v === 'log' ? 'log' : null })}>
        <TabsContent value="clients" className="mt-0">
          <TableCard
            tabs={viewTabs}
            search={{ value: search, onChange: setSearch, placeholder: 'Client, GSTIN or portal user ID', width: 260 }}
            filters={<>
              <FilterPill label="Status" allLabel={STATUS_LABEL.all} value={status} onChange={(v) => set({ status: v === 'all' ? null : v, reason: null })}
                options={[]} extraOptions={STATUSES.filter((s) => s !== 'all').map((s) => ({ value: s, label: STATUS_LABEL[s] }))} />
              <FilterPill label="Reason" allLabel="Any" value={reason ?? 'all'}
                onChange={(v) => set({ status: v === 'all' ? sp.get('status') : 'failed', reason: v === 'all' ? null : v })}
                options={[]} extraOptions={Object.keys({ ...REASONS, ...c.reasons }).map((r) => ({ value: r, label: `${reasonDef(r).long} (${c.reasons[r] ?? 0})` }))} />
              {owners.length > 0 && (
                <FilterPill label="Owner" allLabel="Anyone" value={owner ?? 'all'} onChange={(v) => set({ owner: v === 'all' ? null : v })}
                  options={[]} extraOptions={[...owners.map((o) => ({ value: o, label: o })), { value: 'none', label: 'Nobody' }]} />
              )}
            </>}
            actions={
              <Button size="icon" variant="outline" className="h-9 w-9" onClick={refresh} disabled={health.isFetching} aria-label="Refresh" title="Refresh">
                <RefreshCw className={cn('h-4 w-4', health.isFetching && 'animate-spin')} aria-hidden />
              </Button>
            }
            banner={chips.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
                {chips.map((ch) => (
                  <button key={ch.key} type="button" onClick={() => set(ch.clear)}
                    className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Remove filter ${ch.label}`}>
                    {ch.label} <X className="h-3 w-3" aria-hidden />
                  </button>
                ))}
                <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => set({ status: null, reason: null, owner: null, q: null })}>
                  Clear all
                </button>
              </div>
            ) : undefined}
          >
            {health.isLoadingError ? (
              <Note tone="warn">Couldn't load the clients: {health.error instanceof Error ? health.error.message : String(health.error)}{' '}
                <Button variant="link" className="h-auto p-0 text-xs" onClick={() => health.refetch()}>Retry</Button></Note>
            ) : health.isLoading ? (
              <div className="space-y-2">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
            ) : total === 0 ? (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                {status === 'failed' ? 'Nothing is failing.' : status === 'never' ? 'Every synced client has been tried at least once.' : 'No client matches these filters.'}{' '}
                {chips.length > 0 && <button type="button" className="text-primary underline underline-offset-2" onClick={() => set({ status: null, reason: null, owner: null, q: null })}>Show every synced client</button>}
              </div>
            ) : (
              <div className="space-y-2">
                <h2 className="sr-only" aria-live="polite">{STATUS_LABEL[status]} · {plural(total, 'client')}</h2>
                <ClientSyncTable rows={pageRows} counts={counts.data ?? new Map()} failRuns={failRuns.data ?? new Map()} started={sync.started}
                  busy={sync.busy} sort={sort} dir={dir} onSort={onSort} handlers={handlers} />
                <Pager page={page} pageSize={PAGE} total={total} onPage={(p) => set({ page: String(p) }, true)} />
              </div>
            )}
          </TableCard>
        </TabsContent>

        <TabsContent value="log" className="mt-0">
          <TableCard tabs={viewTabs}>
            <SyncLogTab runs={runs.data ?? []} runsLoading={runs.isLoading} names={names} canExport={canExportData()} />
          </TableCard>
        </TabsContent>
      </Tabs>

      <SyncSettingDialog clients={(settingFor ?? []).map((h) => ({ id: h.client.id, name: h.client.name }))} open={!!settingFor}
        onOpenChange={(o) => { if (!o) setSettingFor(null); }} onDone={refresh} />
      <DeleteClientDialog client={deleting?.client ?? null} onOpenChange={(o) => { if (!o) setDeleting(null); }} onDone={refresh} />
    </NoticesShell>
  );
};

const CompanyListPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <PortalSyncPhone /> : <CompanyListDesktop />;
};

export default CompanyListPage;

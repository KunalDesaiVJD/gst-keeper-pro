// The rest of Notices & Litigation on the phone (boards PNbClients, PNbSync,
// PNbReply): the clients list and one client's notices, the summary report,
// the portal sync (watching only: Sync now and Retry are portal pulls and
// stay on the desktop), the autopilot (read only), the Reply Factory's
// numbers, and Settings (the per-client switch and hidden cases). Same loads
// as the desktop pages.
import React, { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ChipRow, DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList,
} from '@/components/phone';
import { Switch } from '@/components/ui/switch';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { loadCountRows, groupCounts } from '@/components/notices/reports/noticeCounts';
import { clientRows, loadClientContext } from '@/components/notices/reports/clientRows';
import { groupKey, summaryRows, type SummaryTab } from '@/components/notices/reports/summaryRows';
import { loadClientProfile, matterOutstanding, refundNeedsReply } from '@/components/notices/clients/profileData';
import { countHealth, loadClientHealth, loadRuns, reasonDef, OFF_LABEL } from '@/components/notices/clients/syncHealth';
import { useMaster } from '@/lib/masterFilters';
import { noticesListHref } from '@/lib/noticeQueries';
import { caseHref, excludeCase, loadCases, loadExcludedCases, type ExcludedCase } from '@/lib/noticeCases';
import { canManageNoticeTypes } from '@/lib/noticeTypes';
import { runnerMode, useAutopilotStatus } from '@/lib/autopilot';
import { useReplyFactoryStatus } from '@/lib/replyFactory';
import { istToday } from '@/lib/noticeFacts';
import { fmtAgo, fmtDate, fmtDateTime, fmtInrShort, plural } from '@/lib/noticeFormat';
import { refundHref } from '@/components/notices/reports/refundModel';
import { LOGIN_ISSUE, useClientSettings } from '../../NoticesSettingsPage';
import { DeskEditNote, DueTag, NoticesPhoneNav, PhoneError, SearchField, StageTag, Tag } from './parts';

// ── Clients ────────────────────────────────────────────────────────────────
type CShow = 'all' | 'open' | 'overdue' | 'nosync';

export const NoticeClientsPhone: React.FC = () => {
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const { m: master } = useMaster();
  const [q, setQ] = useState('');
  const [show, setShow] = useState<CShow>('open');
  const notices = useQuery({ queryKey: ['notice-report-rows', master, meId], queryFn: () => loadCountRows(master, meId) });
  const context = useQuery({ queryKey: ['notice-report-clients'], queryFn: loadClientContext });
  const all = useMemo(() => (notices.data && context.data ? clientRows(notices.data, context.data) : []), [notices.data, context.data]);
  const term = q.trim().toLowerCase();
  const match = (r: (typeof all)[number], s: CShow) => s === 'open' ? r.counts.open > 0 : s === 'overdue' ? r.counts.overdue > 0 : s === 'nosync' ? r.excluded || r.inactive || r.stale : true;
  const rows = all.filter((r) => (!master.client || r.clientId === master.client) && (!term || r.name.toLowerCase().includes(term) || r.gstin.toLowerCase().includes(term)) && match(r, show))
    .sort((a, b) => b.counts.overdue - a.counts.overdue || b.counts.exposure - a.counts.exposure || b.counts.open - a.counts.open || a.name.localeCompare(b.name));
  const err = (notices.isLoadingError ? notices.error : null) ?? (context.isLoadingError ? context.error : null);
  return (
    <PhonePage title="Clients">
      <NoticesPhoneNav />
      <SearchField value={q} onChange={setQ} placeholder="Client or GSTIN" />
      <ChipRow label="Show" value={show} onChange={(k) => setShow(k as CShow)} chips={[
        { key: 'open', label: 'Open notices', count: all.filter((r) => match(r, 'open')).length },
        { key: 'overdue', label: 'Overdue', count: all.filter((r) => match(r, 'overdue')).length },
        { key: 'nosync', label: 'Not synced 24h', count: all.filter((r) => match(r, 'nosync')).length },
        { key: 'all', label: 'All', count: all.length },
      ]} />
      {err ? <PhoneError what="the clients" error={err} onRetry={() => { notices.refetch(); context.refetch(); }} /> : null}
      {notices.isLoading || context.isLoading ? <SkeletonList rows={8} /> : rows.length === 0 ? <EmptyState title="No client here" /> : (
        <ListGroup label={plural(rows.length, 'client')}>
          {rows.map((r) => (
            <ListRow key={r.clientId} to={`/notices-company/${r.clientId}`} title={r.name}
              sub={`${r.counts.open} open${r.counts.exposure ? ` · ${fmtInrShort(r.counts.exposure)}` : ''}${r.matters ? ` · ${plural(r.matters, 'matter')}` : ''}${r.excluded ? ' · not synced' : r.stale ? ' · sync over 24 h' : ''}`}
              trailing={r.counts.overdue ? <Tag tone="destructive">{r.counts.overdue} late</Tag> : r.counts.nextDue ? <DueTag iso={r.counts.nextDue} /> : null} />
          ))}
        </ListGroup>
      )}
    </PhonePage>
  );
};

// ── One client ─────────────────────────────────────────────────────────────
type PTab = 'cases' | 'notices' | 'money';

export const ClientNoticesPhone: React.FC = () => {
  const { clientId = '' } = useParams<{ clientId: string }>();
  const [tab, setTab] = useState<PTab>('cases');
  useNoticesLive(clientId);
  const q = useQuery({ queryKey: ['client-profile', clientId], enabled: !!clientId, queryFn: () => loadClientProfile(clientId) });
  const cases = useQuery({
    queryKey: ['notice-cases', 'client', clientId],
    queryFn: () => loadCases({ track: 'work', show: 'open', q: '', master: { client: clientId }, meId: null }, 1, 50),
  });
  if (q.isLoading) return <PhonePage title="Client" back="/notices-company-list"><SkeletonList rows={6} /></PhonePage>;
  if (q.isLoadingError || !q.data?.client) {
    return <PhonePage title="Client" back="/notices-company-list">{q.isLoadingError ? <PhoneError what="the client" error={q.error} onRetry={() => q.refetch()} /> : <EmptyState title="Client not found" />}</PhonePage>;
  }
  const d = q.data;
  const c = d.client!;
  const open = d.notices.filter((n) => n.is_open);
  const overdue = d.notices.filter((n) => n.is_overdue).length;
  const exposure = open.reduce((s, n) => s + Number(n.exposure_amount ?? 0), 0);
  const openMatters = d.matters.filter((m) => (m.status || '').toLowerCase() !== 'closed' && m.stage !== 'closed');
  const h = d.health;
  const today = istToday();
  return (
    <PhonePage title="Client" back="/notices-company-list">
      <header className="flex flex-col gap-1">
        <h2 className="font-heading text-[22px] font-semibold leading-7">{c.name}</h2>
        <p className="font-mono text-[13px] text-muted-foreground">{c.gstin}</p>
        {h ? (
          <p className="text-[13px] text-muted-foreground">
            {h.state === 'off' && h.off ? `Not synced: ${OFF_LABEL[h.off].toLowerCase()}`
              : h.state === 'failed' ? <span className="text-destructive-strong">{reasonDef(h.failReason).long} {fmtAgo(h.failAt)}</span>
              : h.never ? 'Never synced from the portal' : `Last good pull ${fmtAgo(h.lastSuccessAt)}${h.fresh ? '' : ' (over 24 h)'}`}
          </p>
        ) : null}
      </header>
      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label="Open notices" value={open.length} sub={overdue ? `${overdue} overdue` : undefined} />
        <KpiTile label="Exposure" value={fmtInrShort(exposure)} sub={openMatters.length ? `${plural(openMatters.length, 'matter')}` : undefined} />
      </div>
      <Segmented<PTab> label="Client view" value={tab} onChange={setTab} options={[{ key: 'cases', label: 'Cases' }, { key: 'notices', label: 'Notices' }, { key: 'money', label: 'Refunds & matters' }]} />
      {tab === 'cases' ? (
        cases.isLoading ? <SkeletonList rows={4} /> : !(cases.data?.rows ?? []).length ? <EmptyState title="No open case" /> : (
          <ListGroup label={`${cases.data?.total ?? 0} open cases`}>
            {(cases.data?.rows ?? []).map((r) => (
              <ListRow key={r.case_key as string} to={caseHref(clientId, r.case_key as string)} title={`${r.form_code ?? 'Case'}${r.title ? ` · ${r.title}` : ''}`}
                sub={Number(r.exposure) > 0 ? fmtInrShort(r.exposure) : undefined} trailing={r.next_due ? <DueTag iso={r.next_due} today={r.today_ist} /> : <StageTag stage={r.stage} />} />
            ))}
          </ListGroup>
        )
      ) : tab === 'notices' ? (
        open.length === 0 ? <EmptyState title="No open notice" /> : (
          <ListGroup label={plural(open.length, 'open notice')}>
            {open.map((n) => <ListRow key={n.id} to={`/notices-open/${n.id}`} title={`${n.form_code ?? 'Notice'} ${n.reference_number ?? ''}`.trim()}
              sub={`${fmtDate(n.issue_date)}${n.assign_to ? ` · ${n.assign_to}` : ' · unassigned'}`}
              trailing={n.effective_due ? <DueTag iso={n.effective_due} today={today} /> : <StageTag stage={n.stage} />} />)}
          </ListGroup>
        )
      ) : (
        <>
          <ListGroup label={`Refunds · ${d.refunds.length}`}>
            {d.refunds.length === 0 ? <ListRow title="No refund on record" chevron={false} /> : d.refunds.slice(0, 30).map((r) => (
              <ListRow key={r.arn ?? r.filed_date ?? ''} to={r.arn ? refundHref(clientId, r.arn) : undefined} title={r.refund_type ?? 'Refund'}
                sub={`${r.arn ?? ''} · ${fmtDate(r.filed_date)}${r.status ? ` · ${r.status}` : ''}`}
                trailing={refundNeedsReply(r) ? <Tag tone="destructive">Reply</Tag> : r.is_closed ? <Tag>Closed</Tag> : <Tag tone="info">Open</Tag>} />
            ))}
          </ListGroup>
          <ListGroup label={`Matters · ${openMatters.length} open`}>
            {d.matters.length === 0 ? <ListRow title="No matter" chevron={false} /> : d.matters.map((m) => (
              <ListRow key={m.id} to={`/litigation/${m.id}`} title={m.matter_no} sub={m.title ?? undefined}
                trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInrShort(matterOutstanding(m))}</span>} />
            ))}
          </ListGroup>
          {d.drc03.length ? <ListRow title={`DRC-03 payments · ${d.drc03.length}`} to={`/drc03-all?client=${clientId}`} /> : null}
        </>
      )}
      <DeskOnlyNote kind="pull" fact="Syncing this client's notices from the portal" />
    </PhonePage>
  );
};

// ── Summary report ─────────────────────────────────────────────────────────
export const SummaryReportPhone: React.FC = () => {
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const [sp] = useSearchParams();
  const [tab, setTab] = useState<SummaryTab>('category');
  const base = useMemo(() => {
    const b: Record<string, string> = {};
    (['client', 'owner', 'fy', 'form', 'category', 'priority'] as const).forEach((k) => { const v = sp.get(k); if (v) b[k] = v; });
    return b;
  }, [sp]);
  const q = useQuery({ queryKey: ['notice-report-rows', base, meId], queryFn: () => loadCountRows(base, meId) });
  const today = istToday();
  const { rows, total } = useMemo(() => {
    const g = groupCounts(q.data ?? [], groupKey(tab));
    return { rows: summaryRows(tab, g.groups, 'default', 'desc', today), total: g.total };
  }, [q.data, tab, today]);
  return (
    <PhonePage title="Notice report">
      <NoticesPhoneNav />
      <Segmented<SummaryTab> label="Group by" value={tab} onChange={setTab} options={[{ key: 'category', label: 'By category' }, { key: 'stage', label: 'By stage' }]} />
      {q.isLoadingError ? <PhoneError what="the report" error={q.error} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonList rows={6} /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Open" value={total.open} sub={`${total.overdue} overdue`} />
            <KpiTile label="Exposure" value={fmtInrShort(total.exposure)} sub={`${total.due7} due in 7 days`} />
          </div>
          <ListGroup label={plural(rows.length, 'row')}>
            {rows.map((r) => (
              <ListRow key={r.key} to={r.param ? noticesListHref({ ...base, ...r.param }) : undefined} title={tab === 'stage' ? <StageTag stage={r.key} /> : r.label}
                sub={`${r.counts.open} open · ${r.counts.overdue} overdue · ${r.counts.closed} closed`}
                trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInrShort(r.counts.exposure)}</span>} />
            ))}
          </ListGroup>
          <p className="px-1 text-[13px] text-muted-foreground">The Excel and PDF working papers are downloaded on the desktop.</p>
        </>
      )}
    </PhonePage>
  );
};

// ── Portal sync (watching only) ────────────────────────────────────────────
type SShow = 'failed' | 'stale' | 'never' | 'off' | 'fresh';

export const PortalSyncPhone: React.FC = () => {
  const [show, setShow] = useState<SShow>('failed');
  const [tab, setTab] = useState<'clients' | 'runs'>('clients');
  const health = useQuery({ queryKey: ['client-sync-health'], queryFn: loadClientHealth });
  const runs = useQuery({ queryKey: ['client-sync-runs'], queryFn: () => loadRuns(12) });
  const all = health.data ?? [];
  const c = countHealth(all);
  const rows = all.filter((h) => show === 'off' ? !h.eligible : h.eligible && (show === 'failed' ? !!h.failReason : show === 'stale' ? !h.fresh : show === 'never' ? h.never : h.fresh));
  return (
    <PhonePage title="Portal sync">
      <NoticesPhoneNav />
      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label="Synced in 24 h" value={`${c.fresh} of ${c.all}`} />
        <KpiTile label="Failing" value={c.failed} sub={c.never ? `${c.never} never synced` : undefined} />
      </div>
      <Segmented<'clients' | 'runs'> label="Sync view" value={tab} onChange={setTab} options={[{ key: 'clients', label: 'Clients' }, { key: 'runs', label: 'Runs' }]} />
      {tab === 'clients' ? (
        <>
          <ChipRow label="Show" value={show} onChange={(k) => setShow(k as SShow)} chips={[
            { key: 'failed', label: 'Failing', count: c.failed }, { key: 'stale', label: 'Over 24 h', count: c.stale }, { key: 'never', label: 'Never', count: c.never },
            { key: 'fresh', label: 'Fresh', count: c.fresh }, { key: 'off', label: 'Not synced', count: c.off },
          ]} />
          {health.isLoadingError ? <PhoneError what="the sync" error={health.error} onRetry={() => health.refetch()} /> : null}
          {health.isLoading ? <SkeletonList rows={6} /> : rows.length === 0 ? <EmptyState title="No client here" /> : (
            <ListGroup label={plural(rows.length, 'client')}>
              {rows.map((h) => (
                <ListRow key={h.client.id} to={`/notices-company/${h.client.id}`} title={h.client.name}
                  sub={h.off ? OFF_LABEL[h.off] : h.failReason ? `${reasonDef(h.failReason).short} · ${fmtAgo(h.failAt)}` : h.never ? 'Never synced' : `Last good pull ${fmtAgo(h.lastSuccessAt)}`}
                  trailing={h.failReason ? <Tag tone="destructive">{reasonDef(h.failReason).action === 'password' ? 'Password' : 'Failed'}</Tag> : h.fresh ? <Tag tone="success">Fresh</Tag> : !h.eligible ? <Tag>Off</Tag> : <Tag tone="warning">Stale</Tag>} />
              ))}
            </ListGroup>
          )}
        </>
      ) : (
        runs.isLoading ? <SkeletonList rows={5} /> : !(runs.data ?? []).length ? <EmptyState title="No run yet" /> : (
          <ListGroup label="Latest runs">
            {(runs.data ?? []).map((r) => (
              <ListRow key={r.id} chevron={false} title={fmtDateTime(r.started_at)}
                sub={`${r.mode ?? 'sync'} · ${r.clients_done ?? 0} of ${r.clients_total ?? 0} clients${r.machine ? ` · ${r.machine}` : ''}${r.ext_version ? ` · v${r.ext_version}` : ''}`}
                trailing={<Tag tone={r.status === 'done' || r.status === 'ok' ? 'success' : r.status === 'running' ? 'info' : r.status === 'failed' ? 'destructive' : 'secondary'}>{r.status ?? '—'}</Tag>} />
            ))}
          </ListGroup>
        )
      )}
      <DeskOnlyNote kind="pull" fact="Sync now, Retry and a client's portal login" />
    </PhonePage>
  );
};

// ── Autopilot (read only) ──────────────────────────────────────────────────
export const AutopilotPhone: React.FC = () => {
  const status = useAutopilotStatus();
  const s = status.data;
  const mode = runnerMode(s);
  return (
    <PhonePage title="Portal autopilot">
      <NoticesPhoneNav />
      {status.isLoadingError ? <PhoneError what="the autopilot" error={status.error} onRetry={() => status.refetch()} /> : null}
      {!s ? (status.isLoadingError ? null : <SkeletonList rows={6} />) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Tag tone={s.settings?.enabled ? 'success' : 'secondary'}>{s.settings?.enabled ? 'On' : 'Off'}</Tag>
            <Tag>{mode === 'chrome' ? 'Scheduled Chrome' : 'Office agent'}</Tag>
            {mode === 'office_agent' ? <Tag tone={s.agent_online ? 'success' : 'warning'}>{s.agent_online ? 'Agent online' : 'Agent offline'}</Tag> : null}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Fresh clients" value={`${s.freshness.fresh} of ${s.freshness.eligible}`} sub={s.freshness.never ? `${s.freshness.never} never` : undefined} />
            <KpiTile label="In the queue" value={s.queue.queued + s.queue.retrying + s.queue.running} sub={s.queue.waiting_captcha + s.queue.needs_human ? `${s.queue.waiting_captcha + s.queue.needs_human} need a person` : undefined} />
            <KpiTile label="Done today" value={s.today.succeeded} sub={s.today.failed ? `${s.today.failed} failed` : undefined} />
            <KpiTile label="CAPTCHAs today" value={s.today.captchas_typed} />
          </div>
          {s.failures.length ? (
            <ListGroup label="Runs to retry">
              {s.failures.map((g) => <ListRow key={g.reason} chevron={false} title={reasonDef(g.reason).label} sub={g.clients.slice(0, 3).map((x) => x.name).join(', ')}
                trailing={<Tag tone="destructive">{g.count}</Tag>} />)}
            </ListGroup>
          ) : null}
          {(s.runners ?? []).length ? (
            <ListGroup label="Runners">
              {(s.runners ?? []).map((r) => <ListRow key={r.agent_id} chevron={false} title={r.label ?? r.agent_id} sub={r.kind === 'chrome' ? 'Chrome' : 'Office agent'} />)}
            </ListGroup>
          ) : null}
          <KeyValueCard title="Portal e-mails" rows={[
            { label: 'Reading', value: s.email.enabled ? 'On' : 'Off' },
            { label: 'Last read', value: s.email.last_poll_at ? fmtAgo(s.email.last_poll_at) : '—' },
            { label: 'Today', value: `${s.email.today.received} received, ${s.email.today.queued} queued` },
          ]} note={s.email.last_error ?? undefined} />
          <DeskOnlyNote kind="pull" fact="Sync now, the CAPTCHA wall, fetching a report and the queue's retries" />
        </>
      )}
    </PhonePage>
  );
};

// ── Reply Factory (numbers) ────────────────────────────────────────────────
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);

export const ReplyFactoryPhone: React.FC = () => {
  const status = useReplyFactoryStatus();
  const s = status.data;
  return (
    <PhonePage title="Reply Factory">
      <NoticesPhoneNav />
      {status.isLoadingError ? <PhoneError what="the Reply Factory numbers" error={status.error} onRetry={() => status.refetch()} /> : null}
      {!s ? (status.isLoadingError ? null : <SkeletonList rows={6} />) : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Due dates known" value={pct(s.due_coverage.share)} sub={`${s.due_coverage.covered} of ${s.due_coverage.open} open`} />
            <KpiTile label="Annexures automatic" value={pct(s.annexures.share_automatic)} sub={`${s.annexures.automatic} of ${s.annexures.target_open}`} />
            <KpiTile label="AI readings waiting" value={s.ai.queue.queued + s.ai.queue.running + s.ai.documents.queued + s.ai.documents.running} sub={`${s.ai.documents.done_today} read today`} />
            <KpiTile label="Clients with consent" value={s.ai.consent.with_consent} sub={`of ${s.ai.consent.clients}`} />
          </div>
          <KeyValueCard title="Reading" rows={[
            { label: 'Portal folders read', value: s.reading.portal_read, numeric: true },
            { label: 'Issues from the portal', value: s.reading.issues_portal, numeric: true },
            { label: 'Issues to verify', value: s.reading.issues_unverified, numeric: true },
            { label: 'Documents open over 7 days', value: s.documents.open_over_7_days, numeric: true },
          ]} />
          <KeyValueCard title="AI this month" rows={[
            { label: 'Calls', value: s.ai.month.calls, numeric: true },
            { label: 'Learning pairs chosen', value: s.ai.learning.pairs_included, numeric: true },
          ]} />
          <DeskEditNote>Notice types, reply templates and rules, the law library, the AI key, Learning and engagement letters are set on the desktop.</DeskEditNote>
        </>
      )}
    </PhonePage>
  );
};

// ── Settings ───────────────────────────────────────────────────────────────
type STab = 'issues' | 'clients' | 'hidden';

export const NoticesSettingsPhone: React.FC = () => {
  const { user, can, canAddEditClients } = useAuth();
  const canEdit = canAddEditClients();
  const qc = useQueryClient();
  const q = useClientSettings();
  const excluded = useQuery({ queryKey: ['notice-cases-excluded'], queryFn: loadExcludedCases });
  const [tab, setTab] = useState<STab>('issues');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = q.data ?? [];
  const issues = rows.filter((r) => r.portal_login_issue);
  const term = search.trim().toLowerCase();
  const shown = rows.filter((r) => !term || r.name.toLowerCase().includes(term) || (r.gstin ?? '').toLowerCase().includes(term));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notices-client-settings'] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-facts'] });
  };
  const setHandled = async (id: string, handled: boolean) => {
    setBusy(true);
    const { error } = await supabase.rpc('notices_clients_handled_set', { p_client_ids: [id], p_handled: handled });
    setBusy(false);
    if (error) { toast.error(`Could not save: ${error.message}`); return; }
    toast.success(handled ? 'Handled again: back in every list and sync.' : 'Switched off: left out of every task, list and sync.');
    refresh();
  };
  const markFixed = async (id: string, name: string) => {
    const { error } = await supabase.rpc('client_login_issue_set', { p_client_id: id, p_reason: null, p_message: null });
    if (error) { toast.error(`Could not save: ${error.message}`); return; }
    toast.success(`${name} will be synced again.`);
    refresh();
  };
  const bringBack = async (c: ExcludedCase) => {
    if (!user) return;
    try {
      await excludeCase(c.client_id, c.case_key, false, null, { id: user.id, firstName: user.firstName });
      toast.success(`${c.client_name}: the case is back in the lists.`);
      qc.invalidateQueries({ queryKey: ['notice-cases-excluded'] });
      qc.invalidateQueries({ queryKey: ['notice-case-counts'] });
      refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <PhonePage title="Notices settings">
      <NoticesPhoneNav />
      <Segmented<STab> label="Settings section" value={tab} onChange={setTab} options={[
        { key: 'issues', label: `Passwords ${issues.length || ''}`.trim() }, { key: 'clients', label: 'Clients' }, { key: 'hidden', label: `Hidden ${excluded.data?.length || ''}`.trim() },
      ]} />
      {q.isLoadingError ? <PhoneError what="the settings" error={q.error} onRetry={() => q.refetch()} /> : null}
      {tab === 'issues' ? (
        q.isLoading ? <SkeletonList rows={4} /> : issues.length === 0 ? <EmptyState title="No password issue" body="Every client with credentials is synced." /> : (
          <ListGroup label="The portal refused these logins">
            {issues.map((r) => (
              <ListRow key={r.id} title={r.name} chevron={false}
                sub={`${LOGIN_ISSUE[r.portal_login_issue ?? ''] ?? r.portal_login_issue} · ${fmtAgo(r.portal_login_issue_at)}`}
                trailing={canEdit ? <button type="button" className="h-9 rounded-lg border border-input px-3 text-[13px] font-semibold text-primary" onClick={() => void markFixed(r.id, r.name)}>Fixed</button> : undefined} />
            ))}
          </ListGroup>
        )
      ) : tab === 'clients' ? (
        <>
          <SearchField value={search} onChange={setSearch} placeholder="Client or GSTIN" />
          {q.isLoading ? <SkeletonList rows={6} /> : (
            <ListGroup label={`Clients we handle · ${rows.filter((r) => r.notices_handled).length} of ${rows.length}`}>
              {shown.slice(0, 200).map((r) => (
                <ListRow key={r.id} title={r.name} sub={`${r.gstin} · ${plural(r.open_notices, 'open notice')}`} chevron={false}
                  trailing={<Switch checked={r.notices_handled} disabled={!canEdit || busy} onCheckedChange={(v) => void setHandled(r.id, v)} aria-label={`Handle ${r.name}`} />} />
              ))}
            </ListGroup>
          )}
          {!canEdit ? <p className="px-1 text-[13px] text-muted-foreground">Changing these needs the permission to add and edit clients.</p> : null}
          <DeskEditNote>Kinds handled per client, officers, law rules and holidays are set on the desktop.</DeskEditNote>
        </>
      ) : (
        excluded.isLoading ? <SkeletonList rows={4} /> : !(excluded.data ?? []).length ? <EmptyState title="Nothing hidden" /> : (
          <ListGroup label="Hidden cases and notices">
            {(excluded.data ?? []).map((c) => (
              <ListRow key={`${c.client_id}:${c.case_key}`} title={c.client_name} chevron={false}
                sub={`${c.forms ?? c.case_key} · ${fmtDate(c.excluded_at)}${c.excluded_by_name ? ` by ${c.excluded_by_name}` : ''}${c.excluded_reason ? ` · ${c.excluded_reason}` : ''}`}
                trailing={canManageNoticeTypes(can) ? <button type="button" className="h-9 rounded-lg border border-input px-3 text-[13px] font-semibold text-primary" onClick={() => void bringBack(c)}>Bring back</button> : undefined} />
            ))}
          </ListGroup>
        )
      )}
    </PhonePage>
  );
};

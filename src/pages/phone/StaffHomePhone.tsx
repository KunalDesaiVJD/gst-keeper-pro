// Staff Home on the phone (Phase 1, board PCoDash): the period as chips, the
// four filing figures as tiles, what needs me (approvals to decide, the
// administrator's alerts for whoever holds them), then one row per return with
// its progress. Every figure is the desktop dashboard's own (StaffDashboard
// computes them and hands them in); nothing is derived again here. Filed status
// comes from the portal pull, which is desktop only.
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, Building2, CheckCheck, FileWarning, Globe2, LockOpen, UserPlus } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { APPROVAL_TABLES } from '@/lib/live/approvalTables';
import { useLiveChanges } from '@/lib/live/useLive';
import { ChipRow, DeskOnlyNote, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { countToDecide, loadApprovalInbox } from '@/lib/approvals';
import { annualAlertPath, loadAdminAlerts, type AdminAlert } from '@/lib/authSession';
import { cn } from '@/lib/utils';

export interface PhoneReturnRow { returnType: string; totalClients: number; pending: number; filed: number }

const DUE_DAY: Record<string, number> = {
  'GSTR-1': 11, 'GSTR-7': 10, 'GSTR-6': 13, 'GSTR-1 (IFF)': 13, 'GSTR-3B': 20, 'GSTR-3B (Q)': 22, 'ITC-04': 25, 'CMP-08': 18,
};

const icon = (node: React.ReactNode, tone = 'bg-primary/10 text-primary') => (
  <span className={cn('flex h-9 w-9 items-center justify-center rounded-[10px] [&>svg]:h-[18px] [&>svg]:w-[18px]', tone)}>{node}</span>
);

const Word: React.FC<{ tone: 'ok' | 'warn' | 'bad'; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={cn('rounded-md px-2 py-0.5 text-[12px] font-semibold',
    tone === 'ok' ? 'bg-success/10 text-success-strong' : tone === 'bad' ? 'bg-destructive/10 text-destructive' : 'bg-warning/15 text-foreground')}>{children}</span>
);

export const StaffHomePhone: React.FC<{
  loading: boolean;
  months: { value: string; label: string }[];
  selectedMonth: string;
  onMonth: (m: string) => void;
  metrics: { totalClients: number; pendingFilings: number; targetDueToday: number; filedThisMonth: number };
  returns: PhoneReturnRow[];
  einvoiceCount: number;
}> = ({ loading, months, selectedMonth, onMonth, metrics, returns, einvoiceCount }) => {
  const navigate = useNavigate();
  const { user, can } = useAuth();
  const [approvals, setApprovals] = useState<ReturnType<typeof countToDecide> | null>(null);
  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const showAlerts = can('view_admin_alerts');

  useEffect(() => {
    let live = true;
    const load = () => {
      loadApprovalInbox().then((r) => { if (live) setApprovals(countToDecide(r)); }).catch(() => { if (live) setApprovals(null); });
      if (showAlerts) loadAdminAlerts().then((a) => { if (live) setAlerts(a); }).catch(() => { if (live) setAlerts([]); });
    };
    load();
    return () => { live = false; };
  }, [showAlerts]);
  useLiveChanges(APPROVAL_TABLES, { own: true, minGapMs: 5_000 },
    async () => setApprovals(countToDecide(await loadApprovalInbox())));
  useLiveChanges(['admin_alerts'], { enabled: showAlerts, own: true }, async () => setAlerts(await loadAdminAlerts()));

  const today = new Date();
  const todayDay = today.getDate();
  const v = (n: number) => (loading ? '…' : n.toLocaleString('en-IN'));
  // This month and the ones before (a later month only when it is the one chosen), newest first.
  const nowKey = today.getFullYear() * 12 + today.getMonth() + 1;
  const keyOf = (v: string) => { const [m, y] = v.split('/').map(Number); return y * 12 + m; };
  const chipMonths = months.filter((m) => keyOf(m.value) <= nowKey || m.value === selectedMonth).slice(0, 9);
  /** The return's due date for the chosen period: its day in the following month. */
  const dueDate = (day: number) => { const [m, y] = selectedMonth.split('/').map(Number); return new Date(y, m, day); };
  const needs = (approvals?.toDecide ?? 0) + (showAlerts ? alerts.length : 0);

  return (
    <PhonePage title="Home"
      subtitle={`${user?.firstName ? `${user.firstName} · ` : ''}${today.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`}>
      <ChipRow label="Return period" value={selectedMonth} onChange={onMonth}
        chips={chipMonths.map((m) => ({ key: m.value, label: periodLabel(m.value) }))} />

      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label="Target due / overdue" value={v(metrics.targetDueToday)} sub="Not filed by its target day"
          className={cn(!loading && metrics.targetDueToday > 0 && 'border-destructive/40')}
          onClick={() => navigate(`/filing-status?filter=target_due_today&targetDate=${todayDay}&includeOverdue=true`)} />
        <KpiTile label="Pending filings" value={v(metrics.pendingFilings)} sub={periodLabel(selectedMonth)}
          onClick={() => navigate('/filing-status?filter=pending')} />
        <KpiTile label="Filed" value={v(metrics.filedThisMonth)} sub={periodLabel(selectedMonth)}
          onClick={() => navigate('/filing-status?filter=filed')} />
        <KpiTile label="Clients" value={v(metrics.totalClients)} sub="Registered this period" onClick={() => navigate('/clients')} />
      </div>

      {needs > 0 ? (
        <ListGroup label={`Needs you · ${needs}`} aside={approvals?.toDecide ? <button type="button" onClick={() => navigate('/approvals')} className="text-primary">All approvals</button> : undefined}>
          {approvals && approvals.toDecide > 0 ? (
            <ListRow to="/approvals" leading={icon(<CheckCheck />, 'bg-warning/15 text-foreground')}
              title={`${approvals.toDecide} approval${approvals.toDecide === 1 ? '' : 's'} to decide`}
              sub={approvals.overdue ? `${approvals.overdue} overdue` : 'Waiting for your decision'}
              trailing={approvals.overdue ? <Word tone="bad">Overdue</Word> : <Word tone="warn">Decide</Word>} />
          ) : null}
          {showAlerts ? alerts.slice(0, 4).map((a) => (
            <ListRow key={a.id}
              to={a.kind === 'new_client' && a.client_id ? `/edit-client/${a.client_id}` : a.kind === 'new_user' ? '/user-control' : a.kind === 'annual_lock' ? annualAlertPath(a) : '/user-control?tab=security'}
              leading={icon(a.kind === 'new_client' ? <Building2 /> : a.kind === 'new_user' ? <UserPlus /> : a.kind === 'annual_lock' ? <LockOpen /> : <Globe2 />,
                a.kind === 'annual_lock' ? 'bg-destructive/10 text-destructive' : a.kind === 'many_ips' ? 'bg-warning/15 text-foreground' : undefined)}
              title={a.title} sub={a.detail ?? new Date(a.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} />
          )) : null}
          {showAlerts && alerts.length > 4 ? (
            <ListRow to="/dashboard" leading={icon(<BellRing />)} title={`${alerts.length - 4} more alerts`} sub="Mark them seen on the desktop dashboard" chevron={false} />
          ) : null}
        </ListGroup>
      ) : null}

      <ListGroup label={`Filing · ${periodLabel(selectedMonth)}`}>
        {loading && !returns.length ? <SkeletonList rows={4} className="rounded-none border-0" /> : returns.length === 0 ? (
          <ListRow title="No returns this period" sub="No client files a return for this period" chevron={false} />
        ) : returns.map((r) => {
          const due = DUE_DAY[r.returnType];
          const word = r.pending === 0 ? <Word tone="ok">All filed</Word>
            : <Word tone={due && today >= dueDate(due + 1) ? 'bad' : 'warn'}>{r.pending} to file</Word>;
          return (
            <ListRow key={r.returnType} to="/filing-status" title={r.returnType}
              sub={`${r.filed} / ${r.totalClients} filed${due ? ` · due ${dueDate(due).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`} trailing={word} />
          );
        })}
      </ListGroup>

      {einvoiceCount > 0 ? (
        <ListGroup>
          <ListRow to="/clients?einvoice=approaching" leading={icon(<FileWarning />, 'bg-warning/15 text-foreground')}
            title="E-invoice threshold" sub={`${einvoiceCount} client${einvoiceCount === 1 ? '' : 's'} near or above the ₹5 crore limit`} />
        </ListGroup>
      ) : null}

      <DeskOnlyNote kind="pull" fact="Filed status comes from that pull." />
    </PhonePage>
  );
};

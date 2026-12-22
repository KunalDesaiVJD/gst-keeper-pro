// My work (/my-work; phone app Phase 1, board PCoWork): what is on me, one
// queue grouped by due: notices assigned to me, GSTR-9 workings waiting on me,
// approvals I may decide, items returned to me, my own task reminders. The
// phone's "My work" tab; on the desktop the same list in a simple page.
// Approvals decide in place (the same approval_decide the Approvals page
// uses) and a task is marked done in place; everything else opens its screen.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { APPROVAL_TABLES } from '@/lib/live/approvalTables';
import { useLiveChanges } from '@/lib/live/useLive';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, CheckCheck, Inbox, RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useDevice } from '@/lib/device';
import { useSignoffActor } from '@/components/gstr9/signoff/useSignoffActor';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_PAGE } from '@/components/workspace/theme';
import { ActionSheet, ChipRow, DecisionSheet, EmptyState, ListGroup, ListRow, PhonePage, SkeletonList, type Chip } from '@/components/phone';
import { decideApproval } from '@/lib/approvals';
import { istToday } from '@/lib/noticeFacts';
import {
  loadMyWork, markTaskDone, workGroupOf, WORK_GROUP_LABEL, WORK_TAG,
  type MyWork, type WorkGroup, type WorkItem, type WorkKind,
} from '@/lib/myWork';
import { cn } from '@/lib/utils';

type Filter = 'all' | WorkKind;
const GROUP_ORDER: WorkGroup[] = ['overdue', 'today', 'week', 'later', 'undated'];

const TAG_TONE: Record<WorkKind, string> = {
  notice: 'bg-primary/10 text-primary',
  annual: 'bg-info/10 text-info',
  approval: 'bg-warning/15 text-warning',
  returned: 'bg-destructive/10 text-destructive',
  task: 'bg-muted text-foreground/80',
};

/** The leading date chip: "2d" late, "Today", "Mon", "17 Dec", or the kind's initial. */
function leadOf(i: WorkItem, today: string): { text: string; late: boolean } {
  if (!i.due) return { text: WORK_TAG[i.kind].slice(0, 3), late: i.overdue };
  const [y, m, d] = i.due.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  if (days < 0) return { text: `${-days}d`, late: true };
  if (days === 0) return { text: 'Today', late: false };
  if (days < 7) return { text: new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short' }), late: false };
  return { text: new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }), late: false };
}

const Lead: React.FC<{ i: WorkItem; today: string }> = ({ i, today }) => {
  const l = leadOf(i, today);
  return (
    <span className={cn('flex h-10 w-11 items-center justify-center rounded-[10px] text-[12px] font-semibold tabular-nums',
      l.late ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary')}>{l.text}</span>
  );
};

const Tag: React.FC<{ kind: WorkKind }> = ({ kind }) => (
  <span className={cn('rounded-md px-1.5 py-0.5 text-[11px] font-semibold', TAG_TONE[kind])}>{WORK_TAG[kind]}</span>
);

function useMyWork() {
  const me = useSignoffActor();
  const [work, setWork] = useState<MyWork | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try { setWork(await loadMyWork(me)); } finally { setBusy(false); }
  }, [me]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['gst_notices', 'staff_task_reminders', ...APPROVAL_TABLES],
    { own: true, minGapMs: 15_000 }, async () => setWork(await loadMyWork(me)));
  return { me, work, busy, load };
}

const MyWorkPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { me, work, busy, load } = useMyWork();
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<WorkItem | null>(null);
  const [decide, setDecide] = useState<{ item: WorkItem; approve: boolean } | null>(null);
  const today = istToday();

  const items = useMemo(() => work?.items ?? [], [work]);
  const shown = useMemo(() => items.filter((i) => filter === 'all' || i.kind === filter), [items, filter]);
  const groups = useMemo(() => {
    const g = new Map<WorkGroup, WorkItem[]>();
    for (const i of shown) {
      const k = workGroupOf(i, today);
      g.set(k, [...(g.get(k) ?? []), i]);
    }
    return GROUP_ORDER.filter((k) => g.has(k)).map((k) => ({ key: k, items: g.get(k) as WorkItem[] }));
  }, [shown, today]);

  const count = (k: WorkKind) => items.filter((i) => i.kind === k).length;
  const chips: Chip<Filter>[] = [
    { key: 'all', label: 'All', count: items.length },
    ...(['notice', 'annual', 'approval', 'returned', 'task'] as WorkKind[])
      .filter((k) => count(k) > 0)
      .map((k) => ({ key: k as Filter, label: k === 'notice' ? 'Notices' : k === 'annual' ? 'Annual' : k === 'approval' ? 'Approvals' : k === 'returned' ? 'Returned' : 'Tasks', count: count(k) })),
  ];

  const tap = (i: WorkItem) => (i.approval || i.taskId ? setOpen(i) : navigate(i.to));

  const doneTask = async (i: WorkItem) => {
    if (!i.taskId || !user) return;
    try {
      await markTaskDone(i.taskId, user.id);
      toast.success('Marked done.');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
    }
  };

  const runDecision = async (reason: string) => {
    if (!decide?.item.approval) return;
    try {
      const r = await decideApproval(decide.item.approval, decide.approve, reason || undefined);
      if (r.status === 'failed') toast.error(`Not applied: ${r.error ?? 'the action failed'}. Nothing was changed.`);
      else toast.success(decide.approve ? 'Approved.' : 'Rejected.');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
      throw e;
    }
  };

  const list = (
    <>
      {work?.problems.length ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-[13px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-none text-warning" aria-hidden />
          <span>{work.problems.join(' ')}</span>
        </div>
      ) : null}
      {items.length > 0 ? <ChipRow<Filter> chips={chips} value={filter} onChange={setFilter} label="Show" /> : null}
      {!work ? <SkeletonList rows={6} /> : items.length === 0 ? (
        <EmptyState icon={<CheckCheck className="h-6 w-6" />} title="All clear"
          body={me.isStaff ? 'Nothing is waiting on you: no notice assigned to you is open, no working or approval waits for you, and your task list is done.' : 'My work is for staff.'} />
      ) : groups.map((g) => (
        <ListGroup key={g.key} label={`${WORK_GROUP_LABEL[g.key]} · ${g.items.length}`}>
          {g.items.map((i) => (
            <ListRow key={i.key} onClick={() => tap(i)} leading={<Lead i={i} today={today} />}
              title={i.title} sub={i.sub} trailing={<Tag kind={i.kind} />} />
          ))}
        </ListGroup>
      ))}
    </>
  );

  const sheets = (
    <>
      <ActionSheet open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }} title={open?.title ?? ''} description={open?.sub}
        groups={open ? [{
          key: 'act',
          items: [
            ...(open.approval?.can_decide ? [
              { key: 'approve', label: 'Approve', onSelect: () => setDecide({ item: open, approve: true }) },
              { key: 'reject', label: 'Reject', destructive: true, onSelect: () => setDecide({ item: open, approve: false }) },
            ] : []),
            ...(open.taskId ? [{ key: 'done', label: 'Mark done', onSelect: () => void doneTask(open) }] : []),
            { key: 'open', label: open.approval ? 'Open in Approvals' : 'Open my task list', onSelect: () => navigate(open.approval ? open.to : '/dashboard') },
          ],
        }] : []} />
      <DecisionSheet open={!!decide} onOpenChange={(o) => { if (!o) setDecide(null); }}
        title={decide?.approve ? 'Approve this request?' : 'Reject this request?'}
        summary={decide ? <>{decide.item.title}<br /><span className="text-[13px] text-muted-foreground">{decide.item.sub}</span></> : null}
        confirmLabel={decide?.approve ? 'Approve' : 'Reject'} destructive={!decide?.approve}
        reasonLabel={decide?.approve ? 'Note' : 'Reason'} reasonRequired={!decide?.approve}
        onConfirm={runDecision} />
    </>
  );

  const refresh = (
    <button type="button" onClick={() => void load()} disabled={busy} aria-label="Refresh"
      className="flex h-11 w-11 items-center justify-center rounded-full text-primary disabled:opacity-50">
      <RefreshCw className={cn('h-5 w-5', busy && 'animate-spin')} aria-hidden />
    </button>
  );

  if (isPhoneLayout) {
    return (
      <PhonePage title="My work" action={refresh}
        subtitle={work ? `${items.length} item${items.length === 1 ? '' : 's'} on you · ${items.filter((i) => workGroupOf(i, today) === 'overdue').length} overdue` : 'Loading what is on you'}>
        {list}
        {sheets}
      </PhonePage>
    );
  }

  return (
    <div className={cn(WS_PAGE, 'mx-auto max-w-3xl')}>
      <PageHeader compact title="My work" subtitle="Notices assigned to you, GSTR-9 workings and approvals waiting on you, items returned to you and your tasks"
        icon={<Inbox />} actions={refresh} />
      <div className="flex flex-col gap-3">{list}</div>
      {sheets}
    </div>
  );
};

export default MyWorkPage;

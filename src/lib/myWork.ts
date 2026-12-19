// My work (phone app Phase 1, 19 Dec 2026; board PCoWork): one queue of what
// is on the signed-in staff member, read from the places that already own it.
// Nothing here decides anything new: each source keeps its own rules.
//
// - Notices assigned to me: notice_facts (the canonical set), open, by
//   effective_due (assign_to_user_id = me).
// - GSTR-9 / 9C workings waiting on me (prepare, verify, review & lock) and
//   those returned to me for changes: annual_return_periods through the
//   sign-off rules of src/lib/gstr9/signoffFlow.ts (isWaitingOnMe).
// - Approvals I may decide now (approval_inbox, box to_decide), and my own
//   requests rejected or failed in the last 14 days (returned to me).
// - My own task reminders not done (staff_task_reminders, private to me).
//
// A source that cannot be read is named in `problems`, never silently left out.
import { supabase } from '@/integrations/supabase/client';
import { loadApprovalInbox, isOverdue as approvalOverdue, MODULE_LABEL, type ApprovalItem } from '@/lib/approvals';
import { noticeCaseHref } from '@/lib/noticeCases';
import { istToday } from '@/lib/noticeFacts';
import { PERIOD_COLUMNS } from '@/lib/gstr9/store';
import { currentStep, isWaitingOnMe, toSignoffState, type SignoffActor, type SignoffPeriod } from '@/lib/gstr9/signoffFlow';
import { listTaskReminders, updateTaskReminder } from '@/lib/taskReminders';

export type WorkKind = 'notice' | 'annual' | 'approval' | 'returned' | 'task';

export interface WorkItem {
  key: string;
  kind: WorkKind;
  /** What to do, as a verb phrase: "Reply to DRC-01A", "Verify GSTR-9 working". */
  title: string;
  /** Client and the one fact that matters: "Falcon Logistics · was due 17 Dec". */
  sub: string;
  clientName: string | null;
  /** yyyy-mm-dd (IST) when known. */
  due: string | null;
  overdue: boolean;
  /** Module tag shown on the row. */
  tag: string;
  /** Where the work is done. */
  to: string;
  /** The approval row, for deciding in place. */
  approval?: ApprovalItem;
  /** The task reminder id, for marking it done in place. */
  taskId?: string;
}

export interface MyWork { items: WorkItem[]; problems: string[] }

export const WORK_TAG: Record<WorkKind, string> = {
  notice: 'Notices',
  annual: 'Annual',
  approval: 'Approval',
  returned: 'Returned',
  task: 'Task',
};

const day = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
};

/** "17 Dec" (this year) or "17 Dec 2025". */
export const shortDay = (ymd: string | null): string => {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const thisYear = new Date().getFullYear() === y;
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) });
};

async function noticesOnMe(meId: string): Promise<WorkItem[]> {
  const { data, error } = await supabase
    .from('notice_facts')
    .select('id, client_id, client_name, case_id, category, form_label, form_code, notice_type, effective_due, is_overdue, stage_label')
    .eq('assign_to_user_id', meId)
    .eq('is_open', true)
    .order('effective_due', { ascending: true, nullsFirst: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []).filter((n) => n.id).map((n) => {
    const due = day(n.effective_due);
    const form = n.form_label || n.form_code || n.notice_type || 'notice';
    const overdue = !!n.is_overdue;
    return {
      key: `notice:${n.id}`,
      kind: 'notice' as const,
      title: `Work on ${form}`,
      sub: [n.client_name, due ? `${overdue ? 'was due' : 'due'} ${shortDay(due)}` : n.stage_label].filter(Boolean).join(' · '),
      clientName: n.client_name,
      due,
      overdue,
      tag: WORK_TAG.notice,
      to: noticeCaseHref({ id: n.id as string, client_id: n.client_id, case_id: n.case_id, category: n.category }),
    };
  });
}

const STEP_VERB: Record<string, string> = { prepare: 'Prepare', verify: 'Verify', review: 'Review & lock' };

async function annualOnMe(me: SignoffActor): Promise<WorkItem[]> {
  const id = me.id;
  const { data, error } = await supabase
    .from('annual_return_periods')
    .select(`client_id, financial_year, ${PERIOD_COLUMNS.replace(/,\s*payables_at_lock/, '')}`)
    .or(`preparer_id.eq.${id},verifier_id.eq.${id},reviewer_id.eq.${id},returned_to_user_id.eq.${id}`)
    .neq('status', 'locked')
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as (SignoffPeriod & { client_id: string; financial_year: string })[];
  const mine = rows
    .map((p) => ({ p, s: toSignoffState(p, { sheets: p.status === 'in_progress' ? 1 : 0 }) }))
    .filter(({ s }) => isWaitingOnMe(s, me));
  if (!mine.length) return [];
  const ids = [...new Set(mine.map(({ p }) => p.client_id))];
  const { data: cl } = await supabase.from('clients').select('id, name').in('id', ids);
  const names = new Map((cl ?? []).map((c) => [c.id as string, c.name as string]));
  return mine.map(({ p, s }) => {
    const step = currentStep(s) ?? 'prepare';
    const returned = s.stage === 'sent_back';
    const name = names.get(p.client_id) ?? null;
    return {
      key: `annual:${p.client_id}:${p.financial_year}`,
      kind: returned ? 'returned' as const : 'annual' as const,
      title: returned ? `Fix GSTR-9 working` : `${STEP_VERB[step]} GSTR-9 working`,
      sub: [name, `FY ${p.financial_year}`, returned && s.returned?.by ? `returned by ${s.returned.by}` : null].filter(Boolean).join(' · '),
      clientName: name,
      // Workings carry no due date of their own: the row sorts by when it came to me.
      due: null,
      overdue: false,
      tag: returned ? WORK_TAG.returned : WORK_TAG.annual,
      to: `/annual-return?client=${p.client_id}&fy=${encodeURIComponent(p.financial_year)}`,
    };
  });
}

async function approvalsOnMe(meId: string): Promise<WorkItem[]> {
  const inbox = await loadApprovalInbox();
  const now = Date.now();
  const cutoff = now - 14 * 86_400_000;
  const out: WorkItem[] = [];
  for (const i of inbox) {
    const mod = MODULE_LABEL[i.module] ?? i.module;
    if (i.box === 'to_decide' && i.status === 'pending' && i.can_decide) {
      const due = day(i.due_at);
      out.push({
        key: `approval:${i.request_id ?? `${i.action}:${i.ref_id}`}`,
        kind: 'approval',
        title: i.title || i.action_label,
        sub: [i.client_name, mod, i.requested_by_name ? `asked by ${i.requested_by_name}` : null].filter(Boolean).join(' · '),
        clientName: i.client_name,
        due,
        overdue: approvalOverdue(i, now),
        tag: WORK_TAG.approval,
        to: i.link ?? '/approvals',
        approval: i,
      });
    } else if (i.box === 'mine' && (i.status === 'rejected' || i.status === 'failed') && i.requested_by === meId
      && i.decided_at && new Date(i.decided_at).getTime() >= cutoff) {
      out.push({
        key: `returned:${i.request_id ?? `${i.action}:${i.ref_id}`}`,
        kind: 'returned',
        title: `${i.status === 'failed' ? 'Failed' : 'Rejected'}: ${i.title || i.action_label}`,
        sub: [i.client_name, i.decision_note ? `“${i.decision_note}”` : i.decided_by_name ? `by ${i.decided_by_name}` : null].filter(Boolean).join(' · '),
        clientName: i.client_name,
        due: null,
        overdue: false,
        tag: WORK_TAG.returned,
        to: i.link ?? '/approvals',
      });
    }
  }
  return out;
}

async function tasksOnMe(meId: string): Promise<WorkItem[]> {
  const rows = await listTaskReminders(meId);
  const today = istToday();
  return rows
    .filter((r) => !r.is_done && (r.task || '').trim())
    .map((r) => ({
      key: `task:${r.id}`,
      kind: 'task' as const,
      title: r.task.trim(),
      sub: [r.client?.trim() || null, r.deadline ? `${r.deadline < today ? 'was due' : 'due'} ${shortDay(r.deadline)}` : r.reminder_frequency || null]
        .filter(Boolean).join(' · '),
      clientName: r.client?.trim() || null,
      due: r.deadline,
      overdue: !!r.deadline && r.deadline < today,
      tag: WORK_TAG.task,
      to: '/dashboard',
      taskId: r.id,
    }));
}

/** Everything on me now, overdue first, then by due date; undated last. */
export async function loadMyWork(me: SignoffActor): Promise<MyWork> {
  if (!me.id || !me.isStaff) return { items: [], problems: [] };
  const sources: [string, Promise<WorkItem[]>][] = [
    ['Notices', noticesOnMe(me.id)],
    ['GSTR-9 workings', annualOnMe(me)],
    ['Approvals', approvalsOnMe(me.id)],
    ['My tasks', tasksOnMe(me.id)],
  ];
  const settled = await Promise.allSettled(sources.map(([, p]) => p));
  const items: WorkItem[] = [];
  const problems: string[] = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') items.push(...r.value);
    else problems.push(`${sources[i][0]} could not be read: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
  });
  items.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due) return -1;
    if (b.due) return 1;
    return a.title.localeCompare(b.title);
  });
  return { items, problems };
}

export type WorkGroup = 'overdue' | 'today' | 'week' | 'later' | 'undated';
export const WORK_GROUP_LABEL: Record<WorkGroup, string> = {
  overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', undated: 'No due date',
};

/** Which due group an item falls in (IST days). */
export function workGroupOf(i: WorkItem, today = istToday()): WorkGroup {
  if (i.overdue || (i.due && i.due < today)) return 'overdue';
  if (!i.due) return 'undated';
  if (i.due === today) return 'today';
  const [y, m, d] = today.split('-').map(Number);
  const wk = new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10);
  return i.due <= wk ? 'week' : 'later';
}

/** Marks one of my task reminders done (the same write as the dashboard's Task Reminder). */
export const markTaskDone = (taskId: string, meId: string) => updateTaskReminder(taskId, meId, { is_done: true });

// GST data reminders: data access for the GST Reminders page. The date rules
// live in supabase/functions/_shared/reminderPlan.ts (shared with the daily
// job queue-gst-reminders, so the page shows exactly what the job will do).
import { supabase } from '@/integrations/supabase/client';
import { STEP_TEMPLATE, type PeriodPlanRow, type StandardScheduleRow } from '../../supabase/functions/_shared/reminderPlan.ts';

export * from '../../supabase/functions/_shared/reminderPlan.ts';

/** One reminder row of email_outbox, as the page needs it. */
export interface ReminderSent {
  id: string;
  client_id: string;
  return_type: string;
  period_month: string;
  reminder_step: number | null;
  status: string;
  created_at: string;
  sent_at: string | null;
}

/** A row as the screen opened it (its updated_at guards the save), or undefined when there was none. */
export type Stamped = object | undefined;
const stampOf = (was: Stamped) => (was as { updated_at?: string } | undefined)?.updated_at;
const movedOn = (what: string) => new Error(`${what} ${what.startsWith('This') ? 'was' : 'were'} changed by someone else after you opened ${what.startsWith('This') ? 'it' : 'them'}, so nothing was written over. Look at the latest, then make your change again.`);

/** Saved only while the row is as the screen opened it: a newer one is never written over. */
async function saveAsOpened(table: string, key: Record<string, string | number>, values: object, was: Stamped, what: string): Promise<void> {
  if (!was) {
    const { error } = await supabase.from(table as never).insert({ ...key, ...values } as never);
    if (error?.code === '23505') throw movedOn(what);
    if (error) throw new Error(friendlyCheck(error.message));
    return;
  }
  const { updated_at: _stamp, ...rest } = values as { updated_at?: string };
  const { data, error } = await supabase.from(table as never).update(rest as never).match({ ...key, updated_at: stampOf(was) }).select(Object.keys(key)[0]);
  if (error) throw new Error(friendlyCheck(error.message));
  if (!data?.length) throw movedOn(what);
}
async function clearAsOpened(table: string, key: Record<string, string | number>, was: Stamped, what: string): Promise<void> {
  const { data, error } = await supabase.from(table as never).delete().match({ ...key, updated_at: stampOf(was) }).select(Object.keys(key)[0]);
  if (error) throw new Error(error.message);
  if (!data?.length) throw movedOn(what);
}

export async function loadStandardSchedule(): Promise<StandardScheduleRow[]> {
  const { data, error } = await supabase.from('return_reminder_schedules').select('*');
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as StandardScheduleRow[];
}

export async function saveStandardSchedule(changes: { row: StandardScheduleRow; was: Stamped }[], userId: string | null): Promise<void> {
  for (const { row, was } of changes) {
    await saveAsOpened('return_reminder_schedules', { return_type: row.return_type }, { ...row, updated_by: userId }, was, `The standard dates of ${row.return_type}`);
  }
}

export async function loadPeriodPlans(periods: string[]): Promise<PeriodPlanRow[]> {
  const { data, error } = await supabase.from('reminder_period_plans' as never).select('*').in('period_month', periods);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PeriodPlanRow[];
}

export async function savePeriodPlan(row: PeriodPlanRow, user: { id: string | null; name: string | null }, was: Stamped): Promise<void> {
  await saveAsOpened('reminder_period_plans', { period_month: row.period_month, return_type: row.return_type },
    { ...row, updated_by: user.id, updated_by_name: user.name }, was, `The ${row.return_type} dates of this period`);
}

/** Back to the standard schedule for this period and return. */
export async function clearPeriodPlan(period: string, returnType: string, was: Stamped): Promise<void> {
  await clearAsOpened('reminder_period_plans', { period_month: period, return_type: returnType }, was, `The ${returnType} dates of this period`);
}

/** A reminder e-mail's subject and wording ({{variables}} as in the templates). */
export interface ReminderEmail { subject: string; body: string }
export interface PeriodEmailRow extends ReminderEmail {
  period_month: string;
  return_type: string;
  step: 1 | 2 | 3;
  updated_at?: string;
  updated_by_name?: string | null;
}

/** The reminder templates (reminder_1, reminder_2, reminder_final) by step. */
export async function loadReminderTemplates(): Promise<Record<1 | 2 | 3, (ReminderEmail & { is_active: boolean }) | null>> {
  const { data, error } = await supabase.from('email_templates').select('key, subject, body, is_active').in('key', Object.values(STEP_TEMPLATE));
  if (error) throw new Error(error.message);
  const by = new Map((data ?? []).map((t) => [t.key as string, t]));
  const one = (s: 1 | 2 | 3) => {
    const t = by.get(STEP_TEMPLATE[s]);
    return t ? { subject: t.subject ?? '', body: t.body ?? '', is_active: t.is_active !== false } : null;
  };
  return { 1: one(1), 2: one(2), 3: one(3) };
}

/** E-mails written for one period in place of the template. */
export async function loadPeriodEmails(periods: string[]): Promise<PeriodEmailRow[]> {
  const { data, error } = await supabase.from('reminder_period_emails' as never).select('*').in('period_month', periods);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PeriodEmailRow[];
}

export async function savePeriodEmail(row: PeriodEmailRow, user: { id: string | null; name: string | null }, was: Stamped): Promise<void> {
  await saveAsOpened('reminder_period_emails', { period_month: row.period_month, return_type: row.return_type, step: row.step },
    { subject: row.subject, body: row.body, updated_by: user.id, updated_by_name: user.name }, was, 'This e-mail');
}

/** Back to the template for this period, return and step. */
export async function clearPeriodEmail(period: string, returnType: string, step: 1 | 2 | 3, was: Stamped): Promise<void> {
  await clearAsOpened('reminder_period_emails', { period_month: period, return_type: returnType, step }, was, 'This e-mail');
}

export async function loadRemindersFor(periods: string[]): Promise<ReminderSent[]> {
  const out: ReminderSent[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('email_outbox')
      .select('id, client_id, return_type, period_month, reminder_step, status, created_at, sent_at')
      .eq('kind', 'reminder')
      .in('period_month', periods)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as ReminderSent[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export interface QueueItem {
  client_id: string;
  client_name: string;
  to_email: string;
  return_type: string;
  period: string;
  step: number | null;
  template: string | null;
  custom?: 'period' | 'once';
  due_date: string;
  result: 'queued' | 'would_queue' | 'skipped';
  reason?: string;
}
export interface QueueResult {
  mode: 'due' | 'now';
  dryRun: boolean;
  today: string;
  periods: string[];
  queued: number;
  would_queue: number;
  skipped: number;
  items: QueueItem[];
}

/** Calls queue-gst-reminders: today's due reminders, or one reminder now. */
export async function queueReminders(body: {
  mode: 'due' | 'now';
  period: string;
  step?: 1 | 2 | 3;
  returnTypes?: string[];
  clientIds?: string[];
  dryRun?: boolean;
  staffName?: string | null;
  /** Send now only: this send's own subject and wording instead of the template. */
  customEmail?: ReminderEmail | null;
}): Promise<QueueResult> {
  const { data, error } = await supabase.functions.invoke('queue-gst-reminders', { body });
  if (error) throw new Error(error.message);
  const r = (data ?? {}) as Partial<QueueResult> & { error?: string };
  if (r.error) throw new Error(r.error);
  return { mode: body.mode, dryRun: !!body.dryRun, today: '', periods: [body.period], queued: 0, would_queue: 0, skipped: 0, items: [], ...r } as QueueResult;
}

/** Stops queued e-mails (status pending → cancelled); a cancelled reminder is never queued again. */
export async function cancelQueued(ids: string[], who: string | null): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('email_outbox')
      .update({ status: 'cancelled', error: `Cancelled by ${who || 'staff'} on the GST Reminders page` })
      .in('id', ids.slice(i, i + 200))
      .eq('status', 'pending')
      .select('id');
    if (error) throw new Error(error.message);
    n += data?.length ?? 0;
  }
  return n;
}

function friendlyCheck(msg: string): string {
  if (/reminder_period_plans_dates|return_reminder_schedules_order/.test(msg)) {
    return 'The dates are not in order: each reminder must come after the one before, none before the period starts and none after the due date.';
  }
  return msg;
}

/** Sends the queued e-mails now instead of waiting up to 15 minutes (send-gst-email). */
export async function sendQueuedNow(): Promise<{ sent: number; failed: number }> {
  const { data, error } = await supabase.functions.invoke('send-gst-email', { body: {} });
  if (error) throw new Error(error.message);
  const r = (data ?? {}) as { sent?: number; failed?: number };
  return { sent: r.sent ?? 0, failed: r.failed ?? 0 };
}

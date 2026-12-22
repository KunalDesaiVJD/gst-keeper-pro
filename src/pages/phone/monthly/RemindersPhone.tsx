// GST reminders on the phone (Phase 3, board PGbRemind): one card per return
// with its three steps for the period (the same plan the daily job follows,
// resolvePlan in supabase/functions/_shared/reminderPlan.ts), and the outbox
// with Send queued now and Cancel a queued e-mail for a holder of Send client
// e-mails. Client e-mails go through the outbox, never the portal. Moving a
// period's dates and the wording stay on the desktop.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { prettyPeriod } from '@/lib/gstReminders';
import {
  PLAN_RETURN_TYPES, STEPS, STEP_LABEL, cancelQueued, currentReturnPeriod, formatDate, loadPeriodPlans, loadRemindersFor,
  loadStandardSchedule, resolvePlan, returnFiledForPeriod, sendQueuedNow, shiftPeriod, todayIST,
  type PeriodPlanRow, type ReminderSent, type StandardScheduleRow,
} from '@/lib/reminderPlans';
import type { OutboxRow } from '@/components/reminders/OutboxTab';
import { ActionBar, ActionSheet, ChipRow, DecisionSheet, EmptyState, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { Pill, whenLabel, type Tone } from './common';

const NO_SEND = 'Needs the Send client e-mails permission.';
const STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'Queued', tone: 'warn' }, sending: { label: 'Sending', tone: 'warn' }, sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' }, skipped: { label: 'Skipped', tone: 'neutral' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
  preview: { label: 'Preview', tone: 'info' },
};

const RemindersPhone: React.FC = () => {
  const { user, canSendClientEmails } = useAuth();
  const canSend = canSendClientEmails();
  const [view, setView] = useState<'dates' | 'outbox'>('dates');
  const [rows, setRows] = useState<OutboxRow[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);

  const load = useCallback(async (quiet = false) => {
    const [{ data: outbox, error: oe }, { data: clients, error: ce }] = await Promise.all([
      supabase.from('email_outbox')
        .select('id, client_id, to_email, kind, return_type, period_month, subject, status, error, reminder_step, created_at, sent_at')
        .order('created_at', { ascending: false }).limit(400),
      supabase.from('clients').select('id, name'),
    ]);
    if (quiet && (oe || ce)) throw oe ?? ce;
    setRows((outbox ?? []) as OutboxRow[]);
    setNames(Object.fromEntries((clients ?? []).map((c) => [c.id as string, c.name as string])));
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['email_outbox', 'clients'], { minGapMs: 5_000 }, () => load(true));

  const queued = (rows ?? []).filter((r) => r.status === 'pending').length;
  const send = async () => {
    if (!canSend) { toast.error(NO_SEND); return; }
    setSending(true);
    try {
      const r = await sendQueuedNow();
      if (!r.sent && !r.failed) toast.info('Nothing queued to send.');
      else toast.success(`Sent ${r.sent}${r.failed ? ` · ${r.failed} failed` : ''}.`);
    } catch (e) { toast.error(`Send failed: ${(e as Error).message}`); }
    setSending(false);
    void load();
  };

  return (
    <PhonePage title="GST reminders" subtitle="Data requests and filing confirmations"
      actionBar={canSend && queued ? <ActionBar primary={{ label: `Send ${queued} queued now`, onClick: () => void send(), busy: sending }} /> : undefined}>
      <Segmented label="Reminders" value={view} onChange={(k) => setView(k as typeof view)} options={[{ key: 'dates', label: 'Reminder dates' }, { key: 'outbox', label: `Outbox${queued ? ` · ${queued}` : ''}` }]} />
      {view === 'dates' ? <DatesView /> : <OutboxView rows={rows} names={names} canSend={canSend} who={user?.firstName ?? null} onChanged={() => void load()} />}
    </PhonePage>
  );
};

const DatesView: React.FC = () => {
  const [period, setPeriod] = useState(currentReturnPeriod());
  const [data, setData] = useState<{ standard: StandardScheduleRow[]; plans: PeriodPlanRow[]; sent: ReminderSent[] } | null>(null);
  const seq = useRef(0);
  const load = async (quiet: boolean) => {
    const mine = ++seq.current;
    if (!quiet) setData(null);
    try {
      const [standard, plans, sent] = await Promise.all([loadStandardSchedule(), loadPeriodPlans([period]), loadRemindersFor([period])]);
      if (mine === seq.current) setData({ standard, plans, sent });
    } catch (e) {
      if (quiet) throw e;
      if (mine !== seq.current) return;
      toast.error(`Could not load the reminder dates: ${(e as Error).message}`);
      setData({ standard: [], plans: [], sent: [] });
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the period decides
  useEffect(() => { void load(false); }, [period]);
  useLiveChanges(['return_reminder_schedules', 'reminder_period_plans', 'email_outbox'], { period, minGapMs: 5_000 }, () => load(true));
  const today = todayIST();
  const cards = useMemo(() => (data ? PLAN_RETURN_TYPES.filter((rt) => returnFiledForPeriod(rt, period))
    .map((rt) => ({ rt, plan: resolvePlan(period, rt, data.standard, data.plans) })) : []), [data, period]);
  // Queued / sent per step, on or after that step's date (as the desktop counts them).
  const count = (rt: string, step: 1 | 2 | 3, from: string | null) => {
    let sent = 0; let queued = 0;
    for (const r of data?.sent ?? []) {
      if (r.return_type !== rt || r.reminder_step !== step || r.status === 'cancelled') continue;
      if (from && todayIST(new Date(r.created_at).getTime()) < from) continue;
      if (r.status === 'sent') sent++; else if (r.status === 'pending' || r.status === 'sending') queued++;
    }
    return { sent, queued };
  };
  return (
    <>
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Previous period" onClick={() => setPeriod(shiftPeriod(period, -1))} className="flex h-11 w-11 items-center justify-center rounded-xl border border-input bg-card"><ChevronLeft className="h-5 w-5" /></button>
        <div className="flex-1 text-center text-[15px] font-semibold">{prettyPeriod(period)} returns</div>
        <button type="button" aria-label="Next period" onClick={() => setPeriod(shiftPeriod(period, 1))} className="flex h-11 w-11 items-center justify-center rounded-xl border border-input bg-card"><ChevronRight className="h-5 w-5" /></button>
      </div>
      {!data ? <SkeletonList rows={4} /> : cards.map(({ rt, plan }) => (
        <section key={rt} className="rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 text-[15px] font-semibold">{rt}</h2>
            <Pill tone="neutral">{plan?.source === 'period' ? 'Own dates' : 'Standard'}</Pill>
            {plan ? <span className="text-[13px] text-muted-foreground">Due {formatDate(plan.dueDate)}</span> : null}
          </div>
          {plan ? (
            <div className="mt-2 grid grid-cols-3 gap-2">
              {STEPS.map((st) => {
                const d = plan.dates[st];
                const c = count(rt, st, d);
                const word = !d ? 'Not sent' : c.sent || c.queued ? [c.sent ? `Sent ${c.sent}` : '', c.queued ? `${c.queued} queued` : ''].filter(Boolean).join(' · ') : d === today ? 'Today' : d < today ? 'None' : 'Not yet';
                return (
                  <div key={st} className="rounded-lg bg-muted/60 px-2 py-1.5">
                    <div className="text-[11px] font-medium text-muted-foreground">{STEP_LABEL[st].replace(' reminder', '')}</div>
                    <div className="text-[13px] font-semibold tabular-nums">{d ? formatDate(d) : '—'}</div>
                    <div className="truncate text-[11px]">{word}</div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ))}
      <p className="px-1 text-xs text-muted-foreground">Moving a period's dates, and its e-mail wording, are on the desktop.</p>
    </>
  );
};

const OutboxView: React.FC<{ rows: OutboxRow[] | null; names: Record<string, string>; canSend: boolean; who: string | null; onChanged: () => void }> = ({ rows, names, canSend, who, onChanged }) => {
  const [status, setStatus] = useState('all');
  const [open, setOpen] = useState<OutboxRow | null>(null);
  const [cancelling, setCancelling] = useState<OutboxRow | null>(null);
  if (!rows) return <SkeletonList rows={6} />;
  const c = (s: string) => rows.filter((r) => r.status === s).length;
  const shown = rows.filter((r) => status === 'all' || r.status === status);
  return (
    <>
      <ChipRow label="Status" value={status} onChange={(k) => setStatus(k as typeof status)} chips={[
        { key: 'all', label: 'All', count: rows.length }, { key: 'pending', label: 'Queued', count: c('pending') },
        { key: 'sent', label: 'Sent', count: c('sent') }, { key: 'failed', label: 'Failed', count: c('failed') }, { key: 'cancelled', label: 'Cancelled', count: c('cancelled') },
      ]} />
      {shown.length === 0 ? <EmptyState title="No e-mails here" /> : (
        <ListGroup>
          {shown.slice(0, 200).map((r) => (
            <ListRow key={r.id} onClick={() => setOpen(r)} title={names[r.client_id] ?? r.to_email}
              sub={`${r.return_type ?? r.kind.replace(/_/g, ' ')} · ${whenLabel(r.sent_at ?? r.created_at)}`}
              trailing={<Pill tone={STATUS[r.status]?.tone ?? 'neutral'}>{STATUS[r.status]?.label ?? r.status}</Pill>} />
          ))}
        </ListGroup>
      )}
      <ActionSheet open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }} title={open ? `${names[open.client_id] ?? ''} · ${open.to_email}` : ''}
        description={open ? `${open.subject}${open.error ? ` · ${open.error}` : ''}` : undefined}
        groups={open && open.status === 'pending' && canSend ? [{ key: 'stop', items: [{ key: 'cancel', label: 'Cancel e-mail', destructive: true, hint: 'A cancelled reminder is not queued again for that period', onSelect: () => setCancelling(open) }] }] : []} />
      <DecisionSheet open={!!cancelling} onOpenChange={(o) => { if (!o) setCancelling(null); }} title="Stop this e-mail?" destructive confirmLabel="Cancel e-mail"
        summary="It will not be sent, and a cancelled reminder is not queued again for that period."
        onConfirm={async () => {
          if (!cancelling) return;
          try {
            const n = await cancelQueued([cancelling.id], who);
            toast.success(n ? 'Stopped.' : 'It had already gone out.');
            onChanged();
          } catch (e) { toast.error(`Could not stop it: ${(e as Error).message}`); }
        }} />
    </>
  );
};

export default RemindersPhone;

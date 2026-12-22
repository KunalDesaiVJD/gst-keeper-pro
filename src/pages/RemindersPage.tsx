import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/layout/PageHeader';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { WS_PAGE, WS_BTN } from '@/components/workspace/theme';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { BellRing, CalendarRange, Inbox, Loader2, Mail, RefreshCw, Send, Shield, Users, FileText } from 'lucide-react';
import ReminderDatesTab from '@/components/reminders/ReminderDatesTab';
import SendNowTab from '@/components/reminders/SendNowTab';
import OutboxTab, { type OutboxRow } from '@/components/reminders/OutboxTab';
import ReminderClientsTab from '@/components/reminders/ReminderClientsTab';
import NoticeAlertsTab from '@/components/reminders/NoticeAlertsTab';
import EmailTemplatesEditor from '@/components/reminders/EmailTemplatesEditor';
import { BRAND } from '@/lib/firmBrand';
import { sendQueuedNow } from '@/lib/reminderPlans';
import { useDevice } from '@/lib/device';
import RemindersPhone from '@/pages/phone/monthly/RemindersPhone';
import { cn } from '@/lib/utils';

// GST Reminders: one tab per job, so the page stays short.
//   Dates      when each reminder goes out, per return period (any date, e.g.
//              before Diwali), plus the every-month standard
//   Send now   one reminder now for any period, or today's scheduled ones
//   Outbox     every e-mail queued, read it as sent, stop a queued one
//   Clients    who gets reminders and filing confirmations
//   Templates  the wording
//   Notice alerts  staff alerts (E1–E13)
// The date rules are in supabase/functions/_shared/reminderPlan.ts.

const TABS = ['dates', 'send', 'outbox', 'clients', 'templates', 'alerts'] as const;
type TabKey = (typeof TABS)[number];
const TAB_STORE = 'gst-reminders-tab';
const NO_SEND = 'Needs the Send client e-mails permission — ask a GST Manager to add it to your position';

const readTab = (): TabKey => {
  try {
    const v = localStorage.getItem(TAB_STORE);
    return (TABS as readonly string[]).includes(v ?? '') ? (v as TabKey) : 'dates';
  } catch { return 'dates'; }
};

interface RemindersPageProps {
  // When rendered inside the Settings "GST Reminders" tab, hide the big page
  // title/description (Settings already provides the heading) but keep the
  // Send-queued / Refresh actions.
  embedded?: boolean;
}

const RemindersDesktop: React.FC<RemindersPageProps> = ({ embedded = false }) => {
  const { isStaffRole, canSendClientEmails } = useAuth();
  const [tab, setTab] = useState<TabKey>(readTab);
  const [rows, setRows] = useState<OutboxRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const [{ data: outbox, error: oe }, { data: clients, error: ce }] = await Promise.all([
      supabase
        .from('email_outbox')
        .select('id, client_id, to_email, kind, return_type, period_month, subject, status, error, reminder_step, created_at, sent_at')
        .order('created_at', { ascending: false })
        .limit(400),
      supabase.from('clients').select('id, name'),
    ]);
    if (quiet && (oe || ce)) throw oe ?? ce;
    setRows((outbox ?? []) as OutboxRow[]);
    setNames(Object.fromEntries((clients ?? []).map((c) => [c.id as string, c.name as string])));
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['email_outbox', 'clients'], { minGapMs: 5_000 }, () => load(true));

  const changeTab = (v: string) => {
    setTab(v as TabKey);
    try { localStorage.setItem(TAB_STORE, v); } catch { /* per-viewer convenience only */ }
  };
  const refreshAll = () => { void load(); setRefreshKey((k) => k + 1); };

  const sendNow = async () => {
    if (!canSendClientEmails()) { toast.error(NO_SEND); return; }
    setSending(true);
    let r: { sent: number; failed: number };
    try { r = await sendQueuedNow(); } catch (e) { setSending(false); toast.error(`Send failed: ${(e as Error).message}`); return; }
    setSending(false);
    if (r.sent === 0 && r.failed === 0) toast.info('Nothing queued to send.');
    else toast.success(`Sent ${r.sent}${r.failed ? ` · ${r.failed} failed` : ''}.`);
    void load();
  };

  const queued = useMemo(() => rows.filter((r) => r.status === 'pending').length, [rows]);

  if (!isStaffRole()) {
    return <div className="py-12 text-center text-muted-foreground">This page is for staff only.</div>;
  }

  const TAB_CLS = cn(TAB_TRIGGER_CLASS, 'h-8 gap-1.5 px-3 text-[13px]');

  return (
    <Tabs value={tab} onValueChange={changeTab} className={embedded ? 'space-y-3' : WS_PAGE}>
      {/* v3 (FrRemDates…FrRemAlerts): one header row with the page's tabs; Send queued now is the one primary. */}
      <PageHeader
        compact
        embedded={embedded}
        title="GST Reminders"
        subtitle={embedded ? undefined : 'Data requests and filing confirmations'}
        icon={<BellRing />}
        tabs={
          <TabsList className={cn(TAB_LIST_CLASS, 'p-0.5')}>
            <TabsTrigger value="dates" className={TAB_CLS}><CalendarRange className="h-3.5 w-3.5" /> Reminder dates</TabsTrigger>
            <TabsTrigger value="send" className={TAB_CLS}><Send className="h-3.5 w-3.5" /> Send now</TabsTrigger>
            <TabsTrigger value="outbox" className={TAB_CLS}><Inbox className="h-3.5 w-3.5" /> Outbox{queued ? ` (${queued})` : ''}</TabsTrigger>
            <TabsTrigger value="clients" className={TAB_CLS}><Users className="h-3.5 w-3.5" /> Clients</TabsTrigger>
            <TabsTrigger value="templates" className={TAB_CLS}><FileText className="h-3.5 w-3.5" /> E-mail wording</TabsTrigger>
            <TabsTrigger value="alerts" className={TAB_CLS}><Shield className="h-3.5 w-3.5" /> Notice alerts</TabsTrigger>
          </TabsList>
        }
        actions={
          <>
            <Button
              size="sm"
              onClick={sendNow}
              disabled={sending || !canSendClientEmails() || queued === 0}
              title={canSendClientEmails() ? 'Send the queued e-mails now instead of waiting up to 15 minutes' : NO_SEND}
              className={WS_BTN}
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send {queued || ''} queued now
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={refreshAll}
              disabled={loading}
              className="h-8 w-8"
              title="Refresh"
              aria-label="Refresh"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </>
        }
      />

      {/* The old always-on green banner, now one line (v3: "Sending live" beside the tabs). */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-medium text-success-strong">
          <Mail className="h-3.5 w-3.5" /> Sending live
        </span>
        <span>
          from <strong className="text-foreground">{BRAND.email}</strong> · reminders queued at 9:30 am IST on their dates;
          filing confirmations when a return is marked <em>Filed</em>; queued e-mails go out every 15 minutes
          {queued ? <> · <button type="button" className="font-medium text-foreground underline" onClick={() => changeTab('outbox')}>{queued} queued now</button></> : null}
        </span>
      </div>

      <TabsContent value="dates" className="mt-0"><ReminderDatesTab key={refreshKey} /></TabsContent>
      <TabsContent value="send" className="mt-0"><SendNowTab key={refreshKey} onQueued={() => void load()} /></TabsContent>
      <TabsContent value="outbox" className="mt-0"><OutboxTab rows={rows} names={names} loading={loading} onChanged={() => void load()} /></TabsContent>
      <TabsContent value="clients" className="mt-0"><ReminderClientsTab key={refreshKey} /></TabsContent>
      <TabsContent value="templates" className="mt-0"><EmailTemplatesEditor /></TabsContent>
      <TabsContent value="alerts" className="mt-0"><NoticeAlertsTab key={refreshKey} onRan={() => void load()} /></TabsContent>
    </Tabs>
  );
};

// Below 768 px the route's phone view (Phase 3); inside Settings it stays as it is.
const RemindersPage: React.FC<RemindersPageProps> = ({ embedded = false }) => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout && !embedded ? <RemindersPhone /> : <RemindersDesktop embedded={embedded} />;
};

export default RemindersPage;

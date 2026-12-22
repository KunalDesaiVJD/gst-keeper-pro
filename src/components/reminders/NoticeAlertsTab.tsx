import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { runNoticeAlerts, describeAlertRun, setAlertsMode, type AlertsMode } from '@/lib/noticeAlertQueue';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/gstr9/badge';
import { InfoBanner, TableCard } from '@/components/page';
import { WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { Loader2, RefreshCw, Shield } from 'lucide-react';

interface AlertRuleRow {
  id: string;
  alert_key: string;
  name: string;
  description: string | null;
  event_type: string | null;
  schedule: string | null;
  recipient: string;
  is_active: boolean;
  priority: string;
}

const ALERT_MODES: { value: AlertsMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'No notice alerts are written.' },
  { value: 'preview', label: 'Preview', hint: 'Alerts are written to the outbox as previews and never sent — review them in the Outbox before going live.' },
  { value: 'live', label: 'Live', hint: 'Alerts are e-mailed to staff (the outbox is sent every 15 minutes).' },
];
const NO_RULES = 'Needs the E-mail templates & reminder rules permission — ask a GST Manager to add it to your position';

/** Notice alerts to staff (E1–E13): mode, rules, run now. */
const NoticeAlertsTab: React.FC<{ onRan: () => void }> = ({ onRan }) => {
  const { user, canManageNoticeAlerts, canManageEmailTemplates } = useAuth();
  const [rules, setRules] = useState<AlertRuleRow[]>([]);
  const [mode, setMode] = useState<AlertsMode | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [savingMode, setSavingMode] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const [{ data, error }, settingsRes] = await Promise.all([
      supabase.from('notice_alert_rules').select('id, alert_key, name, description, event_type, schedule, recipient, is_active, priority').order('alert_key'),
      supabase.from('notice_settings').select('alerts_mode').maybeSingle(),
    ]);
    if (quiet && (error || settingsRes.error)) throw error ?? settingsRes.error;
    setRules((data ?? []) as AlertRuleRow[]);
    setMode(settingsRes.error ? null : ((settingsRes.data?.alerts_mode ?? null) as AlertsMode | null));
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['notice_alert_rules', 'notice_settings'], {}, () => load(true));

  const chooseMode = async (m: (typeof ALERT_MODES)[number]) => {
    if (m.value === mode) return;
    if (m.value === 'live' && !window.confirm('Switch notice alerts to live? From now on they are e-mailed to staff.')) return;
    setSavingMode(true);
    const err = await setAlertsMode(m.value, user?.firstName ?? null);
    setSavingMode(false);
    if (err) { toast.error(`Could not change the alert mode: ${err}`); return; }
    setMode(m.value);
    toast.success(`Notice alerts: ${m.label}. ${m.hint}`);
  };

  const toggleRule = async (rule: AlertRuleRow, checked: boolean) => {
    if (!canManageEmailTemplates()) { toast.error(NO_RULES); return; }
    const { error } = await supabase.from('notice_alert_rules').update({ is_active: checked }).eq('id', rule.id);
    if (error) { toast.error('Failed to update rule'); return; }
    setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, is_active: checked } : r)));
    toast.success(`${rule.name} ${checked ? 'enabled' : 'disabled'}`);
  };

  const onCount = rules.filter((r) => r.is_active).length;

  // v3 (FrRemAlerts): the mode as three option cards, the rules as one table, Run notice alerts the card's primary.
  return (
    <TableCard
      title={<><Shield className="h-4 w-4" /> Notice alerts</>}
      count={loading ? undefined : `${onCount} of ${rules.length} on`}
      description={
        <span title="E-mails to staff, written by the database: new notices and assignments every 15 minutes, each owner's morning list at 09:30 IST, the weekly MIS on Mondays. Switch single rules off or run them now; an alert is never written twice.">
          E-mails written by the database. Switch single rules off or run them now; an alert is never written twice.
        </span>
      }
      actions={
        <Button
          size="sm" className={WS_BTN} disabled={running}
          onClick={async () => {
            setRunning(true);
            const result = await runNoticeAlerts('all');
            setRunning(false);
            if (result.error) { toast.error(result.error); return; }
            toast.success(describeAlertRun(result));
            onRan();
          }}
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Run notice alerts
        </Button>
      }
      banner={
        <div className="space-y-2">
          <div role="radiogroup" aria-label="Alert mode" className="grid gap-2 sm:grid-cols-3">
            {ALERT_MODES.map((m) => {
              const on = mode === m.value;
              return (
                <button
                  key={m.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={savingMode || !canManageNoticeAlerts() || mode === null}
                  title={m.hint}
                  onClick={() => void chooseMode(m)}
                  className={cn(
                    'rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                    on ? 'border-primary bg-primary/5 ring-2 ring-primary/30' : 'bg-card hover:bg-muted/40',
                  )}
                >
                  <span className="block text-sm font-semibold">{m.label}</span>
                  <span className="block text-xs text-muted-foreground">{m.hint}</span>
                </button>
              );
            })}
          </div>
          {mode === null && !loading && <InfoBanner tone="warn" lead="Mode:">alert engine not installed yet.</InfoBanner>}
        </div>
      }
      bodyClassName={loading || rules.length === 0 ? undefined : 'px-0 pb-0'}
    >
      {loading ? (
        <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : rules.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">No alert rules configured.</div>
      ) : (
        <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
          <table className={cn(WS_TABLE, 'min-w-[760px]')}>
            <thead>
              <tr>
                <th className={cn(WS_TH, 'w-0')}>Rule</th>
                <th className={WS_TH}>Alert</th>
                <th className={WS_TH}>Priority</th>
                <th className={WS_TH}>To</th>
                <th className={WS_TH}>When</th>
                <th className={cn(WS_TH, 'w-0 text-center')}>On</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id} className={cn(WS_TR, 'align-top')}>
                  <td className={cn(WS_TD, 'whitespace-nowrap font-mono text-xs text-muted-foreground')}>{rule.alert_key.split('_')[0]}</td>
                  <td className={WS_TD}>
                    <div className="text-sm font-medium">{rule.name}</div>
                    {rule.description && <div className="text-xs text-muted-foreground">{rule.description}</div>}
                  </td>
                  <td className={WS_TD}>
                    <Badge variant={rule.priority === 'critical' ? 'destructive' : rule.priority === 'low' ? 'secondary' : 'info'}>{rule.priority}</Badge>
                  </td>
                  <td className={WS_TD}><Badge variant="outline" className="text-xs">{rule.recipient}</Badge></td>
                  <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>
                    {rule.event_type && <div>Trigger: <strong>{rule.event_type}</strong></div>}
                    {rule.schedule && <div>Schedule: <code className="rounded bg-muted px-1">{rule.schedule}</code></div>}
                    {!rule.event_type && !rule.schedule && '—'}
                  </td>
                  <td className={cn(WS_TD, 'text-center')}>
                    <Switch
                      checked={rule.is_active}
                      disabled={!canManageEmailTemplates()}
                      title={canManageEmailTemplates() ? undefined : NO_RULES}
                      aria-label={`${rule.name} on or off`}
                      onCheckedChange={(checked) => void toggleRule(rule, checked)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </TableCard>
  );
};

export default NoticeAlertsTab;

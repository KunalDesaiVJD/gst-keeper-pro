import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { Loader2, Save, BellRing } from 'lucide-react';
import { BRAND } from '@/lib/firmBrand';
import { useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { changedColumns, changedElsewhereMsg, guardedUpdate, useLiveForm } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';

interface Props { clientId: string }

interface Settings {
  enabled: boolean;
  interval_days: number;
  escalate: boolean;
  send_confirmation: boolean;
  max_reminders: number | null;
}
const DEFAULTS: Settings = { enabled: false, interval_days: 3, escalate: true, send_confirmation: true, max_reminders: null };

/** Per-client GST reminder configuration (writes only to
 *  public.client_reminder_settings — independent of the client form). */
const ReminderSettingsCard: React.FC<Props> = ({ clientId }) => {
  const { user } = useAuth();
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // The row as last read (null: none saved yet): a save writes only what differs, while it still holds this.
  const saved = useRef<Settings | null>(null);
  const live = useLiveForm(s, setS);
  const { loaded, arrived } = live;
  const shown = useRef(clientId);
  shown.current = clientId;
  const read = useCallback(async (): Promise<Settings | null> => {
    const { data, error } = await supabase
      .from('client_reminder_settings')
      .select('enabled, interval_days, escalate, send_confirmation, max_reminders')
      .eq('client_id', clientId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }, [clientId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const data = await read().catch(() => null);
      if (cancelled) return;
      saved.current = data;
      const form = data ? { ...DEFAULTS, ...data } : DEFAULTS;
      setS(form);
      loaded(form);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [read, loaded]);
  const refresh = useCallback(async (who: string | null) => {
    const data = await read();
    if (shown.current !== clientId) return;
    saved.current = data;
    arrived(data ? { ...DEFAULTS, ...data } : DEFAULTS, who);
  }, [read, arrived, clientId]);
  useLiveChanges(['client_reminder_settings'], { clientId, enabled: !loading }, (e) => refresh(whoChanged(e.changes)));

  async function save() {
    if (live.clash) { toast.error('Someone else changed these settings. Load the latest or keep yours first.'); return; }
    setSaving(true);
    const interval = Math.min(90, Math.max(1, Math.round(Number(s.interval_days) || 3)));
    const next: Settings = {
      enabled: s.enabled, interval_days: interval, escalate: s.escalate, send_confirmation: s.send_confirmation, max_reminders: s.max_reminders,
    };
    const stamp = { updated_by: user?.id ?? null };
    try {
      const held = saved.current as unknown as Record<string, unknown> | null;
      let ok: boolean;
      if (held) {
        const patch = changedColumns(held, next as unknown as Record<string, unknown>);
        ok = !Object.keys(patch).length || await guardedUpdate('client_reminder_settings', { client_id: clientId }, patch, held, stamp);
      } else {
        const { error } = await supabase.from('client_reminder_settings').insert({ client_id: clientId, ...next, ...stamp });
        if (error && error.code !== '23505') throw error;
        ok = !error;
      }
      if (!ok) {
        await refresh(null);
        toast.error(changedElsewhereMsg('these reminder settings'));
        return;
      }
      saved.current = next;
      setS(next);
      loaded(next);
      toast.success('Reminder settings saved');
    } catch (err) {
      toast.error(`Save failed: ${(err as { message?: string }).message ?? String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  const row = (label: string, hint: string, control: React.ReactNode) => (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="shrink-0 pt-0.5">{control}</div>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><BellRing className="h-5 w-5" /> GST Data Reminders</CardTitle>
        <CardDescription>
          Automatic email reminders (from {BRAND.email}) asking this client to share their GST return data,
          plus a confirmation once the return is filed. Set per client.
        </CardDescription>
        <CardDescription className="pt-1">
          The on/off switch below applies to every return. For GSTR-1, GSTR-3B (and their quarterly forms), GSTR-6 and
          GSTR-7 the reminders go out on the firm's dates for each period (Settings → GST Reminders → Reminder dates),
          not on the interval here. The interval and escalation below apply only to other returns (ITC-04, CMP-08, …).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="divide-y">
            <ChangedElsewhere clash={live.clash} what="This client's reminder settings" onLatest={live.takeLatest} onKeep={live.keepMine} />
            {row(
              'Send reminders',
              'Master on/off switch for this client.',
              <Switch checked={s.enabled} onCheckedChange={v => setS(x => ({ ...x, enabled: v }))} />,
            )}
            {row(
              'Reminder interval',
              'How often to re-send while the data is still pending.',
              <div className="flex items-center gap-2">
                <Input type="number" min={1} max={90} value={s.interval_days} disabled={!s.enabled}
                  onChange={e => setS(x => ({ ...x, interval_days: Number(e.target.value) }))}
                  className="w-20 text-right" />
                <span className="text-sm text-muted-foreground">days</span>
              </div>,
            )}
            {row(
              'Escalate wording',
              'Move from a cordial reminder to a firmer one at each step (Reminder 1 → 2 → Final).',
              <Switch checked={s.escalate} disabled={!s.enabled} onCheckedChange={v => setS(x => ({ ...x, escalate: v }))} />,
            )}
            {row(
              'Stop after',
              'Optional cap on reminders (leave blank to keep reminding until data is received or the return is filed).',
              <div className="flex items-center gap-2">
                <Input type="number" min={1} max={20} value={s.max_reminders ?? ''} disabled={!s.enabled}
                  placeholder="—"
                  onChange={e => setS(x => ({ ...x, max_reminders: e.target.value === '' ? null : Number(e.target.value) }))}
                  className="w-20 text-right" />
                <span className="text-sm text-muted-foreground">reminders</span>
              </div>,
            )}
            {row(
              'Filing confirmation',
              'Email this client automatically when their return is marked "Filed" (no attachment).',
              <Switch checked={s.send_confirmation} onCheckedChange={v => setS(x => ({ ...x, send_confirmation: v }))} />,
            )}

            <div className="flex justify-end pt-4">
              <Button onClick={save} disabled={saving} className="gap-1.5">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Save reminder settings
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default ReminderSettingsCard;

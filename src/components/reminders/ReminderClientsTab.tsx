import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { InfoBanner, TableCard } from '@/components/page';
import { WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { AlertTriangle, Loader2, Users } from 'lucide-react';

const NO_EDIT = 'Needs the E-mail templates & reminder rules permission — ask a GST Manager to add it to your position';

interface ClientLite {
  id: string;
  name: string;
  gstin: string | null;
  email: string | null;
  registration_type: string | null;
  inactive_at_hand: boolean | null;
  cancellation_date: string | null;
  registration_cancellation_date: string | null;
}
interface Setting { enabled: boolean; send_confirmation: boolean }
const DEFAULT: Setting = { enabled: false, send_confirmation: true };

type Show = 'all' | 'on' | 'off' | 'no_email';

/** Who gets reminders and filing confirmations, for every client on one list. */
const ReminderClientsTab: React.FC = () => {
  const { user, canManageEmailTemplates } = useAuth();
  const canEdit = canManageEmailTemplates();
  const [clients, setClients] = useState<ClientLite[]>([]);
  const [settings, setSettings] = useState<Record<string, Setting>>({});
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [withInactive, setWithInactive] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const [{ data: c, error: ce }, { data: s, error: se }] = await Promise.all([
      supabase.from('clients').select('id, name, gstin, email, registration_type, inactive_at_hand, cancellation_date, registration_cancellation_date').order('name'),
      supabase.from('client_reminder_settings').select('client_id, enabled, send_confirmation'),
    ]);
    if (quiet && (ce || se)) throw ce ?? se;
    if (ce || se) toast.error(`Could not load the clients: ${(ce ?? se)!.message}`);
    setClients((c ?? []) as ClientLite[]);
    setSettings(Object.fromEntries((s ?? []).map((r) => [r.client_id as string, { enabled: !!r.enabled, send_confirmation: r.send_confirmation !== false }])));
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);
  // The ticked clients, the search and the filters stay.
  useLiveChanges(['clients', 'client_reminder_settings'], { minGapMs: 5_000 }, async () => {
    if (saving) throw new Error('The settings are being saved; read again after it.');
    await load(true);
  });

  const isInactive = (c: ClientLite) => !!(c.inactive_at_hand || c.cancellation_date || c.registration_cancellation_date);
  const get = (id: string) => settings[id] ?? DEFAULT;

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return clients.filter((c) => {
      if (!withInactive && isInactive(c)) return false;
      const s = get(c.id);
      if (show === 'on' && !s.enabled) return false;
      if (show === 'off' && s.enabled) return false;
      if (show === 'no_email' && c.email?.trim()) return false;
      return !needle || [c.name, c.gstin, c.email].some((v) => (v ?? '').toLowerCase().includes(needle));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, settings, q, show, withInactive]);

  const active = clients.filter((c) => !isInactive(c));
  const onCount = active.filter((c) => get(c.id).enabled).length;
  const noEmailOn = active.filter((c) => get(c.id).enabled && !c.email?.trim()).length;

  const write = async (ids: string[], patch: Partial<Setting>) => {
    if (!canEdit) { toast.error(NO_EDIT); return false; }
    setSaving(true);
    // Only the switch pressed: the client's other settings stay as someone else may have set them meanwhile.
    const payload = ids.map((id) => ({ client_id: id, ...patch, updated_by: user?.id ?? null }));
    const { error } = await supabase.from('client_reminder_settings').upsert(payload, { onConflict: 'client_id' });
    setSaving(false);
    if (error) { toast.error(`Save failed: ${error.message}`); return false; }
    setSettings((prev) => {
      const n = { ...prev };
      for (const id of ids) n[id] = { ...get(id), ...patch };
      return n;
    });
    return true;
  };

  const bulk = async (enabled: boolean) => {
    const ids = [...picked];
    if (!ids.length) return;
    if (await write(ids, { enabled })) {
      toast.success(`Reminders ${enabled ? 'on' : 'off'} for ${ids.length} client${ids.length === 1 ? '' : 's'}.`);
      setPicked(new Set());
    }
  };

  const SHOWS: { v: Show; label: string }[] = [
    { v: 'all', label: 'All' }, { v: 'on', label: 'Reminders on' }, { v: 'off', label: 'Reminders off' }, { v: 'no_email', label: 'No e-mail' },
  ];

  // Counts on the filter pills (v3), over the clients the inactive toggle shows.
  const showCounts = useMemo(() => {
    const base = clients.filter((c) => withInactive || !isInactive(c));
    return {
      all: base.length,
      on: base.filter((c) => get(c.id).enabled).length,
      off: base.filter((c) => !get(c.id).enabled).length,
      no_email: base.filter((c) => !c.email?.trim()).length,
    } as Record<Show, number>;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, settings, withInactive]);

  // v3 (FrRemClients): search, the filter pills with counts and Show inactive in the card header; ticking clients brings the bulk bar.
  return (
    <TableCard
      title={<><Users className="h-4 w-4" /> Clients</>}
      count={`${active.length} active`}
      description={`Reminders are on for ${onCount} of ${active.length} active clients. Turn them on or off here, or on each client's page.`}
      search={{ value: q, onChange: setQ, placeholder: 'Client, GSTIN or e-mail', width: 240 }}
      filters={
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Show" className="inline-flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-0.5">
            {SHOWS.map((x) => (
              <button
                key={x.v}
                type="button"
                aria-pressed={show === x.v}
                onClick={() => setShow(x.v)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium transition-colors',
                  show === x.v ? 'bg-primary text-primary-foreground shadow' : 'text-foreground/80 hover:bg-card',
                )}
              >
                {x.label}
                <span className={cn('tabular-nums', show === x.v ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{showCounts[x.v]}</span>
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={withInactive} onCheckedChange={(v) => setWithInactive(!!v)} /> Show inactive and cancelled</label>
        </div>
      }
      banner={(noEmailOn > 0 || picked.size > 0) ? (
        <div className="space-y-2">
          {noEmailOn > 0 && (
            <InfoBanner tone="warn" lead={`${noEmailOn} client${noEmailOn === 1 ? ' has' : 's have'} reminders on but no e-mail address,`}>
              so nothing reaches them. Use the No e-mail filter to find them.
            </InfoBanner>
          )}
          {picked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
              <span className="text-sm font-medium">{picked.size} selected</span>
              <Button size="sm" variant="ghost" className={WS_BTN} onClick={() => setPicked(new Set())}>Clear</Button>
              <span className="flex-1" />
              <Button size="sm" variant="outline" className={WS_BTN} disabled={saving || !canEdit} title={canEdit ? undefined : NO_EDIT} onClick={() => void bulk(false)}>Turn off</Button>
              <Button size="sm" className={WS_BTN} disabled={saving || !canEdit} title={canEdit ? undefined : NO_EDIT} onClick={() => void bulk(true)}>Turn on</Button>
            </div>
          )}
        </div>
      ) : undefined}
      footer={saving ? 'Saving…' : `Showing ${visible.length} of ${clients.length} clients · switches save as you change them`}
      bodyClassName="px-0 pb-0"
    >
      {loading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className={cn(WS_TABLE_WRAP, 'max-h-[60vh] rounded-none border-x-0 border-b-0')}>
          <table className={WS_TABLE}>
            <thead>
              <tr>
                <th className={cn(WS_TH, 'w-0')}>
                  <Checkbox
                    checked={visible.length > 0 && visible.every((c) => picked.has(c.id))}
                    onCheckedChange={(v) => setPicked(v ? new Set(visible.map((c) => c.id)) : new Set())}
                    aria-label="All shown"
                  />
                </th>
                <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Client</th>
                <th className={WS_TH}>E-mail</th>
                <th className={WS_TH}>Scheme</th>
                <th className={WS_TH}>Reminders</th>
                <th className={WS_TH}>Filing confirmation</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && <tr><td className={cn(WS_TD, 'py-8 text-center text-muted-foreground')} colSpan={6}>No clients match.</td></tr>}
              {visible.map((c) => {
                const s = get(c.id);
                return (
                  <tr key={c.id} className={WS_TR}>
                    <td className={WS_TD}>
                      <Checkbox
                        checked={picked.has(c.id)}
                        onCheckedChange={(v) => setPicked((p) => { const n = new Set(p); if (v) n.add(c.id); else n.delete(c.id); return n; })}
                        aria-label={c.name}
                      />
                    </td>
                    <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card')}>
                      <Link to={`/edit-client/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                      <div className="text-xs text-muted-foreground"><span className="font-mono">{c.gstin ?? '—'}</span>{isInactive(c) ? ' · inactive' : ''}</div>
                    </td>
                    <td className={cn(WS_TD, 'text-xs')}>
                      {c.email?.trim() ? c.email : <span className="inline-flex items-center gap-1 text-amber-700"><AlertTriangle className="h-3 w-3" /> None</span>}
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{c.registration_type ?? '—'}</td>
                    <td className={WS_TD}>
                      <Switch checked={s.enabled} disabled={saving || !canEdit} onCheckedChange={(v) => void write([c.id], { enabled: v })} aria-label={`Reminders for ${c.name}`} />
                    </td>
                    <td className={WS_TD}>
                      <Switch checked={s.send_confirmation} disabled={saving || !canEdit} onCheckedChange={(v) => void write([c.id], { send_confirmation: v })} aria-label={`Filing confirmation for ${c.name}`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </TableCard>
  );
};

export default ReminderClientsTab;

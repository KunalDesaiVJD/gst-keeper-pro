import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Save, Search } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Note, SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_BTN, WS_CONTROL, WS_TAB, WS_TABLE, WS_TABLE_WRAP, WS_TAB_ACTIVE, WS_TABS_LIST, WS_TD, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import { useDevice } from '@/lib/device';
import ClientAccessPhone from '@/pages/phone/admin/ClientAccessPhone';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { useLiveForm } from '@/lib/liveForm';

/**
 * Settings → User Control → Client access.
 *
 * A GST Manager or the Firm Admin limits an employee to the clients allotted
 * to them. Off (the default) = every client, as before. On = only the ticked
 * clients, everywhere in the app: the database itself holds it (policy
 * staff_client_scope_guard on every client table, 20261125140000), so a
 * screen that forgets to filter still shows nothing else. Saved only through
 * staff_set_client_allotment, every change in staff_client_allotment_log.
 */

export interface ClientAccessPerson {
  user_id: string;
  first_name: string;
  email: string | null;
}

interface ClientRow { id: string; name: string; gstin: string | null }
interface LogRow { id: number; at: string; actor_id: string | null; user_id: string; action: string; client_name: string | null }

const ACTION_LABEL: Record<string, string> = {
  'limit on': 'Limited to allotted clients',
  'limit off': 'Sees every client again',
  allot: 'Client allotted',
  remove: 'Client taken off',
};

const ClientAccessTab: React.FC<{ people: ClientAccessPerson[]; actorId: string; nameOf: (id: string | null) => string }> = ({ people, actorId, nameOf }) => {
  const { isPhoneLayout } = useDevice();
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(true);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [limited, setLimited] = useState<Record<string, boolean>>({});
  const [allotted, setAllotted] = useState<Record<string, Set<string>>>({});
  const [log, setLog] = useState<LogRow[]>([]);

  const [personId, setPersonId] = useState('');
  const [draftOn, setDraftOn] = useState(false);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [onlyTicked, setOnlyTicked] = useState(false);
  const [saving, setSaving] = useState(false);

  // Someone else's change to the open person is merged into the ticks here, one by one.
  const form = useMemo(() => (personId ? { on: draftOn, ids: draft } : null), [personId, draftOn, draft]);
  const live = useLiveForm(form, (f) => { setDraftOn(f.on); setDraft(f.ids); });
  const { arrived, loaded } = live;
  const personRef = useRef(personId);
  personRef.current = personId;
  const loadSeq = useRef(0);

  // `quiet`: another person's change. No spinner, and a failed read is thrown so it is tried again.
  const load = useCallback(async (quiet = false, who: string | null = null) => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    const [c, s, a, l] = await Promise.all([
      supabase.from('clients').select('id, name, gstin').order('name'),
      supabase.from('staff_client_scope').select('user_id, restricted'),
      supabase.from('staff_client_allotments').select('user_id, client_id'),
      supabase.from('staff_client_allotment_log').select('id, at, actor_id, user_id, action, client_name').order('at', { ascending: false }).limit(200),
    ]);
    if (quiet) for (const r of [c, s, a, l]) if (r.error) throw r.error;
    if (seq !== loadSeq.current) return;
    if (c.error) toast.error('Could not load clients: ' + c.error.message);
    setReady(!s.error && !a.error);
    setClients((c.data || []) as ClientRow[]);
    const lim: Record<string, boolean> = {};
    (s.data || []).forEach((r) => { lim[r.user_id] = r.restricted; });
    setLimited(lim);
    const al: Record<string, Set<string>> = {};
    (a.data || []).forEach((r) => { (al[r.user_id] ||= new Set()).add(r.client_id); });
    setAllotted(al);
    const open = personRef.current;
    if (open && !s.error && !a.error) arrived({ on: !!lim[open], ids: new Set(al[open] || []) }, who);
    setLog((l.data || []) as LogRow[]);
    setLoading(false);
  }, [arrived]);

  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['staff_client_scope', 'staff_client_allotments', 'clients'], { minGapMs: 3000 }, async (e) => {
    await load(true, whoChanged(e.changes));
    noteLiveUpdate({ ...e, changes: e.changes.filter((c) => c.table !== 'clients') }, 'Client access');
  });

  const person = people.find((p) => p.user_id === personId) || null;

  const pick = (id: string) => {
    setPersonId(id);
    loaded({ on: !!limited[id], ids: new Set(allotted[id] || []) });
    setDraftOn(!!limited[id]);
    setDraft(new Set(allotted[id] || []));
    setQuery('');
    setOnlyTicked(false);
  };

  const dirty = !!person && (
    draftOn !== !!limited[person.user_id]
    || draft.size !== (allotted[person.user_id]?.size || 0)
    || [...draft].some((id) => !allotted[person.user_id]?.has(id))
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return clients.filter((c) => (!onlyTicked || draft.has(c.id))
      && (!q || c.name.toLowerCase().includes(q) || (c.gstin || '').toLowerCase().includes(q)));
  }, [clients, query, onlyTicked, draft]);

  const toggle = (id: string, on: boolean) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  };
  const tickShown = (on: boolean) => {
    setDraft((prev) => {
      const next = new Set(prev);
      shown.forEach((c) => { if (on) next.add(c.id); else next.delete(c.id); });
      return next;
    });
  };

  const save = async () => {
    if (!person) return;
    if (draftOn && draft.size === 0) {
      toast.error('Tick at least one client, or switch the limit off: with no client ticked they would see nothing.');
      return;
    }
    setSaving(true);
    // The function takes the whole list, so what someone else allotted meanwhile is read first and kept.
    const [s, a] = await Promise.all([
      supabase.from('staff_client_scope').select('restricted').eq('user_id', person.user_id).maybeSingle(),
      supabase.from('staff_client_allotments').select('client_id').eq('user_id', person.user_id),
    ]);
    if (s.error || a.error) { setSaving(false); toast.error('Not saved: ' + (s.error || a.error)?.message); return; }
    const send = live.mergeNow({ on: !!s.data?.restricted, ids: new Set((a.data || []).map((r) => r.client_id)) });
    if (!send || (send.on && send.ids.size === 0)) {
      setSaving(false);
      toast.error('Not saved: someone else changed this person\'s clients, and none would be left ticked. Check the list and save again.');
      return;
    }
    const { error } = await supabase.rpc('staff_set_client_allotment', {
      p_actor_id: actorId, p_user_id: person.user_id, p_restricted: send.on, p_client_ids: [...send.ids],
    });
    setSaving(false);
    if (error) { toast.error('Not saved: ' + error.message); return; }
    loaded(send);
    toast.success(send.on
      ? `${person.first_name} now sees only ${send.ids.size} allotted client${send.ids.size === 1 ? '' : 's'} (from their next page load)`
      : `${person.first_name} sees every client`);
    await load();
  };

  if (loading) {
    return <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  if (!ready) {
    return <Note tone="warn">Client allotment is not switched on in the database yet (migration 20261125140000). Every employee sees every client, as before.</Note>;
  }

  if (isPhoneLayout) {
    return (
      <ClientAccessPhone
        people={people} clients={clients} limited={limited} allotted={allotted}
        person={person} onPick={pick} draftOn={draftOn} onDraftOn={setDraftOn}
        draft={draft} onToggle={toggle} dirty={dirty} saving={saving} onSave={() => void save()}
      />
    );
  }

  const shownTicked = shown.filter((c) => draft.has(c.id)).length;

  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <SectionCard
        title="Employees"
        description="Off: sees every client (the default). On: sees and works on only the clients allotted. GST Managers and the Firm Admin always see every client."
      >
        <div className={WS_TABLE_WRAP}>
          <table className={WS_TABLE} aria-label="Client access by employee">
            <thead>
              <tr>
                <th className={WS_TH}>Employee</th>
                <th className={cn(WS_TH, 'border-r-0')}>Clients</th>
              </tr>
            </thead>
            <tbody>
              {people.length === 0 && (
                <tr className={WS_TR}><td className={cn(WS_TD, 'border-r-0 text-muted-foreground')} colSpan={2}>No employees yet.</td></tr>
              )}
              {people.map((p) => {
                const on = !!limited[p.user_id];
                const n = allotted[p.user_id]?.size || 0;
                return (
                  <tr
                    key={p.user_id}
                    className={cn(WS_TR, 'cursor-pointer', personId === p.user_id && 'bg-primary/5')}
                    onClick={() => pick(p.user_id)}
                  >
                    <td className={WS_TD}>
                      <span className="font-medium">{p.first_name}</span>
                      {p.email && <span className="block text-xs text-muted-foreground">{p.email}</span>}
                    </td>
                    <td className={cn(WS_TD, 'border-r-0 whitespace-nowrap text-xs')}>
                      {on
                        ? <Badge variant={n ? 'default' : 'destructive'} className="text-[10px]">{n} allotted</Badge>
                        : <span className="text-muted-foreground">All clients</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <SectionCard
        className="lg:col-span-2"
        title={person ? `Clients for ${person.first_name}` : 'Clients'}
        description={person ? 'Tick the clients this employee works on, then Save.' : 'Choose an employee on the left.'}
        actions={person && (
          <Button size="sm" className={WS_BTN} disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
          </Button>
        )}
      >
        {person && (
          <>
            <label className={cn('flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-sm', draftOn && 'border-primary/40 bg-primary/[0.04]')}>
              <Switch checked={draftOn} onCheckedChange={setDraftOn} aria-label="Only allotted clients" />
              <span className="min-w-0">
                <span className="block font-medium">Only the clients allotted</span>
                <span className="block text-xs text-muted-foreground">
                  {draftOn ? `${person.first_name} sees and works on these ${draft.size} of ${clients.length} clients only.` : 'Off: sees every client.'}
                </span>
              </span>
            </label>
            {draftOn && draft.size === 0 && (
              <Note tone="warn">No client ticked: this employee would see no client at all.</Note>
            )}
            {!draftOn && draft.size > 0 && (
              <Note tone="info">The ticked clients are kept, but apply only once the limit is switched on.</Note>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query} onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name or GSTIN" className={cn(WS_CONTROL, 'pl-7')}
                />
              </div>
              <div className={WS_TABS_LIST} role="group" aria-label="Show all clients or only those ticked">
                {([[false, `All ${clients.length}`], [true, `Allotted ${draft.size}`]] as const).map(([v, label]) => (
                  <button
                    key={String(v)} type="button" aria-pressed={onlyTicked === v}
                    className={cn(WS_TAB, 'h-7 px-2.5 text-xs', onlyTicked === v && WS_TAB_ACTIVE)}
                    onClick={() => setOnlyTicked(v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => tickShown(true)} disabled={!shown.length}>
                Tick {shown.length === clients.length ? 'all' : `these ${shown.length}`}
              </Button>
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => tickShown(false)} disabled={!shownTicked}>
                Untick {shown.length === clients.length ? 'all' : 'these'}
              </Button>
            </div>
            <div className={cn(WS_TABLE_WRAP, 'max-h-[460px] overflow-y-auto')}>
              <table className={WS_TABLE} aria-label={`Clients allotted to ${person.first_name}`}>
                <thead>
                  <tr>
                    <th className={cn(WS_TH, 'w-10')} aria-label="Allotted" />
                    <th className={WS_TH}>Client</th>
                    <th className={WS_TH}>GSTIN</th>
                    <th className={cn(WS_TH, 'border-r-0')}>Access</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr className={WS_TR}><td className={cn(WS_TD, 'border-r-0 text-muted-foreground')} colSpan={4}>No client matches.</td></tr>
                  )}
                  {shown.map((c) => (
                    <tr key={c.id} className={cn(WS_TR, 'cursor-pointer')} onClick={() => toggle(c.id, !draft.has(c.id))}>
                      <td className={WS_TD} onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={draft.has(c.id)} onCheckedChange={(v) => toggle(c.id, v === true)} aria-label={`Allot ${c.name}`} />
                      </td>
                      <td className={WS_TD}>{c.name}</td>
                      <td className={cn(WS_TD, 'font-mono text-xs')}>{c.gstin || '—'}</td>
                      <td className={cn(WS_TD, 'border-r-0 text-xs')}>
                        {draft.has(c.id) ? <Badge variant="success" className="text-[10px] font-normal">Allotted</Badge> : <span className="text-muted-foreground">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </SectionCard>

      <SectionCard className="lg:col-span-3" title="Allotment log" description="Every change to who sees which clients, newest first.">
        <div className={WS_TABLE_WRAP}>
          <table className={WS_TABLE} aria-label="Client allotment log">
            <thead>
              <tr>
                <th className={WS_TH}>When</th>
                <th className={WS_TH}>Employee</th>
                <th className={WS_TH}>Change</th>
                <th className={WS_TH}>Client</th>
                <th className={cn(WS_TH, 'border-r-0')}>By</th>
              </tr>
            </thead>
            <tbody>
              {log.length === 0 && (
                <tr className={WS_TR}><td className={cn(WS_TD, 'border-r-0 text-muted-foreground')} colSpan={5}>No changes yet.</td></tr>
              )}
              {log.map((r) => (
                <tr key={r.id} className={WS_TR}>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs tabular-nums')}>{new Date(r.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className={WS_TD}>{nameOf(r.user_id)}</td>
                  <td className={WS_TD}>{ACTION_LABEL[r.action] || r.action}</td>
                  <td className={WS_TD}>{r.client_name || ''}</td>
                  <td className={cn(WS_TD, 'border-r-0')}>{nameOf(r.actor_id)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
};

export default ClientAccessTab;

// Settings › Controls on the phone (PStFirm board 2). Each policy says its value
// as a word; opening one shows what it does and the risk of loosening it, and
// changing it is a sheet that asks the reason (setPolicy through the page's own
// confirm, gst_policy_set in the database). Per client and History follow.
import React, { useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ChipRow, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { describePolicyValue, type PolicyDef, type PolicyLogRow, type PolicyScope, type PolicyValue, type PolicyValueRow } from '@/lib/policies';
import { Hint, ToneWord, whenIst, type Tone } from './parts';

type From = 'client' | 'group' | 'firm' | 'default';
export interface Resolved { value: PolicyValue; from: From; row?: PolicyValueRow }
const FROM: Record<From, string> = { client: "Client's own", group: 'Group', firm: 'Firm', default: 'Product default' };

const toneOf = (v: unknown): Tone => (v === 'liberal' || v === 'off' ? 'warn' : v === 'approval' ? 'info' : v === 'strict' || v === 'on' ? 'ok' : 'muted');

export interface ControlsPhoneProps {
  loading: boolean;
  loadError: string | null;
  canEdit: boolean;
  defs: PolicyDef[];
  values: PolicyValueRow[];
  log: PolicyLogRow[];
  clients: { id: string; name: string; gstin: string | null }[];
  resolveFor: (def: PolicyDef, clientId: string | null) => Resolved;
  /** The desktop's own editor for a value (three-state switch, number, per item). */
  renderEditor: (def: PolicyDef, value: PolicyValue, onPick: (v: PolicyValue) => void) => React.ReactNode;
  onAsk: (def: PolicyDef, scope: PolicyScope, scopeId: string | null, scopeName: string, value: PolicyValue | null) => void;
  pending: { def: PolicyDef; scopeName: string; value: PolicyValue | null } | null;
  reason: string;
  onReason: (v: string) => void;
  reasonMin: number;
  saving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ControlsPhone: React.FC<ControlsPhoneProps> = (p) => {
  const [view, setView] = useState<'firm' | 'client' | 'history'>('firm');
  const [mod, setMod] = useState('all');
  const [open, setOpen] = useState<{ def: PolicyDef; clientId: string | null } | null>(null);
  const [clientId, setClientId] = useState('');
  const modules = useMemo(() => [...new Set(p.defs.map((d) => d.module))], [p.defs]);
  const defByKey = useMemo(() => new Map(p.defs.map((d) => [d.key, d])), [p.defs]);
  const shown = p.defs.filter((d) => mod === 'all' || d.module === mod);
  const clientName = (id: string | null) => p.clients.find((c) => c.id === id)?.name ?? 'Client';

  const row = (d: PolicyDef, cid: string | null) => {
    const r = p.resolveFor(d, cid);
    const differ = cid == null && d.per_client ? new Set(p.values.filter((v) => v.policy === d.key && v.scope !== 'firm').map((v) => `${v.scope}:${v.scope_id}`)).size : 0;
    return (
      <ListRow key={d.key} onClick={() => setOpen({ def: d, clientId: cid })} title={d.label}
        sub={`${FROM[r.from]}${differ ? ` · ${differ} group / client${differ === 1 ? '' : 's'} differ` : ''}${d.locked ? ' · locked' : !d.enforced ? ' · not yet enforced' : ''}`}
        trailing={<ToneWord tone={toneOf(r.value)}>{describePolicyValue(d, r.value)}</ToneWord>} />
    );
  };

  const o = open ? { ...open, r: p.resolveFor(open.def, open.clientId) } : null;
  const own = o && o.clientId ? p.values.find((v) => v.policy === o.def.key && v.scope === 'client' && v.scope_id === o.clientId) : null;

  return (
    <PhonePage title="Controls" back="/settings">
      <Segmented label="Controls" value={view} onChange={(k) => setView(k as typeof view)}
        options={[{ key: 'firm', label: 'Firm' }, { key: 'client', label: 'Per client' }, { key: 'history', label: 'History' }]} />
      {p.loadError ? <Hint className="text-destructive">{p.loadError}</Hint> : null}
      {!p.canEdit ? <Hint>You can read the controls. Changing them needs the duty: Manage policies.</Hint> : null}
      {p.loading ? <SkeletonList rows={6} /> : view === 'firm' ? (
        <>
          <ChipRow label="Area" value={mod} onChange={setMod}
            chips={[{ key: 'all', label: 'All', count: p.defs.length }, ...modules.map((m) => ({ key: m, label: m, count: p.defs.filter((d) => d.module === m).length }))]} />
          {(mod === 'all' ? modules : [mod]).map((m) => {
            const rows = shown.filter((d) => d.module === m);
            return rows.length ? <ListGroup key={m} label={m}>{rows.map((d) => row(d, null))}</ListGroup> : null;
          })}
        </>
      ) : view === 'client' ? (
        <>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">Client
            <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
              <option value="">Choose a client</option>
              {p.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {clientId ? (
            <ListGroup label="Per-client controls">{p.defs.filter((d) => d.per_client && !d.locked).map((d) => row(d, clientId))}</ListGroup>
          ) : <EmptyState title="Choose a client" body="Its controls show where they come from: its own, its group's or the firm's." />}
          <Hint>Client groups are set up on the desktop.</Hint>
        </>
      ) : p.log.length === 0 ? <EmptyState title="No changes yet" /> : (
        <ListGroup>
          {p.log.slice(0, 100).map((l) => {
            const d = l.policy ? defByKey.get(l.policy) : undefined;
            return (
              <ListRow key={l.id} title={d?.label ?? (l.policy ?? 'Client group')}
                sub={`${describePolicyValue(d, l.old_value)} → ${describePolicyValue(d, l.new_value)} · ${l.scope}${l.scope_name ? `: ${l.scope_name}` : ''} · ${l.set_by_name ?? ''}, ${whenIst(l.at)} · ${l.reason}`} />
            );
          })}
        </ListGroup>
      )}

      <Drawer shouldScaleBackground={false} open={!!o && !p.pending} onOpenChange={(x) => { if (!x) setOpen(null); }}>
        <DrawerContent className="max-h-[92dvh] overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          {o ? (
            <>
              <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{o.def.label}</DrawerTitle>
              <DrawerDescription className="text-sm">{o.clientId ? clientName(o.clientId) : 'For the firm'} · {o.def.module}</DrawerDescription>
              <KeyValueCard className="mt-3" rows={[
                { label: 'Now', value: describePolicyValue(o.def, o.r.value) },
                { label: 'From', value: FROM[o.r.from] },
                ...(o.r.row ? [{ label: 'Set by', value: `${o.r.row.set_by_name ?? 'someone'}, ${whenIst(o.r.row.set_at)}` }] : []),
              ]} note={o.def.help ?? undefined} />
              {o.def.risk ? <p className="mt-3 rounded-xl bg-destructive/10 px-3 py-2.5 text-[13px] text-destructive">{o.def.risk}</p> : null}
              <div className="mt-4">
                {o.def.locked ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lock className="h-4 w-4" aria-hidden />Locked: this control cannot be changed.</p>
                ) : !p.canEdit ? (
                  <p className="text-sm text-muted-foreground">Changing it needs the duty: Manage policies.</p>
                ) : p.renderEditor(o.def, own ? own.value : o.r.value, (v) => p.onAsk(o.def, o.clientId ? 'client' : 'firm', o.clientId, o.clientId ? clientName(o.clientId) : 'Firm', v))}
              </div>
              {own && p.canEdit ? (
                <button type="button" className="mt-4 h-11 w-full rounded-xl border border-input text-[15px] font-semibold"
                  onClick={() => p.onAsk(o.def, 'client', o.clientId, clientName(o.clientId), null)}>Follow the group / firm again</button>
              ) : null}
            </>
          ) : <DrawerTitle className="sr-only">Control</DrawerTitle>}
        </DrawerContent>
      </Drawer>

      <Drawer shouldScaleBackground={false} open={!!p.pending} onOpenChange={(x) => { if (!x && !p.saving) p.onCancel(); }}>
        <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{p.pending?.def.label ?? 'Change'}</DrawerTitle>
          <DrawerDescription className="text-[15px] text-foreground/80">
            {p.pending ? `${p.pending.scopeName}: ${p.pending.value === null ? 'follow the next level again' : describePolicyValue(p.pending.def, p.pending.value)}` : ''}
          </DrawerDescription>
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">Reason (at least {p.reasonMin} characters)
            <textarea rows={3} value={p.reason} onChange={(e) => p.onReason(e.target.value)} className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
          </label>
          <div className="mt-5 flex gap-2.5">
            <button type="button" onClick={p.onCancel} disabled={p.saving} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
            <button type="button" onClick={() => { p.onConfirm(); setOpen(null); }} disabled={p.saving || p.reason.trim().length < p.reasonMin}
              className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">Save</button>
          </div>
        </DrawerContent>
      </Drawer>
    </PhonePage>
  );
};

export default ControlsPhone;

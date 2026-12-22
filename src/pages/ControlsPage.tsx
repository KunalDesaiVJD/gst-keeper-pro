/**
 * Settings → Controls (/controls): the firm's strict / needs-approval / liberal
 * switchboard (Phase 3 of docs/ROLES_DUTIES_CONTRACT.md).
 *
 * Firm defaults, client groups and per-client values of every policy, each
 * with its risk if loosened, a Locked badge for product rules, and "Not yet
 * enforced" for a switch whose rule is not wired yet. A change asks a reason
 * and goes through gst_policy_set (the duty manage_policies; the database
 * refuses anyone else). Every change is on the History tab and exports as a
 * working paper through the Reports Hub's Big4 export.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, History, Info, Loader2, Lock, Pencil, Plus, SlidersHorizontal, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { MultiSelectPopover } from '@/components/ui/multi-select-popover';
import { Badge } from '@/components/gstr9/badge';
import { ContextBar, InfoBanner, KpiStrip, MoreMenu, RowMenu, SaveStamp, TableCard, type KpiItem } from '@/components/page';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_BTN, WS_PAGE, WS_TAB, WS_TAB_ACTIVE, WS_TABS_LIST, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR, WS_TR_HEADING } from '@/components/workspace/theme';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import ControlsPhone from '@/pages/phone/admin/ControlsPhone';
import { renderReportToExcel, type ReportTable } from '@/utils/allClientsReports';
import { downloadReportPdf } from '@/lib/reportExport/pdf';
import {
  canManagePolicies, deleteClientGroup, describePolicyValue, loadClientGroups, loadPolicyDefs, loadPolicyLog, loadPolicyValues,
  optionLabel, policyOptions, saveClientGroup, setPolicy, useInvalidatePolicies,
  type ClientGroup, type PolicyDef, type PolicyLogRow, type PolicyScope, type PolicyValue, type PolicyValueRow,
} from '@/lib/policies';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { mergeForm } from '@/lib/liveForm';

interface ClientLite { id: string; name: string; gstin: string | null }

interface PendingChange {
  def: PolicyDef;
  scope: PolicyScope;
  scopeId: string | null;
  scopeName: string;
  value: PolicyValue | null;
  /** What this scope held when the change was asked: someone else's newer value is never written over. */
  before: unknown;
}

const REASON_MIN = 5;

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What one scope holds of its own, if anything. */
const storedValue = (values: PolicyValueRow[], policy: string, scope: PolicyScope, scopeId: string | null) =>
  values.find((v) => v.policy === policy && v.scope === scope && (v.scope_id ?? null) === (scopeId ?? null));

/** Where a client's value comes from, as the database resolves it (client, group, firm, default). */
function resolve(def: PolicyDef, values: PolicyValueRow[], groupOf: Map<string, string>, clientId: string | null) {
  const own = clientId && def.per_client ? values.find((v) => v.policy === def.key && v.scope === 'client' && v.scope_id === clientId) : undefined;
  if (own) return { value: own.value, from: 'client' as const, row: own };
  const gid = clientId ? groupOf.get(clientId) : undefined;
  const grp = gid && def.per_client ? values.find((v) => v.policy === def.key && v.scope === 'group' && v.scope_id === gid) : undefined;
  if (grp) return { value: grp.value, from: 'group' as const, row: grp };
  const firm = values.find((v) => v.policy === def.key && v.scope === 'firm');
  if (firm) return { value: firm.value, from: 'firm' as const, row: firm };
  return { value: def.default_value, from: 'default' as const, row: undefined };
}

const FROM_LABEL = { client: "client's own", group: 'group', firm: 'firm default', default: 'product default' };

type ControlsTab = 'firm' | 'groups' | 'client' | 'history';
const TABS: { id: ControlsTab; label: string }[] = [
  { id: 'firm', label: 'Firm defaults' },
  { id: 'groups', label: 'Client groups' },
  { id: 'client', label: 'Per client' },
  { id: 'history', label: 'History' },
];
const LEVEL_LABEL: Record<PolicyScope, string> = { firm: 'Firm', group: 'Group', client: 'Client' };
const RANGE_DAYS: Record<string, number> = { '30': 30, '90': 90, '365': 365 };
const MEMBER_CHIPS = 12;

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// ── One control's value editor: the three-state switch, a number, a per-item map ──
const Segmented: React.FC<{ options: string[]; value: string | null; disabled: boolean; onPick: (v: string) => void }> = ({ options, value, disabled, onPick }) => (
  <div className="inline-flex flex-wrap gap-0.5 rounded-md border bg-muted/40 p-0.5" role="radiogroup">
    {options.map((o) => (
      <button
        key={o}
        type="button"
        role="radio"
        aria-checked={value === o}
        disabled={disabled}
        onClick={() => value !== o && onPick(o)}
        className={cn(
          'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed',
          value === o ? 'bg-primary text-primary-foreground shadow' : 'text-foreground/80 hover:bg-card',
          disabled && value !== o && 'opacity-50',
        )}
      >
        {optionLabel(o)}
      </button>
    ))}
  </div>
);

const NumberEditor: React.FC<{ def: PolicyDef; value: number; disabled: boolean; onPick: (v: number) => void }> = ({ def, value, disabled, onPick }) => {
  const [draft, setDraft] = useState(String(value));
  // A value saved elsewhere shows here, unless another is being typed.
  const was = useRef(String(value));
  useEffect(() => { const from = was.current; was.current = String(value); setDraft((d) => (d === from ? String(value) : d)); }, [value]);
  const a = Array.isArray(def.allowed) ? {} : def.allowed;
  const n = Number(draft);
  const ok = draft.trim() !== '' && Number.isInteger(n) && (a.min === undefined || n >= a.min) && (a.max === undefined || n <= a.max);
  return (
    <div className="flex items-center gap-1.5">
      <Input type="number" className="h-8 w-24 text-xs" value={draft} min={a.min} max={a.max} step={a.step ?? 1}
        disabled={disabled} onChange={(e) => setDraft(e.target.value)} aria-label={def.label} />
      <span className="text-xs text-muted-foreground">{a.unit === 'Rs' ? '₹' : a.unit}{a.min !== undefined ? ` (${a.min} to ${a.max})` : ''}</span>
      {!disabled && n !== value && (
        <Button size="sm" variant="outline" className={WS_BTN} disabled={!ok} onClick={() => onPick(n)}>Set</Button>
      )}
    </div>
  );
};

const ThresholdEditor: React.FC<{ def: PolicyDef; value: Record<string, unknown>; disabled: boolean; onPick: (v: Record<string, unknown>) => void }> = ({ def, value, disabled, onPick }) => {
  const field = (!Array.isArray(def.allowed) && def.allowed.threshold) || 'turnover';
  const choice = typeof value.choice === 'string' ? value.choice : 'always';
  const current = typeof value[field] === 'number' ? (value[field] as number) : 0;
  const [draft, setDraft] = useState(current ? String(current) : '');
  const [choosing, setChoosing] = useState<string | null>(null);
  const was = useRef(current ? String(current) : '');
  useEffect(() => {
    const from = was.current;
    was.current = current ? String(current) : '';
    setDraft((d) => (d === from ? was.current : d));
    setChoosing(null);
  }, [current, choice]);
  const shown = choosing ?? choice;
  const n = Number(draft);
  return (
    <div className="space-y-1.5">
      <Segmented options={policyOptions(def)} value={shown} disabled={disabled}
        onPick={(o) => (o === 'above' ? setChoosing('above') : onPick({ choice: o }))} />
      {shown === 'above' && (
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">₹</span>
          <Input type="number" className="h-8 w-36 text-xs" value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} aria-label={`${def.label}: ${field}`} />
          {!disabled && (choice !== 'above' || n !== current) && (
            <Button size="sm" variant="outline" className={WS_BTN} disabled={!(n > 0)} onClick={() => onPick({ choice: 'above', [field]: n })}>Set</Button>
          )}
        </div>
      )}
    </div>
  );
};

const PerItemEditor: React.FC<{ def: PolicyDef; items: string[]; value: Record<string, unknown>; fallback: string; disabled: boolean; onPick: (v: Record<string, string>) => void }> = ({ def, items, value, fallback, disabled, onPick }) => (
  <div className="space-y-1">
    {items.length === 0 && <p className="text-xs text-muted-foreground">No items to set.</p>}
    {items.map((it) => {
      const cur = typeof value[it] === 'string' ? (value[it] as string) : fallback;
      return (
        <div key={it} className="flex items-center justify-between gap-2">
          <span className="text-xs">{it}</span>
          <Segmented options={policyOptions(def)} value={cur} disabled={disabled}
            onPick={(o) => onPick({ ...(value as Record<string, string>), [it]: o })} />
        </div>
      );
    })}
  </div>
);

const PolicyEditor: React.FC<{ def: PolicyDef; value: PolicyValue; disabled: boolean; formItems: string[]; onPick: (v: PolicyValue) => void }> = ({ def, value, disabled, formItems, onPick }) => {
  if (def.kind === 'number') return <NumberEditor def={def} value={typeof value === 'number' ? value : Number(def.default_value)} disabled={disabled} onPick={onPick} />;
  const a = Array.isArray(def.allowed) ? null : def.allowed;
  if (a?.threshold) return <ThresholdEditor def={def} value={(value && typeof value === 'object' ? value : {}) as Record<string, unknown>} disabled={disabled} onPick={onPick} />;
  if (a?.per) {
    const items = a.items ?? formItems;
    const dflt = (def.default_value && typeof def.default_value === 'object' ? def.default_value : {}) as Record<string, string>;
    const fallback = a.per === 'form' ? 'on' : (policyOptions(def)[0] ?? '');
    const merged = { ...dflt, ...((value && typeof value === 'object' ? value : {}) as Record<string, unknown>) };
    return <PerItemEditor def={def} items={items} value={merged} fallback={fallback} disabled={disabled} onPick={onPick} />;
  }
  return <Segmented options={policyOptions(def)} value={typeof value === 'string' ? value : null} disabled={disabled} onPick={onPick} />;
};

const StatusBadges: React.FC<{ def: PolicyDef }> = ({ def }) => (
  <div className="flex flex-wrap gap-1">
    {def.locked && <Badge variant="secondary" className="gap-1"><Lock className="h-3 w-3" />Locked</Badge>}
    {!def.locked && def.enforced && (
      <Tooltip>
        <TooltipTrigger asChild><span><Badge variant="success">Enforced</Badge></span></TooltipTrigger>
        <TooltipContent className="max-w-sm text-xs">{def.enforced_where}</TooltipContent>
      </Tooltip>
    )}
    {!def.locked && !def.enforced && (
      <Tooltip>
        <TooltipTrigger asChild><span><Badge variant="warning">Not yet enforced</Badge></span></TooltipTrigger>
        <TooltipContent className="max-w-sm text-xs">The switch is kept; it changes nothing yet. {def.enforced_where}</TooltipContent>
      </Tooltip>
    )}
    {def.per_client && !def.locked && <Badge variant="outline">Per client</Badge>}
  </div>
);

const ControlName: React.FC<{ def: PolicyDef }> = ({ def }) => (
  <div className="min-w-[14rem]">
    <div className="flex items-center gap-1 font-medium">
      {def.label}
      {def.help && (
        <Tooltip>
          <TooltipTrigger asChild><button type="button" className="text-muted-foreground" aria-label={`About ${def.label}`}><Info className="h-3.5 w-3.5" /></button></TooltipTrigger>
          <TooltipContent className="max-w-sm text-xs">{def.help}</TooltipContent>
        </Tooltip>
      )}
    </div>
  </div>
);

// ── The page ────────────────────────────────────────────────────────────────
const ControlsPage: React.FC = () => {
  const [defs, setDefs] = useState<PolicyDef[]>([]);
  const [values, setValues] = useState<PolicyValueRow[]>([]);
  const [groups, setGroups] = useState<ClientGroup[]>([]);
  const [log, setLog] = useState<PolicyLogRow[]>([]);
  const [clients, setClients] = useState<ClientLite[]>([]);
  const [formItems, setFormItems] = useState<string[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [clientId, setClientId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [groupDialog, setGroupDialog] = useState<{ id: string | null; name: string; members: string[]; reason: string } | null>(null);
  const [groupDelete, setGroupDelete] = useState<{ group: ClientGroup; reason: string } | null>(null);
  // The group as the dialog opened it: its save sends the whole list, so what others changed meanwhile is merged in first.
  const groupBase = useRef<{ name: string; members: Set<string> } | null>(null);
  const editGroup = (g: ClientGroup) => {
    groupBase.current = { name: g.name, members: new Set(g.members) };
    setGroupDialog({ id: g.id, name: g.name, members: g.members, reason: '' });
  };
  const invalidatePolicies = useInvalidatePolicies();
  const { isPhoneLayout } = useDevice();
  // Layout state only (v3): the tab in the header, the tiles and the table cards' filters.
  const [tab, setTab] = useState<ControlsTab>('firm');
  const [firmTile, setFirmTile] = useState<string | null>(null);
  const [firmSearch, setFirmSearch] = useState('');
  const [firmModule, setFirmModule] = useState('all');
  const [allMembers, setAllMembers] = useState(false);
  const [histSearch, setHistSearch] = useState('');
  const [histLevel, setHistLevel] = useState('all');
  const [histBy, setHistBy] = useState('all');
  const [histRange, setHistRange] = useState('all');

  const loadSeq = useRef(0);
  // `quiet`: another person's change. A failed read is thrown so it is tried again.
  const reload = useCallback(async (quiet = false) => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoadError(null);
    try {
      const [d, v, g, l, c, can, forms] = await Promise.all([
        loadPolicyDefs(), loadPolicyValues(), loadClientGroups(), loadPolicyLog(),
        supabase.from('clients').select('id, name, gstin').order('name'),
        canManagePolicies(),
        supabase.from('notice_form_rules' as never).select('form_code, auto_close_reason'),
      ]);
      if (quiet && (c.error || forms.error)) throw c.error || forms.error;
      if (seq !== loadSeq.current) return;
      setDefs(d); setValues(v); setGroups(g); setLog(l); setCanEdit(can);
      setClients(((c.data ?? []) as ClientLite[]));
      const fr = ((forms.data ?? []) as unknown as { form_code: string; auto_close_reason: string | null }[])
        .filter((r) => r.auto_close_reason).map((r) => r.form_code);
      setFormItems([...new Set(fr)].sort());
    } catch (e) {
      if (quiet) throw e;
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useLiveChanges(['gst_policy_values', 'gst_client_groups', 'gst_client_group_members'], { minGapMs: 2000 }, async (e) => {
    await reload(true);
    noteLiveUpdate(e, 'Controls');
  });

  const groupOf = useMemo(() => {
    const m = new Map<string, string>();
    groups.forEach((g) => g.members.forEach((c) => m.set(c, g.id)));
    return m;
  }, [groups]);
  const defByKey = useMemo(() => new Map(defs.map((d) => [d.key, d])), [defs]);
  const clientName = useCallback((id: string | null) => clients.find((c) => c.id === id)?.name ?? 'Client', [clients]);
  const switchable = defs.filter((d) => !d.locked);
  const perClient = switchable.filter((d) => d.per_client);
  const modules = useMemo(() => [...new Set(defs.map((d) => d.module))], [defs]);

  const ask = (def: PolicyDef, scope: PolicyScope, scopeId: string | null, scopeName: string, value: PolicyValue | null) => {
    setReason('');
    setPending({ def, scope, scopeId, scopeName, value, before: storedValue(values, def.key, scope, scopeId)?.value ?? null });
  };

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      const now = await loadPolicyValues();
      const held = storedValue(now, pending.def.key, pending.scope, pending.scopeId);
      if (!sameValue(held?.value, pending.before)) {
        setValues(now);
        setPending(null);
        toast.error(`Nothing was saved: ${held?.set_by_name ?? 'someone else'} changed ${pending.def.label} a moment ago. The latest is shown now; set it again if you still want to.`);
        return;
      }
      await setPolicy(pending.def.key, pending.scope, pending.scopeId, pending.value, reason.trim());
      toast.success(`${pending.def.label}: ${pending.value === null ? 'follows the next level again' : describePolicyValue(pending.def, pending.value)} (${pending.scopeName}).`);
      setPending(null);
      invalidatePolicies();
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const saveGroup = async () => {
    if (!groupDialog) return;
    setSaving(true);
    try {
      let send = { name: groupDialog.name, members: new Set(groupDialog.members) };
      if (groupDialog.id && groupBase.current) {
        const fresh = (await loadClientGroups()).find((g) => g.id === groupDialog.id);
        if (!fresh) throw new Error('Nothing was saved: someone else has removed this group.');
        const theirs = { name: fresh.name, members: new Set(fresh.members) };
        const m = mergeForm(groupBase.current, send, theirs);
        groupBase.current = theirs;
        setGroupDialog({ ...groupDialog, name: m.form.name, members: [...m.form.members] });
        if (m.clashes.length) throw new Error(`Nothing was saved: someone else renamed this group to "${fresh.name}" meanwhile. Save again to use your name instead.`);
        send = m.form;
      }
      const id = await saveClientGroup(groupDialog.id, send.name.trim(), [...send.members], groupDialog.reason.trim());
      toast.success(`Group "${send.name.trim()}" saved.`);
      setGroupDialog(null);
      setGroupId(id);
      invalidatePolicies();
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const removeGroup = async () => {
    if (!groupDelete) return;
    setSaving(true);
    try {
      await deleteClientGroup(groupDelete.group.id, groupDelete.reason.trim());
      toast.success(`Group "${groupDelete.group.name}" removed; its clients follow the firm default.`);
      setGroupDelete(null);
      setGroupId('');
      invalidatePolicies();
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // ── Exports (the Reports Hub's working-paper layout) ──
  const registerTable = (): ReportTable => ({
    title: 'Controls register',
    subtitle: `Firm defaults · ${new Date().toLocaleDateString('en-IN')}`,
    headers: ['Module', 'Control', 'Firm value', 'Set by', 'Reason', 'Risk if loosened', 'Status', 'Per client', 'Enforced where'],
    rows: defs.map((d) => {
      const r = resolve(d, values, groupOf, null);
      return [d.module, d.label, describePolicyValue(d, r.value), r.row?.set_by_name ?? (r.from === 'default' ? 'Product default' : ''),
        r.row?.reason ?? '', d.risk, d.locked ? 'Locked' : d.enforced ? 'Enforced' : 'Not yet enforced', d.per_client ? 'Yes' : 'No', d.enforced_where ?? ''];
    }),
    fileNameBase: 'Controls_Register',
    columnWidths: [16, 34, 22, 16, 28, 44, 16, 10, 48],
  });
  const historyTable = (): ReportTable => ({
    title: 'Controls history',
    subtitle: `Every change of a control or client group · ${new Date().toLocaleDateString('en-IN')}`,
    headers: ['When', 'Control', 'Level', 'Old value', 'New value', 'Reason', 'By', 'Where'],
    rows: log.map((l) => {
      const d = l.policy ? defByKey.get(l.policy) : undefined;
      return [new Date(l.at).toLocaleString('en-IN'), d?.label ?? (l.policy ?? 'Client group'),
        `${l.scope}${l.scope_name ? `: ${l.scope_name}` : ''}`, describePolicyValue(d, l.old_value), describePolicyValue(d, l.new_value),
        l.reason, l.set_by_name ?? '', l.source];
    }),
    fileNameBase: 'Controls_History',
    columnWidths: [20, 34, 26, 22, 22, 36, 16, 12],
  });

  // A table of per-client controls for one group or one client: the firm's value, the group's,
  // the scope's own (editable) and the value that applies, so the order of precedence reads across.
  const scopedTable = (scope: 'group' | 'client', id: string, name: string) => {
    const gid = scope === 'client' ? groupOf.get(id) : undefined;
    return (
      <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
        <table className={cn(WS_TABLE, 'min-w-[960px]')}>
          <thead>
            <tr>
              <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Control</th>
              <th className={WS_TH}>Firm</th>
              {scope === 'client' && <th className={WS_TH}>Group</th>}
              <th className={WS_TH}>{scope === 'group' ? 'This group' : 'This client'}</th>
              <th className={WS_TH}>Applies</th>
              <th className={WS_TH}>Reason</th>
              <th className={WS_TH}>Status</th>
            </tr>
          </thead>
          <tbody>
            {perClient.map((d) => {
              const own = values.find((v) => v.policy === d.key && v.scope === scope && v.scope_id === id);
              const firm = resolve(d, values, new Map(), null);
              const grp = gid ? values.find((v) => v.policy === d.key && v.scope === 'group' && v.scope_id === gid) : undefined;
              const eff = scope === 'client' ? resolve(d, values, groupOf, id) : (own ? { value: own.value, from: 'group' as const } : firm);
              return (
                <tr key={d.key} className={cn(WS_TR, own && 'bg-primary/[0.04]')}>
                  <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card')}>
                    <ControlName def={d} />
                    <p className="mt-0.5 max-w-xs text-xs text-muted-foreground">{d.risk}</p>
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>{describePolicyValue(d, firm.value)}</td>
                  {scope === 'client' && (
                    <td className={cn(WS_TD, 'text-xs')}>{grp ? describePolicyValue(d, grp.value) : <span className="text-muted-foreground">—</span>}</td>
                  )}
                  <td className={WS_TD}>
                    <PolicyEditor def={d} value={own ? own.value : eff.value} disabled={!canEdit} formItems={formItems}
                      onPick={(v) => ask(d, scope, id, name, v)} />
                    {!own && <div className="mt-1 text-[11px] text-muted-foreground">Follows the {scope === 'client' && grp ? 'group' : 'firm'}</div>}
                  </td>
                  <td className={WS_TD}>
                    <div className="text-xs font-medium">{describePolicyValue(d, eff.value)}</div>
                    <div className="text-[11px] text-muted-foreground">from the {FROM_LABEL[eff.from]}</div>
                  </td>
                  <td className={cn(WS_TD, 'max-w-[16rem] text-xs')}>
                    {own ? (
                      <div className="space-y-0.5">
                        <div>{own.reason}</div>
                        <div className="text-[11px] text-muted-foreground">Set by {own.set_by_name ?? 'someone'}</div>
                        {canEdit && (
                          <button type="button" className="text-[11px] text-primary underline" onClick={() => ask(d, scope, id, name, null)}>
                            {scope === 'client' ? 'Follow the group / firm' : 'Follow the firm'}
                          </button>
                        )}
                      </div>
                    ) : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className={WS_TD}><StatusBadges def={d} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  if (isPhoneLayout) {
    return (
      <ControlsPhone
        loading={loading} loadError={loadError} canEdit={canEdit}
        defs={defs} values={values} log={log} clients={clients}
        resolveFor={(d, cid) => resolve(d, values, groupOf, cid)}
        renderEditor={(d, v, onPick) => <PolicyEditor def={d} value={v} disabled={!canEdit} formItems={formItems} onPick={onPick} />}
        onAsk={ask}
        pending={pending} reason={reason} onReason={setReason} reasonMin={REASON_MIN}
        saving={saving} onConfirm={() => void confirm()} onCancel={() => setPending(null)}
      />
    );
  }

  if (loading) {
    return <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading the controls…</div>;
  }

  const group = groups.find((g) => g.id === groupId) ?? null;
  const lockedDefs = defs.filter((d) => d.locked);

  // ── Firm defaults: tiles filter the table; product rules sit in their own card ──
  const firmTiles: KpiItem[] = [
    { key: 'all', label: 'All controls', value: defs.length, hint: `${switchable.length} firm values · ${lockedDefs.length} product rules` },
    { key: 'enforced', label: 'Enforced', value: switchable.filter((d) => d.enforced).length, hint: 'The app holds them today', tone: 'ok' },
    { key: 'notyet', label: 'Not yet enforced', value: switchable.filter((d) => !d.enforced).length, hint: 'Recorded, changes nothing yet', tone: 'warn' },
    { key: 'perclient', label: 'Per client', value: perClient.length, hint: 'A group or client may differ', tone: 'info' },
  ];
  const fq = firmSearch.trim().toLowerCase();
  const firmMatch = (d: PolicyDef) =>
    (firmModule === 'all' || d.module === firmModule)
    && (!fq || `${d.label} ${d.risk} ${d.help ?? ''} ${d.module}`.toLowerCase().includes(fq));
  const firmRows = switchable.filter((d) => firmMatch(d)
    && (firmTile === 'enforced' ? d.enforced : firmTile === 'notyet' ? !d.enforced : firmTile === 'perclient' ? d.per_client : true));
  const lockedRows = firmTile && firmTile !== 'all' ? [] : lockedDefs.filter(firmMatch);

  // ── History filters (on the loaded history only) ──
  const people = [...new Set(log.map((l) => l.set_by_name ?? 'System'))].sort();
  const hq = histSearch.trim().toLowerCase();
  const since = RANGE_DAYS[histRange] ? Date.now() - RANGE_DAYS[histRange] * 86_400_000 : null;
  const histRows = log.filter((l) => {
    const d = l.policy ? defByKey.get(l.policy) : undefined;
    if (histLevel !== 'all' && l.scope !== histLevel) return false;
    if (histBy !== 'all' && (l.set_by_name ?? 'System') !== histBy) return false;
    if (since !== null && new Date(l.at).getTime() < since) return false;
    if (hq && !`${d?.label ?? l.policy ?? 'Client group'} ${l.reason} ${l.scope_name ?? ''}`.toLowerCase().includes(hq)) return false;
    return true;
  });

  // ── Per client: its group and its last change ──
  const clientGroup = clientId ? groups.find((g) => g.id === groupOf.get(clientId)) : undefined;
  const clientLast = clientId ? log.find((l) => l.scope === 'client' && l.scope_id === clientId) : undefined;
  const clientOwnCount = clientId ? values.filter((v) => v.scope === 'client' && v.scope_id === clientId).length : 0;
  const groupDiffer = (gid: string) => values.filter((v) => v.scope === 'group' && v.scope_id === gid).length;

  const exportExcel = (t: () => ReportTable) => void renderReportToExcel(t()).catch((e) => toast.error('Excel not written: ' + (e instanceof Error ? e.message : String(e))));
  const exportPdf = (t: () => ReportTable) => void downloadReportPdf(t()).catch((e) => toast.error('PDF not written: ' + (e instanceof Error ? e.message : String(e))));

  const headerActions = tab === 'firm' ? (
    <MoreMenu items={[
      { key: 'reg-xl', label: 'Export register (Excel)', icon: <Download />, disabled: !defs.length, onSelect: () => exportExcel(registerTable) },
      { key: 'reg-pdf', label: 'Export register (PDF)', icon: <FileText />, disabled: !defs.length, onSelect: () => exportPdf(registerTable) },
    ]} />
  ) : tab === 'groups' ? (canEdit ? (
    <Button size="sm" className={WS_BTN} onClick={() => setGroupDialog({ id: null, name: '', members: [], reason: '' })}>
      <Plus className="h-3.5 w-3.5" />New group
    </Button>
  ) : undefined) : tab === 'history' ? (
    <>
      <Button size="sm" className={WS_BTN} disabled={!log.length} onClick={() => exportExcel(historyTable)}>
        <Download className="h-3.5 w-3.5" />Export Excel
      </Button>
      <MoreMenu items={[
        { key: 'hist-pdf', label: 'Export PDF', icon: <FileText />, disabled: !log.length, onSelect: () => exportPdf(historyTable) },
      ]} />
    </>
  ) : undefined;

  return (
    <div className={WS_PAGE}>
      <PageHeader compact title="Controls" icon={<SlidersHorizontal />}
        subtitle="Strict, approval or liberal, by level"
        tabs={
          <div role="tablist" aria-label="Controls" className={WS_TABS_LIST}>
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
                onClick={() => setTab(t.id)} className={cn(WS_TAB, 'h-8 px-3', tab === t.id && WS_TAB_ACTIVE)}>
                {t.label}
              </button>
            ))}
          </div>
        }
        actions={headerActions}
      />
      {loadError && <InfoBanner tone="error" lead="Not read.">{loadError}</InfoBanner>}
      {!canEdit && (
        <InfoBanner lead="Read only.">Changing a control needs the duty "Manage policies" (Roles &amp; Responsibilities).</InfoBanner>
      )}

      {tab === 'firm' && (
        <>
          <KpiStrip items={firmTiles} activeKey={firmTile} onSelect={(k) => setFirmTile(k === 'all' ? null : k)} />
          <TableCard
            title="Firm defaults"
            count={firmRows.length}
            description="How the app has always worked; a group or client may differ where marked Per client"
            search={{ value: firmSearch, onChange: setFirmSearch, placeholder: 'Find a control', width: 220 }}
            filters={
              <Select value={firmModule} onValueChange={setFirmModule}>
                <SelectTrigger className="h-9 w-[200px] text-sm" aria-label="Section"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Section: All</SelectItem>
                  {modules.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                </SelectContent>
              </Select>
            }
            bodyClassName="px-0 pb-0"
          >
            <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
              <table className={cn(WS_TABLE, 'min-w-[860px]')}>
                <thead>
                  <tr>
                    <th className={WS_TH}>Control</th>
                    <th className={WS_TH}>Risk if loosened</th>
                    <th className={WS_TH}>Firm value</th>
                    <th className={WS_TH}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {firmRows.length === 0 && (
                    <tr><td className={WS_TD} colSpan={4}><span className="text-sm text-muted-foreground">No control matches.</span></td></tr>
                  )}
                  {modules.filter((m) => firmRows.some((d) => d.module === m)).map((m) => (
                    <React.Fragment key={m}>
                      <tr className={WS_TR_HEADING}><td className={cn(WS_TD, 'text-xs uppercase tracking-wide')} colSpan={4}>{m}</td></tr>
                      {firmRows.filter((d) => d.module === m).map((d) => {
                        const r = resolve(d, values, groupOf, null);
                        return (
                          <tr key={d.key} className={WS_TR}>
                            <td className={WS_TD}><ControlName def={d} /></td>
                            <td className={cn(WS_TD, 'max-w-xs text-xs text-muted-foreground')}>{d.risk}</td>
                            <td className={WS_TD}>
                              <PolicyEditor def={d} value={r.value} disabled={!canEdit} formItems={formItems}
                                onPick={(v) => !sameValue(v, r.value) && ask(d, 'firm', null, 'Firm default', v)} />
                              {r.row && <div className="mt-1 text-[11px] text-muted-foreground">Set by {r.row.set_by_name ?? 'someone'} on {new Date(r.row.set_at).toLocaleDateString('en-IN')}: {r.row.reason}</div>}
                            </td>
                            <td className={WS_TD}><StatusBadges def={d} /></td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </TableCard>

          {lockedRows.length > 0 && (
            <TableCard
              title={<span className="flex items-center gap-1.5"><Lock className="h-4 w-4 text-muted-foreground" />Product rules</span>}
              count={`${lockedRows.length} locked`}
              description="Built into the app; not a setting anyone can loosen"
              bodyClassName="px-0 pb-0"
            >
              <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
                <table className={cn(WS_TABLE, 'min-w-[760px]')}>
                  <thead>
                    <tr>
                      <th className={WS_TH}>Control</th>
                      <th className={WS_TH}>Risk if loosened</th>
                      <th className={WS_TH}>How it holds</th>
                      <th className={WS_TH}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lockedRows.map((d) => (
                      <tr key={d.key} className={WS_TR}>
                        <td className={WS_TD}>
                          <div className="font-medium">{d.label}</div>
                          <div className="text-[11px] text-muted-foreground">{d.module}</div>
                        </td>
                        <td className={cn(WS_TD, 'max-w-xs text-xs text-muted-foreground')}>{d.risk}</td>
                        <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>{d.help}</td>
                        <td className={WS_TD}><StatusBadges def={d} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </TableCard>
          )}
        </>
      )}

      {tab === 'groups' && (
        <div className="grid gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
          <section className="h-fit rounded-xl border bg-card shadow-sm">
            <div className="flex items-center gap-2 px-4 pb-2 pt-3.5">
              <h2 className="text-base font-bold text-foreground">Groups</h2>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground tabular-nums">{groups.length}</span>
            </div>
            <p className="px-4 pb-2 text-xs text-muted-foreground">A client sits in one group at most</p>
            <div className="space-y-1 px-2 pb-2">
              {groups.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No client groups yet.</p>}
              {groups.map((g) => {
                const n = groupDiffer(g.id);
                return (
                  <button key={g.id} type="button" onClick={() => { setGroupId(g.id); setAllMembers(false); }}
                    aria-pressed={g.id === groupId}
                    className={cn('flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/50',
                      g.id === groupId && 'bg-primary/10 ring-1 ring-primary/30')}>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-bold text-primary">{initials(g.name) || <Users className="h-4 w-4" />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{g.name}</span>
                      <span className="block text-xs text-muted-foreground">{g.members.length} client{g.members.length === 1 ? '' : 's'} · {n} differ{n === 1 ? 's' : ''}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {group ? (
            <TableCard
              title={group.name}
              description={`${group.members.length} client${group.members.length === 1 ? '' : 's'} · ${groupDiffer(group.id)} control${groupDiffer(group.id) === 1 ? '' : 's'} differ from the firm`}
              actions={canEdit ? (
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" className={WS_BTN} onClick={() => editGroup(group)}>
                    <Users className="h-3.5 w-3.5" />Add clients
                  </Button>
                  <RowMenu label={`More actions for ${group.name}`} heading={group.name} items={[
                    { key: 'edit', label: 'Edit group (name, clients)', icon: <Pencil />, onSelect: () => editGroup(group) },
                    { key: 'remove', label: 'Remove group…', icon: <Trash2 />, destructive: true, onSelect: () => setGroupDelete({ group, reason: '' }) },
                  ]} />
                </div>
              ) : undefined}
              banner={
                <div className="flex flex-wrap items-center gap-1.5">
                  {group.members.length === 0 && <span className="text-xs text-muted-foreground">No clients in this group.</span>}
                  {(allMembers ? group.members : group.members.slice(0, MEMBER_CHIPS)).map((c) => (
                    <span key={c} className="rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs">{clientName(c)}</span>
                  ))}
                  {group.members.length > MEMBER_CHIPS && (
                    <button type="button" className="text-xs font-medium text-primary underline" onClick={() => setAllMembers((v) => !v)}>
                      {allMembers ? 'Show fewer' : `+ ${group.members.length - MEMBER_CHIPS} more`}
                    </button>
                  )}
                </div>
              }
              footer="A group's value applies to its clients unless a client has its own."
              bodyClassName="px-0 pb-0"
            >
              {scopedTable('group', group.id, `group ${group.name}`)}
            </TableCard>
          ) : (
            <section className="flex min-h-[160px] items-center justify-center rounded-xl border border-dashed bg-card p-6 text-sm text-muted-foreground">
              {groups.length ? 'Choose a group to see its clients and its values.' : canEdit ? 'Make a group with New group.' : 'No client groups yet.'}
            </section>
          )}
        </div>
      )}

      {tab === 'client' && (
        <>
          <ContextBar
            pickers={
              <div className="w-full sm:w-80">
                <SearchableSelect
                  options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin ?? undefined }))}
                  value={clientId}
                  onValueChange={setClientId}
                  placeholder="Choose a client"
                  searchPlaceholder="Search clients…"
                />
              </div>
            }
            chips={clientId ? <Badge variant="outline">Group: {clientGroup?.name ?? 'none'}</Badge> : undefined}
            stamp={clientLast ? (
              <SaveStamp icon={<History className="h-3.5 w-3.5" />}>Last changed by {clientLast.set_by_name ?? 'System'}, {fmtWhen(clientLast.at)}</SaveStamp>
            ) : undefined}
            actions={clientId ? (
              <Button size="sm" variant="outline" className={WS_BTN}
                onClick={() => { setHistSearch(clientName(clientId)); setHistLevel('all'); setTab('history'); }}>
                <History className="h-3.5 w-3.5" />History
              </Button>
            ) : undefined}
          />
          {clientId ? (
            <TableCard
              title={clientName(clientId)}
              count={`${clientOwnCount} own value${clientOwnCount === 1 ? '' : 's'}`}
              description="A client's own value comes before its group's and the firm's"
              footer="Firm-only controls are not listed here; they apply to every client."
              bodyClassName="px-0 pb-0"
            >
              {scopedTable('client', clientId, clientName(clientId))}
            </TableCard>
          ) : (
            <section className="flex min-h-[160px] items-center justify-center rounded-xl border border-dashed bg-card p-6 text-sm text-muted-foreground">
              Choose a client to see its own values beside its group's and the firm's.
            </section>
          )}
        </>
      )}

      {tab === 'history' && (
        <TableCard
          title="History"
          count={histRows.length === log.length ? `${log.length} changes` : `${histRows.length} of ${log.length}`}
          description="Every change, with who made it, why and where: Controls, an older screen holding the same switch, or carried over at set-up"
          search={{ value: histSearch, onChange: setHistSearch, placeholder: 'Control or reason', width: 200 }}
          filters={
            <>
              <Select value={histLevel} onValueChange={setHistLevel}>
                <SelectTrigger className="h-9 w-[130px] text-sm" aria-label="Level"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Level: All</SelectItem>
                  <SelectItem value="firm">Firm</SelectItem>
                  <SelectItem value="group">Group</SelectItem>
                  <SelectItem value="client">Client</SelectItem>
                </SelectContent>
              </Select>
              <Select value={histBy} onValueChange={setHistBy}>
                <SelectTrigger className="h-9 w-[160px] text-sm" aria-label="By"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">By: Anyone</SelectItem>
                  {people.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={histRange} onValueChange={setHistRange}>
                <SelectTrigger className="h-9 w-[140px] text-sm" aria-label="When"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All time</SelectItem>
                  <SelectItem value="30">Last 30 days</SelectItem>
                  <SelectItem value="90">Last 90 days</SelectItem>
                  <SelectItem value="365">Last 12 months</SelectItem>
                </SelectContent>
              </Select>
            </>
          }
          bodyClassName="px-0 pb-0"
        >
          <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh] rounded-none border-x-0 border-b-0')}>
            <table className={cn(WS_TABLE, 'min-w-[980px]')}>
              <thead>
                <tr>
                  <th className={WS_TH}>When</th><th className={WS_TH}>Control</th><th className={WS_TH}>Level</th>
                  <th className={WS_TH}>Old to new</th><th className={WS_TH}>Reason</th>
                  <th className={WS_TH}>By</th><th className={WS_TH}>Where</th>
                </tr>
              </thead>
              <tbody>
                {histRows.length === 0 && (
                  <tr><td className={WS_TD} colSpan={7}><span className="text-sm text-muted-foreground">{log.length ? 'No change matches the filters.' : 'No changes yet.'}</span></td></tr>
                )}
                {histRows.map((l) => {
                  const d = l.policy ? defByKey.get(l.policy) : undefined;
                  const by = l.set_by_name ?? 'System';
                  return (
                    <tr key={l.id} className={WS_TR}>
                      <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmtWhen(l.at)}</td>
                      <td className={cn(WS_TD, 'text-xs font-medium')}>{d?.label ?? (l.policy ?? 'Client group')}</td>
                      <td className={WS_TD}>
                        <Badge variant={l.scope === 'firm' ? 'secondary' : 'outline'} className="whitespace-nowrap text-[11px]">
                          {LEVEL_LABEL[l.scope] ?? l.scope}{l.scope_name ? `: ${l.scope_name}` : ''}
                        </Badge>
                      </td>
                      <td className={cn(WS_TD, 'text-xs')}>
                        <span className="text-muted-foreground line-through">{describePolicyValue(d, l.old_value)}</span>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <span className="font-medium">{describePolicyValue(d, l.new_value)}</span>
                      </td>
                      <td className={cn(WS_TD, 'max-w-[18rem] text-xs')}>{l.reason}</td>
                      <td className={cn(WS_TD, 'text-xs')}>
                        <span className="flex items-center gap-1.5 whitespace-nowrap">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">{l.set_by_name ? initials(l.set_by_name) : 'S'}</span>
                          {by}
                        </span>
                      </td>
                      <td className={cn(WS_TD, 'text-xs')}>{l.source}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </TableCard>
      )}

      {/* The reason prompt for every change */}
      <Dialog open={!!pending} onOpenChange={(o) => !o && !saving && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pending?.def.label}</DialogTitle>
            <DialogDescription>
              {pending && (pending.value === null
                ? `${pending.scopeName} stops having its own value and follows the next level again.`
                : `${pending.scopeName}: ${describePolicyValue(pending.def, pending.value)}.`)}
            </DialogDescription>
          </DialogHeader>
          {pending && <p className="rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">Risk if loosened: {pending.def.risk}</p>}
          {pending && !pending.def.enforced && (
            <p className="text-xs text-muted-foreground">This control is not yet enforced: the value is recorded but changes nothing yet.</p>
          )}
          <div className="space-y-1">
            <Label htmlFor="policy-reason">Reason</Label>
            <Textarea id="policy-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this changes (kept in the history)" rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void confirm()} disabled={saving || reason.trim().length < REASON_MIN}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}Change
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New / edit client group */}
      <Dialog open={!!groupDialog} onOpenChange={(o) => !o && !saving && setGroupDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{groupDialog?.id ? 'Edit client group' : 'New client group'}</DialogTitle>
            <DialogDescription>A client moved into this group leaves its earlier group.</DialogDescription>
          </DialogHeader>
          {groupDialog && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="group-name">Name</Label>
                <Input id="group-name" value={groupDialog.name} onChange={(e) => setGroupDialog({ ...groupDialog, name: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Clients</Label>
                <MultiSelectPopover
                  options={clients.map((c) => ({ value: c.id, label: c.gstin ? `${c.name} (${c.gstin})` : c.name }))}
                  selectedValues={groupDialog.members}
                  onSelectionChange={(v) => setGroupDialog({ ...groupDialog, members: v })}
                  placeholder="Choose clients"
                  searchable
                  searchPlaceholder="Search clients…"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="group-reason">Reason</Label>
                <Textarea id="group-reason" rows={2} value={groupDialog.reason} onChange={(e) => setGroupDialog({ ...groupDialog, reason: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setGroupDialog(null)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void saveGroup()}
              disabled={saving || !groupDialog || groupDialog.name.trim().length < 2 || groupDialog.reason.trim().length < REASON_MIN}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove a client group */}
      <Dialog open={!!groupDelete} onOpenChange={(o) => !o && !saving && setGroupDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove group {groupDelete?.group.name}</DialogTitle>
            <DialogDescription>Its values go; its clients follow their own values or the firm default.</DialogDescription>
          </DialogHeader>
          {groupDelete && (
            <div className="space-y-1">
              <Label htmlFor="group-delete-reason">Reason</Label>
              <Textarea id="group-delete-reason" rows={2} value={groupDelete.reason} onChange={(e) => setGroupDelete({ ...groupDelete, reason: e.target.value })} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setGroupDelete(null)} disabled={saving}>Cancel</Button>
            <Button variant="destructive" onClick={() => void removeGroup()} disabled={saving || !groupDelete || groupDelete.reason.trim().length < REASON_MIN}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ControlsPage;

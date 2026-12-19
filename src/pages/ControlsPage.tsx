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
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileText, Info, Loader2, Lock, Plus, SlidersHorizontal, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { MultiSelectPopover } from '@/components/ui/multi-select-popover';
import { Badge } from '@/components/gstr9/badge';
import { SectionCard } from '@/components/gstr9/ui';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_BTN, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR, WS_TR_HEADING } from '@/components/workspace/theme';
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

interface ClientLite { id: string; name: string; gstin: string | null }

interface PendingChange {
  def: PolicyDef;
  scope: PolicyScope;
  scopeId: string | null;
  scopeName: string;
  value: PolicyValue | null;
}

const REASON_MIN = 5;

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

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
  useEffect(() => setDraft(String(value)), [value]);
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
  useEffect(() => { setDraft(current ? String(current) : ''); setChoosing(null); }, [current, choice]);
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
  const invalidatePolicies = useInvalidatePolicies();
  const { isPhoneLayout } = useDevice();

  const reload = useCallback(async () => {
    setLoadError(null);
    try {
      const [d, v, g, l, c, can, forms] = await Promise.all([
        loadPolicyDefs(), loadPolicyValues(), loadClientGroups(), loadPolicyLog(),
        supabase.from('clients').select('id, name, gstin').order('name'),
        canManagePolicies(),
        supabase.from('notice_form_rules' as never).select('form_code, auto_close_reason'),
      ]);
      setDefs(d); setValues(v); setGroups(g); setLog(l); setCanEdit(can);
      setClients(((c.data ?? []) as ClientLite[]));
      const fr = ((forms.data ?? []) as unknown as { form_code: string; auto_close_reason: string | null }[])
        .filter((r) => r.auto_close_reason).map((r) => r.form_code);
      setFormItems([...new Set(fr)].sort());
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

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
    setPending({ def, scope, scopeId, scopeName, value });
  };

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    try {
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
      const id = await saveClientGroup(groupDialog.id, groupDialog.name.trim(), groupDialog.members, groupDialog.reason.trim());
      toast.success(`Group "${groupDialog.name.trim()}" saved.`);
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
  const exportButtons = (t: () => ReportTable, empty: boolean) => (
    <div className="flex gap-1.5">
      <Button variant="outline" size="sm" className={WS_BTN} disabled={empty}
        onClick={() => void renderReportToExcel(t()).catch((e) => toast.error('Excel not written: ' + (e instanceof Error ? e.message : String(e))))}>
        <Download className="h-3.5 w-3.5" />Excel
      </Button>
      <Button variant="outline" size="sm" className={WS_BTN} disabled={empty}
        onClick={() => void downloadReportPdf(t()).catch((e) => toast.error('PDF not written: ' + (e instanceof Error ? e.message : String(e))))}>
        <FileText className="h-3.5 w-3.5" />PDF
      </Button>
    </div>
  );

  // A table of per-client controls for one group or one client.
  const scopedTable = (scope: 'group' | 'client', id: string, name: string) => (
    <div className={WS_TABLE_WRAP}>
      <table className={WS_TABLE}>
        <thead>
          <tr>
            <th className={WS_TH}>Control</th>
            <th className={WS_TH}>Now</th>
            <th className={WS_TH}>{scope === 'group' ? "Group's value" : "Client's own value"}</th>
            <th className={WS_TH}>Status</th>
          </tr>
        </thead>
        <tbody>
          {perClient.map((d) => {
            const own = values.find((v) => v.policy === d.key && v.scope === scope && v.scope_id === id);
            const eff = scope === 'client' ? resolve(d, values, groupOf, id) : (own ? { value: own.value, from: 'group' as const } : resolve(d, values, new Map(), null));
            return (
              <tr key={d.key} className={WS_TR}>
                <td className={WS_TD}><ControlName def={d} /><p className="mt-0.5 text-xs text-muted-foreground">{d.risk}</p></td>
                <td className={WS_TD}>
                  <div className="text-xs">{describePolicyValue(d, eff.value)}</div>
                  <div className="text-[11px] text-muted-foreground">from the {FROM_LABEL[eff.from]}</div>
                </td>
                <td className={WS_TD}>
                  <PolicyEditor def={d} value={own ? own.value : eff.value} disabled={!canEdit} formItems={formItems}
                    onPick={(v) => ask(d, scope, id, name, v)} />
                  {own && (
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span>Set by {own.set_by_name ?? 'someone'}: {own.reason}</span>
                      {canEdit && (
                        <button type="button" className="underline" onClick={() => ask(d, scope, id, name, null)}>
                          {scope === 'client' ? 'Follow the group / firm' : 'Follow the firm'}
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className={WS_TD}><StatusBadges def={d} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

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

  return (
    <div className={WS_PAGE}>
      <PageHeader compact title="Controls" icon={<SlidersHorizontal />}
        subtitle="Strict, needs approval or liberal: the firm's rules, per client group and per client" />
      {loadError && <p className="text-sm text-destructive">{loadError}</p>}
      {!canEdit && (
        <p className="text-xs text-muted-foreground">You can read the controls. Changing them needs the duty "Manage policies" (Roles & Responsibilities).</p>
      )}

      <Tabs defaultValue="firm" className="space-y-3">
        <TabsList className={TAB_LIST_CLASS}>
          <TabsTrigger value="firm" className={TAB_TRIGGER_CLASS}>Firm defaults</TabsTrigger>
          <TabsTrigger value="groups" className={TAB_TRIGGER_CLASS}>Client groups</TabsTrigger>
          <TabsTrigger value="client" className={TAB_TRIGGER_CLASS}>Per client</TabsTrigger>
          <TabsTrigger value="history" className={TAB_TRIGGER_CLASS}>History</TabsTrigger>
        </TabsList>

        <TabsContent value="firm">
          <SectionCard title="Firm defaults" description="Every default is how the app has always worked. A client group or a client may differ where the control is per client."
            actions={exportButtons(registerTable, !defs.length)}>
            <div className={WS_TABLE_WRAP}>
              <table className={WS_TABLE}>
                <thead>
                  <tr>
                    <th className={WS_TH}>Control</th>
                    <th className={WS_TH}>Risk if loosened</th>
                    <th className={WS_TH}>Firm value</th>
                    <th className={WS_TH}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {modules.map((m) => (
                    <React.Fragment key={m}>
                      <tr className={WS_TR_HEADING}><td className={WS_TD} colSpan={4}>{m}</td></tr>
                      {defs.filter((d) => d.module === m).map((d) => {
                        const r = resolve(d, values, groupOf, null);
                        return (
                          <tr key={d.key} className={WS_TR}>
                            <td className={WS_TD}><ControlName def={d} /></td>
                            <td className={cn(WS_TD, 'max-w-xs text-xs text-muted-foreground')}>{d.risk}</td>
                            <td className={WS_TD}>
                              {d.locked
                                ? <span className="text-xs text-muted-foreground">{d.help}</span>
                                : <PolicyEditor def={d} value={r.value} disabled={!canEdit} formItems={formItems}
                                    onPick={(v) => !sameValue(v, r.value) && ask(d, 'firm', null, 'Firm default', v)} />}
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
          </SectionCard>
        </TabsContent>

        <TabsContent value="groups">
          <SectionCard title="Client groups" description="A client sits in one group at most. A group's value applies to its clients unless a client has its own."
            actions={canEdit ? (
              <Button size="sm" className={WS_BTN} onClick={() => setGroupDialog({ id: null, name: '', members: [], reason: '' })}>
                <Plus className="h-3.5 w-3.5" />New group
              </Button>
            ) : undefined}>
            {groups.length === 0 && <p className="text-sm text-muted-foreground">No client groups yet.</p>}
            <div className="mb-3 flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <Button key={g.id} size="sm" variant={g.id === groupId ? 'default' : 'outline'} className={WS_BTN} onClick={() => setGroupId(g.id)}>
                  <Users className="h-3.5 w-3.5" />{g.name} <span className="opacity-70">({g.members.length})</span>
                </Button>
              ))}
            </div>
            {group && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{group.members.length ? group.members.map((c) => clientName(c)).join(', ') : 'No clients in this group.'}</span>
                  {canEdit && (
                    <>
                      <Button size="sm" variant="outline" className={WS_BTN} onClick={() => setGroupDialog({ id: group.id, name: group.name, members: group.members, reason: '' })}>Edit</Button>
                      <Button size="sm" variant="outline" className={WS_BTN} onClick={() => setGroupDelete({ group, reason: '' })}><Trash2 className="h-3.5 w-3.5" />Remove</Button>
                    </>
                  )}
                </div>
                {scopedTable('group', group.id, `group ${group.name}`)}
              </div>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value="client">
          <SectionCard title="Per client" description="A client's own value comes before its group's and the firm's.">
            <div className="mb-3 max-w-md">
              <SearchableSelect
                options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin ?? undefined }))}
                value={clientId}
                onValueChange={setClientId}
                placeholder="Choose a client"
                searchPlaceholder="Search clients…"
              />
            </div>
            {clientId && (
              <>
                <p className="mb-2 text-xs text-muted-foreground">
                  Group: {groupOf.get(clientId) ? groups.find((g) => g.id === groupOf.get(clientId))?.name : 'none'}
                </p>
                {scopedTable('client', clientId, clientName(clientId))}
              </>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value="history">
          <SectionCard title="History" description="Every change, with who made it, why and where (Controls, an older screen that holds the same switch, or carried over when Controls was set up)."
            actions={exportButtons(historyTable, !log.length)}>
            <div className={WS_TABLE_WRAP}>
              <table className={WS_TABLE}>
                <thead>
                  <tr>
                    <th className={WS_TH}>When</th><th className={WS_TH}>Control</th><th className={WS_TH}>Level</th>
                    <th className={WS_TH}>Old</th><th className={WS_TH}>New</th><th className={WS_TH}>Reason</th>
                    <th className={WS_TH}>By</th><th className={WS_TH}>Where</th>
                  </tr>
                </thead>
                <tbody>
                  {log.length === 0 && <tr><td className={WS_TD} colSpan={8}><span className="text-sm text-muted-foreground">No changes yet.</span></td></tr>}
                  {log.map((l) => {
                    const d = l.policy ? defByKey.get(l.policy) : undefined;
                    return (
                      <tr key={l.id} className={WS_TR}>
                        <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{new Date(l.at).toLocaleString('en-IN')}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{d?.label ?? (l.policy ?? 'Client group')}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{l.scope}{l.scope_name ? `: ${l.scope_name}` : ''}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{describePolicyValue(d, l.old_value)}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{describePolicyValue(d, l.new_value)}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{l.reason}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{l.set_by_name ?? ''}</td>
                        <td className={cn(WS_TD, 'text-xs')}>{l.source}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </TabsContent>
      </Tabs>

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

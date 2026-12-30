/**
 * Policies: the strict / needs-approval / liberal switchboard (Phase 3 of
 * docs/ROLES_DUTIES_CONTRACT.md; migration 20261217130000_policies.sql).
 *
 * The database answers a policy for a client (client, then its group, then
 * the firm, then the product default; `gst_policy`) and holds every change
 * (`gst_policy_set`: the duty manage_policies and a reason; `gst_policy_log`).
 * This file reads and writes through those functions only.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export type PolicyKind = 'mode' | 'number' | 'choice';
export type PolicyScope = 'firm' | 'group' | 'client';
export type PolicyValue = string | number | Record<string, unknown>;

export interface PolicyAllowed {
  values?: (string | number)[];
  per?: string;
  items?: string[];
  threshold?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}

export interface PolicyDef {
  key: string;
  module: string;
  label: string;
  kind: PolicyKind;
  /** A mode's options (an array), or the bounds / options of a number or choice. */
  allowed: PolicyAllowed | string[];
  default_value: PolicyValue;
  per_client: boolean;
  locked: boolean;
  risk: string;
  help: string | null;
  sort: number;
  enforced: boolean;
  enforced_where: string | null;
}

export interface PolicyValueRow {
  id: string;
  policy: string;
  scope: PolicyScope;
  scope_id: string | null;
  value: PolicyValue;
  reason: string;
  set_by_name: string | null;
  set_at: string;
}

export interface PolicyLogRow {
  id: number;
  at: string;
  policy: string | null;
  scope: PolicyScope;
  scope_id: string | null;
  scope_name: string | null;
  old_value: unknown;
  new_value: unknown;
  reason: string;
  source: string;
  set_by_name: string | null;
}

export interface ClientGroup {
  id: string;
  name: string;
  members: string[];
}

/** Words for the three-state switch and the choices. */
export const OPTION_LABEL: Record<string, string> = {
  strict: 'Strict',
  warn: 'Warn, with a reason',
  approval: 'Needs approval',
  liberal: 'Liberal',
  on: 'On',
  off: 'Off',
  off_for_managers: 'Off for managers',
  always: 'Always',
  above: 'Above turnover',
  consented: 'Consented only',
  all: 'All clients',
  three: 'Three people',
  two: 'Two people',
  one_with_reason: 'One, with a reason',
  firm_admin: 'Firm Admin',
  approver: 'Any approver',
  duty: 'Export duty',
};
export const optionLabel = (v: string | number): string => OPTION_LABEL[String(v)] ?? String(v);

/** The options a mode or choice policy offers (empty for numbers and per-item maps). */
export function policyOptions(def: PolicyDef): string[] {
  if (Array.isArray(def.allowed)) return def.allowed;
  return (def.allowed.values ?? []).map(String);
}

const asError = (e: { message?: string } | null | undefined, what: string) =>
  new Error(e?.message ? e.message : `${what} failed`);

export async function loadPolicyDefs(): Promise<PolicyDef[]> {
  const { data, error } = await supabase
    .from('gst_policy_defs' as never)
    .select('key, module, label, kind, allowed, default_value, per_client, locked, risk, help, sort, enforced, enforced_where')
    .order('sort' as never);
  if (error) throw asError(error, 'Reading the controls');
  return (data ?? []) as unknown as PolicyDef[];
}

export async function loadPolicyValues(): Promise<PolicyValueRow[]> {
  const { data, error } = await supabase
    .from('gst_policy_values' as never)
    .select('id, policy, scope, scope_id, value, reason, set_by_name, set_at');
  if (error) throw asError(error, 'Reading the control values');
  return (data ?? []) as unknown as PolicyValueRow[];
}

export async function loadPolicyLog(limit = 300): Promise<PolicyLogRow[]> {
  const { data, error } = await supabase
    .from('gst_policy_log' as never)
    .select('id, at, policy, scope, scope_id, scope_name, old_value, new_value, reason, source, set_by_name')
    .order('id' as never, { ascending: false })
    .limit(limit);
  if (error) throw asError(error, 'Reading the history');
  return (data ?? []) as unknown as PolicyLogRow[];
}

export async function loadClientGroups(): Promise<ClientGroup[]> {
  const [g, m] = await Promise.all([
    supabase.from('gst_client_groups' as never).select('id, name').order('name' as never),
    supabase.from('gst_client_group_members' as never).select('group_id, client_id'),
  ]);
  if (g.error) throw asError(g.error, 'Reading the client groups');
  if (m.error) throw asError(m.error, 'Reading the client groups');
  const members = (m.data ?? []) as unknown as { group_id: string; client_id: string }[];
  return ((g.data ?? []) as unknown as { id: string; name: string }[]).map((x) => ({
    ...x,
    members: members.filter((r) => r.group_id === x.id).map((r) => r.client_id),
  }));
}

/** Whether this person holds the duty manage_policies (the database decides). */
export async function canManagePolicies(): Promise<boolean> {
  const { data, error } = await supabase.rpc('gst_policy_can_manage' as never);
  return !error && data === true;
}

/** Set (or, with value null on a group or client, clear) a policy. Throws the database's words. */
export async function setPolicy(key: string, scope: PolicyScope, scopeId: string | null, value: PolicyValue | null, reason: string): Promise<void> {
  const { error } = await supabase.rpc('gst_policy_set' as never, {
    p_key: key, p_scope: scope, p_scope_id: scopeId, p_value: value, p_reason: reason,
  } as never);
  if (error) throw asError(error, 'Saving the control');
}

export async function saveClientGroup(id: string | null, name: string, clientIds: string[], reason: string): Promise<string> {
  const { data, error } = await supabase.rpc('gst_client_group_save' as never, {
    p_id: id, p_name: name, p_client_ids: clientIds, p_reason: reason,
  } as never);
  if (error) throw asError(error, 'Saving the group');
  return data as unknown as string;
}

export async function deleteClientGroup(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('gst_client_group_delete' as never, { p_id: id, p_reason: reason } as never);
  if (error) throw asError(error, 'Removing the group');
}

/** A policy's value for a client (or the firm, clientId null), as the database resolves it. */
export async function readPolicy(key: string, clientId: string | null = null): Promise<PolicyValue | null> {
  const { data, error } = await supabase.rpc('gst_policy' as never, { p_key: key, p_client: clientId } as never);
  if (error) return null;
  return (data ?? null) as PolicyValue | null;
}

/**
 * The resolved value of a policy for a client, with the product default
 * (today's behaviour) while it loads or when it cannot be read.
 */
export function usePolicy<T extends PolicyValue>(key: string, clientId: string | null | undefined, fallback: T): T {
  const q = useQuery({
    queryKey: ['gst_policy', key, clientId ?? null],
    queryFn: () => readPolicy(key, clientId ?? null),
    staleTime: 60_000,
  });
  return (q.data ?? fallback) as T;
}

/** Invalidate every cached policy read (after a change on Controls). */
export function useInvalidatePolicies(): () => void {
  const qc = useQueryClient();
  return () => { void qc.invalidateQueries({ queryKey: ['gst_policy'] }); };
}

// ── Policies read by app rules ─────────────────────────────────────────────

/** The GSTR-3B push gate tolerance in rupees (Settings → Controls; Rs 10 by default), as reco_tol() reads it. */
export const DEFAULT_PUSH_TOLERANCE = 10;
let toleranceCache: { at: number; value: number } | null = null;
/** Forgets the values kept outside React Query (a control was changed elsewhere). */
export function clearPolicyCaches(): void { toleranceCache = null; }
export async function pushTolerance(): Promise<number> {
  if (toleranceCache && Date.now() - toleranceCache.at < 60_000) return toleranceCache.value;
  const v = await readPolicy('gstr3b_push_tolerance', null);
  const n = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_PUSH_TOLERANCE;
  toleranceCache = { at: Date.now(), value: n };
  return n;
}

/**
 * Whether GSTR-9 Table 17 (HSN) must be filled and tie for this client and
 * year (gst_hsn_required: Always, above a turnover, or Off). True while it
 * loads or when it cannot be read, so the check is asked rather than skipped.
 */
export function useHsnRequired(clientId: string | null | undefined, financialYear: string | null | undefined): boolean {
  const q = useQuery({
    queryKey: ['gst_policy', 'gstr9_hsn_required', clientId ?? null, financialYear ?? null],
    enabled: !!clientId && !!financialYear,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('gst_hsn_required' as never, { p_client_id: clientId, p_financial_year: financialYear } as never);
      return error ? true : data !== false;
    },
  });
  return q.data ?? true;
}

/** A value as words, for the table, the history and the export. */
export function describePolicyValue(def: PolicyDef | undefined, v: unknown): string {
  if (v === null || v === undefined) return '(follows the next level)';
  if (typeof v === 'string') return optionLabel(v);
  if (typeof v === 'number') {
    const unit = def && !Array.isArray(def.allowed) ? def.allowed.unit : undefined;
    return unit === 'Rs' ? `₹${v}` : unit ? `${v} ${unit}` : String(v);
  }
  if (Array.isArray(v)) return `${v.length} client${v.length === 1 ? '' : 's'}`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.choice === 'string') {
      return o.choice === 'above' && typeof o.turnover === 'number'
        ? `Above turnover ₹${o.turnover.toLocaleString('en-IN')}`
        : optionLabel(o.choice);
    }
    const parts = Object.entries(o).map(([k, x]) => `${k}: ${optionLabel(String(x))}`);
    return parts.length ? parts.join(', ') : 'All on';
  }
  return String(v);
}

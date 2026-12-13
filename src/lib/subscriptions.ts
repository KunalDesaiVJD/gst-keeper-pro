// Subscriptions: the superadmin is the seller's login (6 Dec 2026). It sells
// the software, keeps one subscription per firm and creates each firm's
// Firm Admin; it has no operational rights. Every read and write goes
// through the seller_* functions of 20261206110100 (the tables are private).
import { supabase } from '@/integrations/supabase/client';

export type DatabaseKind = 'this' | 'separate';
export type SubscriptionStatus = 'active' | 'suspended' | 'cancelled';

export interface SubscriptionFirmAdmin {
  id: string;
  first_name: string;
  email: string | null;
  user_id: string | null;
  created_at: string;
  /** Still a Firm Admin on this database (only known for a firm on this database). */
  active: boolean;
}

export interface Subscription {
  id: string;
  firm_name: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  plan: string;
  starts_on: string;
  expires_on: string | null;
  max_staff: number | null;
  max_clients: number | null;
  status: SubscriptionStatus;
  database_kind: DatabaseKind;
  supabase_project_ref: string | null;
  app_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  firm_admins: SubscriptionFirmAdmin[];
  /** Staff and clients in use: counted only for the firm on this database. */
  staff_count: number | null;
  client_count: number | null;
  /** White-label Phase 4 (20261215110000): a firm on its own database. */
  slug?: string | null;
  release_ring?: number | null;
  modules?: string[] | null;
  licence_id?: string | null;
  licence_issued_at?: string | null;
  deployed_commit?: string | null;
  deployed_at?: string | null;
  release_status?: string | null;
  release_note?: string | null;
}

/** The fields the seller types; numbers and dates as typed ('' = none). */
export interface SubscriptionDraft {
  firm_name: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  plan: string;
  starts_on: string;
  expires_on: string;
  max_staff: string;
  max_clients: string;
  status: SubscriptionStatus;
  database_kind: DatabaseKind;
  supabase_project_ref: string;
  app_url: string;
  notes: string;
}

export const PLANS = ['standard', 'professional', 'enterprise', 'internal'] as const;
export const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  active: 'Active', suspended: 'Suspended', cancelled: 'Cancelled',
};

const today = () => new Date().toISOString().slice(0, 10);

export const emptyDraft = (): SubscriptionDraft => ({
  firm_name: '', contact_name: '', contact_email: '', contact_phone: '',
  plan: 'standard', starts_on: today(), expires_on: '', max_staff: '', max_clients: '',
  status: 'active', database_kind: 'separate', supabase_project_ref: '', app_url: '', notes: '',
});

export const draftOf = (s: Subscription): SubscriptionDraft => ({
  firm_name: s.firm_name,
  contact_name: s.contact_name ?? '',
  contact_email: s.contact_email ?? '',
  contact_phone: s.contact_phone ?? '',
  plan: s.plan,
  starts_on: s.starts_on,
  expires_on: s.expires_on ?? '',
  max_staff: s.max_staff == null ? '' : String(s.max_staff),
  max_clients: s.max_clients == null ? '' : String(s.max_clients),
  status: s.status,
  database_kind: s.database_kind,
  supabase_project_ref: s.supabase_project_ref ?? '',
  app_url: s.app_url ?? '',
  notes: s.notes ?? '',
});

/** What the draft lacks, as a sentence; null when it can be saved. */
export function draftProblem(d: SubscriptionDraft): string | null {
  if (!d.firm_name.trim()) return "Give the firm's name.";
  for (const [label, v] of [['Staff limit', d.max_staff], ['Client limit', d.max_clients]] as const) {
    if (v.trim() && !/^[1-9]\d*$/.test(v.trim())) return `${label} must be a whole number above 0, or empty for no limit.`;
  }
  if (d.expires_on && d.starts_on && d.expires_on < d.starts_on) return 'The expiry date is before the start date.';
  if (d.database_kind === 'separate' && d.supabase_project_ref.trim() && !/^[a-z0-9]{20}$/.test(d.supabase_project_ref.trim())) {
    return 'A Supabase project ref is 20 lower-case letters and digits.';
  }
  return null;
}

/** Days until expiry (negative once expired); null when it never expires. */
export function daysLeft(expiresOn: string | null, now = new Date()): number | null {
  if (!expiresOn) return null;
  const end = new Date(`${expiresOn}T23:59:59+05:30`).getTime();
  return Math.ceil((end - now.getTime()) / 86_400_000);
}

const fail = (error: { message?: string } | null): never => {
  throw new Error(error?.message || 'The change was not saved.');
};

// The seller functions are new; typed here until types.ts is regenerated.
type Rpc = (fn: string, args: Record<string, unknown>) => ReturnType<typeof supabase.rpc>;
const rpc = supabase.rpc.bind(supabase) as unknown as Rpc;

export async function loadSubscriptions(actorId: string): Promise<Subscription[]> {
  const { data, error } = await rpc('seller_subscriptions', { p_actor_id: actorId });
  if (error) fail(error);
  return (Array.isArray(data) ? data : []) as unknown as Subscription[];
}

export async function saveSubscription(actorId: string, id: string | null, draft: SubscriptionDraft): Promise<string> {
  const { data, error } = await rpc('seller_subscription_save', {
    p_actor_id: actorId, p_id: id, p_data: draft,
  });
  if (error) fail(error);
  return data as string;
}

export interface FirmAdminCreated {
  id: string;
  user_id: string | null;
  database_kind: DatabaseKind;
}

export async function createFirmAdmin(
  actorId: string, actorPassword: string, subscriptionId: string,
  firstName: string, email: string, tempPassword: string,
): Promise<FirmAdminCreated> {
  const { data, error } = await rpc('seller_firm_admin_create', {
    p_actor_id: actorId, p_actor_password: actorPassword, p_subscription_id: subscriptionId,
    p_first_name: firstName, p_email: email, p_temp_password: tempPassword,
  });
  if (error) fail(error);
  return data as unknown as FirmAdminCreated;
}

/** A first password the Firm Admin changes at first sign-in: 12 characters, no look-alikes. */
export function tempPassword(length = 12): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

const sqlText = (v: string) => `'${v.replace(/'/g, "''")}'`;

/**
 * For a firm on its own database: the SQL its Supabase SQL editor runs once
 * to create the Firm Admin (firm_admin_bootstrap is not callable through the API).
 */
export function firmAdminSetupSql(firstName: string, email: string, password: string): string {
  return `-- Creates the Firm Admin login. Run once in this firm's own Supabase SQL editor.\n`
    + `SELECT public.firm_admin_bootstrap(${sqlText(firstName.trim())}, ${sqlText(email.trim())}, ${sqlText(password)});\n`;
}

/** Release rings: 1 goes first after this firm, 3 last (Actions → Release to firms). */
export const RELEASE_RINGS = [1, 2, 3] as const;

/** A firm's short name for its address and Actions runs: a-z, 0-9 and hyphens. */
export function slugProblem(slug: string): string | null {
  const v = slug.trim().toLowerCase();
  if (!v) return null;
  return /^[a-z][a-z0-9-]{1,30}$/.test(v) ? null : 'A slug starts with a letter and has 2 to 31 lower-case letters, digits or hyphens.';
}

/** Saves the slug, release ring and licensed screens (empty list = every screen). */
export async function saveReleaseSettings(
  actorId: string, id: string, slug: string, ring: number, modules: string[],
): Promise<void> {
  const { error } = await rpc('seller_subscription_release', {
    p_actor_id: actorId, p_id: id, p_slug: slug.trim().toLowerCase(), p_release_ring: ring, p_modules: modules,
  });
  if (error) fail(error);
}

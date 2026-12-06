// Clients' GST portal passwords (6 Dec 2026, migration
// 20261206120000_client_portal_secrets.sql; docs/LOGIN_SECURITY.md §7).
// They live in a private table the public key cannot read: staff read them
// through these calls with their own session token (every read logged), the
// extension with its own device key. A database from before that migration
// still holds them on clients.gst_password, which is read as before.
import { supabase } from '@/integrations/supabase/client';
import { getSessionToken } from '@/lib/authSession';

type RpcError = { code?: string; message?: string } | null;
// PostgREST: the function does not exist (the migration has not run yet).
const missing = (e: RpcError) => !!e && (e.code === 'PGRST202' || /Could not find the function/i.test(e.message || ''));

const rpc = (fn: string, args: Record<string, unknown>) => supabase.rpc(fn as never, args as never);

/** One client's portal password, or null when none is saved. */
export async function readPortalPassword(clientId: string): Promise<string | null> {
  const { data, error } = await rpc('client_portal_password', { p_token: getSessionToken(), p_client_id: clientId });
  if (!error) return (data as unknown as string | null) || null;
  if (missing(error)) {
    const { data: row } = await supabase.from('clients').select('gst_password' as never).eq('id', clientId).maybeSingle();
    return ((row as { gst_password?: string | null } | null)?.gst_password) || null;
  }
  throw new Error(error.message || 'The portal password could not be read.');
}

/** Several clients' portal passwords (none given: every client), by client id. */
export async function readPortalPasswords(clientIds?: string[]): Promise<Map<string, string>> {
  const { data, error } = await rpc('client_portal_passwords', { p_token: getSessionToken(), p_client_ids: clientIds ?? null });
  const out = new Map<string, string>();
  if (!error) {
    for (const r of (data as unknown as { client_id: string; gst_password: string }[]) || []) out.set(r.client_id, r.gst_password);
    return out;
  }
  if (missing(error)) {
    let q = supabase.from('clients').select('id, gst_password' as never);
    if (clientIds) q = q.in('id', clientIds);
    const { data: rows } = await q;
    for (const r of (rows as unknown as { id: string; gst_password: string | null }[]) || []) if (r.gst_password) out.set(r.id, r.gst_password);
    return out;
  }
  throw new Error(error.message || 'The portal passwords could not be read.');
}

/** Sets or (empty / null) clears a client's portal password. */
export async function setPortalPassword(clientId: string, password: string | null): Promise<void> {
  const { error } = await rpc('client_portal_password_set', { p_token: getSessionToken(), p_client_id: clientId, p_password: password || null });
  if (!error) return;
  if (missing(error)) {
    const { error: e2 } = await supabase.from('clients').update({ gst_password: password || null } as never).eq('id', clientId);
    if (e2) throw new Error(e2.message);
    return;
  }
  throw new Error(error.message || 'The portal password was not saved.');
}

// ── The extension's device key ────────────────────────────────────────────
/** A new device key for the Chrome this app runs in (any signed-in staff member). */
export async function pairExtensionDevice(label: string): Promise<string | null> {
  const { data, error } = await rpc('extension_device_pair', { p_token: getSessionToken(), p_label: label });
  if (error) return null;
  return typeof data === 'string' ? data : null;
}

export type ExtensionDevice = {
  id: string; label: string | null; paired_by_name: string | null; paired_at: string;
  last_used_at: string | null; reads: number; revoked_at: string | null;
};

/** The paired Chromes (GST Manager / Firm Admin); empty before the migration. */
export async function listExtensionDevices(): Promise<ExtensionDevice[]> {
  const { data, error } = await rpc('extension_devices_list', { p_token: getSessionToken() });
  if (error) { if (missing(error)) return []; throw new Error(error.message); }
  return (data as unknown as ExtensionDevice[]) || [];
}

export async function revokeExtensionDevice(id: string): Promise<void> {
  const { error } = await rpc('extension_device_revoke', { p_token: getSessionToken(), p_device_id: id });
  if (error) throw new Error(error.message);
}

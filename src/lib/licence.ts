// The licence this copy of GST Keeper runs under (white-label Phase 4, 15 Dec 2026).
// The database holds and enforces it (tenant_licence, licence_state(), the write
// guard and the limits: 20261215110000); the app only shows it and hides the
// screens the licence does not include. The seller's own database has no licence
// ("unlicensed"): every screen, no banner. Read docs/WHITE_LABEL.md, Phase 4.
import { useSyncExternalStore } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { ModuleKey } from '@/lib/permissionCatalog';

export type LicenceStateName = 'unlicensed' | 'active' | 'grace' | 'read_only' | 'suspended';

export interface LicenceState {
  state: LicenceStateName;
  writable: boolean;
  firm?: string | null;
  plan?: string | null;
  expires_on?: string | null;
  grace_until?: string | null;
  days_left?: number | null;
  max_staff?: number | null;
  max_clients?: number | null;
  modules?: string[] | null;
  staff_count?: number;
  client_count?: number;
}

const UNLICENSED: LicenceState = { state: 'unlicensed', writable: true };
let current: LicenceState = UNLICENSED;
let version = 0;
const listeners = new Set<() => void>();
const set = (s: LicenceState) => { current = s; version += 1; listeners.forEach((l) => l()); };

export const LICENCE = () => current;

/** Whether the licence includes a screen. No licence, or no module list, = every screen. */
export function licenceAllowsModule(m: ModuleKey, s: LicenceState = current): boolean {
  if (s.state === 'unlicensed' || !Array.isArray(s.modules)) return true;
  return s.modules.includes(m);
}

/** The banner's words, or null when nothing needs saying. Pure (tested by verify-licence-ui). */
export function licenceNotice(s: LicenceState, isAdmin: boolean): { tone: 'warn' | 'stop'; text: string } | null {
  const d = (x?: string | null) => (x ? new Date(`${x}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
  switch (s.state) {
    case 'suspended':
      return { tone: 'stop', text: 'This firm\'s licence is suspended: GST Keeper is read-only. You can still view and export everything.' };
    case 'read_only':
      return { tone: 'stop', text: `The licence ended on ${d(s.expires_on)}: GST Keeper is read-only. You can still view and export everything; saving starts again once it is renewed.` };
    case 'grace':
      return { tone: 'warn', text: `The licence ended on ${d(s.expires_on)}. Saving stays on until ${d(s.grace_until)}, then GST Keeper turns read-only until it is renewed.` };
    case 'active':
      if (isAdmin && s.days_left != null && s.days_left <= 30) {
        return { tone: 'warn', text: `The licence ends on ${d(s.expires_on)} (${s.days_left} day${s.days_left === 1 ? '' : 's'} left).` };
      }
      return null;
    default:
      return null;
  }
}

let inflight: Promise<void> | null = null;
/** Reads licence_state(). Never throws: a database without it stays unlicensed. */
export function loadLicence(): Promise<void> {
  if (!inflight) {
    inflight = (async () => {
      try {
        const { data, error } = await supabase.rpc('licence_state' as never);
        if (!error && data && typeof data === 'object') set(data as unknown as LicenceState);
      } catch {
        // offline: keep what we have
      } finally {
        inflight = null;
      }
    })();
  }
  return inflight;
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** The licence for a component; re-renders when it is read again. */
export function useLicence(): LicenceState {
  useSyncExternalStore(subscribe, () => version, () => version);
  return current;
}

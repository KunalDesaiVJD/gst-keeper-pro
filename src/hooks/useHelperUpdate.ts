// The newest GST Keeper Helper against the one on this PC. One poller for the
// page (latest.yml in the firm's own storage, every 10 minutes and whenever the
// connected Helper changes), read by the sidebar badge and the update prompt
// (HelperUpdateGate).
import { useEffect, useSyncExternalStore } from 'react';
import { compareVersions, fetchLatestHelper, type HelperRelease } from '@/lib/helperLatest';
import { portalLink, subscribePortalLink } from '@/lib/helperBridge';

const LAST_HELPER_KEY = 'gstk_helper_last_version';
let latest: HelperRelease | null = null;
let started = false;
const listeners = new Set<() => void>();
function emit() { for (const l of listeners) { try { l(); } catch { /* ignore */ } } }

async function poll() {
  const rel = await fetchLatestHelper();
  if (rel && (!latest || rel.version !== latest.version)) { latest = rel; emit(); }
}

function start() {
  if (started) return;
  started = true;
  void poll();
  window.setInterval(() => void poll(), 10 * 60_000);
  subscribePortalLink(() => {
    const v = portalLink().helperVersion;
    if (v) { try { localStorage.setItem(LAST_HELPER_KEY, v); } catch { /* ignore */ } }
    emit();
  });
}

function subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }
function snapshot() { return latest; }

/** The Helper version on this PC: the connected one, else the last one this browser saw. */
export function helperVersionOnThisPc(): string | null {
  const l = portalLink();
  if (l.kind === 'helper' && l.helperVersion) return l.helperVersion;
  try { return localStorage.getItem(LAST_HELPER_KEY); } catch { return null; }
}

export interface HelperUpdateInfo { latest: HelperRelease; current: string }

/** The newer release when this PC's Helper is older, else null. */
export function useHelperUpdate(): HelperUpdateInfo | null {
  useEffect(() => { start(); }, []);
  const rel = useSyncExternalStore(subscribe, snapshot, snapshot);
  useSyncExternalStore(subscribePortalLink, portalLink, portalLink);
  const current = helperVersionOnThisPc();
  if (!rel || !current || compareVersions(rel.version, current) <= 0) return null;
  return { latest: rel, current };
}

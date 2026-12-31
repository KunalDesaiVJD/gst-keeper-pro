import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { loadBridgeReturns } from '@/lib/gstr9/store';
import { buildPortalBridge, type BridgeResult, type BridgeTab, type BridgeFinding } from '@/lib/gstr9/portalBridge';
import type { PortalDoc } from '@/lib/gstr9/types';
import { useLiveQueries } from '@/lib/live/useLive';
import { useWorkspace } from '../WorkspaceContext';

export const bridgeQueryKey = (clientId: string, fy: string) => ['gstr9-portal-bridge', clientId, fy] as const;

/** The bridge of a working's portal figures and the pulled returns; the export builds it too (export/loadExtras.ts). */
export const bridgeOf = (financialYear: string, portal: PortalDoc, held: Awaited<ReturnType<typeof loadBridgeReturns>>): BridgeResult => buildPortalBridge({
  financialYear,
  calc: ['extension', 'upload', 'manual'].includes(portal.gstr9Meta?.source ?? '') ? portal.gstr9 : null,
  calcAt: portal.gstr9Meta?.fetchedAt ?? null,
  g1: held.g1,
  g1a: held.g1a,
  g1Next: held.g1Next,
  months: portal.months,
});

/**
 * The portal bridge (portalBridge.ts) for the open client and FY: the system-computed GSTR-9
 * against the pulled GSTR-1 / GSTR-1A and the as-filed 3B. Hints only. One read, shared by
 * every tab that shows a hint.
 */
export const usePortalBridge = (): { bridge: BridgeResult | null; loading: boolean; error: string | null; refetch: () => void } => {
  const { client, financialYear, docs } = useWorkspace();
  const q = useQuery({
    queryKey: bridgeQueryKey(client.id, financialYear),
    queryFn: () => loadBridgeReturns(client.id, financialYear),
    staleTime: 5 * 60_000,
  });
  useLiveQueries(['gst_filed_returns'], [bridgeQueryKey(client.id, financialYear)], { clientId: client.id, own: true, minGapMs: 15_000 });
  const portal = docs.portal;
  const bridge = useMemo(() => {
    if (!q.data) return null;
    return bridgeOf(financialYear, portal, q.data);
  }, [q.data, financialYear, portal]);
  return { bridge, loading: q.isLoading, error: q.error ? String((q.error as Error).message ?? q.error) : null, refetch: () => void q.refetch() };
};

export const findingsFor = (b: BridgeResult | null, tab: BridgeTab): BridgeFinding[] => (b ? b.findings.filter((f) => f.tab === tab) : []);

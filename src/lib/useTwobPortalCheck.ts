// Reads one client and month for the Import 2B vs portal 2B check
// (twobPortalCheck.ts). Two queries, each keyed to its client and month: the
// pulled 2B can be megabytes, so it is read again only when a return of this
// month was pulled or changed, not on every Import 2B save.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { rawTable } from '@/lib/heldReturns';
import { useLiveQueries } from '@/lib/live/useLive';
import { checkTwobAgainstPortal, IMPORT_CHECK_COLUMNS, type ImportDoc, type Portal2bRow, type TwobPortalCheck } from '@/lib/twobPortalCheck';

async function readPortal(clientId: string, month: string): Promise<Portal2bRow | null> {
  let message = '';
  // Newest columns first: a database without them is read with fewer.
  for (const more of [', pulled_at, last_error, last_error_at', ', pulled_at', '']) {
    const { data, error } = await rawTable('gst_filed_returns').select(`status, updated_at, summary${more}`)
      .eq('client_id', clientId).eq('period_month', month).eq('return_type', 'GSTR2B');
    if (!error) return ((data ?? [])[0] as Portal2bRow | undefined) ?? null;
    message = error.message;
    if (!/pulled_at|last_error/.test(message)) break;
  }
  throw new Error(message);
}

export interface TwobPortalCheckState { check: TwobPortalCheck | null; loading: boolean; error: string | null; recheck: () => void }

/** `localKey` changes when this page itself saved or imported documents (live updates bring only other people's changes). */
export function useTwobPortalCheck(clientId: string | null | undefined, month: string | null | undefined, localKey = ''): TwobPortalCheckState {
  const enabled = !!clientId && !!month;
  const own = useQuery({ queryKey: ['twob-check-gstin', clientId], enabled, staleTime: 10 * 60_000, queryFn: async () => (await supabase.from('clients').select('gstin').eq('id', clientId!).maybeSingle()).data?.gstin ?? null });
  const portal = useQuery({ queryKey: ['twob-check-portal', clientId, month], enabled, staleTime: 10 * 60_000, retry: 1, queryFn: () => readPortal(clientId!, month!) });
  const docs = useQuery({
    queryKey: ['twob-check-docs', clientId, month, localKey], enabled, staleTime: 60_000, retry: 1,
    queryFn: () => fetchAllRows<ImportDoc>('twob_import_docs', IMPORT_CHECK_COLUMNS, (q) => q.eq('client_id', clientId).eq('period_month', month).order('id')),
  });
  const scope = { clientId: clientId ?? undefined, period: month ?? undefined, enabled, minGapMs: 10_000 };
  useLiveQueries(['gst_filed_returns'], [['twob-check-portal', clientId, month]], scope);
  useLiveQueries(['twob_import_docs'], [['twob-check-docs', clientId, month]], scope);
  const check = useMemo(() => (enabled && portal.data !== undefined && docs.data && !own.isLoading ? checkTwobAgainstPortal(month!, portal.data, docs.data, own.data ?? null) : null), [enabled, month, portal.data, docs.data, own.data, own.isLoading]);
  const error = (portal.error ?? docs.error) as Error | null;
  return { check, loading: enabled && !check && !error, error: check ? null : error?.message ?? null, recheck: () => { void portal.refetch(); void docs.refetch(); } };
}

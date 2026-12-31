import { itcStopLegacyFor } from '@/lib/gstr9/itcStop';
import { yearTotalLegacyFor } from '@/lib/gstr9/yearTotal';
import { carpetBooksLegacyFor } from '@/lib/gstr9/builderCarpet';
import { reasonSideLegacyFor } from '@/lib/gstr9/bvpRule';
import { useQuery } from '@tanstack/react-query';
import { computeWorkings } from '@/lib/gstr9/engine';
import { loadPeriod, loadPreviousYear, loadSetOffs } from '@/lib/gstr9/store';
import { rcmCarried, rcmPaidLegacyFor, rcmPortalLegacyFor, rcmPaymentOf, type RcmCarried } from '@/lib/gstr9/rcmPaid';
import type { AnnualReturnDocs, MonthKey } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { previousFY } from './rcmShared';

export interface RcmCarriedIn {
  list: RcmCarried[];
  /** How the previous FY's Payables says it was paid; null = not recorded there. */
  payment: { paidFor: 'prev_3b' | 'prev_drc03'; month: MonthKey | null } | null;
}

/** Quarter ends that alone hold a GSTR-3B: that FY's returns were quarterly, whatever the client files today. */
const quarterEndsIn = (docs: AnnualReturnDocs): MonthKey[] => {
  const has = (m: MonthKey) => !!docs.portal.monthMeta[m]?.source;
  return ([['apr', 'may', 'jun'], ['jul', 'aug', 'sep'], ['oct', 'nov', 'dec'], ['jan', 'feb', 'mar']] as MonthKey[][])
    .filter(([a, b, c]) => has(c) && !has(a) && !has(b)).map((q) => q[2]);
};

/** The read behind it; the export uses it too (export/loadExtras.ts). */
export async function loadRcmCarried(client: { id: string; name: string; gstin: string }, financialYear: string): Promise<RcmCarriedIn> {
  const prevFy = previousFY(financialYear);
  const prev = await loadPreviousYear(client.id, financialYear);
  if (!prev?.docs.rcm.categories.length) return { list: [], payment: null };
  const [period, setOffs] = await Promise.all([loadPeriod(client.id, prevFy), loadSetOffs(client.id, prevFy)]);
  const w = computeWorkings(prev.docs, {
    clientName: client.name, gstin: client.gstin, financialYear: prevFy, noItcBuilder: false,
    quarterlyEnds: quarterEndsIn(prev.docs), rcmPaidLegacy: rcmPaidLegacyFor(period), rcmPortalLegacy: rcmPortalLegacyFor(period), itcStopLegacy: itcStopLegacyFor(period), yearTotalLegacy: yearTotalLegacyFor(period), reasonSideLegacy: reasonSideLegacyFor(period), carpetBooksLegacy: carpetBooksLegacyFor(period),
  });
  return { list: rcmCarried(prev.docs.rcm.categories, w.rcm.unpaid), payment: rcmPaymentOf(setOffs, financialYear) };
}

/** The previous FY's RCM whose ITC that FY left for the year of payment (rcmPaid.ts). Nil while that working is on the earlier rule. */
export function useRcmCarried(): RcmCarriedIn {
  const { client, financialYear } = useWorkspace();
  const q = useQuery({
    queryKey: ['annual-return-rcm-carried', client.id, financialYear],
    staleTime: 60_000,
    queryFn: () => loadRcmCarried(client, financialYear),
  });
  return q.data ?? { list: [], payment: null };
}

// Reads what the rows of GSTR-9 are checked with (rightRows.ts): the FY's GSTR-3Bs and GSTR-2Bs as pulled from the portal,
// and whether the GSTR-9 is filed. The portal's own copies only (docs/GSTR9_9C_WORKINGS.md §5).
import { supabase } from '@/integrations/supabase/client';
import { annualPeriodOf, STATUS_ROW } from './filedStatus';
import { periodsForFY } from './portalParser';
import { read4A, readRevSup, type RowSources } from './rightRows';
import { FY_MONTHS } from './types';

export async function loadRowSources(clientId: string, financialYear: string): Promise<RowSources> {
  const periods = periodsForFY(financialYear);
  // Untyped selects (JSON paths): only the lines that are read, never the whole return.
  const pull = async (type: string, path: string, months: string[]) => {
    const sel: string = `period_month, status, v:${path}`;
    const { data, error } = await supabase.from('gst_filed_returns').select(sel)
      .eq('client_id', clientId).eq('return_type', type).in('period_month', months);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as Array<{ period_month: string; status: string | null; v: unknown }>;
  };
  const annual = annualPeriodOf(financialYear);
  const [b3, b2, st] = await Promise.all([
    pull('GSTR3B', 'summary->itc_elg->itc_avl', periods),
    pull('GSTR2B', 'summary->itcsumm->itcavl->revsup', periods),
    annual ? pull(STATUS_ROW['GSTR-9'], 'summary->status', [annual]) : Promise.resolve([]),
  ]);
  const itc4a: RowSources['itc4a'] = {};
  b3.forEach((r) => { const a = read4A(r.v); const m = FY_MONTHS[periods.indexOf(r.period_month)]; if (a && m) itc4a[m] = a; });
  const rcm = b2.map((r) => readRevSup(r.v));
  return {
    itc4a,
    rcm2b: b2.length ? rcm.reduce((a, t) => ({ i: a.i + t.i, c: a.c + t.c, s: a.s + t.s, x: a.x + t.x }), { i: 0, c: 0, s: 0, x: 0 }) : null,
    filed: st.some((r) => /^fil(ed)?$/i.test((r.status ?? '').trim())),
  };
}

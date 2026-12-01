import { supabase } from '@/integrations/supabase/client';
import { annualPeriodOf, G9_FIGURE_ROWS, pickFiling, STATUS_ROW, type FilingRow, type PortalFiling } from './filedStatus';

/** Every client's GSTR-9 / 9C filings for the year, as the portal last said. */
export async function loadAnnualFilings(financialYear: string): Promise<Map<string, { g9: PortalFiling | null; g9c: PortalFiling | null }>> {
  const period = annualPeriodOf(financialYear);
  const out = new Map<string, { g9: PortalFiling | null; g9c: PortalFiling | null }>();
  if (!period) return out;
  const rows: FilingRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('gst_filed_returns')
      .select('client_id, return_type, status, arn, filed_date, pulled_at, updated_at')
      .eq('period_month', period)
      .in('return_type', [STATUS_ROW['GSTR-9'], STATUS_ROW['GSTR-9C'], ...G9_FIGURE_ROWS])
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as FilingRow[]));
    if (!data || data.length < 1000) break;
  }
  const byClient = new Map<string, FilingRow[]>();
  rows.forEach((r) => { if (r.client_id) byClient.set(r.client_id, [...(byClient.get(r.client_id) ?? []), r]); });
  byClient.forEach((list, id) => out.set(id, { g9: pickFiling(list, 'GSTR-9'), g9c: pickFiling(list, 'GSTR-9C') }));
  return out;
}


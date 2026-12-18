// Reads what Rule 86B needs (rule86b.ts): the FY's as-filed GSTR-3B summaries pulled from the portal and
// the client's refund applications synced from it. Both are the portal's own records (docs/GSTR9_9C_WORKINGS.md
// §5): never the app's own GSTR-3B module.
import { supabase } from '@/integrations/supabase/client';
import { periodsForFY } from './portalParser';
import { read3bForR86b, type R86bRefund, type R86bReturn } from './rule86b';

export async function loadRule86bReturns(clientId: string, financialYear: string): Promise<R86bReturn[]> {
  const periods = periodsForFY(financialYear);
  const { data, error } = await supabase
    .from('gst_filed_returns')
    .select('period_month, summary, pulled_at')
    .eq('client_id', clientId)
    .eq('return_type', 'GSTR3B')
    .in('period_month', periods);
  if (error) throw error;
  return (data ?? [])
    .map((row) => read3bForR86b(row.summary, row.period_month, row.pulled_at))
    .filter((r): r is R86bReturn => !!r);
}

export async function loadRule86bRefunds(clientId: string): Promise<R86bRefund[]> {
  const { data, error } = await supabase
    .from('gst_refund_applications')
    .select('arn, refund_type, status, filed_date, claimed_amount, sanctioned_amount')
    .eq('client_id', clientId)
    .is('deleted_at', null);
  if (error) throw error;
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  return (data ?? []).map((r) => ({
    arn: r.arn ?? null,
    refundType: r.refund_type ?? null,
    status: r.status ?? null,
    filedDate: r.filed_date ?? null,
    claimed: num(r.claimed_amount),
    sanctioned: num(r.sanctioned_amount),
  }));
}

import { supabase } from '@/integrations/supabase/client';
import type { AnnualReturnKind } from './filedStatus';
import { liveException, lockRuleApplies, type FilingException, type LockMark, type LockMarkKind } from './filingLock';

/** `${client_id}|${GSTR-9 or GSTR-9C}` → its mark. A failed read leaves the statuses without marks. */
export async function loadLockMarks(financialYear: string): Promise<Map<string, LockMark>> {
  const out = new Map<string, LockMark>();
  if (!lockRuleApplies(financialYear)) return out;
  const { data, error } = await supabase.rpc('annual_filed_lock_marks' as never, { p_fy: financialYear } as never);
  if (error) return out;
  ((data ?? []) as unknown as Array<{ client_id: string; return_kind: AnnualReturnKind; mark: LockMarkKind; exception_reason: string | null; exception_by: string | null }>)
    .forEach((r) => out.set(`${r.client_id}|${r.return_kind}`, {
      mark: r.mark, exception: r.exception_reason ? { by: r.exception_by, reason: r.exception_reason } : null,
    }));
  return out;
}

/** The exception now standing for one client and year. */
export async function loadLiveException(clientId: string, financialYear: string): Promise<FilingException | null> {
  if (!lockRuleApplies(financialYear)) return null;
  const { data, error } = await supabase
    .from('annual_filing_exceptions' as never)
    .select('id, source, reason, given_by_name, given_at, valid_until, revoked_at')
    .eq('client_id', clientId).eq('financial_year', financialYear)
    .order('given_at', { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return liveException((data ?? []) as unknown as FilingException[]);
}

const call = async (fn: string, args: Record<string, unknown>) => {
  const { error } = await supabase.rpc(fn as never, args as never);
  if (error) throw new Error(error.message);
};
/** Duty allow_annual_filing_unlocked; the database checks it, records the reason and alerts the administrator. */
export const giveException = (clientId: string, financialYear: string, reason: string) =>
  call('annual_filing_exception_set', { p_client: clientId, p_fy: financialYear, p_reason: reason });
export const takeBackException = (clientId: string, financialYear: string) =>
  call('annual_filing_exception_revoke', { p_client: clientId, p_fy: financialYear });

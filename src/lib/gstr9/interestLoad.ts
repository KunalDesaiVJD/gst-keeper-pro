// Reads what the interest working needs (autoInterest.ts): the filed GSTR-3Bs, the electronic cash ledger and the
// electronic credit ledger, all as pulled from the portal (docs/GSTR9_9C_WORKINGS.md §81). Nothing is filled in here.
import { supabase } from '@/integrations/supabase/client';
import type { InterestReturn, InterestSources } from './autoInterest';
import { areaStatus } from '@/lib/heldReturns';
import { interestPeriods, type PulledMonths } from './ledgerMonths';
import { periodPlus, periodNo } from './gstr3bDue';
import type { LedgerRow } from './ledgerBalance';
import type { Tax } from './types';

const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const taxOf = (v: unknown): Tax => { const o = isObj(v) ? v : {}; return { i: num(o.iamt), c: num(o.camt), s: num(o.samt), x: num(o.csamt) }; };

/** One GSTR-3B summary (gst_filed_returns.summary) as the interest working reads it; null when it is not one. */
export function read3bForInterest(raw: unknown, period: string, filedOn: string | null): InterestReturn | null {
  let d: unknown = raw;
  for (let k = 0; k < 4 && isObj(d) && !('sup_details' in d) && isObj(d.data); k++) d = d.data;
  if (!isObj(d) || !isObj(d.sup_details)) return null;
  const sup = d.sup_details;
  const il = isObj(d.intr_ltfee) ? d.intr_ltfee : {};
  const tt = isObj(d.tt_val) ? d.tt_val : null;
  const a = taxOf(sup.osup_det);
  const b = taxOf(sup.osup_zero);
  const fee = taxOf(il.ltfee_details);
  return {
    period, filedOn: filedOn ? filedOn.slice(0, 10) : null,
    outTax: { i: a.i + b.i, c: a.c + b.c, s: a.s + b.s, x: a.x + b.x },
    rcm: taxOf(sup.isup_rev),
    interestPaid: taxOf(il.intr_details),
    lateFee: fee.i + fee.c + fee.s + fee.x,
    cashPaid: tt && 'tt_csh_pd' in tt ? num(tt.tt_csh_pd) : null,
  };
}

export { interestPeriods };

const PAGE = 1000;
/** Every row, a page at a time (one answer holds at most 1,000). */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
}

/** The last whole pull of each month of a ledger (gst_pull_status). */
export async function pulledMonths(area: 'cash_ledger' | 'credit_ledger', clientId: string): Promise<PulledMonths> {
  const out: PulledMonths = {};
  (await areaStatus(area, [clientId])).forEach((s, k) => { out[k.split('|')[1]] = { at: s.lastOkAt, error: s.ok ? null : s.error ?? 'the pull did not finish' }; });
  return out;
}

export async function loadInterestSources(clientId: string, financialYear: string): Promise<InterestSources> {
  const periods = interestPeriods(financialYear);
  const [returns, cash, credit, cashPulled, creditPulled] = await Promise.all([
    all((a, b) => supabase.from('gst_filed_returns').select('period_month, filed_date, summary')
      .eq('client_id', clientId).eq('return_type', 'GSTR3B').in('period_month', periods).order('period_month').range(a, b)),
    all((a, b) => supabase.from('gst_cash_ledger_entries').select('id, entry_date, period_month, description, is_debit, igst, cgst, sgst, cess, interest, late_fee, penalty, other_amount, balance, pulled_at')
      .eq('client_id', clientId).in('period_month', periods).order('id').range(a, b)),
    all((a, b) => supabase.from('gst_credit_ledger_transactions').select('id, entry_date, period_month, description, is_debit, igst, cgst, sgst, cess, balance, pulled_at')
      .eq('client_id', clientId).in('period_month', periods).order('id').range(a, b)),
    pulledMonths('cash_ledger', clientId), pulledMonths('credit_ledger', clientId),
  ]);
  return {
    returns: returns.map((r) => read3bForInterest(r.summary, r.period_month, r.filed_date)).filter((r): r is InterestReturn => !!r),
    cash: cash.map((r): LedgerRow => ({
      date: r.entry_date ? r.entry_date.slice(0, 10) : null, month: r.period_month, debit: r.is_debit,
      amount: num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess) + num(r.interest) + num(r.late_fee) + num(r.penalty) + num(r.other_amount),
      balance: num(r.balance), text: r.description ?? '', pulledAt: r.pulled_at,
    })),
    credit: credit.map((r): LedgerRow => ({
      date: r.entry_date ? r.entry_date.slice(0, 10) : null, month: r.period_month, debit: r.is_debit,
      amount: num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess),
      balance: num(r.balance), text: r.description ?? '', pulledAt: r.pulled_at,
    })),
    pulled: { cash: cashPulled, credit: creditPulled },
    readAt: new Date().toISOString(),
  };
}

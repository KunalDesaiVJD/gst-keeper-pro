// Reads what GSTR-9 Table 15 is built from (t15Portal.ts): the refund applications,
// their case folders, the demand orders, payments and appeals the Notices &
// Litigation sync has saved for one client, and when that sync last ran.
import { supabase } from '@/integrations/supabase/client';
import { loadRefundLedger, type RefundRow } from '@/components/notices/reports/ledgerData';
import { moneyOf, outcomeOf, TONE_LABEL } from '@/components/notices/reports/refundModel';
import {
  computeT15, T15Appeal, T15Basis, T15CaseNotice, T15DemandOrder, T15Drc03, T15FolderItem, T15Ledger, T15NoticePayment, T15RefundApp, T15Result,
} from './t15Portal';

/** One refund as the Notices & Litigation refund pages read it (their status word and their money). */
export function ledgerOf(r: RefundRow): T15Ledger {
  const m = moneyOf(r);
  return {
    outcome: TONE_LABEL[outcomeOf(r)],
    stateLabel: r.state.label ?? null,
    claimed: m.claimed, sanctioned: m.sanctioned, appealed: m.appealed, rejected: m.rejected,
    awaiting: m.awaiting, withdrawn: m.withdrawn, unread: m.unread,
    refiledAs: r.state.refiledAs ?? null,
    onAppealOf: r.onAppeal ? (r.onAppeal.originalArn ?? r.onAppeal.appealArn) : null,
    nil: r.state.group === 'nil' && !r.state.refiledAs,
  };
}

export interface T15Sync {
  /** Last successful read of the client's refunds / notices from the portal (null = never). */
  refunds: string | null;
  notices: string | null;
}
export interface T15Loaded {
  input: Omit<Parameters<typeof computeT15>[0], 'financialYear' | 'basis'>;
  sync: T15Sync;
  loadedAt: string;
}

const must = <T,>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`Could not read ${what}: ${r.error.message}`);
  return (r.data ?? ([] as unknown)) as T;
};

export async function loadT15Sources(clientId: string): Promise<T15Loaded> {
  const [apps, notices, sync, appeals] = await Promise.all([
    supabase.from('gst_refund_applications').select('arn, refund_type, status, claimed_amount, filed_date')
      .eq('client_id', clientId).is('deleted_at', null),
    supabase.from('notice_facts').select('id, case_id, form_code, issue_date, order_date, reference_number, financial_year, amount_of_demand')
      .eq('client_id', clientId),
    supabase.from('client_sync_status').select('step, last_success_at').eq('client_id', clientId).in('step', ['refunds', 'notices']),
    supabase.from('gst_portal_applications').select('arn, status, raw_json').eq('client_id', clientId).eq('case_type_cd', 'APPEL').is('deleted_at', null),
  ]);
  // The Notices & Litigation reading of every refund (status, sanctioned, rejected, pending, appeals, re-filings).
  const ledgerRows = await loadRefundLedger(clientId);
  const ledgerByArn = new Map(ledgerRows.filter((r) => r.fact.arn).map((r) => [(r.fact.arn as string).toUpperCase(), r]));
  const appRows = must(apps, 'the refund applications') as T15RefundApp[];
  const known = new Set(appRows.map((a) => a.arn.toUpperCase()));
  const refunds: T15RefundApp[] = [
    ...appRows.map((a) => { const r = ledgerByArn.get(a.arn.toUpperCase()); return { ...a, ledger: r ? ledgerOf(r) : null }; }),
    // A refund the tab knows only from a notice (no application record): counted the same way.
    ...ledgerRows.filter((r) => r.fact.arn && !known.has((r.fact.arn as string).toUpperCase())).map((r) => ({
      arn: r.fact.arn as string, refund_type: r.fact.refund_type, status: r.fact.status, claimed_amount: r.claimed,
      filed_date: r.fact.filed_date, ledger: ledgerOf(r),
    })),
  ];
  const noticeRows = must(notices, 'the notices') as Array<T15CaseNotice & Omit<T15DemandOrder, 'demand'>>;
  const orderIds = noticeRows.filter((n) => n.form_code === 'DRC-07').map((n) => n.id);
  const arns = refunds.map((r) => r.arn).filter(Boolean);
  const noticeIds = noticeRows.map((n) => n.id);

  const [folder, demands, pays] = await Promise.all([
    arns.length
      ? supabase.from('gst_case_folder_items').select('case_id, folder_section, reference_number, raw_json')
        .eq('client_id', clientId).is('deleted_at', null).in('case_id', arns)
      : Promise.resolve({ data: [], error: null }),
    orderIds.length ? supabase.from('gst_notices').select('id, demand').in('id', orderIds) : Promise.resolve({ data: [], error: null }),
    noticeIds.length
      ? supabase.from('notice_payments').select('notice_id, kind, drc03_arn, amount, paid_on').in('notice_id', noticeIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const payments = must(pays, 'the payments recorded on notices') as T15NoticePayment[];
  const drcArns = [...new Set(payments.map((p) => p.drc03_arn?.trim()).filter((a): a is string => !!a))];
  const drc = drcArns.length
    ? await supabase.from('gst_drc03_filings')
      .select('arn, igst_amount, cgst_amount, sgst_amount, cess_amount, interest_amount, penalty_amount, late_fee_amount, filed_date')
      .eq('client_id', clientId).is('deleted_at', null).in('arn', drcArns)
    : { data: [], error: null };

  const demandOf = new Map((must(demands, 'the demand orders') as Array<{ id: string; demand: unknown }>).map((d) => [d.id, d.demand]));
  const orders: T15DemandOrder[] = noticeRows.filter((n) => n.form_code === 'DRC-07').map((n) => ({ ...n, demand: demandOf.get(n.id) ?? null }));
  const appealRows = must(appeals, 'the appeals filed') as Array<{ arn: string | null; status: string | null; raw_json: unknown }>;
  const appealList: T15Appeal[] = appealRows.map((a) => {
    const item = (a.raw_json as { appItem?: { itemJson?: unknown } } | null)?.appItem?.itemJson;
    let j: Record<string, unknown> = {};
    try { j = (typeof item === 'string' ? JSON.parse(item) : item ?? {}) as Record<string, unknown>; } catch { j = {}; }
    const od = (j.orddtl ?? {}) as Record<string, unknown>;
    const ref = (od.ordnum ?? od.dmdid ?? null) as string | null;
    const paid = od.paidamt && Object.keys(od.paidamt as object).length ? od.paidamt : od.predepositamt;
    return { arn: a.arn, status: a.status, orderRef: ref, paid };
  });
  const syncRows = must(sync, 'when the notices last synced') as Array<{ step: string; last_success_at: string | null }>;
  return {
    input: {
      refunds,
      folder: must(folder, 'the refund case folders') as T15FolderItem[],
      orders,
      notices: noticeRows.map(({ id, case_id, form_code, issue_date }) => ({ id, case_id, form_code, issue_date })),
      payments,
      drc03: must(drc, 'the DRC-03s') as T15Drc03[],
      appeals: appealList,
    },
    sync: {
      refunds: syncRows.find((r) => r.step === 'refunds')?.last_success_at ?? null,
      notices: syncRows.find((r) => r.step === 'notices')?.last_success_at ?? null,
    },
    loadedAt: new Date().toISOString(),
  };
}

export const t15From = (l: T15Loaded, financialYear: string, basis: T15Basis): T15Result =>
  computeT15({ ...l.input, financialYear, basis });

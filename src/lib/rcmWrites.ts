// RCM Summary's saves: only the figures that changed, each only while its row
// is as this screen last read it (src/lib/rcmSheet.ts, docs/LIVE_UPDATES.md).
import { supabase } from '@/integrations/supabase/client';
import { rcmBase, type RcmBase, type RcmDbRow, type RcmPlan, type RcmSheetRow } from '@/lib/rcmSheet';

export async function readRcm(clientId: string, fy: string): Promise<RcmBase> {
  const { data, error } = await supabase.from('rcm_data')
    .select('id, master_id, particulars, rate, supply_type, month, taxable_value, updated_at')
    .eq('client_id', clientId).eq('financial_year', fy).order('particulars').order('id');
  if (error) throw error;
  return rcmBase((data ?? []) as RcmDbRow[]);
}

/** The tax of one figure by its rate and supply type, in the table's columns. */
export function rcmTax(taxableValue: number, rate: string, supplyType: string) {
  const baseRate = rate.includes('18') ? 18 : 5;
  const inter = supplyType === 'interstate';
  const half = (taxableValue * (baseRate / 2)) / 100;
  return {
    cgst_2_5: !inter && baseRate === 5 ? half : 0,
    cgst_9: !inter && baseRate === 18 ? half : 0,
    sgst_2_5: !inter && baseRate === 5 ? half : 0,
    sgst_9: !inter && baseRate === 18 ? half : 0,
    igst_5: inter && baseRate === 5 ? taxableValue * 0.05 : 0,
    igst_18: inter && baseRate === 18 ? taxableValue * 0.18 : 0,
  };
}

/** Returns how many figures someone else changed at that very moment: those were not written. */
export async function writeRcm(
  o: { clientId: string; fy: string; userId: string | null; locked: ReadonlySet<string> }, plan: RcmPlan,
): Promise<number> {
  let stale = 0;
  const columns = (head: RcmSheetRow, month: string, value: number) => ({
    particulars: head.particulars, rate: head.rate, supply_type: head.supply_type, master_id: head.master_id ?? null,
    taxable_value: value, is_locked: o.locked.has(month), ...rcmTax(value, head.rate, head.supply_type),
    updated_by: o.userId, updated_at: new Date().toISOString(),
  });
  // New figures first: an error on the way never leaves less than was there.
  if (plan.inserts.length) {
    const { error } = await supabase.from('rcm_data').insert(plan.inserts.map((i) => ({
      client_id: o.clientId, financial_year: o.fy, month: i.month, ...columns(i.head, i.month, i.value),
    })) as never);
    if (error) throw error;
  }
  for (const u of plan.updates) {
    const q = supabase.from('rcm_data').update(columns(u.head, u.month, u.value) as never).eq('id', u.ref.id);
    const { data, error } = await (u.ref.updated_at ? q.eq('updated_at', u.ref.updated_at) : q.is('updated_at', null)).select('id');
    if (error) throw error;
    if (!data?.length) stale += 1;
  }
  for (const d of plan.deletes) {
    const q = supabase.from('rcm_data').delete().eq('id', d.id);
    const { data, error } = await (d.updated_at ? q.eq('updated_at', d.updated_at) : q.is('updated_at', null)).select('id');
    if (error) throw error;
    if (!data?.length) stale += 1;
  }
  return stale;
}

/** The version kept after a save or restore: the year as the database holds it. */
export async function snapshotRcm(
  o: { clientId: string; fy: string; userId: string | null; action: 'SAVE' | 'RESTORE'; restoredFrom?: string }, rows: readonly RcmSheetRow[],
): Promise<void> {
  const { data: max, error: readErr } = await supabase.from('rcm_versions').select('version_number')
    .eq('client_id', o.clientId).eq('financial_year', o.fy).order('version_number', { ascending: false }).limit(1);
  if (readErr) throw readErr;
  const { error: curErr } = await supabase.from('rcm_versions').update({ is_current: false }).eq('client_id', o.clientId).eq('financial_year', o.fy);
  if (curErr) throw curErr;
  const { error } = await supabase.from('rcm_versions').insert([{
    client_id: o.clientId, financial_year: o.fy, version_number: (max?.[0]?.version_number || 0) + 1,
    version_data: JSON.parse(JSON.stringify({ rcmData: rows })), updated_by: o.userId, updated_at: new Date().toISOString(),
    is_current: true, action_type: o.action, restored_from_version_id: o.restoredFrom ?? null,
  }]);
  if (error) throw error;
}

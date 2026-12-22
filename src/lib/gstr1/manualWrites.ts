// The GSTR-1 manual entry grid's reads and saves: only the rows added,
// changed or removed here, each only while it is as last read
// (src/lib/gstr1/manualSheet.ts, docs/LIVE_UPDATES.md).
import { supabase } from '@/integrations/supabase/client';
import type { RowsPlan } from '@/lib/editMerge';
import { entryData, type FlatEntry } from '@/lib/gstr1/manualSheet';

const TABLE = 'gstr1_manual_entries';

export async function readManualEntries(clientId: string, periodShort: string): Promise<FlatEntry[]> {
  const { data, error } = await supabase.from(TABLE).select('id, section, row_order, data, updated_at')
    .eq('client_id', clientId).eq('period_month', periodShort).order('row_order', { ascending: true }).order('id');
  if (error) throw error;
  return (data ?? []).map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id, lid: r.id, section: r.section, updated_at: r.updated_at }));
}

/** Returns how many rows someone else changed or removed at that very moment: those were not written. */
export async function writeManualEntries(
  at: { clientId: string; periodShort: string; userId: string | null }, plan: RowsPlan<FlatEntry>, order: ReadonlyMap<string, number>,
): Promise<number> {
  let stale = 0;
  for (const { row, was } of plan.updates) {
    const q = supabase.from(TABLE).update({ data: entryData(row), updated_by: at.userId, updated_at: new Date().toISOString() } as never).eq('id', row.id as string);
    const { data, error } = await q.eq('updated_at', was.updated_at as string).select('id');
    if (error) throw error;
    if (!data?.length) stale += 1;
  }
  for (const r of plan.deletes) {
    const { data, error } = await supabase.from(TABLE).delete().eq('id', r.id as string).eq('updated_at', r.updated_at as string).select('id');
    if (error) throw error;
    if (!data?.length) stale += 1;
  }
  // New rows last, and only when all else went in: until then they stay on
  // the grid as new, so a second Save never adds them twice.
  if (stale) return stale;
  if (plan.inserts.length) {
    const { error } = await supabase.from(TABLE).insert(plan.inserts.map((r) => ({
      client_id: at.clientId, period_month: at.periodShort, section: r.section, row_order: order.get(r.lid) ?? 0, data: entryData(r), updated_by: at.userId,
    })) as never);
    if (error) throw error;
  }
  return 0;
}

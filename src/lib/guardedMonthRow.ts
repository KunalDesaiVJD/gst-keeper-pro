// One row per client and month, saved only while it is as the screen last
// read it (docs/LIVE_UPDATES.md): never over what another person saved since.
import { supabase } from '@/integrations/supabase/client';

/** The row as read: its updated_at, or none yet. */
export interface ReadMark { exists: boolean; stamp: string | null }
export const markOf = (row: { updated_at?: unknown } | null | undefined): ReadMark =>
  ({ exists: !!row, stamp: (row?.updated_at as string | null | undefined) ?? null });

export const SAVED_MEANWHILE = 'Nothing was saved yet: someone else saved this month while you were working. Their figures are on the screen now and your typing is kept. Check them and save again.';

/** True when written; false when someone else wrote the row since it was read. */
export async function saveMonthRow(
  table: 'suspended_reco' | 'gst_receivable_reco', read: ReadMark, payload: Record<string, unknown>,
): Promise<boolean> {
  if (!read.exists) {
    const { error } = await supabase.from(table as never).insert(payload as never);
    if (error?.code === '23505') return false;
    if (error) throw error;
    return true;
  }
  const q = supabase.from(table as never).update(payload as never)
    .eq('client_id', payload.client_id as string).eq('period_month', payload.period_month as string);
  const { data, error } = await (read.stamp ? q.eq('updated_at', read.stamp) : q.is('updated_at', null)).select('client_id');
  if (error) throw error;
  return !!data?.length;
}

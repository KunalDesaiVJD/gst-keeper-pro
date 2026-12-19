// GST running update (the update sheet): the one-row save the phone makes,
// and the rule both screens share. "Effect given" is a correction whose
// remarks (the instruction of how the effect was given) are written; a
// Reversal / Claim / Reclaim correction then also needs its ITC Sr No.
import { supabase } from '@/integrations/supabase/client';

export const ITC_SR_NO_REQUIRED_TYPES = ['Reversal ITC', 'Claim ITC', 'Reclaim', 'Reclaim (Expense out)'];

/** True when the remarks are written but the ITC Sr No (section + row) this type needs is missing. */
export const needsItcSrNo = (u: { update_type: string; remarks: string; itc_section: string; itc_sr_no: string }) =>
  ITC_SR_NO_REQUIRED_TYPES.includes(u.update_type) && !!u.remarks?.trim() && (!u.itc_section || !u.itc_sr_no);

export interface RunningUpdateRemarkRow {
  id: string; update_type: string; remarks: string; itc_section: string; itc_sr_no: string;
}

/**
 * Writes one correction's remarks, only while the row still holds the
 * remarks the screen showed (another save meanwhile writes nothing and says
 * so), and records the change in the row's history (gst_update_row_versions),
 * as the sheet's Save does for each changed field.
 */
export async function saveRunningUpdateRemarks(row: RunningUpdateRemarkRow, remarks: string, userId: string | null): Promise<void> {
  const next = remarks.trim();
  if (needsItcSrNo({ ...row, remarks: next })) {
    throw new Error('Select the ITC Sr No (section + row) on the desktop first: it is required for Reversal / Claim / Reclaim corrections once remarks are written.');
  }
  let q = supabase.from('gst_running_updates')
    .update({ remarks: next, updated_by: userId, updated_at: new Date().toISOString() })
    .eq('id', row.id);
  q = row.remarks ? q.eq('remarks', row.remarks) : q.or('remarks.is.null,remarks.eq.');
  const { data, error } = await q.select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('This correction was changed elsewhere since it was shown. Nothing was saved; reload it.');
  await supabase.from('gst_update_row_versions').insert({
    row_id: row.id,
    changed_by_employee_id: userId,
    group_version_id: crypto.randomUUID(),
    field_name: 'remarks',
    old_value: JSON.stringify(row.remarks),
    new_value: JSON.stringify(next),
  } as never);
}

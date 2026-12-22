// GST running update (the update sheet): the one-row save the phone makes,
// and the rule both screens share. "Effect given" is a correction whose
// remarks (the instruction of how the effect was given) are written; a
// Reversal / Claim / Reclaim correction then also needs its ITC Sr No.
import { supabase } from '@/integrations/supabase/client';
import { SHEET_FIELDS, sheetColumns, toSheetRow, type SheetRow } from '@/lib/runningUpdateSheet';
import type { RowsPlan } from '@/lib/editMerge';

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

/** The whole sheet as the database holds it, newest first. */
export async function readRunningUpdates(): Promise<SheetRow[]> {
  const { data, error } = await supabase.from('gst_running_updates').select('*, clients(name)').order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((d) => toSheetRow(d as unknown as Record<string, unknown>));
}

export interface SheetWriteResult {
  /** New rows, by their tempKey, as saved. */
  inserted: Map<string, SheetRow>;
  updated: SheetRow[];
  deleted: string[];
  /** Rows changed by someone at the very moment of the Save: not written. */
  stale: SheetRow[];
  error: string | null;
}

/**
 * Writes what a Save has to write (planSheet) and nothing else: of a changed
 * row only the changed columns, and an update or delete only while the row
 * is as the sheet last read it (its updated_at, which every save of a row
 * stamps). Stops at the first error and says what went through before it.
 */
export async function writeRunningUpdates(plan: RowsPlan<SheetRow>, userId: string | null): Promise<SheetWriteResult> {
  const out: SheetWriteResult = { inserted: new Map(), updated: [], deleted: [], stale: [], error: null };
  const stamp = () => ({ updated_by: userId, updated_at: new Date().toISOString() });
  for (const row of plan.deletes) {
    const q = supabase.from('gst_running_updates').delete().eq('id', row.id as string);
    const { data, error } = await (row.updated_at ? q.eq('updated_at', row.updated_at) : q.is('updated_at', null)).select('id');
    if (error) return { ...out, error: error.message };
    if (data?.length) out.deleted.push(row.id as string); else out.stale.push(row);
  }
  const group = crypto.randomUUID();
  for (const { row, was, fields } of plan.updates) {
    const q = supabase.from('gst_running_updates').update({ ...sheetColumns(row, fields), ...stamp() } as never).eq('id', row.id as string);
    const { data, error } = await (was.updated_at ? q.eq('updated_at', was.updated_at) : q.is('updated_at', null)).select('updated_at');
    if (error) return { ...out, error: error.message };
    if (!data?.length) { out.stale.push(row); continue; }
    out.updated.push({ ...row, updated_at: data[0].updated_at });
    // The row's own history: each changed field, what it held and holds.
    const { error: hErr } = await supabase.from('gst_update_row_versions').insert(fields.map((f) => ({
      row_id: row.id, changed_by_employee_id: userId, group_version_id: group, field_name: f,
      old_value: JSON.stringify(was[f]), new_value: JSON.stringify(row[f]),
    })) as never);
    if (hErr) console.error('Error saving row versions:', hErr);
  }
  for (const row of plan.inserts) {
    const { data, error } = await supabase.from('gst_running_updates').insert({ ...sheetColumns(row, SHEET_FIELDS), ...stamp() } as never).select('id, updated_at').single();
    if (error) return { ...out, error: error.message };
    out.inserted.set(row.tempKey ?? '', { ...row, id: data.id, updated_at: data.updated_at, isNew: undefined, tempKey: undefined });
  }
  return out;
}

/** The sheet's version snapshot after a Save: the database's rows, not the screen's. */
export async function snapshotRunningUpdates(rows: readonly SheetRow[], userId: string | null): Promise<void> {
  const { data: maxV, error: readErr } = await supabase.from('gst_update_versions').select('version_number').order('version_number', { ascending: false }).limit(1);
  if (readErr) throw readErr;
  const { error: curErr } = await supabase.from('gst_update_versions').update({ is_current: false }).eq('is_current', true);
  if (curErr) throw curErr;
  const { error } = await supabase.from('gst_update_versions').insert([{
    version_number: (maxV?.[0]?.version_number || 0) + 1, version_data: JSON.parse(JSON.stringify(rows)), updated_by: userId, is_current: true, action_type: 'SAVE',
  }]);
  if (error) throw error;
}

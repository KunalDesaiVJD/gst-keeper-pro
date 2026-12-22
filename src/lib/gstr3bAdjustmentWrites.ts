// GSTR-3B adjustments (Gstr3bAdjustmentsPage, and its phone view): the reads
// and writes both screens share, so the phone adds and removes a row exactly
// as the desktop does. A row from an approved Builder ITC reversal is never
// removed here (withdraw the approval on Builder › ITC Reversal instead).
import { supabase } from '@/integrations/supabase/client';

export interface Gstr3bAdjustmentRow {
  id: string;
  client_id: string;
  period_month: string;
  table_ref: string;
  label: string;
  source: string;
  taxable_value: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  reason: string;
  created_at: string;
  created_by: string | null;
}

export const GSTR3B_TABLE_REF_OPTIONS = [
  { value: '3.1(a)', label: '3.1(a) — Outward taxable supplies' },
  { value: '3.1(b)', label: '3.1(b) — Outward zero-rated supplies' },
  { value: '3.1(c)', label: '3.1(c) — Nil rated / exempt supplies' },
  { value: '3.1(d)', label: '3.1(d) — Inward supplies liable to RCM' },
  { value: '3.1(e)', label: '3.1(e) — Non-GST outward supplies' },
  { value: '4A(5)', label: '4A(5) — All other ITC' },
  { value: '4B(1)', label: '4B(1) — ITC reversed (Rule 38/42/43 & 17(5))' },
  { value: 'Other', label: 'Other' },
];

export const GSTR3B_ADJ_SOURCES = ['Manual', 'GSTR-1A', 'Prior Period'];

export interface Gstr3bAdjustmentForm {
  table_ref: string; label: string; source: string; reason: string;
  taxable_value: string; igst: string; cgst: string; sgst: string; cess: string;
}

export async function fetchGstr3bAdjustments(clientId: string, periodMonth: string): Promise<Gstr3bAdjustmentRow[]> {
  const { data, error } = await supabase.from('gstr3b_adjustments').select('*')
    .eq('client_id', clientId).eq('period_month', periodMonth).order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Gstr3bAdjustmentRow[];
}

/** Why the form cannot be saved, or null. */
export function adjustmentFormProblem(f: Gstr3bAdjustmentForm): string | null {
  if (!f.label.trim()) return 'Enter a description for this adjustment.';
  if (!f.reason.trim()) return 'A reason is required — it goes into the audit trail.';
  return null;
}

export async function addGstr3bAdjustment(clientId: string, periodMonth: string, f: Gstr3bAdjustmentForm, userId: string | null): Promise<void> {
  const problem = adjustmentFormProblem(f);
  if (problem) throw new Error(problem);
  const { error } = await supabase.from('gstr3b_adjustments').insert({
    client_id: clientId,
    period_month: periodMonth,
    table_ref: f.table_ref,
    label: f.label.trim(),
    source: f.source,
    taxable_value: parseFloat(f.taxable_value) || 0,
    igst: parseFloat(f.igst) || 0,
    cgst: parseFloat(f.cgst) || 0,
    sgst: parseFloat(f.sgst) || 0,
    cess: parseFloat(f.cess) || 0,
    reason: f.reason.trim(),
    created_by: userId,
  });
  if (error) throw error;
}

export const BUILDER_REVERSAL_ROW_MSG = 'This row comes from an approved Builder ITC reversal — withdraw the approval on Builder › ITC Reversal instead.';
export const isBuilderReversalRow = (row: Pick<Gstr3bAdjustmentRow, 'source'>) => row.source.startsWith('Builder ITC reversal');

export async function deleteGstr3bAdjustment(row: Gstr3bAdjustmentRow): Promise<void> {
  if (isBuilderReversalRow(row)) throw new Error(BUILDER_REVERSAL_ROW_MSG);
  const { data, error } = await supabase.from('gstr3b_adjustments').delete().eq('id', row.id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('Someone else has already removed this adjustment.');
}

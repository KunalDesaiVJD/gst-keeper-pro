// 14 Help: the kept review and marks (annual_return_ai_tables, docs §58), and the two calls of gst-assistant.
import { supabase } from '@/integrations/supabase/client';
import { askAnnualAi, markAnnualHelp } from './annualAi';
import type { HelpMark } from './help';
import type { HelpAnswer, HelpAsk } from './helpCase';

export interface SavedHelp { digest: string; answer: HelpAnswer; by: string | null; at: string }

const usable = (a: unknown): a is HelpAnswer => {
  const o = a as Partial<HelpAnswer> | null;
  return !!o && typeof o.summary === 'string' && [o.order, o.items, o.extra].every(Array.isArray);
};

export async function loadHelp(clientId: string, financialYear: string): Promise<{ saved: SavedHelp | null; marks: Record<string, HelpMark> }> {
  const { data, error } = await supabase
    .from('annual_return_ai_tables')
    .select('table_key, digest, answer, prepared_by_name, prepared_at')
    .eq('client_id', clientId).eq('financial_year', financialYear).in('table_key', ['help', 'help_marks']);
  if (error) throw error;
  const h = data?.find((r) => r.table_key === 'help');
  const answer = h?.answer as unknown;
  const marks = (data?.find((r) => r.table_key === 'help_marks')?.answer as { marks?: Record<string, HelpMark> } | null)?.marks ?? {};
  return { saved: h && usable(answer) ? { digest: h.digest, answer, by: h.prepared_by_name, at: h.prepared_at } : null, marks };
}

/** One review of every tab, on a person's button only. `again`: afresh although nothing changed. */
export async function askHelp(clientId: string, ask: HelpAsk, again: boolean): Promise<{ saved: SavedHelp } | { error: string }> {
  const r = await askAnnualAi<{ answer: HelpAnswer; digest: string; by: string | null; at: string }>('help_review', { trigger: 'button', again }, { clientId, case: ask });
  if (r.ok === false) return { error: r.error };
  const d = r.data;
  if (!usable(d.answer) || !d.digest) return { error: 'The assistant gave no review.' };
  return { saved: { digest: d.digest, answer: d.answer, by: d.by ?? null, at: d.at ?? new Date().toISOString() } };
}

export async function markHelp(clientId: string, financialYear: string, id: string, sig: string, reason: string | null): Promise<{ marks: Record<string, HelpMark> } | { error: string }> {
  const r = await markAnnualHelp<{ marks: Record<string, HelpMark> }>({ clientId, financialYear, id, sig, reason });
  return r.ok === false ? { error: r.error } : { marks: r.data.marks ?? {} };
}

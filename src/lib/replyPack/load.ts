// What the reply pack and the Draft tab read about a notice's annexures: the
// current versions with their stable numbers (light), and in full (summary and
// tables) only when a pack is made.
import { supabase } from '@/integrations/supabase/client';
import type { PackAnnexureRow } from './model';

export interface AnnexureStamp {
  id: string;
  annexure_no: number | null;
  recipe_key: string;
  issue_id: string | null;
  title: string | null;
  status: string;
  version: number;
  generated_at: string;
}

export const annexureStampsKey = (noticeId: string) => ['notice-annexure-stamps', noticeId] as const;

/** The current annexures, light: their number, title, status and when built. */
export async function loadAnnexureStamps(noticeId: string): Promise<AnnexureStamp[]> {
  const { data, error } = await supabase.from('reply_annexures')
    .select('id, annexure_no, recipe_key, issue_id, title, status, version, generated_at')
    .eq('notice_id', noticeId).eq('is_current', true)
    .order('annexure_no', { ascending: true, nullsFirst: false }).order('generated_at');
  if (error) throw new Error(error.message);
  return (data ?? []) as AnnexureStamp[];
}

/** The current usable annexures in full, for the pack. */
export async function loadPackAnnexures(noticeId: string): Promise<PackAnnexureRow[]> {
  const { data, error } = await supabase.from('reply_annexures')
    .select('id, annexure_no, recipe_key, title, status, periods, financial_year, version, generated_at, generated_by_name, summary, tables')
    .eq('notice_id', noticeId).eq('is_current', true).in('status', ['ready', 'partial'])
    .order('annexure_no', { ascending: true, nullsFirst: false }).order('generated_at');
  if (error) throw new Error(error.message);
  return (data ?? []) as PackAnnexureRow[];
}

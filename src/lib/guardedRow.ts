// One record saved or deleted only while it is as the person opened it
// (docs/LIVE_UPDATES.md): a row someone else changed meanwhile is never
// written over; the caller shows the message and reads the row again.
import { supabase } from '@/integrations/supabase/client';

export const CHANGED_MEANWHILE =
  'someone else changed or deleted it after you opened it, so nothing was written over. Close this, look at it as it is now, and make your change again';

/** `was`: the row's updated_at as opened. */
export async function updateAsOpened(table: string, id: string, was: string | null | undefined, patch: object): Promise<void> {
  const q = supabase.from(table as never).update(patch as never).eq('id', id);
  const { data, error } = await (was ? q.eq('updated_at', was) : q.is('updated_at', null)).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error(CHANGED_MEANWHILE);
}

export async function deleteAsOpened(table: string, id: string, was: string | null | undefined): Promise<void> {
  const q = supabase.from(table as never).delete().eq('id', id);
  const { data, error } = await (was ? q.eq('updated_at', was) : q.is('updated_at', null)).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error(CHANGED_MEANWHILE);
}

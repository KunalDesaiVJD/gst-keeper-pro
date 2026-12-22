// One table of a stored GSTR-1 draft replaced, the rest left as the database
// holds it now (docs/LIVE_UPDATES.md). The draft is one JSON document that
// several screens write (import, Table 12 / 13 edits, Table 11A / 11B from
// Advances, Generate), so writing back a copy read earlier would take out
// what another person saved in between.
import { supabase } from '@/integrations/supabase/client';
import { sameJson } from '@/lib/gstr1/sameJson';

type Draft = Record<string, unknown>;
export type DraftEdit =
  | { status: 'saved'; json: Draft }
  /** No draft for this client and month (any more). */
  | { status: 'missing' }
  /** One of the sections is not as the screen showed it; nothing was written. `now`: the draft as stored. */
  | { status: 'changed'; now: Draft };

/**
 * `sections` are the only keys `next` may change; `seen` is the draft the
 * person was looking at. Written only while the row is as just read, and
 * read again when it is not.
 */
export async function editDraftSections(
  at: { clientId: string; periodShort: string }, sections: readonly string[], seen: unknown, next: (now: Draft) => Draft,
): Promise<DraftEdit> {
  for (let tries = 0; tries < 4; tries += 1) {
    const { data, error } = await supabase.from('gstr1_data').select('id, raw_json, updated_at')
      .eq('client_id', at.clientId).eq('period_month', at.periodShort).maybeSingle();
    if (error) throw error;
    if (!data) return { status: 'missing' };
    const now = (data.raw_json ?? {}) as Draft;
    if (sections.some((s) => !sameJson(now[s], ((seen ?? {}) as Draft)[s]))) return { status: 'changed', now };
    const full = next(now);
    const json: Draft = { ...now };
    for (const s of sections) { if (full[s] === undefined) delete json[s]; else json[s] = full[s]; }
    const q = supabase.from('gstr1_data').update({ raw_json: json as never, updated_at: new Date().toISOString() }).eq('id', data.id);
    const { data: written, error: writeError } = await (data.updated_at ? q.eq('updated_at', data.updated_at) : q.is('updated_at', null)).select('id');
    if (writeError) throw writeError;
    if (written?.length) return { status: 'saved', json };
  }
  throw new Error('the return keeps being changed elsewhere. Nothing was saved; try again in a moment.');
}

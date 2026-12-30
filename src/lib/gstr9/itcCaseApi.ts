// The ITC table the GST Assistant prepared (Edge Function gst-assistant, mode itc_case; docs §51): read what is kept,
// ask for a new one. Without a key, with the assistant off, a client opted out of AI or any failure, the screen shows
// the same table with the app's own logic (itcCase.ts).
import { supabase } from '@/integrations/supabase/client';
import { currentActorId, currentSessionToken } from '@/lib/changeLogHeaders';
import { sessionsEndedAt } from '@/lib/assistant/api';
import { buildItcCase, caseBody, itcCaseView, next3bFrom, nextFyItcPeriods, type ItcCase, type ItcCaseAnswer, type ItcCaseView, type Next3b } from './itcCase';
import { loadLeadDocs } from './itcLeadsLoad';
import type { Workings } from './engine';
import type { SetOff } from './payables';
import type { AnnualReturnDocs } from './types';

export interface SavedItcCase { digest: string; answer: ItcCaseAnswer; by: string | null; at: string }

const usable = (a: unknown): a is ItcCaseAnswer => {
  const o = a as Partial<ItcCaseAnswer> | null;
  return !!o && typeof o.summary === 'string' && [o.blocks, o.columns, o.order, o.rows, o.remarks].every(Array.isArray);
};

export async function loadItcCase(clientId: string, financialYear: string): Promise<SavedItcCase | null> {
  const { data, error } = await supabase
    .from('annual_return_ai_tables')
    .select('digest, answer, prepared_by_name, prepared_at')
    .eq('client_id', clientId).eq('financial_year', financialYear).eq('table_key', 'itc')
    .maybeSingle();
  // Before 20261230160000 is applied there is no table: nothing is kept.
  if (error && (error.code === 'PGRST205' || error.code === '42P01' || /does not exist|schema cache/i.test(error.message))) return null;
  if (error) throw error;
  const answer = data?.answer as unknown;
  return data && usable(answer) ? { digest: data.digest, answer, by: data.prepared_by_name, at: data.prepared_at } : null;
}

/** The next FY's GSTR-3Bs, April to October, as pulled from the portal: where a Table 12 or 13 entry shows. */
export async function loadNext3b(clientId: string, financialYear: string): Promise<Next3b[]> {
  const { data, error } = await supabase
    .from('gst_filed_returns')
    .select('period_month, status, filed_date, summary')
    .eq('client_id', clientId).eq('return_type', 'GSTR3B').in('period_month', nextFyItcPeriods(financialYear));
  if (error) throw error;
  return next3bFrom((data ?? []).map((r) => ({ period: r.period_month, status: r.status, filedDate: r.filed_date, summary: r.summary })));
}

export async function prepareItcCase(clientId: string, c: ItcCase): Promise<{ ok: true; saved: SavedItcCase } | { ok: false; error: string }> {
  const { data, error } = await supabase.functions.invoke('gst-assistant', {
    body: {
      actorId: currentActorId(), sessionToken: currentSessionToken(), sessionsEndedAt: sessionsEndedAt(),
      mode: 'itc_case', clientId, case: caseBody(c),
    },
  });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = ((await ctx.json()) as { error?: string }).error || msg;
    } catch { /* keep the message */ }
    return { ok: false, error: msg };
  }
  const d = data as { ok?: boolean; error?: string; answer?: unknown; digest?: string; at?: string; by?: string } | null;
  if (!d?.ok || !usable(d.answer) || !d.digest) return { ok: false, error: d?.error || 'The assistant gave no table.' };
  return { ok: true, saved: { digest: d.digest, answer: d.answer, by: d.by ?? null, at: d.at ?? new Date().toISOString() } };
}

/** The table for the working papers, from the saved figures; left out when what it stands on cannot be read. */
export async function itcCaseForPapers(clientId: string, financialYear: string, docs: AnnualReturnDocs, workings: Workings, setOffs: SetOff[]):
Promise<(ItcCaseView & { by: string | null; at: string | null }) | undefined> {
  try {
    const [saved, next3b, leadDocs] = await Promise.all([loadItcCase(clientId, financialYear), loadNext3b(clientId, financialYear), loadLeadDocs(clientId, financialYear)]);
    const c = buildItcCase({ docs, workings, setOffs, next3b, leadDocs, financialYear });
    const now = saved && saved.digest === c.digest ? saved : null;
    return { ...itcCaseView(c, now?.answer ?? null), by: now?.by ?? null, at: now?.at ?? null };
  } catch { return undefined; }
}

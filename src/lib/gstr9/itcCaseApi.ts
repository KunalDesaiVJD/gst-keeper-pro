// The ITC table the GST Assistant prepared (Edge Function gst-assistant, mode itc_case; docs §51): read what is kept,
// ask for a new one. Without a key, with the assistant off, a client opted out of AI or any failure, the screen shows
// the same table with the app's own logic (itcCase.ts).
import { supabase } from '@/integrations/supabase/client';
import { askAnnualAi, type AnnualAiStart } from './annualAi';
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

/** Ask for the table; called by the button and by itcRemarksForPrepare only. */
export async function prepareItcCase(clientId: string, c: ItcCase, start: AnnualAiStart): Promise<{ ok: true; saved: SavedItcCase } | { ok: false; error: string }> {
  const res = await askAnnualAi<{ answer: unknown; digest: string; at: string; by: string }>('itc_case', start, {
    clientId, case: caseBody(c),
  });
  if (res.ok === false) return res;
  const d = res.data;
  if (!usable(d.answer) || !d.digest) return { ok: false, error: 'The assistant gave no table.' };
  return { ok: true, saved: { digest: d.digest, answer: d.answer, by: d.by ?? null, at: d.at ?? new Date().toISOString() } };
}

/** How long Mark prepared waits for the assistant; its answer, if it comes later, is still kept for the senior. */
const PREPARE_WAIT_MS = 90_000;

/**
 * Mark prepared (docs §57): every ITC remark as checked on the saved figures. The assistant is asked once by itself, only
 * if the figures or remarks changed since the kept answer. Down, slow or switched off, the app's own checks stand alone
 * and the senior is told; it never stops the sign-off by itself.
 */
export async function itcRemarksForPrepare(clientId: string, financialYear: string, docs: AnnualReturnDocs, workings: Workings, setOffs: SetOff[]):
Promise<{ view: ItcCaseView; ai: 'read' | 'not_read' | 'none'; aiNote?: string }> {
  const [k, n, l] = await Promise.allSettled([loadItcCase(clientId, financialYear), loadNext3b(clientId, financialYear), loadLeadDocs(clientId, financialYear)]);
  const c = buildItcCase({
    docs, workings, setOffs, financialYear, next3b: n.status === 'fulfilled' ? n.value : [], leadDocs: l.status === 'fulfilled' ? l.value : [],
  });
  const viewOf = (a: ItcCaseAnswer | null) => itcCaseView(c, a, docs.selfcheck?.remarkAnswers);
  if (!c.remarks.length) return { view: viewOf(null), ai: 'none' };
  const saved = k.status === 'fulfilled' ? k.value : null;
  if (saved?.digest === c.digest) return { view: viewOf(saved.answer), ai: 'read' };
  if (n.status === 'rejected') return { view: viewOf(null), ai: 'not_read', aiNote: 'The next year\'s GSTR-3Bs could not be read.' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; error: string }>((r) => { timer = setTimeout(() => r({ ok: false, error: 'The assistant took too long.' }), PREPARE_WAIT_MS); });
  const asked = prepareItcCase(clientId, c, { trigger: 'prepared' }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
  const r = await Promise.race([asked, late]);
  clearTimeout(timer);
  if (r.ok === true && r.saved.digest === c.digest) return { view: viewOf(r.saved.answer), ai: 'read' };
  return { view: viewOf(null), ai: 'not_read', aiNote: r.ok === true ? 'The answer was for other figures.' : r.error };
}

/** The table for the working papers, from the saved figures; left out when what it stands on cannot be read. */
export async function itcCaseForPapers(clientId: string, financialYear: string, docs: AnnualReturnDocs, workings: Workings, setOffs: SetOff[]):
Promise<(ItcCaseView & { by: string | null; at: string | null }) | undefined> {
  try {
    const [saved, next3b, leadDocs] = await Promise.all([loadItcCase(clientId, financialYear), loadNext3b(clientId, financialYear), loadLeadDocs(clientId, financialYear)]);
    const c = buildItcCase({ docs, workings, setOffs, next3b, leadDocs, financialYear });
    const now = saved && saved.digest === c.digest ? saved : null;
    return { ...itcCaseView(c, now?.answer ?? null, docs.selfcheck?.remarkAnswers), by: now?.by ?? null, at: now?.at ?? null };
  } catch { return undefined; }
}

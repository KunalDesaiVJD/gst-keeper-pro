// The full reply in one click and its review before filing (§16, §17 of
// docs/REPLY_FACTORY_POSITIONS.md): asks the Edge Function notice-ai (assist
// mode draft_full), which writes the whole reply (reference, objections, facts,
// each issue, interest and penalty, hearing, prayer, verification) and has it
// reviewed by a second call; the database keeps the run with its sections, its
// text (ai_assist_runs.answer) and its review (ai_assist_runs.review). The Draft
// tab saves the text as the next version through the one door (saveDraft).
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { assistRefusal } from '@/lib/noticeAi';

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Loose) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export type ReviewSeverity = 'blocker' | 'warning' | 'info';
export interface ReviewItem {
  category: string;
  severity: ReviewSeverity;
  section: string;
  text: string;
  source: 'check' | 'ai';
}
export interface DraftReview {
  checkedAt: string | null;
  summary: string;
  items: ReviewItem[];
  counts: Record<ReviewSeverity, number>;
  citationsToConfirm: string[];
  placeholders: string[];
  untracedFigures: string[];
  aiError: string | null;
}
export interface FullDraftSection { key: string; heading: string; paragraphs: string[] }
export interface FullDraftRun {
  id: string;
  createdAt: string;
  status: string;
  requestedBy: string | null;
  body: string;
  sections: FullDraftSection[];
  clientQuestions: string[];
  cautions: string[];
  precedentsUsed: string[];
  review: DraftReview | null;
  error: string | null;
}

const SEVERITIES: ReviewSeverity[] = ['blocker', 'warning', 'info'];

/** The review as stored (ai_assist_runs.review, or output.review), held to its shape. */
export function parseReview(v: unknown): DraftReview | null {
  const o = obj(v);
  if (!Object.keys(o).length) return null;
  const items = arr(o.items).map((x) => {
    const i = obj(x);
    const severity = (SEVERITIES as string[]).includes(str(i.severity)) ? (str(i.severity) as ReviewSeverity) : 'warning';
    return { category: str(i.category) || 'other', severity, section: str(i.section), text: str(i.text), source: (str(i.source) === 'ai' ? 'ai' : 'check') as 'ai' | 'check' };
  }).filter((i) => i.text.trim());
  const counts = { blocker: 0, warning: 0, info: 0 } as Record<ReviewSeverity, number>;
  for (const i of items) counts[i.severity] += 1;
  const strs = (k: string) => arr(o[k]).map(String).filter(Boolean);
  return {
    checkedAt: str(o.checked_at) || null, summary: str(o.summary), items, counts,
    citationsToConfirm: strs('citations_to_confirm'), placeholders: strs('placeholders'), untracedFigures: strs('untraced_figures'),
    aiError: str(o.ai_error) || null,
  };
}

type RunRow = Pick<Database['public']['Tables']['ai_assist_runs']['Row'], 'id' | 'created_at' | 'status' | 'requested_by_name' | 'output' | 'answer' | 'error'> & { review?: unknown };

export function parseFullDraftRun(r: RunRow): FullDraftRun {
  const o = obj(r.output);
  return {
    id: r.id,
    createdAt: r.created_at,
    status: r.status,
    requestedBy: r.requested_by_name,
    body: str(r.answer) || str(o.body),
    sections: arr(o.sections).map((x) => {
      const s = obj(x);
      return { key: str(s.key), heading: str(s.heading), paragraphs: arr(s.paragraphs).map(String) };
    }),
    clientQuestions: arr(o.client_questions).map(String).filter(Boolean),
    cautions: arr(o.cautions).map(String).filter(Boolean),
    precedentsUsed: arr(o.precedents_used).map(String).filter(Boolean),
    review: parseReview(r.review ?? o.review),
    error: r.error,
  };
}

export const fullDraftRunsKey = (noticeId: string) => ['notice-full-draft-runs', noticeId] as const;

/** The latest full reply drafted for the notice (done or failed), or null. */
export async function loadLatestFullDraft(noticeId: string): Promise<FullDraftRun | null> {
  // `review` is added by 20261216100000; before it the review is read from the output.
  const cols = 'id, created_at, status, requested_by_name, output, answer, error';
  let res = await supabase.from('ai_assist_runs').select(`${cols}, review` as typeof cols).eq('notice_id', noticeId).eq('mode', 'draft_full')
    .order('created_at', { ascending: false }).limit(1);
  if (res.error && /review/.test(res.error.message)) {
    res = await supabase.from('ai_assist_runs').select(cols).eq('notice_id', noticeId).eq('mode', 'draft_full')
      .order('created_at', { ascending: false }).limit(1);
  }
  if (res.error) throw new Error(res.error.message);
  const row = (res.data ?? [])[0] as RunRow | undefined;
  return row ? parseFullDraftRun(row) : null;
}

/** One click: the whole reply and its review (a minute or more). */
export async function draftFullReply(noticeId: string, actor: string | null): Promise<{ run: FullDraftRun | null; error: string | null }> {
  const { data, error } = await supabase.functions.invoke('notice-ai', {
    body: { action: 'assist', notice_id: noticeId, mode: 'draft_full', actor },
  });
  if (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/not found|404|failed to send|fetch/i.test(msg)) return { run: null, error: 'The notice-ai Edge Function is not deployed yet, or could not be reached.' };
    return { run: null, error: msg };
  }
  const d = obj(data);
  if (typeof d.error === 'string' && !d.id) return { run: null, error: assistRefusal(d.error) };
  const run = parseFullDraftRun(d as unknown as RunRow);
  if (run.status === 'failed') return { run, error: run.error ?? 'The full reply could not be drafted.' };
  return { run, error: null };
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Whether a draft version still holds the text the review read (whitespace aside). */
export const reviewedTextIs = (run: FullDraftRun | null, body: string | null | undefined) => !!run && !!body && norm(run.body) === norm(body);

export const REVIEW_CATEGORY_LABEL: Record<string, string> = {
  structure: 'Structure', figure: 'Figure', citation: 'Citation', law: 'Law', fact: 'Fact',
  placeholder: 'Gap to fill', consistency: 'Consistency', other: 'Other',
};

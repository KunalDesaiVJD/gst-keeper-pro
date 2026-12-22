// The Appeal workspace of a case (the firm's request of 25 October 2026): the
// case's appeals (notice_case_appeals, migration 20261025180000), each keyed
// by the order it is against, and for each its three documents (statement of
// facts, grounds of appeal, detailed written submission) kept in versions
// (notice_appeal_drafts). The notice assistant drafts or improves a document
// in the Edge Function notice-appeal-ai and keeps its answer as a new
// version; staff edit, save and mark a version final. Nothing is filed by the
// app. Read §33 of docs/NOTICES_LITIGATION_POSITIONS.md first.
import { currentSessionToken } from '@/lib/changeLogHeaders';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { ASSIST_REFUSALS } from '@/lib/noticeAi';
import { addMonths, appealDocState, appealPhase, condonationMonths, type AppealPhase } from '../../supabase/functions/_shared/appealStage.ts';

export { appealDocState, appealPhase, condonationMonths, type AppealPhase };

export type AppealDocType = 'facts' | 'grounds' | 'submission';
export type AppealDraft = Database['public']['Tables']['notice_appeal_drafts']['Row'];
export type AppealRun = Database['public']['Tables']['notice_appeal_ai_runs']['Row'];

export const APPEAL_DOCS: { key: AppealDocType; label: string; hint: string }[] = [
  { key: 'facts', label: 'Statement of facts', hint: 'The facts in the order they happened, filed with APL 01.' },
  { key: 'grounds', label: 'Grounds of appeal', hint: 'Each ground on which the order is challenged, with the relief sought, filed with APL 01.' },
  { key: 'submission', label: 'Written submission', hint: 'The detailed argument for the hearing: each ground with its facts, evidence and law.' },
];
export const appealDocLabel = (k: string) => APPEAL_DOCS.find((d) => d.key === k)?.label ?? k;

export interface AppealDraftHead { version: number; status: 'draft' | 'final'; source: 'ai' | 'staff'; at: string; by: string | null }
export interface CaseAppeal {
  appeal_key: string;
  status: 'filed' | 'to_file';
  arn?: string;
  filed_on?: string;
  portal_status?: string;
  order_ref?: string;
  order_date?: string;
  order_comm_date?: string;
  order_form?: string;
  order_notice_id?: string;
  last_day?: string;
  /** 'tribunal' against an APL-04 (20261026120000), else 'appellate authority'. */
  forum?: string;
  /** The months of delay the forum may condone (1 under s.107(4), 3 under s.112(6)). */
  condonation_months?: number;
  /** Days a filed appeal has been pending (20261026120000, P5). */
  pending_days?: number;
  disputed_tax?: number;
  disputed_total?: number;
  predeposit?: number;
  predeposit_pct?: number;
  second_appeal?: boolean;
  issues?: string[];
  demand?: number;
  /** 'refund' for an appeal against a refund order (RFD-06, RFD-07), with what the order rejected (20261028100000). */
  subject?: 'refund';
  refund_claimed?: number;
  refund_rejected?: number;
  drafts?: Partial<Record<AppealDocType, AppealDraftHead>>;
}

/**
 * Where the Appeal view of a case is: on the case page, or on the refund page
 * for a refund (a refund is not a case, 27 October 2026), with one appeal
 * picked when the case has more than one.
 */
export function appealViewHref(caseOrRefundHref: string, appealKey?: string | null): string {
  const q = new URLSearchParams({ side: 'appeal' });
  if (appealKey) q.set('appeal', appealKey);
  return `${caseOrRefundHref}${caseOrRefundHref.includes('?') ? '&' : '?'}${q.toString()}`;
}

/** The appeal a paper of an appeal's own portal case (its APL-01, APL-02, hearing notices) belongs to. */
export function appealOfPaper(appeals: CaseAppeal[] | undefined, ownKey: string | null | undefined): CaseAppeal | undefined {
  const k = (ownKey ?? '').trim().toUpperCase();
  return k ? (appeals ?? []).find((a) => (a.arn ?? '').toUpperCase() === k) : undefined;
}

export const caseAppealsKey = (clientId: string, caseKey: string) => ['notice-case-appeals', clientId, caseKey] as const;
export function useCaseAppeals(clientId: string, caseKey: string | null | undefined) {
  return useQuery({
    queryKey: caseAppealsKey(clientId, caseKey ?? ''),
    enabled: !!clientId && !!caseKey,
    staleTime: 60_000,
    queryFn: async (): Promise<CaseAppeal[]> => {
      const { data, error } = await supabase.rpc('notice_case_appeals', { p_client_id: clientId, p_case_key: caseKey as string });
      if (error) throw error;
      return (Array.isArray(data) ? data : []) as unknown as CaseAppeal[];
    },
  });
}

/**
 * Which appeals the Appeal view offers: every appeal filed, and an order not
 * yet appealed while it can still be (three months and the delay the forum
 * may condone, s.107(4) or s.112(6)) or once a draft for it exists.
 */
export function appealsShown(all: CaseAppeal[] | undefined, today = new Date().toISOString().slice(0, 10)): CaseAppeal[] {
  return (all ?? []).filter((a) => a.status === 'filed'
    || Object.keys(a.drafts ?? {}).length > 0
    || (a.last_day ? addMonths(a.last_day, condonationMonths(a)) >= today : false));
}

/**
 * A Tribunal appeal, recorded by hand: GSTAT appeals are filed on the
 * Tribunal's own portal, which the extension does not read (L10 of the law
 * audit, 20261026120000). Recording it counts the appeal as filed on the
 * timeline and meets the order's appeal clock.
 */
export async function saveTribunalAppeal(v: {
  clientId: string; orderRef: string; filedOn: string; arn?: string | null; predeposit?: number | null;
  status?: 'filed' | 'withdrawn' | 'decided'; note?: string | null; actor?: string | null;
}): Promise<void> {
  const { data, error } = await supabase.rpc('notice_tribunal_appeal_save', {
    p_client_id: v.clientId, p_order_ref: v.orderRef, p_arn: v.arn ?? null, p_filed_on: v.filedOn,
    p_predeposit: v.predeposit ?? null, p_status: v.status ?? 'filed', p_note: v.note ?? null, p_actor: v.actor ?? null,
  });
  if (error) throw error;
  const res = data as { error?: string } | null;
  if (res?.error) throw new Error(res.error);
}

export const appealDraftsKey = (clientId: string, appealKey: string) => ['notice-appeal-drafts', clientId, appealKey] as const;
export async function loadAppealDrafts(clientId: string, appealKey: string): Promise<AppealDraft[]> {
  const { data, error } = await supabase.from('notice_appeal_drafts')
    .select('id, client_id, case_key, appeal_key, doc_type, version, body, status, source, run_id, author_name, created_at')
    .eq('client_id', clientId).eq('appeal_key', appealKey)
    .order('version', { ascending: false }).limit(150);
  if (error) throw error;
  return (data ?? []) as AppealDraft[];
}

export const appealRunsKey = (clientId: string, appealKey: string) => ['notice-appeal-runs', clientId, appealKey] as const;
export function useAppealRuns(clientId: string, appealKey: string) {
  return useQuery({
    queryKey: appealRunsKey(clientId, appealKey),
    enabled: !!clientId && !!appealKey,
    queryFn: async (): Promise<AppealRun[]> => {
      const { data, error } = await supabase.from('notice_appeal_ai_runs').select('*')
        .eq('client_id', clientId).eq('appeal_key', appealKey).order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return data ?? [];
    },
    // While the assistant is drafting, look again every few seconds.
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => r.status === 'running') ? 5_000 : false),
  });
}

const APPEAL_REFUSALS: Record<string, string> = {
  ...ASSIST_REFUSALS,
  busy: 'The assistant is already drafting this document; its answer comes in a minute or two.',
  not_found: 'This appeal is no longer on record for the case.',
  no_text: 'There is no text to improve yet: draft it first, or type it and save.',
  gone: 'This appeal is no longer on record.',
  doc_closed: 'This document is no longer drafted at this stage of the appeal.',
};
export const appealRefusal = (code: string | null | undefined) => (code ? APPEAL_REFUSALS[code] ?? `The assistant could not start (${code}).` : null);

/** Ask the assistant to draft (or improve) one document; it answers in the background. */
export async function startAppealDraft(v: {
  clientId: string; caseKey: string; appealKey: string; docType: AppealDocType; mode: 'draft' | 'improve';
  text?: string | null; instructions?: string | null; actor: string | null;
}): Promise<{ runId: string | null; error: string | null }> {
  const { data, error } = await supabase.functions.invoke('notice-appeal-ai', {
    body: {
      client_id: v.clientId, case_key: v.caseKey, appeal_key: v.appealKey, doc_type: v.docType, mode: v.mode,
      text: v.text ?? null, instructions: v.instructions ?? null, actor: v.actor, sessionToken: currentSessionToken(),
    },
  });
  if (error) return { runId: null, error: 'The notice-appeal-ai Edge Function could not be reached. Try again in a minute.' };
  const d = (data ?? {}) as { run_id?: string; error?: string; id?: string; status?: string };
  if (d.error) return { runId: null, error: appealRefusal(d.error) };
  return { runId: d.run_id ?? d.id ?? null, error: d.status === 'failed' ? 'The assistant could not draft this time.' : null };
}

/** Save the text as a new version; refused when someone saved a newer one meanwhile. */
export async function saveAppealDraft(v: {
  clientId: string; caseKey: string; appealKey: string; docType: AppealDocType; body: string; status: 'draft' | 'final';
  expectVersion: number; actor: string | null;
}): Promise<{ version: number | null; error: string | null }> {
  const { data, error } = await supabase.rpc('notice_appeal_draft_save', {
    p_client_id: v.clientId, p_case_key: v.caseKey, p_appeal_key: v.appealKey, p_doc_type: v.docType, p_body: v.body,
    p_status: v.status, p_expect_version: v.expectVersion, p_actor: v.actor,
  });
  if (error) return { version: null, error: error.message };
  const d = (data ?? {}) as { version?: number; error?: string };
  if (d.error === 'stale') return { version: d.version ?? null, error: `Someone saved version ${d.version} meanwhile. Your text is kept; choose between the two before saving.` };
  if (d.error === 'empty') return { version: null, error: 'There is nothing to save.' };
  if (d.error) return { version: null, error: `The draft was not saved (${d.error}).` };
  return { version: d.version ?? null, error: null };
}

/** The second pass over a draft (notice-appeal-ai 1.5.0, migration 20261216120000; §43 of the positions). */
export interface AppealReview {
  verdict: 'ready_for_partner' | 'needs_work' | 'not_reviewed';
  structure: { item: string; present: boolean; note: string }[];
  figures: { figure: string; traced: boolean; source: string }[];
  citations: { citation: string; in_library: boolean }[];
  placeholders: string[];
  issues: string[];
  citation_marks: number;
  error?: string;
}

/** The review kept on a run, or null before one is kept (or on a database without the column). */
export function runReview(run: AppealRun | null | undefined): AppealReview | null {
  const r = (run as unknown as { review?: unknown } | null | undefined)?.review;
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const list = <T>(v: unknown, ok: (x: Record<string, unknown>) => T | null): T[] =>
    (Array.isArray(v) ? v : []).map((x) => (x && typeof x === 'object' ? ok(x as Record<string, unknown>) : null)).filter((x): x is T => x !== null);
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);
  return {
    verdict: o.verdict === 'ready_for_partner' || o.verdict === 'needs_work' ? o.verdict : 'not_reviewed',
    structure: list(o.structure, (x) => (typeof x.item === 'string' ? { item: x.item, present: x.present === true, note: typeof x.note === 'string' ? x.note : '' } : null)),
    figures: list(o.figures, (x) => (typeof x.figure === 'string' ? { figure: x.figure, traced: x.traced === true, source: typeof x.source === 'string' ? x.source : '' } : null)),
    citations: list(o.citations, (x) => (typeof x.citation === 'string' ? { citation: x.citation, in_library: x.in_library === true } : null)),
    placeholders: strs(o.placeholders),
    issues: strs(o.issues),
    citation_marks: Number(o.citation_marks) || 0,
    error: typeof o.error === 'string' ? o.error : undefined,
  };
}

/** What the assistant's answer said besides the text: questions for the client, cautions, precedents used. */
export function runNotes(run: AppealRun | null | undefined): {
  questions: string[]; cautions: string[]; precedents: { id: string; title: string; kind: string; same_client: boolean }[];
  needed: string[]; limitation: string[]; firmPrecedents: { title: string; source: string; same_client: boolean }[];
} {
  const o = (run?.output && typeof run.output === 'object' ? run.output : {}) as Record<string, unknown>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);
  const used = new Set<string>(strs(o.precedents_used));
  for (const s of Array.isArray(o.sections) ? o.sections : []) for (const id of strs((s as Record<string, unknown>)?.precedents_used)) used.add(id);
  const given = (Array.isArray(run?.precedents) ? run?.precedents : []) as Record<string, unknown>[];
  const computed = (o.computed && typeof o.computed === 'object' ? o.computed : {}) as Record<string, unknown>;
  const firm = (Array.isArray(o.firm_precedents) ? o.firm_precedents : []) as Record<string, unknown>[];
  return {
    needed: strs(o.information_needed),
    limitation: strs(computed.lines),
    firmPrecedents: firm.map((p) => ({ title: String(p.title ?? ''), source: String(p.source ?? ''), same_client: p.same_client === true })),
    questions: strs(o.client_questions),
    cautions: strs(o.cautions),
    precedents: given.filter((p) => used.has(String(p.id))).map((p) => ({
      id: String(p.id), title: String(p.title ?? ''), kind: String(p.kind ?? ''), same_client: p.same_client === true,
    })),
  };
}

/**
 * The document as a Word file (.docx) on the firm's letterhead (docxKit), one
 * paragraph per line block, with "Page x of y" in the footer. A short block
 * with no closing stop reads as a heading; the rest are numbered paragraphs.
 */
export async function downloadAppealDocx(fileName: string, title: string, body: string): Promise<void> {
  const { docxKit, saveBlob } = await import('@/lib/docxKit');
  const k = await docxKit({ font: 'Times New Roman', size: 12 });
  const blocks = body.replace(/\r\n/g, '\n').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const rest = blocks[0] === title ? blocks.slice(1) : blocks;
  let list = 1;
  const children = [
    ...k.letterhead(),
    ...k.title(title),
    ...rest.map((b) => {
      const heading = b.length <= 120 && !/[.:;]$/.test(b) && !b.includes('\n');
      if (heading) { list += 1; return k.heading(b, 2); }
      // A block the draft numbered itself keeps its own number.
      return /^\(?\d{1,3}[.)]\s/.test(b) ? k.para(b, { justify: true }) : k.numbered(b, list);
    }),
  ];
  const blob = await k.build({ title, footer: title, children });
  saveBlob(blob, fileName.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.docx');
}

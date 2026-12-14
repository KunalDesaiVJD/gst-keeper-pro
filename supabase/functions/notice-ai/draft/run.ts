// Assist mode draft_full (§16, §17 of docs/REPLY_FACTORY_POSITIONS.md): the
// whole reply in one click, then a second call that reviews it. Both calls go
// through deps.claude (claude.ts or cli.ts), always the one model at the one
// effort. The law library and the firm's precedents are retrieved by the
// notice's issue codes, section and year; the model may cite only from the
// library, and anything else is marked "[citation to confirm]" in the text.
// The database keeps the run (ai_assist_finish): the sections, the text, the
// issue parts as paragraphs (so Use in draft and learning work as for draft),
// and the review (ai_assist_runs.review).

import { AI_EFFORT, AI_MODEL } from '../../_shared/aiModel.ts';
import { authoritiesForPrompt, checkCitations, loadAuthorities, type Authority } from '../../_shared/lawLibrary.ts';
import { loadPrecedents, precedentsForPrompt, type Precedent } from '../../_shared/firmPrecedents.ts';
import { scrub, type CallUsage } from '../claude.ts';
import type { Deps } from '../runner.ts';
import { computeObjections, fyStart, objectionsForPrompt, sectionOf, type Objection } from './objections.ts';
import { buildSections, coerceFullReply, renderBody, type FullReplyJson } from './render.ts';
import { coerceAiReview, markCitations, mergeReview, reviewUserText, ruleChecks, type Review } from './review.ts';
import { FULL_OUTPUT_SCHEMA, FULL_SYSTEM_PROMPT, REVIEW_OUTPUT_SCHEMA, REVIEW_SYSTEM_PROMPT } from './schema.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const clip = (s: unknown, n: number) => (typeof s === 'string' ? (s.length > n ? `${s.slice(0, n)} […]` : s) : '');

/** Usage of the two calls as one (tokens and calls added, request ids joined). */
export function addUsage(a: CallUsage | null, b: CallUsage | null): CallUsage | null {
  if (!a) return b;
  if (!b) return a;
  return {
    ...a,
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    duration_ms: a.duration_ms + b.duration_ms,
    calls: a.calls + b.calls,
    request_id: [a.request_id, b.request_id].filter(Boolean).join(' ') || null,
    ...(a.tokens_in != null || b.tokens_in != null ? { tokens_in: (a.tokens_in ?? 0) + (b.tokens_in ?? 0), tokens_out: (a.tokens_out ?? 0) + (b.tokens_out ?? 0) } : {}),
  };
}

/** The material blocks draft_full adds to the assistant's context text. */
export function fullContextBlocks(ctx: J, objections: Objection[], library: Authority[], precedents: Precedent[]): string[] {
  const out: string[] = [];
  const f: J = ctx?.reply_facts ?? {};
  const n: J = ctx?.notice ?? {};
  out.push(`Today: ${ctx?.today ?? 'not given'}.`);
  out.push([
    'The noticee and the notice as the firm records them:',
    `- Legal name: ${f.client_name ?? 'not recorded'}; GSTIN ${f.gstin ?? 'not recorded'}; place of business (city): ${f.place ?? 'not recorded'}`,
    `- ${f.form_name ?? n.form_code ?? 'The notice'} reference ${f.notice_ref ?? n.reference_number ?? 'not recorded'} dated ${f.notice_date_long ?? n.issue_date ?? 'not recorded'}; DIN ${n.din || 'not recorded'}`,
    `- Issued by ${f.officer ?? n.issued_by ?? 'the proper officer'} under ${f.section_text ?? 'the section stated in the notice'} for ${f.period_text ?? 'the period stated in the notice'}`,
    `- Demand proposed: ${f.demand_heads_text ?? 'not recorded'}; in all ${f.demand_total_figure ?? 'not recorded'}`,
    `- Reply due ${f.reply_due_long ?? n.due_date ?? 'not recorded'}; hearing ${n.hearing_date ? `${n.hearing_date}${ctx?.today && n.hearing_date < ctx.today ? ' (this date has passed)' : ''}` : 'none fixed'}`,
  ].join('\n'));
  if (n.demand && typeof n.demand === 'object') out.push(`Demand by head as read: ${JSON.stringify(n.demand).slice(0, 3000)}`);
  if (ctx?.limitation) out.push(`Limitation for the year (notice_limitation): ${JSON.stringify(ctx.limitation)}`);
  const kd: J[] = Array.isArray(ctx?.key_dates) ? ctx.key_dates : [];
  if (kd.length) out.push(`Key dates of the case:\n${kd.slice(0, 40).map((d) => `- ${d.date ?? ''} ${d.title ?? d.kind ?? ''}${d.detail ? `: ${clip(d.detail, 300)}` : ''}${d.law ? ` (${d.law})` : ''}`).join('\n')}`);
  const cn: J[] = Array.isArray(ctx?.case_notices) ? ctx.case_notices : [];
  if (cn.length) out.push(`Other papers of the same case: ${cn.map((c) => [c.form_code, c.reference_number, c.issue_date && `dated ${c.issue_date}`, c.din && `DIN ${c.din}`, c.section_of_law && `section ${c.section_of_law}`].filter(Boolean).join(' ')).join('; ')}`);
  if (ctx?.reading?.fields) out.push(`Fields read from the notice: ${clip(JSON.stringify(ctx.reading.fields), 8000)}`);
  if (ctx?.reading?.operative) out.push(`The notice's operative text and tables as read:\n${clip(String(ctx.reading.operative), 30000)}`);
  const pr: J[] = Array.isArray(ctx?.previous_replies) ? ctx.previous_replies : [];
  for (const p of pr) out.push(`An earlier reply of this case (${[p.form_code, p.reference_number, p.status, p.version && `v${p.version}`].filter(Boolean).join(', ')}):\n${clip(p.body, 8000)}`);
  out.push(objectionsForPrompt(objections));
  const lib = authoritiesForPrompt(library);
  out.push(lib ? `Law library (cite only these; anything else is followed by [citation to confirm]):\n${lib}`
    : 'Law library: none supplied. Cite sections and rules of the Acts only; follow any circular, notification or judgment you cite with [citation to confirm].');
  const prec = precedentsForPrompt(precedents);
  if (prec) out.push(`Firm precedents (P1, P2, ...: structure and argument only, never another client's facts):\n${prec}`);
  return out;
}

export interface DraftFullDeps {
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb?: any;
}

/** Retrieval by the notice's issue codes, section and year; never fatal. */
async function retrieve(ctx: J, extra: DraftFullDeps): Promise<{ library: Authority[]; precedents: Precedent[] }> {
  if (!extra.sb) return { library: [], precedents: [] };
  const issues: J[] = Array.isArray(ctx?.issues) ? ctx.issues : [];
  const issueCodes = [...new Set(issues.map((i) => String(i?.issue_code ?? '')).filter(Boolean))];
  const sec = sectionOf(ctx?.notice?.section_of_law);
  const fy = ctx?.notice?.financial_year ?? (fyStart(ctx?.limitation?.fy) ? ctx.limitation.fy : null);
  const text = [ctx?.reading?.summary, ...issues.map((i) => i?.title)].filter(Boolean).join(' ').slice(0, 2000);
  const [library, precedents] = await Promise.all([
    loadAuthorities(extra.sb, { issueCodes, sections: sec ? [sec] : [], fy, text, limit: 30 }).catch(() => [] as Authority[]),
    ctx?.client_id
      ? loadPrecedents(extra.sb, { clientId: String(ctx.client_id), issueCodes, formCode: ctx?.notice?.form_code ?? null, text, limit: 6 }).catch(() => [] as Precedent[])
      : Promise.resolve([] as Precedent[]),
  ]);
  return { library, precedents };
}

export interface DraftFullResult {
  output: Record<string, unknown>;
  usage: CallUsage | null;
  error?: { message: string; reason: string };
}

/**
 * The two calls. contextText is the assistant's own context text (assistUserText)
 * with the draft_full blocks in it; labels map E1, E2 to the examples' ids.
 */
export async function draftFull(deps: Deps, ctx: J, contextText: (blocks: string[]) => { text: string; labels: Map<string, string> },
  extra: DraftFullDeps = {}): Promise<DraftFullResult> {
  const claude = deps.claude!;
  const objections = computeObjections(ctx);
  const { library, precedents } = await retrieve(ctx, extra);
  const blocks = fullContextBlocks(ctx, objections, library, precedents);
  const { text, labels } = contextText(blocks);

  const first = await claude({
    model: AI_MODEL, effort: AI_EFFORT, system: FULL_SYSTEM_PROMPT, content: [{ type: 'text', text }],
    schema: FULL_OUTPUT_SCHEMA, budgets: [48_000, 64_000], what: 'the notice',
  });
  if (!first.ok) return { output: {}, usage: first.usage, error: { message: scrub(first.error), reason: first.reason } };

  const reply: FullReplyJson = coerceFullReply(first.json);
  const sections = buildSections(reply, ctx);
  const raw = renderBody(sections);
  const haystack = [authoritiesForPrompt(library), precedentsForPrompt(precedents), text].join('\n');
  const lib = (() => { try { return checkCitations(raw, library).unknown ?? []; } catch { return []; } })();
  const marked = markCitations(raw, haystack, library.length ? lib : []);
  const body = marked.body;

  const rule = ruleChecks({
    sections, body, ctx, citationsToConfirm: marked.unknown,
    objectionsApplying: objections.filter((o) => o.applies === 'applies').map((o) => o.key),
    extraMaterial: [library.map((a) => a.holding), precedents.map((p) => p.excerpt)],
  });

  // The second call: the review. A failure leaves the checks by rule.
  const second = await claude({
    model: AI_MODEL, effort: AI_EFFORT, system: REVIEW_SYSTEM_PROMPT, content: [{ type: 'text', text: reviewUserText(body, text) }],
    schema: REVIEW_OUTPUT_SCHEMA, budgets: [16_000, 32_000], what: 'the draft reply',
  });
  const review: Review = mergeReview(rule, second.ok ? coerceAiReview(second.json) : null, marked.unknown,
    second.ok ? null : scrub(second.error));

  const ids = (v: string[]) => [...new Set(v.map((x) => labels.get(String(x).trim().toUpperCase())).filter((x): x is string => !!x))];
  const precLabel = (v: string[]) => [...new Set(v.map((x) => {
    const k = Number(String(x).trim().toUpperCase().replace(/^P/, '')) - 1;
    const p = precedents[k];
    return p ? `${p.title}${p.same_client ? '' : ' (another client)'}` : null;
  }).filter((x): x is string => !!x))];

  const output: Record<string, unknown> = {
    answer: '',
    // The issue parts, as draft mode gives them: Use in draft and learning read these.
    paragraphs: reply.issues.map((i) => ({
      issue_seq: i.issue_seq, heading: i.heading, text: i.paragraphs.join('\n\n'), examples_used: ids(i.examples_used),
    })),
    sections,
    body,
    objections_considered: objections,
    client_questions: reply.client_questions,
    cautions: reply.cautions,
    examples_used: ids(reply.examples_used),
    precedents_used: precLabel(reply.precedents_used),
    library: library.map((a) => ({ id: a.id, citation: a.citation })),
    review,
  };
  return { output, usage: addUsage(first.usage, second.usage) };
}

// The review pass (§17 of docs/REPLY_FACTORY_POSITIONS.md): what a person must
// look at before the full reply is filed. Two parts, merged: the checks made
// here by rule (every section there, every rupee figure traced to the material,
// every citation found in the law library, the firm's precedents or the case's
// own papers, every [placeholder], a hearing date that has passed), and a second
// call to the model (same caller, same model and effort) that reads the draft
// against the material. A citation found nowhere is marked in the text itself
// with "[citation to confirm]".

import { REVIEW_CATEGORIES, REVIEW_SEVERITIES } from './schema.ts';
import type { ReplySection } from './render.ts';
import { longDate } from './objections.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

export type ReviewCategory = typeof REVIEW_CATEGORIES[number];
export type ReviewSeverity = typeof REVIEW_SEVERITIES[number];

export interface ReviewItem {
  category: ReviewCategory;
  severity: ReviewSeverity;
  section: string;
  text: string;
  source: 'check' | 'ai';
}

export interface Review {
  checked_at: string;
  summary: string;
  items: ReviewItem[];
  counts: Record<ReviewSeverity, number>;
  citations_to_confirm: string[];
  placeholders: string[];
  untraced_figures: string[];
  /** The model's review could not be had: the checks by rule stand alone. */
  ai_error?: string;
}

export const CONFIRM = '[citation to confirm]';

// ── Figures ────────────────────────────────────────────────────────────────
const toNum = (s: string): number | null => {
  const v = Number(s.replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
};

/** Every number the material holds: JSON numbers, and amounts written in its text. */
export function knownAmounts(material: unknown): Set<number> {
  const out = new Set<number>();
  const add = (v: number) => { if (Number.isFinite(v) && Math.abs(v) >= 1) out.add(Math.round(Math.abs(v))); };
  const walk = (v: unknown) => {
    if (typeof v === 'number') add(v);
    else if (typeof v === 'string') {
      for (const m of v.matchAll(/(?:Rs\.?|INR|₹)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]+)?|[0-9]{4,}(?:\.[0-9]+)?)/g)) {
        const x = toNum(m[1]);
        if (x !== null) add(x);
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(material);
  return out;
}

/** Rupee figures in the draft that are not in the material, nor a sum of the issues' or the heads' amounts. */
export function untracedFigures(body: string, ctx: J, extra: unknown[] = []): string[] {
  const known = knownAmounts([ctx, ...extra]);
  const issues: J[] = Array.isArray(ctx?.issues) ? ctx.issues : [];
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0));
  known.add(sum(issues.map((i) => Number(i?.amount) || 0)));
  known.add(sum(issues.map((i) => Number(i?.explained_amount) || 0)));
  known.add(sum(issues.map((i) => (Number(i?.amount) || 0) - (Number(i?.explained_amount) || 0))));
  const near = (x: number) => known.has(x) || known.has(x - 1) || known.has(x + 1);
  const out: string[] = [];
  for (const m of body.matchAll(/Rs\.?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/g)) {
    const x = toNum(m[1]);
    if (x === null || x < 1) continue;
    if (!near(Math.round(x)) && !out.includes(m[0].trim())) out.push(m[0].trim());
  }
  return out;
}

// ── Citations ──────────────────────────────────────────────────────────────
export interface Citation { text: string; index: number; key: string; kind: 'circular' | 'notification' | 'instruction' | 'case' | 'report' }

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9/]+/g, '');

export function findCitations(body: string): Citation[] {
  const out: Citation[] = [];
  const push = (m: RegExpMatchArray, kind: Citation['kind'], key: string) => {
    const index = (m.index ?? 0) + m[0].length;
    if (!out.some((c) => c.index === index)) out.push({ text: m[0].trim(), index, key, kind });
  };
  for (const m of body.matchAll(/\bCircular\s+No\.?\s*([0-9]+\/[0-9]+\/[0-9]{4})(?:\s*(?:GST|CX|ST))?/gi)) push(m, 'circular', m[1]);
  for (const m of body.matchAll(/\bNotification\s+No\.?\s*([0-9]+\/[0-9]{4})(?:\s*(?:Central|State|Integrated|Union Territory)\s+Tax(?:\s*\(Rate\))?)?/gi)) push(m, 'notification', m[1]);
  for (const m of body.matchAll(/\bInstruction\s+No\.?\s*([0-9]+\/[0-9]{4})(?:\s*GST)?/gi)) push(m, 'instruction', m[1]);
  for (const m of body.matchAll(/\[\d{4}\]\s*\d+\s*taxmann\.com\s*\d+|\(\d{4}\)\s*\d+\s*(?:GSTL|G\.S\.T\.L\.|Centax|STR|ELT|E\.L\.T\.)\s*\d+(?:\s*\([A-Za-z. ]+\))?|\b\d{4}\s*\(\d+\)\s*TMI\s*\d+|\b\d{4}\s+TIOL\s+\d+\s+[A-Z]+(?:\s+[A-Z]+)*/g)) {
    push(m, 'report', flat(m[0]));
  }
  const word = "(?:M\\/s\\.?\\s+)?[A-Z][A-Za-z0-9&.']*(?:\\s+(?:[A-Z][A-Za-z0-9&.'()]*|of|and|&|the)){0,6}";
  for (const m of body.matchAll(new RegExp(`\\b(${word})\\s+(?:v\\.|vs\\.?|versus)\\s+(${word})`, 'g'))) {
    const first = m[1].replace(/^M\/s\.?\s+/i, '').split(/\s+/).filter((w) => w.length >= 3 && !/^(the|and|of|ltd|limited|pvt|private)$/i.test(w));
    if (!first.length) continue;
    push(m, 'case', first.slice(0, 2).join(' ').toLowerCase());
  }
  return out.sort((a, b) => a.index - b.index);
}

/** A citation the library, the precedents or the case's own papers hold. */
export function citationKnown(c: Citation, haystack: string): boolean {
  const h = haystack.toLowerCase();
  if (c.kind === 'case') return c.key.split(' ').every((w) => h.includes(w));
  if (c.kind === 'report') return flat(haystack).includes(c.key);
  return h.replace(/\s+/g, '').includes(c.key.toLowerCase());
}

/** The body with "[citation to confirm]" after every citation not found, and the list of them. */
export function markCitations(body: string, haystack: string, alsoUnknown: string[] = []): { body: string; unknown: string[] } {
  const unknown: string[] = [];
  let out = body;
  const cites = findCitations(body).filter((c) => !citationKnown(c, haystack)
    || alsoUnknown.some((u) => u && (c.text.includes(u) || u.includes(c.text))));
  for (const c of [...cites].reverse()) {
    if (!unknown.includes(c.text)) unknown.unshift(c.text);
    if (out.slice(c.index, c.index + 40).includes(CONFIRM)) continue;
    out = `${out.slice(0, c.index)} ${CONFIRM}${out.slice(c.index)}`;
  }
  for (const u of alsoUnknown) if (u && !unknown.some((x) => x.includes(u) || u.includes(x))) unknown.push(u);
  return { body: out, unknown };
}

// ── Placeholders, structure, dates ─────────────────────────────────────────
export function placeholders(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/\[([^\]\n]{2,200})\]/g)) {
    const p = `[${m[1].trim()}]`;
    if (p === CONFIRM) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

const SECTION_WORDS: Record<string, string> = {
  objections: 'Preliminary objections', facts: 'Statement of facts', issues: 'Submissions on each issue',
  interest_penalty: 'Interest and penalty', hearing: 'Personal hearing', prayer: 'Prayer',
};

export function ruleChecks(input: {
  sections: ReplySection[];
  body: string;
  ctx: J;
  citationsToConfirm: string[];
  objectionsApplying: string[];
  extraMaterial?: unknown[];
}): { items: ReviewItem[]; placeholders: string[]; untraced: string[] } {
  const items: ReviewItem[] = [];
  const add = (category: ReviewCategory, severity: ReviewSeverity, section: string, text: string) =>
    items.push({ category, severity, section, text, source: 'check' });
  const have = new Set(input.sections.filter((s) => s.paragraphs.length).map((s) => s.key));
  for (const [k, words] of Object.entries(SECTION_WORDS)) {
    if (have.has(k as ReplySection['key'])) continue;
    if (k === 'objections') {
      if (input.objectionsApplying.length) add('structure', 'warning', words, `No preliminary objection was written, though the data supports: ${input.objectionsApplying.join(', ')}.`);
      else add('structure', 'info', words, 'No preliminary objection: none is supported by the data on record. Check the notice for one.');
    } else {
      add('structure', 'blocker', words, `The ${words.toLowerCase()} part is missing. Add it before filing.`);
    }
  }
  const issues: J[] = Array.isArray(input.ctx?.issues) ? input.ctx.issues : [];
  const issueText = input.sections.find((s) => s.key === 'issues')?.paragraphs.join('\n') ?? '';
  for (const i of issues) {
    const seq = Number(i?.seq);
    if (Number.isFinite(seq) && seq > 0 && !new RegExp(`^Issue ${seq}:`, 'm').test(issueText)) {
      add('structure', 'blocker', 'Submissions on each issue', `Issue ${seq} (${String(i?.title ?? '').slice(0, 120)}) has no rebuttal.`);
    }
  }
  const ph = placeholders(input.body);
  if (ph.length) add('placeholder', 'blocker', 'Whole reply', `${ph.length} gap${ph.length === 1 ? '' : 's'} left to fill: ${ph.slice(0, 12).join('; ')}${ph.length > 12 ? '; and more' : ''}.`);
  for (const c of input.citationsToConfirm) add('citation', 'warning', 'Whole reply', `${c}: not in the law library, the firm's precedents or the case's papers. Confirm it (and that it covers the period) or take it out.`);
  const untraced = untracedFigures(input.body, input.ctx, input.extraMaterial);
  for (const f of untraced) add('figure', 'warning', 'Whole reply', `${f} is not a figure of the notice, its issues or an annexure (nor a sum of them). Trace it or correct it.`);
  const hearing = typeof input.ctx?.notice?.hearing_date === 'string' ? input.ctx.notice.hearing_date.slice(0, 10) : null;
  const today = typeof input.ctx?.today === 'string' ? input.ctx.today.slice(0, 10) : null;
  if (hearing && today && hearing < today && input.body.includes(longDate(hearing))) {
    add('fact', 'blocker', 'Personal hearing', `The hearing of ${longDate(hearing)} has passed: the reply must not present it as upcoming.`);
  }
  if (!String(input.ctx?.notice?.din ?? '').trim()) add('fact', 'info', 'Reference', 'No DIN is recorded for the notice: type it in the reference, or state that the notice quotes none.');
  return { items, placeholders: ph, untraced };
}

/** The model's review, held to its shape. */
export function coerceAiReview(json: unknown): { summary: string; items: ReviewItem[] } {
  const o: J = json && typeof json === 'object' ? json : {};
  const cats = new Set<string>(REVIEW_CATEGORIES);
  const sevs = new Set<string>(REVIEW_SEVERITIES);
  return {
    summary: typeof o.summary === 'string' ? o.summary.trim().slice(0, 600) : '',
    items: (Array.isArray(o.items) ? o.items : []).map((i: J) => ({
      category: (cats.has(i?.category) ? i.category : 'other') as ReviewCategory,
      severity: (sevs.has(i?.severity) ? i.severity : 'warning') as ReviewSeverity,
      section: typeof i?.section === 'string' ? i.section.trim().slice(0, 120) : '',
      text: typeof i?.text === 'string' ? i.text.trim().slice(0, 800) : '',
      source: 'ai' as const,
    })).filter((i: ReviewItem) => i.text).slice(0, 60),
  };
}

const ORDER: Record<ReviewSeverity, number> = { blocker: 0, warning: 1, info: 2 };

export function mergeReview(rule: ReturnType<typeof ruleChecks>, ai: { summary: string; items: ReviewItem[] } | null,
  citations: string[], aiError: string | null, now = new Date()): Review {
  const seen = new Set<string>();
  const items = [...rule.items, ...(ai?.items ?? [])].filter((i) => {
    const k = `${i.category}|${i.text.toLowerCase().replace(/\s+/g, ' ')}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const counts = { blocker: 0, warning: 0, info: 0 } as Record<ReviewSeverity, number>;
  for (const i of items) counts[i.severity] += 1;
  const summary = ai?.summary || (counts.blocker
    ? `${counts.blocker} point${counts.blocker === 1 ? '' : 's'} to fix before filing.`
    : counts.warning ? `No blocker; ${counts.warning} point${counts.warning === 1 ? '' : 's'} to look at.` : 'Nothing found to fix; a partner still reads every word.');
  return {
    checked_at: now.toISOString(), summary, items, counts,
    citations_to_confirm: citations, placeholders: rule.placeholders, untraced_figures: rule.untraced,
    ...(aiError ? { ai_error: aiError } : {}),
  };
}

/** The review call's material: the draft, then what it is checked against. */
export function reviewUserText(body: string, materialText: string): string {
  return `The draft reply to check:\n<<<DRAFT\n${body}\nDRAFT>>>\n\nThe material the draft must rest on:\n${materialText}\n\nList what must be looked at before filing.`;
}

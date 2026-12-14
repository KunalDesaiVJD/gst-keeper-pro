// The placeholders of an appeal draft (Phase 5, 16 December 2026; §43 of
// docs/NOTICES_LITIGATION_POSITIONS.md). A draft writes what it does not know
// in square brackets, e.g. [date of personal hearing]. "Improve" takes the
// list from the current text, fills each one the record answers (the order's
// date and reference, the GSTIN, the ARN, …) and hands the rest to the model
// to resolve from the material or to list as information needed from the
// client. Whatever is still in brackets after the answer is listed too, so no
// gap reaches a partner unnamed.

// deno-lint-ignore no-explicit-any
type J = any;

/** The marker for an authority the library does not hold: not a fact to ask the client. */
export const CITATION_MARK = /^citation to confirm$/i;

/** The bracketed gaps of a text, once each, in order. Not a citation year ("[2019]"), a footnote ("[1]") or a citation mark. */
export function extractPlaceholders(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const seen = new Map<string, string>();
  for (const m of text.matchAll(/\[([^[\]\n]{2,160})\]/g)) {
    const inner = m[1].trim();
    if (!inner || /^\d{1,4}$/.test(inner) || /^\d{4}\s*\(\d+\)$/.test(inner) || CITATION_MARK.test(inner)) continue;
    if (!/[a-z]/i.test(inner)) continue;
    const k = inner.toLowerCase().replace(/\s+/g, ' ');
    if (!seen.has(k)) seen.set(k, `[${inner}]`);
  }
  return [...seen.values()];
}

/** How many "[citation to confirm]" marks a text carries. */
export const citationMarks = (text: unknown) => (typeof text === 'string' ? [...text.matchAll(/\[citation to confirm\]/gi)].length : 0);

const words = (iso: unknown) => {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]} ${y}`;
};
const rs = (n: unknown) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? `Rs. ${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : null;
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** What the record itself answers, by the words a placeholder uses. */
function recordRules(ctx: J): { test: RegExp; value: string | null }[] {
  const a = ctx?.appeal ?? {}, o = ctx?.order ?? {}, c = ctx?.case ?? {};
  const scn = (Array.isArray(ctx?.notices) ? ctx.notices : [])
    .filter((n: J) => String(n?.form_code ?? '').toUpperCase().replace(/[\s-]/g, '') === 'DRC01' && n?.issue_date)
    .sort((x: J, y: J) => String(x.issue_date).localeCompare(String(y.issue_date)))[0];
  return [
    { test: /\b(date of (the )?(communication|service)|communicat\w* (date|on))\b/i, value: words(a.order_comm_date) },
    { test: /\b(date of (the )?(show cause notice|scn|drc 01\b)|(scn|show cause notice|drc 01) date)\b/i, value: words(scn?.issue_date) },
    { test: /\b(reference|number|no\.?) of (the )?(show cause notice|scn|drc 01\b)|(scn|drc 01) (reference|number|no)\b/i, value: str(scn?.reference_number) },
    { test: /\b(date of (the )?(impugned )?order|order date|dated order)\b/i, value: words(a.order_date ?? o.issue_date) },
    { test: /\b((reference|number|no\.?) of (the )?(impugned )?order|order (reference|number|no))\b/i, value: str(a.order_ref ?? o.reference) },
    { test: /\bgstin\b/i, value: str(c.gstin) },
    { test: /\b(name of (the )?appellant|appellant'?s name|legal name)\b/i, value: str(c.client) },
    { test: /\b(arn|appeal (reference|number))\b/i, value: str(a.arn) },
    { test: /\b(date of filing|filed on|date of (the )?appeal)\b/i, value: words(a.filed_on) },
    { test: /\bpre ?deposit\b/i, value: rs(a.predeposit) },
    { test: /\b(tax|amount) in dispute\b/i, value: rs(a.disputed_tax ?? a.disputed_total) },
    { test: /\b(adjudicating authority|issued by|proper officer|designation of (the )?officer)\b/i, value: str(o.issued_by) },
    { test: /\b(financial year|period)\b/i, value: str(o.financial_year) ?? str(c.financial_years) },
    { test: /\bsection of (the )?order|section invoked\b/i, value: str(o.section_of_law) },
  ];
}

export interface PlaceholderPlan {
  placeholder: string;
  /** Filled from the record; null when the model must resolve it or ask. */
  value: string | null;
}

/** Each placeholder with the value the record gives, else null. */
export function resolveFromRecord(placeholders: string[], ctx: J): PlaceholderPlan[] {
  const rules = recordRules(ctx);
  return placeholders.map((p) => {
    const inner = p.replace(/^\[|\]$/g, '');
    const hit = rules.find((r) => r.test.test(inner) && r.value);
    return { placeholder: p, value: hit?.value ?? null };
  });
}

/** The plan as the model reads it in improve mode. */
export function placeholderBrief(plan: PlaceholderPlan[]): string {
  if (!plan.length) return '';
  const known = plan.filter((p) => p.value), open = plan.filter((p) => !p.value);
  const out = [`The current text has ${plan.length} placeholder${plan.length === 1 ? '' : 's'}. Resolve every one: put the value in the text, or keep the placeholder and list it in information_needed as a question for the client. Report each in placeholders (status resolved or needed).`];
  if (known.length) out.push(`Answered by the record (use these values):\n${known.map((p) => `- ${p.placeholder} = ${p.value}`).join('\n')}`);
  if (open.length) out.push(`To resolve from the material, else ask the client:\n${open.map((p) => `- ${p.placeholder}`).join('\n')}`);
  return out.join('\n');
}

export interface PlaceholderOutcome { placeholder: string; status: 'resolved' | 'needed'; value: string }

/**
 * After the answer: every placeholder of the input and of the answer, resolved
 * (gone from the text) or needed (still in it, or the model said so), and the
 * information needed from the client, each gap once.
 */
export function reconcilePlaceholders(before: string[], answerText: string, modelSaid: J[], modelNeeds: string[]): { placeholders: PlaceholderOutcome[]; information_needed: string[] } {
  const left = new Set(extractPlaceholders(answerText).map((p) => p.toLowerCase()));
  const said = new Map<string, J>();
  for (const s of Array.isArray(modelSaid) ? modelSaid : []) {
    const k = typeof s?.placeholder === 'string' ? s.placeholder.trim().toLowerCase() : '';
    if (k) said.set(k.startsWith('[') ? k : `[${k}]`, s);
  }
  const all = [...new Map([...before, ...extractPlaceholders(answerText)].map((p) => [p.toLowerCase(), p])).values()];
  const placeholders: PlaceholderOutcome[] = all.map((p) => {
    const k = p.toLowerCase();
    const m = said.get(k);
    const needed = left.has(k) || m?.status === 'needed';
    return { placeholder: p, status: needed ? 'needed' : 'resolved', value: needed ? '' : (typeof m?.value === 'string' ? m.value.trim().slice(0, 300) : '') };
  });
  const needs = new Map<string, string>();
  for (const n of modelNeeds ?? []) if (typeof n === 'string' && n.trim()) needs.set(n.trim().toLowerCase(), n.trim());
  for (const p of placeholders) {
    if (p.status !== 'needed') continue;
    const inner = p.placeholder.replace(/^\[|\]$/g, '');
    const keyWords = inner.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !['from', 'with', 'that', 'this', 'the'].includes(w));
    const asked = [...needs.keys()].some((k) => k.includes(inner.toLowerCase()) || (keyWords.length > 0 && keyWords.every((w) => k.includes(w))));
    if (!asked) needs.set(inner.toLowerCase(), `${inner.charAt(0).toUpperCase()}${inner.slice(1)} (information needed from the client)`);
  }
  return { placeholders, information_needed: [...needs.values()].slice(0, 40) };
}

// The GST law library (docs/GST_LAW_LIBRARY.md), shared by notice-ai and
// notice-appeal-ai.
//
//   loadAuthorities      the ranked authorities for a notice or appeal, read
//                        through public.gst_law_lookup (issue codes, sections,
//                        year, words); never throws, [] on any failure.
//   authoritiesForPrompt the compact numbered list (A1, A2, ...) the prompt
//                        carries: citation, date, court, holding, the quoted
//                        paragraph, and whether a partner signed it off.
//   checkCitations       the citation gate: every circular, notification,
//                        instruction, section, rule and "X v. Y" case named in
//                        a draft that the given list does not hold.
//
// Pure apart from loadAuthorities' one RPC; tests in _shared/test/lawLibrary.test.ts.

export interface Authority {
  id: string;
  kind: 'section' | 'rule' | 'circular' | 'notification' | 'judgment' | 'instruction';
  citation: string;
  title: string;
  date: string | null;
  court: string | null;
  holding: string;
  paragraph_text: string | null;
  issue_codes: string[];
  sections: string[];
  fy_from: string | null;
  fy_to: string | null;
  verified: boolean;
  status: 'in_force' | 'superseded' | 'stayed' | 'overruled';
}

const KINDS = new Set(['section', 'rule', 'circular', 'notification', 'judgment', 'instruction']);
const STATUSES = new Set(['in_force', 'superseded', 'stayed', 'overruled']);

/** '2019-20', '2019-2020', 'FY 2019-20', '2019' → '2019-20'; anything else → null. */
export function normaliseFy(fy: string | null | undefined): string | null {
  const m = String(fy ?? '').match(/(20\d{2})\s*[-–/]?\s*(\d{2,4})?/);
  if (!m) return null;
  const y = Number(m[1]);
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? '')).filter(Boolean) : []);

// deno-lint-ignore no-explicit-any
function toAuthority(r: any): Authority | null {
  if (!r || typeof r !== 'object' || !r.citation || !KINDS.has(r.kind)) return null;
  return {
    id: String(r.id ?? ''),
    kind: r.kind,
    citation: String(r.citation),
    title: String(r.title ?? ''),
    date: r.date ? String(r.date) : null,
    court: r.court ? String(r.court) : null,
    holding: String(r.holding ?? ''),
    paragraph_text: r.paragraph_text ? String(r.paragraph_text) : null,
    issue_codes: strArr(r.issue_codes),
    sections: strArr(r.sections),
    fy_from: r.fy_from ? String(r.fy_from) : null,
    fy_to: r.fy_to ? String(r.fy_to) : null,
    verified: r.verified === true,
    status: STATUSES.has(r.status) ? r.status : 'in_force',
  };
}

/** The library's authorities for these issues, sections and year, best first. Never throws. */
export async function loadAuthorities(
  // deno-lint-ignore no-explicit-any
  sb: any,
  q: { issueCodes?: string[]; sections?: string[]; fy?: string | null; text?: string; limit?: number },
): Promise<Authority[]> {
  try {
    if (!sb || typeof sb.rpc !== 'function') return [];
    const codes = strArr(q?.issueCodes);
    const secs = strArr(q?.sections).map((s) => s.replace(/^\s*(?:section|sec\.?|s\.)\s*/i, '').trim()).filter(Boolean);
    const text = String(q?.text ?? '').trim().slice(0, 4000);
    const limit = Math.max(1, Math.min(100, Math.floor(Number(q?.limit) || 12)));
    const { data, error } = await sb.rpc('gst_law_lookup', {
      p_issue_codes: codes.length ? codes : null,
      p_sections: secs.length ? secs : null,
      p_fy: normaliseFy(q?.fy ?? null),
      p_limit: limit,
      p_text: text || null,
    });
    if (error || !Array.isArray(data)) return [];
    return data.map(toAuthority).filter((a): a is Authority => a !== null);
  } catch {
    return [];
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function fmtDate(d: string | null): string | null {
  if (!d) return null;
  const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return d;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return mon ? `${Number(m[3])} ${mon} ${m[1]}` : d;
}

const STATUS_WORDS: Record<Authority['status'], string> = {
  in_force: '', superseded: 'SUPERSEDED, do not rely on it as current law', stayed: 'STAYED by a court', overruled: 'OVERRULED, do not rely on it',
};

/**
 * The numbered list for a prompt, one authority a block:
 *   A1. Circular No. 183/15/2022-GST (27 Dec 2022; CBIC) [not yet verified]
 *       Holding: ...
 *       Paragraph: "..."
 */
export function authoritiesForPrompt(list: Authority[]): string {
  if (!Array.isArray(list) || !list.length) return '';
  return list.map((a, k) => {
    const meta = [fmtDate(a.date), a.court].filter(Boolean).join('; ');
    const years = a.fy_from || a.fy_to ? `FY ${a.fy_from ?? 'any'} to ${a.fy_to ?? 'date'}` : '';
    const flags = [a.verified ? 'partner verified' : 'not yet verified', STATUS_WORDS[a.status] ?? '', years].filter(Boolean).join('; ');
    const lines = [`A${k + 1}. ${a.citation}${meta ? ` (${meta})` : ''} [${flags}]`];
    if (a.title) lines.push(`    ${clip(a.title, 200)}`);
    if (a.holding) lines.push(`    Holding: ${clip(a.holding.replace(/\s+/g, ' ').trim(), 900)}`);
    if (a.paragraph_text) lines.push(`    Paragraph: "${clip(a.paragraph_text.replace(/\s+/g, ' ').trim(), 700)}"`);
    return lines.join('\n');
  }).join('\n');
}

// ── The citation gate ───────────────────────────────────────────────────────

/** "183 / 15 / 2022" → "183/15/2022" (leading zeros dropped). */
const numKey = (s: string) => s.split(/\s*[/\\]\s*/).map((p) => p.replace(/^0+(?=\d)/, '').trim()).join('/');

function circularKeys(text: string): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = [];
  const re = /\bcircular\s*(?:no\.?|number|#)?\s*:?\s*(\d{1,4}\s*\/\s*\d{1,3}\s*\/\s*\d{4})(?:\s*[-–—.]?\s*(?:GST|CGST|IGST))?/gi;
  for (const m of text.matchAll(re)) out.push({ key: `circular:${numKey(m[1])}`, raw: m[0].trim() });
  return out;
}

function notificationKeys(text: string): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = [];
  const re = /\bnotification\s*(?:no\.?|number|#)?\s*:?\s*(\d{1,3}\s*\/\s*\d{4})(\s*[-–—.]?\s*(?:central|integrated|union\s+territory|state|ct|it|ut)(?:\s*tax)?(?:\s*\(\s*rate\s*\))?)?/gi;
  for (const m of text.matchAll(re)) {
    const rate = /rate/i.test(m[2] ?? '') ? ':rate' : '';
    out.push({ key: `notification:${numKey(m[1])}${rate}`, raw: m[0].trim() });
  }
  return out;
}

function instructionKeys(text: string): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = [];
  const re = /\binstruction\s*(?:no\.?|number|#)?\s*:?\s*(\d{1,3}\s*\/\s*\d{4}(?:\s*-\s*\d{2})?)/gi;
  for (const m of text.matchAll(re)) out.push({ key: `instruction:${numKey(m[1].replace(/\s*-\s*/, '-'))}`, raw: m[0].trim() });
  return out;
}

/** A provision as "16(2)(c)" (no spaces, lower case); its base "16". */
const provKey = (num: string, subs: string) => `${num}${subs}`.replace(/\s+/g, '').toLowerCase();

function provisionRefs(text: string, word: 'section' | 'rule'): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = [];
  const re = word === 'section'
    ? /\b(?:sections?|sec\.|u\/s\.?|s\.)\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-zA-Z]{1,4}\s*\))*)/g
    : /\brules?\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-zA-Z]{1,4}\s*\))*)/gi;
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('i') ? re.flags : `${re.flags}i`))) {
    out.push({ key: provKey(m[1], m[2] ?? ''), raw: m[0].trim() });
  }
  return out;
}

/** Every provision the list holds, keyed, from citations and the sections arrays. */
function knownProvisions(list: Authority[]): { sections: string[]; rules: string[] } {
  const sections: string[] = [];
  const rules: string[] = [];
  for (const a of list) {
    for (const s of provisionRefs(a.citation, 'section')) sections.push(s.key);
    for (const r of provisionRefs(a.citation, 'rule')) rules.push(r.key);
    for (const raw of a.sections ?? []) {
      const t = String(raw).trim();
      const rule = t.match(/^rule\s*(\d{1,3}[A-Z]?)((?:\s*\([0-9a-zA-Z]{1,4}\))*)/i);
      if (rule) { rules.push(provKey(rule[1], rule[2] ?? '')); continue; }
      const sec = t.replace(/^(?:IGST|CGST|SGST|UTGST)\s+/i, '').match(/^(\d{1,3}[A-Z]?)((?:\s*\([0-9a-zA-Z]{1,4}\))*)/);
      if (sec) sections.push(provKey(sec[1], sec[2] ?? ''));
    }
  }
  return { sections, rules };
}

/** "16(2)(c)" is held by "16(2)(c)", "16(2)" or "16", and holds "16(2)(c)(i)"; "16" is held by any "16(...)". */
const provisionHeld = (want: string, have: string[]) =>
  have.some((h) => h === want || want.startsWith(`${h}(`) || h.startsWith(`${want}(`));

// Words that say nothing about which case it is.
const GENERIC = new Set([
  'm', 's', 'ms', 'mss', 'the', 'of', 'and', 'for', 'in', 'ltd', 'limited', 'pvt', 'private', 'p', 'co', 'company', 'corporation', 'corp',
  'inc', 'llp', 'firm', 'others', 'ors', 'anr', 'another', 'union', 'india', 'uoi', 'state', 'govt', 'government', 'commissioner',
  'assistant', 'deputy', 'joint', 'additional', 'principal', 'chief', 'officer', 'superintendent', 'authority', 'proper', 'tax', 'taxes',
  'cgst', 'sgst', 'gst', 'central', 'goods', 'services', 'service', 'excise', 'customs', 'commercial', 'sales', 'trade', 'revenue',
  'department', 'dept', 'st', 'cce', 'cit', 'cst', 'acst', 'dcst', 'stoo', 'sto', 'data', 'cell', 'nct', 'gnctd', 'delhi', 'gujarat',
  'kerala', 'karnataka', 'tamil', 'nadu', 'maharashtra', 'west', 'bengal', 'pradesh', 'east', 'north', 'south', 'circle', 'ward', 'range',
  'division', 'zone', 'appeals', 'appellate', 'joint', 'pr', 'addl', 'asst', 'dy', 'jt', 'no', 'v', 'vs', 'versus', 'ii', 'iii', 'i',
]);

const tokens = (s: string) => s.toLowerCase().replace(/[’'`]/g, '').replace(/[^a-z0-9&]+/g, ' ').split(' ').filter((t) => t && !GENERIC.has(t) && !/^\d+$/.test(t));

/**
 * "Suncraft Energy Pvt. Ltd. v. Assistant Commissioner", "Arise India Ltd vs CTT",
 * "Union of India versus VKC Footsteps": each party up to eight words.
 */
function caseRefs(text: string): { raw: string; left: string[]; right: string[] }[] {
  const out: { raw: string; left: string[]; right: string[] }[] = [];
  // A party word: capitalised (or M/s, &, a connector inside the name).
  const W = String.raw`(?:M\/[sS]\.?|[A-Z][\w&.'’\-]*|&|of|and|the|for|de)`;
  const re = new RegExp(String.raw`((?:${W}\s+){0,7}${W})\s*,?\s+(?:v\.|vs\.?|versus|v)\s+((?:${W}\s+){0,7}${W})`, 'g');
  for (const m of text.matchAll(re)) {
    // Trim connectors left at the ends ("held in the X v. Y and").
    const clean = (s: string) => s.replace(/^(?:(?:of|and|the|for|de|in)\s+)+/i, '').replace(/(?:\s+(?:of|and|the|for|de|in))+$/i, '').trim();
    const leftRaw = clean(m[1]);
    const rightRaw = clean(m[2]);
    if (!leftRaw || !rightRaw) continue;
    out.push({ raw: `${leftRaw} v. ${rightRaw}`, left: tokens(leftRaw), right: tokens(rightRaw) });
  }
  return out;
}

/**
 * The citation gate. Every circular, notification, instruction, section, rule
 * and case ("X v. Y", "X vs Y") in `text` that matches nothing in `list`, as it
 * is written in the draft, once each. Spacing, dots, hyphens and leading zeros
 * do not matter ("Circular No.183/15/2022-GST" = "circular 183 / 15 / 2022 GST").
 */
export function checkCitations(text: string, list: Authority[]): { unknown: string[] } {
  const body = String(text ?? '');
  const lib = Array.isArray(list) ? list : [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  const flag = (key: string, raw: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    unknown.push(raw.replace(/\s+/g, ' '));
  };

  // Numbered instruments.
  const libText = lib.map((a) => a.citation).join('\n');
  const libKeys = new Set([...circularKeys(libText), ...notificationKeys(libText), ...instructionKeys(libText)].map((k) => k.key));
  for (const c of [...circularKeys(body), ...notificationKeys(body), ...instructionKeys(body)]) {
    if (!libKeys.has(c.key)) flag(c.key, c.raw);
  }

  // Sections and rules (a circular's own "No. 183" is not a section).
  const known = knownProvisions(lib);
  for (const s of provisionRefs(body, 'section')) {
    if (!provisionHeld(s.key, known.sections)) flag(`section:${s.key}`, s.raw);
  }
  for (const r of provisionRefs(body, 'rule')) {
    if (!provisionHeld(r.key, known.rules)) flag(`rule:${r.key}`, r.raw);
  }

  // Cases: known when every telling word of either party is in one judgment's citation or title.
  const judgments = lib.filter((a) => a.kind === 'judgment').map((a) => new Set(tokens(`${a.citation} ${a.title}`)));
  for (const c of caseRefs(body)) {
    if (!c.left.length && !c.right.length) continue; // "State v. Union": nothing to match on
    const hit = judgments.some((j) => (c.left.length > 0 && c.left.every((t) => j.has(t))) || (c.right.length > 0 && c.right.every((t) => j.has(t))));
    if (!hit) flag(`case:${[...c.left, '|', ...c.right].join(' ')}`, c.raw);
  }
  return { unknown };
}

// Putting the assistant's text into a reply draft (audit of 11 December 2026):
// a paragraph for an issue goes into that issue's section of the draft, not
// after the signature; text that is in no identifiable section goes before the
// closing ("In view of the above", "Thanking you", the signature); an improved
// text replaces the text it improves instead of being added a second time.
// Pure: no React, no database.

export interface MergePart {
  /** The issue's seq (notice_issues.seq); 0 or unknown when the part is for no issue. */
  issueSeq: number;
  heading: string;
  text: string;
}

export interface MergeIssue { seq: number; title: string }

export interface MergeOutcome {
  body: string;
  /** Per part, where it went. */
  placed: ('section' | 'before_closing' | 'end' | 'replaced' | 'already')[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** "Issue 1:", "Issue (a):", "Issue a.", "Issue No. 2 -" at the start of a line. */
const ISSUE_HEAD = /^\s*issue\s*(?:no\.?\s*)?\(?([a-z]|\d{1,2})\)?\s*[:.)–—-]/i;

/** The closing of a reply: the prayer, the thanks, the signature. */
const CLOSING = /^\s*(in view of the above|in the light of the above|in light of the above|prayer\b|we therefore (pray|request)|it is therefore (prayed|requested)|thanking you|yours (faithfully|sincerely|truly)|for and on behalf of|authori[sz]ed signatory)/i;

/** The issue a section header names: "1" or "(a)" → its position (1 based). */
function headIndex(token: string): number {
  return /^\d+$/.test(token) ? Number(token) : token.toLowerCase().charCodeAt(0) - 96;
}

interface Section { ordinal: number; start: number; end: number; titleLine: string }

/** The issue sections of a draft: from each "Issue n:" line to the next one or the closing. */
export function issueSections(lines: string[]): { sections: Section[]; closing: number | null } {
  const heads: { ordinal: number; line: number }[] = [];
  lines.forEach((l, i) => {
    const m = l.match(ISSUE_HEAD);
    if (m) heads.push({ ordinal: headIndex(m[1]), line: i });
  });
  const after = heads.length ? heads[heads.length - 1].line + 1 : 0;
  let closing: number | null = null;
  for (let i = after; i < lines.length; i += 1) if (CLOSING.test(lines[i])) { closing = i; break; }
  if (closing === null && !heads.length) {
    // No sections: the last closing line block of the letter.
    for (let i = 0; i < lines.length; i += 1) if (CLOSING.test(lines[i])) { closing = i; break; }
  }
  const sections = heads.map((h, k) => ({
    ordinal: h.ordinal,
    start: h.line,
    end: k + 1 < heads.length ? heads[k + 1].line : closing ?? lines.length,
    titleLine: lines[h.line],
  }));
  return { sections, closing };
}

/** Back over trailing blank lines: the line a section's new paragraph goes before. */
function insertAt(lines: string[], end: number, start: number): number {
  let i = end;
  while (i - 1 > start && !lines[i - 1].trim()) i -= 1;
  return i;
}

/**
 * Places each part into the draft: into its issue's section (by the issue's
 * position among the notice's issues, or by its title on the section's first
 * line), else before the closing, else at the end. A part whose text is
 * already in the draft is left out.
 */
export function mergeIntoDraft(body: string, parts: MergePart[], issues: MergeIssue[]): MergeOutcome {
  let lines = body.replace(/\r\n/g, '\n').split('\n');
  const ordered = [...issues].sort((a, b) => a.seq - b.seq);
  const placed: MergeOutcome['placed'] = [];

  for (const p of parts) {
    const text = p.text.trim();
    if (!text) { placed.push('already'); continue; }
    if (text.length >= 20 && norm(lines.join('\n')).includes(norm(text))) { placed.push('already'); continue; }
    const { sections, closing } = issueSections(lines);
    const ordinal = ordered.findIndex((i) => i.seq === p.issueSeq) + 1;
    const title = ordered.find((i) => i.seq === p.issueSeq)?.title;
    const sec = (ordinal > 0 ? sections.find((s) => s.ordinal === ordinal) : undefined)
      ?? (title ? sections.find((s) => norm(s.titleLine).includes(norm(title).slice(0, 60))) : undefined);
    if (sec) {
      const at = insertAt(lines, sec.end, sec.start);
      lines = [...lines.slice(0, at), '', text, ...lines.slice(at)];
      placed.push('section');
      continue;
    }
    const block = [p.heading.trim(), text].filter(Boolean).join('\n');
    if (closing !== null) {
      const at = insertAt(lines, closing, -1);
      lines = [...lines.slice(0, at), ...(at > 0 && lines[at - 1].trim() ? [''] : []), block, ...(lines[at]?.trim() ? [''] : []), ...lines.slice(at)];
      placed.push('before_closing');
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines = [...lines, ...(lines.length ? [''] : []), block];
      placed.push('end');
    }
  }
  return { body: lines.join('\n'), placed };
}

/** Escapes a text for a RegExp. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Improve mode: the improved text takes the place of the text it improves.
 * The target is found exactly, else with any run of white space matching any
 * other. Null when the draft does not hold the target.
 */
export function replaceInDraft(body: string, target: string, replacement: string): string | null {
  const t = target.trim();
  if (!t) return null;
  const at = body.indexOf(t);
  if (at >= 0) return body.slice(0, at) + replacement.trim() + body.slice(at + t.length);
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 3) return null;
  const re = new RegExp(words.map(esc).join('\\s+'));
  const m = body.match(re);
  if (!m || m.index === undefined) return null;
  return body.slice(0, m.index) + replacement.trim() + body.slice(m.index + m[0].length);
}

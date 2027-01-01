// The filed GSTR-9C as the portal's PDF gives it (docs/GSTR9_9C_WORKINGS.md §90). The portal has no figures of a
// filed 9C to pull, only this PDF, so its text is read in the browser: no AI, nothing worked out. Table 5 and Table 12
// count as read only when the form's own sum, with the signs the PDF itself prints in row P, comes to its own total.
// Layout checked on two real PDFs (FY 2024-25 filed, FY 2025-26). Pure.

export type C9TableNo = '5' | '7' | '9' | '11' | '12' | '14' | '16' | 'V';
export interface C9Row { table: C9TableNo; code: string; label: string; /** Figures left to right as printed; empty = nothing printed. */ v: number[] }
export interface C9Reason { table: string; text: string }
export interface C9Reading {
  financialYear: string | null;
  gstin: string | null;
  arn: string | null;
  arnDate: string | null;
  /** The portal marks a copy not yet filed DRAFT on every page. */
  draft: boolean;
  rows: C9Row[];
  reasons: C9Reason[];
  /** The table's own total agrees with its rows. */
  proven5: boolean;
  proven12: boolean;
  /** Why this cannot be used at all (null = it can). */
  refused: string | null;
}

const MONEY = /^\(?-?[\d,]+(?:\.\d+)?\)?$/;
const num = (s: string): number => { const x = Number(s.replace(/[(),]/g, '')); return Number.isFinite(x) ? (s.startsWith('(') ? -x : x) : 0; };
const HEAD: Array<[RegExp, string]> = [
  [/^5\t.*Gross Turnover/i, '5'], [/^6\t.*Reasons/i, '6'], [/^7\t.*Taxable Turnover/i, '7'], [/^8\t.*Reasons/i, '8'],
  [/^9\t.*rate wise/i, '9'], [/^10\t.*Reasons/i, '10'], [/^11\t.*payable but not paid/i, '11'], [/^12\t.*Input Tax Credit/i, '12'],
  [/^13\t.*Reasons/i, '13'], [/^14\t.*ITC declared/i, '14'], [/^15\t.*Reasons/i, '15'], [/^16\t.*Tax payable/i, '16'], [/^Pt\.?\s*V\t/i, 'V'],
];
const REASONS = new Set(['6', '8', '10', '13', '15']);
const CODE = /^(?:[A-Z]|[A-Z]-?\d{1,2})$/;
/** Lines that are furniture of the page. */
const SKIP = /^(DRAFT|FINAL|Sr\.?\s?No|Sr\.|No\.\t|Central tax\t|\(Amount in|Pt\.)/i;

const t5Code = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'];
const DEFAULT_SUM = 'A+B+C+D-E+F-G-H-I+J-K-L+M+N+O';

/** `pages`: each page's lines, left to right, a tab between columns (papers/readPaper.ts, pageLines). */
export function readFiled9c(pages: string[]): C9Reading {
  const out: C9Reading = { financialYear: null, gstin: null, arn: null, arnDate: null, draft: false, rows: [], reasons: [], proven5: false, proven12: false, refused: null };
  const all = pages.join('\n');
  if (!/Form GSTR-?9C/i.test(all)) return { ...out, refused: 'This PDF is not a GSTR-9C.' };
  let table = '';
  let row: C9Row | null = null;
  let reason: C9Reason | null = null;
  for (const raw of all.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^DRAFT$/i.test(line)) { out.draft = true; continue; }
    const head = HEAD.find(([re]) => re.test(line));
    if (head) { table = head[1]; row = null; reason = null; continue; }
    const cells = line.split('\t').map((c) => c.trim()).filter(Boolean);
    if (!table) {
      const last = cells[cells.length - 1];
      if (/^Financial Year$/i.test(cells[1] ?? '') && /^\d{4}-\d{2}$/.test(last)) out.financialYear = last;
      else if (/^GSTIN$/i.test(cells[1] ?? '') && /^[0-9A-Z]{15}$/.test(last)) out.gstin = last;
      else if (/^ARN$/i.test(cells[1] ?? '') && cells.length > 2) out.arn = last;
      else if (/^ARN Date$/i.test(cells[1] ?? '') && cells.length > 2) out.arnDate = last;
      continue;
    }
    if (SKIP.test(line) || /^PART/i.test(line)) { continue; }
    if (REASONS.has(table)) {
      const m = /^[A-Z]\d?\tReason number \d+(?:\t(.*))?$/i.exec(line);
      if (m) { reason = { table, text: (m[1] ?? '').replace(/\t/g, ' ') }; out.reasons.push(reason); } else if (reason) reason.text = `${reason.text} ${line.replace(/\t/g, ' ')}`.trim();
      continue;
    }
    if (CODE.test(cells[0]) && cells.length > 1) {
      const rest = cells.slice(1);
      const v: number[] = [];
      while (rest.length > 1 && (MONEY.test(rest[rest.length - 1]) || rest[rest.length - 1] === '-')) { const c = rest.pop()!; v.unshift(c === '-' ? 0 : num(c)); }
      row = { table: table as C9TableNo, code: cells[0].replace('-', ''), label: rest.filter((c) => !/^\((\+|-|\+\/-)\)$/.test(c)).join(' '), v };
      // A code comes once in a table; a second one belongs to text that follows the form (Part B).
      if (out.rows.some((r) => r.table === row!.table && r.code === row!.code)) row = null; else out.rows.push(row);
    } else if (row && !cells.every((c) => MONEY.test(c) || c === '-')) {
      if (row.label.length < 220) row.label = `${row.label} ${cells.filter((c) => !MONEY.test(c)).join(' ')}`.replace(/- (?=[a-z])/g, '-').trim();
    }
  }
  const at = (t: C9TableNo, c: string): C9Row | undefined => out.rows.find((r) => r.table === t && r.code === c);
  const one = (t: C9TableNo, c: string): number => at(t, c)?.v[0] ?? 0;
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const P = at('5', 'P');
  if (P?.v.length === 1 && at('5', 'A')?.v.length === 1) {
    const sum = (/\(\s*(A[+\-A-O\s]+O)\s*\)/.exec(P.label.replace(/[–−]/g, '-'))?.[1] ?? DEFAULT_SUM).replace(/\s/g, '');
    const signs = new Map([...sum.matchAll(/([+-]?)([A-O])/g)].map((m) => [m[2], m[1] === '-' ? -1 : 1]));
    const whole = t5Code.every((c) => at('5', c));
    out.proven5 = whole && near(t5Code.reduce((s, c) => s + (signs.get(c) ?? 0) * one('5', c), 0), P.v[0]) && (!at('5', 'R')?.v.length || near(one('5', 'Q') - P.v[0], one('5', 'R')));
  }
  if (at('12', 'D')?.v.length) out.proven12 = near(one('12', 'A') + one('12', 'B') - one('12', 'C'), one('12', 'D')) && (!at('12', 'F')?.v.length || near(one('12', 'E') - one('12', 'D'), one('12', 'F')));
  if (out.draft) out.refused = 'This PDF is a DRAFT of the GSTR-9C, not the filed return.';
  else if (!out.financialYear || !out.gstin) out.refused = 'The year or the GSTIN could not be read from the PDF.';
  return out;
}

/** One figure of Table 5 or 12; null when its table does not prove itself. */
export function c9Figure(r: C9Reading, table: '5' | '12', code: string): number | null {
  if (r.refused || !(table === '5' ? r.proven5 : r.proven12)) return null;
  const row = r.rows.find((x) => x.table === table && x.code === code);
  return row ? row.v[0] ?? 0 : null;
}

/** Tax of Table 11 (rate rows, and interest, late fee, penalty, others) and of Table 16: the extra liability it declared. */
export function c9ExtraLiability(r: C9Reading): { t11: number; t16: number } {
  if (r.refused) return { t11: 0, t16: 0 };
  const t11 = r.rows.filter((x) => x.table === '11').reduce((s, x) => s + x.v.slice(-4).reduce((a, b) => a + b, 0) * (x.v.length >= 4 ? 1 : 0), 0);
  const t16 = r.rows.filter((x) => x.table === '16').reduce((s, x) => s + (x.v[0] ?? 0), 0);
  return { t11: Math.round(t11 * 100) / 100, t16: Math.round(t16 * 100) / 100 };
}

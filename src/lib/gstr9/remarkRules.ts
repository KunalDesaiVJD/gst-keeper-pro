/**
 * What a GSTR-9C remark may and may not say (Kunal, 1 Jan 2027: "CY ITC claimed in next FY shall never be part of 9C
 * remarks since it is already indicated in 9 & 9c separately in specific tab"; docs/GSTR9_9C_WORKINGS.md §84).
 *
 * One rule behind all of them: what the form holds in a row of its own is not explained again in the reasons.
 *  - `stop`: this FY's ITC claimed, or reversed, in the next FY. Not accepted in Tables 6, 8, 10 and 13: the line stays
 *    open, Save is off, and the GSTR-9C JSON is not made. Table 15 takes it, and last year's ITC claimed this FY (Kunal,
 *    1 Jan 2027: "tab 14 of 9c remarks can contain remarks of CY ITC claimed in next FY & PY ITC claimed in CY"): Table 14
 *    has no row for either.
 *  - `note`: words that usually belong in another row. Said beside the box; a person decides.
 *
 * Every door reads this one module: the boxes, Help, a remark shared from a GSTR-9 line, the engine, the portal JSON and
 * any draft that writes remarks. It reads words and never changes them. Pure; no I/O.
 */
import { GSTR9C_LINKED_REASONS } from './linkedReasons';
import type { Tax } from './types';

/**
 * Workings locked before this are not opened again by a remark the rules stop: they were reviewed and signed with it.
 * Their GSTR-9C JSON still waits for the correction, which the duty to edit reasons after the sign-off allows.
 */
export const C9_REMARK_FROM = '2027-01-01T12:30:00Z';
export const c9RemarkLegacyFor = (period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean =>
  period?.status === 'locked' && (!period.locked_at || new Date(period.locked_at).getTime() < new Date(C9_REMARK_FROM).getTime());

export type RemarkTable = '6' | '8' | '10' | '13' | '15';
export type RemarkRuleId = 'next_claim' | 'next_reversal' | 'last_year' | 'next_supply' | 'own_row' | 'rcm_in_itc' | 'itc_in_turnover';

export interface RemarkIssue {
  rule: RemarkRuleId;
  level: 'stop' | 'note';
  /** The words that say it, as written. */
  words: string;
  why: string;
}

export interface RemarkGuide { write: string[]; not: string[] }

const NEXT_ITC = 'ITC of this FY claimed or reversed in the next FY (GSTR-9 Tables 12 and 13, GSTR-9C 12C)';
/** What to write in each table, and what not to. Shown beside its box. */
export const REMARK_GUIDE: Record<RemarkTable, RemarkGuide> = {
  '6': {
    write: ['Why turnover in the accounts and in GSTR-9 still differ after rows 5B to 5O', 'The amount of each reason'],
    not: [NEXT_ITC, 'Unbilled revenue, advances, credit notes, trade discounts, foreign exchange: enter them in 5B to 5N', 'Supplies or credit notes of this FY declared next FY: GSTR-9 Tables 10 and 11', 'ITC or tax matters'],
  },
  '8': {
    write: ['Why taxable turnover still differs after rows 7B to 7D', 'The amount of each reason'],
    not: [NEXT_ITC, 'Exempt, nil rated, non-GST, zero rated or reverse charge supplies: enter them in 7B to 7D', 'Supplies or credit notes of this FY declared next FY: GSTR-9 Tables 10 and 11', 'ITC or tax matters'],
  },
  '10': {
    write: ['Why tax on the rates and tax paid differ: RCM or output tax not paid in the year, rounding', 'The amount, and the DRC-03 or GSTR-3B that paid it'],
    not: [NEXT_ITC, 'Supplies or credit notes of this FY declared next FY: GSTR-9 Tables 10, 11 and 14'],
  },
  '13': {
    write: ['ITC in the books given up or lapsed', 'ITC claimed above the books and paid back by DRC-03', 'The amount of each, per head'],
    not: [NEXT_ITC, 'ITC of earlier years claimed this FY: 12B, and the working writes its reason', 'Unpaid RCM: Table 10'],
  },
  '15': {
    write: ['ITC of this FY claimed or reversed in the next FY: Table 14 has no row for it', 'ITC of an earlier FY claimed this FY', 'ITC in the expense heads given up or lapsed', 'ITC claimed above the books and paid back by DRC-03', 'The amount of each, per head'],
    not: ['Unpaid RCM: Table 10'],
  },
};

/** The form table a difference line's remark is filed in; null = not a remark of the filed GSTR-9C. */
export const remarkTableOf = (lineKey: string): RemarkTable | null => (GSTR9C_LINKED_REASONS[lineKey]?.table as RemarkTable | undefined) ?? null;

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const M3 = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** What a thing said in the remark did, nearest to the time it names. */
type Act = 'claim' | 'reverse' | 'other';
const VERBS: Array<[Act, RegExp]> = [
  ['claim', /\b(?:re-?)?claim(?:s|ed|ing|able)?\b|\bavail(?:s|ed|ing|ment)?\b|\b(?:take|takes|taken|taking|took)\b|\butili[sz](?:e|ed|ing)\b/gi],
  ['reverse', /\brevers(?:e|ed|es|ing|al|als)\b|\breduced\b/gi],
  ['other', /\b(?:paid|pay|payable|payment|shown|reported|declared|included|reflected|dated|issued|received|booked|entered|lapsed?|expensed?|deleted|amended|filed|credit notes?|debit notes?)\b/gi],
];
const NEGATED = /\b(?:not|never|no|cannot|can't|cant|nor|without|un)\b[\s-]*(?:(?:yet|been|to|be|being|was|were|is|are|get|got|have|has|had|so|ever|able|also|further)\s+){0,3}$/i;

interface Said { act: Act; at: number; end: number; not: boolean }
const actsIn = (s: string): Said[] => VERBS.flatMap(([act, re]) => [...s.matchAll(re)].map((m) => ({
  act, at: m.index!, end: m.index! + m[0].length, not: NEGATED.test(s.slice(Math.max(0, m.index! - 30), m.index!)),
}))).sort((a, b) => a.at - b.at);

const yearOf = (financialYear: string): number => Number(/^(\d{4})/.exec(financialYear)?.[1] ?? NaN);

/** Where the text names a time in the FY that starts in `start` (a year label, or a month of it), or the given words. */
function timesIn(s: string, start: number, words: RegExp): Array<{ at: number; end: number }> {
  const out: Array<{ at: number; end: number }> = [...s.matchAll(words)].map((m) => ({ at: m.index!, end: m.index! + m[0].length }));
  if (!Number.isFinite(start)) return out;
  const yy = (y: number) => String(y % 100).padStart(2, '0');
  const add = (re: RegExp, ok: (m: RegExpMatchArray) => boolean) => [...s.matchAll(re)].forEach((m) => { if (ok(m)) out.push({ at: m.index!, end: m.index! + m[0].length }); });
  add(new RegExp(`(?<![\\d/-])(?:${start}|${yy(start)})\\s*[-–/]\\s*(?:${start + 1}|${yy(start + 1)})(?![\\d/-])`, 'g'), () => true);
  const inFy = (month: number, y: number) => { const year = y < 100 ? 2000 + y : y; return year === (month >= 4 ? start : start + 1); };
  add(new RegExp(`\\b(${MONTHS})\\b[\\s.,'’-]*(\\d{4}|\\d{2})(?!\\d|,\\d|\\.\\d)`, 'gi'), (m) => inFy(M3.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, Number(m[2])));
  add(/(?<![\d/.-])(?:\d{1,2}[-/.])?(\d{1,2})[-/.](\d{4})(?![\d])/g, (m) => Number(m[1]) >= 1 && Number(m[1]) <= 12 && inFy(Number(m[1]), Number(m[2])));
  return out;
}

const NEXT_WORDS = /\b(?:next|n\.?|subsequent|following|succeeding|coming|ensuing)\s*(?:financial|fin\.?|finance)?\s*(?:f\.?\s?y\b\.?|years?\b|yr\b)|\bNY\b/gi;
const LAST_WORDS = /\b(?:previous|prev\.?|preceding|prior|last|earlier|p\.?)\s*(?:financial|fin\.?|finance)?\s*(?:f\.?\s?y\b\.?|years?['’]?s?\b|yr\b)|\bPY\b/gi;
const ITC = /\bitc\b|\binput\s+(?:tax|credit)|\btax\s+credit|\bcredit\b(?!\s*note)/i;
/** What keeps a next-FY reversal out of Table 12: paid by DRC-03, or Rules 42 / 43, which have their own rows. */
const NOT_T12 = /\bdrc\b|\brules?\s*4[23]\b/i;

/** What happened at a time the sentence names: the last thing said before it, else the first after it. */
function actAt(s: string, t: { at: number; end: number }, acts: Said[]): Said | null {
  const before = acts.filter((a) => a.end <= t.at && t.at - a.end <= 90).pop();
  return before ?? acts.find((a) => a.at >= t.end && a.at - t.end <= 45) ?? null;
}

/** The sentences of a remark. A full stop inside "Rs. 500", "F.Y.", "April.26" or a figure ends nothing. */
export function remarkSentences(text: string): string[] {
  return text.split(/\r?\n|;|(?<=[a-z0-9)]{3}\.)\s+(?=[A-Z(])/).map((s) => s.trim()).filter(Boolean);
}

const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 117).trimEnd()}...` : s);

/** What the rules say about a remark in this table, one issue per rule. */
export function checkRemark(table: RemarkTable, text: string | null | undefined, financialYear: string): RemarkIssue[] {
  const out: RemarkIssue[] = [];
  const add = (rule: RemarkRuleId, level: RemarkIssue['level'], words: string, why: string) => { if (!out.some((o) => o.rule === rule)) out.push({ rule, level, words: clip(words), why }); };
  const itcTable = table === '13' || table === '15';
  const turnover = table === '6' || table === '8';
  /** Table 14 has no row for next year's or last year's ITC, so Table 15 may name them. */
  const noRow = table === '15';
  const fy = yearOf(financialYear);
  const whole = text ?? '';
  const aboutItc = itcTable || ITC.test(whole);
  remarkSentences(whole).forEach((s) => {
    const acts = actsIn(s);
    const ofItc = itcTable || ITC.test(s) || (aboutItc && /\bit\b/i.test(s));
    if (!noRow) timesIn(s, fy + 1, NEXT_WORDS).forEach((t) => {
      const a = actAt(s, t, acts);
      if (ofItc && ((a?.act === 'claim' && !a.not) || (!acts.length && ITC.test(s)))) {
        add('next_claim', 'stop', s, `ITC of FY ${financialYear} claimed in the next FY is never a GSTR-9C remark. It is already shown in GSTR-9 Tables 8C and 13 and in GSTR-9C 12C. Take it out; if its amount is missing there, enter it on ITC reco.`);
      } else if (ofItc && a?.act === 'reverse' && !a.not && !NOT_T12.test(s)) {
        add('next_reversal', 'stop', s, `ITC of FY ${financialYear} reversed in the next FY's GSTR-3B is already shown in GSTR-9 Table 12 and netted in GSTR-9C 12C. Take it out; if its amount is missing there, enter it on ITC reco.`);
      } else if (!itcTable && a?.act === 'other' && !a.not && !/\brcm\b|reverse charge/i.test(s) && !/^(?:paid|pay)/i.test(s.slice(a.at, a.end)) && /\b(?:invoices?|bills?|credit notes?|debit notes?|sales?|suppl(?:y|ies)|gstr\s*-?\s*1)\b/i.test(s)) {
        add('next_supply', 'note', s, 'A supply or credit note of this FY declared in the next FY belongs in GSTR-9 Table 10 or 11, which 5Q, 7F and 9Q already take in. Keep this only if the filed GSTR-9 does not hold it.');
      }
    });
    if (table === '13' && timesIn(s, fy - 1, LAST_WORDS).length && acts.some((a) => a.act === 'claim' && !a.not)) {
      add('last_year', 'note', s, 'ITC of an earlier FY claimed this FY is row 12B (GSTR-9 Table 6A1), and the working writes its reason here by itself. Do not write it again.');
    }
    if (turnover) {
      const row = /\bunbilled\b/i.test(s) ? '5B or 5H (unbilled revenue)' : /\b(?:foreign exchange|forex|exchange (?:rate )?(?:difference|fluctuation|gain|loss))\b/i.test(s) ? '5N (foreign exchange)'
        : /\btrade discounts?\b/i.test(s) ? '5F (trade discounts)' : /\bdeemed suppl/i.test(s) ? '5D (deemed supply)' : null;
      if (row) add('own_row', 'note', s, `This has its own row, ${row}. Enter the amount there and the difference goes; keep the remark only for what no row takes.`);
      if (ITC.test(s)) add('itc_in_turnover', 'note', s, 'ITC does not change turnover. Give the ITC reason in Table 13 or 15.');
    }
    if (itcTable && /\brcm\b|\breverse charge\b/i.test(s) && /\b(?:pay|paid|payable|pending)\b/i.test(s) && !/\blaps|\bnot\b[^.]*\bclaim|\bitc\b/i.test(s)) {
      add('rcm_in_itc', 'note', s, 'RCM not paid gives no ITC in this return, so it explains no ITC difference. An RCM payment belongs in Table 10.');
    }
  });
  return out;
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const HEAD = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const r2 = (v: number) => Math.round(v * 100) / 100;
const words = (t: Tax) => HEADS.filter((h) => Math.abs(t[h]) >= 0.005).map((h) => `${HEAD[h]} ${Math.abs(t[h]).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(', ');

/** What 12F or 14T need not be given a remark for, because 12C already reports it: the amount that comes off, and the words. */
export interface ReportedIn12C { part: Tax; text: string }

/**
 * 14T has no row for 12C: ITC in the books and claimed next FY shows there as a difference though 12C reports it. The
 * part of 14T that 12C explains, per head: never more than 12C, and only where the two run opposite ways. A remark may
 * name it, and none is asked for it.
 */
export function reportedIn14(left: Tax, c12C: Tax, financialYear: string): ReportedIn12C | null {
  const part: Tax = { i: 0, c: 0, s: 0, x: 0 };
  HEADS.forEach((h) => { if (left[h] * c12C[h] < 0) part[h] = r2(Math.sign(c12C[h]) * Math.min(Math.abs(left[h]), Math.abs(c12C[h]))); });
  const said = words(part);
  if (!said) return null;
  const claimed = HEADS.some((h) => part[h] > 0);
  const reversed = HEADS.some((h) => part[h] < 0);
  return {
    part,
    text: `${said} is ITC of FY ${financialYear} ${claimed && reversed ? 'claimed or reversed' : claimed ? 'claimed' : 'reversed'} in the next FY (GSTR-9 Table ${claimed && reversed ? '12 / 13' : claimed ? '13' : '12'}, GSTR-9C 12C). Table 14 has no row for it, so you may say so in Table 15; it is not compulsory.`,
  };
}

/**
 * ITC suspended this FY and claimed again next FY is in Table 13, so in 12C, but was never in 12A: 12F turns positive by
 * it. `left` is what is left of 12F. What a shortfall against the books takes of 12C is not counted.
 */
export function reportedIn12F(left: Tax, c12C: Tax, t13: Tax, suspendedNet: Tax, financialYear: string): ReportedIn12C | null {
  const part: Tax = { i: 0, c: 0, s: 0, x: 0 };
  HEADS.forEach((h) => {
    const before = left[h] - c12C[h];
    const v = Math.min(left[h], c12C[h] - Math.max(0, -before), t13[h], suspendedNet[h]);
    if (v > 0.004) part[h] = r2(v);
  });
  const said = words(part);
  return said ? { part, text: `${said} is ITC of FY ${financialYear} suspended this FY and claimed in the next FY. It is already reported in GSTR-9 Table 13 and GSTR-9C 12C, so it needs no remark here.` } : null;
}

/** How the words of `reported` are introduced: on 14T a person may still write the remark. */
export const reportedLead = (e: { mayWrite?: unknown }): string => (e.mayWrite ? 'A remark is optional' : 'No remark needed');

/** Why the remark of this line cannot stand on GSTR-9C; null = it can. GSTR-9 lines are not restricted. */
export function remarkStop(lineKey: string, text: string | null | undefined, financialYear: string): string | null {
  const table = remarkTableOf(lineKey);
  if (!table || !(text ?? '').trim()) return null;
  return checkRemark(table, text, financialYear).find((x) => x.level === 'stop')?.why ?? null;
}

/**
 * The remark without the sentences the rules stop, for a person to press. Null when one of them says something else too
 * ("... lapsed and ... claimed in next FY"): then the person rewords it.
 */
export function withoutStopped(table: RemarkTable, text: string, financialYear: string): string | null {
  const bad = (s: string) => checkRemark(table, s, financialYear).some((x) => x.level === 'stop');
  const mixed = /\blaps|\bdrc\b|\brcm\b|\bround|\bkasar\b|\brest\b|\bexpens|\bnot\b|\bgiven up\b|\brules?\s*\d/i;
  let other = false;
  const kept = text.split(/\r?\n/).map((line) => {
    const parts = remarkSentences(line);
    if (!parts.some(bad)) return line;
    if (parts.some((s) => bad(s) && mixed.test(s))) other = true;
    return parts.filter((s) => !bad(s)).join(' ');
  }).filter((l) => l.trim()).join('\n').trim();
  return other || checkRemark(table, kept, financialYear).some((x) => x.level === 'stop') ? null : kept;
}

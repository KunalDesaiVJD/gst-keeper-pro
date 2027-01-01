/**
 * The figures in a remark against the difference it explains (Kunal, 25 Dec 2026; docs/GSTR9_9C_WORKINGS.md §37).
 *
 * A GSTR-9 / 9C remark is free text. This module takes the amounts out of it, leaves out the numbers that are not
 * amounts (dates, FYs, bill numbers, ARNs, rates, table numbers), and compares them with the line's difference as it
 * is now, head by head. It only reads: the remark, the GSTR-9C tables, the portal JSON and the figures are never
 * changed, and no line opens or closes by it. When the wording leaves the reading open it says "check by hand"
 * instead of reporting a mismatch.
 *
 * No runtime imports, so node --experimental-strip-types scripts can load it.
 */
import type { ValTax } from './types';

export type TallyHead = 't' | 'i' | 'c' | 's' | 'x';
type Tag = 't' | 'i' | 'c' | 's' | 'cs' | 'x' | null;

export interface RemarkFigure {
  /** Positive, in rupees. */
  amount: number;
  /** As the remark signs it: "Less", a minus, or an amount alone in brackets is −1. */
  sign: 1 | -1;
  /** The remark itself gives the sign (Less / Add / minus). */
  signed: boolean;
  tag: Tag;
  /** A taxable value named for one head, e.g. "taxable amount of Rs. 2,000 of IGST". */
  valueHead?: Exclude<Tag, 't' | null>;
  /** A total or net of the other figures, never added to them. */
  total: boolean;
  /** Rs, ₹, "/-", commas, paise, "amt": certainly money. A bare "12500" is not. */
  strong: boolean;
  /** Given for reference ("actual 12500 but 15200"), not as part of the reason. */
  aside: boolean;
  /** Half of the last digit written, for "72.5 lakh". */
  slack: number;
}

export type TallyStatus =
  /** Every head that differs is explained by the figures. */
  | 'tallies'
  /** Some heads are explained; the rest is not given any figure. */
  | 'partly'
  /** The figures add up to something else. */
  | 'differs'
  /** Figures are there, but what they stand for cannot be read safely. */
  | 'unclear'
  /** The remark names no amount. */
  | 'no_figure';

export interface TallyRow {
  /** 'cs' = CGST and SGST each. */
  head: TallyHead | 'cs';
  diff: number;
  /** What the remark's figures come to on this head; null = none given. */
  said: number | null;
  /** |difference| − said; below nil when the remark says more. */
  left: number;
  ok: boolean;
}

export interface RemarkTally {
  status: TallyStatus;
  rows: TallyRow[];
  /** One plain sentence. */
  text: string;
  /** Extra help: a figure without which it tallies, a total that does not add up, points with no amount. */
  hint?: string;
  /** Short words for a chip. */
  short: string;
}

export interface TallyLine {
  diff: ValTax;
  hasTax: boolean;
  hasTaxable: boolean;
  /** Tax already taken off on another row of the form: a remark that names it here names one figure too many. */
  takenOff?: { where: string; amount: ValTax };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Two decimals, Indian grouping, without a locale so scripts and the browser agree. */
export function tallyMoney(n: number): string {
  const [w, p] = Math.abs(n).toFixed(2).split('.');
  const head = w.slice(0, -3);
  return `${n < -0.004 ? '-' : ''}${head ? `${head.replace(/\B(?=(\d{2})+$)/g, ',')},` : ''}${w.slice(-3)}.${p}`;
}

// ---------------------------------------------------------------------------
// Reading the amounts
// ---------------------------------------------------------------------------

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*';
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The remark with every number that is not an amount blanked out, position for position. */
function maskReferences(text: string): string {
  let t = text;
  const mask = (re: RegExp, keep?: (m: string, after: string) => boolean) => {
    t = t.replace(re, (...a) => {
      const m = a[0] as string;
      const at = a[a.length - 2] as number;
      return keep?.(m, t.slice(at + m.length)) ? m : blank(m);
    });
  };
  const money = /(?:₹|\brs\b|\binr\b|\/-|\d,\d{2,3}\b|\d\.\d{2}(?![\d.]))/i;
  const thenMoney = (after: string) => /^\s*(?:\/-|rs\b|₹|rupees|lakh|lac\b|crore)/i.test(after);
  // Dates: 07/12/2025, 31-3-26, 17.06.2025, 1-dec-25, 26 Dec 2025.
  mask(/\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*(?:20)?\d{2}(?!\d)/g);
  mask(new RegExp(`(?<![\\d.,])\\d{1,2}(?:st|nd|rd|th)?[^\\S\\n]*-?[^\\S\\n]*${MONTH}[^\\S\\n]*[.,'’-]*[^\\S\\n]*(?:20)?\\d{2}(?!\\d|[,.]\\d)`, 'gi'));
  mask(new RegExp(`\\b${MONTH}[^\\S\\n]*[.,'’:-]*[^\\S\\n]*(?:20)?\\d{2}(?!\\d|[,.]\\d)`, 'gi'));
  mask(/\bf\.?\s?y\.?\s*[:'-]*\s*\d{2,4}\s*(?:[-–/]\s*\d{2,4})?(?!\d|[,.]\d)/gi);
  // Rates, form and table names.
  mask(/\d+(?:\.\d+)?\s*(?:%|per\s?cent\b)/gi);
  mask(/\b(?:drc|gstr|cmp|reg|rfd|asmt|apl|itc)\s*-\s*\d+[a-z]?\b/gi);
  mask(/\b(?:drc|gstr)\s*\d{1,2}[a-z]?\b/gi);
  mask(/\b(?:rule|section|sec|u\/s|table|clause|notification|circular|annexure|para|hsn|sac|row)s?\.?\s*(?:no\.?)?\s*[:.-]?\s*\d[\w().]*(?:\s*(?:,|&|and)\s*\d{1,3}\b(?![,.]\d))*/gi);
  // Document numbers: "invoice no. AB/2526/41", "Inv: 118 & 205", "Bill of 77", "ARN AD24...".
  const doc = '(?:invoices?|invoces|inv|bills?|vouchers?|challans?|cheques?|chq|irn|arn|gstin|pan|office|units?|shops?|flats?|plots?|(?:credit|debit)\\s+notes?)';
  mask(new RegExp(`\\b${doc}\\s*\\.?\\s*(?:nos?|numbers?|#)\\s*[.:-]*\\s*[-:]*\\s*[\\w/.,-]*\\d[\\w/.,-]*(?:\\s*(?:&|and|,)\\s*[\\w/.-]*\\d[\\w/.-]*)*`, 'gi'), (m) => /₹|\brs\b/i.test(m));
  mask(new RegExp(`\\b${doc}\\s*(?:of|[:.-])?\\s*[:.-]*\\s*[\\w/-]*\\d[\\w/-]*(?:\\s*(?:&|and|,)\\s*\\d[\\w/-]*)*(?![\\d,.]*\\d)`, 'gi'), (m, after) => money.test(m) || thenMoney(after));
  // Bill numbers standing alone: 25-26/555, 2025-26, SC/23-24/11, PS2525000001, C-0502.
  mask(/(?<![\w,.])\d+(?:\s?[/–-]\s?\d+)+(?![\d]*[.,]\d)[\w/-]*/g, (m) => /\s-\s?\d{3}/.test(m));
  mask(/[A-Za-z0-9/_-]*(?:[A-Za-z][/_-]?\d|\d[/_-]?[A-Za-z])[A-Za-z0-9/_-]*/g, (m) =>
    /^(?:rs|inr|[ics]gst|utgst|cess|amt|amount|itc|rcm|value|total|tax)\s*[-:]*\d+$/i.test(m) || /^\d+(?:rs|inr|lakhs?|lacs?|crores?|cr|\/-)[a-z]*$/i.test(m) || /^\d+\/-/.test(m));
  // List numbers: "1.", "2)", "1).".
  mask(/(?<=^|\n|\s)\(?\d{1,2}\s*(?:\)\s*\.?|\.)(?!\d)(?=\s*\S)/g);
  // A bare year.
  mask(/(?<![\d,.])20[1-3]\d(?!\d|[,.]\d)/g, (m, after) => thenMoney(after));
  return t;
}

const HEAD_WORD = '\\b(cgst\\s*(?:\\+|&|and|\\/|,)\\s*(?:sgst|utgst)|sgst\\s*(?:\\+|&|and|\\/|,)\\s*cgst|igst|cgst|sgst|utgst|cess)\\b';
const tagOf = (w: string): Exclude<Tag, 't' | null> => {
  const s = w.toLowerCase();
  if (/cgst/.test(s) && /sgst|utgst/.test(s)) return 'cs';
  return s.startsWith('i') ? 'i' : s.startsWith('cg') ? 'c' : s.startsWith('ce') ? 'x' : 's';
};

/** The amounts a remark names, in order. */
export function figuresIn(remark: string): RemarkFigure[] {
  // A reason built from last FY's remark quotes that remark: its figures are already in the sentence.
  // A slip of the finger in an amount is read as meant: "11.222.50" is 11,222.50 and "44555..10" is 44555.10 (docs §87).
  const src = remark.replace(/\(FY \d{4}-\d{2} remark on [\s\S]*?\)\./g, blank)
    .replace(/(?<![\d.,])(\d{1,3})\.(\d{3})\.(\d{1,2})(?![\d.])/g, '$1,$2.$3').replace(/(\d)\.\.(\d{2})(?!\d)/g, '$1.$2');
  const text = maskReferences(src);
  const out: RemarkFigure[] = [];
  const ends: number[] = [];
  const re = /(₹|\brs\b\.?|\binr\b)?\s*\.?\s*([-−]\s?)?(₹|\brs\b\.?\s*)?(\d{1,3}(?:,\d{2,3})*,\d{3}(?!\d)|\d+)(\.\d+)?/gi;
  let prevEnd = 0;
  let usedTagEnd = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const digitsAt = at + m[0].length - (m[4].length + (m[5]?.length ?? 0));
    const end = at + m[0].length;
    const after = text.slice(end, end + 60).split('\n')[0];
    const lineStart = text.lastIndexOf('\n', digitsAt - 1) + 1;
    const from = Math.max(prevEnd, lineStart);
    const before = text.slice(from, digitsAt);
    const rs = /(?:₹|\brs|\binr)[\s.:-]*$/i.test(before) || !!m[1] || !!m[3];
    const unit = /^\s*(lakhs?|lacs?|crores?|cr)\b/i.exec(after)?.[1]?.toLowerCase();
    let n = Number((m[4] + (m[5] ?? '')).replace(/,/g, ''));
    let slack = 0;
    if (unit) {
      const k = unit.startsWith('l') ? 1e5 : 1e7;
      slack = (k * 0.5) / 10 ** Math.max(0, (m[5]?.length ?? 1) - 1);
      n = r2(n * k);
    }
    const strong = rs || !!unit || m[4].includes(',') || (!!m[5] && m[5].length <= 3) || /^\s*(?:\/-|rs\b|rupees)/i.test(after)
      || /\b(?:amt|amount(?:ing)?(?:\s+(?:of|to))?)\s*[-:]*\s*$/i.test(before);
    if (!strong && (m[4].length < 3 || m[4].length > 9)) { continue; }
    if (n < 0.005) { prevEnd = end; continue; }

    // Tax head or taxable value, named before the figure or right after it.
    const lead = before.replace(/(?:₹|\brs\b\.?|\binr\b)\s*[-.:]*\s*$/i, '').replace(/[-−]\s*$/, '');
    let tag: Tag = null;
    let valueHead: RemarkFigure['valueHead'];
    const isValue = /\b(?:taxable|assessable)(?:\s+(?:value|amount|amt|turnover))?\s*(?:of|is|was|[-:])*\s*$|\b(?:rcm|tax|gst|itc)\s+on\s*$/i.test(lead);
    const b = new RegExp(`${HEAD_WORD}[\\s):]*(?:(?:itc|credit|tax|amount|amt|of|is|was|payable|reversed|rs\\.?|[-:=])\\s*)*$`, 'i').exec(lead);
    const a = new RegExp(`^\\s*(?:\\/-|rs\\b\\.?)?[\\s(\\[]*(?:(?:of|in|as|under|each|for)\\s+)?${HEAD_WORD}`, 'i').exec(after);
    const eachAfter = /^\s*(?:\/-|rs\b\.?)?[\s(]*each\b/i.test(after);
    if (b && from + b.index >= usedTagEnd) tag = tagOf(b[1]);
    else if (a) { tag = tagOf(a[1]); usedTagEnd = end + a[0].length; }
    else if (eachAfter) tag = 'cs';
    // "taxable amount of Rs. 2,000 of IGST and Rs. 3,000 of CGST/SGST": the second is a taxable value too.
    const last = out[out.length - 1];
    const joined = !!last?.valueHead && from === prevEnd && /^[^.;]{0,20}\b(?:and|&)\s*(?:rs\.?|₹|inr)?\s*$/i.test(before);
    if (isValue || joined) { if (tag && tag !== 't') valueHead = tag; tag = 't'; }

    // Sign: a minus on the figure, an amount alone in brackets, or Less / Add at the start of its point.
    const minus = /(?:^|[\s(:₹.])[-−]\s?$/.test(text.slice(lineStart, digitsAt)) && !/[\w)]\s+[-−]\s$/.test(text.slice(lineStart, digitsAt));
    const inBrackets = /\(\s*$/.test(before) && /^\s*\)/.test(after) && !a;
    const said = /(?:^\s*|[•:;,.()-]\s*)(less|add)\b[^\n]*$|\b(less|add)\s*:[^\n]*$/i.exec(before)?.slice(1).find(Boolean)?.toLowerCase();
    const sign: 1 | -1 = minus || inBrackets || said === 'less' ? -1 : 1;

    const total = /\b(?:grand\s+total|total|net\s+(?:difference|short|excess|amount|effect|off|payable)|final\s+(?:diff\w*|itc|amount|figure)|aggregat\w+|resulting\s+in)\b[^\d;]{0,60}$/i.test(lead)
      && !/\btotal\s+(?:itc|tax)\s+(?:amount\s+)?(?:is|are)\s+match/i.test(lead);
    const interest = /\binterest\b(?!\s+(?:income|received|on))\s*(?:of|amount|amt|amounting to|is|u\/s\s*50|[-:@])*\s*$/i.test(lead);
    const openParen = before.lastIndexOf('(') > before.lastIndexOf(')') || (() => {
      const l = text.slice(lineStart, digitsAt);
      return l.lastIndexOf('(') > l.lastIndexOf(')');
    })();
    const aside = interest || (openParen && /\b(?:actual|instead|wrongly|but)\b/i.test(text.slice(text.lastIndexOf('(', digitsAt), (text.indexOf(')', end) + 1) || end)));
    out.push({ amount: n, sign, signed: minus || inBrackets || !!said, tag, ...(valueHead ? { valueHead } : {}), total, strong: strong || (!!tag && tag !== 't'), aside, slack });
    ends.push(end);
    prevEnd = end;
  }
  // "Total ITC was 66,08,809. Out of the above, 50,46,935 was reversed": the first is the whole the second is part of.
  for (const m of text.matchAll(/\b(?:out\s+of|from)\s+(?:the\s+)?(?:above|this|these|that|which|it|said)\b|\bof\s+(?:the\s+above|which)\b/gi)) {
    const at = m.index ?? 0;
    const stops = [...text.slice(0, at).matchAll(/[.;]\s+(?=[A-Z₹])|\n+/g)].map((x) => x.index! + x[0].length);
    const own = stops[stops.length - 1] ?? 0;
    // At the head of its sentence it speaks of the sentence before; inside one, of what that sentence said so far.
    const from = text.slice(own, at).trim().length > 3 ? own : stops[stops.length - 2] ?? 0;
    const next = /[.;]\s+(?=[A-Z₹])|\n/.exec(text.slice(at));
    const until = next ? at + next.index : text.length;
    if (!ends.some((e) => e > at && e <= until + 1)) continue;
    ends.forEach((e, i) => { if (e > from && e <= at) out[i].total = true; });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Adding them up
// ---------------------------------------------------------------------------

/** GST rates a taxable value is taxed at, whole rate in per cent (half of it is CGST and SGST each). */
const RATES = [0.25, 0.5, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

const sumOf = (xs: RemarkFigure[]) => xs.reduce((a, x) => a + x.sign * x.amount, 0);

/**
 * All the figures, each used once: as written; else, where the words and not signs say which way each runs ("Rs 52,000
 * paid … and Rs 21,000 to pay"), whichever way round they come to the difference. Null when they do not.
 */
function addsTo(xs: RemarkFigure[], target: number, tol: number, close = tol): boolean {
  if (!xs.length) return false;
  const want = Math.abs(target);
  if (Math.abs(Math.abs(sumOf(xs)) - want) <= tol) return true;
  const free = xs.filter((x) => !x.signed);
  if (free.length < 1 || xs.length > 6 || (free.length < xs.length && xs.some((x) => x.signed && x.sign > 0))) return false;
  for (let bits = 1; bits < 1 << xs.length; bits += 1) {
    const s = xs.reduce((a, x, i) => a + (bits & (1 << i) ? -1 : 1) * x.amount, 0);
    if (Math.abs(Math.abs(s) - want) <= close) return true;
  }
  return false;
}

/** The fewest figures to leave out for the rest to come to the difference (at most half of them, up to 8 figures). */
function withoutSome(xs: RemarkFigure[], target: number, tol: number): RemarkFigure[] | null {
  if (xs.length < 2 || xs.length > 8) return null;
  const masks = Array.from({ length: (1 << xs.length) - 2 }, (_, i) => i + 1)
    .map((b) => ({ b, n: xs.filter((_x, i) => b & (1 << i)).length }))
    .sort((p, q) => p.n - q.n);
  for (const { b } of masks) {
    const kept = xs.filter((_x, i) => !(b & (1 << i)));
    // Several figures left out of a small difference would be chance, not a reading.
    if (kept.length > 1 && xs.length - kept.length > kept.length) continue;
    const ok = kept.length === 1 ? Math.abs(kept[0].amount - Math.abs(target)) <= tol
      : Math.abs(Math.abs(sumOf(kept)) - Math.abs(target)) <= tol;
    if (ok) return xs.filter((_x, i) => b & (1 << i));
  }
  return null;
}

/** Untagged figures that go one or two to a head, every figure used once and every head met ("2,840 … and 17,406 …"). */
function shareOut(xs: RemarkFigure[], targets: number[], tol: number): boolean {
  if (targets.length < 2 || xs.length < targets.length || xs.length > targets.length * 2) return false;
  const go = (left: number[], at: number): boolean => {
    if (at === targets.length) return !left.length;
    const hit = (v: number) => Math.abs(Math.abs(v) - targets[at]) <= tol;
    return left.some((a) => (hit(a) && go(left.filter((x) => x !== a), at + 1))
      || left.some((b) => b !== a && (hit(a + b) || hit(a - b)) && go(left.filter((x) => x !== a && x !== b), at + 1)));
  };
  return new Set(xs.map((x) => x.amount)).size === xs.length && go(xs.map((x) => x.amount), 0);
}

const HEAD_LABEL: Record<TallyRow['head'], string> = { t: 'Value', i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess', cs: 'CGST and SGST each' };
export const tallyHeadLabel = (h: TallyRow['head']) => HEAD_LABEL[h];

/** Rupees on a head the remark does not name, beside a head that tallies, taken as rounding. */
const SMALL = 10;

/** Remarks the app writes itself for Table 4 rows that offset each other: every row's figure is in one sentence. */
const APP_WRITTEN = /^Reported in another row\. The portal shows/;

/**
 * The remark against the line's difference now. Null: nothing to compare (no remark, or the difference is within the
 * tolerance). It tallies within the working's own tolerance per head (₹10 unless changed; at most a
 * twentieth of a small difference), or half a rupee for each figure where many are rounded. A reading that has to be
 * searched for must fit within about ₹1.
 */
export function tallyRemark(remark: string | null | undefined, line: TallyLine, tolerance: number): RemarkTally | null {
  const text = (remark ?? '').trim();
  if (!text || APP_WRITTEN.test(text)) return null;
  const min = Math.max(tolerance, 0) + 1e-9;
  const d = line.diff;
  const cs = line.hasTax && Math.abs(d.c - d.s) < 0.02;
  const heads: Array<{ head: TallyRow['head']; v: number }> = ([
    line.hasTaxable ? { head: 't', v: d.t } : null,
    ...(line.hasTax ? [
      { head: 'i', v: d.i },
      ...(cs ? [{ head: 'cs', v: d.c }] : [{ head: 'c', v: d.c }, { head: 's', v: d.s }]),
      { head: 'x', v: d.x },
    ] : []),
  ] as Array<{ head: TallyRow['head']; v: number } | null>).filter((h): h is { head: TallyRow['head']; v: number } => !!h && Math.abs(h.v) > min);
  if (!heads.length) return null;

  const all = figuresIn(text);
  const row = (h: { head: TallyRow['head']; v: number }, said: number | null, ok: boolean): TallyRow => ({
    head: h.head, diff: r2(h.v), said: said === null ? null : r2(said), left: ok ? 0 : r2(Math.abs(h.v) - (said ?? 0)), ok,
  });
  if (!all.length) {
    return { status: 'no_figure', rows: heads.map((h) => row(h, null, false)), short: 'No amount in the remark', text: 'The remark names no amount, so it cannot be tallied with the difference.' };
  }

  const items = all.filter((f) => !f.total && !f.aside);
  const totals = all.filter((f) => f.total);
  const tolFor = (xs: RemarkFigure[], v: number) => Math.max(Math.min(min, Math.abs(v) / 20), 1.005, 0.5 * xs.length) + xs.reduce((a, x) => a + x.slack, 0);
  /** For a reading that is searched for (which way each figure runs, which to leave out): a looser fit would be chance. */
  const closeTo = (n: number) => Math.max(1.005, 0.5 * n);
  const plain = items.filter((f) => f.tag === null);
  const values = items.filter((f) => f.tag === 't');
  const sSaid = items.some((f) => f.tag === 's');
  const own = (h: TallyRow['head']) => items.filter((f) =>
    h === 't' ? f.tag === 't'
      : h === 'i' ? f.tag === 'i'
        : h === 'x' ? f.tag === 'x'
          // "450 (CGST)" with no SGST figure stands for both.
          : h === 's' ? f.tag === 'cs' || f.tag === 's' || (!sSaid && f.tag === 'c')
            : f.tag === 'cs' || f.tag === 'c');

  /** Tax worked bill by bill and rounded: ₹1 and a thousandth of the tax, at most ₹5. */
  const rateTol = (tax: number) => Math.min(5, 1.005 + Math.abs(tax) * 0.001);
  let left: RemarkFigure[] = [];
  let offTotal: string | undefined;
  /** What the figures of one head (or the untagged ones) come to: exact, or with some figures left out. */
  const match = (xs: RemarkFigure[], v: number): { ok: boolean; out: RemarkFigure[] | null } => {
    if (!xs.length) return { ok: false, out: null };
    if (addsTo(xs, v, tolFor(xs, v), closeTo(xs.length))) return { ok: true, out: null };
    return { ok: false, out: withoutSome(xs, v, closeTo(1)) };
  };

  // A stated total that is the difference: the points must come to it too.
  const rows: TallyRow[] = [];
  const shared = shareOut(plain, heads.filter((h) => !own(h.head).length).map((h) => Math.abs(h.v)), closeTo(1));
  const sharedHeads = new Set(shared ? heads.filter((h) => !own(h.head).length).map((h) => h.head) : []);
  const rated = new Set<string>();
  for (const h of heads) {
    const mine = own(h.head);
    const abs = Math.abs(h.v);
    let ok = false;
    let said: number | null = null;
    let out: RemarkFigure[] | null = null;
    /** All the figures read on this head when some are left out: the remark comes to their sum, not to the tagged ones alone. */
    let read: RemarkFigure[] | null = null;
    const attempt = (xs: RemarkFigure[], v = h.v) => {
      if (ok || !xs.length) return;
      const m = match(xs, v);
      if (m.ok) { ok = true; said = abs; out = null; } else if (m.out && !out) { out = m.out; read = v === h.v ? xs : null; }
    };
    if (sharedHeads.has(h.head)) { ok = true; said = abs; }
    attempt(mine);
    // CGST + SGST named as one sum.
    if (h.head === 'cs' && mine.length) attempt(mine, h.v * 2);
    if (!ok && plain.length) {
      attempt([...mine, ...plain]);
      if (!mine.length) {
        attempt(plain);
        if (h.head === 'cs') attempt(plain, h.v * 2);
        if (h.head !== 't' && heads.filter((x) => x.head !== 't').length > 1) attempt(plain, Math.abs(d.i) + Math.abs(d.c) + Math.abs(d.s) + Math.abs(d.x));
      }
    }
    // The figures are taxable values: the tax on them at a GST rate is the difference.
    if (!ok && h.head !== 't' && !mine.length) {
      const byHead = values.filter((f) => f.valueHead && (f.valueHead === h.head || (h.head !== 'i' && f.valueHead === 'cs')));
      const bases = [byHead, values, [...values, ...plain], plain].filter((xs) => xs.length);
      for (const xs of bases) {
        const rate = RATES.find((r) => addsTo(xs, (abs * 100) / (h.head === 'i' ? r : r / 2), (rateTol(abs) * 100) / (h.head === 'i' ? r : r / 2)));
        if (rate) { ok = true; said = abs; out = null; rated.add(h.head); break; }
      }
    }
    // A total written in the remark is the difference.
    if (!ok || totals.length) {
      const t = totals.find((f) => (f.tag === null || f.tag === h.head || (f.tag === 'cs' && h.head !== 'i') || (f.tag === 'c' && h.head === 'cs')) && Math.abs(f.amount - abs) <= tolFor([f], abs));
      if (t && !ok) {
        const pts = [...mine, ...plain];
        const direct = !pts.length || addsTo(pts, t.amount, tolFor(pts, t.amount), closeTo(pts.length)) || pts.some((p) => !p.strong);
        ok = true; said = abs;
        // The total is the difference, but the points above it do not come to it.
        if (!direct && pts.every((p) => p.signed)) { offTotal = `The points come to ${tallyMoney(Math.abs(sumOf(pts)))}, the total written is ${tallyMoney(t.amount)}.`; ok = false; said = Math.abs(sumOf(pts)); }
        out = null;
      } else if (!t && !ok) {
        // A total plus a further figure ("final diff 9,000 … 12,000 reclaimed").
        const free = [...totals.filter((f) => f.tag === null), ...plain];
        const one = totals.find((f) => f.tag === null && plain.some((p) => Math.abs(f.amount + p.amount - abs) <= closeTo(1) || Math.abs(Math.abs(f.amount - p.amount) - abs) <= closeTo(1)));
        if (one && !(plain.length > 1 && plain.every((p) => p.signed))) { ok = true; said = abs; out = null; }
      }
    }
    if (!ok && said === null) {
      const xs = read ?? (mine.length ? mine : plain);
      said = xs.length ? Math.abs(sumOf(xs)) : null;
      if (out) left = left.length ? left : out;
    }
    rows.push(row(h, said, ok));
  }

  // A figure left out is only reference when what it stands for is known: the taxable value of the tax that ties,
  // or a bare number beside the one written as the difference.
  if (left.length && !rows.every((r) => r.ok)) {
    const tax = rows.find((r) => !r.ok && r.head !== 't');
    const isBase = (f: RemarkFigure) => !!tax && RATES.some((r) => Math.abs((f.amount * (tax.head === 'i' ? r : r / 2)) / 100 - Math.abs(tax.diff)) <= rateTol(tax.diff));
    const saysDiff = /\bdiff\w*\s*(?:amt|amount|is)?\s*(?:of|[-:])*\s*(?:₹|rs\.?|inr)?\s*[-−]?\s*[\d,]+/i.test(text);
    if (left.every((f) => isBase(f) || f.tag === 't' || (saysDiff && !f.signed))) {
      rows.forEach((r) => { if (!r.ok && withoutSome([...own(r.head), ...plain], r.diff, 1.005)) { r.ok = true; r.said = Math.abs(r.diff); r.left = 0; } });
      left = [];
    }
  }

  // A few rupees on another head beside one that ties is rounding, not a matter without a reason.
  if (rows.some((r) => r.ok && r.head !== 't')) rows.forEach((r) => { if (!r.ok && r.head !== 't' && !own(r.head).length && Math.abs(r.diff) <= SMALL) { r.ok = true; r.said = null; r.left = 0; } });

  // The other side of a line that ties: value and tax are the same supply when they agree at a GST rate, and the value
  // is not asked for where the remark explains the tax.
  const val = rows.find((r) => r.head === 't');
  const taxes = rows.filter((r) => r.head !== 't');
  if (val && taxes.length) {
    if (val.ok) {
      const taxDue = Math.abs(d.i) + Math.abs(d.c) + Math.abs(d.s);
      const pct = (taxDue * 100) / Math.abs(d.t);
      if (taxes.some((r) => !r.ok) && !taxes.some((r) => own(r.head).length) && RATES.some((r) => Math.abs(pct - r) * Math.abs(d.t) / 100 <= 2 + taxDue * 0.002)) taxes.forEach((r) => { r.ok = true; r.said = Math.abs(r.diff); r.left = 0; });
      // Untagged figures already used up by the value say nothing about the tax.
      taxes.forEach((r) => { if (!r.ok && !own(r.head).length) { r.said = null; r.left = Math.abs(r.diff); } });
    } else if (taxes.every((r) => r.ok) && !values.length) rows.splice(rows.indexOf(val), 1);
    else if (taxes.some((r) => r.ok) && !values.length) { val.said = null; val.left = Math.abs(val.diff); }
  }
  // One untagged set of figures explains one head: what ties leaves nothing for the others.
  if (rows.some((r) => r.ok)) rows.forEach((r) => { if (!r.ok && !own(r.head).length) { r.said = null; r.left = Math.abs(r.diff); } });

  const bad = rows.filter((r) => !r.ok);
  if (!bad.length) {
    return {
      status: 'tallies', rows, short: 'Remark tallies',
      text: rated.size ? 'The remark tallies: the tax on the value it names is the difference.' : 'The figures in the remark tally with the difference.',
    };
  }

  const list = (xs: TallyRow[]) => xs.map((r) => (r.head === 't' && rows.length === 1 ? tallyMoney(Math.abs(r.diff)) : `${HEAD_LABEL[r.head]} ${tallyMoney(Math.abs(r.diff))}`)).join(', ');
  const rest = /\b(?:remaining|balance|rest)\b[^.\n]{0,20}\b(?:diff\w*|amount|due)\b/i.test(text);
  const points = text.split('\n').filter((l) => /^\s*(?:[•▪*-]|\d{1,2}\s*[.)])/.test(l) && /[a-z]/i.test(l));
  const unpriced = points.length > 1 ? points.filter((l) => !figuresIn(l).length).length : 0;
  // Every figure left out is one the form has already taken off on its own row (12C): say so, not "check whether".
  const off = line.takenOff;
  const offHead = bad.length === 1 && bad[0].head !== 't' ? (bad[0].head === 'cs' ? 'c' : bad[0].head) : null;
  const already = !!off && !!offHead && left.length > 0 && Math.abs(sumOf(left) - off.amount[offHead]) <= closeTo(left.length);
  const hints = [
    offTotal,
    already ? `${left.map((f) => tallyMoney(f.amount)).join(' and ')} is already taken off in ${off?.where}, so it is not part of this difference: leave it out of this remark.` : '',
    !already && left.length && bad.length === 1 && left.every((f) => f.amount >= 0.005) ? `It tallies without ${left.map((f) => tallyMoney(f.amount)).join(' and ')}: check whether that belongs to this difference.` : '',
    unpriced ? `${unpriced} point${unpriced === 1 ? '' : 's'} of the remark ${unpriced === 1 ? 'names' : 'name'} no amount.` : '',
  ].filter(Boolean);
  const hint = hints.length ? hints.join(' ') : undefined;

  const named = bad.filter((r) => r.said !== null);
  if (!named.length) {
    const some = rows.some((r) => r.ok);
    if (!some) return { status: 'unclear', rows, hint, short: 'Remark: check by hand', text: `The figures in the remark (${items.concat(totals).slice(0, 4).map((f) => tallyMoney(f.amount)).join(', ')}) could not be placed against ${list(bad)}. Check by hand.` };
    return { status: 'partly', rows, hint, short: `Remark leaves ${tallyMoney(Math.max(...bad.map((r) => Math.abs(r.diff))))}`, text: `${rows.filter((r) => r.ok).map((r) => HEAD_LABEL[r.head]).join(', ')} tallied. The remark gives no figure for ${list(bad)}.` };
  }

  const figs = items.filter((f) => f.tag !== 't' || line.hasTaxable);
  const sure = figs.length > 0 && figs.every((f) => f.strong) && !(values.length && !line.hasTaxable && !named.some((r) => own(r.head).length));
  // One plain figure cannot say which of two differing heads it is for.
  const oneForMany = !rows.some((r) => r.ok) && bad.length > 1 && !named.some((r) => own(r.head).length) && !left.length;
  if (!sure && !left.length && !offTotal) {
    return { status: 'unclear', rows, hint, short: 'Remark: check by hand', text: `The figures in the remark (${figs.concat(values, totals).filter((f, i, l) => l.indexOf(f) === i).slice(0, 4).map((f) => tallyMoney(f.amount)).join(', ')}) could not be read with certainty against ${list(bad)}. Check by hand.` };
  }
  if (oneForMany) {
    const s = named[0].said ?? 0;
    return { status: 'differs', rows, hint, short: 'Remark does not tally', text: `The remark comes to ${tallyMoney(s)}; the difference is ${list(bad)}. No head tallies with it.` };
  }
  // Close to the tax on the figure at a GST rate ("RCM amt 6000", 540 each against 537): say that, not 6,000 against 537.
  const near = named.length === 1 && named[0].head !== 't' && !own(named[0].head).length ? named[0] : null;
  if (near) {
    const base = near.said ?? 0;
    const half = near.head === 'i' ? 1 : 0.5;
    const rate = RATES.find((r) => Math.abs((base * r * half) / 100 - Math.abs(near.diff)) <= Math.abs(near.diff) * 0.03);
    if (rate) {
      const tax = r2((base * rate * half) / 100);
      near.said = tax;
      near.left = r2(Math.abs(near.diff) - tax);
      if (Math.abs(near.left) <= Math.min(min, Math.abs(near.diff) / 20)) {
        near.ok = true;
        near.left = 0;
        if (rows.every((r) => r.ok)) return { status: 'tallies', rows, short: 'Remark tallies', text: 'The remark tallies: the tax on the value it names is the difference.' };
      }
    }
  }
  const worst = named.reduce((p, q) => (Math.abs(q.left) > Math.abs(p.left) ? q : p));
  const each = named.map((r) => `${rows.length > 1 || r.head !== 't' ? `${HEAD_LABEL[r.head]}: ` : ''}the remark comes to ${tallyMoney(r.said ?? 0)}, the difference is ${tallyMoney(Math.abs(r.diff))}, ${r.left > 0 ? `${tallyMoney(r.left)} not explained` : `${tallyMoney(-r.left)} too much`}`);
  const silent = bad.filter((r) => r.said === null);
  return {
    status: rest && named.every((r) => r.left > 0) ? 'partly' : 'differs', rows, hint,
    short: worst.left > 0 ? `Remark short by ${tallyMoney(worst.left)}` : `Remark over by ${tallyMoney(-worst.left)}`,
    text: `${each.join('; ')}${rest ? ', which the remark explains without an amount' : ''}.${silent.length ? ` No figure is given for ${list(silent)}.` : ''}`.replace(/^the/, 'The'),
  };
}

/** Statuses a person should look at. A remark with no amount is only said, never warned about. */
export const tallyNeedsLook = (t: RemarkTally | null | undefined): boolean => !!t && (t.status === 'differs' || t.status === 'partly');

/** What a difference line needs for its tally: its own figures, or what is left of them to explain. */
export interface TallySource extends TallyLine {
  key: string;
  explained?: { residual: ValTax; mayWrite?: ValTax };
  bvp?: { residual: ValTax; covered: boolean; autoOffset?: string; askedOn?: string };
  justification: { text: string } | null;
}

/**
 * A line's tally with `remark` (the saved reason unless a draft is given). A total whose months or rows explain part of
 * it, and 12F with 12B explained by the working, are tallied with what is left; a remark that speaks of the whole
 * difference tallies too.
 */
export function tallyLine(d: TallySource, tolerance: number, remark?: string | null): RemarkTally | null {
  if (remark !== undefined && remark !== null) return readLine(d, tolerance, remark);
  // The saved reason of one computed line never changes: every screen reads it once.
  const had = cache.get(d);
  if (had && had.tolerance === tolerance) return had.tally;
  const tally = readLine(d, tolerance, d.justification?.text);
  cache.set(d, { tolerance, tally });
  return tally;
}

const cache = new WeakMap<TallySource, { tolerance: number; tally: RemarkTally | null }>();

function readLine(d: TallySource, tolerance: number, text: string | undefined): RemarkTally | null {
  if (d.bvp?.autoOffset || (d.bvp?.covered && d.bvp.askedOn)) return null;
  const rest = d.explained?.residual ?? d.bvp?.residual;
  const line = (diff: ValTax): TallyLine => ({ diff, hasTax: d.hasTax, hasTaxable: d.hasTaxable, takenOff: d.takenOff });
  const whole = tallyRemark(text, line(d.diff), tolerance);
  if (!rest) return whole;
  const part = tallyRemark(text, line(rest), tolerance);
  // 14T: the remark may name the ITC claimed next FY too, which is not asked for (docs §84).
  const may = d.explained?.mayWrite && part?.status !== 'tallies' ? tallyRemark(text, line(d.explained.mayWrite), tolerance) : null;
  if (may && (may.status === 'tallies' || !part)) return may;
  if (!part) return whole?.status === 'tallies' ? whole : null;
  return part.status !== 'tallies' && whole?.status === 'tallies' ? whole : part;
}

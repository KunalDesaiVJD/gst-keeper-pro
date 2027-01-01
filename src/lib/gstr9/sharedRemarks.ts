/**
 * One remark for one difference, shown wherever that difference appears (Kunal, 30 Dec 2026: "whenever there is similar
 * difference, a remark should be auto populated everywhere once entered at 1 place"; docs/GSTR9_9C_WORKINGS.md §55).
 *
 * Nothing is copied: a line with no remark of its own READS the one written on the line that holds the same money, so it
 * is typed once, edited once, and nothing is written to a locked working. What counts as the same money:
 *  - both lines are views of one comparison (VIEW below: output tax and RCM, input tax, turnover, one head of Table 9,
 *    one typed-over row's CGST and SGST), one of them being the whole of it, and
 *  - the difference is the same on every head, the same way round, within the tolerance.
 * An equal amount anywhere else is only offered (`sameAmountRemarks`), never filled.
 *
 * What a shared remark never does: replace a person's own remark; close a books-vs-portal or ITC line whose own rules do
 * not accept its disposition (`check`); count a DRC-03 a second time (the line it was written on carries it); or take the
 * assistant's ready words into GSTR-9C (`Justification.ready`).
 */
import type { DiffLine, StepKey } from './engine';
import { dispositionOf, partDiffs, splitOf } from './bvpRule';
import { GSTR9C_LINKED_REASONS, isGstr9cLine, sameReason } from './linkedReasons';
import { otherSides } from './otherSide';
import { figuresIn } from './remarkTally';
import { hasBlanks } from './remarkBlanks';
import { remarkStop } from './remarkRules';
import { reasonClaimedNext, reasonGivenUp, reasonPaidBack } from './c9Itc12';
import { cleanReasonText } from './reasonText';
import { followsOthers, isResult, sameTypedMatter, TAX_HEADS, trace, type Atom, type Traced } from './causeTrace';
import { isDeductedLine } from './sameMoney';
import type { BvpDisposition, BvpSplitPart, Justification, ValTax } from './types';

export interface SharedSource {
  /** The line the remark is written on. */
  key: string;
  label: string;
  step: StepKey;
  text: string;
  by: string | null;
}

export interface SharedRemark {
  sources: SharedSource[];
  /** The line needs nothing more. False: the words are shown, but this line still asks (its own reason to pick, or a head not covered). */
  closes: boolean;
  /** Why the line still asks, in words. */
  why?: string;
  /** The words explain a part of this line's difference only. */
  partial?: true;
  /** What happened, as said on the source, where it can be picked here too. */
  disposition?: BvpDisposition;
  split?: BvpSplitPart[];
  /** Asked once, on the sources: they are open too, and this line reads the answer given there (causeTrace.ts, docs §67). */
  waits?: true;
  /** Found through the figures, not on the line that shows the same comparison. */
  traced?: true;
  /** The heads the sources explain, where they explain only some (`partial`). */
  heads?: string;
  /** This line is the other side of a move the source explains: another row of Tables 4 / 5, or another month (otherSide.ts, docs §66). */
  other?: 'row' | 'month';
  /** Several reasons of the source, less what this line's form reports in a row of its own: the words it reads (docs §86). */
  words?: string;
  /** Those reasons with their amounts, on this line's own side. */
  parts?: Array<{ disposition: BvpDisposition; amount: ValTax }>;
  /** `parts` are the whole difference, what 12C reports included. */
  whole?: true;
}

/** A remark read from the other side of a move; the source lines are filled in by shareRemarks, once every line is there. */
export const otherSideOf = (keys: string[], other: 'row' | 'month'): SharedRemark => ({
  sources: keys.map((key) => ({ key, label: key, step: 'gstr9' as StepKey, text: '', by: null })), closes: true, other,
  disposition: other === 'row' ? 'wrong_row' : 'timing',
});

const TAX = ['i', 'c', 's', 'x'] as const;
const MONTH = /^(dto|dti|rcm)\.(apr|may|jun|jul|aug|sep|oct|nov|dec|jan|feb|mar)$/;

interface View {
  /** The comparison. */
  family: string;
  /** Which part of it; 'whole' = all the parts together. */
  part: string;
  /** One month or one table row: two of these are different money even when the amounts agree. */
  slice?: boolean;
  /** +1: the line reads books − return; −1: return − books. */
  dir: 1 | -1;
}

/** Which comparison a line is a view of; null = none, so its remark is only ever offered. */
export function viewOf(key: string): View | null {
  const m = MONTH.exec(key);
  if (/^(dto|rcm)\./.test(key)) {
    if (key === 'dto.pl') return { family: 'output', part: 'pl', dir: 1 };
    if (!m && !/^(dto\.year|rcm\.(year|annual))$/.test(key)) return null;
    return { family: 'output', part: key.startsWith('dto') ? 'out' : 'rcm', slice: !!m, dir: 1 };
  }
  if (key === 'out.total') return { family: 'output', part: 'out', dir: 1 };
  if (/^out\.(?!portal$)/.test(key)) return { family: 'output', part: 'out', slice: true, dir: isDeductedLine(key) ? -1 : 1 };
  if (key === 'ann1.income' || key === 'ann1.paid' || key === 'g9.4n9') return { family: 'output', part: 'whole', dir: 1 };
  if (key === 'gstr9c.9R') return { family: 'output', part: 'whole', dir: -1 };
  if (key === 'dti.year' || (m && m[1] === 'dti')) return { family: 'itc', part: 'books', slice: !!m, dir: 1 };
  if (key === 'itc.books') return { family: 'itc', part: 'books', dir: -1 };
  if (key === 'purchases.dt') return { family: 'itc', part: 'pl', dir: 1 };
  if (key === 'gstr9c.12F' || key === 'gstr9c.14T') return { family: 'itc', part: 'whole', dir: -1 };
  if (key === 'gstr9c.5R' || key === 'gstr9c.7G') return { family: 'turnover', part: 'whole', dir: -1 };
  if (key === 'sales.audit') return { family: 'turnover', part: 'audit', dir: 1 };
  if (key === 'gstr9c.builder.5A') return { family: 'turnover', part: 'advance', dir: 1 };
  const t9 = /^(?:g9\.t9|typed\.t9payable)\.(igst|cgst|sgst|cess)$/.exec(key);
  if (t9) return { family: `t9.${t9[1]}`, part: 'whole', dir: 1 };
  // The CGST and the SGST of one row typed over the portal's figure.
  const row = /^(typed\..+)\.[cs]$/.exec(key);
  if (row) return { family: row[1], part: 'whole', dir: 1 };
  return null;
}

/** What the line's remark speaks for. */
const leftOf = (d: DiffLine): ValTax => d.explained?.residual ?? d.bvp?.residual ?? d.diff;
const own = (d: DiffLine): string => d.justification?.text?.trim() ?? '';
const biggest = (d: Pick<DiffLine, 'hasTax' | 'hasTaxable'>, v: ValTax): number =>
  Math.max(d.hasTax ? Math.max(...TAX.map((h) => Math.abs(v[h]))) : 0, d.hasTaxable ? Math.abs(v.t) : 0);

/** The two lines are one comparison, seen at two places (figures apart). */
function sameComparison(a: string, b: string): { a: View; b: View } | null {
  const x = viewOf(a);
  const y = viewOf(b);
  if (!x || !y || a === b || x.family !== y.family) return null;
  if (x.slice && y.slice) return null;
  if (x.part !== y.part && x.part !== 'whole' && y.part !== 'whole') return null;
  return { a: x, b: y };
}

/** Line `a` (its difference `av`) and line `b` hold the same money: one comparison, the same amount on every head, the same way round. */
export function sameMoney(a: DiffLine, av: ValTax, b: DiffLine, bv: ValTax, tolerance: number): boolean {
  const v = sameComparison(a.key, b.key);
  if (!v) return false;
  const tol = tolerance + 1e-9;
  const near = (h: keyof ValTax) => Math.abs(v.a.dir * av[h] - v.b.dir * bv[h]) <= tol;
  if (a.hasTax !== b.hasTax) return false;
  if (a.hasTax && !TAX.every(near)) return false;
  // A value one line shows and the other cannot is not explained by it.
  if (a.hasTaxable && b.hasTaxable ? !near('t') : a.hasTaxable && Math.abs(av.t) > tol) return false;
  return biggest(a, av) > tol && biggest(b, bv) > tol;
}

/** A remark that holds: written, for the figures as they are, and accepted by its own line. */
const stands = (d: DiffLine): boolean => !!own(d) && !hasBlanks(own(d)) && !d.stale && !d.open && !d.informational
  && !(d.optional && !!d.bvp?.problem) && (d.requiresReason || biggest(d, leftOf(d)) > 0.004);

const sourceOf = (d: DiffLine): SharedSource => ({ key: d.key, label: d.label, step: d.step, text: own(d), by: d.justification?.by ?? null });
const unique = (list: SharedSource[]): SharedSource[] => list.filter((s, k) => list.findIndex((x) => x.key === s.key || sameReason(x.text, s.text)) === k);

/** The remarks behind a line the engine already closed by others: the year's months, the rows of a total, the line that asks for the same tax. */
function behind(d: DiffLine, diffs: DiffLine[], tol: number, seen: Set<string> = new Set()): SharedSource[] {
  if (!d.bvp || seen.has(d.key)) return [];
  seen.add(d.key);
  const on = d.bvp.askedOn;
  const under = on === 'dto.year' ? /^(dto\.year|rcm\.(year|annual))$/
    : on ? new RegExp(`^${on.replace('.', '\\.')}$`)
      : /^(dto|dti|rcm)\.year$/.test(d.key) ? new RegExp(`^${d.key.slice(0, 3)}\\.(?!year$)`)
        : d.key === 'out.total' ? /^out\.(?!total$|portal$)/
          : d.key === 'ann1.income' ? /^(out\.(?!total$|portal$)|rcm\.(year|annual)$)/ : null;
  if (!under || (!on && !d.bvp.covered)) return [];
  // Only what speaks for a head this line differs on.
  const touches = (x: DiffLine) => (d.hasTaxable && x.hasTaxable && Math.abs(d.diff.t) > tol && Math.abs(x.diff.t) > tol)
    || TAX.some((h) => Math.abs(d.diff[h]) > tol && Math.abs(x.diff[h]) > tol);
  return unique(diffs.filter((x) => under.test(x.key) && touches(x)).flatMap((x) => (stands(x) ? [sourceOf(x)] : behind(x, diffs, tol, seen))));
}

/** The line's name without what it compares ("… (4B): books vs GSTR-9"). */
const shortLabel = (label: string): string => label.replace(/: books vs (GSTR-9|GSTR-3B|3B|portal)$/i, '');

/** What this line is to the source of its remark, in its own words; '' unless it is the other side of a move. */
export function otherSideWords(s: Pick<SharedRemark, 'sources' | 'other'> | null | undefined): string {
  if (!s?.other) return '';
  const names = s.sources.map((x) => shortLabel(x.label));
  const of = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} together` : names[0];
  return s.other === 'row' ? `Reported in another row: the same amount sits in ${of}.` : `Evens out within the year: the same amount, the other way round, is in ${of}.`;
}

/** Where a line that only shows other lines' differences again is answered. */
export function waitsWords(s: Pick<SharedRemark, 'sources'>): string {
  const names = s.sources.map((x) => shortLabel(x.label));
  const from = names.length > 1 ? `${names.slice(0, -1).join('; ')} and ${names[names.length - 1]}` : names[0];
  return `The same difference as ${from}. Answer it there once and this line closes by itself.`;
}

/** The lines that read the answer given on this one, or will once it is given. */
export const answersToo = (diffs: DiffLine[], key: string): DiffLine[] =>
  diffs.filter((x) => x.key !== key && x.shared && (x.shared.waits || (x.shared.closes && x.requiresReason === false)) && x.shared.sources.some((s) => s.key === key));

/** The remark's words, each with its line when there are several. */
export function sharedText(s: Pick<SharedRemark, 'sources' | 'other' | 'waits' | 'words'> | null | undefined): string {
  if (!s?.sources.length) return '';
  if (s.words) return s.words;
  if (s.waits) return waitsWords(s);
  if (s.other) return [otherSideWords(s), sharedText({ sources: s.sources })].join(' ');
  if (s.sources.length === 1) return s.sources[0].text;
  return s.sources.map((x) => `${x.label}: ${x.text}`).join('\n');
}

/** On paper: the words, and where they were entered. '' for a line that waits, which has none yet. */
export function sharedOnPaper(s: SharedRemark | null | undefined, ready: string, where: boolean): string {
  if (!s) return '';
  if (s.waits) return waitsWords(s);
  const notes = [s.partial ? (s.heads ? `explains ${s.heads}` : 'part of the difference') : '', where ? `entered on ${sharedFrom(s)}` : ''].filter(Boolean).join(', ');
  return `${sharedText(s)}${ready}${notes ? ` (${notes})` : ''}`;
}

/** Where the remark was entered, for "Entered on …". */
export const sharedFrom = (s: Pick<SharedRemark, 'sources'>): string => s.sources.map((x) => x.label).join('; ');

export interface ShareInput {
  tolerance: number;
  financialYear: string;
  /** The books-vs-portal rules of the line for a reason given on another line; null = they accept it. */
  check: (d: DiffLine, j: Pick<Justification, 'text' | 'disposition' | 'split'>) => string | null;
  /** The words may not stand on this GSTR-9C line (remarkRules.ts, docs §84). */
  stopped?: (key: string, text: string) => boolean;
  /** The GSTR-9C reasons tables as typed. */
  tableText: (key: string) => string;
}

/**
 * Gives every line with no remark of its own the remark of the same money (`d.shared`), and closes those whose own
 * rules accept it. Runs once over the lines as the engine judged them; a line closed here is never a source itself, so
 * the answer does not depend on the order of the lines.
 */
export function shareRemarks(diffs: DiffLine[], opts: ShareInput): void {
  shareSame(diffs, opts);
  shareTraced(diffs, opts);
}

/** The same difference, seen at two places. */
function shareSame(diffs: DiffLine[], opts: ShareInput): void {
  const tol = opts.tolerance;
  // The other side of a move (docs §66): rows were matched as the lines were judged; the months of one comparison here.
  (['dto', 'dti', 'rcm'] as const).forEach((side) => {
    const months = diffs.filter((d) => d.optional && d.bvp && MONTH.exec(d.key)?.[1] === side);
    const { fills, mate } = otherSides(months.map((d) => {
      const timing = own(d) && stands(d) ? partDiffs(d.justification, leftOf(d)).find((p) => p.disposition === 'timing') : undefined;
      return { key: d.key, left: { ...leftOf(d), ...(timing?.diff ?? {}) }, marked: !!timing, blank: !own(d) };
    }), tol);
    months.forEach((d) => {
      const from = fills.get(d.key);
      if (from) d.shared = otherSideOf(from, 'month');
      else if (mate.has(d.key)) d.bvp!.otherRow = mate.get(d.key);
    });
  });
  diffs.forEach((d) => {
    if (d.shared?.other) d.shared = { ...d.shared, sources: d.shared.sources.flatMap((s) => diffs.filter((x) => x.key === s.key).map(sourceOf)) };
  });
  const plan = diffs.map((d): SharedRemark | null => {
    if (d.shared || own(d) || d.mustTie || d.informational || d.bvp?.autoOffset || d.key === 'pay.balance') return null;
    const is9c = isGstr9cLine(d.key);
    if (is9c && opts.tableText(d.key).trim()) return null;
    const closed = behind(d, diffs, tol);
    if (closed.length && !d.requiresReason) return { sources: closed, closes: true };
    const mine = leftOf(d);
    const found = diffs.flatMap((s) => {
      if (s.key === d.key || !sameComparison(d.key, s.key)) return [];
      const direct = stands(s);
      if (is9c && direct && s.justification?.ready) return [];
      const sources = direct ? [sourceOf(s)] : own(s) ? [] : behind(s, diffs, tol);
      if (!sources.length) return [];
      if (is9c && sources.some((x) => diffs.find((y) => y.key === x.key)?.justification?.ready)) return [];
      if (is9c && sources.some((x) => opts.stopped?.(d.key, x.text))) return [];
      if (!sameMoney(d, mine, s, direct ? leftOf(s) : s.diff, tol)) return [];
      const j = sources.length === 1 ? diffs.find((x) => x.key === sources[0].key)?.justification ?? null : null;
      const text = sharedText({ sources });
      const disposition = dispositionOf(j);
      const split = splitOf(j);
      // A month whose year's total asks is never open by itself: nothing to close, the words are shown.
      const why = !d.bvp || !d.requiresReason ? null : opts.check(d, { text, disposition, split });
      return [{ s, r: { sources, closes: !why, ...(why ? { why } : {}), ...(disposition ? { disposition } : {}), ...(split ? { split } : {}) } satisfies SharedRemark }];
    });
    // One that closes the line first; then one of the same return; then the whole before a month or a row.
    const rank = (x: (typeof found)[number]) => (x.r.closes ? 0 : 4) + (isGstr9cLine(x.s.key) === is9c ? 0 : 2) + (viewOf(x.s.key)?.slice ? 1 : 0);
    const best = found.length ? found.reduce((a, b) => (rank(b) < rank(a) ? b : a)).r : null;
    if (closed.length && !best?.closes) return { sources: closed, closes: false, partial: true, why: 'It explains a part of this difference. The rest still needs its reason.' };
    return best;
  });
  diffs.forEach((d, k) => {
    const s = plan[k];
    if (!s) return;
    d.shared = s;
    if (!s.closes || !d.requiresReason) return;
    d.requiresReason = false;
    d.open = false;
    delete d.remarkMissing;
    if (d.bvp) { d.bvp.problem = null; d.untied = false; }
  });
}

/** The heads a remark does not reach, with their amounts: what is still asked, in figures. */
const restWords = (d: DiffLine, said: Array<keyof ValTax>): string => (Object.keys(HEAD_WORD) as Array<keyof ValTax>)
  .filter((h) => !said.includes(h) && (h === 't' ? d.hasTaxable : d.hasTax) && Math.abs(leftOf(d)[h]) > 0.004)
  .map((h) => `${HEAD_WORD[h]} ${Math.abs(leftOf(d)[h]).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(', ');

const HEAD_WORD = { t: 'value', i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;

function closeLine(d: DiffLine): void {
  d.open = false;
  d.stale = false;
  delete d.remarkMissing;
  if (d.bvp) { d.bvp.problem = null; d.untied = false; }
}

/**
 * 12F and 14T net what the ITC reason says with what the form reports by itself: ITC claimed or reversed next FY is 12C,
 * last year's is 12B. So the person's reason on 7J vs books (or the year's input total) is read part by part, those rows
 * are left out, and what remains must come to the line on every head (Kunal, 1 Jan 2027; docs §86). 14T has no row for
 * 12C, so there the whole reason may be the whole of 14T. The words are the person's own where this table takes them,
 * else they say what the person picked, with its amounts; never the assistant's. Nothing is carried that does not add up.
 */
function carryNetted(d: DiffLine, diffs: DiffLine[], opts: ShareInput): SharedRemark | null {
  if (d.key !== 'gstr9c.12F' && d.key !== 'gstr9c.14T') return null;
  const left = leftOf(d);
  const in12C = d.key === 'gstr9c.14T' ? (d.explained?.parts ?? []).filter((p) => p.where === '12C') : [];
  const full = Object.fromEntries(TAX.map((h) => [h, left[h] + in12C.reduce((a, p) => a + p.amount[h], 0)])) as Record<(typeof TAX)[number], number>;
  const stops = (text: string) => !!opts.stopped?.(d.key, text);
  for (const key of ['itc.books', 'dti.year']) {
    const s = diffs.find((x) => x.key === key);
    if (!s || !stands(s)) continue;
    const turn = key === 'itc.books' ? 1 : -1;
    const all = partDiffs(s.justification, leftOf(s)).map((p) => ({
      disposition: p.disposition!, amount: { t: 0, ...Object.fromEntries(TAX.map((h) => [h, turn * (p.diff[h] ?? 0)])) } as ValTax,
    }));
    if (!all.every((p) => p.disposition && ['t12', 't13', 'prev6a1', 'lapsed', 'drc03'].includes(p.disposition))) continue;
    const rest = all.filter((p) => p.disposition === 'lapsed' || p.disposition === 'drc03');
    // ITC below the books is given up, above them paid back; the other way round the words would be wrong.
    if (!rest.length || !rest.every((p) => TAX.every((h) => (p.disposition === 'lapsed' ? p.amount[h] <= opts.tolerance : p.amount[h] >= -opts.tolerance)))) continue;
    const comesTo = (parts: typeof all, v: Record<(typeof TAX)[number], number>) => TAX.every((h) => Math.abs(v[h] - parts.reduce((a, p) => a + p.amount[h], 0)) <= opts.tolerance + 1e-9);
    const whole = d.key === 'gstr9c.14T' && comesTo(all, full);
    if (!whole && !comesTo(rest, left)) continue;
    const src = sourceOf(s);
    const say = (p: (typeof all)[number]): string | null => {
      if (p.disposition === 'lapsed') return reasonGivenUp(p.amount, opts.financialYear);
      if (p.disposition === 'drc03') return reasonPaidBack(p.amount, opts.financialYear);
      const next = whole && p.disposition === 't13' ? reasonClaimedNext(p.amount, opts.financialYear) : null;
      return next && !stops(next) ? next : null;
    };
    const words = whole && !s.justification?.ready && !stops(src.text) ? src.text : all.map(say).filter(Boolean).join('\n');
    if (words) return { sources: [src], closes: true, traced: true, words, parts: whole ? all : rest, ...(whole ? { whole: true as const } : {}) };
  }
  return null;
}

/**
 * The same cause further down the figures (causeTrace.ts, docs §67). A line that still asks reads the remark of the line
 * its difference comes from; of several that add up to it; or, for a part of its heads, of the one that explains them,
 * and then asks for the rest alone. Where the cause is itself still open it is asked there, once, and this line waits.
 */
function shareTraced(diffs: DiffLine[], opts: ShareInput): void {
  const tol = opts.tolerance;
  // 12F / 14T with words of their own: the reason given on ITC reco is offered in their place, stopped or not (docs §87).
  diffs.forEach((d) => {
    const mine = own(d);
    if (!mine || !d.requiresReason) return;
    const n = carryNetted(d, diffs, opts);
    if (n?.words && !sameReason(n.words, mine)) d.instead = { words: n.words, sources: n.sources };
  });
  type Src = { line: DiffLine; sources: SharedSource[]; standing: boolean };
  const lineOf = (key: string) => diffs.find((d) => d.key === key);
  const isReady = (sources: SharedSource[]) => sources.some((x) => lineOf(x.key)?.justification?.ready);
  /** Explained differences: a line's own remark (and each reason of a split by itself), and a line closed by another's. */
  const standing = (): Array<Atom<Src>> => diffs.flatMap((s): Array<Atom<Src>> => {
    const base = { key: s.key, hasTax: s.hasTax, hasTaxable: s.hasTaxable, month: !!MONTH.test(s.key) };
    if (stands(s)) {
      const from: Src = { line: s, sources: [sourceOf(s)], standing: true };
      const whole = { ...base, amount: leftOf(s), from };
      const parts = splitOf(s.justification) ? partDiffs(s.justification, leftOf(s)).map((p) => ({ ...base, amount: p.diff as ValTax, part: true as const, from })) : [];
      return [whole, ...parts];
    }
    if (!own(s) && !s.open && s.shared?.closes && !s.shared.partial) {
      return [{ ...base, amount: s.bvp?.covered ? s.diff : leftOf(s), from: { line: s, sources: s.shared.sources, standing: true } }];
    }
    return [];
  });
  const rank = (d: DiffLine) => (a: Atom<Src>) => (a.month ? 4 : 0) + (a.part ? 2 : 0) + (isGstr9cLine(a.key) === isGstr9cLine(d.key) ? 0 : 1);
  const allowed = (d: DiffLine, a: Atom<Src>) => a.key !== d.key && !(isGstr9cLine(d.key) && a.from.standing && isReady(a.from.sources))
    && !(a.from.standing && isGstr9cLine(d.key) && a.from.sources.some((x) => opts.stopped?.(d.key, x.text)))
    && !a.from.sources.some((x) => x.key === d.key);
  const find = (d: DiffLine, atoms: Array<Atom<Src>>): Traced<Src> | null => {
    const r = rank(d);
    const usable = atoms.filter((a) => allowed(d, a));
    return trace({ key: d.key, left: leftOf(d), hasTax: d.hasTax, hasTaxable: d.hasTaxable },
      usable.map((a, k) => ({ a, k })).sort((x, y) => r(x.a) - r(y.a) || x.k - y.k).map((x) => x.a), tol, isDeductedLine);
  };
  const words = (t: Traced<Src>) => unique(t.atoms.flatMap((a) => a.from.sources));

  // Each round lets a line closed in the one before carry on (Table 4 row, Annexure-1, 4N vs Table 9, GSTR-9C).
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    const atoms = standing();
    diffs.forEach((d) => {
      if (!d.open || d.mustTie || d.informational || d.optional || d.key === 'pay.balance') return;
      const mine = own(d);
      if (d.blanks || d.stopped) return;
      const is9c = isGstr9cLine(d.key);
      // A person's words on GSTR-9C go to the form as written: they are checked again by a person when the figures move.
      if (is9c && (mine || opts.tableText(d.key).trim())) return;
      if (d.key === 'itc.books' && !mine) {
        // Reversed in the GSTR-3B under Rules 38, 42, 43 or s.17(5) (checked there against its 4B): nothing is claimed above the books.
        const s = diffs.find((x) => /^dti\./.test(x.key) && stands(x) && dispositionOf(x.justification) === 'rev3b' && sameMoney(d, leftOf(d), x, leftOf(x), tol));
        if (s && TAX_HEADS.every((h) => leftOf(d)[h] <= tol)) { d.shared = { sources: [sourceOf(s)], closes: true, traced: true }; closeLine(d); d.requiresReason = false; changed = true; }
        return;
      }
      if (d.key.startsWith('typed.') && !mine) {
        const s = diffs.find((x) => stands(x) && sameTypedMatter(d.key, biggest(d, leftOf(d)), x.key, biggest(x, leftOf(x)), tol));
        if (s) { d.shared = { sources: [sourceOf(s)], closes: true, traced: true }; closeLine(d); d.requiresReason = false; changed = true; return; }
      }
      const t = find(d, atoms);
      const netted = t?.whole ? null : carryNetted(d, diffs, opts);
      if (netted) { d.shared = netted; d.requiresReason = false; closeLine(d); changed = true; return; }
      if (!t) return;
      const sources = words(t);
      const text = sharedText({ sources });
      const one = t.atoms.length === 1 ? t.atoms[0] : null;
      const disposition = /^g9\.t5\./.test(d.key) ? 'value_only' as const : one && !one.part ? dispositionOf(lineOf(sources[0].key)?.justification) : undefined;
      // What a cause closed by its own rules did with the tax holds for every line that only shows it again.
      const settled = !d.bvp || (isResult(d.key) && t.atoms.every((a) => !!a.from.line.bvp));
      if (t.whole) {
        if (mine && !d.stale) return;
        const why = settled ? null : opts.check(d, { text, disposition });
        if (why) {
          if (!d.shared && !mine) d.shared = { sources, closes: false, traced: true, why, ...(disposition ? { disposition } : {}) };
          return;
        }
        d.shared = { sources, closes: true, traced: true, ...(disposition ? { disposition } : {}) };
        if (!mine) d.requiresReason = false;
        closeLine(d);
        changed = true;
        return;
      }
      if (!settled || d.shared?.partial) return;
      const heads = t.heads.map((h) => HEAD_WORD[h]).join(', ');
      const part = { sources, partial: true as const, traced: true as const, heads };
      if (!d.bvp) { if (!mine) d.shared = { ...part, closes: false, why: `It explains ${heads}. Still to explain: ${restWords(d, t.heads)}.` }; return; }
      // The rest is what this line still asks.
      const residual = { ...d.bvp.residual };
      t.heads.forEach((h) => { residual[h] = 0; });
      const rest = { ...d, bvp: { ...d.bvp, residual } };
      const why = mine && !d.stale ? opts.check(rest, { text: mine, disposition: dispositionOf(d.justification), split: splitOf(d.justification) }) : 'It needs a reason.';
      if (why && mine) return;
      d.bvp.residual = residual;
      if (!why) { d.shared = { ...part, closes: true }; closeLine(d); changed = true; return; }
      d.shared = { ...part, closes: false, why: `It explains ${heads}. The rest still needs its reason.` };
    });
    if (!changed) break;
  }

  // Still open, and only showing again what an earlier line asks: asked there, once.
  const asked: Array<Atom<Src>> = [];
  const known = standing();
  diffs.forEach((d) => {
    if (!d.open || d.mustTie || d.informational || d.optional) return;
    const mine = own(d) || (isGstr9cLine(d.key) && opts.tableText(d.key).trim());
    const t = !mine && !d.blanks && !d.stopped && followsOthers(d.key) ? find(d, [...known, ...asked]) : null;
    // A tax line closes only by an answer that says what happened to the tax, so it waits for no other kind.
    if (t?.whole && t.atoms.some((a) => !a.from.standing) && (!d.bvp || t.atoms.every((a) => !!a.from.line.bvp))) {
      const at = t.atoms.filter((a) => !a.from.standing).flatMap((a) => a.from.sources);
      d.shared = { sources: at.filter((s, k) => at.findIndex((x) => x.key === s.key) === k), closes: false, waits: true };
      d.open = false;
      d.untied = false;
      delete d.remarkMissing;
      return;
    }
    asked.push({ key: d.key, hasTax: d.hasTax, hasTaxable: d.hasTaxable, month: false, amount: leftOf(d), from: { line: d, sources: [{ ...sourceOf(d), text: '' }], standing: false } });
  });
}

/** The text a GSTR-9C reasons table reads from the same difference elsewhere, in the characters the form takes; '' when it has its own, or none. */
export function sharedTableText(diffs: DiffLine[], key: string): string {
  const d = diffs.find((x) => x.key === key);
  return GSTR9C_LINKED_REASONS[key] && d?.shared?.closes ? cleanReasonText(sharedText(d.shared)) : '';
}

/**
 * Other lines whose own remark is the same words for the same money (typed twice before 30 Dec 2026): changing one
 * changes them too. The assistant's ready words never reach a GSTR-9C line.
 */
export function twinLines(diffs: DiffLine[], key: string, tolerance: number, ready: boolean): DiffLine[] {
  const d = diffs.find((x) => x.key === key);
  if (!d || !own(d)) return [];
  return diffs.filter((x) => x.key !== key && sameReason(own(x), own(d)) && sameMoney(d, d.diff, x, x.diff, tolerance)
    && !(ready && isGstr9cLine(x.key)));
}

export interface Offer { /** The remark names this difference's amount, among others. */ names?: true; key: string; label: string; text: string; disposition?: BvpDisposition; split?: BvpSplitPart[]; /** Certainly the same money. */ same: boolean }

/** The remark names the whole difference of the line in figures, to the rupee. */
function namesAmount(text: string, d: DiffLine): boolean {
  const heads = [...(d.hasTaxable ? [d.diff.t] : []), ...(d.hasTax ? TAX.map((h) => d.diff[h]) : [])].map(Math.abs).filter((v) => v >= 1000);
  const big = Math.max(0, ...heads);
  return big > 0 && figuresIn(text).some((f) => Math.abs(f.amount - big) <= 1);
}

/**
 * Remarks on lines with the same amount, for a person to use with one click (at most three). `same`: certainly the
 * same money, worded differently; else only the amount agrees.
 */
export function sameAmountRemarks(diffs: DiffLine[], d: DiffLine, tolerance: number, financialYear = ''): Offer[] {
  const tol = tolerance + 1e-9;
  if (d.mustTie || d.informational || d.key === 'pay.balance' || biggest(d, d.diff) <= tol) return [];
  const mine = own(d) || sharedText(d.shared);
  const agree = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= tol;
  const out: Offer[] = [];
  diffs.forEach((s) => {
    if (s.key === d.key || !stands(s) || sameReason(own(s), mine) || out.some((o) => sameReason(o.text, own(s)))) return;
    if (isGstr9cLine(d.key) && s.justification?.ready) return;
    if (remarkStop(d.key, own(s), financialYear)) return;
    const same = sameMoney(d, d.diff, s, s.diff, tolerance);
    const both = d.hasTax && s.hasTax ? TAX.every((h) => agree(d.diff[h], s.diff[h])) && TAX.some((h) => Math.abs(d.diff[h]) > tol)
      : d.hasTaxable && s.hasTaxable && agree(d.diff.t, s.diff.t) && Math.abs(d.diff.t) > tol;
    const names = !same && !both && namesAmount(own(s), d);
    if (!same && !both && !names) return;
    // Words about several amounts: what happened to this one is picked here.
    out.push({ key: s.key, label: s.label, text: own(s), ...(names ? { names: true as const } : { disposition: dispositionOf(s.justification), split: splitOf(s.justification) }), same });
  });
  return out.sort((a, b) => Number(b.same) - Number(a.same) || Number(!!a.names) - Number(!!b.names)).slice(0, 3);
}

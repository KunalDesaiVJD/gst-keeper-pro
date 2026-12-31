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
import { hasBlanks } from './remarkBlanks';
import { cleanReasonText } from './reasonText';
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
  /** This line is the other side of a move the source explains: another row of Tables 4 / 5, or another month (otherSide.ts, docs §66). */
  other?: 'row' | 'month';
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

/** The remark's words, each with its line when there are several. */
export function sharedText(s: Pick<SharedRemark, 'sources' | 'other'> | null | undefined): string {
  if (!s?.sources.length) return '';
  if (s.other) return [otherSideWords(s), sharedText({ sources: s.sources })].join(' ');
  if (s.sources.length === 1) return s.sources[0].text;
  return s.sources.map((x) => `${x.label}: ${x.text}`).join('\n');
}

/** Where the remark was entered, for "Entered on …". */
export const sharedFrom = (s: Pick<SharedRemark, 'sources'>): string => s.sources.map((x) => x.label).join('; ');

export interface ShareInput {
  tolerance: number;
  /** The books-vs-portal rules of the line for a reason given on another line; null = they accept it. */
  check: (d: DiffLine, j: Pick<Justification, 'text' | 'disposition' | 'split'>) => string | null;
  /** The GSTR-9C reasons tables as typed. */
  tableText: (key: string) => string;
}

/**
 * Gives every line with no remark of its own the remark of the same money (`d.shared`), and closes those whose own
 * rules accept it. Runs once over the lines as the engine judged them; a line closed here is never a source itself, so
 * the answer does not depend on the order of the lines.
 */
export function shareRemarks(diffs: DiffLine[], opts: ShareInput): void {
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

export interface Offer { key: string; label: string; text: string; disposition?: BvpDisposition; split?: BvpSplitPart[]; /** Certainly the same money. */ same: boolean }

/**
 * Remarks on lines with the same amount, for a person to use with one click (at most three). `same`: certainly the
 * same money, worded differently; else only the amount agrees.
 */
export function sameAmountRemarks(diffs: DiffLine[], d: DiffLine, tolerance: number): Offer[] {
  const tol = tolerance + 1e-9;
  if (d.mustTie || d.informational || d.key === 'pay.balance' || biggest(d, d.diff) <= tol) return [];
  const mine = own(d) || sharedText(d.shared);
  const agree = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= tol;
  const out: Offer[] = [];
  diffs.forEach((s) => {
    if (s.key === d.key || !stands(s) || sameReason(own(s), mine) || out.some((o) => sameReason(o.text, own(s)))) return;
    if (isGstr9cLine(d.key) && s.justification?.ready) return;
    const same = sameMoney(d, d.diff, s, s.diff, tolerance);
    const both = d.hasTax && s.hasTax ? TAX.every((h) => agree(d.diff[h], s.diff[h])) && TAX.some((h) => Math.abs(d.diff[h]) > tol)
      : d.hasTaxable && s.hasTaxable && agree(d.diff.t, s.diff.t) && Math.abs(d.diff.t) > tol;
    if (!same && !both) return;
    out.push({ key: s.key, label: s.label, text: own(s), disposition: dispositionOf(s.justification), split: splitOf(s.justification), same });
  });
  return out.sort((a, b) => Number(b.same) - Number(a.same)).slice(0, 3);
}

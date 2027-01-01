/**
 * One layout for every difference of GSTR-9 / 9C (Kunal, 1 Jan 2027: "cant we be more clear about each section of entire
 * 9/9c module"; docs/GSTR9_9C_WORKINGS.md §86): how much, why, and the one thing to do.
 *
 *  - `remarkView`: the difference as rows with amounts. What the form reports by itself, what a remark elsewhere explains,
 *    the parts of this line's own reason, and what is left.
 *  - `remarkVerdict`: of everything the checks say about a remark, the one that matters most.
 *
 * It reads the line as the engine left it and changes nothing: no figure, no remark and no stop depends on it. The desktop
 * box, the GSTR-9C tables, the lists and the phone all draw these two. Pure; no I/O.
 */
import type { DiffLine, Workings } from './engine';
import { BVP_LABEL, dispositionOf, isItcLine, isYearTotalLine, itcAbove, namesDrc03, partDiffs, splitOf } from './bvpRule';
import { isGstr9cLine } from './linkedReasons';
import { blanksWhy } from './remarkBlanks';
import { checkRemark, remarkStop, remarkTableOf } from './remarkRules';
import { isItcShown, itcWordsProblem, type ReasonPick } from './itcClaims';
import { tallyLine, tallyNeedsLook } from './remarkTally';
import type { BvpDisposition, BvpSplitPart, ValTax } from './types';

type Head = keyof ValTax;
const ALL: Head[] = ['t', 'i', 'c', 's', 'x'];
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface Cause {
  label: string;
  /** Where it is reported, or the line its remark was entered on. */
  where: string;
  amount: ValTax;
  /** form: reported in a row of its own; other: a remark on another line; own: a part of this line's reason. */
  by: 'form' | 'other' | 'own';
}

/** A column of the table: one head, or CGST and SGST where they are the same on every row. */
export interface ViewColumn { key: Head; label: string }

export interface RemarkView {
  diff: ValTax;
  causes: Cause[];
  /** What the causes do not explain. */
  left: ValTax;
  /** Something is left above the tolerance. */
  open: boolean;
  columns: ViewColumn[];
}

const shortName = (label: string) => label.replace(/^GSTR-9C (\d+[A-Z]).*$/, 'GSTR-9C $1').replace(/: books vs (GSTR-9|GSTR-3B|3B|portal)$/i, '');

export function remarkView(d: DiffLine, tolerance: number): RemarkView {
  const val = (v: Partial<ValTax>): ValTax => ({ t: v.t ?? 0, i: v.i ?? 0, c: v.c ?? 0, s: v.s ?? 0, x: v.x ?? 0 });
  const causes: Cause[] = (d.explained?.parts ?? []).filter((p) => !(d.shared?.whole && p.where === '12C')).map((p) => ({ label: p.label, where: p.where, amount: val(p.amount), by: 'form' }));
  const mine = !!d.justification?.text?.trim();
  const s = d.shared;
  const from = s ? [...new Set(s.sources.map((x) => shortName(x.label)))].join('; ') : '';
  const rest = d.explained?.residual ?? d.diff;
  const near = (a: ValTax, b: ValTax) => ALL.every((h) => Math.abs(a[h] - b[h]) <= 0.02);
  if (s?.parts) s.parts.forEach((p) => causes.push({ label: BVP_LABEL[p.disposition], where: from, amount: val(p.amount), by: 'other' }));
  else if (d.bvp && !near(d.bvp.box ?? d.bvp.residual, rest)) {
    const to = d.bvp.box ?? d.bvp.residual;
    const on = s?.partial ? from : isYearTotalLine(d.key) ? "the months' reasons" : 'the lines it is made of';
    causes.push({ label: 'Explained already', where: on, amount: val(Object.fromEntries(ALL.map((h) => [h, r2(rest[h] - to[h])]))), by: 'other' });
  }
  else if (s?.closes && !s.partial && !s.waits && !mine && ALL.some((h) => Math.abs(rest[h]) > 0.004)) causes.push({ label: 'The same difference', where: from, amount: val(rest), by: 'other' });
  if (mine && splitOf(d.justification) && d.requiresReason && !d.stale) {
    partDiffs(d.justification, d.bvp?.box ?? d.bvp?.residual ?? rest).forEach((p) => { if (p.disposition) causes.push({ label: BVP_LABEL[p.disposition], where: 'your reason', amount: val(p.diff), by: 'own' }); });
  }
  const left = val(Object.fromEntries(ALL.map((h) => [h, r2(d.diff[h] - causes.reduce((a, c) => a + c.amount[h], 0))])));
  const on = (h: Head) => (h === 't' ? d.hasTaxable : d.hasTax);
  ALL.forEach((h) => { if (!on(h)) left[h] = 0; });
  const rows = [d.diff, left, ...causes.map((c) => c.amount)];
  const used = ALL.filter((h) => on(h) && rows.some((v) => Math.abs(v[h]) > 0.004));
  const twin = used.includes('c') && used.includes('s') && rows.every((v) => Math.abs(v.c - v.s) < 0.006);
  const label: Record<Head, string> = { t: 'Value', i: 'IGST', c: twin ? 'CGST, SGST each' : 'CGST', s: 'SGST', x: 'Cess' };
  return {
    diff: d.diff, causes, left,
    open: ALL.some((h) => Math.abs(left[h]) > tolerance + 1e-9),
    columns: used.filter((h) => !(twin && h === 's')).map((key) => ({ key, label: label[key] })),
  };
}

export interface Verdict {
  /** stop: it is not accepted; look: check it; ok: its figures tally; quiet: nothing to say. */
  level: 'stop' | 'look' | 'ok' | 'quiet';
  /** One short line. */
  text: string;
  /** The rest of it, on a click. */
  more?: string;
  /** The remark holds a sentence the GSTR-9C rules stop. */
  rule?: true;
  /** The split the remark tells, for a person to press. */
  fix?: BvpSplitPart[];
}

const QUIET: Verdict = { level: 'quiet', text: '' };

/** The one thing to say about the remark as it stands in the box. `asked`: the line still needs one. */
export function remarkVerdict(d: DiffLine, text: string, opts: { tolerance: number; financialYear: string; saved?: boolean; /** Signed off before the GSTR-9C remark rules: said, not stopped. */ signedBefore?: boolean; /** The reason as picked in the box; else the saved one. */ pick?: ReasonPick; /** Signed off before remarks were compared with the reason. */ wordsBefore?: boolean }): Verdict {
  const words = text.trim();
  const table = remarkTableOf(d.key);
  const issues = table && words ? checkRemark(table, words, opts.financialYear) : [];
  const stop = issues.find((x) => x.level === 'stop');
  if (stop && opts.signedBefore) return { level: 'look', rule: true, text: 'Signed off before the rule that keeps next-FY ITC out of this table.', more: `"${stop.words}". ${stop.why}` };
  if (stop) return { level: 'stop', rule: true, text: `Not accepted: "${stop.words}"`, more: stop.why };
  const blanks = blanksWhy(words);
  if (blanks) return { level: 'stop', text: blanks };
  if (!words) return d.open && !d.shared?.waits ? { level: 'stop', text: isGstr9cLine(d.key) ? `Write the reason${d.explained ? ' for what is left' : ''}.` : 'A reason is needed.' } : QUIET;
  if (opts.saved && d.stale && !(d.optional && !d.open)) return { level: 'look', text: 'The difference changed after this was written. Check it and save again.' };
  // One reason for one difference (docs §87): what the words say and what is picked, here or on ITC reco.
  const other = itcWordsProblem(d, words, opts.pick ?? d.justification, opts);
  if (other && (d.requiresReason || isItcShown(d.key) || d.bvp?.box)) {
    return opts.wordsBefore ? { level: 'look', text: other.text, more: other.more } : { level: other.level, text: other.text, more: other.more, ...(other.fix ? { fix: other.fix } : {}) };
  }
  // A reason split into amounts that close the line has been added up head by head already.
  const t = splitOf(d.justification) && d.bvp && !d.open && words === d.justification?.text?.trim() ? null : tallyLine(d, opts.tolerance, words);
  if (t && tallyNeedsLook(t)) return { level: 'look', text: t.short, more: [t.text, t.hint].filter(Boolean).join(' ') };
  const note = issues.find((x) => x.level === 'note');
  if (note) return { level: 'look', text: `Check: "${note.words}"`, more: note.why };
  if (t?.status === 'tallies') return { level: 'ok', text: 'The figures in the remark tally.', ...(t.hint ? { more: t.hint } : {}) };
  return QUIET;
}

/** What the words cannot be saved with: the GSTR-9C rules, blanks, a DRC-03 not named, or a reason that says something else (docs §87). */
export const wordsWhy = (d: DiffLine, text: string, disp: BvpDisposition | null, split: BvpSplitPart[] | null, w: Pick<Workings, 'tolerance' | 'ctx'>): string | null => {
  if (!text.trim()) return null;
  if (remarkStop(d.key, text, w.ctx.financialYear)) return 'This remark is not accepted on GSTR-9C.';
  const blank = blanksWhy(text);
  if (blank) return blank;
  if (isItcLine(d.key) && !namesDrc03(text) && (split ? split.some((p) => p.disposition === 'drc03') : disp === 'drc03')) return 'Name the DRC-03 in the remark.';
  const other = d.requiresReason || d.bvp?.box ? itcWordsProblem(d, text, { disposition: disp ?? undefined, split: split ?? undefined }, { financialYear: w.ctx.financialYear, tolerance: w.tolerance }) : null;
  return other?.level === 'stop' && !w.ctx.itcWordsLegacy ? 'The remark and the reason must say the same.' : null;
};

const inr2 = (v: number) => `${v < 0 ? '-' : ''}${Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** An amount of the line as shown: ITC against the books never carries a minus (docs §45), it is higher or lower than the books. */
export const amountShown = (key: string, v: number): string => (isItcLine(key) && Math.abs(v) > 0.004 ? `${inr2(Math.abs(v))} ${itcAbove(key, v) > 0 ? 'higher' : 'lower'}` : inr2(v));
const amountWords = (d: DiffLine, v: ValTax, cols: ViewColumn[]) => cols.filter((c) => Math.abs(v[c.key]) > 0.004).map((c) => `${c.label} ${amountShown(d.key, v[c.key])}`).join(', ');

/** The same rows as one sentence, for the list of differences in the papers. Empty when nothing explains the line yet. */
export function walkOnPaper(d: DiffLine, tolerance: number): string {
  const v = remarkView(d, tolerance);
  if (!v.causes.length) return '';
  const rows = v.causes.map((c) => `${c.label} (${c.where}): ${amountWords(d, c.amount, v.columns) || 'nil'}`);
  return `${rows.join('; ')}. Left: ${v.open ? amountWords(d, v.left, v.columns) : 'nil'}.`;
}

/** The reason in two or three words, for a list. */
export const pickedWords = (d: DiffLine): string => {
  const split = splitOf(d.justification);
  const one = dispositionOf(d.justification);
  return split ? split.map((p) => BVP_LABEL[p.disposition]).join(' + ') : one ? BVP_LABEL[one] : '';
};

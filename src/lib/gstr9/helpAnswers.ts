// 14 Help, one click for each item (Kunal, 30 Dec 2026: "on 1 click ... it can also change automatically"; docs
// GSTR9_9C_WORKINGS.md §59). help.ts finds what is open or wrong; this file completes it: the reason, its split, the
// table figure it needs and the remark together, as one correction.
//
//  - Every answer is TRIED on the engine first (computeWorkings with it in). Only one the working itself accepts is
//    offered, and the button says beforehand what it settles and what it adds to Payables.
//  - Amounts and words come from the working. Where the working cannot know what happened (claimed next year or not?), each
//    answer is its own button and none is marked as the one to use: the person's press is the answer (`sure`).
//  - A remark a person wrote is kept, with the figures added to it, and is replaced only where it cannot stand.
//  - GSTR-9C: only a person's own words are used (one of theirs from the same difference, or one of the two they typed).
//    Nothing is ever worded for it here.
//
// Pure: runs in Node (scripts/verify-gstr9-help.mjs).
import { BU_CREDIT_LABEL, emptyBuReversal } from './buReversal';
import { namesPrevFy, previousFy } from './prevExcess';
import {
  asSupply, BVP_LABEL, bvpDispositionsFor, dispositionOf, isItcLine, isMonthLine, partDiffs, splitOf,
} from './bvpRule';
import { computeWorkings, MONTH_LABEL, rowTax, type DiffLine, type Workings } from './engine';
import { applyWrites, readPath, reworded, takenTwice, undoWrites, rs, type HelpFinding, type HelpFix, type HelpWrite } from './help';
import type { Next3b } from './itcCase';
import { itcAnswer, saysWhy } from './itcStop';
import { importWords, T13_IMPORT_KEY, withT13Import } from './table8Imports';
import { GSTR9C_LINKED_REASONS, isGstr9cLine, linkedReasonField, sameReason } from './linkedReasons';
import { applyPortalImport, diffPortalImport } from './portalParser';
import { clearFormulas, gstr3bIncoming } from './portalImport';
import type { AsFiledReturn } from './store';
import { drc03Available, drc03InterestLeft, drc03MatchesFY, drc03Settles, sideInterest, SIDE_LABEL, type Drc03Filing, type PayableSide, type SetOff } from './payables';
import { hasBlanks } from './remarkBlanks';
import { tallyLine, tallyNeedsLook } from './remarkTally';
import { effectOutOfDate, suggestFromRules } from './remarkEffects';
import { sameAmountRemarks, twinLines } from './sharedRemarks';
import { rowFromCandidate } from './writeOffItc';
import { FY_MONTHS, type AnnualReturnDocs, type BvpDisposition, type BvpSplitPart, type Justification, type MonthKey, type Tax, type TaxIn, type ValTax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const HEAD_NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
type Head = (typeof HEADS)[number];
const r2 = (n: number) => Math.round(n * 100) / 100;
const zero = (): ValTax => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });

export interface AnswerInput {
  docs: AnnualReturnDocs;
  workings: Workings;
  /** Next year's GSTR-3Bs as pulled: they can rule out "claimed next year", never prove it. */
  next3b?: Next3b[] | null;
  drc03s?: Drc03Filing[];
  setOffs?: SetOff[];
  /** This year's GSTR-3Bs as pulled from the portal. */
  pulled3b?: AsFiledReturn[] | null;
}

/** "CGST and SGST ₹120.00 each, IGST ₹5.00": sizes only. */
export function amountWords(v: Partial<ValTax>, withValue = false): string {
  const a = (h: keyof ValTax) => Math.abs(r2(v[h] ?? 0));
  const out: string[] = [];
  if (withValue && a('t') > 0.004) out.push(`taxable value ${rs(a('t'))}`);
  if (a('i') > 0.004) out.push(`IGST ${rs(a('i'))}`);
  if (a('c') > 0.004 && Math.abs(a('c') - a('s')) < 0.02) out.push(`CGST ${rs(a('c'))} and SGST ${rs(a('s'))}`);
  else { if (a('c') > 0.004) out.push(`CGST ${rs(a('c'))}`); if (a('s') > 0.004) out.push(`SGST ${rs(a('s'))}`); }
  if (a('x') > 0.004) out.push(`Cess ${rs(a('x'))}`);
  return out.join(', ');
}

// ───────────────────────── Words ─────────────────────────

/** What one reason says, from the figures alone. Nothing in it claims more than the reason itself does. */
function sentence(key: string, k: BvpDisposition, v: ValTax, d: DiffLine): string {
  const a = amountWords(v, d.hasTaxable);
  const itc = isItcLine(key);
  const ret = /^(dti|dto|rcm)\./.test(key) ? 'GSTR-3B' : 'GSTR-9';
  if (key === 'g9.4n9' && k === 'paid_more') return `Table 9 shows ${a} more than the tax on Tables 4, 10 and 11. No further tax is due.`;
  if (k === 'prev_excess') return `${a} is tax paid in excess in the previous year and adjusted in this year's GSTR-3B. It is already paid, so no tax is due.`;
  if (key === 'g9.4n9' && k === 'drc03') return `Tables 4, 10 and 11 carry ${a} more tax than Table 9. It is to be paid by DRC-03 and is carried to Payables.`;
  if (key === 'ann1.paid' && k === 'paid_more') return `The tax paid is ${a} more than the tax payable. No further tax is due.`;
  if (key === 'ann1.paid' && k === 'drc03') return `The tax payable is ${a} more than the tax paid. It is to be paid by DRC-03 and is carried to Payables.`;
  switch (k) {
    case 'drc03': return itc || key === 'itc.7e4b1' ? `ITC of ${a} claimed above the books. It is to be paid back by DRC-03 and is carried to Payables.`
      : `Tax of ${a} in the books is not in the return. It is to be paid by DRC-03 and is carried to Payables.`;
    case 't10': return `${a} is in the books and not in this year's returns. It is declared in GSTR-9 Table 10.`;
    case 't11': return `${a} is reduced in the next year's returns. It is shown in GSTR-9 Table 11.`;
    case 'wrong_row': return `The same supply is reported in another row of the return (${a}). The rows together agree, so no tax is due.`;
    case 'value_only': return `The difference of ${a} is in value only. No tax differs, so no tax is due.`;
    case 'paid_more': return `The ${ret} shows ${a} more than the books. No tax is due.`;
    case 'prev_fy': return `${a} is a supply of an earlier year, taken off this row on Previous FY supplies.`;
    case 't12': return `ITC of ${a} claimed above the books is reversed in the next year's GSTR-3B. It is shown in GSTR-9 Table 12.`;
    case 't13': return `ITC of ${a} in the books was not claimed this year. It is claimed in the next year's GSTR-3B and shown in GSTR-9 Table 13.`;
    case 'lapsed': return `ITC of ${a} in the books was not claimed in the GSTR-3Bs and will not be claimed later. It is given up, so no tax is due.`;
    case 'rev3b': return `ITC of ${a} was reversed in the GSTR-3B (Table 4B) and not in the books.`;
    case 'prev6a1': {
      // The books over the GSTR-3B: last year's excess ITC given back by a minus in 4(A)(5), never ITC claimed (docs §80).
      const side = (sign: 1 | -1): ValTax => { const o = zero(); (['i', 'c', 's', 'x'] as const).forEach((h) => { if (v[h] * sign > 0.004) o[h] = v[h]; }); return o; };
      const gave = amountWords(side(1));
      const took = amountWords(side(-1));
      if (gave) return [
        `Excess ITC of the previous year, ${gave}, was given back in this year's GSTR-3B by a minus in Table 4(A)(5). It is ITC reversed, shown in GSTR-9 Table 6A1 as a minus.`,
        took ? `ITC of ${took} belongs to the previous year and was claimed in this year's GSTR-3B. It is shown in GSTR-9 Table 6A1.` : '',
      ].filter(Boolean).join(' ');
      return `ITC of ${a} belongs to the previous year and was claimed in this year's GSTR-3B. It is shown in GSTR-9 Table 6A1.`;
    }
    default: return `The difference of ${a} evens out in another month of the year.`;
  }
}

/** What the person says by pressing it, where the working's own figures do not settle it. '' = they do. */
const SURE: Partial<Record<BvpDisposition, string>> = {
  wrong_row: 'The same supply is in another row of the return.',
  prev_fy: 'It is a supply of an earlier year.',
  prev_excess: 'Last year\'s excess is on record, and its GSTR-9 shows the reduction.',
  drc03: 'This tax is really due, or already paid by DRC-03.',
  lapsed: 'This ITC was not claimed next year either.',
  rev3b: 'The reversal in the GSTR-3B is for this ITC.',
  timing: 'It comes back in another month.',
};
const ACTION: Record<BvpDisposition, string> = {
  drc03: 'Pay it by DRC-03', t10: 'Explain by Table 10', t11: 'Explain by Table 11', wrong_row: 'Reported in another row', value_only: 'Value only, no tax',
  paid_more: 'Return shows more, nothing due', prev_fy: 'Previous year’s supply', prev_excess: 'Last year’s excess tax, adjusted', t12: 'Reversed next year (Table 12)', t13: 'Claimed next year (Table 13)',
  lapsed: 'Not claimed, given up', rev3b: 'Reversed in the GSTR-3B', prev6a1: 'Last year’s ITC (6A1)', timing: 'Evens out in the year',
};

// ───────────────────────── Trying an answer ─────────────────────────

interface Reason { disposition?: BvpDisposition; split?: BvpSplitPart[] }
interface Tried { fix: HelpFix; asks?: string }

const stamp = { by: null, at: '' };

/** The saved reason with this one in its place, and the same words written elsewhere for the same money with it. */
function reasonWrites(x: AnswerInput, d: DiffLine, text: string, by: 'app' | 'person', r: Reason): HelpWrite[] {
  const old = d.justification;
  const ready = by === 'app' || !!old?.ready;
  const line: Justification = {
    text, diffAt: d.diff, ...stamp, ...(ready ? { ready: true as const } : {}), ...(old?.effect ? { effect: old.effect } : {}),
    ...(r.split ? { split: r.split } : r.disposition ? { disposition: r.disposition } : {}),
  };
  const writes: HelpWrite[] = [{ doc: 'justifications', path: ['lines', d.key], value: line }];
  if (!sameReason(old?.text, text)) {
    twinLines(x.workings.diffs, d.key, x.workings.tolerance, ready).forEach((t) => {
      writes.push({ doc: 'justifications', path: ['lines', t.key], value: { ...t.justification!, text, ...stamp, ...(ready ? { ready: true as const } : {}) } });
    });
  }
  const field = linkedReasonField(d.key);
  if (field && !sameReason(x.docs.gstr9c[field], text)) writes.push({ doc: 'gstr9c', path: [field], value: text });
  return writes;
}

const dueOf = (w: Workings) => HEADS.reduce((a, h) => a + Math.max(0, w.payables.totals.balance[h]), 0);
const openKeys = (w: Workings) => new Set(w.diffs.filter((l) => l.open).map((l) => l.key));

/** The working with the correction in it. Null when it opens a GSTR-9 difference that was not there; a GSTR-9C one it opens is named. */
function outcome(x: AnswerInput, writes: HelpWrite[]): { workings: Workings; effect: string; asks?: string } | null {
  const next = computeWorkings(applyWrites(x.docs, writes), x.workings.ctx);
  const was = openKeys(x.workings);
  const now = openKeys(next);
  const opened = [...now].filter((k) => !was.has(k));
  if (opened.some((k) => !isGstr9cLine(k))) return null;
  const nine = opened.map((k) => `GSTR-9C ${GSTR9C_LINKED_REASONS[k]?.line ?? next.diffs.find((d) => d.key === k)?.label}`).join(', ');
  const closed = [...was].filter((k) => !now.has(k)).length;
  const more = r2(dueOf(next) - dueOf(x.workings));
  const effect = [
    closed > 1 ? `Settles ${closed} differences` : closed ? 'Settles this difference' : '',
    more > 1 ? `Adds ${rs(more)} to Payables` : more < -1 ? `Takes ${rs(-more)} off Payables` : '',
  ].filter(Boolean).join('. ');
  return { workings: next, effect: [effect ? `${effect}.` : '', nine ? `${nine} then needs your words.` : ''].filter(Boolean).join(' '), ...(nine ? { asks: `${nine} will ask for a remark of yours.` } : {}) };
}

const fine = (d: DiffLine | undefined, tolerance: number): boolean => {
  if (!d) return true; // the difference is gone
  if (d.open || (d.bvp?.problem && d.requiresReason)) return false;
  const t = tallyLine(d, tolerance);
  return !(t && tallyNeedsLook(t));
};

/** What the saved words mean, when they plainly mean one reason. */
const MEANS: Partial<Record<string, BvpDisposition>> = {
  pay_drc03: 'drc03', next_fy_t10: 't10', next_fy_t11: 't11', next_fy_t12: 't12', next_fy_t13: 't13', prev_fy_itc: 'prev6a1', timing: 'timing',
};
const meantBy = (x: AnswerInput, d: DiffLine): BvpDisposition | undefined => {
  const text = d.justification?.text?.trim();
  if (!text) return undefined;
  const e = d.justification?.effect;
  const kind = e && !effectOutOfDate(text, e) && e.confidence !== 'low' ? e.kind : suggestFromRules(d, text, x.workings.ctx.financialYear).kind;
  return MEANS[kind];
};

/** The person's words with the figures put after them, their words alone, or the app's sentence alone: the first that stands. */
function wordings(old: string, own: string): Array<{ text: string; by: 'app' | 'person' }> {
  const kept = old && !hasBlanks(old) ? old : '';
  return [
    ...(kept && saysWhy(kept) ? [{ text: kept, by: 'person' as const }] : []),
    ...(kept && !kept.includes(own) ? [{ text: `${kept}\n${own}`, by: 'app' as const }] : []),
    { text: own, by: 'app' as const },
  ];
}

function answer(x: AnswerInput, d: DiffLine, r: Reason, v: ValTax, also: HelpWrite[] = [], label?: string): Tried | null {
  const kinds = r.split ? r.split.map((p) => p.disposition) : [r.disposition!];
  const parts = partDiffs(r, v);
  const own = parts.map((p) => sentence(d.key, p.disposition!, p.diff, d)).join(' ');
  const old = d.justification?.text?.trim() ?? '';
  const same = JSON.stringify([dispositionOf(d.justification), splitOf(d.justification)?.map((p) => p.disposition)]) === JSON.stringify([r.disposition, r.split?.map((p) => p.disposition)]);
  // Words written for another reason would now contradict it, so they are kept only beside the app's sentence.
  const meant = meantBy(x, d);
  const against = !!meant && !kinds.includes(meant);
  for (const w of wordings(against ? '' : old, own).filter((k) => same || (meant && kinds.includes(meant)) || k.text !== old)) {
    const writes = [...also, ...reasonWrites(x, d, w.text, w.by, r)];
    const o = outcome(x, writes);
    if (!o) continue;
    const line = o.workings.diffs.find((l) => l.key === d.key);
    if (!fine(line, x.workings.tolerance)) continue;
    const said = kinds.map((k) => BVP_LABEL[k]).join(' + ');
    const sure = [...new Set([...kinds.map((k) => SURE[k]), o.asks].filter(Boolean))].join(' ');
    return {
      asks: o.asks,
      fix: {
        id: `say.${kinds.join('-')}`, label: label ?? kinds.map((k) => ACTION[k]).join(' + '), writes, effect: o.effect,
        shows: [
          { label: 'Reason', from: (dispositionOf(d.justification) ? BVP_LABEL[dispositionOf(d.justification)!] : splitOf(d.justification) ? 'Split' : 'none'), to: said },
          { label: 'Remark', from: old || 'none', to: w.text },
        ],
        ...(sure ? { sure } : {}), text: { line: d.key, words: w.text },
      },
    };
  }
  return null;
}

// ───────────────────────── The reasons worth trying ─────────────────────────

/** Reasons in the order they are tried: what a table or the figures themselves show, before what only a person can say. */
const UP: BvpDisposition[] = ['wrong_row', 'prev_fy', 'prev6a1', 't12', 't10', 'drc03', 'timing'];
const DOWN: BvpDisposition[] = ['wrong_row', 'prev_fy', 't11', 't13', 'rev3b', 'paid_more', 'lapsed', 'timing'];

function reasonsToTry(x: AnswerInput, d: DiffLine, v: ValTax): Reason[] {
  const allowed = new Set(bvpDispositionsFor(d.key).map((o) => o.key));
  // "Another row" is checked against Tables 4 and 5 only, so it is offered only on their own rows.
  if (!/^(out|g9\.t5)\./.test(d.key) || d.key === 'out.total') allowed.delete('wrong_row');
  if (d.key.startsWith('ann1.') || d.key === 'g9.4n9') allowed.delete('prev_fy');
  const tol = x.workings.tolerance;
  const itcMonth = /^dti\./.test(d.key);
  // Read as the return's ITC above the books, or the books' tax above the return.
  const read = asSupply(d.key, v);
  const up = (h: Head) => (itcMonth ? -read[h] : read[h]);
  const real = HEADS.filter((h) => Math.abs(v[h]) > tol);
  // Paise on a head are rounding, unless they are all there is.
  const heads = real.length || !d.hasTax ? real : [];
  if (!heads.length) allowed.delete('drc03');
  const ups = heads.filter((h) => up(h) > 0);
  const downs = heads.filter((h) => up(h) < 0);
  const out: Reason[] = [];
  // Only where the person's own words say so: never a general answer to tax paid short.
  if (allowed.has('prev_excess') && namesPrevFy(d.justification?.text ?? '', previousFy(x.workings.ctx.financialYear).prevFy) && /excess|extra|adjust|set\s?off/i.test(d.justification?.text ?? '')) out.push({ disposition: 'prev_excess' });
  // What its own words say first, then its own reason, on today's figures.
  [meantBy(x, d), dispositionOf(d.justification)].forEach((k) => { if (k && allowed.has(k) && k !== 'wrong_row') out.push({ disposition: k }); });
  const can = (list: BvpDisposition[]) => list.filter((k) => allowed.has(k));
  if (allowed.has('value_only') && d.hasTaxable && Math.abs(v.t) > 0.004) out.push({ disposition: 'value_only' });
  if (!heads.length && read.t > 0) allowed.delete('paid_more');
  const single = heads.length ? (ups.length && !downs.length ? can(UP) : downs.length && !ups.length ? can(DOWN) : can(['wrong_row', 'timing'])) : read.t > 0 ? can(UP) : can(DOWN);
  single.forEach((disposition) => out.push({ disposition }));
  if (!heads.length && allowed.has('paid_more') && read.t < -tol) out.push({ disposition: 'paid_more' });
  if (ups.length && downs.length) {
    const amount = (hs: Head[], withValue: boolean): Partial<ValTax> => ({ ...zero(), ...Object.fromEntries(hs.map((h) => [h, r2(Math.abs(v[h]))])), ...(withValue ? { t: Math.abs(v.t) } : {}) });
    // The value goes with the larger side of the tax.
    const size = (hs: Head[]) => hs.reduce((a, h) => a + Math.abs(v[h]), 0);
    const first = size(ups) >= size(downs);
    can(UP).filter((k) => k !== 'wrong_row').forEach((a) => can(DOWN).filter((k) => k !== 'wrong_row' && k !== a).forEach((b) => out.push({
      split: [{ disposition: a, amount: amount(ups, d.hasTaxable && first) as ValTax }, { disposition: b, amount: amount(downs, d.hasTaxable && !first) as ValTax }],
    })));
    // Paise on the other side are rounding: the larger side's reason speaks for the line.
    can(first ? UP : DOWN).forEach((disposition) => out.push({ disposition }));
  }
  const seen = new Set<string>();
  return out.filter((r) => { const k = JSON.stringify([r.disposition, r.split?.map((p) => p.disposition)]); return !seen.has(k) && !!seen.add(k); });
}

/** A table that holds part of a head's difference takes that part, the rest is paid back or given up. */
function withTables(x: AnswerInput, d: DiffLine, v: ValTax): Reason[] {
  const held = d.bvp?.held;
  if (!held) return [];
  const flip = /^dti\./.test(d.key) ? -1 : 1;
  const parts = new Map<BvpDisposition, ValTax>();
  const put = (k: BvpDisposition, h: Head, n: number) => { if (n > 0.004) { const p = parts.get(k) ?? zero(); p[h] = r2(p[h] + n); parts.set(k, p); } };
  HEADS.forEach((h) => {
    let left = Math.abs(v[h]);
    if (left <= 0.004) return;
    const above = flip * v[h] > 0;
    for (const k of above ? (['prev6a1', 't12'] as const) : (['t13'] as const)) {
      const take = Math.min(left, Math.max(0, held[k]?.[h] ?? 0));
      put(k, h, take); left = r2(left - take);
    }
    put(above ? 'drc03' : 'lapsed', h, left);
  });
  const split = [...parts].map(([disposition, amount]) => ({ disposition, amount })).filter((p) => HEADS.some((h) => p.amount[h] > x.workings.tolerance));
  return split.length > 1 ? [{ split }] : [];
}

const toIn = (t: Tax): TaxIn => ({ i: t.i, c: t.c, s: t.s, x: t.x });

/** 7J vs books with ITC left unclaimed: "Yes, next year" writes Table 13 with it, "No" gives it up (itcStop.ts, §34). */
function nextYear(x: AnswerInput, d: DiffLine): HelpFix[] {
  const { workings: w } = x;
  if (d.key !== 'itc.books' || w.ctx.itcStopLegacy || !HEADS.some((h) => w.itc.residual[h] < -w.tolerance)) return [];
  return [true, false].flatMap((yes) => {
    const a = itcAnswer(yes, w.itc.residual, w.g9.t12, w.g9.t13, w.tolerance);
    if (!a.disposition && !a.split) return [];
    if (!yes && ![a.disposition, ...(a.split ?? []).map((p) => p.disposition)].includes('lapsed')) return [];
    const need = a.t13;
    // Next year's GSTR-3Bs are all here and claimed less than this in all: it cannot be so.
    if (yes && need && x.next3b && x.next3b.length >= 7 && HEADS.some((h) => need[h] - x.next3b!.reduce((s, n) => s + n.claimed[h], 0) > w.tolerance)) return [];
    const also: HelpWrite[] = need && HEADS.some((h) => need[h] !== w.g9.t13[h]) ? [{ doc: 'gstr9', path: ['t13'], value: toIn(need) }] : [];
    const kinds = a.split?.map((p) => p.disposition) ?? [a.disposition!];
    const got = answer(x, d, a.split ? { split: a.split } : { disposition: a.disposition! }, d.bvp?.residual ?? d.diff, also,
      `${yes ? 'Claimed next year: fill Table 13' : 'Not claimed next year: give it up'}${kinds.includes('drc03') ? ', and pay the excess by DRC-03' : ''}`);
    if (!got) return [];
    // Table 13 is now the answer: an amount an applied effect had put there is no longer its own to undo.
    if (also.length && d.justification?.effect?.status === 'applied' && d.justification.effect.kind === 'next_fy_t13') {
      got.fix.writes = got.fix.writes.map((w) => { if (w.doc !== 'justifications' || w.path[1] !== d.key) return w; const { effect: _e, ...rest } = w.value as Justification; return { ...w, value: rest }; });
    }
    const shows = also.length ? [{ label: 'Table 13', from: amountWords(w.g9.t13) || 'nil', to: amountWords(need!) || 'nil' }, ...got.fix.shows] : got.fix.shows;
    return [{ ...got.fix, id: yes ? 'next-year.yes' : 'next-year.no', shows, sure: `${yes ? 'This ITC was claimed in a GSTR-3B of the next year.' : 'This ITC was not claimed next year either.'}${got.asks ? ` ${got.asks}` : ''}` }];
  });
}

const MOST = 3;

/** Complete answers for a books-vs-return line, the best evidenced first. */
function bvpAnswers(x: AnswerInput, d: DiffLine): HelpFix[] {
  const v = d.bvp!.residual;
  const out: HelpFix[] = [];
  const add = (f: HelpFix | undefined | null) => { if (f && !out.some((o) => o.id === f.id || JSON.stringify(o.writes) === JSON.stringify(f.writes))) out.push(f); };
  const ask = nextYear(x, d);
  const held = withTables(x, d, v);
  const list = reasonsToTry(x, d, v);
  const meant = meantBy(x, d);
  for (const r of [...list.filter((y) => y.disposition && y.disposition === meant), ...held, ...list]) {
    if (out.length >= MOST) break;
    if (ask.length && (r.disposition === 'lapsed' || r.disposition === 't13' || r.split?.some((p) => p.disposition === 'lapsed'))) continue;
    if (r.disposition === 'timing' && !isMonthLine(d.key)) continue;
    add(answer(x, d, r, v)?.fix);
  }
  ask.forEach(add);
  return out.slice(0, MOST + 1);
}

// ───────────────────────── Lines closed by words ─────────────────────────

/** Table 8D: what is left in GSTR-2B goes to 8E or 8F; what was availed above it is said in words. */
function table8D(x: AnswerInput, d: DiffLine): HelpFix[] {
  const { E: e, F: f } = x.workings.g9.t8; // typed, or the ITC that lapsed (table8Lapsed.ts)
  const left = Object.fromEntries(HEADS.map((h) => [h, r2(Math.max(0, d.diff[h] - e[h] - f[h]))])) as unknown as Tax;
  const over = Object.fromEntries(HEADS.map((h) => [h, r2(Math.max(0, -d.diff[h]))])) as unknown as Tax;
  const some = (t: Tax) => HEADS.some((h) => t[h] > 0.004);
  const extra = some(over) ? ` ITC of ${amountWords(over)} was availed above GSTR-2B.` : '';
  const old = d.justification?.text?.trim() ?? '';
  const make = (id: string, label: string, own: string, also: HelpWrite[], shows: HelpFix['shows'], sure?: string): HelpFix[] => {
    for (const w of wordings(old, own)) {
      const writes = [...also, ...reasonWrites(x, d, w.text, w.by, {})];
      const o = outcome(x, writes);
      if (!o || !fine(o.workings.diffs.find((l) => l.key === d.key), x.workings.tolerance)) continue;
      return [{ id, label, writes, effect: o.effect, shows: [...shows, { label: 'Remark', from: old || 'none', to: w.text }], ...(sure || o.asks ? { sure: [sure, o.asks].filter(Boolean).join(' ') } : {}), text: { line: d.key, words: w.text } }];
    }
    return [];
  };
  if (!some(left)) {
    const all = Object.fromEntries(HEADS.map((h) => [h, r2(Math.max(0, d.diff[h]))])) as unknown as Tax;
    const has = some(all) ? `ITC of ${amountWords(all)} in GSTR-2B was not availed. It is shown in Tables 8E and 8F.` : '';
    return make('8d.words', has ? 'Explain by Tables 8E and 8F' : 'Say ITC was availed above GSTR-2B', `${has}${extra}`.trim(), [], [], has ? undefined : 'The ITC above GSTR-2B is on bills the firm holds.');
  }
  const put = (field: 't8E' | 't8F', had: Tax): [HelpWrite[], HelpFix['shows']] => {
    const to = Object.fromEntries(HEADS.map((h) => [h, r2(had[h] + left[h])])) as unknown as Tax;
    return [[{ doc: 'gstr9', path: [field], value: toIn(to) }], [{ label: `Table ${field.slice(1)}`, from: amountWords(had) || 'nil', to: amountWords(to) }]];
  };
  return [
    ...make('8d.e', 'Show it as not availed (8E)', `ITC of ${amountWords(left)} in GSTR-2B was not availed. It is shown in Table 8E.${extra}`, ...put('t8E', e), 'The client could take this ITC and did not.'),
    ...make('8d.f', 'Show it as ineligible (8F)', `ITC of ${amountWords(left)} in GSTR-2B is ineligible and was not availed. It is shown in Table 8F.${extra}`, ...put('t8F', f), 'The law does not allow this ITC.'),
  ];
}

/** The words of a person on the same amount elsewhere, and for a stale remark, keeping it for today's figure. */
function fromPeople(x: AnswerInput, d: DiffLine): HelpFix[] {
  const out: HelpFix[] = [];
  const nine = isGstr9cLine(d.key);
  const old = d.justification?.text?.trim() ?? '';
  const table = GSTR9C_LINKED_REASONS[d.key];
  const typed = table ? (x.docs.gstr9c[table.field] ?? '').trim() : '';
  const tryText = (id: string, label: string, text: string, sure: string) => {
    if (!text || hasBlanks(text) || out.some((f) => f.text?.words === text)) return;
    const writes = reasonWrites(x, d, text, 'person', { disposition: d.justification?.disposition, split: splitOf(d.justification) });
    const o = outcome(x, writes);
    if (!o || !fine(o.workings.diffs.find((l) => l.key === d.key), x.workings.tolerance)) return;
    out.push({ id, label, writes, effect: o.effect, shows: [{ label: table ? `Remark (${table.line} and Table ${table.table})` : 'Remark', from: old || typed || 'none', to: text }], sure, text: { line: d.key, words: text } });
  };
  if (d.open && old && !(nine && d.justification?.ready)) tryText('keep', table && typed && !sameReason(typed, old) ? `Keep the words on ${table.line}` : d.stale ? 'Keep this remark for the new figure' : 'Use this remark', old, 'It still says why these figures differ.');
  if (d.open && typed) tryText('keep-table', old ? `Keep the words in Table ${table!.table}` : `Use the words in Table ${table!.table}`, typed, 'It says why these figures differ.');
  sameAmountRemarks(x.workings.diffs, d, x.workings.tolerance, x.workings.ctx.financialYear).forEach((o) => {
    const by = x.workings.diffs.find((l) => l.key === o.key)?.justification;
    if (nine && by?.ready) return;
    tryText(`from.${o.key}`, `Use the remark on ${o.label}`, o.text, 'It is the same matter.');
  });
  return out.slice(0, MOST);
}

/** Figures missing from a remark that is otherwise right are put after it (never in GSTR-9C). */
function addFigures(x: AnswerInput, d: DiffLine): HelpFix[] {
  const old = d.justification?.text?.trim() ?? '';
  if (!old || isGstr9cLine(d.key) || d.open) return [];
  const v = d.bvp?.residual ?? d.diff;
  const own = `The difference on this line is ${amountWords(v, d.hasTaxable)}.`;
  const next = reworded(old, own);
  const writes = reasonWrites(x, d, next, 'app', { disposition: d.justification?.disposition, split: splitOf(d.justification) });
  const o = outcome(x, writes);
  if (!o || !fine(o.workings.diffs.find((l) => l.key === d.key), x.workings.tolerance)) return [];
  return [{ id: 'figures', label: 'Add the right figures to the remark', writes, effect: '', shows: [{ label: 'Remark', from: old, to: next }], sure: 'The remark explains the whole of it.', text: { line: d.key, words: next } }];
}

// ───────────────────────── Payables ─────────────────────────

/** A DRC-03 of this year already read from the portal, with tax left on it, set off against what is due. */
function setOffFixes(x: AnswerInput): HelpFix[] {
  const w = x.workings;
  const fy = w.ctx.financialYear ?? '';
  return (['output', 'input'] as PayableSide[]).flatMap((side) => {
    const due = w.payables[side].balance;
    if (!HEADS.some((h) => due[h] > w.tolerance)) return [];
    return (x.drc03s ?? []).filter((d) => drc03MatchesFY(d.financialYear, fy) && !/reject|draft|pending|fail/i.test(d.status ?? '')).flatMap((d): HelpFix[] => {
      const left = drc03Available(d, x.setOffs ?? []);
      const tax = drc03Settles(due, left, Math.min(drc03InterestLeft(d, x.setOffs ?? []), sideInterest(w.payables[side].components)));
      if (!HEADS.some((h) => tax[h] > 0.004)) return [];
      const rest = Object.fromEntries(HEADS.map((h) => [h, r2(Math.max(0, due[h] - tax[h]))])) as unknown as Tax;
      const whole = HEADS.every((h) => rest[h] <= w.tolerance);
      return [{
        id: `setoff.${side}.${d.id}`, label: `Set off DRC-03 ${d.arn ?? ''}`.trim(), writes: [], setOff: { side, method: 'drc03', tax, drc03Id: d.id },
        effect: whole ? `Settles the ${SIDE_LABEL[side].toLowerCase()} side of Payables.` : `Still to pay after it: ${amountWords(rest)}.`,
        shows: [{ label: `${SIDE_LABEL[side]}, still to pay`, from: amountWords(due), to: whole ? 'nil' : amountWords(rest) }, { label: `Set off from DRC-03 of ${d.filedDate ?? 'no date'}`, from: 'nil', to: amountWords(tax) }],
        sure: 'This DRC-03 was paid for this difference.',
      }];
    });
  });
}

// ───────────────────────── Write-offs ─────────────────────────

function writeOffFixes(x: AnswerInput): HelpFix[] {
  const wo = x.workings.writeOff;
  if (!wo?.undecided.length) return [];
  const rows = x.docs.gstr9.writeOffs?.rows ?? [];
  const names = wo.undecided.map((u) => u.ledger).join(', ');
  const make = (id: string, label: string, set: (c: (typeof wo.undecided)[number], k: number) => (typeof rows)[number], sure: string): HelpFix[] => {
    const added = wo.undecided.map(set);
    const writes: HelpWrite[] = [{ doc: 'gstr9', path: ['writeOffs'], value: { ...(x.docs.gstr9.writeOffs ?? {}), rows: [...rows, ...added] } }];
    const next = computeWorkings(applyWrites(x.docs, writes), x.workings.ctx);
    if ((next.writeOff?.undecided.length ?? 0) || next.writeOff!.lines.some((l) => added.some((a) => a.id === l.row.id) && l.problems.length)) return [];
    const o = outcome(x, writes);
    return o ? [{ id, label, writes, effect: o.effect, shows: [{ label: names, from: 'not decided', to: label }], sure }] : [];
  };
  return [
    ...make('woff.none', 'No ITC in it', (c, k) => ({ ...rowFromCandidate(c, `help-woff-${rows.length + k}`), kind: 'no_itc', treatment: null, remark: 'No ITC was taken on this amount.' }), 'No ITC was taken on these amounts, such as a balance of a customer.'),
    ...make('woff.drc03', 'Pay back its ITC by DRC-03', (c, k) => ({ ...rowFromCandidate(c, `help-woff-${rows.length + k}`), kind: 'kasar_vatav', treatment: 'drc03', remark: 'Suppliers’ bills settled short. The ITC on the unpaid part is to be paid back by DRC-03.' }), 'Suppliers’ bills were settled short. The ITC is worked at 18% with GST included; change it on the tab if the rate is another.'),
  ];
}

// ───────────────────────── Figures ─────────────────────────

/** A correction of figures alone, kept only while it opens no GSTR-9 difference and changes something. */
function figureFix(x: AnswerInput, f: { id: string; label: string; writes: HelpWrite[]; shows: HelpFix['shows']; sure: string }): HelpFix[] {
  const o = outcome(x, f.writes);
  return o ? [{ ...f, effect: o.effect, sure: [f.sure, o.asks].filter(Boolean).join(' ') }] : [];
}

/** Table 13 above the ITC left unclaimed this year: down to it, head by head. */
function table13Down(x: AnswerInput, d: DiffLine): HelpFix[] {
  const w = x.workings;
  const to = Object.fromEntries(HEADS.map((h) => [h, w.g9.t13[h] - w.itc.t13Suggested[h] > w.tolerance ? r2(Math.max(0, w.itc.t13Suggested[h])) : w.g9.t13[h]])) as unknown as Tax;
  return [...figureFix(x, {
    id: 't13-down', label: 'Bring Table 13 down to the ITC left unclaimed', writes: [{ doc: 'gstr9', path: ['t13'], value: toIn(to) }],
    shows: [{ label: 'Table 13', from: amountWords(w.g9.t13) || 'nil', to: amountWords(to) || 'nil' }], sure: 'No more than this was claimed next year for this year.',
  }), ...fromPeople(x, d)];
}

/** Table 13 holds IGST and the client imports goods (docs §76): all of it import, or none. A part is typed on ITC reco. */
function importAnswers(x: AnswerInput): HelpFix[] {
  const m = x.workings.g9.t13Import;
  if (!m.unanswered) return [];
  const all = { i: Math.max(0, m.t13.i), x: Math.max(0, m.t13.x) };
  return ([['import-all', all], ['import-none', null]] as const).flatMap(([id, amount]) => {
    const to = withT13Import(x.docs.gstr9, amount, m.t13);
    return figureFix(x, {
      id, label: amount ? 'All of it is import: move it to 8G and 8H1' : 'None of it is import: keep it in 8C',
      writes: [{ doc: 'gstr9', path: ['t8H1'], value: to.t8H1 }, { doc: 'gstr9', path: ['t8NoImport'], value: to.t8NoImport }],
      shows: [{ label: '8H1, import of goods claimed next year', from: 'nil', to: amount ? importWords(amount) : 'nil, confirmed' }],
      sure: amount ? 'All of this IGST is on bills of entry for goods. If only a part is, type it on ITC reco › Tables 8, 12 & 13.' : 'No bill of entry was claimed next year for this year.',
    });
  });
}

function belowNil(x: AnswerInput, table: 't12' | 't13'): HelpFix[] {
  const had = x.workings.g9[table];
  const to = Object.fromEntries(HEADS.map((h) => [h, Math.max(0, had[h])])) as unknown as Tax;
  const name = table === 't12' ? 'Table 12' : 'Table 13';
  const f = { id: 'nil', label: `Set the minus figure of ${name} to nil`, writes: [{ doc: 'gstr9' as const, path: [table], value: toIn(to) }], shows: [{ label: name, from: HEADS.filter((h) => had[h]).map((h) => `${HEAD_NAME[h]} ${rs(had[h])}`).join(', '), to: amountWords(to) || 'nil' }], sure: `Nothing was claimed or reversed there with a minus sign.` };
  // The difference it hid has to show, so this one may open it.
  return [{ ...f, effect: outcome(x, f.writes)?.effect || 'The ITC line then asks what happened to this amount.' }];
}

/** A month that differs from its GSTR-3B by a slip: the books' figure of the month set so that the two agree. */
function monthFigures(x: AnswerInput, f: HelpFinding): HelpFix[] {
  const w = x.workings;
  const keys = f.lineKey ? [f.lineKey] : (() => {
    const [, tab, m] = f.id.split('.') as [string, string, MonthKey];
    const before = FY_MONTHS[FY_MONTHS.indexOf(m) - 1];
    return [m, before].map((k) => `${tab === 'output' ? 'dto' : 'dti'}.${k}`);
  })();
  return keys.flatMap((key) => {
    const m = /^(dto|dti)\.([a-z]{3})$/.exec(key);
    const d = w.diffs.find((l) => l.key === key);
    if (!m || !d || !HEADS.some((h) => Math.abs(d.diff[h]) > Math.max(1, w.tolerance))) return [];
    const [doc, field] = m[1] === 'dto' ? (['duties_output', 'sales'] as const) : (['duties_input', 'purchase'] as const);
    const cell = (x.docs[doc].months as unknown as Record<string, Record<string, TaxIn>>)[m[2]][field];
    const was: Tax = { i: cell.i, c: cell.c, s: cell.s ?? cell.c, x: cell.x };
    const to = Object.fromEntries(HEADS.map((h) => [h, r2(was[h] - d.diff[h])])) as unknown as Tax;
    const fix = { id: `as3b.${key}`, label: `Use the GSTR-3B figure for ${MONTH_LABEL[m[2] as MonthKey]}`, writes: [{ doc, path: ['months', m[2], field], value: toIn(to) }] as HelpWrite[],
      shows: [{ label: `Books, ${MONTH_LABEL[m[2] as MonthKey]}`, from: amountWords(was) || 'nil', to: amountWords(to) || 'nil' }], sure: 'The books hold the GSTR-3B figure and it was copied here wrongly.' };
    const next = computeWorkings(applyWrites(x.docs, fix.writes), w.ctx).diffs.find((l) => l.key === key);
    if (next && HEADS.some((h) => Math.abs(next.diff[h]) > Math.max(1, w.tolerance))) return [];
    return figureFix(x, fix);
  });
}

/** Ledgers whose own figures disagree: each way to make them agree. */
function ledgerFigures(x: AnswerInput, f: HelpFinding): HelpFix[] {
  const [doc, kind, id] = [f.id.split('.')[0] as 'sales' | 'purchases', f.id.split('.')[1], f.id.split('.').slice(2).join('.')];
  const list = doc === 'sales' ? 'partA' : 'rows';
  const row = (doc === 'sales' ? x.docs.sales.partA : x.docs.purchases.rows).find((r) => r.id === id);
  if (!row) return [];
  const t = rowTax(row);
  const p = (k: string) => [list, `#${id}`, k];
  const one = (o: Parameters<typeof figureFix>[1]) => figureFix(x, o);
  if (kind === 'rate' && row.rate) {
    const total = t.i + t.c + t.s;
    const value = r2((total * 100) / row.rate);
    const tax = r2((row.taxable * row.rate) / 100);
    const inter = row.supplyType === 'inter';
    const half = r2(tax / 2);
    return [
      ...one({ id: 'value', label: `Set the value to ${rs(value)}`, writes: [{ doc, path: p('taxable'), value }], shows: [{ label: 'Taxable value', from: rs(row.taxable), to: rs(value) }], sure: 'The tax and the rate are as in the books.' }),
      ...one({ id: 'tax', label: `Set the tax to ${row.rate}% of the value`, writes: inter ? [{ doc, path: p('igst'), value: tax }, { doc, path: p('cgst'), value: 0 }, { doc, path: p('sgst'), value: null }] : [{ doc, path: p('cgst'), value: half }, { doc, path: p('sgst'), value: null }, { doc, path: p('igst'), value: 0 }],
        shows: [{ label: 'Tax', from: amountWords(t), to: inter ? `IGST ${rs(tax)}` : `CGST ${rs(half)} and SGST ${rs(half)}` }], sure: 'The value and the rate are as in the books.' }),
    ];
  }
  if (kind === 'cs') {
    return [
      ...one({ id: 's=c', label: `Set SGST to ${rs(t.c)}`, writes: [{ doc, path: p('sgst'), value: null }], shows: [{ label: 'SGST', from: rs(t.s), to: rs(t.c) }], sure: 'CGST is as in the books.' }),
      ...one({ id: 'c=s', label: `Set CGST to ${rs(t.s)}`, writes: [{ doc, path: p('cgst'), value: t.s }, { doc, path: p('sgst'), value: null }], shows: [{ label: 'CGST', from: rs(t.c), to: rs(t.s) }], sure: 'SGST is as in the books.' }),
    ];
  }
  if (kind === 'export') {
    const igst = r2(t.i + t.c + t.s);
    return [
      ...one({ id: 'igst', label: 'Move the tax to IGST', writes: [{ doc, path: p('supplyType'), value: 'inter' }, { doc, path: p('igst'), value: igst }, { doc, path: p('cgst'), value: 0 }, { doc, path: p('sgst'), value: null }], shows: [{ label: 'Tax', from: amountWords(t), to: `IGST ${rs(igst)}` }], sure: 'It is an export or SEZ supply.' }),
      ...one({ id: 'b2b', label: 'Mark it a B2B supply', writes: [{ doc, path: p('category'), value: 'b2b' }], shows: [{ label: 'Category', from: 'Export or SEZ', to: 'B2B' }], sure: 'It is a supply within the State.' }),
    ];
  }
  return [];
}

/** Months pulled from the portal but not yet taken into the working: put in, typed figures left alone. */
function pulledMonths(x: AnswerInput, d: DiffLine): HelpFix[] {
  if (!x.pulled3b?.length) return [];
  const imp = gstr3bIncoming(x.pulled3b, x.workings.ctx.financialYear);
  const months = imp.months.filter((m) => !x.docs.portal.monthMeta[m]);
  if (!months.length) return [];
  const all = diffPortalImport(x.docs.portal, { months: Object.fromEntries(months.map((m) => [m, imp.incoming.months![m]])) as never }, (p) => p).filter((c) => !c.manual);
  const next = clearFormulas(applyPortalImport(x.docs.portal, all), all.map((c) => c.path));
  const writes: HelpWrite[] = months.flatMap((m) => [{ doc: 'portal' as const, path: ['months', m], value: next.months[m] }, { doc: 'portal' as const, path: ['monthMeta', m], value: imp.metas[m] }]);
  const after = computeWorkings(applyWrites(x.docs, writes), x.workings.ctx);
  const left = after.diffs.some((l) => l.key === d.key && l.open);
  return [{ id: 'pulled3b', label: `Use the GSTR-3B already pulled for ${months.length} month${months.length === 1 ? '' : 's'}`, writes, effect: left ? '' : 'Settles this difference.',
    shows: [{ label: 'GSTR-3B', from: 'not in the working', to: months.map((m) => MONTH_LABEL[m]).join(', ') }] }];
}

/**
 * ITC reversed on BU, all of it in one press (Kunal, 31 Dec 2026, docs §74): the entry from the GSTR-3B (or the one
 * already begun), the reversal 7H1 takes off twice, and the reason written before the entry, on what is left now.
 * What is left keeps the answer a person had given (not claimed); any other answer is asked on its own line.
 */
function buFix(x: AnswerInput): HelpFix[] {
  const writes: HelpWrite[] = [];
  const shows: HelpFix['shows'] = [];
  const sure: string[] = [];
  let w = x.workings;
  const put = (more: HelpWrite[]) => { writes.push(...more); w = computeWorkings(applyWrites(x.docs, writes), x.workings.ctx); };
  const saved = x.docs.duties_input.buReversals ?? [];
  const begun = new Map((w.bu?.rows ?? []).map((r) => [r.id, r]));
  const rows = [
    ...saved.map((r) => {
      const b = begun.get(r.id);
      return b?.problem && b.from3B && !HEADS.some((h) => Math.abs(b.tax[h]) > 0.004) ? { ...r, tax: { ...b.from3B } } : r;
    }),
    ...w.buHints.map((h) => ({ ...emptyBuReversal(`help-bu-${h.month}`), month: h.month, shownIn: h.shownIn, tax: { ...h.tax } })),
  ].map((r) => (r.creditOf || !r.month || !r.shownIn ? r : { ...r, creditOf: 'earlier' as const }));
  if (JSON.stringify(rows) !== JSON.stringify(saved)) {
    put([{ doc: 'duties_input', path: ['buReversals'], value: rows }]);
    rows.filter((r) => !saved.some((s) => JSON.stringify(s) === JSON.stringify(r))).forEach((r) => {
      const was = saved.find((s) => s.id === r.id);
      const now = w.bu?.rows.find((k) => k.id === r.id);
      shows.push({ label: `BU reversal, ${r.month ? MONTH_LABEL[r.month] : ''} GSTR-3B`, from: !was ? 'not entered' : begun.get(r.id)?.problem ? 'not counted' : 'whose ITC not chosen', to: now?.problem ?? `${amountWords(now?.tax ?? {})}, ${BU_CREDIT_LABEL[r.creditOf!].toLowerCase()}` });
    });
    sure.push('This reversal was made for the BU, and is of ITC taken in earlier years. If some of it is this year’s, choose that on Duties & Taxes › Input.');
  }
  const twice = takenTwice(w);
  if (twice) {
    put([{ doc: 'gstr9', path: ['t7', 'revInside4A'], value: true }]);
    shows.push({ label: 'Table 7H1', from: `takes off ${amountWords(twice)}`, to: 'leaves it out' });
  }
  const d = w.diffs.find((l) => l.key === 'itc.books');
  if (d?.bvp && d.open && dispositionOf(d.justification) === 'lapsed' && d.justification?.effect?.status !== 'applied' && HEADS.every((h) => d.bvp!.residual[h] <= w.tolerance)) {
    const left = d.bvp.residual;
    // Paise are rounding, not ITC given up.
    const real = { ...zero(), ...Object.fromEntries(HEADS.map((h) => [h, Math.abs(left[h]) > w.tolerance ? left[h] : 0])) } as ValTax;
    const text = sentence(d.key, 'lapsed', real, d);
    const { effect: _e, ...rest } = d.justification!;
    put(reasonWrites({ ...x, docs: applyWrites(x.docs, writes), workings: w }, { ...d, justification: rest }, text, 'app', { disposition: 'lapsed' }));
    shows.push({ label: 'Reason, 7J vs books', from: d.justification!.text.trim() || 'none', to: text });
    sure.push(`The ${amountWords(real)} still left was not claimed in any GSTR-3B.`);
  }
  if (!writes.length) return [];
  const o = outcome(x, writes);
  if (!o) return [];
  return [{ id: 'bu', label: 'Complete the BU correction', writes, shows, effect: o.effect, ...(sure.length || o.asks ? { sure: [...sure, o.asks].filter(Boolean).join(' ') } : {}) }];
}

// ───────────────────────── All of it ─────────────────────────

/** Every one-click correction for a finding: the ones help.ts already gives, then the complete answers. */
export function answersFor(x: AnswerInput, f: HelpFinding): HelpFix[] {
  const more = ((): HelpFix[] => {
    if (f.id === 'line.pay.balance') return setOffFixes(x);
    if (f.id === 'bu.fix') return buFix(x);
    if (f.id === 'itc.writeoff') return writeOffFixes(x);
    if (f.id.startsWith('g9.neg.')) return belowNil(x, f.id.slice('g9.neg.'.length) as 't12' | 't13');
    if (/^(slip|swap|same)\./.test(f.id)) return monthFigures(x, f);
    if (/\.(rate|cs|export)\./.test(f.id)) return f.fixes.length ? [] : ledgerFigures(x, f);
    const d = f.lineKey ? x.workings.diffs.find((l) => l.key === f.lineKey) : undefined;
    if (d?.key === T13_IMPORT_KEY) return importAnswers(x);
    if (!d || d.mustTie || !f.id.startsWith('line.')) return [];
    // Its reason stands; only the payment is missing (Payables).
    if (d.untied && !d.open) return setOffFixes(x);
    if (/^dt[oi]\.no3b$/.test(d.key)) return pulledMonths(x, d);
    if (isGstr9cLine(d.key)) return fromPeople(x, d);
    if (d.key === 'g9.8D') return [...(d.stale ? fromPeople(x, d) : []), ...table8D(x, d)].slice(0, MOST);
    if (d.key === 'itc.t13') return table13Down(x, d);
    const figures = f.level === 'check' ? addFigures(x, d) : [];
    if (figures.length) return figures;
    // The remark names an amount the reason does not hold: the split it tells, and no answer that would drop it (docs §87).
    const said = d.saysOther?.fix ? answer(x, d, { split: d.saysOther.fix }, d.bvp!.box ?? d.bvp!.residual, [], 'Split the reason as the remark says') : null;
    if (said) return [said.fix];
    return d.bvp ? bvpAnswers(x, d) : fromPeople(x, d);
  })();
  // A correction that changes nothing is not one.
  return [...f.fixes, ...more.filter((m) => m.setOff || m.writes.length)];
}

/** The correction used by "Correct all": the first, when the working's own figures settle it; null = a person chooses. */
export const settledFix = (fixes: HelpFix[]): HelpFix | null => (fixes[0] && !fixes[0].sure ? fixes[0] : null);

/** A GSTR-9 line that is closed by words alone: the assistant's remark as a correction, when it is complete and stands. */
export function wordsFix(x: AnswerInput, key: string | undefined, words: string): HelpFix | null {
  const d = x.workings.diffs.find((l) => l.key === key);
  const text = words.trim();
  if (!d || d.bvp || d.mustTie || isGstr9cLine(d.key) || !text || hasBlanks(text) || sameReason(text, d.justification?.text)) return null;
  const writes = reasonWrites(x, d, text, 'app', {});
  const o = outcome(x, writes);
  if (!o || !fine(o.workings.diffs.find((l) => l.key === d.key), x.workings.tolerance)) return null;
  return { id: 'ai-words', label: 'Use the AI’s remark', writes, effect: o.effect, shows: [{ label: 'Remark', from: d.justification?.text?.trim() || 'none', to: text }], sure: ['It says rightly why these figures differ.', o.asks].filter(Boolean).join(' '), text: { line: d.key, words: text } };
}

/** The findings with every correction that stands, for the Help step while it is open (each is tried on the engine). */
export const withAnswers = (x: AnswerInput, findings: HelpFinding[]): HelpFinding[] => findings.map((f) => ({ ...f, fixes: answersFor(x, f) }));

/** Later writes win over what they cover, so the whole can be undone and checked as one. */
function merged(writes: HelpWrite[]): HelpWrite[] {
  const covers = (a: HelpWrite, b: HelpWrite) => a.doc === b.doc && a.path.length <= b.path.length && a.path.every((k, i) => k === b.path[i]);
  return writes.filter((w, i) => !writes.slice(i + 1).some((n) => covers(n, w)));
}

export interface Pick { id: string; fix: string }
/**
 * Several corrections in one go, each worked out again on what the ones before it left. One whose difference is already
 * settled, or whose answer no longer stands, is left out and counted.
 */
export function correctAll(x: AnswerInput, picks: Pick[], find: (docs: AnnualReturnDocs, w: Workings) => HelpFinding[], word?: (f: HelpFinding, fix: HelpFix | null, y: AnswerInput) => HelpFix | null): { writes: HelpWrite[]; undo: HelpWrite[]; made: number; left: number } {
  let y = x;
  const all: HelpWrite[] = [];
  let made = 0;
  let left = 0;
  picks.forEach((p) => {
    const f = find(y.docs, y.workings).find((k) => k.id === p.id);
    if (!f) return;
    const own = answersFor(y, f).find((k) => k.id === p.fix && !k.setOff) ?? null;
    const fix = word ? word(f, own, y) : own;
    if (!fix) { left += 1; return; }
    const writes = fix.writes;
    const docs = applyWrites(y.docs, writes);
    const workings = computeWorkings(docs, x.workings.ctx);
    const was = openKeys(y.workings);
    // One that would open a GSTR-9 difference is made on its own, where the person sees it first.
    if ([...openKeys(workings)].some((k) => !was.has(k) && !isGstr9cLine(k))) { left += 1; return; }
    y = { ...y, docs, workings };
    all.push(...writes);
    made += 1;
  });
  // A row inside a list written whole later, or a later write below an earlier one: read the end result instead.
  const writes = merged(all).map((w) => ({ ...w, value: readPath(y.docs[w.doc], w.path) }));
  return { writes, undo: undoWrites(x.docs, writes), made, left };
}

/** The assistant's words in place of the app's on the answer it picked, when they stand on the engine too. */
export function withWords(x: AnswerInput, fix: HelpFix, words: string): HelpFix {
  const key = fix.text?.line;
  const text = words.trim();
  if (!key || !text || hasBlanks(text) || isGstr9cLine(key) || sameReason(text, fix.text!.words)) return fix;
  const writes = fix.writes.map((w) => (w.doc === 'justifications' && w.path[0] === 'lines' && w.path.length === 2
    ? { ...w, value: { ...(w.value as Justification), text, ready: true as const } } : w));
  const o = outcome(x, writes);
  if (!o || !fine(o.workings.diffs.find((l) => l.key === key), x.workings.tolerance)) return fix;
  return { ...fix, writes, effect: o.effect, text: { line: key, words: text }, shows: fix.shows.map((s) => (s.label === 'Remark' ? { ...s, to: text } : s)) };
}

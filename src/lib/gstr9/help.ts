// 14 Help (docs/GSTR9_9C_WORKINGS.md §58): everything that looks wrongly entered in any tab of the GSTR-9 / 9C working,
// in one list, each with a button that corrects it in its own tab.
//
//  - buildHelp: the list, from the app's own checks alone. No AI call, no network: it is worked out again on every change.
//  - A correction (HelpFix) is plain data: which fields of which sheet, and the value each gets. Every amount in it is
//    read from the working or from the portal's own figures; the assistant only says which correction it recommends.
//  - applyWrites / undoWrites / previewFix: the correction, its undo (only while nobody has changed the field since),
//    and what the whole working looks like after it, computed by the engine before anything is saved.
//
// It is a list of suggestions. It adds no gate: preparing, verifying, locking and filing do not look at it.
// Pure: runs in Node (scripts/verify-gstr9-help.mjs).
import { digestOf } from './itcLaw';
import {
  computeWorkings, impliedRate, MONTH_LABEL, NON_TAX_NATURE_LABEL, OUTWARD_CATEGORY_LABEL, rowTax, STANDARD_RATES,
  type DiffLine, type StepKey, type Workings,
} from './engine';
import { cleanAmount, effectDelta, effectOutOfDate, KIND_META, writeEffect } from './remarkEffects';
import type { FigTarget } from './figureLinks';
import { hsnCheck, hsnRowForLedger, hsnTaxGaps, hsnTaxNote } from './hsnCheck';
import { hsnEdited, hsnPortalMeta, type PortalHsnRead } from './portalHsn';
import { hasBlanks } from './remarkBlanks';
import { isGstr9cLine } from './linkedReasons';
import { tallyLine, tallyMoney, tallyNeedsLook } from './remarkTally';
import { BVP_LABEL, bvpDispositionsFor, dispositionOf, hasDisposition, splitOf } from './bvpRule';
import { dutyLockedChanges, lockedChanges, SOURCE_EDITOR_DUTY, DUTY_LOCKED_FIELDS } from './sourceLock';
import { signedChangeAllowed } from './afterSignoff';
import { BU_CREDIT_LABEL } from './buReversal';
import { misnamedNonGst, MISNAMED_WHY } from './rightRows';
import { asPartB, NATURE_SURE, naturesFor, ZERO_RATE_WHY, zeroRateRows } from './zeroRate';
import {
  FY_MONTHS, TABLE9_HEADS, type AnnualReturnDocs, type BvpDisposition, type DocKey, type HsnRow, type MonthKey, type PurchaseRow, type SalesRow,
  type Tax, type WorkspaceContext,
} from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const HEAD_NAME = { t: 'Taxable value', i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
export const rs = (n: number): string => `₹${tallyMoney(n)}`.replace('₹-', '-₹');
const holds = (t: Tax): boolean => HEADS.some((h) => Math.abs(t[h]) > 0.004);
const taxWords = (t: Tax): string => HEADS.filter((h) => Math.abs(t[h]) > 0.004).map((h) => `${HEAD_NAME[h]} ${rs(t[h])}`).join(', ') || 'nil';

// ───────────────────────── A correction as data ─────────────────────────

/** One field of a sheet and its new value. A path step "#id" is the row with that id; undefined takes the field or row out. */
export interface HelpWrite { doc: DocKey; path: string[]; value: unknown }
export interface HelpChange { label: string; from: string; to: string }
export interface HelpFix {
  id: string;
  /** What the button says. */
  label: string;
  writes: HelpWrite[];
  /** Old and new value, in words, shown before it is saved. */
  shows: HelpChange[];
  /** What the person must be sure of; empty when the working itself settles it. */
  sure?: string;
  /** What it does to the working, in words (helpAnswers.ts tried it on the engine). */
  effect?: string;
  /** The remark it writes, and on which line. */
  text?: { line: string; words: string };
  /** A set-off to record on Payables instead of a field to write: its evidence is already in the system. */
  setOff?: { side: 'output' | 'input'; method: 'drc03'; tax: Tax; drc03Id: string };
}

/** Another sentence put after a remark. */
export const reworded = (old: string, more: string): string => `${old.trim()}\n${more}`;
/** Who and when, put on each remark a correction writes. */
export const stamped = (writes: HelpWrite[], by: string, at: string): HelpWrite[] =>
  writes.map((w) => (w.doc === 'justifications' && w.path[0] === 'lines' && w.path.length === 2 && w.value ? { ...w, value: { ...(w.value as object), by, at } } : w));

type Box = Record<string, unknown> | unknown[];
const step = (v: unknown, k: string): unknown => {
  if (Array.isArray(v)) return k.startsWith('#') ? v.find((r) => (r as { id?: string })?.id === k.slice(1)) : v[Number(k)];
  return v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
};
export const readPath = (doc: unknown, path: string[]): unknown => path.reduce<unknown>(step, doc);

/** The sheet with one field written: a copy along the path, everything else as it was. */
function writePath(v: unknown, path: string[], value: unknown): unknown {
  const [k, ...rest] = path;
  if (Array.isArray(v)) {
    const at = k.startsWith('#') ? v.findIndex((r) => (r as { id?: string })?.id === k.slice(1)) : Number(k);
    if (at < 0) return rest.length || value === undefined ? v : [...v, value];
    if (!rest.length && value === undefined) return v.filter((_, i) => i !== at);
    return v.map((r, i) => (i === at ? (rest.length ? writePath(r, rest, value) : value) : r));
  }
  const o: Record<string, unknown> = { ...((v ?? {}) as Record<string, unknown>) };
  if (rest.length) {
    if (o[k] === undefined && value === undefined) return v as Box;
    o[k] = writePath(o[k], rest, value);
  } else if (value === undefined) delete o[k];
  else o[k] = value;
  return o;
}

export const writeSheet = <K extends DocKey>(key: K, doc: AnnualReturnDocs[K], writes: HelpWrite[]): AnnualReturnDocs[K] =>
  writes.filter((w) => w.doc === key).reduce<unknown>((d, w) => writePath(d, w.path, w.value), doc) as AnnualReturnDocs[K];
export const sheetsOf = (writes: HelpWrite[]): DocKey[] => [...new Set(writes.map((w) => w.doc))];
export function applyWrites(docs: AnnualReturnDocs, writes: HelpWrite[]): AnnualReturnDocs {
  const out = { ...docs };
  sheetsOf(writes).forEach((k) => { (out as Record<DocKey, unknown>)[k] = writeSheet(k, docs[k], writes); });
  return out;
}

const eq = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The writes that put back what a correction replaced, last first. */
export const undoWrites = (before: AnnualReturnDocs, writes: HelpWrite[]): HelpWrite[] =>
  [...writes].reverse().map((w) => ({ ...w, value: readPath(before[w.doc], w.path) }));
/** The correction still stands as it was written: nobody has changed one of its fields since, so it can be undone. */
export const stillAsWritten = (docs: AnnualReturnDocs, writes: HelpWrite[]): boolean =>
  writes.every((w) => eq(readPath(docs[w.doc], w.path), w.value));

export interface HelpRights { readOnly: boolean; canEditSource: boolean; canEditHsn: boolean; canEditReasons: boolean; can: (duty: string) => boolean }
/** Why this person cannot make the correction now, in words; null = they can. The same rules as typing it in its tab. */
export function fixRefusal(docs: AnnualReturnDocs, fix: HelpFix, r: HelpRights): string | null {
  for (const key of sheetsOf(fix.writes)) {
    const was = docs[key];
    const now = writeSheet(key, was, fix.writes);
    if (r.readOnly && !signedChangeAllowed(key, was, now, { hsn: r.canEditHsn, reasons: r.canEditReasons })) return 'This working is signed off or read only for you, so its figures cannot change now.';
    if (!r.canEditSource && lockedChanges(key, was, now).length) return `This needs the duty "Type over source figures" (Settings › User Control › Roles & Responsibilities).`;
    if (dutyLockedChanges(key, was, now, r.can).length) return 'This needs the duty for that table (Settings › User Control › Roles & Responsibilities).';
  }
  return null;
}
export const HELP_DUTIES = { source: SOURCE_EDITOR_DUTY, tables: DUTY_LOCKED_FIELDS };

export interface HelpPreview {
  /** Differences the correction closes, and any it opens. */
  closes: string[];
  opens: string[];
  figures: HelpChange[];
}

const keyFigures = (w: Workings): Array<[string, number]> => {
  const sum = (t: Tax) => t.i + t.c + t.s + t.x;
  return [
    ['GSTR-9 Table 4N, taxable value', w.g9.t4.N.t], ['GSTR-9 Table 4N, tax', sum(w.g9.t4.N)], ['GSTR-9 Table 5N, turnover', w.g9.t5.N.t],
    ['GSTR-9 Table 7J, net ITC', sum(w.g9.t7J)], ['GSTR-9 Table 8D', sum(w.g9.t8.D)], ['GSTR-9 Table 9, tax payable', TABLE9_HEADS.reduce((a, h) => a + w.g9.t9[h].payable, 0)],
    ['GSTR-9 Table 13', sum(w.g9.t13)], ['GSTR-9 Table 17, taxable value', w.g9.t17.reduce((a, r) => a + (Number(r.taxable) || 0), 0)],
    ['Payables, still to pay', sum(w.payables.totals.balance)],
    ...(w.ctx.no9c ? [] : [
      ['GSTR-9C 5R, turnover difference', w.gstr9c.t5.R], ['GSTR-9C 9R, tax difference', sum(w.gstr9c.t9.R)],
      ['GSTR-9C 12F, ITC difference', sum(w.gstr9c.t12.F)], ['GSTR-9C 14T, ITC difference', sum(w.gstr9c.t14.T)],
    ] as Array<[string, number]>),
  ];
};

/** The whole working computed with the correction in it: what closes, what opens, which main figures move. */
export function previewFix(docs: AnnualReturnDocs, now: Workings, writes: HelpWrite[]): HelpPreview {
  const next = computeWorkings(applyWrites(docs, writes), now.ctx);
  const open = (w: Workings) => new Map(w.diffs.filter((d) => d.open || d.untied).map((d) => [d.key, d.label]));
  const [a, b] = [open(now), open(next)];
  const was = keyFigures(now);
  const will = keyFigures(next);
  return {
    closes: [...a].filter(([k]) => !b.has(k)).map(([, l]) => l),
    opens: [...b].filter(([k]) => !a.has(k)).map(([, l]) => l),
    figures: was.flatMap(([label, v], i) => (Math.abs(v - will[i][1]) < 0.005 ? [] : [{ label, from: rs(v), to: rs(will[i][1]) }])),
  };
}

// ───────────────────────── The list ─────────────────────────

/** open = a difference the working itself still asks about; wrong = an entry that cannot be right; check = likely wrong. */
export type HelpLevel = 'open' | 'wrong' | 'check';
export const LEVEL_LABEL: Record<HelpLevel, string> = { open: 'Open difference', wrong: 'Wrong entry', check: 'Please check' };
const RANK: Record<HelpLevel, number> = { open: 0, wrong: 1, check: 2 };

export interface HelpFinding {
  id: string;
  step: StepKey;
  level: HelpLevel;
  title: string;
  what: string;
  /** What is at stake, for the order of the list. */
  amount: number;
  /** The difference line it is about. */
  lineKey?: string;
  /** Where it is entered (a difference line opens its own row). */
  target?: FigTarget;
  fixes: HelpFix[];
  /** reason: a remark can be written here. person: a GSTR-9C remark, a person writes it on its table. */
  remark?: 'reason' | 'person';
  /** Fingerprint: a changed figure or remark makes it a new finding. */
  sig: string;
}

export interface HelpInput {
  docs: AnnualReturnDocs;
  workings: Workings;
  /** The portal's Table 17 rows, when the system-computed GSTR-9 is pulled. */
  portalHsn?: { read: PortalHsnRead; pulledAt: string | null } | null;
  hsnRequired?: boolean;
  /** ITC remarks the app's own checks find wrong (itcCase.ts, not_allowed). One that only lacks proof is not listed (Kunal, 30 Dec 2026). */
  remarkFloors?: Array<{ id: string; label: string; why: string }>;
}

const big = (d: DiffLine): number => Math.max(...HEADS.map((h) => (d.hasTax ? Math.abs(d.diff[h]) : 0)), d.hasTaxable ? Math.abs(d.diff.t) : 0);
const diffWords = (d: DiffLine): string => {
  const on = (['t', ...HEADS] as const).filter((h) => (h === 't' ? d.hasTaxable : d.hasTax) && Math.abs(d.diff[h]) > 0.004);
  return on.length ? `${d.direction}: ${on.map((h) => `${HEAD_NAME[h]} ${rs(d.diff[h])}`).join(', ')}.` : '';
};

/** Typed portal path → the correction that puts the portal's own figure back. */
function portalBack(docs: AnnualReturnDocs, path: string): HelpFix | null {
  const sys = docs.portal.system?.[path];
  if (sys === undefined) return null;
  const p = path.split('.');
  return {
    id: 'portal-figure', label: 'Put the portal figure back',
    writes: [
      { doc: 'portal', path: p, value: sys }, { doc: 'portal', path: ['manual', path], value: undefined },
      { doc: 'portal', path: ['system', path], value: undefined }, ...(docs.portal.f?.[path] !== undefined ? [{ doc: 'portal' as DocKey, path: ['f', path], value: undefined }] : []),
    ],
    shows: [{ label: 'Portal data', from: rs(Number(readPath(docs.portal, p)) || 0), to: rs(sys) }],
  };
}

/** Two amounts one slip of the hand apart: two digits next to each other changed places, or a digit or zero too many. */
export function typingSlip(a: number, b: number): string | null {
  const [x, y] = [Math.round(Math.abs(a) * 100), Math.round(Math.abs(b) * 100)];
  if (x === y || x < 100_000 || y < 10_000) return null;
  if (x === y * 10 || y === x * 10 || x === y * 100 || y === x * 100) return 'a digit or the decimal point is in the wrong place';
  const [p, q] = [String(x), String(y)];
  if (p.length !== q.length) return null;
  const off = [...p].flatMap((ch, i) => (ch === q[i] ? [] : [i]));
  return off.length === 2 && off[1] === off[0] + 1 && p[off[0]] === q[off[1]] && p[off[1]] === q[off[0]] ? 'two digits look interchanged' : null;
}

/** Rupees of tax below which a ledger's rate or head is not worth asking about. */
const SMALL = 100;
const TAB_A = 'PL-OUTPUT Part A — taxable income';
const PTAB: Record<PurchaseRow['section'], string> = { purchase: 'purchase', expense: 'expense', capital_goods: 'capital' };

function rowFindings(docs: AnnualReturnDocs, w: Workings): HelpFinding[] {
  const out: Array<Omit<HelpFinding, 'sig'>> = [];
  const each = <R extends SalesRow | PurchaseRow>(rows: R[], doc: 'sales' | 'purchases', list: 'partA' | 'rows', where: (r: R) => FigTarget, group: (r: R) => string) => {
    const stepKey: StepKey = doc;
    const seen = new Map<string, R>();
    rows.forEach((r) => {
      const name = r.ledger?.trim() || 'A ledger with no name';
      const t = rowTax(r);
      const tax = t.i + t.c + t.s;
      const base = { step: stepKey, target: where(r), amount: Math.abs(tax) };
      const p = (f: string) => [list, `#${r.id}`, f];
      const calc = doc === 'sales' ? w.sales.rows[r.id] : w.purchases.rows[r.id];
      const implied = impliedRate(r.taxable, t);
      // One ledger may hold several rates or a rounding, so only a rate that is plainly another one, or far off, is listed.
      const near = implied === null ? undefined : STANDARD_RATES.find((x) => Math.abs(Math.abs(implied) - x) <= 0.02);
      const rateGap = implied === null || r.rate === null ? 0 : Math.abs(Math.abs(implied) - r.rate);
      if (calc?.rateMismatch && implied !== null && Math.abs(r.taxable) * rateGap / 100 >= SMALL && (near !== undefined || rateGap > 1)) {
        out.push({
          ...base, id: `${doc}.rate.${r.id}`, level: 'check', title: `${name}: the rate does not match the tax`,
          what: `The tax is ${Math.abs(implied).toFixed(2)}% of the value, but the rate entered is ${r.rate}%. Either the rate, the value or the tax is wrong.`,
          fixes: near !== undefined ? [{
            id: 'rate', label: `Set the rate to ${near}%`, writes: [{ doc, path: p('rate'), value: near }], shows: [{ label: 'Rate', from: `${r.rate}%`, to: `${near}%` }],
            sure: 'The value and the tax are as in the books.',
          }] : [],
        });
      }
      // A ledger of both kinds of supply is normal; one whose whole tax is under the other head is not.
      const inter = r.supplyType === 'inter';
      const [own, other] = inter ? [Math.abs(t.i), Math.abs(t.c) + Math.abs(t.s)] : [Math.abs(t.c) + Math.abs(t.s), Math.abs(t.i)];
      if (own < 0.005 && other >= SMALL) {
        const to = inter ? 'intra' : 'inter';
        const word = (s: string) => (s === 'inter' ? 'Inter-state (IGST)' : 'Within the State (CGST and SGST)');
        out.push({
          ...base, id: `${doc}.head.${r.id}`, level: 'check', title: `${name}: the tax is under the wrong head`,
          what: `The ledger is marked ${word(r.supplyType)}, but it carries ${taxWords(t)}.`,
          fixes: [{ id: 'supply', label: `Mark it ${word(to)}`, writes: [{ doc, path: p('supplyType'), value: to }], shows: [{ label: 'Supply', from: word(r.supplyType), to: word(to) }], sure: 'The tax head is as in the books.' }],
        });
      } else if (r.sgst !== null && Math.abs(t.c - t.s) > 1) {
        out.push({ ...base, id: `${doc}.cs.${r.id}`, level: 'check', amount: Math.abs(t.c - t.s), title: `${name}: CGST and SGST differ`, what: `CGST is ${rs(t.c)} and SGST is ${rs(t.s)}. On one supply the two are equal.`, fixes: [] });
      }
      if (Math.abs(r.taxable) > 0.004 && name !== 'A ledger with no name') {
        const key = [name.toLowerCase().replace(/\s+/g, ' '), group(r), r.supplyType, r.rate, r.taxable, t.i, t.c, t.s, t.x].join('|');
        if (seen.has(key)) {
          out.push({
            ...base, id: `${doc}.twice.${r.id}`, level: 'check', amount: Math.abs(r.taxable), title: `${name} is entered twice`,
            what: `Two rows have the same ledger, value ${rs(r.taxable)} and tax ${taxWords(t)}.`,
            fixes: [{ id: 'remove', label: 'Remove the second row', writes: [{ doc, path: [list, `#${r.id}`], value: undefined }], shows: [{ label: name, from: `${rs(r.taxable)}, entered twice`, to: 'entered once' }], sure: 'It is one ledger, not two of the same amount.' }],
          });
        } else seen.set(key, r);
      }
    });
  };
  each(docs.sales.partA, 'sales', 'partA', (r) => ({ step: 'sales', tab: { salestab: 'a' }, table: TAB_A, row: r.id, label: 'Sales › Part A' }), (r) => r.category);
  each(docs.purchases.rows, 'purchases', 'rows', (r) => ({ step: 'purchases', tab: { purchasestab: PTAB[r.section] }, label: 'Purchases & ITC' }), (r) => r.section);
  zeroRateRows(docs.sales).forEach((r) => {
    const name = r.ledger?.trim() || 'A ledger with no name';
    out.push({
      id: `sales.zero.${r.id}`, step: 'sales', level: 'check', amount: Math.abs(r.taxable), title: `${name}: sales at 0% in taxable sales`,
      what: `${rs(r.taxable)} is in Part A with no tax. ${ZERO_RATE_WHY} Move it to Part B under what it is.`,
      fixes: naturesFor(r).map((n) => ({
        id: `part-b-${n}`, label: `Move to Part B: ${NON_TAX_NATURE_LABEL[n]}`,
        writes: [{ doc: 'sales' as DocKey, path: ['partA', `#${r.id}`], value: undefined }, { doc: 'sales' as DocKey, path: ['partB', `#${r.id}`], value: asPartB(r, n) }],
        shows: [{ label: name, from: 'Part A, taxable at 0%', to: `Part B, ${NON_TAX_NATURE_LABEL[n]}` }],
        sure: NATURE_SURE[n] ?? 'No tax was charged on this supply.',
      })),
      target: { step: 'sales', tab: { salestab: 'a' }, table: TAB_A, row: r.id, label: 'Sales › Part A' },
    });
  });
  misnamedNonGst(docs.sales).forEach((r) => {
    out.push({
      id: `sales.nature.${r.id}`, step: 'sales', level: 'check', amount: Math.abs(r.amount), title: `${r.ledger}: export or SEZ under Non-GST`,
      what: `${rs(r.amount)} is in Table 5F. ${MISNAMED_WHY}`,
      fixes: [{ id: 'nature', label: `Set to ${NON_TAX_NATURE_LABEL[r.to]}`, writes: [{ doc: 'sales' as DocKey, path: ['partB', `#${r.id}`, 'nature'], value: r.to }], shows: [{ label: r.ledger, from: NON_TAX_NATURE_LABEL.non_gst, to: NON_TAX_NATURE_LABEL[r.to] }], sure: 'It was exported, or supplied to an SEZ, without payment of tax.' }],
      target: { step: 'sales', tab: { salestab: 'b' }, label: 'Sales › Part B' },
    });
  });
  docs.sales.partA.filter((r) => (r.category === 'exp_wp' || r.category === 'sez_wp') && r.supplyType === 'intra' && Math.abs(rowTax(r).c) > 0.004).forEach((r) => {
    out.push({
      id: `sales.export.${r.id}`, step: 'sales', level: 'wrong', amount: Math.abs(rowTax(r).c * 2), title: `${r.ledger || 'A ledger'}: CGST and SGST on ${OUTWARD_CATEGORY_LABEL[r.category]}`,
      what: 'Exports and SEZ supplies are always inter-state, so their tax is IGST. Either the category or the tax head is wrong.', fixes: [],
      target: { step: 'sales', tab: { salestab: 'a' }, table: TAB_A, row: r.id, label: 'Sales › Part A' },
    });
  });
  return out as HelpFinding[];
}

/** Months: IGST and CGST / SGST interchanged, a slip of the hand against the GSTR-3B, one month's figures typed again in the next. */
function monthFindings(docs: AnnualReturnDocs, w: Workings): HelpFinding[] {
  const out: Array<Omit<HelpFinding, 'sig'>> = [];
  w.diffs.forEach((d) => {
    const m = /^(dto|dti|rcm)\.([a-z]{3})$/.exec(d.key);
    if (!m || !FY_MONTHS.includes(m[2] as MonthKey) || big(d) <= Math.max(w.tolerance, 1)) return;
    const v = d.diff;
    const add = (kind: string, title: string, what: string) => out.push({ id: `${kind}.${d.key}`, step: d.step, level: 'check', title, what, amount: big(d), lineKey: d.key, fixes: [] });
    if (Math.abs(v.i) > 1 && Math.abs(v.i + v.c + v.s) <= 1) {
      add('swap', `${d.label}: IGST and CGST / SGST look interchanged`, `The total tax agrees, but ${taxWords(v)} sits under other heads in the books than in the GSTR-3B. Check which one is right in the books.`);
      return;
    }
    // The year agrees without it: the months even each other out, so neither is a slip.
    if (!w.diffs.some((y) => y.key === `${m[1]}.year` && big(y) > Math.max(w.tolerance, 1))) return;
    const slip = HEADS.map((h) => ({ h, why: Math.abs(v[h]) > w.tolerance ? typingSlip(d.a[h], d.b[h]) : null })).find((x) => x.why);
    if (slip) add('slip', `${d.label}: looks like a typing mistake`, `${HEAD_NAME[slip.h]} is ${rs(d.a[slip.h])} in the books and ${rs(d.b[slip.h])} in the GSTR-3B: ${slip.why}. Check the ledger for this month.`);
  });
  // The same figures month after month is ordinary (a rent); it is asked about only where one of the two months differs from the GSTR-3B.
  const differs = (tab: string, m: MonthKey) => w.diffs.some((d) => d.key === `${tab === 'output' ? 'dto' : 'dti'}.${m}` && big(d) > Math.max(w.tolerance, 1));
  const yearOff = (tab: string) => w.diffs.some((d) => d.key === `${tab === 'output' ? 'dto' : 'dti'}.year` && big(d) > Math.max(w.tolerance, 1));
  const twice = (what: string, tab: string, table: string, of: (m: MonthKey) => { i: number; c: number; s: number | null; x: number }) => FY_MONTHS.slice(1).forEach((m, k) => {
    const a = of(FY_MONTHS[k]);
    const b = of(m);
    const size = Math.max(Math.abs(b.i), Math.abs(b.c), Math.abs(b.x));
    if (!yearOff(tab) || size < 1000 || a.i !== b.i || a.c !== b.c || (a.s ?? a.c) !== (b.s ?? b.c) || a.x !== b.x || !(differs(tab, m) || differs(tab, FY_MONTHS[k]))) return;
    out.push({
      id: `same.${tab}.${m}`, step: 'duties', level: 'check', amount: size, title: `${what}: ${MONTH_LABEL[FY_MONTHS[k]]} and ${MONTH_LABEL[m]} hold the same figures`,
      what: `Both months show ${taxWords({ i: b.i, c: b.c, s: b.s ?? b.c, x: b.x })}. One of them may have been typed or pasted twice.`, fixes: [],
      target: { step: 'duties', tab: { dutiestab: tab }, table, row: m, label: 'Duties & Taxes' },
    });
  });
  twice('Output tax in the books', 'output', 'Output tax by month', (m) => docs.duties_output.months[m].sales);
  twice('Input tax in the books', 'input', 'Input tax credit by month', (m) => docs.duties_input.months[m].purchase);
  return out as HelpFinding[];
}

/** Table 17's value ties but its tax does not: the portal's own rows are offered only where they match on both. */
function hsnTaxFinding(w: Workings, rows: HsnRow[], pulled: HelpInput['portalHsn']): HelpFinding[] {
  const note = hsnTaxNote(w);
  if (!note) return [];
  const portal = pulled?.read;
  const c = hsnCheck(w);
  const good = !!portal?.rows.length && Math.abs(portal.taxable - c.expected) <= c.tolerance && !hsnTaxGaps(w, portal.rows).length;
  const tax = (l: HsnRow[]) => l.reduce((a, r) => a + r.igst + r.cgst + (r.sgst ?? r.cgst) + r.cess, 0);
  return [{
    id: 'hsn.tax', step: 'gstr9', level: 'check', title: 'GSTR-9 Table 17 (HSN) tax does not match Table 4', what: note,
    amount: hsnTaxGaps(w).reduce((a, g) => a + Math.abs(g.diff), 0),
    fixes: good ? [{
      id: 'hsn-portal', label: 'Use the portal’s HSN summary',
      writes: [{ doc: 'gstr9', path: ['t17'], value: portal.rows }, { doc: 'gstr9', path: ['hsnPortal', 't17'], value: hsnPortalMeta(portal, pulled!.pulledAt) }],
      shows: [{ label: 'Table 17, tax', from: rs(tax(rows)), to: rs(tax(portal.rows)) }],
    }] : [],
    target: { step: 'gstr9', tab: { gstr9tab: '17' }, label: 'GSTR-9 › Table 17' },
  }] as unknown as HelpFinding[];
}

function hsnFindings({ docs, workings: w, portalHsn: pulled, hsnRequired }: HelpInput): HelpFinding[] {
  if (hsnRequired === false) return [];
  const c = hsnCheck(w, docs.sales.partB);
  if (c.ok) return hsnTaxFinding(w, docs.gstr9.t17, pulled);
  const portalHsn = pulled?.read;
  const rows = docs.gstr9.t17;
  const total = rows.reduce((a, r) => a + (Number(r.taxable) || 0), 0);
  const ties = (v: number) => Math.abs(v - c.expected) <= c.tolerance;
  const fixes: HelpFix[] = [];
  // One row typed over the portal's own row, and the portal's figure makes Table 17 tie.
  rows.filter((r) => r.portal && hsnEdited(r).length && ties(total - r.taxable + r.portal.taxable)).slice(0, 1).forEach((r) => {
    fixes.push({
      id: `hsn-row.${r.id}`, label: `Put the portal figures back on HSN ${r.hsn || r.portal!.hsn}`, writes: [{ doc: 'gstr9', path: ['t17', `#${r.id}`], value: { id: r.id, ...r.portal!, portal: r.portal } }],
      shows: [{ label: `HSN ${r.portal!.hsn}, taxable value`, from: rs(r.taxable), to: rs(r.portal!.taxable) }],
    });
  });
  if (!fixes.length && portalHsn?.rows.length && ties(portalHsn.taxable) && Math.abs(portalHsn.taxable - total) > 0.004) {
    fixes.push({
      id: 'hsn-portal', label: rows.length ? 'Use the portal’s HSN summary' : 'Fill from the portal’s HSN summary',
      writes: [{ doc: 'gstr9', path: ['t17'], value: portalHsn.rows }, { doc: 'gstr9', path: ['hsnPortal', 't17'], value: hsnPortalMeta(portalHsn, pulled!.pulledAt) }],
      shows: [{ label: 'Table 17', from: `${rows.length} row${rows.length === 1 ? '' : 's'}, ${rs(total)}`, to: `${portalHsn.rows.length} row${portalHsn.rows.length === 1 ? '' : 's'}, ${rs(portalHsn.taxable)}` }],
    });
  }
  if (!fixes.length && c.gapLedgers.length && c.gapLedgers.every((l) => l.sac)) {
    // Ids that say what they are, so pressing twice cannot add the row twice.
    const add: HsnRow[] = c.gapLedgers.map((l) => hsnRowForLedger(l, `help-${l.id}`));
    fixes.push({
      id: 'hsn-add', label: `Add ${add.length === 1 ? 'the missing row' : `the ${add.length} missing rows`}`,
      writes: add.map((r) => ({ doc: 'gstr9' as DocKey, path: ['t17', `#${r.id}`], value: r })),
      shows: add.map((r) => ({ label: `HSN ${r.hsn}`, from: 'not in Table 17', to: `${r.description}, ${rs(r.taxable)}` })),
      sure: 'These ledgers are supplies with this code.',
    });
  }
  return [{
    id: 'hsn.t17', step: 'gstr9', level: 'wrong', title: 'GSTR-9 Table 17 (HSN) does not tie', what: c.detail, amount: Math.abs(total - c.expected), fixes,
    target: { step: 'gstr9', tab: { gstr9tab: '17' }, label: 'GSTR-9 › Table 17' },
  }] as unknown as HelpFinding[];
}

/** Suspended ITC the GSTR-3B had already left out of Table 4A and 7H1 takes off again; null when there is none. */
export function takenTwice(w: Workings): Tax | null {
  const I = w.itc;
  if (w.ctx.itcStopLegacy || !HEADS.some((h) => I.insideA[h] - I.insideAOut[h] > w.tolerance && I.residual[h] < -w.tolerance)) return null;
  return Object.fromEntries(HEADS.map((h) => [h, I.insideA[h] - I.insideAOut[h]])) as unknown as Tax;
}

const buTarget: FigTarget = { step: 'duties', tab: { dutiestab: 'input' }, label: 'Duties & Taxes › Input' };
/**
 * ITC reversed on BU (docs §69, §74): one item for the whole of it, whatever is left to do: enter it, count it, take the
 * reversal out of 7H1, put the old reason right. Its correction is made in helpAnswers.ts (`buFix`), tried on the engine.
 */
function buFindings({ workings: w }: HelpInput): HelpFinding[] {
  const rows = w.bu?.rows ?? [];
  const waiting = rows.filter((r) => r.problem && r.row.month);
  const books = w.diffs.find((d) => d.key === 'itc.books');
  const old = !!w.bu && holds(w.bu.total) && !!books?.open && dispositionOf(books.justification) === 'lapsed';
  const twice = rows.length > waiting.length ? takenTwice(w) : null;
  const month = (m: MonthKey | null) => (m ? `${MONTH_LABEL[m]} GSTR-3B` : 'GSTR-3B');
  if (w.buHints.length || waiting.length || twice || old) {
    const say = [
      ...w.buHints.map((h) => `The ${month(h.month)} reverses ${taxWords(h.tax)}, which reads as a reversal on BU and is not entered.`),
      ...waiting.map((r) => `The entry for the ${month(r.row.month)} is not counted: ${r.problem!.replace(/^Not counted( yet)?[.:]\s*/, '')}`),
      twice && `Table 7H1 takes off ${taxWords(twice)} that the GSTR-3B had already left out.`,
      old && 'The saved reason for 7J vs books was written before the BU reversal was entered, and its figures no longer hold.',
    ].filter(Boolean).join(' ');
    const amounts = [...w.buHints.map((h) => h.tax), ...waiting.map((r) => r.tax), ...(twice ? [twice] : []), ...(old ? [books!.diff as Tax] : [])];
    return [{ id: 'bu.fix', step: 'duties', level: 'open', title: 'ITC reversed on BU: complete the correction', what: say, amount: Math.max(...amounts.flatMap((t) => HEADS.map((h) => Math.abs(t[h])))), fixes: [], target: buTarget }] as unknown as HelpFinding[];
  }
  return rows.filter((r) => r.todo.length).map((r) => ({
    id: `bu.todo.${r.id}`, step: 'duties', level: 'check', title: `BU reversal in the ${month(r.row.month)}: whose ITC was it?`, amount: 0,
    what: `It is counted as earlier years’ ITC, and nothing waits for it. This year’s ITC goes elsewhere in the return, so say which it was.`, target: buTarget,
    fixes: (['earlier', 'this'] as const).map((k) => ({
      id: k, label: k === 'earlier' ? 'It was earlier years’ ITC' : 'It was this year’s ITC', writes: [{ doc: 'duties_input' as DocKey, path: ['buReversals', `#${r.id}`, 'creditOf'], value: k }],
      shows: [{ label: 'Whose ITC was reversed', from: 'not chosen', to: BU_CREDIT_LABEL[k] }], sure: k === 'earlier' ? 'All the ITC reversed was taken in earlier years.' : 'All the ITC reversed was taken this year. It goes in Table 7C, or is already out of Table 6.',
    })),
  })) as unknown as HelpFinding[];
}

function tableFindings({ docs, workings: w }: HelpInput, bu: boolean): HelpFinding[] {
  const out: Array<Omit<HelpFinding, 'sig'>> = [];
  const tol = w.tolerance;
  const still = bu ? null : takenTwice(w);
  if (still) {
    out.push({
      id: 'itc.twice', step: 'itc', level: 'wrong', title: 'A reversal is taken off the ITC twice', amount: Math.max(...HEADS.map((h) => Math.abs(still[h]))),
      what: `${taxWords(still)}: the GSTR-3B had already left this suspended ITC out of Table 4A, and Table 7H1 takes it off again, so the net ITC (7J) is too low.`,
      fixes: [{ id: 'take-out', label: 'Take it out of 7H1', writes: [{ doc: 'gstr9', path: ['t7', 'revInside4A'], value: true }], shows: [{ label: 'Table 7H1', from: `takes off ${taxWords(still)}`, to: 'leaves it out' }] }],
      target: { step: 'itc', tab: { itctab: 'working' }, label: 'ITC reco › ITC working' },
    });
  }
  if (w.g9.prevFy.leftOut) {
    out.push({
      id: 'g9.prevfy', step: 'outward', level: 'wrong', title: 'Previous FY supplies are taken off Table 4 though the portal had left them out', amount: Math.max(...HEADS.map((h) => Math.abs(w.g9.prevFy.tax[h]))),
      what: 'The portal’s Table 4 is already short of Table 9 by the same tax. Taking the entry off again removes this year’s own supplies.',
      fixes: [{ id: 'clear', label: 'Clear Previous FY supplies', writes: [{ doc: 'gstr9', path: ['prevFy'], value: undefined }], shows: [{ label: 'Previous FY supplies, tax', from: taxWords(w.g9.prevFy.tax), to: 'nil' }] }],
      target: { step: 'outward', tab: { outwardtab: 'prevfy' }, label: 'Outward reco › Previous FY supplies' },
    });
  }
  const neg = (id: string, name: string, t: Tax, tab: string) => {
    if (HEADS.every((h) => t[h] > -0.005)) return;
    out.push({ id: `g9.neg.${id}`, step: 'itc', level: 'wrong', title: `${name} is below nil`, what: `It holds ${taxWords(t)}. The portal takes no negative figure here.`, amount: Math.max(...HEADS.map((h) => -t[h])), fixes: [], target: { step: 'itc', tab: { itctab: tab }, label: 'ITC reco › Next year' } });
  };
  neg('t12', 'Table 12', w.g9.t12, 'next');
  neg('t13', 'Table 13', w.g9.t13, 'next');
  // Table 15: what is pending is the demand less what is paid.
  const T15 = ['i', 'c', 's', 'x', 'interest', 'penalty', 'lateFee', 'others'] as const;
  const t15 = docs.gstr9.t15;
  const off = T15.filter((h) => Math.abs((Number(t15.demandTotal[h]) || 0) - (Number(t15.demandPaid[h]) || 0) - (Number(t15.demandPending[h]) || 0)) > 1);
  if (off.length) {
    const due = (h: (typeof T15)[number]) => Math.round(((Number(t15.demandTotal[h]) || 0) - (Number(t15.demandPaid[h]) || 0)) * 100) / 100;
    const name = { ...HEAD_NAME, interest: 'Interest', penalty: 'Penalty', lateFee: 'Late fee', others: 'Others' };
    out.push({
      id: 'g9.t15', step: 'gstr9', level: 'check', title: 'Table 15: pending demand is not the demand less what is paid', amount: Math.max(...off.map((h) => Math.abs(due(h) - (Number(t15.demandPending[h]) || 0)))),
      what: `On ${off.map((h) => name[h]).join(', ')}, 15G does not equal 15E less 15F.`,
      fixes: off.every((h) => due(h) >= 0) ? [{
        id: 'pending', label: 'Set 15G to 15E less 15F', writes: off.map((h) => ({ doc: 'gstr9' as DocKey, path: ['t15', 'demandPending', h], value: due(h) })),
        shows: off.map((h) => ({ label: `15G ${name[h]}`, from: rs(Number(t15.demandPending[h]) || 0), to: rs(due(h)) })), sure: 'The demand (15E) and what is paid (15F) are right.',
      }] : [],
      target: { step: 'gstr9', tab: { gstr9tab: '15' }, label: 'GSTR-9 › Table 15' },
    });
  }
  w.payables.notCarried.forEach((n, k) => out.push({
    id: n.why ? `pay.${n.key}.${k}` : `pay.${n.key}`, step: 'payables', level: n.why ? 'check' : 'wrong',
    title: n.why === 'pull' ? 'Interest u/s 50 waits for a pull' : n.why === 'locked' ? 'Interest u/s 50 found after the lock' : `Not carried to Payables: ${n.label}`,
    what: n.why ? `${n.label}${HEADS.some((h) => Math.abs(n.value[h]) > 0.004) ? ` (${taxWords(n.value)})` : ''}. ${n.why === 'pull' ? 'Pull what the interest needs on Payables.' : 'A person with the duty can amend it into the payable, or leave it out.'}` : `${taxWords(n.value)} is found by the working, but Payables does not ask for it.`,
    amount: Math.max(...HEADS.map((h) => Math.abs(n.value[h]))), fixes: [], target: { step: 'payables', label: 'Payables & set-off' },
  }));
  const wo = w.writeOff;
  if (wo && !wo.legacy && !w.ctx.noItcBuilder && wo.open > 0) {
    out.push({
      id: 'itc.writeoff', step: 'itc', level: 'open', title: 'Write-offs and discounts: ITC not decided', amount: 0,
      what: [wo.undecided.length ? `Not decided yet: ${wo.undecided.slice(0, 5).map((u) => u.ledger).join(', ')}${wo.undecided.length > 5 ? ` and ${wo.undecided.length - 5} more` : ''}.` : '', ...wo.checks].filter(Boolean).join(' ') || 'A row on this tab is not complete.',
      fixes: [], target: { step: 'itc', tab: { itctab: 'writeoff' }, label: 'ITC reco › Write-offs & discounts' },
    });
  }
  return out as HelpFinding[];
}

/** Corrections for a difference line whose figure the working already knows. */
function lineFixes(docs: AnnualReturnDocs, d: DiffLine): HelpFix[] {
  if (d.key.startsWith('typed.t9payable.')) {
    const h = d.key.slice('typed.t9payable.'.length);
    return [{ id: 'portal-figure', label: 'Put the portal figure back', writes: [{ doc: 'gstr9', path: ['t9Payable', h], value: null }], shows: [{ label: `Table 9 ${h.toUpperCase()} payable`, from: rs(HEADS.reduce((a, k) => a + d.a[k], 0)), to: rs(HEADS.reduce((a, k) => a + d.b[k], 0)) }] }];
  }
  if (d.key.startsWith('typed.')) { const f = portalBack(docs, d.key.slice('typed.'.length)); return f ? [f] : []; }
  const c12 = /^gstr9c\.12([BC])$/.exec(d.key);
  if (c12) {
    return [{ id: 'follow', label: 'Follow GSTR-9 again', writes: [{ doc: 'gstr9c', path: [`t12${c12[1]}`], value: null }], shows: [{ label: `GSTR-9C 12${c12[1]}`, from: taxWords(d.a), to: taxWords(d.b) }] }];
  }
  return [];
}

const EFFECT_REASON: Partial<Record<string, BvpDisposition>> = { pay_drc03: 'drc03', next_fy_t10: 't10', next_fy_t11: 't11', next_fy_t12: 't12', next_fy_t13: 't13', prev_fy_itc: 'prev6a1' };

/** A saved remark whose effect in GSTR-9 is wrong: another reason is picked than it states, or its table does not hold it. */
function wrongEffect(docs: AnnualReturnDocs, w: Workings, d: DiffLine): Pick<HelpFinding, 'title' | 'what' | 'fixes'> | null {
  const j = d.justification;
  const e = j?.effect;
  if (!j || !e || e.status !== 'suggested' || e.confidence === 'low' || effectOutOfDate(j.text, e)) return null;
  const meta = KIND_META[e.kind];
  const means = EFFECT_REASON[e.kind];
  if (!means) return null;
  const picked = dispositionOf(j);
  if (picked || splitOf(j)) {
    if (hasDisposition(j, means)) return null; // the reason picked is checked against its table already
    return { title: `${d.label}: the remark and the reason picked differ`, what: `The remark reads as "${meta.label}", but the reason picked is ${picked ? `"${BVP_LABEL[picked]}"` : 'split without it'}. Correct whichever is wrong.`, fixes: [] };
  }
  const target = meta.target;
  // RCM paid later is settled on Payables, never by adding it to Table 10 from here.
  if (!target || d.key.startsWith('rcm.')) return null;
  const amount = cleanAmount(e.amount, meta.withTaxable);
  const held = w.g9[target] as Tax & { t?: number };
  const keys = (meta.withTaxable ? ['t', ...HEADS] : HEADS) as Array<'t' | (typeof HEADS)[number]>;
  const short = keys.filter((h) => amount[h] - Math.abs(held[h] ?? 0) > Math.max(1, w.tolerance));
  if (!short.length) return null;
  const add = effectDelta(docs.justifications.lines, target, d.key, amount);
  if (keys.every((h) => Math.abs(add[h]) < 0.005)) return null;
  const nextDoc = writeEffect(docs.gstr9, target, add, 1, w.g9.t12);
  return {
    title: `${d.label}: ${meta.short} does not hold what the remark says`,
    what: `The remark means ${meta.short}, but ${short.map((h) => `${HEAD_NAME[h]} there is ${rs(held[h] ?? 0)} against ${rs(amount[h])}`).join(', ')}.`,
    fixes: [{
      id: 'effect', label: `Add it to ${meta.short}`,
      writes: [
        { doc: 'gstr9', path: [target], value: nextDoc[target] }, ...(docs.gstr9.f ? [{ doc: 'gstr9' as DocKey, path: ['f'], value: nextDoc.f }] : []),
        { doc: 'justifications', path: ['lines', d.key, 'effect'], value: { ...e, amount, status: 'applied', wrote: true, written: add, ...(target === 't12' && (docs.gstr9.t12 ?? null) === null ? { restoreComputed: true } : {}) } },
      ],
      shows: keys.filter((h) => Math.abs(add[h]) > 0.004).map((h) => ({ label: `${meta.short}, ${HEAD_NAME[h]}`, from: rs(held[h] ?? 0), to: rs((held[h] ?? 0) + add[h]) })),
      sure: 'The remark is right.',
    }],
  };
}

function lineFindings({ docs, workings: w, remarkFloors }: HelpInput): HelpFinding[] {
  const floors = new Map((remarkFloors ?? []).map((f) => [f.id, f] as const));
  const out: Array<Omit<HelpFinding, 'sig'>> = [];
  w.diffs.forEach((d) => {
    const text = d.justification?.text?.trim() ?? '';
    const nineC = isGstr9cLine(d.key);
    const remark: HelpFinding['remark'] = d.mustTie || d.key === 'pay.balance' || d.key === 'itc.t13' ? undefined : nineC ? 'person' : 'reason';
    const base = { id: `line.${d.key}`, step: d.step, lineKey: d.key, amount: big(d), fixes: lineFixes(docs, d), remark };
    if (d.open) {
      const why = d.mustTie ?? (d.saysOther ? `${d.saysOther.text} ${d.saysOther.more ?? ''}`.trim() : null) ?? d.stopped ?? (text && hasBlanks(text) ? 'A detail in [brackets] was never filled in the saved remark.' : d.remarkMissing ? `GSTR-9C ${d.remarkMissing} is blank. A person writes the reason there.`
        : d.remarkDiffers ? `${d.remarkDiffers} say two different things. Keep one wording.`
          : d.stale ? 'The difference changed after its reason was written.'
            : d.bvp?.problem && text ? d.bvp.problem : 'It has no reason yet.');
      out.push({ ...base, level: 'open', title: d.label, what: `${diffWords(d)} ${why}`.trim() });
      return;
    }
    if (d.untied) {
      // Payables' own line asks for the payment once; the lines that wait for it are named there.
      if (d.key !== 'pay.balance' && w.diffs.some((l) => l.key === 'pay.balance' && l.untied)) return;
      const waiting = d.key === 'pay.balance' ? w.diffs.filter((l) => l.untied && !l.open && l.key !== d.key).map((l) => l.label) : [];
      out.push({ ...base, remark: undefined, level: 'open', title: d.label, what: `${diffWords(d)} ${d.untiedWhy ?? 'Payables has a balance not yet set off.'}${waiting.length ? ` Waiting for it: ${waiting.slice(0, 6).join('; ')}${waiting.length > 6 ? ` and ${waiting.length - 6} more` : ''}.` : ''}`.trim(), target: { step: 'payables', tab: { payablestab: 'register' }, label: 'Payables › Set-off register' } });
      return;
    }
    if (text && hasBlanks(text)) { out.push({ ...base, level: 'wrong', title: `${d.label}: the remark has blanks`, what: 'A detail in [brackets] was never filled in the saved remark.' }); return; }
    const t = tallyLine(d, w.tolerance);
    if (t && tallyNeedsLook(t)) { out.push({ ...base, level: 'check', title: `${d.label}: the figures in the remark do not tally`, what: `${t.text}${t.hint ? ` ${t.hint}` : ''}` }); return; }
    const e = nineC ? null : wrongEffect(docs, w, d);
    if (e) { out.push({ ...base, ...e, level: 'wrong' }); return; }
    const f = floors.get(d.key);
    if (f) out.push({ ...base, level: 'wrong', title: `${d.label}: the remark is to be corrected`, what: f.why });
  });
  return out as HelpFinding[];
}

/** Everything that looks wrong in the working, the most important first. */
export function buildHelp(x: HelpInput): HelpFinding[] {
  const bu = buFindings(x);
  const all = [...bu, ...lineFindings(x), ...tableFindings(x, bu.some((f) => f.id === 'bu.fix')), ...hsnFindings(x), ...rowFindings(x.docs, x.workings), ...monthFindings(x.docs, x.workings)];
  return all
    .map((f) => ({ ...f, sig: digestOf(JSON.stringify([f.title, f.what, f.lineKey ? x.workings.diffs.find((d) => d.key === f.lineKey)?.justification?.text ?? '' : ''])) }))
    .sort((a, b) => RANK[a.level] - RANK[b.level] || b.amount - a.amount || FIRST.indexOf(a.step) - FIRST.indexOf(b.step));
}
const FIRST: StepKey[] = ['portal', 'sales', 'purchases', 'duties', 'rcm', 'outward', 'itc', 'annexures', 'gstr9', 'gstr9c', 'notice', 'review', 'payables'];

// ───────────────────────── "Not a mistake" ─────────────────────────

export interface HelpMark { sig: string; reason: string; by: string | null; at: string }
/** An open difference is answered by its reason, not set aside; the rest may be marked not a mistake while it reads the same. */
export const setAside = (f: Pick<HelpFinding, 'id' | 'sig' | 'level'>, marks: Record<string, HelpMark>): HelpMark | null =>
  (f.level !== 'open' && marks[f.id]?.sig === f.sig ? marks[f.id] : null);

// ───────────────────────── Reasons that would hold ─────────────────────────

/** Stands in for a remark while a reason is tried: it says why and names every kind of proof, so only the figures decide. */
const TRIAL = 'Trial of the reason only, never saved: explained by the documents on record; DRC-03 ARN AD240000000000X dated 01/06/2026 and the GSTR-3B of May 2026.';

/**
 * The reasons that would close this books-vs-portal line on today's figures, tried one by one on the engine itself. Run
 * when the person opens the finding or asks the assistant, not on every change.
 */
export function reasonsThatHold(docs: AnnualReturnDocs, w: Workings, key: string): Array<{ key: BvpDisposition; label: string; hint: string }> {
  const d = w.diffs.find((x) => x.key === key);
  if (!d?.bvp || !d.requiresReason || d.mustTie || isGstr9cLine(key)) return [];
  return bvpDispositionsFor(key).filter((o) => {
    const line = { text: TRIAL, disposition: o.key, diffAt: d.diff, by: null, at: '' };
    const ctx: WorkspaceContext = w.ctx;
    const t = computeWorkings({ ...docs, justifications: { lines: { ...docs.justifications.lines, [key]: line } } }, ctx).diffs.find((x) => x.key === key);
    return !!t && !t.open;
  }).map((o) => ({ key: o.key, label: o.label, hint: o.hint }));
}

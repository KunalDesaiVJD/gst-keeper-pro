// Putting the Tally draft into a working, and taking it out again (docs/GSTR9_9C_WORKINGS.md §84). Pure.
//
// The draft fills blanks and its own earlier figures, nothing else. A figure a person typed, or changed after the draft,
// stays, and the Tally figure is listed beside it. Undo takes off only what the draft wrote and nobody changed since.
import { FY_MONTHS, type AnnualReturnDocs, type MonthKey, type NonTaxRow, type PurchaseRow, type RcmCategory, type SalesRow, type TaxIn } from '../types';
import { DTI_GROUPS, isDraftId, type Draft, type DtoGroup } from './draft';
import { r2 } from './split';

/** What the draft last wrote, by place; how a later run and Undo know its own figures. */
export interface Written {
  partA: SalesRow[]; partB: NonTaxRow[]; purchases: PurchaseRow[]; rcm: RcmCategory[];
  /** "apr.sales" → the figure. */
  dto: Record<string, TaxIn>; dti: Record<string, TaxIn>;
  audited: number | null;
}
export const nothingWritten = (): Written => ({ partA: [], partB: [], purchases: [], rcm: [], dto: {}, dti: {}, audited: null });

/** A figure left as typed, with Tally's beside it. */
export interface Kept { sheet: SheetName; place: string; typed: number; tally: number }
export type SheetName = 'Sales' | 'Purchases & ITC' | 'Duties & Taxes (output)' | 'Duties & Taxes (input)' | 'RCM';
export type DraftDocs = Pick<AnnualReturnDocs, 'sales' | 'purchases' | 'duties_output' | 'duties_input' | 'rcm'>;
export const DRAFT_SHEETS = ['sales', 'purchases', 'duties_output', 'duties_input', 'rcm'] as const;

const MONTH = (m: MonthKey) => m[0].toUpperCase() + m.slice(1);
const DTI_WORDS: Record<(typeof DTI_GROUPS)[number], string> = { purchase: 'Purchase', debitNote: 'Debit note', suspRev: 'ITC reversed', suspRev180: 'ITC reversed, 180 days', suspReclaim: 'ITC reclaimed', suspReclaim180: 'ITC reclaimed, 180 days' };
const DTO_WORDS: Record<DtoGroup, string> = { sales: 'Sales', creditNote: 'Credit note' };
const tot = (t: TaxIn) => r2(t.i + t.c + (t.s ?? t.c) + t.x);
const blank = (t: TaxIn) => !t.i && !t.c && !t.s && !t.x;
const sameTax = (a: TaxIn, b: TaxIn | undefined) => !!b && r2(a.i) === r2(b.i) && r2(a.c) === r2(b.c) && r2(a.s ?? a.c) === r2(b.s ?? b.c) && r2(a.x) === r2(b.x);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** Same content, whatever order the keys came back from the database in. */
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

interface Row { id: string }
/**
 * One list of a sheet. A list that already holds a typed row Tally has no ledger for (an entry by totals, or another
 * spelling) takes no new row: adding beside it would count the same money twice.
 */
function mergeRows<R extends Row>(now: R[], draft: R[], was: R[], name: (r: R) => string, value: (r: R) => number, sheet: SheetName, known: Set<string>, kept: Kept[]): { rows: R[]; wrote: R[] } {
  const last = new Map(was.map((r) => [r.id, r]));
  const mine = (r: R) => isDraftId(r.id) && same(r, last.get(r.id));
  const typed = now.filter((r) => !mine(r) && (name(r).trim() || value(r)));
  const loose = typed.some((r) => !known.has(norm(name(r))));
  const held = new Set(typed.map((r) => norm(name(r))));
  // A row the draft wrote and a person took out stays out.
  const here = new Set(now.map((r) => r.id));
  const removed = new Set(was.filter((r) => !here.has(r.id)).map((r) => r.id));
  const wrote = draft.filter((r) => !loose && !held.has(norm(name(r))) && !removed.has(r.id));
  if (!loose) for (const r of draft) if (removed.has(r.id) && !held.has(norm(name(r)))) kept.push({ sheet, place: `${name(r)} (row taken out by a person)`, typed: 0, tally: r2(value(r)) });
  const by = (rows: R[]) => { const m = new Map<string, { label: string; v: number }>(); for (const r of rows) { const k = norm(name(r)); const g = m.get(k) ?? { label: name(r), v: 0 }; g.v += value(r); m.set(k, g); } return m; };
  const d = by(draft); const t = by(typed);
  if (loose && typed.length) {
    const sum = (m: Map<string, { v: number }>) => r2([...m.values()].reduce((a, g) => a + g.v, 0));
    for (const k of new Set([...t.keys(), ...d.keys()])) if (r2(t.get(k)?.v ?? 0) !== r2(d.get(k)?.v ?? 0)) kept.push({ sheet, place: t.get(k)?.label ?? d.get(k)!.label, typed: r2(t.get(k)?.v ?? 0), tally: r2(d.get(k)?.v ?? 0) });
    if (sum(t) !== sum(d)) kept.push({ sheet, place: 'Total of this list', typed: sum(t), tally: sum(d) });
  } else for (const [k, g] of t) if (r2(g.v) !== r2(d.get(k)?.v ?? 0)) kept.push({ sheet, place: g.label, typed: r2(g.v), tally: r2(d.get(k)?.v ?? 0) });
  // What was taken out is remembered with what was written, so the next run leaves it out too.
  return { rows: [...now.filter((r) => !mine(r)), ...wrote], wrote: [...wrote, ...(draft.length ? was.filter((r) => removed.has(r.id)) : [])] };
}

const rcmValue = (c: RcmCategory) => FY_MONTHS.reduce((a, m) => a + (Number(c.months?.[m]?.taxable) || 0), 0);

/** The working with the draft in it. `draft` null = Undo. */
export function applyDraft(docs: DraftDocs, draft: Draft | null, was: Written, ledgerNames: string[]): { docs: DraftDocs; written: Written; kept: Kept[] } {
  const known = new Set(ledgerNames.map(norm));
  const kept: Kept[] = [];
  const a = mergeRows(docs.sales.partA, draft?.partA ?? [], was.partA, (r) => r.ledger, (r) => r.taxable, 'Sales', known, kept);
  const b = mergeRows(docs.sales.partB, draft?.partB ?? [], was.partB, (r) => r.ledger, (r) => r.amount, 'Sales', known, kept);
  const p = mergeRows(docs.purchases.rows, draft?.purchases ?? [], was.purchases, (r) => r.ledger, (r) => r.taxable, 'Purchases & ITC', known, kept);
  const r = mergeRows(docs.rcm.categories, draft?.rcm ?? [], was.rcm, (c) => c.name, rcmValue, 'RCM', known, kept);
  const written: Written = { partA: a.wrote, partB: b.wrote, purchases: p.wrote, rcm: r.wrote, dto: {}, dti: {}, audited: null };

  const cell = (now: TaxIn, tally: TaxIn | undefined, last: TaxIn | undefined, put: (t: TaxIn) => void, sheet: SheetName, place: string): TaxIn => {
    if (!sameTax(now, last) && (!blank(now) || (draft && last && !blank(last)))) {
      if (last) put(last);
      if (draft && !sameTax(now, tally)) kept.push({ sheet, place, typed: tot(now), tally: tally ? tot(tally) : 0 });
      return now;
    }
    if (!tally || blank(tally)) return last && !blank(now) ? { i: 0, c: 0, s: null, x: 0 } : now;
    put(tally);
    return sameTax(now, tally) ? now : tally;
  };
  const dto = { ...docs.duties_output.months };
  const dti = { ...docs.duties_input.months };
  for (const m of FY_MONTHS) {
    const o = { ...dto[m] };
    for (const g of ['sales', 'creditNote'] as const) {
      // A rate-wise breakup is a person's entry, even at nil.
      if (o.rateWise?.[g]?.length) { if (draft && !sameTax(o[g], draft.dto[m][g])) kept.push({ sheet: 'Duties & Taxes (output)', place: `${MONTH(m)}, ${DTO_WORDS[g]}`, typed: tot(o[g]), tally: tot(draft.dto[m][g]) }); continue; }
      o[g] = cell(o[g], draft?.dto[m][g], was.dto[`${m}.${g}`], (t) => { written.dto[`${m}.${g}`] = t; }, 'Duties & Taxes (output)', `${MONTH(m)}, ${DTO_WORDS[g]}`);
    }
    dto[m] = o;
    const i = { ...dti[m] };
    for (const g of DTI_GROUPS) {
      if ((g === 'purchase' || g === 'debitNote') && i.rateWise?.[g]?.length) { if (draft && !sameTax(i[g], draft.dti[m][g])) kept.push({ sheet: 'Duties & Taxes (input)', place: `${MONTH(m)}, ${DTI_WORDS[g]}`, typed: tot(i[g]), tally: tot(draft.dti[m][g]) }); continue; }
      i[g] = cell(i[g], draft?.dti[m][g], was.dti[`${m}.${g}`], (t) => { written.dti[`${m}.${g}`] = t; }, 'Duties & Taxes (input)', `${MONTH(m)}, ${DTI_WORDS[g]}`);
    }
    dti[m] = i;
  }

  let audited = docs.sales.auditReportTotal;
  const want = draft?.audited ?? null;
  if (audited === null || (was.audited !== null && audited === was.audited)) { audited = want; written.audited = want; }
  else if (want !== null && r2(audited) !== r2(want)) kept.push({ sheet: 'Sales', place: 'Total income as per the audit report', typed: audited, tally: want });

  return {
    docs: {
      sales: { ...docs.sales, partA: a.rows, partB: b.rows, auditReportTotal: audited },
      purchases: { ...docs.purchases, rows: p.rows },
      duties_output: { ...docs.duties_output, months: dto },
      duties_input: { ...docs.duties_input, months: dti },
      rcm: { ...docs.rcm, categories: r.rows },
    },
    written, kept,
  };
}

/** The sheets a run changes: only these are saved. */
export const changedSheets = (was: DraftDocs, now: DraftDocs) => DRAFT_SHEETS.filter((k) => !same(was[k], now[k]));

/** Places the draft wrote: what the run's summary and the papers count. */
export const writtenCount = (w: Written): number => w.partA.length + w.partB.length + w.purchases.length + w.rcm.length + Object.keys(w.dto).length + Object.keys(w.dti).length + (w.audited === null ? 0 : 1);

/**
 * The draft against a working as it stands, writing nothing: each ledger and month where the two differ, and the totals.
 * How a finished client is tested before the draft is switched on.
 */
export function compareDraft(docs: DraftDocs, draft: Draft): { differs: Kept[]; totals: Kept[] } {
  const differs: Kept[] = [];
  const list = <R>(sheet: SheetName, now: R[], tally: R[], name: (r: R) => string, value: (r: R) => number) => {
    const m = new Map<string, Kept>();
    const add = (r: R, k: 'typed' | 'tally') => { const n = norm(name(r)); const g = m.get(n) ?? { sheet, place: name(r), typed: 0, tally: 0 }; g[k] += value(r); m.set(n, g); };
    now.forEach((r) => add(r, 'typed')); tally.forEach((r) => add(r, 'tally'));
    for (const g of m.values()) if (Math.abs(g.typed - g.tally) >= 1) differs.push({ ...g, typed: r2(g.typed), tally: r2(g.tally) });
  };
  list('Sales', docs.sales.partA, draft.partA, (r) => r.ledger, (r) => r.taxable);
  list('Sales', docs.sales.partB, draft.partB, (r) => r.ledger, (r) => r.amount);
  list('Purchases & ITC', docs.purchases.rows, draft.purchases, (r) => r.ledger, (r) => r.taxable);
  list('RCM', docs.rcm.categories.filter((c) => !c.paidFor), draft.rcm, (c) => c.name, rcmValue);
  const totals: Kept[] = [];
  const sum = <R>(rows: R[], f: (r: R) => number) => r2(rows.reduce((a, r) => a + (Number(f(r)) || 0), 0));
  const taxOf = (r: { igst: number; cgst: number; sgst: number | null; cess: number }) => r.igst + r.cgst + (r.sgst ?? r.cgst) + r.cess;
  const row = (sheet: SheetName, place: string, typed: number, tally: number) => totals.push({ sheet, place, typed, tally });
  row('Sales', 'Taxed income, value', sum(docs.sales.partA, (r) => r.taxable), sum(draft.partA, (r) => r.taxable));
  row('Sales', 'Taxed income, tax', sum(docs.sales.partA, taxOf), sum(draft.partA, taxOf));
  row('Sales', 'Income without GST', sum(docs.sales.partB, (r) => r.amount), sum(draft.partB, (r) => r.amount));
  row('Purchases & ITC', 'Purchases with ITC, value', sum(docs.purchases.rows, (r) => r.taxable), sum(draft.purchases, (r) => r.taxable));
  row('Purchases & ITC', 'ITC', sum(docs.purchases.rows, taxOf), sum(draft.purchases, taxOf));
  row('RCM', 'Reverse charge, value', sum(docs.rcm.categories.filter((c) => !c.paidFor), rcmValue), sum(draft.rcm, rcmValue));
  const months = [['Duties & Taxes (output)', ['sales', 'creditNote'], docs.duties_output.months, draft.dto, DTO_WORDS], ['Duties & Taxes (input)', DTI_GROUPS, docs.duties_input.months, draft.dti, DTI_WORDS]] as const;
  for (const [sheet, groups, now, tally, words] of months) for (const g of groups) {
    const t = (src: unknown, m: MonthKey) => tot((src as Record<MonthKey, Record<string, TaxIn>>)[m][g]);
    for (const m of FY_MONTHS) if (Math.abs(t(now, m) - t(tally, m)) >= 1) differs.push({ sheet, place: `${MONTH(m)}, ${(words as Record<string, string>)[g]}`, typed: t(now, m), tally: t(tally, m) });
    row(sheet, (words as Record<string, string>)[g], r2(FY_MONTHS.reduce((a, m) => a + t(now, m), 0)), r2(FY_MONTHS.reduce((a, m) => a + t(tally, m), 0)));
  }
  return { differs, totals: totals.filter((x) => x.typed || x.tally) };
}

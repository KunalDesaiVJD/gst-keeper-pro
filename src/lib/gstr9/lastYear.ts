// Figures brought from last year's GSTR-9 / 9C into this year's working (docs/GSTR9_9C_WORKINGS.md §90).
// Source: the return filed on the portal; where that cannot be read, our own LOCKED working of last year, marked so.
// A blank cell takes the figure and is frozen (annual_return_last_year, held by the database); a figure a person had
// typed stays and both are shown; what the law or the form leaves open is asked, never filled. Pure.
import { c9ExtraLiability, c9Figure, type C9Reading } from './filed9cPdf';
import { filedG9Paid, filedG9Sections } from './filedG9Tables';
import type { Workings } from './engine';
import type { LastYearSources } from './lastYearLoad';
import type { Drc03Filing } from './payables';
import { FY_MONTHS, type AnnualReturnDocs, type DocKey, type Tax, type TaxIn } from './types';

export const LAST_YEAR_DUTY = 'edit_annual_last_year_figures';

/** One place of this year's working that last year's return settles. The database holds the same list. */
export type LastYearKey = 'a4.c8' | 'a4.c10' | 'a4.c11' | 'a4.c12' | 'a4.c13' | 'lye' | 't14' | '5B' | '5I' | 'advOpen' | 'unbOpen';
interface Place { doc: DocKey; path: string[]; label: string; from: string; step: string; money?: boolean }
export const PLACES: Record<LastYearKey, Place> = {
  'a4.c8': { doc: 'annexures', path: ['a4', 'c8'], label: 'Annexure-4, clause 8 (8C)', from: 'GSTR-9 Table 8C', step: 'annexures' },
  'a4.c10': { doc: 'annexures', path: ['a4', 'c10'], label: 'Annexure-4, clause 10', from: 'GSTR-9 Table 10', step: 'annexures' },
  'a4.c11': { doc: 'annexures', path: ['a4', 'c11'], label: 'Annexure-4, clause 11', from: 'GSTR-9 Table 11', step: 'annexures' },
  'a4.c12': { doc: 'annexures', path: ['a4', 'c12'], label: 'Annexure-4, clause 12', from: 'GSTR-9 Table 12', step: 'annexures' },
  'a4.c13': { doc: 'annexures', path: ['a4', 'c13'], label: 'Annexure-4, clause 13', from: 'GSTR-9 Table 13', step: 'annexures' },
  lye: { doc: 'duties_input', path: ['lastYearEffect'], label: 'Last Year Effect (GSTR-9 6A1, GSTR-9C 12B)', from: 'GSTR-9 Table 13', step: 'duties' },
  t14: { doc: 'notice', path: ['prevYearT14'], label: 'Notice format, row 10', from: 'GSTR-9 Table 14, paid', step: 'notice' },
  '5B': { doc: 'gstr9c', path: ['t5', 'B'], label: 'GSTR-9C 5B, opening unbilled revenue', from: 'GSTR-9C 5H', step: 'gstr9c', money: true },
  '5I': { doc: 'gstr9c', path: ['t5', 'I'], label: 'GSTR-9C 5I, opening unadjusted advances', from: 'GSTR-9C 5C', step: 'gstr9c', money: true },
  advOpen: { doc: 'gstr9c', path: ['builderAdv', 'openingAdvance'], label: 'Builder advances, opening advance (5I)', from: 'GSTR-9C 5C', step: 'sales', money: true },
  unbOpen: { doc: 'gstr9c', path: ['builderAdv', 'openingUnbilled'], label: 'Builder advances, opening unbilled revenue (5B)', from: 'GSTR-9C 5H', step: 'sales', money: true },
};
export const LAST_YEAR_KEYS = Object.keys(PLACES) as LastYearKey[];

export type LastYearSource = 'filed' | 'filed_pdf' | 'working';
export const SOURCE_WORDS: Record<LastYearSource, string> = {
  filed: 'Filed GSTR-9, from the portal', filed_pdf: 'Filed GSTR-9C, from its PDF', working: 'Our locked working of last year',
};
export type LastYearValue = Tax | number;

/** What the database holds of one filled figure. */
export interface LastYearRow {
  key: LastYearKey;
  value: LastYearValue;
  source: LastYearSource;
  arn: string | null;
  filledAt: string;
  filledBy: string | null;
  /** Typed over by a holder of the duty, with a reason. */
  changed: { value: LastYearValue; reason: string; by: string | null; at: string } | null;
}

/** Last year's figures from one source; undefined = that source does not say. */
export type LastYearFigures = Partial<Record<'c8' | 'c10' | 'c11' | 'c12' | 'c13' | 't14', Tax>> & { B?: number; C?: number; E?: number; H?: number; O?: number; c12C?: number };

export interface LastYearInput {
  financialYear: string;
  docs: AnnualReturnDocs;
  no9c: boolean;
  noItcBuilder: boolean;
  isBuilder: boolean;
  /** An earlier year holds the builder's roll-forward, so its closing carries by itself. */
  builderCarries: boolean;
  /** ITC claimed (Table 4A) in this FY's GSTR-3Bs of April to November; null = none of them is held. */
  claimedToNov: Tax | null;
  /** Some GSTR-3B of April to November is not held, so the claim above may be short. */
  monthsMissing: boolean;
  /** ITC re-claimed (4D(1)) in the same GSTR-3Bs. */
  reclaimed: number;
  g9: { figures: LastYearFigures; arn: string | null } | null;
  /** Why there is no filed GSTR-9 of last year ("Not pulled", "Not filed on the portal" …). */
  g9Why: string;
  c9: { figures: LastYearFigures; arn: string | null } | null;
  c9Why: string;
  /** Our own working of last year, only when locked. */
  working: LastYearFigures | null;
  rows: LastYearRow[];
}

/**
 *  fill     blank here: put in and frozen         filled   in, and frozen
 *  changed  typed over by duty, with its reason   differs  a person typed another figure: kept, both shown
 *  ask      last year's return leaves it open     nil      nil last year, nothing to bring
 *  none     no source                             off      does not apply to this client
 */
export type LastYearState = 'fill' | 'filled' | 'changed' | 'differs' | 'ask' | 'nil' | 'none' | 'off';
export const STATE_WORDS: Record<LastYearState, string> = {
  fill: 'To be filled', filled: 'Filled, frozen', changed: 'Changed by duty', differs: 'Typed here differs', ask: 'To be decided', nil: 'Nil last year', none: 'Not available', off: 'Not applicable',
};
/** A person has to look: left open, or unlike what is typed. */
export const needsDecision = (i: { state: LastYearState }): boolean => i.state === 'ask' || i.state === 'differs';
export interface LastYearItem {
  key: LastYearKey;
  place: Place;
  state: LastYearState;
  /** Last year's figure. */
  last: LastYearValue | null;
  /** What stands here now. */
  here: LastYearValue | null;
  source: LastYearSource | null;
  arn: string | null;
  why: string;
  row: LastYearRow | null;
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const asTax = (v: LastYearValue | null | undefined): Tax => (typeof v === 'number' ? { i: v, c: 0, s: 0, x: 0 } : { i: v?.i ?? 0, c: v?.c ?? 0, s: v?.s ?? 0, x: v?.x ?? 0 });
export const isNil = (v: LastYearValue | null | undefined): boolean => HEADS.every((h) => Math.abs(asTax(v)[h]) < 0.005);
export const sameValue = (a: LastYearValue | null | undefined, b: LastYearValue | null | undefined, by = 0.005): boolean => HEADS.every((h) => Math.abs(asTax(a)[h] - asTax(b)[h]) <= by);

const at = (o: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
/** The figure of a place as the working holds it now; null = the place does not exist (no roll-forward started). */
export function hereOf(docs: AnnualReturnDocs, key: LastYearKey): LastYearValue | null {
  const p = PLACES[key];
  const v = at(docs[p.doc], p.path);
  if (p.money) return p.path[0] === 'builderAdv' && !docs.gstr9c.builderAdv ? null : r2(Number(v) || 0);
  const t = v as TaxIn | undefined;
  return { i: r2(t?.i ?? 0), c: r2(t?.c ?? 0), s: r2(t?.s ?? t?.c ?? 0), x: r2(t?.x ?? 0) };
}
/** The doc with a figure written in its place. */
export function putValue<K extends DocKey>(doc: AnnualReturnDocs[K], key: LastYearKey, v: LastYearValue): AnnualReturnDocs[K] {
  const set = (o: Record<string, unknown>, [k, ...rest]: string[], x: unknown): Record<string, unknown> => ({ ...o, [k]: rest.length ? set((o[k] as Record<string, unknown>) ?? {}, rest, x) : x });
  return set(doc as unknown as Record<string, unknown>, PLACES[key].path, typeof v === 'number' ? v : { ...v }) as unknown as AnnualReturnDocs[K];
}

/** The figure a frozen place holds: last year's, or the one typed over it by duty. */
export const standing = (r: LastYearRow): LastYearValue => r.changed?.value ?? r.value;
/** The frozen places a change of a sheet would touch with any other figure; empty when none. The database refuses the same. */
export function frozenClash<K extends DocKey>(rows: LastYearRow[], key: K, before: AnnualReturnDocs[K] | undefined, after: AnnualReturnDocs[K] | undefined): LastYearKey[] {
  const val = (d: unknown, k: LastYearKey): LastYearValue | null => (d ? hereOf({ [key]: d } as unknown as AnnualReturnDocs, k) : null);
  return rows.filter((r) => PLACES[r.key].doc === key).filter((r) => {
    const b = val(after, r.key);
    // The roll-forward taken off altogether takes its openings with it.
    if (b === null) return false;
    return !sameValue(val(before, r.key) ?? 0, b) && !sameValue(standing(r), b);
  }).map((r) => r.key);
}
/** Said where a frozen figure stands. */
export const frozenTitle = (r: LastYearRow): string => r.changed
  ? `Typed over last year's figure by ${r.changed.by ?? 'staff'}: ${r.changed.reason}. Change it on Portal data, Last year.`
  : `From last year: ${PLACES[r.key].from} (${SOURCE_WORDS[r.source].toLowerCase()}${r.arn ? `, ARN ${r.arn}` : ''}). Frozen; it is changed on Portal data, Last year, with the duty Edit figures brought from last year.`;

/** Last year's figures out of the filed GSTR-9 as pulled. A table that did not come leaves its figure out. */
export function figuresOfG9(summary: unknown): LastYearFigures {
  const out: LastYearFigures = {};
  const lines = filedG9Sections(summary).filter((s) => s.state !== 'not_read').flatMap((s) => s.lines);
  const of = (no: string): Tax | undefined => {
    const l = lines.find((x) => x.no === no);
    return l && [l.igst, l.cgst, l.sgst, l.cess].every((x) => typeof x === 'number') ? { i: r2(l.igst as number), c: r2(l.cgst as number), s: r2(l.sgst as number), x: r2(l.cess as number) } : undefined;
  };
  ([['c8', '8C'], ['c10', '10'], ['c11', '11'], ['c12', '12'], ['c13', '13']] as const).forEach(([k, no]) => { const t = of(no); if (t) out[k] = t; });
  const paid = filedG9Paid(summary);
  if (!paid.unread.includes('Table 14')) {
    const head = (h: string) => { const l = paid.lines.find((x) => x.table === '14' && x.head.startsWith(h)); return r2(typeof l?.paid === 'number' ? l.paid : 0); };
    out.t14 = { i: head('IGST'), c: head('CGST'), s: head('SGST'), x: head('Cess') };
  }
  return out;
}
/** Last year's turnover as filed (5N + 10 - 11); null = not read. */
export function turnoverOfG9(summary: unknown): number | null {
  const l = filedG9Sections(summary).flatMap((s) => s.lines);
  const v = (l.find((x) => x.label.startsWith('Total turnover (5N')) ?? l.find((x) => x.no === '5N'))?.value;
  return typeof v === 'number' ? v : null;
}
/** Last year's figures out of the filed GSTR-9C's PDF; only from a table whose own sum proves it. */
export function figuresOf9c(r: C9Reading): LastYearFigures {
  const out: LastYearFigures = {};
  (['B', 'C', 'E', 'H', 'O'] as const).forEach((k) => { const v = c9Figure(r, '5', k); if (v !== null) out[k] = v; });
  const c = c9Figure(r, '12', 'C');
  if (c !== null) out.c12C = c;
  return out;
}

const inr = (n: number) => r2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function lastYearItems(x: LastYearInput): LastYearItem[] {
  const builderOn = !!x.docs.gstr9c.builderAdv;
  return LAST_YEAR_KEYS.map((key): LastYearItem => {
    const place = PLACES[key];
    const row = x.rows.find((r) => r.key === key) ?? null;
    const here = hereOf(x.docs, key);
    const is9c = place.doc === 'gstr9c';
    const pick = (f: LastYearFigures | null | undefined): LastYearValue | undefined => {
      if (!f) return undefined;
      if (key === 'lye') return f.c13;
      if (key === 't14') return f.t14;
      if (key === '5B' || key === 'unbOpen') return f.H;
      if (key === '5I' || key === 'advOpen') return f.C;
      return f[key.slice(3) as 'c8'];
    };
    const filed = pick(is9c ? x.c9?.figures : x.g9?.figures);
    const own = pick(x.working);
    const last = filed ?? own ?? null;
    const source: LastYearSource | null = filed !== undefined ? (is9c ? 'filed_pdf' : 'filed') : own !== undefined ? 'working' : null;
    const arn = filed !== undefined ? (is9c ? x.c9?.arn : x.g9?.arn) ?? null : null;
    const make = (state: LastYearState, why: string): LastYearItem => ({ key, place, state, last, here, source, arn, why, row });

    if (is9c && x.no9c) return make('off', 'GSTR-9C is not filed for this client and year.');
    if (key === 'lye' && x.noItcBuilder) return make('off', 'A builder on the scheme without ITC.');
    if (key === 'advOpen' || key === 'unbOpen') {
      if (!x.isBuilder) return make('off', 'Builder clients only.');
      if (x.builderCarries) return make('off', 'Carried from the year before in the roll-forward.');
      if (!builderOn) return make('off', 'Starts with the roll-forward on Sales, Advances.');
    }
    if ((key === '5B' || key === '5I') && builderOn) return make('off', 'Comes from the Builder roll-forward on Sales, Advances.');

    if (row) {
      if (row.changed) return make('changed', `${row.changed.by ?? 'Staff'}: ${row.changed.reason}`);
      // A better source arrived after it was filled from our own working.
      if (source && source !== 'working' && row.source === 'working' && last !== null && !sameValue(last, row.value)) return make('fill', `The filed return shows another figure than our working did (${typeof row.value === 'number' ? inr(row.value) : HEADS.map((h) => inr(asTax(row.value)[h])).join(' / ')}).`);
      return sameValue(here, row.value) ? make('filled', `From last year's ${place.from}.`) : make('fill', 'Filled before; it goes back in its place.');
    }
    if (last === null) {
      const why = is9c ? x.c9Why : x.g9 ? `${place.from} did not come with the filed return.` : x.g9Why;
      return make('none', why);
    }
    if (is9c) {
      const f = filed !== undefined ? x.c9!.figures : x.working!;
      if (!f.C && !f.H && Math.abs(f.O ?? 0) >= 1) return make('ask', `Last year's 5C and 5H are nil but 5O holds ${inr(f.O!)}: an advance or unbilled revenue may be inside it. Type the opening from last year's working.`);
      if (filed !== undefined && own !== undefined && !sameValue(filed, own, 1)) return make('ask', `The filed GSTR-9C shows ${inr(filed as number)}; our locked working of last year shows ${inr(own as number)}. Decide which one stands.`);
    }
    if (isNil(last)) return isNil(here) ? make('nil', `Nil in last year's ${place.from}.`) : make('differs', `Nil in last year's ${place.from}, but a figure is typed here.`);
    if (key === 'lye') {
      if (x.docs.gstr9.t6A1) return make(sameValue(asTax({ ...x.docs.gstr9.t6A1, s: x.docs.gstr9.t6A1.s ?? x.docs.gstr9.t6A1.c }), last, 1) ? 'nil' : 'differs', 'GSTR-9 6A1 is typed on ITC reco, so it stands.');
      const t = asTax(last);
      if (isNil(here)) {
        if (!x.claimedToNov) return make('ask', "This year's GSTR-3Bs are not pulled, so it is not known whether they claimed it.");
        const short = HEADS.filter((h) => t[h] > x.claimedToNov![h] + 1);
        if (short.length && x.monthsMissing) return make('ask', "Some GSTR-3Bs of April to November are not pulled, so it is not known whether they claimed all of it.");
        if (short.length) return make('ask', `The GSTR-3Bs of April to November claimed less ITC than last year's Table 13, so all of it was not claimed by the cut-off of section 16(4).`);
      }
    }
    if (here === null || isNil(here) || sameValue(here, last, 1)) {
      return make('fill', key === 'lye' && x.reclaimed > 0
        ? `GSTR-3B 4(D)(1) shows ${inr(x.reclaimed)} re-claimed this year: any part reversed earlier under Rule 37 or 37A belongs in 6H, not 6A1.`
        : `From last year's ${place.from}.`);
    }
    return make('differs', 'A person typed another figure here; it is kept.');
  });
}

// ── Pointers: to look at, never filled ──────────────────────────────────────
export interface LastYearPointer { id: string; text: string; step: string }
export interface PointerInput {
  g9Summary: unknown | null;
  g9: LastYearFigures | null;
  c9: C9Reading | null;
  /** This year's 12B, all heads. */
  t12B: number;
  no9c: boolean;
  /** Tax paid by DRC-03s filed after last year's end that name that year, or no year. */
  drc03Tax: number;
  lastFy: string;
}
export function lastYearPointers(x: PointerInput): LastYearPointer[] {
  const out: LastYearPointer[] = [];
  const sum = (t?: Tax) => (t ? HEADS.reduce((a, h) => a + t[h], 0) : 0);
  if (x.g9 && (!isNil(x.g9.c10) || !isNil(x.g9.c11))) out.push({ id: 't10', step: 'outward', text: `Last year's Tables 10 and 11 carry tax of ${inr(sum(x.g9.c10))} and ${inr(sum(x.g9.c11))}, reported in this year's returns. Check Outward reco, Previous FY supplies. The portal sometimes leaves them out by itself, so nothing is filled.` });
  const seven = x.g9Summary ? filedG9Sections(x.g9Summary).find((s) => s.table === '7' && s.state === 'read') : undefined;
  const back = (seven?.lines ?? []).filter((l) => ['7A', '7A1', '7A2', '7H'].includes(l.no)).reduce((a, l) => a + [l.igst, l.cgst, l.sgst, l.cess].reduce<number>((b, v) => b + (typeof v === 'number' ? v : 0), 0), 0);
  if (Math.abs(back) >= 1) out.push({ id: 't7', step: 'itc', text: `Last year reversed ITC of ${inr(back)} that can be re-claimed (Rules 37, 37A, 38 and others). What was re-claimed this year goes in 6H, never in 6A1.` });
  const turnover = x.g9Summary ? turnoverOfG9(x.g9Summary) : null;
  if (turnover !== null && turnover > 5_00_00_000) out.push({ id: 'hsn', step: 'gstr9', text: `Last year's turnover of this GSTIN was ${inr(turnover)}, above 5 crore: Table 17 needs HSN codes of 6 digits. The limit looks at the whole PAN.` });
  if (x.c9 && !x.no9c) {
    const c = c9Figure(x.c9, '12', 'C');
    if (c !== null && Math.abs(c - x.t12B) > 1) out.push({ id: '12c', step: 'gstr9c', text: `Last year's GSTR-9C 12C says ${inr(c)} of ITC would be claimed this year; this year's 12B shows ${inr(x.t12B)}.` });
    const e = c9Figure(x.c9, '5', 'E');
    if (e) out.push({ id: '5e', step: 'gstr9c', text: `Last year's GSTR-9C 5E counted credit notes of ${inr(Math.abs(e))} issued after that year: they sit in this year's books and not in this year's GSTR-9 turnover.` });
  }
  if (x.c9) {
    const { t11, t16 } = c9ExtraLiability(x.c9);
    const due = r2(t11 + t16);
    if (due > 1 && x.drc03Tax + 1 < due) out.push({ id: 't11', step: 'payables', text: `Last year's GSTR-9C declared ${inr(due)} still to pay (Tables 11 and 16); the DRC-03s on record for it come to ${inr(x.drc03Tax)}.` });
  }
  return out;
}

/** "IGST 1,000.00, CGST 250.00", an amount, or Nil. */
export function valueWords(v: LastYearValue | null): string {
  if (v === null) return '';
  if (isNil(v)) return 'Nil';
  if (typeof v === 'number') return inr(v);
  return HEADS.filter((h) => Math.abs(v[h]) >= 0.005).map((h) => `${{ i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' }[h]} ${inr(v[h])}`).join(', ');
}

/** What the Last year tab, the phone and the paper show: the figures and the pointers, from this working and last year's return. */
export function lastYearView(x: { financialYear: string; docs: AnnualReturnDocs; workings: Workings; isBuilder: boolean; sources: LastYearSources; rows: LastYearRow[]; drc03s: Drc03Filing[] }): { items: LastYearItem[]; pointers: LastYearPointer[] } {
  const { docs, sources, financialYear } = x;
  const ctx = x.workings.ctx;
  const no9c = !!ctx.no9c;
  const sum = (t: Tax) => HEADS.reduce((a, h) => a + t[h], 0);
  const months = FY_MONTHS.slice(0, 8);
  // A month inside a quarter of a quarterly filer has no GSTR-3B of its own.
  const inQuarter = (k: number) => k % 3 !== 2 && !!ctx.quarterlyEnds?.includes(FY_MONTHS[k - (k % 3) + 2]);
  const held = months.filter((m) => !!docs.portal.monthMeta[m]?.source);
  const claimed: Tax = { i: 0, c: 0, s: 0, x: 0 };
  let reclaimed = 0;
  held.forEach((m) => {
    const pm = docs.portal.months[m];
    HEADS.forEach((h) => { claimed[h] += pm.itc4aTotal[h]; });
    reclaimed += pm.itc4dReclaim ? sum(pm.itc4dReclaim) : 0;
  });
  const after = `${financialYear.slice(0, 4)}-03-31`;
  return {
    items: lastYearItems({
      financialYear, docs, no9c, isBuilder: x.isBuilder, noItcBuilder: !!ctx.noItcBuilder, builderCarries: sources.builderCarries,
      claimedToNov: held.length ? claimed : null, monthsMissing: months.some((m, k) => !held.includes(m) && !inQuarter(k)), reclaimed,
      g9: sources.g9, g9Why: sources.g9Why, c9: sources.c9, c9Why: sources.c9Why, working: sources.working, rows: x.rows,
    }),
    pointers: lastYearPointers({
      g9Summary: sources.g9Summary, g9: sources.g9?.figures ?? null, c9: sources.c9Reading, t12B: sum(x.workings.gstr9c.t12.B), no9c, lastFy: sources.lastFy,
      drc03Tax: x.drc03s.filter((d) => (d.financialYear === sources.lastFy || !d.financialYear) && (d.filedDate ?? '') > after).reduce((a, d) => a + sum(d.tax), 0),
    }),
  };
}

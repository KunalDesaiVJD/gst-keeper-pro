// Which row of GSTR-9 an amount belongs in, by the FY 2025-26 form (§77 of docs/GSTR9_9C_WORKINGS.md, 31 Dec 2026).
//
// The app followed the firm's old sheet in rows whose wording excludes the amount. The form and GSTN's FAQ of 17 Dec 2025:
//   7A  ITC reversed because the supplier was not paid in 180 days (Rule 37), not 7H (FAQ 7).
//   6E  import of goods the year's GSTR-3Bs claimed, Table 4(A)(1): an import claimed next year is in 8H1, not here (FAQ 19).
//   6F  import of services, Table 4(A)(2) of the GSTR-3B: never 6C, which is for unregistered suppliers in India.
//   6D  RCM on a registered supplier's bill; 6C only an unregistered one's. GSTR-2B marks the registered ones.
//   6H  ITC reversed and taken again: an earlier year's reversal goes to 6A1, unless it was Rule 37 / 37A (FAQ 8, 9).
//   5A  exports without payment of tax: a new row of Sales › Part B started as Non-GST, 5F.
//
// Totals never move: 6(I), 6(O), 7(I) and 7(J) are the same before and after. What the GSTR-3B settles is moved here;
// what only a person knows (6D, 6A1, 5A) is pointed out. Pure; no I/O.
import { FY_MONTHS, type AnnualReturnDocs, type MonthKey, type NonTaxNature, type Tax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const map = (f: (h: (typeof HEADS)[number]) => number): Tax => ({ i: r2(f('i')), c: r2(f('c')), s: r2(f('s')), x: r2(f('x')) });
const zero = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const add = (a: Tax, b: Tax): Tax => map((h) => a[h] + b[h]);
const some = (t: Tax, eps = 0.005) => HEADS.some((h) => Math.abs(t[h]) > eps);
const n0 = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** What the portal's own copies say about the rows (rightRowsLoad.ts). */
export interface RowSources {
  /** Table 4(A)(1), (2) and (3) of each GSTR-3B of the FY that was pulled, by month. */
  itc4a: Partial<Record<MonthKey, { goods: Tax; services: Tax; rcm: Tax }>>;
  /** Reverse charge on registered suppliers' bills, the FY's GSTR-2Bs added up; null when none was pulled. */
  rcm2b: Tax | null;
  /** The GSTR-9 is filed on the portal, as last pulled. */
  filed: boolean;
}

/** Table 4(A) of one GSTR-3B summary (gst_filed_returns.summary → itc_elg.itc_avl); null when it holds none. */
export function read4A(avl: unknown): { goods: Tax; services: Tax; rcm: Tax } | null {
  if (!Array.isArray(avl)) return null;
  const of = (ty: string) => avl
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && String((r as Record<string, unknown>).ty).toUpperCase() === ty)
    .reduce<Tax>((a, r) => add(a, { i: n0(r.iamt), c: n0(r.camt), s: n0(r.samt), x: n0(r.csamt) }), zero());
  return { goods: of('IMPG'), services: of('IMPS'), rcm: of('ISRC') };
}
/** GSTR-2B: itcsumm.itcavl.revsup, inward supplies liable to reverse charge (registered suppliers only). */
export const readRevSup = (v: unknown): Tax => {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return { i: n0(r.igst), c: n0(r.cgst), s: n0(r.sgst), x: n0(r.cess) };
};

/** Workings locked before this moment and filed keep the rows they were filed with; one locked after it was reviewed on these rows. */
export const ROWS_FROM = '2026-12-31T14:33:00Z';
/** false = a working locked before ROWS_FROM and not filed yet takes the right rows too (the firm's decision, 31 Dec 2026). */
export const LOCKED_KEEPS_ROWS: boolean = false;
export const rowsAsLocked = (
  period: { status?: string | null; locked_at?: string | null } | null | undefined, src: RowSources | null | undefined, keep = LOCKED_KEEPS_ROWS,
): boolean => period?.status === 'locked' && !!period.locked_at && Date.parse(period.locked_at) < Date.parse(ROWS_FROM) && (keep || !src || src.filed);

/** 180-day reversals in 7A, the rest in 7H1. What the GSTR-3B had already left out of 4A comes off 7H1 first, then 7A. */
export function splitReversals(other: Tax, days180: Tax, leftOut: Tax): { h1: Tax; a: Tax } {
  const off = map((h) => (leftOut[h] > 0 ? Math.min(leftOut[h], Math.max(other[h], 0)) : leftOut[h]));
  return { h1: map((h) => other[h] - off[h]), a: map((h) => days180[h] - (leftOut[h] - off[h])) };
}

export interface ImportRows {
  /** Books import of goods left out of 6E, as the GSTR-3Bs did not claim it in 4(A)(1): it is in 6B. */
  goodsOut: Tax;
  /** RCM moved from 6C / 6D to 6F: 4(A)(2) above the expenses set to 6F. */
  servicesIn: Tax;
  /** 4(A)(1) above the ledgers tagged import of goods: a ledger to tag. */
  goodsUntagged: Tax;
  /** The year's 4(A)(1) and 4(A)(2), and whether every GSTR-3B with ITC was read. */
  goods3b: Tax; services3b: Tax; complete: boolean;
}

/**
 * 6E and 6F against the GSTR-3B. `tagged` = ledgers under import of goods, `nextYear` = 8H1 typed, `rcm` = what 6C and
 * 6D hold on input services, `services` = expenses set to 6F. Every GSTR-3B must be read before 6E is held to them.
 */
export function importRows(x: {
  src: RowSources | null | undefined; claimed: (m: MonthKey) => Tax; tagged: Tax; nextYear: Tax; rcm: Tax; services: Tax; tolerance: number;
}): ImportRows {
  const read = x.src?.itc4a ?? {};
  const sum = (k: 'goods' | 'services') => FY_MONTHS.reduce((a, m) => (read[m] ? add(a, read[m]![k]) : a), zero());
  const goods3b = sum('goods');
  const services3b = sum('services');
  const complete = Object.keys(read).length > 0 && FY_MONTHS.every((m) => !!read[m] || !some(x.claimed(m)));
  const io = (f: (h: 'i' | 'x') => number): Tax => ({ i: r2(f('i')), c: 0, s: 0, x: r2(f('x')) });
  const above = (a: Tax, b: Tax) => io((h) => (a[h] - b[h] > x.tolerance ? a[h] - b[h] : 0));
  return {
    goodsOut: complete ? above(x.tagged, goods3b) : io((h) => Math.min(Math.max(x.nextYear[h], 0), Math.max(x.tagged[h], 0))),
    servicesIn: io((h) => (services3b[h] - x.services[h] > x.tolerance ? Math.min(services3b[h] - x.services[h], Math.max(x.rcm[h], 0)) : 0)),
    goodsUntagged: above(goods3b, x.tagged),
    goods3b, services3b, complete,
  };
}

/**
 * RCM paid whose ITC the GSTR-3Bs never claimed (§78): 6C and 6D hold ITC availed only. Cut only on plain evidence:
 * every GSTR-3B with ITC was read, 4(A)(3) holds less than the RCM, and the RCM alone is more than all the ITC availed
 * (`availed`, 6A less 6A1), so it cannot sit in 4(A)(5) either. Never more than what pushes input services below nil.
 * Where some head is below nil and the rest of 4(A) is no more than the purchases' own ITC in the books (`all4A`, `ownBooks`),
 * the RCM is plainly not in 4(A)(5): the whole unclaimed part comes out, on every head it holds for (§79).
 */
export function rcmNotClaimed(x: { src: RowSources | null | undefined; claimed: (m: MonthKey) => Tax; rcm: Tax; availed: Tax; balancing: Tax; tolerance: number; all4A?: Tax; ownBooks?: Tax }): Tax {
  const read = x.src?.itc4a ?? {};
  if (!Object.keys(read).length || !FY_MONTHS.every((m) => !!read[m] || !some(x.claimed(m)))) return zero();
  const in4A3 = FY_MONTHS.reduce((a, m) => (read[m] ? add(a, read[m]!.rcm) : a), zero());
  const belowNil = HEADS.some((h) => x.balancing[h] < -x.tolerance);
  return map((h) => {
    const over = x.rcm[h] - in4A3[h];
    if (belowNil && over > x.tolerance && x.all4A && x.ownBooks && x.all4A[h] - in4A3[h] <= x.ownBooks[h] + x.tolerance) return over;
    const plain = over > x.tolerance && x.availed[h] >= 0 && x.rcm[h] - x.availed[h] > x.tolerance && x.balancing[h] < -x.tolerance;
    return plain ? Math.min(over, x.tolerance - x.balancing[h]) : 0;
  });
}

/**
 * Reclaims the year's own reversals cannot account for: month by month, what was taken again before anything was there
 * to take. At least that much is an earlier year's reversal. The 180-day column is left out: Rule 37 stays in 6H.
 */
export function reclaimedOfEarlierYears(months: Array<{ rev: Tax; reclaim: Tax; reclaim180: Tax }>): Tax {
  return map((h) => {
    let run = 0;
    let top = 0;
    let total = 0;
    months.forEach((m) => { run += m.reclaim[h] + m.reclaim180[h] - m.rev[h]; top = Math.max(top, run); total += m.reclaim[h]; });
    return Math.min(top, Math.max(total, 0));
  });
}

export interface RowsCheck extends ImportRows {
  /** False = locked before ROWS_FROM: every row stands as it was reviewed. */
  on: boolean;
  /** 180-day reversals now in 7A. */
  rule37: Tax;
  /** Reclaims with no reversal of this year behind them. */
  earlierReclaim: Tax;
  /** RCM on registered suppliers' bills (GSTR-2B) that 6D does not hold. */
  registeredRcm: Tax;
  /** RCM paid whose ITC no GSTR-3B claimed: left out of 6C / 6D. */
  rcmNever: Tax;
  /** Reverse charge the GSTR-2Bs show above all the RCM paid in 3.1(d) of the year's GSTR-3Bs. */
  unpaidRcm: Tax;
}

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const words = (t: Tax) => ([['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']] as const)
  .filter(([h]) => Math.abs(t[h]) > 0.004).map(([h, l]) => `${l} ${inr(t[h])}`).join(', ');

export interface RowMessage { id: string; step: 'duties' | 'purchases' | 'rcm' | 'itc'; level: 'todo' | 'info'; short: string; text: string }
/** What the rows say on their steps, on the phone, in Help and in the papers: one wording for all. */
export function rowMessages(c: RowsCheck): RowMessage[] {
  if (!c.on) return [];
  const out: RowMessage[] = [];
  const say = (t: Tax, m: (w: string) => RowMessage) => { if (some(t)) out.push(m(words(t))); };
  say(c.unpaidRcm, (w) => ({ id: 'rows.unpaid', step: 'rcm', level: 'todo', short: 'RCM in GSTR-2B not paid',
    text: `GSTR-2B shows reverse charge on registered suppliers' bills above what the year's GSTR-3Bs paid in 3.1(d): ${w}. Check whether the tax was due. If it was, it is payable with interest.` }));
  say(c.rcmNever, (w) => ({ id: 'rows.6Cnever', step: 'rcm', level: 'info', short: 'RCM ITC never claimed is not in Table 6',
    text: `${w} was paid as reverse charge, but no GSTR-3B of the year claimed its ITC. Table 6 holds only ITC availed, so it is not in 6C or 6D. It stays in the books and shows as less claimed on ITC reco.` }));
  say(c.registeredRcm, (w) => ({ id: 'rows.6D', step: 'rcm', level: 'todo', short: 'RCM of registered suppliers is not in 6D',
    text: `${w} is reverse charge on registered suppliers' bills by GSTR-2B, but sits in 6C, which is for unregistered suppliers. Set those expenses to 6D under Expenses.` }));
  say(c.servicesIn, (w) => ({ id: 'rows.6F', step: 'rcm', level: 'info', short: 'Import of services is in 6F',
    text: `The year's GSTR-3Bs claimed ${w} as import of services in 4(A)(2) that no expense is set to. It is taken out of 6C and shown in 6F. Setting the expense to 6F gives the same figure.` }));
  say(c.earlierReclaim, (w) => ({ id: 'rows.6H', step: 'duties', level: 'todo', short: 'Reclaim of an earlier year',
    text: `${w} was reclaimed before this year's books had reversed that much, so it is an earlier year's reversal. It belongs in 6A1, not 6H: move it to Last year effect. Only a Rule 37 / 37A reversal stays in 6H: then enter it in the 180 days columns.` }));
  say(c.goodsUntagged, (w) => ({ id: 'rows.6Eless', step: 'purchases', level: 'todo', short: 'Import of goods is short in 6E',
    text: `The year's GSTR-3Bs claimed ${w} more as import of goods in 4(A)(1) than the ledgers tagged Imported goods hold. Tag the import ledger, or it stays in 6B and 8H is short.` }));
  say(c.goodsOut, (w) => ({ id: 'rows.6Emore', step: 'purchases', level: 'info', short: 'Part of the import ledgers is not in 6E',
    text: c.complete
      ? `${w} on ledgers tagged Imported goods was not claimed as import of goods in 4(A)(1) of the year's GSTR-3Bs. 6E holds only what was claimed there; the rest is not import ITC of this year.`
      : `${w} is import ITC claimed next year (8H1), so it is not in 6E.` }));
  return out;
}

/** The nature a no-tax ledger's own name gives away; Non-GST otherwise, as before. */
export function natureFromName(ledger: string): NonTaxNature | null {
  const s = ledger.toLowerCase();
  if (/draw\s*-?back|incentive|rodtep|rodtap|licen[cs]e|scrip|exchange|gain|loss|fluctuation|interest|insurance/.test(s)) return null;
  if (/\bsez\b/.test(s)) return 'sez_wo';
  return /\bexports?\b|\blut\b/.test(s) ? 'export_wo' : null;
}
export const MISNAMED_WHY = 'By its name this is an export or SEZ supply without tax, Table 5A or 5B. Non-GST puts it in 5F.';
/** Part B ledgers under Non-GST whose name says export or SEZ. */
export const misnamedNonGst = (sales: AnnualReturnDocs['sales']): Array<{ id: string; ledger: string; amount: number; to: NonTaxNature }> =>
  sales.partB.flatMap((r) => {
    const to = r.nature === 'non_gst' && Math.abs(n0(r.amount)) >= 1 ? natureFromName(r.ledger) : null;
    return to ? [{ id: r.id, ledger: r.ledger, amount: n0(r.amount), to }] : [];
  });

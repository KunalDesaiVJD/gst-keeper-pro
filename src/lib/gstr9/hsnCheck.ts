// GSTR-9 Table 17 (HSN-wise summary of outward supplies) is compulsory and its
// taxable value must tie to the outward supplies the return reports (Kunal,
// 1 Dec 2026). Checked when the preparer marks a working prepared (submits it
// for verification): the app refuses with the difference named, and the
// database re-checks the rows it holds (migration 20261201100000).
//
// What Table 17 must add up to (§15 of docs/GSTR9_9C_WORKINGS.md):
//   5N (the year's turnover in Tables 4 and 5) less 5F (non-GST supplies)
// that is, every outward supply the taxpayer makes and reports with an HSN /
// SAC: Table 4 A to F (B2C, B2B, exports and SEZ with tax, deemed exports,
// advances on which tax was paid) with its notes and amendments (4I to 4L),
// and Table 5 A to E (exports and SEZ without tax, supplies taxed under
// reverse charge or by an e-commerce operator, exempt, nil rated) with its
// notes and amendments (5H to 5K). Left out: 4G (the client's own inward
// reverse charge) and 4G1 (tax the e-commerce operator pays), which 5N
// already leaves out, and 5F (non-GST supplies, e.g. a builder's land value
// or a Schedule III sale), which carry no HSN. Pure; no I/O.
//
// Exempt and nil rated supplies are in both sides: the figure counts 5D and
// 5E, and the HSN summary must carry rows for them, as GSTR-1 Table 12 does
// (Kunal, 9 Dec 2026). The usual gap is an exempt or nil rated ledger with
// no goods HSN, such as exempt interest income: the check names the Part B
// ledgers (Sales › Part B) whose amounts make up the shortfall and offers a
// row for each (`hsnRowForLedger`; interest gets SAC 997113).

import type { Workings } from './engine';
import type { HsnRow, NonTaxRow } from './types';

/** Smallest tolerance on the taxable value (rupee rounding of the HSN rows). */
export const HSN_MIN_TOLERANCE = 1;

export interface HsnCheck {
  ok: boolean;
  /** Table 17 must be filled: there are outward supplies to summarise. */
  required: boolean;
  /** Rows with a taxable value or tax. */
  rows: number;
  /** Rows carrying a value but no HSN / SAC code. */
  blankCodes: number;
  hsnTotal: number;
  /** 5N − 5F. */
  expected: number;
  /** hsnTotal − expected. */
  diff: number;
  tolerance: number;
  /** One line for the preparer: what is wrong, or that it ties. */
  detail: string;
  /** Exempt and nil rated supplies on each side (shown under the table). */
  split: { noTaxRows: number; exempt5D: number; nil5E: number };
  /** Part B exempt / nil rated ledgers whose amounts make up a shortfall, with no Table 17 row of that value. */
  gapLedgers: HsnGapLedger[];
}

/** A Sales › Part B ledger (5D exempt / 5E nil rated) that Table 17 is short of. */
export interface HsnGapLedger {
  id: string;
  ledger: string;
  nature: 'exempt' | 'nil';
  amount: number;
  /** The SAC a row for it starts with; null = the preparer types the code. */
  sac: string | null;
}

const inr = (n: number): string => `₹${(Math.round(n * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

const hasValue = (r: HsnRow): boolean =>
  [r.taxable, r.igst, r.cgst, r.sgst ?? 0, r.cess, r.qty].some((v) => Math.abs(n(v)) > 0.004);

const rowTaxTotal = (r: HsnRow): number => n(r.igst) + n(r.cgst) + (r.sgst === null || r.sgst === undefined ? n(r.cgst) : n(r.sgst)) + n(r.cess);

/**
 * SAC a row for an exempt / nil rated ledger starts with. Interest on loans,
 * advances and deposits (exempt, Notification 12/2017 entry 27) is reported in
 * the HSN summary under 997113, "credit-granting services"; anything else is
 * left for the preparer to code.
 */
export const suggestedSac = (ledger: string): string | null => (/interest/i.test(ledger) ? '997113' : null);

const MAX_GAP_LEDGERS = 3;

/**
 * Part B exempt / nil rated ledgers whose amounts make up `short` (what Table
 * 17 lacks) within `tolerance`: the fewest ledgers that do, at most three,
 * leaving out a ledger whose amount a Table 17 row already holds. Empty when
 * nothing fits exactly, so a guess is never offered.
 */
export function hsnGapLedgers(short: number, tolerance: number, partB: NonTaxRow[], rows: HsnRow[]): HsnGapLedger[] {
  if (!(short > tolerance)) return [];
  const held = rows.map((r) => n(r.taxable));
  const pool = partB
    .filter((r) => (r.nature === 'exempt' || r.nature === 'nil') && n(r.amount) > 0.004)
    .filter((r) => !held.some((v) => Math.abs(v - n(r.amount)) <= 0.01))
    .slice(0, 30);
  const pick = (k: number, from: number, acc: NonTaxRow[], sum: number): NonTaxRow[] | null => {
    if (acc.length === k) return Math.abs(sum - short) <= tolerance ? acc : null;
    for (let i = from; i < pool.length; i++) {
      const got = pick(k, i + 1, [...acc, pool[i]], sum + n(pool[i].amount));
      if (got) return got;
    }
    return null;
  };
  for (let k = 1; k <= Math.min(MAX_GAP_LEDGERS, pool.length); k++) {
    const got = pick(k, 0, [], 0);
    if (got) {
      return got.map((r) => ({
        id: r.id, ledger: r.ledger.trim() || (r.nature === 'nil' ? 'Nil rated supply' : 'Exempt supply'),
        nature: r.nature as 'exempt' | 'nil', amount: Math.round(n(r.amount) * 100) / 100, sac: suggestedSac(r.ledger),
      }));
    }
  }
  return [];
}

/** A Table 17 row for an exempt / nil rated ledger: no tax, a service's UQC (NA). */
export const hsnRowForLedger = (l: HsnGapLedger, id: string): HsnRow => ({
  id,
  hsn: l.sac ?? '',
  description: `${l.ledger} (${l.nature === 'nil' ? 'nil rated' : 'exempt'})`,
  uqc: l.sac ? 'NA' : '',
  qty: 0,
  concessional: false,
  rate: 0,
  taxable: l.amount,
  igst: 0,
  cgst: 0,
  sgst: null,
  cess: 0,
});

const ledgerList = (ls: HsnGapLedger[]): string =>
  ls.map((l) => `${l.ledger} (${inr(l.amount)}, ${l.nature === 'nil' ? 'nil rated 5E' : 'exempt 5D'})`).join(', ');

/**
 * The figure Table 17's taxable value must tie to: 5N − 5F + 10 − 11, the year's turnover
 * (5N + 10 − 11) less non-GST supplies. Tables 10 and 11 are this FY's supplies declared or
 * reduced through amendments in the next FY's returns: the books (and so an HSN summary filled
 * from them) carry them, 5N does not (Kunal, 11 Dec 2026, SBL-UK FY 2025-26: Table 10
 * ₹7,81,87,467, the whole gap). Before 11 Dec 2026 the tie was 5N − 5F alone.
 */
/** Table 4 is already net of an earlier FY's supplies taken off on Outward reco (§6 position 49, 17 Dec 2026), so 5N is too. */
export const hsnExpectedTaxable = (w: Workings): number =>
  n(w.g9.t5.N.t) - n(w.g9.t5.F.t) + n(w.g9.t10?.t) - n(w.g9.t11?.t);

export interface HsnTaxGap { head: 'i' | 'c' | 's' | 'x'; label: string; hsn: number; expected: number; diff: number }

/** Smallest tax difference named: the paise and rupee rounding of the HSN rows. */
const HSN_TAX_TOLERANCE = 10;

/**
 * Table 17's tax, per head, against the tax on the same supplies: Table 4 (4N) without the client's own reverse charge (4G)
 * and the e-commerce operator's (4G1), plus Table 10 less Table 11. The taxable value can tie while a row's tax is short
 * (two portal rows merged into one, the second row's tax left out). A warning only, never a stop: an amendment that
 * changes tax alone has no HSN row on the portal. Empty = it matches, or Table 17 has no rows.
 */
export function hsnTaxGaps(w: Workings, t17: HsnRow[] = w.g9.t17 ?? []): HsnTaxGap[] {
  const rows = t17.filter(hasValue);
  if (!rows.length) return [];
  const { t4, t10, t11 } = w.g9;
  if (!t4) return [];
  const tol = Math.max(HSN_TAX_TOLERANCE, n(w.tolerance), rows.length);
  const heads = [
    ['i', 'IGST', (r: HsnRow) => n(r.igst)], ['c', 'CGST', (r: HsnRow) => n(r.cgst)],
    ['s', 'SGST', (r: HsnRow) => n(r.sgst ?? r.cgst)], ['x', 'Cess', (r: HsnRow) => n(r.cess)],
  ] as const;
  return heads.map(([head, label, of]) => {
    const hsn = rows.reduce((s, r) => s + of(r), 0);
    const expected = n(t4.N[head]) - n(t4.G[head]) - n(t4.G1[head]) + n(t10?.[head]) - n(t11?.[head]);
    return { head, label, hsn, expected, diff: hsn - expected };
  }).filter((g) => Math.abs(g.diff) > tol);
}

/** The warning in words, one wording for the step, the phone, Help and the papers; null when the tax matches. */
export function hsnTaxNote(w: Workings): string | null {
  const g = hsnTaxGaps(w);
  if (!g.length) return null;
  return `Table 17 tax does not match Table 4: ${g.map((x) => `${x.label} ${inr(x.hsn)} against ${inr(x.expected)}, ${x.diff > 0 ? 'more' : 'less'} by ${inr(Math.abs(x.diff))}`).join('; ')}. Check for a row whose tax was left out, or a supply that is not in Table 4 (paid by DRC-03). An amendment that changed only tax can also cause it.`;
}

/**
 * `partB` (Sales › Part B) lets the check name the exempt / nil rated ledgers
 * a shortfall is made of; without it the check is the same, only less helpful.
 */
export function hsnCheck(w: Workings, partB: NonTaxRow[] = []): HsnCheck {
  const rows = (w.g9.t17 ?? []).filter(hasValue);
  const hsnTotal = rows.reduce((s, r) => s + n(r.taxable), 0);
  const expected = hsnExpectedTaxable(w);
  const tolerance = Math.max(HSN_MIN_TOLERANCE, n(w.tolerance));
  const diff = hsnTotal - expected;
  const required = Math.abs(expected) > tolerance;
  const blankCodes = rows.filter((r) => !String(r.hsn ?? '').trim()).length;
  const split = {
    noTaxRows: rows.filter((r) => Math.abs(rowTaxTotal(r)) <= 0.004 && !(n(r.rate) > 0)).reduce((s, r) => s + n(r.taxable), 0),
    exempt5D: n(w.g9.t5.D.t),
    nil5E: n(w.g9.t5.E.t),
  };
  const gapLedgers = hsnGapLedgers(-diff, tolerance, partB, rows);
  const base = { required, rows: rows.length, blankCodes, hsnTotal, expected, diff, tolerance, split, gapLedgers };

  if (required && rows.length === 0) {
    return { ...base, ok: false, detail: `Table 17 (HSN summary of outward supplies) is empty; it must be filled for ${inr(expected)} of outward supplies (5N − 5F + 10 − 11).` };
  }
  if (blankCodes > 0) {
    return { ...base, ok: false, detail: `${blankCodes} Table 17 row${blankCodes === 1 ? ' has' : 's have'} a value but no HSN / SAC code.` };
  }
  if (Math.abs(diff) > tolerance) {
    const py = w.g9.prevFy;
    const why = gapLedgers.length
      ? ` The shortfall is ${ledgerList(gapLedgers)}, which ${gapLedgers.length === 1 ? 'has' : 'have'} no row in Table 17: exempt and nil rated supplies belong in the HSN summary too, as in GSTR-1 Table 12.`
      : diff < 0 && !py?.inUse
        ? ' If Table 4 (from the portal) carries supplies of an earlier FY declared in this year\'s returns (March\'s supplies in the April return, an amendment of last year\'s invoice), they are not this year\'s supplies: take them off on Outward reco › Previous FY supplies and the tie follows.'
        : diff > 0
          ? ' Table 17 holds more than Tables 4 and 5 report: a supply left out of Table 4 (of another FY, or paid by DRC-03) has no row here either. To report a supply the returns left out, declare it on Outward reco › Additional liability (DRC-03) and the tie follows.'
          : '';
    return {
      ...base, ok: false,
      detail: `Table 17 taxable value ${inr(hsnTotal)} does not match outward supplies ${inr(expected)} (5N − 5F + 10 − 11): ${diff > 0 ? 'excess' : 'short'} by ${inr(Math.abs(diff))}.${why}`,
    };
  }
  return {
    ...base, ok: true,
    detail: required || rows.length
      ? `Table 17 taxable value ${inr(hsnTotal)} matches outward supplies (5N − 5F + 10 − 11) ${inr(expected)}.`
      : 'No outward supplies to summarise, so Table 17 may stay empty.',
  };
}

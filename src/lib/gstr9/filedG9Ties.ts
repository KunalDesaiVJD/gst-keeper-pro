// The GSTR-9C figures the GST portal checks against the filed GSTR-9, read from the filed
// GSTR-9 the extension pulled (gst_filed_returns, return_type 'GSTR9_FILED'; its tables 4, 5,
// 9, 10 and 14 from extension 0.21.2, kept under `g9cSections`, Table 7 since 0.10.3).
//
// The 9C offline utility's help (v2.9, "Read Me FY 25-26 onwards") names five of them, each to be
// filled from "GSTR-9C tables derived from GSTR-9" (the portal's PDF), never typed from the books:
//
//   5Q  Turnover as declared in GSTR-9         = 5N + 10 − 11           (taxable value)
//   7F  Taxable turnover as per GSTR-9         = 4N − 4G − 4G1 + 10 − 11 (taxable value)
//   9Q  Total amount paid as declared in GSTR-9 = Table 9 tax PAYABLE + Table 14 paid, per head
//       (the form's instruction and the utility's help: "the amount payable as declared in Table 9 ...
//       It should also contain any differential tax paid on Table 10 or 11"; Table 9 paid was read here
//       until 26 Dec 2026, the same figure unless the payable was edited; docs §6 item 8)
//   12E ITC claimed in GSTR-9                  = 7J, per head
//   14S ITC claimed in GSTR-9                  = 7J, per head
//
// 5N = 4N + 5M − 4G − 4G1 and 4N = 4H + 4M, as on the form (and as the engine builds the
// working's). A figure is null when a table it needs was not read; a table the portal answered
// "No Records found" for is nil, and so is a row of Table 10 / 11 the portal left out when the
// table's own total turnover proves it. Pure; no I/O.

import { filedTable7 } from './filedTable7';
import type { Tax } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') { const x = Number(v.replace(/,/g, '').trim()); return Number.isFinite(x) ? x : 0; }
  return 0;
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const zTax = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const addTax = (...xs: Tax[]): Tax => xs.reduce((a, b) => ({ i: a.i + b.i, c: a.c + b.c, s: a.s + b.s, x: a.x + b.x }), zTax());
const roundTax = (t: Tax): Tax => ({ i: r2(t.i), c: r2(t.c), s: r2(t.s), x: r2(t.x) });
const ptax = (o: unknown): Tax => (isObj(o) ? { i: n(o.iamt), c: n(o.camt), s: n(o.samt), x: n(o.csamt) } : zTax());
const txv = (o: unknown): number => (isObj(o) ? n(o.txval) : 0);
const pick = (o: Obj, names: string[]): unknown => {
  for (const k of names) if (k in o) return o[k];
  return undefined;
};

/** One figure the portal checks, and where it stands. */
export type G9TieField = 'turnover' | 'taxable' | 'paid' | 'itc';

export const G9_TIE_CELLS: Record<G9TieField, string> = { turnover: '5Q', taxable: '7F', paid: '9Q', itc: '12E / 14S' };

export interface FiledG9Ties {
  /** The FY these figures belong to ("2025-26"): the engine ignores them for any other year. */
  financialYear: string;
  /** 5Q: 5N + 10 − 11. */
  turnover: number | null;
  /** 7F: 4N − 4G − 4G1 + 10 − 11. */
  taxable: number | null;
  /** 9Q: Table 9 tax payable + Table 14 paid, per head. */
  paid: Tax | null;
  /** 12E and 14S: 7J (net ITC available for utilisation), per head. */
  itc: Tax | null;
  /** 6A1 as filed (preceding FY's ITC claimed this FY), per head: GSTR-9C 12B. Not a portal check. */
  t6A1?: Tax | null;
  /** Table 13 as filed (this FY's ITC availed in the next FY), per head: GSTR-9C 12C with Table 12. Not a portal check. */
  t13?: Tax | null;
  /** Table 12 as filed (this FY's ITC reversed in the next FY), per head: taken off Table 13 for 12C. */
  t12?: Tax | null;
  /** The parts of the filed return each figure is made of, as read (for the cell's title). */
  parts: { t4N: number | null; t4G: number | null; t4G1: number | null; t5N: number | null; t10: number | null; t11: number | null; payable9: Tax | null; paid14: Tax | null };
  /** The tables that could not be read, by their form name ("Table 10"), for the Pull prompt. */
  unread: string[];
  /** When the filed return was pulled, its ARN and filing date as the portal gave them. */
  pulledAt: string | null;
  arn: string | null;
  filedDate: string | null;
}

/** The row of gst_filed_returns this reads (only the columns it needs). */
export interface FiledG9Row {
  summary: unknown;
  arn: string | null;
  filed_date: string | null;
  status: string | null;
  pulled_at?: string | null;
  updated_at?: string | null;
}

// GSTR-9 JSON (the portal's / offline tool's) keys, with the aliases the parser of the
// system-computed figures already accepts (portalParser.ts).
const T4_PLUS = ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at'];
const T4_RCM = ['rchrg'];
const T4_ECOM = ['ecom', 'ecom_9_5', 'ecom_14'];
const T4_CR = ['cr_nt', 'cdn_neg'];
const T4_DR = ['dr_nt', 'db_nt', 'cdn_pos'];
const T5_G = [['zero_rtd'], ['sez'], ['rchrg'], ['ecom_14', 'ecom'], ['exmt'], ['nil'], ['non_gst']];
const T10_10 = ['dbn_amd', 'amd_pos', 'sup_amd_pos'];
const T10_11 = ['cdn_amd', 'amd_neg', 'sup_amd_neg'];
const HEAD_KEY: Record<keyof Tax, string> = { i: 'iamt', c: 'camt', s: 'samt', x: 'csamt' };

type ReadState = 'ok' | 'none' | 'missing';

/** The sections the extension read for GSTR-9C (0.21.2), or null for an older pull. */
const sectionsOf = (summary: unknown): Obj | null => (isObj(summary) && isObj(summary.g9cSections) ? summary.g9cSections : null);

const stateOf = (secs: Obj | null, key: string): ReadState => {
  if (!secs) return 'missing';
  if (isObj(secs[key])) return 'ok';
  const r = isObj(secs._read) ? secs._read[key] : null;
  return isObj(r) && r.state === 'none' ? 'none' : 'missing';
};

/** Table 4's figures, or null when not read. A table with none of its rows is not taken as read. */
function table4(secs: Obj | null): { N: number; G: number; G1: number } | null {
  const st = stateOf(secs, 'table4');
  if (st === 'none') return { N: 0, G: 0, G1: 0 };
  if (st !== 'ok') return null;
  const t = secs!.table4 as Obj;
  const has = [...T4_PLUS, ...T4_RCM, ...T4_ECOM, ...T4_CR, ...T4_DR, 'amd_pos', 'amd_neg'].some((k) => k in t);
  if (!has) return null;
  const G = txv(pick(t, T4_RCM));
  const G1 = txv(pick(t, T4_ECOM));
  const H = T4_PLUS.reduce((s, k) => s + txv(t[k]), 0) + G + G1;
  const M = txv(pick(t, T4_DR)) + txv(t.amd_pos) - txv(pick(t, T4_CR)) - txv(t.amd_neg);
  return { N: H + M, G, G1 };
}

/** Table 5's 5M (= 5G + 5L), or null when not read. */
function table5M(secs: Obj | null): number | null {
  const st = stateOf(secs, 'table5');
  if (st === 'none') return 0;
  if (st !== 'ok') return null;
  const t = secs!.table5 as Obj;
  const has = [...T5_G.flat(), 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'].some((k) => k in t);
  if (!has) return null;
  const G = T5_G.reduce((s, names) => s + txv(pick(t, names)), 0);
  const L = txv(pick(t, ['dr_nt', 'db_nt'])) + txv(t.amd_pos) - txv(pick(t, ['cr_nt'])) - txv(t.amd_neg);
  return G + L;
}

/** Table 5's own copy of 4N / 4G / 4G1 (the portal's procRecord5 carries tab4n, tab4g, tab4g1). */
function t4From5(secs: Obj | null): { N: number; G: number; G1: number } | null {
  if (stateOf(secs, 'table5') !== 'ok') return null;
  const t = secs!.table5 as Obj;
  if (!isObj(t.tab4n)) return null;
  return { N: txv(t.tab4n), G: txv(t.tab4g), G1: txv(t.tab4g1) };
}

/**
 * Table 10 (10) and (11): taxable values, or null when not read.
 *
 * A return filed with nothing in Tables 10 to 13 comes back with the answer read but its rows left
 * out (seen live 22 Dec 2026: only tab4n, tab4g, tab5m and total_turnover). A left-out row
 * is nil only when the answer's own total turnover (5N + 10 − 11) proves it; otherwise it is unread,
 * never taken as nil.
 */
function table10(secs: Obj | null, t5N: number | null): { t10: number; t11: number } | null {
  const st = stateOf(secs, 'table10');
  if (st === 'none') return { t10: 0, t11: 0 };
  if (st !== 'ok') return null;
  const t = secs!.table10 as Obj;
  const a = pick(t, T10_10);
  const b = pick(t, T10_11);
  const read = { t10: txv(a), t11: txv(b) };
  if (isObj(a) && isObj(b)) return read;
  const total = isObj(t.total_turnover) && 'txval' in t.total_turnover ? txv(t.total_turnover) : null;
  if (total === null || t5N === null) return null;
  return Math.abs(t5N + read.t10 - read.t11 - total) < 0.01 ? read : null;
}

/** Table 9 tax payable per head, or null when not read (a head that came without its payable is unread, never nil). */
function table9Payable(secs: Obj | null): Tax | null {
  const st = stateOf(secs, 'table9');
  if (st === 'none') return zTax();
  if (st !== 'ok') return null;
  const t = secs!.table9 as Obj;
  if (!['iamt', 'camt', 'samt', 'csamt'].some((k) => k in t)) return null;
  const out = zTax();
  for (const h of Object.keys(HEAD_KEY) as Array<keyof Tax>) {
    const r = t[HEAD_KEY[h]];
    if (!isObj(r)) continue;
    if (!('txpyble' in r)) return null;
    out[h] = n(r.txpyble);
  }
  return out;
}

/** Table 14 paid per head, or null when not read. */
function table14Paid(secs: Obj | null): Tax | null {
  const st = stateOf(secs, 'table14');
  if (st === 'none') return zTax();
  if (st !== 'ok') return null;
  const t = secs!.table14 as Obj;
  if (!['iamt', 'camt', 'samt', 'csamt'].some((k) => k in t)) return null;
  const out = zTax();
  (Object.keys(HEAD_KEY) as Array<keyof Tax>).forEach((h) => {
    const r = t[HEAD_KEY[h]];
    out[h] = isObj(r) ? n(r.txpaid ?? r.txpaid_cash) : 0;
  });
  return out;
}

/** 7J as filed: Table 7's net_itc_aval, else 6O − 7I (its total, else the sum of its rows). */
function table7J(summary: unknown): Tax | null {
  if (!isObj(summary)) return null;
  const t7 = filedTable7(summary);
  if (!t7) return null;
  if (isObj(t7.net_itc_aval)) return ptax(t7.net_itc_aval);
  // A filed Table 7 the portal returns without its totals (10 Dec 2026, a builder on no ITC: every
  // row 0, no net_itc_aval / tot_itc_revd): 7I is the sum of its rows 7A to 7H, 7J = 6O − 7I.
  const rows = T7_ROWS.filter((k) => isObj(t7[k])).map((k) => ptax(t7[k]));
  const other = Array.isArray(t7.other) ? t7.other.filter(isObj).map((r) => ptax(r)) : [];
  if (!isObj(t7.tab6o) && !rows.length && !other.length && !isObj(t7.tot_itc_revd)) return null;
  const a = isObj(t7.tab6o) ? ptax(t7.tab6o) : zTax();
  const b = isObj(t7.tot_itc_revd)
    ? ptax(t7.tot_itc_revd)
    : [...rows, ...other].reduce((t, r) => ({ i: t.i + r.i, c: t.c + r.c, s: t.s + r.s, x: t.x + r.x }), zTax());
  return { i: r2(a.i - b.i), c: r2(a.c - b.c), s: r2(a.s - b.s), x: r2(a.x - b.x) };
}

/** 6A1 as filed: Table 6's `itc_otr` (seen live Dec 2026: itc_3b less itc_otr = itc_net, i.e. 6A less 6A1 = 6A2). */
function filedTable6A1(summary: unknown): Tax | null {
  const t6 = isObj(summary) ? summary.table6 : null;
  return isObj(t6) && isObj(t6.itc_otr) ? roundTax(ptax(t6.itc_otr)) : null;
}

/** Table 12 (`itc_rvsl`) or 13 (`itc_availd`) as filed, in the portal's Tables 10 to 13 section; a left-out row is unread, not nil. */
function filedTable12or13(secs: Obj | null, row: 'itc_rvsl' | 'itc_availd'): Tax | null {
  const st = stateOf(secs, 'table10');
  if (st === 'none') return zTax();
  if (st !== 'ok') return null;
  const t = secs!.table10 as Obj;
  return isObj(t[row]) ? roundTax(ptax(t[row])) : null;
}

/** Table 7's reversal rows 7A to 7H as the portal names them (7H "other" is a list). */
const T7_ROWS = ['rule37', 'rule37A', 'rule38', 'rule39', 'rule42', 'rule43', 'sec17', 'revsl_tran1', 'revsl_tran2'];

/** A pull that failed (the extension writes "PULL FAILED: …" in status) carries no figures. */
export const filedG9PullFailed = (row: Pick<FiledG9Row, 'status'> | null | undefined): boolean => /^PULL FAILED/i.test(row?.status ?? '');

export function filedG9Ties(row: FiledG9Row | null | undefined, financialYear: string): FiledG9Ties {
  const summary = row && !filedG9PullFailed(row) ? row.summary : null;
  const secs = sectionsOf(summary);
  const t4 = table4(secs) ?? t4From5(secs);
  const m5 = table5M(secs);
  const p9 = table9Payable(secs);
  const p14 = table14Paid(secs);
  const t7J = table7J(summary);
  const t5N = t4 && m5 !== null ? t4.N + m5 - t4.G - t4.G1 : null;
  const t10 = table10(secs, t5N);
  const unread: string[] = [];
  if (!t4) unread.push('Table 4');
  if (m5 === null) unread.push('Table 5');
  if (!p9) unread.push('Table 9');
  if (!t10) unread.push('Tables 10 and 11');
  if (!p14) unread.push('Table 14');
  if (!t7J) unread.push('Table 7');
  return {
    financialYear,
    turnover: t5N !== null && t10 ? r2(t5N + t10.t10 - t10.t11) : null,
    taxable: t4 && t10 ? r2(t4.N - t4.G - t4.G1 + t10.t10 - t10.t11) : null,
    paid: p9 && p14 ? roundTax(addTax(p9, p14)) : null,
    itc: t7J ? roundTax(t7J) : null,
    t6A1: filedTable6A1(summary),
    t13: filedTable12or13(secs, 'itc_availd'),
    t12: filedTable12or13(secs, 'itc_rvsl'),
    parts: {
      t4N: t4 ? r2(t4.N) : null, t4G: t4 ? r2(t4.G) : null, t4G1: t4 ? r2(t4.G1) : null, t5N: t5N !== null ? r2(t5N) : null,
      t10: t10 ? r2(t10.t10) : null, t11: t10 ? r2(t10.t11) : null, payable9: p9 ? roundTax(p9) : null, paid14: p14 ? roundTax(p14) : null,
    },
    unread: row ? unread : [],
    pulledAt: row?.pulled_at ?? row?.updated_at ?? null,
    arn: row?.arn ?? null,
    filedDate: row?.filed_date ?? null,
  };
}

/** True when every figure the portal checks came from the filed GSTR-9. */
export const filedG9Complete = (f: FiledG9Ties | null | undefined): boolean =>
  !!f && f.turnover !== null && f.taxable !== null && !!f.paid && !!f.itc;

/**
 * When 5Q / 7F / 9Q / 12E / 14S started to come only from the pulled filed GSTR-9. A working reviewed and
 * locked before keeps the figures it was locked with (typed filedG9, typed-over cells), so a locked
 * working never moves; once unlocked it follows the pulled return like every other working.
 */
export const G9_PULLED_FROM = '2026-12-10T10:00:00Z';

export function g9TieLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(G9_PULLED_FROM).getTime();
}

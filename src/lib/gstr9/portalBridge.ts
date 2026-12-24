// Portal bridge: why the GST portal's system-computed GSTR-9 (GSTR9_CALC)
// differs from the monthly GSTR-1 / IFF, GSTR-1A and GSTR-3B the portal holds.
//
// Hints only (docs/GSTR9_9C_WORKINGS.md §18). Nothing here changes a figure of
// the working or closes a difference line: Table 4 and 5 still come from the
// system-computed GSTR-9 (§5), and books-vs-portal lines still close only by
// tie or disposition (§16). The GSTR-1 / GSTR-1A read here are the portal's own
// filed copies pulled by the extension (gst_filed_returns.full_json, modes
// gstr1_full_pull 0.19.1 and gstr1a_pull 0.21.4), never the app's GSTR-1 data.
//
// Pure: no Supabase, so scripts/verify-gstr9-portal-bridge.mjs runs it on fixtures.

import { flattenGstr1, num, type SectionRow } from '@/lib/gstr1Year/flatten';
import type { MonthKey, PortalGstr9, PortalMonth, T4Key, T5Key, ValTax } from './types';
import { FY_MONTHS } from './types';

export type BridgeTab = 'portal' | 'outward' | 'rcm' | 'itc' | 'gstr9' | 'payables';

/** One month of a filed GSTR-1 or GSTR-1A as the extension saved it. */
export interface FiledG1Month {
  period: string; // MM/YYYY
  json: unknown | null;
  filedDate: string | null;
  arn: string | null;
  status: string | null;
  pulledAt: string | null;
}

export interface BridgeInput {
  financialYear: string; // "2025-26"
  /** Null when the system-computed GSTR-9 was never fetched. */
  calc: PortalGstr9 | null;
  calcAt: string | null;
  /** This FY's 12 GSTR-1 rows (any held). */
  g1: FiledG1Month[];
  /** This FY's GSTR-1A rows (status rows and, from 0.21.4, figures). */
  g1a: FiledG1Month[];
  /** Next FY's GSTR-1 for April to November (amendments of this FY's documents). */
  g1Next: FiledG1Month[];
  /** As-filed GSTR-3B by month. */
  months: Partial<Record<MonthKey, PortalMonth>>;
}

export type BridgeRowKey = `t4.${T4Key}` | `t5.${T5Key}`;

export interface BridgeRow {
  key: BridgeRowKey;
  label: string;
  calc: ValTax | null;
  g1: ValTax;
  g1a: ValTax;
  /** 3B side where the portal takes the row from 3B (4G) — else null. */
  threeB: ValTax | null;
  /** calc − (GSTR-1 + GSTR-1A), or calc − 3B for 4G; null when not compared. */
  diff: ValTax | null;
  /** Why the row is not compared ("amendments carry only revised values"). */
  notCompared?: string;
  cause?: string;
  hasTax: boolean;
}

/**
 * A GSTR-3B 3.1 line against the GSTR-9 rows the portal builds it from. GSTR-3B carries no
 * row-wise split of 3.1(a), so these are compared at the total level only (§18).
 */
export type BridgeTotalKey = '3b.ab' | '3b.c' | '3b.e';
export interface BridgeTotalRow extends Omit<BridgeRow, 'key'> {
  key: BridgeTotalKey;
  /** The GSTR-9 rows summed, as the user reads them ("4A + 4B + … − 4I"). */
  rowsText: string;
}

export interface BridgeMonth {
  month: MonthKey;
  period: string;
  g1Tax: ValTax | null;
  g1aTax: ValTax | null;
  threeBTax: ValTax | null;
  diff: ValTax | null;
  /** IGST on exports / SEZ with payment in the month's GSTR-1. */
  expTax: number;
  cause?: string;
}

export interface BridgeFinding {
  id: string;
  tab: BridgeTab;
  tone: 'info' | 'warn';
  title: string;
  text: string;
}

export interface BridgeResult {
  rows: BridgeRow[];
  /** GSTR-3B 3.1(a)+(b), (c) and (e) for the year against the GSTR-9 rows they cover. */
  totals: BridgeTotalRow[];
  /** Months whose 3B 3.1 values are not held (imported before 23 Nov 2026). */
  threeBValuesMissing: string[];
  months: BridgeMonth[];
  findings: BridgeFinding[];
  g1Held: string[];
  g1Missing: string[];
  g1NextHeld: string[];
  g1NextMissing: string[];
  /** Months with a GSTR-1A filed (status row) and whether its figures are held. */
  g1aFiled: Array<{ period: string; figures: boolean }>;
  /** Amendments of this FY's documents filed in next FY's GSTR-1 (count and revised value). */
  nextFyAmendments: { count: number; value: ValTax; periods: string[] };
  /** Amendments filed this FY of earlier FYs' documents. */
  priorFyAmendments: { count: number; value: ValTax };
  /** Original invoices / notes dated in an earlier FY declared in this FY's GSTR-1 / 1A (they sit in this year's Table 4 / 5). */
  priorFyDocs: { count: number; value: ValTax };
}

// ─── helpers ────────────────────────────────────────────────────────────────

export const TOL = 1;
const zero = (): ValTax => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const add = (a: ValTax, b: ValTax, k = 1): ValTax => ({ t: a.t + k * b.t, i: a.i + k * b.i, c: a.c + k * b.c, s: a.s + k * b.s, x: a.x + k * b.x });
const r2 = (v: ValTax): ValTax => ({ t: Math.round(v.t * 100) / 100, i: Math.round(v.i * 100) / 100, c: Math.round(v.c * 100) / 100, s: Math.round(v.s * 100) / 100, x: Math.round(v.x * 100) / 100 });
export const anyGap = (v: ValTax | null, withValue = true): boolean =>
  !!v && ((withValue && Math.abs(v.t) > TOL) || Math.abs(v.i) > TOL || Math.abs(v.c) > TOL || Math.abs(v.s) > TOL || Math.abs(v.x) > TOL);
const taxOf = (v: ValTax): number => v.i + v.c + v.s + v.x;
const inr = (n: number): string => `₹${Math.round(n).toLocaleString('en-IN')}`;

const MONTH_WORD: Record<string, string> = { '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr', '05': 'May', '06': 'Jun', '07': 'Jul', '08': 'Aug', '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec' };
export const periodWord = (p: string): string => `${MONTH_WORD[p.slice(0, 2)] ?? p.slice(0, 2)} ${p.slice(3)}`;
const list = (ps: string[]): string => ps.map(periodWord).join(', ');

export const periodsOfFy = (fy: string): string[] => {
  const start = Number(fy.slice(0, 4));
  return FY_MONTHS.map((_, k) => `${String(((k + 3) % 12) + 1).padStart(2, '0')}/${k < 9 ? start : start + 1}`);
};
export const nextFy = (fy: string): string => {
  const s = Number(fy.slice(0, 4)) + 1;
  return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
};
/** April to November of the next FY: the last month a document of this FY may be amended or noted (s.34(2), s.37(3)). */
export const nextFyAmendPeriods = (fy: string): string[] => periodsOfFy(nextFy(fy)).slice(0, 8);

/** dd-mm-yyyy (or MMYYYY) → the FY it falls in, "2025-26"; '' when unreadable. */
export const fyOfDate = (d: string): string => {
  let m: number; let y: number;
  const dm = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d);
  const mon = /^(\d{2})(\d{4})$/.exec(d);
  if (dm) { m = Number(dm[2]); y = Number(dm[3]); } else if (mon) { m = Number(mon[1]); y = Number(mon[2]); } else return '';
  const s = m >= 4 ? y : y - 1;
  return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
};

const vt = (r: Record<string, unknown>, sign = 1): ValTax => ({
  t: sign * num(r.txval ?? r.ad_amt),
  i: sign * num(r.iamt), c: sign * num(r.camt), s: sign * num(r.samt), x: sign * num(r.csamt),
});

/** Where a GSTR-1 line lands in GSTR-9 Table 4 / 5, as the portal sums it. */
type Bucket = BridgeRowKey | 'amend' | 'skip';

const AMEND = new Set(['b2ba', 'b2cla', 'b2csa', 'expa', 'cdnra', 'cdnura', 'ata', 'txpda', 'supecoa', 'ecoma']);

export const bucketOf = (s: SectionRow): { bucket: Bucket; v: ValTax } => {
  const r = s.row as Record<string, unknown>;
  const sec = s.section;
  if (AMEND.has(sec)) return { bucket: 'amend', v: vt(r) };
  const invTyp = String(r.inv_typ ?? '').toUpperCase();
  const rchrg = String(r.rchrg ?? '').toUpperCase() === 'Y';
  switch (sec) {
    case 'b2cs': case 'b2cl': return { bucket: 't4.b2c', v: vt(r) };
    case 'b2b':
      if (invTyp === 'SEWP') return { bucket: 't4.sez', v: vt(r) };
      if (invTyp === 'SEWOP') return { bucket: 't5.sez', v: vt(r) };
      if (invTyp === 'DE') return { bucket: 't4.deemed', v: vt(r) };
      if (rchrg) return { bucket: 't5.rchrg', v: vt(r) };
      return { bucket: 't4.b2b', v: vt(r) };
    case 'exp': {
      const typ = String(r.exp_typ ?? s.sub ?? '').toUpperCase();
      return /WOPAY/.test(typ) ? { bucket: 't5.zero_rtd', v: vt(r) } : { bucket: 't4.exp', v: vt(r) };
    }
    case 'at': return { bucket: 't4.at', v: vt(r) };
    case 'txpd': return { bucket: 't4.at', v: vt(r, -1) };
    case 'cdnr': case 'cdnur': {
      const credit = String(r.ntty ?? r.typ_note ?? '').toUpperCase().startsWith('C');
      const v = vt(r);
      // A note on a supply with no tax (LUT export, SEZ without payment, exempt) belongs to Table 5.
      if (taxOf(v) === 0) return { bucket: credit ? 't5.cr_nt' : 't5.dr_nt', v };
      return { bucket: credit ? 't4.cr_nt' : 't4.dr_nt', v };
    }
    case 'nil': {
      // The nil section carries three figures on one line: one per Table 5 row.
      return { bucket: 'skip', v: zero() };
    }
    default: return { bucket: 'skip', v: zero() };
  }
};

interface Sums { rows: Partial<Record<BridgeRowKey, ValTax>>; outTax: ValTax; expTax: number; amend: { count: number; value: ValTax } }

const sumMonth = (json: unknown): Sums => {
  const out: Sums = { rows: {}, outTax: zero(), expTax: 0, amend: { count: 0, value: zero() } };
  const put = (k: BridgeRowKey, v: ValTax) => { out.rows[k] = add(out.rows[k] ?? zero(), v); };
  for (const s of flattenGstr1(json)) {
    const r = s.row as Record<string, unknown>;
    if (s.section === 'nil') {
      put('t5.nil', { ...zero(), t: num(r.nil_amt) });
      put('t5.exmt', { ...zero(), t: num(r.expt_amt) });
      put('t5.non_gst', { ...zero(), t: num(r.ngsup_amt) });
      continue;
    }
    const { bucket, v } = bucketOf(s);
    if (bucket === 'skip') continue;
    if (bucket === 'amend') { out.amend.count += 1; out.amend.value = add(out.amend.value, v); continue; }
    put(bucket, v);
    // Tax the month's 3B 3.1(a)+(b) should carry: every Table 4 row from GSTR-1, credit notes off.
    if (bucket.startsWith('t4.')) {
      const sign = bucket === 't4.cr_nt' ? -1 : 1;
      out.outTax = add(out.outTax, { ...v, t: 0 }, sign);
      if (bucket === 't4.exp' || bucket === 't4.sez') out.expTax += v.i;
    }
  }
  return out;
};

const hasFigures = (m: FiledG1Month | undefined): boolean => {
  if (!m || !m.json || typeof m.json !== 'object') return false;
  const g = (m.json as Record<string, unknown>)._gstk as Record<string, unknown> | undefined;
  if (g && g.source === 'none') return false;
  return Object.keys(m.json as object).some((k) => !k.startsWith('_'));
};
const g1aIsFiled = (m: FiledG1Month): boolean => !!m.arn || /^filed$/i.test(m.status ?? '') || hasFigures(m);

const ROW_LABEL: Record<BridgeRowKey, string> = {
  't4.b2c': '4A B2C supplies', 't4.b2b': '4B B2B supplies', 't4.exp': '4C Exports with payment', 't4.sez': '4D SEZ with payment',
  't4.deemed': '4E Deemed exports', 't4.at': '4F Advances (net of adjustments)', 't4.rchrg': '4G Inward supplies on reverse charge',
  't4.ecom': '4G1 Supplies by e-commerce operator u/s 9(5)', 't4.cr_nt': '4I Credit notes', 't4.dr_nt': '4J Debit notes',
  't4.amd_pos': '4K Amendments (+)', 't4.amd_neg': '4L Amendments (−)',
  't5.zero_rtd': '5A Exports without payment', 't5.sez': '5B SEZ without payment', 't5.rchrg': '5C Supplies on reverse charge (recipient pays)',
  't5.ecom_14': '5C1 Supplies u/s 9(5) (supplier side)', 't5.exmt': '5D Exempted', 't5.nil': '5E Nil rated', 't5.non_gst': '5F Non-GST supply',
  't5.cr_nt': '5H Credit notes', 't5.dr_nt': '5I Debit notes', 't5.amd_pos': '5J Amendments (+)', 't5.amd_neg': '5K Amendments (−)',
};

const CAUSE: Partial<Record<BridgeRowKey, string>> = {
  't4.b2c': 'A B2B supply reported as B2C (or the reverse), or B2C amendments of another FY.',
  't4.b2b': 'A B2B supply reported as B2C, SEZ, deemed export or reverse charge in GSTR-1 (or the reverse).',
  't4.exp': 'An export under LUT reported with IGST (or the reverse); compare with 5A and the 3B 3.1(b) tax.',
  't4.sez': 'A SEZ supply under LUT reported with payment (or the reverse); compare with 5B.',
  't4.deemed': 'A deemed export reported as plain B2B.',
  't4.at': 'Advances (Table 11A) or their adjustment (11B) in another month or next FY.',
  't4.cr_nt': 'Credit notes in 3B but not uploaded in GSTR-1 9B, or issued in next FY.',
  't4.dr_nt': 'Debit notes in 3B but not uploaded in GSTR-1 9B.',
  't5.zero_rtd': 'An export with IGST reported as LUT (or the reverse); compare with 4C.',
  't5.sez': 'A SEZ supply with payment reported as without payment (or the reverse); compare with 4D.',
  't5.exmt': 'GSTR-1 Table 8 split differently, or left blank.',
  't5.nil': 'GSTR-1 Table 8 split differently, or left blank.',
  't5.non_gst': 'GSTR-1 Table 8 split differently, or left blank.',
};

const NOT_COMPARED: Partial<Record<BridgeRowKey, string>> = {
  't4.amd_pos': 'GSTR-1 amendments carry only the revised figures, so the net change is the portal\'s own sum.',
  't4.amd_neg': 'GSTR-1 amendments carry only the revised figures, so the net change is the portal\'s own sum.',
  't5.amd_pos': 'GSTR-1 amendments carry only the revised figures.',
  't5.amd_neg': 'GSTR-1 amendments carry only the revised figures.',
  't4.ecom': 'GSTR-1 Table 15 is split between 4G1 and 5C1 by who reports it; compared together on 4G1 only when both are nil.',
  't5.ecom_14': 'GSTR-1 Table 15 is split between 4G1 and 5C1 by who reports it.',
};

const T4: T4Key[] = ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'rchrg', 'ecom', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'];
const T5: T5Key[] = ['zero_rtd', 'sez', 'rchrg', 'ecom_14', 'exmt', 'nil', 'non_gst', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'];

const calcRow = (calc: PortalGstr9 | null, key: BridgeRowKey): ValTax | null => {
  if (!calc) return null;
  const [t, k] = key.split('.') as ['t4' | 't5', string];
  if (t === 't4') return calc.table4?.[k as T4Key] ?? null;
  const v = calc.table5?.[k as T5Key];
  return v === undefined ? null : { ...zero(), t: v };
};

const time = (s: string | null | undefined): number => (s ? Date.parse(s) || 0 : 0);

// ─── the bridge ─────────────────────────────────────────────────────────────

export const buildPortalBridge = (input: BridgeInput): BridgeResult => {
  const { financialYear: fy, calc, calcAt } = input;
  const periods = periodsOfFy(fy);
  const g1By = new Map(input.g1.map((m) => [m.period, m]));
  const g1aBy = new Map(input.g1a.map((m) => [m.period, m]));
  const g1Held = periods.filter((p) => hasFigures(g1By.get(p)));
  const g1Missing = periods.filter((p) => !hasFigures(g1By.get(p)));
  const nextPeriods = nextFyAmendPeriods(fy);
  const nextBy = new Map(input.g1Next.map((m) => [m.period, m]));
  const g1NextHeld = nextPeriods.filter((p) => hasFigures(nextBy.get(p)));
  const g1NextMissing = nextPeriods.filter((p) => !hasFigures(nextBy.get(p)));
  const g1aFiled = periods.filter((p) => { const m = g1aBy.get(p); return !!m && g1aIsFiled(m); })
    .map((p) => ({ period: p, figures: hasFigures(g1aBy.get(p)) }));

  // Year sums and month sums.
  const g1Rows: Partial<Record<BridgeRowKey, ValTax>> = {};
  const g1aRows: Partial<Record<BridgeRowKey, ValTax>> = {};
  const months: BridgeMonth[] = [];
  const priorFyAmendments = { count: 0, value: zero() };
  const priorFyDocs = { count: 0, value: zero() };
  FY_MONTHS.forEach((mk, k) => {
    const p = periods[k];
    const g = g1By.get(p);
    const a = g1aBy.get(p);
    const gs = hasFigures(g) ? sumMonth(g!.json) : null;
    const as = hasFigures(a) ? sumMonth(a!.json) : null;
    if (gs) for (const [rk, v] of Object.entries(gs.rows)) g1Rows[rk as BridgeRowKey] = add(g1Rows[rk as BridgeRowKey] ?? zero(), v!);
    if (as) for (const [rk, v] of Object.entries(as.rows)) g1aRows[rk as BridgeRowKey] = add(g1aRows[rk as BridgeRowKey] ?? zero(), v!);
    // Amendments filed this FY of documents of an earlier FY (they sit in this year's 4K / 4L).
    for (const src of [g, a]) {
      if (!hasFigures(src)) continue;
      for (const s of flattenGstr1(src!.json)) {
        const r = s.row as Record<string, unknown>;
        if (!AMEND.has(s.section)) {
          const od = fyOfDate(String(r.idt ?? r.nt_dt ?? ''));
          if (od && od < fy) { priorFyDocs.count += 1; priorFyDocs.value = add(priorFyDocs.value, vt(r)); }
          continue;
        }
        const of = fyOfDate(String(r.oidt ?? r.ont_dt ?? r.omon ?? ''));
        if (of && of < fy) { priorFyAmendments.count += 1; priorFyAmendments.value = add(priorFyAmendments.value, vt(r)); }
      }
    }
    const m3 = input.months[mk];
    const threeBTax: ValTax | null = m3 ? { t: 0, ...m3.outTax } : null;
    const g1Tax = gs ? { ...gs.outTax, t: 0 } : null;
    const g1aTax = as ? { ...as.outTax, t: 0 } : null;
    const both = g1Tax ? add(g1Tax, g1aTax ?? zero()) : null;
    const diff = both && threeBTax ? r2(add(threeBTax, both, -1)) : null;
    const expTax = (gs?.expTax ?? 0) + (as?.expTax ?? 0);
    let cause: string | undefined;
    if (diff && anyGap(diff, false)) {
      const gapI = diff.i;
      if (expTax > TOL && Math.abs(gapI + expTax) <= Math.max(TOL, expTax * 0.02)) cause = 'IGST on exports / SEZ in GSTR-1 not paid in 3B: shown with payment in GSTR-1 but under LUT in 3B?';
      else if (taxOf(diff) < 0) cause = 'GSTR-1 shows more tax than 3B paid: invoices paid in a later 3B, or a credit note netted in 3B only.';
      else cause = '3B paid more than GSTR-1 shows: invoices missing from GSTR-1 (or in a later GSTR-1 / GSTR-1A), or advances / RCM in 3.1(a).';
    }
    months.push({ month: mk, period: p, g1Tax, g1aTax, threeBTax, diff, expTax, cause });
  });

  // Next FY's amendments of this FY's documents: not in this year's GSTR-9 calc (Tables 10 / 11 by hand).
  const nextFyAmendments = { count: 0, value: zero(), periods: [] as string[] };
  for (const p of g1NextHeld) {
    let hit = false;
    for (const s of flattenGstr1(nextBy.get(p)!.json)) {
      const r = s.row as Record<string, unknown>;
      const isAmend = AMEND.has(s.section);
      // A note dated next FY on a document of this FY also changes this year's supplies.
      const isNoteOnThisFy = /^cdnu?r$/.test(s.section) && fyOfDate(String(r.oidt ?? r.ont_dt ?? '')) === fy;
      const of = fyOfDate(String(r.oidt ?? r.ont_dt ?? r.omon ?? ''));
      if ((isAmend && of === fy) || isNoteOnThisFy) { nextFyAmendments.count += 1; nextFyAmendments.value = add(nextFyAmendments.value, vt(r)); hit = true; }
    }
    if (hit) nextFyAmendments.periods.push(p);
  }

  // Row by row.
  const threeBRcm = FY_MONTHS.reduce<ValTax | null>((acc, mk) => {
    const m = input.months[mk];
    return m ? add(acc ?? zero(), m.rcm) : acc;
  }, null);
  const g1Complete = g1Missing.length === 0;
  const rows: BridgeRow[] = [...T4.map((k) => `t4.${k}` as BridgeRowKey), ...T5.map((k) => `t5.${k}` as BridgeRowKey)].map((key) => {
    const c = calcRow(calc, key);
    const g = r2(g1Rows[key] ?? zero());
    const a = r2(g1aRows[key] ?? zero());
    const hasTax = key.startsWith('t4.');
    const row: BridgeRow = { key, label: ROW_LABEL[key], calc: c, g1: g, g1a: a, threeB: null, diff: null, hasTax };
    if (key === 't4.rchrg') {
      row.threeB = threeBRcm ? r2(threeBRcm) : null;
      row.diff = c && threeBRcm ? r2(add(c, threeBRcm, -1)) : null;
      row.cause = 'The portal takes 4G from 3B 3.1(d), not GSTR-1: RCM paid by DRC-03 or in next FY\'s 3B is not in it.';
      return row;
    }
    const nc = NOT_COMPARED[key];
    if (nc) { row.notCompared = nc; return row; }
    if (!c) { row.notCompared = 'System-computed GSTR-9 not fetched.'; return row; }
    if (!g1Complete) { row.notCompared = `GSTR-1 not pulled for ${g1Missing.length} month${g1Missing.length === 1 ? '' : 's'}.`; }
    row.diff = r2(add(c, add(g, a), -1));
    if (!hasTax) row.diff = { ...row.diff, i: 0, c: 0, s: 0, x: 0 };
    if (anyGap(row.diff) && !row.notCompared) {
      const g1aLeftOut = Math.abs(a.t) > TOL && Math.abs(row.diff.t + a.t) <= Math.max(TOL, Math.abs(a.t) * 0.02);
      row.cause = g1aLeftOut
        ? 'The GSTR-1A is not in the system-computed figure: pull the calc again, else record it on Outward reco › GSTR-1A effect.'
        : CAUSE[key] ?? 'A late GSTR-1 / GSTR-1A, or a document in another row.';
    }
    return row;
  });

  // ─── GSTR-3B 3.1 totals against the GSTR-9 rows they cover ──────────────
  // 3B has no row-wise split of 3.1(a), so the comparison is at the total level:
  //   3.1(a)+(b) = 4A + 4B + 4C + 4D + 4E + 4F − 4I + 4J + 4K − 4L  +  5A + 5B (value; tax from Table 4 alone)
  //   3.1(c)     = 5D + 5E        3.1(e) = 5F
  // 4G (3.1(d)) has its own row above; 4G1 / 5C1 sit in 3B 3.1.1, outside these lines.
  const months3b = FY_MONTHS.map((mk, k) => ({ p: periods[k], m: input.months[mk] }));
  const threeBValuesMissing = months3b.filter((x) => !x.m?.turnover).map((x) => x.p);
  const threeBHeld = months3b.filter((x) => x.m);
  const T4_AB: Array<[T4Key, number]> = [['b2c', 1], ['b2b', 1], ['exp', 1], ['sez', 1], ['deemed', 1], ['at', 1], ['cr_nt', -1], ['dr_nt', 1], ['amd_pos', 1], ['amd_neg', -1]];
  const sumRows = (pick: (key: BridgeRowKey) => ValTax | null | undefined, t4: Array<[T4Key, number]>, t5: T5Key[]): ValTax | null => {
    let acc: ValTax | null = null;
    for (const [k, sign] of t4) { const v = pick(`t4.${k}`); if (v) acc = add(acc ?? zero(), v, sign); }
    for (const k of t5) { const v = pick(`t5.${k}`); if (v) acc = add(acc ?? zero(), { ...zero(), t: v.t }); }
    return acc ? r2(acc) : null;
  };
  const rowOf = (key: BridgeRowKey) => rows.find((x) => x.key === key);
  const totalRow = (key: BridgeTotalKey, label: string, rowsText: string, t4: Array<[T4Key, number]>, t5: T5Key[],
    of3b: (m: PortalMonth) => ValTax, cause: (d: ValTax) => string): BridgeTotalRow => {
    const hasTax = t4.length > 0;
    const c = calc ? sumRows((k) => calcRow(calc, k), t4, t5) : null;
    const g = sumRows((k) => rowOf(k)?.g1, t4, t5) ?? zero();
    const a = sumRows((k) => rowOf(k)?.g1a, t4, t5) ?? zero();
    const tb = threeBHeld.length ? r2(threeBHeld.reduce((acc, x) => add(acc, of3b(x.m!)), zero())) : null;
    const row: BridgeTotalRow = { key, label, rowsText, calc: c, g1: g, g1a: a, threeB: tb, diff: null, hasTax };
    if (!c) { row.notCompared = 'System-computed GSTR-9 not fetched.'; return row; }
    if (!tb) { row.notCompared = 'As-filed GSTR-3B not pulled.'; return row; }
    let d = r2(add(c, tb, -1));
    if (!hasTax) d = { ...d, i: 0, c: 0, s: 0, x: 0 };
    row.diff = d;
    if (threeBValuesMissing.length) {
      row.notCompared = `3B values not held for ${list(threeBValuesMissing)} (imported before 23 Nov 2026): pull the as-filed GSTR-3B again.`;
      if (!hasTax) row.diff = null;
    } else if (threeBHeld.length < 12) {
      row.notCompared = `As-filed GSTR-3B held for ${threeBHeld.length} of 12 months.`;
    }
    if (row.diff && anyGap(row.diff) && !row.notCompared) row.cause = cause(row.diff);
    return row;
  };
  const totals: BridgeTotalRow[] = [
    totalRow('3b.ab', '3B 3.1(a) + 3.1(b): taxable and zero rated', '4A + 4B + 4C + 4D + 4E + 4F − 4I + 4J + 4K − 4L + 5A + 5B (tax: Table 4 alone)',
      T4_AB, ['zero_rtd', 'sez'],
      (m) => ({ t: (m.turnover?.taxable ?? 0) + (m.turnover?.zero ?? 0), ...m.outTax }),
      (d) => (Math.abs(taxOf(d)) > TOL
        ? (taxOf(d) > 0
          ? 'GSTR-9 Table 4 carries more tax than 3B 3.1(a)+(b) paid: invoices in GSTR-1 paid in a later 3B, next FY or by DRC-03 (see the month table below).'
          : '3B paid more tax than the GSTR-1s filed: invoices missing from GSTR-1, advances or RCM put in 3.1(a), or a credit note in GSTR-1 only.')
        : 'Values differ, tax ties: a credit / debit note on an export or exempt supply (5H / 5I), or a supply put in 3.1(c) in 3B and 4 / 5A in GSTR-1.')),
    totalRow('3b.c', '3B 3.1(c): nil rated and exempted', '5D + 5E', [], ['exmt', 'nil'],
      (m) => ({ ...zero(), t: m.turnover?.nilExempt ?? 0 }),
      () => 'GSTR-1 Table 8 left blank or split differently from 3B, or supplies on which the recipient pays tax (5C) shown in 3.1(c).'),
    totalRow('3b.e', '3B 3.1(e): non-GST outward supplies', '5F', [], ['non_gst'],
      (m) => ({ ...zero(), t: m.turnover?.nonGst ?? 0 }),
      () => 'GSTR-1 Table 8 non-GST column left blank or filled differently from 3B 3.1(e).'),
  ];

  // ─── findings, one per tab where they help ──────────────────────────────
  const findings: BridgeFinding[] = [];
  const f = (x: BridgeFinding) => findings.push(x);

  const ab = totals[0];
  if (ab.diff && anyGap(ab.diff) && !ab.notCompared) f({ id: 'totals.3b', tab: 'portal', tone: 'info', title: `Table 4 + 5A + 5B differs from 3B 3.1(a)+(b) by ${inr(ab.diff.t)} in value and ${inr(taxOf(ab.diff))} in tax`, text: ab.cause ?? '' });
  if (!calc) f({ id: 'calc.none', tab: 'portal', tone: 'warn', title: 'System-computed GSTR-9 not fetched', text: 'Pull it on the GSTR-9 system computed tab; nothing can be traced without it.' });

  // A GSTR-1 or GSTR-1A filed after the calc was pulled: the calc may be stale.
  const calcT = time(calcAt);
  if (calc && calcT) {
    const later = [...input.g1, ...input.g1a].filter((m) => periods.includes(m.period) && m.filedDate && time(m.filedDate) > calcT);
    if (later.length) {
      const ps = [...new Set(later.map((m) => m.period))].sort();
      f({ id: 'calc.stale', tab: 'portal', tone: 'warn', title: 'System-computed GSTR-9 may be out of date',
        text: `It was pulled before the GSTR-1 / GSTR-1A of ${list(ps)} was filed. Pull it again so Tables 4 and 5 include them.` });
    }
  }

  if (g1aFiled.length) {
    const noFig = g1aFiled.filter((x) => !x.figures).map((x) => x.period);
    f({ id: 'g1a.filed', tab: 'outward', tone: 'warn', title: `GSTR-1A filed for ${g1aFiled.length} month${g1aFiled.length === 1 ? '' : 's'}`,
      text: `${list(g1aFiled.map((x) => x.period))}. From FY 2024-25 the portal adds GSTR-1A to Tables 4 and 5. ${noFig.length ? `Its figures are not pulled for ${list(noFig)}: pull them on Portal data › GSTR-9 vs GSTR-1 / 3B. ` : ''}If the system-computed Table 4 still leaves them out, record the effect on the GSTR-1A effect tab.` });
  }

  if (g1Missing.length && g1Held.length) f({ id: 'g1.partial', tab: 'portal', tone: 'info', title: 'GSTR-1 not pulled for every month', text: `Missing: ${list(g1Missing)}. Row differences below are provisional until they are pulled.` });

  const gapRows = rows.filter((r) => r.diff && anyGap(r.diff, true) && !r.notCompared && r.key !== 't4.rchrg');
  for (const r of gapRows) {
    const tab: BridgeTab = r.key.startsWith('t4.') ? 'outward' : 'gstr9';
    f({ id: `row.${r.key}`, tab, tone: 'info', title: `${r.label}: system computed differs from GSTR-1 by ${inr(r.diff!.t)}`, text: r.cause ?? '' });
  }

  // B2B and B2C moving in opposite directions: a misreported supply.
  const b2b = rows.find((r) => r.key === 't4.b2b')?.diff;
  const b2c = rows.find((r) => r.key === 't4.b2c')?.diff;
  if (b2b && b2c && anyGap(b2b) && Math.abs(b2b.t + b2c.t) <= Math.max(TOL, Math.abs(b2b.t) * 0.02))
    f({ id: 'swap.b2b_b2c', tab: 'outward', tone: 'warn', title: '4A and 4B differ by the same amount, opposite ways', text: `${inr(Math.abs(b2b.t))} is in B2B on one side and B2C on the other: a supply to a registered buyer reported as B2C (or the reverse). The buyer's 2B misses it too.` });
  const exp = rows.find((r) => r.key === 't4.exp')?.diff;
  const z5 = rows.find((r) => r.key === 't5.zero_rtd')?.diff;
  if (exp && z5 && anyGap(exp) && Math.abs(exp.t + z5.t) <= Math.max(TOL, Math.abs(exp.t) * 0.02))
    f({ id: 'swap.exp_lut', tab: 'outward', tone: 'warn', title: '4C and 5A differ by the same amount, opposite ways', text: `${inr(Math.abs(exp.t))} of exports is with IGST on one side and under LUT on the other.` });

  const gapMonths = months.filter((m) => m.diff && anyGap(m.diff, false));
  if (gapMonths.length) {
    const expMonths = gapMonths.filter((m) => m.cause?.startsWith('IGST on exports'));
    f({ id: 'months.g1_vs_3b', tab: 'portal', tone: 'warn', title: `GSTR-1 tax and 3B tax differ in ${gapMonths.length} month${gapMonths.length === 1 ? '' : 's'}`,
      text: `${list(gapMonths.map((m) => m.period))}. Table 4 is built from GSTR-1 and Table 9 from 3B, so the year's 4N tax and Table 9 differ by the same amount.` });
    if (expMonths.length) f({ id: 'months.exp', tab: 'outward', tone: 'warn', title: 'Exports with IGST in GSTR-1 but not paid in 3B', text: `${list(expMonths.map((m) => m.period))}: GSTR-1 shows exports with payment, 3B paid no IGST on them. Likely LUT exports reported with payment (they belong in 5A).` });
    f({ id: 'months.payables', tab: 'payables', tone: 'info', title: 'GSTR-1 tax and 3B tax differ during the year', text: `In ${list(gapMonths.map((m) => m.period))}. Tax short in 3B is paid by DRC-03 (outside GSTR-9) or shown in Table 10; see Portal data › GSTR-9 vs GSTR-1 / 3B.` });
  }

  if (priorFyAmendments.count) f({ id: 'amend.prior', tab: 'outward', tone: 'info', title: `${priorFyAmendments.count} amendment line${priorFyAmendments.count === 1 ? '' : 's'} of an earlier FY's documents`,
    text: `Filed in this FY's GSTR-1, so the portal puts them in this year's 4K / 4L although the books carry them in the earlier year. Take them off on Outward reco › Previous FY supplies (4K / 4L rows).` });
  if (priorFyDocs.count) f({ id: 'docs.prior', tab: 'outward', tone: 'warn', title: `${priorFyDocs.count} invoice / note line${priorFyDocs.count === 1 ? '' : 's'} dated in an earlier FY`,
    text: `Declared in this FY's GSTR-1 (value ${inr(priorFyDocs.value.t)}), so they may sit in this year's Table 4 / 5, which report the year's own supplies. If the portal's Table 4 carries them, take them off on Outward reco › Previous FY supplies (they belong to the earlier FY's Table 10). If its tax is already short of Table 9 by their tax, the portal left them out: enter nothing there.` });
  if (nextFyAmendments.count) f({ id: 'amend.next', tab: 'gstr9', tone: 'warn', title: `${nextFyAmendments.count} amendment / note line${nextFyAmendments.count === 1 ? '' : 's'} of this FY's documents filed next FY`,
    text: `In the GSTR-1 of ${list(nextFyAmendments.periods)} (revised value ${inr(nextFyAmendments.value.t)}). They are not in this year's system-computed GSTR-9: show them in Table 10 or 11.` });
  else if (g1NextMissing.length === nextPeriods.length) f({ id: 'amend.next.unread', tab: 'gstr9', tone: 'info', title: 'Next FY\'s GSTR-1 not pulled', text: 'Amendments and credit notes of this FY\'s documents filed from April to November next year go to Tables 10 / 11. Pull them on Portal data › GSTR-9 vs GSTR-1 / 3B to list them.' });

  // 4G from 3B.
  const rc = rows.find((r) => r.key === 't4.rchrg');
  if (rc?.diff && anyGap(rc.diff)) f({ id: 'rcm.3b', tab: 'rcm', tone: 'info', title: `4G differs from the 3B 3.1(d) total by ${inr(rc.diff.t)}`, text: rc.cause ?? '' });
  else f({ id: 'rcm.src', tab: 'rcm', tone: 'info', title: '4G comes from 3B 3.1(d)', text: 'Not from GSTR-1. RCM paid late in next FY\'s 3B or by DRC-03 is not in it.' });

  // 6A: a reclaim counts twice.
  const reclaim = FY_MONTHS.reduce((acc, mk) => { const m = input.months[mk]; return acc + (m?.itc4dReclaim ? m.itc4dReclaim.i + m.itc4dReclaim.c + m.itc4dReclaim.s + m.itc4dReclaim.x : 0); }, 0);
  if (reclaim > TOL) f({ id: 'itc.6a.reclaim', tab: 'itc', tone: 'info', title: `6A includes ${inr(reclaim)} reclaimed in 3B 4D(1)`, text: 'The portal sums 3B 4A, so a credit reversed and reclaimed in the same year counts twice in 6A; the reversal sits in Table 7 and the reclaim in 6H.' });
  f({ id: 'itc.8a', tab: 'itc', tone: 'info', title: 'Why 8A differs from the 2B', text: '8A takes only 2B Table 3(I) of this FY\'s invoices, including 2B of April to October next FY and leaving out last FY\'s invoices; ISD credit (6G) is never in 8A; IMS rejected documents are out. Trace it on Reports › GSTR-2B vs GSTR-8A reconciliation.' });
  f({ id: 'gstr9.t9', tab: 'gstr9', tone: 'info', title: 'Table 9 comes from 3B', text: 'The payable is 3B Table 6.1 (a month with a negative net liability is left blank), so it can differ from the GSTR-1 tax in Table 4. Tax paid by DRC-03 is not in it.' });

  return { rows, totals, threeBValuesMissing, months, findings, g1Held, g1Missing, g1NextHeld, g1NextMissing, g1aFiled, nextFyAmendments, priorFyAmendments, priorFyDocs };
};

// The GSTR-1 side of every "GSTR-3B against GSTR-1" report: a month's (or, for
// a quarterly filer, the quarter's) outward supplies as GSTR-3B Table 3.1(a) +
// 3.1(b) takes them, table by table. Positions: docs/GSTR3B_OUTWARD_POSITIONS.md.
//
// Read from the portal's own GSTR-1 summary (sec_sum), else from the filed
// GSTR-1 document by document (full_json), so a month held in either way
// compares. In the summary an amendment section's `ttl_*` is the NET change and
// `act_*` the revised value (checked on every stored summary, 26 Dec 2026: the
// base sections, the amendments' ttl_* and Table 8 add up to TTL_LIAB, tax and
// value); in the full_json an amendment is counted at its difference from what
// was last reported (amendments.ts). Table 8 (nil, exempt, non-GST) is inside
// TTL_LIAB's value but belongs to 3.1(c) / (e), so it is kept apart; Table 14
// repeats supplies of the other tables, and Table 15 is paid by the operator in
// 3.1.1, so both are kept apart too.
//
// A GSTR-1A filed for the month amends that month's GSTR-1 before its GSTR-3B,
// so it is added; filed but not pulled, the report says so.
import { supabase } from '@/integrations/supabase/client';
import { selectOptional } from '@/lib/optionalColumns';
import { loadGstr1History } from '@/lib/gstr1/loadGstr1History';
import { b2csaLines, type Gstr1History } from '@/lib/gstr1/amendments';
import { flattenGstr1 } from '@/lib/gstr1Year/flatten';
import { cdnurRow, invType, noteSign } from '@/lib/gstr1/supplyKind';
import { portalQuarterEnds } from '@/lib/gstr9/qrmpQuarters';
import { gstr1AmendmentDifferences, isB2csaDifference } from './buildGstr3bJson';
import { formatMonthLabel, fyMonthsForKey } from './allClientsReports';
import { FILED_ROW_OPTIONAL, foreignReturn, gstr1Taxable, type FiledReturnRow, type Gstr1Section, type Gstr1Summary } from './filedReturnReports';
import { isFiled, isNotFiled, stateWords } from './pullState';

export interface Fig { value: number; igst: number; cgst: number; sgst: number; cess: number; count: number }
export const zeroFig = (): Fig => ({ value: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, count: 0 });
const HEADS = ['value', 'igst', 'cgst', 'sgst', 'cess', 'count'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
export const addFig = (into: Fig, f: Fig | undefined, m = 1): Fig => { if (f) for (const h of HEADS) into[h] = r2(into[h] + m * f[h]); return into; };
export const taxOfFig = (f: Fig): number => r2(f.igst + f.cgst + f.sgst + f.cess);
export const isNilFig = (f: Fig | undefined): boolean => !f || HEADS.every((h) => !f[h]);
const num = (v: unknown): number => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : 0; };

/** Sections by the portal summary's own names; parts of one ("B2B_4A", "CDNR_SEZWP") beside it. */
export type Sections = Map<string, Fig>;

/** The tables that make up 3.1(a) + 3.1(b), originals and amendments. */
export const OUTWARD_SECTIONS = ['B2B', 'B2CL', 'B2CS', 'EXP', 'CDNR', 'CDNUR', 'AT', 'TXPD', 'B2BA', 'B2CLA', 'EXPA', 'CDNRA', 'CDNURA', 'B2CSA', 'ATA', 'TXPDA'] as const;
/** Table 14 (supplies through an operator, already in the tables above) and Table 15 (paid by the operator u/s 9(5)). */
export const TABLE14 = ['SUPECOM', 'SUPECOMA'] as const;
export const TABLE15 = ['ECOM', 'ECOMA'] as const;
// The portal and older pulls name them more than one way.
const ALIAS: Record<string, string> = { SUPECO: 'SUPECOM', SUPECOA: 'SUPECOMA', SUPECO_14A: 'SUPECOM_14A', SUPECO_14B: 'SUPECOM_14B', ECO: 'ECOM', ECOA: 'ECOMA' };
const PART_PREFIX: Record<string, string> = { CDNR: 'CDNR_', CDNUR: 'CDNUR_', CDNRA: 'CDNRA_', CDNURA: 'CDNURA_', EXP: 'EXP_', EXPA: 'EXPA_', SUPECOM: 'SUPECOM_', SUPECOMA: 'SUPECOMA_' };

const figOfSection = (s: Gstr1Section): Fig => ({
  value: gstr1Taxable(s), igst: num(s.ttl_igst), cgst: num(s.ttl_cgst), sgst: num(s.ttl_sgst), cess: num(s.ttl_cess), count: num(s.ttl_rec),
});

/** The portal summary's sections (an amendment section at its net change). */
export function sectionsOfSummary(s: Gstr1Summary): Sections {
  const out: Sections = new Map();
  for (const sec of s.sec_sum ?? []) {
    if (!sec.sec_nm) continue;
    const name = ALIAS[sec.sec_nm] ?? sec.sec_nm;
    out.set(name, figOfSection(sec));
    const prefix = PART_PREFIX[name];
    for (const sub of (prefix && sec.sub_sections) || []) {
      const own = sub.sec_nm || (sub.typ ? `${prefix}${sub.typ}` : '');
      if (own) out.set(ALIAS[own] ?? own, figOfSection(sub));
    }
  }
  return out;
}

const B2B_PART = (doc: Record<string, unknown>): string => {
  const t = invType(doc);
  if (t === 'SEWP') return 'SEZWP';
  if (t === 'SEWOP') return 'SEZWOP';
  if (t === 'DE') return '6C';
  return String(doc.rchrg ?? 'N').toUpperCase() === 'Y' ? '4B' : '4A';
};
const AMENDED_NAME: Record<string, string> = { b2ba: 'B2BA', b2cla: 'B2CLA', expa: 'EXPA', cdnra: 'CDNRA', cdnura: 'CDNURA', b2csa: 'B2CSA', ata: 'ATA', txpda: 'TXPDA' };

/**
 * The same sections from a filed GSTR-1 JSON. A reverse charge supply (4B) and
 * its notes count at value only, as in 3.1(a). `unknown`: amendments whose
 * earlier report is in no GSTR-1 held, counted from nil.
 */
export function sectionsOfJson(json: unknown, history: Gstr1History = {}): { sections: Sections; unknown: string[] } {
  const out: Sections = new Map();
  const add = (name: string, f: Fig) => out.set(name, addFig(out.get(name) ?? zeroFig(), f));
  const seen = new Set<string>();
  for (const { section, sub, row: r } of flattenGstr1(json)) {
    const key = section.toLowerCase();
    if (AMENDED_NAME[key] || key === 'doc_issue') continue;
    const sign = key === 'cdnr' || key === 'cdnur' ? noteSign(r, key) : key === 'txpd' ? -1 : 1;
    const valueOnly = /^(b2b|cdnr|cdnur)$/.test(key) && String(r.rchrg ?? 'N').toUpperCase() === 'Y';
    const doc = [key, r.ctin, r.etin, r.inum ?? r.nt_num, r.idt ?? r.nt_dt, r.pos, r.sply_ty, r.typ, r.hsn_sc].join('|');
    const count = seen.has(doc) ? 0 : 1;
    seen.add(doc);
    const f: Fig = {
      value: sign * num(key === 'nil' ? num(r.nil_amt) + num(r.expt_amt) + num(r.ngsup_amt) : r.txval ?? r.ad_amt ?? r.suppval),
      igst: valueOnly ? 0 : sign * num(r.iamt ?? r.igst), cgst: valueOnly ? 0 : sign * num(r.camt ?? r.cgst),
      sgst: valueOnly ? 0 : sign * num(r.samt ?? r.sgst), cess: valueOnly ? 0 : sign * num(r.csamt ?? r.cess), count,
    };
    if (key === 'nil') { add('NIL', f); continue; }
    if (key === 'hsn') { add('HSN', f); continue; }
    const name = ALIAS[key.toUpperCase()] ?? key.toUpperCase();
    add(name, f);
    if (key === 'b2b' || key === 'cdnr') add(`${name}_${B2B_PART(r)}`, f);
    if (key === 'cdnur') add(cdnurRow(r) === '3.1(b)' ? `CDNUR_${String(r.typ).toUpperCase()}` : 'CDNUR_B2CL', f);
    if (name === 'SUPECOM' || name === 'SUPECOMA') add(`${name}_${/^14\(b\)|paytx/i.test(sub) ? '14B' : '14A'}`, f);
  }
  // Amendments at their difference; the Builder's Table 10 re-rating states the difference itself.
  const g = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  for (const a of (Array.isArray(g.b2csa) ? g.b2csa : []).filter(isB2csaDifference)) {
    for (const l of b2csaLines(a)) add('B2CSA', { value: num(l.txval), igst: num(l.iamt), cgst: num(l.camt), sgst: num(l.samt), cess: num(l.csamt), count: 1 });
  }
  const unknown: string[] = [];
  for (const d of gstr1AmendmentDifferences(json, history)) {
    const { a, b } = d.diff;
    add(AMENDED_NAME[d.table], { value: a.txval + b.txval, igst: a.iamt + b.iamt, cgst: a.camt + b.camt, sgst: a.samt + b.samt, cess: a.csamt + b.csamt, count: 1 });
    if (!d.known) unknown.push(d.ref);
  }
  return { sections: out, unknown };
}

const sumOf = (s: Sections, names: readonly string[]): Fig => names.reduce((t, n) => addFig(t, s.get(n)), zeroFig());

/**
 * 3.1(a) + 3.1(b) out of the sections. The portal's TTL_LIAB is the check: a
 * summary holding only TTL_LIAB is taken less Table 8, and one whose sections
 * do not add up to it keeps the portal's own tax and says so.
 */
export function outwardOf(s: Sections): { out: Fig; problem: string | null } {
  const ttl = s.get('TTL_LIAB');
  const nil = s.get('NIL') ?? zeroFig();
  if (!OUTWARD_SECTIONS.some((n) => s.has(n))) {
    if (!ttl) return { out: zeroFig(), problem: null };
    return { out: { ...ttl, value: r2(ttl.value - nil.value) }, problem: null };
  }
  const sum = sumOf(s, OUTWARD_SECTIONS);
  if (!ttl) return { out: sum, problem: null };
  // Reverse charge (4B): the tax is the recipient's, never in 3.1(a).
  const rcm = sumOf(s, ['B2B_4B', 'CDNR_4B', 'B2BA_4B', 'CDNRA_4B']);
  const own = taxOfFig(ttl), eco = taxOfFig(sumOf(s, TABLE15)), withRcm = taxOfFig(sum), less = r2(withRcm - taxOfFig(rcm));
  const near = (x: number) => Math.abs(x - own) <= 1;
  if ([less, less + eco, withRcm, withRcm + eco].some(near)) return { out: addFig({ ...sum }, { ...rcm, value: 0, count: 0 }, -1), problem: null };
  return {
    out: { ...sum, igst: ttl.igst, cgst: ttl.cgst, sgst: ttl.sgst, cess: ttl.cess },
    problem: `the tables of the portal's summary add up to a tax of ${withRcm.toLocaleString('en-IN')}, its own total liability is ${own.toLocaleString('en-IN')}; the total is used`,
  };
}

export type G1Basis = 'summary' | 'json' | 'not_filed' | 'missing';
export interface Gstr1Month {
  period: string;
  basis: G1Basis;
  arn: string | null;
  sections: Sections;
  /** 3.1(a) + 3.1(b), GSTR-1A included. */
  out: Fig;
  /** The part of `out` a GSTR-1A brought; null when none is held. */
  gstr1a: Fig | null;
  notes: string[];
}

interface G1Row extends FiledReturnRow { full_json: unknown }

const readRow = async (clientId: string, period: string, type: string): Promise<G1Row | null> => {
  const { data, error } = await selectOptional('gst_filed_returns', 'arn, filed_date, status, summary, full_json, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns').select(cols).eq('client_id', clientId).eq('period_month', period).eq('return_type', type).maybeSingle());
  if (error) throw error;
  return (data as unknown as G1Row) || null;
};

const secSumOf = (v: unknown): Gstr1Summary | null => {
  const s = v as Gstr1Summary | null;
  return s && Array.isArray(s.sec_sum) && s.sec_sum.length ? s : null;
};
/** A pulled GSTR-1 JSON with something in it besides the extension's own record. */
const jsonOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => !k.startsWith('_')) ? v as Record<string, unknown> : null;

const more = (list: string[], n = 3) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;

/** One month's GSTR-1 (or IFF), with its GSTR-1A. */
export async function loadGstr1Month(clientId: string, period: string): Promise<Gstr1Month> {
  const label = `GSTR-1 of ${formatMonthLabel(period)}`;
  const [held, heldA] = await Promise.all([readRow(clientId, period, 'GSTR1'), readRow(clientId, period, 'GSTR1A')]);
  const notes: string[] = [];
  const [wrong, wrongA] = await Promise.all([foreignReturn(clientId, held, label), foreignReturn(clientId, heldA, `GSTR-1A of ${formatMonthLabel(period)}`)]);
  [wrong, wrongA].forEach((w) => { if (w) notes.push(w); });
  const row = wrong ? null : held, a = wrongA ? null : heldA;
  let sections: Sections = new Map();
  let basis: G1Basis = 'missing';
  const summary = secSumOf(row?.summary);
  const json = jsonOf(row?.full_json);
  if (summary) {
    basis = 'summary';
    sections = sectionsOfSummary(summary);
  } else if (json) {
    basis = 'json';
    const read = sectionsOfJson(json, await loadGstr1History(clientId, json));
    sections = read.sections;
    if (read.unknown.length) notes.push(`${label}: ${more(read.unknown)} amended, but the month first reported in is not held, so the revised figure is counted in full`);
  } else if (isNotFiled(row)) {
    basis = 'not_filed';
  }
  const { out, problem } = outwardOf(sections);
  if (problem) notes.push(`${label}: ${problem}`);
  if (basis !== 'missing' && basis !== 'not_filed') {
    const w = stateWords(row, label);
    if (w) notes.push(w);
  }
  // GSTR-1A.
  let gstr1a: Fig | null = null;
  const aJson = jsonOf(a?.full_json);
  const record = (a?.full_json as { _gstk?: { source?: string; summary?: unknown } } | null)?._gstk;
  const aSummary = secSumOf(a?.summary) ?? secSumOf(record?.summary);
  if (aSummary || aJson) {
    // A GSTR-1A amends its own month's GSTR-1: dated a month on, that GSTR-1 is among the earlier ones it looks in.
    const dated = aJson && { ...aJson, fp: nextMonth(period) };
    const aSections = aSummary ? sectionsOfSummary(aSummary) : sectionsOfJson(dated, await loadGstr1History(clientId, dated)).sections;
    gstr1a = outwardOf(aSections).out;
    for (const [k, f] of aSections) if (k !== 'TTL_LIAB') sections.set(k, addFig({ ...(sections.get(k) ?? zeroFig()) }, f));
    addFig(out, gstr1a);
    if (!isNilFig(gstr1a)) notes.push(`GSTR-1A of ${formatMonthLabel(period)} is included`);
  } else if (isFiled(a) && record?.source !== 'none') {
    notes.push(`a GSTR-1A was filed for ${formatMonthLabel(period)} but its figures are not pulled, so they are not in the GSTR-1 side`);
  }
  return { period, basis, arn: row?.arn ?? null, sections, out, gstr1a, notes };
}

/** 'MM/YYYY' → the next month as MMYYYY. */
const nextMonth = (period: string): string => {
  const [m, y] = period.split('/').map(Number);
  return m === 12 ? `01${y + 1}` : `${String(m + 1).padStart(2, '0')}${y}`;
};

export interface ReturnScope {
  quarterly: boolean;
  /** The GSTR-1 / IFF months compared. */
  months: string[];
  /** The GSTR-3B's own period (the quarter's last month for a quarterly filer). */
  period3b: string;
  /** "Jul 2025" or "Quarter Jul 2025 to Sep 2025". */
  label: string;
}

/** The three months of the quarter `month` is in. */
export const quarterMonths = (month: string): string[] => {
  const { months } = fyMonthsForKey(month);
  const at = Math.floor(months.indexOf(month) / 3) * 3;
  return months.slice(at, at + 3);
};

const MONTH_KEY: Record<string, string> = { '06': 'jun', '09': 'sep', '12': 'dec', '03': 'mar' };

/**
 * Whether `month` belongs to a GSTR-3B filed for the quarter. The portal's own
 * record decides (the last month Filed, the first two "not filed"), else a
 * GSTR-3B (Q) on Filing Status where no month of the quarter has its own.
 */
export async function returnScope(clientId: string, month: string): Promise<ReturnScope> {
  const monthly: ReturnScope = { quarterly: false, months: [month], period3b: month, label: formatMonthLabel(month) };
  const months = quarterMonths(month);
  if (months.length !== 3) return monthly;
  const end = months[2];
  const [{ data: rows }, { data: fs }, { data: client }] = await Promise.all([
    supabase.from('gst_filed_returns').select('period_month, status, arn').eq('client_id', clientId).eq('return_type', 'GSTR3B').in('period_month', months),
    supabase.from('filing_status').select('period_month, status').eq('client_id', clientId).eq('return_type', 'GSTR-3B (Q)').in('period_month', months),
    supabase.from('clients').select('registration_date').eq('id', clientId).maybeSingle(),
  ]);
  const own = (rows ?? []).filter((r) => months.includes(r.period_month));
  const fy = fyMonthsForKey(month).fyLabel.replace('FY ', '');
  const byPortal = portalQuarterEnds(fy, own.map((r) => ({ period: r.period_month, status: r.status })), (client as { registration_date?: string | null } | null)?.registration_date)
    .includes(MONTH_KEY[end.slice(0, 2)] as never);
  const byStatus = (fs ?? []).some((r) => months.includes(r.period_month)) && !own.some((r) => r.period_month !== end && isFiled(r));
  if (!byPortal && !byStatus) return monthly;
  return { quarterly: true, months, period3b: end, label: `Quarter ${formatMonthLabel(months[0])} to ${formatMonthLabel(end)}` };
}

export interface OutwardSide {
  scope: ReturnScope;
  months: Gstr1Month[];
  /** Every month's sections together. */
  sections: Sections;
  out: Fig;
  /** Months held in no form: nothing can be compared until they are pulled. */
  missing: string[];
  notes: string[];
}

/** The GSTR-1 side for the return period `month` is in. */
export async function loadOutwardSide(clientId: string, month: string): Promise<OutwardSide> {
  const scope = await returnScope(clientId, month);
  const months = await Promise.all(scope.months.map((m) => loadGstr1Month(clientId, m)));
  const sections: Sections = new Map();
  const out = zeroFig();
  for (const m of months) {
    for (const [k, f] of m.sections) sections.set(k, addFig(sections.get(k) ?? zeroFig(), f));
    addFig(out, m.out);
  }
  const notes = months.flatMap((m) => m.notes);
  if (scope.quarterly) notes.unshift(`GSTR-3B is filed for the quarter, so it is compared with the quarter's three GSTR-1 / IFF months together`);
  const nf = months.filter((m) => m.basis === 'not_filed').map((m) => formatMonthLabel(m.period));
  if (nf.length) notes.push(`no GSTR-1 / IFF filed for ${nf.join(', ')}: taken as nil`);
  return { scope, months, sections, out, missing: months.filter((m) => m.basis === 'missing').map((m) => m.period), notes };
}

/** The GSTR-3B's own columns for the same period. */
export interface Gstr3bSide { row: FiledReturnRow | null; notes: string[] }
export async function loadGstr3bSide(clientId: string, scope: ReturnScope): Promise<Gstr3bSide> {
  const { data, error } = await selectOptional('gst_filed_returns', 'arn, filed_date, status, summary, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns').select(cols).eq('client_id', clientId).eq('period_month', scope.period3b).eq('return_type', 'GSTR3B').maybeSingle());
  if (error) throw error;
  const row = (data as unknown as FiledReturnRow) || null;
  const wrong = await foreignReturn(clientId, row, `GSTR-3B of ${scope.label}`);
  if (wrong) return { row: null, notes: [wrong] };
  const w = stateWords(row, `GSTR-3B of ${scope.label}`);
  return { row, notes: w ? [w] : [] };
}

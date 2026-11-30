// Capital goods sold (s.18(6)): the Excel template staff download, fill in and
// import, so a long list of assets is not typed into the grid one by one.
//
// The template is a working paper in the house style (Arial 9, navy heads,
// the identification block, hairline borders, print setup): an Instructions
// sheet, the entry sheet "Assets sold" (carrying this year's assets already in
// the register, each with its Ref) and a hidden Lists sheet behind the
// drop-downs. An import reads the entry sheet by its column heads (columns may
// be moved), checks every row and returns the assets to add or update with a
// list of problems by row and column; a row with an error is left out, never
// half imported. A row with a Ref updates that asset of the register (the
// fields the sheet does not carry, such as the Rule 43 use history, are kept);
// a row without one is a new asset.
//
// SGST is the CGST figure (firm decision, 3 Oct 2026): the template works it
// by formula and the import ignores it, warning when a typed SGST differs.
//
// Pure apart from ExcelJS, which is loaded on demand; runs in Node too
// (scripts/verify-capital-goods-excel.mjs).

import type { Workbook, Worksheet } from 'exceljs';
import {
  DISPOSAL_LABEL,
  fyOfDate,
  ITC_ROUTE_LABEL,
  newCgAsset,
  SHORTFALL_ROUTE_LABEL,
  type CapitalGoodsAsset,
} from './capitalGoods.ts';
import type { Tax } from './types';

type ExcelJSModule = typeof import('exceljs');
async function loadExcelJS(): Promise<ExcelJSModule> {
  const mod = await import('exceljs');
  return ((mod as unknown as { default?: ExcelJSModule }).default ?? mod) as ExcelJSModule;
}

export const CG_SHEET = 'Assets sold';
const LISTS_SHEET = 'Lists';
const HELP_SHEET = 'Instructions';
export const CG_WP_REF = 'AR-CG-01';

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

type Kind = 'ref' | 'text' | 'date' | 'money' | 'rate' | 'choice' | 'yesno' | 'sgst';

interface Choice { value: string; label: string; aliases?: string[] }

export interface CgColumn {
  key: string;
  header: string;
  group: string;
  kind: Kind;
  width: number;
  required?: boolean;
  choices?: Choice[];
  help: string;
}

const choices = (labels: Record<string, string>, aliases: Record<string, string[]> = {}): Choice[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label, aliases: aliases[value] }));

const BUYER: Choice[] = [
  { value: 'b2b', label: 'Registered (4B)', aliases: ['registered', 'b2b', '4b'] },
  { value: 'b2c', label: 'Unregistered (4A)', aliases: ['unregistered', 'b2c', '4a'] },
];
const SUPPLY: Choice[] = [
  { value: 'intra', label: 'Intra-State', aliases: ['intra', 'intrastate', 'local', 'cgst+sgst'] },
  { value: 'inter', label: 'Inter-State', aliases: ['inter', 'interstate', 'igst'] },
];

const P = 'Purchase (ITC taken)';
const S = 'Sale';
const O = 'Output tax charged (blank = from the rate)';
const H = 'How the year dealt with it';

export const CG_COLUMNS: CgColumn[] = [
  { key: 'ref', header: 'Ref', group: '', kind: 'ref', width: 10, help: 'Filled in by GST Keeper for an asset already in the register. Leave blank for a new asset; do not change it.' },
  { key: 'description', header: 'Asset', group: '', kind: 'text', width: 30, required: true, help: 'Name of the asset (e.g. "CNC machine, model X").' },
  { key: 'hsn', header: 'HSN', group: '', kind: 'text', width: 10, help: 'HSN / SAC of the asset.' },
  { key: 'supplierGstin', header: 'Supplier GSTIN', group: P, kind: 'text', width: 18, help: 'GSTIN of the supplier the asset was bought from (optional).' },
  { key: 'invoiceNo', header: 'Purchase invoice no.', group: P, kind: 'text', width: 16, help: 'Purchase invoice on which ITC was taken.' },
  { key: 'invoiceDate', header: 'Purchase invoice date', group: P, kind: 'date', width: 13, help: 'dd-mm-yyyy. The quarters (5 points each) run from this date. Needed when ITC was taken.' },
  { key: 'itcRoute', header: 'ITC', group: P, kind: 'choice', width: 20, choices: choices(ITC_ROUTE_LABEL, { normal: ['normal', 'yes', 'taken'], tran1: ['tran1', 'tran-1'], not_taken: ['not taken', 'blocked', 'no'] }), help: 'ITC taken, TRAN-1 credit, or ITC not taken / blocked (then tax on value only).' },
  { key: 'itc.i', header: 'ITC IGST', group: P, kind: 'money', width: 13, help: 'ITC taken on the asset, IGST.' },
  { key: 'itc.c', header: 'ITC CGST', group: P, kind: 'money', width: 13, help: 'ITC taken, CGST.' },
  { key: 'itc.s', header: 'ITC SGST', group: P, kind: 'sgst', width: 13, help: 'Worked as the CGST figure (locked).' },
  { key: 'itc.x', header: 'ITC Cess', group: P, kind: 'money', width: 11, help: 'ITC taken, Cess.' },
  { key: 'disposalType', header: 'Disposal', group: S, kind: 'choice', width: 22, required: true, choices: choices(DISPOSAL_LABEL, { sale: ['sale', 'sold'], transfer: ['transfer', 'stock transfer'], scrap: ['scrap'], written_off: ['written off', 'lost', 'destroyed'] }), help: 'Sale, Transfer (distinct person), Sold as scrap, or Written off / lost.' },
  { key: 'disposalDate', header: 'Date of sale', group: S, kind: 'date', width: 13, help: 'dd-mm-yyyy. An asset sold in another year shows in that year’s working.' },
  { key: 'disposalInvoiceNo', header: 'Sale invoice no.', group: S, kind: 'text', width: 16, help: 'The invoice on which the asset was sold.' },
  { key: 'buyerType', header: 'Buyer', group: S, kind: 'choice', width: 18, choices: BUYER, help: 'Registered (Table 4B) or Unregistered (Table 4A). Blank = Registered.' },
  { key: 'supplyType', header: 'Supply', group: S, kind: 'choice', width: 13, choices: SUPPLY, help: 'Intra-State (CGST + SGST) or Inter-State (IGST). Blank = Intra-State.' },
  { key: 'rate', header: 'Rate %', group: S, kind: 'rate', width: 8, help: 'GST rate on the sale, e.g. 18.' },
  { key: 'disposalValue', header: 'Transaction value', group: S, kind: 'money', width: 15, help: 'Value of the sale (open market value for a related party).' },
  { key: 'scrapProviso', header: 'Scrap proviso', group: S, kind: 'yesno', width: 9, help: 'Yes for refractory bricks, moulds and dies, jigs and fixtures supplied as scrap (tax on value only).' },
  { key: 'relatedParty', header: 'Related party', group: S, kind: 'yesno', width: 9, help: 'Yes for a related or distinct person (Rule 28: open market value).' },
  { key: 'out.i', header: 'Output IGST', group: O, kind: 'money', width: 13, help: 'Tax charged on the sale invoice. Leave all output columns blank to work it from the rate.' },
  { key: 'out.c', header: 'Output CGST', group: O, kind: 'money', width: 13, help: 'Tax charged, CGST.' },
  { key: 'out.s', header: 'Output SGST', group: O, kind: 'sgst', width: 13, help: 'Worked as the CGST figure (locked).' },
  { key: 'out.x', header: 'Output Cess', group: O, kind: 'money', width: 11, help: 'Tax charged, Cess.' },
  { key: 'inSalesLedger', header: 'In Sales ledgers', group: H, kind: 'yesno', width: 10, help: 'Yes when the sale is already in a Sales (PL-OUTPUT Part A) ledger, so it is not added to Table 4 again.' },
  { key: 'shortfallRoute', header: 'Shortfall', group: H, kind: 'choice', width: 30, choices: choices(SHORTFALL_ROUTE_LABEL, { reversed_4b2: ['4b2', '4(b)(2)', 'reversed'], drc03: ['drc03', 'drc-03'], output_tax: ['output tax'], not_done: ['not done', 'pending'] }), help: 'How the shortfall was dealt with. Blank = Not yet done.' },
  { key: 'postedInBooks', header: 'In ITC ledger', group: H, kind: 'yesno', width: 9, help: 'Yes when the shortfall is posted to the books’ ITC ledger.' },
  { key: 'note', header: 'Note', group: '', kind: 'text', width: 28, help: 'Any remark (optional).' },
];

const colIndex = (key: string): number => CG_COLUMNS.findIndex((c) => c.key === key);

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const fmtDate = (v: string | null): string => (v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '');

/** The value of an asset's field as the template shows it. */
function cellValue(a: CapitalGoodsAsset, c: CgColumn): string | number | null {
  const get = (t: Tax | null, h: string): number | null => (t ? (t as unknown as Record<string, number>)[h] : null);
  switch (c.key) {
    case 'ref': return a.id;
    case 'invoiceDate': return fmtDate(a.invoiceDate);
    case 'disposalDate': return fmtDate(a.disposalDate);
    case 'rate': return a.rate;
    case 'disposalValue': return a.disposalValue;
    case 'itc.i': case 'itc.c': case 'itc.x': return get(a.itc, c.key.slice(4));
    case 'out.i': case 'out.c': case 'out.x': return get(a.outTax, c.key.slice(4));
  }
  if (c.kind === 'yesno') return (a as unknown as Record<string, boolean>)[c.key] ? 'Yes' : 'No';
  if (c.kind === 'choice') {
    const v = (a as unknown as Record<string, string | null>)[c.key];
    return c.choices!.find((o) => o.value === v)?.label ?? '';
  }
  return String((a as unknown as Record<string, unknown>)[c.key] ?? '');
}

/** ExcelJS cell values: rich text, formulas, hyperlinks → their plain value. */
export const plain = (v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as Array<{ text: string }>).map((r) => r.text).join('');
    if ('result' in o) return plain(o.result);
    if ('formula' in o || 'sharedFormula' in o) return null;
    if ('text' in o) return plain(o.text);
    if ('error' in o) return null;
  }
  return v;
};

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const norm = (s: string): string => s.toLowerCase().replace(/[\s._/()-]+/g, ' ').trim();

/** A date cell: an Excel date, or text dd-mm-yyyy / dd/mm/yyyy / yyyy-mm-dd. null = blank; undefined = not a date. */
export function readDate(v: unknown): string | null | undefined {
  if (isBlank(v)) return null;
  const iso = (y: number, mo: number, d: number): string | undefined => {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return undefined;
    if (y < 1990 || y > 2100) return undefined;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  // ExcelJS reads a date cell as a JS Date at UTC midnight of the day typed.
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : iso(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  if (typeof v === 'number') {
    // An Excel serial (a date cell formatted as a number).
    if (v < 20000 || v > 80000) return undefined;
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = /^(\d{1,2})[-/ ]([a-z]{3})[a-z]*[-/ ,]+(\d{2}|\d{4})$/i.exec(s);
  if (m && MON.includes(m[2].toLowerCase())) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], MON.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return undefined;
}

/** An amount: a number, or text with commas / ₹ / brackets. null = blank; undefined = not a number. */
export function readAmount(v: unknown): number | null | undefined {
  if (isBlank(v)) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : undefined;
  let s = String(v).trim().replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s === '-' || s === '–') return 0;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return undefined;
  const n = Number(s) * (neg ? -1 : 1);
  return Math.round(n * 100) / 100;
}

const readChoice = (v: unknown, list: Choice[]): string | null | undefined => {
  if (isBlank(v)) return null;
  const s = norm(String(v));
  const hit = list.find((o) => norm(o.value) === s || norm(o.label) === s || (o.aliases ?? []).some((a) => norm(a) === s));
  return hit ? hit.value : undefined;
};

const readYesNo = (v: unknown): boolean | null | undefined => {
  if (isBlank(v)) return null;
  if (typeof v === 'boolean') return v;
  const s = norm(String(v));
  if (['yes', 'y', 'true', '1'].includes(s)) return true;
  if (['no', 'n', 'false', '0'].includes(s)) return false;
  return undefined;
};

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface CgImportIssue {
  /** The Excel row number (as the person sees it). */
  row: number;
  column: string;
  message: string;
  level: 'error' | 'warning';
}

export interface CgImportRow {
  row: number;
  asset: CapitalGoodsAsset;
  /** true = updates an asset already in the register. */
  update: boolean;
}

export interface CgImportResult {
  rows: CgImportRow[];
  issues: CgImportIssue[];
  /** Rows refused (each has at least one error). */
  refused: number;
  /** A problem with the file itself (no entry sheet, no header row); nothing is imported. */
  fatal: string | null;
}

export interface CgImportOptions {
  /** The client's whole register, to match Refs. */
  existing: CapitalGoodsAsset[];
  /** The working's financial year ("2025-26"), to warn of sales in another year. */
  financialYear: string;
  /** New ids (tests pass a counter). */
  newId?: () => string;
}

/**
 * Read the entry sheet as a grid of plain cell values (row 0 = Excel row 1)
 * into assets. Columns are found by their heads, anywhere in the first 20 rows.
 */
export function parseCgGrid(grid: unknown[][], opts: CgImportOptions): CgImportResult {
  const issues: CgImportIssue[] = [];
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const byId = new Map(opts.existing.map((a) => [a.id, a]));

  // The header row: the one that names the most columns.
  const heads = new Map(CG_COLUMNS.map((c) => [norm(c.header), c]));
  heads.set('asset description', CG_COLUMNS[colIndex('description')]);
  heads.set('description', CG_COLUMNS[colIndex('description')]);
  let headRow = -1;
  let best = 0;
  for (let r = 0; r < Math.min(grid.length, 20); r++) {
    const hits = (grid[r] ?? []).filter((v) => typeof plain(v) === 'string' && heads.has(norm(String(plain(v))))).length;
    if (hits > best) { best = hits; headRow = r; }
  }
  const fatal = (msg: string): CgImportResult => ({ rows: [], issues, refused: 0, fatal: msg });
  if (headRow < 0 || best < 3) return fatal(`No header row found. Use the template from “Download template” and keep its column heads (Asset, Disposal, Date of sale …).`);
  const at = new Map<string, number>();
  (grid[headRow] ?? []).forEach((v, i) => {
    const c = typeof plain(v) === 'string' ? heads.get(norm(String(plain(v)))) : undefined;
    if (c && !at.has(c.key)) at.set(c.key, i);
  });
  for (const c of CG_COLUMNS.filter((x) => x.required)) {
    if (!at.has(c.key)) return fatal(`The column “${c.header}” is missing from the sheet.`);
  }

  const rows: CgImportRow[] = [];
  const seenRefs = new Map<string, number>();
  let refused = 0;
  for (let r = headRow + 1; r < grid.length; r++) {
    const line = grid[r] ?? [];
    const raw = (key: string): unknown => (at.has(key) ? plain(line[at.get(key)!]) : null);
    const data = CG_COLUMNS.filter((c) => c.kind !== 'sgst' && c.kind !== 'ref');
    if (data.every((c) => isBlank(raw(c.key)))) continue; // an empty row (or one with only a Ref)
    const excelRow = r + 1;
    const rowIssues: CgImportIssue[] = [];
    const err = (c: CgColumn, message: string) => rowIssues.push({ row: excelRow, column: c.header, message, level: 'error' });
    const warn = (c: CgColumn, message: string) => rowIssues.push({ row: excelRow, column: c.header, message, level: 'warning' });
    const col = (key: string) => CG_COLUMNS[colIndex(key)];

    // Ref: an asset of the register, else a new one.
    const refRaw = raw('ref');
    let base: CapitalGoodsAsset | undefined;
    if (!isBlank(refRaw)) {
      const ref = String(refRaw).trim();
      if (seenRefs.has(ref)) err(col('ref'), `Same Ref as row ${seenRefs.get(ref)}: each asset once.`);
      else seenRefs.set(ref, excelRow);
      base = byId.get(ref);
      if (!base) warn(col('ref'), 'Not an asset of this client’s register: imported as a new asset.');
    }
    const a: CapitalGoodsAsset = base ? { ...base } : newCgAsset(newId());
    const rec = a as unknown as Record<string, unknown>;

    for (const c of data) {
      const v = raw(c.key);
      if (c.kind === 'text') {
        const s = isBlank(v) ? '' : String(v instanceof Date ? fmtDate(readDate(v) ?? null) : v).trim();
        if (c.required && !s) { err(c, 'Required.'); continue; }
        if (at.has(c.key) || !base) rec[c.key] = c.key === 'supplierGstin' ? s.toUpperCase() : s;
      } else if (c.kind === 'date') {
        const d = readDate(v);
        if (d === undefined) err(c, `“${String(v)}” is not a date (dd-mm-yyyy).`);
        else if (at.has(c.key) || !base) rec[c.key] = d;
      } else if (c.kind === 'choice') {
        const ch = readChoice(v, c.choices!);
        if (ch === undefined) err(c, `“${String(v)}” is not one of: ${c.choices!.map((o) => o.label).join(', ')}.`);
        else if (ch === null) { if (c.required) err(c, 'Required.'); }
        else rec[c.key] = ch;
      } else if (c.kind === 'yesno') {
        const b = readYesNo(v);
        if (b === undefined) err(c, `“${String(v)}” should be Yes or No.`);
        else if (b !== null) rec[c.key] = b;
        else if (at.has(c.key)) rec[c.key] = false;
      } else if (c.kind === 'rate') {
        const n = readAmount(typeof v === 'string' ? v.replace('%', '') : v);
        if (n === undefined) err(c, `“${String(v)}” is not a rate.`);
        else if (n !== null && (n < 0 || n > 100)) err(c, 'A rate is between 0 and 100 (18 for 18%).');
        else {
          // A rate typed as a fraction in a percent cell (0.18) is 18%.
          const rate = n !== null && n > 0 && n < 1 ? Math.round(n * 10000) / 100 : n;
          if (rate !== null && ![0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 12, 18, 28, 40].includes(rate)) warn(c, `${rate}% is not a usual GST rate: check it.`);
          if (at.has(c.key) || !base) a.rate = rate;
        }
      } else if (c.kind === 'money') {
        const n = readAmount(v);
        if (n === undefined) err(c, `“${String(v)}” is not an amount.`);
        else if (n !== null && n < 0) err(c, 'Cannot be negative.');
      }
    }

    // Amounts per head (SGST follows CGST).
    const amt = (key: string): number | null => { const n = readAmount(raw(key)); return n === undefined || (n !== null && n < 0) ? null : n; };
    const sgstCheck = (prefix: 'itc' | 'out') => {
      const s = readAmount(raw(`${prefix}.s`));
      const cg = amt(`${prefix}.c`) ?? 0;
      if (typeof s === 'number' && Math.abs(s - cg) > 0.005) warn(col(`${prefix}.s`), `SGST ${s} differs from CGST ${cg}: SGST is taken as the CGST figure.`);
    };
    if (['itc.i', 'itc.c', 'itc.x'].some((k) => at.has(k)) || !base) {
      a.itc = { i: amt('itc.i') ?? 0, c: amt('itc.c') ?? 0, s: amt('itc.c') ?? 0, x: amt('itc.x') ?? 0 };
    }
    sgstCheck('itc');
    if (['out.i', 'out.c', 'out.x'].some((k) => at.has(k)) || !base) {
      const outs = ['out.i', 'out.c', 'out.x'].map(amt);
      a.outTax = outs.every((n) => n === null) ? null : { i: outs[0] ?? 0, c: outs[1] ?? 0, s: outs[1] ?? 0, x: outs[2] ?? 0 };
    }
    sgstCheck('out');
    if (at.has('disposalValue') || !base) a.disposalValue = amt('disposalValue') ?? 0;

    // Checks across columns.
    if (a.supplierGstin && !GSTIN_RE.test(a.supplierGstin)) warn(col('supplierGstin'), `“${a.supplierGstin}” is not a valid GSTIN format.`);
    if (a.itcRoute !== 'not_taken' && !a.invoiceDate) err(col('invoiceDate'), 'Needed when ITC was taken (the quarters run from it).');
    if (a.itcRoute !== 'not_taken' && a.itc.i + a.itc.c + a.itc.x <= 0) warn(col('itc.i'), 'ITC taken is nil: put the ITC, or choose “ITC not taken / blocked”.');
    if (a.invoiceDate && a.disposalDate && a.disposalDate < a.invoiceDate) err(col('disposalDate'), 'Before the purchase invoice date.');
    if (!a.disposalDate) warn(col('disposalDate'), 'No date of sale: the asset stays out of every year’s figures until it is typed.');
    else {
      const fy = fyOfDate(a.disposalDate);
      if (fy && fy !== opts.financialYear) warn(col('disposalDate'), `Sold in FY ${fy}: it goes to that year’s working, not ${opts.financialYear}.`);
    }
    if (a.disposalType !== 'written_off' && a.disposalValue <= 0) warn(col('disposalValue'), 'Transaction value is nil.');
    if (a.disposalType !== 'written_off' && a.rate === null && !a.outTax) warn(col('rate'), 'No rate and no output tax: tax on value is taken as nil.');
    if (a.outTax && a.supplyType === 'intra' && a.outTax.i > 0) warn(col('out.i'), 'IGST on an Intra-State supply: check the Supply column.');
    if (a.outTax && a.supplyType === 'inter' && a.outTax.c > 0) warn(col('out.c'), 'CGST on an Inter-State supply: check the Supply column.');

    issues.push(...rowIssues);
    if (rowIssues.some((i) => i.level === 'error')) { refused++; continue; }
    rows.push({ row: excelRow, asset: a, update: !!base });
  }
  return { rows, issues, refused, fatal: null };
}

/** Read an uploaded workbook (the template filled in, or any sheet with its column heads). */
export async function parseCgWorkbook(buffer: ArrayBuffer, opts: CgImportOptions): Promise<CgImportResult> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    return { rows: [], issues: [], refused: 0, fatal: 'The file could not be read as an Excel workbook (.xlsx). Save it as .xlsx and try again.' };
  }
  const ws = wb.getWorksheet(CG_SHEET) ?? wb.worksheets.find((w) => w.state === 'visible' && w.name !== HELP_SHEET && w.name !== LISTS_SHEET);
  if (!ws) return { rows: [], issues: [], refused: 0, fatal: `No sheet “${CG_SHEET}” in the file.` };
  const grid: unknown[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals = row.values as unknown[]; // 1-based
    grid[n - 1] = vals.slice(1);
  });
  for (let i = 0; i < grid.length; i++) grid[i] = grid[i] ?? [];
  return parseCgGrid(grid, opts);
}

/** The register after an import: updated assets replaced in place, new ones added at the end. */
export function mergeCgImport(existing: CapitalGoodsAsset[], rows: CgImportRow[]): CapitalGoodsAsset[] {
  const upd = new Map(rows.filter((r) => r.update).map((r) => [r.asset.id, r.asset]));
  return [...existing.map((a) => upd.get(a.id) ?? a), ...rows.filter((r) => !r.update).map((r) => r.asset)];
}

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

const ARIAL = 'Arial';
const NAVY = 'FF1F3864';
const BAND = 'FFD9E1F2';
const GRID_C = 'FFBFBFBF';
const GREY = 'FF595959';
const INPUT = 'FFFFFFFF';
const LOCKED = 'FFF2F2F2';
const TYPED = 'FF0000FF';
const NUM_FMT = '#,##0.00_);(#,##0.00);"–"_)';

const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
const thin = { style: 'thin' as const, color: { argb: GRID_C } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const font = (f: Record<string, unknown> = {}) => ({ name: ARIAL, size: 9, ...f });

export interface CgTemplateOptions {
  firmName: string;
  clientName: string;
  gstin: string;
  financialYear: string;
  preparedBy: string;
  /** This year's assets, written in so they can be completed and imported back. */
  assets: CapitalGoodsAsset[];
  /** Blank rows offered for new assets (default 50). */
  blankRows?: number;
  now?: Date;
}

const FIRST_COL = 2; // column B; A is a narrow margin, as on the working papers
const HEAD_ROWS = 7;

function headerBlock(ws: Worksheet, o: CgTemplateOptions, title: string, lastCol: number): void {
  ws.getColumn(1).width = 2;
  const put = (r: number, text: string, f: Record<string, unknown>) => {
    const cell = ws.getCell(r, FIRST_COL);
    cell.value = text;
    cell.font = font(f);
  };
  put(1, o.firmName, { bold: true, size: 11, color: { argb: NAVY } });
  put(2, `${o.clientName}  ·  GSTIN ${o.gstin}`, { bold: true });
  put(3, title, { bold: true, size: 10 });
  put(4, `Financial year ${o.financialYear}  ·  GSTR-9 Sales › Capital goods sold, s.18(6) CGST Act, Rule 40(2), Rule 44(6)`, { color: { argb: GREY } });
  const when = (o.now ?? new Date()).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  put(5, `W/P ref ${CG_WP_REF}  ·  Template issued ${when} by ${o.preparedBy}`, { color: { argb: GREY } });
  for (let c = FIRST_COL; c <= lastCol; c++) ws.getCell(6, c).border = { bottom: { style: 'medium', color: { argb: NAVY } } };
}

function printSetup(ws: Worksheet, o: CgTemplateOptions, title: string): void {
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } };
  const amp = (s: string) => s.replace(/&/g, '&&');
  ws.headerFooter = {
    oddHeader: `&L&"Arial,Bold"&8${amp(o.firmName)}&R&"Arial"&8${amp(o.clientName)} · ${amp(title)}`,
    oddFooter: `&L&"Arial"&8W/P ref ${CG_WP_REF} · FY ${o.financialYear}&R&"Arial"&8Page &P of &N`,
  };
  ws.views = [{ showGridLines: false }];
}

/** The template workbook (also used as the export of this year's assets). */
export async function buildCgTemplate(o: CgTemplateOptions): Promise<Workbook> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = o.firmName;
  wb.created = o.now ?? new Date();
  const title = 'Capital goods sold: import template';

  // --- Instructions -------------------------------------------------------
  const help = wb.addWorksheet(HELP_SHEET, { properties: { tabColor: { argb: NAVY } } });
  headerBlock(help, o, title, 4);
  help.getColumn(2).width = 24;
  help.getColumn(3).width = 30;
  help.getColumn(4).width = 90;
  const steps = [
    `1. Fill in the sheet “${CG_SHEET}”, one asset a row. White cells are for you; grey cells are worked (SGST is the CGST figure).`,
    '2. Assets already in the register are written in with their Ref: complete or correct them, and leave the Ref as it is.',
    '3. Add new assets in the blank rows, Ref left blank. Dates as dd-mm-yyyy; choose from the drop-downs.',
    '4. In GST Keeper, Annual Return › Sales › Capital goods sold › Import from Excel, choose this file. Every row is checked first: you see what will be added, updated or refused, row by row, before anything is saved.',
    '5. A row with an error is not imported; fix it in the file and import again (rows already imported are matched by their Ref).',
  ];
  let r = HEAD_ROWS + 1;
  help.getCell(r, 2).value = 'How to use this template';
  help.getCell(r, 2).font = font({ bold: true, size: 10, color: { argb: NAVY } });
  r++;
  for (const s of steps) {
    help.mergeCells(r, 2, r, 4);
    const c = help.getCell(r, 2);
    c.value = s;
    c.font = font();
    c.alignment = { wrapText: true, vertical: 'top' };
    help.getRow(r).height = s.length > 150 ? 26 : 13;
    r++;
  }
  r++;
  ['Column', 'Section', 'What to enter'].forEach((h, i) => {
    const c = help.getCell(r, 2 + i);
    c.value = h;
    c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
    c.fill = solid(NAVY);
    c.border = BORDER;
  });
  r++;
  for (const col of CG_COLUMNS) {
    const vals = [col.header + (col.required ? ' *' : ''), col.group || '—', col.help + (col.choices ? ` Choices: ${col.choices.map((x) => x.label).join(' / ')}.` : '')];
    vals.forEach((v, i) => {
      const c = help.getCell(r, 2 + i);
      c.value = v;
      c.font = font(i === 0 ? { bold: true } : {});
      c.border = BORDER;
      c.alignment = { wrapText: true, vertical: 'top' };
    });
    help.getRow(r).height = vals[2].length > 100 ? 24 : 13;
    r++;
  }
  r++;
  help.mergeCells(r, 2, r, 4);
  help.getCell(r, 2).value = '* Required. The computation (quarters, ITC as reduced, tax on value, payable and shortfall) is worked by GST Keeper after the import and shown in the grid and in Annexure-5; it is not typed here.';
  help.getCell(r, 2).font = font({ italic: true, color: { argb: GREY } });
  help.getCell(r, 2).alignment = { wrapText: true };
  help.getRow(r).height = 26;
  printSetup(help, o, title);

  // --- Lists (hidden, behind the drop-downs) -------------------------------
  const lists = wb.addWorksheet(LISTS_SHEET, { state: 'veryHidden' });
  const listRef = new Map<string, string>();
  let lc = 1;
  const addList = (key: string, labels: string[]) => {
    labels.forEach((l, i) => { lists.getCell(i + 1, lc).value = l; });
    const L = lists.getColumn(lc).letter;
    listRef.set(key, `${LISTS_SHEET}!$${L}$1:$${L}$${labels.length}`);
    lc++;
  };
  for (const c of CG_COLUMNS.filter((x) => x.kind === 'choice')) addList(c.key, c.choices!.map((x) => x.label));
  addList('yesno', ['Yes', 'No']);

  // --- Entry sheet --------------------------------------------------------
  const ws = wb.addWorksheet(CG_SHEET, { properties: { tabColor: { argb: 'FF00612E' } } });
  const lastCol = FIRST_COL + CG_COLUMNS.length - 1;
  headerBlock(ws, o, title, lastCol);
  CG_COLUMNS.forEach((c, i) => { ws.getColumn(FIRST_COL + i).width = c.width; });

  // Group band, then the heads.
  const bandRow = HEAD_ROWS;
  const headRow = HEAD_ROWS + 1;
  let i = 0;
  while (i < CG_COLUMNS.length) {
    let j = i;
    while (j + 1 < CG_COLUMNS.length && CG_COLUMNS[j + 1].group === CG_COLUMNS[i].group) j++;
    if (CG_COLUMNS[i].group) {
      if (j > i) ws.mergeCells(bandRow, FIRST_COL + i, bandRow, FIRST_COL + j);
      const c = ws.getCell(bandRow, FIRST_COL + i);
      c.value = CG_COLUMNS[i].group;
      c.font = font({ bold: true, color: { argb: NAVY } });
      c.fill = solid(BAND);
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      for (let k = i; k <= j; k++) ws.getCell(bandRow, FIRST_COL + k).border = BORDER;
    }
    i = j + 1;
  }
  CG_COLUMNS.forEach((c, k) => {
    const cell = ws.getCell(headRow, FIRST_COL + k);
    cell.value = c.header;
    cell.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
    cell.fill = solid(NAVY);
    cell.border = BORDER;
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: c.kind === 'money' || c.kind === 'sgst' || c.kind === 'rate' ? 'right' : 'left' };
    cell.note = { texts: [{ text: c.help }] } as never;
  });
  ws.getRow(headRow).height = 26;

  const blank = o.blankRows ?? 50;
  const total = o.assets.length + blank;
  const letter = (key: string) => ws.getColumn(FIRST_COL + colIndex(key)).letter;
  for (let n = 0; n < total; n++) {
    const rr = headRow + 1 + n;
    const a = o.assets[n];
    CG_COLUMNS.forEach((c, k) => {
      const cell = ws.getCell(rr, FIRST_COL + k);
      cell.border = BORDER;
      cell.font = font({ color: { argb: c.kind === 'ref' ? GREY : TYPED } });
      if (c.kind === 'sgst') {
        const src = `${letter(c.key.replace('.s', '.c'))}${rr}`;
        cell.value = { formula: `IF(${src}="","",${src})` } as never;
        cell.fill = solid(LOCKED);
        cell.font = font({ color: { argb: GREY } });
        cell.numFmt = NUM_FMT;
        return;
      }
      if (c.kind === 'ref') cell.fill = solid(LOCKED);
      else cell.fill = solid(INPUT);
      if (c.kind === 'money') cell.numFmt = NUM_FMT;
      if (c.kind === 'rate') cell.numFmt = '0.##';
      if (c.kind === 'date' || c.kind === 'text' || c.kind === 'ref') cell.numFmt = '@';
      if (a) {
        const v = cellValue(a, c);
        if (v !== null && v !== '') cell.value = v;
      }
      if (c.kind === 'choice' || c.kind === 'yesno') {
        cell.dataValidation = {
          type: 'list', allowBlank: true, formulae: [listRef.get(c.kind === 'yesno' ? 'yesno' : c.key)!],
          showErrorMessage: true, errorStyle: 'warning', errorTitle: c.header, error: 'Choose from the list.',
        };
      } else if (c.kind === 'money') {
        cell.dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], showErrorMessage: true, errorStyle: 'stop', errorTitle: c.header, error: 'An amount of 0 or more.' };
      } else if (c.kind === 'rate') {
        cell.dataValidation = { type: 'decimal', operator: 'between', allowBlank: true, formulae: [0, 100], showErrorMessage: true, errorStyle: 'stop', errorTitle: c.header, error: 'A rate between 0 and 100 (18 for 18%).' };
      } else if (c.kind === 'date') {
        cell.dataValidation = { type: 'textLength', operator: 'between', allowBlank: true, formulae: [8, 10], showInputMessage: true, promptTitle: c.header, prompt: 'dd-mm-yyyy' };
      }
    });
  }
  ws.views = [{ state: 'frozen', xSplit: FIRST_COL + 1, ySplit: headRow, showGridLines: false }];
  ws.autoFilter = { from: { row: headRow, column: FIRST_COL }, to: { row: headRow, column: lastCol } };
  printSetup(ws, o, title);
  ws.pageSetup.printTitlesRow = `${bandRow}:${headRow}`;
  ws.getColumn(FIRST_COL + colIndex('ref')).hidden = false;

  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 2, visibility: 'visible' }];
  return wb;
}

export const cgTemplateFileName = (clientName: string, fy: string): string =>
  `Capital goods sold - ${clientName.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60)} - FY ${fy}.xlsx`;

export async function cgTemplateBuffer(o: CgTemplateOptions): Promise<ArrayBuffer> {
  const wb = await buildCgTemplate(o);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

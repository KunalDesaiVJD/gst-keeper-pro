// GSTR-9 Tables 17 / 18 (HSN-wise summary of outward / inward supplies): the
// Excel template staff export, fill in and import back (Kunal, 8 Dec 2026).
//
// The template is a working paper in the house style (Arial 9, navy heads, the
// identification block, hairline borders, print setup), like the Capital goods
// sold template (capitalGoodsExcel.ts): an Instructions sheet and the entry
// sheet "HSN summary", prefilled with the rows the table holds now, its columns
// in the on-screen order (HSN, Description, UQC, Total quantity, Taxable value,
// Rate %, Concessional, IGST, CGST, SGST, Cess), a Total row by formula and,
// for Table 17, the figure the taxable value must tie to (5N − 5F + 10 − 11,
// hsnCheck.ts).
//
// An import reads the entry sheet by its column heads (columns may be moved),
// checks every row and returns the rows with the problems by row and column;
// a row with an error is left out. The rows imported replace the table (the
// template carries every row the table held). SGST left blank mirrors CGST, as
// on the grid. The tie to 5N − 5F + 10 − 11 is not changed here: it is shown before
// the import and checked at Mark prepared, Verify and Lock as before.
//
// Pure apart from ExcelJS, which is loaded on demand; runs in Node too
// (scripts/verify-gstr9-hsn-excel.mjs).

import type { Workbook, Worksheet } from 'exceljs';
import { classifyUqc, isServiceHsn } from '../gstr1/uqc.ts';
import { plain, readAmount } from './capitalGoodsExcel.ts';
import type { HsnRow } from './types';

type ExcelJSModule = typeof import('exceljs');
async function loadExcelJS(): Promise<ExcelJSModule> {
  const mod = await import('exceljs');
  return ((mod as unknown as { default?: ExcelJSModule }).default ?? mod) as ExcelJSModule;
}

export type HsnTable = 't17' | 't18';

export const HSN_SHEET = 'HSN summary';
const HELP_SHEET = 'Instructions';
const LISTS_SHEET = 'Lists';
export const HSN_WP_REF: Record<HsnTable, string> = { t17: 'AR-9-17', t18: 'AR-9-18' };
const TABLE_TITLE: Record<HsnTable, string> = {
  t17: 'Table 17 · HSN wise summary of outward supplies',
  t18: 'Table 18 · HSN wise summary of inward supplies',
};

/** 4, 6 or 8 digits, as the grid checks. */
export const HSN_CODE_RE = /^\d{4}(\d{2}){0,2}$/;
const USUAL_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

type Kind = 'hsn' | 'text' | 'uqc' | 'money' | 'rate' | 'yesno' | 'sgst';

export interface HsnColumn {
  key: keyof Omit<HsnRow, 'id'>;
  header: string;
  kind: Kind;
  width: number;
  required?: boolean;
  /** Other heads read as this column (the paste order's names, the portal's). */
  aliases?: string[];
  help: string;
}

/** On-screen order (PartVI.tsx HsnGrid). */
export const HSN_COLUMNS: HsnColumn[] = [
  { key: 'hsn', header: 'HSN', kind: 'hsn', width: 12, required: true, aliases: ['HSN / SAC', 'HSN SAC', 'HSN code', 'SAC'], help: 'HSN / SAC code, 4, 6 or 8 digits. Required on every row with a figure.' },
  { key: 'description', header: 'Description', kind: 'text', width: 34, help: 'Description of the goods or services (optional).' },
  { key: 'uqc', header: 'UQC', kind: 'uqc', width: 9, aliases: ['Unit', 'Unit of measure'], help: 'GSTN unit code, e.g. PCS, KGS, NOS, OTH. A service (SAC starting 99) is NA with quantity 0.' },
  { key: 'qty', header: 'Total quantity', kind: 'money', width: 14, aliases: ['Quantity', 'Qty'], help: 'Total quantity in the UQC.' },
  { key: 'taxable', header: 'Taxable value', kind: 'money', width: 16, aliases: ['Taxable', 'Value'], help: 'Taxable value. For Table 17 the total must equal 5N − 5F + 10 − 11.' },
  { key: 'rate', header: 'Rate %', kind: 'rate', width: 8, aliases: ['Rate', 'Rate (%)', 'Tax rate'], help: 'GST rate, e.g. 18 for 18%.' },
  { key: 'concessional', header: 'Concessional', kind: 'yesno', width: 13, aliases: ['Concessional (Y/N)', 'Concessional rate', 'Is concessional'], help: 'Yes when supplied at a concessional rate notified by the Government. Blank = No.' },
  { key: 'igst', header: 'IGST', kind: 'money', width: 14, aliases: ['Integrated tax', 'Integrated'], help: 'Integrated tax.' },
  { key: 'cgst', header: 'CGST', kind: 'money', width: 14, aliases: ['Central tax', 'Central'], help: 'Central tax.' },
  { key: 'sgst', header: 'SGST', kind: 'sgst', width: 14, aliases: ['SGST/UTGST', 'State tax', 'State/UT tax', 'State'], help: 'State / UT tax. Leave blank to take the CGST figure, as on the grid.' },
  { key: 'cess', header: 'Cess', kind: 'money', width: 12, help: 'Cess.' },
];

const colIndex = (key: string): number => HSN_COLUMNS.findIndex((c) => c.key === key);
const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const norm = (s: string): string => s.toLowerCase().replace(/[\s._/()%-]+/g, ' ').trim();
const r2 = (n: number): number => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface HsnImportIssue {
  /** The Excel row number (as the person sees it). */
  row: number;
  column: string;
  message: string;
  level: 'error' | 'warning';
}

export interface HsnImportRow {
  row: number;
  value: HsnRow;
}

export interface HsnImportResult {
  rows: HsnImportRow[];
  issues: HsnImportIssue[];
  /** Rows refused (each has at least one error). */
  refused: number;
  /** A problem with the file itself; nothing is imported. */
  fatal: string | null;
}

export interface HsnImportOptions {
  /** New ids (tests pass a counter). */
  newId?: () => string;
}

const readYesNo = (v: unknown): boolean | null | undefined => {
  if (isBlank(v)) return null;
  if (typeof v === 'boolean') return v;
  const s = norm(String(v));
  if (['yes', 'y', 'true', '1'].includes(s)) return true;
  if (['no', 'n', 'false', '0'].includes(s)) return false;
  return undefined;
};

/** Read the entry sheet as a grid of plain cell values (row 0 = Excel row 1) into HSN rows. */
export function parseHsnGrid(grid: unknown[][], opts: HsnImportOptions = {}): HsnImportResult {
  const issues: HsnImportIssue[] = [];
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const heads = new Map<string, HsnColumn>();
  for (const c of HSN_COLUMNS) for (const h of [c.header, ...(c.aliases ?? [])]) heads.set(norm(h), c);

  // The header row: the one that names the most columns, in the first 20 rows.
  let headRow = -1;
  let best = 0;
  for (let r = 0; r < Math.min(grid.length, 20); r++) {
    const hits = (grid[r] ?? []).filter((v) => typeof plain(v) === 'string' && heads.has(norm(String(plain(v))))).length;
    if (hits > best) { best = hits; headRow = r; }
  }
  const fatal = (msg: string): HsnImportResult => ({ rows: [], issues, refused: 0, fatal: msg });
  if (headRow < 0 || best < 3) return fatal('No header row found. Use the file from “Export template” and keep its column heads (HSN, Description, UQC, Taxable value …).');
  const at = new Map<string, number>();
  (grid[headRow] ?? []).forEach((v, i) => {
    const c = typeof plain(v) === 'string' ? heads.get(norm(String(plain(v)))) : undefined;
    if (c && !at.has(c.key)) at.set(c.key, i);
  });
  for (const k of ['hsn', 'taxable'] as const) {
    if (!at.has(k)) return fatal(`The column “${HSN_COLUMNS[colIndex(k)].header}” is missing from the sheet.`);
  }

  const rows: HsnImportRow[] = [];
  const seen = new Map<string, number>();
  let refused = 0;
  for (let r = headRow + 1; r < grid.length; r++) {
    const line = grid[r] ?? [];
    const raw = (key: string): unknown => (at.has(key) ? plain(line[at.get(key)!]) : null);
    if (HSN_COLUMNS.every((c) => isBlank(raw(c.key)))) continue;
    // The template's Total row ends the table (the tie lines below it are not rows).
    const first = String(raw('hsn') ?? raw('description') ?? '').trim().toLowerCase();
    if (first.startsWith('total')) break;

    const excelRow = r + 1;
    const rowIssues: HsnImportIssue[] = [];
    const col = (key: string) => HSN_COLUMNS[colIndex(key)];
    const err = (key: string, message: string) => rowIssues.push({ row: excelRow, column: col(key).header, message, level: 'error' });
    const warn = (key: string, message: string) => rowIssues.push({ row: excelRow, column: col(key).header, message, level: 'warning' });

    // HSN: text, spaces out; a number that lost its leading zero (chapters 01 to 09) gets it back.
    let hsn = '';
    const hv = raw('hsn');
    if (!isBlank(hv)) {
      hsn = String(hv).replace(/\s+/g, '').replace(/\.0+$/, '');
      if (typeof hv === 'number' && /^\d{3}$|^\d{5}$|^\d{7}$/.test(hsn)) {
        hsn = `0${hsn}`;
        warn('hsn', `Read as ${hsn}: Excel had dropped the leading 0. Keep the HSN column as text.`);
      }
    }
    if (!hsn) err('hsn', 'Required: every row with a figure needs its HSN / SAC.');
    else if (!HSN_CODE_RE.test(hsn)) err('hsn', `“${hsn}” is not an HSN / SAC: 4, 6 or 8 digits.`);

    const description = isBlank(raw('description')) ? '' : String(raw('description')).trim();

    // Amounts.
    const amounts: Record<string, number | null> = {};
    for (const k of ['qty', 'taxable', 'igst', 'cgst', 'sgst', 'cess']) {
      const v = raw(k);
      const n = readAmount(v);
      if (n === undefined) { err(k, `“${String(v)}” is not an amount.`); amounts[k] = null; continue; }
      if (n !== null && n < 0) warn(k, 'A minus figure: check it (Table 17 / 18 report the net of credit notes).');
      amounts[k] = n;
    }

    // Rate: 18 or 18% or 0.18 (a percent cell).
    let rate: number | null = null;
    const rv = raw('rate');
    if (!isBlank(rv)) {
      const n = readAmount(typeof rv === 'string' ? rv.replace('%', '') : rv);
      if (n === undefined) err('rate', `“${String(rv)}” is not a rate.`);
      else if (n !== null && (n < 0 || n > 100)) err('rate', 'A rate is between 0 and 100 (18 for 18%).');
      else if (n !== null) {
        rate = n > 0 && n < 1 && !USUAL_RATES.includes(n) ? r2(n * 100) : n;
        if (!USUAL_RATES.includes(rate)) warn('rate', `${rate}% is not a usual GST rate: check it.`);
      }
    }

    const cv = readYesNo(raw('concessional'));
    if (cv === undefined) err('concessional', `“${String(raw('concessional'))}” should be Yes or No.`);

    // UQC: GSTN's code; a service is NA.
    let uqc = '';
    const uv = raw('uqc');
    if (hsn && HSN_CODE_RE.test(hsn)) {
      const verdict = classifyUqc(isBlank(uv) ? '' : String(uv).trim(), hsn);
      if (verdict.kind === 'unknown') { uqc = verdict.raw.toUpperCase(); warn('uqc', `“${verdict.raw}” is not a GSTN unit: choose one (PCS, KGS, NOS, OTH …).`); }
      else if (verdict.kind === 'defaulted') { uqc = verdict.code; warn('uqc', isBlank(uv) ? 'No unit: taken as OTH (others).' : `“${verdict.raw}” is not a goods unit: taken as OTH (others).`); }
      else {
        uqc = verdict.code;
        if (verdict.kind === 'service' && !isBlank(uv) && !verdict.exact) warn('uqc', `A service (SAC ${hsn}) takes NA, not “${String(uv)}”.`);
      }
      if (isServiceHsn(hsn) && (amounts.qty ?? 0) !== 0) warn('qty', 'A service (SAC starting 99) is reported with quantity 0 on the portal.');
    } else if (!isBlank(uv)) {
      uqc = String(uv).trim().toUpperCase();
    }

    // SGST: blank mirrors CGST; a figure equal to CGST is kept blank so it goes on mirroring.
    const cgst = amounts.cgst ?? 0;
    let sgst: number | null = amounts.sgst ?? null;
    if (sgst !== null && Math.abs(sgst - cgst) < 0.005) sgst = null;
    else if (sgst !== null) warn('sgst', `SGST ${sgst} differs from CGST ${cgst}: kept as typed.`);

    // HSN + UQC + rate once, as on the portal.
    if (hsn) {
      const key = `${hsn}|${uqc}|${rate ?? ''}`;
      if (seen.has(key)) warn('hsn', `Same HSN, UQC and rate as row ${seen.get(key)}: the portal takes each once; merge them.`);
      else seen.set(key, excelRow);
    }

    issues.push(...rowIssues);
    if (rowIssues.some((i) => i.level === 'error')) { refused++; continue; }
    rows.push({
      row: excelRow,
      value: {
        id: newId(),
        hsn,
        description,
        uqc,
        qty: amounts.qty ?? 0,
        concessional: cv === true,
        rate,
        taxable: amounts.taxable ?? 0,
        igst: amounts.igst ?? 0,
        cgst,
        sgst,
        cess: amounts.cess ?? 0,
      },
    });
  }
  return { rows, issues, refused, fatal: null };
}

/** Read an uploaded workbook (the template filled in, or any sheet with its column heads). */
export async function parseHsnWorkbook(buffer: ArrayBuffer, opts: HsnImportOptions = {}): Promise<HsnImportResult> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    return { rows: [], issues: [], refused: 0, fatal: 'The file could not be read as an Excel workbook (.xlsx). Save it as .xlsx and try again.' };
  }
  const ws = wb.getWorksheet(HSN_SHEET) ?? wb.worksheets.find((w) => w.state === 'visible' && w.name !== HELP_SHEET && w.name !== LISTS_SHEET);
  if (!ws) return { rows: [], issues: [], refused: 0, fatal: `No sheet “${HSN_SHEET}” in the file.` };
  const grid: unknown[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    grid[n - 1] = (row.values as unknown[]).slice(1); // 1-based
  });
  for (let i = 0; i < grid.length; i++) grid[i] = grid[i] ?? [];
  return parseHsnGrid(grid, opts);
}

/** Taxable value of imported rows, for the tie shown before the import. */
export const hsnImportTaxable = (rows: HsnImportRow[]): number => r2(rows.reduce((s, r) => s + (Number(r.value.taxable) || 0), 0));

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

const ARIAL = 'Arial';
const NAVY = 'FF1F3864';
const GRID_C = 'FFBFBFBF';
const GREY = 'FF595959';
const INPUT = 'FFFFFFFF';
const LOCKED = 'FFF2F2F2';
const TOTAL_FILL = 'FFD9E1F2';
const TYPED = 'FF0000FF';
const NUM_FMT = '#,##0.00_);(#,##0.00);"–"_)';
const QTY_FMT = '#,##0.###_);(#,##0.###);"–"_)';

const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
const thin = { style: 'thin' as const, color: { argb: GRID_C } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const font = (f: Record<string, unknown> = {}) => ({ name: ARIAL, size: 9, ...f });

export interface HsnTemplateOptions {
  table: HsnTable;
  firmName: string;
  clientName: string;
  gstin: string;
  financialYear: string;
  preparedBy: string;
  /** The rows the table holds now, written in so they can be corrected and imported back. */
  rows: HsnRow[];
  /** Table 17 only: 5N − 5F + 10 − 11, the figure its taxable value must equal. */
  expectedTaxable?: number | null;
  /** Blank rows offered for new HSNs (default 50). */
  blankRows?: number;
  now?: Date;
}

const FIRST_COL = 2; // column B; A is a narrow margin, as on the working papers
const HEAD_ROWS = 7;

function headerBlock(ws: Worksheet, o: HsnTemplateOptions, title: string, lastCol: number): void {
  ws.getColumn(1).width = 2;
  const put = (r: number, text: string, f: Record<string, unknown>) => {
    const cell = ws.getCell(r, FIRST_COL);
    cell.value = text;
    cell.font = font(f);
  };
  put(1, o.firmName, { bold: true, size: 11, color: { argb: NAVY } });
  put(2, `${o.clientName}  ·  GSTIN ${o.gstin}`, { bold: true });
  put(3, title, { bold: true, size: 10 });
  put(4, `Financial year ${o.financialYear}  ·  GSTR-9 annual return, ${TABLE_TITLE[o.table]}`, { color: { argb: GREY } });
  const when = (o.now ?? new Date()).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  put(5, `W/P ref ${HSN_WP_REF[o.table]}  ·  Template issued ${when} by ${o.preparedBy}`, { color: { argb: GREY } });
  for (let c = FIRST_COL; c <= lastCol; c++) ws.getCell(6, c).border = { bottom: { style: 'medium', color: { argb: NAVY } } };
}

function printSetup(ws: Worksheet, o: HsnTemplateOptions, title: string): void {
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } };
  const amp = (s: string) => s.replace(/&/g, '&&');
  ws.headerFooter = {
    oddHeader: `&L&"Arial,Bold"&8${amp(o.firmName)}&R&"Arial"&8${amp(o.clientName)} · ${amp(title)}`,
    oddFooter: `&L&"Arial"&8W/P ref ${HSN_WP_REF[o.table]} · FY ${o.financialYear}&R&"Arial"&8Page &P of &N`,
  };
  ws.views = [{ showGridLines: false }];
}

const fmtInr = (n: number): string => `₹${r2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The template workbook, prefilled with the table's rows. */
export async function buildHsnTemplate(o: HsnTemplateOptions): Promise<Workbook> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = o.firmName;
  wb.created = o.now ?? new Date();
  const title = `GSTR-9 ${o.table === 't17' ? 'Table 17' : 'Table 18'} HSN summary: template`;

  // --- Instructions -------------------------------------------------------
  const help = wb.addWorksheet(HELP_SHEET, { properties: { tabColor: { argb: NAVY } } });
  headerBlock(help, o, title, 3);
  help.getColumn(2).width = 20;
  help.getColumn(3).width = 100;
  const steps = [
    `1. Fill in the sheet “${HSN_SHEET}”, one HSN a row, in the order the GSTR-9 tab shows. White cells are for you; the Total row is worked.`,
    '2. The rows the table holds now are already written in: correct them, delete those that do not belong, and add new HSNs in the blank rows.',
    '3. Keep the HSN column as text (a code starting 0 keeps its 0). SGST left blank takes the CGST figure.',
    `4. In GST Keeper, Annual Return › GSTR-9 › Table ${o.table === 't17' ? '17' : '18'} › Import template, choose this file. Every row is checked first; you see the rows, the problems row by row${o.table === 't17' ? ' and whether the total ties to 5N − 5F + 10 − 11' : ''} before anything is saved.`,
    '5. The rows imported replace the rows of the table. A row with an error is left out: fix it in the file and import again.',
  ];
  if (o.table === 't17') steps.push('6. Table 17’s taxable value must equal outward supplies, 5N less non-GST supplies (5F). Exempt and nil rated supplies (5D, 5E) are in that figure, so they need rows too, as in GSTR-1 Table 12: exempt interest income under SAC 997113, UQC NA, rate 0. The working cannot be marked prepared, verified or locked until it ties.');
  let r = HEAD_ROWS + 1;
  help.getCell(r, 2).value = 'How to use this template';
  help.getCell(r, 2).font = font({ bold: true, size: 10, color: { argb: NAVY } });
  r++;
  for (const s of steps) {
    help.mergeCells(r, 2, r, 3);
    const c = help.getCell(r, 2);
    c.value = s;
    c.font = font();
    c.alignment = { wrapText: true, vertical: 'top' };
    help.getRow(r).height = s.length > 140 ? 26 : 13;
    r++;
  }
  r++;
  ['Column', 'What to enter'].forEach((h, i) => {
    const c = help.getCell(r, 2 + i);
    c.value = h;
    c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
    c.fill = solid(NAVY);
    c.border = BORDER;
  });
  r++;
  for (const col of HSN_COLUMNS) {
    [col.header + (col.required ? ' *' : ''), col.help].forEach((v, i) => {
      const c = help.getCell(r, 2 + i);
      c.value = v;
      c.font = font(i === 0 ? { bold: true } : {});
      c.border = BORDER;
      c.alignment = { wrapText: true, vertical: 'top' };
    });
    r++;
  }
  printSetup(help, o, title);

  // --- Lists (hidden, behind the drop-downs) -------------------------------
  const lists = wb.addWorksheet(LISTS_SHEET, { state: 'veryHidden' });
  ['Yes', 'No'].forEach((l, i) => { lists.getCell(i + 1, 1).value = l; });

  // --- Entry sheet --------------------------------------------------------
  const ws = wb.addWorksheet(HSN_SHEET, { properties: { tabColor: { argb: 'FF00612E' } } });
  const lastCol = FIRST_COL + HSN_COLUMNS.length - 1;
  headerBlock(ws, o, title, lastCol);
  HSN_COLUMNS.forEach((c, i) => { ws.getColumn(FIRST_COL + i).width = c.width; });
  const letter = (key: string) => ws.getColumn(FIRST_COL + colIndex(key)).letter;

  const headRow = HEAD_ROWS + 1;
  HSN_COLUMNS.forEach((c, k) => {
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
  const total = o.rows.length + blank;
  const firstData = headRow + 1;
  const lastData = headRow + total;
  for (let n = 0; n < total; n++) {
    const rr = firstData + n;
    const row = o.rows[n];
    HSN_COLUMNS.forEach((c, k) => {
      const cell = ws.getCell(rr, FIRST_COL + k);
      cell.border = BORDER;
      cell.fill = solid(INPUT);
      cell.font = font({ color: { argb: TYPED } });
      if (c.kind === 'money' || c.kind === 'sgst') cell.numFmt = c.key === 'qty' ? QTY_FMT : NUM_FMT;
      if (c.kind === 'rate') cell.numFmt = '0.##';
      if (c.kind === 'hsn' || c.kind === 'text' || c.kind === 'uqc') cell.numFmt = '@';
      if (row) {
        let v: unknown = row[c.key];
        if (c.kind === 'yesno') v = row.concessional ? 'Yes' : 'No';
        if (c.kind === 'sgst') v = row.sgst; // null = mirrors CGST: left blank
        if (v !== null && v !== undefined && v !== '') cell.value = v as never;
      }
      if (c.kind === 'yesno') {
        cell.dataValidation = { type: 'list', allowBlank: true, formulae: [`${LISTS_SHEET}!$A$1:$A$2`], showErrorMessage: true, errorStyle: 'warning', errorTitle: c.header, error: 'Choose Yes or No.' };
      } else if (c.kind === 'rate') {
        cell.dataValidation = { type: 'decimal', operator: 'between', allowBlank: true, formulae: [0, 100], showErrorMessage: true, errorStyle: 'stop', errorTitle: c.header, error: 'A rate between 0 and 100 (18 for 18%).' };
      } else if (c.kind === 'hsn') {
        cell.dataValidation = { type: 'textLength', operator: 'between', allowBlank: true, formulae: [4, 8], showErrorMessage: true, errorStyle: 'warning', errorTitle: c.header, error: 'HSN / SAC: 4, 6 or 8 digits.', showInputMessage: true, promptTitle: c.header, prompt: '4, 6 or 8 digits' };
      }
    });
  }

  // Total row, worked (SGST counts CGST where SGST is blank, as the grid does).
  const tr = lastData + 1;
  HSN_COLUMNS.forEach((c, k) => {
    const cell = ws.getCell(tr, FIRST_COL + k);
    cell.fill = solid(TOTAL_FILL);
    cell.font = font({ bold: true });
    cell.border = { top: { style: 'thin', color: { argb: NAVY } }, bottom: { style: 'double', color: { argb: NAVY } }, left: thin, right: thin };
    const L = letter(c.key);
    if (c.key === 'hsn') cell.value = 'Total';
    else if (c.kind === 'sgst') {
      const C = letter('cgst');
      cell.value = { formula: `SUM(${L}${firstData}:${L}${lastData})+SUMIF(${L}${firstData}:${L}${lastData},"",${C}${firstData}:${C}${lastData})` } as never;
      cell.numFmt = NUM_FMT;
    } else if (c.kind === 'money' && c.key !== 'qty') {
      cell.value = { formula: `SUM(${L}${firstData}:${L}${lastData})` } as never;
      cell.numFmt = NUM_FMT;
    }
  });

  // Table 17: the figure it must tie to, and the difference, worked.
  if (o.table === 't17' && typeof o.expectedTaxable === 'number') {
    const T = letter('taxable');
    const labelCol = FIRST_COL + colIndex('taxable') - 1;
    const lines: Array<[string, unknown, boolean]> = [
      ['Outward supplies, 5N − 5F + 10 − 11', r2(o.expectedTaxable), false],
      ['Difference (Total less 5N − 5F + 10 − 11)', { formula: `${T}${tr}-${T}${tr + 2}` }, true],
    ];
    lines.forEach(([label, value, bold], i) => {
      const rr = tr + 2 + i;
      const l = ws.getCell(rr, labelCol);
      l.value = label;
      l.font = font({ bold, color: { argb: bold ? NAVY : GREY } });
      l.alignment = { horizontal: 'right' };
      const v = ws.getCell(rr, labelCol + 1);
      v.value = value as never;
      v.numFmt = NUM_FMT;
      v.font = font({ bold });
      v.fill = solid(LOCKED);
      v.border = BORDER;
    });
    const note = ws.getCell(tr + 5, FIRST_COL);
    note.value = `Table 17’s taxable value must equal ${fmtInr(o.expectedTaxable)} (5N − 5F + 10 − 11, as the working stands when this template was issued). GST Keeper checks it again after the import.`;
    note.font = font({ italic: true, color: { argb: GREY } });
  }

  ws.autoFilter = { from: { row: headRow, column: FIRST_COL }, to: { row: headRow, column: lastCol } };
  printSetup(ws, o, title);
  ws.views = [{ state: 'frozen', xSplit: FIRST_COL, ySplit: headRow, showGridLines: false }];
  ws.pageSetup.printTitlesRow = `${headRow}:${headRow}`;

  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 2, visibility: 'visible' }];
  return wb;
}

export const hsnTemplateFileName = (table: HsnTable, clientName: string, fy: string): string =>
  `GSTR-9 Table ${table === 't17' ? '17' : '18'} HSN - ${clientName.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60)} - FY ${fy}.xlsx`;

export async function hsnTemplateBuffer(o: HsnTemplateOptions): Promise<ArrayBuffer> {
  const wb = await buildHsnTemplate(o);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

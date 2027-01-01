// The Annual Return working papers as a renderer-agnostic model: a list of
// papers (one Excel sheet / one PDF section each), each a header block plus a
// sequence of blocks — headings, notes and tables whose rows carry a kind
// (data, band, subtotal, total). papers.ts builds it from the engine's
// figures; excel.ts and pdf.ts only lay it out. Nothing here computes tax.

import type { LastYearItem, LastYearPointer } from '../lastYear';
import type { PullLine } from '../annualPull';
import type { KeptFigure } from '../annualPullLoad';
import type { BooksLedger, BooksRead } from '../books/books';
import type { DraftRow } from '../books/draftStore';
import type { Paper } from '../papers/papers';
import type { ItcCaseView } from '../itcCase';
import type { ChangeLogEntry } from '../audit';
import type { StepKey, Workings } from '../engine';
import type { Tax } from '../types';
import type { Drc03Filing, SetOff } from '../payables';
import type { BridgeResult } from '../portalBridge';
import type { CarriedEffect } from '../remarkEffects';
import type { RcmCarried } from '../rcmPaid';
import type { BuilderChainYear } from '../builderAdvances';
import type { T15Result } from '../t15Portal';
import type { PortalFiling } from '../filedStatus';
import type { FilingException } from '../filingLock';
import type { HelpMark } from '../help';
import type { HelpItem } from '../helpCase';
import { BRAND } from '../../firmBrand';
import { displayName, stageOf } from '../signoffFlow';
import type { AnnualReturnPeriod } from '../store';
import type { AnnualReturnDocs } from '../types';

/** The firm printed on the working papers (firm_profile, src/lib/firmBrand.ts). */
export const firmName = (): string => BRAND.name;

export interface ExportMeta {
  clientName: string;
  gstin: string;
  financialYear: string;
  /** The sign-off stage in words (statusText): "Prepared by … on …", "Locked by … on …" — printed in headers and footers when given. */
  status?: string;
  /** A part-year working (client deactivated or cancelled in the year): "01/04/2025 to 14/09/2025 (inactive from 15/09/2025)". */
  period?: string;
}

/** Everything the working papers are built from — all of it as saved (ExportMenu flushes first). */
export interface WorkingPapersInput {
  docs: AnnualReturnDocs;
  workings: Workings;
  meta: ExportMeta;
  period: AnnualReturnPeriod | null;
  /** The set-off register, removed entries included. */
  setOffs: SetOff[];
  /** The client's DRC-03s synced from the portal (all years; the papers keep this FY's). */
  drc03s: Drc03Filing[];
  /** The full revision log, oldest first. */
  changeLog: ChangeLogEntry[];
  /** Print time (defaults to now) — fixed in tests. */
  printedAt?: Date;
  /**
   * Who the papers are for (default staff). For a client login the sign-off
   * notes and the allotment are left out, and so are the allotment and
   * send-back entries of the revision history (docs/GSTR9_9C_WORKINGS.md §6).
   */
  audience?: 'staff' | 'client';
  /** Sheets saved for the working — "Preparing" rather than "Not started" once there are any. */
  sheets?: number;
  /**
   * Export only the papers of these steps (0–14), with the cover and index.
   * Left out or empty, every paper is exported, as before.
   */
  steps?: StepKey[];
  /** The ITC table and remark verdicts as the ITC reco step shows them (itcCase.ts, §51); staff papers only. */
  itcCase?: ItcCaseView & { by?: string | null; at?: string | null };
  /** What the screens show from outside the working's own sheets; a part not given is said so on its paper. */
  extras?: PaperExtras;
}

/**
 * Read beside the working for the export (ExportMenu › loadPaperExtras): each part is what a screen of the workspace
 * shows. undefined = not read (the paper says so); null = read, nothing there. No part calls the AI.
 */
export interface PaperExtras {
  /** The Overview's step checklist. */
  /** Portal data › Books (Tally): the last finished read and its ledgers (§82). */
  books?: { read: BooksRead; ledgers: BooksLedger[] } | null;
  /** Portal data › Papers: the supporting papers, and what was not read of each (§83). */
  papers?: Array<Omit<Paper, 'path'>> | null;
  /** Portal data › Prepare 9/9C: the draft put into the working from Tally (§85). */
  draft?: DraftRow | null;
  /** Portal data › Last year: what last year's GSTR-9 / 9C brought in, and what to look at (§90). */
  lastYear?: { lastFy: string; g9: string; c9: string; items: LastYearItem[]; pointers: LastYearPointer[] };
  /** Portal data › the one pull: every item and period held (§88). */
  pulled?: { lines: PullLine[]; last: { at: string; by: string | null; filled: number; kept: KeptFigure[] } | null };
  steps?: Array<{ key: StepKey; label: string; tone: string; detail: string }>;
  /** Portal data › GSTR-9 vs GSTR-1 / 3B. */
  bridge?: BridgeResult | null;
  /** The previous FY's applied next-FY effects. */
  carried?: CarriedEffect[];
  /** The previous FY's RCM whose ITC waited for payment. */
  rcmCarried?: RcmCarried[];
  /** The as-filed returns held now, to say whether the figures used are the latest. */
  onRecord?: Array<{ period: string; status: string | null; arn: string | null; filedDate: string | null; updatedAt: string | null }>;
  builderChain?: BuilderChainYear[];
  t15?: T15Result;
  /** The portal's status of the filed returns. */
  filings?: { g9: PortalFiling | null; g9c: PortalFiling | null } | null;
  exception?: FilingException | null;
  interestDate?: { interestTo: string | null; setByName: string | null; setAt: string | null } | null;
  hsnRequired?: boolean;
  /** Step 14: the points as the screen lists them, and those marked "not a mistake". */
  help?: { items: HelpItem[]; aside: Array<{ item: HelpItem; mark: HelpMark }>; summary: string; by: string | null; at: string | null };
  /** What was changed after the sign-off (HSN, reasons, set-offs). */
  signedEdits?: string;
  /** ITC reco: the figures worked out from several, with their parts (figureSources.ts). */
  itcFigures?: Array<{ title: string; value: Tax; says: string; parts: Array<{ label: string; sign: 1 | -1; value: Tax }> }>;
  /** The ITC table could not be read, so C2D is not in the file. */
  itcCaseFailed?: boolean;
}

/**
 * The papers each step of the workspace reproduces (by WP ref), so one step
 * can be exported on its own. The cover (A1) and the index (A2) always go too.
 */
export const STEP_PAPERS: Partial<Record<StepKey, string[]>> = {
  overview: ['A3', 'A4', 'C5'],
  portal: ['B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'C5', 'F2'],
  sales: ['B1', 'C6', 'D2A', 'C5', 'F2'],
  purchases: ['B2', 'C5', 'F2'],
  duties: ['B3', 'B4', 'C5', 'F2'],
  rcm: ['B5', 'C5', 'F2'],
  outward: ['C1', 'C1A', 'C5', 'F2'],
  itc: ['C2', 'C2D', 'C2A', 'C2C', 'C3', 'C5', 'F2'],
  annexures: ['C4', 'C6', 'C5', 'F2'],
  gstr9: ['D1', 'D1A', 'C2B', 'C5', 'F2'],
  gstr9c: ['D2', 'D2B', 'D2A', 'C5', 'F2'],
  notice: ['D3', 'C5', 'F2'],
  review: ['A3', 'A4', 'C5', 'F1'],
  payables: ['E1', 'C2B', 'C5'],
  help: ['A5'],
};

/** The refs kept for a step selection, or null for every paper. */
export const papersForSteps = (steps: StepKey[] | undefined): Set<string> | null => {
  if (!steps?.length) return null;
  const keep = new Set(['A1', 'A2']);
  steps.forEach((k) => (STEP_PAPERS[k] ?? []).forEach((ref) => keep.add(ref)));
  return keep;
};

/** "GSTR9_Working" → "GSTR9_Working_Step04_Duties_Taxes" for a one-step export; unchanged for the full set. */
export const stepFileKind = (kind: string, steps: StepKey[] | undefined): string => {
  if (!steps?.length) return kind;
  if (steps.length > 1) return `${kind}_${steps.length}Steps`;
  const k = steps[0];
  const n = STEP_ORDER.indexOf(k);
  return `${kind}_Step${String(n).padStart(2, '0')}_${k}`;
};

/** Steps 0–14 in the workspace's order (STEP_META of the Annual Return page). */
const STEP_ORDER: StepKey[] = ['overview', 'portal', 'sales', 'purchases', 'duties', 'rcm', 'outward', 'itc', 'annexures', 'gstr9', 'gstr9c', 'notice', 'review', 'payables', 'help'];

// ---------------------------------------------------------------------------
// Cells, rows, blocks
// ---------------------------------------------------------------------------

/** Where a figure comes from — typed by staff (blue), fetched from the portal (green), computed (black). */
export type Src = 'typed' | 'portal' | 'computed';
/** money = 2 decimals, negatives in brackets, zero as a dash; rate = "18.00%"; int = as is. */
export type NumFmt = 'money' | 'rate' | 'int';

export interface WpCell {
  v: string | number | null | undefined;
  fmt?: NumFmt;
  src?: Src;
  /** Cell comment (Excel) — the "=a+b" staff typed. */
  note?: string;
  /**
   * Internal link to another paper (its sheet name) — to the row anchored
   * `anchor` there, at its column `col`, when given — or an external URL.
   */
  link?: WpLink;
  bold?: boolean;
  italic?: boolean;
  muted?: boolean;
  strike?: boolean;
  /** Status fill: reason needed / justified / matched; variance: differs from the system-computed GSTR-9 (variance.ts). */
  fill?: 'bad' | 'info' | 'good' | 'variance';
  align?: 'left' | 'center' | 'right';
  /** Columns this cell covers. */
  span?: number;
  /** Header rows this cell covers (table heads only). */
  rowSpan?: number;
  /** A tick / cross (✓ / ✗): drawn with a symbol font in the PDF. */
  tick?: boolean;
}

/**
 * Where an internal link goes: a paper (Excel A1 / its first PDF page) or, with
 * `anchor`, the row of that paper anchored so (WpRow.anchor) — the cell under
 * its column `col` (WpRow.cols / WpTable.cols), else its first cell. An anchor
 * no row carries falls back to the shorter anchor before its last ".part"
 * ("B6.t4.b2b" → "B6.t4"), then to the paper; a link to a paper not in the
 * file (a one-step export) is left out, the figure kept as a plain value.
 */
export type SheetLink = { sheet: string; anchor?: string; col?: string };
export type WpLink = SheetLink | { url: string };

export type Cell = WpCell | string | number | null | undefined;

export type RowKind = 'data' | 'subtotal' | 'total' | 'band';

export interface WpRow {
  kind: RowKind;
  cells: Cell[];
  /** Greyed and struck through (a removed set-off). */
  struck?: boolean;
  /** Names this row as a link target (SheetLink.anchor); an anchor two rows carry names the first. */
  anchor?: string | string[];
  /** Column (0-based, spans counted) of each named figure of an anchored row; overrides the table's. */
  cols?: Record<string, number>;
}

export interface WpTable {
  type: 'table';
  /** Header rows (navy). Empty for a plain key/value table. */
  head: Cell[][];
  rows: WpRow[];
  /** Key/value layout: no head, no rules, labels bold. */
  plain?: boolean;
  /** Excel: freeze panes below this table's head (the first such table wins). */
  freeze?: boolean;
  autoFilter?: boolean;
  /** Columns repeated on every part when the PDF has to split a wide table (default: the label columns). */
  keyCols?: number;
  /** Columns that stay together when the PDF splits a wide table (e.g. the IGST…Cess of one group). */
  groups?: number[][];
  /** Excel only: placed to the right of the next table, level with its head (the PDF keeps it above). */
  beside?: boolean;
  /** PDF: smallest font size before the table is split into parts (default 6). */
  minFont?: number;
  /** Rows tall enough to sign on (signature lines). */
  tall?: boolean;
  /** index = the list of papers (the PDF adds page numbers); log = the revision log (the PDF may shorten it). */
  role?: 'index' | 'log';
  /** Column (0-based, spans counted) of each named figure ("t", "i", "c", "s", "x", "rc.i" …) of the anchored rows. */
  cols?: Record<string, number>;
}

export type WpBlock =
  | WpTable
  /** 1 = paper heading, 2 = part heading, 3 = table title (with the form's table number in `code`). */
  | { type: 'heading'; level: 1 | 2 | 3; text: string; code?: string }
  | { type: 'note'; text: string }
  | { type: 'spacer' };

/** Tab colour / index grouping. */
export type Phase = 'summary' | 'collect' | 'reconcile' | 'returns' | 'finish';

export const PHASE_LABEL: Record<Phase, string> = {
  summary: 'Summary',
  collect: 'Collect — books and portal',
  reconcile: 'Reconcile',
  returns: 'Returns',
  finish: 'Finish — payables and audit trail',
};

/** Tab colours (ARGB without alpha). */
export const PHASE_COLOUR: Record<Phase, string> = {
  summary: '1F3864',
  collect: '2E75B6',
  reconcile: 'C55A11',
  returns: '548235',
  finish: '7F7F7F',
};

export interface WorkingPaper {
  /** "B1" */
  ref: string;
  /** "PL-OUTPUT — Sales bifurcation" */
  title: string;
  /** Excel sheet name, ≤ 31 characters, none of []:*?/\ */
  sheet: string;
  phase: Phase;
  /** The MASTER_PMS sheet it reproduces ("—" for papers the workbook does not have). */
  master: string;
  /** One line under the header block: "Source: books P&L — PL-OUTPUT of MASTER_PMS". */
  source: string;
  /** Excel column widths (characters) from column B; column A is a narrow margin. */
  widths: number[];
  blocks: WpBlock[];
  /** Open differences shown on this paper (null = none are shown here). */
  openDiffs: number | null;
  /** Nothing to list: left out of a one-step file. */
  empty?: boolean;
  /** Excel: label columns frozen with the panes (counted from column B). */
  freezeCols?: number;
}

/** The paper plus what every page repeats. */
export interface PaperSet {
  /** What the set covers, for the cover: "GSTR-9 & GSTR-9C working papers", or GSTR-9 alone when no 9C is filed. */
  title: string;
  papers: WorkingPaper[];
  firm: string;
  meta: ExportMeta;
  status: string;
  printed: string;
  preparedLine: string;
  verifiedLine: string;
  reviewedLine: string;
  /** How many revision-log entries exist (the PDF may print only the latest). */
  changeCount: number;
}

// ---------------------------------------------------------------------------
// Helpers shared by the builders and the renderers
// ---------------------------------------------------------------------------

export const cellOf = (c: Cell): WpCell => (c !== null && typeof c === 'object' ? c : { v: c as WpCell['v'] });

/** An anchor and the shorter ones it falls back to ("B6.t4.b2b", "B6.t4", "B6"). */
export const anchorChain = (anchor: string): string[] => {
  const out: string[] = [];
  let a = anchor;
  while (a) {
    out.push(a);
    const k = a.lastIndexOf('.');
    a = k > 0 ? a.slice(0, k) : '';
  }
  return out;
};

/** A row's anchors as a list. */
export const anchorsOf = (row: { anchor?: string | string[] }): string[] => (row.anchor === undefined ? [] : ([] as string[]).concat(row.anchor));

/** A link the file can follow: an URL, or a paper that is in it. */
export const liveLink = (link: WpLink | undefined, sheets: Set<string>): boolean =>
  !!link && ('url' in link || sheets.has(link.sheet));

/** Columns a row occupies (spans counted). */
export const rowWidth = (cells: Cell[]): number => cells.reduce<number>((n, c) => n + Math.max(1, cellOf(c).span ?? 1), 0);

/** Table width: widest head or body row. */
export const tableWidth = (t: WpTable): number =>
  Math.max(1, ...t.head.map(rowWidth), ...t.rows.map((r) => (r.kind === 'band' ? 1 : rowWidth(r.cells))));

/** Rounding noise and negative zero print as 0 (the old export's rule, kept). */
export const clean = (n: number): number => (Math.abs(n) < 0.005 ? 0 : n);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n: number) => String(n).padStart(2, '0');

/** A Date from an ISO timestamp, a date-only "YYYY-MM-DD" (local, not UTC) or "DD/MM/YYYY". */
export const toDate = (v: string | Date | null | undefined): Date | null => {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(s);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "28 Sep 2026"; unparseable input is returned as it is. */
export const fmtDate = (v: string | Date | null | undefined): string => {
  if (!v) return '';
  const d = toDate(v);
  return d ? `${pad2(d.getDate())} ${MON[d.getMonth()]} ${d.getFullYear()}` : String(v);
};

/** "28 Sep 2026 17:45". */
export const fmtDateTime = (v: string | Date | null | undefined): string => {
  if (!v) return '';
  const d = toDate(v);
  if (!d) return String(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return fmtDate(d);
  return `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** The period columns statusText reads. */
export type StatusPeriod = Pick<AnnualReturnPeriod,
  | 'status' | 'locked_by' | 'locked_at' | 'prepared_by_name' | 'prepared_at'
  | 'verified_by_name' | 'verified_at' | 'returned_to' | 'returned_at'>;

/**
 * The sign-off stage in words (signoffFlow.ts stageOf): "Not started" |
 * "Preparing" | "Sent back to the preparer on 13 Oct 2026" | "Prepared by Riya
 * on 12 Oct 2026" | "Verified by Amit on 14 Oct 2026" | "Locked by Mehul on
 * 16 Oct 2026 17:45". For a client a send-back reads as the stage it went back
 * to (as clientStage), so the papers never say it was sent back.
 */
export const statusText = (period: StatusPeriod | null | undefined, opts: { forClient?: boolean; sheets?: number } = {}): string => {
  if (!period) return opts.sheets ? 'Preparing' : 'Not started';
  const by = (name: string | null | undefined) => (name ? ` by ${displayName(name)}` : '');
  const on = (at: string | null | undefined, fmt: (v: string) => string = fmtDate) => (at ? ` on ${fmt(at)}` : '');
  switch (stageOf(opts.forClient ? { ...period, returned_at: null } : period, opts.sheets ?? 0)) {
    case 'locked': return `Locked${by(period.locked_by)}${on(period.locked_at, fmtDateTime)}`;
    case 'sent_back': return `Returned for changes to the ${period.returned_to === 'verifier' ? 'verifier' : 'preparer'}${on(period.returned_at)}`;
    case 'verified': return `Verified${by(period.verified_by_name)}${on(period.verified_at)}`;
    case 'prepared': return `Prepared${by(period.prepared_by_name)}${on(period.prepared_at)}`;
    case 'preparing': return 'Preparing';
    default: return 'Not started';
  }
};

/** "GSTR9_Working_24AAMCA2528C1Z3_2024-25.xlsx" — safe on every platform, FY hyphen kept. */
export const exportFileName = (kind: string, meta: ExportMeta, ext: 'pdf' | 'xlsx'): string =>
  `${[kind, meta.gstin || 'NO-GSTIN', meta.financialYear].map((p) => String(p).replace(/[^A-Za-z0-9-]+/g, '_')).join('_')}.${ext}`;

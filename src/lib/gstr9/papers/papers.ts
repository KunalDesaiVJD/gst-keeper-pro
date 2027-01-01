// Supporting papers of a client's GSTR-9 / 9C (docs/GSTR9_9C_WORKINGS.md §83): what a paper is and what was read of it.
// Pure: reading the bytes is readPaper.ts, the database papersStore.ts.

export type PaperStatus = 'read' | 'part' | 'not_read';
export type PaperCell = string | number | null;
/** One sheet, page or table of a paper, as read. */
export interface PaperPart { title: string; kind: 'table' | 'text'; rows?: PaperCell[][]; text?: string }

export const PAPER_TYPES = {
  trial_balance: 'Trial balance',
  profit_loss: 'Profit & loss account',
  balance_sheet: 'Balance sheet',
  audit_report: 'Audit report',
  fixed_assets: 'Fixed assets',
  ledger: 'Ledger or day book',
  sales_register: 'Sales register',
  purchase_register: 'Purchase register',
  gst_return: 'GST return or portal file',
  drc03: 'DRC-03 or challan',
  unit_list: 'Unit, booking or sale deed list',
  bu_permission: 'BU permission',
  agreement: 'Agreement or deed',
  other: 'Something else',
} as const;
export type PaperType = keyof typeof PAPER_TYPES;

export interface Paper {
  id: string; name: string; path: string; size: number; fromZip: string | null;
  status: PaperStatus; reason: string | null; missed: string[]; scanPages: number[]; gstins: string[];
  type: PaperType | null; typeByPerson: boolean; parts: number;
  by: string | null; at: string;
}

/** What reading a file gave, before it is saved. */
export interface ReadResult {
  status: PaperStatus;
  /** Why it was not read, or not wholly. */
  reason: string | null;
  /** The sheets, pages or files missed, in words. */
  missed: string[];
  /** Pages that are pictures: nothing of them is read until a person or Prepare does. */
  scanPages: number[];
  parts: PaperPart[];
  type: PaperType | null;
  gstins: string[];
}

export const PAPER_STATUS_WORDS: Record<PaperStatus, string> = { read: 'Read', part: 'Read in part', not_read: 'Not read' };
export const PAPER_STATUS_TONE: Record<PaperStatus, 'success' | 'warning' | 'destructive'> = { read: 'success', part: 'warning', not_read: 'destructive' };

/** "1 to 3, 7" from [1, 2, 3, 7]. */
export function pageWords(pages: number[]): string {
  const out: string[] = [];
  const s = [...new Set(pages)].sort((a, b) => a - b);
  for (let i = 0; i < s.length; i++) {
    const from = s[i];
    while (s[i + 1] === s[i] + 1) i++;
    out.push(s[i] === from ? `${from}` : s[i] === from + 1 ? `${from}, ${s[i]}` : `${from} to ${s[i]}`);
  }
  return out.join(', ');
}

const NAMES: Array<[PaperType, RegExp]> = [
  ['drc03', /drc[\s_-]*0?3|\bchallan\b/i],
  ['trial_balance', /trial[\s_-]*bal|\btb\b/i],
  ['audit_report', /audit[\s_-]*report|\b3c[abd]\b|form[\s_-]*3c/i],
  ['profit_loss', /profit[\s_&-]*(and[\s_-]*)?loss|\bp[\s_&-]+l\b|\bpnl\b/i],
  ['balance_sheet', /balance[\s_-]*sheet|\bbs\b/i],
  ['fixed_assets', /fixed[\s_-]*asset|depreciation|asset[\s_-]*register/i],
  ['bu_permission', /\bb\.?u\.?[\s_-]*(permission|certificate|copy)|building[\s_-]*use|occupancy|completion[\s_-]*cert/i],
  ['unit_list', /unit[\s_-]*(wise|list)|booking|dastavej|sale[\s_-]*deed[\s_-]*(list|register)/i],
  ['agreement', /agreement|\bdeed\b|banakhat|\bjda\b/i],
  ['gst_return', /gstr[\s_-]*\d|\b[23][ab][\s_-]*(json|summary)/i],
  ['sales_register', /sales?[\s_-]*(register|ledger|book)|outward/i],
  ['purchase_register', /purchase[\s_-]*(register|ledger|book)|inward/i],
  ['ledger', /ledger|day[\s_-]*book|voucher/i],
];
const WORDS: Array<[PaperType, RegExp]> = [
  ['drc03', /form gst drc\s*-?\s*03/i],
  ['gst_return', /form gstr\s*-?\s*\d/i],
  ['audit_report', /form no\.?\s*3c[abd]|independent auditor/i],
  ['bu_permission', /building use permission|occupancy certificate|completion certificate/i],
  ['trial_balance', /trial balance/i],
  ['profit_loss', /profit (?:&|and) loss|statement of profit/i],
  ['balance_sheet', /balance sheet/i],
  ['fixed_assets', /fixed assets|depreciation/i],
  ['sales_register', /sales register/i],
  ['purchase_register', /purchase register/i],
  ['agreement', /this agreement|agreement (?:for|to) s(?:ale|ell)|sale deed/i],
  ['ledger', /day book|ledger account|ledger:/i],
];
/** What a paper is, from its first lines, then its name; null = a person says. */
export function guessType(name: string, head: string): PaperType | null {
  const top = head.slice(0, 1500);
  return WORDS.find(([, re]) => re.test(top))?.[0] ?? NAMES.find(([, re]) => re.test(name.replace(/\.[a-z0-9]+$/i, '')))?.[0] ?? null;
}

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
export const gstinsIn = (text: string): string[] => [...new Set(text.toUpperCase().match(GSTIN) ?? [])];

/** What a person should know about a paper, beyond its status; null when nothing. */
export function paperCaution(p: Pick<Paper, 'gstins' | 'type'>, gstin: string): string | null {
  // A return or challan names its own taxpayer first; registers name many parties and say nothing.
  if ((p.type === 'gst_return' || p.type === 'drc03') && p.gstins.length && !p.gstins.includes(gstin)) return `Of GSTIN ${p.gstins[0]}, not this client`;
  return null;
}

/** The papers in one line: "3 read, 1 read in part, 1 not read". */
export function papersLine(papers: Pick<Paper, 'status'>[]): string {
  const n = (s: PaperStatus) => papers.filter((p) => p.status === s).length;
  return ([['read', 'read'], ['part', 'read in part'], ['not_read', 'not read']] as const).filter(([s]) => n(s)).map(([s, w]) => `${n(s)} ${w}`).join(', ');
}

/** Everything left out of a paper, in words. */
export const paperGaps = (p: Pick<Paper, 'reason' | 'missed'>): string => [p.reason, p.missed.length ? `Missed: ${p.missed.join('; ')}` : null].filter(Boolean).join('. ');

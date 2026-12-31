// Vendor GSTIN Risk Report: the engine. One client, one financial year: every
// supplier GSTIN seen in the year's portal GSTR-2A / 2B, Import 2B, the books
// register, the 2B ledgers and the uploaded vendor master, each assessed for
// registration, filing, e-invoice and ITC risk. Pure: plain data in, rows and
// a summary out; no Supabase, no clock (today is handed in), so
// scripts/verify-vendor-risk.mjs tests it under Node.
//
// Investigate first, ask last. Each vendor goes through seven checks
// (rules.ts CHECKS) and each point is looked into with everything the app
// holds: a quarter's own return before a month is called not filed, later
// returns, the 2A of the months after the year, the ledgers as they stand
// today, every pulled 2A / 2B for a bill said to be missing. What is settled
// says why it is settled; what a Pull can settle is a Pull; only what is left
// and worth the money goes to a person, as one question with its amount.
// Every action knows today's date: nobody is asked to do what the time limit
// no longer allows. Positions and thresholds: rules.ts, docs/VENDOR_GSTIN_RISK.md.
import type { ReasonCode, RecoDoc } from '@/lib/itcReco/types';
import { ANSWERS, decisionOf, ITC_OUT, latestDecisions, pointOf, standingOf, type DecisionLite, type VendorExemptionLite } from './decisions';
import { judgeVendorEinvoice, readExemption, type EinvoiceAssessment, type EinvoiceDoc, type IrpRead } from './einvoice';
import { checkGstin, GSTIN_KIND_LABEL, normGstin, type GstinCheck } from './gstin';
import {
  CHECKS, CONCLUSION_ORDER, CONCLUSION_RANK, FINDINGS, MATERIAL_FLOOR, MATERIAL_SHARE, MATERIAL_TAX, NAME_MATCH_MIN,
  STALE_LOOKUP_DAYS, type CheckName, type Conclusion, type FindingCode,
} from './rules';

// ── Input ───────────────────────────────────────────────────────────────────

export interface FilingLite {
  rtntype: string;
  fy?: string | null;
  taxp?: string | null;
  dof?: string | null;
  status?: string | null;
  mof?: string | null;
}

/** One row of vendor_gstin_latest. */
export interface LookupLite {
  gstin: string;
  status: 'ok' | 'not_found';
  /** ISO timestamp. */
  lookedUpAt: string;
  source: string | null;
  legalName: string | null;
  tradeName: string | null;
  regStatus: string | null;
  regDate: string | null;
  cancelDate: string | null;
  cancelReason: string | null;
  taxpayerType: string | null;
  constitution: string | null;
  natureOfBusiness: string[] | null;
  atoSlab: string | null;
  einvoiceStatus: string | null;
  filings: FilingLite[] | null;
  /** The uploaded vendor lookup sheet's file name (source 'manual_upload'). */
  uploadFile?: string | null;
  /** An uploaded sheet's "Last GSTR-1 filed" / "Last GSTR-3B filed" (ISO dates); never read as a filing table. */
  lastGstr1Filed?: string | null;
  lastGstr3bFiled?: string | null;
}

/** One row of vendor_einvoice_latest: the latest IRP e-invoice status check, or the firm's own record (the lookup sheet). */
export interface EinvLookupLite {
  gstin: string;
  status: 'ok' | 'not_found';
  lookedUpAt: string;
  source: 'irp_einvoice_status' | 'manual_upload';
  enabled: boolean | null;
  enabledOn: string | null;
  statusText: string | null;
  /** The firm's record of an exempt class (authoritative): sez_unit, banking, gta, passenger_transport, cinema, government, other. */
  exemption: string | null;
  exemptionNote: string | null;
  uploadFile?: string | null;
}

/** The latest failed lookup of a GSTIN (a vendor_gstin_lookups row with status error). */
export interface LookupErrorLite { gstin: string; at: string; error: string | null; runId: string | null }

/** One vendor_lookup_runs row (migration 20261128120000). */
export interface LookupRunLite {
  id: string;
  /** planned, refused, started, running, done, stopped, failed. */
  status: string;
  stage: string | null;
  requestedAt: string;
  /** The person who pressed Pull, by name where known. */
  requestedBy: string | null;
  planned: number;
  gstins: string[];
  found: number;
  notFound: number;
  failed: number;
  stopReason: string | null;
  heartbeatAt: string | null;
  finishedAt: string | null;
  extensionVersion: string | null;
  pageUrl: string | null;
  hasSnapshot: boolean;
}

export interface StatementInfo {
  source: '2A' | '2B';
  /** 'MM/YYYY'. */
  period: string;
  /** 'incomplete': a large 2B saved as its summary only, no documents read: counted as not pulled. */
  state: 'ready' | 'not_pulled' | 'not_generated' | 'failed' | 'incomplete';
  /** Suppliers of a 2A whose documents did not come in the pull. */
  failedSuppliers?: number;
  /** ISO date the statement was pulled. */
  pulledAt: string | null;
}

export interface ImportDocLite { gstin: string; name: string | null; period: string; number: string | null; tax: number; irn: string | null }
export interface BookLite { id: string; gstin: string; name: string | null; period: string; number: string | null; docType: string | null; date: string | null; tax: number }
/** An entry open in a 2B ledger at the FY's end, with what the later months say of it. */
export interface LedgerLite {
  gstin: string;
  name: string | null;
  tax: number;
  number?: string | null;
  date?: string | null;
  /** The month it was reclaimed / booked in, when a later month's ledger says so ("May 2026"). */
  closedIn?: string | null;
  /** The last month whose ledger still lists it open ('MM/YYYY'), when later months were read. */
  openAt?: string | null;
}
export interface MasterLite { gstin: string; name: string | null; code: string | null }

/** One row of a month's GSTR-2A vs 2B reconciliation, reduced to what the vendor view needs. */
export interface RecoFinding { ctin: string; period: string; reason: ReasonCode; notes: ReasonCode[]; tax: number }

export interface VendorRiskInput {
  client: { name: string; gstin: string | null };
  /** '2025-26'. */
  fy: string;
  /** ISO date, IST. */
  today: string;
  statements: StatementInfo[];
  /** Documents of the FY's 2A / 2B statements (April to March). */
  docs2A: RecoDoc[];
  docs2B: RecoDoc[];
  /** What the 2B's amended documents were first reported at, negative (itcReco/amendments2b.ts): never documents, only in the totals. */
  offsets2B?: RecoDoc[];
  /** Documents of the 2A / 2B pulled for the months around the FY (Feb, Mar before; Apr to Jun after): evidence of later filing and of bills reported late, never purchases of the year. */
  nearDocs?: RecoDoc[];
  importDocs: ImportDocLite[];
  books: BookLite[];
  /** The open items of the 2B ledgers at `ledgerAsOf` (the FY's latest month holding any). */
  ledgerAsOf: string | null;
  notIn2B: LedgerLite[];
  notInBooks: LedgerLite[];
  /** The months whose 2A vs 2B reconciliation ran, and its rows. */
  recoPeriods: string[];
  reco: RecoFinding[];
  master: MasterLite[];
  masterFile: { fileName: string | null; uploadedAt: string | null } | null;
  /** null: the lookups view is not there (migration not applied); [] : no lookups yet. */
  lookups: LookupLite[] | null;
  /** The latest failed lookup per GSTIN (any age); absent: not read. */
  lookupErrors?: LookupErrorLite[];
  /** The client's lookup runs of the FY, newest first; absent or [] : none recorded (or the table is not there). */
  runs?: LookupRunLite[];
  /** ISO timestamp, now (a run is stalled when it has said nothing for RUN_STALL_MS); defaults to the end of `today`. */
  now?: string;
  /** The latest IRP e-invoice status check or firm record per GSTIN (vendor_einvoice_latest); null: view not there; absent: not read. */
  einvLookups?: EinvLookupLite[] | null;
  /** The latest failed IRP check per GSTIN. */
  einvErrors?: { gstin: string; at: string; error: string | null }[];
  /** The client's IRP e-invoice status runs of the FY (vendor_lookup_runs kind einvoice_status), newest first. */
  einvRuns?: LookupRunLite[];
  /** The client's purchases from a vendor (taxable value, 2A / 2B) in FYs before the report's, where read; a floor of the vendor's AATO for that year. */
  priorPurchases?: { gstin: string; fy: string; taxable: number; source?: string }[];
  /** The client's recorded answers, every year (decisions.ts); null: the table is not there; absent: not read. */
  decisions?: DecisionLite[] | null;
  /** Vendors the firm recorded as exempt from e-invoicing: in the report (every client), or in the lookup sheet (`file`). */
  exemptions?: (VendorExemptionLite & { file?: string | null })[] | null;
}

/** A run not finished whose last word (heartbeat, else its request) is older than this is stalled. */
export const RUN_STALL_MS = 3 * 60 * 1000;
const RUN_OPEN = ['planned', 'started', 'running'];

// ── Output ──────────────────────────────────────────────────────────────────

export const COLUMNS = [
  'Vendor Name', 'GSTIN', 'Conclusion', 'ITC for the Year', 'ITC in Question', 'What Was Found', 'What to Do', 'What the Checks Settled',
  'State', 'GST Registration Status', 'Registration Date', 'Cancellation/Suspension Date', 'Cancellation Reason', 'Taxpayer Type',
  'Composition Scheme (Yes/No)', 'RCM Applicability Indicator', 'GST TDS/TCS Status', 'E-Invoice Applicable (Yes/No)', 'E-Invoice Enablement Status',
  'Invoices without IRN', 'GSTR-1 Filing Status', 'GSTR-3B Filing Status', 'Last Return Filing Date', 'GSTR-2B Availability/Matching Status',
  'ITC Eligibility Status', 'Relevant GST Section/Rule/Notification', 'Date of Verification', 'Data Source', 'Remarks',
] as const;

export interface Finding {
  code: FindingCode;
  level: Exclude<Conclusion, 'Cleared'>;
  /** The specific sentence: counts, dates, what was checked. */
  detail: string;
  /** The one step or question, with its date where one applies. */
  action: string;
  /** Where it comes from, with its date: "GST portal Search Taxpayer (27-Nov-2026)". */
  source: string;
  /** The ITC the point turns on. */
  tax: number;
  /** The bill or document kind it turns on: documents of the 2A / 2B, or bills of the books that are not there (the two never overlap). */
  on: 'documents' | 'bills';
  /** The latest answer recorded on the point this year, a taken back one included: what a new answer replaces. */
  decision?: DecisionLite | null;
}

/** A recorded answer and what became of it (the Answers sheet). */
export interface AnswerRow { d: DecisionLite; name: string; state: 'settled' | 'waiting' | 'asked_again' | 'gone'; words: string }

/** One check of a vendor: its outcome and the evidence in words. */
export interface CheckResult { name: CheckName; outcome: Conclusion; text: string }

/** An invoice or bill a finding turns on, for the document sheet. */
export interface DocToCheck { code: FindingCode; level: Conclusion; number: string; date: string | null; tax: number; note: string }

export type YesNo = 'Yes' | 'No' | 'Not known yet';

export interface EndedRegistration {
  status: string;
  /** ISO date; null: not shown. */
  from: string | null;
  reason: string | null;
  source: string;
  lastDoc: string | null;
  /** Documents dated on or after it, and their net tax; null without the date. */
  after: { count: number; tax: number } | null;
}

export interface VendorRow {
  gstin: string;
  name: string;
  conclusion: Conclusion;
  findings: Finding[];
  checks: CheckResult[];
  toCheck: DocToCheck[];
  /** The ITC the open points turn on (never more than once for the same documents). */
  inQuestion: number;
  check: GstinCheck;
  regState: 'active' | 'cancelled' | 'suspended' | 'other' | 'not_found' | 'unknown';
  /** Cancelled or suspended vendors: the status in the portal's words, its date, and the purchases on either side of it. */
  ended: EndedRegistration | null;
  composition: YesNo;
  einvApplicable: YesNo;
  /** The e-invoice eligibility and ITC risk assessment (einvoice.ts). */
  einv: EinvoiceAssessment;
  /** ITC at stake for the year: the vendor's ITC in 2B (available), else in the books. */
  itc: number;
  lookedUp: boolean;
  /** 'portal' | 'upload' | null (no usable lookup). */
  lookupSource: 'portal' | 'upload' | null;
  /** The last lookup failed and no answer came after it. */
  lookupFailed: boolean;
  cover: RowCover;
  cells: Record<(typeof COLUMNS)[number], string | number>;
}

export interface SummaryLine { label: string; count: number; itc: number | null; note: string }

/** What a row's data covers (Data coverage). */
export interface RowCover { regStatus: boolean; regDate: boolean; taxpayerType: boolean; filingPortal: boolean; filing2A: boolean; einvoice: boolean; irp: boolean }

/** The latest lookup run, read for the report header. */
export interface RunSummary {
  run: LookupRunLite;
  /** The status as shown: the stored one, or 'stalled'. */
  shown: string;
  stalled: boolean;
  /** One sentence: when, by whom, the outcome, the counts, the reason. */
  words: string;
}

export interface VendorCoverage {
  vendors: number;
  regStatus: number;
  regDate: number;
  taxpayerType: number;
  filing: number;
  filingPortal: number;
  filing2A: number;
  einvoice: number;
  /** IRP e-invoice status: retrieved (IRP check or firm record), last check failed, none. */
  irpChecked: number;
  irpFailed: number;
  irpNotChecked: number;
  /** The latest IRP e-invoice status run, and the FY's recent ones (at most 5). */
  einvRun: RunSummary | null;
  einvRecentRuns: RunSummary[];
  lookedUpPortal: number;
  lookedUpUpload: number;
  lookupFailed: number;
  notLookedUp: number;
  /** FY months whose statement is due (2A: the 12th, 2B: the 14th of the next month), pulled and missing. */
  months2A: { due: string[]; pulled: string[]; missing: string[] };
  months2B: { due: string[]; pulled: string[]; missing: string[] };
  run: RunSummary | null;
  /** Runs of the FY recorded, newest first (at most 5). */
  recentRuns: RunSummary[];
}

export interface VendorRiskResult {
  rows: VendorRow[];
  summary: SummaryLine[];
  counts: Record<Conclusion, number>;
  /** The GSTINs a Search Taxpayer pull would settle something for, the largest ITC first. */
  pullGstins: string[];
  sources: string[];
  notes: string[];
  coverage: VendorCoverage;
  /** Every answer that stands on a point of the year, and the exempt vendors of the report. */
  answers: AnswerRow[];
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES: Record<string, number> = {
  JAN: 1, JANUARY: 1, FEB: 2, FEBRUARY: 2, MAR: 3, MARCH: 3, APR: 4, APRIL: 4, MAY: 5, JUN: 6, JUNE: 6, JUL: 7, JULY: 7,
  AUG: 8, AUGUST: 8, SEP: 9, SEPT: 9, SEPTEMBER: 9, OCT: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11, DEC: 12, DECEMBER: 12,
};
const pad2 = (n: number) => String(n).padStart(2, '0');
const r2 = (n: number) => Math.round(n * 100) / 100;
const INR = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const rupees = (n: number) => `₹${INR.format(r2(n))}`;

/** Any date the portal or the app writes → ISO, or null. */
export function isoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad2(+m[2])}-${pad2(+m[1])}`;
  m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ](\d{2}|\d{4})$/.exec(s);
  if (m && MONTH_NAMES[m[2].toUpperCase()]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad2(MONTH_NAMES[m[2].toUpperCase()])}-${pad2(+m[1])}`;
  return null;
}
/** ISO → "27-Nov-2026"; a timestamp (a lookup's or run's time) by its date in India, not in UTC. */
export const dmy = (iso: string | null | undefined): string => {
  const s = (iso ?? '').trim();
  const ms = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) ? Date.parse(s) : NaN;
  const d = Number.isFinite(ms) ? new Date(ms + 330 * 60_000).toISOString().slice(0, 10) : isoDate(s);
  return d ? `${d.slice(8, 10)}-${MON[+d.slice(5, 7) - 1]}-${d.slice(0, 4)}` : '';
};
const periodLabel = (p: string) => `${MON[+p.slice(0, 2) - 1] ?? '?'} ${p.slice(3)}`;
const pIdx = (p: string) => +p.slice(3) * 12 + +p.slice(0, 2) - 1;
const pFrom = (i: number) => `${pad2((i % 12) + 1)}/${Math.floor(i / 12)}`;
const fyStart = (fy: string) => +fy.slice(0, 4);
export const fyPeriods = (fy: string): string[] => Array.from({ length: 12 }, (_, i) => pFrom(fyStart(fy) * 12 + 3 + i));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const dueOn = (period: string, monthsAfter: number, day: number) => { const p = pFrom(pIdx(period) + monthsAfter); return `${p.slice(3)}-${p.slice(0, 2)}-${pad2(day)}`; };
const listPeriods = (ps: string[], max = 4) => {
  const sorted = [...new Set(ps)].sort((a, b) => pIdx(a) - pIdx(b));
  return sorted.length <= max ? sorted.map(periodLabel).join(', ') : `${sorted.slice(0, max).map(periodLabel).join(', ')} and ${sorted.length - max} more`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const docTax = (d: RecoDoc) => (d.family === 'CN' ? -1 : 1) * (d.igst + d.cgst + d.sgst + d.cess);
const normNo = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^0+(?=\d)/, '');

// Name comparison: case, punctuation and the usual legal suffixes do not count.
const NAME_NOISE = /\b(M\/S|MESSRS|THE|PVT|PRIVATE|LTD|LIMITED|LLP|CO|COMPANY|AND|INC|CORP|CORPORATION|ENTERPRISES?|TRADERS?|INDIA|OPC)\b/g;
const nameTokens = (s: string) => new Set(s.toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9/ ]/g, ' ').replace(NAME_NOISE, ' ').split(/\s+/).filter((t) => t.length > 1));
/** Token overlap of two names, 0 to 1 (1 when one name's words all sit in the other). */
export function nameSimilarity(a: string, b: string): number {
  const x = nameTokens(a);
  const y = nameTokens(b);
  if (!x.size || !y.size) return 1;
  let common = 0;
  for (const t of x) if (y.has(t)) common += 1;
  return common / Math.min(x.size, y.size);
}

// ── Filing table ────────────────────────────────────────────────────────────

const normFy = (fy: string | null | undefined): string | null => {
  const m = /(20\d{2})\s*[-–/]\s*(\d{2,4})/.exec(fy ?? '');
  return m ? `${m[1]}-${String(+m[1] + 1).slice(-2)}` : null;
};
/** A filing's tax period → 'MM/YYYY'; a quarter gives its last month. */
function filingPeriod(f: FilingLite, fy: string): string | null {
  const t = (f.taxp ?? '').trim().toUpperCase();
  const start = fyStart(normFy(f.fy) ?? fy);
  const ofMonth = (m: number) => `${pad2(m)}/${m >= 4 ? start : start + 1}`;
  let m = /^(\d{2})[/-]?(\d{4})$/.exec(t);
  if (m) return `${m[1]}/${m[2]}`;
  if (MONTH_NAMES[t]) return ofMonth(MONTH_NAMES[t]);
  m = /^Q(?:UARTER)?\s*([1-4])$/.exec(t);
  if (m) return ofMonth([6, 9, 12, 3][+m[1] - 1]);
  m = /^([A-Z]{3,9})\s*[-–]\s*([A-Z]{3,9})$/.exec(t);
  if (m && MONTH_NAMES[m[2]]) return ofMonth(MONTH_NAMES[m[2]]);
  return null;
}

export interface FilingAnalysis {
  state: 'no_data' | 'ok';
  quarterly: boolean;
  filed: string[];
  missing: string[];
  late: { period: string; dof: string; due: string }[];
  lastFiled: string | null;
  due: string[];
}

/**
 * One return type's filing in the FY, from the portal's filing table. Judged
 * only when the table holds the FY at all (any return type); periods are due
 * once their due date has passed. A vendor whose filings are all quarter-end
 * months is read as a quarterly (QRMP) filer: an inference.
 */
export function analyseFilings(filings: FilingLite[] | null, fy: string, today: string, rtn: 'GSTR1' | 'GSTR3B'): FilingAnalysis {
  const none: FilingAnalysis = { state: 'no_data', quarterly: false, filed: [], missing: [], late: [], lastFiled: null, due: [] };
  if (!filings?.length) return none;
  const months = new Set(fyPeriods(fy));
  const inFy = filings.filter((f) => {
    const nf = normFy(f.fy);
    if (nf) return nf === fy;
    const p = filingPeriod(f, fy);
    return !!p && months.has(p);
  });
  if (!inFy.length) return none;
  const isRtn = (f: FilingLite) => {
    const t = f.rtntype.toUpperCase().replace(/[\s-]/g, '');
    return rtn === 'GSTR1' ? /^(GSTR1(Q|\/?IFF)?|IFF)$/.test(t) : t === 'GSTR3B' || t === 'GSTR3BQ';
  };
  const isFiled = (f: FilingLite) => !f.status || /filed/i.test(f.status) && !/not\s*filed/i.test(f.status);
  const mine = inFy.filter((f) => isRtn(f) && isFiled(f));
  const byPeriod = new Map<string, string | null>();
  for (const f of mine) {
    const p = filingPeriod(f, fy);
    if (!p || !months.has(p)) continue;
    const dof = isoDate(f.dof ?? '');
    const cur = byPeriod.get(p);
    if (cur === undefined || (dof && (!cur || dof < cur))) byPeriod.set(p, dof);
  }
  const filed = [...byPeriod.keys()];
  const quarterly = filed.length > 0 && filed.every((p) => [3, 6, 9, 12].includes(+p.slice(0, 2)));
  const dueOf = (p: string) => (rtn === 'GSTR1' ? (quarterly ? dueOn(p, 1, 13) : dueOn(p, 1, 11)) : quarterly ? dueOn(p, 1, 24) : dueOn(p, 1, 20));
  const periods = fyPeriods(fy).filter((p) => !quarterly || [3, 6, 9, 12].includes(+p.slice(0, 2)));
  const due = periods.filter((p) => dueOf(p) < today);
  const late = filed.flatMap((p) => { const dof = byPeriod.get(p); return dof && dof > dueOf(p) ? [{ period: p, dof, due: dueOf(p) }] : []; });
  const dofs = [...byPeriod.values()].filter((d): d is string => !!d).sort();
  return { state: 'ok', quarterly, filed, missing: due.filter((p) => !byPeriod.has(p)), late, lastFiled: dofs[dofs.length - 1] ?? null, due };
}

// ── E-invoice ───────────────────────────────────────────────────────────────

/** The portal's aggregate turnover slab ("Slab: Rs. 5 Cr. to 25 Cr.") → rupee bounds, or null. */
export function parseSlab(slab: string | null | undefined): { lo: number; hi: number | null } | null {
  if (!slab) return null;
  // The extension appends the slab's year, "(FY 2024-25)": not a bound.
  const s = slab.replace(/\(?\s*F\.?Y\.?\s*\d{4}\s*[-–/]\s*\d{2,4}\s*\)?/gi, ' ').replace(/,/g, '');
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(cr(?:ore)?s?|lakhs?|lacs?|l)?\.?/gi)]
    .map((m) => +m[1] * (/^cr/i.test(m[2] ?? '') ? 1e7 : /^(lakh|lac|l)/i.test(m[2] ?? '') ? 1e5 : 1));
  if (!nums.length) return null;
  if (/above|more than|and above|\+/i.test(s) && nums.length === 1) return { lo: nums[0], hi: null };
  if (/upto|up to|below|less than/i.test(s) && nums.length === 1) return { lo: 0, hi: nums[0] };
  return { lo: nums[0], hi: nums[1] ?? null };
}

// ── Runs and gaps ───────────────────────────────────────────────────────────

/** Every cell that could not be filled starts so, then names its reason. */
export const NOT_RETRIEVED = 'Not retrieved — ';
const nr = (reason: string) => `${NOT_RETRIEVED}${reason}`;
/** ISO timestamp → "27-Nov-2026 14:05 IST". */
export const dmyTime = (iso: string | null | undefined): string => {
  const ms = Date.parse(iso ?? '');
  if (!Number.isFinite(ms)) return '';
  const t = new Date(ms + 330 * 60_000).toISOString();
  return `${dmy(t.slice(0, 10))} ${t.slice(11, 16)} IST`;
};

/** The run as the report shows it: stalled when open and silent for RUN_STALL_MS. */
export function summariseRun(run: LookupRunLite, nowMs: number): RunSummary {
  const last = run.heartbeatAt ?? run.requestedAt;
  const silentMs = nowMs - (Date.parse(last) || nowMs);
  const stalled = RUN_OPEN.includes(run.status) && silentMs > RUN_STALL_MS;
  const shown = stalled ? 'stalled' : run.status;
  const who = run.requestedBy ? ` by ${run.requestedBy}` : '';
  const head = `Pull of ${dmyTime(run.requestedAt) || 'unknown time'}${who}, ${plural(run.planned, 'GSTIN')} asked${run.extensionVersion ? `, extension v${run.extensionVersion}` : ''}`;
  const counts = `${run.found} found, ${run.notFound} not found, ${run.failed} failed`;
  const mins = Math.round(silentMs / 60000);
  let tail: string;
  if (run.status === 'refused') tail = `did not start: ${run.stopReason || 'no reason recorded'}`;
  else if (stalled && run.status === 'planned') tail = `stalled: the extension never picked it up (no word for ${mins} min). Check the extension is v0.19.3 or later and that the portal tab opened, then Pull again`;
  else if (stalled) tail = `stalled at ${run.stage || 'an unknown stage'} (no word from the extension since ${dmyTime(last)}, ${mins} min): ${counts}. Pull again: it asks what is still missing`;
  else if (RUN_OPEN.includes(run.status)) tail = `in progress (${run.stage || run.status}): ${counts} so far`;
  else if (run.status === 'done') tail = `done: ${counts}`;
  else tail = `${run.status}: ${counts}${run.stopReason ? `; ${run.stopReason}` : ''}`;
  const extra = run.hasSnapshot ? ` A snapshot of the portal page${run.pageUrl ? ` (${run.pageUrl})` : ''} is kept on the run for fixing the reader.` : '';
  return { run, shown, stalled, words: `${head}: ${tail}.${extra}` };
}

// ── The engine ──────────────────────────────────────────────────────────────

/** The last month of a period's quarter. */
export const quarterEnd = (p: string): string => { const m = +p.slice(0, 2); return `${pad2(Math.ceil(m / 3) * 3)}/${p.slice(3)}`; };
const isQuarterEnd = (p: string) => quarterEnd(p) === p;

/** What the 2A / 2B of any month say of one vendor's filing. */
interface FilingEvidence { g3: Map<string, boolean>; g1: Set<string> }

export interface Judge3B { state: 'filed' | 'pending' | 'unseen'; why: string }

/**
 * Whether the vendor's GSTR-3B covering month `p` is filed, on all the
 * evidence: the portal filing table; 2A's flag for the month, or for the
 * quarter's last month (a quarterly filer's first two months stay "N" for
 * good); a later GSTR-3B (s.39(10): none is accepted before the earlier one);
 * a GSTR-1 / IFF of a later quarter (rule 59(6)). Pending only when the
 * return that covers the month is itself shown as not filed.
 */
export function judge3B(p: string, ev: { g3: ReadonlyMap<string, boolean>; g1: ReadonlySet<string> }, table: { filed: ReadonlySet<string>; missing: ReadonlySet<string> } | null): Judge3B {
  const q = quarterEnd(p);
  if (table && (table.filed.has(p) || table.filed.has(q))) return { state: 'filed', why: `filed for ${periodLabel(table.filed.has(p) ? p : q)} (portal filing table)` };
  if (ev.g3.get(p) === true) return { state: 'filed', why: `filed for ${periodLabel(p)} (2A)` };
  if (ev.g3.get(q) === true) return { state: 'filed', why: `quarterly filer: ${periodLabel(q)} return filed (2A)` };
  const later3 = [...ev.g3].filter(([x, y]) => y && pIdx(x) > pIdx(p)).map(([x]) => x).sort((a, b) => pIdx(a) - pIdx(b))[0];
  if (later3) return { state: 'filed', why: `the ${periodLabel(later3)} GSTR-3B is filed, which the portal takes only after this one (s.39(10))` };
  const later1 = [...ev.g1].filter((x) => pIdx(x) > pIdx(q)).sort((a, b) => pIdx(a) - pIdx(b))[0];
  if (later1) return { state: 'filed', why: `GSTR-1 / IFF of ${periodLabel(later1)} is filed, which the portal takes only after this GSTR-3B (rule 59(6))` };
  if (ev.g3.get(q) === false) return { state: 'pending', why: `GSTR-2A shows the ${isQuarterEnd(p) ? '' : 'quarter\'s '}return of ${periodLabel(q)} not filed, and no later return is seen` };
  if (table && (table.missing.has(p) || table.missing.has(q))) return { state: 'pending', why: `the portal filing table shows no GSTR-3B for ${periodLabel(p)}, and no later return is seen` };
  return { state: 'unseen', why: `GSTR-2A shows ${periodLabel(p)} not filed, which is normal for a quarterly filer; its ${periodLabel(q)} return is not in the data held` };
}

/** Edit distance of two GSTINs, stopped above 2. */
function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) { let d = 0; for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) d += 1; return d <= 2; }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < l.length; i += 1) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  return false;
}
/** "BOI" in our name for "BANK OF INDIA": the initials of the portal name stand as a word of ours. */
const initialsMatch = (ours: string, theirs: string) => {
  const w = theirs.toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
  const words = new Set(ours.toUpperCase().split(/[^A-Z]+/));
  const full = w.map((x) => x[0]).join('');
  const core = w.filter((x) => !/^(LTD|LIMITED|PVT|PRIVATE|LLP|CO|COMPANY)$/.test(x)).map((x) => x[0]).join('');
  return (full.length >= 3 && words.has(full)) || (core.length >= 3 && words.has(core));
};
/** Invoice copies asked for at first: if these carry an IRN the vendor e-invoices, and the rest need not be opened. */
const OPEN_FIRST = 5;
/** The note of the invoices behind them. */
export const LATER_NOTE = 'Only if the first ones carry no IRN';
/** Days between two dates of the same bill typed under another number. */
const ALIKE_DAYS = 45;
/** The longest run of digits of a bill number: "INV/2025-26/0042" and "42" share it. */
const digitsOf = (n: string | null | undefined) => (n ?? '').replace(/\d{2,4}\s*[-/]\s*\d{2,4}(?=\D|$)/g, ' ').split(/\D+/).map((x) => x.replace(/^0+/, '')).sort((a, b) => b.length - a.length)[0] ?? '';

interface Bag {
  gstin: string;
  names: { master?: string; books: string[]; twoB: string[]; twoA: string[]; imp: string[] };
  code: string | null;
  in2A: RecoDoc[];
  in2B: RecoDoc[];
  offsets2B: RecoDoc[];
  imp: ImportDocLite[];
  books: BookLite[];
  notIn2B: LedgerLite[];
  notInBooks: LedgerLite[];
  reco: RecoFinding[];
  inMaster: boolean;
}

const mostCommon = (xs: string[]): string | null => {
  const c = new Map<string, number>();
  for (const x of xs) if (x?.trim()) c.set(x.trim(), (c.get(x.trim()) ?? 0) + 1);
  let best: string | null = null;
  for (const [k, n] of c) if (best === null || n > (c.get(best) ?? 0)) best = k;
  return best;
};

export function assessVendors(input: VendorRiskInput): VendorRiskResult {
  const { fy, today } = input;
  const fyMonths = new Set(fyPeriods(fy));
  const bags = new Map<string, Bag>();
  const bag = (raw: string): Bag | null => {
    const g = normGstin(raw);
    if (!g) return null;
    let b = bags.get(g);
    if (!b) {
      b = { gstin: g, names: { books: [], twoB: [], twoA: [], imp: [] }, code: null, in2A: [], in2B: [], offsets2B: [], imp: [], books: [], notIn2B: [], notInBooks: [], reco: [], inMaster: false };
      bags.set(g, b);
    }
    return b;
  };
  for (const d of input.docs2B) { const b = d.ctin ? bag(d.ctin) : null; if (b) { b.in2B.push(d); if (d.supplierName) b.names.twoB.push(d.supplierName); } }
  for (const d of input.offsets2B ?? []) bags.get(normGstin(d.ctin))?.offsets2B.push(d);
  for (const d of input.docs2A) { const b = d.ctin ? bag(d.ctin) : null; if (b) { b.in2A.push(d); if (d.supplierName) b.names.twoA.push(d.supplierName); } }
  for (const d of input.importDocs) { const b = bag(d.gstin); if (b) { b.imp.push(d); if (d.name) b.names.imp.push(d.name); } }
  for (const d of input.books) { const b = bag(d.gstin); if (b) { b.books.push(d); if (d.name) b.names.books.push(d.name); } }
  for (const d of input.notIn2B) { const b = bag(d.gstin); if (b) { b.notIn2B.push(d); if (d.name) b.names.books.push(d.name); } }
  for (const d of input.notInBooks) { const b = bag(d.gstin); if (b) b.notInBooks.push(d); }
  for (const r of input.reco) { const b = bags.get(normGstin(r.ctin)); if (b) b.reco.push(r); }
  for (const m of input.master) {
    const b = bag(m.gstin);
    if (!b) continue;
    b.inMaster = true;
    if (m.name) b.names.master = m.name;
    if (m.code) b.code = m.code;
  }
  // The client's own GSTIN is not a vendor (an ISD or own-branch entry would be another GSTIN).
  const own = normGstin(input.client.gstin ?? '');
  if (own) bags.delete(own);

  const lookups = new Map((input.lookups ?? []).map((l) => [normGstin(l.gstin), l]));
  const viewMissing = input.lookups === null;
  const nowMs = Date.parse(input.now ?? '') || Date.parse(`${today}T18:29:59Z`);
  const lastErrors = new Map<string, LookupErrorLite>();
  for (const e of input.lookupErrors ?? []) {
    const g = normGstin(e.gstin);
    const cur = lastErrors.get(g);
    if (!cur || e.at > cur.at) lastErrors.set(g, e);
  }
  const runs = (input.runs ?? []).map((r) => summariseRun(r, nowMs));
  const runFor = (g: string) => runs.find((r) => r.run.gstins.includes(g)) ?? null;
  /** Why a GSTIN has no usable lookup, in words (after "Not retrieved — "). */
  const lookupGap = (g: string, check: GstinCheck): string => {
    if (viewMissing) return 'portal lookups are not set up yet (migration 20261127140000 not applied)';
    if (!check.valid) return 'not looked up: the GSTIN fails its check character';
    const err = lastErrors.get(g);
    const run = runFor(g);
    const failedWords = err ? `the portal lookup failed on ${dmy(err.at)}: ${(err.error || 'no reason recorded').slice(0, 200)}. Pull again, or upload a vendor lookup sheet` : null;
    if (run && (!err || run.run.requestedAt > err.at)) {
      const when = dmy(run.run.requestedAt);
      if (run.run.status === 'refused') return `the Pull of ${when} did not start (${run.run.stopReason || 'refused'})${failedWords ? `; earlier, ${failedWords}` : ''}`;
      if (run.stalled) return `the lookup run of ${when} stalled before this GSTIN (${run.run.status === 'planned' ? 'the extension never picked it up' : `last word ${dmyTime(run.run.heartbeatAt ?? run.run.requestedAt)}`}). Click Pull again`;
      if (RUN_OPEN.includes(run.run.status)) return `the lookup run of ${when} is still running (${run.run.stage || run.run.status})`;
      return `the lookup run of ${when} ${run.run.status === 'done' ? 'ended' : run.run.status} before this GSTIN${run.run.stopReason ? ` (${run.run.stopReason})` : ''}. Click Pull again`;
    }
    if (failedWords) return failedWords;
    if (runs[0]?.run.status === 'refused') return `the last Pull (${dmy(runs[0].run.requestedAt)}) did not start: ${runs[0].run.stopReason || 'refused'}`;
    return 'no portal lookup run yet. Click Pull (Search Taxpayer), or upload a vendor lookup sheet';
  };
  /** A field the lookup did not give. */
  const fieldGap = (lk: LookupLite) => (lk.source === 'manual_upload'
    ? `not in the uploaded sheet${lk.uploadFile ? ` (${lk.uploadFile})` : ''}`
    : `the portal page did not show this field (lookup of ${dmy(lk.lookedUpAt)})`);

  // IRP e-invoice status (vendor_einvoice_latest), its failures and runs.
  const einvMap = new Map((input.einvLookups ?? []).map((l) => [normGstin(l.gstin), l]));
  const einvErr = new Map<string, { at: string; error: string | null }>();
  for (const e of input.einvErrors ?? []) { const g = normGstin(e.gstin); const cur = einvErr.get(g); if (!cur || e.at > cur.at) einvErr.set(g, e); }
  const einvRuns = (input.einvRuns ?? []).map((r) => summariseRun(r, nowMs));
  const IRP_BAD = ['stalled', 'stopped', 'failed', 'refused'];
  const IRP_HOWTO = "not checked on the IRP yet: use Pull → Check e-invoice on IRP (extension 0.19.9), or the lookup sheet's 'E-invoice enabled from' / 'E-invoice exemption' columns";
  const irpSrcOf = (l: EinvLookupLite) => (l.source === 'manual_upload' ? `Firm record (${l.uploadFile || 'lookup sheet'}, ${dmy(l.lookedUpAt)})` : `IRP e-invoice status check (${dmy(l.lookedUpAt)})`);
  const irpRead = (g: string): IrpRead => {
    const l = einvMap.get(g) ?? null;
    const e = einvErr.get(g) ?? null;
    const nrI = (reason: string, src: string | null = null): IrpRead => ({ state: 'not_retrieved', text: nr(reason), checkedOn: l?.lookedUpAt ?? null, enabledOn: null, source: src });
    if (l && !(e && e.at > l.lookedUpAt)) {
      const src = irpSrcOf(l);
      if (l.status === 'not_found') return nrI(`the GSTIN was not found on the IRP (check of ${dmy(l.lookedUpAt)})`, src);
      if (l.enabled === true) return { state: 'enabled', text: `Enabled${l.enabledOn ? ` from ${dmy(l.enabledOn)}` : ''}${l.statusText ? ` ("${l.statusText}")` : ''} [${src}]`, checkedOn: l.lookedUpAt, enabledOn: isoDate(l.enabledOn ?? ''), source: src };
      if (l.enabled === false) return { state: 'not_enabled', text: `Not enabled${l.statusText ? ` ("${l.statusText}")` : ''} [${src}]`, checkedOn: l.lookedUpAt, enabledOn: null, source: src };
      if (l.exemption && l.source === 'manual_upload') return nrI(`the firm record of ${dmy(l.lookedUpAt)} gives the exempt class only, not the IRP status`, src);
      return nrI(`the ${l.source === 'manual_upload' ? 'firm record' : 'IRP check'} of ${dmy(l.lookedUpAt)} did not show the status${l.statusText ? ` ("${l.statusText}")` : ''}`, src);
    }
    if (input.einvLookups === null) return nrI('IRP e-invoice checks are not set up yet (vendor_einvoice_latest is missing)');
    const run = einvRuns.find((r) => r.run.gstins.includes(g)) ?? (einvRuns[0] && IRP_BAD.includes(einvRuns[0].shown) ? einvRuns[0] : null);
    const failed = e ? `the last IRP check failed on ${dmy(e.at)}: ${(e.error || 'no reason recorded').slice(0, 200)}` : null;
    if (run && (!e || run.run.requestedAt > e.at)) {
      const when = dmy(run.run.requestedAt);
      if (IRP_BAD.includes(run.shown)) return nrI(`the IRP check run of ${when} ${run.shown}${run.run.stopReason ? ` (${run.run.stopReason})` : ''} before this GSTIN. Use Pull → Check e-invoice on IRP again`);
      if (RUN_OPEN.includes(run.run.status)) return nrI(`the IRP check run of ${when} is still running (${run.run.stage || run.run.status})`);
    }
    if (failed) return nrI(`${failed}. Use Pull → Check e-invoice on IRP again, or the lookup sheet`);
    return nrI(IRP_HOWTO);
  };
  const priorBy = new Map<string, { fy: string; taxable: number; source: string }[]>();
  for (const p of input.priorPurchases ?? []) {
    const g = normGstin(p.gstin);
    if (!g || p.fy >= fy) continue;
    priorBy.set(g, [...(priorBy.get(g) ?? []), { fy: p.fy, taxable: p.taxable, source: p.source ?? `GSTR-2A / 2B of FY ${p.fy} (taxable value)` }]);
  }

  // Statement coverage, for sources and "not pulled" sentences.
  const ready = (s: '2A' | '2B') => input.statements.filter((x) => x.source === s && x.state === 'ready' && fyMonths.has(x.period));
  const pulledOn = (s: '2A' | '2B') => { const ds = ready(s).map((x) => x.pulledAt).filter((d): d is string => !!d).sort(); return ds[ds.length - 1] ?? null; };
  const src2A = ready('2A').length ? `GSTR-2A (portal pull, ${ready('2A').length} of 12 months, last pulled ${dmy(pulledOn('2A')) || 'date not recorded'})` : null;
  const src2B = ready('2B').length ? `GSTR-2B (portal pull, ${ready('2B').length} of 12 months, last pulled ${dmy(pulledOn('2B')) || 'date not recorded'})` : null;
  const twoBMissing = fyPeriods(fy).filter((p) => dueOn(p, 1, 14) <= today && !ready('2B').some((x) => x.period === p));
  const twoBSummaryOnly = input.statements.filter((x) => x.source === '2B' && x.state === 'incomplete' && fyMonths.has(x.period)).map((x) => x.period);
  const twoAShort = input.statements.filter((x) => x.source === '2A' && x.state === 'ready' && (x.failedSuppliers ?? 0) > 0 && fyMonths.has(x.period));
  const twoADue = fyPeriods(fy).filter((p) => dueOn(p, 1, 12) <= today);
  const twoAMissing = twoADue.filter((p) => !ready('2A').some((x) => x.period === p));
  /** Why 2A / 2B could not give a vendor's filing, in words. */
  const twoAGap = (inAny: boolean): string => (twoAMissing.length
    ? `GSTR-2A not pulled for ${listPeriods(twoAMissing)}. Pull fetches it`
    : inAny ? 'the vendor\'s 2A / 2B documents carry no filing flag' : 'the vendor is in none of the GSTR-2A / 2B pulled');
  const srcLedger = input.ledgerAsOf ? `Bills not in 2B / not in books ledger (as of ${periodLabel(input.ledgerAsOf)})` : null;
  const srcMaster = input.masterFile ? `Vendor master (upload${input.masterFile.fileName ? ` ${input.masterFile.fileName}` : ''}, ${dmy(input.masterFile.uploadedAt) || 'date not recorded'})` : null;
  const srcReco = input.recoPeriods.length ? `GSTR-2A vs 2B reconciliation (${plural(input.recoPeriods.length, 'month')})` : null;
  const srcCheck = `GSTIN check digit (computed ${dmy(today)})`;

  const allPans = new Map<string, string[]>();
  for (const g of bags.keys()) { const c = checkGstin(g); if (c.pan) allPans.set(c.pan, [...(allPans.get(c.pan) ?? []), g]); }

  const srcOwn = `Bills ledger as of ${input.ledgerAsOf ? periodLabel(input.ledgerAsOf) : 'the year end'} and the later months`;

  // The dates that bind the year.
  const y1 = fyStart(fy) + 1;
  const itcLimit = `${y1}-11-30`;
  const supplier3bLimit = `${y1}-09-30`;
  const itcOpen = today <= itcLimit;
  const fyEnd = `${y1}-03-31`;
  const inr0 = (n: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(n))}`;

  // Everything pulled, for evidence: filing flags per vendor, and every document by vendor and by number.
  const everyDoc = [...input.docs2B, ...input.docs2A, ...(input.nearDocs ?? [])];
  const filing = new Map<string, FilingEvidence>();
  const docsByVendor = new Map<string, RecoDoc[]>();
  const docsByNumber = new Map<string, RecoDoc[]>();
  for (const d of everyDoc) {
    if (!d.ctin || d.bucket === 'reversal') continue;
    const g = normGstin(d.ctin);
    let ev = filing.get(g);
    if (!ev) { ev = { g3: new Map(), g1: new Set() }; filing.set(g, ev); }
    if (d.supplier3bFiled !== null) ev.g3.set(d.statementPeriod, d.supplier3bFiled || ev.g3.get(d.statementPeriod) === true);
    if (d.supplierFiled && d.supplierPeriod && /^\d{2}\/\d{4}$/.test(d.supplierPeriod)) ev.g1.add(d.supplierPeriod);
    const own1 = docsByVendor.get(g); if (own1) own1.push(d); else docsByVendor.set(g, [d]);
    const no = normNo(d.number);
    if (no.length > 2) { const xs = docsByNumber.get(no); if (xs) xs.push(d); else docsByNumber.set(no, [d]); }
  }
  const pulledAt2A = new Map(input.statements.filter((x) => x.source === '2A').map((x) => [x.period, x.pulledAt]));
  const last2APull = pulledOn('2A');
  const grossTax = (d: RecoDoc) => d.igst + d.cgst + d.sgst + d.cess;
  const goodGstins = [...docsByVendor.keys()];
  const nameOf = (g: string) => mostCommon((docsByVendor.get(g) ?? []).map((d) => d.supplierName ?? '')) ?? lookups.get(g)?.tradeName ?? lookups.get(g)?.legalName ?? '';

  const decisions = latestDecisions(input.decisions ?? [], fy);
  const say = { rupees, dmy };
  const exemptBy = new Map((input.exemptions ?? []).map((e) => [normGstin(e.gstin), e]));
  const settledPoints = new Map<string, string>();
  /** "IRN seen on the invoice copies (Name, 31-Dec-2026: note)". */
  const answerWords = (d: DecisionLite) => (d.answer === 'withdrawn' ? '' : `${ANSWERS[d.answer].label} (${d.by ?? 'name not recorded'}, ${dmy(d.at)}${d.note ? `: ${d.note.replace(/[.;\s]+$/, '')}` : ''})`);

  const rows: VendorRow[] = [];
  const needLookup = new Set<string>();
  for (const b of bags.values()) {
    const check = checkGstin(b.gstin);
    const lk = lookups.get(b.gstin) ?? null;
    const fromUpload = lk?.source === 'manual_upload';
    const lkSrc = !lk ? '' : fromUpload ? `Uploaded sheet (${lk.uploadFile || 'file name not recorded'}, ${dmy(lk.lookedUpAt)})` : `GST portal Search Taxpayer (${dmy(lk.lookedUpAt)})`;
    const gap = lk ? '' : lookupGap(b.gstin, check);
    const errLast = lastErrors.get(b.gstin);
    const lookupFailed = !!errLast && (!lk || errLast.at > lk.lookedUpAt);
    const findings: Finding[] = [];
    const toCheck: DocToCheck[] = [];
    const settled = new Map<CheckName, string[]>(CHECKS.map((c) => [c, []]));
    const ok = (c: CheckName, text: string) => settled.get(c)!.push(text);
    const add = (code: FindingCode, level: Finding['level'], detail: string, action: string, source: string, tax: number, on: Finding['on'] = 'documents') => findings.push({ code, level, detail, action, source, tax: r2(Math.max(0, tax)), on });
    const remarks: string[] = [];
    const sources = new Set<string>();
    if (b.in2A.length && src2A) sources.add(src2A);
    if (b.in2B.length && src2B) sources.add(src2B);
    if (b.imp.length) sources.add('Import 2B');
    if (b.books.length) sources.add('Books register');
    if ((b.notIn2B.length || b.notInBooks.length) && srcLedger) sources.add(srcLedger);
    if (b.reco.length && srcReco) sources.add(srcReco);
    if (b.inMaster && srcMaster) sources.add(srcMaster);
    if (lk) sources.add(lkSrc);
    sources.add(srcCheck);

    // Documents, each once: the 2B copy first, then the 2A's; an IRN on either copy (or on Import 2B's) counts.
    const byKey = new Map<string, RecoDoc>();
    const irnOf = new Map<string, string>();
    const keyOf = (d: RecoDoc) => `${d.family}|${normNo(d.number)}|${d.isAmendment ? 'A' : ''}`;
    for (const d of [...b.in2B, ...b.in2A]) {
      if (d.bucket === 'reversal') continue;
      const k = keyOf(d);
      if (!byKey.has(k)) byKey.set(k, d);
      if (d.irn) irnOf.set(k, d.irn);
    }
    const impIrn = new Map(b.imp.filter((d) => d.irn).map((d) => [normNo(d.number), d.irn as string]));
    const docs = [...byKey.values()].map((d) => { const irn = d.irn ?? irnOf.get(keyOf(d)) ?? impIrn.get(normNo(d.number)) ?? null; return irn === d.irn ? d : { ...d, irn }; });
    // docTax already carries a credit note's minus sign.
    const itc2B = r2([...b.in2B, ...b.offsets2B].filter((d) => d.bucket === 'available').reduce((s, d) => s + docTax(d), 0));
    const booksTax = r2(b.books.reduce((s, d) => s + d.tax, 0));
    const itc = b.in2B.some((d) => d.bucket === 'available') ? itc2B : booksTax;
    const ledgerTax = r2(b.notIn2B.reduce((s, d) => s + d.tax, 0));
    const datedDocs = [
      ...docs.filter((d) => d.date).map((d) => ({ number: d.number, date: d.date as string, tax: docTax(d), from: d.source === '2B' ? 'GSTR-2B' : 'GSTR-2A' })),
      ...b.books.filter((d) => isoDate(d.date) && !docs.some((x) => normNo(x.number) === normNo(d.number))).map((d) => ({ number: d.number ?? '', date: isoDate(d.date) as string, tax: d.tax, from: 'books' })),
    ];
    const lastDoc = datedDocs.map((d) => d.date).sort().pop() ?? null;
    const list = (code: FindingCode, level: Conclusion, xs: { number: string; date: string | null; tax: number }[], note: string) => { for (const x of xs) toCheck.push({ code, level, number: x.number, date: x.date, tax: r2(x.tax), note }); };
    const ev = filing.get(b.gstin) ?? { g3: new Map<string, boolean>(), g1: new Set<string>() };

    // ── 1. GSTIN and name ───────────────────────────────────────────────────
    const invalidTax = booksTax || ledgerTax || r2(b.imp.reduce((s, d) => s + d.tax, 0));
    if (!check.valid) {
      // Look for the right one: the same bill under a good GSTIN, else a GSTIN one or two characters away.
      const bills = [...b.notIn2B, ...b.books];
      const byBill = bills.flatMap((x) => (docsByNumber.get(normNo(x.number)) ?? []).filter((d) => Math.abs(grossTax(d) - x.tax) <= 1 && x.tax > 1)).map((d) => normGstin(d.ctin))[0];
      const guess = byBill ?? goodGstins.find((g) => near(g, b.gstin)) ?? null;
      const looksLikeBill = /[/\\]/.test(b.gstin) || (b.gstin.length < 13 && /\d/.test(b.gstin));
      add('INVALID_GSTIN', invalidTax >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor',
        `GSTIN ${check.problem}${guess ? `; the right one is most likely ${guess}${nameOf(guess) ? ` (${nameOf(guess)})` : ''}, ${byBill ? 'which reported the same bill number and tax' : 'which differs by a character or two and is in the pulled 2A / 2B'}` : looksLikeBill ? '; it reads like a bill number typed in the GSTIN column' : ''}`,
        guess ? `Correct the GSTIN in the books to ${guess} after a look at the bill` : 'Correct the GSTIN in the books from the bill',
        srcCheck, invalidTax, 'bills');
    } else if (check.kind === 'tds' || check.kind === 'tcs' || /deductor|collector/i.test(lk?.taxpayerType ?? '')) {
      const t = Math.max(itc, ledgerTax);
      const what = check.kind === 'tds' || check.kind === 'tcs' ? GSTIN_KIND_LABEL[check.kind] : `the portal shows taxpayer type "${lk?.taxpayerType}"`;
      if (t >= MATERIAL_FLOOR) add('TDS_TCS_REGISTRATION', 'Your decision', `${what}, and tax ${rupees(t)} is booked against it`, "Take the vendor's supplier GSTIN from the bill and correct the books: a TDS / TCS registration makes no supplies", check.kind === 'tds' || check.kind === 'tcs' ? srcCheck : lkSrc, t, itc > 0 ? 'documents' : 'bills');
      else ok('GSTIN and name', `${what}; no ITC on it`);
    } else {
      ok('GSTIN and name', check.kind === 'normal' ? 'GSTIN passes its check character' : `GSTIN passes its check character (${GSTIN_KIND_LABEL[check.kind]})`);
    }
    const portalName = lk?.legalName || lk?.tradeName || null;
    const ourName = b.names.master || mostCommon(b.names.books) || null;
    const twoABName = mostCommon(b.names.twoB) ?? mostCommon(b.names.twoA);
    if (check.valid && ourName && (portalName || twoABName)) {
      const theirs = [lk?.legalName, lk?.tradeName, twoABName].filter((x): x is string => !!x);
      const sim = Math.max(...theirs.map((x) => nameSimilarity(ourName, x)));
      if (sim >= NAME_MATCH_MIN) ok('GSTIN and name', 'name agrees with the GST record');
      else if (theirs.some((x) => initialsMatch(ourName, x))) ok('GSTIN and name', `"${ourName}" is short for "${theirs[0]}"`);
      else {
        // The same bill numbers reported under this GSTIN prove it is the right vendor under another name.
        const bills = [...b.books.map((x) => normNo(x.number)), ...b.notIn2B.map((x) => normNo(x.number))].filter(Boolean);
        const hit = bills.filter((n) => docs.some((d) => normNo(d.number) === n)).length;
        const t = Math.max(booksTax, ledgerTax);
        if (hit) ok('GSTIN and name', `named "${ourName}" in the books and "${theirs[0]}" on the portal, but ${plural(hit, 'booked bill')} stand${hit === 1 ? 's' : ''} under this GSTIN in 2A / 2B: same vendor`);
        else add('NAME_MISMATCH', t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor', `The books say "${ourName}", the GST record says "${theirs[0]}"${lk?.tradeName && lk.tradeName !== theirs[0] ? ` / "${lk.tradeName}"` : ''}, and none of the booked bills is under this GSTIN in 2A / 2B`,
          'Look at one bill: if the GSTIN on it is another, correct the books; if it is this one, only the name needs correcting', lk ? lkSrc : src2B ?? src2A ?? 'GSTR-2A / 2B', t, 'bills');
      }
    }

    // ── 2. Registration ─────────────────────────────────────────────────────
    let regState: VendorRow['regState'] = 'unknown';
    let ended: EndedRegistration | null = null;
    const cancelled2A = b.in2A.map((d) => d.supplierCancelledFrom).filter((d): d is string => !!d).sort()[0] ?? null;
    const cancelled2AFrom = cancelled2A ? b.in2A.find((d) => d.supplierCancelledFrom === cancelled2A)?.statementPeriod ?? null : null;
    const twoAOn = b.in2A.map((d) => pulledAt2A.get(d.statementPeriod)).filter((d): d is string => !!d).sort().pop() ?? null;
    if (!check.valid) { /* the GSTIN itself is the point */ } else if (lk?.status === 'not_found') {
      regState = 'not_found';
      const t = Math.max(itc, ledgerTax);
      add('NOT_FOUND_ON_PORTAL', t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor', 'The portal search answered that no taxpayer holds this GSTIN', "Compare the GSTIN with the bill and the vendor's registration certificate; no ITC on it until a registered GSTIN is confirmed", lkSrc, t, itc > 0 ? 'documents' : 'bills');
    } else {
      const st = lk?.regStatus ?? '';
      regState = lk ? (/cancel/i.test(st) ? 'cancelled' : /suspend/i.test(st) ? 'suspended' : /\bactive/i.test(st) && !/inactive/i.test(st) ? 'active' : 'other') : cancelled2A ? 'cancelled' : 'unknown';
      const effective = lk ? isoDate(lk.cancelDate ?? '') : cancelled2A;
      const regSrc = lk ? lkSrc : `${src2A ?? 'GSTR-2A'}: cancellation date in the ${periodLabel(cancelled2AFrom ?? '')} statement`;
      if (regState === 'cancelled' || regState === 'suspended') {
        const word = regState === 'cancelled' ? 'Cancelled' : 'Suspended';
        const after = effective ? datedDocs.filter((d) => d.date >= effective) : [];
        const net = r2(after.reduce((s, d) => s + d.tax, 0));
        ended = { status: st || 'Cancelled', from: effective, reason: lk?.cancelReason || null, source: regSrc, lastDoc, after: effective ? { count: after.length, tax: net } : null };
        const filedAfter = effective ? docs.map((d) => d.supplierFiledOn).filter((d): d is string => !!d && d > effective).sort().pop() ?? null : null;
        if (!effective) {
          add('STATUS_OTHER', itc >= MATERIAL_FLOOR ? 'Pull needed' : 'Monitor', `${word}, and the effective date was not shown`, 'Pull the vendor again; the date decides which invoices are touched', regSrc, itc);
        } else if (net >= 1) {
          const lvl = net >= MATERIAL_FLOOR ? 'Act now' : 'Monitor';
          const facts = `${word} from ${dmy(effective)}; ${plural(after.length, 'document')} dated on or after it, net tax ${rupees(net)}${filedAfter ? `. The portal still accepted its GSTR-1 on ${dmy(filedAfter)}, so the ${regState === 'cancelled' ? 'order came later with a past date' : 'suspension was recorded later'}` : ''}`;
          if (regState === 'cancelled') add('CANCELLED_AFTER', lvl, facts, `Keep ${inr0(net)} out of ITC, or reverse it if it was claimed (interest under s.50(3) only on credit actually used), unless the vendor shows a revocation. To defend it: the cancellation order, proof of delivery and payment, and the vendor's GSTR-3B (a past-dated cancellation alone does not defeat ITC; unpaid tax does)`, regSrc, net);
          else add('SUSPENDED_INVOICES', lvl, facts, `Hold ${inr0(net)} of ITC: a suspended person may not issue a tax invoice (rule 21A(3)). Release it when the vendor shows the revocation and its revised invoices (rule 21A(5))`, regSrc, net);
          list(regState === 'cancelled' ? 'CANCELLED_AFTER' : 'SUSPENDED_INVOICES', lvl, after, `Dated on or after ${dmy(effective)} (${regState})`);
        } else if (after.length) ok('Registration', `${word.toLowerCase()} from ${dmy(effective)}; the ${plural(after.length, 'document')} after it net to nil (credit notes), so no ITC turns on it`);
        else if (regState === 'cancelled') ok('Registration', `cancelled from ${dmy(effective)}, after ${lastDoc ? `the last document of the year (${dmy(lastDoc)})` : 'the purchases of the year'}: invoices issued while registered stand`);
        else {
          ok('Registration', `suspended from ${dmy(effective)}, after ${lastDoc ? `the last document of the year (${dmy(lastDoc)})` : 'the purchases of the year'}`);
          if (itc >= MATERIAL_TAX) add('SUSPENDED', 'Monitor', `Suspended from ${dmy(effective)}, after the year's documents. A suspension can end in a cancellation with a past date, which would reach this ITC`, 'Nothing now. Book no new purchase with tax from this GSTIN, and pull it again next quarter', regSrc, itc);
        }
      } else if (regState === 'other') add('STATUS_OTHER', itc >= MATERIAL_FLOOR ? 'Pull needed' : 'Monitor', `The portal shows the status "${st || 'blank'}"`, 'Pull the vendor again', lkSrc, itc);
      else if (regState === 'active') {
        ok('Registration', `Active on ${dmy(lk!.lookedUpAt)}`);
        if (cancelled2A) remarks.push(`GSTR-2A of ${periodLabel(cancelled2AFrom ?? '')} showed a cancellation date ${dmy(cancelled2A)}; the portal now shows Active (revoked).`);
        const age = daysBetween(isoDate(lk!.lookedUpAt) ?? today, today);
        const covers = lastDoc && (isoDate(lk!.lookedUpAt) ?? '') > fyEnd;
        if (age > STALE_LOOKUP_DAYS && !covers && itc >= MATERIAL_FLOOR) { add('STALE_LOOKUP', 'Pull needed', `Looked up ${age} days ago, and the year is still open`, 'Pull again', lkSrc, itc); }
      }
      // Not looked up: the portal's own 2A carries a cancelled supplier's date, so its silence after the year is evidence.
      if (!lk) {
        const t = Math.max(itc, ledgerTax);
        const twoASays = !cancelled2A && twoAOn && (twoAOn > fyEnd || daysBetween(twoAOn, today) <= STALE_LOOKUP_DAYS);
        if (cancelled2A) { /* judged above on 2A's date */ } else if (twoASays && t < MATERIAL_TAX) ok('Registration', `not looked up, but GSTR-2A pulled on ${dmy(twoAOn)} carries no cancellation date for it (the portal prints one for a cancelled supplier)`);
        else if (t < MATERIAL_FLOOR) ok('Registration', `not looked up; the ITC is under ${inr0(MATERIAL_FLOOR)}`);
        else { add('NO_LOOKUP', 'Pull needed', `Not looked up: ${gap.split('. ')[0]}${twoASays ? `. GSTR-2A pulled on ${dmy(twoAOn)} shows no cancellation` : ''}`, 'Pull (Search Taxpayer); nothing to ask the vendor', '-', t, itc > 0 ? 'documents' : 'bills'); needLookup.add(b.gstin); }
      }
      // Registered only after the invoice.
      const regFrom = lk ? isoDate(lk.regDate ?? '') : null;
      const early = regFrom ? datedDocs.filter((d) => d.date < regFrom && d.tax > 0) : [];
      const earlyTax = r2(early.reduce((s, d) => s + d.tax, 0));
      if (early.length) {
        const lvl = earlyTax >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor';
        add('BEFORE_REGISTRATION', lvl, `Registered from ${dmy(regFrom)}, and ${plural(early.length, 'document')} (tax ${rupees(earlyTax)}) carr${early.length === 1 ? 'ies' : 'y'} an earlier date`, 'Look at the bill: tax charged before registration is ITC only on a revised invoice issued within a month of the certificate (s.31(3)(a))', lkSrc, earlyTax);
        list('BEFORE_REGISTRATION', lvl, early, `Dated before the registration (${dmy(regFrom)})`);
      }
    }

    // ── 3. Scheme ───────────────────────────────────────────────────────────
    let composition: YesNo = 'Not known yet';
    if (lk?.status === 'ok' && lk.taxpayerType) {
      composition = /composition/i.test(lk.taxpayerType) ? 'Yes' : 'No';
      if (composition === 'Yes') {
        const taxed = docs.filter((d) => docTax(d) > 0 && !d.reverseCharge);
        const t = r2(taxed.length ? taxed.reduce((s, d) => s + docTax(d), 0) : booksTax);
        if (t > 0) {
          const lvl = t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor';
          add('COMPOSITION_TAX_CHARGED', lvl, `The portal shows "${lk.taxpayerType}" today, and ${taxed.length ? `${plural(taxed.length, 'document')} in 2A / 2B` : 'the books'} carry tax ${rupees(t)}. The portal does not give the date it opted in`,
            'Ask the vendor only for the date it moved to composition: tax on invoices before that date stands, tax after it is not ITC and is reversed', lkSrc, t, taxed.length ? 'documents' : 'bills');
          list('COMPOSITION_TAX_CHARGED', lvl, taxed.map((d) => ({ number: d.number, date: d.date, tax: docTax(d) })), 'Tax charged; the vendor is now a composition taxpayer');
        } else ok('Scheme', 'composition taxpayer, and no tax was charged');
      } else ok('Scheme', `${lk.taxpayerType} taxpayer, not composition`);
    } else if (docs.some((d) => docTax(d) > 0)) ok('Scheme', 'it reports taxed invoices in GSTR-1, which a composition taxpayer does not file');

    // ── 4. GSTR-1 ───────────────────────────────────────────────────────────
    const effectiveIso = regState === 'cancelled' ? isoDate(lk?.cancelDate ?? '') : null;
    const filingUpTo = effectiveIso && effectiveIso < today ? effectiveIso : today;
    const f1 = lk ? analyseFilings(lk.filings, fy, filingUpTo, 'GSTR1') : null;
    const f3 = lk ? analyseFilings(lk.filings, fy, filingUpTo, 'GSTR3B') : null;
    const filingText = (fa: FilingAnalysis | null, name: string): string | null => {
      if (!fa || fa.state === 'no_data') return null;
      const parts = [`Filed ${fa.filed.length} of ${fa.due.length} due (${fa.quarterly ? 'quarterly' : 'monthly'})`];
      if (fa.missing.length) parts.push(`not in the table: ${listPeriods(fa.missing)}`);
      if (fa.late.length) parts.push(`${fa.late.length} late`);
      return `${parts.join('; ')} [${name}, ${lkSrc}]`;
    };
    const filedPeriods = new Set(docs.filter((d) => d.supplierFiled && d.supplierPeriod).map((d) => d.supplierPeriod as string));
    const lastFiled2AB = docs.map((d) => d.supplierFiledOn).filter((d): d is string => !!d).sort().pop() ?? null;
    const notFiled = b.reco.filter((r) => r.reason === 'NOT_FILED_BY_SUPPLIER');
    if (notFiled.length) {
      const t = r2(notFiled.reduce((s, r) => s + r.tax, 0));
      if (itcOpen) add('NOT_FILED_GSTR1', t >= MATERIAL_TAX ? 'Your decision' : 'Monitor', `${plural(notFiled.length, 'document')} saved but not filed (${listPeriods(notFiled.map((r) => r.period))}), tax ${rupees(t)}`, `Ask the vendor to file its GSTR-1 / IFF before ${dmy(itcLimit)}; claim the ITC when the invoices reach a 2B`, srcReco ?? 'GSTR-2A', t);
      else add('NOT_FILED_GSTR1', 'Monitor', `${plural(notFiled.length, 'document')} saved but never filed (${listPeriods(notFiled.map((r) => r.period))}), tax ${rupees(t)}; the ${dmy(itcLimit)} limit has passed`, 'No ITC can come now: see that none was claimed', srcReco ?? 'GSTR-2A', t);
    } else if (filedPeriods.size) ok('GSTR-1', `filed for each of the ${plural(filedPeriods.size, 'period')} with your invoices`);
    const lateDocs = b.reco.filter((r) => r.reason === 'IN_LATER_2B' || r.reason === 'EXPECTED_NEXT_2B' || r.reason === 'EARLIER_PERIOD');
    if (lateDocs.length) ok('GSTR-1', `${plural(lateDocs.length, 'document')} reported late and in a later 2B: a matter of timing, the ITC is taken in that month`);

    // ── 5. GSTR-3B and rule 37A ─────────────────────────────────────────────
    const noItc = new Set(docs.filter((d) => d.bucket === 'not_available').map(keyOf));
    const docPeriods = new Map<string, RecoDoc[]>();
    for (const d of b.in2A.length ? b.in2A.filter((x) => x.bucket !== 'reversal') : []) docPeriods.set(d.statementPeriod, [...(docPeriods.get(d.statementPeriod) ?? []), d]);
    const table = f3 && f3.state === 'ok' ? { filed: new Set(f3.filed), missing: new Set(f3.missing.filter((p) => f3.filed.some((x) => pIdx(x) < pIdx(p)) || (f1?.filed ?? []).includes(p) || (f1?.filed ?? []).includes(quarterEnd(p)))) } : null;
    const judged = [...docPeriods.keys()].sort((x, y) => pIdx(x) - pIdx(y)).filter((p) => ev.g3.has(p) || table).map((p) => ({ p, j: judge3B(p, ev, table), xs: docPeriods.get(p)! }));
    const taxOfPeriod = (x: { xs: RecoDoc[] }) => x.xs.filter((d) => !noItc.has(keyOf(d)) && !d.reverseCharge).reduce((s, d) => s + docTax(d), 0);
    const pending = judged.filter((x) => x.j.state === 'pending');
    const unseen = judged.filter((x) => x.j.state === 'unseen');
    const filed3 = judged.filter((x) => x.j.state === 'filed');
    const reversals = b.in2B.filter((d) => d.bucket === 'reversal');
    if (pending.length) {
      const t = r2(pending.reduce((s, x) => s + taxOfPeriod(x), 0));
      const seenOn = pending.map((x) => pulledAt2A.get(quarterEnd(x.p)) ?? pulledAt2A.get(x.p)).filter((d): d is string => !!d).sort()[0] ?? (lk ? isoDate(lk.lookedUpAt) : null);
      const facts = `${listPeriods(pending.map((x) => x.p))}: ${pending[0].j.why}${seenOn ? ` (as of ${dmy(seenOn)})` : ''}; ITC on its invoices of the period ${rupees(t)}`;
      if (t < 1) ok('GSTR-3B (rule 37A)', `not filed for ${listPeriods(pending.map((x) => x.p))}, but no ITC of yours is in ${pending.length === 1 ? 'that period' : 'those periods'}`);
      else if (today > supplier3bLimit && seenOn && seenOn > supplier3bLimit) {
        const lvl = t >= MATERIAL_FLOOR ? 'Act now' : 'Monitor';
        add('RULE_37A_DUE', lvl, facts, `Reverse ${inr0(t)} in Table 4(B)(2) unless it is already reversed: ${today > `${y1}-11-30` ? `it was due in a GSTR-3B filed by ${dmy(`${y1}-11-30`)}, so interest under s.50 now runs` : `due in a GSTR-3B filed by ${dmy(`${y1}-11-30`)}`}. Take it back in 4(A)(5) once the vendor files`, src2A ?? lkSrc, t);
        list('RULE_37A_DUE', lvl, pending.flatMap((x) => x.xs.filter((d) => !noItc.has(keyOf(d)) && !d.reverseCharge)).map((d) => ({ number: d.number, date: d.date, tax: docTax(d) })), "Vendor's GSTR-3B of the period not filed (rule 37A)");
      } else if (today > supplier3bLimit) { add('FILING_UNSEEN', t >= MATERIAL_FLOOR ? 'Pull needed' : 'Monitor', `${facts}; the data is older than ${dmy(supplier3bLimit)}, the date that counts`, "Pull the year's GSTR-2A again: it shows whether the return was filed since", src2A ?? lkSrc, t); if (t >= MATERIAL_FLOOR) needLookup.add(b.gstin); }
      else add('GSTR3B_PENDING', t >= MATERIAL_TAX ? 'Your decision' : 'Monitor', facts, `Ask the vendor to file by ${dmy(supplier3bLimit)}; if it does not, reverse ${inr0(t)} by ${dmy(`${y1}-11-30`)} (rule 37A)`, src2A ?? lkSrc, t);
    }
    if (unseen.length) {
      const t = r2(unseen.reduce((s, x) => s + taxOfPeriod(x), 0));
      if (t < 1) ok('GSTR-3B (rule 37A)', `no ITC turns on ${listPeriods(unseen.map((x) => x.p))}`);
      else {
        const lvl = t >= MATERIAL_TAX ? 'Pull needed' : 'Monitor';
        add('FILING_UNSEEN', lvl, `${listPeriods(unseen.map((x) => x.p))}: ${unseen[0].j.why}; ITC on its invoices of the period ${rupees(t)}`,
          lvl === 'Pull needed' ? "Pull (Search Taxpayer): it reads the vendor's filing table" : 'Nothing now: the next Pull reads the filing table', src2A ?? 'GSTR-2A', t);
        if (lvl === 'Pull needed') needLookup.add(b.gstin);
      }
    }
    if (filed3.length) {
      const infer = filed3.filter((x) => /39\(10\)|59\(6\)/.test(x.j.why));
      const qtr = filed3.filter((x) => /quarterly/.test(x.j.why)).length;
      ok('GSTR-3B (rule 37A)', `filed for ${plural(filed3.length, 'month')} with your invoices${qtr ? ` (quarterly filer: ${plural(qtr, 'month')} read by the quarter's return)` : ''}${infer.length ? `; ${infer.length === filed3.length ? 'read' : `${infer.length} of them read`} from a later return: ${infer[0].j.why}` : ''}`);
    } else if (!judged.length && docs.length) ok('GSTR-3B (rule 37A)', 'GSTR-2A holds no filing flag for it');
    if (reversals.length) {
      const t = r2(Math.abs(reversals.reduce((s, d) => s + grossTax(d), 0)));
      add('RULE_37A_REVERSAL', t >= MATERIAL_FLOOR ? 'Act now' : 'Monitor', `${plural(reversals.length, 'entry', 'entries')} in the 2B of ${listPeriods(reversals.map((d) => d.statementPeriod))}, tax ${rupees(t)}`, 'See that Table 4(B)(2) of that month carries it; take it back once the vendor files its GSTR-3B', src2B ?? 'GSTR-2B', t);
    }

    // ── 6. Books and 2B ─────────────────────────────────────────────────────
    const notAvail = b.in2B.filter((d) => d.bucket === 'not_available');
    if (notAvail.length) {
      const byPos = notAvail.filter((d) => d.itcReason === 'P').length;
      ok('Books and 2B', `${plural(notAvail.length, 'document')} (tax ${rupees(notAvail.reduce((s, d) => s + docTax(d), 0))}) already kept out of ITC by the 2B${byPos === notAvail.length ? ": place of supply is the vendor's own State, as for a hotel stay" : ''}`);
    }
    const valueDiff = b.reco.filter((r) => r.reason === 'VALUE_DIFFERENCE');
    if (valueDiff.length) add('VALUE_DIFFERENCE', 'Monitor', `${plural(valueDiff.length, 'document')} in ${listPeriods(valueDiff.map((r) => r.period))}`, 'Claim what the 2B shows', srcReco ?? 'GSTR-2A vs 2B', 0);

    // Bills open as Not in 2B at the year end, each looked for.
    let openTax = 0;
    if (b.notIn2B.length) {
      const mine = docsByVendor.get(b.gstin) ?? [];
      const closed: LedgerLite[] = [];
      const found: { x: LedgerLite; note: string }[] = [];
      const other: { x: LedgerLite; note: string; to: string }[] = [];
      const missing: LedgerLite[] = [];
      const usedDocs = new Set<RecoDoc>();
      const bookedNos = new Set(b.books.map((x) => normNo(x.number)).filter(Boolean));
      const where = (d: RecoDoc) => `${d.source} of ${periodLabel(d.statementPeriod)}`;
      for (const x of b.notIn2B) {
        if (x.closedIn) { closed.push(x); continue; }
        const n = normNo(x.number);
        const free = mine.filter((d) => !usedDocs.has(d) && d.family !== 'CN');
        const exact = n ? free.filter((d) => normNo(d.number) === n).sort((p, q) => +(p.source === '2A') - +(q.source === '2A'))[0] : undefined;
        const dg = digitsOf(x.number);
        const on = isoDate(x.date ?? '');
        // The same tax recurs every month on a rent or a retainer: another number is the same bill only by its date, or by its own digits near that date; never a document another booked bill holds.
        const alike = exact ? undefined : free.find((d) => x.tax > 1 && !bookedNos.has(normNo(d.number)) && ((!!on && d.date === on && Math.abs(grossTax(d) - x.tax) <= 1)
          || (dg.length >= 2 && digitsOf(d.number) === dg && Math.abs(grossTax(d) - x.tax) <= 2 && (!on || !d.date || Math.abs(daysBetween(d.date, on)) <= ALIKE_DAYS))));
        const elsewhere = exact || alike || n.length <= 2 || x.tax <= 1 ? undefined : (docsByNumber.get(n) ?? []).find((d) => normGstin(d.ctin) !== b.gstin && Math.abs(grossTax(d) - x.tax) <= 1);
        if (exact) { usedDocs.add(exact); found.push({ x, note: `in ${where(exact)}${Math.abs(grossTax(exact) - x.tax) > 2 ? `, with tax ${rupees(grossTax(exact))} against ${rupees(x.tax)} in the books` : ', same tax'}` }); }
        else if (alike) { usedDocs.add(alike); found.push({ x, note: `in ${where(alike)} as number ${alike.number} dated ${dmy(alike.date)}, same tax` }); }
        else if (elsewhere) other.push({ x, note: `in ${where(elsewhere)} under ${normGstin(elsewhere.ctin)}${elsewhere.supplierName ? ` (${elsewhere.supplierName})` : ''}, same number and tax`, to: normGstin(elsewhere.ctin) });
        else missing.push(x);
      }
      const sum = (xs: LedgerLite[]) => r2(xs.reduce((s, x) => s + x.tax, 0));
      const bill = (x: LedgerLite) => ({ number: x.number ?? '', date: isoDate(x.date ?? ''), tax: x.tax });
      openTax = r2(sum(b.notIn2B) - sum(closed));
      if (closed.length) ok('Books and 2B', `${plural(closed.length, 'bill')} open at the year end (tax ${rupees(sum(closed))}) ${closed.length === 1 ? 'was' : 'were'} reclaimed since (${[...new Set(closed.map((x) => x.closedIn))].slice(0, 3).join(', ')})`);
      if (found.length) {
        const t = sum(found.map((f) => f.x));
        const lvl = t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor';
        add('BILLS_FOUND', lvl, `${plural(found.length, 'bill')} (tax ${rupees(t)}) still open as not in 2B ${found.length === 1 ? 'is' : 'are'} in the data pulled: ${found[0].x.number || 'one bill'} is ${found[0].note}`, 'Confirm the pair and link it on Import 2B (Reclaim), if the ITC was not taken already', srcOwn, t, 'bills');
        for (const f of found) list('BILLS_FOUND', lvl, [bill(f.x)], f.note);
      }
      if (other.length) {
        const t = sum(other.map((f) => f.x));
        const lvl = t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor';
        add('BILLS_OTHER_GSTIN', lvl, `${plural(other.length, 'bill')} (tax ${rupees(t)}): ${other[0].x.number} is ${other[0].note}`, `Correct the GSTIN in the books to ${[...new Set(other.map((o) => o.to))].slice(0, 2).join(', ')} after a look at the bill, then link it on Import 2B`, srcOwn, t, 'bills');
        for (const f of other) list('BILLS_OTHER_GSTIN', lvl, [bill(f.x)], f.note);
      }
      if (missing.length) {
        const t = sum(missing);
        const share = booksTax > 0 ? t / booksTax : 0;
        const lvl = t >= MATERIAL_TAX || (t >= MATERIAL_FLOOR && share >= MATERIAL_SHARE) ? 'Your decision' : 'Monitor';
        const files = ev.g1.size > 0;
        add('BILLS_NOT_REPORTED', lvl, `${plural(missing.length, 'bill')} (tax ${rupees(t)}) ${missing.length === 1 ? 'is' : 'are'} in no GSTR-2A / 2B pulled, by number, by amount and date, or under another GSTIN; ${files ? 'the vendor files GSTR-1 and left them out' : 'no GSTR-1 of this vendor is seen at all'}`,
          itcOpen ? `Send the vendor the bill list and ask it to report them by ${dmy(itcLimit)}; no ITC until then` : `The vendor could report them only up to ${dmy(itcLimit)}, so this ITC will not come: recover ${inr0(t)} from the vendor or charge it off, and see that it stays reversed`, srcOwn, t, 'bills');
        list('BILLS_NOT_REPORTED', lvl, missing.map(bill), 'In no 2A / 2B pulled');
      }
    } else if (b.in2B.length && input.ledgerAsOf) ok('Books and 2B', 'no bill of it was open as not in 2B at the year end');
    if (check.valid && !docs.length && !b.in2B.length && booksTax > 0 && !b.notIn2B.length) {
      if (twoBMissing.length || !ready('2B').length) add('BOOKS_2B_NOT_PULLED', booksTax >= MATERIAL_FLOOR ? 'Pull needed' : 'Monitor', `The books show tax ${rupees(booksTax)}; GSTR-2B of ${listPeriods(twoBMissing)} is not pulled`, 'Pull: it fetches the months missing', `Books register; ${src2B ?? 'no GSTR-2B pulled'}`, booksTax, 'bills');
      else add('BOOKS_NOT_IN_2B', booksTax >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor', `The books show tax ${rupees(booksTax)} on ${plural(b.books.length, 'entry', 'entries')}; the vendor is in none of the ${ready('2B').length} GSTR-2B of the year`, itcOpen ? `Check the GSTIN on the bill, then ask the vendor to report it by ${dmy(itcLimit)}` : 'Check the GSTIN on the bill; if it is right, this ITC cannot come any more: see that it was not claimed', `Books register; ${src2B}`, booksTax, 'bills');
    }
    const openNib = b.notInBooks.filter((x) => !x.closedIn);
    const nibTax = r2(openNib.reduce((s, d) => s + d.tax, 0));
    if (b.notInBooks.length > openNib.length) ok('Books and 2B', `${plural(b.notInBooks.length - openNib.length, 'document')} not booked at the year end ${b.notInBooks.length - openNib.length === 1 ? 'was' : 'were'} booked since`);
    if (openNib.length && nibTax >= 1) {
      if (itcOpen && nibTax >= MATERIAL_TAX) add('NOT_IN_BOOKS', 'Your decision', `${plural(openNib.length, 'document')} in 2B not booked, tax ${rupees(nibTax)}`, `Book and claim by ${dmy(itcLimit)}, or mark why not (blocked, not received, not ours)`, srcOwn, nibTax);
      else add('NOT_IN_BOOKS', 'Monitor', `${plural(openNib.length, 'document')} in 2B not booked, tax ${rupees(nibTax)}${itcOpen ? '' : `; the time limit for this ITC passed on ${dmy(itcLimit)}`}`, itcOpen ? 'Book it in the ordinary course' : 'No vendor question: ITC not taken by then is lost', srcOwn, nibTax);
    }
    const byNo = new Map<string, BookLite[]>();
    for (const d of b.books) { const k = `${(d.docType ?? '').toUpperCase()}|${normNo(d.number)}|${isoDate(d.date) ?? ''}|${Math.round(d.tax)}`; if (normNo(d.number) && d.tax > 0) byNo.set(k, [...(byNo.get(k) ?? []), d]); }
    const dups = [...byNo.values()].filter((xs) => new Set(xs.map((x) => x.id)).size > 1);
    if (dups.length) {
      const t = r2(dups.reduce((s, xs) => s + xs[0].tax * (xs.length - 1), 0));
      add('DUPLICATE_BOOKING', t >= MATERIAL_FLOOR ? 'Your decision' : 'Monitor', `${plural(dups.length, 'invoice')} booked more than once with the same number, date and tax (${dups[0][0].number} in ${listPeriods(dups[0].map((x) => x.period))})`, `Remove the repeat entry: ${inr0(t)} would be claimed twice`, 'Books register', t, 'bills');
    }

    // ── 7. E-invoice ────────────────────────────────────────────────────────
    const b2b = docs.filter((d) => (d.section === 'B2B' || d.section === 'CDNR') && (d.family === 'INV' || d.family === 'DN' || d.family === 'CN'));
    const b2bImp = b.imp.filter((d) => !docs.some((x) => normNo(x.number) === normNo(d.number)));
    const withIrn = b2b.filter((d) => d.irn).length + b2bImp.filter((d) => d.irn).length;
    const totalB2b = b2b.length + b2bImp.length;
    const slab = parseSlab(lk?.atoSlab);
    const portalEnabled = lk?.einvoiceStatus ? /yes|enabled|applicable|active/i.test(lk.einvoiceStatus) && !/not|no\b/i.test(lk.einvoiceStatus) : null;
    const irp = irpRead(b.gstin);
    const firmEinv = einvMap.get(b.gstin) ?? null;
    const firmExempt = exemptBy.get(b.gstin) ?? null;
    const exemptionRead = readExemption({
      legalName: lk?.legalName, taxpayerType: lk?.taxpayerType, constitution: lk?.constitution,
      names: [lk?.legalName, lk?.tradeName, b.names.master, ...b.names.books.slice(0, 3), ...b.names.twoB.slice(0, 3)],
      natureOfBusiness: lk?.natureOfBusiness, lookupSource: lkSrc || 'Search Taxpayer',
      firm: firmExempt ? { code: firmExempt.exemption, note: firmExempt.note, source: `Firm record (${firmExempt.by ?? firmExempt.file ?? 'lookup sheet'}, ${dmy(firmExempt.at)})` }
        : firmEinv?.exemption ? { code: firmEinv.exemption, note: firmEinv.exemptionNote, source: irpSrcOf(firmEinv) } : null,
    });
    const curTaxable = r2(b2b.filter((d) => !d.isAmendment).reduce((s, d) => s + (d.family === 'CN' ? -1 : 1) * d.taxable, 0));
    const docsSource = src2B ?? src2A ?? 'GSTR-2A / 2B';
    const scopeOut = (d: RecoDoc): string | null => (d.reverseCharge ? 'reverse charge' : docTax(d) <= 0 && d.family !== 'CN' ? 'no tax' : d.bucket === 'not_available' ? 'ITC not available' : null);
    const einv = judgeVendorEinvoice({
      fy, today,
      slab: slab && lk?.atoSlab ? { ...slab, text: lk.atoSlab, source: lkSrc } : null,
      slabGap: !lk ? gap : lk.status === 'not_found' ? 'the GSTIN was not found on the portal' : fieldGap(lk).replace('this field', 'the slab'),
      portalFlag: portalEnabled !== null && lk?.einvoiceStatus ? { enabled: portalEnabled, text: lk.einvoiceStatus, source: lkSrc } : null,
      purchases: [...(priorBy.get(b.gstin) ?? []), ...(curTaxable > 0 ? [{ fy, taxable: curTaxable, source: `${docsSource}: taxable value of the vendor's B2B documents in FY ${fy}` }] : [])],
      irp,
      exemption: exemptionRead,
      docs: b2b.map((d): EinvoiceDoc => ({ number: d.number, date: d.date, family: d.family, irn: d.irn, tax: docTax(d), taxable: d.taxable, outOfScope: scopeOut(d) })),
      extra: { total: b2bImp.length, withIrn: b2bImp.filter((d) => d.irn).length },
      docsSource,
    });
    // Credit notes take back part of it: never more than the vendor's net ITC of the year.
    const irnTax = r2(Math.min(einv.atRiskTax, Math.max(0, itc)));
    if (einv.atRisk.length && irnTax >= 1) {
      const lvl = irnTax >= MATERIAL_TAX ? 'Your decision' : 'Monitor';
      const big = [...einv.atRisk].sort((p, q) => q.tax - p.tax);
      let run = 0; let k = 0;
      while (k < big.length && k < OPEN_FIRST && run < 0.8 * einv.atRiskTax) { run += big[k].tax; k += 1; }
      const few = k < big.length;
      const open = few ? `Open the ${k === 1 ? 'largest invoice copy' : `${k} largest invoice copies`} (${Math.round((run / einv.atRiskTax) * 100)}% of the tax)` : big.length === 1 ? 'Open the invoice copy' : `Open the ${big.length} invoice copies`;
      const seen = withIrn ? `IRN on ${withIrn} of its ${totalB2b} documents, none on ${plural(big.length, 'invoice')}` : `no IRN on any of its ${plural(big.length, 'taxed invoice')}`;
      const facts = `${seen} (tax ${rupees(irnTax)})${withIrn && /^IRN on /.test(einv.basis) ? ', so it issues e-invoices' : `; ${einv.basis}`}`;
      if (einv.hint && !withIrn && !einv.notEnabled) {
        add('EINVOICE_EXEMPT_CONFIRM', lvl, `${facts}. It may be exempt (${einv.hint.label}): ${einv.hint.why}`, `Confirm the class from one bill or the vendor, and record it here (Record answer): it is then not asked again, for any client. If it is not exempt, check the invoice copies for an IRN`, `${einv.basisSource}; ${docsSource}`, irnTax);
      } else {
        add(einv.notEnabled ? 'EINVOICE_NOT_ENABLED' : 'EINVOICE_NO_IRN', lvl, `${facts}${einv.notEnabled ? `; the IRP shows it not enabled (checked ${dmy(einv.irp.checkedOn)})` : ''}${/not proof/.test(facts) ? '' : '. A blank IRN is a pointer, not proof'}`,
          `${open} and look for the QR code and IRN. Found: the vendor e-invoices and the ITC stands. Not found: ask the vendor for the e-invoice before the ITC is kept (rule 48(5))`, `${einv.basisSource}; ${docsSource}`, irnTax);
      }
      list(einv.notEnabled ? 'EINVOICE_NOT_ENABLED' : einv.hint && !withIrn ? 'EINVOICE_EXEMPT_CONFIRM' : 'EINVOICE_NO_IRN', lvl, big.slice(0, k), 'Look for the QR code and IRN');
      if (few) list(einv.notEnabled ? 'EINVOICE_NOT_ENABLED' : einv.hint && !withIrn ? 'EINVOICE_EXEMPT_CONFIRM' : 'EINVOICE_NO_IRN', lvl, big.slice(k), LATER_NOTE);
    } else if (einv.applicability === 'exempt') ok('E-invoice', `exempt: ${einv.basis}`);
    else if (einv.applicability === 'required') ok('E-invoice', withIrn ? (einv.atRisk.length ? 'the documents without an IRN are taken back by credit notes' : `IRN on ${withIrn} of ${totalB2b} documents; no ITC turns on the rest`) : 'no ITC turns on its documents');
    else if (einv.applicability === 'not_required') ok('E-invoice', `not required: ${einv.basis}`);
    else if (totalB2b) ok('E-invoice', lk ? `not known: ${einv.basis}` : 'read with the portal lookup');
    const einvApplicable: YesNo = einv.yesNo;
    if (irp.source) sources.add(irp.source);

    // Remarks.
    const rcm = docs.filter((d) => d.reverseCharge);
    const pan = check.pan ? allPans.get(check.pan) ?? [] : [];
    if (pan.length > 1) remarks.push(`Multiple registrations: ${pan.length} GSTINs under PAN ${check.pan} (${pan.filter((g) => g !== b.gstin).join(', ')}).`);
    if (b.inMaster && !docs.length && !b.books.length && !b.imp.length && !b.notIn2B.length) remarks.push('No purchases seen in FY (vendor master only).');
    if (b.code) remarks.push(`Vendor code ${b.code}.`);
    if (lk?.cancelReason && regState !== 'cancelled') remarks.push(`Portal note: ${lk.cancelReason}.`);
    if (einv.watch) remarks.push(`E-invoice: ${einv.watchText}.`);
    remarks.push(...einv.remarks);
    if (lk?.natureOfBusiness?.length) remarks.push(`Nature of business: ${lk.natureOfBusiness.join(', ')}.`);
    if (check.panHolder) remarks.push(`PAN holder: ${check.panHolder}.`);

    // ── What a person already answered ──────────────────────────────────────
    let outTax = 0;
    for (const f of [...findings]) {
      const point = pointOf(f.code);
      const d = decisionOf(decisions, b.gstin, point);
      f.decision = d;
      const st0 = d && f.level !== 'Pull needed' ? standingOf(d, f.tax, today, say) : null;
      // The exempt record is one for all clients: taken back anywhere, the point is open here too.
      const st = d?.answer === 'exempt' && st0 && !firmExempt ? { state: 'asked_again' as const, why: 'the exempt record was taken back' } : st0;
      if (d && st) {
        settledPoints.set(`${b.gstin}|${point}`, st.state === 'asked_again' ? `Asked again: ${st.why}` : st.state);
        if (st.state === 'settled') {
          findings.splice(findings.indexOf(f), 1);
          for (let i = toCheck.length - 1; i >= 0; i -= 1) if (toCheck[i].code === f.code) toCheck.splice(i, 1);
          if (ITC_OUT.includes(d.answer)) outTax += f.tax;
          ok(FINDINGS[f.code].check, `answered: ${answerWords(d)}, on ITC of ${rupees(d.amount)}`);
          continue;
        }
        if (st.state === 'waiting') {
          f.level = 'Monitor';
          for (const x of toCheck) if (x.code === f.code) x.level = 'Monitor';
          f.detail = `${answerWords(d)}; it comes back on ${dmy(d.lookAgainOn)}. ${f.detail}`;
          f.action = `Nothing until ${dmy(d.lookAgainOn)}`;
          continue;
        }
        f.detail += `. Answered before, ${answerWords(d)}; asked again because ${st.why}`;
      }
      const before = f.level === 'Pull needed' ? undefined : (input.decisions ?? []).filter((x) => x.gstin === b.gstin && x.point === point && x.fy < fy).sort((x, y) => (x.fy === y.fy ? y.id - x.id : x.fy < y.fy ? 1 : -1))[0];
      if (before && before.answer !== 'withdrawn' && before.answer !== 'waiting') f.detail += `. In FY ${before.fy}: ${answerWords(before)}`;
    }

    // ── Conclusion ──────────────────────────────────────────────────────────
    const ordered = [...findings].sort((x, y) => CONCLUSION_RANK[y.level] - CONCLUSION_RANK[x.level] || y.tax - x.tax);
    const conclusion: Conclusion = ordered[0]?.level ?? 'Cleared';
    const checks: CheckResult[] = CHECKS.map((name) => {
      const fs = ordered.filter((f) => FINDINGS[f.code].check === name);
      const oks = settled.get(name)!;
      return { name, outcome: fs[0]?.level ?? 'Cleared', text: [...fs.map((f) => `${FINDINGS[f.code].label}: ${f.detail}`), ...oks].join('; ') || 'nothing to check: no document or bill of it turns on this' };
    });
    const at = ordered.filter((f) => f.level === conclusion);
    const inQuestion = r2((['documents', 'bills'] as const).reduce((s, on) => s + Math.max(0, ...at.filter((f) => f.on === on).map((f) => f.tax)), 0));

    // Cells.
    const lkGap = lk ? (lk.status === 'not_found' ? null : nr(fieldGap(lk))) : nr(gap);
    const NA_NF = 'Not applicable: the GSTIN was not found on the portal';
    const regStatusCell = !check.valid ? `Invalid GSTIN (${check.problem})`
      : lk?.status === 'not_found' ? `Not found on the ${fromUpload ? 'uploaded sheet' : 'GST portal'}`
        : lk ? lk.regStatus || lkGap!
          : cancelled2A ? `Cancelled per GSTR-2A (status ${lkGap!.toLowerCase()})` : lkGap!;
    const cancelCell = lk?.status === 'ok'
      ? (regState === 'cancelled' || regState === 'suspended' ? dmy(lk.cancelDate) || lkGap! : '—')
      : lk ? NA_NF : cancelled2A ? `${dmy(cancelled2A)} (per GSTR-2A)` : lkGap!;
    const reasonCell = lk?.status === 'ok'
      ? (regState === 'cancelled' || regState === 'suspended' ? lk.cancelReason || lkGap! : '—')
      : lk ? NA_NF : lkGap!;
    const tdsTcs = check.kind === 'tds' ? 'TDS deductor registration (s.51)'
      : check.kind === 'tcs' ? 'Appears to be a TCS registration (s.52)'
        : /deductor/i.test(lk?.taxpayerType ?? '') ? 'TDS deductor registration (s.51)'
          : /collector/i.test(lk?.taxpayerType ?? '') ? 'TCS registration (s.52)'
            : 'Not a TDS / TCS registration';
    const rcmCell = rcm.length ? `Yes: ${plural(rcm.length, 'document')} marked reverse charge (s.9(3) / 9(4))`
      : check.kind === 'oidar' || check.kind === 'nrtp' ? 'Reverse charge may apply to imports of services (s.5(3) IGST Act)'
        : docs.length ? 'No reverse charge documents in 2A / 2B' : 'No 2A / 2B documents to read';
    const portalFilingGap = !lk ? gap
      : lk.status === 'not_found' ? 'the GSTIN was not found'
        : lk.filings == null ? fieldGap(lk).replace('this field', 'the filing table')
          : `the filing table holds no return of FY ${fy}`;
    const lkName = fromUpload ? 'uploaded sheet' : 'portal';
    const filingGap = (twoA: boolean) => {
      const a = twoAGap(twoA);
      if (lk?.status === 'ok' && lk.filings != null && !twoAMissing.length && !twoA) return nr(`not in any source for this vendor (${lkName}: ${portalFilingGap}; ${a})`);
      return nr(`${lkName}: ${portalFilingGap}; ${a}`);
    };
    const sheetLast = (iso: string | null | undefined, name: string) => (iso && fromUpload ? `Last ${name} filed ${dmy(iso)} [${lkSrc}]` : null);
    const g1Cell = filingText(f1, 'GSTR-1') ?? sheetLast(lk?.lastGstr1Filed, 'GSTR-1')
      ?? (filedPeriods.size || notFiled.length
        ? `${filedPeriods.size ? `Filed for ${plural(filedPeriods.size, 'period')} with documents` : ''}${filedPeriods.size && notFiled.length ? '; ' : ''}${notFiled.length ? `saved but not filed: ${plural(notFiled.length, 'document')}` : ''} [GSTR-2A / 2B]`
        : filingGap(docs.length > 0));
    const g3Cell = filingText(f3, 'GSTR-3B') ?? sheetLast(lk?.lastGstr3bFiled, 'GSTR-3B')
      ?? (judged.length
        ? `${[filed3.length ? `Filed for ${listPeriods(filed3.map((x) => x.p), 12)}` : '', pending.length ? `not filed: ${listPeriods(pending.map((x) => x.p), 12)}` : '', unseen.length ? `not visible: ${listPeriods(unseen.map((x) => x.p), 12)}` : ''].filter(Boolean).join('; ')} [GSTR-2A${last2APull ? `, pulled to ${dmy(last2APull)}` : ''}]`
        : filingGap(b.in2A.length > 0));
    const lastDof = [f1?.lastFiled, f3?.lastFiled, fromUpload ? isoDate(lk?.lastGstr1Filed ?? '') : null, fromUpload ? isoDate(lk?.lastGstr3bFiled ?? '') : null]
      .filter((d): d is string => !!d).sort().pop() ?? null;
    const lastCell = lastDof ? dmy(lastDof) : lastFiled2AB ? `${dmy(lastFiled2AB)} (GSTR-1 / IFF, per 2A / 2B)` : filingGap(docs.length > 0);
    const twoBParts: string[] = [];
    if (!ready('2B').length) twoBParts.push('No GSTR-2B pulled for the year');
    else twoBParts.push(b.in2B.length ? `In 2B: ${plural(b.in2B.filter((d) => d.bucket !== 'reversal').length, 'document')} (ITC available ${rupees(itc2B)})` : 'Not in any GSTR-2B pulled');
    if (notAvail.length) twoBParts.push(`ITC not available: ${notAvail.length}`);
    if (openTax) twoBParts.push(`still open as not in 2B: ${rupees(openTax)}`);
    if (openNib.length) twoBParts.push(`not booked: ${openNib.length} (${rupees(nibTax)})`);
    if (valueDiff.length) twoBParts.push(`2A vs 2B value differences: ${valueDiff.length}`);

    const has = (...cs: FindingCode[]) => ordered.some((f) => cs.includes(f.code) && f.level !== 'Monitor');
    const eligibility = has('INVALID_GSTIN', 'NOT_FOUND_ON_PORTAL') ? 'No ITC until a valid, registered GSTIN is confirmed (s.16(2)(aa))'
      : has('CANCELLED_AFTER') ? `Doubtful on ${inr0(inQuestion)} dated on or after the cancellation; the rest stands`
        : has('SUSPENDED_INVOICES') ? `On hold for ${inr0(inQuestion)} dated in the suspension (rule 21A)`
          : has('RULE_37A_DUE', 'RULE_37A_REVERSAL') ? `To be reversed for the period not filed (${inr0(inQuestion)}), and taken back once the vendor files (rule 37A)`
            : has('COMPOSITION_TAX_CHARGED') ? 'Not eligible on tax charged after the vendor moved to composition (s.10(4))'
              : has('BILLS_NOT_REPORTED', 'BOOKS_NOT_IN_2B') ? `Eligible as shown in 2B; ${inr0(inQuestion)} is in no 2B (s.16(2)(aa))`
                : has('EINVOICE_NO_IRN', 'EINVOICE_NOT_ENABLED', 'EINVOICE_EXEMPT_CONFIRM') ? 'Eligible once the invoice copies show the IRN, or the vendor is exempt (rule 48(5))'
                  : conclusion === 'Pull needed' ? 'Not settled: data to be pulled'
                    : composition === 'Yes' ? 'No ITC arises (bill of supply, s.10(4))' : 'Eligible, subject to the conditions of s.16(2)';

    const name = b.names.master || mostCommon(b.names.books) || mostCommon(b.names.twoB) || mostCommon(b.names.twoA) || mostCommon(b.names.imp) || lk?.tradeName || lk?.legalName || '(name not known)';
    if (portalName && portalName !== name) remarks.push(`Portal legal name: ${lk?.legalName ?? portalName}${lk?.tradeName ? `; trade name: ${lk.tradeName}` : ''}.`);
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    const settledText = CHECKS.filter((c) => settled.get(c)!.length).map((c) => `${c}: ${settled.get(c)!.join('; ')}`).join('. ');
    const actions = [...new Set(at.map((f) => f.action))];

    const cells: VendorRow['cells'] = {
      'Vendor Name': name,
      GSTIN: b.gstin,
      Conclusion: conclusion,
      'ITC for the Year': itc,
      'ITC in Question': conclusion === 'Cleared' ? 0 : inQuestion,
      'What Was Found': ordered.length ? ordered.map((f) => `${ordered.length > 1 && f.level !== conclusion ? `(${f.level}) ` : ''}${FINDINGS[f.code].label}: ${f.detail}`).join('. ') : ended?.from ? `${ended.status} from ${dmy(ended.from)}; no ITC of the year turns on it` : 'Nothing against this vendor',
      'What to Do': actions.length ? actions.map((a, i) => (actions.length > 1 ? `${i + 1}. ${a}.` : a)).join(' ') : 'Nothing',
      'What the Checks Settled': settledText ? cap(settledText) : '—',
      State: check.state ? `${check.stateCode} ${check.state}` : check.stateCode || '—',
      'GST Registration Status': regStatusCell,
      'Registration Date': lk?.status === 'ok' ? dmy(lk.regDate) || lkGap! : lk ? NA_NF : lkGap!,
      'Cancellation/Suspension Date': cancelCell,
      'Cancellation Reason': reasonCell,
      'Taxpayer Type': lk?.taxpayerType || (check.kind !== 'normal' ? GSTIN_KIND_LABEL[check.kind] : lk?.status === 'not_found' ? NA_NF : lkGap!),
      'Composition Scheme (Yes/No)': composition !== 'Not known yet' ? composition
        : lk?.status === 'ok' ? `${nr(fieldGap(lk).replace('this field', 'the taxpayer type'))}` : lk ? NA_NF : lkGap!,
      'RCM Applicability Indicator': rcmCell,
      'GST TDS/TCS Status': tdsTcs,
      'E-Invoice Applicable (Yes/No)': einv.applicability === 'required' ? `Yes — ${einv.applicabilityText}: ${einv.basis}; from ${einv.liableFromText}`
        : einv.applicability === 'exempt' ? `No — ${einv.applicabilityText}`
          : einv.applicability === 'not_required' ? `No — ${einv.applicabilityText} (${einv.basis})`
            : einv.applicabilityText,
      'E-Invoice Enablement Status': einv.irp.state === 'not_retrieved'
        ? `${portalEnabled !== null ? `Portal: e-invoice "${lk?.einvoiceStatus}"; ` : ''}${withIrn ? `IRN on ${withIrn} of ${plural(totalB2b, 'document')}` : totalB2b ? `no IRN on ${plural(totalB2b, 'document')}` : 'no documents'}`
        : `${einv.irp.text}${einv.voluntary ? ' (voluntary or auto-enabled: not proof of liability)' : ''}`,
      'Invoices without IRN': irnTax >= 1 && einv.atRisk.length ? `${plural(einv.atRisk.length, 'invoice')}, tax ${rupees(irnTax)}` : 'None that matters',
      'GSTR-1 Filing Status': g1Cell,
      'GSTR-3B Filing Status': g3Cell,
      'Last Return Filing Date': lastCell,
      'GSTR-2B Availability/Matching Status': twoBParts.join('; '),
      'ITC Eligibility Status': outTax >= 1 ? `${eligibility}. ${inr0(outTax)} is recorded as not claimed, reversed or given up` : eligibility,
      'Relevant GST Section/Rule/Notification': [...new Set(ordered.map((f) => FINDINGS[f.code].provision))].filter((x) => x !== '(data)').join('; ') || '—',
      'Date of Verification': lk ? `${dmy(lk.lookedUpAt)}${fromUpload ? ' (uploaded sheet)' : ''}` : `Not verified — ${gap}`,
      'Data Source': [...sources].join('; '),
      Remarks: remarks.join(' ') || '—',
    };
    const cover: RowCover = {
      regStatus: lk?.status === 'not_found' || (lk?.status === 'ok' && !!lk.regStatus),
      regDate: lk?.status === 'ok' && !!lk.regDate,
      taxpayerType: lk?.status === 'ok' && !!lk.taxpayerType,
      filingPortal: lk?.status === 'ok' && (lk.filings != null || (fromUpload && !!(lk.lastGstr1Filed || lk.lastGstr3bFiled))),
      filing2A: filedPeriods.size > 0 || judged.length > 0 || notFiled.length > 0,
      einvoice: !!lk?.einvoiceStatus || !!slab || withIrn > 0 || irp.state !== 'not_retrieved' || !!firmEinv?.exemption || !!firmExempt,
      irp: irp.state !== 'not_retrieved',
    };
    rows.push({
      gstin: b.gstin, name, conclusion, findings: ordered, checks, toCheck, inQuestion: conclusion === 'Cleared' ? 0 : inQuestion, check, regState, ended, composition, einvApplicable, einv, itc, lookedUp: !!lk,
      lookupSource: lk ? (fromUpload ? 'upload' : 'portal') : null, lookupFailed, cover, cells,
    });
  }

  rows.sort((a, b) => CONCLUSION_RANK[b.conclusion] - CONCLUSION_RANK[a.conclusion] || b.inQuestion - a.inQuestion || b.itc - a.itc || a.name.localeCompare(b.name));

  // Summary.
  const counts = Object.fromEntries(CONCLUSION_ORDER.map((c) => [c, rows.filter((r) => r.conclusion === c).length])) as Record<Conclusion, number>;
  const withFinding = (codes: FindingCode[]) => {
    const hit = rows.flatMap((r) => { const fs = r.findings.filter((f) => codes.includes(f.code)); return fs.length ? [{ r, tax: Math.max(...fs.map((f) => f.tax)) }] : []; });
    return { count: hit.length, tax: r2(hit.reduce((s, x) => s + x.tax, 0)) };
  };
  const line = (label: string, codes: FindingCode[], note: string): SummaryLine => { const h = withFinding(codes); return { label, count: h.count, itc: h.tax, note }; };
  const summary: SummaryLine[] = [
    { label: 'Cancelled or suspended vendors, all', count: rows.filter((r) => r.ended).length, itc: null, note: 'Listed one by one under Cancelled and suspended, whether or not any ITC turns on it' },
    line('Invoices after cancellation or in a suspension', ['CANCELLED_AFTER', 'SUSPENDED_INVOICES'], 'Judged on each invoice date, net of credit notes'),
    line("Vendor's GSTR-3B not filed (rule 37A)", ['RULE_37A_DUE', 'GSTR3B_PENDING', 'RULE_37A_REVERSAL'], "A quarterly filer is read by the quarter's return"),
    line('GSTR-3B not visible in the data held', ['FILING_UNSEEN'], "Settled by the vendor's filing table (Pull)"),
    line('E-invoice: copies to check for an IRN', ['EINVOICE_NO_IRN', 'EINVOICE_NOT_ENABLED'], 'A blank IRN in 2A / 2B is a pointer, not proof'),
    line('E-invoice: exempt class to confirm', ['EINVOICE_EXEMPT_CONFIRM'], 'Transporters, finance companies and the like, with no IRN'),
    line('Bills found under another number, month or GSTIN', ['BILLS_FOUND', 'BILLS_OTHER_GSTIN'], 'The answer is on the row: confirm and link'),
    line('Bills the vendor never reported', ['BILLS_NOT_REPORTED', 'BOOKS_NOT_IN_2B'], 'Looked for by number, by amount and date, and under other GSTINs'),
    line('Documents in 2B not booked', ['NOT_IN_BOOKS'], 'A matter of the books, not of the vendor'),
    line('GSTIN, name or scheme to correct', ['INVALID_GSTIN', 'NOT_FOUND_ON_PORTAL', 'NAME_MISMATCH', 'TDS_TCS_REGISTRATION', 'COMPOSITION_TAX_CHARGED', 'BEFORE_REGISTRATION'], ''),
    line('Registration not looked up', ['NO_LOOKUP', 'STALE_LOOKUP', 'STATUS_OTHER'], 'Only where the ITC is worth it and GSTR-2A does not settle it'),
  ];

  // The answers that stand: on a point still there, or on one the data has settled since.
  const nameBy = new Map(rows.map((x) => [x.gstin, x.name]));
  const answers: AnswerRow[] = [...decisions.values()].filter((d) => d.answer !== 'withdrawn' && (d.answer !== 'exempt' || exemptBy.has(d.gstin))).map((d): AnswerRow => {
    const s = settledPoints.get(`${d.gstin}|${d.point}`);
    const name = nameBy.get(d.gstin) ?? '(not in this year\'s data now)';
    if (d.answer === 'exempt') return { d, name, state: 'settled', words: 'Holds, for every client and year' };
    if (s === 'settled') return { d, name, state: 'settled', words: 'Holds: not asked again this year' };
    if (s === 'waiting') return { d, name, state: 'waiting', words: `Waiting: comes back on ${dmy(d.lookAgainOn)}` };
    if (s) return { d, name, state: 'asked_again', words: s };
    return { d, name, state: 'gone', words: 'The point no longer arises on the data held' };
  });
  for (const e of exemptBy.values()) {
    const g = normGstin(e.gstin);
    if (e.file !== undefined || !nameBy.has(g) || answers.some((a) => a.d.gstin === g && a.d.point === 'EINVOICE')) continue;
    answers.push({ d: { id: decisionOf(decisions, g, 'EINVOICE')?.id ?? 0, fy, gstin: g, point: 'EINVOICE', answer: 'exempt', note: e.note, exemption: e.exemption, amount: 0, lookAgainOn: null, by: e.by, at: e.at }, name: nameBy.get(g)!, state: 'settled', words: 'Holds, for every client and year (recorded in another client or year)' });
  }
  const STATE_ORDER = ['asked_again', 'waiting', 'settled', 'gone'];
  answers.sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.d.amount - a.d.amount || a.name.localeCompare(b.name));
  const held = answers.filter((a) => a.state === 'settled');
  summary.push({ label: 'Answered by your team, not asked again', count: new Set(held.map((a) => a.d.gstin)).size, itc: r2(held.reduce((s, a) => s + a.d.amount, 0)), note: 'Listed with name, date and note under Answers' });

  const coverage: VendorCoverage = {
    vendors: rows.length,
    regStatus: rows.filter((r) => r.cover.regStatus).length,
    regDate: rows.filter((r) => r.cover.regDate).length,
    taxpayerType: rows.filter((r) => r.cover.taxpayerType).length,
    filing: rows.filter((r) => r.cover.filingPortal || r.cover.filing2A).length,
    filingPortal: rows.filter((r) => r.cover.filingPortal).length,
    filing2A: rows.filter((r) => r.cover.filing2A).length,
    einvoice: rows.filter((r) => r.cover.einvoice).length,
    irpChecked: rows.filter((r) => r.cover.irp).length,
    irpFailed: rows.filter((r) => !r.cover.irp && /last IRP check failed/.test(r.einv.irp.text)).length,
    irpNotChecked: rows.filter((r) => !r.cover.irp).length,
    einvRun: einvRuns[0] ?? null,
    einvRecentRuns: einvRuns.slice(0, 5),
    lookedUpPortal: rows.filter((r) => r.lookupSource === 'portal').length,
    lookedUpUpload: rows.filter((r) => r.lookupSource === 'upload').length,
    lookupFailed: rows.filter((r) => !r.lookedUp && r.lookupFailed).length,
    notLookedUp: rows.filter((r) => !r.lookedUp).length,
    months2A: { due: twoADue, pulled: twoADue.filter((p) => !twoAMissing.includes(p)), missing: twoAMissing },
    months2B: {
      due: fyPeriods(fy).filter((p) => dueOn(p, 1, 14) <= today),
      pulled: fyPeriods(fy).filter((p) => dueOn(p, 1, 14) <= today && !twoBMissing.includes(p)),
      missing: twoBMissing,
    },
    run: runs[0] ?? null,
    recentRuns: runs.slice(0, 5),
  };

  const notes: string[] = [];
  if (viewMissing) notes.push('Portal lookups are not set up yet (vendor_gstin_latest is missing): every registration field reads "Not retrieved".');
  else if (!rows.some((r) => r.lookedUp)) notes.push(`No vendor GSTIN has a lookup yet${runs[0] ? ` (latest Pull: ${runs[0].words})` : ': use Pull (Search Taxpayer), or upload a vendor lookup sheet'}.`);
  else if (coverage.notLookedUp) notes.push(`${plural(coverage.notLookedUp, 'vendor GSTIN')} without a lookup${coverage.lookupFailed ? ` (${coverage.lookupFailed} whose last lookup failed)` : ''}: each says why in its cells.`);
  if (twoAMissing.length) notes.push(`GSTR-2A not pulled for ${listPeriods(twoAMissing, 12)} of FY ${fy}: the supplier filing flags (cfs, cfs3b) and cancellation dates come from it. Pull fetches it.`);
  const twoBNever = twoBMissing.filter((p) => !twoBSummaryOnly.includes(p));
  if (twoBNever.length) notes.push(`GSTR-2B not pulled for ${listPeriods(twoBNever, 12)}. Pull fetches it.`);
  if (twoBSummaryOnly.length) notes.push(`GSTR-2B of ${listPeriods(twoBSummaryOnly, 12)} is large and was saved as its summary only: its documents are not read, so the month is counted as not pulled.`);
  if (twoAShort.length) notes.push(`GSTR-2A incomplete for ${listPeriods(twoAShort.map((x) => x.period), 12)}: the documents of ${plural(twoAShort.reduce((n, x) => n + (x.failedSuppliers ?? 0), 0), 'supplier')} did not come in the pull. Pull asks again.`);
  if (input.einvLookups === null) notes.push('IRP e-invoice checks are not set up yet (vendor_einvoice_latest is missing): e-invoice enablement reads "Not retrieved" and is judged from the IRNs on the documents only.');
  if (!input.masterFile) notes.push('No vendor master uploaded: names are compared with the books only.');
  const allSources = [src2A, src2B, srcLedger, srcReco, srcMaster, input.importDocs.length ? 'Import 2B' : null, input.books.length ? 'Books register' : null,
    (input.lookups ?? []).some((l) => l.source !== 'manual_upload') ? 'GST portal Search Taxpayer' : null,
    (input.lookups ?? []).some((l) => l.source === 'manual_upload') ? 'Uploaded vendor lookup sheet' : null,
    (input.einvLookups ?? []).some((l) => l.source === 'irp_einvoice_status') ? 'IRP e-invoice status check' : null,
    (input.einvLookups ?? []).some((l) => l.source === 'manual_upload') ? 'Firm e-invoice record (lookup sheet)' : null, srcCheck].filter((s): s is string => !!s);
  const pullTax = (r: VendorRow) => Math.max(0, ...r.findings.filter((f) => f.level === 'Pull needed').map((f) => f.tax));
  const pullGstins = rows.filter((r) => needLookup.has(r.gstin) && r.check.valid).sort((p, q) => pullTax(q) - pullTax(p)).map((r) => r.gstin);
  return { rows, summary, counts, pullGstins, sources: allSources, notes, coverage, answers };
}

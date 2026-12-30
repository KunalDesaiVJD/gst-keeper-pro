// GSTR-9 / GSTR-9C filed status on the Annual Return home (1 Dec 2026).
//
// What the portal says about a client's year, read by the extension (0.20.2,
// mode `annual_status_pull`) from the portal's own form details
// (returns/auth/api/formdetails?rtn_prd=03YYYY&rtn_typ=GSTR9 | GSTR9C) and
// kept in gst_filed_returns as GSTR9_STATUS / GSTR9C_STATUS (period 03/YYYY).
// An earlier GSTR-9 figures pull (GSTR9_CALC / GSTR9_FILED) read the same form
// details, so its status counts for GSTR-9 too until a status pull is newer.
//
// Then each return gets one verdict against its due date (31 December after
// the FY, s.44) and whether the client files it at all (applicability.ts):
// Filed / Filed late / Overdue / Due soon / Pending / Not pulled / Pull failed,
// or Exempt / Not required / Not applicable. The colours follow the design
// system's status tokens: Filed success, Pending warning, Late / Overdue
// destructive, not pulled muted.
//
// Pure (the read is filedStatusLoad.ts), checked by scripts/verify-annual-filed-status.mjs.
import type { Applicability } from './applicability';
import type { LockMark } from './filingLock';

export type AnnualReturnKind = 'GSTR-9' | 'GSTR-9C';

/** The status row types, written only by the extension's annual status pull. */
export const STATUS_ROW: Record<AnnualReturnKind, string> = { 'GSTR-9': 'GSTR9_STATUS', 'GSTR-9C': 'GSTR9C_STATUS' };
/** Rows of the GSTR-9 figures pull that also carry the form details' status. */
export const G9_FIGURE_ROWS = ['GSTR9_CALC', 'GSTR9_FILED'];

/** What the portal said about one return of one client and year. */
export interface PortalFiling {
  state: 'filed' | 'not_filed' | 'other' | 'failed';
  arn: string | null;
  /** Date of filing as the portal gave it (yyyy-mm-dd). */
  filedOn: string | null;
  /** When the portal last answered (only readings that answered). */
  pulledAt: string | null;
  /** When it was last tried (a failed try too). */
  triedAt: string | null;
  /** The portal's words, or why the pull failed. */
  note: string | null;
  /** Which pull it came from. */
  source: 'status pull' | 'GSTR-9 figures pull';
}

export interface FilingRow {
  client_id: string;
  return_type: string;
  status: string | null;
  arn: string | null;
  filed_date: string | null;
  pulled_at: string | null;
  updated_at: string | null;
}

/** The FY's closing March as the portal names the annual period: '2025-26' → '03/2026'. */
/**
 * The filed GSTR-9 / 9C's figures and PDFs are pulled only once the client's working for the
 * year is Reviewed & locked (the firm, 16 Dec 2026). The database refuses the rows too (trigger
 * gst_filed_returns_annual_lock_guard). The filed STATUS is read for an open working as well
 * (30 Dec 2026, 20261231140000): a return filed without the lock must be seen (§61).
 */
export const ANNUAL_PULL_NOT_LOCKED = 'Working not reviewed & locked: lock it first, then pull the filed return';

export const annualPeriodOf = (financialYear: string): string | null => {
  const y = Number(/^(\d{4})/.exec(financialYear)?.[1]);
  return Number.isFinite(y) && y > 2000 ? `03/${y + 1}` : null;
};

/** One stored row read as a portal filing. */
export function readFilingRow(r: FilingRow, source: PortalFiling['source']): PortalFiling {
  const s = (r.status ?? '').trim();
  const triedAt = r.updated_at ?? r.pulled_at;
  if (/^PULL FAILED/i.test(s) || (!s && !r.arn)) {
    return { state: 'failed', arn: null, filedOn: null, pulledAt: null, triedAt, note: s.replace(/^PULL FAILED:\s*/i, '') || 'No answer from the portal', source };
  }
  // The extension writes Filed / Not filed; the figures pull also kept the portal's own code (FIL / NF).
  const filed = /^(filed|fil)\b/i.test(s) || (!!r.arn && !/^(not filed|nf)\b/i.test(s));
  const notFiled = /^(not filed|nf)\b/i.test(s);
  return {
    state: filed ? 'filed' : notFiled ? 'not_filed' : 'other',
    arn: filed ? r.arn : null,
    filedOn: filed ? r.filed_date : null,
    pulledAt: r.pulled_at ?? r.updated_at,
    triedAt,
    note: filed || notFiled ? null : s,
    source,
  };
}

/** 31 December after the FY (s.44), as selfCheck.ts's annualDueDate; '2025-26' → '2026-12-31'. */
const annualDueDate = (financialYear: string): string | null => {
  const y = Number(/^(\d{4})/.exec(financialYear)?.[1]);
  return Number.isFinite(y) && y > 2000 ? `${y + 1}-12-31` : null;
};

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0);

/**
 * The reading that counts for one return: the newest answer of the status
 * pull or (GSTR-9 only) the figures pull; a failed try newer than every
 * answer is kept on the answer as `triedAt` / `note`, so the cell still shows
 * what the portal last said and that the latest try failed.
 */
export function pickFiling(rows: FilingRow[], kind: AnnualReturnKind): PortalFiling | null {
  const mine = rows.filter((r) => r.return_type === STATUS_ROW[kind] || (kind === 'GSTR-9' && G9_FIGURE_ROWS.includes(r.return_type)));
  const read = mine.map((r) => readFilingRow(r, r.return_type === STATUS_ROW[kind] ? 'status pull' : 'GSTR-9 figures pull'));
  const answers = read.filter((f) => f.state !== 'failed').sort((a, b) => time(b.pulledAt) - time(a.pulledAt));
  // A figures pull that failed says nothing about the filed status; only the status pull's failure is shown.
  const failures = read.filter((f) => f.state === 'failed' && f.source === 'status pull');
  // Filed is final: a later "not filed" from another pull never undoes an ARN the portal gave.
  const best = answers.find((f) => f.state === 'filed') ?? answers[0];
  const lastFail = failures.sort((a, b) => time(b.triedAt) - time(a.triedAt))[0];
  if (!best) return lastFail ?? null;
  if (lastFail && time(lastFail.triedAt) > time(best.triedAt) && best.state !== 'filed') {
    return { ...best, triedAt: lastFail.triedAt, note: `Latest pull failed: ${lastFail.note}` };
  }
  return best;
}

// ───────────────────────── The verdict and its colour ─────────────────────────

export type FilingVerdictKey =
  | 'filed' | 'filed_late' | 'overdue' | 'due_soon' | 'pending' | 'not_pulled' | 'pull_failed'
  | 'exempt' | 'not_required' | 'not_applicable' | 'turnover_needed';

/** good = filed, warn = pending, bad = late / overdue / failed, muted = nothing to file or not known. */
export type FilingTone = 'good' | 'warn' | 'bad' | 'info' | 'muted';

export interface FilingVerdict {
  key: FilingVerdictKey;
  label: string;
  tone: FilingTone;
  /** One line for the cell's tooltip and the Excel. */
  detail: string;
  /** Days past the due date (overdue, filed late) or left (pending, due soon). */
  days: number | null;
}

/** "Due soon" from this many days before the due date. */
export const DUE_SOON_DAYS = 30;

export const VERDICT_TONE: Record<FilingVerdictKey, FilingTone> = {
  filed: 'good', filed_late: 'good', overdue: 'bad', due_soon: 'warn', pending: 'warn', not_pulled: 'muted', pull_failed: 'bad',
  exempt: 'muted', not_required: 'muted', not_applicable: 'muted', turnover_needed: 'warn',
};

/** Days from a to b (yyyy-mm-dd), whole days. */
const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Today in India (yyyy-mm-dd). */
export const todayIST = (now: Date = new Date()): string => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** dd-Mon-yyyy for a yyyy-mm-dd. */
export const dmy = (d: string | null | undefined): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? '');
  if (!m) return '';
  return `${m[3]}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]}-${m[1]}`;
};

/**
 * One return's verdict: what the portal says, against whether the client
 * files it and its due date. A return the portal shows filed is Filed even
 * when the client was exempt (it was filed all the same).
 */
export function filingVerdict(
  kind: AnnualReturnKind,
  a: Pick<Applicability, 'gstr9' | 'gstr9c' | 'file9' | 'file9c' | 'notApplicable'>,
  f: PortalFiling | null,
  financialYear: string,
  today: string = todayIST(),
): FilingVerdict {
  const due = annualDueDate(financialYear);
  const files = kind === 'GSTR-9' ? a.file9 : a.file9c;
  const need = kind === 'GSTR-9' ? a.gstr9 : a.gstr9c;
  const v = (key: FilingVerdictKey, label: string, detail: string, days: number | null = null): FilingVerdict => ({ key, label, tone: VERDICT_TONE[key], detail, days });

  if (f?.state === 'filed') {
    const late = due && f.filedOn ? dayDiff(due, f.filedOn) : null;
    const on = f.filedOn ? ` on ${dmy(f.filedOn)}` : '';
    const arn = f.arn ? `, ARN ${f.arn}` : '';
    if (late !== null && late > 0) return v('filed_late', 'Filed late', `Filed${on}${arn}: ${late} day${late === 1 ? '' : 's'} after the due date ${dmy(due)} (late fee u/s 47).`, late);
    return v('filed', 'Filed', `Filed${on}${arn}.${files ? '' : ' Filed although the client was not required to.'}`);
  }
  if (need === 'not_applicable') return v('not_applicable', 'Not applicable', a.notApplicable ?? 'This registration does not file an annual return.');
  if (!files) {
    if (need === 'unknown') return v('turnover_needed', 'Turnover needed', 'Type the aggregate turnover to know whether it is filed.');
    return kind === 'GSTR-9'
      ? v('exempt', 'Exempt', 'Exempt and not filing at the client’s wish.')
      : v('not_required', 'Not required', 'GSTR-9C is not required for this client and year.');
  }
  if (!f) return v('not_pulled', 'Not pulled', `The filed status has not been pulled from the portal yet.${due ? ` Due ${dmy(due)}.` : ''}`);
  if (f.state === 'failed') return v('pull_failed', 'Pull failed', `The portal did not answer: ${f.note ?? 'no reason given'}. Pull again.`);
  const left = due ? dayDiff(today, due) : null;
  const said = f.state === 'other' && f.note ? ` The portal says “${f.note}”.` : '';
  if (left !== null && left < 0) return v('overdue', 'Overdue', `Not filed on the portal; due ${dmy(due)}, ${-left} day${left === -1 ? '' : 's'} ago (late fee u/s 47 runs).${said}`, -left);
  if (left !== null && left <= DUE_SOON_DAYS) return v('due_soon', left === 0 ? 'Due today' : `Due in ${left}d`, `Not filed on the portal; due ${dmy(due)}.${said}`, left);
  return v('pending', 'Pending', `Not filed on the portal yet${due ? `; due ${dmy(due)}` : ''}.${said}`, left);
}

/** Which of the dashboard's portal-status filters a verdict falls in. */
export type FilingFilter = 'filed' | 'pending' | 'overdue' | 'not_pulled';
export const verdictFilter = (k: FilingVerdictKey): FilingFilter | null =>
  k === 'filed' || k === 'filed_late' ? 'filed'
    : k === 'pending' || k === 'due_soon' ? 'pending'
      : k === 'overdue' ? 'overdue'
        : k === 'not_pulled' || k === 'pull_failed' ? 'not_pulled'
          : null;

// ───────────────────────── The home's portal filters (3 Dec 2026) ─────────────────────────
//
// One return at a time: GSTR-9 Filed / Pending / Overdue / Not pulled, the same for GSTR-9C,
// and the two together (All filed, 9 filed but 9C pending). Filed + Pending + Not pulled of a
// return add up to the clients that file it, so the counts can be read against the tile.
// Pending is every return pulled and not yet on the portal (Overdue is the part past the due date).

export type PortalReturnBucket = 'filed' | 'pending' | 'not_pulled';
export type PortalFilter =
  | 'g9_filed' | 'g9_pending' | 'g9_overdue' | 'g9_not_pulled'
  | 'g9c_filed' | 'g9c_pending' | 'g9c_overdue' | 'g9c_not_pulled'
  | 'all_filed' | 'g9_filed_9c_open'
  // Filed while the working was not locked, or open again since (30 Dec 2026, §61); lock_issue is either.
  | 'lock_issue' | 'no_lock' | 'open_after';

export const PORTAL_FILTER_LABEL: Record<PortalFilter, string> = {
  g9_filed: 'GSTR-9 filed', g9_pending: 'GSTR-9 pending', g9_overdue: 'GSTR-9 overdue', g9_not_pulled: 'GSTR-9 not pulled',
  g9c_filed: 'GSTR-9C filed', g9c_pending: 'GSTR-9C pending', g9c_overdue: 'GSTR-9C overdue', g9c_not_pulled: 'GSTR-9C not pulled',
  all_filed: 'Every return filed', g9_filed_9c_open: 'GSTR-9 filed, 9C pending',
  lock_issue: 'Filed, working not locked', no_lock: 'Filed without lock', open_after: 'Open after filing',
};

/** filed / pending (incl. due soon and overdue) / not pulled (incl. pull failed); null when the return is not filed by this client. */
export const returnBucket = (k: FilingVerdictKey): PortalReturnBucket | null => {
  const f = verdictFilter(k);
  return f === 'overdue' ? 'pending' : f;
};

export interface PortalFilterRow {
  v9: FilingVerdictKey;
  v9c: FilingVerdictKey;
  /** The client files the return this year (or the portal shows it filed anyway). */
  files9: boolean;
  files9c: boolean;
  /** Each return's lock mark (filingLock.ts). */
  m9?: LockMark | null;
  m9c?: LockMark | null;
}

/** Whether a return counts for a client: it files it, or the portal shows it filed anyway. */
const counts9 = (r: PortalFilterRow) => r.files9 || returnBucket(r.v9) === 'filed';
const counts9c = (r: PortalFilterRow) => r.files9c || returnBucket(r.v9c) === 'filed';

/** Every portal filter a client falls in. */
export function portalFiltersOf(r: PortalFilterRow): Set<PortalFilter> {
  const out = new Set<PortalFilter>();
  const b9 = counts9(r) ? returnBucket(r.v9) : null;
  const b9c = counts9c(r) ? returnBucket(r.v9c) : null;
  if (b9) out.add(`g9_${b9}` as PortalFilter);
  if (b9 && r.v9 === 'overdue') out.add('g9_overdue');
  if (b9c) out.add(`g9c_${b9c}` as PortalFilter);
  if (b9c && r.v9c === 'overdue') out.add('g9c_overdue');
  if (b9 === 'filed' && (b9c === null || b9c === 'filed')) out.add('all_filed');
  if (b9 === 'filed' && b9c !== null && b9c !== 'filed') out.add('g9_filed_9c_open');
  [r.m9, r.m9c].forEach((m) => {
    if (!m) return;
    out.add('lock_issue');
    out.add(m.mark === 'without_lock' ? 'no_lock' : 'open_after');
  });
  return out;
}

/** Each filter's count over a list of clients. */
export function portalFilterCounts(rows: PortalFilterRow[]): Record<PortalFilter, number> & { base9: number; base9c: number } {
  const c = Object.fromEntries(Object.keys(PORTAL_FILTER_LABEL).map((k) => [k, 0])) as Record<PortalFilter, number>;
  let base9 = 0;
  let base9c = 0;
  rows.forEach((r) => {
    if (counts9(r) && returnBucket(r.v9)) base9++;
    if (counts9c(r) && returnBucket(r.v9c)) base9c++;
    portalFiltersOf(r).forEach((k) => { c[k]++; });
  });
  return { ...c, base9, base9c };
}

/** The extension version that runs the annual status pull. */
export const ANNUAL_STATUS_PULL_VERSION = '0.20.2';
/** The extension that also downloads one client's filed GSTR-9 / 9C PDF (mode annual_pdf_pull). */
export const ANNUAL_PDF_PULL_VERSION = '0.20.3';

// ───────────────────────── The filed PDF (2 Dec 2026) ─────────────────────────

/** The rows extension 0.20.3's annual_pdf_pull writes, one per return, with the stored PDF's address in summary.pdf_url. */
export const PDF_ROW: Record<AnnualReturnKind, string> = { 'GSTR-9': 'GSTR9_PDF', 'GSTR-9C': 'GSTR9C_PDF' };

/** One return's filed PDF as the last PDF pull left it. */
export interface AnnualPdf {
  /** The stored PDF (return-pdfs), checked to show the ARN; null when none was stored. */
  url: string | null;
  arn: string | null;
  /** Why no PDF was stored (not filed, no button, the PDF did not show the ARN…). */
  note: string | null;
  /** When the PDF pull last tried. */
  triedAt: string | null;
}

export interface PdfRow {
  status: string | null;
  arn: string | null;
  updated_at: string | null;
  pulled_at: string | null;
  summary: { pdf_url?: string | null; note?: string | null } | null;
}

/** A PDF row read: a stored PDF only with "PDF stored" and an address; any other status is the reason. */
export function readPdfRow(r: PdfRow | null | undefined): AnnualPdf | null {
  if (!r) return null;
  const s = (r.status ?? '').trim();
  const url = /^PDF stored$/i.test(s) && r.summary?.pdf_url ? String(r.summary.pdf_url) : null;
  const note = url ? null : (r.summary?.note || s.replace(/^(PDF FAILED|NOT FILED):\s*/i, '') || 'No PDF stored');
  return { url, arn: r.arn, note, triedAt: r.updated_at ?? r.pulled_at };
}

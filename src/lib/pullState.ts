// Whether a return held from the portal is whole (26 Dec 2026): one rule, used
// by the Pull dialog, "Fetch only what is missing", the last-pulled strip and
// the Data pulls sheet of every export, so a month with a gap never reads as
// "Pulled". Pure: scripts/verify-pull-state.mjs checks it under Node.
//
//   complete    every part the pull should bring is held
//   incomplete  figures are held, but some are missing or may be out of date;
//               `reason` says which, and the month is asked for again
//   failed      no figures, and the last pull ended in an error
//   none        no figures: never pulled, not filed, not generated, or the
//               portal is still preparing the file (`reason` says which)
export type HeldState = 'complete' | 'incomplete' | 'failed' | 'none';
export interface HeldVerdict {
  state: HeldState;
  /** Why it is not complete, in plain words (on a complete one, only what to know of it); else null. */
  reason: string | null;
  /** A later try that did not bring figures (ISO). */
  triedAt: string | null;
  /** The pull the figures held came from (ISO); null without figures. */
  pulledAt: string | null;
}

/** What the rule reads of a gst_filed_returns row: never the documents themselves. */
export interface HeldProbe {
  returnType: string;
  status: string | null;
  updatedAt: string | null;
  pulledAt: string | null;
  /** The last failed pull (20261226210000: kept beside the good figures, never over them). */
  lastError?: string | null;
  lastErrorAt?: string | null;
  /** The summary holds figures. */
  hasFigures: boolean;
  /** 2A: summary._meta. */
  meta?: Record<string, unknown> | null;
  /** 2B: the portal's file count, whether any document is held, and summary._gstk. */
  fc?: unknown;
  hasDocs?: boolean;
  gstk?: Record<string, unknown> | null;
  /** The GSTIN the figures say they are of, and the client's own: another's figures are no figures. */
  heldGstin?: string | null;
  ownGstin?: string | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const later = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && (!b || Date.parse(a) > Date.parse(b));

export const PULL_FAILED_RE = /^PULL FAILED/i;
/** The portal said there is no such return: an answer, not an error. */
export const NOT_THERE_RE = /^(NF$|NOT (FILED|GENERATED|FOUND))/i;
/** A GSTR-1 file the portal was still preparing. */
export const PREPARING_RE = /^PENDING/i;

const gstinOf = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() : '');
/**
 * The GSTIN of a held return when it is not the client's (26 Dec 2026: 16 live
 * 2Bs of two clients had been pulled while the portal was signed in as another
 * client). null when it is the client's own, or either is not stated. A 2A
 * states none.
 */
export function foreignGstin(held: unknown, own: string | null | undefined): string | null {
  const h = gstinOf(held); const o = gstinOf(own);
  return h.length === 15 && o.length === 15 && h !== o ? h : null;
}
const FOREIGN = (g: string) => `the figures held are of another GSTIN (${g}), so they are not used`;
/** Rows of returns with another GSTIN's figures taken out, as a failed pull. */
export const withoutForeign = <T extends { status: string | null; summary: unknown }>(rows: T[], own: string | null | undefined): T[] => rows.map((r) => {
  const s = isObj(r.summary) ? r.summary : {};
  const g = foreignGstin(s.gstin ?? (isObj(s.data) ? s.data.gstin : null), own);
  return g ? { ...r, summary: null, status: `PULL FAILED: ${FOREIGN(g)}` } : r;
});

/** The extension's own wording of a file the portal has withdrawn, in plain words. */
export const plainPullError = (s: string): string =>
  s.replace(/the file could not be downloaded or opened \(fetchCrossOriginAsBase64 -> HTTP 404\)/i, 'the portal no longer serves the file it prepared earlier (HTTP 404)');
const failText = (s: string) => plainPullError(s.replace(/^PULL FAILED:\s*/i, '')).slice(0, 200);
/** A GSTR-1 row's status and last error may be about its JSON file, not its section summary. */
export const ABOUT_FILE_RE = /\b(file|json|sections?|offline|download)\b/i;

const words = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const failedIn = (meta: Obj, list: string, count: string): number => {
  const l = meta[list];
  return Math.max(Array.isArray(l) ? l.length : 0, Number(meta[count]) || 0);
};

/** What a 2A pull missed: suppliers whose documents did not come, sections it could not read. */
export function gaps2A(meta: Obj | null | undefined): string[] {
  if (!meta) return [];
  const out: string[] = [];
  const parts: [string, string, string][] = [
    ['invoices', 'failedCtins', 'failed'], ['notes', 'cdnFailedCtins', 'cdnFailed'],
    ['amended invoices', 'b2baFailedCtins', 'b2baFailed'], ['amended notes', 'cdnaFailedCtins', 'cdnaFailed'],
  ];
  for (const [what, list, count] of parts) {
    const n = failedIn(meta, list, count);
    if (n) out.push(`${what} of ${words(n, 'supplier')} not read`);
  }
  if (meta.cdnProblem) out.push('credit and debit notes not read');
  return out;
}

/** The same, of a statement already read (src/lib/itcReco/types.ts StatementMeta). */
export const shortOf2A = (m: { failedSuppliers?: number | null; failedCtins?: string[] | null; cdnFailedSuppliers?: number | null; cdnFailedCtins?: string[] | null; cdnProblem?: string | null }): boolean =>
  !!((m.failedSuppliers ?? 0) || m.failedCtins?.length || (m.cdnFailedSuppliers ?? 0) || m.cdnFailedCtins?.length || m.cdnProblem);

/** What a 2B pull missed: a large 2B saved as its summary only, or with some of its files. */
export function gaps2B(p: Pick<HeldProbe, 'fc' | 'hasDocs' | 'gstk'>): string[] {
  const fc = Number(p.fc);
  const problem = isObj(p.gstk) && typeof p.gstk.problem === 'string' ? p.gstk.problem : null;
  if (Number.isFinite(fc) && fc > 0 && !p.hasDocs) return [`large 2B saved as its summary only (${words(fc, 'file')}), documents not read`];
  if (problem) return [`some of the 2B's files not read (${problem.slice(0, 160)})`];
  return [];
}

export function classifyHeld(p: HeldProbe | null | undefined): HeldVerdict {
  if (!p) return { state: 'none', reason: null, triedAt: null, pulledAt: null };
  const status = (p.status ?? '').trim();
  const aboutFile = p.returnType === 'GSTR1';
  // A failure after the figures held: written in last_error, or (before that column) over the status.
  const statusFailed = PULL_FAILED_RE.test(status) && !(aboutFile && p.hasFigures && ABOUT_FILE_RE.test(status));
  const err = p.lastError && !(aboutFile && p.hasFigures && ABOUT_FILE_RE.test(p.lastError)) && later(p.lastErrorAt, p.pulledAt)
    ? { text: failText(p.lastError), at: p.lastErrorAt! }
    : statusFailed ? { text: failText(status), at: p.updatedAt } : null;

  const foreign = p.hasFigures ? foreignGstin(p.heldGstin, p.ownGstin) : null;
  if (foreign) return { state: 'failed', reason: `The ${FOREIGN(foreign).slice(4)}. Pull again.`, triedAt: p.pulledAt ?? p.updatedAt, pulledAt: null };
  if (!p.hasFigures) {
    if (err) return { state: 'failed', reason: `The last pull failed: ${err.text}`, triedAt: err.at, pulledAt: null };
    if (/^NF$|^NOT FILED/i.test(status)) return { state: 'none', reason: 'The portal showed the return as not filed at the last pull.', triedAt: p.updatedAt, pulledAt: null };
    if (/^NOT GENERATED/i.test(status)) return { state: 'none', reason: 'The portal had not generated it at the last pull.', triedAt: p.updatedAt, pulledAt: null };
    if (NOT_THERE_RE.test(status)) return { state: 'none', reason: 'Not found on the portal at the last pull.', triedAt: p.updatedAt, pulledAt: null };
    if (PREPARING_RE.test(status) && !aboutFile) return { state: 'none', reason: status, triedAt: p.updatedAt, pulledAt: null };
    if (/^FILED$/i.test(status) && !aboutFile) return { state: 'failed', reason: 'Filed on the portal, but the last pull brought no figures.', triedAt: p.updatedAt, pulledAt: null };
    return { state: 'none', reason: null, triedAt: null, pulledAt: null };
  }

  const pulledAt = p.pulledAt ?? (statusFailed ? null : p.updatedAt);
  const reasons: string[] = [];
  if (p.returnType === 'GSTR3B' && NOT_THERE_RE.test(status)) reasons.push('pulled while still a draft, not the filed return');
  if (p.returnType === 'GSTR2A') reasons.push(...gaps2A(p.meta));
  if (p.returnType === 'GSTR2B') reasons.push(...gaps2B(p));
  if (err) reasons.push(`the last pull failed (${err.text}), so the figures are from an earlier one`);
  // The 2A's amendment sections (0.21.12) were never confirmed on the portal: said, but the month is not asked for again over them.
  const amend = p.returnType === 'GSTR2A' && p.meta && (p.meta.b2baProblem || p.meta.cdnaProblem) ? 'The amended documents of the 2A could not be read; its invoices and notes were.' : null;
  if (!reasons.length) return { state: 'complete', reason: amend, triedAt: null, pulledAt };
  const s = reasons.join('; ');
  return { state: 'incomplete', reason: `${s[0].toUpperCase()}${s.slice(1)}.`, triedAt: err ? err.at : null, pulledAt };
}

/** The probe of a row read with its whole summary. */
export function probeOfRow(returnType: string, r: { status?: string | null; summary?: unknown; updated_at?: string | null; pulled_at?: string | null; last_error?: string | null; last_error_at?: string | null }, ownGstin: string | null = null): HeldProbe {
  const top = isObj(r.summary) ? r.summary : {};
  const s = isObj(top.data) ? top.data : top;
  const dd = isObj(s.docdata) ? s.docdata : {};
  return {
    returnType, status: r.status ?? null, updatedAt: r.updated_at ?? null,
    pulledAt: r.pulled_at ?? (PULL_FAILED_RE.test(r.status ?? '') ? null : r.updated_at ?? null),
    lastError: r.last_error ?? null, lastErrorAt: r.last_error_at ?? null,
    hasFigures: Object.keys(top).length > 0,
    meta: isObj(top._meta) ? top._meta : null,
    fc: s.fc, hasDocs: Object.keys(dd).length > 0, gstk: isObj(s._gstk) ? s._gstk : null,
    heldGstin: typeof s.gstin === 'string' ? s.gstin : null, ownGstin,
  };
}

/**
 * A GSTR-1 record read "section by section" in which no section answered
 * (extension 0.19.1 to 0.21.2 saved those as complete: every section gave the
 * portal's web page instead of data): it holds no document and no HSN line.
 */
export const hollowGstr1 = (src: string | null | undefined, secs: Record<string, { problem?: string } | null> | null | undefined): boolean =>
  src === 'sections' && !!secs && typeof secs === 'object' && Object.values(secs).every((x) => !!x && !!x.problem);

export interface Gstr1JsonProbe {
  status: string | null; updatedAt: string | null; lastError?: string | null; lastErrorAt?: string | null;
  /** gst_filed_returns.full_json_pulled_at. */
  filePulledAt: string | null;
  /** full_json._gstk: how the file was read. */
  gstk: { complete?: boolean | string | null; source?: string | null; sections?: Record<string, { problem?: string } | null> | null } | null;
}

/** The filed GSTR-1's documents (its JSON file, or its sections read one by one). */
export function classifyGstr1Json(p: Gstr1JsonProbe | null | undefined): HeldVerdict {
  if (!p) return { state: 'none', reason: null, triedAt: null, pulledAt: null };
  const status = (p.status ?? '').trim();
  const waiting = PREPARING_RE.test(status) ? status.replace(/^PENDING:\s*/i, '') : null;
  const err = later(p.lastErrorAt, p.filePulledAt) && p.lastError ? { text: failText(p.lastError), at: p.lastErrorAt! }
    : PULL_FAILED_RE.test(status) ? { text: failText(status), at: p.updatedAt } : null;
  if (!p.filePulledAt) {
    if (err) return { state: 'failed', reason: `The last pull failed: ${err.text}`, triedAt: err.at, pulledAt: null };
    if (waiting) return { state: 'none', reason: `Last Pull: ${waiting}`, triedAt: p.updatedAt, pulledAt: null };
    if (NOT_THERE_RE.test(status)) return { state: 'none', reason: 'The portal showed the return as not filed at the last pull.', triedAt: p.updatedAt, pulledAt: null };
    return { state: 'none', reason: null, triedAt: null, pulledAt: null };
  }
  if (hollowGstr1(p.gstk?.source, p.gstk?.sections)) return { state: 'none', reason: 'The last pull saved no section of this month (the portal answered with web pages); Pull again.', triedAt: p.filePulledAt, pulledAt: null };
  const reasons: string[] = [];
  if (p.gstk && String(p.gstk.complete) === 'false') reasons.push('some GSTR-1 sections came short in the last pull');
  if (err) reasons.push(`the last pull failed (${err.text}), so the file is from an earlier one`);
  else if (waiting) reasons.push(`the portal was still preparing the file at a later pull (${waiting}), so the file held is from an earlier one`);
  if (!reasons.length) return { state: 'complete', reason: null, triedAt: null, pulledAt: p.filePulledAt };
  const s = reasons.join('; ');
  return { state: 'incomplete', reason: `${s[0].toUpperCase()}${s.slice(1)}.`, triedAt: err ? err.at : waiting ? p.updatedAt : null, pulledAt: p.filePulledAt };
}

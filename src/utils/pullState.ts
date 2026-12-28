// What a stored return's own state says to a reader of its figures: a draft
// the portal shows as not filed, or older figures kept while the latest pull is
// waiting or failed. Pure.
import { ABOUT_FILE_RE, plainPullError } from '@/lib/pullState';

export interface PullStateRow {
  status?: string | null;
  arn?: string | null;
  pulled_at?: string | null;
  updated_at?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A timestamp as its day in India, "05 Nov 2026"; '' when unreadable. */
export const istDay = (ts: string | null | undefined): string => {
  const ms = ts ? Date.parse(ts) : NaN;
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 330 * 60_000);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** The portal's own "not filed" for a period. */
export const isNotFiled = (row: PullStateRow | null | undefined): boolean =>
  !!row && !row.arn && /^(nf|not filed)\b/i.test((row.status ?? '').trim());

export const isFiled = (row: PullStateRow | null | undefined): boolean =>
  !!row && (!!row.arn || /^fil(ed)?$/i.test((row.status ?? '').trim()));

const FAILED_RE = /^\s*(PENDING|PULL FAILED)\s*:?\s*/i;

/**
 * Why the figures held may not be the portal's latest, in words; null when the
 * last pull brought them. `label` names the return and month.
 */
export function staleWords(row: PullStateRow | null | undefined, label: string): string | null {
  if (!row) return null;
  const s = (row.status ?? '').trim();
  const pending = /^PENDING/i.test(s);
  const failed = /^PULL FAILED/i.test(s);
  // An error older than the last good pull has been overcome.
  const at = Date.parse(row.last_error_at ?? ''), got = Date.parse(row.pulled_at ?? '');
  const laterError = !!row.last_error && !(Number.isFinite(at) && Number.isFinite(got) && at <= got);
  if (!pending && !failed && !laterError) return null;
  const why = plainPullError(String(row.last_error || s)).replace(FAILED_RE, '').replace(/\|/g, '/').replace(/\s*\.\s*$/, '').trim().slice(0, 160);
  const day = istDay(row.pulled_at);
  return `${label}: the latest pull ${pending && !laterError ? 'is still waiting for the portal' : 'did not complete'}${why ? ` (${why})` : ''}, so these figures are from an earlier pull${day ? ` of ${day}` : ''}`;
}

const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** The GSTIN a pulled return says it belongs to; '' where it names none (a GSTR-2A never does). */
export const gstinInside = (row: { summary?: unknown; full_json?: unknown } | null | undefined): string => {
  const s = objOf(row?.summary);
  const own = [s.gstin, objOf(s.data).gstin, objOf(s.docdata).gstin, objOf(row?.full_json).gstin].find((g) => typeof g === 'string' && g.trim());
  return String(own ?? '').trim().toUpperCase();
};

/** Why a stored return must not be read for this client: the file inside it is another GSTIN's. Null when it is its own. */
export function wrongGstinWords(row: { summary?: unknown; full_json?: unknown } | null | undefined, clientGstin: string | null | undefined, label: string): string | null {
  const inside = gstinInside(row), own = (clientGstin ?? '').trim().toUpperCase();
  return inside && own && inside !== own
    ? `the ${label} held is of another GSTIN (${inside}), not this client's (${own}), so it is not used: pull it again` : null;
}

/** Both states as one sentence for a report, or null. */
export function stateWords(row: PullStateRow | null | undefined, label: string): string | null {
  const parts = [
    isNotFiled(row) ? `${label} is not filed on the portal: the figures are its saved draft` : null,
    staleWords(row, label),
  ].filter((x): x is string => !!x);
  return parts.length ? parts.join('. ') : null;
}

/** The same for figures read from the portal's section summary: a pull that failed over the return's file says nothing about them. */
export const summaryWords = (row: PullStateRow | null | undefined, label: string): string | null => {
  const aboutFile = (s: string | null | undefined) => (s && FAILED_RE.test(s) && ABOUT_FILE_RE.test(s) ? null : s);
  return stateWords(row && { ...row, status: aboutFile(row.status), last_error: ABOUT_FILE_RE.test(row.last_error ?? '') ? null : row.last_error }, label);
};

/** A subtitle with its notes as segments of their own ("Note: …"), blanks left out. */
export const withNotes = (subtitle: string, notes: (string | null | undefined)[]): string =>
  [subtitle, ...notes.filter((n): n is string => !!n).map((n) => `Note: ${n.replace(/\s*\|\s*/g, ' / ')}`)].join('   |   ');

// When a Reports Hub report's figures were last pulled from the portal, in
// words: one formatter for every pull time (India time, whatever the browser's
// zone), one summary line per source for the preview header, and the "Data
// pulls" sheet / section every export carries. Pure (type-only imports), so
// scripts/verify-pull-stamps.mjs checks it under Node.
//
// The stamps themselves come from src/lib/pullCoverage.ts (ReportsPage puts
// them on the built table as `table.pulls`).
import type { ReportPullStamp, ReportSheet, RowTone } from '@/utils/allClientsReports';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** India has one offset all year (no daylight saving): UTC + 5:30. */
const IST_OFFSET_MS = 330 * 60_000;

const toTime = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/**
 * "30 Nov 2026, 3:35 pm IST" for an ISO time, in India time whatever the
 * browser's zone; "Not pulled" for none (or a time that cannot be read).
 */
export function formatPulledAt(iso: string | null | undefined, none = 'Not pulled'): string {
  const t = toTime(iso);
  if (t === null) return none;
  const d = new Date(t + IST_OFFSET_MS);
  const h24 = d.getUTCHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h12}:${mm} ${h24 < 12 ? 'am' : 'pm'} IST`;
}

/** The India date of an ISO time as YYYY-MM-DD (not toISOString().slice(0, 10), which is the UTC date). */
export function istDate(iso: string | null | undefined): string | null {
  const t = toTime(iso);
  if (t === null) return null;
  return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "30-Nov-2026" (the reports' date style) for an ISO time, in India time; '' for none. */
export function formatPulledDate(iso: string | null | undefined): string {
  const t = toTime(iso);
  if (t === null) return '';
  const d = new Date(t + IST_OFFSET_MS);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/** A pull state in words. */
export const PULL_STATE_LABEL: Record<ReportPullStamp['state'], string> = {
  saved: 'Pulled',
  partial: 'Incomplete',
  failed: 'Failed',
  missing: 'Not pulled',
};

/** A pull state's tint (the exports' RowTone and the preview's chips). */
export const PULL_STATE_TONE: Record<ReportPullStamp['state'], RowTone> = {
  saved: 'good',
  partial: 'warn',
  failed: 'bad',
  missing: 'muted',
};

/** Sort key of a period: chronological, an FY placed at its first month (April); no period last. */
const periodKey = (p: string | null): number => {
  if (!p) return Number.MAX_SAFE_INTEGER;
  const m = /^(\d{2})\/(\d{4})$/.exec(p);
  if (m) return +m[2] * 100 + +m[1];
  const fy = /(\d{4})/.exec(p);
  return fy ? +fy[1] * 100 + 3.5 : Number.MAX_SAFE_INTEGER - 1;
};

/** The stamps in reading order: client first, then by GSTIN / client, then by period. */
export function sortStamps(stamps: ReportPullStamp[]): ReportPullStamp[] {
  return [...stamps].sort((a, b) => {
    const wa = a.who ?? '';
    const wb = b.who ?? '';
    if (wa !== wb) return wa === '' ? -1 : wb === '' ? 1 : wa.localeCompare(wb);
    return periodKey(a.period) - periodKey(b.period);
  });
}

/** The latest pull among the stamps (ISO), or null when none brought figures. */
export function latestPull(stamps: ReportPullStamp[]): string | null {
  let best: string | null = null;
  let bt = -Infinity;
  for (const s of stamps) {
    const t = toTime(s.pulledAt);
    if (t !== null && t > bt) { bt = t; best = s.pulledAt; }
  }
  return best;
}

/** The earliest pull among the stamps (ISO), or null when none brought figures. */
export function earliestPull(stamps: ReportPullStamp[]): string | null {
  let best: string | null = null;
  let bt = Infinity;
  for (const s of stamps) {
    const t = toTime(s.pulledAt);
    if (t !== null && t < bt) { bt = t; best = s.pulledAt; }
  }
  return best;
}

export interface SourcePullSummary {
  source: string;
  stamps: ReportPullStamp[];
  /** Periods with figures held (saved or partial). */
  held: number;
  total: number;
  partial: ReportPullStamp[];
  failed: ReportPullStamp[];
  missing: ReportPullStamp[];
  latest: string | null;
  earliest: string | null;
  /** "months", "years" or "periods" (by what the periods are). */
  unit: string;
  /** How many GSTINs / clients the stamps span (1 = only the client picked). */
  whoCount: number;
  /** Data not kept by period (notices, profile): one stamp, no count. */
  unperiodised: boolean;
}

/** One summary per source, in the order the sources first appear. */
export function summarisePulls(stamps: ReportPullStamp[]): SourcePullSummary[] {
  const by = new Map<string, ReportPullStamp[]>();
  for (const s of stamps) {
    const list = by.get(s.source);
    if (list) list.push(s); else by.set(s.source, [s]);
  }
  return [...by.entries()].map(([source, list]) => {
    const sorted = sortStamps(list);
    const allMonths = sorted.every((s) => s.period && /^\d{2}\/\d{4}$/.test(s.period));
    const allYears = sorted.every((s) => s.period && /^FY\b/i.test(s.period));
    const whoCount = new Set(sorted.map((s) => s.who ?? '')).size;
    return {
      source,
      stamps: sorted,
      held: sorted.filter((s) => s.state === 'saved' || s.state === 'partial').length,
      total: sorted.length,
      partial: sorted.filter((s) => s.state === 'partial'),
      failed: sorted.filter((s) => s.state === 'failed'),
      missing: sorted.filter((s) => s.state === 'missing'),
      latest: latestPull(sorted),
      earliest: earliestPull(sorted),
      unit: allMonths ? 'months' : allYears ? 'years' : 'periods',
      whoCount,
      unperiodised: sorted.every((s) => !s.period),
    };
  });
}

const LIST_MAX = 6;

/** "Jan 2026, Feb 2026" (with the GSTIN / client when the source spans several), "+N more" past six. */
function listOf(stamps: ReportPullStamp[], withWho: boolean): string {
  const names = stamps.map((s) => (withWho && s.who ? `${s.periodLabel} · ${s.who}` : s.periodLabel));
  const shown = names.slice(0, LIST_MAX).join(', ');
  return names.length > LIST_MAX ? `${shown} +${names.length - LIST_MAX} more` : shown;
}

/**
 * One short line per source, e.g.
 * "GSTR-3B: 12 of 12 months · last pulled 30 Nov 2026, 3:35 pm IST (earliest 2 Oct 2026, 11:10 am IST)"
 * "GSTR-1: 9 of 12 months · 3 not pulled (Jan 2026, Feb 2026, Mar 2026) · last pulled …"
 */
export function pullSummaryLine(s: SourcePullSummary): string {
  const parts: string[] = [];
  const withWho = s.whoCount > 1;
  if (!s.unperiodised) {
    const across = withWho ? ` across ${s.whoCount} GSTINs / clients` : '';
    if (s.total === 1 && !withWho) parts.push(s.stamps[0].periodLabel);
    else parts.push(`${s.held} of ${s.total} ${s.unit === 'months' && s.total === 1 ? 'month' : s.unit === 'years' && s.total === 1 ? 'year' : s.unit}${across}`);
  }
  if (s.partial.length) parts.push(`${s.partial.length} incomplete (${listOf(s.partial, withWho)}${s.partial.length === 1 && s.partial[0].note ? `: ${s.partial[0].note.replace(/\.$/, '')}` : ''})`);
  const lone = s.total === 1 && !withWho;
  if (s.failed.length && !lone) parts.push(`${s.failed.length} failed (${listOf(s.failed, withWho)})`);
  if (s.missing.length && !lone) parts.push(`${s.missing.length} not pulled (${listOf(s.missing, withWho)})`);
  if (s.latest) {
    const latest = formatPulledAt(s.latest);
    const earliest = s.earliest ? formatPulledAt(s.earliest) : latest;
    parts.push(earliest !== latest ? `last pulled ${latest} (earliest ${earliest})` : `last pulled ${latest}`);
  } else if (s.unperiodised || lone) {
    parts.push(s.failed.length ? `not pulled (last try failed${s.failed[0].note ? `: ${s.failed[0].note}` : ''})` : 'not pulled');
  }
  return `${s.source}: ${parts.join(' · ')}`;
}

/** The summary lines of every source (pullSummaryLine each). */
export function pullSummaryLines(stamps: ReportPullStamp[]): string[] {
  return summarisePulls(stamps).map(pullSummaryLine);
}

/** The worst state among a source's stamps (for the line's tint). */
export function worstState(stamps: ReportPullStamp[]): ReportPullStamp['state'] {
  if (stamps.some((s) => s.state === 'failed')) return 'failed';
  if (stamps.some((s) => s.state === 'missing')) return 'missing';
  if (stamps.some((s) => s.state === 'partial')) return 'partial';
  return 'saved';
}

export interface PullGridRow {
  key: string;
  label: string;
  who: string | null;
  cells: Record<string, ReportPullStamp | undefined>;
}

/** The month-by-month grid: one row per period (and GSTIN / client), one cell per source. */
export function pullGrid(stamps: ReportPullStamp[]): { sources: string[]; rows: PullGridRow[] } {
  const rows = new Map<string, PullGridRow>();
  for (const s of sortStamps(stamps)) {
    const key = `${s.who ?? ''}|${s.period ?? ''}`;
    let row = rows.get(key);
    if (!row) { row = { key, label: s.periodLabel, who: s.who ?? null, cells: {} }; rows.set(key, row); }
    row.cells[s.source] = s;
  }
  return { sources: [...new Set(stamps.map((s) => s.source))], rows: [...rows.values()] };
}

/** The identification strip's "Last pulled" field (the latest pull over every source), or null without stamps. */
export function lastPulledField(stamps: ReportPullStamp[] | undefined): { label: string; value: string } | null {
  if (!stamps?.length) return null;
  return { label: 'Last pulled', value: formatPulledAt(latestPull(stamps)) };
}

/** The "Data pulls" sheet of every export (Excel sheet, PDF section): one row per source and period. */
export function pullsSheet(stamps: ReportPullStamp[]): ReportSheet {
  const sorted = summarisePulls(stamps).flatMap((s) => s.stamps);
  const withWho = sorted.some((s) => s.who);
  const withTry = sorted.some((s) => s.triedAt);
  const headers = ['Source', ...(withWho ? ['GSTIN / Client'] : []), 'Period', 'Status', 'Last pulled (IST)', ...(withTry ? ['Last try (IST)'] : []), 'Note'];
  const rows = sorted.map((s) => [
    s.source,
    ...(withWho ? [s.who ?? ''] : []),
    s.periodLabel,
    PULL_STATE_LABEL[s.state],
    formatPulledAt(s.pulledAt),
    ...(withTry ? [s.triedAt ? formatPulledAt(s.triedAt) : ''] : []),
    s.note ?? '',
  ]);
  return {
    name: 'Data pulls',
    title: 'Data pulls',
    headers,
    rows,
    columnWidths: headers.map((h) => (h === 'Note' ? 48 : h.startsWith('Last') ? 26 : h === 'Source' ? 22 : h === 'GSTIN / Client' ? 22 : 14)),
    rowTones: sorted.map((s) => PULL_STATE_TONE[s.state]),
    toneColumn: headers.indexOf('Status'),
    notes: [
      ...pullSummaryLines(stamps),
      '"Incomplete" means figures are held but some are missing or may be out of date: the Note says which, and Fetch missing asks for the month again. Times are India Standard Time. "Last pulled" is the last pull from the portal that brought figures; "Last try" a later attempt that did not.',
    ],
  };
}

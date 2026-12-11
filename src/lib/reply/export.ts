// Annexure exports, as Big4 working papers through the Reports Hub kit
// (src/lib/reportExport: ExcelJS workbook and jsPDF on the firm's letterhead,
// identification strip, stat band, running heads, "page x of y" footers).
// The working becomes one ReportTable: the per-head summary (with the
// headline, notes and what was not compared under it), the first annexure
// table as the main sheet, then the reconciliation, every other table and the
// data the working needed, one sheet / PDF section each. Every row of an
// annexure table carries its source in words: table · period · ARN · pulled.
// "Annexure N" heads the file when the saved row has its number
// (reply_annexures.annexure_no). Loaded on demand from the Evidence tab.
import { toast } from 'sonner';
import type { ColumnGroup, ReportKpi, ReportMetaField, ReportSheet, ReportSummary, ReportTable, RowKind, RowTone } from '@/utils/allClientsReports';
import type { AnnexureRow, AnnexureSummary, AnnexureTable, CellValue, Readiness, SourceRef } from './types';
import { HEAD_LABEL, HEADS } from './types';
import { periodLabel, periodsLabel } from './periods';
import { STATE_WORDS } from './recipes/common';

export interface ExportModel {
  title: string;
  status: string;
  periods: string[];
  summary: AnnexureSummary;
  tables: AnnexureTable[];
  readiness: Readiness | null;
  client: { name: string; gstin: string | null };
  notice: { reference: string | null; form: string | null };
  /** The saved version the file is (number null: not saved — the file says so). */
  version: { number: number | null; by: string | null; at: string | null };
  /** reply_annexures.annexure_no of the saved row, when it has one. */
  annexureNo?: number | null;
}

const when = (ts: string | null | undefined): string => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
};

/** "GSTR-3B · Apr 2023 · ARN AA2405230012345 · pulled 05 Oct 2026, 10:42". */
export const sourceWords = (r: SourceRef): string =>
  [r.label ?? r.table, r.period && /^\d{2}\/\d{4}$/.test(r.period) ? periodLabel(r.period) : r.period, r.arn ? `ARN ${r.arn}` : null, r.pulled_at ? `pulled ${when(r.pulled_at)}` : null]
    .filter(Boolean).join(' · ');
export const sourcesWords = (rs: SourceRef[], total: boolean): string => (rs.length ? rs.map(sourceWords).join('; ') : total ? 'Total of the rows above' : '');

/** jsPDF's standard fonts are WinAnsi: no ₹, no minus sign, no curly quotes beyond its set. */
export const pdfSafe = (t: string): string =>
  t.replace(/₹/g, 'Rs ').replace(/[−‒–—]/g, '-').replace(/•/g, '-').replace(/…/g, '...').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^ -~\u00a0-\u00ff]/g, '?');

/** "Annexure 2 — GSTR-1 v GSTR-3B: output tax", or the title alone. */
export const annexureTitle = (m: Pick<ExportModel, 'title' | 'annexureNo'>): string =>
  m.annexureNo ? `Annexure ${m.annexureNo} — ${m.title}` : m.title;

// ── The working as one ReportTable ─────────────────────────────────────────
type Cell = string | number;
const cell = (v: CellValue | undefined): Cell => (v === null || v === undefined ? '' : v);
const fig = (v: number | null | undefined): Cell => (v === null || v === undefined ? '' : Math.abs(v) < 0.005 ? 0 : v);

/** Headers must be unique: a grouped column is "<group> <label>", printed as its label under the group band. */
function sheetOf(t: AnnexureTable, name: string): ReportSheet {
  const headers = [...t.columns.map((c) => (c.group ? `${c.group} ${c.label}` : c.label)), 'Source'];
  const headerLabels = [...t.columns.map((c) => c.label), 'Source'];
  let groups: ColumnGroup[] | undefined;
  if (t.columns.some((c) => c.group)) {
    groups = [];
    for (const c of [...t.columns, { group: '' } as { group?: string }]) {
      const label = c.group ?? '';
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.span += 1; else groups.push({ label, span: 1 });
    }
  }
  const kindOf = (r: AnnexureRow): RowKind => (r.kind === 'total' ? 'total' : 'data');
  const toneOf = (r: AnnexureRow): RowTone | null => (r.kind === 'missing' ? 'warn' : r.kind === 'info' ? 'muted' : null);
  return {
    name, title: t.title, headers, headerLabels, columnGroups: groups,
    rows: t.rows.map((r) => [...t.columns.map((c) => cell(r.cells[c.key])), sourcesWords(r._source, r.kind === 'total')]),
    rowKinds: t.rows.map(kindOf), rowTones: t.rows.map(toneOf), toneColumn: t.columns.length,
    columnWidths: [...t.columns.map((c) => (c.kind === 'money' ? 15 : c.key === 'treatment' || c.key === 'item' ? 44 : 16)), 60],
    notes: t.note ? [t.note] : [],
    // Excel keeps the Source column; the PDF too, narrow, unless the table is very wide.
    pdfColumns: t.columns.length > 14 ? t.columns.map((_, i) => i) : undefined,
  };
}

function readinessSheet(r: Readiness): ReportSheet {
  const rows: Cell[][] = [];
  for (const s of r.sources) for (const c of s.cells) {
    rows.push([s.label, s.scope === 'fy' ? `FY ending ${periodLabel(c.period)}` : periodLabel(c.period), STATE_WORDS[c.state], c.status ?? '', when(c.pulled_at), c.arn ?? '', c.context ? 'Timing (same FY)' : 'The notice period']);
  }
  return {
    name: 'Data used', title: `Data the working needs (${r.period.label})`,
    headers: ['Source', 'Period', 'State', 'Portal status', 'Pulled', 'ARN', 'Used for'],
    rows, columnWidths: [34, 18, 14, 30, 20, 20, 18], toneColumn: 2,
    rowTones: rows.map((x) => (x[2] === 'ready' ? 'good' : x[2] === 'not due yet' ? 'muted' : 'warn')),
    notes: r.notes,
  };
}

function summaryOf(m: ExportModel): ReportSummary {
  const s = m.summary;
  const notes = [
    s.headline,
    ...(s.notice_basis ? [`Per the notice: ${s.notice_basis}.`] : []),
    ...s.notes,
    ...s.missing.map((x) => `Not compared: ${x}`),
    ...(s.documents ?? []).map((x) => `Document needed: ${x}`),
  ];
  if (s.heads.length) {
    return {
      title: 'Result per head',
      headers: ['Head', 'Per the notice', `Computed`, 'Difference', 'Explained', 'To pay'],
      rows: [
        ...s.heads.map((h) => [HEAD_LABEL[h.head], fig(h.notice), fig(h.computed), fig(h.difference), fig(h.explained), fig(h.to_pay)]),
        ['Total', fig(s.notice_total), fig(s.computed_total), '', fig(s.explained_total), fig(s.to_pay_total)],
      ],
      rowKinds: [...s.heads.map(() => 'data' as RowKind), 'total'],
      columnWidths: [16, 18, 18, 18, 18, 18],
      notes: [`Computed: ${s.computed_label}.`, ...notes],
    };
  }
  return { title: 'Result', headers: ['Result'], rows: [[s.headline]], columnWidths: [100], notes: notes.slice(1) };
}

function linesSheet(s: AnnexureSummary): ReportSheet | null {
  if (!s.lines.length) return null;
  return {
    name: 'Reconciliation', title: 'Reconciliation per head',
    headers: ['Line', ...HEADS.map((h) => HEAD_LABEL[h]), 'Note'],
    rows: s.lines.map((l) => [l.label, ...HEADS.map((h) => fig(l.values[h] ?? null)), l.note ?? '']),
    rowKinds: s.lines.map((l) => (l.kind === 'result' ? 'total' : 'data')),
    rowTones: s.lines.map((l) => (l.kind === 'reconciling' ? 'info' : l.kind === 'info' ? 'muted' : null)),
    columnWidths: [52, 16, 16, 16, 16, 30],
  };
}

/** The working as a Reports Hub table (pure: no ExcelJS, no jsPDF), for both exports and the checks. */
export function annexureReport(m: ExportModel): ReportTable {
  const s = m.summary;
  const title = annexureTitle(m);
  const meta: ReportMetaField[] = [
    { label: 'Client', value: m.client.name },
    ...(m.client.gstin ? [{ label: 'GSTIN', value: m.client.gstin }] : []),
    { label: 'Notice', value: `${m.notice.form ?? ''} ${m.notice.reference ?? ''}`.trim() || '—' },
    ...(m.annexureNo ? [{ label: 'Annexure', value: String(m.annexureNo) }] : []),
    { label: 'Period', value: m.periods.length ? periodsLabel(m.periods) : 'Not stated' },
    { label: 'Status', value: m.status },
    {
      label: 'Version',
      value: m.version.number
        ? `${m.version.number}${m.version.by ? `, built by ${m.version.by}` : ''}${m.version.at ? `, ${when(m.version.at)}` : ''}`
        : 'Not saved (computed when exported)',
    },
  ];
  const kpis: ReportKpi[] = s.heads.length ? [
    { label: 'Per the notice', value: s.notice_total ?? '—' },
    { label: 'Computed', value: s.computed_total },
    { label: 'Explained', value: s.explained_total ?? '—' },
    { label: 'To pay', value: s.to_pay_total, tone: s.to_pay_total > 0 ? 'bad' : 'good', note: s.to_pay_total > 0 ? 'After timing and payments' : 'Nothing left' },
  ] : [];
  const used = new Set<string>();
  const nameOf = (x: string) => {
    const base = x.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').slice(0, 28).trim() || 'Sheet';
    let n = base, i = 2;
    while (used.has(n)) n = `${base.slice(0, 26)} ${i++}`;
    used.add(n);
    return n;
  };
  ['Summary', 'Data pulls'].forEach((n) => used.add(n));
  const sheets = m.tables.map((t) => sheetOf(t, nameOf(t.title)));
  const [main, ...rest] = sheets;
  const lines = linesSheet(s);
  const extra = [...(lines ? [{ ...lines, name: nameOf(lines.name) }] : []), ...rest, ...(m.readiness?.sources.length ? [{ ...readinessSheet(m.readiness), name: nameOf('Data used') }] : [])];
  const fileNameBase = ['Evidence', m.annexureNo ? `Annexure_${m.annexureNo}` : '', m.client.name, m.notice.form ?? '', m.notice.reference ?? '', m.title.split(':')[0], m.version.number ? `v${m.version.number}` : 'unsaved']
    .filter(Boolean).join('_');
  const base = main ?? extra.shift() ?? { name: 'Result', title: 'Result', headers: ['Result'], rows: [[s.headline]], columnWidths: [100] };
  return {
    title,
    subtitle: meta.map((f) => `${f.label}: ${f.value}`).join(' | '),
    meta,
    kpis,
    summary: summaryOf(m),
    headers: base.headers,
    headerLabels: base.headerLabels,
    columnGroups: base.columnGroups,
    rows: base.rows,
    rowKinds: base.rowKinds,
    rowTones: base.rowTones,
    toneColumn: base.toneColumn,
    columnWidths: base.columnWidths,
    pdfColumns: base.pdfColumns,
    sheetName: base.name,
    fileNameBase,
    extraSheets: extra,
  };
}

// ── Downloads ──────────────────────────────────────────────────────────────
/** Excel working paper. Never throws: a failure is a toast (the caller may not await it). */
export async function exportAnnexureXlsx(m: ExportModel): Promise<void> {
  try {
    const { downloadReportXlsx } = await import('@/lib/reportExport/excel');
    await downloadReportXlsx(annexureReport(m));
  } catch (e) {
    toast.error(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** PDF working paper on the firm's letterhead. Never throws: a failure is a toast. */
export async function exportAnnexurePdf(m: ExportModel): Promise<void> {
  try {
    const { downloadReportPdf } = await import('@/lib/reportExport/pdf');
    await downloadReportPdf(annexureReport(m));
  } catch (e) {
    toast.error(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
  }
}

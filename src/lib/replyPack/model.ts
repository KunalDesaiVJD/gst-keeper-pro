// The reply pack (audit of 11 December 2026): one file to file or send, made
// of the reply (the version filed, else the approved one, else the latest
// marked DRAFT), the annexure index and each current annexure's working,
// labelled "Annexure N" by its stable number (reply_annexures.annexure_no).
// The same model feeds the Word file (docxKit) and the PDF (reportTheme), as
// the house's other working papers. Pure: no React, no database.
import { sourcesWords } from '@/lib/reply/export';
import { periodsLabel } from '@/lib/reply/periods';
import { HEAD_LABEL, HEADS, type AnnexureSummary, type AnnexureTable, type CellValue } from '@/lib/reply/types';
import { docHrefAbsolute } from '@/lib/docLinks';

export interface PackDraft { id: string; version: number; status: string; body: string; reviewed_by_name: string | null; reviewed_at: string | null; filed_at?: string | null }

export interface PackAnnexureRow {
  id: string;
  annexure_no: number | null;
  recipe_key: string;
  title: string | null;
  status: string;
  periods: string[] | null;
  financial_year: string | null;
  version: number;
  generated_at: string;
  generated_by_name: string | null;
  summary: unknown;
  tables: unknown;
}

export interface PackTable {
  title: string;
  note?: string;
  headers: string[];
  rows: string[][];
  align: ('left' | 'right')[];
  /** Rows printed bold (totals). */
  bold: number[];
}

export interface PackAnnexure {
  no: number | null;
  label: string;
  title: string;
  period: string;
  status: string;
  version: number;
  builtBy: string;
  headline: string;
  tables: PackTable[];
  notes: { label: string; items: string[] }[];
}

export interface ReplyPackModel {
  /** "Reply to FORM GST ASMT 10" etc. */
  title: string;
  client: { name: string; gstin: string | null };
  notice: { form: string | null; reference: string | null; issued: string | null; due: string | null; link: string | null };
  draft: PackDraft | null;
  /** Approved or filed: printed as final; otherwise marked DRAFT. */
  final: boolean;
  /** "v3, approved by Partner on 10 Dec 2026". */
  draftLine: string;
  annexures: PackAnnexure[];
  fileBase: string;
  preparedOn: string;
}

const INR2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? INR2.format(Math.abs(v) < 0.005 ? 0 : v) : '');
const cell = (v: CellValue, kind: string): string =>
  v === null || v === undefined ? '' : kind === 'money' && typeof v === 'number' ? money(v) : String(v);
const dmy = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
};

/** The version the pack prints: the one filed, else the newest approved, else the newest. */
export function packDraft(drafts: PackDraft[], filedDraftId: string | null | undefined): PackDraft | null {
  const byNewest = [...drafts].sort((a, b) => b.version - a.version);
  return byNewest.find((d) => d.id === filedDraftId)
    ?? byNewest.find((d) => d.status === 'filed')
    ?? byNewest.find((d) => d.status === 'approved')
    ?? byNewest[0] ?? null;
}

const isFinal = (d: PackDraft | null) => !!d && (d.status === 'approved' || d.status === 'filed');

function summaryTables(s: AnnexureSummary): PackTable[] {
  const out: PackTable[] = [];
  if (s.heads?.length) {
    out.push({
      title: 'Summary by head',
      note: s.notice_basis ? `Per the notice: ${s.notice_basis}` : undefined,
      headers: ['Head', 'Per the notice', `Computed${s.computed_label ? ` (${s.computed_label})` : ''}`, 'Difference', 'Explained', 'To pay'],
      rows: [
        ...s.heads.map((h) => [HEAD_LABEL[h.head] ?? String(h.head).toUpperCase(), money(h.notice), money(h.computed), money(h.difference), money(h.explained), money(h.to_pay)]),
        ['Total', money(s.notice_total), money(s.computed_total), '', money(s.explained_total), money(s.to_pay_total)],
      ],
      align: ['left', 'right', 'right', 'right', 'right', 'right'],
      bold: [s.heads.length],
    });
  }
  if (s.lines?.length) {
    out.push({
      title: 'Reconciliation',
      headers: ['Item', ...HEADS.map((h) => HEAD_LABEL[h]), 'Note'],
      rows: s.lines.map((l) => [l.label, ...HEADS.map((h) => money(l.values?.[h] ?? null)), l.note ?? '']),
      align: ['left', 'right', 'right', 'right', 'right', 'left'],
      bold: s.lines.map((l, i) => (l.kind === 'result' ? i : -1)).filter((i) => i >= 0),
    });
  }
  return out;
}

function annexureTable(t: AnnexureTable): PackTable {
  return {
    title: t.title,
    note: t.note,
    headers: [...t.columns.map((c) => (c.group ? `${c.group}: ${c.label}` : c.label)), 'Source'],
    rows: t.rows.map((r) => [...t.columns.map((c) => cell(r.cells[c.key] ?? null, c.kind)), sourcesWords(r._source ?? [], r.kind === 'total')]),
    align: [...t.columns.map((c) => (c.kind === 'money' || c.kind === 'int' ? 'right' as const : 'left' as const)), 'left'],
    bold: t.rows.map((r, i) => (r.kind === 'total' ? i : -1)).filter((i) => i >= 0),
  };
}

const asSummary = (v: unknown): AnnexureSummary | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as AnnexureSummary) : null);
const asTables = (v: unknown): AnnexureTable[] => (Array.isArray(v) ? (v as AnnexureTable[]).filter((t) => t && Array.isArray(t.columns) && Array.isArray(t.rows)) : []);

/** The annexures a reply cites: current, ready or part ready, by their number. */
export function packAnnexures(rows: PackAnnexureRow[]): PackAnnexure[] {
  return rows
    .filter((a) => a.status === 'ready' || a.status === 'partial')
    .sort((a, b) => (a.annexure_no ?? 1e6) - (b.annexure_no ?? 1e6) || a.generated_at.localeCompare(b.generated_at))
    .map((a) => {
      const s = asSummary(a.summary);
      const label = a.annexure_no ? `Annexure ${a.annexure_no}` : 'Annexure';
      return {
        no: a.annexure_no,
        label,
        title: a.title || a.recipe_key.replace(/_/g, ' '),
        period: [a.periods?.length ? periodsLabel(a.periods) : null, a.financial_year ? `FY ${a.financial_year}` : null].filter(Boolean).join(' · '),
        status: a.status === 'partial' ? 'Part ready' : 'Ready',
        version: a.version,
        builtBy: [a.generated_by_name, dmy(a.generated_at)].filter(Boolean).join(', '),
        headline: s?.headline ?? '',
        tables: [...(s ? summaryTables(s) : []), ...asTables(a.tables).map(annexureTable)],
        notes: s ? ([['Notes', s.notes ?? []], ['Not compared', s.missing ?? []], ['Documents needed', s.documents ?? []]] as [string, string[]][])
          .filter(([, l]) => l.length).map(([label, items]) => ({ label, items })) : [],
      };
    });
}

/** "FORM GST ASMT 10" (the reply's own wording has no dash). */
const formWords = (code: string | null | undefined) => {
  if (!code) return 'the notice';
  const c = code.replace(/[-‐-―−]+/g, ' ').trim();
  return /^GSTR/i.test(c) ? `FORM ${c}` : `FORM GST ${c}`;
};

export function buildReplyPack(input: {
  client: { name: string; gstin: string | null } | null;
  notice: { form_code: string | null; reference_number: string | null; case_id?: string | null; issue_date: string | null; pdf_url?: string | null; filed_draft_id?: string | null };
  due: string | null;
  drafts: PackDraft[];
  annexures: PackAnnexureRow[];
  now?: Date;
}): ReplyPackModel {
  const draft = packDraft(input.drafts, input.notice.filed_draft_id);
  const final = isFinal(draft);
  const now = input.now ?? new Date();
  const ref = input.notice.reference_number || input.notice.case_id || null;
  const draftLine = !draft ? 'No reply draft yet'
    : draft.status === 'filed' ? `Version ${draft.version}, filed${draft.filed_at ? ` (logged ${dmy(draft.filed_at)})` : ''}`
    : draft.status === 'approved' ? `Version ${draft.version}, approved${draft.reviewed_by_name ? ` by ${draft.reviewed_by_name}` : ''}${draft.reviewed_at ? ` on ${dmy(draft.reviewed_at)}` : ''}`
    : `Version ${draft.version}, DRAFT (not approved)`;
  const client = input.client ?? { name: 'Client', gstin: null };
  return {
    title: `Reply to ${formWords(input.notice.form_code)}`,
    client,
    notice: {
      form: input.notice.form_code, reference: ref, issued: input.notice.issue_date, due: input.due,
      link: input.notice.pdf_url ? docHrefAbsolute(input.notice.pdf_url) : null,
    },
    draft,
    final,
    draftLine,
    annexures: packAnnexures(input.annexures),
    fileBase: ['Reply', client.name, input.notice.form_code ?? '', ref ?? '', draft ? `v${draft.version}` : '', final ? '' : 'DRAFT'].filter(Boolean).join(' '),
    preparedOn: dmy(now.toISOString()),
  };
}

/** Label / value pairs that identify the pack (cover and PDF strip). */
export function packIdentification(m: ReplyPackModel): { label: string; value: string }[] {
  return [
    { label: 'Client', value: m.client.name },
    { label: 'GSTIN', value: m.client.gstin ?? '' },
    { label: 'Notice', value: [m.notice.form, m.notice.reference].filter(Boolean).join(' ') },
    { label: 'Issued', value: dmy(m.notice.issued) },
    { label: 'Reply due', value: dmy(m.notice.due) },
    { label: 'Reply', value: m.draftLine },
  ];
}

/** The annexure index: number, title, period, status, version. */
export function annexureIndex(m: ReplyPackModel): PackTable {
  return {
    title: 'Annexure index',
    headers: ['Annexure', 'Working', 'Period', 'Status', 'Built'],
    rows: m.annexures.map((a) => [a.label, a.title, a.period, a.status, `v${a.version}${a.builtBy ? `, ${a.builtBy}` : ''}`]),
    align: ['left', 'left', 'left', 'left', 'left'],
    bold: [],
  };
}

/** The reply's paragraphs (blank lines part them; single line breaks are kept). */
export const replyParagraphs = (body: string): string[] =>
  body.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.replace(/\s+$/g, '')).filter((p) => p.trim());

/** A paragraph that is a heading of the full reply (§16 of docs/REPLY_FACTORY_POSITIONS.md):
 *  one line, "A. PRELIMINARY OBJECTIONS", "Issue 1: ..." or "VERIFICATION". Set bold by the Word and PDF files. */
export const isReplyHeading = (para: string): boolean => {
  const p = para.trim();
  if (!p || p.includes('\n') || p.length > 160) return false;
  return /^[A-H]\.\s+[A-Z][A-Z ,&]+$/.test(p) || /^VERIFICATION$/.test(p) || /^Issue \d+:\s+\S/.test(p);
};

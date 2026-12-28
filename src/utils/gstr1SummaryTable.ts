// The GSTR-1 Summary Report as a table: one month, and several months in one
// report. Pure (no Supabase), so scripts/verify-gstr1-summary-report.mjs reads
// it under Node.
//
// A month's figures come from the best source held (gstr1Reports.ts): the
// filed GSTR-1's own file, else the portal's section summary (api/gstr1/summary,
// what the report's Pull reads: it answers at once, where the file takes the
// portal up to 20 minutes and is later withdrawn, HTTP 404), else the books draft.
import type { ReportTable, RowKind } from './allClientsReports';
import { buildGstr1Summary, type Gstr1SummaryRow } from './buildGstr1Summary';
import { withNotes } from './pullState';

export type Gstr1SummarySource = 'filed' | 'portal' | 'draft';

const SOURCE_WORDS: Record<Gstr1SummarySource, string> = {
  filed: 'Filed GSTR-1 file from the portal',
  portal: "Portal's summary of the GSTR-1",
  draft: 'Books draft, not the filed return',
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };

/** What a GSTR-1 file carries beside its tables. */
const HEAD_KEYS = new Set(['gstin', 'fp', 'gt', 'cur_gt', 'fil_dt', 'filing_typ']);
/** Whether a GSTR-1 file holds any table (a nil return's file is its heading alone). */
export const hasGstr1Tables = (json: unknown): boolean =>
  isObj(json) && Object.keys(json).some((k) => !k.startsWith('_') && !HEAD_KEYS.has(k));

export const hasPortalSections = (summary: unknown): boolean =>
  isObj(summary) && Array.isArray(summary.sec_sum) && summary.sec_sum.length > 0;

/** The portal's section(s) behind each line of the report, in the report's order. */
const PORTAL_SECTIONS: string[][] = [
  ['B2B_4A'], ['B2B_4B'], ['B2CL'], ['EXP'], ['B2B_SEZWP', 'B2B_SEZWOP'], ['B2B_6C'], ['B2CS'], ['NIL'],
  ['CDNR'], ['CDNUR'], ['B2CSA'], ['AT'], ['TXPD'], ['ATA'], ['TXPDA'], ['HSN'], ['DOC_ISSUE'],
];

type Totals = { value: number; igst: number; cgst: number; sgst: number; cess: number };
/** The tables a filed return's total adds up (buildGstr1Summary's own rule for a filed month): 4A to 9B and 11A. */
const TOTAL_LINES = [0, 1, 2, 3, 4, 5, 6, 8, 9, 11];

/**
 * The report's lines from the portal's section summary. The portal's ttl_tax is
 * the TAXABLE value (see gstr1Taxable in filedReturnReports.ts); NIL states its
 * three amounts instead, and DOC_ISSUE counts documents. An amendment section is
 * taken at the revised value (act_*), as the file states it.
 */
export function sectionsFromPortal(summary: unknown): { sections: Gstr1SummaryRow[]; totals: Totals } {
  const secs = new Map<string, Obj>();
  for (const s of (isObj(summary) && Array.isArray(summary.sec_sum) ? summary.sec_sum : []) as Obj[]) secs.set(String(s.sec_nm ?? ''), s);
  const frame = buildGstr1Summary({}, { filed: true }).sections;
  const sections = frame.map((line, i) => {
    const out = { ...line };
    for (const name of PORTAL_SECTIONS[i]) {
      const s = secs.get(name);
      if (!s) continue;
      const revised = /^(B2CSA|ATA|TXPDA)$/.test(name) && s.act_tax !== undefined;
      const at = (k: string) => num(s[`${revised ? 'act' : 'ttl'}_${k}`]);
      if (name === 'DOC_ISSUE') {
        out.count += s.net_doc_issued !== undefined ? num(s.net_doc_issued) : num(s.ttl_doc_issued) - num(s.ttl_doc_cancelled);
        continue;
      }
      out.count += num(s.ttl_rec);
      out.value += name === 'NIL' ? num(s.ttl_nilsup_amt) + num(s.ttl_expt_amt) + num(s.ttl_ngsup_amt) : at('tax');
      out.igst += at('igst'); out.cgst += at('cgst'); out.sgst += at('sgst'); out.cess += at('cess');
    }
    return out;
  });
  const totals = TOTAL_LINES.reduce((t, i) => {
    const s = sections[i];
    return { value: t.value + s.value, igst: t.igst + s.igst, cgst: t.cgst + s.cgst, sgst: t.sgst + s.sgst, cess: t.cess + s.cess };
  }, { value: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 });
  return { sections, totals };
}

export interface Gstr1SummaryMonth {
  /** MM/YYYY. */
  period: string;
  source: Gstr1SummarySource;
  sections: Gstr1SummaryRow[];
  totals: Totals;
  totalLabel: string;
  note: string | null;
}
interface SummaryTable extends ReportTable { gstr1Month?: Gstr1SummaryMonth }

// Short enough to be read whole in the Excel and the PDF, where the label has one line.
export const FILED_TOTAL = 'TOTAL (liability tables only; HSN and documents not added)';
export const DRAFT_TOTAL = 'TOTAL LIABILITY (as GSTR-3B 3.1(a) + 3.1(b))';
/** What the draft's total holds, said once in the report's note. */
export const DRAFT_TOTAL_NOTE = 'TOTAL LIABILITY takes 4B at value only, deducts 11B, and leaves out amendments, Table 8, HSN and documents';

const HEADERS = ['Table', 'Description', 'Doc Type', 'Count', 'Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax'];
const WIDTHS = [8, 60, 12, 10, 16, 14, 14, 14, 12, 14];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (p: string): string => { const [m, y] = p.split('/').map(Number); return MON[m - 1] ? `${MON[m - 1]} ${y}` : p; };
const order = (p: string): number => { const [m, y] = p.split('/').map(Number); return y * 12 + m; };
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const tax = (t: Totals): number => r2(t.igst + t.cgst + t.sgst + t.cess);
const add = (a: Totals, b: Totals): Totals => ({ value: r2(a.value + b.value), igst: r2(a.igst + b.igst), cgst: r2(a.cgst + b.cgst), sgst: r2(a.sgst + b.sgst), cess: r2(a.cess + b.cess) });
const NIL_TOTALS: Totals = { value: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };

const blockOf = (sections: (Omit<Gstr1SummaryRow, 'count'> & { count: number | '' })[], totals: Totals, totalLabel: string): { rows: (string | number)[][]; kinds: RowKind[] } => ({
  rows: [
    ...sections.map((s) => [s.code, s.title, s.docType, s.count, s.value, s.igst, s.cgst, s.sgst, s.cess, tax(s)]),
    ['', totalLabel, '', '', totals.value, totals.igst, totals.cgst, totals.sgst, totals.cess, tax(totals)],
  ],
  kinds: [...sections.map((): RowKind => 'data'), 'total'],
});

interface Client { name: string; gstin: string }
const fileSafe = (s: string) => s.replace(/\s+/g, '_');

export function gstr1SummaryTable(client: Client, month: Gstr1SummaryMonth): ReportTable {
  const { rows, kinds } = blockOf(month.sections, month.totals, month.totalLabel);
  const table: SummaryTable = {
    title: 'GSTR-1 Summary Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${label(month.period)}   |   Source: ${SOURCE_WORDS[month.source]}`, [month.note]),
    headers: HEADERS,
    rows,
    rowKinds: kinds,
    fileNameBase: `GSTR1_Summary_${fileSafe(client.name)}_${month.period.replace('/', '-')}`,
    columnWidths: WIDTHS,
    sheetName: 'GSTR-1 Summary',
    gstr1Month: month,
    merge: (tables, periods) => mergeMonths(client, tables, periods),
  };
  return table;
}

/**
 * Several months: all of them added up table by table first, then each month
 * held, in order. A month not held is named once (the strip above the table,
 * the Month wise sheet), never printed as a block of its own.
 */
function mergeMonths(client: Client, tables: ReportTable[], periods: string[]): ReportTable {
  const all = periods
    // A month that could not be built carries another month's table with its reason.
    .map((period, i) => ({ period, month: tables[i].failedReason ? null : (tables[i] as SummaryTable).gstr1Month ?? null }))
    .sort((a, b) => order(a.period) - order(b.period));
  const held = all.flatMap((x) => (x.month ? [x.month] : []));
  const missing = all.filter((x) => !x.month).map((x) => x.period);
  const range = `${label(all[0].period)} to ${label(all[all.length - 1].period)}`;
  const count = `${held.length} of ${all.length} months`;

  const combined = held[0].sections.map((line, i) => {
    const sum = held.reduce<Totals>((t, m) => add(t, m.sections[i]), NIL_TOTALS);
    // The same HSN recurs month after month: its codes are not added up.
    return { ...line, ...sum, count: line.code === '12' ? '' as const : held.reduce((n, m) => n + m.sections[i].count, 0) };
  });
  const totals = held.reduce<Totals>((t, m) => add(t, m.totals), NIL_TOTALS);
  const labels = new Set(held.map((m) => m.totalLabel));
  const rows: (string | number)[][] = [];
  const kinds: RowKind[] = [];
  const band = (words: string, b: { rows: (string | number)[][]; kinds: RowKind[] }) => {
    rows.push([`— ${words} —`, ...Array(HEADERS.length - 1).fill('')], ...b.rows);
    kinds.push('period', ...b.kinds);
  };
  band(`${range}, ${count} added up`, blockOf(combined, totals, labels.size === 1 ? held[0].totalLabel : 'TOTAL (each month\'s own total, as stated under it, added up)'));
  for (const m of held) band(m.period, blockOf(m.sections, m.totals, m.totalLabel));

  const drafts = held.filter((m) => m.source === 'draft').map((m) => label(m.period));
  const action = [
    missing.length ? `Not held: ${missing.map(label).join(', ')}. Pull (Fetch missing) reads them from the portal; nothing of them is in the figures.` : '',
    drafts.length ? `From the books draft, not the filed return: ${drafts.join(', ')}.` : '',
  ].filter(Boolean).join(' ');

  return {
    title: 'GSTR-1 Summary Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${range}   |   Months held: ${count}`, [
      action || null, ...new Set(held.map((m) => m.note)),
    ]),
    headers: HEADERS,
    rows,
    rowKinds: kinds,
    fileNameBase: `GSTR1_Summary_${fileSafe(client.name)}_${all[0].period.replace('/', '-')}_to_${all[all.length - 1].period.replace('/', '-')}`,
    columnWidths: WIDTHS,
    sheetName: 'GSTR-1 Summary',
    extraSheets: [{
      name: 'Month wise',
      title: `Total of each month, ${range}`,
      headers: ['Month', 'Source', 'Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax'],
      rows: [
        ...all.map(({ period, month: m }) => (m
          ? [label(period), SOURCE_WORDS[m.source], m.totals.value, m.totals.igst, m.totals.cgst, m.totals.sgst, m.totals.cess, tax(m.totals)]
          : [label(period), 'Not held: pull from the portal', '', '', '', '', '', ''])),
        ['TOTAL', count, totals.value, totals.igst, totals.cgst, totals.sgst, totals.cess, tax(totals)],
      ],
      rowKinds: [...all.map((): RowKind => 'data'), 'total'],
      columnWidths: [12, 36, 16, 14, 14, 14, 12, 14],
    }],
    coverage: {
      periods: all.map(({ period, month: m }) => ({
        period, label: label(period),
        status: !m ? 'missing' : m.source === 'draft' ? 'partial' : 'ok',
        source: m ? SOURCE_WORDS[m.source] : 'Not held',
      })),
    },
  };
}

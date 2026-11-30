// E-invoice vs Filed GSTR-1, Full Year (Reports Hub, 30 Nov 2026). For one
// client and FY, every e-invoice (IRN) document against the filed GSTR-1,
// matched by exact document identity across the whole year, each difference
// with its reason and action (engine: src/lib/einvoiceYear/reco.ts).
//
// Sources, never this app's own books draft:
//  - e-invoices: einvoice_docs with source 'einvoice_excel', the portal's
//    "Download details from e-invoices (Excel)" of each month's GSTR-1, pulled
//    by extension 0.19.5's einvoice_year_pull or uploaded on the report;
//  - filed GSTR-1: gst_filed_returns.full_json (gstr1_full_pull, 0.19.1).
// A month missing on either side is listed as such and its documents read
// "not compared", never as differences. Read docs/EINVOICE_VS_GSTR1_YEAR.md first.
import { supabase } from '@/integrations/supabase/client';
import type { ReportTable, ReportSheet, ReportKpi, RowTone, RowKind } from './allClientsReports';
import { fyMonthsForKey, formatMonthLabel } from './allClientsReports';
import type { PullPlan } from '@/lib/reportRegistry';
import type { EinvDoc } from '@/lib/einvoice/einvoice';
import { compareVersions } from '@/lib/extensionVersion';
import { fyMonthsUpTo, GSTR1_FULL_PULL_VERSION } from '@/lib/reportPullPlans';
import {
  reconcileEinvoiceYear, EY_STATUS_LABEL, EY_STATUS_TONE, EY_STATUS_ORDER,
  type EyFiledMonth, type EyEinvMonth, type EyRow, type EyStatus,
} from '@/lib/einvoiceYear/reco';
import { formatPulledAt } from '@/lib/pullStamp';

/** The extension that downloads a year of e-invoice details in one run (einvoice_year_pull). */
export const EINVOICE_YEAR_PULL_VERSION = '0.19.5';

interface ClientLite { id: string; name: string; gstin: string }

const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_');
const round2 = (n: number) => Math.round(n * 100) / 100;
/** The pull / import time in India time, with the hour ("30 Nov 2026, 3:35 pm IST"); '' for none. */
const istDate = (iso: string | null) => formatPulledAt(iso, '');

const SECTION_LABEL: Record<string, string> = {
  b2b: 'B2B (4A, 4B, 6B, 6C)', cdnr: 'Credit / debit notes, registered (9B)', cdnur: 'Credit / debit notes, unregistered (9B)',
  exp: 'Exports (6A)', b2cl: 'B2C Large (5)',
};
const DOC_LABEL: Record<string, string> = { INV: 'Invoice', CRN: 'Credit note', DBN: 'Debit note' };

const DOC_COLS = [
  'Status', 'Section', 'Buyer GSTIN', 'Document', 'Document No.',
  'E-inv Month', 'E-inv Date', 'IRN', 'IRN Date', 'Auto-population',
  'E-inv Taxable', 'E-inv IGST', 'E-inv CGST', 'E-inv SGST', 'E-inv Cess', 'E-inv Total Tax',
  'GSTR-1 Month', 'GSTR-1 Doc No.', 'GSTR-1 Date', 'GSTR-1 Taxable', 'GSTR-1 IGST', 'GSTR-1 CGST', 'GSTR-1 SGST', 'GSTR-1 Cess', 'GSTR-1 Total Tax',
  'Diff Taxable', 'Diff Tax', 'What differs', 'Reason', 'Action',
];
const DOC_WIDTHS = [22, 26, 18, 11, 18, 10, 11, 30, 11, 14, 14, 12, 12, 12, 10, 13, 10, 18, 11, 14, 12, 12, 12, 10, 13, 13, 12, 26, 44, 44];

const loadYear = async (clientId: string, months: string[]): Promise<{ client: ClientLite; filed: EyFiledMonth[]; einv: EyEinvMonth[]; g1PulledAt: Map<string, string | null> }> => {
  const clientRes = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  const client: ClientLite = (clientRes.data as ClientLite | null) ?? { id: clientId, name: 'Unknown', gstin: '' };
  const g1PulledAt = new Map<string, string | null>();
  // One month a query: a year of filed JSON can run to tens of MB in one answer.
  const filed = await Promise.all(months.map(async (period): Promise<EyFiledMonth> => {
    const { data, error } = await supabase.from('gst_filed_returns')
      .select('full_json, full_json_pulled_at')
      .eq('client_id', clientId).eq('period_month', period).eq('return_type', 'GSTR1').maybeSingle();
    if (error) throw new Error(`Could not read the GSTR-1 of ${formatMonthLabel(period)}: ${error.message}`);
    const row = data as { full_json: unknown; full_json_pulled_at: string | null } | null;
    const json = row?.full_json && typeof row.full_json === 'object' && Object.keys(row.full_json as object).length ? row.full_json : null;
    g1PulledAt.set(period, json ? row?.full_json_pulled_at ?? null : null);
    return { period, json };
  }));
  const { data: pulls, error: pe } = await supabase.from('einvoice_pulls')
    .select('period_month, status, pulled_at').eq('client_id', clientId).eq('source', 'einvoice_excel').in('period_month', months);
  if (pe) throw new Error(`Could not read the e-invoice imports: ${pe.message}`);
  const imported = new Map<string, string>();
  for (const p of (pulls ?? []) as { period_month: string; status: string; pulled_at: string }[]) {
    if (p.status === 'ok' || p.status === 'none') imported.set(p.period_month, p.pulled_at);
  }
  const docsBy = new Map<string, EinvDoc[]>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('einvoice_docs')
      .select('period_month, section, ctin, doc_type, doc_no, doc_key, doc_date, irn, irn_date, inv_typ, pos, doc_value, taxable, igst, cgst, sgst, cess, irn_status, autopop_status, autopop_date, error, raw, source')
      .eq('client_id', clientId).eq('source', 'einvoice_excel').in('period_month', months)
      .order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read the e-invoice records: ${error.message}`);
    const rows = (data ?? []) as unknown as (EinvDoc & { period_month: string; raw?: { rchrg?: string | null; etin?: string | null } | null })[];
    for (const r of rows) {
      const d: EinvDoc = { ...r, rchrg: r.rchrg ?? r.raw?.rchrg ?? null, etin: r.etin ?? r.raw?.etin ?? null };
      if (!docsBy.has(r.period_month)) docsBy.set(r.period_month, []);
      docsBy.get(r.period_month)!.push(d);
    }
    if (rows.length < PAGE) break;
  }
  const einv: EyEinvMonth[] = months.map((period) => ({
    period,
    imported: imported.has(period) || (docsBy.get(period)?.length ?? 0) > 0,
    importedAt: imported.get(period) ?? null,
    docs: docsBy.get(period) ?? [],
  }));
  return { client, filed, einv, g1PulledAt };
};

const sideTax = (s: { igst: number; cgst: number; sgst: number; cess: number } | null) => (s ? round2(s.igst + s.cgst + s.sgst + s.cess) : '');
const amt = (v: number | undefined | null, has: boolean) => (has && v != null ? round2(v) : '');

const docRow = (r: EyRow): (string | number)[] => {
  const e = r.einv; const g = r.g1;
  return [
    EY_STATUS_LABEL[r.status], SECTION_LABEL[r.section] ?? r.section.toUpperCase(), r.ctin, DOC_LABEL[r.doc_type] ?? r.doc_type, r.doc_no,
    e ? formatMonthLabel(e.period) : '', e?.doc_date ?? '', e?.irn ?? '', e?.irn_date ?? '', e?.autopop ?? '',
    amt(e?.taxable, !!e), amt(e?.igst, !!e), amt(e?.cgst, !!e), amt(e?.sgst, !!e), amt(e?.cess, !!e), sideTax(e),
    g ? formatMonthLabel(g.period) : '', g?.doc_no ?? '', g?.doc_date ?? '', amt(g?.taxable, !!g), amt(g?.igst, !!g), amt(g?.cgst, !!g), amt(g?.sgst, !!g), amt(g?.cess, !!g), sideTax(g),
    e && g ? round2(r.diff.taxable) : '', e && g ? round2(r.diff.tax) : '', r.differences.join(', '), r.reason, r.action,
  ];
};

const toneOf = (s: EyStatus): RowTone => EY_STATUS_TONE[s] ?? 'info';

/** The year's report, for the FY holding `anyMonthInFy`. */
export const buildEinvoiceVsGstr1YearReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { client, filed, einv, g1PulledAt } = await loadYear(clientId, months);
  const res = reconcileEinvoiceYear(filed, einv);

  const rows = res.rows.map(docRow);
  const rowTones: (RowTone | null)[] = res.rows.map((r) => toneOf(r.status));
  const rowKinds: (RowKind | null)[] = res.rows.map(() => null);
  if (rows.length) {
    const t = res.totals;
    const tot: (string | number)[] = Array(DOC_COLS.length).fill('');
    tot[0] = 'TOTAL'; tot[1] = `${res.rows.length} documents (credit notes taken off)`;
    tot[10] = round2(t.einvTaxable); tot[15] = round2(t.einvTax); tot[19] = round2(t.g1Taxable); tot[24] = round2(t.g1Tax);
    tot[25] = round2(t.einvTaxable - t.g1Taxable); tot[26] = round2(t.einvTax - t.g1Tax);
    rows.push(tot); rowTones.push(null); rowKinds.push('total');
  }

  // Status summary (printed first).
  const count = (s: EyStatus) => res.totals.counts[s] ?? 0;
  const statusAgg = new Map<EyStatus, { n: number; et: number; gt: number; ex: number; gx: number }>();
  for (const r of res.rows) {
    const a = statusAgg.get(r.status) ?? { n: 0, et: 0, gt: 0, ex: 0, gx: 0 };
    const sign = r.doc_type === 'CRN' ? -1 : 1;
    a.n += 1;
    // A cancelled IRN's figures are shown on its row but never counted (as in the totals).
    if (r.einv && r.status !== 'cancelled' && r.status !== 'cancelled_in_gstr1') { a.et += sign * r.einv.taxable; a.ex += sign * (r.einv.igst + r.einv.cgst + r.einv.sgst + r.einv.cess); }
    if (r.g1) { a.gt += sign * r.g1.taxable; a.gx += sign * (r.g1.igst + r.g1.cgst + r.g1.sgst + r.g1.cess); }
    statusAgg.set(r.status, a);
  }
  const firstAction = new Map<EyStatus, string>();
  for (const r of res.rows) if (!firstAction.has(r.status)) firstAction.set(r.status, r.action);
  const sumRows: (string | number)[][] = [];
  const sumTones: (RowTone | null)[] = [];
  for (const s of EY_STATUS_ORDER) {
    const a = statusAgg.get(s);
    if (!a) continue;
    sumRows.push([EY_STATUS_LABEL[s], a.n, round2(a.et), round2(a.ex), round2(a.gt), round2(a.gx), round2(a.ex - a.gx), firstAction.get(s) ?? '']);
    sumTones.push(toneOf(s));
  }
  const sumKinds: (RowKind | null)[] = sumRows.map(() => null);
  if (sumRows.length) {
    const t = res.totals;
    sumRows.push(['TOTAL', res.rows.length, round2(t.einvTaxable), round2(t.einvTax), round2(t.g1Taxable), round2(t.g1Tax), round2(t.einvTax - t.g1Tax), '']);
    sumTones.push(null); sumKinds.push('total');
  }

  // Month-wise: what each side holds and whether it was pulled.
  const monthHeaders = ['Month', 'E-invoice details', 'Filed GSTR-1', 'E-invoices', 'GSTR-1 Docs (e-invoiceable)', 'Matched', 'Differences', 'Not compared',
    'E-inv Taxable', 'GSTR-1 Taxable', 'E-inv Tax', 'GSTR-1 Tax', 'Diff Tax'];
  const PROBLEM: EyStatus[] = ['value_differs', 'details_differ', 'other_month', 'number_differs', 'amended', 'not_in_gstr1', 'no_irn', 'autopop_failed', 'cancelled_in_gstr1'];
  const NOT_COMPARED: EyStatus[] = ['einv_not_pulled', 'gstr1_not_pulled'];
  const monthTones: (RowTone | null)[] = [];
  const monthRows: (string | number)[][] = res.months.map((m) => {
    const c = (s: EyStatus) => m.counts[s] ?? 0;
    const probs = PROBLEM.reduce((x, s) => x + c(s), 0);
    const nc = NOT_COMPARED.reduce((x, s) => x + c(s), 0);
    const ei = einv.find((x) => x.period === m.period);
    monthTones.push(!m.einvPulled || !m.g1Pulled ? 'muted' : probs ? 'bad' : 'good');
    return [
      formatMonthLabel(m.period),
      m.einvPulled ? `Imported ${istDate(ei?.importedAt ?? null)}`.trim() : 'Not pulled',
      m.g1Pulled ? `Pulled ${istDate(g1PulledAt.get(m.period) ?? null)}`.trim() : 'Not pulled',
      m.einvDocs, m.g1Docs, c('matched'), probs, nc,
      round2(m.einvTaxable), round2(m.g1Taxable), round2(m.einvTax), round2(m.g1Tax), round2(m.einvTax - m.g1Tax),
    ];
  });
  const t = res.totals;
  const einvPulled = res.months.filter((m) => m.einvPulled);
  const g1Pulled = res.months.filter((m) => m.g1Pulled);
  monthRows.push(['TOTAL', `${einvPulled.length} of ${months.length} months`, `${g1Pulled.length} of ${months.length} months`,
    res.months.reduce((x, m) => x + m.einvDocs, 0), res.months.reduce((x, m) => x + m.g1Docs, 0), count('matched'),
    PROBLEM.reduce((x, s) => x + count(s), 0), NOT_COMPARED.reduce((x, s) => x + count(s), 0),
    round2(t.einvTaxable), round2(t.g1Taxable), round2(t.einvTax), round2(t.g1Tax), round2(t.einvTax - t.g1Tax)]);
  monthTones.push(null);

  // One sheet per action list, for the client and the reviewer.
  const listSheet = (name: string, title: string, sts: EyStatus[], note: string): ReportSheet | null => {
    const list = res.rows.filter((r) => sts.includes(r.status));
    if (!list.length) return null;
    return {
      name, title: `${title}, ${fyLabel}`, headers: DOC_COLS, rows: list.map(docRow), columnWidths: DOC_WIDTHS,
      rowTones: list.map((r) => toneOf(r.status)), toneColumn: 0, freezeColumns: 5,
      pdfColumns: [0, 2, 4, 5, 6, 15, 16, 24, 26, 27, 29], notes: [note],
    };
  };
  const sheets: ReportSheet[] = [
    {
      name: 'Month-wise', title: `Month-wise comparison, ${fyLabel}`, headers: monthHeaders, rows: monthRows,
      columnWidths: [12, 20, 20, 11, 14, 10, 12, 13, 16, 16, 14, 14, 14], rowTones: monthTones,
      rowKinds: monthRows.map((_, i) => (i === monthRows.length - 1 ? 'total' : null)),
      notes: ['A month marked Not pulled on either side is not compared: its documents read "not compared", never as differences. Credit notes are taken off.'],
    },
    listSheet('Not in GSTR-1', 'E-invoices not reported in the filed GSTR-1', ['not_in_gstr1', 'autopop_failed', 'amended'],
      'An IRN was generated but the document is not in the year\'s filed GSTR-1 (or only in an amendment table): check the outward tax was paid and report it in the next GSTR-1.'),
    listSheet('No IRN', 'Filed GSTR-1 documents with no e-invoice', ['no_irn'],
      'Reported in GSTR-1 without an IRN in the portal\'s e-invoice details: for a client liable to e-invoicing such an invoice is not a valid invoice (Rule 48(5)) and the buyer\'s ITC is at risk.'),
    listSheet('Differences', 'Documents in both, with differences', ['value_differs', 'details_differ', 'number_differs', 'other_month'],
      'Same document in the e-invoice details and the filed GSTR-1, but its figures, details, number format or month differ.'),
    listSheet('Cancelled IRNs', 'E-invoices whose IRN was cancelled on the IRP', ['cancelled_in_gstr1', 'cancelled'],
      'A cancelled IRN is never counted in the e-invoice totals. "IRN cancelled, still in GSTR-1" needs action: the document was reported although its IRN was cancelled. "IRN cancelled, not in GSTR-1" is correct and listed only so nothing is hidden.'),
  ].filter((s): s is ReportSheet => !!s);

  const problems = PROBLEM.reduce((x, s) => x + count(s), 0);
  const kpis: ReportKpi[] = [
    { label: 'E-invoice months', value: `${einvPulled.length} / ${months.length}`, tone: einvPulled.length < months.length ? 'warn' : 'good', note: einvPulled.length < months.length ? `${months.length - einvPulled.length} not pulled` : 'complete' },
    { label: 'GSTR-1 months', value: `${g1Pulled.length} / ${months.length}`, tone: g1Pulled.length < months.length ? 'warn' : 'good', note: g1Pulled.length < months.length ? `${months.length - g1Pulled.length} not pulled` : 'complete' },
    { label: 'Matched', value: count('matched'), tone: 'good' },
    { label: 'Differences', value: problems, tone: problems ? 'bad' : 'good' },
    { label: 'Not in GSTR-1', value: count('not_in_gstr1') + count('autopop_failed'), tone: count('not_in_gstr1') + count('autopop_failed') ? 'bad' : 'good' },
    { label: 'No IRN', value: count('no_irn'), tone: count('no_irn') ? 'warn' : 'good' },
    { label: 'Cancelled IRN in GSTR-1', value: count('cancelled_in_gstr1'), tone: count('cancelled_in_gstr1') ? 'bad' : 'good', note: `${count('cancelled')} cancelled, rightly left out` },
    { label: 'Tax difference', value: round2(t.einvTax - t.g1Tax), tone: Math.abs(t.einvTax - t.g1Tax) > 1 ? 'bad' : 'good', note: 'e-invoice less GSTR-1' },
  ];

  const missingE = res.months.filter((m) => !m.einvPulled).map((m) => formatMonthLabel(m.period));
  const missingG = res.months.filter((m) => !m.g1Pulled).map((m) => formatMonthLabel(m.period));
  const missingNote = [
    missingE.length ? `E-invoice details not pulled: ${missingE.join(', ')}.` : 'E-invoice details pulled for every month.',
    missingG.length ? `Filed GSTR-1 not pulled: ${missingG.join(', ')}.` : 'Filed GSTR-1 pulled for every month.',
    missingE.length || missingG.length ? 'Use Pull (or upload the portal\'s e-invoice Excel / ZIP).' : '',
  ].filter(Boolean).join(' ');
  const head = `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${fyLabel}`;

  return {
    title: `E-invoice vs Filed GSTR-1 — Full Year (${fyLabel})`,
    subtitle: `${head}   |   Source: e-invoice details from the portal's GSTR-1 against the filed GSTR-1   |   ${missingNote}`,
    meta: [
      { label: 'Client', value: client.name },
      { label: 'GSTIN', value: client.gstin || '—' },
      { label: 'Period', value: fyLabel },
      { label: 'E-invoice months', value: `${einvPulled.length} of ${months.length}` },
      { label: 'GSTR-1 months', value: `${g1Pulled.length} of ${months.length}` },
      { label: 'Source', value: 'Portal e-invoice details (Excel) and filed GSTR-1' },
    ],
    kpis,
    headers: DOC_COLS,
    rows,
    rowKinds,
    rowTones,
    toneColumn: 0,
    columnWidths: DOC_WIDTHS,
    freezeColumns: 5,
    sheetName: 'Comparison',
    pdfColumns: [0, 2, 3, 4, 5, 10, 15, 16, 19, 24, 26, 27],
    summary: {
      title: `Status summary, ${fyLabel}`,
      headers: ['Status', 'Documents', 'E-inv Taxable', 'E-inv Tax', 'GSTR-1 Taxable', 'GSTR-1 Tax', 'Diff Tax', 'Action'],
      rows: sumRows.length ? sumRows : [['No e-invoice or filed GSTR-1 of this year is pulled yet', '', '', '', '', '', '', '']],
      rowKinds: sumKinds,
      rowTones: sumTones,
      toneColumn: 0,
      columnWidths: [30, 11, 16, 14, 16, 14, 14, 60],
      notes: [
        missingNote,
        'Documents are paired by exact identity (section, buyer GSTIN, type, number) across the whole year; figures agree within ₹1.',
        'B2C small (B2CS), nil and HSN are not e-invoiced and are not compared; cancelled IRNs are not kept in the e-invoice details.',
      ],
    },
    extraSheets: sheets,
    fileNameBase: `Einvoice_vs_GSTR1_Full_Year_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
  };
};

/**
 * The Pull: the FY's months (up to last month) missing on either side. The
 * filed GSTR-1 comes from gstr1_full_pull (0.19.1), the e-invoice details from
 * einvoice_year_pull (0.19.5); the extension runs one job at a time, so the
 * first starts now and the next click fetches the other. With both sides
 * complete, the months picked are fetched again (e-invoice details first:
 * the portal adds IRNs after a month's GSTR-1 is filed).
 */
export const planEinvoiceVsGstr1Year = async ({ clientId, periods, extVersion, action }: { clientId: string; periods: string[]; extVersion?: string | null; action?: string }): Promise<PullPlan> => {
  const months = fyMonthsUpTo(periods, 'last-month');
  if (!months.length) return { jobs: [], note: 'No GSTR-1 of that financial year can be filed yet.' };
  type G1Query = { eq: (c: string, v: string) => G1Query; in: (c: string, v: string[]) => PromiseLike<{ data: unknown[] | null; error: Error | null }> };
  const table = supabase.from('gst_filed_returns') as unknown as { select: (cols: string) => G1Query };
  const [{ data: g1, error: ge }, { data: pulls, error: pe }] = await Promise.all([
    table.select('period_month, full_json_pulled_at, gstk:full_json->_gstk').eq('client_id', clientId).eq('return_type', 'GSTR1').in('period_month', months),
    supabase.from('einvoice_pulls').select('period_month, status').eq('client_id', clientId).eq('source', 'einvoice_excel').in('period_month', months),
  ]);
  if (ge) throw ge;
  if (pe) throw pe;
  const haveG1 = new Set(((g1 || []) as { period_month: string; full_json_pulled_at: string | null; gstk: { complete?: boolean } | null }[])
    .filter((r) => r.full_json_pulled_at && (!r.gstk || r.gstk.complete !== false)).map((r) => r.period_month));
  const haveE = new Set(((pulls || []) as { period_month: string; status: string }[]).filter((p) => p.status === 'ok' || p.status === 'none').map((p) => p.period_month));
  const missE = months.filter((p) => !haveE.has(p));
  const missG = months.filter((p) => !haveG1.has(p));
  const label = (ps: string[]) => (ps.length <= 3 ? ps.map(formatMonthLabel).join(', ') : `${ps.length} months, ${formatMonthLabel(ps[0])} to ${formatMonthLabel(ps[ps.length - 1])}`);
  const einvOk = !!extVersion && compareVersions(extVersion, EINVOICE_YEAR_PULL_VERSION) >= 0;
  const g1Ok = !!extVersion && compareVersions(extVersion, GSTR1_FULL_PULL_VERSION) >= 0;
  const jobs: PullPlan['jobs'] = [];
  let blocked: string | undefined;
  // "Re-pull every month" (action 'all'): the whole year's e-invoice details again, those already imported included.
  const all = action === 'all';
  const einvWant = all ? months : missE.length ? missE : (missG.length ? [] : [...new Set(periods.filter((p) => months.includes(p)))]);
  if (einvWant.length) {
    if (einvOk) jobs.push({ mode: 'einvoice_year_pull', periods: einvWant, label: `e-invoice details of ${label(einvWant)}` });
    else blocked = `Extension ${extVersion ?? '(not found)'} cannot download a year of e-invoice details: update to ${EINVOICE_YEAR_PULL_VERSION} or later, or upload the portal's e-invoice Excel / ZIP on this report.`;
  }
  if (missG.length) jobs.push({ mode: g1Ok ? 'gstr1_full_pull' : 'gstr1_json_pull', periods: missG, label: `filed GSTR-1 of ${label(missG)}` });
  // Say which months are skipped because they are already imported, so a run of fewer than 12 is never a surprise.
  const held = months.filter((p) => haveE.has(p));
  const note = all ? `Downloading the e-invoice details of all ${months.length} months again, the ${held.length} already imported included.`
    : !missE.length && !missG.length ? 'Both sides of every month are pulled; fetching the e-invoice details of the selected months again.'
    : held.length && missE.length ? `E-invoice details of ${label(held)} are already imported, so only ${label(missE)} ${missE.length === 1 ? 'is' : 'are'} pulled. Use "Re-pull every month" to download all ${months.length} again.`
    : undefined;
  return { jobs, ...(note ? { note } : {}), ...(blocked ? { blocked } : {}) };
};

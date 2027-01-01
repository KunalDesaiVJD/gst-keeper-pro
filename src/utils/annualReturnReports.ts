// Reports Hub reports on GSTR-9 / 9C (docs/GSTR9_9C_WORKINGS.md §89): the GSTR-9 as filed on the portal, and how
// far the data of a year's 9 / 9C is pulled, item by item in the words of the one pull (§88). Neither has a Pull of its
// own: everything is fetched by "Pull everything for 9/9C" on Annual Return, Portal data.
import { supabase } from '@/integrations/supabase/client';
import { formatPulledAt } from '@/lib/pullStamp';
import { grouped, pullItems, pullLines, resultWord, RESULT_WORDS, type PullCell, type RunCell } from '@/lib/gstr9/annualPull';
import { loadHeld, loadRuns } from '@/lib/gstr9/annualPullLoad';
import { filedG9Paid, filedG9Sections, type G9Cell } from '@/lib/gstr9/filedG9Tables';
import { todayIST } from '@/lib/gstr9/filedStatus';
import type { C9TableNo } from '@/lib/gstr9/filed9cPdf';
import { readFiled9cPdf } from '@/lib/gstr9/lastYearLoad';
import { fyMonthsForKey, type ReportTable, type RowKind, type RowTone } from './allClientsReports';

const C9_TITLES: Array<[C9TableNo, string]> = [
  ['5', 'Reconciliation of gross turnover'], ['7', 'Reconciliation of taxable turnover'], ['9', 'Rate wise liability and amount payable'], ['11', 'Additional amount payable but not paid'],
  ['12', 'Reconciliation of net ITC'], ['14', 'ITC declared and ITC availed on expenses'], ['16', 'Tax payable on un-reconciled ITC'], ['V', 'Additional liability'],
];
const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_');
const WHERE = 'Annual Return, Portal data, "Pull everything for 9/9C"';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function clientOf(id: string) {
  const { data, error } = await supabase.from('clients').select('id, name, gstin, registration_date, registration_cancellation_date').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? { id, name: 'Unknown', gstin: '', registration_date: null, registration_cancellation_date: null };
}
const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('-') : 'not known');

export const buildGstr9FiledReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await clientOf(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { data: row, error } = await supabase.from('gst_filed_returns').select('summary, arn, filed_date, status, pulled_at')
    .eq('client_id', clientId).eq('return_type', 'GSTR9_FILED').eq('period_month', months[11]).maybeSingle();
  if (error) throw new Error(error.message);
  const sections = row ? filedG9Sections(row.summary) : [];
  const paid = filedG9Paid(row?.summary);
  const unread = [...sections.filter((s) => s.state === 'not_read').map((s) => `Table ${s.table}`), ...paid.unread];
  if (!row || (sections.every((s) => s.state === 'not_read') && !paid.lines.length)) {
    const why = /^PULL FAILED/i.test(row?.status ?? '') ? ` The last pull failed: ${(row!.status ?? '').replace(/^PULL FAILED:\s*/i, '')}` : '';
    throw new Error(`The filed GSTR-9 of ${client.name} for ${fyLabel} is not pulled.${why} Use ${WHERE}. A year still being worked here is read only after Review & lock.`);
  }
  const rows: (string | number)[][] = [];
  const rowKinds: RowKind[] = [];
  const w = 8;
  sections.forEach((s) => {
    rows.push([`Table ${s.table}`, s.title, ...Array(w - 2).fill('')]); rowKinds.push('section');
    if (s.state === 'not_read') { rows.push([s.table, 'Not read by this pull', ...Array(w - 2).fill('')]); rowKinds.push('data'); return; }
    s.lines.forEach((l) => {
      rows.push([l.no, l.label, l.value, l.igst, l.cgst, l.sgst, l.cess, s.state === 'nil' ? 'No records on the portal' : '']);
      rowKinds.push(l.kind === 'total' ? 'subtotal' : 'data');
    });
  });
  const find = (no: string) => sections.flatMap((s) => s.lines).find((l) => l.no === no);
  const sum = (...xs: G9Cell[]): number | null => (xs.some((x) => typeof x !== 'number') ? null : (xs as number[]).reduce((a, b) => a + b, 0));
  const t5n = find('5N');
  const j7 = find('7J');
  const itc = j7 ? sum(j7.igst, j7.cgst, j7.sgst, j7.cess) : null;
  const tax9 = paid.lines.filter((l) => l.table === '9' && ['IGST', 'CGST', 'SGST / UTGST', 'Cess'].includes(l.head));
  const payable = tax9.length ? sum(...tax9.map((l) => l.payable)) : null;
  return {
    title: 'GSTR-9 as Filed',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   ARN: ${row.arn || 'not known'}   |   Filed on: ${dmy(row.filed_date)}   |   Pulled: ${formatPulledAt(row.pulled_at)}`,
    sheetName: 'Tables 4 to 8, 10 to 13',
    headers: ['Row', 'Particulars', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess', 'Remark'],
    rows, rowKinds, columnWidths: [10, 58, 18, 16, 16, 16, 14, 24],
    fileNameBase: `GSTR9_Filed_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    kpis: [
      { label: 'Total turnover (5N)', value: typeof t5n?.value === 'number' ? t5n.value : 'Not read' },
      { label: 'Tax payable (Table 9)', value: payable ?? 'Not read' },
      { label: 'Net ITC (7J)', value: itc ?? 'Not read' },
      ...(unread.length ? [{ label: 'Not read', value: unread.length, note: unread.join(', '), tone: 'warn' as RowTone }] : []),
    ],
    extraSheets: [{
      name: 'Tables 9 and 14', title: 'Tax payable and paid (Tables 9 and 14)',
      headers: ['Table', 'Head', 'Payable', 'Paid in cash', 'Paid by IGST credit', 'Paid by CGST credit', 'Paid by SGST credit', 'Paid by cess credit', 'Total paid'],
      rows: paid.lines.map((l) => [l.table, l.head, l.payable, l.cash, l.itcIgst, l.itcCgst, l.itcSgst, l.itcCess, l.paid]),
      columnWidths: [8, 18, 16, 16, 18, 18, 18, 18, 16],
      notes: ['As the portal gave the filed return; nothing is worked out here.', ...(unread.length ? [`Not read by this pull: ${unread.join(', ')}. Pull the filed return again.`] : []), 'Tables 15 to 18 are in the filed PDF.'],
    }],
  };
};

const TONE: Record<string, RowTone> = { saved: 'good', failed: 'bad', waiting: 'warn', not_asked: 'warn', not_filed: 'info', not_generated: 'info' };

/** The filed GSTR-9C, read from its PDF in this browser: the portal gives no figures of a filed 9C (docs §90). */
export const buildGstr9cFiledReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await clientOf(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const fy = fyLabel.replace(/^FY\s*/, '');
  const { data: row, error } = await supabase.from('gst_filed_returns').select('summary, arn, filed_date, status, pulled_at')
    .eq('client_id', clientId).eq('return_type', 'GSTR9C_PDF').eq('period_month', months[11]).maybeSingle();
  if (error) throw new Error(error.message);
  const url = (row?.summary as { pdf_url?: string } | null)?.pdf_url;
  if (!row || !url) throw new Error(`The filed GSTR-9C of ${client.name} for ${fyLabel} is not pulled${/^NOT FILED/i.test(row?.status ?? '') ? ': the portal says it is not filed' : ''}. Use ${WHERE}. A year still being worked here is read only after Review & lock.`);
  const r = await readFiled9cPdf(url);
  if (r.refused) throw new Error(r.refused);
  if (r.financialYear !== fy || r.gstin !== client.gstin) throw new Error(`The PDF saved is for ${r.gstin}, FY ${r.financialYear}, not for this client and year.`);
  const rows: (string | number)[][] = [];
  const rowKinds: RowKind[] = [];
  C9_TITLES.forEach(([t, title]) => {
    const own = r.rows.filter((x) => x.table === t);
    if (!own.length) return;
    rows.push([`Table ${t}`, title, '', '', '', '', '']); rowKinds.push('section');
    own.forEach((x) => { rows.push([x.code, x.label, ...[0, 1, 2, 3, 4].map((k) => x.v[k] ?? '')]); rowKinds.push('data'); });
  });
  const proof = [r.proven5 ? null : 'Table 5', r.proven12 ? null : 'Table 12'].filter(Boolean).join(' and ');
  const fig = (t: string, c: string) => r.rows.find((x) => x.table === t && x.code === c)?.v[0] ?? 'Not read';
  return {
    title: 'GSTR-9C as Filed',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   ARN: ${r.arn ?? row.arn ?? 'not known'}   |   Filed on: ${row.filed_date ? dmy(row.filed_date) : r.arnDate ?? 'not known'}   |   Pulled: ${formatPulledAt(row.pulled_at)}`,
    sheetName: 'Tables 5 to 16',
    headers: ['Row', 'Particulars', 'Figure 1', 'Figure 2', 'Figure 3', 'Figure 4', 'Figure 5'],
    rows, rowKinds, columnWidths: [10, 70, 18, 18, 18, 18, 18],
    fileNameBase: `GSTR9C_Filed_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    kpis: [
      { label: 'Un-reconciled turnover (5R)', value: fig('5', 'R') },
      { label: 'Un-reconciled taxable turnover (7G)', value: fig('7', 'G') },
      { label: 'Un-reconciled ITC (12F)', value: fig('12', 'F') },
      ...(proof ? [{ label: 'Total not proved', value: proof, tone: 'warn' as RowTone }] : []),
    ],
    extraSheets: [{
      name: 'Reasons', title: 'Reasons given (Tables 6, 8, 10, 13 and 15)', headers: ['Table', 'Reason'],
      rows: r.reasons.filter((x) => x.text.trim()).map((x) => [x.table, x.text]), columnWidths: [10, 120],
      notes: ['Read from the filed PDF; nothing is worked out here. The figures of a row stand in the order the form prints its columns: one amount, or taxable value, Central, State, Integrated tax and Cess.',
        ...(proof ? [`The rows of ${proof} do not add up to the form's own total, so compare them with the PDF.`] : [])],
    }],
  };
};

export const buildAnnualPullStatusReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await clientOf(clientId);
  const { fyLabel } = fyMonthsForKey(anyMonthInFy);
  const fy = fyLabel.replace(/^FY\s*/, '');
  const { data: work, error } = await supabase.from('annual_return_periods').select('status').eq('client_id', clientId).eq('financial_year', fy);
  if (error) throw new Error(error.message);
  const items = pullItems({
    financialYear: fy, today: todayIST(), locked: (work ?? []).some((p) => p.status === 'locked'),
    registrationDate: client.registration_date, cancellationDate: client.registration_cancellation_date,
  });
  const [held, runs] = await Promise.all([loadHeld(clientId, fy, items), loadRuns(clientId, fy)]);
  const lines = pullLines(items, held, Date.now());
  const rows: (string | number)[][] = [];
  const rowTones: (RowTone | null)[] = [];
  const count = { saved: 0, missing: 0, failed: 0 };
  // Held but due to be read again is said as such, never as plain "Saved".
  const word = (c: PullCell): string => (c.na ? c.na : c.held?.result === 'saved' ? (c.need ? `Saved, to be pulled again: ${c.need.replace(/\.$/, '')}` : 'Saved')
    : `${RESULT_WORDS[c.held?.result ?? 'not_asked']}${c.held?.note && c.held.result === 'failed' ? `: ${c.held.note.replace(/\.$/, '')}` : ''}`);
  for (const l of lines) {
    for (const g of grouped(l.cells, word)) {
      const cells = l.cells.filter((c) => word(c) === g.word);
      const at = cells.map((c) => c.held?.pulledAt ?? null).filter((x): x is string => !!x).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
      const na = !!cells[0].na;
      rows.push([l.label, l.use, g.periods || 'Whole list', na ? 'Not applicable' : cap(g.word), na ? g.word : '', at ? formatPulledAt(at) : '']);
      rowTones.push(na ? 'muted' : cells[0].held?.result === 'saved' && cells[0].need ? 'warn' : TONE[cells[0].held?.result ?? 'not_asked'] ?? null);
      if (na) continue;
      if (cells[0].held?.result === 'saved' && !cells[0].need) count.saved += cells.length;
      else if (cells[0].held?.result === 'failed') count.failed += cells.length;
      else if (!['not_filed', 'not_generated'].includes(cells[0].held?.result ?? '')) count.missing += cells.length;
    }
  }
  return {
    title: '9/9C Data Pull Status',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   Pull from: ${WHERE}`,
    sheetName: 'Pull status',
    headers: ['Data', 'Used for', 'Periods', 'Status', 'Why', 'Last pulled'],
    rows, rowTones, toneColumn: 3, columnWidths: [44, 44, 30, 44, 36, 26],
    fileNameBase: `Annual_Return_Pull_Status_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    kpis: [
      { label: 'Periods held', value: count.saved, tone: 'good' },
      { label: 'Not held, or to be pulled again', value: count.missing, tone: count.missing ? 'warn' : 'good' },
      { label: 'Failed', value: count.failed, tone: count.failed ? 'bad' : 'good' },
    ],
    extraSheets: [{
      name: 'Pulls made', title: 'Pulls made for this year (last 10)',
      headers: ['Started', 'By', 'Data', 'Result', 'Periods'],
      rows: runs.flatMap((r) => r.items.flatMap((i) => grouped<RunCell>(i.cells.filter((c) => c.asked), resultWord).map((g) => [formatPulledAt(r.startedAt), r.byName ?? '', i.label, g.word, g.periods || 'Whole list']))),
      columnWidths: [26, 18, 44, 44, 30],
      notes: runs.length ? undefined : ['No pull of this kind has been made for this year yet.'],
    }, {
      name: 'Typed figures kept', title: 'Typed figures the last pull kept although the portal differs',
      headers: ['Figure', 'In the working', 'On the portal', 'Difference'],
      rows: (runs[0]?.kept ?? []).map((k) => [k.label, k.held, k.portal, Math.round((k.held - k.portal) * 100) / 100]),
      columnWidths: [60, 18, 18, 18],
      notes: runs[0]?.kept.length ? undefined : ['None.'],
    }],
  };
};

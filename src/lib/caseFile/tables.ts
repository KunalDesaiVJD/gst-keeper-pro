// The case file's tables, laid out by the PDF through src/lib/reportExport
// (the Big4 working-paper renderer). Pure.
import type { ReportSheet, RowTone } from '@/utils/allClientsReports';
import { fmtD, type CaseFile, type LimitStatus } from './model';

const STATUS_TONE: Record<LimitStatus, RowTone> = { Met: 'good', Open: 'warn', Overdue: 'bad', Passed: 'muted' };

type Cell = string | number;
const sheet = (name: string, title: string, headers: string[], rows: Cell[][], columnWidths: number[], more: Partial<ReportSheet> = {}): ReportSheet =>
  ({ name, title, headers, rows, columnWidths, ...more });

export interface CaseFileTables {
  cover: ReportSheet;
  synopsis: ReportSheet;
  provisions: ReportSheet;
  compare: ReportSheet;
  dates: ReportSheet;
  undated: ReportSheet;
  limits: ReportSheet;
  demand: ReportSheet;
  money: ReportSheet;
  chain: ReportSheet;
  grounds: ReportSheet;
  gaps: ReportSheet;
  annexures: ReportSheet;
}

const DATE_HEADERS = ['Date', 'Form', 'Reference', 'From', 'Particulars', 'Doc. no.'];
const DATE_WIDTHS = [13, 10, 22, 12, 70, 10];

export function caseFileTables(b: CaseFile): CaseFileTables {
  const cover = sheet('Cover', '1. Cover and identification', ['Particular', 'Detail'],
    b.identification.map((f) => [f.label, f.value]),
    [24, 90]);

  const synopsis = sheet('Summary', '2. Summary', ['Particular', 'Summary'], [
    ['Subject matter', b.synopsis.subject || 'Not read yet'],
    ...b.synopsis.summaries.map((s) => [`${s.date ? `${fmtD(s.date)} · ` : ''}${s.title}`, s.text]),
  ], [34, 100], {
    notes: b.synopsis.summaries.length ? ['Summaries are the AI\'s reading of each document of the case; the papers decide (see the document index).'] : ['No document of the case has been read by the AI yet.'],
  });

  const provisions = sheet('Provisions', 'Legal provisions invoked', ['Provision', 'Kind', 'Where invoked'],
    b.provisions.map((p) => [p.provision, p.kind, p.where]), [36, 10, 60],
    { notes: ['Gathered from the section of law on every notice and paper of the case, each listed once.'] });

  const cmpRows: Cell[][] = b.demandCompare.rows.map((r) => [r.head, r.component, r.scn ?? '', r.order ?? '', r.scn != null && r.order != null ? r.order - r.scn : '']);
  if (cmpRows.length > 1) {
    const sum = (k: 'scn' | 'order') => b.demandCompare.rows.reduce((s, r) => s + (r[k] ?? 0), 0);
    cmpRows.push(['TOTAL', '', sum('scn'), sum('order'), sum('order') - sum('scn')]);
  }
  const compare = sheet('SCN vs order', 'Demand: show cause notice and order side by side',
    ['Head', 'Component', 'SCN amount', 'Order amount', 'Difference amount'], cmpRows, [14, 12, 16, 16, 16],
    { notes: [`Show cause notice: ${b.demandCompare.scnRef ?? 'not on record'}. Order: ${b.demandCompare.orderRef ?? 'not on record'}.`] });

  const dates = sheet('List of dates', '3. List of dates', DATE_HEADERS,
    b.dates.map((d) => [d.date ?? '', d.form, d.reference, d.from, d.particulars, d.annexure]), DATE_WIDTHS);
  const undated = sheet('Undated papers', 'Undated papers', DATE_HEADERS.slice(1),
    b.undated.map((d) => [d.form, d.reference, d.from, d.particulars, d.annexure]), DATE_WIDTHS.slice(1),
    { notes: ['These papers carry no date on record: they are listed apart rather than placed by guess.'] });

  const limits = sheet('Time limits', '4. Statutory time limits', ['Date', 'Time limit', 'Law', 'Status', 'Ground', 'Detail'],
    b.limits.map((l) => [l.date, l.title, l.law, l.status, l.ground ? 'Yes' : '', l.detail]), [13, 34, 16, 10, 8, 50],
    { rowTones: b.limits.map((l) => STATUS_TONE[l.status]), toneColumn: 3,
      notes: ['Met: done in time. Open: still running. Overdue: passed with nothing on record. Passed: the date has gone by. Ground: the date gives a ground of appeal or reply.'] });

  const demandRows: Cell[][] = b.demand.map((r) => [r.source, r.head, r.tax, r.interest, r.penalty, r.total]);
  const demand = sheet('Demand', '5. Demand by head', ['Source', 'Head', 'Tax', 'Interest', 'Penalty', 'Total'], demandRows, [36, 14, 15, 15, 15, 16]);
  const moneyRows: Cell[][] = b.money.map((m) => [m.date ?? '', m.kind, m.reference, m.amount, m.note]);
  if (moneyRows.length > 1) moneyRows.push(['TOTAL', '', '', b.money.reduce((s, m) => s + m.amount, 0), '']);
  const money = sheet('Payments', 'Payments and pre-deposit', ['Date', 'Kind', 'Reference', 'Amount', 'Note'], moneyRows, [13, 12, 24, 16, 50]);

  const chain = sheet('Linked proceedings', '6. Linked proceedings', ['Case', 'What it is', 'How it is linked', 'Stage', 'Papers from', 'FY', 'Amount'],
    b.chain.map((m) => [
      `${m.case_id ?? m.case_key}${m.this_case ? ' (this case)' : ''}`, m.label, m.relation ?? 'Original proceeding', m.is_open ? (m.stage ?? 'Open') : 'Closed',
      m.first_date ? `${fmtD(m.first_date)}${m.last_date && m.last_date !== m.first_date ? ` to ${fmtD(m.last_date)}` : ''}` : '', m.financial_year ?? '', m.amount ?? '',
    ]), [22, 22, 44, 14, 26, 9, 14]);

  const grounds = sheet('Grounds', '7. Grounds and issues', ['#', 'Source', 'Ground', 'Law'],
    b.grounds.map((g, i) => [i + 1, g.source, g.ground, g.law]), [5, 24, 90, 16]);

  const gaps = sheet('Gaps', '8. Papers not read or not downloaded', ['Paper', 'Date', 'Gap'],
    b.gaps.map((g) => [g.paper, g.date ?? '', g.problem]), [50, 13, 60],
    { notes: [b.gaps.length ? 'Obtain or read these before the summaries are relied on.' : 'Every paper on record is on file and was read.'] });

  const annexures = sheet('Document index', '9. Document index', ['No.', 'Date', 'Description', 'Link'],
    b.annexures.map((a) => [a.no, a.date ?? '', a.description, a.link ?? 'Not on file']), [8, 13, 70, 16],
    { notes: ['Links open the paper through the firm\'s document link (sign-in required); "Not on file" means no copy is held.'] });

  return { cover, synopsis, provisions, compare, dates, undated, limits, demand, money, chain, grounds, gaps, annexures };
}

// The counsel brief as an Excel working paper, through the Reports Hub workbook
// (buildReportWorkbook): the List of dates as the main sheet (undated papers
// under their own band at the end), then Brief, Provisions, Time limits,
// Demand, Linked proceedings, Annexure index and Sign-off, with the
// privileged footer on every printed page.
import type { ReportTable, RowKind } from '@/utils/allClientsReports';
import { buildReportWorkbook } from '@/lib/reportExport/excel';
import { fileBase } from '@/lib/reportExport/layout';
import type { CounselBrief } from './model';
import { briefTables, PRIVILEGED_FOOTER } from './tables';

export function counselBriefTable(b: CounselBrief): ReportTable {
  const t = briefTables(b);
  const rows = [...t.dates.rows];
  const kinds: (RowKind | null)[] = rows.map(() => null);
  if (t.undated.rows.length) {
    rows.push(['Undated papers', '', '', '', '', '']);
    kinds.push('section');
    for (const r of t.undated.rows) { rows.push(['', ...r]); kinds.push(null); }
  }
  // Brief: the cover, the synopsis and the points for counsel on one sheet.
  const brief = {
    ...t.synopsis,
    name: 'Brief',
    title: 'Brief and synopsis',
    rows: [
      ...t.cover.rows,
      ['Brief and synopsis', ''],
      ...t.synopsis.rows,
      ['Points for counsel', ''],
      ...t.points.rows.map((r) => [String(r[1]), String(r[2])]),
    ],
    rowKinds: [
      ...t.cover.rows.map(() => null),
      'section' as const,
      ...t.synopsis.rows.map(() => null),
      'section' as const,
      ...t.points.rows.map(() => null),
    ],
  };
  // Demand: by head, then what was paid (its amount in the Total column).
  const demand = {
    ...t.demand,
    name: 'Demand',
    title: 'Demand, payments and pre-deposit',
    headers: ['Source / date', 'Head / kind', 'Tax', 'Interest', 'Penalty', 'Total amount'],
    rows: [
      ...t.demand.rows,
      ['Payments and pre-deposit', '', '', '', '', ''],
      ...b.money.map((m) => [m.date ?? '', `${m.kind}${m.reference ? ` ${m.reference}` : ''}${m.note ? `: ${m.note}` : ''}`, '', '', '', m.amount]),
    ],
    rowKinds: [...t.demand.rows.map(() => null), 'section' as const, ...b.money.map(() => null)],
    columnWidths: [36, 40, 15, 15, 15, 16],
  };
  return {
    title: 'Counsel brief',
    subtitle: '',
    meta: b.identification,
    kpis: b.kpis,
    headers: t.dates.headers,
    rows,
    rowKinds: kinds,
    columnWidths: t.dates.columnWidths,
    sheetName: 'List of dates',
    freezeColumns: 1,
    fileNameBase: fileBase(b.fileBase),
    extraSheets: [
      brief, t.provisions, t.limits, demand, t.compare, t.chain, t.grounds, t.gaps, t.annexures,
      ...(t.drafts ? [t.drafts] : []),
      t.signoff,
    ],
  };
}

export async function downloadCounselBriefXlsx(b: CounselBrief): Promise<void> {
  const table = counselBriefTable(b);
  const wb = await buildReportWorkbook(table, { footer: PRIVILEGED_FOOTER });
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileBase(table.fileNameBase)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

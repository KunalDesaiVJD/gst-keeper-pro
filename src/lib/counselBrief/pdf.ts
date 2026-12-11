// The counsel brief as a PDF, through the Reports Hub renderer (buildReportPdf):
// the letterhead, the identification strip, the stat band (demand, pre-deposit,
// next clock), a contents table with the page of each section, then the
// sections one after another, the privileged footer and "Page x of y".
import type { ReportSheet, ReportTable } from '@/utils/allClientsReports';
import { buildReportPdf } from '@/lib/reportExport/pdf';
import { fileBase } from '@/lib/reportExport/layout';
import type { CounselBrief } from './model';
import { briefTables, PRIVILEGED_FOOTER } from './tables';

/** The sections in print order (the contents lists the numbered ones and the rest under them). */
function printed(b: CounselBrief): ReportSheet[] {
  const t = briefTables(b);
  return [
    t.cover, t.synopsis, t.points, t.provisions, t.compare,
    t.dates, ...(b.undated.length ? [t.undated] : []),
    t.limits, t.demand, t.money, t.chain, t.grounds, t.gaps, t.annexures,
    ...(t.drafts ? [t.drafts] : []),
    t.signoff,
  ];
}

function tableOf(b: CounselBrief, sheets: ReportSheet[], pages: Map<string, number> | null): ReportTable {
  return {
    title: 'Counsel brief',
    subtitle: '',
    meta: b.identification,
    kpis: b.kpis,
    headers: ['Section', 'Page'],
    rows: sheets.map((s) => [s.title, pages ? String(pages.get(s.title) ?? '') : '00']),
    columnWidths: [80, 8],
    sheetName: 'Contents',
    fileNameBase: fileBase(b.fileBase),
    extraSheets: sheets,
  };
}

/** Built twice: the first pass finds the page of each section, the second prints them in the contents. */
export async function counselBriefPdf(b: CounselBrief, now?: Date) {
  const sheets = printed(b);
  const pages = new Map<string, number>();
  await buildReportPdf(tableOf(b, sheets, null), { now, footer: PRIVILEGED_FOOTER, continuous: true, sectionPages: pages });
  return buildReportPdf(tableOf(b, sheets, pages), { now, footer: PRIVILEGED_FOOTER, continuous: true });
}

export async function downloadCounselBriefPdf(b: CounselBrief): Promise<void> {
  const doc = await counselBriefPdf(b);
  doc.save(`${fileBase(b.fileBase)}.pdf`);
}

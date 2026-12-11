// The case file as a PDF, through the Reports Hub renderer (buildReportPdf):
// the letterhead, the identification strip, the stat band (demand, pre-deposit,
// next clock), a contents table with the page of each section, then the
// sections one after another, the firm's own footer and "Page x of y".
import type { ReportSheet, ReportTable } from '@/utils/allClientsReports';
import { buildReportPdf } from '@/lib/reportExport/pdf';
import { fileBase } from '@/lib/reportExport/layout';
import type { CaseFile } from './model';
import { caseFileTables } from './tables';

/** The sections in print order (the contents lists the numbered ones and the rest under them). */
function printed(b: CaseFile): ReportSheet[] {
  const t = caseFileTables(b);
  return [
    t.cover, t.synopsis, t.issues, ...(b.synopsis.summaries.length ? [t.papersSay] : []), t.provisions, t.compare,
    t.dates, ...(b.undated.length ? [t.undated] : []),
    t.limits, t.demand, t.money, t.chain, t.grounds, t.gaps, t.annexures,
  ];
}

function tableOf(b: CaseFile, sheets: ReportSheet[], pages: Map<string, number> | null): ReportTable {
  return {
    title: 'Case file',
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
export async function caseFilePdf(b: CaseFile, now?: Date) {
  const sheets = printed(b);
  const pages = new Map<string, number>();
  await buildReportPdf(tableOf(b, sheets, null), { now, continuous: true, sectionPages: pages });
  return buildReportPdf(tableOf(b, sheets, pages), { now, continuous: true });
}

/** "Case file Acme Traders AD2404250001 2026-12-11.pdf": spaces kept, only what a file name cannot hold replaced. */
export function caseFileName(b: CaseFile): string {
  const base = b.fileBase.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim() || 'Case file';
  return `${base}.pdf`;
}

export async function downloadCaseFilePdf(b: CaseFile): Promise<void> {
  const doc = await caseFilePdf(b);
  doc.save(caseFileName(b));
}

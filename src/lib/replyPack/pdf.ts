// The reply pack as a PDF on the house letterhead (reportTheme): the logo,
// title and identification strip, the reply set as a letter, the annexure
// index, then each annexure's working from a new page (landscape when its
// tables are wide), "Annexure N" in its heading; footer with the prepared
// stamp and "Page x of y". A version not approved is watermarked DRAFT on
// every page.
import { GState, type jsPDF } from 'jspdf';
import { drawNote, drawSectionTitle, nowStamp, reportTable, REPORT_FIRM, startDoc } from '@/utils/reportTheme';
import { pdfSafe } from '@/lib/reply/export';
import { fileBase } from '@/lib/reportExport/layout';
import { annexureIndex, isReplyHeading, packIdentification, replyParagraphs, type PackTable, type ReplyPackModel } from './model';

const M = 14;
const FOOTER = 'Reply working papers for filing; figures from the GST portal as pulled';

const width = (doc: jsPDF) => doc.internal.pageSize.getWidth();
const height = (doc: jsPDF) => doc.internal.pageSize.getHeight();

/** The reply in Times, justified, paragraph by paragraph, onto new pages as needed. */
function letter(doc: jsPDF, body: string, y0: number): number {
  let y = y0;
  doc.setFont('times', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(17, 24, 39);
  const lineH = 5.2;
  const maxW = width(doc) - 2 * M;
  for (const para of replyParagraphs(body)) {
    const head = isReplyHeading(para);
    // A heading is not left alone at the foot of a page.
    if (head && y + lineH * 3 > height(doc) - 18) { doc.addPage('a4', 'p'); y = 20; }
    doc.setFont('times', head ? 'bold' : 'normal');
    const lines = para.split('\n').flatMap((l) => doc.splitTextToSize(pdfSafe(l), maxW) as string[]);
    for (const l of lines) {
      if (y + lineH > height(doc) - 18) { doc.addPage('a4', 'p'); y = 20; doc.setFont('times', head ? 'bold' : 'normal'); doc.setFontSize(11); }
      doc.text(l, M, y);
      y += lineH;
    }
    y += lineH * 0.6;
  }
  doc.setFont('times', 'normal');
  return y;
}

function table(doc: jsPDF, t: PackTable, y: number): number {
  let at = y;
  if (at > height(doc) - 40) { doc.addPage(doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight() ? 'l' : 'p'); at = 20; }
  if (t.title) at = drawSectionTitle(doc, pdfSafe(t.title), at);
  if (t.note) at = drawNote(doc, pdfSafe(t.note), at);
  const right: Record<number, { halign: 'right' }> = {};
  t.align.forEach((a, i) => { if (a === 'right') right[i] = { halign: 'right' }; });
  const bold = new Set(t.bold);
  reportTable(doc, {
    startY: at,
    head: [t.headers.map(pdfSafe)],
    body: t.rows.length ? t.rows.map((r) => r.map(pdfSafe)) : [['None on record', ...t.headers.slice(1).map(() => '')]],
    columnStyles: right,
    styles: { fontSize: t.headers.length > 9 ? 6 : 7.5, cellPadding: 1.5, overflow: 'linebreak' },
    didParseCell: (d) => { if (d.section === 'body' && bold.has(d.row.index)) d.cell.styles.fontStyle = 'bold'; },
  });
  return ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? at) + 6;
}

/**
 * The house footer (as reportTheme's drawFooters), measured on each page: the
 * pack mixes portrait (the letter) and landscape (wide annexures).
 */
function footers(doc: jsPDF, stamp: string) {
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p += 1) {
    doc.setPage(p);
    const W = width(doc);
    const H = height(doc);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.line(M, H - 12, W - M, H - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(107, 114, 128);
    doc.text(`${REPORT_FIRM.name} · Prepared ${stamp} · ${FOOTER}`, M, H - 8);
    doc.text(`Page ${p} of ${total}`, W - M, H - 8, { align: 'right' });
  }
}

/** DRAFT across every page, faint, behind nothing a reader needs. */
function watermark(doc: jsPDF) {
  const n = doc.getNumberOfPages();
  for (let p = 1; p <= n; p += 1) {
    doc.setPage(p);
    doc.saveGraphicsState();
    doc.setGState(new GState({ opacity: 0.1 }));
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(110);
    doc.setTextColor(185, 28, 28);
    doc.text('DRAFT', width(doc) / 2, height(doc) / 2 + 20, { align: 'center', angle: 35 });
    doc.restoreGraphicsState();
  }
}

export function replyPackPdf(m: ReplyPackModel): jsPDF {
  const started = startDoc('p', {
    title: pdfSafe(`${m.title}${m.final ? '' : ' (DRAFT)'}`),
    subtitle: pdfSafe(`Reply pack · ${m.draftLine}`),
    fields: packIdentification(m).filter((f) => f.value && f.label !== 'Reply').map((f) => ({ label: f.label, value: pdfSafe(f.value) })),
  });
  const doc = started.doc;
  let y = started.y;
  if (m.notice.link) y = drawNote(doc, pdfSafe(`The notice: ${m.notice.link}`), y);
  y = drawSectionTitle(doc, '1. The reply', y + 2);
  y = m.draft?.body?.trim() ? letter(doc, m.draft.body, y + 2) : drawNote(doc, 'No reply has been drafted for this notice yet.', y);

  if (y > height(doc) - 50) { doc.addPage('a4', 'p'); y = 20; }
  y = drawSectionTitle(doc, '2. Annexure index', y + 4);
  if (m.annexures.length) y = table(doc, { ...annexureIndex(m), title: '' }, y);
  else y = drawNote(doc, 'No annexure has been built for this notice (Evidence tab).', y);

  for (const a of m.annexures) {
    const wide = a.tables.some((t) => t.headers.length > 7);
    doc.addPage('a4', wide ? 'l' : 'p');
    let ay = drawSectionTitle(doc, pdfSafe(`${a.label}: ${a.title}`), 18);
    ay = drawNote(doc, pdfSafe([a.period, `${a.status}, version ${a.version}`, a.builtBy ? `built ${a.builtBy}` : ''].filter(Boolean).join(' · ')), ay);
    if (a.headline) {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(17, 24, 39);
      const lines = doc.splitTextToSize(pdfSafe(a.headline), width(doc) - 2 * M) as string[];
      doc.text(lines, M, ay); ay += lines.length * 4 + 3;
    }
    for (const t of a.tables) ay = table(doc, t, ay);
    for (const n of a.notes) ay = drawNote(doc, pdfSafe(`${n.label}: ${n.items.join('; ')}`), ay);
  }

  if (!m.final) watermark(doc);
  footers(doc, nowStamp());
  return doc;
}

export async function downloadReplyPackPdf(m: ReplyPackModel): Promise<void> {
  const doc = replyPackPdf(m);
  doc.save(`${fileBase(`${m.fileBase} pack`)}.pdf`);
}

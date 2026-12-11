// Word (.docx) papers in the house style, shared by every Word export: the
// firm's letterhead (from REPORT_FIRM, the same details the PDFs print), navy
// headings and table heads (PALETTE, as the Excel and PDF working papers),
// numbered paragraphs, tables, and a footer with the confidentiality line and
// "Page x of y". `docx` loads only when a Word file is asked for.
import { REPORT_FIRM } from '@/utils/reportTheme';
import { PALETTE } from '@/lib/reportExport/layout';
import { DEFAULT_FOOTER } from '@/utils/reportTheme';

type Docx = typeof import('docx');
type Block = import('docx').Paragraph | import('docx').Table;

const hex = (argb: string) => (argb.length === 8 ? argb.slice(2) : argb);
export const DOCX_COLORS = {
  navy: hex(PALETTE.navy),
  navyLight: hex(PALETTE.navyLight),
  band: hex(PALETTE.band),
  zebra: hex(PALETTE.zebra),
  grid: hex(PALETTE.grid),
  muted: hex(PALETTE.muted),
  ink: hex(PALETTE.ink),
  white: hex(PALETTE.white),
} as const;

export interface DocxKitOptions {
  /** Body font (default Arial, as the working papers); legal drafts may pass Times New Roman. */
  font?: string;
  /** Body size in points (default 10). */
  size?: number;
}

export interface DocxKit {
  D: Docx;
  letterhead(): Block[];
  title(text: string, sub?: string | null): Block[];
  heading(text: string, level?: 1 | 2): Block;
  para(text: string, o?: { bold?: boolean; italic?: boolean; justify?: boolean; muted?: boolean; size?: number }): Block;
  /** A numbered paragraph; `list` restarts the numbering (one number per list). */
  numbered(text: string, list: number, o?: { bold?: boolean; justify?: boolean }): Block;
  /** A table with a navy head repeated on every page. `widths` in percent of the text width. */
  table(headers: string[], rows: (string | number)[][], widths: number[], o?: { align?: ('left' | 'right' | 'center')[]; boldFirst?: boolean }): Block;
  /** Label / value pairs, the label shaded. */
  kv(rows: [string, string][]): Block;
  spacer(): Block;
  pageBreak(): Block;
  /** The whole document as a Blob. */
  build(o: { title: string; footer?: string; runningHead?: string; children: Block[] }): Promise<Blob>;
}

const NUM_REF = 'kit-numbered';
/** A4 with 2 cm margins: the text width in twips. */
const TEXT_W = 11906 - 2 * 1134;

export async function docxKit(opts: DocxKitOptions = {}): Promise<DocxKit> {
  const D = await import('docx');
  const font = opts.font ?? 'Arial';
  const size = (opts.size ?? 10) * 2;
  const C = DOCX_COLORS;
  const run = (text: string, o: { bold?: boolean; italic?: boolean; color?: string; size?: number } = {}) =>
    new D.TextRun({ text, bold: o.bold, italics: o.italic, color: o.color, size: o.size ? o.size * 2 : undefined, font });
  /** Lines kept as breaks inside one paragraph. */
  const lines = (text: string, o: { bold?: boolean; italic?: boolean; color?: string; size?: number } = {}) =>
    text.split('\n').flatMap((l, i) => [...(i ? [new D.TextRun({ text: '', break: 1 })] : []), run(l, o)]);
  const cellBorders = {
    top: { style: D.BorderStyle.SINGLE, size: 2, color: C.grid },
    bottom: { style: D.BorderStyle.SINGLE, size: 2, color: C.grid },
    left: { style: D.BorderStyle.SINGLE, size: 2, color: C.grid },
    right: { style: D.BorderStyle.SINGLE, size: 2, color: C.grid },
  };

  const kit: DocxKit = {
    D,
    letterhead: () => [
      new D.Paragraph({ spacing: { after: 0 }, children: [run(REPORT_FIRM.name, { bold: true, color: C.navy, size: 15 }), run(`   ${REPORT_FIRM.designation}`, { color: C.muted, size: 9 })] }),
      new D.Paragraph({ spacing: { after: 0 }, children: [run(REPORT_FIRM.address, { color: C.muted, size: 8 })] }),
      new D.Paragraph({
        spacing: { after: 240 },
        border: { bottom: { style: D.BorderStyle.SINGLE, size: 12, color: C.navy, space: 4 } },
        children: [run(`FRN ${REPORT_FIRM.frn}  ·  ${REPORT_FIRM.email}  ·  ${REPORT_FIRM.phone}`, { color: C.muted, size: 8 })],
      }),
    ],
    title: (text, sub) => [
      new D.Paragraph({ alignment: D.AlignmentType.LEFT, spacing: { before: 120, after: sub ? 40 : 200 }, children: [run(text, { bold: true, color: C.navy, size: 16 })] }),
      ...(sub ? [new D.Paragraph({ spacing: { after: 200 }, children: [run(sub, { color: C.muted, size: 9.5 })] })] : []),
    ],
    heading: (text, level = 1) => new D.Paragraph({
      heading: level === 1 ? D.HeadingLevel.HEADING_1 : D.HeadingLevel.HEADING_2,
      keepNext: true,
      spacing: { before: level === 1 ? 280 : 180, after: 100 },
      border: level === 1 ? { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: C.navy, space: 2 } } : undefined,
      children: [run(text, { bold: true, color: C.navy, size: level === 1 ? 12 : 10.5 })],
    }),
    para: (text, o = {}) => new D.Paragraph({
      alignment: o.justify ? D.AlignmentType.JUSTIFIED : D.AlignmentType.LEFT,
      spacing: { after: 120, line: 300 },
      children: lines(text, { bold: o.bold, italic: o.italic, color: o.muted ? C.muted : undefined, size: o.size }),
    }),
    numbered: (text, list, o = {}) => new D.Paragraph({
      numbering: { reference: NUM_REF, level: 0, instance: list },
      alignment: o.justify === false ? D.AlignmentType.LEFT : D.AlignmentType.JUSTIFIED,
      spacing: { after: 120, line: 300 },
      children: lines(text, { bold: o.bold }),
    }),
    table: (headers, rows, widths, o = {}) => {
      const tw = widths.map((w) => Math.round((w / widths.reduce((a, b) => a + b, 0)) * TEXT_W));
      const align = (i: number) => {
        const a = o.align?.[i];
        return a === 'right' ? D.AlignmentType.RIGHT : a === 'center' ? D.AlignmentType.CENTER : D.AlignmentType.LEFT;
      };
      const cell = (text: string, i: number, head: boolean, zebra: boolean) => new D.TableCell({
        width: { size: tw[i], type: D.WidthType.DXA },
        borders: cellBorders,
        margins: { top: 40, bottom: 40, left: 80, right: 80 },
        shading: head ? { type: D.ShadingType.CLEAR, color: 'auto', fill: C.navy } : zebra ? { type: D.ShadingType.CLEAR, color: 'auto', fill: C.zebra } : undefined,
        children: [new D.Paragraph({
          alignment: head ? D.AlignmentType.LEFT : align(i),
          children: lines(text, { bold: head || (o.boldFirst && i === 0), color: head ? C.white : undefined, size: head ? 8.5 : 9 }),
        })],
      });
      return new D.Table({
        width: { size: TEXT_W, type: D.WidthType.DXA },
        columnWidths: tw,
        rows: [
          new D.TableRow({ tableHeader: true, cantSplit: true, children: headers.map((h, i) => cell(h, i, true, false)) }),
          ...(rows.length ? rows : [['None on record', ...headers.slice(1).map(() => '')]]).map((r, ri) => new D.TableRow({
            cantSplit: true,
            children: headers.map((_, i) => cell(String(r[i] ?? ''), i, false, ri % 2 === 1)),
          })),
        ],
      });
    },
    kv: (rows) => {
      const tw = [Math.round(TEXT_W * 0.28), TEXT_W - Math.round(TEXT_W * 0.28)];
      return new D.Table({
        width: { size: TEXT_W, type: D.WidthType.DXA },
        columnWidths: tw,
        rows: rows.map(([k, v]) => new D.TableRow({
          cantSplit: true,
          children: [
            new D.TableCell({ width: { size: tw[0], type: D.WidthType.DXA }, borders: cellBorders, margins: { top: 40, bottom: 40, left: 80, right: 80 },
              shading: { type: D.ShadingType.CLEAR, color: 'auto', fill: C.band }, children: [new D.Paragraph({ children: [run(k, { bold: true, color: C.navy, size: 9 })] })] }),
            new D.TableCell({ width: { size: tw[1], type: D.WidthType.DXA }, borders: cellBorders, margins: { top: 40, bottom: 40, left: 80, right: 80 },
              children: [new D.Paragraph({ children: lines(v, { size: 9 }) })] }),
          ],
        })),
      });
    },
    spacer: () => new D.Paragraph({ spacing: { after: 60 }, children: [] }),
    pageBreak: () => new D.Paragraph({ children: [new D.PageBreak()] }),
    build: async ({ title, footer, runningHead, children }) => {
      const doc = new D.Document({
        creator: REPORT_FIRM.name,
        title,
        styles: { default: { document: { run: { font, size } } } },
        numbering: {
          config: [{
            reference: NUM_REF,
            levels: [{ level: 0, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.START, style: { paragraph: { indent: { left: 567, hanging: 567 } } } }],
          }],
        },
        sections: [{
          properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134, header: 567, footer: 567 } } },
          headers: runningHead ? {
            default: new D.Header({ children: [new D.Paragraph({ alignment: D.AlignmentType.RIGHT, children: [run(runningHead, { color: C.muted, size: 7.5 })] })] }),
          } : undefined,
          footers: {
            default: new D.Footer({
              children: [new D.Paragraph({
                border: { top: { style: D.BorderStyle.SINGLE, size: 4, color: C.grid, space: 4 } },
                tabStops: [{ type: D.TabStopType.RIGHT, position: TEXT_W }],
                children: [
                  run(`${REPORT_FIRM.name}  ·  ${footer ?? DEFAULT_FOOTER}`, { color: C.muted, size: 7 }),
                  run('\tPage ', { color: C.muted, size: 7 }),
                  new D.TextRun({ children: [D.PageNumber.CURRENT], color: C.muted, size: 14, font }),
                  run(' of ', { color: C.muted, size: 7 }),
                  new D.TextRun({ children: [D.PageNumber.TOTAL_PAGES], color: C.muted, size: 14, font }),
                ],
              })],
            }),
          },
          children,
        }],
      });
      return D.Packer.toBlob(doc);
    },
  };
  return kit;
}

/** Hand a Blob to the browser as a download. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

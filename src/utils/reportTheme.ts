import jsPDF from 'jspdf';
import autoTable, { type UserOptions } from 'jspdf-autotable';
import { BRAND, logoAspect } from '@/lib/firmBrand';

// The house look for every printed working paper — builder, advance and
// contractor alike.
//
// These are printed CA working papers, so the design is typographic rather than
// decorative. Two rules follow from that and are applied throughout:
//
//   Status is carried by a WORD, never by colour alone. A working paper gets
//   photocopied, faxed and printed in mono; "Cap applied" survives that, an
//   amber cell does not.
//
//   Figures in COLUMNS are right-aligned so they align vertically; figures in
//   the summary band are standalone and set normally. Forcing column alignment
//   onto a large standalone number just makes it look loose.

// The firm's details for the app's papers. Kept once, in the database row
// firm_profile (Settings > Firm profile, white-label Phase 1); these getters read
// the live copy (src/lib/firmBrand.ts), so a paper always prints the firm's own.
export const REPORT_FIRM = {
  get name() { return BRAND.name; },
  get designation() { return BRAND.designation; },
  get email() { return BRAND.email; },
  get frn() { return BRAND.frn; },
  get address() { return BRAND.address; },
  get city() { return BRAND.city; },
  get phone() { return BRAND.phone; },
  get partner() { return BRAND.partner; },
  get membershipNo() { return BRAND.membershipNo; },
};

/**
 * The firm logo, as the Firm Admin uploaded it (firm_profile.logo_data with its
 * pixel size). Callers give a WIDTH and the height follows from the logo's own
 * ratio, because the three exports that drew it before this helper existed each
 * hard-coded 60 x 20mm and stretched the mark. A squashed logo on a
 * client-facing paper is worse than no logo. A firm with no logo gets its name.
 */
/** Width / height of the firm's logo (6.3 for a wide mark when none is set). */
export const logoAspectRatio = (): number => logoAspect() || 895 / 142;

export interface LogoOptions {
  /** Printed width in mm. Height is derived. */
  width: number;
  /** Top edge in mm. */
  y: number;
  /** Left edge in mm, or omit with align:'center'. */
  x?: number;
  align?: 'left' | 'center';
}

/** Draws the firm logo and returns the y just below it. */
export const drawFirmLogo = (doc: jsPDF, opts: LogoOptions): number => {
  const height = opts.width / logoAspectRatio();
  const x = opts.align === 'center'
    ? (doc.internal.pageSize.getWidth() - opts.width) / 2
    : (opts.x ?? 14);
  try {
    // 'SLOW' is load-bearing, not a nicety. jsPDF defaults to compression
    // 'NONE', which writes the mark's pixels into the PDF essentially raw: a
    // ten-page register measured 141 kB that way and 38 kB with 'SLOW'. The
    // explicit alias only pins the de-duplication jsPDF already does by
    // hashing the data, so one copy is embedded however many pages carry it.
    if (!BRAND.logo) throw new Error('no logo');
    const kind = BRAND.logo.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
    doc.addImage(BRAND.logo, kind, x, opts.y, opts.width, height, 'firm-logo', 'SLOW');
  } catch {
    // A report that cannot load the logo is still a report worth having —
    // fall back to the firm name rather than throwing away the export.
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(17, 24, 39);
    doc.text(REPORT_FIRM.name, x, opts.y + height * 0.7);
  }
  return opts.y + height;
};

// Ink, not accent. Text never wears a data colour.
const INK = [17, 24, 39] as const;        // near-black
const INK_MUTED = [107, 114, 128] as const;
const RULE = [203, 213, 225] as const;
const HEADER_FILL = [30, 41, 59] as const; // matches the app's existing tables
const ZEBRA = [245, 247, 250] as const;

export type Orientation = 'p' | 'l';

export interface DocMeta {
  /** Sentence-case report name, e.g. "Unit-wise BU working". */
  title: string;
  subtitle?: string;
  /** Label/value pairs for the identification strip. */
  fields: { label: string; value: string }[];
}

export interface StatTile {
  /** Sentence case, no trailing colon. */
  label: string;
  value: string;
  /** Optional qualifier — a word, so it survives mono printing. */
  note?: string;
  /**
   * Optional tint: a thin bar at the tile's left edge and the note's ink. Only
   * ever beside a note word, which is what carries the meaning.
   */
  accent?: readonly [number, number, number];
}

export interface StatBandOptions {
  /**
   * Tiles per row. More tiles than this wrap onto further rows of the same
   * band, every tile keeping one width, so a long band does not shrink each
   * figure into its neighbour. Default: every tile on one row.
   */
  perRow?: number;
}

const pageWidth = (doc: jsPDF) => doc.internal.pageSize.getWidth();

/** Letterhead, report title and the identification strip. Returns the next y. */
export const drawHeader = (doc: jsPDF, meta: DocMeta): number => {
  const W = pageWidth(doc);
  const M = 14;

  // The logo carries the firm name and "Chartered Accountants" already, so it
  // replaces both text lines rather than sitting above them.
  drawFirmLogo(doc, { width: 62, y: 11, x: M, align: 'left' });

  // Report name sits right-aligned against the firm block.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...INK);
  doc.text(meta.title, W - M, 16, { align: 'right' });
  if (meta.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...INK_MUTED);
    doc.text(meta.subtitle, W - M, 21.5, { align: 'right' });
  }

  doc.setDrawColor(...HEADER_FILL);
  doc.setLineWidth(0.6);
  doc.line(M, 25, W - M, 25);

  // Identification strip — label above value, flowing across the width.
  let y = 31;
  const perRow = Math.max(1, Math.floor((W - 2 * M) / 62));
  meta.fields.forEach((f, i) => {
    const col = i % perRow;
    const x = M + col * ((W - 2 * M) / perRow);
    if (col === 0 && i > 0) y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...INK_MUTED);
    doc.text(f.label, x, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...INK);
    doc.text(f.value || '—', x, y + 4.5);
  });

  return y + 10;
};

/**
 * The summary band.
 *
 * Stat tiles, not a chart: each is a label above a value, separated by hairlines
 * rather than by fill. Any qualifier ("Cap applied", "Filing blocked") is set as
 * a word underneath, so nothing depends on colour.
 */
export const drawStatBand = (doc: jsPDF, tiles: StatTile[], startY: number, opts: StatBandOptions = {}): number => {
  if (!tiles.length) return startY;
  const W = pageWidth(doc);
  const M = 14;
  const bandW = W - 2 * M;
  const perRow = Math.max(1, Math.min(tiles.length, Math.floor(opts.perRow ?? tiles.length)));
  const rows = Math.ceil(tiles.length / perRow);
  const cellW = bandW / perRow;
  const hasNote = tiles.some((t) => t.note);
  const rowH = hasNote ? 20 : 16;

  doc.setDrawColor(...RULE);
  doc.setLineWidth(0.2);
  doc.rect(M, startY, bandW, rowH * rows);

  tiles.forEach((t, i) => {
    const x = M + (i % perRow) * cellW;
    const top = startY + Math.floor(i / perRow) * rowH;
    if (i % perRow > 0) doc.line(x, top, x, top + rowH);
    else if (i > 0) doc.line(M, top, M + bandW, top);
    if (t.accent) {
      doc.setFillColor(...t.accent);
      doc.rect(x + 0.2, top + 0.2, 0.9, rowH - 0.4, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...INK_MUTED);
    // A long label never runs into the next tile: it steps down, then is cut short.
    doc.setFontSize(7);
    for (let size = 6.5; size >= 6 && doc.getTextWidth(t.label) > cellW - 4.5; size -= 0.5) doc.setFontSize(size);
    let label = t.label;
    while (label.length > 1 && doc.getTextWidth(label) > cellW - 4.5) label = label.slice(0, -2).trimEnd() + '…';
    doc.text(label, x + 3, top + 5.5);

    // Standalone value: normal figures, not column-aligned. A figure wider
    // than its tile steps down in size rather than running into the next one.
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    for (let size = 10.5; size >= 7 && doc.getTextWidth(t.value) > cellW - 4.5; size -= 0.5) doc.setFontSize(size);
    doc.setTextColor(...INK);
    doc.text(t.value, x + 3, top + 12);

    if (t.note) {
      doc.setFont('helvetica', t.accent ? 'bold' : 'normal');
      doc.setTextColor(...(t.accent ?? INK_MUTED));
      // A note never runs into the next tile: it steps down, then is cut short.
      const room = cellW - 4.5;
      doc.setFontSize(6.5);
      for (let size = 6; size >= 5.5 && doc.getTextWidth(t.note) > room; size -= 0.5) doc.setFontSize(size);
      let note = t.note;
      while (note.length > 1 && doc.getTextWidth(note) > room) note = note.slice(0, -2).trimEnd() + '…';
      doc.text(note, x + 3, top + 17);
    }
  });

  return startY + rowH * rows + 6;
};

/** A section heading with a short accent rule beneath it. */
export const drawSectionTitle = (doc: jsPDF, text: string, y: number): number => {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...INK);
  doc.text(text, 14, y);
  doc.setDrawColor(...HEADER_FILL);
  doc.setLineWidth(0.4);
  doc.line(14, y + 1.6, 32, y + 1.6);
  return y + 6;
};

/** A short explanatory paragraph, wrapped to the page. Returns the next y. */
export const drawNote = (doc: jsPDF, text: string, y: number): number => {
  const W = pageWidth(doc);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...INK_MUTED);
  const lines = doc.splitTextToSize(text, W - 28) as string[];
  doc.text(lines, 14, y);
  return y + lines.length * 3.4 + 3;
};

/** The shared table style. `numericFrom` right-aligns that column onward. */
export const reportTable = (
  doc: jsPDF,
  opts: UserOptions & { numericFrom?: number },
): void => {
  const { numericFrom, ...rest } = opts;
  const columnStyles: Record<number, { halign: 'right' }> = {};
  if (numericFrom !== undefined) {
    const head = (rest.head as unknown[][] | undefined)?.[0];
    const count = head ? head.length : 0;
    for (let i = numericFrom; i < count; i += 1) columnStyles[i] = { halign: 'right' };
  }
  autoTable(doc, {
    theme: 'grid',
    styles: {
      fontSize: 7.5, cellPadding: 1.8, lineColor: [...RULE], lineWidth: 0.1,
      textColor: [...INK],
    },
    headStyles: {
      fillColor: [...HEADER_FILL], textColor: 255, fontStyle: 'bold',
      fontSize: 7.5, halign: 'left',
    },
    alternateRowStyles: { fillColor: [...ZEBRA] },
    columnStyles: { ...columnStyles, ...(rest.columnStyles || {}) },
    margin: { left: 14, right: 14 },
    ...rest,
  });
};

/** The confidentiality line every paper prints unless it names its own. */
export const DEFAULT_FOOTER = "For the client's internal use";

/** Page numbers, timestamp and the confidentiality line (`footer`, else DEFAULT_FOOTER). Call last. */
export const drawFooters = (doc: jsPDF, generatedOn: string, footer: string = DEFAULT_FOOTER): void => {
  const W = pageWidth(doc);
  const H = doc.internal.pageSize.getHeight();
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.2);
    doc.line(14, H - 12, W - 14, H - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...INK_MUTED);
    doc.text(
      `${REPORT_FIRM.name} · Prepared ${generatedOn} · ${footer}`,
      14, H - 8,
    );
    doc.text(`Page ${p} of ${total}`, W - 14, H - 8, { align: 'right' });
  }
};

/** Everything a renderer needs to start a document. */
export const startDoc = (orientation: Orientation, meta: DocMeta): { doc: jsPDF; y: number } => {
  const doc = new jsPDF(orientation, 'mm', 'a4');
  return { doc, y: drawHeader(doc, meta) };
};

export const nowStamp = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Filenames: no spaces, stable ordering, safe on every platform. */
export const reportFileName = (parts: (string | undefined)[], ext: 'pdf' | 'xlsx'): string =>
  `${parts.filter(Boolean).map((s) => String(s).replace(/[^A-Za-z0-9]+/g, '_')).join('_')}.${ext}`;

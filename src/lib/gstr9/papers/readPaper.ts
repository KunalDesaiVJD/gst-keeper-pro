// Reads a supporting paper in the browser (docs/GSTR9_9C_WORKINGS.md §83). Nothing leaves the PC here and no AI is
// used. What cannot be read is said, never skipped: every sheet, page or file missed is named.
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { gstinsIn, guessType, pageWords, type PaperCell, type PaperPart, type PaperStatus, type PaperType, type ReadResult } from './papers';

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLS = 60;
const MAX_PAGES = 300;
const MAX_ZIP_FILES = 200;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
/** Fewer characters than this on a page of a PDF: a picture of a page. */
const SCAN_CHARS = 40;

const ext = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
const no = (reason: string, type: PaperType | null = null): ReadResult => ({ status: 'not_read', reason, missed: [], scanPages: [], parts: [], type, gstins: [] });

const plain = (p: PaperPart) => p.text ?? (p.rows ?? []).slice(0, 200).map((r) => r.filter((c) => c !== null && c !== '').join(' ')).join('\n');
function done(name: string, parts: PaperPart[], o: { missed?: string[]; reason?: string | null; scanPages?: number[]; type?: PaperType | null } = {}): ReadResult {
  const missed = o.missed ?? [];
  const scanPages = o.scanPages ?? [];
  const head = parts.slice(0, 3).map(plain).join('\n');
  const status: PaperStatus = !parts.length ? 'not_read' : missed.length || o.reason ? 'part' : 'read';
  return {
    status, reason: o.reason ?? (parts.length ? null : 'Nothing could be read in it'), missed, scanPages, parts,
    type: o.type ?? guessType(name, head), gstins: gstinsIn(parts.map(plain).join('\n')).slice(0, 20),
  };
}

function decode(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  if (b.length > 3 && b[1] === 0 && b[3] === 0) return new TextDecoder('utf-16le').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}

// ── Excel and CSV ────────────────────────────────────────────────────────────
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function readBook(name: string, data: Uint8Array | string): ReadResult {
  let wb: XLSX.WorkBook;
  try {
    // Dates stay as serials with their format, so no time zone moves a day; a CSV's cells stay the text they are.
    wb = typeof data === 'string' ? XLSX.read(data, { type: 'string', raw: true }) : XLSX.read(data, { type: 'array', cellNF: true });
  } catch (e) {
    return no(/password|encrypt/i.test((e as Error).message) ? 'The file has a password. Save a copy without it and upload that' : 'The Excel file is damaged or not an Excel file');
  }
  const parts: PaperPart[] = [];
  const missed: string[] = [];
  let uncounted = 0;
  for (const title of wb.SheetNames) {
    const ws = wb.Sheets[title];
    if (!ws?.['!ref']) { if (!ws || ws['!type'] === 'chart') missed.push(`sheet "${title}" (a chart)`); continue; }
    const range = XLSX.utils.decode_range(ws['!ref']);
    const rows: PaperCell[][] = [];
    let errors = 0, cut = false, wide = false;
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: PaperCell[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === '') { if (cell?.f) uncounted++; continue; }
        if (c - range.s.c >= MAX_COLS) { wide = true; break; }
        if (cell.t === 'e') { errors++; continue; }
        const at = c - range.s.c;
        while (row.length < at) row.push(null);
        if (cell.t === 'n' && typeof cell.z === 'string' && XLSX.SSF.is_date(cell.z)) {
          const d = XLSX.SSF.parse_date_code(cell.v as number);
          row.push(d && d.y > 1900 ? isoDay(new Date(d.y, d.m - 1, d.d)) : (cell.v as number));
        } else row.push(typeof cell.v === 'number' ? cell.v : cell.v instanceof Date ? isoDay(cell.v) : String(cell.v).trim());
      }
      if (!row.length) continue;
      if (rows.length >= MAX_ROWS) { cut = true; break; }
      rows.push(row);
    }
    const s = wb.SheetNames.length > 1 ? `sheet "${title}"` : 'the sheet';
    if (cut) missed.push(`${s} after its first ${MAX_ROWS.toLocaleString('en-IN')} rows`);
    if (wide) missed.push(`${s} beyond its first ${MAX_COLS} columns`);
    if (errors) missed.push(`${errors} cell${errors === 1 ? '' : 's'} of ${s} showing an Excel error`);
    if (rows.length) parts.push({ title, kind: 'table', rows });
  }
  if (uncounted) missed.push(`${uncounted} formula${uncounted === 1 ? '' : 's'} saved without a value (open and save the file in Excel, then upload again)`);
  return done(name, parts, { missed });
}

// ── Tally's XML exports ──────────────────────────────────────────────────────
const unxml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&#(x?)([0-9a-f]+);/gi, (_, x: string, n: string) => { const c = parseInt(n, x ? 16 : 10); return c < 32 || c > 0x10ffff ? '' : String.fromCodePoint(c); })
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
const tag = (x: string, t: string) => unxml(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i').exec(x)?.[1] ?? '');
const amount = (s: string): PaperCell => { const n = Number(s.replace(/,/g, '')); return s === '' ? null : Number.isFinite(n) ? n : s; };
export function readTallyXml(name: string, x: string): ReadResult {
  const parts: PaperPart[] = [];
  const rows: PaperCell[][] = [];
  for (const v of x.match(/<VOUCHER[\s>][\s\S]*?<\/VOUCHER>/gi) ?? []) {
    if (/<(ISCANCELLED|ISOPTIONAL)[^>]*>\s*Yes/i.test(v)) continue;
    const head: PaperCell[] = [tag(v, 'DATE').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'), tag(v, 'VOUCHERTYPENAME'), tag(v, 'VOUCHERNUMBER'), tag(v, 'PARTYLEDGERNAME'), tag(v, 'NARRATION')];
    const all = v.match(/<ALLLEDGERENTRIES\.LIST>[\s\S]*?<\/ALLLEDGERENTRIES\.LIST>/gi);
    for (const l of all ?? v.match(/<(?:LEDGERENTRIES|ACCOUNTINGALLOCATIONS)\.LIST>[\s\S]*?<\/(?:LEDGERENTRIES|ACCOUNTINGALLOCATIONS)\.LIST>/gi) ?? []) {
      const a = amount(tag(l, 'AMOUNT'));
      rows.push([...head, tag(l, 'LEDGERNAME'), typeof a === 'number' ? -a || 0 : a]); // Tally's credit is plus; here debit is
    }
  }
  if (rows.length) parts.push({ title: 'Vouchers', kind: 'table', rows: [['Date', 'Voucher type', 'Number', 'Party', 'Narration', 'Ledger', 'Amount (debit plus)'], ...rows.slice(0, MAX_ROWS)] });
  // A report (trial balance, P&L, group summary): a name, then its amounts.
  const report = [...x.matchAll(/<DSPACCNAME>([\s\S]*?)<\/DSPACCNAME>\s*<DSPACCINFO>([\s\S]*?)<\/DSPACCINFO>/gi)]
    .map((m): PaperCell[] => [tag(m[1], 'DSPDISPNAME'), ...[...m[2].matchAll(/<(DSP[A-Z]*AMTA)>([\s\S]*?)<\/\1>/gi)].map((a) => amount(unxml(a[2])))]);
  if (report.length) parts.push({ title: 'Report', kind: 'table', rows: report.slice(0, MAX_ROWS) });
  if (!parts.length) return no('An XML file, but not a Tally voucher or trial balance export. In Tally, export the report as Excel');
  const cut = [rows, report].some((r) => r.length > MAX_ROWS);
  return done(name, parts, { type: rows.length ? 'ledger' : guessType(name, ''), missed: cut ? [`entries after the first ${MAX_ROWS.toLocaleString('en-IN')}`] : [] });
}

// ── JSON of the GST portal ───────────────────────────────────────────────────
function readJson(name: string, text: string): ReadResult {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return no('The JSON file is damaged'); }
  const o = (j && typeof j === 'object' ? ((j as { data?: unknown }).data ?? j) : {}) as Record<string, unknown>;
  const has = (...k: string[]) => k.some((x) => x in o);
  const what = has('sup_details', 'inter_sup', 'itc_elg') ? 'GSTR-3B' : has('docdata', 'itcsumm') ? 'GSTR-2B' : has('table4', 'table6', 'tbl4') ? 'GSTR-9'
    : has('audited_data') ? 'GSTR-9C' : has('b2b', 'b2cs', 'hsn', 'doc_issue') ? 'GSTR-1 or 2A' : null;
  const gstin = typeof o.gstin === 'string' ? o.gstin : null;
  const period = [o.fp, o.ret_period, o.rtnprd].find((v) => typeof v === 'string') as string | undefined;
  const r = done(name, [{ title: what ?? 'JSON', kind: 'text', text: text.slice(0, 400_000) }], { type: what ? 'gst_return' : null, missed: text.length > 400_000 ? ['the JSON after its first 4,00,000 characters'] : [] });
  return { ...r, parts: r.parts.map((p) => ({ ...p, title: [p.title, period, gstin].filter(Boolean).join(' ') })), gstins: gstin ? [gstin.toUpperCase()] : r.gstins };
}

// ── Word ─────────────────────────────────────────────────────────────────────
async function readDocx(name: string, bytes: Uint8Array): Promise<ReadResult> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return no('The Word file has a password or is damaged. Save a copy without the password and upload that'); }
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) return no('Not a Word file');
  const words = (x: string) => [...x.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br[^>]*\/>/g, '<w:t>\n</w:t>').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => (/^\s*$/.test(m[1]) ? m[1] : m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'))).join('');
  const paras = (x: string) => (x.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []).map(words).filter((t) => t.trim()).join('\n');
  const parts: PaperPart[] = [];
  const text = paras(xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, ''));
  if (text) parts.push({ title: 'Text', kind: 'text', text: text.slice(0, 400_000) });
  ([...(xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [])] as string[]).forEach((t, i) => {
    const rows = (t.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? []).map((r) => (r.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).map((c): PaperCell => paras(c) || null)).filter((r) => r.some(Boolean));
    if (rows.length) parts.push({ title: `Table ${i + 1}`, kind: 'table', rows });
  });
  const pictures = Object.keys(zip.files).filter((f) => /^word\/media\/.+\.(png|jpe?g|bmp|tiff?|gif)$/i.test(f)).length;
  return done(name, parts, { missed: pictures ? [`${pictures} picture${pictures === 1 ? '' : 's'} in the document`] : [] });
}

// ── PDF ──────────────────────────────────────────────────────────────────────
interface TextItem { str: string; transform: number[]; width: number }
/** A page's words in lines, left to right; a wide gap is a tab, so the columns of a table stay apart. */
export function pageLines(items: TextItem[]): string {
  const lines: Array<{ y: number; size: number; words: TextItem[] }> = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const y = it.transform[5];
    const size = Math.abs(it.transform[3]) || Math.abs(it.transform[1]) || 10;
    const line = lines.find((l) => Math.abs(l.y - y) < Math.min(l.size, size) * 0.5);
    if (line) line.words.push(it); else lines.push({ y, size, words: [it] });
  }
  return lines.sort((a, b) => b.y - a.y).map((l) => {
    let out = '', end = -Infinity;
    for (const w of l.words.sort((a, b) => a.transform[4] - b.transform[4])) {
      const gap = w.transform[4] - end;
      out += (out === '' ? '' : gap > l.size * 1.2 ? '\t' : gap > l.size * 0.15 ? ' ' : '') + w.str.trim();
      end = w.transform[4] + w.width;
    }
    return out;
  }).join('\n');
}
async function readPdf(name: string, bytes: Uint8Array): Promise<ReadResult> {
  const { getDocumentProxy } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try { pdf = await getDocumentProxy(bytes.slice()); } catch (e) {
    return no(/password/i.test(`${(e as Error).name} ${(e as Error).message}`) ? 'The PDF has a password. Save a copy without it and upload that' : 'The PDF is damaged or not a PDF');
  }
  const parts: PaperPart[] = [];
  const scans: number[] = [];
  const failed: number[] = [];
  const last = Math.min(pdf.numPages, MAX_PAGES);
  for (let n = 1; n <= last; n++) {
    try {
      const page = await pdf.getPage(n);
      const text = pageLines((await page.getTextContent()).items.filter((i): i is typeof i & TextItem => 'str' in i) as TextItem[]);
      if (text.replace(/\s/g, '').length < SCAN_CHARS) scans.push(n);
      else parts.push({ title: `Page ${n}`, kind: 'text', text });
      page.cleanup();
    } catch { failed.push(n); }
  }
  const missed = [
    ...(scans.length ? [`page${scans.length === 1 ? '' : 's'} ${pageWords(scans)} (scanned)`] : []),
    ...(failed.length ? [`page${failed.length === 1 ? '' : 's'} ${pageWords(failed)} (could not be read)`] : []),
    ...(pdf.numPages > last ? [`pages ${last + 1} to ${pdf.numPages} (only the first ${MAX_PAGES} are read)`] : []),
  ];
  await pdf.loadingTask.destroy();
  return done(name, parts, { missed, scanPages: scans, reason: !parts.length && scans.length ? SCAN_REASON : null });
}
export const SCAN_REASON = 'Scanned or a photo. Kept with the papers; its figures need a person';

// ── Any file ─────────────────────────────────────────────────────────────────
const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;
const isOld = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf; // .xls, .doc, or a locked .xlsx
const IMAGES = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'gif']);
const TALLY_BACKUP = /^(tbk\d*|\d{3}|tsf|900|001)$/;

export async function readPaper(name: string, bytes: Uint8Array): Promise<ReadResult> {
  const e = ext(name);
  if (!bytes.length) return no('The file is empty');
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return readPdf(name, bytes);
  if (IMAGES.has(e)) return { ...no(SCAN_REASON, guessType(name, '')), scanPages: [1] };
  if (e === 'pdf') return readPdf(name, bytes);
  if (e === 'docx') return readDocx(name, bytes);
  if (e === 'doc' || e === 'rtf') return no('An old Word file. Open it in Word, save it as .docx or PDF, and upload that');
  if (['xlsx', 'xlsm', 'xlsb', 'xls', 'ods'].includes(e)) {
    if (isZip(bytes) || isOld(bytes)) return readBook(name, bytes);
    // Many programs save a web page or plain text under an .xls name.
    return readBook(name, decode(bytes));
  }
  if (e === 'csv' || e === 'tsv') return readBook(name, decode(bytes));
  if (e === 'json') return readJson(name, decode(bytes));
  if (e === 'xml') return readTallyXml(name, decode(bytes));
  if (e === 'txt' || e === 'md') return done(name, [{ title: 'Text', kind: 'text', text: decode(bytes).slice(0, 400_000) }]);
  if (TALLY_BACKUP.test(e)) return no('A Tally backup or data file. Restore it in Tally on an office PC and read it from Books (Tally)');
  if (['rar', '7z', 'gz', 'tar'].includes(e)) return no('A packed file of another kind. Unpack it, or pack it as ZIP');
  return no('This kind of file cannot be read. It is kept with the papers');
}

/** The files of a ZIP, each read as its own paper; what is left out is named. */
export async function openZip(bytes: Uint8Array): Promise<{ files: Array<{ name: string; bytes: Uint8Array }>; missed: string[] } | { error: string }> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch (e) { return { error: /encrypt/i.test((e as Error).message) ? 'The ZIP has a password. Unpack it and upload the files' : 'The ZIP is damaged' }; }
  const files: Array<{ name: string; bytes: Uint8Array }> = [];
  const missed: string[] = [];
  let total = 0;
  for (const f of Object.values(zip.files)) {
    const base = f.name.split('/').pop() ?? '';
    if (f.dir || f.name.startsWith('__MACOSX/') || base.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(base)) continue;
    // The size the ZIP states, before unpacking: a small ZIP can unpack to fill the memory.
    const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (files.length >= MAX_ZIP_FILES || total + size > MAX_ZIP_BYTES) { missed.push(`${base} (the ZIP is too large)`); continue; }
    if (size > MAX_FILE_BYTES) { missed.push(`${base} (over 50 MB)`); continue; }
    if (ext(base) === 'zip') { missed.push(`${base} (a ZIP inside the ZIP)`); continue; }
    try { const b = await f.async('uint8array'); total += b.length; files.push({ name: base, bytes: b }); } catch { missed.push(`${base} (could not be unpacked)`); }
  }
  return { files, missed };
}

// Four portal registers GST Keeper had no pull for before extension 0.21.13:
// the Invoice Management System (IMS), TDS and TCS credit received, Part II of
// the Electronic Liability Register (demands), and the credit blocked by an
// officer under Rule 86A. The extension opens each page by the portal's own
// menu and saves what the page shows in gst_filed_returns (summary.rows and
// summary._meta, step newportal in extension/content.js); these builders only
// lay it out. The pulls were written from the portal's public manuals and not
// seen live, so until a pull of a kind has brought a good record the app says
// so before each Pull and wherever there is nothing to show.
import { supabase } from '@/integrations/supabase/client';
import type { ReportTable, RowTone } from './allClientsReports';
import { fyMonthsForKey, formatMonthLabel } from './allClientsReports';
import type { PullPlan } from '@/lib/reportRegistry';
import { newPullBlocked } from '@/lib/pullCoverage';
import { istToday } from '@/lib/itcReco/dates';

export type NewPull = 'IMS' | 'TDS_TCS_CREDIT' | 'LIABILITY_REG_2' | 'BLOCKED_CREDIT';

const KIND: Record<NewPull, { mode: string; label: string }> = {
  IMS: { mode: 'ims_pull', label: 'IMS inward invoices' },
  TDS_TCS_CREDIT: { mode: 'tdstcs_pull', label: 'TDS and TCS credit received' },
  LIABILITY_REG_2: { mode: 'liability2_pull', label: 'Liability Register Part II' },
  BLOCKED_CREDIT: { mode: 'blockedcredit_pull', label: 'Blocked credit (Rule 86A)' },
};

/** One record as the extension reads it; a field the portal did not show is empty or null. */
interface PortalRow {
  section?: string; gstin?: string; name?: string; docNo?: string; docDate?: string; docType?: string;
  action?: string; actionRaw?: string; form?: string; srcPeriod?: string; pos?: string; remarks?: string;
  value?: number | null; taxable?: number | null;
  igst?: number; cgst?: number; sgst?: number; cess?: number;
  interest?: number; penalty?: number; fee?: number; other?: number;
  date?: string; refNo?: string; demandId?: string; desc?: string; side?: string; stay?: string; officer?: string;
  total?: number | null; balance?: number | null;
}
interface PortalSummary {
  rows?: PortalRow[];
  _meta?: { asOn?: string; complete?: boolean; short?: string[]; noRecords?: boolean; range?: { from: string; to: string } | null; source?: string };
}
interface Held { period: string; status: string | null; summary: PortalSummary; pulledAt: string | null; laterFailure: string | null }

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (n: number) => Math.round(n * 100) / 100;
const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_');
const failedRe = /^PULL FAILED/i;

/** Whether any client's pull of this kind has ever brought a record: until then the pull is not confirmed on the live portal. */
export const pullConfirmed = async (kind: NewPull): Promise<boolean> => {
  const { data, error } = await supabase.from('gst_filed_returns').select('id')
    .eq('return_type', kind).eq('status', 'Pulled').limit(1);
  return !error && (data || []).length > 0;
};
const UNCONFIRMED = 'New pull: no live pull of this page has brought a record yet, so its first result is not confirmed. Compare it with the portal page.';

const fetchClient = async (clientId: string) => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return data || { id: clientId, name: 'Unknown', gstin: '' };
};

/** The figures held: of the period, or for the IMS (a list as it stands) the latest. Throws, in words, when there are none. */
const loadHeld = async (kind: NewPull, clientId: string, period: string | null, clientName: string): Promise<Held> => {
  let q = supabase.from('gst_filed_returns').select('period_month, status, summary, pulled_at, updated_at').eq('client_id', clientId).eq('return_type', kind);
  if (period) q = q.eq('period_month', period);
  const { data, error } = await q.order('updated_at', { ascending: false }).limit(24);
  if (error) throw error;
  const rows = data || [];
  const good = rows.filter((r) => Array.isArray((r.summary as PortalSummary | null)?.rows))
    .sort((a, b) => Date.parse(b.pulled_at || '') - Date.parse(a.pulled_at || ''))[0];
  const last = rows[0];
  if (!good) {
    const why = last && failedRe.test(last.status || '') ? ` The last Pull did not read it: ${(last.status || '').replace(/^PULL FAILED:\s*/i, '')}.` : '';
    const unsure = (await pullConfirmed(kind)) ? '' : ` ${UNCONFIRMED}`;
    throw new Error(`${KIND[kind].label} not pulled for ${clientName}${period ? ` (${formatMonthLabel(period)})` : ''}.${why} Click Pull.${unsure}`);
  }
  return {
    period: good.period_month, status: good.status, summary: good.summary as PortalSummary, pulledAt: good.pulled_at,
    laterFailure: last && failedRe.test(last.status || '') ? (last.status || '').replace(/^PULL FAILED:\s*/i, '') : null,
  };
};

/** The lines every one of these reports prints about how far its figures can be relied on. */
const reliability = (h: Held): { words: string[]; tone: RowTone } => {
  const m = h.summary._meta || {};
  const words: string[] = [];
  if (m.complete === false) words.push(`INCOMPLETE: ${(m.short || []).join('; ') || 'the pull did not read every record'}. Do not rely on the totals; Pull again.`);
  if (h.laterFailure) words.push(`The last Pull failed (${h.laterFailure}); the figures are those of the pull before it.`);
  if (m.noRecords) words.push('The portal shows no records.');
  if (m.source && m.source !== 'json') words.push('Some records were read from the table on the portal page, not from its data.');
  return { words, tone: m.complete === false || h.laterFailure ? 'warn' : 'good' };
};
const asOnWords = (iso: string | null | undefined): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' IST' : 'not known';
};

// ─────────────────── Invoice Management System ─────────────────────────────

const IMS_SECTION: Record<string, string> = {
  b2b: 'B2B invoices', b2ba: 'B2B invoices (amended)', dn: 'Debit notes', dna: 'Debit notes (amended)', cn: 'Credit notes', cna: 'Credit notes (amended)',
  eco: 'E-commerce 9(5)', ecoa: 'E-commerce 9(5) (amended)', isd: 'ISD', isda: 'ISD (amended)', impg: 'Import of goods', impga: 'Import of goods (amended)', other: 'Section not read',
};
const ACTIONS = ['No action', 'Pending', 'Accepted', 'Rejected', 'Not read'] as const;
const ACTION_TONE: Record<string, RowTone> = { Accepted: 'good', Rejected: 'bad', Pending: 'warn', 'No action': 'info', 'Not read': 'muted' };
/** A credit note reduces credit: its figures are shown negative whichever sign the portal prints. */
const imsSign = (section: string | undefined, v: number) => (section === 'cn' || section === 'cna' ? -Math.abs(v) : v);

export const buildImsReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const h = await loadHeld('IMS', clientId, null, client.name);
  const rel = reliability(h);
  const src = h.summary.rows || [];
  const actionOf = (r: PortalRow) => r.action || 'Not read';
  const tax = (r: PortalRow) => imsSign(r.section, num(r.igst)) + imsSign(r.section, num(r.cgst)) + imsSign(r.section, num(r.sgst)) + imsSign(r.section, num(r.cess));
  const rows: (string | number)[][] = src.map((r) => [
    IMS_SECTION[r.section || 'other'] ?? r.section ?? '', r.gstin || '', r.name || '', r.docNo || '', r.docDate || '', r.srcPeriod || '', r.form || '', actionOf(r),
    ...[r.taxable, r.igst, r.cgst, r.sgst, r.cess].map((v) => r2(imsSign(r.section, num(v)))),
    r.value === null || r.value === undefined ? '' : r2(imsSign(r.section, num(r.value))), r.remarks || '',
  ]);
  const rowTones: (RowTone | null)[] = src.map((r) => ACTION_TONE[actionOf(r)] ?? 'muted');
  const add = (i: number) => r2(rows.reduce((t, r) => t + num(r[i]), 0));
  if (rows.length) { rows.push(['TOTAL', '', '', '', '', '', '', '', add(8), add(9), add(10), add(11), add(12), '', '']); rowTones.push(null); }
  const secs = [...new Set(src.map((r) => r.section || 'other'))];
  const sumRows: (string | number)[][] = secs.map((s) => {
    const mine = src.filter((r) => (r.section || 'other') === s);
    return [IMS_SECTION[s] ?? s, mine.length, ...ACTIONS.map((a) => mine.filter((r) => actionOf(r) === a).length), r2(mine.reduce((t, r) => t + tax(r), 0))];
  });
  if (sumRows.length) sumRows.push(['TOTAL', ...Array.from({ length: 7 }, (_, i) => r2(sumRows.reduce((t, r) => t + num(r[i + 1]), 0)))]);
  const of = (a: string) => src.filter((r) => actionOf(r) === a);
  const taxOf = (l: PortalRow[]) => r2(l.reduce((t, r) => t + tax(r), 0));
  return {
    title: 'IMS: Inward Invoices and Action Taken',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   As on: ${asOnWords(h.summary._meta?.asOn || h.pulledAt)}${rel.words.length ? `   |   Note: ${rel.words.join(' ')}` : ''}`,
    headers: ['Section', 'Supplier GSTIN', 'Supplier Name', 'Document No.', 'Document Date', 'Supplier Return Period', 'Reported In', 'IMS Action', 'Taxable Value', 'IGST', 'CGST', 'SGST/UTGST', 'Cess', 'Document Value', 'Remarks'],
    rows, rowTones, toneColumn: 7,
    fileNameBase: `IMS_${fileSafe(client.name)}`,
    columnWidths: [24, 18, 30, 18, 13, 14, 11, 12, 15, 13, 13, 13, 11, 15, 24],
    pdfColumns: [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12],
    freezeColumns: 4, sheetName: 'IMS documents',
    kpis: [
      { label: 'Documents', value: src.length, note: h.summary._meta?.complete === false ? 'Incomplete' : 'As the portal lists them', tone: rel.tone },
      { label: 'No action', value: of('No action').length, note: `Tax ${taxOf(of('No action')).toLocaleString('en-IN')}; deemed accepted in GSTR-2B`, tone: 'info' },
      { label: 'Pending', value: of('Pending').length, note: `Tax ${taxOf(of('Pending')).toLocaleString('en-IN')}; kept out of GSTR-2B`, tone: of('Pending').length ? 'warn' : 'good' },
      { label: 'Rejected', value: of('Rejected').length, note: `Tax ${taxOf(of('Rejected')).toLocaleString('en-IN')}; no credit`, tone: of('Rejected').length ? 'bad' : 'good' },
    ],
    summary: {
      title: 'IMS by section and action', headers: ['Section', 'Documents', ...ACTIONS, 'Tax'], rows: sumRows, columnWidths: [30, 12, 12, 12, 12, 12, 12, 16],
      notes: ['The list is as it stood on the portal at the time of the pull; it is not kept month by month.', 'Credit notes are shown negative.', 'GST Keeper only reads the IMS: accept, reject or keep pending on the portal.', ...rel.words],
    },
  };
};

// ─────────────────── TDS and TCS credit received ───────────────────────────

const TDS_SECTION: Record<string, string> = { tds: 'TDS (GSTR-7)', tdsa: 'TDS amended (GSTR-7)', tcs: 'TCS (GSTR-8)', tcsa: 'TCS amended (GSTR-8)', other: 'TDS or TCS not read' };

export const buildTdsTcsCreditReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const h = await loadHeld('TDS_TCS_CREDIT', clientId, month, client.name);
  const rel = reliability(h);
  const src = h.summary.rows || [];
  const headTax = (r: PortalRow) => num(r.igst) + num(r.cgst) + num(r.sgst);
  const rows: (string | number)[][] = src.map((r) => [
    TDS_SECTION[r.section || 'other'] ?? r.section ?? '', r.gstin || '', r.name || '', r.srcPeriod || '', r.docNo || '', r.docDate || '', r.action || 'Not acted on or not read',
    r.taxable === null || r.taxable === undefined ? (r.value ?? '') : num(r.taxable), num(r.igst), num(r.cgst), num(r.sgst), r2(headTax(r)), r.remarks || '',
  ]);
  const rowTones: (RowTone | null)[] = src.map((r) => (r.action === 'Accepted' ? 'good' : r.action === 'Rejected' ? 'bad' : 'warn'));
  // An amended record states the revised figures, not a further credit: no total across the four lists.
  const secs = [...new Set(src.map((r) => r.section || 'other'))];
  const sumRows = secs.map((s) => {
    const mine = src.filter((r) => (r.section || 'other') === s);
    const add = (f: (r: PortalRow) => number) => r2(mine.reduce((t, r) => t + f(r), 0));
    return [TDS_SECTION[s] ?? s, mine.length, mine.filter((r) => r.action === 'Accepted').length, mine.filter((r) => r.action === 'Rejected').length, mine.filter((r) => !/^(Accepted|Rejected)$/.test(r.action || '')).length, add((r) => num(r.igst)), add((r) => num(r.cgst)), add((r) => num(r.sgst))];
  });
  const open = src.filter((r) => !/^(Accepted|Rejected)$/.test(r.action || ''));
  const orig = (k: string) => r2(src.filter((r) => r.section === k).reduce((t, r) => t + headTax(r), 0));
  return {
    title: 'TDS and TCS Credit Received',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   Pulled: ${asOnWords(h.pulledAt)}${rel.words.length ? `   |   Note: ${rel.words.join(' ')}` : ''}`,
    headers: ['Type', 'GSTIN of Deductor / Collector', 'Name', 'Period', 'Document No.', 'Document Date', 'Status', 'Taxable Value', 'IGST', 'CGST', 'SGST/UTGST', 'Total Credit', 'Remarks'],
    rows, rowTones, toneColumn: 6,
    fileNameBase: `TDS_TCS_Credit_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [22, 20, 30, 12, 18, 13, 22, 16, 13, 13, 13, 14, 24],
    pdfColumns: [0, 1, 2, 3, 6, 7, 8, 9, 10, 11],
    sheetName: 'TDS and TCS credit',
    kpis: [
      { label: 'TDS credit', value: orig('tds'), note: 'Before amendments' }, { label: 'TCS credit', value: orig('tcs'), note: 'Before amendments' },
      { label: 'Not yet accepted', value: open.length, note: `Credit ${r2(open.reduce((t, r) => t + headTax(r), 0)).toLocaleString('en-IN')}; reaches the cash ledger only once accepted and filed`, tone: open.length ? 'warn' : 'good' },
    ],
    summary: {
      title: 'By type and status', headers: ['Type', 'Records', 'Accepted', 'Rejected', 'Not acted on or not read', 'IGST', 'CGST', 'SGST/UTGST'], rows: sumRows, columnWidths: [28, 12, 12, 12, 22, 14, 14, 14],
      notes: ['An amended record gives the revised figures of an earlier one, so the types are not added together.', 'GST Keeper only reads this statement: accept, reject and file it on the portal.', ...rel.words],
    },
  };
};

// ─────────────────── Liability Register Part II, blocked credit ────────────

const yearHeld = async (kind: NewPull, clientId: string, anyMonth: string) => {
  const client = await fetchClient(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonth);
  const h = await loadHeld(kind, clientId, months[11], client.name);
  const range = h.summary._meta?.range;
  const rel = reliability(h);
  const subtitle = `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${fyLabel}${range ? ` (${range.from} to ${range.to})` : ''}   |   Pulled: ${asOnWords(h.pulledAt)}${rel.words.length ? `   |   Note: ${rel.words.join(' ')}` : ''}`;
  return { client, fyLabel, h, rel, subtitle, rows: h.summary.rows || [] };
};
const sideWords = (s: string | undefined) => (/^(dr|debit)$/i.test(s || '') ? 'Debit (payable)' : /^(cr|credit)$/i.test(s || '') ? 'Credit (paid)' : /^rd$/i.test(s || '') ? 'Reduction' : /^rf$/i.test(s || '') ? 'Refund adjusted' : s || '');

export const buildLiabilityPart2Report = async (clientId: string, anyMonth: string): Promise<ReportTable> => {
  const { client, fyLabel, h, rel, subtitle, rows: src } = await yearHeld('LIABILITY_REG_2', clientId, anyMonth);
  // Shown in the portal's own order; a running balance is never added up.
  const rows: (string | number)[][] = src.map((r) => [
    r.date || '', r.demandId || '', r.refNo || '', r.desc || '', sideWords(r.side), r.stay || '', num(r.igst), num(r.cgst), num(r.sgst), num(r.cess),
    num(r.interest), num(r.penalty), num(r.fee), num(r.other), r.balance ?? '',
  ]);
  const ids = [...new Set(src.map((r) => r.demandId).filter((x): x is string => !!x))];
  const dues = (l: PortalRow[], re: RegExp) => r2(l.filter((r) => re.test(sideWords(r.side))).reduce((t, r) => t + num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess) + num(r.interest) + num(r.penalty) + num(r.fee) + num(r.other), 0));
  const sumRows = ids.map((id) => {
    const l = src.filter((r) => r.demandId === id);
    return [id, l.length, dues(l, /^Debit/), dues(l, /^(Credit|Reduction|Refund)/), l.some((r) => /stay|^y/i.test(r.stay || '')) ? 'Yes' : ''];
  });
  return {
    title: 'Electronic Liability Register, Part II (Demands)', subtitle,
    headers: ['Date', 'Demand ID', 'Reference No.', 'Description', 'Entry', 'Stay', 'IGST Tax', 'CGST Tax', 'SGST/UTGST Tax', 'Cess', 'Interest', 'Penalty', 'Fee', 'Others', 'Balance'],
    rows, fileNameBase: `Liability_Register_Part_II_${fileSafe(client.name)}_${fileSafe(fyLabel)}`,
    columnWidths: [12, 20, 20, 34, 16, 10, 14, 14, 14, 12, 13, 13, 11, 11, 15], freezeColumns: 2, sheetName: 'Part II entries',
    kpis: [
      { label: 'Entries', value: src.length, tone: rel.tone }, { label: 'Demands', value: ids.length, note: 'With an entry in the year' },
      { label: 'Raised in the year', value: dues(src, /^Debit/), note: 'Tax, interest, penalty, fee and others' }, { label: 'Paid or reduced', value: dues(src, /^(Credit|Reduction|Refund)/) },
    ],
    summary: {
      title: 'By demand ID', headers: ['Demand ID', 'Entries', 'Raised', 'Paid or reduced', 'Stayed'], rows: sumRows, columnWidths: [24, 12, 18, 18, 12],
      notes: ['Only the entries of this financial year: a demand raised earlier and still open shows only what moved in the year.', `Status of the pull: ${h.status || '—'}.`, ...rel.words],
    },
  };
};

export const buildBlockedCreditReport = async (clientId: string, anyMonth: string): Promise<ReportTable> => {
  const { client, fyLabel, h, rel, subtitle, rows: src } = await yearHeld('BLOCKED_CREDIT', clientId, anyMonth);
  const tax = (r: PortalRow) => num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess);
  const rows: (string | number)[][] = src.map((r) => [
    r.date || '', r.refNo || '', r.action || 'Not read', r.desc || '', r.officer || '', num(r.igst), num(r.cgst), num(r.sgst), num(r.cess), r2(tax(r)), r.balance ?? '', r.remarks || '',
  ]);
  const rowTones: (RowTone | null)[] = src.map((r) => (r.action === 'Blocked' ? 'bad' : r.action === 'Unblocked' ? 'good' : 'muted'));
  const of = (a: string) => src.filter((r) => r.action === a);
  const sum = (l: PortalRow[]) => r2(l.reduce((t, r) => t + Math.abs(tax(r)), 0));
  return {
    title: 'Blocked Credit (Rule 86A)', subtitle,
    headers: ['Date', 'Reference No.', 'Status', 'Description', 'Officer', 'IGST', 'CGST', 'SGST/UTGST', 'Cess', 'Total', 'Balance', 'Remarks'],
    rows, rowTones, toneColumn: 2, fileNameBase: `Blocked_Credit_${fileSafe(client.name)}_${fileSafe(fyLabel)}`,
    columnWidths: [12, 20, 12, 36, 24, 14, 14, 14, 12, 15, 15, 26], sheetName: 'Blocked credit',
    kpis: [
      { label: 'Blocked in the year', value: sum(of('Blocked')), note: `${of('Blocked').length} entries`, tone: of('Blocked').length ? 'bad' : 'good' },
      { label: 'Unblocked in the year', value: sum(of('Unblocked')), note: `${of('Unblocked').length} entries` },
    ],
    summary: {
      title: 'Blocked and unblocked', headers: ['Status', 'Entries', 'IGST', 'CGST', 'SGST/UTGST', 'Cess'],
      rows: ['Blocked', 'Unblocked', ''].map((a) => { const l = src.filter((r) => (r.action || '') === a); const add = (f: (r: PortalRow) => number) => r2(l.reduce((t, r) => t + Math.abs(f(r)), 0)); return [a || 'Not read', l.length, add((r) => num(r.igst)), add((r) => num(r.cgst)), add((r) => num(r.sgst)), add((r) => num(r.cess))]; }).filter((r) => num(r[1]) > 0),
      columnWidths: [18, 12, 16, 16, 16, 14],
      notes: ['Only the entries of this financial year. Rule 86A(3): a restriction ceases one year after it was imposed.', `Status of the pull: ${h.status || '—'}.`, ...rel.words],
    },
  };
};

// ─────────────────── What a Pull fetches ───────────────────────────────────

/** The IMS as it stands now; a register once per FY picked; the TDS / TCS statement for each month picked not held in full. */
export const planNewPortalPull = (kind: NewPull) => async ({ clientId, periods, extVersion }: { clientId: string; periods: string[]; extVersion: string | null }): Promise<PullPlan> => {
  const { mode, label } = KIND[kind];
  const old = newPullBlocked(mode, extVersion);
  if (old) return { jobs: [], blocked: old };
  const [y, m] = istToday().split('-');
  const cap = Number(y) * 12 + Number(m);
  const idx = (p: string) => { const [mm, yy] = p.split('/').map(Number); return yy * 12 + mm; };
  const picked = [...new Set(periods.filter((p) => /^\d{2}\/\d{4}$/.test(p)))].sort((a, b) => idx(a) - idx(b));
  const notes: string[] = (await pullConfirmed(kind)) ? [] : [UNCONFIRMED];
  let months: string[];
  let what = label;
  if (kind === 'IMS') { months = [`${m}/${y}`]; what = `${label}, as they stand now`; }
  else if (kind === 'TDS_TCS_CREDIT') {
    const due = picked.filter((p) => idx(p) < cap);
    const { data } = due.length ? await supabase.from('gst_filed_returns').select('period_month, status').eq('client_id', clientId).eq('return_type', kind).in('period_month', due) : { data: [] };
    const have = new Set((data || []).filter((r) => /^Pulled/.test(r.status || '')).map((r) => r.period_month));
    const missing = due.filter((p) => !have.has(p));
    months = missing.length ? missing : due;
    if (!missing.length && due.length) notes.push('Every month picked is already pulled; pulling them again.');
    if (months.length) what = `${label} of ${months.map(formatMonthLabel).join(', ')}`;
  } else {
    // One month of each FY names the year; the FY has begun when its April has.
    const byFy = new Map(picked.filter((p) => idx(fyMonthsForKey(p).months[0]) <= cap).map((p) => [fyMonthsForKey(p).fyLabel, fyMonthsForKey(p).months[0]]));
    months = [...byFy.values()];
    if (months.length) what = `${label} of ${[...byFy.keys()].join(', ')}`;
  }
  if (!months.length) return { jobs: [], note: 'None of the periods picked can be pulled yet.' };
  return { jobs: [{ mode, periods: months, label: what }], ...(notes.length ? { note: notes.join(' ') } : {}) };
};

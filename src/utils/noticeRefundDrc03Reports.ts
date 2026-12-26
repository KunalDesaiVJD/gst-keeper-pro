// 8 reports across 3 categories — Notice & Order, Refund, DRC-03 — reading
// gst_notices / gst_refund_applications / gst_drc03_filings. All three now
// have working, portal-confirmed extension pulls (handleNotices / handleRefunds
// / handleDrc03 in content.js) including per-row PDF capture where the portal
// exposes one — Notices via GET /document/{docId}/{applnId} (no token, same
// pattern as the Registration Certificate), DRC-03 via the docId+eh flow.

import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { folderSignals, portalDate, type FolderItemLite } from '@/components/notices/reports/ledgerStatus';
import type { ReportTable } from './allClientsReports';
import { withNotes } from './pullState';
import { isoDateToDMY } from './formatDate';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

// ─────────────────── NOTICE & ORDER (2 reports) ───────────────────────────

// The portal merged its "Additional Notices and Orders" menu into "View Notice
// and Orders", whose list names a case's main notices only; the rest of the
// department's papers sit inside the case folders (gst_case_folder_items, read
// by the notices pull). So this report lists those: every notice,
// acknowledgement, intimation and order in a case folder whose reference is
// not in the client's list of notices.
const DEPARTMENT_SECTIONS: Record<string, string> = {
  NOTCE: 'Notice', NOTAC: 'Notice or acknowledgement', INTIM: 'Intimation', ORDRS: 'Order', CLOSR: 'Closure', CLSR: 'Closure',
  DRC7A: 'Demand order (DRC-07A)', PRCED: 'Proceeding', RTAUD: 'Audit',
};
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const words = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** What the portal calls a case folder paper, from its own record. */
const paperName = (raw: Obj): string => {
  const s = obj(raw.sdtls);
  const inner = Object.values(s).map(obj);
  const own = [s.tynotice, s.type, ...inner.flatMap((o) => [o.ordertype, o.type, o.tynotice]), raw.type].map(words).find(Boolean) ?? '';
  return own.replace(/^GST\s+/i, '');
};
const paperDue = (raw: Obj): string | null => {
  const s = obj(raw.sdtls);
  return [raw.duedt, s.duedate, ...Object.values(s).map(obj).flatMap((o) => [o.replyDuedt, o.duedt])].map(portalDate).find(Boolean) ?? null;
};

interface FolderPaper { id: string; case_id: string; folder_section: string | null; reference_number: string | null; raw_json: Json | null; attachments: Json }

export const buildAdditionalNoticesAndOrdersReport = async (clientId: string): Promise<ReportTable> => {
  const title = 'Additional Notices and Orders';
  const client = await fetchClient(clientId);
  const [papers, listed] = await Promise.all([
    fetchAllRows<FolderPaper>('gst_case_folder_items', 'id, case_id, folder_section, reference_number, raw_json, attachments',
      (q) => q.eq('client_id', clientId).is('deleted_at', null).order('id')),
    fetchAllRows<{ reference_number: string | null }>('gst_notices', 'reference_number',
      (q) => q.eq('client_id', clientId).is('deleted_at', null).order('id')),
  ]);
  const known = new Set(listed.map((r) => (r.reference_number ?? '').trim().toUpperCase()).filter(Boolean));
  const own = papers.filter((p) => DEPARTMENT_SECTIONS[(p.folder_section ?? '').toUpperCase()]);
  const more = own.filter((p) => !known.has((p.reference_number ?? '').trim().toUpperCase()));
  const lines = more.map((p) => {
    const raw = obj(p.raw_json);
    const files = (Array.isArray(p.attachments) ? p.attachments : []).map(obj).map((x) => words(x.url)).filter(Boolean);
    return { p, raw, date: portalDate(raw.refdt), files };
  }).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.p.case_id.localeCompare(b.p.case_id));

  if (lines.length === 0) {
    throw new Error(own.length
      ? `No additional notices or orders for ${client.name}: every department paper in its case folders (${own.length}) is already in View Notice and Orders.`
      : `No additional notices or orders on record for ${client.name}. The portal keeps them inside the case folders, and none is held for this client: use "Pull" on this report to read them, or see View Notice and Orders.`);
  }

  return {
    title,
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   The department's papers inside the portal's case folders that View Notice and Orders does not list, most recent first (${lines.length} of ${own.length} held)`,
    headers: ['Reference No.', 'Case ID', 'Type', 'Description', 'Issue Date', 'Due Date', 'Files', 'PDF'],
    rows: lines.map(({ p, raw, date, files }) => {
      const type = DEPARTMENT_SECTIONS[(p.folder_section ?? '').toUpperCase()];
      return [p.reference_number || '—', p.case_id || '—', type, paperName(raw) || type, isoDateToDMY(date), isoDateToDMY(paperDue(raw)), files.length, files[0] ?? '—'];
    }),
    fileNameBase: `${fileSafe(title)}_${fileSafe(client.name)}`,
    columnWidths: [18, 18, 20, 44, 12, 12, 8, 12],
  };
};

// "View Notice and Orders" is the active case-tracking one: on top of what
// the portal returns, staff log replies filed, orders received, and
// applications submitted, and set a manual Open/Closed status + priority
// flag — none of which the portal exposes for these rows. `status` from the
// portal itself is always null (confirmed against the real get/notices API),
// so the report's Status column now reads staff_status instead.
export const buildViewNoticesAndOrdersReport = async (clientId: string): Promise<ReportTable> => {
  const title = 'View Notice and Orders';
  const client = await fetchClient(clientId);
  const { data, error } = await supabase
    // notice_facts: the client's notices on record, without the types the firm
    // hides everywhere (Notice types; GSTR-3A since 7 Oct 2026).
    .from('notice_facts')
    // One literal (not '…' + '…'): concatenated strings type as plain `string`,
    // which the client cannot parse, so every column below read as an error type.
    .select('id, reference_number, case_id, notice_type, description, issue_date, due_date, extended_due_date, staff_status, priority, reply_ref_number, reply_date, order_number, order_date, submission_arn, submission_date, amount_of_demand, remarks, issued_by, financial_year, assign_to, pdf_url')
    .eq('client_id', clientId)
    .order('issue_date', { ascending: false });
  if (error) throw error;
  const rows = data || [];
  if (rows.length === 0) {
    throw new Error(`No ${title.toLowerCase()} on record for ${client.name}. Use "Pull" on this report to fetch it directly from the GST portal.`);
  }

  return {
    title,
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   All periods on record, most recent first`,
    headers: [
      'Reference No.', 'Case ID', 'Type', 'Description', 'Issue Date', 'Due Date', 'Extended Due Date', 'Status', 'Priority',
      'Reply Ref No.', 'Reply Date', 'Order No.', 'Order Date', 'Submission ARN', 'Submission Date',
      'Amount of Demand', 'Remarks', 'Issued By', 'Financial Year', 'Assign To', 'PDF',
    ],
    rows: rows.map((r) => [
      r.reference_number || '—', r.case_id || '—', r.notice_type || '—', r.description || '—',
      isoDateToDMY(r.issue_date), isoDateToDMY(r.due_date), isoDateToDMY(r.extended_due_date),
      r.staff_status || '—', r.priority || '—',
      r.reply_ref_number || '—', isoDateToDMY(r.reply_date), r.order_number || '—', isoDateToDMY(r.order_date),
      r.submission_arn || '—', isoDateToDMY(r.submission_date),
      r.amount_of_demand != null ? num(r.amount_of_demand) : '—', r.remarks || '—', r.issued_by || '—', r.financial_year || '—', r.assign_to || '—',
      r.pdf_url || '—',
    ]),
    rowIds: rows.map((r) => r.id),
    // Same client for every row here (single-client report) — lets the
    // Reference No. column link to the Additional Notice Folder page the
    // same way the firm-wide Notices — All Clients list does.
    clientIds: rows.map(() => clientId),
    fileNameBase: `${fileSafe(title)}_${fileSafe(client.name)}`,
    columnWidths: [16, 16, 16, 40, 12, 12, 14, 10, 8, 14, 12, 14, 12, 16, 14, 14, 24, 12, 12, 14, 12],
  };
};

// ─────────────────── REFUND (3 reports) ────────────────────────────────────

const REFUND_SELECT = 'arn, refund_type, source_ledger, filed_date, claimed_amount, sanctioned_amount, status, documents';
const REFUND_HEADERS = ['ARN', 'Refund Type', 'Source Ledger', 'Filed Date', 'Claimed Amount', 'Sanctioned Amount', 'Sanctioned As Per', 'Status', 'Documents'];
const REFUND_WIDTHS = [18, 34, 26, 12, 16, 18, 24, 24, 12];
const NOT_READ = 'Not read';

/** The portal's refund type codes (RFD-01), in words. */
const REFUND_TYPE: Record<string, string> = {
  EXPWP: 'Export with payment of tax', EXPWOP: 'Export without payment of tax (ITC)', INVITC: 'Inverted duty structure (ITC)',
  EXBCL: 'Excess balance in the cash ledger', XSPAY: 'Excess payment of tax', ASSORD: 'On an assessment, appeal or other order', ANYOTH: 'Any other',
};
const refundTypeWords = (t: string | null): string => (t ? (REFUND_TYPE[t] ? `${REFUND_TYPE[t]} (${t})` : t) : '—');

/** The ledger the claim is debited from; by the form's own design for three types, else not said by the portal. */
const LEDGER_OF_TYPE: Record<string, 'ITC' | 'Cash'> = { EXBCL: 'Cash', EXPWOP: 'ITC', INVITC: 'ITC' };
const ledgerOf = (r: { source_ledger: string | null; refund_type: string | null }): { ledger: 'ITC' | 'Cash' | null; words: string } => {
  const read = (r.source_ledger ?? '').trim();
  if (read) return { ledger: /cash/i.test(read) ? 'Cash' : /itc|credit/i.test(read) ? 'ITC' : null, words: read };
  const by = LEDGER_OF_TYPE[r.refund_type ?? ''] ?? null;
  return { ledger: by, words: by ? `${by} (by refund type)` : NOT_READ };
};

interface RefundDocument { tab: string; label: string; url: string; }
interface RefundRecord {
  arn: string | null; refund_type: string | null; source_ledger: string | null; filed_date: string | null;
  claimed_amount: number | null; sanctioned_amount: number | null; status: string | null; documents: Json | null;
}
interface RefundLine { r: RefundRecord; sanctioned: number | null; per: string }

/**
 * The client's refunds, each with its sanctioned amount: the portal's refund
 * list where it gives one, else the figures of the sanction order (RFD-06) in
 * the refund's case folder. Neither held: not read, never nil.
 */
const loadRefunds = async (clientId: string): Promise<RefundLine[]> => {
  const [rows, items] = await Promise.all([
    fetchAllRows<RefundRecord>('gst_refund_applications', REFUND_SELECT,
      (q) => q.eq('client_id', clientId).is('deleted_at', null).order('filed_date', { ascending: false }).order('id')),
    fetchAllRows<FolderItemLite>('gst_case_folder_items', 'client_id, case_id, folder_section, reference_number, raw_json',
      (q) => q.eq('client_id', clientId).is('deleted_at', null).order('id')),
  ]);
  const byCase = new Map<string, FolderItemLite[]>();
  items.forEach((i) => { const k = String(i.case_id ?? ''); byCase.set(k, [...(byCase.get(k) ?? []), i]); });
  return rows.map((r) => {
    if (r.sanctioned_amount !== null) return { r, sanctioned: num(r.sanctioned_amount), per: 'Refund application' };
    const order = folderSignals(byCase.get(r.arn ?? '') ?? []).order?.figures ?? null;
    return order ? { r, sanctioned: order.sanctioned, per: 'Sanction order (RFD-06)' } : { r, sanctioned: null, per: '—' };
  });
};

// One representative link (the first captured document) so the on-screen
// preview's generic isUrl() cell renderer picks it up as a clickable "View"
// automatically — the full {tab, label, url} breakdown per application
// lives in the `documents` jsonb column itself for anything that needs all
// of them, not just this report's flat table.
const refundTable = (lines: RefundLine[]): { rows: (string | number)[][]; note: string | null } => {
  const rows: (string | number)[][] = lines.map(({ r, sanctioned, per }) => {
    const docs = (Array.isArray(r.documents) ? r.documents : []) as unknown as RefundDocument[];
    // Cell must be a bare URL (or '—'): text after it would end up in the link.
    return [
      r.arn || '—', refundTypeWords(r.refund_type), ledgerOf(r).words, isoDateToDMY(r.filed_date),
      r.claimed_amount === null ? NOT_READ : num(r.claimed_amount), sanctioned ?? NOT_READ, per, r.status || '—', docs[0]?.url ?? '—',
    ];
  });
  const claimed = lines.filter((l) => l.r.claimed_amount !== null), sanc = lines.filter((l) => l.sanctioned !== null);
  rows.push(['', 'TOTAL', '', '',
    claimed.length ? claimed.reduce((a, l) => a + num(l.r.claimed_amount), 0) : NOT_READ,
    sanc.length ? sanc.reduce((a, l) => a + num(l.sanctioned), 0) : NOT_READ, '', '', '']);
  // "Granted" and not read: the figures a reader would miss.
  const missing = lines.filter((l) => l.sanctioned === null && /sanction/i.test(l.r.status ?? '')).length;
  return { rows, note: missing ? `the sanctioned amount of ${missing} refund${missing === 1 ? '' : 's'} the portal shows as sanctioned was not read, so the total of that column is short: open ${missing === 1 ? 'its' : 'their'} RFD-06` : null };
};

export const buildRefundFiledOnPortalReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const lines = await loadRefunds(clientId);
  if (lines.length === 0) {
    throw new Error(`No refund applications on record for ${client.name}. Use Pull to fetch it from the portal.`);
  }
  const { rows, note } = refundTable(lines);
  return {
    title: 'Refund Filed On Portal',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   All periods on record, most recent first   |   "${NOT_READ}" means the portal's record held here does not give the figure, not that it is nil`, [note]),
    headers: REFUND_HEADERS,
    rows,
    fileNameBase: `Refund_Filed_On_Portal_${fileSafe(client.name)}`,
    columnWidths: REFUND_WIDTHS,
  };
};

const buildRefundByLedgerReport = async (clientId: string, ledger: 'ITC' | 'Cash', title: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const all = await loadRefunds(clientId);
  const lines = all.filter((l) => ledgerOf(l.r).ledger === ledger);
  const unknown = all.filter((l) => ledgerOf(l.r).ledger === null).length;
  const others = unknown ? `${unknown} other refund${unknown === 1 ? '' : 's'} of types that do not say which ledger they are paid from ${unknown === 1 ? 'is' : 'are'} only in Refund Filed On Portal` : null;
  if (lines.length === 0) {
    throw new Error(all.length
      ? `No refund claimed from the ${ledger} ledger for ${client.name}, out of ${all.length} on record${others ? ` (${others})` : ''}.`
      : `No refund applications on record for ${client.name}. Use Pull (on "Refund Filed On Portal") to fetch it from the portal.`);
  }
  const { rows, note } = refundTable(lines);
  return {
    title,
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Refunds claimed from the ${ledger} ledger, most recent first   |   Where the portal's record does not name the ledger it is taken from the refund type: excess balance is the cash ledger; export without payment and inverted duty are the credit ledger`, [note, others]),
    headers: REFUND_HEADERS,
    rows,
    fileNameBase: `${fileSafe(title)}_${fileSafe(client.name)}`,
    columnWidths: REFUND_WIDTHS,
  };
};

export const buildRefundClaimedFromItcLedgerReport = (clientId: string) => buildRefundByLedgerReport(clientId, 'ITC', 'Refund Claimed From ITC Ledger');
export const buildRefundClaimedFromCashLedgerReport = (clientId: string) => buildRefundByLedgerReport(clientId, 'Cash', 'Refund Claimed From Cash Ledger');

// ─────────────────── DRC-03 (3 reports) ────────────────────────────────────

const DRC03_FULL_SELECT = 'arn, cause_of_payment, filed_date, period_from, period_to, financial_year, section, taxable_value, igst_amount, cgst_amount, sgst_amount, cess_amount, interest_amount, late_fee_amount, penalty_amount, cash_amount, credit_amount, status, pdf_url';

const DRC03_FULL_HEADERS = [
  'ARN', 'Cause of Payment', 'Section', 'FY', 'Filed Date', 'Period',
  'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Interest', 'Late Fee', 'Penalty',
  'Cash Amount', 'Credit Amount', 'Status', 'PDF',
];
const DRC03_FULL_WIDTHS = [18, 30, 10, 10, 12, 18, 14, 12, 12, 12, 10, 12, 12, 12, 14, 14, 16, 30];

// Every DRC-03 report row, in the shared column order above. cash/credit
// amounts follow the extension's documented limitation: a line whose ldgrut
// was the unsplittable "Cash/Credit" lands entirely in cash_amount, so
// credit_amount can understate DRC-03s that were part of a split payment.
const drc03Row = (r: {
  arn: string | null; cause_of_payment: string | null; section: string | null; financial_year: string | null;
  filed_date: string | null; period_from: string | null; period_to: string | null;
  taxable_value: number | null; igst_amount: number | null; cgst_amount: number | null; sgst_amount: number | null;
  cess_amount: number | null; interest_amount: number | null; late_fee_amount: number | null; penalty_amount: number | null;
  cash_amount: number | null; credit_amount: number | null; status: string | null; pdf_url: string | null;
}): (string | number)[] => [
  r.arn || '—', r.cause_of_payment || '—', r.section || '—', r.financial_year || '—',
  isoDateToDMY(r.filed_date), `${isoDateToDMY(r.period_from)} to ${isoDateToDMY(r.period_to)}`,
  num(r.taxable_value), num(r.igst_amount), num(r.cgst_amount), num(r.sgst_amount), num(r.cess_amount),
  num(r.interest_amount), num(r.late_fee_amount), num(r.penalty_amount),
  num(r.cash_amount), num(r.credit_amount), r.status || '—', r.pdf_url || '—',
];

export const buildDrc03FiledOnPortalReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { data, error } = await supabase
    .from('gst_drc03_filings')
    .select(DRC03_FULL_SELECT)
    .eq('client_id', clientId).is('deleted_at', null)
    .order('filed_date', { ascending: false });
  if (error) throw error;
  const rows = data || [];
  if (rows.length === 0) {
    throw new Error(`No DRC-03 filings on record for ${client.name}. Click Pull to fetch them from the portal; when the last pull found none, there are none to show.`);
  }

  let totTaxable = 0, totIgst = 0, totCgst = 0, totSgst = 0, totCess = 0, totIntr = 0, totFee = 0, totPnlty = 0, totCash = 0, totCredit = 0;
  const tableRows: (string | number)[][] = rows.map((r) => {
    totTaxable += num(r.taxable_value); totIgst += num(r.igst_amount); totCgst += num(r.cgst_amount); totSgst += num(r.sgst_amount);
    totCess += num(r.cess_amount); totIntr += num(r.interest_amount); totFee += num(r.late_fee_amount); totPnlty += num(r.penalty_amount);
    totCash += num(r.cash_amount); totCredit += num(r.credit_amount);
    return drc03Row(r);
  });
  tableRows.push(['', 'TOTAL', '', '', '', '', totTaxable, totIgst, totCgst, totSgst, totCess, totIntr, totFee, totPnlty, totCash, totCredit, '', '']);

  return {
    title: 'DRC-03 Filed On Portal',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   All periods on record, most recent first`,
    headers: DRC03_FULL_HEADERS,
    rows: tableRows,
    fileNameBase: `DRC03_Filed_On_Portal_${fileSafe(client.name)}`,
    columnWidths: DRC03_FULL_WIDTHS,
  };
};

const buildDrc03VoluntaryPaymentReport = async (clientId: string, head: 'cash' | 'credit', title: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const column = head === 'cash' ? 'cash_amount' : 'credit_amount';
  const { data, error } = await supabase
    .from('gst_drc03_filings')
    .select(DRC03_FULL_SELECT)
    .eq('client_id', clientId).gt(column, 0).is('deleted_at', null)
    .order('filed_date', { ascending: false });
  if (error) throw error;
  const rows = data || [];
  if (rows.length === 0) {
    throw new Error(`No voluntary DRC-03 payments from the ${head} ledger on record for ${client.name}. Click Pull to fetch them from the portal; when the last pull found none, there are none to show.`);
  }

  let totTaxable = 0, totIgst = 0, totCgst = 0, totSgst = 0, totCess = 0, totIntr = 0, totFee = 0, totPnlty = 0, totCash = 0, totCredit = 0;
  const tableRows: (string | number)[][] = rows.map((r) => {
    totTaxable += num(r.taxable_value); totIgst += num(r.igst_amount); totCgst += num(r.cgst_amount); totSgst += num(r.sgst_amount);
    totCess += num(r.cess_amount); totIntr += num(r.interest_amount); totFee += num(r.late_fee_amount); totPnlty += num(r.penalty_amount);
    totCash += num(r.cash_amount); totCredit += num(r.credit_amount);
    return drc03Row(r);
  });
  tableRows.push(['', 'TOTAL', '', '', '', '', totTaxable, totIgst, totCgst, totSgst, totCess, totIntr, totFee, totPnlty, totCash, totCredit, '', '']);

  return {
    title,
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Voluntary DRC-03 payments discharged from the ${head === 'cash' ? 'Cash' : 'Credit'} ledger`,
    headers: DRC03_FULL_HEADERS,
    rows: tableRows,
    fileNameBase: `${fileSafe(title)}_${fileSafe(client.name)}`,
    columnWidths: DRC03_FULL_WIDTHS,
  };
};

export const buildDrc03VoluntaryCashLedgerReport = (clientId: string) => buildDrc03VoluntaryPaymentReport(clientId, 'cash', 'Voluntary Payment Of Cash Ledger');
export const buildDrc03VoluntaryCreditLedgerReport = (clientId: string) => buildDrc03VoluntaryPaymentReport(clientId, 'credit', 'Voluntary Payment Of Credit Ledger');

// 4 more reports: Credit and Liability Statement (from the filed GSTR-3B),
// Taxpayer Information, Registration Certificate and Challan Summary (from the
// extension's pulls: gst_taxpayer_profile, gst_challans).

import { supabase } from '@/integrations/supabase/client';
import type { ReportTable } from './allClientsReports';
import { fyMonthsForKey, formatMonthLabel } from './allClientsReports';
import { FILED_ROW_OPTIONAL, type FiledReturnRow, type Gstr3bSummary } from './filedReturnReports';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { selectOptional } from '@/lib/optionalColumns';
import { istDay, stateWords, withNotes } from './pullState';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

// ─────────────────── Credit and Liability Statement ───────────────────────

export const buildCreditAndLiabilityStatementReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { data: filedRows, error } = await selectOptional('gst_filed_returns', 'period_month, summary, status, arn, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns').select(cols).eq('client_id', clientId).eq('return_type', 'GSTR3B').in('period_month', months));
  if (error) throw error;
  const held = (filedRows || []) as unknown as (FiledReturnRow & { period_month: string })[];
  const byMonth = new Map(held.map((r) => [r.period_month, r.summary as Gstr3bSummary]));
  const notes = months.map((m) => stateWords(held.find((r) => r.period_month === m), `GSTR-3B of ${formatMonthLabel(m)}`));

  let totLiab = 0, totItc = 0, totCash = 0, pulled = 0;
  const rows: (string | number)[][] = months.map((m) => {
    const s = byMonth.get(m);
    if (!s || Object.keys(s).length === 0) return [formatMonthLabel(m), 'NOT PULLED', '', ''];
    pulled++;
    const sup = s.sup_details || {};
    // 3.1(a) + 3.1(b) + 3.1(d): 3.1(b) carries the IGST on exports and SEZ supplies with payment.
    // With cess, which the ITC set off and the cash paid carry too.
    const liab = [sup.osup_det, sup.osup_zero, sup.isup_rev]
      .reduce((a, h) => a + num(h?.iamt) + num(h?.camt) + num(h?.samt) + num(h?.csamt), 0);
    const itc = num(s.tt_val?.tt_itc_pd);
    const cash = num(s.tt_val?.tt_csh_pd);
    totLiab += liab; totItc += itc; totCash += cash;
    return [formatMonthLabel(m), liab, itc, cash];
  });
  rows.push(['TOTAL — ' + fyLabel, totLiab, totItc, totCash]);

  return {
    title: 'Credit And Liability Statement',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   As filed on the portal's GSTR-3B for each month (${pulled}/${months.length} months pulled — the rest show NOT PULLED). "ITC Set Off" and "Paid in Cash" are the return's own as-filed aggregate figures — the portal doesn't expose which ITC head funded which liability head, so a per-head Rule 88A allocation isn't shown (see GSTR 3B Offset Summary for the same caveat). Total Liability is 3.1(a) + 3.1(b) + 3.1(d), cess included.`, notes),
    headers: ['Month', 'Total Liability', 'ITC Set Off (as filed)', 'Paid in Cash (as filed)'],
    rows,
    fileNameBase: `Credit_Liability_Statement_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    columnWidths: [14, 16, 18, 18],
  };
};

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
/** "05/08/2026" or "2026-08-05…" → "2026-08-05"; '' for anything else. */
const isoOf = (v: unknown): string => {
  const s = str(v);
  const m = /^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
};
/** One additional place: its address (written out, or in the portal's parts) and what it is used for. */
const placeOf = (p: unknown): string => {
  if (!p || typeof p !== 'object') return str(p);
  const o = p as Record<string, unknown>;
  const a = o.addr ?? o.adr;
  const address = a && typeof a === 'object'
    ? ['flno', 'bno', 'bnm', 'st', 'loc', 'city', 'dst', 'stcd', 'pncd'].map((k) => str((a as Record<string, unknown>)[k])).filter(Boolean).join(', ')
    : str(a);
  const use = Array.isArray(o.ntr) ? o.ntr.map(str).join(', ') : str(o.ntr);
  return [address, use && `(${use})`].filter(Boolean).join(' ');
};

// ─────────────────── Taxpayer Information ──────────────────────────────────

export const buildTaxpayerInformationReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { data, error } = await supabase
    .from('gst_taxpayer_profile')
    .select('legal_name, trade_name, constitution_of_business, registration_date, jurisdiction_state, jurisdiction_centre, principal_place_address, aadhaar_authentication_status, gstin_status, cancellation_date, profile_json, pulled_at')
    .eq('client_id', clientId).maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error(`No portal taxpayer profile on record for ${client.name}. Use "Pull" on this report to fetch it from the GST portal.`);
  }

  const j = (data.profile_json && typeof data.profile_json === 'object' && !Array.isArray(data.profile_json) ? data.profile_json : {}) as Record<string, unknown>;
  const status = data.gstin_status || str(j.sts);
  const cancelled = data.cancellation_date || isoOf(j.canclDt) || isoOf(j.cxdt);
  const places = Array.isArray(j.adadr) ? j.adadr.map(placeOf).filter(Boolean) : null;

  const rows: (string | number)[][] = [
    ['Legal Name', data.legal_name || '—'],
    ['Trade Name', data.trade_name || '—'],
    ['GSTIN', client.gstin || '—'],
    ['GSTIN Status', status || 'Not read'],
    ['Cancellation Date', cancelled || (/cancel/i.test(status) ? 'Not read' : 'Not cancelled')],
    ['Taxpayer Type', str(j.dty) || 'Not read'],
    ['Constitution of Business', data.constitution_of_business || '—'],
    ['Registration Date', data.registration_date || '—'],
    ['State Jurisdiction', data.jurisdiction_state || '—'],
    ['Centre Jurisdiction', data.jurisdiction_centre || '—'],
    ['Principal Place of Business', data.principal_place_address || '—'],
    ...(places === null
      ? [['Additional Places of Business', 'Not in the profile pulled']]
      : places.length ? places.map((p, i) => [`Additional Place of Business ${i + 1}`, p]) : [['Additional Places of Business', 'None']]),
    ['Nature of Business', Array.isArray(j.nba) ? j.nba.map(str).filter(Boolean).join(', ') || '—' : 'Not read'],
    ['Aadhaar Authentication Status', data.aadhaar_authentication_status || '—'],
  ];

  return {
    title: 'Taxpayer Information',
    subtitle: `Client: ${client.name}   |   As on the GST portal when last pulled${istDay(data.pulled_at) ? ` (${istDay(data.pulled_at)})` : ''}`,
    headers: ['Field', 'Value'],
    rows,
    fileNameBase: `Taxpayer_Information_${fileSafe(client.name)}`,
    columnWidths: [30, 50],
  };
};

// ─────────────────── Download Registration Certificate ────────────────────
// Not a tabular report by nature — the portal artifact is a PDF. This
// report surfaces whatever's on record as a one-row pointer rather than
// pretending to render the certificate itself.

export const buildRegistrationCertificateReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { data, error } = await supabase
    .from('gst_taxpayer_profile')
    .select('legal_name, registration_date, registration_certificate_url')
    .eq('client_id', clientId).maybeSingle();
  if (error) throw error;
  if (!data || !data.registration_certificate_url) {
    throw new Error(`No Registration Certificate on record for ${client.name}. Use "Pull" on this report to fetch it from the GST portal.`);
  }

  return {
    title: 'Registration Certificate',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}`,
    headers: ['Legal Name', 'Registration Date', 'Certificate URL'],
    rows: [[data.legal_name || '—', data.registration_date || '—', data.registration_certificate_url]],
    fileNameBase: `Registration_Certificate_${fileSafe(client.name)}`,
    columnWidths: [30, 16, 60],
  };
};

// ─────────────────── Challan Summary Report ────────────────────────────────

interface ChallanRow {
  cpin: string | null; challan_date: string | null; payment_mode: string | null; status: string | null;
  total_amount: number | null; cgst_amount: number | null; sgst_amount: number | null; igst_amount: number | null; cess_amount: number | null;
}

/**
 * The portal's status of a challan in words. Only the codes whose meaning is
 * certain are named: a single letter the portal does not explain is shown as
 * the code it is, never guessed at.
 */
export const challanStatus = (status: string | null | undefined): string => {
  const s = (status ?? '').trim();
  const known: Record<string, string> = { PAID: 'Paid', FAILED: 'Failed', EXPIRED: 'Expired', INITIATED: 'Initiated', 'NOT PAID': 'Not paid' };
  if (!s) return 'Not read';
  return known[s.toUpperCase()] ?? (/^[A-Z]{1,3}$/.test(s) ? `Code ${s} (not known)` : s);
};

export const buildChallanSummaryReport = async (clientId: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const rows = await fetchAllRows<ChallanRow>('gst_challans',
    'cpin, challan_date, payment_mode, total_amount, cgst_amount, sgst_amount, igst_amount, cess_amount, status',
    (q) => q.eq('client_id', clientId).order('challan_date', { ascending: false }).order('id'));
  if (rows.length === 0) {
    throw new Error(`No challans on record for ${client.name}. Click Pull to fetch them from the portal; when the last pull found none, there are none to show.`);
  }

  let tot = 0, paid = 0, paidCount = 0;
  const tableRows: (string | number)[][] = rows.map((r) => {
    const status = challanStatus(r.status);
    tot += num(r.total_amount);
    if (status === 'Paid') { paid += num(r.total_amount); paidCount += 1; }
    return [r.cpin || '—', r.challan_date || '—', r.payment_mode || '—', num(r.cgst_amount), num(r.sgst_amount), num(r.igst_amount), num(r.cess_amount), num(r.total_amount), status];
  });
  tableRows.push(['', '', 'TOTAL', '', '', '', '', tot, '']);

  return {
    title: 'Challan Summary Report',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   All challans on record, most recent first   |   Paid: ${paid.toLocaleString('en-IN', { minimumFractionDigits: 2 })} in ${paidCount} of ${rows.length} challans; the TOTAL counts every challan, paid or not`,
    headers: ['CPIN', 'Challan Date', 'Payment Mode', 'CGST', 'SGST', 'IGST', 'Cess', 'Total Amount', 'Status'],
    rows: tableRows,
    fileNameBase: `Challan_Summary_${fileSafe(client.name)}`,
    columnWidths: [16, 12, 14, 14, 14, 14, 12, 16, 22],
  };
};

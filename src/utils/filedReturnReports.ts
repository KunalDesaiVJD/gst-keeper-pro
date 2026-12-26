// GSTR-3B / GSTR-1 / GSTR-2B "as filed on the portal" — reads gst_filed_returns,
// populated by the extension's direct JSON-API pulls (content.js
// handleGstr3bPull/handleGstr1Pull/handleGstr2bPull; see CLAUDE.md context on
// why these exist as a separate table from the app's own computed drafts).
// One row per client+period_month+return_type; `summary` is the raw portal
// JSON, flattened here into a display table rather than modelled field-by-
// field, since the portal's own section/head names are already the
// authoritative labels a reviewer would expect to see.

import { supabase } from '@/integrations/supabase/client';
import { selectOptional } from '@/lib/optionalColumns';
import { fetchFilingSourceTexts } from '@/lib/filingPull';
import type { ReportTable } from './allClientsReports';
import { docsFrom2B } from '@/lib/itcReco/sources';
import { OFFSET_LABEL } from './gstr2bInvoiceSheets';
import { portalDate, summaryCheckWords, twoBLines, type TwoBLine } from './gstr2bLines';
import { gstinInside, stateWords, withNotes, wrongGstinWords } from './pullState';
import { GST_STATE_CODES } from './gstr1ManualBuild';
import { formatMonthLabel } from './allClientsReports';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

export interface FiledReturnRow {
  arn: string | null;
  filed_date: string | null;
  status: string | null;
  summary: Record<string, unknown>;
  updated_at?: string | null;
  pulled_at?: string | null;
  /** The last pull that failed, kept beside the figures of the one before it (absent on an older database). */
  last_error?: string | null;
  last_error_at?: string | null;
}

// Loose shapes for the pieces of each portal JSON blob this file actually
// reads — the raw payloads carry far more than this (amendment sections,
// checksums, IRNs…), so these are deliberately partial, not a full model.
export interface HeadAmt { txval?: number; iamt?: number; camt?: number; samt?: number; csamt?: number; tx?: number; }
export interface TypedAmt extends HeadAmt { ty?: string; }
export interface PosAmt { pos?: string | number; txval?: number; iamt?: number }
export interface Gstr3bSummary {
  /** Table 3.1.1, supplies u/s 9(5): (i) reported by the operator, (ii) by the supplier through one. */
  eco_dtls?: { eco_sup?: HeadAmt; eco_reg_sup?: HeadAmt };
  /** Table 3.2, by place of supply. */
  inter_sup?: { unreg_details?: PosAmt[]; comp_details?: PosAmt[]; uin_details?: PosAmt[] };
  /** Table 5, value of inward supplies carrying no credit. */
  inward_sup?: { isup_details?: { ty?: string; inter?: number; intra?: number }[] };
  sup_details?: { osup_det?: HeadAmt; osup_zero?: HeadAmt; osup_nil_exmp?: HeadAmt; osup_nongst?: HeadAmt; isup_rev?: HeadAmt };
  itc_elg?: { itc_avl?: TypedAmt[]; itc_rev?: TypedAmt[]; itc_inelg?: TypedAmt[]; itc_net?: HeadAmt };
  intr_ltfee?: { intr_details?: HeadAmt; ltfee_details?: HeadAmt };
  tt_val?: { tt_csh_pd?: number; tt_itc_pd?: number; tt_pay?: number };
}
export interface Gstr1Section {
  sec_nm?: string; ttl_rec?: number;
  /** The TAXABLE value, despite the name (GSTN's RETSUM naming): read it through gstr1Taxable. */
  ttl_tax?: number;
  /** The INVOICE value (taxable value plus tax), despite the name: read it through gstr1InvoiceValue. */
  ttl_val?: number;
  ttl_igst?: number; ttl_cgst?: number; ttl_sgst?: number; ttl_cess?: number;
  /** NIL (Table 8) carries these three amounts instead of ttl_tax / ttl_val. */
  ttl_nilsup_amt?: number; ttl_expt_amt?: number; ttl_ngsup_amt?: number;
  /** DOC_ISSUE (Table 13): counts of documents, not values. */
  ttl_doc_issued?: number; ttl_doc_cancelled?: number; net_doc_issued?: number;
  /**
   * CDNR, CDNUR, EXP (and their amendments) carry their parts here: CDNR's
   * named by sec_nm (CDNR_4A, CDNR_4B, CDNR_6C, CDNR_SEZWP, CDNR_SEZWOP),
   * CDNUR's and EXP's by typ (B2CL, EXPWP, EXPWOP). B2B's parts are sections of
   * their own (B2B_4A, B2B_4B, B2B_6C, B2B_SEZWP, B2B_SEZWOP).
   */
  sub_sections?: Gstr1Section[];
  typ?: string;
}
export interface Gstr1Summary { sec_sum?: Gstr1Section[]; }

// GSTR-1's section summaries (api/gstr1/summary, GSTN's RETSUM shape) name
// their two values the other way round from what the words suggest: ttl_tax
// is the total TAXABLE value and ttl_val the total INVOICE value, taxable
// value plus tax. Checked on the stored pulls (October 2026): on TTL_LIAB
// and EXP, ttl_val is ttl_tax plus the tax heads to the rupee (an export with
// payment: 1,180 = 1,000 + IGST 180), and the HSN rows carry ttl_tax with
// ttl_val 0. Reports used to print ttl_val under
// "Taxable Value", so GSTR-3B vs GSTR-1 showed a "variance" equal to the tax
// on every month the two returns agreed. Every report that prints a GSTR-1
// taxable value reads it through gstr1Taxable for that reason.
const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const r2 = (v: number): number => Math.round(v * 100) / 100;
const nilTable = (sec: Gstr1Section): number | null =>
  present(sec.ttl_nilsup_amt) || present(sec.ttl_expt_amt) || present(sec.ttl_ngsup_amt)
    ? num(sec.ttl_nilsup_amt) + num(sec.ttl_expt_amt) + num(sec.ttl_ngsup_amt)
    : null;
const taxOn = (sec: Gstr1Section): number => num(sec.ttl_igst) + num(sec.ttl_cgst) + num(sec.ttl_sgst) + num(sec.ttl_cess);

/**
 * A GSTR-1 section's taxable value: its ttl_tax. NIL has no ttl_tax; its value
 * is its nil rated, exempt and non-GST amounts (no tax is charged on them, the
 * way GSTR-3B Table 3.1(c) puts them in its taxable value column).
 *
 * A pull without ttl_tax (an older or differently shaped payload) falls back
 * to the invoice value less the tax on it. The portal states the invoice value
 * in whole rupees, so that can be off by under a rupee. A section whose
 * ttl_val is nil (an HSN row) has nothing to take the tax from and stays nil
 * rather than going negative.
 */
export const gstr1Taxable = (sec: Gstr1Section | undefined | null): number => {
  if (!sec) return 0;
  if (present(sec.ttl_tax)) return num(sec.ttl_tax);
  const nil = nilTable(sec);
  if (nil !== null) return nil;
  if (present(sec.ttl_val) && num(sec.ttl_val) !== 0) return r2(num(sec.ttl_val) - taxOn(sec));
  return 0;
};

/**
 * A GSTR-1 section's invoice value (ttl_val: taxable value plus tax), or null
 * where the section states none: an HSN row (ttl_val nil beside a taxable
 * value), the documents issued (counts), or a pull without ttl_val. NIL's
 * amounts carry no tax, so they are its invoice value too.
 */
export const gstr1InvoiceValue = (sec: Gstr1Section | undefined | null): number | null => {
  if (!sec) return null;
  const nil = nilTable(sec);
  if (nil !== null) return nil;
  if (!present(sec.ttl_val)) return null;
  const v = num(sec.ttl_val);
  if (v === 0 && gstr1Taxable(sec) !== 0) return null;
  return v;
};
// The live GSTR-2B getdata JSON carries igst/cgst/sgst/cess on each invoice
// (every live row read on 2026-10-15); iamt/camt/samt/csamt are kept as the
// fallback for an older or differently shaped payload.
export interface Gstr2bInvoice { inum?: string; dt?: string; txval?: number; igst?: number; cgst?: number; sgst?: number; cess?: number; iamt?: number; camt?: number; samt?: number; csamt?: number; itcavl?: string; }
export interface Gstr2bSupplier { ctin?: string; trdnm?: string; supfildt?: string; inv?: Gstr2bInvoice[]; }
export interface Gstr2bSummary { docdata?: { b2b?: Gstr2bSupplier[] } }
// GSTR-2A's invoice shape differs from 2B's (idt not dt, samt not sgst, no
// itcavl at all — eligibility isn't part of this payload) — the extension's
// handleGstr2aPull normalizes the supplier wrapper to match 2B's shape
// (ctin/trdnm/supfildt) but leaves each invoice exactly as the portal sent it.
export interface Gstr2aInvoice { inum?: string; idt?: string; txval?: number; iamt?: number; camt?: number; samt?: number; csamt?: number; rchrg?: string; }
export interface Gstr2aSupplier { ctin?: string; trdnm?: string | null; supfildt?: string | null; inv?: Gstr2aInvoice[]; }
export interface Gstr2aSummary { b2b?: Gstr2aSupplier[] }

export const FILED_ROW_OPTIONAL = ['pulled_at', 'last_error', 'last_error_at'] as const;

/** Another GSTIN's file saved under this client (seen live, Dec 2026) is said and never read as its own. */
export const foreignReturn = async (clientId: string, row: { summary?: unknown; full_json?: unknown } | null, label: string): Promise<string | null> => {
  if (!gstinInside(row)) return null;
  const { data } = await supabase.from('clients').select('gstin').eq('id', clientId).maybeSingle();
  return wrongGstinWords(row, (data as { gstin?: string | null } | null)?.gstin, label);
};

export const fetchFiledReturn = async (clientId: string, period: string, returnType: string): Promise<FiledReturnRow | null> => {
  const { data, error } = await selectOptional('gst_filed_returns', 'arn, filed_date, status, summary, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns')
    .select(cols)
    .eq('client_id', clientId).eq('period_month', period).eq('return_type', returnType)
    .maybeSingle());
  if (error) throw error;
  const row = (data as unknown as FiledReturnRow) || null;
  const wrong = await foreignReturn(clientId, row, `${returnType.replace(/^GSTR/, 'GSTR-')} of ${formatMonthLabel(period)}`);
  if (wrong) throw new Error(`${wrong[0].toUpperCase()}${wrong.slice(1)}.`);
  return row;
};

/** Whether a row holds a pulled summary at all. */
export const hasSummary = (row: Pick<FiledReturnRow, 'summary'> | null | undefined): boolean =>
  !!row?.summary && typeof row.summary === 'object' && Object.keys(row.summary).length > 0;

// The filed-return PDF (captured via the Filing Status page's own "Portal"
// pull — handleReturnPdf/handleReturnView in content.js, a separate flow
// from the JSON pulls above) lives on filing_status, not gst_filed_returns.
// Joined in here so the PDF shows inline in the same report a reviewer is
// already looking at, instead of a separate documents page.
// 21 Oct 2026: with where it came from (pulled from the portal, or attached
// by hand: "manual (allowed by X: reason)"), so the working paper says so.
// The address and the words are two values: the link is always the bare
// address (a cell holding both broke the link and hid the words).
export interface FiledPdf { url: string; note: string | null }
export const fetchFiledPdf = async (clientId: string, period: string, returnTypes: string[]): Promise<FiledPdf | null> => {
  const { data } = await supabase
    .from('filing_status')
    .select('id, status, arn, return_pdf_url, filed_source, manual_allowance_id, return_type, pdf_note, filed_date, date_note')
    .eq('client_id', clientId).eq('period_month', period)
    .in('return_type', returnTypes)
    .not('return_pdf_url', 'is', null)
    .limit(1).maybeSingle();
  const row = data as unknown as {
    id: string; status: string | null; arn: string | null; return_pdf_url: string | null; filed_source: string | null; manual_allowance_id: string | null;
    return_type: string; pdf_note: string | null; filed_date: string | null; date_note: string | null;
  } | null;
  if (!row?.return_pdf_url) return null;
  const notes = await fetchFilingSourceTexts([row]);
  return { url: row.return_pdf_url, note: notes.get(row.id) ?? null };
};

export const notPulledMsg = (client: ClientLite, period: string, label: string) =>
  `No filed ${label} on record for ${client.name} in ${formatMonthLabel(period)}. Use "Pull" on this report to fetch it directly from the GST portal.`;

// ─────────────────── GSTR-3B (filed) ───────────────────────────────────────

const stateName = (pos: unknown): string => {
  const code = String(pos ?? '').trim().padStart(2, '0');
  const known = GST_STATE_CODES.find((x) => x.code === code);
  return known ? `${code} ${known.name}` : code;
};

/** Table 3.2: one row a place of supply, a nil row where the part is nil or not in the pull. */
const table32 = (s: Gstr3bSummary): (string | number)[][] => ([
  ['unregistered persons', s.inter_sup?.unreg_details],
  ['composition taxable persons', s.inter_sup?.comp_details],
  ['UIN holders', s.inter_sup?.uin_details],
] as [string, PosAmt[] | undefined][]).flatMap(([who, list]) => {
  const held = (Array.isArray(list) ? list : []).filter((x) => num(x.txval) || num(x.iamt));
  if (!s.inter_sup) return [[`3.2 Inter-State supplies to ${who}`, 'Not in this pull', '', '', '', '']];
  if (!held.length) return [[`3.2 Inter-State supplies to ${who}`, 0, 0, '', '', '']];
  return held.map((x) => [`3.2 Inter-State supplies to ${who}: ${stateName(x.pos)}`, num(x.txval), num(x.iamt), '', '', '']);
});

/** Table 5: value only, no tax. */
const table5 = (s: Gstr3bSummary): (string | number)[][] => {
  const list = s.inward_sup?.isup_details;
  const of = (ty: string) => (Array.isArray(list) ? list.find((x) => String(x.ty ?? '').toUpperCase() === ty) : undefined);
  const row = (label: string, v: number | undefined): (string | number)[] => [label, list ? num(v) : 'Not in this pull', '', '', '', ''];
  return [
    row('5 Inward from composition suppliers, exempt and nil rated: inter-State', of('GST')?.inter),
    row('5 Inward from composition suppliers, exempt and nil rated: intra-State', of('GST')?.intra),
    row('5 Inward non-GST supplies: inter-State', of('NONGST')?.inter),
    row('5 Inward non-GST supplies: intra-State', of('NONGST')?.intra),
  ];
};

export const buildFiledGstr3bReport = async (clientId: string, period: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const row = await fetchFiledReturn(clientId, period, 'GSTR3B');
  if (!row || !row.summary || Object.keys(row.summary).length === 0) {
    throw new Error(notPulledMsg(client, period, 'GSTR-3B'));
  }
  const s = row.summary as Gstr3bSummary;
  const sup = s.sup_details || {};
  const itc = s.itc_elg || {};
  const intr = s.intr_ltfee || {};
  const tt = s.tt_val || {};

  const head = (o?: HeadAmt) => [num(o?.txval), num(o?.iamt), num(o?.camt), num(o?.samt), num(o?.csamt)];
  const findItc = (arr: TypedAmt[] | undefined, ty: string) => (Array.isArray(arr) ? arr.find((x) => x.ty === ty) : undefined);

  const rows: (string | number)[][] = [
    ['3.1(a) Outward taxable (other than zero rated, nil, exempt)', ...head(sup.osup_det)],
    ['3.1(b) Outward zero-rated (exports/SEZ)', ...head(sup.osup_zero)],
    ['3.1(c) Nil rated / exempt outward', ...head(sup.osup_nil_exmp)],
    ['3.1(d) Inward liable to reverse charge', ...head(sup.isup_rev)],
    ['3.1(e) Non-GST outward', ...head(sup.osup_nongst)],
    ['3.1.1(i) Supplies on which an e-commerce operator pays tax u/s 9(5), reported by the operator', ...head(s.eco_dtls?.eco_sup)],
    ['3.1.1(ii) Supplies made through an e-commerce operator who pays the tax u/s 9(5)', ...head(s.eco_dtls?.eco_reg_sup)],
    ...table32(s),
    ['4(A) ITC Available — Import of goods', ...head(findItc(itc.itc_avl, 'IMPG'))],
    ['4(A) ITC Available — Import of services', ...head(findItc(itc.itc_avl, 'IMPS'))],
    ['4(A) ITC Available — Inward reverse charge', ...head(findItc(itc.itc_avl, 'ISRC'))],
    ['4(A) ITC Available — ISD', ...head(findItc(itc.itc_avl, 'ISD'))],
    ['4(A) ITC Available — All other ITC', ...head(findItc(itc.itc_avl, 'OTH'))],
    ['4(B) ITC Reversed — As per rules', ...head(findItc(itc.itc_rev, 'RUL'))],
    ['4(B) ITC Reversed — Others', ...head(findItc(itc.itc_rev, 'OTH'))],
    ['4(C) Net ITC available', ...head(itc.itc_net)],
    ['4(D) Ineligible ITC — As per rules', ...head(findItc(itc.itc_inelg, 'RUL'))],
    ['4(D) Ineligible ITC — Others', ...head(findItc(itc.itc_inelg, 'OTH'))],
    ...table5(s),
    ['5.1 Interest', num(intr.intr_details?.tx ?? intr.intr_details?.iamt ?? 0), num(intr.intr_details?.iamt), num(intr.intr_details?.camt), num(intr.intr_details?.samt), num(intr.intr_details?.csamt)],
    ['5.1 Late fee', num(intr.ltfee_details?.tx ?? 0), num(intr.ltfee_details?.iamt), num(intr.ltfee_details?.camt), num(intr.ltfee_details?.samt), num(intr.ltfee_details?.csamt)],
  ];
  rows.push(['Total payable', num(tt.tt_pay), '', '', '', '']);
  rows.push(['Total ITC utilised', num(tt.tt_itc_pd), '', '', '', '']);
  rows.push(['Total cash paid', num(tt.tt_csh_pd), '', '', '', '']);
  const pdf = await fetchFiledPdf(clientId, period, ['GSTR-3B', 'GSTR-3B (Q)']);
  rows.push(['', 'Filed Return PDF', pdf?.url || 'Not captured yet — pull it from Filing Status', pdf?.note ? `Source: ${pdf.note}` : '', '', '']);

  return {
    title: 'GSTR-3B (Filed on Portal)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${formatMonthLabel(period)}   |   ARN: ${row.arn || '—'}   |   Filed: ${row.filed_date || '—'}   |   Status: ${row.status || '—'}   |   Table 6.1 is shown as the portal's summary gives it, in total: payable, paid through ITC, paid in cash. The summary does not say which head's credit paid which head's tax.`, [stateWords(row, `GSTR-3B of ${formatMonthLabel(period)}`)]),
    headers: ['Table / Head', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess'],
    rows,
    fileNameBase: `GSTR3B_Filed_${fileSafe(client.name)}_${period.replace('/', '-')}`,
    columnWidths: [56, 16, 14, 14, 14, 12],
  };
};

// ─────────────────── GSTR-1 (filed) ────────────────────────────────────────

const GSTR1_SECTION_ORDER: [string, string][] = [
  ['B2B', 'B2B Invoices'],
  ['B2CL', 'B2C (Large)'],
  ['B2CS', 'B2C (Small)'],
  ['EXP', 'Exports'],
  ['CDNR', 'Credit/Debit Notes (Registered)'],
  ['CDNUR', 'Credit/Debit Notes (Unregistered)'],
  ['NIL', 'Nil Rated / Exempt / Non-GST'],
  ['AT', 'Advances Received'],
  ['TXPD', 'Advances Adjusted'],
  // Amendments at their NET change, the ttl_* of these sections (act_* is the
  // revised value); a row only where the month amends something.
  ['B2BA', 'Amended B2B Invoices (9A), net change'],
  ['B2CLA', 'Amended B2C Large (9A), net change'],
  ['EXPA', 'Amended Exports (9A), net change'],
  ['CDNRA', 'Amended Registered Notes (9C), net change'],
  ['CDNURA', 'Amended Unregistered Notes (9C), net change'],
  ['B2CSA', 'Amended B2C Small (10), net change'],
  ['ATA', 'Amended Advances Received (11(2)), net change'],
  ['TXPDA', 'Amended Advances Adjusted (11(2)), net change'],
  ['HSN', 'HSN Summary'],
  ['DOC_ISSUE', 'Documents Issued'],
  // Memo: Table 14 repeats supplies of the tables above; the tax of Table 15 is the operator's (GSTR-3B 3.1.1).
  ['SUPECOM', 'Table 14: Supplies via E-Commerce Operator (already above)'],
  ['SUPECO', 'Table 14: Supplies via E-Commerce Operator (already above)'],
  ['SUPECOMA', 'Table 14A: Amended Supplies via E-Commerce Operator'],
  ['SUPECOA', 'Table 14A: Amended Supplies via E-Commerce Operator'],
  ['ECOM', 'Table 15: Supplies u/s 9(5), Operator Pays Tax'],
  ['ECO', 'Table 15: Supplies u/s 9(5), Operator Pays Tax'],
  ['ECOMA', 'Table 15A: Amended Supplies u/s 9(5)'],
  ['ECOA', 'Table 15A: Amended Supplies u/s 9(5)'],
  ['TTL_LIAB', 'TOTAL LIABILITY'],
];

const ONLY_WITH_FIGURES = /^(B2BA|B2CLA|EXPA|CDNRA|CDNURA|B2CSA|ATA|TXPDA|SUPECOA?|SUPECOMA|ECOM?A?)$/;

export const buildFiledGstr1Report = async (clientId: string, period: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const row = await fetchFiledReturn(clientId, period, 'GSTR1');
  if (!row || !row.summary || Object.keys(row.summary).length === 0) {
    throw new Error(notPulledMsg(client, period, 'GSTR-1'));
  }
  const s = row.summary as Gstr1Summary;
  const secs: Gstr1Section[] = Array.isArray(s.sec_sum) ? s.sec_sum : [];
  const byName = new Map(secs.map((sec) => [sec.sec_nm, sec]));

  const rows: (string | number)[][] = GSTR1_SECTION_ORDER
    .map(([code, label]) => {
      const sec = byName.get(code);
      if (!sec) return null;
      // Table 13 counts documents: its counts go in its words, not under a
      // value heading, where a count of 40 invoices would read as ₹40.
      if (code === 'DOC_ISSUE') {
        const issued = num(sec.ttl_doc_issued), cancelled = num(sec.ttl_doc_cancelled);
        const net = present(sec.net_doc_issued) ? num(sec.net_doc_issued) : issued - cancelled;
        return [`${label}: ${issued} issued, ${cancelled} cancelled, ${net} net`, num(sec.ttl_rec), '', '', '', '', '', ''];
      }
      const invoice = gstr1InvoiceValue(sec);
      if (ONLY_WITH_FIGURES.test(code) && !num(sec.ttl_rec) && !gstr1Taxable(sec) && !invoice && !taxOn(sec)) return null;
      return [
        label,
        num(sec.ttl_rec), gstr1Taxable(sec), invoice ?? '',
        num(sec.ttl_igst), num(sec.ttl_cgst), num(sec.ttl_sgst), num(sec.ttl_cess),
      ];
    })
    .filter((r): r is (string | number)[] => r !== null);

  if (rows.length === 0) {
    throw new Error(`GSTR-1 summary was pulled for ${client.name} in ${formatMonthLabel(period)} but had no recognisable sections — the portal's JSON shape may have changed.`);
  }
  const pdf = await fetchFiledPdf(clientId, period, ['GSTR-1', 'GSTR-1 (IFF)']);
  rows.push(['Filed Return PDF', '', pdf?.url || 'Not captured yet — pull it from Filing Status', pdf?.note ? `Source: ${pdf.note}` : '', '', '', '', '']);

  return {
    title: 'GSTR-1 (Filed on Portal)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${formatMonthLabel(period)}   |   ARN: ${row.arn || '—'}   |   Filed: ${row.filed_date || '—'}   |   Status: ${row.status || '—'}   |   An amendment is shown at what it changes, as the portal's total liability counts it, and only where the month has one. Invoice Value is the taxable value plus tax, as the portal states it; HSN rows state no invoice value.`, [stateWords(row, `GSTR-1 of ${formatMonthLabel(period)}`)]),
    headers: ['Section', 'Records', 'Taxable Value', 'Invoice Value', 'IGST', 'CGST', 'SGST', 'Cess'],
    rows,
    fileNameBase: `GSTR1_Filed_${fileSafe(client.name)}_${period.replace('/', '-')}`,
    columnWidths: [46, 10, 16, 16, 14, 14, 14, 12],
  };
};

// The B2B invoices of a pulled statement, flat. The reports read every section, netted: gstr2aLines.ts and gstr2bLines.ts.
export interface FlatB2bDoc { ctin: string; trdnm: string; inum: string; date: string; txval: number; igst: number; cgst: number; sgst: number; cess: number; itcavl?: string; }

export const flattenGstr2bDocs = (s: Gstr2bSummary): FlatB2bDoc[] => {
  const out: FlatB2bDoc[] = [];
  for (const supplier of s.docdata?.b2b || []) {
    for (const inv of supplier.inv || []) {
      out.push({
        ctin: supplier.ctin || '—', trdnm: supplier.trdnm || '—',
        inum: inv.inum || '—', date: inv.dt || '—',
        txval: num(inv.txval), igst: num(inv.igst ?? inv.iamt), cgst: num(inv.cgst ?? inv.camt), sgst: num(inv.sgst ?? inv.samt),
        cess: num(inv.cess ?? inv.csamt), itcavl: inv.itcavl,
      });
    }
  }
  return out;
};

/** The invoices of a GSTR-2A as the portal lists them (no notes, no amendments: gstr2aLines.ts nets those). */
export const flattenGstr2aDocs = (s: Gstr2aSummary): FlatB2bDoc[] => (s.b2b || []).flatMap((supplier) => (supplier.inv || []).map((inv) => ({
  ctin: supplier.ctin || '—', trdnm: supplier.trdnm || '—',
  inum: inv.inum || '—', date: inv.idt || '—',
  txval: num(inv.txval), igst: num(inv.iamt), cgst: num(inv.camt), sgst: num(inv.samt), cess: num(inv.csamt),
})));

// ─────────────────── GSTR-2B (document-level) ──────────────────────────────

export const buildFiledGstr2bReport = async (clientId: string, period: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const row = await fetchFiledReturn(clientId, period, 'GSTR2B');
  if (!row || !row.summary || Object.keys(row.summary).length === 0) {
    throw new Error(notPulledMsg(client, period, 'GSTR-2B'));
  }
  const statement = docsFrom2B(row.summary, period);
  if (!statement?.docs.length) {
    throw new Error(statement?.meta.summaryOnly
      ? `GSTR-2B for ${client.name} in ${formatMonthLabel(period)} was saved as its summary only (a large 2B the portal gives as files): pull it again to read its documents.`
      : `GSTR-2B was pulled for ${client.name} in ${formatMonthLabel(period)} but had no documents to show.`);
  }
  const lines = twoBLines(statement);
  // Credit the 2B marks not available stays in the list and apart in the totals.
  const isAvail = (l: TwoBLine) => l.doc.bucket === 'available';
  const taxWhere = (want: boolean) => r2(lines.filter((l) => isAvail(l) === want).reduce((a, l) => a + l.tax, 0));
  const rows: (string | number)[][] = lines.map((l) => {
    const d = l.doc;
    return [
      d.section, d.ctin || '—', d.supplierName || '—',
      d.offsetOf ? OFFSET_LABEL : d.number || '—', d.offsetOf ? '' : portalDate(d.date) || '—',
      l.txval, l.igst, l.cgst, l.sgst, l.cess,
      isAvail(l) ? l.tax : 0, isAvail(l) ? 0 : l.tax,
      isAvail(l) ? 'Yes' : 'No',
      portalDate(d.supplierFiledOn) || '—',
    ];
  });
  const sum = (k: 'txval' | 'igst' | 'cgst' | 'sgst' | 'cess') => r2(lines.reduce((a, l) => a + l[k], 0));
  rows.push(['', '', '', '', 'TOTAL', sum('txval'), sum('igst'), sum('cgst'), sum('sgst'), sum('cess'), taxWhere(true), taxWhere(false), '', '']);

  return {
    title: 'GSTR-2B (Portal, Document-Level)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${formatMonthLabel(period)}   |   Status: ${row.status || '—'}   |   Check with the 2B's own ITC summary: ${summaryCheckWords(statement, lines)}   |   Every section. Tax whose credit the GSTR-2B marks not available is in its own column, never in the claimable one. Credit notes carry a minus sign. An amended document is shown at its revised value, with "${OFFSET_LABEL}" taking off what was first reported, so the total is what the GSTR-2B counts.`, [stateWords(row, `GSTR-2B of ${formatMonthLabel(period)}`)]),
    headers: ['Section', 'Supplier GSTIN', 'Supplier Name', 'Document No.', 'Document Date', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Tax: ITC Available', 'Tax: ITC Not Available', 'ITC Available', 'Supplier Filed On'],
    rows,
    fileNameBase: `GSTR2B_Portal_${fileSafe(client.name)}_${period.replace('/', '-')}`,
    columnWidths: [9, 18, 30, 22, 14, 16, 14, 14, 14, 11, 14, 14, 14, 16],
  };
};

// The document-level GSTR-2A report lives with the other GSTR-2A reports.
export { buildFiledGstr2aReport } from './gstr2aReports';

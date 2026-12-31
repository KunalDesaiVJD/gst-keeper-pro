// Vendor GSTIN Risk Report: the reads. Everything the engine (engine.ts)
// needs for one client and one FY, read from Supabase and handed over as
// plain data, plus the vendor master upload (the one write). Nothing else is
// written. Positions: docs/VENDOR_GSTIN_RISK.md.
import { ownFigures } from '@/lib/heldReturns';
import * as XLSX from 'xlsx';
import { supabase } from '@/integrations/supabase/client';
import { pulledAtOf, selectWithPulledAt } from '@/lib/filedReturnPulledAt';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { currentActorId } from '@/lib/changeLogHeaders';
import { reconcile2A2B } from '@/lib/itcReco/reasons';
import { findRow, istDateOf, statementFromRow } from '@/lib/itcReco/sources';
import { istToday } from '@/lib/itcReco/dates';
import type { RecoDoc, SourceKey, StatementRow } from '@/lib/itcReco/types';
import { fetchClient } from '@/utils/filedReturnReports';
import {
  fyPeriods, isoDate, type BookLite, type FilingLite, type ImportDocLite, type LedgerLite, type LookupErrorLite, type LookupLite, type LookupRunLite,
  type MasterLite, type RecoFinding, type StatementInfo, type VendorRiskInput, type EinvLookupLite,
} from './engine';
import type { Answer, DecisionLite, VendorExemptionLite } from './decisions';
import { checkGstin, normGstin } from './gstin';

const RETURN_TYPE: Record<'2A' | '2B', string> = { '2A': 'GSTR2A', '2B': 'GSTR2B' };
const SOURCE_OF: Record<string, SourceKey> = { GSTR2A: '2A', GSTR2B: '2B' };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const pad2 = (n: number) => String(n).padStart(2, '0');
const pFrom = (i: number) => `${pad2((i % 12) + 1)}/${Math.floor(i / 12)}`;

/** PostgREST's "no such relation" (the migration not applied yet). */
const isMissingRelation = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202' || /does not exist|could not find the table|schema cache/i.test(e.message ?? ''));

/**
 * The FY's 2A and 2B, and around them the months a month's reconciliation
 * reads (two before April, three after March).
 */
async function loadStatements(clientId: string, fy: string): Promise<StatementRow[]> {
  const start = Number(fy.slice(0, 4)) * 12 + 3;
  const periods = Array.from({ length: 17 }, (_, i) => pFrom(start - 2 + i));
  // The pull time is pulled_at (the last pull that brought figures), else updated_at.
  const { data, error } = await selectWithPulledAt<{ period_month: string; return_type: string; status: string | null; summary: unknown; updated_at: string; pulled_at?: string | null }>(
    'period_month, return_type, status, summary, updated_at',
    (cols) => supabase
      .from('gst_filed_returns')
      .select(cols)
      .eq('client_id', clientId)
      .in('return_type', ['GSTR2A', 'GSTR2B'])
      .in('period_month', periods),
  );
  if (error) throw error;
  return (await ownFigures(clientId, data || [])).map((r) => ({ source: SOURCE_OF[r.return_type], period: r.period_month, status: r.status, summary: r.summary, updatedAt: pulledAtOf(r) }));
}

/**
 * The client's GSTR-2B taxable value from each supplier in the three FYs
 * before `fy` (never before 2020-21): a floor of the supplier's aggregate
 * turnover, which proves e-invoice liability from the next FY where it
 * crosses the limit (docs/VENDOR_GSTIN_RISK.md §7). Credit notes are left
 * out, amendments count by their change; a year not pulled simply adds nothing.
 */
async function loadPriorPurchases(clientId: string, fy: string): Promise<NonNullable<VendorRiskInput['priorPurchases']>> {
  const out: NonNullable<VendorRiskInput['priorPurchases']> = [];
  const y0 = Number(fy.slice(0, 4));
  for (let y = y0 - 1; y >= Math.max(2020, y0 - 3); y -= 1) {
    const pfy = `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
    const months = fyPeriods(pfy);
    const { data, error } = await supabase.from('gst_filed_returns').select('period_month, return_type, status, summary, updated_at')
      .eq('client_id', clientId).eq('return_type', 'GSTR2B').in('period_month', months);
    if (error) throw error;
    const rows: StatementRow[] = (await ownFigures(clientId, data || [])).map((r) => ({ source: '2B', period: r.period_month, status: r.status, summary: r.summary, updatedAt: r.updated_at }));
    const by = new Map<string, number>();
    for (const p of months) {
      const st = statementFromRow(findRow(rows, '2B', p), '2B', p);
      for (const d of [...st.docs, ...(st.offsets ?? [])]) {
        if (d.family === 'CN' || !d.ctin) continue;
        const g = normGstin(d.ctin);
        by.set(g, (by.get(g) ?? 0) + num(d.taxable));
      }
    }
    for (const [gstin, taxable] of by) if (taxable > 0) out.push({ gstin, fy: pfy, taxable, source: `GSTR-2B FY ${pfy} (the client's purchases)` });
  }
  return out;
}

/** Each FY month's GSTR-2A vs 2B reconciliation, where both are pulled; a month that cannot run is skipped. */
function runReco(rows: StatementRow[], fy: string, client: { name: string; gstin: string | null }, today: string) {
  const periods: string[] = [];
  const reco: RecoFinding[] = [];
  for (const period of fyPeriods(fy)) {
    try {
      const run = reconcile2A2B({ period, client, rows, today });
      periods.push(period);
      for (const r of run.result.rows) {
        const d = r.right ?? r.left;
        if (!d?.ctin) continue;
        reco.push({ ctin: d.ctin, period, reason: r.reason, notes: r.notes.map((n) => n.code), tax: d.igst + d.cgst + d.sgst + d.cess });
      }
    } catch {
      // Not pulled, not generated or failed: the vendor rows say what is missing.
    }
  }
  return { periods, reco };
}

interface LatestRow {
  gstin: string | null; status: string | null; looked_up_at: string | null; source: string | null; legal_name: string | null; trade_name: string | null;
  reg_status: string | null; reg_date: string | null; cancel_date: string | null; cancel_reason: string | null; taxpayer_type: string | null;
  constitution: string | null; nature_of_business: string[] | null; ato_slab: string | null; einvoice_status: string | null; filings: unknown;
  upload_file: string | null; last_g1: string | null; last_g3: string | null;
}

async function loadLookups(gstins: string[]): Promise<LookupLite[] | null> {
  const out: LookupLite[] = [];
  for (let i = 0; i < gstins.length; i += 150) {
    const chunk = gstins.slice(i, i + 150);
    // The typed client cannot type JSON paths (payload->>...): the row's shape is written out here.
    const view = supabase.from('vendor_gstin_latest') as unknown as {
      select: (cols: string) => { in: (c: string, v: string[]) => PromiseLike<{ data: LatestRow[] | null; error: { code?: string; message?: string } | null }> };
    };
    const { data, error } = await view
      .select('gstin, status, looked_up_at, source, legal_name, trade_name, reg_status, reg_date, cancel_date, cancel_reason, taxpayer_type, constitution, nature_of_business, ato_slab, einvoice_status, filings, upload_file:payload->>file_name, last_g1:payload->>last_gstr1_filed, last_g3:payload->>last_gstr3b_filed')
      .in('gstin', chunk);
    if (error) {
      if (isMissingRelation(error)) return null;
      throw error;
    }
    for (const r of data || []) {
      if (!r.gstin || (r.status !== 'ok' && r.status !== 'not_found')) continue;
      out.push({
        gstin: r.gstin,
        status: r.status,
        lookedUpAt: r.looked_up_at ?? '',
        source: r.source,
        legalName: r.legal_name,
        tradeName: r.trade_name,
        regStatus: r.reg_status,
        regDate: r.reg_date,
        cancelDate: r.cancel_date,
        cancelReason: r.cancel_reason,
        taxpayerType: r.taxpayer_type,
        constitution: r.constitution,
        natureOfBusiness: r.nature_of_business,
        atoSlab: r.ato_slab,
        einvoiceStatus: r.einvoice_status,
        filings: Array.isArray(r.filings) ? (r.filings as unknown as FilingLite[]).filter((f) => f && typeof f === 'object' && typeof f.rtntype === 'string') : null,
        uploadFile: r.upload_file ?? null,
        lastGstr1Filed: r.last_g1 ?? null,
        lastGstr3bFiled: r.last_g3 ?? null,
      });
    }
  }
  return out;
}

interface EinvLatestRow {
  gstin: string | null; status: string | null; looked_up_at: string | null; source: string | null; enabled: boolean | null; enabled_on: string | null;
  status_text: string | null; exemption_category: string | null; exemption_note: string | null; upload_file: string | null;
}

/**
 * The latest IRP e-invoice status check or firm record of each GSTIN
 * (vendor_einvoice_latest, migration 20261129120000); null when the view is
 * not there yet.
 */
async function loadEinvLookups(gstins: string[]): Promise<EinvLookupLite[] | null> {
  const out: EinvLookupLite[] = [];
  for (let i = 0; i < gstins.length; i += 150) {
    const view = supabase.from('vendor_einvoice_latest' as never) as unknown as {
      select: (cols: string) => { in: (c: string, v: string[]) => PromiseLike<{ data: EinvLatestRow[] | null; error: { code?: string; message?: string } | null }> };
    };
    const { data, error } = await view
      .select('gstin, status, looked_up_at, source, enabled, enabled_on, status_text, exemption_category, exemption_note, upload_file:payload->>file_name')
      .in('gstin', gstins.slice(i, i + 150));
    if (error) { if (isMissingRelation(error)) return null; throw error; }
    for (const r of data || []) {
      if (!r.gstin || (r.status !== 'ok' && r.status !== 'not_found')) continue;
      out.push({
        gstin: r.gstin, status: r.status, lookedUpAt: r.looked_up_at ?? '',
        source: r.source === 'manual_upload' ? 'manual_upload' : 'irp_einvoice_status',
        enabled: r.enabled, enabledOn: r.enabled_on, statusText: r.status_text,
        exemption: r.exemption_category, exemptionNote: r.exemption_note, uploadFile: r.upload_file ?? null,
      });
    }
  }
  return out;
}

type Query<T> = PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>;
interface DecisionRow { id: number; financial_year: string; gstin: string; point: string; answer: Answer; note: string | null; exemption: string | null; amount: number | string; look_again_on: string | null; decided_by_name: string | null; decided_at: string }

/** The client's recorded answers of every year (vendor_risk_decisions, 20261231160000); null when the table is not there yet. */
async function loadDecisions(clientId: string): Promise<DecisionLite[] | null> {
  const out: DecisionLite[] = [];
  for (let from = 0; ; from += 1000) {
    const table = supabase.from('vendor_risk_decisions' as never) as unknown as {
      select: (cols: string) => { eq: (c: string, v: string) => { order: (c: string) => { range: (a: number, b: number) => Query<DecisionRow> } } };
    };
    const { data, error } = await table.select('id, financial_year, gstin, point, answer, note, exemption, amount, look_again_on, decided_by_name, decided_at').eq('client_id', clientId).order('id').range(from, from + 999);
    if (error) { if (isMissingRelation(error)) return null; throw error; }
    for (const r of data || []) out.push({ id: r.id, fy: r.financial_year, gstin: r.gstin, point: r.point, answer: r.answer, note: r.note, exemption: r.exemption, amount: num(r.amount), lookAgainOn: r.look_again_on, by: r.decided_by_name, at: r.decided_at });
    if ((data?.length ?? 0) < 1000) return out;
  }
}

/**
 * The vendors recorded as exempt from e-invoicing: in the report
 * (vendor_exemptions, for every client), else in the latest lookup sheet that
 * names them, which a later IRP check must not hide.
 */
async function loadExemptions(gstins: string[]): Promise<NonNullable<VendorRiskInput['exemptions']>> {
  const out = new Map<string, VendorExemptionLite & { file?: string | null }>();
  for (let i = 0; i < gstins.length; i += 150) {
    const chunk = gstins.slice(i, i + 150);
    const recorded = supabase.from('vendor_exemptions' as never) as unknown as {
      select: (cols: string) => { in: (c: string, v: string[]) => Query<{ gstin: string; exemption: string; note: string | null; set_by_name: string | null; set_at: string }> };
    };
    const sheets = supabase.from('vendor_einvoice_lookups' as never) as unknown as {
      select: (cols: string) => { in: (c: string, v: string[]) => { eq: (c: string, v: string) => { order: (c: string, o: { ascending: boolean }) => { limit: (n: number) => Query<{ gstin: string; exemption_category: string | null; exemption_note: string | null; looked_up_at: string; file: string | null }> } } } };
    };
    const [a, b] = await Promise.all([
      recorded.select('gstin, exemption, note, set_by_name, set_at').in('gstin', chunk),
      sheets.select('gstin, exemption_category, exemption_note, looked_up_at, file:payload->>file_name').in('gstin', chunk).eq('source', 'manual_upload').order('looked_up_at', { ascending: false }).limit(1000),
    ]);
    for (const { error } of [a, b]) if (error && !isMissingRelation(error)) throw error;
    for (const r of a.data || []) out.set(r.gstin, { gstin: r.gstin, exemption: r.exemption, note: r.note, by: r.set_by_name, at: r.set_at });
    const seen = new Set<string>();
    for (const r of b.data || []) {
      if (seen.has(r.gstin)) continue;
      seen.add(r.gstin);
      if (r.exemption_category && !out.has(r.gstin)) out.set(r.gstin, { gstin: r.gstin, exemption: r.exemption_category, note: r.exemption_note, by: null, at: r.looked_up_at, file: r.file });
    }
  }
  return [...out.values()];
}

/** The answers alone, read again into what the report was built from (after one is recorded). */
export async function reloadAnswers(clientId: string, input: VendorRiskInput): Promise<VendorRiskInput> {
  const gstins = [...new Set([...input.docs2A, ...input.docs2B].map((d) => d.ctin).concat([...input.importDocs, ...input.books, ...input.notIn2B, ...input.notInBooks, ...input.master].map((d) => d.gstin)).map((g) => normGstin(g ?? '')).filter((g) => g.length === 15))];
  const [decisions, exemptions] = await Promise.all([loadDecisions(clientId), loadExemptions(gstins)]);
  return { ...input, decisions, exemptions };
}

export interface DecideItem { gstin: string; point: string; amount: number; /** The answer the screen showed for the point. */ seen: number | null }
/** Records one answer on the points given (or takes the answers back), all or nothing; the database checks the duty decide_vendor_risk. */
export async function saveVendorAnswer(a: { clientId: string; fy: string; items: DecideItem[]; answer: Answer; note?: string; lookAgainOn?: string | null; exemption?: string | null }): Promise<number> {
  const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: number | null; error: { code?: string; message?: string } | null }>;
  const { data, error } = await rpc('vendor_risk_decide', {
    p_client: a.clientId, p_fy: a.fy, p_items: a.items.map(({ gstin, point, amount, seen }) => ({ gstin, point, amount, seen })), p_answer: a.answer,
    p_note: a.note?.trim() || null, p_look_again_on: a.lookAgainOn || null, p_exemption: a.exemption || null,
  });
  if (error) throw new Error(isMissingRelation(error) ? 'Answers are not set up in the database yet.' : error.message || 'The answer could not be saved.');
  return data ?? 0;
}

/** The latest failed IRP check of each GSTIN (the view hides error rows). */
async function loadEinvErrors(gstins: string[]): Promise<{ gstin: string; at: string; error: string | null }[]> {
  const latest = new Map<string, { gstin: string; at: string; error: string | null }>();
  for (let i = 0; i < gstins.length; i += 150) {
    const table = supabase.from('vendor_einvoice_lookups' as never) as unknown as {
      select: (cols: string) => { in: (c: string, v: string[]) => { eq: (c: string, v: string) => { order: (c: string, o: { ascending: boolean }) => { limit: (n: number) => PromiseLike<{ data: { gstin: string; looked_up_at: string; error: string | null }[] | null; error: { code?: string; message?: string } | null }> } } } };
    };
    const { data, error } = await table.select('gstin, looked_up_at, error').in('gstin', gstins.slice(i, i + 150)).eq('status', 'error').order('looked_up_at', { ascending: false }).limit(2000);
    if (error) { if (isMissingRelation(error)) return []; throw error; }
    for (const r of data || []) if (!latest.has(r.gstin)) latest.set(r.gstin, { gstin: r.gstin, at: r.looked_up_at, error: r.error });
  }
  return [...latest.values()];
}

/** The latest failed lookup of each GSTIN (the view hides error rows; the report names the failure). */
async function loadLookupErrors(gstins: string[]): Promise<LookupErrorLite[]> {
  const latest = new Map<string, LookupErrorLite>();
  for (let i = 0; i < gstins.length; i += 150) {
    const { data, error } = await supabase
      .from('vendor_gstin_lookups')
      .select('gstin, looked_up_at, error, run_id')
      .in('gstin', gstins.slice(i, i + 150))
      .eq('status', 'error')
      .order('looked_up_at', { ascending: false })
      .limit(2000);
    if (error) {
      // run_id is new (20261128120000): read without it on a database that does not have it.
      if (/run_id/.test(error.message ?? '')) {
        const again = await supabase.from('vendor_gstin_lookups').select('gstin, looked_up_at, error').in('gstin', gstins.slice(i, i + 150)).eq('status', 'error').order('looked_up_at', { ascending: false }).limit(2000);
        if (again.error) { if (isMissingRelation(again.error)) return []; throw again.error; }
        for (const r of again.data || []) if (!latest.has(r.gstin)) latest.set(r.gstin, { gstin: r.gstin, at: r.looked_up_at, error: r.error, runId: null });
        continue;
      }
      if (isMissingRelation(error)) return [];
      throw error;
    }
    for (const r of data || []) if (!latest.has(r.gstin)) latest.set(r.gstin, { gstin: r.gstin, at: r.looked_up_at, error: r.error, runId: r.run_id });
  }
  return [...latest.values()];
}

/** The client's lookup runs of the FY, newest first (vendor_lookup_runs, 20261128120000), with the requester's name. */
async function loadRuns(clientId: string, fy: string, kind: 'gstin_search' | 'einvoice_status' = 'gstin_search'): Promise<LookupRunLite[]> {
  const cols = 'id, status, stage, requested_at, requested_by, planned, gstins, found, not_found, failed, stop_reason, heartbeat_at, finished_at, extension_version, page_url';
  const base = () => supabase.from('vendor_lookup_runs').select(cols).eq('client_id', clientId).eq('fy', fy);
  // kind is new (20261129120000): before it, every run is a Search Taxpayer run.
  let { data, error } = await (base() as unknown as { eq: (c: string, v: string) => ReturnType<typeof base> }).eq('kind', kind).order('requested_at', { ascending: false }).limit(20);
  if (error && /kind/.test(error.message ?? '')) {
    if (kind !== 'gstin_search') return [];
    ({ data, error } = await base().order('requested_at', { ascending: false }).limit(20));
  }
  if (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
  const rows = data || [];
  const ids = [...new Set(rows.map((r) => r.requested_by).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: ps } = await supabase.from('profiles').select('user_id, first_name, email').in('user_id', ids);
    for (const p of ps || []) names.set(p.user_id, p.first_name || p.email || p.user_id);
  }
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    stage: r.stage,
    requestedAt: r.requested_at,
    requestedBy: r.requested_by ? names.get(r.requested_by) ?? null : null,
    planned: r.planned ?? 0,
    gstins: r.gstins ?? [],
    found: r.found ?? 0,
    notFound: r.not_found ?? 0,
    failed: r.failed ?? 0,
    stopReason: r.stop_reason,
    heartbeatAt: r.heartbeat_at,
    finishedAt: r.finished_at,
    extensionVersion: r.extension_version,
    pageUrl: r.page_url,
    // The extension stores page_url with the snapshot (never one without the other); the 40k text is not read here.
    hasSnapshot: !!r.page_url,
  }));
}

async function loadMaster(clientId: string): Promise<{ master: MasterLite[]; file: VendorRiskInput['masterFile'] }> {
  const { data, error } = await supabase
    .from('vendor_master_entries')
    .select('gstin, vendor_name, vendor_code, uploaded_at, file_name')
    .eq('client_id', clientId)
    .order('uploaded_at', { ascending: false })
    .limit(10000);
  if (error) {
    if (isMissingRelation(error)) return { master: [], file: null };
    throw error;
  }
  const rows = data || [];
  return {
    master: rows.map((r) => ({ gstin: r.gstin, name: r.vendor_name, code: r.vendor_code })),
    file: rows.length ? { fileName: rows[0].file_name, uploadedAt: rows[0].uploaded_at } : null,
  };
}

interface LedgerRow { supplier_gstin: string | null; supplier_name: string | null; period_month: string; supplier_invoice_number: string | null; date: string | null; input_igst: number | null; input_cgst: number | null; input_sgst: number | null }

const pIndex = (p: string) => Number(p.slice(3)) * 12 + Number(p.slice(0, 2)) - 1;
const billKey = (r: LedgerRow) => `${normGstin(r.supplier_gstin ?? '')}|${(r.supplier_invoice_number ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '')}|${r.date ?? ''}`;

/**
 * The entries open in a ledger at the FY's latest month holding any, each
 * with what the later months say: closed (reclaimed / booked) in a later
 * month, or the last month that still lists it open. A bill listed twice is
 * matched one to one. An entry a later month neither lists nor closes stays
 * open (`openAt` tells how far it was seen).
 */
export function openAtYearEnd<T extends LedgerRow>(rows: T[], months: string[], closedOf: (r: T) => string | null): { asOf: string | null; open: LedgerLite[] } {
  const inFy = new Set(months);
  const asOf = rows.map((r) => r.period_month).filter((p) => inFy.has(p)).sort((a, b) => pIndex(a) - pIndex(b)).pop() ?? null;
  if (!asOf) return { asOf, open: [] };
  const later = rows.filter((r) => pIndex(r.period_month) > pIndex(asOf));
  const closedBy = new Map<string, string[]>();
  const openTill = new Map<string, string>();
  for (const r of later) {
    const k = billKey(r);
    const c = closedOf(r);
    // A closed entry stays on the lists after its month: one closing per bill of a month.
    if (c) { const xs = closedBy.get(`${k}|${r.period_month}`); if (xs) xs.push(c); else closedBy.set(`${k}|${r.period_month}`, [c]); }
    else { const cur = openTill.get(k); if (!cur || pIndex(r.period_month) > pIndex(cur)) openTill.set(k, r.period_month); }
  }
  const closings = new Map<string, string[]>();
  for (const [k, xs] of closedBy) { const key = k.slice(0, k.lastIndexOf('|')); if ((closings.get(key)?.length ?? 0) < xs.length) closings.set(key, [...xs]); }
  const open = rows.filter((r) => r.period_month === asOf && !closedOf(r) && r.supplier_gstin).map((r): LedgerLite => {
    const k = billKey(r);
    return {
      gstin: r.supplier_gstin as string, name: r.supplier_name, tax: num(r.input_igst) + num(r.input_cgst) + num(r.input_sgst),
      number: r.supplier_invoice_number, date: r.date, closedIn: closings.get(k)?.shift() ?? null, openAt: openTill.get(k) ?? null,
    };
  });
  return { asOf, open };
}

/** Everything the engine reads for the client and the FY of `month`. */
export async function loadVendorRiskInput(clientId: string, fy: string): Promise<VendorRiskInput> {
  const today = istToday();
  const months = fyPeriods(fy);
  // The ledgers are read to today: what was open at the year end is often closed since.
  const nowIdx = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
  const ledgerMonths = [...months];
  for (let i = pIndex(months[11]) + 1; i <= nowIdx && ledgerMonths.length < 36; i += 1) ledgerMonths.push(pFrom(i));
  const [client, stmtRows, importRows, bookRows, nib2b, nibBooks, master] = await Promise.all([
    fetchClient(clientId),
    loadStatements(clientId, fy),
    fetchAllRows<{ supplier_gstin: string | null; supplier_name: string | null; period_month: string; supplier_invoice_number: string | null; input_igst: number | null; input_cgst: number | null; input_sgst: number | null; cess: number | null; irn: string | null }>(
      'twob_import_docs', 'supplier_gstin, supplier_name, period_month, supplier_invoice_number, input_igst, input_cgst, input_sgst, cess, irn',
      (q) => q.eq('client_id', clientId).in('period_month', months).order('id')),
    fetchAllRows<{ id: string; supplier_gstin: string | null; supplier_name: string | null; period_month: string; supplier_invoice_number: string | null; doc_type: string | null; date: string | null; input_igst: number | null; input_cgst: number | null; input_sgst: number | null }>(
      'books_register', 'id, supplier_gstin, supplier_name, period_month, supplier_invoice_number, doc_type, date, input_igst, input_cgst, input_sgst',
      (q) => q.eq('client_id', clientId).in('period_month', months).order('id')),
    fetchAllRows<LedgerRow & { reclaim_month: string | null }>(
      'bills_not_in_2b', 'supplier_gstin, supplier_name, period_month, supplier_invoice_number, date, input_igst, input_cgst, input_sgst, reclaim_month',
      (q) => q.eq('client_id', clientId).in('period_month', ledgerMonths).order('id')),
    fetchAllRows<LedgerRow & { book_entry_month: string | null }>(
      'bills_not_in_books', 'supplier_gstin, supplier_name, period_month, supplier_invoice_number, date, input_igst, input_cgst, input_sgst, book_entry_month',
      (q) => q.eq('client_id', clientId).in('period_month', ledgerMonths).order('id')),
    loadMaster(clientId),
  ]);
  const clientLite = { name: client.name, gstin: client.gstin || null };

  // The FY's statements (April to March) and their documents.
  const statements: StatementInfo[] = [];
  const docs2A: RecoDoc[] = [];
  const docs2B: RecoDoc[] = [];
  const offsets2B: RecoDoc[] = [];
  for (const period of months) {
    for (const source of ['2A', '2B'] as const) {
      const s = statementFromRow(findRow(stmtRows, source, period), source, period);
      const short = Math.max(s.meta.failedSuppliers ?? 0, s.meta.failedCtins?.length ?? 0);
      statements.push({ source, period, state: s.meta.summaryOnly ? 'incomplete' : s.meta.state, ...(short ? { failedSuppliers: short } : {}), pulledAt: s.meta.pulledAt ?? istDateOf(findRow(stmtRows, source, period)?.updatedAt) });
      (source === '2A' ? docs2A : docs2B).push(...s.docs);
      if (source === '2B') offsets2B.push(...(s.offsets ?? []));
    }
  }
  const { periods: recoPeriods, reco } = runReco(stmtRows, fy, clientLite, today);

  const tax = (r: { input_igst: number | null; input_cgst: number | null; input_sgst: number | null }) => num(r.input_igst) + num(r.input_cgst) + num(r.input_sgst);
  const importDocs: ImportDocLite[] = importRows.filter((r) => r.supplier_gstin).map((r) => ({
    gstin: r.supplier_gstin as string, name: r.supplier_name, period: r.period_month, number: r.supplier_invoice_number, tax: tax(r) + num(r.cess), irn: r.irn,
  }));
  const books: BookLite[] = bookRows.filter((r) => r.supplier_gstin).map((r) => ({
    id: r.id, gstin: r.supplier_gstin as string, name: r.supplier_name, period: r.period_month, number: r.supplier_invoice_number, docType: r.doc_type, date: r.date, tax: tax(r),
  }));
  // What was open at the FY's end, and what became of it since.
  const nib2bOpen = openAtYearEnd(nib2b, months, (r) => r.reclaim_month || null);
  const nibBooksOpen = openAtYearEnd(nibBooks, months, (r) => r.book_entry_month || null);
  const ledgerAsOf = [nib2bOpen.asOf, nibBooksOpen.asOf].filter((p): p is string => !!p).sort((a, b) => pIndex(a) - pIndex(b)).pop() ?? null;
  const notIn2B = nib2bOpen.asOf === ledgerAsOf ? nib2bOpen.open : [];
  const notInBooks = nibBooksOpen.asOf === ledgerAsOf ? nibBooksOpen.open : [];
  // The months around the FY: evidence of later returns and of bills reported late.
  const nearDocs: RecoDoc[] = [];
  for (const r of stmtRows) {
    if (months.includes(r.period) || (r.source !== '2A' && r.source !== '2B')) continue;
    nearDocs.push(...statementFromRow(r, r.source, r.period).docs);
  }

  const gstins = [...new Set([
    ...docs2A.map((d) => d.ctin), ...docs2B.map((d) => d.ctin), ...importDocs.map((d) => d.gstin), ...books.map((d) => d.gstin),
    ...notIn2B.map((d) => d.gstin), ...notInBooks.map((d) => d.gstin), ...master.master.map((m) => m.gstin),
  ].map(normGstin).filter((g) => g.length === 15))];
  const [decisions, exemptions, lookups, lookupErrors, runs, einvLookups, einvErrors, einvRuns, priorPurchases] = await Promise.all([loadDecisions(clientId), loadExemptions(gstins), loadLookups(gstins), loadLookupErrors(gstins), loadRuns(clientId, fy), loadEinvLookups(gstins), loadEinvErrors(gstins), loadRuns(clientId, fy, 'einvoice_status'), loadPriorPurchases(clientId, fy).catch((e) => { console.warn('vendor risk: prior-year 2B not read', e); return []; })]);

  return {
    client: clientLite, fy, today, statements, docs2A, docs2B, offsets2B, nearDocs, importDocs, books, ledgerAsOf, notIn2B, notInBooks,
    recoPeriods, reco, master: master.master, masterFile: master.file, lookups, lookupErrors, runs, einvLookups, einvErrors, einvRuns, priorPurchases, decisions, exemptions, now: new Date().toISOString(),
  };
}

// ── Vendor master upload ────────────────────────────────────────────────────

const GSTIN_HEAD = /\b(gstin|gstn|gst\s*(no|number|reg(istration)?\s*(no|number)?|in)|gst\s*id)\b/i;
const NAME_HEAD = /\b(vendor|supplier|party|creditor|ledger|account)?\s*name\b|^(vendor|supplier|party|creditor|particulars)$/i;
const CODE_HEAD = /\b(code|vendor\s*id|supplier\s*id|ledger\s*id|vendor\s*no)\b/i;

export interface ParsedMaster { rows: MasterLite[]; invalid: string[]; duplicates: number; sheet: string }

/** The vendor master file (xlsx / xls / csv) → rows. Finds the header row among the first 25 rows of each sheet. */
export function parseVendorMaster(data: ArrayBuffer | Uint8Array): ParsedMaster {
  const wb = XLSX.read(data, { type: 'array' });
  for (const sheet of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<(string | number | null)[]>(wb.Sheets[sheet], { header: 1, raw: false, defval: null });
    for (let h = 0; h < Math.min(25, grid.length); h += 1) {
      const head = (grid[h] || []).map((c) => String(c ?? '').trim());
      const g = head.findIndex((c) => GSTIN_HEAD.test(c));
      if (g === -1) continue;
      const n = head.findIndex((c, i) => i !== g && NAME_HEAD.test(c) && !GSTIN_HEAD.test(c));
      const k = head.findIndex((c, i) => i !== g && i !== n && CODE_HEAD.test(c) && !GSTIN_HEAD.test(c));
      const seen = new Set<string>();
      const rows: MasterLite[] = [];
      const invalid: string[] = [];
      let duplicates = 0;
      for (const r of grid.slice(h + 1)) {
        const gstin = normGstin(String(r?.[g] ?? ''));
        if (!gstin) continue;
        if (seen.has(gstin)) { duplicates += 1; continue; }
        seen.add(gstin);
        if (!checkGstin(gstin).valid) invalid.push(gstin);
        rows.push({ gstin, name: n >= 0 ? String(r?.[n] ?? '').trim() || null : null, code: k >= 0 ? String(r?.[k] ?? '').trim() || null : null });
      }
      if (rows.length) return { rows, invalid, duplicates, sheet };
    }
  }
  throw new Error('No GSTIN column found: the file needs a header row with a "GSTIN" column (and a "Vendor Name" column), in the first 25 rows of a sheet.');
}

/** Replaces the client's vendor master with the file's rows. Returns what was saved, in words. */
export async function uploadVendorMaster({ clientId, file }: { clientId: string; periods: string[]; file: File; uploadedBy: string | null }): Promise<string> {
  const parsed = parseVendorMaster(await file.arrayBuffer());
  const at = new Date().toISOString();
  const by = currentActorId();
  // The new rows first, then the earlier upload's: a failed insert leaves the earlier master in place.
  for (let i = 0; i < parsed.rows.length; i += 500) {
    const { error } = await supabase.from('vendor_master_entries').insert(parsed.rows.slice(i, i + 500).map((r) => ({
      client_id: clientId, gstin: r.gstin, vendor_name: r.name, vendor_code: r.code, uploaded_at: at, uploaded_by: by, file_name: file.name,
    })));
    if (error) {
      if (isMissingRelation(error)) throw new Error('The vendor master table is not set up yet (migration 20261127140000_vendor_gstin_risk.sql is not applied).');
      await supabase.from('vendor_master_entries').delete().eq('client_id', clientId).eq('uploaded_at', at);
      throw error;
    }
  }
  const del = await supabase.from('vendor_master_entries').delete().eq('client_id', clientId).neq('uploaded_at', at);
  if (del.error) throw del.error;
  const notes = [
    parsed.invalid.length ? `${parsed.invalid.length} GSTIN${parsed.invalid.length === 1 ? '' : 's'} fail the check digit (listed as Invalid in the report)` : '',
    parsed.duplicates ? `${parsed.duplicates} repeated GSTIN${parsed.duplicates === 1 ? '' : 's'} kept once` : '',
  ].filter(Boolean);
  return `Vendor master saved: ${parsed.rows.length} vendors from sheet "${parsed.sheet}" of ${file.name}, replacing the earlier upload.${notes.length ? ` ${notes.join('; ')}.` : ''}`;
}

// ── Vendor lookup sheet upload (the firm's fallback when the portal will not answer) ──

/** The sheet's columns, as the report reads them. */
export const LOOKUP_SHEET_COLUMNS = [
  'GSTIN', 'Legal name', 'Trade name', 'Status', 'Registration date', 'Cancellation date', 'Taxpayer type', 'Constitution', 'Address',
  'Last GSTR-1 filed', 'Last GSTR-3B filed', 'e-invoice (Yes/No)', 'E-invoice enabled from', 'E-invoice exemption',
] as const;

type SheetField = 'gstin' | 'legal' | 'trade' | 'status' | 'regDate' | 'cancelDate' | 'taxpayerType' | 'constitution' | 'address' | 'lastG1' | 'lastG3' | 'einv' | 'einvFrom' | 'einvExempt';

/** Header words → field, the first rule that matches wins (so "GSTIN / UIN Status" is the status, "GSTR-3B" never GSTR-1). */
const SHEET_RULES: [SheetField, (h: string) => boolean][] = [
  ['lastG3', (h) => /gstr\s*[-.]?\s*3\s*b/i.test(h)],
  ['lastG1', (h) => /gstr\s*[-.]?\s*1(?!\d)/i.test(h)],
  ['einvExempt', (h) => /exempt/i.test(h)],
  ['einvFrom', (h) => /(e\s*[-.]?\s*invoic|\beinv|\birp\b)/i.test(h) && /\b(from|since|date|w\.?e\.?f)\b/i.test(h)],
  ['einv', (h) => /e\s*[-.]?\s*invoic|\beinv|\birn\b/i.test(h)],
  ['cancelDate', (h) => /cancel/i.test(h) && /\b(date|from|on|w\.?e\.?f)\b/i.test(h)],
  ['regDate', (h) => /(registration|regn?\.?|effective)\s*date|date\s*of\s*(registration|regn?)|registered\s*(on|from)/i.test(h)],
  ['taxpayerType', (h) => /taxpayer\s*type|type\s*of\s*(tax\s*payer|taxpayer|registration|dealer)|dealer\s*type|registration\s*type/i.test(h)],
  ['status', (h) => /status/i.test(h)],
  ['constitution', (h) => /constitution/i.test(h)],
  ['legal', (h) => /legal|name\s*of\s*(the\s*)?business|^(vendor|supplier|party)?\s*name$/i.test(h)],
  ['trade', (h) => /trade/i.test(h)],
  ['address', (h) => /address|place\s*of\s*business/i.test(h)],
  ['gstin', (h) => GSTIN_HEAD.test(h)],
];
const classify = (h: string): SheetField | null => {
  const t = h.trim();
  if (!t) return null;
  for (const [f, test] of SHEET_RULES) if (test(t)) return f;
  return null;
};

export interface LookupSheetRow {
  gstin: string;
  legal_name: string | null;
  trade_name: string | null;
  reg_status: string | null;
  reg_date: string | null;
  cancel_date: string | null;
  taxpayer_type: string | null;
  constitution: string | null;
  address: string | null;
  einvoice_status: string | null;
  /** E-invoice enabled from (ISO), and the exempt class the firm records (EINV_EXEMPTION_CATEGORIES) with its words. */
  einvoice_from: string | null;
  einvoice_exemption: string | null;
  einvoice_exemption_note: string | null;
  last_gstr1_filed: string | null;
  last_gstr3b_filed: string | null;
  /** The sheet's row as it came (header → cell), and its row number. */
  raw: Record<string, string>;
  rowNumber: number;
}
export interface ParsedLookupSheet { rows: LookupSheetRow[]; invalid: string[]; duplicates: number; sheet: string; columns: Partial<Record<SheetField, string>>; badDates: number }

const cellText = (v: unknown): string => {
  if (v instanceof Date) {
    const d = new Date(v.getTime() + 12 * 3600_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  return v == null ? '' : String(v).trim();
};
const yesNo = (s: string): string | null => {
  if (!s) return null;
  if (/^(y|yes|true|1|enabled|applicable|active)$/i.test(s)) return 'Yes';
  if (/^(n|no|false|0|not\s*enabled|not\s*applicable|na|n\/a)$/i.test(s)) return 'No';
  return s;
};

/** The exempt classes vendor_einvoice_lookups.exemption_category takes (migration 20261129120000). */
export const EINV_EXEMPTION_CATEGORIES = ['sez_unit', 'banking', 'gta', 'passenger_transport', 'cinema', 'government', 'other'] as const;
/** A sheet's exemption words → its class; a cell saying no / blank → null; anything else → other (kept with its words). */
export const exemptionCategory = (s: string): string | null => {
  const t = s.trim();
  if (!t || /^(n|no|nil|none|not\s*exempt|na|n\/a|-)$/i.test(t)) return null;
  if (/\bsez\b/i.test(t)) return 'sez_unit';
  if (/bank|insur|nbfc|financ/i.test(t)) return 'banking';
  if (/\bgta\b|goods\s*transport/i.test(t)) return 'gta';
  if (/passenger/i.test(t)) return 'passenger_transport';
  if (/cinema|multiplex|film/i.test(t)) return 'cinema';
  if (/government|govt|local\s*authorit/i.test(t)) return 'government';
  return 'other';
};

/**
 * The vendor lookup sheet (xlsx / xls / csv) → rows. The header row is any of
 * the first 25 rows of a sheet holding a GSTIN column and at least one other
 * column of LOOKUP_SHEET_COLUMNS (header words are matched loosely: case,
 * spacing, "Date of registration" or "Registration date", "GSTIN / UIN
 * Status", ...). Dates as dd/mm/yyyy, dd-Mon-yyyy, ISO or Excel dates.
 */
export function parseVendorLookupSheet(data: ArrayBuffer | Uint8Array): ParsedLookupSheet {
  const wb = XLSX.read(data, { type: 'array', cellDates: true });
  for (const sheet of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheet], { header: 1, raw: true, defval: null });
    for (let h = 0; h < Math.min(25, grid.length); h += 1) {
      const head = (grid[h] || []).map((c) => cellText(c));
      const at: Partial<Record<SheetField, number>> = {};
      head.forEach((c, i) => { const f = classify(c); if (f && at[f] === undefined) at[f] = i; });
      if (at.gstin === undefined || Object.keys(at).length < 2) continue;
      const seen = new Set<string>();
      const rows: LookupSheetRow[] = [];
      const invalid: string[] = [];
      let duplicates = 0;
      let badDates = 0;
      const date = (s: string) => { if (!s) return null; const d = isoDate(s); if (!d) badDates += 1; return d; };
      grid.slice(h + 1).forEach((r, k) => {
        const get = (f: SheetField) => (at[f] === undefined ? '' : cellText((r || [])[at[f]!]));
        const gstin = normGstin(get('gstin'));
        if (!gstin) return;
        if (seen.has(gstin)) { duplicates += 1; return; }
        seen.add(gstin);
        if (!checkGstin(gstin).valid) { invalid.push(gstin); return; }
        const raw: Record<string, string> = {};
        head.forEach((c, i) => { const v = cellText((r || [])[i]); if (c && v) raw[c] = v; });
        rows.push({
          gstin,
          legal_name: get('legal') || null,
          trade_name: get('trade') || null,
          reg_status: get('status') || null,
          reg_date: date(get('regDate')),
          cancel_date: date(get('cancelDate')),
          taxpayer_type: get('taxpayerType') || null,
          constitution: get('constitution') || null,
          address: get('address') || null,
          einvoice_status: yesNo(get('einv')),
          einvoice_from: date(get('einvFrom')),
          einvoice_exemption: exemptionCategory(get('einvExempt')),
          einvoice_exemption_note: get('einvExempt') || null,
          last_gstr1_filed: date(get('lastG1')),
          last_gstr3b_filed: date(get('lastG3')),
          raw,
          rowNumber: h + 2 + k,
        });
      });
      const columns: Partial<Record<SheetField, string>> = {};
      for (const [f, i] of Object.entries(at)) columns[f as SheetField] = head[i as number];
      if (rows.length || invalid.length) return { rows, invalid, duplicates, sheet, columns, badDates };
    }
  }
  throw new Error(`No vendor lookup sheet found: the file needs a header row (in the first 25 rows of a sheet) with a "GSTIN" column and at least one of ${LOOKUP_SHEET_COLUMNS.slice(1).join(', ')}.`);
}

/**
 * Saves the sheet's vendors as lookups (vendor_gstin_lookups, source
 * 'manual_upload', status ok, looked up by the person uploading; payload: the
 * sheet's row and the file name). A later portal lookup of a GSTIN replaces it
 * in the report (the newest answer is read). Returns what was saved, in words.
 */
export async function uploadVendorLookupSheet({ clientId, file }: { clientId: string; periods: string[]; file: File; uploadedBy: string | null }): Promise<string> {
  const parsed = parseVendorLookupSheet(await file.arrayBuffer());
  if (!parsed.rows.length) throw new Error(`No valid GSTIN in sheet "${parsed.sheet}" of ${file.name} (${parsed.invalid.length} fail the check character).`);
  const by = currentActorId();
  const at = new Date().toISOString();
  for (let i = 0; i < parsed.rows.length; i += 500) {
    const { error } = await supabase.from('vendor_gstin_lookups').insert(parsed.rows.slice(i, i + 500).map((r) => ({
      gstin: r.gstin,
      status: 'ok',
      source: 'manual_upload',
      looked_up_by: by,
      via_client_id: clientId,
      legal_name: r.legal_name,
      trade_name: r.trade_name,
      reg_status: r.reg_status,
      reg_date: r.reg_date,
      cancel_date: r.cancel_date,
      taxpayer_type: r.taxpayer_type,
      constitution: r.constitution,
      address: r.address,
      einvoice_status: r.einvoice_status,
      // A last-filed date is not a filing table: the report shows it, and never reads periods missing from it.
      filings: null,
      payload: {
        file_name: file.name, sheet: parsed.sheet, row_number: r.rowNumber, uploaded_at: at, columns: parsed.columns,
        last_gstr1_filed: r.last_gstr1_filed, last_gstr3b_filed: r.last_gstr3b_filed, row: r.raw,
      },
    })));
    if (error) {
      if (isMissingRelation(error)) throw new Error('The vendor lookups table is not set up yet (migration 20261127140000_vendor_gstin_risk.sql is not applied).');
      throw error;
    }
  }
  // The sheet's e-invoice columns also go to vendor_einvoice_lookups (the report's IRP status and the firm's exemption record).
  const einvRows = parsed.rows.filter((r) => r.einvoice_status || r.einvoice_from || r.einvoice_exemption).map((r) => ({
    gstin: r.gstin, status: 'ok', source: 'manual_upload', looked_up_by: by, via_client_id: clientId,
    enabled: r.einvoice_status === 'Yes' ? true : r.einvoice_status === 'No' ? false : r.einvoice_from ? true : null,
    enabled_on: r.einvoice_from, status_text: r.einvoice_status, legal_name: r.legal_name,
    exemption_category: r.einvoice_exemption, exemption_note: r.einvoice_exemption_note,
    payload: { file_name: file.name, sheet: parsed.sheet, row_number: r.rowNumber, uploaded_at: at, row: r.raw },
  }));
  let einvNote = '';
  for (let i = 0; i < einvRows.length; i += 500) {
    const { error } = await supabase.from('vendor_einvoice_lookups' as never).insert(einvRows.slice(i, i + 500) as never);
    if (error) {
      einvNote = isMissingRelation(error) ? 'the e-invoice columns were not saved: migration 20261129120000_vendor_einvoice_status.sql is not applied' : `the e-invoice columns were not saved: ${error.message}`;
      break;
    }
  }
  const notes = [
    einvNote,
    parsed.invalid.length ? `${parsed.invalid.length} GSTIN${parsed.invalid.length === 1 ? '' : 's'} failing the check character left out` : '',
    parsed.duplicates ? `${parsed.duplicates} repeated GSTIN${parsed.duplicates === 1 ? '' : 's'} kept once` : '',
    parsed.badDates ? `${parsed.badDates} date${parsed.badDates === 1 ? '' : 's'} not read (use dd/mm/yyyy)` : '',
  ].filter(Boolean);
  return `Vendor lookup sheet saved: ${parsed.rows.length} vendors from sheet "${parsed.sheet}" of ${file.name} (columns read: ${Object.values(parsed.columns).join(', ')}).${notes.length ? ` ${notes.join('; ')}.` : ''}`;
}

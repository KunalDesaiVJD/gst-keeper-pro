// What a Reports Hub report reads, month by month, and when each part was last
// pulled from the portal (30 Nov 2026).
//
// Every Pull now asks first (PullConfirmDialog): the period range, a month by
// month list of what is held (with its last pull date and time) and what will
// be fetched, and a choice between fetching only what is missing, pulling
// every month again, or picking months. A Pull never starts silently, so a
// run of 8 or 9 months out of 12 is never a surprise. The same stamps are
// attached to the built table (ReportTable.pulls) for the preview header and
// the exports.
import { supabase } from '@/integrations/supabase/client';
import type { PullJob, PullPlan, ReportDefinition } from '@/lib/reportRegistry';
import type { ReportPullStamp } from '@/utils/allClientsReports';
import { fyMonthsForKey } from '@/utils/allClientsReports';
import { fyMonthsUpTo, hollowGstr1, oneMonthPerFy, panSiblings } from '@/lib/reportPullPlans';
import { compareVersions } from '@/lib/extensionVersion';

/** Every source a report can read from a portal pull. */
export type PullSourceKey =
  | 'gstr3b' | 'gstr1' | 'gstr2a' | 'gstr2b' | 'gstr1json' | 'einvoice'
  | 'credit_ledger' | 'liability_ledger' | 'cash_ledger' | 'revrclm' | 'rcmliab'
  | 'gstr9_8a' | 'gstr9_calc'
  | 'ims' | 'tdstcs' | 'liability2' | 'blocked_credit'
  | 'notices' | 'refunds' | 'drc03' | 'profile' | 'challans' | 'vendor_lookups';

/** How a report's months are counted: the months picked, the whole FY, one statement a year, or none. */
export type PullMonthScope = 'selected' | 'fy' | 'fy-ledger' | 'once-per-fy' | 'none';

const LABEL: Record<PullSourceKey, string> = {
  gstr3b: 'GSTR-3B', gstr1: 'GSTR-1', gstr2a: 'GSTR-2A', gstr2b: 'GSTR-2B', gstr1json: 'GSTR-1 (filed JSON)',
  einvoice: 'E-invoice details', credit_ledger: 'Credit Ledger', liability_ledger: 'Liability Ledger', cash_ledger: 'Cash Ledger',
  revrclm: 'Credit Reversal and Re-claimed Statement', rcmliab: 'RCM Liability/ITC Statement',
  gstr9_8a: 'GSTR-9 Table 8A', gstr9_calc: 'GSTR-9 system figures',
  ims: 'IMS', tdstcs: 'TDS and TCS credit received', liability2: 'Liability Register Part II', blocked_credit: 'Blocked credit',
  notices: 'Notices and orders', refunds: 'Refunds', drc03: 'DRC-03', profile: 'Taxpayer profile', challans: 'Challans',
  vendor_lookups: 'Vendor GSTIN lookups',
};
export const sourceLabel = (k: PullSourceKey): string => LABEL[k];

const MODE_SOURCES: Record<string, PullSourceKey[]> = {
  gstr3b_pull: ['gstr3b'], gstr1_pull: ['gstr1'], gstr2a_pull: ['gstr2a'], gstr2b_pull: ['gstr2b'],
  gstr1_json_pull: ['gstr1json'], gstr1_full_pull: ['gstr1json'], gstr2a2b_pull: ['gstr2a', 'gstr2b'],
  einvoice_year_pull: ['einvoice', 'gstr1json'],
  creditledgertxn: ['credit_ledger'], liabilityledger: ['liability_ledger'], cashledger: ['cash_ledger'],
  revrclm_pull: ['revrclm'], rcmliab_pull: ['rcmliab'],
  ims_pull: ['ims'], tdstcs_pull: ['tdstcs'], liability2_pull: ['liability2'], blockedcredit_pull: ['blocked_credit'],
  notices: ['notices'], refunds: ['refunds'], refund_docs: ['refunds'], drc03: ['drc03'],
  taxpayerprofile: ['profile'], challans: ['challans'], gstin_search: ['gstr2a', 'gstr2b', 'vendor_lookups'],
};

/** The sources a report reads: its own list, else its Pull mode's. */
export const reportSources = (report: ReportDefinition): PullSourceKey[] =>
  (report.pull?.reads as PullSourceKey[] | undefined) ?? MODE_SOURCES[report.pull?.mode ?? ''] ?? [];

/** How the report's months are counted (see PullMonthScope). */
export const reportMonthScope = (report: ReportDefinition): PullMonthScope => {
  const p = report.pull;
  if (!p) return 'none';
  if (p.monthScope) return p.monthScope;
  if (!p.needsMonth) return 'none';
  if (p.mode === 'revrclm_pull' || p.mode === 'rcmliab_pull') return 'once-per-fy';
  if (p.mode === 'creditledgertxn' || p.mode === 'liabilityledger' || p.mode === 'cashledger') return 'fy-ledger';
  return report.periodScope === 'fy' ? 'fy' : 'selected';
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthWords = (p: string): string => {
  if (!/^\d{2}\/\d{4}$/.test(p)) return p;
  const [m, y] = p.split('/').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
const idx = (p: string) => { const [m, y] = p.split('/').map(Number); return y * 12 + m; };
const sortPeriods = (ps: string[]) => [...new Set(ps.filter((p) => /^\d{2}\/\d{4}$/.test(p)))].sort((a, b) => idx(a) - idx(b));
const fyOf = (p: string) => fyMonthsForKey(p).fyLabel;

/** "Apr 2025 to Mar 2026 (12 months)", or the months themselves when three or fewer. */
export const monthsRange = (ps: string[]): string => {
  const s = sortPeriods(ps);
  if (!s.length) return 'no month';
  if (s.length <= 3) return s.map(monthWords).join(', ');
  return `${monthWords(s[0])} to ${monthWords(s[s.length - 1])} (${s.length} months)`;
};

/** One row of the coverage: a source, a month (or year, or nothing) and a client. */
export interface CoverageCell extends ReportPullStamp {
  key: PullSourceKey;
  clientId: string;
}

export interface PullCoverage {
  /** In words: "FY 2025-26, Apr 2025 to Oct 2025 (7 months)". */
  rangeLabel: string;
  scope: PullMonthScope;
  /** The months (or MM/YYYY keys of the year statements) the report reads, oldest first; [] when not kept by month. */
  months: string[];
  /** The sources, in the report's order. */
  sources: PullSourceKey[];
  /** The clients read: the one picked first, then a PAN's other GSTINs or an all-clients report's clients. */
  clients: { id: string; name: string }[];
  cells: CoverageCell[];
  /** Months where some source is not held in full (missing, failed or partial). */
  incomplete: string[];
  /** Months picked that fall outside what can be pulled yet (this month's return, a month to come). */
  notYet: string[];
}

type Got = { state: ReportPullStamp['state']; pulledAt: string | null; triedAt?: string | null; note?: string | null };

const FAILED_RE = /^(PULL FAILED|NOT FILED|NOT GENERATED|NOT FOUND)/i;
const usableObj = (v: unknown) => !!v && typeof v === 'object' && Object.keys(v as object).length > 0;
const later = (a: string | null | undefined, b: string | null | undefined) => (a && (!b || Date.parse(a) > Date.parse(b)) ? a : b ?? null);

type FiledRow = { client_id: string; period_month: string; return_type: string; status: string | null; updated_at: string | null; pulled_at?: string | null; fc?: unknown; fc2?: unknown; first?: unknown; first2?: unknown; complete?: boolean | null; fj?: string | null; src?: string | null; secs?: Record<string, { problem?: string } | null> | null };


/** A GSTR-1 row's status while the portal was still preparing its file (extension 0.21.3 writes the time asked). */
export const PREPARING_RE = /^PENDING/i;
type Q = { in: (c: string, v: string[]) => Q; eq: (c: string, v: string) => Q } & PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
const raw = (table: string) => supabase.from(table as 'gst_filed_returns') as unknown as { select: (cols: string) => Q };

/** gst_filed_returns rows of these types, with only their pull record (never the figures). */
async function filedRows(clientIds: string[], periods: string[], types: string[], extra = ''): Promise<FiledRow[]> {
  if (!clientIds.length || !periods.length) return [];
  const base = 'client_id, period_month, return_type, status, updated_at';
  // `ok`: the summary has figures. The 2B's file count and first document tell a large 2B saved as its summary only.
  const cols = `${base}, pulled_at, fc:summary->>fc, fc2:summary->data->>fc, first:summary->docdata->b2b->0->>ctin, first2:summary->data->docdata->b2b->0->>ctin${extra}`;
  let res = await raw('gst_filed_returns').select(cols).in('client_id', clientIds).in('return_type', types).in('period_month', periods);
  if (res.error && /pulled_at/.test(res.error.message)) {
    // The pulled_at column is not on this database yet: the time of the last write stands in.
    res = await raw('gst_filed_returns').select(`${base}, fc:summary->>fc, fc2:summary->data->>fc, first:summary->docdata->b2b->0->>ctin, first2:summary->data->docdata->b2b->0->>ctin${extra}`)
      .in('client_id', clientIds).in('return_type', types).in('period_month', periods);
  }
  if (res.error) throw new Error(res.error.message);
  return (res.data || []) as FiledRow[];
}

function fromFiled(r: FiledRow | undefined, opts: { json?: boolean; partial2B?: boolean } = {}): Got {
  if (!r) return { state: 'missing', pulledAt: null };
  const failed = FAILED_RE.test(r.status || '');
  // pulled_at (20261130120000) is the last pull that brought figures; before that column, the last write that did not fail.
  const good = opts.json ? (r.fj ?? null) : 'pulled_at' in r ? (r.pulled_at ?? null) : (failed ? null : r.updated_at);
  if (!good) {
    // The portal was still preparing the month's file at the last Pull: missing, and said so.
    const preparing = opts.json && PREPARING_RE.test(r.status || '');
    return { state: failed ? 'failed' : 'missing', pulledAt: null, triedAt: r.updated_at, note: failed ? r.status : preparing ? `Last Pull: ${(r.status || '').replace(/^PENDING:\s*/i, '')}` : null };
  }
  if (opts.json && hollowGstr1(r.src, r.secs)) return { state: 'missing', pulledAt: null, triedAt: good, note: 'The last pull saved no section of this month (the portal answered with web pages); Pull again.' };
  const tried = r.updated_at && Date.parse(r.updated_at) - Date.parse(good) > 60_000 && failed ? r.updated_at : null;
  if (opts.json && r.complete === false) return { state: 'partial', pulledAt: good, triedAt: tried, note: 'Some GSTR-1 sections came short in the last pull.' };
  if (opts.partial2B) {
    const fc = Number(r.fc ?? r.fc2);
    if (Number.isFinite(fc) && fc > 0 && !r.first && !r.first2) return { state: 'partial', pulledAt: good, triedAt: tried, note: `Large 2B saved as its summary only (${fc} files); documents not read.` };
  }
  return { state: 'saved', pulledAt: good, triedAt: tried, note: tried ? r.status : null };
}

const RETURN_TYPE: Partial<Record<PullSourceKey, string>> = { gstr3b: 'GSTR3B', gstr1: 'GSTR1', gstr2a: 'GSTR2A', gstr2b: 'GSTR2B' };

/** The last pull of each (client, period) of a source. Keys: `${clientId}|${period}`. */
async function loadSource(key: PullSourceKey, clientIds: string[], periods: string[]): Promise<Map<string, Got>> {
  const out = new Map<string, Got>();
  const k = (c: string, p: string) => `${c}|${p}`;
  const rt = RETURN_TYPE[key];
  if (rt) {
    const rows = await filedRows(clientIds, periods, [rt]);
    for (const r of rows) out.set(k(r.client_id, r.period_month), fromFiled(r, { partial2B: key === 'gstr2b' }));
    return out;
  }
  if (key === 'gstr1json') {
    const rows = await filedRows(clientIds, periods, ['GSTR1'], ', fj:full_json_pulled_at, complete:full_json->_gstk->complete, src:full_json->_gstk->>source, secs:full_json->_gstk->sections');
    for (const r of rows) {
      const g = fromFiled({ ...r, complete: r.complete === null || r.complete === undefined ? null : String(r.complete) === 'true' }, { json: true });
      out.set(k(r.client_id, r.period_month), g);
    }
    return out;
  }
  if (key === 'gstr9_8a' || key === 'gstr9_calc') {
    const rows = await filedRows(clientIds, periods, [key === 'gstr9_8a' ? 'GSTR9_8A' : 'GSTR9_CALC']);
    for (const r of rows) out.set(k(r.client_id, r.period_month), fromFiled(r));
    return out;
  }
  // The four registers read from the portal's own pages (src/utils/newPortalReports.ts).
  if (key === 'ims' || key === 'tdstcs' || key === 'liability2' || key === 'blocked_credit') {
    const type = { ims: 'IMS', tdstcs: 'TDS_TCS_CREDIT', liability2: 'LIABILITY_REG_2', blocked_credit: 'BLOCKED_CREDIT' }[key];
    let q = supabase.from('gst_filed_returns').select('client_id, period_month, return_type, status, updated_at, pulled_at').in('client_id', clientIds).eq('return_type', type);
    if (key !== 'ims') q = q.in('period_month', periods);
    const { data, error } = await q.order('updated_at', { ascending: true });
    if (error) throw error;
    for (const r of data || []) {
      const g = fromFiled(r);
      const kk = k(r.client_id, key === 'ims' ? '' : r.period_month);
      const prev = out.get(kk);
      // The IMS is one list, kept under the month it was read in: the latest good reading, with a later failure noted.
      if (!g.pulledAt && prev?.pulledAt) { out.set(kk, { ...prev, triedAt: g.triedAt, note: g.note }); continue; }
      out.set(kk, g.pulledAt && /^PARTLY READ/i.test(r.status || '') ? { ...g, state: 'partial', note: r.status } : g);
    }
    return out;
  }
  if (key === 'einvoice') {
    const { data, error } = await supabase.from('einvoice_pulls').select('client_id, period_month, status, message, pulled_at, recorded_at')
      .in('client_id', clientIds).eq('source', 'einvoice_excel').in('period_month', periods);
    if (error) throw error;
    for (const r of data || []) {
      const at = r.pulled_at || r.recorded_at;
      const ok = r.status === 'ok' || r.status === 'none';
      const prev = out.get(k(r.client_id, r.period_month));
      if (prev && prev.pulledAt && at && Date.parse(prev.pulledAt) >= Date.parse(at)) continue;
      out.set(k(r.client_id, r.period_month), ok
        ? { state: 'saved', pulledAt: at, note: r.status === 'none' ? 'No e-invoice for the month.' : null }
        : { state: 'failed', pulledAt: null, triedAt: at, note: r.message || r.status });
    }
    return out;
  }
  if (key === 'credit_ledger' || key === 'liability_ledger' || key === 'cash_ledger') {
    const table = key === 'credit_ledger' ? 'gst_credit_ledger_transactions' : key === 'liability_ledger' ? 'gst_liability_ledger_entries' : 'gst_cash_ledger_entries';
    const res = await raw(table).select('client_id, period_month, description, pulled_at, created_at').in('client_id', clientIds).in('period_month', periods);
    if (res.error) throw new Error(res.error.message);
    for (const r of (res.data || []) as { client_id: string; period_month: string; description: string | null; pulled_at: string | null; created_at: string | null }[]) {
      const kk = k(r.client_id, r.period_month);
      const at = r.pulled_at || r.created_at;
      const failed = String(r.description || '').startsWith('PULL FAILED');
      const cur = out.get(kk);
      if (failed) { if (!cur) out.set(kk, { state: 'failed', pulledAt: null, triedAt: at, note: r.description }); continue; }
      out.set(kk, { state: 'saved', pulledAt: later(at, cur?.pulledAt ?? null) });
    }
    return out;
  }
  if (key === 'revrclm' || key === 'rcmliab') {
    const table = key === 'revrclm' ? 'gst_credit_reversal_reclaim_entries' : 'gst_rcm_liability_itc_entries';
    // Kept per FY: `periods` here are one month per FY; the FY label is the key's period.
    const fys = [...new Set(periods.map((p) => fyOf(p).replace(/^FY /, '')))];
    const res = await raw(table).select('client_id, financial_year, pulled_at, created_at').in('client_id', clientIds);
    if (res.error) throw new Error(res.error.message);
    for (const r of (res.data || []) as { client_id: string; financial_year: string | null; pulled_at: string | null; created_at: string | null }[]) {
      const fy = String(r.financial_year || '');
      const p = periods.find((pp) => { const lab = fyOf(pp).replace(/^FY /, ''); return fy === lab || fy.replace(/^(\d{4})-(\d{4})$/, (_, a, b) => `${a}-${String(b).slice(-2)}`) === lab; });
      if (!p || !fys.length) continue;
      const kk = k(r.client_id, p);
      out.set(kk, { state: 'saved', pulledAt: later(r.pulled_at || r.created_at, out.get(kk)?.pulledAt ?? null) });
    }
    return out;
  }
  // Not kept by period: the client's last pull of the section, under the period key ''.
  const lifetime = async (table: string) => {
    const res = await raw(table).select('client_id, pulled_at').in('client_id', clientIds);
    if (res.error) throw new Error(res.error.message);
    for (const r of (res.data || []) as { client_id: string; pulled_at: string | null }[]) {
      const kk = k(r.client_id, '');
      out.set(kk, { state: 'saved', pulledAt: later(r.pulled_at, out.get(kk)?.pulledAt ?? null) });
    }
  };
  if (key === 'notices') {
    const { data, error } = await supabase.from('client_sync_status').select('client_id, last_success_at, last_attempt_at, last_status, last_message').in('client_id', clientIds);
    if (error) throw error;
    for (const r of data || []) {
      const failedLater = r.last_attempt_at && (!r.last_success_at || Date.parse(r.last_attempt_at) > Date.parse(r.last_success_at)) && r.last_status && !/^(ok|success|done)$/i.test(r.last_status);
      out.set(k(r.client_id, ''), r.last_success_at
        ? { state: 'saved', pulledAt: r.last_success_at, triedAt: failedLater ? r.last_attempt_at : null, note: failedLater ? r.last_message : null }
        : { state: r.last_attempt_at ? 'failed' : 'missing', pulledAt: null, triedAt: r.last_attempt_at, note: r.last_message });
    }
    return out;
  }
  if (key === 'refunds') { await lifetime('gst_refund_applications'); return out; }
  if (key === 'drc03') { await lifetime('gst_drc03_filings'); return out; }
  if (key === 'profile') { await lifetime('gst_taxpayer_profile'); return out; }
  if (key === 'challans') { await lifetime('gst_challans'); return out; }
  if (key === 'vendor_lookups') {
    const { data, error } = await supabase.from('vendor_lookup_runs').select('client_id, fy, kind, status, requested_at, finished_at, stop_reason')
      .in('client_id', clientIds).order('requested_at', { ascending: false }).limit(50);
    if (error) throw error;
    for (const r of data || []) {
      const kk = k(r.client_id, '');
      if (out.has(kk)) continue;
      const done = r.status === 'done' || r.status === 'finished' || r.status === 'completed';
      out.set(kk, done
        ? { state: 'saved', pulledAt: r.finished_at || r.requested_at }
        : { state: r.status === 'refused' || r.status === 'failed' || r.status === 'stalled' ? 'failed' : 'partial', pulledAt: null, triedAt: r.requested_at, note: `Last run ${r.status}${r.stop_reason ? `: ${r.stop_reason}` : ''}` });
    }
    return out;
  }
  return out;
}

const LIFETIME: PullSourceKey[] = ['ims', 'notices', 'refunds', 'drc03', 'profile', 'challans', 'vendor_lookups'];
const isLifetime = (k: PullSourceKey) => LIFETIME.includes(k);
/** Year statements: kept once per FY (8A and GSTR-9 figures at the FY's March; the RCM / reversal statements by FY). */
const YEARLY: PullSourceKey[] = ['gstr9_8a', 'gstr9_calc', 'revrclm', 'rcmliab', 'liability2', 'blocked_credit'];

const thisMonthIst = (): string => { const d = new Date(Date.now() + 330 * 60_000); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };

/** The months a report reads for the periods picked, and those picked that cannot be pulled yet. */
export function coverageMonths(scope: PullMonthScope, periods: string[]): { months: string[]; notYet: string[] } {
  const picked = sortPeriods(periods);
  const cap = idx(thisMonthIst());
  if (scope === 'none') return { months: [], notYet: [] };
  if (scope === 'once-per-fy') return { months: oneMonthPerFy(picked), notYet: [] };
  if (scope === 'fy') {
    const all = sortPeriods(picked.flatMap((p) => fyMonthsForKey(p).months));
    const months = fyMonthsUpTo(picked, 'last-month');
    return { months, notYet: all.filter((p) => !months.includes(p)) };
  }
  if (scope === 'fy-ledger') {
    const all = sortPeriods(picked.flatMap((p) => fyMonthsForKey(p).months));
    const months = fyMonthsUpTo(picked, 'this-month');
    return { months, notYet: all.filter((p) => !months.includes(p)) };
  }
  return { months: picked.filter((p) => idx(p) < cap), notYet: picked.filter((p) => idx(p) >= cap) };
}

/**
 * The coverage of a report for the client and periods picked: every source,
 * every month (or year, or the client's last sync), with its last pull.
 */
export async function loadPullCoverage(report: ReportDefinition, args: { clientId: string | null; periods: string[] }): Promise<PullCoverage> {
  const sources = reportSources(report);
  const scope = reportMonthScope(report);
  const { months, notYet } = coverageMonths(scope, args.periods);

  // Who is read: the client picked, a PAN's other GSTINs, or an all-clients report's clients of the month.
  let clientIds: string[] = args.clientId ? [args.clientId] : [];
  if (report.pull?.scope === 'pan' && args.clientId) clientIds = [args.clientId, ...(await panSiblings(args.clientId))];
  if (report.pull?.allClients) {
    const { data, error } = await supabase.from('filing_status').select('client_id').in('period_month', months).in('return_type', ['GSTR-3B', 'GSTR-3B (Q)']);
    if (error) throw error;
    clientIds = [...new Set((data || []).map((r) => r.client_id))];
  }
  const { data: cl } = clientIds.length ? await supabase.from('clients').select('id, name, gstin').in('id', clientIds) : { data: [] };
  const nameOf = new Map((cl || []).map((c) => [c.id, `${c.name}${c.gstin ? ` (${c.gstin})` : ''}`]));
  const clients = clientIds.map((id) => ({ id, name: nameOf.get(id) ?? id }));
  clients.sort((a, b) => (a.id === args.clientId ? -1 : b.id === args.clientId ? 1 : a.name.localeCompare(b.name)));

  const fyKeys = sortPeriods([...new Set((scope === 'once-per-fy' ? months : sortPeriods(args.periods)).map((p) => fyMonthsForKey(p).months[11]))]);
  const cells: CoverageCell[] = [];
  const loaded = await Promise.all(sources.map(async (key) => {
    const periodsFor = isLifetime(key) ? [''] : YEARLY.includes(key) ? fyKeys : months;
    const got = periodsFor.length ? await loadSource(key, clientIds, periodsFor) : new Map<string, Got>();
    return { key, periodsFor, got };
  }));
  for (const { key, periodsFor, got } of loaded) {
    for (const c of clients) {
      for (const p of periodsFor) {
        const g = got.get(`${c.id}|${p}`) ?? { state: 'missing' as const, pulledAt: null };
        cells.push({
          key, clientId: c.id, source: LABEL[key],
          period: p ? (YEARLY.includes(key) ? fyOf(p) : p) : null,
          periodLabel: !p ? 'All periods' : YEARLY.includes(key) ? fyOf(p) : monthWords(p),
          who: c.id === args.clientId ? null : c.name,
          state: g.state, pulledAt: g.pulledAt, triedAt: g.triedAt ?? null, note: g.note ?? null,
        });
      }
    }
  }
  const incomplete = sortPeriods(cells.filter((c) => c.state !== 'saved' && c.period && /^\d{2}\/\d{4}$/.test(c.period)).map((c) => c.period!));
  const fys = [...new Set(months.map(fyOf))];
  const rangeLabel = scope === 'none' ? 'Not kept by period: the client\'s last pull'
    : scope === 'once-per-fy' ? fys.join(', ')
    : `${fys.length ? `${fys.join(', ')}: ` : ''}${monthsRange(months)}`;
  return { rangeLabel, scope, months, sources, clients, cells, incomplete, notYet };
}

/** The stamps to attach to a built table (ReportTable.pulls). */
export const coverageStamps = (cov: PullCoverage): ReportPullStamp[] =>
  cov.cells.map(({ key: _k, clientId: _c, ...s }) => s);

/** Months a choice covers, for the page's words and for a forced Pull. */
export type PullChoice = { kind: 'missing' } | { kind: 'all' } | { kind: 'pick'; months: string[] };

/** The extension that runs a Pull's several jobs one after another (one click, one login per client). */
export const PULL_QUEUE_VERSION = '0.20.0';
export const runsQueue = (extVersion: string | null): boolean => !!extVersion && compareVersions(extVersion, PULL_QUEUE_VERSION) >= 0;

/** The first extension with the IMS, TDS / TCS credit, Liability Part II and blocked credit pulls; an older one would not know the page to open. */
export const NEW_PULLS_VERSION = '0.21.13';
const COMBINED_2A2B = '0.13.0';
const GSTR1_FULL = '0.19.1';

const NEW_PULL_MODES = new Set(['ims_pull', 'tdstcs_pull', 'liability2_pull', 'blockedcredit_pull']);
/** Why one of the four new pulls cannot run on this PC's extension; null when it can. */
export const newPullBlocked = (mode: string | undefined, extVersion: string | null): string | null =>
  !NEW_PULL_MODES.has(mode ?? '') || (extVersion && compareVersions(extVersion, NEW_PULLS_VERSION) >= 0) ? null
    : `This pull needs the GST Keeper Helper with extension ${NEW_PULLS_VERSION} or later${extVersion ? ` (this one is ${extVersion})` : ''}. Update the Helper, reload this page and Pull again.`;

/**
 * The jobs that pull exactly `months` again, every source of the report,
 * whatever is already held (the "Re-pull all" and "Pick months" choices).
 * Reports whose Pull is not about months (lookups) have no forced plan.
 */
export function forcedPlan(report: ReportDefinition, cov: PullCoverage, months: string[], extVersion: string | null): PullPlan | null {
  if (report.pull?.mode === 'gstin_search') return null;
  const picked = sortPeriods(months);
  if (!picked.length) return { jobs: [], note: 'No month picked.' };
  const old = newPullBlocked(report.pull?.mode, extVersion);
  if (old) return { jobs: [], blocked: old };
  const jobs: PullJob[] = [];
  const others = cov.clients.filter((c) => c.id !== cov.clients[0]?.id);
  const forClients = (make: (clientId?: string, who?: string) => void) => {
    make();
    for (const c of others) make(c.id, c.name);
  };
  const lab = (what: string, ps: string[], who?: string) => `${who ? `${who}: ` : ''}${what} of ${monthsRange(ps)}`;
  if (report.pull?.allClients) {
    const ids = cov.clients.map((c) => c.id);
    for (const m of picked) jobs.push({ mode: 'gstr3b_pull', periods: [m], clientIds: ids, label: `GSTR-3B of ${monthWords(m)} for ${ids.length} client${ids.length === 1 ? '' : 's'}` });
    return { jobs };
  }
  const src = new Set(cov.sources);
  const fyEnds = sortPeriods([...new Set(picked.map((p) => fyMonthsForKey(p).months[11]))]);
  if (src.has('gstr9_8a')) jobs.push({ mode: 'gstr9_8a_pull', periods: fyEnds, label: `GSTR-9 Table 8A of ${fyEnds.map(fyOf).join(', ')}` });
  if (src.has('gstr2a') || src.has('gstr2b')) {
    const both = src.has('gstr2a') && src.has('gstr2b');
    if (both && extVersion && compareVersions(extVersion, COMBINED_2A2B) >= 0) {
      forClients((clientId, who) => jobs.push({ mode: 'gstr2a2b_pull', periods: picked, want: Object.fromEntries(picked.map((p) => [p, ['2A', '2B']])), ...(clientId ? { clientId } : {}), label: lab('GSTR-2A and GSTR-2B', picked, who) }));
    } else {
      if (src.has('gstr2a')) forClients((clientId, who) => jobs.push({ mode: 'gstr2a_pull', periods: picked, ...(clientId ? { clientId } : {}), label: lab('GSTR-2A', picked, who) }));
      if (src.has('gstr2b')) forClients((clientId, who) => jobs.push({ mode: 'gstr2b_pull', periods: picked, ...(clientId ? { clientId } : {}), label: lab('GSTR-2B', picked, who) }));
    }
  }
  if (src.has('gstr9_calc') || (src.has('gstr9_8a'))) jobs.push({ mode: 'gstr9_pull', periods: fyEnds, label: `GSTR-9 system figures of ${fyEnds.map(fyOf).join(', ')}` });
  if (src.has('einvoice')) jobs.push({ mode: 'einvoice_year_pull', periods: picked, label: lab('e-invoice details', picked) });
  if (src.has('gstr1json')) {
    const mode = report.pull?.mode === 'gstr1_json_pull' ? 'gstr1_json_pull' : extVersion && compareVersions(extVersion, GSTR1_FULL) >= 0 ? 'gstr1_full_pull' : 'gstr1_json_pull';
    jobs.push({ mode, periods: picked, label: lab('filed GSTR-1', picked) });
  }
  for (const [key, mode] of [['gstr3b', 'gstr3b_pull'], ['gstr1', 'gstr1_pull']] as const) {
    if (src.has(key)) forClients((clientId, who) => jobs.push({ mode, periods: picked, ...(clientId ? { clientId } : {}), label: lab(LABEL[key], picked, who) }));
  }
  for (const [key, mode] of [['credit_ledger', 'creditledgertxn'], ['liability_ledger', 'liabilityledger'], ['cash_ledger', 'cashledger']] as const) {
    if (src.has(key)) jobs.push({ mode, periods: picked, label: lab(LABEL[key], picked) });
  }
  for (const [key, mode] of [['revrclm', 'revrclm_pull'], ['rcmliab', 'rcmliab_pull']] as const) {
    if (src.has(key)) { const one = oneMonthPerFy(picked); jobs.push({ mode, periods: one, label: `${LABEL[key]} of ${one.map(fyOf).join(', ')}` }); }
  }
  if (src.has('tdstcs')) jobs.push({ mode: 'tdstcs_pull', periods: picked, label: lab(LABEL.tdstcs, picked) });
  for (const [key, mode] of [['liability2', 'liability2_pull'], ['blocked_credit', 'blockedcredit_pull']] as const) {
    if (src.has(key)) { const one = oneMonthPerFy(picked); jobs.push({ mode, periods: one, label: `${LABEL[key]} of ${one.map(fyOf).join(', ')}` }); }
  }
  // The selected client's jobs first: they need no switch of login.
  jobs.sort((a, b) => Number(!!a.clientId) - Number(!!b.clientId));
  return { jobs };
}

/** The months a plan's jobs touch (MM/YYYY), for the dialog's "will fetch" column. */
export const planMonths = (plan: PullPlan | null): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  for (const j of plan?.jobs ?? []) {
    const add = (p: string, what: string) => { if (!out.has(p)) out.set(p, new Set()); out.get(p)!.add(what); };
    for (const p of j.periods) {
      if (j.want?.[p]) for (const w of j.want[p]) add(p, `GSTR-${w}`);
      else add(p, modeWords(j.mode));
    }
  }
  return out;
};

export const modeWords = (mode: string): string => ({
  gstr3b_pull: 'GSTR-3B', gstr1_pull: 'GSTR-1', gstr2a_pull: 'GSTR-2A', gstr2b_pull: 'GSTR-2B', gstr2a2b_pull: 'GSTR-2A and GSTR-2B',
  gstr1_json_pull: 'GSTR-1 (filed JSON)', gstr1_full_pull: 'GSTR-1 (filed JSON)', einvoice_year_pull: 'E-invoice details',
  creditledgertxn: 'Credit Ledger', liabilityledger: 'Liability Ledger', cashledger: 'Cash Ledger',
  revrclm_pull: LABEL.revrclm, rcmliab_pull: LABEL.rcmliab, gstr9_8a_pull: 'GSTR-9 Table 8A', gstr9_pull: 'GSTR-9 system figures',
  ims_pull: LABEL.ims, tdstcs_pull: LABEL.tdstcs, liability2_pull: LABEL.liability2, blockedcredit_pull: LABEL.blocked_credit,
  notices: 'Notices and orders', refunds: 'Refunds', refund_docs: 'Refund documents', drc03: 'DRC-03', taxpayerprofile: 'Taxpayer profile',
  challans: 'Challans', gstin_search: 'Vendor GSTIN lookups', einvoice_status: 'IRP e-invoice status',
} as Record<string, string>)[mode] ?? mode;

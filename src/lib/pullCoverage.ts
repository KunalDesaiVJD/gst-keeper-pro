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
import { fyMonthsUpTo, oneMonthPerFy, panSiblings } from '@/lib/reportPullPlans';
import { compareVersions } from '@/lib/extensionVersion';
import { classifyGstr1Json, classifyHeld, type HeldVerdict } from '@/lib/pullState';
import { areaStatus, classifyArea, GSTR1_JSON_COLS, gstr1JsonProbe, heldRows, rawTable as raw, readAll, yearKey, type PullArea } from '@/lib/heldReturns';

/** Every source a report can read from a portal pull. */
export type PullSourceKey =
  | 'gstr3b' | 'gstr1' | 'gstr2a' | 'gstr2b' | 'gstr1json' | 'gstr1any' | 'einvoice'
  | 'credit_ledger' | 'liability_ledger' | 'cash_ledger' | 'revrclm' | 'rcmliab'
  | 'gstr9_8a' | 'gstr9_calc'
  | 'ims' | 'tdstcs' | 'liability2' | 'blocked_credit'
  | 'notices' | 'refunds' | 'drc03' | 'profile' | 'challans' | 'vendor_lookups';

/** How a report's months are counted: the months picked, the whole FY, one statement a year, or none. */
export type PullMonthScope = 'selected' | 'fy' | 'fy-ledger' | 'once-per-fy' | 'none';

const LABEL: Record<PullSourceKey, string> = {
  gstr3b: 'GSTR-3B', gstr1: 'GSTR-1', gstr2a: 'GSTR-2A', gstr2b: 'GSTR-2B', gstr1json: 'GSTR-1 (filed JSON)',
  // The portal's section summary or the filed file, whichever is held in full.
  gstr1any: 'GSTR-1',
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

const later = (a: string | null | undefined, b: string | null | undefined) => (a && (!b || Date.parse(a) > Date.parse(b)) ? a : b ?? null);

/** pullState.ts's verdict as a stamp: 'incomplete' is the stamps' `partial`. */
const STAMP: Record<HeldVerdict['state'], Got['state']> = { complete: 'saved', incomplete: 'partial', failed: 'failed', none: 'missing' };
const got = (v: HeldVerdict): Got => ({ state: STAMP[v.state], pulledAt: v.pulledAt, triedAt: v.triedAt, note: v.reason });

const RETURN_TYPE: Partial<Record<PullSourceKey, string>> = { gstr3b: 'GSTR3B', gstr1: 'GSTR1', gstr2a: 'GSTR2A', gstr2b: 'GSTR2B' };

/** A row of the new portal registers: its last good reading, and a failure since. */
function fromFiled(r: { status: string | null; updated_at: string | null; pulled_at: string | null }): Got {
  const failed = /^PULL FAILED/i.test(r.status || '');
  if (!r.pulled_at) return { state: failed ? 'failed' : 'missing', pulledAt: null, triedAt: r.updated_at, note: failed ? r.status : null };
  return { state: 'saved', pulledAt: r.pulled_at, triedAt: failed ? r.updated_at : null, note: failed ? r.status : null };
}

/** The last pull of each (client, period) of a source. Keys: `${clientId}|${period}`. */
async function loadSource(key: PullSourceKey, clientIds: string[], periods: string[]): Promise<Map<string, Got>> {
  const out = new Map<string, Got>();
  const k = (c: string, p: string) => `${c}|${p}`;
  const rt = RETURN_TYPE[key];
  if (rt) {
    for (const r of await heldRows(clientIds, periods, [rt])) out.set(k(r.clientId, r.period), got(classifyHeld(r.probe)));
    return out;
  }
  if (key === 'gstr1json') {
    for (const r of await heldRows(clientIds, periods, ['GSTR1'], GSTR1_JSON_COLS)) out.set(k(r.clientId, r.period), got(classifyGstr1Json(gstr1JsonProbe(r))));
    return out;
  }
  if (key === 'gstr1any') {
    for (const r of await heldRows(clientIds, periods, ['GSTR1'], GSTR1_JSON_COLS)) {
      const bySummary = classifyHeld(r.probe), byFile = classifyGstr1Json(gstr1JsonProbe(r));
      const rank = { complete: 3, incomplete: 2, failed: 1, none: 0 };
      out.set(k(r.clientId, r.period), got(rank[byFile.state] > rank[bySummary.state] ? byFile : bySummary));
    }
    return out;
  }
  if (key === 'gstr9_8a' || key === 'gstr9_calc') {
    for (const r of await heldRows(clientIds, periods, [key === 'gstr9_8a' ? 'GSTR9_8A' : 'GSTR9_CALC'])) out.set(k(r.clientId, r.period), got(classifyHeld(r.probe)));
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
  // A ledger or statement: its rows, and its last pull's result (gst_pull_status) where the database has it.
  type Held = { at: string | null; failedNote: string | null; failedAt: string | null };
  const entries = async (table: string, keyCol: string, clientFilter: (q: ReturnType<ReturnType<typeof raw>['select']>) => ReturnType<ReturnType<typeof raw>['select']>) => {
    const res = await readAll(() => clientFilter(raw(table).select(`client_id, ${keyCol}, description, pulled_at, created_at`).in('client_id', clientIds)));
    if (res.error) throw new Error(res.error.message);
    const held = new Map<string, Held>();
    for (const r of res.data) {
      const kk = k(String(r.client_id), yearKey(String(r[keyCol] ?? '')));
      const cur = held.get(kk) ?? { at: null, failedNote: null, failedAt: null };
      const at = (r.pulled_at || r.created_at) as string | null;
      const d = String(r.description || '');
      if (d.startsWith('PULL FAILED')) { cur.failedNote = d; cur.failedAt = later(at, cur.failedAt); } else cur.at = later(at, cur.at);
      held.set(kk, cur);
    }
    return held;
  };
  if (key === 'credit_ledger' || key === 'liability_ledger' || key === 'cash_ledger') {
    const table = key === 'credit_ledger' ? 'gst_credit_ledger_transactions' : key === 'liability_ledger' ? 'gst_liability_ledger_entries' : 'gst_cash_ledger_entries';
    const [held, tried] = await Promise.all([entries(table, 'period_month', (q) => q.in('period_month', periods)), areaStatus(key, clientIds)]);
    for (const c of clientIds) for (const p of periods) {
      const kk = k(c, p);
      if (held.has(kk) || tried.has(kk)) out.set(kk, got(classifyArea(tried.get(kk), held.get(kk))));
    }
    return out;
  }
  if (key === 'revrclm' || key === 'rcmliab') {
    // Kept per FY: `periods` here are one month per FY.
    const [held, tried] = await Promise.all([
      entries(key === 'revrclm' ? 'gst_credit_reversal_reclaim_entries' : 'gst_rcm_liability_itc_entries', 'financial_year', (q) => q),
      areaStatus(key === 'revrclm' ? 'credit_reversal' : 'rcm_statement', clientIds),
    ]);
    for (const c of clientIds) for (const p of periods) {
      const kk = k(c, yearKey(fyOf(p)));
      if (held.has(kk) || tried.has(kk)) out.set(k(c, p), got(classifyArea(tried.get(kk), held.get(kk))));
    }
    return out;
  }
  // Not kept by period: the client's last pull of the section, under the period key ''.
  const lifetime = async (table: string, area: PullArea | null) => {
    const [res, tried] = await Promise.all([
      readAll(() => raw(table).select('client_id, pulled_at').in('client_id', clientIds)),
      area ? areaStatus(area, clientIds) : Promise.resolve(new Map<string, never>()),
    ]);
    if (res.error) throw new Error(res.error.message);
    const held = new Map<string, Held>();
    for (const r of res.data) held.set(String(r.client_id), { at: later(r.pulled_at as string | null, held.get(String(r.client_id))?.at ?? null), failedNote: null, failedAt: null });
    for (const c of clientIds) {
      // Whole-history pulls: whatever period key the pull wrote, the latest try speaks for the client.
      const last = [...tried.entries()].filter(([kk]) => kk.startsWith(`${c}|`)).map(([, v]) => v)
        .sort((a, b) => String(b.lastAttemptAt ?? '').localeCompare(String(a.lastAttemptAt ?? '')))[0];
      if (held.has(c) || last) out.set(k(c, ''), got(classifyArea(last, held.get(c))));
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
  if (key === 'refunds') { await lifetime('gst_refund_applications', 'refunds'); return out; }
  if (key === 'drc03') { await lifetime('gst_drc03_filings', 'drc03'); return out; }
  if (key === 'profile') { await lifetime('gst_taxpayer_profile', null); return out; }
  if (key === 'challans') { await lifetime('gst_challans', 'challans'); return out; }
  if (key === 'vendor_lookups') {
    const { data, error } = await supabase.from('vendor_lookup_runs').select('client_id, fy, kind, status, requested_at, heartbeat_at, finished_at, stop_reason')
      .in('client_id', clientIds).order('requested_at', { ascending: false }).limit(50);
    if (error) throw error;
    for (const r of data || []) {
      const kk = k(r.client_id, '');
      if (out.has(kk)) continue;
      const done = r.status === 'done' || r.status === 'finished' || r.status === 'completed';
      // Open and silent for half an hour: the extension's tab was closed or lost.
      const silent = !done && !r.finished_at && /^(planned|started|running)$/.test(r.status) && Date.now() - Date.parse(r.heartbeat_at || r.requested_at) > 30 * 60_000;
      out.set(kk, silent
        ? { state: 'failed', pulledAt: null, triedAt: r.heartbeat_at || r.requested_at, note: 'The last run stopped without a word from the extension; Pull again.' }
        : done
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
  for (const [key, mode] of [['gstr3b', 'gstr3b_pull'], ['gstr1', 'gstr1_pull'], ['gstr1any', 'gstr1_pull']] as const) {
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

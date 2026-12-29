// The Vendor GSTIN Risk report's Pull (extension 0.19.3, mode gstin_search):
// which supplier GSTINs of the client to look up on the portal's logged-in
// Search Taxpayer, and, first, the FY's GSTR-2A / 2B months the report reads
// that are not pulled yet. docs/VENDOR_GSTIN_RISK.md, "Search Taxpayer lookup"
// and "Run ledger".
//
// The client's suppliers over the FY of the months picked come from every
// place the app holds them: the portal-pulled GSTR-2A / GSTR-2B
// (gst_filed_returns, every `ctin` in the summary), Import 2B's documents
// (twob_import_docs.supplier_gstin), the books register
// (books_register.supplier_gstin) and the vendor master uploaded on the report
// (vendor_master_entries.gstin). Only well-formed GSTINs with a good check
// character are asked (a mistyped one would only waste a portal request).
//
// Order of the lookups: first the GSTINs whose answer the report still needs
// (its own `pullGstins`: enough ITC turns on the registration or on the filing
// table, the largest first), then missing (no ok / not_found lookup, or the last
// attempt errored after the last answer), then stale (an answer older than
// LOOKUP_FRESH_DAYS, the oldest first); with none of either, all of them again
// (a refresh). The action 'missing' ("Pull only what is needed") asks the first group only.
// At most MAX_PER_PULL per click; the next click takes the rest.
//
// The plan also records the run (vendor_lookup_runs, migration
// 20261128120000): a 'planned' row just before the lookup job is sent (its id
// rides on the job as run_id, and the extension updates it as it goes), or a
// 'refused' row when the extension is missing or too old, so a Pull that
// never started still leaves a trace the report shows.
import { ownFigures } from '@/lib/heldReturns';
import { shortOf2A } from '@/lib/pullState';
import { supabase } from '@/integrations/supabase/client';
import type { PullJob, PullPlan, PullRun } from '@/lib/reportRegistry';
import { fyMonthsForKey } from '@/utils/allClientsReports';
import { compareVersions } from '@/lib/extensionVersion';
import { assessVendors } from '@/lib/vendorRisk/engine';
import { checkGstin, normGstin } from '@/lib/vendorRisk/gstin';
import { loadVendorRiskInput } from '@/lib/vendorRisk/load';
import { findRow, statementFromRow } from '@/lib/itcReco/sources';
import { isDue } from '@/lib/itcReco/fy8a';
import { istToday } from '@/lib/itcReco/dates';
import type { StatementRow } from '@/lib/itcReco/types';
import { fyOfPeriod } from '@/lib/reply/periods';

/** The extension that runs Search Taxpayer lookups with a run ledger (mode gstin_search). */
export const GSTIN_SEARCH_VERSION = '0.19.3';
export const GSTIN_SEARCH_MODE = 'gstin_search';
/** A lookup newer than this counts as fresh. */
export const LOOKUP_FRESH_DAYS = 30;
/** GSTINs per Pull (each looked up on the portal's own Search Taxpayer page, about 10 to 15 seconds each). */
export const MAX_PER_PULL = 150;
/** The first extension that reads the filing table behind its Financial Year dropdown. */
export const FILING_TABLE_VERSION = '0.21.14';
/** The Pull action that asks only the GSTINs the report still needs an answer for ("Pull only what is needed"). */
export const REPULL_MISSING = 'missing';
/** The extension that checks e-invoice enablement on the IRP's public search (mode einvoice_status). */
export const EINVOICE_STATUS_VERSION = '0.19.9';
export const EINVOICE_STATUS_MODE = 'einvoice_status';
/** The Pull action that checks e-invoice enablement on the IRP ("Check e-invoice on IRP"). */
export const EINVOICE_ACTION = 'einvoice';
/** GSTINs per IRP check (each needs its CAPTCHA filled). */
export const MAX_EINV_PER_PULL = 100;
/** The extension that runs gstr2a2b_pull (one login, per-month want). */
const COMBINED_2A2B_VERSION = '0.13.0';

const PAGE = 1000;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (p: string) => `${MON[+p.slice(0, 2) - 1] ?? '?'} ${p.slice(3)}`;
const pIdx = (p: string) => +p.slice(3) * 12 + +p.slice(0, 2);
const listMonths = (ps: string[]) => (ps.length <= 4 ? ps.map(monthLabel).join(', ') : `${ps.length} months, ${monthLabel(ps[0])} to ${monthLabel(ps[ps.length - 1])}`);

/** Every `ctin` (supplier GSTIN) anywhere in a pulled 2A / 2B summary. */
export const ctinsIn = (node: unknown, out: Set<string> = new Set(), depth = 0): Set<string> => {
  if (!node || typeof node !== 'object' || depth > 8) return out;
  if (Array.isArray(node)) { for (const x of node) ctinsIn(x, out, depth + 1); return out; }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'ctin' && typeof v === 'string') out.add(normGstin(v));
    else if (v && typeof v === 'object') ctinsIn(v, out, depth + 1);
  }
  return out;
};

/** All rows of a query, a page at a time (PostgREST caps one answer). */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error instanceof Error ? error : new Error((error as { message?: string })?.message || 'read failed');
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/** The client's supplier GSTINs over the months, valid ones only, and the client's own GSTIN left out. */
export async function supplierGstins(clientId: string, months: string[]): Promise<string[]> {
  const found = new Set<string>();
  const [own, filed, docs, books, master] = await Promise.all([
    supabase.from('clients').select('gstin').eq('id', clientId).maybeSingle(),
    allRows<{ summary: unknown }>((a, b) => supabase.from('gst_filed_returns').select('summary')
      .eq('client_id', clientId).in('return_type', ['GSTR2A', 'GSTR2B']).in('period_month', months).range(a, b)),
    allRows<{ supplier_gstin: string | null }>((a, b) => supabase.from('twob_import_docs').select('supplier_gstin')
      .eq('client_id', clientId).in('period_month', months).not('supplier_gstin', 'is', null).range(a, b)),
    allRows<{ supplier_gstin: string | null }>((a, b) => supabase.from('books_register').select('supplier_gstin')
      .eq('client_id', clientId).in('period_month', months).not('supplier_gstin', 'is', null).range(a, b)),
    allRows<{ gstin: string | null }>((a, b) => supabase.from('vendor_master_entries').select('gstin')
      .eq('client_id', clientId).range(a, b)),
  ]);
  for (const r of filed) ctinsIn(r.summary, found);
  for (const r of docs) if (r.supplier_gstin) found.add(normGstin(r.supplier_gstin));
  for (const r of books) if (r.supplier_gstin) found.add(normGstin(r.supplier_gstin));
  for (const r of master) if (r.gstin) found.add(normGstin(r.gstin));
  const self = normGstin(own.data?.gstin ?? '');
  return [...found].filter((g) => g && g !== self && checkGstin(g).valid).sort();
}

/** Per GSTIN: when it was last answered (ok / not_found) and when a lookup of it last failed. */
export interface LookupState { answeredAt: string | null; erroredAt: string | null }

async function lookupStates(gstins: string[], tables: { latest: string; rows: string } = { latest: 'vendor_gstin_latest', rows: 'vendor_gstin_lookups' }): Promise<Map<string, LookupState>> {
  type Q = { select: (c: string) => { in: (c: string, v: string[]) => PromiseLike<{ data: { gstin: string | null; looked_up_at: string | null }[] | null; error: unknown }> & { eq: (c: string, v: string) => PromiseLike<{ data: { gstin: string | null; looked_up_at: string | null }[] | null; error: unknown }> } } };
  const from = (t: string) => supabase.from(t as never) as unknown as Q;
  const at = new Map<string, LookupState>();
  const get = (g: string) => at.get(g) ?? (at.set(g, { answeredAt: null, erroredAt: null }), at.get(g)!);
  for (let i = 0; i < gstins.length; i += 200) {
    const chunk = gstins.slice(i, i + 200);
    const { data, error } = await from(tables.latest).select('gstin, looked_up_at').in('gstin', chunk);
    if (error) throw error;
    for (const r of data || []) if (r.gstin && r.looked_up_at) get(r.gstin).answeredAt = r.looked_up_at;
    const errs = await from(tables.rows).select('gstin, looked_up_at').in('gstin', chunk).eq('status', 'error');
    if (errs.error) throw errs.error;
    for (const r of errs.data || []) {
      if (!r.gstin || !r.looked_up_at) continue;
      const s = get(r.gstin);
      if (!s.erroredAt || r.looked_up_at > s.erroredAt) s.erroredAt = r.looked_up_at;
    }
  }
  return at;
}

/**
 * Missing: no answer at all, or the last attempt failed after the last answer
 * (an error never hides a good answer in the report, but it is asked again).
 */
export const isMissingLookup = (s: LookupState | undefined): boolean =>
  !s || !s.answeredAt || (!!s.erroredAt && Date.parse(s.erroredAt) > Date.parse(s.answeredAt));

/**
 * The lookup queue: missing first (never answered first, then the oldest
 * failure), then stale answers (oldest first); fresh answers only on a refresh
 * (nothing missing or stale) and never for 'missing'.
 */
export function lookupQueue(gstins: string[], states: Map<string, LookupState>, nowMs: number, action?: string): { queue: string[]; missing: number; stale: number; refresh: boolean } {
  const cutoff = nowMs - LOOKUP_FRESH_DAYS * 24 * 60 * 60 * 1000;
  const missing = gstins.filter((g) => isMissingLookup(states.get(g)));
  const stale = gstins.filter((g) => !isMissingLookup(states.get(g)) && Date.parse(states.get(g)!.answeredAt!) < cutoff);
  const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
  const byMissing = (a: string, b: string) => t(states.get(a)?.answeredAt) - t(states.get(b)?.answeredAt)
    || t(states.get(a)?.erroredAt) - t(states.get(b)?.erroredAt) || a.localeCompare(b);
  const byAge = (a: string, b: string) => t(states.get(a)?.answeredAt) - t(states.get(b)?.answeredAt) || a.localeCompare(b);
  if (action === REPULL_MISSING) return { queue: [...missing].sort(byMissing), missing: missing.length, stale: stale.length, refresh: false };
  const refresh = !missing.length && !stale.length;
  const queue = refresh ? [...gstins].sort(byAge) : [...[...missing].sort(byMissing), ...[...stale].sort(byAge)];
  return { queue, missing: missing.length, stale: stale.length, refresh };
}

/** What the report itself still needs from the portal (null: it could not be worked out, so the plan falls back on the missing lookups). */
async function neededLookups(clientId: string, fy: string): Promise<string[] | null> {
  try { return assessVendors(await loadVendorRiskInput(clientId, fy)).pullGstins; }
  catch (e) { console.warn('vendor risk: could not work out the lookups needed', e); return null; }
}

/**
 * The needed GSTINs put first. One already answered is needed only for its
 * filing table, which an extension before FILING_TABLE_VERSION cannot read:
 * asking it again would bring nothing, so it is left out and counted.
 */
export function neededFirst(q: { queue: string[] }, needed: string[] | null, states: Map<string, LookupState>, extVersion: string | null | undefined, onlyNeeded: boolean): { queue: string[]; needed: number; tooOld: number } {
  if (!needed) return { queue: q.queue, needed: 0, tooOld: 0 };
  const reads = !extVersion || compareVersions(extVersion, FILING_TABLE_VERSION) >= 0;
  const ask = needed.filter((g) => reads || isMissingLookup(states.get(g)));
  const set = new Set(ask);
  return { queue: onlyNeeded ? ask : [...ask, ...q.queue.filter((g) => !set.has(g))], needed: ask.length, tooOld: needed.length - ask.length };
}

const fyMonthsOf = (periods: string[]): string[] =>
  [...new Set(periods.filter((p) => /^\d{2}\/\d{4}$/.test(p)).flatMap((p) => fyMonthsForKey(p).months))].sort((a, b) => pIdx(a) - pIdx(b));

/**
 * The FY's GSTR-2A / 2B months the report reads that are due and not usable
 * (not pulled, failed, pulled empty when it should hold documents, or held with
 * a gap: suppliers of the 2A skipped, a large 2B without its documents), as one
 * gstr2a2b_pull (0.13.0 and later) or one pull per return; the same reading
 * of a stored month as the report's (statementFromRow). A 2B the portal did
 * not generate is not asked again.
 */
export async function planVendorStatements(clientId: string, months: string[], extVersion: string | null | undefined, today = istToday()): Promise<{ jobs: PullJob[]; missing2A: string[]; missing2B: string[] }> {
  const { data, error } = await supabase
    .from('gst_filed_returns')
    .select('period_month, return_type, status, summary, updated_at')
    .eq('client_id', clientId)
    .in('return_type', ['GSTR2A', 'GSTR2B'])
    .in('period_month', months);
  if (error) throw error;
  const rows: StatementRow[] = (await ownFigures(clientId, data || [])).map((r) => ({ source: r.return_type === 'GSTR2A' ? '2A' : '2B', period: r.period_month, status: r.status, summary: r.summary, updatedAt: r.updated_at }));
  const want = new Map<string, ('2A' | '2B')[]>();
  for (const p of months) {
    for (const s of ['2A', '2B'] as const) {
      if (!isDue(s, p, today)) continue;
      const m = statementFromRow(findRow(rows, s, p), s, p).meta;
      if (m.state === 'not_generated') continue;
      if (m.state !== 'ready' || m.suspectEmpty || m.summaryOnly || shortOf2A(m)) want.set(p, [...(want.get(p) ?? []), s]);
    }
  }
  const sorted = [...want.keys()].sort((a, b) => pIdx(a) - pIdx(b));
  const missing2A = sorted.filter((p) => want.get(p)!.includes('2A'));
  const missing2B = sorted.filter((p) => want.get(p)!.includes('2B'));
  if (!sorted.length) return { jobs: [], missing2A, missing2B };
  const words = [missing2A.length ? `GSTR-2A of ${listMonths(missing2A)}` : '', missing2B.length ? `GSTR-2B of ${listMonths(missing2B)}` : ''].filter(Boolean).join(' and ');
  if (extVersion && compareVersions(extVersion, COMBINED_2A2B_VERSION) >= 0) {
    const w: Record<string, string[]> = {};
    for (const p of sorted) w[p] = want.get(p)!;
    return { jobs: [{ mode: 'gstr2a2b_pull', periods: sorted, want: w, label: words }], missing2A, missing2B };
  }
  const jobs: PullJob[] = [];
  if (missing2A.length) jobs.push({ mode: 'gstr2a_pull', periods: missing2A, label: `GSTR-2A of ${listMonths(missing2A)}` });
  if (missing2B.length) jobs.push({ mode: 'gstr2b_pull', periods: missing2B, label: `GSTR-2B of ${listMonths(missing2B)}` });
  return { jobs, missing2A, missing2B };
}

/** Why a lookup Pull cannot start with this extension, or null. */
export const lookupRefusal = (extVersion: string | null | undefined): string | null => {
  // Only a 0.19.0+ extension knows the mode (an older one would run its ledger chain instead);
  // 0.19.3 is asked for: it records the run (vendor_lookup_runs) and falls back to the public page.
  if (extVersion === undefined) return null;
  if (!extVersion) return `No GST Keeper browser extension answered this page, so the vendor lookups did not start: install or enable extension v${GSTIN_SEARCH_VERSION} or later, reload this page and click Pull again.`;
  if (compareVersions(extVersion, GSTIN_SEARCH_VERSION) < 0) {
    return `The vendor lookups did not start: they need browser extension v${GSTIN_SEARCH_VERSION} or later and this one is v${extVersion}. Reload it from the updated extension folder (chrome://extensions → Reload), reload this page and click Pull again.`;
  }
  return null;
};

/** One update of a run row (the app's side: a refused start). */
export async function updateLookupRun(id: string, patch: { status?: string; stop_reason?: string | null; finished_at?: string | null }): Promise<void> {
  const { error } = await supabase.from('vendor_lookup_runs').update(patch).eq('id', id);
  if (error) throw error;
}

/**
 * The Pull plan. `extVersion` is what ReportsPage passes every plan (the
 * installed extension's version, null when none answered); a caller that
 * leaves it out is not gated.
 */
export const planVendorGstinSearch = async (args: { clientId: string; periods: string[]; extVersion?: string | null; action?: string }): Promise<PullPlan> => {
  const months = fyMonthsOf(args.periods);
  if (!months.length) return { jobs: [], note: 'Pick a month first: the suppliers are those of its financial year.' };
  const fy = fyOfPeriod(months[0]);
  if (args.action === EINVOICE_ACTION) return planVendorEinvoice(args.clientId, months, fy, args.extVersion);
  const refusal = lookupRefusal(args.extVersion);
  // 2A / 2B pulls run on any extension the app accepts; only the lookups are gated.
  const st = await planVendorStatements(args.clientId, months, args.extVersion ?? null);
  const gstins = await supplierGstins(args.clientId, months);
  const states = gstins.length ? await lookupStates(gstins) : new Map<string, LookupState>();
  const q = lookupQueue(gstins, states, Date.now(), args.action);
  const only = args.action === REPULL_MISSING;
  const n = neededFirst(q, gstins.length ? await neededLookups(args.clientId, fy) : null, states, args.extVersion, only);
  const queue = n.queue;
  const batch = queue.slice(0, MAX_PER_PULL);
  const more = queue.length - batch.length;
  const lookupJob: PullJob | null = !refusal && batch.length ? {
    mode: GSTIN_SEARCH_MODE,
    // The FY's first month: the extension reads the FY from it (the filing table's ask by FY).
    periods: months.slice(0, 1),
    gstins: batch,
    label: `the GST registration of ${batch.length} supplier GSTIN${batch.length === 1 ? '' : 's'} (Search Taxpayer)`,
  } : null;

  const notes: string[] = [];
  if (st.jobs.length) notes.push(`The report reads every month's GSTR-2A / 2B of FY ${fy}: pulling the ${st.jobs.map((j) => j.label).join('; ')} first${lookupJob ? '; the vendor lookups start on the next Pull' : ''}.`);
  if (!gstins.length) {
    notes.push(st.jobs.length
      ? 'No supplier GSTIN is known yet: the suppliers are read from the 2A / 2B once pulled.'
      : 'No supplier GSTIN found for this client in the year (GSTR-2A / 2B, Import 2B, the books register or a vendor master). Pull the 2A / 2B or upload a vendor master first.');
  } else if (only && !queue.length) {
    notes.push('Nothing to look up: no open point of the report turns on a portal answer it does not have. Pull asks the remaining GSTINs all the same.');
  } else if (lookupJob) {
    if (n.needed) notes.push(`${n.needed} GSTIN${n.needed === 1 ? '' : 's'} the report still needs an answer for${only ? ', the largest ITC first' : ' first'}.`);
    if (!only) {
      if (q.refresh) notes.push(`Every supplier GSTIN was looked up in the last ${LOOKUP_FRESH_DAYS} days; looking them up again.`);
      else notes.push(`${q.missing} GSTIN${q.missing === 1 ? '' : 's'} with no answer or a failed last attempt, ${q.stale} older than ${LOOKUP_FRESH_DAYS} days.`);
    }
    if (more > 0) notes.push(`${more} more GSTIN${more === 1 ? '' : 's'} left for the next Pull (at most ${MAX_PER_PULL} a Pull).`);
  }
  if (n.tooOld) notes.push(`${n.tooOld} more need the vendor's filing table, which extension v${FILING_TABLE_VERSION} or later reads.`);
  const jobs = [...st.jobs, ...(lookupJob ? [lookupJob] : [])];
  const blocked = refusal && batch.length ? refusal : undefined;

  const recordRun: PullPlan['recordRun'] = async ({ job, actorId, extVersion, refused }) => {
    const isLookup = !!job && job.mode === GSTIN_SEARCH_MODE;
    const why = refused || (!isLookup ? blocked : undefined);
    if (!isLookup && !why) return null;
    const asked = isLookup ? job!.gstins ?? [] : batch;
    const { data, error } = await supabase.from('vendor_lookup_runs').insert({
      client_id: args.clientId,
      kind: 'gstin_search',
      fy,
      requested_by: actorId,
      planned: asked.length,
      gstins: asked,
      extension_version: extVersion,
      status: isLookup && !refused ? 'planned' : 'refused',
      stop_reason: isLookup && !refused ? null : why ?? null,
      finished_at: isLookup && !refused ? null : new Date().toISOString(),
      detail: { action: args.action ?? 'pull', missing: q.missing, stale: q.stale, refresh: q.refresh, needed: n.needed, left: more, gstr2a_missing: st.missing2A, gstr2b_missing: st.missing2B },
    }).select('id').single();
    if (error || !data) {
      // The ledger is a record, not a gate: a database without the migration still pulls.
      console.warn('vendor_lookup_runs: could not record the run', error);
      return null;
    }
    if (!isLookup || refused) return null;
    const run: PullRun = {
      id: data.id,
      failed: async (reason: string) => {
        try { await updateLookupRun(data.id, { status: 'refused', stop_reason: `The extension did not start the lookups: ${reason}`, finished_at: new Date().toISOString() }); }
        catch (e) { console.warn('vendor_lookup_runs: could not record the refusal', e); }
      },
    };
    return run;
  };

  return { jobs, ...(notes.length ? { note: notes.join(' ') } : {}), ...(blocked ? { blocked } : {}), recordRun };
};

/** Why an IRP e-invoice check cannot start with this extension, or null. */
export const einvoiceRefusal = (extVersion: string | null | undefined): string | null => {
  if (extVersion === undefined) return null;
  if (!extVersion) return `No GST Keeper browser extension answered this page, so the IRP e-invoice check did not start: install or enable extension v${EINVOICE_STATUS_VERSION} or later, reload this page and click Pull → Check e-invoice on IRP again.`;
  if (compareVersions(extVersion, EINVOICE_STATUS_VERSION) < 0) {
    return `The IRP e-invoice check did not start: it needs browser extension v${EINVOICE_STATUS_VERSION} or later and this one is v${extVersion}. Reload it from the updated extension folder (chrome://extensions → Reload), reload this page and try again.`;
  }
  return null;
};

/**
 * Pull → Check e-invoice on IRP: the supplier GSTINs with no IRP answer (or a
 * failed last check) first, then answers older than LOOKUP_FRESH_DAYS; with
 * none of either, all of them again. One job of mode einvoice_status on the
 * IRP's public "e-Invoice Status of Taxpayer" search (no GST portal login;
 * each CAPTCHA filled by the firm's own CAPTCHA extension or a person),
 * recorded as a vendor_lookup_runs row of kind einvoice_status.
 */
async function planVendorEinvoice(clientId: string, months: string[], fy: string, extVersion: string | null | undefined): Promise<PullPlan> {
  const refusal = einvoiceRefusal(extVersion);
  const gstins = await supplierGstins(clientId, months);
  if (!gstins.length) return { jobs: [], note: 'No supplier GSTIN found for this client in the year (GSTR-2A / 2B, Import 2B, the books register or a vendor master). Pull the 2A / 2B or upload a vendor master first.' };
  let states = new Map<string, LookupState>();
  try { states = await lookupStates(gstins, { latest: 'vendor_einvoice_latest', rows: 'vendor_einvoice_lookups' }); }
  catch (e) {
    const msg = (e as { message?: string })?.message ?? '';
    if (/vendor_einvoice|does not exist|schema cache/i.test(msg)) return { jobs: [], blocked: 'The IRP e-invoice check is not set up yet: migration 20261129120000_vendor_einvoice_status.sql is not applied on the database.' };
    throw e;
  }
  const q = lookupQueue(gstins, states, Date.now());
  const batch = q.queue.slice(0, MAX_EINV_PER_PULL);
  const more = q.queue.length - batch.length;
  const job: PullJob | null = !refusal && batch.length ? {
    mode: EINVOICE_STATUS_MODE,
    periods: months.slice(0, 1),
    gstins: batch,
    label: `the e-invoice enablement of ${batch.length} supplier GSTIN${batch.length === 1 ? '' : 's'} on the IRP (each CAPTCHA filled by your CAPTCHA extension or by hand)`,
  } : null;
  const notes: string[] = [];
  if (job) {
    notes.push(q.refresh ? `Every supplier GSTIN was checked on the IRP in the last ${LOOKUP_FRESH_DAYS} days; checking them again.` : `${q.missing} GSTIN${q.missing === 1 ? '' : 's'} not checked on the IRP yet (or the last check failed), ${q.stale} older than ${LOOKUP_FRESH_DAYS} days.`);
    if (more > 0) notes.push(`${more} more GSTIN${more === 1 ? '' : 's'} left for the next check (at most ${MAX_EINV_PER_PULL} at a time).`);
  }
  const recordRun: PullPlan['recordRun'] = async ({ job: j, actorId, extVersion: v, refused }) => {
    const isCheck = !!j && j.mode === EINVOICE_STATUS_MODE;
    const why = refused || (!isCheck ? refusal ?? undefined : undefined);
    if (!isCheck && !why) return null;
    const asked = isCheck ? j!.gstins ?? [] : batch;
    const { data, error } = await supabase.from('vendor_lookup_runs').insert({
      client_id: clientId, fy, kind: 'einvoice_status', requested_by: actorId, planned: asked.length, gstins: asked, extension_version: v,
      status: isCheck && !refused ? 'planned' : 'refused',
      stop_reason: isCheck && !refused ? null : why ?? null,
      finished_at: isCheck && !refused ? null : new Date().toISOString(),
      detail: { action: EINVOICE_ACTION, missing: q.missing, stale: q.stale, refresh: q.refresh, left: more },
    } as never).select('id').single();
    if (error || !data) { console.warn('vendor_lookup_runs: could not record the IRP run', error); return null; }
    if (!isCheck || refused) return null;
    const id = (data as { id: string }).id;
    return {
      id,
      failed: async (reason: string) => {
        try { await updateLookupRun(id, { status: 'refused', stop_reason: `The extension did not start the IRP check: ${reason}`, finished_at: new Date().toISOString() }); }
        catch (e) { console.warn('vendor_lookup_runs: could not record the refusal', e); }
      },
    };
  };
  return { jobs: job ? [job] : [], ...(notes.length ? { note: notes.join(' ') } : {}), ...(refusal ? { blocked: refusal } : {}), recordRun };
}

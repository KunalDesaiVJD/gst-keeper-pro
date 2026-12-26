// Reads what pullState.ts judges: the pull record of gst_filed_returns rows
// (never their documents, which run to megabytes a month) and the result of
// each ledger / statement pull (gst_pull_status, 20261226210000). Columns and
// tables a database does not have yet are left out, not failed on.
import { supabase } from '@/integrations/supabase/client';
import { classifyHeld, probeOfRow, withoutForeign, type Gstr1JsonProbe, type HeldProbe, type HeldVerdict } from '@/lib/pullState';

type Row = Record<string, unknown>;
type Q = { in: (c: string, v: string[]) => Q; eq: (c: string, v: string) => Q; order: (c: string) => Q; range: (a: number, b: number) => Q } & PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
export const rawTable = (table: string) => supabase.from(table as 'gst_filed_returns') as unknown as { select: (cols: string) => Q };

const PAGE = 1000;
/** Every row of a read, a thousand at a time (the API gives no more in one answer). */
export async function readAll(make: () => Q): Promise<{ data: Row[]; error: { message: string } | null }> {
  const data: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const res = await make().order('id').range(from, from + PAGE - 1);
    if (res.error) return { data: [], error: res.error };
    data.push(...((res.data || []) as Row[]));
    if ((res.data || []).length < PAGE) return { data, error: null };
  }
}

const BASE = 'client_id, period_month, return_type, status, updated_at';
/**
 * What is read of each return's summary: as few paths as the rule needs, since
 * the database unpacks the whole document (megabytes, for a 2A or 2B) for each.
 */
const PROBE: Record<string, string> = {
  GSTR2A: 'meta:summary->_meta',
  GSTR2B: 'gstin:summary->>gstin, fc:summary->>fc, first:summary->docdata->b2b->0->>ctin, gstk:summary->_gstk',
  GSTR9_8A: 'gstin:summary->>gstin, format:summary->>_format',
};
const probeCols = (types: string[]): string => {
  const cols = new Set(types.flatMap((t) => (PROBE[t] ?? 'gstin:summary->>gstin').split(', ')));
  return [...cols].join(', ');
};
/** Newest columns last: a database without them is read again with fewer. */
const OPTIONAL = [', pulled_at, last_error, last_error_at', ', pulled_at', ''];

export interface HeldRow { clientId: string; period: string; returnType: string; probe: HeldProbe; raw: Row }

const probeOf = (r: Row, ownGstin: string | null): HeldProbe => {
  const rt = String(r.return_type);
  if ('summary' in r) return probeOfRow(rt, r as never, ownGstin);
  const v = (k: string) => (r[k] ?? null) as never;
  return {
    returnType: rt, status: v('status'), updatedAt: v('updated_at'),
    pulledAt: 'pulled_at' in r ? v('pulled_at') : /^PULL FAILED/i.test(String(r.status ?? '')) ? null : v('updated_at'),
    lastError: v('last_error'), lastErrorAt: v('last_error_at'),
    hasFigures: rt === 'GSTR2A' ? !!r.meta || /^(Pulled|NO DATA)/i.test(String(r.status ?? '')) : !!(r.gstin || r.format),
    meta: v('meta'), fc: r.fc, hasDocs: !!r.first, gstk: v('gstk'),
    heldGstin: v('gstin'), ownGstin,
  };
};

/** The pull record of these returns; `extra` adds columns to `raw`. */
export async function heldRows(clientIds: string[], periods: string[], types: string[], extra = ''): Promise<HeldRow[]> {
  if (!clientIds.length || !periods.length) return [];
  const own = new Map<string, string | null>();
  for (let i = 0; i < clientIds.length; i += 200) {
    // Unreadable: the figures are judged without the owner check.
    const { data } = await supabase.from('clients').select('id, gstin').in('id', clientIds.slice(i, i + 200));
    for (const c of data ?? []) own.set(c.id, c.gstin);
  }
  let last = '';
  for (const opt of OPTIONAL) {
    const res = await readAll(() => rawTable('gst_filed_returns').select(`${BASE}${opt}, ${probeCols(types)}${extra}`)
      .in('client_id', clientIds).in('return_type', types).in('period_month', periods));
    if (!res.error) return res.data.map((r) => ({ clientId: String(r.client_id), period: String(r.period_month), returnType: String(r.return_type), probe: probeOf(r, own.get(String(r.client_id)) ?? null), raw: r }));
    last = res.error.message;
    if (!/pulled_at|last_error/.test(last)) break;
  }
  throw new Error(last);
}

/** The GSTR-1 file's own pull record, for heldRows' `extra`. */
export const GSTR1_JSON_COLS = ', full_json_pulled_at, gstk:full_json->_gstk';
export const gstr1JsonProbe = (r: HeldRow): Gstr1JsonProbe => ({
  status: r.probe.status, updatedAt: r.probe.updatedAt, lastError: r.probe.lastError, lastErrorAt: r.probe.lastErrorAt,
  filePulledAt: (r.raw.full_json_pulled_at as string) ?? null, gstk: (r.raw.gstk as Gstr1JsonProbe['gstk']) ?? null,
});

/** A client's returns with another GSTIN's figures taken out (pullState.ts foreignGstin); as they are when the client's GSTIN cannot be read. */
export async function ownFigures<T extends { status: string | null; summary: unknown }>(clientId: string, rows: T[]): Promise<T[]> {
  const { data } = await supabase.from('clients').select('gstin').eq('id', clientId).maybeSingle();
  return withoutForeign(rows, data?.gstin);
}

/** For each client, the periods of a return held in full: anything less is asked for again. */
export async function heldInFull(clientIds: string[], periods: string[], returnType: string): Promise<Map<string, Set<string>>> {
  const have = new Map<string, Set<string>>();
  for (const r of await heldRows(clientIds, periods, [returnType])) {
    if (classifyHeld(r.probe).state !== 'complete') continue;
    if (!have.has(r.clientId)) have.set(r.clientId, new Set());
    have.get(r.clientId)!.add(r.period);
  }
  return have;
}

export type PullArea = 'credit_ledger' | 'cash_ledger' | 'liability_ledger' | 'challans' | 'credit_reversal' | 'rcm_statement' | 'refunds' | 'drc03';
export interface AreaStatus { ok: boolean; lastOkAt: string | null; lastAttemptAt: string | null; error: string | null }

/** Year keys are written "2025-2026" or "2025-26": one form here. */
export const yearKey = (k: string): string => k.replace(/^FY\s*/i, '').replace(/^(\d{4})-(?:\d{2})?(\d{2})$/, '$1-$2');

/** The last pull of each (client, period key) of a ledger or statement; empty where the table is not there yet. */
export async function areaStatus(area: PullArea, clientIds: string[]): Promise<Map<string, AreaStatus>> {
  const out = new Map<string, AreaStatus>();
  if (!clientIds.length) return out;
  const res = await rawTable('gst_pull_status').select('client_id, period_key, ok, last_ok_at, last_attempt_at, error').eq('area', area).in('client_id', clientIds);
  if (res.error) return out;
  for (const r of (res.data || []) as Row[]) {
    out.set(`${r.client_id}|${yearKey(String(r.period_key ?? ''))}`, { ok: r.ok === true, lastOkAt: (r.last_ok_at as string) ?? null, lastAttemptAt: (r.last_attempt_at as string) ?? null, error: (r.error as string) ?? null });
  }
  return out;
}

/** A ledger or statement's verdict from its last pull and the rows held. */
export function classifyArea(s: AreaStatus | undefined, held: { at: string | null; failedNote: string | null; failedAt: string | null } | undefined): HeldVerdict {
  const at = s?.lastOkAt ?? held?.at ?? null;
  const err = s && !s.ok ? { text: s.error || 'the pull did not finish', at: s.lastAttemptAt }
    : !s?.lastOkAt && held?.failedNote ? { text: held.failedNote.replace(/^PULL FAILED:\s*/i, ''), at: held.failedAt } : null;
  if (!at) return err ? { state: 'failed', reason: `The last pull failed: ${err.text}`, triedAt: err.at, pulledAt: null } : { state: 'none', reason: null, triedAt: null, pulledAt: null };
  if (err) return { state: 'incomplete', reason: `The last pull failed (${err.text}), so the entries are from an earlier one.`, triedAt: err.at, pulledAt: at };
  return { state: 'complete', reason: null, triedAt: null, pulledAt: at };
}

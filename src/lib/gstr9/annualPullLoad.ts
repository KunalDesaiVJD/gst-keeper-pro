// Reads and writes of the one 9/9C pull (annualPull.ts): what is held of every item, and the record of each run.
import { supabase } from '@/integrations/supabase/client';
import { areaStatus, classifyArea, GSTR1_JSON_COLS, gstr1JsonProbe, heldRows, rawTable, readAll, yearKey } from '@/lib/heldReturns';
import { classifyGstr1Json, classifyHeld } from '@/lib/pullState';
import { heldAnnual, heldFrom, heldKey, marchOf, type AnnualRow, type HeldMap, type PullItem, type PullKey, type RunItem } from './annualPull';

type Held = { at: string | null; failedNote: string | null; failedAt: string | null };
const later = (a: string | null, b: string | null) => (a && (!b || Date.parse(a) > Date.parse(b)) ? a : b);

/** Last pull of each ledger month / statement year / list, with the rows held where no result was kept. */
async function loadArea(clientId: string, table: string, keyCol: string | null): Promise<Map<string, Held>> {
  const out = new Map<string, Held>();
  const cols = keyCol ? `${keyCol}, description, pulled_at, created_at` : 'pulled_at';
  const res = await readAll(() => rawTable(table).select(cols).eq('client_id', clientId));
  if (res.error) throw new Error(res.error.message);
  for (const r of res.data) {
    const k = keyCol ? yearKey(String(r[keyCol] ?? '')) : '';
    const h = out.get(k) ?? { at: null, failedNote: null, failedAt: null };
    const at = ((r.pulled_at ?? r.created_at) as string | null) ?? null;
    const d = String(r.description ?? '');
    if (d.startsWith('PULL FAILED')) { h.failedNote = d; h.failedAt = later(at, h.failedAt); } else h.at = later(at, h.at);
    out.set(k, h);
  }
  return out;
}

const AREA: Partial<Record<PullKey, { table: string; area: Parameters<typeof areaStatus>[0]; col: string | null }>> = {
  cash: { table: 'gst_cash_ledger_entries', area: 'cash_ledger', col: 'period_month' },
  credit: { table: 'gst_credit_ledger_transactions', area: 'credit_ledger', col: 'period_month' },
  reversal: { table: 'gst_credit_reversal_reclaim_entries', area: 'credit_reversal', col: 'financial_year' },
  rcm: { table: 'gst_rcm_liability_itc_entries', area: 'rcm_statement', col: 'financial_year' },
  drc03: { table: 'gst_drc03_filings', area: 'drc03', col: null },
  refunds: { table: 'gst_refund_applications', area: 'refunds', col: null },
};
const RETURN: Partial<Record<PullKey, string>> = { gstr3b: 'GSTR3B', gstr2b: 'GSTR2B', t8a: 'GSTR9_8A', gstr1: 'GSTR1', gstr1a: 'GSTR1A' };
/** '03/2026' as the statements key their year: '2025-26'. */
const fyOfMarch = (p: string) => { const y = Number(p.slice(3)) - 1; return `${y}-${String((y + 1) % 100).padStart(2, '0')}`; };

/** What is held of every item, in this pull's words; `only` reads those items alone. */
export async function loadHeld(clientId: string, financialYear: string, items: PullItem[], only?: PullKey[]): Promise<HeldMap> {
  const out: HeldMap = new Map();
  const want = items.filter((i) => !only || only.includes(i.key));
  const asked = (i: PullItem) => i.asks.filter((a) => !a.na).map((a) => a.period);
  const annual = want.filter((i) => ['calc', 'status', 'lastFiled', 'lastPdf', 'ownFiled', 'ownPdf'].includes(i.key));
  const jobs: Promise<unknown>[] = [];

  if (annual.length) jobs.push((async () => {
    const marches = [...new Set(annual.flatMap(asked))];
    if (!marches.length) return;
    const cols = (x: string) => `return_type, period_month, status, arn, pulled_at, updated_at${x}, pdf_url:summary->>pdf_url, note:summary->>note`;
    const read = (x: string) => rawTable('gst_filed_returns').select(cols(x)).eq('client_id', clientId).in('period_month', marches)
      .in('return_type', ['GSTR9_CALC', 'GSTR9_FILED', 'GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_PDF', 'GSTR9C_PDF']);
    let res = await read(', last_error, last_error_at');
    if (res.error && /last_error/.test(res.error.message)) res = await read('');
    if (res.error) throw new Error(res.error.message);
    const rows = (res.data ?? []) as AnnualRow[];
    for (const i of annual) for (const p of asked(i)) {
      const h = heldAnnual(i.key, rows.filter((r) => r.period_month === p));
      if (h) out.set(heldKey(i.key, p), h);
    }
  })());

  for (const i of want) {
    const rt = RETURN[i.key];
    if (rt) jobs.push((async () => {
      const file = i.key === 'gstr1' || i.key === 'gstr1a';
      for (const r of await heldRows([clientId], asked(i), [rt], file ? GSTR1_JSON_COLS : '')) {
        // A Table 8A still being prepared says REQUESTED; its row holds no figures yet.
        const v = file ? classifyGstr1Json(gstr1JsonProbe(r)) : classifyHeld(r.probe);
        const h = heldFrom(v, r.probe.status, i.key === 'gstr2b' || i.key === 't8a' ? 'generated' : 'return');
        out.set(heldKey(i.key, r.period), { ...h, triedAt: later(r.probe.updatedAt, h.triedAt) });
      }
    })());
    const a = AREA[i.key];
    if (a) jobs.push((async () => {
      const [held, tried] = await Promise.all([loadArea(clientId, a.table, a.col), areaStatus(a.area, [clientId])]);
      for (const p of asked(i)) {
        const k = a.col === 'financial_year' ? yearKey(fyOfMarch(p)) : p;
        // A list kept whole: whatever key its pull wrote, the latest try speaks for it.
        const t = a.col ? tried.get(`${clientId}|${k}`)
          : [...tried.values()].sort((x, y) => String(y.lastAttemptAt ?? '').localeCompare(String(x.lastAttemptAt ?? '')))[0];
        if (t || held.has(k)) out.set(heldKey(i.key, p), { ...heldFrom(classifyArea(t, held.get(k)), null), triedAt: later(t?.lastAttemptAt ?? null, held.get(k)?.at ?? null) });
      }
    })());
  }
  await Promise.all(jobs);
  return out;
}

// ───────────────────────── The record of each run ─────────────────────────

export interface KeptFigure { label: string; held: number; portal: number }
export interface PullRun {
  id: string; startedAt: string; finishedAt: string | null; byName: string | null; extVersion: string | null;
  items: RunItem[];
  /** Figures a person typed, kept although the portal's differ. */
  kept: KeptFigure[];
  /** Figures put into the working by this run. */
  filled: number;
}
type Table = Parameters<typeof supabase.from>[0];

/** The last runs of a client and year, newest first; none where the database has no record yet. */
export async function loadRuns(clientId: string, financialYear: string, n = 10): Promise<PullRun[]> {
  const { data, error } = await supabase.from('annual_pull_runs' as Table).select('id, started_at, finished_at, by_name, ext_version, items, kept, filled')
    .eq('client_id', clientId).eq('financial_year', financialYear).order('started_at', { ascending: false }).limit(n);
  if (error) { if (/annual_pull_runs/.test(error.message)) return []; throw new Error(error.message); }
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    id: String(r.id), startedAt: String(r.started_at), finishedAt: (r.finished_at as string) ?? null, byName: (r.by_name as string) ?? null,
    extVersion: (r.ext_version as string) ?? null, items: (r.items as RunItem[]) ?? [], kept: (r.kept as KeptFigure[]) ?? [], filled: Number(r.filled) || 0,
  }));
}

/** Writes the run as it stands (annual_pull_run_save: the person and the time are the database's own). */
export async function saveRun(clientId: string, financialYear: string, run: Pick<PullRun, 'id' | 'items' | 'kept' | 'filled' | 'extVersion'>, over: boolean): Promise<void> {
  const { error } = await supabase.rpc('annual_pull_run_save' as Parameters<typeof supabase.rpc>[0], {
    p_id: run.id, p_client_id: clientId, p_financial_year: financialYear, p_items: run.items, p_kept: run.kept, p_filled: run.filled,
    p_ext_version: run.extVersion, p_over: over,
  } as never);
  if (error) throw new Error(error.message);
}

export { marchOf };

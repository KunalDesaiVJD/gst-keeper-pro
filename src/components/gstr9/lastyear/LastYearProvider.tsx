import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { lastYearView, PLACES, putValue, standing, type LastYearItem, type LastYearPointer } from '@/lib/gstr9/lastYear';
import { fillLastYear, loadLastYear, type LastYearSources } from '@/lib/gstr9/lastYearLoad';
import type { DocKey } from '@/lib/gstr9/types';
import { previousFY } from '../annexures/taxRows';
import { useWorkspace } from '../WorkspaceContext';
import { LastYearCtx, type LastYearCtxValue } from './lastYearContext';

/** Last year's GSTR-9 / 9C: what it settles in this year's working, filled once and frozen (docs §90). */
export const LastYearProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ws = useWorkspace();
  const { client, financialYear, docs, workings, isStaff, loading, readOnly, period, lastYearRows, reloadLastYearRows, update, drc03s } = ws;
  const ctx = workings.ctx;
  const no9c = !!ctx.no9c;
  const isBuilder = client.regular_sub_type === 'Builder';
  const [sources, setSources] = useState<LastYearSources | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const live = useRef(ctx);
  live.current = ctx;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    if (!isStaff || loading) return;
    setReading(true);
    try {
      const s = await loadLastYear({ id: client.id, gstin: client.gstin }, financialYear, live.current, { isBuilder, no9c });
      if (!alive.current) return;
      setSources(s);
      setError(null);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setReading(false);
    }
  }, [isStaff, loading, client.id, client.gstin, financialYear, isBuilder, no9c]);
  useEffect(() => { void reload(); }, [reload]);
  useLiveChanges(['gst_filed_returns'], { clientId: client.id, fy: previousFY(financialYear), own: true, enabled: isStaff, minGapMs: 15_000 }, reload);

  const { items, pointers } = useMemo<{ items: LastYearItem[]; pointers: LastYearPointer[] }>(
    () => (sources && lastYearRows ? lastYearView({ financialYear, docs, workings, isBuilder, sources, rows: lastYearRows, drc03s }) : { items: [], pointers: [] }),
    [sources, lastYearRows, docs, workings, financialYear, isBuilder, drc03s],
  );

  // ── The fill: only while the working is being prepared, each figure once ──
  const waits = readOnly ? 'The working is not open for editing, so nothing is filled.' : period?.prepared_at ? 'The working is marked prepared, so nothing is filled by itself.' : null;
  const tried = useRef(new Set<string>());
  const busy = useRef(false);
  useEffect(() => {
    if (waits || loading || reading || busy.current) return;
    const todo = items.filter((i) => i.state === 'fill' && !tried.current.has(`${i.key}|${JSON.stringify(i.last)}|${i.row ? JSON.stringify(standing(i.row)) : ''}`));
    if (!todo.length) return;
    busy.current = true;
    todo.forEach((i) => tried.current.add(`${i.key}|${JSON.stringify(i.last)}|${i.row ? JSON.stringify(standing(i.row)) : ''}`));
    void (async () => {
      try {
        const fresh = todo.filter((i) => i.last !== null && i.source);
        if (fresh.length && !(await fillLastYear(client.id, financialYear, fresh.map((i) => ({ place: i.key, value: i.last!, source: i.source!, arn: i.arn }))))) return;
        const rows = await reloadLastYearRows();
        if (!rows || !alive.current) return;
        const mine = rows.filter((r) => todo.some((i) => i.key === r.key));
        [...new Set(mine.map((r) => PLACES[r.key].doc))].forEach((k: DocKey) => {
          update(k, (d) => mine.filter((r) => PLACES[r.key].doc === k).reduce((a, r) => putValue(a, r.key, standing(r)), d), { action: `Filled from the FY ${previousFY(financialYear)} return` });
        });
        if (mine.length) toast.success(`${mine.length} figure${mine.length === 1 ? '' : 's'} filled from last year's return and frozen. See Portal data, Last year.`, { id: 'gstr9-last-year-filled' });
      } catch (e) {
        toast.error(`Last year's figures were not filled: ${e instanceof Error ? e.message : String(e)}`, { id: 'gstr9-last-year-filled' });
      } finally {
        busy.current = false;
      }
    })();
  }, [items, waits, loading, reading, client.id, financialYear, reloadLastYearRows, update]);

  const value = useMemo<LastYearCtxValue | null>(() => (isStaff ? { sources, items, pointers, error, loading: reading, waits, reload: () => void reload() } : null), [isStaff, sources, items, pointers, error, reading, waits, reload]);
  return <LastYearCtx.Provider value={value}>{children}</LastYearCtx.Provider>;
};

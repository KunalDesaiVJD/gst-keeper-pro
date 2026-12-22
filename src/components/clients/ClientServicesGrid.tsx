import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { InfoBanner, TableCard } from '@/components/page';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { toast } from 'sonner';
import {
  WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR,
} from '@/components/workspace/theme';

/**
 * Clients → Services: every client on one screen with its three service
 * categories (migration 20261121100000). Tick or untick any box, then Save:
 * only the changed clients are written, and each module lists only the
 * clients ticked for it. Notices & Litigation is clients.notices_handled,
 * the same switch as Notices · Settings → Clients we handle.
 */
type Col = 'returns_filing' | 'annual_return_assigned' | 'notices_handled';
interface Row { id: string; name: string; gstin: string; returns_filing: boolean; annual_return_assigned: boolean; notices_handled: boolean }
type Flags = Pick<Row, Col>;

const COLS: { col: Col; label: string; hint: string }[] = [
  { col: 'returns_filing', label: 'Returns filing', hint: 'Filing Status' },
  { col: 'annual_return_assigned', label: 'GSTR-9 / 9C', hint: 'Annual Return' },
  { col: 'notices_handled', label: 'Notices & Litigation', hint: 'Notices & Litigation' },
];

type ShowFilter = 'all' | 'missing' | 'changed';

const sameFlags = (a: Flags, b: Flags) => COLS.every(({ col }) => a[col] === b[col]);

const ClientServicesGrid: React.FC<{ canEdit: boolean; onSaved?: () => void }> = ({ canEdit, onSaved }) => {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draft, setDraft] = useState<Map<string, Flags>>(new Map());
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<ShowFilter>('all');
  const [saving, setSaving] = useState(false);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // quiet: a live refresh. Ticks not saved yet stay; what this person has not touched follows.
  const load = useCallback(async (quiet = false) => {
    const out: Row[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('clients')
        .select('id, name, gstin, returns_filing, annual_return_assigned, notices_handled')
        .order('name').order('id').range(from, from + 999);
      if (quiet && error) throw error;
      if (error) { toast.error('Could not load the clients: ' + error.message); return; }
      out.push(...((data ?? []) as Row[]));
      if (!data || data.length < 1000) break;
    }
    const before = new Map((rowsRef.current ?? []).map((r) => [r.id, r]));
    setRows(out);
    if (!quiet) { setDraft(new Map()); return; }
    setDraft((prev) => {
      if (!prev.size) return prev;
      const next = new Map<string, Flags>();
      out.forEach((r) => {
        const mine = prev.get(r.id), was = before.get(r.id);
        if (!mine || !was) return;
        const pick = (col: Col) => (mine[col] !== was[col] ? mine[col] : r[col]);
        const f: Flags = { returns_filing: pick('returns_filing'), annual_return_assigned: pick('annual_return_assigned'), notices_handled: pick('notices_handled') };
        if (!sameFlags(f, r)) next.set(r.id, f);
      });
      return next;
    });
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['clients', 'staff_client_scope', 'staff_client_allotments'], { enabled: !saving, minGapMs: 5_000 }, async (e) => {
    await load(true);
    if (draft.size) noteLiveUpdate(e, 'Services');
  });

  const flagsOf = (r: Row): Flags => draft.get(r.id) ?? r;
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (rows ?? []).filter((r) => {
      if (s && !r.name.toLowerCase().includes(s) && !(r.gstin ?? '').toLowerCase().includes(s)) return false;
      if (show === 'changed') return draft.has(r.id);
      if (show === 'missing') {
        const f = draft.get(r.id) ?? r;
        return COLS.some(({ col }) => !f[col]);
      }
      return true;
    });
  }, [rows, search, show, draft]);

  const setFlags = (changes: { row: Row; col: Col; on: boolean }[]) => setDraft((prev) => {
    const next = new Map(prev);
    changes.forEach(({ row, col, on }) => {
      const f = { ...(next.get(row.id) ?? row), [col]: on } as Flags;
      if (sameFlags(f, row)) next.delete(row.id); else next.set(row.id, f);
    });
    return next;
  });

  const changed = (rows ?? []).filter((r) => draft.has(r.id));
  const noService = changed.filter((r) => COLS.every(({ col }) => !flagsOf(r)[col]));
  const ticked = (col: Col) => (rows ?? []).filter((r) => flagsOf(r)[col]).length;

  // Unsaved ticks are lost on leaving the page: the browser asks first.
  useEffect(() => {
    if (!draft.size) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draft.size]);

  const save = async () => {
    if (!changed.length || noService.length) return;
    setSaving(true);
    // Clients with the same changed ticks go in one update.
    const groups = new Map<string, { patch: Partial<Flags>; ids: string[] }>();
    changed.forEach((r) => {
      const f = flagsOf(r);
      // Only the ticks changed here: another person's tick on the same client stays.
      const patch: Partial<Flags> = {};
      COLS.forEach(({ col }) => { if (f[col] !== r[col]) patch[col] = f[col]; });
      const key = JSON.stringify(patch);
      const g = groups.get(key) ?? { patch, ids: [] };
      g.ids.push(r.id);
      groups.set(key, g);
    });
    for (const { patch, ids } of groups.values()) {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('clients').update(patch).in('id', ids.slice(i, i + 200));
        if (error) {
          setSaving(false);
          toast.error('Could not save the services: ' + error.message + '. Some clients may be saved; the list is reloaded.');
          await load();
          return;
        }
      }
    }
    setSaving(false);
    toast.success(`Services saved for ${changed.length} client${changed.length === 1 ? '' : 's'}`);
    await load();
    onSaved?.();
  };

  if (!rows) return <Skeleton className="h-64 w-full" />;

  const cellChanged = (r: Row, col: Col) => draft.has(r.id) && flagsOf(r)[col] !== r[col];
  const changedCells = changed.reduce((n, r) => n + COLS.filter(({ col }) => cellChanged(r, col)).length, 0);

  return (
    <div className="space-y-3">
      <TableCard
        title="Services"
        count={rows.length}
        description="A client shows only in the modules ticked for it"
        search={{ value: search, onChange: setSearch, placeholder: 'Search by name or GSTIN', width: 240 }}
        filters={
          <Select value={show} onValueChange={(v) => setShow(v as ShowFilter)}>
            <SelectTrigger className="h-9 w-[190px]" aria-label="Show">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Show: All clients</SelectItem>
              <SelectItem value="missing">Show: Missing a service</SelectItem>
              <SelectItem value="changed">Show: Changed, not saved</SelectItem>
            </SelectContent>
          </Select>
        }
        banner={noService.length > 0 ? (
          <InfoBanner tone="error" lead={`${noService.length} client${noService.length === 1 ? ' has' : 's have'} no service ticked.`}>
            They would show in no module: {noService.slice(0, 5).map((r) => r.name).join(', ')}{noService.length > 5 ? '…' : ''}. Tick at least one to save.
          </InfoBanner>
        ) : undefined}
        footer={`${rows.length} client${rows.length === 1 ? '' : 's'} · ${shown.length} shown`}
        bodyClassName="px-0 pb-0"
      >
        <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh] rounded-none border-x-0 border-b-0')}>
          <table className={cn(WS_TABLE, 'min-w-[720px]')}>
            <thead>
              <tr>
                <th className={cn(WS_TH, 'w-10 text-center')}>#</th>
                <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Client</th>
                <th className={WS_TH}>GSTIN</th>
                {COLS.map(({ col, label, hint }) => {
                  const on = shown.filter((r) => flagsOf(r)[col]).length;
                  return (
                    <th key={col} className={cn(WS_TH, 'text-center')}>
                      <div className="flex flex-col items-center gap-1">
                        <span className="flex items-center gap-1.5">
                          {canEdit && (
                            <Checkbox
                              aria-label={`Tick ${label} for every client shown`}
                              title="Tick or untick for every client shown"
                              checked={shown.length > 0 && on === shown.length ? true : on > 0 ? 'indeterminate' : false}
                              onCheckedChange={(v) => setFlags(shown.map((row) => ({ row, col, on: v === true })))}
                            />
                          )}
                          <span>{label}</span>
                        </span>
                        <span className="text-[10px] font-normal text-muted-foreground">{hint} · {ticked(col)} of {rows.length}</span>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const f = flagsOf(r);
                const dirty = draft.has(r.id);
                const none = COLS.every(({ col }) => !f[col]);
                return (
                  <tr key={r.id} className={cn(WS_TR, none && 'bg-destructive/10')}>
                    <td className={cn(WS_TD, 'text-center tabular-nums text-muted-foreground')}>{i + 1}</td>
                    <td className={cn(WS_TD, 'sticky left-0 z-10 font-medium text-foreground', none ? 'bg-destructive/10' : 'bg-card')}>
                      {r.name}
                      {dirty && <span className="ml-1.5 text-[10px] font-normal text-warning">changed</span>}
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap font-mono')}>{r.gstin}</td>
                    {COLS.map(({ col, label }) => {
                      const cc = cellChanged(r, col);
                      return (
                        <td key={col} className={cn(WS_TD, 'text-center', cc && 'bg-warning/15')}>
                          <span className="inline-flex items-center gap-1.5">
                            <Checkbox
                              aria-label={`${label} for ${r.name}`}
                              checked={f[col]}
                              disabled={!canEdit || saving}
                              onCheckedChange={(v) => setFlags([{ row: r, col, on: v === true }])}
                            />
                            {cc && <span className="text-[10px] font-medium text-warning">Changed</span>}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={3 + COLS.length} className="px-2 py-6 text-center text-sm text-muted-foreground">
                    {rows.length === 0 ? 'No clients found.' : 'No clients match the search or the filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </TableCard>

      {/* Sticky save bar: the same Discard / Save as before, counting the changes. */}
      {canEdit && (
        <div className="sticky bottom-0 z-30 flex flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-2.5 shadow-md">
          <span className={cn('mr-auto text-sm', draft.size ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {draft.size
              ? `${changedCells} unsaved change${changedCells === 1 ? '' : 's'} · ${draft.size} client${draft.size === 1 ? '' : 's'}`
              : 'No unsaved changes'}
          </span>
          <Button size="sm" variant="outline" className={WS_BTN} disabled={!draft.size || saving} onClick={() => setDraft(new Map())}>Discard</Button>
          <Button size="sm" className={WS_BTN} disabled={!draft.size || saving || noService.length > 0} onClick={save}>
            <Check className="h-3.5 w-3.5" />
            {saving ? 'Saving…' : 'Save services'}
          </Button>
        </div>
      )}
      {!canEdit && draft.size > 0 && (
        <p className="text-xs text-muted-foreground">{draft.size} client{draft.size === 1 ? '' : 's'} changed, not saved</p>
      )}
    </div>
  );
};

export default ClientServicesGrid;

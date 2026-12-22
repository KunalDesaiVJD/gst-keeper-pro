import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { WS_BTN, WS_CONTROL, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR } from '@/components/workspace/theme';
import { Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { changedColumns, changedElsewhereMsg, guardedUpdate, useLiveForm } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';

interface TurnoverRow {
  id: string;
  financial_year: string;
  aggregate_turnover: number | null;
  exempt_turnover: number | null;
  itc_directly_attributable_exempt: number | null;
}

interface AnnualTurnoverCardProps {
  clientId: string;
}

interface Draft { fy: string; aggregate: string; exempt: string; t1: string }
const text = (n: number | null) => (n != null ? String(n) : '');
const draftOf = (row: TurnoverRow): Draft => ({
  fy: row.financial_year, aggregate: text(row.aggregate_turnover), exempt: text(row.exempt_turnover), t1: text(row.itc_directly_attributable_exempt),
});

// Current FY (Apr-Mar) plus the previous 2 and next 1 — covers what staff
// actually need to enter without an open-ended year picker.
const fyOptions = (): string[] => {
  const now = new Date();
  const startYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1; // getMonth() 3 = April
  const years: string[] = [];
  for (let i = -2; i <= 1; i++) {
    const y = startYear + i;
    years.push(`${y}-${String(y + 1).slice(-2)}`);
  }
  return years;
};

/**
 * Feeds the Phase-4 interest/late-fee and Rule 42 ITC-reversal reports —
 * see docs/INTEREST_LATE_FEE_POSITIONS.md for exactly how aggregate/exempt
 * turnover and the optional T1 figure are used. Nothing else in this app
 * tracks turnover, so this is entered by hand, one row per financial year.
 */
export const AnnualTurnoverCard: React.FC<AnnualTurnoverCardProps> = ({ clientId }) => {
  const { canAddEditClients } = useAuth();
  const [rows, setRows] = useState<TurnoverRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The year being edited, as last read (null: a new year).
  const editing = useRef<TurnoverRow | null>(null);
  const live = useLiveForm(draft, setDraft);
  const shownClient = useRef(clientId);
  shownClient.current = clientId;

  const load = useCallback(async (quiet = false): Promise<TurnoverRow[]> => {
    if (!quiet) setLoading(true);
    const { data, error } = await supabase
      .from('client_annual_turnover')
      .select('id, financial_year, aggregate_turnover, exempt_turnover, itc_directly_attributable_exempt')
      .eq('client_id', clientId)
      .order('financial_year', { ascending: false });
    if (shownClient.current !== clientId) return [];
    if (quiet && error) throw error;
    if (error) toast.error('Could not load turnover data: ' + error.message);
    const list = (data || []) as TurnoverRow[];
    setRows(list);
    setLoading(false);
    return list;
  }, [clientId]);

  useEffect(() => { if (clientId) void load(); }, [clientId, load]);
  /** Reads the years again; the one being edited keeps what was typed (a clash waits for the choice). */
  const refresh = async (who: string | null) => {
    const list = await load(true);
    const now = editing.current && list.find((r) => r.financial_year === editing.current?.financial_year);
    if (now) { editing.current = now; live.arrived(draftOf(now), who); }
  };
  useLiveChanges(['client_annual_turnover'], { clientId, enabled: !!clientId }, async (e) => {
    await refresh(whoChanged(e.changes));
    noteLiveUpdate(e, 'Annual turnover');
  });

  const startAdd = () => {
    const used = new Set(rows.map((r) => r.financial_year));
    const next = fyOptions().find((fy) => !used.has(fy)) || fyOptions()[0];
    editing.current = null;
    live.loaded(null);
    setDraft({ fy: next, aggregate: '', exempt: '', t1: '' });
  };

  const startEdit = (row: TurnoverRow) => {
    editing.current = row;
    live.loaded(draftOf(row));
    setDraft(draftOf(row));
  };

  const saveDraft = async () => {
    if (!draft) return;
    if (live.clash) { toast.error('Someone else changed this year. Load the latest or keep what you typed first.'); return; }
    setSaving(true);
    try {
      const values = {
        aggregate_turnover: draft.aggregate === '' ? null : Number(draft.aggregate),
        exempt_turnover: draft.exempt === '' ? null : Number(draft.exempt),
        itc_directly_attributable_exempt: draft.t1 === '' ? null : Number(draft.t1),
      };
      // A year on record is changed column by column, and only while it still
      // holds what this screen read; a year not on record is added.
      const held = editing.current?.financial_year === draft.fy ? editing.current : null;
      if (!held && rows.some((r) => r.financial_year === draft.fy)) {
        toast.error(`FY ${draft.fy} is already on record. Press Edit on its row to change it.`);
        return;
      }
      const stamp = { updated_at: new Date().toISOString() };
      let ok = true;
      if (held) {
        const patch = changedColumns(held as unknown as Record<string, unknown>, values);
        if (Object.keys(patch).length) ok = await guardedUpdate('client_annual_turnover', { id: held.id }, patch, held as unknown as Record<string, unknown>, stamp);
      } else {
        const { error } = await supabase.from('client_annual_turnover').insert({ client_id: clientId, financial_year: draft.fy, ...values, ...stamp });
        if (error && error.code !== '23505') throw error;
        ok = !error;
      }
      if (!ok) {
        await refresh(null);
        toast.error(changedElsewhereMsg(`the turnover of FY ${draft.fy}`));
        return;
      }
      toast.success(`Turnover saved for FY ${draft.fy}.`);
      editing.current = null;
      live.loaded(null);
      setDraft(null);
      await load(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      toast.error('Save failed: ' + message);
    } finally {
      setSaving(false);
    }
  };

  const deleteRow = async (row: TurnoverRow) => {
    if (!canAddEditClients()) { toast.error('Needs the Add / edit clients permission — ask a GST Manager to add it to your position'); return; }
    const { error } = await supabase.from('client_annual_turnover').delete().eq('id', row.id);
    if (error) { toast.error('Delete failed: ' + error.message); return; }
    toast.success(`FY ${row.financial_year} turnover removed.`);
    load();
  };

  return (
    <Card>
      <CardHeader className="px-4 pb-2 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <CardTitle className="text-[15px] leading-snug">Annual Turnover</CardTitle>
            <CardDescription className="text-xs leading-snug">
              Feeds the Interest/Late Fee and Rule 42 ITC-reversal reports (late-fee turnover slab, Rule 42 exempt-turnover ratio). Not used anywhere else in the app.
            </CardDescription>
          </div>
          {!draft && (
            <Button variant="outline" size="sm" className={WS_BTN} onClick={startAdd}>
              <Plus className="h-3.5 w-3.5" /> Add Year
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-3">
        <ChangedElsewhere className="mb-3" clash={live.clash} what={`FY ${draft?.fy ?? ''}`} onLatest={live.takeLatest} onKeep={live.keepMine} />
        {loading ? (
          <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading turnover…</div>
        ) : (
          <div className={WS_TABLE_WRAP}>
          <table className={cn(WS_TABLE, 'min-w-[640px]')}>
            <thead>
              <tr>
                <th className={WS_TH}>Financial Year</th>
                <th className={cn(WS_TH, 'text-right')}>Aggregate Turnover</th>
                <th className={cn(WS_TH, 'text-right')}>Exempt Turnover</th>
                <th className={cn(WS_TH, 'text-right')}>ITC excl. to Exempt (T1)</th>
                <th className={cn(WS_TH, 'w-32')} />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && !draft && (
                <tr><td colSpan={5} className="px-2 py-6 text-center text-sm text-muted-foreground">No turnover on record yet.</td></tr>
              )}
              {rows.map((row) => (
                draft?.fy === row.financial_year ? null : (
                  <tr key={row.id} className={WS_TR}>
                    <td className={cn(WS_TD, 'font-medium')}>FY {row.financial_year}</td>
                    <td className={WS_TD_NUM}>{row.aggregate_turnover != null ? row.aggregate_turnover.toLocaleString('en-IN') : '—'}</td>
                    <td className={WS_TD_NUM}>{row.exempt_turnover != null ? row.exempt_turnover.toLocaleString('en-IN') : '—'}</td>
                    <td className={WS_TD_NUM}>{row.itc_directly_attributable_exempt != null ? row.itc_directly_attributable_exempt.toLocaleString('en-IN') : '—'}</td>
                    <td className={cn(WS_TD, 'py-0.5')}>
                      <div className="flex gap-1 justify-end">
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => startEdit(row)}>Edit</Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive"
                          onClick={() => deleteRow(row)}
                          disabled={!canAddEditClients()}
                          title={canAddEditClients() ? undefined : 'Needs the Add / edit clients permission — ask a GST Manager to add it to your position'}
                          aria-label={`Delete FY ${row.financial_year}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              ))}
              {draft && (
                <tr className="bg-muted/30">
                  <td className={cn(WS_TD, 'p-1')}>
                    <select
                      className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
                      value={draft.fy}
                      onChange={(e) => setDraft({ ...draft, fy: e.target.value })}
                    >
                      {fyOptions().map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}
                    </select>
                  </td>
                  <td className={cn(WS_TD, 'p-1')}>
                    <Input type="number" value={draft.aggregate} onChange={(e) => setDraft({ ...draft, aggregate: e.target.value })} placeholder="0" className={cn(WS_CONTROL, 'text-right tabular-nums md:text-xs')} />
                  </td>
                  <td className={cn(WS_TD, 'p-1')}>
                    <Input type="number" value={draft.exempt} onChange={(e) => setDraft({ ...draft, exempt: e.target.value })} placeholder="0" className={cn(WS_CONTROL, 'text-right tabular-nums md:text-xs')} />
                  </td>
                  <td className={cn(WS_TD, 'p-1')}>
                    <Input type="number" value={draft.t1} onChange={(e) => setDraft({ ...draft, t1: e.target.value })} placeholder="0 (optional)" className={cn(WS_CONTROL, 'text-right tabular-nums md:text-xs')} />
                  </td>
                  <td className={cn(WS_TD, 'p-1')}>
                    <div className="flex gap-1 justify-end">
                      <Button size="sm" className="h-7 px-2" onClick={saveDraft} disabled={saving} aria-label="Save turnover">
                        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      </Button>
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { editing.current = null; live.loaded(null); setDraft(null); }} disabled={saving}>Cancel</Button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default AnnualTurnoverCard;

// The client and period switcher of the phone shell (PShNav board 4): one
// bottom sheet on every client-scoped screen, period chips on top, then the
// clients with a search. It sets the same ClientContext / MonthContext the
// desktop pages read, so the screen below follows.
import React, { useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { supabase } from '@/integrations/supabase/client';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { cn } from '@/lib/utils';
import { SkeletonList } from '../SkeletonList';

export interface ShellClient { id: string; name: string; gstin: string | null }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "11/2026" → "Nov 2026". */
export function periodLabel(mmYyyy: string): string {
  const m = /^(\d{2})\/(\d{4})$/.exec(mmYyyy);
  return m ? `${MONTHS[Number(m[1]) - 1]} ${m[2]}` : mmYyyy;
}

/** This month and the 17 before it, newest first, as MM/YYYY. */
function recentPeriods(): string[] {
  const out: string[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = 0; i < 18; i++) {
    out.push(`${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
}

/** The clients this login may see (RLS decides), by name. Named columns only, never '*'. */
export function useShellClients(enabled: boolean): { clients: ShellClient[] | null } {
  const [clients, setClients] = useState<ShellClient[] | null>(null);
  useEffect(() => {
    if (!enabled || clients) return;
    let live = true;
    supabase.from('clients').select('id, name, gstin').order('name').then(({ data }) => {
      if (live) setClients(((data ?? []) as ShellClient[]));
    });
    return () => { live = false; };
  }, [enabled, clients]);
  return { clients };
}

export const ClientPeriodSheet: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; clients: ShellClient[] | null }> = ({ open, onOpenChange, clients }) => {
  const { selectedClientId, setSelectedClientId } = useClient();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const [q, setQ] = useState('');
  const periods = useMemo(recentPeriods, []);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = clients ?? [];
    return needle ? list.filter((c) => c.name.toLowerCase().includes(needle) || (c.gstin ?? '').toLowerCase().includes(needle)) : list;
  }, [clients, q]);

  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[88dvh] px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between pt-2">
          <DrawerTitle className="text-[17px] font-semibold">Client and period</DrawerTitle>
          <button type="button" onClick={() => onOpenChange(false)} className="h-11 px-2 text-base font-semibold text-primary">Done</button>
        </div>
        <DrawerDescription className="sr-only">Choose the client and the return period for the screens below.</DrawerDescription>

        <h3 className="mt-2 text-[13px] font-semibold text-muted-foreground">Period</h3>
        <div role="radiogroup" aria-label="Period" className="-mx-4 mt-1.5 flex flex-none gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
          {periods.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={p === selectedMonth} onClick={() => setSelectedMonth(p)}
              className={cn('h-[34px] flex-none whitespace-nowrap rounded-full border px-3.5 text-sm font-medium',
                p === selectedMonth ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground/80')}>
              {periodLabel(p)}
            </button>
          ))}
        </div>

        <h3 className="mt-4 text-[13px] font-semibold text-muted-foreground">Client{clients ? ` · ${clients.length}` : ''}</h3>
        <label className="mt-1.5 flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
          <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or GSTIN" aria-label="Search clients"
            className="min-w-0 flex-1 bg-transparent text-base outline-none" />
        </label>
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
          {!clients ? <SkeletonList rows={4} /> : (
            <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
              {shown.map((c) => {
                const on = c.id === selectedClientId;
                return (
                  <button key={c.id} type="button" onClick={() => { setSelectedClientId(c.id); onOpenChange(false); }} aria-pressed={on}
                    className="flex min-h-[56px] w-full items-center gap-3 border-b border-border/60 px-4 py-2 text-left last:border-b-0 active:bg-muted">
                    <span className="flex min-w-0 flex-1 flex-col leading-[18px]">
                      <span className="truncate text-[15px] font-semibold">{c.name}</span>
                      <span className="truncate text-[13px] text-muted-foreground">{c.gstin ?? 'No GSTIN'}</span>
                    </span>
                    {on ? <Check className="h-5 w-5 text-primary" aria-label="Selected" /> : null}
                  </button>
                );
              })}
              {!shown.length ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">No client matches.</p> : null}
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
};

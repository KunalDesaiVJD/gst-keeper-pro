import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { asTax, standing, valueWords, type LastYearItem, type LastYearValue } from '@/lib/gstr9/lastYear';
import type { Tax } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';

const HEADS: Array<[keyof Tax, string]> = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];

/** Another figure in a frozen place, or last year's put back: by duty, with a reason, in the change log (docs §90). */
export const LastYearChange: React.FC<{ item: LastYearItem }> = ({ item }) => {
  const { canEditLastYear, setLastYearFigure } = useWorkspace();
  const [mode, setMode] = useState<'change' | 'back' | null>(null);
  const [t, setT] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const row = item.row;
  const cols = item.place.money ? [HEADS[0]] : HEADS;
  useEffect(() => {
    if (!mode || !row) return;
    const now = asTax(standing(row));
    setT(HEADS.map(([h]) => String(now[h] || '')));
    setReason('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  if (!row || !canEditLastYear) return null;
  const nums = cols.map((_, k) => ((t[k] ?? '').trim() === '' ? 0 : Number((t[k] ?? '').replace(/,/g, ''))));
  const why = mode === 'change' && nums.some((n) => !Number.isFinite(n)) ? 'Type amounts only.' : reason.trim().length < 10 ? 'Give the reason (at least 10 characters).' : null;
  const save = async () => {
    if (why || !mode) return;
    setBusy(true);
    const next: LastYearValue | null = mode === 'back' ? null : item.place.money ? nums[0] : { i: nums[0], c: nums[1], s: nums[2], x: nums[3] };
    const ok = await setLastYearFigure(item.key, next, reason.trim());
    setBusy(false);
    if (ok) setMode(null);
  };
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setMode('change')}>Change</Button>
      {row.changed && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setMode('back')}>Use last year&apos;s figure</Button>}
      <Dialog open={!!mode} onOpenChange={(o) => { if (!o && !busy) setMode(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{mode === 'back' ? "Put last year's figure back" : 'Change a figure brought from last year'}</DialogTitle>
            <DialogDescription>{item.place.label}. Last year&apos;s {item.place.from}: {valueWords(row.value)}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {mode === 'change' && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {cols.map(([h, l], k) => (
                  <label key={h} className="space-y-1 text-xs">
                    <span className="block text-muted-foreground">{item.place.money ? 'Amount' : l}</span>
                    <Input inputMode="decimal" className="h-8 text-right tabular-nums" value={t[k] ?? ''} onChange={(e) => setT(HEADS.map((_, j) => (j === k ? e.target.value : t[j] ?? '')))} />
                  </label>
                ))}
              </div>
            )}
            <label className="block space-y-1 text-xs">
              <span className="block text-muted-foreground">Reason</span>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <p className="text-xs text-muted-foreground">The place stays frozen for everyone else. Your name and the reason go to the change log and are printed in the papers.</p>
          </div>
          <DialogFooter className="items-center gap-2">
            {why && <span className="mr-auto text-xs text-muted-foreground">{why}</span>}
            <Button variant="outline" onClick={() => setMode(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void save()} disabled={busy || !!why}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
};

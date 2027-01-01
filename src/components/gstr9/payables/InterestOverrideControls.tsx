import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { InterestOverride } from '@/lib/gstr9/autoInterest';
import type { Tax } from '@/lib/gstr9/types';
import { rupees, sumTax } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';

// An interest line of Payables left out for good, or its amount amended, by a person with the duty and with a reason
// (docs/GSTR9_9C_WORKINGS.md §81). It stands through every recalculation and pull until it is taken off.

const HEADS: Array<[keyof Tax, string]> = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];
type Action = 'exclude' | 'amend' | 'remove';
const TITLE: Record<Action, string> = { exclude: 'Leave this interest out', amend: 'Amend the interest', remove: 'Go back to the interest worked out' };

/** What was decided on the line, said under it. */
export const OverrideSaid: React.FC<{ over: InterestOverride; computed: Tax }> = ({ over, computed }) => (
  <span>
    <b>{over.action === 'exclude' ? 'Left out' : 'Amount amended'}</b> by {over.byName} on {over.at.slice(0, 10).split('-').reverse().join('-')}: {over.reason}.
    {' '}Worked out now: <span className="tabular-nums">{rupees(sumTax(computed))}</span>.
  </span>
);

export const InterestOverrideControls: React.FC<{ line: string; label: string; computed: Tax; over?: InterestOverride }> = ({ line, label, computed, over }) => {
  const { canExcludeInterest: canOut, canAmendInterest: canAmend, setInterestOverride } = useWorkspace();
  const [action, setAction] = useState<Action | null>(null);
  const [t, setT] = useState<Record<keyof Tax, string>>({ i: '', c: '', s: '', x: '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!action) return;
    const from = over?.amount ?? computed;
    setT({ i: String(from.i || ''), c: String(from.c || ''), s: String(from.s || ''), x: String(from.x || '') });
    setReason(action === 'remove' ? '' : over?.reason ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);
  // What stands is changed or taken off only by a person holding the duty it was set under.
  const mayChange = !over || (over.action === 'exclude' ? canOut : canAmend);
  if (!mayChange || (!canOut && !canAmend)) return null;
  // A nil line with nothing decided on it has nothing to leave out or amend.
  if (!over && HEADS.every(([h]) => Math.abs(computed[h]) < 0.005)) return null;
  const nums = Object.fromEntries(HEADS.map(([h]) => [h, t[h].trim() === '' ? 0 : Number(t[h].replace(/,/g, ''))])) as unknown as Tax;
  const why = action === 'amend' && HEADS.some(([h]) => !Number.isFinite(nums[h]) || nums[h] < 0) ? 'Type amounts only, none of them minus.'
    : reason.trim().length < 10 ? 'Give the reason (at least 10 characters).' : null;
  const save = async () => {
    if (why || !action) return;
    setBusy(true);
    const ok = await setInterestOverride(line, action, action === 'amend' ? nums : null, reason.trim(), computed);
    setBusy(false);
    if (ok) setAction(null);
  };
  const btn = (a: Action, text: string) => <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setAction(a)}>{text}</Button>;
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {canAmend && btn('amend', over?.action === 'amend' ? 'Change amount' : 'Amend amount')}
      {canOut && over?.action !== 'exclude' && btn('exclude', 'Leave out')}
      {over && btn('remove', 'Use the amount worked out')}
      <Dialog open={!!action} onOpenChange={(o) => { if (!o && !busy) setAction(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{action ? TITLE[action] : ''}</DialogTitle>
            <DialogDescription>{label}. Worked out now: {rupees(sumTax(computed))}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {action === 'amend' && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {HEADS.map(([h, l]) => (
                  <label key={h} className="space-y-1 text-xs">
                    <span className="block text-muted-foreground">{l}</span>
                    <Input inputMode="decimal" className="h-8 text-right tabular-nums" value={t[h]} onChange={(e) => setT({ ...t, [h]: e.target.value })} />
                  </label>
                ))}
              </div>
            )}
            <label className="block space-y-1 text-xs">
              <span className="block text-muted-foreground">Reason</span>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <p className="text-xs text-muted-foreground">
              {action === 'remove' ? 'Payables, GSTR-9C and the papers use the worked out amount again.'
                : 'It stays through every recalculation and pull, on a locked working too, until it is taken off here. Your name and the reason are printed in the papers.'}
            </p>
          </div>
          <DialogFooter className="items-center gap-2">
            {why && <span className="mr-auto text-xs text-muted-foreground">{why}</span>}
            <Button variant="outline" onClick={() => setAction(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void save()} disabled={busy || !!why}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
};

import React, { useEffect, useState } from 'react';
import { Loader2, LockOpen } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MIN_REVIEW_NOTE } from '@/lib/gstr9/signoffFlow';
import { useFilingException } from '../signoff/useFilingException';
import { useWorkspace } from '../WorkspaceContext';
import { fmtWhen } from './steps';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * An open working is not for filing (30 Dec 2026, §61). Whoever holds the duty
 * "Allow filing without the lock" may let this one client's year be filed for
 * 2 days, with a reason; the administrator is alerted.
 */
export const FilingExceptionRow: React.FC = () => {
  const { client, financialYear } = useWorkspace();
  const x = useFilingException();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setReason(''); }, [open]);
  if (!x.applies) return null;

  const run = async (go: () => Promise<void>, done: string, verb: string) => {
    setBusy(true);
    try { await go(); toast.success(done); setOpen(false); } catch (e) { toast.error(`Could not ${verb}: ${errText(e)}`); } finally { setBusy(false); }
  };

  return (
    <div className={cn('rounded-md border px-3 py-2 text-xs', x.exception ? 'border-warning/40 bg-warning/5' : 'bg-muted/30')}>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <LockOpen className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
        <span className="min-w-0 flex-1">
          {x.exception
            ? <>May be filed without the lock until {fmtWhen(x.exception.valid_until)}{x.exception.given_by_name ? `, allowed by ${x.exception.given_by_name}` : ''}: {x.exception.reason}</>
            : 'Not locked, so GSTR-9 / 9C must not be filed yet. The GSTR-9C JSON for the portal opens at the lock.'}
        </span>
        {x.mayAllow && (x.exception
          ? <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => void run(x.takeBack, 'Taken back: it waits for the lock again.', 'take it back')}>Take back</Button>
          : <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setOpen(true)}>Allow filing without the lock…</Button>)}
      </span>
      <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Allow filing without the lock?</DialogTitle>
            <DialogDescription>
              {client.name}, FY {financialYear}: GSTR-9 / 9C may be filed for the next 2 days although nobody has reviewed and locked the working. Your name and reason are recorded, the administrator is alerted, and the return is marked as filed by exception.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="filing-exception-reason" className="text-xs">Why must it be filed before the lock? (required, at least {MIN_REVIEW_NOTE} characters)</Label>
            <Textarea id="filing-exception-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. Last day, reviewer away; figures checked with the partner on the phone" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="destructive" disabled={busy || reason.trim().length < MIN_REVIEW_NOTE}
              onClick={() => void run(() => x.give(reason.trim()), 'Allowed for 2 days. The administrator is alerted.', 'allow it')}>
              {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Allow for 2 days
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

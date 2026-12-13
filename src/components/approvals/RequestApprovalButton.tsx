import React, { useState } from 'react';
import { Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { WS_BTN } from '@/components/workspace/theme';
import { requestApproval, type ApprovalActionKey } from '@/lib/approvals';

const MIN_REASON = 5;

/**
 * Asks for an approval instead of doing the thing (maker-checker). The person
 * gives a reason; the request goes to /approvals, where someone else who holds
 * the duty decides it, and on approval the database runs the action under the
 * approver's session. Use it where the signed-in person may not do the action
 * themselves, e.g. reopening a filed month or overriding an opening.
 */
export const RequestApprovalButton: React.FC<{
  action: ApprovalActionKey;
  clientId?: string | null;
  /** The action's own fields, e.g. { return_type, period } for twob_reopen_filed. */
  payload: Record<string, unknown>;
  amount?: number | null;
  /** What the request asks, shown in the dialog. */
  summary: string;
  label?: string;
  disabled?: boolean;
  size?: 'sm' | 'default';
  variant?: 'outline' | 'default' | 'secondary' | 'ghost';
  className?: string;
  onRequested?: (requestId: string) => void;
}> = ({ action, clientId, payload, amount, summary, label = 'Ask for approval', disabled, size = 'sm', variant = 'outline', className, onRequested }) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = reason.trim().length >= MIN_REASON;

  const send = async () => {
    if (!ok) return;
    setBusy(true);
    try {
      const id = await requestApproval({ action, clientId, payload, amount, reason: reason.trim() });
      toast.success('Asked for approval. It waits on Approvals until someone decides it.');
      setOpen(false);
      setReason('');
      onRequested?.(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not sent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" size={size} variant={variant} className={className ?? WS_BTN} disabled={disabled} onClick={() => setOpen(true)}>
        <Send className="h-3.5 w-3.5" />
        {label}
      </Button>
      <Dialog open={open} onOpenChange={(v) => { if (!busy) setOpen(v); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Ask for approval</DialogTitle>
            <DialogDescription>{summary}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="approval-reason" className="text-sm">Reason</Label>
            <Textarea
              id="approval-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why this is needed"
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              Required. The person who decides sees it, and it stays in the approval's history.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" disabled={!ok || busy} onClick={() => void send()}>
              {busy ? 'Sending…' : 'Send for approval'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default RequestApprovalButton;

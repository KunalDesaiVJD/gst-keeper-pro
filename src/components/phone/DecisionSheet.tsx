import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { cn } from '@/lib/utils';

/**
 * A decision confirmed on a bottom sheet (approve, reject, sign off): what is
 * being decided, the facts, an optional reason, and one confirm button. A
 * `reasonRequired` sheet will not confirm without a reason. (Face ID comes later.)
 */
export const DecisionSheet: React.FC<{
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  summary?: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  reasonLabel?: string;
  reasonRequired?: boolean;
  onConfirm: (reason: string) => Promise<void> | void;
}> = ({ open, onOpenChange, title, summary, confirmLabel, destructive, reasonLabel, reasonRequired, onConfirm }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const blocked = busy || (reasonRequired && !reason.trim());
  const confirm = async () => {
    setBusy(true);
    try { await onConfirm(reason.trim()); onOpenChange(false); setReason(''); } finally { setBusy(false); }
  };
  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{title}</DrawerTitle>
        <DrawerDescription asChild><div className="mt-2 text-[15px] text-foreground/80">{summary}</div></DrawerDescription>
        {reasonLabel ? (
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">
            {reasonLabel}{reasonRequired ? ' (required)' : ''}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
              className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
          </label>
        ) : null}
        <div className="mt-5 flex gap-2.5">
          <button type="button" onClick={() => onOpenChange(false)} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
          <button type="button" onClick={() => void confirm()} disabled={blocked}
            className={cn('flex h-12 flex-1 items-center justify-center gap-2 rounded-xl text-base font-semibold text-white disabled:opacity-50', destructive ? 'bg-destructive' : 'bg-primary')}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}{confirmLabel}
          </button>
        </div>
      </DrawerContent>
    </Drawer>
  );
};

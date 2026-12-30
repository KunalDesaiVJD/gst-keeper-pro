// "Allow filing without the lock" on the phone (docs/GSTR9_9C_WORKINGS.md §61): the
// desktop's FilingExceptionRow on a sheet, through the same hook and database checks.
import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useFilingException } from '@/components/gstr9/signoff/useFilingException';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { MIN_REVIEW_NOTE } from '@/lib/gstr9/signoffFlow';
import { dayText, NoteField, PhoneSheet, SheetButtons } from '../phase4Ui';

export const FilingExceptionPhone: React.FC = () => {
  const { client, financialYear } = useWorkspace();
  const x = useFilingException();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setReason(''); }, [open]);
  if (!x.applies) return null;
  const run = async (go: () => Promise<void>, done: string) => {
    setBusy(true);
    try { await go(); toast.success(done); setOpen(false); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <section className={`rounded-xl px-3.5 py-3 text-[13px] ${x.exception ? 'bg-warning/15' : 'bg-muted'}`}>
      <p>
        {x.exception
          ? `May be filed without the lock until ${dayText(x.exception.valid_until)}${x.exception.given_by_name ? `, allowed by ${x.exception.given_by_name}` : ''}: ${x.exception.reason}`
          : 'Not locked, so GSTR-9 / 9C must not be filed yet.'}
      </p>
      {x.mayAllow ? (
        <button type="button" disabled={busy} className="mt-1 h-11 text-[15px] font-semibold text-primary disabled:opacity-50"
          onClick={() => (x.exception ? void run(x.takeBack, 'Taken back: it waits for the lock again.') : setOpen(true))}>
          {x.exception ? 'Take back' : 'Allow filing without the lock'}
        </button>
      ) : null}
      <PhoneSheet open={open} onOpenChange={(o) => { if (!busy) setOpen(o); }} title="Allow filing without the lock?" description={`${client.name} · FY ${financialYear}`}
        footer={<SheetButtons onCancel={() => setOpen(false)} confirmLabel="Allow for 2 days" destructive busy={busy} disabled={reason.trim().length < MIN_REVIEW_NOTE}
          onConfirm={() => void run(() => x.give(reason.trim()), 'Allowed for 2 days. The administrator is alerted.')} />}>
        <p className="text-[13px]">Your name and reason are recorded, the administrator is alerted, and the return is marked as filed by exception.</p>
        <NoteField label="Why must it be filed before the lock?" value={reason} onChange={setReason} min={MIN_REVIEW_NOTE} />
      </PhoneSheet>
    </section>
  );
};

import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { setHearing } from '@/lib/noticeWorkspace';
import { noticeTitle } from '@/lib/noticeFormat';
import { useHeld } from '@/lib/live/useHeld';
import { useSaveClash } from '@/lib/live/useSaveClash';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import type { NoticeRef } from './NoticeContext';

/** Fix (or clear) the personal hearing: date plus time, venue and officer. */
export const HearingDialog: React.FC<{
  notice: NoticeRef;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => void;
}> = ({ notice: liveNotice, open, onOpenChange, onDone }) => {
  // The notice as it was when the form opened: a change made meanwhile never refills it.
  const [notice, holdNotice] = useHeld(open && liveNotice.id, liveNotice);
  const clash = useSaveClash();
  const { user } = useAuth();
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) { clash.clear(); return; }
    setDate(notice.hearing_date ?? '');
    setNote(notice.hearing_note ?? '');
  }, [open, notice.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const settle = (theirs: boolean) => {
    const now = { ...notice, ...clash.now } as NoticeRef;
    holdNotice(now);
    if (theirs) { setDate(now.hearing_date ?? ''); setNote(now.hearing_note ?? ''); }
    clash.clear();
  };

  const save = async (clear = false) => {
    if (!user) return;
    setSaving(true);
    try {
      await setHearing(notice.id, clear ? { date: null, note: null } : { date: date || null, note: note.trim() || null }, user, { hearing_date: notice.hearing_date ?? null, hearing_note: notice.hearing_note ?? null });
      toast.success(clear ? 'Hearing cleared.' : 'Hearing saved — it is on the calendar and the owner\'s morning list.');
      onOpenChange(false);
      onDone();
    } catch (e) {
      if (clash.caught(e)) { onDone(); return; }
      toast.error(`Couldn't save the hearing: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Personal hearing · {notice.client_name}</DialogTitle>
          <DialogDescription>{notice.reference_number || notice.case_id || 'No reference'} · {noticeTitle(notice)}</DialogDescription>
        </DialogHeader>
        <ChangedElsewhere clash={clash.clash} what="The hearing" onLatest={() => settle(true)} onKeep={() => settle(false)} />
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="hearing-date" className="text-xs">Hearing on <span className="text-destructive">*</span></Label>
            <Input id="hearing-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="hearing-note" className="text-xs">Time, venue, officer</Label>
            <Input id="hearing-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="11:30 · Range III, Ahmedabad · Asst. Commissioner" className="h-9" />
          </div>
        </div>
        <DialogFooter className="gap-2">
          {notice.hearing_date && <Button variant="outline" className="mr-auto" onClick={() => save(true)} disabled={saving || !!clash.clash}>Clear hearing</Button>}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save(false)} disabled={!date || saving || !!clash.clash}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default HearingDialog;

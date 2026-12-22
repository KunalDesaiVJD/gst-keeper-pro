import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Note } from '@/components/gstr9/ui';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { logReply } from '@/lib/noticeWorkspace';
import { istToday } from '@/lib/noticeFacts';
import { fmtDate, noticeTitle } from '@/lib/noticeFormat';
import { useHeld } from '@/lib/live/useHeld';
import type { NoticeRef } from './NoticeContext';

export interface PortalReply { date: string | null; ref: string | null }

interface DraftLite { id: string; version: number; status: string }

const STATUS_WORD: Record<string, string> = {
  draft: 'draft', in_review: 'with partner', changes_requested: 'changes asked', approved: 'approved', superseded: 'superseded', filed: 'filed',
};
const NONE = 'none';

/**
 * Log a reply filed on the portal (audit U-30-1/2): titled with the notice it
 * is for, pre-filled from the reply the portal shows in the case folder, and
 * moving the notice to Filed. Since 11 December 2026 it records the version
 * filed (notice_reply_log): the approved one by default; another version, or
 * none while the notice has drafts, only with a reason.
 */
export const LogReplyDialog: React.FC<{
  notice: NoticeRef;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => void;
  portalReply?: PortalReply | null;
  /** The version to pre-select (the Draft tab's approved one). */
  draftId?: string | null;
}> = ({ notice, open, onOpenChange, onDone, portalReply: liveReply, draftId }) => {
  // What the portal shows fills the form once, when it opens.
  const [portalReply] = useHeld(open && notice.id, liveReply);
  const picks = useRef(false);
  const { user } = useAuth();
  const [date, setDate] = useState(istToday());
  const [ref, setRef] = useState('');
  const [chosen, setChosen] = useState<string>(NONE);
  const [reason, setReason] = useState('');
  const [askReason, setAskReason] = useState(false);
  const [saving, setSaving] = useState(false);

  const drafts = useQuery({
    queryKey: ['notice-drafts-lite', notice.id],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from('notice_drafts').select('id, version, status').eq('notice_id', notice.id).order('version', { ascending: false });
      if (error) throw error;
      return (data ?? []) as DraftLite[];
    },
  });
  const list = useMemo(() => drafts.data ?? [], [drafts.data]);
  const approved = list.find((d) => d.status === 'approved') ?? null;
  const picked = list.find((d) => d.id === chosen) ?? null;
  const needsReason = list.length > 0 && (!picked || (picked.status !== 'approved' && picked.status !== 'filed'));

  useEffect(() => {
    if (!open) return;
    setDate(portalReply?.date || istToday());
    setRef(portalReply?.ref || '');
    setReason('');
    setAskReason(false);
    picks.current = false;
  }, [open, portalReply]);
  useEffect(() => {
    if (!open || !drafts.data || picks.current) return;
    const pre = drafts.data.find((d) => d.id === draftId) ?? drafts.data.find((d) => d.status === 'approved') ?? drafts.data.find((d) => d.status === 'filed') ?? drafts.data[0];
    setChosen(pre?.id ?? NONE);
  }, [open, drafts.data, draftId]);

  const save = async () => {
    if (!user || !date) return;
    if (needsReason && !reason.trim()) { setAskReason(true); return; }
    setSaving(true);
    try {
      const r = await logReply(notice.id, {
        date, ref: ref.trim() || null, arn: ref.trim() || null, draftId: picked?.id ?? null, reason: needsReason ? reason.trim() : null,
      }, user);
      if (r.kind === 'needs_reason') { setAskReason(true); toast.warning('Say why a version that is not approved was filed.'); return; }
      toast.success(`Reply logged${r.version ? ` with draft v${r.version}` : ''}; the notice is now Filed.`);
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error(`Couldn't log the reply: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Log reply · {notice.client_name}</DialogTitle>
          <DialogDescription>
            {notice.reference_number || notice.case_id || 'No reference'} · {noticeTitle(notice)}
            {notice.effective_due ? ` · due ${fmtDate(notice.effective_due)}` : ''}
          </DialogDescription>
        </DialogHeader>
        {portalReply && (portalReply.date || portalReply.ref) && (
          <Note tone="info">Filled from the reply the portal shows in this case's folder — check it.</Note>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="reply-date" className="text-xs">Filed on <span className="text-destructive">*</span></Label>
            <Input id="reply-date" type="date" value={date} max={istToday()} onChange={(e) => setDate(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="reply-ref" className="text-xs">ARN / acknowledgement no.</Label>
            <Input id="reply-ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. AD2410260012345" className="h-9 font-mono" />
          </div>
        </div>
        {list.length > 0 && (
          <div className="space-y-1">
            <Label htmlFor="reply-version" className="text-xs">Version filed</Label>
            <Select value={chosen} onValueChange={(v) => { picks.current = true; setChosen(v); setAskReason(false); }}>
              <SelectTrigger id="reply-version" className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {list.map((d) => <SelectItem key={d.id} value={d.id}>v{d.version} · {STATUS_WORD[d.status] ?? d.status}</SelectItem>)}
                <SelectItem value={NONE}>Not one of these drafts</SelectItem>
              </SelectContent>
            </Select>
            {!approved && !list.some((d) => d.status === 'filed') && (
              <p className="text-xs text-warning-strong">No version is approved yet. Log it only if the reply really went without the partner's approval, and say why.</p>
            )}
          </div>
        )}
        {needsReason && (
          <div className="space-y-1">
            <Label htmlFor="reply-reason" className="text-xs">
              Why {picked ? `v${picked.version}, not an approved version,` : 'a reply other than these drafts'} was filed <span className="text-destructive">*</span>
            </Label>
            <Textarea id="reply-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="text-sm"
              aria-invalid={askReason && !reason.trim()} placeholder="e.g. approved by the partner by phone; filed the client's own text" />
            {askReason && !reason.trim() && <p className="text-xs text-destructive-strong">A reason is needed for this version.</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={!date || saving}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Log reply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default LogReplyDialog;

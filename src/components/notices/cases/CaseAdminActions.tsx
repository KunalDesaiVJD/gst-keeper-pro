// Closing a case for good, reopening it, or marking it handled elsewhere (by
// another CA): Firm Admin and GST manager only, checked again in the database
// (notice_case_close / notice_case_reopen / notice_case_exclude, migration
// 20261013110000). A case handled elsewhere leaves every tile, list and count.
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { MenuAction } from '@/components/page';
import { useAuth } from '@/contexts/AuthContext';
import { closeCase, excludeCase, reopenCase } from '@/lib/noticeCases';

const CLOSE_REASONS = ['No action required', 'Settled: paid and accepted', 'Dropped by the department', 'Time barred', 'Duplicate of another case'];
const ELSEWHERE_REASONS = ['Handled by another CA', 'Handled by the client', 'Not in our engagement'];

/**
 * v3 (19 Dec 2026): the case's admin doors as items for the page's More menu
 * (Reopen; Hide, handled elsewhere and Close for good last, in red), with the
 * reason dialog they open. No items without the duty manage_notice_cases.
 */
export function useCaseAdminActions(clientId: string, caseKey: string, open: boolean): { items: MenuAction[]; dialog: React.ReactNode } {
  const { user, can } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [which, setDialog] = useState<'close' | 'elsewhere' | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = !!user && can('manage_notice_cases');
  const actor = { id: user?.id ?? '', firstName: user?.firstName ?? '' };

  const refresh = () => {
    for (const k of ['notice-case', 'notice-cases', 'notice-case-counts', 'notice-case-items', 'notice-case-advice', 'notices-command-centre']) {
      qc.invalidateQueries({ queryKey: [k] });
    }
  };
  const run = async (what: () => Promise<void>, done: string, after?: () => void) => {
    setBusy(true);
    try {
      await what();
      toast.success(done);
      setDialog(null);
      refresh();
      after?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const openDialog = (d: 'close' | 'elsewhere') => { setReason(d === 'close' ? CLOSE_REASONS[0] : ELSEWHERE_REASONS[0]); setDialog(d); };

  const items: MenuAction[] = [
    { key: 'reopen', label: 'Reopen', icon: <RotateCcw />, hidden: !allowed || open, disabled: busy,
      onSelect: () => { void run(() => reopenCase(clientId, caseKey, actor), 'Case reopened'); } },
    { key: 'elsewhere', label: 'Hide, handled elsewhere', icon: <Ban />, destructive: true, hidden: !allowed, onSelect: () => openDialog('elsewhere') },
    { key: 'close', label: 'Close for good', icon: <CheckCircle2 />, destructive: true, hidden: !allowed || !open, onSelect: () => openDialog('close') },
  ];

  const dialogEl = !allowed ? null : (
      <Dialog open={which !== null} onOpenChange={(o) => { if (!o) setDialog(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{which === 'close' ? 'Close the case' : 'Handled elsewhere'}</DialogTitle>
            <DialogDescription>
              {which === 'close'
                ? 'Every open notice of the case is closed with this reason. No appeal or reply is offered on a closed case; reopen it if something comes up.'
                : 'The case leaves every dashboard, list, count and e-mail, and so does anything that arrives in it later. Bring it back from Notices · Settings.'}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1.5">
            {(which === 'close' ? CLOSE_REASONS : ELSEWHERE_REASONS).map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)}
                className={`rounded-full border px-2.5 py-1 text-xs ${reason === r ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>{r}</button>
            ))}
          </div>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} aria-label="Reason" className="text-sm" />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDialog(null)}>Cancel</Button>
            <Button size="sm" disabled={busy || !reason.trim()}
              onClick={() => which === 'close'
                ? run(() => closeCase(clientId, caseKey, reason.trim(), actor), 'Case closed')
                : run(() => excludeCase(clientId, caseKey, true, reason.trim(), actor), 'Hidden: handled elsewhere', () => navigate('/notices-cases'))}>
              {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />}
              {which === 'close' ? 'Close case' : 'Hide the case'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
  );
  return { items, dialog: dialogEl };
}


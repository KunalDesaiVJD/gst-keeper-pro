import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Building2, Check, ShieldCheck, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import { WS_BTN } from '@/components/workspace/theme';
import { decideClientApproval } from '@/lib/authSession';

type PendingClient = {
  id: string; name: string | null; gstin: string | null; registration_type: string | null;
  created_at: string; approval_requested_by_name: string | null;
  approval_status: string; approval_note: string | null;
};

const fmtIst = (iso: string) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso));

/**
 * Clients waiting for the Firm Admin's approval (20261211100000). A client
 * added by anyone but the Firm Admin is saved pending: until it is approved
 * only the Firm Admin and the person who added it can reach it (the database
 * guard staff_client_scope_guard). Shown to the Firm Admin only; hides when
 * nothing is waiting. `onDecided` lets a page reload its own list.
 */
const ClientApprovalsSection: React.FC<{ onDecided?: () => void }> = ({ onDecided }) => {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const isApprover = can('approve_clients');
  const [rows, setRows] = useState<PendingClient[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<PendingClient | null>(null);
  const [reason, setReason] = useState('');

  // quiet: a live refresh (a failed read throws and is tried again).
  const load = useCallback(async (quiet = false) => {
    const { data, error } = await supabase
      .from('clients')
      .select('id, name, gstin, registration_type, created_at, approval_requested_by_name, approval_status, approval_note')
      .in('approval_status', ['pending', 'rejected'])
      .order('created_at', { ascending: true });
    if (quiet && error) throw error;
    setRows(error ? [] : ((data ?? []) as PendingClient[]));
  }, []);

  useEffect(() => {
    if (isApprover) void load();
  }, [isApprover, load]);
  useLiveChanges(['clients', 'client_approval_log'], { enabled: isApprover, own: true }, () => load(true));

  const decide = async (c: PendingClient, decision: 'approved' | 'rejected', note?: string) => {
    setBusy(c.id);
    try {
      await decideClientApproval(c.id, decision, note);
      toast.success(decision === 'approved'
        ? `${c.name ?? 'Client'} approved. Everyone can now work on it.`
        : `${c.name ?? 'Client'} rejected.`);
      setRejecting(null);
      setReason('');
      await load();
      onDecided?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
    } finally {
      setBusy(null);
    }
  };

  if (!isApprover || rows.length === 0) return null;
  const pending = rows.filter((r) => r.approval_status === 'pending').length;
  const rejected = rows.length - pending;

  return (
    <>
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Clients waiting for your approval
            {pending > 0 && <Badge variant="warning">{pending}</Badge>}
          </span>
        }
        description={'Added by your team. Until you approve a client, only you and the person who added it can see it or work on it.'
          + (rejected ? ` ${rejected} rejected client${rejected === 1 ? '' : 's'} stay hidden until you approve or delete them.` : '')}
      >
        <ul className="divide-y rounded-md border">
          {rows.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-3 px-3 py-2 text-sm">
              <Building2 className="h-4 w-4 mt-0.5 text-primary shrink-0" />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="font-medium text-left hover:underline"
                  onClick={() => navigate(`/edit-client/${c.id}`)}
                >
                  {c.name || '(no name)'}
                </button>
                {c.approval_status === 'rejected' && <Badge variant="destructive" className="ml-2 text-[10px]">Rejected</Badge>}
                <p className="text-xs text-muted-foreground">
                  GSTIN {c.gstin || '-'}{c.registration_type ? ` · ${c.registration_type}` : ''} · added by{' '}
                  {c.approval_requested_by_name || 'an unknown user'} on {fmtIst(c.created_at)}
                  {c.approval_status === 'rejected' && c.approval_note ? ` · Reason: ${c.approval_note}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" className={WS_BTN} disabled={busy !== null} onClick={() => void decide(c, 'approved')}>
                  <Check className="h-3.5 w-3.5" /> Approve
                </Button>
                {c.approval_status === 'pending' && (
                  <Button
                    variant="outline" size="sm" className={WS_BTN} disabled={busy !== null}
                    onClick={() => { setRejecting(c); setReason(''); }}
                  >
                    <X className="h-3.5 w-3.5" /> Reject
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </SectionCard>

      <Dialog open={rejecting !== null} onOpenChange={(o) => { if (!o) setRejecting(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.name ?? 'client'}</DialogTitle>
            <DialogDescription>
              The client stays hidden from the team. {rejecting?.approval_requested_by_name || 'The person who added it'} sees
              it marked Rejected with your reason. You can still approve or delete it later from the Clients page.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason, e.g. duplicate of an existing client"
            rows={3}
          />
          <DialogFooter>
            <Button variant="outline" className={WS_BTN} onClick={() => setRejecting(null)}>Cancel</Button>
            <Button
              variant="destructive" className={WS_BTN}
              disabled={!reason.trim() || busy !== null}
              onClick={() => rejecting && void decide(rejecting, 'rejected', reason.trim())}
            >
              Reject client
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default ClientApprovalsSection;

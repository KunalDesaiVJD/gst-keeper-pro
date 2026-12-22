// Approvals on the phone (Phase 1, board PCoApprovals): the same inbox as the
// desktop (approval_inbox), To decide / My requests / Decided, a module chip
// row, and one request at a time with Approve or Reject on a sheet (a
// rejection always carries a reason). Clients waiting for approval come in the
// same inbox (action client_approval) and are decided here too. Decisions go
// through decideApproval, the desktop's own call; nothing is decided by link.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { APPROVAL_TABLES } from '@/lib/live/approvalTables';
import { useLiveChanges } from '@/lib/live/useLive';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { CheckCheck } from 'lucide-react';
import {
  ActionBar, ChipRow, DecisionSheet, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, type Chip,
} from '@/components/phone';
import {
  approvalItemKey, cancelApproval, decideApproval, isOverdue, loadApprovalInbox, MODULE_LABEL, STATUS_LABEL,
  type ApprovalBox, type ApprovalItem,
} from '@/lib/approvals';
import { cn } from '@/lib/utils';

const fmt = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso)) : '');
const money = (n: number | null) => (n === null ? null : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

const initials = (s: string | null) => (s ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';

const StatusWord: React.FC<{ i: ApprovalItem }> = ({ i }) => {
  const late = isOverdue(i);
  const tone = late || i.status === 'rejected' || i.status === 'failed' ? 'bg-destructive/10 text-destructive'
    : i.status === 'approved' ? 'bg-success/10 text-success-strong'
      : i.status === 'pending' ? 'bg-warning/15 text-foreground' : 'bg-muted text-foreground/70';
  return <span className={cn('rounded-md px-2 py-0.5 text-[12px] font-semibold', tone)}>{late ? 'Overdue' : STATUS_LABEL[i.status]}</span>;
};

const ApprovalsPhone: React.FC = () => {
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const [box, setBox] = useState<ApprovalBox>('to_decide');
  const [mod, setMod] = useState('all');
  const [params, setParams] = useSearchParams();
  const [decision, setDecision] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setItems(await loadApprovalInbox()); } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load approvals.');
      setItems((cur) => cur ?? []);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(APPROVAL_TABLES, { minGapMs: 5_000 }, async () => { setItems(await loadApprovalInbox()); });

  const all = useMemo(() => items ?? [], [items]);
  const inBox = useMemo(() => all.filter((i) => i.box === box), [all, box]);
  const modules = useMemo(() => [...new Set(inBox.map((i) => i.module))].sort(), [inBox]);
  const shown = useMemo(() => inBox
    .filter((i) => mod === 'all' || i.module === mod)
    .sort((a, b) => (box === 'decided'
      ? (b.decided_at ?? '').localeCompare(a.decided_at ?? '')
      : (a.due_at ?? a.requested_at).localeCompare(b.due_at ?? b.requested_at))), [inBox, mod, box]);
  const count = (b: ApprovalBox) => all.filter((i) => i.box === b && (b !== 'to_decide' || i.status === 'pending')).length;

  const openKey = params.get('item');
  const current = openKey ? all.find((i) => approvalItemKey(i) === openKey) ?? null : null;
  const openItem = (i: ApprovalItem) => { const n = new URLSearchParams(params); n.set('item', approvalItemKey(i)); setParams(n); };
  const close = () => { const n = new URLSearchParams(params); n.delete('item'); setParams(n, { replace: true }); };

  const decide = async (note: string) => {
    if (!current || decision === null) return;
    try {
      const r = await decideApproval(current, decision, note || undefined);
      if (r.status === 'failed') toast.error(`Not applied: ${r.error ?? 'the action failed'}. Nothing was changed.`);
      else toast.success(decision ? 'Approved.' : 'Rejected.');
      await load();
      close();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
      throw e;
    }
  };

  const takeBack = async () => {
    if (!current?.request_id) return;
    setBusy(true);
    try {
      await cancelApproval(current.request_id);
      toast.success('Request taken back.');
      await load();
      close();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
    } finally { setBusy(false); }
  };

  if (openKey) {
    if (!items) return <PhonePage title="Request" back={true}><SkeletonList rows={3} /></PhonePage>;
    if (!current) {
      return (
        <PhonePage title="Request" back={true}>
          <EmptyState title="This request is no longer in your inbox" body="It may have been decided or taken back meanwhile." />
        </PhonePage>
      );
    }
    const i = current;
    const canDecide = i.box === 'to_decide' && i.status === 'pending' && i.can_decide;
    const canTakeBack = i.box === 'mine' && i.status === 'pending' && !!i.request_id;
    return (
      <PhonePage title={i.action_label || 'Request'} back={true}
        actionBar={canDecide ? (
          <ActionBar overTabBar
            secondary={{ label: 'Reject', onClick: () => setDecision(false) }}
            primary={{ label: 'Approve', onClick: () => setDecision(true) }} />
        ) : canTakeBack ? <ActionBar primary={{ label: 'Take back', onClick: () => void takeBack(), busy }} /> : undefined}>
        <div className="flex flex-col gap-1">
          <h2 className="text-[20px] font-semibold leading-tight">{i.title}</h2>
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <StatusWord i={i} /><span>{MODULE_LABEL[i.module] ?? i.module}{i.step > 1 ? ` · step ${i.step}` : ''}</span>
          </div>
        </div>
        <KeyValueCard rows={[
          ...(i.client_name ? [{ label: 'Client', value: i.client_name }] : []),
          ...(money(i.amount) ? [{ label: 'Amount', value: money(i.amount), numeric: true }] : []),
          { label: 'Asked by', value: `${i.requested_by_name ?? 'Unknown'} · ${fmt(i.requested_at)}` },
          ...(i.due_at ? [{ label: 'Decide by', value: fmt(i.due_at) }] : []),
          ...(i.decided_at ? [{ label: STATUS_LABEL[i.status], value: `${i.decided_by_name ?? ''} · ${fmt(i.decided_at)}` }] : []),
        ]} />
        {i.reason ? <KeyValueCard title="Reason given" rows={[]} note={<span className="text-[15px] text-foreground">{i.reason}</span>} /> : null}
        {i.decision_note ? <KeyValueCard title="Decision note" rows={[]} note={<span className="text-[15px] text-foreground">{i.decision_note}</span>} /> : null}
        {i.box === 'to_decide' && i.status === 'pending' && !i.can_decide && i.blocked_reason ? (
          <p role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{i.blocked_reason}</p>
        ) : null}
        {i.link ? <Link to={i.link} className="flex h-12 items-center justify-center rounded-xl border border-input bg-card text-base font-semibold text-primary">Open where it was asked</Link> : null}
        <DecisionSheet open={decision !== null} onOpenChange={(o) => { if (!o) setDecision(null); }}
          title={decision ? 'Approve this request?' : 'Reject this request?'}
          summary={<>{i.title}{i.client_name ? <><br /><span className="text-[13px] text-muted-foreground">{i.client_name}</span></> : null}</>}
          confirmLabel={decision ? 'Approve' : 'Reject'} destructive={decision === false}
          reasonLabel={decision ? 'Note' : 'Reason'} reasonRequired={decision === false} onConfirm={decide} />
      </PhonePage>
    );
  }

  const chips: Chip[] = [{ key: 'all', label: 'All', count: inBox.length }, ...modules.map((m) => ({ key: m, label: MODULE_LABEL[m] ?? m, count: inBox.filter((i) => i.module === m).length }))];

  return (
    <PhonePage title="Approvals" subtitle={items ? `${count('to_decide')} to decide · ${all.filter((i) => i.box === 'to_decide' && isOverdue(i)).length} overdue` : 'Loading'}>
      <Segmented<ApprovalBox> label="Inbox" value={box} onChange={(b) => { setBox(b); setMod('all'); }} options={[
        { key: 'to_decide', label: `To decide${items ? ` ${count('to_decide')}` : ''}` },
        { key: 'mine', label: 'Mine' },
        { key: 'decided', label: 'Decided' },
      ]} />
      {modules.length > 1 ? <ChipRow label="Module" chips={chips} value={mod} onChange={setMod} /> : null}
      {!items ? <SkeletonList rows={5} /> : shown.length === 0 ? (
        <EmptyState icon={<CheckCheck className="h-6 w-6" />} title={box === 'to_decide' ? 'Nothing waits for you' : 'Nothing here'}
          body={box === 'to_decide' ? 'Requests you may decide appear here.' : box === 'mine' ? 'Requests you asked for appear here.' : 'Decisions of the last 90 days appear here.'} />
      ) : (
        <ListGroup>
          {shown.map((i) => (
            <ListRow key={approvalItemKey(i)} onClick={() => openItem(i)}
              leading={<span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary">{initials(i.client_name ?? i.title)}</span>}
              title={i.title} sub={[i.client_name, MODULE_LABEL[i.module] ?? i.module, i.requested_by_name ? `${i.requested_by_name}, ${fmt(i.requested_at)}` : null].filter(Boolean).join(' · ')}
              trailing={<StatusWord i={i} />} />
          ))}
        </ListGroup>
      )}
      <p className="px-1 text-xs text-muted-foreground">Nothing is decided by e-mail link; the daily digest points here.</p>
    </PhonePage>
  );
};

export default ApprovalsPhone;

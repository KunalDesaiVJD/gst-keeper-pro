import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { APPROVAL_TABLES } from '@/lib/live/approvalTables';
import { useLiveChanges } from '@/lib/live/useLive';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { CheckCheck, Check, Download, FileText, History, Inbox, Info, Loader2, RotateCcw, Undo2, X } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { KpiStrip, MoreMenu, TableCard, type KpiItem } from '@/components/page';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TD_NUM, WS_TR, WS_FILTER_LABEL, WS_CONTROL,
  WS_TABS_LIST, WS_TAB, WS_TAB_ACTIVE,
} from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import {
  loadApprovalInbox, decideApproval, decideMany, cancelApproval, loadApprovalHistory, approvalItemKey,
  isOverdue, MODULE_LABEL, STATUS_LABEL, type ApprovalBox, type ApprovalItem, type ApprovalHistoryRow,
} from '@/lib/approvals';
import { renderReportToExcel, type ReportTable } from '@/utils/allClientsReports';
import { downloadReportPdf } from '@/lib/reportExport/pdf';
import { useDevice } from '@/lib/device';
import ApprovalsPhone from '@/pages/phone/ApprovalsPhone';

const fmtIst = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso)) : '');
const fmtAmount = (n: number | null) => (n === null ? '' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

const BOXES: { key: ApprovalBox; label: string }[] = [
  { key: 'to_decide', label: 'To decide' },
  { key: 'mine', label: 'My requests' },
  { key: 'decided', label: 'Decided' },
];

const STATUS_VARIANT: Record<string, 'success' | 'warning' | 'info' | 'destructive' | 'outline'> = {
  pending: 'warning', approved: 'success', rejected: 'destructive', failed: 'destructive', cancelled: 'outline',
};

/**
 * Approvals (maker-checker): one inbox for every request the signed-in person
 * may decide, the requests they asked for, and what was decided. Nothing is
 * decided by e-mail link; the daily digest only points here.
 */
const ApprovalsDesktop: React.FC = () => {
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [box, setBox] = useState<ApprovalBox>('to_decide');
  const [moduleF, setModuleF] = useState('all');
  const [clientF, setClientF] = useState('all');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<{ rows: ApprovalItem[]; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<{ item: ApprovalItem; rows: ApprovalHistoryRow[] } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await loadApprovalInbox());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load approvals.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // Another person's request or decision (docs/LIVE_UPDATES.md): the list alone changes; filters, ticks and an open note stay.
  useLiveChanges(APPROVAL_TABLES, { minGapMs: 5_000 }, async () => { setItems(await loadApprovalInbox()); });

  const counts = useMemo(() => {
    const c: Record<ApprovalBox, number> = { to_decide: 0, mine: 0, decided: 0 };
    for (const i of items) {
      if (i.box === 'to_decide' || (i.box === 'mine' && i.status === 'pending') || i.box === 'decided') c[i.box] += 1;
    }
    return c;
  }, [items]);

  const modules = useMemo(() => [...new Set(items.map((i) => i.module))].sort(), [items]);
  const clients = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of items) if (i.client_id) m.set(i.client_id, i.client_name ?? i.client_id);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [items]);

  const shown = useMemo(() => items
    .filter((i) => i.box === box)
    .filter((i) => moduleF === 'all' || i.module === moduleF)
    .filter((i) => clientF === 'all' || i.client_id === clientF)
    .filter((i) => !onlyOverdue || (i.box === 'to_decide' && isOverdue(i)))
    .sort((a, b) => (box === 'decided'
      ? (b.decided_at ?? '').localeCompare(a.decided_at ?? '')
      : (a.due_at ?? a.requested_at).localeCompare(b.due_at ?? b.requested_at))), [items, box, moduleF, clientF, onlyOverdue]);

  const decidable = shown.filter((i) => i.box === 'to_decide' && i.can_decide);
  const chosen = decidable.filter((i) => selected.has(approvalItemKey(i)));
  const overdue = items.filter((i) => i.box === 'to_decide' && isOverdue(i)).length;

  const toggle = (i: ApprovalItem) => setSelected((s) => {
    const n = new Set(s);
    const k = approvalItemKey(i);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  const runDecision = async () => {
    if (!decision) return;
    const trimmed = note.trim();
    if (!decision.approve && trimmed.length === 0) {
      toast.error('Give a reason for rejecting.');
      return;
    }
    setBusy(true);
    try {
      if (decision.rows.length === 1) {
        const r = await decideApproval(decision.rows[0], decision.approve, trimmed || undefined);
        if (r.status === 'failed') toast.error(`Not applied: ${r.error ?? 'the action failed'}. Nothing was changed.`);
        else toast.success(decision.approve ? 'Approved.' : 'Rejected.');
      } else {
        const out = await decideMany(decision.rows, decision.approve, trimmed || undefined);
        const bad = out.filter((o) => !o.ok);
        if (bad.length === 0) toast.success(`${out.length} ${decision.approve ? 'approved' : 'rejected'}.`);
        else toast.error(`${out.length - bad.length} done, ${bad.length} not applied: ${bad.map((b) => `${b.item.title} (${b.message ?? 'failed'})`).join('; ')}`);
      }
      setDecision(null);
      setNote('');
      setSelected(new Set());
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };

  const takeBack = async (i: ApprovalItem) => {
    if (!i.request_id) return;
    setBusy(true);
    try {
      await cancelApproval(i.request_id);
      toast.success('Request taken back.');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (i: ApprovalItem) => {
    if (!i.request_id) return;
    try {
      setHistory({ item: i, rows: await loadApprovalHistory(i.request_id) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load the history.');
    }
  };

  const table = (): ReportTable => ({
    title: `Approvals: ${BOXES.find((b) => b.key === box)?.label ?? box}`,
    subtitle: [
      `Module: ${moduleF === 'all' ? 'All' : (MODULE_LABEL[moduleF] ?? moduleF)}`,
      `Client: ${clientF === 'all' ? 'All' : (clients.find(([id]) => id === clientF)?.[1] ?? clientF)}`,
      `As at: ${fmtIst(new Date().toISOString())}`,
    ].join(' | '),
    headers: ['Item', 'Module', 'Client', 'Reason', 'Amount', 'Asked by', 'Asked on', 'Step', 'Due', 'Status', 'Decided by', 'Decided on', 'Note'],
    rows: shown.map((i) => [
      i.title, MODULE_LABEL[i.module] ?? i.module, i.client_name ?? '', i.reason ?? '', i.amount ?? '',
      i.requested_by_name ?? '', fmtIst(i.requested_at), i.step, fmtIst(i.due_at), STATUS_LABEL[i.status] ?? i.status,
      i.decided_by_name ?? '', fmtIst(i.decided_at), i.decision_note ?? (i.result && typeof i.result.error === 'string' ? i.result.error : ''),
    ]),
    fileNameBase: `Approvals_${box}`,
    columnWidths: [40, 16, 26, 36, 14, 16, 20, 6, 20, 12, 16, 20, 30],
  });

  const myWaiting = items.filter((i) => i.box === 'mine' && i.status === 'pending');
  const pickTile = (key: string | null) => {
    setSelected(new Set());
    if (key === 'overdue') { setBox('to_decide'); setOnlyOverdue(true); return; }
    setOnlyOverdue(false);
    if (key === 'to_decide' || key === 'mine' || key === 'decided') setBox(key);
  };
  const tiles: KpiItem[] = [
    { key: 'to_decide', label: 'To decide', value: counts.to_decide, hint: 'Waiting on you', tone: counts.to_decide ? 'warn' : 'neutral' },
    { key: 'overdue', label: 'Overdue', value: overdue, hint: 'Past its step time', tone: overdue ? 'error' : 'neutral' },
    { key: 'mine', label: 'My requests waiting', value: counts.mine, hint: counts.mine ? 'Waiting on others' : 'None open' },
    { key: 'decided', label: 'Decided', value: counts.decided, hint: 'Last 90 days', tone: counts.decided ? 'ok' : 'neutral' },
  ];

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Approvals"
        subtitle="Decide, follow up, look back"
        icon={<CheckCheck />}
        actions={
          <>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void load()} disabled={loading}>
              <RotateCcw className="h-3.5 w-3.5" />Refresh
            </Button>
            <MoreMenu items={[
              { key: 'excel', label: 'Export Excel', icon: <Download />, disabled: !shown.length, reason: 'Nothing in this list', onSelect: () => void renderReportToExcel(table()) },
              { key: 'pdf', label: 'Export PDF', icon: <FileText />, disabled: !shown.length, reason: 'Nothing in this list', onSelect: () => void downloadReportPdf(table()) },
            ]} />
          </>
        }
      />

      {/* v3: tiles on one row; each filters the list below. */}
      <KpiStrip items={tiles} activeKey={onlyOverdue ? 'overdue' : box} onSelect={pickTile} />

      <TableCard
        bodyClassName="px-0 pb-0"
        tabs={
          <div className={WS_TABS_LIST} role="tablist">
            {BOXES.map((b) => (
              <button key={b.key} type="button" role="tab" aria-selected={box === b.key}
                className={cn(WS_TAB, box === b.key && WS_TAB_ACTIVE)}
                onClick={() => { setBox(b.key); setOnlyOverdue(false); setSelected(new Set()); }}>
                {b.label}
                <span className="tabular-nums text-xs opacity-80">{counts[b.key]}</span>
              </button>
            ))}
          </div>
        }
        filters={
          <>
            {onlyOverdue && (
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setOnlyOverdue(false)}>
                Overdue only<X className="h-3.5 w-3.5" aria-label="Clear the overdue filter" />
              </Button>
            )}
            <label className="flex items-center gap-1.5">
              <span className={WS_FILTER_LABEL}>Module</span>
              <Select value={moduleF} onValueChange={setModuleF}>
                <SelectTrigger className={cn(WS_CONTROL, 'w-40')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All modules</SelectItem>
                  {modules.map((m) => <SelectItem key={m} value={m}>{MODULE_LABEL[m] ?? m}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className={WS_FILTER_LABEL}>Client</span>
              <Select value={clientF} onValueChange={setClientF}>
                <SelectTrigger className={cn(WS_CONTROL, 'w-52')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All clients</SelectItem>
                  {clients.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <span
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground"
              title="Approving runs the action at once under your name, through the same checks as its own screen; if it fails, nothing is changed and the request is marked failed."
              aria-label="How approvals run"
              role="img"
            >
              <Info className="h-4 w-4" />
            </span>
          </>
        }
        banner={box === 'to_decide' && chosen.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2">
            <b className="text-sm font-semibold">{chosen.length} selected</b>
            <span className="text-xs text-muted-foreground">Each approval runs under your name, through the same checks as its own screen</span>
            <span className="flex-1" />
            <Button size="sm" variant="outline" className={WS_BTN} disabled={busy}
              onClick={() => { setNote(''); setDecision({ rows: chosen, approve: false }); }}>
              <X className="h-3.5 w-3.5" />Reject selected
            </Button>
            <Button size="sm" className={WS_BTN} disabled={busy}
              onClick={() => { setNote(''); setDecision({ rows: chosen, approve: true }); }}>
              <Check className="h-3.5 w-3.5" />Approve selected
            </Button>
          </div>
        ) : undefined}
        footer="A request waits at each step for the time set for it, then goes to the next approver. Nobody decides their own request."
      >
        <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
          <table className={cn(WS_TABLE, 'min-w-[960px]')}>
            <thead>
              <tr>
                {box === 'to_decide' && (
                  <th className={cn(WS_TH, 'w-8')}>
                    <Checkbox
                      aria-label="Choose all"
                      checked={decidable.length > 0 && chosen.length === decidable.length}
                      onCheckedChange={(v) => setSelected(v ? new Set(decidable.map(approvalItemKey)) : new Set())}
                    />
                  </th>
                )}
                <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Item</th>
                <th className={WS_TH}>Client</th>
                <th className={WS_TH}>Reason</th>
                <th className={cn(WS_TH, 'text-right')}>Amount</th>
                <th className={WS_TH}>Asked</th>
                <th className={WS_TH}>{box === 'decided' ? 'Decided' : 'Due'}</th>
                <th className={WS_TH}>Status</th>
                <th className={cn(WS_TH, 'text-right')}>{box === 'to_decide' ? 'Decide' : ''}</th>
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0 && (
                <tr><td className={WS_TD} colSpan={9}><span className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</span></td></tr>
              )}
              {!loading && shown.length === 0 && (
                <tr><td className={WS_TD} colSpan={9}><span className="text-muted-foreground">Nothing here.</span></td></tr>
              )}
              {shown.map((i) => {
                const k = approvalItemKey(i);
                const late = isOverdue(i);
                const picked = selected.has(k);
                return (
                  <tr key={`${i.box}:${k}`} className={cn(WS_TR, picked && 'bg-primary/5')}>
                    {box === 'to_decide' && (
                      <td className={WS_TD}>
                        <Checkbox aria-label="Choose" disabled={!i.can_decide} checked={picked} onCheckedChange={() => toggle(i)} />
                      </td>
                    )}
                    <td className={cn(WS_TD, 'sticky left-0 z-10', picked ? 'bg-muted' : 'bg-card')}>
                      <div className="font-medium">
                        {i.link ? <Link to={i.link} className="hover:underline">{i.title}</Link> : i.title}
                      </div>
                      <div className="text-xs text-muted-foreground">{MODULE_LABEL[i.module] ?? i.module} · {i.action_label}{i.step > 1 ? ` · step ${i.step}` : ''}</div>
                    </td>
                    <td className={cn(WS_TD, 'font-medium')}>{i.client_name ?? ''}</td>
                    <td className={cn(WS_TD, 'max-w-[22rem]')}>
                      <div className="line-clamp-3 text-sm">{i.reason}</div>
                      {i.blocked_reason && <div className="text-xs text-muted-foreground">{i.blocked_reason}</div>}
                    </td>
                    <td className={WS_TD_NUM}>{fmtAmount(i.amount)}</td>
                    <td className={WS_TD}>
                      <div className="whitespace-nowrap text-sm">{i.requested_by_name ?? ''}</div>
                      <div className="whitespace-nowrap text-xs text-muted-foreground">{fmtIst(i.requested_at)}</div>
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap text-sm')}>
                      {box === 'decided'
                        ? <><div>{i.decided_by_name ?? ''}</div><div className="text-xs text-muted-foreground">{fmtIst(i.decided_at)}</div></>
                        : late
                          ? <><Badge variant="destructive">Overdue</Badge><div className="mt-0.5 text-xs text-muted-foreground">{fmtIst(i.due_at)}</div></>
                          : <span>{fmtIst(i.due_at)}</span>}
                    </td>
                    <td className={WS_TD}>
                      <Badge variant={STATUS_VARIANT[i.status] ?? 'outline'}>{STATUS_LABEL[i.status] ?? i.status}</Badge>
                      {i.status === 'failed' && i.result && typeof i.result.error === 'string' && (
                        <div className="mt-0.5 max-w-[16rem] text-xs text-muted-foreground">{i.result.error}</div>
                      )}
                      {i.status !== 'failed' && i.decision_note && <div className="mt-0.5 max-w-[16rem] text-xs text-muted-foreground">{i.decision_note}</div>}
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap')}>
                      <div className="flex justify-end gap-1">
                        {i.box === 'to_decide' && (
                          <>
                            <Button size="sm" variant="outline" className={WS_BTN} disabled={!i.can_decide || busy}
                              onClick={() => { setNote(''); setDecision({ rows: [i], approve: false }); }}>
                              <X className="h-3.5 w-3.5" />Reject
                            </Button>
                            <Button size="sm" variant="outline" className={cn(WS_BTN, 'border-success/50 text-success-strong hover:text-success-strong')} disabled={!i.can_decide || busy}
                              onClick={() => { setNote(''); setDecision({ rows: [i], approve: true }); }}>
                              <Check className="h-3.5 w-3.5" />Approve
                            </Button>
                          </>
                        )}
                        {i.box === 'mine' && i.status === 'pending' && i.request_id && (
                          <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={() => void takeBack(i)}>
                            <Undo2 className="h-3.5 w-3.5" />Take back
                          </Button>
                        )}
                        {i.request_id && (
                          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => void openHistory(i)} title="History" aria-label={`History of ${i.title}`}>
                            <History className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </TableCard>

      {/* v3: your own requests still waiting, under the list (the My requests tab has them all). */}
      {box !== 'mine' && (
        <TableCard
          title="My requests"
          count={myWaiting.length}
          description="Your own requests still waiting"
          actions={<Button variant="link" size="sm" className="h-8 px-1" onClick={() => pickTile('mine')}>Open tab</Button>}
        >
          {myWaiting.length === 0 ? (
            <TableEmptyState
              icon={<Inbox className="h-5 w-5" />}
              title="Nothing waiting on others"
              description="Requests you send from a screen appear here until they are decided."
            />
          ) : (
            <ul className="divide-y rounded-md border text-sm">
              {myWaiting.slice(0, 5).map((i) => (
                <li key={approvalItemKey(i)} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{i.link ? <Link to={i.link} className="hover:underline">{i.title}</Link> : i.title}</span>
                    <span className="block text-xs text-muted-foreground">{[MODULE_LABEL[i.module] ?? i.module, i.client_name].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">Asked {fmtIst(i.requested_at)}</span>
                  {isOverdue(i) ? <Badge variant="destructive">Overdue</Badge> : <Badge variant="warning">{STATUS_LABEL[i.status] ?? i.status}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </TableCard>
      )}

      <Dialog open={!!decision} onOpenChange={(v) => { if (!v && !busy) setDecision(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {decision?.approve ? 'Approve' : 'Reject'}{decision && decision.rows.length > 1 ? ` ${decision.rows.length} requests` : ''}
            </DialogTitle>
            <DialogDescription>
              {decision?.rows.length === 1 ? decision.rows[0].title : 'One note for all chosen requests; each is decided on its own.'}
            </DialogDescription>
          </DialogHeader>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3}
            placeholder={decision?.approve ? 'Note (optional)' : 'Reason for rejecting (required)'} />
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setDecision(null)}>Cancel</Button>
            <Button size="sm" variant={decision?.approve ? 'default' : 'destructive'}
              disabled={busy || (!decision?.approve && note.trim().length === 0)} onClick={() => void runDecision()}>
              {busy ? 'Saving…' : decision?.approve ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!history} onOpenChange={(v) => { if (!v) setHistory(null); }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>History</DialogTitle>
            <DialogDescription>{history?.item.title}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-1.5 text-sm">
            {history?.rows.map((h, n) => (
              <li key={n} className="rounded-md border px-2 py-1.5">
                <div className="flex justify-between gap-2">
                  <span className="font-medium capitalize">{h.event}{h.step ? ` (step ${h.step})` : ''}</span>
                  <span className="text-xs text-muted-foreground">{fmtIst(h.at)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{h.by_name ?? 'Scheduled job'}{h.note ? `: ${h.note}` : ''}</div>
                {h.detail && typeof h.detail.error === 'string' && <div className="text-xs text-destructive-strong">{h.detail.error}</div>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
};

/** The phone shows its own view (Phase 1, src/pages/phone/ApprovalsPhone.tsx). */
const ApprovalsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <ApprovalsPhone /> : <ApprovalsDesktop />;
};

export default ApprovalsPage;

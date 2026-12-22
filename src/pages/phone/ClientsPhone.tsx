// Clients on the phone (Phase 1, board PCoClients): search first, chips with
// counts, one status word per row; a client opens its 360 (?client=<id>):
// who to call, this period's returns as words, open notices, the modules the
// client uses one tap away, and the client's actions on a sheet, each shown
// only with its duty (Edit, Reset app password, Delete last and red). Reads
// name the columns (never select('*') on clients); delete is the desktop's
// own write and message.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CalendarCheck2, FileText, History, Mail, MessageCircle, MoreHorizontal, Phone, Plus, Scale, Search, UserCog,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { supabase } from '@/integrations/supabase/client';
import { describeClientDeleteError } from '@/lib/clientDeleteError';
import { filtersToSearch, type HistoryFilters } from '@/lib/changeHistory';
import { useConfirm } from '@/components/ui/confirm-dialog';
import ResetClientPasswordDialog, { type ResetClientTarget } from '@/components/clients/ResetClientPasswordDialog';
import {
  ActionBar, ActionSheet, ChipRow, DecisionSheet, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, SkeletonList, type Chip, type SheetItem,
} from '@/components/phone';
import { decideClientApproval } from '@/lib/authSession';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { cn } from '@/lib/utils';

export interface PhoneClientRow {
  id: string;
  name: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
  registration_type: string;
  selected_returns: string[] | null;
  returns_filing: boolean;
  annual_return_assigned: boolean;
  notices_handled: boolean;
  approval_status: string;
  approval_note: string | null;
}

type Filter = 'all' | 'returns' | 'annual' | 'notices' | 'pending';

const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';

const Avatar: React.FC<{ name: string }> = ({ name }) => (
  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary">{initials(name)}</span>
);

const Word: React.FC<{ tone: 'ok' | 'warn' | 'bad' | 'ne'; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={cn('whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-semibold',
    tone === 'ok' ? 'bg-success/10 text-success-strong' : tone === 'bad' ? 'bg-destructive/10 text-destructive'
      : tone === 'warn' ? 'bg-warning/15 text-foreground' : 'bg-muted text-foreground/70')}>{children}</span>
);

const approvalWord = (c: PhoneClientRow) =>
  c.approval_status === 'pending' ? <Word tone="warn">To approve</Word>
    : c.approval_status === 'rejected' ? <Word tone="bad">Rejected</Word>
      : <Word tone="ne">{c.registration_type}</Word>;

/** Digits for tel: and WhatsApp (an Indian 10-digit mobile gets 91). */
const phoneDigits = (m: string) => m.replace(/\D/g, '');
const waNumber = (m: string) => { const d = phoneDigits(m); return d.length === 10 ? `91${d}` : d; };

const ClientsPhone: React.FC<{ clients: PhoneClientRow[]; loading: boolean; reload: () => void }> = ({ clients, loading, reload }) => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { canAddClients } = useAuth();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const openId = params.get('client');
  const open = openId ? clients.find((c) => c.id === openId) ?? null : null;

  const counts = useMemo(() => ({
    returns: clients.filter((c) => c.returns_filing).length,
    annual: clients.filter((c) => c.annual_return_assigned).length,
    notices: clients.filter((c) => c.notices_handled).length,
    pending: clients.filter((c) => c.approval_status === 'pending').length,
  }), [clients]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return clients.filter((c) => (!n || c.name.toLowerCase().includes(n) || c.gstin.toLowerCase().includes(n))
      && (filter === 'all' || (filter === 'returns' && c.returns_filing) || (filter === 'annual' && c.annual_return_assigned)
        || (filter === 'notices' && c.notices_handled) || (filter === 'pending' && c.approval_status === 'pending')));
  }, [clients, q, filter]);

  if (openId) {
    if (loading && !open) return <PhonePage title="Client" back="/clients"><SkeletonList rows={4} /></PhonePage>;
    if (!open) return <PhonePage title="Client" back="/clients"><EmptyState title="Client not found" body="It may have been deleted, or it is not one of the clients you can see." /></PhonePage>;
    return <Client360 c={open} onGone={() => { setParams({}, { replace: true }); reload(); }} onChanged={reload} />;
  }

  const chips: Chip<Filter>[] = [
    { key: 'all', label: 'All', count: clients.length },
    { key: 'returns', label: 'Returns', count: counts.returns },
    { key: 'annual', label: '9/9C', count: counts.annual },
    { key: 'notices', label: 'Notices', count: counts.notices },
    ...(counts.pending ? [{ key: 'pending' as Filter, label: 'To approve', count: counts.pending }] : []),
  ];

  return (
    <PhonePage title="Clients" subtitle={loading ? 'Loading' : `${clients.length} client${clients.length === 1 ? '' : 's'}`}
      action={canAddClients() ? (
        <button type="button" onClick={() => navigate('/add-client')} aria-label="Add client"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Plus className="h-5 w-5" aria-hidden />
        </button>
      ) : undefined}>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
        <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or GSTIN" aria-label="Search clients" type="search"
          className="min-w-0 flex-1 bg-transparent text-base outline-none" />
      </label>
      <ChipRow<Filter> label="Show" chips={chips} value={filter} onChange={setFilter} />
      {loading && !clients.length ? <SkeletonList rows={7} /> : shown.length === 0 ? (
        <EmptyState title={clients.length ? 'No client matches' : 'No clients yet'} body={clients.length ? 'Try another name or GSTIN.' : undefined} />
      ) : (
        <ListGroup>
          {shown.map((c) => (
            <ListRow key={c.id} onClick={() => setParams({ client: c.id })} leading={<Avatar name={c.name} />}
              title={c.name} sub={<span className="font-mono text-[12px]">{c.gstin}</span>} trailing={approvalWord(c)} />
          ))}
        </ListGroup>
      )}
    </PhonePage>
  );
};

/** One client: contact, this period, notices, modules and actions. */
const Client360: React.FC<{ c: PhoneClientRow; onGone: () => void; onChanged: () => void }> = ({ c, onGone, onChanged }) => {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { canAddEditClients, canDeleteClients, canResetClientPasswords, can, canOpenPath } = useAuth();
  const { setSelectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const [filing, setFiling] = useState<{ return_type: string; status: string }[] | null>(null);
  const [openNotices, setOpenNotices] = useState<number | null>(null);
  const [sheet, setSheet] = useState(false);
  const [reset, setReset] = useState<ResetClientTarget | null>(null);
  // A client waiting for approval: Approve / Reject here, for whoever holds the
  // duty "Approve new clients" (Roles & Responsibilities), as on the desktop's
  // Clients page; the database (client_approval_decide) checks the duty again.
  const [approving, setApproving] = useState<boolean | null>(null);
  const mayApprove = c.approval_status === 'pending' && can('approve_clients');
  const decideApproval = async (reason: string) => {
    if (approving === null) return;
    try {
      await decideClientApproval(c.id, approving ? 'approved' : 'rejected', reason || undefined);
      toast.success(approving ? `${c.name} approved.` : `${c.name} rejected.`);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not record the decision.');
      throw e;
    }
  };

  const shown = useRef('');
  shown.current = `${c.id}|${selectedMonth}`;
  const load = useCallback(async (quiet = false) => {
    const key = `${c.id}|${selectedMonth}`;
    const [f, n] = await Promise.all([
      supabase.from('filing_status').select('return_type, status').eq('client_id', c.id).eq('period_month', selectedMonth),
      c.notices_handled
        ? supabase.from('notice_facts').select('id', { count: 'exact', head: true }).eq('client_id', c.id).eq('is_open', true)
        : Promise.resolve({ count: null, error: null }),
    ]);
    if (quiet && (f.error || n.error)) throw f.error || n.error;
    if (shown.current !== key) return;
    setFiling(('data' in f ? f.data : null) ?? []);
    setOpenNotices(n.count ?? null);
  }, [c.id, c.notices_handled, selectedMonth]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['filing_status', 'gst_notices'], { clientId: c.id, period: selectedMonth, minGapMs: 5_000 }, () => load(true));

  const go = (path: string) => { setSelectedClientId(c.id); navigate(path); };

  const del = async () => {
    if (!(await confirm({ title: 'Delete client?', description: `This permanently deletes "${c.name}" and all of its data.`, destructive: true, confirmText: 'Delete' }))) return;
    const { error } = await supabase.from('clients').delete().eq('id', c.id);
    if (error) toast.error('Failed to delete client: ' + describeClientDeleteError(error));
    else { toast.success('Client deleted successfully'); onGone(); }
  };

  const actions: SheetItem[] = [
    ...(canAddEditClients() ? [{ key: 'edit', label: 'Edit client', icon: <UserCog className="h-5 w-5" />, onSelect: () => navigate(`/edit-client/${c.id}`) }] : []),
    ...(canResetClientPasswords() ? [{ key: 'reset', label: 'Reset app password', hint: 'E-mails a reset link, or set one; logged', onSelect: () => setReset({ id: c.id, name: c.name, gstin: c.gstin, email: c.email }) }] : []),
    canDeleteClients()
      ? { key: 'delete', label: 'Delete client', destructive: true, onSelect: () => void del() }
      : { key: 'delete', label: 'Delete client', hint: 'Needs the duty: Delete clients', disabled: true, destructive: true, onSelect: () => undefined },
  ];

  const returns = c.selected_returns ?? [];
  const statusOf = (rt: string) => filing?.find((f) => f.return_type === rt)?.status ?? null;
  const history = '/change-history?' + filtersToSearch({ clientId: c.id } as unknown as HistoryFilters).toString();
  const iconBox = (node: React.ReactNode) => <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-primary/10 text-primary [&>svg]:h-[18px] [&>svg]:w-[18px]">{node}</span>;

  return (
    <PhonePage title={c.name} back="/clients"
      action={(
        <button type="button" onClick={() => setSheet(true)} aria-label="Client actions" className="flex h-11 w-11 items-center justify-center rounded-full text-primary">
          <MoreHorizontal className="h-6 w-6" aria-hidden />
        </button>
      )}
      actionBar={mayApprove
        ? <ActionBar primary={{ label: 'Approve client', onClick: () => setApproving(true) }} secondary={{ label: 'Reject', onClick: () => setApproving(false) }} />
        : canAddEditClients() ? <ActionBar primary={{ label: 'Edit client', onClick: () => navigate(`/edit-client/${c.id}`) }} /> : undefined}>
      <section className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
        <div className="flex items-center gap-3">
          <Avatar name={c.name} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[17px] font-semibold">{c.name}</h2>
            <p className="font-mono text-[13px] text-muted-foreground">{c.gstin}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {c.approval_status === 'pending' ? <Word tone="warn">Waiting for approval</Word> : c.approval_status === 'rejected' ? <Word tone="bad">Rejected</Word> : <Word tone="ok">Approved</Word>}
          <Word tone="ne">{c.registration_type}</Word>
          {c.returns_filing ? <Word tone="ne">Returns</Word> : null}
          {c.annual_return_assigned ? <Word tone="ne">9/9C</Word> : null}
          {c.notices_handled ? <Word tone="ne">Notices</Word> : null}
        </div>
        {c.approval_status !== 'approved' && c.approval_note ? <p className="text-[13px] text-muted-foreground">{c.approval_note}</p> : null}
        <div className="mt-1 grid grid-cols-3 gap-2">
          {[
            { key: 'call', label: 'Call', icon: <Phone className="h-5 w-5" />, href: c.mobile ? `tel:${phoneDigits(c.mobile)}` : null },
            { key: 'wa', label: 'WhatsApp', icon: <MessageCircle className="h-5 w-5" />, href: c.mobile ? `https://wa.me/${waNumber(c.mobile)}` : null },
            { key: 'mail', label: 'E-mail', icon: <Mail className="h-5 w-5" />, href: c.email ? `mailto:${c.email}` : null },
          ].map((b) => b.href ? (
            <a key={b.key} href={b.href} target={b.key === 'wa' ? '_blank' : undefined} rel="noreferrer"
              className="flex h-14 flex-col items-center justify-center gap-0.5 rounded-xl bg-primary/10 text-[12px] font-semibold text-primary">{b.icon}{b.label}</a>
          ) : (
            <span key={b.key} aria-disabled className="flex h-14 flex-col items-center justify-center gap-0.5 rounded-xl bg-muted text-[12px] font-semibold text-muted-foreground">{b.icon}{b.label}</span>
          ))}
        </div>
        {(c.mobile || c.email) ? <p className="truncate text-xs text-muted-foreground">{[c.mobile, c.email].filter(Boolean).join(' · ')}</p> : null}
      </section>

      {c.returns_filing ? (
        <ListGroup label={`This period · ${periodLabel(selectedMonth)}`}>
          {!filing ? <SkeletonList rows={2} className="rounded-none border-0" /> : returns.length === 0 ? (
            <ListRow title="No returns ticked" chevron={false} />
          ) : returns.map((rt) => {
            const st = statusOf(rt);
            return (
              <ListRow key={rt} title={rt} sub={st ?? 'No filing row for this period'} onClick={() => go('/filing-status')}
                trailing={st === 'Filed' ? <Word tone="ok">Filed</Word> : st ? <Word tone="warn">Not filed</Word> : <Word tone="ne">None</Word>} />
            );
          })}
        </ListGroup>
      ) : null}

      <ListGroup label="Modules">
        {c.returns_filing && canOpenPath('/2b-and-rcm') ? (
          <ListRow onClick={() => go('/2b-and-rcm')} leading={iconBox(<CalendarCheck2 />)} title="Monthly GST" sub="2B reco, ITC, GSTR-1, GSTR-3B" />
        ) : null}
        {c.annual_return_assigned && canOpenPath('/annual-return') ? (
          <ListRow onClick={() => go(`/annual-return?client=${c.id}`)} leading={iconBox(<FileText />)} title="Annual return" sub="GSTR-9 / 9C workings" />
        ) : null}
        {c.notices_handled && canOpenPath('/notices-company') ? (
          <ListRow onClick={() => go(`/notices-company/${c.id}`)} leading={iconBox(<Scale />)} title="Notices"
            sub={openNotices === null ? 'Cases and notices' : `${openNotices} open notice${openNotices === 1 ? '' : 's'}`} />
        ) : null}
        {can('view_change_history') ? (
          <ListRow onClick={() => navigate(history)} leading={iconBox(<History />)} title="Change history" sub="Every change to this client" />
        ) : null}
      </ListGroup>

      <KeyValueCard rows={[
        { label: 'Registration', value: c.registration_type },
        { label: 'Returns', value: returns.length ? returns.join(', ') : 'None' },
      ]} />

      <DecisionSheet open={approving !== null} onOpenChange={(o) => { if (!o) setApproving(null); }}
        title={approving ? 'Approve this client?' : 'Reject this client?'}
        summary={<>{c.name}<br /><span className="font-mono text-[13px] text-muted-foreground">{c.gstin}</span></>}
        confirmLabel={approving ? 'Approve' : 'Reject'} destructive={approving === false}
        reasonLabel={approving ? 'Note' : 'Reason'} reasonRequired={approving === false} onConfirm={decideApproval} />
      <ActionSheet open={sheet} onOpenChange={setSheet} title={c.name} description={c.gstin} groups={[{ key: 'client', items: actions }]} />
      <ResetClientPasswordDialog client={reset} onOpenChange={(o) => { if (!o) setReset(null); }} />
    </PhonePage>
  );
};

export default ClientsPhone;

// Litigation matters on the phone (board PNbLitigation): the list by its next
// clock, one matter (where it stands, the next step, its money, hearings,
// payments, papers and activity) with the phone jobs (assign, stage, note,
// fix a hearing, record a hearing's outcome, record a payment, reply filed,
// order, close or reopen) through the same lib functions and dialogs the
// desktop page uses (litigationData, MatterDialogs, HearingDialogs,
// MatterPayments), and the MIS as cards with the same PDF export.
import React, { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, MoreHorizontal } from 'lucide-react';
import {
  ActionBar, ActionSheet, ChipRow, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, type SheetGroup, type SheetItem,
} from '@/components/phone';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { useAuth } from '@/contexts/AuthContext';
import { useStaffList } from '@/hooks/useStaffList';
import {
  addMatterNote, assignMatter, changeMatterStage, filterMatters, forumLabel, isoToIst, lifecycleLabel, loadMatterList, loadMatterWorkspace,
  matterCloseText, MatterNotFound, matterSearch, outcomeDef, parseMatterParams, paymentKind, paymentTotal, sortMatters, toStageKey,
  type MatterHearing, type MatterListParams,
} from '@/lib/litigationData';
import { clockWhen } from '@/components/litigation/matters/ClockCell';
import { HearingDialog, OutcomeDialog } from '@/components/litigation/matters/HearingDialogs';
import { RecordPaymentDialog } from '@/components/litigation/matters/MatterPayments';
import { CloseMatterDialog, RecordOrderDialog, RecordReplyDialog, ReopenDialog } from '@/components/litigation/matters/MatterDialogs';
import { describeMatterEvent } from '@/components/litigation/matters/matterEventText';
import { buildMisData, buildReport, loadMisExtras, readFilters } from '@/components/litigation/mis/misData';
import { exportMisPdf } from '@/components/litigation/mis/misExport';
import { stageLabel, type StageKey } from '@/lib/noticeStages';
import { documentUrl } from '@/lib/noticeWorkspace';
import { docHref } from '@/lib/docLinks';
import { fmtDate, fmtDateTime, fmtFy, fmtInr, fmtInrShort, plural } from '@/lib/noticeFormat';
import { AssignSheet, HeadIcon, NoticesPhoneNav, PhoneError, SearchField, StageSheet, StageTag, Tag, TextSheet } from './parts';

const clockTone = (days: number): 'destructive' | 'warning' | 'secondary' => (days < 0 ? 'destructive' : days <= 7 ? 'warning' : 'secondary');
const clockWord = (days: number) => (days < 0 ? `${-days}d late` : days === 0 ? 'Today' : `in ${days}d`);

// ── The list ───────────────────────────────────────────────────────────────
export const MattersPhone: React.FC = () => {
  const { user } = useAuth();
  const { staff } = useStaffList();
  const [sp, setSp] = useSearchParams();
  const params = useMemo(() => parseMatterParams(sp), [sp]);
  const [q, setQ] = useState(params.q ?? '');
  const [limit, setLimit] = useState(50);
  const list = useQuery({ queryKey: ['matter-list'], queryFn: loadMatterList });
  const meId = user?.id ?? null;
  const ownerName = (id: string | null) => (id ? staff.find((s) => s.userId === id)?.name ?? 'Staff' : null);
  const all = useMemo(() => list.data ?? [], [list.data]);
  const rows = useMemo(() => sortMatters(filterMatters(all, { ...params, q: q.trim() || undefined }, meId), params, (id) => ownerName(id) ?? ''), [all, params, q, meId, staff]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (patch: Partial<MatterListParams>) => setSp(new URLSearchParams(matterSearch({ ...params, ...patch, page: 1 }).slice(1)), { replace: true });
  const chip = params.clock ?? (params.owner === meId && meId ? 'mine' : params.status);
  const setChip = (k: string) => {
    if (k === 'overdue' || k === 'hearing7' || k === 'appeal30') update({ clock: k, owner: undefined, status: 'open' });
    else if (k === 'mine') update({ owner: meId ?? undefined, clock: undefined, status: 'open' });
    else update({ status: k as MatterListParams['status'], clock: undefined, owner: undefined });
  };
  const open = all.filter((r) => r.open);
  const exposure = open.reduce((s, r) => s + r.money.exposure, 0);

  return (
    <PhonePage title="Matters">
      <NoticesPhoneNav />
      <SearchField value={q} onChange={setQ} placeholder="Matter, client, reference" />
      <ChipRow label="Show" value={chip} onChange={setChip} chips={[
        { key: 'open', label: 'Open', count: open.length }, { key: 'mine', label: 'Mine' }, { key: 'overdue', label: 'Overdue' },
        { key: 'hearing7', label: 'Hearing in 7d' }, { key: 'appeal30', label: 'Appeal in 30d' }, { key: 'closed', label: 'Closed' }, { key: 'all', label: 'All' },
      ]} />
      {list.isLoadingError ? <PhoneError what="the matters" error={list.error} onRetry={() => list.refetch()} /> : null}
      {list.isLoading ? <SkeletonList rows={6} /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Open matters" value={open.length} />
            <KpiTile label="Outstanding" value={fmtInrShort(exposure)} />
          </div>
          {rows.length === 0 ? <EmptyState title="No matter here" body="Nothing matches this filter." /> : (
            <ListGroup label={plural(rows.length, 'matter')}>
              {rows.slice(0, limit).map((r) => (
                <ListRow key={r.id} to={`/litigation/${r.id}`} title={r.client_name}
                  sub={<>{r.matter_no}{r.title ? ` · ${r.title}` : ''}<span className="block">{forumLabel(r)} · {stageLabel(toStageKey(r.stage))}{r.money.exposure ? ` · ${fmtInr(r.money.exposure)}` : ''}</span>
                    {r.open && r.next ? <span className="block truncate">{r.next.label} {clockWhen(r.next)}</span> : null}</>}
                  trailing={r.open ? (r.next ? <Tag tone={clockTone(r.next.days)}>{clockWord(r.next.days)}</Tag> : null) : <Tag>Closed</Tag>} />
              ))}
            </ListGroup>
          )}
          {rows.length > limit ? <button type="button" className="h-11 rounded-xl border border-border bg-card text-[15px] font-semibold text-primary" onClick={() => setLimit((n) => n + 50)}>Show more</button> : null}
          <p className="px-1 text-[13px] text-muted-foreground">A new matter is opened on the desktop.</p>
        </>
      )}
    </PhonePage>
  );
};

// ── One matter ─────────────────────────────────────────────────────────────
type MTab = 'facts' | 'hearings' | 'payments' | 'papers' | 'activity';
type Dlg = 'assign' | 'stage' | 'note' | 'hearing' | 'outcome' | 'payment' | 'reply' | 'order' | 'close' | 'decide' | 'reopen' | null;

export const MatterPhone: React.FC = () => {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { user, canEditNoticeStatus } = useAuth();
  const { staff } = useStaffList();
  const [tab, setTab] = useState<MTab>('facts');
  const [dlg, setDlg] = useState<Dlg>(null);
  const [more, setMore] = useState(false);
  const [hearing, setHearing] = useState<MatterHearing | null>(null);
  const q = useQuery({ queryKey: ['matter-workspace', id], queryFn: () => loadMatterWorkspace(id), enabled: !!id, retry: (n, e) => !(e instanceof MatterNotFound) && n < 2 });
  const ws = q.data;
  useNoticesLive(ws?.matter.client_id);
  const reload = () => {
    qc.invalidateQueries({ queryKey: ['matter-workspace', id] });
    qc.invalidateQueries({ queryKey: ['matter-list'] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-hearings'] });
  };
  if (q.isLoading) return <PhonePage title="Matter" back="/litigation"><SkeletonList rows={6} /></PhonePage>;
  if (q.isLoadingError || !ws) {
    return <PhonePage title="Matter" back="/litigation"><PhoneError what="the matter" error={q.error} onRetry={q.error instanceof MatterNotFound ? undefined : () => q.refetch()} /></PhonePage>;
  }
  const m = ws.matter;
  const money = ws.money;
  const stage = toStageKey(m.stage);
  const closed = stage === 'closed';
  const canEdit = canEditNoticeStatus();
  const edit = canEdit && !closed;
  const nameOf = (uid: string | null) => (uid ? staff.find((s) => s.userId === uid)?.name ?? (uid === user?.id ? user?.firstName ?? 'Me' : 'Staff') : null);
  const owner = nameOf(m.owner_user_id);
  const nowMs = Date.now();
  const upcoming = ws.hearings.filter((h) => !h.outcome && new Date(h.scheduled_at).getTime() >= nowMs - 6 * 3600_000).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0] ?? null;
  const awaiting = ws.hearings.filter((h) => !h.outcome && new Date(h.scheduled_at).getTime() < nowMs).sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))[0] ?? null;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); reload(); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  };
  const changeStage = async (to: StageKey, reason?: string) => {
    if (!user) return;
    if (to === 'filed') { setDlg('reply'); return; }
    if (to === 'order') { setDlg('order'); return; }
    if (to === 'hearing' && !upcoming) { setHearing(null); setDlg('hearing'); return; }
    await run(() => changeMatterStage(m, to, user, { reason: reason ?? null }), to === 'closed' ? 'Matter closed' : `Moved to ${stageLabel(to)}`);
  };
  const clock = ws.clocks[0] ?? null;

  // The one next step, as the desktop chooses it.
  const primary = ((): { label: string; onClick: () => void } | null => {
    if (!canEdit) return null;
    if (closed) return { label: 'Reopen', onClick: () => setDlg('reopen') };
    if (awaiting) return { label: 'Record the hearing', onClick: () => { setHearing(awaiting); setDlg('outcome'); } };
    if (!m.owner_user_id) return { label: 'Assign owner', onClick: () => setDlg('assign') };
    if (stage === 'order') return { label: 'Decide on the order', onClick: () => setDlg('decide') };
    if (stage === 'filed' && !upcoming) return { label: 'Fix a hearing', onClick: () => { setHearing(null); setDlg('hearing'); } };
    if (stage === 'hearing' && !upcoming) return { label: 'Record order', onClick: () => setDlg('order') };
    if (['new', 'triaged', 'drafting', 'partner_review'].includes(stage)) return { label: 'Record reply filed', onClick: () => setDlg('reply') };
    return { label: 'Add a note', onClick: () => setDlg('note') };
  })();

  const item = (key: string, label: string, onSelect: () => void, extra: Partial<SheetItem> = {}): SheetItem => ({ key, label, onSelect, ...extra });
  const groups: SheetGroup[] = [
    { key: 'work', items: [
      ...(edit ? [item('assign', owner ? `Owner: ${owner}` : 'Assign owner', () => setDlg('assign')), item('stage', 'Change stage', () => setDlg('stage'))] : []),
      ...(canEdit ? [item('note', 'Add a note', () => setDlg('note'))] : []),
      ...(edit ? [
        item('hearing', 'Fix a hearing', () => { setHearing(null); setDlg('hearing'); }),
        ...(awaiting || upcoming ? [item('outcome', 'Record hearing outcome', () => { setHearing(awaiting ?? upcoming); setDlg('outcome'); })] : []),
        item('payment', 'Record payment', () => setDlg('payment')),
        item('reply', 'Record reply filed', () => setDlg('reply')),
        item('order', 'Record order', () => setDlg('order')),
      ] : []),
    ] },
    { key: 'go', items: [item('client', 'Client\u2019s notices', () => navigate(`/notices-company/${m.client_id}`))] },
    ...(canEdit ? [{ key: 'end', items: [closed ? item('reopen', 'Reopen', () => setDlg('reopen')) : item('close', 'Close the matter', () => setDlg('close'), { destructive: true })] }] : []),
  ];
  const events = [...ws.events].sort((a, b) => b.created_at.localeCompare(a.created_at));

  return (
    <PhonePage title="Matter" back="/litigation"
      action={<HeadIcon label="More actions" onClick={() => setMore(true)}><MoreHorizontal className="h-5 w-5" /></HeadIcon>}
      actionBar={primary ? <ActionBar primary={primary} secondary={primary.label !== 'Add a note' && canEdit ? { label: 'Note', onClick: () => setDlg('note') } : undefined} /> : undefined}>
      <header className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">{ws.client?.name ?? 'Client'} · {m.matter_no}</p>
        <h2 className="font-heading text-[22px] font-semibold leading-7">{m.title || lifecycleLabel(m.lifecycle)}</h2>
        <div className="flex flex-wrap gap-1.5">
          <StageTag stage={stage} />
          <Tag>{forumLabel(m)}</Tag>
          {m.priority ? <Tag tone={m.priority === 'High' ? 'destructive' : 'secondary'}>{m.priority}</Tag> : null}
          {clock && !closed ? <Tag tone={clockTone(clock.days)}>{clock.label} {clockWord(clock.days)}</Tag> : null}
        </div>
        {closed && m.closed_reason ? <p className="text-[13px] text-muted-foreground">Closed: {matterCloseText(m.closed_reason)}</p> : null}
      </header>
      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label="Demand" value={money.recorded ? fmtInrShort(money.demand) : '—'} sub={money.recorded ? undefined : 'not entered'} />
        <KpiTile label="Outstanding" value={fmtInrShort(money.outstanding)} sub={money.preDeposit ? `${fmtInrShort(money.preDeposit)} pre-deposit` : undefined} />
      </div>
      <Segmented<MTab> label="Matter view" value={tab} onChange={setTab} options={[
        { key: 'facts', label: 'Facts' }, { key: 'hearings', label: 'Hearings' }, { key: 'payments', label: 'Paid' }, { key: 'papers', label: 'Papers' }, { key: 'activity', label: 'Activity' },
      ]} />
      {tab === 'facts' ? (
        <>
          <KeyValueCard rows={[
            { label: 'Owner', value: owner ?? 'Unassigned' },
            { label: 'Reviewer', value: nameOf(m.reviewer_user_id) ?? '—' },
            { label: 'Lifecycle', value: lifecycleLabel(m.lifecycle) },
            ...(m.section_of_law ? [{ label: 'Section', value: m.section_of_law }] : []),
            ...(m.financial_years?.length ? [{ label: 'Years', value: m.financial_years.map(fmtFy).join(', ') }] : []),
            ...(m.officer ? [{ label: 'Officer', value: m.officer }] : []),
            ...(m.limitation_date ? [{ label: 'Limitation', value: fmtDate(m.limitation_date) }] : []),
            { label: 'Tax', value: fmtInr(money.tax), numeric: true },
            { label: 'Interest', value: fmtInr(money.interest), numeric: true },
            { label: 'Penalty', value: fmtInr(money.penalty), numeric: true },
            { label: 'Paid', value: fmtInr(money.paid), numeric: true },
          ]} />
          {ws.clocks.length ? (
            <ListGroup label="Clocks">
              {ws.clocks.map((c, i) => <ListRow key={`${c.kind}-${i}`} title={c.label} sub={c.basis ?? c.detail ?? undefined} chevron={false}
                trailing={<span className="flex flex-col items-end gap-1 text-[13px]">{clockWhen(c)}<Tag tone={clockTone(c.days)}>{clockWord(c.days)}</Tag></span>} />)}
            </ListGroup>
          ) : null}
          {ws.notices.length ? (
            <ListGroup label="Notices">
              {ws.notices.map((n) => <ListRow key={n.id} to={`/notices-open/${n.id}`} title={`${n.form_code ?? 'Notice'} ${n.reference_number ?? ''}`.trim()}
                sub={`${fmtDate(n.issue_date)}${n.effective_due ? ` · due ${fmtDate(n.effective_due)}` : ''}`} trailing={<StageTag stage={n.stage} />} />)}
            </ListGroup>
          ) : null}
        </>
      ) : tab === 'hearings' ? (
        ws.hearings.length === 0 ? <EmptyState title="No hearing yet" body={edit ? 'Fix one from the menu when the officer gives a date.' : undefined} /> : (
          <ListGroup label={plural(ws.hearings.length, 'hearing')}>
            {[...ws.hearings].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at)).map((h) => (
              <ListRow key={h.id} title={fmtDateTime(h.scheduled_at)}
                sub={[h.venue, h.officer, h.outcome ? outcomeDef(h.outcome)?.label : null, h.notes].filter(Boolean).join(' · ') || undefined}
                trailing={h.outcome ? <Tag tone="success">Done</Tag> : new Date(h.scheduled_at).getTime() < nowMs ? <Tag tone="warning">Outcome?</Tag> : <Tag tone="info">Coming</Tag>}
                onClick={edit && !h.outcome ? () => { setHearing(h); setDlg('outcome'); } : undefined} chevron={edit && !h.outcome} />
            ))}
          </ListGroup>
        )
      ) : tab === 'payments' ? (
        ws.payments.length === 0 ? <EmptyState title="No payment recorded" /> : (
          <ListGroup label={plural(ws.payments.length, 'payment')}>
            {ws.payments.map((p) => <ListRow key={p.id} title={paymentKind(p.kind).label} chevron={false}
              sub={`${fmtDate(p.paid_on)}${p.drc03_arn ? ` · ${p.drc03_arn}` : ''}${p.remarks ? ` · ${p.remarks}` : ''}`}
              trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInr(paymentTotal(p))}</span>} />)}
          </ListGroup>
        )
      ) : tab === 'papers' ? (
        ws.documents.length === 0 ? <EmptyState title="No document" body="Documents are uploaded on the desktop." /> : (
          <ListGroup label={plural(ws.documents.length, 'document')}>
            {ws.documents.map((d) => {
              const url = documentUrl(d.storage_path);
              return <ListRow key={d.id} title={d.title || d.kind || 'Document'} sub={fmtDate(d.created_at)}
                onClick={url ? () => window.open(docHref(url), '_blank', 'noopener') : undefined} />;
            })}
          </ListGroup>
        )
      ) : (
        events.length === 0 ? <EmptyState title="No activity yet" /> : (
          <ListGroup label="Activity">
            {events.slice(0, 80).map((e) => { const d = describeMatterEvent(e); return <ListRow key={e.id} title={d.title} sub={`${fmtDateTime(e.created_at)}${d.detail ? ` · ${d.detail}` : ''}`} chevron={false} />; })}
          </ListGroup>
        )
      )}

      <ActionSheet open={more} onOpenChange={setMore} title={m.matter_no} groups={groups} />
      <AssignSheet open={dlg === 'assign'} onOpenChange={(o) => setDlg(o ? 'assign' : null)} currentOwnerId={m.owner_user_id} what={m.matter_no}
        onAssign={(p) => (user ? run(() => assignMatter(m, 'owner', p, owner, user), p ? `Owner: ${p.name}` : 'Owner removed') : undefined)} />
      <StageSheet open={dlg === 'stage'} onOpenChange={(o) => setDlg(o ? 'stage' : null)} value={stage} onChange={changeStage} />
      <TextSheet open={dlg === 'note'} onOpenChange={(o) => setDlg(o ? 'note' : null)} title="Add a note" label="Note" confirm="Save note"
        onSave={(t) => (user ? run(() => addMatterNote(m.id, t, user), 'Note added') : undefined)} />
      <HearingDialog open={dlg === 'hearing'} onOpenChange={(o) => setDlg(o ? 'hearing' : null)} ws={ws} hearing={hearing} onDone={reload} />
      <OutcomeDialog open={dlg === 'outcome'} onOpenChange={(o) => setDlg(o ? 'outcome' : null)} ws={ws} hearing={hearing} onDone={reload} onOrder={() => setDlg('order')} />
      <RecordPaymentDialog open={dlg === 'payment'} onOpenChange={(o) => setDlg(o ? 'payment' : null)} ws={ws} onDone={reload} />
      <RecordReplyDialog open={dlg === 'reply'} onOpenChange={(o) => setDlg(o ? 'reply' : null)} ws={ws} onDone={reload} />
      <RecordOrderDialog open={dlg === 'order'} onOpenChange={(o) => setDlg(o ? 'order' : null)} ws={ws} onDone={reload} />
      <CloseMatterDialog open={dlg === 'close' || dlg === 'decide'} preset={dlg === 'decide' ? 'appeal' : null} onOpenChange={(o) => setDlg(o ? dlg : null)} ws={ws} onDone={reload} />
      <ReopenDialog open={dlg === 'reopen'} onOpenChange={(o) => setDlg(o ? 'reopen' : null)} ws={ws} onDone={reload} />
    </PhonePage>
  );
};

// ── MIS ────────────────────────────────────────────────────────────────────
type MisView = 'overview' | 'clients' | 'staff' | 'hearings';

export const LitigationMisPhone: React.FC = () => {
  const { canExportData } = useAuth();
  const [sp] = useSearchParams();
  const [view, setView] = useState<MisView>('overview');
  const [busy, setBusy] = useState(false);
  const list = useQuery({ queryKey: ['matter-list'], queryFn: loadMatterList });
  const extras = useQuery({ queryKey: ['litigation-mis-extras'], queryFn: loadMisExtras, staleTime: 60_000 });
  const data = useMemo(() => (list.data && extras.data ? buildMisData(list.data, extras.data) : undefined), [list.data, extras.data]);
  const filters = useMemo(() => readFilters(sp), [sp]);
  const r = useMemo(() => (data ? buildReport(data, filters) : null), [data, filters]);
  const err = (list.isLoadingError ? list.error : null) ?? (extras.isLoadingError ? extras.error : null);
  const pdf = async () => {
    if (!r) return;
    setBusy(true);
    try {
      const asAt = fmtDateTime(new Date(Math.max(list.dataUpdatedAt, extras.dataUpdatedAt)).toISOString());
      toast.success(`Saved ${await exportMisPdf(r, asAt, '')}`);
    } catch (e) { toast.error(`Couldn't export the MIS: ${e instanceof Error ? e.message : String(e)}`); } finally { setBusy(false); }
  };
  const m = (to: string) => `/litigation${to}`;
  return (
    <PhonePage title="Litigation MIS" action={canExportData() && r ? <HeadIcon label={busy ? 'Exporting' : 'Download PDF'} onClick={() => { if (!busy) void pdf(); }}><Download className="h-5 w-5" /></HeadIcon> : undefined}>
      <NoticesPhoneNav />
      {err ? <PhoneError what="the MIS" error={err} onRetry={() => { list.refetch(); extras.refetch(); }} /> : null}
      {!r ? (err ? null : <SkeletonList rows={6} />) : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Open matters" value={r.open.length} />
            <KpiTile label="Outstanding" value={fmtInrShort(r.money.outstanding)} sub={`${fmtInrShort(r.money.confirmed)} after an order`} />
            <KpiTile label="Overdue" value={r.sets.overdue.length} />
            <KpiTile label="Due in 7 days" value={r.sets.due7.length} />
          </div>
          <Segmented<MisView> label="MIS view" value={view} onChange={setView} options={[
            { key: 'overview', label: 'Forums' }, { key: 'clients', label: 'Clients' }, { key: 'staff', label: 'Staff' }, { key: 'hearings', label: 'Hearings' },
          ]} />
          {view === 'overview' ? (
            <>
              <ListGroup label="By forum">
                {r.byForum.filter((b) => b.rows.length).map((b) => <ListRow key={b.key} title={b.label} sub={plural(b.rows.length, 'matter')} to={m(`?status=open`)}
                  trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInrShort(b.money.outstanding)}</span>} />)}
              </ListGroup>
              <ListGroup label="By stage">
                {r.byStage.filter((b) => b.rows.length).map((b) => <ListRow key={b.key} title={b.label} sub={plural(b.rows.length, 'matter')} to={m(`?stage=${encodeURIComponent(b.key)}`)}
                  trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInrShort(b.money.outstanding)}</span>} />)}
              </ListGroup>
              <KeyValueCard title="Money (open matters)" rows={[
                { label: 'Demand', value: fmtInr(r.money.demand), numeric: true },
                { label: 'Pre-deposit', value: fmtInr(r.money.preDeposit), numeric: true },
                { label: 'Paid', value: fmtInr(r.money.paid), numeric: true },
                { label: 'Proposed (notice stage)', value: fmtInr(r.money.proposed), numeric: true },
                { label: 'Confirmed (after an order)', value: fmtInr(r.money.confirmed), numeric: true },
              ]} />
            </>
          ) : view === 'clients' ? (
            <ListGroup label={plural(r.byClient.length, 'client')}>
              {r.byClient.map((c) => <ListRow key={c.clientId} title={c.name} to={m(`?client=${c.clientId}`)}
                sub={`${plural(c.rows.length, 'matter')}${c.overdue ? ` · ${c.overdue} overdue` : ''}${c.next ? ` · ${c.next.clock.label} ${fmtDate(c.next.clock.date)}` : ''}`}
                trailing={<span className="text-[15px] font-semibold tabular-nums">{fmtInrShort(c.money.outstanding)}</span>} />)}
            </ListGroup>
          ) : view === 'staff' ? (
            <ListGroup label="Per staff">
              {r.byStaff.map((s) => <ListRow key={s.key} title={s.name} to={m(`?owner=${s.userId ?? 'none'}`)}
                sub={`${plural(s.rows.length, 'matter')} · ${s.overdue} overdue · ${s.due7} due in 7d · ${s.hearings14} hearings`}
                trailing={s.overdue ? <Tag tone="destructive">{s.overdue}</Tag> : undefined} />)}
            </ListGroup>
          ) : (
            r.hearings.next14.length + r.hearings.later.length === 0 ? <EmptyState title="No hearing fixed" /> : (
              <ListGroup label="Next 14 days, then later">
                {[...r.hearings.next14, ...r.hearings.later].map(({ hearing: h, matter }) => (
                  <ListRow key={h.key} to={`/litigation/${matter.id}`} title={matter.clientName}
                    sub={`${fmtDate(h.on)}${h.time ? ` ${h.time}` : ''} · ${h.label}${h.venue ? ` · ${h.venue}` : ''}`}
                    trailing={<Tag tone={h.days <= 7 ? 'warning' : 'secondary'}>{h.days === 0 ? 'Today' : `in ${h.days}d`}</Tag>} />
                ))}
              </ListGroup>
            )
          )}
          <p className="px-1 text-[13px] text-muted-foreground">Ageing, filters and the Excel workbook are on the desktop. As at {isoToIst(new Date().toISOString()).date}.</p>
        </>
      )}
    </PhonePage>
  );
};

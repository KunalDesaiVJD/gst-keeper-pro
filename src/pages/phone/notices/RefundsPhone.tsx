// Refunds and DRC-03 on the phone (board PNbRefunds): the refund list with the
// money at a glance, one refund (where it stands, its road, the amounts, the
// papers by their /d/ links, its appeal through the case's Appeal view), and
// the DRC-03 list, where a payment is linked to a notice the way the desktop
// does it (linkPayment). Fetching refunds or DRC-03 from the portal is a pull:
// a DeskOnlyNote stands in for those buttons. Same loads as the desktop pages
// (useRefundLedger, useDrc03Ledger).
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText } from 'lucide-react';
import {
  ActionBar, ActionSheet, ChipRow, DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, type SheetGroup,
} from '@/components/phone';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { useRefundLedger, useDrc03Ledger, periodText as drcPeriod, type Drc03Row, type RefundRow } from '@/components/notices/reports/ledgerData';
import { matchesRefundShow, parseRefundShow, parseDrc03Show, matchesDrc03Show, type RefundShow, type Drc03Show } from '@/components/notices/reports/ledgerStatus';
import { TONE_LABEL, moneyOf, outcomeOf, refundHref, refundPeriod, refundSteps, sumMoney, toneOf, typeCode, typeLong, typeShort, type Tone as RTone } from '@/components/notices/reports/refundModel';
import { toEvent, type FolderItem } from '@/components/notices/clients/caseFolder';
import { loadCaseItems, loadKeyDates } from '@/lib/noticeCases';
import { appealsShown, useCaseAppeals } from '@/lib/noticeAppeals';
import { linkPayment } from '@/lib/noticeWorkspace';
import { istToday } from '@/lib/noticeFacts';
import { fmtDate, fmtFy, fmtInr, fmtInrShort, plural } from '@/lib/noticeFormat';
import { docHref } from '@/lib/docLinks';
import { cn } from '@/lib/utils';
import { AppealPhone } from './NoticeCasePhone';
import { DueTag, NoticesPhoneNav, PhoneError, SearchField, SheetFrame, Tag, type Tone } from './parts';

const TONE_OF: Record<RTone, Tone> = {
  action: 'destructive', open: 'info', appeal: 'warning', won: 'success', full: 'success', part: 'warning', rejected: 'destructive',
  withdrawn: 'secondary', refiled: 'secondary', nil: 'secondary', closed: 'secondary',
};

const SHOW_CHIPS: { key: RefundShow; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'open', label: 'Open' }, { key: 'action', label: 'Needs action' }, { key: 'process', label: 'In process' },
  { key: 'paid', label: 'Sanctioned' }, { key: 'rejected', label: 'Rejected' }, { key: 'closed', label: 'Closed' },
];

/** The ?q= search box, kept in the address as the desktop does. */
function useQParam(): [string, (v: string) => void, string] {
  const [sp, setSp] = useSearchParams();
  const qParam = sp.get('q') ?? '';
  const [q, setQ] = useState(qParam);
  useEffect(() => { setQ(qParam); }, [qParam]);
  useEffect(() => {
    if (q === qParam) return;
    const t = setTimeout(() => setSp((p) => { const n = new URLSearchParams(p); if (q.trim()) n.set('q', q.trim()); else n.delete('q'); return n; }, { replace: true }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return [q, setQ, qParam];
}

// ── The refund list ────────────────────────────────────────────────────────
export const RefundsPhone: React.FC = () => {
  const [sp, setSp] = useSearchParams();
  const clientId = sp.get('client') || undefined;
  const show = parseRefundShow(sp.get('status'));
  const [q, setQ, qParam] = useQParam();
  const [limit, setLimit] = useState(60);
  const ledger = useRefundLedger(clientId);
  const today = istToday();
  const base = useMemo(() => {
    const term = qParam.trim().toLowerCase();
    return (ledger.data ?? []).filter((r) => !term || [r.fact.arn, r.fact.client_name, r.fact.client_gstin, r.fact.refund_type, typeShort(typeCode(r)), r.fact.status, r.state.label, refundPeriod(r)]
      .some((v) => (v ?? '').toLowerCase().includes(term)));
  }, [ledger.data, qParam]);
  const rows = useMemo(() => base.filter((r) => matchesRefundShow(r.state, show)), [base, show]);
  const money = useMemo(() => sumMoney(rows), [rows]);
  const count = (k: RefundShow) => base.filter((r) => matchesRefundShow(r.state, k)).length;
  const setShow = (k: string) => setSp((p) => { const n = new URLSearchParams(p); if (k === 'all') n.delete('status'); else n.set('status', k); return n; }, { replace: true });

  return (
    <PhonePage title="Refunds" subtitle={clientId && ledger.data?.[0] ? ledger.data[0].fact.client_name : undefined}>
      <NoticesPhoneNav />
      <SearchField value={q} onChange={setQ} placeholder="Client, ARN, type or status" />
      <ChipRow label="Show" value={show} onChange={setShow}
        chips={SHOW_CHIPS.map((c) => ({ key: c.key, label: c.label, count: c.key === 'all' ? base.length : count(c.key) }))} />
      {ledger.isLoadingError ? <PhoneError what="the refunds" error={ledger.error} onRetry={() => ledger.refetch()} /> : null}
      {ledger.isLoading ? <SkeletonList rows={6} /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Claimed" value={fmtInrShort(money.claimed)} sub={plural(rows.length, 'refund')} />
            <KpiTile label="Sanctioned" value={fmtInrShort(money.sanctioned + money.appealed)} sub={money.appealed ? `${fmtInrShort(money.appealed)} on appeal` : undefined} />
            <KpiTile label="Rejected" value={fmtInrShort(money.rejected)} />
            <KpiTile label="Awaiting an order" value={fmtInrShort(money.awaiting)} />
          </div>
          {rows.length === 0 ? <EmptyState title="No refund here" body={show === 'all' && !qParam ? 'Refund applications appear after a refund fetch from the portal.' : 'Nothing matches this filter.'} /> : (
            <ListGroup label={plural(rows.length, 'refund')}>
              {rows.slice(0, limit).map((r) => {
                const t = toneOf(r);
                return (
                  <ListRow key={r.key} to={r.fact.client_id && r.fact.arn ? refundHref(r.fact.client_id, r.fact.arn) : undefined}
                    title={r.fact.client_name ?? 'Client'}
                    sub={<>{typeShort(typeCode(r))}{refundPeriod(r) ? ` · ${refundPeriod(r)}` : ''} · {r.claimed !== null ? fmtInr(r.claimed) : 'amount not read'}
                      {r.state.next ? <span className="block truncate">{r.state.next}</span> : null}</>}
                    trailing={<span className="flex flex-col items-end gap-1"><Tag tone={TONE_OF[t]}>{TONE_LABEL[t]}</Tag>{r.state.open && r.state.due ? <DueTag iso={r.state.due} today={today} /> : null}</span>} />
                );
              })}
            </ListGroup>
          )}
          {rows.length > limit ? <button type="button" className="h-11 rounded-xl border border-border bg-card text-[15px] font-semibold text-primary" onClick={() => setLimit((n) => n + 60)}>Show more</button> : null}
          <DeskOnlyNote kind="pull" fact="Fetching refund applications and their folders from the portal" />
        </>
      )}
    </PhonePage>
  );
};

// ── One refund ─────────────────────────────────────────────────────────────
export const RefundPhone: React.FC = () => {
  const { clientId = '', arn = '' } = useParams<{ clientId: string; arn: string }>();
  useNoticesLive(clientId);
  const ledger = useRefundLedger(clientId);
  const r = useMemo(() => (ledger.data ?? []).find((x) => x.fact.arn === arn) ?? null, [ledger.data, arn]);
  if (ledger.isLoading) return <PhonePage title="Refund" back="/refunds-all"><SkeletonList rows={6} /></PhonePage>;
  if (ledger.isLoadingError || !r) {
    return (
      <PhonePage title="Refund" back="/refunds-all">
        {ledger.isLoadingError ? <PhoneError what="the refund" error={ledger.error} onRetry={() => ledger.refetch()} />
          : <EmptyState title={`No refund ${arn} on record`} body="It may belong to another client, or not be fetched yet." />}
      </PhonePage>
    );
  }
  return <RefundBodyPhone r={r} />;
};

const RefundBodyPhone: React.FC<{ r: RefundRow }> = ({ r }) => {
  const [sp, setSp] = useSearchParams();
  const clientId = r.fact.client_id as string;
  const arn = r.fact.arn as string;
  const today = istToday();
  const [tab, setTab] = useState<'stands' | 'road' | 'papers'>('stands');
  const [more, setMore] = useState(false);
  const navigate = useNavigate();
  const caseAppeals = useCaseAppeals(clientId, arn);
  const appealList = useMemo(() => appealsShown(caseAppeals.data), [caseAppeals.data]);
  const side = sp.get('side') === 'appeal' && appealList.length > 0 ? 'appeal' : 'refund';
  const items = useQuery({ queryKey: ['notice-case-items', clientId, arn], queryFn: () => loadCaseItems(clientId, arn), enabled: side === 'appeal' });
  const dates = useQuery({ queryKey: ['notice-case-key-dates', clientId, arn], queryFn: () => loadKeyDates(clientId, arn), enabled: side === 'appeal' });
  const history = useQuery({
    queryKey: ['refund-folder', clientId, arn],
    enabled: r.hasFolder,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('gst_case_folder_items').select('*').eq('client_id', clientId).eq('case_id', arn).is('deleted_at', null);
      if (error) throw error;
      return ((data ?? []) as FolderItem[]).map(toEvent).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    },
  });
  const setSide = (v: 'refund' | 'appeal') => setSp((p) => { const n = new URLSearchParams(p); if (v === 'appeal') n.set('side', v); else { n.delete('side'); n.delete('appeal'); } return n; }, { replace: true });

  if (side === 'appeal') {
    const pick = appealList.find((a) => a.appeal_key === sp.get('appeal')) ?? appealList[0];
    return <AppealPhone clientId={clientId} caseKey={arn} clientName={r.fact.client_name} appeal={pick} all={caseAppeals.data ?? appealList}
      items={items.data ?? []} dates={dates.data ?? []} onBack={() => setSide('refund')} />;
  }

  const s = r.state;
  const tone = toneOf(r);
  const outcome = outcomeOf(r);
  const period = refundPeriod(r);
  const money = moneyOf(r);
  const steps = refundSteps(r);
  const appealFiled = appealList.some((a) => a.status === 'filed');
  const standing = r.appeal?.standing ?? null;
  const nextText = s.next ?? (standing ? standing.text : tone === 'withdrawn' ? 'Withdrawn: nothing to do'
    : tone === 'part' ? `${fmtInr(r.rejected)} rejected, the rest sanctioned`
    : tone === 'full' ? 'Sanctioned in full: nothing to do' : s.open ? 'With the officer' : 'Closed: nothing to do');
  const caseLink = r.caseLink;
  const sheet: SheetGroup[] = [{ key: 'go', items: [
    ...(caseLink ? [{ key: 'notice', label: 'Open the notice', onSelect: () => navigate(`/notices/${caseLink.id}`) }] : []),
    { key: 'client', label: "The client's refunds", onSelect: () => navigate(`/refunds-all?client=${clientId}`) },
  ] }];

  return (
    <PhonePage title="Refund" back="/refunds-all"
      action={<button type="button" onClick={() => setMore(true)} className="text-[13px] font-semibold text-primary">More</button>}
      actionBar={appealList.length > 0 ? <ActionBar primary={{ label: appealFiled ? 'Work on the appeal' : 'Prepare the appeal', onClick: () => setSide('appeal') }} />
        : caseLink && caseLink.is_open ? <ActionBar primary={{ label: 'Work on it', onClick: () => navigate(`/notices/${caseLink.id}`) }} /> : undefined}>
      <header className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">{r.fact.client_name ?? 'Client'}</p>
        <h2 className="font-heading text-[22px] font-semibold leading-7">{typeLong(typeCode(r))}{period ? ` · ${period}` : ''}</h2>
        <p className="font-mono text-[13px] text-muted-foreground">{arn} · filed {fmtDate(r.fact.filed_date)}</p>
        <div className="flex flex-wrap gap-1.5"><Tag tone={TONE_OF[outcome]}>{TONE_LABEL[outcome]}</Tag>{r.fact.status ? <Tag>{r.fact.status}</Tag> : null}</div>
      </header>
      <section className={cn('rounded-2xl border bg-card p-3.5 shadow-sm', tone === 'action' ? 'border-destructive/50' : 'border-border/60')}>
        <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{s.open ? 'Next step' : 'Where it stands'}</p>
        <p className={cn('mt-1 text-[17px] font-semibold leading-snug', tone === 'action' && 'text-destructive-strong')}>{nextText}</p>
        {s.basis ? <p className="mt-1 text-[13px] text-muted-foreground">{s.basis}</p> : null}
        {s.due ? <p className="mt-2 flex items-center gap-2 text-[13px]">Do it by <b>{fmtDate(s.due)}</b> <DueTag iso={s.due} today={today} /></p> : null}
      </section>
      <Segmented<'stands' | 'road' | 'papers'> label="Refund view" value={tab} onChange={setTab}
        options={[{ key: 'stands', label: 'Amounts' }, { key: 'road', label: 'Steps' }, { key: 'papers', label: 'Papers' }]} />
      {tab === 'stands' ? (
        <KeyValueCard title="Amounts" rows={[
          { label: 'Claimed', value: r.claimed !== null ? fmtInr(r.claimed) : '—', numeric: true },
          ...(r.read?.provisional ? [{ label: 'Provisional (RFD-04)', value: fmtInr(r.read.provisional.value), numeric: true }] : []),
          { label: 'Sanctioned', value: r.sanctioned !== null ? fmtInr(r.sanctioned) : '—', numeric: true },
          { label: 'Rejected', value: r.rejected !== null ? fmtInr(r.rejected) : '—', numeric: true },
          ...(money.appealed ? [{ label: 'Allowed on appeal', value: fmtInr(money.appealed), numeric: true }] : []),
          ...(r.read?.paid ? [{ label: 'Paid', value: fmtInr(r.read.paid.value), numeric: true }] : []),
        ]} note={r.read ? `Where the portal has no figure, read by the AI from ${plural(r.read.documents, 'document')} of the refund.` : undefined} />
      ) : tab === 'road' ? (
        <ol className="flex flex-col gap-0 rounded-2xl border border-border/60 bg-card p-3.5 shadow-sm">
          {steps.map((st, i) => (
            <li key={st.key} className="flex gap-3">
              <span className="flex flex-col items-center">
                <span className={cn('mt-0.5 h-3.5 w-3.5 rounded-full border-2', st.bad ? 'border-destructive bg-destructive' : st.done ? 'border-success bg-success' : 'border-border bg-card')} aria-hidden />
                {i < steps.length - 1 ? <span className="w-0.5 flex-1 bg-border" aria-hidden /> : null}
              </span>
              <span className="pb-3">
                <span className={cn('block text-[15px] font-medium', !st.done && 'text-muted-foreground')}>{st.label}</span>
                <span className="text-[13px] text-muted-foreground">{st.date ? fmtDate(st.date) : st.done ? 'done, date not shown' : 'not yet'}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <>
          {!r.hasFolder ? <EmptyState title="Portal folder not fetched" body="It fills in at the client's next refund fetch, from the desktop." /> : null}
          {history.isLoading ? <SkeletonList rows={4} /> : history.isLoadingError ? <PhoneError what="the history" error={history.error} onRetry={() => history.refetch()} /> : null}
          {(history.data ?? []).length > 0 ? (
            <ListGroup label="History on the portal">
              {(history.data ?? []).map((e) => (
                <div key={e.id} className="border-b border-border/60 px-3.5 py-3 last:border-b-0">
                  <p className="text-[15px] font-medium leading-snug">{e.title}</p>
                  <p className="text-[13px] text-muted-foreground">{e.date ? fmtDate(e.date) : 'date not shown'}{e.ref ? ` · ${e.ref}` : ''}{e.due ? ` · reply due ${fmtDate(e.due)}` : ''}</p>
                  {e.attachments.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {e.attachments.map((a, i) => (
                        <a key={`${a.url}-${i}`} href={docHref(a.url)} target="_blank" rel="noreferrer"
                          className="inline-flex h-9 max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[13px]">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{a.label}</span>
                        </a>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </ListGroup>
          ) : null}
          {r.docs.length > 0 ? (
            <ListGroup label={`All documents · ${r.docs.length}`}>
              {r.docs.map((d, i) => <ListRow key={`${d.url}-${i}`} title={d.label} sub={d.tab ?? undefined} onClick={() => window.open(docHref(d.url), '_blank', 'noopener')} />)}
            </ListGroup>
          ) : null}
        </>
      )}
      {r.links.length > 0 ? (
        <ListGroup label="Linked cases">
          {r.links.map((l) => (
            <ListRow key={l.key} title={<span className="font-mono text-[14px]">{l.key}</span>}
              sub={`${l.kind}${l.refund?.status ? ` · ${l.refund.status}` : ''}${l.isOpen !== null ? (l.isOpen ? ' · open' : ' · closed') : ''}`}
              to={l.refund ? refundHref(clientId, l.key) : l.hasPage ? `/notices-case/${clientId}/${encodeURIComponent(l.key)}` : undefined} />
          ))}
        </ListGroup>
      ) : null}
      <DeskOnlyNote kind="pull" fact="Fetching this refund's folder again from the portal" />
      <ActionSheet open={more} onOpenChange={setMore} title={arn} groups={sheet} />
    </PhonePage>
  );
};

// ── DRC-03 ─────────────────────────────────────────────────────────────────
const DRC_CHIPS: { key: Drc03Show | 'unlinked'; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'unlinked', label: 'Not linked' }, { key: 'pending', label: 'Pending' }, { key: 'acknowledged', label: 'Acknowledged' }, { key: 'nodetails', label: 'No details' },
];
const isLinked = (r: Drc03Row) => r.against.notices.length > 0 || r.against.matters.length > 0;

export const Drc03Phone: React.FC = () => {
  const { user, canEditNoticeStatus } = useAuth();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const clientId = sp.get('client') || undefined;
  const chip = sp.get('against') === 'none' ? 'unlinked' : parseDrc03Show(sp.get('status'));
  const [q, setQ, qParam] = useQParam();
  const [open, setOpen] = useState<Drc03Row | null>(null);
  const [busy, setBusy] = useState(false);
  const ledger = useDrc03Ledger(clientId);
  const base = useMemo(() => {
    const term = qParam.trim().toLowerCase();
    return (ledger.data ?? []).filter((r) => !term || [r.fact.arn, r.fact.client_name, r.fact.client_gstin, r.fact.cause_of_payment, r.section, r.state.label]
      .some((v) => (v ?? '').toLowerCase().includes(term)));
  }, [ledger.data, qParam]);
  const match = (r: Drc03Row, k: string) => k === 'unlinked' ? r.fact.origin === 'filing' && !isLinked(r) : matchesDrc03Show(r.state, !!r.fact.is_closed, k as Drc03Show);
  const rows = base.filter((r) => match(r, chip));
  const total = rows.reduce((s, r) => s + (r.total ?? 0), 0);
  const setChip = (k: string) => setSp((p) => {
    const n = new URLSearchParams(p);
    n.delete('status'); n.delete('against');
    if (k === 'unlinked') n.set('against', 'none'); else if (k !== 'all') n.set('status', k);
    return n;
  }, { replace: true });

  const link = async (r: Drc03Row, n: Drc03Row['against']['notices'][number]) => {
    if (!user || !r.fact.arn) return;
    setBusy(true);
    try {
      await linkPayment(n.id, { kind: 'drc03', drc03_arn: r.fact.arn, amount: r.total ?? 0, paid_on: r.fact.filed_date, note: r.fact.cause_of_payment }, user);
      toast.success(`DRC-03 ${r.fact.arn} linked to ${n.form_code ?? 'the notice'} ${n.reference_number ?? ''}`.trim());
      qc.invalidateQueries({ queryKey: ['drc03-ledger'] });
      qc.invalidateQueries({ queryKey: ['notice-workspace', n.id] });
      setOpen(null);
    } catch (e) {
      toast.error(`Couldn't link: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <PhonePage title="DRC-03">
      <NoticesPhoneNav />
      <SearchField value={q} onChange={setQ} placeholder="Client, ARN or cause" />
      <ChipRow label="Show" value={chip} onChange={setChip} chips={DRC_CHIPS.map((c) => ({ key: c.key, label: c.label, count: base.filter((r) => match(r, c.key)).length }))} />
      {ledger.isLoadingError ? <PhoneError what="the DRC-03 payments" error={ledger.error} onRetry={() => ledger.refetch()} /> : null}
      {ledger.isLoading ? <SkeletonList rows={6} /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiTile label="Payments" value={rows.length} />
            <KpiTile label="Paid" value={fmtInrShort(total)} />
          </div>
          {rows.length === 0 ? <EmptyState title="No DRC-03 here" body="Nothing matches this filter." /> : (
            <ListGroup label={plural(rows.length, 'payment')}>
              {rows.map((r) => (
                <ListRow key={r.key} onClick={() => setOpen(r)} title={r.fact.client_name ?? 'Client'}
                  sub={<>{r.fact.cause_of_payment ?? 'Cause not captured'}{r.fy ? ` · FY ${fmtFy(r.fy)}` : ''}<span className="block font-mono text-[12px]">{r.fact.arn ?? 'no ARN'} · {fmtDate(r.fact.filed_date)}</span></>}
                  trailing={<span className="flex flex-col items-end gap-1">
                    <span className="text-[15px] font-semibold tabular-nums">{r.total !== null ? fmtInr(r.total) : '—'}</span>
                    {r.fact.origin === 'filing' ? (isLinked(r) ? <Tag tone="success">Linked</Tag> : <Tag tone="warning">Not linked</Tag>) : <Tag tone={r.state.tone}>{r.state.label}</Tag>}
                  </span>} />
              ))}
            </ListGroup>
          )}
          <DeskOnlyNote kind="pull" fact="Fetching DRC-03 filings from the portal" />
        </>
      )}
      {open ? (
        <Drc03Sheet r={open} onClose={() => setOpen(null)} canLink={canEditNoticeStatus()} busy={busy} onLink={(n) => link(open, n)} />
      ) : null}
    </PhonePage>
  );
};

/** One payment: its figures, what it is against, and the suggested notice to link it to. */
const Drc03Sheet: React.FC<{ r: Drc03Row; onClose: () => void; canLink: boolean; busy: boolean; onLink: (n: Drc03Row['against']['notices'][number]) => void }> = ({ r, onClose, canLink, busy, onLink }) => {
  const navigate = useNavigate();
  const sug = r.suggestion?.kind === 'notice' ? r.suggestion.notice : null;
  const btn = 'flex h-12 w-full items-center justify-center rounded-xl border border-input bg-card text-[15px] font-semibold text-primary disabled:opacity-50';
  return (
    <SheetFrame open onOpenChange={(o) => { if (!o) onClose(); }} title={`DRC-03 ${r.fact.arn ?? ''}`.trim()} sub={r.fact.client_name ?? undefined} tall>
      <KeyValueCard rows={[
        { label: 'Filed', value: fmtDate(r.fact.filed_date) },
        { label: 'Cause', value: r.fact.cause_of_payment ?? '—' },
        ...(r.section ? [{ label: 'Section', value: r.section }] : []),
        ...(drcPeriod(r) ? [{ label: 'Period', value: drcPeriod(r) }] : []),
        { label: 'Total', value: r.total !== null ? fmtInr(r.total) : 'not captured', numeric: true },
        ...(r.cash !== null ? [{ label: 'By cash', value: fmtInr(r.cash), numeric: true }] : []),
        ...(r.credit !== null ? [{ label: 'By credit', value: fmtInr(r.credit), numeric: true }] : []),
        { label: 'Status', value: r.state.label },
      ]} note={!isLinked(r) && r.fact.origin === 'filing' && !sug ? 'No notice suggested for it. Link it from the notice page (Record a payment) or on the desktop.' : undefined} />
      {canLink && sug && !isLinked(r) && r.fact.arn ? (
        <button type="button" disabled={busy} onClick={() => onLink(sug)}
          className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? 'Linking…' : `Link to ${sug.form_code ?? 'notice'} ${sug.reference_number ?? ''}`.trim()}
        </button>
      ) : null}
      {r.fact.pdf_url ? <a className={btn} href={docHref(r.fact.pdf_url)} target="_blank" rel="noreferrer">Open the DRC-03 PDF</a> : null}
      {r.against.notices.map((n) => <button key={n.id} type="button" className={btn} onClick={() => navigate(`/notices-open/${n.id}`)}>{`Open ${n.form_code ?? 'notice'} ${n.reference_number ?? ''}`.trim()}</button>)}
      {r.against.matters.map((m) => <button key={m.id} type="button" className={btn} onClick={() => navigate(`/litigation/${m.id}`)}>Open matter {m.matter_no}</button>)}
    </SheetFrame>
  );
};

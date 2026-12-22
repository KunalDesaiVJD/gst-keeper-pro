// One case (the central issue) at /notices-case/:clientId/:caseKey (the firm's
// request of 9 October 2026): what it is about, filled from every notice and
// every document of the case (the AI reads them all), and all its
// correspondence in one place, newest first, with what is new since someone
// last opened it. Opening the page marks the case as seen. The work itself
// (issues, evidence, the draft) stays on the notice's own page.
// Laid out by the UX audit of 25 October 2026: the module's tabs stay; the
// header says the status and the date once; the next step; then the linked
// chain (when there is one, since it changes how the timeline reads), the
// timeline or the portal's own folder (the old case folder page), and beside
// them the facts the header does not already carry.
// 28 October 2026 (the firm: "why 2 separate windows"): a case with an appeal is
// worked on its Appeal view, which carries the appeal's papers, dates, road and
// documents; "Work on the appeal" leads the header, and an appeal's own papers on the
// timeline open there instead of their notice pages.
import React, { useEffect, useMemo, useRef } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, FileText, Gavel, Loader2, Scale, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/gstr9/badge';
import { Note } from '@/components/gstr9/ui';
import { WS_BTN } from '@/components/workspace/theme';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { CasePortalView } from '@/components/notices/cases/CasePortalView';
import { SectionCard } from '@/components/notices/ui/Panel';
import { StageBadge } from '@/components/notices/StageBadge';
import { OwnerChip } from '@/components/notices/OwnerChip';
import { CaseTimeline } from '@/components/notices/cases/CaseTimeline';
import { KindFacts } from '@/components/notices/cases/KindFacts';
import { NextStepCard } from '@/components/notices/cases/NextStepCard';
import { useCaseAdminActions } from '@/components/notices/cases/CaseAdminActions';
import { MoreMenu } from '@/components/page';
import { HeaderSeg, RecordHeader } from '@/components/notices/v3/B/RecordHeader';
import { CaseFilePdfButton } from '@/components/notices/cases/CaseFilePdfButton';
import { CaseChainPanel } from '@/components/notices/cases/CaseChainPanel';
import { WaitingChip } from '@/components/notices/cases/WaitingChip';
import { StatusStrip } from '@/components/notices/cases/StatusStrip';
import { OfficerContact } from '@/components/notices/OfficerContact';
import { AppealWorkspace } from '@/components/notices/cases/AppealWorkspace';
import { UnreadPapersNote } from '@/components/notices/cases/UnreadPapers';
import { useAuth } from '@/contexts/AuthContext';
import {
  caseHref, caseLabel, loadCase, loadCaseItems, loadKeyDates, markCaseSeen, trackDef, useCaseChain, useCaseOverview, type CaseOverview, type OverviewKey, type Track,
} from '@/lib/noticeCases';
import { fmtDate, fmtFy, fmtInr, plural } from '@/lib/noticeFormat';
import { cn } from '@/lib/utils';
import { refundIndexKey, useRefundIndex } from '@/components/notices/reports/ledgerData';
import { RefundWhenChip } from '@/components/notices/reports/RefundBits';
import { appealOfPaper, appealViewHref, appealsShown, useCaseAppeals } from '@/lib/noticeAppeals';
import { useDevice } from '@/lib/device';
import { NoticeCasePhone } from '@/pages/phone/notices/NoticeCasePhone';

type LitField = { key: OverviewKey; label: string; fmt?: (v: string) => string; mono?: boolean; big?: boolean };
/** The facts in three groups (27 October 2026): what is disputed, the money, who is dealing with it. */
const LIT_GROUPS: { title: string; fields: LitField[] }[] = [
  { title: 'The dispute', fields: [
    { key: 'section_of_law', label: 'Section' },
    { key: 'financial_year', label: 'Financial year', fmt: fmtFy },
    { key: 'period_from', label: 'Tax period from', fmt: fmtDate },
    { key: 'period_to', label: 'Tax period to', fmt: fmtDate },
  ] },
  { title: 'The money', fields: [
    { key: 'amount_of_demand', label: 'Amount of demand', fmt: (v) => fmtInr(Number(v)), big: true },
  ] },
  { title: 'The department', fields: [
    { key: 'officer', label: 'Officer' },
    { key: 'din', label: 'DIN', mono: true },
  ] },
];

const FactRow: React.FC<{ f: LitField; ov: CaseOverview | undefined }> = ({ f, ov }) => {
  const v = ov?.fields[f.key];
  if (!v) return null;
  const value = f.fmt ? f.fmt(v.value) : v.value;
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{f.label}</dt>
      <dd className={cn('break-words font-semibold', f.big ? 'text-lg tabular-nums' : 'text-[15px]', f.mono && 'break-all font-mono text-sm')}
        title={`${v.source === 'ai' ? 'Read by the AI from ' : 'From '}${v.label || 'the case'}`}>
        {value}
        {v.source === 'ai' && <Sparkles className="ml-1 inline h-3.5 w-3.5 align-baseline text-primary/60" aria-label="read by the AI" />}
      </dd>
      {f.key === 'officer' && <dd><OfficerContact name={v.value} /></dd>}
    </div>
  );
};

/**
 * A notice or demand's facts, each from the case's notices or what the AI read
 * in its documents, grouped in the page's side rail. The reply due date and
 * the hearing are said once, in the header, so they are not repeated here, and
 * a fact we do not hold is left out rather than shown as a dash.
 */
export const CaseFactsGrid: React.FC<{ ov: CaseOverview | undefined; exposure?: number | null }> = ({ ov, exposure }) => {
  const groups = LIT_GROUPS.map((g) => ({ ...g, fields: g.fields.filter((f) => ov?.fields[f.key]) }));
  const hasExposure = Number(exposure) > 0;
  if (!groups.some((g) => g.fields.length) && !hasExposure) return <p className="text-sm text-muted-foreground">Nothing read yet: the facts fill in as the AI reads the case's documents.</p>;
  return (
    <div className="divide-y">
      {groups.map((g) => (g.fields.length || (g.title === 'The money' && hasExposure)) ? (
        <div key={g.title} className="py-2.5 first:pt-0 last:pb-0">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</div>
          <dl className="grid grid-cols-1 gap-y-2.5">
            {g.fields.map((f) => <FactRow key={f.key} f={f} ov={ov} />)}
            {g.title === 'The money' && hasExposure && (
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs text-muted-foreground">Open exposure</dt>
                <dd className="text-lg font-semibold tabular-nums text-destructive-strong">{fmtInr(Number(exposure))}</dd>
              </div>
            )}
          </dl>
        </div>
      ) : null)}
    </div>
  );
};

const NoticeCaseDesktop: React.FC = () => {
  const { clientId = '', caseKey: rawKey = '' } = useParams();
  const caseKey = decodeURIComponent(rawKey);
  const { isStaffRole, user } = useAuth();
  const qc = useQueryClient();
  const c = useQuery({ queryKey: ['notice-case', clientId, caseKey], queryFn: () => loadCase(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const items = useQuery({ queryKey: ['notice-case-items', clientId, caseKey], queryFn: () => loadCaseItems(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const keyDates = useQuery({ queryKey: ['notice-case-key-dates', clientId, caseKey], queryFn: () => loadKeyDates(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const ov = useCaseOverview(clientId, caseKey);
  const refunds = useRefundIndex(clientId, c.data?.track === 'refund');
  const chain = useCaseChain(clientId, c.data?.case_key ?? null);
  const marked = useRef(false);
  // The case's admin doors (Reopen; Hide, handled elsewhere; Close for good) go in the header's More menu.
  const admin = useCaseAdminActions(clientId, (c.data?.case_key as string | undefined) ?? caseKey, !!c.data?.is_open);
  // A chain of linked cases is seen whole, or one case alone (?part=<its case>).
  const [sp, setSp] = useSearchParams();
  const members = useMemo(() => chain.data?.members ?? [], [chain.data]);
  const part = members.length > 1 && members.some((m) => m.case_key === sp.get('part')) ? sp.get('part') : null;
  const setPart = (k: string | null) => {
    const n = new URLSearchParams(sp);
    if (k) n.set('part', k); else n.delete('part');
    setSp(n, { replace: true });
  };
  // The timeline reads oldest first, the story of the case (?order=newest turns it).
  const order: 'oldest' | 'newest' = sp.get('order') === 'newest' ? 'newest' : 'oldest';
  const setOrder = (o: 'oldest' | 'newest') => {
    const n = new URLSearchParams(sp);
    if (o === 'newest') n.set('order', o); else n.delete('order');
    setSp(n, { replace: true });
  };
  // Papers (the timeline) or the portal's own case folder (?view=portal; the old case folder page lands here).
  const view: 'papers' | 'portal' = sp.get('view') === 'portal' ? 'portal' : 'papers';
  const setView = (v: 'papers' | 'portal') => {
    const n = new URLSearchParams(sp);
    if (v === 'portal') n.set('view', v); else n.delete('view');
    setSp(n, { replace: true });
  };
  // 20261025180000: a case under appeal has two views, the case and its appeal (?side=appeal).
  const appealsAll = useCaseAppeals(clientId, c.data?.case_key ?? null);
  const appeals = useMemo(() => appealsShown(appealsAll.data), [appealsAll.data]);
  const side: 'case' | 'appeal' = sp.get('side') === 'appeal' && appeals.length > 0 ? 'appeal' : 'case';
  const setSide = (v: 'case' | 'appeal', appealKey?: string) => {
    const n = new URLSearchParams(sp);
    if (v === 'appeal') n.set('side', v); else n.delete('side');
    if (appealKey) n.set('appeal', appealKey);
    setSp(n, { replace: true });
  };
  // The appeal picked when the case has more than one (?appeal=<the order's reference>).
  const setAppeal = (k: string) => {
    const n = new URLSearchParams(sp);
    n.set('appeal', k);
    setSp(n, { replace: true });
  };
  // The notice the case was opened from (a list's row), marked on the timeline.
  const focusId = sp.get('notice');
  const partOf = useMemo(() => {
    if (members.length < 2) return undefined;
    const names = new Map(members.map((m) => [m.case_key, caseLabel(m).split(' · ')[0] + (m.case_id ? ` ${m.case_id}` : '')]));
    return (k: string | null | undefined) => (k ? names.get(k) ?? null : null);
  }, [members]);

  // Opening the case is seeing what came in: mark it once the items are on screen.
  useEffect(() => {
    if (marked.current || !items.data || !c.data) return;
    marked.current = true;
    markCaseSeen(clientId, caseKey, user?.firstName ?? null)
      .then(() => {
        qc.invalidateQueries({ queryKey: ['notice-cases'] });
        qc.invalidateQueries({ queryKey: ['notice-case-counts'] });
      })
      .catch(() => { /* the badge stays until the next visit */ });
  }, [items.data, c.data, clientId, caseKey, user, qc]);

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;
  // A refund is not a case (the firm, 27 October 2026): a chain of refunds alone
  // opens the refund page of the one asked for. A chain holding an appeal is
  // litigation and stays a case; ?part= still shows one refund inside it.
  if (c.data?.track === 'refund' && !sp.get('part')) {
    const arn = caseKey.startsWith('N:') ? c.data.case_id : caseKey;
    // The refund page carries the appeal against its order (28 October 2026): ?side=appeal goes with it.
    const refund = arn ? `/refunds/${clientId}/${encodeURIComponent(arn)}` : null;
    if (refund) return <Navigate to={sp.get('side') === 'appeal' ? appealViewHref(refund, sp.get('appeal')) : refund} replace />;
  }

  const r = c.data;
  const crumbsFor = (track: Track, title?: React.ReactNode) => [
    { label: `Cases · ${trackDef(track).label}`, to: `/notices-cases?kind=${track}` },
    ...(r ? [{ label: r.client_name ?? 'Client', to: `/notices-company/${clientId}` }] : []),
    { label: title ?? 'Case' },
  ];
  if (c.isLoading) {
    return (
      <NoticesShell section="Case" record clientId={clientId} crumbs={crumbsFor('litigation')}>
        <Skeleton className="h-8 w-96 max-w-full" /><Skeleton className="h-28 w-full" /><Skeleton className="h-96 w-full" />
      </NoticesShell>
    );
  }
  if (c.isLoadingError || !r) {
    // A portal case folder with no notice on record still has its portal view.
    return (
      <NoticesShell section="Case" record clientId={clientId} crumbs={crumbsFor('litigation', <span className="font-mono">{caseKey}</span>)}>
        <Note tone={c.isLoadingError ? 'warn' : 'info'}>{c.isLoadingError ? `Couldn't load the case: ${c.error instanceof Error ? c.error.message : String(c.error)}` : 'No notice of this case is on record (or all its notices are hidden or closed out of the module). What the portal holds for it is below.'}</Note>
        {!c.isLoadingError && <SectionCard title="Portal case folder"><CasePortalView clientId={clientId} caseId={caseKey} /></SectionCard>}
      </NoticesShell>
    );
  }
  const track = (r.track ?? 'litigation') as Track;
  const forms = r.forms ?? [];
  const newCount = (items.data ?? []).filter((i) => i.is_new).length;
  const shownItems = part ? (items.data ?? []).filter((i) => i.own_key === part) : items.data ?? [];
  const shownDates = part ? (keyDates.data ?? []).filter((k) => k.own_key === part) : keyDates.data ?? [];
  const upcoming = shownDates.filter((k) => k.upcoming).length;
  const partMember = part ? members.find((m) => m.case_key === part) : undefined;
  const linked = members.length > 1;
  // The portal view reads one portal case folder: the case shown alone, else the case itself.
  const portalCaseId = (partMember ? partMember.case_id : r.case_id) ?? null;
  const fys = r.financial_years ? r.financial_years.split(', ').map(fmtFy).filter(Boolean).join(', ') : '';
  // An appeal's own papers (its APL-01, APL-02, hearing notices) are worked on the Appeal view, not their notice pages.
  const workLink = (it: { id: string; own_key?: string | null }) => {
    const a = appealOfPaper(appeals, it.own_key);
    return a ? { to: appealViewHref(caseHref(clientId, r.case_key as string), a.appeal_key), label: 'Open in the appeal' } : { to: `/notices/${it.id}`, label: 'Work on it' };
  };
  const chainPanel = <CaseChainPanel clientId={clientId} caseKey={r.case_key as string} part={part} onPart={setPart} track={track} />;

  return (
    <NoticesShell section="Case" record clientId={clientId} crumbs={crumbsFor(track, r.form_code ?? (r.case_key === 'REG' ? 'Registration' : 'Case'))}>
      {/* v3 (19 Dec 2026, boards NtCase / NtCaseAppeal): Case | Appeal are the page's own tabs on the header row, so
          the old Work on the appeal button left; one primary (the latest notice, on the Case side); the admin doors
          sit in More, Close for good last in red. */}
      <RecordHeader icon={<Scale />}
        title={<>{r.form_code ? `${r.form_code} · ` : ''}{r.title}</>}
        sub={<>
          {r.case_id ? <>Case <span className="font-mono">{r.case_id}</span> · </> : r.case_key === 'REG' ? 'All registration correspondence · ' : null}
          {track === 'litigation' && fys ? `FY ${fys} · ` : ''}
          {plural(r.notices ?? 0, 'notice')}{r.documents ? `, ${plural(r.documents, 'document')}` : ''}
          {r.first_issue_date ? ` · since ${fmtDate(r.first_issue_date)}` : ''}
        </>}
        tabs={appeals.length > 0 ? (
          <HeaderSeg label="The case or its appeal" value={side} onChange={(v) => setSide(v)}
            options={[['case', 'Case'], ['appeal', <><Gavel className="h-3.5 w-3.5" aria-hidden /> {appeals.some((a) => a.status === 'filed') ? 'Appeal' : 'Prepare appeal'}</>]]} />
        ) : undefined}
        actions={<>
          {track !== 'refund' && (
            <CaseFilePdfButton clientId={clientId} caseKey={r.case_key as string}
              appealKey={side === 'appeal' ? (sp.get('appeal') ?? appeals[0]?.appeal_key ?? null) : null} />
          )}
          {track === 'refund' && r.case_id && (
            <Button size="sm" variant="outline" className={WS_BTN} asChild>
              <Link to={`/refunds/${clientId}/${encodeURIComponent(r.case_id)}`}>Refund page</Link>
            </Button>
          )}
          <MoreMenu items={admin.items} label="More case actions" className="h-8 w-8" />
          {/* The latest notice stays a click away; without an appeal, Work on it opens the notice (an open case). */}
          {r.lead_notice_id && side === 'case' && (
            <Button size="sm" className={WS_BTN} asChild>
              <Link to={`/notices/${r.lead_notice_id}`}><FileText className="h-3.5 w-3.5" aria-hidden />{appeals.length === 0 && r.is_open ? 'Work on it' : 'Open the latest notice'}{appeals.length > 0 ? null : <ArrowRight className="h-3.5 w-3.5" aria-hidden />}</Link>
            </Button>
          )}
        </>} />
      {admin.dialog}

      <StatusStrip cells={[
        { label: 'Where it stands', children: <>
          {track === 'refund' && <RefundWhenChip r={refunds.get(refundIndexKey(clientId, r.case_id))} />}
          <WaitingChip r={r} long className="text-xs" />
          {r.is_open && <StageBadge stage={r.stage} className="text-xs" />}
        </> },
        { label: 'Next date', show: !!(r.is_open && r.next_due) || !!r.next_hearing, children: <>
          {r.is_open && r.next_due && (
            <Badge variant={r.is_overdue ? 'destructive' : r.is_due_in_7 ? 'warning' : 'secondary'} className="text-xs">
              {r.is_overdue ? 'Overdue' : 'Due'} {fmtDate(r.next_due)}
            </Badge>
          )}
          {r.next_hearing && <Badge variant="warning" className="text-xs">Hearing {fmtDate(r.next_hearing)}</Badge>}
        </> },
        { label: 'Owner', show: !!r.is_open, children: <OwnerChip name={r.assign_to} showName className="[&>span:last-child]:text-sm" /> },
        { label: 'Since you last opened it', show: newCount > 0, children: <Badge variant="info" className="text-xs">{newCount} new</Badge> },
      ]} />

      <UnreadPapersNote clientId={clientId} caseKey={r.case_key as string}
        what={side === 'appeal' ? 'The appeal drafts' : 'The overview, the advice and the drafts'} />

      {side === 'appeal' && <AppealWorkspace clientId={clientId} caseKey={r.case_key as string} appeals={appeals} all={appealsAll.data} clientName={r.client_name}
        items={items.data} keyDates={keyDates.data} selected={sp.get('appeal')} onSelect={setAppeal} />}

      {side === 'case' && <NextStepCard clientId={clientId} caseKey={r.case_key as string} track={track} form={r.form_code ?? null}
        overdue={!!r.is_overdue} open={!!r.is_open} />}

      <div className={cn('grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]', side === 'appeal' && 'hidden')}>
        <div className="min-w-0 space-y-3">
          {/* A chain changes how the timeline reads (the order, then its appeal), so it comes first. */}
          {linked && chainPanel}

          <SectionCard title={view === 'portal' ? 'Portal case folder' : 'Timeline'}
            info={view === 'portal'
              ? 'The case folder as the portal holds it: its status, outstanding recovery, every item with each field the portal returned, and the portal\'s own grouping.'
              : 'Every notice, reply, application and order of the case, and the dates the law attaches to them: the time to appeal, the pre-deposit, hearings and adjournments, replies due, and the windows to pay and close with a reduced penalty. Work on a notice with its Work on it link.'}
            description={view === 'portal' ? (portalCaseId ? <span className="font-mono">{portalCaseId}</span> : undefined)
              : items.data ? `${shownItems.length} papers, ${plural(shownDates.length, 'key date')}${upcoming ? ` (${upcoming} upcoming)` : ''}${newCount ? ` · ${newCount} new` : ''}` : undefined}
            actions={<div className="flex flex-wrap items-center gap-2">
              {part && (
                <button type="button" onClick={() => setPart(null)} className="rounded-full border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20">
                  {partMember ? caseLabel(partMember).split(' · ')[0] : 'One case'} only · show all {members.length}
                </button>
              )}
              {view === 'papers' && (
                <Toggle label="Order of the timeline" value={order} onChange={setOrder}
                  options={[['oldest', 'Oldest first'], ['newest', 'Newest first']]} />
              )}
              {portalCaseId && (
                <Toggle label="Papers or the portal's folder" value={view} onChange={setView}
                  options={[['papers', 'Papers'], ['portal', 'Portal view']]} />
              )}
            </div>}>
            {view === 'portal' && portalCaseId ? <CasePortalView clientId={clientId} caseId={portalCaseId} />
              : items.isLoadingError ? <Note tone="warn">Couldn't load the correspondence: {items.error instanceof Error ? items.error.message : String(items.error)}</Note>
              : items.isLoading ? <Skeleton className="h-64 w-full" />
              : <CaseTimeline items={shownItems} keyDates={shownDates} partOf={part ? undefined : partOf} order={order} focusId={focusId} workLink={workLink} />}
          </SectionCard>

          {!linked && chainPanel}
        </div>

        <aside className="min-w-0 space-y-3 lg:sticky lg:top-3" aria-label="Facts of the case">
          {track === 'litigation' ? (
            <SectionCard title="Facts"
              description={(ov.data?.reading?.queued ?? 0) > 0
                ? <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> AI reading {ov.data?.reading?.queued} documents</span>
                : ov.data?.reading?.documents ? `AI read ${ov.data.reading.done} of ${ov.data.reading.documents} documents` : undefined}>
              {ov.isLoading ? <Skeleton className="h-40 w-full" /> : <CaseFactsGrid ov={ov.data} exposure={Number(r.exposure) || null} />}
            </SectionCard>
          ) : (
            <KindFacts track={track} overview={ov.data} loading={ov.isLoading} forms={forms} rail
              notice={{ form_label: r.form_label, issue_date: r.last_issue_date, reference_number: r.reference_number, financial_year: r.financial_year }} />
          )}
        </aside>
      </div>
    </NoticesShell>
  );
};

/** A two-way switch in a card's header. */
function Toggle<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="inline-flex rounded-md border bg-card p-0.5" role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={cn('rounded px-2.5 py-1 text-xs font-medium', value === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>
          {text}
        </button>
      ))}
    </div>
  );
}

const NoticeCasePage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <NoticeCasePhone /> : <NoticeCaseDesktop />;
};

export default NoticeCasePage;

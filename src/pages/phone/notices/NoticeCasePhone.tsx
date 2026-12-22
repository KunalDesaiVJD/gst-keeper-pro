// One case on the phone (boards PNaCases screens 2-3 and PNaAppeal): the AI's
// "What to do now" under the title, the facts as key/value, then Overview,
// Timeline and Papers as a switch; an appeal is a row into its own view
// (?side=appeal), where it stands, its road, its three drafts (read, edit,
// save, mark final, and ask the AI: Edge Functions, not the portal) and the
// pre-deposit. Every document opens by its /d/ link. Same loads as the
// desktop page (loadCase, loadCaseItems, loadKeyDates, useCaseOverview,
// useCaseAppeals, loadAppealDrafts).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronRight, FileText, Gavel, Lock, MoreHorizontal, Paperclip, Sparkles } from 'lucide-react';
import {
  ActionBar, ActionSheet, DecisionSheet, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, type SheetGroup,
} from '@/components/phone';
import { useHeld } from '@/lib/live/useHeld';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { useAuth } from '@/contexts/AuthContext';
import {
  closeCase, excludeCase, loadCase, loadCaseItems, loadKeyDates, markCaseSeen, reopenCase, trackDef, useCaseOverview, waitingOf,
  type CaseItem, type KeyDate, type Track,
} from '@/lib/noticeCases';
import { askCaseAdvice, useCaseAdvice, usualStep } from '@/lib/noticeAdvice';
import {
  APPEAL_DOCS, appealDocLabel, appealDocState, appealDraftsKey, appealOfPaper, appealPhase, appealsShown, appealViewHref, caseAppealsKey,
  loadAppealDrafts, saveAppealDraft, startAppealDraft, useCaseAppeals, type AppealDocType, type AppealDraft, type CaseAppeal,
} from '@/lib/noticeAppeals';
import { appealKeyDates, appealNext, appealPapers, appealSteps } from '@/lib/appealProgress';
import { istToday } from '@/lib/noticeFacts';
import { fmtDate, fmtFy, fmtInr, plural } from '@/lib/noticeFormat';
import { docHref } from '@/lib/docLinks';
import { cn } from '@/lib/utils';
import { DueTag, PhoneError, StageTag, Tag, TextSheet } from './parts';

type View = 'overview' | 'timeline' | 'papers';

const KEY_TONE: Record<KeyDate['tone'], 'destructive' | 'warning' | 'info' | 'success' | 'secondary'> = {
  danger: 'destructive', warn: 'warning', info: 'info', ok: 'success', muted: 'secondary',
};

/** A paper's PDF and attachments, by their /d/ links. */
function paperLinks(it: CaseItem): { label: string; href: string }[] {
  const out: { label: string; href: string }[] = [];
  if (it.pdf_url) out.push({ label: `${it.label}.pdf`, href: docHref(it.pdf_url) });
  (it.attachments ?? []).forEach((a, i) => { if (a.url) out.push({ label: a.label || `Attachment ${i + 1}`, href: docHref(a.url) }); });
  return out;
}

const PaperRow: React.FC<{ it: CaseItem; focus?: boolean; onOpen?: () => void }> = ({ it, focus, onOpen }) => {
  const links = paperLinks(it);
  return (
    <li className={cn('flex flex-col gap-1 border-b border-border/60 px-4 py-3 last:border-b-0', focus && 'bg-primary/5')}>
      <div className="flex items-start gap-2">
        <span className="w-[74px] flex-none pt-0.5 text-[13px] tabular-nums text-muted-foreground">{it.date ? fmtDate(it.date) : 'No date'}</span>
        <button type="button" onClick={onOpen} disabled={!onOpen} className="min-w-0 flex-1 text-left">
          <span className="block text-[15px] font-semibold leading-5">{it.label}</span>
          <span className="block text-[13px] text-muted-foreground">
            {it.from === 'taxpayer' ? 'From us' : 'From the department'}{it.reference ? ` · ${it.reference}` : ''}
          </span>
          {it.ai?.summary ? <span className="mt-0.5 line-clamp-2 block text-[13px] text-foreground/80">{it.ai.summary}</span> : null}
        </button>
        {it.is_new ? <Tag tone="info">New</Tag> : null}
      </div>
      {links.length ? (
        <div className="ml-[82px] flex flex-wrap gap-1.5">
          {links.map((l) => (
            <a key={l.href + l.label} href={l.href} target="_blank" rel="noreferrer"
              className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[12px] font-medium text-primary">
              <Paperclip className="h-3.5 w-3.5 flex-none" aria-hidden /><span className="truncate">{l.label}</span>
            </a>
          ))}
        </div>
      ) : null}
    </li>
  );
};

const DateRow: React.FC<{ k: KeyDate }> = ({ k }) => (
  <li className="flex items-start gap-2 border-b border-border/60 px-4 py-3 last:border-b-0">
    <span className="w-[74px] flex-none pt-0.5 text-[13px] tabular-nums text-muted-foreground">{fmtDate(k.date)}</span>
    <span className="min-w-0 flex-1">
      <span className="block text-[15px] font-semibold leading-5">{k.title}</span>
      <span className="block text-[13px] text-muted-foreground">{[k.detail, k.law].filter(Boolean).join(' · ') || 'Date the law sets'}</span>
    </span>
    <Tag tone={KEY_TONE[k.tone] ?? 'secondary'}>{k.upcoming ? 'Coming' : k.tone === 'ok' ? 'Met' : k.tone === 'danger' ? 'Missed' : 'Date'}</Tag>
  </li>
);

export const NoticeCasePhone: React.FC = () => {
  const { clientId = '', caseKey: rawKey = '' } = useParams();
  const caseKey = decodeURIComponent(rawKey);
  useNoticesLive(clientId);
  const { user, can, canEditNoticeStatus } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const c = useQuery({ queryKey: ['notice-case', clientId, caseKey], queryFn: () => loadCase(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const items = useQuery({ queryKey: ['notice-case-items', clientId, caseKey], queryFn: () => loadCaseItems(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const keyDates = useQuery({ queryKey: ['notice-case-key-dates', clientId, caseKey], queryFn: () => loadKeyDates(clientId, caseKey), enabled: !!clientId && !!caseKey });
  const ov = useCaseOverview(clientId, caseKey);
  const advice = useCaseAdvice(clientId, c.data?.case_key ?? '');
  const appealsAll = useCaseAppeals(clientId, c.data?.case_key ?? null);
  const appeals = useMemo(() => appealsShown(appealsAll.data), [appealsAll.data]);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<null | 'close' | 'hide'>(null);
  const [asking, setAsking] = useState(false);
  const marked = useRef(false);
  const view: View = sp.get('tab') === 'timeline' || sp.get('tab') === 'papers' ? sp.get('tab') as View : 'overview';
  const setView = (v: View) => setSp((p) => { const n = new URLSearchParams(p); if (v === 'overview') n.delete('tab'); else n.set('tab', v); return n; }, { replace: true });
  const side = sp.get('side') === 'appeal' && appeals.length > 0 ? 'appeal' : 'case';
  const focusId = sp.get('notice');

  useEffect(() => {
    if (marked.current || !items.data || !c.data) return;
    marked.current = true;
    markCaseSeen(clientId, caseKey, user?.firstName ?? null)
      .then(() => { qc.invalidateQueries({ queryKey: ['notice-cases'] }); qc.invalidateQueries({ queryKey: ['notice-case-counts'] }); })
      .catch(() => undefined);
  }, [items.data, c.data, clientId, caseKey, user, qc]);

  const r = c.data;
  // A refund is not a case: its page is the refund's (as the desktop does).
  useEffect(() => {
    if (r?.track === 'refund' && !sp.get('part')) {
      const arn = caseKey.startsWith('N:') ? r.case_id : caseKey;
      if (arn) navigate(sp.get('side') === 'appeal' ? appealViewHref(`/refunds/${clientId}/${encodeURIComponent(arn)}`, sp.get('appeal')) : `/refunds/${clientId}/${encodeURIComponent(arn)}`, { replace: true });
    }
  }, [r, caseKey, clientId, navigate, sp]);

  if (c.isLoading) return <PhonePage title="Case" back="/notices-cases"><SkeletonList rows={6} /></PhonePage>;
  if (c.isLoadingError || !r) {
    return (
      <PhonePage title="Case" back="/notices-cases">
        {c.isLoadingError ? <PhoneError what="the case" error={c.error} onRetry={() => c.refetch()} />
          : <EmptyState title="No notice on record" body="All its notices may be hidden or closed out of the module. The portal's own folder for it is on the desktop." />}
      </PhonePage>
    );
  }

  if (side === 'appeal') {
    const pick = appeals.find((a) => a.appeal_key === sp.get('appeal')) ?? appeals[0];
    return <AppealPhone clientId={clientId} caseKey={r.case_key as string} clientName={r.client_name} appeal={pick} all={appealsAll.data ?? appeals}
      items={items.data ?? []} dates={keyDates.data ?? []} onBack={() => setSp((p) => { const n = new URLSearchParams(p); n.delete('side'); n.delete('appeal'); return n; }, { replace: true })} />;
  }

  const track = (r.track ?? 'litigation') as Track;
  const actor = user ? { id: user.id, firstName: user.firstName } : null;
  const w = waitingOf(r);
  const fys = r.financial_years ? r.financial_years.split(', ').map(fmtFy).filter(Boolean).join(', ') : '';
  const a = advice.data?.advice ?? null;
  const usual = usualStep(r.form_code, track, !!r.is_overdue);
  const f = ov.data?.fields ?? {};
  const papers = items.data ?? [];
  const dates = keyDates.data ?? [];
  const timeline = [
    ...papers.map((it) => ({ d: it.date ?? '', it })),
    ...dates.map((k) => ({ d: k.date, k })),
  ].sort((x, y) => (y.d || '').localeCompare(x.d || ''));
  const docsCount = papers.reduce((s, it) => s + paperLinks(it).length, 0);
  const openPaper = (it: CaseItem) => {
    const ap = appealOfPaper(appeals, it.own_key);
    if (ap) setSp((p) => { const n = new URLSearchParams(p); n.set('side', 'appeal'); n.set('appeal', ap.appeal_key); return n; }, { replace: true });
    else if (it.kind === 'notice') navigate(`/notices/${it.id}`);
  };
  const ask = async () => {
    setAsking(true);
    const res = await askCaseAdvice(clientId, r.case_key as string, user?.firstName ?? null);
    setAsking(false);
    if (res.error) toast.error(res.error); else toast.success('Asked the assistant; its advice comes in about half a minute.');
    advice.refetch();
  };
  const canCases = can('manage_notice_cases');
  const groups: SheetGroup[] = [
    { key: 'go', items: [
      ...(r.lead_notice_id ? [{ key: 'notice', label: 'Open the latest notice', icon: <FileText className="h-5 w-5" />, onSelect: () => navigate(`/notices/${r.lead_notice_id}`) }] : []),
      { key: 'client', label: `All of ${r.client_name ?? 'this client'}`, onSelect: () => navigate(`/notices-company/${clientId}`) },
      { key: 'ai', label: 'Ask the AI again', icon: <Sparkles className="h-5 w-5" />, onSelect: () => void ask(), disabled: asking },
    ] },
    ...(canCases ? [{ key: 'admin', label: 'Case', items: r.is_open ? [
      { key: 'hide', label: 'Hide: handled elsewhere', onSelect: () => setDialog('hide'), destructive: true },
      { key: 'close', label: 'Close the case for good', onSelect: () => setDialog('close'), destructive: true },
    ] : [{ key: 'reopen', label: 'Reopen the case', onSelect: () => actor && void reopenCase(clientId, r.case_key as string, actor).then(() => { toast.success('Reopened'); c.refetch(); }).catch((e) => toast.error(String(e instanceof Error ? e.message : e))) }] }] : []),
  ];

  return (
    <PhonePage title="Case" back={`/notices-cases${track !== 'litigation' ? `?kind=${track}` : ''}`}
      action={<button type="button" aria-label="More actions" onClick={() => setMenu(true)} className="flex h-11 w-11 items-center justify-center text-primary"><MoreHorizontal className="h-5 w-5" /></button>}
      actionBar={r.lead_notice_id && r.is_open && canEditNoticeStatus() ? (
        <ActionBar
          primary={appeals.length ? { label: appeals.some((x) => x.status === 'filed') ? 'Open the appeal' : 'Prepare the appeal', icon: <Gavel className="h-4 w-4" />, onClick: () => setSp((p) => { const n = new URLSearchParams(p); n.set('side', 'appeal'); return n; }, { replace: true }) }
            : { label: 'Work on it', onClick: () => navigate(`/notices/${r.lead_notice_id}`) }} />
      ) : undefined}>
      <header className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">{[r.form_code, trackDef(track).label, fys ? `FY ${fys}` : null].filter(Boolean).join(' · ')}</p>
        <h2 className="font-heading text-[22px] font-semibold leading-7">{r.title || r.form_label || 'Case'}</h2>
        <p className="text-[13px] text-muted-foreground">{r.client_name}{r.case_id ? ` · ${r.case_id}` : ''}</p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <Tag tone={w === 'closed' ? 'secondary' : w === 'department' ? 'info' : 'warning'}>{w === 'closed' ? 'Closed' : w === 'department' ? 'With the department' : 'With us'}</Tag>
          {r.is_open && r.next_due ? <DueTag iso={r.next_due} today={r.today_ist} /> : null}
          {r.next_hearing ? <Tag tone="warning">Hearing {fmtDate(r.next_hearing)}</Tag> : null}
          {r.is_open ? <StageTag stage={r.stage} /> : null}
        </div>
      </header>

      {r.is_open ? (
        <section className="rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-primary"><Sparkles className="h-4 w-4" aria-hidden /> What to do now
            <span className="ml-auto text-xs font-normal text-muted-foreground">{a ? 'AI' : advice.data?.status === 'running' || advice.data?.status === 'queued' ? 'AI is reading' : 'The usual step'}</span></div>
          <p className="mt-1 text-[15px] font-semibold leading-snug">{a?.headline ?? usual.headline}</p>
          <p className="mt-0.5 text-[13px] text-foreground/80">{a?.situation || usual.detail}</p>
          {a?.steps?.length ? (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px]">
              {a.steps.slice(0, 4).map((s, i) => <li key={i}><b className="font-semibold">{s.action}</b>{s.by ? ` · by ${s.by}` : ''}</li>)}
            </ol>
          ) : null}
        </section>
      ) : null}

      <Segmented label="Case view" value={view} onChange={setView}
        options={[{ key: 'overview', label: 'Overview' }, { key: 'timeline', label: `Timeline ${timeline.length || ''}` }, { key: 'papers', label: `Papers ${docsCount || ''}` }]} />

      {view === 'overview' ? (
        <>
          <KeyValueCard rows={[
            ...(f.amount_of_demand ? [{ label: 'Demand', value: fmtInr(Number(f.amount_of_demand.value)), numeric: true }] : []),
            ...(Number(r.exposure) > 0 ? [{ label: 'Open exposure', value: fmtInr(Number(r.exposure)), numeric: true }] : []),
            ...(f.section_of_law ? [{ label: 'Section', value: f.section_of_law.value }] : []),
            ...(f.financial_year ? [{ label: 'Financial year', value: fmtFy(f.financial_year.value) }] : []),
            ...(f.officer ? [{ label: 'Officer', value: f.officer.value }] : []),
            ...(f.din ? [{ label: 'DIN', value: <span className="font-mono text-[13px]">{f.din.value}</span> }] : []),
            { label: 'Owner', value: r.assign_to ?? 'No owner' },
            { label: 'Papers', value: `${plural(r.notices ?? 0, 'notice')}${r.documents ? `, ${plural(r.documents, 'document')}` : ''}` },
          ]} note={ov.data?.reading?.documents ? `AI read ${ov.data.reading.done} of ${ov.data.reading.documents} documents` : undefined} />
          {appeals.length ? (
            <ListGroup label="Appeal">
              {appeals.map((ap) => (
                <ListRow key={ap.appeal_key} leading={<Gavel className="h-5 w-5 text-primary" />}
                  title={ap.status === 'filed' ? `Appeal filed${ap.filed_on ? ` ${fmtDate(ap.filed_on)}` : ''}` : 'Appeal to prepare'}
                  sub={`Against ${ap.order_form ?? 'the order'}${ap.order_date ? ` of ${fmtDate(ap.order_date)}` : ''}${ap.status !== 'filed' && ap.last_day ? ` · file by ${fmtDate(ap.last_day)}` : ''}`}
                  onClick={() => setSp((p) => { const n = new URLSearchParams(p); n.set('side', 'appeal'); n.set('appeal', ap.appeal_key); return n; }, { replace: true })} />
              ))}
            </ListGroup>
          ) : null}
          {dates.filter((k) => k.upcoming).length ? (
            <ListGroup label="Coming up"><ul>{dates.filter((k) => k.upcoming).slice(0, 4).map((k, i) => <DateRow key={i} k={k} />)}</ul></ListGroup>
          ) : null}
        </>
      ) : view === 'timeline' ? (
        items.isLoadingError ? <PhoneError what="the timeline" error={items.error} onRetry={() => items.refetch()} />
          : items.isLoading ? <SkeletonList rows={5} />
          : !timeline.length ? <EmptyState title="Nothing on the timeline" />
          : (
            <ListGroup label="Newest first">
              <ul>
                {timeline.map((t, i) => ('it' in t && t.it
                  ? <PaperRow key={`p${i}`} it={t.it} focus={t.it.id === focusId} onOpen={() => openPaper(t.it)} />
                  : <DateRow key={`k${i}`} k={(t as { k: KeyDate }).k} />))}
              </ul>
            </ListGroup>
          )
      ) : (
        !docsCount ? <EmptyState title="No documents" body="No PDF or attachment of this case is stored yet." /> : (
          <ListGroup label={`${docsCount} documents`}>
            {papers.flatMap((it) => paperLinks(it).map((l) => (
              <a key={`${it.id}${l.href}${l.label}`} href={l.href} target="_blank" rel="noreferrer"
                className="flex min-h-[60px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0 active:bg-muted">
                <FileText className="h-5 w-5 flex-none text-primary" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col leading-[18px]">
                  <span className="truncate text-[15px] font-semibold">{l.label}</span>
                  <span className="truncate text-[13px] text-muted-foreground">{it.label}{it.date ? ` · ${fmtDate(it.date)}` : ''}</span>
                </span>
                <ChevronRight className="h-[18px] w-[18px] text-muted-foreground" aria-hidden />
              </a>
            )))}
          </ListGroup>
        )
      )}

      <ActionSheet open={menu} onOpenChange={setMenu} title={r.client_name ?? 'Case'} groups={groups} />
      <TextSheet open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)} rows={2}
        title={dialog === 'close' ? 'Close the case for good' : 'Hide: handled elsewhere'}
        sub={dialog === 'close' ? 'It leaves every list; reopen it from its page.' : 'It leaves every list; bring it back under Notices · Settings.'}
        label="Reason" confirm={dialog === 'close' ? 'Close case' : 'Hide the case'}
        onSave={async (reason) => {
          if (!actor) return;
          try {
            if (dialog === 'close') await closeCase(clientId, r.case_key as string, reason, actor);
            else await excludeCase(clientId, r.case_key as string, true, reason, actor);
            toast.success(dialog === 'close' ? 'Case closed' : 'Hidden: handled elsewhere');
            qc.invalidateQueries({ queryKey: ['notice-cases'] });
            if (dialog === 'hide') navigate('/notices-cases'); else c.refetch();
          } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); throw e; }
        }} />
    </PhonePage>
  );
};

// ── The appeal's own view ──────────────────────────────────────────────────
const STEP_DOT: Record<string, string> = {
  done: 'border-success bg-success text-white', now: 'border-primary bg-primary/10 text-primary', later: 'border-border bg-card text-muted-foreground', missed: 'border-destructive bg-destructive text-white',
};

export const AppealPhone: React.FC<{
  clientId: string; caseKey: string; clientName: string | null; appeal: CaseAppeal; all: CaseAppeal[]; items: CaseItem[]; dates: KeyDate[]; onBack: () => void;
}> = ({ clientId, caseKey, clientName, appeal, all, items, dates, onBack }) => {
  const { user, can } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'road' | 'drafts' | 'papers' | 'pay'>('road');
  const [doc, setDoc] = useState<AppealDocType | null>(null);
  const today = istToday();
  const phase = appealPhase(appeal, all);
  const papers = appealPapers(appeal, items);
  const aDates = appealKeyDates(appeal, dates);
  const next = appealNext(appeal, phase, aDates, today);
  const steps = appealSteps(appeal, phase, papers, aDates, all, today);
  const drafts = useQuery({ queryKey: appealDraftsKey(clientId, appeal.appeal_key), queryFn: () => loadAppealDrafts(clientId, appeal.appeal_key) });
  const latestOf = (k: AppealDocType): AppealDraft | undefined => (drafts.data ?? []).find((d) => d.doc_type === k);
  const refresh = () => { qc.invalidateQueries({ queryKey: appealDraftsKey(clientId, appeal.appeal_key) }); qc.invalidateQueries({ queryKey: caseAppealsKey(clientId, caseKey) }); };
  const dep = aDates.find((k) => k.kind === 'predeposit');
  return (
    <PhonePage title="Appeal" back={true}
      action={<button type="button" aria-label="Back to the case" onClick={onBack} className="text-[13px] font-semibold text-primary">Case</button>}>
      <header className="flex flex-col gap-1">
        <p className="flex items-center gap-1 text-[13px] text-muted-foreground"><Gavel className="h-3.5 w-3.5" aria-hidden />
          {appeal.forum === 'tribunal' ? 'Tribunal appeal' : 'First appeal'} · against {appeal.order_form ?? 'the order'}{appeal.order_date ? ` of ${fmtDate(appeal.order_date)}` : ''}</p>
        <h2 className="font-heading text-[22px] font-semibold leading-7">{clientName}</h2>
        <div className="flex flex-wrap gap-1.5">
          <Tag tone={appeal.status === 'filed' ? 'info' : phase === 'time_over' ? 'destructive' : 'warning'}>
            {appeal.status === 'filed' ? 'Filed' : phase === 'late' ? 'Late: condonation' : phase === 'time_over' ? 'Time over' : 'To file'}</Tag>
          {next.due ? <DueTag iso={next.due} today={today} /> : null}
        </div>
      </header>
      <Segmented<'road' | 'drafts' | 'papers' | 'pay'> label="Appeal view" value={tab} onChange={setTab}
        options={[{ key: 'road', label: 'Road' }, { key: 'drafts', label: 'Drafts' }, { key: 'papers', label: `Papers ${papers.length || ''}` }, { key: 'pay', label: 'Pay' }]} />
      {tab === 'road' ? (
        <>
          <section className={cn('rounded-2xl px-4 py-3.5', next.tone === 'action' ? 'bg-primary text-primary-foreground' : 'border border-border/60 bg-card')}>
            <div className={cn('text-xs font-semibold uppercase tracking-wide', next.tone === 'action' ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
              {next.tone === 'done' ? 'Where it stands' : `Next step${next.due ? ` · by ${fmtDate(next.due)}` : ''}`}</div>
            <p className="mt-1 text-[17px] font-semibold leading-snug">{next.text}</p>
            {next.why ? <p className={cn('mt-1 text-[13px]', next.tone === 'action' ? 'text-primary-foreground/85' : 'text-muted-foreground')}>{next.why}</p> : null}
          </section>
          <ol className="rounded-2xl border border-border/60 bg-card px-4 py-2">
            {steps.map((s) => (
              <li key={s.key} className="flex items-start gap-3 border-b border-border/60 py-2.5 last:border-b-0">
                <span className={cn('mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full border-2', STEP_DOT[s.state])} aria-hidden>
                  {s.state === 'done' ? <Check className="h-3.5 w-3.5" /> : null}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-[15px] font-semibold', s.state === 'later' && 'text-muted-foreground')}>{s.label}</span>
                  {s.note ? <span className="block text-[13px] text-muted-foreground">{s.note}</span> : null}
                </span>
                <span className="flex-none text-[13px] tabular-nums text-muted-foreground">{s.date ? fmtDate(s.date) : ''}</span>
                <span className="sr-only">{s.state}</span>
              </li>
            ))}
          </ol>
        </>
      ) : tab === 'drafts' ? (
        drafts.isLoadingError ? <PhoneError what="the drafts" error={drafts.error} onRetry={() => drafts.refetch()} />
          : drafts.isLoading ? <SkeletonList rows={3} />
          : (
            <ListGroup label="Appeal papers">
              {APPEAL_DOCS.map((d) => {
                const st = appealDocState(d.key, phase);
                const l = latestOf(d.key);
                return (
                  <ListRow key={d.key} leading={st.open ? <FileText className="h-5 w-5 text-primary" /> : <Lock className="h-5 w-5 text-muted-foreground" />}
                    title={d.label} sub={l ? `v${l.version} · ${l.source === 'ai' ? 'AI' : l.author_name ?? 'staff'} · ${fmtDate(l.created_at)}` : st.open ? 'Not drafted yet' : st.why ?? ''}
                    trailing={<Tag tone={l?.status === 'final' ? 'success' : st.open ? 'warning' : 'secondary'}>{l?.status === 'final' ? 'Final' : st.open ? 'Draft' : 'Locked'}</Tag>}
                    onClick={() => setDoc(d.key)} />
                );
              })}
            </ListGroup>
          )
      ) : tab === 'papers' ? (
        !papers.length && !aDates.length ? <EmptyState title="No papers yet" /> : (
          <ListGroup label="Papers and dates of the appeal">
            <ul>
              {papers.map((it) => <PaperRow key={it.id} it={it} />)}
              {aDates.map((k, i) => <DateRow key={`d${i}`} k={k} />)}
            </ul>
          </ListGroup>
        )
      ) : (
        <>
          <KeyValueCard title="Pre-deposit" rows={[
            { label: 'Required', value: appeal.predeposit ? `${fmtInr(appeal.predeposit)}${appeal.predeposit_pct ? ` (${appeal.predeposit_pct}%)` : ''}` : 'Not on record', numeric: true },
            ...(appeal.disputed_tax ? [{ label: 'Tax in dispute', value: fmtInr(appeal.disputed_tax), numeric: true }] : []),
            ...(appeal.demand ? [{ label: 'Demand', value: fmtInr(appeal.demand), numeric: true }] : []),
            ...(dep ? [{ label: 'Status', value: dep.title }] : []),
            ...(appeal.arn ? [{ label: 'Appeal ARN', value: <span className="font-mono text-[13px]">{appeal.arn}</span> }] : []),
          ]} note="Read from the APL-01 record. A DRC-03 is paid on the portal; its record comes back by a pull on the desktop." />
        </>
      )}
      {doc ? <AppealDocSheet clientId={clientId} caseKey={caseKey} appeal={appeal} doc={doc} phase={phase}
        latest={latestOf(doc)} canDraft={can('draft_appeals')} actor={user?.firstName ?? null} onClose={() => setDoc(null)} onChanged={refresh} /> : null}
    </PhonePage>
  );
};

/** One appeal paper: read it, edit and save a version, mark it final, ask the AI. */
const AppealDocSheet: React.FC<{
  clientId: string; caseKey: string; appeal: CaseAppeal; doc: AppealDocType; phase: ReturnType<typeof appealPhase>;
  latest: AppealDraft | undefined; canDraft: boolean; actor: string | null; onClose: () => void; onChanged: () => void;
}> = ({ clientId, caseKey, appeal, doc, phase, latest, canDraft, actor, onClose, onChanged }) => {
  const st = appealDocState(doc, phase);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(latest?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [finalAsk, setFinalAsk] = useState(false);
  const [menu, setMenu] = useState(false);
  const writable = st.open && canDraft;
  // The version the person opened to edit or mark final; one saved meanwhile (a colleague, the AI) is shown for a choice.
  const [held, setHeld] = useHeld(editing || finalAsk, latest);
  const newer = !!latest && latest.version > (held?.version ?? 0);
  const save = async (status: 'draft' | 'final') => {
    setBusy(true);
    const r = await saveAppealDraft({ clientId, caseKey, appealKey: appeal.appeal_key, docType: doc, body: text, status, expectVersion: held?.version ?? 0, actor });
    setBusy(false);
    if (r.error) { toast.error(r.error); if (r.version) onChanged(); throw new Error(r.error); }
    toast.success(status === 'final' ? `Version ${r.version} saved as final.` : `Saved as version ${r.version}.`);
    setEditing(false);
    onChanged();
  };
  const askAi = async (mode: 'draft' | 'improve') => {
    setBusy(true);
    const r = await startAppealDraft({ clientId, caseKey, appealKey: appeal.appeal_key, docType: doc, mode, text: mode === 'improve' ? (latest?.body ?? text) : null, instructions: null, actor });
    setBusy(false);
    if (r.error) { toast.error(r.error); return; }
    toast.success(`The AI is drafting the ${appealDocLabel(doc).toLowerCase()}. It takes a minute or two; the new version shows here.`);
    onChanged();
  };
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background">
      <header className="flex h-12 flex-none items-center gap-2 border-b border-border bg-card px-1 pt-[env(safe-area-inset-top)]">
        <button type="button" onClick={editing ? () => { setEditing(false); setText(latest?.body ?? ''); } : onClose} className="h-11 px-3 text-[15px] font-medium text-primary">{editing ? 'Cancel' : 'Close'}</button>
        <h1 className="min-w-0 flex-1 truncate text-center text-[17px] font-semibold">{appealDocLabel(doc)}</h1>
        {editing ? (
          <button type="button" disabled={busy || newer || !text.trim()} onClick={() => void save('draft').catch(() => undefined)} className="h-11 px-3 text-[15px] font-semibold text-primary disabled:opacity-50">Save</button>
        ) : writable ? (
          <button type="button" aria-label="More actions" onClick={() => setMenu(true)} className="flex h-11 w-11 items-center justify-center text-primary"><MoreHorizontal className="h-5 w-5" /></button>
        ) : <span className="w-11" />}
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <p className="mb-2 text-[13px] text-muted-foreground">
          {latest ? `v${latest.version} · ${latest.status === 'final' ? 'Final' : 'Draft'} · ${latest.source === 'ai' ? 'AI' : latest.author_name ?? 'staff'} · ${fmtDate(latest.created_at)}` : 'Not drafted yet'}
          {!st.open && st.why ? ` · ${st.why}` : ''}{st.open && !canDraft ? ' · Drafting needs the duty Draft appeals.' : ''}
        </p>
        {editing && newer ? (
          <ChangedElsewhere className="mb-3" clash={{ who: latest?.source === 'ai' ? 'the AI' : latest?.author_name ?? null, fields: [] }} what={`Version ${latest?.version}`}
            onLatest={() => { setText(latest?.body ?? ''); setHeld(latest); }} onKeep={() => setHeld(latest)} />
        ) : null}
        {editing ? (
          <textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-[70dvh] w-full rounded-xl border border-input bg-card p-3 text-[15px] leading-6" aria-label={appealDocLabel(doc)} />
        ) : latest?.body ? (
          <article className="whitespace-pre-wrap rounded-xl border border-border/60 bg-card p-4 text-[15px] leading-6">{latest.body}</article>
        ) : <EmptyState title="Nothing drafted yet" body={writable ? 'Ask the AI to draft it from the case, or write it yourself.' : undefined} />}
      </div>
      {!editing && writable ? (
        <ActionBar overTabBar={false}
          secondary={{ label: 'Edit', onClick: () => { setText(latest?.body ?? ''); setEditing(true); } }}
          primary={{ label: latest ? 'Improve with AI' : 'Draft with AI', icon: <Sparkles className="h-4 w-4" />, busy, onClick: () => void askAi(latest ? 'improve' : 'draft') }} />
      ) : null}
      <ActionSheet open={menu} onOpenChange={setMenu} title={appealDocLabel(doc)} groups={[{ key: 'd', items: [
        ...(latest && latest.status !== 'final' ? [{ key: 'final', label: `Mark v${latest.version} final`, hint: 'Saves it as the final version', icon: <Check className="h-5 w-5" />, onSelect: () => { setText(latest.body ?? ''); setFinalAsk(true); } }] : []),
        { key: 'ai', label: 'Draft afresh with AI', icon: <Sparkles className="h-5 w-5" />, onSelect: () => void askAi('draft') },
      ] }]} />
      <DecisionSheet open={finalAsk} onOpenChange={setFinalAsk} title={`Mark v${held?.version ?? latest?.version ?? ''} final?`}
        summary="It is saved again as the final version of this paper." confirmLabel="Mark final" onConfirm={() => save('final')} />
    </div>
  );
};


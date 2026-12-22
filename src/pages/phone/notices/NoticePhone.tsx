// One notice on the phone (board PNaNotice): the amount leads the facts, the
// AI's reading is a short list with its source; Facts, Draft, Docs and
// Activity as a switch; one primary per stage in the bottom bar and the rest
// in one grouped sheet. The reply draft reads as the page it is; editing takes
// the whole screen, and the AI improves the selected paragraph and shows its
// version before anything is replaced (notice-ai, an Edge Function: not the
// portal). Uploading the reply to the GST portal is a push: desktop only.
// Writes go through the desktop's own functions (noticeWorkspace).
import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, Check, ChevronRight, FileText, History, MoreHorizontal, Paperclip, Sparkles } from 'lucide-react';
import {
  ActionBar, ActionSheet, DecisionSheet, DeskOnlyNote, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, Segmented, SkeletonList,
  type BarAction, type SheetItem,
} from '@/components/phone';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { useAuth } from '@/contexts/AuthContext';
import {
  NoticeHidden, NoticeNotFound, DRAFT_STALE, addComment, assignOwner, documentUrl, isOpenDraft, linkPayment, loadWorkspace, saveDraft, setDraftStatus, setStage, uploadDocument,
  type NoticeDraft, type Workspace,
} from '@/lib/noticeWorkspace';
import { askAssistant, assistOutput } from '@/lib/noticeAi';
import { nextActionDef, type StageKey } from '@/lib/noticeStages';
import { caseHref, caseKeyOf } from '@/lib/noticeCases';
import { draftEditable, draftingPhase } from '@/lib/noticeDrafting';
import { fmtDate, fmtDateTime, fmtFy, fmtInr, noticeTitle, sentenceCase } from '@/lib/noticeFormat';
import { docHref } from '@/lib/docLinks';
import { useLiveText } from '@/lib/live/useLiveText';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { versionAsk } from '@/components/notices/workspace/versionAck';
import { LogReplyDialog } from '@/components/notices/actions/LogReplyDialog';
import { HearingDialog } from '@/components/notices/actions/HearingDialog';
import { AskClientDialog } from '@/components/notices/workspace/AskClientDialog';
import { NoticeExcludeDialog } from '@/components/notices/NoticeExcludeDialog';
import type { NoticeRef } from '@/components/notices/actions/NoticeContext';
import { toEvent } from '@/components/notices/clients/caseFolder';
import { AssignSheet, DueTag, Field, FormSheet, PhoneError, StageSheet, StageTag, Tag, TextSheet, inputCls } from './parts';

type Tab = 'facts' | 'draft' | 'docs' | 'activity';
type Sheet = null | 'assign' | 'stage' | 'note' | 'reply' | 'hearing' | 'docs' | 'pay' | 'hide' | 'menu' | 'versions';

const DRAFT_STATUS: Record<string, { label: string; tone: 'secondary' | 'info' | 'warning' | 'success' | 'destructive' }> = {
  draft: { label: 'Draft', tone: 'secondary' }, in_review: { label: 'With partner', tone: 'warning' }, changes_requested: { label: 'Changes asked', tone: 'destructive' },
  approved: { label: 'Approved', tone: 'success' }, filed: { label: 'Filed', tone: 'info' }, superseded: { label: 'Superseded', tone: 'secondary' },
};

function toRef(ws: Workspace): NoticeRef {
  const f = ws.fact;
  const n = ws.notice;
  return {
    id: n.id, client_id: n.client_id, client_name: ws.client?.name ?? f.client_name, reference_number: n.reference_number,
    case_id: n.case_id, form_code: f.form_code, form_label: f.form_label, notice_type: n.notice_type, description: n.description,
    financial_year: n.financial_year, effective_due: f.effective_due, amount_of_demand: n.amount_of_demand, matter_id: n.matter_id,
    hearing_date: n.hearing_date, hearing_note: n.hearing_note, extended_due_date: n.extended_due_date, due_date: n.due_date,
  };
}

export const NoticePhone: React.FC = () => {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { user, canEditNoticeStatus, canApproveNoticeReplies, can } = useAuth();
  const q = useQuery({ queryKey: ['notice-workspace', id], queryFn: () => loadWorkspace(id), enabled: !!id, retry: (n, e) => !(e instanceof NoticeNotFound) && n < 2 });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [editing, setEditing] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [decide, setDecide] = useState<null | 'review' | 'approve' | 'back'>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const ws = q.data;
  useNoticesLive(ws?.notice.client_id);
  const tabParam = sp.get('tab');
  const tab: Tab = tabParam === 'draft' || tabParam === 'docs' || tabParam === 'activity' ? tabParam : 'facts';
  const setTab = (t: Tab) => setSp((p) => { const n = new URLSearchParams(p); n.set('tab', t); return n; }, { replace: true });
  const ref = useMemo(() => (ws ? toRef(ws) : null), [ws]);

  const reload = () => {
    qc.invalidateQueries({ queryKey: ['notice-workspace', id] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-cases'] });
  };

  if (q.isLoading) return <PhonePage title="Notice" back={true}><SkeletonList rows={6} /></PhonePage>;
  if (q.isLoadingError || !ws || !ref) {
    const hidden = q.error instanceof NoticeHidden ? q.error.formCode : null;
    return (
      <PhonePage title="Notice" back={true}>
        {hidden ? <EmptyState title={`${hidden} notices are hidden`} body="It stays on record; the type can be shown again under Notice types." />
          : q.error instanceof NoticeNotFound ? <EmptyState title="Not on record" body="It may have been removed by a portal sync, or the link is wrong." />
          : <PhoneError what="the notice" error={q.error} onRetry={() => q.refetch()} />}
      </PhonePage>
    );
  }

  const f = ws.fact;
  const n = ws.notice;
  const canEdit = canEditNoticeStatus();
  const closed = f.stage === 'closed';
  const phase = draftingPhase(f);
  const drafts = ws.drafts;
  const latest: NoticeDraft | null = drafts[0] ?? null;
  const shown = drafts.find((d) => d.version === version) ?? latest;
  const isLatest = !!shown && shown.id === latest?.id;
  const editable = canEdit && (draftEditable(phase) || !!latest) && (!latest || (isLatest && (shown?.status === 'draft' || shown?.status === 'changes_requested')));
  const actor = user ? { id: user.id, firstName: user.firstName } : null;
  const caseKey = caseKeyOf(n.case_id, f.category, n.id);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); reload(); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); throw e; }
  };
  const changeStage = (s: StageKey, reason?: string) => (actor ? run(() => setStage(n.id, s, actor, reason), s === 'closed' ? 'Closed' : 'Stage changed') : undefined);

  const docs = [
    ...(n.pdf_url ? [{ key: 'pdf', label: `${f.form_code ?? 'Notice'} PDF`, sub: n.issue_date ? fmtDate(n.issue_date) : 'The notice', href: docHref(n.pdf_url) }] : []),
    ...ws.documents.map((d) => ({ key: d.id, label: d.title ?? d.kind ?? 'Document', sub: `${d.uploaded_by_name ?? d.source ?? ''} · ${fmtDate(d.created_at)}`, href: docHref(documentUrl(d.storage_path) ?? '') })),
    ...ws.folder.flatMap((it) => {
      const ev = toEvent(it);
      return ev.attachments.map((x, i) => ({ key: `${it.id}-${i}`, label: x.label, sub: `${ev.title}${ev.date ? ` · ${fmtDate(ev.date)}` : ''}`, href: docHref(x.url) }));
    }),
  ].filter((d) => !!d.href);

  // One primary per stage.
  const key = f.next_action ?? null;
  const primary: BarAction | undefined = !canEdit ? undefined
    : closed ? { label: 'Reopen', onClick: () => void changeStage('triaged') }
    : !n.assign_to_user_id ? { label: 'Assign owner', onClick: () => setSheet('assign') }
    : latest?.status === 'in_review' && canApproveNoticeReplies() ? { label: 'Approve reply', icon: <Check className="h-4 w-4" />, onClick: () => setDecide('approve') }
    : latest && isOpen(latest) && tab === 'draft' ? { label: 'Send for review', onClick: () => setDecide('review') }
    : latest?.status === 'approved' ? { label: 'Log reply filed', onClick: () => setSheet('reply') }
    : key === 'chase_client' ? { label: 'Ask client', onClick: () => setSheet('docs') }
    : (key === 'write_draft' || key === 'start_work' || key === 'build_evidence') && draftEditable(phase) ? { label: latest ? 'Open the draft' : 'Write the reply', onClick: () => { setTab('draft'); if (!latest) setEditing(true); } }
    : key === 'prepare_hearing' ? { label: 'Fix a hearing', onClick: () => setSheet('hearing') }
    : { label: nextActionDef(key).label || 'Add a note', onClick: () => setSheet('note') };

  const items: SheetItem[] = canEdit ? [
    { key: 'assign', label: 'Assign owner', hint: `Now: ${n.assign_to ?? 'nobody'}`, onSelect: () => setSheet('assign') },
    { key: 'stage', label: 'Change stage', hint: `Now: ${f.stage ? f.stage.replace('_', ' ') : 'new'}`, onSelect: () => setSheet('stage') },
    { key: 'note', label: 'Add a note', onSelect: () => setSheet('note') },
    ...(!closed ? [
      { key: 'docs', label: 'Ask client for documents', onSelect: () => setSheet('docs') },
      { key: 'reply', label: 'Log reply filed', hint: 'With its ARN and date', onSelect: () => setSheet('reply') },
      { key: 'hearing', label: n.hearing_date ? 'Change hearing' : 'Fix a hearing', onSelect: () => setSheet('hearing') },
      { key: 'pay', label: 'Record a payment', hint: 'A DRC-03 or pre-deposit paid against it', onSelect: () => setSheet('pay') },
    ] : []),
    { key: 'upload', label: 'Add a document or photo', onSelect: () => fileRef.current?.click() },
  ] : [];
  const groups = [
    { key: 'work', items },
    { key: 'go', items: [{ key: 'case', label: 'Open the case', onSelect: () => navigate(`${caseHref(n.client_id, caseKey)}?notice=${n.id}`) }] },
    ...(can('manage_notice_cases') ? [{ key: 'hide', items: [{ key: 'hide', label: 'Not required (hide)', destructive: true, onSelect: () => setSheet('hide') }] }] : []),
  ];

  const onFile = async (file: File | undefined) => {
    if (!file || !actor) return;
    await run(() => uploadDocument(n, file, 'other', actor), 'Document added').catch(() => undefined);
  };

  if (editing) {
    return <DraftEditor key={n.id} ws={ws} latest={latest} onDone={() => { setEditing(false); reload(); }}
      save={async (body, asNew) => {
        if (!actor) return;
        const r = await saveDraft(n.id, body, latest, actor, asNew, versionAsk(confirm));
        if (!r) return;
        if (r.kind === 'stale') { toast.error(DRAFT_STALE); reload(); throw new Error('stale'); }
        toast.success(r.kind === 'created' && r.version !== latest?.version ? `Saved as v${r.version}` : 'Draft saved');
      }} />;
  }

  return (
    <PhonePage title="Notice" back={true}
      action={<button type="button" aria-label="More actions" onClick={() => setSheet('menu')} className="flex h-11 w-11 items-center justify-center text-primary"><MoreHorizontal className="h-5 w-5" /></button>}
      actionBar={primary ? <ActionBar primary={primary} secondary={canEdit && !closed && primary.label !== 'Ask client' ? { label: 'Ask client', onClick: () => setSheet('docs') } : undefined} /> : undefined}>
      <header className="flex flex-col gap-1">
        <p className="text-[13px] text-muted-foreground">{[f.form_code, f.form_label, n.financial_year ? `FY ${fmtFy(n.financial_year)}` : null].filter(Boolean).join(' · ')}</p>
        <h2 className="font-heading text-[22px] font-semibold leading-7">{noticeTitle(f)}</h2>
        <p className="text-[13px] text-muted-foreground">{ws.client?.name ?? f.client_name}{ws.client?.gstin ? ` · ${ws.client.gstin}` : ''}</p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {closed ? <Tag>Closed</Tag> : f.reply_date ? <Tag tone="success">Replied {fmtDate(f.reply_date)}</Tag>
            : f.response_need === 'none' ? <Tag>No reply needed</Tag> : <DueTag iso={f.effective_due} none="No due date" />}
          <StageTag stage={f.stage} />
          {latest ? <Tag tone={DRAFT_STATUS[latest.status]?.tone}>Draft v{latest.version} · {DRAFT_STATUS[latest.status]?.label ?? latest.status}</Tag> : null}
        </div>
      </header>
      <Segmented<Tab> label="Notice view" value={tab} onChange={setTab}
        options={[{ key: 'facts', label: 'Facts' }, { key: 'draft', label: 'Draft' }, { key: 'docs', label: `Docs ${docs.length || ''}` }, { key: 'activity', label: 'Activity' }]} />

      {tab === 'facts' ? (
        <>
          <KeyValueCard rows={[
            ...(Number(n.amount_of_demand) > 0 ? [{ label: 'Tax in question', value: fmtInr(Number(n.amount_of_demand)), numeric: true }] : []),
            ...(n.reference_number ? [{ label: 'Reference', value: <span className="font-mono text-[13px]">{n.reference_number}</span> }] : []),
            ...(n.issue_date ? [{ label: 'Issued', value: fmtDate(n.issue_date) }] : []),
            ...(f.effective_due ? [{ label: 'Reply by', value: `${fmtDate(f.effective_due)}${f.due_basis === 'extended' ? ' (extended)' : f.due_basis === 'computed' ? ' (computed)' : ''}` }] : []),
            ...(n.hearing_date ? [{ label: 'Hearing', value: fmtDate(n.hearing_date) }] : []),
            ...(n.issued_by ? [{ label: 'Officer', value: n.issued_by }] : []),
            { label: 'Owner', value: n.assign_to ?? 'No owner' },
            { label: 'Priority', value: f.effective_priority ?? 'Not set' },
          ]} note={n.description ? sentenceCase(n.description) : undefined} />
          {ws.issues.length ? (
            <ListGroup label={`Issues · ${ws.issues.length}`}>
              {ws.issues.map((i, k) => (
                <ListRow key={i.id} leading={<span className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-[13px] font-semibold">{k + 1}</span>}
                  title={i.title} sub={[Number(i.amount) ? fmtInr(Number(i.amount)) : null, i.detail].filter(Boolean).join(' · ') || undefined} />
              ))}
            </ListGroup>
          ) : null}
          {ws.requests.length ? (
            <ListGroup label="Asked of the client">
              {ws.requests.map((r) => (
                <ListRow key={r.id} title={r.item} sub={r.due_date ? `By ${fmtDate(r.due_date)}` : undefined}
                  trailing={<Tag tone={r.status === 'received' ? 'success' : r.status === 'waived' ? 'secondary' : 'warning'}>{r.status === 'received' ? 'Received' : r.status === 'waived' ? 'Waived' : 'Asked'}</Tag>} />
              ))}
            </ListGroup>
          ) : null}
          {ws.payments.length ? (
            <ListGroup label="Payments">
              {ws.payments.map((p) => (
                <ListRow key={p.id} title={fmtInr(Number(p.amount))} sub={`${p.kind === 'drc03' ? 'DRC-03' : p.kind === 'pre_deposit' ? 'Pre-deposit' : 'Other'}${p.drc03_arn ? ` · ${p.drc03_arn}` : ''}${p.paid_on ? ` · ${fmtDate(p.paid_on)}` : ''}`} />
              ))}
            </ListGroup>
          ) : null}
        </>
      ) : tab === 'draft' ? (
        !shown ? (
          <EmptyState title="No draft yet" body={draftEditable(phase) ? 'Write the reply here, or open a reply option on the desktop.' : 'No reply is drafted at this stage.'}
            action={editable && draftEditable(phase) ? <button type="button" onClick={() => setEditing(true)} className="h-11 rounded-xl bg-primary px-5 text-[15px] font-semibold text-primary-foreground">Write the reply</button> : undefined} />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="-mx-1 flex flex-1 gap-1.5 overflow-x-auto px-1 [scrollbar-width:none]">
                {drafts.slice(0, 6).map((d) => (
                  <button key={d.id} type="button" onClick={() => setVersion(d.version)} aria-pressed={d.id === shown.id}
                    className={`h-8 flex-none rounded-full border px-3 text-[13px] font-medium ${d.id === shown.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card'}`}>
                    v{d.version}{d.id === latest?.id ? ' · now' : ''}
                  </button>
                ))}
              </div>
              <History className="h-5 w-5 flex-none text-muted-foreground" aria-hidden />
            </div>
            <p className="text-[13px] text-muted-foreground">{DRAFT_STATUS[shown.status]?.label ?? shown.status} · {shown.author_name ?? 'staff'} · {fmtDateTime(shown.updated_at ?? shown.created_at)}</p>
            {shown.status === 'changes_requested' && shown.review_note ? <p className="rounded-xl border border-destructive/40 bg-card px-3.5 py-3 text-[13px]"><b>Sent back:</b> {shown.review_note}</p> : null}
            <article className="whitespace-pre-wrap rounded-2xl border border-border/60 bg-card p-4 text-[15px] leading-6 shadow-sm">{shown.body}</article>
            {editable && isLatest ? (
              <button type="button" onClick={() => setEditing(true)} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">Edit the draft</button>
            ) : null}
            {latest?.status === 'in_review' && canApproveNoticeReplies() ? (
              <button type="button" onClick={() => setDecide('back')} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold">Send back with a note</button>
            ) : latest?.status === 'in_review' ? <p className="text-[13px] text-muted-foreground">Waiting for a holder of the duty Approve notice replies.</p> : null}
            {latest?.status === 'approved' ? <DeskOnlyNote kind="push" fact="Upload the approved reply to the portal there, then log it filed here." /> : null}
          </>
        )
      ) : tab === 'docs' ? (
        <>
          {!docs.length ? <EmptyState title="No documents" body="The notice PDF and the case folder's papers show here once synced." /> : (
            <ListGroup label={`${docs.length} documents`}>
              {docs.map((d) => (
                <a key={d.key} href={d.href} target="_blank" rel="noreferrer" className="flex min-h-[60px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0 active:bg-muted">
                  <FileText className="h-5 w-5 flex-none text-primary" aria-hidden />
                  <span className="flex min-w-0 flex-1 flex-col leading-[18px]"><span className="truncate text-[15px] font-semibold">{d.label}</span><span className="truncate text-[13px] text-muted-foreground">{d.sub}</span></span>
                  <ChevronRight className="h-[18px] w-[18px] text-muted-foreground" aria-hidden />
                </a>
              ))}
            </ListGroup>
          )}
          {canEdit ? (
            <button type="button" onClick={() => fileRef.current?.click()} className="flex h-11 items-center justify-center gap-2 rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">
              <Camera className="h-4 w-4" aria-hidden /> Add a document or photo
            </button>
          ) : null}
        </>
      ) : (
        !ws.events.length ? <EmptyState title="Nothing yet" /> : (
          <ListGroup label="Activity">
            {ws.events.slice(0, 60).map((e) => {
              const v = (e.new_value ?? {}) as { text?: string };
              return <ListRow key={e.id} title={e.event_type === 'comment' ? (v.text ?? 'Note') : sentenceCase(e.event_type.replace(/_/g, ' '))}
                sub={`${e.actor_name ?? 'System'} · ${fmtDateTime(e.created_at)}`} />;
            })}
          </ListGroup>
        )
      )}

      <input ref={fileRef} type="file" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" className="hidden" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
      <ActionSheet open={sheet === 'menu'} onOpenChange={(o) => setSheet(o ? 'menu' : null)} title={noticeTitle(f)} groups={groups} />
      <AssignSheet open={sheet === 'assign'} onOpenChange={(o) => setSheet(o ? 'assign' : null)} currentOwnerId={n.assign_to_user_id} what={noticeTitle(f)}
        onAssign={(o) => (actor ? run(() => assignOwner(n.id, o, actor), o ? `Assigned to ${o.name}` : 'Unassigned') : undefined)} />
      <StageSheet open={sheet === 'stage'} onOpenChange={(o) => setSheet(o ? 'stage' : null)} value={f.stage} onChange={changeStage} />
      <TextSheet open={sheet === 'note'} onOpenChange={(o) => setSheet(o ? 'note' : null)} title="Add a note" label="Note" confirm="Save note"
        onSave={(t) => (actor ? run(() => addComment(n, t, actor), 'Note saved') : undefined)} />
      <PaySheet open={sheet === 'pay'} onOpenChange={(o) => setSheet(o ? 'pay' : null)} drc03={ws.drc03.map((d) => d.arn).filter((a): a is string => !!a)}
        onSave={(p) => (actor ? run(() => linkPayment(n.id, p, actor), 'Payment recorded') : undefined)} />
      <LogReplyDialog notice={ref} open={sheet === 'reply'} onOpenChange={(o) => setSheet(o ? 'reply' : null)} onDone={reload} />
      <HearingDialog notice={ref} open={sheet === 'hearing'} onOpenChange={(o) => setSheet(o ? 'hearing' : null)} onDone={reload} />
      <AskClientDialog notice={ref} clientEmail={ws.client?.email ?? null} issues={ws.issues} requests={ws.requests}
        open={sheet === 'docs'} onOpenChange={(o) => setSheet(o ? 'docs' : null)} onDone={reload} />
      <NoticeExcludeDialog noticeId={n.id} open={sheet === 'hide'} onOpenChange={(o) => setSheet(o ? 'hide' : null)} onDone={() => { qc.invalidateQueries(); navigate('/notices-all'); }} />
      <DecisionSheet open={decide === 'review'} onOpenChange={(o) => setDecide(o ? 'review' : null)} title={`Send v${latest?.version ?? ''} for review?`}
        summary="A holder of the duty Approve notice replies approves it or sends it back." confirmLabel="Send for review"
        onConfirm={() => (latest && actor ? run(() => setDraftStatus(latest, 'in_review', actor), 'Sent for partner review') : undefined)} />
      <DecisionSheet open={decide === 'approve'} onOpenChange={(o) => setDecide(o ? 'approve' : null)} title={`Approve v${latest?.version ?? ''}?`}
        summary={<>The reply can then be filed on the portal from the desktop and logged here.<span className="mt-2 block"><Link to="?tab=draft" className="font-semibold text-primary" onClick={() => setDecide(null)}>Read it first</Link></span></>}
        confirmLabel="Approve" onConfirm={() => (latest && actor ? run(() => setDraftStatus(latest, 'approved', actor), 'Draft approved') : undefined)} />
      <DecisionSheet open={decide === 'back'} onOpenChange={(o) => setDecide(o ? 'back' : null)} title="Send back for changes" reasonLabel="What to change" reasonRequired destructive
        confirmLabel="Send back" onConfirm={(note) => (latest && actor ? run(() => setDraftStatus(latest, 'changes_requested', actor, note), 'Sent back with your note') : undefined)} />
    </PhonePage>
  );
};

const isOpen = (d: NoticeDraft) => d.status === 'draft' || d.status === 'changes_requested';

/** Record a payment against the notice (a DRC-03 already pulled, or another). */
const PaySheet: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; drc03: string[];
  onSave: (p: { kind: 'drc03' | 'pre_deposit' | 'other'; drc03_arn: string | null; amount: number; paid_on: string | null; note: string | null }) => Promise<void> | void }> = ({ open, onOpenChange, drc03, onSave }) => {
  const [kind, setKind] = useState<'drc03' | 'pre_deposit' | 'other'>('drc03');
  const [arn, setArn] = useState('');
  const [amount, setAmount] = useState('');
  const [on, setOn] = useState('');
  const amt = Number(amount.replace(/,/g, ''));
  return (
    <FormSheet open={open} onOpenChange={onOpenChange} title="Record a payment" sub="Paid on the portal; this records it against the notice." confirm="Save payment"
      valid={amt > 0 && (kind !== 'drc03' || !!arn.trim())}
      onConfirm={() => onSave({ kind, drc03_arn: arn.trim() || null, amount: amt, paid_on: on || null, note: null })}>
      <Segmented<'drc03' | 'pre_deposit' | 'other'> label="Kind" value={kind} onChange={setKind} options={[{ key: 'drc03', label: 'DRC-03' }, { key: 'pre_deposit', label: 'Pre-deposit' }, { key: 'other', label: 'Other' }]} />
      <Field label="DRC-03 ARN">
        <input list="pay-arns" value={arn} onChange={(e) => setArn(e.target.value)} className={inputCls} />
        <datalist id="pay-arns">{drc03.map((a) => <option key={a} value={a} />)}</datalist>
      </Field>
      <Field label="Amount (₹)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} /></Field>
      <Field label="Paid on"><input type="date" value={on} onChange={(e) => setOn(e.target.value)} className={inputCls} /></Field>
    </FormSheet>
  );
};

/** The draft full-screen, with the AI improving the selected paragraph. A version saved by someone meanwhile never replaces the typing: the person chooses. */
const DraftEditor: React.FC<{ ws: Workspace; latest: NoticeDraft | null; onDone: () => void; save: (body: string, asNew: boolean) => Promise<void> }> = ({ ws, latest, onDone, save }) => {
  const { user } = useAuth();
  const edit = useLiveText(latest ? { id: latest.id, text: latest.body } : null);
  const { text: body, setText: setBody, dirty } = edit;
  // Kept over someone's text, or the draft went to the partner meanwhile: saved as the next version.
  const [keptOver, setKeptOver] = useState<string | null>(null);
  const asNext = !!latest && (!isOpenDraft(latest) || keptOver === latest.id);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState<{ from: string; to: string } | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const improve = async () => {
    const el = area.current;
    const sel = el && el.selectionEnd > el.selectionStart ? body.slice(el.selectionStart, el.selectionEnd) : '';
    const target = sel.trim() || body.trim();
    if (!target) { toast.info('Write or select a paragraph first.'); return; }
    setBusy(true);
    const r = await askAssistant({ noticeId: ws.notice.id, mode: 'improve', text: target, actor: user?.firstName ?? null });
    setBusy(false);
    if (r.error || !r.run) { toast.error(r.error ?? 'The assistant could not answer.'); return; }
    const out = assistOutput(r.run);
    const to = out.paragraphs.map((p) => p.text).join('\n\n') || out.answer;
    if (!to.trim()) { toast.error('The assistant gave no text.'); return; }
    setAi({ from: target, to });
  };
  const doSave = async () => {
    setBusy(true);
    try { await save(body, asNext); onDone(); } catch { /* the message is shown */ } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background">
      <header className="flex h-12 flex-none items-center gap-2 border-b border-border bg-card px-1 pt-[env(safe-area-inset-top)]">
        <button type="button" onClick={onDone} className="h-11 px-3 text-[15px] font-medium text-primary">Cancel</button>
        <h1 className="min-w-0 flex-1 truncate text-center text-[17px] font-semibold">Editing {latest ? `v${latest.version}` : 'the reply'}</h1>
        <button type="button" disabled={busy || edit.conflict || !body.trim() || (!dirty && !!latest)} onClick={() => void doSave()} className="h-11 px-3 text-[15px] font-semibold text-primary disabled:opacity-50">Done</button>
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <ChangedElsewhere className="mb-3" clash={edit.conflict ? { who: latest?.author_name ?? null, fields: [] } : null} what={`This draft (v${latest?.version ?? ''})`}
          onLatest={() => { edit.loadTheirs(); setKeptOver(null); }} onKeep={() => { edit.keepMine(); setKeptOver(latest?.id ?? null); }} />
        {asNext && dirty && !edit.conflict ? <p className="mb-2 text-[13px] text-muted-foreground">Done saves your text as v{(latest?.version ?? 0) + 1}. v{latest?.version} stays on record as it is.</p> : null}
        <p className="mb-2 flex items-center gap-1 text-[13px] text-muted-foreground"><Paperclip className="h-3.5 w-3.5" aria-hidden /> Select a paragraph, then Improve with AI.</p>
        <textarea ref={area} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Reply draft"
          className="min-h-[60dvh] w-full rounded-xl border border-input bg-card p-3 text-[15px] leading-6" />
        {ai ? (
          <section className="mt-3 rounded-2xl border border-primary/40 bg-primary/5 p-4">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-primary"><Sparkles className="h-4 w-4" aria-hidden /> AI suggestion</div>
            <p className="mt-2 whitespace-pre-wrap text-[15px] leading-6">{ai.to}</p>
            <div className="mt-3 flex gap-2.5">
              <button type="button" onClick={() => setAi(null)} className="h-11 flex-1 rounded-xl border border-input bg-card font-semibold">Keep mine</button>
              <button type="button" onClick={() => { setBody((b) => (b.includes(ai.from) ? b.replace(ai.from, ai.to) : `${b}\n\n${ai.to}`)); setAi(null); }}
                className="h-11 flex-1 rounded-xl bg-primary font-semibold text-primary-foreground">Replace</button>
            </div>
          </section>
        ) : null}
      </div>
      <ActionBar overTabBar={false} primary={{ label: 'Improve with AI', icon: <Sparkles className="h-4 w-4" />, busy, onClick: () => void improve() }} />
    </div>
  );
};

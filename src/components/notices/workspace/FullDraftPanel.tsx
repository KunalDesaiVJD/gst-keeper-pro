// The full reply in one click, and its review before filing (§16, §17 of
// docs/REPLY_FACTORY_POSITIONS.md). The AI writes the whole reply (notice-ai,
// assist mode draft_full); a second call reviews it against the checklist. The
// text becomes a draft only through the one door (saveDraft, as the next
// version), and the review stays shown beside the draft it read.
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useAuth } from '@/contexts/AuthContext';
import { saveDraft, type NoticeDraft, type Workspace } from '@/lib/noticeWorkspace';
import { assistFeedback } from '@/lib/noticeAi';
import { fmtDateTime } from '@/lib/noticeFormat';
import {
  draftFullReply, fullDraftRunsKey, loadLatestFullDraft, reviewedTextIs, REVIEW_CATEGORY_LABEL,
  type DraftReview, type ReviewSeverity,
} from '@/lib/reply/fullDraft';
import { versionAsk } from './versionAck';

const SEVERITY_LABEL: Record<ReviewSeverity, string> = { blocker: 'Fix before filing', warning: 'Check', info: 'Note' };
const SEVERITY_VARIANT: Record<ReviewSeverity, 'destructive' | 'warning' | 'info'> = { blocker: 'destructive', warning: 'warning', info: 'info' };

export const ReviewList: React.FC<{ review: DraftReview }> = ({ review }) => {
  const order: ReviewSeverity[] = ['blocker', 'warning', 'info'];
  const items = [...review.items].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={review.counts.blocker ? 'destructive' : 'success'}>{review.counts.blocker} to fix</Badge>
        <Badge variant="warning">{review.counts.warning} to check</Badge>
        <Badge variant="info">{review.counts.info} notes</Badge>
        {review.checkedAt && <span className="text-muted-foreground">Checked {fmtDateTime(review.checkedAt)}</span>}
      </div>
      {review.summary && <p className="text-xs">{review.summary}</p>}
      {review.aiError && (
        <p className="text-xs text-muted-foreground">The AI review could not run ({review.aiError}); the list holds the system's own checks only.</p>
      )}
      {items.length === 0
        ? <p className="text-xs text-muted-foreground">Nothing found. Read the reply in full all the same before it is filed.</p>
        : (
          <ul className="divide-y rounded-md border text-xs">
            {items.map((i, n) => (
              <li key={n} className="flex flex-wrap items-start gap-2 p-2">
                <Badge variant={SEVERITY_VARIANT[i.severity]} className="shrink-0 text-[10px]">{SEVERITY_LABEL[i.severity]}</Badge>
                <span className="shrink-0 font-medium">{REVIEW_CATEGORY_LABEL[i.category] ?? i.category}</span>
                {i.section && <span className="shrink-0 text-muted-foreground">{i.section}</span>}
                <span className="min-w-0 flex-1">{i.text}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">{i.source === 'ai' ? 'AI review' : 'System check'}</span>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
};

export const FullDraftPanel: React.FC<{
  ws: Workspace; canEdit: boolean; latest: NoticeDraft | null; dirty: boolean; shownBody: string | null; onSaved: () => void;
}> = ({ ws, canEdit, latest, dirty, shownBody, onSaved }) => {
  const { user } = useAuth();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const runQ = useQuery({ queryKey: fullDraftRunsKey(ws.notice.id), queryFn: () => loadLatestFullDraft(ws.notice.id) });
  const run = runQ.data ?? null;
  const open = ws.fact.is_open !== false;
  if (!open && !run) return null;

  const draft = async () => {
    setBusy(true);
    try {
      const r = await draftFullReply(ws.notice.id, user?.firstName ?? null);
      await qc.invalidateQueries({ queryKey: fullDraftRunsKey(ws.notice.id) });
      if (r.error) toast.error(r.error);
      else { toast.success('Full reply drafted and reviewed. Read the review, then use it as the next version.'); setPreview(true); }
    } finally { setBusy(false); }
  };

  const use = async () => {
    if (!user || !run?.body) return;
    if (dirty) { toast.error('Save or discard your edits to the draft first.'); return; }
    setSaving(true);
    try {
      const r = await saveDraft(ws.notice.id, run.body, latest, user, true, versionAsk(confirm));
      if (!r) return;
      if (r.kind === 'stale') { toast.error(`Someone saved v${r.version ?? ''} meanwhile. It is loaded now: read it, then try again.`); onSaved(); return; }
      toast.success(`Saved as v${r.version}`);
      void assistFeedback(run.id, 'used', [{ issue_id: null, text: run.body }], user.firstName ?? null).catch(() => undefined);
      onSaved();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  const shownIsReviewed = reviewedTextIs(run, shownBody);
  return (
    <section aria-labelledby={`full-draft-${ws.notice.id}`} className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`full-draft-${ws.notice.id}`} className="text-sm font-semibold">Full reply with AI</h3>
        {run && <span className="text-xs text-muted-foreground">Last drafted {fmtDateTime(run.createdAt)}{run.requestedBy ? ` by ${run.requestedBy}` : ''}{run.status === 'failed' ? ', failed' : ''}</span>}
        <div className="ml-auto flex flex-wrap gap-2">
          {canEdit && open && (
            <Button size="sm" variant="outline" className="h-8 gap-1 text-xs" disabled={busy} onClick={draft}
              title="Writes the whole reply from the notice, its case, the documents read and the firm's replies, then reviews it (a minute or two)">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} {run ? 'Draft again' : 'Draft full reply with AI'}
            </Button>
          )}
          {run?.body && (
            <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setPreview((v) => !v)}>{preview ? 'Hide text' : 'Show text'}</Button>
          )}
          {canEdit && run?.body && run.status === 'done' && !shownIsReviewed && (
            <Button size="sm" className="h-8 text-xs" disabled={saving || dirty} title={dirty ? 'Save your edits first' : undefined} onClick={use}>
              {saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Use as v{(latest?.version ?? 0) + 1}
            </Button>
          )}
        </div>
      </div>
      {busy && <p className="text-xs text-muted-foreground">Drafting the reply, then reviewing it. This takes a minute or two; keep the page open.</p>}
      {run?.status === 'failed' && run.error && <p className="text-xs text-destructive">{run.error}</p>}
      {run && preview && run.body && (
        <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-mono text-xs leading-relaxed">{run.body}</pre>
      )}
      {run && (run.clientQuestions.length > 0 || run.cautions.length > 0) && (
        <div className="grid gap-3 text-xs md:grid-cols-2">
          {run.clientQuestions.length > 0 && (
            <div><div className="mb-1 font-medium">Ask the client</div><ul className="list-disc space-y-0.5 pl-4">{run.clientQuestions.map((q, n) => <li key={n}>{q}</li>)}</ul></div>
          )}
          {run.cautions.length > 0 && (
            <div><div className="mb-1 font-medium">Cautions</div><ul className="list-disc space-y-0.5 pl-4">{run.cautions.map((q, n) => <li key={n}>{q}</li>)}</ul></div>
          )}
        </div>
      )}
      {run?.review && (
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-sm font-semibold"><ShieldCheck className="h-4 w-4" /> Review before filing</div>
          {shownBody && !shownIsReviewed && run.status === 'done' && (
            <p className="text-xs text-muted-foreground">The review read the AI's text. The draft shown below differs from it (edited, or another version), so check those changes yourself.</p>
          )}
          <ReviewList review={run.review} />
        </div>
      )}
    </section>
  );
};

export default FullDraftPanel;

import React from 'react';
import PayableAlert from '../payables/PayableAlert';
import { Rule86BNote } from '../gstr9form/Rule86BCard';
import { RemarkTallyAlert } from '../remarks/RemarkTallyNote';
import { ItcVerdictAlert } from '../reco/RemarkVerdicts';
import { useSearchParams } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { useWorkspace } from '../WorkspaceContext';
import DifferenceList from '../overview/DifferenceList';
import LockPanel from '../overview/LockPanel';
import ToleranceSetting from '../overview/ToleranceSetting';
import { SelfCheckCard } from '../selfcheck/SelfCheckList';
import RevisionHistory from '../overview/RevisionHistory';
import VersionHistory from '../overview/VersionHistory';
import { clientStage, displayName, STAGE_META } from '@/lib/gstr9/signoffFlow';
import { fmtWhen, REVIEW_TAB_PARAM, type ReviewTab } from '../overview/steps';
import { StepTab, StepTabsList } from '../reco/StepTabs';
import { InfoTip } from '@/components/notices/ui/Panel';

const TABS: ReviewTab[] = ['differences', 'signoff', 'history'];

/**
 * Step 12 — every difference line in one list (with its reason), sign-off &
 * lock with the tolerance, and the history (every change, then the version
 * snapshots) on one tab. The open tab is kept in the URL (?reviewtab=; an old
 * ?reviewtab=snapshots opens the history tab).
 */
const ReviewStep: React.FC = () => {
  const { locked, period, workings: w, signoffState, isStaff } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get(REVIEW_TAB_PARAM) as ReviewTab | null;
  const tab: ReviewTab = fromUrl === 'snapshots' ? 'history' : fromUrl && TABS.includes(fromUrl) ? fromUrl : 'differences';
  const setTab = (v: string) => {
    const next = new URLSearchParams(params);
    next.set(REVIEW_TAB_PARAM, v);
    setParams(next, { replace: true });
  };

  const stage = isStaff ? signoffState.stage : clientStage(signoffState);
  const lockBadge = STAGE_META[stage];

  return (
    <Tabs value={tab} onValueChange={setTab} className="space-y-2">
      <StepTabsList
        label="Review & lock"
        value={tab}
        actionsClassName="ml-0 min-w-[16rem] flex-1 basis-0"
        actions={locked ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Lock className="h-3 w-3 shrink-0" aria-hidden />
            <span>
              <span className="font-medium text-foreground">Locked</span>
              {period?.locked_by ? ` by ${displayName(period.locked_by)}` : ''}{period?.locked_at ? ` on ${fmtWhen(period.locked_at)}` : ''}. No figure can be edited until the year is unlocked; HSN, reasons and DRC-03 set-offs stay open to those who hold their permission.
            </span>
          </p>
        ) : (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <span>{w.openCount ? 'Give every open difference a reason, then sign off.' : 'No difference is open: sign off.'}</span>
            <InfoTip label="How sign-off works">
              Give every open difference a reason (or fix the figure), answer the self-validation and mark it prepared; a second person verifies it, and a GST manager or the Firm Admin who neither prepared nor verified it reviews and locks it.
            </InfoTip>
          </p>
        )}
      >
        <StepTab value="differences">
          Differences
          <Badge variant={w.openCount ? 'destructive' : 'secondary'} className="h-4 px-1.5 text-[10px] leading-none">
            {w.openCount} open
          </Badge>
        </StepTab>
        <StepTab value="signoff">
          Sign-off &amp; lock
          <Badge variant={lockBadge.tone} className="h-4 gap-1 px-1.5 text-[10px] leading-none">
            {stage === 'locked' && <Lock className="h-2.5 w-2.5" aria-hidden />}
            {lockBadge.label}
          </Badge>
        </StepTab>
        <StepTab value="history" title="Every change to the working, then the version snapshots">History &amp; versions</StepTab>
      </StepTabsList>

      <TabsContent value="differences" className="mt-0 space-y-2">
        <PayableAlert where="review" />
        <Rule86BNote />
        <RemarkTallyAlert />
        <ItcVerdictAlert />
        <DifferenceList />
      </TabsContent>

      <TabsContent value="signoff" className="mt-0 space-y-3">
        <PayableAlert where="review" />
        <Rule86BNote />
        <RemarkTallyAlert />
        <ItcVerdictAlert />
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <LockPanel />
          <ToleranceSetting />
        </div>
        <SelfCheckCard />
      </TabsContent>

      <TabsContent value="history" className="mt-0 space-y-3">
        <RevisionHistory />
        <VersionHistory />
      </TabsContent>
    </Tabs>
  );
};

export default ReviewStep;

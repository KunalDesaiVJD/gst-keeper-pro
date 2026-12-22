// Notices & Litigation · Home. A partner sees in ten seconds what is late, what
// is due and what is theirs. Laid out by the UX audit of 25 October 2026, which
// found the same four numbers three times over (kind cards, six figures, the
// work list's pills) and "my work" only under More: now four figures, each a
// filter on My work beneath them (one row per case over notices and demands
// and registration, refunds being on the Refunds tab; Mine, Team, Unassigned, Review), and beside it the
// next 14 days, overdue by age and what came in this week. Other (LUT,
// approvals), which needs no action, is a line under the work and a kind on
// Cases. Every figure is read with the master filters under the tabs. A
// Firm Admin or GST manager chooses the notice types the figures count under
// Reply Factory → Notice types (?types=1 still opens it from an old link).
// v3 (19 Dec 2026, board NtHome): the sync problem is a one-line banner; five
// tiles on one row (three filter My work); My work beside a side column of
// the next 14 days and the demands with no work recorded; Sync now is the
// page's one primary.
import React from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useCommandCentre } from '@/lib/noticeCommandCentre';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { SyncNowButton } from '@/components/notices/SyncNowButton';
import { AddNoticeDialog } from '@/components/notices/AddNoticeDialog';
import { Upcoming } from '@/components/notices/cases/HomeParts';
import { StaleDemands } from '@/components/notices/cases/StaleDemands';
import { staleSummary, useStaleDemands } from '@/components/notices/v3/A/staleDemands';
import { canManageNoticeTypes } from '@/lib/noticeTypes';
import { AttentionTiles, HomeFooter, MyWork, isWhen, isWho, sumCounts, useWhoCounts, type When, type Who } from '@/components/notices/cases/HomeWork';
import { useCaseCounts } from '@/lib/noticeCases';
import { AutopilotLine } from '@/components/notices/command/CommandCards';
import { masterForRpc, useMaster } from '@/lib/masterFilters';
import { useDevice } from '@/lib/device';
import { NoticesHomePhone } from '@/pages/phone/notices/NoticesHomePhone';

const NoticesDashboardDesktop: React.FC = () => {
  const { isStaffRole, user, can, canEditNoticeStatus } = useAuth();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const { m } = useMaster();
  const meId = user?.id ?? null;
  const cc = useCommandCentre(meId, masterForRpc(m, meId));
  const counts = useCaseCounts(masterForRpc(m, meId));
  const who$ = useWhoCounts(m, meId);
  const total = sumCounts(counts.data);
  const showStale = canManageNoticeTypes(can);
  const stale = useStaleDemands(showStale);
  // Whose work and how urgent live in the URL (?work=mine|team|unassigned|review, ?when=overdue|due7).
  const workParam = sp.get('work');
  const who: Who = isWho(workParam) ? workParam : (who$.data?.mine ?? 0) > 0 ? 'mine' : 'team';
  const whenParam = sp.get('when');
  const when: When = isWhen(whenParam) ? whenParam : 'all';
  const pick = (w: Who, t: When) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    next.set('work', w);
    if (t === 'all') next.delete('when'); else next.set('when', t);
    return next;
  }, { replace: true });

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;
  // The notice types dialog moved to Reply Factory → Notice types.
  if (sp.get('types') === '1') return <Navigate to="/notices-reply-factory?tab=types" replace />;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-cases'] });
    qc.invalidateQueries({ queryKey: ['notice-case-counts'] });
    qc.invalidateQueries({ queryKey: ['notice-home-who'] });
  };
  const canEdit = canEditNoticeStatus();
  const data = cc.data;
  const loadError = (cc.isLoadingError ? cc.error : null) ?? (counts.isLoadingError ? counts.error : null);

  return (
    <NoticesShell
      section="Home"
      status={data ? <AutopilotLine cc={data} /> : null}
      master
      actions={<>
        {canEdit && <AddNoticeDialog onSuccess={refresh} />}
        {canEdit && <SyncNowButton onStarted={refresh} />}
      </>}
    >
      {loadError && (
        <InfoBanner tone="warn" lead="Couldn't load the figures:"
          action={<Button variant="link" className="h-auto p-0 text-sm" onClick={() => { cc.refetch(); counts.refetch(); }}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Retry</Button>}>
          {loadError instanceof Error ? loadError.message : String(loadError)}
        </InfoBanner>
      )}

      <AttentionTiles c={total} who={who} when={when} onPick={pick} showStale={showStale} stale={staleSummary(stale.data)} />
      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <MyWork who={who} when={when} master={m} meId={meId} onPick={pick}
          counts={{ mine: who$.data?.mine, review: who$.data?.review, team: total?.open, unassigned: total?.unassigned }}
          footer={<HomeFooter counts={counts.data} master={m} />} />
        <aside className="flex min-w-0 flex-col gap-3 xl:sticky xl:top-3">
          <Upcoming cc={data} master={m} />
          {showStale && <StaleDemands />}
        </aside>
      </div>
    </NoticesShell>
  );
};

const NoticesDashboardPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <NoticesHomePhone /> : <NoticesDashboardDesktop />;
};

export default NoticesDashboardPage;

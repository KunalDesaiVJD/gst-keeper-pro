// Notices & Litigation · Reply Factory (/notices-reply-factory; roadmap Phase 4
// "Reply Factory I: read and compute"). Fixes audit R-08 (a notice is read
// when it lands, by the portal reader and — once switched on, with consent —
// the AI reader), R-10 / R-23 (evidence built from the portal figures,
// measured against the 70% target), R-11 (reply rules a partner approves),
// R-15 (the AI switch, spend, cap and audit on one page), R-25 (client
// document requests measured) and R-28 (due-date coverage measured), and the
// notice types the firm asked for on 6 October 2026: which need a reply and which
// the dashboard shows, and the reply templates every prepared reply starts from
// (with the signature block). Tabs, filters and the open list live in the URL.
// Staff only.
import React from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { SaveStamp } from '@/components/page';
import { fmtDateTime } from '@/lib/noticeFormat';
import { useAuth } from '@/contexts/AuthContext';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { LoadError } from '@/components/notices/autopilot/parts';
import { FactoryStatusLine } from '@/components/notices/reply/factory/FactoryStatusLine';
import { OverviewTab } from '@/components/notices/reply/factory/OverviewTab';
import { RulesTab } from '@/components/notices/reply/factory/RulesTab';
import { LawLibraryTab } from '@/components/notices/reply/factory/LawLibraryTab';
import { TemplatesTab } from '@/components/notices/reply/factory/TemplatesTab';
import { AiReadingTab } from '@/components/notices/reply/factory/AiReadingTab';
import { ConsentTab } from '@/components/notices/reply/factory/ConsentTab';
import { LearningTab } from '@/components/notices/reply/factory/LearningTab';
import { NoticeTypesSettings } from '@/components/notices/types/NoticeTypesSettings';
import { useReplyFactoryStatus, type FactoryTab } from '@/lib/replyFactory';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import { ReplyFactoryPhone } from '@/pages/phone/notices/MorePhone';

const TABS: { key: FactoryTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'types', label: 'Notice types' },
  { key: 'templates', label: 'Reply templates' },
  { key: 'rules', label: 'Reply rules' },
  { key: 'law', label: 'Law library' },
  { key: 'ai', label: 'AI' },
  { key: 'learning', label: 'Learning' },
  { key: 'consent', label: 'Client consent' },
];

// A count on a tab; on the open (navy) tab it turns light, as the module's tab bar does.
const Count: React.FC<{ n: number | null | undefined; label: string }> = ({ n, label }) => (n === null || n === undefined ? null : (
  <span className="rounded-full bg-primary/10 px-1.5 text-[11px] font-semibold tabular-nums text-primary group-data-[state=active]/tab:bg-primary-foreground/20 group-data-[state=active]/tab:text-primary-foreground">
    {n.toLocaleString('en-IN')}<span className="sr-only"> {label}</span>
  </span>
));

const NoticesReplyFactoryDesktop: React.FC = () => {
  const { isStaffRole } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const status = useReplyFactoryStatus();

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;

  const tab: FactoryTab = TABS.find((t) => t.key === sp.get('tab'))?.key ?? 'overview';
  // A new tab starts with its own filters.
  const setTab = (t: string) => setSp(t === 'overview' ? new URLSearchParams() : new URLSearchParams({ tab: t }));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['reply-factory-status'] });
    qc.invalidateQueries({ queryKey: ['reply-factory'] });
    qc.invalidateQueries({ queryKey: ['reply-issue-types'] });
  };
  const s = status.data;
  const counts: Partial<Record<FactoryTab, { n: number; label: string }>> = s ? {
    ai: { n: s.ai.queue.queued + s.ai.queue.running + s.ai.documents.queued + s.ai.documents.running, label: 'readings waiting or in progress' },
    learning: { n: s.ai.learning.responses_included, label: 'responses chosen' },
    consent: { n: s.ai.consent.with_consent, label: 'clients with consent' },
  } : {};

  return (
    <NoticesShell
      section="Reply Factory"
      status={<FactoryStatusLine s={s} />}
      actions={(
        <Button size="icon" variant="outline" className="h-9 w-9" onClick={refresh} disabled={status.isFetching} aria-label="Refresh" title="Refresh">
          <RefreshCw className={cn('h-4 w-4', status.isFetching && 'animate-spin')} aria-hidden />
        </Button>
      )}
    >
      {status.isLoadingError && <LoadError what="the Reply Factory numbers" error={status.error} onRetry={() => status.refetch()} />}
      <Tabs value={tab} onValueChange={setTab} className="space-y-3">
        {/* v3: the sub-tabs on one small row with the figures-as-of stamp. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TabsList className={cn(TAB_LIST_CLASS, 'w-full sm:w-auto')} aria-label="Reply Factory">
            {TABS.map((t) => (
              <TabsTrigger key={t.key} value={t.key} className={cn(TAB_TRIGGER_CLASS, 'h-8 px-3')}>
                {t.label}<Count n={counts[t.key]?.n} label={counts[t.key]?.label ?? ''} />
              </TabsTrigger>
            ))}
          </TabsList>
          {s && status.dataUpdatedAt > 0 && (
            <SaveStamp className="ml-auto">Figures as of {fmtDateTime(new Date(status.dataUpdatedAt).toISOString())}</SaveStamp>
          )}
        </div>
        <TabsContent value="overview" className="mt-0"><OverviewTab s={s} loading={status.isLoading} /></TabsContent>
        <TabsContent value="types" className="mt-0"><NoticeTypesSettings urlState /></TabsContent>
        <TabsContent value="templates" className="mt-0"><TemplatesTab /></TabsContent>
        <TabsContent value="rules" className="mt-0"><RulesTab /></TabsContent>
        <TabsContent value="law" className="mt-0"><LawLibraryTab /></TabsContent>
        <TabsContent value="ai" className="mt-0"><AiReadingTab s={s} loading={status.isLoading} /></TabsContent>
        <TabsContent value="learning" className="mt-0"><LearningTab s={s} /></TabsContent>
        <TabsContent value="consent" className="mt-0"><ConsentTab /></TabsContent>
      </Tabs>
    </NoticesShell>
  );
};

const NoticesReplyFactoryPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <ReplyFactoryPhone /> : <NoticesReplyFactoryDesktop />;
};

export default NoticesReplyFactoryPage;

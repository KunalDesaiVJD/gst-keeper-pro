// Notices · Home on the phone (board PNaHome): the open count and exposure
// lead, four tiles filter the work list under them (the same figures and the
// same list the desktop Home reads: notices_command_centre, notice_cases),
// Mine / Team / Review as the switch, search as a full-height sheet. A failed
// sync is a status line, never a retry button (sync is desktop only).
import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Search } from 'lucide-react';
import { EmptyState, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { useCommandCentre } from '@/lib/noticeCommandCentre';
import { caseHref, loadCases, useCaseCounts } from '@/lib/noticeCases';
import { adviceOf, useAdviceMap } from '@/lib/noticeAdvice';
import { applyMasterToQuery, masterForRpc, useMaster } from '@/lib/masterFilters';
import { fmtAgo, fmtInrShort, noticeTitle } from '@/lib/noticeFormat';
import { sumCounts, useWhoCounts, type When, type Who } from '@/components/notices/cases/HomeWork';
import { DueTag, HeadIcon, NoticesPhoneNav, PhoneError, SearchSheet, Tag } from './parts';

export const NoticesHomePhone: React.FC = () => {
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const { m } = useMaster();
  const [sp, setSp] = useSearchParams();
  const [searching, setSearching] = useState(false);
  const cc = useCommandCentre(meId, masterForRpc(m, meId));
  const counts = useCaseCounts(masterForRpc(m, meId));
  const who$ = useWhoCounts(m, meId);
  const total = sumCounts(counts.data);
  const wp = sp.get('work');
  const who: Who = wp === 'mine' || wp === 'team' || wp === 'unassigned' || wp === 'review' ? wp : (who$.data?.mine ?? 0) > 0 ? 'mine' : 'team';
  const wh = sp.get('when');
  const when: When = wh === 'overdue' || wh === 'due7' ? wh : 'all';
  const pick = (w: Who, t: When) => setSp((prev) => {
    const n = new URLSearchParams(prev);
    n.set('work', w);
    if (t === 'all') n.delete('when'); else n.set('when', t);
    return n;
  }, { replace: true });

  const mm = who === 'mine' ? { ...m, owner: 'me' } : who === 'unassigned' ? { ...m, owner: 'none' } : m;
  const show = when === 'all' ? 'open' : when;
  const cases = useQuery({
    queryKey: ['notice-cases', { track: 'work', show, q: '', master: mm, meId, sort: 'newest' }, 1, 30],
    queryFn: () => loadCases({ track: 'work', show, q: '', master: mm, meId, sort: 'newest' }, 1, 30),
    enabled: who !== 'review',
    staleTime: 60_000,
  });
  const review = useQuery({
    queryKey: ['notice-home-review', m, meId, 30],
    enabled: who === 'review',
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await applyMasterToQuery(supabase.from('notice_plan')
        .select('id, client_id, client_name, case_id, category, form_code, form_label, notice_type, financial_year, assign_to, effective_due, issue_date')
        .eq('in_plan', true).eq('next_action', 'review_draft'), m, meId).order('issue_date', { ascending: false, nullsFirst: false }).order('id').limit(30);
      if (error) throw error;
      return data ?? [];
    },
  });
  const advice = useAdviceMap(cases.data?.rows);
  const t = cc.data?.tiles;
  const health = cc.data?.health;
  const failing = health ? Object.values(health.failing ?? {}).reduce((s, n) => s + Number(n || 0), 0) : 0;
  const tile = (k: When | 'unassigned') => (k === 'unassigned' ? who === 'unassigned' && when === 'all' : who === 'team' && when === k);

  return (
    <PhonePage title="Notices"
      subtitle={health?.last_success_at ? `Synced ${fmtAgo(health.last_success_at)}` : undefined}
      action={<HeadIcon label="Search notices" onClick={() => setSearching(true)}><Search className="h-5 w-5" /></HeadIcon>}>
      <NoticesPhoneNav />
      {failing > 0 ? (
        <div role="status" className="flex items-center gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-3.5 py-3 text-[13px]">
          <AlertTriangle className="h-[18px] w-[18px] flex-none text-warning" aria-hidden />
          <span><b className="font-semibold">{failing} {failing === 1 ? 'client' : 'clients'} did not sync.</b> Autopilot retries at its next run; Sync now is on the desktop.</span>
        </div>
      ) : null}
      {cc.isLoadingError ? <PhoneError what="the figures" error={cc.error} onRetry={() => cc.refetch()} /> : null}
      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label="Open" value={total?.open ?? t?.open ?? '…'} sub={who$.data ? `${who$.data.mine} are yours` : undefined}
          onClick={() => pick('team', 'all')} className={who === 'team' && when === 'all' ? 'border-primary' : undefined} />
        <KpiTile label="Exposure" value={t ? fmtInrShort(t.exposure.total) : '…'} sub="once per dispute" />
        <KpiTile label="Overdue" value={total?.overdue ?? '…'} sub="reply date passed" onClick={() => pick('team', 'overdue')}
          className={tile('overdue') ? 'border-primary ring-1 ring-primary/30' : undefined} />
        <KpiTile label="Due in 7 days" value={total?.due7 ?? '…'} sub={total?.next_due ? `next ${total.next_due.slice(8, 10)}/${total.next_due.slice(5, 7)}` : 'nothing this week'}
          onClick={() => pick('team', 'due7')} className={tile('due7') ? 'border-primary ring-1 ring-primary/30' : undefined} />
        <KpiTile label="New" value={t?.new.count ?? '…'} sub="since the last sync" />
        <KpiTile label="Unassigned" value={total?.unassigned ?? '…'} sub="need an owner" onClick={() => pick('unassigned', 'all')}
          className={tile('unassigned') ? 'border-primary ring-1 ring-primary/30' : undefined} />
      </div>
      <Segmented label="Whose work" value={who === 'unassigned' ? 'team' : who} onChange={(k) => pick(k, k === 'review' ? 'all' : when)}
        options={[
          { key: 'mine', label: `Mine${who$.data ? ` ${who$.data.mine}` : ''}` },
          { key: 'team', label: 'Team' },
          { key: 'review', label: `To review${who$.data ? ` ${who$.data.review}` : ''}` },
        ]} />
      {who === 'review' ? (
        review.isLoadingError ? <PhoneError what="the drafts" error={review.error} onRetry={() => review.refetch()} />
          : review.isLoading ? <SkeletonList rows={4} />
          : !review.data?.length ? <EmptyState title="Nothing to review" body="No draft is waiting for a partner." />
          : (
            <ListGroup label="Drafts waiting for a partner">
              {review.data.map((r) => (
                <ListRow key={r.id} to={`/notices/${r.id}?tab=draft`} title={r.client_name ?? 'Client'}
                  sub={`${noticeTitle(r)} · ${r.assign_to ?? 'no owner'}`} trailing={<DueTag iso={r.effective_due} />} />
              ))}
            </ListGroup>
          )
      ) : cases.isLoadingError ? <PhoneError what="the work" error={cases.error} onRetry={() => cases.refetch()} />
        : cases.isLoading ? <SkeletonList rows={5} />
        : !cases.data?.rows.length ? <EmptyState title="Nothing here" body={when === 'overdue' ? 'Nothing overdue.' : when === 'due7' ? 'Nothing due in the next 7 days.' : 'No open case.'} />
        : (
          <ListGroup label={`${when === 'overdue' ? 'Overdue' : when === 'due7' ? 'Due in 7 days' : who === 'mine' ? 'Mine' : who === 'unassigned' ? 'Unassigned' : 'Team'} · ${cases.data.total}`}
            aside={when !== 'all' || who === 'unassigned' ? <button type="button" className="text-[13px] font-semibold text-primary" onClick={() => pick('team', 'all')}>Clear filter</button> : undefined}>
            {cases.data.rows.map((r) => {
              const a = adviceOf(advice.data, r.client_id as string, r.case_key as string)?.advice;
              return (
                <ListRow key={`${r.client_id}:${r.case_key}`} to={caseHref(r.client_id as string, r.case_key as string)}
                  leading={r.stage === 'appeal' ? <Tag tone="info">Appeal</Tag> : <DueTag iso={r.next_due} today={r.today_ist} none="No date" />}
                  title={r.client_name ?? 'Client'}
                  sub={`${r.form_code ?? 'Case'}${a?.headline ? ` · Next: ${a.headline}` : r.title ? ` · ${r.title}` : ''}`} />
              );
            })}
          </ListGroup>
        )}
      <SearchSheet open={searching} onOpenChange={setSearching} />
    </PhonePage>
  );
};

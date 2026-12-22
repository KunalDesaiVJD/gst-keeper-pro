// Notices · Cases on the phone (board PNaCases, screen 1): the kind as chips,
// who holds the ball as the switch, one row per case with its next date and
// exposure. Same list and counts as the desktop (loadCases, useCaseCounts).
// Links to check is one line: deciding a link carries the law's warnings
// (LinkWarnDialog), which stay on the desktop.
import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import { ChipRow, EmptyState, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { CASE_TRACKS, caseHref, isTrack, loadCases, useCaseCounts, useReviewQueue, waitingOf, type CaseShow, type Track } from '@/lib/noticeCases';
import { masterForRpc, useMaster } from '@/lib/masterFilters';
import { fmtInrShort } from '@/lib/noticeFormat';
import { sumCounts } from '@/components/notices/cases/HomeWork';
import { DeskEditNote, DueTag, NoticesPhoneNav, PhoneError, SearchField, Tag } from './parts';

type Kind = Track | 'work';
const PAGE = 40;

export const NoticeCasesPhone: React.FC = () => {
  const { user, isStaffRole } = useAuth();
  const meId = user?.id ?? null;
  const { m } = useMaster();
  const [sp, setSp] = useSearchParams();
  const kp = sp.get('kind');
  const kind: Kind = isTrack(kp) && kp !== 'refund' ? kp : 'work';
  const sw = sp.get('show');
  const show: CaseShow = sw === 'with_dept' || sw === 'closed' || sw === 'with_us' || sw === 'overdue' || sw === 'due7' || sw === 'new' || sw === 'all' ? sw : kind === 'other' ? 'all' : 'open';
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    const t = setTimeout(() => setSp((prev) => { const n = new URLSearchParams(prev); if (q.trim()) n.set('q', q.trim()); else n.delete('q'); return n; }, { replace: true }), 300);
    return () => clearTimeout(t);
  }, [q, setSp]);
  const query = { track: kind, show, q: sp.get('q') ?? '', master: m, meId };
  const list = useQuery({ queryKey: ['notice-cases', query, 1, limit, 'linked'], queryFn: () => loadCases(query, 1, limit) });
  const counts = useCaseCounts(masterForRpc(m, meId));
  const review = useReviewQueue(m.client ?? null, isStaffRole());
  const c = kind === 'work' ? sumCounts(counts.data) : counts.data?.[kind];
  const set = (patch: Record<string, string | null>) => setSp((prev) => {
    const n = new URLSearchParams(prev);
    Object.entries(patch).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    return n;
  }, { replace: true });
  const reviewN = review.data?.length ?? 0;
  const rows = list.data?.rows ?? [];

  return (
    <PhonePage title="Cases">
      <NoticesPhoneNav />
      <ChipRow label="Kind of case" value={kind} onChange={(k) => set({ kind: k === 'work' ? null : k, show: null })}
        chips={[
          { key: 'work', label: 'All work', count: sumCounts(counts.data)?.open },
          ...CASE_TRACKS.map((t) => ({ key: t.key as Kind, label: t.short, count: t.key === 'other' ? counts.data?.[t.key]?.cases : counts.data?.[t.key]?.open })),
        ]} />
      {kind !== 'other' ? (
        <Segmented label="Whose move" value={show === 'with_us' || show === 'with_dept' || show === 'closed' ? show : 'open'}
          onChange={(k) => set({ show: k === 'open' ? null : k })}
          options={[
            { key: 'open', label: `Open ${c?.open ?? ''}` },
            { key: 'with_us', label: `With us ${c?.with_us ?? ''}` },
            { key: 'with_dept', label: `Dept ${c?.with_dept ?? ''}` },
            { key: 'closed', label: 'Closed' },
          ]} />
      ) : null}
      <SearchField value={q} onChange={setQ} placeholder="Client, GSTIN, case ID or reference" />
      {reviewN > 0 ? (
        <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3">
          <Link2 className="h-5 w-5 flex-none text-primary" aria-hidden />
          <span className="min-w-0 flex-1 text-[15px]"><b className="font-semibold">{reviewN} {reviewN === 1 ? 'link' : 'links'} to check</b>
            <span className="block text-[13px] text-muted-foreground">Linking carries the law's warnings: decide them on the desktop.</span></span>
        </div>
      ) : null}
      {list.isLoadingError ? <PhoneError what="the cases" error={list.error} onRetry={() => list.refetch()} />
        : list.isLoading ? <SkeletonList rows={6} />
        : !rows.length ? <EmptyState title="No cases" body="Nothing matches this kind and filter." />
        : (
          <ListGroup label={`${list.data?.total ?? rows.length} ${show === 'closed' ? 'closed' : show === 'all' ? '' : 'open'} cases`}>
            {rows.map((r) => {
              const w = waitingOf(r);
              return (
                <ListRow key={`${r.client_id}:${r.case_key}`} to={caseHref(r.client_id as string, r.case_key as string)}
                  title={r.client_name ?? 'Client'}
                  sub={`${r.form_code ?? 'Case'}${r.title ? ` · ${r.title}` : ''}${Number(r.exposure) > 0 ? ` · ${fmtInrShort(r.exposure)}` : ''}`}
                  trailing={r.is_open
                    ? (r.stage === 'appeal' ? <Tag tone="info">Appeal</Tag> : r.next_due ? <DueTag iso={r.next_due} today={r.today_ist} /> : <Tag tone={w === 'department' ? 'info' : 'warning'}>{w === 'department' ? 'With dept' : 'With us'}</Tag>)
                    : <Tag>Closed</Tag>} />
              );
            })}
          </ListGroup>
        )}
      {list.data && list.data.total > rows.length ? (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">
          Show more ({list.data.total - rows.length} left)
        </button>
      ) : null}
      {kind === 'other' ? <DeskEditNote>Other holds LUT, voluntary payments and approvals: kept for the record, no action.</DeskEditNote> : null}
    </PhonePage>
  );
};

// All notices and the Calendar on the phone (board PNaCalendar). All notices:
// search, the list filters as chips (counted by the same query as the desktop
// list, fetchNoticePage), sorted by due date, the demand total under them.
// Calendar: an agenda grouped by day (the default), or a compact month picker
// with dots that lists the tapped day; the same entries as the desktop
// (notice_calendar and the cases' key dates), and the dates go to the phone's
// own calendar as an .ics file.
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react';
import { ChipRow, EmptyState, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { fetchNoticePage, fetchNoticeSum, listSearch, parseListParams, type ListFilter } from '@/lib/noticeQueries';
import { noticeCaseHref } from '@/lib/noticeCases';
import { loadCalendar, loadCaseDates } from '@/lib/noticeCommandCentre';
import { addDays, istToday } from '@/lib/noticeFacts';
import { fmtDate, fmtFy, fmtInr, fmtInrShort } from '@/lib/noticeFormat';
import { downloadIcs } from '@/lib/noticeIcs';
import { useMaster } from '@/lib/masterFilters';
import { inScope, useMasterScope } from '@/lib/masterScope';
import { cn } from '@/lib/utils';
import { MONTHS, mergeCalendar, monthGrid, type Entry } from '@/pages/NoticesCalendarPage';
import { DueTag, HeadIcon, NoticesPhoneNav, PhoneError, SearchField, Tag } from './parts';

const CHIPS: { key: ListFilter; label: string }[] = [
  { key: 'open', label: 'Open' }, { key: 'overdue', label: 'Overdue' }, { key: 'due7', label: 'Due in 7 days' }, { key: 'new', label: 'New' },
  { key: 'unassigned', label: 'Unassigned' }, { key: 'closed', label: 'Closed' }, { key: 'all', label: 'All' },
];

export const AllNoticesPhone: React.FC = () => {
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const [sp, setSp] = useSearchParams();
  const params = useMemo(() => parseListParams(sp), [sp]);
  const [q, setQ] = useState(params.q ?? '');
  const [size, setSize] = useState(50);
  useEffect(() => {
    if ((params.q ?? '') === q.trim()) return;
    const t = setTimeout(() => setSp(new URLSearchParams(listSearch({ ...params, q: q.trim() || undefined, page: 1 }).slice(1)), { replace: true }), 300);
    return () => clearTimeout(t);
  }, [q, params, setSp]);
  const p = { ...params, sort: params.sort ?? 'due', page: 1 } as typeof params;
  const list = useQuery({ queryKey: ['notice-list-phone', p, meId, size], queryFn: () => fetchNoticePage(p, meId, size) });
  const sum = useQuery({ queryKey: ['notice-list-sum', p, meId], queryFn: () => fetchNoticeSum(p, meId, 'exposure_amount') });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  return (
    <PhonePage title="All notices">
      <NoticesPhoneNav />
      <SearchField value={q} onChange={setQ} placeholder="Client, GSTIN or reference" />
      <ChipRow label="Show" value={params.filter} onChange={(k) => setSp(new URLSearchParams(listSearch({ ...params, filter: k, page: 1 }).slice(1)), { replace: true })}
        chips={CHIPS.map((c) => ({ ...c, count: c.key === params.filter ? total : undefined }))} />
      <p className="px-1 text-[13px] text-muted-foreground">Sorted by due date{sum.data ? ` · ${fmtInr(sum.data)} demand` : ''}</p>
      {list.isLoadingError ? <PhoneError what="the notices" error={list.error} onRetry={() => list.refetch()} />
        : list.isLoading ? <SkeletonList rows={6} />
        : !rows.length ? <EmptyState title="No notices" body="Nothing matches these filters." />
        : (
          <ListGroup label={`${total} notices`}>
            {rows.map((r) => (
              <ListRow key={r.id as string} to={noticeCaseHref({ id: r.id as string, client_id: r.client_id, case_id: r.case_id, category: r.category })}
                title={r.client_name ?? 'Client'}
                sub={`${r.form_code ?? r.category ?? 'Notice'}${r.reference_number ? ` · ${r.reference_number}` : ''}${r.financial_year ? ` · FY ${fmtFy(r.financial_year)}` : ''}${Number(r.amount_of_demand) > 0 ? ` · ${fmtInrShort(r.amount_of_demand)}` : ''}`}
                trailing={r.stage === 'closed' ? <Tag>Closed</Tag> : r.stage === 'appeal' ? <Tag tone="info">Appeal</Tag> : <DueTag iso={r.effective_due} none="None" />} />
            ))}
          </ListGroup>
        )}
      {total > rows.length ? (
        <button type="button" onClick={() => setSize((s) => s + 50)} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">Show more ({total - rows.length} left)</button>
      ) : null}
    </PhonePage>
  );
};

const WEEK = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const GROUP_TONE: Record<Entry['group'], 'warning' | 'info' | 'destructive' | 'secondary'> = { reply: 'warning', hearing: 'info', clock: 'destructive', case: 'secondary' };
const GROUP_WORD: Record<Entry['group'], string> = { reply: 'Reply', hearing: 'Hearing', clock: 'Appeal', case: 'Case date' };
const DOT: Record<Entry['group'], string> = { reply: 'bg-warning', hearing: 'bg-info', clock: 'bg-destructive', case: 'bg-muted-foreground' };

function dayHead(day: string, today: string): string {
  const d = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  const wd = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const label = `${wd} ${fmtDate(day).replace(/ \d{4}$/, '')}`;
  return d === 0 ? `Today · ${label}` : d === 1 ? `Tomorrow · ${label}` : `${label} · in ${d} days`;
}

export const CalendarPhone: React.FC = () => {
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const { m: master } = useMaster();
  const { scope } = useMasterScope(master, user?.id ?? null);
  const today = istToday();
  const view: 'agenda' | 'month' = sp.get('view') === 'month' ? 'month' : 'agenda';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('date') || '') ? (sp.get('date') as string) : today;
  const monthKey = /^\d{4}-\d{2}$/.test(sp.get('month') || '') ? (sp.get('month') as string) : day.slice(0, 7);
  const [y, mo] = monthKey.split('-').map(Number);
  const grid = useMemo(() => monthGrid(y, mo - 1), [y, mo]);
  const [kind, setKind] = useState<'all' | Entry['group']>('all');
  const [from, to] = view === 'agenda' ? [today, addDays(today, 60)] : [grid[0], grid[41]];
  const q = useQuery({ queryKey: ['notice-calendar', from, to, false], queryFn: () => loadCalendar(from, to) });
  const cd = useQuery({ queryKey: ['notice-case-dates', from, to], queryFn: () => loadCaseDates(from, to) });
  const cal = (q.data ?? []).filter((it) => (it.notice_id ? inScope(scope, it) : !master.client || it.client_id === master.client));
  const all = mergeCalendar(cal, (cd.data ?? []).filter((k) => !master.client || k.client_id === master.client))
    .sort((a, b) => a.day.localeCompare(b.day) || a.group.localeCompare(b.group));
  const shown = all.filter((e) => kind === 'all' || e.group === kind);
  const byDay = new Map<string, Entry[]>();
  shown.forEach((e) => byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]));
  const set = (patch: Record<string, string | null>) => setSp((prev) => {
    const n = new URLSearchParams(prev);
    Object.entries(patch).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    return n;
  }, { replace: true });
  const count = (g: Entry['group']) => all.filter((e) => e.group === g).length;
  const row = (e: Entry) => (
    <ListRow key={e.key} to={e.href} leading={<Tag tone={GROUP_TONE[e.group]}>{GROUP_WORD[e.group]}</Tag>}
      title={e.head} sub={e.sub || undefined} />
  );
  const ics = () => downloadIcs(shown.map((e) => ({ uid: e.key, date: e.day, title: `${e.badge}: ${e.head}`, description: e.sub })),
    `GST notices ${view === 'agenda' ? 'next 60 days' : `${MONTHS[mo - 1]} ${y}`}.ics`);

  return (
    <PhonePage title="Calendar" action={<HeadIcon label="Add to phone calendar" onClick={ics}><CalendarPlus className="h-5 w-5" /></HeadIcon>}>
      <NoticesPhoneNav />
      <Segmented label="Agenda or month" value={view} onChange={(v) => set({ view: v === 'month' ? 'month' : null })}
        options={[{ key: 'agenda', label: 'Agenda' }, { key: 'month', label: 'Month' }]} />
      <ChipRow label="Kind" value={kind} onChange={(k) => setKind(k as typeof kind)}
        chips={[{ key: 'all', label: 'All', count: all.length }, { key: 'reply', label: 'Replies', count: count('reply') }, { key: 'hearing', label: 'Hearings', count: count('hearing') },
          { key: 'clock', label: 'Appeal days', count: count('clock') }, { key: 'case', label: 'Case dates', count: count('case') }]} />
      {q.isLoadingError ? <PhoneError what="the calendar" error={q.error} onRetry={() => q.refetch()} /> : null}
      {view === 'month' ? (
        <>
          <section className="rounded-2xl border border-border/60 bg-card p-3 shadow-sm">
            <div className="mb-2 flex items-center justify-between">
              <button type="button" aria-label="Previous month" className="flex h-11 w-11 items-center justify-center text-primary"
                onClick={() => set({ month: new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7) })}><ChevronLeft className="h-5 w-5" /></button>
              <h2 className="text-[17px] font-semibold">{MONTHS[mo - 1]} {y}</h2>
              <button type="button" aria-label="Next month" className="flex h-11 w-11 items-center justify-center text-primary"
                onClick={() => set({ month: new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7) })}><ChevronRight className="h-5 w-5" /></button>
            </div>
            <div className="grid grid-cols-7 text-center text-xs text-muted-foreground">{WEEK.map((w, i) => <span key={i} className="py-1">{w}</span>)}</div>
            <div className="grid grid-cols-7">
              {grid.map((d) => {
                const es = byDay.get(d) ?? [];
                const groups = [...new Set(es.map((e) => e.group))];
                const inMonth = d.startsWith(monthKey);
                return (
                  <button key={d} type="button" onClick={() => set({ date: d })} aria-label={`${fmtDate(d)}, ${es.length} items`} aria-pressed={d === day}
                    className={cn('flex h-11 flex-col items-center justify-center rounded-lg text-[15px] tabular-nums', !inMonth && 'text-muted-foreground/50',
                      d === day && 'bg-primary text-primary-foreground', d === today && d !== day && 'font-bold text-primary')}>
                    {Number(d.slice(8))}
                    <span className="flex h-1.5 gap-0.5">{groups.slice(0, 3).map((g) => <span key={g} className={cn('h-1.5 w-1.5 rounded-full', d === day ? 'bg-primary-foreground' : DOT[g])} />)}</span>
                  </button>
                );
              })}
            </div>
          </section>
          {(byDay.get(day) ?? []).length ? <ListGroup label={dayHead(day, today)}>{(byDay.get(day) ?? []).map(row)}</ListGroup>
            : <EmptyState title="Nothing on this day" body={fmtDate(day)} />}
        </>
      ) : q.isLoading ? <SkeletonList rows={6} />
        : !shown.length ? <EmptyState title="Nothing in the next 60 days" />
        : [...byDay.entries()].map(([d, es]) => <ListGroup key={d} label={dayHead(d, today)}>{es.map(row)}</ListGroup>)}
    </PhonePage>
  );
};

// Change history on the phone: who changed what, and when. Filters (client,
// month, page, person) in a sheet; each change a row (page and action, who,
// when, client), opening its lines. The record is read-only. The data, the
// words of each change and the Excel export are ChangeHistoryPage's own.
import React, { useState } from 'react';
import { History, SlidersHorizontal, Share } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ActionBar, EmptyState, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import {
  HISTORY_PAGES, describeChange, formatStamp, monthLabel, pageOfTable, tableLabel, whoLabel, whoNote,
  type HistoryFilters, type HistoryRow,
} from '@/lib/changeHistory';
import { Hint, ToneWord } from './parts';

type ChangeView = ReturnType<typeof describeChange>;

export interface ChangeHistoryPhoneProps {
  allowed: boolean;
  rows: HistoryRow[];
  loading: boolean;
  error: string | null;
  hasNext: boolean;
  fetchingNext: boolean;
  onNext: () => void;
  /** Changes were made since the list was read, and older pages are open. */
  hasNewer: boolean;
  onShowNewer: () => void;
  view: (r: HistoryRow) => ChangeView;
  clientName: (id: string | null) => string;
  clients: { id: string; name: string }[];
  staff: { user_id: string; first_name: string }[];
  months: { value: string; label: string }[];
  filters: HistoryFilters;
  onFilters: (patch: Partial<HistoryFilters>) => void;
  onClear: () => void;
  defaulted: boolean;
  canExport: boolean;
  exporting: boolean;
  onExport: () => void;
}

const Select: React.FC<{ label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }> = ({ label, value, onChange, options }) => (
  <label className="flex flex-col gap-1.5 text-[13px] font-medium">{label}
    <select value={value} onChange={(e) => onChange(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  </label>
);

export const ChangeHistoryPhone: React.FC<ChangeHistoryPhoneProps> = (p) => {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [open, setOpen] = useState<HistoryRow | null>(null);
  if (!p.allowed) {
    return <PhonePage title="Change history" back><EmptyState title="Not open to you" body="Change history needs the duty View change history." /></PhonePage>;
  }
  const f = p.filters;
  const on = [f.clientId && p.clientName(f.clientId), f.month && monthLabel(f.month), f.financialYear && `FY ${f.financialYear}`,
    f.page && HISTORY_PAGES.find((x) => x.key === f.page)?.label, f.actorId && p.staff.find((s) => s.user_id === f.actorId)?.first_name].filter(Boolean) as string[];
  const ov = open ? p.view(open) : null;

  return (
    <PhonePage title="Change history" subtitle={on.length ? on.join(' · ') : p.defaulted ? 'Last 30 days, every client' : undefined}
      action={(
        <button type="button" onClick={() => setFiltersOpen(true)} aria-label="Filters" className="flex h-11 w-11 items-center justify-center rounded-full text-primary">
          <SlidersHorizontal className="h-[22px] w-[22px]" aria-hidden />
        </button>
      )}
      actionBar={p.canExport ? <ActionBar primary={{ label: 'Share Excel', icon: <Share className="h-5 w-5" aria-hidden />, onClick: p.onExport, busy: p.exporting }} /> : undefined}>
      {p.error ? <Hint className="text-destructive">The change history could not be loaded: {p.error}</Hint> : null}
      {p.hasNewer ? (
        <button type="button" onClick={p.onShowNewer} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">
          New changes: show
        </button>
      ) : null}
      {p.loading ? <SkeletonList rows={6} /> : p.rows.length === 0 ? (
        <EmptyState icon={<History className="h-6 w-6" />} title="No changes recorded" body={on.length ? 'Nothing matches these filters.' : 'Changes appear here as soon as anyone saves.'} />
      ) : (
        <ListGroup>
          {p.rows.map((r) => {
            const v = p.view(r);
            const page = pageOfTable(r.table_name)?.label ?? tableLabel(r.table_name);
            return (
              <ListRow key={r.key} onClick={() => setOpen(r)} title={`${page} · ${v.action}`}
                sub={[whoLabel(r), formatStamp(r.at), r.client_id ? p.clientName(r.client_id) : null].filter(Boolean).join(' · ')}
                trailing={v.badge ? <ToneWord tone="warn">Manual</ToneWord> : r.op === 'DELETE' ? <ToneWord tone="bad">Deleted</ToneWord> : null} />
            );
          })}
        </ListGroup>
      )}
      {p.hasNext ? (
        <button type="button" onClick={p.onNext} disabled={p.fetchingNext} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold">
          {p.fetchingNext ? 'Loading…' : 'Load more'}
        </button>
      ) : null}
      {p.rows.length ? <Hint>{p.rows.length.toLocaleString('en-IN')} changes shown. The record cannot be edited or deleted.</Hint> : null}

      <Drawer shouldScaleBackground={false} open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DrawerContent className="max-h-[92dvh] px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          {open && ov ? (
            <div className="overflow-y-auto">
              <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{ov.action}</DrawerTitle>
              <DrawerDescription className="text-sm">
                {[pageOfTable(open.table_name)?.label ?? tableLabel(open.table_name), open.row_label, open.client_id ? p.clientName(open.client_id) : null,
                  open.period_month ? monthLabel(open.period_month) : open.financial_year ? `FY ${open.financial_year}` : null].filter(Boolean).join(' · ')}
              </DrawerDescription>
              <p className="mt-2 text-[13px] text-muted-foreground">{whoLabel(open)}{whoNote(open) ? ` (${whoNote(open)})` : ''} · {formatStamp(open.at)}</p>
              <ul className="mt-3 divide-y divide-border/60 rounded-2xl border border-border/60 bg-card px-4">
                {ov.lines.map((l) => (
                  <li key={l.field} className="py-2.5 text-[15px]">
                    <span className="block text-[13px] text-muted-foreground">{l.label}</span>
                    {open.op === 'UPDATE'
                      ? <><span className="line-through decoration-muted-foreground/60">{l.old}</span>{' → '}<span className="font-medium">{l.new}</span></>
                      : <span className={open.op === 'DELETE' ? 'line-through' : 'font-medium'}>{l.old || l.new}</span>}
                  </li>
                ))}
              </ul>
              {ov.badge ? <p className="mt-3 rounded-xl bg-warning/20 px-3 py-2 text-[13px]">{ov.badge}</p> : null}
              {ov.note ? <p className="mt-2 text-xs text-muted-foreground">{ov.note}</p> : null}
            </div>
          ) : <DrawerTitle className="sr-only">Change</DrawerTitle>}
        </DrawerContent>
      </Drawer>

      <Drawer shouldScaleBackground={false} open={filtersOpen} onOpenChange={setFiltersOpen}>
        <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">Filters</DrawerTitle>
          <DrawerDescription className="text-sm">Nothing chosen: the last 30 days.</DrawerDescription>
          <div className="mt-3 flex flex-col gap-3">
            <Select label="Client" value={f.clientId ?? ''} onChange={(v) => p.onFilters({ clientId: v || null })}
              options={[{ value: '', label: 'All clients' }, ...p.clients.map((c) => ({ value: c.id, label: c.name }))]} />
            <Select label="Month" value={f.month ?? ''} onChange={(v) => p.onFilters({ month: v || null, financialYear: null })}
              options={[{ value: '', label: 'Any month' }, ...p.months]} />
            <Select label="Page" value={f.page ?? ''} onChange={(v) => p.onFilters({ page: (v || null) as HistoryFilters['page'], table: null })}
              options={[{ value: '', label: 'All pages' }, ...HISTORY_PAGES.map((x) => ({ value: x.key, label: x.label }))]} />
            <Select label="Person" value={f.actorId ?? ''} onChange={(v) => p.onFilters({ actorId: v || null })}
              options={[{ value: '', label: 'Anyone' }, ...p.staff.map((s) => ({ value: s.user_id, label: s.first_name }))]} />
          </div>
          <div className="mt-5 flex gap-2.5">
            <button type="button" onClick={() => { p.onClear(); setFiltersOpen(false); }} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Clear</button>
            <button type="button" onClick={() => setFiltersOpen(false)} className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground">Show</button>
          </div>
        </DrawerContent>
      </Drawer>
    </PhonePage>
  );
};

export default ChangeHistoryPhone;

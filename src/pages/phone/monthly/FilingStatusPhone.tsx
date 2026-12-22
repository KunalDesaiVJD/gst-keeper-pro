// Filing status on the phone (Phase 3, board PGaFiling): every client for the
// period and one return, a progress number, status chips, and one filing
// record with its ARN, date, source and the filed PDF (a /d/ link). Filed,
// ARN, date and PDF come only from a pull started on the desktop or an
// allowed manual attach (docs/FILING_STATUS_PULL_ONLY.md): the phone never
// types them and never starts a pull.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, MoreHorizontal, Search } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { generateFilingRecords, type FilingClient, type GeneratedFilingRecord } from '@/lib/filingRecords';
import { filingSourceText } from '@/lib/filingPull';
import { docHref } from '@/lib/docLinks';
import type { ReturnType } from '@/types';
import type { SchemeHistoryEntry } from '@/utils/schemeResolver';
import {
  ActionSheet, ChipRow, DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList,
} from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { Initials, Pill, dayLabel, whenLabel, type Tone } from './common';

type Rec = GeneratedFilingRecord & { filed_source?: string | null; manual_allowance_id?: string | null; pdf_note?: string | null; date_note?: string | null; pulled_at?: string | null; pushed_at?: string | null };

const RETURNS: ReturnType[] = ['GSTR-1', 'GSTR-3B', 'ITC-04', 'GSTR-6', 'GSTR-7', 'CMP-08'];
const DUE_DAY: Record<string, number> = { 'GSTR-1': 11, 'GSTR-3B': 20, 'ITC-04': 25, 'GSTR-6': 13, 'GSTR-7': 10, 'CMP-08': 18 };

type Filter = 'all' | 'overdue' | 'pending' | 'filed';

/** The return's due date for the period: the due day of the following month. */
function dueDate(returnType: string, period: string): Date | null {
  const [mm, yyyy] = period.split('/').map(Number);
  const day = DUE_DAY[returnType];
  if (!mm || !yyyy || !day) return null;
  return new Date(yyyy, mm, day, 23, 59, 59);
}

const statusTone = (s: string): Tone => (s === 'Filed' ? 'ok' : s === 'Mismatch in Data' ? 'bad' : s === 'Data Pending' ? 'warn' : 'info');

const FilingStatusPhone: React.FC = () => {
  const { selectedMonth } = useMonth();
  const { setSelectedClientId } = useClient();
  const [ret, setRet] = useState<ReturnType>('GSTR-1');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [clients, setClients] = useState<FilingClient[]>([]);
  const [rows, setRows] = useState<Rec[]>([]);
  const [schemes, setSchemes] = useState<Record<string, SchemeHistoryEntry[]>>({});
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Rec | null>(null);
  const [more, setMore] = useState(false);

  // The same reads as the desktop Filing Status (clients by named columns,
  // the month's filing rows, the scheme history), then the shared generator.
  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const mine = ++seq.current;
    const [c, f, s] = await Promise.all([
      supabase.from('clients').select('id, name, gstin, mobile, email, assigned_accountant, registration_type, regular_sub_type, builder_itc_type, selected_returns, registration_date, cancellation_date, registration_cancellation_date, inactive_at_hand, returns_filing, target_date_group1, target_date_group2').order('name'),
      supabase.from('filing_status').select('*').eq('period_month', selectedMonth),
      supabase.from('client_scheme_history').select('*').order('effective_from_date', { ascending: true }),
    ]);
    if (mine !== seq.current) return; // another month, or a newer read, answers
    if (quiet && (c.error || f.error || s.error)) throw c.error ?? f.error ?? s.error;
    if (c.error || f.error) toast.error('Could not load Filing Status.');
    setClients((c.data ?? []) as FilingClient[]);
    setRows((f.data ?? []) as Rec[]);
    const map: Record<string, SchemeHistoryEntry[]> = {};
    for (const e of (s.data ?? []) as (SchemeHistoryEntry & { client_id: string })[]) (map[e.client_id] ??= []).push(e);
    setSchemes(map);
    setLoading(false);
  }, [selectedMonth]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useLiveChanges(['filing_status', 'clients', 'client_scheme_history'], { period: selectedMonth, minGapMs: 5_000 }, () => load(true));

  const records = useMemo(() => {
    const lookup: Record<string, number> = {};
    for (const c of clients) {
      const g1 = c.target_date_group1 ?? 11;
      const g2 = c.target_date_group2 ?? 20;
      for (const r of ['GSTR-1', 'GSTR-1 (IFF)', 'GSTR-7', 'GSTR-6']) lookup[`${c.id}__${r}`] = g1;
      for (const r of ['GSTR-3B', 'GSTR-3B (Q)', 'ITC-04', 'CMP-08']) lookup[`${c.id}__${r}`] = g2;
    }
    return generateFilingRecords({ displayReturnType: ret, clients, filingRecords: rows, schemeHistoryMap: schemes, selectedMonth, targetDateLookup: lookup }) as Rec[];
  }, [ret, clients, rows, schemes, selectedMonth]);

  const due = dueDate(ret, selectedMonth);
  const pastDue = !!due && Date.now() > due.getTime();
  const isOverdue = (r: Rec) => r.status !== 'Filed' && pastDue;
  const counts = {
    all: records.length,
    filed: records.filter((r) => r.status === 'Filed').length,
    overdue: records.filter(isOverdue).length,
    pending: records.filter((r) => r.status !== 'Filed').length,
  };
  const needle = q.trim().toLowerCase();
  const shown = records
    .filter((r) => filter === 'all' || (filter === 'filed' ? r.status === 'Filed' : filter === 'overdue' ? isOverdue(r) : r.status !== 'Filed'))
    .filter((r) => !needle || (r.clientName ?? '').toLowerCase().includes(needle))
    .sort((a, b) => Number(a.status === 'Filed') - Number(b.status === 'Filed') || (a.clientName ?? '').localeCompare(b.clientName ?? ''));

  const daysLate = due ? Math.max(0, Math.floor((Date.now() - due.getTime()) / 86_400_000)) : 0;

  return (
    <PhonePage title="Filing status" subtitle={`${periodLabel(selectedMonth)} returns`}
      action={<button type="button" aria-label="More" onClick={() => setMore(true)} className="flex h-11 w-11 items-center justify-center rounded-full text-primary"><MoreHorizontal className="h-5 w-5" /></button>}>
      <ChipRow label="Return" value={ret} onChange={(k) => { setRet(k as ReturnType); setFilter('all'); }}
        chips={RETURNS.map((r) => ({ key: r, label: r }))} />
      <KpiTile label={`${ret} filed${due ? ` · due ${dayLabel(due.toISOString().slice(0, 10)).slice(0, 6)}${pastDue ? ', passed' : ''}` : ''}`}
        value={loading ? '…' : `${counts.filed} / ${counts.all}`}
        sub={counts.overdue ? `${counts.overdue} overdue` : counts.pending ? `${counts.pending} not filed yet` : 'Every client filed'} />
      <ChipRow label="Status" value={filter} onChange={(k) => setFilter(k as typeof filter)} chips={[
        { key: 'all', label: 'All', count: counts.all },
        { key: 'overdue', label: 'Overdue', count: counts.overdue },
        { key: 'pending', label: 'Pending', count: counts.pending },
        { key: 'filed', label: 'Filed', count: counts.filed },
      ]} />
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
        <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client" aria-label="Search client" className="min-w-0 flex-1 bg-transparent text-base outline-none" />
      </label>
      {loading ? <SkeletonList rows={6} /> : shown.length === 0 ? (
        <EmptyState title="No returns here" body={records.length ? 'Nothing matches this filter.' : `No client files ${ret} for ${periodLabel(selectedMonth)}.`} />
      ) : (
        <ListGroup>
          {shown.map((r) => (
            <ListRow key={`${r.client_id}-${r.return_type}`} onClick={() => setOpen(r)} leading={<Initials name={r.clientName ?? ''} />}
              title={r.clientName ?? 'Client'}
              sub={r.status === 'Filed' ? `Filed ${dayLabel(r.filed_date)}${r.arn ? ` · ARN ${r.arn}` : ''}` : `${r.status}${r.remarks ? ` · ${r.remarks}` : ''}${isOverdue(r) && daysLate ? ` · ${daysLate} days late` : ''}`}
              trailing={<Pill tone={isOverdue(r) ? 'bad' : statusTone(r.status)}>{isOverdue(r) ? 'Overdue' : r.status === 'Filed' ? 'Filed' : 'Pending'}</Pill>} />
          ))}
        </ListGroup>
      )}
      <DeskOnlyNote kind="pull" fact="Filed, ARN, date and PDF come from a pull there, or a manual attach the Firm Admin allowed." />

      <RecordSheet rec={open} onClose={() => setOpen(null)} onOpenClient={(id) => setSelectedClientId(id)} />
      <ActionSheet open={more} onOpenChange={setMore} title="Filing status" groups={[{
        key: 'view', items: [
          { key: 'refresh', label: 'Refresh', onSelect: () => { setLoading(true); void load(); } },
        ],
      }]} />
    </PhonePage>
  );
};

/** One filing record: the ARN biggest, then date, source and the PDF. */
const RecordSheet: React.FC<{ rec: Rec | null; onClose: () => void; onOpenClient: (id: string) => void }> = ({ rec, onClose, onOpenClient }) => {
  const source = rec ? filingSourceText(rec, null, {}) : null;
  const pdf = rec?.return_pdf_url ? docHref(rec.return_pdf_url) : undefined;
  return (
    <Drawer shouldScaleBackground={false} open={!!rec} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DrawerContent className="px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="pt-2 text-center text-[13px] font-semibold text-muted-foreground">{rec ? `${rec.return_type} · ${rec.clientName ?? ''}` : ''}</DrawerTitle>
        <DrawerDescription className="sr-only">Filing record</DrawerDescription>
        {rec ? (
          <div className="mt-3 flex flex-col gap-3">
            <section className="rounded-2xl border border-border/60 bg-card px-4 py-3.5">
              <div className="text-[13px] font-medium text-muted-foreground">ARN</div>
              <div className="font-heading text-[22px] font-semibold tabular-nums">{rec.arn || (rec.status === 'Filed' ? 'Not read yet' : 'Not filed')}</div>
              <div className="mt-1"><Pill tone={statusTone(rec.status)}>{rec.status}</Pill></div>
            </section>
            <KeyValueCard rows={[
              { label: 'Filed on', value: rec.filed_date ? dayLabel(rec.filed_date) : '—' },
              { label: 'Source', value: source ?? '—' },
              ...(rec.pulled_at ? [{ label: 'Pulled', value: whenLabel(rec.pulled_at) }] : []),
              ...(rec.pushed_at ? [{ label: 'Pushed', value: whenLabel(rec.pushed_at) }] : []),
              ...(rec.remarks ? [{ label: 'Remarks', value: rec.remarks }] : []),
            ]} note={rec.pdf_note || rec.date_note || undefined} />
            {pdf ? (
              <a href={pdf} target="_blank" rel="noopener noreferrer"
                className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground">
                <FileText className="h-4 w-4" aria-hidden /> Open filed PDF
              </a>
            ) : (
              <p className="text-center text-sm text-muted-foreground">{rec.status === 'Filed' ? 'No checked PDF yet. A pull on the desktop brings it.' : 'The PDF comes with the filing.'}</p>
            )}
            <button type="button" onClick={() => { onOpenClient(rec.client_id); onClose(); }} className="h-12 rounded-xl border border-input bg-card text-base font-semibold">
              Make this the selected client
            </button>
          </div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
};

export default FilingStatusPhone;

// 2B & reconciliation on the phone (Phase 3, boards PGaImport and PGaReco):
// Import 2B (the month by treatment, the document list, and Pending items),
// the reconciliation ledger (read-only: Not in 2B / Not in Books), and
// Suspended reco (the opening and the database's own gate answer).
//
// The money rules live in the database and the libs (CLAUDE.md, "Import 2B →
// 2B Reconciliation"): the phone writes only Pending items' one-call
// decisions the desktop offers, through the very same call and guards
// (updatePendingEntry with EXPECT_AWAITING_BOOK_ENTRY / EXPECT_AWAITING_RECLAIM,
// the month's state from twob_month_state, the month's import lock). A
// treatment change, Link & Reclaim, a re-import or a Liberal client's edit
// stay on the desktop; pulls never start here.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Search } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { periodMonthLabel, fetchImport2BEligibleTotal, fetchImport2BCreditNotes } from '@/lib/postImport2B';
import { OPEN_MONTH, fetchTwobMonthState, monthName, PRIOR_MONTH_DOCS_MSG, type TwobMonthState } from '@/lib/twobPriorMonth';
import {
  EXPECT_AWAITING_BOOK_ENTRY, EXPECT_AWAITING_RECLAIM, expenseOutPatch, updatePendingEntry,
} from '@/lib/twobPendingWrites';
import { TWOB_ACTION_LABEL, docLabel, signedEffect, type TwobDocLike } from '@/lib/twobDocs';
import { checkGstr3bPushGate, gatePartLabel, headsTally, type GateRecoPart, type Gstr3bGateResult } from '@/lib/gstr3bPushGate';
import { readSuspendedRecoInputs } from '@/lib/suspendedRecoCalc';
import {
  ChipRow, DecisionSheet, DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow,
  PhonePage, Segmented, SkeletonList, TableCard,
} from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { useLiveChanges } from '@/lib/live/useLive';
import { GSTR3B_GATE_TABLES } from '@/lib/gstr3bLive';
import { ChooseClient, HeadsGrid, Pill, dayLabel, figure, rupee, usePhoneClient, whenLabel, type Tone } from './common';

import { TwobPortalCheckPhone } from '@/components/reco/TwobPortalCheckCard';
import { useTwobPortalCheck } from '@/lib/useTwobPortalCheck';

export type TwoBView = 'import' | 'reco' | 'suspended';

const IMPORT_RUNNING_MSG = 'This month is being imported, posted, saved or deleted. Wait for that to finish, then try again.';

/** An import of the month running in another tab of this browser (the desktop's Web Lock). */
async function importRunning(clientId: string, month: string): Promise<boolean> {
  try {
    const snap = await Promise.race([navigator.locks?.query?.(), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    return !!snap?.held?.some((l) => l.name === `gstk-import2b:${clientId}:${month}`);
  } catch { return false; }
}

const tax = (h: { igst?: number | null; cgst?: number | null; sgst?: number | null }) =>
  (Number(h.igst) || 0) + (Number(h.cgst) || 0) + (Number(h.sgst) || 0);
/** A ledger entry's ITC (input_igst + input_cgst + input_sgst). */
const taxIn = (h: { input_igst?: number | null; input_cgst?: number | null; input_sgst?: number | null }) =>
  (Number(h.input_igst) || 0) + (Number(h.input_cgst) || 0) + (Number(h.input_sgst) || 0);

const TwoBPhone: React.FC<{ initial?: TwoBView }> = ({ initial = 'import' }) => {
  const [view, setView] = useState<TwoBView>(initial);
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const title = view === 'import' ? 'Import 2B' : view === 'reco' ? '2B reconciliation' : 'Suspended reco';
  return (
    <PhonePage title={title} subtitle={client ? `${client.name} · ${periodLabel(selectedMonth)}` : undefined}>
      <Segmented label="2B and reconciliation" value={view} onChange={(k) => setView(k as typeof view)} options={[
        { key: 'import', label: 'Import 2B' }, { key: 'reco', label: 'Reconciliation' }, { key: 'suspended', label: 'Suspended' },
      ]} />
      {!selectedClientId ? <ChooseClient what="2B" /> : view === 'import'
        ? <ImportView clientId={selectedClientId} month={selectedMonth} />
        : view === 'reco'
          ? <RecoView clientId={selectedClientId} month={selectedMonth} liberal={!!client?.liberal_2b_reconciliation} />
          : <SuspendedView clientId={selectedClientId} month={selectedMonth} />}
    </PhonePage>
  );
};

// ---- Import 2B ---------------------------------------------------------------

interface DocRow extends TwobDocLike {
  id: string; supplier_name: string | null; supplier_invoice_number: string | null; date: string | null;
  itc_action: string; reverse_charge: boolean; imported_at: string | null;
}
interface PendingBook { id: string; date: string; supplier_name: string; supplier_invoice_number: string | null; input_igst: number; input_cgst: number; input_sgst: number; period_month: string }
interface Pending2B { id: string; date: string; supplier_name: string; supplier_invoice_number: string | null; input_igst: number; input_cgst: number; input_sgst: number; reversal_month: string | null }

const ACTION_ORDER = ['MATCHED', 'MISMATCHED', 'NOT_IN_BOOKS', 'RECLAIM', 'INELIGIBLE', 'ITC_OF_OTHERS', 'HELD'];
const actionTone = (a: string): Tone => (a === 'MATCHED' ? 'ok' : a === 'MISMATCHED' || a === 'HELD' ? 'warn' : a === 'NOT_IN_BOOKS' ? 'info' : 'neutral');

const ImportView: React.FC<{ clientId: string; month: string }> = ({ clientId, month }) => {
  const { user, isStaffRole } = useAuth();
  const [tab, setTab] = useState<'summary' | 'documents' | 'pending'>('summary');
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [counted, setCounted] = useState<{ igst: number; cgst: number; sgst: number } | null>(null);
  const [books, setBooks] = useState<PendingBook[]>([]);
  const [reclaims, setReclaims] = useState<Pending2B[]>([]);
  const [state, setState] = useState<TwobMonthState>(OPEN_MONTH);
  const [actionFilter, setActionFilter] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [expenseFor, setExpenseFor] = useState<Pending2B | null>(null);
  const [loadKey, setLoadKey] = useState(`${clientId}|${month}`);

  const portalCheck = useTwobPortalCheck(docs ? clientId : null, month);

  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const key = `${clientId}|${month}`;
    const n = ++seq.current;
    setLoadKey(key);
    try {
      const [d, eligible, notes, b, r, st] = await Promise.all([
        fetchAllRows<DocRow>('twob_import_docs', 'id, supplier_name, supplier_invoice_number, date, itc_action, reverse_charge, imported_at, doc_type, is_amendment, original_doc_type, taxable_value, input_igst, input_cgst, input_sgst, cess, base_taxable_value, base_input_igst, base_input_cgst, base_input_sgst, base_cess, ims_reduce_required, declared_igst, declared_cgst, declared_sgst, declared_cess',
          (qq) => qq.eq('client_id', clientId).eq('period_month', month).order('id')),
        fetchImport2BEligibleTotal(clientId, month),
        fetchImport2BCreditNotes(clientId, month),
        supabase.from('bills_not_in_books').select('id, date, supplier_name, supplier_invoice_number, input_igst, input_cgst, input_sgst, period_month')
          .eq('client_id', clientId).eq('period_month', month).is('book_entry_month', null).order('date'),
        supabase.from('bills_not_in_2b').select('id, date, supplier_name, supplier_invoice_number, input_igst, input_cgst, input_sgst, reversal_month')
          .eq('client_id', clientId).eq('period_month', month).is('reclaim_month', null).is('reclaim_subtype', null).order('date'),
        fetchTwobMonthState(clientId, month),
      ]);
      if (b.error) throw b.error;
      if (r.error) throw r.error;
      if (n !== seq.current) return; // another month, or a newer read, answers
      setDocs(d.filter((x) => !x.reverse_charge));
      setCounted({
        igst: eligible.igst - notes.total.igst, cgst: eligible.cgst - notes.total.cgst, sgst: eligible.sgst - notes.total.sgst,
      });
      setBooks((b.data ?? []) as PendingBook[]);
      setReclaims((r.data ?? []) as Pending2B[]);
      setState(st);
    } catch (e) {
      if (quiet) throw e;
      if (n !== seq.current) return;
      toast.error(`Could not load Import 2B: ${(e as Error).message}`);
      setDocs([]);
    }
  }, [clientId, month]);

  useEffect(() => { setDocs(null); void load(); }, [load]);
  // Any month of the client: whether this one is a prior month depends on the later ones.
  useLiveChanges(['twob_import_docs', 'bills_not_in_2b', 'bills_not_in_books', 'filing_status', 'twob_ever_filed'], { clientId, minGapMs: 5_000 }, async () => {
    if (busy.size) throw new Error('A decision is being saved; read again after it.');
    await load(true);
  });

  const byAction = useMemo(() => {
    const m = new Map<string, { n: number; tax: number }>();
    for (const d of docs ?? []) {
      const e = m.get(d.itc_action) ?? { n: 0, tax: 0 };
      e.n += 1; e.tax += tax(signedEffect(d));
      m.set(d.itc_action, e);
    }
    return ACTION_ORDER.filter((a) => m.has(a)).map((a) => ({ action: a, ...m.get(a)! }));
  }, [docs]);

  const isOwnClient = user?.role === 'client' && user.id === clientId;
  const readOnly = state.isPrior || !(isStaffRole() || isOwnClient);
  const label = periodMonthLabel(month);
  const scope = { clientId, period: month };
  const current = loadKey === `${clientId}|${month}`;

  const guard = async (): Promise<boolean> => {
    if (!current) { toast.error('That row belongs to another client or month. Nothing was saved.'); return false; }
    if (readOnly) { toast.error(state.isPrior ? PRIOR_MONTH_DOCS_MSG : 'Only the firm\'s staff, or this client\'s own login, record these.'); return false; }
    if (await importRunning(clientId, month)) { toast.error(IMPORT_RUNNING_MSG); return false; }
    return true;
  };
  const mark = (id: string, on: boolean) => setBusy((prev) => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n; });

  // "Booked in <this month>": the desktop's call, written only while the entry still awaits a book entry.
  const book = async (row: PendingBook) => {
    if (busy.has(row.id) || !(await guard())) return;
    mark(row.id, true);
    try {
      const res = await updatePendingEntry('bills_not_in_books', row.id, { book_entry_month: label }, user?.id, scope, EXPECT_AWAITING_BOOK_ENTRY);
      if (!res.ok) { toast.error(res.gone ? res.message : `Save failed: ${res.message}`, { duration: 12000 }); if (res.gone) await load(); return; }
      setBooks((prev) => prev.filter((r) => r.id !== row.id));
      toast.success(`${row.supplier_name} booked in ${monthName(month)}.`);
    } finally { mark(row.id, false); }
  };

  // Expense out: the desktop's write-off, only while the entry still awaits a reclaim.
  const expenseOut = async (row: Pending2B) => {
    if (!(await guard())) return;
    const res = await updatePendingEntry('bills_not_in_2b', row.id, expenseOutPatch(label), user?.id, scope, EXPECT_AWAITING_RECLAIM);
    if (!res.ok) { toast.error(res.gone ? res.message : `Save failed: ${res.message}`, { duration: 12000 }); if (res.gone) await load(); return; }
    setReclaims((prev) => prev.filter((r) => r.id !== row.id));
    toast.success('Marked as expense out.');
  };

  if (!docs) return <SkeletonList rows={6} />;

  const total = counted ? tax(counted) : 0;
  const lastImport = docs.reduce<string | null>((a, d) => (d.imported_at && (!a || d.imported_at > a) ? d.imported_at : a), null);
  const needle = q.trim().toLowerCase();
  const shownDocs = docs
    .filter((d) => actionFilter === 'all' || d.itc_action === actionFilter)
    .filter((d) => !needle || `${d.supplier_name ?? ''} ${d.supplier_invoice_number ?? ''}`.toLowerCase().includes(needle));

  return (
    <>
      {state.isPrior ? (
        <div className="flex items-center gap-2 rounded-xl bg-muted px-3.5 py-2.5 text-[13px]"><Lock className="h-4 w-4 flex-none" aria-hidden />{monthName(month)} is filed: its 2B documents and decisions are read-only.</div>
      ) : null}
      <Segmented label="Import 2B" value={tab} onChange={(k) => setTab(k as typeof tab)} options={[
        { key: 'summary', label: 'Summary' }, { key: 'documents', label: `Documents ${docs.length}` }, { key: 'pending', label: `Pending ${books.length + reclaims.length}` },
      ]} />
      {tab === 'summary' ? (
        docs.length === 0 ? <EmptyState title="No 2B imported" body={`Nothing imported for ${periodLabel(month)} yet.`} /> : (
          <>
            <KpiTile label="Counted in ITC summary, 5.1 less 5.3" value={rupee(total)}
              sub={`${docs.length} documents${lastImport ? ` · imported ${whenLabel(lastImport)}` : ''}`} />
            {counted ? <HeadsGrid heads={counted} /> : null}
            <TwobPortalCheckPhone state={portalCheck} quiet />
            <ListGroup label="By treatment">
              {byAction.map((a) => (
                <ListRow key={a.action} onClick={() => { setActionFilter(a.action); setTab('documents'); }}
                  title={TWOB_ACTION_LABEL[a.action] ?? a.action} sub={`${a.n} ${a.n === 1 ? 'document' : 'documents'}`}
                  trailing={rupee(a.tax)} />
              ))}
              <ListRow onClick={() => setTab('pending')} title="Pending items" sub="Awaiting book entry or reclaim" trailing={<Pill tone={books.length + reclaims.length ? 'warn' : 'ok'}>{books.length + reclaims.length}</Pill>} />
            </ListGroup>
          </>
        )
      ) : null}
      {tab === 'documents' ? (
        <>
          <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
            <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Supplier or invoice" aria-label="Search documents" className="min-w-0 flex-1 bg-transparent text-base outline-none" />
          </label>
          <ChipRow label="Treatment" value={actionFilter} onChange={(k) => setActionFilter(k as typeof actionFilter)} chips={[
            { key: 'all', label: 'All', count: docs.length },
            ...byAction.map((a) => ({ key: a.action, label: TWOB_ACTION_LABEL[a.action] ?? a.action, count: a.n })),
          ]} />
          {shownDocs.length === 0 ? <EmptyState title="No documents" body="Nothing matches." /> : (
            <ListGroup>
              {shownDocs.slice(0, 300).map((d) => (
                <ListRow key={d.id} title={d.supplier_name || 'Supplier'}
                  sub={`${d.supplier_invoice_number ?? ''} · ${docLabel(d)}${d.date ? ` · ${dayLabel(d.date)}` : ''}`}
                  trailing={<span className="flex flex-col items-end gap-1"><span>{rupee(tax(signedEffect(d)))}</span><Pill tone={actionTone(d.itc_action)}>{TWOB_ACTION_LABEL[d.itc_action] ?? d.itc_action}</Pill></span>} />
              ))}
            </ListGroup>
          )}
          {shownDocs.length > 300 ? <p className="text-center text-xs text-muted-foreground">Showing 300 of {shownDocs.length}. Search to narrow.</p> : null}
          <p className="px-1 text-xs text-muted-foreground">A document's treatment is changed, and the 2B Excel imported, on the desktop (Import on desktop).</p>
        </>
      ) : null}
      {tab === 'pending' ? (
        <>
          <ListGroup label={`Awaiting book entry · ${books.length}`}>
            {books.length === 0 ? <ListRow title="Nothing awaits a book entry" /> : books.map((r) => (
              <ListRow key={r.id} title={r.supplier_name} sub={`${r.supplier_invoice_number ?? ''} · Not in books · ${rupee(taxIn(r))}`}
                trailing={readOnly ? undefined : (
                  <button type="button" disabled={busy.has(r.id)} onClick={(e) => { e.stopPropagation(); void book(r); }}
                    className="h-11 rounded-lg border border-primary px-2.5 text-[13px] font-semibold text-primary disabled:opacity-50">
                    {busy.has(r.id) ? 'Saving…' : `Booked in ${periodLabel(month)}`}
                  </button>
                )} chevron={false} />
            ))}
          </ListGroup>
          <ListGroup label={`Awaiting reclaim · ${reclaims.length}`}>
            {reclaims.length === 0 ? <ListRow title="Nothing awaits a reclaim" /> : reclaims.map((r) => (
              <ListRow key={r.id} onClick={readOnly ? undefined : () => setExpenseFor(r)} title={r.supplier_name}
                sub={`${r.supplier_invoice_number ?? ''}${r.reversal_month ? ` · reversed ${r.reversal_month}` : ''}`} trailing={rupee(taxIn(r))} />
            ))}
          </ListGroup>
          <p className="px-1 text-xs text-muted-foreground">Link &amp; Reclaim pairs an entry with its 2B document: do it on Import 2B on the desktop.</p>
        </>
      ) : null}
      <DeskOnlyNote kind="pull" fact="Pull 2B there." />
      <DecisionSheet open={!!expenseFor} onOpenChange={(o) => { if (!o) setExpenseFor(null); }} title="Expense out?" destructive confirmLabel="Expense out"
        summary={expenseFor ? <>The ITC of {expenseFor.supplier_name} {expenseFor.supplier_invoice_number ?? ''} ({rupee(taxIn(expenseFor))}) is never coming back: it leaves Awaiting reclaim as expensed out in {monthName(month)}. Undo is on the desktop.</> : null}
        onConfirm={async () => { if (expenseFor) await expenseOut(expenseFor); }} />
    </>
  );
};

// ---- Reconciliation (read-only) ----------------------------------------------

interface LedgerRow {
  id: string; date: string; supplier_name: string; supplier_invoice_number: string | null; taxable_value: number;
  input_igst: number; input_cgst: number; input_sgst: number; reversal_month?: string | null; reclaim_month?: string | null;
  reclaim_subtype?: string | null; book_entry_month?: string | null; is_carried_forward?: boolean | null;
}

const RecoView: React.FC<{ clientId: string; month: string; liberal: boolean }> = ({ clientId, month, liberal }) => {
  const [side, setSide] = useState<'n2b' | 'nib'>('n2b');
  const [data, setData] = useState<{ n2b: LedgerRow[]; nib: LedgerRow[] } | null>(null);
  const [open, setOpen] = useState<LedgerRow | null>(null);
  const seq = useRef(0);
  const load = async (quiet: boolean) => {
    const n = ++seq.current;
    if (!quiet) setData(null);
    const [a, b] = await Promise.all([
      supabase.from('bills_not_in_2b').select('id, date, supplier_name, supplier_invoice_number, taxable_value, input_igst, input_cgst, input_sgst, reversal_month, reclaim_month, reclaim_subtype, is_carried_forward').eq('client_id', clientId).eq('period_month', month).order('date'),
      supabase.from('bills_not_in_books').select('id, date, supplier_name, supplier_invoice_number, taxable_value, input_igst, input_cgst, input_sgst, book_entry_month, is_carried_forward').eq('client_id', clientId).eq('period_month', month).order('date'),
    ]);
    if (n !== seq.current) return;
    if (quiet && (a.error || b.error)) throw a.error ?? b.error;
    if (a.error || b.error) toast.error('Could not load the reconciliation.');
    setData({ n2b: (a.data ?? []) as LedgerRow[], nib: (b.data ?? []) as LedgerRow[] });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the client and month decide
  useEffect(() => { void load(false); }, [clientId, month]);
  useLiveChanges(['bills_not_in_2b', 'bills_not_in_books'], { clientId, period: month, minGapMs: 3_000 }, () => load(true));

  if (!data) return <SkeletonList rows={5} />;
  const sum = (rows: LedgerRow[]) => rows.reduce((t, r) => t + taxIn(r), 0);
  const reclaimed = data.n2b.filter((r) => (r.reclaim_month || '').trim() && r.reclaim_subtype !== 'EXPENSE_OUT');
  const carried = [...data.n2b, ...data.nib].filter((r) => r.is_carried_forward);
  const rows = side === 'n2b' ? data.n2b : data.nib;
  const awaiting = side === 'n2b' ? data.n2b.filter((r) => !(r.reclaim_month || '').trim()) : data.nib.filter((r) => !(r.book_entry_month || '').trim());

  return (
    <>
      <div className="flex items-center gap-2">
        <Pill tone="neutral"><Lock className="mr-1 h-3 w-3" aria-hidden />{liberal ? 'Liberal · edit on desktop' : 'Strict · read-only'}</Pill>
        <span className="text-xs text-muted-foreground">Kept by Import 2B</span>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label={`Not in 2B · ${data.n2b.length}`} value={rupee(sum(data.n2b))} sub="ITC reversed" onClick={() => setSide('n2b')} />
        <KpiTile label={`Not in books · ${data.nib.length}`} value={rupee(sum(data.nib))} sub="Waiting in 2B" onClick={() => setSide('nib')} />
        <KpiTile label={`Reclaimed · ${reclaimed.length}`} value={rupee(sum(reclaimed))} sub="Row 5.4" />
        <KpiTile label={`Carried · ${carried.length}`} value={rupee(sum(carried))} sub="Earlier months" />
      </div>
      <Segmented label="Ledger" value={side} onChange={(k) => setSide(k as typeof side)} options={[{ key: 'n2b', label: 'Not in 2B' }, { key: 'nib', label: 'Not in books' }]} />
      {rows.length === 0 ? <EmptyState title="Nothing on this list" /> : (
        <TableCard title={`${awaiting.length} awaiting · ${rupee(sum(awaiting))}`} rows={rows} rowKey={(r) => r.id}
          columns={[
            { key: 's', header: 'Supplier', cell: (r) => <button type="button" onClick={() => setOpen(r)} className="max-w-[140px] truncate text-left text-primary underline-offset-2 hover:underline">{r.supplier_name}</button> },
            { key: 'i', header: 'Invoice', cell: (r) => r.supplier_invoice_number ?? '' },
            { key: 't', header: 'Tax', numeric: true, cell: (r) => figure(taxIn(r)) },
            { key: 'm', header: side === 'n2b' ? 'Reclaim' : 'Booked', cell: (r) => (side === 'n2b' ? (r.reclaim_subtype === 'EXPENSE_OUT' ? 'Expense out' : r.reclaim_month || 'Awaiting') : r.book_entry_month || 'Awaiting') },
          ]}
          footer={liberal ? 'A Liberal client\'s bills are edited one by one on the desktop.' : 'Kept by Import 2B: decisions are taken there.'} />
      )}
      <LedgerSheet row={open} side={side} onClose={() => setOpen(null)} />
    </>
  );
};

const LedgerSheet: React.FC<{ row: LedgerRow | null; side: 'n2b' | 'nib'; onClose: () => void }> = ({ row, side, onClose }) => (
  <DecisionSheetLike open={!!row} onClose={onClose} title={row ? `${row.supplier_invoice_number ?? ''} ${row.supplier_name}` : ''}>
    {row ? (
      <KeyValueCard rows={[
        { label: 'Date', value: dayLabel(row.date) },
        { label: 'Taxable value', value: figure(row.taxable_value, true), numeric: true },
        { label: 'IGST', value: figure(row.input_igst, true), numeric: true },
        { label: 'CGST', value: figure(row.input_cgst, true), numeric: true },
        { label: 'SGST', value: figure(row.input_sgst, true), numeric: true },
        ...(side === 'n2b'
          ? [{ label: 'Reversed in', value: row.reversal_month || '—' }, { label: 'Reclaim', value: row.reclaim_subtype === 'EXPENSE_OUT' ? `Expense out ${row.reclaim_month ?? ''}` : row.reclaim_month || 'Awaiting' }]
          : [{ label: 'Book entry', value: row.book_entry_month || 'Awaiting' }]),
        ...(row.is_carried_forward ? [{ label: 'Carried', value: 'From an earlier month' }] : []),
      ]} />
    ) : null}
  </DecisionSheetLike>
);

// A read-only bottom sheet (facts only, no confirm).
const DecisionSheetLike: React.FC<{ open: boolean; onClose: () => void; title: string; children: React.ReactNode }> = ({ open, onClose, title, children }) => (
  <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
    <DrawerContent className="px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
      <DrawerTitle className="pt-2 text-center text-[15px] font-semibold">{title}</DrawerTitle>
      <DrawerDescription className="sr-only">{title}</DrawerDescription>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </DrawerContent>
  </Drawer>
);
export { DecisionSheetLike as ReadSheet };

// ---- Suspended reco ------------------------------------------------------------

/** One reco as the GSTR-3B push gate reads it: source, difference by head. */
export const GatePartCard: React.FC<{ name: string; part: GateRecoPart | undefined; opening?: { igst: number; cgst: number; sgst: number } | null }> = ({ name, part, opening }) => {
  if (!part) return <KeyValueCard title={name} rows={[{ label: 'Status', value: 'Not checked' }]} />;
  const tallies = headsTally(part.difference);
  const d = part.difference;
  return (
    <>
      <section className="rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-muted-foreground">{name} · difference</span>
          <Pill tone={tallies ? 'ok' : part.waived ? 'info' : 'bad'}>{tallies ? 'Tallies' : part.waived ? 'Waived' : 'Differs'}</Pill>
        </div>
        <div className="font-heading text-[26px] font-semibold tabular-nums">{rupee(d?.total ?? 0)}</div>
        {d ? <HeadsGrid className="mt-2" heads={{ igst: d.igst, cgst: d.cgst, sgst: d.sgst }} /> : null}
      </section>
      <KeyValueCard rows={[
        { label: 'Opening', value: gatePartLabel(part) || '—' },
        ...(opening ? [{ label: 'Opening · portal', value: rupee(tax(opening)), numeric: true }] : []),
        ...(part.pulled_at ? [{ label: 'Pulled', value: `${whenLabel(part.pulled_at)}${part.pulled_by_name ? ` · ${part.pulled_by_name}` : ''}` }] : []),
        ...(part.override ? [{ label: 'Override', value: `${part.override.by_name ?? 'Someone'}: ${part.override.reason ?? ''}` }] : []),
      ]} />
    </>
  );
};

const SuspendedView: React.FC<{ clientId: string; month: string }> = ({ clientId, month }) => {
  const [gate, setGate] = useState<Gstr3bGateResult | null>(null);
  const [opening, setOpening] = useState<{ igst: number; cgst: number; sgst: number } | null>(null);
  const seq = useRef(0);
  const load = async (quiet: boolean) => {
    const n = ++seq.current;
    if (!quiet) setGate(null);
    const [g, inputs] = await Promise.all([
      checkGstr3bPushGate(clientId, month),
      readSuspendedRecoInputs(clientId, month).catch((e) => { if (quiet) throw e; return null; }),
    ]);
    if (n !== seq.current) return;
    setGate(g);
    const s = inputs?.suspended as Record<string, unknown> | null | undefined;
    setOpening(s ? { igst: Number(s.opening_igst) || 0, cgst: Number(s.opening_cgst) || 0, sgst: Number(s.opening_sgst) || 0 } : null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the client and month decide
  useEffect(() => { void load(false); }, [clientId, month]);
  useLiveChanges(GSTR3B_GATE_TABLES, { clientId, period: month, minGapMs: 5_000 }, () => load(true));

  if (!gate) return <SkeletonList rows={4} />;
  const notPulled = gate.suspended?.status === 'not_pulled' || gate.suspended?.status === 'missing';
  return (
    <>
      {notPulled && gate.suspended?.required_pull ? (
        <div role="note" className="rounded-xl border border-warning/50 bg-warning/10 px-3.5 py-3 text-[13px]">
          <b className="font-semibold">Opening not pulled.</b> From 06/2026 the opening comes only from a portal pull, or a manual entry the Firm Admin allowed. The GSTR-3B push is held until then.
        </div>
      ) : null}
      <GatePartCard name="Suspended reco" part={gate.suspended} opening={opening} />
      <DeskOnlyNote kind="pull" fact="An allowed manual entry and an override with its reason are made on the desktop too." />
    </>
  );
};

export default TwoBPhone;

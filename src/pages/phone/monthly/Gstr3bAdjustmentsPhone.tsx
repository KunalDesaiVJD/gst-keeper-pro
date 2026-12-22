// GSTR-3B adjustments on the phone (Phase 3, board PGbGstr3b phone 4): the
// month's rows with their effect on each table, one row's facts, and Add /
// Remove through the same writes as the desktop (src/lib/gstr3bAdjustmentWrites.ts),
// for a holder of the duty gstr3b_adjustments.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import {
  GSTR3B_ADJ_SOURCES, GSTR3B_TABLE_REF_OPTIONS, addGstr3bAdjustment, deleteGstr3bAdjustment, fetchGstr3bAdjustments,
  isBuilderReversalRow, type Gstr3bAdjustmentForm, type Gstr3bAdjustmentRow,
} from '@/lib/gstr3bAdjustmentWrites';
import { ActionBar, ChipRow, DecisionSheet, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ChooseClient, figure, rupee, usePhoneClient } from './common';
import { ReadSheet } from './TwoBPhone';

const EMPTY: Gstr3bAdjustmentForm = { table_ref: '3.1(a)', label: '', source: 'Manual', reason: '', taxable_value: '', igst: '', cgst: '', sgst: '', cess: '' };
const tax = (r: Gstr3bAdjustmentRow) => (Number(r.igst) || 0) + (Number(r.cgst) || 0) + (Number(r.sgst) || 0) + (Number(r.cess) || 0);

const Gstr3bAdjustmentsPhone: React.FC = () => {
  const { user, can } = useAuth();
  const allowed = can('gstr3b_adjustments');
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const [rows, setRows] = useState<Gstr3bAdjustmentRow[] | null>(null);
  const [open, setOpen] = useState<Gstr3bAdjustmentRow | null>(null);
  const [removing, setRemoving] = useState<Gstr3bAdjustmentRow | null>(null);
  const [adding, setAdding] = useState(false);

  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    if (!selectedClientId) return;
    const mine = ++seq.current;
    try {
      const next = await fetchGstr3bAdjustments(selectedClientId, selectedMonth);
      if (mine === seq.current) setRows(next);
    } catch (e) {
      if (mine !== seq.current) return;
      if (quiet) throw e;
      toast.error(`Could not load adjustments: ${(e as Error).message}`); setRows([]);
    }
  }, [selectedClientId, selectedMonth]);
  useLiveChanges(['gstr3b_adjustments'], { clientId: selectedClientId, period: selectedMonth }, () => load(true));
  useEffect(() => { setRows(null); void load(); }, [load]);

  const byTable = new Map<string, number>();
  for (const r of rows ?? []) byTable.set(r.table_ref, (byTable.get(r.table_ref) ?? 0) + tax(r));

  return (
    <PhonePage title="GSTR-3B adjustments" subtitle={client ? `${client.name} · ${periodLabel(selectedMonth)}` : undefined}
      actionBar={selectedClientId && allowed ? <ActionBar primary={{ label: 'Add adjustment', onClick: () => setAdding(true) }} /> : undefined}>
      {!selectedClientId ? <ChooseClient what="adjustments" /> : !rows ? <SkeletonList rows={4} /> : (
        <>
          <KpiTile label={`${rows.length} ${rows.length === 1 ? 'adjustment' : 'adjustments'} · tax`} value={rupee(rows.reduce((t, r) => t + tax(r), 0), true)} sub="Taken into the GSTR-3B draft" />
          {byTable.size ? (
            <KeyValueCard title="Effect by table" rows={[...byTable.entries()].map(([k, v]) => ({ label: k, value: rupee(v, true), numeric: true }))} />
          ) : null}
          {rows.length === 0 ? <EmptyState title="No adjustments" body={`Nothing adjusted for ${periodLabel(selectedMonth)}.`} /> : (
            <ListGroup label="Adjustments">
              {rows.map((r) => (
                <ListRow key={r.id} onClick={() => setOpen(r)} title={r.label} sub={`${r.table_ref} · ${r.source}`} trailing={rupee(tax(r))} />
              ))}
            </ListGroup>
          )}
          {!allowed ? <p className="px-1 text-xs text-muted-foreground">Needs the duty: GSTR-3B adjustments, to add or remove a row.</p> : null}
        </>
      )}
      <ReadSheet open={!!open} onClose={() => setOpen(null)} title={open?.label ?? ''}>
        {open ? (
          <>
            <KeyValueCard rows={[
              { label: 'Table', value: open.table_ref },
              { label: 'Source', value: open.source },
              { label: 'Taxable', value: figure(open.taxable_value, true), numeric: true },
              { label: 'IGST', value: figure(open.igst, true), numeric: true },
              { label: 'CGST', value: figure(open.cgst, true), numeric: true },
              { label: 'SGST', value: figure(open.sgst, true), numeric: true },
              { label: 'Cess', value: figure(open.cess, true), numeric: true },
              { label: 'Reason', value: open.reason },
            ]} />
            {allowed && !isBuilderReversalRow(open) ? (
              <button type="button" onClick={() => { setRemoving(open); setOpen(null); }} className="h-12 rounded-xl border border-destructive/50 text-base font-semibold text-destructive">Remove adjustment</button>
            ) : null}
          </>
        ) : null}
      </ReadSheet>
      <DecisionSheet open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }} title="Remove this adjustment?" destructive confirmLabel="Remove"
        summary={removing ? <>“{removing.label}” leaves the GSTR-3B draft. This does not undo anything already pushed or filed.</> : null}
        onConfirm={async () => {
          if (!removing) return;
          try { await deleteGstr3bAdjustment(removing); toast.success('Adjustment removed.'); await load(); } catch (e) { toast.error(`Could not delete: ${(e as Error).message}`); void load(); }
        }} />
      {selectedClientId ? <AddSheet open={adding} onOpenChange={setAdding} onSave={async (f) => {
        await addGstr3bAdjustment(selectedClientId, selectedMonth, f, user?.id ?? null);
        toast.success('Adjustment recorded.');
        await load();
      }} /> : null}
    </PhonePage>
  );
};

const Field: React.FC<{ label: string; value: string; onChange: (v: string) => void; numeric?: boolean; area?: boolean }> = ({ label, value, onChange, numeric, area }) => (
  <label className="flex flex-col gap-1 text-[13px] font-medium">
    {label}
    {area ? (
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
    ) : (
      <input value={value} onChange={(e) => onChange(e.target.value)} inputMode={numeric ? 'decimal' : undefined}
        className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal tabular-nums" />
    )}
  </label>
);

const AddSheet: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; onSave: (f: Gstr3bAdjustmentForm) => Promise<void> }> = ({ open, onOpenChange, onSave }) => {
  const [f, setF] = useState<Gstr3bAdjustmentForm>(EMPTY);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Gstr3bAdjustmentForm) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setBusy(true);
    try { await onSave(f); setF(EMPTY); onOpenChange(false); } catch (e) { toast.error(`Could not save: ${(e as Error).message}`); } finally { setBusy(false); }
  };
  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DrawerContent className="max-h-[92dvh] px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">Add adjustment</DrawerTitle>
        <DrawerDescription className="text-[13px]">Goes into the GSTR-3B draft for this month, with its reason in the audit trail.</DrawerDescription>
        <div className="mt-3 flex flex-col gap-3 overflow-y-auto pb-2">
          <label className="flex flex-col gap-1 text-[13px] font-medium">Table
            <select value={f.table_ref} onChange={(e) => set('table_ref')(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
              {GSTR3B_TABLE_REF_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <Field label="Description" value={f.label} onChange={set('label')} />
          <div>
            <div className="mb-1 text-[13px] font-medium">Source</div>
            <ChipRow label="Source" value={f.source} onChange={set('source')} chips={GSTR3B_ADJ_SOURCES.map((s) => ({ key: s, label: s }))} />
          </div>
          <Field label="Taxable value" value={f.taxable_value} onChange={set('taxable_value')} numeric />
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="IGST" value={f.igst} onChange={set('igst')} numeric />
            <Field label="Cess" value={f.cess} onChange={set('cess')} numeric />
            <Field label="CGST" value={f.cgst} onChange={set('cgst')} numeric />
            <Field label="SGST" value={f.sgst} onChange={set('sgst')} numeric />
          </div>
          <Field label="Reason (required)" value={f.reason} onChange={set('reason')} area />
        </div>
        <div className="mt-2 flex gap-2.5">
          <button type="button" disabled={busy} onClick={() => onOpenChange(false)} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
          <button type="button" disabled={busy || !f.label.trim() || !f.reason.trim()} onClick={() => void save()} className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </DrawerContent>
    </Drawer>
  );
};

export default Gstr3bAdjustmentsPhone;

// Annual return › ITC reco on the phone: the year's final Rule 42 / 43 reversal, computed or typed over
// (docs/GSTR9_9C_WORKINGS.md §71), with the desktop's own reading and save (useReversalOverride).
import React, { useState } from 'react';
import { toast } from 'sonner';
import { KeyValueCard } from '@/components/phone';
import { draftEffect, draftOf, draftTax, taxSum, useReversalOverride, type ReversalDraft, type ReversalRow } from '@/components/gstr9/reco/useReversalOverride';
import { HOW_INTEREST, OWN_POSITION } from '@/lib/gstr9/reversalOverride';
import { dayText, inr, NoteField, PhoneSheet, SheetButtons } from '../phase4Ui';

const Sheet: React.FC<{ row: ReversalRow; o: ReturnType<typeof useReversalOverride>; onClose: () => void }> = ({ row, o, onClose }) => {
  const [d, setD] = useState<ReversalDraft>(() => draftOf(row));
  const t = draftTax(d);
  const why = t ? o.problem({ t, reason: d.reason }) : 'Type numbers only.';
  const effect = t ? draftEffect(row, t) : null;
  const box = (k: 'i' | 'c' | 'x', label: string) => (
    <label className="flex flex-col gap-1.5 text-[13px] font-medium">
      <span>{label}</span>
      <input inputMode="decimal" value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })}
        className="h-12 rounded-xl border border-input bg-card px-3 text-right text-base font-normal tabular-nums" />
    </label>
  );
  return (
    <PhoneSheet open onOpenChange={(x) => { if (!x) onClose(); }} title={`Rule ${row.rule}: final for the year`} description={`Used for GSTR-9 ${row.form}, Payables, interest and GSTR-9C.`}
      footer={<SheetButtons onCancel={onClose} confirmLabel="Use this figure" disabled={!!why}
        onConfirm={() => { o.save(row, t!, d.reason); toast.success(`Rule ${row.rule}: your figure is used`); onClose(); }} />}>
      {box('i', 'IGST')}{box('c', 'CGST (= SGST)')}{box('x', 'Cess')}
      <NoteField label="Reason" value={d.reason} onChange={(reason) => setD({ ...d, reason })} rows={3} />
      {effect ? <p className="text-[13px]">Still to reverse after the GSTR-3Bs: <b>{inr(effect.due, true)}</b></p> : null}
      {effect?.note ? <div role="note" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]">{effect.note}</div> : null}
      {why ? <p className="text-xs text-muted-foreground">{why}</p> : null}
      <p className="text-xs text-muted-foreground">{HOW_INTEREST}</p>
    </PhoneSheet>
  );
};

export const AnnualReversalPhone: React.FC = () => {
  const o = useReversalOverride();
  const [open, setOpen] = useState<'42' | '43' | null>(null);
  const shown = o.rows.filter((r) => r.over || taxSum(r.computed) > 0.005 || taxSum(r.reversed) > 0.005 || o.canEdit);
  const pick = o.rows.find((r) => r.rule === open);
  if (!shown.length) return null;
  return (
    <>
      {shown.map((r) => (
        <section key={r.rule} className="flex flex-col gap-2.5">
          <KeyValueCard title={`Rule ${r.rule} · reversal for the year (${r.form})`} rows={[
            { label: 'Computed', value: inr(taxSum(r.computed)), numeric: true },
            ...(r.over ? [
              { label: 'Typed by the firm, used', value: <b>{inr(taxSum(r.used))}</b>, numeric: true },
              { label: `${r.over.by}, ${dayText(r.over.at)}`, value: r.over.reason },
            ] : []),
            { label: 'Reversed in the GSTR-3Bs', value: inr(taxSum(r.reversed)), numeric: true },
            { label: 'Still to reverse', value: inr(taxSum(r.payable)), numeric: true },
          ]} note={taxSum(r.below) > 0.5 ? OWN_POSITION : r.moved ? 'The computed figure has changed since yours was typed. Check that it still holds.' : undefined} />
          {o.canEdit ? (
            <div className="flex gap-2">
              <button type="button" onClick={() => setOpen(r.rule)} className="h-11 flex-1 rounded-xl border border-border bg-card text-[15px] font-medium">{r.over ? 'Change' : 'Override'}</button>
              {r.over ? <button type="button" onClick={() => { o.clear(r); toast.success(`Rule ${r.rule}: back to the computed figure`); }} className="h-11 flex-1 rounded-xl border border-border bg-card text-[15px] font-medium">Use the computed</button> : null}
            </div>
          ) : null}
        </section>
      ))}
      {o.untypedReversed ? <div role="note" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]">Table 7 holds a 7C typed by hand, but the periods show less reversed. Type what each GSTR-3B reversed, on the desktop, or Payables asks for it again.</div> : null}
      {pick && o.canEdit ? <Sheet key={pick.rule} row={pick} o={o} onClose={() => setOpen(null)} /> : null}
    </>
  );
};

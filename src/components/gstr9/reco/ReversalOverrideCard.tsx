import React, { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { HOW_INTEREST, OWN_POSITION } from '@/lib/gstr9/reversalOverride';
import { fmtMoney } from '../grid/money';
import { Note, SectionCard } from '../ui';
import { FigureTable, type FigColumn, type FigRow } from './FigureTable';
import { draftEffect, draftOf, draftTax, taxSum, useReversalOverride, type ReversalDraft, type ReversalRow } from './useReversalOverride';

// ITC reco › Rule 42/43: the year's final reversal typed over the computed one (docs/GSTR9_9C_WORKINGS.md §71).

const COLS: FigColumn[] = [
  { key: 'i', header: 'IGST', width: 124 }, { key: 'c', header: 'CGST', width: 124 }, { key: 's', header: 'SGST', width: 124 }, { key: 'x', header: 'Cess', width: 100 },
];

const Form: React.FC<{ row: ReversalRow; onSave: (d: ReversalDraft) => void; onClose: () => void; problem: ReturnType<typeof useReversalOverride>['problem'] }> = ({ row, onSave, onClose, problem }) => {
  const [d, setD] = useState<ReversalDraft>(() => draftOf(row));
  const t = draftTax(d);
  const why = t ? problem({ t, reason: d.reason }) : 'Type numbers only.';
  const effect = t ? draftEffect(row, t) : null;
  const box = (k: 'i' | 'c' | 'x', label: string) => (
    <label className="space-y-1">
      <span className="block text-muted-foreground">{label}</span>
      <Input inputMode="decimal" className="h-8 w-32 text-right text-xs tabular-nums" value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
    </label>
  );
  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3 text-xs">
      <div className="font-semibold">Rule {row.rule}: final reversal for the year (GSTR-9 {row.form})</div>
      <div className="flex flex-wrap items-end gap-3">
        {box('i', 'IGST')}{box('c', 'CGST (= SGST)')}{box('x', 'Cess')}
        {effect && <span className="pb-2 tabular-nums">Still to reverse after the GSTR-3Bs: <b>{fmtMoney(effect.due)}</b></span>}
      </div>
      <Textarea rows={2} className="min-h-8 text-xs" value={d.reason} onChange={(e) => setD({ ...d, reason: e.target.value })} aria-label="Reason"
        placeholder="Reason, e.g. purchases for taxable sales only are identified, see the purchase split of the client" />
      {effect?.note && <Note tone="warn">{effect.note}</Note>}
      <div className="flex items-center gap-2">
        <Button size="sm" className="h-8" disabled={!!why} onClick={() => onSave(d)}>Use this figure</Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>Cancel</Button>
        {why && <span className="text-muted-foreground">{why}</span>}
      </div>
    </div>
  );
};

const ReversalOverrideCard: React.FC = () => {
  const o = useReversalOverride();
  const [open, setOpen] = useState<'42' | '43' | null>(null);
  const typed = o.rows.filter((r) => r.over);
  if (!o.rows.length || (!o.canEdit && !typed.length)) return null;

  const rows: FigRow[] = o.rows.flatMap((r): FigRow[] => [
    { key: `${r.rule}-computed`, code: r.over ? undefined : r.form, label: `Rule ${r.rule}: computed by the working`, values: { ...r.computed }, kind: r.over ? 'sub' : undefined },
    ...(r.over ? [{ key: `${r.rule}-typed`, code: r.form, label: `Rule ${r.rule}: typed by the firm, used everywhere`, values: { ...r.used }, kind: 'total' as const }] : []),
    { key: `${r.rule}-rev`, label: 'Reversed in the GSTR-3Bs', values: { ...r.reversed }, kind: 'sub' },
    { key: `${r.rule}-due`, label: 'Still to reverse', values: { ...r.payable } },
  ]);

  return (
    <SectionCard
      title="Final reversal for the year"
      description="The figure GSTR-9 7C and 7D, Payables, interest and GSTR-9C use. It is the computed one unless a person with the duty Override Rule 42 / 43 reversal types another, with a reason."
      excelRef="GSTR-9 7C · 7D"
      actions={o.canEdit ? (
        <div className="flex gap-2">
          {o.rows.map((r) => (
            <Button key={r.rule} size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(open === r.rule ? null : r.rule)}>
              {r.over ? 'Change' : 'Override'} Rule {r.rule}
            </Button>
          ))}
        </div>
      ) : undefined}
    >
      {o.rows.filter((r) => r.rule === open && o.canEdit).map((r) => (
        <Form key={r.rule} row={r} problem={o.problem} onClose={() => setOpen(null)}
          onSave={(d) => { o.save(r, draftTax(d)!, d.reason); setOpen(null); toast.success(`Rule ${r.rule}: your figure is used`); }} />
      ))}
      {typed.map((r) => (
        <div key={r.rule} className="flex flex-wrap items-start gap-2 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs" role="status">
          <span className="min-w-0 flex-1">
            <b>Rule {r.rule} is typed over.</b> {r.over!.reason} <span className="text-muted-foreground">({r.over!.by}, {r.over!.at.slice(0, 10).split('-').reverse().join('-')})</span>
            {taxSum(r.below) > 0.5 && <span className="block">{OWN_POSITION}</span>}
            {r.moved && <span className="block">The computed figure has changed since it was typed: {fmtMoney(taxSum(r.over!.computed))} then, {fmtMoney(taxSum(r.computed))} now. Check that your figure still holds.</span>}
          </span>
          {o.canEdit && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { o.clear(r); setOpen(null); toast.success(`Rule ${r.rule}: back to the computed figure`); }}>
              Use the computed figure
            </Button>
          )}
        </div>
      ))}
      {o.untypedReversed && <Note tone="warn">Table 7 holds a 7C typed by hand, but the periods below show less reversed. Type what each GSTR-3B reversed, or Payables asks for it again.</Note>}
      <FigureTable label="Rule 42 / 43 final reversal for the year" columns={COLS} rows={rows} />
      <p className="text-[11px] text-muted-foreground">Interest u/s 50 on both: {fmtMoney(taxSum(o.interest))}. {(open || typed.length > 0) && HOW_INTEREST}</p>
    </SectionCard>
  );
};

export default ReversalOverrideCard;

import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/gstr9/badge';
import { newId } from '@/lib/gstr9/defaults';
import {
  BU_CREDIT_LABEL, BU_SCOPE_LABEL, BU_SHOWN_LABEL, emptyBuReversal, type BuHint, type BuReversal, type BuRow,
} from '@/lib/gstr9/buReversal';
import { FY_MONTHS, type Tax, type TaxIn } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { fmtMoney } from '../grid/money';
import { Note, SectionCard } from '../ui';
import { MONTH_LABEL } from '@/lib/gstr9/engine';

// Duties & Taxes › Input › ITC reversed at BU (Kunal, 31 Dec 2026; src/lib/gstr9/buReversal.ts, docs §69):
// one row per GSTR-3B that reversed the project's ITC on a full or partial BU. Partial ITC builders only.
// Rows save to docs.duties_input.buReversals; the engine clears every line they stand behind.

const HEADS: Array<{ h: keyof Tax; label: string }> = [
  { h: 'i', label: 'IGST' }, { h: 'c', label: 'CGST' }, { h: 's', label: 'SGST' }, { h: 'x', label: 'Cess' },
];
const fmtTax = (t: Tax) => HEADS.filter(({ h }) => Math.abs(t[h]) > 0.004).map(({ h, label }) => `${label} ${fmtMoney(t[h])}`).join(' · ') || 'nil';
const plain = (n: number | null | undefined) => (n ? String(n) : '');
const amount = (v: string): number | null => {
  const n = Number(v.replace(/[,₹\s]/g, ''));
  return v.trim() === '' ? 0 : Number.isFinite(n) ? n : null;
};

/** Shows what is saved, follows a change made elsewhere, saves on leaving the box or Enter. */
const Field: React.FC<{ label: string; value: string; disabled: boolean; onSave: (v: string) => void; type?: string; placeholder?: string; right?: boolean; className?: string }> = ({ label, value, disabled, onSave, type, placeholder, right, className }) => {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => { if (v !== value) onSave(v); };
  return (
    <label className={cn('block space-y-0.5 text-[11px] text-muted-foreground', className)}>
      <span>{label}</span>
      <Input type={type} className={cn('h-8 text-xs', right && 'text-right tabular-nums')} disabled={disabled} value={v} placeholder={placeholder}
        onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
    </label>
  );
};

function Choices<T extends string>({ label, value, labels, disabled, onPick }: {
  label: string; value: T | null; labels: Record<T, string>; disabled: boolean; onPick: (v: T) => void;
}) {
  return (
    <div className="space-y-0.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {(Object.keys(labels) as T[]).map((o) => (
          <Button key={o} type="button" size="sm" role="radio" aria-checked={value === o} disabled={disabled}
            variant={value === o ? 'default' : 'outline'} className="h-8 px-2.5 text-xs" onClick={() => { if (value !== o) onPick(o); }}>
            {labels[o]}
          </Button>
        ))}
      </div>
    </div>
  );
}

const TaxFields: React.FC<{ label: string; value: TaxIn; cess: boolean; disabled: boolean; onSave: (t: TaxIn) => void }> = ({ label, value, cess, disabled, onSave }) => (
  <div className="space-y-0.5">
    <p className="text-[11px] font-medium text-foreground">{label}</p>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {HEADS.filter(({ h }) => h !== 'x' || cess).map(({ h, label: l }) => (
        <Field key={h} label={l} right disabled={disabled} value={plain(value[h])} placeholder={h === 's' && value.s === null && value.c ? fmtMoney(value.c) : undefined}
          onSave={(v) => {
            if (h === 's' && v.trim() === '') { onSave({ ...value, s: null }); return; }
            const n = amount(v);
            if (n !== null) onSave({ ...value, [h]: n });
          }} />
      ))}
    </div>
  </div>
);

const RowEditor: React.FC<{ line: BuRow; cess: boolean; readOnly: boolean; onChange: (patch: Partial<BuReversal>) => void; onRemove: () => void }> = ({ line, cess, readOnly, onChange, onRemove }) => {
  const r = line.row;
  return (
    <div className="space-y-2.5 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{r.project || 'BU reversal'}{r.month ? ` · ${MONTH_LABEL[r.month]} GSTR-3B` : ''}</span>
        <Badge variant={line.problem ? 'warning' : 'success'} className="text-[10px] font-medium">{line.problem ? 'Not counted yet' : 'Counted'}</Badge>
        <span className="flex-1" />
        {!readOnly && <Button type="button" size="sm" variant="ghost" className="h-7 text-destructive-strong" onClick={onRemove}><Trash2 className="mr-1 h-3.5 w-3.5" />Remove</Button>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block space-y-0.5 text-[11px] text-muted-foreground">
          <span>GSTR-3B month</span>
          <select className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground disabled:opacity-60" disabled={readOnly} value={r.month ?? ''}
            onChange={(e) => onChange({ month: (e.target.value || null) as BuReversal['month'] })}>
            <option value="">Choose</option>
            {FY_MONTHS.map((m) => <option key={m} value={m}>{MONTH_LABEL[m]}</option>)}
          </select>
        </label>
        <Field label="Project" disabled={readOnly} value={r.project ?? ''} onSave={(v) => onChange({ project: v.trim() })} />
        <Field label="BU date" type="date" disabled={readOnly} value={r.buDate ?? ''} onSave={(v) => onChange({ buDate: v })} />
        <Field label="BU number or working" disabled={readOnly} value={r.reference ?? ''} onSave={(v) => onChange({ reference: v.trim() })} />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Choices label="BU received" value={r.scope} labels={BU_SCOPE_LABEL} disabled={readOnly} onPick={(scope) => onChange({ scope })} />
        <Choices label="Shown in the GSTR-3B" value={r.shownIn} labels={BU_SHOWN_LABEL} disabled={readOnly} onPick={(shownIn) => onChange({ shownIn })} />
        <Choices label="Whose ITC was reversed" value={r.creditOf} labels={BU_CREDIT_LABEL} disabled={readOnly} onPick={(creditOf) => onChange({ creditOf })} />
      </div>
      <TaxFields label="ITC reversed (without a minus)" value={r.tax} cess={cess} disabled={readOnly} onSave={(tax) => onChange({ tax })} />
      {line.from3B && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>The GSTR-3B points to {fmtTax(line.from3B)}. Check it with the completion working.</span>
          {!readOnly && <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => onChange({ tax: { ...line.from3B! } })}><Wand2 className="mr-1 h-3.5 w-3.5" />Use this amount</Button>}
        </div>
      )}
      {r.creditOf === 'both' && <TaxFields label="Of it, this year’s ITC" value={r.thisYear} cess={cess} disabled={readOnly} onSave={(thisYear) => onChange({ thisYear })} />}
      <Field label="Note (optional)" disabled={readOnly} value={r.note ?? ''} onSave={(v) => onChange({ note: v.trim() })} />
      {line.todo.length > 0 && <p className="text-xs text-warning-strong">Counted already. For the file, still fill in {line.todo.join(', ')}.</p>}
      {line.problem ? <p className="text-xs text-warning-strong">{line.problem}</p> : (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          <li>Earlier years&rsquo; ITC {fmtTax(line.earlier)}: in no row of GSTR-9 Table 7. This year&rsquo;s ITC {fmtTax(line.thisYear)}{line.row.shownIn === '4B1' ? ': in Table 7C.' : ': already out of Table 6.'}</li>
          {line.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
    </div>
  );
};

const BuReversalCard: React.FC<{ cess: boolean }> = ({ cess }) => {
  const { docs, workings: w, update, readOnly } = useWorkspace();
  if (!w.ctx.partialItcBuilder || w.ctx.noItcBuilder) return null;
  const saved = docs.duties_input.buReversals ?? [];
  const lines = w.bu?.rows ?? [];
  if (readOnly && !saved.length) return null;
  const set = (f: (rows: BuReversal[]) => BuReversal[]) => update('duties_input', (d) => ({ ...d, buReversals: f(d.buReversals ?? []) }));
  const add = (h?: BuHint) => set((rows) => [...rows, { ...emptyBuReversal(newId()), ...(h ? { month: h.month, shownIn: h.shownIn, tax: { ...h.tax } } : {}) }]);
  return (
    <SectionCard
      title="ITC reversed on BU (full or partial)"
      description="Enter it once here. The month, the year, 7J vs books and GSTR-9C then clear by themselves. Step 14 Help can do the whole correction in one press. Anything beyond the amount entered stays a difference."
      actions={!readOnly ? <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => add()}><Plus className="mr-1 h-3.5 w-3.5" />Add BU reversal</Button> : undefined}
    >
      {!readOnly && w.buHints.map((h) => (
        <Note key={h.month} tone="warn">
          <span className="flex flex-wrap items-center gap-2">
            <span>The {MONTH_LABEL[h.month]} GSTR-3B looks like it carries a BU reversal of {fmtTax(h.tax)} ({h.shownIn === '4B1' ? 'in Table 4(B)(1)' : 'netted in Table 4(A)(5)'}).</span>
            <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => add(h)}>Enter it</Button>
          </span>
        </Note>
      ))}
      {lines.map((l) => (
        <RowEditor key={l.id} line={l} cess={cess} readOnly={readOnly}
          onChange={(patch) => set((rows) => rows.map((r) => (r.id === l.id ? { ...r, ...patch } : r)))}
          onRemove={() => set((rows) => rows.filter((r) => r.id !== l.id))} />
      ))}
    </SectionCard>
  );
};

export default BuReversalCard;

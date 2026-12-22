import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Plus, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { newId } from '@/lib/gstr9/defaults';
import {
  DEFAULT_TREATMENT, KIND_LABEL, KINDS, TREATMENT_LABEL, TREATMENTS, blankRow, candidateKey, interestApplies, isNonZero, rowFromCandidate, taxTotal,
  type WriteOffCandidate, type WriteOffKind, type WriteOffLine, type WriteOffRow, type WriteOffTreatment,
} from '@/lib/gstr9/writeOffItc';
import { readWriteOffWithAi } from '@/lib/gstr9/writeOffAiApi';
import type { Tax } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { InterestWorking } from './InterestWorking';
import { KpiTile, Note, SectionCard } from '../ui';
import { fmtMoney } from '../grid/money';

// ITC reco › Write-offs & discounts (Kunal, 18 Dec 2026; src/lib/gstr9/writeOffItc.ts): the books'
// kasar / vatav, discount received and written-off ledgers, what each is, how its ITC was dealt
// with, and the effect: ITC by head, the GSTR-9 table, and what reaches Payables with interest.
// Rows save to docs.gstr9.writeOffs.

const HEADS: Array<{ h: keyof Tax; label: string }> = [
  { h: 'i', label: 'IGST' }, { h: 'c', label: 'CGST' }, { h: 's', label: 'SGST' }, { h: 'x', label: 'Cess' },
];
const fmtTax = (t: Tax) => HEADS.filter(({ h }) => Math.abs(t[h]) > 0.004).map(({ h, label }) => `${label} ${fmtMoney(t[h])}`).join(' · ') || '—';
const SOURCE_LABEL: Record<WriteOffRow['source'], string> = {
  sales: 'Sales › Part B', purchases: 'Purchases & ITC', duties_input: 'Duties & Taxes (input)', duties_output: 'Duties & Taxes (output)', typed: 'Typed here',
};

const numIn = (v: string): number | null => {
  const n = Number(v.replace(/[,₹\s]/g, ''));
  return v.trim() === '' || !Number.isFinite(n) ? null : n;
};

/**
 * One-click choices in place of drop-downs (22 Dec 2026: GROWQ, "not able to take any action": the
 * drop-downs on this card never reached a save). Every option is on the screen and one click saves it.
 */
function Choices<T extends string>({ label, value, options, labels, disabled, onPick }: {
  label: string; value: T | null; options: readonly T[]; labels: Record<T, string>; disabled: boolean; onPick: (v: T) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">{label} {!value && <span className="text-destructive-strong">* choose one</span>}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <Button key={o} type="button" size="sm" role="radio" aria-checked={value === o} disabled={disabled}
            variant={value === o ? 'default' : 'outline'} className="h-7 px-2.5 text-xs" onClick={() => { if (value !== o) onPick(o); }}>
            {labels[o]}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** A figure box that shows what is saved, follows a change made elsewhere (Apply), and saves on leaving it or Enter. */
const Field: React.FC<{ label: React.ReactNode; value: string; disabled: boolean; onSave: (v: string) => void; type?: string; placeholder?: string; right?: boolean }> = ({ label, value, disabled, onSave, type, placeholder, right }) => {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => { if (v !== value) onSave(v); };
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground">
      <span>{label}</span>
      <Input type={type} aria-label={typeof label === 'string' ? label : undefined} className={cn('h-8 text-xs', right && 'text-right tabular-nums')} disabled={disabled} value={v} placeholder={placeholder}
        onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
    </div>
  );
};

const RowEditor: React.FC<{
  line: WriteOffLine;
  readOnly: boolean;
  onChange: (patch: Partial<WriteOffRow>) => void;
  onRemove: () => void;
  onAi: () => void;
  aiBusy: boolean;
}> = ({ line, readOnly, onChange, onRemove, onAi, aiBusy }) => {
  const r = line.row;
  const [typedItc, setTypedItc] = useState(!!r.itc);
  const ai = r.ai;
  const noItc = r.kind === 'no_itc';
  // The remark saves as it is typed (a pause of a second) and on leaving the box, so nothing typed is lost.
  const [remark, setRemark] = useState(r.remark);
  const remarkRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  useEffect(() => { if (pending.current == null) setRemark(r.remark); }, [r.remark]);
  const flushRemark = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const v = pending.current; pending.current = null;
    if (v != null && v !== r.remark) onChange({ remark: v });
  };
  const queueRemark = (v: string) => {
    pending.current = v;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flushRemark, 1000);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const applyAi = () => {
    if (!ai) return;
    onChange({
      kind: ai.kind, treatment: ai.treatment,
      ...(ai.rate != null && !r.itc ? { rate: ai.rate } : {}),
      ...(ai.taxIncl != null && !r.itc ? { taxIncl: ai.taxIncl } : {}),
    });
    toast.success(`Applied: ${KIND_LABEL[ai.kind]} · ${TREATMENT_LABEL[ai.treatment]}.${remark.trim().length < 5 ? ' Now write what the client does.' : ''}`);
    if (remark.trim().length < 5) setTimeout(() => remarkRef.current?.focus(), 50);
  };
  return (
    <li className={cn('space-y-2 rounded-md border px-3 py-2.5', line.problems.length ? 'border-destructive/40 bg-destructive/5' : 'bg-card')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-[14rem] flex-1">
          {r.source === 'typed' ? (
            <Input value={r.ledger} disabled={readOnly} placeholder="Ledger name (e.g. Kasar Vatav A/c)" className="h-8 text-sm font-medium" onChange={(e) => onChange({ ledger: e.target.value })} aria-label="Ledger name" />
          ) : (
            <p className="text-sm font-medium leading-snug">{r.ledger}</p>
          )}
          <p className="text-[11px] text-muted-foreground">
            {SOURCE_LABEL[r.source]} · books {fmtMoney(r.amount)}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {!readOnly && (
            <Button size="sm" variant="outline" onClick={onAi} disabled={aiBusy} title="Ask the GST Assistant what this ledger is and how its ITC is to be dealt with, from the name, the figures and your remark">
              {aiBusy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1 h-3.5 w-3.5" />} Suggest effect
            </Button>
          )}
          {!readOnly && (
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={onRemove} aria-label={`Remove ${r.ledger || 'row'}`} title={r.source === 'typed' ? 'Remove' : 'Remove the decision (the ledger goes back to “to decide”)'}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      <Choices label="What it is" value={r.kind} options={KINDS} labels={KIND_LABEL} disabled={readOnly} onPick={(k: WriteOffKind) => {
        const t = DEFAULT_TREATMENT[k];
        onChange({ kind: k, ...(k === 'no_itc' ? { treatment: 'no_reversal' as WriteOffTreatment } : !r.treatment && t ? { treatment: t } : {}) });
      }} />
      {!noItc && (
        <Choices label="How the ITC was dealt with" value={r.treatment} options={TREATMENTS} labels={TREATMENT_LABEL} disabled={readOnly} onPick={(t: WriteOffTreatment) => onChange({ treatment: t })} />
      )}

      <div className="grid gap-2 sm:grid-cols-2 md:max-w-md">
        <Field label="Books amount" right disabled={readOnly || r.source !== 'typed'} value={r.amount ? String(r.amount) : ''} onSave={(v) => onChange({ amount: Math.abs(numIn(v) ?? 0) })} />
        {!noItc && <Field label="GST rate of the purchases (%)" right placeholder="18" disabled={readOnly || typedItc} value={r.rate != null ? String(r.rate) : ''} onSave={(v) => onChange({ rate: numIn(v) })} />}
      </div>

      {!noItc && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <label className="inline-flex items-center gap-1.5">
            <Checkbox checked={r.taxIncl} disabled={readOnly || typedItc} onCheckedChange={(v) => onChange({ taxIncl: v === true })} />
            Amount includes GST (short settlement of the bill value)
          </label>
          <label className="inline-flex items-center gap-1.5">
            <Checkbox checked={r.inter} disabled={readOnly || typedItc} onCheckedChange={(v) => onChange({ inter: v === true })} />
            Inter-State purchases (IGST)
          </label>
          <label className="inline-flex items-center gap-1.5">
            <Checkbox checked={typedItc} disabled={readOnly} onCheckedChange={(v) => {
              const on = v === true;
              setTypedItc(on);
              onChange({ itc: on ? line.itc : null });
            }} />
            Type the ITC by head
          </label>
        </div>
      )}
      {!noItc && typedItc && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {HEADS.map(({ h, label }) => (
            <Field key={h} label={`ITC ${label}`} right disabled={readOnly} value={r.itc?.[h] != null ? String(r.itc[h]) : ''}
              onSave={(v) => onChange({ itc: { ...(r.itc ?? { i: 0, c: 0, s: 0, x: 0 }), [h]: numIn(v) ?? 0 } })} />
          ))}
        </div>
      )}

      {!noItc && interestApplies(r) && (
        <div className="grid gap-2 sm:grid-cols-3">
          <Field type="date" label={<>ITC availed on {line.availedAssumed && <span className="text-warning-strong">(assumed {line.availedOn})</span>}</>}
            disabled={readOnly} value={r.availedOn ?? ''} onSave={(v) => onChange({ availedOn: v || null })} />
          <Field type="date" label={<>{r.treatment === 'drc03' ? 'Paid / to be paid on' : 'Reversed on'} {line.settledAssumed && <span className="text-warning-strong">(assumed {line.settledOn})</span>}</>}
            disabled={readOnly} value={r.settledOn ?? ''} onSave={(v) => onChange({ settledOn: v || null })} />
          <div className="space-y-0.5 text-[11px] text-muted-foreground">
            Interest u/s 50 at 18% ({line.interestDays} days)
            <p className="flex h-8 items-center text-xs tabular-nums text-foreground">{fmtTax(line.interest)}</p>
          </div>
        </div>
      )}

      <div className="space-y-0.5 text-[11px] text-muted-foreground">
        <span>What the client does, and why this treatment <span className="text-destructive-strong">*</span></span>
        <Textarea ref={remarkRef} rows={2} className="min-h-[2.75rem] text-sm" disabled={readOnly} value={remark} aria-label="What the client does, and why this treatment"
          placeholder="e.g. Kasar allowed by suppliers on early payment, booked to income; no credit note issued; ITC not reversed"
          onChange={(e) => { setRemark(e.target.value); queueRemark(e.target.value); }}
          onBlur={() => flushRemark()} />
      </div>

      <div className="rounded border bg-muted/40 px-2.5 py-1.5 text-xs leading-relaxed">
        <p><span className="font-medium">ITC:</span> {noItc ? 'none' : fmtTax(line.itc)}{isNonZero(line.payable) && <> · <span className="font-medium">to Payables:</span> {fmtMoney(taxTotal(line.payable))}{isNonZero(line.interest) && <> + interest {fmtMoney(taxTotal(line.interest))}</>}</>}</p>
        <p><span className="font-medium">GSTR-9:</span> {line.gstr9}</p>
        {line.law && <p className="text-muted-foreground">{line.law}</p>}
        {line.problems.length > 0 && <p className="text-destructive-strong">{line.problems.join('. ')}.</p>}
      </div>

      {ai && (
        <div className="space-y-1 rounded border border-info/40 bg-info/5 px-2.5 py-1.5 text-xs leading-relaxed">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">
              GST Assistant: {KIND_LABEL[ai.kind]} · {TREATMENT_LABEL[ai.treatment]}
              <Badge variant={ai.confidence === 'high' ? 'success' : ai.confidence === 'medium' ? 'info' : 'warning'} className="ml-1.5 text-[10px]">{ai.confidence} confidence</Badge>
            </p>
            {!readOnly && (
              <Button size="sm" className="h-7 text-xs" onClick={applyAi} disabled={r.kind === ai.kind && r.treatment === ai.treatment}>
                <Wand2 className="mr-1 h-3.5 w-3.5" /> {r.kind === ai.kind && r.treatment === ai.treatment ? 'Applied' : 'Apply'}
              </Button>
            )}
          </div>
          <p>{ai.summary}</p>
          <p className="text-muted-foreground"><span className="font-medium text-foreground">Reasoning:</span> {ai.reasoning}</p>
          <p className="text-muted-foreground"><span className="font-medium text-foreground">GSTR-9:</span> {ai.gstr9}</p>
          {ai.question && <p className="text-warning-strong">Still to confirm: {ai.question}</p>}
        </div>
      )}
    </li>
  );
};

const WriteOffCard: React.FC = () => {
  const { workings, update, readOnly, isStaff, locked, frozen, reviewBlock, client, financialYear } = useWorkspace();
  const s = workings.writeOff;
  const [busy, setBusy] = useState<string | null>(null);
  const ro = readOnly || !isStaff;
  const unfinished = s.lines.filter((l) => l.problems.length > 0).length;
  // Why nothing here can be changed, said on the card rather than buttons that simply are not there.
  const roReason = !ro ? null
    : !isStaff ? 'Only staff change the workings.'
    : locked ? 'This working is reviewed and locked: nothing on it can be changed until it is unlocked.'
    : frozen ? 'This working is verified: it is frozen until the verifier withdraws the verification (or someone with Edit a verified working changes it).'
    : reviewBlock ?? 'This working cannot be changed now.';

  const setRows = (fn: (rows: WriteOffRow[]) => WriteOffRow[], action: string) =>
    update('gstr9', (d) => ({ ...d, writeOffs: { rows: fn(d.writeOffs?.rows ?? []) } }), { action });

  const patch = (id: string, p: Partial<WriteOffRow>) => setRows((rows) => rows.map((r) => (r.id === id ? { ...r, ...p } : r)), 'Write-off row edited');
  const remove = (id: string) => setRows((rows) => rows.filter((r) => r.id !== id), 'Write-off row removed');
  const decide = (c: WriteOffCandidate) => setRows((rows) => [...rows, rowFromCandidate(c, newId())], 'Write-off ledger taken up');
  const noItc = (c: WriteOffCandidate) => setRows((rows) => [...rows, { ...rowFromCandidate(c, newId()), kind: 'no_itc', treatment: 'no_reversal' }], 'Write-off ledger marked no ITC');
  const where = (r: WriteOffRow) => s.candidates.find((c) => c.key === candidateKey(r.source, r.ledger))?.where ?? SOURCE_LABEL[r.source];

  const askAi = async (line: WriteOffLine) => {
    const r = line.row;
    if (!r.ledger.trim()) { toast.error('Name the ledger first.'); return; }
    setBusy(r.id);
    const res = await readWriteOffWithAi({
      clientId: client.id, financialYear, row: r, where: where(r),
      figures: { gstr9_7A: workings.g9.t7.A, gstr9_t12: workings.g9.t12, itcAsPer3B_6A2: workings.itc.asPer3B, booksItc: workings.itc.asPerBook, itcComputed: line.itc },
    });
    setBusy(null);
    if ('error' in res) { toast.error(res.error); return; }
    patch(r.id, { ai: res.reading });
  };

  const tot = (t: Tax) => fmtMoney(taxTotal(t));
  return (
    <SectionCard
      title="ITC on kasar / vatav, discounts received and write-offs"
      description="Every ledger in the books that looks like kasar / vatav, a discount received or a balance written off or back, with what it is, how its ITC was dealt with and the effect on GSTR-9 and Payables. Ask the client about practices the ledger names do not show, and add them here."
      excelRef="GSTR-9 7A / 7E / 7H, Table 12 · Annexure-3 · Payables"
      actions={!ro ? (
        <Button size="sm" variant="outline" onClick={() => setRows((rows) => [...rows, blankRow(newId())], 'Write-off row added')}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add a ledger
        </Button>
      ) : undefined}
    >
      {roReason && <Note tone="warn">Read only. {roReason}</Note>}
      {s.legacy && <Note tone="warn">This working was locked before 18 Dec 2026: the rows below are shown for information and nothing here reaches Payables, as when it was reviewed.</Note>}
      {workings.ctx.noItcBuilder && <Note>This client is a builder on the no-ITC scheme: no ITC, so nothing here is reversed.</Note>}
      <div className="grid gap-2 sm:grid-cols-4">
        {/* The same count as the tab's badge and the self-check (22 Dec 2026): ledgers not taken up, rows not finished, checks open. */}
        <KpiTile label="Still to finish" value={s.open} tone={s.open ? 'warn' : 'ok'}
          hint={[`${s.undecided.length} to decide`, `${unfinished} row${unfinished === 1 ? '' : 's'} incomplete`, s.checks.length ? `${s.checks.length} check${s.checks.length === 1 ? '' : 's'}` : '', `${s.candidates.length} found in the books`].filter(Boolean).join(' · ')} />
        <KpiTile label="Reversed this FY (7A / 7E / 7H)" value={tot({ i: s.t7A.i + s.t7E.i + s.t7H.i, c: s.t7A.c + s.t7E.c + s.t7H.c, s: s.t7A.s + s.t7E.s + s.t7H.s, x: s.t7A.x + s.t7E.x + s.t7H.x })} hint="Checked against Table 7A" />
        <KpiTile label="To Payables (DRC-03 / next FY 3B)" value={tot(s.payable)} tone={isNonZero(s.payable) ? 'warn' : 'neutral'} hint={isNonZero(s.t12) ? `of which Table 12 ${tot(s.t12)}` : 'Out of GSTR-9 when by DRC-03'} />
        <KpiTile label="Interest u/s 50" value={tot(s.interest)} tone={isNonZero(s.interest) ? 'warn' : 'neutral'} hint="18% from availment" />
      </div>
      {s.checks.map((c) => <Note key={c} tone="warn">{c}</Note>)}

      {s.undecided.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium">Found in the books, not yet decided</p>
          <ul className="divide-y rounded-md border">
            {s.undecided.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{c.ledger}</span>
                  <span className="ml-2 text-[11px] text-muted-foreground">{c.where} · {fmtMoney(c.amount)}{c.itc ? ` · ITC ${fmtTax(c.itc)}` : ''}</span>
                </span>
                {!ro && (
                  <span className="flex gap-1.5">
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => decide(c)}>Work out the ITC</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => noItc(c)} title="The ledger carries no ITC: you still write why">No ITC</Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {s.lines.length > 0 ? (
        <ul className="space-y-2">
          {s.lines.map((l) => (
            <RowEditor key={l.row.id} line={l} readOnly={ro} aiBusy={busy === l.row.id}
              onChange={(p) => patch(l.row.id, p)} onRemove={() => remove(l.row.id)} onAi={() => void askAi(l)} />
          ))}
        </ul>
      ) : s.undecided.length === 0 ? (
        <p className="text-xs text-muted-foreground">No ledger in the books looks like kasar / vatav, a discount received or a write-off. Ask the client: if it has such a practice under another ledger name, add the ledger.</p>
      ) : null}

      {s.interestLines.length > 0 && (
        <InterestWorking lines={s.interestLines} label="Write-offs: how the interest u/s 50 is worked" defaultNote="Not entered: a row paid by DRC-03 with no date typed runs to 31 December after the year." />
      )}
      <div className="grid gap-2 lg:grid-cols-2">
        <Note tone="position">
          Kasar / vatav and creditors written back are value and tax never paid to the supplier: Rule 37 (s.16(2) second proviso) takes the ITC back for good, with interest u/s 50 from availment. Reversed in this FY’s GSTR-3B: Table 7A. Paid back by DRC-03: out of GSTR-9, to Payables once. Reversed in the next FY’s GSTR-3B: Table 12, and to Payables (set off by that GSTR-3B).
        </Note>
        <Note tone="position">
          A discount after the supply counts only through the supplier’s GST credit note, and then only if the ITC on it is reversed (s.15(3)(b) as amended by the Finance Act 2025, s.34(2) proviso; Circular 253/10/2025 dropped the certificate). A financial credit note without GST leaves the supplier’s tax as it was and needs no reversal (Circular 92/11/2019), unless the bill was in fact paid short: then it is kasar / vatav. Goods written off: s.17(5)(h), Table 7E.
        </Note>
      </div>
      <p className="text-[11px] text-muted-foreground">Choose “No ITC” for income-side, unregistered-supplier or blocked-credit ledgers, and say why in the remark.</p>
    </SectionCard>
  );
};

export default WriteOffCard;

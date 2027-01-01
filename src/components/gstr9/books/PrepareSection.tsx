import React, { useMemo, useState } from 'react';
import { Loader2, Sparkles, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Badge } from '@/components/gstr9/badge';
import { cn } from '@/lib/utils';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import { compareDraft, writtenCount, type Kept, type Written } from '@/lib/gstr9/books/apply';
import type { BooksLedger } from '@/lib/gstr9/books/books';
import type { Question } from '@/lib/gstr9/books/draft';
import { useGoStep } from '../gstr9form/hooks';
import { StepNotice } from '../notices/StepNotices';
import { Money, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { EntriesDialog } from './BooksSection';
import { useDraft } from './useDraft';

const th = 'sticky top-0 z-10 border-b bg-card px-2 py-1.5 text-left text-xs font-semibold text-muted-foreground whitespace-nowrap';
const td = 'border-b px-2 py-1 align-top text-sm';
const num = 'text-right tabular-nums whitespace-nowrap';
const box = 'max-h-[55vh] overflow-auto rounded-md border';
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

/** Portal data › Prepare 9/9C: fill the blanks from Tally, answer what Tally does not settle, undo (§85). */
export const PrepareSection: React.FC = () => {
  const { docs, financialYear } = useWorkspace();
  const confirm = useConfirm();
  const D = useDraft();
  const [open, setOpen] = useState<BooksLedger | null>(null);
  const byName = useMemo(() => new Map((D.ledgers ?? []).map((l) => [l.name, l])), [D.ledgers]);
  const compared = useMemo(() => (D.draft && !D.held ? compareDraft(docs, D.draft) : null), [D.draft, D.held, docs]);

  if (D.error) return <p role="alert" className="px-1 text-sm text-destructive">This could not be loaded: {D.error.message}</p>;
  if (!D.ready) return <p className="px-1 text-xs text-muted-foreground">Loading…</p>;
  const openLedger = (name: string | null) => { const l = name ? byName.get(name) : undefined; return l ? () => setOpen(l) : undefined; };
  const undo = async () => {
    if (await confirm({ title: 'Take the Tally draft out?', description: 'Every figure and row the draft wrote goes. What people typed or changed since stays.', confirmText: 'Take out', destructive: true })) void D.undo();
  };

  return (
    <div className="space-y-3">
      {D.newer && <StepNotice id="draft-newer" level="todo" short="Tally was read again">The draft in this working is from an earlier read. Press Prepare again to bring in what changed; typed figures stay.</StepNotice>}
      {!D.on && <StepNotice id="draft-test" level="info" short="In test: nothing is written">Prepare from Tally is in test for this client. It works the figures out and compares them with the working, and writes nothing. It is switched on under Settings › Controls.</StepNotice>}
      {D.on && D.builder && <StepNotice id="draft-builder" level="info" short="Builder: compare only">A builder’s advances, unbilled revenue and BU working are not prepared from Tally yet, so the figures are compared and not written.</StepNotice>}
      <SectionCard
        title="Prepare 9/9C from Tally"
        description={D.held ? <>{plural(D.held.summary?.count ?? 0, 'figure or row', 'figures and rows')} filled by {D.held.by ?? 'staff'}, {fmtWhen(D.held.at)}</> : 'Fills the blank cells of Sales, Purchases, Duties & Taxes and RCM from the client’s books. Typed figures are never changed.'}
        actions={<>
          {D.held && D.mayUse && !D.readOnly && <Button size="sm" variant="outline" disabled={!!D.busy} onClick={() => void undo()}><Undo2 className="mr-1.5 h-4 w-4" aria-hidden />Undo the draft</Button>}
          {D.mayUse && <Button size="sm" disabled={!!D.busy || !!D.stop || !D.ledgers} onClick={() => void D.prepare()}><Sparkles className="mr-1.5 h-4 w-4" aria-hidden />{!D.write ? 'Compare with the working' : D.held ? 'Prepare again' : 'Prepare 9/9C'}</Button>}
        </>}
      >
        {D.busy ? <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{D.busy}…</p>
          : D.stop ? <p className="text-sm">{D.stop}</p>
            : !D.mayUse ? <p className="text-sm text-muted-foreground">You do not have the duty to prepare from Tally.</p>
              : D.readOnly && D.on ? <p className="text-sm text-muted-foreground">This working is closed for changes, so the figures are only compared.</p> : null}
      </SectionCard>
      <Questions D={D} list={D.questions} disabled={!D.mayUse || !!D.busy} onSave={(a) => void D.prepare(a)} onOpen={openLedger} saveWords={D.write ? 'Fill in' : 'Save'} />
      {D.held && <Filled written={D.held.written} onOpen={openLedger} />}
      {D.held?.summary && D.held.summary.kept.length > 0 && <Beside title="Figures kept as typed" description="Tally shows another figure. Change the typed one in its step if Tally is right." rows={D.held.summary.kept} onOpen={openLedger} />}
      {compared && <>
        <Beside title="Tally against the working: totals" rows={compared.totals} />
        {compared.differs.length ? <Beside title={`${plural(compared.differs.length, 'place')} where they differ`} rows={compared.differs} onOpen={openLedger} /> : <p className="px-1 text-sm">Every ledger and month agrees with Tally.</p>}
      </>}
      {open && D.books && <EntriesDialog readId={D.books.id} ledger={open} fy={financialYear} trimmed={!!D.books.entriesDeletedAt} onClose={() => setOpen(null)} />}
    </div>
  );
};

type Opener = (ledger: string | null) => (() => void) | undefined;
const Name: React.FC<{ text: string; go?: () => void }> = ({ text, go }) => (go ? <button type="button" className="text-left font-medium text-primary hover:underline" onClick={go}>{text}</button> : <span className="font-medium">{text}</span>);

const Questions: React.FC<{ D: ReturnType<typeof useDraft>; list: Question[]; disabled: boolean; saveWords: string; onSave: (a: Record<string, string | null>) => void; onOpen: Opener }> = ({ D, list, disabled, saveWords, onSave, onOpen }) => {
  const goStep = useGoStep();
  const [pick, setPick] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const asked = list.filter((q) => q.kind !== 'person');
  const open = asked.filter((q) => q.answer === null);
  const byHand = list.filter((q) => q.kind === 'person');
  const changed = Object.fromEntries(Object.entries(pick).filter(([k, v]) => asked.some((q) => q.key === k && (q.answer ?? '') !== v.trim())).map(([k, v]) => [k, v.trim() || null]));
  const n = Object.keys(changed).length;
  const hints = open.filter((q) => q.hint && pick[q.key] === undefined);
  const bad = asked.some((q) => q.kind === 'audited' && changed[q.key] && !Number.isFinite(Number(changed[q.key])));
  if (!list.length) return null;
  const rows = [...(all ? asked : asked.filter((q) => q.answer === null || changed[q.key] !== undefined)), ...byHand];
  return (
    <SectionCard title="Needs you" description={open.length ? `${plural(open.length, 'question')} Tally does not settle. Answers are remembered for next year.` : 'Every question is answered.'}
      actions={<>
        {asked.length > open.length && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Hide answered' : `Show ${asked.length - open.length} answered`}</Button>}
        {hints.length > 0 && <Button size="sm" variant="outline" disabled={disabled} onClick={() => setPick({ ...pick, ...Object.fromEntries(hints.map((q) => [q.key, q.hint!])) })}>Use {plural(hints.length, 'suggestion')}</Button>}
        {n > 0 && <Button size="sm" disabled={disabled || bad} onClick={() => { onSave(changed); setPick({}); }}>{saveWords} {plural(n, 'answer')}</Button>}
      </>}>
      {rows.length > 0 && (
        <div className={box}>
          <table className="w-full border-separate border-spacing-0">
            <thead><tr><th className={th}>Ledger</th><th className={th}>What is asked</th><th className={cn(th, 'text-right')}>Amount</th><th className={cn(th, 'w-64')}>Answer</th></tr></thead>
            <tbody>{rows.map((q) => {
              const v = pick[q.key] ?? q.answer ?? '';
              return (
                <tr key={q.key}>
                  <td className={td}><Name text={q.title} go={onOpen(q.ledger)} /></td>
                  <td className={td}>{q.why}
                    {q.examples.length > 0 && <button type="button" className="ml-1.5 text-xs text-primary hover:underline" aria-expanded={why === q.key} onClick={() => setWhy(why === q.key ? null : q.key)}>{why === q.key ? 'Hide entries' : 'See entries'}</button>}
                    {q.hintWhy && q.answer === null && <span className="mt-0.5 block text-xs text-muted-foreground">Assistant suggests {q.options.find((o) => o.v === q.hint)?.label}: {q.hintWhy}</span>}
                    {q.kind === 'audited' && <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      {D.audited.map((a, i) => <span key={i}>{a.paper}, {a.where}: {a.label} <Money value={a.amount} />{a.unit ? ` (printed in ${a.unit})` : ''} <button type="button" disabled={disabled} className="text-primary hover:underline" onClick={() => setPick({ ...pick, [q.key]: String(a.amount) })}>Use</button></span>)}
                      {D.scans.map((p) => <button key={p.id} type="button" disabled={disabled} className="text-primary hover:underline" onClick={() => void D.readScan(p.id, p.name)}>Read {p.name} with AI</button>)}
                    </span>}
                    {why === q.key && <ul className="mt-1 space-y-1 text-xs text-muted-foreground">{q.examples.map((x, i) => <li key={i}>{x.d.split('-').reverse().join('-')} · {x.t} {x.n} · <Money value={x.a} /> · {[x.p, x.x].filter(Boolean).join(' · ')}</li>)}</ul>}
                  </td>
                  <td className={cn(td, num)}><Money value={q.amount} /></td>
                  <td className={td}>
                    {q.kind === 'person' ? <Button size="sm" variant="outline" className="h-8" onClick={() => goStep(q.step)}>Open the step</Button>
                      : q.kind === 'audited' ? <Input value={v} disabled={disabled} inputMode="decimal" aria-label={q.title} placeholder="Audited figure" className="h-8 text-right" onChange={(e) => setPick({ ...pick, [q.key]: e.target.value.replace(/[,\s₹]/g, '') })} />
                        : (
                          <select value={v} disabled={disabled} aria-label={`Answer for ${q.title}`} className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" onChange={(e) => setPick({ ...pick, [q.key]: e.target.value })}>
                            <option value="">Choose</option>
                            {q.options.map((o) => <option key={o.v} value={o.v}>{o.label}{o.v === q.hint ? ' (suggested)' : ''}</option>)}
                          </select>
                        )}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
};

const Filled: React.FC<{ written: Written; onOpen: Opener }> = ({ written: w, onOpen }) => {
  const tax = (r: { igst: number; cgst: number; sgst: number | null; cess: number }) => r.igst + r.cgst + (r.sgst ?? r.cgst) + r.cess;
  const rows = [
    ...w.partA.map((r) => ({ id: r.id, name: r.ledger, where: 'Sales, taxed', rate: r.rate, v: r.taxable, t: tax(r) as number | null })),
    ...w.partB.map((r) => ({ id: r.id, name: r.ledger, where: 'Sales, without GST', rate: undefined, v: r.amount, t: null })),
    ...w.purchases.map((r) => ({ id: r.id, name: r.ledger, where: 'Purchases & ITC', rate: r.rate, v: r.taxable, t: tax(r) })),
    ...w.rcm.map((r) => ({ id: r.id, name: r.name, where: 'RCM', rate: r.rate, v: Object.values(r.months).reduce((a, m) => a + (Number(m.taxable) || 0), 0), t: null })),
  ];
  const months = Object.keys(w.dto).length + Object.keys(w.dti).length;
  if (!writtenCount(w)) return null;
  return (
    <SectionCard title="Filled from Tally" description={`Open a ledger to see the entries behind it.${months ? ` ${months} month figures of Duties & Taxes were filled too.` : ''}`}>
      <div className={box}>
        <table className="w-full border-separate border-spacing-0">
          <thead><tr><th className={th}>Ledger</th><th className={th}>Where</th>{['Rate', 'Value', 'Tax'].map((h) => <th key={h} className={cn(th, 'text-right')}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td className={td}><Name text={r.name} go={onOpen(r.name)} /></td><td className={cn(td, 'text-muted-foreground')}>{r.where}</td>
              <td className={cn(td, num)}>{r.rate === null ? <Badge variant="warning">More than one</Badge> : r.rate === undefined ? '' : `${r.rate}%`}</td>
              <td className={cn(td, num)}><Money value={r.v} /></td><td className={cn(td, num)}>{r.t === null ? '' : <Money value={r.t} />}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </SectionCard>
  );
};

const Beside: React.FC<{ title: string; description?: string; rows: Kept[]; onOpen?: Opener }> = ({ title, description, rows, onOpen }) => (
  <SectionCard title={title} description={description}>
    <div className={box}>
      <table className="w-full border-separate border-spacing-0">
        <thead><tr><th className={th}>Place</th><th className={th}>Sheet</th>{['Working', 'Tally', 'Difference'].map((h) => <th key={h} className={cn(th, 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}><td className={td}><Name text={r.place} go={onOpen?.(r.place)} /></td><td className={cn(td, 'text-muted-foreground')}>{r.sheet}</td>
            <td className={cn(td, num)}><Money value={r.typed} /></td><td className={cn(td, num)}><Money value={r.tally} /></td><td className={cn(td, num)}><Money value={r.typed - r.tally} /></td></tr>
        ))}</tbody>
      </table>
    </div>
  </SectionCard>
);

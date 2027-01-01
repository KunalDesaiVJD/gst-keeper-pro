// Annual return › Portal data on the phone: the draft prepared from Tally (docs/GSTR9_9C_WORKINGS.md §85), its questions
// and its undo. Nothing here reaches Tally or the portal.
import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { KeyValueCard, ListGroup, ListRow } from '@/components/phone';
import { Button } from '@/components/ui/button';
import { useDraft } from '@/components/gstr9/books/useDraft';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { compareDraft } from '@/lib/gstr9/books/apply';
import type { Question } from '@/lib/gstr9/books/draft';
import { dayText, inr, PhoneSheet, SheetButtons, ToneBadge } from '../phase4Ui';

const signed = (n: number) => inr(n, true);

export const AnnualDraftPhone: React.FC = () => {
  const { docs } = useWorkspace();
  const D = useDraft();
  const [q, setQ] = useState<Question | null>(null);
  const [v, setV] = useState('');
  const [all, setAll] = useState(false);
  const [sure, setSure] = useState(false);
  if (D.error || !D.ready || !D.books) return null;
  const asked = D.questions.filter((x) => x.kind !== 'person');
  const open = asked.filter((x) => x.answer === null);
  const byHand = D.questions.filter((x) => x.kind === 'person');
  const shown = all ? asked : open;
  const words = (x: Question) => (x.answer === null ? 'Not answered' : x.options.find((o) => o.v === x.answer)?.label ?? signed(Number(x.answer)));
  const kept = D.held?.summary?.kept ?? [];
  const cmp = D.draft && !D.held ? compareDraft(docs, D.draft) : null;
  return (
    <>
      <KeyValueCard title="Prepare 9/9C from Tally" rows={[
        { label: 'Status', value: <ToneBadge tone={D.held ? (D.newer ? 'warn' : 'ok') : 'muted'}>{D.held ? (D.newer ? 'Tally was read again' : 'In the working') : D.on ? 'Not prepared' : 'In test, writes nothing'}</ToneBadge> },
        ...(D.held ? [{ label: 'Filled', value: `${D.held.summary?.count ?? 0} figures and rows` }, { label: 'By', value: `${D.held.by ?? 'Staff'}, ${dayText(D.held.at)}` }] : []),
      ]} />
      {D.stop ? <div role="note" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]">{D.stop}</div> : null}
      {D.on && D.builder ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">A builder’s figures are compared with Tally, not written yet.</div> : null}
      {D.mayUse && !D.stop ? (
        <Button className="h-12 rounded-xl" disabled={!!D.busy || !D.ledgers} onClick={() => void D.prepare()}>
          {D.busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />{D.busy}</> : !D.write ? 'Compare with the working' : D.held ? 'Prepare again' : 'Prepare 9/9C'}
        </Button>
      ) : null}
      {asked.length ? (
        <ListGroup label={open.length ? `Needs you · ${open.length}` : 'Every question is answered'}>
          {shown.map((x) => <ListRow key={x.key} title={x.title} sub={x.answer === null ? x.why : words(x)} trailing={signed(x.amount)} onClick={D.mayUse ? () => { setQ(x); setV(x.answer ?? x.hint ?? ''); } : undefined} />)}
          {asked.length > open.length ? <ListRow title={all ? 'Hide answered' : `Show ${asked.length - open.length} answered`} onClick={() => setAll(!all)} /> : null}
        </ListGroup>
      ) : null}
      {byHand.length ? <ListGroup label="To enter by hand">{byHand.map((x) => <ListRow key={x.key} title={x.title} sub={x.why} trailing={signed(x.amount)} />)}</ListGroup> : null}
      {kept.length ? <ListGroup label={`Kept as typed · ${kept.length}`}>{kept.slice(0, 60).map((k, i) => <ListRow key={i} title={k.place} sub={`${k.sheet} · Tally ${signed(k.tally)}`} trailing={signed(k.typed)} />)}</ListGroup> : null}
      {cmp ? <ListGroup label={`Tally against the working · ${cmp.differs.length} differ`}>{[...cmp.totals, ...cmp.differs].slice(0, 80).map((k, i) => <ListRow key={i} title={k.place} sub={`${k.sheet} · Tally ${signed(k.tally)}`} trailing={signed(k.typed)} />)}</ListGroup> : null}
      {D.held && D.mayUse && !D.readOnly ? <Button variant="outline" className="h-12 rounded-xl text-destructive" disabled={!!D.busy} onClick={() => { if (!sure) { setSure(true); return; } setSure(false); void D.undo(); }}>{sure ? 'Tap again to take the draft out' : 'Undo the draft'}</Button> : null}
      <PhoneSheet open={!!q} onOpenChange={(o) => { if (!o) setQ(null); }} title={q?.title ?? ''} description={q ? `${q.why} ${signed(q.amount)}` : undefined}
        footer={q ? <SheetButtons onCancel={() => setQ(null)} confirmLabel="Save" disabled={!v || !!D.busy || (q.kind === 'audited' && !Number.isFinite(Number(v)))} onConfirm={() => { void D.answerOnly({ [q.key]: v }); setQ(null); }} /> : null}>
        {q?.kind === 'audited'
          ? <><input value={v} inputMode="decimal" aria-label={q.title} onChange={(e) => setV(e.target.value.replace(/[,\s₹]/g, ''))} className="h-12 rounded-xl border border-input bg-card px-3 text-right text-base" />
            {D.audited.map((a, i) => <button key={i} type="button" onClick={() => setV(String(a.amount))} className="min-h-[48px] rounded-xl border border-input bg-card px-3.5 py-2 text-left text-[13px]">{a.paper}, {a.where}: {a.label} <b>{signed(a.amount)}</b>{a.unit ? ` (printed in ${a.unit})` : ''}</button>)}
            {D.scans.map((p) => <Button key={p.id} variant="outline" className="h-12 rounded-xl" disabled={!!D.busy} onClick={() => void D.readScan(p.id, p.name)}><span className="truncate">Read {p.name} with AI</span></Button>)}</>
          : q?.options.map((o) => (
            <label key={o.v} className="flex min-h-[48px] items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-2 text-[15px]">
              <input type="radio" name="draft-answer" checked={v === o.v} onChange={() => setV(o.v)} />{o.label}{o.v === q.hint ? ' (suggested)' : ''}
            </label>
          ))}
        {q?.hintWhy ? <p className="text-[13px] text-muted-foreground">Assistant: {q.hintWhy}</p> : null}
        {D.held && q ? <p className="text-[13px] text-muted-foreground">Answer all, then press Prepare again to fill them in.</p> : null}
      </PhoneSheet>
    </>
  );
};

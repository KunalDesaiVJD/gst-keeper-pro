// Vendor GSTIN Risk Report: a person's answer on one point of one vendor, or
// the same answer on several vendors under one question. The same fields stand
// in a window on the desktop and a bottom sheet on the phone. The rules are in
// src/lib/vendorRisk/decisions.ts; the database checks the duty and refuses an
// answer the person has not read.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { cn } from '@/lib/utils';
import { istToday } from '@/lib/itcReco/dates';
import { answersFor, pointLabel, type AnswerDef, type DecisionPoint } from '@/lib/vendorRisk/decisions';
import { EXEMPTION_LABEL } from '@/lib/vendorRisk/einvoice';
import { saveVendorAnswer } from '@/lib/vendorRisk/load';
import type { ReportTable, VendorAnswerItem, VendorAnswers } from '@/utils/allClientsReports';

export interface AnswerRequest { items: VendorAnswerItem[]; takeBack?: boolean }

const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

export const VendorAnswerForm: React.FC<{
  answers: VendorAnswers;
  request: AnswerRequest | null;
  onClose: () => void;
  /** The report built again with the answer. */
  onTable?: (t: ReportTable) => void;
  phone?: boolean;
}> = ({ answers, request, onClose, onTable, phone }) => {
  const today = istToday();
  const items = useMemo(() => request?.items ?? [], [request]);
  const point = items[0]?.point as DecisionPoint | undefined;
  const choices = useMemo(() => (point ? answersFor(point) : []), [point]);
  const [picked, setPicked] = useState<AnswerDef['answer'] | null>(null);
  const [note, setNote] = useState('');
  const [exemption, setExemption] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (request) { setPicked(null); setNote(''); setExemption(''); setUntil(plusDays(istToday(), 14)); setError(null); } }, [request]);

  const takeBack = !!request?.takeBack;
  const def = choices.find((c) => c.answer === picked) ?? null;
  const ready = takeBack || (!!def && (!def.noteRequired || note.trim().length >= 5) && (def.answer !== 'exempt' || !!exemption) && (def.answer !== 'waiting' || until > today));

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    try {
      await saveVendorAnswer({
        clientId: answers.clientId, fy: answers.fy, items, answer: takeBack ? 'withdrawn' : def!.answer, note,
        lookAgainOn: def?.answer === 'waiting' ? until : null, exemption: def?.answer === 'exempt' ? exemption : null,
      });
    } catch (e) {
      if (alive.current) { setError(e instanceof Error ? e.message : 'The answer could not be saved.'); setBusy(false); }
      return;
    }
    try {
      onTable?.(await answers.rebuild());
      toast.success(takeBack ? 'Answer taken back.' : `Answer recorded for ${items.length === 1 ? items[0].name : `${items.length} vendors`}.`);
    } catch {
      toast.warning('The answer is saved, but the report could not be read again. Refresh it to see the change.');
    }
    if (alive.current) { setBusy(false); onClose(); }
  };

  const total = items.reduce((s, i) => s + i.amount, 0);
  const title = takeBack ? 'Take back the answer' : 'Record answer';
  const lead = items.length === 1 ? `${items[0].name} (${items[0].gstin}), ITC ${inr(total)}` : `${items.length} vendors, ITC ${inr(total)}`;
  const field = cn('w-full rounded-md border border-input bg-background px-2.5 font-normal', phone ? 'h-11 rounded-xl text-base' : 'h-9 text-sm');
  const label = cn('flex flex-col gap-1 font-medium', phone ? 'text-[13px]' : 'text-xs');
  // What the chosen answer needs stands right under it, so nothing is asked out of sight.
  const fields = (
    <>
      {def?.answer === 'exempt' ? (
        <label className={label}>Exempt class
          <select value={exemption} onChange={(e) => setExemption(e.target.value)} className={field}>
            <option value="">Choose the class</option>
            {Object.entries(EXEMPTION_LABEL).map(([k, v]) => <option key={k} value={k}>{k === 'other' ? 'Other exempt class' : v}</option>)}
          </select>
        </label>
      ) : null}
      {def?.answer === 'waiting' ? (
        <label className={label}>Ask me again on
          <input type="date" value={until} min={plusDays(today, 1)} max={plusDays(today, 365)} onChange={(e) => setUntil(e.target.value)} className={field} />
        </label>
      ) : null}
      {def || takeBack ? (
        <label className={label}>{takeBack ? 'Why (optional)' : `${def!.noteLabel}${def!.noteRequired ? '' : ' (optional)'}`}
          <textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} className={cn(field, 'h-auto py-2')} />
        </label>
      ) : null}
    </>
  );
  const body = (
    <div className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto', phone ? 'mt-3' : 'max-h-[60vh] pr-1')}>
      <p className={phone ? 'text-[13px] leading-snug' : 'text-xs leading-snug'}><span className="font-semibold">{point ? pointLabel(point) : ''}</span>
        {items.length === 1 && items[0].found ? <span className="mt-1 block text-muted-foreground">{items[0].found}</span> : null}
        {items.length > 1 ? <span className="mt-1 block text-muted-foreground">{items.slice(0, 5).map((i) => i.name).join(', ')}{items.length > 5 ? ` and ${items.length - 5} more` : ''}</span> : null}
      </p>
      {takeBack ? <p className={phone ? 'text-[15px]' : 'text-sm'}>The point is asked again if it still arises. The answer and its note stay in the log.</p> : (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">Answer</legend>
          {choices.map((c) => (
            <React.Fragment key={c.answer}>
            <label className={cn('flex cursor-pointer items-start gap-2.5 border px-3 py-2', phone ? 'min-h-[52px] rounded-xl' : 'rounded-md', picked === c.answer ? 'border-primary bg-primary/[0.06]' : 'border-border hover:bg-muted/50')}>
              <input type="radio" name="vendor-answer" className="mt-1 accent-primary" checked={picked === c.answer} onChange={() => setPicked(c.answer)} />
              <span className="min-w-0">
                <span className={cn('block font-medium', phone ? 'text-[15px]' : 'text-sm')}>{c.label}</span>
                <span className="block text-xs text-muted-foreground">{c.effect}</span>
              </span>
            </label>
            {picked === c.answer ? <div className="flex flex-col gap-2 pb-1.5 pl-4">{fields}</div> : null}
            </React.Fragment>
          ))}
        </fieldset>
      )}
      {takeBack ? fields : null}
      {error ? <p role="alert" className="text-[13px] text-destructive">{error}</p> : null}
    </div>
  );
  const close = (o: boolean) => { if (!o && !busy) onClose(); };

  if (phone) {
    return (
      <Drawer shouldScaleBackground={false} open={!!request} onOpenChange={close}>
        <DrawerContent className="max-h-[92dvh] px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{title}</DrawerTitle>
          <DrawerDescription className="mt-1 text-[13px]">{lead}</DrawerDescription>
          {body}
          <div className="mt-4 flex gap-2.5">
            <button type="button" onClick={onClose} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
            <button type="button" onClick={() => void save()} disabled={!ready || busy} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}{takeBack ? 'Take back' : 'Save'}
            </button>
          </div>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={!!request} onOpenChange={close}>
      <DialogContent className="max-w-xl gap-3">
        <DialogHeader>
          <DialogTitle className="text-base">{title}</DialogTitle>
          <DialogDescription className="text-xs">{lead}</DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button size="sm" onClick={() => void save()} disabled={!ready || busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}{takeBack ? 'Take back' : 'Save answer'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

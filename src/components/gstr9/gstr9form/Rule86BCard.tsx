import React, { useRef, useState } from 'react';
import { AlertOctagon, ArrowRight, CheckCircle2, Info, Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { dutyMayEdit } from '@/lib/gstr9/sourceLock';
import { cn } from '@/lib/utils';
import { readRule86bEntityWithAi } from '@/lib/gstr9/rule86bAi';
import { r86bClientDecisionText, type R86bClientDecision, type R86bDoc, type R86bMonth, type Rule86BResult } from '@/lib/gstr9/rule86b';
import type { Tax } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { rupees, sumTax, useGoToStep } from '../overview/steps';
import { KpiTile, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { InterestWorking } from '../reco/InterestWorking';
import { fmtDay } from '@/lib/gstr9/interest50';

// GSTR-9 › Table 9 › Rule 86B (src/lib/gstr9/rule86b.ts, §24 of docs/GSTR9_9C_WORKINGS.md): month by month,
// whether the rule applied, which exception lifted it, the cash it asked and the cash paid, and the
// shortfall with interest that Payables carries. Everything comes from the portal's own records and the
// GST Assistant; the one thing the app cannot see (income tax paid, or the Commissioner's removal) can be
// recorded here with its evidence.

const STATUS: Record<R86bMonth['status'], { label: string; tone: 'ok' | 'muted' | 'warn' | 'error' }> = {
  before_rule: { label: 'Before the rule', tone: 'muted' },
  inactive: { label: 'Not active', tone: 'muted' },
  not_pulled: { label: 'Not pulled', tone: 'warn' },
  no_split: { label: 'No payment totals', tone: 'warn' },
  below: { label: 'Not above ₹50 lakh', tone: 'muted' },
  quarterly_unknown: { label: 'Quarter, not split', tone: 'warn' },
  year_exception: { label: 'Exception', tone: 'ok' },
  cumulative_cash: { label: 'Cash above 1% to date', tone: 'ok' },
  within: { label: '1% paid in cash', tone: 'ok' },
  short: { label: 'Short in cash', tone: 'error' },
};

const toneClass = (t: 'ok' | 'muted' | 'warn' | 'error') => cn(
  'inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium',
  t === 'ok' && 'bg-success/10 text-success-strong',
  t === 'muted' && 'bg-muted text-muted-foreground',
  t === 'warn' && 'bg-warning/15 text-warning-foreground',
  t === 'error' && 'bg-destructive/10 text-destructive-strong',
);

const money = (v: number) => (Math.abs(v) < 0.005 ? '' : fmtMoney(v));

/** One line wherever the year is looked at (Overview, Review): only when a month crossed ₹50 lakh. */
export const Rule86BNote: React.FC<{ className?: string }> = ({ className }) => {
  const { workings: w } = useWorkspace();
  const go = useGoToStep();
  const R = w.r86b;
  if (!R || !R.loaded || !R.crossed) return null;
  const short = sumTax(R.shortfall) > 0.005;
  const waived = short && !R.carried;
  return (
    <div className={cn('flex flex-wrap items-start gap-2 rounded-md border px-3 py-1.5 text-xs', waived ? 'border-warning/50 bg-warning/10' : short ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-muted/30', className)} role={short ? 'alert' : 'status'}>
      {short ? <AlertOctagon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-strong" aria-hidden /> : <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-strong" aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className="font-medium">Rule 86B:</span> {R.summary}
        {short && R.carried && ' It is in Payables (output side) to be paid by DRC-03 in cash.'}
        {R.needsEntityAi && ' Exception (e) is not checked yet: open Rule 86B and press Read the name with AI.'}
        {R.gaps.length > 0 && <span className="text-muted-foreground"> Not judged: {R.gaps.join('; ')}.</span>}
      </span>
      <button type="button" className="inline-flex items-center gap-0.5 text-primary hover:underline" onClick={() => go('gstr9', { gstr9tab: '9' })}>
        Open Rule 86B <ArrowRight className="h-3 w-3" aria-hidden />
      </button>
    </div>
  );
};

/** The button that asks the GST Assistant what kind of body the client is, when the PAN cannot tell (docs §54). */
function useEntityReading(R: Rule86BResult | null) {
  const { client, financialYear, readOnly, update } = useWorkspace();
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const scope = useRef('');
  scope.current = `${client.id}|${financialYear}`;
  const ask = async () => {
    const mine = scope.current;
    setState({ busy: true, error: null });
    const res = await readRule86bEntityWithAi(client.id, financialYear).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (scope.current !== mine) return;
    if (res.ok === false) { setState({ busy: false, error: res.error }); return; }
    update('gstr9', (g) => ({ ...g, r86b: { ...(g.r86b ?? {}), entity: res.reading } }), { action: 'Rule 86B: GST Assistant read the kind of body' });
    setState({ busy: false, error: null });
  };
  return { ...state, ask: R?.needsEntityAi && !readOnly && !state.busy ? () => void ask() : null };
}

const RecordException: React.FC<{ doc: R86bDoc | null | undefined }> = ({ doc }) => {
  const { readOnly, update, userName } = useWorkspace();
  const rec = doc?.recorded ?? null;
  const [kind, setKind] = useState<'income_tax' | 'commissioner'>(rec?.kind ?? 'income_tax');
  const [note, setNote] = useState('');
  if (rec) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <CheckCircle2 className="h-3.5 w-3.5 text-success-strong" aria-hidden />
        <span>
          Recorded: {rec.kind === 'income_tax' ? 'income tax above ₹1 lakh in each of the last two years (a)' : 'restriction removed by the Commissioner'} — {rec.note}
          <span className="text-muted-foreground"> ({rec.by}, {rec.at.slice(0, 10)})</span>
        </span>
        {!readOnly && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => update('gstr9', (g) => ({ ...g, r86b: { ...(g.r86b ?? {}), recorded: null } }), { action: 'Rule 86B: exception taken off', archive: true })}>
            Take it off
          </Button>
        )}
      </div>
    );
  }
  if (readOnly) return null;
  const ok = note.trim().length >= 8;
  return (
    <div className="space-y-1.5 text-xs">
      <div className="text-muted-foreground">
        The app holds no income-tax records. If the client (or its proprietor, karta, managing director, any two partners, whole-time directors or trustees) paid more than ₹1 lakh of income tax in each of the last two financial years whose return time has expired, or the Commissioner removed the restriction, record it here with the evidence: the shortfall then comes off Payables.
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <select className="h-8 rounded-md border bg-background px-2 text-xs" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Which exception">
          <option value="income_tax">(a) Income tax above ₹1 lakh, last two FYs</option>
          <option value="commissioner">Removed by the Commissioner</option>
        </select>
        <Textarea
          className="min-h-8 min-w-[260px] flex-1 text-xs"
          rows={1}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={kind === 'income_tax' ? 'Who paid, the two FYs, amounts and ITR acknowledgement / challan numbers' : 'Order number, date and officer'}
        />
        <Button
          size="sm"
          className="h-8"
          disabled={!ok}
          onClick={() => {
            update('gstr9', (g) => ({ ...g, r86b: { ...(g.r86b ?? {}), recorded: { kind, note: note.trim(), by: userName, at: new Date().toISOString() } } }), { action: 'Rule 86B: exception recorded', archive: true });
            setNote('');
          }}
        >
          Record
        </Button>
      </div>
    </div>
  );
};

/**
 * The client's decision not to pay (gstr9.r86bClient, 25 Dec 2026): kept apart from the exceptions, because a
 * client's wish is not one of them. Recorded with the confirming mail, by the duty Rule 86B: client's decision;
 * the shortfall stays worked and shown, only Payables stops carrying it.
 */
const ClientDecision: React.FC<{ decision: R86bClientDecision | null | undefined; short: boolean }> = ({ decision, short }) => {
  const { readOnly, update, userName } = useWorkspace();
  const { can } = useAuth();
  const locked = readOnly || !dutyMayEdit('gstr9', 'r86bClient', can);
  const [mailDate, setMailDate] = useState('');
  const [mailFrom, setMailFrom] = useState('');
  const [mailSubject, setMailSubject] = useState('');
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  if (decision) {
    return (
      <div className="flex flex-wrap items-start gap-2 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs" role="status">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="font-medium">Client’s decision, not carried to Payables.</span> {r86bClientDecisionText(decision)}
          <span className="block text-muted-foreground">This is not an exception of Rule 86B: the shortfall and interest above are what the rule asks, and stay on the working and its papers.</span>
        </span>
        {!locked && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => update('gstr9', (g) => ({ ...g, r86bClient: null }), { action: 'Rule 86B: client’s decision taken off', archive: true })}>
            Take it off
          </Button>
        )}
      </div>
    );
  }
  if (!short || locked) return null;
  if (!open) {
    return (
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(true)}>
        Client does not want to pay this (record the client’s mail)
      </Button>
    );
  }
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(mailDate) && mailFrom.trim().length >= 3 && mailSubject.trim().length >= 3 && note.trim().length >= 8;
  return (
    <div className="space-y-1.5 rounded-md border p-2 text-xs">
      <div className="text-muted-foreground">
        Record the client’s decision not to pay the Rule 86B shortfall, with the mail that confirms it. The shortfall and interest stay worked here and on the C2B paper, marked as the client’s decision; they come off Payables. A client’s wish is not an exception of Rule 86B: if the mail shows income tax above ₹1 lakh in each of the last two years, record exception (a) above instead.
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <Input type="date" className="h-8 w-[150px] text-xs" value={mailDate} onChange={(e) => setMailDate(e.target.value)} aria-label="Date of the client’s mail" />
        <Input className="h-8 w-[220px] text-xs" value={mailFrom} onChange={(e) => setMailFrom(e.target.value)} placeholder="From (name / e-mail of the client)" aria-label="Who sent the mail" />
        <Input className="h-8 min-w-[220px] flex-1 text-xs" value={mailSubject} onChange={(e) => setMailSubject(e.target.value)} placeholder="Subject of the mail" aria-label="Subject of the mail" />
      </div>
      <Textarea className="min-h-8 text-xs" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What the client confirmed, e.g. does not wish to pay the Rule 86B shortfall for FY 2025-26 and accepts the risk" aria-label="What the client confirmed" />
      <div className="flex gap-2">
        <Button
          size="sm"
          className="h-8"
          disabled={!ok}
          onClick={() => {
            const d: R86bClientDecision = { mailDate, mailFrom: mailFrom.trim(), mailSubject: mailSubject.trim(), note: note.trim(), by: userName, at: new Date().toISOString() };
            update('gstr9', (g) => ({ ...g, r86bClient: d }), { action: 'Rule 86B: client’s decision recorded', archive: true });
            setOpen(false);
          }}
        >
          Record the client’s decision
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
};

export const Rule86BCard: React.FC = () => {
  const { workings: w, docs } = useWorkspace();
  const go = useGoToStep();
  const R = w.r86b;
  const ai = useEntityReading(R);
  if (!R) {
    return (
      <SectionCard title="Rule 86B — 1% of the output tax in cash">
        <p className="text-xs text-muted-foreground">Not checked: this working was reviewed and locked before the Rule 86B check was added, and keeps the figures it was reviewed with.</p>
      </SectionCard>
    );
  }
  const shortT = sumTax(R.shortfall);
  const intT = sumTax(R.interest);
  const rows = R.months.filter((m) => m.status !== 'before_rule');
  const heads: Array<[keyof Tax, string]> = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];
  return (
    <SectionCard
      title="Rule 86B — at least 1% of the output tax in cash"
      description="In a month whose taxable value (other than exempt and zero-rated) is above ₹50 lakh, the credit ledger may pay at most 99% of the output tax, unless an exception applies. Checked automatically from the as-filed GSTR-3Bs pulled from the portal; any shortfall goes to Payables with interest u/s 50."
      actions={shortT > 0.005 && R.carried ? (
        <Button size="sm" variant="outline" className="h-7" onClick={() => go('payables', { payablestab: 'disclosure' })}>
          Open Payables <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden />
        </Button>
      ) : undefined}
    >
      <div className="space-y-3">
        <div className={cn('flex items-start gap-1.5 rounded-md border px-3 py-1.5 text-xs', shortT > 0.005 ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-muted/30')}>
          {shortT > 0.005 ? <AlertOctagon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-strong" aria-hidden /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
          <span>{R.summary}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <KpiTile label="Months above ₹50 lakh" value={R.months.filter((m) => m.value > 5_000_000).length} />
          <KpiTile label="Months short in cash" value={R.months.filter((m) => m.status === 'short').length} tone={shortT > 0.005 ? 'error' : 'neutral'} />
          <KpiTile label="Short in cash" value={rupees(shortT)} tone={shortT > 0.005 ? 'error' : 'ok'} />
          <KpiTile label={`Interest u/s 50 to ${fmtDay(R.interestTo)}`} value={rupees(intT)} tone={intT > 0.005 ? 'error' : 'neutral'} />
        </div>

        <div>
          <div className="mb-1 text-xs font-semibold">Exceptions (first proviso and the Commissioner’s removal)</div>
          <ul className="space-y-1 text-xs">
            {R.exceptions.map((e) => (
              <li key={e.key} className="flex flex-wrap items-start gap-2">
                <span className={toneClass(e.met === true ? 'ok' : e.met === false ? 'muted' : 'warn')}>{e.met === true ? 'Met' : e.met === false ? 'Not met' : ai.busy ? 'Being read' : 'Not read'}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{e.label}.</span> <span className="text-muted-foreground">{e.reason}</span>
                  {e.key === 'e' && ai.busy && <span className="ml-1 inline-flex items-center gap-1 text-primary"><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> GST Assistant is reading the name…</span>}
                  {e.key === 'e' && ai.error && <span className="ml-1 text-warning-foreground"><Sparkles className="mr-0.5 inline h-3 w-3" aria-hidden />The assistant could not read it ({ai.error}); the restriction is taken to apply.</span>}
                  {e.key === 'e' && ai.ask && (
                    <Button size="sm" variant="outline" className="ml-1.5 h-6 px-2 text-xs" onClick={ai.ask}>
                      <Sparkles className="mr-1 h-3 w-3" aria-hidden />Read the name with AI
                    </Button>
                  )}
                </span>
              </li>
            ))}
            <li className="flex flex-wrap items-start gap-2">
              <span className={toneClass('muted')}>Month-wise</span>
              <span className="min-w-0 flex-1"><span className="font-medium">(d) Cash above 1% of the output tax, cumulative from April to the month.</span> <span className="text-muted-foreground">Read month by month below (Cash to date).</span></span>
            </li>
          </ul>
          <div className="mt-2 rounded-md border bg-muted/20 p-2"><RecordException doc={docs?.gstr9.r86b} /></div>
        </div>

        <ClientDecision decision={docs?.gstr9.r86bClient} short={shortT > 0.005 || R.clientDecision !== null} />

        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[980px] border-collapse text-xs" aria-label="Rule 86B month by month">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                {['Month', '3.1(a) taxable value', 'Output tax', 'Paid from credit', 'Paid in cash', '1% in cash', 'Cash to date', 'Short in cash', 'Interest u/s 50', 'Verdict'].map((h, i) => (
                  <th key={h} className={cn('whitespace-nowrap border-b px-2 py-1.5 font-semibold', i === 0 || i === 9 ? 'text-left' : 'text-right')}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const s = STATUS[m.status];
                return (
                  <tr key={m.month} className={cn(m.status === 'short' && 'bg-destructive/5')}>
                    <td className="whitespace-nowrap border-b px-2 py-1">{m.label}</td>
                    <td className={cn('border-b px-2 py-1 text-right tabular-nums', m.value > 5_000_000 && 'font-semibold')}>{money(m.value)}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{money(m.outTax)}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{money(m.itcUsed)}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{money(m.cashUsed)}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{money(m.cashRequired)}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{m.cumOut > 0 ? `${((m.cumCash / m.cumOut) * 100).toFixed(2)}%` : ''}</td>
                    <td className="border-b px-2 py-1 text-right font-medium tabular-nums text-destructive-strong">{money(sumTax(m.shortfall))}</td>
                    <td className="border-b px-2 py-1 text-right tabular-nums">{money(sumTax(m.interest))}{m.interestDays ? <span className="text-muted-foreground"> · {m.interestDays} d</span> : null}</td>
                    <td className="border-b px-2 py-1" title={m.explain}>
                      <span className={toneClass(s.tone)}>{s.label}</span>
                      <div className="mt-0.5 max-w-[360px] text-[11px] text-muted-foreground">{m.explain}{m.ties === false ? ' The return’s cash and credit totals do not equal its liability; read from the cash side.' : ''}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {shortT > 0.005 && (
              <tfoot>
                {heads.filter(([h]) => Math.abs(R.shortfall[h]) > 0.005).map(([h, l]) => (
                  <tr key={h} className="bg-muted/40">
                    <td className="border-b px-2 py-1 font-semibold" colSpan={7}>{l}: short in cash and interest ({R.carried ? 'Payables, output side' : 'client’s decision, not in Payables'})</td>
                    <td className="border-b px-2 py-1 text-right font-semibold tabular-nums">{fmtMoney(R.shortfall[h])}</td>
                    <td className="border-b px-2 py-1 text-right font-semibold tabular-nums">{fmtMoney(R.interest[h])}</td>
                    <td className="border-b px-2 py-1" />
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
        </div>
        <InterestWorking lines={R.interestLines} label="Rule 86B: how the interest u/s 50 is worked" defaultNote="Not entered: interest runs to 31 December after the year (the GSTR-9 due date)." />
        <p className="text-[11px] text-muted-foreground">
          Cash that paid the output tax = cash paid in the return (6.1) less RCM, interest and late fee, which credit cannot pay; credit = the rest of the output tax. The shortfall of a month is its own (cash paid in excess later does not pay it) and is split over the heads in proportion to the month’s output tax. Interest is at 18% from the month’s GSTR-3B due date to {fmtDay(R.interestTo)} ({R.interestToEntered ? 'the date entered' : 'the GSTR-9 due date, unless a date is entered'}); the DRC-03 recomputes it to the day of payment. Paying the shortfall by DRC-03 in cash is recorded on Payables as usual.
        </p>
      </div>
    </SectionCard>
  );
};

export default Rule86BCard;

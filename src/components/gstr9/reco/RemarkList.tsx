import React, { useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, CircleDashed, MessageSquareText, PencilLine } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { BVP_LABEL, dispositionOf } from '@/lib/gstr9/bvpRule';
import type { CaseVerdict } from '@/lib/gstr9/itcCase';
import { remarksToAnswer } from '@/lib/gstr9/itcRemarkAnswers';
import { cn } from '@/lib/utils';
import { payablesRegister } from '../figure/targetsFinish';
import { useWorkspace } from '../WorkspaceContext';
import { FigureText, useFigureGo } from './ItcFigures';
import { isMonth, monthName } from './figureSources';
import { RemarkKeep } from './RemarkAnswers';
import { RemarkLeads, RemarkReplace } from './RemarkReplace';

/**
 * The ITC remarks as a list to run through (Kunal, 31 Dec 2026; docs §64): one line each, what is to be corrected first,
 * and only the one in hand open, in the order it is dealt with: what it says, what is wrong, what to do. Shared by the
 * desktop, the phone and the Mark prepared window. The verdicts and what they hold are itcCase.ts's, unchanged.
 */
type State = 'fix' | 'kept' | 'unread' | 'ok';
const STATE: Record<State, { label: string; many: string; icon: typeof Check; dot: string; badge: 'destructive' | 'warning' | 'success' | 'outline' }> = {
  fix: { label: 'To be corrected', many: 'to correct', icon: PencilLine, dot: 'bg-destructive/10 text-destructive', badge: 'destructive' },
  kept: { label: 'Kept with a reason', many: 'kept', icon: MessageSquareText, dot: 'bg-warning/20 text-foreground', badge: 'warning' },
  unread: { label: 'Not read by AI yet', many: 'not read yet', icon: CircleDashed, dot: 'bg-muted text-muted-foreground', badge: 'outline' },
  ok: { label: 'Correct', many: 'correct', icon: Check, dot: 'bg-success/15 text-success-strong', badge: 'success' },
};
const ORDER: State[] = ['fix', 'kept', 'unread', 'ok'];
const stateOf = (v: CaseVerdict): State => (v.verdict === null ? 'unread' : v.verdict === 'allowed' ? 'ok' : remarksToAnswer([v]).length ? 'fix' : 'kept');

const NAMES: Record<string, string> = { 'dti.year': 'Whole year', 'itc.books': 'GSTR-9 and the books', 'itc.t13': 'Table 13, claimed next year', 'itc.6J': 'Table 6 and the GSTR-3B', 'itc.7e4b1': 'Reversals in Table 7', 'purchases.dt': 'Purchases and Duties & Taxes' };
const nameOf = (v: CaseVerdict) => NAMES[v.remark.id] ?? (v.remark.id.startsWith('dti.') && isMonth(v.remark.id.slice(4)) ? monthName(v.remark.id.slice(4)) : v.remark.label);
/** "IGST 100.50 less than the books" */
const gapWords = (v: CaseVerdict) => v.remark.side.replace(/The GSTR-3B claims /g, '').replace(/ ?A head within ₹1 is rounding\.$/, '').replace(/\.$/, '');
/** The figures the remark speaks of, before any other holding the same amount. */
const own = (v: CaseVerdict) => [v.remark.id.startsWith('dti.') ? `m.${v.remark.id.slice(4)}` : '', `d.${v.remark.id}`].filter(Boolean);

/** Two sentences, and the rest on a press. */
const Brief: React.FC<{ text: string; first: string[] }> = ({ text, first }) => {
  const [all, setAll] = useState(false);
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z"“])/);
  const cut = parts.length > 2 && text.length > 260;
  return (
    <>
      <FigureText first={first}>{cut && !all ? parts.slice(0, 2).join(' ') : text}</FigureText>
      {cut && <> <button type="button" onClick={() => setAll(!all)} className="font-medium text-primary hover:underline">{all ? 'Show less' : 'Read more'}</button></>}
    </>
  );
};

const RemarkBody: React.FC<{ v: CaseVerdict; phone?: boolean }> = ({ v, phone }) => {
  const nav = useFigureGo();
  const { workings: w } = useWorkspace();
  const state = stateOf(v);
  const first = own(v);
  const d = w.diffs.find((x) => x.key === v.remark.id);
  const toPay = state !== 'ok' && /payables|drc-?03/i.test(v.need) && nav;
  const label = 'text-xs font-semibold text-muted-foreground';
  return (
    <div className="space-y-2.5">
      <div>
        <p className={label}>The remark says</p>
        <blockquote className="mt-0.5 border-l-2 border-border pl-3">{v.remark.text ? <FigureText first={first}>{v.remark.text}</FigureText> : 'Nothing is written.'}</blockquote>
        {d?.justification?.split && <p className="mt-1 text-xs text-muted-foreground"><FigureText first={first}>{v.remark.reason}</FigureText></p>}
      </div>
      {v.why && (
        <div>
          <p className={label}>{v.verdict === 'allowed' ? 'Why it is correct' : 'What is wrong'}</p>
          <p className="mt-0.5"><Brief text={v.why} first={first} /></p>
        </div>
      )}
      {v.verdict !== 'allowed' && v.need && (
        <div className={cn('border-l-4 border-primary bg-primary/5', phone ? 'rounded-r-xl px-3.5 py-3' : 'rounded-r-md px-3 py-2')}>
          <p className="text-xs font-semibold text-primary">What to do</p>
          <p className="mt-0.5 font-medium"><FigureText first={first}>{v.need}</FigureText></p>
          {toPay && (
            <button type="button" onClick={() => nav.go(payablesRegister)} className={cn('mt-1 inline-flex items-center gap-1 font-medium text-primary hover:underline', phone ? 'min-h-[44px]' : 'text-xs')}>
              Open Payables<ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      )}
      {v.remark.leads.length > 0 && v.verdict !== 'allowed' && <RemarkLeads leads={v.remark.leads} />}
      <RemarkReplace verdict={v} phone={phone} />
      <RemarkKeep verdict={v} phone={phone} />
    </div>
  );
};

export const RemarkList: React.FC<{ verdicts: CaseVerdict[]; phone?: boolean; filters?: boolean }> = ({ verdicts, phone, filters = true }) => {
  const { workings: w } = useWorkspace();
  const [show, setShow] = useState<State | null>(null);
  // Untouched, the first one to correct is open; from then on what the person opens or folds.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const list = verdicts.map((v, k) => ({ v, k, state: stateOf(v) })).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.k - b.k);
  const count = (s: State) => list.filter((x) => x.state === s).length;
  const on = show && count(show) ? show : null;
  const firstFix = list.find((x) => x.state === 'fix')?.v.remark.id;
  const isOpen = (id: string) => open[id] ?? id === firstFix;
  return (
    <div className="space-y-2">
      {filters && list.length > 1 && (
        <div role="group" aria-label="Show remarks" className="flex flex-wrap gap-1.5">
          {([null, ...ORDER.filter(count)] as Array<State | null>).map((s) => (
            <button key={s ?? 'all'} type="button" aria-pressed={on === s} onClick={() => setShow(s)}
              className={cn('border font-medium transition-colors', phone ? 'min-h-[44px] rounded-xl px-3.5 text-[13px]' : 'h-7 rounded-full px-3 text-xs',
                on === s ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:bg-muted')}>
              {s ? `${count(s)} ${STATE[s].many}` : `All ${list.length}`}
            </button>
          ))}
        </div>
      )}
      <ul className={cn('divide-y overflow-hidden border bg-card', phone ? 'rounded-2xl' : 'rounded-md')}>
        {list.map(({ v, state }) => {
          const S = STATE[state];
          const Icon = S.icon;
          const id = v.remark.id;
          const up = isOpen(id);
          const j = w.diffs.find((d) => d.key === id)?.justification;
          const disp = dispositionOf(j);
          const reason = j?.split ? 'Split between reasons' : disp ? BVP_LABEL[disp] : '';
          return (
            <li key={id} hidden={!!on && on !== state}>
              <button type="button" aria-expanded={up} onClick={() => setOpen((o) => ({ ...o, [id]: !up }))}
                className={cn('flex w-full items-center gap-3 text-left hover:bg-muted/50', phone ? 'min-h-[60px] px-4 py-3' : 'px-3 py-2.5', up && 'bg-muted/40')}>
                <span className={cn('flex h-7 w-7 flex-none items-center justify-center rounded-full', S.dot)}><Icon className="h-3.5 w-3.5" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-0.5', phone ? 'text-[15px]' : 'text-sm')}>
                    <span className="font-semibold">{nameOf(v)}</span>
                    {gapWords(v) && <span className="tabular-nums">{gapWords(v)}</span>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{reason ? `Reason picked: ${reason}` : 'No reason picked yet'}</span>
                </span>
                <Badge variant={S.badge} className={cn('flex-none whitespace-nowrap', phone && 'hidden')}>{S.label}</Badge>
                {phone && <span className="sr-only">{S.label}</span>}
                <ChevronDown className={cn('h-4 w-4 flex-none text-muted-foreground transition-transform', up && 'rotate-180')} aria-hidden />
              </button>
              {/* Kept in place once opened, so a half-written remark is not lost by folding it. */}
              {(up || open[id] !== undefined) && (
                <div hidden={!up} className={cn(phone ? 'px-4 pb-4 pt-1 text-[14px] leading-snug' : 'py-2.5 pl-[52px] pr-4 text-sm')}><RemarkBody v={v} phone={phone} /></div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default RemarkList;

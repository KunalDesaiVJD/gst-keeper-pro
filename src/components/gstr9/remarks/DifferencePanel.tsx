/**
 * One layout for every difference (remarkView.ts, docs §86): how much, why, and the one thing to do. Desktop and phone.
 * `DiffWalk` is the how much and why, `RemarkVerdictLine` the one thing the checks say about the remark, `MoreAbout` what
 * is read only when asked for.
 */
import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Scale } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DiffLine } from '@/lib/gstr9/engine';
import type { BvpSplitPart, ValTax } from '@/lib/gstr9/types';
import type { ReasonPick } from '@/lib/gstr9/itcClaims';
import { BVP_LABEL, itcPartShown } from '@/lib/gstr9/bvpRule';
import { amountShown, remarkVerdict, remarkView, type Cause } from '@/lib/gstr9/remarkView';
import { remarkTableOf, withoutStopped } from '@/lib/gstr9/remarkRules';
import { useWorkspace } from '../WorkspaceContext';

/** The difference, what explains it, and what is left. One row when nothing explains a part of it. */
export const DiffWalk: React.FC<{ line: DiffLine; label?: string; phone?: boolean; className?: string }> = ({ line, label, phone, className }) => {
  const { workings } = useWorkspace();
  const v = useMemo(() => remarkView(line, workings.tolerance), [line, workings.tolerance]);
  if (!v.columns.length) return null;
  const pad = phone ? 'py-2' : 'py-1';
  const cells = (a: ValTax, strong?: boolean) => v.columns.map((c) => (
    <td key={c.key} className={cn('whitespace-nowrap pl-3 text-right align-top tabular-nums', pad, strong && 'font-semibold')}>{amountShown(line.key, a[c.key])}</td>
  ));
  const where = (c: Cause) => (c.by === 'own' ? null : <span className="text-muted-foreground"> · {c.where}</span>);
  const answered = !line.open && (!!line.justification?.text?.trim() || !!line.shared);
  return (
    <div className={cn('overflow-x-auto', phone ? 'rounded-xl bg-muted px-3.5 py-1 text-[13px]' : 'text-xs', className)}>
      <table className="w-full max-w-2xl border-collapse" aria-label={`${line.label}: what it is made of`}>
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="sr-only">Reason</th>
            {v.columns.map((c) => <th key={c.key} scope="col" className={cn('whitespace-nowrap pl-3 text-right font-medium', pad)}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t">
            <th scope="row" className={cn('pr-2 text-left font-semibold', pad)}>{label ?? 'Difference'}</th>
            {cells(v.diff, true)}
          </tr>
          {v.causes.map((c, k) => (
            <tr key={k} className="border-t border-border/60">
              <th scope="row" className={cn('pr-2 text-left align-top font-normal', pad)}>{c.label}{where(c)}</th>
              {cells(c.amount)}
            </tr>
          ))}
          {v.causes.length > 0 && (
            <tr className="border-t">
              <th scope="row" className={cn('pr-2 text-left font-semibold', pad)}>{!v.open ? 'Left' : answered ? 'Explained by the remark below' : 'Still to explain'}</th>
              {cells(v.left, true)}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
};

const FIX_HEADS = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']] as const;
const money = (v: number) => Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The most important thing the checks say about the remark, on one line; the rest of it on a click. */
export const RemarkVerdictLine: React.FC<{ line: DiffLine; remark: string; saved?: boolean; onTakeOut?: (text: string) => void; phone?: boolean; /** The reason as picked in the box. */ pick?: ReasonPick; /** Takes the split the remark tells. */ onFix?: (split: BvpSplitPart[]) => void }> = ({ line, remark, saved, onTakeOut, phone, pick, onFix }) => {
  const { workings, financialYear } = useWorkspace();
  const [more, setMore] = useState(false);
  const signedBefore = !!workings.ctx.c9RemarkLegacy;
  const wordsBefore = !!workings.ctx.itcWordsLegacy;
  const v = useMemo(() => remarkVerdict(line, remark, { tolerance: workings.tolerance, financialYear, saved, signedBefore, wordsBefore, pick }), [line, remark, workings.tolerance, financialYear, saved, signedBefore, wordsBefore, pick]);
  if (v.level === 'quiet') return null;
  const table = remarkTableOf(line.key);
  const without = v.rule && onTakeOut && table ? withoutStopped(table, remark, financialYear) : null;
  const Icon = v.level === 'ok' ? CheckCircle2 : v.level === 'stop' ? AlertTriangle : Scale;
  const link = cn('font-medium text-primary hover:underline', phone && 'min-h-[44px]');
  return (
    <div role="status" className={cn('flex items-start gap-1.5', phone ? 'text-[13px]' : 'text-xs', v.level === 'stop' ? 'text-destructive-strong' : 'text-foreground')}>
      <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', v.level === 'ok' && 'text-success-strong', v.level === 'look' && 'text-warning')} aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <p>
          {v.text}{' '}
          {v.more && <button type="button" className={link} aria-expanded={more} onClick={() => setMore((x) => !x)}>{more ? 'Less' : 'Why'}</button>}
          {without !== null && <> <button type="button" className={cn(link, 'ml-2')} onClick={() => onTakeOut!(without)}>{without ? 'Take that sentence out' : 'Take the remark out'}</button></>}
        </p>
        {more && v.more && <p className="text-muted-foreground">{v.more}</p>}
        {v.fix && onFix && (
          <p className="text-foreground">
            As the remark says: {v.fix.map((p) => `${BVP_LABEL[p.disposition]} ${FIX_HEADS.filter(([h]) => Math.abs(p.amount[h] ?? 0) > 0.004).map(([h, n]) => `${n} ${money(itcPartShown(line.key, p.disposition, (line.bvp?.box ?? line.bvp?.residual ?? line.diff)[h], p.amount[h] ?? 0))}`).join(', ')}`).join('; ')}.{' '}
            <button type="button" className={link} onClick={() => onFix(v.fix!)}>Split it so</button>
          </p>
        )}
      </div>
    </div>
  );
};

/** The line's own words cannot stay and the reason given at the source serves: one press takes them out. */
export const InsteadCard: React.FC<{ line: DiffLine; onUse: () => void; phone?: boolean }> = ({ line, onUse, phone }) => {
  if (!line.instead) return null;
  return (
    <div className={cn('border border-dashed', phone ? 'rounded-xl px-3.5 py-3 text-[13px]' : 'rounded-md px-2.5 py-1.5 text-xs')}>
      <p className="text-muted-foreground">The reason already given for this ITC reads:</p>
      <p className="whitespace-pre-line">{line.instead.words}</p>
      <button type="button" className={cn('font-medium text-primary hover:underline', phone && 'min-h-[44px]')} onClick={onUse}>
        Use this instead
      </button>
      <span className="ml-2 text-muted-foreground">from {line.instead.sources.map((s) => s.label).join('; ')}</span>
    </div>
  );
};

/** What is read only when asked for. Nothing in it is needed to answer the line. */
export const MoreAbout: React.FC<{ label?: string; children: React.ReactNode; phone?: boolean }> = ({ label = 'More about this line', children, phone }) => {
  const kids = React.Children.toArray(children);
  if (!kids.length) return null;
  return (
    <details className={cn('group text-muted-foreground', phone ? 'text-[13px]' : 'text-[11px] leading-snug')}>
      <summary className={cn('flex cursor-pointer list-none items-center gap-1 font-medium text-primary [&::-webkit-details-marker]:hidden', phone && 'min-h-[44px]')}>
        <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" aria-hidden />{label}
      </summary>
      <div className="space-y-1.5 pt-1.5">{kids}</div>
    </details>
  );
};

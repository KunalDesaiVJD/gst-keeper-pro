/** What a GSTR-9C remark may and may not say, beside every box that takes one (remarkRules.ts, docs §84). Desktop and phone. */
import React from 'react';
import { cn } from '@/lib/utils';
import { checkRemark, REMARK_GUIDE, remarkTableOf, withoutStopped } from '@/lib/gstr9/remarkRules';
import { useWorkspace } from '../WorkspaceContext';

/** "What to write here": opens under the box. */
export const RemarkGuideNote: React.FC<{ lineKey: string; phone?: boolean }> = ({ lineKey, phone }) => {
  const table = remarkTableOf(lineKey);
  if (!table) return null;
  const g = REMARK_GUIDE[table];
  const list = (title: string, items: string[]) => (
    <div>
      <p className="font-medium text-foreground">{title}</p>
      <ul className="list-disc pl-4">{items.map((x) => <li key={x}>{x}</li>)}</ul>
    </div>
  );
  return (
    <details className={cn('text-muted-foreground', phone ? 'rounded-xl bg-muted px-3.5 text-[13px]' : 'text-[11px] leading-snug')}>
      <summary className={cn('cursor-pointer font-medium text-primary', phone && 'flex min-h-[44px] items-center')}>What to write in Table {table}, and what not to</summary>
      <div className={cn('grid gap-2 pt-1', phone ? 'pb-3' : 'rounded-md border bg-muted/40 p-2 sm:grid-cols-2')}>
        {list('Write', g.write)}
        {list('Do not write', g.not)}
      </div>
    </details>
  );
};

/** What the rules say about the words in the box. `onTakeOut`: put the remark back without the sentence that may not stand. */
export const RemarkRulesNote: React.FC<{ lineKey: string; remark: string; onTakeOut?: (text: string) => void; phone?: boolean }> = ({ lineKey, remark, onTakeOut, phone }) => {
  const { financialYear } = useWorkspace();
  const table = remarkTableOf(lineKey);
  const issues = table && remark.trim() ? checkRemark(table, remark, financialYear) : [];
  if (!table || !issues.length) return null;
  const without = onTakeOut && issues.some((x) => x.level === 'stop') ? withoutStopped(table, remark, financialYear) : null;
  return (
    <div role="status" className={cn('space-y-1', phone ? 'rounded-xl bg-muted px-3.5 py-3 text-[13px]' : 'text-[11px] leading-snug')}>
      {issues.map((x) => (
        <p key={x.rule} className={x.level === 'stop' ? 'text-destructive-strong' : 'text-muted-foreground'}>
          {x.level === 'stop' ? 'Not accepted: ' : 'Check: '}&ldquo;{x.words}&rdquo;. {x.why}
        </p>
      ))}
      {without !== null && (
        <button type="button" className={cn('font-medium text-primary hover:underline', phone && 'min-h-[44px]')} onClick={() => onTakeOut!(without)}>
          {without ? 'Take that sentence out' : 'Take the remark out'}
        </button>
      )}
    </div>
  );
};

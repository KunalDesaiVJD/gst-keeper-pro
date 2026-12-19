// The record's own header on the notice and case pages (redesign v3, 19 Dec
// 2026; boards NtCase, NtCaseAppeal, NtNoticeDraft, NtNoticeIssues): a tinted
// icon tile, the record's title with its reference line under it, the page's
// own tabs (Case | Appeal) and its actions on the same row: at most two plain
// buttons, the More menu, then the one primary.
import React from 'react';
import { cn } from '@/lib/utils';
import { WS_TAB, WS_TAB_ACTIVE } from '@/components/workspace/theme';

export const RecordHeader: React.FC<{
  icon: React.ReactNode;
  title: React.ReactNode;
  /** The reference line (case number, client, FY...). */
  sub?: React.ReactNode;
  /** A third line, e.g. the notice's own description. */
  description?: React.ReactNode;
  /** The page's own tabs, drawn before the actions. */
  tabs?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}> = ({ icon, title, sub, description, tabs, actions, className }) => (
  <header className={cn('flex flex-wrap items-start justify-between gap-3 md:pr-12', className)}>
    <div className="flex min-w-0 flex-1 basis-[22rem] items-start gap-2.5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary [&>svg]:h-4 [&>svg]:w-4" aria-hidden>
        {icon}
      </div>
      <div className="min-w-0 space-y-0.5">
        <h1 className="break-words font-heading text-lg font-bold leading-tight text-foreground">{title}</h1>
        {sub && <p className="text-sm text-muted-foreground">{sub}</p>}
        {description}
      </div>
    </div>
    {(tabs || actions) && (
      <div className="flex flex-wrap items-center gap-2">
        {tabs}
        {actions}
      </div>
    )}
  </header>
);

/** A small segmented switch in the header (Case | Appeal), in the app's tab colours. */
export function HeaderSeg<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void; options: [T, React.ReactNode][];
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex items-center gap-0.5 rounded-md border border-primary/20 bg-primary/[0.08] p-0.5">
      {options.map(([k, text]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} onClick={() => onChange(k)}
          className={cn(WS_TAB, 'h-8 gap-1.5 px-3', value === k && WS_TAB_ACTIVE)}>
          {text}
        </button>
      ))}
    </div>
  );
}

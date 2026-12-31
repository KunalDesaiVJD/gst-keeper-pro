import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, Info, XCircle } from 'lucide-react';
import { InfoBanner } from '@/components/page';
import { cn } from '@/lib/utils';

/**
 * Every message a step of the 9 / 9C working has to give, on one line (docs/GSTR9_9C_WORKINGS.md §71).
 *
 *  stop  must be settled: tax still to pay, a difference with no reason, HSN unlike the filed return
 *  todo  asks for a look or an action, holds nothing by itself
 *  info  the state of the working (read-only, edited after the sign-off); always named
 *  note  background; folded behind "n notes"
 *
 * A component says <StepNotice> wherever it lives; the message shows as a chip in <StepNoticeBar>, and in full
 * under it on a click. Two components saying the same thing use one id, and it is said once.
 */
export type NoticeLevel = 'stop' | 'todo' | 'info' | 'note';

interface Entry { token: string; id: string; level: NoticeLevel; short: string }
interface Ctx {
  put: (e: Entry) => void;
  drop: (token: string) => void;
  /** Entries that are shown: the first of each id. */
  shown: Entry[];
  open: string | null;
  setOpen: (id: string | null) => void;
  host: HTMLElement | null;
  setHost: (el: HTMLElement | null) => void;
}
const NoticeCtx = createContext<Ctx | null>(null);

const RANK: Record<NoticeLevel, number> = { stop: 0, todo: 1, info: 2, note: 3 };
const NOTES = '·notes';
const LEVEL_WORD: Record<NoticeLevel, string> = { stop: 'Must be settled: ', todo: 'To look at: ', info: '', note: '' };
const ICON: Record<NoticeLevel, (cls: string) => React.ReactNode> = {
  stop: (c) => <XCircle className={cn(c, 'text-destructive-strong')} aria-hidden />,
  todo: (c) => <AlertTriangle className={cn(c, 'text-warning')} aria-hidden />,
  info: (c) => <Info className={cn(c, 'text-info')} aria-hidden />,
  note: (c) => <Info className={cn(c, 'text-muted-foreground')} aria-hidden />,
};
const CHIP: Record<NoticeLevel, string> = {
  stop: 'border-destructive/40 bg-destructive/10 font-semibold text-destructive-strong hover:bg-destructive/15',
  todo: 'border-warning/50 bg-warning/10 font-medium text-foreground hover:bg-warning/20',
  info: 'border-info/30 bg-info/5 text-foreground hover:bg-info/10',
  note: 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
};

/** Holds the messages of the open step. `resetKey` (the step) folds whatever was open. */
export const StepNoticeProvider: React.FC<{ resetKey?: string; children: React.ReactNode }> = ({ resetKey, children }) => {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => setOpen(null), [resetKey]);
  const put = useCallback((e: Entry) => setEntries((l) => (l.some((x) => x.token === e.token) ? l.map((x) => (x.token === e.token ? e : x)) : [...l, e])), []);
  const drop = useCallback((token: string) => setEntries((l) => l.filter((x) => x.token !== token)), []);
  const shown = useMemo(
    () => entries.filter((e, i) => entries.findIndex((x) => x.id === e.id) === i).sort((a, b) => RANK[a.level] - RANK[b.level]),
    [entries],
  );
  const value = useMemo(() => ({ put, drop, shown, open, setOpen, host, setHost }), [put, drop, shown, open, host]);
  return <NoticeCtx.Provider value={value}>{children}</NoticeCtx.Provider>;
};

/** The one line, and under it the message that was opened. Nothing to say, nothing shown. */
export const StepNoticeBar: React.FC<{ phone?: boolean; className?: string }> = ({ phone, className }) => {
  const ctx = useContext(NoticeCtx);
  const panel = useId();
  if (!ctx) return null;
  const { shown, open, setOpen, setHost } = ctx;
  const named = shown.filter((e) => e.level !== 'note');
  const notes = shown.filter((e) => e.level === 'note');
  const isOpen = open === NOTES ? notes.length > 0 : named.some((e) => e.id === open);
  const chip = (id: string, level: NoticeLevel, text: string) => {
    const on = open === id;
    return (
      <button
        key={id}
        type="button"
        aria-expanded={on}
        aria-controls={panel}
        onClick={() => setOpen(on ? null : id)}
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 rounded-full border text-left leading-snug transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          phone ? 'min-h-11 px-3.5 py-1.5 text-[13px]' : 'min-h-7 px-2.5 py-0.5 text-xs',
          CHIP[level],
          on && 'ring-1 ring-current',
        )}
      >
        {ICON[level]('h-3.5 w-3.5 shrink-0')}
        {LEVEL_WORD[level] && <span className="sr-only">{LEVEL_WORD[level]}</span>}
        <span className="min-w-0">{text}</span>
        <ChevronDown className={cn('h-3 w-3 shrink-0 opacity-60 transition-transform', on && 'rotate-180')} aria-hidden />
      </button>
    );
  };
  return (
    <section aria-label="Messages on this step" className={cn('space-y-1.5', !shown.length && 'hidden', className)}>
      <div role="status" className="flex flex-wrap items-center gap-1.5">
        {named.map((e) => chip(e.id, e.level, e.short))}
        {notes.length > 0 && chip(NOTES, 'note', notes.length === 1 ? '1 note' : `${notes.length} notes`)}
      </div>
      {/* Each message draws itself in here (a portal), so its buttons and reason editors keep working. */}
      <div id={panel} ref={setHost} className={cn('divide-y rounded-lg border bg-card shadow-sm', !isOpen && 'hidden')} />
    </section>
  );
};

/** One message. `short` is the chip (a few words, with the figure); `lead` and the children are the full text. */
export const StepNotice: React.FC<{
  id: string;
  level: NoticeLevel;
  short: string;
  lead?: React.ReactNode;
  action?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ id, level, short, lead, action, children }) => {
  const ctx = useContext(NoticeCtx);
  const token = useId();
  const put = ctx?.put;
  const drop = ctx?.drop;
  useEffect(() => { put?.({ token, id, level, short }); }, [put, token, id, level, short]);
  useEffect(() => () => drop?.(token), [drop, token]);
  // Outside a working's bar the message still shows, as a banner.
  if (!ctx) return <InfoBanner tone={level === 'stop' ? 'error' : level === 'todo' ? 'warn' : 'info'} lead={lead} action={action}>{children}</InfoBanner>;
  if (!ctx.host || !ctx.shown.some((e) => e.token === token)) return null;
  const on = level === 'note' ? ctx.open === NOTES : ctx.open === id;
  return createPortal(
    <div data-notice={id} hidden={!on} className={cn('flex items-start gap-2.5 px-3.5 py-2.5 text-sm', !on && 'hidden')}>
      {ICON[level]('mt-0.5 h-4 w-4 shrink-0')}
      <div className="min-w-0 flex-1">
        {lead && <b className="font-semibold">{lead} </b>}
        {children}
      </div>
      {action && <div className="shrink-0 text-sm font-medium [&_a]:underline">{action}</div>}
    </div>,
    ctx.host,
  );
};

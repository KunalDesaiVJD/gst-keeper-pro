// Small building blocks shared by the Annual return and Builder phone views
// (Phase 4, 19 Dec 2026): a status word with its tone, a bottom sheet with a
// title and a footer, a search box and the pick-one sheet. Built on the phone
// kit (README.md in src/components/phone): status is a word plus a tone, never
// colour alone; sheets, not dialogs.
import React from 'react';
import { Check, Search } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { cn } from '@/lib/utils';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted' | 'navy';

const TONE_CLASS: Record<Tone, string> = {
  ok: 'border-success/50 bg-success/15 text-foreground',
  warn: 'border-warning/60 bg-warning/20 text-foreground',
  bad: 'border-destructive/60 bg-destructive/10 text-foreground',
  info: 'border-info/50 bg-info/15 text-foreground',
  muted: 'border-border bg-muted text-muted-foreground',
  navy: 'border-primary bg-primary text-primary-foreground',
};

/** A status word in its tone (the word carries the meaning; the tone only helps). */
export const ToneBadge: React.FC<{ tone: Tone; children: React.ReactNode; className?: string }> = ({ tone, children, className }) => (
  <span className={cn('inline-flex h-6 flex-none items-center whitespace-nowrap rounded-full border px-2 text-xs font-medium', TONE_CLASS[tone], className)}>
    {children}
  </span>
);

/** A bottom sheet with a title, its body, and an optional footer (the confirm buttons). */
export const PhoneSheet: React.FC<{
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Keep it open while something runs. */
  busy?: boolean;
}> = ({ open, onOpenChange, title, description, children, footer, busy }) => (
  <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
    <DrawerContent className="max-h-[92dvh] px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
      <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{title}</DrawerTitle>
      {description ? <DrawerDescription asChild><div className="mt-1 text-[14px] text-foreground/75">{description}</div></DrawerDescription>
        : <DrawerDescription className="sr-only">{title}</DrawerDescription>}
      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">{children}</div>
      {footer ? <div className="mt-4 flex gap-2.5">{footer}</div> : null}
    </DrawerContent>
  </Drawer>
);

/** The two buttons at the foot of a sheet: Cancel and the one confirm. */
export const SheetButtons: React.FC<{
  onCancel: () => void; confirmLabel: string; onConfirm: () => void; disabled?: boolean; busy?: boolean; destructive?: boolean;
}> = ({ onCancel, confirmLabel, onConfirm, disabled, busy, destructive }) => (
  <>
    <button type="button" onClick={onCancel} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
    <button type="button" onClick={onConfirm} disabled={disabled || busy}
      className={cn('h-12 flex-1 rounded-xl text-base font-semibold text-white disabled:opacity-50', destructive ? 'bg-destructive' : 'bg-primary')}>
      {busy ? 'Working…' : confirmLabel}
    </button>
  </>
);

/** The search box at the top of a long list. */
export const SearchField: React.FC<{ value: string; onChange: (v: string) => void; placeholder: string }> = ({ value, onChange, placeholder }) => (
  <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
    <Search className="h-[18px] w-[18px] flex-none text-muted-foreground" aria-hidden />
    <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
      className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
  </label>
);

/** Pick one of a list on a sheet (a client, a year, a project). */
export function PickSheet<K extends string>({ open, onOpenChange, title, options, value, onPick, searchable }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string;
  options: { key: K; label: string; sub?: string }[]; value: K | null; onPick: (k: K) => void; searchable?: boolean;
}) {
  const [q, setQ] = React.useState('');
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(needle)) : options;
  return (
    <PhoneSheet open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setQ(''); }} title={title}>
      {searchable ? <SearchField value={q} onChange={setQ} placeholder="Search" /> : null}
      <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
        {shown.map((o) => (
          <button key={o.key} type="button" onClick={() => { onPick(o.key); onOpenChange(false); setQ(''); }}
            className="flex min-h-[52px] w-full items-center gap-3 border-b border-border/60 px-4 py-2 text-left last:border-b-0 active:bg-muted">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] font-medium">{o.label}</span>
              {o.sub ? <span className="truncate text-xs text-muted-foreground">{o.sub}</span> : null}
            </span>
            {o.key === value ? <Check className="h-5 w-5 flex-none text-primary" aria-label="Chosen" /> : null}
          </button>
        ))}
        {!shown.length ? <p className="px-4 py-4 text-sm text-muted-foreground">Nothing matches.</p> : null}
      </div>
    </PhoneSheet>
  );
}

/** A labelled text area for a reason or a note. */
export const NoteField: React.FC<{ label: string; value: string; onChange: (v: string) => void; min?: number; rows?: number; placeholder?: string }> = ({ label, value, onChange, min, rows = 3, placeholder }) => (
  <label className="flex flex-col gap-1.5 text-[13px] font-medium">
    <span>{label}{min ? ` (at least ${min} characters)` : ''}</span>
    <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={placeholder}
      className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
    {min ? <span className={cn('text-xs font-normal', value.trim().length >= min ? 'text-muted-foreground' : 'text-destructive')}>{value.trim().length} of {min} characters</span> : null}
  </label>
);

/** ₹ with Indian grouping, no paise unless asked. */
export const inr = (n: number | null | undefined, paise = false): string => {
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: paise ? 2 : 0, minimumFractionDigits: paise ? 2 : 0 });
  return `${v < 0 ? '−' : ''}₹${s}`;
};

/** "16 Dec 2026" for an ISO date or timestamp. */
export const dayText = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

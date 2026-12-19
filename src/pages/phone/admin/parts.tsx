// Small shared pieces of the Phase 5 phone screens (Reports, Settings and the
// administrator's screens): an initials avatar, a round icon tile, a search
// field and a tone word. Built from the phone kit's look (src/components/phone).
import React from 'react';
import { Search } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { cn } from '@/lib/utils';

/** Two initials in a navy-tinted circle. */
export const Initials: React.FC<{ name: string; className?: string }> = ({ name, className }) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const text = ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0]?.[1] ?? '')).toUpperCase();
  return (
    <span aria-hidden className={cn('flex h-9 w-9 flex-none items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary', className)}>
      {text || '?'}
    </span>
  );
};

/** A leading icon tile for a settings row. */
export const IconTile: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span aria-hidden className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-primary/10 text-primary [&>svg]:h-[18px] [&>svg]:w-[18px]">{children}</span>
);

/** The search box at the top of a long list. */
export const SearchField: React.FC<{ value: string; onChange: (v: string) => void; placeholder: string; label?: string }> = ({ value, onChange, placeholder, label }) => (
  <label className="relative flex-none">
    <span className="sr-only">{label ?? placeholder}</span>
    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-muted-foreground" />
    <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
      className="h-11 w-full rounded-xl border border-input bg-card pl-10 pr-3 text-base" />
  </label>
);

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted';
const VARIANT: Record<Tone, 'success' | 'warning' | 'destructive' | 'info' | 'secondary'> = {
  ok: 'success', warn: 'warning', bad: 'destructive', info: 'info', muted: 'secondary',
};

/** Status as a word with a tone (never colour alone). */
export const ToneWord: React.FC<{ tone: Tone; children: React.ReactNode; className?: string }> = ({ tone, children, className }) => (
  <Badge variant={VARIANT[tone]} className={cn('whitespace-nowrap text-[11px] font-medium', className)}>{children}</Badge>
);

/** One muted line under a group. */
export const Hint: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <p className={cn('px-1 text-xs text-muted-foreground', className)}>{children}</p>
);

/** A switch row inside a ListGroup: title, sub line, a real checkbox switch at least 44 px. */
export const SwitchRow: React.FC<{
  title: React.ReactNode; sub?: React.ReactNode; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string; trailing?: React.ReactNode;
}> = ({ title, sub, checked, disabled, onChange, label, trailing }) => (
  <div className="flex min-h-[60px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
    <span className="flex min-w-0 flex-1 flex-col leading-[18px]">
      <span className="text-[15px] font-semibold">{title}</span>
      {sub ? <span className="text-[13px] text-muted-foreground">{sub}</span> : null}
    </span>
    {trailing}
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn('relative h-[31px] w-[51px] flex-none rounded-full transition-colors disabled:opacity-50', checked ? 'bg-primary' : 'bg-muted-foreground/30')}>
      <span className={cn('absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[22px]' : 'translate-x-[2px]')} />
    </button>
  </div>
);

const IST = 'Asia/Kolkata';
const dFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' });
const tFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false });

/** "10:02" today, else "16 Dec 2026, 10:02" (IST). */
export function whenIst(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return dFmt.format(d) === dFmt.format(new Date()) ? tFmt.format(d) : `${dFmt.format(d)}, ${tFmt.format(d)}`;
}

/** "16 Dec 2026" (IST). */
export function dateIst(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dFmt.format(d);
}

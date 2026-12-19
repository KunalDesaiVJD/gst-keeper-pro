import React, { useLayoutEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface BarAction { label: string; onClick: () => void; disabled?: boolean; busy?: boolean; icon?: React.ReactNode }

/**
 * The screen's ONE primary action, in thumb reach: a sticky bottom bar above
 * the tab bar (or the home indicator when the tab bar is hidden). A secondary
 * may sit beside it; anything else belongs in the "..." ActionSheet.
 * While up it sets --phone-actionbar-h, so toasts sit above it (Phase 1).
 */
export const ActionBar: React.FC<{
  primary?: BarAction; secondary?: BarAction; children?: React.ReactNode; className?: string;
  /** false on a drill-down record that hides the tab bar: the bar sits on the home indicator. */
  overTabBar?: boolean;
}> = ({ primary, secondary, children, className, overTabBar = true }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof document === 'undefined') return;
    const root = document.documentElement;
    const set = () => root.style.setProperty('--phone-actionbar-h', `${el.offsetHeight}px`);
    set();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); root.style.removeProperty('--phone-actionbar-h'); };
  }, []);
  return (
    <div ref={ref} className={cn('fixed inset-x-0 z-30 border-t border-border bg-card/95 px-4 pt-3 backdrop-blur',
      overTabBar ? 'bottom-[var(--phone-tabbar-h)] pb-3' : 'bottom-0 pb-[max(12px,env(safe-area-inset-bottom))]', className)}>
      {children}
      <div className="flex gap-2.5">
        {secondary ? (
          <button type="button" onClick={secondary.onClick} disabled={secondary.disabled || secondary.busy}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-input bg-card text-base font-semibold text-foreground disabled:opacity-50">
            {secondary.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : secondary.icon}{secondary.label}
          </button>
        ) : null}
        {primary ? (
          <button type="button" onClick={primary.onClick} disabled={primary.disabled || primary.busy}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
            {primary.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : primary.icon}{primary.label}
          </button>
        ) : null}
      </div>
    </div>
  );
};

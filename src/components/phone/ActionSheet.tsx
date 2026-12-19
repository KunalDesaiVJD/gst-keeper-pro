import React from 'react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { cn } from '@/lib/utils';

export interface SheetItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  /** Red, and always placed last. */
  destructive?: boolean;
  disabled?: boolean;
  /** Shown under the label (e.g. "Needs the duty: Approve clients"). */
  hint?: string;
}
export interface SheetGroup { key: string; label?: string; items: SheetItem[] }

/**
 * The "..." menu of a phone screen: a bottom sheet of grouped actions,
 * destructive ones last and in red, then Cancel. Selecting closes it.
 */
export const ActionSheet: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; groups: SheetGroup[] }> = ({ open, onOpenChange, title, description, groups }) => {
  const normal = groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.destructive) })).filter((g) => g.items.length);
  const destructive = groups.flatMap((g) => g.items.filter((i) => i.destructive));
  const all = destructive.length ? [...normal, { key: '__destructive', items: destructive }] : normal;
  const pick = (i: SheetItem) => { onOpenChange(false); i.onSelect(); };
  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="px-1 pt-2 text-center text-[13px] font-semibold text-muted-foreground">{title}</DrawerTitle>
        {description ? <DrawerDescription className="px-1 text-center text-xs">{description}</DrawerDescription> : <DrawerDescription className="sr-only">{title}</DrawerDescription>}
        <div className="mt-3 flex flex-col gap-3">
          {all.map((g) => (
            <div key={g.key} role="group" aria-label={g.label} className="overflow-hidden rounded-2xl border border-border/60 bg-card">
              {g.label ? <div className="px-4 pt-2 text-xs font-semibold text-muted-foreground">{g.label}</div> : null}
              {g.items.map((i) => (
                <button key={i.key} type="button" disabled={i.disabled} onClick={() => pick(i)}
                  className={cn('flex min-h-[52px] w-full items-center gap-3 border-b border-border/60 px-4 py-2 text-left text-base last:border-b-0 active:bg-muted disabled:opacity-50',
                    i.destructive ? 'font-medium text-destructive' : 'text-foreground')}>
                  {i.icon ? <span className="flex-none" aria-hidden>{i.icon}</span> : null}
                  <span className="flex min-w-0 flex-col">
                    <span>{i.label}</span>
                    {i.hint ? <span className="text-xs text-muted-foreground">{i.hint}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          ))}
          <button type="button" onClick={() => onOpenChange(false)} className="h-[52px] rounded-2xl bg-muted text-base font-semibold">Cancel</button>
        </div>
      </DrawerContent>
    </Drawer>
  );
};

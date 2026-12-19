import * as React from 'react';
import { MoreHorizontal, MoreVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface MenuAction {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  /** Delete, Clear data, Close for good...: always drawn last, in red, after a rule. */
  destructive?: boolean;
  disabled?: boolean;
  /** Why it is disabled, shown as the item's title. */
  reason?: string;
  shortcut?: string;
  /** Hide the item (e.g. the person lacks the duty). */
  hidden?: boolean;
}

/** Destructive items go last whatever order they were given in. */
export const orderActions = (items: MenuAction[]): { normal: MenuAction[]; danger: MenuAction[] } => {
  const shown = items.filter((i) => !i.hidden);
  return { normal: shown.filter((i) => !i.destructive), danger: shown.filter((i) => i.destructive) };
};

const Items: React.FC<{ items: MenuAction[]; heading?: string }> = ({ items, heading }) => {
  const { normal, danger } = orderActions(items);
  return (
    <>
      {heading && <DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">{heading}</DropdownMenuLabel>}
      {normal.map((a) => (
        <DropdownMenuItem key={a.key} disabled={a.disabled} title={a.disabled ? a.reason : undefined} onSelect={a.onSelect} className="gap-2">
          {a.icon && <span className="text-muted-foreground [&>svg]:h-4 [&>svg]:w-4">{a.icon}</span>}
          {a.label}
          {a.shortcut && <DropdownMenuShortcut>{a.shortcut}</DropdownMenuShortcut>}
        </DropdownMenuItem>
      ))}
      {danger.length > 0 && normal.length > 0 && <DropdownMenuSeparator />}
      {danger.map((a) => (
        <DropdownMenuItem
          key={a.key}
          disabled={a.disabled}
          title={a.disabled ? a.reason : undefined}
          onSelect={a.onSelect}
          className="gap-2 text-destructive-strong focus:bg-destructive/10 focus:text-destructive-strong"
        >
          {a.icon && <span className="[&>svg]:h-4 [&>svg]:w-4">{a.icon}</span>}
          {a.label}
        </DropdownMenuItem>
      ))}
    </>
  );
};

/**
 * The page's More menu (v3): everything past the primary and at most two
 * other buttons goes here; destructive actions last, in red.
 */
export const MoreMenu: React.FC<{ items: MenuAction[]; heading?: string; label?: string; className?: string }> = ({
  items, heading, label = 'More actions', className,
}) => {
  if (!items.some((i) => !i.hidden)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label={label} className={cn('h-9 w-9', className)}>
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <Items items={items} heading={heading} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** A table row's menu (vertical dots), same rules: no inline red delete in rows. */
export const RowMenu: React.FC<{ items: MenuAction[]; heading?: string; label?: string }> = ({ items, heading, label = 'Row actions' }) => {
  if (!items.some((i) => !i.hidden)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label} className="h-8 w-8">
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        <Items items={items} heading={heading} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

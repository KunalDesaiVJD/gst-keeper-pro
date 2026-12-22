import React, { useState } from 'react';
import { Copy, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import { EditConflicts, type EditConflict } from '@/components/live/EditConflicts';

export interface UnsavedChange { sheet: string; place: string; value: string }
export interface UnsavedChanges { why: string; items: UnsavedChange[] }

/**
 * Over the working, desktop and phone alike: figures two people changed at the
 * same time, for a choice, and what could not be saved because the working was
 * signed off meanwhile, to copy. Nothing here blocks the screen behind it.
 */
export const LiveEditNotices: React.FC<{
  conflicts: EditConflict[];
  /** Who saved the other figures; null when not known. */
  who: string | null;
  onKeep: (key: string) => void;
  onTake: (key: string) => void;
  unsaved: UnsavedChanges | null;
  onDismiss: () => void;
}> = ({ conflicts, who, onKeep, onTake, unsaved, onDismiss }) => {
  const [copied, setCopied] = useState(false);
  if (!conflicts.length && !unsaved) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText((unsaved?.items ?? []).map((u) => `${u.sheet}\t${u.place}\t${u.value}`).join('\n'));
      setCopied(true);
    } catch {
      toast.error('Could not copy. Select the text and copy it by hand.');
    }
  };
  return (
    <div className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-40 mx-auto max-w-2xl space-y-2 md:bottom-4 md:left-20 md:right-auto md:mx-0 md:w-[36rem] [&>div]:rounded-lg [&>div]:bg-card [&>div]:shadow-lg">
      {conflicts.length > 0 && (
        <div>
          <EditConflicts
            conflicts={conflicts} onKeep={onKeep} onTake={onTake}
            intro={`What ${who ?? 'they'} saved stands in the working until you choose. Everything else you typed is saved.`}
          />
        </div>
      )}
      {unsaved && (
        <div>
          <InfoBanner tone="warn" lead="Your last changes were not saved.">
            {unsaved.why} Copy them if you still need them.
            <ul className="mt-1.5 max-h-48 select-text divide-y overflow-y-auto text-xs">
              {unsaved.items.map((u, i) => (
                <li key={i} className="py-1">{u.sheet}, {u.place}: <b className="font-semibold">{u.value}</b></li>
              ))}
            </ul>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => void copy()}><Copy className="mr-1 h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}</Button>
              <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => { setCopied(false); onDismiss(); }}><X className="mr-1 h-3.5 w-3.5" />Close</Button>
            </div>
          </InfoBanner>
        </div>
      )}
    </div>
  );
};

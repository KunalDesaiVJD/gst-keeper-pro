// Values that the person typed and someone else changed meanwhile
// (src/lib/editMerge.ts): both are shown and the person chooses. Nothing is
// saved over the other person's value until they do.
import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface EditConflict {
  key: string;
  /** What it is: "ABC Ltd, Nov-26, Claim ITC". */
  title: string;
  /** Said instead of the values, e.g. for a row that someone deleted. */
  note?: string;
  fields: { label: string; mine: string; theirs: string }[];
  keepLabel?: string;
  takeLabel?: string;
}

export const EditConflicts: React.FC<{
  conflicts: readonly EditConflict[];
  onKeep: (key: string) => void;
  onTake: (key: string) => void;
  /** What stands until the choice, where it is not "your typing is kept, then save". */
  intro?: string;
}> = ({ conflicts, onKeep, onTake, intro }) => {
  if (!conflicts.length) return null;
  return (
    <div role="alert" className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <p>
          <b className="font-semibold">Someone else changed what you are editing.</b>{' '}
          {intro ?? 'Your typing is kept. Choose which value to use, then save.'}
        </p>
      </div>
      <ul className="mt-2 max-h-64 divide-y divide-warning/30 overflow-y-auto">
        {conflicts.map((c) => (
          <li key={c.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
            <div className="min-w-0 flex-1 basis-64">
              <p className="font-medium">{c.title}</p>
              {c.note ? <p className="text-xs">{c.note}</p> : null}
              {c.fields.map((f) => (
                <p key={f.label} className="break-words text-xs">
                  {f.label}: yours <b className="font-semibold">{f.mine || 'blank'}</b>, saved by them <b className="font-semibold">{f.theirs || 'blank'}</b>
                </p>
              ))}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => onTake(c.key)}>{c.takeLabel ?? 'Take theirs'}</Button>
              <Button size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => onKeep(c.key)}>{c.keepLabel ?? 'Keep mine'}</Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
};

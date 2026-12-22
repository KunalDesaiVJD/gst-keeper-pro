import React from 'react';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import type { FormClash } from '@/lib/liveForm';

/**
 * Shown while someone else saved the record this person is editing, and both
 * changed the same thing (src/lib/liveForm.ts). Nothing typed is replaced
 * until they choose. On the phone the two buttons sit below the sentence.
 */
export function ChangedElsewhere<T>({ clash, what, onLatest, onKeep, className, fieldName }: {
  clash: Pick<FormClash<T>, 'who' | 'fields'> | null;
  /** "This client", "This project". */
  what: string;
  onLatest: () => void;
  onKeep?: () => void;
  className?: string;
  /** Names a field for the sentence, where the form's keys have plain names. */
  fieldName?: (k: keyof T) => string | null;
}) {
  if (!clash) return null;
  const names = fieldName ? [...new Set(clash.fields.map(fieldName).filter((n): n is string => !!n))] : [];
  return (
    <InfoBanner tone="warn" className={className} lead={clash.who ? `Changed by ${clash.who}.` : 'Changed by someone else.'}>
      {what} was saved while you were editing it{names.length ? ` (${names.join(', ')})` : ''}. What you typed is still here and is not saved.
      <span className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" className="h-11 md:h-8" onClick={onLatest}>Load the latest</Button>
        {onKeep && <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" onClick={onKeep}>Keep what I typed</Button>}
      </span>
    </InfoBanner>
  );
}

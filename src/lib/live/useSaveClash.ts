import { useCallback, useState } from 'react';
import { ChangedMeanwhile } from './guardedSave';

/**
 * A form's save that found someone else's change (saveIfUnchanged): the form
 * stays open as typed and <ChangedElsewhere clash={c.clash} /> asks. Both
 * answers take what is saved now as what the form started from (`now` into
 * the loaded row); "Load the latest" also puts it in the form. Then Save again.
 */
export function useSaveClash() {
  const [found, setFound] = useState<ChangedMeanwhile | null>(null);
  /** In a save's catch: true when the error was such a change (shown, nothing more to do). */
  const caught = useCallback((e: unknown): boolean => {
    if (!(e instanceof ChangedMeanwhile)) return false;
    setFound(e);
    return true;
  }, []);
  const clear = useCallback(() => setFound(null), []);
  return { clash: found ? { who: found.by, fields: [] as never[] } : null, now: found?.now ?? {}, caught, clear };
}

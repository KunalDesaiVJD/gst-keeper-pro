import { useCallback, useEffect, useState } from 'react';
import { takeInText, textConflict, textDirty, type TextRow, type TextState } from './liveText';

/**
 * The editor of a versioned text (a reply draft): follows the latest version
 * until the person types; then their words stay and `conflict` says someone
 * saved another meanwhile.
 */
export function useLiveText(latest: TextRow | null) {
  const [state, setState] = useState<TextState>({ base: latest, text: latest?.text ?? '', sent: null });
  useEffect(() => { setState((s) => takeInText(s, latest)); }, [latest?.id, latest?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  const setText = useCallback((v: string | ((t: string) => string)) => setState((s) => ({ ...s, text: typeof v === 'function' ? v(s.text) : v })), []);
  return {
    text: state.text,
    setText,
    base: state.base,
    dirty: textDirty(state),
    conflict: textConflict(state, latest),
    keepMine: () => setState((s) => ({ ...s, base: latest, sent: null })),
    loadTheirs: () => setState({ base: latest, text: latest?.text ?? '', sent: null }),
    /** After a save from here: the text sent, until its version is read back. */
    markSaved: (text: string) => setState((s) => ({ ...s, base: { id: s.base?.id ?? '', text }, sent: text })),
  };
}

// How the editor of a versioned text takes in a version saved elsewhere
// (docs/LIVE_UPDATES.md): what was typed is never replaced. Pure; the hook is
// useLiveText.ts.

/** A versioned text: the version the editor started from, and the text in it. */
export interface TextRow { id: string; text: string }
export interface TextState { base: TextRow | null; text: string; /** The text just saved, until its version comes back. */ sent: string | null }

export const textDirty = (s: TextState): boolean => s.text !== (s.base?.text ?? '');
const moved = (s: TextState, latest: TextRow | null) => (latest?.id ?? null) !== (s.base?.id ?? null) || (latest?.text ?? '') !== (s.base?.text ?? '');

/** Someone saved another version or text while this editor holds words not saved. */
export const textConflict = (s: TextState, latest: TextRow | null): boolean =>
  s.sent === null && moved(s, latest) && textDirty(s) && s.text !== (latest?.text ?? '');

export function takeInText(s: TextState, latest: TextRow | null): TextState {
  if (!moved(s, latest)) return s.sent === null ? s : { ...s, sent: null };
  // The version just saved from here has come back (the database may have tidied its words).
  if (s.sent !== null) return { base: latest, text: s.text === s.sent ? latest?.text ?? '' : s.text, sent: null };
  if (!textDirty(s) || s.text === (latest?.text ?? '')) return { base: latest, text: latest?.text ?? '', sent: null };
  return s;
}

/**
 * Details a remark still leaves out: "[month]", "[ARN]", "____". The assistant writes them where the facts are missing, so
 * a ready remark is never usable as it stands (Kunal, 30 Dec 2026: "cant be used directly unless user fill up the blank
 * details"; docs/GSTR9_9C_WORKINGS.md §56). Every box refuses to save one, and a line holding one stays open.
 */
export const BLANK = /\[[^\]]*\]|_{3,}/g;

/** The blanks left in a remark, each once, as written. */
export const blanksIn = (text: string | null | undefined): string[] => [...new Set((text ?? '').match(BLANK) ?? [])];

export const hasBlanks = (text: string | null | undefined): boolean => blanksIn(text).length > 0;

/** What to fill before the remark can be used; null = nothing. */
export function blanksWhy(text: string | null | undefined): string | null {
  const b = blanksIn(text);
  if (!b.length) return null;
  return `Fill in ${b.length > 1 ? `${b.slice(0, -1).join(', ')} and ${b[b.length - 1]}` : b[0]} first. A remark with a blank is not accepted.`;
}

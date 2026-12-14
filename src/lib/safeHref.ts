// One gate for every link whose address comes from data (the database, chat,
// the AI, a portal pull): only https:, mailto:, tel:, blob: and same-origin
// paths ('/x', never '//host') are handed to an <a href> or window.open; any
// other address (javascript:, data:, vbscript:, http:, a bare word) gives
// undefined, so the link renders inert instead of running or leaving the app.

const ALLOWED_SCHEMES = new Set(['https:', 'mailto:', 'tel:', 'blob:']);

export function safeHref(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  // Browsers drop control characters and leading spaces before reading the
  // scheme ('java\tscript:'), so judge the address the way they will.
  // eslint-disable-next-line no-control-regex
  const s = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!s) return undefined;
  if (s.startsWith('/')) {
    // '//host' and '/\host' are other origins, not paths of this one.
    return s.startsWith('//') || s.startsWith('/\\') ? undefined : s;
  }
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
  if (!m) return undefined;
  return ALLOWED_SCHEMES.has(`${m[1].toLowerCase()}:`) ? s : undefined;
}

/** window.open for a data-driven address: nothing opens unless safeHref allows it. */
export function openSafe(url: unknown, target = '_blank', features = 'noopener,noreferrer'): Window | null {
  const href = safeHref(url);
  return href ? window.open(href, target, features) : null;
}

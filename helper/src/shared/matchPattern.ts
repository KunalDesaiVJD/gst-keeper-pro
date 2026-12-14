// Chrome extension match patterns ("https://*.gst.gov.in/*", "<all_urls>")
// and declarativeNetRequest urlFilter ("||host/path", "|https://", "*").

function esc(s: string): string { return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'); }

/** True when url matches one Chrome match pattern. */
export function matchPattern(pattern: string, url: string): boolean {
  if (pattern === '<all_urls>') return /^(https?|file|ftp):/i.test(url);
  const m = /^(\*|https?|file|ftp|wss?):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const scheme = u.protocol.replace(/:$/, '');
  if (m[1] === '*') { if (scheme !== 'http' && scheme !== 'https') return false; } else if (m[1] !== scheme) return false;
  const host = m[2];
  if (scheme !== 'file') {
    if (host !== '*') {
      if (host.startsWith('*.')) {
        const base = host.slice(2).toLowerCase();
        const h = u.hostname.toLowerCase();
        if (h !== base && !h.endsWith('.' + base)) return false;
      } else if (host.toLowerCase() !== u.hostname.toLowerCase()) return false;
    }
  }
  const pathRx = new RegExp('^' + m[3].split('*').map(esc).join('.*') + '$');
  return pathRx.test(u.pathname + u.search);
}

export function matchesAny(patterns: string | string[] | undefined, url: string): boolean {
  if (!patterns) return true;
  const list = Array.isArray(patterns) ? patterns : [patterns];
  return list.some((p) => matchPattern(p, url));
}

/** declarativeNetRequest urlFilter: '||' domain anchor, '|' start/end anchors, '*' wildcard, '^' separator. */
export function matchUrlFilter(filter: string | undefined, url: string): boolean {
  if (!filter) return true;
  let f = filter;
  let rx = '';
  if (f.startsWith('||')) {
    f = f.slice(2);
    rx = '^[a-z][a-z0-9+.-]*://([^/?#]*\\.)?';
  } else if (f.startsWith('|')) {
    f = f.slice(1);
    rx = '^';
  }
  let end = '';
  if (f.endsWith('|')) { f = f.slice(0, -1); end = '$'; }
  rx += f.split('').map((ch) => (ch === '*' ? '.*' : ch === '^' ? '([^a-zA-Z0-9_.%-]|$)' : esc(ch))).join('') + end;
  return new RegExp(rx, 'i').test(url);
}

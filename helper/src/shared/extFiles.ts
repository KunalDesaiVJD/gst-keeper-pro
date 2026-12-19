/* eslint-disable @typescript-eslint/no-explicit-any -- manifest and messages.json are untyped */
// An extension folder's own files read the way Chrome reads them: the
// default locale's messages (for __MSG_name__ in the manifest and
// chrome.i18n.getMessage). Used by the main process and the preloads.
import fs from 'node:fs';
import path from 'node:path';

export type Messages = Record<string, { message?: string; placeholders?: Record<string, { content?: string }> }>;

export function loadMessages(extDir: string, manifest: any): Messages {
  const locales = [manifest && manifest.default_locale, 'en', 'en_US', 'en_GB'].filter(Boolean) as string[];
  for (const loc of locales) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(extDir, '_locales', loc, 'messages.json'), 'utf8'));
      const out: Messages = {};
      for (const [k, v] of Object.entries(raw || {})) out[k.toLowerCase()] = v as any;
      return out;
    } catch { /* next locale */ }
  }
  return {};
}

/** "__MSG_appName__" → its message (Chrome resolves these in manifest strings). */
export function resolveMsg(s: unknown, messages: Messages): string {
  const str = String(s ?? '');
  return str.replace(/__MSG_([A-Za-z0-9_@]+)__/g, (_x, n) => {
    const m = messages[String(n).toLowerCase()];
    return m && typeof m.message === 'string' ? m.message : '';
  });
}

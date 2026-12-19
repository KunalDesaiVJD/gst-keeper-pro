// Which GST Keeper Helper is the newest release, read from latest.yml in the
// firm's own Supabase Storage (src/lib/helperDownload.ts), so the app can tell
// a person whose Helper is older and offer the installer, with the GitHub
// release page as the second route.
import { HELPER_DOWNLOAD_URL, HELPER_GITHUB_DOWNLOAD_URL, HELPER_STORAGE_BASE } from '@/lib/helperDownload';

export interface HelperRelease { version: string; installerUrl: string; pageUrl: string | null; releasedAt: string | null }

/** The firm's GitHub releases page, when a GitHub download address is set. */
export function helperReleasesPage(): string | null {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\//i.exec(HELPER_GITHUB_DOWNLOAD_URL || '');
  return m ? `https://github.com/${m[1]}/${m[2]}/releases` : null;
}

/** -1, 0, 1 for dotted versions (0.4.9 < 0.4.15). */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The newest published Helper, or null when it cannot be read. */
export async function fetchLatestHelper(): Promise<HelperRelease | null> {
  if (!HELPER_STORAGE_BASE) return null;
  try {
    const res = await fetch(`${HELPER_STORAGE_BASE}latest.yml?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const y = await res.text();
    const version = /^version:\s*['"]?([0-9][^'"\s]*)/m.exec(y)?.[1];
    if (!version) return null;
    const page = helperReleasesPage();
    return {
      version,
      installerUrl: HELPER_DOWNLOAD_URL,
      pageUrl: page ? `${page}/tag/helper-v${version}` : null,
      releasedAt: /^releaseDate:\s*['"]?([^'"\n]+)/m.exec(y)?.[1] ?? null,
    };
  } catch { return null; }
}

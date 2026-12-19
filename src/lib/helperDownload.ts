// GST Keeper Helper: the Windows app with the GST Keeper extension built in
// (helper/ in the repository). Its installer is served from this firm's own
// Supabase Storage (public bucket helper-releases, filled by
// .github/workflows/helper-release.yml on every release; migration
// 20261219230000), because office networks often drop GitHub. The GitHub
// address set per firm at build time (VITE_HELPER_DOWNLOAD_URL, e.g. the
// repository's releases/latest/download/GSTKeeperHelper-Setup.exe) is the
// second route. With neither, the app offers no download. Read helper/README.md.
const SUPABASE_URL = String(import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');

/** Base address of the firm's Helper releases in Supabase Storage, or '' when unknown. */
export const HELPER_STORAGE_BASE: string = SUPABASE_URL ? `${SUPABASE_URL}/storage/v1/object/public/helper-releases/` : '';

/** The GitHub route, kept as the second way to download. */
export const HELPER_GITHUB_DOWNLOAD_URL: string = String(import.meta.env.VITE_HELPER_DOWNLOAD_URL || '').trim();

/** The installer to offer: the firm's own storage first, else GitHub. */
export const HELPER_DOWNLOAD_URL: string = HELPER_STORAGE_BASE
  ? `${HELPER_STORAGE_BASE}GSTKeeperHelper-Setup.exe`
  : HELPER_GITHUB_DOWNLOAD_URL;

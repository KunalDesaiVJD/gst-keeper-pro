// GST Keeper Helper (beta): the Windows app with the GST Keeper extension built
// in (helper/ in the repository). Its installer's address is set per firm at
// build time (VITE_HELPER_DOWNLOAD_URL, e.g. the repository's
// releases/latest/download/GSTKeeperHelper-Setup.exe); with none set, the app
// offers no download. Read helper/README.md.
export const HELPER_DOWNLOAD_URL: string = String(import.meta.env.VITE_HELPER_DOWNLOAD_URL || '').trim();

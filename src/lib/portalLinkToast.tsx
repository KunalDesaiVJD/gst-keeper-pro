// One message for "nothing links this page to the GST portal": GST Keeper
// Helper (Windows, the extension built in) or the browser extension, either
// one. Used wherever a page used to say "Install / enable the extension".
import { toast } from 'sonner';
import { HELPER_DOWNLOAD_URL } from '@/lib/helperDownload';

/** Short form, for a button's tooltip. */
export const NO_PORTAL_LINK_SHORT = 'Open GST Keeper Helper, or install / enable the GST Keeper browser extension';

export function PortalLinkHelp() {
  return (
    <span className="block space-y-1">
      {HELPER_DOWNLOAD_URL ? (
        <span className="block">
          <a className="underline font-medium" href={HELPER_DOWNLOAD_URL}>Install GST Keeper Helper</a> for Windows (the extension built in, updated by itself), or check that it is running (its icon in the tray).
        </span>
      ) : (
        <span className="block">If GST Keeper Helper is installed, check that it is running (its icon in the tray).</span>
      )}
      <span className="block">Or install the extension in Chrome: chrome://extensions, Developer mode, Load unpacked, the extension folder. Then reload this page.</span>
    </span>
  );
}

/** `what` finishes "GST Keeper Helper or the browser extension is needed to …". */
export function noPortalLinkToast(what = 'reach the GST portal from here', extra?: string) {
  toast.error(`GST Keeper Helper or the GST Keeper browser extension is needed to ${what}.${extra ? ' ' + extra : ''}`, {
    id: 'gstk-no-portal-link',
    description: <PortalLinkHelp />,
    duration: 15_000,
    ...(HELPER_DOWNLOAD_URL ? { action: { label: 'Install Helper', onClick: () => window.open(HELPER_DOWNLOAD_URL, '_blank', 'noopener') } } : {}),
  });
}

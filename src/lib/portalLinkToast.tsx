// One message for "nothing links this page to the GST portal": GST Keeper
// Helper (Windows, the extension built in) or the browser extension, either
// one. Used wherever a page used to say "Install / enable the extension".
import { toast } from 'sonner';
import { HELPER_DOWNLOAD_URL } from '@/lib/helperDownload';
import { portalAllowed } from '@/lib/device';
import { deskOnlyKindFor, deskOnlyText, deskOnlyToast } from '@/lib/phone/deskOnly';

/** Short form, for a button's tooltip. */
// On a phone no Helper is ever asked for: portal work is desktop only there.
export const NO_PORTAL_LINK_SHORT = portalAllowed()
  ? 'GST Keeper Helper is needed — install it or check that it is running'
  : deskOnlyText('portal');

export function PortalLinkHelp() {
  if (!portalAllowed()) return <span className="block">{deskOnlyText('portal')}</span>;
  return (
    <span className="block space-y-1">
      {HELPER_DOWNLOAD_URL ? (
        <span className="block">
          <a className="underline font-medium" href={HELPER_DOWNLOAD_URL}>Install GST Keeper Helper</a> for Windows (the extension built in, updated by itself), or check that it is running (its icon in the tray).
        </span>
      ) : (
        <span className="block">If GST Keeper Helper is installed, check that it is running (its icon in the tray).</span>
      )}
    </span>
  );
}

/** `what` finishes "GST Keeper Helper is needed to …". */
export function noPortalLinkToast(what = 'reach the GST portal from here', extra?: string) {
  if (!portalAllowed()) { deskOnlyToast(deskOnlyKindFor(what)); return; }
  toast.error(`GST Keeper Helper is needed to ${what}.${extra ? ' ' + extra : ''}`, {
    id: 'gstk-no-portal-link',
    description: <PortalLinkHelp />,
    duration: 15_000,
    ...(HELPER_DOWNLOAD_URL ? { action: { label: 'Install Helper', onClick: () => window.open(HELPER_DOWNLOAD_URL, '_blank', 'noopener') } } : {}),
  });
}

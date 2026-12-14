// Which link to the GST portal this page has: GST Keeper Helper (the Windows
// app with the extension built in, src/lib/helperBridge.ts), the browser
// extension, or none yet. Updates as soon as either answers.
import { useEffect, useSyncExternalStore } from 'react';
import { portalLink, subscribePortalLink, type PortalLink } from '@/lib/helperBridge';

export function usePortalLink(): PortalLink {
  const link = useSyncExternalStore(subscribePortalLink, portalLink, portalLink);
  useEffect(() => {
    // Ask once more, so a page opened before the answer still hears it.
    const ask = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    const t = setTimeout(ask, 2500);
    return () => clearTimeout(t);
  }, []);
  return link;
}

import { useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { browserLabel } from '@/lib/authSession';
import { pairExtensionDevice } from '@/lib/portalSecrets';
import { compareVersions } from '@/lib/extensionVersion';
import { toast } from 'sonner';

// The first extension that reads the portal passwords from their private table.
const PASSWORD_READER_VERSION = '0.21.0';
const WARNED_KEY = 'gstk_ext_password_warned';

/**
 * Pairs the GST Keeper extension in this Chrome (6 Dec 2026, extension
 * 0.21.0, migration 20261206120000): the extension reads clients' portal
 * passwords only with a device key, which a signed-in staff member's app
 * gives it here. Nothing is shown; an extension that says it is paired or a
 * refused pairing leaves everything as it is. An extension older than 0.21.0
 * gets a warning once a tab: it cannot read the passwords at all.
 */
const ExtensionPairing: React.FC = () => {
  const { user } = useAuth();
  const done = useRef(false);

  useEffect(() => {
    if (!user || user.role === 'client' || !user.sessionToken) return;
    let live = true;
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== window || e.origin !== window.location.origin) return;
      const d = e.data as { __gstkExtensionReady?: boolean; paired?: boolean; version?: string } | null;
      if (!d || !d.__gstkExtensionReady) return;
      // 7 Dec 2026: an extension older than 0.21.0 still reads the old column,
      // now empty, and says "No saved GST portal password" on every login.
      // Said once a tab, while the passwords themselves are safe.
      if (typeof d.version === 'string' && compareVersions(d.version, PASSWORD_READER_VERSION) < 0) {
        try {
          if (sessionStorage.getItem(WARNED_KEY)) return;
          sessionStorage.setItem(WARNED_KEY, '1');
        } catch { /* storage blocked: warn anyway */ }
        toast.warning(`The GST Keeper extension in this Chrome is v${d.version}, which cannot read clients' saved GST portal passwords. `
          + 'Load the latest extension (chrome://extensions → Load unpacked, or Reload from the updated folder), then reload this page.', { duration: 30000 });
        return;
      }
      if (d.paired !== false || done.current) return;
      done.current = true;
      const label = `${browserLabel(navigator.userAgent) || 'Chrome'} · paired by ${user.firstName}`;
      const key = await pairExtensionDevice(label);
      if (!live || !key) { done.current = false; return; }
      window.postMessage({ __gstkPairDevice: { key } }, window.location.origin);
    };
    window.addEventListener('message', onMessage);
    window.postMessage({ __gstkAppReady: true }, window.location.origin);
    return () => { live = false; window.removeEventListener('message', onMessage); };
  }, [user]);

  return null;
};

export default ExtensionPairing;

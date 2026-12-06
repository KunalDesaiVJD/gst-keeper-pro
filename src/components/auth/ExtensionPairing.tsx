import { useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { browserLabel } from '@/lib/authSession';
import { pairExtensionDevice } from '@/lib/portalSecrets';

/**
 * Pairs the GST Keeper extension in this Chrome (6 Dec 2026, extension
 * 0.21.0, migration 20261206120000): the extension reads clients' portal
 * passwords only with a device key, which a signed-in staff member's app
 * gives it here. Nothing is shown; an extension that says it is paired, an
 * older one, or a refused pairing leaves everything as it is.
 */
const ExtensionPairing: React.FC = () => {
  const { user } = useAuth();
  const done = useRef(false);

  useEffect(() => {
    if (!user || user.role === 'client' || !user.sessionToken) return;
    let live = true;
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== window || e.origin !== window.location.origin) return;
      const d = e.data as { __gstkExtensionReady?: boolean; paired?: boolean } | null;
      if (!d || !d.__gstkExtensionReady || d.paired !== false || done.current) return;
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

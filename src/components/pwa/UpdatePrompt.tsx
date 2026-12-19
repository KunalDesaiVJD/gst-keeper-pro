// "New version ready · Reload" (PWA, 19 Dec 2026): the service worker found a
// newer build. Nothing reloads until the person taps Reload, so no typed work
// is lost; a page file that will not load still reloads by itself
// (chunkReload.ts, through reloadToNewBuild).
import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { toast } from 'sonner';

const CHECK_EVERY_MS = 30 * 60_000;

export function UpdatePrompt() {
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      // An installed app can stay open for days: look for a newer build now and then.
      window.setInterval(() => { if (navigator.onLine) void reg.update().catch(() => undefined); }, CHECK_EVERY_MS);
    },
  });

  useEffect(() => {
    if (!needRefresh) return;
    toast('New version ready', {
      id: 'gstk-new-version',
      description: 'Reload to use it. Save your work first.',
      duration: Infinity,
      action: { label: 'Reload', onClick: () => void updateServiceWorker(true) },
    });
  }, [needRefresh, updateServiceWorker]);

  return null;
}

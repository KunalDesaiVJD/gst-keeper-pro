// The sidebar's small sign of what links this browser to the GST portal:
// GST Keeper Helper, the browser extension, or neither (with how to get one).
import { useEffect } from 'react';
import { MonitorDown, PlugZap, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePortalLink } from '@/hooks/usePortalLink';
import { HELPER_DOWNLOAD_URL } from '@/lib/helperDownload';
import { helperSeen, portalLink } from '@/lib/helperBridge';
import { PortalLinkHelp } from '@/lib/portalLinkToast';

const AUTO_DOWNLOAD_KEY = 'gstk_helper_installer_requested';

export function PortalLinkBadge() {
  const link = usePortalLink();
  useEffect(() => {
    if (link.kind !== 'none' || !HELPER_DOWNLOAD_URL || !/Windows/i.test(navigator.userAgent)) return;
    // Trigger discovery even on pages without a portal action. Give the Helper
    // and Chrome extension time to answer before treating this as a fresh PC.
    window.postMessage({ __gstkAppReady: true }, window.location.origin);
    const timer = window.setTimeout(() => {
      if (portalLink().kind !== 'none') return;
      try {
        if (helperSeen() || localStorage.getItem(AUTO_DOWNLOAD_KEY) === '1') return;
        localStorage.setItem(AUTO_DOWNLOAD_KEY, '1');
      } catch { return; } // Private browsing/storage disabled: use the manual link.
      const a = document.createElement('a');
      a.href = HELPER_DOWNLOAD_URL;
      a.download = 'GSTKeeperHelper-Setup.exe';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast.info('GST Keeper Helper installer requested', {
        description: 'Open your browser Downloads and run GSTKeeperHelper-Setup.exe. If the download was blocked, use Install Helper here.',
        duration: 15_000,
      });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [link.kind]);

  const v = link.version ? ` ${link.version}` : '';
  const hv = link.helperVersion ? ` v${link.helperVersion}` : '';
  const label = link.kind === 'helper' ? `Helper${hv} connected (extension${v} built in)`
    : link.kind === 'extension' ? `Extension${v} connected`
    : 'No GST Keeper Helper or extension found';
  const Icon = link.kind === 'none' ? Unplug : PlugZap;
  const tone = link.kind === 'none' ? 'text-amber-500' : 'text-emerald-500';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="p-2 rounded-lg hover:bg-sidebar-accent transition-colors"
          title={label}
          aria-label={label}
        >
          <Icon className={`h-4 w-4 ${tone}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-80 space-y-2 text-xs">
        <div className="text-sm font-semibold">{label}</div>
        {link.kind === 'helper' && <p>The GST Keeper Helper on this PC opens the portal and runs pulls, as the extension does in Chrome.</p>}
        {link.kind === 'extension' && <p>The GST Keeper extension in this browser opens the portal and runs pulls.</p>}
        {link.kind === 'none' && (
          <>
            <p>Logging in to the portal and pulling from it need one of the two on this PC.</p>
            <PortalLinkHelp />
          </>
        )}
        {link.kind !== 'helper' && HELPER_DOWNLOAD_URL && (
          <a
            href={HELPER_DOWNLOAD_URL}
            className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium hover:bg-muted"
          >
            <MonitorDown className="h-3.5 w-3.5" /> {link.kind === 'extension' ? 'Download Helper' : 'Install Helper'}
          </a>
        )}
      </PopoverContent>
    </Popover>
  );
}

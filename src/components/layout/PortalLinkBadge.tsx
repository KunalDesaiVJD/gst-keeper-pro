// The sidebar's small sign of what links this browser to the GST portal:
// GST Keeper Helper, the browser extension, or neither (with how to get one).
import { useEffect } from 'react';
import { ExternalLink, Monitor, MonitorDown, PlugZap, ShieldAlert, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePortalLink } from '@/hooks/usePortalLink';
import { useHelperUpdate } from '@/hooks/useHelperUpdate';
import { HELPER_DOWNLOAD_URL } from '@/lib/helperDownload';
import { helperSeen, isHelperRequired, portalAllowed, portalLink } from '@/lib/helperBridge';
import { deskOnlyText } from '@/lib/phone/deskOnly';
import { PortalLinkHelp } from '@/lib/portalLinkToast';

const AUTO_DOWNLOAD_KEY = 'gstk_helper_installer_requested';

/** On a phone: no Helper to find, only the desktop-only note (PWA, 19 Dec 2026). */
export function PortalLinkBadge() {
  if (!portalAllowed()) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className="p-2 rounded-lg hover:bg-sidebar-accent transition-colors" title={deskOnlyText('portal')} aria-label={deskOnlyText('portal')}>
            <Monitor className="h-4 w-4 text-sidebar-foreground/70" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" side="top" className="w-72 text-xs">{deskOnlyText('portal')}</PopoverContent>
      </Popover>
    );
  }
  return <DesktopPortalLinkBadge />;
}

function DesktopPortalLinkBadge() {
  const link = usePortalLink();
  const helperMandatory = isHelperRequired();
  const needsHelper = helperMandatory && link.kind !== 'helper';
  const upd = useHelperUpdate();
  const update = link.kind === 'helper' ? upd?.latest ?? null : null;
  useEffect(() => {
    if (link.kind === 'helper' || !HELPER_DOWNLOAD_URL || !/Windows/i.test(navigator.userAgent)) return;
    window.postMessage({ __gstkAppReady: true }, window.location.origin);
    const timer = window.setTimeout(() => {
      if (portalLink().kind === 'helper') return;
      try {
        if (helperSeen() || localStorage.getItem(AUTO_DOWNLOAD_KEY) === '1') return;
        localStorage.setItem(AUTO_DOWNLOAD_KEY, '1');
      } catch { return; }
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

  const hv = link.helperVersion ? ` v${link.helperVersion}` : '';
  const label = link.kind === 'helper' ? (update ? `Helper${hv} connected — v${update.version} available` : `Helper${hv} connected`)
    : link.kind === 'extension' ? 'Helper required — extension alone cannot sync'
    : 'GST Keeper Helper not found — install it';
  const Icon = link.kind === 'helper' ? PlugZap : needsHelper ? ShieldAlert : Unplug;
  const tone = link.kind === 'helper' && !update ? 'text-emerald-500' : 'text-amber-500';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="p-2 rounded-lg hover:bg-sidebar-accent transition-colors"
          title={label}
          aria-label={label}
        >
          <span className="relative inline-flex">
            <Icon className={`h-4 w-4 ${tone}`} />
            {update && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-red-500" />}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-80 space-y-2 text-xs">
        <div className="text-sm font-semibold">{label}</div>
        {link.kind === 'helper' && <p>The GST Keeper Helper on this PC opens the portal and runs pulls.</p>}
        {update && (
          <div className="space-y-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-800">
            <p className="font-semibold">Version {update.version} is available</p>
            <p>Use Update now in the update window, or download the installer and run it. Settings and pairing stay.</p>
            <div className="flex flex-wrap gap-1.5">
              <a href={update.installerUrl} className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2 py-1 font-semibold hover:bg-amber-100">
                <MonitorDown className="h-3.5 w-3.5" /> Download v{update.version}
              </a>
              {update.pageUrl && (
                <a href={update.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2 py-1 font-semibold hover:bg-amber-100">
                  <ExternalLink className="h-3.5 w-3.5" /> GitHub release page
                </a>
              )}
            </div>
          </div>
        )}
        {link.kind === 'extension' && (
          <p className="text-amber-600">The browser extension is connected but portal operations (sync, pull, login) require the GST Keeper Helper. Download and install it to continue.</p>
        )}
        {link.kind === 'none' && (
          <>
            <p>Logging in to the portal and pulling data need the GST Keeper Helper on this PC.</p>
            <PortalLinkHelp />
          </>
        )}
        {link.kind !== 'helper' && HELPER_DOWNLOAD_URL && (
          <a
            href={HELPER_DOWNLOAD_URL}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 font-semibold text-amber-700 hover:bg-amber-100"
          >
            <MonitorDown className="h-3.5 w-3.5" /> Install Helper
          </a>
        )}
      </PopoverContent>
    </Popover>
  );
}

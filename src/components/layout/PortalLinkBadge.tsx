// The sidebar's small sign of what links this browser to the GST portal:
// GST Keeper Helper, the browser extension, or neither (with how to get one).
import { MonitorDown, PlugZap, Unplug } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePortalLink } from '@/hooks/usePortalLink';
import { HELPER_DOWNLOAD_URL } from '@/lib/helperDownload';
import { PortalLinkHelp } from '@/lib/portalLinkToast';

export function PortalLinkBadge() {
  const link = usePortalLink();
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
            {HELPER_DOWNLOAD_URL && (
              <a
                href={HELPER_DOWNLOAD_URL}
                className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium hover:bg-muted"
              >
                <MonitorDown className="h-3.5 w-3.5" /> Install Helper
              </a>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

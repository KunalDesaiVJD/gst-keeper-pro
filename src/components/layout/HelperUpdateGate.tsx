// The GST Keeper Helper update prompt (Kunal, 19 Dec 2026): as soon as a newer
// Helper is released than the one on this PC, a window says so with Update now
// (the Helper downloads from the firm's own storage and restarts, Helper 0.4.16
// on), the installer, and the GitHub release page as the second route. It may
// be skipped twice on this PC; after that it cannot be closed and work stops
// until the Helper is updated. The count starts again once the PC is current.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Download, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useHelperUpdate } from '@/hooks/useHelperUpdate';
import {
  helperUpdateStatus, portalLink, requestHelperUpdate, subscribeHelperUpdateStatus, subscribePortalLink,
} from '@/lib/helperBridge';
import { compareVersions } from '@/lib/helperLatest';
import { portalAllowed } from '@/lib/device';

export const HELPER_MAX_SKIPS = 2;
const SKIPS_KEY = 'gstk_helper_update_skips';
const REASK_MS = 20 * 60_000;

function readSkips(): number {
  try { return Math.max(0, parseInt(localStorage.getItem(SKIPS_KEY) || '0', 10) || 0); } catch { return 0; }
}
function writeSkips(n: number) {
  try { if (n > 0) localStorage.setItem(SKIPS_KEY, String(n)); else localStorage.removeItem(SKIPS_KEY); } catch { /* ignore */ }
}

/** Never on a phone: the Helper is a desktop app, and portal work is desktop only there. */
export function HelperUpdateGate() {
  return portalAllowed() ? <HelperUpdateGateDesktop /> : null;
}

function HelperUpdateGateDesktop() {
  const update = useHelperUpdate();
  const link = useSyncExternalStore(subscribePortalLink, portalLink, portalLink);
  const status = useSyncExternalStore(subscribeHelperUpdateStatus, helperUpdateStatus, helperUpdateStatus);
  const [skips, setSkips] = useState(readSkips);
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [asked, setAsked] = useState(false);
  const [, tick] = useState(0);

  // Current again: the count starts over.
  useEffect(() => {
    if (!update && link.kind === 'helper' && skips > 0) { writeSkips(0); setSkips(0); }
    if (!update) setAsked(false);
  }, [update, link.kind, skips]);

  // Bring the window back when a skip's pause runs out.
  useEffect(() => {
    if (!snoozedUntil) return;
    const t = window.setTimeout(() => tick((x) => x + 1), Math.max(0, snoozedUntil - Date.now()) + 500);
    return () => window.clearTimeout(t);
  }, [snoozedUntil]);

  if (!update) return null;
  const blocked = skips >= HELPER_MAX_SKIPS;
  const open = blocked || Date.now() >= snoozedUntil;
  if (!open) return null;

  const { latest, current } = update;
  const connected = link.kind === 'helper';
  const canAutoUpdate = connected && compareVersions(current, '0.4.16') >= 0;
  const left = HELPER_MAX_SKIPS - skips;
  const busy = asked && status && (status.state === 'checking' || status.state === 'downloading' || status.state === 'ready');
  const failed = asked && status?.state === 'failed';

  const skip = () => {
    const n = skips + 1;
    writeSkips(n);
    setSkips(n);
    setSnoozedUntil(Date.now() + REASK_MS);
  };
  const updateNow = () => { if (requestHelperUpdate()) setAsked(true); };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !blocked) skip(); }}>
      <DialogContent
        className={blocked ? 'max-w-lg [&>button]:hidden' : 'max-w-lg'}
        onEscapeKeyDown={(e) => { if (blocked) e.preventDefault(); }}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {blocked ? <AlertTriangle className="h-5 w-5 text-red-600" /> : <RefreshCw className="h-5 w-5 text-primary" />}
            {blocked ? 'Update the GST Keeper Helper to continue' : `GST Keeper Helper ${latest.version} is available`}
          </DialogTitle>
          <DialogDescription>
            This PC has Helper {current}. {blocked
              ? `The update was skipped ${HELPER_MAX_SKIPS} times, so work is stopped until the Helper is updated.`
              : `You can skip it ${left} more ${left === 1 ? 'time' : 'times'}; after that work stops until it is updated.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          {canAutoUpdate && (
            <div className="rounded-md border bg-muted/40 p-3">
              <p className="font-medium">Update now</p>
              <p className="text-xs text-muted-foreground">The Helper downloads the update and restarts by itself. Any portal window it has open closes.</p>
              {busy && (
                <div className="mt-2 space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {status!.state === 'checking' ? 'Checking…' : status!.state === 'ready' ? 'Downloaded. Restarting the Helper…' : `Downloading${typeof status!.percent === 'number' ? ` ${status!.percent}%` : '…'}`}
                  </div>
                  {status!.state === 'downloading' && typeof status!.percent === 'number' && <Progress value={status!.percent} className="h-1.5" />}
                </div>
              )}
              {failed && <p className="mt-2 text-xs text-red-600">The Helper could not download it ({status!.reason}). Use the installer below.</p>}
              <Button className="mt-2" size="sm" onClick={updateNow} disabled={!!busy}>
                <RefreshCw className="mr-1.5 h-4 w-4" /> Update now
              </Button>
            </div>
          )}

          <div className="rounded-md border p-3">
            <p className="font-medium">{canAutoUpdate ? 'Or install it yourself' : 'Install the update'}</p>
            <p className="text-xs text-muted-foreground">
              Download the installer, run it, and the Helper restarts as {latest.version}. Settings and pairing stay as they are.
              {!canAutoUpdate && connected && ' (Helper versions after 0.4.15 can also update themselves from this window.)'}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button asChild size="sm" variant={canAutoUpdate ? 'outline' : 'default'}>
                <a href={latest.installerUrl}><Download className="mr-1.5 h-4 w-4" /> Download installer</a>
              </Button>
              {latest.pageUrl && (
                <Button asChild size="sm" variant="ghost">
                  <a href={latest.pageUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-1.5 h-4 w-4" /> GitHub release page</a>
                </Button>
              )}
            </div>
          </div>

          {!blocked && (
            <div className="flex justify-end">
              <Button size="sm" variant="ghost" onClick={skip}>
                Skip for now ({left} {left === 1 ? 'skip' : 'skips'} left)
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

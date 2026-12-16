import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudDownload, Loader2, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { compareVersions, fmtWhen, timeOf } from '@/lib/gstr9/portalImport';
import { gstr9Fp } from '@/lib/gstr9/portalParser';
import { loadFiledGstr9 } from '@/lib/gstr9/store';
import { filedG9PullFailed } from '@/lib/gstr9/filedG9Ties';
import { ANNUAL_PULL_NOT_LOCKED } from '@/lib/gstr9/filedStatus';
import { useWorkspace } from '../WorkspaceContext';
import { useExtensionBridge } from '../portal/useExtensionBridge';
import { noPortalLinkToast } from '@/lib/portalLinkToast';

/** The first extension that reads the filed GSTR-9's Tables 4, 5, 9, 10 and 14 for GSTR-9C. */
export const FILED_G9_MIN_VERSION = '0.21.2';
const POLL_MS = 10_000;
const POLL_MAX = 36;

/**
 * One line above the GSTR-9C tables: 5Q, 7F, 9Q, 12E and 14S come from the filed GSTR-9 on the
 * portal and cannot be typed (the 9C utility's help; the portal checks them). Shows when it was
 * pulled, or offers the Pull while it is not (until then the cells show the working's GSTR-9 and
 * the JSON is refused).
 */
export const FiledG9Strip: React.FC = () => {
  const { client, financialYear, workings, filedG9Loaded, reloadFiledG9, locked } = useWorkspace();
  const T = workings.gstr9c.g9Tie;
  const bridge = useExtensionBridge(client.id);
  const [polling, setPolling] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setPolling(false);
  };

  const pull = () => {
    if (!locked) {
      toast.error(ANNUAL_PULL_NOT_LOCKED);
      return;
    }
    if (!bridge.ready) {
      noPortalLinkToast('pull from the portal');
      return;
    }
    if (!bridge.version || compareVersions(bridge.version, FILED_G9_MIN_VERSION) < 0) {
      toast.error(`Extension ${bridge.version ? `v${bridge.version}` : '(an old version)'} does not read the filed GSTR-9's Tables 4, 5, 9, 10 and 14. Load v${FILED_G9_MIN_VERSION} or later (chrome://extensions → Reload), then Pull again.`);
      return;
    }
    const fp = gstr9Fp(financialYear);
    const period = `${fp.slice(0, 2)}/${fp.slice(2)}`;
    const clickedAt = Date.now();
    bridge.start({ mode: 'gstr9_pull', period_month: period, period_months: [period] }, (ok, err) => {
      if (ok) toast.success('A GST portal tab is opening: type the CAPTCHA there. 5Q, 7F, 9Q, 12E and 14S fill in here when the pull finishes.');
      else { stop(); toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`); }
    });
    if (timer.current) clearInterval(timer.current);
    setPolling(true);
    let tries = 0;
    timer.current = setInterval(async () => {
      tries += 1;
      let row = null;
      try { row = await loadFiledGstr9(client.id, financialYear); } catch { row = null; }
      const at = row ? Math.max(timeOf(row.updated_at), timeOf(row.pulled_at)) : 0;
      if (row && at >= clickedAt) {
        stop();
        if (filedG9PullFailed(row)) { toast.error(`The filed GSTR-9 was not read: ${row.status}`); return; }
        const ties = await reloadFiledG9();
        if (ties && ties.turnover !== null && ties.taxable !== null && ties.paid && ties.itc) toast.success('Filed GSTR-9 received: 5Q, 7F, 9Q, 12E and 14S now come from it.');
        else toast.warning(`The filed GSTR-9 came back without ${ties?.unread.join(', ') || 'its tables'}. Pull again; if it still does not read them, tell us the return's FY.`, { duration: 15000 });
        return;
      }
      if (tries >= POLL_MAX) {
        stop();
        toast.warning('No filed GSTR-9 has arrived after 6 minutes. Check the portal tab, then Pull again.');
      }
    }, POLL_MS);
  };

  if (!filedG9Loaded) return null;

  if (T.legacy) {
    return (
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
        <Lock className="h-3.5 w-3.5 shrink-0" />
        Locked before 10 Dec 2026: 5Q and 9Q keep the figures typed from the filed GSTR-9. Unlock to read 5Q, 7F, 9Q, 12E and 14S from the pulled return.
      </div>
    );
  }

  const pulled = T.pull;
  const complete = !T.missing;
  const button = (
    <Button type="button" size="sm" variant={complete ? 'outline' : 'default'} className="h-7 shrink-0 px-2.5 text-xs" onClick={pull} disabled={polling || !locked}
      title={locked ? undefined : ANNUAL_PULL_NOT_LOCKED}>
      {polling ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="mr-1 h-3.5 w-3.5" />}
      {polling ? 'Waiting for the portal…' : complete ? 'Pull again' : 'Pull filed GSTR-9'}
    </Button>
  );
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-2.5 py-1.5 text-xs',
        complete ? 'border-success/30 bg-success/5' : 'border-warning/40 bg-warning/10',
      )}
    >
      {complete && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-strong" />}
      <span className="min-w-0 flex-1">
        <span className="font-semibold">5Q, 7F, 9Q, 12E and 14S come from the filed GSTR-9 on the portal</span>
        <span className="text-muted-foreground"> and cannot be typed. </span>
        {complete && pulled
          ? <span className="text-muted-foreground">Pulled {fmtWhen(pulled.pulledAt)}{pulled.arn ? ` · ARN ${pulled.arn}` : ''}.</span>
          : pulled
            ? <span>Pulled {fmtWhen(pulled.pulledAt)}, but {pulled.unread.join(', ') || 'some tables'} did not come back: the cells marked “Not pulled” show the working’s GSTR-9.</span>
            : !locked
              ? <span>Until the working is <span className="font-semibold">Reviewed &amp; locked</span> the cells show the working’s GSTR-9 as <span className="font-semibold">provisional</span>, and the filed GSTR-9 cannot be pulled. Lock the working, file the GSTR-9, then pull it; only the portal JSON waits for the pull.</span>
              : <span>The cells show the working’s GSTR-9 as <span className="font-semibold">provisional</span>. Once the GSTR-9 is filed, pull it; only the portal JSON waits for the pull.</span>}
      </span>
      {button}
    </div>
  );
};

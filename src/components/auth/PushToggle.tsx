import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { disablePush, enablePush, pushState, sendTestPush, type PushState } from '@/lib/pushNotifications';

const NOTE: Record<PushState, string | null> = {
  unsupported: 'This browser cannot show notifications from GST Keeper.',
  'needs-install': 'On iPhone, notifications work only in the app on your Home Screen: tap Share, then Add to Home Screen, open GST Keeper from there and turn this on (iOS 16.4 or later).',
  'old-ios': 'Notifications need iOS 16.4 or later. Update the iPhone, then add GST Keeper to the Home Screen.',
  'not-configured': 'Phone notifications are not set up for the firm yet. Ask the Firm Admin.',
  'no-worker': 'Notifications start working once the app has loaded fully. Reload the app and try again.',
  denied: 'Notifications are blocked for GST Keeper. Allow them in the phone\'s settings for this app (or the browser\'s site settings), then come back.',
  off: null,
  on: null,
};

/**
 * Phone notifications on this device (Web Push, the phone app Phase 6):
 * notices assigned to me due within 2 days or overdue, approvals waiting on
 * me, annual return workings returned to me; each item once a day. Says why
 * when the device cannot (iPhone outside the Home Screen app, blocked, the
 * firm has not set notifications up).
 */
export const PushToggle: React.FC<{ className?: string }> = ({ className }) => {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setState(await pushState()); } catch (e) {
      setState('off');
      setError(e instanceof Error ? e.message : 'Notifications could not be checked.');
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const toggle = async (on: boolean) => {
    setBusy(true); setError(null);
    try {
      const next = on ? await enablePush() : await disablePush();
      setState(next);
      if (on && next === 'on') toast.success('Notifications are on for this device');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sendTestPush();
      toast.success(r.sent ? 'A test notification is on its way' : 'No device took the test notification');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The test could not be sent.');
    } finally {
      setBusy(false);
    }
  };

  const usable = state === 'on' || state === 'off';
  const note = state ? NOTE[state] : null;

  return (
    <div className={className}>
      <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
        <div className="flex min-h-[60px] items-center gap-3 px-4 py-3">
          <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-primary/10 text-primary">
            {state === 'on' ? <Bell className="h-[18px] w-[18px]" /> : <BellOff className="h-[18px] w-[18px]" />}
          </span>
          <span className="flex min-w-0 flex-1 flex-col leading-[18px]">
            <span className="text-[15px] font-semibold">Notifications on this device</span>
            <span className="text-[13px] text-muted-foreground">
              {state === null ? 'Checking…' : state === 'on' ? 'On' : usable ? 'Off' : 'Not available here'}
            </span>
          </span>
          {state === null || busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
          <Switch checked={state === 'on'} disabled={!usable || busy} onCheckedChange={(v) => void toggle(v)}
            aria-label="Notifications on this device" />
        </div>
        <div className="border-t border-border/60 px-4 py-3 text-[13px] text-muted-foreground">
          Notices assigned to you due within 2 days or overdue, approvals waiting for you, and annual returns sent back to you. Each item once a day; a notification names the client and the form, never figures.
        </div>
        {state === 'on' ? (
          <button type="button" onClick={() => void test()} disabled={busy}
            className="flex min-h-[48px] w-full items-center border-t border-border/60 px-4 text-[15px] font-medium text-primary active:bg-muted">
            Send a test notification
          </button>
        ) : null}
      </div>
      {note ? <p className="mt-2 px-1 text-[13px] text-muted-foreground">{note}</p> : null}
      {error ? <p className="mt-2 px-1 text-[13px] text-destructive" role="alert">{error}</p> : null}
    </div>
  );
};

export default PushToggle;

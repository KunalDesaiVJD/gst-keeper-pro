// Home's one line on portal sync: only a problem (clients not synced, the last
// run failed), nothing on a normal day. The command centre's other cards gave
// way to Home's attention tiles and My work (the UX audit of 25 October 2026).
// v3 (19 Dec 2026): each problem is a one-line banner with its fix on the right.
import React from 'react';
import { Link } from 'react-router-dom';
import { InfoBanner } from '@/components/page';
import { reasonLabel } from '@/lib/autopilot';
import type { CommandCentre } from '@/lib/noticeCommandCentre';
import { fmtAgo, plural } from '@/lib/noticeFormat';

const SHORT_REASON: Record<string, string> = {
  agent_offline: 'Chrome offline', login_failed: 'login failed', captcha_failed: 'CAPTCHA', captcha_timeout: 'CAPTCHA not typed',
  not_reached: 'not reached', portal_error: 'portal error', stalled: 'stalled', session_mismatch: 'wrong GSTIN',
};

/** Under the home page's title: one short banner, only when clients are not synced or the last run failed. */
export const AutopilotLine: React.FC<{ cc: CommandCentre; onOpenTypes?: () => void }> = ({ cc }) => {
  const run = cc.health.last_run;
  const reasons = Object.entries(cc.health.failing).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const total = reasons.reduce((s, [, n]) => s + n, 0);
  const runFailed = !!run && run.status === 'failed';
  if (total === 0 && !runFailed) return null;
  return (
    <div className="space-y-2">
      {total > 0 && (
        <InfoBanner tone="error" lead={`${plural(total, 'client')} not synced:`}
          action={<Link to="/notices-portal-sync?status=failed">See which</Link>}>
          {reasons.map(([r, n]) => `${n} ${SHORT_REASON[r] ?? reasonLabel(r).toLowerCase()}`).join(' · ')}
        </InfoBanner>
      )}
      {run && runFailed && (
        <InfoBanner tone="error" lead="Last sync run failed" action={<Link to="/notices-portal-sync?tab=log">Open the log</Link>}>
          {fmtAgo(run.started_at)}
        </InfoBanner>
      )}
    </div>
  );
};

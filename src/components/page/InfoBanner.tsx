import * as React from 'react';
import { AlertTriangle, Info, XCircle, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export type BannerTone = 'info' | 'warn' | 'error' | 'ok';

const TONE: Record<BannerTone, { cls: string; icon: React.ReactNode }> = {
  info: { cls: 'border-info/30 bg-info/5 text-foreground', icon: <Info className="h-4 w-4 text-info" /> },
  warn: { cls: 'border-warning/40 bg-warning/10 text-foreground', icon: <AlertTriangle className="h-4 w-4 text-warning" /> },
  error: { cls: 'border-destructive/30 bg-destructive/5 text-foreground', icon: <XCircle className="h-4 w-4 text-destructive-strong" /> },
  ok: { cls: 'border-success/30 bg-success/5 text-foreground', icon: <CheckCircle2 className="h-4 w-4 text-success-strong" /> },
};

/**
 * One-line banner (v3): a bold lead, one sentence, and at most one link or
 * button on the right. Long explanations go behind the link, not in the banner.
 */
export const InfoBanner: React.FC<{
  tone?: BannerTone;
  lead?: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}> = ({ tone = 'info', lead, children, action, className }) => (
  <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm', TONE[tone].cls, className)}>
    <span className="shrink-0">{TONE[tone].icon}</span>
    <span className="min-w-0 flex-1">
      {lead && <b className="font-semibold">{lead} </b>}
      {children}
    </span>
    {action && <span className="shrink-0 whitespace-nowrap text-sm font-medium [&_a]:underline">{action}</span>}
  </div>
);

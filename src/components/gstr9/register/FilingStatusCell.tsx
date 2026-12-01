import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, CloudOff } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { cn } from '@/lib/utils';
import { dmy, type FilingVerdict, type PortalFiling } from '@/lib/gstr9/filedStatus';
import { formatPulledAt } from '@/lib/pullStamp';

/**
 * One return's filed status on the Annual Return home, coloured by the design
 * system's status tokens: Filed success, Pending / Due soon warning, Overdue /
 * Filed late / Pull failed destructive, Not pulled and nothing-to-file muted.
 */
export const FilingStatusCell: React.FC<{ v: FilingVerdict; f: PortalFiling | null }> = ({ v, f }) => {
  const date = f?.state === 'filed' && f.filedOn ? dmy(f.filedOn) : '';
  switch (v.key) {
    case 'filed':
    case 'filed_late':
      return (
        <span className="inline-flex items-center gap-1.5">
          <Badge variant="success" className="gap-1 text-[10px]"><CheckCircle2 className="h-3 w-3 text-success" aria-hidden />Filed</Badge>
          {date && <span className="whitespace-nowrap text-[11px] tabular-nums">{date}</span>}
          {v.key === 'filed_late' && <span className="text-[10px] font-medium text-destructive">late {v.days}d</span>}
        </span>
      );
    case 'overdue':
      return (
        <Badge variant="outline" className="gap-1 border-destructive bg-destructive/10 text-[10px] text-destructive hover:bg-destructive/10">
          <AlertTriangle className="h-3 w-3" aria-hidden />Overdue {v.days}d
        </Badge>
      );
    case 'due_soon':
      return <Badge variant="warning" className="gap-1 text-[10px]"><Clock className="h-3 w-3 text-warning" aria-hidden />{v.label}</Badge>;
    case 'pending':
      return <Badge variant="warning" className="text-[10px] font-normal">Pending</Badge>;
    case 'pull_failed':
      return <Badge variant="destructive" className="gap-1 text-[10px] font-normal"><CloudOff className="h-3 w-3 text-destructive" aria-hidden />Pull failed</Badge>;
    case 'not_pulled':
      return <span className="rounded border border-dashed px-1.5 py-0.5 text-[10px] text-muted-foreground">Not pulled</span>;
    case 'turnover_needed':
      return <span className="text-[11px] text-muted-foreground">—</span>;
    default:
      return <span className="text-[11px] text-muted-foreground">{v.label}</span>;
  }
};

/** The cell's tooltip: the verdict, then when the portal was last read. */
export const filingTitle = (v: FilingVerdict, f: PortalFiling | null): string =>
  [v.detail, f?.pulledAt ? `Portal read ${formatPulledAt(f.pulledAt)} (${f.source})` : '', f?.note && f.state !== 'failed' ? f.note : ''].filter(Boolean).join(' · ');

/** The row's left accent: the worse of the two returns (design system's filing-status accent). */
export const accentClass = (tone: FilingVerdict['tone'] | null): string =>
  cn(tone === 'good' && 'border-l-success', tone === 'warn' && 'border-l-warning', tone === 'bad' && 'border-l-destructive');

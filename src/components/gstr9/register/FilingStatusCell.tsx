import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, CloudOff, FileText, LockOpen } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { cn } from '@/lib/utils';
import { dmy, type AnnualPdf, type FilingVerdict, type PortalFiling } from '@/lib/gstr9/filedStatus';
import { lockMarkDetail, lockMarkLabel, lockMarkTone, type LockMark } from '@/lib/gstr9/filingLock';
import { docHref } from '@/lib/docLinks';
import { formatPulledAt } from '@/lib/pullStamp';
import { safeHref } from '@/lib/safeHref';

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

/** The cell's tooltip: the verdict, then when the portal was last read, then the filed PDF's state. */
export const filingTitle = (v: FilingVerdict, f: PortalFiling | null, pdf?: AnnualPdf | null, mark?: LockMark | null): string =>
  [
    v.detail,
    mark ? lockMarkDetail(mark) : '',
    f?.pulledAt ? `Portal read ${formatPulledAt(f.pulledAt)} (${f.source})` : '',
    f?.note && f.state !== 'failed' ? f.note : '',
    pdf?.url ? `Filed PDF downloaded ${formatPulledAt(pdf.triedAt)}` : pdf?.note ? `Filed PDF not downloaded: ${pdf.note}` : '',
  ].filter(Boolean).join(' · ');

/** Filed while the working was not locked, or open again since (30 Dec 2026, §61). */
export const LockMarkBadge: React.FC<{ m: LockMark | null | undefined }> = ({ m }) =>
  m ? (
    <Badge variant={lockMarkTone(m) === 'bad' ? 'destructive' : 'warning'} className="gap-1 whitespace-nowrap text-[10px]" title={lockMarkDetail(m)}>
      <LockOpen className="h-3 w-3" aria-hidden />{lockMarkLabel(m)}
    </Badge>
  ) : null;

/** The filed return's PDF a one-client Pull stored (extension 0.20.3), opened through its short link. */
export const FiledPdfLink: React.FC<{ pdf: AnnualPdf | null | undefined; label: string }> = ({ pdf, label }) =>
  pdf?.url ? (
    <a
      href={safeHref(docHref(pdf.url))}
      target="_blank"
      rel="noreferrer"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-success/40 px-1 py-0.5 text-[10px] font-medium text-success hover:bg-success/10"
      title={`Open the filed ${label} PDF${pdf.arn ? ` (ARN ${pdf.arn})` : ''}`}
      aria-label={`Open the filed ${label} PDF`}
    >
      <FileText className="h-3 w-3" aria-hidden />PDF
    </a>
  ) : null;

/** The row's left accent: the worse of the two returns (design system's filing-status accent). */
export const accentClass = (tone: FilingVerdict['tone'] | null): string =>
  cn(tone === 'good' && 'border-l-success', tone === 'warn' && 'border-l-warning', tone === 'bad' && 'border-l-destructive');

// GSTR-8A vs GSTR-2A vs GSTR-2B: the year's final ITC first, its proof (every
// statement walked to it with a nil difference), the sources and when each was
// last pulled, then why the three statements differ, then every document. It reads the report's own tables
// (the "Final ITC" sheet, the summary by reason and its notes, the document
// list), the same rows the Excel and the PDF print, so the screen and the
// files always agree. The document list is the shared document view (the
// table kit: filters, sort, group, hide columns, filtered export).
import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, Info, XCircle } from 'lucide-react';
import type { ReportTable, RowTone } from '@/utils/allClientsReports';
import type { ReportDefinition } from '@/lib/reportRegistry';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KpiTile } from '@/components/gstr9/ui';
import { cn } from '@/lib/utils';
import { fmtNumber } from '@/lib/reportExport/layout';
import { DocumentLineItemsView } from './DocumentLineItemsView';

interface ItcThreeWayViewProps {
  table: ReportTable;
  report: ReportDefinition;
}

const KPI_TONE: Record<RowTone, 'ok' | 'warn' | 'error' | 'neutral'> = { good: 'ok', warn: 'warn', bad: 'error', info: 'neutral', muted: 'neutral' };
const ROW_TONE: Record<RowTone, string> = {
  good: 'bg-success/10',
  warn: 'bg-warning/15',
  bad: 'bg-destructive/[0.06]',
  info: 'bg-primary/[0.05]',
  muted: 'text-muted-foreground',
};

const cell = (v: string | number): string => (typeof v === 'number' ? fmtNumber(v, 'amount') : v);
const countCell = (v: string | number): string => (typeof v === 'number' ? fmtNumber(v, 'int') : v);

/** A small table of the report's: a header row and its rows, totals and section lines set apart. */
const MiniTable: React.FC<{
  headers: string[];
  rows: (string | number)[][];
  kinds?: (string | null)[];
  tones?: (RowTone | null)[];
  /** Columns printed as counts, not amounts. */
  countCols?: number[];
  /** Columns of text (left-aligned). */
  textCols: number[];
}> = ({ headers, rows, kinds, tones, countCols = [], textCols }) => (
  <div className="overflow-auto">
    <table className="w-full border-separate border-spacing-0 text-xs">
      <thead>
        <tr>
          {headers.map((h, i) => (
            <th key={h} className={cn('sticky top-0 whitespace-nowrap border-b bg-muted px-2 py-1.5 font-semibold text-foreground/75', textCols.includes(i) ? 'text-left' : 'text-right')}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const kind = kinds?.[i];
          if (kind === 'section') {
            return (
              <tr key={i}>
                <td colSpan={headers.length} className="border-b bg-muted/50 px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">{r[0]}</td>
              </tr>
            );
          }
          const tone = tones?.[i];
          return (
            <tr key={i} className={cn((kind === 'total' || kind === 'subtotal') && 'font-semibold', tone && ROW_TONE[tone])}>
              {r.map((v, c) => (
                <td
                  key={c}
                  className={cn(
                    'border-b px-2 py-1 align-top',
                    textCols.includes(c) ? 'min-w-[160px] text-left' : 'whitespace-nowrap text-right tabular-nums',
                    kind === 'total' && 'border-t-2 border-t-foreground/30',
                  )}
                >
                  {countCols.includes(c) ? countCell(v) : cell(v)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

const SheetNotes: React.FC<{ notes?: string[] }> = ({ notes }) => (notes?.length ? (
  <ul className="mb-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
    {notes.map((n, i) => <li key={i}>{n}</li>)}
  </ul>
) : null);

export const ItcThreeWayView: React.FC<ItcThreeWayViewProps> = ({ table, report }) => {
  const [notesOpen, setNotesOpen] = useState(true);
  const finalSheet = table.extraSheets?.find((s) => s.name === 'Final ITC');
  const proofSheet = table.extraSheets?.find((s) => s.name === 'Proof');
  const sourcesSheet = table.extraSheets?.find((s) => s.name === 'Sources and pulls');
  const proofKpi = table.kpis?.find((k) => k.label === 'Proof');
  const summary = table.summary;
  // The document list alone, for the shared document view (its summary and sheets are shown above).
  const docs = useMemo<ReportTable>(() => ({ ...table, summary: undefined, extraSheets: undefined }), [table]);

  return (
    <div className="space-y-3">
      {table.meta && (
        <div className="flex flex-wrap items-stretch divide-x rounded-md border border-l-4 border-l-primary bg-card">
          {table.meta.map((m) => (
            <div key={m.label} className="min-w-0 px-3 py-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">{m.label}</div>
              <div className="truncate text-[13px] font-semibold leading-snug text-foreground">{m.value}</div>
            </div>
          ))}
        </div>
      )}

      {table.kpis && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2">
          {table.kpis.map((k) => (
            <KpiTile key={k.label} label={k.label} value={typeof k.value === 'number' ? fmtNumber(k.value, k.label === 'Documents' || k.label.startsWith('In all') ? 'int' : 'amount') : k.value} hint={k.note} tone={k.tone ? KPI_TONE[k.tone] : 'neutral'} />
          ))}
        </div>
      )}

      <Card>
        <Tabs defaultValue="final">
          <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 px-4 pb-1 pt-3">
            <TabsList className="h-8">
              {finalSheet && <TabsTrigger value="final" className="text-xs">Final ITC</TabsTrigger>}
              {proofSheet && <TabsTrigger value="proof" className="text-xs">Proof</TabsTrigger>}
              {sourcesSheet && <TabsTrigger value="sources" className="text-xs">Sources and pulls</TabsTrigger>}
              {summary && <TabsTrigger value="summary" className="text-xs">Summary by reason</TabsTrigger>}
            </TabsList>
            {proofKpi && (
              <span className={cn('ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', proofKpi.value === 'Ties' ? 'bg-success/15 text-success-strong' : 'bg-destructive/10 text-destructive')}>
                {proofKpi.value === 'Ties' ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> : <XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                Proof {proofKpi.value === 'Ties' ? 'ties' : 'does not tie'}{proofKpi.note ? `: ${proofKpi.note}` : ''}
              </span>
            )}
          </CardHeader>
          <CardContent className="px-4 pb-3">
            {finalSheet && (
              <TabsContent value="final" className="mt-2">
                <CardTitle className="mb-1 text-sm">{finalSheet.title}</CardTitle>
                <MiniTable headers={finalSheet.headers} rows={finalSheet.rows} kinds={finalSheet.rowKinds} tones={finalSheet.rowTones} countCols={[1]} textCols={[0, 7]} />
              </TabsContent>
            )}
            {proofSheet && (
              <TabsContent value="proof" className="mt-2 max-h-[560px] overflow-auto">
                <CardTitle className="mb-1 text-sm">{proofSheet.title}</CardTitle>
                <SheetNotes notes={proofSheet.notes} />
                <MiniTable headers={proofSheet.headers} rows={proofSheet.rows} kinds={proofSheet.rowKinds} tones={proofSheet.rowTones} countCols={[1]} textCols={[0, 7]} />
              </TabsContent>
            )}
            {sourcesSheet && (
              <TabsContent value="sources" className="mt-2 max-h-[560px] overflow-auto">
                <CardTitle className="mb-1 text-sm">{sourcesSheet.title}</CardTitle>
                <SheetNotes notes={sourcesSheet.notes} />
                <MiniTable headers={sourcesSheet.headers} rows={sourcesSheet.rows} kinds={sourcesSheet.rowKinds} tones={sourcesSheet.rowTones} countCols={[3, 7]} textCols={[0, 1, 2, 5, 6]} />
              </TabsContent>
            )}
            {summary && (
              <TabsContent value="summary" className="mt-2 max-h-[420px] overflow-auto">
                <MiniTable headers={summary.headers} rows={summary.rows} kinds={summary.rowKinds} tones={summary.rowTones} countCols={[3]} textCols={[0, 1, 2, 8]} />
              </TabsContent>
            )}
          </CardContent>
        </Tabs>
      </Card>

      {summary?.notes && summary.notes.length > 0 && (
        <Collapsible open={notesOpen} onOpenChange={setNotesOpen}>
          <div className="rounded-md border bg-card">
            <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold">
              <Info className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Notes ({summary.notes.length})
              <ChevronDown className={cn('ml-auto h-3.5 w-3.5 transition-transform', notesOpen && 'rotate-180')} aria-hidden="true" />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="list-disc space-y-0.5 px-8 pb-2 text-xs text-muted-foreground">
                {summary.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}

      <div className="h-[75vh] min-h-[420px]">
        <DocumentLineItemsView table={docs} report={report} />
      </div>
    </div>
  );
};

export default ItcThreeWayView;

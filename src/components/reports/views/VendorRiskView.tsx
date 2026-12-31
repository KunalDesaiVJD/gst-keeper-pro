// Vendor GSTIN Risk Report: the identification strip, the alerts (how many
// vendors need a person, a lookup run that failed, months not pulled) and the
// count per conclusion first, then tabs: the work lists in the order they are
// to be worked (Act now, Your decision, Pull needed), the vendor list (the
// shared document view, the table kit: filters, sort, group, hide columns,
// filtered export), the invoices to open, how each vendor was checked, and the
// rest. It reads the report's own tables (rows, summary, extraSheets), the same
// ones the Excel and the PDF print, so the screen and the files agree.
import React, { useEffect, useMemo, useState } from 'react';
import type { ReportSheet, ReportSummary, ReportTable, RowTone, VendorAnswerItem } from '@/utils/allClientsReports';
import type { ReportDefinition } from '@/lib/reportRegistry';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KpiTile } from '@/components/gstr9/ui';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { pointLabel } from '@/lib/vendorRisk/decisions';
import { VendorAnswerForm, type AnswerRequest } from '../VendorAnswerForm';
import { fmtNumber } from '@/lib/reportExport/layout';
import { DocumentLineItemsView } from './DocumentLineItemsView';

interface VendorRiskViewProps {
  table: ReportTable;
  report: ReportDefinition;
  /** The report built again after an answer is recorded. */
  onTable?: (t: ReportTable) => void;
}

/** What a person can do on a sheet's rows: answer them, or take the answers back. */
interface RowActions { items: (VendorAnswerItem | null)[]; takeBack: boolean; ask: (r: AnswerRequest) => void }

const KPI_TONE: Record<RowTone, 'ok' | 'warn' | 'error' | 'neutral'> = { good: 'ok', warn: 'warn', bad: 'error', info: 'neutral', muted: 'neutral' };
const ROW_TONE: Record<RowTone, string> = {
  good: 'bg-success/10',
  warn: 'bg-warning/15',
  bad: 'bg-destructive/[0.06]',
  info: 'bg-primary/[0.05]',
  muted: 'text-muted-foreground',
};

/** One of the report's small tables: counts and rupees right-aligned, text wrapped. */
const SheetTable: React.FC<{ sheet: ReportSummary | ReportSheet; act?: RowActions }> = ({ sheet, act }) => {
  // Several vendors under one question can be given one answer.
  const [on, setOn] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => { setOn(new Set()); }, [sheet]);
  const pick = act && !act.takeBack;
  const chosen = act ? [...on].flatMap((i) => (act.items[i] ? [act.items[i]!] : [])) : [];
  const point = chosen[0]?.point ?? null;
  const toggle = (i: number) => setOn((was) => { const n = new Set(was); if (!n.delete(i)) n.add(i); return n; });
  return (
  <>
  {chosen.length > 0 && point ? (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/[0.05] px-3 py-1.5 text-xs">
      <span className="font-medium">{chosen.length} chosen: {pointLabel(point)}</span>
      <span className="ml-auto flex gap-2">
        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setOn(new Set())}>Clear</Button>
        <Button size="sm" className="h-7 text-xs" onClick={() => act!.ask({ items: chosen })}>Record answer for {chosen.length}</Button>
      </span>
    </div>
  ) : null}
  <div className="max-h-[60vh] overflow-auto">
    <table className="w-full border-separate border-spacing-0 text-xs">
      <thead>
        <tr>
          {pick ? <th className="sticky top-0 w-8 border-b bg-muted px-2 py-1.5"><span className="sr-only">Choose</span></th> : null}
          {act ? <th className="sticky top-0 border-b bg-muted px-2 py-1.5 text-left font-semibold text-foreground/75">{act.takeBack ? <span className="sr-only">Take back</span> : 'Answer'}</th> : null}
          {sheet.headers.map((h) => (
            <th key={h} className="sticky top-0 whitespace-nowrap border-b bg-muted px-2 py-1.5 text-left font-semibold text-foreground/75">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((r, i) => {
          if (sheet.rowKinds?.[i] === 'section') {
            return (
              <tr key={i}>
                <td colSpan={sheet.headers.length + (pick ? 2 : act ? 1 : 0)} className="border-b bg-muted/50 px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">{r[0]}</td>
              </tr>
            );
          }
          const tone = sheet.rowTones?.[i];
          const item = act?.items[i] ?? null;
          return (
            <tr key={i} className={cn(tone && ROW_TONE[tone])}>
              {pick ? (
                <td className="border-b px-2 py-1 align-top">
                  {item ? <input type="checkbox" className="mt-1 accent-primary" aria-label={`Choose ${item.name}`} checked={on.has(i)} disabled={!!point && item.point !== point} title={point && item.point !== point ? 'One question at a time' : undefined} onChange={() => toggle(i)} /> : null}
                </td>
              ) : null}
              {act ? (
                <td className="border-b px-2 py-1 align-top">
                  {item ? <Button variant="outline" size="sm" className="h-7 whitespace-nowrap bg-background px-2 text-xs" onClick={() => act.ask({ items: [item], takeBack: act.takeBack })}>{act.takeBack ? 'Take back' : 'Record answer'}</Button> : null}
                </td>
              ) : null}
              {r.map((v, c) => (
                <td key={c} className={cn('border-b px-2 py-1 align-top', typeof v === 'number' ? 'whitespace-nowrap text-right tabular-nums' : 'min-w-[110px]')}>
                  {typeof v === 'number' ? fmtNumber(v, /itc|tax|amount|₹/i.test(sheet.headers[c]) ? 'amount' : 'int') : v}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
  </>
  );
};

const SheetCard: React.FC<{ sheet: ReportSummary | ReportSheet; act?: RowActions }> = ({ sheet, act }) => (
  <Card>
    <CardHeader className="px-4 pb-1 pt-3">
      <CardTitle className="text-sm">{sheet.title}</CardTitle>
    </CardHeader>
    <CardContent className="space-y-2 px-4 pb-3">
      <SheetTable sheet={sheet} act={act} />
      {sheet.notes && sheet.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          {sheet.notes.map((n, i) => <li key={i}>{n}</li>)}
        </ul>
      )}
    </CardContent>
  </Card>
);

const ALERT_TONE: Record<RowTone, string> = {
  bad: 'border-destructive/40 bg-destructive/10 font-medium text-destructive',
  warn: 'border-warning/40 bg-warning/15 text-foreground',
  good: 'border-success/30 bg-success/10 text-foreground',
  info: 'border-primary/20 bg-primary/[0.05] text-foreground',
  muted: 'bg-muted text-muted-foreground',
};

/** The vendors a list names (one can stand under two questions), or the lines of a sheet with no vendors; the "nothing here" line is not counted. */
const countOf = (s: ReportSheet) => new Set(s.rows.filter((r, i) => s.rowKinds?.[i] !== 'section' && r.slice(1).some((c) => c !== '')).map((r) => r[1])).size;
const WORK_LISTS = ['Act now', 'Your decision', 'Pull needed'];
const NO_COUNT = ['Invoices to open', 'Recommendations', 'Data coverage', 'How each was checked', 'E-Invoice Assessment'];

export const VendorRiskView: React.FC<VendorRiskViewProps> = ({ table, report, onTable }) => {
  const { can } = useAuth();
  const [asked, setAsked] = useState<AnswerRequest | null>(null);
  const va = table.vendorAnswers;
  const mayAnswer = !!va && !!onTable && can('decide_vendor_risk', va.clientId);
  const actOn = (name: string): RowActions | undefined => (mayAnswer && va.items[name]?.some(Boolean) ? { items: va.items[name], takeBack: name === va.givenSheet, ask: setAsked } : undefined);
  // The vendor list alone, for the shared document view.
  const vendors = useMemo<ReportTable>(() => ({ ...table, summary: undefined, extraSheets: undefined }), [table]);
  const sheets = table.extraSheets ?? [];
  const work = sheets.filter((s) => WORK_LISTS.includes(s.name));
  const rest = sheets.filter((s) => !WORK_LISTS.includes(s.name));
  const [tab, setTab] = useState(() => work.find((s) => s.name !== 'Pull needed' && countOf(s) > 0)?.name ?? 'vendors');
  // Taking back the last answer takes its tab away.
  const shownTab = tab === 'vendors' || (tab === 'summary' && table.summary) || sheets.some((s) => s.name === tab) ? tab : 'vendors';
  const trigger = (s: ReportSheet) => (
    <TabsTrigger key={s.name} value={s.name} className="text-xs">{s.name}{NO_COUNT.includes(s.name) ? '' : ` (${countOf(s)})`}</TabsTrigger>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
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

      {table.alerts && table.alerts.length > 0 && (
        <div className="space-y-1.5" role="status">
          {table.alerts.map((a, i) => (
            <div key={i} className={cn('rounded-md border px-3 py-2 text-xs leading-snug', ALERT_TONE[a.tone])}>{a.text}</div>
          ))}
        </div>
      )}

      {table.kpis && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2">
          {table.kpis.map((k) => (
            <KpiTile key={k.label} label={k.label} value={typeof k.value === 'number' ? fmtNumber(k.value, 'int') : k.value} hint={k.note} tone={k.tone ? KPI_TONE[k.tone] : 'neutral'} />
          ))}
        </div>
      )}

      <Tabs value={shownTab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="h-auto w-fit flex-wrap justify-start">
          {work.map(trigger)}
          <TabsTrigger value="vendors" className="text-xs">Vendors ({table.rows.length})</TabsTrigger>
          {table.summary && <TabsTrigger value="summary" className="text-xs">Management summary</TabsTrigger>}
          {rest.map(trigger)}
        </TabsList>
        <TabsContent value="vendors" className="mt-2 h-[70vh] min-h-[420px]">
          <DocumentLineItemsView table={vendors} report={report} />
        </TabsContent>
        {table.summary && (
          <TabsContent value="summary" className="mt-2">
            <SheetCard sheet={table.summary} />
          </TabsContent>
        )}
        {sheets.map((s) => (
          <TabsContent key={s.name} value={s.name} className="mt-2">
            <SheetCard sheet={s} act={actOn(s.name)} />
          </TabsContent>
        ))}
      </Tabs>
      {va && mayAnswer ? <VendorAnswerForm answers={va} request={asked} onClose={() => setAsked(null)} onTable={onTable} /> : null}
    </div>
  );
};

export default VendorRiskView;

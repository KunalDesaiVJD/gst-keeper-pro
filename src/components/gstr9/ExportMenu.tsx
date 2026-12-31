import React, { useState } from 'react';
import { BookOpenCheck, ChevronDown, Download, FileJson, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSearchParams } from 'react-router-dom';
import type { StepKey } from '@/lib/gstr9/engine';
import { STEP_PAPERS, statusText, type WorkingPapersInput } from '@/lib/gstr9/export/model';
import { STEP_META, stepOff } from './overview/steps';
import { loadFullChangeLog } from '@/lib/gstr9/store';
import { itcCaseForPapers } from '@/lib/gstr9/itcCaseApi';
import { filingHold, paperStatus } from '@/lib/gstr9/filingLock';
import { useFilingException } from './signoff/useFilingException';
import { useWorkspace } from './WorkspaceContext';

export type ExportKind = 'excel' | 'wppdf' | 'gstr9pdf' | 'noticepdf' | 'gstr9cjson';

const KINDS: Record<ExportKind, { label: string; hint: string; icon: React.ReactNode }> = {
  excel: { label: 'Working papers — Excel', hint: 'Every sheet of the firm’s workbook as WP-referenced papers, with sign-off, payables and revision history', icon: <FileSpreadsheet className="h-4 w-4" /> },
  wppdf: { label: 'Working papers — PDF', hint: 'The same papers, A4 landscape, with contents and page numbers', icon: <BookOpenCheck className="h-4 w-4" /> },
  gstr9pdf: { label: 'GSTR-9 (form) — PDF', hint: 'Form GSTR-9, Tables 4–19', icon: <FileText className="h-4 w-4" /> },
  noticepdf: { label: 'Notice format — PDF', hint: 'Outward and inward summary', icon: <FileText className="h-4 w-4" /> },
  gstr9cjson: { label: 'GSTR-9C JSON — portal upload', hint: 'The file the GSTR-9C offline utility (v2.9) writes, with its checks', icon: <FileJson className="h-4 w-4" /> },
};

const ORDER: ExportKind[] = ['excel', 'wppdf', 'gstr9pdf', 'noticepdf', 'gstr9cjson'];

/** Steps 0–14: each can be exported on its own (its papers, with the cover and index). */
const TAB_STEPS = STEP_META.filter((s) => STEP_PAPERS[s.key]);
/** Help is the firm's own list: not in a client login's papers. */
const forStaff = (k: StepKey): boolean => k === 'help';
const tabName = (k: StepKey): string => {
  const m = STEP_META.find((s) => s.key === k);
  return m ? `${m.n}. ${m.label}` : k;
};

/**
 * Export actions for the open working. Everything pending is saved first,
 * then the file is built from the engine's figures and downloaded. The
 * builders (and ExcelJS) are loaded only when an export is asked for.
 * `only` limits the menu to some kinds; with a single kind it renders as one button.
 */
export const ExportMenu: React.FC<{ only?: ExportKind[]; size?: 'sm' | 'default' }> = ({ only, size = 'sm' }) => {
  const ws = useWorkspace();
  const { hold, exception } = useFilingException();
  const [busy, setBusy] = useState<ExportKind | null>(null);
  // GSTR-9C not enabled: no JSON and no paper of its step (§38).
  const no9c = ws.workings.ctx.no9c;
  const tabSteps = TAB_STEPS.filter((s) => !stepOff(s.key, no9c) && (ws.isStaff || !forStaff(s.key)));
  const kinds = ORDER.filter((k) => (!only || only.includes(k)) && !(k === 'gstr9cjson' && no9c));
  const [params] = useSearchParams();
  const openStep = params.get('step') as StepKey | null;
  const currentTab = openStep && STEP_PAPERS[openStep] && !stepOff(openStep, no9c) && (ws.isStaff || !forStaff(openStep)) ? openStep : null;

  /** `steps` limits the working papers to those tabs; left out, every tab is exported. */
  const run = async (kind: ExportKind, steps?: StepKey[]) => {
    if (busy) return;
    setBusy(kind);
    const working = kind === 'excel' || kind === 'wppdf';
    const scope = steps?.length ? ` (${steps.map(tabName).join(', ')})` : '';
    const progress = working ? toast.loading(`Building the ${KINDS[kind].label.toLowerCase()}${scope}…`) : undefined;
    try {
      // Build the file from what the save left in the database, never from
      // unsaved or overtaken figures on screen.
      const r = await ws.flush();
      if (!r.ok || !r.docs || !r.workings) {
        toast.error(`The ${KINDS[kind].label} was not exported: your latest changes could not be saved (or someone else changed the same sheet). Check the figures and export again.`, { id: progress });
        return;
      }
      const { docs, workings, period } = r;
      const { client, financialYear, isStaff } = ws;
      // A client login's papers leave out the sign-off notes and the allotment (docs/GSTR9_9C_WORKINGS.md §6).
      const audience: WorkingPapersInput['audience'] = isStaff ? 'staff' : 'client';
      const sheets = ws.signoffState.sheets;
      const isLocked = period?.status === 'locked';
      if (kind === 'gstr9cjson') {
        const held = filingHold(financialYear, isLocked, exception);
        if (held) { toast.error(held, { id: progress }); return; }
      }
      const meta = {
        clientName: client.name, gstin: client.gstin, financialYear, status: paperStatus(statusText(period, { forClient: !isStaff, sheets }), financialYear, isLocked),
        ...(ws.activeSpan.partial ? { period: ws.activeSpan.label } : {}),
      };
      let file: string;
      if (working) {
        const changeLog = await loadFullChangeLog(client.id, financialYear);
        const { loadPaperExtras } = await import('./export/loadExtras');
        const [itcCase, extras] = await Promise.all([
          // The kept ITC table; when it cannot be read the paper says so and the rest still goes out.
          isStaff && (!steps?.length || steps.includes('itc')) ? itcCaseForPapers(client.id, financialYear, docs, workings, ws.setOffs).catch(() => null) : undefined,
          loadPaperExtras({ client, financialYear, docs, workings, period, steps, isStaff, signoff: ws.signoffState, changeLog, setOffs: ws.setOffs, drc03s: ws.drc03s }),
        ]);
        if (itcCase === null) extras.itcCaseFailed = true;
        const input: WorkingPapersInput = { docs, workings, meta, period, setOffs: ws.setOffs, drc03s: ws.drc03s, changeLog, audience, sheets, steps, extras, ...(itcCase ? { itcCase } : {}) };
        if (kind === 'excel') {
          const { exportWorkbook } = await import('@/lib/gstr9/exportWorkbook');
          file = await exportWorkbook(input);
        } else {
          const { exportWorkingPapersPdf } = await import('@/lib/gstr9/exportPdf');
          file = exportWorkingPapersPdf(input);
        }
      } else if (kind === 'gstr9cjson') {
        const [{ buildGstr9cPortalJson }, { downloadBlob }] = await Promise.all([import('@/lib/gstr9/gstr9cJson'), import('@/lib/gstr9/export/download')]);
        const b = buildGstr9cPortalJson({ gstin: client.gstin, financialYear, workings, doc: docs.gstr9c, tolerance: docs.settings?.tolerance ?? 0 });
        if (!b.text) {
          toast.error(`The GSTR-9C JSON was not generated: ${b.errors} check${b.errors === 1 ? '' : 's'} of the offline utility stop it. See GSTR-9C → Portal JSON.`, { id: progress });
          return;
        }
        downloadBlob(new Blob([b.text], { type: 'application/json' }), b.fileName);
        file = b.fileName;
      } else {
        const { exportGstr9Pdf, exportNoticePdf } = await import('@/lib/gstr9/exportPdf');
        file = kind === 'gstr9pdf' ? exportGstr9Pdf(workings, meta) : exportNoticePdf(workings, meta);
      }
      toast.success(`Downloaded ${file}`, { id: progress });
    } catch (e) {
      toast.error(`Could not export the ${KINDS[kind].label}: ${e instanceof Error ? e.message : String(e)}`, { id: progress });
    } finally {
      setBusy(null);
    }
  };

  if (!kinds.length) return null;

  if (kinds.length === 1) {
    const k = kinds[0];
    return (
      <Button variant="outline" size={size} onClick={() => run(k)} disabled={!!busy} title={KINDS[k].hint}>
        {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <span className="mr-1 [&>svg]:h-3.5 [&>svg]:w-3.5">{KINDS[k].icon}</span>}
        {KINDS[k].label}
      </Button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size={size} disabled={!!busy}>
          {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
          {busy ? 'Exporting…' : 'Export'}
          <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Saves pending changes first</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {kinds.map((k) =>
          k === 'excel' || k === 'wppdf' ? (
            <DropdownMenuSub key={k}>
              <DropdownMenuSubTrigger className="items-start gap-2">
                <span className="mt-0.5 text-muted-foreground">{KINDS[k].icon}</span>
                <span className="flex flex-col">
                  <span className="text-sm">{KINDS[k].label}</span>
                  <span className="text-[11px] text-muted-foreground">All tabs, or one tab of 0–14</span>
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-[70vh] w-64 overflow-y-auto">
                <DropdownMenuItem onSelect={() => void run(k)} className="flex-col items-start gap-0">
                  <span className="text-sm font-medium">All tabs (0–14)</span>
                  <span className="text-[11px] text-muted-foreground">{KINDS[k].hint}</span>
                </DropdownMenuItem>
                {currentTab && (
                  <DropdownMenuItem onSelect={() => void run(k, [currentTab])} className="flex-col items-start gap-0">
                    <span className="text-sm font-medium">This tab only</span>
                    <span className="text-[11px] text-muted-foreground">{tabName(currentTab)}</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">One tab, with the cover and index</DropdownMenuLabel>
                {tabSteps.map((s) => (
                  <DropdownMenuItem key={s.key} onSelect={() => void run(k, [s.key])} className="text-sm">
                    {tabName(s.key)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : (
            <DropdownMenuItem key={k} disabled={k === 'gstr9cjson' && !!hold} onSelect={() => void run(k)} className="items-start gap-2">
              <span className="mt-0.5 text-muted-foreground">{KINDS[k].icon}</span>
              <span className="flex flex-col">
                <span className="text-sm">{KINDS[k].label}</span>
                <span className="text-[11px] text-muted-foreground">{k === 'gstr9cjson' && hold ? 'Opens once the working is reviewed and locked' : KINDS[k].hint}</span>
              </span>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default ExportMenu;

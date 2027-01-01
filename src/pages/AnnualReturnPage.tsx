import { HelpProvider, useHelp } from '@/components/gstr9/help/HelpProvider';
import { AnnualPullProvider } from '@/components/gstr9/portal/AnnualPullProvider';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, Check, ChevronLeft, ChevronRight, CloudUpload, History, Loader2, Lock, ScrollText } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { LastYearProvider } from '@/components/gstr9/lastyear/LastYearProvider';
import { useWorkspace, WorkspaceClient, WorkspaceProvider } from '@/components/gstr9/WorkspaceContext';
import { STEPS, stepByKey } from '@/components/gstr9/steps/registry';
import { NO_9C_LABEL, NO_9C_TITLE, STEP_ALIASES, stepOff } from '@/components/gstr9/overview/steps';
import { FigureFocus } from '@/components/gstr9/figure/FigLink';
import { CellLegend } from '@/components/gstr9/figure/CellLegend';
import { StepSelfCheck } from '@/components/gstr9/selfcheck/SelfCheckList';
import RevisionHistory from '@/components/gstr9/overview/RevisionHistory';
import ExportMenu from '@/components/gstr9/ExportMenu';
import ApplicabilityRegister from '@/components/gstr9/register/ApplicabilityRegister';
import ApplicabilityChip from '@/components/gstr9/register/ApplicabilityChip';
import { StepNotice, StepNoticeBar, StepNoticeProvider } from '@/components/gstr9/notices/StepNotices';
import SignedEditsBanner from '@/components/gstr9/signoff/SignedEditsBanner';
import FiledStatusChip from '@/components/gstr9/register/FiledStatusChip';
import { PAGE_ROOT_ATTR, STEPBAR_H_VAR } from '@/components/gstr9/reco/StepTabs';
import { useDevice } from '@/lib/device';
import { PhonePage, SkeletonList } from '@/components/phone';
import { AnnualRegisterPhone } from '@/components/phone/views/annual/AnnualRegisterPhone';
import { AnnualWorkingPhone } from '@/components/phone/views/annual/AnnualWorkingPhone';

const FY_STORAGE_KEY = 'gstk_annual_return_fy';

/** The FY whose annual return is due: the last completed April–March year. */
const dueFY = (): string => {
  const now = new Date();
  const start = now.getMonth() >= 3 ? now.getFullYear() - 1 : now.getFullYear() - 2;
  return `${start}-${String(start + 1).slice(-2)}`;
};

const fyChoices = (): string[] => {
  const due = Number(dueFY().slice(0, 4));
  const out: string[] = [];
  for (let y = due + 1; y >= due - 4; y--) out.push(`${y}-${String(y + 1).slice(-2)}`);
  return out;
};

const readStoredFY = (): string => {
  // A shared link's ?fy= wins over this browser's last-used year.
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('fy');
    if (fromUrl && fyChoices().includes(fromUrl)) return fromUrl;
  } catch {
    /* no window */
  }
  try {
    const v = localStorage.getItem(FY_STORAGE_KEY);
    if (v && fyChoices().includes(v)) return v;
  } catch {
    /* storage unavailable */
  }
  return dueFY();
};

/**
 * Annual Return (GSTR-9 / GSTR-9C) — a guided workspace that reproduces the
 * firm's MASTER_PMS.xlsx working step by step. See docs/GSTR9_9C_WORKINGS.md.
 */
const AnnualReturnPage: React.FC = () => {
  const { isStaffRole, user } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const isStaff = isStaffRole();
  const [clients, setClients] = useState<WorkspaceClient[]>([]);
  const [financialYear, setFinancialYear] = useState<string>(readStoredFY);
  const [params, setParams] = useSearchParams();
  const urlClient = params.get('client');

  useEffect(() => {
    let query = supabase
      .from('clients')
      .select('id, name, gstin, regular_sub_type, builder_itc_type, registration_type, registration_date, cancellation_date, registration_cancellation_date, inactive_from')
      .order('name');
    if (user && !isStaff) query = query.eq('id', user.id);
    // Staff pick from the clients ticked for GSTR-9 / 9C (Edit Client → Services).
    else query = query.eq('annual_return_assigned', true);
    query.then(({ data, error }) => {
      if (error) { toast.error('Failed to fetch clients: ' + error.message); return; }
      const list = (data || []) as WorkspaceClient[];
      setClients(list);
      if (!isStaff && list.length && !selectedClientId) setSelectedClientId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, user]);

  useEffect(() => {
    try { localStorage.setItem(FY_STORAGE_KEY, financialYear); } catch { /* storage unavailable */ }
  }, [financialYear]);

  // Staff: the URL says which working is open (?client=); without one the page shows every client (the register).
  // The open client is also the app-wide selected client, so other pages follow it.
  useEffect(() => {
    if (isStaff && urlClient && urlClient !== selectedClientId && clients.some((c) => c.id === urlClient)) setSelectedClientId(urlClient);
  }, [isStaff, urlClient, selectedClientId, clients, setSelectedClientId]);

  // Keep the year in the URL so a reload or a shared link lands on the same year.
  useEffect(() => {
    if (params.get('fy') === financialYear) return;
    const next = new URLSearchParams(params);
    next.set('fy', financialYear);
    setParams(next, { replace: true });
  }, [financialYear, params, setParams]);

  /**
   * Open a client's working (from the register or the client picker). `extra`
   * lands on a step — e.g. the register's "Verify in working" opens
   * ?step=review&reviewtab=signoff&signoff=verify, which opens the dialog.
   */
  const openClient = useCallback((id: string, extra?: Record<string, string>) => {
    if (!id) return;
    setSelectedClientId(id);
    // From the register, start at the overview; switching clients inside a working keeps the step.
    const next = urlClient ? new URLSearchParams(params) : new URLSearchParams();
    next.set('client', id);
    next.set('fy', financialYear);
    Object.entries(extra ?? {}).forEach(([k, v]) => next.set(k, v));
    setParams(next, { replace: false });
    window.scrollTo({ top: 0 });
  }, [urlClient, params, financialYear, setParams, setSelectedClientId]);

  /** Back to every client for the year. */
  const showRegister = useCallback(() => {
    setParams(new URLSearchParams({ fy: financialYear }), { replace: false });
    window.scrollTo({ top: 0 });
  }, [financialYear, setParams]);

  const showingRegister = isStaff && !urlClient;
  const client = (isStaff ? clients.find((c) => c.id === urlClient) : clients.find((c) => c.id === selectedClientId)) || null;
  const clientOptions = useMemo(() => clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin })), [clients]);
  const { isPhoneLayout } = useDevice();

  // The phone view (Phase 4, 19 Dec 2026): the same year, clients and working, laid out for a phone.
  if (isPhoneLayout) {
    if (showingRegister) {
      return <AnnualRegisterPhone financialYear={financialYear} fyChoices={fyChoices()} dueFY={dueFY()} onFY={setFinancialYear} onOpen={(id) => openClient(id)} />;
    }
    if (!client) {
      return (
        <PhonePage title="Annual return" back={isStaff ? `/annual-return?fy=${financialYear}` : undefined}>
          {clients.length ? <p className="text-sm text-muted-foreground">This client is not in the list.</p> : <SkeletonList rows={5} />}
        </PhonePage>
      );
    }
    return (
      <WorkspaceProvider key={`${client.id}|${financialYear}`} client={client} financialYear={financialYear}>
        <LastYearProvider><HelpProvider><AnnualWorkingPhone backTo={isStaff ? `/annual-return?fy=${financialYear}` : undefined} /></HelpProvider></LastYearProvider>
      </WorkspaceProvider>
    );
  }

  const clientPicker = (
    <div className="w-full min-w-0 sm:w-[18rem] xl:w-[20rem]">
      <SearchableSelect
        options={clientOptions}
        value={showingRegister ? '' : client?.id ?? ''}
        onValueChange={(id) => (isStaff ? openClient(id) : setSelectedClientId(id))}
        placeholder={showingRegister ? 'Open a client’s working…' : 'Select a client'}
        searchPlaceholder="Search client or GSTIN…"
        disabled={!isStaff}
      />
    </div>
  );
  const fyPicker = (
    <div className="w-44">
      <Select value={financialYear} onValueChange={setFinancialYear}>
        <SelectTrigger aria-label="Financial year"><SelectValue /></SelectTrigger>
        <SelectContent>
          {fyChoices().map((fy) => (
            <SelectItem key={fy} value={fy}>FY {fy}{fy === dueFY() ? ' (due)' : ''}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
  // v3 (19 Dec 2026): inside a working the client and year move into the
  // working's own bar (with the step strip); the header keeps only All clients.
  const inWorking = !showingRegister && !!client;

  return (
    <div className="space-y-3 animate-fade-in">
      {/* One header row: what this is; on the register, which client to open and which year (the bell is fixed top-right). */}
      <div className="flex flex-wrap items-center gap-2 md:pr-12">
        <div className="mr-auto flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><ScrollText className="h-[18px] w-[18px]" /></div>
          <h1 className="truncate font-heading text-xl font-bold leading-tight">
            Annual Return <span className="font-semibold text-muted-foreground">· GSTR-9 &amp; 9C</span>
          </h1>
        </div>
        {isStaff && !showingRegister && (
          <Button type="button" variant="ghost" size="sm" className="h-9" onClick={showRegister} title="Every client for the year: turnover, whether GSTR-9 / 9C apply, and each working's status">
            <ChevronLeft className="mr-1 h-4 w-4" /> All clients
          </Button>
        )}
        {!inWorking && clientPicker}
        {!inWorking && fyPicker}
      </div>

      {showingRegister ? (
        <ApplicabilityRegister financialYear={financialYear} onOpen={openClient} />
      ) : !client ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            {clients.length ? 'This client is not in the list.' : 'Loading…'}
          </CardContent>
        </Card>
      ) : (
        <WorkspaceProvider key={`${client.id}|${financialYear}`} client={client} financialYear={financialYear}>
          <AnnualPullProvider><LastYearProvider><HelpProvider><Workspace pickers={<>{clientPicker}{fyPicker}</>} /></HelpProvider></LastYearProvider></AnnualPullProvider>
        </WorkspaceProvider>
      )}
    </div>
  );
};

/** Save state. `compact` shows only the icon below 2xl (the words are its tooltip), for the step bar. */
const SaveIndicator: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const { saveState, lastSavedAt, locked, readOnly } = useWorkspace();
  const words = (text: string) => <span className={compact ? 'hidden 2xl:inline' : undefined}>{text}</span>;
  // An unsaved edit outranks the lock: someone may have locked the year while
  // this user's last change was still pending, and that change is not kept.
  if (saveState === 'error') return <span title="Not saved" className="inline-flex items-center gap-1 text-xs font-medium text-destructive-strong"><AlertCircle className="h-3.5 w-3.5" /> Not saved</span>;
  if (locked) return <span title="Locked" className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-foreground"><Lock className="h-3 w-3 text-success-strong" /> Locked</span>;
  if (readOnly) return <Badge variant="secondary">Read-only</Badge>;
  if (saveState === 'saving' || saveState === 'pending') {
    return <span title="Saving…" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {words('Saving…')}</span>;
  }
  if (saveState === 'saved' && lastSavedAt) {
    const t = `Saved ${lastSavedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
    return <span title={t} className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5 text-success-strong" /> {words(t)}</span>;
  }
  return <span title="Autosave on — every change is saved as you type" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><CloudUpload className="h-3.5 w-3.5" /> {words('Autosave on')}</span>;
};

/** Every change to the working — who, when, where, before and after — in a side panel, from any step. */
const HistoryButton: React.FC = () => (
  <Sheet>
    <SheetTrigger asChild>
      <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Revision history" title="Revision history">
        <History className="h-4 w-4" />
      </Button>
    </SheetTrigger>
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
      <SheetHeader className="mb-3">
        <SheetTitle>Revision history</SheetTitle>
        <SheetDescription>Recorded by the database on every autosave. It cannot be edited or deleted.</SheetDescription>
      </SheetHeader>
      <RevisionHistory compact />
    </SheetContent>
  </Sheet>
);

const Workspace: React.FC<{ pickers: React.ReactNode }> = ({ pickers }) => {
  const { workings, client, financialYear, period, activeSpan, periodChange, frozen, reviewBlock, signedEdit, readOnly, isStaff, canEditHsn, canEditReasons, canRemoveSetOff } = useWorkspace();
  const [params, setParams] = useSearchParams();
  // A folded step (?step=expense) opens where it now lives, in place of the old link.
  const alias = STEP_ALIASES[params.get('step') ?? ''];
  useEffect(() => {
    if (!alias) return;
    const { step: to, extra } = alias(params);
    const next = new URLSearchParams(params);
    next.set('step', to);
    next.delete('expensetab');
    Object.entries(extra).forEach(([k, v]) => next.set(k, v));
    setParams(next, { replace: true });
  }, [alias, params, setParams]);
  // GSTR-9C not enabled: its step cannot be visited, whatever the link; GSTR-9 opens instead (§38).
  const no9c = workings.ctx.no9c;
  const asked = alias ? alias(params).step : params.get('step');
  const closed = stepOff(asked ?? '', no9c);
  useEffect(() => {
    if (!closed) return;
    const next = new URLSearchParams(params);
    next.set('step', 'gstr9');
    next.delete('gstr9ctab');
    setParams(next, { replace: true });
    toast.info(NO_9C_TITLE, { id: 'gstr9c-off' });
  }, [closed, params, setParams]);
  const step = stepByKey(closed ? 'gstr9' : asked);
  const idx = STEPS.findIndex((s) => s.key === step.key);
  const back = STEPS.slice(0, idx).reverse().find((s) => !stepOff(s.key, no9c));
  const ahead = STEPS.slice(idx + 1).find((s) => !stepOff(s.key, no9c) && (s.key !== 'help' || isStaff));
  const go = (key: string) => {
    const next = new URLSearchParams(params);
    next.set('step', key);
    setParams(next, { replace: false });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const StepComponent = step.component;
  const phases = ['Collect', 'Reconcile', 'Returns', 'Finish'] as const;

  // The step bar's height (one or two rows), so a step's tab row pins just below it.
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root || !bar) return;
    // On a phone the bar is not pinned (it would fill the screen), so nothing pins under it.
    const set = () => root.style.setProperty(STEPBAR_H_VAR, `${getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  const verifier = period?.verified_by_name ?? 'the verifier';
  /** HSN, reasons and DRC-03 that this person may still change on a signed-off working (afterSignoff.ts). */
  const stillOpen = readOnly && isStaff ? [canEditHsn && 'HSN (Tables 17 / 18)', canEditReasons && 'reasons', canRemoveSetOff && 'DRC-03 set-offs'].filter((x): x is string => !!x) : [];
  const openToYou = canEditHsn || canEditReasons ? stillOpen.join(', ').replace(/, ([^,]*)$/, ' and $1') : '';

  return (
    <StepNoticeProvider resetKey={step.key}>
    <div ref={rootRef} {...{ [PAGE_ROOT_ATTR]: '' }} className="space-y-3">
      {/* The working's bar (v3): client, FY, return chips, sign-off state, save stamp, history and export;
          the 0–13 step strip beneath. Pinned while scrolling, so every step is one click away. */}
      <div ref={barRef} className="z-30 -mx-4 bg-background md:sticky md:top-0 px-4 pb-1 pt-0.5 md:-mx-6 md:px-6">
        <section className="rounded-xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 md:pr-3">
            {pickers}
            <div className="flex flex-wrap items-center gap-1.5">
              <ApplicabilityChip />
              <FiledStatusChip />
              {period?.status === 'locked' ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={`${client.name} FY ${financialYear} is read-only until it is unlocked${openToYou ? `, except ${openToYou}` : ''}.`}>
                  <Lock className="h-3.5 w-3.5" aria-hidden /> Locked{period.locked_by ? ` by ${period.locked_by}` : ''} · read-only
                </span>
              ) : frozen && period ? (
                <span
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                  title={`${client.name} FY ${financialYear} is read-only for you until ${verifier} withdraws the verification or the reviewer returns it for changes; only the duty Edit a verified working edits it now (Review › Sign-off & lock).`}
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden /> Verified by {verifier} · read-only
                </span>
              ) : null}
            </div>
            <div className="flex-1" />
            <div className="flex flex-wrap items-center gap-2">
              <SaveIndicator />
              <HistoryButton />
              <ExportMenu />
            </div>
          </div>
          <div className="flex items-center border-t px-2 py-1">
            <StepBar active={step.key} onGo={go} stepOpen={workings.stepOpen} no9c={no9c} phases={phases} />
          </div>
        </section>
      </div>

      {/* Step heading: one line — the step, what it is, the sheet it reproduces; the cell key on the right. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="font-heading text-lg font-bold leading-tight">{idx}. {step.label}</h2>
        <p className="min-w-[14rem] flex-1 text-xs leading-snug text-muted-foreground sm:min-w-[26rem]">
          {(no9c && step.introNo9c) || step.intro} {step.excel !== '—' && <span className="inline-block max-w-full break-words rounded border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] sm:whitespace-nowrap">Excel: {step.excel}</span>}
        </p>
        {step.key !== 'overview' && step.key !== 'review' && step.key !== 'help' && (
          <CellLegend className="xl:justify-end" readOnly={period?.status === 'locked' || frozen || !!reviewBlock} variance={step.key === 'gstr9'} />
        )}
      </div>
      {/* Everything this step has to say, on one line (§71); the components below add theirs to it. */}
      <StepNoticeBar />
      <SignedEditsBanner step={step.key} editing={step.key === 'payables' ? null : signedEdit} />
      {reviewBlock && step.key !== 'payables' && (
        <StepNotice id="readonly" level="info" short="Read-only for you">{reviewBlock}</StepNotice>
      )}
      {periodChange && (
        <StepNotice id="period" level="todo" short="The period covered changed" lead={`The period covered changed from ${periodChange.was} to ${periodChange.now}`}>
          with the client&apos;s dates. {frozen ? 'Have the verifier withdraw the verification' : 'Unlock the working'} to bring it up to date, then review it again.
        </StepNotice>
      )}
      {openToYou && step.key !== 'payables' && (
        <StepNotice id="opentoyou" level="note" short="Still open to you" lead={`Still open to you: ${openToYou}.`}>
          Every change is recorded and shown as changed since the sign-off; the other figures stay as signed.
        </StepNotice>
      )}
      {activeSpan.partial && activeSpan.months.length > 0 && (
        <StepNotice id="part" level="note" short="Part-year working" lead={`Part-year working: ${activeSpan.label}.`}>
          Months after it are not active and are not asked for.
        </StepNotice>
      )}

      <StepComponent />
      <FigureFocus />
      <StepSelfCheck step={step.key} />

      <div className="flex items-center justify-between border-t pt-3">
        <Button variant="outline" size="sm" disabled={!back} onClick={() => back && go(back.key)}>
          <ChevronLeft className="mr-1 h-4 w-4" /> {back ? `Back: ${back.short}` : 'Back'}
        </Button>
        <Button size="sm" disabled={!ahead} onClick={() => ahead && go(ahead.key)}>
          {ahead ? `Next: ${ahead.label}` : 'Done'} <ChevronRight className="ml-1 h-4 w-4" />
        </Button>
      </div>
    </div>
    </StepNoticeProvider>
  );
};

/** The steps as a row of chips grouped by phase (two rows on narrow screens). */
const StepBar: React.FC<{
  active: string;
  onGo: (key: string) => void;
  stepOpen: Record<string, number>;
  no9c?: boolean;
  phases: readonly ('Collect' | 'Reconcile' | 'Returns' | 'Finish')[];
}> = ({ active, onGo, stepOpen, no9c, phases }) => {
  const { isStaff } = useWorkspace();
  const help = useHelp();
  return (
    <nav aria-label="Annual return steps" className="min-w-0 flex-1">
      {/* Wraps onto a second row when the screen is narrow, so every step stays in sight. */}
      <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1">
        {phases.map((phase, pi) => (
          // `contents`: chips wrap one by one; a thin rule marks where a phase starts.
          <div key={phase} role="group" aria-label={phase} className="contents">
            {pi > 0 && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />}
            {STEPS.filter((s) => s.phase === phase && (s.key !== 'help' || isStaff)).map((s) => {
              const n = STEPS.indexOf(s);
              const hints = s.key === 'help' ? help?.items.length ?? 0 : 0;
              const open = s.key === 'overview' ? 0 : stepOpen[s.key] ?? 0;
              const on = s.key === active;
              if (stepOff(s.key, no9c)) {
                return (
                  // Not `disabled`, so the reason still shows on hover; it does nothing.
                  <span
                    key={s.key}
                    role="link"
                    aria-disabled="true"
                    aria-label={`${n}. ${s.label}: ${NO_9C_LABEL}`}
                    title={NO_9C_TITLE}
                    className="flex h-8 shrink-0 cursor-not-allowed items-center gap-1 whitespace-nowrap rounded-md px-1 text-[13px] text-muted-foreground"
                  >
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1 text-[11px] font-semibold opacity-60">{n}</span>
                    {NO_9C_LABEL}
                  </span>
                );
              }
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => onGo(s.key)}
                  aria-current={on ? 'step' : undefined}
                  title={`${n}. ${s.label}${open ? ` — ${open} open` : hints ? `: ${hints} to look at` : ''}`}
                  className={cn(
                    'flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    on ? 'bg-primary font-medium text-primary-foreground' : 'text-foreground hover:bg-muted',
                  )}
                >
                  <span className={cn('flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold', on ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{n}</span>
                  {s.short}
                  {open > 0 && (
                    <Badge variant="destructive" className="h-4 min-w-4 justify-center rounded-full px-1 text-[10px] leading-none" aria-label={`${open} open`}>{open}</Badge>
                  )}
                  {hints > 0 && (
                    // Amber, never red: suggestions hold nothing up.
                    <Badge variant="warning" className={cn('h-4 min-w-4 justify-center rounded-full px-1 text-[10px] leading-none', on && 'border-transparent bg-primary-foreground text-primary')} aria-label={`${hints} to look at`}>{hints}</Badge>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
};

export default AnnualReturnPage;

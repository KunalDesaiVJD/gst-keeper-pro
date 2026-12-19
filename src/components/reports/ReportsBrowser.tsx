import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ContextBar, SaveStamp, TableCard } from '@/components/page';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { MultiSelectPopover } from '@/components/ui/multi-select-popover';
import {
  FileSpreadsheet, FileText, Loader2, Search, Star, X, LayoutGrid, CloudDownload, Eye, Download, ChevronDown, Info,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { WS_BTN, WS_CONTROL, WS_FILTER_LABEL } from '@/components/workspace/theme';
import {
  REPORT_CATEGORY_LABELS,
  REPORT_CATEGORY_ORDER,
  REPORT_STATUS_META,
  type ReportCategory,
  type ReportDefinition,
  type ReportStatus,
} from '@/lib/reportRegistry';
import { fyMonthsForKey } from '@/utils/allClientsReports';
import { NO_PORTAL_LINK_SHORT } from '@/lib/portalLinkToast';

const PIN_STORAGE_KEY = 'gstk_pinned_reports_v1';
const STATUS_ORDER: ReportStatus[] = ['ready', 'ready-approx', 'extends-login', 'new-login', 'ai-assisted'];

interface ClientLite { id: string; name: string; gstin: string; }

export interface ReportsBrowserProps {
  reports: ReportDefinition[];
  monthOptions: { value: string; label: string }[];
  /**
   * Multi-select periods, not a single month — Phase 2 of the reports
   * roadmap. Reports that need a period get every selected one combined
   * into a single table (see reportPeriodMerge.ts) rather than forcing one
   * export per month, which is what made date-range-style requests feel
   * slow in the first place.
   */
  selectedPeriods: string[];
  onPeriodsChange: (value: string[]) => void;
  clients: ClientLite[];
  selectedClientId: string;
  onClientChange: (value: string) => void;
  fyLabel: string;
  busy: { key: string; format: 'xlsx' | 'pdf' } | null;
  onDownload: (report: ReportDefinition, format: 'xlsx' | 'pdf') => void;
  /**
   * Reports declaring `pull` (see ReportDefinition) get a standalone "Pull"
   * button right on their row, so staff can fetch just that one section from
   * the GST portal instead of running the whole ledger/reco chain elsewhere.
   * `pullingKey` is the report.key currently mid-pull (for the spinner);
   * `extReady` gates the button on the browser extension being detected.
   */
  onPullSection?: (report: ReportDefinition) => void;
  pullingKey?: string | null;
  extReady?: boolean;
  /**
   * Reports this predicate accepts get a "Preview" button that opens the
   * on-screen ReportPreviewDialog instead of forcing an immediate Excel/PDF
   * download. Piloting on a subset (Notices/Refund/DRC-03) rather than all
   * 62 at once, so the pattern can be validated before wider rollout.
   */
  isPreviewable?: (report: ReportDefinition) => boolean;
  onPreview?: (report: ReportDefinition) => void;
}

const loadPinned = (): Set<string> => {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch { return new Set(); }
};

export const ReportsBrowser: React.FC<ReportsBrowserProps> = ({
  reports, monthOptions, selectedPeriods, onPeriodsChange, clients, selectedClientId, onClientChange,
  fyLabel, busy, onDownload, onPullSection, pullingKey, extReady, isPreviewable, onPreview,
}) => {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<ReportCategory | 'all'>('all');
  const [activeStatuses, setActiveStatuses] = useState<Set<ReportStatus>>(new Set());
  const [pinned, setPinned] = useState<Set<string>>(() => loadPinned());
  const searchRef = useRef<HTMLInputElement>(null);

  // "This FY"/"Last FY" one-click select — the whole point of a multi-select
  // period picker is that a full year shouldn't need 12 individual clicks.
  // Filtered against monthOptions since that list has its own bounds
  // (April 2024 through ~2 months out) and a raw FY calendar could include
  // months the picker doesn't actually offer.
  const availableMonths = useMemo(() => new Set(monthOptions.map((m) => m.value)), [monthOptions]);
  const thisFyStartYear = useMemo(() => {
    const now = new Date();
    return now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;
  }, []);
  // Cap at the previous month (from the system clock) — returns for the
  // current month aren't filed yet, so "This FY" shouldn't offer it or any
  // later month even though monthOptions extends a couple months further
  // out for manual selection.
  const prevMonthKey = useMemo(() => {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return prev.getFullYear() * 12 + prev.getMonth();
  }, []);
  const thisFyMonths = useMemo(
    () => fyMonthsForKey(`04/${thisFyStartYear}`).months.filter((m) => {
      if (!availableMonths.has(m)) return false;
      const [mm, yyyy] = m.split('/').map(Number);
      return yyyy * 12 + (mm - 1) <= prevMonthKey;
    }),
    [availableMonths, thisFyStartYear, prevMonthKey],
  );
  const lastFyMonths = useMemo(
    () => fyMonthsForKey(`04/${thisFyStartYear - 1}`).months.filter((m) => availableMonths.has(m)),
    [availableMonths, thisFyStartYear],
  );

  // "/" focuses search from anywhere on the page, unless already typing
  // somewhere else — the same convenience power users expect from Linear,
  // GitHub, Notion, etc.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const togglePin = (key: string) => {
    setPinned((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify([...next])); } catch { /* best-effort only */ }
      return next;
    });
  };

  const toggleStatus = (status: ReportStatus) => {
    setActiveStatuses((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status); else next.add(status);
      return next;
    });
  };

  const categoryCounts = useMemo(() => {
    const counts = new Map<ReportCategory, number>();
    for (const r of reports) counts.set(r.category, (counts.get(r.category) || 0) + 1);
    return counts;
  }, [reports]);

  const filteredReports = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports.filter((r) => {
      if (activeCategory !== 'all' && r.category !== activeCategory) return false;
      if (activeStatuses.size > 0 && !activeStatuses.has(r.status)) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        REPORT_CATEGORY_LABELS[r.category].toLowerCase().includes(q)
      );
    });
  }, [reports, search, activeCategory, activeStatuses]);

  const pinnedReports = useMemo(
    () => reports.filter((r) => pinned.has(r.key)),
    [reports, pinned],
  );

  // Grouped-by-category view is the "browse everything" experience; a flat
  // list takes over the moment the user narrows things down (search, a
  // status filter, or a specific category) — grouping headers only help
  // when scanning the whole catalog.
  const isBrowsingAll = activeCategory === 'all' && !search.trim() && activeStatuses.size === 0;
  const grouped = useMemo(() => {
    if (!isBrowsingAll) return null;
    const map = new Map<ReportCategory, ReportDefinition[]>();
    for (const cat of REPORT_CATEGORY_ORDER) {
      const rows = reports.filter((r) => r.category === cat);
      if (rows.length) map.set(cat, rows);
    }
    return map;
  }, [isBrowsingAll, reports]);

  const needsMonth = (r: ReportDefinition) => r.needs === 'month' || r.needs === 'client+month';
  const needsClient = (r: ReportDefinition) => r.needs === 'client+month' || r.needs === 'client';
  // The Month control is genuinely irrelevant to some reports (DRC-03,
  // Notices, Refunds, Taxpayer Profile, Challans — client-lifetime data
  // pulled fresh regardless of period). Showing it prominently next to a
  // filtered list of only those reports implies a period selection matters
  // when it doesn't, so hide it rather than let a value sit there unused.
  const anyVisibleNeedsMonth = useMemo(() => filteredReports.some(needsMonth), [filteredReports]);
  const isReportDisabled = (r: ReportDefinition) =>
    (needsMonth(r) && selectedPeriods.length === 0) || (needsClient(r) && !selectedClientId);
  const missingInputHint = (r: ReportDefinition): string | null => {
    const missingMonth = needsMonth(r) && selectedPeriods.length === 0;
    const missingClient = needsClient(r) && !selectedClientId;
    if (missingMonth && missingClient) return 'Pick a period and a client first';
    if (missingMonth) return 'Pick at least one period first';
    if (missingClient) return 'Pick a client first';
    return null;
  };

  const hasFilters = search.trim() || activeCategory !== 'all' || activeStatuses.size > 0;
  const clearFilters = () => { setSearch(''); setActiveCategory('all'); setActiveStatuses(new Set()); };

  const ReportRow: React.FC<{ report: ReportDefinition }> = ({ report }) => {
    const Icon = report.icon;
    const xlsxBusy = busy?.key === report.key && busy.format === 'xlsx';
    const pdfBusy = busy?.key === report.key && busy.format === 'pdf';
    const disabled = isReportDisabled(report);
    const hint = missingInputHint(report);
    const statusMeta = REPORT_STATUS_META[report.status];
    const isPinned = pinned.has(report.key);
    const pulling = pullingKey === report.key;
    const pullMissingClient = !selectedClientId && !report.pull?.allClients;
    const pullMissingMonth = !!report.pull?.needsMonth && selectedPeriods.length === 0;
    const pullDisabled = pullMissingClient || pullMissingMonth || !extReady || pulling;
    const pullHint = pullMissingClient && pullMissingMonth
      ? 'Pick a client and a period first'
      : pullMissingClient ? 'Pick a client first'
      : pullMissingMonth ? 'Pick a period first'
      : !extReady ? NO_PORTAL_LINK_SHORT
      : null;

    return (
      <div className="group flex items-start gap-2.5 rounded-md px-2.5 py-2 transition-colors hover:bg-muted/30">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10">
          <Icon className="h-3.5 w-3.5 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium leading-tight">{report.title}</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Badge variant={statusMeta.badgeVariant} className="shrink-0 cursor-default text-[10px] font-medium">{statusMeta.shortLabel}</Badge>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{statusMeta.label}</TooltipContent>
            </Tooltip>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{report.description}</p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 hover:bg-muted"
                onClick={() => togglePin(report.key)}
                aria-label={isPinned ? `Unpin ${report.title}` : `Pin ${report.title}`}
              >
                <Star className={cn('h-3.5 w-3.5', isPinned ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground/50 group-hover:text-muted-foreground')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{isPinned ? 'Unpin' : 'Pin to top'}</TooltipContent>
          </Tooltip>
          {report.pull && onPullSection && (() => {
            const pullBtn = (
              <Button
                onClick={() => onPullSection(report)}
                disabled={pullDisabled}
                variant="outline"
                size="sm"
                className={WS_BTN}
                aria-label={`Pull ${report.title} from the GST portal`}
              >
                {pulling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">Pull</span>
              </Button>
            );
            return pullHint ? (
              <Tooltip><TooltipTrigger asChild><span>{pullBtn}</span></TooltipTrigger><TooltipContent side="top">{pullHint}</TooltipContent></Tooltip>
            ) : pullBtn;
          })()}
          {isPreviewable && onPreview && isPreviewable(report) && (() => {
            const previewBtn = (
              <Button
                onClick={() => onPreview(report)}
                disabled={disabled}
                variant="outline"
                size="sm"
                className={WS_BTN}
                aria-label={`Preview ${report.title} on screen`}
              >
                <Eye className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Preview</span>
              </Button>
            );
            return disabled && hint ? (
              <Tooltip><TooltipTrigger asChild><span>{previewBtn}</span></TooltipTrigger><TooltipContent side="top">{hint}</TooltipContent></Tooltip>
            ) : previewBtn;
          })()}
          {(() => {
            // v3 (FrReports): Excel and PDF folded into one Download menu; same two exports as before.
            const dlBtn = (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    disabled={disabled || xlsxBusy || pdfBusy}
                    variant="outline"
                    size="sm"
                    className={WS_BTN}
                    aria-label={`Download ${report.title}`}
                  >
                    {xlsxBusy || pdfBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[220px]">
                  <DropdownMenuLabel className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">{report.title}</DropdownMenuLabel>
                  <DropdownMenuItem className="gap-2" onSelect={() => onDownload(report, 'xlsx')} aria-label={`Download ${report.title} as Excel`}>
                    <FileSpreadsheet className="h-4 w-4 text-muted-foreground" /> Excel working paper
                    <span className="ml-auto text-xs text-muted-foreground">.xlsx</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem className="gap-2" onSelect={() => onDownload(report, 'pdf')} aria-label={`Download ${report.title} as PDF`}>
                    <FileText className="h-4 w-4 text-muted-foreground" /> PDF on letterhead
                    <span className="ml-auto text-xs text-muted-foreground">.pdf</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            );
            return disabled && hint ? (
              <Tooltip><TooltipTrigger asChild><span>{dlBtn}</span></TooltipTrigger><TooltipContent side="top">{hint}</TooltipContent></Tooltip>
            ) : dlBtn;
          })()}
        </div>
      </div>
    );
  };

  const CategoryNavItem: React.FC<{ cat: ReportCategory | 'all'; label: string; count: number }> = ({ cat, label, count }) => {
    const active = activeCategory === cat;
    const disabled = cat !== 'all' && count === 0;
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setActiveCategory(cat)}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-xs font-medium transition-colors',
          active ? 'bg-primary text-primary-foreground shadow' : 'text-foreground/80 hover:bg-muted hover:text-foreground',
          disabled && 'opacity-40 cursor-not-allowed hover:bg-transparent',
        )}
      >
        <span className="truncate">{label}</span>
        <span className={cn('shrink-0 text-[11px] tabular-nums', active ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{count}</span>
      </button>
    );
  };

  const statusCounts = useMemo(() => {
    const counts = new Map<ReportStatus, number>();
    for (const r of reports) counts.set(r.status, (counts.get(r.status) || 0) + 1);
    return counts;
  }, [reports]);

  return (
    <div className="space-y-3">
      {/* v3 (FrReports): Client and Periods in one context bar above everything. */}
      <ContextBar
        pickers={
          <div className="flex flex-wrap items-center gap-2">
            <span className={WS_FILTER_LABEL}>Client</span>
            <div className="w-56">
              <SearchableSelect
                options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin }))}
                value={selectedClientId}
                onValueChange={onClientChange}
                placeholder="Any client"
                searchPlaceholder="Type to search…"
                emptyText="No clients found."
                className={WS_CONTROL}
              />
            </div>
            {anyVisibleNeedsMonth && (
              <>
                <span className={cn(WS_FILTER_LABEL, 'ml-2')}>Periods</span>
                <MultiSelectPopover
                  options={monthOptions}
                  selectedValues={selectedPeriods}
                  onSelectionChange={onPeriodsChange}
                  placeholder="Select period(s)"
                  className="w-44"
                  contentClassName="w-56"
                  searchable
                  showSelectAll={false}
                  searchPlaceholder="Search months…"
                />
                <div className="inline-flex items-center gap-0.5 rounded-md border bg-muted/40 p-0.5">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => onPeriodsChange(thisFyMonths)}>
                        This FY
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Select every month in the current financial year</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => onPeriodsChange(lastFyMonths)}>
                        Last FY
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Select every month in the previous financial year</TooltipContent>
                  </Tooltip>
                </div>
              </>
            )}
          </div>
        }
        stamp={
          fyLabel && anyVisibleNeedsMonth ? (
            <SaveStamp icon={<Info className="h-3.5 w-3.5" />}>Per-client reports that span a year use {fyLabel}</SaveStamp>
          ) : !anyVisibleNeedsMonth && filteredReports.length > 0 ? (
            <SaveStamp icon={<Info className="h-3.5 w-3.5" />}>These reports cover the client's full history on record — no period to pick</SaveStamp>
          ) : undefined
        }
      />

      {pinnedReports.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2.5 shadow-sm">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <Star className="h-4 w-4 fill-amber-400 text-amber-500" /> Pinned
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground tabular-nums">{pinnedReports.length}</span>
          </span>
          {pinnedReports.map((r) => {
            const PinIcon = r.icon;
            return (
              <button
                key={r.key}
                type="button"
                onClick={() => { setActiveCategory('all'); setSearch(r.title); }}
                className="inline-flex max-w-[16rem] items-center gap-1.5 truncate rounded-lg border bg-card px-2.5 py-1 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
                title={r.title}
              >
                <PinIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="truncate">{r.title}</span>
              </button>
            );
          })}
        </section>
      )}

      <div className="flex flex-col gap-3 lg:flex-row">
        {/* Categories — desktop only; mobile/tablet gets an inline category select in the list card's header */}
        <aside className="hidden w-56 shrink-0 lg:block">
          <div className="sticky top-4 space-y-0.5 rounded-xl border bg-card p-1.5 shadow-sm">
            <div className={cn(WS_FILTER_LABEL, 'px-2.5 pb-1 pt-1 uppercase tracking-wide')}>Categories</div>
            <CategoryNavItem cat="all" label="All Reports" count={reports.length} />
            {REPORT_CATEGORY_ORDER.map((cat) => (
              <CategoryNavItem key={cat} cat={cat} label={REPORT_CATEGORY_LABELS[cat]} count={categoryCounts.get(cat) || 0} />
            ))}
          </div>
        </aside>

        {/* The list: search, status filters with counts and the category select in its header. */}
        <div className="min-w-0 flex-1">
          <TableCard
            filters={
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span className="relative block min-w-[200px] flex-1">
                  <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchRef}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search reports… (press /)"
                    className="h-9 pl-8"
                    aria-label="Search reports"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      aria-label="Clear search"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
                <div className="w-44 lg:hidden">
                  <SearchableSelect
                    options={[{ value: 'all', label: `All Reports (${reports.length})` }, ...REPORT_CATEGORY_ORDER.map((cat) => ({ value: cat, label: `${REPORT_CATEGORY_LABELS[cat]} (${categoryCounts.get(cat) || 0})` }))]}
                    value={activeCategory}
                    onValueChange={(v) => setActiveCategory(v as ReportCategory | 'all')}
                    placeholder="Category"
                    className={WS_CONTROL}
                  />
                </div>
                <div role="group" aria-label="Status" className="flex flex-wrap items-center gap-1">
                  {STATUS_ORDER.map((status) => {
                    const meta = REPORT_STATUS_META[status];
                    const active = activeStatuses.has(status);
                    return (
                      <button
                        key={status}
                        type="button"
                        aria-pressed={active}
                        title={meta.label}
                        onClick={() => toggleStatus(status)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                          active ? 'bg-primary text-primary-foreground border-primary' : 'bg-transparent text-muted-foreground border-border hover:border-primary/50 hover:text-foreground',
                        )}
                      >
                        {meta.shortLabel}
                        <span className={cn('tabular-nums', active ? 'text-primary-foreground/80' : 'text-muted-foreground/80')}>{statusCounts.get(status) || 0}</span>
                      </button>
                    );
                  })}
                </div>
                <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                  {isBrowsingAll ? <>{reports.length} reports</> : <>Showing <span className="font-medium text-foreground">{filteredReports.length}</span> of {reports.length}</>}
                  {hasFilters && (
                    <Button variant="ghost" size="sm" onClick={clearFilters} className="h-7 text-xs text-muted-foreground">
                      <X className="mr-1 h-3 w-3" /> Clear filters
                    </Button>
                  )}
                </span>
              </div>
            }
            bodyClassName="px-1.5 pb-1.5"
          >
            {grouped ? (
              <div className="divide-y divide-border">
                {[...grouped.entries()].map(([cat, rows]) => (
                  <div key={cat} className="py-2 first:pt-0 last:pb-0">
                    <div className="mb-0.5 flex items-center gap-1.5 rounded-sm bg-muted/50 px-2.5 py-1">
                      <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground" />
                      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{REPORT_CATEGORY_LABELS[cat]}</h3>
                      <span className="text-[11px] tabular-nums text-muted-foreground">({rows.length})</span>
                    </div>
                    <div className="divide-y divide-border/60">
                      {rows.map((r) => <ReportRow key={r.key} report={r} />)}
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredReports.length === 0 ? (
              <div className="px-4 py-6 text-center">
                <p className="text-sm text-muted-foreground">No reports match your filters.</p>
                <Button variant="link" size="sm" onClick={clearFilters}>Clear filters</Button>
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {filteredReports.map((r) => <ReportRow key={r.key} report={r} />)}
              </div>
            )}
          </TableCard>
        </div>
      </div>
    </div>
  );
};

export default ReportsBrowser;

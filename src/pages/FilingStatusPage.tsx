import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useDevice } from '@/lib/device';
import FilingStatusPhone from '@/pages/phone/monthly/FilingStatusPhone';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { useSearchParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { ContextBar, InfoBanner, KpiStrip, TableCard, type KpiItem } from '@/components/page';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { WS_BTN, WS_CONTROL, WS_PAGE } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { CloudDownload, Download, ClipboardCheck, Info, X, Loader2 } from 'lucide-react';
import { FilingStatusType, ReturnType, PENDING_FILING_STATUSES } from '@/types';
import { exportFilingStatusToPDF } from '@/utils/pdfExport';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import { supabase } from '@/integrations/supabase/client';
import { PageHeader } from '@/components/layout/PageHeader';
import { ChangeHistoryButton } from '@/components/history/ChangeHistoryButton';
import { SchemeHistoryEntry } from '@/utils/schemeResolver';
import { effectiveFilingReturnType, generateFilingRecords } from '@/lib/filingRecords';
import { MultiSelectPopover } from '@/components/ui/multi-select-popover';
import RequestDirectFilingDialog, { DirectFilingTarget } from '@/components/filing/RequestDirectFilingDialog';
import DirectFilingApprovalsPanel from '@/components/filing/DirectFilingApprovalsPanel';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { describeFilingCarry, describeRerun, fetchCarryGaps, fetchCarryOutcome, fetchEverFiled, monthName, reopenFiled, rerunCarry, type CarryOutcome } from '@/lib/twobPriorMonth';
import FilingTable, { type FilingRecord, type FilingRowContext } from '@/components/filing/FilingTable';
import ManualAttachDialog, { type ManualAttachTarget } from '@/components/filing/ManualAttachDialog';
import ReasonDialog, { type ReasonDialogSpec } from '@/components/filing/ReasonDialog';
import FilingExceptionsPanel from '@/components/filing/FilingExceptionsPanel';
import { MIN_EXTENSION_VERSION, compareVersions } from '@/lib/extensionVersion';
import {
  type FilingLogRow,
  PULL_ASK_EVERY_MS,
  PULL_SILENCE_MS,
  PullWatch,
  fetchFilingLog,
  fetchOpenConflicts,
  filingFamily,
  filingSourceText,
  hasPortalPull,
  isPullOnly,
  manualRuleType,
  bulkPullNothingText,
  latestOutcomes,
  noPullTabText,
  outcomeWords,
  pullKey,
  unfileReturn,
  unlockFiled,
  wantedInBulkPull,
  wantedInClientPull,
} from '@/lib/filingPull';
import {
  type ManualSourceAllowance,
  allowManualSource,
  fetchAllowances,
  filingScope,
  liveAllowance,
} from '@/lib/manualSourceAllowances';
import {
  DirectFilingApproval,
  DirectFilingState,
  approvalKey,
  directFilingActionLabel,
  directFilingState,
  fetchDirectFilingApprovals,
  fetchUserNames,
  groupApprovals,
  isDirectFilingBlocked,
  pickApproval,
} from '@/lib/directFilingApprovals';
import { noPortalLinkToast } from '@/lib/portalLinkToast';

// Normalize an accountant name by stripping the trailing "/<number>" reference
// (e.g. "PUNITBHAI/16" / "PAVANBHAI /66" / "PRIYA,MUKESHBHAI/ 28") so the same
// person isn't counted as multiple accountants in the filter.
const normalizeAccountant = (raw: string | null | undefined): string => {
  if (!raw || raw === '-') return 'Unassigned';
  const stripped = raw.replace(/\s*\/\s*\d+\s*$/, '').trim();
  return stripped || 'Unassigned';
};

// MM/YYYY -> "Jul-26", matching gstr1_data.period_month (same conversion as
// fetchGstr3b.ts / Gstr3bPage.tsx).
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toShortMonth = (mmYyyy: string): string => {
  const [mm, yyyy] = (mmYyyy || '').split('/');
  return mm && yyyy ? `${MONTH_SHORT[Number(mm) - 1]}-${String(yyyy).slice(-2)}` : '';
};

// Due date constants for each return type
const RETURN_DUE_DATES: Record<string, number> = {
  'GSTR-1': 11,
  'GSTR-7': 10,
  'GSTR-6': 13,
  'GSTR-1 (IFF)': 13,
  'GSTR-3B': 20,
  'GSTR-3B (Q)': 22,
  'ITC-04': 25,
  'CMP-08': 18,
};

// The return-type tabs, in display order.
const FILING_TABS: { value: string; type: ReturnType }[] = [
  { value: 'gstr1', type: 'GSTR-1' },
  { value: 'gstr3b', type: 'GSTR-3B' },
  { value: 'itc04', type: 'ITC-04' },
  { value: 'gstr6', type: 'GSTR-6' },
  { value: 'gstr7', type: 'GSTR-7' },
  { value: 'cmp08', type: 'CMP-08' },
];

const MISMATCH_STATUSES: readonly FilingStatusType[] = ['Mismatch in Data'];
const DATA_PENDING_STATUSES: readonly FilingStatusType[] = ['Data Pending'];
const FILED_STATUSES: readonly FilingStatusType[] = ['Filed'];

interface Client {
  id: string;
  name: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
  assigned_accountant: string | null;
  registration_type: string;
  regular_sub_type?: string | null;
  builder_itc_type?: string | null;
  selected_returns: string[] | null;
  registration_date: string;
  cancellation_date?: string | null;
  registration_cancellation_date?: string | null;
  inactive_at_hand?: boolean | null;
  returns_filing?: boolean | null;
  target_date_group1: number | null;
  target_date_group2: number | null;
}

/** One return the extension is asked to pull. */
interface PullItem { clientId: string; return_type: string; period_month: string }

const FilingStatusDesktop: React.FC = () => {
  const { canUnlockSheets, isStaffRole, user, can, canEditFilingStatus, canExportData } = useAuth();
  const confirm = useConfirm();
  const { selectedMonth: contextMonth, setSelectedMonth: setContextMonth } = useMonth();
  const [searchParams] = useSearchParams();
  const [selectedMonth, setSelectedMonth] = useState<string>(contextMonth);
  const [selectedTab, setSelectedTab] = useState<string>('gstr1');
  const [clients, setClients] = useState<Client[]>([]);
  const [filingRecords, setFilingRecords] = useState<FilingRecord[]>([]);
  const [targetDateLookup, setTargetDateLookup] = useState<Record<string, number>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [lateFilingsFilter, setLateFilingsFilter] = useState<boolean>(false);
  const [schemeHistoryMap, setSchemeHistoryMap] = useState<Record<string, SchemeHistoryEntry[]>>({});
  // Which clients have a gstr1_data row for the selected period — used to flag
  // "GSTR-1 marked Filed but no data imported into GST Keeper" on the GSTR-1
  // tab (that gap silently drafts a ₹0 GSTR-3B with no explanation).
  const [gstr1DataClientIds, setGstr1DataClientIds] = useState<Set<string>>(new Set());
  
  // Filter states
  const [clientNameFilter, setClientNameFilter] = useState<string>('');
  const [selectedTargetDates, setSelectedTargetDates] = useState<number[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<FilingStatusType[]>([]);
  const [selectedAccountants, setSelectedAccountants] = useState<string[]>([]);
  const [selectedFrequencies, setSelectedFrequencies] = useState<string[]>([]);
  const [selectedRemarks, setSelectedRemarks] = useState<string[]>([]); // '__BLANK__' = no remark
  
  // Sync with MonthContext when page loads
  useEffect(() => {
    // Get filter parameter from URL
    const filterParam = searchParams.get('filter');
    if (filterParam === 'late') {
      setLateFilingsFilter(true);
    } else if (filterParam === 'pending') {
      setSelectedStatuses([...PENDING_FILING_STATUSES]);
    } else if (filterParam === 'filed') {
      setSelectedStatuses(['Filed']);
    } else if (filterParam === 'target_due_today') {
      const targetDateParam = searchParams.get('targetDate');
      const includeOverdue = searchParams.get('includeOverdue') === 'true';
      if (targetDateParam && includeOverdue) {
        // Select all target dates from 1 to today's date
        const todayDate = parseInt(targetDateParam);
        const dates = Array.from({ length: todayDate }, (_, i) => i + 1);
        setSelectedTargetDates(dates);
      } else if (targetDateParam) {
        setSelectedTargetDates([parseInt(targetDateParam)]);
      }
      // Show all non-filed statuses
      setSelectedStatuses([...PENDING_FILING_STATUSES]);
    }
    
    // Initialize month from context
    setSelectedMonth(contextMonth);
  }, [contextMonth, searchParams]);
  
  // Update context when local month changes
  useEffect(() => {
    if (selectedMonth !== contextMonth) {
      setContextMonth(selectedMonth);
    }
  }, [selectedMonth, contextMonth, setContextMonth]);
  const allReturnTypes: ReturnType[] = ['GSTR-1', 'GSTR-3B', 'ITC-04', 'GSTR-6', 'GSTR-7', 'CMP-08', 'GSTR-1 (IFF)', 'GSTR-3B (Q)'];

  // Record id currently re-running a carry-forward, for the button's spinner.
  const [retryingCarryForwardId, setRetryingCarryForwardId] = useState<string | null>(null);
  // The selected month's returns recorded as Filed for Import 2B and 2B
  // Reconciliation ("clientId|returnType"; docs §13): their month stays a
  // prior month there, whatever the status says now, until reopened.
  const [everFiled, setEverFiled] = useState<Set<string>>(new Set());
  // The selected month's lists that filing never carried into the next month
  // (twob_carry_log, carried_at NULL: the next month was filed, or counted as
  // filed, when this one was recorded Filed, by the extension's pull or an
  // attach the Firm Admin allowed), per client. The row keeps a warning until
  // a Re-run from the month (docs §13).
  const [carryGaps, setCarryGaps] = useState<Map<string, CarryOutcome[]>>(new Map());

  // The carry when a GSTR-3B / GSTR-3B (Q) is marked Filed is the database's
  // (auto_lock_on_filed → twob_carry_first, 20261021100000; docs §13): it
  // copies the month's Not in 2B / Not in Books lists into the next month
  // once, only when that month is not filed and holds no carried rows on the
  // list, and otherwise does nothing, so a later month's reclaims, book
  // entries and removals are never undone (TAMNNA, 17 Oct 2026). It records
  // what it did (twob_carry_log), which the page reads after filing to say
  // so, list by list. Filed comes only from a pull or an allowed attach
  // (20261021110000), so the page says it when either lands.
  const reportFilingCarry = useCallback(async (clientId: string, returnType: string, period: string, who?: string) => {
    if (!filingFamily('GSTR-3B').includes(returnType)) return;
    let outcomes: CarryOutcome[] | null = null;
    try {
      outcomes = await fetchCarryOutcome(clientId, period);
    } catch (err) {
      console.error('Error reading what filing carried:', err);
    }
    const carry = describeFilingCarry(returnType, period, outcomes);
    const text = who ? `${who}: ${carry.text}` : carry.text;
    if (carry.tone === 'warning') toast.warning(text, { duration: 15000 });
    else toast.success(text, { duration: 10000 });
  }, []);

  // A GSTR-3B / GSTR-3B (Q) unlocked or taken off Filed: its month stays
  // filed for Import 2B and 2B Reconciliation (docs §13). Unlock keeps the
  // ARN (the return is still filed on the portal), so it is never "Filed by
  // mistake" (twob_reopen_filed refuses it): only after the Firm Admin's
  // Take off Filed, which clears the ARN, can a GST Manager reopen the month.
  const warnStillFiled = (record: FilingRecord, how: 'unlock' | 'unfile') => {
    if (!filingFamily('GSTR-3B').includes(record.return_type)) return;
    const month = monthName(record.period_month || selectedMonth);
    toast.warning(how === 'unlock'
      ? `Import 2B and 2B Reconciliation still treat ${month} as filed: the return keeps its ARN and is still filed on the portal, so only a GST Manager or the Firm Admin changes its books entries there. Pull it again to mark it Filed again. If the ARN belongs to another return, the Firm Admin takes it off Filed first.`
      : `Import 2B and 2B Reconciliation still treat ${month} as filed. If it is not filed on the portal, a GST Manager or the Firm Admin reopens it there with the "Filed by mistake" button on this row.`,
    { duration: 15000 });
  };

  // Re-run carry forward (docs §13): a GST Manager or the Firm Admin, with a
  // preview first. It compares the month's two lists with the next month's
  // carried copies, document by document: entries the next month lacks are
  // added, copies the month no longer holds are removed, and such a copy that
  // holds the next month's own reclaim or book entry is kept and named. It no
  // longer deletes and copies the whole list again (that wiped later months'
  // reclaims).
  const handleRetryCarryForward = async (record: FilingRecord) => {
    if (!can('carry_rerun') || !user?.id) {
      toast.error('Re-running the carry forward needs the duty Re-run carry forward.');
      return;
    }
    setRetryingCarryForwardId(record.id);
    try {
      const preview = await rerunCarry(user.id, record.client_id, record.period_month, true);
      const { lines, nothingToDo } = describeRerun(preview);
      if (nothingToDo) {
        // Nothing to add or remove: when the row carries the "not carried"
        // warning, the Re-run is still recorded (it writes nothing else), so
        // the warning goes (docs §13).
        const gap = (carryGaps.get(record.client_id)?.length ?? 0) > 0;
        if (gap) await rerunCarry(user.id, record.client_id, record.period_month, false);
        toast.info(`${monthName(preview.nextPeriod)} already holds every entry of ${monthName(preview.period)}.${lines.length ? ` ${lines.join(' ')}` : ''}${gap ? ' Recorded: the warning on this row is cleared.' : ''}`, { duration: 10000 });
        if (gap) fetchFilingRecords();
        return;
      }
      if (!(await confirm({
        title: preview.nextFiled
          ? `Add ${monthName(preview.period)}'s missing entries to ${monthName(preview.nextPeriod)} (filed)?`
          : `Re-run carry forward into ${monthName(preview.nextPeriod)}?`,
        description: (<>{lines.map((l, i) => <React.Fragment key={i}>{l}<br /></React.Fragment>)}</>),
        confirmText: 'Re-run',
      }))) return;
      const done = await rerunCarry(user.id, record.client_id, record.period_month, false);
      const added = done.bills2B.add.length + done.billsBooks.add.length;
      const removed = done.bills2B.remove.length + done.billsBooks.remove.length;
      const onward = !done.nextFiled || !added ? ''
        : done.nextOwnFiled ? ` Re-run ${monthName(done.nextPeriod)} next to carry them on.`
          : ` Once ${monthName(done.nextPeriod)} is marked Filed itself, re-run it to carry them on.`;
      toast.success(`Carry forward re-run into ${monthName(done.nextPeriod)}: ${added} added, ${removed} removed.${onward}`, { duration: 10000 });
      fetchFilingRecords();
    } catch (err: any) {
      toast.error(`Carry-forward failed: ${err?.message || 'unknown error'}`);
    } finally {
      setRetryingCarryForwardId(null);
    }
  };

  // A GSTR-3B marked Filed by mistake, its status since changed: a GST
  // Manager or the Firm Admin reopens its month for Import 2B and 2B
  // Reconciliation, writing why (twob_reopen_filed; docs §13). Unlock sheets
  // does not do this: a month really filed stays prior.
  const handleReopenFiled = async (record: FilingRecord) => {
    if (!can('reopen_filed_month') || !user?.id) return;
    const period = record.period_month || selectedMonth;
    let reason = '';
    const ok = await confirm({
      title: `Reopen ${monthName(period)} for Import 2B and 2B Reconciliation?`,
      description: (
        <>
          Only when Filed was set by mistake. The month opens again for everyone (unless a later month is filed), and its books entries change as in any open month.
          <br /><br />
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm text-foreground"
            rows={3}
            placeholder="Why was Filed set by mistake?"
            onChange={(e) => { reason = e.target.value; }}
          />
        </>
      ),
      confirmText: 'Reopen',
      destructive: true,
    });
    if (!ok) return;
    if (!reason.trim()) { toast.error('Write why Filed was set by mistake. Nothing was reopened.'); return; }
    try {
      const state = await reopenFiled(user.id, record.client_id, record.return_type, period, reason.trim());
      toast.success(state.isPrior
        ? `${monthName(period)} is no longer recorded as filed, but a later month is filed, so it stays a filed month for Import 2B and 2B Reconciliation.`
        : `${monthName(period)} is open again for Import 2B and 2B Reconciliation.`, { duration: 10000 });
      fetchFilingRecords();
    } catch (err) {
      toast.error(`Nothing was reopened: ${(err as Error).message}`);
    }
  };

  // Fetch clients from Supabase
  // `quiet`, in each read below: read again behind the screen; a failure throws and what is shown stays.
  const fetchClients = useCallback(async (quiet = false) => {
    const { data, error } = await supabase
      .from('clients')
      .select('id, name, gstin, mobile, email, assigned_accountant, registration_type, regular_sub_type, builder_itc_type, selected_returns, registration_date, cancellation_date, registration_cancellation_date, inactive_at_hand, returns_filing, target_date_group1, target_date_group2')
      .order('name');
    
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching clients:', error);
      toast.error('Failed to load clients');
      return;
    }
    // The same list read again keeps the array it had, so
    // what depends on it (the approvals read) stays put.
    const next = data || [];
    setClients((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  // Fetch filing status records with user info for audit display
  const recordsSeq = useRef(0);
  const fetchFilingRecords = useCallback(async (quiet = false) => {
    const seq = ++recordsSeq.current;
    const late = () => seq !== recordsSeq.current; // another month, or a newer read, answers

    const { data, error } = await supabase
      .from('filing_status')
      .select('*')
      .eq('period_month', selectedMonth);
    
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching filing records:', error);
      return;
    }
    
    // Fetch user names for updated_by UUIDs
    const userIds = [...new Set((data || []).map(r => r.updated_by).filter(Boolean))] as string[];
    let userInfo: Record<string, { name: string; role: string }> = {};
    
    if (userIds.length > 0) {
      const { data: profiles } = await supabase
        .from('profiles')
        .select('user_id, first_name')
        .in('user_id', userIds);
      
      const { data: roles } = await supabase
        .from('user_roles')
        .select('user_id, role')
        .in('user_id', userIds);
      
      if (profiles) {
        profiles.forEach(p => {
          const roleData = roles?.find(r => r.user_id === p.user_id);
          userInfo[p.user_id] = { 
            name: p.first_name, 
            role: roleData?.role || 'staff' 
          };
        });
      }
    }
    
    // Enrich records with user info
    const enrichedRecords = (data || []).map(r => ({
      ...r,
      updatedByName: r.updated_by ? (userInfo[r.updated_by]?.name || 'Unknown') : undefined,
      updatedByRole: r.updated_by ? (userInfo[r.updated_by]?.role || '') : undefined,
    }));
    
    if (late()) return;
    setFilingRecords(enrichedRecords as FilingRecord[]);
    try {
      const ever = await fetchEverFiled(selectedMonth);
      if (late()) return;
      setEverFiled(ever);
    } catch (err) {
      if (quiet) throw err;
      if (late()) return;
      console.error('Error fetching the filed record for 2B:', err);
      setEverFiled(new Set());
    }
    try {
      const gaps = await fetchCarryGaps(selectedMonth);
      if (late()) return;
      setCarryGaps(gaps);
    } catch (err) {
      if (quiet) throw err;
      if (late()) return;
      console.error('Error fetching the carry record for 2B:', err);
      setCarryGaps(new Map());
    }
  }, [selectedMonth]);

  // Bulk lookup of which clients have GSTR-1 data saved for the period —
  // gstr1_data.period_month uses short-month format ("Jul-26"), unlike
  // filing_status which uses MM/YYYY.
  const dataSeq = useRef(0);
  const fetchGstr1DataClientIds = useCallback(async (quiet = false) => {
    const seq = ++dataSeq.current;
    const short = toShortMonth(selectedMonth);
    if (!short) { setGstr1DataClientIds(new Set()); return; }
    const { data, error } = await supabase
      .from('gstr1_data')
      .select('client_id')
      .eq('period_month', short);
    if (seq !== dataSeq.current) return;
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching gstr1_data client ids:', error);
      return;
    }
    setGstr1DataClientIds(new Set((data || []).map((r) => r.client_id)));
  }, [selectedMonth]);

  // Build target date lookup from clients table (single source of truth)
  const buildTargetDateLookup = useCallback(() => {
    const lookup: Record<string, number> = {};
    clients.forEach(client => {
      const g1 = client.target_date_group1 ?? 11;
      const g2 = client.target_date_group2 ?? 20;
      // Group 1: GSTR-1, GSTR-1 (IFF), GSTR-7, GSTR-6
      lookup[`${client.id}__GSTR-1`] = g1;
      lookup[`${client.id}__GSTR-1 (IFF)`] = g1;
      lookup[`${client.id}__GSTR-7`] = g1;
      lookup[`${client.id}__GSTR-6`] = g1;
      // Group 2: GSTR-3B, GSTR-3B (Q), ITC-04, CMP-08
      lookup[`${client.id}__GSTR-3B`] = g2;
      lookup[`${client.id}__GSTR-3B (Q)`] = g2;
      lookup[`${client.id}__ITC-04`] = g2;
      lookup[`${client.id}__CMP-08`] = g2;
    });
    setTargetDateLookup(lookup);
  }, [clients]);

  // Build target date lookup whenever clients change
  useEffect(() => {
    buildTargetDateLookup();
  }, [buildTargetDateLookup]);

  // Fetch scheme history for all clients
  const fetchSchemeHistories = useCallback(async (quiet = false) => {
    const { data, error } = await supabase
      .from('client_scheme_history')
      .select('*')
      .order('effective_from_date', { ascending: true });
    
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching scheme history:', error);
      return;
    }
    
    const map: Record<string, SchemeHistoryEntry[]> = {};
    (data || []).forEach((entry: any) => {
      if (!map[entry.client_id]) map[entry.client_id] = [];
      map[entry.client_id].push(entry as SchemeHistoryEntry);
    });
    setSchemeHistoryMap(map);
  }, []);

  useEffect(() => {
    const loadData = async () => {
      setIsLoading(true);
      await Promise.all([fetchClients(), fetchFilingRecords(), fetchSchemeHistories(), fetchGstr1DataClientIds()]);
      setIsLoading(false);
    };
    loadData();
  }, [fetchClients, fetchFilingRecords, fetchSchemeHistories, fetchGstr1DataClientIds]);

  // GSTR-1 direct-filing approvals (from the Sep-2026 period). A GSTR-1 /
  // IFF that was not pushed through GST Keeper cannot become Filed until a
  // Firm Admin approves a request — a DB trigger enforces it; this keeps
  // staff on a request dialog instead of the raw trigger error.
  const canAllowManual = can('allow_manual_source');
  const canUnfile = can('unfile_returns');
  const canDecideDirect = can('approve_direct_filing');
  const canDecideConflicts = can('decide_pull_conflict');
  const [directApprovals, setDirectApprovals] = useState<DirectFilingApproval[]>([]);
  const [approvalUserNames, setApprovalUserNames] = useState<Record<string, string>>({});
  const [directFilingTarget, setDirectFilingTarget] = useState<(DirectFilingTarget & { record: FilingRecord; localArn?: string }) | null>(null);
  const [approvalsPanelKey, setApprovalsPanelKey] = useState(0);

  const approvalsSeq = useRef(0);
  const fetchDirectApprovals = useCallback(async (quiet = false) => {
    const seq = ++approvalsSeq.current;
    try {
      const rows = await fetchDirectFilingApprovals(clients.map((c) => c.id), selectedMonth);
      if (seq !== approvalsSeq.current) return;
      setDirectApprovals(rows);
      setApprovalUserNames(await fetchUserNames(rows.flatMap((r) => [r.requested_by, r.decided_by])));
    } catch (e) {
      if (quiet) throw e;
      console.error('Error fetching direct-filing approvals:', e);
    }
  }, [clients, selectedMonth]);

  useEffect(() => { void fetchDirectApprovals(); }, [fetchDirectApprovals]);

  const directApprovalsByKey = useMemo(() => groupApprovals(directApprovals), [directApprovals]);

  const approvalsFor = useCallback(
    (record: FilingRecord) => directApprovalsByKey.get(approvalKey(record.client_id, record.return_type, record.period_month || selectedMonth)) || [],
    [directApprovalsByKey, selectedMonth],
  );

  const directFilingStateFor = useCallback((record: FilingRecord, approvals?: DirectFilingApproval[]): DirectFilingState => directFilingState({
    returnType: record.return_type,
    periodMonth: record.period_month || selectedMonth,
    pushedAt: record.pushed_at,
    alreadyFiled: record.status === 'Filed',
    isNil: !!record.is_nil,
    approvals: approvals ?? approvalsFor(record),
  }), [approvalsFor, selectedMonth]);

  const openDirectFilingDialog = (record: FilingRecord, opts?: { fromFiled?: boolean; localArn?: string; approvals?: DirectFilingApproval[] }) => {
    setDirectFilingTarget({
      record,
      localArn: opts?.localArn,
      fromFiled: opts?.fromFiled,
      clientId: record.client_id,
      clientName: record.clientName || clients.find((c) => c.id === record.client_id)?.name || '',
      returnType: record.return_type,
      periodMonth: record.period_month || selectedMonth,
      current: pickApproval(opts?.approvals ?? approvalsFor(record)),
    });
  };

  const clientNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    clients.forEach((c) => { m[c.id] = c.name; });
    return m;
  }, [clients]);

  // ── Pull outcomes, manual allowances and conflicts (20261021110000) ──────
  const [filingLog, setFilingLog] = useState<FilingLogRow[]>([]);
  const [conflicts, setConflicts] = useState<FilingLogRow[]>([]);
  const [allowances, setAllowances] = useState<ManualSourceAllowance[]>([]);
  const [userNames, setUserNames] = useState<Record<string, string>>({});

  const exceptionsSeq = useRef(0);
  const fetchExceptions = useCallback(async (quiet = false) => {
    const seq = ++exceptionsSeq.current;
    try {
      const [log, open, allow] = await Promise.all([
        fetchFilingLog(selectedMonth),
        fetchOpenConflicts(),
        fetchAllowances(selectedMonth, 'filing:'),
      ]);
      if (seq !== exceptionsSeq.current) return;
      setFilingLog(log);
      setConflicts(open);
      setAllowances(allow);
      setUserNames(await fetchUserNames(allow.flatMap((a) => [a.allowed_by, a.used_by, a.revoked_by])));
    } catch (e) {
      if (quiet) throw e;
      // A database without 20261021110000: the page still works, without them.
      console.error('Error fetching filing log / allowances:', e);
    }
  }, [selectedMonth]);

  useEffect(() => { void fetchExceptions(); }, [fetchExceptions]);

  // The extension's own messages of this tab's pulls. A burst of them (a bulk
  // pull) is read once.
  const refreshTimer = useRef<number | null>(null);
  const refreshSoon = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void fetchFilingRecords();
      void fetchExceptions();
    }, 400);
  }, [fetchFilingRecords, fetchExceptions]);

  // What another person, a pull or the extension changed, read again behind
  // the rows on screen (docs/LIVE_UPDATES.md); a remark being typed stays in
  // its box (FilingTable), and a failed read is tried again.
  useLiveChanges(['clients', 'client_scheme_history'], { minGapMs: 5_000 }, async (e) => {
    await Promise.all([fetchClients(true), touched(e, 'client_scheme_history') ? fetchSchemeHistories(true) : null]);
  });
  useLiveChanges(
    ['filing_status', 'filing_status_log', 'twob_ever_filed', 'twob_carry_log', 'manual_source_allowances', 'gstr1_direct_filing_approvals', 'gstr1_data'],
    { period: selectedMonth, minGapMs: 2_000 },
    async (e) => {
      await Promise.all([
        touched(e, 'filing_status', 'twob_ever_filed', 'twob_carry_log') ? fetchFilingRecords(true) : null,
        touched(e, 'filing_status_log', 'manual_source_allowances', 'filing_status') ? fetchExceptions(true) : null,
        touched(e, 'gstr1_direct_filing_approvals') ? fetchDirectApprovals(true) : null,
        touched(e, 'gstr1_data') ? fetchGstr1DataClientIds(true) : null,
      ]);
      if (touched(e, 'filing_status')) noteLiveUpdate(only(e, 'filing_status'), 'Filing status');
    },
  );

  const outcomes = useMemo(() => latestOutcomes(filingLog), [filingLog]);


  // GSTR-1's is_nil per client for the selected period, keyed off the raw
  // filing_status rows already fetched (filing_status.select('*') already
  // includes is_nil — no extra query). Covers the IFF sub-type too, since IFF
  // clients are shown under the same "GSTR-1" tab.
  const gstr1IsNilByClient = useMemo(() => {
    const map = new Map<string, boolean>();
    filingRecords
      .filter((r) => r.return_type === 'GSTR-1' || r.return_type === 'GSTR-1 (IFF)')
      .forEach((r) => map.set(r.client_id, !!r.is_nil));
    return map;
  }, [filingRecords]);

  // Generate filing records for display. Delegates to the shared helper so the
  // Dashboard and this page always derive their counts from the same logic.
  const generateAllFilingRecords = (returnType: ReturnType): FilingRecord[] => {
    return generateFilingRecords({
      displayReturnType: returnType,
      clients,
      filingRecords,
      schemeHistoryMap,
      selectedMonth,
      targetDateLookup,
    }) as FilingRecord[];
  };

  const handleExportPDF = () => {
    if (!canExportData()) {
      toast.error('Needs the Export data permission — ask a GST Manager to add it to your position');
      return;
    }
    const returnTypeMap: Record<string, ReturnType> = {
      'gstr1': 'GSTR-1',
      'gstr3b': 'GSTR-3B',
      'itc04': 'ITC-04',
      'gstr6': 'GSTR-6',
      'gstr7': 'GSTR-7',
      'cmp08': 'CMP-08',
    };
    const returnType = returnTypeMap[selectedTab];
    const records = generateAllFilingRecords(returnType);
    
    // Apply filters before exporting - IMPORTANT: filters must be respected in PDF
    const filteredRecords = records.filter(record => {
      // Client name filter
      if (clientNameFilter && !record.clientName?.toLowerCase().includes(clientNameFilter.toLowerCase())) {
        return false;
      }
      // Accountant filter (compares normalized names so "/<ref>" variants match)
      if (selectedAccountants.length > 0 && !selectedAccountants.includes(normalizeAccountant(record.accountantName))) {
        return false;
      }
      // Multi-select target date filter
      if (selectedTargetDates.length > 0 && record.target_date !== null && !selectedTargetDates.includes(record.target_date)) {
        return false;
      }
      // Multi-select status filter
      if (selectedStatuses.length > 0 && !selectedStatuses.includes(record.status)) {
        return false;
      }
      return true;
    });
    
    // Convert to format expected by PDF export
    const pdfRecords = filteredRecords.map((r) => ({
      id: r.id,
      clientId: r.client_id,
      clientName: r.clientName || '',
      accountantName: r.accountantName || '-',
      returnType: r.return_type as ReturnType,
      filingFrequency: (r.filingFrequency || 'Monthly') as 'Monthly' | 'Quarterly' | 'Composition',
      otpDscPerson: '-',
      contactNumber: r.contactNumber || '-',
      clientEmail: r.clientEmail || '-',
      status: r.status,
      targetDate: r.target_date || 11,
      filedDate: r.filed_date ? new Date(r.filed_date) : undefined,
      remarks: r.remarks || '',
      month: r.period_month,
      isLocked: r.is_locked || false,
      arn: r.arn || '',
      // Where the filed return came from: Portal, manual (allowed by X: reason), ...
      source: filingSourceText(r, r.manual_allowance_id ? allowances.find((a) => a.id === r.manual_allowance_id) : null, userNames) || '',
    }));
    
    exportFilingStatusToPDF(pdfRecords, returnType, selectedMonth);
    toast.success('PDF exported successfully');
  };

  // Status by hand: only the working statuses. Pushed and Filed are evidence
  // (a push the portal accepted, a filed return read from the portal) and a
  // database trigger refuses them by hand; a Filed row is moved only by
  // Unlock (GST Manager / Firm Admin, GSTR-3B) or Take off Filed (Firm Admin).
  const sayStatusMoved = async (record: FilingRecord) => {
    const { data } = await supabase.from('filing_status').select('status')
      .eq('client_id', record.client_id).eq('return_type', record.return_type as 'GSTR-1').eq('period_month', selectedMonth).maybeSingle();
    toast.warning(`Nothing was changed: someone else has meanwhile set ${record.clientName || 'this client'}'s ${record.return_type} to "${data?.status ?? 'no status'}". Choose the status again if it should be different.`, { duration: 10000 });
    await fetchFilingRecords();
  };
  const handleStatusChange = async (record: FilingRecord, newStatus: FilingStatusType) => {
    if (!canEditFilingStatus()) {
      toast.error('Needs the Filing status & portal push permission — ask a GST Manager to add it to your position');
      return;
    }
    if (newStatus === 'Filed') {
      toast.error('Filed comes from the GST portal: use Pull. When a pull cannot be done, the Firm Admin can allow a manual upload for this return.');
      return;
    }
    if (newStatus === 'Pushed') {
      toast.error('"Pushed" is set automatically when a push to the GST portal succeeds. It cannot be selected by hand.');
      return;
    }
    if (record.status === 'Filed') {
      toast.error('A filed return keeps its status. A GST Manager can unlock a filed GSTR-3B; only the Firm Admin takes a return off Filed.');
      return;
    }
    const isNewRecord = record.id.startsWith('temp-');
    try {
      if (isNewRecord) {
        const { error } = await supabase
          .from('filing_status')
          .insert([{
            client_id: record.client_id,
            return_type: record.return_type as 'GSTR-1' | 'GSTR-3B' | 'ITC-04' | 'GSTR-6' | 'GSTR-7' | 'CMP-08' | 'GSTR-1 (IFF)' | 'GSTR-3B (Q)',
            period_month: selectedMonth,
            status: newStatus,
            target_date: record.target_date,
            updated_by: user?.id || null,
            updated_at: new Date().toISOString(),
          }]);
        // Someone else gave this return its first status while this page was open.
        if ((error as { code?: string } | null)?.code === '23505') { await sayStatusMoved(record); return; }
        if (error) throw error;
      } else {
        // Only while it still has the status shown here.
        const { data, error } = await supabase
          .from('filing_status')
          .update({ status: newStatus, updated_by: user?.id || null, updated_at: new Date().toISOString() })
          .eq('id', record.id).eq('status', record.status).select('id');
        if (error) throw error;
        if (!data?.length) { await sayStatusMoved(record); return; }
      }
      toast.success('Status updated successfully');
      fetchFilingRecords();
    } catch (error: any) {
      console.error('Error updating status:', error);
      toast.error('Failed to update status: ' + error.message);
    }
  };


  /**
   * Saves a remark only over the one the person started from (`was`). When
   * someone else wrote another meanwhile, both are shown and the person
   * chooses. True once the box can follow the saved remark again.
   */
  const handleRemarksChange = async (record: FilingRecord, newRemarks: string, was: string): Promise<boolean> => {
    const key = { client_id: record.client_id, return_type: record.return_type as 'GSTR-1', period_month: selectedMonth };
    try {
      let from = was;
      for (let tries = 0; tries < 4; tries += 1) {
        const { data: now, error: readError } = await supabase.from('filing_status').select('id, remarks')
          .eq('client_id', key.client_id).eq('return_type', key.return_type).eq('period_month', key.period_month).maybeSingle();
        if (readError) throw readError;
        const theirs = now?.remarks ?? '';
        if (theirs === newRemarks) { await fetchFilingRecords(); return true; }
        if (theirs !== from) {
          const mine = await confirm({
            title: 'Someone else changed this remark',
            description: `${record.clientName || 'This client'}, ${record.return_type}. Yours: "${newRemarks || 'empty'}". Theirs: "${theirs || 'empty'}". Keep mine replaces theirs; Take theirs drops yours.`,
            confirmText: 'Keep mine',
            cancelText: 'Take theirs',
          });
          if (!mine) { await fetchFilingRecords(); return true; }
          from = theirs;
        }
        if (!now) {
          const { error } = await supabase.from('filing_status')
            .insert([{ ...key, status: record.status, target_date: record.target_date, remarks: newRemarks }]);
          if ((error as { code?: string } | null)?.code === '23505') continue; // just created elsewhere: look again
          if (error) throw error;
        } else {
          const q = supabase.from('filing_status').update({ remarks: newRemarks }).eq('id', now.id);
          const { data, error } = await (now.remarks === null ? q.is('remarks', null) : q.eq('remarks', now.remarks)).select('id');
          if (error) throw error;
          if (!data?.length) continue; // changed at this very moment: look again
        }
        await fetchFilingRecords();
        return true;
      }
      throw new Error('it keeps being changed elsewhere');
    } catch (error) {
      toast.error(`The remark was not saved: ${(error as Error).message}. It is still in its box; click in it and out again to retry.`);
      return false;
    }
  };

  // The month's sheets of a GSTR-3B, unlocked (Unlock, and Take off Filed).
  const unlockMonthSheets = async (clientId: string, periodMonth: string) => {
    await supabase.from('bills_not_in_2b').update({ is_locked: false }).eq('client_id', clientId).eq('period_month', periodMonth);
    await supabase.from('bills_not_in_books').update({ is_locked: false }).eq('client_id', clientId).eq('period_month', periodMonth);
    await supabase.from('itc_summaries').update({ is_locked: false }).eq('client_id', clientId).eq('period_month', periodMonth);
    await supabase.from('rcm_data').update({ is_locked: false }).eq('client_id', clientId).eq('month', periodMonth);
  };

  // Unlock a filed GSTR-3B / GSTR-3B (Q) for corrections: the database
  // (filing_status_unlock, GST Manager or Firm Admin) moves it to Not to File
  // and unlocks it, keeping its ARN, filing date and PDF; pulling it again
  // files it again (same ARN) and locks the month again. The sheets are
  // unlocked here, as before.
  const handleUnlock = async (record: FilingRecord) => {
    if (record.id.startsWith('temp-')) return;
    if (!user?.id) return;
    try {
      await unlockFiled(user.id, record.client_id, record.period_month);

      // Also unlock ALL related sheets for the same client and period
      await unlockMonthSheets(record.client_id, record.period_month);

      // Unlocking does not open the month again for Import 2B and 2B
      // Reconciliation: once Filed it stays a prior month there (docs §13).
      //
      // Next period's carried-forward rows are deliberately LEFT IN PLACE.
      //
      // This used to delete them, on the reasoning that re-filing would
      // re-create them from updated data. It does — but only if the period is
      // ever re-filed. Unlocking Jun-2026 and then simply not re-filing it
      // wiped Jul-2026's entire backlog, and once Jul-2026 was itself filed it
      // carried only its own rows into Aug-2026, so every pending item older
      // than July vanished for good (docs/2B_RECONCILIATION_FLOW.md §7).
      // Keeping them costs nothing: a re-file carries only into a month that
      // holds no carried rows yet (the first carry, docs §13), and Re-run
      // carry forward brings the next month in line without wiping its own
      // reclaims and book entries.

      toast.success('All sheets unlocked. GSTR-3B shows Not to File until it is pulled again; its ARN, filing date and PDF are kept. Next month\'s carried-forward items were left untouched.');
      warnStillFiled(record, 'unlock');
      fetchFilingRecords();
    } catch (error: any) {
      toast.error('Failed to unlock: ' + error.message);
    }
  };


  // Each accountant with their distinct client count, for the filter dropdown.
  // Reference suffixes like "/16" are stripped so variants of the same person
  // collapse into a single row.
  const accountantOptions = useMemo(() => {
    const counts = new Map<string, number>();
    clients.forEach(c => {
      const name = normalizeAccountant(c.assigned_accountant);
      counts.set(name, (counts.get(name) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [clients]);

  // Apply filters to records
  // `ignoreStatus` is for the headline tiles only: they count every status
  // under the other filters, so clicking one status tile doesn't zero the rest.
  const applyFilters = (records: FilingRecord[], opts?: { ignoreStatus?: boolean }): FilingRecord[] => {
    return records.filter(record => {
      // Client name filter
      if (clientNameFilter && !record.clientName?.toLowerCase().includes(clientNameFilter.toLowerCase())) {
        return false;
      }
      // Accountant filter (compares normalized names so "/<ref>" variants match)
      if (selectedAccountants.length > 0 && !selectedAccountants.includes(normalizeAccountant(record.accountantName))) {
        return false;
      }
      // Multi-select target date filter
      if (selectedTargetDates.length > 0 && record.target_date !== null && !selectedTargetDates.includes(record.target_date)) {
        return false;
      }
      // Multi-select status filter
      if (!opts?.ignoreStatus && selectedStatuses.length > 0 && !selectedStatuses.includes(record.status)) {
        return false;
      }
      // Multi-select frequency filter (Monthly / Quarterly / IFF)
      if (selectedFrequencies.length > 0) {
        const freq = record.filingFrequency === 'Quarterly' ? 'Quarterly' : record.filingFrequency === 'IFF' ? 'IFF' : 'Monthly';
        if (!selectedFrequencies.includes(freq)) return false;
      }
      // Multi-select remarks filter ('__BLANK__' matches rows with no remark)
      if (selectedRemarks.length > 0) {
        const rem = (record.remarks || '').trim();
        if (!selectedRemarks.includes(rem === '' ? '__BLANK__' : rem)) return false;
      }
      // Late filings filter - show only filings that were filed after due date
      if (lateFilingsFilter) {
        if (record.status !== 'Filed' || !record.filed_date) {
          return false;
        }
        const filedDay = new Date(record.filed_date).getDate();
        // Get the due date for this return type
        const dueDate = RETURN_DUE_DATES[record.return_type] || record.target_date || 11;
        if (filedDay <= dueDate) {
          return false;
        }
      }
      return true;
    });
  };

  // Toggle target date selection
  const toggleTargetDate = (date: number) => {
    setSelectedTargetDates(prev => 
      prev.includes(date) 
        ? prev.filter(d => d !== date)
        : [...prev, date]
    );
  };

  // Toggle status selection
  const toggleStatus = (status: FilingStatusType) => {
    setSelectedStatuses(prev =>
      prev.includes(status)
        ? prev.filter(s => s !== status)
        : [...prev, status]
    );
  };

  const toggleFrequency = (freq: string) => {
    setSelectedFrequencies(prev => prev.includes(freq) ? prev.filter(f => f !== freq) : [...prev, freq]);
  };

  const toggleRemark = (rem: string) => {
    setSelectedRemarks(prev => prev.includes(rem) ? prev.filter(r => r !== rem) : [...prev, rem]);
  };

  // All available statuses
  const allStatuses: FilingStatusType[] = ['Prepared', 'Prepared Pending', 'Data Pending', 'Data Received', 'Mismatch in Data', 'Pushed', 'Filed'];

  // Get unique target dates for filter dropdown
  const getUniqueTargetDates = (): number[] => {
    const dates = new Set<number>();
    allReturnTypes.forEach(rt => {
      generateAllFilingRecords(rt).forEach(r => {
        if (r.target_date) dates.add(r.target_date);
      });
    });
    return Array.from(dates).sort((a, b) => a - b);
  };

  // ── The browser extension: pull filed returns from the portal ───────────
  // The page asks (one return, a client's returns, or every return in view);
  // the extension logs in, reads each return's ARN and filing date, keeps the
  // PDF only when it is the filed return showing that ARN, and records it
  // through filing_record_pull. Each outcome comes back here (and is in the
  // log, so a closed page still sees it after a reload).
  const [extReady, setExtReady] = useState(false);
  const [extVersion, setExtVersion] = useState<string | null>(null);
  const extOutdated = extReady && (!extVersion || compareVersions(extVersion, MIN_EXTENSION_VERSION) < 0);
  const [pending, setPending] = useState<Record<string, number>>({});
  // Round 3: each pull is followed by what the extension says of it (each
  // return's outcome, "still running" when asked, the end), not a fixed
  // time from its start, which gave up on every long bulk pull.
  const pullWatch = useRef(new PullWatch());
  // The client list for the message listener, without re-subscribing it.
  const clientsRef = useRef<Client[]>([]);
  useEffect(() => { clientsRef.current = clients; }, [clients]);

  const clearPending = useCallback((keys: string[]) => {
    if (!keys.length) return;
    setPending((prev) => {
      const next = { ...prev };
      keys.forEach((k) => { delete next[k]; });
      return next;
    });
  }, []);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window) return;
      const d: any = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) {
        setExtReady(true);
        setExtVersion(typeof d.version === 'string' ? d.version : null);
      }
      if (d.__gstkPullResult) {
        const r = d.__gstkPullResult;
        if (r.ok) {
          pullWatch.current.confirm(r.requestId, Date.now());
          const skipped: string[] = Array.isArray(r.skipped) ? r.skipped : [];
          toast.success(`Portal opened in a new tab for ${r.returns ?? 'the'} return${r.returns === 1 ? '' : 's'}. Type the CAPTCHA there; each return shows here when it is done.`
            + (skipped.length ? ` Not pulled (no saved GST login): ${skipped.join(', ')}.` : ''), { duration: 8000 });
        } else {
          toast.error('Could not start the portal pull: ' + r.error);
          if (r.requestId) clearPending(pullWatch.current.end(r.requestId));
        }
      }
      if (d.__gstkReturnPullProgress) {
        const p = d.__gstkReturnPullProgress;
        const k = pullKey(p.clientId, p.return_type, p.period_month);
        pullWatch.current.sign(p.requestId, Date.now());
        pullWatch.current.answered(k);
        clearPending([k]);
        const who = `${clientsRef.current.find((c) => c.id === p.clientId)?.name || 'Client'} · ${p.return_type} ${p.period_month}`;
        const text = `${who}: ${p.message || outcomeWords(p.outcome)}`;
        if (p.outcome === 'filed' || p.outcome === 'refreshed') toast.success(text, { duration: 8000 });
        else if (p.outcome === 'conflict' || p.outcome === 'not_found') toast.warning(text, { duration: 12000 });
        else toast.error(text, { duration: 12000 });
        refreshSoon();
        // The confirmation e-mail of a return just filed is queued by the
        // database; send it now (the 15-minute job is the backstop).
        if (p.outcome === 'filed') void supabase.functions.invoke('send-gst-email', { body: {} }).catch(() => {});
        // A GSTR-3B / 3B (Q) just filed: what the database carried into the
        // next month with it (docs §13).
        if (p.outcome === 'filed') void reportFilingCarry(p.clientId, p.return_type, p.period_month, who);
      }
      // The extension's answer to "is this pull still running?" (asked every
      // 30 s while one waits): running keeps the page waiting, however long a
      // bulk pull takes; not running ends it here too.
      if (d.__gstkReturnPullAlive) {
        const a = d.__gstkReturnPullAlive;
        if (a.live) pullWatch.current.sign(a.requestId, Date.now());
        else if (pullWatch.current.has(a.requestId)) {
          // The pull's own end (__gstkReturnPullDone) is usually on its way:
          // give it a moment, then end whatever it did not answer.
          window.setTimeout(() => {
            const left = pullWatch.current.end(a.requestId);
            clearPending(left);
            if (left.length) {
              toast.warning(`The extension is no longer running this pull. ${left.length} return${left.length === 1 ? '' : 's'} got no answer here: each row shows its outcome from the log.`, { duration: 12000 });
            }
            refreshSoon();
          }, 3000);
        }
      }
      if (d.__gstkReturnPullDone) {
        const r = d.__gstkReturnPullDone;
        const keys = pullWatch.current.end(r.requestId);
        clearPending([...keys, ...((r.results || []) as PullItem[]).map((x) => pullKey(x.clientId, x.return_type, x.period_month))]);
        const results: { outcome: string }[] = r.results || [];
        const missed = results.filter((x) => x.outcome === 'not_reached').length;
        if (r.tabClosed) toast.warning(`The portal tab was closed. ${missed} return${missed === 1 ? ' was' : 's were'} not pulled.`, { duration: 10000 });
        else if (r.ended && missed) toast.warning(`The pull ended early: ${r.ended}. ${missed} return${missed === 1 ? ' was' : 's were'} not pulled; each is in the log.`, { duration: 12000 });
        else if (missed) toast.warning(`${missed} return${missed === 1 ? ' was' : 's were'} not reached (the portal login did not complete).`, { duration: 10000 });
        refreshSoon();
      }
      if (d.__gstkOpenFilingResult) {
        if (d.__gstkOpenFilingResult.ok) toast.success('Portal opening in a new tab — type the CAPTCHA; it lands on the return\'s filing page. Review and submit with OTP/DSC yourself.');
        else toast.error('Could not open the filing page: ' + d.__gstkOpenFilingResult.error);
      }
    };
    window.addEventListener('message', onMsg);
    // Actively ask the extension if it's present. The extension announces itself
    // on load, but as a SPA our listener usually mounts AFTER that one-shot
    // message — so we ping and the extension answers (race-proof either way).
    const ping = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    return () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [clearPending, refreshSoon, reportFilingCarry]);

  // While pulls are running: read the log and the rows now and then (the
  // answer also comes through the extension and realtime), ask the
  // extension whether each pull is still running, and give up on one only
  // when the extension has said nothing of it for PULL_SILENCE_MS: longer
  // than its own idle limit, after which it ends the pull and reports.
  const pendingCount = Object.keys(pending).length;
  useEffect(() => {
    if (!pendingCount) return;
    let lastAsk = Date.now();
    const t = setInterval(() => {
      refreshSoon();
      const now = Date.now();
      if (now - lastAsk >= PULL_ASK_EVERY_MS) {
        lastAsk = now;
        for (const requestId of pullWatch.current.requests()) window.postMessage({ __gstkReturnPullAsk: { requestId } }, window.location.origin);
      }
      const silent = pullWatch.current.silent(now);
      const keys = silent.flatMap((x) => x.keys);
      if (!keys.length) return;
      clearPending(keys);
      const mins = Math.round(PULL_SILENCE_MS / 60000);
      toast.warning(`No word from the extension for ${mins} minutes about ${keys.length} return${keys.length === 1 ? '' : 's'}: it may have been closed or reloaded. Check the portal tab; each row shows its outcome when it lands.`, { duration: 15000 });
    }, 10_000);
    return () => clearInterval(t);
  }, [pendingCount, refreshSoon, clearPending]);

  // A pull outcome newer than the request answers it, even if the
  // extension's message was missed.
  useEffect(() => {
    if (!pendingCount) return;
    const answered = Object.entries(pending)
      .filter(([k, at]) => { const o = outcomes.get(k); return o && new Date(o.at).getTime() >= at - 5000; })
      .map(([k]) => k);
    answered.forEach((k) => pullWatch.current.answered(k));
    if (answered.length) clearPending(answered);
  }, [outcomes, pending, pendingCount, clearPending]);

  const startPull = (records: FilingRecord[], what: string) => {
    if (!extReady) { noPortalLinkToast('pull from the portal'); return; }
    // The extension runs one pull at a time (it refuses a second one).
    if (pendingCount) { toast.info('A pull is running. Wait for it to end, then pull again.'); return; }
    if (extOutdated) {
      toast.error(`Update the GST Keeper extension to ${MIN_EXTENSION_VERSION} or later (chrome://extensions, Reload). Older copies could store the System generated summary as the filed GSTR-3B, and GST Keeper no longer accepts their Filed writes.`, { duration: 12000 });
      return;
    }
    const items: PullItem[] = records.map((r) => ({ clientId: r.client_id, return_type: r.return_type, period_month: r.period_month || selectedMonth }));
    if (!items.length) { toast.info(`Nothing to pull for ${what}.`); return; }
    const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now());
    const keys = items.map((i) => pullKey(i.clientId, i.return_type, i.period_month));
    const now = Date.now();
    pullWatch.current.start(requestId, keys, now);
    setPending((prev) => { const next = { ...prev }; keys.forEach((k) => { next[k] = now; }); return next; });
    window.postMessage({ __gstkPullReturns: { items, actorId: user?.id ?? null, requestId } }, window.location.origin);
  };

  // Log the client in on the portal and open THIS return's filing page (current
  // tab's return + period). The human does the CAPTCHA and the OTP/DSC submit.
  const openFilingOnPortal = (record: FilingRecord) => {
    if (!extReady) { noPortalLinkToast('log in from here'); return; }
    window.postMessage({ __gstkOpenFiling: { clientId: record.client_id, return_type: record.return_type, period_month: record.period_month, actorId: user?.id ?? null } }, window.location.origin);
  };

  // The other row of the same return (GSTR-1 / GSTR-1 (IFF), GSTR-3B / GSTR-3B
  // (Q)) when that one is Filed and this one is not: this one is "Not
  // applicable" (one return, one ARN; UNIQUE(arn) used to make the second
  // impossible to file).
  const filedTwinOf = useCallback((record: FilingRecord): FilingRecord | null => {
    if (record.status === 'Filed') return null;
    const fam = filingFamily(record.return_type);
    if (fam.length < 2) return null;
    return (filingRecords.find((f) => f.client_id === record.client_id && f.period_month === (record.period_month || selectedMonth)
      && f.return_type !== record.return_type && fam.includes(f.return_type) && f.status === 'Filed') as FilingRecord | undefined) || null;
  }, [filingRecords, selectedMonth]);

  // The return the client files for the period (filing_effective_return_type):
  // a twin row follows its rule for a manual upload (round 4, manualRuleType).
  const effectiveTypeOf = (record: FilingRecord): string =>
    effectiveFilingReturnType(clients.find((c) => c.id === record.client_id), record.return_type,
      record.period_month || selectedMonth, schemeHistoryMap);

  const contextFor = (record: FilingRecord): FilingRowContext => {
    const period = record.period_month || selectedMonth;
    const effectiveType = effectiveTypeOf(record);
    return {
      outcome: outcomes.get(pullKey(record.client_id, record.return_type, period)) || null,
      allowance: liveAllowance(allowances, record.client_id, period, filingScope(manualRuleType(record.return_type, effectiveType))),
      usedAllowance: record.manual_allowance_id ? allowances.find((a) => a.id === record.manual_allowance_id) || null : null,
      filedTwin: filedTwinOf(record),
      pulling: !!pending[pullKey(record.client_id, record.return_type, period)],
      pullBlocked: isDirectFilingBlocked(directFilingStateFor(record)),
      effectiveType,
    };
  };

  // What a pull of a set of rows asks for: returns with a pull, not a
  // "Not applicable" twin, not held back by the direct-filing rule.
  const pullable = (r: FilingRecord) => hasPortalPull(r.return_type) && !filedTwinOf(r) && !isDirectFilingBlocked(directFilingStateFor(r));

  const pullOne = (record: FilingRecord) => {
    if (isDirectFilingBlocked(directFilingStateFor(record))) {
      openDirectFilingDialog(record, { fromFiled: true });
      return;
    }
    startPull([record], `${record.return_type} ${record.period_month}`);
  };

  // Every return of the client, but one unlocked for correction (its own
  // Pull files it again; "all" never re-locks a correction).
  const pullClient = (record: FilingRecord) => {
    const rows = FILING_TABS.flatMap((t) => generateAllFilingRecords(t.type))
      .filter((r) => r.client_id === record.client_id && pullable(r) && wantedInClientPull(r));
    startPull(rows, `${record.clientName || 'this client'} in ${selectedMonth}`);
  };

  // ── Manual exceptions ───────────────────────────────────────────────────
  const [attachTarget, setAttachTarget] = useState<ManualAttachTarget | null>(null);
  const [reasonSpec, setReasonSpec] = useState<ReasonDialogSpec | null>(null);

  const openAttach = (record: FilingRecord) => {
    // A GSTR-1 / IFF held back by the direct-filing rule needs the approval
    // first, whatever the route (the database refuses the attach too).
    if (isDirectFilingBlocked(directFilingStateFor(record))) {
      toast.info(`This ${record.return_type} was not pushed through GST Keeper. Request the Firm Admin's approval for the direct filing first; then attach it.`);
      openDirectFilingDialog(record, { fromFiled: true });
      return;
    }
    const client = clients.find((c) => c.id === record.client_id);
    const period = record.period_month || selectedMonth;
    const ruleType = manualRuleType(record.return_type, effectiveTypeOf(record));
    if (ruleType !== record.return_type && !record.arn) {
      toast.error(`For ${period} this client files ${ruleType}: attach it on its ${ruleType} row (a manual upload of ${ruleType} needs the Firm Admin's allowance).`);
      return;
    }
    const allowance = liveAllowance(allowances, record.client_id, period, filingScope(ruleType));
    if (isPullOnly(ruleType) && (!allowance || allowance.used_at)) {
      toast.error(`${ruleType} is pulled from the portal. A manual upload needs the Firm Admin's allowance for this return.`);
      return;
    }
    setAttachTarget({
      clientId: record.client_id,
      clientName: record.clientName || client?.name || '',
      gstin: client?.gstin || '',
      returnType: record.return_type,
      ruleType,
      periodMonth: period,
      arn: record.arn,
      allowance: isPullOnly(ruleType) ? allowance : null,
      allowedByName: allowance ? userNames[allowance.allowed_by] : undefined,
    });
  };

  const allowManual = (record: FilingRecord) => {
    if (!canAllowManual || !user?.id) return;
    const period = record.period_month || selectedMonth;
    const ruleType = manualRuleType(record.return_type, effectiveTypeOf(record));
    setReasonSpec({
      title: 'Allow a manual upload',
      subtitle: `${record.clientName} · ${record.return_type} · ${period}`,
      explain: `${ruleType} is marked Filed only by the portal pull. When a pull cannot be done (wrong portal password, portal down, no access), you can allow one manual upload of the filed return's PDF and ARN for this client, period and return. It is logged, used up when attached, and shown as manual everywhere.`,
      prompt: 'Why can it not be pulled?',
      placeholder: 'e.g. The client changed the portal password and is travelling; the return was filed on 11 Oct.',
      confirmText: 'Allow one manual upload',
      run: async (reason) => {
        try {
          await allowManualSource({ actorId: user.id, clientId: record.client_id, periodMonth: period,
            scope: filingScope(ruleType), reason });
          toast.success('Manual upload allowed. Staff can now attach the filed return on this row.');
          void fetchExceptions();
        } catch (e) {
          toast.error((e as Error).message);
          throw e;
        }
      },
    });
  };

  const unfile = (record: FilingRecord) => {
    if (!canUnfile || !user?.id || record.id.startsWith('temp-')) return;
    setReasonSpec({
      title: 'Take this return off Filed',
      subtitle: `${record.clientName} · ${record.return_type} · ${record.period_month}${record.arn ? ` · ARN ${record.arn}` : ''}`,
      explain: `The row goes back to Prepared and loses its ARN, filing date and PDF. The log keeps what it held. Use this only when the row holds the wrong return; a pull then records the right one.${
        filingFamily('GSTR-3B').includes(record.return_type) ? ' The return and its month\'s sheets (2B, books, ITC summary, RCM) are unlocked; for Import 2B and 2B Reconciliation the month stays filed until a GST Manager or the Firm Admin reopens it (Filed by mistake).' : ''}`,
      prompt: 'Why is it taken off Filed?',
      confirmText: 'Take off Filed',
      destructive: true,
      run: async (reason) => {
        try {
          await unfileReturn(user.id, record.id, reason);
          if (filingFamily('GSTR-3B').includes(record.return_type)) await unlockMonthSheets(record.client_id, record.period_month);
          toast.success('Taken off Filed.');
          const period = record.period_month || selectedMonth;
          if (filingFamily('GSTR-3B').includes(record.return_type) && can('reopen_filed_month') && everFiled.has(`${record.client_id}|${record.return_type}`)
            && await confirm({
              title: `Reopen ${monthName(period)} for Import 2B and 2B Reconciliation too?`,
              description: 'Taken off Filed, the return no longer keeps the month filed on Filing Status, but Import 2B and 2B Reconciliation still treat it as filed until it is reopened. Reopen now, with the same reason? You can also do it later from Import 2B or the Filed by mistake button on this row.',
              confirmText: 'Reopen the month',
            })) {
            try {
              const state = await reopenFiled(user.id, record.client_id, record.return_type, period, reason);
              toast.success(state.isPrior
                ? `${monthName(period)} is no longer recorded as filed, but a later month is filed, so it stays a filed month for Import 2B and 2B Reconciliation.`
                : `${monthName(period)} is open again for Import 2B and 2B Reconciliation.`, { duration: 10000 });
            } catch (err) {
              toast.error(`The month was not reopened: ${(err as Error).message}`);
            }
          } else {
            warnStillFiled(record, 'unfile');
          }
          refreshSoon();
        } catch (e) {
          toast.error((e as Error).message);
          throw e;
        }
      },
    });
  };

  // Row badge for a GSTR-1 / IFF held back by the direct-filing rule. The
  // popover shows the request, and the Firm Admin's note on a rejection.
  // Shown only once a request exists. A render function, not a component made
  // inside the page (that remounted on every redraw and closed the popover).
  const renderDirectFilingBadge = (record: FilingRecord) => {
    const state: DirectFilingState = directFilingStateFor(record);
    // Shown once a request exists (a return not pushed yet shows no badge: it
    // is usually still being prepared; its Pull opens the request instead).
    if (state !== 'pending' && state !== 'rejected') return null;
    const action = directFilingActionLabel(state, canDecideDirect);
    const current = pickApproval(approvalsFor(record));
    const label = state === 'pending' ? 'Awaiting Firm Admin' : 'Rejected';
    const variant = state === 'pending' ? 'info' : 'destructive';
    const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
    return (
      <div className="mt-1 flex items-center gap-1">
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="min-w-0" title="Direct-filing approval — click for details">
              <Badge variant={variant} className="cursor-pointer truncate px-1.5 text-[10px] font-medium">{label}</Badge>
            </button>
          </PopoverTrigger>
          <PopoverContent side="left" className="w-[300px] space-y-1.5 p-3 text-xs">
            <p className="font-medium text-foreground">Not pushed through GST Keeper</p>
            <p className="text-muted-foreground">
              This {record.return_type} cannot be pulled from the portal (and so marked Filed) until a Firm Admin approves a direct-filing request.
            </p>
            {current && current.status !== 'approved' && (
              <div className="space-y-1 border-t pt-1.5">
                <p>
                  <span className="font-medium">{current.status === 'pending' ? 'Requested' : 'Rejected'}</span>
                  {current.status === 'pending'
                    ? ` by ${current.requested_by ? approvalUserNames[current.requested_by] || 'Unknown' : 'Unknown'}, ${when(current.requested_at)}`
                    : ` by ${current.decided_by ? approvalUserNames[current.decided_by] || 'Unknown' : 'Unknown'}, ${when(current.decided_at)}`}
                </p>
                <p className="whitespace-pre-wrap text-muted-foreground">Reason: {current.reason}</p>
                {current.status === 'rejected' && current.decision_note && (
                  <p className="whitespace-pre-wrap text-foreground">Firm Admin's note: {current.decision_note}</p>
                )}
              </div>
            )}
            <Button size="sm" variant="outline" className={cn(WS_BTN, 'w-full')} onClick={() => openDirectFilingDialog(record, { fromFiled: true })}>
              {action}
            </Button>
          </PopoverContent>
        </Popover>
        {state !== 'pending' && (
          <button
            type="button"
            className="shrink-0 text-[10px] text-primary underline-offset-2 hover:underline"
            onClick={() => openDirectFilingDialog(record, { fromFiled: true })}
            title="Explain what happened and send it to the Firm Admin"
          >
            {action}
          </button>
        )}
      </div>
    );
  };


  if (isLoading) {
    return (
      <div className={WS_PAGE}>
        <Card>
          <CardContent className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading filing status…
          </CardContent>
        </Card>
      </div>
    );
  }

  // Generate months for selector based on client registration dates
  const generateMonths = () => {
    const monthsSet = new Set<string>();
    const now = new Date();
    
    // Add default 24 months
    for (let i = 0; i < 24; i++) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const value = `${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
      monthsSet.add(value);
    }
    
    // Add months from client registration dates (including future months up to 12 months ahead)
    clients.forEach(client => {
      if (client.registration_date) {
        const regDate = new Date(client.registration_date);
        const futureLimit = new Date(now.getFullYear(), now.getMonth() + 12, 1);
        let currentDate = new Date(regDate.getFullYear(), regDate.getMonth(), 1);
        
        while (currentDate <= futureLimit) {
          const value = `${String(currentDate.getMonth() + 1).padStart(2, '0')}/${currentDate.getFullYear()}`;
          monthsSet.add(value);
          currentDate.setMonth(currentDate.getMonth() + 1);
        }
      }
    });
    
    // Convert to array and sort descending
    const months = Array.from(monthsSet).map(value => {
      const [month, year] = value.split('/').map(Number);
      const date = new Date(year, month - 1, 1);
      return {
        value,
        label: date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
        sortKey: year * 12 + month
      };
    });
    
    return months.sort((a, b) => b.sortKey - a.sortKey).map(({ value, label }) => ({ value, label }));
  };

  const months = generateMonths();

  // Every tab's rows, built once per render (the tab strip shows their counts).
  const recordsByTab: Record<string, FilingRecord[]> = Object.fromEntries(
    FILING_TABS.map(t => [t.value, generateAllFilingRecords(t.type)]),
  );
  // Headline tiles: the open tab's rows under every filter except status, so
  // the status tiles can double as the status filter without zeroing each other.
  const tabRowsInView = applyFilters(recordsByTab[selectedTab] || [], { ignoreStatus: true });
  const stats = {
    total: tabRowsInView.length,
    filed: tabRowsInView.filter(r => r.status === 'Filed').length,
    pending: tabRowsInView.filter(r => PENDING_FILING_STATUSES.includes(r.status) && !filedTwinOf(r)).length,
    mismatch: tabRowsInView.filter(r => r.status === 'Mismatch in Data').length,
    dataPending: tabRowsInView.filter(r => r.status === 'Data Pending').length,
    locked: tabRowsInView.filter(r => r.is_locked).length,
  };
  const statusFilterIs = (set: readonly FilingStatusType[]) =>
    selectedStatuses.length === set.length && set.every(st => selectedStatuses.includes(st));
  const toggleStatusTile = (set: readonly FilingStatusType[]) =>
    setSelectedStatuses(statusFilterIs(set) ? [] : [...set]);
  const activeFilterCount = [
    clientNameFilter,
    selectedAccountants.length,
    selectedTargetDates.length,
    selectedStatuses.length,
    selectedFrequencies.length,
    selectedRemarks.length,
  ].filter(Boolean).length;
  const currentTabLabel = FILING_TABS.find(t => t.value === selectedTab)?.type ?? '';

  // Pull every return in view that still needs it: not Filed, Filed but
  // never pulled, or pulled without a checked PDF or a portal filing date;
  // never one unlocked for correction (its own Pull files it again). Returns
  // held back by the direct-filing rule are counted and named, not pulled.
  const tabHasPull = hasPortalPull(currentTabLabel);
  const pullInView = () => {
    if (!tabHasPull) { toast.info(noPullTabText(currentTabLabel)); return; }
    const inView = applyFilters(recordsByTab[selectedTab] || []).filter((r) => hasPortalPull(r.return_type) && !filedTwinOf(r));
    const wanted = inView.filter((r) => wantedInBulkPull(r));
    const rows = wanted.filter((r) => pullable(r));
    const heldBack = wanted.length - rows.length;
    const byHand = inView.filter((r) => r.status === 'Filed' && r.filed_source === 'manual').length;
    if (!rows.length) { toast.info(bulkPullNothingText(heldBack, byHand), { duration: heldBack || byHand ? 10000 : 4000 }); return; }
    const clientsN = new Set(rows.map((r) => r.client_id)).size;
    if (!window.confirm(`Pull ${rows.length} return${rows.length === 1 ? '' : 's'} of ${clientsN} client${clientsN === 1 ? '' : 's'} from the GST portal? A portal tab opens; type each client's CAPTCHA there.`
      + (heldBack ? ` ${heldBack} return${heldBack === 1 ? ' is' : 's are'} left out: not pushed through GST Keeper, so the Firm Admin approves the direct filing first.` : ''))) return;
    startPull(rows, 'the returns in view');
  };

  const clearAllFilters = () => {
    setClientNameFilter('');
    setSelectedAccountants([]);
    setSelectedTargetDates([]);
    setSelectedStatuses([]);
    setSelectedFrequencies([]);
    setSelectedRemarks([]);
  };

  // v3 tiles: the status tiles double as the status filter.
  const tiles: KpiItem[] = [
    {
      key: 'all', label: `${currentTabLabel} returns in view`, value: stats.total,
      hint: [
        activeFilterCount ? `${activeFilterCount} filter${activeFilterCount === 1 ? '' : 's'} on` : 'No filters',
        stats.locked ? `${stats.locked} locked` : null,
      ].filter(Boolean).join(' · '),
    },
    { key: 'filed', label: 'Filed', value: stats.filed, hint: stats.total ? `${Math.round((stats.filed / stats.total) * 100)}% of returns in view` : '—', tone: stats.filed ? 'ok' : 'neutral' },
    { key: 'pending', label: 'Pending', value: stats.pending, hint: 'Every status short of Filed', tone: stats.pending ? 'warn' : 'ok' },
    { key: 'data_pending', label: 'Data pending', value: stats.dataPending, hint: 'Waiting on the client', tone: stats.dataPending ? 'warn' : 'neutral' },
    { key: 'mismatch', label: 'Mismatch in data', value: stats.mismatch, hint: 'Needs a look before filing', tone: stats.mismatch ? 'error' : 'neutral' },
  ];
  const TILE_STATUSES: Record<string, readonly FilingStatusType[]> = {
    filed: FILED_STATUSES, pending: PENDING_FILING_STATUSES, data_pending: DATA_PENDING_STATUSES, mismatch: MISMATCH_STATUSES,
  };
  const activeTile = selectedStatuses.length === 0
    ? 'all'
    : (Object.keys(TILE_STATUSES).find((k) => statusFilterIs(TILE_STATUSES[k])) ?? null);

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Filing Status"
        subtitle="Every client, by return"
        icon={<ClipboardCheck />}
      />

      {/* v3: period and accountant share one bar with the page's actions (Pull filed returns is the one primary). */}
      <ContextBar
        pickers={
          <>
            <Select value={selectedMonth} onValueChange={setSelectedMonth}>
              <SelectTrigger className={cn(WS_CONTROL, 'w-[9.5rem]')} aria-label="Return period">
                <span className="mr-1 text-muted-foreground">Period</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {months.map((month) => (
                  <SelectItem key={month.value} value={month.value}>
                    {month.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Accountant filter — Excel-style multi-select with search + Select All */}
            <div className="w-56 min-w-0" aria-label="Accountant">
              <MultiSelectPopover
                options={accountantOptions.map(opt => ({ value: opt.name, label: `${opt.name} (${opt.count})` }))}
                selectedValues={selectedAccountants}
                onSelectionChange={setSelectedAccountants}
                placeholder={`All accountants (${clients.length})`}
                className="w-full"
                contentClassName="w-72"
                searchable
                showSelectAll
                searchPlaceholder="Search accountant..."
              />
            </div>
          </>
        }
        chips={lateFilingsFilter ? (
          <Badge variant="warning" className="gap-1 px-1.5 text-[10px] font-medium">
            Late filings only — filed after the due date
            <button
              type="button"
              onClick={() => setLateFilingsFilter(false)}
              className="-mr-0.5 rounded-sm hover:bg-foreground/10"
              aria-label="Show all filings"
              title="Show all filings"
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        ) : undefined}
        actions={
          <>
            <ChangeHistoryButton page="filing" month={selectedMonth} />
            <Button
              variant="outline"
              size="sm"
              className={WS_BTN}
              onClick={handleExportPDF}
              disabled={!canExportData()}
              title={canExportData() ? undefined : 'Needs the Export data permission — ask a GST Manager to add it to your position'}
            >
              <Download className="h-3.5 w-3.5" />
              Export PDF
            </Button>
            <Button
              size="sm"
              className={WS_BTN}
              onClick={pullInView}
              disabled={!canEditFilingStatus() || pendingCount > 0 || !tabHasPull}
              title={!tabHasPull
                ? noPullTabText(currentTabLabel)
                : extOutdated
                  ? `Update the GST Keeper extension to ${MIN_EXTENSION_VERSION} or later to pull filed returns`
                  : 'Pull from the GST portal every return in view that is not Filed, was Filed by hand before 21 Oct 2026 and never pulled, or was pulled without a checked PDF or the portal\'s filing date. Returns attached by hand are left out; Pull on a row checks one.'}
            >
              {pendingCount ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
              Pull filed returns{pendingCount ? ` (${pendingCount} running)` : ''}
            </Button>
          </>
        }
      />

      {/* Headline tiles for the open tab; the status tiles double as the status filter. */}
      <KpiStrip
        items={tiles}
        activeKey={activeTile}
        onSelect={(key) => {
          if (!key || key === 'all') { setSelectedStatuses([]); return; }
          toggleStatusTile(TILE_STATUSES[key]);
        }}
      />

      <InfoBanner
        lead="Filed comes only from the portal pull."
        action={
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="inline-flex items-center gap-1 underline">
                <Info className="h-3.5 w-3.5" /> How filing is recorded
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-96 text-xs leading-relaxed">
              GSTR-1 and GSTR-3B are marked Filed only from the GST portal: Pull reads the ARN, the filing date and the return PDF through the extension (one return, all of a client's, or every return in view with Pull filed returns). The PDF is kept only when it is the filed return showing its ARN. When a pull cannot be done, the Firm Admin can allow one manual upload for that return, with a reason; it shows as manual. GSTR-1 (IFF), GSTR-3B (Q), GSTR-6 and GSTR-7 can be pulled, and can still be attached by hand until their pull is proven; CMP-08 and ITC-04 have no pull yet. A PDF or date no pull checked says so. Remarks save when you leave the box.
            </PopoverContent>
          </Popover>
        }
      >
        Pull reads the ARN, filing date and PDF through the extension.
      </InfoBanner>

      {/* The two exception panels side by side (v3). */}
      {((canAllowManual || conflicts.length > 0 || allowances.length > 0) || canDecideDirect) && (
        <div className="grid items-start gap-3 lg:grid-cols-2 [&>*]:min-w-0">
          {(canAllowManual || conflicts.length > 0 || allowances.length > 0) && (
            <FilingExceptionsPanel
              periodMonth={selectedMonth}
              canDecideConflicts={canDecideConflicts}
              canAllowManual={canAllowManual}
              userId={user?.id ?? null}
              clientNames={clientNameMap}
              userNames={userNames}
              allowances={allowances}
              conflicts={conflicts}
              onChanged={refreshSoon}
            />
          )}

          {canDecideDirect && (
            <DirectFilingApprovalsPanel
              userId={user?.id ?? null}
              clientNames={clientNameMap}
              refreshKey={approvalsPanelKey}
              onDecided={() => { void fetchDirectApprovals(); }}
            />
          )}
        </div>
      )}

      {/* Return type tabs, search and the clear button on the table card (v3). Status, frequency, target and remarks filter from the column headers. */}
      <Tabs value={selectedTab} onValueChange={setSelectedTab}>
        <TableCard
          tabs={
            <TabsList className={TAB_LIST_CLASS} aria-label="Return type">
              {FILING_TABS.map(t => (
                <TabsTrigger key={t.value} value={t.value} className={TAB_TRIGGER_CLASS}>
                  {t.type}
                  <span className="tabular-nums text-muted-foreground">{recordsByTab[t.value].length}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          }
          search={{ value: clientNameFilter, onChange: setClientNameFilter, placeholder: 'Search client', width: 220 }}
          filters={
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2 text-xs"
              disabled={!activeFilterCount}
              onClick={clearAllFilters}
            >
              <X className="h-3.5 w-3.5" /> Clear filters
            </Button>
          }
        >
          {FILING_TABS.map(t => (
            <TabsContent key={t.value} value={t.value} className="mt-0">
              <FilingTable
                records={recordsByTab[t.value]}
                rows={applyFilters(recordsByTab[t.value])}
                returnType={t.type}
                contextFor={contextFor}
                userNames={userNames}
                allStatuses={allStatuses}
                selectedStatuses={selectedStatuses}
                toggleStatus={toggleStatus}
                clearStatuses={() => setSelectedStatuses([])}
                selectedFrequencies={selectedFrequencies}
                toggleFrequency={toggleFrequency}
                clearFrequencies={() => setSelectedFrequencies([])}
                selectedTargetDates={selectedTargetDates}
                toggleTargetDate={toggleTargetDate}
                clearTargetDates={() => setSelectedTargetDates([])}
                selectedRemarks={selectedRemarks}
                toggleRemark={toggleRemark}
                clearRemarks={() => setSelectedRemarks([])}
                canUnlockSheets={canUnlockSheets()}
                canEditFilingStatus={canEditFilingStatus()}
                canAllowManual={canAllowManual}
                canUnfile={canUnfile}
                extReady={extReady}
                extOutdated={extOutdated}
                pullRunning={pendingCount > 0}
                gstr1DataClientIds={gstr1DataClientIds}
                gstr1IsNilByClient={gstr1IsNilByClient}
                retryingCarryForwardId={retryingCarryForwardId}
                everFiled={everFiled}
                carryGaps={carryGaps}
                canChangePriorBooks={can('carry_rerun') && can('reopen_filed_month')}
                directFilingBadge={renderDirectFilingBadge}
                onStatusChange={(r, s) => { void handleStatusChange(r, s); }}
                onRemarksChange={handleRemarksChange}
                onRetryCarryForward={(r) => { void handleRetryCarryForward(r); }}
                onReopenFiled={(r) => { void handleReopenFiled(r); }}
                onUnlock={(r) => { void handleUnlock(r); }}
                onPull={pullOne}
                onPullClient={pullClient}
                onAttach={openAttach}
                onAllowManual={allowManual}
                onUnfile={unfile}
                onOpenFiling={openFilingOnPortal}
              />
            </TabsContent>
          ))}
        </TableCard>
      </Tabs>

      <RequestDirectFilingDialog
        target={directFilingTarget}
        onClose={() => setDirectFilingTarget(null)}
        canDecide={canDecideDirect}
        userId={user?.id ?? null}
        userNames={approvalUserNames}
        onDone={(approval, approved) => {
          const t = directFilingTarget;
          setDirectFilingTarget(null);
          setDirectApprovals((prev) => [approval, ...prev.filter((a) => a.id !== approval.id)]);
          void fetchDirectApprovals();
          setApprovalsPanelKey((k) => k + 1);
          // Approved from Pull: the pull goes ahead.
          if (approved && t?.fromFiled) startPull([t.record], `${t.record.return_type} ${t.record.period_month}`);
        }}
      />

      <ManualAttachDialog
        target={attachTarget}
        userId={user?.id ?? null}
        onClose={() => setAttachTarget(null)}
        onDone={() => {
          const t = attachTarget;
          setAttachTarget(null);
          refreshSoon();
          // Filed by this attach (not a PDF added to a row already Filed): what
          // the database carried into the next month with it (docs §13).
          const before = t && filingRecords.find((r) => r.client_id === t.clientId && r.return_type === t.returnType && (r.period_month || selectedMonth) === t.periodMonth);
          if (t && before?.status !== 'Filed') void reportFilingCarry(t.clientId, t.returnType, t.periodMonth);
        }}
      />

      <ReasonDialog spec={reasonSpec} onClose={() => setReasonSpec(null)} />
    </div>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const FilingStatusPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <FilingStatusPhone /> : <FilingStatusDesktop />;
};

export default FilingStatusPage;

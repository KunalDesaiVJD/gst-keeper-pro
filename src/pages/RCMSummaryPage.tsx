import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useDevice } from '@/lib/device';
import RcmPhone from '@/pages/phone/monthly/RcmPhone';
import { Badge } from '@/components/gstr9/badge';
import { ContextBar, KpiStrip, MoreMenu, NextStepCard, SaveStamp, TableCard } from '@/components/page';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Calculator, ChevronDown, Download, FileSpreadsheet, FileText, Save, Loader2, Lock, Settings, Unlock, History, Trash2, Receipt } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import ClearDataDialog from '@/components/dialogs/ClearDataDialog';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import RCMTable from '@/components/rcm/RCMTable';
import AddMasterDialog from '@/components/rcm/AddMasterDialog';
import { exportRCMToExcel } from '@/utils/rcmExcelExport';
import { exportRCMToPDF } from '@/utils/rcmPdfExport';
import GSTPortalLink from '@/components/clients/GSTPortalLink';
import GenericVersionHistoryDialog, { GenericVersion } from '@/components/dialogs/GenericVersionHistoryDialog';
import * as XLSX from 'xlsx';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { EditConflicts, type EditConflict } from '@/components/live/EditConflicts';
import { doubledHeads, mergeRcm, planRcm, rcmConflictRows, rcmUnsaved, takeRcm, type RcmBase, type RcmSheetRow } from '@/lib/rcmSheet';
import { readRcm, snapshotRcm, writeRcm } from '@/lib/rcmWrites';

interface Client {
  id: string;
  name: string;
  gstin: string;
  registration_type?: string;
}

interface RCMMaster {
  id: string;
  expense_name: string;
  rate: string;
  supply_type: string;
}

type RCMDataRow = RcmSheetRow;

/** The grid: what is on screen, the year as last read, and the figures waiting for a choice. */
interface Grid { rows: RCMDataRow[]; base: RcmBase; open: ReadonlySet<string> }
const EMPTY_GRID: Grid = { rows: [], base: { rows: [], refs: new Map() }, open: new Set() };

const MONTHS_ORDER = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
const QUARTER_END_MONTHS = ['Jun', 'Sep', 'Dec', 'Mar']; // Q1 ends Jun, Q2 ends Sep, Q3 ends Dec, Q4 ends Mar

const generateFinancialYears = (): string[] => {
  const currentYear = new Date().getFullYear();
  const currentMonth = new Date().getMonth();
  const currentFY = currentMonth < 3 ? currentYear - 1 : currentYear;
  
  const years: string[] = [];
  for (let i = -2; i <= 3; i++) {
    const startYear = currentFY + i;
    const endYear = startYear + 1;
    years.push(`${startYear}-${String(endYear).slice(-2)}`);
  }
  return years;
};

const generateMonthsForFY = (financialYear: string, isQuarterlyClient: boolean = false): string[] => {
  const [startYear] = financialYear.split('-').map((y) => parseInt(y));
  const fullStartYear = startYear < 100 ? 2000 + startYear : startYear;
  const endYear = fullStartYear + 1;
  
  const monthsToUse = isQuarterlyClient ? QUARTER_END_MONTHS : MONTHS_ORDER;
  
  return monthsToUse.map((m) => {
    // Determine year based on month position in FY
    const idx = MONTHS_ORDER.indexOf(m);
    const year = idx < 9 ? fullStartYear : endYear;
    return `${m}-${String(year).slice(-2)}`;
  });
};

// Convert month format "Apr-25" to "04/2025" for filing_status
const convertToFilingMonth = (month: string): string => {
  const monthMap: { [key: string]: string } = {
    'Jan': '01', 'Feb': '02', 'Mar': '03', 'Apr': '04',
    'May': '05', 'Jun': '06', 'Jul': '07', 'Aug': '08',
    'Sep': '09', 'Oct': '10', 'Nov': '11', 'Dec': '12'
  };
  
  const [monthName, yearShort] = month.split('-');
  const monthNum = monthMap[monthName] || '01';
  const fullYear = parseInt(yearShort) < 50 ? 2000 + parseInt(yearShort) : 1900 + parseInt(yearShort);
  
  return `${monthNum}/${fullYear}`;
};

const RCMSummaryDesktop: React.FC = () => {
  const { user, can, isStaffRole, canUnlockSheets, canExportData, canClearData, canViewVersionHistory } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const navigate = useNavigate();
  const [clients, setClients] = useState<Client[]>([]);
  const selectedClient = selectedClientId;
  const setSelectedClient = setSelectedClientId;
  const [selectedClientData, setSelectedClientData] = useState<Client | null>(null);
  const [financialYear, setFinancialYear] = useState<string>('');
  const [financialYears] = useState<string[]>(generateFinancialYears());
  const [months, setMonths] = useState<string[]>([]);
  const [masters, setMasters] = useState<RCMMaster[]>([]);
  const [grid, setGrid] = useState<Grid>(EMPTY_GRID);
  const gridRef = useRef(grid);
  const putGrid = useCallback((next: Partial<Grid>) => { gridRef.current = { ...gridRef.current, ...next }; setGrid(gridRef.current); }, []);
  const data = grid.rows;
  const loadedKey = useRef('');
  const loadSeq = useRef(0);
  const savingRef = useRef(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const hasChanges = useMemo(() => rcmUnsaved(grid.base, grid.rows), [grid]);
  const [filedMonths, setFiledMonths] = useState<Set<string>>(new Set());
  // Months unlocked on this screen, for the client shown ("client|month").
  const [unlockedHere, setUnlockedHere] = useState<Set<string>>(new Set());
  const lockedMonths = useMemo(() => new Set([...filedMonths].filter((m) => !unlockedHere.has(`${selectedClient}|${m}`))), [filedMonths, unlockedHere, selectedClient]);
  const [showAddMaster, setShowAddMaster] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [versions, setVersions] = useState<GenericVersion[]>([]);
  const [lastSavedBy, setLastSavedBy] = useState<{ name: string; role: string; time: string; version: number } | null>(null);
  const [showClearData, setShowClearData] = useState(false);

  const isStaff = isStaffRole();
  const canUnlock = canUnlockSheets();
  const canViewVersions = canViewVersionHistory();

  // Check if all months are locked
  const allMonthsLocked = months.length > 0 && months.every(m => lockedMonths.has(m));
  // The Firm Admin may edit filed months too (firm's decision, 13 Oct 2026).
  const canEditLocked = can('edit_locked_sheets');
  const editAllLocked = (allMonthsLocked && !canEditLocked) || (isStaff && !can('edit_rcm_summary'));

  // Set default financial year
  useEffect(() => {
    const currentYear = new Date().getFullYear();
    const currentMonth = new Date().getMonth();
    const currentFY = currentMonth < 3 ? currentYear - 1 : currentYear;
    const defaultFY = `${currentFY}-${String(currentFY + 1).slice(-2)}`;
    setFinancialYear(defaultFY);
  }, []);

  // Check if client requires quarterly months only (IFF or Composition)
  const isQuarterlyClient = selectedClientData?.registration_type === 'IFF' || selectedClientData?.registration_type === 'Composition';

  // Update months when FY or client changes
  useEffect(() => {
    if (financialYear) {
      setMonths(generateMonthsForFY(financialYear, isQuarterlyClient));
    }
  }, [financialYear, isQuarterlyClient]);

  // Fetch clients
  const fetchClients = useCallback(async (quiet = false) => {
    let query = supabase
      .from('clients')
      .select('id, name, gstin, registration_type')
      .order('name');

    // For client users, match by their client id
    if (user && !isStaff) {
      query = query.eq('id', user.id);
    }

    const { data, error } = await query;

    if (error) {
      if (quiet) throw error;
      toast.error('Failed to fetch clients');
      return;
    }

    setClients(data || []);

    if (!isStaff && data && data.length > 0 && !selectedClient) {
      setSelectedClient(data[0].id);
    }
  }, [isStaff, user, selectedClient, setSelectedClient]);
  useEffect(() => { void fetchClients(); }, [fetchClients]);

  // Update selected client data
  useEffect(() => {
    const client = clients.find((c) => c.id === selectedClient);
    setSelectedClientData(client || null);
  }, [selectedClient, clients]);

  // Fetch masters
  const fetchMasters = useCallback(async (quiet = false) => {
    const { data, error } = await supabase
      .from('rcm_masters')
      .select('*')
      .eq('is_active', true)
      .order('expense_name');

    if (error) {
      if (quiet) throw error;
      toast.error('Failed to fetch masters');
      return;
    }

    setMasters(data || []);
  }, []);

  useEffect(() => {
    fetchMasters();
  }, [fetchMasters]);

  // Fetch locked months from filing_status (when GSTR-3B or GSTR-3B (Q) is Filed)
  const lockSeq = useRef(0);
  const fetchLockedMonths = useCallback(async (quiet = false) => {
    const seq = ++lockSeq.current;
    if (!selectedClient || !months.length) return;

    const filingMonths = months.map(m => convertToFilingMonth(m));
    
    // Check for both GSTR-3B and GSTR-3B (Q)
    const { data: filingData, error } = await supabase
      .from('filing_status')
      .select('period_month, status, return_type')
      .eq('client_id', selectedClient)
      .in('return_type', ['GSTR-3B', 'GSTR-3B (Q)'])
      .in('period_month', filingMonths);

    if (seq !== lockSeq.current) return;
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching filing status:', error);
      return;
    }

    // Create a set of locked months (where GSTR-3B or GSTR-3B (Q) is Filed)
    const locked = new Set<string>();
    (filingData || []).forEach(filing => {
      if (filing.status === 'Filed') {
        // Convert back from "04/2025" to "Apr-25"
        const [monthNum, year] = filing.period_month.split('/');
        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const monthName = monthNames[parseInt(monthNum) - 1];
        const shortYear = year.slice(-2);
        const formattedMonth = `${monthName}-${shortYear}`;
        locked.add(formattedMonth);
      }
    });

    setFiledMonths(locked);
  }, [selectedClient, months]);

  useEffect(() => {
    fetchLockedMonths();
  }, [fetchLockedMonths]);

  // The year as saved. The first read of a client and year fills the grid; a
  // later one is joined with what is typed here (src/lib/rcmSheet.ts).
  const fetchData = useCallback(async (o: { quiet?: boolean; fresh?: boolean } = {}): Promise<{ changed: boolean; conflicts: boolean } | null> => {
    if (!selectedClient || !financialYear) return null;
    const seq = ++loadSeq.current;
    if (!o.quiet) setIsLoading(true);
    try {
      const read = await readRcm(selectedClient, financialYear);
      if (seq !== loadSeq.current) return null; // a later read answers
      const key = `${selectedClient}|${financialYear}`;
      if (o.fresh || loadedKey.current !== key) {
        loadedKey.current = key;
        putGrid({ rows: read.rows, base: read, open: new Set() });
        return { changed: false, conflicts: false };
      }
      const m = mergeRcm(gridRef.current.base, gridRef.current.rows, read, gridRef.current.open);
      putGrid({ rows: m.rows, base: read, open: m.conflicts });
      return { changed: m.changed, conflicts: m.conflicts.size > 0 };
    } catch (error) {
      if (o.quiet) throw error;
      toast.error((error as Error).message || 'Failed to fetch RCM data');
      return null;
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
  }, [selectedClient, financialYear, putGrid]);

  useEffect(() => {
    void fetchData({ fresh: true });
  }, [fetchData]);

  // Fetch versions for RCM Summary
  const versionSeq = useRef(0);
  const fetchVersions = useCallback(async () => {
    const seq = ++versionSeq.current;
    if (!selectedClient || !financialYear) {
      setVersions([]);
      return;
    }

    try {
      const { data: versionsData, error } = await supabase
        .from('rcm_versions')
        .select('*')
        .eq('client_id', selectedClient)
        .eq('financial_year', financialYear)
        .order('version_number', { ascending: false });

      if (error) throw error;

      // Fetch user names for audit trail
      const userIds = [...new Set((versionsData || []).map(v => v.updated_by).filter(Boolean))];
      let userMap: Record<string, { name: string; role: string }> = {};
      
      if (userIds.length > 0) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('user_id, first_name')
          .in('user_id', userIds);
        
        const { data: roles } = await supabase
          .from('user_roles')
          .select('user_id, role')
          .in('user_id', userIds);

        (profiles || []).forEach(p => {
          userMap[p.user_id] = { name: p.first_name, role: '' };
        });
        (roles || []).forEach(r => {
          if (userMap[r.user_id]) {
            userMap[r.user_id].role = r.role;
          }
        });
      }

      const formattedVersions: GenericVersion[] = (versionsData || []).map(v => ({
        id: v.id,
        versionNumber: v.version_number || 1,
        versionData: v.version_data,
        updatedBy: userMap[v.updated_by]?.name || 'Unknown',
        updatedByRole: userMap[v.updated_by]?.role || '',
        updatedAt: v.updated_at,
        isCurrent: v.is_current || false,
        actionType: v.action_type || 'SAVE',
        restoredFromVersionId: v.restored_from_version_id,
      }));

      if (seq !== versionSeq.current) return;
      setVersions(formattedVersions);
      
      // Set last saved by from latest version
      if (formattedVersions.length > 0) {
        const latest = formattedVersions[0];
        setLastSavedBy({
          name: latest.updatedBy,
          role: latest.updatedByRole || '',
          time: latest.updatedAt,
          version: latest.versionNumber,
        });
      } else {
        setLastSavedBy(null);
      }
    } catch (error) {
      console.error('Error fetching RCM versions:', error);
    }
  }, [selectedClient, financialYear]);

  useEffect(() => {
    if (selectedClient && financialYear) {
      fetchVersions();
    }
  }, [selectedClient, financialYear, fetchVersions]);

  // Another person's change to this year, its filed months or the masters.
  useLiveChanges(['rcm_data', 'rcm_versions', 'rcm_masters', 'filing_status', 'clients'], { clientId: selectedClient, fy: financialYear }, async (e) => {
    if (savingRef.current) throw new Error('RCM Summary is being saved; read again after it.');
    const [r] = await Promise.all([
      touched(e, 'rcm_data') ? fetchData({ quiet: true }) : null,
      touched(e, 'rcm_versions', 'rcm_data') ? fetchVersions() : null,
      touched(e, 'rcm_masters') ? fetchMasters(true) : null,
      touched(e, 'filing_status') ? fetchLockedMonths(true) : null,
      touched(e, 'clients') ? fetchClients(true) : null,
    ]);
    if (r?.changed && !r.conflicts) noteLiveUpdate(only(e, 'rcm_data'), 'RCM Summary');
  });

  const conflicts = useMemo<EditConflict[]>(() => rcmConflictRows(grid.rows, grid.base, grid.open).map((c) => ({
    key: c.key,
    title: `${c.head}, ${c.month}`,
    fields: [{ label: 'Taxable value', mine: c.mine.toLocaleString('en-IN'), theirs: c.theirs.toLocaleString('en-IN') }],
  })), [grid]);
  const settle = (key: string, mine: boolean) => {
    const { rows, base, open } = gridRef.current;
    putGrid({ rows: mine ? rows : takeRcm(rows, base, key), open: new Set([...open].filter((k) => k !== key)) });
  };

  const handleDataChange = (newData: RCMDataRow[]) => {
    putGrid({ rows: newData });
  };

  /** Writes the difference between what was read and `rows`, then reads the year back and keeps its version. */
  const writeAndSnapshot = async (rows: readonly RCMDataRow[], base: RcmBase, version: { action: 'SAVE' | 'RESTORE'; restoredFrom?: string }) => {
    const who = { clientId: selectedClient, fy: financialYear, userId: user?.id ?? null };
    const stale = await writeRcm({ ...who, locked: lockedMonths }, planRcm(base, rows));
    try {
      await snapshotRcm({ ...who, ...version }, (await readRcm(selectedClient, financialYear)).rows);
    } catch (versionError) {
      console.error('Error saving version:', versionError);
    }
    return stale;
  };

  const handleSave = async () => {
    if (!selectedClient || !financialYear) {
      toast.error('Please select a client and financial year');
      return;
    }
    const doubled = doubledHeads(gridRef.current.rows);
    if (doubled.length) {
      toast.error(`${doubled.join(', ')} is entered on more than one line. Put its figures on one line, then save.`);
      return;
    }

    setIsSaving(true);
    savingRef.current = true;
    try {
      // What others saved meanwhile comes in first; a figure both changed waits for a choice.
      const r = await fetchData({ quiet: true });
      if (!r) return; // another client or year was opened
      if (gridRef.current.open.size) {
        toast.warning('Nothing was saved yet: someone else changed a figure you are editing. Choose which value to keep above the table, then save.');
        return;
      }
      const stale = await writeAndSnapshot(gridRef.current.rows, gridRef.current.base, { action: 'SAVE' });
      await fetchData({ quiet: true });
      void fetchVersions();
      if (stale) toast.warning(`${stale} figure(s) were changed by someone else at the same moment and were not saved. Check them and save again.`);
      else toast.success('RCM data saved successfully');
    } catch (error) {
      toast.error((error as Error).message || 'Failed to save RCM data');
      // Part of it may be saved: read what the database holds, typing kept.
      await fetchData({ quiet: true }).catch(() => undefined);
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleUnlockMonth = async (month: string) => {
    if (!canUnlock) {
      toast.error('You do not have permission to unlock months');
      return;
    }

    const filingMonth = convertToFilingMonth(month);

    try {
      // Update the filing_status to not be Filed (reset to Prepared)
      const { error } = await supabase
        .from('rcm_data')
        .update({ is_locked: false })
        .eq('client_id', selectedClient)
        .eq('financial_year', financialYear)
        .eq('month', month);

      if (error) throw error;

      setUnlockedHere(prev => new Set(prev).add(`${selectedClient}|${month}`));

      toast.success(`${month} unlocked successfully`);
    } catch (error: any) {
      toast.error('Failed to unlock month: ' + error.message);
    }
  };

  const handleExportExcel = () => {
    if (!canExportData()) { toast.error('Needs the Export data permission — ask a GST Manager to add it to your position'); return; }
    if (!selectedClientData) {
      toast.error('Please select a client');
      return;
    }
    exportRCMToExcel(selectedClientData.name, financialYear, data, months);
    toast.success('Excel exported successfully');
  };

  const handleExportPDF = () => {
    if (!canExportData()) { toast.error('Needs the Export data permission — ask a GST Manager to add it to your position'); return; }
    if (!selectedClientData) {
      toast.error('Please select a client');
      return;
    }
    exportRCMToPDF(selectedClientData.name, selectedClientData.gstin, financialYear, data, months);
    toast.success('PDF exported successfully');
  };

  // Version restore handler
  const handleRestoreVersion = async (version: GenericVersion) => {
    if (!selectedClient || !financialYear) return;

    try {
      const versionData = version.versionData as { rcmData: RCMDataRow[] };
      if (!versionData?.rcmData) {
        toast.error('Invalid version data');
        return;
      }

      // Written against the year as it is now, so an error on the way never empties it.
      const stale = await writeAndSnapshot(versionData.rcmData, await readRcm(selectedClient, financialYear), { action: 'RESTORE', restoredFrom: version.id });
      if (stale) toast.warning(`${stale} figure(s) were changed by someone else while restoring and were left as they are.`);
      toast.success(`Restored to version ${version.versionNumber}`);
      void fetchData({ fresh: true });
      fetchVersions();
      setShowVersionHistory(false);
    } catch (error: any) {
      console.error('Error restoring version:', error);
      toast.error('Failed to restore version');
    }
  };

  // Version download handler
  const handleDownloadVersion = (version: GenericVersion) => {
    try {
      const versionData = version.versionData as { rcmData: RCMDataRow[] };
      if (!versionData?.rcmData) {
        toast.error('Invalid version data');
        return;
      }

      const workbook = XLSX.utils.book_new();
      
      // Create sheet data
      const sheetData = [
        [`RCM Summary - Version ${version.versionNumber}`],
        [`Client: ${selectedClientData?.name || ''}`, '', '', '', `FY: ${financialYear}`],
        [`Saved: ${new Date(version.updatedAt).toLocaleString()}`, '', '', '', `By: ${version.updatedBy}`],
        [],
        ['Particulars', 'Rate', ...months, 'Total'],
      ];

      for (const row of versionData.rcmData) {
        const total = Object.values(row.monthlyValues).reduce((sum, val) => sum + (val || 0), 0);
        sheetData.push([
          row.particulars,
          row.rate,
          ...months.map(m => row.monthlyValues[m] || 0),
          total,
        ] as any);
      }

      const sheet = XLSX.utils.aoa_to_sheet(sheetData);
      XLSX.utils.book_append_sheet(workbook, sheet, 'RCM Data');

      const fileName = `RCM_Version_${version.versionNumber}_${selectedClientData?.name?.replace(/\s+/g, '_')}_${financialYear}.xlsx`;
      XLSX.writeFile(workbook, fileName);
      
      toast.success(`Downloaded version ${version.versionNumber}`);
    } catch (error) {
      console.error('Error downloading version:', error);
      toast.error('Failed to download version');
    }
  };

  // Headline figures — the same row sums the table's TOTAL row shows.
  const fyTaxableTotal = data.reduce(
    (sum, row) => sum + Object.values(row.monthlyValues).reduce((s, v) => s + (v || 0), 0),
    0,
  );
  const lockedInFy = months.filter(m => lockedMonths.has(m)).length;

  const exportBlockedReason = canExportData() ? undefined : 'Needs the Export data permission — ask a GST Manager to add it to your position';

  return (
    <div className={WS_PAGE}>
      {/* v3: one header row; pickers, save stamp and the sheet's actions share
          one context bar below. */}
      <PageHeader
        compact
        title="RCM Summary"
        subtitle="Reverse Charge Mechanism, month by month"
        icon={<Calculator />}
      />

      <ContextBar
        pickers={
          <>
            <label className="w-full min-w-0 space-y-0.5 sm:w-72">
              <span className={WS_FILTER_LABEL}>Client</span>
              <SearchableSelect
                options={clients.map((c) => ({
                  value: c.id,
                  label: c.name,
                  sublabel: c.gstin,
                }))}
                value={selectedClient}
                onValueChange={setSelectedClient}
                placeholder="Search client…"
                searchPlaceholder="Type to search clients..."
                emptyText="No clients found."
                disabled={!isStaff && clients.length <= 1}
                className={WS_CONTROL}
              />
            </label>
            <label className="w-32 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Financial year</span>
              <Select value={financialYear} onValueChange={setFinancialYear}>
                <SelectTrigger className={WS_CONTROL} aria-label="Financial year">
                  <SelectValue placeholder="Financial Year" />
                </SelectTrigger>
                <SelectContent>
                  {financialYears.map((fy) => (
                    <SelectItem key={fy} value={fy}>
                      {fy}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </>
        }
        chips={allMonthsLocked ? (
          <Badge variant="warning" className="gap-1 text-[10px] font-medium">
            <Lock className="h-3 w-3" />
            All periods locked
          </Badge>
        ) : undefined}
        stamp={lastSavedBy ? (
          <SaveStamp>
            Saved by <span className="font-medium text-foreground">{lastSavedBy.name}</span>
            {lastSavedBy.role && <> ({lastSavedBy.role})</>}
            {' '}· {new Date(lastSavedBy.time).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} {new Date(lastSavedBy.time).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
            {' '}· v{lastSavedBy.version}
          </SaveStamp>
        ) : undefined}
        actions={
          <>
            {canViewVersions && selectedClient && (
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setShowVersionHistory(true)} aria-label="Version history">
                <History className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">History</span>
              </Button>
            )}
            {/* Export PDF and Export Excel, one menu (v3). */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className={WS_BTN} title={exportBlockedReason}>
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Export</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px]">
                <DropdownMenuItem className="gap-2" onSelect={handleExportPDF} disabled={!canExportData()} title={exportBlockedReason}>
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  Export PDF
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2" onSelect={handleExportExcel} disabled={!canExportData()} title={exportBlockedReason}>
                  <FileSpreadsheet className="h-4 w-4 text-muted-foreground" />
                  Export Excel
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <MoreMenu
              items={[
                {
                  key: 'masters',
                  label: 'Manage Masters',
                  icon: <Settings />,
                  onSelect: () => navigate('/manage-masters'),
                  hidden: !isStaff,
                },
                {
                  key: 'clear',
                  label: 'Clear Data',
                  icon: <Trash2 />,
                  onSelect: () => setShowClearData(true),
                  destructive: true,
                  hidden: !(canClearData() && selectedClient),
                },
              ]}
            />
          </>
        }
      />

      {selectedClient && !isLoading && (
        <KpiStrip
          items={[
            { key: 'taxable', label: `Taxable value under RCM · FY ${financialYear}`, value: `₹${fyTaxableTotal.toLocaleString('en-IN')}`, hint: 'All expense heads, all months' },
            { key: 'heads', label: 'Expense heads', value: data.length, hint: `${masters.length} in the RCM masters` },
            {
              key: 'locked',
              label: 'Periods locked',
              value: `${lockedInFy} / ${months.length}`,
              hint: allMonthsLocked ? 'Whole year filed' : lockedInFy ? 'Filed periods are read-only' : 'None filed yet',
              tone: allMonthsLocked ? 'ok' : 'neutral',
            },
            {
              key: 'unsaved',
              label: 'Unsaved changes',
              value: hasChanges ? 'Yes' : 'No',
              hint: hasChanges ? 'Save before leaving the page' : 'Everything is saved',
              tone: hasChanges ? 'warn' : 'ok',
            },
          ]}
        />
      )}

      <EditConflicts conflicts={conflicts} onKeep={(k) => settle(k, true)} onTake={(k) => settle(k, false)} />

      {/* Main table */}
      <TableCard
        title={selectedClientData
          ? `${selectedClientData.name} · FY ${financialYear}`
          : 'Select a client to view RCM data'}
        description={selectedClientData ? 'Taxable value of inward supplies under reverse charge, by expense head and month; the tax rows below are worked from the rate and supply type.' : undefined}
        actions={hasChanges && isStaff && !editAllLocked ? (
          <Button size="sm" className={cn(WS_BTN, 'px-3')} onClick={handleSave} disabled={isSaving}>
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save changes
          </Button>
        ) : undefined}
        banner={lockedMonths.size > 0 && !allMonthsLocked ? (
          /* Locked months: filed periods are read-only; Unlock where the person may. */
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Lock className="h-3.5 w-3.5" />
              Locked months
            </span>
            {Array.from(lockedMonths).map((month) => (
              <Badge key={month} variant="warning" className="gap-1 px-1.5 text-[10px] font-medium">
                <Lock className="h-3 w-3" />
                {month}
                {canUnlock && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-0.5 h-4 w-4 p-0 hover:bg-warning/30"
                    aria-label={`Unlock ${month}`}
                    title={`Unlock ${month}`}
                    onClick={() => handleUnlockMonth(month)}
                  >
                    <Unlock className="h-3 w-3" />
                  </Button>
                )}
              </Badge>
            ))}
          </div>
        ) : undefined}
        footer={selectedClient ? (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <GSTPortalLink
              clientId={selectedClient}
              clientName={selectedClientData?.name}
            />
          </div>
        ) : undefined}
      >
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading RCM data…
            </div>
          ) : !selectedClient ? (
            <TableEmptyState
              icon={<Calculator className="h-5 w-5" />}
              title="Select a client"
              description="Choose a client and financial year to view and manage RCM data."
            />
          ) : (
            <RCMTable
              data={data}
              masters={masters}
              months={months}
              lockedMonths={canEditLocked ? new Set<string>() : lockedMonths}
              onDataChange={handleDataChange}
              isLocked={editAllLocked}
              isStaff={isStaff}
            />
          )}
      </TableCard>

      {/* Where the work continues: RCM ITC is auto-linked into ITC Summary 4A(3). */}
      {selectedClient && (
        <NextStepCard
          to="/itc-summary"
          icon={<Receipt />}
          title="ITC Summary"
          description="RCM ITC flows to 4A(3), auto-linked."
        />
      )}

      {/* Add Master Dialog */}
      <AddMasterDialog
        open={showAddMaster}
        onOpenChange={setShowAddMaster}
        onMasterAdded={fetchMasters}
      />

      {/* Version History Dialog */}
      <GenericVersionHistoryDialog
        open={showVersionHistory && canViewVersions}
        onOpenChange={setShowVersionHistory}
        versions={versions}
        onRestore={handleRestoreVersion}
        onDownload={handleDownloadVersion}
        onView={handleDownloadVersion}
        onVersionDeleted={fetchVersions}
        title="Version History"
        subtitle={`${selectedClientData?.name || ''} - FY ${financialYear}`}
        tableName="rcm_versions"
      />
      
      {selectedClient && selectedClientData && (
        <ClearDataDialog
          open={showClearData && canClearData()}
          onOpenChange={setShowClearData}
          module="RCM Summary"
          clientId={selectedClient}
          clientName={selectedClientData.name}
          onCleared={() => void fetchData({ fresh: true })}
        />
      )}
    </div>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const RCMSummaryPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <RcmPhone /> : <RCMSummaryDesktop />;
};

export default RCMSummaryPage;

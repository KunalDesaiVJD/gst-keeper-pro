import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { EditConflicts, type EditConflict } from '@/components/live/EditConflicts';
import { itcConflictRows, mergeItc, takeItcRow } from '@/lib/itcSummaryMerge';
import { sameValue } from '@/lib/editMerge';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import { Badge } from '@/components/gstr9/badge';
import { Note } from '@/components/gstr9/ui';
import { ContextBar, InfoBanner, KpiStrip, MoreMenu, NextStepCard, SaveStamp, TableCard } from '@/components/page';
import {
  WS_BTN, WS_CELL_INPUT, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR, WS_TR_HEADING, WS_TR_TOTAL,
} from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { isQuarterEndMonth } from '@/types';
import { Lock, AlertCircle, Save, Download, History, Trash2, Receipt, Loader2, FileCheck2 } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { ChangeHistoryButton } from '@/components/history/ChangeHistoryButton';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { fetchFiledFigures } from '@/lib/itcAutoLink';
import type { Json } from '@/integrations/supabase/types';
import { exportITCSummaryToPDF } from '@/utils/itcPdfExport';
import { with4D1Total } from '@/lib/itc4D';
import { headsDifferOnly, headsEqual, headsTyped } from '@/lib/itcHeads';
import GSTPortalLink from '@/components/clients/GSTPortalLink';
import GenericVersionHistoryDialog, { GenericVersion } from '@/components/dialogs/GenericVersionHistoryDialog';
import ClearDataDialog from '@/components/dialogs/ClearDataDialog';
import * as XLSX from 'xlsx';
import {
  computeNet4C, computePartialItcSplit, computeSection4ATotal5, computeTotal4A, computeTotal4B, takesNegativeHead,
} from '@/utils/builderPartialItc';
import { fetchImport2BCreditNotes, fetchImport2BEligibleTotal, fetchImport2BHeld, import2BHeldMessage } from '@/lib/postImport2B';
import { fetchFsiCredit } from '@/lib/builderFsiCredit';
import { fetchTable4Adjustments, type Table4Adjustments } from '@/lib/gstr3bTable4Adjustments';

// Auto-linked / auto-calculated rows: figures come from elsewhere, not typed.
const LOCKED_ROW = 'bg-muted/30';

interface ITCRow {
  srNo: string;
  particular: string;
  igst: number;
  cgst: number;
  sgst: number;
  isHeader?: boolean;
  isAutoLinked?: boolean;
  editable?: boolean;
  reasons?: string;
}

interface ITCData {
  section4A: ITCRow[];
  section4B: ITCRow[];
  section4D: ITCRow[];
}

interface Client {
  id: string;
  name: string;
  gstin: string;
  registration_type?: string;
  regular_sub_type?: string | null;
  builder_itc_type?: string | null;
  commercial_area?: number | null;
  residential_area?: number | null;
  liberal_2b_reconciliation?: boolean | null;
}

const getDefaultITCData = (): ITCData => ({
  section4A: [
    { srNo: '(1)', particular: 'Import of Goods', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(2)', particular: 'Import of Services', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(3)', particular: 'RCM ITC', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(4)', particular: 'Inward Supplies from ISD', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(5)', particular: 'All other ITC', igst: 0, cgst: 0, sgst: 0, isHeader: true, reasons: '' },
    { srNo: '5.1', particular: 'ITC for the Month', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '5.2', particular: 'ITC for Previous Month, if any', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '5.3', particular: 'Debit Note', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '5.4', particular: 'Reclaim of ITC Reversed for Previous months', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '5.5', particular: 'Reclaim of ITC Reversed due to 180 days rule/Others', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
  section4B: [
    { srNo: '(1)', particular: 'ITC Reversal under Rule 38, 42 & 43, and Section 17(5)', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(2)', particular: 'Others', igst: 0, cgst: 0, sgst: 0, isHeader: true, reasons: '' },
    { srNo: '(i)', particular: 'ITC Reversal for current month as per 2B RECO', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '(ii)', particular: 'ITC Reversal for previous months, if any', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(iii)', particular: 'ITC Reversal due to 180 days Analysis', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
  section4D: [
    { srNo: '(1)', particular: 'ITC reclaimed which was reversed under Table 4(B)(2) in earlier tax period', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '1.1', particular: 'Reclaim of ITC Reversed for Previous months', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '1.2', particular: 'Reclaim of ITC Reversed due to 180 days rule/Others', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(2)', particular: 'Ineligible ITC under section 16(4) & ITC restricted due to PoS rules', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
});

// Partial ITC Data structure for Builder clients with PARTIAL_ITC
// FORMULAS as per Excel:
// - 4(B)(1) = SUM(i + ii + iii) - AUTO-CALCULATED
// - i) On ITC as per 4A = Total 4A × (Residential / Total Area) - AUTO-CALCULATED
// - ii) Previous Month Adjustment - EDITABLE
// - iii) On Other reversal - EDITABLE (user enters this value)
// - 4(B)(2) = SUM of sub-rows - AUTO-CALCULATED
const getPartialITCData = (): ITCData => ({
  section4A: [
    { srNo: '(1)', particular: 'Import of Goods', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(2)', particular: 'Import of Services', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(3)', particular: 'RCM ITC', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '(4)', particular: 'Inward Supplies from ISD', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(5)', particular: 'All other ITC', igst: 0, cgst: 0, sgst: 0, isHeader: true, reasons: '' },
    { srNo: '5.1', particular: 'ITC for the Month', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '5.2', particular: 'ITC wrongly adjusted', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '5.3', particular: 'Debit Note', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '5.4', particular: 'Reclaim of ITC Reversed for the Previous months', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '5.5', particular: 'Reclaim of ITC Reversed due to 180 days rule/Others', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
  section4B: [
    // Row (1) = SUM(i + ii + iii) - AUTO-CALCULATED (not editable)
    { srNo: '(1)', particular: 'Calculation of Ineligible ITC under Rule - 38, 42 & 43, and Section 17(5)', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    // i) On ITC as per 4A = Total 4A × (Residential Area / Total Area) - AUTO-CALCULATED
    { srNo: '', particular: 'i) On ITC as per 4A', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    // ii) Previous Month Adjustment - EDITABLE
    { srNo: '', particular: 'ii) Previous Month Adjustment', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    // iii) On Other reversal = -Total(4B)(2) × (Residential / Total Area) - AUTO-CALCULATED
    { srNo: '', particular: 'iii) On Other reversal', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    // Row (2) = SUM of sub-rows - AUTO-CALCULATED (isHeader marks it as a total row)
    { srNo: '(2)', particular: 'Others', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '', particular: 'ITC Reversal for the current month as per 2B RECO', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '', particular: 'ITC Reversal for the previous months, if any.', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
  section4D: [
    { srNo: '(1)', particular: 'ITC reclaimed which was reversed under Table 4(B)(2) in earlier tax period *', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '1.1', particular: 'Reclaim of ITC Reversed for the Previous months', igst: 0, cgst: 0, sgst: 0, isAutoLinked: true, reasons: '' },
    { srNo: '1.2', particular: 'Reclaim of ITC Reversed due to 180 days rule/Others', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
    { srNo: '(2)', particular: 'Ineligible ITC under section 16(4) & ITC restricted due to PoS rules *', igst: 0, cgst: 0, sgst: 0, editable: true, reasons: '' },
  ],
});

// Re-apply structural flags (isHeader, isAutoLinked, editable) to loaded data.
// This prevents flags from being lost when data is saved/loaded from DB — but
// only holds when the loaded row count matches the template's: it merges
// PURELY BY ARRAY POSITION, not by matching srNo/particular. The default and
// Partial-ITC (used for both Partial-ITC and, since 14/08/2026, No-ITC)
// templates have different section4B row counts (5 vs 7) — a record saved
// under one shape and reloaded under the other (e.g. a client's builder_itc_type
// is corrected after they already had a saved period) produces a garbled,
// truncated merge: rows get the new template's labels at the wrong index,
// several rows vanish entirely, and text-matched lookups elsewhere (the
// auto-link effect's "current month as per 2B RECO" row,
// computePartialItcSplit's "Previous Month Adjustment" row) silently stop
// finding anything. When the shapes disagree, start fresh from the template
// instead of attempting the merge — every auto-linked row gets repopulated
// from its live source moments later by the auto-link effect regardless, so
// nothing genuine is lost; only a stale, structurally incompatible saved
// state is discarded.
const applyStructuralFlags = (loaded: ITCData, template: ITCData): ITCData => {
  const applyFlags = (loadedRows: ITCRow[], templateRows: ITCRow[]): ITCRow[] => {
    if (loadedRows.length !== templateRows.length) return templateRows.map((row) => ({ ...row }));
    return loadedRows.map((row, idx) => {
      const tmpl = templateRows[idx];
      if (!tmpl) return row;
      return {
        ...row,
        srNo: tmpl.srNo,
        particular: tmpl.particular,
        isHeader: tmpl.isHeader,
        isAutoLinked: tmpl.isAutoLinked,
        editable: tmpl.editable,
      };
    });
  };
  return {
    section4A: applyFlags(loaded.section4A || [], template.section4A),
    section4B: applyFlags(loaded.section4B || [], template.section4B),
    // 4(D)(1) = 1.1 + 1.2, whatever a summary saved before held there.
    section4D: with4D1Total(applyFlags(loaded.section4D || [], template.section4D)),
  };
};

interface ReversalTotals {
  igst: number;
  cgst: number;
  sgst: number;
}

/** The sheet: what is on screen, the same without the unsaved typing, and what waits for a choice. */
interface ItcSheet { data: ITCData; base: ITCData; open: ReadonlySet<string> }

const sameHeads = (a: ReversalTotals, b: ReversalTotals) => sameValue(a.igst, b.igst) && sameValue(a.cgst, b.cgst) && sameValue(a.sgst, b.sgst);
const heads12 = (d: ITCData): ReversalTotals => d.section4D.find((r) => r.srNo === '1.2') ?? { igst: 0, cgst: 0, sgst: 0 };

const ITCSummaryPage: React.FC<{
  /** The wrapper's tabs (ITC Summary / GST Receivable Reco), drawn on this page's header row. */
  headerTabs?: React.ReactNode;
}> = ({ headerTabs }) => {
  const { canUnlockSheets, user, can, isStaffRole, canExportData, canClearData, canViewVersionHistory } = useAuth();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const selectedClient = selectedClientId;
  const setSelectedClient = setSelectedClientId;
  const [isLocked, setIsLocked] = useState(false);
  // The Firm Admin may edit every working sheet (firm's decision, 13 Oct
  // 2026), a filed period included; the lock still shows.
  const canEditLocked = can('edit_locked_sheets');
  // A staff member types here while holding Edit ITC Summary cells; a filed month only with Edit locked months.
  const editLocked = (isLocked && !canEditLocked) || (isStaffRole() && !can('edit_itc_summary'));
  const [clients, setClients] = useState<Client[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [itcSummaryId, setItcSummaryId] = useState<string | null>(null);
  const [reversalFromReco, setReversalFromReco] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  // The month's recorded filed figures could not be read (docs §13): its rows
  // 4B(2)(i), 5.4 and 4D(1.2) are not shown from today's lists instead, and
  // Save stays off until a reload reads them (fail closed).
  const [filedFiguresError, setFiledFiguresError] = useState<string | null>(null);
  const [reclaimFromReco, setReclaimFromReco] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  const [expenseOutFromReco, setExpenseOutFromReco] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  const [eligibleFromImport2B, setEligibleFromImport2B] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  // Row 5.3: the month's 2B credit notes, and whether its import read notes.
  const [creditNotesFromImport2B, setCreditNotesFromImport2B] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  const [notesFromImport2B, setNotesFromImport2B] = useState(false);
  // The Import 2B read for rows 5.1 / 5.3 failed: they show 0, so Save is
  // refused until a load succeeds (a failed read must never be saved).
  const [import2BReadFailedRaw, setImport2BReadFailed] = useState(false);
  // Amendments HELD in Import 2B this month: counted nowhere, named under row 5.1.
  const [heldInImport2B, setHeldInImport2B] = useState(0);
  const import2BRequest = useRef(0);
  const [rcmTotals, setRcmTotals] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  // Inside rcmTotals: the FSI reverse charge's commercial-leg credit, wholly
  // commercial, so outside the Partial-ITC apportionment (builderFsiCredit.ts).
  const [fsiCredit, setFsiCredit] = useState<ReversalTotals>({ igst: 0, cgst: 0, sgst: 0 });
  // The month's GSTR-3B Adjustments in Table 4 (4A(5), 4B(1)), e.g. the
  // Builder ITC reversal at completion: GSTR-3B adds them on top of this
  // summary, so they are shown here, never saved into its rows.
  const [table4Adj, setTable4Adj] = useState<{ key: string; adj: Table4Adjustments } | null>(null);
  const [negativeValueError, setNegativeValueError] = useState<string | null>(null);
  // Row 5.2's cell as typed, while it has focus (see renderEditableCell).
  const [cellDraft, setCellDraft] = useState<{ key: string; text: string } | null>(null);
  const [dataLoadVersion, setDataLoadVersion] = useState(0);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [versions, setVersions] = useState<GenericVersion[]>([]);
  const [gstUpdateCount, setGstUpdateCount] = useState(0);
  const [lastSavedBy, setLastSavedBy] = useState<{ name: string; role: string; time: string; version: number } | null>(null);
  const [showClearData, setShowClearData] = useState(false);

  const canViewVersions = canViewVersionHistory();
  // The selection as of the latest render: an answer for another client or
  // month than the one now shown is dropped.
  const selectionRef = useRef({ client: selectedClient, month: selectedMonth });
  selectionRef.current = { client: selectedClient, month: selectedMonth };
  const stillShown = (client: string, month: string) => selectionRef.current.client === client && selectionRef.current.month === month;

  // Editable ITC data state
  const [sheet, setSheet] = useState<ItcSheet>(() => ({ data: getDefaultITCData(), base: getDefaultITCData(), open: new Set() }));
  const sheetRef = useRef(sheet);
  const putSheet = useCallback((next: Partial<ItcSheet>) => {
    sheetRef.current = { ...sheetRef.current, ...next };
    setSheet(sheetRef.current);
  }, []);
  const itcData = sheet.data;
  const setItcData = useCallback((next: ITCData | ((prev: ITCData) => ITCData)) => {
    putSheet({ data: typeof next === 'function' ? next(sheetRef.current.data) : next });
  }, [putSheet]);
  // The saved summary as last read, for the client, month and form it was
  // read for: its row (null: none yet) guards the Save.
  const readRef = useRef<{ key: string; id: string | null; stamp: string | null; saved: ITCData } | null>(null);
  const readSeq = useRef(0);
  const savingRef = useRef(false);

  const selectedClientData = clients.find(c => c.id === selectedClient);

  // Check if client is a Partial ITC Builder client
  const isPartialITCClient = selectedClientData?.builder_itc_type === 'PARTIAL_ITC';
  // No-ITC builder clients use the plain Table 4(B) template, same as a
  // Full-ITC builder — (1) is a manual figure staff type in directly, not an
  // auto-calculated 100%-of-Total-4A apportionment. Only Partial-ITC clients
  // (real carpet-area mix, e.g. NAVRATNA) still need computePartialItcSplit's
  // ratio math; No-ITC's ratio would always be 1 anyway, so the apportionment
  // machinery added nothing there except an extra layer to keep in sync with
  // whatever staff decide to type — see the 2026-08-19 firm decision to
  // revert No-ITC clients to the plain, manual-entry template.
  const isNoItcClient = selectedClientData?.builder_itc_type === 'NO_ITC';
  const isReversalClient = isPartialITCClient;
  // A Liberal-mode client's staff can bypass Import 2B entirely and edit 2B
  // Reconciliation directly (see clients.liberal_2b_reconciliation) — so
  // twob_import_docs, which row 5.1 below is normally auto-linked from, may
  // never get populated for them. Rows 5.4 / 4D(1)/(1.1) / the 4B "2B RECO"
  // row stay auto-linked regardless of mode: they read bills_not_in_2b /
  // bills_not_in_books, the shared ledger both modes write to (Liberal just
  // writes to it directly instead of via Import 2B) — only row 5.1's source
  // is Import-2B-exclusive.
  const isLiberalClient = selectedClientData?.liberal_2b_reconciliation === true;
  // Save is refused after a failed Import 2B read only where a saved figure
  // comes from it (rows 5.1 / 5.3 of a Strict client); Liberal and No-ITC
  // clients type those rows, so the read feeds only their red marks.
  const import2BReadFailed = import2BReadFailedRaw && !isLiberalClient && !isNoItcClient;
  // Row 5.3 "Debit Note" fills itself from the month's 2B credit notes for a
  // Strict client (firm decision, 14 Oct 2026), but only for a month whose
  // import read the notes: an older, invoices-only month keeps 5.3 as typed.
  // Liberal and No-ITC clients keep typing it, as they type 5.1.
  const creditNotesLinked = notesFromImport2B && !isLiberalClient && !isNoItcClient;
  // Carpet areas derived from the builder project master. The apportionment
  // key is a fact about the projects, so it is better read from them than
  // hand-keyed onto the client record and left to drift.
  const [projectAreas, setProjectAreas] = useState<{
    residential: number; commercial: number; projects: number;
  } | null>(null);
  const [isSyncingAreas, setIsSyncingAreas] = useState(false);
  // A No-ITC client's real carpet-area mix is irrelevant — the reversal is
  // 100% by definition of the scheme, not by apportionment — so the ratio is
  // forced to 1 rather than read from (likely unset) client fields.
  const commercialArea = isNoItcClient ? 0 : (selectedClientData?.commercial_area || 0);
  const residentialArea = isNoItcClient ? 1 : (selectedClientData?.residential_area || 0);

  // Check if client requires quarterly months only (IFF or Composition)
  const isQuarterlyClient = selectedClientData?.registration_type === 'IFF' || selectedClientData?.registration_type === 'Composition';

  // Generate month options for dropdown - filter for quarterly clients
  const monthOptions = useMemo(() => {
    const months: { value: string; label: string }[] = [];
    const now = new Date();
    
    // Future limit: +2 months from today
    const maxFutureMonths = 2;
    
    for (let i = -12; i <= maxFutureMonths; i++) {
      const date = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const monthNum = date.getMonth() + 1;
      
      // Skip non-quarter-end months for IFF/Composition clients
      if (isQuarterlyClient && !isQuarterEndMonth(monthNum)) {
        continue;
      }
      
      const value = `${String(monthNum).padStart(2, '0')}/${date.getFullYear()}`;
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const label = `${monthNames[date.getMonth()]} ${date.getFullYear()}`;
      months.push({ value, label });
    }
    
    // Sort descending
    return months.sort((a, b) => {
      const [aM, aY] = a.value.split('/').map(Number);
      const [bM, bY] = b.value.split('/').map(Number);
      return bY * 12 + bM - (aY * 12 + aM);
    });
  }, [isQuarterlyClient]);

  // Fetch clients from Supabase - filtered for client role
  const fetchClients = useCallback(async (quiet = false) => {
    let query = supabase
      .from('clients')
      .select('id, name, gstin, registration_type, regular_sub_type, builder_itc_type, commercial_area, residential_area, liberal_2b_reconciliation')
      .order('name');

    // If user is a client, match by their client id (user.id is client's id for client login)
    if (user && !isStaffRole()) {
      query = query.eq('id', user.id);
    }

    const { data, error } = await query;

    if (error) {
      if (quiet) throw error;
      console.error('Error fetching clients:', error);
      toast.error('Failed to load clients: ' + error.message);
      return;
    }
    setClients(data || []);

    // Auto-select if client user and only one client
    if (!isStaffRole() && data && data.length > 0 && !selectionRef.current.client) {
      setSelectedClient(data[0].id);
    }
  }, [user, isStaffRole, setSelectedClient]);
  useEffect(() => { void fetchClients(); }, [fetchClients]);

  // Convert month format "01/2026" to various patterns for matching
  const getMonthPatterns = (monthStr: string) => {
    const [monthNum, year] = monthStr.split('/');
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const monthName = monthNames[parseInt(monthNum) - 1] || '';
    const yearShort = year?.slice(-2) || '';
    const yearSingle = year?.slice(-1) || '';
    
    return {
      monthName,
      yearShort,
      yearSingle,
      fullYear: year || '',
      monthNum,
    };
  };

  // Check if a stored month value matches the selected month
  const monthMatches = (storedMonth: string | null, selectedPatterns: ReturnType<typeof getMonthPatterns>): boolean => {
    if (!storedMonth) return false;
    const stored = storedMonth.toLowerCase().trim();
    const { monthName, yearShort, yearSingle, fullYear } = selectedPatterns;
    
    // Match patterns like "jan-6", "jan-26", "jan-2026", "Jan 26", "01/2026", etc.
    const hasMonth = stored.includes(monthName);
    const hasYear = stored.includes(yearShort) || stored.includes(yearSingle) || stored.includes(fullYear);
    
    return hasMonth && hasYear;
  };

  // Fetch reversal and reclaim data from 2B Reconciliation
  const recoSeq = useRef(0);
  const fetchRecoData = useCallback(async (quiet = false) => {
    const seq = ++recoSeq.current;
    const late = () => seq !== recoSeq.current;
    if (!selectedClient || !selectedMonth) {
      setReversalFromReco({ igst: 0, cgst: 0, sgst: 0 });
      setReclaimFromReco({ igst: 0, cgst: 0, sgst: 0 });
      setExpenseOutFromReco({ igst: 0, cgst: 0, sgst: 0 });
      return;
    }

    // A prior month changed after filing shows its 2B Reconciliation rows
    // (4B(2)(i), 5.4, 4D(1.2)) as recorded just before the change, not from
    // today's lists: a GST Manager's correction of a filed month's books
    // entries (docs §13) moves only its Suspended Reco books side.
    let filed: Awaited<ReturnType<typeof fetchFiledFigures>> = null;
    try {
      filed = await fetchFiledFigures(selectedClient, selectedMonth);
      if (late()) return;
      setFiledFiguresError(null);
    } catch (err) {
      if (late()) return;
      if (quiet) throw err;
      const msg = (err as Error).message;
      setFiledFiguresError(msg);
      toast.error(`${msg}. Rows 4B(2)(i), 5.4 and 4D(1.2) show 0; reload the page before saving.`);
      setReversalFromReco({ igst: 0, cgst: 0, sgst: 0 });
      setReclaimFromReco({ igst: 0, cgst: 0, sgst: 0 });
      setExpenseOutFromReco({ igst: 0, cgst: 0, sgst: 0 });
      return;
    }
    if (filed) {
      setReversalFromReco(filed.reversal);
      setReclaimFromReco(filed.reclaim);
      setExpenseOutFromReco(filed.expenseOut);
      return;
    }

    const patterns = getMonthPatterns(selectedMonth);

    // Fetch bills with reversal_month for this client in the selected period
    // We filter by period_month to avoid double-counting across months
    // (CF records in THIS period are the only copy that matters)
    const { data: reversalBills, error: reversalError } = await supabase
      .from('bills_not_in_2b')
      .select('input_igst, input_cgst, input_sgst, reversal_month, is_carried_forward')
      .eq('client_id', selectedClient)
      .eq('period_month', selectedMonth)
      .not('reversal_month', 'is', null);

    if (late()) return;
    if (reversalError && quiet) throw reversalError;
    if (reversalError) {
      console.error('Error fetching reversal data:', reversalError);
    } else if (reversalBills) {
      // Filter bills where reversal_month matches selected month
      const matchingReversals = reversalBills.filter(b => monthMatches(b.reversal_month, patterns));

      const totals = matchingReversals.reduce((acc, b) => ({
        igst: acc.igst + (b.input_igst || 0),
        cgst: acc.cgst + (b.input_cgst || 0),
        sgst: acc.sgst + (b.input_sgst || 0),
      }), { igst: 0, cgst: 0, sgst: 0 });

      console.log('Reversal totals for', selectedMonth, ':', totals, 'from', matchingReversals.length, 'bills');
      setReversalFromReco(totals);
    }

    // Fetch bills with reclaim_month for this client in the selected period
    // We filter by period_month so each record is counted exactly once
    // (the record lives in the period it belongs to, whether original or CF)
    const { data: reclaimBills, error: reclaimError } = await supabase
      .from('bills_not_in_2b')
      .select('input_igst, input_cgst, input_sgst, reclaim_month, is_carried_forward, reclaim_subtype')
      .eq('client_id', selectedClient)
      .eq('period_month', selectedMonth)
      .not('reclaim_month', 'is', null);

    if (late()) return;
    if (reclaimError && quiet) throw reclaimError;
    if (reclaimError) {
      console.error('Error fetching reclaim data:', reclaimError);
    } else if (reclaimBills) {
      // Filter bills where reclaim_month matches selected month
      const matchingReclaims = reclaimBills.filter(b => monthMatches(b.reclaim_month, patterns));

      // Normal reclaims (not expense out)
      const normalReclaims = matchingReclaims.filter(b => (b as any).reclaim_subtype !== 'EXPENSE_OUT');
      const totals = normalReclaims.reduce((acc, b) => ({
        igst: acc.igst + (b.input_igst || 0),
        cgst: acc.cgst + (b.input_cgst || 0),
        sgst: acc.sgst + (b.input_sgst || 0),
      }), { igst: 0, cgst: 0, sgst: 0 });

      // Expense out reclaims
      const expenseOutReclaims = matchingReclaims.filter(b => (b as any).reclaim_subtype === 'EXPENSE_OUT');
      const expenseOutTotals = expenseOutReclaims.reduce((acc, b) => ({
        igst: acc.igst + (b.input_igst || 0),
        cgst: acc.cgst + (b.input_cgst || 0),
        sgst: acc.sgst + (b.input_sgst || 0),
      }), { igst: 0, cgst: 0, sgst: 0 });

      console.log('Reclaim totals for', selectedMonth, ':', totals, 'from', normalReclaims.length, 'bills');
      console.log('Expense Out totals for', selectedMonth, ':', expenseOutTotals, 'from', expenseOutReclaims.length, 'bills');
      setReclaimFromReco(totals);
      setExpenseOutFromReco(expenseOutTotals);
    }
  }, [selectedClient, selectedMonth]);

  // Row 5.1 "ITC for the Month" — auto-linked from Import 2B's classified
  // total (MATCHED + MISMATCHED, claimed at the GSTR-2B figure). See
  // src/lib/postImport2B.ts for the full GST-law reasoning. Row 5.3's credit
  // notes load with it. "Notes read" is cleared before each load, so a month
  // never takes the previous month's 5.3 (and a typed 5.3 is never replaced
  // by it), and a reply for a client or month no longer selected is dropped.
  const fetchImport2BEligible = useCallback(async (quiet = false) => {
    const request = ++import2BRequest.current;
    // A quiet refresh is of the same client and month: what shows stays until the answer.
    if (!quiet) {
      setNotesFromImport2B(false);
      setHeldInImport2B(0);
    }
    if (!selectedClient || !selectedMonth) {
      setEligibleFromImport2B({ igst: 0, cgst: 0, sgst: 0 });
      setCreditNotesFromImport2B({ igst: 0, cgst: 0, sgst: 0 });
      setImport2BReadFailed(false);
      return;
    }
    try {
      const [totals, notes, held] = await Promise.all([
        fetchImport2BEligibleTotal(selectedClient, selectedMonth),
        fetchImport2BCreditNotes(selectedClient, selectedMonth),
        // Only the line under row 5.1 reads this: a failed count hides that line, never the totals.
        fetchImport2BHeld(selectedClient, selectedMonth).catch(() => 0),
      ]);
      if (request !== import2BRequest.current) return;
      setEligibleFromImport2B(totals);
      setCreditNotesFromImport2B(notes.total);
      setNotesFromImport2B(notes.notesRead);
      setHeldInImport2B(held);
      setImport2BReadFailed(false);
    } catch (err) {
      if (request !== import2BRequest.current) return;
      if (quiet) throw err;
      console.error('Error fetching Import 2B totals:', err);
      toast.error('Could not read the Import 2B totals for rows 5.1 and 5.3. Saving is off until the page is reloaded.');
      setEligibleFromImport2B({ igst: 0, cgst: 0, sgst: 0 });
      setCreditNotesFromImport2B({ igst: 0, cgst: 0, sgst: 0 });
      setImport2BReadFailed(true);
    }
  }, [selectedClient, selectedMonth]);

  // Reads the saved summary. The first read of a client, month and form (the
  // Partial-ITC one has other rows) fills the sheet; a later one is joined
  // with what is typed here (src/lib/itcSummaryMerge.ts): figures not touched
  // follow the saved ones, unsaved typing stays, and a figure both changed
  // waits for a choice.
  const fetchITCSummary = useCallback(async (o: { quiet?: boolean; fresh?: boolean } = {}): Promise<{ changed: boolean; conflicts: boolean } | null> => {
    if (!selectedClient || !selectedMonth) return null;
    const seq = ++readSeq.current;
    const [{ data, error }, { data: filingData, error: filingError }] = await Promise.all([
      supabase
        .from('itc_summaries')
        .select('*')
        .eq('client_id', selectedClient)
        .eq('period_month', selectedMonth)
        .maybeSingle(),
      // The sheet is locked once the month's GSTR-3B or GSTR-3B (Q) is filed.
      supabase
        .from('filing_status')
        .select('status, is_locked, return_type')
        .eq('client_id', selectedClient)
        .eq('period_month', selectedMonth)
        .in('return_type', ['GSTR-3B', 'GSTR-3B (Q)']),
    ]);
    if (seq !== readSeq.current) return null; // a later read answers
    if (error || (o.quiet && filingError)) {
      if (o.quiet) throw error || filingError;
      console.error('Error fetching ITC summary:', error);
      return null;
    }
    const isFiledLocked = filingData?.some(f => f.status === 'Filed' || f.is_locked) || false;

    const template = isPartialITCClient ? getPartialITCData() : getDefaultITCData();
    const savedData = data?.data as unknown as ITCData | undefined;
    // Re-apply structural flags that may have been lost during save/load
    const saved = savedData?.section4A ? applyStructuralFlags(savedData, template) : template;
    const key = `${selectedClient}|${selectedMonth}|${isPartialITCClient}`;
    const before = readRef.current;
    readRef.current = { key, id: data?.id ?? null, stamp: data?.updated_at ?? null, saved };
    setItcSummaryId(data?.id ?? null);
    // Even if no ITC summary record exists, lock if GSTR-3B is filed
    setIsLocked(data?.is_locked || isFiledLocked || false);
    if (o.fresh || before?.key !== key) {
      putSheet({ data: saved, base: saved, open: new Set() });
      // Increment version to trigger auto-link effect after data loads
      setDataLoadVersion(v => v + 1);
      return { changed: false, conflicts: false };
    }
    const m = mergeItc({ base: sheetRef.current.base, mine: sheetRef.current.data, theirs: saved, saved: before.saved, open: sheetRef.current.open }, { computed4B: isNoItcClient });
    putSheet({ data: m.data, base: m.base, open: m.conflicts });
    return { changed: m.changed, conflicts: m.conflicts.size > 0 };
  }, [selectedClient, selectedMonth, isPartialITCClient, isNoItcClient, putSheet]);

  // Fetch RCM totals for selected client and month
  const rcmSeq = useRef(0);
  const fetchRCMTotals = useCallback(async (quiet = false) => {
    const seq = ++rcmSeq.current;
    if (!selectedClient || !selectedMonth) {
      setRcmTotals({ igst: 0, cgst: 0, sgst: 0 });
      setFsiCredit({ igst: 0, cgst: 0, sgst: 0 });
      return;
    }

    // Convert selectedMonth "04/2025" to RCM month format "Apr-25"
    const [monthNum, year] = selectedMonth.split('/');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthName = monthNames[parseInt(monthNum) - 1];
    const rcmMonth = `${monthName}-${year.slice(-2)}`;

    const [{ data: rcmData, error }, fsi] = await Promise.all([
      supabase
        .from('rcm_data')
        .select('cgst_2_5, cgst_9, sgst_2_5, sgst_9, igst_5, igst_18')
        .eq('client_id', selectedClient)
        .eq('month', rcmMonth),
      // Row (3) also carries the FSI reverse charge credit that is available
      // (the commercial leg in a REP other than an RREP), as GSTR-3B 4A(3) does.
      fetchFsiCredit(selectedClient, selectedMonth).catch((e) => {
        if (quiet) throw e;
        console.error('Error fetching FSI reverse charge credit:', e);
        return { igst: 0, cgst: 0, sgst: 0 };
      }),
    ]);

    if (seq !== rcmSeq.current) return;
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching RCM data:', error);
      return;
    }

    const totals = (rcmData || []).reduce((acc, row) => ({
      igst: acc.igst + (Number(row.igst_5) || 0) + (Number(row.igst_18) || 0),
      cgst: acc.cgst + (Number(row.cgst_2_5) || 0) + (Number(row.cgst_9) || 0),
      sgst: acc.sgst + (Number(row.sgst_2_5) || 0) + (Number(row.sgst_9) || 0),
    }), { igst: fsi.igst, cgst: fsi.cgst, sgst: fsi.sgst });
    setFsiCredit(fsi);
    setRcmTotals(totals);
  }, [selectedClient, selectedMonth]);

  // Fetch GST Update Sheet entries for reminder banner
  const fetchGSTUpdateReminder = useCallback(async (quiet = false) => {
    if (!selectedClient || !selectedMonth) {
      setGstUpdateCount(0);
      return;
    }

    // Convert selectedMonth "01/2026" to GST Update format "Jan-26"
    const [monthNum, year] = selectedMonth.split('/');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthName = monthNames[parseInt(monthNum) - 1];
    const gstMonth = `${monthName}-${year.slice(-2)}`;

    const { count, error } = await supabase
      .from('gst_running_updates')
      .select('*', { count: 'exact', head: true })
      .eq('client_id', selectedClient)
      .eq('update_effect_month', gstMonth);

    if (!stillShown(selectedClient, selectedMonth)) return;
    if (error && quiet) throw error;
    if (!error && count) {
      setGstUpdateCount(count);
    } else {
      setGstUpdateCount(0);
    }
  }, [selectedClient, selectedMonth]);

  useEffect(() => {
    void fetchITCSummary();
    fetchRecoData();
    fetchRCMTotals();
    fetchGSTUpdateReminder();
    fetchImport2BEligible();
  }, [fetchITCSummary, fetchRecoData, fetchRCMTotals, fetchGSTUpdateReminder, fetchImport2BEligible]);

  const table4Seq = useRef(0);
  const loadTable4 = useCallback(async (quiet = false) => {
    const seq = ++table4Seq.current;
    if (!selectedClient || !selectedMonth) { setTable4Adj(null); return; }
    try {
      const adj = await fetchTable4Adjustments(selectedClient, selectedMonth);
      if (seq === table4Seq.current) setTable4Adj(adj.count > 0 ? { key: `${selectedClient}|${selectedMonth}`, adj } : null);
    } catch (e) {
      if (seq !== table4Seq.current) return;
      if (quiet) throw e;
      console.error('Error fetching GSTR-3B adjustments:', e);
      setTable4Adj(null);
    }
  }, [selectedClient, selectedMonth]);
  useEffect(() => { void loadTable4(); }, [loadTable4]);

  // Update auto-linked rows when reversal/reclaim/RCM data changes OR when data is loaded
  // (on the sheet and on its base alike, so a linked figure never reads as unsaved typing)
  const linkedRef = useRef<{ version: number; expenseOut: ReversalTotals }>({ version: -1, expenseOut: { igst: 0, cgst: 0, sgst: 0 } });
  useEffect(() => {
    const link = (prev: ITCData, propose12: boolean): ITCData => {
      const newData = { ...prev };
      
      // Update Section 4A rows
      newData.section4A = prev.section4A.map(row => {
        // Row (3) RCM ITC - auto-linked from RCM Summary for ALL client types
        if (row.srNo === '(3)' && row.particular.includes('RCM')) {
          return { 
            ...row, 
            igst: rcmTotals.igst, 
            cgst: rcmTotals.cgst, 
            sgst: rcmTotals.sgst,
            isAutoLinked: true
          };
        }
        // Row 5.4 - reclaim data
        if (row.srNo === '5.4') {
          return {
            ...row,
            igst: reclaimFromReco.igst,
            cgst: reclaimFromReco.cgst,
            sgst: reclaimFromReco.sgst
          };
        }
        // Row 5.1 - ITC for the Month, auto-linked from Import 2B's MATCHED +
        // MISMATCHED total (claimed at the 2B figure — see postImport2B.ts)
        // PLUS this period's freshly-classified NOT_IN_2B books amount (the
        // same figure 4B(2)(i) below reverses). Table 4 is meant to show the
        // GROSS claim here and the reversal separately, not a pre-netted
        // figure — a NOT_IN_2B invoice is genuinely booked ITC for the month,
        // it just isn't in 2B yet, so it belongs in 5.1 like every other
        // booked invoice and gets pulled back out via the reversal row. Net
        // effect on Total 4A/4B/4C is unchanged; this only fixes the gross
        // presentation to match how the portal's own Table 4 works.
        // Liberal clients don't necessarily run their invoices through
        // Import 2B's classification at all, so that total may not reflect
        // their real figure — leave the row exactly as loaded/typed and let
        // staff edit it directly, the way it worked before Import 2B. No-ITC
        // clients get the same treatment per the 2026-08-19 revert to the
        // plain, manual-entry template — staff decide the ITC figure rather
        // than the system forcing it from the live 2B-reco totals.
        if (row.srNo === '5.1') {
          if (isLiberalClient || isNoItcClient) {
            return { ...row, isAutoLinked: false, editable: true };
          }
          return {
            ...row,
            igst: eligibleFromImport2B.igst + reversalFromReco.igst,
            cgst: eligibleFromImport2B.cgst + reversalFromReco.cgst,
            sgst: eligibleFromImport2B.sgst + reversalFromReco.sgst,
            isAutoLinked: true,
          };
        }
        // Row 5.3 "Debit Note": the month's Matched and Mismatched non-RCM
        // credit notes from Import 2B (positive = the reduction; Total (5)
        // subtracts 5.3) when creditNotesLinked. Otherwise the row stays as
        // loaded and typed: a Liberal or No-ITC client, or a month whose
        // import did not read notes (fetchImport2BEligible clears "notes read"
        // before each load, so a typed 5.3 is never overwritten in passing).
        if (row.srNo === '5.3') {
          if (creditNotesLinked) {
            return {
              ...row,
              igst: creditNotesFromImport2B.igst,
              cgst: creditNotesFromImport2B.cgst,
              sgst: creditNotesFromImport2B.sgst,
              isAutoLinked: true,
              editable: false,
            };
          }
          return { ...row, isAutoLinked: false, editable: true };
        }
        return row;
      });

      // No-ITC builder clients' 4(B)(1)/(2) lock is NOT done here — see
      // noItcSection4B below. An effect that mutates state is inherently
      // racy against a Save that fires (or a render that happens) before
      // rcmTotals/isNoItcClient have settled from their own async loads;
      // whatever's in itcData at that moment is what gets persisted. The
      // lock needs to be a synchronous function of current props/state,
      // recomputed every render — the same reason Partial-ITC's (1)/(2)
      // (partialITCCalculatedValues below) were never done this way either.

      // Update Section 4B row "ITC Reversal for current month as per 2B RECO" with reversal data
      // Match both regular and Partial ITC versions of the text
      newData.section4B = prev.section4B.map(row => {
        if (row.particular.includes('ITC Reversal for') && row.particular.includes('current month as per 2B RECO')) {
          return {
            ...row,
            igst: reversalFromReco.igst,
            cgst: reversalFromReco.cgst,
            sgst: reversalFromReco.sgst
          };
        }
        return row;
      });

      // Update Section 4D 1.1 to match 5.4 reclaim values
      // Update 1.2 to include expense out totals as system-calculated suggestion
      // Row (1) is then 1.1 + 1.2 (with4D1Total)
      newData.section4D = with4D1Total(prev.section4D.map(row => {
        if (row.srNo === '1.1') {
          return { 
            ...row, 
            igst: reclaimFromReco.igst, 
            cgst: reclaimFromReco.cgst, 
            sgst: reclaimFromReco.sgst 
          };
        }
        // 1.2: set to expense out totals from 2B reco for the selected month on
        // each load, and when those totals change while nobody is typing over
        // them here. The user can still edit this row, and save will persist
        // their values.
        if (row.srNo === '1.2' && propose12) {
          return {
            ...row,
            igst: expenseOutFromReco.igst,
            cgst: expenseOutFromReco.cgst,
            sgst: expenseOutFromReco.sgst,
          };
        }
        return row;
      }));
      
      return newData;
    };
    const { data, base } = sheetRef.current;
    const loaded = linkedRef.current.version !== dataLoadVersion;
    const propose = loaded || !sameHeads(linkedRef.current.expenseOut, expenseOutFromReco);
    const typedOver = !sameHeads(heads12(data), heads12(base));
    linkedRef.current = { version: dataLoadVersion, expenseOut: expenseOutFromReco };
    putSheet({ data: link(data, propose && (loaded || !typedOver)), base: link(base, propose) });
  }, [putSheet, reversalFromReco, reclaimFromReco, expenseOutFromReco, eligibleFromImport2B, creditNotesFromImport2B, creditNotesLinked, rcmTotals, dataLoadVersion, isLiberalClient, isNoItcClient]);

  // Calculate Partial ITC formula values (used in rendering)
  // FORMULAS as per Excel:
  // - 4(B)(1) = i) + ii) + iii) - AUTO-CALCULATED SUM
  // - i) On ITC as per 4A = Total 4A × (Residential / Total Area) - AUTO-CALCULATED
  // - ii) Previous Month Adjustment - EDITABLE
  // - iii) On Other reversal = -Total(4B)(2) × (Residential / Total Area) - AUTO-CALCULATED
  // - 4(B)(2) = SUM of sub-rows - AUTO-CALCULATED
  const partialITCCalculatedValues = useMemo(() => {
    if (!isReversalClient) return null;
    return computePartialItcSplit({
      section4A: itcData.section4A,
      section4B: itcData.section4B,
      commercialArea,
      residentialArea,
      exclusiveItc: isPartialITCClient ? fsiCredit : null,
    });
  }, [isReversalClient, isPartialITCClient, commercialArea, residentialArea, itcData.section4A, itcData.section4B, fsiCredit]);

  // Pull the derived split whenever a partial-ITC client is selected.
  const areaSeq = useRef(0);
  const fetchProjectAreas = useCallback(async () => {
    const seq = ++areaSeq.current;
    if (!isPartialITCClient || !selectedClient) { setProjectAreas(null); return; }
    const { data } = await supabase
      .from('builder_project_areas')
      .select('residential_sqm, commercial_sqm')
      .eq('client_id', selectedClient);
    if (seq !== areaSeq.current) return;
    const rows = (data || []) as unknown as { residential_sqm: number; commercial_sqm: number }[];
    if (!rows.length) { setProjectAreas(null); return; }
    setProjectAreas({
      residential: rows.reduce((s2, r) => s2 + (Number(r.residential_sqm) || 0), 0),
      commercial: rows.reduce((s2, r) => s2 + (Number(r.commercial_sqm) || 0), 0),
      projects: rows.length,
    });
  }, [isPartialITCClient, selectedClient]);
  useEffect(() => { void fetchProjectAreas(); }, [fetchProjectAreas]);

  // Adopting the derived figures is a deliberate act, not automatic: the areas
  // drive a real reversal, so changing them silently under a filed period would
  // be the wrong default.
  const handleSyncAreas = async () => {
    if (!selectedClient || !projectAreas) return;
    setIsSyncingAreas(true);
    try {
      const { error } = await supabase.from('clients').update({
        commercial_area: projectAreas.commercial,
        residential_area: projectAreas.residential,
      }).eq('id', selectedClient);
      if (error) throw error;
      setClients(prev => prev.map(c => c.id === selectedClient
        ? { ...c, commercial_area: projectAreas.commercial, residential_area: projectAreas.residential }
        : c));
      toast.success('Carpet areas updated from the project master');
    } catch (e) {
      toast.error(`Could not sync: ${(e as Error).message}`);
    } finally {
      setIsSyncingAreas(false);
    }
  };

  // Another person's change to this summary or to what its rows are linked from.
  useLiveChanges(
    ['itc_summaries', 'itc_versions', 'filing_status', 'bills_not_in_2b', 'twob_import_docs', 'twob_ever_filed', 'rcm_data', 'builder_fsi_workings',
      'gstr3b_adjustments', 'gst_running_updates', 'clients', 'builder_projects', 'builder_units'],
    { clientId: selectedClient, period: selectedMonth, minGapMs: 5_000 },
    async (e) => {
      if (touched(e, 'clients')) await fetchClients(true);
      if (touched(e, 'builder_projects', 'builder_units')) await fetchProjectAreas();
      if (!selectedClient || !selectedMonth) return;
      // A Save reads and checks the row itself; the change is looked at again after it.
      if (savingRef.current) throw new Error('ITC Summary is being saved; read again after it.');
      const links = ['bills_not_in_2b', 'twob_import_docs', 'twob_ever_filed', 'rcm_data', 'builder_fsi_workings'] as const;
      const [r] = await Promise.all([
        touched(e, 'itc_summaries', 'filing_status') ? fetchITCSummary({ quiet: true }) : null,
        touched(e, 'bills_not_in_2b', 'twob_ever_filed', 'filing_status') ? fetchRecoData(true) : null,
        touched(e, 'twob_import_docs') ? fetchImport2BEligible(true) : null,
        touched(e, 'rcm_data', 'builder_fsi_workings') ? fetchRCMTotals(true) : null,
        touched(e, 'gstr3b_adjustments') ? loadTable4(true) : null,
        touched(e, 'gst_running_updates') ? fetchGSTUpdateReminder(true) : null,
        touched(e, 'itc_versions', 'itc_summaries') ? fetchVersions() : null,
      ]);
      if (r?.changed && !r.conflicts) noteLiveUpdate(only(e, 'itc_summaries'), 'ITC Summary');
      else if (!e.reset && e.changes.some((c) => (links as readonly string[]).includes(c.table))) noteLiveUpdate(only(e, ...links), 'Figures linked to ITC Summary');
    },
  );

  const conflicts = useMemo<EditConflict[]>(() => {
    const LABEL = { igst: 'IGST', cgst: 'CGST', sgst: 'SGST', reasons: 'Reason' } as const;
    const show = (v: string | number) => (typeof v === 'number' ? v.toLocaleString('en-IN') : v);
    return itcConflictRows(sheet.data, sheet.base, sheet.open).map((c) => ({
      key: c.key,
      title: `${c.sec.replace('section', '')} ${c.row.srNo} ${c.row.particular}`,
      fields: c.fields.map((f) => ({ label: LABEL[f.field], mine: show(f.mine), theirs: show(f.theirs) })),
    }));
  }, [sheet]);
  const settle = (key: string, mine: boolean) => {
    const { data, base, open } = sheetRef.current;
    putSheet({ data: mine ? data : takeItcRow(data, base, open, key), open: new Set([...open].filter((k) => !k.startsWith(`${key}|`))) });
  };

  // Handle cell value change with CGST/SGST sync
  const handleCellChange = (section: keyof ITCData, rowIndex: number, field: 'igst' | 'cgst' | 'sgst', value: string) => {
    if (editLocked) return;

    const numValue = parseFloat(value) || 0;
    
    setItcData(prev => {
      const newData = { ...prev };
      const newSection = [...newData[section]];
      
      // Update the changed field
      newSection[rowIndex] = { ...newSection[rowIndex], [field]: numValue };
      
      // Auto-sync CGST and SGST: when one changes, update the other to match
      if (field === 'cgst') {
        newSection[rowIndex] = { ...newSection[rowIndex], sgst: numValue };
      } else if (field === 'sgst') {
        newSection[rowIndex] = { ...newSection[rowIndex], cgst: numValue };
      }
      
      newData[section] = newSection;

      // Auto-link 4(d) 1.1 to 4(a) 5.4 value
      if (section === 'section4A' && newSection[rowIndex].srNo === '5.4') {
        const { igst, cgst, sgst } = newSection[rowIndex];
        newData.section4D = newData.section4D.map(row => (row.srNo === '1.1' ? { ...row, igst, cgst, sgst } : row));
      }
      // 4(d)(1) = 1.1 + 1.2, after any change to either
      newData.section4D = with4D1Total(newData.section4D);

      return newData;
    });
  };

  // Handle reasons change
  const handleReasonsChange = (section: keyof ITCData, rowIndex: number, value: string) => {
    if (editLocked) return;
    
    setItcData(prev => {
      const newData = { ...prev };
      const newSection = [...newData[section]];
      newSection[rowIndex] = { ...newSection[rowIndex], reasons: value };
      newData[section] = newSection;
      return newData;
    });
  };

  // Save to database
  const handleSave = async () => {
    if (!selectedClient || !selectedMonth) return;
    if (import2BReadFailed) {
      toast.error('Rows 5.1 and 5.3 could not be read from Import 2B, so they show 0. Reload the page before saving.');
      return;
    }
    if (filedFiguresError) {
      toast.error(`Rows 4B(2)(i), 5.4 and 4D(1.2) could not be read (${filedFiguresError}), so they show 0. Nothing was saved; reload the page before saving.`);
      return;
    }

    if (sheetRef.current.open.size) {
      toast.error('Someone else changed a figure you are editing. Choose which value to keep at the top of the page, then save.');
      return;
    }
    const read = readRef.current;
    if (!read || !read.key.startsWith(`${selectedClient}|${selectedMonth}|`)) {
      toast.error('The saved summary of this month has not been read yet. Nothing was saved; try again in a moment.');
      return;
    }

    // Validate reasons - minimum 40 characters if any text is entered
    const allRows = [...itcData.section4A, ...itcData.section4B, ...itcData.section4D];
    const invalidReasons = allRows.filter(r => r.reasons && r.reasons.trim().length > 0 && r.reasons.trim().length < 40);
    if (invalidReasons.length > 0) {
      toast.error('Reasons must be at least 40 characters long. Please update the reasons column.');
      return;
    }

    // Check if GST Update Sheet entries exist for this client/month and all have remarks_checked
    try {
      // Convert selectedMonth "01/2026" to GST Update format "Jan-26"
      const [monthNum, year] = selectedMonth.split('/');
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const monthName = monthNames[parseInt(monthNum) - 1];
      const gstMonth = `${monthName}-${year.slice(-2)}`;

      const { data: gstEntries, error: gstError } = await supabase
        .from('gst_running_updates')
        .select('id, remarks, update_effect_month')
        .eq('client_id', selectedClient)
        .eq('update_effect_month', gstMonth);

      if (!gstError && gstEntries && gstEntries.length > 0) {
        // Check if any entry has no remarks or is missing the tick
        const uncheckedEntries = gstEntries.filter(e => !e.remarks || !e.remarks.trim());
        if (uncheckedEntries.length > 0) {
          toast.error('Cannot save ITC Summary: GST Update Sheet entries exist for this month. Please ensure all entries have remarks filled and checkbox ticked on the GST Update Sheet first.');
          return;
        }
      }
    } catch (checkErr) {
      console.error('Error checking GST updates:', checkErr);
    }

    setIsSaving(true);
    savingRef.current = true;
    try {
      // No-ITC builder clients: force what actually gets PERSISTED to match
      // the locked figures on screen, rather than trusting itcData.section4B
      // as-is. The on-screen (1)/(i)/(ii)/(iii) cells already render from
      // total4A directly (not from itcData.section4B — see the render
      // above), so without this, a Save could persist a stale raw value
      // that never matched what the CA was looking at when they clicked it.
      const dataToSave = isNoItcClient
        ? {
            ...itcData,
            section4B: itcData.section4B.map(row => {
              if (row.srNo === '(1)') {
                return { ...row, igst: total4A.igst, cgst: total4A.cgst, sgst: total4A.sgst };
              }
              if (row.srNo === '(2)' || row.srNo === '(i)' || row.srNo === '(ii)' || row.srNo === '(iii)') {
                return { ...row, igst: 0, cgst: 0, sgst: 0 };
              }
              return row;
            }),
          }
        : itcData;

      const payload = {
        client_id: selectedClient,
        period_month: selectedMonth,
        data: JSON.parse(JSON.stringify(dataToSave)) as Json,
        updated_at: new Date().toISOString(),
      };

      // Written only while the saved summary is the one this page read. When
      // it is not, it is read again and joined with what is typed here; the
      // save goes on by itself only if nobody's figures changed (a lock, say).
      let row: { id: string; updated_at: string | null } | null = null;
      for (let tries = 0; tries < 3 && !row; tries += 1) {
        const now = readRef.current;
        const q = now?.id
          ? supabase.from('itc_summaries').update(payload).eq('id', now.id)
          : null;
        const { data, error } = q
          ? await (now!.stamp ? q.eq('updated_at', now!.stamp) : q.is('updated_at', null)).select('id, updated_at')
          : await supabase.from('itc_summaries').insert([payload]).select('id, updated_at');
        if (error && error.code !== '23505') throw error; // 23505: someone saved the month's first summary
        row = data?.[0] ?? null;
        if (row) break;
        if (!stillShown(selectedClient, selectedMonth)) {
          toast.error('This month was saved by someone else at the same time. Nothing was saved; open it again and check it.');
          return;
        }
        const r = await fetchITCSummary({ quiet: true });
        if (!r || r.changed || r.conflicts) {
          toast.warning('Nothing was saved yet: someone else saved this month while you were working. Their figures are on the screen now and your typing is kept. Check them and save again.', { duration: 12000 });
          return;
        }
      }
      if (!row) throw new Error('the summary keeps being changed elsewhere. Nothing was saved; try again in a moment.');
      if (stillShown(selectedClient, selectedMonth)) {
        // What was saved is the new base; anything typed meanwhile stays unsaved.
        const saved = dataToSave as ITCData;
        readRef.current = { key: readRef.current?.key ?? read.key, id: row.id, stamp: row.updated_at, saved };
        putSheet({ base: saved });
        setItcSummaryId(row.id);
      }

      // Save version snapshot
      try {
        const { data: maxV } = await supabase.from('itc_versions').select('version_number').eq('client_id', selectedClient).eq('period_month', selectedMonth).order('version_number', { ascending: false }).limit(1);
        const nextV = (maxV?.[0]?.version_number || 0) + 1;
        await supabase.from('itc_versions').update({ is_current: false }).eq('client_id', selectedClient).eq('period_month', selectedMonth);
        await supabase.from('itc_versions').insert([{ client_id: selectedClient, period_month: selectedMonth, version_number: nextV, version_data: JSON.parse(JSON.stringify(dataToSave)), updated_by: user?.id, is_current: true, action_type: 'SAVE' }]);
        fetchVersions();
      } catch (vErr) { console.error('Error saving ITC version:', vErr); }

      toast.success('ITC Summary saved successfully');
    } catch (error: any) {
      console.error('Error saving ITC summary:', error);
      toast.error('Failed to save: ' + error.message);
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleUnlock = async () => {
    if (!itcSummaryId) return;

    try {
      const { error } = await supabase
        .from('itc_summaries')
        .update({ is_locked: false })
        .eq('id', itcSummaryId);

      if (error) throw error;
      setIsLocked(false);
      await fetchITCSummary({ quiet: true });
      toast.success('ITC Summary Sheet unlocked successfully');
    } catch (error: any) {
      toast.error('Failed to unlock: ' + error.message);
    }
  };

  // Fetch ITC versions
  const versionSeq = useRef(0);
  const fetchVersions = useCallback(async () => {
    const seq = ++versionSeq.current;
    if (!selectedClient || !selectedMonth) {
      setVersions([]);
      setLastSavedBy(null);
      return;
    }
    try {
      const { data: versionsData } = await supabase
        .from('itc_versions')
        .select('*')
        .eq('client_id', selectedClient)
        .eq('period_month', selectedMonth)
        .order('version_number', { ascending: false });

      const userIds = [...new Set((versionsData || []).map(v => v.updated_by).filter(Boolean))];
      let userMap: Record<string, { name: string; role: string }> = {};
      if (userIds.length > 0) {
        const { data: profiles } = await supabase.from('profiles').select('user_id, first_name').in('user_id', userIds);
        const { data: roles } = await supabase.from('user_roles').select('user_id, role').in('user_id', userIds);
        (profiles || []).forEach(p => { userMap[p.user_id] = { name: p.first_name, role: '' }; });
        (roles || []).forEach(r => { if (userMap[r.user_id]) userMap[r.user_id].role = r.role; });
      }
      // 4(D)(1) = 1.1 + 1.2 in every view of a version (preview, restore,
      // download), whatever the version saved there.
      const withD1 = (d: unknown) => {
        const data = d as ITCData | null;
        return data && Array.isArray(data.section4D) ? { ...data, section4D: with4D1Total(data.section4D) } : d;
      };
      const formatted = (versionsData || []).map(v => ({
        id: v.id, versionNumber: v.version_number || 1, versionData: withD1(v.version_data),
        updatedBy: userMap[v.updated_by]?.name || 'Unknown', updatedByRole: userMap[v.updated_by]?.role || '',
        updatedAt: v.updated_at, isCurrent: v.is_current || false, actionType: v.action_type || 'SAVE',
        restoredFromVersionId: v.restored_from_version_id,
      }));
      if (seq !== versionSeq.current) return;
      setVersions(formatted);
      
      // Set last saved by from latest version
      if (formatted.length > 0) {
        const latest = formatted[0];
        setLastSavedBy({
          name: latest.updatedBy,
          role: latest.updatedByRole || '',
          time: latest.updatedAt,
          version: latest.versionNumber,
        });
      } else {
        setLastSavedBy(null);
      }
    } catch (error) { console.error('Error fetching ITC versions:', error); }
  }, [selectedClient, selectedMonth]);

  useEffect(() => { if (selectedClient && selectedMonth) fetchVersions(); }, [selectedClient, selectedMonth, fetchVersions]);

  const handleRestoreVersion = async (version: GenericVersion) => {
    if (!selectedClient || !selectedMonth) return;
    try {
      const restored = version.versionData as ITCData;
      // 4(D)(1) = 1.1 + 1.2, whatever the version saved there.
      const versionData: ITCData = { ...restored, section4D: with4D1Total(restored.section4D || []) };
      setItcData(versionData);
      // Save as RESTORE
      const { data: maxV } = await supabase.from('itc_versions').select('version_number').eq('client_id', selectedClient).eq('period_month', selectedMonth).order('version_number', { ascending: false }).limit(1);
      const nextV = (maxV?.[0]?.version_number || 0) + 1;
      await supabase.from('itc_versions').update({ is_current: false }).eq('client_id', selectedClient).eq('period_month', selectedMonth);
      await supabase.from('itc_versions').insert([{ client_id: selectedClient, period_month: selectedMonth, version_number: nextV, version_data: JSON.parse(JSON.stringify(versionData)), updated_by: user?.id, is_current: true, action_type: 'RESTORE', restored_from_version_id: version.id }]);
      toast.success(`Restored to version ${version.versionNumber}`);
      fetchVersions();
      setShowVersionHistory(false);
    } catch (error) { toast.error('Failed to restore version'); }
  };

  const handleDownloadVersion = (version: GenericVersion) => {
    try {
      const saved = version.versionData as ITCData;
      if (!saved) {
        toast.error('Invalid version data');
        return;
      }
      // 4(D)(1) = 1.1 + 1.2, whatever the version saved there.
      const versionData: ITCData = { ...saved, section4D: with4D1Total(saved.section4D || []) };

      const workbook = XLSX.utils.book_new();
      const sheetData: any[][] = [
        ['ITC Summary - Version ' + version.versionNumber],
        [`Client: ${selectedClientData?.name}`, '', '', `Month: ${selectedMonth}`],
        [`Saved: ${new Date(version.updatedAt).toLocaleString()}`, '', '', `By: ${version.updatedBy}`],
        [],
        ['Sr. No.', 'Particulars', 'IGST', 'CGST', 'SGST', 'Reasons'],
      ];

      const addSection = (label: string, rows: ITCRow[]) => {
        sheetData.push([label]);
        for (const row of (rows || [])) {
          sheetData.push([
            row.srNo || '',
            row.particular || '',
            row.igst || 0,
            row.cgst || 0,
            row.sgst || 0,
            row.reasons || '',
          ]);
        }
        sheetData.push([]);
      };

      // Section 4B for a Partial ITC builder client uses the calculated
      // split: (1) = Rule 42/43 reversal, (2) = 2B-reco / 180-day reversal.
      const addSection4B = (rows: ITCRow[]) => {
        sheetData.push(['Section 4B - ITC Reversed']);
        const split = isReversalClient
          ? computePartialItcSplit({
              section4A: versionData.section4A,
              section4B: rows,
              commercialArea,
              residentialArea,
              exclusiveItc: isPartialITCClient ? fsiCredit : null,
            })
          : null;
        for (const row of (rows || [])) {
          if (split && row.srNo === '(1)' && row.particular.includes('Calculation of Ineligible ITC')) {
            const v = split.row1Reclassified;
            sheetData.push([row.srNo, row.particular, v.igst, v.cgst, v.sgst, row.reasons || '']);
            continue;
          }
          if (split && row.particular === 'i) On ITC as per 4A') {
            const v = split.onITCAsPerA;
            sheetData.push([row.srNo, row.particular, v.igst, v.cgst, v.sgst, row.reasons || '']);
            continue;
          }
          if (split && row.particular.includes('On Other reversal')) {
            const v = split.onOtherReversal;
            sheetData.push([row.srNo, row.particular, v.igst, v.cgst, v.sgst, row.reasons || '']);
            continue;
          }
          if (split && row.srNo === '(2)' && row.particular === 'Others') {
            const v = split.row2Reclassified;
            sheetData.push([row.srNo, row.particular, v.igst, v.cgst, v.sgst, row.reasons || '']);
            continue;
          }
          if (split && row.particular === 'ITC Reversal for the previous months, if any.') {
            sheetData.push([row.srNo, row.particular, row.igst || 0, row.cgst || 0, row.sgst || 0, row.reasons || '']);
            continue;
          }
          sheetData.push([row.srNo || '', row.particular || '', row.igst || 0, row.cgst || 0, row.sgst || 0, row.reasons || '']);
        }
        sheetData.push([]);
      };

      addSection('Section 4A - ITC Available', versionData.section4A);
      addSection4B(versionData.section4B);
      addSection('Section 4D - Ineligible ITC', versionData.section4D);

      const sheet = XLSX.utils.aoa_to_sheet(sheetData);
      sheet['!cols'] = [
        { wch: 10 }, { wch: 45 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 30 }
      ];
      XLSX.utils.book_append_sheet(workbook, sheet, 'ITC Summary');
      XLSX.writeFile(workbook, `ITC_Version_${version.versionNumber}_${selectedClientData?.name?.replace(/\s+/g, '_')}_${selectedMonth.replace('/', '-')}.xlsx`);
      toast.success(`Downloaded version ${version.versionNumber}`);
    } catch (error) {
      console.error('Error downloading version:', error);
      toast.error('Failed to download version');
    }
  };

  // Total (5) of section 4A, shown as its own row on screen and in exports.
  const total5 = computeSection4ATotal5(itcData.section4A);

  // Total 4A = rows 1-4 + Total (5)
  const total4A = computeTotal4A(itcData.section4A);

  // Total 4B calculation differs for Partial ITC clients. No-ITC clients
  // don't compute a Total 4B at all — it's forced to equal total4A exactly
  // (see noItcSection4B below), which is what actually guarantees Net ITC
  // (4C) = 0 rather than relying on section4B's raw rows happening to sum
  // to the right figure.
  const total4B = useMemo(
    () => isNoItcClient
      ? total4A
      : computeTotal4B({
          isPartialITCClient: isReversalClient, section4B: itcData.section4B, partial: partialITCCalculatedValues,
        }),
    [itcData.section4B, isReversalClient, partialITCCalculatedValues, isNoItcClient, total4A],
  );

  // Net ITC (4C) = 4A - 4B
  const net4C = computeNet4C(total4A, total4B);

  const totalReclaimed = itcData.section4A
    .filter(r => r.srNo === '5.4' || r.srNo === '5.5')
    .reduce((acc, r) => acc + r.igst + r.cgst + r.sgst, 0);

  // Total Reversal for Partial ITC also needs special handling. No-ITC:
  // same as total4B above, forced to total4A rather than read from
  // section4B's raw rows.
  const totalReversal = useMemo(() => {
    if (isNoItcClient) {
      return total4A.igst + total4A.cgst + total4A.sgst;
    }
    if (isReversalClient && partialITCCalculatedValues) {
      // Use auto-calculated values (sum is the same whether read before or
      // after reclassification — using the reclassified fields for clarity).
      const row1Vals = partialITCCalculatedValues.row1Reclassified;
      const row2Vals = partialITCCalculatedValues.row2Reclassified;

      return (row1Vals.igst + row1Vals.cgst + row1Vals.sgst) +
             (row2Vals.igst + row2Vals.cgst + row2Vals.sgst);
    } else {
      return itcData.section4B
        .filter(r => !r.isHeader)
        .reduce((acc, r) => acc + r.igst + r.cgst + r.sgst, 0);
    }
  }, [itcData.section4B, isReversalClient, partialITCCalculatedValues, isNoItcClient, total4A]);

  const formatNumber = (num: number): string => {
    // Handle -0 case by converting to 0
    if (num === 0 || Object.is(num, -0)) return '0';
    return num.toLocaleString('en-IN');
  };

  // Row 5.3 is linked by the auto-link effect; this holds it read-only on data
  // set without that effect too (another user's save, a restored version).
  const rowAutoLinked = (section: keyof ITCData, row: ITCRow) =>
    !!row.isAutoLinked || (creditNotesLinked && section === 'section4A' && row.srNo === '5.3');

  // One figure cell (IGST / CGST / SGST): an inline input on rows staff type
  // into, plain right-aligned text everywhere else.
  const renderEditableCell = (section: keyof ITCData, rowIndex: number, row: ITCRow, field: 'igst' | 'cgst' | 'sgst') => {
    const canEdit = row.editable && !editLocked && !rowAutoLinked(section, row);
    // Row 5.2 alone takes a negative head: a booked credit note that was
    // parked Not in Books is reduced there (takesNegativeHead).
    const negativeOk = takesNegativeHead(section, row.srNo);
    // While typing, 5.2's cell shows the text as typed: a lone "-" reads as ""
    // (badInput), and held as a number React would reset it to the figure,
    // so "-500" typed would come out as 500.
    const draftKey = `${section}:${rowIndex}:${field}`;
    const shown = negativeOk && cellDraft?.key === draftKey ? cellDraft.text : row[field];

    if (canEdit) {
      return (
        <td className={cn(WS_TD, 'bg-primary/[0.03] p-0')}>
          <Input
            type="number"
            value={shown}
            onChange={(e) => {
              const numVal = parseFloat(e.target.value) || 0;
              if (numVal < 0 && !negativeOk) {
                setNegativeValueError('Negative values are allowed only in row 5.2 of ITC Summary.');
                setTimeout(() => setNegativeValueError(null), 3000);
                return;
              }
              if (negativeOk) {
                setCellDraft({ key: draftKey, text: e.target.value });
                // "-" so far: keep the figure until a number is typed.
                if (e.target.value === '' && e.target.validity?.badInput) return;
              }
              handleCellChange(section, rowIndex, field, e.target.value);
            }}
            onBlur={negativeOk ? () => setCellDraft(null) : undefined}
            min={negativeOk ? undefined : 0}
            aria-label={`${row.srNo || row.particular} ${field.toUpperCase()}`}
            className={cn(WS_CELL_INPUT, 'text-right tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none')}
          />
        </td>
      );
    }
    return <td className={WS_TD_NUM}>{formatNumber(row[field])}</td>;
  };

  const handleExportPDF = () => {
    if (!canExportData()) { toast.error('Needs the Export data permission — ask a GST Manager to add it to your position'); return; }
    if (!selectedClientData) {
      toast.error('Please select a client first');
      return;
    }
    
    exportITCSummaryToPDF({
      clientName: selectedClientData.name,
      clientGstin: selectedClientData.gstin,
      month: selectedMonth,
      itcData,
      total5,
      total4A,
      total4B,
      net4C,
      totalReclaimed,
      totalReversal,
      isLocked,
      partialITC: isReversalClient ? partialITCCalculatedValues : null,
    });
    
    toast.success('PDF exported successfully');
  };

  const inr = (n: number) => n.toLocaleString('en-IN');

  // "Auto-linked" / "Auto-calculated" pill after a row's particulars.
  const autoBadge = (label: 'Auto-linked' | 'Auto-calculated') => (
    <Badge variant="secondary" className="ml-2 gap-1 whitespace-nowrap px-1.5 align-middle text-[10px] font-medium">
      <Lock className="h-3 w-3" />
      {label}
    </Badge>
  );

  // Option 3 (the firm, 14 Oct 2026): ITC that the 2B flow would otherwise give
  // but that is typed here is marked in red, with what 2B gives. Row 5.1 is
  // typed for Liberal and No-ITC clients (never computed for them, see the
  // auto-link effect); row 5.2 has no 2B source for any client. An audit found
  // Aug-26 ITC typed in 5.1 for 11 Liberal clients with no 2B behind it.
  // Row 5.3 is typed for Liberal and No-ITC clients too; once the month's
  // import has read the credit notes it is marked against them.
  const typedNotFrom2B = (section: keyof ITCData, row: ITCRow): { detail: string } | null => {
    if (section !== 'section4A') return null;
    const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    // Head by head (src/lib/itcHeads.ts, as on the GSTR-3B page): row 5.2 may
    // hold a negative head, and heads that cancel must not hide a typed row or pass as equal.
    const versus = (g: { igst: number; cgst: number; sgst: number }) => (headsEqual(row, g)
      ? ': the typed figure equals it'
      : headsDifferOnly(row, g) ? ': the same total, but the heads differ' : `: difference ₹${inr(typed - (g.igst + g.cgst + g.sgst))}`);
    const typed = row.igst + row.cgst + row.sgst;
    if (row.srNo === '5.1' && (isLiberalClient || isNoItcClient)) {
      const g = { igst: eligibleFromImport2B.igst + reversalFromReco.igst, cgst: eligibleFromImport2B.cgst + reversalFromReco.cgst, sgst: eligibleFromImport2B.sgst + reversalFromReco.sgst };
      const twob = g.igst + g.cgst + g.sgst;
      if (!headsTyped(row) && !headsTyped(g)) return null;
      return { detail: `2B gives ₹${inr(twob)} (IGST ${inr(g.igst)}, CGST ${inr(g.cgst)}, SGST ${inr(g.sgst)})${versus(g)}` };
    }
    if (row.srNo === '5.2' && headsTyped(row)) {
      return { detail: 'No 2B source: check it against the Not in Books list on 2B Reconciliation' };
    }
    if (row.srNo === '5.3' && (isLiberalClient || isNoItcClient) && notesFromImport2B) {
      const g = creditNotesFromImport2B;
      const twob = g.igst + g.cgst + g.sgst;
      if (!headsTyped(row) && !headsTyped(g)) return null;
      return { detail: `2B credit notes give ₹${inr(twob)} (IGST ${inr(g.igst)}, CGST ${inr(g.cgst)}, SGST ${inr(g.sgst)})${versus(g)}` };
    }
    return null;
  };
  const typedMark = (section: keyof ITCData, row: ITCRow) => {
    const t = typedNotFrom2B(section, row);
    if (!t) return null;
    return (
      <span className="mt-0.5 block text-[11px] font-medium text-destructive" title="Typed in ITC Summary, not taken from 2B">
        <Badge variant="outline" className="mr-1.5 border-destructive/50 px-1.5 align-middle text-[10px] font-semibold text-destructive">
          Typed, not from 2B
        </Badge>
        {t.detail}
      </span>
    );
  };

  // Reasons column: an inline input on every value row.
  const reasonCell = (section: keyof ITCData, idx: number, row: ITCRow) => (
    <td className={cn(WS_TD, 'border-r-0 p-0')}>
      <Input
        type="text"
        value={row.reasons || ''}
        onChange={(e) => handleReasonsChange(section, idx, e.target.value)}
        placeholder="Reason…"
        aria-label={`Reason for ${row.srNo || row.particular}`}
        className={WS_CELL_INPUT}
        disabled={editLocked}
      />
    </td>
  );

  // A computed (read-only) row: fixed figures, a badge, and the reason input.
  const computedRow = (
    key: string,
    section: keyof ITCData,
    idx: number,
    row: ITCRow,
    vals: { igst: number; cgst: number; sgst: number },
    badge: 'Auto-linked' | 'Auto-calculated',
  ) => (
    <tr key={key} className={cn(WS_TR, LOCKED_ROW)}>
      <td className={cn(WS_TD, 'text-muted-foreground')}>{row.srNo}</td>
      <td className={WS_TD}>{row.particular}{autoBadge(badge)}</td>
      <td className={WS_TD_NUM}>{formatNumber(vals.igst)}</td>
      <td className={WS_TD_NUM}>{formatNumber(vals.cgst)}</td>
      <td className={WS_TD_NUM}>{formatNumber(vals.sgst)}</td>
      <td className={cn(WS_TD_NUM, 'font-medium')}>{formatNumber(vals.igst + vals.cgst + vals.sgst)}</td>
      {reasonCell(section, idx, row)}
    </tr>
  );

  // An ordinary row: editable figures where the row allows it.
  const lineRow = (key: string, section: keyof ITCData, idx: number, row: ITCRow) => {
    const auto = rowAutoLinked(section, row);
    return (
      <tr key={key} className={cn(WS_TR, auto && LOCKED_ROW)}>
        <td className={cn(WS_TD, 'text-muted-foreground')}>{row.srNo}</td>
        <td className={WS_TD}>
          {row.particular}
          {auto && autoBadge('Auto-linked')}
          {auto && section === 'section4A' && row.srNo === '5.3' && (
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              From Import 2B: supplier credit notes for this month, Matched and Mismatched
            </span>
          )}
          {!auto && typedMark(section, row)}
          {section === 'section4A' && row.srNo === '5.1' && heldInImport2B > 0 && (
            <span className="mt-0.5 block text-[11px] font-medium text-destructive">
              {import2BHeldMessage(heldInImport2B)}
            </span>
          )}
        </td>
        {renderEditableCell(section, idx, row, 'igst')}
        {renderEditableCell(section, idx, row, 'cgst')}
        {renderEditableCell(section, idx, row, 'sgst')}
        <td className={cn(WS_TD_NUM, 'font-medium')}>{inr(row.igst + row.cgst + row.sgst)}</td>
        {reasonCell(section, idx, row)}
      </tr>
    );
  };

  // Sub-heading row inside a section, e.g. 4A (5) "All other ITC".
  const subHeadingRow = (key: string, row: ITCRow) => (
    <tr key={key} className="bg-muted/30 font-medium">
      <td className={cn(WS_TD, 'text-muted-foreground')}>{row.srNo}</td>
      <td colSpan={6} className={cn(WS_TD, 'border-r-0')}>{row.particular}</td>
    </tr>
  );

  // Section heading row: 4 (A), 4 (B), 4 (D).
  const sectionRow = (code: string, label: string) => (
    <tr className={WS_TR_HEADING}>
      <td className={WS_TD}>{code}</td>
      <td colSpan={6} className={cn(WS_TD, 'border-r-0')}>{label}</td>
    </tr>
  );

  // Total row: Total (5), Total (4A), Total (4B), 4 (C).
  const totalRow = (code: string, label: React.ReactNode, vals: { igst: number; cgst: number; sgst: number }, className: string = WS_TR_TOTAL) => (
    <tr className={className}>
      <td className={WS_TD}>{code}</td>
      <td className={WS_TD}>{label}</td>
      <td className={WS_TD_NUM}>{inr(vals.igst)}</td>
      <td className={WS_TD_NUM}>{inr(vals.cgst)}</td>
      <td className={WS_TD_NUM}>{inr(vals.sgst)}</td>
      <td className={WS_TD_NUM}>{inr(vals.igst + vals.cgst + vals.sgst)}</td>
      <td className={cn(WS_TD, 'border-r-0')} />
    </tr>
  );

  // Total (4A) − 4A(3) RCM ITC. Total (5) (5.1+5.2−5.3+5.4+5.5) never
  // includes RCM ITC — row (3) is a separate top-level 4A line, not one of the
  // 5.x sub-rows — so "Excl RCM" means Total 4A minus the RCM row, full stop;
  // 5.4/5.5 are ordinary non-RCM reclaim components of ITC Available.
  const rcmRow3 = itcData.section4A.find(r => r.srNo === '(3)') || { igst: 0, cgst: 0, sgst: 0 };
  const exclRcm = { igst: total4A.igst - rcmRow3.igst, cgst: total4A.cgst - rcmRow3.cgst, sgst: total4A.sgst - rcmRow3.sgst };
  const headSplit = (v: { igst: number; cgst: number; sgst: number }) => `IGST ${inr(v.igst)} · CGST ${inr(v.cgst)} · SGST ${inr(v.sgst)}`;
  const net4CTotal = net4C.igst + net4C.cgst + net4C.sgst;

  return (
    <div className={WS_PAGE}>
      {/* v3: one header row (title and the wrapper's tabs); the pickers, save
          stamp and the sheet's actions share one context bar below. */}
      <PageHeader
        compact
        title="ITC Summary"
        subtitle="Input Tax Credit for the month"
        icon={<Receipt />}
        tabs={headerTabs}
      />

      <ContextBar
        pickers={
          <>
            <label className="w-full min-w-0 space-y-0.5 sm:w-72">
              <span className={WS_FILTER_LABEL}>Client</span>
              <SearchableSelect
                options={clients.map(c => ({ value: c.id, label: c.name, sublabel: c.gstin }))}
                value={selectedClient}
                onValueChange={setSelectedClient}
                placeholder="Search client…"
                searchPlaceholder="Type to search clients..."
                emptyText="No clients found."
                disabled={!isStaffRole() && clients.length <= 1}
                className={WS_CONTROL}
              />
            </label>
            <label className="w-40 min-w-0 space-y-0.5">
              <span className={WS_FILTER_LABEL}>Return period</span>
              <SearchableMonthSelect
                options={monthOptions}
                value={selectedMonth}
                onValueChange={setSelectedMonth}
                placeholder="Select month"
                className={WS_CONTROL}
              />
            </label>
          </>
        }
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
            <ChangeHistoryButton page="itc" clientId={selectedClient} month={selectedMonth} />
            {selectedClient && (
              <Button
                variant="outline"
                size="sm"
                className={WS_BTN}
                onClick={handleExportPDF}
                disabled={!canExportData()}
                title={canExportData() ? undefined : 'Needs the Export data permission — ask a GST Manager to add it to your position'}
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Export PDF</span>
              </Button>
            )}
            {selectedClient && !editLocked && (
              <Button
                size="sm"
                className={cn(WS_BTN, 'px-3')}
                onClick={handleSave}
                disabled={isSaving || import2BReadFailed}
                title={import2BReadFailed ? 'Rows 5.1 and 5.3 could not be read from Import 2B. Reload the page before saving.' : undefined}
              >
                {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                {isSaving ? 'Saving…' : 'Save changes'}
              </Button>
            )}
            <MoreMenu
              items={[
                {
                  key: 'versions',
                  label: 'Versions',
                  icon: <History />,
                  onSelect: () => setShowVersionHistory(true),
                  hidden: !(canViewVersions && selectedClient),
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

      {/* Version History Dialog */}
      <GenericVersionHistoryDialog
        open={showVersionHistory && canViewVersions}
        onOpenChange={setShowVersionHistory}
        versions={versions}
        onRestore={handleRestoreVersion}
        onDownload={handleDownloadVersion}
        onView={undefined}
        onVersionDeleted={fetchVersions}
        title="Version History"
        subtitle={`${selectedClientData?.name || ''} - ${selectedMonth}`}
        tableName="itc_versions"
      />

      {!selectedClient ? (
        <Card>
          <CardContent className="p-4">
            <TableEmptyState
              icon={<AlertCircle className="h-5 w-5" />}
              title="No client selected"
              description="Pick a client above to see its ITC Summary."
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <EditConflicts conflicts={conflicts} onKeep={(k) => settle(k, true)} onTake={(k) => settle(k, false)} />

          {/* Negative value error message */}
          {negativeValueError && (
            <InfoBanner tone="error" lead="Cannot save.">{negativeValueError}</InfoBanner>
          )}

          {/* GST Update Sheet reminder */}
          {gstUpdateCount > 0 && (
            <InfoBanner tone="warn" lead="An effect is written on GST Update Sheet.">
              Make sure that effect is given.{' '}
              <span className="text-muted-foreground">(Entries found: {gstUpdateCount})</span>
            </InfoBanner>
          )}

          {/* Lock indicator - No unlock button here, only on Filing Status page */}
          {isLocked && (
            <InfoBanner tone="warn" lead={canEditLocked ? 'The return for this period has been filed.' : 'This sheet is locked.'}>
              {canEditLocked
                ? 'You can still edit (Edit locked months) — changes do not reach the filed return.'
                : 'The return has been filed.'}
            </InfoBanner>
          )}

          {/* Headline figures (v3: one row of plain tiles; they sum the statement, they do not filter it). */}
          <KpiStrip
            items={[
              { key: 'excl-rcm', label: 'Total ITC excl. RCM · 4A − 4A(3)', value: `₹${inr(exclRcm.igst + exclRcm.cgst + exclRcm.sgst)}`, hint: headSplit(exclRcm) },
              { key: 'rcm', label: 'RCM ITC', value: `₹${inr(rcmTotals.igst + rcmTotals.cgst + rcmTotals.sgst)}`, hint: headSplit(rcmTotals) },
              { key: 'reclaimed', label: 'Reclaimed · 5.4 + 5.5', value: `₹${inr(totalReclaimed)}`, hint: 'IGST + CGST + SGST', tone: totalReclaimed > 0 ? 'ok' : 'neutral' },
              { key: 'reversal', label: 'Reversal · 4(B)', value: `₹${inr(totalReversal)}`, hint: 'IGST + CGST + SGST', tone: totalReversal > 0 ? 'warn' : 'neutral' },
              { key: 'net', label: 'Net ITC · 4(C) = 4A − 4B', value: `₹${inr(net4CTotal)}`, hint: headSplit(net4C), tone: net4CTotal < 0 ? 'error' : 'ok' },
            ]}
          />

          {/* ITC Summary statement */}
          <TableCard
            title={selectedClientData?.name ?? 'ITC Summary'}
            description={<>ITC summary for the month <span className="font-medium text-foreground">{selectedMonth}</span>{selectedClientData?.gstin && <> · <span className="font-mono text-xs">{selectedClientData.gstin}</span></>}</>}
            actions={
              <>
                {isLocked && <Badge variant="warning" className="gap-1 text-[10px] font-medium"><Lock className="h-3 w-3" />Locked</Badge>}
                <GSTPortalLink
                  clientId={selectedClient}
                  clientName={selectedClientData?.name}
                />
              </>
            }
            bodyClassName="space-y-3"
          >
              <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh]')}>
                <table className={cn(WS_TABLE, 'min-w-[860px]')} aria-label="ITC Summary">
                  <thead>
                    <tr>
                      <th className={cn(WS_TH, 'w-16')}>No.</th>
                      <th className={cn(WS_TH, 'min-w-[16rem]')}>Particulars</th>
                      <th className={cn(WS_TH, 'w-28 text-right')}>IGST</th>
                      <th className={cn(WS_TH, 'w-28 text-right')}>CGST</th>
                      <th className={cn(WS_TH, 'w-28 text-right')}>SGST</th>
                      <th className={cn(WS_TH, 'w-32 text-right')}>Total</th>
                      <th className={cn(WS_TH, 'w-48 border-r-0')}>Reasons</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* Section 4A */}
                    {sectionRow('4 (A)', 'ITC Available')}
                    {itcData.section4A.map((row, idx) => (
                      <React.Fragment key={`4a-${idx}`}>
                        {row.isHeader
                          ? subHeadingRow(`4a-h-${idx}`, row)
                          : lineRow(`4a-r-${idx}`, 'section4A', idx, row)}
                        {/* Insert Total (5) row after row 5.5 */}
                        {row.srNo === '5.5' && totalRow(
                          'Total (5)',
                          <>
                            <span className="font-normal text-muted-foreground">Total (5) = 5.1+5.2-5.3+5.4+5.5</span>
                            {/* Credit notes in 5.3 can exceed the month's ITC in a head; the portal takes no negative 4A(5). */}
                            {(total5.igst < -0.005 || total5.cgst < -0.005 || total5.sgst < -0.005) && (
                              <span className="mt-0.5 block text-[11px] font-medium text-destructive">
                                Negative in {[['IGST', total5.igst], ['CGST', total5.cgst], ['SGST', total5.sgst]].filter(([, v]) => (v as number) < -0.005).map(([h]) => h).join(', ')}:
                                GSTR-3B shows 0 in 4A(5) and adds the excess to 4B(2) Others.
                                {isReversalClient && ' A negative 4B(1) below (Total 4A under zero) is likewise filed as 0 and taken off 4B(2) Others; net ITC is the same.'}
                              </span>
                            )}
                          </>,
                          total5,
                          'bg-muted/40 font-medium',
                        )}
                      </React.Fragment>
                    ))}
                    {totalRow('', 'Total (4A)', total4A)}

                    {/* Section 4B */}
                    {sectionRow('4 (B)', 'ITC Reversed')}
                    {itcData.section4B.map((row, idx) => {
                      // Handle header rows differently (for Partial ITC structure)
                      if (row.isHeader) {
                        return subHeadingRow(`4b-${idx}`, row);
                      }

                      // No-ITC builder clients: (1) is locked to mirror the whole of
                      // total4A (computed synchronously above, not via an effect —
                      // see the comment on the auto-link effect for why), and (2)'s
                      // sub-rows are locked to 0. (2)'s own header row never shows
                      // value columns regardless (see the isHeader branch above), so
                      // nothing further is needed there.
                      if (isNoItcClient) {
                        if (row.srNo === '(1)') {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, total4A, 'Auto-linked');
                        }
                        if (row.srNo === '(i)' || row.srNo === '(ii)' || row.srNo === '(iii)') {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, { igst: 0, cgst: 0, sgst: 0 }, 'Auto-linked');
                        }
                      }

                      // For Partial ITC: Use calculated values for auto-calculated rows
                      if (isReversalClient && partialITCCalculatedValues) {
                        // (1) = Rule 42/43 carpet-area reversal only (main1Calculated).
                        if (row.srNo === '(1)' && row.particular.includes('Calculation of Ineligible ITC')) {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, partialITCCalculatedValues.row1Reclassified, 'Auto-calculated');
                        }
                        // i) On ITC as per 4A - auto-calculated
                        if (row.particular === 'i) On ITC as per 4A') {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, partialITCCalculatedValues.onITCAsPerA, 'Auto-calculated');
                        }
                        // iii) On Other reversal = -Total(4B)(2) × (Residential / Total Area) - AUTO-CALCULATED
                        if (row.particular.includes('On Other reversal')) {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, partialITCCalculatedValues.onOtherReversal, 'Auto-calculated');
                        }
                        // (2) Others = 2B-reco / 180-day reversal (row2Calculated).
                        if (row.srNo === '(2)' && row.particular === 'Others') {
                          return computedRow(`4b-${idx}`, 'section4B', idx, row, partialITCCalculatedValues.row2Reclassified, 'Auto-calculated');
                        }
                      }

                      return lineRow(`4b-${idx}`, 'section4B', idx, row);
                    })}
                    {totalRow('', 'Total (4B)', total4B)}

                    {/* Section 4C */}
                    {totalRow('4 (C)', 'Net ITC available for the month (A − B)', net4C, 'bg-success/10 font-bold')}

                    {/* Section 4D */}
                    {sectionRow('4 (D)', 'Other Details')}
                    {itcData.section4D.map((row, idx) => lineRow(`4d-${idx}`, 'section4D', idx, row))}
                  </tbody>
                </table>
              </div>

              {/* Area Breakdown Table for Partial ITC Clients */}
              {isPartialITCClient && (
                <div className="flex justify-end">
                  <div className={cn(WS_TABLE_WRAP, 'w-full sm:w-auto')}>
                    <table className={cn(WS_TABLE, 'sm:min-w-[18rem]')} aria-label="Carpet area split">
                      <tbody>
                        <tr>
                          <td className={WS_TD}>Commercial area</td>
                          <td className={cn(WS_TD_NUM, 'border-r-0')}>{commercialArea.toLocaleString('en-IN')}</td>
                        </tr>
                        <tr>
                          <td className={WS_TD}>Residential area</td>
                          <td className={cn(WS_TD_NUM, 'border-r-0')}>{residentialArea.toLocaleString('en-IN')}</td>
                        </tr>
                        <tr className={WS_TR_TOTAL}>
                          <td className={WS_TD}>Total</td>
                          <td className={cn(WS_TD_NUM, 'border-r-0')}>{(commercialArea + residentialArea).toLocaleString('en-IN')}</td>
                        </tr>
                        {commercialArea + residentialArea > 0 && (
                          <tr>
                            <td className={cn(WS_TD, 'border-b-0 text-muted-foreground')}>Reversal share (residential)</td>
                            <td className={cn(WS_TD_NUM, 'border-b-0 border-r-0')}>
                              {((residentialArea / (commercialArea + residentialArea)) * 100).toFixed(2)}%
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* GSTR-3B Adjustments in Table 4 (e.g. the Builder ITC
                  reversal at completion, posted to 4B(1)): GSTR-3B and the
                  next month's GST Receivable Reco count them on top of this
                  summary. Typing them into 4B(1) here would count them twice. */}
              {table4Adj && table4Adj.key === `${selectedClient}|${selectedMonth}` && (() => {
                const { a5, b1 } = table4Adj.adj;
                const has = (h: ReversalTotals) => !!(h.igst || h.cgst || h.sgst);
                const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                const heads = (h: ReversalTotals) => `IGST ₹${fmt(h.igst)}, CGST ₹${fmt(h.cgst)}, SGST ₹${fmt(h.sgst)}`;
                const inReturn = {
                  igst: net4C.igst + (isNoItcClient ? 0 : a5.igst - b1.igst),
                  cgst: net4C.cgst + (isNoItcClient ? 0 : a5.cgst - b1.cgst),
                  sgst: net4C.sgst + (isNoItcClient ? 0 : a5.sgst - b1.sgst),
                };
                return (
                  <Note tone="info">
                    GSTR-3B adds this month's GSTR-3B Adjustments on top of this summary
                    {has(b1) && <>: 4(B)(1) reversal {heads(b1)}</>}
                    {has(a5) && <>{has(b1) ? '; ' : ': '}4(A)(5) ITC {heads(a5)}</>}.
                    {!isNoItcClient && (!isReversalClient || !has(a5)) && <> Net ITC 4(C) in the return: {heads(inReturn)}.</>}
                    {' '}The next month's GST Receivable Reco counts them too (a negative head credits nothing).
                    Do not type them into 4(B)(1) here; change them under GSTR-3B Adjustments.
                  </Note>
                );
              })()}

              {/* No-ITC builder: 4(B)(1) is locked to mirror the whole of
                  4(A), and 4(B)(2) is locked to 0 — there is no carpet-area
                  mix to show, and no reliance on 2B reconciliation's own
                  eligible/reversal split either. */}
              {isNoItcClient && (
                <Note tone="info">
                  No-ITC builder client — every rupee in 4(A), regardless of source, is
                  reversed in full at 4(B)(1). Row 5.1 stays open for you to enter the ITC
                  found each period; 4(B)(1)/(2) update automatically and Net ITC (4C) is
                  always nil.
                </Note>
              )}

              {/* Derived from the builder project master — offered, not imposed. */}
              {isPartialITCClient && projectAreas && (
                <div className="rounded-md border px-3 py-2">
                  {(() => {
                    const derivedTotal = projectAreas.residential + projectAreas.commercial;
                    const matches = Math.abs(projectAreas.commercial - commercialArea) < 0.01
                      && Math.abs(projectAreas.residential - residentialArea) < 0.01;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs">
                          <p className="font-medium">
                            From the project master
                            <span className="font-normal text-muted-foreground">
                              {' '}({projectAreas.projects} project{projectAreas.projects > 1 ? 's' : ''})
                            </span>
                          </p>
                          <p className="text-muted-foreground">
                            Commercial {projectAreas.commercial.toLocaleString('en-IN')} ·
                            {' '}Residential {projectAreas.residential.toLocaleString('en-IN')} sq m
                            {derivedTotal > 0 && (
                              <> · reversal share{' '}
                                {((projectAreas.residential / derivedTotal) * 100).toFixed(2)}%</>
                            )}
                          </p>
                        </div>
                        {matches ? (
                          <Badge variant="success" className="text-[10px] font-medium">
                            Matches the figures in use
                          </Badge>
                        ) : canUnlockSheets() && !isLocked ? (
                          <Button size="sm" variant="outline" className={WS_BTN} onClick={handleSyncAreas} disabled={isSyncingAreas}>
                            {isSyncingAreas && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Use project figures
                          </Button>
                        ) : (
                          <Badge variant="warning" className="text-[10px] font-medium">
                            Differs from the figures in use
                          </Badge>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
          </TableCard>

          {/* Where the work continues: GSTR-3B Table 4 reads these figures. */}
          <NextStepCard
            to="/gstr3b"
            icon={<FileCheck2 />}
            title={`GSTR-3B for ${selectedMonth}`}
            description={`Table 4 of the draft reads these figures, net ITC ₹${inr(net4CTotal)}.`}
          />
        </>
      )}
      
      {selectedClient && selectedClientData && (
        <ClearDataDialog
          open={showClearData && canClearData()}
          onOpenChange={setShowClearData}
          module="ITC Summary"
          clientId={selectedClient}
          clientName={selectedClientData.name}
          onCleared={() => void fetchITCSummary({ fresh: true })}
        />
      )}
    </div>
  );
};

export default ITCSummaryPage;

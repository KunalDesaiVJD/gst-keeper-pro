import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useDevice } from '@/lib/device';
import TwoBPhone from '@/pages/phone/monthly/TwoBPhone';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FileText, Save, Loader2, Trash2, Upload, Info, Edit3, CloudDownload, Download, ArrowRight } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { ContextBar, SaveStamp, KpiStrip, MoreMenu, InfoBanner, TableCard, NextStepCard, type MenuAction } from '@/components/page';
import { useLocation } from 'react-router-dom';
import { ChangeHistoryButton } from '@/components/history/ChangeHistoryButton';
import ClearDataDialog from '@/components/dialogs/ClearDataDialog';
import SuspendedRecoOverrideDialog from '@/components/dialogs/SuspendedRecoOverrideDialog';
import { exportSuspendedRecoToExcel } from '@/utils/suspendedRecoExcelExport';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fetchFiledFigures } from '@/lib/itcAutoLink';
import { noItcCurrentTotal, readSuspendedRecoInputs, typedBooks } from '@/lib/suspendedRecoCalc';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import { toast } from 'sonner';
import { parseElectronicCreditCsv, previousPeriodMonthKey, formatPeriodLabel } from '@/utils/parseElectronicCreditCsv';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_PAGE, WS_BTN, WS_TABLE, WS_TH, WS_TD, WS_TD_NUM, WS_TR, WS_TR_TOTAL, WS_FILTER_LABEL, WS_CONTROL, WS_CELL_INPUT,
} from '@/components/workspace/theme';
import ManualSourceAllowanceControl from '@/components/manualSource/ManualSourceAllowanceControl';
import Gstr3bGateNote from '@/components/reco/Gstr3bGateNote';
import { fetchManualSourceAllowances, liveAllowance, staffNames, type ManualSourceAllowance } from '@/lib/manualSource';
import {
  extensionCanPull, fetchRecoLog, fmtDateTime, needsExtensionMessage, openingManualState, openingSourceText, pulledLabel, recordManualOpening,
  recordOverride, recoLogActionLabel, recoScope, suspendedSavePayload, type OpeningSource, type RecoLogEntry,
} from '@/lib/recoSources';
import RecoPullFailedNote from '@/components/reco/RecoPullFailedNote';
import { checkGstr3bPushGate, headsTally, type Gstr3bGateResult } from '@/lib/gstr3bPushGate';
import { noPortalLinkToast } from '@/lib/portalLinkToast';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { holdSetters } from '@/lib/loadSetters';
import { markOf, saveMonthRow, SAVED_MEANWHILE, type ReadMark } from '@/lib/guardedMonthRow';
import { useMergedFields } from '@/hooks/useMergedFields';
import { EditConflicts } from '@/components/live/EditConflicts';

/** Dense workspace table; the last column drops its right rule (the wrapper draws it). */
const TABLE_CLS = cn(WS_TABLE, '[&_tr>*:last-child]:border-r-0');

/** A one-line banner whose full explanation opens under it (v3: long help behind a link, every word kept). */
const HelpBanner: React.FC<{ lead: React.ReactNode; summary: React.ReactNode; linkLabel?: string; children: React.ReactNode }> = ({
  lead, summary, linkLabel = 'Why', children,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1">
      <InfoBanner
        lead={lead}
        action={
          <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(o => !o)}>
            {open ? 'Hide' : linkLabel}
          </button>
        }
      >
        {summary}
      </InfoBanner>
      {open && <p className="rounded-lg border bg-muted/30 px-3.5 py-2 text-xs leading-relaxed text-muted-foreground">{children}</p>}
    </div>
  );
};

const SCOPE = recoScope('suspended');

/** What is typed here: the opening (months before 06/2026) and a No-ITC promoter's books closing ('' : not typed, the list's). */
const NOTHING_TYPED = { openingCgst: 0, openingSgst: 0, openingIgst: 0, booksCgst: '', booksSgst: '', booksIgst: '' };
const TYPED_LABEL = {
  openingCgst: 'Opening CGST', openingSgst: 'Opening SGST', openingIgst: 'Opening IGST',
  booksCgst: 'Books closing CGST', booksSgst: 'Books closing SGST', booksIgst: 'Books closing IGST',
};
type BooksHeads = { cgst: number; sgst: number; igst: number };
const booksText = (b: BooksHeads | null) => ({ booksCgst: b ? String(b.cgst) : '', booksSgst: b ? String(b.sgst) : '', booksIgst: b ? String(b.igst) : '' });

interface Client {
  id: string;
  name: string;
  gstin: string;
  registration_date?: string;
}

const SuspendedRecoDesktop: React.FC = () => {
  const { user, can, isStaffRole, canManualOverride, canExportData, canClearData } = useAuth();
  // A tab of the 2B and RCM page (its header row is the wrapper's), or its own route.
  const embeddedInTabs = useLocation().pathname !== '/suspended-reco';
  const { selectedMonth, setSelectedMonth } = useMonth();
  const { selectedClientId, setSelectedClientId } = useClient();
  const [clients, setClients] = useState<Client[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // The month's figures could not be read (a filed month's recorded figures
  // among them, docs §13): Save, Upload, Not Applicable and Override stay off
  // until a reload reads them, so a stale Current Total (another client's or
  // month's) is never saved for Filing Status to check (fail closed).
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showClearData, setShowClearData] = useState(false);
  const [lastSavedBy, setLastSavedBy] = useState<{ name: string; role: string; time: string } | null>(null);
  // Opening balance portal values (editable for legacy <Jun-26; for Jun-26+ set via Upload/NA/Override flow)
  const typed = useMergedFields<typeof NOTHING_TYPED>(NOTHING_TYPED);
  const { openingCgst, openingSgst, openingIgst } = typed.values;
  const setOpeningCgst = (v: number) => typed.set({ openingCgst: v });
  const setOpeningSgst = (v: number) => typed.set({ openingSgst: v });
  const setOpeningIgst = (v: number) => typed.set({ openingIgst: v });

  // Opening balance source-tracking metadata (Jun-26+ only)
  const [openingSource, setOpeningSource] = useState<OpeningSource>('manual');
  const [openingCsvPeriodMonth, setOpeningCsvPeriodMonth] = useState<string | null>(null);
  const [openingCsvUploadedAt, setOpeningCsvUploadedAt] = useState<string | null>(null);
  const [openingCsvUploadedBy, setOpeningCsvUploadedBy] = useState<string | null>(null);
  const [openingCsvUploaderName, setOpeningCsvUploaderName] = useState<string | null>(null);
  const [openingOverrideJustification, setOpeningOverrideJustification] = useState<string | null>(null);
  const [openingOverrideAt, setOpeningOverrideAt] = useState<string | null>(null);
  const [openingOverrideBy, setOpeningOverrideBy] = useState<string | null>(null);
  const [openingOverriderName, setOpeningOverriderName] = useState<string | null>(null);
  const [showOverrideDialog, setShowOverrideDialog] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Pulled from the portal (who, when), the manual entry the Firm Admin
  // allowed, and the change log (Jun-26+; migration 20261021120000).
  const [openingPulledAt, setOpeningPulledAt] = useState<string | null>(null);
  const [openingPullerName, setOpeningPullerName] = useState<string | null>(null);
  const [openingAllowanceId, setOpeningAllowanceId] = useState<string | null>(null);
  const [openingPortalEmpty, setOpeningPortalEmpty] = useState(false);
  const [allowances, setAllowances] = useState<ManualSourceAllowance[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [recoLog, setRecoLog] = useState<RecoLogEntry[]>([]);
  const [gate, setGate] = useState<Gstr3bGateResult | null>(null);
  const [gateLoading, setGateLoading] = useState(false);
  const gateSeq = useRef(0);

  // Current total - auto-calculated from ITC Summary: (4B2i + 4B2ii) - (5.4 + 5.5)
  const [portalCgst, setPortalCgst] = useState<number>(0);
  const [portalSgst, setPortalSgst] = useState<number>(0);
  const [portalIgst, setPortalIgst] = useState<number>(0);

  // Books values (auto-linked from 2B)
  const [listBooksCgst, setBooksCgst] = useState<number>(0);
  const [listBooksSgst, setBooksSgst] = useState<number>(0);
  const [listBooksIgst, setBooksIgst] = useState<number>(0);
  // A No-ITC promoter (Builder + NO_ITC): the current total follows ITC
  // Summary and the books closing may be typed (20261117100000, docs §8).
  const [noItc, setNoItc] = useState(false);
  const { booksCgst: bc, booksSgst: bs, booksIgst: bi } = typed.values;
  const booksTyped = useMemo<BooksHeads | null>(() => (bc || bs || bi ? { cgst: Number(bc) || 0, sgst: Number(bs) || 0, igst: Number(bi) || 0 } : null), [bc, bs, bi]);
  const setBooksTyped = (b: BooksHeads | null) => typed.set(booksText(b));
  const booksCgst = noItc && booksTyped ? booksTyped.cgst : listBooksCgst;
  const booksSgst = noItc && booksTyped ? booksTyped.sgst : listBooksSgst;
  const booksIgst = noItc && booksTyped ? booksTyped.igst : listBooksIgst;

  const selectedClientData = clients.find(c => c.id === selectedClientId);
  const isStaff = isStaffRole();

  // Generate month options - limited to +2 months future (aligned with dashboard)
  const generateMonthOptions = useMemo(() => {
    const months: { value: string; label: string }[] = [];
    const now = new Date();
    const maxFutureMonths = 2;
    
    const client = clients.find(c => c.id === selectedClientId);
    let startDate = new Date(now.getFullYear(), now.getMonth() - 12, 1);
    
    if (client?.registration_date) {
      const regDate = new Date(client.registration_date);
      startDate = new Date(regDate.getFullYear(), regDate.getMonth(), 1);
    }
    
    const futureLimit = new Date(now.getFullYear(), now.getMonth() + maxFutureMonths, 1);
    let currentDate = new Date(startDate);
    
    while (currentDate <= futureLimit) {
      const value = `${String(currentDate.getMonth() + 1).padStart(2, '0')}/${currentDate.getFullYear()}`;
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const label = `${monthNames[currentDate.getMonth()]} ${currentDate.getFullYear()}`;
      months.push({ value, label });
      currentDate.setMonth(currentDate.getMonth() + 1);
    }
    
    return months.sort((a, b) => {
      const [aM, aY] = a.value.split('/').map(Number);
      const [bM, bY] = b.value.split('/').map(Number);
      return bY * 12 + bM - (aY * 12 + aM);
    });
  }, [clients, selectedClientId]);

  // Fetch clients
  const fetchClients = useCallback(async (quiet = false) => {
    let query = supabase
      .from('clients')
      .select('id, name, gstin, registration_date')
      .order('name');
    
    if (user && !isStaff) {
      query = query.eq('id', user.id);
    }
    
    const { data, error } = await query;
    
    if (error) {
      if (quiet) throw error;
      console.error('Error fetching clients:', error);
      return;
    }
    setClients(data || []);
    
    if (!isStaff && data && data.length > 0 && !selectedClientId) {
      setSelectedClientId(data[0].id);
    }
  }, [user, isStaff, selectedClientId, setSelectedClientId]);

  // The month's row as last read (its updated_at guards the Save), and the
  // setters one load goes through: a quiet one applies them all at once.
  const readRef = useRef<({ key: string } & ReadMark) | null>(null);
  const loadSeq = useRef(0);
  const savingRef = useRef(false);
  const LOAD = {
    setAllowances, setBooksCgst, setBooksIgst, setBooksSgst, setLastSavedBy, setLoadError, setNames, setNoItc, setOpeningAllowanceId, setOpeningCsvPeriodMonth, setOpeningCsvUploadedAt, setOpeningCsvUploadedBy, setOpeningCsvUploaderName, setOpeningOverrideAt, setOpeningOverrideBy, setOpeningOverrideJustification, setOpeningOverriderName, setOpeningPortalEmpty, setOpeningPulledAt, setOpeningPullerName, setOpeningSource, setPortalCgst, setPortalIgst, setPortalSgst, setRecoLog,
  };
  // Fetch suspended reco data
  const fetchData = useCallback(async (o: { quiet?: boolean; fresh?: boolean } = {}): Promise<{ changed: boolean; conflicts: boolean } | null> => {
    if (!selectedClientId || !selectedMonth) return null;
    const seq = ++loadSeq.current;
    const held = holdSetters(LOAD, { quiet: !!o.quiet, isCurrent: () => seq === loadSeq.current });
    const {
      setAllowances, setBooksCgst, setBooksIgst, setBooksSgst, setLastSavedBy, setLoadError, setNames, setNoItc, setOpeningAllowanceId, setOpeningCsvPeriodMonth, setOpeningCsvUploadedAt, setOpeningCsvUploadedBy, setOpeningCsvUploaderName, setOpeningOverrideAt, setOpeningOverrideBy, setOpeningOverrideJustification, setOpeningOverriderName, setOpeningPortalEmpty, setOpeningPulledAt, setOpeningPullerName, setOpeningSource, setPortalCgst, setPortalIgst, setPortalSgst, setRecoLog,
    } = held.set;

    if (!o.quiet) setIsLoading(true);
    setLoadError(null);
    // Nothing of the client or month shown before is kept: a load that fails
    // halfway leaves zeros, never another client's figures.
    setPortalCgst(0); setPortalSgst(0); setPortalIgst(0);
    setBooksCgst(0); setBooksSgst(0); setBooksIgst(0);
    setNoItc(false);
    try {
      // Every read of the month fails closed with the read named (docs §13):
      // a failed read leaves loadError set, which refuses Save, Upload, Not
      // Applicable and Override, never saving zeros over the uploaded opening.
      const inputs = await readSuspendedRecoInputs(selectedClientId, selectedMonth);
      // Fetch portal data from suspended_reco table (opening balance only)
      const suspendedData = inputs.suspended;
      setNoItc(inputs.noItc);
      
      if (suspendedData) {
        const sd = suspendedData as any;

        // Opening-balance source metadata (added Jun-26)
        setOpeningSource((sd.opening_source as OpeningSource) || 'manual');
        setOpeningCsvPeriodMonth(sd.opening_csv_period_month || null);
        setOpeningCsvUploadedAt(sd.opening_csv_uploaded_at || null);
        setOpeningCsvUploadedBy(sd.opening_csv_uploaded_by || null);
        setOpeningOverrideJustification(sd.opening_override_justification || null);
        setOpeningOverrideAt(sd.opening_override_at || null);
        setOpeningOverrideBy(sd.opening_override_by || null);
        setOpeningPulledAt(sd.opening_portal_pulled_at || null);
        setOpeningAllowanceId(sd.opening_allowance_id || null);
        setOpeningPortalEmpty(sd.opening_portal_empty === true);

        // Resolve uploader/overrider/puller first names for the info popover
        const nameMap = await staffNames([sd.opening_csv_uploaded_by, sd.opening_override_by, sd.opening_portal_pulled_by]);
        setOpeningCsvUploaderName(sd.opening_csv_uploaded_by ? (nameMap.get(sd.opening_csv_uploaded_by) || 'Unknown') : null);
        setOpeningOverriderName(sd.opening_override_by ? (nameMap.get(sd.opening_override_by) || 'Unknown') : null);
        setOpeningPullerName(sd.opening_portal_pulled_by ? (nameMap.get(sd.opening_portal_pulled_by) || 'Unknown') : null);

        // Fetch last saved by info
        const updatedBy = sd.updated_by;
        const updatedAt = sd.updated_at;
        if (updatedBy) {
          const { data: profile } = await supabase.from('profiles').select('first_name').eq('user_id', updatedBy).maybeSingle();
          const { data: roleData } = await supabase.from('user_roles').select('role').eq('user_id', updatedBy).maybeSingle();
          setLastSavedBy({
            name: profile?.first_name || 'Unknown',
            role: roleData?.role || '',
            time: updatedAt || '',
          });
        } else {
          setLastSavedBy(null);
        }
      } else {
        setOpeningSource('manual');
        setOpeningCsvPeriodMonth(null);
        setOpeningCsvUploadedAt(null);
        setOpeningCsvUploadedBy(null);
        setOpeningCsvUploaderName(null);
        setOpeningOverrideJustification(null);
        setOpeningOverrideAt(null);
        setOpeningOverrideBy(null);
        setOpeningOverriderName(null);
        setOpeningPulledAt(null);
        setOpeningPullerName(null);
        setOpeningAllowanceId(null);
        setOpeningPortalEmpty(false);
        setLastSavedBy(null);
      }

      // The Firm Admin's manual-entry allowances for this client and month,
      // and the change log of the opening.
      const [allowRows, logRows] = await Promise.all([
        fetchManualSourceAllowances(selectedClientId, selectedMonth, SCOPE).catch(() => [] as ManualSourceAllowance[]),
        fetchRecoLog('suspended', selectedClientId, selectedMonth),
      ]);
      setAllowances(allowRows);
      setRecoLog(logRows);
      setNames(await staffNames([...allowRows.map(a => a.allowed_by), ...logRows.map(l => l.actor_id)]));

      // Calculate "Current Total" using formula: (4B(2)(i) + 4B(2)(ii)) − (5.4 + 5.5)
      // 4B(2)(i) and 5.4 are auto-linked from bills_not_in_2b, so we calculate them live
      // 4B(2)(ii) and 5.5 are editable values stored in ITC summary

      // Helper to match month patterns (same logic as ITC Summary page)
      const getMonthPatterns = (monthStr: string) => {
        const [monthNum, year] = monthStr.split('/');
        const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
        const monthName = monthNames[parseInt(monthNum) - 1] || '';
        const yearShort = year?.slice(-2) || '';
        const yearSingle = year?.slice(-1) || '';
        return { monthName, yearShort, yearSingle, fullYear: year || '', monthNum };
      };

      const monthMatchesFn = (storedMonth: string | null, patterns: ReturnType<typeof getMonthPatterns>): boolean => {
        if (!storedMonth) return false;
        const stored = storedMonth.toLowerCase().trim();
        const { monthName, yearShort, yearSingle, fullYear } = patterns;
        const hasMonth = stored.includes(monthName);
        const hasYear = stored.includes(yearShort) || stored.includes(yearSingle) || stored.includes(fullYear);
        return hasMonth && hasYear;
      };

      const patterns = getMonthPatterns(selectedMonth);

      // 4B(2)(i): reversal bills where reversal_month matches current month
      const reversalBills = inputs.reversalBills;

      const matchingReversals = (reversalBills || []).filter(b => monthMatchesFn(b.reversal_month, patterns));
      const row4B2i = matchingReversals.reduce((acc, b) => ({
        cgst: acc.cgst + (Number(b.input_cgst) || 0),
        sgst: acc.sgst + (Number(b.input_sgst) || 0),
        igst: acc.igst + (Number(b.input_igst) || 0),
      }), { cgst: 0, sgst: 0, igst: 0 });

      // 5.4: reclaim bills where reclaim_month matches current month (excluding EXPENSE_OUT, handled via 4D 1.2)
      const reclaimBills = inputs.reclaimBills;

      const matchingReclaims = (reclaimBills || []).filter(b => monthMatchesFn(b.reclaim_month, patterns));
      // Split the current-month reclaims into their two accounting buckets so
      // BOTH row 5.4 (normal reclaim) and row 4(D) 1.2 (expense-out) are
      // derived from the same source of truth (bills_not_in_2b + subtype flag).
      const normalReclaims = matchingReclaims.filter(b => (b as any).reclaim_subtype !== 'EXPENSE_OUT');
      const expenseOutReclaims = matchingReclaims.filter(b => (b as any).reclaim_subtype === 'EXPENSE_OUT');
      const sumHeads = (bills: typeof matchingReclaims) => bills.reduce((acc, b) => ({
        cgst: acc.cgst + (Number(b.input_cgst) || 0),
        sgst: acc.sgst + (Number(b.input_sgst) || 0),
        igst: acc.igst + (Number(b.input_igst) || 0),
      }), { cgst: 0, sgst: 0, igst: 0 });
      let row54 = sumHeads(normalReclaims);
      let row4D12FromBills = sumHeads(expenseOutReclaims);
      let row4B2iUsed = row4B2i;

      // 4B(2)(ii) and 5.5: read from saved ITC summary (these are editable, not auto-linked)
      let row4B2ii = { cgst: 0, sgst: 0, igst: 0 };
      let row55 = { cgst: 0, sgst: 0, igst: 0 };
      // Manual 4(D)(1.2) entry from ITC Summary. Kept as a fallback so any
      // legacy hand-typed value isn't silently dropped, but the bills-derived
      // amount takes over whenever it's present. See row4D12 below.
      let row4D12FromItc = { cgst: 0, sgst: 0, igst: 0 };

      const itcData = inputs.itcData;

      // A prior month changed after filing: the current total from the
      // figures recorded then; only the books side follows the books (docs
      // §13; computeSuspendedRecoDiff reads it the same way).
      const filed = await fetchFiledFigures(selectedClientId, selectedMonth);
      if (filed) {
        row4B2iUsed = filed.reversal;
        row54 = filed.reclaim;
        row4D12FromBills = filed.expenseOut;
      }

      if (itcData?.data) {
        const itc = itcData.data as any;
        const section4A = itc.section4A || [];
        const section4B = itc.section4B || [];
        const section4D = itc.section4D || [];

        const found4B2ii = section4B.find((r: any) => r.srNo === '(ii)' || r.srNo === '4(B)(2)(ii)' || (r.particular && r.particular.includes('ITC Reversal for previous months')));
        if (found4B2ii) {
          row4B2ii = { cgst: Number(found4B2ii.cgst) || 0, sgst: Number(found4B2ii.sgst) || 0, igst: Number(found4B2ii.igst) || 0 };
        }

        const found55 = section4A.find((r: any) => r.srNo === '5.5');
        if (found55) {
          row55 = { cgst: Number(found55.cgst) || 0, sgst: Number(found55.sgst) || 0, igst: Number(found55.igst) || 0 };
        }

        // 4(D) 1.2 - Reclaim of ITC Reversed due to 180 days rule/Others
        const found4D12 = section4D.find((r: any) => r.srNo === '1.2');
        row4D12FromItc = {
          cgst: Number(found4D12?.cgst) || 0,
          sgst: Number(found4D12?.sgst) || 0,
          igst: Number(found4D12?.igst) || 0,
        };
      }

      // Effective 4(D)(1.2): take whichever is larger per head. If the user
      // ticked "Expense out" on some bills, those flow in automatically via
      // row4D12FromBills — no need to also hand-type into ITC Summary. If they
      // only entered it in ITC Summary (legacy flow), that still wins.
      const row4D12 = {
        cgst: Math.max(row4D12FromBills.cgst, row4D12FromItc.cgst),
        sgst: Math.max(row4D12FromBills.sgst, row4D12FromItc.sgst),
        igst: Math.max(row4D12FromBills.igst, row4D12FromItc.igst),
      };

      // Updated formula: (4B(2)(i) + 4B(2)(ii)) − (5.4 + 5.5 + 4(D) 1.2)
      if (inputs.noItc) {
        // No-ITC promoter: ITC Summary's own rows (its 4B(2) is nil, all of
        // 4A reversed at 4B(1)), never the Not in 2B list's months.
        const p = itcData?.data ? noItcCurrentTotal(itcData.data) : { cgst: 0, sgst: 0, igst: 0 };
        setPortalCgst(p.cgst); setPortalSgst(p.sgst); setPortalIgst(p.igst);
      } else {
        setPortalCgst(row4B2iUsed.cgst + row4B2ii.cgst - row54.cgst - row55.cgst - row4D12.cgst);
        setPortalSgst(row4B2iUsed.sgst + row4B2ii.sgst - row54.sgst - row55.sgst - row4D12.sgst);
        setPortalIgst(row4B2iUsed.igst + row4B2ii.igst - row54.igst - row55.igst - row4D12.igst);
      }

      // Books data from bills_not_in_2b
      const booksData = inputs.booksData;
      
      if (booksData && booksData.length > 0) {
        const filteredData = booksData.filter(row => {
          const reversalBlank = row.reversal_month === null || row.reversal_month === '';
          const reclaimBlank = row.reclaim_month === null || row.reclaim_month === '';
          return reclaimBlank && !reversalBlank;
        });
        
        const totals = filteredData.reduce((acc, row) => ({
          cgst: acc.cgst + (Number(row.input_cgst) || 0),
          sgst: acc.sgst + (Number(row.input_sgst) || 0),
          igst: acc.igst + (Number(row.input_igst) || 0),
        }), { cgst: 0, sgst: 0, igst: 0 });
        
        setBooksCgst(totals.cgst);
        setBooksSgst(totals.sgst);
        setBooksIgst(totals.igst);
      } else {
        setBooksCgst(0);
        setBooksSgst(0);
        setBooksIgst(0);
      }
      if (!held.commit()) return null; // a later read answers
      const key = `${selectedClientId}|${selectedMonth}`;
      const fresh = !!o.fresh || readRef.current?.key !== key;
      const sus = inputs.suspended;
      readRef.current = { key, ...markOf(sus) };
      return typed.receive({
        openingCgst: Number(sus?.opening_cgst) || 0, openingSgst: Number(sus?.opening_sgst) || 0, openingIgst: Number(sus?.opening_igst) || 0,
        ...booksText(inputs.noItc ? typedBooks(sus) : null),
      }, fresh);
    } catch (error: any) {
      if (seq !== loadSeq.current) return null;
      if (o.quiet) throw error;
      setLoadError(error.message);
      toast.error('Failed to fetch data: ' + error.message + '. Reload the page before saving.');
      return null;
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- LOAD's setters and typed.receive never change
  }, [selectedClientId, selectedMonth, typed.receive]);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  useEffect(() => {
    if (selectedClientId && selectedMonth) {
      void fetchData();
    }
  }, [selectedClientId, selectedMonth, fetchData]);

  // Every write of this page saves the Current Total it shows: none runs
  // while the figures are loading or could not be read (fail closed).
  const writeRefused = (): boolean => {
    if (loadError) {
      toast.error(`This month's figures could not be read (${loadError}). Nothing was saved; reload the page before saving.`);
      return true;
    }
    if (isLoading) {
      toast.error('The figures are still loading. Nothing was saved; try again in a moment.');
      return true;
    }
    return false;
  };

  // What the GSTR-3B push gate says for this client and month (database).
  // Only the latest question's answer is shown (a quick client switch must
  // not show the previous client's verdict).
  const checkGate = useCallback(async (quiet = false) => {
    const seq = ++gateSeq.current;
    if (!selectedClientId || !selectedMonth) { setGate(null); setGateLoading(false); return; }
    if (!quiet) setGateLoading(true);
    const g = await checkGstr3bPushGate(selectedClientId, selectedMonth);
    if (seq !== gateSeq.current) return;
    setGate(g);
    setGateLoading(false);
  }, [selectedClientId, selectedMonth]);

  const handleSave = async () => {
    if (!selectedClientId || !selectedMonth) {
      toast.error('Please select a client and month');
      return;
    }
    if (writeRefused()) return;
    if (typed.waiting()) { toast.error('Someone else changed a figure you are editing. Choose which value to keep, then save.'); return; }
    const read = readRef.current;
    if (!read || read.key !== `${selectedClientId}|${selectedMonth}`) { toast.error('The figures are still loading. Nothing was saved; try again in a moment.'); return; }

    setIsSaving(true);
    savingRef.current = true;
    try {
      // From Jun-26 Save carries only the current total snapshot: the opening
      // is the pull's, the allowed manual entry's or the override's to write.
      const saved = await saveMonthRow('suspended_reco', read, suspendedSavePayload({
        clientId: selectedClientId,
        periodMonth: selectedMonth,
        userId: user?.id,
        opening: { cgst: openingCgst, sgst: openingSgst, igst: openingIgst },
        portal: { cgst: portalCgst, sgst: portalSgst, igst: portalIgst },
        ...(noItc ? { books: booksTyped } : {}),
      }));
      if (!saved) {
        await fetchData({ quiet: true });
        toast.warning(SAVED_MEANWHILE, { duration: 12000 });
        return;
      }
      toast.success('Data saved successfully');
      fetchData();
      checkGate();
    } catch (error: any) {
      toast.error('Failed to save: ' + error.message);
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  // Another person's change to this month's figures, or to what they are worked from.
  useLiveChanges(
    ['suspended_reco', 'bills_not_in_2b', 'itc_summaries', 'filing_status', 'twob_ever_filed', 'manual_source_allowances', 'reco_opening_log', 'gst_receivable_reco', 'gstr3b_adjustments', 'clients'],
    { clientId: selectedClientId, period: selectedMonth, minGapMs: 3_000 },
    async (e) => {
      if (savingRef.current) throw new Error('Suspended Reco is being saved; read again after it.');
      if (touched(e, 'clients')) await fetchClients(true);
      const [r] = await Promise.all([fetchData({ quiet: true }), checkGate(true)]);
      const mine = only(e, 'suspended_reco', 'bills_not_in_2b', 'itc_summaries');
      if (r && !r.conflicts && mine.changes.length) noteLiveUpdate(mine, 'Suspended Reco');
    },
  );

  // The live allowance for this client and month, and whether it can still
  // be used: once, and never over a pulled opening (a new pull or an
  // override corrects that).
  const allowance = liveAllowance(allowances, SCOPE);
  const isPulled = openingSource === 'portal' && !!openingPulledAt;
  const canEnterManually = !!allowance && !allowance.used_at && !isPulled;
  // The allowance this opening was entered under; a revoked one no longer counts.
  const { label: manualLabel, revoked: manualRevoked } = openingManualState(allowances, openingAllowanceId, names);

  // Upload: trigger hidden file picker
  const handleUploadClick = () => {
    if (!isStaff) return;
    if (writeRefused()) return;
    fileInputRef.current?.click();
  };

  // Upload: parse selected CSV, validate GSTIN + previous-month presence, save
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;
    if (!selectedClientId || !selectedMonth) {
      toast.error('Select a client and month first.');
      return;
    }
    if (writeRefused()) return;

    setIsSaving(true);
    try {
      const csvText = await file.text();
      const parsed = parseElectronicCreditCsv(csvText);

      const clientGstin = (selectedClientData?.gstin || '').trim().toUpperCase();
      const csvGstin = parsed.gstin.trim().toUpperCase();
      if (!csvGstin) {
        toast.error('Could not read GSTIN from the CSV. Upload rejected.');
        return;
      }
      if (csvGstin !== clientGstin) {
        toast.error(`CSV is for GSTIN ${csvGstin}, but client GSTIN is ${clientGstin}. Upload rejected.`);
        return;
      }

      const prevKey = previousPeriodMonthKey(selectedMonth);
      if (!prevKey) {
        toast.error('Could not determine the previous return period.');
        return;
      }
      const row = parsed.rows.find(r => r.periodMonthKey === prevKey);
      if (!row) {
        toast.error(`CSV has no ${formatPeriodLabel(prevKey)} row. Upload rejected.`);
        return;
      }

      // Only with the manual entry the Firm Admin allowed for this client and
      // month (used once); the database refuses it otherwise.
      if (!user?.id) { toast.error('Sign in again to upload.'); return; }
      await recordManualOpening({
        actorId: user.id,
        kind: 'suspended',
        clientId: selectedClientId,
        periodMonth: selectedMonth,
        source: 'csv',
        opening: { igst: row.closingIgst, cgst: row.closingCgst, sgst: row.closingSgst },
        csvPeriod: row.periodMonthKey,
      });
      await fetchData();
      checkGate();
      toast.success(`Opening balance set from ${formatPeriodLabel(row.periodMonthKey)} closing.`);
    } catch (error: any) {
      toast.error('Failed to import: ' + error.message);
    } finally {
      setIsSaving(false);
    }
  };

  // Not Applicable: silently set zeros + mark source
  const handleNotApplicable = async () => {
    if (!isStaff || !selectedClientId || !selectedMonth) return;
    if (writeRefused()) return;
    setIsSaving(true);
    try {
      if (!user?.id) { toast.error('Sign in again.'); return; }
      await recordManualOpening({
        actorId: user.id,
        kind: 'suspended',
        clientId: selectedClientId,
        periodMonth: selectedMonth,
        source: 'not_applicable',
        opening: { igst: 0, cgst: 0, sgst: 0 },
      });
      await fetchData();
      checkGate();
      toast.success('Marked Not Applicable. Opening balance set to 0.');
    } catch (error: any) {
      toast.error('Failed to save: ' + error.message);
    } finally {
      setIsSaving(false);
    }
  };

  // Override: layer new values + justification on top of existing source.
  // Gated by canManualOverride() (the Firm Admin and GST Managers, 21 Oct
  // 2026) — same check as the button visibility, applied here as
  // defense-in-depth; the database checks it too, and wants a reason.
  const handleOverrideSave = async (values: { cgst: number; sgst: number; igst: number; justification: string }) => {
    if (!canManualOverride() || !selectedClientId || !selectedMonth || !user?.id) return;
    if (writeRefused()) return;
    setIsSaving(true);
    try {
      // Through reco_override_opening: the database checks who acts, keeps
      // the reason and logs the person; the source and the pull stay as they are.
      await recordOverride({
        actorId: user.id,
        kind: 'suspended',
        clientId: selectedClientId,
        periodMonth: selectedMonth,
        opening: { igst: values.igst, cgst: values.cgst, sgst: values.sgst },
        reason: values.justification,
      });
      toast.success('Override saved.');
      await fetchData();
      checkGate();
    } catch (error: any) {
      toast.error('Failed to save override: ' + error.message);
    } finally {
      setIsSaving(false);
    }
  };

  const normalizeZero = (num: number): number => {
    if (Object.is(num, -0)) return 0;
    const rounded = Math.round(num * 100) / 100;
    if (rounded === 0 || Object.is(rounded, -0)) return 0;
    return rounded;
  };

  // Rs.10 rounding tolerance AND new opening-balance flow (Upload/NA/Override)
  // both kick in from Jun-26 (return period 06/2026) onward — so already-filed
  // past months are not retroactively altered.
  const NEW_FLOW_FROM = 202606; // YYYY * 100 + MM
  const monthSortKey = (() => {
    if (!selectedMonth) return 0;
    const [mm, yyyy] = selectedMonth.split('/').map(Number);
    if (!mm || !yyyy) return 0;
    return yyyy * 100 + mm;
  })();
  const useNewFlow = monthSortKey >= NEW_FLOW_FROM;
  const applyTolerance = (value: number): number => {
    if (!useNewFlow) return value;
    return Math.abs(value) <= 10 ? 0 : value;
  };

  // New formula: Difference = Opening Balance + Current Total - As Per Books
  const openingTotal = openingCgst + openingSgst + openingIgst;
  const portalTotal = portalCgst + portalSgst + portalIgst;
  const booksTotal = booksCgst + booksSgst + booksIgst;
  const diffCgst = applyTolerance(normalizeZero(openingCgst + portalCgst - booksCgst));
  const diffSgst = applyTolerance(normalizeZero(openingSgst + portalSgst - booksSgst));
  const diffIgst = applyTolerance(normalizeZero(openingIgst + portalIgst - booksIgst));
  // Derived from the three column diffs above (each already put through the
  // same ₹10 tolerance) rather than re-tolerancing the raw opening+portal-books
  // total on its own — otherwise three individually-forgiven sub-₹10 gaps could
  // stack into a combined raw gap over ₹10 and show a "difference" here even
  // though every column reads 0.
  const diffTotal = normalizeZero(diffCgst + diffSgst + diffIgst);
  // Every head and the total, as the GSTR-3B push gate checks (round 2 of the
  // review): heads that offset (IGST against CGST + SGST) do not tally.
  const diffTallies = headsTally({ cgst: diffCgst, sgst: diffSgst, igst: diffIgst, total: diffTotal });

  const formatNumber = (num: number): string => {
    if (num === 0 || Object.is(num, -0)) return '0';
    const rounded = Math.round(num * 100) / 100;
    if (rounded === 0 || Object.is(rounded, -0)) return '0';
    const formatted = rounded.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return formatted === '-0' ? '0' : formatted;
  };

  const renderEditableCell = (value: number, onChange: (val: number) => void) => {
    if (!isStaff || !can('edit_suspended_reco')) {
      return <span className="block px-2 text-right tabular-nums">{formatNumber(value)}</span>;
    }
    return (
      <Input
        type="number"
        value={value || ''}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
        min="0"
        aria-label="Opening balance amount"
      />
    );
  };

  // A No-ITC promoter's books closing, typed (any staff; Save keeps it).
  const renderBooksCell = (head: 'cgst' | 'sgst' | 'igst') => {
    const shown = { cgst: booksCgst, sgst: booksSgst, igst: booksIgst }[head];
    if (!can('edit_suspended_reco')) return <span className="block px-2 text-right tabular-nums">{formatNumber(shown)}</span>;
    return (
      <Input
        type="number"
        step="0.01"
        value={shown === 0 ? '' : shown}
        onChange={(e) => {
          const v = parseFloat(e.target.value) || 0;
          const base = booksTyped ?? { cgst: listBooksCgst, sgst: listBooksSgst, igst: listBooksIgst };
          setBooksTyped({ ...base, [head]: v });
        }}
        className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
        aria-label={`Closing balance as per books, ${head.toUpperCase()}`}
      />
    );
  };

  // Browser-extension pull: fetch the ledger opening balances from the portal.
  const [extReady, setExtReady] = useState(false);
  const [extVersion, setExtVersion] = useState<string | null>(null);
  const pulledRef = useRef(false);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d: any = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) { setExtReady(true); setExtVersion(typeof d.version === 'string' ? d.version : null); }
      if (d.__gstkPullLedgersResult) {
        if (d.__gstkPullLedgersResult.ok) toast.success('Portal opening in a new tab — type the CAPTCHA there; the opening balance is fetched automatically and appears here when you switch back.');
        else toast.error('Could not start the pull: ' + d.__gstkPullLedgersResult.error);
      }
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    const onFocus = () => { if (pulledRef.current) void fetchData({ quiet: true }).catch(() => undefined); void checkGate(); };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('message', onMsg);
      window.removeEventListener('focus', onFocus);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [fetchData, checkGate]);
  useEffect(() => { checkGate(); }, [checkGate]);
  const pullLedgers = () => {
    if (!selectedClientId || !selectedMonth) { toast.error('Select a client and month first'); return; }
    if (!extReady) { noPortalLinkToast('pull from the portal'); return; }
    // 0.16.0 saves the pull through reco_record_pull, stamped with who asked.
    if (!extensionCanPull(extVersion)) { toast.error(needsExtensionMessage(extVersion)); return; }
    pulledRef.current = true;
    window.postMessage({ __gstkPullLedgers: { clientId: selectedClientId, period_month: selectedMonth, actorId: user?.id ?? null } }, window.location.origin);
  };

  // Where the opening came from, for the Excel export: pulled, manual
  // (allowed by X: reason), overridden (round 2 of the review).
  const exportOpeningSource = () => {
    const exportNames = new Map(names);
    if (openingPullerName) exportNames.set('puller', openingPullerName);
    if (openingOverrideBy && openingOverriderName) exportNames.set(openingOverrideBy, openingOverriderName);
    return openingSourceText(selectedMonth, {
      opening_source: openingSource, opening_portal_pulled_at: openingPulledAt, opening_portal_pulled_by: 'puller',
      opening_portal_empty: openingPortalEmpty, opening_allowance_id: openingAllowanceId,
      opening_override_justification: openingOverrideJustification, opening_override_by: openingOverrideBy,
    }, allowances.find((a) => a.id === openingAllowanceId) ?? null, exportNames);
  };

  // Where the opening came from: pulled (who, when), manual (allowed by
  // whom, why), or neither (then the GSTR-3B push stays locked).
  const sourceBadge = !useNewFlow ? null : (
    <>
      {isPulled
        ? <Badge variant="success" className="px-1.5 text-[10px] font-medium">{pulledLabel(openingPulledAt, openingPullerName, openingPortalEmpty)}</Badge>
        : manualLabel && (openingSource === 'csv' || openingSource === 'not_applicable')
          ? <Badge variant="warning" className="px-1.5 text-[10px] font-medium">{manualLabel[0].toUpperCase() + manualLabel.slice(1)}</Badge>
          : <Badge variant="destructive" className="px-1.5 text-[10px] font-medium">
              {manualRevoked ? 'Manual entry revoked' : openingSource === 'csv' ? 'CSV, not allowed' : openingSource === 'not_applicable' ? 'Not applicable, not allowed' : 'Not pulled'}
            </Badge>}
      {openingOverrideJustification && <Badge variant="warning" className="px-1.5 text-[10px] font-medium">Overridden</Badge>}
    </>
  );

  const handleExportExcel = () => {
    if (!canExportData()) { toast.error('Needs the Export data permission — ask a GST Manager to add it to your position'); return; }
    if (!selectedClientData) return;
    exportSuspendedRecoToExcel({
      clientName: selectedClientData.name,
      clientGstin: selectedClientData.gstin,
      month: selectedMonth,
      openingCgst, openingSgst, openingIgst,
      portalCgst, portalSgst, portalIgst,
      booksCgst, booksSgst, booksIgst,
      diffCgst, diffSgst, diffIgst,
      openingSource: exportOpeningSource(),
    });
    toast.success('Excel exported successfully');
  };

  const moreActions: MenuAction[] = [
    {
      key: 'export',
      label: 'Export Excel',
      icon: <Download />,
      onSelect: handleExportExcel,
      hidden: !selectedClientId,
      disabled: !canExportData(),
      reason: 'Needs the Export data permission — ask a GST Manager to add it to your position',
    },
    {
      key: 'clear',
      label: 'Clear Data',
      icon: <Trash2 />,
      onSelect: () => setShowClearData(true),
      destructive: true,
      hidden: !(canClearData() && selectedClientId),
    },
  ];

  return (
    <div className={WS_PAGE}>
      {/* Header: on the 2B and RCM page this is a tab, whose header row is the wrapper's. */}
      {!embeddedInTabs && (
        <PageHeader
          compact
          title="Suspended Reconciliation"
          subtitle="Compare portal figures with books data"
          icon={<FileText />}
        />
      )}

      {/* One context bar: Client, Month, the save stamp and the page's actions (Pull is the primary). */}
      <ContextBar
        pickers={
          <>
            <label className="flex w-full min-w-0 items-center gap-1.5 sm:w-72">
              <span className={WS_FILTER_LABEL}>Client</span>
              <SearchableSelect
                options={clients.map(c => ({
                  value: c.id,
                  label: c.name,
                  sublabel: c.gstin,
                }))}
                value={selectedClientId}
                onValueChange={setSelectedClientId}
                placeholder="Select Client..."
                searchPlaceholder="Type to search clients..."
                emptyText="No clients found."
                disabled={!isStaff && clients.length <= 1}
                className={cn(WS_CONTROL, 'min-w-0 flex-1')}
              />
            </label>
            <label className="flex w-48 min-w-0 items-center gap-1.5">
              <span className={WS_FILTER_LABEL}>Month</span>
              <SearchableMonthSelect
                options={generateMonthOptions}
                value={selectedMonth}
                onValueChange={setSelectedMonth}
                placeholder="Select Month"
                className={cn(WS_CONTROL, 'min-w-0 flex-1')}
              />
            </label>
          </>
        }
        stamp={lastSavedBy ? (
          <SaveStamp>
            Last saved by <span className="font-medium text-foreground">{lastSavedBy.name}</span>
            {lastSavedBy.role && <span> ({lastSavedBy.role})</span>}
            {lastSavedBy.time && (
              <> on {new Date(lastSavedBy.time).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} {new Date(lastSavedBy.time).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</>
            )}
          </SaveStamp>
        ) : undefined}
        actions={
          <>
            <ChangeHistoryButton page="suspended" clientId={selectedClientId} month={selectedMonth} />
            {isStaff && (
              <Button variant="outline" size="sm" className={WS_BTN} onClick={handleSave} disabled={isSaving || !selectedClientId || isLoading || !!loadError}>
                {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Save Changes
              </Button>
            )}
            {selectedClientId && (
              <Button
                size="sm"
                onClick={pullLedgers}
                disabled={!selectedClientId || !selectedMonth}
                className={cn(WS_BTN, !extReady && 'opacity-80')}
                title={extReady
                  ? 'Pull the opening balance from the portal ledgers (via the browser extension)'
                  : 'GST Keeper extension not detected yet — install/enable it and reload this page'}
              >
                <CloudDownload className="h-3.5 w-3.5" />
                Pull from portal
              </Button>
            )}
            <MoreMenu items={moreActions} />
          </>
        }
      />

      {!selectedClientId ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Please select a client to view suspended reconciliation data.
          </CardContent>
        </Card>
      ) : isLoading ? (
        <Card>
          <CardContent className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </CardContent>
        </Card>
      ) : (
        <>
          <EditConflicts conflicts={typed.conflicts('Suspended Reco of this month', TYPED_LABEL)} onKeep={() => typed.settle(true)} onTake={() => typed.settle(false)} />
          {loadError && (
            <InfoBanner tone="error" lead="The figures of this month could not be read.">
              ({loadError}) Reload the page; until then nothing here can be saved.
            </InfoBanner>
          )}
          {/* Headline tiles: the four totals from the table below. */}
          <KpiStrip
            items={[
              { key: 'opening', label: 'Opening balance · portal', value: formatNumber(openingTotal), hint: `CGST ${formatNumber(openingCgst)} · SGST ${formatNumber(openingSgst)} · IGST ${formatNumber(openingIgst)}` },
              { key: 'current', label: 'Current total · suspended reco', value: formatNumber(portalTotal), hint: `CGST ${formatNumber(portalCgst)} · SGST ${formatNumber(portalSgst)} · IGST ${formatNumber(portalIgst)}` },
              { key: 'books', label: 'Closing balance · books', value: formatNumber(booksTotal), hint: `CGST ${formatNumber(booksCgst)} · SGST ${formatNumber(booksSgst)} · IGST ${formatNumber(booksIgst)}` },
              {
                key: 'diff',
                label: 'Difference',
                value: formatNumber(diffTotal),
                hint: diffTallies ? 'Reconciled' : diffTotal === 0 ? 'Heads differ: each must tally' : 'Opening + current − books',
                tone: diffTallies ? 'ok' : 'error',
              },
            ]}
          />

          {/* Suspended Reconciliation Table */}
          <TableCard
            title={
              <>
                Suspended reconciliation
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="inline-flex items-center text-muted-foreground hover:text-foreground" aria-label="How the difference is worked">
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="max-w-xs text-xs font-normal" align="start">
                    Opening balance as per portal + current total − closing balance as per books, per head.
                  </PopoverContent>
                </Popover>
              </>
            }
            filters={selectedClientData?.gstin ? (
              <span className="text-xs text-muted-foreground">GSTIN <span className="font-mono text-foreground">{selectedClientData.gstin}</span></span>
            ) : undefined}
          >
          <div className="overflow-x-auto rounded-md border bg-card">
            <table className={cn(TABLE_CLS, 'min-w-[640px]')} aria-label="Suspended reconciliation">
              <thead>
                <tr>
                  <th className={cn(WS_TH, 'w-[40%]')}>Particulars</th>
                  <th className={cn(WS_TH, 'text-right')}>CGST</th>
                  <th className={cn(WS_TH, 'text-right')}>SGST</th>
                  <th className={cn(WS_TH, 'text-right')}>IGST</th>
                  <th className={cn(WS_TH, 'text-right')}>Total</th>
                </tr>
              </thead>
              <tbody>
                {/* Opening Balance As Per Portal */}
                <tr className={WS_TR}>
                  <td className={cn(WS_TD, 'align-top font-medium')}>
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>Opening balance as per portal</span>
                        {sourceBadge}
                        {useNewFlow && (openingSource !== 'manual' || recoLog.length > 0) && (
                          <Popover>
                            <PopoverTrigger asChild>
                              <button
                                type="button"
                                className="inline-flex items-center text-muted-foreground hover:text-foreground"
                                aria-label="Opening balance source info"
                              >
                                <Info className="h-3.5 w-3.5" />
                              </button>
                            </PopoverTrigger>
                            <PopoverContent className="text-xs max-w-xs space-y-2" align="start">
                              {isPulled && (
                                <p>
                                  <span className="font-semibold">Source:</span> {pulledLabel(openingPulledAt, openingPullerName, openingPortalEmpty)}, {fmtDateTime(openingPulledAt)}.
                                </p>
                              )}
                              {manualLabel && !isPulled && (
                                <p><span className="font-semibold">Allowed:</span> {manualLabel}.</p>
                              )}
                              {manualRevoked && !isPulled && (
                                <p><span className="font-semibold">Manual entry revoked.</span> It no longer counts. Pull this from the portal.</p>
                              )}
                              {openingSource === 'csv' && openingCsvPeriodMonth && (
                                <p>
                                  <span className="font-semibold">Source:</span> CSV ({formatPeriodLabel(openingCsvPeriodMonth)} closing).
                                  {openingCsvUploaderName && (
                                    <> Uploaded by <span className="font-semibold">{openingCsvUploaderName}</span></>
                                  )}
                                  {openingCsvUploadedAt && (
                                    <> on {new Date(openingCsvUploadedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</>
                                  )}.
                                </p>
                              )}
                              {openingSource === 'not_applicable' && (
                                <p>
                                  <span className="font-semibold">Source:</span> Marked Not Applicable.
                                </p>
                              )}
                              {openingOverrideJustification && (
                                <div className="border-t pt-2">
                                  <p>
                                    <span className="font-semibold">Manually overridden</span>
                                    {openingOverriderName && <> by <span className="font-semibold">{openingOverriderName}</span></>}
                                    {openingOverrideAt && (
                                      <> on {new Date(openingOverrideAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</>
                                    )}.
                                  </p>
                                  <p className="mt-1"><span className="font-semibold">Reason:</span> {openingOverrideJustification}</p>
                                </div>
                              )}
                              {recoLog.length > 0 && (
                                <div className="border-t pt-2">
                                  <p className="font-semibold">History</p>
                                  <ul className="mt-1 space-y-0.5">
                                    {recoLog.map((l) => (
                                      <li key={l.id}>
                                        {fmtDateTime(l.logged_at)}: {recoLogActionLabel(l.action)}
                                        {l.actor_id && <> by {names.get(l.actor_id) || 'Unknown'}</>}
                                        {l.reason && <> ({l.reason})</>}
                                        {l.ext_version && <> · extension {l.ext_version}</>}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </PopoverContent>
                          </Popover>
                        )}
                      </div>
                      {useNewFlow && isStaff && (
                        <div className="flex flex-wrap items-center gap-1">
                          {/* Upload and Not Applicable only with the manual entry the
                              Firm Admin allowed for this client and month (used once). */}
                          {canEnterManually && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                onClick={handleNotApplicable}
                                disabled={!selectedClientId || isSaving || isLoading || !!loadError}
                              >
                                Not Applicable
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 px-2 text-xs"
                                onClick={handleUploadClick}
                                disabled={!selectedClientId || isSaving || isLoading || !!loadError}
                                title="Allowed manual entry: upload the ledger statement (CSV)"
                              >
                                <Upload className="h-3 w-3" />
                                Upload
                              </Button>
                            </>
                          )}
                          {canManualOverride() && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => setShowOverrideDialog(true)}
                              disabled={!selectedClientId || isSaving || isLoading || !!loadError || !(isPulled || manualLabel)}
                              title={isPulled || manualLabel ? 'Override the pulled opening, with a reason' : 'Pull it from the portal first. An override corrects a pulled opening.'}
                            >
                              <Edit3 className="h-3 w-3" />
                              Override
                            </Button>
                          )}
                          {/* Not offered over a pulled month (a manual entry cannot replace it; the pull closes an open one). */}
                          {selectedClientId && !isPulled && (
                            <ManualSourceAllowanceControl
                              clientId={selectedClientId}
                              clientName={selectedClientData?.name}
                              periodMonth={selectedMonth}
                              scope={SCOPE}
                              what="Suspended Reco"
                              allowance={allowance}
                              openingAllowanceId={openingAllowanceId}
                              names={names}
                              onChanged={() => { void fetchData({ quiet: true }).catch(() => undefined); void checkGate(); }}
                            />
                          )}
                        </div>
                      )}
                      {useNewFlow && !isPulled && !manualLabel && (
                        <p className="text-[11px] font-normal text-muted-foreground">
                          Pull this from the portal. If the pull cannot read it (a Nil month included), someone holding Allow a manual upload can allow a manual entry here; then use Not Applicable or Upload.
                        </p>
                      )}
                      {useNewFlow && !isPulled && <RecoPullFailedNote log={recoLog} names={names} />}
                    </div>
                  </td>
                  {useNewFlow ? (
                    <>
                      <td className={WS_TD_NUM}>{formatNumber(openingCgst)}</td>
                      <td className={WS_TD_NUM}>{formatNumber(openingSgst)}</td>
                      <td className={WS_TD_NUM}>{formatNumber(openingIgst)}</td>
                    </>
                  ) : (
                    <>
                      <td className="border-b border-r p-0">{renderEditableCell(openingCgst, setOpeningCgst)}</td>
                      <td className="border-b border-r p-0">{renderEditableCell(openingSgst, setOpeningSgst)}</td>
                      <td className="border-b border-r p-0">{renderEditableCell(openingIgst, setOpeningIgst)}</td>
                    </>
                  )}
                  <td className={cn(WS_TD_NUM, 'bg-muted/30 font-medium')}>
                    {formatNumber(openingTotal)}
                  </td>
                </tr>

                {/* Current Total - Auto-calculated from ITC Summary */}
                <tr className={WS_TR}>
                  <td className={cn(WS_TD, 'font-medium')}>
                    Current total as per suspended reco
                    <p className="mt-0.5 text-[10px] font-normal text-muted-foreground">
                      {noItc
                        ? 'No-ITC builder: (4B(2)(i) + 4B(2)(ii)) − (5.4 + 5.5 + 4(D) 1.2) as on ITC Summary; 4B(2) is nil, all ITC is reversed at 4B(1)'
                        : '(4B(2)(i) + 4B(2)(ii)) − (5.4 + 5.5 + 4(D) 1.2)'}
                    </p>
                  </td>
                  <td className={WS_TD_NUM}>{formatNumber(portalCgst)}</td>
                  <td className={WS_TD_NUM}>{formatNumber(portalSgst)}</td>
                  <td className={WS_TD_NUM}>{formatNumber(portalIgst)}</td>
                  <td className={cn(WS_TD_NUM, 'bg-muted/30 font-medium')}>
                    {formatNumber(portalTotal)}
                  </td>
                </tr>

                {/* As Per Books Row - Auto-linked */}
                <tr className={WS_TR}>
                  <td className={cn(WS_TD, 'font-medium')}>
                    Closing balance as per books
                    {noItc && (
                      <p className="mt-0.5 text-[10px] font-normal text-muted-foreground">
                        {booksTyped
                          ? <>Typed. Not in 2B list: {formatNumber(listBooksCgst + listBooksSgst + listBooksIgst)}.{' '}
                              {isStaff && (
                                <button type="button" className="underline" onClick={() => setBooksTyped(null)}>Use the list</button>
                              )}</>
                          : 'From the Not in 2B list. No-ITC builder: type the books figure to replace it, then Save.'}
                      </p>
                    )}
                  </td>
                  {noItc && isStaff ? (
                    <>
                      <td className="border-b border-r p-0">{renderBooksCell('cgst')}</td>
                      <td className="border-b border-r p-0">{renderBooksCell('sgst')}</td>
                      <td className="border-b border-r p-0">{renderBooksCell('igst')}</td>
                    </>
                  ) : (
                    <>
                      <td className={WS_TD_NUM}>{formatNumber(booksCgst)}</td>
                      <td className={WS_TD_NUM}>{formatNumber(booksSgst)}</td>
                      <td className={WS_TD_NUM}>{formatNumber(booksIgst)}</td>
                    </>
                  )}
                  <td className={cn(WS_TD_NUM, 'bg-muted/30 font-medium')}>
                    {formatNumber(booksTotal)}
                  </td>
                </tr>

                {/* Difference Row: Opening + Current - Books */}
                <tr className={WS_TR_TOTAL}>
                  <td className={cn(WS_TD, 'border-b-0')}>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      Difference
                      <Badge variant={diffTallies ? 'success' : 'destructive'} className="px-1.5 text-[10px] font-medium">
                        {diffTallies ? 'Reconciled' : 'Difference'}
                      </Badge>
                    </span>
                  </td>
                  <td className={cn(WS_TD_NUM, 'border-b-0', diffCgst !== 0 && 'text-destructive-strong')}>{formatNumber(diffCgst)}</td>
                  <td className={cn(WS_TD_NUM, 'border-b-0', diffSgst !== 0 && 'text-destructive-strong')}>{formatNumber(diffSgst)}</td>
                  <td className={cn(WS_TD_NUM, 'border-b-0', diffIgst !== 0 && 'text-destructive-strong')}>{formatNumber(diffIgst)}</td>
                  <td className={cn(WS_TD_NUM, 'border-b-0', diffTotal !== 0 && 'text-destructive-strong')}>{formatNumber(diffTotal)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          </TableCard>

          {useNewFlow && <Gstr3bGateNote compact gate={gate} loading={gateLoading} onRecheck={() => void checkGate()} />}

          <HelpBanner
            lead={useNewFlow ? 'Manual entry rules.' : 'How it is worked.'}
            summary={useNewFlow
              ? 'From Jun-26 a difference of ₹10 or less in a head reads as 0, and the opening comes only from the portal pull.'
              : 'Difference = opening balance as per portal + current total − closing balance as per books.'}
            linkLabel="More"
          >
            Difference = opening balance as per portal + current total − closing balance as per books.
            {useNewFlow && ' From the Jun-26 return period, a difference of ₹10 or less in a tax head reads as 0.'}
            {useNewFlow && ' From Jun-26 the opening comes only from the portal pull; anyone holding Allow a manual upload (Roles & Responsibilities) may allow a manual entry when a pull cannot be done.'}
            {noItc && ' No-ITC builder: the current total is read from ITC Summary, the books closing may be typed, and a difference does not block the GSTR-3B push (the pull is still needed).'}
          </HelpBanner>

          <NextStepCard
            to="/itc-summary"
            icon={<ArrowRight />}
            title={`ITC Summary${selectedMonth ? ` for ${selectedMonth}` : ''}`}
            description="Reversal and reclaim from the 2B reconciliation are linked into 4B(2) and 5.4."
          />
        </>
      )}

      {selectedClientId && selectedClientData && (
        <ClearDataDialog
          open={showClearData && canClearData()}
          onOpenChange={setShowClearData}
          module="Suspended Reco"
          clientId={selectedClientId}
          clientName={selectedClientData.name}
          onCleared={() => void fetchData({ fresh: true })}
        />
      )}

      {/* Manual fallback file input — triggered by the muted "Upload" button */}
      <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={handleFileChange} />

      <SuspendedRecoOverrideDialog
        open={showOverrideDialog}
        onOpenChange={setShowOverrideDialog}
        initialCgst={openingCgst}
        initialSgst={openingSgst}
        initialIgst={openingIgst}
        onSave={handleOverrideSave}
      />
    </div>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const SuspendedRecoPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <TwoBPhone initial="suspended" /> : <SuspendedRecoDesktop />;
};

export default SuspendedRecoPage;

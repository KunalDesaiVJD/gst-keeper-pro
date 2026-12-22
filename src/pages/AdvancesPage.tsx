import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDevice } from '@/lib/device';
import AdvancesPhone from '@/pages/phone/monthly/AdvancesPhone';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import { PageHeader } from '@/components/layout/PageHeader';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { HandCoins, Plus, Loader2, Trash2, Pencil, Wand2, Link2, FileDown, RefreshCw, Download, ChevronDown, Users, FileUp, FileText } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ContextBar, InfoBanner, KpiStrip, MoreMenu, NextStepCard, RowMenu, TableCard, type KpiItem } from '@/components/page';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import {
  WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TD_NUM, WS_TR,
  WS_FILTER_LABEL, WS_CONTROL, WS_CELL_INPUT,
} from '@/components/workspace/theme';
import { toast } from 'sonner';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { editDraftSections } from '@/lib/gstr1/draftSections';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import {
  fetchAdvanceLedger, keyOf, parseKey, describeKey, periodOrdinal, mmYyyyToShort,
  type AdvanceLedger,
} from '@/lib/advanceBalance';
import {
  fetchRegister, receiptPositions, registerClosingByKey, reconcileRegister,
  suggestAllocation, buildTxpdFromLegs, buildAtFromReceipts, saveReceipt, deleteReceipt, saveAdjustments,
  receiptKey, taxForRate, effectiveLegs,
  type AdvanceReceipt, type ReceiptPosition, type RegisterData,
} from '@/lib/advanceRegister';
import ReceiptFormDialog from '@/components/advances/ReceiptFormDialog';
import { fetchProjects, fetchRaBills, type ContractProject, type ContractRaBill } from '@/lib/contractProjects';
import ContractProjectsPanel from '@/components/advances/ContractProjectsPanel';
import OverrideApprovalsPanel from '@/components/advances/OverrideApprovalsPanel';
import { fetchPendingOverrides } from '@/lib/advanceSetoffOverrides';
import {
  buildLedgerReport, buildRegisterReport, buildControlSheet, fetchOverridesForCertificate,
  type ControlSheetRow,
} from '@/lib/advanceReportData';
import {
  advanceLedgerPdf, advanceAgeingPdf, setoffRegisterPdf, amendmentBridgePdf,
  controlSheetPdf, overrideCertificatePdf,
} from '@/utils/advanceReportsPdf';

interface Client { id: string; name: string; gstin: string; regular_sub_type?: string | null }

const inr = (n: number) => (n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (n: number) => Math.round(n * 100) / 100;

// Table 11B (GSTR-1 txpd) by POS, rate and supply type: adjusted value and
// each tax head, so two 11Bs compare line for line, not on their total.
type Heads = [number, number, number, number, number]; // ad_amt, iamt, camt, samt, csamt
const txpdByKey = (txpd: unknown): Map<string, Heads> => {
  const out = new Map<string, Heads>();
  (Array.isArray(txpd) ? txpd : []).forEach((g: { pos?: unknown; sply_ty?: unknown; itms?: Record<string, unknown>[] }) =>
    (g?.itms || []).forEach((i) => {
      const k = `${g.pos}__${Number(i.rt) || 0}__${g.sply_ty}`;
      const cur = out.get(k) || [0, 0, 0, 0, 0];
      (['ad_amt', 'iamt', 'camt', 'samt', 'csamt'] as const).forEach((f, n) => { cur[n] = r2(cur[n] + (Number(i[f]) || 0)); });
      out.set(k, cur);
    }));
  return out;
};
const sameTxpd = (a: unknown, b: unknown) => {
  const A = txpdByKey(a), B = txpdByKey(b), Z: Heads = [0, 0, 0, 0, 0];
  return [...new Set([...A.keys(), ...B.keys()])].every((k) => (A.get(k) || Z).every((v, n) => Math.abs(v - (B.get(k) || Z)[n]) < 0.5));
};

// Table pieces: the kit's TableHead carries h-12, and its row a hover tint of its own.
const TH = `h-auto ${WS_TH}`;
const TR = `border-0 ${WS_TR}`;
const TABLE_WRAP = `${WS_TABLE_WRAP} max-h-[70vh]`;

/** Ageing bucket for an advance open since `since`, as at `now`. */
const ageBucket = (since: string | null, now: string): string => {
  if (!since) return '—';
  const m = periodOrdinal(now) - periodOrdinal(since);
  if (!Number.isFinite(m)) return '—';
  if (m < 3) return '0-3 m';
  if (m < 6) return '3-6 m';
  if (m < 12) return '6-12 m';
  return '> 12 m';
};

const AdvancesDesktop: React.FC = () => {
  const { user, canManageAdvanceRegister, canApproveAdvanceOverride } = useAuth();
  const { selectedMonth, setSelectedMonth } = useMonth();
  const { selectedClientId: selectedClient, setSelectedClientId: setSelectedClient } = useClient();
  const confirm = useConfirm();
  const canEdit = canManageAdvanceRegister();

  const [clients, setClients] = useState<Client[]>([]);
  const [ledger, setLedger] = useState<AdvanceLedger | null>(null);
  const [register, setRegister] = useState<RegisterData>({ receipts: [], adjustments: [] });
  const [loading, setLoading] = useState(false);
  const [receiptDialogOpen, setReceiptDialogOpen] = useState(false);
  const [editing, setEditing] = useState<AdvanceReceipt | null>(null);

  // Firm-wide board.
  const [board, setBoard] = useState<ControlSheetRow[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);

  // Pending override requests, badged on the tab so a manager sees a blocked
  // return waiting on them without having to go looking for it.
  const canApprove = canApproveAdvanceOverride();
  const [pendingCount, setPendingCount] = useState(0);
  const refreshPending = useCallback(async () => {
    if (!canApprove) { setPendingCount(0); return; }
    setPendingCount((await fetchPendingOverrides(true)).length);
  }, [canApprove]);
  useEffect(() => { refreshPending().catch(() => undefined); }, [refreshPending]);
  useLiveChanges(['advance_setoff_overrides'], { enabled: canApprove }, refreshPending);

  // A contractor's advance is recovered per project and per RA bill; without
  // those links the recovery schedule has nothing to compare and the working
  // paper reports zeros.
  const [projects, setProjects] = useState<ContractProject[]>([]);
  const [raBills, setRaBills] = useState<ContractRaBill[]>([]);
  const [setoffBillId, setSetoffBillId] = useState<string>('');

  const selected = clients.find((c) => c.id === selectedClient) || null;
  const isBuilder = selected?.regular_sub_type === 'Builder';
  // The projects layer is unlocked by the client's sub-type, the same way the
  // Builder module is — a contractor's advance is recovered per project, so
  // without one there is nothing to scope the recovery schedule to.
  const isContractor = selected?.regular_sub_type === 'Contractor';
  const homeState = (selected?.gstin || '').slice(0, 2);

  const monthOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const now = new Date();
    for (let d = new Date(2024, 3, 1); d <= new Date(now.getFullYear(), now.getMonth() + 12, 1); d.setMonth(d.getMonth() + 1)) {
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      out.push({ value: `${mm}/${d.getFullYear()}`, label: `${names[d.getMonth()]} ${d.getFullYear()}` });
    }
    return out;
  }, []);

  const loadClients = useCallback(async () => {
    const { data, error } = await supabase.from('clients').select('id, name, gstin, regular_sub_type').order('name');
    if (error) throw error;
    setClients((data || []) as Client[]);
  }, []);
  useEffect(() => { loadClients().catch(() => toast.error('The client list could not be read. Reload the page.')); }, [loadClients]);
  useLiveChanges(['clients'], { minGapMs: 10_000 }, loadClients);

  const loadSeq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const seq = ++loadSeq.current;
    if (!selectedClient || !selected?.gstin || !selectedMonth) { setLedger(null); return; }
    if (!quiet) setLoading(true);
    try {
      const [l, reg] = await Promise.all([
        fetchAdvanceLedger({ clientId: selectedClient, gstin: selected.gstin, upto: selectedMonth }),
        fetchRegister(selectedClient, quiet),
      ]);
      const projs = selected?.regular_sub_type === 'Contractor'
        ? await fetchProjects(selectedClient, quiet)
        : [];
      const bills = await Promise.all(projs.map((p) => fetchRaBills(p.id, quiet)));
      if (seq !== loadSeq.current) return; // a later read answers
      setLedger(l);
      setRegister(reg);
      setProjects(projs);
      setRaBills(bills.flat());
    } catch (e) {
      if (quiet) throw e;
      if (seq === loadSeq.current) toast.error(`Could not load the advance ledger: ${(e as Error).message}`);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [selectedClient, selected?.gstin, selected?.regular_sub_type, selectedMonth]);

  useEffect(() => { void load(); }, [load]);
  // The amounts typed for a set-off are kept by receipt; the open balances behind them follow.
  useLiveChanges(
    ['advance_receipts', 'advance_adjustments', 'advance_opening_balances', 'gst_filed_returns', 'gstr1_data', 'contract_projects', 'contract_ra_bills'],
    { clientId: selectedClient, enabled: !!selectedClient, minGapMs: 5_000 },
    async (e) => {
      await load(true); // the GSTR-1 draft's Table 11B is read again with it
      if (touched(e, 'advance_receipts', 'advance_adjustments')) noteLiveUpdate(only(e, 'advance_receipts', 'advance_adjustments'), 'Advance register');
    },
  );

  const positions = useMemo(
    () => receiptPositions(register.receipts, register.adjustments),
    [register],
  );
  const openPositions = useMemo(() => positions.filter((p) => p.open > 0), [positions]);
  // The set-offs already recorded against this period: what buildTxpdFromLegs
  // turns into Table 11B (invoice legs on services; goods carry no tax on
  // advances, so no 11B). They stay listed after the last open advance closes,
  // since they still have to be written to the GSTR-1 draft.
  const legsThisMonth = useMemo(() => {
    const byId = new Map(register.receipts.map((r) => [r.id, r]));
    return effectiveLegs(register.adjustments)
      .filter((a) => a.reason === 'INVOICE' && a.period_month === selectedMonth)
      .map((a) => ({ leg: a, receipt: byId.get(a.receipt_id) }))
      .filter((x): x is { leg: typeof x.leg; receipt: AdvanceReceipt } => !!x.receipt && x.receipt.supply_nature !== 'GOODS');
  }, [register, selectedMonth]);
  const recorded11B = useMemo(() => legsThisMonth.reduce((t, { leg }) => ({
    taxable: r2(t.taxable + (Number(leg.taxable_value_adjusted) || 0)),
    igst: r2(t.igst + (Number(leg.igst) || 0)),
    cgst: r2(t.cgst + (Number(leg.cgst) || 0)),
    sgst: r2(t.sgst + (Number(leg.sgst) || 0)),
  }), { taxable: 0, igst: 0, cgst: 0, sgst: 0 }), [legsThisMonth]);

  // What this period's GSTR-1 draft holds in Table 11B, compared line for
  // line with what "Write Table 11B" would send: null while loading, 'none'
  // without a draft, 'error' when it could not be read. Only the latest read
  // counts, so a slow reply for another client or month never lands here.
  const txpdThisMonth = useMemo(
    () => (selectedMonth ? buildTxpdFromLegs(register.receipts, register.adjustments, selectedMonth) : []),
    [register, selectedMonth],
  );
  const [draftTxpd, setDraftTxpd] = useState<unknown[] | 'none' | 'error' | null>(null);
  const draftReq = useRef(0);
  const draftFor = useRef('');
  const refreshDraft11B = useCallback(async () => {
    const req = ++draftReq.current;
    if (!selectedClient || !selectedMonth) { setDraftTxpd(null); return; }
    const key = `${selectedClient}|${selectedMonth}`;
    if (draftFor.current !== key) { draftFor.current = key; setDraftTxpd(null); }
    // Only Table 11B, not the whole return (a JSON path the typed client cannot follow).
    const { data, error } = await supabase.from('gstr1_data' as never).select('txpd:raw_json->txpd')
      .eq('client_id', selectedClient).eq('period_month', mmYyyyToShort(selectedMonth)).maybeSingle();
    if (req !== draftReq.current) return;
    if (error) { setDraftTxpd('error'); return; }
    if (!data) { setDraftTxpd('none'); return; }
    const t = (data as { txpd?: unknown }).txpd;
    setDraftTxpd(Array.isArray(t) ? t : []);
  }, [selectedClient, selectedMonth]);
  useEffect(() => { refreshDraft11B(); }, [refreshDraft11B, register]);
  const draftTotal = Array.isArray(draftTxpd) ? r2([...txpdByKey(draftTxpd).values()].reduce((t, h) => t + h[0], 0)) : 0;
  // A short form for the tile, a sentence for the card, and the tile's tone.
  const draftState: { short: string; long: string; tone: 'ok' | 'warn' | 'neutral' } | null = (() => {
    const has = txpdThisMonth.length > 0;
    if (draftTxpd === null) return null;
    if (draftTxpd === 'error') return { short: 'Draft not read', long: 'The GSTR-1 draft could not be read; reload the page.', tone: 'warn' };
    if (draftTxpd === 'none') return has ? { short: 'No GSTR-1 draft yet', long: 'There is no GSTR-1 draft for this month yet: import or build it, then write these into it.', tone: 'warn' } : null;
    if (sameTxpd(draftTxpd, txpdThisMonth)) return has ? { short: 'In GSTR-1 draft', long: 'The GSTR-1 draft holds them.', tone: 'ok' } : null;
    if (draftTotal === 0) return { short: 'Not in GSTR-1 draft', long: 'They are not in the GSTR-1 draft yet: write them.', tone: 'warn' };
    return has
      ? { short: 'Draft 11B differs', long: `The GSTR-1 draft's Table 11B (₹${inr(draftTotal)}) differs from these: write them again.`, tone: 'warn' }
      : { short: 'Draft has 11B', long: `The GSTR-1 draft holds Table 11B of ₹${inr(draftTotal)}, but nothing is set off against this month here.`, tone: 'warn' };
  })();

  const reconciliation = useMemo(() => {
    if (!ledger) return [];
    if (register.receipts.length === 0) return [];
    return reconcileRegister(
      registerClosingByKey(register.receipts, register.adjustments, selectedMonth),
      ledger.closingByKey,
    );
  }, [ledger, register, selectedMonth]);

  // --- firm-wide board --------------------------------------------------
  // Built by the SAME function the printed control sheet uses, so the screen
  // and the working paper cannot drift apart — they were two implementations
  // of one thing.
  const loadBoard = useCallback(async () => {
    setBoardLoading(true);
    try {
      const rows = await buildControlSheet(selectedMonth);
      setBoard(rows);
    } catch (e) {
      toast.error(`Could not build the board: ${(e as Error).message}`);
    } finally {
      setBoardLoading(false);
    }
  }, [selectedMonth]);

  // --- set-off workspace -------------------------------------------------
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [invoiceNo, setInvoiceNo] = useState('');
  const [applying, setApplying] = useState(false);

  const suggestFor = (p: ReceiptPosition) => {
    // Suggest the whole open balance of this receipt; the operator trims it
    // where the invoice only partly relates to the advance.
    setAlloc((a) => ({ ...a, [p.receipt.id]: String(p.open) }));
  };

  const suggestAll = () => {
    const next: Record<string, string> = {};
    const byKey = new Map<string, number>();
    openPositions.forEach((p) => {
      const k = keyOf(receiptKey(p.receipt));
      byKey.set(k, (byKey.get(k) || 0) + p.open);
    });
    byKey.forEach((total, k) => {
      suggestAllocation(openPositions, parseKey(k), total).forEach((a) => { next[a.receiptId] = String(a.amount); });
    });
    setAlloc(next);
    toast.message('Oldest advances allocated first. Adjust any line before recording.');
  };

  const allocTotal = useMemo(
    () => r2(Object.values(alloc).reduce((t, v) => t + (Number(v) || 0), 0)),
    [alloc],
  );

  const recordSetoff = async () => {
    const legs = Object.entries(alloc)
      .map(([receiptId, raw]) => ({ receiptId, amount: Number(raw) || 0 }))
      .filter((l) => l.amount > 0);
    if (legs.length === 0) { toast.error('Nothing allocated.'); return; }

    const over = legs.find((l) => {
      const p = positions.find((x) => x.receipt.id === l.receiptId);
      return p ? l.amount - p.open > 0.5 : false;
    });
    if (over) {
      // Adjusting more than is open reverses tax that was never paid — a short
      // payment. Refused here rather than left for the pre-filing gate.
      toast.error('One line adjusts more than that receipt has open. Reduce it before recording.');
      return;
    }

    setApplying(true);
    try {
      // What is open is read again: someone may have set the same advance off meanwhile.
      const fresh = await fetchRegister(selectedClient!, true);
      const nowOpen = new Map(receiptPositions(fresh.receipts, fresh.adjustments).map((p) => [p.receipt.id, p]));
      const taken = legs.find((l) => l.amount - (nowOpen.get(l.receiptId)?.open ?? 0) > 0.5);
      if (taken) {
        const p = nowOpen.get(taken.receiptId);
        await load(true);
        toast.error(p
          ? `Nothing was recorded: receipt ${p.receipt.receipt_no || 'without a number'} now has only ₹${inr(p.open)} open, because someone else changed or set it off meanwhile. Reduce its amount and record again.`
          : 'Nothing was recorded: someone else deleted one of these receipts meanwhile. Check the amounts and record again.', { duration: 10000 });
        return;
      }
      await saveAdjustments(
        legs.map((l) => {
          const p = positions.find((x) => x.receipt.id === l.receiptId)!;
          const tax = taxForRate(l.amount, Number(p.receipt.rate_pct), p.receipt.sply_ty);
          const bill = raBills.find((b) => b.id === setoffBillId);
          return {
            receipt_id: l.receiptId,
            client_id: selectedClient!,
            // Inherited, never re-picked: a leg belongs to whatever project its
            // receipt does, and asking twice is how the two drift apart.
            project_id: p.receipt.project_id || null,
            ra_bill_id: setoffBillId || null,
            invoice_no: invoiceNo.trim() || (bill ? (bill.bill_ref || `RA-${bill.bill_no}`) : ''),
            period_month: selectedMonth,
            rate_pct: Number(p.receipt.rate_pct),
            consideration_adjusted: l.amount,
            taxable_value_adjusted: l.amount,
            igst: tax.igst, cgst: tax.cgst, sgst: tax.sgst, cess: 0,
            reason: 'INVOICE' as const,
          };
        }),
        { id: user?.id || null, name: user?.firstName || user?.email || 'Unknown' },
      );
      setAlloc({});
      setInvoiceNo('');
      setSetoffBillId('');
      await load();
      toast.success('Set-off recorded. Write it to the GSTR-1 draft when the return is ready.');
    } catch (e) {
      toast.error(`Could not record the set-off: ${(e as Error).message}`);
    } finally {
      setApplying(false);
    }
  };

  /** One table of the draft replaced; the rest stays as the database holds it now, and a table someone changed meanwhile is not written over. */
  const writeTable = async (name: string, table: Record<string, unknown>, seen: unknown): Promise<boolean> => {
    try {
      const r = await editDraftSections({ clientId: selectedClient!, periodShort: mmYyyyToShort(selectedMonth) }, Object.keys(table), seen, (now) => ({ ...now, ...table }));
      if (r.status === 'saved') return true;
      toast.error(r.status === 'missing' ? `The GSTR-1 draft for ${selectedMonth} was removed meanwhile. Nothing was written.`
        : `Someone else changed Table ${name} of the draft meanwhile, so it was not written over. Check it, then write it again if the register's figures should replace it.`, { duration: 10000 });
      refreshDraft11B();
    } catch (e) {
      toast.error(`Could not write to the draft: ${(e as Error).message}`);
    }
    return false;
  };

  /** Write this period's register legs into the GSTR-1 draft as Table 11B. */
  const writeToGstr1 = async () => {
    if (!selectedClient || !selectedMonth) return;
    const txpd = buildTxpdFromLegs(register.receipts, register.adjustments, selectedMonth);
    if (txpd.length === 0) { toast.error('No set-off legs recorded for this period yet.'); return; }
    const shortMonth = mmYyyyToShort(selectedMonth);
    const { data } = await supabase.from('gstr1_data').select('raw_json')
      .eq('client_id', selectedClient).eq('period_month', shortMonth).maybeSingle();
    if (!data) {
      toast.error(`No GSTR-1 draft exists for ${selectedMonth}. Import or build it first.`);
      return;
    }
    const ok = await confirm({
      title: 'Write Table 11B into the GSTR-1 draft?',
      description:
        `Table 11B for ${selectedMonth} will be replaced with the ${txpd.length} group(s) derived from the `
        + 'register. Anything already in Table 11B for this period is overwritten. Nothing is filed by this.',
      confirmText: 'Write Table 11B',
    });
    if (!ok) return;
    if (!(await writeTable('11B', { txpd }, (data as { raw_json?: unknown }).raw_json))) return;
    toast.success('Table 11B written to the GSTR-1 draft.');
    refreshDraft11B();
  };

  /** Write this period's register receipts into the GSTR-1 draft as Table 11A. */
  const writeAtToGstr1 = async () => {
    if (!selectedClient || !selectedMonth) return;
    const at = buildAtFromReceipts(register.receipts, register.adjustments, selectedMonth);
    if (at.length === 0) { toast.error(`No service advance receipts recorded for ${selectedMonth}.`); return; }
    const shortMonth = mmYyyyToShort(selectedMonth);
    const { data } = await supabase.from('gstr1_data').select('raw_json')
      .eq('client_id', selectedClient).eq('period_month', shortMonth).maybeSingle();
    if (!data) {
      toast.error(`No GSTR-1 draft exists for ${selectedMonth}. Import or build it first.`);
      return;
    }
    const ok = await confirm({
      title: 'Write Table 11A into the GSTR-1 draft?',
      description:
        `Table 11A for ${selectedMonth} will be replaced with the ${at.length} group(s) built from the receipts `
        + `recorded for ${selectedMonth}, less any refund recorded in it. Anything already in Table 11A for this `
        + 'period is overwritten. Nothing is filed by this.',
      confirmText: 'Write Table 11A',
    });
    if (!ok) return;
    if (!(await writeTable('11A', { at }, (data as { raw_json?: unknown }).raw_json))) return;
    toast.success('Table 11A written to the GSTR-1 draft.');
    load();
  };

  // ── Working papers (docs/ADVANCE_SETOFF_POSITIONS.md §8) ────────────────
  // Each one refetches rather than printing whatever the screen happens to be
  // showing: a working paper that quietly disagrees with the ledger it was
  // exported from is worse than no working paper.
  const [exporting, setExporting] = useState<string | null>(null);

  const reportCtx = useMemo(() => ({
    clientId: selectedClient || '',
    clientName: selected?.name || '',
    clientGstin: selected?.gstin || '',
    periodMonth: selectedMonth,
  }), [selectedClient, selected?.name, selected?.gstin, selectedMonth]);

  const runExport = async (name: string, fn: () => Promise<void>) => {
    setExporting(name);
    try {
      await fn();
    } catch (e) {
      toast.error(`Could not generate the report: ${(e as Error).message}`);
    } finally {
      setExporting(null);
    }
  };

  const exportLedger = () => runExport('ledger', async () => {
    advanceLedgerPdf(reportCtx, await buildLedgerReport(reportCtx));
  });
  const exportAgeing = () => runExport('ageing', async () => {
    advanceAgeingPdf(reportCtx, await buildLedgerReport(reportCtx));
  });
  const exportBridge = () => runExport('bridge', async () => {
    const { ledger: l } = await buildLedgerReport(reportCtx);
    amendmentBridgePdf(reportCtx, l);
  });
  const exportCertificate = () => runExport('certificate', async () => {
    overrideCertificatePdf(reportCtx, await fetchOverridesForCertificate(reportCtx.clientId, reportCtx.periodMonth));
  });
  const exportRegister = () => runExport('register', async () => {
    const { ledger: l } = await buildLedgerReport(reportCtx);
    setoffRegisterPdf(reportCtx, await buildRegisterReport(reportCtx, l));
  });
  const exportControlSheet = () => runExport('control', async () => {
    const rows = await buildControlSheet(selectedMonth);
    if (rows.length === 0) { toast.error('No client is carrying an open advance for this period.'); return; }
    controlSheetPdf(selectedMonth, rows);
  });

  // The working papers, one menu (v3); each keeps its own lock.
  const papers: { id: string; label: string; onClick: () => void; disabled?: boolean; group: 'client' | 'firm' }[] = [
    { id: 'ledger', label: 'Ledger', onClick: exportLedger, disabled: !selectedClient, group: 'client' },
    { id: 'ageing', label: 'Ageing', onClick: exportAgeing, disabled: !selectedClient, group: 'client' },
    { id: 'bridge', label: 'Amendment bridge', onClick: exportBridge, disabled: !selectedClient, group: 'client' },
    { id: 'certificate', label: 'Exception certificate', onClick: exportCertificate, disabled: !selectedClient, group: 'client' },
    { id: 'register', label: 'Set-off register', onClick: exportRegister, disabled: !selectedClient, group: 'client' },
    { id: 'control', label: 'Control sheet (all clients)', onClick: exportControlSheet, group: 'firm' },
  ];
  const paperItem = (w: (typeof papers)[number]) => (
    <DropdownMenuItem key={w.id} className="gap-2" disabled={w.disabled || exporting !== null} onSelect={() => w.onClick()}>
      {exporting === w.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4 text-muted-foreground" />}
      {w.label}
    </DropdownMenuItem>
  );

  const onSaveReceipt = async (values: Partial<AdvanceReceipt>) => {
    try {
      await saveReceipt(
        { ...values, client_id: selectedClient! } as Partial<AdvanceReceipt> & { client_id: string },
        { id: user?.id || null, name: user?.firstName || user?.email || 'Unknown' },
        editing?.updated_at,
      );
      await load();
      toast.success(values.id ? 'Receipt updated.' : 'Receipt added.');
    } catch (e) {
      toast.error(`Could not save the receipt: ${(e as Error).message}`);
      throw e;
    }
  };

  const removeReceipt = async (p: ReceiptPosition) => {
    const ok = await confirm({
      title: 'Delete this receipt voucher?',
      description: p.legs.length
        ? `This receipt has ${p.legs.length} set-off leg(s) recorded against it. Deleting it removes those too.`
        : 'This cannot be undone.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteReceipt(p.receipt, p.legs.length);
      await load();
      toast.success('Receipt deleted.');
    } catch (e) {
      toast.error(`Could not delete: ${(e as Error).message}`);
      await load(true).catch(() => undefined);
    }
  };

  const clientOptions = clients.map((c) => ({ value: c.id, label: c.name }));

  // Tabs are controlled only so the summary tiles can open the tab they count.
  const [tab, setTab] = useState('ledger');
  const goTo = (t: string) => { setTab(t); if (t === 'board' && board.length === 0) loadBoard(); };

  const tiles: KpiItem[] = ledger && !isBuilder ? [
    {
      key: 'open', label: 'Open advance', value: <>₹{inr(ledger.closingTotal.taxable)}</>,
      hint: ledger.oldestOpenPeriod ? `oldest ${ledger.oldestOpenPeriod} (${ageBucket(ledger.oldestOpenPeriod, selectedMonth)})` : undefined,
    },
    { key: 'vouchers', label: 'Receipt vouchers', value: positions.length, hint: `${openPositions.length} with an open balance` },
    {
      key: 'reco', label: 'Register vs filed returns',
      value: register.receipts.length === 0 ? '—' : reconciliation.length === 0 ? 'Agrees' : `${reconciliation.length} difference${reconciliation.length === 1 ? '' : 's'}`,
      tone: register.receipts.length === 0 ? 'neutral' : reconciliation.length ? 'warn' : 'ok',
    },
    {
      key: '11b', label: 'Table 11B to report', value: <>₹{inr(recorded11B.taxable)}</>,
      tone: draftState?.tone ?? 'neutral',
      hint: [draftState?.short ?? `Recorded · ${selectedMonth}`, allocTotal > 0 ? `+ ₹${inr(allocTotal)} to record` : null].filter(Boolean).join(' · '),
    },
    ...(canApprove ? [{ key: 'approvals', label: 'Pending approvals', value: pendingCount, tone: (pendingCount ? 'warn' : 'ok') as KpiItem['tone'], hint: 'Set-off override requests' }] : []),
  ] : [];
  // A tile opens the tab it counts, as before (v3 draws them as one row).
  const TILE_TAB: Record<string, string> = { open: 'ledger', vouchers: 'register', reco: 'register', '11b': 'setoff', approvals: 'approvals' };
  const tileActive = tab === 'ledger' ? 'open' : tab === 'register' ? 'vouchers' : tab === 'setoff' ? '11b' : tab === 'approvals' ? 'approvals' : null;

  return (
    <Tabs value={tab} onValueChange={setTab} className={WS_PAGE}>
      <PageHeader
        compact
        title="Advances"
        subtitle="Received, set off, open month by month"
        icon={<HandCoins />}
        tabs={!isBuilder ? (
          <TabsList className={TAB_LIST_CLASS}>
            <TabsTrigger className={TAB_TRIGGER_CLASS} value="ledger">Ledger</TabsTrigger>
            <TabsTrigger className={TAB_TRIGGER_CLASS} value="register">Register</TabsTrigger>
            <TabsTrigger className={TAB_TRIGGER_CLASS} value="setoff">Set-off</TabsTrigger>
            {isContractor && <TabsTrigger className={TAB_TRIGGER_CLASS} value="projects">Projects</TabsTrigger>}
            {canApprove && (
              <TabsTrigger className={TAB_TRIGGER_CLASS} value="approvals">
                Approvals
                {pendingCount > 0 && (
                  <Badge variant="destructive" className="h-4 min-w-4 justify-center rounded-full px-1 text-[10px] leading-none tabular-nums">
                    {pendingCount}
                  </Badge>
                )}
              </TabsTrigger>
            )}
          </TabsList>
        ) : undefined}
      />

      {/* One context bar (v3): client, month, the cross-client board, the working papers and the one primary. */}
      <ContextBar
        pickers={<>
          <label className="w-full min-w-0 space-y-0.5 sm:w-64">
            <span className={WS_FILTER_LABEL}>Client</span>
            <SearchableSelect
              options={clientOptions}
              value={selectedClient || ''}
              onValueChange={setSelectedClient}
              placeholder="Select client"
              className={`w-full ${WS_CONTROL}`}
            />
          </label>
          <label className="w-40 min-w-0 space-y-0.5">
            <span className={WS_FILTER_LABEL}>Month</span>
            <SearchableMonthSelect
              options={monthOptions}
              value={selectedMonth}
              onValueChange={setSelectedMonth}
              className={`w-full ${WS_CONTROL}`}
            />
          </label>
          {loading && <Loader2 className="mb-2 h-4 w-4 animate-spin self-end text-muted-foreground" />}
        </>}
        actions={!isBuilder ? (
          <>
            {/* The cross-client board, once the "All clients" tab. */}
            <Button
              variant={tab === 'board' ? 'secondary' : 'outline'}
              size="sm"
              className={WS_BTN}
              aria-pressed={tab === 'board'}
              onClick={() => goTo('board')}
            >
              <Users className="h-3.5 w-3.5" /> All clients
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className={WS_BTN}>
                  {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  Working papers <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[230px]">
                <DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">As at {selectedMonth}</DropdownMenuLabel>
                {papers.filter((w) => w.group === 'client').map(paperItem)}
                <DropdownMenuSeparator />
                {papers.filter((w) => w.group === 'firm').map(paperItem)}
              </DropdownMenuContent>
            </DropdownMenu>
            {canEdit && selectedClient && (tab === 'ledger' || tab === 'register') && (
              <Button size="sm" className={WS_BTN} onClick={() => { setEditing(null); setReceiptDialogOpen(true); }}>
                <Plus className="h-3.5 w-3.5" /> Add receipt
              </Button>
            )}
            <MoreMenu
              items={[
                {
                  key: 'write11a', label: 'Write Table 11A to GSTR-1 draft', icon: <FileUp />,
                  hidden: !(canEdit && selectedClient),
                  onSelect: () => void writeAtToGstr1(),
                },
              ]}
            />
          </>
        ) : undefined}
      />

      {tiles.length > 0 && (
        <KpiStrip
          items={tiles}
          activeKey={tileActive}
          onSelect={(key) => { if (key) goTo(TILE_TAB[key]); }}
        />
      )}

      {/* Builders are out of scope by construction — their advances are
          generated and balanced by the Builder module (§1 of the doc). Saying
          so plainly beats showing an empty ledger that looks like a bug. */}
      {isBuilder && (
        <InfoBanner lead="Managed by the Builder module.">
          This client&apos;s advances come from bookings and receipts in the Builder module, where Table 11A and
          11B are generated and balanced automatically. The register here is not used for promoter clients.
        </InfoBanner>
      )}

      {!isBuilder && (
        <>

          {/* ---------------- Ledger ---------------- */}
          <TabsContent value="ledger" className="mt-0">
            <TableCard
              title="Advance ledger"
              count={ledger?.months.length || undefined}
              description={<>Working papers (the menu above) print as at {selectedMonth}, in the firm&apos;s house style, for filing with the return.</>}
              footer={ledger?.hasAmendments ? (
                <>
                  Amended rows lead with the <strong>restated</strong> figure, with the amount originally
                  filed shown underneath as a memo — a Table 11(2) amendment replaces the month it corrects
                  rather than adding to it. The differential in brackets is what belongs in GSTR-3B
                  Adjustments for that correction.
                </>
              ) : undefined}
            >
              {!ledger || ledger.months.length === 0 ? (
                <TableEmptyState title="No advance activity in the imported returns for this client." />
              ) : (
                <Table className={WS_TABLE} containerClassName={TABLE_WRAP}>
                  <TableHeader>
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableHead className={TH}>Period</TableHead>
                      <TableHead className={`${TH} text-right`}>Opening</TableHead>
                      <TableHead className={`${TH} text-right`}>11A received</TableHead>
                      <TableHead className={`${TH} text-right`}>11B adjusted</TableHead>
                      <TableHead className={`${TH} text-right`}>Closing</TableHead>
                      <TableHead className={TH}>Amended</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ledger.months.map((m) => (
                      <TableRow key={m.period} className={TR}>
                        <TableCell className={`${WS_TD} font-medium`}>{m.period}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(m.opening.taxable)}</TableCell>
                        {/* As-AMENDED is the primary figure (firm's election,
                            Sept 2026); the as-filed number sits under it as a
                            memo so the paper still ties to the portal. */}
                        <TableCell className={WS_TD_NUM}>
                          {inr(m.effective.received.taxable)}
                          {m.amended && Math.abs(m.effective.received.taxable - m.filed.received.taxable) > 0.5 && (
                            <div className="text-[11px] text-muted-foreground font-normal">as filed {inr(m.filed.received.taxable)}</div>
                          )}
                        </TableCell>
                        <TableCell className={WS_TD_NUM}>
                          {inr(m.effective.adjusted.taxable)}
                          {m.amended && Math.abs(m.effective.adjusted.taxable - m.filed.adjusted.taxable) > 0.5 && (
                            <div className="text-[11px] text-muted-foreground font-normal">as filed {inr(m.filed.adjusted.taxable)}</div>
                          )}
                        </TableCell>
                        <TableCell className={`${WS_TD_NUM} font-semibold`}>{inr(m.closing.taxable)}</TableCell>
                        <TableCell className={`${WS_TD} text-muted-foreground`}>
                          {m.amended
                            ? `Restated in ${m.amendedIn.join(', ')} (11A ${m.differential.received.taxable >= 0 ? '+' : ''}${inr(m.differential.received.taxable)})`
                            : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TableCard>

            {/* Where the work continues (v3). */}
            {selectedClient && (
              <NextStepCard
                className="mt-3"
                to="/gstr1-data"
                icon={<FileText />}
                title={`GSTR-1 for ${selectedMonth}`}
                description="Write Table 11A (Register, More menu) and Table 11B (Set-off) to the GSTR-1 draft, then review it there."
              />
            )}
          </TabsContent>

          {/* ---------------- Register ---------------- */}
          <TabsContent value="register" className="mt-0">
            <TableCard
              title="Receipt register"
              count={positions.length || undefined}
              description={<>Receipt vouchers and the invoices that absorbed them. GSTR-1 Table 11A carries only place of
                supply and rate, so this is the only place the party and invoice behind an advance are recorded.</>}
              banner={reconciliation.length > 0 ? (
                <InfoBanner tone="warn" lead="Register does not agree with the filed returns.">
                  {reconciliation.map((row, i) => (
                    <span key={row.key} className="text-muted-foreground">
                      {i > 0 ? '; ' : ''}{row.label}: register ₹{inr(row.register)} vs returns ₹{inr(row.filed)} — difference ₹{inr(Math.abs(row.difference))}
                    </span>
                  ))}
                </InfoBanner>
              ) : undefined}
            >

              {positions.length === 0 ? (
                <TableEmptyState title="No receipt vouchers recorded for this client yet." />
              ) : (
                <Table className={WS_TABLE} containerClassName={TABLE_WRAP}>
                  <TableHeader>
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableHead className={TH}>Receipt</TableHead>
                      <TableHead className={TH}>Date</TableHead>
                      <TableHead className={TH}>Party</TableHead>
                      <TableHead className={TH}>POS / Rate</TableHead>
                      <TableHead className={`${TH} text-right`}>Taxable</TableHead>
                      <TableHead className={`${TH} text-right`}>Adjusted</TableHead>
                      <TableHead className={`${TH} text-right`}>Open</TableHead>
                      <TableHead className={TH}>Status</TableHead>
                      {canEdit && <TableHead className={`${TH} w-20`}><span className="sr-only">Actions</span></TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {positions.map((p) => (
                      <TableRow key={p.receipt.id} className={TR}>
                        <TableCell className={`${WS_TD} font-medium`}>{p.receipt.receipt_no || '—'}</TableCell>
                        <TableCell className={`${WS_TD} whitespace-nowrap`}>{p.receipt.receipt_date}</TableCell>
                        <TableCell className={`${WS_TD} max-w-[200px] truncate`}>{p.receipt.party_name || p.receipt.party_gstin || '—'}</TableCell>
                        <TableCell className={`${WS_TD} whitespace-nowrap`}>{p.receipt.pos} @ {p.receipt.rate_pct}%</TableCell>
                        <TableCell className={WS_TD_NUM}>
                          {p.receipt.supply_nature === 'GOODS' ? <span className="text-muted-foreground">Goods — not taxable</span> : inr(p.receipt.taxable_value)}
                        </TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(p.adjusted)}</TableCell>
                        <TableCell className={`${WS_TD_NUM} font-semibold`}>{inr(p.open)}</TableCell>
                        {/* Status is a word, not a colour — these tables get printed. */}
                        <TableCell className={WS_TD}>{p.derivedStatus}</TableCell>
                        {canEdit && (
                          <TableCell className={`${WS_TD} py-0.5`}>
                            <div className="flex items-center gap-0.5">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                title="Edit receipt"
                                aria-label={`Edit receipt ${p.receipt.receipt_no || ''}`.trim()}
                                onClick={() => { setEditing(p.receipt); setReceiptDialogOpen(true); }}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <RowMenu
                                label={`More actions for receipt ${p.receipt.receipt_no || ''}`.trim()}
                                items={[
                                  { key: 'delete', label: 'Delete receipt', icon: <Trash2 />, destructive: true, onSelect: () => void removeReceipt(p) },
                                ]}
                              />
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TableCard>
          </TabsContent>

          {/* ---------------- Set-off ---------------- */}
          <TabsContent value="setoff" className="mt-0">
            <TableCard
              title="Set off open advances against an invoice"
              description={<>Recorded against {selectedMonth}. Legs recorded here become this period&apos;s Table 11B —
                write them into the GSTR-1 draft once the return is ready.</>}
            >
              <div className="mb-2.5 flex flex-wrap items-end gap-2">
                <label className="w-40 min-w-0 space-y-0.5">
                  <span className={WS_FILTER_LABEL}>Invoice no.</span>
                  <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} className={WS_CONTROL} placeholder="INV-001" />
                </label>
                {/* Contractors recover an advance from a specific RA bill;
                    without naming it the project's recovery variance has
                    nothing to compare the actual against. */}
                {isContractor && raBills.length > 0 && (
                  <label className="w-52 min-w-0 space-y-0.5">
                    <span className={WS_FILTER_LABEL}>Recovered from RA bill</span>
                    <Select value={setoffBillId} onValueChange={setSetoffBillId}>
                      <SelectTrigger className={WS_CONTROL}><SelectValue placeholder="Select RA bill" /></SelectTrigger>
                      <SelectContent>
                        {raBills.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.bill_ref || `RA-${b.bill_no}`} · {b.period_month}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                )}
                <Button variant="outline" size="sm" className={WS_BTN} onClick={suggestAll} disabled={openPositions.length === 0}>
                  <Wand2 className="h-3.5 w-3.5" /> Suggest (oldest first)
                </Button>
              </div>

              {openPositions.length === 0 ? (
                <TableEmptyState title={legsThisMonth.length ? 'No advance left open: every receipt is set off.' : 'No open advances in the register for this client.'} />
              ) : (
                <>
                  <Table className={WS_TABLE} containerClassName={TABLE_WRAP}>
                    <TableHeader>
                      <TableRow className="border-0 hover:bg-transparent">
                        <TableHead className={TH}>Receipt</TableHead>
                        <TableHead className={TH}>Date</TableHead>
                        <TableHead className={TH}>Party</TableHead>
                        <TableHead className={TH}>POS / Rate</TableHead>
                        <TableHead className={`${TH} text-right`}>Open</TableHead>
                        <TableHead className={`${TH} text-right w-40`}>Set off now</TableHead>
                        <TableHead className={`${TH} w-10`} />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {openPositions.map((p) => (
                        <TableRow key={p.receipt.id} className={TR}>
                          <TableCell className={`${WS_TD} font-medium`}>{p.receipt.receipt_no || '—'}</TableCell>
                          <TableCell className={`${WS_TD} whitespace-nowrap`}>{p.receipt.receipt_date}</TableCell>
                          <TableCell className={`${WS_TD} max-w-[180px] truncate`}>{p.receipt.party_name || p.receipt.party_gstin || '—'}</TableCell>
                          <TableCell className={`${WS_TD} whitespace-nowrap`}>{p.receipt.pos} @ {p.receipt.rate_pct}%</TableCell>
                          <TableCell className={WS_TD_NUM}>{inr(p.open)}</TableCell>
                          <TableCell className="border-b border-r p-0">
                            <Input
                              type="number"
                              className={`${WS_CELL_INPUT} text-right tabular-nums`}
                              value={alloc[p.receipt.id] ?? ''}
                              onChange={(e) => setAlloc({ ...alloc, [p.receipt.id]: e.target.value })}
                              disabled={!canEdit}
                            />
                          </TableCell>
                          <TableCell className={`${WS_TD} py-0.5`}>
                            <Button variant="ghost" size="icon" className="h-7 w-7" title="Set off the whole open balance" onClick={() => suggestFor(p)} disabled={!canEdit}>
                              <Link2 className="h-3.5 w-3.5" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                    <div className="text-xs">
                      <span className="text-muted-foreground">Set off now: </span>
                      <span className="text-sm font-semibold tabular-nums text-primary">₹{inr(allocTotal)}</span>
                    </div>
                    <Button size="sm" className={WS_BTN} onClick={recordSetoff} disabled={!canEdit || applying || allocTotal <= 0}>
                      {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Record set-off
                    </Button>
                  </div>
                </>
              )}
            </TableCard>

            {/* What is recorded against this period, open advances or not: it
                reaches GSTR-1 only when written to the draft. */}
            <TableCard
              className="mt-3"
              title={`Recorded set-offs · ${selectedMonth}`}
              count={legsThisMonth.length || undefined}
              description={<>
                {legsThisMonth.length ? `Table 11B of the ${selectedMonth} GSTR-1 is built from these.` : `Nothing set off against ${selectedMonth} yet.`}
                {draftState ? <> <span className="font-medium text-foreground">{draftState.long}</span></> : null}
              </>}
              actions={legsThisMonth.length > 0 ? (
                <Button variant="outline" size="sm" className={WS_BTN} onClick={writeToGstr1} disabled={!canEdit}>
                  <FileUp className="h-3.5 w-3.5" /> Write Table 11B to GSTR-1 draft
                </Button>
              ) : undefined}
            >
              {legsThisMonth.length > 0 && (
                <div className="space-y-2.5">
                <Table className={WS_TABLE} containerClassName={TABLE_WRAP}>
                  <TableHeader>
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableHead className={TH}>Receipt</TableHead>
                      <TableHead className={TH}>Invoice</TableHead>
                      <TableHead className={TH}>Party</TableHead>
                      <TableHead className={TH}>POS / Rate</TableHead>
                      <TableHead className={`${TH} text-right`}>Adjusted</TableHead>
                      <TableHead className={`${TH} text-right`}>IGST</TableHead>
                      <TableHead className={`${TH} text-right`}>CGST</TableHead>
                      <TableHead className={`${TH} text-right`}>SGST</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {legsThisMonth.map(({ leg, receipt }) => (
                      <TableRow key={leg.id} className={TR}>
                        <TableCell className={`${WS_TD} whitespace-nowrap font-medium`}>{receipt.receipt_no || '—'}</TableCell>
                        <TableCell className={WS_TD}>{leg.invoice_no || '—'}</TableCell>
                        <TableCell className={`${WS_TD} max-w-[180px] truncate`} title={receipt.party_name || receipt.party_gstin || undefined}>{receipt.party_name || receipt.party_gstin || '—'}</TableCell>
                        <TableCell className={`${WS_TD} whitespace-nowrap`}>{receipt.pos} @ {receipt.rate_pct}%</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(Number(leg.taxable_value_adjusted))}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(Number(leg.igst))}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(Number(leg.cgst))}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(Number(leg.sgst))}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className={`${TR} font-semibold`}>
                      <TableCell className={WS_TD} colSpan={4}>Total</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(recorded11B.taxable)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(recorded11B.igst)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(recorded11B.cgst)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(recorded11B.sgst)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                </div>
              )}
            </TableCard>
          </TabsContent>

          {/* ---------------- Projects (contractors) ---------------- */}
          {isContractor && (
            <TabsContent value="projects" className="mt-0">
              <ContractProjectsPanel
                clientId={selectedClient || ''}
                clientName={selected?.name || ''}
                clientGstin={selected?.gstin || ''}
                homeState={homeState}
                periodMonth={selectedMonth}
                receipts={register.receipts}
                adjustments={register.adjustments}
                canEdit={canEdit}
                actor={{ id: user?.id || null, name: user?.firstName || user?.email || 'Unknown' }}
                onChanged={load}
              />
            </TabsContent>
          )}

          {/* ---------------- Override approvals ---------------- */}
          {canApprove && (
            <TabsContent value="approvals" className="mt-0">
              <OverrideApprovalsPanel onDecided={refreshPending} />
            </TabsContent>
          )}

          {/* ---------------- All clients ---------------- */}
          <TabsContent value="board" className="mt-0">
            <TableCard
              title="All clients"
              count={board.length || undefined}
              description={<>Every client carrying an open advance as at {selectedMonth}, derived from their filed returns. The control sheet is under Working papers.</>}
              actions={
                <>
                  <Button variant="outline" size="sm" className={WS_BTN} onClick={loadBoard} disabled={boardLoading}>
                    {boardLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
                  </Button>
                </>
              }
            >
              {boardLoading ? (
                <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Reading every client&apos;s return history — this takes a moment.
                </p>
              ) : board.length === 0 ? (
                <TableEmptyState title="No client is carrying an open advance for this period." />
              ) : (
                <Table className={WS_TABLE} containerClassName={TABLE_WRAP}>
                  <TableHeader>
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableHead className={TH}>Client</TableHead>
                      <TableHead className={`${TH} text-right`}>Open advance</TableHead>
                      <TableHead className={TH}>Oldest</TableHead>
                      <TableHead className={TH}>Age</TableHead>
                      <TableHead className={TH}>Managed by</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {board.map((r) => {
                      const match = clients.find((c) => c.gstin === r.clientGstin);
                      return (
                        <TableRow
                          key={r.clientGstin || r.clientName}
                          className={cn(TR, match && 'cursor-pointer')}
                          onClick={() => match && setSelectedClient(match.id)}
                        >
                          <TableCell className={`${WS_TD} font-medium`}>{r.clientName}</TableCell>
                          <TableCell className={`${WS_TD_NUM} font-semibold`}>{inr(r.open)}</TableCell>
                          <TableCell className={WS_TD}>{r.oldest || '—'}</TableCell>
                          <TableCell className={WS_TD}>{r.bucket}</TableCell>
                          <TableCell className={`${WS_TD} text-muted-foreground`}>{r.managedBy}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </TableCard>
          </TabsContent>
        </>
      )}

      <ReceiptFormDialog
        open={receiptDialogOpen}
        onOpenChange={setReceiptDialogOpen}
        homeState={homeState}
        periodMonth={selectedMonth}
        projects={projects}
        existing={editing}
        onSave={onSaveReceipt}
      />
    </Tabs>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const AdvancesPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <AdvancesPhone /> : <AdvancesDesktop />;
};

export default AdvancesPage;

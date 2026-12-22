import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDevice } from '@/lib/device';
import Gstr3bAdjustmentsPhone from '@/pages/phone/monthly/Gstr3bAdjustmentsPhone';
import { Navigate } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/gstr9/badge';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SearchableMonthSelect } from '@/components/ui/searchable-month-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { PageHeader } from '@/components/layout/PageHeader';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { FileSignature, FileCheck2, Plus, Trash2, Loader2, ClipboardEdit } from 'lucide-react';
import { Money, SectionCard } from '@/components/gstr9/ui';
import { ContextBar, InfoBanner, KpiStrip, NextStepCard, RowMenu, TableCard } from '@/components/page';
import { CountBadge, TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import {
  WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TD_NUM, WS_TR, WS_TR_TOTAL,
  WS_FILTER_LABEL, WS_CONTROL,
} from '@/components/workspace/theme';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { only, touched } from '@/lib/liveTouched';
import { SAVED_MEANWHILE } from '@/lib/guardedMonthRow';
import { useMergedFields } from '@/hooks/useMergedFields';
import { EditConflicts } from '@/components/live/EditConflicts';
import { addGstr3bAdjustment, adjustmentFormProblem, BUILDER_REVERSAL_ROW_MSG, deleteGstr3bAdjustment, isBuilderReversalRow } from '@/lib/gstr3bAdjustmentWrites';

interface Client { id: string; name: string; gstin: string; }

interface AdjustmentRow {
  id: string;
  client_id: string;
  period_month: string;
  table_ref: string;
  label: string;
  source: string;
  taxable_value: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  reason: string;
  created_at: string;
  created_by: string | null;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const inr = (n: number | undefined) =>
  (n || n === 0 ? Number(n) : 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const TABLE_REF_OPTIONS = [
  { value: '3.1(a)', label: '3.1(a) — Outward taxable supplies' },
  { value: '3.1(b)', label: '3.1(b) — Outward zero-rated supplies' },
  { value: '3.1(c)', label: '3.1(c) — Nil rated / exempt supplies' },
  { value: '3.1(d)', label: '3.1(d) — Inward supplies liable to RCM' },
  { value: '3.1(e)', label: '3.1(e) — Non-GST outward supplies' },
  { value: '4A(5)', label: '4A(5) — All other ITC' },
  { value: '4B(1)', label: '4B(1) — ITC reversed (Rule 38/42/43 & 17(5))' },
  { value: 'Other', label: 'Other' },
];

const TH = `h-auto ${WS_TH}`;

const SOURCE_OPTIONS = ['Manual', 'GSTR-1A', 'Prior Period'];

const NO_REMARKS = { remarks: '' };

const emptyForm = {
  table_ref: '3.1(a)',
  label: '',
  source: 'Manual',
  taxable_value: '',
  igst: '',
  cgst: '',
  sgst: '',
  cess: '',
  reason: '',
};

const Gstr3bAdjustmentsDesktop: React.FC = () => {
  const { user, can } = useAuth();
  const isAllowed = can('gstr3b_adjustments');

  const { selectedClientId: selectedClient, setSelectedClientId: setSelectedClient } = useClient();
  const { selectedMonth, setSelectedMonth } = useMonth();

  const [clients, setClients] = useState<Client[]>([]);
  const [tab, setTab] = useState('adjustments');

  // ── Manual Adjustments ──────────────────────────────────────────────────
  const [rows, setRows] = useState<AdjustmentRow[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [isSaving, setIsSaving] = useState(false);

  // ── GSTR-1A filing status ───────────────────────────────────────────────
  // Read from the portal (21 Oct 2026): the Filing Status pull of a GSTR-1
  // keeps a GSTR-1A it sees as its own record (gst_filed_returns 'GSTR1A'),
  // never on the GSTR-1 row. It is no longer ticked or typed here.
  const [gstr1aFiled, setGstr1aFiled] = useState(false);
  const [gstr1aArn, setGstr1aArn] = useState('');
  const [gstr1aDate, setGstr1aDate] = useState<string | null>(null);
  const typed = useMergedFields<typeof NO_REMARKS>(NO_REMARKS);
  const gstr1aRemarks = typed.values.remarks;
  const setGstr1aRemarks = (remarks: string) => typed.set({ remarks });
  const [gstr1aRecordId, setGstr1aRecordId] = useState<string | null>(null);
  const [isSavingGstr1a, setIsSavingGstr1a] = useState(false);
  // Layout only (v3): the long help under each tab's one-line banner.
  const [helpOpen, setHelpOpen] = useState(false);

  const fetchClients = useCallback(async () => {
    const { data, error } = await supabase.from('clients').select('id, name, gstin').order('name');
    if (error) throw error;
    setClients((data || []) as Client[]);
  }, []);
  useEffect(() => { fetchClients().catch(() => undefined); }, [fetchClients]);

  const monthOptions = useMemo(() => {
    const months: { value: string; label: string }[] = [];
    const now = new Date();
    const startDate = new Date(2024, 3, 1);
    const endDate = new Date(now.getFullYear(), now.getMonth() + 12, 1);
    let cur = new Date(startDate);
    while (cur <= endDate) {
      const mm = String(cur.getMonth() + 1).padStart(2, '0');
      months.push({ value: `${mm}/${cur.getFullYear()}`, label: `${MONTH_SHORT[cur.getMonth()]} ${cur.getFullYear()}` });
      cur.setMonth(cur.getMonth() + 1);
    }
    return months.sort((a, b) => {
      const [aM, aY] = a.value.split('/').map(Number);
      const [bM, bY] = b.value.split('/').map(Number);
      return bY * 12 + bM - (aY * 12 + aM);
    });
  }, []);

  const rowsSeq = useRef(0);
  const fetchRows = useCallback(async (quiet = false) => {
    const seq = ++rowsSeq.current;
    if (!selectedClient || !selectedMonth) { setRows([]); return; }
    if (!quiet) setIsLoading(true);
    const { data, error } = await supabase
      .from('gstr3b_adjustments')
      .select('*')
      .eq('client_id', selectedClient)
      .eq('period_month', selectedMonth)
      .order('created_at', { ascending: false });
    if (seq !== rowsSeq.current) return;
    if (error && quiet) throw error;
    if (error) toast.error('Failed to load adjustments: ' + error.message);
    setRows((data as AdjustmentRow[]) || []);
    setIsLoading(false);
  }, [selectedClient, selectedMonth]);

  useEffect(() => { fetchRows(); }, [fetchRows]);

  const g1aSeq = useRef(0);
  const g1aKey = useRef('');
  const { receive } = typed;
  const fetchGstr1a = useCallback(async (quiet = false) => {
    const seq = ++g1aSeq.current;
    const key = `${selectedClient}|${selectedMonth}`;
    if (!selectedClient || !selectedMonth) {
      setGstr1aFiled(false); setGstr1aArn(''); setGstr1aDate(null); receive(NO_REMARKS, true); setGstr1aRecordId(null); g1aKey.current = key;
      return;
    }
    const [{ data, error }, { data: pulled, error: pulledError }] = await Promise.all([
      supabase
        .from('filing_status')
        .select('id, remarks')
        .eq('client_id', selectedClient)
        .eq('return_type', 'GSTR-1A')
        .eq('period_month', selectedMonth)
        .maybeSingle(),
      supabase
        .from('gst_filed_returns')
        .select('arn, filed_date, status')
        .eq('client_id', selectedClient)
        .eq('return_type', 'GSTR1A')
        .eq('period_month', selectedMonth)
        .maybeSingle(),
    ]);
    if (seq !== g1aSeq.current) return;
    if (quiet && (error || pulledError)) throw error || pulledError;
    const rec = data as { id: string; remarks: string | null } | null;
    const g = pulled as { arn: string | null; filed_date: string | null; status: string | null } | null;
    setGstr1aRecordId(rec?.id ?? null);
    setGstr1aFiled(!!g?.arn);
    setGstr1aArn(g?.arn || '');
    setGstr1aDate(g?.filed_date || null);
    receive({ remarks: rec?.remarks || '' }, g1aKey.current !== key);
    g1aKey.current = key;
  }, [selectedClient, selectedMonth, receive]);

  useEffect(() => { fetchGstr1a(); }, [fetchGstr1a]);

  // Another person's change to this month's adjustments or GSTR-1A.
  useLiveChanges(['gstr3b_adjustments', 'filing_status', 'gst_filed_returns', 'clients'], { clientId: selectedClient, period: selectedMonth }, async (e) => {
    await Promise.all([
      touched(e, 'gstr3b_adjustments') ? fetchRows(true) : null,
      touched(e, 'filing_status', 'gst_filed_returns') ? fetchGstr1a(true) : null,
      touched(e, 'clients') ? fetchClients() : null,
    ]);
    const mine = only(e, 'gstr3b_adjustments');
    if (mine.changes.length) noteLiveUpdate(mine, 'GSTR-3B Adjustments');
  });

  const selectedClientData = clients.find((c) => c.id === selectedClient);

  const totals = useMemo(() => rows.reduce((acc, r) => ({
    taxable: acc.taxable + (Number(r.taxable_value) || 0),
    igst: acc.igst + (Number(r.igst) || 0),
    cgst: acc.cgst + (Number(r.cgst) || 0),
    sgst: acc.sgst + (Number(r.sgst) || 0),
    cess: acc.cess + (Number(r.cess) || 0),
  }), { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 }), [rows]);

  const openAddDialog = (source?: string) => {
    setForm({ ...emptyForm, source: source || 'Manual' });
    setDialogOpen(true);
  };

  const handleSaveAdjustment = async () => {
    if (!selectedClient || !selectedMonth) return;
    const problem = adjustmentFormProblem(form);
    if (problem) { toast.error(problem); return; }
    setIsSaving(true);
    try {
      await addGstr3bAdjustment(selectedClient, selectedMonth, form, user?.id ?? null);
      toast.success('Adjustment recorded.');
      setDialogOpen(false);
      await fetchRows();
    } catch (e: any) {
      toast.error('Could not save: ' + e.message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (row: AdjustmentRow) => {
    if (isBuilderReversalRow(row)) {
      toast.error(BUILDER_REVERSAL_ROW_MSG);
      return;
    }
    if (!window.confirm(`Remove this adjustment ("${row.label}")? This does not undo anything already pushed or filed.`)) return;
    try { await deleteGstr3bAdjustment(row); } catch (e) { toast.error('Could not delete: ' + (e as Error).message); void fetchRows(true).catch(() => undefined); return; }
    toast.success('Adjustment removed.');
    await fetchRows();
  };

  const handleSaveGstr1a = async () => {
    if (!selectedClient || !selectedMonth) return;
    if (typed.waiting()) { toast.error('Someone else changed these remarks. Choose which to keep, then save.'); return; }
    setIsSavingGstr1a(true);
    try {
      // Remarks only: whether a GSTR-1A was filed, and its ARN, come from the
      // portal (a database trigger refuses Filed / ARN typed by hand).
      // Written only while the remarks are as this page read them.
      const values = { remarks: gstr1aRemarks.trim() || null, updated_by: user?.id ?? null, updated_at: new Date().toISOString() };
      let written: boolean;
      if (gstr1aRecordId) {
        const q = supabase.from('filing_status').update(values).eq('id', gstr1aRecordId);
        const { data, error } = await (typed.base.remarks ? q.eq('remarks', typed.base.remarks) : q.or('remarks.is.null,remarks.eq.')).select('id');
        if (error) throw error;
        written = !!data?.length;
      } else {
        const { error } = await supabase.from('filing_status')
          .insert({ client_id: selectedClient, return_type: 'GSTR-1A', period_month: selectedMonth, ...values });
        if (error && error.code !== '23505') throw error;
        written = !error;
      }
      if (!written) { await fetchGstr1a(true); toast.warning(SAVED_MEANWHILE); return; }
      setGstr1aRemarks(gstr1aRemarks.trim());
      toast.success('GSTR-1A remarks saved.');
      await fetchGstr1a();
    } catch (e: any) {
      toast.error('Could not save: ' + e.message);
    } finally {
      setIsSavingGstr1a(false);
    }
  };

  if (!isAllowed) {
    return <Navigate to="/dashboard" replace />;
  }

  const periodLabel = monthOptions.find((m) => m.value === selectedMonth)?.label;

  return (
    <Tabs value={tab} onValueChange={setTab} className={WS_PAGE}>
      <PageHeader
        compact
        title="GSTR-3B Adjustments"
        subtitle="GSTR-1A and manual corrections"
        icon={<FileSignature />}
        tabs={
          <TabsList className={TAB_LIST_CLASS}>
            <TabsTrigger className={TAB_TRIGGER_CLASS} value="adjustments">
              Manual Adjustments {rows.length > 0 && <CountBadge n={rows.length} label="adjustments" />}
            </TabsTrigger>
            <TabsTrigger className={TAB_TRIGGER_CLASS} value="gstr1a">GSTR-1A</TabsTrigger>
          </TabsList>
        }
      />

      {/* One context bar (v3): client, month and the page's one primary. */}
      <ContextBar
        pickers={<>
          <label className="w-full min-w-0 space-y-0.5 sm:w-64">
            <span className={WS_FILTER_LABEL}>Client</span>
            <SearchableSelect
              options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin }))}
              value={selectedClient}
              onValueChange={setSelectedClient}
              placeholder="Select Client"
              searchPlaceholder="Type to search clients..."
              emptyText="No clients found."
              className={WS_CONTROL}
            />
          </label>
          <label className="w-40 min-w-0 space-y-0.5">
            <span className={WS_FILTER_LABEL}>Month</span>
            <SearchableMonthSelect
              options={monthOptions}
              value={selectedMonth}
              onValueChange={setSelectedMonth}
              placeholder="Select Month"
              className={`w-full ${WS_CONTROL}`}
            />
          </label>
        </>}
        actions={selectedClient && selectedMonth && tab === 'adjustments' ? (
          <Button size="sm" className={WS_BTN} onClick={() => openAddDialog()}>
            <Plus className="h-3.5 w-3.5" /> Add Adjustment
          </Button>
        ) : undefined}
      />

      {!selectedClient || !selectedMonth ? (
        <Card>
          <CardContent className="px-4 py-3">
            <TableEmptyState
              icon={<FileSignature className="h-6 w-6" />}
              title="No client or month selected"
              description="Select a client and a return period above."
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <EditConflicts conflicts={typed.conflicts('GSTR-1A of this month', { remarks: 'Remarks' })} onKeep={() => typed.settle(true)} onTake={() => typed.settle(false)} />
          {/* Tiles (v3): one row of summaries; the tabs live in the header. */}
          <KpiStrip
            items={[
              { key: 'count', label: 'Manual adjustments', value: isLoading ? '…' : rows.length, hint: periodLabel },
              { key: 'taxable', label: 'Taxable value', value: <Money value={totals.taxable} /> },
              { key: 'tax', label: 'Tax · IGST + CGST + SGST + Cess', value: <Money value={totals.igst + totals.cgst + totals.sgst + totals.cess} /> },
              {
                key: 'gstr1a',
                label: 'GSTR-1A',
                value: gstr1aFiled ? 'Filed' : 'Not filed',
                hint: gstr1aFiled && gstr1aArn ? `ARN ${gstr1aArn}` : undefined,
                tone: gstr1aFiled ? 'ok' : 'neutral',
              },
            ]}
          />

          {/* ── Manual Adjustments ─────────────────────────────────────── */}
          <TabsContent value="adjustments" className="mt-0 space-y-3">
            <InfoBanner
              lead="Not pulled into the GSTR-3B draft."
              action={
                <button type="button" aria-expanded={helpOpen} onClick={() => setHelpOpen((o) => !o)}>
                  {helpOpen ? 'Hide' : 'How adjustments work'}
                </button>
              }
            >
              Add these rows on the GSTR-3B by hand before it is filed.
            </InfoBanner>
            {helpOpen && (
              <p className="rounded-lg border bg-card px-3.5 py-2.5 text-xs text-muted-foreground">
                These rows are <strong>not</strong> pulled automatically into the GSTR-3B draft on the GSTR-3B
                page — that page is always computed live from GSTR-1, ITC Summary and RCM for this exact
                period. Use this list as the record of what still needs to be added by hand (e.g. a GSTR-1A
                amendment, or a prior period's output tax being trued up here) before the return is filed.
              </p>
            )}

            <TableCard
              title={<>{selectedClientData?.name} · {periodLabel}</>}
              count={isLoading ? undefined : rows.length}
              description="Adjustments recorded for this client and period"
              bodyClassName={rows.length > 0 && !isLoading ? 'px-0 pb-0' : undefined}
            >
              {isLoading ? (
                <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
              ) : rows.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No adjustments recorded for this period.</p>
              ) : (
                <Table className={WS_TABLE} containerClassName={`${WS_TABLE_WRAP} max-h-[70vh] rounded-none border-x-0 border-b-0`}>
                  <TableHeader>
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableHead className={TH}>Table</TableHead>
                      <TableHead className={TH}>Description</TableHead>
                      <TableHead className={TH}>Source</TableHead>
                      <TableHead className={`${TH} text-right`}>Taxable value</TableHead>
                      <TableHead className={`${TH} text-right`}>IGST</TableHead>
                      <TableHead className={`${TH} text-right`}>CGST</TableHead>
                      <TableHead className={`${TH} text-right`}>SGST</TableHead>
                      <TableHead className={`${TH} text-right`}>Cess</TableHead>
                      <TableHead className={`${TH} w-12`} />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.id} className={`border-0 ${WS_TR}`}>
                        <TableCell className={`${WS_TD} font-medium whitespace-nowrap`}>{r.table_ref}</TableCell>
                        <TableCell className={WS_TD}>
                          <div>{r.label}</div>
                          <div className="text-[11px] text-muted-foreground">{r.reason}</div>
                        </TableCell>
                        <TableCell className={WS_TD}>
                          <Badge variant="outline" className="text-[10px] font-medium">{r.source}</Badge>
                        </TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(r.taxable_value)}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(r.igst)}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(r.cgst)}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(r.sgst)}</TableCell>
                        <TableCell className={WS_TD_NUM}>{inr(r.cess)}</TableCell>
                        <TableCell className={`${WS_TD} py-0.5 text-center`}>
                          <RowMenu
                            label={`More actions for ${r.label}`}
                            items={[
                              {
                                key: 'remove', label: 'Remove adjustment', icon: <Trash2 />, destructive: true,
                                hidden: r.source.startsWith('Builder ITC reversal'),
                                onSelect: () => void handleDelete(r),
                              },
                            ]}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow className={`border-0 ${WS_TR_TOTAL} hover:bg-muted`}>
                      <TableCell className={WS_TD} colSpan={3}>Total</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(totals.taxable)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(totals.igst)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(totals.cgst)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(totals.sgst)}</TableCell>
                      <TableCell className={WS_TD_NUM}>{inr(totals.cess)}</TableCell>
                      <TableCell className={WS_TD} />
                    </TableRow>
                  </TableBody>
                </Table>
              )}
            </TableCard>

            {/* Where the work continues (v3). */}
            <NextStepCard
              to="/gstr3b"
              icon={<FileCheck2 />}
              title={`GSTR-3B for ${periodLabel ?? 'this month'}`}
              description="Add these adjustments to the GSTR-3B by hand before the push."
            />
          </TabsContent>

          {/* ── GSTR-1A ────────────────────────────────────────────────── */}
          <TabsContent value="gstr1a" className="mt-0 space-y-3">
            <InfoBanner
              lead="GSTR-1A comes from the portal."
              action={
                <button type="button" aria-expanded={helpOpen} onClick={() => setHelpOpen((o) => !o)}>
                  {helpOpen ? 'Hide' : 'How GSTR-1A works here'}
                </button>
              }
            >
              Log any change in output tax as a Manual Adjustment (source "GSTR-1A") too.
            </InfoBanner>
            {helpOpen && (
              <p className="rounded-lg border bg-card px-3.5 py-2.5 text-xs text-muted-foreground">
                GSTR-1A amends GSTR-1 for the <strong>same</strong> period, before GSTR-3B is filed — used
                correctly, it keeps GSTR-3B in sync rather than causing a mismatch. Whether one was filed comes
                from the GST portal: when Filing Status pulls this period's GSTR-1, a GSTR-1A filed for it is kept
                here, apart from the GSTR-1. If the amendment changed the output tax, log the delta as a Manual
                Adjustment (source "GSTR-1A") as well, so it's visible when preparing GSTR-3B.
              </p>
            )}

            <SectionCard title={<>GSTR-1A — {selectedClientData?.name} — {periodLabel}</>}>
                {gstr1aFiled ? (
                  <p className="text-sm">
                    <Badge variant="success" className="mr-2 px-1.5 text-[10px]">Filed</Badge>
                    ARN <span className="font-mono">{gstr1aArn}</span>
                    {gstr1aDate ? `, filed ${new Date(gstr1aDate).toLocaleDateString('en-IN')}` : ''}
                    <span className="text-muted-foreground"> (from the portal pull)</span>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No GSTR-1A seen on the portal for this period. Pull this period's GSTR-1 on Filing Status to check.
                  </p>
                )}
                <div className="space-y-0.5">
                  <Label htmlFor="gstr1a-remarks" className={WS_FILTER_LABEL}>Remarks</Label>
                  <Textarea
                    id="gstr1a-remarks"
                    value={gstr1aRemarks}
                    onChange={(e) => setGstr1aRemarks(e.target.value)}
                    placeholder="What was amended and why"
                    rows={3}
                    className="text-xs md:text-xs"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className={WS_BTN} onClick={handleSaveGstr1a} disabled={isSavingGstr1a}>
                    {isSavingGstr1a ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    Save
                  </Button>
                  {gstr1aFiled && (
                    <Button size="sm" variant="outline" className={WS_BTN} onClick={() => { setTab('adjustments'); openAddDialog('GSTR-1A'); }}>
                      <ClipboardEdit className="h-3.5 w-3.5" /> Add adjustment for this GSTR-1A
                    </Button>
                  )}
                </div>
              </SectionCard>
            </TabsContent>
        </>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add Adjustment</DialogTitle>
            <DialogDescription>
              {selectedClientData?.name} — {monthOptions.find((m) => m.value === selectedMonth)?.label}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Table line</Label>
                <Select value={form.table_ref} onValueChange={(v) => setForm((f) => ({ ...f, table_ref: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TABLE_REF_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Source</Label>
                <Select value={form.source} onValueChange={(v) => setForm((f) => ({ ...f, source: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SOURCE_OPTIONS.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Input value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder="e.g. Omitted B2B invoice trued up this month" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label>Taxable value</Label>
                <Input type="number" value={form.taxable_value} onChange={(e) => setForm((f) => ({ ...f, taxable_value: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>IGST</Label>
                <Input type="number" value={form.igst} onChange={(e) => setForm((f) => ({ ...f, igst: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>Cess</Label>
                <Input type="number" value={form.cess} onChange={(e) => setForm((f) => ({ ...f, cess: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>CGST</Label>
                <Input type="number" value={form.cgst} onChange={(e) => setForm((f) => ({ ...f, cgst: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>SGST</Label>
                <Input type="number" value={form.sgst} onChange={(e) => setForm((f) => ({ ...f, sgst: e.target.value }))} />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Reason (required — goes into the audit trail)</Label>
              <Textarea value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} rows={2} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleSaveAdjustment} disabled={isSaving}>
              {isSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
};

// Below 768 px the phone view (Phase 3 of the phone app, src/pages/phone/monthly/).
const Gstr3bAdjustmentsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <Gstr3bAdjustmentsPhone /> : <Gstr3bAdjustmentsDesktop />;
};

export default Gstr3bAdjustmentsPage;

/**
 * Set the opening position for many units in one sitting.
 *
 * Opening balance is a one-time onboarding job: the day this software takes
 * over from the client's earlier records, every unit already mid-flight needs
 * a starting figure. Doing that unit by unit — open, type six numbers, close,
 * repeat — is the "very difficult to enter" complaint this replaces. Here the
 * as-at date is set once for the whole batch (it is, after all, one moment:
 * the day the project was onboarded), and only "Agreement value" is required
 * per row — a unit with nothing typed into it is left alone, not zeroed.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  WS_CELL_INPUT, WS_CONTROL, WS_FILTER_LABEL, WS_TABLE_WRAP, WS_TR_HEADING, WS_TR_TOTAL,
} from '@/components/workspace/theme';
import { B_TABLE, B_TD, B_TD_NUM, B_TH, B_TH_NUM, B_TR, B_TR_HEAD } from './theme';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { mergeForm, sameValue } from '@/lib/liveForm';
import { Loader2, Wallet } from 'lucide-react';
import { formatINR, type BuilderRateCode } from '@/utils/builderRates';
import { recheckStaleScheduleIII } from '@/lib/builderBuPosting';

export interface BulkOpeningUnit {
  unitId: string;
  unitNo: string;
  rateCode: BuilderRateCode;
  ratePct: number;
  isAffordable: boolean;
  /** The unit's derived gross consideration, used to prefill Agreement value when nothing is on file yet. */
  defaultAgreementValue: number;
  /** Block/Wing/Tower/Phase — units are sectioned by this (and by project, if given) rather than listed flat. */
  groupLabel?: string | null;
  /** Set when the caller spans more than one project (a client-wide run). */
  projectName?: string;
  existing?: {
    as_at_date: string;
    agreement_value: number;
    cumulative_receipts: number;
    cumulative_value_taxed: number;
    cumulative_cgst: number;
    cumulative_sgst: number;
    cumulative_tds_194ia: number;
  };
}

interface RowForm {
  agreement_value: string;
  cumulative_receipts: string;
  cumulative_value_taxed: string;
  cumulative_cgst: string;
  cumulative_sgst: string;
  cumulative_tds_194ia: string;
}

const toRowForm = (u: BulkOpeningUnit): RowForm => (u.existing ? {
  agreement_value: String(u.existing.agreement_value ?? ''),
  cumulative_receipts: String(u.existing.cumulative_receipts ?? ''),
  cumulative_value_taxed: String(u.existing.cumulative_value_taxed ?? ''),
  cumulative_cgst: String(u.existing.cumulative_cgst ?? ''),
  cumulative_sgst: String(u.existing.cumulative_sgst ?? ''),
  cumulative_tds_194ia: String(u.existing.cumulative_tds_194ia ?? ''),
} : {
  agreement_value: '',
  cumulative_receipts: '',
  cumulative_value_taxed: '',
  cumulative_cgst: '',
  cumulative_sgst: '',
  cumulative_tds_194ia: '',
});

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  units: BulkOpeningUnit[];
  defaultAsAtDate: string | null;
  onSaved: () => void | Promise<void>;
}

const BulkOpeningBalancesDialog: React.FC<Props> = ({
  open, onOpenChange, units, defaultAsAtDate, onSaved,
}) => {
  const { user } = useAuth();
  const [isSaving, setIsSaving] = useState(false);
  const [asAtDate, setAsAtDate] = useState('');
  const [rows, setRows] = useState<Record<string, RowForm>>({});

  // Filled when the dialog opens. While it is open the units behind it may be
  // read again (someone else saved): what is not typed over here follows, what
  // is typed stays, and a unit both changed is refused at Save.
  const base = useRef<Record<string, { form: RowForm; existing: BulkOpeningUnit['existing'] }>>({});
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open) { wasOpen.current = false; return; }
    const first = !wasOpen.current;
    wasOpen.current = true;
    if (first) setAsAtDate(defaultAsAtDate || units.find((u) => u.existing)?.existing?.as_at_date || '');
    const before = first ? {} : base.current;
    const after: typeof base.current = {};
    units.forEach((u) => { after[u.unitId] = { form: toRowForm(u), existing: u.existing }; });
    setRows((mine) => {
      const next: Record<string, RowForm> = {};
      units.forEach((u) => {
        const b = before[u.unitId];
        const m = mine[u.unitId];
        if (first || !b || !m) { next[u.unitId] = after[u.unitId].form; return; }
        const merged = mergeForm(b.form, m, after[u.unitId].form);
        next[u.unitId] = merged.form;
        // Both changed the same figure: still "as loaded before", so Save says so.
        if (merged.clashes.length) after[u.unitId] = b;
      });
      return next;
    });
    base.current = after;
  }, [open, units, defaultAsAtDate]);

  const emptyRowForm: RowForm = {
    agreement_value: '', cumulative_receipts: '', cumulative_value_taxed: '',
    cumulative_cgst: '', cumulative_sgst: '', cumulative_tds_194ia: '',
  };

  const setField = (unitId: string, field: keyof RowForm, value: string) => {
    setRows((prev) => {
      const current = prev[unitId] || emptyRowForm;
      const next = { ...current, [field]: value };
      // Agreement value is what marks a row "active" (see handleSave's
      // `active` filter) — typing into any other field first, with Agreement
      // value still blank, silently dropped that entry from the save. Default
      // it from the unit's derived consideration the moment another field
      // gets a value, so nothing typed is lost.
      if (field !== 'agreement_value' && !current.agreement_value && value) {
        const u = units.find((x) => x.unitId === unitId);
        if (u?.defaultAgreementValue) next.agreement_value = String(u.defaultAgreementValue);
      }
      return { ...prev, [unitId]: next };
    });
  };

  const active = units
    .map((u) => ({ u, form: rows[u.unitId] }))
    .filter((r) => r.form && (parseFloat(r.form.agreement_value) || 0) > 0);

  const totals = active.reduce((t, r) => ({
    agreement: t.agreement + (parseFloat(r.form.agreement_value) || 0),
    taxed: t.taxed + (parseFloat(r.form.cumulative_value_taxed) || 0),
    cgst: t.cgst + (parseFloat(r.form.cumulative_cgst) || 0),
    sgst: t.sgst + (parseFloat(r.form.cumulative_sgst) || 0),
  }), { agreement: 0, taxed: 0, cgst: 0, sgst: 0 });

  // Block/Phase-wise sections, shown only when there is more than one group.
  const groupKeyOf = (u: BulkOpeningUnit) => `${u.projectName ?? ''}::${u.groupLabel ?? 'Ungrouped'}`;
  const groupLabelOf = (u: BulkOpeningUnit) => [u.projectName, u.groupLabel || 'Ungrouped'].filter(Boolean).join(' — ');
  const hasGrouping = useMemo(() => new Set(units.map(groupKeyOf)).size > 1, [units]);

  const handleSave = async () => {
    if (!asAtDate) { toast.error('As-at date is required'); return; }
    if (!active.length) return;
    // Only the units changed here (or whose as-at date moves) are written.
    const toSave = active.filter(({ u, form }) => {
      const b = base.current[u.unitId];
      return !b?.existing || b.existing.as_at_date !== asAtDate || !sameValue(b.form, form);
    });
    if (!toSave.length) { toast.info('Nothing has changed, so nothing was saved.'); return; }
    setIsSaving(true);
    try {
      const { data: now, error: nErr } = await supabase.from('builder_opening_balances')
        .select('unit_id, as_at_date, agreement_value, cumulative_receipts, cumulative_value_taxed, cumulative_cgst, cumulative_sgst, cumulative_tds_194ia')
        .in('unit_id', toSave.map(({ u }) => u.unitId));
      if (nErr) throw nErr;
      const held = new Map((now || []).map(({ unit_id, ...r }) => [unit_id, r]));
      const moved = toSave.filter(({ u }) => {
        const was = base.current[u.unitId]?.existing;
        const is = held.get(u.unitId);
        return !!was !== !!is || (!!was && !!is && Object.entries(is).some(([k, v]) => String(v ?? '') !== String(was[k as keyof typeof was] ?? '')));
      });
      if (moved.length) {
        // Shown once and accepted: a second Save is made knowing the other's figures.
        moved.forEach(({ u }) => { base.current[u.unitId] = { form: base.current[u.unitId]?.form ?? toRowForm(u), existing: held.get(u.unitId) as BulkOpeningUnit['existing'] }; });
        toast.error(`Nothing was saved: someone else changed the opening balance of ${moved.map(({ u }) => u.unitNo).join(', ')} meanwhile. Check ${moved.length === 1 ? 'it' : 'them'} on the project first; Save again writes the figures typed here.`, { duration: 12000 });
        return;
      }
      const { error } = await supabase.from('builder_opening_balances').upsert(
        toSave.map(({ u, form }) => ({
          unit_id: u.unitId,
          as_at_date: asAtDate,
          agreement_value: parseFloat(form.agreement_value) || 0,
          cumulative_receipts: parseFloat(form.cumulative_receipts) || 0,
          cumulative_value_taxed: parseFloat(form.cumulative_value_taxed) || 0,
          cumulative_cgst: parseFloat(form.cumulative_cgst) || 0,
          cumulative_sgst: parseFloat(form.cumulative_sgst) || 0,
          cumulative_tds_194ia: parseFloat(form.cumulative_tds_194ia) || 0,
          is_affordable_at_opening: u.isAffordable,
          rate_code_at_opening: u.rateCode,
          updated_by: user?.id ?? null,
        })),
        { onConflict: 'unit_id' },
      );
      if (error) throw error;
      toast.success(`Opening balance set for ${toSave.length} unit${toSave.length === 1 ? '' : 's'}.`);
      onOpenChange(false);
      await onSaved();
      // Any of these may prove a unit already frozen Schedule III off its
      // dastavej/BU was actually booked before that cut-off all along —
      // self-heals that, silently, for whichever ones it applies to.
      Promise.allSettled(
        toSave.map(({ u }) => recheckStaleScheduleIII({ unitId: u.unitId, userId: user?.id ?? null })),
      ).then((results) => {
        const reclassified = results.filter((r) => r.status === 'fulfilled' && r.value === 'RECLASSIFIED').length;
        if (reclassified > 0) {
          toast.info(`${reclassified} unit${reclassified === 1 ? '' : 's'} re-checked and no longer Schedule III.`);
          void onSaved();
        }
      });
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wallet className="h-4 w-4" /> Opening balances — all units
          </DialogTitle>
          <DialogDescription>
            One as-at date for the whole project — the day it was onboarded into this software. Only rows
            with an agreement value are saved, so a unit left blank is not touched. "Value already taxed" is
            the base the BU differential deducts from — enter what was offered to tax, not what was received.
          </DialogDescription>
        </DialogHeader>

        <div className="max-w-xs">
          <Label className={cn(WS_FILTER_LABEL, 'mb-0.5 block')}>As at date *</Label>
          <Input type="date" className={WS_CONTROL} value={asAtDate} onChange={(e) => setAsAtDate(e.target.value)} />
        </div>

        <Table className={B_TABLE} containerClassName={cn(WS_TABLE_WRAP, 'max-h-[50vh]')}>
            <TableHeader>
              <TableRow className={B_TR_HEAD}>
                <TableHead className={B_TH}>Unit</TableHead>
                <TableHead className={B_TH}>Rate</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-36")}>Agreement value</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-36")}>Value taxed</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-32")}>CGST</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-32")}>SGST</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-32")}>Receipts (memo)</TableHead>
                <TableHead className={cn(B_TH_NUM, "w-32")}>TDS to date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {units.map((u, idx) => {
                const form = rows[u.unitId] || toRowForm(u);
                const isActive = (parseFloat(form.agreement_value) || 0) > 0;
                const showGroupHeader = hasGrouping
                  && (idx === 0 || groupKeyOf(units[idx - 1]) !== groupKeyOf(u));
                return (
                  <React.Fragment key={u.unitId}>
                  {showGroupHeader && (
                    <TableRow className={cn(WS_TR_HEADING, 'border-0 hover:bg-muted/50')}>
                      <TableCell colSpan={8} className={cn(B_TD, 'text-muted-foreground')}>
                        {groupLabelOf(u)}
                      </TableCell>
                    </TableRow>
                  )}
                  <TableRow className={cn(B_TR, isActive && 'bg-primary/5')}>
                    <TableCell className={cn(B_TD, 'font-medium')}>
                      {u.unitNo}
                      {u.existing && <span className="block text-[11px] font-normal text-muted-foreground">on file</span>}
                    </TableCell>
                    <TableCell className={B_TD}>
                      <Badge variant="outline" className="text-[10px] font-medium">{u.ratePct}%</Badge>
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.agreement_value}
                        onChange={(e) => setField(u.unitId, 'agreement_value', e.target.value)}
                        placeholder={u.defaultAgreementValue ? formatINR(u.defaultAgreementValue) : '—'}
                      />
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.cumulative_value_taxed}
                        onChange={(e) => setField(u.unitId, 'cumulative_value_taxed', e.target.value)}
                        placeholder="—"
                      />
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.cumulative_cgst}
                        onChange={(e) => setField(u.unitId, 'cumulative_cgst', e.target.value)}
                        placeholder="—"
                      />
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.cumulative_sgst}
                        onChange={(e) => setField(u.unitId, 'cumulative_sgst', e.target.value)}
                        placeholder="—"
                      />
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.cumulative_receipts}
                        onChange={(e) => setField(u.unitId, 'cumulative_receipts', e.target.value)}
                        placeholder="—"
                      />
                    </TableCell>
                    <TableCell className={cn(B_TD, 'p-0')}>
                      <Input
                        inputMode="decimal" className={cn(WS_CELL_INPUT, 'text-right tabular-nums')}
                        value={form.cumulative_tds_194ia}
                        onChange={(e) => setField(u.unitId, 'cumulative_tds_194ia', e.target.value)}
                        placeholder="—"
                      />
                    </TableCell>
                  </TableRow>
                  </React.Fragment>
                );
              })}
            </TableBody>
            <TableFooter className="sticky bottom-0 z-10 border-t-0 bg-muted">
              <TableRow className={cn(WS_TR_TOTAL, 'border-0 hover:bg-muted')}>
                <TableCell colSpan={2} className={B_TD}>
                  {active.length} of {units.length} units
                </TableCell>
                <TableCell className={B_TD_NUM}>{formatINR(totals.agreement)}</TableCell>
                <TableCell className={B_TD_NUM}>{formatINR(totals.taxed)}</TableCell>
                <TableCell className={B_TD_NUM}>{formatINR(totals.cgst)}</TableCell>
                <TableCell className={B_TD_NUM}>{formatINR(totals.sgst)}</TableCell>
                <TableCell className={B_TD} />
                <TableCell className={B_TD} />
              </TableRow>
            </TableFooter>
          </Table>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSave} disabled={isSaving || !active.length || !asAtDate}>
            {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save {active.length || ''} opening balance{active.length === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BulkOpeningBalancesDialog;

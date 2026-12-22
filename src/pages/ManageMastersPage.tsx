import React, { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { KpiStrip, RowMenu, TableCard, type KpiItem } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TD_NUM, WS_TR,
} from '@/components/workspace/theme';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/components/layout/PageHeader';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import { Settings, Plus, Pencil, Trash2, Loader2, ArrowLeft } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useDevice } from '@/lib/device';
import MastersPhone from '@/pages/phone/admin/MastersPhone';
import { cn } from '@/lib/utils';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { changedColumns, changedElsewhereMsg, guardedUpdate } from '@/lib/liveForm';

interface RCMMaster {
  id: string;
  expense_name: string;
  rate: string;
  supply_type: string;
  is_active: boolean;
  created_at: string | null;
  updated_at?: string | null;
}

const SUPPLY_LABEL: Record<string, string> = { intrastate: 'Intra-state', interstate: 'Inter-state' };
const TAX_HEADS: Record<string, string> = { intrastate: 'CGST + SGST', interstate: 'IGST' };
const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

/** Small red asterisk marking a required field. */
const RequiredMark: React.FC = () => (
  <span className="text-destructive" aria-hidden="true">
    {' '}
    *
  </span>
);

interface ManageMastersPageProps {
  /** Rendered inside another page (the Settings "Masters" tab): hides the back
   *  button and uses a smaller heading so there is no duplicate page title. */
  embedded?: boolean;
}

const ManageMastersPage: React.FC<ManageMastersPageProps> = ({ embedded = false }) => {
  const navigate = useNavigate();
  const { user, canManageRCMMasters } = useAuth();
  const { isPhoneLayout } = useDevice();
  const [masters, setMasters] = useState<RCMMaster[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedMaster, setSelectedMaster] = useState<RCMMaster | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Form state
  const [expenseName, setExpenseName] = useState('');
  const [rate, setRate] = useState<string>('5%');
  const [supplyType, setSupplyType] = useState<string>('intrastate');
  const [showValidation, setShowValidation] = useState(false);

  // Table filters (v3: in the table card's header; the tiles filter too)
  const [search, setSearch] = useState('');
  const [supplyFilter, setSupplyFilter] = useState<string>('all');
  const [rateFilter, setRateFilter] = useState<string>('all');
  const [showInactive, setShowInactive] = useState(false);

  // Check if user has permission
  const hasPermission = canManageRCMMasters();

  const expenseNameInvalid = showValidation && !expenseName.trim();

  // quiet: a live refresh (no spinner or message; a failed read throws and is tried again).
  const fetchMasters = useCallback(async (quiet = false) => {
    if (!quiet) setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from('rcm_masters')
        .select('*')
        .order('expense_name');

      if (error) throw error;
      setMasters(data || []);
    } catch (error) {
      if (quiet) throw error;
      toast.error('Failed to fetch masters: ' + (error as Error).message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchMasters();
  }, [fetchMasters]);
  // The list follows; an open form keeps what is typed, and its save is
  // refused when the master it opened was changed meanwhile.
  useLiveChanges(['rcm_masters'], {}, async (e) => {
    await fetchMasters(true);
    noteLiveUpdate(e, 'RCM masters');
  });
  const refuseChanged = (m: RCMMaster) => {
    toast.error(changedElsewhereMsg(m.expense_name));
    setShowEditDialog(false);
    setShowDeleteDialog(false);
    resetForm();
    void fetchMasters();
  };

  const resetForm = () => {
    setExpenseName('');
    setRate('5%');
    setSupplyType('intrastate');
    setSelectedMaster(null);
    setShowValidation(false);
  };

  const handleAdd = async () => {
    if (!expenseName.trim()) {
      setShowValidation(true);
      toast.error('Please enter expense name');
      return;
    }

    setIsSubmitting(true);
    try {
      const { error } = await supabase.from('rcm_masters').insert([
        {
          expense_name: expenseName.trim(),
          rate,
          supply_type: supplyType,
          is_active: true,
        },
      ]);

      if (error) throw error;

      toast.success('Master added successfully');
      setShowAddDialog(false);
      resetForm();
      fetchMasters();
    } catch (error) {
      toast.error('Failed to add master: ' + (error as Error).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEdit = async () => {
    if (!selectedMaster || !expenseName.trim()) {
      setShowValidation(true);
      toast.error('Please enter expense name');
      return;
    }

    setIsSubmitting(true);
    try {
      const held = selectedMaster as unknown as Record<string, unknown>;
      const patch = changedColumns(held, { expense_name: expenseName.trim(), rate, supply_type: supplyType });
      if (Object.keys(patch).length
        && !(await guardedUpdate('rcm_masters', { id: selectedMaster.id }, patch, held, { updated_at: new Date().toISOString() }))) {
        refuseChanged(selectedMaster);
        return;
      }

      toast.success('Master updated successfully');
      setShowEditDialog(false);
      resetForm();
      fetchMasters();
    } catch (error) {
      toast.error('Failed to update master: ' + (error as Error).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedMaster) return;

    setIsSubmitting(true);
    try {
      // Soft delete by setting is_active to false
      if (!(await guardedUpdate('rcm_masters', { id: selectedMaster.id }, { is_active: false }, { is_active: true }, { updated_at: new Date().toISOString() }))) {
        refuseChanged(selectedMaster);
        return;
      }

      toast.success('Master deleted successfully');
      setShowDeleteDialog(false);
      resetForm();
      fetchMasters();
    } catch (error) {
      toast.error('Failed to delete master: ' + (error as Error).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditDialog = (master: RCMMaster) => {
    setSelectedMaster(master);
    setExpenseName(master.expense_name);
    setRate(master.rate);
    setSupplyType(master.supply_type);
    setShowValidation(false);
    setShowEditDialog(true);
  };

  const openDeleteDialog = (master: RCMMaster) => {
    setSelectedMaster(master);
    setShowDeleteDialog(true);
  };

  const activeMasters = masters.filter((m) => m.is_active);
  const inactiveMasters = masters.filter((m) => !m.is_active);
  const intraCount = activeMasters.filter((m) => m.supply_type === 'intrastate').length;
  const interCount = activeMasters.filter((m) => m.supply_type === 'interstate').length;

  const q = search.trim().toLowerCase();
  const shownMasters = activeMasters.filter((m) =>
    (!q || m.expense_name.toLowerCase().includes(q))
    && (supplyFilter === 'all' || m.supply_type === supplyFilter)
    && (rateFilter === 'all' || m.rate === rateFilter));
  const rates = [...new Set(masters.map((m) => m.rate))].sort((a, b) => parseFloat(a) - parseFloat(b));

  const tiles: KpiItem[] = [
    { key: 'all', label: 'Active masters', value: activeMasters.length, hint: 'RCM expense heads' },
    { key: 'intrastate', label: 'Intra-state', value: intraCount, hint: 'CGST + SGST', tone: 'info' },
    { key: 'interstate', label: 'Inter-state', value: interCount, hint: 'IGST', tone: 'info' },
  ];
  if (inactiveMasters.length > 0) {
    tiles.push({ key: 'inactive', label: 'Inactive', value: inactiveMasters.length, hint: 'Deleted, kept for history' });
  }

  const addButton = hasPermission ? (
    <Button
      size="sm"
      className={WS_BTN}
      onClick={() => {
        resetForm();
        setShowAddDialog(true);
      }}
    >
      <Plus className="h-3.5 w-3.5" />
      Add master
    </Button>
  ) : undefined;

  const masterRow = (master: RCMMaster, active: boolean) => (
    <tr key={master.id} className={cn(WS_TR, !active && 'opacity-60')}>
      <td className={cn(WS_TD, 'font-medium')}>{master.expense_name}</td>
      <td className={WS_TD_NUM}>{master.rate}</td>
      <td className={WS_TD}>
        <Badge variant="outline" className="whitespace-nowrap text-[11px] font-medium">{SUPPLY_LABEL[master.supply_type] ?? master.supply_type}</Badge>
      </td>
      <td className={cn(WS_TD, 'whitespace-nowrap text-xs text-muted-foreground')}>{TAX_HEADS[master.supply_type] ?? '—'}</td>
      <td className={cn(WS_TD, 'whitespace-nowrap text-xs text-muted-foreground')}>
        {fmtDate(master.updated_at ?? master.created_at)}
      </td>
      {active && (
        <td className={cn(WS_TD, 'py-0.5')}>
          {hasPermission && (
            <div className="flex items-center justify-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Edit ${master.expense_name}`}
                title="Edit master"
                onClick={() => openEditDialog(master)}
                className="h-8 w-8"
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <RowMenu
                label={`More actions for ${master.expense_name}`}
                heading={master.expense_name}
                items={[
                  { key: 'edit', label: 'Edit master', icon: <Pencil />, onSelect: () => openEditDialog(master) },
                  { key: 'delete', label: 'Delete master…', icon: <Trash2 />, destructive: true, onSelect: () => openDeleteDialog(master) },
                ]}
              />
            </div>
          )}
        </td>
      )}
    </tr>
  );

  const head = (active: boolean) => (
    <thead>
      <tr>
        <th className={WS_TH}>Expense name</th>
        <th className={cn(WS_TH, 'w-24 text-right')}>Rate</th>
        <th className={cn(WS_TH, 'w-32')}>Supply type</th>
        <th className={cn(WS_TH, 'w-32')}>Tax heads</th>
        <th className={cn(WS_TH, 'w-32')}>Last changed</th>
        {active && <th className={cn(WS_TH, 'w-24 text-center')}>Actions</th>}
      </tr>
    </thead>
  );

  if (isPhoneLayout && !embedded) {
    return (
      <MastersPhone
        loading={isLoading} masters={masters} canEdit={hasPermission}
        name={expenseName} onName={setExpenseName} rate={rate} onRate={setRate} supply={supplyType} onSupply={setSupplyType}
        submitting={isSubmitting}
        onOpenAdd={() => { resetForm(); setShowAddDialog(true); }}
        onOpenEdit={openEditDialog}
        onAdd={handleAdd} onEdit={handleEdit}
        onRetire={async () => { await handleDelete(); setShowEditDialog(false); }}
        editing={selectedMaster}
        sheet={showAddDialog ? 'add' : showEditDialog ? 'edit' : null}
        onCloseSheet={() => { setShowAddDialog(false); setShowEditDialog(false); resetForm(); }}
      />
    );
  }

  return (
    <div className={embedded ? 'space-y-3' : WS_PAGE}>
      {/* Header (v3): one row; inside Settings the Settings header is the page title,
          so no second title here and Add master sits on the table card. */}
      {!embedded && (
        <PageHeader
          compact
          title="RCM masters"
          subtitle="Expense heads offered on RCM summary"
          icon={<Settings />}
          back={
            <Button
              variant="ghost"
              size="icon"
              aria-label="Back to RCM Summary"
              onClick={() => navigate('/rcm-summary')}
              className="h-8 w-8 shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          }
          actions={addButton}
        />
      )}

      <KpiStrip
        items={tiles}
        activeKey={showInactive ? 'inactive' : supplyFilter === 'all' ? null : supplyFilter}
        onSelect={(key) => {
          if (key === 'inactive') { setShowInactive(true); return; }
          setShowInactive(false);
          setSupplyFilter(key === 'intrastate' || key === 'interstate' ? key : 'all');
        }}
      />

      {showInactive ? (
        <TableCard
          title="Inactive masters"
          count={inactiveMasters.length}
          description="Deleted masters are kept for history and no longer offered in the RCM dropdown"
          actions={<Button variant="outline" size="sm" className={WS_BTN} onClick={() => setShowInactive(false)}>Show active masters</Button>}
          bodyClassName="px-0 pb-0"
        >
          <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
            <table className={WS_TABLE}>
              {head(false)}
              <tbody>{inactiveMasters.map((m) => masterRow(m, false))}</tbody>
            </table>
          </div>
        </TableCard>
      ) : (
        <TableCard
          title="RCM expense masters"
          count={shownMasters.length === activeMasters.length ? activeMasters.length : `${shownMasters.length} of ${activeMasters.length}`}
          description="Expense heads offered on RCM summary, with their rate and supply type"
          search={{ value: search, onChange: setSearch, placeholder: 'Search expense name', width: 220 }}
          filters={
            <>
              <Select value={supplyFilter} onValueChange={setSupplyFilter}>
                <SelectTrigger className="h-9 w-[160px] text-sm" aria-label="Supply type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Supply type: All</SelectItem>
                  <SelectItem value="intrastate">Intra-state</SelectItem>
                  <SelectItem value="interstate">Inter-state</SelectItem>
                </SelectContent>
              </Select>
              <Select value={rateFilter} onValueChange={setRateFilter}>
                <SelectTrigger className="h-9 w-[120px] text-sm" aria-label="Rate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Rate: All</SelectItem>
                  {rates.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                </SelectContent>
              </Select>
            </>
          }
          actions={embedded ? addButton : undefined}
          bodyClassName="px-0 pb-0"
        >
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
          ) : (
            <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
              <table className={cn(WS_TABLE, 'min-w-[640px]')}>
                {head(true)}
                <tbody>
                  {shownMasters.length === 0 ? (
                    <TableEmptyState
                      colSpan={6}
                      icon={<Settings className="h-6 w-6" />}
                      title={activeMasters.length === 0 ? 'No active masters' : 'No matching masters'}
                      description={activeMasters.length === 0
                        ? 'Add an expense master to make it available in the RCM dropdown.'
                        : 'No master matches the search or filters.'}
                    />
                  ) : (
                    shownMasters.map((m) => masterRow(m, true))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </TableCard>
      )}

      {/* Add Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New Master</DialogTitle>
            <DialogDescription>
              Create an RCM expense master. It becomes selectable in the RCM expense dropdown.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="expenseName">
                Expense Name
                <RequiredMark />
              </Label>
              <Input
                id="expenseName"
                value={expenseName}
                onChange={(e) => setExpenseName(e.target.value)}
                placeholder="Enter expense name"
                aria-invalid={expenseNameInvalid}
                aria-describedby={expenseNameInvalid ? 'expenseName-error' : undefined}
                className={cn(expenseNameInvalid && 'border-destructive focus-visible:ring-destructive')}
              />
              {expenseNameInvalid && (
                <p id="expenseName-error" className="text-xs text-destructive">
                  Expense name is required.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="rate">
                Rate
                <RequiredMark />
              </Label>
              <Select value={rate} onValueChange={setRate}>
                <SelectTrigger id="rate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="5%">5%</SelectItem>
                  <SelectItem value="18%">18%</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplyType">
                Supply Type
                <RequiredMark />
              </Label>
              <Select value={supplyType} onValueChange={setSupplyType}>
                <SelectTrigger id="supplyType">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="intrastate">Intrastate</SelectItem>
                  <SelectItem value="interstate">Interstate</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={isSubmitting}
              onClick={() => {
                setShowAddDialog(false);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button onClick={handleAdd} disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {isSubmitting ? 'Adding…' : 'Add Master'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Master</DialogTitle>
            <DialogDescription>
              Update the name, rate or supply type of this RCM expense master.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="editExpenseName">
                Expense Name
                <RequiredMark />
              </Label>
              <Input
                id="editExpenseName"
                value={expenseName}
                onChange={(e) => setExpenseName(e.target.value)}
                placeholder="Enter expense name"
                aria-invalid={expenseNameInvalid}
                aria-describedby={expenseNameInvalid ? 'editExpenseName-error' : undefined}
                className={cn(expenseNameInvalid && 'border-destructive focus-visible:ring-destructive')}
              />
              {expenseNameInvalid && (
                <p id="editExpenseName-error" className="text-xs text-destructive">
                  Expense name is required.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="editRate">
                Rate
                <RequiredMark />
              </Label>
              <Select value={rate} onValueChange={setRate}>
                <SelectTrigger id="editRate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="5%">5%</SelectItem>
                  <SelectItem value="18%">18%</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="editSupplyType">
                Supply Type
                <RequiredMark />
              </Label>
              <Select value={supplyType} onValueChange={setSupplyType}>
                <SelectTrigger id="editSupplyType">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="intrastate">Intrastate</SelectItem>
                  <SelectItem value="interstate">Interstate</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={isSubmitting}
              onClick={() => {
                setShowEditDialog(false);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button onClick={handleEdit} disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {isSubmitting ? 'Saving…' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Master</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{selectedMaster?.expense_name}"? This master will be
              marked as inactive and won't appear in the dropdown.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={isSubmitting}
              onClick={() => {
                setShowDeleteDialog(false);
                resetForm();
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={isSubmitting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {isSubmitting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default ManageMastersPage;

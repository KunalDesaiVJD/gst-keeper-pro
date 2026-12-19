// Manage employees on the phone: the staff list (level and role), one primary
// (Add employee, a sheet), and Remove in a person's action sheet, destructive
// and red. Every write is ManageEmployeesPage's own handler: the same confirm,
// and the same password prompt before a GST Manager is added or removed.
import React, { useState } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ActionBar, ActionSheet, EmptyState, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { cn } from '@/lib/utils';
import { STAFF_LEVEL_LABEL, isGstManagerLevel } from '@/lib/staffLevels';
import { Hint, Initials, SearchField, ToneWord } from './parts';

interface Employee { id: string; user_id: string; first_name: string; email: string | null; role: 'gst_manager' | 'employee' }

export interface EmployeesPhoneProps {
  loading: boolean;
  employees: Employee[];
  positions: { id: string; name: string }[];
  canChangeLevel: boolean;
  canPickRole: boolean;
  addOpen: boolean;
  onAddOpen: (o: boolean) => void;
  draft: { firstName: string; role: 'gst_manager' | 'employee'; positionId: string };
  onDraft: (d: { firstName: string; role: 'gst_manager' | 'employee'; positionId: string }) => void;
  submitting: boolean;
  onAdd: () => void;
  onRemove: (e: Employee) => void;
  /** The password prompt (the page's own SuperadminPasswordDialog). */
  passwordDialog: React.ReactNode;
}

export const EmployeesPhone: React.FC<EmployeesPhoneProps> = (p) => {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Employee | null>(null);
  const n = q.trim().toLowerCase();
  const shown = p.employees.filter((e) => !n || e.first_name.toLowerCase().includes(n));
  const blocked = (e: Employee) => isGstManagerLevel(e.role) && !p.canChangeLevel;

  return (
    <PhonePage title="Employees" back="/settings"
      actionBar={<ActionBar primary={{ label: 'Add employee', icon: <UserPlus className="h-5 w-5" aria-hidden />, onClick: () => p.onAddOpen(true) }} />}>
      <SearchField value={q} onChange={setQ} placeholder="Name" />
      {p.loading ? <SkeletonList rows={6} /> : shown.length === 0 ? (
        <EmptyState title={q ? 'Nobody matches' : 'No staff yet'} body={q ? undefined : 'Add the first staff login below.'} />
      ) : (
        <ListGroup label={`${p.employees.length} staff`}>
          {shown.map((e) => (
            <ListRow key={e.user_id} onClick={() => setOpen(e)} leading={<Initials name={e.first_name} />}
              title={e.first_name} sub={e.email ?? undefined}
              trailing={<ToneWord tone={isGstManagerLevel(e.role) ? 'info' : 'muted'}>{STAFF_LEVEL_LABEL[e.role]}</ToneWord>} />
          ))}
        </ListGroup>
      )}
      <Hint>Roles, extra duties and levels are set in User control.</Hint>

      <ActionSheet open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }} title={open?.first_name ?? ''}
        groups={open ? [{ key: 'g', items: [{
          key: 'remove', label: 'Remove from the firm', icon: <Trash2 className="h-5 w-5" />, destructive: true,
          disabled: blocked(open), hint: blocked(open) ? 'Needs the duty: Change staff level' : isGstManagerLevel(open.role) ? 'Asks for your password' : undefined,
          onSelect: () => p.onRemove(open),
        }] }] : []} />

      <Drawer shouldScaleBackground={false} open={p.addOpen} onOpenChange={p.onAddOpen}>
        <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">Add employee</DrawerTitle>
          <DrawerDescription className="text-sm">They sign in with their name and the default password, then change it.</DrawerDescription>
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">Name
            <input value={p.draft.firstName} onChange={(e) => p.onDraft({ ...p.draft, firstName: e.target.value })}
              className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal" />
          </label>
          <div className="mt-3 flex flex-col gap-1.5 text-[13px] font-medium">Level
            <div role="radiogroup" aria-label="Level" className="flex rounded-[10px] bg-muted p-0.5">
              {(['employee', 'gst_manager'] as const).map((lv) => (
                <button key={lv} type="button" role="radio" aria-checked={p.draft.role === lv}
                  disabled={isGstManagerLevel(lv) && !p.canChangeLevel}
                  onClick={() => p.onDraft({ ...p.draft, role: lv })}
                  className={cn('h-10 flex-1 rounded-lg text-[15px] font-medium disabled:opacity-50', p.draft.role === lv ? 'bg-card font-semibold shadow-sm' : 'text-foreground/70')}>
                  {lv === 'employee' ? 'Employee' : 'GST Manager'}
                </button>
              ))}
            </div>
          </div>
          {p.draft.role === 'employee' && p.canPickRole ? (
            <label className="mt-3 flex flex-col gap-1.5 text-[13px] font-medium">Role
              <select value={p.draft.positionId} onChange={(e) => p.onDraft({ ...p.draft, positionId: e.target.value })}
                className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
                <option value="">No role yet</option>
                {p.positions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
          ) : null}
          <button type="button" disabled={p.submitting || !p.draft.firstName.trim()} onClick={p.onAdd}
            className="mt-5 h-12 w-full rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
            {isGstManagerLevel(p.draft.role) ? 'Continue (asks your password)' : 'Add employee'}
          </button>
        </DrawerContent>
      </Drawer>
      {p.passwordDialog}
    </PhonePage>
  );
};

export default EmployeesPhone;

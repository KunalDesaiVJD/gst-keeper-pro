// Settings › Masters (RCM expenses) on the phone (PStMasters boards 1, 2).
// Rate as the leading badge, supply type below; Active and Retired are one
// switch; a master opens a sheet with its three real fields as switches,
// Retire before Save. The writes are ManageMastersPage's own handlers.
import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ActionBar, DecisionSheet, EmptyState, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { cn } from '@/lib/utils';
import { Hint, SearchField } from './parts';

interface RCMMaster { id: string; expense_name: string; rate: string; supply_type: string; is_active: boolean; created_at: string }

export interface MastersPhoneProps {
  loading: boolean;
  masters: RCMMaster[];
  canEdit: boolean;
  /** The page's form state. */
  name: string; onName: (v: string) => void;
  rate: string; onRate: (v: string) => void;
  supply: string; onSupply: (v: string) => void;
  submitting: boolean;
  /** Open the add form / the edit form for one master (the page fills the fields). */
  onOpenAdd: () => void;
  onOpenEdit: (m: RCMMaster) => void;
  onAdd: () => Promise<void>;
  onEdit: () => Promise<void>;
  onRetire: (m: RCMMaster) => Promise<void>;
  editing: RCMMaster | null;
  sheet: 'add' | 'edit' | null;
  onCloseSheet: () => void;
}

const Choice: React.FC<{ options: { v: string; label: string }[]; value: string; onPick: (v: string) => void; label: string; disabled?: boolean }> = ({ options, value, onPick, label, disabled }) => (
  <div role="radiogroup" aria-label={label} className="flex rounded-[10px] bg-muted p-0.5">
    {options.map((o) => (
      <button key={o.v} type="button" role="radio" aria-checked={value === o.v} disabled={disabled} onClick={() => onPick(o.v)}
        className={cn('h-10 flex-1 rounded-lg text-[15px] font-medium', value === o.v ? 'bg-card font-semibold shadow-sm' : 'text-foreground/70')}>
        {o.label}
      </button>
    ))}
  </div>
);

const supplyWord = (s: string) => (s === 'interstate' ? 'Interstate' : 'Intrastate');

export const MastersPhone: React.FC<MastersPhoneProps> = (p) => {
  const [view, setView] = useState<'active' | 'retired'>('active');
  const [q, setQ] = useState('');
  const [retire, setRetire] = useState<RCMMaster | null>(null);
  const active = p.masters.filter((m) => m.is_active);
  const retired = p.masters.filter((m) => !m.is_active);
  const n = q.trim().toLowerCase();
  const shown = (view === 'active' ? active : retired).filter((m) => !n || m.expense_name.toLowerCase().includes(n));

  return (
    <PhonePage title="RCM masters" back="/settings"
      actionBar={p.canEdit ? <ActionBar primary={{ label: 'Add expense', icon: <Plus className="h-5 w-5" aria-hidden />, onClick: p.onOpenAdd }} /> : undefined}>
      <SearchField value={q} onChange={setQ} placeholder="Search expense" />
      <Segmented label="Masters" value={view} onChange={(k) => setView(k as typeof view)}
        options={[{ key: 'active', label: `Active ${active.length}` }, { key: 'retired', label: `Retired ${retired.length}` }]} />
      {p.loading ? <SkeletonList rows={6} /> : shown.length === 0 ? (
        <EmptyState title={view === 'active' ? 'No RCM expenses yet' : 'Nothing retired'} body={q ? 'Nothing matches the search.' : undefined} />
      ) : (
        <ListGroup>
          {shown.map((m) => (
            <ListRow key={m.id} onClick={p.canEdit && m.is_active ? () => p.onOpenEdit(m) : undefined}
              leading={<span className="flex h-9 w-11 items-center justify-center rounded-[10px] bg-primary/10 text-[13px] font-semibold tabular-nums text-primary">{m.rate}</span>}
              title={m.expense_name} sub={supplyWord(m.supply_type)} />
          ))}
        </ListGroup>
      )}
      {!p.canEdit ? <Hint>Adding or changing a master needs the duty: RCM masters.</Hint> : null}

      <Drawer shouldScaleBackground={false} open={!!p.sheet} onOpenChange={(o) => { if (!o) p.onCloseSheet(); }}>
        <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{p.sheet === 'edit' ? 'Edit RCM expense' : 'New RCM expense'}</DrawerTitle>
          <DrawerDescription className="sr-only">The expense name, the rate and the supply type.</DrawerDescription>
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">Expense
            <input value={p.name} onChange={(e) => p.onName(e.target.value)} placeholder="e.g. Legal services by an advocate"
              className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal" />
          </label>
          <div className="mt-3 flex flex-col gap-1.5 text-[13px] font-medium">Rate
            <Choice label="Rate" value={p.rate} onPick={p.onRate} options={[{ v: '5%', label: '5%' }, { v: '18%', label: '18%' }]} />
          </div>
          <div className="mt-3 flex flex-col gap-1.5 text-[13px] font-medium">Supply type
            <Choice label="Supply type" value={p.supply} onPick={p.onSupply} options={[{ v: 'intrastate', label: 'Intrastate' }, { v: 'interstate', label: 'Interstate' }]} />
          </div>
          <div className="mt-5 flex gap-2.5">
            {p.sheet === 'edit' && p.editing ? (
              <button type="button" onClick={() => setRetire(p.editing)} disabled={p.submitting}
                className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold text-destructive">Retire</button>
            ) : null}
            <button type="button" disabled={p.submitting || !p.name.trim()} onClick={() => void (p.sheet === 'edit' ? p.onEdit() : p.onAdd())}
              className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
              {p.sheet === 'edit' ? 'Save' : 'Add'}
            </button>
          </div>
        </DrawerContent>
      </Drawer>

      <DecisionSheet open={!!retire} onOpenChange={(o) => { if (!o) setRetire(null); }} destructive
        title={retire ? `Retire ${retire.expense_name}?` : ''}
        summary="It leaves the list used for new RCM entries. Entries already made keep it."
        confirmLabel="Retire"
        onConfirm={async () => { if (retire) await p.onRetire(retire); }} />
    </PhonePage>
  );
};

export default MastersPhone;

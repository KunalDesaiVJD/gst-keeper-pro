// Settings › User Control › Client access on the phone (PStAccess boards 1, 2).
// One employee at a time: one switch (only allotted clients), one number, one
// list; taking a client off is a tap, adding is a tall sheet with search and
// ticks. Saved by the desktop's own save (staff_set_client_allotment).
import React, { useMemo, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { ActionBar, EmptyState, ListGroup, ListRow } from '@/components/phone';
import { cn } from '@/lib/utils';
import { Hint, Initials, SearchField, SwitchRow, ToneWord } from './parts';

interface Person { user_id: string; first_name: string; email: string | null }
interface ClientRow { id: string; name: string; gstin: string | null }

export interface ClientAccessPhoneProps {
  people: Person[];
  clients: ClientRow[];
  limited: Record<string, boolean>;
  allotted: Record<string, Set<string>>;
  person: Person | null;
  onPick: (id: string) => void;
  draftOn: boolean;
  onDraftOn: (v: boolean) => void;
  draft: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
}

export const ClientAccessPhone: React.FC<ClientAccessPhoneProps> = (p) => {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [aq, setAq] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const mine = useMemo(() => {
    const n = q.trim().toLowerCase();
    return p.clients.filter((c) => p.draft.has(c.id) && (!n || c.name.toLowerCase().includes(n) || (c.gstin ?? '').toLowerCase().includes(n)));
  }, [p.clients, p.draft, q]);
  const others = useMemo(() => {
    const n = aq.trim().toLowerCase();
    return p.clients.filter((c) => !p.draft.has(c.id) && (!n || c.name.toLowerCase().includes(n) || (c.gstin ?? '').toLowerCase().includes(n)));
  }, [p.clients, p.draft, aq]);

  if (!p.person) {
    return (
      <>
        <ListGroup label="Employees">
          {p.people.length === 0 ? <ListRow title="No employees yet" /> : p.people.map((x) => {
            const on = !!p.limited[x.user_id];
            const n = p.allotted[x.user_id]?.size || 0;
            return (
              <ListRow key={x.user_id} onClick={() => p.onPick(x.user_id)} leading={<Initials name={x.first_name} />}
                title={x.first_name} sub={on ? `Only allotted · ${n} client${n === 1 ? '' : 's'}` : 'Every approved client'}
                trailing={on ? <ToneWord tone={n ? 'info' : 'bad'}>{n ? 'Limited' : 'None'}</ToneWord> : null} />
            );
          })}
        </ListGroup>
        <Hint>GST Managers and the Firm Admin always see every client.</Hint>
      </>
    );
  }

  const name = p.person.first_name;
  const addPicked = () => {
    picked.forEach((id) => p.onToggle(id, true));
    setPicked(new Set());
    setAdding(false);
  };

  return (
    <>
      <ListGroup>
        <ListRow leading={<Initials name={name} />} title={name} sub={p.person.email ?? undefined}
          onClick={() => p.onPick('')} trailing={<span className="text-[15px] text-primary">Change</span>} chevron={false} />
        <SwitchRow title="Only allotted clients" label="Only allotted clients" checked={p.draftOn} onChange={p.onDraftOn}
          sub={p.draftOn ? `${p.draft.size} of ${p.clients.length} clients allotted` : 'Off: every approved client'} />
      </ListGroup>
      {p.draftOn && p.draft.size === 0 ? <Hint className="text-destructive">Add at least one client, or switch the limit off: with none, {name} would see nothing.</Hint> : null}

      <SearchField value={q} onChange={setQ} placeholder="Client or GSTIN" />
      {mine.length === 0 ? (
        <EmptyState title={p.draft.size ? 'No allotted client matches' : 'No client allotted yet'} body={p.draftOn ? `Add the clients ${name} works on.` : undefined} />
      ) : (
        <ListGroup>
          {mine.map((c) => (
            <ListRow key={c.id} leading={<Initials name={c.name} />} title={c.name} sub={c.gstin ?? undefined}
              trailing={(
                <button type="button" aria-label={`Take ${c.name} off ${name}'s list`} onClick={() => p.onToggle(c.id, false)}
                  className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground active:bg-muted">
                  <X className="h-[18px] w-[18px]" aria-hidden />
                </button>
              )} />
          ))}
        </ListGroup>
      )}
      <Hint>Clients waiting for approval are not listed until the Firm Admin approves them.</Hint>

      <ActionBar
        secondary={{ label: 'Add clients', icon: <Plus className="h-5 w-5" aria-hidden />, onClick: () => setAdding(true) }}
        primary={{ label: 'Save', onClick: p.onSave, disabled: !p.dirty, busy: p.saving }} />

      <Drawer shouldScaleBackground={false} open={adding} onOpenChange={(o) => { setAdding(o); if (!o) setPicked(new Set()); }}>
        <DrawerContent className="flex max-h-[92dvh] flex-col px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 text-center text-[17px] font-semibold">Add to {name}'s list</DrawerTitle>
          <DrawerDescription className="text-center text-xs">{picked.size} picked</DrawerDescription>
          <div className="mt-3"><SearchField value={aq} onChange={setAq} placeholder="Client or GSTIN" /></div>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-2xl border border-border/60 bg-card">
            {others.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Every client is already on the list.</p> : others.map((c) => {
              const on = picked.has(c.id);
              return (
                <button key={c.id} type="button" role="checkbox" aria-checked={on}
                  onClick={() => setPicked((s) => { const n = new Set(s); if (on) n.delete(c.id); else n.add(c.id); return n; })}
                  className="flex min-h-[56px] w-full items-center gap-3 border-b border-border/60 px-4 py-2 text-left last:border-b-0">
                  <span className={cn('flex h-6 w-6 flex-none items-center justify-center rounded-md border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                    {on ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
                  </span>
                  <span className="flex min-w-0 flex-col leading-[18px]">
                    <span className="truncate text-[15px] font-semibold">{c.name}</span>
                    <span className="truncate text-[13px] text-muted-foreground">{c.gstin}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <button type="button" onClick={addPicked} disabled={!picked.size}
            className="mt-3 h-12 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
            {picked.size ? `Add ${picked.size} client${picked.size === 1 ? '' : 's'}` : 'Pick clients'}
          </button>
        </DrawerContent>
      </Drawer>
    </>
  );
};

export default ClientAccessPhone;

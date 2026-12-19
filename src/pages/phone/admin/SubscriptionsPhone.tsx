// The seller's Subscriptions on the phone (PStMasters boards 3, 4): the firms by
// term and seats, the expired first, then one subscription with days left as
// the headline, its limits and its Firm Admins. Edit, Firm Admin, Release and
// My password open the desktop page's own dialogs (seller_* functions).
import React, { useMemo, useState } from 'react';
import { KeyRound, MoreHorizontal, Plus, Rocket, UserPlus, Pencil } from 'lucide-react';
import { ActionBar, ActionSheet, ChipRow, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { STATUS_LABEL, daysLeft, type Subscription } from '@/lib/subscriptions';
import { Hint, Initials, ToneWord, type Tone } from './parts';

const fmtDate = (d: string | null) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'No end';

function standing(s: Subscription): { word: string; tone: Tone; key: 'active' | 'expiring' | 'expired' | 'other' } {
  if (s.status !== 'active') return { word: STATUS_LABEL[s.status], tone: 'muted', key: 'other' };
  const left = daysLeft(s.expires_on);
  if (left == null) return { word: 'No expiry', tone: 'ok', key: 'active' };
  if (left < 0) return { word: 'Expired', tone: 'bad', key: 'expired' };
  if (left <= 30) return { word: `${left} days left`, tone: 'warn', key: 'expiring' };
  return { word: 'Active', tone: 'ok', key: 'active' };
}

export interface SubscriptionsPhoneProps {
  rows: Subscription[] | null;
  error: string | null;
  openId: string | null;
  onOpen: (id: string | null) => void;
  onNew: () => void;
  onEdit: (s: Subscription) => void;
  onFirmAdmin: (s: Subscription) => void;
  onRelease: (s: Subscription) => void;
  onPassword: () => void;
  dialogs: React.ReactNode;
}

export const SubscriptionsPhone: React.FC<SubscriptionsPhoneProps> = (p) => {
  const [chip, setChip] = useState<'all' | 'expiring' | 'expired' | 'other'>('all');
  const [menu, setMenu] = useState(false);
  const rows = useMemo(() => p.rows ?? [], [p.rows]);
  const open = p.openId ? rows.find((s) => s.id === p.openId) ?? null : null;

  if (open) {
    const st = standing(open);
    const left = daysLeft(open.expires_on);
    const atStaff = open.max_staff != null && open.staff_count != null && open.staff_count >= open.max_staff;
    const atClients = open.max_clients != null && open.client_count != null && open.client_count >= open.max_clients;
    return (
      <PhonePage title={open.firm_name} back
        action={(
          <button type="button" aria-label="More" onClick={() => setMenu(true)} className="flex h-11 w-11 items-center justify-center text-primary">
            <MoreHorizontal className="h-6 w-6" aria-hidden />
          </button>
        )}
        actionBar={<ActionBar overTabBar primary={{ label: 'Edit subscription', icon: <Pencil className="h-5 w-5" aria-hidden />, onClick: () => p.onEdit(open) }} />}>
        <section className="flex items-center justify-between rounded-2xl border border-border/60 bg-card px-4 py-4">
          <span className="flex flex-col">
            <span className="font-heading text-[26px] font-semibold tabular-nums">{left == null ? 'No end' : left < 0 ? `${-left} days over` : `${left} days left`}</span>
            <span className="text-[13px] capitalize text-muted-foreground">{open.plan} · to {fmtDate(open.expires_on)}</span>
          </span>
          <ToneWord tone={st.tone}>{st.word}</ToneWord>
        </section>
        <KeyValueCard title="Licence" rows={[
          { label: 'From', value: fmtDate(open.starts_on) },
          { label: 'Database', value: open.database_kind === 'this' ? 'This database' : open.supabase_project_ref || 'Own project (ref not set)' },
          ...(open.database_kind === 'separate' ? [
            { label: 'Release', value: `Ring ${open.release_ring ?? 1}${open.deployed_commit ? ` · ${open.deployed_commit.slice(0, 7)}` : ' · not released'}${open.release_status === 'failed' ? ' · failed' : ''}` },
            { label: 'Licence', value: open.licence_id ? `Issued ${open.licence_issued_at ? new Date(open.licence_issued_at).toLocaleDateString('en-IN') : ''}` : 'None' },
          ] : []),
        ]} />
        <KeyValueCard title="Limits" rows={[
          { label: 'Staff', value: <span className={atStaff ? 'text-destructive' : undefined}>{open.staff_count ?? '—'} of {open.max_staff ?? 'no limit'}</span>, numeric: true },
          { label: 'Clients', value: <span className={atClients ? 'text-destructive' : undefined}>{open.client_count ?? '—'} of {open.max_clients ?? 'no limit'}</span>, numeric: true },
        ]} note={atStaff ? 'At the limit: another staff member cannot be added.' : undefined} />
        <ListGroup label={`Firm Admins · ${open.firm_admins.length}`}>
          {open.firm_admins.length === 0 ? <ListRow title="None yet" sub="Add the firm's first Firm Admin" /> : open.firm_admins.map((a) => (
            <ListRow key={a.id} leading={<Initials name={a.first_name} />} title={a.first_name} sub={a.email ?? undefined}
              trailing={open.database_kind === 'this' && !a.active ? <ToneWord tone="muted">Removed</ToneWord> : null} />
          ))}
        </ListGroup>
        {open.contact_name || open.contact_email ? (
          <KeyValueCard title="Contact" rows={[
            ...(open.contact_name ? [{ label: 'Name', value: open.contact_name }] : []),
            ...(open.contact_email ? [{ label: 'E-mail', value: <span className="break-all">{open.contact_email}</span> }] : []),
            ...(open.contact_phone ? [{ label: 'Phone', value: open.contact_phone }] : []),
          ]} />
        ) : null}
        <Hint>A signed licence for a renewal is issued from Actions › Issue a licence on the desktop.</Hint>
        <ActionSheet open={menu} onOpenChange={setMenu} title={open.firm_name} groups={[{
          key: 'g', items: [
            { key: 'admin', label: 'Add a Firm Admin', icon: <UserPlus className="h-5 w-5" />, disabled: open.status !== 'active', hint: open.status !== 'active' ? 'Make the subscription active first' : undefined, onSelect: () => p.onFirmAdmin(open) },
            ...(open.database_kind === 'separate' ? [{ key: 'release', label: 'Release settings', icon: <Rocket className="h-5 w-5" />, onSelect: () => p.onRelease(open) }] : []),
          ],
        }]} />
        {p.dialogs}
      </PhonePage>
    );
  }

  const counts = {
    expiring: rows.filter((s) => standing(s).key === 'expiring').length,
    expired: rows.filter((s) => standing(s).key === 'expired').length,
    other: rows.filter((s) => standing(s).key === 'other').length,
  };
  const shown = rows.filter((s) => chip === 'all' || standing(s).key === chip)
    .sort((a, b) => (standing(a).key === 'expired' ? -1 : 0) - (standing(b).key === 'expired' ? -1 : 0));

  return (
    <PhonePage title="Subscriptions" subtitle={p.rows ? `${rows.length} firms · ${counts.expiring} expiring · ${counts.expired} expired` : undefined}
      action={(
        <button type="button" aria-label="My password" onClick={p.onPassword} className="flex h-11 w-11 items-center justify-center rounded-full text-primary">
          <KeyRound className="h-[22px] w-[22px]" aria-hidden />
        </button>
      )}
      actionBar={<ActionBar primary={{ label: 'New subscription', icon: <Plus className="h-5 w-5" aria-hidden />, onClick: p.onNew }} />}>
      {p.error ? <Hint className="text-destructive">{p.error}</Hint> : null}
      <ChipRow label="Subscriptions filter" value={chip} onChange={(k) => setChip(k as typeof chip)}
        chips={[{ key: 'all', label: 'All', count: rows.length }, { key: 'expiring', label: 'Expiring', count: counts.expiring },
          { key: 'expired', label: 'Expired', count: counts.expired }, { key: 'other', label: 'Suspended', count: counts.other }]} />
      {!p.rows && !p.error ? <SkeletonList rows={5} /> : shown.length === 0 ? <EmptyState title="No subscriptions" body={chip === 'all' ? 'Add the first firm below.' : undefined} /> : (
        <ListGroup>
          {shown.map((s) => {
            const st = standing(s);
            return (
              <ListRow key={s.id} onClick={() => p.onOpen(s.id)} title={s.firm_name}
                sub={`${s.plan[0]?.toUpperCase() ?? ''}${s.plan.slice(1)} · to ${fmtDate(s.expires_on)} · staff ${s.staff_count ?? '—'} of ${s.max_staff ?? 'any'}`}
                trailing={<ToneWord tone={st.tone}>{st.word}</ToneWord>} />
            );
          })}
        </ListGroup>
      )}
      <Hint>The seller login sees only this screen.</Hint>
      {p.dialogs}
    </PhonePage>
  );
};

export default SubscriptionsPhone;

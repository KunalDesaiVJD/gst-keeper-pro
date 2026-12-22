// Settings › User Control on the phone (PStPeople boards, PStAccess).
// People (level and role on one line, then one person's rows), Roles (each
// role's duties grouped by area, as switches, with a save bar that names who
// gets the change), Client access and Sign-in security (their own phone views).
// Every write is the desktop's own handler in UserControlPage: the level
// change asks the same password (SuperadminPasswordDialog, staff_set_level),
// a role is given by staff_assign_position, extras by staff_set_user_extras,
// a role saved by the page's savePosition.
import React, { useMemo, useState } from 'react';
import { MoreHorizontal, Plus, Shield, ShieldPlus, UserCog, KeyRound } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import {
  ActionBar, ActionSheet, ChipRow, EmptyState, ListGroup, ListRow, PhonePage, Segmented, SkeletonList, type SheetGroup,
} from '@/components/phone';
import { DUTIES, DUTY_BY_KEY, DUTY_MODULES, RISK_LABEL, type DutyRisk } from '@/lib/duties/catalog';
import { ROLE_PRESETS, applyKeyChange, keyDiff, suggestPreset } from '@/lib/permissionCatalog';
import { STAFF_LEVEL_LABEL, isGstManagerLevel, type StaffLevel } from '@/lib/staffLevels';
import { Hint, IconTile, Initials, SearchField, SwitchRow, ToneWord, type Tone } from './parts';

export type UcTab = 'people' | 'positions' | 'clients' | 'security';

interface Position { id: string; name: string; description: string | null; is_active: boolean; is_legacy: boolean }
interface Staff { user_id: string; first_name: string; email: string | null; role: 'gst_manager' | 'employee'; position_id: string | null }

const RISK_TONE: Record<DutyRisk, Tone> = { routine: 'info', sensitive: 'warn', critical: 'bad' };

export interface UserControlPhoneProps {
  loading: boolean;
  tab: UcTab;
  onTab: (t: UcTab) => void;
  canSeeSecurity: boolean;
  staff: Staff[];
  positions: Position[];
  grants: Record<string, Set<string>>;
  extras: Record<string, Set<string>>;
  extrasReady: boolean;
  holders: (positionId: string) => Staff[];
  canChangeLevel: boolean;
  /** The duty check: a duty the user does not hold cannot be handed on. */
  can: (duty: string) => boolean;
  // Drill-downs (search params, so the phone's back works).
  personId: string | null;
  onPerson: (id: string | null) => void;
  roleId: string | null;
  onRole: (id: string | null) => void;
  // Writes: the page's own handlers.
  onAssign: (s: Staff, positionId: string | null) => void;
  onAskLevel: (s: Staff, level: StaffLevel) => void;
  onExtras: (s: Staff) => void;
  draftKeys: Set<string> | null;
  onDraftKeys: (keys: Set<string>) => void;
  saving: boolean;
  onSaveRole: () => void;
  onDiscardRole: () => void;
  /** Said when someone else changed the open role meanwhile. */
  roleNotice?: React.ReactNode;
  onRetireRole: () => void;
  onDeleteRole: () => void;
  newName: string;
  onNewName: (v: string) => void;
  startFrom: string;
  onStartFrom: (v: string) => void;
  onCreateRole: () => void;
  clientsTab: React.ReactNode;
  securityTab: React.ReactNode;
}

export const UserControlPhone: React.FC<UserControlPhoneProps> = (p) => {
  if (p.personId) return <PersonScreen {...p} />;
  if (p.roleId) return <RoleScreen {...p} />;
  const tabs: { key: UcTab; label: string }[] = [
    { key: 'people', label: 'People' }, { key: 'positions', label: 'Roles' }, { key: 'clients', label: 'Clients' },
    ...(p.canSeeSecurity ? [{ key: 'security' as const, label: 'Sign-in' }] : []),
  ];
  return (
    <PhonePage title="User control" back="/settings">
      <Segmented label="User control" options={tabs} value={p.tab} onChange={p.onTab} />
      {p.loading ? <SkeletonList rows={6} />
        : p.tab === 'people' ? <PeopleList {...p} />
        : p.tab === 'positions' ? <RoleList {...p} />
        : p.tab === 'clients' ? p.clientsTab
        : p.securityTab}
    </PhonePage>
  );
};

// ── People ──────────────────────────────────────────────────────────────────
const PeopleList: React.FC<UserControlPhoneProps> = (p) => {
  const [q, setQ] = useState('');
  const [chip, setChip] = useState<'all' | 'managers' | 'norole'>('all');
  const posName = useMemo(() => new Map(p.positions.map((x) => [x.id, x.name])), [p.positions]);
  const noRole = p.staff.filter((s) => s.role === 'employee' && !s.position_id);
  const managers = p.staff.filter((s) => isGstManagerLevel(s.role));
  const base = chip === 'managers' ? managers : chip === 'norole' ? noRole : p.staff;
  const n = q.trim().toLowerCase();
  const shown = base.filter((s) => !n || s.first_name.toLowerCase().includes(n) || (s.email ?? '').toLowerCase().includes(n));
  return (
    <>
      <SearchField value={q} onChange={setQ} placeholder="Name or e-mail" />
      <ChipRow label="People filter" value={chip} onChange={(k) => setChip(k as typeof chip)}
        chips={[{ key: 'all', label: 'All', count: p.staff.length }, { key: 'managers', label: 'Managers', count: managers.length }, { key: 'norole', label: 'No role', count: noRole.length }]} />
      {shown.length === 0 ? <EmptyState title="Nobody here" body={q ? 'No one matches the search.' : undefined} /> : (
        <ListGroup>
          {shown.map((s) => {
            const extra = p.extras[s.user_id]?.size || 0;
            const role = isGstManagerLevel(s.role) ? 'Every duty, by level' : s.position_id ? posName.get(s.position_id) ?? 'Role' : 'No role';
            return (
              <ListRow key={s.user_id} onClick={() => p.onPerson(s.user_id)} leading={<Initials name={s.first_name} />}
                title={s.first_name}
                sub={`${STAFF_LEVEL_LABEL[s.role as StaffLevel] ?? s.role} · ${role}${extra ? ` + ${extra} extra` : ''}`}
                trailing={s.role === 'employee' && !s.position_id ? <ToneWord tone="warn">No role</ToneWord> : null} />
            );
          })}
        </ListGroup>
      )}
      <Hint>{p.canChangeLevel ? 'Changing a level asks for your password.' : 'A level is changed by a holder of the duty Change staff level.'}</Hint>
    </>
  );
};

const PersonScreen: React.FC<UserControlPhoneProps> = (p) => {
  const s = p.staff.find((x) => x.user_id === p.personId);
  const [sheet, setSheet] = useState<'level' | 'role' | null>(null);
  if (!s) {
    return <PhonePage title="Person" back><EmptyState title="Not found" body="This person is not on the staff list." /></PhonePage>;
  }
  const manager = isGstManagerLevel(s.role);
  const pos = s.position_id ? p.positions.find((x) => x.id === s.position_id) : undefined;
  const roleKeys = pos && pos.is_active ? p.grants[pos.id] ?? new Set<string>() : new Set<string>();
  const extra = [...(p.extras[s.user_id] ?? [])];
  const roleChoices = p.positions.filter((x) => (x.is_active && !x.is_legacy) || x.id === s.position_id);

  const groups: SheetGroup[] = sheet === 'level'
    ? [{ key: 'lv', items: (['employee', 'gst_manager'] as StaffLevel[]).map((lv) => ({
      key: lv, label: STAFF_LEVEL_LABEL[lv], hint: lv === s.role ? 'Now' : 'Asks for your password',
      disabled: lv === s.role, onSelect: () => p.onAskLevel(s, lv),
    })) }]
    : sheet === 'role'
      ? [{ key: 'roles', items: [
        { key: '__none', label: 'No role', hint: 'Only their extra duties', disabled: !s.position_id, onSelect: () => p.onAssign(s, null) },
        ...roleChoices.map((r) => ({
          key: r.id, label: r.name, disabled: r.is_legacy || r.id === s.position_id,
          hint: r.id === s.position_id ? 'Now' : r.is_active ? `${p.grants[r.id]?.size ?? 0} duties` : 'Retired',
          onSelect: () => p.onAssign(s, r.id),
        })),
      ] }]
      : [];

  return (
    <PhonePage title={s.first_name} back>
      <ListGroup>
        <ListRow leading={<Initials name={s.first_name} className="h-12 w-12 text-base" />} title={s.first_name} sub={s.email ?? undefined} />
      </ListGroup>
      <ListGroup>
        <ListRow leading={<IconTile><UserCog /></IconTile>} title="Level" sub={STAFF_LEVEL_LABEL[s.role as StaffLevel] ?? s.role}
          onClick={p.canChangeLevel ? () => setSheet('level') : undefined}
          trailing={p.canChangeLevel ? null : <span className="text-xs text-muted-foreground">Needs the duty</span>} />
        {manager ? (
          <ListRow leading={<IconTile><Shield /></IconTile>} title="Duties" sub="Every duty of the GST Manager level; no role needed" />
        ) : (
          <>
            <ListRow leading={<IconTile><Shield /></IconTile>} title={pos ? pos.name : 'No role'}
              sub={pos ? `Role · ${roleKeys.size} of ${DUTIES.length} duties${pos.is_active ? '' : ' · retired, off'}` : 'Choose a role to give them duties'}
              onClick={() => setSheet('role')} />
            <ListRow leading={<IconTile><ShieldPlus /></IconTile>} title={extra.length ? `${extra.length} extra dut${extra.length === 1 ? 'y' : 'ies'}` : 'No extra duties'}
              sub={extra.length ? extra.slice(0, 3).map((k) => DUTY_BY_KEY.get(k)?.label ?? k).join(', ') : 'On top of their role, for this person only'}
              onClick={p.extrasReady ? () => p.onExtras(s) : undefined} />
          </>
        )}
        <ListRow leading={<IconTile><KeyRound /></IconTile>} title="Client access" sub="Who sees which clients" onClick={() => { p.onPerson(null); p.onTab('clients'); }} />
        {p.canSeeSecurity ? (
          <ListRow leading={<IconTile><KeyRound /></IconTile>} title="Sign-in and sessions" sub="Phone and desktop sessions, reset code, end sign-in"
            onClick={() => { p.onPerson(null); p.onTab('security'); }} />
        ) : null}
      </ListGroup>
      <ActionSheet open={!!sheet} onOpenChange={(o) => { if (!o) setSheet(null); }}
        title={sheet === 'level' ? `Level of ${s.first_name}` : `Role of ${s.first_name}`} groups={groups} />
    </PhonePage>
  );
};

// ── Roles ───────────────────────────────────────────────────────────────────
const RoleList: React.FC<UserControlPhoneProps> = (p) => {
  const [adding, setAdding] = useState(false);
  const shown = p.positions.filter((x) => !x.is_legacy || p.holders(x.id).length > 0);
  const inUse = shown.filter((x) => p.holders(x.id).length > 0);
  const idle = shown.filter((x) => p.holders(x.id).length === 0);
  const row = (x: Position) => {
    const n = p.holders(x.id).length;
    return (
      <ListRow key={x.id} onClick={() => p.onRole(x.id)} leading={<IconTile><Shield /></IconTile>} title={x.name}
        sub={`${n} ${n === 1 ? 'person' : 'people'} · ${p.grants[x.id]?.size ?? 0} duties`}
        trailing={x.is_legacy ? <ToneWord tone="warn">Old</ToneWord> : !x.is_active ? <ToneWord tone="muted">Retired</ToneWord> : null} />
    );
  };
  const suggested = suggestPreset(p.newName);
  return (
    <>
      <Hint>A role is the duties an employee holds. Nothing is decided by a job title.</Hint>
      {shown.length === 0 ? <EmptyState title="No roles yet" body="Add the first role below." /> : null}
      {inUse.length ? <ListGroup label="In use">{inUse.map(row)}</ListGroup> : null}
      {idle.length ? <ListGroup label="Not in use">{idle.map(row)}</ListGroup> : null}
      <ActionBar primary={{ label: 'New role', icon: <Plus className="h-5 w-5" aria-hidden />, onClick: () => setAdding(true) }} />
      <Drawer shouldScaleBackground={false} open={adding} onOpenChange={setAdding}>
        <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">New role</DrawerTitle>
          <DrawerDescription className="text-sm">Start from the nearest job, then adjust its duties.</DrawerDescription>
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">Name
            <input value={p.newName} onChange={(e) => p.onNewName(e.target.value)} placeholder="e.g. Article Assistant"
              className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal" />
          </label>
          <label className="mt-3 flex flex-col gap-1.5 text-[13px] font-medium">Start from
            <select value={p.startFrom} onChange={(e) => p.onStartFrom(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
              <option value="">{suggested ? `Suggested: ${suggested.name}` : 'Suggested from the name'}</option>
              <option value="blank">Blank</option>
              {ROLE_PRESETS.map((r) => <option key={r.id} value={`preset:${r.id}`}>Ready-made: {r.name}</option>)}
              {p.positions.filter((x) => x.is_active && !x.is_legacy).map((r) => <option key={r.id} value={`role:${r.id}`}>Copy of {r.name}</option>)}
            </select>
          </label>
          <button type="button" disabled={!p.newName.trim()} onClick={() => { setAdding(false); p.onCreateRole(); }}
            className="mt-5 h-12 w-full rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">Create role</button>
        </DrawerContent>
      </Drawer>
    </>
  );
};

const RoleScreen: React.FC<UserControlPhoneProps> = (p) => {
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState(false);
  const role = p.positions.find((x) => x.id === p.roleId);
  if (!role || !p.draftKeys) {
    return <PhonePage title="Role" back>{p.loading ? <SkeletonList /> : <EmptyState title="Role not found" />}</PhonePage>;
  }
  const keys = p.draftKeys;
  const saved = p.grants[role.id] ?? new Set<string>();
  const diff = keyDiff(saved, keys);
  const changes = diff.add.length + diff.remove.length;
  const people = p.holders(role.id);
  const n = q.trim().toLowerCase();
  const locked = role.is_legacy;

  const toggle = (duty: string, on: boolean) => {
    const r = applyKeyChange(keys, [duty], on);
    const needs = on ? DUTY_BY_KEY.get(duty)?.needs : null;
    if (needs && !r.next.has(needs)) r.next.add(needs);
    p.onDraftKeys(r.next);
  };

  return (
    <PhonePage title={role.name} back
      action={locked ? undefined : (
        <button type="button" aria-label="More" onClick={() => setMenu(true)} className="flex h-11 w-11 items-center justify-center text-primary">
          <MoreHorizontal className="h-6 w-6" aria-hidden />
        </button>
      )}>
      {p.roleNotice}
      <ListGroup>
        <ListRow title={`${people.length} ${people.length === 1 ? 'person' : 'people'} · ${keys.size} of ${DUTIES.length} duties`}
          sub={people.map((x) => x.first_name).join(', ') || 'Nobody holds this role yet'} />
      </ListGroup>
      {locked ? <Hint>Old per-person role: it keeps working for the people on it, but cannot be changed. Give each of them a role.</Hint> : null}
      {!role.is_active && !locked ? <Hint>Retired: its holders have none of these duties until it is reactivated.</Hint> : null}
      <SearchField value={q} onChange={setQ} placeholder="Find a duty" />
      {DUTY_MODULES.map((m) => {
        const rows = DUTIES.filter((d) => d.module === m.key && (!n || d.label.toLowerCase().includes(n) || d.description.toLowerCase().includes(n)));
        if (!rows.length) return null;
        const on = rows.filter((d) => keys.has(d.key)).length;
        return (
          <ListGroup key={m.key} label={m.label} aside={<span className="tabular-nums">{on} of {rows.length}</span>}>
            {rows.map((d) => {
              const mine = p.can(d.key);
              const changed = keys.has(d.key) !== saved.has(d.key);
              return (
                <SwitchRow key={d.key} title={d.label} label={`${d.label} for ${role.name}`}
                  sub={changed ? 'Changed now' : !mine ? 'You do not hold this duty, so cannot hand it on' : d.description}
                  trailing={<ToneWord tone={RISK_TONE[d.risk]}>{RISK_LABEL[d.risk]}</ToneWord>}
                  checked={keys.has(d.key)} disabled={locked || !mine || p.saving} onChange={(v) => toggle(d.key, v)} />
              );
            })}
          </ListGroup>
        );
      })}
      {changes ? (
        <ActionBar overTabBar
          secondary={{ label: 'Discard', onClick: p.onDiscardRole, disabled: p.saving }}
          primary={{ label: 'Save role', onClick: p.onSaveRole, busy: p.saving }}>
          <p className="mb-2 text-[13px] text-muted-foreground">
            {changes} change{changes === 1 ? '' : 's'} · {people.length ? `${people.map((x) => x.first_name).join(', ')} get${people.length === 1 ? 's' : ''} them on Save` : 'nobody holds this role yet'}
          </p>
        </ActionBar>
      ) : null}
      <ActionSheet open={menu} onOpenChange={setMenu} title={role.name} groups={[{
        key: 'r', items: [
          { key: 'retire', label: role.is_active ? 'Retire role' : 'Reactivate role', onSelect: p.onRetireRole },
          { key: 'delete', label: 'Delete role', destructive: true, onSelect: p.onDeleteRole },
        ],
      }]} />
    </PhonePage>
  );
};

export default UserControlPhone;

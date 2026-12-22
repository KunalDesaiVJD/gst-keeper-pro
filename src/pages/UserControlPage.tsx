import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Archive, BriefcaseBusiness, Building2, ChevronLeft, ChevronRight, Copy, History, ListChecks, Loader2, LockKeyhole, Plus, PlusCircle,
  RotateCcw, Save, Search, Shield, Sparkles, Trash2, UserCog, Users,
} from 'lucide-react';
import { isGstManagerLevel } from '@/lib/staffLevels';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useConfirm } from '@/components/ui/confirm-dialog';
import SuperadminPasswordDialog from '@/components/dialogs/SuperadminPasswordDialog';
import { PageHeader } from '@/components/layout/PageHeader';
import { Note, SectionCard } from '@/components/gstr9/ui';
import { KpiStrip, MoreMenu, RowMenu, TableCard, type KpiItem } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_BTN, WS_CONTROL, WS_PAGE, WS_TAB, WS_TABLE, WS_TABLE_WRAP, WS_TAB_ACTIVE, WS_TABS_LIST,
  WS_TD, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import {
  ACTION_KEYS, PERMISSIONS, PERMISSION_GROUPS, PERMISSION_LABEL, ROLE_ONLY_CONTROLS, ROLE_PRESETS, SCREEN_KEYS,
  applyKeyChange, isScreenKey, keyDiff, opensEveryScreen, permissionsInGroup, suggestPreset,
} from '@/lib/permissionCatalog';
import { setStaffLevel, STAFF_LEVEL_LABEL, type StaffLevel } from '@/lib/staffLevels';
import ClientAccessTab from '@/components/userControl/ClientAccessTab';
import SignInSecurityTab from '@/components/userControl/SignInSecurityTab';
import RolesDutiesTab from '@/components/userControl/RolesDutiesTab';
import { useDevice } from '@/lib/device';
import UserControlPhone from '@/pages/phone/admin/UserControlPhone';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { changedColumns, changedElsewhereMsg, guardedUpdate, mergeSet, useLiveForm, useReadChange } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';

/**
 * User Control — roles plus extra permissions.
 *
 * An employee holds ONE role (staff_positions, its keys in
 * staff_position_permissions) and may be given EXTRA permissions on top of it
 * (staff_user_extra_permissions, active while revoked_at is null, set only
 * through staff_set_user_extras). The
 * database derives each user's user_permissions = role keys ∪ extras
 * (migrations 20261014120000, 20261025100000) and refuses direct grants, so
 * every existing check keeps reading the same table.
 */

interface Position {
  id: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
  /** Carried over from per-person permissions on 12 Oct; retired 25 Oct. */
  is_legacy: boolean;
}

interface Staff {
  user_id: string;
  first_name: string;
  email: string | null;
  role: 'gst_manager' | 'employee';
  position_id: string | null;
}

interface LogRow {
  id: number;
  at: string;
  action: string;
  position_name: string | null;
  user_id: string | null;
  permission_key: string | null;
  actor_id: string | null;
}

export type UserControlTab = 'people' | 'positions' | 'duties' | 'clients' | 'security' | 'catalog' | 'log';
type Tab = UserControlTab;

/** User Control's sub-tabs in order (Sign-in security shows only to holders of view_signin_security). */
export const USER_CONTROL_TABS: { key: UserControlTab; label: string }[] = [
  { key: 'people', label: 'People' },
  { key: 'positions', label: 'Roles' },
  { key: 'duties', label: 'Roles & Responsibilities' },
  { key: 'clients', label: 'Client access' },
  { key: 'security', label: 'Sign-in security' },
  { key: 'catalog', label: 'Permission list' },
  { key: 'log', label: 'Change log' },
];
const TAB_ICON: Record<UserControlTab, React.ReactNode> = {
  people: <Users className="h-4 w-4" />,
  positions: <BriefcaseBusiness className="h-4 w-4" />,
  duties: <Sparkles className="h-4 w-4" />,
  clients: <Building2 className="h-4 w-4" />,
  security: <LockKeyhole className="h-4 w-4" />,
  catalog: <ListChecks className="h-4 w-4" />,
  log: <History className="h-4 w-4" />,
};

const ROLE_LABEL: Record<Staff['role'], string> = { gst_manager: 'GST Manager', employee: 'Employee' };
const NONE = '__none__';
/** A role as the editor holds it. */
const roleForm = (p: Position, keys: ReadonlySet<string> | undefined) => ({ name: p.name, description: p.description || '', keys: new Set(keys || []) });
const KNOWN = new Set(PERMISSIONS.map((p) => p.key));

const LOG_LABEL: Record<string, string> = {
  grant: 'Added to role',
  revoke: 'Removed from role',
  assign: 'Role given',
  unassign: 'Role taken away',
  'grant extra': 'Extra given',
  'revoke extra': 'Extra taken away',
  create: 'Role created',
  rename: 'Role renamed',
  retire: 'Role retired',
  reactivate: 'Role reactivated',
  delete: 'Role deleted',
};

/** The change log's badge tone per change: added / given green, taken off red, moved / renamed blue. */
const LOG_TONE: Record<string, 'success' | 'destructive' | 'info' | 'warning' | 'outline'> = {
  grant: 'success',
  'grant extra': 'success',
  assign: 'info',
  create: 'success',
  reactivate: 'success',
  revoke: 'destructive',
  'revoke extra': 'destructive',
  unassign: 'warning',
  retire: 'warning',
  delete: 'destructive',
  rename: 'info',
};
const LOG_PAGE = 25;

/** "Opens 9 of 14 screens · 12 actions", or every screen for a set that names none. */
const accessSummary = (keys: Set<string>): string => {
  const screens = [...keys].filter((k) => isScreenKey(k) && KNOWN.has(k)).length;
  const actions = [...keys].filter((k) => !isScreenKey(k) && KNOWN.has(k)).length;
  const s = opensEveryScreen(keys) ? 'Every screen' : `${screens} of ${SCREEN_KEYS.length} screens`;
  return `${s} · ${actions} of ${ACTION_KEYS.length} actions`;
};

/** Tell the user what a tick also did (an action brings its screen; a screen takes its actions). */
const announceLinks = (alsoOn: string[], alsoOff: string[]) => {
  if (alsoOn.length) toast.info(`Also ticked: ${alsoOn.map((k) => PERMISSION_LABEL[k]).join(', ')}`, { description: 'An action needs its screen.' });
  if (alsoOff.length) toast.info(`Also taken off: ${alsoOff.map((k) => PERMISSION_LABEL[k]).join(', ')}`, { description: 'These are done on the screen you took off.' });
};

/** A key the app no longer checks (e.g. manage_clients) shows as itself. */
const labelOf = (k: string) => PERMISSION_LABEL[k] || `${k} (no longer used)`;

interface UserControlPageProps {
  /** Rendered inside the Settings "User Control" tab: smaller heading, no page chrome. */
  embedded?: boolean;
  /**
   * The open sub-tab, when the host (Settings' section list) shows the
   * sub-tabs itself: then this page draws neither its header nor its tab strip.
   * Left out (standalone /user-control), the page keeps its own tabs.
   */
  tab?: UserControlTab;
  onTabChange?: (tab: UserControlTab) => void;
}

const UserControlPage: React.FC<UserControlPageProps> = ({ embedded = false, tab: hostTab, onTabChange }) => {
  const { user, can, canManagePositions, canChangeStaffLevel } = useAuth();
  const confirm = useConfirm();
  const { isPhoneLayout } = useDevice();
  const [params, setParams] = useSearchParams();
  // A level change waiting for the Firm Admin's password (staff_set_level).
  const [levelAsk, setLevelAsk] = useState<{ person: Staff; level: StaffLevel } | null>(null);

  // ?tab=security opens Sign-in security (the Dashboard's alerts link there).
  const [ownTab, setOwnTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    return t === 'security' || t === 'clients' || t === 'positions' || t === 'duties' ? t : 'people';
  });
  const hosted = hostTab !== undefined;
  const tab: Tab = hostTab ?? ownTab;
  const setTab = (t: Tab) => { if (onTabChange) onTabChange(t); if (!hosted) setOwnTab(t); };
  // People table: search, Level / Role filters and the tile in force.
  const [peopleQ, setPeopleQ] = useState('');
  const [levelFilter, setLevelFilter] = useState<'all' | Staff['role']>('all');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [tile, setTile] = useState<string | null>(null);
  // Permission list filters.
  const [permQ, setPermQ] = useState('');
  const [permKind, setPermKind] = useState<'all' | 'screen' | 'action'>('all');
  const [permArea, setPermArea] = useState('all');
  // Change log filters and page.
  const [logQ, setLogQ] = useState('');
  const [logAction, setLogAction] = useState('all');
  const [logBy, setLogBy] = useState('all');
  const [logPage, setLogPage] = useState(0);
  const [positions, setPositions] = useState<Position[]>([]);
  const [grants, setGrants] = useState<Record<string, Set<string>>>({});
  const [extras, setExtras] = useState<Record<string, Set<string>>>({});
  // False until 20261025100000 is applied: extras cannot be read or set.
  const [extrasReady, setExtrasReady] = useState(true);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<{ name: string; description: string; keys: Set<string> } | null>(null);
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState('');
  // What a new role starts with: '' = the preset its name suggests (else blank),
  // 'blank', 'preset:<id>' or 'role:<id>' (a copy of another role).
  const [startFrom, setStartFrom] = useState('');

  // The person whose extra permissions are open in the dialog.
  const [extraFor, setExtraFor] = useState<Staff | null>(null);
  const [extraDraft, setExtraDraft] = useState<Set<string>>(new Set());
  const [extraSaving, setExtraSaving] = useState(false);

  // The role editor on a live screen: another person's save is merged into it,
  // never over what is typed (src/lib/liveForm.ts). Ticks merge one by one.
  const roleLive = useLiveForm(draft, setDraft);
  const { arrived: roleArrived, loaded: roleLoaded } = roleLive;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const extraForRef = useRef(extraFor);
  extraForRef.current = extraFor;
  /** The open person's extras as last read: what the dialog's ticks are compared with. */
  const extraBase = useRef<Set<string>>(new Set());
  const loadSeq = useRef(0);

  // `quiet`: another person's change. No spinner, and a failed read is thrown so it is tried again.
  // True when it brought anything new (a profile can change in ways this page does not show).
  const isNew = useReadChange();
  const load = useCallback(async (quiet = false, who: string | null = null): Promise<boolean> => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    try {
      const [pos, perms, roles, profiles, logRows, extra] = await Promise.all([
        supabase.from('staff_positions').select('id, name, description, sort_order, is_active, is_legacy').order('sort_order').order('name'),
        supabase.from('staff_position_permissions').select('position_id, permission_key'),
        supabase.from('user_roles').select('user_id, role').in('role', ['gst_manager', 'employee']),
        supabase.from('profiles').select('user_id, first_name, email, position_id'),
        supabase.from('staff_position_log').select('*').order('at', { ascending: false }).limit(200),
        supabase.from('staff_user_extra_permissions').select('user_id, permission_key').is('revoked_at', null),
      ]);
      for (const r of [pos, perms, roles, profiles]) if (r.error) throw r.error;
      if (quiet && extra.error) throw extra.error;
      if (seq !== loadSeq.current) return false;
      const moved = isNew([pos.data, perms.data, roles.data, profiles.data, logRows.data, extra.data]);
      if (quiet && !moved) return false;

      setPositions((pos.data || []) as Position[]);
      const g: Record<string, Set<string>> = {};
      (perms.data || []).forEach((p) => {
        (g[p.position_id] ||= new Set()).add(p.permission_key);
      });
      setGrants(g);
      const open = ((pos.data || []) as Position[]).find((p) => p.id === selectedIdRef.current);
      if (open) roleArrived(roleForm(open, g[open.id]), who);

      setExtrasReady(!extra.error);
      const x: Record<string, Set<string>> = {};
      (extra.data || []).forEach((p) => {
        (x[p.user_id] ||= new Set()).add(p.permission_key);
      });
      setExtras(x);
      if (extraForRef.current && !extra.error) {
        const fresh = x[extraForRef.current.user_id] || new Set<string>();
        const from = extraBase.current;
        extraBase.current = fresh;
        setExtraDraft((mine) => mergeSet(from, mine, fresh));
      }

      const roleOf = new Map<string, Staff['role']>();
      (roles.data || []).forEach((r) => { if (!roleOf.has(r.user_id)) roleOf.set(r.user_id, r.role as Staff['role']); });
      const seen = new Set<string>();
      const list: Staff[] = [];
      (profiles.data || []).forEach((p) => {
        const role = roleOf.get(p.user_id);
        if (!role || !p.first_name || seen.has(p.user_id)) return;
        seen.add(p.user_id);
        list.push({ user_id: p.user_id, first_name: p.first_name, email: p.email, role, position_id: p.position_id });
      });
      list.sort((a, b) => a.first_name.localeCompare(b.first_name));
      setStaff(list);
      setLog((logRows.data || []) as LogRow[]);
      return moved;
    } catch (e) {
      if (quiet) throw e;
      toast.error('Could not load roles: ' + (e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [roleArrived, isNew]);

  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['staff_positions', 'staff_position_permissions', 'staff_user_extra_permissions', 'user_roles', 'profiles'], { minGapMs: 3000 }, async (e) => {
    if (await load(true, whoChanged(e.changes))) noteLiveUpdate(e, 'Roles and people');
  });
  // Phone: the role open is the one ?role= names (the phone's back closes it).
  const roleParam = isPhoneLayout ? params.get('role') : null;
  useEffect(() => { if (isPhoneLayout) setSelectedId(roleParam ?? ''); }, [isPhoneLayout, roleParam]);

  const selected = positions.find((p) => p.id === selectedId) || null;

  // Open the selected role in the editor: only when another role is chosen. A
  // reload of the same role is merged by load(), so ticks not saved yet stay.
  const openRoleId = selected?.id ?? null;
  const openRole = useRef<() => void>(() => undefined);
  openRole.current = () => {
    const f = selected ? roleForm(selected, grants[selected.id]) : null;
    roleLoaded(f);
    setDraft(f);
  };
  useEffect(() => { openRole.current(); }, [openRoleId]);

  const holders = useCallback(
    (positionId: string) => staff.filter((s) => s.position_id === positionId),
    [staff],
  );
  const nameOf = useMemo(() => new Map(staff.map((s) => [s.user_id, s.first_name])), [staff]);
  const positionById = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions]);

  /** The keys a person's role gives them (none while the role is retired). */
  const roleKeys = useCallback((s: Staff): Set<string> => {
    const pos = s.position_id ? positionById.get(s.position_id) : undefined;
    return pos && pos.is_active ? grants[pos.id] || new Set() : new Set();
  }, [positionById, grants]);

  const dirty = !!(draft && selected && (
    draft.name.trim() !== selected.name
    || (draft.description.trim() || null) !== (selected.description || null)
    || draft.keys.size !== (grants[selected.id]?.size || 0)
    || [...draft.keys].some((k) => !grants[selected.id]?.has(k))
  ));

  /** The keys a new role starts with, and where they came from. */
  const resolveStart = (from: string, name: string): { keys: string[]; label: string } => {
    if (from === 'blank') return { keys: [], label: 'blank' };
    if (from.startsWith('role:')) {
      const r = positionById.get(from.slice(5));
      return { keys: [...(grants[from.slice(5)] || [])], label: r ? `a copy of ${r.name}` : 'a copy' };
    }
    const preset = from.startsWith('preset:')
      ? ROLE_PRESETS.find((p) => p.id === from.slice(7))
      : suggestPreset(name);
    return preset ? { keys: [...preset.keys], label: preset.name } : { keys: [], label: 'blank' };
  };

  /** Put a ready-made role's (or another role's) ticks into the editor, after showing what changes. */
  const applyTemplate = async (keys: string[], label: string) => {
    if (!draft) return;
    const d = keyDiff(draft.keys, keys);
    if (!d.add.length && !d.remove.length) { toast.info(`Already the same as ${label}`); return; }
    if (draft.keys.size > 0) {
      const ok = await confirm({
        title: `Use ${label}?`,
        description: `This replaces the ticks in the editor: ${d.add.length} added, ${d.remove.length} taken off. Nothing is saved until you press Save.`,
        confirmText: 'Use it',
      });
      if (!ok) return;
    }
    setDraft({ ...draft, keys: new Set(keys) });
  };

  const createPosition = async () => {
    const name = newName.trim();
    if (!name) { toast.error('Give the role a name'); return; }
    const start = resolveStart(startFrom, name);
    const { data, error } = await supabase.from('staff_positions')
      .insert({ name, created_by: user?.id ?? null, sort_order: 100 })
      .select('id').single();
    if (error) { toast.error(error.code === '23505' ? 'A role with that name already exists' : error.message); return; }
    if (start.keys.length) {
      const { error: kErr } = await supabase.from('staff_position_permissions')
        .insert(start.keys.map((k) => ({ position_id: data.id, permission_key: k, granted_by: user?.id ?? null })));
      if (kErr) toast.error('Role created, but its starting permissions were not saved: ' + kErr.message);
    }
    setNewName('');
    setStartFrom('');
    await load();
    setSelectedId(data.id);
    toast.success(start.keys.length
      ? `Role "${name}" created from ${start.label}: adjust anything and save`
      : `Role "${name}" created: start from a ready-made role or tick its permissions, then save`);
  };

  const savePosition = async () => {
    if (!selected || !draft) return;
    const name = draft.name.trim();
    if (!name) { toast.error('Give the role a name'); return; }
    if (roleLive.clash) { toast.error('Someone else changed this role. Choose at the top of the editor first.'); return; }
    setSaving(true);
    try {
      const patch = changedColumns({ name: selected.name, description: selected.description || null }, { name, description: draft.description.trim() || null });
      if (Object.keys(patch).length) {
        const ok = await guardedUpdate('staff_positions', { id: selected.id }, patch, { ...selected }, { updated_at: new Date().toISOString() });
        if (!ok) { toast.error(changedElsewhereMsg('this role')); await load(true); return; }
      }
      const before = grants[selected.id] || new Set<string>();
      const add = [...draft.keys].filter((k) => !before.has(k));
      const remove = [...before].filter((k) => !draft.keys.has(k));
      if (remove.length) {
        const { error } = await supabase.from('staff_position_permissions')
          .delete().eq('position_id', selected.id).in('permission_key', remove);
        if (error) throw error;
      }
      if (add.length) {
        // A tick someone else gave a moment ago is already there: kept, not an error.
        const { error } = await supabase.from('staff_position_permissions')
          .upsert(add.map((k) => ({ position_id: selected.id, permission_key: k, granted_by: user?.id ?? null })),
            { onConflict: 'position_id,permission_key', ignoreDuplicates: true });
        if (error) throw error;
      }
      const saved = { name, description: draft.description.trim(), keys: new Set(draft.keys) };
      roleLoaded(saved);
      setDraft(saved);
      const n = holders(selected.id).length;
      toast.success(`Saved: applies to ${n} ${n === 1 ? 'person' : 'people'} in this role`);
      await load();
    } catch (e) {
      toast.error('Could not save: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async () => {
    if (!selected) return;
    const n = holders(selected.id).length;
    if (selected.is_active) {
      const ok = await confirm({
        title: `Retire "${selected.name}"?`,
        description: n
          ? `${n} ${n === 1 ? 'person holds' : 'people hold'} this role. They keep it, and their extra permissions, but lose the role's permissions until it is reactivated or they are moved.`
          : 'It is hidden from the role list for new assignments and can be reactivated later.',
        confirmText: 'Retire',
      });
      if (!ok) return;
    }
    try {
      const ok = await guardedUpdate('staff_positions', { id: selected.id }, { is_active: !selected.is_active }, { is_active: selected.is_active }, { updated_at: new Date().toISOString() });
      if (!ok) toast.error(changedElsewhereMsg('this role'));
    } catch (e) { toast.error((e as { message?: string }).message || String(e)); return; }
    await load();
  };

  const deletePosition = async () => {
    if (!selected) return;
    const n = holders(selected.id).length;
    const ok = await confirm({
      title: `Delete "${selected.name}"?`,
      description: n
        ? `${n} ${n === 1 ? 'person' : 'people'} will be left with no role and lose every permission it gave them (their extra permissions stay).`
        : 'This cannot be undone.',
      confirmText: 'Delete role',
    });
    if (!ok) return;
    const { error } = await supabase.from('staff_positions').delete().eq('id', selected.id);
    if (error) { toast.error(error.message); return; }
    setSelectedId('');
    await load();
  };

  const assign = async (s: Staff, positionId: string | null) => {
    const { error } = await supabase.rpc('staff_assign_position', {
      p_user_id: s.user_id, p_position_id: positionId, p_actor_id: user?.id ?? null,
    } as never);
    if (error) { toast.error(error.message); return; }
    toast.success(positionId
      ? `${s.first_name} is now ${positionById.get(positionId)?.name ?? 'in that role'}`
      : `${s.first_name} has no role: only their extra permissions`);
    await load();
  };

  const openExtras = (s: Staff) => {
    setExtraFor(s);
    extraBase.current = extras[s.user_id] || new Set();
    setExtraDraft(new Set(extras[s.user_id] || []));
  };

  const saveExtras = async () => {
    if (!extraFor || !user) return;
    setExtraSaving(true);
    try {
      // The function takes the whole list, so what someone else gave or took meanwhile is read first and kept.
      const now = await supabase.from('staff_user_extra_permissions').select('permission_key').eq('user_id', extraFor.user_id).is('revoked_at', null);
      if (now.error) throw now.error;
      const keys = mergeSet(extraBase.current, extraDraft, new Set((now.data || []).map((r) => r.permission_key)));
      const { error } = await supabase.rpc('staff_set_user_extras', {
        p_actor_id: user.id, p_user_id: extraFor.user_id, p_keys: [...keys],
      });
      if (error) throw error;
      toast.success(`${extraFor.first_name}'s extra permissions saved`);
      setExtraFor(null);
      await load();
    } catch (e) {
      toast.error('Could not save: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExtraSaving(false);
    }
  };

  const changeLevel = async (password: string): Promise<boolean> => {
    if (!levelAsk || !user) return false;
    const { person, level } = levelAsk;
    try {
      await setStaffLevel(user.id, password, person.user_id, level);
      toast.success(level === 'employee' && !person.position_id
        ? `${person.first_name} is now an Employee: choose their role to give them permissions`
        : `${person.first_name} is now ${isGstManagerLevel(level) ? 'a GST Manager' : 'an Employee'}`);
      void load();
      return true;
    } catch (e) {
      toast.error('Not done: ' + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  };

  // Kept after every hook so hook order stays stable.
  if (!canManagePositions()) return <Navigate to="/dashboard" replace />;

  // Sign-in security: GST Manager / Firm Admin (the database checks it again).
  const canSeeSecurity = can('view_signin_security');
  const employees = staff.filter((s) => s.role === 'employee');
  const unassigned = employees.filter((s) => !s.position_id).length;
  const withExtras = employees.filter((s) => (extras[s.user_id]?.size || 0) > 0).length;
  const activePositions = positions.filter((p) => p.is_active && !p.is_legacy);
  const shownPositions = positions.filter((p) => !p.is_legacy || holders(p.id).length > 0);

  // The extra-permissions dialog's figures.
  const dlgRole = extraFor ? roleKeys(extraFor) : new Set<string>();
  const dlgRoleName = extraFor?.position_id ? positionById.get(extraFor.position_id)?.name : undefined;
  const dlgUnknown = [...extraDraft].filter((k) => !KNOWN.has(k));
  const dlgTotal = new Set([...dlgRole, ...extraDraft]).size;

  const dialogs = (
    <>
        <Dialog open={!!extraFor} onOpenChange={(open) => { if (!open) setExtraFor(null); }}>
          <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{extraFor?.first_name}: extra permissions</DialogTitle>
              <DialogDescription>
                {dlgRoleName
                  ? <>Ticked and greyed out comes with the role <b>{dlgRoleName}</b>. Tick anything else {extraFor?.first_name} needs.</>
                  : <>{extraFor?.first_name} has no role. Tick what they need, or give them a role on the People tab.</>}
              </DialogDescription>
            </DialogHeader>
            <PermissionPicker
              isOn={(k) => dlgRole.has(k) || extraDraft.has(k)}
              isLocked={(k) => dlgRole.has(k)}
              isExtra={(k) => !dlgRole.has(k) && extraDraft.has(k)}
              onChange={(keys, on) => {
                // Linked against everything the person holds; only what the role does not give is an extra.
                // A person whose role names no screen opens every screen, so an extra never limits them to one.
                const all = new Set([...dlgRole, ...extraDraft]);
                const r = applyKeyChange(all, keys.filter((k) => !dlgRole.has(k)), on, !opensEveryScreen(dlgRole) || [...extraDraft].some(isScreenKey));
                setExtraDraft(new Set([...r.next].filter((k) => !dlgRole.has(k))));
                announceLinks(r.alsoOn, r.alsoOff.filter((k) => !dlgRole.has(k)));
              }}
            />
            {opensEveryScreen(dlgRole) && [...extraDraft].some(isScreenKey) && (
              <Note tone="warn">
                {dlgRoleName ? `The role ${dlgRoleName} names no screen` : `${extraFor?.first_name} has no role`}, so the screens ticked
                here are the only ones {extraFor?.first_name} will open. Untick them to let {extraFor?.first_name} open every screen.
              </Note>
            )}
            {dlgUnknown.length > 0 && (
              <Note tone="warn">
                Also held, but no longer checked anywhere in the app: {dlgUnknown.join(', ')}.{' '}
                <button
                  type="button" className="text-primary hover:underline"
                  onClick={() => setExtraDraft(new Set([...extraDraft].filter((k) => KNOWN.has(k))))}
                >
                  Remove
                </button>
              </Note>
            )}
            <DialogFooter className="items-center gap-2 sm:justify-between">
              <span className="text-xs text-muted-foreground">
                {dlgTotal} permission{dlgTotal === 1 ? '' : 's'} in all
                {' '}({dlgRole.size} from the role, {[...extraDraft].filter((k) => !dlgRole.has(k)).length} extra)
              </span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setExtraFor(null)}>Cancel</Button>
                <Button size="sm" className={WS_BTN} onClick={() => void saveExtras()} disabled={extraSaving}>
                  {extraSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <SuperadminPasswordDialog
          open={!!levelAsk}
          title={levelAsk ? `Make ${levelAsk.person.first_name} ${isGstManagerLevel(levelAsk.level) ? 'a GST Manager' : 'an Employee'}` : ''}
          confirmText="Change level"
          onOpenChange={(open) => { if (!open) setLevelAsk(null); }}
          onConfirm={changeLevel}
        />
    </>
  );

  const roleNotice = (
    <ChangedElsewhere
      clash={roleLive.clash} what="This role" onLatest={roleLive.takeLatest} onKeep={roleLive.keepMine}
      fieldName={(k) => (k === 'name' ? 'name' : k === 'description' ? 'what the job is' : null)}
    />
  );

  if (isPhoneLayout) {
    const nameFor = (id: string | null) => (id ? nameOf.get(id) || (id === user?.id ? 'You' : 'Firm Admin') : '—');
    const setParam = (k: string, v: string | null) => {
      const next = new URLSearchParams(params);
      if (v) next.set(k, v); else next.delete(k);
      setParams(next, { replace: !v });
      if (!v && k === 'role') setSelectedId('');
    };
    return (
      <>
        <UserControlPhone
          loading={loading}
          tab={(tab === 'people' || tab === 'positions' || tab === 'clients' || (tab === 'security' && canSeeSecurity)) ? tab : 'people'}
          onTab={(t) => setTab(t)}
          canSeeSecurity={canSeeSecurity}
          staff={staff} positions={positions} grants={grants} extras={extras} extrasReady={extrasReady}
          holders={holders} canChangeLevel={canChangeStaffLevel()} can={(d) => can(d)}
          personId={params.get('person')} onPerson={(id) => setParam('person', id)}
          roleId={params.get('role')} onRole={(id) => { if (id) setSelectedId(id); setParam('role', id); }}
          onAssign={(s, pos) => void assign(s, pos)}
          onAskLevel={(s, level) => setLevelAsk({ person: s, level })}
          onExtras={openExtras}
          draftKeys={draft && selected && selected.id === params.get('role') ? draft.keys : null}
          onDraftKeys={(keys) => { if (draft) setDraft({ ...draft, keys }); }}
          saving={saving}
          onSaveRole={() => void savePosition()}
          onDiscardRole={() => { if (selected) openRole.current(); }}
          roleNotice={roleNotice}
          onRetireRole={() => void toggleActive()}
          onDeleteRole={() => void deletePosition()}
          newName={newName} onNewName={setNewName} startFrom={startFrom} onStartFrom={setStartFrom}
          onCreateRole={() => void createPosition()}
          clientsTab={<ClientAccessTab people={employees} actorId={user?.id || ''} nameOf={nameFor} />}
          securityTab={canSeeSecurity ? <SignInSecurityTab /> : null}
        />
        {dialogs}
      </>
    );
  }

  // People table rows after the tile, Level / Role filters and search.
  const pq = peopleQ.trim().toLowerCase();
  const shownStaff = staff.filter((s) => {
    if (tile === 'employees' && s.role !== 'employee') return false;
    if (tile === 'extras' && !(s.role === 'employee' && (extras[s.user_id]?.size || 0) > 0)) return false;
    if (tile === 'norole' && !(s.role === 'employee' && !s.position_id)) return false;
    if (tile === 'managers' && s.role === 'employee') return false;
    if (levelFilter !== 'all' && s.role !== levelFilter) return false;
    if (roleFilter !== 'all' && !(s.role === 'employee' && (roleFilter === NONE ? !s.position_id : s.position_id === roleFilter))) return false;
    return !pq || s.first_name.toLowerCase().includes(pq) || (s.email || '').toLowerCase().includes(pq);
  });
  const retiredCount = positions.filter((p) => !p.is_active && !p.is_legacy).length;
  const tiles: KpiItem[] = [
    { key: 'employees', label: 'Employees', value: employees.length, hint: 'All employees' },
    { key: 'roles', label: 'Roles', value: activePositions.length, hint: retiredCount ? `${retiredCount} retired` : 'Usual sets of rights' },
    { key: 'extras', label: 'With extra permissions', value: withExtras, hint: 'on top of their role' },
    { key: 'norole', label: 'Without a role', value: unassigned, tone: unassigned ? 'warn' : 'ok', hint: unassigned ? 'only their extras' : 'everyone has one' },
    { key: 'managers', label: 'GST Managers', value: staff.length - employees.length, hint: 'every permission, by level' },
  ];

  return (
    <div className={embedded ? 'space-y-3' : WS_PAGE}>
      {!hosted && (
        <PageHeader
          compact
          embedded={embedded}
          title="User Control"
          subtitle="Roles, extra permissions and allotted clients for each employee"
          icon={<Shield />}
        />
      )}

      {!hosted && (
        <div className={WS_TABS_LIST} role="tablist">
          {USER_CONTROL_TABS.filter((t) => t.key !== 'security' || canSeeSecurity).map(({ key: k, label }) => (
            <button
              key={k} type="button" role="tab" aria-selected={tab === k}
              className={cn(WS_TAB, tab === k && WS_TAB_ACTIVE)}
              onClick={() => setTab(k)}
            >
              {TAB_ICON[k]}{label}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : tab === 'people' ? (
        <>
          {/* The tiles filter the table; Roles opens the Roles tab. */}
          <KpiStrip
            items={tiles}
            activeKey={tile}
            onSelect={(k) => { if (k === 'roles') { setTab('positions'); return; } setTile(k); }}
          />
          <TableCard
            title="People"
            count={shownStaff.length === staff.length ? staff.length : `${shownStaff.length} of ${staff.length}`}
            description={`Pick a role for each employee; use "Give extra" for anything one person needs beyond their role. ${canChangeStaffLevel() ? 'Level changes (row menu) ask for your password.' : 'Only the Firm Admin changes a level.'}`}
            search={{ value: peopleQ, onChange: setPeopleQ, placeholder: 'Search name or e-mail', width: 220 }}
            filters={(
              <>
                <Select value={levelFilter} onValueChange={(v) => setLevelFilter(v as typeof levelFilter)}>
                  <SelectTrigger className="h-9 w-[150px] text-sm" aria-label="Filter by level"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Level: All</SelectItem>
                    <SelectItem value="employee">{STAFF_LEVEL_LABEL.employee}</SelectItem>
                    <SelectItem value="gst_manager">{STAFF_LEVEL_LABEL.gst_manager}</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={roleFilter} onValueChange={setRoleFilter}>
                  <SelectTrigger className="h-9 w-[170px] text-sm" aria-label="Filter by role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Role: All</SelectItem>
                    <SelectItem value={NONE}>No role</SelectItem>
                    {shownPositions.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </>
            )}
            banner={!extrasReady ? (
              <Note tone="warn">Extra permissions are not switched on in the database yet. Roles work as before.</Note>
            ) : undefined}
            bodyClassName="px-0 pb-0"
          >
          <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
            <table className={cn(WS_TABLE, 'min-w-[860px]')} aria-label="Staff access">
              <thead>
                <tr>
                  <th className={cn(WS_TH, 'sticky left-0 z-20')}>Name and level</th>
                  <th className={WS_TH}>Role</th>
                  <th className={WS_TH}>Extra permissions</th>
                  <th className={WS_TH}>Can do</th>
                  <th className={cn(WS_TH, 'w-12 border-r-0 text-center')}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {shownStaff.length === 0 && (
                  <tr><td colSpan={5} className={cn(WS_TD, 'border-r-0 py-6 text-center text-muted-foreground')}>No one matches.</td></tr>
                )}
                {shownStaff.map((s) => {
                  const pos = s.position_id ? positionById.get(s.position_id) : undefined;
                  const mine = [...(extras[s.user_id] || [])];
                  const total = new Set([...roleKeys(s), ...mine]).size;
                  const other: StaffLevel = isGstManagerLevel(s.role) ? 'employee' : 'gst_manager';
                  return (
                    <tr key={s.user_id} className={WS_TR}>
                      <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card')}>
                        <span className="block font-medium">{s.first_name}</span>
                        <span className="block text-xs text-muted-foreground" title={canChangeStaffLevel() ? undefined : 'Only the Firm Admin changes a level'}>
                          {ROLE_LABEL[s.role]}{s.email ? ` · ${s.email}` : ''}
                        </span>
                      </td>
                      {isGstManagerLevel(s.role) ? (
                        <>
                          <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>Not needed · every permission</td>
                          <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>Not needed</td>
                          <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>Everything</td>
                        </>
                      ) : (
                        <>
                          <td className={cn(WS_TD, 'min-w-[210px]')}>
                            <Select
                              value={s.position_id || NONE}
                              onValueChange={(v) => void assign(s, v === NONE ? null : v)}
                            >
                              <SelectTrigger className={cn(WS_CONTROL, !s.position_id && 'border-warning/60 text-warning')} aria-label={`Role of ${s.first_name}`}><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value={NONE}>No role</SelectItem>
                                {positions.filter((p) => (p.is_active && !p.is_legacy) || p.id === s.position_id).map((p) => (
                                  <SelectItem key={p.id} value={p.id} disabled={p.is_legacy}>
                                    {p.name}{p.is_legacy ? ' (old, choose a role)' : p.is_active ? '' : ' (retired)'}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {pos && !pos.is_active && !pos.is_legacy && (
                              <span className="mt-1 block text-xs text-warning">Role retired: its permissions are off</span>
                            )}
                          </td>
                          <td className={cn(WS_TD, 'min-w-[220px]')}>
                            <div className="flex flex-wrap items-center gap-1">
                              {mine.slice(0, 1).map((k) => (
                                <Badge key={k} variant="outline" className="text-[11px] font-normal">{labelOf(k)}</Badge>
                              ))}
                              {mine.length > 1 && (
                                <span title={mine.slice(1).map(labelOf).join(', ')}>
                                  <Badge variant="secondary" className="text-[11px] font-normal">+{mine.length - 1}</Badge>
                                </span>
                              )}
                              <Button
                                variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-primary"
                                disabled={!extrasReady}
                                onClick={() => openExtras(s)}
                              >
                                <PlusCircle className="h-3.5 w-3.5" /> {mine.length ? 'Change' : 'Give extra'}
                              </Button>
                            </div>
                          </td>
                          <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                            {total === 0
                              ? <span className="text-warning">Nothing: choose a role</span>
                              : <span className="tabular-nums">{accessSummary(new Set([...roleKeys(s), ...mine]))}</span>}
                          </td>
                        </>
                      )}
                      <td className={cn(WS_TD, 'border-r-0 py-0.5 text-center')}>
                        <RowMenu
                          label={`More actions for ${s.first_name}`}
                          heading={s.first_name}
                          items={[
                            {
                              key: 'level',
                              label: `Make ${isGstManagerLevel(other) ? 'a GST Manager' : 'an Employee'}`,
                              icon: <UserCog />,
                              hidden: !canChangeStaffLevel(),
                              onSelect: () => setLevelAsk({ person: s, level: other }),
                            },
                            {
                              key: 'extras',
                              label: mine.length ? 'Change extra permissions' : 'Give extra permissions',
                              icon: <PlusCircle />,
                              hidden: isGstManagerLevel(s.role),
                              disabled: !extrasReady,
                              reason: 'Extra permissions are not switched on in the database yet',
                              onSelect: () => openExtras(s),
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </TableCard>
        </>
      ) : tab === 'positions' ? (
        <div className="grid gap-3 lg:grid-cols-3">
          <SectionCard
            className="lg:col-span-1"
            title="Roles"
            description="A role is the usual set of permissions for a job. A change applies to everyone in it."
          >
            <div className="space-y-2 rounded-md border bg-muted/20 p-2">
              <div className="flex gap-2">
                <Input
                  className={WS_CONTROL} placeholder="New role, e.g. Article Assistant"
                  value={newName} onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void createPosition(); }}
                />
                <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void createPosition()}>
                  <Plus className="h-3.5 w-3.5" /> Add
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Label className="shrink-0 text-xs text-muted-foreground">Start from</Label>
                <Select value={startFrom || 'auto'} onValueChange={(v) => setStartFrom(v === 'auto' ? '' : v)}>
                  <SelectTrigger className={WS_CONTROL} aria-label="What the new role starts with"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">
                      {suggestPreset(newName) ? `Suggested: ${suggestPreset(newName)?.name}` : 'Suggested from the name'}
                    </SelectItem>
                    <SelectItem value="blank">Blank (tick everything yourself)</SelectItem>
                    {ROLE_PRESETS.map((p) => (
                      <SelectItem key={p.id} value={`preset:${p.id}`}>Ready-made: {p.name}</SelectItem>
                    ))}
                    {activePositions.map((p) => (
                      <SelectItem key={p.id} value={`role:${p.id}`}>Copy of {p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="divide-y rounded-md border">
              {shownPositions.length === 0 && (
                <p className="p-3 text-sm text-muted-foreground">No roles yet. Add one above.</p>
              )}
              {shownPositions.map((p) => {
                const n = holders(p.id).length;
                const k = grants[p.id]?.size || 0;
                return (
                  <button
                    key={p.id} type="button"
                    onClick={() => setSelectedId(p.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-muted/40',
                      selectedId === p.id && 'bg-primary/[0.08]',
                      !p.is_active && 'text-muted-foreground',
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {k ? accessSummary(grants[p.id] || new Set()) : 'Nothing ticked'} · {n} {n === 1 ? 'person' : 'people'}
                      </span>
                    </span>
                    {p.is_legacy
                      ? <Badge variant="warning" className="text-[10px]">Old</Badge>
                      : !p.is_active && <Badge variant="outline" className="text-[10px]">Retired</Badge>}
                  </button>
                );
              })}
            </div>
          </SectionCard>

          <SectionCard
            className="lg:col-span-2"
            title={draft ? draft.name || 'Role' : 'Permissions'}
            description={selected
              ? `${holders(selected.id).map((s) => s.first_name).join(', ') || 'Nobody holds this role yet'} · a change applies to everyone in it`
              : 'Select a role on the left'}
            actions={selected && draft && !selected.is_legacy ? (
              <>
                {dirty && <span className="text-xs font-medium text-warning">Unsaved changes</span>}
                <Button size="sm" className={WS_BTN} onClick={() => void savePosition()} disabled={!dirty || saving}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save role
                </Button>
                <MoreMenu
                  label={`More actions for ${selected.name}`}
                  className="h-8 w-8"
                  items={[
                    {
                      key: 'retire',
                      label: selected.is_active ? 'Retire role' : 'Reactivate role',
                      icon: selected.is_active ? <Archive /> : <RotateCcw />,
                      onSelect: () => void toggleActive(),
                    },
                    { key: 'delete', label: 'Delete role', icon: <Trash2 />, destructive: true, onSelect: () => void deletePosition() },
                  ]}
                />
              </>
            ) : undefined}
          >
            {!selected || !draft ? (
              <div className="flex flex-col items-center justify-center py-10 text-center text-sm text-muted-foreground">
                <BriefcaseBusiness className="mb-3 h-10 w-10 opacity-40" />
                Select or add a role to set what its holders can do.
              </div>
            ) : (
              <div className="space-y-3">
                {roleNotice}
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="pos-name" className="text-xs">Name</Label>
                    <Input id="pos-name" className={WS_CONTROL} value={draft.name} disabled={selected.is_legacy}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pos-desc" className="text-xs">What the job is</Label>
                    <Input id="pos-desc" className={WS_CONTROL} value={draft.description} disabled={selected.is_legacy}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                  </div>
                </div>
                {selected.is_legacy && (
                  <Note tone="warn">
                    Old per-person role, being retired: it keeps working for the people still on it, but cannot be
                    changed or given to anyone. Choose a role for each of them on the People tab.
                  </Note>
                )}
                {!selected.is_active && !selected.is_legacy && (
                  <Note tone="warn">Retired: its holders have none of these permissions until it is reactivated.</Note>
                )}
                {!selected.is_legacy && (
                  <div className="space-y-2 rounded-md border border-primary/20 bg-primary/[0.04] p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                      <span className="text-xs font-semibold">Quick start</span>
                      <span className="text-xs text-muted-foreground">Pick the nearest job, then adjust a few ticks</span>
                      <div className="ml-auto flex items-center gap-1.5">
                        <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                        <Select
                          value=""
                          onValueChange={(id) => {
                            const r = positionById.get(id);
                            if (r) void applyTemplate([...(grants[id] || [])], `the ticks of ${r.name}`);
                          }}
                        >
                          <SelectTrigger className={cn(WS_CONTROL, 'w-[170px]')} aria-label="Copy another role's ticks">
                            <SelectValue placeholder="Copy from a role" />
                          </SelectTrigger>
                          <SelectContent>
                            {activePositions.filter((p) => p.id !== selected.id).map((p) => (
                              <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-4">
                      {ROLE_PRESETS.map((p) => {
                        const same = p.keys.length === draft.keys.size && p.keys.every((k) => draft.keys.has(k));
                        const hinted = suggestPreset(draft.name)?.id === p.id;
                        return (
                          <button
                            key={p.id} type="button"
                            onClick={() => void applyTemplate(p.keys, p.name)}
                            className={cn(
                              'rounded-md border bg-card px-2.5 py-1.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.06]',
                              same && 'border-primary bg-primary/[0.08]',
                            )}
                          >
                            <span className="flex items-center gap-1 text-xs font-semibold">
                              {p.name}
                              {same ? <Badge variant="default" className="text-[9px]">In use</Badge>
                                : hinted && <Badge variant="secondary" className="text-[9px]">Suggested</Badge>}
                            </span>
                            <span className="block text-[11px] leading-snug text-muted-foreground">{p.description}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {!selected.is_legacy && draft.keys.size > 0 && opensEveryScreen(draft.keys) && (
                  <Note tone="warn">
                    No screen is ticked, so holders of this role open every screen, as before screens could be chosen.
                    Tick the screens they need to limit them.
                  </Note>
                )}
                <PermissionPicker
                  isOn={(k) => draft.keys.has(k)}
                  disabled={selected.is_legacy}
                  onChange={(keys, on) => {
                    const r = applyKeyChange(draft.keys, keys, on);
                    setDraft({ ...draft, keys: r.next });
                    announceLinks(r.alsoOn, r.alsoOff);
                  }}
                />
                <Note tone="info">
                  One person needs something more than their role? Do not make a new role for them: open People and
                  use <b>Give extra</b> on their row.
                </Note>
              </div>
            )}
          </SectionCard>
        </div>
      ) : tab === 'duties' ? (
        <RolesDutiesTab
          people={staff}
          positions={activePositions.map((p) => ({ id: p.id, name: p.name }))}
          positionKeys={grants}
          extras={extras}
          actorId={user?.id || ''}
          nameOf={(id) => (id ? nameOf.get(id) || (id === user?.id ? 'You' : 'Firm Admin') : '—')}
          onRolesChanged={() => load(true).catch(() => load()).then(() => undefined)}
          onAssignRole={async (userId, positionId) => {
            const { error } = await supabase.rpc('staff_assign_position', {
              p_user_id: userId, p_position_id: positionId, p_actor_id: user?.id ?? null,
            } as never);
            if (error) { toast.error(error.message); return false; }
            return true;
          }}
        />
      ) : tab === 'clients' ? (
        <ClientAccessTab
          people={employees}
          actorId={user?.id || ''}
          nameOf={(id) => (id ? nameOf.get(id) || (id === user?.id ? 'You' : 'Firm Admin') : '—')}
        />
      ) : tab === 'security' && canSeeSecurity ? (
        <SignInSecurityTab />
      ) : tab === 'catalog' ? (
        <TableCard
          title="Permission list"
          description="Every permission an employee can hold, what it allows, and who has it."
          search={{ value: permQ, onChange: setPermQ, placeholder: 'Find a permission', width: 220 }}
          filters={(
            <>
              <div className={WS_TABS_LIST} role="group" aria-label="Screens or actions">
                {([['all', `All ${PERMISSIONS.length}`], ['screen', `Screens ${SCREEN_KEYS.length}`], ['action', `Actions ${ACTION_KEYS.length}`]] as const).map(([k, label]) => (
                  <button
                    key={k} type="button" aria-pressed={permKind === k}
                    className={cn(WS_TAB, 'h-7 px-2.5 text-xs', permKind === k && WS_TAB_ACTIVE)}
                    onClick={() => setPermKind(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Select value={permArea} onValueChange={setPermArea}>
                <SelectTrigger className="h-9 w-[190px] text-sm" aria-label="Filter by area"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Area: All</SelectItem>
                  {PERMISSION_GROUPS.filter((g) => permissionsInGroup(g.key).length).map((g) => (
                    <SelectItem key={g.key} value={g.key}>{g.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          )}
          footer={<>Never given to an employee, by role or as an extra; GST Managers and the Firm Admin only: {ROLE_ONLY_CONTROLS.join('; ')}.</>}
          bodyClassName="px-0 pb-0"
        >
          <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
            <table className={cn(WS_TABLE, 'min-w-[760px]')} aria-label="Permission list">
              <thead>
                <tr>
                  <th className={WS_TH}>Permission</th>
                  <th className={WS_TH}>What it allows</th>
                  <th className={WS_TH}>In roles</th>
                  <th className={cn(WS_TH, 'border-r-0')}>Given as an extra to</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const nq = permQ.trim().toLowerCase();
                  const rows = PERMISSION_GROUPS.filter((g) => permArea === 'all' || g.key === permArea).map((g) => ({
                    g,
                    items: permissionsInGroup(g.key).filter((p) => (permKind === 'all' || (permKind === 'screen') === !!p.screen)
                      && (!nq || p.label.toLowerCase().includes(nq) || p.description.toLowerCase().includes(nq))),
                  })).filter((x) => x.items.length);
                  if (!rows.length) {
                    return <tr><td colSpan={4} className={cn(WS_TD, 'border-r-0 py-6 text-center text-muted-foreground')}>Nothing matches.</td></tr>;
                  }
                  const names = (list: string[], none: string) => list.length
                    ? <>{list.slice(0, 2).join(', ')}{list.length > 2 && <span className="text-muted-foreground" title={list.slice(2).join(', ')}>, +{list.length - 2}</span>}</>
                    : <span className="text-muted-foreground">{none}</span>;
                  return rows.map(({ g, items }) => (
                    <React.Fragment key={g.key}>
                      <tr>
                        <td colSpan={4} className={cn(WS_TD, 'border-r-0 bg-muted/50 text-xs font-semibold uppercase tracking-wide')}>{g.label}</td>
                      </tr>
                      {items.map((p) => {
                        const inRoles = activePositions.filter((pos) => grants[pos.id]?.has(p.key));
                        const asExtra = employees.filter((s) => extras[s.user_id]?.has(p.key));
                        return (
                          <tr key={p.key} className={WS_TR}>
                            <td className={cn(WS_TD, 'whitespace-nowrap font-medium')}>
                              {p.label}
                              {p.screen && <Badge variant="secondary" className="ml-1.5 text-[9px] font-normal">Screen</Badge>}
                            </td>
                            <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>{p.description}</td>
                            <td className={cn(WS_TD, 'text-xs')}>
                              {inRoles.length > 0 && (
                                <span className="block tabular-nums text-muted-foreground">
                                  {inRoles.length === activePositions.length ? 'Every role' : `${inRoles.length} of ${activePositions.length} roles`}
                                </span>
                              )}
                              {inRoles.length !== activePositions.length || !inRoles.length ? names(inRoles.map((r) => r.name), 'None') : null}
                            </td>
                            <td className={cn(WS_TD, 'border-r-0 text-xs')}>
                              {names(asExtra.map((s) => s.first_name), 'Nobody')}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ));
                })()}
              </tbody>
            </table>
          </div>
        </TableCard>
      ) : (() => {
        // Change log: search, change and person filters, pages of 25 (the latest 200 are loaded).
        const byOf = (l: LogRow) => (l.actor_id ? nameOf.get(l.actor_id) || (l.actor_id === user?.id ? 'You' : 'Firm Admin') : '—');
        const subjectOf = (l: LogRow) => [l.user_id ? nameOf.get(l.user_id) || l.user_id.slice(0, 8) : '', l.permission_key ? labelOf(l.permission_key) : '']
          .filter(Boolean).join(': ');
        const lq = logQ.trim().toLowerCase();
        const filtered = log.filter((l) => (logAction === 'all' || l.action === logAction)
          && (logBy === 'all' || (l.actor_id || '') === logBy)
          && (!lq || [LOG_LABEL[l.action] || l.action, l.position_name || '', subjectOf(l), byOf(l)].join(' ').toLowerCase().includes(lq)));
        const pages = Math.max(1, Math.ceil(filtered.length / LOG_PAGE));
        const page = Math.min(logPage, pages - 1);
        const rows = filtered.slice(page * LOG_PAGE, page * LOG_PAGE + LOG_PAGE);
        const actions = [...new Set(log.map((l) => l.action))];
        const actors = [...new Set(log.map((l) => l.actor_id || ''))];
        return (
          <TableCard
            title="Change log"
            description="Every role created, renamed or retired, permission added or removed, extra given or taken, and person moved (latest 200)."
            search={{ value: logQ, onChange: (v) => { setLogQ(v); setLogPage(0); }, placeholder: 'Search changes', width: 200 }}
            filters={(
              <>
                <Select value={logAction} onValueChange={(v) => { setLogAction(v); setLogPage(0); }}>
                  <SelectTrigger className="h-9 w-[170px] text-sm" aria-label="Filter by change"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Change: All</SelectItem>
                    {actions.map((a) => <SelectItem key={a} value={a}>{LOG_LABEL[a] || a}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={logBy} onValueChange={(v) => { setLogBy(v); setLogPage(0); }}>
                  <SelectTrigger className="h-9 w-[160px] text-sm" aria-label="Filter by who made the change"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">By: Anyone</SelectItem>
                    {actors.map((id) => (
                      <SelectItem key={id || 'none'} value={id}>
                        {id ? nameOf.get(id) || (id === user?.id ? 'You' : 'Firm Admin') : 'Not recorded'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
            footer={filtered.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums">
                  Showing {page * LOG_PAGE + 1} to {Math.min(filtered.length, (page + 1) * LOG_PAGE)} of {filtered.length}
                </span>
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" className={WS_BTN} disabled={page === 0} onClick={() => setLogPage(page - 1)}>
                    <ChevronLeft className="h-3.5 w-3.5" /> Previous
                  </Button>
                  <Button variant="outline" size="sm" className={WS_BTN} disabled={page >= pages - 1} onClick={() => setLogPage(page + 1)}>
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ) : undefined}
            bodyClassName="px-0 pb-0"
          >
          <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
            <table className={cn(WS_TABLE, 'min-w-[720px]')} aria-label="Role change log">
              <thead>
                <tr>
                  <th className={WS_TH}>When</th>
                  <th className={WS_TH}>Change</th>
                  <th className={WS_TH}>Role</th>
                  <th className={WS_TH}>Person / permission</th>
                  <th className={cn(WS_TH, 'border-r-0')}>By</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={5} className={cn(WS_TD, 'border-r-0 py-6 text-center text-muted-foreground')}>{log.length ? 'Nothing matches.' : 'No changes yet.'}</td></tr>
                )}
                {rows.map((l) => (
                  <tr key={l.id} className={cn(WS_TR, !l.actor_id && 'text-muted-foreground')}>
                    <td className={cn(WS_TD, 'whitespace-nowrap tabular-nums')}>{new Date(l.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td className={WS_TD}>
                      <Badge variant={LOG_TONE[l.action] ?? 'outline'} className="whitespace-nowrap text-[11px] font-medium">{LOG_LABEL[l.action] || l.action}</Badge>
                    </td>
                    <td className={WS_TD}>{l.position_name || '—'}</td>
                    <td className={WS_TD}>{subjectOf(l)}</td>
                    <td className={cn(WS_TD, 'border-r-0')}>{byOf(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </TableCard>
        );
      })()}

      {dialogs}
    </div>
  );
};

/** The permission list as grouped tick boxes, shared by the role editor and the extras dialog. */
const PermissionPicker: React.FC<{
  isOn: (key: string) => boolean;
  /** Ticked by something else (the role) and not changeable here. */
  isLocked?: (key: string) => boolean;
  /** Marked as an extra on top of the role. */
  isExtra?: (key: string) => boolean;
  disabled?: boolean;
  onChange: (keys: string[], on: boolean) => void;
}> = ({ isOn, isLocked = () => false, isExtra = () => false, disabled = false, onChange }) => {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const match = (p: (typeof PERMISSIONS)[number]) => !needle
    || p.label.toLowerCase().includes(needle) || p.description.toLowerCase().includes(needle);
  const screensOn = SCREEN_KEYS.filter((k) => isOn(k)).length;
  const actionsOn = ACTION_KEYS.filter((k) => isOn(k)).length;
  const openAll = PERMISSIONS.filter((p) => !isLocked(p.key)).map((p) => p.key);
  const everything = openAll.length > 0 && openAll.every((k) => isOn(k));
  const openScreens = SCREEN_KEYS.filter((k) => !isLocked(k));
  const allScreens = openScreens.length > 0 && openScreens.every((k) => isOn(k));
  const shown = PERMISSION_GROUPS.map((g) => ({ g, items: permissionsInGroup(g.key).filter(match) })).filter((x) => x.items.length);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className={cn(WS_CONTROL, 'pl-7')} placeholder="Find a screen or permission, e.g. filing, builder, delete"
            value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a permission"
          />
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {screensOn} of {SCREEN_KEYS.length} screens · {actionsOn} of {ACTION_KEYS.length} actions
        </span>
        {!disabled && (
          <>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => onChange(openScreens, !allScreens)}>
              {allScreens ? 'No screens' : 'Every screen'}
            </Button>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => onChange(openAll, !everything)}>
              {everything ? 'Clear everything' : 'Tick everything'}
            </Button>
          </>
        )}
      </div>
      {shown.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">Nothing matches "{q}".</p>}
      {shown.map(({ g, items }) => {
        const open = items.filter((p) => !isLocked(p.key));
        const all = open.length > 0 && open.every((p) => isOn(p.key));
        const onCount = permissionsInGroup(g.key).filter((p) => isOn(p.key)).length;
        const total = permissionsInGroup(g.key).length;
        return (
          <div key={g.key} className="rounded-md border">
            <div className="flex items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1.5">
              <span className="text-sm font-semibold">
                {g.label}
                <span className="ml-2 text-xs font-normal tabular-nums text-muted-foreground">{onCount} of {total}</span>
              </span>
              {!disabled && open.length > 0 && (
                <button
                  type="button" className="text-xs text-primary hover:underline"
                  onClick={() => onChange(open.map((p) => p.key), !all)}
                >
                  {all ? 'Clear group' : 'Tick all'}
                </button>
              )}
            </div>
            <div className="grid gap-x-4 sm:grid-cols-2">
              {items.map((p) => {
                const locked = isLocked(p.key);
                const screenOff = p.needs && !isOn(p.needs) && !isOn(p.key);
                return (
                  <label
                    key={p.key} htmlFor={`perm-${p.key}`}
                    className={cn(
                      'flex items-start gap-2.5 px-3 py-2',
                      p.screen && 'bg-primary/[0.03]',
                      locked || disabled ? 'cursor-default' : 'cursor-pointer hover:bg-muted/30',
                    )}
                  >
                    <Checkbox
                      id={`perm-${p.key}`} className="mt-0.5"
                      checked={isOn(p.key)}
                      disabled={locked || disabled}
                      onCheckedChange={(c) => onChange([p.key], !!c)}
                    />
                    <span className="space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        {p.label}
                        {p.screen && <Badge variant="secondary" className="text-[10px] font-normal">Screen</Badge>}
                        {locked && <Badge variant="secondary" className="text-[10px] font-normal">from role</Badge>}
                        {isExtra(p.key) && <Badge variant="outline" className="text-[10px] font-normal">extra</Badge>}
                      </span>
                      <span className="block text-xs text-muted-foreground">{p.description}</span>
                      {screenOff && !disabled && (
                        <span className="block text-[11px] text-muted-foreground/80">Ticking it also ticks {PERMISSION_LABEL[p.needs!]}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default UserControlPage;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Copy, Loader2, Lock, Pencil, Plus, Search, Trash2, UserCheck, Users, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { isFirmAdminLevel, isGstManagerLevel } from '@/lib/staffLevels';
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
import { Note, SectionCard } from '@/components/gstr9/ui';
import { KpiStrip, TableCard } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_BTN, WS_CONTROL, WS_TAB, WS_TABLE, WS_TABLE_WRAP, WS_TAB_ACTIVE, WS_TABS_LIST, WS_TD, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import {
  DUTIES, DUTY_BY_KEY, FIRM_ADMIN_FIXED, DUTY_MODULES, RISK_LABEL, dutyLabel, type DutyLevel, type DutyModule, type DutyRisk,
} from '@/lib/duties/catalog';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { useLiveForm } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';

/**
 * Settings → User Control → Roles & Responsibilities (duties, Phase 1,
 * 20261217110000_duties.sql; docs/ROLES_DUTIES_CONTRACT.md).
 *
 * Every role-restricted action is a duty. Here a manager ticks who holds it:
 * a level (Firm Admin, GST Manager, every employee: gst_duty_set_level), a
 * role (staff_position_permissions, as the Roles tab writes it), or one
 * person for a while, for every client or for a team's clients only
 * (gst_duty_grant / gst_duty_revoke). Teams are kept here too
 * (gst_team_save / gst_team_delete). A duty is handed on only by someone who
 * holds it (the database refuses the rest), so a box the user cannot hand on
 * is shown but cannot be ticked.
 */

export interface DutyPerson {
  user_id: string;
  first_name: string;
  role: 'gst_manager' | 'employee';
  position_id: string | null;
}
export interface DutyPosition { id: string; name: string }

interface GrantRow {
  id: string; user_id: string; duty: string; team_id: string | null;
  expires_at: string | null; reason: string; granted_by: string | null; granted_at: string;
}
interface TeamRow { id: string; name: string; members: string[]; clients: string[] }
interface TeamDraft { id: string | null; name: string; members: Set<string>; clients: Set<string> }
interface ClientRow { id: string; name: string; gstin: string | null }
interface DutyLogRow {
  id: number; at: string; actor_name: string | null; action: string; level: string | null;
  duty: string | null; user_id: string | null; team_id: string | null; reason: string | null;
}

/* The duty tables are newer than the generated types. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as unknown as { from: (t: string) => any; rpc: (fn: string, args?: object) => any };

type View = 'matrix' | 'grants' | 'teams' | 'person' | 'log';

const LEVEL_COLUMNS: { level: DutyLevel; label: string }[] = [
  { level: 'firm_admin', label: 'Firm Admin' },
  { level: 'gst_manager', label: 'GST Manager' },
  { level: 'employee', label: 'Every employee' },
];

const RISK_VARIANT: Record<DutyRisk, 'info' | 'warning' | 'destructive'> = {
  routine: 'info', sensitive: 'warning', critical: 'destructive',
};
const RiskBadge: React.FC<{ risk: DutyRisk }> = ({ risk }) => (
  <Badge variant={RISK_VARIANT[risk]} className="text-[10px]">{RISK_LABEL[risk]}</Badge>
);

const LOG_LABEL: Record<string, string> = {
  level_on: 'Given to a level', level_off: 'Taken from a level', grant: 'Given to one person',
  revoke: 'Taken back', team_save: 'Team saved', team_delete: 'Team deleted',
};

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const isLive = (g: GrantRow) => !g.expires_at || new Date(g.expires_at).getTime() > Date.now();

const RolesDutiesTab: React.FC<{
  people: DutyPerson[];
  positions: DutyPosition[];
  positionKeys: Record<string, Set<string>>;
  extras: Record<string, Set<string>>;
  actorId: string;
  nameOf: (id: string | null) => string;
  /** Reload the page's roles after a role's ticks change here. */
  onRolesChanged: () => Promise<void> | void;
  /** Give a person a role (staff_assign_position), for Copy from person. */
  onAssignRole: (userId: string, positionId: string | null) => Promise<boolean>;
}> = ({ people, positions, positionKeys, extras, actorId, nameOf, onRolesChanged, onAssignRole }) => {
  const { can } = useAuth();
  const confirm = useConfirm();
  const [view, setView] = useState<View>('matrix');
  const [loading, setLoading] = useState(true);
  // False until the duties migration is applied: the catalogue's day-one
  // holders are shown, nothing can be changed.
  const [ready, setReady] = useState(true);
  const [levelRows, setLevelRows] = useState<Record<string, Set<string>>>({});
  const [grantRows, setGrantRows] = useState<GrantRow[]>([]);
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [log, setLog] = useState<DutyLogRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  // The team open in the dialog. Someone else's save of it is merged in, never over what is ticked here.
  const [teamDraft, setTeamDraft] = useState<TeamDraft | null>(null);
  const teamLive = useLiveForm<TeamDraft>(teamDraft, setTeamDraft);
  const { arrived: teamArrived, loaded: teamLoaded } = teamLive;
  const openTeam = (t: TeamDraft | null) => { teamLoaded(t); setTeamDraft(t); };
  const openTeamId = useRef<string | null>(null);
  openTeamId.current = teamDraft?.id ?? null;
  const loadSeq = useRef(0);

  // `quiet`: another person's change. No spinner, and a failed read is thrown so it is tried again.
  const load = useCallback(async (quiet = false, who: string | null = null) => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    const [lv, gr, tm, tmm, tmc, cl, lg] = await Promise.all([
      db.from('gst_level_duties').select('level, duty'),
      db.from('gst_duty_grants').select('id, user_id, duty, team_id, expires_at, reason, granted_by, granted_at').is('revoked_at', null).order('granted_at', { ascending: false }),
      db.from('gst_teams').select('id, name').order('name'),
      db.from('gst_team_members').select('team_id, user_id'),
      db.from('gst_team_clients').select('team_id, client_id'),
      supabase.from('clients').select('id, name, gstin').order('name'),
      db.from('gst_duty_log').select('id, at, actor_name, action, level, duty, user_id, team_id, reason').order('at', { ascending: false }).limit(200),
    ]);
    if (quiet) for (const r of [lv, gr, tm, tmm, tmc, cl, lg]) if (r.error) throw r.error;
    if (seq !== loadSeq.current) return;
    const ok = !lv.error;
    setReady(ok);
    const levels: Record<string, Set<string>> = {};
    if (ok) {
      for (const r of (lv.data || []) as { level: string; duty: string }[]) (levels[r.level] ||= new Set()).add(r.duty);
    } else {
      for (const d of DUTIES) for (const l of d.levels) (levels[l] ||= new Set()).add(d.key);
    }
    setLevelRows(levels);
    setGrantRows(((gr.data || []) as GrantRow[]).filter(isLive));
    const members = (tmm.data || []) as { team_id: string; user_id: string }[];
    const tclients = (tmc.data || []) as { team_id: string; client_id: string }[];
    const teamRows = ((tm.data || []) as { id: string; name: string }[]).map((t) => ({
      ...t,
      members: members.filter((m) => m.team_id === t.id).map((m) => m.user_id),
      clients: tclients.filter((c) => c.team_id === t.id).map((c) => c.client_id),
    }));
    setTeams(teamRows);
    const open = teamRows.find((t) => t.id === openTeamId.current);
    if (open && !tmm.error && !tmc.error) teamArrived({ id: open.id, name: open.name, members: new Set(open.members), clients: new Set(open.clients) }, who);
    setClients((cl.data || []) as ClientRow[]);
    setLog((lg.data || []) as DutyLogRow[]);
    setLoading(false);
  }, [teamArrived]);

  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['gst_level_duties', 'gst_duty_grants', 'gst_teams', 'gst_team_members', 'gst_team_clients', 'clients'], { minGapMs: 3000 }, async (e) => {
    await load(true, whoChanged(e.changes));
    noteLiveUpdate({ ...e, changes: e.changes.filter((c) => c.table !== 'clients') }, 'Roles and responsibilities');
  });

  const teamName = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);
  const personById = useMemo(() => new Map(people.map((p) => [p.user_id, p])), [people]);

  /* ── Matrix ─────────────────────────────────────────────────────────── */
  const [query, setQuery] = useState('');
  const [moduleFilter, setModuleFilter] = useState<'all' | DutyModule>('all');
  const [riskFilter, setRiskFilter] = useState<'all' | DutyRisk>('all');

  const shownDuties = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DUTIES.filter((d) => (moduleFilter === 'all' || d.module === moduleFilter)
      && (riskFilter === 'all' || d.risk === riskFilter)
      && (!q || d.label.toLowerCase().includes(q) || d.key.includes(q) || d.description.toLowerCase().includes(q)));
  }, [query, moduleFilter, riskFilter]);

  const toggleLevel = async (level: DutyLevel, duty: string, on: boolean) => {
    let reason: string | null = null;
    const def = DUTY_BY_KEY.get(duty);
    if (!on || def?.risk === 'critical') {
      const ok = await confirm({
        title: on ? `Give "${dutyLabel(duty)}" to ${LEVEL_COLUMNS.find((c) => c.level === level)?.label}?` : `Take "${dutyLabel(duty)}" from ${LEVEL_COLUMNS.find((c) => c.level === level)?.label}?`,
        description: on
          ? 'This is a critical duty: everyone at this level can do it from now on.'
          : 'Everyone at this level loses it at their next screen load, unless their role or a grant gives it.',
        confirmText: on ? 'Give it' : 'Take it',
      });
      if (!ok) return;
      reason = on ? 'Critical duty given to a level' : 'Taken from the level';
    }
    setBusy(`${level}:${duty}`);
    const { error } = await db.rpc('gst_duty_set_level', { p_level: level, p_duty: duty, p_on: on, p_reason: reason });
    setBusy(null);
    if (error) { toast.error('Not changed: ' + error.message); return; }
    setLevelRows((prev) => {
      const next = { ...prev, [level]: new Set(prev[level] || []) };
      if (on) next[level].add(duty); else next[level].delete(duty);
      return next;
    });
    toast.success(`${dutyLabel(duty)}: ${on ? 'given to' : 'taken from'} ${LEVEL_COLUMNS.find((c) => c.level === level)?.label}`);
  };

  const togglePosition = async (pos: DutyPosition, duty: string, on: boolean) => {
    setBusy(`${pos.id}:${duty}`);
    try {
      if (on) {
        // An action brings the screen it is done on (as the Roles tab does).
        const needs = DUTY_BY_KEY.get(duty)?.needs;
        const keys = [duty, ...(needs && !positionKeys[pos.id]?.has(needs) ? [needs] : [])];
        const { error } = await supabase.from('staff_position_permissions')
          .upsert(keys.map((k) => ({ position_id: pos.id, permission_key: k, granted_by: actorId || null })),
            { onConflict: 'position_id,permission_key', ignoreDuplicates: true });
        if (error) throw error;
        if (keys.length > 1) toast.info(`Also ticked: ${dutyLabel(keys[1])}`, { description: 'An action needs its screen.' });
      } else {
        const { error } = await supabase.from('staff_position_permissions')
          .delete().eq('position_id', pos.id).eq('permission_key', duty);
        if (error) throw error;
      }
      toast.success(`${pos.name}: ${dutyLabel(duty)} ${on ? 'ticked' : 'taken off'}`);
      await onRolesChanged();
    } catch (e) {
      toast.error('Not changed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  /* ── Grants ─────────────────────────────────────────────────────────── */
  const [gUser, setGUser] = useState('');
  const [gDuty, setGDuty] = useState('');
  const [gTeam, setGTeam] = useState('__all__');
  const [gUntil, setGUntil] = useState('');
  const [gReason, setGReason] = useState('');
  const [gDutyQuery, setGDutyQuery] = useState('');

  const grantableDuties = useMemo(() => {
    const q = gDutyQuery.trim().toLowerCase();
    return DUTIES.filter((d) => can(d.key) && (!q || d.label.toLowerCase().includes(q) || d.key.includes(q)));
  }, [can, gDutyQuery]);

  const addGrant = async () => {
    if (!gUser || !gDuty) { toast.error('Choose a person and a duty'); return; }
    if (gReason.trim().length < 3) { toast.error('Give a reason'); return; }
    const expires = gUntil ? `${gUntil}T23:59:59+05:30` : null;
    if (expires && new Date(expires).getTime() <= Date.now()) { toast.error('The end date has passed'); return; }
    setBusy('grant');
    const { error } = await db.rpc('gst_duty_grant', {
      p_user: gUser, p_duty: gDuty, p_team: gTeam === '__all__' ? null : gTeam, p_expires_at: expires, p_reason: gReason.trim(),
    });
    setBusy(null);
    if (error) { toast.error('Not given: ' + error.message); return; }
    toast.success(`${nameOf(gUser)} now holds ${dutyLabel(gDuty)}${gUntil ? ` until ${fmtDate(expires)}` : ''}`);
    setGDuty(''); setGReason(''); setGUntil(''); setGTeam('__all__');
    await load();
  };

  const revokeGrant = async (g: GrantRow) => {
    const ok = await confirm({
      title: `Take ${dutyLabel(g.duty)} back from ${nameOf(g.user_id)}?`,
      description: 'They lose it at their next screen load, unless their level or role gives it.',
      confirmText: 'Take it back',
    });
    if (!ok) return;
    setBusy(g.id);
    const { error } = await db.rpc('gst_duty_revoke', { p_grant_id: g.id, p_reason: 'Taken back in Roles & Responsibilities' });
    setBusy(null);
    if (error) { toast.error('Not taken back: ' + error.message); return; }
    toast.success('Taken back');
    await load();
  };

  /* ── Copy from person ───────────────────────────────────────────────── */
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyFrom, setCopyFrom] = useState('');
  const [copyTo, setCopyTo] = useState('');
  const [copyRole, setCopyRole] = useState(true);
  const [copyExtras, setCopyExtras] = useState(true);
  const [copyGrants, setCopyGrants] = useState(true);

  const runCopy = async () => {
    const from = personById.get(copyFrom);
    const to = personById.get(copyTo);
    if (!from || !to || from.user_id === to.user_id) { toast.error('Choose two different people'); return; }
    setBusy('copy');
    const done: string[] = [];
    const failed: string[] = [];
    try {
      if (copyRole && to.role === 'employee' && from.position_id !== to.position_id) {
        if (await onAssignRole(to.user_id, from.position_id)) done.push('role'); else failed.push('role');
      }
      if (copyExtras && to.role === 'employee') {
        const keys = new Set([...(extras[to.user_id] || []), ...(extras[from.user_id] || [])]);
        const { error } = await supabase.rpc('staff_set_user_extras', { p_actor_id: actorId, p_user_id: to.user_id, p_keys: [...keys] });
        if (error) failed.push(`extras (${error.message})`); else done.push('extra permissions');
      }
      if (copyGrants) {
        const have = new Set(grantRows.filter((g) => g.user_id === to.user_id).map((g) => `${g.duty}|${g.team_id ?? ''}`));
        let n = 0;
        for (const g of grantRows.filter((r) => r.user_id === from.user_id)) {
          if (have.has(`${g.duty}|${g.team_id ?? ''}`)) continue;
          const { error } = await db.rpc('gst_duty_grant', {
            p_user: to.user_id, p_duty: g.duty, p_team: g.team_id, p_expires_at: g.expires_at,
            p_reason: `Copied from ${from.first_name}: ${g.reason}`,
          });
          if (error) failed.push(`${dutyLabel(g.duty)} (${error.message})`); else n += 1;
        }
        if (n) done.push(`${n} grant${n === 1 ? '' : 's'}`);
      }
    } finally {
      setBusy(null);
    }
    if (done.length) toast.success(`${to.first_name} got ${from.first_name}'s ${done.join(', ')}`);
    if (failed.length) toast.error('Not copied: ' + failed.join('; '));
    if (!done.length && !failed.length) toast.info('Nothing to copy: they already hold the same');
    setCopyOpen(false);
    await load();
    await onRolesChanged();
  };

  /* ── Teams ──────────────────────────────────────────────────────────── */
  const [clientQuery, setClientQuery] = useState('');
  const mayTeams = can('manage_roles');

  const saveTeam = async () => {
    if (!teamDraft) return;
    if (!teamDraft.name.trim()) { toast.error('Give the team a name'); return; }
    setBusy('team');
    let send: TeamDraft = teamDraft;
    if (teamDraft.id) {
      // The function takes the whole team, so what someone else changed meanwhile is read first and kept.
      const [t, m, c] = await Promise.all([
        db.from('gst_teams').select('id, name').eq('id', teamDraft.id).maybeSingle(),
        db.from('gst_team_members').select('user_id').eq('team_id', teamDraft.id),
        db.from('gst_team_clients').select('client_id').eq('team_id', teamDraft.id),
      ]);
      const failed = t.error || m.error || c.error;
      if (failed || !t.data) {
        setBusy(null);
        toast.error(failed ? 'Not saved: ' + failed.message : 'Not saved: someone else has deleted this team.');
        return;
      }
      const merged = teamLive.mergeNow({
        id: teamDraft.id, name: (t.data as { name: string }).name,
        members: new Set(((m.data || []) as { user_id: string }[]).map((r) => r.user_id)),
        clients: new Set(((c.data || []) as { client_id: string }[]).map((r) => r.client_id)),
      });
      if (!merged) { setBusy(null); toast.error('Not saved: someone else renamed this team. Choose which name to keep.'); return; }
      send = merged;
    }
    const { error } = await db.rpc('gst_team_save', {
      p_team_id: send.id, p_name: send.name.trim(), p_members: [...send.members], p_clients: [...send.clients],
    });
    setBusy(null);
    if (error) { toast.error('Not saved: ' + (error.code === '23505' ? 'a team with that name already exists' : error.message)); return; }
    toast.success(`Team "${send.name.trim()}" saved`);
    openTeam(null);
    await load();
  };

  const deleteTeam = async (t: TeamRow) => {
    const n = grantRows.filter((g) => g.team_id === t.id).length;
    const ok = await confirm({
      title: `Delete team "${t.name}"?`,
      description: n ? `${n} grant${n === 1 ? '' : 's'} limited to this team will end with it.` : 'Its members and clients are not changed.',
      confirmText: 'Delete team',
    });
    if (!ok) return;
    const { error } = await db.rpc('gst_team_delete', { p_team_id: t.id });
    if (error) { toast.error('Not deleted: ' + error.message); return; }
    await load();
  };

  /* ── What can this person do? ───────────────────────────────────────── */
  const [whoId, setWhoId] = useState('');
  const who = personById.get(whoId);
  const whoDuties = useMemo(() => {
    if (!who) return [];
    const levelSet = levelRows[who.role] || new Set<string>();
    const roleSet = who.role === 'employee' && who.position_id ? positionKeys[who.position_id] || new Set<string>() : new Set<string>();
    const extraSet = who.role === 'employee' ? extras[who.user_id] || new Set<string>() : new Set<string>();
    const grants = grantRows.filter((g) => g.user_id === who.user_id);
    return DUTIES.map((d) => {
      const from: string[] = [];
      if (levelSet.has(d.key)) from.push(isGstManagerLevel(who.role) ? 'GST Manager level' : 'Every employee');
      if (roleSet.has(d.key)) from.push(`Role: ${positions.find((p) => p.id === who.position_id)?.name ?? 'role'}`);
      if (extraSet.has(d.key)) from.push('Extra permission');
      for (const g of grants.filter((x) => x.duty === d.key)) {
        from.push(`Grant${g.team_id ? ` (team ${teamName.get(g.team_id) ?? ''})` : ''}${g.expires_at ? ` until ${fmtDate(g.expires_at)}` : ''}`);
      }
      return { def: d, from };
    }).filter((r) => r.from.length);
  }, [who, levelRows, positionKeys, extras, grantRows, positions, teamName]);

  const liveGrantCount = grantRows.length;
  const expiringSoon = grantRows.filter((g) => g.expires_at && new Date(g.expires_at).getTime() - Date.now() < 7 * 86400000).length;
  const criticalCount = DUTIES.filter((d) => d.risk === 'critical').length;

  if (loading) {
    return <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  const personOptions = people.map((p) => (
    <SelectItem key={p.user_id} value={p.user_id}>{p.first_name} · {isGstManagerLevel(p.role) ? 'GST Manager' : positions.find((x) => x.id === p.position_id)?.name ?? 'Employee'}</SelectItem>
  ));

  return (
    <div className="space-y-4">
      {!ready && (
        <Note tone="warn">
          Duties are not switched on in the database yet. The table shows who holds each duty on day one, exactly as before;
          nothing can be changed here until the duties migration is applied.
        </Note>
      )}
      {/* Tiles: Duties / Critical filter the matrix; the grant tiles open Grants to one person. */}
      <KpiStrip
        items={[
          { key: 'duties', label: 'Duties', value: DUTIES.length, hint: `${DUTY_MODULES.length} areas` },
          { key: 'critical', label: 'Critical duties', value: criticalCount, tone: 'error', hint: 'asked again before a level gets one' },
          { key: 'grants', label: 'Live grants', value: liveGrantCount, hint: 'to one person, on top of level and role' },
          { key: 'ending', label: 'Ending within 7 days', value: expiringSoon, tone: expiringSoon ? 'warn' : 'ok', hint: expiringSoon ? 'grants running out this week' : 'no grant runs out this week' },
        ]}
        activeKey={view === 'matrix' && riskFilter === 'critical' ? 'critical' : view === 'grants' ? 'grants' : null}
        onSelect={(k) => {
          if (k === 'grants' || k === 'ending') { setView('grants'); return; }
          setView('matrix');
          setRiskFilter(k === 'critical' ? 'critical' : 'all');
        }}
      />

      <div className={WS_TABS_LIST} role="tablist">
        {([
          ['matrix', 'Who holds what'],
          ['grants', 'Grants to one person'],
          ['teams', 'Teams'],
          ['person', 'What can this person do?'],
          ['log', 'Duty log'],
        ] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} className={cn(WS_TAB, view === k && WS_TAB_ACTIVE)} onClick={() => setView(k)}>
            {label}
          </button>
        ))}
      </div>

      {view === 'matrix' ? (
        <TableCard
          title="Who holds what"
          count={`${shownDuties.length} of ${DUTIES.length}`}
          description="Each row is a duty; tick the levels and roles that hold it. You can hand on only a duty you hold yourself, and only the Firm Admin changes the Firm Admin column."
          search={{ value: query, onChange: setQuery, placeholder: 'Find a duty', width: 200 }}
          filters={(
          <>
            <Select value={moduleFilter} onValueChange={(v) => setModuleFilter(v as typeof moduleFilter)}>
              <SelectTrigger className="h-9 w-48 text-sm" aria-label="Filter by area"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every area</SelectItem>
                {DUTY_MODULES.map((m) => <SelectItem key={m.key} value={m.key}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={riskFilter} onValueChange={(v) => setRiskFilter(v as typeof riskFilter)}>
              <SelectTrigger className="h-9 w-36 text-sm" aria-label="Filter by risk"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every risk</SelectItem>
                {(Object.keys(RISK_LABEL) as DutyRisk[]).map((r) => <SelectItem key={r} value={r}>{RISK_LABEL[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </>
          )}
          footer={(
            <>
              "Every employee" is every employee whatever their role. A GST Manager holds a duty only by the GST Manager column or a grant;
              a role's ticks apply to employees in that role.
            </>
          )}
          bodyClassName="px-0 pb-0"
        >
          <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh] overflow-auto rounded-none border-x-0 border-b-0')}>
            <table className={WS_TABLE} aria-label="Duties by level and role">
              <thead className="sticky top-0 z-10 bg-card">
                <tr>
                  <th className={cn(WS_TH, 'min-w-[260px]')}>Duty</th>
                  <th className={WS_TH}>Risk</th>
                  {LEVEL_COLUMNS.map((c) => (
                    <th key={c.level} className={cn(WS_TH, 'text-center')}>
                      {isFirmAdminLevel(c.level) ? (
                        <span className="inline-flex items-center gap-1" title="Only the Firm Admin changes the Firm Admin column">
                          <Lock className="h-3 w-3" aria-hidden="true" />{c.label}
                        </span>
                      ) : c.label}
                    </th>
                  ))}
                  {positions.map((p, i) => (
                    <th key={p.id} className={cn(WS_TH, 'text-center', i === positions.length - 1 && 'border-r-0')}>
                      <span className="text-[11px] font-normal text-muted-foreground">Role</span><br />{p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {DUTY_MODULES.map((m) => {
                  const rows = shownDuties.filter((d) => d.module === m.key);
                  if (!rows.length) return null;
                  return (
                    <React.Fragment key={m.key}>
                      <tr>
                        <td colSpan={2 + LEVEL_COLUMNS.length + positions.length} className={cn(WS_TD, 'border-r-0 bg-muted/50 text-xs font-semibold uppercase tracking-wide')}>{m.label}</td>
                      </tr>
                      {rows.map((d) => {
                        const mine = can(d.key);
                        return (
                          <tr key={d.key} className={WS_TR}>
                            <td className={WS_TD}>
                              <div className="font-medium">{d.label}</div>
                              <div className="text-xs text-muted-foreground">{d.description}</div>
                            </td>
                            <td className={WS_TD}><RiskBadge risk={d.risk} /></td>
                            {LEVEL_COLUMNS.map((c) => {
                              const on = !!levelRows[c.level]?.has(d.key);
                              // duties-ok: the Firm Admin column's fixed tick (the database refuses taking it), not a check on the user
                              const fixed = c.level === 'firm_admin' && FIRM_ADMIN_FIXED.includes(d.key);
                              const disabled = !ready || !mine || fixed || busy === `${c.level}:${d.key}`;
                              return (
                                <td key={c.level} className={cn(WS_TD, 'text-center', isFirmAdminLevel(c.level) && 'bg-muted/30')}>
                                  <Checkbox
                                    checked={on} disabled={disabled}
                                    aria-label={`${d.label}: ${c.label}`}
                                    title={fixed ? 'The Firm Admin always keeps this' : !mine ? 'You do not hold this duty, so you cannot hand it on' : undefined}
                                    onCheckedChange={(v) => void toggleLevel(c.level, d.key, v === true)}
                                  />
                                </td>
                              );
                            })}
                            {positions.map((p, i) => {
                              const on = !!positionKeys[p.id]?.has(d.key);
                              return (
                                <td key={p.id} className={cn(WS_TD, 'text-center', i === positions.length - 1 && 'border-r-0')}>
                                  <Checkbox
                                    checked={on} disabled={!mine || busy === `${p.id}:${d.key}`}
                                    aria-label={`${d.label}: ${p.name}`}
                                    title={!mine ? 'You do not hold this duty, so you cannot hand it on' : undefined}
                                    onCheckedChange={(v) => void togglePosition(p, d.key, v === true)}
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </TableCard>
      ) : view === 'grants' ? (
        <SectionCard
          title="Grants to one person"
          description="Give one person a duty on top of their level and role, for a while or until taken back, for every client or a team's clients only. Every grant needs a reason and is logged."
          actions={<Button variant="outline" size="sm" className={WS_BTN} onClick={() => setCopyOpen(true)} disabled={!ready}><Copy className="mr-1 h-4 w-4" />Copy from person</Button>}
        >
          <div className="grid gap-3 md:grid-cols-6">
            <div className="md:col-span-1">
              <Label className="text-xs">Person</Label>
              <Select value={gUser} onValueChange={setGUser}>
                <SelectTrigger className={WS_CONTROL}><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{personOptions}</SelectContent>
              </Select>
            </div>
            <div className="md:col-span-2">
              <Label className="text-xs">Duty</Label>
              <Select value={gDuty} onValueChange={setGDuty}>
                <SelectTrigger className={WS_CONTROL}><SelectValue placeholder="Choose a duty you hold" /></SelectTrigger>
                <SelectContent>
                  <div className="p-1"><Input className="h-8" placeholder="Find" value={gDutyQuery} onChange={(e) => setGDutyQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
                  {grantableDuties.map((d) => <SelectItem key={d.key} value={d.key}>{d.label} · {RISK_LABEL[d.risk]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">For clients of</Label>
              <Select value={gTeam} onValueChange={setGTeam}>
                <SelectTrigger className={WS_CONTROL}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">Every client they reach</SelectItem>
                  {teams.map((t) => <SelectItem key={t.id} value={t.id}>Team {t.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Until (blank = until taken back)</Label>
              <Input type="date" className={WS_CONTROL} value={gUntil} onChange={(e) => setGUntil(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Reason</Label>
              <Input className={WS_CONTROL} value={gReason} onChange={(e) => setGReason(e.target.value)} placeholder="e.g. covering leave" />
            </div>
          </div>
          <div className="mt-2 flex justify-end">
            <Button size="sm" className={WS_BTN} onClick={() => void addGrant()} disabled={!ready || busy === 'grant'}>
              {busy === 'grant' ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Plus className="mr-1 h-4 w-4" />}Give
            </Button>
          </div>
          {gTeam !== '__all__' && gUser && !teams.find((t) => t.id === gTeam)?.members.includes(gUser) && (
            <Note tone="warn" className="mt-2">{nameOf(gUser)} is not a member of this team: the grant holds only once they are.</Note>
          )}

          <div className={cn(WS_TABLE_WRAP, 'mt-4')}>
            <table className={WS_TABLE} aria-label="Live grants">
              <thead>
                <tr>
                  <th className={WS_TH}>Person</th>
                  <th className={WS_TH}>Duty</th>
                  <th className={WS_TH}>Clients</th>
                  <th className={WS_TH}>Until</th>
                  <th className={WS_TH}>Reason</th>
                  <th className={WS_TH}>Given by</th>
                  <th className={cn(WS_TH, 'border-r-0')} />
                </tr>
              </thead>
              <tbody>
                {grantRows.length === 0 ? (
                  <tr><td colSpan={7} className={cn(WS_TD, 'border-r-0 text-center text-muted-foreground')}>No live grants. Everyone holds what their level and role give them.</td></tr>
                ) : grantRows.map((g) => {
                  const def = DUTY_BY_KEY.get(g.duty);
                  return (
                    <tr key={g.id} className={WS_TR}>
                      <td className={WS_TD}>{nameOf(g.user_id)}</td>
                      <td className={WS_TD}>{dutyLabel(g.duty)} {def && <RiskBadge risk={def.risk} />}</td>
                      <td className={WS_TD}>{g.team_id ? `Team ${teamName.get(g.team_id) ?? ''}` : 'Every client'}</td>
                      <td className={WS_TD}>{g.expires_at ? fmtDate(g.expires_at) : 'Until taken back'}</td>
                      <td className={WS_TD}>{g.reason}</td>
                      <td className={WS_TD}>{nameOf(g.granted_by)} · {fmtDate(g.granted_at)}</td>
                      <td className={cn(WS_TD, 'border-r-0 text-right')}>
                        <Button variant="ghost" size="sm" disabled={!can(g.duty) || busy === g.id} onClick={() => void revokeGrant(g)}>
                          <X className="mr-1 h-4 w-4" />Take back
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </SectionCard>
      ) : view === 'teams' ? (
        <SectionCard
          title="Teams"
          description="A team is some people and some clients. A grant limited to a team holds only for its clients, and only while the person is a member."
          actions={mayTeams && ready ? (
            <Button size="sm" className={WS_BTN} onClick={() => openTeam({ id: null, name: '', members: new Set(), clients: new Set() })}>
              <Plus className="mr-1 h-4 w-4" />New team
            </Button>
          ) : undefined}
        >
          <div className={WS_TABLE_WRAP}>
            <table className={WS_TABLE} aria-label="Teams">
              <thead>
                <tr>
                  <th className={WS_TH}>Team</th>
                  <th className={WS_TH}>Members</th>
                  <th className={WS_TH}>Clients</th>
                  <th className={WS_TH}>Grants limited to it</th>
                  <th className={cn(WS_TH, 'border-r-0')} />
                </tr>
              </thead>
              <tbody>
                {teams.length === 0 ? (
                  <tr><td colSpan={5} className={cn(WS_TD, 'border-r-0 text-center text-muted-foreground')}>No teams yet.</td></tr>
                ) : teams.map((t) => (
                  <tr key={t.id} className={WS_TR}>
                    <td className={cn(WS_TD, 'font-medium')}>{t.name}</td>
                    <td className={WS_TD}>{t.members.map((id) => nameOf(id)).join(', ') || '—'}</td>
                    <td className={WS_TD}>{t.clients.length}</td>
                    <td className={WS_TD}>{grantRows.filter((g) => g.team_id === t.id).length}</td>
                    <td className={cn(WS_TD, 'border-r-0 text-right')}>
                      {mayTeams && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => openTeam({ id: t.id, name: t.name, members: new Set(t.members), clients: new Set(t.clients) })}>
                            <Pencil className="mr-1 h-4 w-4" />Edit
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => void deleteTeam(t)}><Trash2 className="h-4 w-4" /></Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      ) : view === 'person' ? (
        <SectionCard
          title="What can this person do?"
          description="Every duty one person holds, and where it comes from: their level, their role, an extra permission or a grant. Client allotment still limits which clients they reach."
        >
          <div className="mb-3 flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-muted-foreground" />
            <Select value={whoId} onValueChange={setWhoId}>
              <SelectTrigger className={cn(WS_CONTROL, 'w-72')}><SelectValue placeholder="Choose a person" /></SelectTrigger>
              <SelectContent>{personOptions}</SelectContent>
            </Select>
            {who && <span className="text-sm text-muted-foreground">{whoDuties.length} of {DUTIES.length} duties</span>}
          </div>
          {who && (
            <div className={WS_TABLE_WRAP}>
              <table className={WS_TABLE} aria-label="This person's duties">
                <thead>
                  <tr>
                    <th className={WS_TH}>Duty</th>
                    <th className={WS_TH}>Risk</th>
                    <th className={cn(WS_TH, 'border-r-0')}>From</th>
                  </tr>
                </thead>
                <tbody>
                  {DUTY_MODULES.map((m) => {
                    const rows = whoDuties.filter((r) => r.def.module === m.key);
                    if (!rows.length) return null;
                    return (
                      <React.Fragment key={m.key}>
                        <tr><td colSpan={3} className={cn(WS_TD, 'border-r-0 bg-muted/50 text-xs font-semibold uppercase tracking-wide')}>{m.label}</td></tr>
                        {rows.map((r) => (
                          <tr key={r.def.key} className={WS_TR}>
                            <td className={WS_TD}>{r.def.label}</td>
                            <td className={WS_TD}><RiskBadge risk={r.def.risk} /></td>
                            <td className={cn(WS_TD, 'border-r-0')}>
                              <div className="flex flex-wrap gap-1">
                                {r.from.map((f) => <Badge key={f} variant="outline" className="text-[10px]">{f}</Badge>)}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      ) : (
        <SectionCard title="Duty log" description="Every change to who holds a duty, newest first.">
          <div className={WS_TABLE_WRAP}>
            <table className={WS_TABLE} aria-label="Duty log">
              <thead>
                <tr>
                  <th className={WS_TH}>When</th>
                  <th className={WS_TH}>Who</th>
                  <th className={WS_TH}>What</th>
                  <th className={WS_TH}>Duty</th>
                  <th className={WS_TH}>For</th>
                  <th className={cn(WS_TH, 'border-r-0')}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {log.length === 0 ? (
                  <tr><td colSpan={6} className={cn(WS_TD, 'border-r-0 text-center text-muted-foreground')}>Nothing changed yet.</td></tr>
                ) : log.map((r) => (
                  <tr key={r.id} className={WS_TR}>
                    <td className={WS_TD}>{new Date(r.at).toLocaleString('en-IN')}</td>
                    <td className={WS_TD}>{r.actor_name || '—'}</td>
                    <td className={WS_TD}>{LOG_LABEL[r.action] || r.action}</td>
                    <td className={WS_TD}>{r.duty ? dutyLabel(r.duty) : '—'}</td>
                    <td className={WS_TD}>
                      {r.level ? LEVEL_COLUMNS.find((c) => c.level === r.level)?.label ?? r.level
                        : r.user_id ? nameOf(r.user_id)
                          : r.team_id ? `Team ${teamName.get(r.team_id) ?? ''}` : '—'}
                    </td>
                    <td className={cn(WS_TD, 'border-r-0')}>{r.reason || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      <Dialog open={copyOpen} onOpenChange={setCopyOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy from person</DialogTitle>
            <DialogDescription>Give one person what another holds. Their level is not changed; grants you cannot hand on are skipped and named.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Copy from</Label>
              <Select value={copyFrom} onValueChange={setCopyFrom}>
                <SelectTrigger className={WS_CONTROL}><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{personOptions}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">To</Label>
              <Select value={copyTo} onValueChange={setCopyTo}>
                <SelectTrigger className={WS_CONTROL}><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{personOptions}</SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={copyRole} onCheckedChange={(v) => setCopyRole(v === true)} />Their role (employees only)</label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={copyExtras} onCheckedChange={(v) => setCopyExtras(v === true)} />Their extra permissions, added to the person's own (employees only)</label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={copyGrants} onCheckedChange={(v) => setCopyGrants(v === true)} />Their live grants, with the same teams and end dates</label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCopyOpen(false)}>Cancel</Button>
            <Button onClick={() => void runCopy()} disabled={busy === 'copy' || !copyFrom || !copyTo}>
              {busy === 'copy' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!teamDraft} onOpenChange={(o) => { if (!o) openTeam(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{teamDraft?.id ? 'Edit team' : 'New team'}</DialogTitle>
            <DialogDescription>Tick its people and its clients.</DialogDescription>
          </DialogHeader>
          {teamDraft && (
            <div className="space-y-3">
              <ChangedElsewhere clash={teamLive.clash} what="This team" onLatest={teamLive.takeLatest} onKeep={teamLive.keepMine} fieldName={(k) => (k === 'name' ? 'name' : null)} />
              <div>
                <Label className="text-xs">Name</Label>
                <Input className={WS_CONTROL} value={teamDraft.name} onChange={(e) => setTeamDraft({ ...teamDraft, name: e.target.value })} />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center gap-1 text-xs font-medium"><Users className="h-3.5 w-3.5" />Members ({teamDraft.members.size})</div>
                  <div className="max-h-72 space-y-1 overflow-auto rounded border p-2">
                    {people.map((p) => (
                      <label key={p.user_id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={teamDraft.members.has(p.user_id)}
                          onCheckedChange={(v) => {
                            const s = new Set(teamDraft.members);
                            if (v === true) s.add(p.user_id); else s.delete(p.user_id);
                            setTeamDraft({ ...teamDraft, members: s });
                          }}
                        />
                        {p.first_name}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-xs font-medium">Clients ({teamDraft.clients.size})</div>
                  <Input className={cn(WS_CONTROL, 'mb-1')} placeholder="Find a client" value={clientQuery} onChange={(e) => setClientQuery(e.target.value)} />
                  <div className="max-h-64 space-y-1 overflow-auto rounded border p-2">
                    {clients
                      .filter((c) => !clientQuery.trim() || c.name.toLowerCase().includes(clientQuery.trim().toLowerCase()) || (c.gstin || '').toLowerCase().includes(clientQuery.trim().toLowerCase()))
                      .map((c) => (
                        <label key={c.id} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={teamDraft.clients.has(c.id)}
                            onCheckedChange={(v) => {
                              const s = new Set(teamDraft.clients);
                              if (v === true) s.add(c.id); else s.delete(c.id);
                              setTeamDraft({ ...teamDraft, clients: s });
                            }}
                          />
                          <span className="truncate">{c.name}</span>
                          {c.gstin && <span className="text-xs text-muted-foreground">{c.gstin}</span>}
                        </label>
                      ))}
                  </div>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => openTeam(null)}>Cancel</Button>
            <Button onClick={() => void saveTeam()} disabled={busy === 'team'}>
              {busy === 'team' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save team
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default RolesDutiesTab;

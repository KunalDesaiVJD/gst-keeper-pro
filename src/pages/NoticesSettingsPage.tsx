// Notices · Settings (the firm's request of 8 October 2026): which clients'
// litigation the firm handles, and the clients whose GST portal login the
// portal refused, for the team to fix. A client switched off leaves every task,
// list, count and alert of the module and is not synced for notices; back on,
// everything returns (migration 20261010100000). A password issue is set by the
// extension, skipped by every sync, and cleared when the user ID or password is
// changed in Edit Client (or here, once fixed on the portal).
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, KeyRound } from 'lucide-react';
import { excludeCase, loadExcludedCases, TRACKS, trackDef, type ExcludedCase, type Track } from '@/lib/noticeCases';
import { canManageNoticeTypes } from '@/lib/noticeTypes';
import { OfficersPanel } from '@/components/notices/OfficersPanel';
import { HolidaysPanel, LawRulesPanel } from '@/components/notices/LawRulesPanels';
import { supabase } from '@/integrations/supabase/client';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { InfoTip, Panel } from '@/components/notices/ui/Panel';
import { TableCard } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { FilterPill } from '@/components/notices/FilterPill';
import { WS_BTN, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR } from '@/components/workspace/theme';
import { useAuth } from '@/contexts/AuthContext';
import { fmtAgo } from '@/lib/noticeFormat';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import { NoticesSettingsPhone } from '@/pages/phone/notices/MorePhone';

export interface ClientSetting {
  id: string;
  name: string;
  gstin: string;
  gst_user_id: string | null;
  notices_handled: boolean;
  notices_sync_excluded: boolean;
  inactive_at_hand: boolean;
  open_notices: number;
  portal_login_issue: string | null;
  portal_login_issue_message: string | null;
  portal_login_issue_at: string | null;
}

export const LOGIN_ISSUE: Record<string, string> = {
  wrong_password: 'Wrong user ID or password',
  account_locked: 'Account locked on the portal',
  password_expired: 'Password expired',
  password_change_required: 'Portal asks for a new password',
};

const TRACK_SHORT: Record<Track, string> = { litigation: 'Demands', refund: 'Refunds', registration: 'Regn.', other: 'Other' };

export function useClientSettings() {
  return useQuery({
    queryKey: ['notices-client-settings'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('notices_client_settings');
      if (error) throw error;
      return (data ?? []) as ClientSetting[];
    },
  });
}

// Per client, the kinds of work the firm does (clients.notices_tracks_off, migration 20261013110000).
function useTracksOff() {
  return useQuery({
    queryKey: ['notices-client-tracks'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, notices_tracks_off');
      if (error) throw error;
      return new Map((data ?? []).map((c) => [c.id as string, (c.notices_tracks_off ?? []) as string[]]));
    },
  });
}

/** The board's section number before a card title. */
const SectionNo: React.FC<{ n: number }> = ({ n }) => (
  <span aria-hidden className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{n}</span>
);

const NoticesSettingsDesktop: React.FC = () => {
  const { canAddEditClients } = useAuth();
  const canEdit = canAddEditClients();
  const qc = useQueryClient();
  const q = useClientSettings();
  const tracks = useTracksOff();
  const { user, can } = useAuth();
  const excluded = useQuery({ queryKey: ['notice-cases-excluded'], queryFn: loadExcludedCases });
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'on' | 'off'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const rows = q.data ?? [];
  const issues = rows.filter((r) => r.portal_login_issue);
  const handledCount = rows.filter((r) => r.notices_handled).length;
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return rows.filter((r) => (show === 'all' || (show === 'on') === r.notices_handled)
      && (!s || r.name.toLowerCase().includes(s) || (r.gstin ?? '').toLowerCase().includes(s)));
  }, [rows, search, show]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notices-client-settings'] });
    qc.invalidateQueries({ queryKey: ['notices-command-centre'] });
    qc.invalidateQueries({ queryKey: ['notice-facts'] });
  };
  const setHandled = async (ids: string[], handled: boolean) => {
    if (!ids.length) return;
    setBusy(true);
    const { error } = await supabase.rpc('notices_clients_handled_set', { p_client_ids: ids, p_handled: handled });
    setBusy(false);
    if (error) { toast.error(`Could not save: ${error.message}`); return; }
    toast.success(`${ids.length === 1 ? 'Client' : `${ids.length} clients`} ${handled ? 'handled again: back in every list and sync' : 'switched off: left out of every task, list and sync'}.`);
    setPicked(new Set());
    refresh();
  };
  const setTrack = async (ids: string[], track: Track, handled: boolean) => {
    setBusy(true);
    const { error } = await supabase.rpc('notices_client_tracks_set', { p_client_ids: ids, p_track: track, p_handled: handled });
    setBusy(false);
    if (error) { toast.error(`Could not save: ${error.message}`); return; }
    toast.success(`${trackDef(track).label}: ${handled ? 'handled' : 'not handled, left out of every list'} for ${ids.length === 1 ? 'the client' : `${ids.length} clients`}.`);
    qc.invalidateQueries({ queryKey: ['notices-client-tracks'] });
    qc.invalidateQueries({ queryKey: ['notice-case-counts'] });
    qc.invalidateQueries({ queryKey: ['notice-cases'] });
    refresh();
  };
  const bringBack = async (c: ExcludedCase) => {
    if (!user) return;
    try {
      await excludeCase(c.client_id, c.case_key, false, null, { id: user.id, firstName: user.firstName });
      toast.success(`${c.client_name}: the case is back in the lists.`);
      qc.invalidateQueries({ queryKey: ['notice-cases-excluded'] });
      qc.invalidateQueries({ queryKey: ['notice-case-counts'] });
      refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  };
  const markFixed = async (r: ClientSetting) => {
    const { error } = await supabase.rpc('client_login_issue_set', { p_client_id: r.id, p_reason: null, p_message: null });
    if (error) { toast.error(`Could not save: ${error.message}`); return; }
    toast.success(`${r.name} will be synced again.`);
    refresh();
  };
  const allShownPicked = shown.length > 0 && shown.every((r) => picked.has(r.id));
  const toggleAll = () => setPicked(allShownPicked ? new Set() : new Set(shown.map((r) => r.id)));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <NoticesShell section="Settings">
      <div className="space-y-3">
        {/* 1 · v3: a numbered table card; the issue as a red badge, Change password and a Mark fixed icon per row. */}
        <TableCard
          title={<><SectionNo n={1} />Portal password issues<InfoTip>The GST portal refused these clients' saved login. Every sync skips them until the password is fixed: change it in Edit Client (that clears the issue by itself), or press Fixed once it is corrected on the portal.</InfoTip></>}
          count={issues.length}
          description={issues.length ? `${issues.length === 1 ? '1 client' : `${issues.length} clients`} · syncs skip them until the password is changed` : undefined}
          bodyClassName={issues.length ? 'px-0 pb-0' : undefined}
        >
          {q.isLoading ? <Skeleton className="h-16 w-full" />
            : issues.length === 0 ? <p className="text-sm text-muted-foreground">No client has a password issue. Every client with credentials is synced.</p>
            : (
              <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
                <table className={WS_TABLE}>
                  <thead><tr>
                    <th scope="col" className={cn(WS_TH, 'left-0 z-20')}>Client</th>
                    <th scope="col" className={WS_TH}>Issue</th>
                    <th scope="col" className={WS_TH}>The portal said</th>
                    <th scope="col" className={WS_TH}>Since</th>
                    <th scope="col" className={cn(WS_TH, 'text-right')}><span className="sr-only">Actions</span></th>
                  </tr></thead>
                  <tbody>
                    {issues.map((r) => (
                      <tr key={r.id} className={WS_TR}>
                        <td className={cn(WS_TD, 'sticky left-0 z-[1] bg-card')}><div className="text-sm font-medium">{r.name}</div><div className="font-mono text-[11px] text-muted-foreground">{r.gstin} · {r.gst_user_id ?? 'no user ID'}</div></td>
                        <td className={WS_TD}><Badge variant="destructive" className="whitespace-nowrap text-[11px]">{LOGIN_ISSUE[r.portal_login_issue ?? ''] ?? r.portal_login_issue}</Badge></td>
                        <td className={cn(WS_TD, 'max-w-[26rem] text-xs')}>{r.portal_login_issue_message ?? '—'}</td>
                        <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmtAgo(r.portal_login_issue_at)}</td>
                        <td className={cn(WS_TD, 'whitespace-nowrap')}>
                          {canEdit && (
                            <div className="flex items-center justify-end gap-1">
                              <Button asChild size="sm" variant="outline" className={WS_BTN}><Link to={`/edit-client/${r.id}`}><KeyRound className="h-3.5 w-3.5" aria-hidden /> Change password</Link></Button>
                              <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => markFixed(r)} aria-label={`Mark ${r.name} fixed`} title="Fixed: corrected on the portal">
                                <Check className="h-4 w-4" aria-hidden />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </TableCard>

        {/* 2 · v3: search, filter and the selection's actions in the card header. */}
        <TableCard
          title={<><SectionNo n={2} />Applicability<InfoTip>The same switch as Notices &amp; Litigation under Clients → Services and Edit Client → Services: a change here shows there and the other way round. Switched off: the client's notices leave the command centre, the work queue, every list, report and alert, and the notices sync skips the client. Switch it back on and everything returns, with nothing lost.</InfoTip></>}
          description={`Clients we handle and which kinds · ${handledCount} of ${rows.length}`}
          search={{ value: search, onChange: setSearch, placeholder: 'Client or GSTIN', width: 240 }}
          filters={<FilterPill label="Show" allLabel="All" value={show} onChange={(v) => setShow((v as 'on' | 'off') || 'all')} options={[]}
            extraOptions={[{ value: 'on', label: 'Handled' }, { value: 'off', label: 'Not handled' }]} />}
          actions={canEdit && picked.size > 0 ? (
            <>
              <span className="text-xs text-muted-foreground">{picked.size} selected</span>
              <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={() => setHandled([...picked], true)}>Handle</Button>
              <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={() => setHandled([...picked], false)}>Switch off</Button>
            </>
          ) : undefined}
          bodyClassName="px-0 pb-0"
          footer={!q.isLoading && !q.isLoadingError ? (
            <>Showing {shown.length.toLocaleString('en-IN')} of {rows.length.toLocaleString('en-IN')} · a client we do not handle leaves every notice list and tile.
              {!canEdit && ' Changing these needs the permission to add and edit clients.'}</>
          ) : undefined}
        >
          {q.isLoading ? <div className="px-4 pb-4"><Skeleton className="h-64 w-full" /></div> : q.isLoadingError ? <p className="px-4 pb-4 text-sm text-destructive-strong">Could not load the clients: {(q.error as Error).message}</p> : (
            <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh] rounded-none border-x-0 border-b-0')}>
              <table className={WS_TABLE}>
                <thead><tr>
                  {canEdit && <th scope="col" className={cn(WS_TH, 'w-8')}><Checkbox checked={allShownPicked} onCheckedChange={toggleAll} aria-label="Select every client shown" /></th>}
                  <th scope="col" className={WS_TH}>Client</th>
                  <th scope="col" className={cn(WS_TH, 'text-right')}>Open notices</th>
                  <th scope="col" className={WS_TH}>Notes</th>
                  <th scope="col" className={WS_TH}>Kinds we handle</th>
                  <th scope="col" className={cn(WS_TH, 'text-right')}>We handle it</th>
                </tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className={cn(WS_TR, !r.notices_handled && 'opacity-70')}>
                      {canEdit && <td className={WS_TD}><Checkbox checked={picked.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} /></td>}
                      <td className={WS_TD}><div className="text-sm font-medium">{r.name}</div><div className="font-mono text-[11px] text-muted-foreground">{r.gstin}</div></td>
                      <td className={WS_TD_NUM}>
                        {r.notices_handled && r.open_notices > 0
                          ? <Link to={`/notices-all?client=${r.id}`} className="text-primary underline underline-offset-2">{r.open_notices.toLocaleString('en-IN')}</Link>
                          : r.open_notices.toLocaleString('en-IN')}
                      </td>
                      <td className={cn(WS_TD, 'text-xs text-muted-foreground')}>
                        {[!r.gst_user_id && 'no portal user ID', r.inactive_at_hand && 'inactive', r.portal_login_issue && (LOGIN_ISSUE[r.portal_login_issue] ?? 'password issue'),
                          r.notices_handled && r.notices_sync_excluded && 'not synced'].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className={WS_TD}>
                        <div className="flex flex-nowrap gap-1">
                          {TRACKS.map((t) => {
                            const on = !(tracks.data?.get(r.id) ?? []).includes(t.key);
                            const lit = on && r.notices_handled;
                            return (
                              <button key={t.key} type="button" disabled={!canEdit || busy || !r.notices_handled} aria-pressed={on}
                                onClick={() => setTrack([r.id], t.key, !on)} title={`${t.label}: ${on ? 'handled by the firm; click if someone else handles them' : 'not handled, left out of every list'}`}
                                className={cn('inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50',
                                  lit ? 'border-primary/40 bg-primary/10 font-semibold text-primary' : 'text-muted-foreground line-through')}>
                                {lit && <Check className="h-3 w-3" aria-hidden />}{TRACK_SHORT[t.key]}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td className={cn(WS_TD, 'text-right')}>
                        <Switch checked={r.notices_handled} disabled={!canEdit || busy} onCheckedChange={(v) => setHandled([r.id], v)}
                          aria-label={`We handle ${r.name}'s litigation`} />
                      </td>
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={6} className={cn(WS_TD, 'text-center text-sm text-muted-foreground')}>No client matches.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </TableCard>

        <OfficersPanel canEdit={canEdit || canManageNoticeTypes(can)} />

        <LawRulesPanel />
        <HolidaysPanel />

        <Panel title={`Hidden cases and notices · ${excluded.data?.length ?? 0}`}
          info="Cases a Firm Admin or GST manager marked as handled elsewhere (case page), and single notices marked Not required (notice page, More). They are in no list, count or e-mail; a hidden case also hides notices that arrive in it later.">
          {excluded.isLoading ? <Skeleton className="h-12 w-full" />
            : !excluded.data?.length ? <p className="text-sm text-muted-foreground">Nothing hidden.</p>
            : (
              <ul className="divide-y">
                {excluded.data.map((c) => (
                  <li key={`${c.client_id}:${c.case_key}`} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{c.client_name} <span className="font-mono text-[11px] font-normal text-muted-foreground">{c.case_key.startsWith('N:') ? '' : c.case_key}</span></div>
                      <div className="text-xs text-muted-foreground">{c.single_notices ? `Notice ${c.references ?? ''} only · ` : ''}{c.forms ?? 'Notice'} · {c.notices} notice{c.notices === 1 ? '' : 's'} · {c.excluded_reason ?? 'Handled elsewhere'}{c.excluded_by_name ? ` · by ${c.excluded_by_name}` : ''}</div>
                    </div>
                    {canManageNoticeTypes(can) && <Button size="sm" variant="outline" className={WS_BTN} onClick={() => bringBack(c)}>Bring back</Button>}
                  </li>
                ))}
              </ul>
            )}
        </Panel>
      </div>
    </NoticesShell>
  );
};

const NoticesSettingsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <NoticesSettingsPhone /> : <NoticesSettingsDesktop />;
};

export default NoticesSettingsPage;

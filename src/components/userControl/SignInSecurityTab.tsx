import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Download, FileText, KeyRound, Loader2, LogOut, MonitorSmartphone, RefreshCw, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Note, SectionCard } from '@/components/gstr9/ui';
import { KpiStrip, TableCard } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import {
  WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import {
  ACTIVITY_EVENT_LABEL, DEFAULT_IDLE_MINUTES, browserLabel, endUserSession, loadActivity, loadSecurityOverview,
  liveSessionText, resetAuthenticator, setClientTotpRequired, setSigninPlaces, type ActivityFilter, type ActivityRow, type SecurityOverviewRow,
} from '@/lib/authSession';
import { renderReportToExcel, type ReportTable, type RowTone } from '@/utils/allClientsReports';
import { renderReportToPdf } from '@/utils/closingBalanceReportsPdf';
import ExtensionDevicesCard from './ExtensionDevicesCard';
import TrustedDevicesCard from './TrustedDevicesCard';
import { useDevice } from '@/lib/device';
import SignInSecurityPhone from '@/pages/phone/admin/SignInSecurityPhone';
import { useLiveChanges } from '@/lib/live/useLive';
import { PasskeyManager } from '@/components/auth/PasskeyManager';

/**
 * Settings → User Control → Sign-in security (GST Manager / Firm Admin).
 *
 * Who has an authenticator, who is signed in now and from where, and every
 * sign-in event (migration 20261206100000_login_security.sql, read through
 * src/lib/authSession.ts). Resetting an authenticator or ending a sign-in is
 * checked by the database: a GST Manager cannot do it for another GST Manager
 * or the Firm Admin, and the refusal is shown as it comes.
 */

const PAGE = 200;
const ALL = '__all__';
const TZ = 'Asia/Kolkata';

const LEVEL_LABEL: Record<string, string> = { firm_admin: 'Firm Admin', gst_manager: 'GST Manager', employee: 'Employee' };
const LEVEL_RANK: Record<string, number> = { firm_admin: 3, gst_manager: 2, employee: 1 };
const BAD_EVENTS = new Set(['login_failed', 'login_blocked', 'totp_failed', 'unlock_failed']);

const dtFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
});
const dFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });
const tFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true });

/** "06 Dec 2026, 10:15:04 am" in IST. */
const fmtDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = Object.fromEntries(dtFmt.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}:${parts.second} ${String(parts.dayPeriod || '').toLowerCase()}`;
};
const fmtDate = (iso: string | null | undefined): string => (iso ? dFmt.format(new Date(iso)) : '');
/** Time only when today (IST), else date and time. */
const fmtWhen = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return dFmt.format(d) === dFmt.format(new Date()) ? tFmt.format(d) : `${dFmt.format(d)}, ${tFmt.format(d)}`;
};

/** A date input's yyyy-mm-dd as the start of that day in IST (plus `days`), ISO. */
const istDayStart = (ymd: string, days = 0): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days) - 330 * 60 * 1000;
  return new Date(utc).toISOString();
};

type Person = SecurityOverviewRow & { level: string };

/** 'Phone' / 'Desktop' for a session's or an event's device class (19 Dec 2026), '' when unknown. */
export const deviceClassLabel = (cls: string | null | undefined): string =>
  cls === 'phone' ? 'Phone' : cls === 'desktop' ? 'Desktop' : '';

/** The choices for how many computers a person may use at a time. */
const PLACES = [1, 2, 3, 4, 5];
const placesLabel = (n: number): string => (n === 1 ? '1 computer' : `${n} computers`);

/** A browser label with the device class: "Chrome on Android · Phone". */
const browserWithClass = (ua: string | null | undefined, cls: string | null | undefined): string =>
  [browserLabel(ua), deviceClassLabel(cls)].filter(Boolean).join(' · ');

export const authenticatorText = (r: SecurityOverviewRow): string =>
  r.totp_enabled_at ? `Set up on ${fmtDate(r.totp_enabled_at)}` : r.totp_pending ? 'Waiting for first code' : 'Not set up';

const SignInSecurityTab: React.FC = () => {
  const { user, can, canExportData } = useAuth();
  const confirm = useConfirm();
  const mayRequireTotp = can('require_client_totp');
  const maySetPlaces = can('set_signin_places');
  const { isPhoneLayout } = useDevice();

  const [loading, setLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [clientTotp, setClientTotp] = useState<boolean | null>(null);
  const [idleMinutes, setIdleMinutes] = useState<number>(DEFAULT_IDLE_MINUTES);
  const [busy, setBusy] = useState<string | null>(null);
  // The person whose number of computers is being set (desktop dialog), and the number picked.
  const [placesFor, setPlacesFor] = useState<Person | null>(null);
  const [placesPick, setPlacesPick] = useState(1);

  const [personF, setPersonF] = useState(ALL);
  const [eventF, setEventF] = useState(ALL);
  const [ipF, setIpF] = useState('');
  const [fromF, setFromF] = useState('');
  const [toF, setToF] = useState('');
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [actLoading, setActLoading] = useState(false);
  const [more, setMore] = useState(false);
  // Staff table: search, Level / Authenticator filters and the tile in force.
  const [staffQ, setStaffQ] = useState('');
  const [levelF, setLevelF] = useState(ALL);
  const [totpF, setTotpF] = useState<'all' | 'on' | 'off'>('all');
  const [tile, setTile] = useState<string | null>(null);

  const filter = useMemo<ActivityFilter>(() => ({
    userId: personF === ALL ? null : personF,
    event: eventF === ALL ? null : eventF,
    ip: ipF.trim() || null,
    from: fromF ? istDayStart(fromF) : null,
    to: toF ? istDayStart(toF, 1) : null,
  }), [personF, eventF, ipF, fromF, toF]);

  // `quiet`: another person's change; a failed read is thrown so it is tried again.
  const loadOverview = useCallback(async (quiet = false) => {
    try {
      const rows = await loadSecurityOverview();
      // One row a person: someone holding two levels shows the higher.
      const byId = new Map<string, Person>();
      (rows || []).forEach((r) => {
        const prev = byId.get(r.user_id);
        if (!prev || (LEVEL_RANK[r.role] || 0) > (LEVEL_RANK[prev.level] || 0)) byId.set(r.user_id, { ...r, level: r.role });
      });
      setPeople([...byId.values()]);
      setOverviewError(null);
    } catch (e) {
      if (quiet) throw e;
      setOverviewError(e instanceof Error ? e.message : String(e));
    }
    const { data, error } = await supabase
      .from('auth_security_settings' as never).select('client_totp_required, idle_lock_minutes').eq('id' as never, 1 as never).maybeSingle();
    if (quiet && error) throw error;
    if (!error && data) {
      const s = data as { client_totp_required?: boolean; idle_lock_minutes?: number };
      setClientTotp(!!s.client_totp_required);
      const m = Number(s.idle_lock_minutes);
      setIdleMinutes(Number.isFinite(m) && m > 0 ? m : DEFAULT_IDLE_MINUTES);
    }
  }, []);

  const loadLog = useCallback(async (f: ActivityFilter, after?: ActivityRow | null) => {
    setActLoading(true);
    try {
      const rows = await loadActivity(f, after ? { at: after.at, id: after.id } : null, PAGE) || [];
      setActivity((prev) => (after ? [...prev, ...rows] : rows));
      setMore(rows.length === PAGE);
    } catch (e) {
      toast.error('Could not load the sign-in activity: ' + (e instanceof Error ? e.message : String(e)));
      if (!after) setActivity([]);
      setMore(false);
    } finally {
      setActLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => { await loadOverview(); setLoading(false); })();
  }, [loadOverview]);

  // Sign-ins themselves are private and not announced; people, levels and the settings are.
  useLiveChanges(['auth_security_settings', 'auth_session_places', 'user_roles', 'profiles'], { minGapMs: 10000 }, () => loadOverview(true));

  // The log follows the filters (the IP box after a short pause).
  useEffect(() => {
    const t = setTimeout(() => { void loadLog(filter); }, 300);
    return () => clearTimeout(t);
  }, [filter, loadLog]);

  const refresh = async () => { await Promise.all([loadOverview(), loadLog(filter)]); };

  const onReset = async (p: Person) => {
    const ok = await confirm({
      title: `Reset ${p.first_name}'s authenticator?`,
      description: 'Use this when the phone is lost or changed. Their sign-in ends now, and at the next sign-in they scan a new QR code with the authenticator app.',
      confirmText: 'Reset authenticator',
      destructive: true,
    });
    if (!ok) return;
    setBusy(p.user_id + ':reset');
    try {
      await resetAuthenticator(p.user_id);
      toast.success(`${p.first_name}'s authenticator was reset. They set it up again at their next sign-in.`);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onEnd = async (p: Person) => {
    const ok = await confirm({
      title: `End ${p.first_name}'s sign-in?`,
      description: 'They are logged out on every screen they have open and must sign in again with their password and authenticator code.',
      confirmText: 'End sign-in',
      destructive: true,
    });
    if (!ok) return;
    setBusy(p.user_id + ':end');
    try {
      await endUserSession(p.user_id);
      toast.success(`${p.first_name} was logged out.`);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onPlaces = async (p: Person, max: number) => {
    const drop = Number(p.live_computers || 0) - max;
    if (drop > 0) {
      const ok = await confirm({
        title: `Allow ${p.first_name} ${placesLabel(max)} at a time?`,
        description: `${p.first_name} is signed in on ${placesLabel(Number(p.live_computers))} now. ${drop === 1 ? 'The one' : `The ${drop}`} used longest ago will be logged out.`,
        confirmText: 'Save and log out',
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(p.user_id + ':places');
    try {
      const ended = Number(await setSigninPlaces(p.user_id, max)) || 0;
      setPlacesFor(null);
      toast.success(`${p.first_name} may now be signed in on ${placesLabel(max)} at a time.${ended ? ` Logged out on ${ended}.` : ''}`);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onClientTotp = async (on: boolean) => {
    const before = clientTotp;
    setClientTotp(on);
    try {
      await setClientTotpRequired(on);
      toast.success(on ? 'Clients now set up an authenticator at their next sign-in.' : 'Clients sign in with their password only.');
      void loadLog(filter);
    } catch (e) {
      setClientTotp(before);
      toast.error('Not saved: ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const eventLabel = (ev: string) =>
    ev === 'idle_lock' ? `Screen locked (${idleMinutes} minutes idle)` : ACTIVITY_EVENT_LABEL[ev] || ev;
  const personName = (r: ActivityRow) => r.display_name || r.identifier || '';

  const live = people.filter((p) => p.session_started_at);
  const withTotp = people.filter((p) => p.totp_enabled_at).length;
  const failed24 = people.reduce((s, p) => s + Number(p.failed_24h || 0), 0);

  // ── Export: the loaded activity, with the staff overview as a second sheet.
  const exportTable = (): ReportTable => {
    const who = personF === ALL ? 'Everyone' : people.find((p) => p.user_id === personF)?.first_name || 'One person';
    const parts = [
      `Person: ${who}`,
      `Event: ${eventF === ALL ? 'All events' : eventLabel(eventF)}`,
      ...(ipF.trim() ? [`IP address: ${ipF.trim()}`] : []),
      `From: ${fromF ? fmtDate(istDayStart(fromF)) : 'Start'}`,
      `To: ${toF ? fmtDate(istDayStart(toF)) : 'Today'}`,
      `Events: ${activity.length}${more ? ' (more not loaded)' : ''}`,
      `Times: IST`,
    ];
    const staffRows = people.map((p) => [
      p.first_name,
      p.email,
      LEVEL_LABEL[p.level] || p.level,
      authenticatorText(p),
      p.session_started_at ? 'Yes' : 'No',
      fmtDateTime(p.session_started_at),
      fmtDateTime(p.session_last_seen_at),
      p.session_ip || '',
      browserWithClass(p.session_user_agent, p.session_device_class) + (Number(p.live_sessions || 0) > 1 ? ` (${liveSessionText(p)})` : ''),
      fmtDateTime(p.last_login_at),
      p.last_login_ip || '',
      Number(p.failed_24h || 0),
      Number(p.max_computers || 1),
    ]);
    const staffTones: (RowTone | null)[] = people.map((p) => (p.totp_enabled_at ? 'good' : p.totp_pending ? 'warn' : 'bad'));
    return {
      title: 'Sign-in security: activity log',
      subtitle: parts.join(' | '),
      headers: ['Time (IST)', 'Person', 'Kind', 'Event', 'IP address', 'Browser · device', 'Detail', 'User agent'],
      rows: activity.map((r) => [
        fmtDateTime(r.at), personName(r), r.user_kind === 'client' ? 'Client' : r.user_kind === 'staff' ? 'Staff' : '',
        eventLabel(r.event), r.ip || '', browserWithClass(r.user_agent, r.device_class), r.detail || '', r.user_agent || '',
      ]),
      rowTones: activity.map((r) => (BAD_EVENTS.has(r.event) ? 'bad' : null)),
      toneColumn: 3,
      pdfColumns: [0, 1, 2, 3, 4, 5, 6],
      sheetName: 'Activity',
      fileNameBase: `Sign-in security ${new Date().toLocaleDateString('en-CA', { timeZone: TZ })}`,
      columnWidths: [24, 26, 9, 34, 18, 24, 40, 60],
      kpis: [
        { label: 'Staff', value: people.length },
        { label: 'Authenticator set up', value: `${withTotp} / ${people.length}`, tone: withTotp === people.length ? 'good' : 'warn' },
        { label: 'Signed in now', value: live.length, tone: 'info' },
        { label: 'Failed attempts, last 24 h', value: failed24, tone: failed24 ? 'bad' : 'good' },
        { label: 'Clients need an authenticator', value: clientTotp == null ? 'Unknown' : clientTotp ? 'Yes' : 'No' },
        { label: 'Screen lock after', value: `${idleMinutes} minutes` },
      ],
      extraSheets: [{
        name: 'Staff',
        title: 'Staff: authenticator and sign-in',
        headers: ['Name', 'E-mail', 'Level', 'Authenticator', 'Signed in now', 'Since (IST)', 'Last seen (IST)', 'IP address', 'Browser · device', 'Last sign-in (IST)', 'Last sign-in IP', 'Failed 24 h', 'Computers allowed'],
        rows: staffRows,
        rowTones: staffTones,
        toneColumn: 3,
        pdfColumns: [0, 2, 3, 4, 5, 7, 8, 9, 11, 12],
        columnWidths: [24, 30, 14, 26, 12, 24, 24, 18, 24, 24, 18, 11, 12],
      }],
    };
  };

  const doExport = (kind: 'excel' | 'pdf') => {
    const t = exportTable();
    const run = kind === 'excel' ? renderReportToExcel(t) : renderReportToPdf(t);
    void run.catch((e) => toast.error(`${kind === 'excel' ? 'Excel' : 'PDF'} not written: ` + (e instanceof Error ? e.message : String(e))));
  };

  if (loading) {
    return <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  if (overviewError) {
    return (
      <Note tone="warn">
        Sign-in security could not be read: {overviewError} If this persists, sign out and sign in again
        (the security upgrade of 6 Dec 2026 needs a fresh sign-in).
      </Note>
    );
  }

  if (isPhoneLayout) {
    return (
      <SignInSecurityPhone
        people={people} selfId={user?.id ?? null}
        activity={activity} actLoading={actLoading} more={more}
        onMore={() => void loadLog(filter, activity[activity.length - 1])}
        idleMinutes={idleMinutes} clientTotp={clientTotp} mayRequireTotp={mayRequireTotp}
        onClientTotp={(v) => void onClientTotp(v)}
        onReset={(p) => void onReset(p)} onEnd={(p) => void onEnd(p)} busy={busy}
        maySetPlaces={maySetPlaces} onPlaces={(p, n) => void onPlaces(p, n)}
        canExport={canExportData()} onExport={doExport}
        devices={<><TrustedDevicesCard /><ExtensionDevicesCard /></>}
      />
    );
  }

  const sq = staffQ.trim().toLowerCase();
  const shownPeople = people.filter((p) => {
    if (tile === 'nototp' && p.totp_enabled_at) return false;
    if (tile === 'live' && !p.session_started_at) return false;
    if (tile === 'failed' && !(Number(p.failed_24h) > 0)) return false;
    if (levelF !== ALL && p.level !== levelF) return false;
    if (totpF === 'on' && !p.totp_enabled_at) return false;
    if (totpF === 'off' && p.totp_enabled_at) return false;
    return !sq || [p.first_name, p.email, p.session_ip, p.last_login_ip].some((v) => (v || '').toLowerCase().includes(sq));
  });

  const filtersOn = personF !== ALL || eventF !== ALL || !!ipF.trim() || !!fromF || !!toF;

  return (
    <div className="space-y-3">
      {/* The tiles filter the staff table. */}
      <KpiStrip
        items={[
          { key: 'staff', label: 'Staff', value: people.length, hint: 'everyone who signs in' },
          {
            key: 'nototp', label: 'Authenticator set up', value: `${withTotp} of ${people.length}`,
            tone: withTotp === people.length ? 'ok' : 'warn',
            hint: withTotp < people.length ? 'the rest set it up at their next sign-in' : 'everyone',
          },
          { key: 'live', label: 'Signed in now', value: live.length, hint: 'usually one phone and one desktop each' },
          { key: 'failed', label: 'Failed attempts (24 h)', value: failed24, tone: failed24 ? 'error' : 'ok', hint: 'wrong password, code or unlock' },
        ]}
        activeKey={tile}
        onSelect={(k) => setTile(k === 'staff' ? null : k)}
      />

      <TableCard
        title="Staff"
        count={shownPeople.length === people.length ? people.length : `${shownPeople.length} of ${people.length}`}
        description="Password, then an authenticator code; one sign-in on a phone and one on a desktop at a time, unless a person is allowed more computers. Reset the authenticator when a phone is lost or changed. Only the Firm Admin does either for a GST Manager."
        search={{ value: staffQ, onChange: setStaffQ, placeholder: 'Search name or IP', width: 200 }}
        filters={(
          <>
            <Select value={levelF} onValueChange={setLevelF}>
              <SelectTrigger className="h-9 w-[150px] text-sm" aria-label="Filter by level"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Level: All</SelectItem>
                {Object.entries(LEVEL_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={totpF} onValueChange={(v) => setTotpF(v as typeof totpF)}>
              <SelectTrigger className="h-9 w-[180px] text-sm" aria-label="Filter by authenticator"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Authenticator: All</SelectItem>
                <SelectItem value="on">Set up</SelectItem>
                <SelectItem value="off">Not set up</SelectItem>
              </SelectContent>
            </Select>
          </>
        )}
        actions={(
          <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={() => void refresh()} disabled={actLoading}>
            <RefreshCw className={cn('h-3.5 w-3.5', actLoading && 'animate-spin')} /> Refresh
          </Button>
        )}
        bodyClassName="px-0 pb-0"
      >
        <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
          <table className={cn(WS_TABLE, 'min-w-[900px]')} aria-label="Staff sign-in security">
            <thead>
              <tr>
                <th className={cn(WS_TH, 'sticky left-0 z-20')}>Name</th>
                <th className={WS_TH}>Level</th>
                <th className={WS_TH}>Authenticator</th>
                <th className={WS_TH}>Signed in now</th>
                <th className={WS_TH}>Last sign-in</th>
                <th className={cn(WS_TH, 'text-right')}>Failed 24 h</th>
                <th className={cn(WS_TH, 'border-r-0 text-center')}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {shownPeople.length === 0 && (
                <tr className={WS_TR}><td className={cn(WS_TD, 'border-r-0 text-muted-foreground')} colSpan={7}>{people.length ? 'No one matches.' : 'No staff found.'}</td></tr>
              )}
              {shownPeople.map((p) => {
                const self = p.user_id === user?.id;
                const canReset = !busy && (!!p.totp_enabled_at || !!p.totp_pending);
                const canEnd = !busy && !!p.session_started_at && !self;
                return (
                  <tr key={p.user_id} className={WS_TR}>
                    <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card')}>
                      <span className="font-medium">{p.first_name}</span>
                      {self && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}
                      {p.email && <span className="block text-xs text-muted-foreground">{p.email}</span>}
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap')}>
                      <Badge variant={p.level === 'employee' ? 'secondary' : 'default'} className="text-[10px]">{LEVEL_LABEL[p.level] || p.level}</Badge>
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                      <Badge
                        variant={p.totp_enabled_at ? 'success' : p.totp_pending ? 'warning' : 'destructive'}
                        className="text-[10px] font-normal"
                      >
                        {authenticatorText(p)}
                      </Badge>
                    </td>
                    <td className={cn(WS_TD, 'text-xs')}>
                      {p.session_started_at ? (
                        <>
                          {liveSessionText(p) && <span className="block font-medium">{liveSessionText(p)}</span>}
                          <span className="block whitespace-nowrap">Since {fmtWhen(p.session_started_at)}, last seen {fmtWhen(p.session_last_seen_at)}</span>
                          <span className="block text-muted-foreground" title={p.session_user_agent || undefined}>
                            {[p.session_ip, browserLabel(p.session_user_agent)].filter(Boolean).join(' · ')}
                          </span>
                        </>
                      ) : <span className="text-muted-foreground">Not signed in</span>}
                      {Number(p.max_computers || 1) > 1 && (
                        <Badge variant="info" className="mt-0.5 text-[10px] font-normal">Up to {placesLabel(Number(p.max_computers))}</Badge>
                      )}
                    </td>
                    <td className={cn(WS_TD, 'text-xs')}>
                      {p.last_login_at ? (
                        <>
                          <span className="block whitespace-nowrap">{fmtWhen(p.last_login_at)}</span>
                          {p.last_login_ip && <span className="block text-muted-foreground">{p.last_login_ip}</span>}
                        </>
                      ) : <span className="text-muted-foreground">Never</span>}
                    </td>
                    <td className={cn(WS_TD_NUM, Number(p.failed_24h) > 0 && 'font-semibold text-destructive')}>{Number(p.failed_24h || 0)}</td>
                    <td className={cn(WS_TD, 'border-r-0 whitespace-nowrap py-0.5 text-center')}>
                      <div className="flex justify-center gap-0.5">
                        <Button
                          variant="ghost" size="icon" className="h-8 w-8"
                          disabled={!canReset}
                          title={!p.totp_enabled_at && !p.totp_pending ? 'No authenticator to reset' : 'Reset authenticator'}
                          aria-label={`Reset authenticator of ${p.first_name}`}
                          onClick={() => void onReset(p)}
                        >
                          {busy === p.user_id + ':reset' ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                        </Button>
                        <Button
                          variant="ghost" size="icon" className="h-8 w-8"
                          disabled={!canEnd}
                          title={self ? 'Use Sign out for your own sign-in' : !p.session_started_at ? 'Not signed in now' : 'End sign-in'}
                          aria-label={`End sign-in of ${p.first_name}`}
                          onClick={() => void onEnd(p)}
                        >
                          {busy === p.user_id + ':end' ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
                        </Button>
                        {maySetPlaces && (
                          <Button
                            variant="ghost" size="icon" className="h-8 w-8"
                            disabled={!!busy}
                            title="Computers at a time"
                            aria-label={`Computers at a time for ${p.first_name}`}
                            onClick={() => { setPlacesPick(Number(p.max_computers || 1)); setPlacesFor(p); }}
                          >
                            <MonitorSmartphone className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </TableCard>

      <Dialog open={!!placesFor} onOpenChange={(o) => { if (!o && !busy) setPlacesFor(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Computers at a time: {placesFor?.first_name}</DialogTitle>
            <DialogDescription>
              How many browsers or computers this person may stay signed in on together. When all are in use, a new sign-in
              ends the one used longest ago. A phone has its own place and is not counted.
            </DialogDescription>
          </DialogHeader>
          <Select value={String(placesPick)} onValueChange={(v) => setPlacesPick(Number(v))}>
            <SelectTrigger className="h-9 text-sm" aria-label="Computers at a time"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PLACES.map((n) => <SelectItem key={n} value={String(n)}>{placesLabel(n)}{n === 1 ? ' (the usual rule)' : ''}</SelectItem>)}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setPlacesFor(null)}>Cancel</Button>
            <Button
              size="sm" disabled={!!busy || !placesFor || placesPick === Number(placesFor.max_computers || 1)}
              onClick={() => { if (placesFor) void onPlaces(placesFor, placesPick); }}
            >
              {busy?.endsWith(':places') && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PasskeyManager all />

      <div className="grid items-start gap-3 xl:grid-cols-2">
        <TrustedDevicesCard />
        <ExtensionDevicesCard />
      </div>

      <SectionCard
        title="Sign-in activity"
        description="Every sign-in, failed attempt, code, lock and sign-out, staff and clients, newest first. Times are IST. Click an IP address to see everything from it."
        actions={canExportData() && (
          <>
            <Button variant="outline" size="sm" className={WS_BTN} disabled={!activity.length} onClick={() => doExport('excel')}>
              <Download className="h-3.5 w-3.5" /> Excel
            </Button>
            <Button variant="outline" size="sm" className={WS_BTN} disabled={!activity.length} onClick={() => doExport('pdf')}>
              <FileText className="h-3.5 w-3.5" /> PDF
            </Button>
          </>
        )}
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5">
            <div className={WS_FILTER_LABEL}>Person</div>
            <Select value={personF} onValueChange={setPersonF}>
              <SelectTrigger className={cn(WS_CONTROL, 'w-44')} aria-label="Person"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All</SelectItem>
                {people.map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.first_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-0.5">
            <div className={WS_FILTER_LABEL}>Event</div>
            <Select value={eventF} onValueChange={setEventF}>
              <SelectTrigger className={cn(WS_CONTROL, 'w-56')} aria-label="Event"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All events</SelectItem>
                {Object.keys(ACTIVITY_EVENT_LABEL).map((k) => <SelectItem key={k} value={k}>{eventLabel(k)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-0.5">
            <div className={WS_FILTER_LABEL}>IP address</div>
            <Input value={ipF} onChange={(e) => setIpF(e.target.value)} placeholder="Exact IP" className={cn(WS_CONTROL, 'w-40')} aria-label="IP address" />
          </div>
          <div className="space-y-0.5">
            <div className={WS_FILTER_LABEL}>From</div>
            <Input type="date" value={fromF} max={toF || undefined} onChange={(e) => setFromF(e.target.value)} className={cn(WS_CONTROL, 'w-36')} aria-label="From date" />
          </div>
          <div className="space-y-0.5">
            <div className={WS_FILTER_LABEL}>To</div>
            <Input type="date" value={toF} min={fromF || undefined} onChange={(e) => setToF(e.target.value)} className={cn(WS_CONTROL, 'w-36')} aria-label="To date" />
          </div>
          {filtersOn && (
            <Button
              variant="ghost" size="sm" className={WS_BTN}
              onClick={() => { setPersonF(ALL); setEventF(ALL); setIpF(''); setFromF(''); setToF(''); }}
            >
              <X className="h-3.5 w-3.5" /> Clear filters
            </Button>
          )}
          {actLoading && <Loader2 className="mb-2 h-4 w-4 animate-spin text-muted-foreground" />}
        </div>

        <div className={cn(WS_TABLE_WRAP, 'max-h-[560px] overflow-y-auto')}>
          <table className={WS_TABLE} aria-label="Sign-in activity">
            <thead>
              <tr>
                <th className={WS_TH}>Time</th>
                <th className={WS_TH}>Person</th>
                <th className={WS_TH}>Event</th>
                <th className={WS_TH}>IP address</th>
                <th className={WS_TH}>Browser</th>
                <th className={cn(WS_TH, 'border-r-0')}>Detail</th>
              </tr>
            </thead>
            <tbody>
              {!actLoading && activity.length === 0 && (
                <tr className={WS_TR}><td className={cn(WS_TD, 'border-r-0 text-muted-foreground')} colSpan={6}>No sign-in activity{filtersOn ? ' for these filters' : ' yet'}.</td></tr>
              )}
              {activity.map((r) => {
                const bad = BAD_EVENTS.has(r.event);
                return (
                  <tr key={r.id} className={WS_TR}>
                    <td className={cn(WS_TD, 'whitespace-nowrap text-xs tabular-nums')}>{fmtDateTime(r.at)}</td>
                    <td className={WS_TD}>
                      {personName(r)}
                      {r.user_kind === 'client' && <Badge variant="info" className="ml-1.5 text-[10px] font-normal">client</Badge>}
                    </td>
                    <td className={cn(WS_TD, bad && 'font-medium text-destructive')}>{eventLabel(r.event)}</td>
                    <td className={cn(WS_TD, 'whitespace-nowrap font-mono text-xs')}>
                      {r.ip ? (
                        <button type="button" className="text-primary underline-offset-2 hover:underline" title="Show everything from this IP" onClick={() => setIpF(r.ip || '')}>
                          {r.ip}
                        </button>
                      ) : ''}
                    </td>
                    <td className={cn(WS_TD, 'whitespace-nowrap text-xs')} title={r.user_agent || undefined}>{browserWithClass(r.user_agent, r.device_class)}</td>
                    <td className={cn(WS_TD, 'border-r-0 text-xs text-muted-foreground')}>{r.detail || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{activity.length} event{activity.length === 1 ? '' : 's'} shown</span>
          {more && (
            <Button variant="outline" size="sm" className={WS_BTN} disabled={actLoading} onClick={() => void loadLog(filter, activity[activity.length - 1])}>
              {actLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Load more
            </Button>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Clients and screen lock" description="Clients sign in to their portal with their GSTIN or User ID and password.">
        <label className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <Switch
            checked={!!clientTotp}
            disabled={!mayRequireTotp || clientTotp == null}
            onCheckedChange={(v) => void onClientTotp(v)}
            aria-label="Clients must use an authenticator too"
          />
          <span className="font-medium">Clients must use an authenticator too</span>
          <span className="text-xs text-muted-foreground">
            {clientTotp == null ? 'setting not readable' : clientTotp ? 'on: each client sets one up at their next sign-in' : 'off: password only'}
            {!mayRequireTotp && ' (needs the duty Client authenticator rule)'}
          </span>
        </label>
        <p className="text-xs text-muted-foreground">
          Screens lock after {idleMinutes} minutes without use; the password unlocks them.
        </p>
      </SectionCard>
    </div>
  );
};

export default SignInSecurityTab;

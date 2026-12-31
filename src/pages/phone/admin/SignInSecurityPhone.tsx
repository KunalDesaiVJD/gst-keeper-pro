// Settings › User Control › Sign-in security on the phone (PStAccess board 3).
// What needs a manager first (failed attempts, no authenticator), each person
// with their phone and desktop sessions told apart (auth_security_overview's
// session_device_class / live_sessions, 19 Dec 2026), then the activity with
// IP and device. Every action is the desktop's own handler (SignInSecurityTab),
// with the same confirm prompt and the same database function.
import React, { useMemo, useState } from 'react';
import { KeyRound, LogOut, MonitorSmartphone, AlertTriangle, Download, FileText } from 'lucide-react';
import { ActionSheet, ChipRow, EmptyState, KeyValueCard, ListGroup, ListRow, SkeletonList, type SheetGroup } from '@/components/phone';
import { ACTIVITY_EVENT_LABEL, browserLabel, liveSessionText, type ActivityRow, type SecurityOverviewRow } from '@/lib/authSession';
import { Hint, Initials, SwitchRow, ToneWord, dateIst, whenIst } from './parts';
import { PasskeyManager } from '@/components/auth/PasskeyManager';

type Person = SecurityOverviewRow & { level: string };

const LEVEL_LABEL: Record<string, string> = { firm_admin: 'Firm Admin', gst_manager: 'GST Manager', employee: 'Employee' };
const BAD = new Set(['login_failed', 'login_blocked', 'totp_failed', 'unlock_failed']);

const classWord = (c: string | null | undefined) => (c === 'phone' ? 'Phone' : c === 'desktop' ? 'Desktop' : '');

export interface SignInSecurityPhoneProps {
  people: Person[];
  selfId: string | null;
  activity: ActivityRow[];
  actLoading: boolean;
  more: boolean;
  onMore: () => void;
  idleMinutes: number;
  clientTotp: boolean | null;
  mayRequireTotp: boolean;
  onClientTotp: (on: boolean) => void;
  onReset: (p: Person) => void;
  onEnd: (p: Person) => void;
  busy: string | null;
  /** The duty set_signin_places, and the desktop's own handler. */
  maySetPlaces: boolean;
  onPlaces: (p: Person, max: number) => void;
  canExport: boolean;
  onExport: (kind: 'excel' | 'pdf') => void;
  /** Trusted devices and paired Helpers (the desktop's own cards). */
  devices: React.ReactNode;
}

export const SignInSecurityPhone: React.FC<SignInSecurityPhoneProps> = (p) => {
  const [open, setOpen] = useState<Person | null>(null);
  const [placesFor, setPlacesFor] = useState<Person | null>(null);
  const [chip, setChip] = useState<'all' | 'failed'>('all');

  const needs = useMemo(() => p.people.filter((x) => Number(x.failed_24h || 0) > 0 || (!x.totp_enabled_at && !x.totp_pending)), [p.people]);
  const live = p.people.filter((x) => x.session_started_at).length;
  const failedEvents = p.activity.filter((r) => BAD.has(r.event)).length;
  const shownActivity = chip === 'failed' ? p.activity.filter((r) => BAD.has(r.event)) : p.activity;

  const sessionLine = (x: Person): string => {
    if (!x.session_started_at) return x.last_login_at ? `Not signed in · last ${whenIst(x.last_login_at)}` : 'Never signed in';
    return `${liveSessionText(x) || 'Signed in'} · ${whenIst(x.session_last_seen_at)}`;
  };

  const groups: SheetGroup[] = open ? [{
    key: 'acts',
    items: [
      {
        key: 'reset', label: 'Reset authenticator', icon: <KeyRound className="h-5 w-5" />,
        hint: 'Phone lost or changed: they scan a new QR code at the next sign-in',
        disabled: !!p.busy || (!open.totp_enabled_at && !open.totp_pending),
        onSelect: () => p.onReset(open),
      },
      {
        key: 'end', label: Number(open.live_sessions || 0) > 1 ? `End all sign-ins (${liveSessionText(open)})` : 'End sign-in', icon: <LogOut className="h-5 w-5" />,
        destructive: true,
        disabled: !!p.busy || !open.session_started_at || open.user_id === p.selfId,
        hint: open.user_id === p.selfId ? 'Use Sign out for your own sign-in' : !open.session_started_at ? 'Not signed in now' : undefined,
        onSelect: () => p.onEnd(open),
      },
      ...(p.maySetPlaces ? [{
        key: 'places', label: 'Computers at a time', icon: <MonitorSmartphone className="h-5 w-5" />,
        hint: `${Number(open.max_computers || 1)} now; the phone has its own place`,
        disabled: !!p.busy,
        onSelect: () => setPlacesFor(open),
      }] : []),
    ],
  }] : [];

  return (
    <>
      <div className="grid grid-cols-2 gap-2.5">
        <KeyValueCard rows={[{ label: 'Signed in now', value: live, numeric: true }]} />
        <KeyValueCard rows={[{ label: 'Failed 24 h', value: p.people.reduce((s, x) => s + Number(x.failed_24h || 0), 0), numeric: true }]} />
      </div>

      {needs.length ? (
        <ListGroup label={`Needs you · ${needs.length}`}>
          {needs.map((x) => (
            <ListRow key={x.user_id} onClick={() => setOpen(x)}
              leading={<AlertTriangle className="h-[18px] w-[18px] text-destructive" aria-hidden />}
              title={`${x.first_name} · ${Number(x.failed_24h || 0) > 0 ? `${x.failed_24h} failed in 24 h` : 'no authenticator'}`}
              sub={x.last_login_ip ? `Last sign-in ${x.last_login_ip}` : 'Never signed in'} />
          ))}
        </ListGroup>
      ) : null}

      <ListGroup label="Staff" aside={<span className="text-xs font-normal">One phone and one desktop each, unless allowed more</span>}>
        {p.people.length === 0 ? <ListRow title="No staff found" /> : p.people.map((x) => (
          <ListRow key={x.user_id} onClick={() => setOpen(x)}
            leading={<Initials name={x.first_name} />}
            title={<>{x.first_name}{x.user_id === p.selfId ? <span className="font-normal text-muted-foreground"> (you)</span> : null}</>}
            sub={sessionLine(x)}
            trailing={x.totp_enabled_at ? <ToneWord tone="ok">Code on</ToneWord> : x.totp_pending ? <ToneWord tone="warn">First code</ToneWord> : <ToneWord tone="bad">No code</ToneWord>} />
        ))}
      </ListGroup>

      {/* Passkeys: the PasskeyManager list (src/components/auth/PasskeyManager.tsx) mounts here. */}
      <PasskeyManager all />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between px-1 pt-2 text-[13px] font-semibold text-muted-foreground">
          <h2>Sign-in activity</h2>
          {p.canExport ? (
            <span className="flex gap-1">
              <button type="button" className="flex h-11 items-center gap-1 px-2 text-primary" disabled={!p.activity.length} onClick={() => p.onExport('excel')}><Download className="h-4 w-4" aria-hidden />Excel</button>
              <button type="button" className="flex h-11 items-center gap-1 px-2 text-primary" disabled={!p.activity.length} onClick={() => p.onExport('pdf')}><FileText className="h-4 w-4" aria-hidden />PDF</button>
            </span>
          ) : null}
        </div>
        <ChipRow label="Activity filter" value={chip} onChange={(k) => setChip(k as typeof chip)}
          chips={[{ key: 'all', label: 'All', count: p.activity.length }, { key: 'failed', label: 'Failed', count: failedEvents }]} />
        {p.actLoading && !p.activity.length ? <SkeletonList rows={4} /> : shownActivity.length === 0 ? (
          <EmptyState title="No sign-in activity" body={chip === 'failed' ? 'No failed attempts in what is loaded.' : 'Sign-ins appear here as they happen.'} />
        ) : (
          <ListGroup>
            {shownActivity.map((r) => {
              const bad = BAD.has(r.event);
              return (
                <ListRow key={r.id}
                  leading={<span className="w-11 text-[13px] tabular-nums text-muted-foreground">{whenIst(r.at).slice(-5)}</span>}
                  title={`${r.display_name || r.identifier || ''} · ${r.event === 'idle_lock' ? `Locked (${p.idleMinutes} min idle)` : ACTIVITY_EVENT_LABEL[r.event] || r.event}`}
                  sub={[r.ip, browserLabel(r.user_agent), classWord(r.device_class), dateIst(r.at)].filter(Boolean).join(' · ')}
                  trailing={bad ? <ToneWord tone="bad">Failed</ToneWord> : r.user_kind === 'client' ? <ToneWord tone="info">Client</ToneWord> : null} />
              );
            })}
          </ListGroup>
        )}
        {p.more ? (
          <button type="button" onClick={p.onMore} disabled={p.actLoading} className="h-11 rounded-xl border border-input bg-card text-[15px] font-semibold">Load more</button>
        ) : null}
      </section>

      <ListGroup label="Clients and screen lock">
        <SwitchRow title="Clients use an authenticator" label="Clients must use an authenticator too"
          sub={p.mayRequireTotp ? (p.clientTotp ? 'Each client sets one up at the next sign-in' : 'Password only') : 'Needs the duty: Client authenticator rule'}
          checked={!!p.clientTotp} disabled={!p.mayRequireTotp || p.clientTotp == null} onChange={p.onClientTotp} />
        <ListRow title="Screen lock" sub="Set by the firm; the password unlocks" trailing={<span className="text-muted-foreground">{p.idleMinutes} min</span>} />
      </ListGroup>

      <section className="flex flex-col gap-3">{p.devices}</section>
      <Hint>Times are IST. A sign-in on another phone ends only the older phone session; computers stay signed in.</Hint>

      <ActionSheet open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}
        title={open ? `${open.first_name} · ${LEVEL_LABEL[open.level] || open.level}` : ''}
        description={open ? [
          open.session_started_at ? `${classWord(open.session_device_class) || 'Signed in'} since ${whenIst(open.session_started_at)} · ${open.session_ip ?? ''} · ${browserLabel(open.session_user_agent)}` : 'Not signed in now',
          Number(open.live_sessions || 0) > 1 ? `Signed in on ${liveSessionText(open)}` : '',
        ].filter(Boolean).join('. ') : undefined}
        groups={groups} />
      <ActionSheet open={!!placesFor} onOpenChange={(o) => { if (!o) setPlacesFor(null); }}
        title={placesFor ? `Computers at a time · ${placesFor.first_name}` : ''}
        description="When all are in use, a new sign-in ends the one used longest ago. The phone is not counted."
        groups={placesFor ? [{
          key: 'places',
          items: [1, 2, 3, 4, 5].map((n) => ({
            key: String(n), label: n === 1 ? '1 computer (the usual rule)' : `${n} computers`,
            hint: n === Number(placesFor.max_computers || 1) ? 'Set now' : undefined,
            disabled: !!p.busy || n === Number(placesFor.max_computers || 1),
            onSelect: () => p.onPlaces(placesFor, n),
          })),
        }] : []} />
    </>
  );
};

export default SignInSecurityPhone;

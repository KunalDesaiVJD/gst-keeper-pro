// Settings on the phone (PStAccount board 1, 2; PStFirm). The home is a grouped
// list that shows only what the person's duties open (nothing greyed out);
// each entry opens its own screen: My account (the password form, the
// desktop's own handler, staff_set_password with the current password),
// Employee passwords, Firm profile, AI assistant and the Helper (the desktop's
// own settings cards), or the module's own route (Masters, Controls, User
// control, Sign-in security, GST reminders).
import React from 'react';
import {
  Bell, Building2, Database, KeyRound, Lock, MonitorDown, ShieldCheck, SlidersHorizontal, Sparkles, Users, UserCog,
} from 'lucide-react';
import { ActionBar, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage } from '@/components/phone';
import { PasswordInput } from '@/components/ui/password-input';
import { cn } from '@/lib/utils';
import { Hint, IconTile, Initials, ToneWord } from './parts';

export type SettingsView = 'home' | 'account' | 'passwords' | 'firm' | 'assistant' | 'helper';

interface Employee { user_id: string; first_name: string; role: string }
interface ResetRequest { id: string; user_id: string; requested_by_name: string; requested_at: string; status: string }

export interface SettingsPhoneProps {
  view: SettingsView;
  onView: (v: SettingsView | null) => void;
  staff: boolean;
  user: { firstName: string; email: string; roleLabel: string } | null;
  show: {
    passwords: boolean; userControl: boolean; employees: boolean; masters: boolean; reminders: boolean;
    firm: boolean; assistant: boolean; helper: boolean; controls: boolean; security: boolean;
  };
  // My password (the page's own form state and handler).
  current: string; onCurrent: (v: string) => void;
  next: string; onNext: (v: string) => void;
  again: string; onAgain: (v: string) => void;
  changing: boolean; onChangePassword: () => void;
  // Employee passwords.
  employees: Employee[];
  requests: ResetRequest[];
  onResolve: (r: ResetRequest, action: 'approve' | 'reject') => void;
  resetFor: string; onResetFor: (id: string) => void;
  resetPassword: string; onResetPassword: (v: string) => void;
  resetting: boolean; onReset: () => void;
  // The desktop's own cards for these screens.
  firmCard: React.ReactNode;
  assistantCard: React.ReactNode;
  helperCard: React.ReactNode;
}

const Field: React.FC<{ label: string; children: React.ReactNode; error?: string | null }> = ({ label, children, error }) => (
  <label className="flex flex-col gap-1.5 text-[13px] font-medium">
    {label}
    {children}
    {error ? <span className="text-xs font-normal text-destructive">{error}</span> : null}
  </label>
);

const Pill: React.FC<{ ok: boolean; children: React.ReactNode }> = ({ ok, children }) => (
  <span className={cn('rounded-full border px-2.5 py-1 text-xs font-medium', ok ? 'border-success/50 bg-success/15' : 'border-border text-muted-foreground')}>{children}</span>
);

export const SettingsPhone: React.FC<SettingsPhoneProps> = (p) => {
  if (p.view === 'account' || !p.staff) return <AccountScreen {...p} />;
  if (p.view === 'passwords' && p.show.passwords) return <PasswordsScreen {...p} />;
  if (p.view === 'firm' && p.show.firm) return <PhonePage title="Firm profile" back>{p.firmCard}<Hint>Used on every report, e-mail and engagement letter.</Hint></PhonePage>;
  if (p.view === 'assistant' && p.show.assistant) return <PhonePage title="AI assistant" back>{p.assistantCard}</PhonePage>;
  if (p.view === 'helper' && p.show.helper) {
    return <PhonePage title="GST Keeper Helper" back>{p.helperCard}<Hint>A new PC is paired from the Helper on that PC.</Hint></PhonePage>;
  }

  const s = p.show;
  return (
    <PhonePage title="Settings">
      {p.user ? (
        <ListGroup label="My account">
          <ListRow onClick={() => p.onView('account')} leading={<Initials name={p.user.firstName} />} title={p.user.firstName} sub={`${p.user.roleLabel} · password`} />
        </ListGroup>
      ) : null}
      {s.firm || s.masters || s.controls ? (
        <ListGroup label="Firm">
          {s.firm ? <ListRow onClick={() => p.onView('firm')} leading={<IconTile><Building2 /></IconTile>} title="Firm profile" /> : null}
          {s.masters ? <ListRow to="/manage-masters" leading={<IconTile><Database /></IconTile>} title="Masters" sub="RCM expenses" /> : null}
          {s.controls ? <ListRow to="/controls" leading={<IconTile><SlidersHorizontal /></IconTile>} title="Controls" sub="Strict, needs approval or liberal" /> : null}
        </ListGroup>
      ) : null}
      {s.employees || s.userControl || s.passwords || s.security ? (
        <ListGroup label="People & access">
          {s.employees ? <ListRow to="/manage-employees" leading={<IconTile><Users /></IconTile>} title="Employees" sub="Add or remove staff" /> : null}
          {s.userControl ? <ListRow to="/user-control" leading={<IconTile><UserCog /></IconTile>} title="User control" sub="People, roles & duties, client access" /> : null}
          {s.passwords ? (
            <ListRow onClick={() => p.onView('passwords')} leading={<IconTile><KeyRound /></IconTile>} title="Employee passwords"
              trailing={p.requests.length ? <ToneWord tone="warn">{p.requests.length} asked</ToneWord> : null} />
          ) : null}
          {s.security ? <ListRow to="/user-control?tab=security" leading={<IconTile><ShieldCheck /></IconTile>} title="Sign-in security" sub="Phone and desktop sessions, activity" /> : null}
        </ListGroup>
      ) : null}
      {s.reminders ? (
        <ListGroup label="Practice">
          <ListRow to="/reminders" leading={<IconTile><Bell /></IconTile>} title="GST reminders" />
        </ListGroup>
      ) : null}
      {s.assistant || s.helper ? (
        <ListGroup label="Integrations">
          {s.assistant ? <ListRow onClick={() => p.onView('assistant')} leading={<IconTile><Sparkles /></IconTile>} title="AI assistant" /> : null}
          {s.helper ? <ListRow onClick={() => p.onView('helper')} leading={<IconTile><MonitorDown /></IconTile>} title="GST Keeper Helper" sub="CAPTCHA key" /> : null}
        </ListGroup>
      ) : null}
    </PhonePage>
  );
};

const AccountScreen: React.FC<SettingsPhoneProps> = (p) => {
  const longEnough = p.next.length >= 8;
  const notSame = !!p.next && p.next !== p.current;
  const match = !!p.again && p.again === p.next;
  return (
    <PhonePage title={p.staff ? 'My account' : 'Profile'} back={p.staff ? true : undefined}
      actionBar={<ActionBar overTabBar primary={{ label: 'Change password', icon: <Lock className="h-5 w-5" aria-hidden />, onClick: p.onChangePassword, busy: p.changing, disabled: !p.current || !longEnough || !match }} />}>
      {p.user ? (
        <KeyValueCard rows={[
          { label: 'Name', value: p.user.firstName },
          ...(p.user.email ? [{ label: 'E-mail', value: <span className="break-all">{p.user.email}</span> }] : []),
          { label: 'Level', value: p.user.roleLabel },
        ]} />
      ) : null}
      {/* Passkeys: the PasskeyManager list (src/components/auth/PasskeyManager.tsx) may mount here too. */}
      <section className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card px-4 py-4">
        <h2 className="text-[15px] font-semibold">Change password</h2>
        <Field label="Current password">
          <PasswordInput value={p.current} onChange={(e) => p.onCurrent(e.target.value)} autoComplete="current-password" className="h-11 text-base" />
        </Field>
        <Field label="New password" error={p.next && !longEnough ? 'At least 8 characters.' : null}>
          <PasswordInput value={p.next} onChange={(e) => p.onNext(e.target.value)} autoComplete="new-password" className="h-11 text-base" />
        </Field>
        <div className="flex flex-wrap gap-1.5">
          <Pill ok={longEnough}>8+ characters</Pill>
          <Pill ok={notSame}>Not your current one</Pill>
          <Pill ok={match}>Entries match</Pill>
        </div>
        <Field label="Confirm new password" error={p.again && !match ? 'The two entries differ.' : null}>
          <PasswordInput value={p.again} onChange={(e) => p.onAgain(e.target.value)} autoComplete="new-password" className="h-11 text-base" />
        </Field>
      </section>
    </PhonePage>
  );
};

const PasswordsScreen: React.FC<SettingsPhoneProps> = (p) => {
  const tooShort = p.resetPassword.length > 0 && p.resetPassword.length < 8;
  return (
    <PhonePage title="Employee passwords" back
      actionBar={<ActionBar overTabBar primary={{ label: 'Reset password', onClick: p.onReset, busy: p.resetting, disabled: !p.resetFor || p.resetPassword.length < 8 }} />}>
      {p.requests.length ? (
        <ListGroup label={`Asked to reset · ${p.requests.length}`}>
          {p.requests.map((r) => (
            <ListRow key={r.id} leading={<Initials name={r.requested_by_name} />} title={r.requested_by_name}
              sub={`Asked ${new Date(r.requested_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
              trailing={(
                <span className="flex gap-1.5">
                  <button type="button" onClick={() => p.onResolve(r, 'reject')} className="h-11 rounded-lg border border-input px-3 text-sm font-semibold">Reject</button>
                  <button type="button" onClick={() => p.onResolve(r, 'approve')} className="h-11 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground">Reset</button>
                </span>
              )} />
          ))}
        </ListGroup>
      ) : null}
      {p.employees.length === 0 ? <EmptyState title="No employees" /> : (
        <section className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card px-4 py-4">
          <h2 className="text-[15px] font-semibold">Set a new password</h2>
          <Field label="Employee">
            <select value={p.resetFor} onChange={(e) => p.onResetFor(e.target.value)} className="h-11 rounded-xl border border-input bg-card px-3 text-base font-normal">
              <option value="">Choose an employee</option>
              {p.employees.map((e) => <option key={e.user_id} value={e.user_id}>{e.first_name}</option>)}
            </select>
          </Field>
          <Field label="New password" error={tooShort ? 'At least 8 characters.' : null}>
            <PasswordInput value={p.resetPassword} onChange={(e) => p.onResetPassword(e.target.value)} autoComplete="new-password" className="h-11 text-base" />
          </Field>
        </section>
      )}
    </PhonePage>
  );
};

export default SettingsPhone;

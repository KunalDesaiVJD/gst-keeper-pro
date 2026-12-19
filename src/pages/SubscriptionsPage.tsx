import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BadgeCheck, Building2, Copy, KeyRound, Loader2, Plus, RefreshCw, Rocket, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useSearchParams } from 'react-router-dom';
import { useDevice } from '@/lib/device';
import SubscriptionsPhone from '@/pages/phone/admin/SubscriptionsPhone';
import { supabase } from '@/integrations/supabase/client';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_BTN, WS_PAGE, WS_TABLE_WRAP } from '@/components/workspace/theme';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { PasswordInput } from '@/components/ui/password-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  createFirmAdmin, daysLeft, draftOf, draftProblem, emptyDraft, firmAdminSetupSql, loadSubscriptions,
  PLANS, RELEASE_RINGS, saveReleaseSettings, saveSubscription, slugProblem, STATUS_LABEL, tempPassword,
  type Subscription, type SubscriptionDraft,
} from '@/lib/subscriptions';
import { PERMISSIONS } from '@/lib/permissionCatalog';

const fmtDate = (d: string | null) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

const limit = (used: number | null, max: number | null) =>
  `${used == null ? '—' : used} / ${max == null ? 'No limit' : max}`;

const ExpiryBadge: React.FC<{ s: Subscription }> = ({ s }) => {
  if (s.status !== 'active') return <Badge variant="secondary">{STATUS_LABEL[s.status]}</Badge>;
  const left = daysLeft(s.expires_on);
  if (left == null) return <Badge variant="outline">No expiry</Badge>;
  if (left < 0) return <Badge variant="destructive">Expired {fmtDate(s.expires_on)}</Badge>;
  if (left <= 30) return <Badge className="bg-amber-500 hover:bg-amber-500">{left} days left</Badge>;
  return <Badge variant="outline">To {fmtDate(s.expires_on)}</Badge>;
};

/** One field of the subscription form. */
const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string }> = ({ label, children, hint }) => (
  <div className="space-y-1">
    <Label className="text-xs">{label}</Label>
    {children}
    {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
  </div>
);

const SubscriptionDialog: React.FC<{
  open: boolean; editing: Subscription | null; onClose: () => void; onSaved: () => void; actorId: string;
}> = ({ open, editing, onClose, onSaved, actorId }) => {
  const [d, setD] = useState<SubscriptionDraft>(emptyDraft());
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setD(editing ? draftOf(editing) : emptyDraft()); }, [open, editing]);
  const set = <K extends keyof SubscriptionDraft>(k: K, v: SubscriptionDraft[K]) => setD((p) => ({ ...p, [k]: v }));
  const problem = draftProblem(d);

  const save = async () => {
    if (problem || busy) return;
    setBusy(true);
    try {
      await saveSubscription(actorId, editing?.id ?? null, d);
      toast.success(editing ? 'Subscription saved.' : `Subscription for ${d.firm_name.trim()} created.`);
      onSaved();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${editing.firm_name}` : 'New subscription'}</DialogTitle>
          <DialogDescription>One subscription per firm. Each firm works on its own database.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Firm name"><Input value={d.firm_name} onChange={(e) => set('firm_name', e.target.value)} /></Field>
          <Field label="Plan">
            <Select value={d.plan} onValueChange={(v) => set('plan', v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{PLANS.map((p) => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Contact person"><Input value={d.contact_name} onChange={(e) => set('contact_name', e.target.value)} /></Field>
          <Field label="Contact e-mail"><Input type="email" value={d.contact_email} onChange={(e) => set('contact_email', e.target.value)} /></Field>
          <Field label="Contact phone"><Input value={d.contact_phone} onChange={(e) => set('contact_phone', e.target.value)} /></Field>
          <Field label="Status">
            <Select value={d.status} onValueChange={(v) => set('status', v as SubscriptionDraft['status'])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(STATUS_LABEL) as SubscriptionDraft['status'][]).map((s) => (
                  <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Starts on"><Input type="date" value={d.starts_on} onChange={(e) => set('starts_on', e.target.value)} /></Field>
          <Field label="Expires on" hint="Empty: no expiry.">
            <Input type="date" value={d.expires_on} onChange={(e) => set('expires_on', e.target.value)} />
          </Field>
          <Field label="Staff limit" hint="Empty: no limit."><Input inputMode="numeric" value={d.max_staff} onChange={(e) => set('max_staff', e.target.value)} /></Field>
          <Field label="Client limit" hint="Empty: no limit."><Input inputMode="numeric" value={d.max_clients} onChange={(e) => set('max_clients', e.target.value)} /></Field>
          <Field label="Database">
            <Select value={d.database_kind} onValueChange={(v) => set('database_kind', v as SubscriptionDraft['database_kind'])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="separate">Its own Supabase project</SelectItem>
                <SelectItem value="this">This database</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Supabase project ref" hint={d.database_kind === 'this' ? 'Not needed for this database.' : undefined}>
            <Input value={d.supabase_project_ref} disabled={d.database_kind === 'this'}
              onChange={(e) => set('supabase_project_ref', e.target.value)} />
          </Field>
          <Field label="App address"><Input placeholder="https://gst.firm.com" value={d.app_url} onChange={(e) => set('app_url', e.target.value)} /></Field>
          <div className="sm:col-span-2">
            <Field label="Notes"><Textarea rows={2} value={d.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          </div>
        </div>
        {problem && d.firm_name.trim() && <p className="text-xs text-destructive">{problem}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!!problem || busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const FirmAdminDialog: React.FC<{
  sub: Subscription | null; onClose: () => void; onSaved: () => void; actorId: string;
}> = ({ sub, onClose, onSaved, actorId }) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ login: string; first: string; sql: string | null } | null>(null);
  useEffect(() => { if (sub) { setName(''); setEmail(''); setPassword(''); setDone(null); } }, [sub]);

  const create = async () => {
    if (!sub || busy || !name.trim() || !password) return;
    setBusy(true);
    try {
      const first = tempPassword();
      const made = await createFirmAdmin(actorId, password, sub.id, name.trim(), email.trim(), first);
      setDone({
        login: name.trim(),
        first,
        sql: made.database_kind === 'separate' ? firmAdminSetupSql(name, email, first) : null,
      });
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copy = (text: string) => { void navigator.clipboard.writeText(text); toast.success('Copied.'); };

  return (
    <Dialog open={!!sub} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Firm Admin for {sub?.firm_name}</DialogTitle>
          <DialogDescription>
            The Firm Admin holds every right in the firm's GST Keeper and adds the firm's own staff.
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="space-y-3 text-sm">
            <p>
              Login <b>{done.login}</b>, first password{' '}
              <code className="rounded bg-muted px-1.5 py-0.5">{done.first}</code>
              <Button variant="ghost" size="icon" className="ml-1 h-6 w-6" onClick={() => copy(done.first)}><Copy className="h-3.5 w-3.5" /></Button>
            </p>
            <p className="text-muted-foreground">
              The password is shown only now. The Firm Admin sets their own password at first sign-in.
            </p>
            {done.sql && (
              <div className="space-y-1">
                <p>
                  This firm has its own database: run this once in its Supabase SQL editor to create the login there.
                </p>
                <pre className="max-h-40 overflow-auto rounded border bg-muted p-2 text-[11px]">{done.sql}</pre>
                <Button size="sm" variant="outline" className={WS_BTN} onClick={() => copy(done.sql!)}><Copy className="h-3.5 w-3.5" />Copy SQL</Button>
              </div>
            )}
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Login name" hint="The name they type at sign-in (no @).">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="E-mail (they can sign in with it too)">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="Your superadmin password">
              <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={create} disabled={busy || !name.trim() || !password}>
                {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Create Firm Admin
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

const SCREENS = PERMISSIONS.filter((p) => p.screen);
const fmtWhen = (t: string | null | undefined) =>
  t ? new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

/** Release ring, slug and the screens the licence carries, for a firm on its own database. */
const ReleaseDialog: React.FC<{
  sub: Subscription | null; onClose: () => void; onSaved: () => void; actorId: string;
}> = ({ sub, onClose, onSaved, actorId }) => {
  const [slug, setSlug] = useState('');
  const [ring, setRing] = useState(1);
  const [all, setAll] = useState(true);
  const [mods, setMods] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!sub) return;
    setSlug(sub.slug ?? '');
    setRing(sub.release_ring ?? 1);
    setAll(!sub.modules || sub.modules.length === 0);
    setMods(sub.modules ?? SCREENS.map((p) => p.key));
  }, [sub]);
  const problem = slugProblem(slug) ?? (!all && mods.length === 0 ? 'Tick at least one screen, or choose every screen.' : null);
  const save = async () => {
    if (!sub || busy || problem) return;
    setBusy(true);
    try {
      await saveReleaseSettings(actorId, sub.id, slug, ring, all ? [] : mods);
      toast.success('Saved. Issue the licence again (Actions → Issue a licence) for a change of screens to reach the firm.');
      onSaved();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (k: string, on: boolean) => setMods((m) => (on ? [...new Set([...m, k])] : m.filter((x) => x !== k)));
  return (
    <Dialog open={!!sub} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Release & licence: {sub?.firm_name}</DialogTitle>
          <DialogDescription>
            Updates reach this firm when Actions → Release to firms runs for its ring. The screens chosen here go into its next licence.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Slug" hint="Short name used by the Actions runs, e.g. shah-associates.">
            <Input value={slug} onChange={(e) => setSlug(e.target.value)} />
          </Field>
          <Field label="Release ring" hint="Ring 1 gets an update first, ring 3 last.">
            <Select value={String(ring)} onValueChange={(v) => setRing(Number(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{RELEASE_RINGS.map((r) => <SelectItem key={r} value={String(r)}>Ring {r}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </div>
        <div className="space-y-2">
          <Label className="flex items-center gap-2 text-sm">
            <Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} />Every screen (no module limit)
          </Label>
          {!all && (
            <div className="grid gap-1.5 rounded border p-2 sm:grid-cols-2">
              {SCREENS.map((p) => (
                <Label key={p.key} className="flex items-center gap-2 text-xs font-normal">
                  <Checkbox checked={mods.includes(p.key)} onCheckedChange={(v) => toggle(p.key, v === true)} />
                  {p.label.replace(/^Open |^Use the /, '')}
                </Label>
              ))}
            </div>
          )}
        </div>
        <div className="grid gap-1 rounded border bg-muted/40 p-2 text-xs sm:grid-cols-2">
          <div><span className="text-muted-foreground">Licence:</span> {sub?.licence_id ? `${sub.licence_id} · ${fmtWhen(sub.licence_issued_at)}` : 'Not issued yet'}</div>
          <div><span className="text-muted-foreground">Last release:</span> {sub?.deployed_commit ? `${sub.deployed_commit.slice(0, 7)} · ${fmtWhen(sub.deployed_at)}` : 'Never'}</div>
          {sub?.release_status && (
            <div className={`sm:col-span-2 ${sub.release_status === 'failed' ? 'text-destructive' : ''}`}>
              <span className="text-muted-foreground">Status:</span> {sub.release_status}{sub.release_note ? ` · ${sub.release_note}` : ''}
            </div>
          )}
        </div>
        {problem && <p className="text-xs text-destructive">{problem}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!!problem || busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const ChangePasswordDialog: React.FC<{ open: boolean; onClose: () => void; actorId: string }> = ({ open, onClose, actorId }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setCurrent(''); setNext(''); } }, [open]);
  const save = async () => {
    if (busy || !current || next.length < 8) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('staff_set_password', {
        p_actor_id: actorId, p_target_user_id: actorId, p_new_password: next, p_current_password: current,
      });
      if (error) throw new Error(error.message);
      toast.success('Password changed.');
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Change my password</DialogTitle></DialogHeader>
        <Field label="Current password"><PasswordInput value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /></Field>
        <Field label="New password" hint="At least 8 characters."><PasswordInput value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={busy || !current || next.length < 8}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The seller's one screen: subscriptions and their Firm Admins (superadmin only). */
const SubscriptionsPage: React.FC = () => {
  const { user } = useAuth();
  const actorId = user?.id ?? '';
  const [rows, setRows] = useState<Subscription[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Subscription | null>(null);
  const [showEdit, setShowEdit] = useState(false);
  const [adminFor, setAdminFor] = useState<Subscription | null>(null);
  const [releaseFor, setReleaseFor] = useState<Subscription | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const { isPhoneLayout } = useDevice();
  const [params, setParams] = useSearchParams();

  const load = useCallback(async () => {
    if (!actorId) return;
    try {
      setRows(await loadSubscriptions(actorId));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [actorId]);
  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => {
    const list = rows ?? [];
    return {
      active: list.filter((s) => s.status === 'active').length,
      expiring: list.filter((s) => { const d = daysLeft(s.expires_on); return s.status === 'active' && d != null && d >= 0 && d <= 30; }).length,
      expired: list.filter((s) => { const d = daysLeft(s.expires_on); return d != null && d < 0; }).length,
    };
  }, [rows]);

  if (user?.role !== 'superadmin') {
    return <p className="p-6 text-sm text-muted-foreground">Subscriptions are managed by the superadmin (seller) login only.</p>;
  }

  const dialogs = (
    <>
      <SubscriptionDialog open={showEdit} editing={editing} actorId={actorId} onClose={() => setShowEdit(false)} onSaved={() => void load()} />
      <FirmAdminDialog sub={adminFor} actorId={actorId} onClose={() => setAdminFor(null)} onSaved={() => void load()} />
      <ReleaseDialog sub={releaseFor} actorId={actorId} onClose={() => setReleaseFor(null)} onSaved={() => void load()} />
      <ChangePasswordDialog open={showPassword} actorId={actorId} onClose={() => setShowPassword(false)} />
    </>
  );

  if (isPhoneLayout) {
    return (
      <SubscriptionsPhone
        rows={rows} error={error}
        openId={params.get('sub')} onOpen={(id) => setParams(id ? { sub: id } : {})}
        onNew={() => { setEditing(null); setShowEdit(true); }}
        onEdit={(s) => { setEditing(s); setShowEdit(true); }}
        onFirmAdmin={setAdminFor} onRelease={setReleaseFor} onPassword={() => setShowPassword(true)}
        dialogs={dialogs}
      />
    );
  }

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Subscriptions"
        subtitle={rows ? `${counts.active} active · ${counts.expiring} expiring in 30 days · ${counts.expired} expired` : undefined}
        icon={<BadgeCheck />}
        actions={
          <>
            <Button size="sm" variant="outline" className={WS_BTN} onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" />Refresh</Button>
            <Button size="sm" variant="outline" className={WS_BTN} onClick={() => setShowPassword(true)}><KeyRound className="h-3.5 w-3.5" />My password</Button>
            <Button size="sm" className={WS_BTN} onClick={() => { setEditing(null); setShowEdit(true); }}><Plus className="h-3.5 w-3.5" />New subscription</Button>
          </>
        }
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!rows && !error && <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>}
      {rows && (
        <div className={WS_TABLE_WRAP}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Firm</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Term</TableHead>
                <TableHead>Staff used / limit</TableHead>
                <TableHead>Clients used / limit</TableHead>
                <TableHead>Database</TableHead>
                <TableHead>Firm Admins</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow><TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">No subscriptions yet.</TableCell></TableRow>
              )}
              {rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    <div className="flex items-center gap-2 font-medium"><Building2 className="h-4 w-4 text-muted-foreground" />{s.firm_name}</div>
                    {(s.contact_name || s.contact_email) && (
                      <div className="text-xs text-muted-foreground">{[s.contact_name, s.contact_email, s.contact_phone].filter(Boolean).join(' · ')}</div>
                    )}
                  </TableCell>
                  <TableCell className="capitalize">{s.plan}</TableCell>
                  <TableCell>
                    <div className="text-xs text-muted-foreground">From {fmtDate(s.starts_on)}</div>
                    <ExpiryBadge s={s} />
                  </TableCell>
                  <TableCell className="tabular-nums">{limit(s.staff_count, s.max_staff)}</TableCell>
                  <TableCell className="tabular-nums">{limit(s.client_count, s.max_clients)}</TableCell>
                  <TableCell className="text-xs">
                    {s.database_kind === 'this' ? 'This database' : (s.supabase_project_ref || 'Own project (ref not set)')}
                    {s.app_url && <div className="text-muted-foreground">{s.app_url}</div>}
                    {s.database_kind === 'separate' && (
                      <div className={s.release_status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>
                        Ring {s.release_ring ?? 1}
                        {s.deployed_commit ? ` · ${s.deployed_commit.slice(0, 7)}` : ' · not released'}
                        {s.release_status === 'failed' ? ' · release failed' : ''}
                        {s.licence_id ? '' : ' · no licence'}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    {s.firm_admins.length === 0 ? <span className="text-amber-600">None yet</span> : s.firm_admins.map((a) => (
                      <div key={a.id}>{a.first_name}{a.email ? ` · ${a.email}` : ''}{s.database_kind === 'this' && !a.active ? ' (removed)' : ''}</div>
                    ))}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" className={WS_BTN} onClick={() => { setEditing(s); setShowEdit(true); }}>Edit</Button>
                      <Button size="sm" variant="outline" className={WS_BTN} disabled={s.status !== 'active'}
                        title={s.status !== 'active' ? 'Make the subscription active first' : undefined}
                        onClick={() => setAdminFor(s)}><UserPlus className="h-3.5 w-3.5" />Firm Admin</Button>
                      {s.database_kind === 'separate' && (
                        <Button size="sm" variant="outline" className={WS_BTN} onClick={() => setReleaseFor(s)}><Rocket className="h-3.5 w-3.5" />Release</Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {dialogs}
    </div>
  );
};

export default SubscriptionsPage;

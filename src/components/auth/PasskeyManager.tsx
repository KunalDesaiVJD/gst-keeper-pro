import React, { useCallback, useEffect, useState } from 'react';
import { Fingerprint, Laptop, Loader2, Plus, Smartphone, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useDevice } from '@/lib/device';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PasswordInput } from '@/components/ui/password-input';
import { AuthFnError } from '@/lib/authSession';
import {
  biometricName, isPasskeyCancel, listPasskeys, passkeyErrorMessage, passkeysSupported, registerPasskey, revokePasskey,
  type Passkey,
} from '@/lib/passkeys';

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/**
 * Face ID / fingerprint passkeys (the phone app Phase 6): the person's own,
 * "Set up Face ID / fingerprint" on this device (password once, then the
 * device's own prompt), and Remove. With `all`, a holder of the duty
 * "Sign-in security" (view_signin_security) sees and removes everyone's
 * (the server checks the duty again). Works on the phone and the desktop.
 */
export const PasskeyManager: React.FC<{ all?: boolean; compact?: boolean; className?: string }> = ({ all = false, compact = false, className }) => {
  const { user, logout } = useAuth();
  const { isPhoneLayout } = useDevice();
  const confirm = useConfirm();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Passkey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const bio = biometricName();
  const setUpLabel = bio === 'Face ID' || bio === 'fingerprint' ? 'Set up Face ID / fingerprint' : `Set up ${bio}`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await listPasskeys(all);
      setRows(r.passkeys.filter((p) => !p.revokedAt || all));
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : 'Passkeys could not be read.');
    }
  }, [all]);

  useEffect(() => { void passkeysSupported().then(setSupported); }, []);
  useEffect(() => { if (user) void load(); }, [user, load]);

  const add = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!user || !password || busy) return;
    setBusy(true); setAddError(null);
    try {
      await registerPasskey(password, user.id);
      toast.success(`${bio} is set up on this device`);
      setAdding(false); setPassword('');
      await load();
    } catch (e) {
      if (e instanceof AuthFnError && e.ended) { setAdding(false); await logout(e.message); return; }
      setAddError(isPasskeyCancel(e) ? `${bio} was cancelled. Try again when ready.` : passkeyErrorMessage(e));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: Passkey) => {
    if (!user) return;
    const ok = await confirm({
      title: `Remove ${p.label ?? 'this passkey'}?`,
      description: p.userId === user.id
        ? 'It will no longer unlock the screen or confirm sign-offs. Your password still works.'
        : `${p.name ?? 'This person'} will use their password until they set it up again.`,
      confirmText: 'Remove', destructive: true,
    });
    if (!ok) return;
    try {
      await revokePasskey(p, user.id);
      toast.success('Passkey removed');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'It could not be removed.');
    }
  };

  const live = (rows ?? []).filter((p) => !p.revokedAt);
  const hereAlready = live.some((p) => p.thisDevice && p.userId === user?.id);

  return (
    <section className={className}>
      {!compact ? (
        <div className="mb-3">
          <h3 className="flex items-center gap-2 text-base font-semibold"><Fingerprint className="h-4 w-4 text-primary" />Face ID / fingerprint</h3>
          <p className="text-sm text-muted-foreground">
            Unlocks the screen after 15 minutes idle and confirms sign-offs. Your password always works too; the authenticator code is still asked at sign-in.
          </p>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
        {rows === null ? (
          <div className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
        ) : live.length === 0 ? (
          <div className="px-4 py-4 text-sm text-muted-foreground">{all ? 'No one has set up a passkey yet.' : 'No passkey set up yet.'}</div>
        ) : live.map((p) => (
          <div key={p.id} className="flex min-h-[60px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
            <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-primary/10 text-primary">
              {p.deviceClass === 'phone' ? <Smartphone className="h-[18px] w-[18px]" /> : <Laptop className="h-[18px] w-[18px]" />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col leading-[18px]">
              <span className="truncate text-[15px] font-semibold">
                {all && p.name ? `${p.name} · ` : ''}{p.label ?? 'Passkey'}{p.thisDevice && p.userId === user?.id ? ' · this device' : ''}
              </span>
              <span className="truncate text-[13px] text-muted-foreground">
                Added {fmt(p.createdAt)}{p.lastUsedAt ? ` · last used ${fmt(p.lastUsedAt)}` : ' · not used yet'}
              </span>
            </span>
            <button type="button" onClick={() => void remove(p)} aria-label={`Remove ${p.label ?? 'passkey'}`}
              className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-muted-foreground hover:text-destructive active:bg-muted">
              <Trash2 className="h-[18px] w-[18px]" />
            </button>
          </div>
        ))}
        {!all && supported && !hereAlready ? (
          <button type="button" onClick={() => { setAdding(true); setAddError(null); }}
            className="flex min-h-[60px] w-full items-center gap-3 border-t border-border/60 px-4 py-3 text-left active:bg-muted">
            <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-primary text-primary-foreground"><Plus className="h-[18px] w-[18px]" /></span>
            <span className="text-[15px] font-semibold text-primary">{setUpLabel}</span>
          </button>
        ) : null}
      </div>
      {!all && supported === false ? (
        <p className="mt-2 text-[13px] text-muted-foreground">This browser has no Face ID, fingerprint or Windows Hello. Use your password here.</p>
      ) : null}
      {error ? <p className="mt-2 text-[13px] text-destructive">{error}</p> : null}

      <Dialog open={adding} onOpenChange={(o) => { if (!busy) { setAdding(o); setPassword(''); } }}>
        <DialogContent className={isPhoneLayout ? 'max-w-[92vw] rounded-2xl' : 'sm:max-w-sm'}>
          <form onSubmit={add} className="space-y-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Fingerprint className="h-4 w-4 text-primary" />Set up {bio}</DialogTitle>
              <DialogDescription>
                Enter your password once. Then this device asks for {bio}; after that it unlocks the screen and confirms sign-offs.
              </DialogDescription>
            </DialogHeader>
            <PasswordInput autoFocus placeholder="Your password" value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="h-11" />
            {addError ? <p className="text-sm text-destructive" role="alert">{addError}</p> : null}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setAdding(false)} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={busy || !password} className="gap-2">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />}Continue
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
};

export default PasskeyManager;

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Fingerprint, Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useDevice } from '@/lib/device';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { PasswordInput } from '@/components/ui/password-input';
import { AuthFnError } from '@/lib/authSession';
import {
  biometricName, confirmWithPasskey, confirmWithPassword, isPasskeyCancel, passkeyErrorMessage, passkeyReadyHere,
} from '@/lib/passkeys';

/**
 * "Confirm it's you" (the phone app Phase 6, 19 Dec 2026): Face ID /
 * fingerprint first when the person has a passkey on this device, the
 * password always there. Either gives a confirmation token (auth-session's
 * passkey_confirm / password_confirm, 2 minutes, spent once) that a password
 * re-prompt in the database accepts in place of the password
 * (auth_passkey_confirm_take), or that a sign-off may simply wait for.
 *
 *   const { confirmIdentity, identitySheet } = useIdentityConfirm();
 *   const token = await confirmIdentity({ purpose: 'Verify GSTR-9', title: 'Verify this working?' });
 *   if (token === null) return;          // cancelled
 *   // token === IDENTITY_SKIPPED: optional and no passkey on this device
 *   ...render {identitySheet} once in the component.
 */
export const IDENTITY_SKIPPED = '';

export type IdentityRequest = {
  /** What is being confirmed (logged with the confirmation). */
  purpose: string;
  title?: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  /** With no passkey on this device, go ahead without asking (a step that asks nothing today). */
  optional?: boolean;
};

export function useIdentityConfirm() {
  const { user, logout } = useAuth();
  const { isPhoneLayout } = useDevice();
  const [req, setReq] = useState<IdentityRequest | null>(null);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((v: string | null) => void) | null>(null);

  const finish = useCallback((v: string | null) => {
    resolver.current?.(v);
    resolver.current = null;
    setReq(null);
    setPassword('');
    setError(null);
    setBusy(false);
  }, []);

  useEffect(() => () => { resolver.current?.(null); }, []);

  const confirmIdentity = useCallback(async (r: IdentityRequest): Promise<string | null> => {
    const ready = await passkeyReadyHere(user?.id);
    if (!ready && r.optional) return IDENTITY_SKIPPED;
    resolver.current?.(null);
    setHasPasskey(ready);
    setUsePassword(!ready);
    setPassword('');
    setError(null);
    setReq(r);
    return new Promise<string | null>((resolve) => { resolver.current = resolve; });
  }, [user?.id]);

  const fail = async (e: unknown) => {
    if (e instanceof AuthFnError && e.ended) { finish(null); await logout(e.message); return; }
    setError(e instanceof Error ? passkeyErrorMessage(e) : 'That did not work. Try again.');
  };

  const withPasskey = async () => {
    if (!req || busy) return;
    setBusy(true); setError(null);
    try { finish(await confirmWithPasskey(req.purpose)); } catch (e) {
      setBusy(false);
      if (isPasskeyCancel(e)) setUsePassword(true);
      await fail(e);
    }
  };
  const withPassword = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!req || busy || !password) return;
    setBusy(true); setError(null);
    try { finish(await confirmWithPassword(password, req.purpose)); } catch (e) {
      setBusy(false); setPassword('');
      await fail(e);
    }
  };

  const bio = biometricName();
  const body = req ? (
    <div className="space-y-4">
      {hasPasskey ? (
        <Button type="button" className="h-12 w-full gap-2 text-base" onClick={() => void withPasskey()} disabled={busy}>
          {busy && !usePassword ? <Loader2 className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-5 w-5" />}
          {req.confirmLabel ?? `Confirm with ${bio}`}
        </Button>
      ) : null}
      {usePassword ? (
        <form onSubmit={withPassword} className="space-y-2.5">
          <PasswordInput autoFocus={!hasPasskey} placeholder="Your password" value={password}
            onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="h-11" />
          <Button type="submit" variant={hasPasskey ? 'outline' : 'default'} className="h-11 w-full" disabled={busy || !password}>
            {busy && usePassword ? 'Checking…' : hasPasskey ? 'Confirm with password' : (req.confirmLabel ?? 'Confirm')}
          </Button>
        </form>
      ) : (
        <button type="button" className="w-full text-sm font-medium text-primary" onClick={() => setUsePassword(true)}>Use password</button>
      )}
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      <button type="button" className="w-full text-sm text-muted-foreground" onClick={() => finish(null)} disabled={busy}>Cancel</button>
    </div>
  ) : null;

  const title = req?.title ?? 'Confirm it’s you';
  const description = req?.description ?? (hasPasskey ? `Use ${bio} or your password.` : 'Enter your password to confirm.');
  const identitySheet = isPhoneLayout ? (
    <Drawer shouldScaleBackground={false} open={!!req} onOpenChange={(o) => { if (!o && !busy) finish(null); }}>
      <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <div className="mx-auto mt-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Fingerprint className="h-8 w-8" aria-hidden />
        </div>
        <DrawerTitle className="pt-3 text-center font-heading text-[20px] font-semibold">{title}</DrawerTitle>
        <DrawerDescription asChild><div className="mb-4 mt-1 text-center text-[15px] text-foreground/80">{description}</div></DrawerDescription>
        {body}
      </DrawerContent>
    </Drawer>
  ) : (
    <Dialog open={!!req} onOpenChange={(o) => { if (!o && !busy) finish(null); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" />{title}</DialogTitle>
          <DialogDescription asChild><div>{description}</div></DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );

  return { confirmIdentity, identitySheet };
}

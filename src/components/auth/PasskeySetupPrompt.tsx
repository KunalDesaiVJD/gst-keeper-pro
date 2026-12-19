import React, { useEffect, useState } from 'react';
import { Fingerprint, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { detectDeviceClass } from '@/lib/device';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { PasswordInput } from '@/components/ui/password-input';
import { AuthFnError, IDLE_LOCKED_KEY } from '@/lib/authSession';
import {
  biometricName, isPasskeyCancel, markPasskeyPrompted, passkeyErrorMessage, passkeyPrompted, passkeyStatus, passkeysSupported,
  registerPasskey,
} from '@/lib/passkeys';

/**
 * The one-time "Set up Face ID?" offer after a sign-in on a phone (the phone
 * app Phase 6): shown once per person per phone, only where the phone has
 * Face ID / fingerprint and the person has no passkey on it yet. "Not now"
 * never asks again here; Settings / More keep "Set up Face ID / fingerprint".
 */
const PasskeySetupPrompt: React.FC = () => {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bio = biometricName();

  useEffect(() => {
    if (!user || detectDeviceClass() !== 'phone' || passkeyPrompted(user.id)) return;
    let live = true;
    const t = window.setTimeout(() => {
      void (async () => {
        if (!(await passkeysSupported())) return;
        try {
          const st = await passkeyStatus();
          if (!live) return;
          if (st.onThisDevice) { markPasskeyPrompted(user.id); return; }
          let locked = false;
          try { locked = localStorage.getItem(IDLE_LOCKED_KEY) === '1'; } catch { /* storage unavailable */ }
          if (!locked) setOpen(true);
        } catch { /* try again at the next sign-in */ }
      })();
    }, 2500);
    return () => { live = false; window.clearTimeout(t); };
  }, [user]);

  if (!user) return null;

  const later = () => { markPasskeyPrompted(user.id); setOpen(false); setPassword(''); };
  const setUp = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!password || busy) return;
    setBusy(true); setError(null);
    try {
      await registerPasskey(password, user.id);
      markPasskeyPrompted(user.id);
      setOpen(false); setPassword('');
      toast.success(`${bio} is set up on this phone`);
    } catch (e) {
      if (e instanceof AuthFnError && e.ended) { setOpen(false); await logout(e.message); return; }
      setError(isPasskeyCancel(e) ? `${bio} was cancelled. Try again, or choose Not now.` : passkeyErrorMessage(e));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!o && !busy) later(); }}>
      <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <div className="mx-auto mt-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Fingerprint className="h-8 w-8" aria-hidden />
        </div>
        <DrawerTitle className="pt-3 text-center font-heading text-[20px] font-semibold">Unlock with {bio}?</DrawerTitle>
        <DrawerDescription className="mt-1 text-center text-[15px] text-foreground/80">
          After 15 minutes idle, and to confirm sign-offs, this phone can ask for {bio} instead of your password.
          Your password always works too; the authenticator code is still asked at sign-in.
        </DrawerDescription>
        <form onSubmit={setUp} className="mt-4 space-y-2.5">
          <PasswordInput placeholder="Your password, once" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password" className="h-12 text-base" />
          {error ? <p className="text-[13px] text-destructive" role="alert">{error}</p> : null}
          <button type="submit" disabled={busy || !password}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-white disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Fingerprint className="h-5 w-5" aria-hidden />}Set up {bio}
          </button>
          <button type="button" onClick={later} disabled={busy} className="h-11 w-full text-[15px] font-medium text-muted-foreground">Not now</button>
        </form>
      </DrawerContent>
    </Drawer>
  );
};

export default PasskeySetupPrompt;

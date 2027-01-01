import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Fingerprint, Lock, LogOut } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import {
  AuthFnError, DEFAULT_IDLE_MINUTES, IDLE_LOCKED_KEY, LAST_ACTIVITY_KEY, idleLockMinutes, noteIdleLock, unlockSession,
} from '@/lib/authSession';
import { FirmLogo } from '@/components/brand/FirmLogo';
import { biometricName, isPasskeyCancel, passkeyErrorMessage, passkeyHintHere, passkeyReadyHere, unlockWithPasskey } from '@/lib/passkeys';

/**
 * The idle lock (login security, 6 Dec 2026): after 15 minutes with no key,
 * mouse, touch or scroll in any tab of this browser, every tab covers the
 * screen and asks for the person's password again (checked by the Edge
 * Function auth-session, which logs it with the IP address). The lock is
 * kept in localStorage, so a reload or a new tab is locked too; five wrong
 * passwords end the sign-in. The page underneath keeps its state.
 * Face ID / fingerprint (passkeys, 19 Dec 2026, docs/LOGIN_SECURITY.md §11):
 * when the person has a passkey on this device, "Unlock with Face ID" comes
 * first; the password is always there.
 * The lock is a native modal <dialog> (1 Jan 2027): the browser puts it above
 * everything and makes the rest of the page inert, whatever pop-up was open
 * under it or opens later. As a plain layer it could be seen but not used
 * while a pop-up (the Helper update window) was open beneath it: that pop-up
 * took the clicks and the typing.
 */
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;
const WRITE_EVERY_MS = 10_000;
const CHECK_EVERY_MS = 15_000;

const readNum = (k: string): number => {
  try { return Number(localStorage.getItem(k) || 0); } catch { return 0; }
};
const isLockedStored = (): boolean => {
  try { return localStorage.getItem(IDLE_LOCKED_KEY) === '1'; } catch { return false; }
};

const IdleLock: React.FC = () => {
  const { user, logout } = useAuth();
  const [locked, setLocked] = useState<boolean>(() => isLockedStored());
  const [minutes, setMinutes] = useState(DEFAULT_IDLE_MINUTES);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastWrite = useRef(0);
  // The local hint first (no keyboard popping up over Face ID), then the server's answer.
  const [passkeyHere, setPasskeyHere] = useState(() => passkeyHintHere(user?.id));

  useEffect(() => {
    if (!user) return;
    let live = true;
    void idleLockMinutes().then((m) => { if (live) setMinutes(m); });
    return () => { live = false; };
  }, [user]);

  const lock = useCallback(() => {
    if (isLockedStored()) { setLocked(true); return; }
    try { localStorage.setItem(IDLE_LOCKED_KEY, '1'); } catch { /* storage unavailable */ }
    setLocked(true);
    void noteIdleLock();
  }, []);

  // Activity in this tab, shared with the others through localStorage.
  useEffect(() => {
    if (!user) return;
    const touch = () => {
      if (isLockedStored()) return;
      const now = Date.now();
      if (now - lastWrite.current < WRITE_EVERY_MS) return;
      lastWrite.current = now;
      try { localStorage.setItem(LAST_ACTIVITY_KEY, String(now)); } catch { /* storage unavailable */ }
    };
    if (!readNum(LAST_ACTIVITY_KEY)) touch();
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const check = () => {
      if (isLockedStored()) { setLocked(true); return; }
      const last = readNum(LAST_ACTIVITY_KEY) || Date.now();
      if (Date.now() - last >= minutes * 60_000) lock();
    };
    check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    const onStorage = (e: StorageEvent) => {
      if (e.key === IDLE_LOCKED_KEY) setLocked(e.newValue === '1');
    };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', check);
    return () => {
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, touch));
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', check);
    };
  }, [user, minutes, lock]);

  useEffect(() => { if (!user) { setLocked(false); setPassword(''); setError(null); } }, [user]);

  // When locked: is there a passkey of this person on this device?
  useEffect(() => {
    if (!user || !locked) return;
    let live = true;
    void passkeyReadyHere(user.id).then((v) => { if (live) setPasskeyHere(v); });
    return () => { live = false; };
  }, [user, locked]);

  // Above every pop-up, the rest of the page inert. Also when the pop-up opens after the lock.
  const showing = !!user && locked;
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = box.current;
    if (!showing || !d) return;
    if (!d.open) d.showModal();
    // Esc would close the pop-up underneath (or this box): it does nothing while locked.
    const noEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', noEscape, true);
    return () => {
      window.removeEventListener('keydown', noEscape, true);
      if (d.open) d.close();
    };
  }, [showing]);

  const opened = () => {
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
      localStorage.removeItem(IDLE_LOCKED_KEY);
    } catch { /* storage unavailable */ }
    setPassword('');
    setLocked(false);
  };

  const unlockPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockWithPasskey();
      opened();
    } catch (err) {
      if (err instanceof AuthFnError && err.ended) {
        await logout(err.message);
        return;
      }
      setError(isPasskeyCancel(err) ? null : passkeyErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockSession(password);
      opened();
    } catch (err) {
      if (err instanceof AuthFnError && err.ended) {
        await logout(err.message);
        return;
      }
      setError(err instanceof Error ? err.message : 'The password could not be checked.');
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  if (!user || !locked) return null;

  return (
    <dialog
      ref={box}
      // pointer-events-auto: an open pop-up switches the page's clicks off on <body>.
      className="pointer-events-auto fixed inset-0 z-[1000] m-0 h-full max-h-none w-full max-w-none border-0 text-foreground flex items-center justify-center bg-gradient-to-br from-primary/10 via-background to-primary/20 backdrop-blur-xl p-4"
      aria-labelledby="idle-lock-title"
      // Stays until the password (or passkey) is right; a click here never counts as a click outside a pop-up.
      onCancel={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="w-full max-w-sm rounded-xl border bg-card shadow-2xl p-6 space-y-5 animate-fade-in">
        <div className="text-center space-y-3">
          <FirmLogo className="h-12 mx-auto object-contain" textClassName="text-base" />
          <div className="mx-auto h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
            <Lock className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h2 id="idle-lock-title" className="text-lg font-heading font-semibold text-primary">Screen locked</h2>
            <p className="text-sm text-muted-foreground mt-1">
              No activity for {minutes} minutes. {passkeyHere ? `Use ${biometricName()} or your password` : 'Enter your password'} to carry on, {user.firstName}.
            </p>
          </div>
        </div>
        {passkeyHere ? (
          <Button type="button" className="w-full h-12 gap-2 text-base" onClick={() => void unlockPasskey()} disabled={busy}>
            <Fingerprint className="h-5 w-5" /> Unlock with {biometricName()}
          </Button>
        ) : null}
        <form onSubmit={unlock} className="space-y-3">
          <PasswordInput
            autoFocus={!passkeyHere}
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className="h-11"
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <Button type="submit" variant={passkeyHere ? 'outline' : 'default'} className="w-full h-11" disabled={busy || !password}>
            {busy ? 'Checking...' : passkeyHere ? 'Unlock with password' : 'Unlock'}
          </Button>
        </form>
        <button
          type="button"
          onClick={() => void logout()}
          className="w-full text-xs text-muted-foreground hover:text-foreground flex items-center justify-center gap-1"
        >
          <LogOut className="h-3 w-3" /> Not {user.firstName}? Sign out
        </button>
      </div>
    </dialog>
  );
};

export default IdleLock;

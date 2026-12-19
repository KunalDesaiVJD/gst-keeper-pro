import React, { useEffect, useState } from 'react';
import { Fingerprint, Loader2 } from 'lucide-react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { PasswordInput } from '@/components/ui/password-input';
import { useAuth } from '@/contexts/AuthContext';
import {
  biometricName, confirmWithPasskey, confirmWithPassword, isPasskeyCancel, passkeyErrorMessage, passkeyReadyHere,
} from '@/lib/passkeys';
import { cn } from '@/lib/utils';

/**
 * A decision confirmed on a bottom sheet (approve, reject, sign off): what is
 * being decided, the facts, an optional reason, and one confirm button. A
 * `reasonRequired` sheet will not confirm without a reason.
 *
 * Face ID (Phase 6): with `confirmIdentity` (what is confirmed, logged), a
 * person with a passkey on this device confirms with Face ID / fingerprint,
 * the password always offered as the fallback; onConfirm then receives the
 * one-time confirmation token as its second argument. With no passkey on this
 * device the sheet confirms as before (no token).
 */
export const DecisionSheet: React.FC<{
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  summary?: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  reasonLabel?: string;
  reasonRequired?: boolean;
  confirmIdentity?: string;
  onConfirm: (reason: string, confirmToken?: string) => Promise<void> | void;
}> = ({ open, onOpenChange, title, summary, confirmLabel, destructive, reasonLabel, reasonRequired, confirmIdentity, onConfirm }) => {
  const { user } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [bio, setBio] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) { setUsePassword(false); setPassword(''); setError(null); return; }
    if (!confirmIdentity || !user) { setBio(false); return; }
    let live = true;
    void passkeyReadyHere(user.id).then((v) => { if (live) setBio(v); });
    return () => { live = false; };
  }, [open, confirmIdentity, user]);

  const blocked = busy || (reasonRequired && !reason.trim()) || (usePassword && !password);
  const done = async (token?: string) => {
    await onConfirm(reason.trim(), token);
    onOpenChange(false); setReason(''); setPassword(''); setUsePassword(false);
  };
  const confirm = async () => {
    setBusy(true); setError(null);
    try {
      if (confirmIdentity && usePassword) {
        await done(await confirmWithPassword(password, confirmIdentity));
      } else if (confirmIdentity && bio) {
        let token: string;
        try { token = await confirmWithPasskey(confirmIdentity); } catch (e) {
          setUsePassword(true);
          setError(isPasskeyCancel(e) ? `${biometricName()} was cancelled. Use your password, or try again.` : passkeyErrorMessage(e));
          return;
        }
        await done(token);
      } else {
        await done();
      }
    } catch (e) {
      setPassword('');
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const withBio = !!confirmIdentity && bio && !usePassword;
  return (
    <Drawer shouldScaleBackground={false} open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DrawerContent className="px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{title}</DrawerTitle>
        <DrawerDescription asChild><div className="mt-2 text-[15px] text-foreground/80">{summary}</div></DrawerDescription>
        {reasonLabel ? (
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">
            {reasonLabel}{reasonRequired ? ' (required)' : ''}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
              className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
          </label>
        ) : null}
        {confirmIdentity && usePassword ? (
          <label className="mt-4 flex flex-col gap-1.5 text-[13px] font-medium">
            Your password
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="h-11" />
          </label>
        ) : null}
        {error ? <p className="mt-3 text-[13px] text-destructive" role="alert">{error}</p> : null}
        <div className="mt-5 flex gap-2.5">
          <button type="button" onClick={() => onOpenChange(false)} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
          <button type="button" onClick={() => void confirm()} disabled={blocked}
            className={cn('flex h-12 flex-1 items-center justify-center gap-2 rounded-xl text-base font-semibold text-white disabled:opacity-50', destructive ? 'bg-destructive' : 'bg-primary')}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : withBio ? <Fingerprint className="h-5 w-5" aria-hidden /> : null}{confirmLabel}
          </button>
        </div>
        {withBio ? (
          <button type="button" onClick={() => setUsePassword(true)} disabled={busy}
            className="mt-3 h-11 w-full text-[15px] font-medium text-primary">Use password instead</button>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
};

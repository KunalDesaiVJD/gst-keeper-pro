import React, { useEffect, useState } from 'react';
import { Fingerprint, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { biometricName, confirmWithPasskey, isPasskeyCancel, passkeyErrorMessage, passkeyReadyHere } from '@/lib/passkeys';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';

interface SuperadminPasswordDialogProps {
  open: boolean;
  /** What is being confirmed, e.g. "Make Riya a GST Manager". */
  title: string;
  description?: string;
  confirmText?: string;
  onOpenChange: (open: boolean) => void;
  /** Runs the change with the password; resolves true when it went through (the dialog then closes). */
  onConfirm: (password: string) => Promise<boolean>;
}

/**
 * Asks the Firm Admin for their own password before a change only they may
 * make (giving or taking away the GST Manager level). The database checks
 * the password; this only collects it. With a passkey on this device the
 * Firm Admin may confirm with Face ID / fingerprint instead (19 Dec 2026):
 * onConfirm then gets a one-time confirmation token, which the database's
 * password check accepts in place of the password (auth_passkey_confirm_take,
 * docs/LOGIN_SECURITY.md §11).
 */
const SuperadminPasswordDialog: React.FC<SuperadminPasswordDialogProps> = ({
  open, title, description, confirmText = 'Confirm', onOpenChange, onConfirm,
}) => {
  const { user } = useAuth();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [passkeyHere, setPasskeyHere] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);

  useEffect(() => { if (!open) { setPassword(''); setBusy(false); setBioError(null); } }, [open]);
  useEffect(() => {
    if (!open || !user) return;
    let live = true;
    void passkeyReadyHere(user.id).then((v) => { if (live) setPasskeyHere(v); });
    return () => { live = false; };
  }, [open, user]);

  const withPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setBioError(null);
    try {
      const token = await confirmWithPasskey(title);
      if (await onConfirm(token)) onOpenChange(false);
    } catch (e) {
      setBioError(isPasskeyCancel(e) ? null : passkeyErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    try {
      if (await onConfirm(password)) onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              {title}
            </DialogTitle>
            <DialogDescription>
              {description || 'Only the Firm Admin can give or take away the GST Manager level. Enter your password to confirm.'}
            </DialogDescription>
          </DialogHeader>
          {passkeyHere ? (
            <div className="pt-4">
              <Button type="button" className="w-full gap-2" onClick={() => void withPasskey()} disabled={busy}>
                <Fingerprint className="h-4 w-4" /> {confirmText} with {biometricName()}
              </Button>
              {bioError ? <p className="mt-2 text-xs text-destructive">{bioError}</p> : null}
              <p className="mt-3 text-center text-xs text-muted-foreground">or with your password</p>
            </div>
          ) : null}
          <div className="space-y-2 py-4">
            <Label htmlFor="superadmin-password">Your password</Label>
            <PasswordInput
              id="superadmin-password"
              autoComplete="current-password"
              autoFocus={!passkeyHere}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={!password || busy}>{busy ? 'Checking…' : confirmText}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default SuperadminPasswordDialog;

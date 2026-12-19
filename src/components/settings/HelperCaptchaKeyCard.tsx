// Settings → Helper: the CAPTCHA service key that paired GST Keeper Helper PCs
// use for the built-in FastCaptcha solver or another CAPTCHA extension (duty helper_captcha_key_manage). The
// key is typed once and never shown again: only its masked form, who saved it,
// and when a Helper PC last read it. A Helper reads it at start and every hour.
import React, { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { WS_BTN, WS_CONTROL } from '@/components/workspace/theme';
import { Panel } from '@/components/notices/ui/Panel';
import { MoreMenu } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import { fmtAgo } from '@/lib/noticeFormat';
import {
  loadHelperCaptchaKeyStatus, looksLikeCaptchaKey, removeHelperCaptchaKey, saveHelperCaptchaKey,
} from '@/lib/helperCaptchaKey';
import { cn } from '@/lib/utils';

const QK = ['helper-captcha-key-status'];
const when = (at: string | null) => (at ? `${fmtAgo(at)} (${new Date(at).toLocaleString('en-IN')})` : '');

export const HelperCaptchaKeyCard: React.FC = () => {
  const uid = useId();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: QK, queryFn: loadHelperCaptchaKeyStatus, staleTime: 30_000, retry: false });
  const [provider, setProvider] = useState('FastCaptcha');
  const [key, setKey] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<null | 'save' | 'remove'>(null);

  const s = q.data;
  const typed = key.trim();
  const badFormat = typed.length > 0 && !looksLikeCaptchaKey(typed);

  const run = async (what: 'save' | 'remove') => {
    setBusy(what);
    try {
      const next = what === 'save' ? await saveHelperCaptchaKey(provider, typed, password) : await removeHelperCaptchaKey(password);
      qc.setQueryData(QK, next);
      setKey('');
      setPassword('');
      toast.success(what === 'save'
        ? 'CAPTCHA key saved. Each Helper PC picks it up within the hour, or at once from its tray menu.'
        : 'CAPTCHA key removed. Each Helper PC drops it at its next check.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title="Helper CAPTCHA key"
      info="Paired GST Keeper Helper PCs use a FastCaptcha key to fill GST portal login CAPTCHAs. The key is kept encrypted in Supabase Vault and never sent back to the browser. Saving or removing it asks for your own password."
      actions={s?.saved ? (
        <MoreMenu
          label="More actions for the CAPTCHA key"
          className="h-8 w-8"
          items={[{
            key: 'remove',
            label: busy === 'remove' ? 'Removing…' : 'Remove key',
            icon: <Trash2 />,
            destructive: true,
            disabled: !password || !!busy,
            reason: 'Type your password below to remove the key',
            onSelect: () => void run('remove'),
          }]}
        />
      ) : undefined}
    >
      {q.isLoading ? <Skeleton className="h-24 w-full" /> : q.error ? (
        <p className="text-sm text-destructive-strong">{(q.error as Error).message}</p>
      ) : (
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Saved key</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {s?.saved
                ? <><span className="font-mono">{s.masked}</span><Badge variant="success" className="text-[10px] font-normal">In use</Badge></>
                : <span className="text-muted-foreground">None saved</span>}
            </dd>
            {s?.saved && (<>
              <dt className="text-muted-foreground">Service</dt>
              <dd>{s.provider || <span className="text-muted-foreground">Not named</span>}</dd>
              <dt className="text-muted-foreground">Saved by</dt>
              <dd>{s.saved_by_name ?? 'Unknown'}{s.saved_at ? `, ${when(s.saved_at)}` : ''}</dd>
              <dt className="text-muted-foreground">Helper PCs</dt>
              <dd>{s.devices_read ? `${s.devices_read} read this key, the last ${when(s.last_device_read)}` : 'None has read this key yet'}</dd>
            </>)}
          </dl>

          <form className="space-y-2 border-t pt-3" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (looksLikeCaptchaKey(typed) && password) run('save'); }}>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{s?.saved ? 'Change the key' : 'Save a key'}</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor={`${uid}-svc`} className="text-xs text-muted-foreground">Service (optional)</label>
                <Input id={`${uid}-svc`} value={provider} maxLength={80} onChange={(e) => setProvider(e.target.value)} className={WS_CONTROL} />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-key`} className="text-xs text-muted-foreground">{s?.saved ? 'Replace with a new key' : 'Key'}</label>
                <Input id={`${uid}-key`} type="password" autoComplete="new-password" spellCheck={false}
                  value={key} onChange={(e) => setKey(e.target.value)} className={cn(WS_CONTROL, 'font-mono')} aria-invalid={badFormat} />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-pw`} className="text-xs text-muted-foreground">Your password (to save or remove)</label>
                <Input id={`${uid}-pw`} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={WS_CONTROL} />
              </div>
            </div>
            {badFormat && <p className="text-xs text-destructive-strong">A key is 8 to 500 characters with no spaces.</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {s?.saved && <span className="mr-auto text-xs text-muted-foreground">Your password is needed to save or to remove the key (More menu).</span>}
              <Button type="submit" size="sm" className={WS_BTN} disabled={!looksLikeCaptchaKey(typed) || !password || !!busy}>
                {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />} Save
              </Button>
            </div>
          </form>
        </div>
      )}
    </Panel>
  );
};

import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Ban, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import { WS_BTN, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR } from '@/components/workspace/theme';
import { browserLabel, loadTrustedDevices, revokeTrustedDevice, type TrustedDevice } from '@/lib/authSession';

const fmt = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso)) : '');
const fmtDay = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(iso));

/**
 * Devices that skip the authenticator code for 30 days (migration
 * 20261206130000): each was trusted by its person after a correct code. A
 * revoked device asks for the code at its next sign-in. The seller's login is
 * never trusted.
 */
const TrustedDevicesCard: React.FC = () => {
  const confirm = useConfirm();
  const [rows, setRows] = useState<TrustedDevice[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await loadTrustedDevices()); } catch (e) { toast.error((e as Error).message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (d: TrustedDevice, all: boolean) => {
    const who = d.display_name || 'this person';
    const ok = await confirm({
      title: all ? `Revoke every trusted device of ${who}?` : 'Revoke this trusted device?',
      description: all
        ? `${who} will be asked for the authenticator code at the next sign-in on every device.`
        : `${browserLabel(d.user_agent) || 'This device'} will ask ${who} for the authenticator code at the next sign-in. Anyone signed in there now stays signed in.`,
      confirmText: 'Revoke',
      destructive: true,
    });
    if (!ok) return;
    try {
      const n = await revokeTrustedDevice(all ? { userId: d.user_id } : { id: d.id });
      toast.success(n === 1 ? '1 device revoked.' : `${n} devices revoked.`);
      await load();
    } catch (e) { toast.error((e as Error).message); }
  };

  const perPerson = rows.reduce<Record<string, number>>((m, d) => { m[d.user_id] = (m[d.user_id] ?? 0) + 1; return m; }, {});

  return (
    <SectionCard
      title={<span className="flex items-center gap-2"><MonitorSmartphone className="h-4 w-4 text-primary" /> Trusted devices</span>}
      description="After a correct authenticator code a person may trust the computer and browser for 30 days, so it does not ask for the code again there. A new device always asks. The seller's login is never trusted. Revoke a device to have it ask again."
      actions={(
        <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
        </Button>
      )}
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No device is trusted now.</p>
      ) : (
        <div className={WS_TABLE_WRAP}>
          <table className={WS_TABLE} aria-label="Trusted devices">
            <thead>
              <tr>
                <th className={WS_TH}>Person</th>
                <th className={WS_TH}>Device</th>
                <th className={WS_TH}>Trusted on</th>
                <th className={WS_TH}>Last used</th>
                <th className={WS_TH}>Asks again on</th>
                <th className={WS_TH} />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={WS_TR}>
                  <td className={WS_TD}>
                    {d.display_name || '—'}
                    {d.user_kind === 'client' && <Badge variant="secondary" className="ml-2">Client</Badge>}
                  </td>
                  <td className={cn(WS_TD, 'text-xs')}>
                    {browserLabel(d.user_agent) || 'Unknown browser'}
                    {d.ip && <span className="block font-mono text-muted-foreground">{d.ip}</span>}
                  </td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmt(d.created_at)}</td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                    {fmt(d.last_used_at) || 'Never'}
                    {d.last_ip && d.last_ip !== d.ip && <span className="block font-mono text-muted-foreground">{d.last_ip}</span>}
                  </td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmtDay(d.expires_at)}</td>
                  <td className={cn(WS_TD, 'text-right whitespace-nowrap')}>
                    <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void revoke(d, false)}>
                      <Ban className="h-3.5 w-3.5" /> Revoke
                    </Button>
                    {perPerson[d.user_id] > 1 && (
                      <Button variant="ghost" size="sm" className={cn(WS_BTN, 'ml-1')} onClick={() => void revoke(d, true)}>
                        Revoke all {perPerson[d.user_id]}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
};

export default TrustedDevicesCard;

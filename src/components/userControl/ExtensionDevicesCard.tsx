import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Ban, Chrome, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import { WS_BTN, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR } from '@/components/workspace/theme';
import { listExtensionDevices, revokeExtensionDevice, type ExtensionDevice } from '@/lib/portalSecrets';

const fmt = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso)) : '');

/**
 * The Chromes whose GST Keeper extension may read clients' portal passwords
 * (migration 20261206120000): each was paired when a staff member signed in
 * to the app in it. Revoking one stops its reads at once; the next sign-in
 * in that Chrome pairs it again.
 */
const ExtensionDevicesCard: React.FC = () => {
  const confirm = useConfirm();
  const [rows, setRows] = useState<ExtensionDevice[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await listExtensionDevices()); } catch (e) { toast.error((e as Error).message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (d: ExtensionDevice) => {
    const ok = await confirm({
      title: 'Revoke this Chrome?',
      description: `${d.label || 'This Chrome'} stops reading clients' portal passwords at once. It is paired again the next time a staff member signs in to GST Keeper in it.`,
      confirmText: 'Revoke',
      destructive: true,
    });
    if (!ok) return;
    try { await revokeExtensionDevice(d.id); toast.success('Revoked.'); await load(); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <SectionCard
      title={<span className="flex items-center gap-2"><Chrome className="h-4 w-4 text-primary" /> Paired Chromes</span>}
      description="The extension reads a client's GST portal password only in a Chrome paired here, which happens by itself when a staff member signs in to GST Keeper in it. Every read is recorded."
      actions={(
        <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
        </Button>
      )}
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No Chrome is paired yet.</p>
      ) : (
        <div className={WS_TABLE_WRAP}>
          <table className={WS_TABLE} aria-label="Paired Chromes">
            <thead>
              <tr>
                <th className={WS_TH}>Chrome</th>
                <th className={WS_TH}>Paired</th>
                <th className={WS_TH}>Last read</th>
                <th className={cn(WS_TH, 'text-right')}>Passwords read</th>
                <th className={WS_TH}>State</th>
                <th className={WS_TH} />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={WS_TR}>
                  <td className={WS_TD}>{d.label || 'Chrome'}</td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmt(d.paired_at)}{d.paired_by_name ? ` by ${d.paired_by_name}` : ''}</td>
                  <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{fmt(d.last_used_at) || 'Never'}</td>
                  <td className={WS_TD_NUM}>{Number(d.reads).toLocaleString('en-IN')}</td>
                  <td className={WS_TD}>{d.revoked_at ? <Badge variant="destructive">Revoked {fmt(d.revoked_at)}</Badge> : <Badge variant="success">Active</Badge>}</td>
                  <td className={cn(WS_TD, 'text-right')}>
                    {!d.revoked_at && (
                      <Button variant="outline" size="sm" className={WS_BTN} onClick={() => void revoke(d)}>
                        <Ban className="h-3.5 w-3.5" /> Revoke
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

export default ExtensionDevicesCard;

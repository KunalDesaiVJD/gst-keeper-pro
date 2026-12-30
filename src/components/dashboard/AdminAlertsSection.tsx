import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { BellRing, Building2, Check, CheckCheck, Globe2, LockOpen, UserPlus } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { Button } from '@/components/ui/button';
import { SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import { WS_BTN } from '@/components/workspace/theme';
import { acknowledgeAdminAlerts, annualAlertPath, loadAdminAlerts, type AdminAlert } from '@/lib/authSession';

const fmtIst = (iso: string) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}).format(new Date(iso));

/**
 * The administrator's alerts (login security, 6 Dec 2026): every new client
 * any user adds (one added by someone else waits for approval, 11 Dec 2026),
 * every new staff user, and every user whose sign-ins this financial year have come
 * from more than 3 IP addresses, and every GSTR-9 / 9C filed while its working
 * was not locked, unlocked after filing, or allowed by exception (30 Dec 2026). Who sees them is decided in the database
 * (admin_alert_viewer); for anyone else the list is empty and the card hides.
 */
const AdminAlertsSection: React.FC = () => {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setAlerts(await loadAdminAlerts()); } catch { setAlerts([]); }
  }, []);

  const viewer = !!user && can('view_admin_alerts');
  useEffect(() => { if (viewer) void load(); }, [viewer, load]);
  useLiveChanges(['admin_alerts'], { enabled: viewer, own: true }, async () => setAlerts(await loadAdminAlerts()));

  const ack = async (ids?: number[]) => {
    setBusy(true);
    try {
      await acknowledgeAdminAlerts(ids);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Not cleared.');
    } finally {
      setBusy(false);
    }
  };

  if (!can('view_admin_alerts') || alerts.length === 0) return null;
  const clients = alerts.filter((a) => a.kind === 'new_client').length;
  const users = alerts.filter((a) => a.kind === 'new_user').length;
  const locks = alerts.filter((a) => a.kind === 'annual_lock').length;
  const ips = alerts.length - clients - users - locks;

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <BellRing className="h-4 w-4 text-primary" />
          Alerts for the administrator
          <Badge variant="warning">{alerts.length}</Badge>
        </span>
      }
      description={[
        locks ? `${locks} GSTR-9 / 9C lock alert${locks === 1 ? '' : 's'}` : '',
        clients ? `${clients} new client${clients === 1 ? '' : 's'} added` : '',
        users ? `${users} new user${users === 1 ? '' : 's'} added` : '',
        ips ? `${ips} sign-in alert${ips === 1 ? '' : 's'} (more than 3 IP addresses this financial year)` : '',
      ].filter(Boolean).join(' · ')}
      actions={
        <Button variant="outline" size="sm" className={WS_BTN} disabled={busy} onClick={() => void ack()}>
          <CheckCheck className="h-3.5 w-3.5" /> Mark all seen
        </Button>
      }
    >
      <ul className="divide-y rounded-md border">
        {alerts.slice(0, 20).map((a) => (
          <li key={a.id} className="flex items-start gap-3 px-3 py-2 text-sm">
            {a.kind === 'new_client'
              ? <Building2 className="h-4 w-4 mt-0.5 text-primary shrink-0" />
              : a.kind === 'new_user'
                ? <UserPlus className="h-4 w-4 mt-0.5 text-primary shrink-0" />
                : a.kind === 'annual_lock'
                  ? <LockOpen className="h-4 w-4 mt-0.5 text-destructive shrink-0" />
                  : <Globe2 className="h-4 w-4 mt-0.5 text-warning shrink-0" />}
            <div className="min-w-0 flex-1">
              <button
                type="button"
                className="font-medium text-left hover:underline"
                onClick={() => navigate(a.kind === 'new_client' && a.client_id ? `/edit-client/${a.client_id}`
                  : a.kind === 'new_user' ? '/user-control'
                    : a.kind === 'annual_lock' ? annualAlertPath(a) : '/user-control?tab=security')}
              >
                {a.title}
              </button>
              {a.detail && <p className="text-xs text-muted-foreground break-words">{a.detail}</p>}
            </div>
            <span className="text-xs text-muted-foreground whitespace-nowrap">{fmtIst(a.at)}</span>
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} title="Mark seen" onClick={() => void ack([a.id])}>
              <Check className="h-3.5 w-3.5" />
            </Button>
          </li>
        ))}
      </ul>
      {alerts.length > 20 && <p className="mt-2 text-xs text-muted-foreground">And {alerts.length - 20} more.</p>}
    </SectionCard>
  );
};

export default AdminAlertsSection;

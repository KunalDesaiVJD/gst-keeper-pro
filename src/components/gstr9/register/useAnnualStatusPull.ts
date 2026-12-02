import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { currentActorId } from '@/lib/changeLogHeaders';
import { annualPeriodOf, type PortalFiling } from '@/lib/gstr9/filedStatus';
import type { FilingPullRow } from './FilingPullDialog';

type Filings = Map<string, { g9: PortalFiling | null; g9c: PortalFiling | null }>;

/**
 * The GSTR-9 / 9C filed-status Pull, shared by the Annual Return home (every
 * client, or one row's button) and a client's working: the extension's
 * answer, the confirmation dialog (with each client's saved portal login),
 * the start, and re-reading the status every 15 s until every client picked
 * has been tried.
 */
export function useAnnualStatusPull(financialYear: string, filings: Filings, reload: () => void | Promise<void>) {
  const [ext, setExt] = useState<{ ready: boolean; version: string | null }>({ ready: false, version: null });
  const [dialog, setDialog] = useState<{ loading: boolean; rows: FilingPullRow[]; single: boolean } | null>(null);
  const [pulling, setPulling] = useState<{ ids: string[]; since: number } | null>(null);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) setExt({ ready: true, version: typeof d.version === 'string' ? d.version : null });
      const res = d.__gstkPullSectionAllClientsResult as { ok?: boolean; error?: string; count?: number } | undefined;
      if (res && e.source === window) {
        setPulling((cur) => {
          if (!cur) return cur;
          if (res.ok) toast.info(`Portal tab opened: ${res.count ?? ''} client${res.count === 1 ? '' : 's'} to log in. Type each CAPTCHA; the status fills in here as each is read.`);
          else { toast.error('The pull did not start: ' + (res.error || 'the extension gave no reason')); return null; }
          return cur;
        });
      }
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, '*');
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    return () => { window.removeEventListener('message', onMsg); clearTimeout(t1); clearTimeout(t2); };
  }, []);

  // While a pull runs, read the status again every 15 s (at most ~2 min a client).
  useEffect(() => {
    if (!pulling) return;
    const until = pulling.since + Math.max(5, pulling.ids.length * 2) * 60_000;
    const t = setInterval(() => {
      if (Date.now() > until) { setPulling(null); return; }
      void reload();
    }, 15_000);
    return () => clearInterval(t);
  }, [pulling, reload]);

  // Over once every client it took has been tried since it started.
  useEffect(() => {
    if (!pulling) return;
    const done = pulling.ids.filter((id) => {
      const fl = filings.get(id);
      const t = Math.max(Date.parse(fl?.g9?.triedAt ?? '') || 0, Date.parse(fl?.g9?.pulledAt ?? '') || 0);
      return t >= pulling.since - 60_000;
    }).length;
    if (done >= pulling.ids.length) { setPulling(null); toast.success(`GSTR-9 / 9C filed status read for ${done} client${done === 1 ? '' : 's'}.`); }
  }, [filings, pulling]);

  /** Opens the confirmation for these clients (one client: the pull is offered whatever the portal last said). */
  const open = useCallback(async (rows: FilingPullRow[]) => {
    const single = rows.length === 1;
    setDialog({ loading: true, rows, single });
    try {
      const creds = new Map<string, { gst_user_id: string | null; portal_login_issue: string | null }>();
      const ids = rows.map((r) => r.id);
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase.from('clients').select('id, gst_user_id, portal_login_issue').in('id', ids.slice(i, i + 200));
        if (error) throw new Error(error.message);
        (data ?? []).forEach((c) => creds.set(c.id, c));
      }
      setDialog({
        loading: false,
        single,
        rows: rows.map((r) => {
          const c = creds.get(r.id);
          return { ...r, blocked: !c?.gst_user_id ? 'No saved GST portal login' : c.portal_login_issue ? 'Portal password refused: fix it in Notices · Settings' : null };
        }),
      });
    } catch (e) {
      toast.error('Could not read the portal logins: ' + (e instanceof Error ? e.message : String(e)));
      setDialog({ loading: false, rows, single });
    }
  }, []);

  const start = useCallback((ids: string[]) => {
    setDialog(null);
    const period = annualPeriodOf(financialYear);
    if (!period || !ids.length) return;
    setPulling({ ids, since: Date.now() });
    window.postMessage({ __gstkPullSectionAllClients: { mode: 'annual_status_pull', period_month: period, clientIds: ids, actorId: currentActorId() } }, '*');
    toast.info(`Pulling the GSTR-9 / 9C filed status of ${ids.length === 1 ? 'this client' : `${ids.length} clients`} in a portal tab: type the CAPTCHA at login.`);
  }, [financialYear]);

  return {
    ext,
    pulling,
    open,
    dialogProps: {
      open: !!dialog,
      loading: !!dialog?.loading,
      single: !!dialog?.single,
      financialYear,
      rows: dialog?.rows ?? [],
      extReady: ext.ready,
      extVersion: ext.version,
      onCancel: () => setDialog(null),
      onConfirm: start,
    },
  };
}

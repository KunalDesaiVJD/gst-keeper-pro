import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { currentActorId } from '@/lib/changeLogHeaders';
import { compareVersions } from '@/lib/extensionVersion';
import { ANNUAL_PDF_PULL_VERSION, annualPeriodOf } from '@/lib/gstr9/filedStatus';
import type { AnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import type { FilingPullRow } from './FilingPullDialog';

type Filings = Map<string, AnnualFilings>;

/**
 * The GSTR-9 / 9C filed-status Pull, shared by the Annual Return home (every
 * client, or one row's button) and a client's working: the extension's
 * answer, the confirmation dialog (with each client's saved portal login),
 * the start, and re-reading the status every 15 s until every client picked
 * has been tried. One client whose working is locked, with extension 0.20.3 or later also downloads
 * the filed GSTR-9 / 9C PDF (mode annual_pdf_pull, 2 Dec 2026); several
 * clients, or one whose working is still open, read the status only (annual_status_pull).
 */
export function useAnnualStatusPull(financialYear: string, filings: Filings, reload: () => void | Promise<void>) {
  const [ext, setExt] = useState<{ ready: boolean; version: string | null }>({ ready: false, version: null });
  const [dialog, setDialog] = useState<{ loading: boolean; rows: FilingPullRow[]; single: boolean } | null>(null);
  const [pulling, setPulling] = useState<{ ids: string[]; since: number; pdf: boolean } | null>(null);
  const pdfCapable = !!ext.version && compareVersions(ext.version, ANNUAL_PDF_PULL_VERSION) >= 0;

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) setExt({ ready: true, version: typeof d.version === 'string' ? d.version : null });
      if (e.source !== window) return;
      const all = d.__gstkPullSectionAllClientsResult as { ok?: boolean; error?: string; count?: number } | undefined;
      const one = d.__gstkPullSectionResult as { ok?: boolean; error?: string } | undefined;
      const res = all ?? one;
      if (!res) return;
      setPulling((cur) => {
        // Another screen's Pull answers on the same channel: only ours counts.
        if (!cur || (one && !cur.pdf) || (all && cur.pdf)) return cur;
        if (!res.ok) { toast.error('The pull did not start: ' + (res.error || 'the extension gave no reason')); return null; }
        if (all) toast.info(`Portal tab opened: ${all.count ?? ''} client${all.count === 1 ? '' : 's'} to log in. Type each CAPTCHA; the status fills in here as each is read.`);
        else toast.info('Portal tab opened: type the CAPTCHA. The status and the filed PDFs fill in here once read.');
        return cur;
      });
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    return () => { window.removeEventListener('message', onMsg); clearTimeout(t1); clearTimeout(t2); };
  }, []);

  // While a pull runs, read the status again every 15 s (at most ~2 min a client, 6 for a PDF pull).
  useEffect(() => {
    if (!pulling) return;
    const until = pulling.since + Math.max(pulling.pdf ? 6 : 5, pulling.ids.length * 2) * 60_000;
    const t = setInterval(() => {
      if (Date.now() > until) { setPulling(null); return; }
      void reload();
    }, 15_000);
    return () => clearInterval(t);
  }, [pulling, reload]);

  // Over once every client it took has been tried since it started (a PDF pull: both PDF rows).
  useEffect(() => {
    if (!pulling) return;
    const after = (iso: string | null | undefined) => (Date.parse(iso ?? '') || 0) >= pulling.since - 60_000;
    const done = pulling.ids.filter((id) => {
      const fl = filings.get(id);
      if (pulling.pdf) return after(fl?.p9?.triedAt) && after(fl?.p9c?.triedAt);
      return after(fl?.g9?.triedAt) || after(fl?.g9?.pulledAt);
    }).length;
    if (done < pulling.ids.length) return;
    setPulling(null);
    if (pulling.pdf) {
      const fl = filings.get(pulling.ids[0]);
      const got = [fl?.p9?.url ? 'GSTR-9' : '', fl?.p9c?.url ? 'GSTR-9C' : ''].filter(Boolean);
      if (got.length) toast.success(`Filed ${got.join(' and ')} PDF downloaded. Open it from the PDF link next to the status.`);
      else toast.warning(`Filed status read; no PDF stored: ${fl?.p9?.note ?? 'see the status tooltip'}.`);
    } else toast.success(`GSTR-9 / 9C filed status read for ${done} client${done === 1 ? '' : 's'}.`);
  }, [filings, pulling]);

  /** Opens the confirmation for these clients (one client: the pull is offered whatever the portal last said). */
  const open = useCallback(async (rows: FilingPullRow[]) => {
    const single = rows.length === 1;
    setDialog({ loading: true, rows, single });
    try {
      const creds = new Map<string, { gst_user_id: string | null; portal_login_issue: string | null }>();
      const locked = new Set<string>();
      const ids = rows.map((r) => r.id);
      for (let i = 0; i < ids.length; i += 200) {
        const part = ids.slice(i, i + 200);
        const { data, error } = await supabase.from('clients').select('id, gst_user_id, portal_login_issue').in('id', part);
        if (error) throw new Error(error.message);
        (data ?? []).forEach((c) => creds.set(c.id, c));
        // The filed PDF is pulled only once the working is Reviewed & locked (16 Dec 2026; the database
        // refuses it too); the status is read for an open one as well (30 Dec 2026, §61).
        const { data: per, error: perr } = await supabase.from('annual_return_periods').select('client_id, status')
          .eq('financial_year', financialYear).in('client_id', part);
        if (perr) throw new Error(perr.message);
        (per ?? []).forEach((p) => { if (p.status === 'locked') locked.add(p.client_id); });
      }
      setDialog({
        loading: false,
        single,
        rows: rows.map((r) => {
          const c = creds.get(r.id);
          return {
            ...r,
            locked: locked.has(r.id),
            blocked: !c?.gst_user_id ? 'No saved GST portal login' : c.portal_login_issue ? 'Portal password refused: fix it in Notices · Settings' : null,
          };
        }),
      });
    } catch (e) {
      toast.error('Could not read the portal logins and lock status: ' + (e instanceof Error ? e.message : String(e)));
      // Nothing is pulled while the lock status is unknown.
      setDialog({ loading: false, rows: rows.map((r) => ({ ...r, blocked: r.blocked ?? 'Could not check that the working is locked' })), single });
    }
  }, [financialYear]);

  const start = useCallback((ids: string[]) => {
    setDialog(null);
    const period = annualPeriodOf(financialYear);
    if (!period || !ids.length) return;
    const pdf = ids.length === 1 && pdfCapable && !!dialog?.rows.find((r) => r.id === ids[0])?.locked;
    setPulling({ ids, since: Date.now(), pdf });
    if (pdf) {
      window.postMessage({ __gstkPullSection: { clientId: ids[0], mode: 'annual_pdf_pull', period_month: period, period_months: [period], actorId: currentActorId() } }, window.location.origin);
      toast.info('Pulling this client\'s GSTR-9 / 9C filed status and filed PDF in a portal tab: type the CAPTCHA at login.');
      return;
    }
    window.postMessage({ __gstkPullSectionAllClients: { mode: 'annual_status_pull', period_month: period, clientIds: ids, actorId: currentActorId() } }, window.location.origin);
    toast.info(`Pulling the GSTR-9 / 9C filed status of ${ids.length === 1 ? 'this client' : `${ids.length} clients`} in a portal tab: type the CAPTCHA at login.`);
  }, [financialYear, pdfCapable, dialog]);

  return {
    ext,
    pulling,
    open,
    dialogProps: {
      open: !!dialog,
      loading: !!dialog?.loading,
      single: !!dialog?.single,
      pdfCapable: pdfCapable && !!dialog?.rows[0]?.locked,
      financialYear,
      rows: dialog?.rows ?? [],
      extReady: ext.ready,
      extVersion: ext.version,
      onCancel: () => setDialog(null),
      onConfirm: start,
    },
  };
}

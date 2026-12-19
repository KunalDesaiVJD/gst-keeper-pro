import React, { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useExtensionBridge } from '@/hooks/useExtensionBridge';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import {
  cellTotal, T15_CODE, T15_COLS, T15_KEYS, t15ForDoc, T15Basis, T15Figures, T15Key, T15Result, typedOverCount,
} from '@/lib/gstr9/t15Portal';
import { loadT15Sources, t15From, T15Loaded } from '@/lib/gstr9/t15PortalLoad';
import type { Gstr9ManualDoc } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { Note } from '../ui';
import { useWorkspace } from '../WorkspaceContext';

const ROW_LABEL: Record<T15Key, string> = {
  refundClaimed: 'Total refund claimed',
  refundSanctioned: 'Total refund sanctioned',
  refundRejected: 'Total refund rejected',
  refundPending: 'Total refund pending',
  demandTotal: 'Total demand of taxes',
  demandPaid: 'Total taxes paid in respect of E',
  demandPending: 'Total demands pending out of E',
};
const COL_LABEL: Record<string, string> = { i: 'Integrated', c: 'Central', s: 'State/UT', x: 'Cess', interest: 'Interest', penalty: 'Penalty', lateFee: 'Late fee', others: 'Others' };
export const T15_BASIS_LABEL: Record<T15Basis, string> = {
  in_fy: 'Refunds filed and demand orders issued in the FY',
  of_fy: 'Refunds for a period of the FY and demands for the FY',
};
const STALE_DAYS = 7;
const daysSince = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 86_400_000 : Infinity);

const docT15 = (g: Gstr9ManualDoc) => g.t15 as unknown as Partial<Record<T15Key, Partial<Record<string, number>>>>;
const isBlank = (g: Gstr9ManualDoc) => !g.t15Portal && T15_KEYS.every((k) => T15_COLS.every((c) => !Number(docT15(g)[k]?.[c] ?? 0)));
const sameAs = (g: Gstr9ManualDoc, f: T15Figures) => T15_KEYS.every((k) => T15_COLS.every((c) => Math.abs(Number(docT15(g)[k]?.[c] ?? 0) - f[k][c]) < 0.5));

/**
 * GSTR-9 Table 15 from the refunds and demand orders the Notices & Litigation sync
 * holds (t15Portal.ts): run() reads them; a blank Table 15 is filled straight away,
 * anything else opens the comparison to apply. `dialog` must be rendered by the caller.
 */
export function useT15Portal() {
  const { client, financialYear, docs, update, readOnly } = useWorkspace();
  const bridge = useExtensionBridge();
  const g = docs.gstr9;
  const [loaded, setLoaded] = useState<T15Loaded | null>(null);
  const [basis, setBasis] = useState<T15Basis>(g.t15Portal?.basis ?? 'in_fy');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const result = useMemo<T15Result | null>(() => (loaded ? t15From(loaded, financialYear, basis) : null), [loaded, financialYear, basis]);

  const apply = useCallback((res: T15Result, l: T15Loaded, b: T15Basis, quiet = false) => {
    if (readOnly) return;
    const figures = t15ForDoc(res.figures);
    update('gstr9', (d) => ({
      ...d,
      t15: figures as unknown as Gstr9ManualDoc['t15'],
      f: d.f ? Object.fromEntries(Object.entries(d.f).filter(([k]) => !k.startsWith('t15.'))) : d.f,
      t15Portal: {
        appliedAt: new Date().toISOString(),
        basis: b,
        refunds: res.refunds.filter((r) => r.included).length,
        demands: res.demands.filter((r) => r.included).length,
        syncedAt: l.sync.refunds,
        applied: figures as unknown as Record<string, Record<string, number>>,
      },
    }), { action: 'Filled GSTR-9 Table 15 from the portal refunds and demand orders' });
    if (!quiet) toast.success('Table 15 filled from the portal refunds and demand orders.');
  }, [readOnly, update]);

  /** auto: called by "Pull from portal" — fills a blank Table 15 without asking. */
  const run = useCallback(async (opts: { auto?: boolean } = {}) => {
    setLoading(true);
    try {
      const l = await loadT15Sources(client.id);
      setLoaded(l);
      const b = g.t15Portal?.basis ?? basis;
      const res = t15From(l, financialYear, b);
      const found = res.refunds.some((r) => r.included) || res.demands.some((r) => r.included);
      const stale = daysSince(l.sync.refunds) > STALE_DAYS;
      if (opts.auto && !readOnly && found && isBlank(g) && !res.warnings.length && !stale) {
        apply(res, l, b, true);
        toast.success(`Table 15 filled from ${res.refunds.filter((r) => r.included).length} refund application(s) and ${res.demands.filter((r) => r.included).length} demand order(s) of FY ${financialYear}.`, { duration: 8000 });
        return;
      }
      if (opts.auto && sameAs(g, t15ForDoc(res.figures)) && !stale) {
        if (found) toast.info('Table 15 already matches the portal refunds and demand orders.');
        return;
      }
      setOpen(true);
    } catch (e) {
      toast.error(`Table 15: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [client.id, g, basis, financialYear, readOnly, apply]);

  const syncNow = useCallback(async () => {
    if (!bridge.ready) { toast.error('The GST Keeper Helper is not connected on this PC, so the refunds cannot be synced from here.'); return; }
    const res = await bridge.startPull('notices_bundle', [client.id]);
    if (res.ok) toast.success(`Syncing ${client.name}'s notices, refunds and DRC-03s from the portal. Type the CAPTCHA in the portal tab; then press Read again here.`, { duration: 10000 });
    else toast.error(res.error || 'The sync did not start.');
  }, [bridge, client.id, client.name]);

  const dialog = (
    <T15PortalDialog
      open={open}
      onOpenChange={setOpen}
      result={result}
      loaded={loaded}
      basis={basis}
      onBasis={setBasis}
      current={g}
      readOnly={readOnly}
      loading={loading}
      busySync={bridge.busy}
      onReload={() => void run()}
      onSync={() => void syncNow()}
      onApply={() => { if (result && loaded) { apply(result, loaded, basis); setOpen(false); } }}
    />
  );
  const typedOver = typedOverCount(docT15(g), g.t15Portal?.applied as unknown as T15Figures | undefined);
  return { run, loading, dialog, meta: g.t15Portal ?? null, typedOver };
}

const Money: React.FC<{ v: number; muted?: boolean }> = ({ v, muted }) => (
  <span className={cn('tabular-nums', muted && 'text-muted-foreground')}>{fmtMoney(v)}</span>
);

const T15PortalDialog: React.FC<{
  open: boolean;
  onOpenChange: (o: boolean) => void;
  result: T15Result | null;
  loaded: T15Loaded | null;
  basis: T15Basis;
  onBasis: (b: T15Basis) => void;
  current: Gstr9ManualDoc;
  readOnly: boolean;
  loading: boolean;
  busySync: boolean;
  onReload: () => void;
  onSync: () => void;
  onApply: () => void;
}> = ({ open, onOpenChange, result, loaded, basis, onBasis, current, readOnly, loading, busySync, onReload, onSync, onApply }) => {
  const { financialYear } = useWorkspace();
  const figures = result ? t15ForDoc(result.figures) : null;
  const cur = docT15(current);
  const stale = loaded ? daysSince(loaded.sync.refunds) > STALE_DAYS : false;
  const typed = typedOverCount(cur, current.t15Portal?.applied as unknown as T15Figures | undefined);
  const refundsIn = result?.refunds.filter((r) => r.included) ?? [];
  const refundsOut = result?.refunds.filter((r) => !r.included && !/^(Not (filed|for)|Nil refund)/.test(r.note ?? '')) ?? [];
  const demandsIn = result?.demands.filter((r) => r.included) ?? [];
  const demandsOut = result?.demands.filter((r) => !r.included && !/^Not (issued|a demand)/.test(r.note ?? '')) ?? [];
  const th = 'px-2 py-1.5 text-right text-[11px] font-semibold text-muted-foreground';
  const td = 'px-2 py-1 text-right text-xs';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-6xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Table 15 from the portal refunds and demand orders</DialogTitle>
          <DialogDescription>
            FY {financialYear}. Read from the refund applications (RFD-01, RFD-04, RFD-06) and demand orders (DRC-07) that the
            Notices &amp; Litigation sync keeps for this client, with the payments and appeal pre-deposits recorded against them.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Count:</span>
          {(['in_fy', 'of_fy'] as T15Basis[]).map((b) => (
            <Button key={b} size="sm" variant={basis === b ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => onBasis(b)}>
              {T15_BASIS_LABEL[b]}{b === 'in_fy' ? ' (firm default)' : ''}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>Refunds last synced: <span className="text-foreground">{loaded?.sync.refunds ? fmtWhen(loaded.sync.refunds) : 'never'}</span></span>
          <span>Notices last synced: <span className="text-foreground">{loaded?.sync.notices ? fmtWhen(loaded.sync.notices) : 'never'}</span></span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onSync} disabled={busySync}>
            {busySync ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />} Sync this client from the portal
          </Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onReload} disabled={loading}>
            {loading && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Read again
          </Button>
        </div>
        {stale && (
          <Note tone="warn">
            The refunds were last synced {loaded?.sync.refunds ? fmtWhen(loaded.sync.refunds) : 'never'}. Sync this client from the portal first, so a refund
            filed or an order issued since is not missed; then press Read again.
          </Note>
        )}
        {typed > 0 && <Note tone="warn">{typed} cell{typed === 1 ? ' was' : 's were'} typed over since Table 15 was last filled from the portal. Apply replaces them.</Note>}

        {figures && (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full border-collapse">
              <thead className="bg-muted/40">
                <tr>
                  <th className="px-2 py-1.5 text-left text-[11px] font-semibold text-muted-foreground">Details</th>
                  {T15_COLS.map((c) => <th key={c} className={th}>{COL_LABEL[c]}</th>)}
                  <th className={th}>In the working</th>
                </tr>
              </thead>
              <tbody>
                {T15_KEYS.map((k) => {
                  const now = T15_COLS.reduce((s, c) => s + Number(cur[k]?.[c] ?? 0), 0);
                  const differs = Math.abs(now - cellTotal(figures[k])) >= 0.5;
                  return (
                    <tr key={k} className="border-t">
                      <td className="px-2 py-1 text-xs"><span className="mr-1 text-[10px] text-muted-foreground">{T15_CODE[k]}</span>{ROW_LABEL[k]}</td>
                      {T15_COLS.map((c) => <td key={c} className={td}><Money v={figures[k][c]} muted={!figures[k][c]} /></td>)}
                      <td className={cn(td, differs && 'bg-amber-50 text-amber-900')} title={differs ? 'Differs from the portal figures' : undefined}><Money v={now} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {result && result.warnings.length > 0 && (
          <Note tone="warn">
            <div className="space-y-0.5">
              <div className="font-medium"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Check before filing</div>
              {result.warnings.map((w) => <div key={w}>{w}</div>)}
            </div>
          </Note>
        )}

        {result && (
          <div className="grid gap-3 lg:grid-cols-2">
            <SourceList
              title={`Refund applications (${refundsIn.length})`}
              empty="No refund application in this FY."
              rows={refundsIn.map((r) => ({
                key: r.arn,
                head: <>{r.arn} {r.outcome && <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">{r.outcome}</Badge>} <span className="text-muted-foreground">· {r.type ?? 'refund'} · filed {r.filedOn ?? '?'}{r.order ? ` · ${r.order}` : ''}</span></>,
                body: <>Claimed {fmtMoney(cellTotal(r.claimed))} · sanctioned {fmtMoney(cellTotal(r.sanctioned))} · rejected {fmtMoney(cellTotal(r.rejected))} · pending {fmtMoney(cellTotal(r.pending))}{r.appealed > 0 ? ` · of the sanctioned, ${fmtMoney(r.appealed)} allowed on appeal` : ''}</>,
                note: r.note,
              }))}
              out={refundsOut.map((r) => ({ key: r.arn, text: `${r.arn} (${r.outcome ?? r.status ?? ''}): ${r.note ?? ''}` }))}
            />
            <SourceList
              title={`Demand orders, DRC-07 (${demandsIn.length})`}
              empty="No demand order in this FY."
              rows={demandsIn.map((d) => ({
                key: d.id,
                head: <>{d.ref ?? d.caseId ?? 'Order'} <span className="text-muted-foreground">· issued {d.issuedOn ?? '?'}{d.disputeFy ? ` · FY ${d.disputeFy}` : ''}</span></>,
                body: (
                  <>
                    Demand {fmtMoney(cellTotal(d.demand))} · paid {fmtMoney(cellTotal(d.paid))} · pending {fmtMoney(cellTotal(d.pending))}
                    {d.payments.length > 0 && <div className="text-muted-foreground">{d.payments.join('; ')}</div>}
                  </>
                ),
                note: d.note,
              }))}
              out={demandsOut.map((d) => ({ key: d.id, text: `${d.ref ?? d.caseId ?? 'Order'}: ${d.note ?? ''}` }))}
            />
          </div>
        )}
        {result && !refundsIn.length && !demandsIn.length && (
          <Note tone="info">Nothing to report: no refund application or demand order of this FY is on record. Apply writes nil, which is what the form takes.</Note>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button onClick={onApply} disabled={readOnly || !result}>{readOnly ? 'The working is locked' : 'Apply to Table 15'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const SourceList: React.FC<{
  title: string;
  empty: string;
  rows: Array<{ key: string; head: React.ReactNode; body: React.ReactNode; note: string | null }>;
  out: Array<{ key: string; text: string }>;
}> = ({ title, empty, rows, out }) => (
  <div className="rounded-md border p-2">
    <div className="mb-1 text-xs font-semibold">{title}</div>
    {!rows.length && <div className="text-xs text-muted-foreground">{empty}</div>}
    <div className="space-y-1.5">
      {rows.map((r) => (
        <div key={r.key} className="text-xs">
          <div className="font-mono text-[11px]">{r.head}</div>
          <div>{r.body}</div>
          {r.note && <div className="text-amber-800">{r.note}</div>}
        </div>
      ))}
    </div>
    {out.length > 0 && (
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-muted-foreground">Left out ({out.length})</summary>
        <div className="mt-1 space-y-0.5 text-muted-foreground">{out.map((o) => <div key={o.key}>{o.text}</div>)}</div>
      </details>
    )}
  </div>
);

/** One line under Table 15's title: where its figures came from. */
export const T15SourceLine: React.FC<{ meta: Gstr9ManualDoc['t15Portal'] | null; typedOver: number }> = ({ meta, typedOver }) => {
  if (!meta) return <span>Not filled from the portal yet: use <b>Fill from portal</b>, or Pull from portal on the Portal step.</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">From portal</Badge>
      Filled {fmtWhen(meta.appliedAt)} from {meta.refunds} refund application{meta.refunds === 1 ? '' : 's'} and {meta.demands} demand order{meta.demands === 1 ? '' : 's'} ({T15_BASIS_LABEL[meta.basis].toLowerCase()}).
      {typedOver > 0 && <Badge variant="outline" className="border-amber-300 px-1.5 py-0 text-[10px] font-normal text-amber-900">{typedOver} typed over</Badge>}
    </span>
  );
};


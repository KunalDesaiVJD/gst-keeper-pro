// The four numbers at the top of the Refunds page (claimed, sanctioned,
// rejected, still open), the same for one client and for all, the refunds
// that need the firm under them, and, for all clients, one line per client
// with the same numbers (the firm's choice of 25 October 2026).
import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { InfoTip } from '@/components/notices/ui/Panel';
import { KpiStrip, type KpiItem } from '@/components/page';
import { WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR } from '@/components/workspace/theme';
import { dueWords, fmtDate, fmtInr, fmtInrShort, plural } from '@/lib/noticeFormat';
import { cn } from '@/lib/utils';
import type { RefundRow } from './ledgerData';
import { daysTo } from './ledgerStatus';
import { MoneyBar } from './RefundBits';
import { fyLabel, placeOf, refundPeriod, sumMoney, typeCode, typeShort } from './refundModel';

/**
 * The five numbers (v3, 19 Dec 2026): claimed, sanctioned, rejected, still
 * open and needs action on one KpiStrip. With `onSelect` a tile sets the
 * register's Show filter (the page's own ?status).
 */
export const RefundNumbers: React.FC<{ rows: RefundRow[]; activeKey?: string | null; onSelect?: (key: string | null) => void }> = ({ rows, activeKey, onSelect }) => {
  const m = sumMoney(rows);
  const decided = m.sanctioned + m.appealed + m.rejected;
  const open = rows.filter((r) => r.state.open);
  const action = rows.filter((r) => r.state.group === 'action').length;
  const items: KpiItem[] = [
    { key: 'all', label: 'Claimed', value: fmtInrShort(m.claimed - m.withdrawn),
      hint: `${plural(rows.length, 'application')}${m.withdrawn ? ` · ${fmtInrShort(m.withdrawn)} withdrawn left out` : ''}` },
    { key: 'paid', label: 'Sanctioned', value: fmtInrShort(m.sanctioned + m.appealed), tone: 'ok',
      hint: <span className="inline-flex items-center gap-1">{decided ? `${Math.round(((m.sanctioned + m.appealed) / decided) * 100)}% of what was decided${m.appealed ? ` · ${fmtInrShort(m.appealed)} on appeal` : ''}` : 'nothing decided yet'}
        <InfoTip>From the portal, else read by the AI from the refund's own orders (RFD-04, RFD-06, RFD-05); each refund's page says which order.</InfoTip></span> },
    { key: 'rejected', label: 'Rejected', value: fmtInrShort(m.rejected), tone: m.rejected ? 'error' : 'neutral',
      hint: <span className="inline-flex items-center gap-1">{decided ? `${Math.round((m.rejected / decided) * 100)}% of what was decided` : '—'}
        <InfoTip>Read from the orders, never from a notice (a notice only proposes a rejection); else the claim less the sanction. What an appeal won back is left out (it is under Sanctioned, on appeal).</InfoTip></span> },
    { key: 'open', label: 'Still open', value: fmtInrShort(m.awaiting), tone: open.length ? 'info' : 'neutral',
      hint: open.length ? `${plural(open.length, 'refund')} with the officer or needing action` : 'none open' },
    { key: 'action', label: 'Needs action', value: action.toLocaleString('en-IN'), tone: action ? 'error' : 'neutral',
      hint: action ? 'Re-file or reply, oldest first' : 'nothing waiting on the firm' },
  ];
  return (
    <div className="space-y-1.5">
      <KpiStrip items={items} activeKey={activeKey} onSelect={onSelect} />
      <MoneyBar m={m} className="h-1.5 rounded-full" />
    </div>
  );
};

export const NeedsAction: React.FC<{ rows: RefundRow[]; today: string; showClient: boolean; onOpen: (r: RefundRow) => void; className?: string }> = ({ rows, today, showClient, onOpen, className }) => {
  const [all, setAll] = useState(false);
  const list = rows.filter((r) => r.state.group === 'action').sort((a, b) => (a.state.due ?? '9999').localeCompare(b.state.due ?? '9999'));
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, 4);
  return (
    <section className={cn('rounded-xl border bg-card shadow-sm', className)} aria-label="Refunds that need action">
      <div className="flex items-center gap-2 px-4 pb-2 pt-3.5">
        <AlertTriangle className="h-4 w-4 text-destructive-strong" aria-hidden />
        <h2 className="text-base font-bold">Needs action</h2>
        <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive-strong tabular-nums">{list.length}</span>
      </div>
      <p className="px-4 text-xs text-muted-foreground">Oldest first; each opens its refund</p>
      <ul className="mt-1 divide-y px-2 pb-2">
        {shown.map((r) => {
          const d = daysTo(r.state.due, today);
          const p = placeOf(r);
          return (
            <li key={r.key}>
              <button type="button" onClick={() => onOpen(r)} className="flex w-full items-center gap-3 rounded px-2 py-1.5 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{r.state.next}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {showClient ? `${r.fact.client_name} · ` : ''}{typeShort(typeCode(r))}{p ? ` · ${fyLabel(p.fy)} Q${p.q}` : ''}{refundPeriod(r) ? ` (${refundPeriod(r)})` : ''} · {r.claimed ? fmtInr(r.claimed) : '—'}
                  </span>
                </span>
                <span className={cn('shrink-0 text-right text-xs tabular-nums', d !== null && d < 0 ? 'font-semibold text-destructive-strong' : 'text-muted-foreground')}>
                  {r.state.due ? <>by {fmtDate(r.state.due)}<br />{dueWords(d).replace('due ', '')}</> : 'no date'}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {list.length > 4 && (
        <div className="border-t px-4 py-2">
          <button type="button" onClick={() => setAll((v) => !v)} className="text-xs font-medium text-primary hover:underline">
            {all ? 'Show fewer' : `Show all ${list.length}`}
          </button>
        </div>
      )}
    </section>
  );
};

/** All clients: one line per client with the same four numbers; a line opens that client's grid. */
export const RefundClients: React.FC<{ rows: RefundRow[]; onClient: (id: string) => void }> = ({ rows, onClient }) => {
  const clients = useMemo(() => {
    const by = new Map<string, RefundRow[]>();
    rows.forEach((r) => { if (r.fact.client_id) by.set(r.fact.client_id, [...(by.get(r.fact.client_id) ?? []), r]); });
    return [...by.entries()].map(([id, list]) => {
      const latest = list.map((r) => placeOf(r)).filter((p): p is NonNullable<typeof p> => !!p && !p.byFiling)
        .sort((a, b) => b.fy * 4 + b.q - (a.fy * 4 + a.q))[0];
      return { id, name: list[0].fact.client_name ?? 'Client', gstin: list[0].fact.client_gstin, list, m: sumMoney(list),
        action: list.filter((r) => r.state.group === 'action').length, open: list.filter((r) => r.state.open).length, latest };
    }).sort((a, b) => b.action - a.action || b.open - a.open || b.m.claimed - a.m.claimed);
  }, [rows]);
  return (
    <div className={WS_TABLE_WRAP}>
      <table className={cn(WS_TABLE, 'min-w-[52rem]')}>
        <thead>
          <tr>
            <th scope="col" className={WS_TH}>Client</th>
            <th scope="col" className={cn(WS_TH, 'text-right')}>Refunds</th>
            <th scope="col" className={WS_TH}>Open</th>
            <th scope="col" className={cn(WS_TH, 'text-right')}>Claimed</th>
            <th scope="col" className={cn(WS_TH, 'text-right')}>Sanctioned</th>
            <th scope="col" className={cn(WS_TH, 'text-right')}>Rejected</th>
            <th scope="col" className={cn(WS_TH, 'w-40')}>Outcome</th>
            <th scope="col" className={WS_TH}>Latest quarter claimed</th>
          </tr>
        </thead>
        <tbody>
          {clients.map((c) => (
            <tr key={c.id} tabIndex={0} onClick={() => onClient(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') onClient(c.id); }}
              className={cn(WS_TR, 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring')}>
              <td className={cn(WS_TD, 'max-w-[16rem]')}>
                <div className="truncate font-medium">{c.name}</div>
                <div className="font-mono text-[11px] text-muted-foreground">{c.gstin}</div>
              </td>
              <td className={WS_TD_NUM}>{c.list.length}</td>
              <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>
                {c.action ? <span className="font-semibold text-destructive-strong">{c.action} need{c.action === 1 ? 's' : ''} action</span> : null}
                {c.action && c.open - c.action ? ' · ' : ''}
                {c.open - c.action ? <span className="text-info">{c.open - c.action} with officer</span> : null}
                {!c.open && <span className="text-muted-foreground">—</span>}
              </td>
              <td className={WS_TD_NUM}>{fmtInr(c.m.claimed - c.m.withdrawn)}</td>
              <td className={cn(WS_TD_NUM, 'text-success-strong')}>{c.m.sanctioned ? fmtInr(c.m.sanctioned) : '—'}</td>
              <td className={cn(WS_TD_NUM, 'text-destructive-strong')}>{c.m.rejected ? fmtInr(c.m.rejected) : '—'}</td>
              <td className={WS_TD}><MoneyBar m={c.m} /></td>
              <td className={cn(WS_TD, 'whitespace-nowrap text-xs')}>{c.latest ? `${fyLabel(c.latest.fy)} Q${c.latest.q}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};


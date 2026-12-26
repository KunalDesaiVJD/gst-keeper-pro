import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InfoBanner, TableCard } from '@/components/page';
import { ListGroup, ListRow } from '@/components/phone';
import { WS_BTN, WS_TABLE, WS_TD, WS_TD_NUM, WS_TH, WS_TR } from '@/components/workspace/theme';
import { formatPulledAt } from '@/lib/pullStamp';
import { checkHeadline, kindCount, type CheckKind, type TwobPortalCheck } from '@/lib/twobPortalCheck';
import type { TwobPortalCheckState } from '@/lib/useTwobPortalCheck';
import { cn } from '@/lib/utils';

const KIND: Record<CheckKind, string> = { missing: 'Missing in Import 2B', extra: 'Not in the portal\'s 2B', differs: 'Not the same' };
const amt = (v: number | null) => (v === null ? '—' : v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const day = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const stamp = (c: TwobPortalCheck) => (c.pulledAt ? `Portal GSTR-2B last pulled ${formatPulledAt(c.pulledAt)}.` : '');
const SHOWN = 200;

/**
 * Import 2B against the portal's own GSTR-2B (src/lib/twobPortalCheck.ts): one
 * line, and the documents behind it when opened. A warning: it locks nothing
 * (docs/2B_RECONCILIATION_FLOW.md §16). `quiet` hides it while there is
 * nothing imported to compare (Import 2B's own empty state says so).
 */
export const TwobPortalCheckCard: React.FC<{ state: TwobPortalCheckState; quiet?: boolean }> = ({ state, quiet }) => {
  const { check: c, loading, error, recheck } = state;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<CheckKind | null>(null);
  const [search, setSearch] = useState('');
  if (loading) return quiet ? null : <InfoBanner><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Comparing Import 2B with the portal's GSTR-2B…</InfoBanner>;
  if (error || !c) {
    return error ? (
      <InfoBanner tone="warn" lead="Import 2B not compared with the portal." action={<Button size="sm" variant="outline" className={WS_BTN} onClick={recheck}><RefreshCw className="h-3.5 w-3.5" />Try again</Button>}>
        The figures could not be read: {error}.
      </InfoBanner>
    ) : null;
  }
  if (c.state === 'not_compared') {
    if (quiet && !c.importDocs) return null;
    return <InfoBanner tone="info">{checkHeadline(c)} {stamp(c)}{c.importDocs ? ' To compare, pull GSTR-2B in Reports, GSTR-2A vs GSTR-2B.' : ''}</InfoBanner>;
  }
  if (c.state === 'tie') return <InfoBanner tone="ok">{checkHeadline(c)} {stamp(c)} {c.caution}</InfoBanner>;

  const needle = search.trim().toLowerCase();
  const rows = c.lines.filter((l) => (!kind || l.kind === kind) && (!needle || `${l.supplier} ${l.gstin} ${l.number}`.toLowerCase().includes(needle)));
  return (
    <div className="space-y-2">
      <InfoBanner
        tone="warn"
        action={(
          <Button size="sm" variant="outline" className={WS_BTN} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}{open ? 'Hide' : 'See what differs'}
          </Button>
        )}
      >
        {checkHeadline(c)} <span className="text-muted-foreground">{stamp(c)}</span>
      </InfoBanner>
      {open && (
        <TableCard
          title="Import 2B vs portal GSTR-2B"
          count={c.lines.length}
          description="A warning only: it changes no figure and does not lock the GSTR-3B push."
          search={c.lines.length > 8 ? { value: search, onChange: setSearch, placeholder: 'Supplier, GSTIN or number' } : undefined}
          filters={(['missing', 'extra', 'differs'] as const).filter((k) => kindCount(c, k)).map((k) => (
            <Button key={k} size="sm" variant={kind === k ? 'default' : 'outline'} aria-pressed={kind === k} className={WS_BTN} onClick={() => setKind(kind === k ? null : k)}>{KIND[k]} {kindCount(c, k)}</Button>
          ))}
          footer={[c.caution, ...c.notes, rows.length > SHOWN ? `Showing ${SHOWN} of ${rows.length}; search to narrow.` : null].filter(Boolean).join(' ') || undefined}
        >
          {c.totals && (
            <div className="mb-3 overflow-x-auto">
              <table className={WS_TABLE}>
                <thead><tr><th className={WS_TH}>Net ITC available</th>{['IGST', 'CGST', 'SGST', 'Cess'].map((h) => <th key={h} className={cn(WS_TH, 'text-right')}>{h}</th>)}</tr></thead>
                <tbody>
                  {([['Portal\'s own summary', c.totals.portal], ['Import 2B', c.totals.imported], ['Difference', c.totals.diff]] as const).map(([label, h]) => (
                    <tr key={label} className={WS_TR}>
                      <td className={WS_TD}>{label}</td>
                      {(['igst', 'cgst', 'sgst', 'cess'] as const).map((k) => <td key={k} className={WS_TD_NUM}>{amt(h[k])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > 0 && (
            <div className="max-h-96 overflow-auto">
              <table className={WS_TABLE}>
                <thead><tr>{['Result', 'Supplier', 'Document', 'Date', 'What differs'].map((h) => <th key={h} className={WS_TH}>{h}</th>)}<th className={cn(WS_TH, 'text-right')}>Tax, portal</th><th className={cn(WS_TH, 'text-right')}>Tax, Import 2B</th></tr></thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((l) => (
                    <tr key={l.key} className={WS_TR}>
                      <td className={cn(WS_TD, 'whitespace-nowrap')}>{KIND[l.kind]}</td>
                      <td className={WS_TD}>{l.supplier}<div className="text-xs text-muted-foreground">{l.gstin}</div></td>
                      <td className={WS_TD}>{l.number}<div className="text-xs text-muted-foreground">{l.doc}</div></td>
                      <td className={cn(WS_TD, 'whitespace-nowrap')}>{day(l.date)}</td>
                      <td className={WS_TD}>{l.why}</td>
                      <td className={WS_TD_NUM}>{amt(l.portalTax)}</td>
                      <td className={WS_TD_NUM}>{amt(l.importTax)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TableCard>
      )}
    </div>
  );
};

/** The same on the phone: the result, then each document as a row. Read-only; a pull is the desktop's. */
export const TwobPortalCheckPhone: React.FC<{ state: TwobPortalCheckState; quiet?: boolean }> = ({ state, quiet }) => {
  const { check: c, error, recheck } = state;
  const [open, setOpen] = useState(false);
  if (error) return <ListGroup label="Portal GSTR-2B check"><ListRow title="Not compared: could not be read" sub="Tap to try again" onClick={recheck} /></ListGroup>;
  if (!c || (quiet && c.state === 'not_compared' && !c.importDocs)) return null;
  const has = c.lines.length > 0;
  return (
    <ListGroup label="Portal GSTR-2B check">
      <ListRow
        title={<span className="whitespace-normal">{checkHeadline(c)}</span>}
        sub={<span className="whitespace-normal">{[stamp(c), c.caution, ...c.notes, c.state === 'differs' ? 'A warning only.' : ''].filter(Boolean).join(' ')}</span>}
        onClick={has ? () => setOpen((o) => !o) : undefined}
        trailing={has ? (open ? 'Hide' : 'See') : undefined}
      />
      {open ? c.lines.slice(0, SHOWN).map((l) => (
        <ListRow key={l.key} title={l.supplier || l.gstin}
          sub={<span className="whitespace-normal">{`${l.number} · ${l.doc} · ${l.why}`}</span>}
          trailing={amt(l.portalTax ?? l.importTax)} />
      )) : null}
    </ListGroup>
  );
};

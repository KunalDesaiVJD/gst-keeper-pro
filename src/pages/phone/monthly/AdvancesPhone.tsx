// Advances on the phone (Phase 3, board PGbRcm phones 3 and 4): the advance
// register as the desktop reads it (fetchRegister, receiptPositions: amended
// legs restate, goods carry no tax), the open balance first, status chips, and
// one voucher with its set-offs. Adding a voucher, setting it off against an
// invoice and writing Table 11A / 11B stay on the desktop.
import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { fetchRegister, receiptPositions, type ReceiptPosition, type RegisterData } from '@/lib/advanceRegister';
import { ChipRow, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { ChooseClient, Pill, dayLabel, rupee, usePhoneClient, type Tone } from './common';
import { ReadSheet } from './TwoBPhone';
import { useLiveChanges } from '@/lib/live/useLive';

type Filter = 'all' | 'OPEN' | 'PARTIAL' | 'CLOSED';
const STATUS_WORD: Record<string, string> = { OPEN: 'Open', PARTIAL: 'Part set off', CLOSED: 'Set off', REFUNDED: 'Refunded', WRITTEN_BACK: 'Written back' };
const statusTone = (s: string): Tone => (s === 'OPEN' ? 'info' : s === 'PARTIAL' ? 'warn' : 'neutral');
const REASON: Record<string, string> = { INVOICE: 'Set off', REFUND_TO_PARTY: 'Refunded', CANCELLATION: 'Cancelled', WRITE_BACK: 'Written back' };

const AdvancesPhone: React.FC = () => {
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const [reg, setReg] = useState<(RegisterData & { id: string }) | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<ReceiptPosition | null>(null);

  useEffect(() => {
    if (!selectedClientId) return;
    let live = true;
    setReg(null);
    void fetchRegister(selectedClientId).then((r) => { if (live) setReg({ ...r, id: selectedClientId }); });
    return () => { live = false; };
  }, [selectedClientId]);

  useLiveChanges(['advance_receipts', 'advance_adjustments'], { clientId: selectedClientId, enabled: !!selectedClientId }, async () => {
    const id = selectedClientId;
    const r = await fetchRegister(id!, true);
    // Only over this client's own register: a client just chosen loads by itself.
    setReg((cur) => (cur?.id === id ? { ...r, id: id! } : cur));
  });

  const positions = useMemo(() => (reg ? receiptPositions(reg.receipts, reg.adjustments) : []), [reg]);
  const openPos = positions.filter((p) => p.open > 0);
  const count = (s: string) => positions.filter((p) => p.derivedStatus === s).length;
  const needle = q.trim().toLowerCase();
  const shown = positions
    .filter((p) => filter === 'all' || p.derivedStatus === filter)
    .filter((p) => !needle || `${p.receipt.receipt_no} ${p.receipt.party_name}`.toLowerCase().includes(needle))
    .slice().reverse();

  return (
    <PhonePage title="Advances" subtitle={client ? `${client.name} · ${periodLabel(selectedMonth)}` : undefined}>
      {!selectedClientId ? <ChooseClient what="advances" /> : !reg || reg.id !== selectedClientId ? <SkeletonList rows={5} /> : positions.length === 0 ? (
        <EmptyState title="No receipt vouchers" body="This client keeps no advance register. Vouchers are added on the desktop." />
      ) : (
        <>
          <KpiTile label="Open advances" value={rupee(openPos.reduce((t, p) => t + p.open, 0), true)} sub={`${openPos.length} open ${openPos.length === 1 ? 'voucher' : 'vouchers'} of ${positions.length}`} />
          <ChipRow label="Status" value={filter} onChange={(k) => setFilter(k as typeof filter)} chips={[
            { key: 'all', label: 'All', count: positions.length },
            { key: 'OPEN', label: 'Open', count: count('OPEN') },
            { key: 'PARTIAL', label: 'Part set off', count: count('PARTIAL') },
            { key: 'CLOSED', label: 'Set off', count: count('CLOSED') },
          ]} />
          <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
            <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Voucher or party" aria-label="Search vouchers" className="min-w-0 flex-1 bg-transparent text-base outline-none" />
          </label>
          <ListGroup>
            {shown.map((p) => (
              <ListRow key={p.receipt.id} onClick={() => setOpen(p)} title={`${p.receipt.receipt_no} · ${p.receipt.party_name}`}
                sub={`${dayLabel(p.receipt.receipt_date)} · ${p.receipt.pos} · ${p.receipt.rate_pct}%`}
                trailing={<span className="flex flex-col items-end gap-1"><span>{rupee(p.receipt.gross_amount)}</span><Pill tone={statusTone(p.derivedStatus)}>{STATUS_WORD[p.derivedStatus] ?? p.derivedStatus}</Pill></span>} />
            ))}
          </ListGroup>
          <p className="px-1 text-xs text-muted-foreground">Adding a voucher, a set-off and Table 11A / 11B are on the desktop.</p>
        </>
      )}
      <ReadSheet open={!!open} onClose={() => setOpen(null)} title={open ? `${open.receipt.receipt_no} · ${open.receipt.party_name}` : ''}>
        {open ? (
          <>
            <KeyValueCard rows={[
              { label: 'Open balance', value: <b>{rupee(open.open, true)}</b>, numeric: true },
              { label: 'Received', value: rupee(open.receipt.gross_amount, true), numeric: true },
              { label: 'Taxable', value: rupee(open.receipt.taxable_value, true), numeric: true },
              { label: 'Tax', value: rupee(Number(open.receipt.igst) + Number(open.receipt.cgst) + Number(open.receipt.sgst), true), numeric: true },
              { label: 'Nature', value: open.receipt.supply_nature === 'GOODS' ? 'Goods (no tax on advance)' : 'Services' },
            ]} />
            {open.legs.length ? (
              <ListGroup label="Adjustments">
                {open.legs.map((l) => (
                  <ListRow key={l.id} title={`${REASON[l.reason] ?? l.reason}${l.invoice_no ? ` · ${l.invoice_no}` : ''}`}
                    sub={`${dayLabel(l.invoice_date || l.created_at)}${l.created_by_name ? ` · ${l.created_by_name}` : ''}`} trailing={rupee(-Number(l.consideration_adjusted))} />
                ))}
              </ListGroup>
            ) : <p className="text-center text-sm text-muted-foreground">Nothing set off yet.</p>}
          </>
        ) : null}
      </ReadSheet>
    </PhonePage>
  );
};

export default AdvancesPhone;

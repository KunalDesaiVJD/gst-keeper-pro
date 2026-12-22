// ITC summary and GST receivable reco on the phone (Phase 3, board PGaItc),
// read-only. The figures are the ones GSTR-3B Table 4 takes: fetchGstr3b
// patches ITC Summary's auto-linked rows live, as the desktop page does, so
// the phone never re-derives them. The receivable reco is the database's own
// gate answer (gstr3b_push_gate), head by head. Typing a row, saving and the
// pull stay on the desktop.
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { fetchGstr3b } from '@/utils/fetchGstr3b';
import type { Gstr3bResult } from '@/utils/buildGstr3bJson';
import { checkGstr3bPushGate, type Gstr3bGateResult } from '@/lib/gstr3bPushGate';
import { ActionBar, DeskOnlyNote, EmptyState, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { ChooseClient, HeadsGrid, rupee, usePhoneClient } from './common';
import { useLiveChanges } from '@/lib/live/useLive';
import { touched } from '@/lib/liveTouched';
import { GSTR3B_DRAFT_TABLES, GSTR3B_GATE_TABLES, GSTR3B_LIVE_GAP_MS } from '@/lib/gstr3bLive';
import { GatePartCard, ReadSheet } from './TwoBPhone';

type Row = { srNo: string; label: string; igst: number; cgst: number; sgst: number };
const tax = (h: { igst: number; cgst: number; sgst: number }) => h.igst + h.cgst + h.sgst;

const ItcPhone: React.FC = () => {
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const navigate = useNavigate();
  const [view, setView] = useState<'summary' | 'receivable'>('summary');
  const [draft, setDraft] = useState<Gstr3bResult | null | 'error'>(null);
  const [gate, setGate] = useState<Gstr3bGateResult | null>(null);
  const [open, setOpen] = useState<Row | null>(null);

  const seq = useRef({ draft: 0, gate: 0 });
  // `quiet`: read again behind what is shown.
  const loadDraft = async (quiet: boolean) => {
    const n = ++seq.current.draft;
    try {
      const d = await fetchGstr3b(client!.id, client!.gstin, selectedMonth, quiet);
      if (n === seq.current.draft) setDraft(d);
    } catch (e) {
      if (quiet) throw e;
      if (n === seq.current.draft) setDraft('error');
    }
  };
  const loadGate = async () => {
    const n = ++seq.current.gate;
    const g = await checkGstr3bPushGate(client!.id, selectedMonth);
    if (n === seq.current.gate) setGate(g);
  };
  useEffect(() => {
    setDraft(null); setGate(null); setOpen(null);
    seq.current = { draft: seq.current.draft + 1, gate: seq.current.gate + 1 };
    if (!client) return;
    void loadDraft(false); void loadGate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the client and month decide
  }, [client, selectedMonth]);
  useLiveChanges([...GSTR3B_DRAFT_TABLES, ...GSTR3B_GATE_TABLES], { clientId: selectedClientId, period: selectedMonth, enabled: !!client, minGapMs: GSTR3B_LIVE_GAP_MS }, async (e) => {
    if (!client) return;
    await Promise.all([touched(e, ...GSTR3B_DRAFT_TABLES) ? loadDraft(true) : null, touched(e, ...GSTR3B_GATE_TABLES) ? loadGate() : null]);
  });

  const body = () => {
    if (!selectedClientId) return <ChooseClient what="ITC" />;
    if (view === 'receivable') {
      if (!gate) return <SkeletonList rows={4} />;
      if (gate.receivable && gate.receivable.required === false) return <EmptyState title="No receivable reco this month" body="The GST receivable reco is checked from 06/2026." />;
      return (<><GatePartCard name="GST receivable reco" part={gate.receivable} /><DeskOnlyNote kind="pull" fact="Editing the closing books is on the desktop too." /></>);
    }
    if (!draft) return <SkeletonList rows={5} />;
    if (draft === 'error') return <EmptyState title="Could not load the ITC summary" body="Try again in a moment." />;
    const s = draft.summary;
    const sections: { key: string; label: string; rows: Row[]; total: { igst: number; cgst: number; sgst: number } }[] = [
      { key: '4A', label: '4(A) ITC available', rows: s.itcAvailableRows, total: s.itcAvailable },
      { key: '4B', label: '4(B) ITC reversed', rows: s.itcReversedRows, total: s.itcReversed },
      { key: '4D', label: '4(D) Other details', rows: s.itcOtherDetails, total: s.itcIneligible },
    ];
    return (
      <>
        <KpiTile label="Net ITC available, 4(C)" value={rupee(tax(s.itcNet))} sub="The figure GSTR-3B Table 4 takes" />
        <HeadsGrid heads={s.itcNet} />
        {(draft.itcTyped ?? []).length ? (
          <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-[13px]">Typed in ITC summary, not taken from 2B: {(draft.itcTyped ?? []).map((t) => `row ${t.row}`).join(', ')}.</p>
        ) : null}
        {sections.map((sec) => (
          <ListGroup key={sec.key} label={sec.label} aside={<span className="tabular-nums">{rupee(tax(sec.total))}</span>}>
            {sec.rows.map((r) => (
              <ListRow key={`${sec.key}-${r.srNo}`} onClick={() => setOpen(r)} title={`${r.srNo} ${r.label}`} trailing={rupee(tax(r))} />
            ))}
          </ListGroup>
        ))}
        <p className="px-1 text-xs text-muted-foreground">Rows are typed, and the summary saved, on the desktop.</p>
      </>
    );
  };

  return (
    <PhonePage title="ITC summary" subtitle={client ? `${client.name} · ${periodLabel(selectedMonth)}` : undefined}
      actionBar={selectedClientId ? <ActionBar primary={{ label: 'Continue to GSTR-3B', onClick: () => navigate('/gstr3b') }} /> : undefined}>
      <Segmented label="ITC" value={view} onChange={(k) => setView(k as typeof view)} options={[{ key: 'summary', label: 'ITC summary' }, { key: 'receivable', label: 'Receivable reco' }]} />
      {body()}
      <ReadSheet open={!!open} onClose={() => setOpen(null)} title={open ? `${open.srNo} ${open.label}` : ''}>
        {open ? <><div className="font-heading text-[26px] font-semibold tabular-nums">{rupee(tax(open))}</div><HeadsGrid heads={open} paise /></> : null}
      </ReadSheet>
    </PhonePage>
  );
};

export default ItcPhone;

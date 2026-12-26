// GSTR-3B on the phone (Phase 3, board PGbGstr3b): the draft as table cards
// (3.1, 4, the indicative payment), the push gate as the database answers it
// (gstr3b_push_gate, head by head, each blocker in its own words) and the
// push history, read-only. The push and the JSON never start on a phone.
// Draft and gate are kept with the client and month they were read for
// (src/lib/gstr3bSelection.ts), so a switch never shows another pair's.
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { fetchGstr3b } from '@/utils/fetchGstr3b';
import type { Gstr3bResult } from '@/utils/buildGstr3bJson';
import { checkGstr3bPushGate, gateReadyText, type Gstr3bGateResult } from '@/lib/gstr3bPushGate';
import { forSelection, tagForSelection, type ForSelection } from '@/lib/gstr3bSelection';
import { DeskOnlyNote, EmptyState, KeyValueCard, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { ChooseClient, Pill, rupee, usePhoneClient, whenLabel } from './common';
import { useLiveChanges } from '@/lib/live/useLive';
import { touched } from '@/lib/liveTouched';
import { GSTR3B_DRAFT_TABLES, GSTR3B_GATE_TABLES, GSTR3B_LIVE_GAP_MS } from '@/lib/gstr3bLive';
import { GatePartCard } from './TwoBPhone';
import { TwobPortalCheckPhone } from '@/components/reco/TwobPortalCheckCard';
import { useTwobPortalCheck } from '@/lib/useTwobPortalCheck';

interface PushRow { id: string; version_number: number; action_at: string; status: string | null; summary: string | null }
const t3 = (h: { igst: number; cgst: number; sgst: number }) => h.igst + h.cgst + h.sgst;

const Gstr3bPhone: React.FC = () => {
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const navigate = useNavigate();
  const [view, setView] = useState<'draft' | 'gate' | 'history'>('draft');
  const [draft, setDraft] = useState<ForSelection<Gstr3bResult | 'error'> | null>(null);
  const [gate, setGate] = useState<ForSelection<Gstr3bGateResult> | null>(null);
  const [pushes, setPushes] = useState<PushRow[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const seq = useRef({ draft: 0, gate: 0, rest: 0 });
  // Each part is read for one client and month; `quiet` reads it again behind what is shown.
  const loadDraft = async (quiet: boolean) => {
    const n = ++seq.current.draft;
    const put = (d: Gstr3bResult | 'error') => { if (n === seq.current.draft) setDraft(tagForSelection(client!.id, selectedMonth, d)); };
    try { put(await fetchGstr3b(client!.id, client!.gstin, selectedMonth, quiet)); } catch (e) { if (quiet) throw e; put('error'); }
  };
  const loadGate = async () => {
    const n = ++seq.current.gate;
    const g = await checkGstr3bPushGate(client!.id, selectedMonth);
    if (n === seq.current.gate) setGate(tagForSelection(client!.id, selectedMonth, g));
  };
  const loadRest = async (quiet: boolean) => {
    const n = ++seq.current.rest;
    const id = client!.id;
    const [p, f] = await Promise.all([
      supabase.from('gstr3b_push_versions').select('id, version_number, action_at, status, summary')
        .eq('client_id', id).eq('period_month', selectedMonth).order('version_number', { ascending: false }),
      supabase.from('filing_status').select('status').eq('client_id', id).eq('period_month', selectedMonth).in('return_type', ['GSTR-3B', 'GSTR-3B (Q)']),
    ]);
    if (n !== seq.current.rest) return;
    if (quiet && (p.error || f.error)) throw p.error ?? f.error;
    setPushes((p.data ?? []) as PushRow[]);
    const rows = (f.data ?? []) as { status: string }[];
    setStatus(rows.find((r) => r.status === 'Filed')?.status ?? rows[0]?.status ?? null);
  };
  useEffect(() => {
    if (!client) return;
    setPushes(null); setStatus(null);
    void loadDraft(false); void loadGate(); void loadRest(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the client and month decide
  }, [client, selectedMonth]);
  useLiveChanges([...GSTR3B_DRAFT_TABLES, ...GSTR3B_GATE_TABLES, 'gstr3b_push_versions'],
    { clientId: selectedClientId, period: selectedMonth, enabled: !!client, minGapMs: GSTR3B_LIVE_GAP_MS }, async (e) => {
      if (!client) return;
      await Promise.all([
        touched(e, ...GSTR3B_DRAFT_TABLES) ? loadDraft(true) : null,
        touched(e, ...GSTR3B_GATE_TABLES) ? loadGate() : null,
        touched(e, 'gstr3b_push_versions', 'filing_status') ? loadRest(true) : null,
      ]);
    });

  const d = forSelection(draft, selectedClientId, selectedMonth);
  const g = forSelection(gate, selectedClientId, selectedMonth);

  const filed = status === 'Filed';
  const portalCheck = useTwobPortalCheck(client && pushes && !filed ? client.id : null, selectedMonth);

  const body = () => {
    if (!selectedClientId) return <ChooseClient what="GSTR-3B" />;
    if (view === 'gate') {
      if (!g) return <SkeletonList rows={4} />;
      return (
        <>
          <section className="rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
            <div className="flex items-center justify-between"><span className="text-[13px] font-medium text-muted-foreground">Push gate</span><Pill tone={g.ok ? 'ok' : 'bad'}>{g.ok ? 'Passed' : 'Held'}</Pill></div>
            <p className="mt-1 text-[15px]">{g.ok ? gateReadyText(g) : `Blockers · ${g.reasons.length}`}</p>
          </section>
          {!g.ok ? (
            <ListGroup label="Why the push is held">
              {g.reasons.map((r, i) => <ListRow key={`${r.code}-${i}`} leading={<span className="flex h-7 w-7 items-center justify-center rounded-full bg-destructive/10 text-xs font-semibold">{i + 1}</span>} title={<span className="whitespace-normal">{r.message}</span>} />)}
            </ListGroup>
          ) : null}
          {!filed ? <TwobPortalCheckPhone state={portalCheck} /> : null}
          <GatePartCard name="Suspended reco" part={g.suspended} />
          {g.receivable?.required !== false ? <GatePartCard name="GST receivable reco" part={g.receivable} /> : null}
          <div className="flex gap-2.5">
            <button type="button" onClick={() => navigate('/suspended-reco')} className="h-12 flex-1 rounded-xl border border-input bg-card text-[15px] font-semibold">Suspended reco</button>
            <button type="button" onClick={() => navigate('/itc-summary')} className="h-12 flex-1 rounded-xl border border-input bg-card text-[15px] font-semibold">Receivable reco</button>
          </div>
        </>
      );
    }
    if (view === 'history') {
      if (!pushes) return <SkeletonList rows={3} />;
      if (!pushes.length) return <EmptyState title="Not pushed yet" body="Pushes are made from the desktop with the Helper." />;
      return (
        <ListGroup label={`Push history · ${pushes.length}`}>
          {pushes.map((p) => (
            <ListRow key={p.id} leading={<span className="text-sm font-semibold text-muted-foreground">v{p.version_number}</span>}
              title={whenLabel(p.action_at)} sub={p.summary ?? undefined}
              trailing={<Pill tone={p.status === 'ok' ? 'ok' : p.status === 'partial' ? 'warn' : 'bad'}>{p.status === 'ok' ? 'Pushed' : p.status === 'partial' ? 'Partly' : 'Failed'}</Pill>} />
          ))}
        </ListGroup>
      );
    }
    if (!d) return <SkeletonList rows={6} />;
    if (d === 'error') return <EmptyState title="Could not build the draft" body="Try again in a moment." />;
    const s = d.summary;
    return (
      <>
        <KeyValueCard title="3.1 Supplies, tax" rows={[
          { label: '(a) Outward taxable', value: rupee(t3(s.outward), true), numeric: true },
          { label: '(b) Zero rated', value: rupee(s.zeroRated.igst, true), numeric: true },
          { label: '(d) Reverse charge', value: rupee(t3(s.rcmLiability), true), numeric: true },
          { label: <b className="text-foreground">Liability</b>, value: <b>{rupee(t3(s.totalLiability), true)}</b>, numeric: true },
        ]} />
        <KeyValueCard title="4 Eligible ITC" rows={[
          { label: '4A Available', value: rupee(t3(s.itcAvailable), true), numeric: true },
          { label: '4B Reversed', value: rupee(t3(s.itcReversed), true), numeric: true },
          { label: <b className="text-foreground">4C Net ITC</b>, value: <b>{rupee(t3(s.itcNet), true)}</b>, numeric: true },
        ]} />
        <KeyValueCard title="6.1 Payment, indicative" rows={[
          { label: 'Integrated', value: rupee(s.indicativeNetPayable.igst, true), numeric: true },
          { label: 'Central', value: rupee(s.indicativeNetPayable.cgst, true), numeric: true },
          { label: 'State/UT', value: rupee(s.indicativeNetPayable.sgst, true), numeric: true },
          { label: <b className="text-foreground">Cash to pay</b>, value: <b>{rupee(t3(s.indicativeNetPayable), true)}</b>, numeric: true },
        ]} note="Indicative: the real set-off is done on the portal." />
        {d.flags.length ? (
          <ListGroup label="Flags">{d.flags.map((f, i) => <ListRow key={i} title={<span className="whitespace-normal text-[14px] font-normal">{f}</span>} />)}</ListGroup>
        ) : null}
        <ListRow to="/gstr3b-adjustments" title="Adjustments" sub={`${d.adjustmentsApplied} counted${d.adjustmentsUnmapped ? ` · ${d.adjustmentsUnmapped} not mapped` : ''}`} className="rounded-2xl border border-border/60 bg-card" />
      </>
    );
  };

  return (
    <PhonePage title="GSTR-3B" subtitle={client ? `${client.name} · ${periodLabel(selectedMonth)}${status ? ` · ${status}` : ''}` : undefined}
      action={g ? <Pill tone={g.ok ? 'ok' : 'bad'}>{g.ok ? 'Gate passed' : 'Push held'}</Pill> : undefined}>
      <Segmented label="GSTR-3B" value={view} onChange={(k) => setView(k as typeof view)} options={[{ key: 'draft', label: 'Draft' }, { key: 'gate', label: 'Push gate' }, { key: 'history', label: 'Pushes' }]} />
      {body()}
      {selectedClientId ? <DeskOnlyNote kind="push" fact={g ? `Push gate: ${g.ok ? 'passed' : 'held'}. The JSON is made there too.` : undefined} /> : null}
    </PhonePage>
  );
};

export default Gstr3bPhone;

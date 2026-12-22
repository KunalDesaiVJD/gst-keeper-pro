// Builder on the phone, one project's work (PBdBookings, PBdBu, PBdOther
// boards): bookings and receipts with each receipt's stored GST split, the BU
// events with the unit-wise differential and each unit's agreement value
// confirmation (Accept value is the desktop's own overrideAgreementValue,
// checked by the database), the corrections made, and the TDR / FSI working.
// Receipts, postings, sends for confirmation and the FSI consent trail are
// entered on the desktop, where the unit's rate test and the posting run.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, Lock } from 'lucide-react';
import { toast } from 'sonner';
import {
  ChipRow, DecisionSheet, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList, TableCard,
} from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { isAgreementCleared, overrideAgreementValue, type AgreementConfirmStatus } from '@/lib/builderAgreementConfirmData';
import { fetchFsiWorking, type FsiWorkingReport } from '@/lib/builderReportData';
import { useLiveChanges } from '@/lib/live/useLive';
import { sameValue } from '@/lib/liveForm';
import { prettyPeriodLabel } from '@/utils/builderLedger';
import {
  loadPhoneAdjustments, loadPhoneBookings, loadPhoneBuEvents, type PhoneAdjustments, type PhoneBooking, type PhoneBuEvent, type PhoneBuEventUnit, type PhoneReceipt,
} from './builderPhoneData';
import { useProject } from './BuilderPhoneProjects';
import { dayText, inr, PhoneSheet, SearchField, ToneBadge, type Tone } from '../phase4Ui';

const periodText = (p: string | null | undefined) => {
  if (!p) return '';
  // Stored as MM/YYYY or MMM-YY; show what can be read.
  return /^\d{2}\/\d{4}$/.test(p) ? prettyPeriodLabel(p) : p;
};

// ── Bookings & receipts ──────────────────────────────────────────────────
type BookChip = 'all' | 'open' | 'none';

export const BuilderBookingsPhone: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { project, units } = useProject(projectId);
  const [data, setData] = useState<{ bookings: PhoneBooking[]; receipts: PhoneReceipt[] } | null>(null);
  const [chip, setChip] = useState<BookChip>('all');
  const [q, setQ] = useState('');
  const [unitId, setUnitId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PhoneReceipt | null>(null);
  useEffect(() => {
    if (!units) return;
    let live = true;
    loadPhoneBookings(units.map((u) => u.id)).then((d) => { if (live) setData(d); }).catch((e) => {
      if (!live) return;
      toast.error(`Could not load bookings: ${(e as Error).message}`);
      setData((was) => was ?? { bookings: [], receipts: [] });
    });
    return () => { live = false; };
  }, [units]);
  const unitsRef = useRef(units);
  unitsRef.current = units;
  useLiveChanges(['builder_bookings', 'builder_receipts'], { enabled: !!units, minGapMs: 3000 }, async () => {
    if (!units) return;
    const now = await loadPhoneBookings(units.map((u) => u.id));
    if (unitsRef.current === units) setData((was) => (sameValue(was, now) ? was : now));
  });
  const booked = useMemo(() => {
    if (!units || !data) return [];
    const live = new Map<string, PhoneBooking>();
    data.bookings.forEach((b) => { if (b.status !== 'CANCELLED' && b.status !== 'Cancelled') live.set(b.unit_id, b); });
    return units.filter((u) => live.has(u.id)).map((u) => ({ u, b: live.get(u.id)!, receipts: data.receipts.filter((r) => r.unit_id === u.id) }));
  }, [units, data]);
  const needle = q.trim().toLowerCase();
  const shown = booked.filter((x) => (chip === 'all' || (chip === 'open' ? x.u.openAdvance > 0.5 : x.u.openAdvance <= 0.5)) && (!needle || x.u.unit_no.toLowerCase().includes(needle)));
  const agreed = booked.reduce((s, x) => s + (Number(x.b.total_consideration) || 0), 0);
  const open = booked.reduce((s, x) => s + x.u.openAdvance, 0);
  const sel = booked.find((x) => x.u.id === unitId) ?? null;
  return (
    <PhonePage title="Bookings & receipts" back={`/builder-projects/${projectId}`}>
      {project ? <p className="-mt-1 text-[13px] text-muted-foreground">{project.name}</p> : null}
      <div className="grid grid-cols-2 gap-2">
        <KpiTile label={`Booked units · ${booked.length}`} value={inr(agreed)} sub="agreed" />
        <KpiTile label="Open advance, 11A" value={inr(open)} />
      </div>
      <SearchField value={q} onChange={setQ} placeholder="Unit no." />
      <ChipRow label="Show" value={chip} onChange={(k) => setChip(k as BookChip)} chips={[
        { key: 'all', label: 'All', count: booked.length },
        { key: 'open', label: 'Open advance', count: booked.filter((x) => x.u.openAdvance > 0.5).length },
        { key: 'none', label: 'No advance', count: booked.filter((x) => x.u.openAdvance <= 0.5).length },
      ]} />
      {!data ? <SkeletonList rows={5} /> : shown.length ? (
        <ListGroup>
          {shown.map((x) => (
            <ListRow key={x.u.id} onClick={() => setUnitId(x.u.id)} title={`${x.u.unit_no} · ${x.u.unit_type}`}
              sub={`Received ${inr(x.u.received)} of ${inr(x.b.total_consideration)} · ${x.receipts.length} receipt${x.receipts.length === 1 ? '' : 's'}`}
              trailing={x.u.openAdvance > 0.5 ? <ToneBadge tone="warn">{inr(x.u.openAdvance)} open</ToneBadge> : x.u.dastavej_date ? <ToneBadge tone="ok">Dastavej</ToneBadge> : <ToneBadge tone="muted">No advance</ToneBadge>} />
          ))}
        </ListGroup>
      ) : <EmptyState title="No booking here" body="Bookings are made on the desktop." />}
      <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">
        Receipts, invoices and bounces are entered on the desktop: each one runs the unit&apos;s rate test and redoes a closed unit&apos;s posting.
      </div>

      <PhoneSheet open={!!sel} onOpenChange={(o) => { if (!o) setUnitId(null); }} title={sel ? `${sel.u.unit_no} receipts` : ''}
        description={sel ? `Booked ${dayText(sel.b.booking_date)} · ${inr(sel.b.total_consideration)}` : undefined}>
        {sel ? (sel.receipts.length ? (
          <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
            {sel.receipts.map((r) => (
              <ListRow key={r.id} onClick={() => setReceipt(r)} title={`${r.doc_no ? `${r.doc_series ?? ''}${r.doc_no}` : 'Receipt'} · ${inr(r.amount_entered)}`}
                sub={`${dayText(r.receipt_date)} · ${r.receipt_nature === 'ADVANCE' ? 'Advance, 11A' : 'Against invoice'} · ${r.instrument_type}`}
                trailing={<ToneBadge tone={r.cheque_status === 'Bounced' ? 'bad' : r.cheque_status === 'Pending' ? 'warn' : 'ok'}>{r.cheque_status}</ToneBadge>} />
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">No receipt yet.</p>) : null}
      </PhoneSheet>

      <PhoneSheet open={!!receipt} onOpenChange={(o) => { if (!o) setReceipt(null); }} title={receipt ? inr(receipt.amount_entered) : ''}
        description={receipt ? `${receipt.instrument_type}${receipt.instrument_ref ? ` ${receipt.instrument_ref}` : ''} · ${dayText(receipt.receipt_date)}` : undefined}>
        {receipt ? (
          <KeyValueCard title="GST on this receipt" rows={[
            { label: 'Consideration', value: inr(receipt.consideration, true), numeric: true },
            { label: 'Taxable value', value: inr(receipt.taxable_value, true), numeric: true },
            { label: `CGST ${receipt.rate_pct / 2}%`, value: inr(receipt.cgst, true), numeric: true },
            { label: `SGST ${receipt.rate_pct / 2}%`, value: inr(receipt.sgst, true), numeric: true },
            { label: `Tax · ${periodText(receipt.period_month)}`, value: inr(receipt.cgst + receipt.sgst, true), numeric: true },
            { label: 'Cheque', value: receipt.cheque_status + (receipt.bounced_on ? ` on ${dayText(receipt.bounced_on)}` : '') },
          ]} />
        ) : null}
      </PhoneSheet>
    </PhonePage>
  );
};

// ── BU events ────────────────────────────────────────────────────────────
const CONFIRM_WORD: Record<AgreementConfirmStatus['status'], { word: string; tone: Tone }> = {
  CONFIRMED: { word: 'Confirmed', tone: 'ok' },
  OVERRIDDEN: { word: 'Accepted', tone: 'info' },
  PENDING: { word: 'Awaiting', tone: 'warn' },
  DISPUTED: { word: 'Disputed', tone: 'bad' },
  NOT_SENT: { word: 'Not sent', tone: 'muted' },
};

export const BuilderBuEventsPhone: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { project, units } = useProject(projectId);
  const { user, can, canOverrideBuAgreement } = useAuth();
  const [data, setData] = useState<Awaited<ReturnType<typeof loadPhoneBuEvents>> | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [chip, setChip] = useState('all');
  const [accept, setAccept] = useState<PhoneBuEventUnit | null>(null);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const read = useCallback(async () => {
    const now = await loadPhoneBuEvents(projectId);
    if (idRef.current === projectId) setData((was) => (sameValue(was, now) ? was : now));
  }, [projectId]);
  const load = useCallback(() => read().catch((e) => { toast.error(`Could not load BU events: ${(e as Error).message}`); }), [read]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges([
    'builder_bu_events', 'builder_bu_event_units', 'builder_bu_agreement_confirmations', 'builder_bu_confirm_requests', 'builder_bu_confirm_answer_history',
  ], { minGapMs: 3000 }, () => read());
  const unitNo = useMemo(() => new Map((units ?? []).map((u) => [u.id, u.unit_no])), [units]);
  const statusOf = (evId: string, unit: string): AgreementConfirmStatus['status'] =>
    data?.confirmations[evId]?.find((c) => c.unitId === unit)?.status ?? 'NOT_SENT';
  const summary = (ev: PhoneBuEvent) => {
    const rows = data?.units[ev.id] ?? [];
    const booked = rows.filter((r) => r.booked_at_cutoff);
    const open = booked.filter((r) => !isAgreementCleared(statusOf(ev.id, r.unit_id))).length;
    return {
      rows, open,
      diff: rows.reduce((s, r) => s + (Number(r.differential_value) || 0), 0),
      tax: rows.reduce((s, r) => s + (Number(r.differential_cgst) || 0) + (Number(r.differential_sgst) || 0), 0),
    };
  };
  const events = data?.events ?? [];
  const posted = (e: PhoneBuEvent) => e.status === 'POSTED';
  const shown = events.filter((e) => chip === 'all' || (chip === 'posted' ? posted(e) : !posted(e)));
  const ev = events.find((e) => e.id === eventId) ?? null;

  if (ev) {
    const sm = summary(ev);
    const reasonOptional = can('override_bu_no_reason');
    return (
      <PhonePage title="BU event" back={`/builder-projects/${projectId}/bu-events`}>
        <p className="-mt-1 text-[13px] text-muted-foreground">{project?.name} · completion {dayText(ev.bu_date)}{ev.bu_ref_no ? ` · ${ev.bu_ref_no}` : ''}</p>
        <button type="button" className="self-start text-sm font-medium text-primary" onClick={() => setEventId(null)}>All events</button>
        {!posted(ev) && sm.open > 0 ? (
          <div role="status" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]">
            <Lock className="mt-0.5 h-4 w-4 flex-none" aria-hidden /> <span><b>Posting held.</b> {sm.open} unit{sm.open === 1 ? ' has' : 's have'} no confirmed agreement value.</span>
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <KpiTile label="BU differential" value={inr(sm.diff)} sub={`${sm.rows.length} units at cut-off`} />
          <KpiTile label="CGST + SGST" value={inr(sm.tax)} sub={posted(ev) ? `Posted ${dayText(ev.posted_at)}` : 'Into 3B on posting'} />
        </div>
        <TableCard title="Unit-wise" rowKey={(r) => r.id} rows={sm.rows}
          columns={[
            { key: 'u', header: 'Unit', cell: (r) => unitNo.get(r.unit_id) ?? '' },
            { key: 'c', header: 'Value', cell: (r) => (r.booked_at_cutoff ? <ToneBadge tone={CONFIRM_WORD[statusOf(ev.id, r.unit_id)].tone}>{CONFIRM_WORD[statusOf(ev.id, r.unit_id)].word}</ToneBadge> : 'Unsold') },
            { key: 'a', header: 'Agreement', numeric: true, cell: (r) => inr(r.agreement_value) },
            { key: 'd', header: 'Differential', numeric: true, cell: (r) => inr(r.differential_value) },
            { key: 't', header: 'Tax', numeric: true, cell: (r) => inr((Number(r.differential_cgst) || 0) + (Number(r.differential_sgst) || 0)) },
          ]}
          footer="BU date is the earlier of the permission and first occupation." />
        {!posted(ev) ? (
          <ListGroup label="Values waiting for the client">
            {sm.rows.filter((r) => r.booked_at_cutoff && !isAgreementCleared(statusOf(ev.id, r.unit_id))).map((r) => {
              const st = statusOf(ev.id, r.unit_id);
              const canAccept = canOverrideBuAgreement() && st !== 'DISPUTED';
              return (
                <ListRow key={r.id} onClick={canAccept ? () => setAccept(r) : undefined} title={`${unitNo.get(r.unit_id) ?? ''} · ${inr(r.agreement_value)}`}
                  sub={st === 'DISPUTED' ? 'Disputed: approve the client’s value on the desktop' : canAccept ? 'Tap to accept the value without the client' : 'Needs the duty: Accept agreement values'}
                  trailing={<ToneBadge tone={CONFIRM_WORD[st].tone}>{CONFIRM_WORD[st].word}</ToneBadge>} />
              );
            })}
            {!sm.open ? <ListRow title="Every booked unit's value is cleared" /> : null}
          </ListGroup>
        ) : null}
        <p className="px-1 text-xs text-muted-foreground">Sending the confirmation e-mail and posting the event are done on the desktop.</p>
        <DecisionSheet open={!!accept} onOpenChange={(o) => { if (!o) setAccept(null); }}
          title={`Accept ${accept ? unitNo.get(accept.unit_id) ?? '' : ''}'s value?`}
          summary={accept ? `${inr(accept.agreement_value)} is taken as the agreement value without the client’s confirmation. The reason is kept on the unit.` : null}
          confirmLabel="Accept value" reasonLabel={reasonOptional ? 'Reason (optional)' : 'Reason, at least 10 characters'} reasonRequired={!reasonOptional}
          onConfirm={async (reason) => {
            if (!accept || !user?.id) return;
            if (!reasonOptional && reason.length < 10) { toast.error('Give a reason of at least 10 characters.'); throw new Error('short'); }
            try {
              await overrideAgreementValue({ buEventId: ev.id, unitId: accept.unit_id, actorId: user.id, reason });
              toast.success('Agreement value accepted.');
              await load();
            } catch (e) { toast.error(`Could not accept: ${(e as Error).message}`); throw e; }
          }} />
      </PhonePage>
    );
  }

  return (
    <PhonePage title="BU events" back={`/builder-projects/${projectId}`}>
      {project ? <p className="-mt-1 text-[13px] text-muted-foreground">{project.name}</p> : null}
      <ChipRow label="Show" value={chip} onChange={setChip} chips={[
        { key: 'all', label: 'All', count: events.length },
        { key: 'open', label: 'Not posted', count: events.filter((e) => !posted(e)).length },
        { key: 'posted', label: 'Posted', count: events.filter(posted).length },
      ]} />
      {!data ? <SkeletonList rows={3} /> : shown.length ? (
        <ListGroup>
          {shown.map((e) => {
            const sm = summary(e);
            return (
              <ListRow key={e.id} onClick={() => setEventId(e.id)} leading={<CalendarCheck className="h-5 w-5 text-primary" aria-hidden />}
                title={`${dayText(e.bu_date)}${e.bu_ref_no ? ` · ${e.bu_ref_no}` : ''}`}
                sub={`${sm.rows.length} units · differential ${inr(sm.diff)} · tax ${inr(sm.tax)}`}
                trailing={posted(e) ? <ToneBadge tone="ok">Posted</ToneBadge> : sm.open ? <ToneBadge tone="warn">{sm.open} to confirm</ToneBadge> : <ToneBadge tone="info">Ready</ToneBadge>} />
            );
          })}
        </ListGroup>
      ) : <EmptyState title="No BU event yet" body="A BU event is recorded on the desktop when completion is reached." />}
    </PhonePage>
  );
};

// ── Adjustments ──────────────────────────────────────────────────────────
export const BuilderAdjustmentsPhone: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { project, units } = useProject(projectId);
  const [data, setData] = useState<PhoneAdjustments | null>(null);
  const [tab, setTab] = useState('reclass');
  useEffect(() => {
    if (!units) return;
    let live = true;
    loadPhoneAdjustments(projectId, units.map((u) => u.id)).then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) toast.error(`Could not load: ${(e as Error).message}`); });
    return () => { live = false; };
  }, [projectId, units]);
  const unitsRef = useRef(units);
  unitsRef.current = units;
  useLiveChanges(['builder_reclassifications', 'builder_bounce_reversals', 'builder_credit_notes', 'builder_cancellations'], { enabled: !!units, minGapMs: 3000 }, async () => {
    if (!units) return;
    const now = await loadPhoneAdjustments(projectId, units.map((u) => u.id));
    if (unitsRef.current === units) setData((was) => (sameValue(was, now) ? was : now));
  });
  const unitNo = new Map((units ?? []).map((u) => [u.id, u.unit_no]));
  return (
    <PhonePage title="Adjustments" back={`/builder-projects/${projectId}`}>
      {project ? <p className="-mt-1 text-[13px] text-muted-foreground">{project.name}</p> : null}
      <ChipRow label="Kind" value={tab} onChange={setTab} chips={[
        { key: 'reclass', label: 'Re-rating', count: data?.reclassifications.length },
        { key: 'bounce', label: 'Bounces', count: data?.bounces.length },
        { key: 'cn', label: 'Credit notes', count: data?.creditNotes.length },
        { key: 'cancel', label: 'Cancellations', count: data?.cancellations.length },
      ]} />
      {!data ? <SkeletonList rows={4} /> : (
        <ListGroup>
          {tab === 'reclass' && (data.reclassifications.length ? data.reclassifications.map((r) => (
            <ListRow key={r.id} title={`${unitNo.get(r.unit_id) ?? ''} · ${r.from_rate_pct}% to ${r.to_rate_pct}%`} sub={`${periodText(r.posting_period)} · differential tax ${inr(r.total_differential_tax)}`}
              trailing={<ToneBadge tone={r.status === 'REVERSED' ? 'muted' : r.status === 'POSTED' ? 'ok' : 'warn'}>{r.status}</ToneBadge>} />
          )) : <ListRow title="No re-rating" />)}
          {tab === 'bounce' && (data.bounces.length ? data.bounces.map((b) => (
            <ListRow key={b.id} title={`${unitNo.get(b.unit_id) ?? ''} · ${inr(b.consideration)}`} sub={`Bounced ${dayText(b.bounced_on)} · tax ${inr(b.cgst + b.sgst)}`}
              trailing={<ToneBadge tone="info">{b.status}</ToneBadge>} />
          )) : <ListRow title="No bounce reversal" />)}
          {tab === 'cn' && (data.creditNotes.length ? data.creditNotes.map((c) => (
            <ListRow key={c.id} title={`${c.doc_no ?? 'Credit note'} · ${unitNo.get(c.unit_id) ?? ''}`} sub={`${dayText(c.note_date)} · ${c.note_type} · taxable ${inr(c.taxable_value)}`}
              trailing={<span className="font-semibold">{inr(c.cgst + c.sgst)}</span>} />
          )) : <ListRow title="No credit note" />)}
          {tab === 'cancel' && (data.cancellations.length ? data.cancellations.map((c) => (
            <ListRow key={c.id} title={`${unitNo.get(c.unit_id) ?? ''} · cancelled ${dayText(c.cancellation_date)}`} sub={`Received ${inr(c.total_received)} · refund payable ${inr(c.refund_payable)}`}
              trailing={<ToneBadge tone="muted">{c.status}</ToneBadge>} />
          )) : <ListRow title="No cancellation" />)}
        </ListGroup>
      )}
      <p className="px-1 text-xs text-muted-foreground">Corrections are raised on the desktop: each one re-runs the unit&apos;s postings.</p>
    </PhonePage>
  );
};

// ── TDR / FSI ────────────────────────────────────────────────────────────
export const BuilderFsiPhone: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { project } = useProject(projectId);
  const [r, setR] = useState<FsiWorkingReport | null>(null);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const read = useCallback(async () => {
    const now = await fetchFsiWorking(projectId);
    if (idRef.current === projectId) setR((was) => (sameValue(was, now) ? was : now));
  }, [projectId]);
  useEffect(() => { read().catch((e) => toast.error(`Could not load: ${(e as Error).message}`)); }, [read]);
  useLiveChanges(['builder_fsi_workings', 'builder_fsi_consents', 'builder_bu_events'], { minGapMs: 3000 }, () => read());
  return (
    <PhonePage title="TDR / FSI" back={`/builder-projects/${projectId}`}>
      {project ? <p className="-mt-1 text-[13px] text-muted-foreground">{project.name} · reverse charge, 3.1(d)</p> : null}
      {!r ? <SkeletonList rows={3} /> : r.lines.length ? (
        <>
          <KpiTile label="Reverse charge, all events" value={inr(r.totals.totalRcm)} sub={`Residential ${inr(r.totals.residentialRcm)} · commercial ${inr(r.totals.commercialRcm)}`} />
          {r.lines.map((l, i) => (
            <KeyValueCard key={i} title={`BU ${dayText(l.buDate)}${l.buRefNo ? ` · ${l.buRefNo}` : ''}`} rows={[
              { label: 'Status', value: <ToneBadge tone={l.status === 'POSTED' ? 'ok' : 'warn'}>{l.status === 'POSTED' ? 'Posted' : l.status}</ToneBadge> },
              { label: 'FSI allocated', value: inr(l.allocatedValue), numeric: true },
              { label: 'Residential, capped per unit', value: inr(l.residentialRcm), numeric: true },
              { label: 'Commercial', value: inr(l.commercialRcm), numeric: true },
              { label: 'Tax', value: inr(l.totalRcm), numeric: true },
              { label: 'Period', value: periodText(l.periodMonth) },
              ...(l.consent ? [{ label: 'Client consent', value: l.consent }] : []),
            ]} note="Never 4A(3) ITC, except the commercial leg in a REP other than an RREP." />
          ))}
        </>
      ) : <EmptyState title="No FSI working yet" body="The working is prepared on the desktop from a BU event." />}
      <p className="px-1 text-xs text-muted-foreground">Preparing, posting and the consent trail are done on the desktop.</p>
    </PhonePage>
  );
};

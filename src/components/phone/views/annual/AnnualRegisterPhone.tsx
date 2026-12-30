// Annual return on the phone: the register (PArRegister board, phone 1 and 2).
// Every client ticked for GSTR-9 / 9C in the year, its applicability (the
// same applicability() the desktop register runs) and where its working
// stands in the sign-off (signoffFlow.ts). Whose work is one switch, the
// stages are one row of chips; a row opens the client's working (?client=).
// Turnover typing, allotment in bulk and the filed-status Pull stay on the
// desktop (the Pull: never from a phone).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { CalendarRange } from 'lucide-react';
import { toast } from 'sonner';
import { ChipRow, DeskOnlyNote, EmptyState, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { useSignoffActor } from '@/components/gstr9/signoff/useSignoffActor';
import { applicability, croreText, type Applicability } from '@/lib/gstr9/applicability';
import { filingVerdict, type FilingTone } from '@/lib/gstr9/filedStatus';
import { lockMarkLabel, lockMarkTone, type LockMark } from '@/lib/gstr9/filingLock';
import { loadAnnualFilings, type AnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import { loadRegister, type RegisterData } from '@/lib/gstr9/register';
import { annualDueDate } from '@/lib/gstr9/selfCheck';
import {
  isMine, isMyTurn, nextSentence, STAGE_META, toSignoffState, type SignoffState, type Stage,
} from '@/lib/gstr9/signoffFlow';
import { dayText, PickSheet, SearchField, ToneBadge, type Tone } from '../phase4Ui';

const NOT_STARTED = toSignoffState(null);

type Whose = 'turn' | 'mine' | 'all';
type StageChip = 'all' | Stage;

export const STAGE_TONE: Record<Stage, Tone> = {
  not_started: 'muted', preparing: 'warn', sent_back: 'bad', prepared: 'info', verified: 'navy', locked: 'ok',
};
const FILING_TONE: Record<FilingTone, Tone> = { good: 'ok', warn: 'warn', bad: 'bad', info: 'info', muted: 'muted' };

interface Row {
  id: string;
  name: string;
  gstin: string | null;
  a: Applicability;
  s: SignoffState;
  turnover: number | null;
  verdict9: ReturnType<typeof filingVerdict>;
  verdict9c: ReturnType<typeof filingVerdict>;
  /** Filed while the working was not locked, or open again since (§61). */
  marks: Array<[string, LockMark]>;
}

const returnsText = (a: Applicability): string =>
  a.file9 ? (a.file9c ? 'GSTR-9 + 9C' : 'GSTR-9 only')
    : a.gstr9 === 'unknown' ? 'Turnover needed'
      : a.gstr9 === 'not_applicable' ? 'Not applicable' : 'Exempt';

export const AnnualRegisterPhone: React.FC<{
  financialYear: string;
  fyChoices: string[];
  dueFY: string;
  onFY: (fy: string) => void;
  onOpen: (clientId: string) => void;
}> = ({ financialYear, fyChoices, dueFY, onFY, onOpen }) => {
  const me = useSignoffActor();
  const [data, setData] = useState<RegisterData | null>(null);
  const [filings, setFilings] = useState<Map<string, AnnualFilings>>(new Map());
  const [loading, setLoading] = useState(true);
  const [whose, setWhose] = useState<Whose>('all');
  const [stage, setStage] = useState<StageChip>('all');
  const [q, setQ] = useState('');
  const [fyOpen, setFyOpen] = useState(false);
  const [onlyMarked, setOnlyMarked] = useState(false);

  const fyRef = useRef(financialYear);
  fyRef.current = financialYear;
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [d, f] = await Promise.all([
        loadRegister(financialYear),
        loadAnnualFilings(financialYear).catch(() => new Map<string, AnnualFilings>()),
      ]);
      setData(d);
      setFilings(f);
    } catch (e) {
      toast.error('Could not load the clients: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  }, [financialYear]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['annual_return_periods', 'annual_return_docs', 'client_annual_turnover', 'client_scheme_history', 'clients'], { fy: financialYear, minGapMs: 5_000 }, async () => {
    const d = await loadRegister(financialYear);
    if (fyRef.current === financialYear) setData(d);
  });
  useLiveChanges(['gst_filed_returns', 'annual_return_periods', 'annual_filing_exceptions'], { own: true, minGapMs: 15_000 }, async () => {
    const f = await loadAnnualFilings(financialYear);
    if (fyRef.current === financialYear) setFilings(f);
  });

  const rows = useMemo<Row[]>(() => (data?.clients ?? []).map((c) => {
    const t = data?.turnover.get(c.id);
    const turnover = t?.aggregate_turnover === null || t?.aggregate_turnover === undefined ? null : Number(t.aggregate_turnover);
    const a = applicability({
      financialYear,
      registrationType: c.registration_type,
      schemeHistory: data?.schemes.get(c.id),
      registrationDate: c.registration_date,
      cancellationDate: c.cancellation_date || c.registration_cancellation_date,
      registrationCancellationDate: c.registration_cancellation_date,
      turnover,
      gstr9OptIn: !!t?.gstr9_opt_in,
      gstr9cOptIn: !!t?.gstr9c_opt_in,
      gstr9Override: t?.gstr9_override ?? null,
      gstr9cOverride: t?.gstr9c_override ?? null,
    });
    const s = data?.working.get(c.id) ?? NOT_STARTED;
    return { id: c.id, name: c.name, gstin: c.gstin, a, s, turnover, verdict9: filingVerdict('GSTR-9', a, filings.get(c.id)?.g9 ?? null, financialYear), verdict9c: filingVerdict('GSTR-9C', a, filings.get(c.id)?.g9c ?? null, financialYear),
      marks: ([['GSTR-9', filings.get(c.id)?.m9], ['GSTR-9C', filings.get(c.id)?.m9c]] as Array<[string, LockMark | null | undefined]>).filter((m): m is [string, LockMark] => !!m[1]) };
  }), [data, filings, financialYear]);

  const byWhose = useMemo(() => rows.filter((r) => whose === 'all' || (whose === 'turn' ? isMyTurn(r.s, me) : isMine(r.s, me))), [rows, whose, me]);
  const counts = useMemo(() => {
    const m: Record<Stage, number> = { not_started: 0, preparing: 0, sent_back: 0, prepared: 0, verified: 0, locked: 0 };
    byWhose.forEach((r) => { m[r.s.stage] += 1; });
    return m;
  }, [byWhose]);
  const needle = q.trim().toLowerCase();
  const shown = byWhose.filter((r) => (stage === 'all' || r.s.stage === stage) && (!onlyMarked || r.marks.length > 0) && (!needle || `${r.name} ${r.gstin ?? ''}`.toLowerCase().includes(needle)));
  const turnCount = rows.filter((r) => isMyTurn(r.s, me)).length;
  const toFile = rows.filter((r) => r.a.file9).length;
  const needed = rows.filter((r) => r.a.gstr9 === 'unknown').length;
  const due = annualDueDate(financialYear);
  // The year's status cards (23 Dec 2026), as on the desktop register: sign-off over the workings to file, then the portal.
  const filing = rows.filter((r) => r.a.file9);
  const lockedN = filing.filter((r) => r.s.stage === 'locked').length;
  const returnedN = filing.filter((r) => r.s.stage === 'sent_back').length;
  const toVerifyN = filing.filter((r) => r.s.stage === 'prepared').length;
  const toReviewN = filing.filter((r) => r.s.stage === 'verified').length;
  const filed9 = filing.filter((r) => r.verdict9.key === 'filed' || r.verdict9.key === 'filed_late').length;
  const files9c = rows.filter((r) => r.a.file9c);
  const filed9c = files9c.filter((r) => r.verdict9c.key === 'filed' || r.verdict9c.key === 'filed_late').length;
  const overdue9 = filing.filter((r) => r.verdict9.key === 'overdue').length;
  const marked = rows.filter((r) => r.marks.length > 0);
  const noLockN = marked.filter((r) => r.marks.some(([, m]) => m.mark === 'without_lock')).length;
  const pickStage = (k: StageChip) => { setOnlyMarked(false); setWhose('all'); setStage((cur) => (cur === k ? 'all' : k)); };

  const chips = (['all', 'not_started', 'preparing', 'sent_back', 'prepared', 'verified', 'locked'] as StageChip[]).map((k) => ({
    key: k,
    label: k === 'all' ? 'All' : k === 'sent_back' ? 'Returned' : STAGE_META[k].label,
    count: k === 'all' ? byWhose.length : counts[k],
  }));

  return (
    <PhonePage
      title="Annual return"
      subtitle={`FY ${financialYear}${due ? ` · due ${dayText(due)}` : ''} · GSTR-9 & 9C`}
      action={(
        <button type="button" onClick={() => setFyOpen(true)} aria-label="Change the financial year"
          className="flex h-11 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-[13px] font-medium">
          <CalendarRange className="h-4 w-4" aria-hidden /> FY {financialYear}
        </button>
      )}
    >
      <div className="grid grid-cols-3 gap-2">
        <KpiTile label="Waiting on me" value={turnCount} onClick={() => { setOnlyMarked(false); setWhose('turn'); setStage('all'); }} />
        <KpiTile label="To file" value={toFile} />
        <KpiTile label="Turnover needed" value={needed} />
        <KpiTile label="To verify" value={toVerifyN} onClick={() => pickStage('prepared')} />
        <KpiTile label="To review" value={toReviewN} onClick={() => pickStage('verified')} />
        <KpiTile label="Returned" value={returnedN} onClick={() => pickStage('sent_back')} />
        <KpiTile label="Locked" value={`${lockedN}/${filing.length}`} onClick={() => pickStage('locked')} />
        <KpiTile label="GSTR-9 filed" value={`${filed9}/${filing.length}`} sub={overdue9 ? `${overdue9} overdue` : undefined} />
        <KpiTile label="GSTR-9C filed" value={`${filed9c}/${files9c.length}`} />
        {marked.length || onlyMarked ? (
          <KpiTile label="Filed, not locked" value={marked.length} sub={onlyMarked ? 'Shown below, tap for all' : `${noLockN} without lock`}
            onClick={() => { setWhose('all'); setStage('all'); setOnlyMarked((v) => !v); }} />
        ) : null}
      </div>

      <Segmented label="Whose work" value={whose} onChange={(k) => setWhose(k as Whose)}
        options={[{ key: 'turn', label: 'Waiting on me' }, { key: 'mine', label: 'Mine' }, { key: 'all', label: 'Everyone' }]} />
      <ChipRow label="Sign-off stage" chips={chips} value={stage} onChange={(k) => setStage(k as StageChip)} />
      <SearchField value={q} onChange={setQ} placeholder="Client or GSTIN" />

      {loading && !data ? <SkeletonList rows={6} /> : shown.length === 0 ? (
        <EmptyState title={whose === 'turn' ? 'Nothing waiting on you' : 'No working here'}
          body={whose === 'all' ? 'No client ticked for GSTR-9 / 9C matches. Clients are ticked in Edit Client → Services.' : 'Switch to Everyone to see every working of the year.'} />
      ) : (
        <ListGroup label={`${shown.length} working${shown.length === 1 ? '' : 's'}`}>
          {shown.map((r) => {
            const next = nextSentence(r.s);
            return (
              <ListRow key={r.id} onClick={() => onOpen(r.id)}
                leading={<ToneBadge tone={STAGE_TONE[r.s.stage]} className="w-[84px] justify-center">{r.s.stage === 'sent_back' ? 'Returned' : STAGE_META[r.s.stage].label}</ToneBadge>}
                title={r.name}
                sub={[...r.marks.map(([k, m]) => `${k}: ${lockMarkLabel(m)}`), returnsText(r.a), r.turnover !== null ? croreText(r.turnover) : null, next].filter(Boolean).join(' · ')}
                trailing={r.marks.length ? <ToneBadge tone={r.marks.some(([, m]) => lockMarkTone(m) === 'bad') ? 'bad' : 'warn'}>{lockMarkLabel((r.marks.find(([, m]) => lockMarkTone(m) === 'bad') ?? r.marks[0])[1])}</ToneBadge> : r.a.file9 ? <ToneBadge tone={FILING_TONE[r.verdict9.tone]}>{r.verdict9.label}</ToneBadge> : undefined}
              />
            );
          })}
        </ListGroup>
      )}

      <DeskOnlyNote kind="pull" fact="The GSTR-9 / 9C filed status shown here is what the last desktop pull read." />
      <p className="px-1 text-xs text-muted-foreground">Typing turnover, overrides and allotting in bulk are on the desktop register.</p>

      <PickSheet open={fyOpen} onOpenChange={setFyOpen} title="Financial year" value={financialYear}
        options={fyChoices.map((fy) => ({ key: fy, label: `FY ${fy}`, sub: fy === dueFY ? 'Due now' : undefined }))}
        onPick={(fy) => onFY(fy)} />
    </PhonePage>
  );
};

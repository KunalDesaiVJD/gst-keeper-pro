// Annual return on the phone: one client's working (PArRegister phone 4,
// PArOverview, PArTables, PArPayables, PArSignoff boards). It lives inside the
// desktop's own WorkspaceProvider, so every figure is the engine's and every
// write goes through the same versioned save (update / justify) and the same
// sign-off functions (signoff / setStatus), which the database checks again.
// Views, by ?pv=: the working (default), diffs, tables, payables, signoff and
// step (?ps=<step>). Bulk grids stay on the desktop; pulls and the GSTR-9C
// JSON for the portal never start here.
import { booksReversalLabel } from '@/lib/gstr9/noItcBuilder';
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, MoreHorizontal } from 'lucide-react';
import {
  ActionBar, ActionSheet, ChipRow, DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList,
  Stepper, TableCard, type BarAction, type SheetGroup,
} from '@/components/phone';
import { StepNotice, StepNoticeBar, StepNoticeProvider } from '@/components/gstr9/notices/StepNotices';
import { useSignedEdits } from '@/components/gstr9/signoff/useSignedEdits';
import { hsnExpectedTaxable, hsnTaxNote } from '@/lib/gstr9/hsnCheck';
import { hsnFigure, stillOpenWords } from '@/components/gstr9/signoff/SignedEditsBanner';
import { signedEditsWords } from '@/lib/gstr9/afterSignoff';
import { dmy } from '@/lib/gstr9/filedStatus';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import ExportMenu from '@/components/gstr9/ExportMenu';
import { useSelfCheck } from '@/components/gstr9/selfcheck/useSelfCheck';
import { AnswersTooNote, OtherSideHint, SameAmountOffers, SharedRemarkCard } from '@/components/gstr9/remarks/SharedRemarkCard';
import { blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { RemarkGuideNote, RemarkRulesNote } from '@/components/gstr9/remarks/RemarkRules';
import { sharedText } from '@/lib/gstr9/sharedRemarks';
import { useRemarkEffects } from '@/components/gstr9/remarks/useRemarkEffects';
import { useApplicability } from '@/components/gstr9/register/useApplicability';
import { NO_9C_LABEL, STEP_META, stepOff, stepStatuses, type BadgeTone } from '@/components/gstr9/overview/steps';
import { typedAmount, useT13Import } from '@/components/gstr9/reco/useT13Import';
import { useItcAnswer } from '@/components/gstr9/reco/useItcAnswer';
import { diffStatus, explainedWords, signoffBlockers, T4_ROWS, untiedReason, type DiffLine, type DiffStatusKind, type PayableSideWorking, type StepKey } from '@/lib/gstr9/engine';
import { BOX_NOTE, boxOf, itcDiffWords, lapseNote, lastYearItcNote, TableLinks, pickProblem, prevYearNote, SplitEditor, splitOpened, splitStart, yearHeadNotes } from '@/components/gstr9/ui';
import { bvpDispositionsFor, dispositionOf, isItcLine, isYearTotalLine, itcAbove } from '@/lib/gstr9/bvpRule';
import { GSTR9C_LINKED_REASONS, isGstr9cLine } from '@/lib/gstr9/linkedReasons';
import { PERSON_ONLY } from '@/lib/assistant/fill';
import { tallyLine, tallyNeedsLook } from '@/lib/gstr9/remarkTally';
import { itcPlain, list as itcList } from '@/lib/gstr9/itcPlain';
import { FigureOpen, FigureText, ItcFigures } from '@/components/gstr9/reco/ItcFigures';
import { LawRefs } from '@/components/gstr9/reco/RemarkVerdicts';
import { RemarkList } from '@/components/gstr9/reco/RemarkList';
import { outdatedText, useItcCase } from '@/components/gstr9/reco/useItcCase';
import { heldByEffect, isSolved } from '@/lib/gstr9/solvedReasons';
import { displayName, nextSentence, stageSentence, STAGE_META } from '@/lib/gstr9/signoffFlow';
import type { BvpDisposition, BvpSplitPart, Tax, ValTax } from '@/lib/gstr9/types';
import { zeroRateRows, ZERO_RATE_WHY } from '@/lib/gstr9/zeroRate';
import { misnamedNonGst, MISNAMED_WHY, rowMessages } from '@/lib/gstr9/rightRows';
import { AnnualDraftPhone } from './AnnualDraftPhone';
import { AnnualBooksPhone } from './AnnualBooksPhone';
import { AnnualPapersPhone } from './AnnualPapersPhone';
import { AnnualHelpPhone } from './AnnualHelpPhone';
import { AnnualReversalPhone } from './AnnualReversalPhone';
import { InterestOverrideControls, OverrideSaid } from '@/components/gstr9/payables/InterestOverrideControls';
import { isInterestLine } from '@/lib/gstr9/autoInterest';
import { useHelp } from '@/components/gstr9/help/HelpProvider';
import { AnnualSignoffView, useSignoffPrimary } from './AnnualSignoffPhone';
import { MONTH_LABEL } from '@/lib/gstr9/engine';
import { BU_SCOPE_LABEL, BU_SHOWN_LABEL } from '@/lib/gstr9/buReversal';
import { CARPET_SOURCE_LABEL, carpetPct, carpetSplitRows, carpetSplits } from '@/lib/gstr9/builderCarpet';
import { STAGE_TONE } from './AnnualRegisterPhone';
import { inr, NoteField, PhoneSheet, SheetButtons, ToneBadge, type Tone } from '../phase4Ui';

const sumTax = (t: Tax): number => t.i + t.c + t.s + t.x;
const BADGE_TONE: Record<BadgeTone, Tone> = { success: 'ok', warning: 'warn', destructive: 'bad', info: 'info', secondary: 'muted', outline: 'muted' };
const DIFF_TONE: Record<DiffStatusKind, Tone> = { recheck: 'warn', open: 'bad', justified: 'info', matched: 'ok', info: 'muted', within: 'muted' };

/** The biggest gap of a line, on the heads that count for it. */
const gapOf = (d: DiffLine): number => {
  const heads = d.hasTax ? [d.diff.i, d.diff.c, d.diff.s, d.diff.x] : [];
  const all = [...heads, ...(d.hasTaxable ? [d.diff.t] : [])];
  return all.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
};

type View = 'home' | 'diffs' | 'tables' | 'payables' | 'signoff' | 'step' | 'help';

export const AnnualWorkingPhone: React.FC<{ backTo?: string }> = ({ backTo }) => {
  const ws = useWorkspace();
  const [params, setParams] = useSearchParams();
  const view = (params.get('pv') as View | null) ?? 'home';
  const go = (v: View, extra?: Record<string, string>) => {
    const next = new URLSearchParams(params);
    if (v === 'home') { next.delete('pv'); next.delete('ps'); } else next.set('pv', v);
    Object.entries(extra ?? {}).forEach(([k, val]) => next.set(k, val));
    setParams(next, { replace: false });
    window.scrollTo({ top: 0 });
  };

  if (ws.loading) {
    return (
      <PhonePage title={ws.client.name} back={backTo}>
        <SkeletonList rows={6} />
      </PhonePage>
    );
  }
  if (view === 'signoff') return <AnnualSignoffView />;
  if (view === 'diffs') return <DiffsView />;
  if (view === 'tables') return <TablesView />;
  if (view === 'payables') return <PayablesView />;
  if (view === 'help' && ws.isStaff) return <AnnualHelpPhone />;
  if (view === 'step' && stepOff(params.get('ps') ?? '', ws.workings.ctx.no9c)) return <StepNoticeProvider><HomeView onGo={go} backTo={backTo} /></StepNoticeProvider>;
  if (view === 'step') return <StepView step={(params.get('ps') as StepKey) ?? 'overview'} onGo={go} />;
  return <StepNoticeProvider><HomeView onGo={go} backTo={backTo} /></StepNoticeProvider>;
};

// ── The working ──────────────────────────────────────────────────────────
const HomeView: React.FC<{ onGo: (v: View, extra?: Record<string, string>) => void; backTo?: string }> = ({ onGo, backTo }) => {
  const { client, financialYear, workings: w, docs, period, signoffState: s, isStaff, locked, frozen, reviewBlock, saveState, lastSavedAt, canEditReasons } = useWorkspace();
  const signed = useSignedEdits();
  const { result: app } = useApplicability(client, financialYear);
  const [more, setMore] = useState(false);
  const statuses = useMemo(() => stepStatuses(docs, w, period), [docs, w, period]);
  const open = w.diffs.filter((d) => d.open);
  const primary = useSignoffPrimary();
  const step = s.stage === 'locked' ? 3 : s.verified ? 2 : s.prepared ? 1 : 0;
  const steps = STEP_META.filter((m) => m.key !== 'overview' && (m.key !== 'help' || isStaff));
  const hints = useHelp()?.items.length ?? 0;

  const openStep = (k: StepKey) => {
    if (k === 'review') onGo('signoff');
    else if (k === 'payables' || k === 'help') onGo(k);
    else if (k === 'gstr9' || k === 'gstr9c') onGo('tables', { pt: k });
    else onGo('step', { ps: k });
  };

  const sheet: SheetGroup[] = [
    { key: 'go', label: 'The working', items: [
      { key: 'signoff', label: 'Sign-off & lock', onSelect: () => onGo('signoff') },
      { key: 'diffs', label: 'Every difference', onSelect: () => onGo('diffs') },
      { key: 'tables', label: w.ctx.no9c ? 'GSTR-9 tables' : 'GSTR-9 and 9C tables', onSelect: () => onGo('tables') },
      { key: 'pay', label: 'Payables & set-off', onSelect: () => onGo('payables') },
    ] },
  ];

  const bar: BarAction = primary
    ? { label: primary.label, onClick: () => onGo('signoff') }
    : { label: 'Sign-off & lock', onClick: () => onGo('signoff') };

  return (
    <PhonePage title={client.name} back={backTo}
      action={<button type="button" onClick={() => setMore(true)} aria-label="More" className="flex h-11 w-11 items-center justify-center"><MoreHorizontal className="h-5 w-5" /></button>}
      actionBar={isStaff ? <ActionBar primary={bar} secondary={open.length ? { label: `${open.length} open`, onClick: () => onGo('diffs') } : undefined} /> : undefined}
    >
      <p className="-mt-1 text-[13px] text-muted-foreground">
        {client.gstin} · FY {financialYear} · {saveState === 'error' ? 'Not saved' : lastSavedAt ? `Saved ${lastSavedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Autosave on'}
      </p>

      <section className="rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <ToneBadge tone={STAGE_TONE[s.stage]}>{STAGE_META[s.stage].label}</ToneBadge>
          {app ? <span className="text-[13px] text-muted-foreground">{app.file9 ? (app.file9c ? 'GSTR-9 + 9C' : 'GSTR-9 only') : 'Not filing'}</span> : null}
        </div>
        <p className="mt-2 text-[15px] font-medium">{stageSentence(s, { notes: false })}</p>
        {isStaff && nextSentence(s) ? <p className="text-[13px] text-muted-foreground">Next: {nextSentence(s)}</p> : null}
        <Stepper className="mt-3" steps={['Prepare', 'Verify', 'Review & lock']} current={step} />
      </section>

      <StepNoticeBar phone />
      {locked || frozen || reviewBlock ? (
        <StepNotice id="readonly" level="info" short={locked ? 'Locked: read-only' : frozen ? 'Verified: read-only' : 'Read-only for you'}>
          {locked ? (canEditReasons ? 'Reasons stay open to you; HSN and DRC-03 are changed on the desktop. The other figures stay until it is unlocked.' : 'Nothing changes until it is unlocked.')
            : frozen ? `Verified by ${displayName(period?.verified_by_name)}. Frozen for everyone until the verification is withdrawn or it is returned for changes.` : reviewBlock}
        </StepNotice>
      ) : null}
      {signed?.filed && signed.filedHsn.length ? (
        <StepNotice id="filedhsn" level="stop" short="HSN differs from the filed GSTR-9">
          HSN here differs from the GSTR-9 filed on {dmy(signed.filed.filedOn)}: {signed.filedHsn.slice(0, 3).map((h) => `${h.hsn || 'no code'} was ${hsnFigure(h.was)}, now ${hsnFigure(h.now)}`).join('; ')}{signed.filedHsn.length > 3 ? ` and ${signed.filedHsn.length - 3} more` : ''}. A filed GSTR-9 cannot be revised.
        </StepNotice>
      ) : null}
      {signed && signedEditsWords(signed.edits) ? (
        <StepNotice id="signed" level={stillOpenWords(signed, w.tolerance).length ? 'todo' : 'info'} short={`Changed since the sign-off: ${signedEditsWords(signed.edits)}`}>
          {signed.edits.last ? `Last by ${displayName(signed.edits.last.by ?? '') || 'someone'}.` : ''}{signed.hsnGap ? ' Now Table 17 does not tie to the turnover.' : ''} What is open or still payable shows below.
        </StepNotice>
      ) : null}

      <KpiTile label="Turnover, Table 5N" value={inr(w.g9.t5.N.t)} sub={w.ctx.no9c ? undefined : `9C 5R unreconciled ${inr(w.gstr9c.t5.R)}`} />
      <div className="grid grid-cols-2 gap-2">
        <KpiTile label="Net ITC, 7J" value={inr(sumTax(w.g9.t7J))} />
        <KpiTile label="Still payable" value={inr(sumTax(w.payables.totals.balance))} onClick={() => onGo('payables')} />
      </div>

      <ListGroup label={`Open differences · ${open.length}`} aside={<button type="button" className="text-primary" onClick={() => onGo('diffs')}>All {w.diffs.filter((d) => d.requiresReason || d.shared?.closes || d.open || d.mustTie).length}</button>}>
        {open.length ? open.slice(0, 4).map((d) => (
          <ListRow key={d.key} onClick={() => onGo('diffs', { dk: d.key })} title={d.label}
            sub={`${STEP_META.find((m) => m.key === d.step)?.label ?? ''} · ${diffStatus(d, w.tolerance).label}`}
            trailing={<span className="font-semibold">{inr(gapOf(d))}</span>} />
        )) : <ListRow leading={<CheckCircle2 className="h-5 w-5 text-success" aria-hidden />} title="No open difference" sub="Every line ties, is within tolerance or has its reason" />}
      </ListGroup>

      <ListGroup label="Steps">
        {steps.map((m) => {
          const st = statuses[m.key];
          const n = w.stepOpen[m.key] ?? 0;
          if (stepOff(m.key, w.ctx.no9c)) {
            // GSTR-9C not enabled: listed so the numbers match the desktop, but it does not open (§38).
            return <ListRow key={m.key} className="opacity-60" title={`${m.n}. ${m.label}`} trailing={<ToneBadge tone="muted">{NO_9C_LABEL}</ToneBadge>} />;
          }
          return (
            <ListRow key={m.key} onClick={() => openStep(m.key)} title={`${m.n}. ${m.label}`} sub={st?.detail}
              trailing={m.key === 'help' && hints ? <ToneBadge tone="warn">{hints} to look at</ToneBadge> : n > 0 ? <ToneBadge tone="bad">{n} open</ToneBadge> : st ? <ToneBadge tone={BADGE_TONE[st.tone]}>{st.label}</ToneBadge> : undefined} />
          );
        })}
      </ListGroup>

      <section className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card px-4 py-3.5">
        <h2 className="text-[15px] font-semibold">Working papers</h2>
        <p className="text-xs text-muted-foreground">The same Big4 files as the desktop: W/P refs, preparer and the sign-off sheet.</p>
        <ExportMenu only={['excel', 'wppdf', 'gstr9pdf', 'noticepdf']} size="default" />
      </section>

      <ActionSheet open={more} onOpenChange={setMore} title={client.name} groups={sheet} />
    </PhonePage>
  );
};

// ── ITC in plain words: books, GSTR-3B, the difference and what happens to it (as the desktop's card, docs §49) ──
const ItcPlainPhone: React.FC = () => {
  const { workings: w } = useWorkspace();
  const p = useMemo(() => itcPlain(w), [w]);
  const c = useItcCase();
  const { view } = c;
  const [row, setRow] = useState<(typeof view.rows)[number] | null>(null);
  const amount = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  /** Each head the row has something on, one under the other. */
  const figures = (r: (typeof view.rows)[number]) => {
    const on = view.heads.filter((h) => Math.abs(r.value[h.key]) > 0.004);
    return on.length ? on.map((h) => `${h.key === 'c' && view.csSame ? 'CGST, SGST each' : h.label} ${amount(r.value[h.key])}`).join(' · ') : 'Nil';
  };
  const stops = p.todo.filter((t) => t.tone === 'stop');
  const dos = p.todo.filter((t) => t.tone === 'do').map((t) => t.text);
  const groups = [
    { id: 'figures', title: 'Books and GSTR-3B', rows: view.rows.filter((r) => r.section === 'figures' || r.section === 'difference') },
    { id: 'outcome', title: 'What happens to the difference', rows: view.rows.filter((r) => r.section === 'outcome') },
    ...view.blocks.map((b) => ({ id: b.id as string, title: b.title, rows: view.rows.filter((r) => r.block === b.id) })),
  ].filter((g) => g.rows.length);
  return (
    <ItcFigures itcCase={c.itcCase} phone>
      {stops.length ? <div role="alert" className="rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]"><b>Sign-off waits for this.</b> <FigureText>{stops.map((t) => t.text).join(' ')}</FigureText></div> : null}
      {dos.length ? <div role="status" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]"><b>Still to do:</b> <FigureText>{dos.join(' ')}</FigureText></div> : null}
      {!p.todo.length && !dos.length && !(w.ctx.noItcBuilder && !p.ties) && view.verdicts.every((v) => v.verdict === 'allowed' || v.verdict === null) ? <div role="status" className="rounded-xl bg-success/15 px-3.5 py-3 text-[13px]"><b>{p.ties ? 'The books and the GSTR-3B agree.' : 'The difference is explained.'}</b> Nothing left to do here.</div> : null}
      {p.payablesGap ? <div role="note" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]">Payables does not carry the same DRC-03 amount as the reason: it differs by {itcList(p.payablesGap)}.</div> : null}
      {c.itcCase.toPull ? <p className="px-1 text-[13px] text-muted-foreground"><FigureText first={['x.t13', 'x.t12']}>{c.itcCase.toPull}</FigureText></p> : null}
      {c.state === 'working' ? <p role="status" className="px-1 text-[13px] text-muted-foreground">The assistant is preparing this table for this client.</p> : null}
      {c.outdated && c.state === 'rules' ? <div role="status" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]"><b>The AI table is out of date.</b> {outdatedText(c.outdated)}</div> : null}
      {c.error ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">The AI could not prepare this table, so it shows the app’s own logic and checks. {c.error}</div> : null}
      {view.summary ? <p className="px-1 text-[15px] leading-snug"><FigureText>{view.summary}</FigureText></p> : null}
      {groups.map((g) => (
        <ListGroup key={g.id} label={g.title}>
          {g.rows.map((r) => <ListRow key={r.id} title={<span className={`block whitespace-normal leading-snug ${r.kind === 'total' ? '' : 'font-medium'}`}>{r.label}</span>} sub={<span className="block whitespace-normal"><span className="block tabular-nums text-foreground">{figures(r)}</span><span className="mt-0.5 block leading-snug">{r.logic}</span></span>} onClick={() => setRow(r)} />)}
        </ListGroup>
      ))}
      {view.verdicts.length ? <h2 className="px-1 text-[15px] font-semibold">Is each remark correct?</h2> : null}
      {view.verdicts.length ? <RemarkList verdicts={view.verdicts} phone /> : null}
      {view.verdicts.length ? <p className="px-1 text-xs text-muted-foreground">A remark to be corrected is corrected, or kept with a reason, before Mark prepared. Verify and Lock are not held by it.</p> : null}
      {c.ask ? <button type="button" onClick={c.ask} className="h-12 rounded-xl border border-border bg-card text-[15px] font-medium">{c.state === 'ready' || c.outdated ? 'Prepare again' : 'Prepare with AI'}</button> : null}
      <PhoneSheet open={!!row} onOpenChange={(o) => { if (!o) setRow(null); }} title={row?.label ?? ''}>
        {row ? (
          <div className="flex flex-col gap-3 text-[15px] leading-snug">
            <KeyValueCard rows={view.heads.map((h) => ({ label: h.label, value: amount(row.value[h.key]), numeric: true }))} />
            <FigureOpen id={row.id} before={() => setRow(null)} />
            <p>{row.logic}</p>
            <LawRefs refs={row.refs} />
            {row.where ? <p className="text-[13px] text-muted-foreground">Where: {row.where}</p> : null}
          </div>
        ) : null}
      </PhoneSheet>
    </ItcFigures>
  );
};

// ── ITC: is all of it claimed next year? Yes or No, with a remark (as the desktop's card) ──
const ItcAnswerPhone: React.FC = () => {
  const { readOnly, canEditReasons, workings: w } = useWorkspace();
  const a = useItcAnswer();
  const t13Line = w.diffs.find((d) => d.key === 'itc.t13');
  const [pick, setPick] = useState<'yes' | 'no' | null>(a.answer);
  const [draft, setDraft] = useState(a.remark);
  useEffect(() => { setPick(a.answer); setDraft(a.remark); }, [a.answer, a.remark]);
  const why = a.insideA ? 'Take the reversal out of 7H1 first.' : pick ? a.remarkProblem(pick === 'yes', draft) : 'Answer Yes or No.';
  const choose = (p: 'yes' | 'no') => {
    setPick(p);
    if (p === 'yes' && (!draft.trim() || draft === a.remark)) setDraft(a.answer === 'yes' && a.remark ? a.remark : a.yesRemark);
    if (p === 'no' && draft === a.yesRemark) setDraft('');
  };
  if (!a.asked && !a.insideA) return null;
  return (
    <section className="flex flex-col gap-2.5 rounded-2xl border border-border/60 bg-card px-4 py-3.5">
      {a.insideA ? (
        <div role="note" className="flex flex-col gap-2 rounded-xl bg-muted px-3.5 py-3 text-[13px]">
          <span>Reversal taken off twice: {inr(sumTax(a.insideA))}. The GSTR-3B had already left it out of Table 4A, and 7H1 reduces 7J by it again.</span>
          {!readOnly ? <button type="button" onClick={() => a.setInsideA(true)} className="h-11 rounded-xl border border-border bg-card text-[15px] font-medium">Take it out of 7H1</button> : null}
        </div>
      ) : null}
      {a.asked ? (
        <>
          <h2 className="text-[15px] font-semibold">ITC not claimed this year: is all of it claimed next year?</h2>
          <KeyValueCard rows={[
            ...(sumTax(w.itc.prevFyInBooks) > 0.005 ? [{ label: 'Last year’s ITC left out of the books', value: inr(sumTax(w.itc.prevFyInBooks)), numeric: true }] : []),
            ...(Math.abs(sumTax(w.itc.carpetInBooks)) > 0.005 ? [{ label: `Less: ${booksReversalLabel(w.ctx)}`, value: inr(sumTax(w.itc.carpetInBooks)), numeric: true }] : []),
            ...(Math.abs(sumTax(w.itc.buInBooks)) > 0.005 ? [{ label: 'Less: this year’s ITC reversed on BU', value: inr(sumTax(w.itc.buInBooks)), numeric: true }] : []),
            ...(Math.abs(sumTax(w.itc.r42InBooks)) > 0.005 ? [{ label: 'Less: Rule 42 / 43 reversal in Table 7', value: inr(sumTax(w.itc.r42InBooks)), numeric: true }] : []),
            { label: 'In the books, not claimed this year', value: inr(sumTax(a.unclaimed)), numeric: true },
            { label: 'Claimed next year (Table 13)', value: inr(sumTax(a.t13)), numeric: true },
            ...(a.fromDuties ? [{ label: 'Answered on', value: 'Duties & Taxes › Input, for the year' }] : []),
            { label: 'Answer', value: <ToneBadge tone={a.answer ? 'ok' : 'bad'}>{a.answer === 'yes' ? 'Yes' : a.answer === 'no' ? 'No, reason given' : 'Needed'}</ToneBadge> },
          ]} />
          {a.problem ? <p className="text-xs text-destructive">{a.problem}</p> : null}
          <div role="radiogroup" aria-label="Is all of it claimed next year" className="grid grid-cols-2 gap-2">
            {(['yes', 'no'] as const).map((p) => (
              <button key={p} type="button" role="radio" aria-checked={pick === p} disabled={!canEditReasons || (readOnly && p === 'yes') || !!a.insideA} onClick={() => choose(p)}
                className={`min-h-[48px] rounded-xl border px-3 text-[15px] font-medium ${pick === p ? 'border-primary bg-primary/10' : 'border-border bg-card'}`}>{p === 'yes' ? 'Yes' : 'No, it differs'}</button>
            ))}
          </div>
          {pick && canEditReasons && !(readOnly && pick === 'yes') ? (
            <>
              <NoteField label={pick === 'no' ? 'Why Table 13 differs' : 'Remark'} value={draft} onChange={setDraft} rows={3} />
              {pick === 'no' && t13Line ? <TallyNote d={t13Line} remark={draft} /> : null}
              {why ? <p className="text-xs text-muted-foreground">{why}</p> : null}
              <button type="button" disabled={!!why || (pick === a.answer && draft.trim() === a.remark.trim())} onClick={() => a.save(pick === 'yes', draft.trim())}
                className="h-12 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">Save answer</button>
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
};

// ── ITC: how much of Table 13 is import of goods (as the desktop's card, docs §76) ──
const T13ImportPhone: React.FC = () => {
  const { m, asked, problem, readOnly, saveAll, saveNone, save } = useT13Import();
  const [part, setPart] = useState('');
  useEffect(() => { setPart(m.h1.i ? String(m.h1.i) : ''); }, [m.h1.i]);
  if (!asked) return null;
  const amount = typedAmount(part);
  const given = Math.abs(m.h1.i) > 0.004 || Math.abs(m.h1.x) > 0.004;
  return (
    <section className="flex flex-col gap-2.5 rounded-2xl border border-border/60 bg-card px-4 py-3.5">
      <h2 className="text-[15px] font-semibold">Table 13: how much of it is import of goods?</h2>
      <p className="text-[13px] text-muted-foreground">Import IGST claimed next year goes to 8G and 8H1, never to 8C.</p>
      <KeyValueCard rows={[
        { label: 'IGST and cess in Table 13', value: inr(m.t13.i + m.t13.x), numeric: true },
        { label: 'Import of goods (8H1)', value: inr(m.h1.i + m.h1.x), numeric: true },
        { label: 'The rest, for 8C', value: inr(m.rest.i + m.rest.x), numeric: true },
        { label: 'Answer', value: <ToneBadge tone={problem ? 'bad' : 'ok'}>{problem ? (m.kept ? 'To look at' : 'Needed') : given ? 'Import part given' : m.none ? 'None of it is import' : 'No sign of imports'}</ToneBadge> },
      ]} />
      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
      {!readOnly ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={saveAll} className="min-h-[48px] rounded-xl border border-border bg-card px-3 text-[15px] font-medium">All is import</button>
            <button type="button" onClick={saveNone} className="min-h-[48px] rounded-xl border border-border bg-card px-3 text-[15px] font-medium">None is import</button>
          </div>
          <label className="text-[13px] text-muted-foreground">Or a part: import IGST
            <input inputMode="decimal" value={part} onChange={(e) => setPart(e.target.value)} className="mt-1 h-12 w-full rounded-xl border border-border bg-card px-3 text-right text-base tabular-nums text-foreground" />
          </label>
          <button type="button" disabled={amount === null || amount === m.h1.i} onClick={() => { if (amount !== null) save({ i: amount, x: m.h1.x }); }}
            className="h-12 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">Save part</button>
        </>
      ) : null}
    </section>
  );
};

// ── Duties & Taxes: the carpet area split (builder on Partial ITC only) ──
const CarpetSplitPhone: React.FC = () => {
  const { workings: w } = useWorkspace();
  const c = w.carpet;
  if (!c || !w.ctx.builderCarpet) return null;
  const splits = carpetSplits(c.periods, w.carpetRatios);
  const sqm = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <>
      {splits.map((s) => (
        <ListGroup key={s.label} label={`Carpet area, sq m${splits.length > 1 ? ` · ${s.label}` : ''}`}>
          {carpetSplitRows([s]).map((r) => {
            const cell = r.cells[0];
            return <ListRow key={r.key} title={r.label} sub={cell && r.kind !== 'total' ? `${carpetPct(cell.share)} of the total` : undefined} trailing={cell ? sqm(cell.area) : undefined} />;
          })}
          <ListRow title="Reversal share (E ÷ F)" sub={`From: ${CARPET_SOURCE_LABEL[s.ratio.source]}`} trailing={carpetPct(s.ratio.ratio)} />
        </ListGroup>
      ))}
      {w.dti.carpetOn ? (
        <KeyValueCard rows={[
          { label: 'Books ITC (with last year effect)', value: inr(sumTax(w.dti.totals.net)) },
          { label: 'Less: residential-area reversal', value: inr(sumTax(w.dti.totals.carpet)) },
          { label: 'ITC after reversal', value: inr(sumTax(w.dti.totals.after)) },
          { label: 'As per GSTR-3B', value: inr(sumTax(w.dti.totals.asPer3B) - sumTax(w.dti.totals.bu)) },
          ...(sumTax(w.dti.totals.bu) > 0.005 ? [{ label: 'Add: reversed on BU', value: inr(sumTax(w.dti.totals.bu)) }] : []),
          { label: 'Difference', value: inr(sumTax(w.dti.totals.diff)) },
        ]} />
      ) : null}
      {w.bu?.rows.length || w.buHints.length ? (
        <ListGroup label="ITC reversed on BU">
          {(w.bu?.rows ?? []).map((r) => (
            <ListRow key={r.id} title={`${r.row.project || 'BU reversal'}${r.row.month ? ` · ${MONTH_LABEL[r.row.month]} GSTR-3B` : ''}`}
              sub={r.problem ?? [r.row.scope && BU_SCOPE_LABEL[r.row.scope], r.row.buDate, r.row.shownIn && BU_SHOWN_LABEL[r.row.shownIn], `earlier years ${inr(sumTax(r.earlier))}, this year ${inr(sumTax(r.thisYear))}`, r.todo.length > 0 && 'earlier years taken, not chosen'].filter(Boolean).join(' · ')}
              trailing={inr(sumTax(r.tax))} />
          ))}
          {w.buHints.map((h) => <ListRow key={h.month} title={`${MONTH_LABEL[h.month]} GSTR-3B`} sub="Looks like a BU reversal: step 14 Help enters it in one press" trailing={inr(sumTax(h.tax))} />)}
        </ListGroup>
      ) : null}
      <KeyValueCard rows={[
        { label: 'Reversal due on the 3B as filed', value: inr(sumTax(c.due42) + sumTax(c.due43)) },
        { label: 'Reversed in 3B 4(B)(1)', value: inr(sumTax(c.reversed42) + sumTax(c.reversed43)) },
        { label: 'Short, to Payables', value: inr(sumTax(c.payable42) + sumTax(c.payable43)) },
      ]} />
    </>
  );
};

// ── One step: what it holds and its differences ──────────────────────────
const StepView: React.FC<{ step: StepKey; onGo: (v: View, extra?: Record<string, string>) => void }> = ({ step, onGo }) => {
  const { docs, workings: w, period, isStaff } = useWorkspace();
  const meta = STEP_META.find((m) => m.key === step) ?? STEP_META[0];
  const st = stepStatuses(docs, w, period)[step];
  const zero = zeroRateRows(docs.sales);
  const misnamed = misnamedNonGst(docs.sales);
  const rowSays = rowMessages(w.itc.rows).filter((m) => m.step === step);
  const lines = w.diffs.filter((d) => d.step === step && (d.requiresReason || d.shared?.closes || d.open || d.mustTie || isYearTotalLine(d.key) || ((d.optional || !!d.explained?.mayWrite) && !isSolved(d, w.tolerance))));
  const [pick, setPick] = useState<DiffLine | null>(null);
  return (
    <PhonePage title={`${meta.n}. ${meta.label}`} back>
      {st ? <KeyValueCard rows={[{ label: 'Status', value: <ToneBadge tone={BADGE_TONE[st.tone]}>{st.label}</ToneBadge> }, { label: 'Holds', value: st.detail }]} /> : null}
      {step === 'itc' ? <><ItcPlainPhone /><AnnualReversalPhone /><ItcAnswerPhone /><T13ImportPhone /></> : null}
      {step === 'rcm' && w.rcm.partASource !== 'none' ? (
        <KeyValueCard rows={[
          { label: 'RCM tax, books', value: inr(sumTax(w.rcm.partB)) },
          { label: 'RCM tax paid, 3.1(d)', value: inr(sumTax(w.rcm.partA)) },
          { label: w.rcm.itcBasis === 'portal' ? 'ITC taken this FY, as per portal' : 'ITC taken this FY', value: inr(sumTax(w.rcm.eligible)) },
          ...(sumTax(w.rcm.unpaidItc) > 0.004 ? [{ label: 'Unpaid: ITC next FY, if paid in its GSTR-3B', value: inr(sumTax(w.rcm.unpaidItc)) }] : []),
        ]} />
      ) : null}
      {step === 'sales' && misnamed.length ? (
        <>
          <ListGroup label={`Export or SEZ under Non-GST · ${misnamed.length}`}>
            {misnamed.map((r) => <ListRow key={r.id} title={r.ledger} sub="Belongs in Table 5A or 5B" trailing={inr(r.amount)} />)}
          </ListGroup>
          <p className="px-1 text-[13px] text-muted-foreground">{MISNAMED_WHY}</p>
        </>
      ) : null}
      {rowSays.length ? (
        <ListGroup label={`Rows of GSTR-9 · ${rowSays.length}`}>
          {rowSays.map((m) => <ListRow key={m.id} title={m.short} sub={m.text} />)}
        </ListGroup>
      ) : null}
      {step === 'sales' && zero.length ? (
        <>
          <ListGroup label={`Sales at 0% in Part A · ${zero.length}`}>
            {zero.map((r) => <ListRow key={r.id} title={r.ledger || 'A ledger with no name'} sub="No tax: belongs in Part B" trailing={inr(r.taxable)} />)}
          </ListGroup>
          <div role="note" className="rounded-xl bg-warning/20 px-3.5 py-3 text-[13px]">{ZERO_RATE_WHY} Move it to Part B on the desktop, or from step 14 Help.</div>
        </>
      ) : null}
      {step === 'duties' ? <CarpetSplitPhone /> : null}
      {step === 'portal' ? <DeskOnlyNote kind="pull" fact="Seeing what was pulled is fine; a Pull starts only on the desktop." /> : null}
      {step === 'portal' && isStaff ? <><AnnualBooksPhone /><AnnualPapersPhone /><AnnualDraftPhone /></> : null}
      <ListGroup label={`Differences · ${lines.length}`}>
        {lines.length ? lines.map((d) => <DiffRow key={d.key} d={d} onOpen={() => setPick(d)} />)
          : <ListRow title="Nothing needs a reason here" sub="Every line ties or is within tolerance" />}
      </ListGroup>
      <p className="px-1 text-xs text-muted-foreground">
        This step&apos;s ledgers and month grids are edited on the desktop. A reason for a difference can be written here.
      </p>
      <button type="button" className="text-left text-sm font-medium text-primary" onClick={() => onGo('home')}>Back to the working</button>
      <RemarkSheet line={pick} onClose={() => setPick(null)} />
    </PhonePage>
  );
};

// ── Differences ──────────────────────────────────────────────────────────
const DiffRow: React.FC<{ d: DiffLine; onOpen: () => void }> = ({ d, onOpen }) => {
  const { workings: w } = useWorkspace();
  const st = diffStatus(d, w.tolerance);
  const text = d.justification?.text?.trim() || sharedText(d.shared);
  const tally = tallyLine(d, w.tolerance);
  return (
    <ListRow onClick={onOpen} title={d.label}
      sub={text ? `“${text}”` : d.explained && !d.requiresReason ? explainedWords(d) : `${d.aLabel} − ${d.bLabel}`}
      trailing={<span className="flex flex-col items-end gap-1"><span className="font-semibold">{inr(gapOf(d))}</span><ToneBadge tone={DIFF_TONE[st.kind]}>{st.label}</ToneBadge>{tally && tallyNeedsLook(tally) ? <ToneBadge tone="warn">{tally.short}</ToneBadge> : null}</span>} />
  );
};

/** The remark's own figures against the difference as it is now (remarkTally.ts), as the desktop says it. A warning only. */
const TallyNote: React.FC<{ d: DiffLine; remark: string }> = ({ d, remark }) => {
  const { workings: w } = useWorkspace();
  const t = tallyLine(d, w.tolerance, remark);
  if (!t) return null;
  return (
    <div role="status" className={`rounded-xl px-3.5 py-3 text-[13px] ${tallyNeedsLook(t) ? 'bg-warning/20' : t.status === 'tallies' ? 'bg-success/15' : 'bg-muted'}`}>
      {t.text}{t.hint ? ` ${t.hint}` : ''}
    </div>
  );
};

type DiffFilter = 'open' | 'reason' | 'remark' | 'all';

const DiffsView: React.FC = () => {
  const { workings: w } = useWorkspace();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<DiffFilter>('open');
  const initial = params.get('dk');
  const [pick, setPick] = useState<DiffLine | null>(() => (initial ? w.diffs.find((d) => d.key === initial) ?? null : null));
  // As the desktop's list: open, or closed but its payment not set off in Payables (both hold Verify).
  const open = w.diffs.filter((d) => d.open || d.untied);
  const reasoned = w.diffs.filter((d) => (d.requiresReason || d.shared?.closes) && !d.shared?.waits && !d.open && !d.untied);
  const toCheck = w.diffs.filter((d) => tallyNeedsLook(tallyLine(d, w.tolerance)));
  const all = w.diffs.filter((d) => d.requiresReason || d.shared?.closes || d.shared?.waits || d.open || d.mustTie);
  const shown = filter === 'open' ? open : filter === 'reason' ? reasoned : filter === 'remark' ? toCheck : all;
  const byStep = STEP_META.map((m) => ({ m, lines: shown.filter((d) => d.step === m.key) })).filter((g) => g.lines.length);
  const blockers = signoffBlockers(w);
  return (
    <PhonePage title="Differences" back>
      <ChipRow label="Show" value={filter} onChange={(k) => setFilter(k as DiffFilter)}
        chips={[{ key: 'open', label: 'Open', count: open.length }, { key: 'reason', label: 'With a reason', count: reasoned.length }, ...(toCheck.length || filter === 'remark' ? [{ key: 'remark' as const, label: 'Remark to check', count: toCheck.length }] : []), { key: 'all', label: 'All', count: all.length }]} />
      <p className="px-1 text-xs text-muted-foreground">A books-vs-portal line closes by a tie or a disposition, never by a remark alone.{blockers.length ? ` ${blockers.length} line${blockers.length === 1 ? '' : 's'} hold Verify and Lock.` : ''}</p>
      {byStep.length ? byStep.map(({ m, lines }) => (
        <ListGroup key={m.key} label={`${m.n}. ${m.label}`}>
          {lines.map((d) => <DiffRow key={d.key} d={d} onOpen={() => setPick(d)} />)}
        </ListGroup>
      )) : <EmptyState title={filter === 'open' ? 'No open difference' : 'Nothing to show'} body="Every line ties, is within tolerance or has its reason." />}
      <RemarkSheet line={pick} onClose={() => setPick(null)} />
    </PhonePage>
  );
};

/**
 * A difference's reason (and, for a books-vs-portal line, its dispositions),
 * saved through the working's own justify (the versioned save the desktop
 * uses), then read for its GSTR-9 effect as the desktop does. A difference is
 * split across reasons here too (29 Dec 2026, docs §41); a 9C line linked to its
 * form table and a must-tie line are done on the desktop.
 */
const RemarkSheet: React.FC<{ line: DiffLine | null; onClose: () => void }> = ({ line, onClose }) => {
  const { justify, readOnly: held, canEditReasons, workings: w } = useWorkspace();
  // Open after the sign-off to the duty Edit reasons after sign-off (afterSignoff.ts).
  const readOnly = !canEditReasons;
  const { suggest } = useRemarkEffects();
  const d = line ? w.diffs.find((x) => x.key === line.key) ?? line : null;
  const [draft, setDraft] = useState('');
  const [disp, setDisp] = useState<BvpDisposition | null>(null);
  const [split, setSplit] = useState<BvpSplitPart[] | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const [ownWords, setOwnWords] = useState(false);
  if (d && seen !== d.key) {
    setSeen(d.key);
    setOwnWords(false);
    setDraft(d.justification?.text ?? (d.shared && !d.shared.closes && !d.shared.partial && !d.shared.waits ? sharedText(d.shared) : ''));
    setDisp(dispositionOf(d.justification) ?? null);
    setSplit(splitOpened(d));
  }
  if (!d) return <PhoneSheet open={false} onOpenChange={() => onClose()} title="">{null}</PhoneSheet>;
  const st = diffStatus(d, w.tolerance);
  const linked = !!GSTR9C_LINKED_REASONS[d.key];
  const desk = d.mustTie ? `It must tie: ${d.mustTie}`
    : d.key === 'pay.balance' ? 'Record the DRC-03 or GSTR-3B effect on Payables, on the desktop.'
      : linked ? 'This reason is also a GSTR-9C form table text; change it on the desktop.'
        : null;
  const options = d.bvp ? bvpDispositionsFor(d.key) : [];
  /** The remark of the same money elsewhere answers here (sharedRemarks.ts). */
  const sharedHere = !!(d.shared?.closes || d.shared?.waits) && !d.justification?.text?.trim() && !ownWords;
  const canWrite = !readOnly && !desk && !sharedHere;
  const saveWhy = (draft.trim() ? blanksWhy(draft) : null) ?? pickProblem(d, disp, split, w.tolerance) ?? (!draft.trim() ? 'Write the reason.' : null);
  const served = d.bvp?.askedOn === 'dti.year' && !d.requiresReason;
  const elsewhere = !!d.bvp?.covered && !d.requiresReason && !d.bvp.box && (isYearTotalLine(d.key) || served);
  const save = () => {
    if (d.bvp && split) justify(d.key, draft, d.diff, null, split);
    else justify(d.key, draft, d.diff, d.bvp ? disp : undefined, d.bvp ? null : undefined);
    if (draft.trim() && draft.trim() !== (d.justification?.text ?? '').trim()) suggest(d, draft);
    onClose();
  };
  const figure = (v: ValTax) => (d.hasTax ? inr(sumTax(v)) : inr(v.t));
  return (
    <PhoneSheet open={!!line} onOpenChange={(o) => { if (!o) { onClose(); setSeen(null); } }} title={d.label}
      description={<ToneBadge tone={DIFF_TONE[st.kind]}>{st.label}</ToneBadge>}
      footer={canWrite ? (
        <>
          {d.justification?.text ? (
            <button type="button" disabled={d.justification?.effect?.status === 'applied'} onClick={() => { justify(d.key, '', d.diff); onClose(); }}
              className="h-12 flex-1 rounded-xl border border-destructive/50 bg-card text-base font-semibold text-destructive disabled:opacity-50">Clear</button>
          ) : null}
          <button type="button" onClick={save} disabled={!!saveWhy}
            className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">Save reason</button>
        </>
      ) : undefined}>
      <KeyValueCard rows={[
        { label: d.aLabel, value: figure(d.a), numeric: true },
        { label: d.bLabel, value: figure(d.b), numeric: true },
        { label: 'Difference', value: <span className="font-semibold">{inr(gapOf(d))}</span>, numeric: true },
      ]} />
      {itcDiffWords(d, d.diff) ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{itcDiffWords(d, d.diff)}{d.key === 'dti.year' && lastYearItcNote(w.dti) ? <div className="mt-1">{lastYearItcNote(w.dti)}</div> : null}</div> : null}
      {d.explained ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{explainedWords(d)}{d.requiresReason ? ` Still to explain: ${inr(sumTax(d.explained.residual))}.` : ''}</div> : null}
      {d.optional && !d.open ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">A reason on a month is optional. The year&apos;s total asks for the reason, less what the months explain.</div> : null}
      {elsewhere ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{served ? `Explained on Duties & Taxes › Input for the year, which serves here too${d.shared ? '.' : `: “${d.bvp?.said ?? ''}”`}` : d.bvp?.askedOn ? 'The same ITC has its reason on 7J vs books (ITC reco), which serves here too.' : 'The months\' own reasons explain the whole of it.'}</div>
        : isYearTotalLine(d.key) && (d.requiresReason || d.bvp?.box) ? <KeyValueCard title="Left to explain, per head" rows={(['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(boxOf(d)[h]) > 0.004).map((h) => ({ label: { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' }[h], value: isItcLine(d.key) ? `${inr(Math.abs(boxOf(d)[h]))} ${itcAbove(d.key, boxOf(d)[h]) > 0 ? 'higher' : 'lower'} in 3B` : inr(boxOf(d)[h]), numeric: true }))} /> : null}
      {d.bvp?.box ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{BOX_NOTE}</div>
        : null}
      {yearHeadNotes(d, w.tolerance).length ? <div role="note" className="flex flex-col gap-1 rounded-xl bg-muted px-3.5 py-3 text-[13px]">{yearHeadNotes(d, w.tolerance).map((n) => <div key={n}>{n}</div>)}</div> : null}
      {d.bvp?.notServed ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">The reason on Duties &amp; Taxes explains this ITC but does not serve here yet: {d.bvp.notServed}</div> : null}
      {d.shared && (!d.justification?.text?.trim() || d.shared.closes) ? <SharedRemarkCard line={d} phone /> : null}
      {sharedHere && !readOnly && !desk && !elsewhere ? <button type="button" className="min-h-[44px] text-left text-[13px] font-semibold text-primary" onClick={() => setOwnWords(true)}>Write a different remark here</button> : null}
      {desk && !(linked && sharedHere) ? <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">{desk}</div> : null}
      {!d.open && d.untied && d.key !== 'pay.balance' ? <div role="note" className="rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]">{untiedReason(d)} Set-offs are recorded on Payables, on the desktop.</div> : null}
      {d.bvp && !desk && !elsewhere && !sharedHere ? (
        <div role={split ? 'group' : 'radiogroup'} aria-label="What happened to the difference" className="flex flex-col gap-1.5">
          <div className="flex min-h-[44px] items-center justify-between gap-2">
            <span className="text-[13px] font-medium">What happened to the difference</span>
            {canWrite && (d.requiresReason || d.optional || d.bvp.box || d.shared?.closes) ? (
              <button type="button" className="min-h-[44px] text-[13px] font-semibold text-primary"
                onClick={() => {
                  if (split) { setDisp(split[0]?.disposition ?? null); setSplit(null); return; }
                  setSplit(disp ? [{ disposition: disp, amount: splitStart(d, disp, [], w.tolerance) }] : []);
                }}>{split ? 'One reason only' : 'Split across reasons'}</button>
            ) : null}
          </div>
          {options.map((o) => {
            const on = split ? split.some((p) => p.disposition === o.key) : disp === o.key;
            const tap = () => {
              if (!split) { setDisp(o.key); return; }
              setSplit(on ? split.filter((p) => p.disposition !== o.key) : [...split, { disposition: o.key, amount: splitStart(d, o.key, split, w.tolerance) }]);
            };
            return (
              <button key={o.key} type="button" role={split ? 'checkbox' : 'radio'} aria-checked={on} disabled={!canWrite} onClick={tap}
                className={`flex min-h-[48px] flex-col justify-center rounded-xl border px-3 py-2 text-left ${on ? 'border-primary bg-primary/10' : 'border-border bg-card'}`}>
                <span className="text-[15px] font-medium">{o.label}</span>
                {split ? null : <span className="text-xs text-muted-foreground">{o.hint}</span>}
              </button>
            );
          })}
          {split ? <SplitEditor line={d} split={split} onChange={setSplit} readOnly={!canWrite} tolerance={w.tolerance} phone /> : null}
          <TableLinks line={d} disp={disp} split={split} no9c={!!w.ctx.no9c} phone />
          {canWrite && !split ? <OtherSideHint line={d} disp={disp} phone /> : null}
          {canWrite ? <AnswersTooNote line={d} phone /> : null}
          {d.bvp.problem && d.requiresReason && (!!d.justification?.text || (!disp && !split)) ? <p className="text-xs text-destructive">{d.bvp.problem}</p> : null}
        </div>
      ) : null}
      {canWrite ? (
        <>
          <div {...(isGstr9cLine(d.key) ? PERSON_ONLY : {})}><NoteField label="Reason, as it should read for the officer" value={draft} onChange={setDraft} rows={4} /></div>
          <SameAmountOffers line={d} draft={draft} phone onUse={(o) => {
            setDraft(o.text);
            if (d.bvp && !split && !disp && o.disposition && options.some((x) => x.key === o.disposition)) setDisp(o.disposition);
          }} />
          {lapseNote(d, disp, split, draft) ? <p className="text-xs text-muted-foreground">{lapseNote(d, disp, split, draft)}</p> : null}
          {prevYearNote(d, disp, split, draft) ? <p className="text-xs text-muted-foreground">{prevYearNote(d, disp, split, draft)}</p> : null}
          {saveWhy ? <p role="status" className="text-xs text-muted-foreground">{saveWhy}</p> : null}
        </>
      ) : d.justification?.text ? (
        <KeyValueCard title="Reason" rows={[{ label: d.justification.by ? displayName(d.justification.by) : 'Reason', value: d.justification.text }]} />
      ) : null}
      <TallyNote d={d} remark={canWrite ? draft : d.justification?.text ?? ''} />
      <RemarkRulesNote lineKey={d.key} remark={d.justification?.text ?? ''} phone />
      <RemarkGuideNote lineKey={d.key} phone />
      {d.justification?.effect ? (
        <p className="text-xs text-muted-foreground">Effect read from the reason: {d.justification.effect.status}. Apply or undo it on the desktop.{heldByEffect(d.justification) && isSolved(d, w.tolerance) ? ` This difference is solved, but ${heldByEffect(d.justification)} still holds the effect: once it is undone the reason goes by itself.` : ''}</p>
      ) : null}
      {held && canEditReasons ? <p className="text-xs text-muted-foreground">The working is signed off: you may still change the reason. It is recorded and shown as changed since; the figures stay as signed.</p> : null}
      {readOnly ? <p className="text-xs text-muted-foreground">Read only: the working is locked, verified, under review or with someone else.</p> : null}
    </PhoneSheet>
  );
};

// ── GSTR-9 and 9C tables (read only) ─────────────────────────────────────
const T4_LETTER: Record<string, string> = Object.fromEntries(T4_ROWS.map((r) => [r.table.slice(1), r.label]));

const TablesView: React.FC = () => {
  const { workings: w, client, financialYear, filedG9 } = useWorkspace();
  const [params] = useSearchParams();
  const [picked, setTab] = useState<'gstr9' | 'gstr9c'>(params.get('pt') === 'gstr9c' ? 'gstr9c' : 'gstr9');
  // GSTR-9C not enabled: its tables do not open, whatever the link (§38).
  const tab = w.ctx.no9c ? 'gstr9' : picked;
  const t4 = (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'G1', 'H', 'I', 'J', 'K', 'L', 'M', 'N'] as const).map((k) => ({ k, v: w.g9.t4[k] }));
  const t7 = (['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const).map((k) => ({ k, v: w.g9.t7[k] }));
  const hsn = w.g9.t17;
  const hsnTotal = hsn.reduce((s, r) => s + (Number(r.taxable) || 0), 0);
  const target = hsnExpectedTaxable(w);
  const hsnTax = hsnTaxNote(w);
  const c5 = w.gstr9c.t5;
  const c12 = w.gstr9c.t12;
  const n = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  return (
    <PhonePage title={tab === 'gstr9' ? 'GSTR-9' : 'GSTR-9C'} back>
      <ChipRow label="Return" value={tab} onChange={(k) => setTab(k as 'gstr9' | 'gstr9c')} chips={[{ key: 'gstr9', label: 'GSTR-9' }, ...(!w.ctx.no9c ? [{ key: 'gstr9c' as const, label: 'GSTR-9C' }] : [])]} />
      {tab === 'gstr9' ? (
        <>
          <TableCard title="Table 4 · outward, tax payable" rowKey={(r) => r.k} rows={t4}
            columns={[
              { key: 'row', header: 'Row', cell: (r) => `4${r.k}` },
              { key: 't', header: 'Taxable', numeric: true, cell: (r) => n(r.v.t) },
              { key: 'i', header: 'IGST', numeric: true, cell: (r) => n(r.v.i) },
              { key: 'c', header: 'CGST', numeric: true, cell: (r) => n(r.v.c) },
              { key: 's', header: 'SGST', numeric: true, cell: (r) => n(r.v.s) },
            ]}
            footer={`4A: ${T4_LETTER.A ?? ''}. Scroll sideways for the tax heads.`} />
          <KeyValueCard title="Table 5 · turnover" rows={[
            { label: '5F Non-GST supply', value: inr(w.g9.t5.F.t), numeric: true },
            { label: '5N Turnover', value: inr(w.g9.t5.N.t), numeric: true },
          ]} />
          <TableCard title="Table 7 · ITC reversed" rowKey={(r) => r.k} rows={t7}
            columns={[
              { key: 'row', header: 'Row', cell: (r) => `7${r.k}` },
              { key: 'i', header: 'IGST', numeric: true, cell: (r) => n(r.v.i) },
              { key: 'c', header: 'CGST', numeric: true, cell: (r) => n(r.v.c) },
              { key: 's', header: 'SGST', numeric: true, cell: (r) => n(r.v.s) },
            ]}
            footer={`7I total ${inr(sumTax(w.g9.t7I))} · 7J net ITC ${inr(sumTax(w.g9.t7J))}`} />
          <TableCard title={`Table 17 · HSN, outward · ${hsn.length} rows`} rowKey={(r) => r.id} rows={hsn}
            columns={[
              { key: 'hsn', header: 'HSN', cell: (r) => r.hsn || 'No code' },
              { key: 'rate', header: 'Rate', numeric: true, cell: (r) => (r.rate === null ? '' : `${r.rate}%`) },
              { key: 't', header: 'Taxable', numeric: true, cell: (r) => n(Number(r.taxable) || 0) },
            ]}
            footer={`HSN total ${inr(hsnTotal)} against outward supplies ${inr(target)}${Math.abs(hsnTotal - target) >= 1 ? `: gap ${inr(target - hsnTotal)}` : ': ties'}. Mark prepared, Verify and Lock wait for this tie.`} />
          {hsnTax && <p className="px-1 text-xs font-medium">{hsnTax}</p>}
          <p className="px-1 text-xs text-muted-foreground">Tables are filled from the steps; the few typed cells and many HSN rows are edited on the desktop.</p>
        </>
      ) : (
        <>
          <KeyValueCard title="Table 5 · turnover" rows={[
            { label: '5P Turnover, books', value: inr(c5.P), numeric: true },
            { label: '5Q As per GSTR-9', value: inr(c5.Q), numeric: true },
            { label: '5R Unreconciled', value: <span className="font-semibold">{inr(c5.R)}</span>, numeric: true },
          ]} note={filedG9 ? 'Ties are read from the filed GSTR-9 pulled from the portal.' : 'Provisional: the filed GSTR-9 is not pulled yet; 5Q shows this working’s GSTR-9.'} />
          <KeyValueCard title="Table 12 · net ITC" rows={[
            { label: '12A Books', value: inr(sumTax(c12.A)), numeric: true },
            { label: '12B Earlier years, claimed now', value: inr(sumTax(c12.B)), numeric: true },
            { label: '12C To be claimed later', value: inr(sumTax(c12.C)), numeric: true },
            { label: '12E Claimed in GSTR-9 (7J)', value: inr(sumTax(c12.E)), numeric: true },
            { label: '12F Unreconciled', value: <span className="font-semibold">{inr(sumTax(c12.F))}</span>, numeric: true },
          ]} note={w.gstr9c.itc12.on ? `12B is GSTR-9 Table 6A1 and 12C is Table 13 less Table 12.${w.gstr9c.itc12.net12C ? ` 12C here: ${w.gstr9c.itc12.net12C}.` : ''}${w.gstr9c.itc12.autoReason ? ` ${w.gstr9c.itc12.autoReason}` : ''}${w.gstr9c.t14.autoReason ? ` Table 15: ${w.gstr9c.t14.autoReason}` : ''}` : undefined} />
          <DeskOnlyNote kind="push" fact="The GSTR-9C JSON for the portal is made on the desktop, from the GSTR-9C step’s Portal JSON tab." />
          <DeskOnlyNote kind="pull" fact={filedG9 ? 'Filed GSTR-9 pulled.' : 'Filed GSTR-9 not pulled yet.'} />
        </>
      )}
    </PhonePage>
  );
};

// ── Payables & set-off ───────────────────────────────────────────────────
/** Under an interest line: what it rests on, what was decided on it, and the two actions by duty. */
const InterestPhoneLine: React.FC<{ l: PayableSideWorking['components'][number] }> = ({ l }) => (
  <span className="block space-y-1 whitespace-normal">
    {l.notes?.map((n) => <span key={n} className="block">{n}</span>)}
    {l.override && <OverrideSaid over={l.override} computed={l.computed ?? l.value} />}
    <InterestOverrideControls line={l.key} label={l.label} computed={l.computed ?? l.value} over={l.override} />
  </span>
);
const PayablesView: React.FC = () => {
  const { workings: w, setOffs } = useWorkspace();
  const p = w.payables;
  const payable = sumTax(p.totals.payable);
  const set = sumTax(p.totals.setOff);
  const balance = sumTax(p.totals.balance);
  const lines = (['output', 'input'] as const).flatMap((side) => p[side].components.filter((c) => Math.abs(sumTax(c.value)) >= 0.5 || c.override).map((c) => ({ side, ...c })));
  const live = setOffs.filter((x) => !x.deletedAt);
  return (
    <PhonePage title="Payables" back>
      <KpiTile label={balance > 0.5 ? 'Client still has to pay · holds Review & lock' : 'Still payable'} value={<span className={balance > 0.5 ? 'text-destructive' : undefined}>{inr(balance)}</span>}
        sub={`${inr(set)} of ${inr(payable)} set off`} />
      <ListGroup label={`What makes it up · ${lines.length}`}>
        {lines.length ? lines.map((l) => (
          <ListRow key={`${l.side}.${l.key}`} title={`${l.side === 'output' ? 'Output' : 'Input'} · ${l.label}`} sub={isInterestLine(l.key) ? <InterestPhoneLine l={l} /> : undefined} trailing={<span className="font-semibold">{inr(sumTax(l.value))}</span>} />
        )) : <ListRow title="Nothing payable" sub="Output and input both net to nil or excess" />}
      </ListGroup>
      <ListGroup label={`Set off · ${live.length}`}>
        {live.length ? live.map((x) => (
          <ListRow key={x.id} title={`${x.method === 'drc03' ? 'DRC-03' : 'GSTR-3B effect'}${x.reference ? ` · ${x.reference}` : ''}`}
            sub={[x.side === 'output' ? 'Output' : 'Input', x.gstr3bPeriod, x.docDate].filter(Boolean).join(' · ')}
            trailing={<span className="font-semibold">{inr(sumTax(x.tax))}</span>} />
        )) : <ListRow title="No set-off recorded yet" />}
      </ListGroup>
      {p.notCarried.length ? (
        <div role="note" className="flex items-start gap-2 rounded-xl bg-warning/15 px-3.5 py-3 text-[13px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden />
          <span className="space-y-1.5">
            {p.notCarried.map((x, k) => (
              <span key={`${x.key}-${k}`} className="block">
                {x.label}{sumTax(x.value) >= 0.5 ? ` (${inr(sumTax(x.value))})` : ''}: not in Payables{x.why === 'pull' ? '; the pull is started on the desktop' : ''}.
                {isInterestLine(x.key) && <span className="mt-1 block"><InterestOverrideControls line={x.key} label={x.label} computed={x.value} /></span>}
              </span>
            ))}
          </span>
        </div>
      ) : null}
      <div role="note" className="rounded-xl bg-muted px-3.5 py-3 text-[13px]">
        A set-off is recorded on the desktop, against a DRC-03 pulled from the portal or a GSTR-3B effect with its copy.
      </div>
    </PhonePage>
  );
};

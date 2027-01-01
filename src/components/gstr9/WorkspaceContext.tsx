import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { assistantWrote } from '@/lib/assistant/fill';
import { twinLines } from '@/lib/gstr9/sharedRemarks';
import { computeWorkings, signoffBlockers, untiedReason, Workings } from '@/lib/gstr9/engine';
import { t12LegacyFor } from '@/lib/gstr9/t12Rule';
import { r42BaseLegacyFor } from '@/lib/gstr9/r42BaseRule';
import { mergeQuarterEnds, portalQuarterEnds, portalQuartersLegacyFor, qrmpQuarterEnds, type Gstr3bState } from '@/lib/gstr9/qrmpQuarters';
import { filedG9Ties, g9TieLegacyFor, type FiledG9Ties } from '@/lib/gstr9/filedG9Ties';
import { useApplicability } from './register/useApplicability';
import { activePeriod, type ActivePeriod } from '@/lib/gstr9/activePeriod';
import { buildGstr9cPortalJson, prepareJsonErrors } from '@/lib/gstr9/gstr9cJson';
import { selfCheckStatus } from '@/lib/gstr9/selfCheck';
import { hsnCheck } from '@/lib/gstr9/hsnCheck';
import { useHsnRequired } from '@/lib/policies';
import { AnnualReturnDocs, BvpDisposition, BvpSplitPart, DocKey, DOC_KEYS, Justification, NonTaxRow, Tax, ValTax } from '@/lib/gstr9/types';
import { bvpLegacyFor, reasonSideLegacyFor } from '@/lib/gstr9/bvpRule';
import { linkedReasonField, sameReason, type Gstr9cReasonField } from '@/lib/gstr9/linkedReasons';
import { isNilPlan, leftToCheck, noteOpenTables, planSolvedReasons } from '@/lib/gstr9/solvedReasons';
import { lateReversalLegacyFor } from '@/lib/gstr9/lateReversal';
import { frozenClash, LAST_YEAR_DUTY, PLACES, putValue, standing, type LastYearKey, type LastYearRow, type LastYearValue } from '@/lib/gstr9/lastYear';
import { changeLastYear, loadLastYearRows } from '@/lib/gstr9/lastYearLoad';
import { AMEND_INTEREST_DUTY, EXCLUDE_INTEREST_DUTY, interestAutoLegacyFor, type InterestOverride, type InterestSources } from '@/lib/gstr9/autoInterest';
import { loadInterestSources } from '@/lib/gstr9/interestLoad';
import { cgDrc03LegacyFor, payDrc03LegacyFor, payR42LegacyFor, payR43LegacyFor, r86bLegacyFor } from '@/lib/gstr9/payables';
import { woffLegacyFor } from '@/lib/gstr9/writeOffItc';
import { c9AutoLegacyFor } from '@/lib/gstr9/c9Additional';
import { isItcStop, itcStopLegacyFor } from '@/lib/gstr9/itcStop';
import { yearTotalLegacyFor } from '@/lib/gstr9/yearTotal';
import { rcmPaidLegacyFor, rcmPortalLegacyFor } from '@/lib/gstr9/rcmPaid';
import { c9Itc12LegacyFor, c9KnownLegacyFor } from '@/lib/gstr9/c9Itc12';
import { c9RemarkLegacyFor, remarkStop } from '@/lib/gstr9/remarkRules';
import { itcWordsLegacyFor } from '@/lib/gstr9/itcClaims';
import { t8ImportLegacyFor } from '@/lib/gstr9/table8Imports';
import { t8LapsedLegacyFor } from '@/lib/gstr9/table8Lapsed';
import { rowsAsLocked, type RowSources } from '@/lib/gstr9/rightRows';
import { loadRowSources } from '@/lib/gstr9/rightRowsLoad';
import { loadRule86bRefunds, loadRule86bReturns } from '@/lib/gstr9/rule86bLoad';
import type { R86bRefund, R86bReturn } from '@/lib/gstr9/rule86b';
import type { Drc03Filing, SetOff } from '@/lib/gstr9/payables';
import type { CapitalGoodsAsset } from '@/lib/gstr9/capitalGoods';
import { loadCapitalGoods, saveCapitalGoods } from '@/lib/gstr9/capitalGoodsStore';
import { loadApprovedBuilderReversals } from '@/lib/gstr9/builderReversalStore';
import { loadBuilderCarpet } from '@/lib/gstr9/builderCarpetStore';
import { noItcLegacyFor } from '@/lib/gstr9/noItcBuilder';
import { carpetBooksLegacyFor, carpetLegacyFor, type BuilderCarpetData } from '@/lib/gstr9/builderCarpet';
import { gstr9cOff } from '@/lib/gstr9/applicability';
import type { BuilderReversalWorking } from '@/lib/gstr9/builderReversal';
import {
  AnnualReturnPeriod,
  DocConflictError,
  loadDoc,
  loadDocVersions,
  loadDrc03s,
  loadFiledGstr9,
  loadGstr3bStates,
  loadPeriod,
  loadSetOffs,
  loadInterestDate,
  loadInterestOverrides,
  saveInterestOverride,
  saveInterestDate,
  type InterestDateRow,
  loadSignoffRow,
  loadWorkspace,
  ChangedSinceError,
  saveDoc,
  setPeriodStatus,
  signoffAnnualReturn,
  SignoffStaleError,
  type SignoffRow,
  SourceLockedError,
  YearLockedError,
  InReviewError,
} from '@/lib/gstr9/store';
import { editAccess, toSignoffState, type SignoffActor, type SignoffChanges, type SignoffState } from '@/lib/gstr9/signoffFlow';
import { itcRemarksForPrepare } from '@/lib/gstr9/itcCaseApi';
import { RemarksToAnswerError, remarksToAnswer, submittedRemarks } from '@/lib/gstr9/itcRemarkAnswers';
import { useSignoffActor } from './signoff/useSignoffActor';
import { getAt, keepMine, mergeDocs, same, unsavedLeaves, REMOVED, type Clash, type Place } from '@/lib/gstr9/docMerge';
import { describePlace, formatLoggedValue } from '@/lib/gstr9/audit';
import { heldEdit, typedDraft } from '@/lib/live/heldEdit';
import { noteLiveUpdate, useLiveChanges, useLiveQueries, whoChanged, type LiveEvent } from '@/lib/live/useLive';
import { STAGE_META, displayName } from '@/lib/gstr9/signoffFlow';
import { LiveEditNotices, type UnsavedChange, type UnsavedChanges } from './LiveEditNotices';
import { HSN_SIGNED_DUTY, REASONS_SIGNED_DUTY, SETOFF_REMOVE_DUTY, SIGNED_PARTS, signedChangeAllowed } from '@/lib/gstr9/afterSignoff';
import { dutyLockedChanges, lockedChanges, lockedMessage, SOURCE_EDITOR_DUTY } from '@/lib/gstr9/sourceLock';

const DOC_LABEL: Record<DocKey, string> = {
  sales: 'Sales', purchases: 'Purchases & ITC', duties_output: 'Duties & Taxes (output)', duties_input: 'Duties & Taxes (input)',
  rcm: 'RCM', portal: 'Portal data', gstr9: 'GSTR-9', annexures: 'Annexures', gstr9c: 'GSTR-9C', notice: 'Notice format',
  justifications: 'Reasons', settings: 'Settings', selfcheck: 'Self-validation',
};

/** A figure this person and another both changed (docMerge.ts), waiting for a choice. */
interface OpenClash extends Clash { id: string; key: DocKey | 'capital_goods'; who: string | null }

const placeText = (key: string, path: Place, rowLabel: string | null): string =>
  key === 'capital_goods' ? describePlace({ docKey: 'sales', path, rowLabel }) : describePlace({ docKey: key, path, rowLabel });
const valueText = (v: unknown): string => (v === REMOVED ? 'removed' : formatLoggedValue(v));
const sheetName = (key: DocKey | 'capital_goods'): string => (key === 'capital_goods' ? 'Capital goods register' : DOC_LABEL[key]);

/** What flush() hands back: whether everything saved, and the exact docs/workings that are now saved. */
export interface FlushResult {
  ok: boolean;
  docs: AnnualReturnDocs | null;
  workings: Workings | null;
  period: AnnualReturnPeriod | null;
}

export interface WorkspaceClient {
  id: string;
  name: string;
  gstin: string;
  regular_sub_type: string | null;
  builder_itc_type: string | null;
  /** For GSTR-9 / 9C applicability (register/useApplicability). */
  registration_type?: string | null;
  registration_date?: string | null;
  cancellation_date?: string | null;
  registration_cancellation_date?: string | null;
  /** clients.inactive_from: the working covers only the months before it (activePeriod.ts). */
  inactive_from?: string | null;
}

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface JustifyOpts {
  /** The words are the assistant's ready remark. */
  ready?: boolean;
  /** The lines that carry the same words now, where the text is saved as it is typed (twinLines); else they are looked up. */
  twins?: string[];
}

export interface WorkspaceValue {
  client: WorkspaceClient;
  /** The part of the FY the client was active (activePeriod.ts); `partial` for a client deactivated or cancelled in the year. */
  activeSpan: ActivePeriod;
  /** The client's active period differs from the one the working records (a locked working is not rewritten). */
  periodChange: { was: string; now: string } | null;
  financialYear: string;
  loading: boolean;
  docs: AnnualReturnDocs;
  workings: Workings;
  /**
   * Apply a change to one doc; it autosaves shortly after. `archive` keeps the
   * version being replaced in history even inside the throttle window (restores).
   */
  /**
   * Change a sheet; it autosaves. `action` labels the change in the revision
   * log (default "Edited"); `archive` keeps the replaced version as a snapshot.
   */
  /**
   * `stamp`: the Table 17 / books-vs-portal stamps on the self-validation sheet that
   * Verify and Lock write just before they land; the only write allowed while the
   * working is verified or under review (the database lets it through alone).
   */
  update: <K extends DocKey>(key: K, updater: (doc: AnnualReturnDocs[K]) => AnnualReturnDocs[K], opts?: { archive?: boolean; action?: string; stamp?: boolean }) => void;
  /** Write (or clear, with empty text) the justification for a difference line. */
  /** `disposition`: books-vs-portal lines only (bvpRule.ts); undefined keeps the one saved. */
  justify: (lineKey: string, text: string, diffAt: ValTax, disposition?: BvpDisposition | null, split?: BvpSplitPart[] | null, opts?: JustifyOpts) => void;
  saveState: SaveState;
  lastSavedAt: Date | null;
  period: AnnualReturnPeriod | null;
  locked: boolean;
  /**
   * Verified and not locked (18 Dec 2026): nothing changes until the person who
   * verified withdraws the verification (DB: ANNUAL_RETURN_FROZEN), except for a
   * holder of Edit a verified working (19 Dec 2026), for whom this is false.
   */
  frozen: boolean;
  /** Locked, verified, under review (not returned to me), or a client login: nothing is editable. */
  readOnly: boolean;
  /**
   * HSN (Tables 17 / 18) and reasons stay open after the sign-off, the lock included, to a holder of
   * their duty (30 Dec 2026, afterSignoff.ts): true when the working is open or that duty is held.
   */
  canEditHsn: boolean;
  canEditReasons: boolean;
  /** May take a set-off (DRC-03 or GSTR-3B effect) off: anyone on staff until the lock, then the duty's holder. */
  canRemoveSetOff: boolean;
  /**
   * Why a staff user cannot edit the open working now (20261219220000): it is
   * submitted / verified and under review, or returned to someone else for
   * changes. Null when they can, or when it is locked (`locked` says that).
   */
  reviewBlock: string | null;
  /**
   * Editing a prepared or verified working by duty (Edit a prepared / verified working,
   * 19 Dec 2026): the banner's words. The status stays; changes show as changed since.
   */
  signedEdit: string | null;
  /** A staff login (clients get a read-only view). Staff can record set-offs even after the lock. */
  isStaff: boolean;
  canUnlock: boolean;
  /**
   * Review & lock ('locked': saves everything first and refuses with an open
   * difference; records the reviewer, checklist, note and payables) or unlock
   * ('in_progress', with the reason as the note: back to Verified).
   */
  setStatus: (to: 'locked' | 'in_progress', opts?: { note?: string; checklist?: Record<string, boolean>; changesAck?: number; overrideReason?: string }) => Promise<void>;
  /**
   * Prepare / verify / send back, or withdraw a sign-off. Prepare and verify
   * save everything first; verify also refuses with an open difference.
   */
  signoff: (
    action: 'prepare' | 'withdraw_prepared' | 'start_review' | 'verify' | 'withdraw_verified' | 'send_back',
    opts?: { note?: string; returnTo?: 'preparer' | 'verifier'; changesAck?: number },
  ) => Promise<void>;
  /** The signed-in user as the sign-off rules see them. */
  me: SignoffActor;
  /** Allotment and sign-off of this working (stage, stamps, changes since). */
  signoffState: SignoffState;
  /** Re-read the period and the changes since sign-off. */
  refreshSignoff: () => Promise<void>;
  /** GST manager or Firm Admin — they review & lock, act for others, and remove set-offs after the lock. */
  canVerify: boolean;
  /** The user's role as sent to the database (Firm Admin | gst_manager | employee | client). */
  role: string;
  /**
   * Holds the duty Type over source figures, while the year is open: may change a
   * figure that comes from a source — typed over portal data, or a figure the
   * working fills in (sourceLock.ts). Anyone on staff can still pull or upload.
   */
  canEditSource: boolean;
  /** The payable set-off register (removed ones included) and the client's DRC-03s from the portal. */
  setOffs: SetOff[];
  drc03s: Drc03Filing[];
  /** Every source outside the sheets has been read without an error: until then a missing payment or return proves nothing. */
  inputsReady: boolean;
  reloadPayables: () => Promise<void>;
  /** Save pending register edits, then read set-offs, DRC-03s and the capital goods register again. */
  refreshLive: () => Promise<void>;
  /** When refreshLive last read them (null = only at load). */
  liveReadAt: Date | null;
  /** The client's capital goods register (every year; client-level, shared with Rule 43). */
  capitalGoods: CapitalGoodsAsset[];
  /** Replace the register as edited; the changed rows autosave. */
  updateCapitalGoods: (next: CapitalGoodsAsset[]) => void;
  capitalGoodsLoaded: boolean;
  /**
   * The filed GSTR-9 as pulled from the portal (null until it is): GSTR-9C's 5Q, 7F, 9Q, 12E and 14S
   * come from it. `filedG9Loaded` is false until the first read answers.
   */
  filedG9: FiledG9Ties | null;
  filedG9Loaded: boolean;
  /** Read the pulled filed GSTR-9 again (after a Pull); resolves to what was read. */
  reloadFiledG9: () => Promise<FiledG9Ties | null>;
  reload: () => Promise<void>;
  /**
   * Save everything pending now (before an export, a lock, leaving the page).
   * `ok` is false when something could not be saved or was replaced by
   * someone else's version; `docs`/`workings` are what is saved right now.
   */
  flush: () => Promise<FlushResult>;
  userName: string;
  /**
   * Interest u/s 50 up to this date (interest50.ts): entered for the client and FY, else null (each working's
   * default). Not a figure of the return, so it stays open on a verified or locked working.
   */
  interestDate: InterestDateRow | null;
  /** May enter it (duty set_annual_interest_date). */
  canSetInterestDate: boolean;
  /** Enter (or clear with null) the date; every interest line and Payables follow. */
  setInterestDate: (iso: string | null) => Promise<boolean>;
  /** Figures filled from last year's GSTR-9 / 9C and frozen (lastYear.ts, docs §90); null until read. */
  lastYearRows: LastYearRow[] | null;
  /** What freezes a place, if anything. */
  frozenRow: (key: LastYearKey) => LastYearRow | undefined;
  reloadLastYearRows: () => Promise<LastYearRow[] | null>;
  /** Duty edit_annual_last_year_figures, on a working this user may edit. */
  canEditLastYear: boolean;
  /** Another figure with a reason, or (null) last year's figure back. */
  setLastYearFigure: (key: LastYearKey, value: LastYearValue | null, reason: string) => Promise<boolean>;
  /** Interest lines of Payables left out or amended by a person, by line (autoInterest.ts, docs §81). */
  interestOverrides: Record<string, InterestOverride>;
  /** Duties exclude_annual_interest / amend_annual_interest. */
  canExcludeInterest: boolean;
  canAmendInterest: boolean;
  /** Leave a line out, amend its amount, or go back to the one worked out; kept outside the sheets, so open after the lock too. */
  setInterestOverride: (line: string, action: 'exclude' | 'amend' | 'remove', amount: Tax | null, reason: string, computed: Tax) => Promise<boolean>;
}

const Ctx = createContext<WorkspaceValue | null>(null);

export const useWorkspace = (): WorkspaceValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWorkspace must be used inside <WorkspaceProvider>');
  return v;
};

const SAVE_DELAY_MS = 700;
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

/** A solved difference must stay solved this long, with nobody typing, before its reason goes. */
const SOLVED_SETTLE_MS = 4000;

/** The cursor is in a field: a figure (or a reason) may be half typed. */
const isTyping = (): boolean => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
};

export const WorkspaceProvider: React.FC<{ client: WorkspaceClient; financialYear: string; children: React.ReactNode }> = ({
  client,
  financialYear,
  children,
}) => {
  const { user, can, isStaffRole, canUnlockSheets } = useAuth();
  const userName = user?.firstName || user?.email || 'staff';
  const isStaff = isStaffRole();

  const [loading, setLoading] = useState(true);
  const [docs, setDocs] = useState<AnnualReturnDocs | null>(null);
  const [period, setPeriod] = useState<AnnualReturnPeriod | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [setOffs, setSetOffs] = useState<SetOff[]>([]);
  const [drc03s, setDrc03s] = useState<Drc03Filing[]>([]);
  const [capitalGoods, setCapitalGoods] = useState<CapitalGoodsAsset[]>([]);
  const [capitalGoodsLoaded, setCapitalGoodsLoaded] = useState(false);
  const [filedG9, setFiledG9] = useState<FiledG9Ties | null>(null);
  const [filedG9Loaded, setFiledG9Loaded] = useState(false);
  const [builderReversals, setBuilderReversals] = useState<BuilderReversalWorking[]>([]);
  /** Rule 86B: the FY's pulled GSTR-3Bs and the refund applications (undefined until read). */
  const [r86bReturns, setR86bReturns] = useState<R86bReturn[] | undefined>(undefined);
  const [r86bRefunds, setR86bRefunds] = useState<R86bRefund[] | undefined>(undefined);
  /** The pulled GSTR-3Bs' Table 4(A) by row, the GSTR-2Bs' reverse charge, and whether the GSTR-9 is filed (null until read). */
  const [rowSrc, setRowSrc] = useState<RowSources | null>(null);
  const [builderCarpet, setBuilderCarpet] = useState<BuilderCarpetData | null>(null);
  const [interestDate, setInterestDateRow] = useState<InterestDateRow | null>(null);
  /** The filed GSTR-3Bs and both ledgers as pulled, and what a person decided on an interest line (null until read). */
  const [interestSrc, setInterestSrc] = useState<InterestSources | null>(null);
  const [lastYearRows, setLastYearRows] = useState<LastYearRow[] | null>(null);
  const lastYearRef = useRef<LastYearRow[]>([]);
  const [interestOverrides, setInterestOverrides] = useState<Record<string, InterestOverride>>({});
  /** What outside the sheets feeds the differences, once read without an error: until then none counts as solved. */
  const [inputsRead, setInputsRead] = useState<{ setOffs?: boolean; capitalGoods?: boolean; filedG9?: boolean; reversals?: boolean; carpet?: boolean; gstr3bStates?: boolean; interest?: boolean }>({});
  /** What the portal answered for each GSTR-3B period of the FY: a quarterly filer shows in it (qrmpQuarters.ts). */
  const [gstr3bStates, setGstr3bStates] = useState<Gstr3bState[] | null>(null);
  const markRead = useCallback((k: 'setOffs' | 'capitalGoods' | 'filedG9' | 'reversals' | 'carpet' | 'gstr3bStates' | 'interest', ok: boolean) => {
    setInputsRead((x) => (x[k] === ok ? x : { ...x, [k]: ok }));
  }, []);
  /** The user changed something in this session (a signed-off working is never touched just by opening it). */
  const edited = useRef(false);
  /** Another person's change was the last one here: their own screen removes the reasons it solved, once they stop typing. */
  const theirsLast = useRef(false);
  /** GSTR-9C reasons tables as they read while their line differed (solvedReasons.ts). */
  const openTables = useRef<Map<Gstr9cReasonField, string>>(new Map());
  const cgRef = useRef<CapitalGoodsAsset[]>([]);
  /** The register as last saved (id → JSON), to save only what changed. */
  const cgSaved = useRef<Map<string, string>>(new Map());
  const cgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cgSaving = useRef<Promise<boolean> | null>(null);
  const role: string = user?.role ?? 'employee';
  const canVerify = can('review_lock_annual');
  const me = useSignoffActor();
  const [changes, setChanges] = useState<SignoffChanges | null>(null);
  /** When a sheet was last saved, as loaded (lastSavedAt only covers this session's saves). */
  const [loadedSavedAt, setLoadedSavedAt] = useState<string | null>(null);

  const docsRef = useRef<AnnualReturnDocs | null>(null);
  /** The sheets as last loaded or saved: what another person's save is merged against. */
  const savedDocs = useRef<AnnualReturnDocs | null>(null);
  const [clashes, setClashes] = useState<OpenClash[]>([]);
  const [unsaved, setUnsaved] = useState<UnsavedChanges | null>(null);
  const versions = useRef<Record<DocKey, number>>(Object.fromEntries(DOC_KEYS.map((k) => [k, 0])) as Record<DocKey, number>);
  const dirty = useRef<Set<DocKey>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const forceHistory = useRef<Set<DocKey>>(new Set());
  /** Sheets changed only in the parts that stay open after the sign-off: saved as those parts alone (afterSignoff.ts). */
  const partOnly = useRef<Set<DocKey>>(new Set());
  /** Revision-log labels of the changes waiting to be saved, per sheet. */
  const pendingActions = useRef<Map<DocKey, Set<string>>>(new Map());
  const periodRef = useRef<AnnualReturnPeriod | null>(null);
  const scope = useRef(`${client.id}|${financialYear}`);
  const noItcBuilder = client.regular_sub_type === 'Builder' && client.builder_itc_type === 'NO_ITC';
  // GSTR-9C's own reasons tables are required only when 9C is filed (or that is not yet known).
  const { result: applicable, schemes } = useApplicability(client, financialYear);
  // Table 17 compulsory or not (Settings → Controls, gstr9_hsn_required; the database checks the same).
  const hsnRequired = useHsnRequired(client.id, financialYear);
  const no9c = gstr9cOff(applicable);
  // QRMP quarters from the scheme in force in the year (a client that left QRMP later still filed this FY
  // quarterly), so a quarterly GSTR-3B is compared with the quarter's three months of books. A quarter the portal
  // itself shows was filed quarterly counts too, whatever the client master says (25 Dec 2026).
  const rcmMonthwise = portalQuartersLegacyFor(period);
  const schemeEnds = useMemo(
    () => qrmpQuarterEnds(financialYear, client.registration_type, schemes),
    [financialYear, client.registration_type, schemes],
  );
  const quarterlyFromPortal = useMemo(
    () => (rcmMonthwise ? [] : portalQuarterEnds(financialYear, gstr3bStates, client.registration_date).filter((m) => !schemeEnds.includes(m))),
    [rcmMonthwise, financialYear, gstr3bStates, client.registration_date, schemeEnds],
  );
  const quarterlyEnds = useMemo(() => mergeQuarterEnds(schemeEnds, quarterlyFromPortal), [schemeEnds, quarterlyFromPortal]);
  const quarterly = quarterlyEnds.length > 0;
  const liveSetOffs = useMemo(() => setOffs.filter((o) => !o.deletedAt).map((o) => ({ side: o.side, method: o.method, tax: o.tax, gstr3bPeriod: o.gstr3bPeriod, gstr3bTable: o.gstr3bTable, reference: o.reference, docDate: o.docDate })), [setOffs]);
  // The part of the year the client was active (deactivated or cancelled during it: a part-year working).
  const activeSpan = useMemo(() => activePeriod({
    financialYear,
    registrationDate: client.registration_date,
    registrationCancellationDate: client.registration_cancellation_date,
    // Inactive at hand is about return filing only, never GSTR-9 / 9C (the firm, 19 Dec 2026).
  }), [financialYear, client.registration_date, client.registration_cancellation_date]);
  const activeMonths = activeSpan.months;
  // A locked (reviewed) working keeps Table 12 on the rule it was reviewed under (engine: t12Legacy).
  const t12Legacy = t12LegacyFor(period);
  const r42BaseLegacy = r42BaseLegacyFor(period);
  // GSTR-9C 5Q / 7F / 9Q / 12E / 14S come from the pulled filed GSTR-9; a working locked before keeps its typed ones.
  const g9TieLegacy = g9TieLegacyFor(period);
  const bvpLegacy = bvpLegacyFor(period);
  const payR43Legacy = payR43LegacyFor(period);
  const payR42Legacy = payR42LegacyFor(period);
  const lateReversalLegacy = lateReversalLegacyFor(period, setOffs);
  const carpetLegacy = carpetLegacyFor(period);
  const carpetBooksLegacy = carpetBooksLegacyFor(period);
  const c9KnownLegacy = c9KnownLegacyFor(period);
  const c9RemarkLegacy = c9RemarkLegacyFor(period);
  const itcWordsLegacy = itcWordsLegacyFor(period);
  const noItcLegacy = noItcLegacyFor(period);
  const partialItcBuilder = client.regular_sub_type === 'Builder' && client.builder_itc_type === 'PARTIAL_ITC';
  const payDrc03Legacy = payDrc03LegacyFor(period);
  const cgDrc03Legacy = cgDrc03LegacyFor(period);
  const r86bLegacy = r86bLegacyFor(period);
  const woffLegacy = woffLegacyFor(period);
  const c9AutoLegacy = c9AutoLegacyFor(period);
  const c9Itc12Legacy = c9Itc12LegacyFor(period);
  const t8LapsedLegacy = t8LapsedLegacyFor(period);
  // The right row for 180-day reversals and imports (§77); a working locked before keeps the rows it was locked with.
  const rowsLegacy = rowsAsLocked(period, rowSrc);
  const t8ImportLegacy = t8ImportLegacyFor(period);
  // ITC on RCM goes with the payment (25 Dec 2026); a working verified or locked before keeps the whole books RCM.
  const rcmPaidLegacy = rcmPaidLegacyFor(period);
  // That ITC is the RCM as per portal, 3.1(d) (28 Dec 2026); a working verified or locked before keeps the books' less unpaid.
  const rcmPortalLegacy = rcmPortalLegacyFor(period);
  const itcStopLegacy = itcStopLegacyFor(period);
  const yearTotalLegacy = yearTotalLegacyFor(period);
  const reasonSideLegacy = reasonSideLegacyFor(period);
  const interestTo = interestDate?.interestTo ?? null;
  // Interest found by itself (1 Jan 2027): a working locked before shows it beside its payable, not in it.
  const interestAutoLegacy = interestAutoLegacyFor(period);
  const compute = useCallback(
    (d: AnnualReturnDocs) => computeWorkings(d, { clientName: client.name, gstin: client.gstin, financialYear, noItcBuilder, quarterly, quarterlyEnds, quarterlyFromPortal, rcmMonthwise, no9c, setOffs: liveSetOffs, capitalGoods, builderReversals, activeMonths, t12Legacy, r42BaseLegacy, filedG9, g9TieLegacy, bvpLegacy, payR43Legacy, payR42Legacy, lateReversalLegacy, payDrc03Legacy, cgDrc03Legacy, woffLegacy, partialItcBuilder, builderCarpet, carpetLegacy, carpetBooksLegacy, c9KnownLegacy, c9RemarkLegacy, itcWordsLegacy, noItcLegacy, r86bReturns, r86bRefunds, r86bLegacy, c9AutoLegacy, c9Itc12Legacy, t8LapsedLegacy, rowsLegacy, rowSrc, t8ImportLegacy, rcmPaidLegacy, rcmPortalLegacy, itcStopLegacy, yearTotalLegacy, reasonSideLegacy, interestTo, interestSrc, interestOverrides, interestAutoLegacy }),
    [client.name, client.gstin, financialYear, noItcBuilder, quarterly, quarterlyEnds, quarterlyFromPortal, rcmMonthwise, no9c, liveSetOffs, capitalGoods, builderReversals, activeMonths, t12Legacy, r42BaseLegacy, filedG9, g9TieLegacy, bvpLegacy, payR43Legacy, payR42Legacy, lateReversalLegacy, payDrc03Legacy, cgDrc03Legacy, woffLegacy, partialItcBuilder, builderCarpet, carpetLegacy, carpetBooksLegacy, c9KnownLegacy, c9RemarkLegacy, itcWordsLegacy, noItcLegacy, r86bReturns, r86bRefunds, r86bLegacy, c9AutoLegacy, c9Itc12Legacy, t8LapsedLegacy, rowsLegacy, rowSrc, t8ImportLegacy, rcmPaidLegacy, rcmPortalLegacy, itcStopLegacy, yearTotalLegacy, reasonSideLegacy, interestTo, interestSrc, interestOverrides, interestAutoLegacy],
  );
  /** The filed GSTR-9 as pulled. A failure never blocks the working: 5Q / 7F / 9Q / 12E / 14S then wait for it. */
  const reloadFiledG9 = useCallback(async (): Promise<FiledG9Ties | null> => {
    const want = `${client.id}|${financialYear}`;
    try {
      const row = await loadFiledGstr9(client.id, financialYear);
      const ties = row ? filedG9Ties(row, financialYear) : null;
      if (scope.current === want) { setFiledG9(ties); markRead('filedG9', true); }
      return ties;
    } catch (e) {
      if (scope.current === want) markRead('filedG9', false);
      toast.error('Could not read the filed GSTR-9 pulled from the portal: ' + (e instanceof Error ? e.message : String(e)));
      return null;
    } finally {
      if (scope.current === want) setFiledG9Loaded(true);
    }
  }, [client.id, financialYear, markRead]);
  const isBuilder = client.regular_sub_type === 'Builder';
  /** Builder clients: the approved carpet-area reversals (Builder › ITC Reversal). A failure never blocks the working. */
  useEffect(() => {
    if (!isBuilder) { setBuilderReversals([]); return; }
    let live = true;
    loadApprovedBuilderReversals(client.id)
      .then((list) => { if (live) { setBuilderReversals(list); markRead('reversals', true); } })
      .catch((e) => toast.error('Could not load the approved Builder ITC Reversal workings: ' + (e instanceof Error ? e.message : String(e))));
    return () => { live = false; };
  }, [client.id, isBuilder, markRead]);
  /** Partial-ITC builders: projects and dated carpet areas for Rules 42 / 43 by carpet area. A failure never blocks the working. */
  useEffect(() => {
    if (!partialItcBuilder) { setBuilderCarpet(null); return; }
    let live = true;
    loadBuilderCarpet(client.id)
      .then((d) => { if (live) { setBuilderCarpet(d); markRead('carpet', true); } })
      .catch((e) => toast.error('Could not load the builder projects\u2019 carpet areas: ' + (e instanceof Error ? e.message : String(e))));
    return () => { live = false; };
  }, [client.id, partialItcBuilder, markRead]);
  const applyPeriod = useCallback((p: AnnualReturnPeriod | null) => {
    periodRef.current = p;
    setPeriod(p);
  }, []);

  /** The set-off register and DRC-03s. A failure here never blocks the working itself. */
  const reloadPayables = useCallback(async () => {
    const [so, drc] = await Promise.allSettled([loadSetOffs(client.id, financialYear), loadDrc03s(client.id)]);
    markRead('setOffs', so.status === 'fulfilled');
    if (so.status === 'fulfilled') setSetOffs(so.value);
    else toast.error('Could not load the set-off register: ' + (so.reason instanceof Error ? so.reason.message : String(so.reason)));
    if (drc.status === 'fulfilled') setDrc03s(drc.value);
  }, [client.id, financialYear, markRead]);

  /** Which GSTR-3B periods the portal holds as filed. A failure keeps the client master's scheme. */
  const reloadGstr3bStates = useCallback(async () => {
    const want = `${client.id}|${financialYear}`;
    try {
      const list = await loadGstr3bStates(client.id, financialYear);
      if (scope.current === want) { setGstr3bStates(list); markRead('gstr3bStates', true); }
    } catch (e) {
      if (scope.current === want) markRead('gstr3bStates', false);
      toast.error('Could not read which GSTR-3Bs the portal shows as filed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }, [client.id, financialYear, markRead]);
  useEffect(() => {
    setGstr3bStates(null);
    void reloadGstr3bStates();
  }, [reloadGstr3bStates]);
  /** Rule 86B's inputs: the FY's GSTR-3Bs pulled from the portal and the refunds. A failure never blocks the working. */
  const reloadRule86b = useCallback(async () => {
    const want = `${client.id}|${financialYear}`;
    const [ret, ref] = await Promise.allSettled([loadRule86bReturns(client.id, financialYear), loadRule86bRefunds(client.id)]);
    if (scope.current !== want) return;
    if (ret.status === 'fulfilled') setR86bReturns(ret.value);
    else toast.error('Could not read the GSTR-3Bs for Rule 86B: ' + (ret.reason instanceof Error ? ret.reason.message : String(ret.reason)));
    setR86bRefunds(ref.status === 'fulfilled' ? ref.value : undefined);
  }, [client.id, financialYear]);
  useEffect(() => {
    setR86bReturns(undefined);
    setR86bRefunds(undefined);
    void reloadRule86b();
  }, [reloadRule86b]);
  /** What GSTR-9's rows are checked with (rightRows.ts). A failure leaves the rows as the books tag them. */
  const reloadRowSources = useCallback(async () => {
    const want = `${client.id}|${financialYear}`;
    try {
      const src = await loadRowSources(client.id, financialYear);
      if (scope.current === want) setRowSrc(src);
    } catch (e) {
      toast.error('Could not read the GSTR-3B rows for GSTR-9 Table 6: ' + (e instanceof Error ? e.message : String(e)));
    }
  }, [client.id, financialYear]);
  useEffect(() => {
    setRowSrc(null);
    void reloadRowSources();
  }, [reloadRowSources]);
  /** The interest date entered for the client and FY (none = each working's default). A failure keeps the defaults. */
  const reloadInterestDate = useCallback(async () => {
    const want = `${client.id}|${financialYear}`;
    try {
      const row = await loadInterestDate(client.id, financialYear);
      if (scope.current === want) setInterestDateRow(row);
    } catch (e) {
      toast.error('Could not read the interest date: ' + (e instanceof Error ? e.message : String(e)));
    }
  }, [client.id, financialYear]);
  useEffect(() => {
    setInterestDateRow(null);
    void reloadInterestDate();
  }, [reloadInterestDate]);
  const canSetInterestDate = isStaff && can('set_annual_interest_date', client.id);
  const setInterestDate = useCallback(async (iso: string | null): Promise<boolean> => {
    try {
      await saveInterestDate(client.id, financialYear, iso);
      await reloadInterestDate();
      toast.success(iso ? `Interest u/s 50 now runs to ${iso.split('-').reverse().join('-')}.` : 'Interest date cleared: each line runs to its own default date.');
      return true;
    } catch (e) {
      toast.error('Could not save the interest date: ' + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }, [client.id, financialYear, reloadInterestDate]);
  /** What was filled from last year and is frozen. */
  const reloadLastYearRows = useCallback(async (): Promise<LastYearRow[] | null> => {
    const want = `${client.id}|${financialYear}`;
    try {
      const rows = await loadLastYearRows(client.id, financialYear);
      if (scope.current !== want) return null;
      lastYearRef.current = rows;
      setLastYearRows(rows);
      return rows;
    } catch (e) {
      toast.error("Could not read the figures brought from last year: " + (e instanceof Error ? e.message : String(e)));
      return null;
    }
  }, [client.id, financialYear]);
  useEffect(() => {
    lastYearRef.current = [];
    setLastYearRows(null);
    void reloadLastYearRows();
  }, [reloadLastYearRows]);
  const frozenRow = useCallback((key: LastYearKey) => lastYearRows?.find((r) => r.key === key), [lastYearRows]);
  /** Interest u/s 50 the working finds by itself: its sources and what a person decided on a line. */
  const reloadInterest = useCallback(async () => {
    const want = `${client.id}|${financialYear}`;
    const [src, ov] = await Promise.allSettled([loadInterestSources(client.id, financialYear), loadInterestOverrides(client.id, financialYear)]);
    if (scope.current !== want) return;
    if (src.status === 'fulfilled') setInterestSrc(src.value);
    else toast.error('Could not read the returns and ledgers for interest u/s 50: ' + (src.reason instanceof Error ? src.reason.message : String(src.reason)));
    if (ov.status === 'fulfilled') setInterestOverrides(ov.value);
    else toast.error('Could not read the interest lines left out or amended: ' + (ov.reason instanceof Error ? ov.reason.message : String(ov.reason)));
    markRead('interest', src.status === 'fulfilled' && ov.status === 'fulfilled');
  }, [client.id, financialYear, markRead]);
  useEffect(() => {
    setInterestSrc(null);
    setInterestOverrides({});
    void reloadInterest();
  }, [reloadInterest]);
  const canExcludeInterest = isStaff && can(EXCLUDE_INTEREST_DUTY, client.id);
  const canAmendInterest = isStaff && can(AMEND_INTEREST_DUTY, client.id);
  const setInterestOverride = useCallback<WorkspaceValue['setInterestOverride']>(async (line, action, amount, reason, computed) => {
    try {
      await saveInterestOverride(client.id, financialYear, line, action, amount, reason, computed);
      await reloadInterest();
      toast.success(action === 'exclude' ? 'This interest line is left out until it is brought back.' : action === 'amend' ? 'Your interest amount is used until it is taken off.' : 'Back to the interest worked out.');
      return true;
    } catch (e) {
      toast.error('Could not save: ' + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }, [client.id, financialYear, reloadInterest]);

  /** Remember figures both people changed; the last one asked about a place stands. */
  const addClashes = useCallback((key: OpenClash['key'], list: Clash[], by: string | null) => {
    if (!list.length) return;
    setClashes((cur) => {
      const next = list.map((c) => ({ ...c, key, who: by ? displayName(by) : null, id: `${key}|${c.path.join('.')}` }));
      return [...cur.filter((c) => !next.some((n) => n.id === c.id)), ...next];
    });
  }, []);

  /** The capital goods register. A failure here never blocks the working itself. */
  const reloadCapitalGoods = useCallback(async () => {
    try {
      const list = await loadCapitalGoods(client.id);
      cgRef.current = list;
      cgSaved.current = new Map(list.map((a) => [a.id, JSON.stringify(a)]));
      setCapitalGoods(list);
      setCapitalGoodsLoaded(true);
      markRead('capitalGoods', true);
    } catch (e) {
      markRead('capitalGoods', false);
      toast.error('Could not load the capital goods register: ' + (e instanceof Error ? e.message : String(e)));
    }
  }, [client.id, markRead]);

  /** Merge the register as stored now into the one on screen; true when somebody else had changed it. */
  const takeInCapitalGoods = useCallback(async (): Promise<boolean> => {
    const want = scope.current;
    const fresh = await loadCapitalGoods(client.id);
    if (scope.current !== want) return false;
    const base = [...cgSaved.current.values()].map((x) => JSON.parse(x) as CapitalGoodsAsset);
    if (same([...base].sort(byId), [...fresh].sort(byId))) return false;
    const merged = mergeDocs(base, cgRef.current, fresh);
    cgSaved.current = new Map(fresh.map((a) => [a.id, JSON.stringify(a)]));
    cgRef.current = merged.doc;
    setCapitalGoods(merged.doc);
    addClashes('capital_goods', merged.clashes, null);
    return true;
  }, [client.id, addClashes]);

  /** Save the changed and removed assets; true when the register is saved as the user left it. */
  const saveCapitalGoodsNow = useCallback(async (): Promise<boolean> => {
    while (cgSaving.current) await cgSaving.current;
    const run = async (): Promise<boolean> => {
      const list = cgRef.current;
      const ids = new Set(list.map((a) => a.id));
      const changed = list
        .map((asset, sortOrder) => ({ asset, sortOrder, json: JSON.stringify(asset) }))
        .filter((x) => cgSaved.current.get(x.asset.id) !== x.json)
        .map((x) => {
          const prev = cgSaved.current.get(x.asset.id);
          const before = prev ? JSON.stringify((JSON.parse(prev) as CapitalGoodsAsset).useHistory ?? []) : '[]';
          return { ...x, historyChanged: before !== JSON.stringify(x.asset.useHistory ?? []) };
        });
      const deleted = [...cgSaved.current.keys()].filter((id) => !ids.has(id));
      if (!changed.length && !deleted.length) return true;
      try {
        // Someone else may have changed the register meanwhile: theirs is taken in first, asset by asset.
        if (await takeInCapitalGoods()) return await run();
        await saveCapitalGoods(client.id, changed, deleted, userName);
        changed.forEach((x) => cgSaved.current.set(x.asset.id, x.json));
        deleted.forEach((id) => cgSaved.current.delete(id));
        setLastSavedAt(new Date());
        return true;
      } catch (e) {
        toast.error(e instanceof YearLockedError
          ? 'The capital goods register was not saved: the year of that sale or purchase is locked, verified or under review (it must be returned for changes first).'
          : 'The capital goods register was not saved: ' + (e instanceof Error ? e.message : String(e)));
        await reloadCapitalGoods();
        return false;
      }
    };
    const p = run();
    cgSaving.current = p;
    try { return await p; } finally { cgSaving.current = null; }
  }, [client.id, userName, reloadCapitalGoods, takeInCapitalGoods]);

  const reload = useCallback(async () => {
    setLoading(true);
    void reloadPayables();
    void reloadCapitalGoods();
    void reloadFiledG9();
    try {
      const [ws, p] = await Promise.all([loadWorkspace(client.id, financialYear), loadPeriod(client.id, financialYear)]);
      versions.current = ws.versions;
      dirty.current.clear();
      forceHistory.current.clear();
      partOnly.current.clear();
      pendingActions.current.clear();
      docsRef.current = ws.docs;
      savedDocs.current = ws.docs;
      setDocs(ws.docs);
      setClashes([]);
      setLoadedSavedAt(Object.values(ws.updatedAt).filter((x): x is string => !!x).sort().pop() ?? null);
      applyPeriod(p);
      setSaveState('idle');
    } catch (e) {
      toast.error('Could not load the working: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  }, [client.id, financialYear, applyPeriod, reloadPayables, reloadCapitalGoods, reloadFiledG9]);

  useEffect(() => {
    scope.current = `${client.id}|${financialYear}`;
    setFiledG9(null);
    setFiledG9Loaded(false);
    setUnsaved(null);
    reload();
  }, [reload, client.id, financialYear]);

  /**
   * Take in a sheet another person saved: their changes and this person's unsaved ones both stand,
   * and a figure both changed is asked about (docMerge.ts). True when anything here is still to be saved.
   */
  const takeInDoc = useCallback((key: DocKey, fresh: { data: AnnualReturnDocs[DocKey]; version: number; updatedBy: string | null }): boolean => {
    const mine = docsRef.current?.[key];
    const base = savedDocs.current?.[key];
    if (!docsRef.current || !savedDocs.current || !mine || !base) return false;
    const merged = mergeDocs<AnnualReturnDocs[DocKey]>(base, mine, fresh.data);
    versions.current[key] = fresh.version;
    savedDocs.current = { ...savedDocs.current, [key]: fresh.data } as AnnualReturnDocs;
    const next = { ...docsRef.current, [key]: merged.doc } as AnnualReturnDocs;
    docsRef.current = next;
    setDocs(next);
    addClashes(key, merged.clashes, fresh.updatedBy);
    const left = !same(merged.doc, fresh.data);
    if (left) dirty.current.add(key); else dirty.current.delete(key);
    return left;
  }, [addClashes]);

  /** Everything typed here that is not saved, in words, to copy (the working was signed off meanwhile). */
  const keepUnsaved = useCallback((why: string, more: UnsavedChange[] = []) => {
    const items = [...more];
    for (const key of DOC_KEYS) {
      if (!savedDocs.current || !docsRef.current) break;
      unsavedLeaves(savedDocs.current[key], docsRef.current[key]).forEach((l) => items.push({
        sheet: DOC_LABEL[key], place: placeText(key, l.path, l.rowLabel), value: valueText(l.value),
      }));
    }
    if (items.length) setUnsaved((cur) => ({ why, items: [...(cur?.items ?? []), ...items] }));
  }, []);

  /**
   * Save every dirty doc, one at a time. Returns true when everything is saved
   * as the user left it. A version conflict merges what the other person saved
   * into that doc and saves again (false: a sign-off must look at it afresh);
   * a lock stops everything.
   */
  const saveDirty = useCallback(async (): Promise<boolean> => {
    // Wait for any run in progress (and any that another caller started meanwhile).
    while (saving.current) await saving.current;
    const run = async (): Promise<boolean> => {
      const mine = scope.current;
      let ok = true;
      while (dirty.current.size > 0 && docsRef.current && mine === scope.current) {
        const key = dirty.current.values().next().value as DocKey;
        dirty.current.delete(key);
        const data = docsRef.current[key];
        const archive = forceHistory.current.has(key);
        const labels = pendingActions.current.get(key);
        pendingActions.current.delete(key);
        const action = labels && labels.size ? [...labels].join(' · ') : undefined;
        const parts = partOnly.current.delete(key) ? SIGNED_PARTS[key]?.keys : undefined;
        setSaveState('saving');
        try {
          const v = await saveDoc(client.id, financialYear, key, data, versions.current[key], userName, archive, action, role, parts);
          if (mine !== scope.current) return false;
          versions.current[key] = v;
          if (savedDocs.current) savedDocs.current = { ...savedDocs.current, [key]: data } as AnnualReturnDocs;
          forceHistory.current.delete(key);
        } catch (e) {
          if (mine !== scope.current) return false;
          // Saved again as those parts alone, unless the whole sheet was changed meanwhile.
          const partAgain = !!parts && !dirty.current.has(key);
          if (e instanceof SourceLockedError) {
            // The database refused a change to a locked figure: show the stored sheet again.
            ok = false;
            forceHistory.current.delete(key);
            try {
              const fresh = await loadDoc(client.id, financialYear, key);
              if (mine !== scope.current) return false;
              versions.current[key] = fresh.version;
              if (savedDocs.current) savedDocs.current = { ...savedDocs.current, [key]: fresh.data } as AnnualReturnDocs;
              if (!dirty.current.has(key) && docsRef.current) {
                const next = { ...docsRef.current, [key]: fresh.data } as AnnualReturnDocs;
                docsRef.current = next;
                setDocs(next);
              }
              toast.error(`${lockedMessage(key, e.duty)} "${DOC_LABEL[key]}" was not saved; the saved version is shown again.`);
            } catch (loadError) {
              dirty.current.add(key);
              setSaveState('error');
              toast.error(`Could not reload "${DOC_LABEL[key]}": ${loadError instanceof Error ? loadError.message : String(loadError)}`);
              return false;
            }
            continue;
          }
          if (e instanceof DocConflictError) {
            ok = false;
            try {
              const fresh = await loadDoc(client.id, financialYear, key);
              if (mine !== scope.current) return false;
              if (takeInDoc(key, fresh)) {
                // Mine on top of theirs still has to be saved: the loop does it next, under the same label.
                if (labels) pendingActions.current.set(key, new Set([...labels, ...(pendingActions.current.get(key) ?? [])]));
                if (partAgain) partOnly.current.add(key);
              } else forceHistory.current.delete(key);
              const who = fresh.updatedBy ? displayName(fresh.updatedBy) : 'Someone else';
              toast.info(`${who} changed "${DOC_LABEL[key]}" at the same time. Both changes are kept.`, { id: 'gst-live-note' });
            } catch (loadError) {
              dirty.current.add(key);
              setSaveState('error');
              toast.error(`Could not reload "${DOC_LABEL[key]}": ${loadError instanceof Error ? loadError.message : String(loadError)}`);
              return false;
            }
            continue;
          }
          if (e instanceof YearLockedError) {
            toast.error(`${e.message} Your last changes could not be saved; the saved working is shown again.`);
            keepUnsaved(e.message);
            await reload();
            return false;
          }
          if (e instanceof InReviewError) {
            toast.error(`Your last changes could not be saved. ${e.message}`);
            keepUnsaved(e.message);
            await reload();
            return false;
          }
          dirty.current.add(key);
          if (labels) pendingActions.current.set(key, labels);
          if (partAgain) partOnly.current.add(key);
          setSaveState('error');
          toast.error('Autosave failed — it will retry on your next change. ' + (e instanceof Error ? e.message : ''));
          return false;
        }
      }
      if (mine === scope.current && dirty.current.size === 0) {
        setSaveState('saved');
        setLastSavedAt(new Date());
      }
      return ok && dirty.current.size === 0;
    };
    const p = run().finally(() => { if (saving.current === p) saving.current = null; });
    saving.current = p;
    return p;
  }, [client.id, financialYear, userName, role, reload, takeInDoc, keepUnsaved]);

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setSaveState('pending');
    timer.current = setTimeout(() => { timer.current = null; saveDirty(); }, SAVE_DELAY_MS);
  }, [saveDirty]);

  /** clearSolved (below), which needs `update`. */
  const clearSolvedRef = useRef<() => Promise<boolean>>(async () => false);
  const flush = useCallback(async (): Promise<FlushResult> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (cgTimer.current) { clearTimeout(cgTimer.current); cgTimer.current = null; }
    const cgOk = await saveCapitalGoodsNow();
    let ok = (await saveDirty()) && cgOk;
    // An export, the 9C JSON and a sign-off never carry the reason of a difference already solved.
    if (ok && await clearSolvedRef.current()) ok = await saveDirty();
    const d = docsRef.current;
    return { ok, docs: d, workings: d ? compute(d) : null, period: periodRef.current };
  }, [saveDirty, compute, saveCapitalGoodsNow]);

  /**
   * Read again what other users and screens change outside this working's own sheets: the set-off register,
   * the DRC-03s synced from the portal and the capital goods register (Rule 43, s.18(6)). Pending register
   * edits are saved first, so nothing typed here is lost. The workings then recompute from them at once.
   */
  const [liveReadAt, setLiveReadAt] = useState<Date | null>(null);
  const refreshLive = useCallback(async () => {
    if (cgTimer.current) { clearTimeout(cgTimer.current); cgTimer.current = null; }
    const cgOk = await saveCapitalGoodsNow();
    await Promise.all([reloadPayables(), cgOk ? reloadCapitalGoods() : Promise.resolve(), reloadRule86b(), reloadGstr3bStates(), reloadInterestDate(), reloadInterest()]);
    setLiveReadAt(new Date());
  }, [saveCapitalGoodsNow, reloadPayables, reloadCapitalGoods, reloadRule86b, reloadGstr3bStates, reloadInterestDate, reloadInterest]);

  // Save whatever is pending when switching client/FY or leaving the page.
  useEffect(() => () => { if (dirty.current.size) void saveDirty(); }, [saveDirty]);
  // …and at once when the tab is hidden, the window closes or the laptop sleeps, not after the autosave delay.
  useEffect(() => {
    const now = () => {
      if (cgTimer.current) { clearTimeout(cgTimer.current); cgTimer.current = null; void saveCapitalGoodsNow(); }
      if (!dirty.current.size) return;
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      void saveDirty();
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') now(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', now);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', now);
    };
  }, [saveDirty, saveCapitalGoodsNow]);
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current.size > 0 || saving.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const locked = period?.status === 'locked';
  // Verified: frozen unless the user holds Edit a verified working (19 Dec 2026, DB 20261220110000).
  const frozen = !locked && !!period?.verified_at && !(isStaff && me.mayEditVerified);
  // Under review nobody edits until the reviewer returns it to them, except a holder of
  // Edit a prepared / verified working (signoffFlow.editAccess; the database holds the same).
  const access = useMemo(() => editAccess(toSignoffState(period), me), [period, me]);
  const reviewBlock = !locked && !frozen && isStaff && !access.ok ? access.reason ?? 'Under review.' : null;
  const signedEdit = !locked && isStaff && access.ok ? access.signed ?? null : null;
  const readOnly = locked || frozen || !isStaff || !!reviewBlock;
  const canEditSource = !readOnly && can(SOURCE_EDITOR_DUTY);
  const canEditHsn = !readOnly || (isStaff && can(HSN_SIGNED_DUTY, client.id));
  const canEditReasons = !readOnly || (isStaff && can(REASONS_SIGNED_DUTY, client.id));
  // canVerify: as before the duty existed; the database refuses a removal after the lock without it.
  const canRemoveSetOff = isStaff && (!locked || canVerify || can(SETOFF_REMOVE_DUTY, client.id));

  const update = useCallback<WorkspaceValue['update']>((key, updater, opts) => {
    if (!docsRef.current) return;
    // Verify's and Review & lock's own check stamps may land on a working under review (the database lets that alone through).
    const stamp = opts?.stamp && key === 'selfcheck' && isStaff && !locked;
    // HSN and reasons stay open after the sign-off to their duties, and nothing else with them (afterSignoff.ts).
    const part = readOnly && !stamp;
    if (part && !(SIGNED_PARTS[key]?.part === 'hsn' ? canEditHsn : SIGNED_PARTS[key] ? canEditReasons : false)) return;
    const changed = updater(docsRef.current[key]);
    if (part && !signedChangeAllowed(key, docsRef.current[key], changed, { hsn: canEditHsn, reasons: canEditReasons })) {
      toast.error('This working is signed off: only HSN, reasons and DRC-03 set-offs stay open. Your change was not made.', { id: 'gstr9-signed-part' });
      return;
    }
    // The grids already keep these cells read-only; this catches any other way in (paste, a reset, a restore).
    if (!canEditSource && lockedChanges(key, docsRef.current[key], changed).length) {
      toast.error(`${lockedMessage(key)} Your change was not made.`);
      return;
    }
    if (dutyLockedChanges(key, docsRef.current[key], changed, can).length) {
      toast.error('This change needs the duty for that figure (Settings › User Control › Roles & Responsibilities). Your change was not made.');
      return;
    }
    const held = frozenClash(lastYearRef.current, key, docsRef.current[key], changed);
    if (held.length) {
      toast.error(`${held.map((k) => PLACES[k].label).join(', ')}: from last year's return and frozen. Change it on Portal data, Last year, with the duty "Edit figures brought from last year". Your change was not made.`, { id: 'gstr9-last-year' });
      return;
    }
    const next = { ...docsRef.current, [key]: changed } as AnnualReturnDocs;
    if (!opts?.stamp) { edited.current = true; theirsLast.current = false; }
    docsRef.current = next;
    setDocs(next);
    if (!part) partOnly.current.delete(key);
    else if (!dirty.current.has(key)) partOnly.current.add(key);
    dirty.current.add(key);
    if (opts?.archive) forceHistory.current.add(key);
    if (opts?.action) {
      const set = pendingActions.current.get(key) ?? new Set<string>();
      set.add(opts.action);
      pendingActions.current.set(key, set);
    }
    schedule();
  }, [readOnly, isStaff, locked, canEditSource, canEditHsn, canEditReasons, can, schedule]);

  const canEditLastYear = !readOnly && can(LAST_YEAR_DUTY, client.id);
  const setLastYearFigure = useCallback<WorkspaceValue['setLastYearFigure']>(async (key, value, reason) => {
    try {
      await changeLastYear(client.id, financialYear, key, value, reason);
      const row = (await reloadLastYearRows())?.find((r) => r.key === key);
      if (!row) return false;
      update(PLACES[key].doc, (d) => putValue(d, key, standing(row)), { action: value === null ? "Put last year's figure back" : "Changed a figure brought from last year" });
      return true;
    } catch (e) {
      toast.error('Could not save: ' + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }, [client.id, financialYear, reloadLastYearRows, update]);

  const updateCapitalGoods = useCallback<WorkspaceValue['updateCapitalGoods']>((next) => {
    if (readOnly) return;
    edited.current = true;
    cgRef.current = next;
    setCapitalGoods(next);
    if (cgTimer.current) clearTimeout(cgTimer.current);
    setSaveState('pending');
    cgTimer.current = setTimeout(() => {
      cgTimer.current = null;
      void saveCapitalGoodsNow().then((ok) => setSaveState(ok ? 'saved' : 'error'));
    }, SAVE_DELAY_MS);
  }, [readOnly, saveCapitalGoodsNow]);

  /** The figures as last worked out, for `justify` (defined before them). */
  const workingsRef = useRef<Workings | null>(null);
  const justify = useCallback<WorkspaceValue['justify']>((lineKey, text, diffAt, disposition, split, opts) => {
    const w = workingsRef.current;
    const old = docsRef.current?.justifications.lines[lineKey];
    // The assistant's own words stay marked, so they never reach GSTR-9C (docs §55); a person's rewording takes the mark off.
    const ready = !!opts?.ready || assistantWrote(text) || (!!old?.ready && sameReason(old.text, text));
    // The same words typed twice for the same money before the remark was shared: changing one changes the other.
    const twins = !text.trim() || sameReason(old?.text, text) || !w ? []
      : (opts?.twins ? w.diffs.filter((x) => opts.twins!.includes(x.key)) : twinLines(w.diffs, lineKey, w.tolerance, ready))
        // Words that are right on a GSTR-9 line but never a GSTR-9C remark stay off its twin there (docs §84).
        .filter((x) => !remarkStop(x.key, text, financialYear));
    update('justifications', (j) => {
      const lines = { ...j.lines };
      const stamp = { by: userName, at: new Date().toISOString() };
      twins.forEach(({ key }) => {
        if (!lines[key]) return;
        const { ready: _was, ...rest } = lines[key];
        void _was;
        lines[key] = { ...rest, text, ...stamp, ...(ready ? { ready: true as const } : {}) };
      });
      // The effect read from the remark stays with it (an applied one can only be undone from there); a changed remark is read again.
      const effect = lines[lineKey]?.effect;
      // A split (two or more parts) replaces a single disposition; picking one disposition drops the split (18 Dec 2026).
      const parts = split && split.length >= 2 ? split
        : split === undefined && disposition === undefined ? lines[lineKey]?.split : undefined;
      const disp = parts ? undefined : disposition === undefined ? lines[lineKey]?.disposition : disposition ?? undefined;
      if (!text.trim()) delete lines[lineKey];
      else lines[lineKey] = { text, diffAt, ...stamp, ...(ready ? { ready: true as const } : {}), ...(effect ? { effect } : {}), ...(disp ? { disposition: disp } : {}), ...(parts ? { split: parts } : {}) } satisfies Justification;
      return { ...j, lines };
    }, { action: text.trim() ? 'Reason written' : 'Reason cleared' });
    // A GSTR-9C line and its form reasons table are one remark (18 Dec 2026): the table follows.
    [lineKey, ...twins.map((x) => x.key)].forEach((key) => {
      const field = linkedReasonField(key);
      if (field && (docsRef.current?.gstr9c?.[field] ?? '') !== text) {
        update('gstr9c', (doc) => ({ ...doc, [field]: text }), { action: text.trim() ? 'Reason written' : 'Reason cleared' });
      }
    });
  }, [update, userName, financialYear]);

  /** The period (with the payables snapshot) and the figure changes since sign-off, fresh. */
  const refreshSignoff = useCallback(async () => {
    const [p, row] = await Promise.all([loadPeriod(client.id, financialYear), loadSignoffRow(client.id, financialYear)]);
    applyPeriod(p);
    const c = row?.changes;
    setChanges(c ? { sincePrepared: c.since_prepared ?? 0, sinceVerified: c.since_verified ?? 0, lastAt: c.last_change_at, lastBy: c.last_change_by } : null);
  }, [client.id, financialYear, applyPeriod]);

  // The changes since sign-off: on load, after every sign-off, and a moment after each save.
  const rev = period?.signoff_rev ?? 0;
  const signedOpen = !!period?.prepared_at && period?.status !== 'locked';
  useEffect(() => {
    if (!signedOpen) { setChanges(null); return; }
    const t = setTimeout(() => { void refreshSignoff().catch(() => undefined); }, lastSavedAt ? 1500 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedOpen, rev, lastSavedAt, client.id, financialYear]);

  /**
   * After a sign-off the database accepted: move to the row it returned at once
   * (keeping the payables snapshot, which that row leaves out), then read it all
   * again. A failed read never turns the accepted sign-off into an error.
   */
  const afterSignoff = useCallback(async (row: SignoffRow) => {
    applyPeriod({ ...(periodRef.current ?? {}), ...row } as AnnualReturnPeriod);
    await refreshSignoff().catch(() => toast.warning('Saved — but the sign-off could not be refreshed. Reload the page to see it.'));
  }, [applyPeriod, refreshSignoff]);

  /** A stale click or changes the signer has not seen: show what is there now, then say why. */
  const afterRefusal = useCallback(async (e: unknown) => {
    if (e instanceof SignoffStaleError || e instanceof ChangedSinceError) await refreshSignoff().catch(() => undefined);
  }, [refreshSignoff]);

  /**
   * GSTR-9 Table 17 (HSN, outward) must be filled and tie to 5N − 5F + 10 − 11 at every
   * step: Mark prepared, Verify and Lock (Kunal, 1 and 2 Dec 2026). Checked on
   * the saved figures, then stamped in `selfcheck.hsnCheck`, which the database
   * reads when the step lands (20261202120000).
   */
  const stampHsn = useCallback(async (w: Workings, what: string, partB?: NonTaxRow[]) => {
    const h = hsnCheck(w, partB);
    // 11 Dec 2026: Verify and Review & lock of a client filing GSTR-9C too wait only for its open ITC lines (25 Dec
    // 2026; the rest is held at its JSON); a GSTR-9-only client is stopped until everything ties, Table 17 included.
    const gate = what === 'marked prepared' || !!no9c;
    if (!h.ok && gate && hsnRequired) throw new Error(`${h.detail} So it was not ${what}.`);
    if (what !== 'marked prepared') {
      const blockers = signoffBlockers(w);
      if (blockers.length) {
        if (!no9c) {
          throw new Error(`${blockers.length} ITC difference${blockers.length === 1 ? ' is' : 's are'} not explained (${blockers[0].label}: ${untiedReason(blockers[0])}${blockers.length > 1 ? ' The rest are listed on Review' : ''}), so it was not ${what}. Return it for changes to correct it.`);
        }
        throw new Error(`${blockers.length} books-vs-portal difference${blockers.length === 1 ? ' is' : 's are'} not tied (${blockers[0].label}: ${untiedReason(blockers[0])}${blockers.length > 1 ? ' The rest are listed on Review' : ''}). This client files GSTR-9 alone, so it was not ${what}.`);
      }
    }
    update('selfcheck', (doc) => ({
      ...doc,
      hsnCheck: { expected: Math.round(h.expected * 100) / 100, tolerance: h.tolerance, at: new Date().toISOString(), by: me.name || null },
      tieCheck: { file9c: !no9c, open: w.openCount, untied: w.untiedCount, itcOpen: w.diffs.filter(isItcStop).length, hsnOk: h.ok, at: new Date().toISOString(), by: me.name || null },
    }), { action: `Table 17 (HSN) and books-vs-portal ties checked before it was ${what}`, stamp: true });
    const r2 = await flush();
    if (!r2.ok) throw new Error(`the Table 17 (HSN) check could not be saved, so it was not ${what}. Try again.`);
  }, [update, flush, me.name, no9c, hsnRequired]);

  /**
   * Review & lock, or unlock. Locking first saves everything and re-checks,
   * on the saved figures, that no difference is open — a failed or overtaken
   * save never locks the year.
   */
  const setStatus = useCallback<WorkspaceValue['setStatus']>(async (to, opts) => {
    let payables: unknown;
    if (to === 'locked') {
      if (!canVerify) throw new Error('reviewing and locking the year needs the duty Review & lock annual workings.');
      const r = await flush();
      if (!r.ok || !r.workings) {
        throw new Error('your latest changes could not be saved (or were replaced by someone else\'s), so the year was not locked. Check them and try again.');
      }
      if (no9c && r.workings.openCount > 0) {
        throw new Error(`${r.workings.openCount} difference${r.workings.openCount === 1 ? ' still needs' : 's still need'} a reason, so the year was not locked.`);
      }
      payables = r.workings.payables;
      await stampHsn(r.workings, 'locked', r.docs?.sales.partB);
    }
    let row: SignoffRow;
    try {
      row = await setPeriodStatus(client.id, financialYear, {
        to, expectedRev: periodRef.current?.signoff_rev ?? 0, actorId: me.id,
        note: opts?.note, checklist: opts?.checklist, payables, changesAck: opts?.changesAck, overrideReason: opts?.overrideReason,
      });
    } catch (e) {
      await afterRefusal(e);
      throw e;
    }
    await afterSignoff(row);
  }, [client.id, financialYear, flush, canVerify, me.id, afterRefusal, afterSignoff, stampHsn, no9c]);

  const signoff = useCallback<WorkspaceValue['signoff']>(async (action, opts) => {
    if (action === 'prepare' || action === 'verify') {
      const r = await flush();
      const what = action === 'prepare' ? 'marked prepared' : 'verified';
      if (!r.ok) throw new Error(`your latest changes could not be saved, so it was not ${what}. Check them and try again.`);
      // Verify of a client filing GSTR-9C too waits only for its ITC lines (stampHsn); the rest holds its JSON.
      if (r.workings && r.workings.openCount > 0 && (action === 'prepare' || no9c)) {
        throw new Error(`${r.workings.openCount} difference${r.workings.openCount === 1 ? ' still needs' : 's still need'} a reason, so it was not ${what}.`);
      }
      if (action === 'prepare') {
        // The preparer's self-validation, on the saved figures; the database re-checks the answers (20261125100000).
        if (!r.docs || !r.workings) throw new Error('the working could not be read back, so it was not marked prepared. Try again.');
        const file9c = !no9c;
        const jsonErrors = file9c
          ? prepareJsonErrors(buildGstr9cPortalJson({ gstin: client.gstin, financialYear, workings: r.workings, doc: r.docs.gstr9c, tolerance: r.docs.settings?.tolerance ?? 0 }))
          : 0;
        const sc = selfCheckStatus({ w: r.workings, gstr9c: r.docs.gstr9c, file9c, partB: r.docs.sales.partB }, r.docs.selfcheck, { jsonErrors, hsnRequired });
        if (!sc.ok) {
          const failed = sc.auto.filter((a) => !a.ok).map((a) => a.detail);
          const parts = [sc.pending ? `${sc.pending} self-validation question${sc.pending === 1 ? ' is' : 's are'} not answered` : '', ...failed].filter(Boolean);
          throw new Error(`${parts.join('; ')} — so it was not marked prepared.`);
        }
        // Each ITC remark to be corrected is answered first (docs §57); the AI reads them once, only if they changed.
        const checkedOn = { ...versions.current };
        const itc = await itcRemarksForPrepare(client.id, financialYear, r.docs, r.workings, setOffs);
        const toAnswer = remarksToAnswer(itc.view.verdicts).length;
        if (toAnswer) throw new RemarksToAnswerError(toAnswer);
        update('selfcheck', (doc) => ({
          ...doc,
          submitted: { at: new Date().toISOString(), by: me.name || null, required: sc.required, open: r.workings!.openCount, jsonErrors,
            writeoffOpen: r.workings!.writeOff.legacy || r.workings!.ctx.noItcBuilder ? 0 : r.workings!.writeOff.open,
            hsn: (() => { const h = hsnCheck(r.workings!); return { expected: Math.round(h.expected * 100) / 100, tolerance: h.tolerance, ok: h.ok }; })(),
            itcRemarks: submittedRemarks(itc.view.verdicts, itc.ai, itc.aiNote, checkedOn) },
        }), { action: 'Self-validation submitted' });
        const r2 = await flush();
        if (!r2.ok) throw new Error('the self-validation could not be saved, so it was not marked prepared. Try again.');
      }
      if (!r.workings) throw new Error(`the working could not be read back, so it was not ${what}. Try again.`);
      await stampHsn(r.workings, what, r.docs?.sales.partB);
    }
    let row: SignoffRow;
    try {
      row = await signoffAnnualReturn(client.id, financialYear, action, {
        expectedRev: periodRef.current?.signoff_rev ?? 0, actorId: me.id, note: opts?.note, returnTo: opts?.returnTo, changesAck: opts?.changesAck,
      });
    } catch (e) {
      await afterRefusal(e);
      throw e;
    }
    await afterSignoff(row);
  }, [client.id, client.gstin, financialYear, setOffs, flush, update, no9c, me.id, me.name, afterRefusal, afterSignoff, stampHsn, hsnRequired]);

  // --- Live updates (docs/LIVE_UPDATES.md): what other people save shows here by itself. ---
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const what = { clientId: client.id, fy: financialYear };

  /** The sheets: only those saved by someone else are read; nothing is put under a box being typed in. */
  useLiveChanges(['annual_return_docs'], what, async (e) => {
    const mine = scope.current;
    const here = () => alive.current && scope.current === mine;
    const stored = await loadDocVersions(client.id, financialYear);
    const behind = () => DOC_KEYS.filter((k) => (stored[k] ?? 0) > versions.current[k]);
    if (!here() || !docsRef.current || !behind().length) return;
    const fresh = new Map(await Promise.all(behind().map(async (k) => [k, await loadDoc(client.id, financialYear, k)] as const)));
    while (here() && (heldEdit() || saving.current)) {
      if (saving.current) await saving.current; else await new Promise((r) => setTimeout(r, 500));
    }
    if (!here()) return;
    let left = false;
    const taken: DocKey[] = [];
    fresh.forEach((f, k) => {
      if (f.version <= versions.current[k]) return; // a save of ours took it in meanwhile
      if (takeInDoc(k, f)) left = true;
      taken.push(k);
      if (f.updatedAt) setLoadedSavedAt(f.updatedAt);
    });
    if (taken.length) theirsLast.current = true;
    if (left) schedule();
    if (taken.length) noteLiveUpdate(e, taken.length <= 2 ? taken.map((k) => DOC_LABEL[k]).join(' and ') : 'This working');
    if (periodRef.current?.prepared_at) await refreshSignoff();
  });

  /** The sign-off: at once, even while typing; a working that closes keeps what was being typed for copying. */
  useLiveChanges(['annual_return_periods'], what, async (e) => {
    const mine = scope.current;
    const p = await loadPeriod(client.id, financialYear);
    if (!alive.current || scope.current !== mine) return;
    const was = toSignoffState(periodRef.current, { sheets: 0, lastSavedAt: null, changes: null }).stage;
    const now = toSignoffState(p, { sheets: 0, lastSavedAt: null, changes: null }).stage;
    const closes = !readOnly && !editAccess(toSignoffState(p), me).ok;
    const typed = closes ? typedDraft() : null;
    applyPeriod(p);
    const who = whoChanged(e.changes);
    if (was !== now && !e.reset) toast.info(who ? `${STAGE_META[now].label} by ${who}` : STAGE_META[now].label, { id: 'gst-live-note', duration: 6_000 });
    if (typed) keepUnsaved(`The working is now ${STAGE_META[now].label.toLowerCase()}.`, [{ sheet: 'The box you were typing in', place: typed.name, value: typed.value }]);
    if (p?.prepared_at) await refreshSignoff();
  });

  useLiveChanges(['annual_return_payable_setoffs', 'gst_drc03_filings'], { ...what, own: true }, reloadPayables);
  useLiveChanges(['annual_return_interest_dates'], what, reloadInterestDate);
  useLiveChanges(['annual_return_last_year'], what, async () => { await reloadLastYearRows(); });
  useLiveChanges(['annual_return_interest_overrides', 'gst_cash_ledger_entries', 'gst_credit_ledger_transactions'], { ...what, own: true, minGapMs: 5_000 }, reloadInterest);
  useLiveChanges(['gst_filed_returns', 'gst_refund_applications'], { ...what, own: true, minGapMs: 15_000 }, async () => {
    await Promise.all([reloadFiledG9(), reloadRule86b(), reloadGstr3bStates(), reloadRowSources(), reloadInterest()]);
  });
  useLiveChanges(['capital_goods_register', 'capital_goods_use_history'], { clientId: client.id }, async (e: LiveEvent) => {
    while (alive.current && (heldEdit() || cgSaving.current)) {
      if (cgSaving.current) await cgSaving.current; else await new Promise((r) => setTimeout(r, 500));
    }
    if (alive.current && await takeInCapitalGoods()) noteLiveUpdate(e, 'Capital goods register');
  });
  useLiveQueries(['client_annual_turnover', 'client_scheme_history', 'clients'], [['annual-return-applicability']], { clientId: client.id });
  useLiveChanges(['builder_itc_reversal_workings', 'builder_itc_reversal_years', 'builder_projects', 'builder_project_area_versions'],
    { clientId: client.id, enabled: isBuilder, minGapMs: 15_000 }, async () => {
      const [rev, carpet] = await Promise.all([
        loadApprovedBuilderReversals(client.id), partialItcBuilder ? loadBuilderCarpet(client.id) : Promise.resolve(null),
      ]);
      if (!alive.current) return;
      setBuilderReversals(rev);
      setBuilderCarpet(carpet);
    });

  /**
   * The figures waiting for a choice, against what is saved now (one since made equal is no longer asked).
   * One question a row, or a group of tax heads: its tax follows its value, so they are kept or taken together.
   */
  const groupOf = (c: OpenClash): string => {
    const row = c.path.map((k) => k.startsWith('#')).lastIndexOf(true);
    return `${c.key}|${c.path.slice(0, row >= 0 ? row + 1 : -1).join('.')}`;
  };
  const conflictGroups = new Map<string, OpenClash[]>();
  clashes.forEach((c) => {
    const now = getAt(c.key === 'capital_goods' ? capitalGoods : docs?.[c.key], c.path);
    if (!same(now, c.mine)) conflictGroups.set(groupOf(c), [...(conflictGroups.get(groupOf(c)) ?? []), c]);
  });
  const conflictRows = [...conflictGroups].map(([key, list]) => {
    const { key: sheet, path, rowLabel } = list[0];
    const head = list[0].path.length > 1 && (list.length > 1 || !path[path.length - 1].startsWith('#')) ? path.slice(0, -1) : path;
    return {
      key,
      title: `${sheetName(sheet)}, ${placeText(sheet, head, rowLabel)}`,
      fields: list.map((c) => ({
        label: head === path ? 'Row' : placeText(c.key, c.path.slice(head.length), null),
        mine: valueText(c.mine),
        theirs: valueText(getAt(c.key === 'capital_goods' ? capitalGoods : docs?.[c.key], c.path)),
      })),
    };
  });
  const dropClash = (group: string) => setClashes((cur) => cur.filter((c) => groupOf(c) !== group));
  const keepClash = (group: string) => {
    const list = conflictGroups.get(group) ?? [];
    if (!list.length) return;
    const part = SIGNED_PARTS[list[0].key]?.part;
    if (readOnly && !(part === 'hsn' ? canEditHsn : part ? canEditReasons : false)) { toast.error('This working is no longer open for changes, so the saved figure stays.'); return; }
    if (list[0].key === 'capital_goods') updateCapitalGoods(list.reduce((d, c) => keepMine(d, c), cgRef.current));
    else update(list[0].key, (doc) => list.reduce((d, c) => keepMine(d, c), doc));
    dropClash(group);
  };

  const workings = useMemo(() => (docs ? compute(docs) : null), [docs, compute]);
  workingsRef.current = workings;

  /**
   * A difference solved by whatever the user did takes its reason with it (solvedReasons.ts, 22 Dec 2026). Never while
   * the working is read only, a source is not read yet, a save is pending, or another user's newer sheet is not
   * loaded here. The old wording stays in the revision history under its own action. True when something was taken off.
   */
  const inputsReady = !loading && !!schemes && !!inputsRead.setOffs && !!inputsRead.capitalGoods && !!inputsRead.filedG9 && !!inputsRead.gstr3bStates && !!inputsRead.interest && !!rowSrc
    && (!isBuilder || !!inputsRead.reversals) && (!partialItcBuilder || !!inputsRead.carpet);
  const solvedReady = inputsReady && !readOnly;
  const planNow = useCallback(() => {
    const d = docsRef.current;
    if (!solvedReady || (signedEdit && !edited.current) || !d || dirty.current.size || saving.current || cgTimer.current || cgSaving.current) return null;
    const plan = planSolvedReasons(d, compute(d), openTables.current);
    return isNilPlan(plan) ? null : plan;
  }, [solvedReady, signedEdit, compute]);
  const clearSolved = useCallback(async (): Promise<boolean> => {
    if (!planNow()) return false;
    const mine = scope.current;
    const stored = await loadDocVersions(client.id, financialYear).catch(() => null);
    if (!stored || mine !== scope.current || DOC_KEYS.some((k) => (stored[k] ?? 0) !== (versions.current[k] ?? 0))) return false;
    // Again after the wait: the user may have changed a figure meanwhile.
    const plan = planNow();
    if (!plan) return false;
    const action = 'Reason removed automatically: its difference is solved';
    if (plan.clear.length) {
      update('justifications', (j) => {
        const lines = { ...j.lines };
        plan.clear.forEach((c) => { delete lines[c.key]; });
        return { ...j, lines };
      }, { action });
    }
    if (plan.prune.length) {
      update('justifications', (j) => ({ ...j, lines: { ...j.lines, ...Object.fromEntries(plan.prune.map((p) => [p.key, p.next])) } }),
        { action: 'Part of a split reason removed automatically: its tax head no longer differs' });
    }
    if (plan.tables.length) {
      update('gstr9c', (g) => ({ ...g, ...Object.fromEntries(plan.tables.map((f) => [f, ''])) }), { action });
    }
    const n = Math.max(plan.clear.length, plan.tables.length);
    const what = [
      n ? `${n === 1 ? 'The reason of a solved difference was' : `The reasons of ${n} solved differences were`} removed${plan.clear.length === 1 ? `: ${plan.clear[0].label}` : ''}.` : '',
      plan.prune.length ? `Re-check the split reason on ${plan.prune.map((p) => p.label).join('; ')}: one of its parts no longer differs and was removed.` : '',
    ].filter(Boolean).join(' ');
    toast.info(what, { description: [leftToCheck(plan), 'The earlier wording is in the revision history.'].filter(Boolean).join(' '), duration: 10_000 });
    return true;
  }, [planNow, client.id, financialYear, update]);
  clearSolvedRef.current = clearSolved;
  // On its own once the figures have stood still a few seconds and nobody is typing: a figure passing through nil keeps its reason.
  useEffect(() => {
    if (!docs || !workings || !solvedReady || saveState === 'error') return;
    noteOpenTables(docs, workings, openTables.current);
    // Nor while two people's figures wait for a choice.
    if (theirsLast.current || clashes.length) return;
    let t: ReturnType<typeof setTimeout>;
    const look = () => {
      if (isTyping()) { t = setTimeout(look, SOLVED_SETTLE_MS); return; }
      void clearSolved();
    };
    t = setTimeout(look, SOLVED_SETTLE_MS);
    return () => clearTimeout(t);
  }, [docs, workings, solvedReady, saveState, clearSolved, clashes]);

  // Sheets saved so far (a version above 0) — "Preparing" as soon as one is.
  const sheets = DOC_KEYS.filter((k) => (versions.current[k] ?? 0) > 0).length;
  const signoffState = useMemo(
    () => toSignoffState(period, { sheets, lastSavedAt: lastSavedAt?.toISOString() ?? loadedSavedAt, changes }),
    [period, sheets, lastSavedAt, loadedSavedAt, changes],
  );

  // Part-year working: the period it covers is recorded in the working (settings.coveredPeriod), so a
  // later change of the client's dates shows in the revision log and as a change since sign-off. A
  // locked working is not written; the page says the period changed instead (periodChange).
  const wantedPeriod = activeSpan.partial ? activeSpan.label : undefined;
  const recordedPeriod = docs?.settings?.coveredPeriod;
  const started = sheets > 0;
  useEffect(() => {
    if (loading || !docs || readOnly || !started || wantedPeriod === recordedPeriod) return;
    update('settings', (s) => ({ ...s, coveredPeriod: wantedPeriod }), {
      action: wantedPeriod ? `Period covered: ${wantedPeriod}` : 'Period covered: the whole year',
    });
  }, [loading, docs, readOnly, started, wantedPeriod, recordedPeriod, update]);
  const periodChange = (locked || frozen) && isStaff && !loading && docs && started && wantedPeriod !== recordedPeriod
    ? { was: recordedPeriod ?? 'the whole year', now: wantedPeriod ?? 'the whole year' }
    : null;


  if (!docs || !workings) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-24 text-sm text-muted-foreground">
        {loading ? 'Loading the working…' : (
          <>
            <span>Could not load the working — check the connection and try again.</span>
            <Button variant="outline" size="sm" onClick={() => void reload()}>Retry</Button>
          </>
        )}
      </div>
    );
  }

  const value: WorkspaceValue = {
    client,
    financialYear,
    loading,
    docs,
    workings,
    update,
    justify,
    saveState,
    lastSavedAt,
    period,
    activeSpan,
    periodChange,
    locked,
    frozen,
    readOnly,
    canEditHsn,
    canEditReasons,
    canRemoveSetOff,
    reviewBlock,
    signedEdit,
    isStaff,
    canUnlock: canUnlockSheets(),
    setStatus,
    signoff,
    me,
    signoffState,
    refreshSignoff,
    canVerify,
    role,
    canEditSource,
    setOffs,
    drc03s,
    inputsReady,
    reloadPayables,
    refreshLive,
    liveReadAt,
    capitalGoods,
    updateCapitalGoods,
    capitalGoodsLoaded,
    filedG9,
    filedG9Loaded,
    reloadFiledG9,
    reload,
    flush,
    userName,
    interestDate,
    canSetInterestDate,
    setInterestDate,
    lastYearRows,
    frozenRow,
    reloadLastYearRows,
    canEditLastYear,
    setLastYearFigure,
    interestOverrides,
    canExcludeInterest,
    canAmendInterest,
    setInterestOverride,
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      <LiveEditNotices conflicts={conflictRows} who={[...new Set(clashes.map((c) => c.who).filter(Boolean))].join(' and ') || null} onKeep={keepClash} onTake={dropClash} unsaved={unsaved} onDismiss={() => setUnsaved(null)} />
    </Ctx.Provider>
  );
};

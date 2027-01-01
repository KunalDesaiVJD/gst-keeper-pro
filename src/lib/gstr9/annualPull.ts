// The one portal pull for GSTR-9 / 9C (docs/GSTR9_9C_WORKINGS.md §88): what it asks the portal for, in what order,
// what is not asked and why, and the result of every item in the same few words everywhere. Pure: the reads are
// annualPullLoad.ts, the screen AnnualPullProvider.tsx; checked by scripts/verify-annual-pull.mjs.
//
// Two rules no change here may loosen: a failure is never called "not filed", and nothing that is not there stops
// the rest (the extension's queue goes on and tries a failed month once more, 0.21.17).
import { compareVersions } from '@/lib/extensionVersion';
import { NOT_THERE_RE, PREPARING_RE, type HeldVerdict } from '@/lib/pullState';
import { periodNo, periodPlus } from './gstr3bDue';

/** The first extension (and Helper built on it) whose queue skips, retries and reads last year's filed return alone. */
export const ONE_PULL_VERSION = '0.21.17';
export const runsOnePull = (v: string | null): boolean => !!v && compareVersions(v, ONE_PULL_VERSION) >= 0;

export type PullKey =
  | 'calc' | 'status' | 'ownFiled' | 'ownPdf' | 'lastFiled' | 'lastPdf' | 'gstr3b' | 'cash' | 'credit'
  | 't8a' | 'gstr2b' | 'drc03' | 'refunds' | 'reversal' | 'rcm' | 'gstr1' | 'gstr1a';

/** In the order the portal is asked; GSTR-1 last, as the portal can take 20 minutes over its files. */
export const PULL_ORDER: PullKey[] = [
  'calc', 'status', 'ownFiled', 'ownPdf', 'lastFiled', 'lastPdf', 'gstr3b', 'cash', 'credit', 'gstr2b', 't8a',
  'drc03', 'refunds', 'reversal', 'rcm', 'gstr1', 'gstr1a',
];

const MODE: Record<PullKey, string> = {
  calc: 'gstr9_pull', status: 'annual_status_pull', ownFiled: 'gstr9_pull', ownPdf: 'annual_pdf_pull', lastFiled: 'gstr9_pull', lastPdf: 'annual_pdf_pull',
  gstr3b: 'gstr3b_pull', cash: 'cashledger', credit: 'creditledgertxn', t8a: 'gstr9_8a_pull', gstr2b: 'gstr2b_pull',
  drc03: 'drc03', refunds: 'refunds', reversal: 'revrclm_pull', rcm: 'rcmliab_pull', gstr1: 'gstr1_full_pull', gstr1a: 'gstr1a_pull',
};
const WANT: Partial<Record<PullKey, Record<string, unknown>>> = { ownFiled: { filedOnly: true }, lastFiled: { filedOnly: true }, t8a: { waitMinutes: 5 } };

/** What the working uses each for, said once under its name. */
const USE: Record<PullKey, string> = {
  calc: 'Tables 4 to 9 and 17 / 18 as the portal fills them',
  status: 'Filed or not, ARN and date',
  ownFiled: 'GSTR-9C 5Q, 7F, 9Q, 12E and 14S',
  ownPdf: 'The filed returns themselves, kept in Reports',
  lastFiled: 'Opening figures and last year\'s ITC',
  lastPdf: 'The filed returns themselves, kept in Reports',
  gstr3b: 'Duties & Taxes, RCM, Table 9 and interest',
  cash: 'Interest on Payables: the running cash balance',
  credit: 'Interest on Payables: the running credit balance',
  t8a: 'Table 8A document by document',
  gstr2b: '8A against GSTR-2B, and ITC taken next FY',
  drc03: 'Set-offs on Payables',
  refunds: 'GSTR-9 Table 15',
  reversal: 'ITC reversed and not yet re-claimed',
  rcm: 'RCM paid and its ITC',
  gstr1: 'Why GSTR-9 differs from GSTR-1, and next FY\'s amendments',
  gstr1a: 'Amendments made through GSTR-1A',
};

export interface PullInput {
  financialYear: string;
  /** Today in India, yyyy-mm-dd. */
  today: string;
  /** yyyy-mm-dd; the registration's own dates. "Inactive at hand" is about return filing only, so it plays no part (the firm, 19 Dec 2026). */
  registrationDate?: string | null;
  cancellationDate?: string | null;
  /** Quarter-end months filed by a quarterly filer, MM/YYYY: kept although the registration ended within the quarter. */
  quarterEnds?: string[];
  /** This FY's working is reviewed and locked: only then is its own filed return asked for. */
  locked: boolean;
}

export interface PullAsk {
  /** MM/YYYY (a year by its closing March), or '' for data the portal gives whole. */
  period: string;
  /** Why it is not asked; null when it is. */
  na: string | null;
}
export interface PullItem { key: PullKey; label: string; use: string; asks: PullAsk[] }

const ym = (iso: string) => Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));
const range = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let p = from; periodNo(p) <= periodNo(to); p = periodPlus(p, 1)) out.push(p);
  return out;
};
export const shiftFy = (fy: string, by: number): string => { const y = Number(fy.slice(0, 4)) + by; return `${y}-${String((y + 1) % 100).padStart(2, '0')}`; };
export const marchOf = (fy: string): string => `03/${Number(fy.slice(0, 4)) + 1}`;
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Everything the one pull reads for this client and year, in portal order, with what does not apply marked. */
export function pullItems(i: PullInput): PullItem[] {
  const y = Number(i.financialYear.slice(0, 4));
  const last = shiftFy(i.financialYear, -1);
  const now = ym(i.today);
  const day = Number(i.today.slice(8, 10));

  const outside = (p: string, close: boolean): string | null => {
    const n = periodNo(p);
    if (i.registrationDate && n < ym(i.registrationDate)) return `Before registration (${dmy(i.registrationDate)})`;
    if (i.cancellationDate && n > ym(i.cancellationDate)) {
      if (close && i.quarterEnds?.includes(p) && periodNo(periodPlus(p, -2)) <= ym(i.cancellationDate)) return null;
      return `After the registration was cancelled (${dmy(i.cancellationDate)})`;
    }
    return null;
  };
  /** A monthly return: filed after its month ends. */
  const monthly = (ps: string[]): PullAsk[] => ps.map((p) => ({ period: p, na: outside(p, true) ?? (periodNo(p) >= now ? 'Not due yet' : null) }));
  /** A ledger runs on after the last return, and the running month is part of it. */
  const ledger = (ps: string[]): PullAsk[] => ps.map((p) => ({ period: p, na: outside(p, false) ?? (periodNo(p) > now ? 'Not due yet' : null) }));
  const yearly = (fy: string, from = 0, why = ''): PullAsk[] => {
    const march = marchOf(fy);
    const start = Number(fy.slice(0, 4)) * 100 + 4;
    const na = i.registrationDate && periodNo(march) < ym(i.registrationDate) ? `Before registration (${dmy(i.registrationDate)})`
      : i.cancellationDate && ym(i.cancellationDate) < start ? `After the registration was cancelled (${dmy(i.cancellationDate)})`
      : Number(fy.slice(0, 4)) < from ? why
      : periodNo(march) >= now ? 'The year is not over yet' : null;
    return [{ period: march, na }];
  };

  const fyMonths = range(`04/${y}`, `03/${y + 1}`);
  const nextMonths = range(`04/${y + 1}`, `11/${y + 1}`);
  // As interestLoad.ts reads them: the March before the FY to now, at most the September after the next FY.
  const end = Math.min(now, (y + 2) * 100 + 9);
  const interest = range(`03/${y}`, `${String(end % 100).padStart(2, '0')}/${Math.floor(end / 100)}`);
  const beforeJuly24 = (a: PullAsk): PullAsk => (a.na || periodNo(a.period) >= 202407 ? a : { ...a, na: 'GSTR-1A began in July 2024' });
  // A month's GSTR-2B is made on the 14th of the next month.
  const made2b = (a: PullAsk): PullAsk => (a.na || periodNo(periodPlus(a.period, 1)) < now || day >= 14 ? a : { ...a, na: 'Made by the portal on the 14th' });

  const asks: Partial<Record<PullKey, [string, PullAsk[]]>> = {
    calc: [`GSTR-9 system computed, with HSN, FY ${i.financialYear}`, yearly(i.financialYear)],
    status: ['Filed status of GSTR-9 and GSTR-9C', [...yearly(last), ...yearly(i.financialYear)]],
    lastFiled: [`Last year's filed GSTR-9, FY ${last}`, yearly(last)],
    lastPdf: [`Last year's filed GSTR-9 and GSTR-9C PDFs, FY ${last}`, yearly(last)],
    gstr3b: ['GSTR-3B', monthly(interest)],
    cash: ['Electronic cash ledger', ledger(interest)],
    credit: ['Electronic credit ledger', ledger(interest)],
    gstr2b: ['GSTR-2B', monthly([...fyMonths, ...nextMonths]).map(made2b)],
    t8a: [`GSTR-9 Table 8A documents, FY ${i.financialYear}`, yearly(i.financialYear)],
    drc03: ['DRC-03', [{ period: '', na: null }]],
    refunds: ['Refund applications', [{ period: '', na: null }]],
    reversal: ['ITC reversal and re-claim statement', yearly(i.financialYear, 2023, 'The statement began in August 2023')],
    rcm: ['RCM liability / ITC statement', yearly(i.financialYear, 2024, 'The statement began in August 2024')],
    gstr1: ['GSTR-1', monthly([...fyMonths, ...nextMonths])],
    gstr1a: ['GSTR-1A', monthly(fyMonths).map(beforeJuly24)],
  };
  if (i.locked) {
    asks.ownFiled = [`This year's filed GSTR-9, FY ${i.financialYear}`, yearly(i.financialYear)];
    asks.ownPdf = [`This year's filed GSTR-9 and GSTR-9C PDFs, FY ${i.financialYear}`, yearly(i.financialYear)];
  }
  return PULL_ORDER.flatMap((key) => (asks[key] ? [{ key, label: asks[key]![0], use: USE[key], asks: asks[key]![1] }] : []));
}

// ───────────────────────── What is held, and each result ─────────────────────────

export type PullResult = 'saved' | 'not_filed' | 'not_generated' | 'not_applicable' | 'failed' | 'waiting' | 'not_asked';
export const RESULT_WORDS: Record<PullResult, string> = {
  saved: 'Saved', not_filed: 'Skipped: not filed', not_generated: 'Skipped: not generated', not_applicable: 'Not applicable',
  failed: 'Failed', waiting: 'Waiting for the portal', not_asked: 'Not pulled yet',
};

export interface PullHeld {
  result: Exclude<PullResult, 'not_applicable' | 'waiting'> | 'waiting';
  /** The pull the figures held came from. */
  pulledAt: string | null;
  /** The last try, whatever it brought. */
  triedAt: string | null;
  note: string | null;
  /** Figures are held, but not whole or from an earlier pull: asked again. */
  part?: boolean;
}
/** Key `${item}|${period}`. */
export type HeldMap = Map<string, PullHeld>;
export const heldKey = (key: PullKey, period: string) => `${key}|${period}`;

const later = (a: string | null, b: string | null): string | null => (a && (!b || Date.parse(a) > Date.parse(b)) ? a : b);

/** A held row's verdict (pullState.ts) in the words of this pull. `status` is the row's own. */
export function heldFrom(v: HeldVerdict, status: string | null | undefined, kind: 'return' | 'generated' = 'return'): PullHeld {
  const s = (status ?? '').trim();
  const triedAt = later(v.triedAt, v.pulledAt);
  if (v.state === 'complete') return { result: 'saved', pulledAt: v.pulledAt, triedAt, note: v.reason };
  if (v.state === 'incomplete') return { result: 'saved', pulledAt: v.pulledAt, triedAt, note: v.reason, part: true };
  if (v.state === 'failed') return { result: 'failed', pulledAt: null, triedAt, note: v.reason };
  if (/^(PENDING|REQUESTED)/i.test(s) || PREPARING_RE.test(s)) return { result: 'waiting', pulledAt: null, triedAt, note: 'The portal is still preparing the file.' };
  if (/^NOT GENERATED/i.test(s) || (kind === 'generated' && NOT_THERE_RE.test(s))) return { result: 'not_generated', pulledAt: null, triedAt, note: v.reason };
  if (NOT_THERE_RE.test(s) || /^No GSTR-1A filed/i.test(s)) return { result: 'not_filed', pulledAt: null, triedAt, note: v.reason };
  return { result: 'not_asked', pulledAt: null, triedAt, note: v.reason };
}

export interface AnnualRow {
  return_type: string; period_month: string; status: string | null; arn: string | null;
  pulled_at: string | null; updated_at: string | null; last_error?: string | null; last_error_at?: string | null;
  pdf_url?: string | null; note?: string | null;
}

/** The year rows of one FY (status, figures, PDFs), each read by its own wording in content.js. */
export function heldAnnual(key: PullKey, rows: AnnualRow[]): PullHeld | null {
  const row = (t: string) => rows.find((r) => r.return_type === t) ?? null;
  const at = (r: AnnualRow) => r.pulled_at ?? r.updated_at;
  const clip = (s: string) => s.replace(/^(PULL|PDF) FAILED:\s*/i, '').split(' · ')[0].slice(0, 200);
  const g9 = row('GSTR9_STATUS');
  const notFiled = (r: AnnualRow | null) => !!r && /^not filed/i.test((r.status ?? '').trim());

  if (key === 'calc') {
    const r = row('GSTR9_CALC');
    if (!r) return null;
    const s = (r.status ?? '').trim();
    if (/^PULL FAILED/i.test(s)) return { result: 'failed', pulledAt: null, triedAt: r.updated_at, note: clip(s) };
    if (/not yet available on the portal/i.test(s)) return { result: 'not_generated', pulledAt: null, triedAt: at(r), note: 'The portal has not computed Tables 4 to 6 of this year yet.' };
    return { result: 'saved', pulledAt: at(r), triedAt: r.updated_at, note: null };
  }
  if (key === 'status') {
    const two = [g9, row('GSTR9C_STATUS')].filter((r): r is AnnualRow => !!r);
    if (!two.length) return null;
    const bad = two.find((r) => /^PULL FAILED/i.test((r.status ?? '').trim()));
    const triedAt = two.reduce<string | null>((a, r) => later(r.updated_at, a), null);
    if (bad) return { result: 'failed', pulledAt: null, triedAt, note: clip(bad.status ?? '') };
    const say = (r: AnnualRow) => `${r.return_type === 'GSTR9_STATUS' ? 'GSTR-9' : 'GSTR-9C'} ${/^filed/i.test(r.status ?? '') ? 'filed' : notFiled(r) ? 'not filed' : (r.status ?? '')}`;
    return { result: 'saved', pulledAt: at(two[0]), triedAt, note: two.map(say).join(', ') };
  }
  if (key === 'lastFiled' || key === 'ownFiled') {
    const r = row('GSTR9_FILED');
    const s = (r?.status ?? '').trim();
    if (r && r.pulled_at && !/^PULL FAILED/i.test(s)) {
      const newerFail = r.last_error && r.last_error_at && Date.parse(r.last_error_at) > Date.parse(r.pulled_at);
      return { result: 'saved', pulledAt: r.pulled_at, triedAt: later(r.last_error_at ?? null, r.pulled_at), note: newerFail ? `A later pull failed (${clip(r.last_error!)}); the figures are from the earlier one.` : null, part: !!newerFail };
    }
    // The portal's own "not filed", when it is the last word; a failure after it is a failure.
    if (notFiled(g9) && !(r && /^PULL FAILED/i.test(s) && Date.parse(r.updated_at ?? '') > Date.parse(at(g9!) ?? ''))) return { result: 'not_filed', pulledAt: null, triedAt: at(g9!), note: null };
    return r ? { result: 'failed', pulledAt: null, triedAt: r.updated_at, note: clip(s) || 'No answer from the portal' } : null;
  }
  if (key === 'lastPdf' || key === 'ownPdf') {
    const two = ['GSTR9_PDF', 'GSTR9C_PDF'].map(row);
    if (!two[0] && !two[1]) return null;
    const name = (k: number) => (k ? 'GSTR-9C' : 'GSTR-9');
    const of = two.map((r) => (r?.pdf_url ? 'saved' : r && /^NOT FILED/i.test((r.status ?? '').trim()) ? 'not_filed' : 'failed'));
    const triedAt = two.reduce<string | null>((a, r) => later(r?.updated_at ?? null, a), null);
    const note = of.map((o, k) => `${name(k)} ${o === 'saved' ? 'saved' : o === 'not_filed' ? 'not filed' : `not saved (${clip(two[k]?.status ?? '') || 'not read'})`}`).join(', ');
    if (of.includes('failed')) return { result: 'failed', pulledAt: null, triedAt, note };
    if (!of.includes('saved')) return { result: 'not_filed', pulledAt: null, triedAt, note: null };
    return { result: 'saved', pulledAt: two.reduce<string | null>((a, r) => later(r?.pdf_url ? at(r) : null, a), null), triedAt, note };
  }
  return null;
}

// ───────────────────────── What to fetch ─────────────────────────

const DAY = 86_400_000;
/** Data the portal goes on changing: held, but asked again after this many days. */
const STALE_DAYS: Partial<Record<PullKey, number>> = { calc: 30, t8a: 30, drc03: 7, refunds: 7, reversal: 30, rcm: 30 };
const LEDGERS: PullKey[] = ['cash', 'credit'];

/** Why what is held is asked again although it came whole; null when it stands. */
export function whyAgain(key: PullKey, period: string, h: PullHeld, nowMs: number): string | null {
  if (h.result !== 'saved') return null;
  if (h.part) return h.note ?? 'Not whole';
  const at = Date.parse(h.pulledAt ?? '') || 0;
  if (key === 'status') return /not filed/.test(h.note ?? '') && nowMs - at > DAY ? 'Not filed when last read' : null;
  if (LEDGERS.includes(key) && period) {
    // A month's ledger is whole only when it was read after the month ended (Indian time).
    const nextPeriod = periodNo(periodPlus(period, 1));
    if (at < Date.UTC(Math.floor(nextPeriod / 100), (nextPeriod % 100) - 1, 1) - 330 * 60_000) return 'Read before the month ended';
  }
  const days = STALE_DAYS[key];
  return days && nowMs - at > days * DAY ? `Read more than ${days} days ago` : null;
}

export interface PullCell extends PullAsk { held: PullHeld | null; /** Why it is to be fetched in "what is missing"; null when it stands. */ need: string | null }
export interface PullLine extends Omit<PullItem, 'asks'> { cells: PullCell[] }

export const pullLines = (items: PullItem[], held: HeldMap, nowMs: number): PullLine[] => items.map(({ asks, ...i }) => ({
  ...i,
  cells: asks.map((a): PullCell => {
    const h = held.get(heldKey(i.key, a.period)) ?? null;
    const need = a.na ? null : !h || h.result === 'not_asked' ? 'Not pulled yet' : h.result === 'saved' ? whyAgain(i.key, a.period, h, nowMs) : RESULT_WORDS[h.result].replace(/^Skipped: n/, 'N');
    return { ...a, held: h, need };
  }),
}));

export type PullChoice = { kind: 'missing' } | { kind: 'all' } | { kind: 'pick'; keys: PullKey[] };
export interface PullJobOut { key: PullKey; mode: string; period_months: string[]; label: string; want?: Record<string, unknown> }

/** The jobs of a choice. "Selected" fetches what is missing of each ticked item, or all of it when nothing is missing. */
export function pullJobs(lines: PullLine[], choice: PullChoice): PullJobOut[] {
  const jobs = lines.flatMap((l): PullJobOut[] => {
    if (choice.kind === 'pick' && !choice.keys.includes(l.key)) return [];
    const can = l.cells.filter((c) => !c.na);
    const need = can.filter((c) => c.need);
    const cells = choice.kind === 'missing' ? need : choice.kind === 'all' || !need.length ? can : need;
    if (!cells.length) return [];
    const ps = cells.map((c) => c.period).filter(Boolean);
    return [{ key: l.key, mode: MODE[l.key], period_months: ps, label: ps.length > 1 && l.key !== 'status' ? `${l.label} (${ps.length} months)` : l.label, ...(WANT[l.key] ? { want: WANT[l.key] } : {}) }];
  });
  // The system-computed pull of a locked year reads its filed return too: not asked twice.
  return jobs.some((j) => j.key === 'calc') ? jobs.filter((j) => j.key !== 'ownFiled') : jobs;
}

/** What the page hands the extension: the first job, the rest queued behind it in the same portal login. */
export function pullPayload(jobs: PullJobOut[]) {
  const [first, ...rest] = jobs.map(({ key: _k, ...j }) => j);
  return {
    ...first, ...(first.period_months.length ? { period_month: first.period_months[0] } : {}), retry: true, queue: rest,
  };
}

// ───────────────────────── The run and its record ─────────────────────────

export interface RunCell { period: string; result: PullResult; note: string | null; at: string | null; /** Asked in this run (the rest were held or do not apply). */ asked?: boolean }
export interface RunItem { key: PullKey; label: string; cells: RunCell[] }
/** One job as the extension reports it: done, failed, or not run (refused login, closed tab). */
export interface JobState { state: 'waiting' | 'running' | 'done' | 'failed' | 'not_run'; note?: string | null }

/**
 * The result of every item asked, from what is held now and what the extension said of each job. A cell counts only
 * when the portal was tried for it since the run began; until then it is waiting, and once the run is over without a
 * word of it, it is a failure, never "not filed".
 */
export function runItems(jobs: PullJobOut[], lines: PullLine[], sinceMs: number, states: Record<string, JobState | undefined>, over: boolean): RunItem[] {
  const ownWithCalc = jobs.some((j) => j.key === 'calc') && lines.some((l) => l.key === 'ownFiled');
  const keys: Array<{ key: PullKey; periods: string[]; job: PullKey }> = jobs.map((j) => ({ key: j.key, periods: j.period_months, job: j.key }));
  if (ownWithCalc) keys.push({ key: 'ownFiled', periods: lines.find((l) => l.key === 'ownFiled')!.cells.filter((c) => !c.na).map((c) => c.period), job: 'calc' });
  return lines.flatMap((l): RunItem[] => {
    const k = keys.find((x) => x.key === l.key);
    if (!k) return [];
    const st = states[k.job];
    const ended = over || st?.state === 'done' || st?.state === 'failed' || st?.state === 'not_run';
    return [{
      key: l.key, label: l.label,
      cells: l.cells.map((c): RunCell => {
        if (c.na) return { period: c.period, result: 'not_applicable', note: c.na, at: null };
        if (c.period ? !k.periods.includes(c.period) : false) return { period: c.period, result: c.held?.result === 'saved' ? 'saved' : 'not_asked', note: c.held?.result === 'saved' ? 'Held already, not asked again' : null, at: c.held?.pulledAt ?? null };
        const h = c.held;
        const fresh = !!h?.triedAt && Date.parse(h.triedAt) >= sinceMs;
        if (!h || !fresh || h.result === 'not_asked') {
          if (!ended) return { period: c.period, result: 'waiting', note: null, at: null, asked: true };
          // Nothing to list is an answer too: a job that ended well and left no row for a list the portal gives whole.
          if (st?.state === 'done' && !c.period) return { period: '', result: 'saved', note: 'Nothing on the portal', at: null, asked: true };
          return { period: c.period, result: 'failed', note: st?.note || (st?.state === 'not_run' ? 'The pull stopped before this was asked.' : 'The portal gave no answer.'), at: null, asked: true };
        }
        // Figures of an earlier pull kept over a failed one: the run itself failed for it.
        if (h.result === 'saved' && h.part && h.pulledAt && Date.parse(h.pulledAt) < sinceMs) return { period: c.period, result: 'failed', note: h.note, at: h.triedAt, asked: true };
        return { period: c.period, result: h.result, note: h.note, at: h.pulledAt ?? h.triedAt, asked: true };
      }),
    }];
  });
}

/** The jobs of a recorded run, to go on following it after the page was closed and opened again. */
export const jobsOfRun = (items: RunItem[]): PullJobOut[] => items.flatMap((i) => {
  const ps = i.cells.filter((c) => c.asked).map((c) => c.period);
  return ps.length ? [{ key: i.key, mode: MODE[i.key], period_months: ps.filter(Boolean), label: i.label }] : [];
});

// ───────────────────────── In words ─────────────────────────

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodLabel = (p: string): string => (p ? `${MON[Number(p.slice(0, 2)) - 1]} ${p.slice(3)}` : '');
/** '04/2025, 05/2025, 07/2025' → 'Apr 2025 to May 2025, Jul 2025'. */
export function periodsLabel(ps: string[]): string {
  const s = ps.filter(Boolean).sort((a, b) => periodNo(a) - periodNo(b));
  const runs: string[][] = [];
  for (const p of s) { const r = runs[runs.length - 1]; if (r && periodPlus(r[r.length - 1], 1) === p) r.push(p); else runs.push([p]); }
  return runs.map((r) => (r.length > 1 ? `${periodLabel(r[0])} to ${periodLabel(r[r.length - 1])}` : periodLabel(r[0]))).join(', ');
}
const YEARLY: PullKey[] = ['calc', 'status', 'ownFiled', 'ownPdf', 'lastFiled', 'lastPdf', 't8a', 'reversal', 'rcm'];
/** What is held of a line, and when it was last pulled. */
export function heldWords(l: PullLine): { text: string; at: string | null; whole: boolean } {
  const can = l.cells.filter((c) => !c.na);
  if (!can.length) return { text: [...new Set(l.cells.map((c) => c.na))][0] ?? 'Not applicable', at: null, whole: true };
  const got = can.filter((c) => c.held?.result === 'saved');
  const at = got.reduce<string | null>((a, c) => later(c.held!.pulledAt, a), null);
  const notes = [...new Set(can.flatMap((c) => (c.held && c.held.result !== 'not_asked' && (c.held.result !== 'saved' || YEARLY.includes(l.key)) ? [c.held.result === 'saved' ? c.held.note : RESULT_WORDS[c.held.result]] : [])).filter(Boolean))];
  const one = YEARLY.includes(l.key) || can.length === 1;
  const text = one ? notes[0] ?? (got.length ? 'Held' : 'Not pulled yet') : `${got.length} of ${can.length} months held`;
  return { text: String(text), at, whole: !can.some((c) => c.need) };
}
/** The cells of a line grouped by one word each, for the details of a line and of a result. */
export function grouped<T>(cells: Array<{ period: string } & T>, word: (c: { period: string } & T) => string | null): Array<{ word: string; periods: string }> {
  const m = new Map<string, string[]>();
  for (const c of cells) { const w = word(c); if (w) m.set(w, [...(m.get(w) ?? []), c.period]); }
  return [...m].map(([w, ps]) => ({ word: w, periods: periodsLabel(ps) }));
}
export const resultWord = (c: RunCell): string => `${RESULT_WORDS[c.result]}${c.note && c.result !== 'saved' ? `: ${c.note.replace(/\.$/, '')}` : ''}`;

export interface RunTally { saved: number; skipped: number; notApplicable: number; failed: number; waiting: number }
export function tally(items: RunItem[]): RunTally {
  const t: RunTally = { saved: 0, skipped: 0, notApplicable: 0, failed: 0, waiting: 0 };
  for (const c of items.flatMap((i) => i.cells)) {
    if (c.result === 'saved') t.saved += 1;
    else if (c.result === 'not_filed' || c.result === 'not_generated') t.skipped += 1;
    else if (c.result === 'not_applicable') t.notApplicable += 1;
    else if (c.result === 'failed') t.failed += 1;
    else if (c.result === 'waiting') t.waiting += 1;
  }
  return t;
}
export const tallyWords = (t: RunTally): string => [
  `${t.saved} saved`, t.skipped ? `${t.skipped} skipped (not filed or not generated)` : '', t.failed ? `${t.failed} failed` : '', t.waiting ? `${t.waiting} waiting` : '',
].filter(Boolean).join(', ');

/** The items a "Fetch what is left" takes: those with a failed or waiting cell. */
export const leftOf = (items: RunItem[]): PullKey[] => items.filter((i) => i.cells.some((c) => c.result === 'failed' || c.result === 'waiting')).map((i) => i.key);

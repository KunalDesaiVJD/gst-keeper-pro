// What the workspace's screens show from outside the working's own sheets, read once for an export (docs §65).
// Each read stands alone: one that fails leaves its part undefined and its paper says so, the file still goes out.
// Nothing here calls the AI: Help and the ITC table are the last kept answers.
import { supabase } from '@/integrations/supabase/client';
import type { StepKey, Workings } from '@/lib/gstr9/engine';
import type { AnnualReturnDocs } from '@/lib/gstr9/types';
import { STEP_PAPERS, type PaperExtras } from '@/lib/gstr9/export/model';
import {
  loadAsFiledGstr3b, loadBridgeReturns, loadGstr9Calc, loadInterestDate, type AnnualReturnPeriod,
} from '@/lib/gstr9/store';
import type { SignoffState } from '@/lib/gstr9/signoffFlow';
import type { ChangeLogEntry } from '@/lib/gstr9/audit';
import type { Drc03Filing, SetOff } from '@/lib/gstr9/payables';
import { anySignedEdit, signedEditsOf, signedEditsWords } from '@/lib/gstr9/afterSignoff';
import { loadBuilderChain } from '@/lib/gstr9/builderAdvancesData';
import { loadT15Sources, t15From } from '@/lib/gstr9/t15PortalLoad';
import { loadAnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import { loadLiveException } from '@/lib/gstr9/filingLockApi';
import { loadHelp } from '@/lib/gstr9/helpApi';
import { buildHelp, setAside } from '@/lib/gstr9/help';
import { withAnswers } from '@/lib/gstr9/helpAnswers';
import { helpItems } from '@/lib/gstr9/helpCase';
import { buildItcCase, remarkPrint, type Next3b } from '@/lib/gstr9/itcCase';
import { loadNext3b } from '@/lib/gstr9/itcCaseApi';
import { loadDraft } from '@/lib/gstr9/books/draftStore';
import { loadBooksLedgers, loadBooksState } from '@/lib/gstr9/books/booksStore';
import { lastYearView } from '@/lib/gstr9/lastYear';
import { loadLastYear, loadLastYearRows } from '@/lib/gstr9/lastYearLoad';
import { pullItems, pullLines } from '@/lib/gstr9/annualPull';
import { loadHeld, loadRuns } from '@/lib/gstr9/annualPullLoad';
import { periodsForFY } from '@/lib/gstr9/portalParser';
import { todayIST } from '@/lib/gstr9/filedStatus';
import { FY_MONTHS } from '@/lib/gstr9/types';
import { loadPapers } from '@/lib/gstr9/papers/papersStore';
import { readPortalHsn } from '@/lib/gstr9/portalHsn';
import { newId } from '@/lib/gstr9/defaults';
import { STEP_META, stepOff, stepStatuses } from '../overview/steps';
import { itcFigures } from '../reco/figureSources';
import { bridgeOf } from '../portal/usePortalBridge';
import { loadCarriedEffects } from '../remarks/useRemarkEffects';
import { loadRcmCarried } from '../rcm/useRcmCarried';

export interface ExtrasFor {
  client: { id: string; name: string; gstin: string; regular_sub_type?: string | null; registration_date?: string | null; registration_cancellation_date?: string | null };
  financialYear: string;
  docs: AnnualReturnDocs;
  workings: Workings;
  period: AnnualReturnPeriod | null;
  steps?: StepKey[];
  isStaff: boolean;
  signoff: SignoffState;
  changeLog: ChangeLogEntry[];
  setOffs: SetOff[];
  drc03s: Drc03Filing[];
}

const quiet = <T,>(on: boolean, read: () => Promise<T>): Promise<T | undefined> =>
  (on ? read().catch((e: unknown) => { console.warn('[annual return export] a part was not read:', e); return undefined; }) : Promise.resolve(undefined));

export async function loadPaperExtras(a: ExtrasFor): Promise<PaperExtras> {
  const { client, financialYear: fy, docs, workings, isStaff } = a;
  const wanted = a.steps?.length ? new Set(a.steps.flatMap((k) => STEP_PAPERS[k] ?? [])) : null;
  const want = (...refs: string[]) => !wanted || refs.some((r) => wanted.has(r));

  const hsn = quiet(want('A3', 'D1A', 'A5'), async () => {
    const { data, error } = await supabase.rpc('gst_hsn_required' as never, { p_client_id: client.id, p_financial_year: fy } as never);
    return error ? true : data !== false;
  });
  const asFiled = quiet(want('B6', 'A5'), () => loadAsFiledGstr3b(client.id, fy));
  const next = quiet(want('C2') || (isStaff && want('A5')), () => loadNext3b(client.id, fy));
  const caseOf = (next3b: Next3b[]) => buildItcCase({ docs, workings, setOffs: a.setOffs, next3b, leadDocs: [], financialYear: fy });
  const [figures, bridge, carried, rcm, onRecord, chain, t15, filings, exception, interestDate, hsnRequired, help, books, papers, draft, lastYear, pulled] = await Promise.all([
    quiet(want('C2'), async () => [...itcFigures({ docs, workings, itcCase: caseOf((await next) ?? []) }).values()].flatMap((f) => (f.calc ? [{ title: f.title, value: f.value, says: f.calc.says, parts: f.calc.parts.map(({ label, sign, value }) => ({ label, sign, value })) }] : []))),
    quiet(want('B7'), async () => { const held = await loadBridgeReturns(client.id, fy); return held.g1.length ? bridgeOf(fy, docs.portal, held) : null; }),
    quiet(want('C4'), () => loadCarriedEffects(client.id, fy, workings.ctx)),
    quiet(want('B5'), () => loadRcmCarried(client, fy)),
    asFiled,
    quiet(want('D2A') && !!workings.gstr9c.builderAdv, () => loadBuilderChain(client.id)),
    quiet(want('D1A'), async () => t15From(await loadT15Sources(client.id), fy, docs.gstr9.t15Portal?.basis ?? 'in_fy')),
    quiet(want('A4'), async () => { const f = (await loadAnnualFilings(fy, client.id)).get(client.id); return f ? { g9: f.g9, g9c: f.g9c } : null; }),
    quiet(isStaff && want('A4'), () => loadLiveException(client.id, fy)),
    quiet(want('E1'), () => loadInterestDate(client.id, fy)),
    hsn,
    quiet(isStaff && want('A5'), async (): Promise<PaperExtras['help']> => {
      const [kept, next3b, calc, pulled3b, required] = await Promise.all([loadHelp(client.id, fy), next, loadGstr9Calc(client.id, fy).catch(() => null), asFiled, hsn]);
      const read = calc ? readPortalHsn(calc.summary, 't17', newId) : null;
      const itc = next3b ? caseOf(next3b) : null;
      const answers = docs.selfcheck?.remarkAnswers;
      // As the step's own list (HelpProvider): what is wrong, not one the preparer kept with a reason.
      const remarkFloors = itc?.remarks.flatMap((r) => (r.floor && answers?.[r.id]?.of !== remarkPrint(r) ? [{ id: r.id, label: r.label, why: `${r.floor.why} ${r.floor.fix}`.trim() }] : []));
      const plain = buildHelp({ docs, workings, portalHsn: read?.read ? { read, pulledAt: calc!.updatedAt } : null, hsnRequired: required ?? true, remarkFloors });
      const findings = withAnswers({ docs, workings, next3b: next3b ?? null, drc03s: a.drc03s, setOffs: a.setOffs, pulled3b: pulled3b ?? null }, plain);
      const all = helpItems(docs, findings, kept.saved?.answer ?? null, !!workings.ctx.no9c);
      return {
        items: all.filter((i) => !setAside(i, kept.marks)),
        aside: all.flatMap((item) => { const mark = setAside(item, kept.marks); return mark ? [{ item, mark }] : []; }),
        summary: kept.saved?.answer.summary ?? '', by: kept.saved?.by ?? null, at: kept.saved?.at ?? null,
      };
    }),
    quiet(want('B8'), async () => { const read = (await loadBooksState(client.id, fy))?.read; return read ? { read, ledgers: await loadBooksLedgers(read.id) } : null; }),
    quiet(want('B9'), () => loadPapers(client.id, fy)),
    quiet(want('B10'), () => loadDraft(client.id, fy)),
    quiet(isStaff && want('B11'), async (): Promise<PaperExtras['lastYear']> => {
      const isBuilder = client.regular_sub_type === 'Builder';
      const [s, rows] = await Promise.all([loadLastYear(client, fy, workings.ctx, { isBuilder, no9c: !!workings.ctx.no9c }), loadLastYearRows(client.id, fy)]);
      const says = (r: { arn: string | null } | null, why: string) => (r ? `Filed return read${r.arn ? `, ARN ${r.arn}` : ''}` : why);
      return { lastFy: s.lastFy, g9: says(s.g9, s.g9Why), c9: says(s.c9, s.c9Why), ...lastYearView({ financialYear: fy, docs, workings, isBuilder, sources: s, rows, drc03s: a.drc03s }) };
    }),
    quiet(isStaff && want('B12'), async (): Promise<PaperExtras['pulled']> => {
      const ps = periodsForFY(fy);
      const items = pullItems({
        financialYear: fy, today: todayIST(), locked: a.signoff.locked !== null, registrationDate: client.registration_date, cancellationDate: client.registration_cancellation_date,
        quarterEnds: (workings.ctx.quarterlyEnds ?? []).map((m) => ps[FY_MONTHS.indexOf(m)]),
      });
      const [held, runs] = await Promise.all([loadHeld(client.id, fy, items), loadRuns(client.id, fy, 1)]);
      return { lines: pullLines(items, held, Date.now()), last: runs[0] ? { at: runs[0].startedAt, by: runs[0].byName, filled: runs[0].filled, kept: runs[0].kept } : null };
    }),
  ]);

  const st = stepStatuses(docs, workings, a.period);
  const since = (a.signoff.locked ?? a.signoff.verified ?? a.signoff.prepared)?.at;
  const edits = since ? signedEditsOf(a.changeLog.filter((e) => Date.parse(e.changedAt) > Date.parse(since)), { t17: docs.gstr9.t17 ?? [], t18: docs.gstr9.t18 ?? [] }) : null;
  return {
    steps: STEP_META.filter((s) => !stepOff(s.key, workings.ctx.no9c) && (isStaff || s.key !== 'help')).map((s) => ({ key: s.key, label: st[s.key].label, tone: st[s.key].tone, detail: st[s.key].detail ?? '' })),
    itcFigures: figures, bridge, carried, rcmCarried: rcm?.list, onRecord, builderChain: chain, t15, filings, exception, interestDate, hsnRequired, help, books, papers, draft, lastYear, pulled,
    ...(edits && anySignedEdit(edits) ? { signedEdits: signedEditsWords(edits) } : {}),
  };
}

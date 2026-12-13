import { supabase } from '@/integrations/supabase/client';
import { fetchFiledFigures } from './itcAutoLink';
import { pushTolerance } from './policies';

// Mirrors the "DIFFERENCE" figure on the Suspended Reco page
// (src/pages/SuspendedRecoPage.tsx) — same source tables, same formula, same
// Rs.10 tolerance. Kept here so the GSTR-3B push validation can read the
// live figure without re-deriving it independently; if that page's formula
// changes, update both.

export interface RecoDiffResult {
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

const getMonthPatterns = (monthStr: string) => {
  const [monthNum, year] = monthStr.split('/');
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthName = monthNames[parseInt(monthNum) - 1] || '';
  const yearShort = year?.slice(-2) || '';
  const yearSingle = year?.slice(-1) || '';
  return { monthName, yearShort, yearSingle, fullYear: year || '' };
};

const monthMatchesFn = (storedMonth: string | null, patterns: ReturnType<typeof getMonthPatterns>): boolean => {
  if (!storedMonth) return false;
  const stored = storedMonth.toLowerCase().trim();
  const { monthName, yearShort, yearSingle, fullYear } = patterns;
  const hasMonth = stored.includes(monthName);
  const hasYear = stored.includes(yearShort) || stored.includes(yearSingle) || stored.includes(fullYear);
  return hasMonth && hasYear;
};

const normalizeZero = (num: number): number => {
  if (Object.is(num, -0)) return 0;
  const rounded = Math.round(num * 100) / 100;
  if (rounded === 0 || Object.is(rounded, -0)) return 0;
  return rounded;
};

// Rs.10 rounding tolerance applies from Jun-26 (06/2026) onward, same cutoff
// as the Suspended Reco page's opening-balance flow change.
const NEW_FLOW_FROM = 202606;

// Every read of the push gate fails closed (docs §13): a read that errors
// throws with the table named, and runPushRecoCheck blocks Push with it,
// never working from zeros that look like a real difference (or tally).
function readOrThrow<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Could not read ${what}: ${res.error.message}`);
  return res.data;
}

/**
 * The reads of the Suspended Reco page (SuspendedRecoPage fetchData), each
 * failing closed with the read named: the page then shows the reason and
 * refuses Save, Upload, Not Applicable and Override, never saving zeros over
 * an uploaded opening or a Current Total without 4B(2)(i) and 5.4 (docs §13).
 */
type Heads = { cgst: number; sgst: number; igst: number };

/**
 * A No-ITC promoter (Builder + builder_itc_type NO_ITC): its GSTR-3B reverses
 * all of 4A at 4B(1) and carries no 4B(2), so Suspended Reco reads its current
 * total from ITC Summary alone and lets the books closing be typed
 * (20261117100000, docs/2B_RECONCILIATION_FLOW.md §8). The flags, never the name.
 */
export const isNoItcPromoter = (c: { regular_sub_type?: string | null; builder_itc_type?: string | null } | null | undefined): boolean =>
  !!c && c.regular_sub_type === 'Builder' && c.builder_itc_type === 'NO_ITC';

/**
 * The No-ITC promoter's current total: ITC Summary's own
 * (4B(2)(i) + 4B(2)(ii)) − (5.4 + 5.5 + 4(D) 1.2), never the Not in 2B list's
 * reversal and reclaim months. Mirrors suspended_reco_difference (20261117100000).
 */
export function noItcCurrentTotal(itcData: unknown): Heads {
  const itc = (itcData ?? {}) as { section4A?: any[]; section4B?: any[]; section4D?: any[] };
  const h = (r: any): Heads => ({ cgst: Number(r?.cgst) || 0, sgst: Number(r?.sgst) || 0, igst: Number(r?.igst) || 0 });
  const b = itc.section4B || [];
  const r4i = h(b.find((r: any) => r.srNo === '(i)' || r.srNo === '4(B)(2)(i)'));
  const r4ii = h(b.find((r: any) => r.srNo === '(ii)' || r.srNo === '4(B)(2)(ii)' || (r.particular && r.particular.includes('ITC Reversal for previous months'))));
  const r54 = h((itc.section4A || []).find((r: any) => r.srNo === '5.4'));
  const r55 = h((itc.section4A || []).find((r: any) => r.srNo === '5.5'));
  const r4d12 = h((itc.section4D || []).find((r: any) => r.srNo === '1.2'));
  const f = (k: keyof Heads) => r4i[k] + r4ii[k] - r54[k] - r55[k] - r4d12[k];
  return { cgst: f('cgst'), sgst: f('sgst'), igst: f('igst') };
}

/** The books closing typed for a No-ITC promoter, or null when none is typed. */
export function typedBooks(row: Record<string, unknown> | null | undefined): Heads | null {
  if (!row || (row.books_cgst == null && row.books_sgst == null && row.books_igst == null)) return null;
  return { cgst: Number(row.books_cgst) || 0, sgst: Number(row.books_sgst) || 0, igst: Number(row.books_igst) || 0 };
}

async function readNoItc(clientId: string): Promise<boolean> {
  const c = readOrThrow(await supabase
    .from('clients')
    .select('regular_sub_type, builder_itc_type')
    .eq('id', clientId)
    .maybeSingle(), 'the client (clients)');
  return isNoItcPromoter(c as never);
}

export interface SuspendedRecoInputs {
  /** Builder + NO_ITC: current total from ITC Summary, books may be typed. */
  noItc: boolean;
  /** The month's suspended_reco row (opening and its source), or null. */
  suspended: Record<string, unknown> | null;
  reversalBills: { input_igst: number | null; input_cgst: number | null; input_sgst: number | null; reversal_month: string | null }[];
  reclaimBills: { input_igst: number | null; input_cgst: number | null; input_sgst: number | null; reclaim_month: string | null; reclaim_subtype: string | null }[];
  itcData: { data: unknown } | null;
  booksData: { input_cgst: number | null; input_sgst: number | null; input_igst: number | null; reversal_month: string | null; reclaim_month: string | null }[];
}

export async function readSuspendedRecoInputs(clientId: string, periodMonth: string): Promise<SuspendedRecoInputs> {
  const suspended = readOrThrow(await supabase
    .from('suspended_reco')
    .select('*')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .maybeSingle(), `the Suspended Reco (suspended_reco) of ${periodMonth}`);
  const reversalBills = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_igst, input_cgst, input_sgst, reversal_month')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .not('reversal_month', 'is', null), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  const reclaimBills = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_igst, input_cgst, input_sgst, reclaim_month, reclaim_subtype')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .not('reclaim_month', 'is', null), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  const itcData = readOrThrow(await supabase
    .from('itc_summaries')
    .select('data')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .maybeSingle(), `the ITC Summary (itc_summaries) of ${periodMonth}`);
  const booksData = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_cgst, input_sgst, input_igst, reversal_month, reclaim_month')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  const noItc = await readNoItc(clientId);
  return {
    noItc,
    suspended: (suspended as Record<string, unknown> | null) ?? null,
    reversalBills: (reversalBills || []) as SuspendedRecoInputs['reversalBills'],
    reclaimBills: (reclaimBills || []) as SuspendedRecoInputs['reclaimBills'],
    itcData: (itcData as { data: unknown } | null) ?? null,
    booksData: (booksData || []) as SuspendedRecoInputs['booksData'],
  };
}

export async function computeSuspendedRecoDiff(clientId: string, periodMonth: string): Promise<RecoDiffResult> {
  const [mm, yyyy] = periodMonth.split('/').map(Number);
  const monthSortKey = mm && yyyy ? yyyy * 100 + mm : 0;
  const useNewFlow = monthSortKey >= NEW_FLOW_FROM;
  // The push gate tolerance (Settings → Controls, ₹10 by default), as reco_tol() in the database.
  const tol = await pushTolerance();
  const applyTolerance = (value: number): number => (useNewFlow ? (Math.abs(value) <= tol ? 0 : value) : value);

  const suspendedData = readOrThrow(await supabase
    .from('suspended_reco')
    .select('opening_cgst, opening_sgst, opening_igst, books_cgst, books_sgst, books_igst')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .maybeSingle(), `the Suspended Reco (suspended_reco) of ${periodMonth}`);
  const noItc = await readNoItc(clientId);
  const openingCgst = Number((suspendedData as any)?.opening_cgst) || 0;
  const openingSgst = Number((suspendedData as any)?.opening_sgst) || 0;
  const openingIgst = Number((suspendedData as any)?.opening_igst) || 0;

  const patterns = getMonthPatterns(periodMonth);

  // 4B(2)(i): reversal bills where reversal_month matches current month
  const reversalBills = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_igst, input_cgst, input_sgst, reversal_month')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .not('reversal_month', 'is', null), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  const matchingReversals = (reversalBills || []).filter((b) => monthMatchesFn(b.reversal_month, patterns));
  const row4B2i = matchingReversals.reduce((acc, b) => ({
    cgst: acc.cgst + (Number(b.input_cgst) || 0),
    sgst: acc.sgst + (Number(b.input_sgst) || 0),
    igst: acc.igst + (Number(b.input_igst) || 0),
  }), { cgst: 0, sgst: 0, igst: 0 });
  let row4B2iUsed = row4B2i;

  // 5.4 / 4(D) 1.2: reclaim bills where reclaim_month matches current month
  const reclaimBills = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_igst, input_cgst, input_sgst, reclaim_month, reclaim_subtype')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .not('reclaim_month', 'is', null), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  const matchingReclaims = (reclaimBills || []).filter((b) => monthMatchesFn(b.reclaim_month, patterns));
  const normalReclaims = matchingReclaims.filter((b) => (b as any).reclaim_subtype !== 'EXPENSE_OUT');
  const expenseOutReclaims = matchingReclaims.filter((b) => (b as any).reclaim_subtype === 'EXPENSE_OUT');
  const sumHeads = (bills: typeof matchingReclaims) => bills.reduce((acc, b) => ({
    cgst: acc.cgst + (Number(b.input_cgst) || 0),
    sgst: acc.sgst + (Number(b.input_sgst) || 0),
    igst: acc.igst + (Number(b.input_igst) || 0),
  }), { cgst: 0, sgst: 0, igst: 0 });
  let row54 = sumHeads(normalReclaims);
  let row4D12FromBills = sumHeads(expenseOutReclaims);

  let row4B2ii = { cgst: 0, sgst: 0, igst: 0 };
  let row55 = { cgst: 0, sgst: 0, igst: 0 };
  let row4D12FromItc = { cgst: 0, sgst: 0, igst: 0 };
  const itcData = readOrThrow(await supabase
    .from('itc_summaries')
    .select('data')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .maybeSingle(), `the ITC Summary (itc_summaries) of ${periodMonth}`);
  // A prior month changed after filing: the current total from the figures
  // recorded then; only the books side follows the books (docs §13).
  const filedFigures = await fetchFiledFigures(clientId, periodMonth);
  if (itcData?.data) {
    const itc = itcData.data as any;
    const section4A = itc.section4A || [];
    const section4B = itc.section4B || [];
    const section4D = itc.section4D || [];
    const found4B2ii = section4B.find((r: any) => r.srNo === '(ii)' || r.srNo === '4(B)(2)(ii)' || (r.particular && r.particular.includes('ITC Reversal for previous months')));
    if (found4B2ii) row4B2ii = { cgst: Number(found4B2ii.cgst) || 0, sgst: Number(found4B2ii.sgst) || 0, igst: Number(found4B2ii.igst) || 0 };
    const found55 = section4A.find((r: any) => r.srNo === '5.5');
    if (found55) row55 = { cgst: Number(found55.cgst) || 0, sgst: Number(found55.sgst) || 0, igst: Number(found55.igst) || 0 };
    const found4D12 = section4D.find((r: any) => r.srNo === '1.2');
    row4D12FromItc = {
      cgst: Number(found4D12?.cgst) || 0,
      sgst: Number(found4D12?.sgst) || 0,
      igst: Number(found4D12?.igst) || 0,
    };
  }
  if (filedFigures) {
    row4B2iUsed = filedFigures.reversal;
    row54 = filedFigures.reclaim;
    row4D12FromBills = filedFigures.expenseOut;
  }
  const row4D12 = {
    cgst: Math.max(row4D12FromBills.cgst, row4D12FromItc.cgst),
    sgst: Math.max(row4D12FromBills.sgst, row4D12FromItc.sgst),
    igst: Math.max(row4D12FromBills.igst, row4D12FromItc.igst),
  };

  let portalCgst = row4B2iUsed.cgst + row4B2ii.cgst - row54.cgst - row55.cgst - row4D12.cgst;
  let portalSgst = row4B2iUsed.sgst + row4B2ii.sgst - row54.sgst - row55.sgst - row4D12.sgst;
  let portalIgst = row4B2iUsed.igst + row4B2ii.igst - row54.igst - row55.igst - row4D12.igst;
  if (noItc) {
    const p = itcData?.data ? noItcCurrentTotal(itcData.data) : { cgst: 0, sgst: 0, igst: 0 };
    portalCgst = p.cgst; portalSgst = p.sgst; portalIgst = p.igst;
  }

  const booksData = readOrThrow(await supabase
    .from('bills_not_in_2b')
    .select('input_cgst, input_sgst, input_igst, reversal_month, reclaim_month')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth), `the Not in 2B list (bills_not_in_2b) of ${periodMonth}`);
  let booksCgst = 0, booksSgst = 0, booksIgst = 0;
  if (booksData && booksData.length > 0) {
    const filtered = booksData.filter((row) => {
      const reversalBlank = row.reversal_month === null || row.reversal_month === '';
      const reclaimBlank = row.reclaim_month === null || row.reclaim_month === '';
      return reclaimBlank && !reversalBlank;
    });
    const totals = filtered.reduce((acc, row) => ({
      cgst: acc.cgst + (Number(row.input_cgst) || 0),
      sgst: acc.sgst + (Number(row.input_sgst) || 0),
      igst: acc.igst + (Number(row.input_igst) || 0),
    }), { cgst: 0, sgst: 0, igst: 0 });
    booksCgst = totals.cgst; booksSgst = totals.sgst; booksIgst = totals.igst;
  }
  const typed = noItc ? typedBooks(suspendedData as Record<string, unknown> | null) : null;
  if (typed) { booksCgst = typed.cgst; booksSgst = typed.sgst; booksIgst = typed.igst; }

  const diffCgst = applyTolerance(normalizeZero(openingCgst + portalCgst - booksCgst));
  const diffSgst = applyTolerance(normalizeZero(openingSgst + portalSgst - booksSgst));
  const diffIgst = applyTolerance(normalizeZero(openingIgst + portalIgst - booksIgst));

  return {
    cgst: diffCgst,
    sgst: diffSgst,
    igst: diffIgst,
    // Derived from the three column diffs above (each already put through the
    // same ₹10 tolerance) rather than re-tolerancing the raw opening+portal-books
    // total on its own — otherwise three individually-forgiven sub-₹10 gaps could
    // stack into a combined raw gap over ₹10 and report a "difference" here even
    // though the Suspended Reco page itself shows every column at 0. Must stay
    // identical to SuspendedRecoPage.tsx's diffTotal formula.
    total: normalizeZero(diffCgst + diffSgst + diffIgst),
  };
}

export interface FilingSuspendedCheck {
  /** False when the month has neither a Suspended Reco row nor Not in 2B rows (nothing to check). */
  checked: boolean;
  /** Opening + current total as saved on Suspended Reco, less the live books side. */
  difference: number;
  /** Over ₹20: marking GSTR-3B Filed is refused. */
  blocks: boolean;
}

// Filing Status's check before a GSTR-3B is marked Filed (FilingStatusPage,
// handleStatusChange): the opening and current total as saved on Suspended
// Reco, less the books side (Not in 2B rows with a reversal month and no
// reclaim month), within ₹20. Kept here so the page and the gates test
// (supabase/tests/twob_simple/gates.test.mjs) run the same code.
export async function filingSuspendedCheck(clientId: string, periodMonth: string): Promise<FilingSuspendedCheck> {
  const { data: suspendedData } = await supabase
    .from('suspended_reco')
    .select('opening_cgst, opening_sgst, opening_igst, portal_cgst, portal_sgst, portal_igst, books_cgst, books_sgst, books_igst')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth)
    .maybeSingle();
  // RULE: Include rows where Reclaim is blank AND Reversal is NOT blank
  const { data: booksData } = await supabase
    .from('bills_not_in_2b')
    .select('input_cgst, input_sgst, input_igst, reversal_month, reclaim_month')
    .eq('client_id', clientId)
    .eq('period_month', periodMonth);
  if (!suspendedData && !(booksData && booksData.length > 0)) return { checked: false, difference: 0, blocks: false };
  const s = suspendedData as Record<string, unknown> | null;
  const n = (v: unknown) => Number(v) || 0;
  // Opening Balance + Current Total - Books
  const portalTotal = n(s?.opening_cgst) + n(s?.opening_sgst) + n(s?.opening_igst) + n(s?.portal_cgst) + n(s?.portal_sgst) + n(s?.portal_igst);
  // A No-ITC promoter's typed books closing, when one is typed.
  const typed = typedBooks(s) && (await readNoItc(clientId).catch(() => false)) ? typedBooks(s) : null;
  const booksTotal = typed ? typed.cgst + typed.sgst + typed.igst : (booksData || [])
    .filter((row) => {
      const reversalBlank = row.reversal_month === null || row.reversal_month === '';
      const reclaimBlank = row.reclaim_month === null || row.reclaim_month === '';
      return reclaimBlank && !reversalBlank;
    })
    .reduce((acc, row) => acc + n(row.input_cgst) + n(row.input_sgst) + n(row.input_igst), 0);
  // Round to 2 decimal places to handle floating-point precision issues; normalize -0 to 0.
  let difference = Math.round((portalTotal - booksTotal) * 100) / 100;
  if (difference === 0 || Object.is(difference, -0)) difference = 0;
  // Allow differences up to 20 for rounding errors
  return { checked: true, difference, blocks: Math.abs(difference) > 20 };
}

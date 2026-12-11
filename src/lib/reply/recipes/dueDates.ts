// Who the taxpayer is for the notified relief (state, preceding year's
// turnover, QRMP) and the due date of a return month — the notified date for
// GSTR-3B Jul 2017 – Mar 2021 (src/lib/reply/law/gstr3bRelief.ts), else the
// firm's tracker / client due day as before. Pure.
import type { FilingStatusRow, PortalData, RecipeContext, SourceRef } from '../types';
import { dueDayForReturn } from '@/utils/interestLateFee';
import { dueDateIso, fyOfPeriod } from '../periods';
import { isQuarterly } from '../qrmp';
import { gstr3bDueDate, stateCodeOf, turnoverClassOf, type Citation, type Taxpayer } from '../law/gstr3bRelief';

/** "2021-22" → "2020-21". */
export const previousFy = (fy: string): string => {
  const y = Number(fy.slice(0, 4)) - 1;
  return `${y}-${String(y + 1).slice(-2)}`;
};

/** The preceding FY's aggregate turnover, as typed in the app (client_annual_turnover). */
export function precedingTurnover(data: PortalData, p: string): { aggregate: number | null; fy: string; rowId: string | null; updatedAt: string | null } {
  const fy = previousFy(fyOfPeriod(p));
  const row = (data.turnover ?? []).find((t) => t.financialYear === fy) ?? null;
  return { aggregate: row?.aggregate ?? null, fy, rowId: row?.id ?? null, updatedAt: row?.updatedAt ?? null };
}

export function taxpayerFor(ctx: RecipeContext, data: PortalData, p: string): Taxpayer {
  const { aggregate } = precedingTurnover(data, p);
  return { stateCode: stateCodeOf(ctx.client.gstin), turnover: turnoverClassOf(aggregate), aggregate, quarterly: isQuarterly(ctx.client, p) };
}

export interface DueOf { date: string; words: string | null; cite: Citation[]; assumed: string | null; source: SourceRef[] }

/** The due date of a return month: notified (GSTR-3B Jul 2017 – Mar 2021), else the tracker's target day or the client's. */
export function dueOf(ctx: RecipeContext, data: PortalData, type: 'GSTR3B' | 'GSTR1', p: string, fs: FilingStatusRow | undefined): DueOf {
  if (type === 'GSTR3B') {
    const law = gstr3bDueDate(p, taxpayerFor(ctx, data, p));
    if (law) return { date: law.date, words: law.words, cite: law.cite, assumed: law.assumed, source: [] };
  }
  const name = type === 'GSTR3B' ? 'GSTR-3B' : 'GSTR-1';
  return { date: dueDateIso(p, fs?.targetDate ?? dueDayForReturn(name, ctx.client.dueDay1, ctx.client.dueDay2)), words: null, cite: [], assumed: null, source: [] };
}

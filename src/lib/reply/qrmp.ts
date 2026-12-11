// Quarterly filers (QRMP) for the evidence recipes. Pure.
//
// Under the QRMP scheme (s.39(1) proviso; Rule 61A; CBIC N/N 84/2020-CT of
// 10 Nov 2020, from 1 January 2021) a taxpayer files ONE GSTR-3B for the
// quarter, keyed on the portal by the quarter's last month (rtn_prd 03/06/09/12),
// and GSTR-2B is generated quarterly in that month too (GSTN advisory on GSTR-2B
// for QRMP taxpayers: "The default view of Form GSTR-2B is quarterly", it
// "contains details of filed IFFs (for Month M1 & M2) & filed Form GSTR 1 (for
// Month M3)"). Months 1 and 2 have no GSTR-3B and no GSTR-2B of their own; the
// extension records "NOT GENERATED" for a 2B there (content.js, 0.13.0). The
// outward side stays monthly: IFF for months 1 and 2 (optional: an invoice not
// put in IFF goes in the quarter's GSTR-1, so an unfiled IFF is not a default
// and carries no late fee) and GSTR-1 for the quarter's last month.
//
// Who is quarterly is the app's own rule (src/lib/filingRecords.ts,
// effectiveFilingReturnType; the database's filing_effective_return_type): the
// client's scheme for the period, from client_scheme_history, else its
// registration type; 'IFF' is the QRMP scheme. Composition (CMP-08 / GSTR-4)
// files no GSTR-1 or GSTR-3B at all and is outside these recipes.
import type { ClientLite, FiledType } from './types';
import { periodFromIndex, periodIndex } from './periods';

/** QRMP began with the quarter January – March 2021 (N/N 84/2020-CT). */
export const QRMP_FIRST_PERIOD = '01/2021';

/** The client's scheme in a month: the last change effective by the month's first day, else its registration type. */
export function schemeAt(client: ClientLite, p: string): string | null {
  const hist = [...(client.schemes ?? [])].sort((a, b) => a.from.localeCompare(b.from));
  if (!hist.length) return client.registrationType ?? null;
  const start = `${p.slice(3)}-${p.slice(0, 2)}-01`;
  let s = hist[0].old;
  for (const h of hist) {
    // A change effective in the month counts from that month (as getEffectiveScheme).
    if (h.from.slice(0, 7) <= start.slice(0, 7)) s = h.next; else break;
  }
  return s;
}

/** The month's GSTR-3B (and GSTR-2B) is quarterly: QRMP scheme, from January 2021. */
export const isQuarterly = (client: ClientLite, p: string): boolean =>
  periodIndex(p) >= periodIndex(QRMP_FIRST_PERIOD) && schemeAt(client, p) === 'IFF';

export const isQuarterEnd = (p: string): boolean => Number(p.slice(0, 2)) % 3 === 0;

/** "05/2021" → "06/2021". */
export const quarterEndOf = (p: string): string => {
  const i = periodIndex(p);
  const m = i % 12; // 0 = Jan
  return periodFromIndex(i + (2 - (m % 3)));
};
/** The three months of p's quarter, oldest first. */
export const quarterMonthsOf = (p: string): string[] => {
  const end = periodIndex(quarterEndOf(p));
  return [end - 2, end - 1, end].map(periodFromIndex);
};

/** Return types that are quarterly under QRMP (keyed on the quarter's last month). */
export const QUARTERLY_TYPES: FiledType[] = ['GSTR3B', 'GSTR2B'];

/**
 * The month a return of `type` for month p is filed under: the quarter's last
 * month for a QRMP client's GSTR-3B / GSTR-2B, else p itself.
 */
export const returnMonthOf = (client: ClientLite, type: FiledType, p: string): string =>
  QUARTERLY_TYPES.includes(type) && isQuarterly(client, p) ? quarterEndOf(p) : p;

/** A month that has no return of its own (QRMP months 1 and 2 for GSTR-3B / GSTR-2B). */
export const noReturnOfItsOwn = (client: ClientLite, type: FiledType, p: string): boolean =>
  returnMonthOf(client, type, p) !== p;

/** Months 1 – 2 of a QRMP quarter: GSTR-1 there is the optional IFF. */
export const isIffMonth = (client: ClientLite, p: string): boolean => isQuarterly(client, p) && !isQuarterEnd(p);

/**
 * The comparison units over a list of months: a QRMP quarter is one unit keyed
 * on its last month, whose members are all three months of the quarter (the
 * quarter's GSTR-3B covers them all, whichever of them the list named); any
 * other month is its own unit. Oldest first.
 */
export function unitsOf(client: ClientLite, months: string[]): { key: string; members: string[] }[] {
  const out = new Map<string, string[]>();
  for (const p of months) {
    if (isQuarterly(client, p)) out.set(quarterEndOf(p), quarterMonthsOf(p));
    else out.set(p, [p]);
  }
  return [...out.entries()].map(([key, members]) => ({ key, members })).sort((a, b) => periodIndex(a.key) - periodIndex(b.key));
}

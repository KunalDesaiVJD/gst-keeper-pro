// GSTR-9: tax paid in excess in the previous FY and adjusted by paying less in this year's GSTR-3B
// (Kunal, 31 Dec 2026; docs/GSTR9_9C_WORKINGS.md §62). The reverse of "Previous FY tax paid this year": the books
// show more tax than the GSTR-3B, and nothing is due, because the tax was already paid last year.
//
// It must not let any shortfall through, so it closes a line only when
//   the books show more tax than the return on the head (the other way round is another reason),
//   the remark says it is the previous FY's excess,
//   a GSTR-3B of this year really is short of the books by at least that much: the month the remark names, or, with
//   no month named, the one month whose shortfall is this very amount. A month already explained otherwise
//   (timing, DRC-03) is no evidence, nor is what the month's own reason has already used,
//   and that GSTR-3B was filed by 30 November of this FY: s.39(9) allows the correction only until then.

import type { MonthKey, Tax } from './types';

export interface PrevExcessEvidence {
  /** The previous FY as written ("2024-25"); '' when the working's year is not known. */
  prevFy: string;
  /** The calendar year this FY starts in; null when not known. */
  startYear: number | null;
  /** Each GSTR-3B of the year: its months (three for a quarter) and how far it is short of the books, per head. */
  months: Array<{ months: MonthKey[]; label: string; short: Tax; inTime: boolean }>;
}

const HEADS = ['i', 'c', 's', 'x'] as const;
const NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const ORDER: MonthKey[] = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const CAL: MonthKey[] = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const f2 = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2025-26" → its first calendar year and the FY before it. */
export function previousFy(financialYear: string | null | undefined): { startYear: number | null; prevFy: string } {
  const m = /(\d{4})/.exec(financialYear ?? '');
  if (!m) return { startYear: null, prevFy: '' };
  const y = Number(m[1]);
  return { startYear: y, prevFy: `${y - 1}-${String(y).slice(2)}` };
}

/** A GSTR-3B may still correct the previous FY up to 30 November (s.39(9)); with no filing date held, up to October's. */
export function inTimeForPrevFy(lastMonth: MonthKey, filedDate: string | null | undefined, startYear: number | null): boolean {
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(filedDate ?? '')?.[1]
    ?? (/^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(filedDate ?? '')?.slice(1).reverse().join('-'));
  if (iso && startYear) return iso <= `${startYear}-11-30`;
  return ORDER.indexOf(lastMonth) <= ORDER.indexOf('oct');
}

/** The remark says the money is the previous FY's ("FY 2024-25", "24-25", "last year", "previous FY"). */
export function namesPrevFy(text: string, prevFy: string): boolean {
  if (/\b(previous|prev|last|earlier|preceding|prior)\b[\s.]*(financial\s+)?(year|yr|f\.?\s?y)/i.test(text) || /\b(PY|LY)\b/.test(text)) return true;
  if (!prevFy) return false;
  const [a, b] = [prevFy.slice(0, 4), prevFy.slice(5)];
  return new RegExp(`(?<!\\d)(${a}|${a.slice(2)})\\s*[-–/]\\s*(${a.slice(0, 2)})?${b}(?!\\d)`).test(text);
}

/** This year's months the remark names. A month with another year ("March 2025") is not one of them. */
export function monthsNamed(text: string, startYear: number | null): MonthKey[] {
  const out = new Set<MonthKey>();
  const add = (m: MonthKey, year?: number) => {
    if (year && startYear && year !== (ORDER.indexOf(m) < 9 ? startYear : startYear + 1)) return;
    out.add(m);
  };
  const words = /\b(apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?)\b(?:[\s.,'’/-]*((?:20)?[2-9]\d)(?!\d))?/gi;
  for (const m of text.matchAll(words)) {
    // "may be adjusted" is not the month.
    if (/^may$/i.test(m[1]) && !m[2] && (m[1] !== 'May' || /^\s+be\b/.test(text.slice(m.index! + m[0].length)))) continue;
    add(m[1].slice(0, 3).toLowerCase() as MonthKey, m[2] ? Number(m[2].length === 2 ? `20${m[2]}` : m[2]) : undefined);
  }
  for (const m of text.matchAll(/(?<![\d/-])(0?[1-9]|1[0-2])[/-](20\d{2})(?!\d)/g)) add(CAL[Number(m[1]) - 1], Number(m[2]));
  return ORDER.filter((m) => out.has(m));
}

/** Why the previous FY's excess does not explain `need` (books more than the return, per head); null = it does. */
export function prevExcessProblem(need: Tax, text: string, e: PrevExcessEvidence | undefined, tol: number, own: boolean): string | null {
  const fy = e?.prevFy ? `FY ${e.prevFy}` : 'the previous FY';
  if (!namesPrevFy(text, e?.prevFy ?? '')) return `The remark must say the tax was paid in excess in ${fy}, and the GSTR-3B month that adjusted it.`;
  const rows = e?.months ?? [];
  if (!rows.length) return 'No GSTR-3B of this year is here to show the tax paid less. Fetch the GSTR-3Bs on Portal data first.';
  const heads = HEADS.filter((h) => need[h] > tol);
  const limit = `A previous FY's excess can be adjusted only in a GSTR-3B filed by 30 November (s.39(9))`;
  const shortRows = rows.filter((r) => heads.some((h) => r.short[h] > tol));
  const list = shortRows.filter((r) => r.inTime).map((r) => `${r.label} (${heads.filter((h) => r.short[h] > tol).map((h) => `${NAME[h]} ${f2(r.short[h])}`).join(', ')})`).join('; ');
  const pointer = list ? ` GSTR-3Bs that paid less than the books: ${list}.` : '';
  const named = monthsNamed(text, e?.startYear ?? null);
  const covers = (rs: typeof rows) => heads.find((h) => need[h] - rs.reduce((a, r) => a + Math.max(0, r.short[h]), 0) > tol);
  if (own || named.length) {
    const said = own ? rows : rows.filter((r) => r.months.some((m) => named.includes(m)));
    const timely = said.filter((r) => r.inTime);
    const miss = covers(timely);
    if (!miss) return null;
    if (covers(said) !== miss) return `${limit}, so the ${said.filter((r) => !r.inTime).map((r) => r.label).join(', ')} GSTR-3B could not. The tax is due for this year; claim the earlier excess as a refund (s.54).`;
    const got = timely.reduce((a, r) => a + Math.max(0, r.short[miss]), 0);
    return `The GSTR-3B named paid only ${f2(got)} ${NAME[miss]} less than the books, against ${f2(need[miss])} here.${pointer} Name the right month, or split the line and give the rest its own reason.`;
  }
  if (shortRows.some((r) => r.inTime && heads.every((h) => Math.abs(r.short[h] - need[h]) <= tol))) return null;
  return `Name the GSTR-3B month that adjusted it in the remark (e.g. "April 2025").${pointer || ` ${limit}, and none filed by then paid less than the books.`}`;
}

// What a Tally ledger is, for the GSTR-9 / 9C draft (docs/GSTR9_9C_WORKINGS.md §85). Pure: names, groups and Tally's own tax head only.
import type { ExpenseHead, NonTaxNature } from '../types';
import type { BooksLedger } from './books';

export type Head = 'i' | 'c' | 's' | 'x';
export type LedgerKind =
  | { k: 'income' } | { k: 'expense'; section: 'purchase' | 'expense' | 'capital_goods' }
  /** A GST ledger. side null: one ledger for sales and purchases alike. */
  | { k: 'tax'; head: Head; side: 'out' | 'in' | null; rcm: boolean; suspense: '' | 'gen' | '180'; rate: number | null }
  /** GST without a head (electronic ledgers, GST payable): only ever a payment or a set-off. */
  | { k: 'gst' }
  | { k: 'round' } | { k: 'bank' } | { k: 'other' } | { k: 'unknown' };

const INCOME = new Set(['sales accounts', 'direct incomes', 'indirect incomes', 'income (direct)', 'income (indirect)']);
const EXPENSE = new Set(['direct expenses', 'indirect expenses', 'expenses (direct)', 'expenses (indirect)']);
const BANK = new Set(['bank accounts', 'cash-in-hand', 'bank od a/c', 'bank occ a/c']);
const BALANCE = new Set(['capital account', 'reserves & surplus', 'retained earnings', 'current assets', 'deposits (asset)', 'loans & advances (asset)', 'stock-in-hand', 'sundry debtors', 'sundry creditors',
  'current liabilities', 'duties & taxes', 'provisions', 'loans (liability)', 'secured loans', 'unsecured loans', 'investments', 'misc. expenses (asset)', 'suspense a/c', 'branch / divisions', ...BANK]);

/** "CGST 9%" → 18 (Central and State each carry half), "IGST 18%" → 18. */
export function rateInName(name: string, head?: Head): number | null {
  const m = /(\d{1,2}(?:\.\d{1,3})?)\s*%/.exec(name) ?? /@\s*(\d{1,2}(?:\.\d{1,3})?)(?!\d)/.exec(name);
  if (!m) return null;
  const n = Number(m[1]);
  return head === 'c' || head === 's' ? n * 2 : n;
}

function headOf(l: BooksLedger): Head | null {
  const one = (t: string): Head | null => (/igst|integrated/i.test(t) ? 'i' : /(sgst|utgst|state tax|ut tax)/i.test(t) ? 's' : /cgst|central tax/i.test(t) ? 'c' : /(^|[^a-z])cess($|[^a-z])/i.test(t) ? 'x' : null);
  return one(l.dutyHead ?? '') ?? one(l.name);
}

export function ledgerKind(l: BooksLedger): LedgerKind {
  const path = l.path.map((p) => p.trim().toLowerCase());
  const has = (s: Set<string>) => path.some((p) => s.has(p));
  const pl = path.includes('purchase accounts') ? 'purchase' : has(EXPENSE) ? 'expense' : path.includes('fixed assets') ? 'capital_goods' : null;
  if ((pl || has(INCOME)) && /\bround(ed|ing)?\b|\broundoff\b/i.test(l.name)) return { k: 'round' };
  if (has(INCOME)) return { k: 'income' };
  if (pl) return { k: 'expense', section: pl };
  if (has(BANK)) return { k: 'bank' };
  if (!path.includes('sundry debtors') && !path.includes('sundry creditors') && !/\b(tds|tcs|income tax|professional tax)\b/i.test(l.name)) {
    const head = headOf(l);
    if (head) {
      const n = l.name;
      const suspense = /suspen|defer|revers(al|ed)|not in 2b|unclaim|hold|reclaim/i.test(n) && !/reverse charge/i.test(n) ? (/180/.test(n) ? '180' : 'gen') : '';
      return { k: 'tax', head, side: /out ?put|payable|liabilit/i.test(n) ? 'out' : /in ?put|itc|receivable|credit/i.test(n) ? 'in' : null, rcm: /\brcm\b|reverse charge/i.test(n), suspense, rate: rateInName(n, head) };
    }
    if (/\bgst\b|electronic (cash|credit)/i.test(l.name)) return { k: 'gst' };
  }
  return has(BALANCE) ? { k: 'other' } : { k: 'unknown' };
}

/** What untaxed income most likely is. Always confirmed by a person; null = no ground to say. */
export function natureHint(name: string): NonTaxNature | null {
  const n = name.toLowerCase();
  if (/\bsez\b/.test(n)) return 'sez_wo';
  if (/(duty )?drawback|rodtep|\bmeis\b|\bseis\b|export incentive|licen[cs]e sale/.test(n)) return 'non_gst';
  if (/export|\blut\b|overseas/.test(n)) return 'export_wo';
  if (/nil ?rated/.test(n)) return 'nil';
  if (/exempt|agricultur|interest (on|from|received|income)|\bfdr?\b|interest/.test(n)) return 'exempt';
  if (/dividend|mutual fund|capital gain|profit on sale|discount|kasar|vatav|written (back|off)|write ?back|subsidy|forex|exchange|insurance claim|income tax refund|prior period/.test(n)) return 'not_in_gstr9';
  if (/petrol|diesel|\bland\b|liquor|non ?gst|no supply/.test(n)) return 'non_gst';
  return null;
}

const HEADS: Array<[RegExp, ExpenseHead]> = [
  [/import/i, 'imported_goods'], [/freight|carriage|cartage|transport|octroi|loading|clearing|forwarding|courier/i, 'freight'], [/electric|power|fuel|diesel|petrol|\bgas\b|coal/i, 'power_fuel'],
  [/\brent\b|insurance|\blease\b/i, 'rent_insurance'], [/royalty|franchise/i, 'royalty'], [/salary|wages|labou?r|staff|employee|manpower|uniform|canteen|security/i, 'employees_cost'],
  [/convey|travel|\btaxi\b|\bcab\b|hotel|lodging|\bcar\b|vehicle/i, 'conveyance'], [/bank|processing fee|loan/i, 'bank_charges'], [/entertain|food|refreshment|hospitality/i, 'entertainment'],
  [/station|printing|postage/i, 'stationery'], [/repair|maintenance|\bamc\b|service charges/i, 'repair_maintenance'],
  [/office|misc|sundry|general|telephone|internet|mobile|software|advert|audit|legal|professional|consult|commission|subscription|membership/i, 'other_misc'],
];
export const headHint = (name: string): ExpenseHead | null => HEADS.find(([re]) => re.test(name))?.[1] ?? null;

/** Credit s.17(5) may block; a person decides. */
export const mayBeBlocked = (name: string): boolean =>
  /\bcar\b|vehicle|motor|food|canteen|catering|refreshment|\bclub\b|\bgym\b|health|mediclaim|life insurance|works contract|construction|civil work|\bgifts?\b|personal|beauty|\bcsr\b|free sample/i.test(name);

/** Expenses reverse charge commonly falls on: what it is, and the rate it usually bears. */
const RCM: Array<[RegExp, string, number]> = [
  [/\bgta\b|goods transport|lorry|truck|freight|cartage|transport(ation)? (charge|exp)/i, 'Goods transport (GTA)', 5],
  [/advocate|legal|lawyer|counsel/i, 'Legal services (advocate)', 18],
  [/security (service|charge|guard|exp)/i, 'Security services', 18],
  [/sponsor/i, 'Sponsorship', 18],
  [/director.{0,12}(sitting|fee|commission)|sitting fee/i, 'Director’s services', 18],
  [/import of service|foreign (service|consult)|overseas (service|commission)/i, 'Import of services', 18],
  [/rent.?a.?cab|cab hire|car hire|motor vehicle hire/i, 'Renting of motor vehicles', 5],
];
export const rcmHint = (text: string): { name: string; rate: number } | null => { const r = RCM.find(([re]) => re.test(text)); return r ? { name: r[1], rate: r[2] } : null; };

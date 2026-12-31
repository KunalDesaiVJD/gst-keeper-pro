import type { ReportDefinition } from '@/lib/reportRegistry';
import { reportMonthScope, reportSources, type PullSourceKey } from '@/lib/pullCoverage';
import type { LiveChange } from './liveStore';
import type { LiveTable } from './tables';

// Which saved data a Reports Hub report is built from, so that an open report
// can say its data changed (docs/LIVE_UPDATES.md). What the portal pulls bring
// comes from the report's own sources; what the app itself keeps is named here.
const SOURCE_TABLES: Record<PullSourceKey, LiveTable> = {
  gstr3b: 'gst_filed_returns', gstr1: 'gst_filed_returns', gstr2a: 'gst_filed_returns', gstr2b: 'gst_filed_returns',
  gstr1json: 'gst_filed_returns', gstr1any: 'gst_filed_returns', gstr9_8a: 'gst_filed_returns', gstr9_calc: 'gst_filed_returns', einvoice: 'einvoice_docs',
  credit_ledger: 'gst_credit_ledger_transactions', liability_ledger: 'gst_liability_ledger_entries', cash_ledger: 'gst_cash_ledger_entries',
  revrclm: 'gst_credit_reversal_reclaim_entries', rcmliab: 'gst_rcm_liability_itc_entries',
  ims: 'gst_filed_returns', tdstcs: 'gst_filed_returns', liability2: 'gst_filed_returns', blocked_credit: 'gst_filed_returns',
  notices: 'gst_notices', refunds: 'gst_refund_applications', drc03: 'gst_drc03_filings', profile: 'gst_taxpayer_profile',
  challans: 'gst_challans', vendor_lookups: 'vendor_gstin_lookups',
};
const CLOSING: LiveTable[] = ['gst_receivable_reco', 'gstr1_data', 'itc_summaries'];
const INTEREST: LiveTable[] = ['client_annual_turnover', 'filing_status'];
const KEPT: Record<string, LiveTable[]> = {
  'sus-all': ['bills_not_in_2b'], 'sus-one': ['bills_not_in_2b'], 'cred-all': CLOSING, 'cred-one': CLOSING,
  'gstr1-rate-wise': ['gstr1_data'], 'gstr1-summary': ['gstr1_data', 'filing_status'], 'gstr1-customer-wise': ['gstr1_data'],
  'gstr1-hsn-summary': ['gstr1_data', 'gstr1_upload_versions'], 'gstr1-py-in-cy': ['gstr1_data'], 'gstr1-error-log': ['gstr1_upload_versions'],
  'gstr1-filed': ['filing_status'], 'gstr3b-filed': ['filing_status'], 'purchase-rate-wise': ['books_register'],
  'filing-status-report': ['filing_status'], 'client-master': ['clients'],
  'vendor-gstin-risk': ['vendor_einvoice_lookups', 'vendor_master_entries', 'vendor_risk_decisions', 'vendor_exemptions', 'twob_import_docs', 'books_register', 'bills_not_in_2b', 'bills_not_in_books'],
  'interest-late-fee-calculator': INTEREST, 'interest-late-fee-all-clients': INTEREST, 'interest-scrutiny': INTEREST,
  'rule42-short-reversal': ['client_annual_turnover'], 'rule42-short-reversal-all-clients': ['client_annual_turnover'],
};

export const reportTables = (r: ReportDefinition): LiveTable[] =>
  [...new Set([...reportSources(r).map((s) => SOURCE_TABLES[s]), ...(KEPT[r.key] ?? [])])];

/** Read more than the months picked: balances carried forward, the prior or the next year, a due date's history. */
const ANY_MONTH = /^(sus|cred)-|-py-in-cy$|gstr8a|^vendor-|^interest-/;

const fyStart = (p: string): string => {
  const [m, y] = p.split('/').map(Number);
  return String(m >= 4 ? y : y - 1);
};
const isMonth = (p: string) => /^\d{2}\/\d{4}$/.test(p);

/** What the report on screen was built for. `clientIds` null = every client. */
export interface BuiltFor { report: ReportDefinition; clientIds: string[] | null; periods: string[] }

/** Whether a change is to data the report was built from: its clients, and the months or years it reads. */
export function touchesReport(c: Pick<LiveChange, 'client' | 'period'>, b: BuiltFor): boolean {
  if (b.clientIds && c.client && !b.clientIds.includes(c.client)) return false;
  if (!c.period || !b.periods.length || b.report.needs === 'client' || b.report.needs === 'none' || ANY_MONTH.test(b.report.key)) return true;
  const months = b.periods.filter(isMonth);
  if (!isMonth(c.period)) {
    const year = /^(\d{4})-/.exec(c.period)?.[1];
    return !year || months.some((m) => fyStart(m) === year);
  }
  const scope = reportMonthScope(b.report);
  const wholeYear = b.report.periodScope === 'fy' || scope === 'fy' || scope === 'fy-ledger' || scope === 'once-per-fy';
  return wholeYear ? months.some((m) => fyStart(m) === fyStart(c.period as string)) : months.includes(c.period);
}

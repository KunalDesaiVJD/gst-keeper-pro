// The words of the Vendor GSTIN Risk Report: the five conclusions a vendor
// can reach, the checks the report makes on every vendor, and one entry per
// finding the engine can make, with the provision it rests on. Pure data.
// Every threshold here is the firm's elected position
// (docs/VENDOR_GSTIN_RISK.md §4), not settled law: change it there first.
//
// The rule the report is built on: investigate first, ask last. A person is
// asked only where the data the app holds cannot settle the point, the money
// is worth it, and the question can be put in one sentence. Data the app is
// missing is a Pull, never a question and never a risk of the vendor.

export type Conclusion = 'Act now' | 'Your decision' | 'Pull needed' | 'Monitor' | 'Cleared';

export const CONCLUSION_ORDER: Conclusion[] = ['Act now', 'Your decision', 'Pull needed', 'Monitor', 'Cleared'];
export const CONCLUSION_RANK: Record<Conclusion, number> = { 'Act now': 4, 'Your decision': 3, 'Pull needed': 2, Monitor: 1, Cleared: 0 };
export const CONCLUSION_MEANING: Record<Conclusion, string> = {
  'Act now': 'The evidence held shows ITC at risk: the step and the amount are named',
  'Your decision': 'The app checked what it holds; one question is left that only a person can answer',
  'Pull needed': 'Data the app can fetch is missing: run Pull, nothing to ask anyone',
  Monitor: 'Known and small, or no longer open to action: totalled here, no work asked',
  Cleared: 'Every check passed on the evidence held; the reason is on the row',
};

/** The checks made on every vendor, in the order they are shown. */
export const CHECKS = ['GSTIN and name', 'Registration', 'Scheme', 'GSTR-1', 'GSTR-3B (rule 37A)', 'Books and 2B', 'E-invoice'] as const;
export type CheckName = (typeof CHECKS)[number];

export type FindingCode =
  | 'INVALID_GSTIN' | 'NOT_FOUND_ON_PORTAL' | 'NAME_MISMATCH' | 'TDS_TCS_REGISTRATION'
  | 'CANCELLED_AFTER' | 'SUSPENDED_INVOICES' | 'SUSPENDED' | 'STATUS_OTHER' | 'BEFORE_REGISTRATION' | 'NO_LOOKUP' | 'STALE_LOOKUP'
  | 'COMPOSITION_TAX_CHARGED'
  | 'NOT_FILED_GSTR1' | 'RULE_37A_DUE' | 'GSTR3B_PENDING' | 'FILING_UNSEEN' | 'RULE_37A_REVERSAL'
  | 'BILLS_FOUND' | 'BILLS_OTHER_GSTIN' | 'BILLS_NOT_REPORTED' | 'BOOKS_NOT_IN_2B' | 'BOOKS_2B_NOT_PULLED' | 'NOT_IN_BOOKS' | 'DUPLICATE_BOOKING' | 'VALUE_DIFFERENCE'
  | 'EINVOICE_NO_IRN' | 'EINVOICE_NOT_ENABLED' | 'EINVOICE_EXEMPT_CONFIRM';

export interface FindingRule { check: CheckName; label: string; provision: string }

export const FINDINGS: Record<FindingCode, FindingRule> = {
  INVALID_GSTIN: { check: 'GSTIN and name', label: 'GSTIN is not valid', provision: 's.16(2)(aa) CGST Act; rule 36(1), 46(b) CGST Rules' },
  NOT_FOUND_ON_PORTAL: { check: 'GSTIN and name', label: 'The GST portal holds no such GSTIN', provision: 's.16(2)(aa) CGST Act; rule 36(4) CGST Rules' },
  NAME_MISMATCH: { check: 'GSTIN and name', label: 'The name in the books belongs to someone else on the portal', provision: 'rule 46(a), (b) CGST Rules' },
  TDS_TCS_REGISTRATION: { check: 'GSTIN and name', label: 'GSTIN is a TDS / TCS registration, not a supplier registration', provision: 's.51, s.52 CGST Act; s.24(vi), (x)' },
  CANCELLED_AFTER: { check: 'Registration', label: 'Invoices dated on or after the cancellation date', provision: 's.29(2), s.31, s.16(2)(a), s.16(2)(c) CGST Act' },
  SUSPENDED_INVOICES: { check: 'Registration', label: 'Invoices dated on or after the suspension date', provision: 'rule 21A(3), 21A(5) CGST Rules; s.16(2)(a) CGST Act' },
  SUSPENDED: { check: 'Registration', label: 'Registration suspended after the invoices of the year', provision: 'rule 21A CGST Rules' },
  STATUS_OTHER: { check: 'Registration', label: 'Registration status is neither Active, Cancelled nor Suspended', provision: 's.29 CGST Act' },
  BEFORE_REGISTRATION: { check: 'Registration', label: 'Invoices dated before the registration date', provision: 's.25, s.31(3)(a), s.16(2)(a) CGST Act' },
  NO_LOOKUP: { check: 'Registration', label: 'Registration not looked up yet', provision: '(data)' },
  STALE_LOOKUP: { check: 'Registration', label: 'Portal lookup is old', provision: '(data)' },
  COMPOSITION_TAX_CHARGED: { check: 'Scheme', label: 'Tax charged by a composition taxpayer', provision: 's.10(4), s.17(5)(e) CGST Act' },
  NOT_FILED_GSTR1: { check: 'GSTR-1', label: 'Invoices saved by the vendor but GSTR-1 / IFF not filed', provision: 's.16(2)(aa), s.37 CGST Act; rule 36(4) CGST Rules' },
  RULE_37A_DUE: { check: 'GSTR-3B (rule 37A)', label: 'Vendor did not file GSTR-3B by 30 September: rule 37A reversal', provision: 'rule 37A CGST Rules; s.16(2)(c), s.41(2), s.50 CGST Act' },
  GSTR3B_PENDING: { check: 'GSTR-3B (rule 37A)', label: "Vendor's GSTR-3B not filed yet", provision: 'rule 37A CGST Rules; s.16(2)(c) CGST Act' },
  FILING_UNSEEN: { check: 'GSTR-3B (rule 37A)', label: "The quarter's GSTR-3B is not visible in the data held", provision: 'rule 37A CGST Rules' },
  RULE_37A_REVERSAL: { check: 'GSTR-3B (rule 37A)', label: 'GSTR-2B carries a rule 37A reversal', provision: 'rule 37A CGST Rules; s.16(2)(c) CGST Act' },
  BILLS_FOUND: { check: 'Books and 2B', label: 'Bills open as "not in 2B" are in the pulled 2A / 2B', provision: 's.16(2)(aa) CGST Act; rule 36(4) CGST Rules' },
  BILLS_OTHER_GSTIN: { check: 'Books and 2B', label: 'Bills open as "not in 2B" are reported under another GSTIN', provision: 's.16(2)(aa) CGST Act; rule 46 CGST Rules' },
  BILLS_NOT_REPORTED: { check: 'Books and 2B', label: 'Bills in the books the vendor never reported', provision: 's.16(2)(aa), s.16(4), s.37(3) CGST Act; rule 36(4) CGST Rules' },
  BOOKS_NOT_IN_2B: { check: 'Books and 2B', label: 'Booked with tax, but the vendor is in no GSTR-2A / 2B of the year', provision: 's.16(2)(aa) CGST Act; rule 36(4) CGST Rules' },
  BOOKS_2B_NOT_PULLED: { check: 'Books and 2B', label: 'Booked with tax, and some GSTR-2B months are not pulled', provision: '(data)' },
  NOT_IN_BOOKS: { check: 'Books and 2B', label: 'Documents in 2B not booked', provision: 's.16(4), s.17(5) CGST Act' },
  DUPLICATE_BOOKING: { check: 'Books and 2B', label: 'Same invoice booked more than once', provision: 's.16(1), s.16(2) CGST Act' },
  VALUE_DIFFERENCE: { check: 'Books and 2B', label: 'Tax differs between 2A and 2B', provision: 's.16(2)(aa) CGST Act' },
  EINVOICE_NO_IRN: { check: 'E-invoice', label: 'Invoices without an IRN from a vendor that e-invoices or should', provision: 'rule 48(4), 48(5) CGST Rules; s.16(2)(a) CGST Act; Notification 13/2020-CT as amended by 10/2023-CT' },
  EINVOICE_NOT_ENABLED: { check: 'E-invoice', label: 'Liable for e-invoicing, and the IRP says not enabled', provision: 'rule 48(4), 48(5) CGST Rules; Notification 13/2020-CT as amended by 10/2023-CT' },
  EINVOICE_EXEMPT_CONFIRM: { check: 'E-invoice', label: 'No IRN, and the vendor looks like an exempt class', provision: 'Notification 13/2020-CT, as amended; rule 48(4) CGST Rules' },
};

// ── Elected thresholds (docs/VENDOR_GSTIN_RISK.md §4) ───────────────────────

/** Tax of one vendor at or above this is worth a person's time… */
export const MATERIAL_TAX = 25_000;
/** …so is a not-reported total at or above this share of the vendor's ITC in the books (and at least MATERIAL_FLOOR). */
export const MATERIAL_SHARE = 0.1;
/** A point whose answer is already in hand, or a proven loss of ITC, is raised from this amount; below it, it is only totalled. */
export const MATERIAL_FLOOR = 1_000;
/** For a year still open, a portal lookup older than this many days is to be run again. */
export const STALE_LOOKUP_DAYS = 90;
/** Name similarity (token overlap) below which a name is a mismatch. */
export const NAME_MATCH_MIN = 0.5;

export const LIMITATIONS: string[] = [
  'A blank IRN in GSTR-2A / 2B is not proof that no e-invoice was issued: when a supplier edits an auto-populated invoice in GSTR-1 its source, IRN and IRN date go blank (GST portal manual). The invoice copy settles it, so the report asks for the copy and never calls the vendor non-compliant for it.',
  "A quarterly (QRMP) filer files one GSTR-3B a quarter, so GSTR-2A shows its first two months as not filed for good. The report reads those months by the quarter's return.",
  'A GSTR-3B is taken as filed when GSTR-2A says so, when the portal filing table says so, or when the vendor filed a later return: the portal does not accept a later GSTR-3B before the earlier one (s.39(10)), nor a GSTR-1 / IFF while the preceding GSTR-3B is pending (rule 59(6)). The last two are inferences and are worded so.',
  'A filed GSTR-3B shows the return was filed, not that the tax on your invoice was in it.',
  'Rule 37A, s.16(4) and cancellation points name the ITC involved, not what was actually claimed or already reversed: check the GSTR-3B before reversing.',
  'A company whose portal legal name says Bank or Insurance is taken as an exempt class for e-invoicing, because those words need a licence (Banking Regulation Act s.7; Insurance Act s.3). Finance companies, transporters and other names are only a pointer.',
  "The portal's e-invoice flag is GSTN's list of enabled GSTINs, built from returned turnover: Yes is a strong pointer, not proof of liability; No with no IRN on any document is read as not required.",
  'The cancellation reason is shown only where the portal search gives it.',
  'TCS and OIDAR are recognised by the shape of the GSTIN; composition is known only from the portal lookup.',
];

export const PRACTICAL: string[] = [
  'Work the Act now list first, then Your decision; Pull needed is one click. Monitor and Cleared ask nothing.',
  'Run Pull before each GSTR-3B for new vendors, and once a quarter for the rest: a cancellation can be ordered with a past date.',
  'For an e-invoice check, open the invoice copies listed on the E-invoice documents sheet and look for the QR code and IRN. ',
  'Record what you found with Record answer (IRN seen, exempt, reversed, waiting). The point is then not asked again this year unless more ITC comes under it; an exempt vendor is not asked about again in any client.',
  'Keep the vendor master current (upload it here) so that the books name is compared with the GST record.',
  'The 180-day payment condition (s.16(2), second proviso) still runs while a payment is held.',
];

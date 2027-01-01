// Annual Return (GSTR-9 / GSTR-9C) workings — the stored shape of every
// sheet, one JSON document per (client, financial year, doc key) in
// annual_return_docs. Each doc mirrors one sheet of the firm's
// MASTER_PMS.xlsx working (see docs/GSTR9_9C_WORKINGS.md) and holds ONLY
// what staff type or what was fetched from the GST portal. Everything the
// Excel computes with a formula is computed by engine.ts, never stored.
//
// Hard rule (firm, 28 Sep 2026): nothing here is ever filled from the app's
// own GSTR-1 / GSTR-3B modules (gstr1_data, the GSTR-3B prep page). Portal
// figures come only from the portal itself — the GSTR-9 system-computed
// JSON and the as-filed GSTR-3B pulled by the browser extension — or are
// typed by staff.

/** Tax heads, in the order the Excel uses them: IGST, CGST, SGST, Cess. */
import type { BuilderAdvanceDoc } from './builderAdvances';
import type { WriteOffDoc } from './writeOffItc';

export interface Tax {
  i: number;
  c: number;
  s: number;
  x: number;
}

/** Taxable value + tax. */
export interface ValTax extends Tax {
  t: number;
}

/**
 * Tax as typed in a grid. SGST is `null` while it mirrors CGST (the Excel's
 * `=F` / `=+F` cells) — typing a value into SGST breaks the mirror, clearing
 * it restores the mirror.
 */
export interface TaxIn {
  i: number;
  c: number;
  s: number | null;
  x: number;
  /** Expressions typed into this cell group, keyed by head ("i", "c", "s", "x"). */
  f?: Formulas;
}

export const FY_MONTHS = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'] as const;
export type MonthKey = (typeof FY_MONTHS)[number];

/** Original "=a+b" expressions staff typed, keyed by field name — shown back on edit, like Excel. */
export type Formulas = Record<string, string>;

import type { CapitalGoodsAsset } from './capitalGoods';

// ---------------------------------------------------------------------------
// Step: Sales (PL-OUTPUT)
// ---------------------------------------------------------------------------

/**
 * GSTR-9 Table 4 bucket a taxable ledger belongs to (books side of GSTR 9-OUTPUT).
 * `at` is 4F (advances on which tax is paid, invoice not issued): a negative
 * `at` row is an advance adjusted and nets 4F, it is not a credit note.
 * `ecom` is 4G1 (an e-commerce operator's own u/s 9(5) supplies), `dr_nt` 4J.
 */
export type OutwardCategory = 'b2b' | 'b2c' | 'exp_wp' | 'sez_wp' | 'deemed' | 'at' | 'ecom' | 'dr_nt';

export type SupplyType = 'intra' | 'inter';

/** PL-OUTPUT Part A — taxable income. Credit notes are separate rows with negative values (sheet note B35), except in 4F (advances adjusted). */
export interface SalesRow {
  id: string;
  ledger: string;
  category: OutwardCategory;
  supplyType: SupplyType;
  /** Rate in percent (18 = 18%). null = not chosen; the implied rate is still shown. */
  rate: number | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number | null;
  cess: number;
  f?: Formulas;
}

/**
 * PL-OUTPUT Part B — non-taxable income, with the Excel's BIFURCATION column
 * widened to every Table 5 bucket. `not_in_gstr9` is income that is part of
 * the audit-report total but is not a supply reportable in Table 5.
 */
export type NonTaxNature =
  | 'export_wo' // 5A zero rated (export) without payment of tax
  | 'sez_wo' // 5B supply to SEZ without payment of tax
  | 'rcm_outward' // 5C tax payable by recipient on reverse charge
  | 'ecom_95' // 5C1 tax payable by e-commerce operator u/s 9(5)
  | 'exempt' // 5D
  | 'nil' // 5E
  | 'non_gst' // 5F non-GST / no supply
  | 'not_in_gstr9';

export interface NonTaxRow {
  id: string;
  ledger: string;
  nature: NonTaxNature;
  amount: number;
  /** Rule 42/43 class of the ledger (E and F); null/undefined = the default for its nature (R42_CLASS_DEFAULT). */
  r42?: R42Class | null;
  /** Value counted for Rule 42 when it differs from the ledger (land at stamp duty value, securities at 1%); null = the amount. */
  r42Value?: number | null;
  f?: Formulas;
}

/**
 * How a non-taxable ledger counts in Rule 42/43's E (exempt supplies) and F (total turnover in the State),
 * per s.17(3) and its Explanation and the Explanations to Rules 42 and 43 (src/lib/gstr9/rule42.ts).
 */
export type R42Class =
  | 'taxable' // F only (e.g. supplies taxed through an e-commerce operator u/s 9(5))
  | 'zero_rated' // F only: exports and SEZ supplies stay out of E
  | 'exempt' // E and F
  | 'nil' // E and F
  | 'non_taxable' // neither (firm position 11 Dec 2026: no reversal on non-GST supplies; E and F before)
  | 'rcm_outward' // E and F: tax paid by the recipient on reverse charge
  | 'sch3_para5' // E and F: sale of land, or of a building after completion (Schedule III para 5)
  | 'securities' // E and F, at 1% of the value
  | 'excluded_e' // F only: interest on deposits, loans and advances (not a bank or NBFC), Entry 84 / 92A
  | 'not_turnover'; // neither: other Schedule III activities, income that is not a supply

/** Rule 42 class a ledger starts with, from its Table 5 nature. */
export const R42_CLASS_DEFAULT: Record<NonTaxNature, R42Class> = {
  export_wo: 'zero_rated',
  sez_wo: 'zero_rated',
  rcm_outward: 'rcm_outward',
  ecom_95: 'taxable',
  exempt: 'exempt',
  nil: 'nil',
  non_gst: 'non_taxable',
  not_in_gstr9: 'not_turnover',
};

/** Where an input's credit stands for Rule 42 (T1 to T4 of rule 42(1)); common is the default. */
export type CreditUse = 'common' | 't1' | 't2' | 't3' | 't4';

export interface SalesDoc {
  partA: SalesRow[];
  partB: NonTaxRow[];
  /** PL-OUTPUT D54 "AS PER REPORT" — total income as per the audit report. */
  auditReportTotal: number | null;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// Step: Purchases & ITC (PL-INPUT)
// ---------------------------------------------------------------------------

export type InputSection = 'purchase' | 'expense' | 'capital_goods';

/** GSTR-9C Table 14 expense heads (the firm's "GSTR 9C" sheet, rows A..Q). P is RCM, computed. */
export type ExpenseHead =
  | 'purchases' // A
  | 'freight' // B
  | 'power_fuel' // C
  | 'imported_goods' // D (also GSTR-9 6E)
  | 'rent_insurance' // E
  | 'goods_lost' // F
  | 'royalty' // G
  | 'employees_cost' // H
  | 'conveyance' // I
  | 'bank_charges' // J
  | 'entertainment' // K
  | 'stationery' // L
  | 'repair_maintenance' // M
  | 'other_misc' // N
  | 'capital_goods' // O
  | 'other2'; // Q "Any other expense 2" (plus the balancing figure)

export interface PurchaseRow {
  id: string;
  section: InputSection;
  ledger: string;
  supplyType: SupplyType;
  rate: number | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number | null;
  cess: number;
  /** null = default for the section: purchase → purchases, capital_goods → capital_goods, expense → other2. */
  head: ExpenseHead | null;
  /** Rule 42 credit use (T1 non-business, T2 exempt only, T3 blocked, T4 taxable only); null/undefined = common. */
  use?: CreditUse | null;
  f?: Formulas;
}

export interface PurchasesDoc {
  rows: PurchaseRow[];
  /** PL-INPUT row 75 "SUSPENDED ITC AS PER DUTIES & TAXES (OTHER ADJ)". */
  suspendedOtherAdj: TaxIn;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// Step: Duties & Taxes (monthly ledgers)
// ---------------------------------------------------------------------------

/** "OTHER ADJUSTMENTS IN CR/DR SIDE" — a free list, as long as staff need. */
export interface AdjustmentRow {
  id: string;
  month: MonthKey | null;
  i: number;
  c: number;
  s: number | null;
  x: number;
  reason: string;
  f?: Formulas;
}

/**
 * One rate line of a month's optional rate-wise breakup (Duties & Taxes).
 * When a month's group (sales, credit note, purchase, debit note) holds lines,
 * the group's figure is their sum (rollUpRateLines), written into the group's
 * TaxIn on every change, so the engine and every export read the same figures
 * whether the month was entered rate-wise or as one books figure.
 */
export interface DtRateLine {
  id: string;
  /** GST rate in percent (18 = 18%); null while not chosen. */
  rate: number | null;
  supplyType: SupplyType;
  taxable: number;
  igst: number;
  cgst: number;
  /** Always mirrors CGST (null), as everywhere in the Annual Return workings. */
  sgst: number | null;
  cess: number;
  /** Expressions typed into this line ("taxable", "rate", "tax.c" …). */
  f?: Formulas;
  /**
   * Builder clients only: the line entered from receipts (GST inclusive). The taxable value (2/3rd after
   * the land deduction) and tax are backed out of it at the type's rate (builderReceipts.ts).
   */
  receipt?: number | null;
  /** Builder rate code of the receipt (AFFORDABLE, OTHER_RESIDENTIAL, COMMERCIAL_RREP, COMMERCIAL_REP). */
  rateCode?: string | null;
  /** Builder project the receipt belongs to (builder_projects.id), for the line's default type. */
  projectId?: string | null;
}

/** The rate-wise breakup of a month's typed groups; a group without lines is entered directly. */
export type DtRateWise<K extends string> = Partial<Record<K, DtRateLine[]>>;

export interface DtoMonth {
  sales: TaxIn;
  creditNote: TaxIn;
  /** Optional rate-wise breakup of Sales / Credit note (the group figure is its sum). */
  rateWise?: DtRateWise<'sales' | 'creditNote'>;
  f?: Formulas;
}

/** DUTIES & TAXES-OUTPUT. The "AS PER 3B" columns live in PortalDoc.months[m].outTax. */
export interface DutiesOutputDoc {
  months: Record<MonthKey, DtoMonth>;
  adjustments: AdjustmentRow[];
}

export interface DtiMonth {
  purchase: TaxIn;
  debitNote: TaxIn;
  suspRev: TaxIn;
  suspRev180: TaxIn;
  suspReclaim: TaxIn;
  suspReclaim180: TaxIn;
  /** Optional rate-wise breakup of Purchase / Debit note (the group figure is its sum). */
  rateWise?: DtRateWise<'purchase' | 'debitNote'>;
  f?: Formulas;
}

/** DUTIES & TAXES-INPUT (excluding RCM). "AS PER 3B" lives in PortalDoc.months[m].itcExclRcm. */
export interface DutiesInputDoc {
  /** Row 9 "LAST YEAR EFFECT" — ITC of the previous FY booked/claimed in this FY (net). */
  lastYearEffect: TaxIn;
  months: Record<MonthKey, DtiMonth>;
  adjustments: AdjustmentRow[];
  /** Builder on Partial ITC: ITC reversed at a full or partial BU, by GSTR-3B month (buReversal.ts, docs §69). */
  buReversals?: import('./buReversal').BuReversal[];
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// Step: RCM (Part B — books; Part A lives in PortalDoc.months[m].rcm)
// ---------------------------------------------------------------------------

/**
 * Where a category's RCM ITC is reported in GSTR-9 Table 6. The Excel puts everything in 6C input services.
 * `none` = tax paid on reverse charge but no ITC (s.17(5), or used for exempt supplies): it stays in the
 * liability (4G, Annexure-1, 9C Table 9) and out of every ITC figure.
 */
export type RcmItcTable = '6C' | '6D' | '6F' | 'none';

/** What an RCM category's ITC is in 6C / 6D: inputs, capital goods or input services (the default). 6F is services. */
export type RcmItcType = 'ip' | 'cg' | 'is';

export interface RcmCell {
  taxable: number;
  /** null/undefined = computed from the category rate (the Excel's `=D52*2.5%`). */
  i?: number | null;
  c?: number | null;
  s?: number | null;
  x?: number | null;
  f?: Formulas;
}

export interface RcmCategory {
  id: string;
  name: string;
  /** Total rate in percent (5 = 2.5% CGST + 2.5% SGST when intra-state). */
  rate: number;
  supplyType: SupplyType;
  itcTable: RcmItcTable;
  /** 6C / 6D column; undefined = input services, as the sheet. */
  itcType?: RcmItcType;
  /** Rule 42 credit use of the category's ITC; null/undefined = common. */
  use?: CreditUse | null;
  /**
   * Tax of this expense not paid in this FY's GSTR-3Bs, whose ITC is the next FY's if its GSTR-3B pays it (rcmPaid.ts).
   * null/undefined = worked out from books against 3.1(d).
   */
  unpaidTax?: number | null;
  /**
   * The previous FY's RCM paid in this FY: through a GSTR-3B of this FY (3.1(d): liability and ITC here), or by
   * DRC-03 (in no 3.1(d); no ITC either since 28 Dec 2026, ITC only before that). undefined = RCM of this FY.
   */
  paidFor?: 'prev_3b' | 'prev_drc03';
  /** The previous FY's expense this row was brought in from. */
  prevId?: string;
  f?: Formulas;
  months: Record<MonthKey, RcmCell>;
}

export interface RcmDoc {
  categories: RcmCategory[];
}

// ---------------------------------------------------------------------------
// Portal data — GSTR-9 system-computed + as-filed GSTR-3B (per month)
// ---------------------------------------------------------------------------

export type T4Key = 'b2c' | 'b2b' | 'exp' | 'sez' | 'deemed' | 'at' | 'rchrg' | 'ecom' | 'cr_nt' | 'dr_nt' | 'amd_pos' | 'amd_neg';
export const T4_KEYS: T4Key[] = ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'rchrg', 'ecom', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'];

/** Table 4 rows a GSTR-1A can change. */
export type G1AT4Key = 'b2c' | 'b2b' | 'exp' | 'sez' | 'deemed' | 'at' | 'cr_nt' | 'dr_nt';
export const G1A_T4_KEYS: G1AT4Key[] = ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'cr_nt', 'dr_nt'];
/** Table 5 rows a GSTR-1A can change (value only). */
export type G1AT5Key = 'zero_rtd' | 'sez' | 'exmt' | 'nil' | 'non_gst' | 'cr_nt';
export const G1A_T5_KEYS: G1AT5Key[] = ['zero_rtd', 'sez', 'exmt', 'nil', 'non_gst', 'cr_nt'];
/** The GSTR-1A effect on the system-computed Tables 4 and 5 (Gstr9ManualDoc.g1a). */
export interface Gstr1AEffect {
  t4?: Partial<Record<G1AT4Key, ValTax>>;
  t5?: Partial<Record<G1AT5Key, number>>;
  /** Which GSTR-1A (months, ARN) and what it changed. */
  note?: string;
}

/** Table 4 rows that can hold a supply of an earlier FY declared in this FY's returns (amendments included). */
export type PrevFyT4Key = G1AT4Key | 'amd_pos' | 'amd_neg';
export const PREV_FY_T4_KEYS: PrevFyT4Key[] = [...G1A_T4_KEYS, 'amd_pos', 'amd_neg'];
/** Table 5 rows likewise (value only). */
export type PrevFyT5Key = G1AT5Key | 'amd_pos' | 'amd_neg';
export const PREV_FY_T5_KEYS: PrevFyT5Key[] = [...G1A_T5_KEYS, 'amd_pos', 'amd_neg'];
/**
 * Supplies of an earlier FY declared in this FY's GSTR-1 / GSTR-3B (Gstr9ManualDoc.prevFy, 17 Dec 2026):
 * the amounts the portal's system-computed Tables 4 and 5 carry for them, taken off. GSTR-9 Tables 4 to 7
 * report the year's own values only; the earlier FY reports them in its Tables 10 / 11 and their tax in its
 * Table 14 (or, if declared after its cut-off, not at all). Table 9 keeps the tax paid in this FY's 3Bs.
 */
export interface PrevFySupplies {
  t4?: Partial<Record<PrevFyT4Key, ValTax>>;
  t5?: Partial<Record<PrevFyT5Key, number>>;
  /** Which earlier FY, which returns (months), and where that FY's GSTR-9 reported it. */
  note?: string;
}

/**
 * Additional liability declared in GSTR-9 (Gstr9ManualDoc.addl, 17 Dec 2026): this FY's own supplies the GSTR-1 /
 * GSTR-3B never declared, declared in Table 4 (the form: "additional liability ... not declared in FORM GSTR-1 and
 * FORM GSTR-3B may be declared in this return") with the tax paid through DRC-03. Added to the portal's Table 4 and
 * to Table 9's tax payable; Table 9 paid stays the 3B's, and Payables (clause 9) asks the DRC-03.
 */
export interface AdditionalLiability {
  t4?: Partial<Record<G1AT4Key, ValTax>>;
  /** What was left out of the returns, and the DRC-03 (ARN, date) that pays it. */
  note?: string;
}

export type T5Key = 'zero_rtd' | 'sez' | 'rchrg' | 'ecom_14' | 'exmt' | 'nil' | 'non_gst' | 'cr_nt' | 'dr_nt' | 'amd_pos' | 'amd_neg';
export const T5_KEYS: T5Key[] = ['zero_rtd', 'sez', 'rchrg', 'ecom_14', 'exmt', 'nil', 'non_gst', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'];

export type Table9Head = 'igst' | 'cgst' | 'sgst' | 'cess';
export const TABLE9_HEADS: Table9Head[] = ['igst', 'cgst', 'sgst', 'cess'];

export interface Table9TaxRow {
  payable: number;
  cash: number;
  itcI: number;
  itcC: number;
  itcS: number;
  itcX: number;
}

export interface Table9OtherRow {
  payable: number;
  cash: number;
}

export interface PortalTable9 {
  igst: Table9TaxRow;
  cgst: Table9TaxRow;
  sgst: Table9TaxRow;
  cess: Table9TaxRow;
  interest: Table9OtherRow;
  lateFee: Table9OtherRow;
  penalty: Table9OtherRow;
  other: Table9OtherRow;
}

export interface PortalGstr9 {
  /** Table 4 as auto-populated by the portal (GSTR 9-OUTPUT column B). */
  table4: Record<T4Key, ValTax>;
  /** Table 5 as auto-populated (taxable value only) — a cross-check against books Part B. */
  table5: Record<T5Key, number>;
  /** 6A — ITC availed through GSTR-3B. */
  t6A: Tax;
  /** 6G — ITC received from ISD (portal-populated). */
  t6G: Tax;
  /** 8A — ITC as per GSTR-2B (GSTR-2A before FY 2023-24). */
  t8A: Tax;
  table9: PortalTable9;
}

/** One month of the as-filed GSTR-3B, reduced to the quantities the working compares. */
export interface PortalMonth {
  /** 3.1(a) + 3.1(b) tax — "AS PER 3B" of DUTIES & TAXES-OUTPUT. */
  outTax: Tax;
  /** 4A(1) + 4A(4) + 4A(5) − 4B(1) − 4B(2) — "AS PER 3B" of DUTIES & TAXES-INPUT (excluding RCM). */
  itcExclRcm: Tax;
  /** 3.1(d) inward supplies liable to reverse charge — RCM Part A. */
  rcm: ValTax;
  /** 4A(5) all other ITC — Notice format "ITC used as per 4A(5)". */
  itc4a5: Tax;
  /** 4B(1) reversal as per Rules 38/42/43 and s.17(5) — default for GSTR-9 7E. */
  itc4b1: Tax;
  /** 4B(2) other reversal — Notice format "Reversed in 4(B)(2)". */
  itc4b2: Tax;
  /** 4D ineligible ITC — Notice format "Ineligible ITC as per 4(D)". */
  itc4d: Tax;
  /** Total 4A (all five rows) — fallback for 6A when the GSTR-9 JSON isn't available. */
  itc4aTotal: Tax;
  /** 4D(1) ITC reclaimed from 4B(2) of an earlier period (July 2022 on; inside 4A(5)). Absent on older imports. */
  itc4dReclaim?: Tax;
  /**
   * Outward values of 3.1 — Rule 42's E and F for the month. Absent on months imported before
   * 23 Nov 2026 (re-import to fill it).
   */
  turnover?: PortalTurnover;
}

/** GSTR-3B 3.1 taxable values: (a) taxable, (b) zero rated, (c) nil and exempt, (e) non-GST. */
export interface PortalTurnover {
  taxable: number;
  zero: number;
  nilExempt: number;
  nonGst: number;
}

export type PortalSource = 'extension' | 'upload' | 'as_filed_3b' | 'manual';

export interface PortalMeta {
  source: PortalSource | null;
  fetchedAt?: string | null;
  arn?: string | null;
  filedDate?: string | null;
  status?: string | null;
  /**
   * The system-computed GSTR-9 the figures came from carried no Table 8 at all (17 Dec 2026): the portal has
   * not computed 8A for this GSTIN, so 8A is nil on the portal's form too and cannot be typed there. Set on
   * every pull or upload applied; a manual source leaves it unset.
   */
  t8aNotComputed?: boolean;
}

export interface PortalDoc {
  gstr9: PortalGstr9;
  gstr9Meta: PortalMeta;
  months: Record<MonthKey, PortalMonth>;
  monthMeta: Record<MonthKey, PortalMeta>;
  /**
   * Field paths staff typed by hand (e.g. "gstr9.table4.b2b.c", "months.oct.outTax.i").
   * A re-import never silently overwrites these; the preview asks first.
   */
  manual: Record<string, true>;
  /** Expressions typed into portal cells, keyed by field path (e.g. "months.oct.outTax.i"). */
  f?: Formulas;
  /**
   * The system-computed GSTR-9 figure a cell held when it was first typed over (12 Dec 2026), keyed by
   * field path ("gstr9.table4.b2b.c"). The working compares the typed figure with it (a reason is needed);
   * a re-import takes the entry off. Cells typed before 12 Dec 2026 have none.
   */
  system?: Record<string, number>;
}

// ---------------------------------------------------------------------------
// GSTR-9 form — the cells the Excel types by hand
// ---------------------------------------------------------------------------

export interface HsnRow {
  id: string;
  hsn: string;
  description: string;
  uqc: string;
  qty: number;
  concessional: boolean;
  rate: number | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number | null;
  cess: number;
  /**
   * The row as the portal auto-populated it (GSTR-9 Tables 17 / 18, pulled with the system-computed
   * figures; portalHsn.ts). Set only on rows brought in from the portal; a cell that now differs is
   * shown as typed over the portal. Absent on typed, pasted or imported rows.
   */
  portal?: Omit<HsnRow, 'id' | 'portal'>;
}

/** Where a working's Table 17 / 18 rows last came from the portal (portalHsn.ts). */
export interface HsnPortalMeta {
  /** When the extension saved the portal's HSN summary (gst_filed_returns.updated_at of GSTR9_CALC). */
  pulledAt: string | null;
  /** When the rows were written into the working. */
  appliedAt: string;
  rows: number;
  taxable: number;
}

export interface OtherReversalRow {
  id: string;
  description: string;
  i: number;
  c: number;
  s: number | null;
  x: number;
  f?: Formulas;
}

/** One tax period of the Rule 42 working: what staff type over the defaults. Every null = the default. */
export interface Rule42Month {
  /** E, exempt supplies — null = as-filed GSTR-3B 3.1(c) (3.1(e) non-GST left out, firm position 11 Dec 2026). */
  e: number | null;
  /** F, total turnover in the State — null = 3.1(a) + (b) + (c) (3.1(e) left out). */
  f: number | null;
  /** T1 to T4 — null = the year's tagged credit spread over the months by their share of T. */
  t1: TaxIn | null;
  t2: TaxIn | null;
  t3: TaxIn | null;
  t4: TaxIn | null;
  /** Capital goods credit inside the month's 4A, left out of T (Rule 43's) — null = spread. */
  cg: TaxIn | null;
  /** The Rule 42 part of the month's 4(B)(1) — what was actually reversed. null = nil. */
  reversed: TaxIn | null;
  /** Rule 88B(3): the credit ledger never fell below the short reversal, so no interest. */
  notUtilised: boolean;
  notUtilisedReason: string;
  /** The Rule 43 part of the month's 4(B)(1) — Te actually reversed. null/absent = nil. */
  reversed43?: TaxIn | null;
}

export interface Rule42Doc {
  /** The working is on: 7C comes from it. Off = 7C as typed in Table 7. */
  enabled: boolean;
  /** D2 (5% of C2 for non-business use) — off unless the client uses common credit partly for non-business. */
  d2: boolean;
  d2Reason: string;
  /** MM/YYYY of the GSTR-3B that carries the annual true-up — null = September after the FY. */
  postingPeriod: string | null;
  /** 7C only, typed on Table 7 before 31 Dec 2026 — null = the working's final figure. No screen writes it now: over42 does. */
  final7C: TaxIn | null;
  /**
   * The turnover method (E ÷ F) of Rules 42 and 43 — absent/true = on. A builder whose credit is all
   * project credit (apportioned by carpet area in the approved Builder ITC Reversal working) turns it off.
   */
  turnover?: boolean;
  /** 7D only, typed on Table 7 before 31 Dec 2026 — null/absent = the Rule 43 working's Σ Te. No screen writes it now: over43 does. */
  final7D?: TaxIn | null;
  /** The year's final Rule 42 / 43 reversal typed over the computed one (reversalOverride.ts, §72): counts in 7C / 7D, Payables and interest. */
  over42?: import('./reversalOverride').ReversalOverride | null;
  over43?: import('./reversalOverride').ReversalOverride | null;
  /**
   * Builder on Partial ITC: Rules 42 / 43 by carpet area, project by project (builderCarpet.ts, §6 position 45).
   * Absent/true = on for such a client; false = switched off (the turnover method as for any client).
   */
  carpet?: boolean;
  months: Record<MonthKey, Rule42Month>;
  note: string;
}

export interface Gstr9ManualDoc {
  /** Rule 86B (rule86b.ts): the AI's reading of the kind of body, and an exception recorded with its evidence. */
  r86b?: import('./rule86b').R86bDoc | null;
  /** Rule 86B: the client's decision not to pay the shortfall, with its mail (duty exempt_annual_rule86b; not an exception). */
  r86bClient?: import('./rule86b').R86bClientDecision | null;
  /** 6A1 — ITC of a preceding FY availed in this FY (other than reclaim). null = use Last Year Effect. */
  t6A1: TaxIn | null;
  /** 6G override — null = portal 6G. */
  t6G: TaxIn | null;
  t6K: TaxIn;
  t6L: TaxIn;
  t6M: TaxIn;
  t7: {
    r37: TaxIn;
    r37A: TaxIn;
    r38: TaxIn;
    r39: TaxIn;
    r42: TaxIn;
    r43: TaxIn;
    /** 7E s.17(5) — null = as-filed GSTR-3B 4B(1) total. */
    s17_5: TaxIn | null;
    tran1: TaxIn;
    tran2: TaxIn;
    /** Description of the computed 7H1 line (suspended-ITC reversals from Duties & Taxes). */
    otherDesc: string;
    /** The books' suspended-ITC reversals the GSTR-3B had already left out of 4A are kept out of 7H1 (itcStop.ts). */
    revInside4A?: boolean;
    /** Further 7H lines staff add by hand. */
    otherExtra: OtherReversalRow[];
  };
  /** 8C typed — null = Table 13 less the import of goods in 8H1 (table8Imports.ts). */
  t8C?: TaxIn | null;
  /** 8E / 8F: nil and not typed = the ITC that lapsed, as far as 8D holds it (table8Lapsed.ts). */
  t8E: TaxIn;
  t8F: TaxIn;
  /** A person typed the row, a nil included. */
  t8Typed?: { E?: boolean; F?: boolean };
  /** 8G IGST (and cess) paid on imports as per the bills of entry — null = 8H + 8H1 (nothing lapses). */
  t8G: TaxIn | null;
  /** IGST and cess of import of goods availed next year: the part of Table 13 that 8C leaves out (table8Imports.ts). */
  t8H1: TaxIn;
  /** "None of Table 13 is import of goods": the IGST and cess it held when a person said so. */
  t8NoImport?: { i: number; x: number } | null;
  /** Table 9 tax payable override per head — null = portal payable (or 4N tax when no portal figure). */
  t9Payable: Record<Table9Head, number | null>;
  t10: ValTax;
  t11: ValTax;
  /**
   * Table 12 — the ITC of this FY reversed in the next FY's GSTR-3B, typed. null = not typed (nil);
   * a working locked under the old rule (ctx.t12Legacy) reads null as MAX(7J − books ITC, 0).
   */
  t12: TaxIn | null;
  /** Table 13 — typed; the ITC reco suggests MAX(books ITC − 7J, 0) (GSTR 9-INPUT row 28). */
  t13: TaxIn;
  t14: Record<'igst' | 'cgst' | 'sgst' | 'cess' | 'interest', { payable: number; paid: number }>;
  /** Rule 42 working (ITC reco › Rule 42/43). Optional: docs saved before 23 Nov 2026 have none. */
  r42?: Rule42Doc;
  /** ITC on kasar / vatav, discounts received and balances written off (ITC reco › Write-offs & discounts, writeOffItc.ts). Optional: from 18 Dec 2026. */
  writeOffs?: WriteOffDoc;
  t15: {
    // The form's interest / penalty / late fee columns apply to refunds too; optional for docs saved before 24 Oct 2026.
    refundClaimed: Tax & Partial<Record<'interest' | 'penalty' | 'lateFee' | 'others', number>>;
    refundSanctioned: Tax & Partial<Record<'interest' | 'penalty' | 'lateFee' | 'others', number>>;
    refundRejected: Tax & Partial<Record<'interest' | 'penalty' | 'lateFee' | 'others', number>>;
    refundPending: Tax & Partial<Record<'interest' | 'penalty' | 'lateFee' | 'others', number>>;
    demandTotal: Tax & { interest: number; penalty: number; lateFee: number; others: number };
    demandPaid: Tax & { interest: number; penalty: number; lateFee: number; others: number };
    demandPending: Tax & { interest: number; penalty: number; lateFee: number; others: number };
  };
  /**
   * Where Table 15 was last filled from the portal's refunds and demands (18 Dec 2026, §19 of
   * docs/GSTR9_9C_WORKINGS.md, t15Portal.ts): when, on which reading of "the FY", how many applications
   * and orders, and the figures written then (a cell that differs now was typed over). Optional.
   */
  t15Portal?: {
    appliedAt: string;
    basis: 'in_fy' | 'of_fy';
    refunds: number;
    demands: number;
    /** Last successful refunds sync of the client when filled (null = never). */
    syncedAt: string | null;
    applied: Record<string, Record<string, number>>;
  };
  t16: {
    compositionSupplies: number;
    deemedSupply: ValTax;
    approvalNotReturned: ValTax;
  };
  t17: HsnRow[];
  t18: HsnRow[];
  /** Tables 17 / 18 brought in from the portal's auto-populated HSN summary (19 Dec 2026); absent until then. */
  hsnPortal?: Partial<Record<'t17' | 't18', HsnPortalMeta>>;
  /** Table 19 — late fee payable and paid (Central / State). */
  t19: Record<'cgst' | 'sgst', { payable: number; paid: number }>;
  /** 5I/5J/5K books-side debit notes & amendments to Table 5 (rare; default 0). */
  t5Extra: { dr_nt: number; amd_pos: number; amd_neg: number };
  /** 4F advances / 4J–4L on the books side not in a Sales ledger (rare; default 0) — added to the Part A buckets in GSTR 9-OUTPUT. */
  t4BooksExtra: { at: ValTax; dr_nt: ValTax; amd_pos: ValTax; amd_neg: ValTax };
  /**
   * The GSTR-1A effect (10 Dec 2026, §6 position 48 of docs/GSTR9_9C_WORKINGS.md): what the
   * GSTR-1A returns of the year added to or took off each Table 4 / Table 5 row of the GSTR-1,
   * where the portal's system-computed GSTR-9 does not carry it. Added to the portal's figures
   * (Table 4 = portal + this; Table 5's portal cross-check likewise), signed. Optional: stored only
   * once typed, and only by the Firm Admin or a GST Manager (the duty edit_annual_gstr1a_effect, DUTY_LOCKED_FIELDS, sourceLock.ts).
   */
  g1a?: Gstr1AEffect;
  /**
   * Supplies of an earlier FY that this FY's returns declared (17 Dec 2026, §6 position 49): taken off the
   * portal's Tables 4 and 5 (Table 4 = portal + GSTR-1A effect − this). Optional; only holders of the duty
   * edit_annual_prior_fy_supplies type it (DUTY_LOCKED_FIELDS, sourceLock.ts).
   */
  prevFy?: PrevFySupplies;
  /**
   * This FY's supplies left out of GSTR-1 / 3B, declared in GSTR-9 Table 4 with the tax paid by DRC-03 (17 Dec 2026,
   * §6 position 50): added to Table 4 and to Table 9's payable. Only holders of edit_annual_additional_liability.
   */
  addl?: AdditionalLiability;
  /**
   * The last summary of why the final GSTR-9 differs from the portal's system-computed one
   * (GSTR-9 step, src/lib/gstr9/variance.ts; §12 of docs/GSTR9_9C_WORKINGS.md). Optional:
   * docs saved before 26 Nov 2026 have none.
   */
  varianceSummary?: VarianceSummary | null;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

/** Why the final GSTR-9 differs from the system-computed GSTR-9, as last summarised (variance.ts). */
export interface VarianceSummary {
  /** One or two sentences over every table. */
  overall: string;
  /** Per table of the form ("4", "5", "6", "8", "9"): why its figures differ. */
  tables: Array<{ table: string; summary: string }>;
  /** Differing cells no remark explains: the cell's id (e.g. "5D.t"), its label, and what is missing. */
  unexplained: Array<{ id: string; label: string; note: string }>;
  at: string;
  by: string | null;
  /** The GST Assistant, or the rules summary built in the browser. */
  source: 'ai' | 'rules';
  /** Digest of the differences and remarks it was written from: a different digest now = stale. */
  digest: string;
  /** Why the rules summary stands in for the assistant's, when it does. */
  note?: string;
}

// ---------------------------------------------------------------------------
// Annexures 1–4
// ---------------------------------------------------------------------------

export interface AnnexureOtherPayment {
  id: string;
  description: string;
  /** Output tax or input tax credit — how the payable is disclosed (default output). */
  side?: 'output' | 'input';
  i: number;
  c: number;
  s: number | null;
  x: number;
  f?: Formulas;
}

export interface AnnexuresDoc {
  /** Annexure-1 D9 "NET NON-GST INCOME AS PER P/L" — only if it is reported inside Table 4. */
  a1NonGstIncome: number;
  /** Annexure-1 row B "SALE RETURN AS PER P/L" (only if not already netted in PL-OUTPUT). */
  a1SaleReturn: ValTax;
  /** Annexure-3 row 2 "RCM TO BE PAID" — null = suggested MAX(books − portal, 0). */
  a3RcmToPay: TaxIn | null;
  /** Annexure-3 row 3 "EXCESS ITC CLAIMED AS PER RECO" — null = suggested Table 12. */
  a3ExcessItc: TaxIn | null;
  /** Annexure-3 row 4 "ANY OTHER PAYMENT". */
  a3Other: AnnexureOtherPayment[];
  /**
   * Superseded: what is paid now comes only from the set-off register
   * (payables.ts — an imported DRC-03 or a GSTR-3B effect with its copy).
   * Kept so older saved docs still load; not read by the engine.
   */
  a3AlreadyPaid: TaxIn;
  /** Annexure-4 — previous FY's GSTR-9 clauses 8 (8C), 10, 11, 12, 13. */
  a4: Record<'c8' | 'c10' | 'c11' | 'c12' | 'c13', TaxIn>;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// GSTR-9C (official tables) — manual cells only
// ---------------------------------------------------------------------------

/** Value + tax row of the 9C rate-wise tables (Tables 9, 11 and Part V). */
export type RateWiseRow = ValTax;

// Row keys follow GSTR_9C_Offline_Utility.xlsm v2.8 (verified 27 Aug 2026), unchanged in v2.9 (FY 2025-26, verified 23 Nov 2026).
export const GSTR9C_T5_KEYS = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'] as const;
export type Gstr9cT5Key = (typeof GSTR9C_T5_KEYS)[number];
/** Table 5 rows that are subtracted to reach P (the rest are added): =A+B+C+D-E+F-G-H-I+J-K-L+M+N+O. */
export const GSTR9C_T5_SUB: Gstr9cT5Key[] = ['E', 'G', 'H', 'I', 'K', 'L'];

export const GSTR9C_T9_RATE_KEYS = ['A', 'B', 'B1', 'C', 'D', 'E', 'F', 'G', 'H', 'H1', 'H2', 'I', 'J', 'K', 'K1', 'K2'] as const;
export type Gstr9cT9RateKey = (typeof GSTR9C_T9_RATE_KEYS)[number];
export const GSTR9C_T9_OTHER_KEYS = ['L', 'M', 'N', 'O'] as const;
export type Gstr9cT9OtherKey = (typeof GSTR9C_T9_OTHER_KEYS)[number];

export const GSTR9C_T11_KEYS = ['A', 'A1', 'B', 'C', 'D', 'D1', 'E', 'F', 'G', 'G1', 'G2', 'H', 'I', 'J', 'K'] as const;
export type Gstr9cT11Key = (typeof GSTR9C_T11_KEYS)[number];

export const GSTR9C_PARTV_KEYS = ['A', 'A1', 'B', 'C', 'D', 'D1', 'E', 'F', 'G', 'G1', 'G2', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'] as const;
export type Gstr9cPartVKey = (typeof GSTR9C_PARTV_KEYS)[number];

export const GSTR9C_T16_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const; // Central, State/UT, Integrated, Cess, Interest, Penalty
export type Gstr9cT16Key = (typeof GSTR9C_T16_KEYS)[number];


/** GSTR-9 as filed (see Gstr9cDoc.filedG9). */
export interface Gstr9FiledFigures {
  /** 5Q as the filed GSTR-9 gives it (5N + 10 − 11), typed in the 5Q cell. */
  turnover?: number | null;
  /** 9Q per head as the filed GSTR-9 gives it (Table 9 tax payable, plus Table 14 paid), typed in the 9Q cell. */
  paid?: Tax | null;
  /** The first layout (28 Nov 2026, a separate box), read when the above are absent. */
  t5N?: number | null;
  t10?: number | null;
  t11?: number | null;
  paid9?: Tax | null;
  paid14?: Tax | null;
}

export interface Gstr9cDoc {
  /** 5A override — null = audit report total from the Sales step (PL-OUTPUT D54), else books Part A+B. */
  t5A: number | null;
  /** 5B..5O adjustments, typed as positive amounts; GSTR9C_T5_SUB rows are subtracted. M/N/O may be negative. */
  t5: Record<Gstr9cT5Key, number>;
  /** The capital goods part of 5O (sale value outside the P&L revenue) — null/absent = from the register (Annexure-5). */
  t5OCg?: number | null;
  /** 5Q override — null = the GSTR-9 as filed (filedG9), else the working's GSTR-9 total turnover (5N + 10 − 11). */
  t5Q: number | null;
  /**
   * The GSTR-9 as filed on the portal, typed from its filed summary: what the portal checks 5Q and
   * 9Q against (28 Nov 2026). The working's GSTR-9 is computed from the books and can differ from
   * what was filed (even by paise), so the 9C needs these before it is verified, locked or exported.
   * Absent / null fields = not entered.
   */
  filedG9?: Gstr9FiledFigures | null;
  /**
   * Builder clients: the customer-advance roll-forward (null = not used). While set it fills
   * 5B, 5C, 5H, 5I, 5J and 5O and the typed values of those rows are not used
   * (src/lib/gstr9/builderAdvances.ts).
   */
  builderAdv?: BuilderAdvanceDoc | null;
  t6Reasons: string;
  /** 7B/7C/7D/7D1 overrides — null = derived from GSTR-9 Table 5. */
  t7: Record<'B' | 'C' | 'D' | 'D1', number | null>;
  /** 7F override — null = GSTR-9 taxable turnover (4N − 4G − 4G1, + 10 − 11). */
  t7F: number | null;
  t8Reasons: string;
  /** Table 9 rate rows — null = derived from books (PL-OUTPUT Part A by rate; RC rows from RCM Part B). */
  t9: Record<Gstr9cT9RateKey, RateWiseRow | null>;
  /** Table 9 L–O (interest, late fee, penalty, others) — typed. */
  t9Other: Record<Gstr9cT9OtherKey, Tax>;
  /** 9Q override — null = the GSTR-9 as filed (Table 9 payable + Table 14 paid), else the working's. */
  t9Q: Tax | null;
  t10Reasons: string;
  /** 11H to 11K typed. The rate rows are filled from Payables (c9Additional.ts); a figure here is one typed before 24 Dec 2026. */
  t11: Record<Gstr9cT11Key, RateWiseRow>;
  /** Table 11 rate rows typed over the working (absent = filled from Payables). */
  t11Over?: Partial<Record<Gstr9cT11Key, RateWiseRow>> | null;
  /** 12A/12B/12C overrides — null = books NET ITC / GSTR-9 6A1 / Table 13 less Table 12. */
  t12A: Tax | null;
  t12B: Tax | null;
  t12C: Tax | null;
  t13Reasons: string;
  t15Reasons: string;
  /** 16F typed. 16A to 16E are filled from Payables (c9Additional.ts); a figure here is one typed before 24 Dec 2026. */
  t16: Record<Gstr9cT16Key, number>;
  /** 16A to 16E typed over the working (absent = filled from Payables). */
  t16Over?: Partial<Record<Gstr9cT16Key, number>> | null;
  partV: Record<Gstr9cPartVKey, RateWiseRow>;
  /** Home sheet of the 9C utility: "Name of Act, if you are liable to audit under any Act" (at most 30 characters; JSON `act_name`). */
  actName: string;
  certification: Record<
    | 'place'
    | 'signatory_name'
    | 'membership_no'
    | 'signature_date'
    | 'building_no'
    | 'floor_number'
    | 'premises_name'
    | 'road_street'
    | 'city_town_locality'
    | 'district'
    | 'state'
    | 'pin_code'
    | 'pan',
    string
  >;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// Notice format — the cells the Excel types
// ---------------------------------------------------------------------------

export interface NoticeDoc {
  /** 16B deemed supplies / 16C unreturned goods / 15G pending demands — null = from GSTR-9 Tables 15/16. */
  deemedSupplies: TaxIn | null;
  unreturnedGoods: TaxIn | null;
  pendingDemands: TaxIn | null;
  /** Differential tax paid on amendments related to the previous FY, paid in this FY (previous FY Table 14). */
  prevYearT14: TaxIn;
  /** Previous FY's 8C brought forward — null = Annexure-4 clause 8. */
  prevYear8C: TaxIn | null;
  /** 4(D) ineligible ITC override — null = as-filed GSTR-3B 4D. */
  ineligible4D: TaxIn | null;
  /** Ineligible u/s 16(4) (supplier filed after the cut-off). */
  ineligible164: TaxIn;
  /** 4A(5) / 4B(2) overrides — null = as-filed GSTR-3B. */
  itcUsed4A5: TaxIn | null;
  reversed4B2: TaxIn | null;
  /** Expressions staff typed into this doc's fixed-row grids, keyed by field path (e.g. "t9.E.c"). */
  f?: Formulas;
}

// ---------------------------------------------------------------------------
// Justifications + settings
// ---------------------------------------------------------------------------

/**
 * What a remark on a difference line means for GSTR-9 (remarkEffects.ts, §10 of
 * docs/GSTR9_9C_WORKINGS.md). next_fy_* are this FY's Part V tables (10, 11, 12,
 * 13): given effect in next FY's returns, and carried into next FY's working.
 */
export type RemarkEffectKind =
  | 'next_fy_t10'
  | 'next_fy_t11'
  | 'next_fy_t12'
  | 'next_fy_t13'
  | 'prev_fy_itc'
  | 'pay_drc03'
  | 'timing'
  | 'no_effect';

export interface RemarkEffect {
  kind: RemarkEffectKind;
  /** Positive amounts; taxable value only for Tables 10 / 11. */
  amount: ValTax;
  summary: string;
  /** Where it goes in this FY's GSTR-9. */
  thisFy: string;
  /** What next FY's GSTR-9 does with it (null: nothing). */
  nextFy: string | null;
  source: 'ai' | 'rules';
  confidence: 'high' | 'medium' | 'low';
  /** What the reading leaves unclear, if anything. */
  question?: string;
  /** The remark as it read when suggested — a changed remark is read again. */
  remark: string;
  suggestedAt: string;
  status: 'suggested' | 'applied' | 'dismissed';
  /** Applied: whether the amount was added to the table (false: it was already in it, recorded only). */
  wrote?: boolean;
  /** Applied: the amount added to the table, taken off again by Undo. */
  written?: ValTax;
  /** Applied to a Table 12 still on its computed figure: Undo puts it back on the computed figure. */
  restoreComputed?: boolean;
  decidedBy?: string | null;
  decidedAt?: string;
}

/** What happened to a books-vs-portal difference (bvpRule.ts, 11 Dec 2026). */
export type BvpDisposition = 'drc03' | 't10' | 't11' | 'wrong_row' | 'value_only' | 'paid_more' | 'timing' | 't12' | 't13' | 'lapsed' | 'rev3b' | 'prev6a1' | 'prev_fy' | 'prev_excess';

export interface BvpSplitPart {
  disposition: BvpDisposition;
  amount: ValTax;
}

export interface Justification {
  text: string;
  /** Books-vs-portal lines only: what happened to the difference. Without it such a line stays open (bvpRule.ts). */
  disposition?: BvpDisposition;
  /**
   * Books-vs-portal lines only: the difference split across two or more dispositions (18 Dec 2026), e.g. IGST
   * reversed next FY (Table 12) and CGST / SGST paid through DRC-03. Each part's `amount` is how much of the
   * difference it covers per head (and value), read along the line's difference (a minus runs the other way);
   * the parts add up to the whole difference. When present, `disposition` is not set (bvpRule.ts splitOf).
   */
  split?: BvpSplitPart[];
  /** The difference (per head) the justification was written against — reopens when it moves. */
  diffAt: ValTax;
  by: string | null;
  at: string;
  /** The effect read from the remark (suggested, applied or dismissed). Optional: older reasons have none. */
  effect?: RemarkEffect;
  /** Saved word for word as the assistant's ready remark: never read into GSTR-9C (docs §52, §55). */
  ready?: true;
}

export interface JustificationsDoc {
  lines: Record<string, Justification>;
}

export interface SettingsDoc {
  /** Per-head tolerance in rupees below which a difference needs no reason. */
  tolerance: number;
  /**
   * The part-year period the working was last prepared for (activePeriod.ts label), recorded when the
   * client's dates make it a part-year working; a later change of the dates is then a recorded change.
   */
  coveredPeriod?: string;
}

// ---------------------------------------------------------------------------
// The preparer's self-validation (selfCheck.ts has the questions and rules)
// ---------------------------------------------------------------------------

export type SelfCheckAnswer = 'yes' | 'no' | 'na';

export interface SelfCheckEntry {
  answer: SelfCheckAnswer;
  /** Required for No: why, and what is being done about it. */
  note: string;
  by: string | null;
  at: string;
}

export interface SelfCheckSubmitted {
  at: string;
  by: string | null;
  /** Every question that applied when it was marked prepared. */
  required: string[];
  /** Open differences the app found, and GSTR-9C portal JSON errors (when 9C is filed). */
  open: number;
  jsonErrors: number;
  /** Table 17 check (hsnCheck.ts): what its taxable value must tie to (5N − 5F) and the tolerance; the database sums the rows itself. Absent before 1 Dec 2026. */
  hsn?: { expected: number; tolerance: number; ok: boolean };
  /** Write-off ledgers (kasar / vatav, discounts, creditors written back) not yet decided, and rows or checks still open (writeOffItc.ts); the database refuses Mark prepared above nil. Absent before 18 Dec 2026. */
  writeoffOpen?: number;
  /** The ITC remarks as checked at Mark prepared (docs §57); the database refuses one to be corrected without an answer, and a check of earlier sheets. Absent before 31 Dec 2026. */
  itcRemarks?: ItcRemarksSubmitted;
}

/** An ITC remark the check calls wrong, kept by the preparer with a reason (docs §57). */
export interface RemarkAnswer { note: string; by: string | null; at: string; /** remarkPrint of the remark it was given for. */ of: string }

export interface ItcRemarksSubmitted {
  /** Every remark still to be corrected, with why the preparer keeps it. */
  wrong: Array<{ key: string; label: string; remark: string; why: string; answer: string }>;
  /** read = the assistant read these very remarks; not_read = it could not, so only the app's checks stand; none = nothing to read. */
  ai: 'read' | 'not_read' | 'none';
  /** Why it could not. */
  aiNote?: string;
  /** The version of each sheet it was checked on. */
  versions: Partial<Record<DocKey, number>>;
}

export interface SelfCheckDoc {
  answers: Record<string, SelfCheckEntry>;
  /** Written by Mark prepared; read by the database. */
  submitted: SelfCheckSubmitted | null;
  /** By difference line: ITC remarks kept although the check calls them wrong, and why. */
  remarkAnswers?: Record<string, RemarkAnswer>;
  /** Table 17 check stamped just before Verify and Lock (and Mark prepared): 5N − 5F and the tolerance; the database re-sums Table 17 against it (20261202120000). */
  hsnCheck?: { expected: number; tolerance: number; at: string; by: string | null };
  /**
   * Books-vs-portal ties stamped just before Verify and Lock (bvpRule.ts, 11 Dec 2026): the database refuses
   * Verify / Lock of a GSTR-9-only client (file9c false) while open or untied is above nil, and checks
   * Table 17 only for such a client (20261211170000).
   */
  tieCheck?: { file9c: boolean; open: number; untied: number; itcOpen?: number; hsnOk: boolean; at: string; by: string | null };
}

// ---------------------------------------------------------------------------
// The full set of docs for one (client, FY)
// ---------------------------------------------------------------------------

export interface AnnualReturnDocs {
  sales: SalesDoc;
  purchases: PurchasesDoc;
  duties_output: DutiesOutputDoc;
  duties_input: DutiesInputDoc;
  rcm: RcmDoc;
  portal: PortalDoc;
  gstr9: Gstr9ManualDoc;
  annexures: AnnexuresDoc;
  gstr9c: Gstr9cDoc;
  notice: NoticeDoc;
  justifications: JustificationsDoc;
  settings: SettingsDoc;
  selfcheck: SelfCheckDoc;
}

export type DocKey = keyof AnnualReturnDocs;

export const DOC_KEYS: DocKey[] = [
  'sales',
  'purchases',
  'duties_output',
  'duties_input',
  'rcm',
  'portal',
  'gstr9',
  'annexures',
  'gstr9c',
  'notice',
  'justifications',
  'settings',
  'selfcheck',
];

export interface WorkspaceContext {
  clientName: string;
  gstin: string;
  financialYear: string;
  /** Builder on the NO_ITC scheme — zero ITC is expected, not a gap. */
  noItcBuilder: boolean;
  /** QRMP client (registration type IFF): GSTR-3B is filed quarterly. */
  quarterly?: boolean;
  /** Quarter-end months of the FY whose GSTR-3B is quarterly, from the scheme in force then
   *  (client_scheme_history, qrmpQuarters.ts). Given, it decides per quarter in place of `quarterly`. */
  quarterlyEnds?: MonthKey[];
  /** Those of `quarterlyEnds` only the portal's filing record shows, against the client master's scheme
   *  (portalQuarterEnds, qrmpQuarters.ts): the screens say so. */
  quarterlyFromPortal?: MonthKey[];
  /** Verified or locked before 25 Dec 2026: RCM is still compared month by month for a quarterly filer. */
  rcmMonthwise?: boolean;
  /**
   * GSTR-9C is not being filed for this FY (applicability.ts says so): its form reasons
   * (Tables 6, 8, 10, 13, 15) are then not required. Unknown or omitted = required.
   */
  no9c?: boolean;
  /** Live set-offs from the payable register (payables.ts); none when omitted. */
  setOffs?: Array<{ side: 'output' | 'input'; method: 'drc03' | 'gstr3b'; tax: Tax; gstr3bPeriod?: string | null; gstr3bTable?: string | null; reference?: string | null; docDate?: string | null }>;
  /**
   * The client's capital goods register (capital_goods_register, all years); the engine takes the
   * assets disposed of in this FY (s.18(6), capitalGoods.ts). None when omitted.
   */
  capitalGoods?: CapitalGoodsAsset[];
  /** Builder clients: the approved Builder ITC Reversal workings (all years); the engine takes those posted in this FY. */
  builderReversals?: import('./builderReversal').BuilderReversalWorking[];
  /**
   * The months the client was active in the FY (activePeriod.ts: registration, cancellation,
   * Inactive from). Months outside it are never asked for; figures found there are flagged.
   * All twelve when omitted.
   */
  activeMonths?: MonthKey[];
  /**
   * The working is locked (reviewed) — keep its Table 12 on the rule it was reviewed under: an untyped
   * Table 12 is MAX(7J − books, 0), and Annexure-3 row 3 suggests Table 12. Unlocked workings type Table 12.
   */
  t12Legacy?: boolean;
  /** The working was locked before 11 Dec 2026: Rule 42's T keeps the 4A total base (r42BaseRule.ts). */
  r42BaseLegacy?: boolean;
  /**
   * The filed GSTR-9 as pulled from the portal (filedG9Ties.ts): 5Q, 7F, 9Q, 12E and 14S come from it and
   * cannot be typed (10 Dec 2026). Null / absent = not pulled; ignored when its financialYear differs.
   */
  filedG9?: import('./filedG9Ties').FiledG9Ties | null;
  /**
   * The working was locked before 5Q / 7F / 9Q / 12E / 14S were read from the pulled filed GSTR-9: it keeps
   * the figures it was reviewed with (typed filedG9 and overrides). Unlocked workings follow the portal.
   */
  g9TieLegacy?: boolean;
  /**
   * The working was locked before books-vs-portal differences needed a disposition (bvpRule.ts, 11 Dec 2026):
   * a remark alone closes them, as when it was reviewed. Unlocked workings follow the rule.
   */
  bvpLegacy?: boolean;
  /**
   * The working was locked before Rule 43's shortfall reached Payables without the Rule 42 switch (payables.ts,
   * 12 Dec 2026): both stay on the switch, as when it was reviewed. Unlocked workings follow the rule.
   */
  payR43Legacy?: boolean;
  /**
   * The working was locked before Rule 42's still-to-reverse reached Payables without its switch (payables.ts,
   * 14 Dec 2026): with the switch off it stays flagged "not carried", as when it was reviewed.
   */
  payR42Legacy?: boolean;
  /** Locked, and its input payables paid, before Rule 42 / 43 interest stopped on what is no longer due (lateReversal.ts, §70). */
  lateReversalLegacy?: boolean;
  /**
   * The working was locked before books-vs-portal lines closed as "Paid through DRC-03" reached Payables as their
   * own line (payables.ts, 18 Dec 2026): it keeps them listed beside the payable only, as when it was reviewed.
   */
  payDrc03Legacy?: boolean;
  /** Locked before CG_DRC03_FROM (payables.ts): a capital goods shortfall paid by DRC-03 stays in 7H, not in Payables. */
  cgDrc03Legacy?: boolean;
  /** Rule 86B (rule86b.ts): the FY's GSTR-3Bs pulled from the portal; undefined = not read yet. */
  r86bReturns?: import('./rule86b').R86bReturn[];
  /** Rule 86B exceptions (b) / (c): the client's refund applications synced from the portal. */
  r86bRefunds?: import('./rule86b').R86bRefund[];
  /** Locked before R86B_FROM (payables.ts): no Rule 86B check, as when it was reviewed. */
  r86bLegacy?: boolean;
  /** Locked before C9_AUTO_FROM (c9Additional.ts): GSTR-9C Tables 11 and 16 stay as typed. */
  c9AutoLegacy?: boolean;
  /** Locked before ITC_STOP_FROM (itcStop.ts): ITC differences close as when it was reviewed. */
  itcStopLegacy?: boolean;
  /** Locked before YEAR_TOTAL_FROM (yearTotal.ts): each month of Duties & Taxes and RCM asks for its reason, as when it was reviewed. */
  yearTotalLegacy?: boolean;
  /** Locked before REASON_SIDE_FROM (bvpRule.ts): a reason that runs against its difference still closes it. */
  reasonSideLegacy?: boolean;
  /** Verified or locked before RCM_PAID_FROM (rcmPaid.ts): ITC of the whole books RCM, paid in the year or not. */
  rcmPaidLegacy?: boolean;
  /** Verified or locked before RCM_PORTAL_FROM (rcmPaid.ts): ITC of the books RCM less what was not paid, not of 3.1(d) itself. */
  rcmPortalLegacy?: boolean;
  /** Verified or locked before T8_LAPSED_FROM (table8Lapsed.ts): 8E and 8F stay as typed, not filled from the lapsed ITC. */
  t8LapsedLegacy?: boolean;
  /** Locked before ROWS_FROM and filed, or its filing not read (rightRows.ts): 6E, 6F, 7A and 7H1 stay in the rows they were reviewed in. */
  rowsLegacy?: boolean;
  /** Table 4(A) row by row of the pulled GSTR-3Bs and the GSTR-2Bs' reverse charge (rightRowsLoad.ts); absent until read. */
  rowSrc?: import('./rightRows').RowSources | null;
  /** Verified or locked before T8_IMPORT_FROM (table8Imports.ts): how much of Table 13 is import is pointed out, not asked. */
  t8ImportLegacy?: boolean;
  /** Locked before C9_ITC12_FROM (c9Itc12.ts): GSTR-9C 12B stays the last-year effect less 6A1, 12C the working's Table 13. */
  c9Itc12Legacy?: boolean;
  /** Locked before WOFF_FROM (writeOffItc.ts): the write-off working's ITC and interest stay out of Payables, as when it was reviewed. */
  woffLegacy?: boolean;
  /** Builder on the PARTIAL_ITC scheme: Rules 42 / 43 go by carpet area (builderCarpet.ts). */
  partialItcBuilder?: boolean;
  /** Its projects, dated areas and profile areas (builderCarpetStore.ts). */
  builderCarpet?: import('./builderCarpet').BuilderCarpetData | null;
  /** Locked before CARPET_FROM (builderCarpet.ts): 7C / 7D / 7E stay as reviewed, no carpet working. */
  carpetLegacy?: boolean;
  /** Locked before CARPET_BOOKS_FROM (builderCarpet.ts): books are compared with the GSTR-3B before the residential-area reversal. */
  carpetBooksLegacy?: boolean;
  /** Locked before C9_KNOWN_FROM (c9Itc12.ts): GSTR-9C 12F and 14T keep the reasons as reviewed. */
  c9KnownLegacy?: boolean;
  /** Locked before the rules on what a GSTR-9C remark may say (remarkRules.ts, docs §84): its remarks do not open a line again. */
  c9RemarkLegacy?: boolean;
  /** Locked before ITC remarks were compared with the reason picked (itcClaims.ts, docs §87). */
  itcWordsLegacy?: boolean;
  /** Locked before NO_ITC_FROM (noItcBuilder.ts): a no-ITC builder's figures stay as reviewed. */
  noItcLegacy?: boolean;
  /**
   * Interest u/s 50 up to this ISO date (interest50.ts, annual_return_interest_dates): every interest line of
   * the working runs to it. Absent = each working's default (the posting period's due date, 31 December).
   */
  interestTo?: string | null;
  /** The filed GSTR-3Bs and both ledgers as pulled, for the interest the working finds by itself (autoInterest.ts); absent until read = none found. */
  interestSrc?: import('./autoInterest').InterestSources | null;
  /** Interest lines of Payables left out or amended by a person, by line key. */
  interestOverrides?: Record<string, import('./autoInterest').InterestOverride> | null;
  /** Locked before INTEREST_AUTO_FROM (autoInterest.ts): that interest is shown beside the payable, not added. */
  interestAutoLegacy?: boolean;
}

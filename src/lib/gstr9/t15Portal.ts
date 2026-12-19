// GSTR-9 Table 15 (particulars of demands and refunds) from what the Notices &
// Litigation sync already holds (18 Dec 2026, §23 of docs/GSTR9_9C_WORKINGS.md).
// Kunal: "in this pull from portal button, also pull refund data directly from
// portal into our GSTR-09 so team should not handle the entire things".
//
// Pure: the loader (t15PortalLoad.ts) hands in the client's refund applications
// with their case folder (RFD-01, RFD-04, RFD-06, PMT-03 as the portal returned
// them), the demand orders (DRC-07, head-wise from gst_notices.demand), the
// payments recorded against those cases (DRC-03, pre-deposit) and the appeals
// filed against the orders (APL-01 paidamt), and gets back the seven rows and,
// for every one, the line it came from.
//
// The elected positions (the form's instructions, read with ICAI's guide):
//   - 15A claimed: the refund applications FILED in the FY (ARN date), whatever
//     period they are for, each at the RFD-01's own head-wise claim. An
//     application withdrawn (RFD-01W) is no claim; one met by a deficiency memo
//     (RFD-03) with no order is treated as not filed (rule 90(3)): its fresh
//     application is the claim.
//   - 15B sanctioned: the RFD-06's gross sanctioned amount (before adjustment
//     against dues and before the provisional refund is netted off), else an
//     RFD-04 provisional sanction while no RFD-06 has issued.
//   - 15C rejected: the RFD-06's inadmissible amount, else a PMT-03 re-credit of
//     a rejected amount.
//   - 15D pending: claimed less sanctioned and rejected for an application with
//     no final order (RFD-06), so it excludes the provisional refund received,
//     as the instruction to Table 15 says.
//   - 15E demand: the orders confirming a demand (DRC-07) ISSUED in the FY, at
//     the order's own head-wise tax, interest, penalty, late fee and others.
//   - 15F paid: what is recorded as paid against those orders: the pre-deposit
//     of an appeal against the order (APL-01 paid amount), and DRC-03s / pre-
//     deposits recorded on the notices of the order's case. Never above E.
//   - 15G pending: E less F, head by head.
// The other reading of "for the FY" (refunds for a period of the FY, demands for
// the FY's disputes) is the basis 'of_fy', offered beside it.
//
// Self-contained (no app imports), so scripts/verify-gstr9-t15-portal.mjs runs it under node.

export type T15Basis = 'in_fy' | 'of_fy';
export type T15Key = 'refundClaimed' | 'refundSanctioned' | 'refundRejected' | 'refundPending' | 'demandTotal' | 'demandPaid' | 'demandPending';
export const T15_KEYS: T15Key[] = ['refundClaimed', 'refundSanctioned', 'refundRejected', 'refundPending', 'demandTotal', 'demandPaid', 'demandPending'];
export const T15_CODE: Record<T15Key, string> = {
  refundClaimed: '15A', refundSanctioned: '15B', refundRejected: '15C', refundPending: '15D',
  demandTotal: '15E', demandPaid: '15F', demandPending: '15G',
};

/** One row of Table 15: the four tax heads (Integrated, Central, State/UT, Cess) and the four others. */
export interface T15Cell { i: number; c: number; s: number; x: number; interest: number; penalty: number; lateFee: number; others: number }
export const T15_COLS: Array<keyof T15Cell> = ['i', 'c', 's', 'x', 'interest', 'penalty', 'lateFee', 'others'];
export type T15Figures = Record<T15Key, T15Cell>;

export const zCell = (): T15Cell => ({ i: 0, c: 0, s: 0, x: 0, interest: 0, penalty: 0, lateFee: 0, others: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;
export const addCell = (a: T15Cell, b: T15Cell): T15Cell => {
  const o = zCell();
  T15_COLS.forEach((k) => { o[k] = r2(a[k] + b[k]); });
  return o;
};
export const subCell = (a: T15Cell, b: T15Cell, floor = true): T15Cell => {
  const o = zCell();
  T15_COLS.forEach((k) => { o[k] = r2(floor ? Math.max(0, a[k] - b[k]) : a[k] - b[k]); });
  return o;
};
const minCell = (a: T15Cell, b: T15Cell): T15Cell => {
  const o = zCell();
  T15_COLS.forEach((k) => { o[k] = r2(Math.min(a[k], b[k])); });
  return o;
};
export const cellTotal = (c: T15Cell) => r2(T15_COLS.reduce((s, k) => s + c[k], 0));
export const cellIsZero = (c: T15Cell) => T15_COLS.every((k) => Math.abs(c[k]) < 0.005);

// ── reading the portal's shapes ───────────────────────────────────────────
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** One head's figures in any of the portal's spellings: tax|tx, intr|interest, pen|penalty, fee, oth|others. */
const headParts = (v: unknown) => {
  // The RFD-04 gives a head as a bare figure ({cgst: 1024925}): that is its tax.
  if (typeof v === 'number' || typeof v === 'string') return { tax: num(v), intr: 0, pen: 0, fee: 0, oth: 0 };
  const o = obj(v);
  return {
    tax: num(has(o, 'tax') ? o.tax : o.tx),
    intr: num(has(o, 'intr') ? o.intr : o.interest),
    pen: num(has(o, 'pen') ? o.pen : o.penalty),
    fee: num(o.fee),
    oth: num(has(o, 'oth') ? o.oth : o.others),
  };
};

/**
 * A head-wise block ({igst, cgst, sgst, cess} → parts) as a Table 15 row. `keys` names the blocks
 * (the RFD-01 calls them igrfclm, cgrfclm, sgrfclm, csrfclm); `pick` reads one level down (clmamt…).
 */
export function cellOfHeads(heads: unknown, keys: [string, string, string, string] = ['igst', 'cgst', 'sgst', 'cess'], pick?: string): T15Cell | null {
  const h = obj(heads);
  if (!keys.some((k) => has(h, k))) return null;
  const at = (k: string) => headParts(pick ? obj(h[k])[pick] : h[k]);
  const [I, C, S, X] = keys.map(at);
  // UTGST is the State/UT head on the form.
  const U = has(h, 'utgst') && h.utgst ? at('utgst') : { tax: 0, intr: 0, pen: 0, fee: 0, oth: 0 };
  const all = [I, C, S, X, U];
  return {
    i: r2(I.tax), c: r2(C.tax), s: r2(S.tax + U.tax), x: r2(X.tax),
    interest: r2(all.reduce((t, p) => t + p.intr, 0)),
    penalty: r2(all.reduce((t, p) => t + p.pen, 0)),
    lateFee: r2(all.reduce((t, p) => t + p.fee, 0)),
    others: r2(all.reduce((t, p) => t + p.oth, 0)),
  };
}

/** "25/11/2026 14:55:56", "04-12-2026", "2026-11-25" → "2026-11-25". */
export const isoDate = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

/** "2025-26" → its first and last day. */
export function fyBounds(fy: string): { from: string; to: string } {
  const y = Number(fy.slice(0, 4));
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}
const inFy = (iso: string | null, fy: string) => {
  if (!iso) return false;
  const b = fyBounds(fy);
  return iso >= b.from && iso <= b.to;
};
/** "202609" or "09-2026" or "2026-09" → the FY "2026-27". */
const fyOfPeriod = (p: unknown): string | null => {
  const s = str(p);
  if (!s) return null;
  let y: number; let mo: number;
  let m = /^(\d{4})(\d{2})$/.exec(s);
  if (m) { y = +m[1]; mo = +m[2]; } else if ((m = /^(\d{2})[-/](\d{4})$/.exec(s))) { y = +m[2]; mo = +m[1]; } else if ((m = /^(\d{4})-(\d{2})/.exec(s))) { y = +m[1]; mo = +m[2]; } else return null;
  const start = mo >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};
/** "2019-2020", "2019-20", "FY 2019-20" → "2019-20". */
const normFy = (v: unknown): string | null => {
  const m = /(\d{4})\s*-\s*(\d{2,4})/.exec(str(v) ?? '');
  return m ? `${m[1]}-${m[2].slice(-2)}` : null;
};

// ── inputs ────────────────────────────────────────────────────────────────
/**
 * How the Notices & Litigation refund pages read one refund (refundModel.ts: outcomeOf / moneyOf over
 * loadRefundLedger), so Table 15 calls a refund sanctioned, part rejected, rejected, pending, withdrawn or
 * re-filed exactly as that tab does, with the same amounts. Its parts add up to `claimed`.
 */
export interface T15Ledger {
  /** The tab's word: Sanctioned, Part rejected, Rejected, With the officer, Needs action, Under appeal, Allowed on appeal, Withdrawn, Re-filed, Nil application, Closed. */
  outcome: string;
  /** The tab's status line (the portal status, or e.g. "Deficiency memo (RFD-03) · re-filed as …"). */
  stateLabel: string | null;
  claimed: number;
  sanctioned: number;
  /** Rejected by the order, then allowed on appeal. */
  appealed: number;
  rejected: number;
  /** Claimed on a refund still open with no order. */
  awaiting: number;
  withdrawn: number;
  /** Decided, but the order's figures are not read. */
  unread: number;
  refiledAs: string | null;
  /** This refund was filed on an appeal order against that refund (counted there). */
  onAppealOf: string | null;
  nil: boolean;
}
export interface T15RefundApp {
  arn: string; refund_type: string | null; status: string | null; claimed_amount: number | null; filed_date: string | null;
  ledger?: T15Ledger | null;
}
export interface T15FolderItem { case_id: string; folder_section: string | null; reference_number?: string | null; raw_json: unknown }
export interface T15DemandOrder {
  id: string;
  case_id: string | null;
  reference_number: string | null;
  form_code: string | null;
  issue_date: string | null;
  order_date: string | null;
  financial_year: string | null;
  amount_of_demand: number | null;
  /** gst_notices.demand: {igst|cgst|sgst|cess: {tax, interest, penalty, fee, others}}. */
  demand: unknown;
}
/** A notice of the client (any form), to find the notices of an order's case. */
export interface T15CaseNotice { id: string; case_id: string | null; form_code: string | null; issue_date: string | null }
export interface T15NoticePayment { notice_id: string; kind: string | null; drc03_arn: string | null; amount: number | null; paid_on: string | null }
export interface T15Drc03 {
  arn: string; igst_amount: number | null; cgst_amount: number | null; sgst_amount: number | null; cess_amount: number | null;
  interest_amount: number | null; penalty_amount: number | null; late_fee_amount: number | null; filed_date: string | null;
}
/** An APL-01 against an order: the order it names and the pre-deposit paid with it. */
export interface T15Appeal { arn: string | null; orderRef: string | null; paid: unknown; status: string | null }

export interface T15Input {
  financialYear: string;
  basis: T15Basis;
  refunds: T15RefundApp[];
  folder: T15FolderItem[];
  orders: T15DemandOrder[];
  notices: T15CaseNotice[];
  payments: T15NoticePayment[];
  drc03: T15Drc03[];
  appeals: T15Appeal[];
}

// ── outputs ───────────────────────────────────────────────────────────────
export interface T15RefundLine {
  arn: string;
  type: string | null;
  status: string | null;
  filedOn: string | null;
  /** The FY the refund is for (from the RFD-01's tax period), when known. */
  periodFy: string | null;
  claimed: T15Cell;
  sanctioned: T15Cell;
  rejected: T15Cell;
  pending: T15Cell;
  /** Where the sanction / rejection figures came from. */
  order: 'RFD-06' | 'RFD-04' | 'PMT-03' | null;
  /** Where the refund stands, in the Notices & Litigation tab's words. */
  outcome: string | null;
  /** The part of 15B allowed on appeal after the order rejected it. */
  appealed: number;
  included: boolean;
  /** Why it is left out, or what to check. */
  note: string | null;
}
export interface T15DemandLine {
  id: string;
  ref: string | null;
  caseId: string | null;
  issuedOn: string | null;
  disputeFy: string | null;
  demand: T15Cell;
  paid: T15Cell;
  pending: T15Cell;
  /** Each payment counted, in words. */
  payments: string[];
  included: boolean;
  note: string | null;
}
export interface T15Result {
  figures: T15Figures;
  refunds: T15RefundLine[];
  demands: T15DemandLine[];
  /** Lines to check before filing (head split missing, appeal decided, …). */
  warnings: string[];
}

const emptyFigures = (): T15Figures => Object.fromEntries(T15_KEYS.map((k) => [k, zCell()])) as T15Figures;
const fmt = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** The case folder items of one refund ARN, newest order first. */
function refundDocs(items: T15FolderItem[], arn: string) {
  const mine = items.filter((f) => f.case_id === arn);
  const dateOf = (f: T15FolderItem) => isoDate(obj(f.raw_json).refdt) ?? '';
  const sorted = [...mine].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  const rfd01 = mine.find((f) => has(obj(f.raw_json), 'refClaim'))
    ?? mine.find((f) => /RFD-01/i.test(str(obj(f.raw_json).formNo) ?? ''));
  const sdtls = (f: T15FolderItem) => obj(obj(f.raw_json).sdtls);
  const rfd06 = sorted.find((f) => has(sdtls(f), 'sancordervo'));
  const rfd04 = sorted.find((f) => has(sdtls(f), 'proordervo'));
  const pmt03 = sorted.filter((f) => has(sdtls(f), 'pmtordervo') && /reject/i.test(str(obj(sdtls(f).pmtordervo).ordertype) ?? ''));
  const anyDoc = sorted[0] ?? null;
  return { rfd01, rfd06, rfd04, pmt03, anyDoc, sdtls };
}

/** A total spread over the tax heads in the proportion of `ratio` (the claim's own split); the rounding goes to the largest head. */
export function allocHeads(total: number, ratio: T15Cell): T15Cell {
  const o = zCell();
  const heads = ['i', 'c', 's', 'x'] as const;
  const base = heads.reduce((t, h) => t + Math.max(0, ratio[h]), 0);
  if (!(total > 0) || base <= 0) return o;
  heads.forEach((h) => { o[h] = r2((total * Math.max(0, ratio[h])) / base); });
  const big = heads.reduce((a, h) => (ratio[h] > ratio[a] ? h : a), heads[0]);
  o[big] = r2(o[big] + total - heads.reduce((t, h) => t + o[h], 0));
  return o;
}
const near = (a: number, b: number) => Math.abs(a - b) < 1;

/**
 * One refund as the Notices & Litigation tab reads it (T15Ledger): which row its money goes to and how much,
 * and the portal's own head-wise figures (RFD-01 claim, RFD-06 order) to split it by head.
 */
function fromLedger(
  line: T15RefundLine, app: T15RefundApp, L: T15Ledger,
  docs: { claimed: T15Cell | null; r06: Obj | null; r04: Obj | null },
): T15RefundLine {
  if (L.onAppealOf) {
    line.note = `Filed on the appeal order against ${L.onAppealOf}: counted on that refund (allowed on appeal), as the Notices tab does.`;
    return line;
  }
  if (L.nil) { line.note = 'Nil refund application: nothing claimed.'; return line; }
  if (L.refiledAs) { line.note = `Deficiency memo (RFD-03), re-filed as ${L.refiledAs}: the claim counts on ${L.refiledAs}.`; return line; }
  if (L.withdrawn > 0 && near(L.withdrawn, L.claimed)) { line.note = 'Withdrawn (RFD-01W): not a claim.'; return line; }
  const status = `${app.status ?? ''} ${L.stateLabel ?? ''}`;
  if (/deficien|rfd-?03/i.test(status) && L.sanctioned + L.rejected + L.appealed === 0) {
    line.note = 'Deficiency memo (RFD-03) and no fresh RFD-01 on record yet (Notices: Needs action): not a claim until it is re-filed, rule 90(3).';
    return line;
  }
  // The claim's head split: RFD-01, else what an order states, else an export with payment of IGST is IGST.
  let ratio = docs.claimed;
  if (!ratio && /^EXPWP$/i.test(app.refund_type ?? '')) ratio = { ...zCell(), i: 1 };
  if (!ratio || cellIsZero(ratio)) {
    line.note = `${L.outcome}, claimed ${fmt(L.claimed)}, but the head-wise claim (RFD-01) is not on record: sync this client's refunds, or type it.`;
    return line;
  }
  line.included = true;
  const sanctionedT = L.sanctioned + L.appealed;
  line.claimed = docs.claimed && near(cellTotal(taxOnly(docs.claimed)), L.claimed) ? docs.claimed : allocHeads(L.claimed, ratio);
  // The RFD-06's own head-wise figures when they are the amounts the tab reads; else the tab's amounts split by the claim.
  if (docs.r06) {
    const amt = obj(docs.r06.sancamtdtl);
    const grs = cellOfHeads(amt, undefined, 'grsamt') ?? zCell();
    const prov = cellOfHeads(amt, undefined, 'provamt') ?? zCell();
    const inadm = cellOfHeads(amt, undefined, 'inadmamt') ?? zCell();
    line.order = 'RFD-06';
    const s06 = addCell(grs, prov);
    line.sanctioned = near(cellTotal(taxOnly(s06)), sanctionedT) ? s06 : allocHeads(sanctionedT, ratio);
    line.rejected = near(cellTotal(taxOnly(inadm)), L.rejected) ? inadm : allocHeads(L.rejected, ratio);
  } else {
    if (docs.r04) line.order = 'RFD-04';
    line.sanctioned = allocHeads(sanctionedT, ratio);
    line.rejected = allocHeads(L.rejected, ratio);
  }
  line.pending = allocHeads(L.awaiting, ratio);
  line.appealed = L.appealed;
  const notes: string[] = [];
  if (L.appealed > 0) notes.push(`${fmt(L.appealed)} rejected by the order and allowed on appeal: shown as sanctioned.`);
  if (L.unread > 0) notes.push(`${fmt(L.unread)} decided but the order's figures are not read: sync this client's refunds, or type it.`);
  if (L.withdrawn > 0) notes.push(`${fmt(L.withdrawn)} withdrawn.`);
  line.note = notes.join(' ') || null;
  return line;
}
const taxOnly = (c: T15Cell): T15Cell => ({ ...zCell(), i: c.i, c: c.c, s: c.s, x: c.x });

function refundLine(app: T15RefundApp, items: T15FolderItem[], fy: string, basis: T15Basis): T15RefundLine {
  const d = refundDocs(items, app.arn);
  const r01 = d.rfd01 ? obj(d.rfd01.raw_json) : {};
  const filedOn = app.filed_date ?? isoDate(r01.rfdSubDt);
  const periodRaw = r01.toRetPrd ?? (d.anyDoc ? obj(d.anyDoc.raw_json).toRetPrd : null);
  const periodFy = fyOfPeriod(periodRaw);
  const line: T15RefundLine = {
    arn: app.arn, type: app.refund_type, status: app.status, filedOn, periodFy,
    claimed: zCell(), sanctioned: zCell(), rejected: zCell(), pending: zCell(), order: null, included: false, note: null,
    outcome: app.ledger?.outcome ?? null, appealed: 0,
  };
  const inBasis = basis === 'in_fy' ? inFy(filedOn, fy) : (periodFy ?? (filedOn ? fyOfPeriod(filedOn.slice(0, 7)) : null)) === fy;
  if (!inBasis) {
    line.note = basis === 'in_fy' ? 'Not filed in this FY.' : 'Not for a period of this FY.';
    return line;
  }
  const status = app.status ?? '';
  // Claimed: the RFD-01's own head-wise claim, else the claim an order states.
  const r06 = d.rfd06 ? obj(d.sdtls(d.rfd06).sancordervo) : null;
  const r04 = d.rfd04 ? obj(d.sdtls(d.rfd04).proordervo) : null;
  const claimed = cellOfHeads(r01.refClaim, ['igrfclm', 'cgrfclm', 'sgrfclm', 'csrfclm'])
    ?? (r06 ? cellOfHeads(r06.sancamtdtl, undefined, 'clmamt') : null)
    ?? (r04 ? cellOfHeads(obj(r04.proamtdtl).clmamt) : null);
  if (app.ledger) return fromLedger(line, app, app.ledger, { claimed, r06, r04 });
  if ((r01.nilFile === true || /NIL Refund/i.test(str(r01.formDesc) ?? '')) && !num(r01.ttlRfdAmt) && !r06 && !r04) {
    line.note = 'Nil refund application: nothing claimed.';
    return line;
  }
  if (/withdraw/i.test(status) && !r06) {
    line.note = 'Withdrawn (RFD-01W): not a claim.';
    return line;
  }
  if (/deficiency/i.test(status) && !r06 && !r04) {
    line.note = 'Deficiency memo (RFD-03) issued: treated as not filed (rule 90(3)); the fresh application is the claim.';
    return line;
  }
  if (!claimed) {
    line.note = app.claimed_amount
      ? `Claimed ${fmt(app.claimed_amount)}, but the head-wise claim (RFD-01) is not on record: sync this client's refunds, or type it.`
      : 'The RFD-01 is not on record: sync this client\'s refunds, or type it.';
    return line;
  }
  line.included = true;
  line.claimed = claimed;
  if (r06) {
    const amt = obj(r06.sancamtdtl);
    // The RFD-06's gross amount is what it sanctions beyond the provisional refund (RFD-04) already
    // sanctioned; the two together are the refund sanctioned (a live order: claimed 81,449, provisional
    // 73,304.10, gross 8,144.90).
    const grs = cellOfHeads(amt, undefined, 'grsamt');
    const prov = cellOfHeads(amt, undefined, 'provamt') ?? zCell();
    const inadm = cellOfHeads(amt, undefined, 'inadmamt') ?? zCell();
    const clm = cellOfHeads(amt, undefined, 'clmamt');
    line.order = 'RFD-06';
    line.rejected = inadm;
    line.sanctioned = grs && !cellIsZero(addCell(grs, prov)) ? addCell(grs, prov) : subCell(clm ?? claimed, inadm);
    const rest = subCell(claimed, addCell(line.sanctioned, line.rejected), false);
    if (Math.abs(cellTotal(rest)) >= 1) line.note = `The RFD-06 accounts for ${fmt(cellTotal(addCell(line.sanctioned, line.rejected)))} of a claim of ${fmt(cellTotal(claimed))}: check the order.`;
  } else {
    if (r04) {
      line.order = 'RFD-04';
      line.sanctioned = cellOfHeads(obj(r04.proamtdtl).provamt) ?? zCell();
    }
    if (/reject/i.test(status) && d.pmt03.length) {
      line.order = line.order ?? 'PMT-03';
      line.rejected = d.pmt03.reduce((t, f) => addCell(t, cellOfHeads(obj(d.sdtls(f).pmtordervo).rejamtdtl) ?? zCell()), zCell());
    } else if (/reject/i.test(status) && !/partial/i.test(status) && cellIsZero(line.sanctioned)) {
      // Rejected in full on the portal, no order figures read: the whole claim is rejected (as the Notices tab reads it).
      line.rejected = claimed;
    }
    line.pending = subCell(claimed, addCell(line.sanctioned, line.rejected));
    if (/sanction|reject|disburs/i.test(status)) line.note = `The portal says "${status}" but no RFD-06 is on record: sync this client's refunds to read the order.`;
  }
  return line;
}

function demandLine(o: T15DemandOrder, inp: T15Input): T15DemandLine {
  const issuedOn = o.order_date ?? o.issue_date;
  const disputeFy = normFy(o.financial_year);
  const line: T15DemandLine = {
    id: o.id, ref: o.reference_number, caseId: o.case_id, issuedOn, disputeFy,
    demand: zCell(), paid: zCell(), pending: zCell(), payments: [], included: false, note: null,
  };
  const inBasis = inp.basis === 'in_fy' ? inFy(issuedOn, inp.financialYear) : disputeFy === inp.financialYear;
  if (!inBasis) {
    line.note = inp.basis === 'in_fy' ? 'Not issued in this FY.' : 'Not a demand for this FY.';
    return line;
  }
  const demand = cellOfHeads(o.demand);
  if (!demand || cellIsZero(demand)) {
    line.note = o.amount_of_demand
      ? `Demand ${fmt(o.amount_of_demand)}, but its head-wise figures were not read from the order: type it.`
      : 'No amount on the order (dropped, or not read).';
    return line;
  }
  line.included = true;
  line.demand = demand;

  // Paid: the APL-01 pre-deposit against this order, then the payments on the notices of its case.
  let paid = zCell();
  const appeals = inp.appeals.filter((a) => a.orderRef && o.reference_number && a.orderRef === o.reference_number && !/withdraw|reject/i.test(a.status ?? ''));
  appeals.forEach((a) => {
    const c = cellOfHeads(a.paid);
    if (c && !cellIsZero(c)) {
      paid = addCell(paid, c);
      line.payments.push(`Pre-deposit with appeal ${a.arn ?? '(no ARN)'}: ${fmt(cellTotal(c))}`);
    }
  });
  const caseNotices = new Set(inp.notices.filter((n) => o.case_id && n.case_id === o.case_id).map((n) => n.id).concat(o.id));
  const seenArn = new Set<string>();
  inp.payments.filter((p) => caseNotices.has(p.notice_id)).forEach((p) => {
    if (p.kind === 'pre_deposit') {
      if (appeals.length) return; // the APL-01's own paid amount already counts it
      const amt = num(p.amount);
      if (!amt) return;
      // A pre-deposit recorded as one amount: spread over the order's tax heads.
      const taxT = demand.i + demand.c + demand.s + demand.x;
      const c = zCell();
      if (taxT > 0) (['i', 'c', 's', 'x'] as const).forEach((h) => { c[h] = r2((amt * demand[h]) / taxT); });
      else c.others = amt;
      paid = addCell(paid, c);
      line.payments.push(`Pre-deposit recorded ${p.paid_on ?? ''}: ${fmt(amt)} (spread over the order's tax heads)`.replace('  ', ' '));
      return;
    }
    const arn = p.drc03_arn?.trim();
    if (arn) {
      if (seenArn.has(arn)) return;
      seenArn.add(arn);
      const d = inp.drc03.find((x) => x.arn === arn);
      if (d) {
        const c: T15Cell = {
          i: num(d.igst_amount), c: num(d.cgst_amount), s: num(d.sgst_amount), x: num(d.cess_amount),
          interest: num(d.interest_amount), penalty: num(d.penalty_amount), lateFee: num(d.late_fee_amount), others: 0,
        };
        paid = addCell(paid, c);
        line.payments.push(`DRC-03 ${arn}: ${fmt(cellTotal(c))}`);
        return;
      }
    }
    const amt = num(p.amount);
    if (amt) {
      const c = zCell(); c.others = amt;
      paid = addCell(paid, c);
      line.payments.push(`Payment ${arn ?? ''} ${fmt(amt)} recorded without heads (under Others)`.replace('  ', ' '));
    }
  });
  line.paid = minCell(paid, demand);
  if (cellTotal(paid) - cellTotal(line.paid) >= 1) line.note = `Payments of ${fmt(cellTotal(paid))} exceed the order in some head; counted up to the order.`;
  line.pending = subCell(demand, line.paid);
  const later = inp.notices.filter((n) => o.case_id && n.case_id === o.case_id && n.id !== o.id && (n.issue_date ?? '') >= (o.issue_date ?? ''));
  if (later.some((n) => n.form_code === 'APL-04')) line.note = [line.note, 'An appeal order (APL-04) is on this case: check whether it reduced the demand (15G).'].filter(Boolean).join(' ');
  if (later.some((n) => n.form_code === 'RECT-ORDER')) line.note = [line.note, 'A rectification order is on this case: check the demand.'].filter(Boolean).join(' ');
  return line;
}

/** Table 15 from the portal data the Notices sync keeps. */
export function computeT15(inp: T15Input): T15Result {
  const refunds = inp.refunds.map((a) => refundLine(a, inp.folder, inp.financialYear, inp.basis));
  const demands = inp.orders.filter((o) => o.form_code === 'DRC-07').map((o) => demandLine(o, inp));
  const f = emptyFigures();
  refunds.filter((l) => l.included).forEach((l) => {
    f.refundClaimed = addCell(f.refundClaimed, l.claimed);
    f.refundSanctioned = addCell(f.refundSanctioned, l.sanctioned);
    f.refundRejected = addCell(f.refundRejected, l.rejected);
    f.refundPending = addCell(f.refundPending, l.pending);
  });
  demands.filter((l) => l.included).forEach((l) => {
    f.demandTotal = addCell(f.demandTotal, l.demand);
    f.demandPaid = addCell(f.demandPaid, l.paid);
    f.demandPending = addCell(f.demandPending, l.pending);
  });
  const outOfBasis = /^Not (filed|for|issued|a demand)/;
  const warnings = [
    ...refunds.filter((l) => l.note && !outOfBasis.test(l.note) && /not read|not on record|not a claim until|check the order|no RFD-06/.test(l.note)).map((l) => `Refund ${l.arn}: ${l.note}`),
    ...demands.filter((l) => l.note && !outOfBasis.test(l.note) && !/^No amount/.test(l.note)).map((l) => `Order ${l.ref ?? l.caseId ?? ''}: ${l.note}`),
  ];
  return { figures: f, refunds, demands, warnings };
}

/** The figures as stored on the working (Gstr9ManualDoc['t15']): the same shape, rounded to the rupee as the form takes them. */
export function t15ForDoc(f: T15Figures): T15Figures {
  const o = emptyFigures();
  T15_KEYS.forEach((k) => T15_COLS.forEach((c) => { o[k][c] = Math.round(f[k][c]); }));
  return o;
}

/** Cells of the working that differ from the figures last filled from the portal (typed over since). */
export function typedOverCount(current: Partial<Record<T15Key, Partial<T15Cell>>>, applied: T15Figures | null | undefined): number {
  if (!applied) return 0;
  let n = 0;
  T15_KEYS.forEach((k) => T15_COLS.forEach((c) => {
    if (Math.abs(num(current[k]?.[c]) - num(applied[k]?.[c])) >= 0.5) n += 1;
  }));
  return n;
}

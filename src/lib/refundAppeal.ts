// What came of a refund after its order (10 Dec 2026, M J Surgical, refund
// AA240725124515C: "the appeal has been filed, the appeal order was in our
// favour, a fresh refund was filed and approved", and the app still said
// "Rs 9,20,307 rejected, the rest sanctioned"; the third time).
//
// Read only from the portal's own records, never from a text match:
//   • the appeal: its APL-01 (case folder APLCN, `orddtl`) names the order it is
//     against (`ordnum`, `ordtyp` RFDOR for a refund order), the amount in
//     dispute (`dispamt`) and the period;
//   • its order: the APL-04 in the appeal's Orders tab (`act_cd` APPEL_ORDRS_APLOD)
//     with the result (`ordsts` / `displayStatus`: Modified, Allowed, Rejected …)
//     and the amount determined (`dtramt`); APL-02 is the admission;
//   • the refund filed on it: an RFD-01 whose `statutoryOrderDetails.orderNo` is
//     that APL-04 (refund type ASSORD, "on account of assessment, enforcement,
//     appeal, revision or any other order").
// A refund appeal's amount determined is the refund allowed on appeal (the
// client's own RFD-01 letter of 24 Nov 2026 claims exactly the APL-04's
// Rs 6,78,596 and asks the rest, Rs 2,41,711, back to the credit ledger).
// Pure: no imports, so `node --experimental-strip-types` runs it
// (scripts/verify-refund-appeals.mjs).

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const up = (v: unknown): string | null => str(v)?.toUpperCase() ?? null;
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

/** dd/mm/yyyy, dd-mm-yyyy or yyyy-mm-dd as yyyy-mm-dd. */
export function portalDay(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  let m = s.match(/^(\d{2})[/-](\d{2})[/-](\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The total of a portal amount block ({total: {tot | tx}} or heads summed). */
export function blockTotal(v: unknown): number | null {
  const b = obj(v);
  if (!b) return null;
  const t = obj(b.total);
  if (t) {
    const x = num(t.tot) ?? num(t.tx) ?? num(t.tax);
    if (x !== null) return x;
  }
  let sum = 0; let any = false;
  for (const h of ['igst', 'cgst', 'sgst', 'utgst', 'cess']) {
    const hb = obj(b[h]);
    const x = hb ? num(hb.tot) ?? num(hb.tx) ?? num(hb.tax) : null;
    if (x !== null) { sum += x; any = true; }
  }
  return any ? sum : null;
}

export interface FolderRow { case_id: string; folder_section: string | null; reference_number?: string | null; raw_json: unknown }

export type AppealResult = 'allowed' | 'part' | 'rejected' | 'remanded' | 'withdrawn' | 'other';

export interface AppealDecision {
  /** The APL-04's reference (ZD…). */
  ref: string | null;
  date: string | null;
  result: AppealResult;
  /** The portal's words: "Modified", "Original order is modified by Appellate Authority". */
  resultText: string | null;
  /** The APL-04's amount determined. */
  determined: number | null;
  /** The refund allowed on appeal (null: not known from the order). */
  allowed: number | null;
}

export interface RefundAppeal {
  /** The appeal's ARN (AD…). */
  arn: string;
  filed: string | null;
  /** The refund order appealed against (its RFD-06 reference) and its date. */
  orderRef: string | null;
  orderDate: string | null;
  orderType: string | null;
  disputed: number | null;
  admitted: string | null;
  decision: AppealDecision | null;
}

/** The result of an APL-04 from the portal's words. */
export function appealResult(text: string | null): AppealResult {
  const t = (text ?? '').toLowerCase();
  if (!t) return 'other';
  if (/withdraw/.test(t)) return 'withdrawn';
  if (/remand|de ?novo|fresh adjudication/.test(t)) return 'remanded';
  if (/modif|partly|partial/.test(t)) return 'part';
  if (/reject|dismiss|uphold|upheld|confirm/.test(t)) return 'rejected';
  if (/allow|set aside|quash|in favou?r/.test(t)) return 'allowed';
  return 'other';
}

export const APPEAL_RESULT_LABEL: Record<AppealResult, string> = {
  allowed: 'allowed', part: 'allowed in part', rejected: 'rejected', remanded: 'sent back to the officer', withdrawn: 'withdrawn', other: 'decided',
};

const isApl04 = (j: Obj, s: Obj | null) =>
  /APLOD/i.test(str(j.act_cd) ?? '') || !!str(s?.ordsts) || /apl-?0?4/i.test(JSON.stringify(j.maindocs ?? ''));
const isApl02 = (j: Obj) => /ADMAP/i.test(str(j.act_cd) ?? '') || /apl-?0?2/i.test(JSON.stringify(j.maindocs ?? ''));

/**
 * One appeal from its case folder: the APL-01 (APLCN) and its orders. Null when
 * the folder holds no APL-01 naming an order.
 */
export function parseAppeal(arn: string, items: FolderRow[]): RefundAppeal | null {
  let app: Obj | null = null;
  for (const it of items) {
    const j = obj(it.raw_json);
    if ((it.folder_section ?? '').toUpperCase() === 'APLCN' && j && obj(j.orddtl)) { app = j; break; }
  }
  if (!app) return null;
  const od = obj(app.orddtl) as Obj;
  const out: RefundAppeal = {
    arn: up(app.arn) ?? arn.toUpperCase(),
    filed: portalDay(obj(app.authdtls)?.dt) ?? portalDay(app.insertTimeStamp),
    orderRef: up(od.ordnum),
    orderDate: portalDay(od.orddt),
    orderType: up(od.ordtyp),
    disputed: blockTotal(od.dispamt),
    admitted: null,
    decision: null,
  };
  for (const it of items) {
    if (!/^ORD/i.test(it.folder_section ?? '')) continue;
    const j = obj(it.raw_json);
    if (!j) continue;
    const s = obj(j.sdtls);
    const date = portalDay(j.refdt) ?? portalDay(obj(j.todtls)?.dt);
    if (isApl04(j, s)) {
      const text = str(s?.ordsts) ?? str(j.displayStatus) ?? str(s?.displayStatus) ?? str(s?.declarationSelected) ?? str(j.declarationSelected);
      const result = appealResult([text, str(s?.declarationSelected)].filter(Boolean).join(' '));
      const determined = blockTotal(s?.dtramt);
      const disputed = blockTotal(s?.dispamt) ?? out.disputed;
      let allowed: number | null = null;
      if (result === 'rejected' || result === 'withdrawn') allowed = 0;
      else if (result === 'part') allowed = determined && determined > 0 ? determined : null;
      else if (result === 'allowed') allowed = determined && determined > 0 ? determined : disputed;
      if (allowed !== null && disputed !== null && disputed > 0) allowed = Math.min(allowed, disputed);
      const d: AppealDecision = { ref: up(j.refid) ?? up(it.reference_number), date, result, resultText: text, determined, allowed };
      if (!out.decision || (d.date ?? '') >= (out.decision.date ?? '')) out.decision = d;
      if (!out.orderRef) out.orderRef = up(s?.ordnum);
      if (!out.orderDate) out.orderDate = portalDay(s?.orddt);
    } else if (isApl02(j)) {
      out.admitted = date;
    }
  }
  return out;
}

/** The order a refund application was filed on (its RFD-01's statutoryOrderDetails), if any. */
export function refundOnOrder(items: FolderRow[]): { orderNo: string; orderDate: string | null; kind: string | null } | null {
  for (const it of items) {
    if ((it.folder_section ?? '').toUpperCase() !== 'APLCN') continue;
    const sod = obj(obj(it.raw_json)?.statutoryOrderDetails);
    const no = up(sod?.orderNo);
    if (no) return { orderNo: no, orderDate: portalDay(sod?.orderDate), kind: str(sod?.typeOfOrder) };
  }
  return null;
}

/** The references of a refund's own orders (its case folder's Orders tab). */
export function orderRefs(items: FolderRow[]): string[] {
  const out = new Set<string>();
  for (const it of items) {
    if (!/^ORD/i.test(it.folder_section ?? '')) continue;
    const r = up(it.reference_number) ?? up(obj(it.raw_json)?.refId);
    if (r) out.add(r);
  }
  return [...out];
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const addMonths = (iso: string, n: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
};

/** What the follow-on refund's own record says, as the original refund needs it. */
export interface FollowOn { arn: string; filed: string | null; status: string | null; open: boolean; sanctioned: number | null; paid: boolean }

export type AppealStage = 'pending' | 'refund_due' | 'refund_filed' | 'refunded' | 'rejected' | 'remanded' | 'withdrawn' | 'decided';

/** Where the refund stands once an appeal is against its order. */
export interface AppealStanding {
  stage: AppealStage;
  /** Allowed on appeal: the refund filed on the order's sanction when known, else the APL-04. */
  recovered: number | null;
  /** Of the order's rejection, what stays rejected after the appeal. */
  stillRejected: number | null;
  /** One line for "Where it stands" / "Next step". */
  text: string;
  open: boolean;
  next: string | null;
  due: string | null;
  basis: string | null;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const day = (iso: string | null) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return ` on ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
};

/**
 * The appeal's standing for the refund it is against: still with the appellate
 * authority; decided, with a refund still to file (2 years from the order,
 * s.54(1) with Explanation 2(d)); the refund filed on it, with the officer or
 * sanctioned; or decided against (a further appeal to the Tribunal in 3
 * months, s.112(1)).
 */
export function appealStanding(a: RefundAppeal, rejected: number | null, followOn: FollowOn | null): AppealStanding {
  const d = a.decision;
  const keep = (rec: number | null) => (rejected !== null && rec !== null ? Math.max(0, rejected - rec) : null);
  if (!d) {
    return {
      stage: 'pending', recovered: null, stillRejected: null, open: true,
      text: `Appeal ${a.arn} filed${day(a.filed)}${a.disputed ? ` for ${inr(a.disputed)}` : ''}: with the appellate authority`,
      next: `Appeal ${a.arn}${a.admitted ? ' admitted' : ' filed'}: await the appellate authority's order`, due: null, basis: null,
    };
  }
  const head = `Appeal ${a.arn} ${APPEAL_RESULT_LABEL[d.result]}${day(d.date)}`;
  if (followOn) {
    const rec = followOn.sanctioned !== null && followOn.sanctioned > 0 ? followOn.sanctioned : d.allowed;
    const rest = keep(rec);
    if (followOn.open) {
      return {
        stage: 'refund_filed', recovered: rec, stillRejected: rest, open: true,
        text: `${head}; refund ${followOn.arn} of ${rec !== null ? inr(rec) : 'the amount allowed'} filed${day(followOn.filed)}: with the officer`,
        next: `Refund ${followOn.arn} filed on the appeal order: await its sanction (RFD-06)`, due: null, basis: null,
      };
    }
    return {
      stage: 'refunded', recovered: rec, stillRejected: rest, open: false,
      text: `${rejected ? `${inr(rejected)} rejected; ` : ''}${rec !== null ? inr(rec) : 'the amount'} allowed on appeal and ${followOn.paid ? 'refunded' : 'sanctioned'} under ${followOn.arn}`
        + (rest ? `; ${inr(rest)} stays rejected` : ''),
      next: null, due: null, basis: null,
    };
  }
  if (d.result === 'rejected' || d.result === 'withdrawn') {
    const due = d.result === 'rejected' && d.date ? addMonths(d.date, 3) : null;
    return {
      stage: d.result, recovered: 0, stillRejected: rejected, open: d.result === 'rejected',
      text: `${head}: ${rejected ? `${inr(rejected)} stays rejected` : 'the order stands'}`,
      next: d.result === 'rejected' ? 'Decide on an appeal to the Tribunal (APL-05)' : null,
      due, basis: due ? '3 months from the appeal order, s.112(1)' : null,
    };
  }
  if (d.result === 'remanded') {
    return {
      stage: 'remanded', recovered: null, stillRejected: null, open: true,
      text: `${head}: the officer decides the refund again`, next: 'Remanded: follow the officer\'s fresh decision on the refund', due: null, basis: null,
    };
  }
  if ((d.allowed ?? 0) > 0 || d.result === 'allowed' || d.result === 'part') {
    const due = d.date ? addDays(addMonths(d.date, 24), -1) : null;
    return {
      stage: 'refund_due', recovered: d.allowed, stillRejected: keep(d.allowed), open: true,
      text: `${head}${d.allowed ? `: ${inr(d.allowed)} allowed` : ''}; the refund on it is not filed yet`,
      next: `File the refund allowed on appeal${d.allowed ? ` (${inr(d.allowed)})` : ''}: RFD-01 on account of the appeal order${d.ref ? ` ${d.ref}` : ''}`,
      due, basis: due ? '2 years from the appeal order, s.54(1) with Explanation 2(d)' : null,
    };
  }
  return { stage: 'decided', recovered: null, stillRejected: null, open: false, text: `${head}: read the order`, next: null, due: null, basis: null };
}

/**
 * Pairs a client's appeals with the refunds whose orders they name, and each
 * appeal with the refund filed on its order. `refunds` carries each refund's
 * own folder rows; `appeals` the appeals parsed from their folders.
 */
export function matchRefundAppeals(
  refunds: { arn: string; items: FolderRow[] }[],
  appeals: RefundAppeal[],
  linkedParent: (appealArn: string) => string | null = () => null,
): { byRefund: Map<string, RefundAppeal[]>; followOn: Map<string, string>; onAppeal: Map<string, { appealArn: string; originalArn: string | null; orderNo: string }> } {
  const byOrder = new Map<string, string>();
  const onOrder = new Map<string, string>();
  for (const r of refunds) {
    for (const ref of orderRefs(r.items)) byOrder.set(ref, r.arn.toUpperCase());
    const o = refundOnOrder(r.items);
    if (o) onOrder.set(o.orderNo, r.arn.toUpperCase());
  }
  const arns = new Set(refunds.map((r) => r.arn.toUpperCase()));
  const byRefund = new Map<string, RefundAppeal[]>();
  const followOn = new Map<string, string>();
  const onAppeal = new Map<string, { appealArn: string; originalArn: string | null; orderNo: string }>();
  for (const a of appeals) {
    // The order the APL-01 names decides; a link is used only when no order matches.
    let target = a.orderRef ? byOrder.get(a.orderRef) ?? null : null;
    if (!target) {
      const p = linkedParent(a.arn)?.toUpperCase() ?? null;
      if (p && arns.has(p) && (!a.orderType || a.orderType === 'RFDOR')) target = p;
    }
    if (target) byRefund.set(target, [...(byRefund.get(target) ?? []), a]);
    const fo = (a.decision?.ref && onOrder.get(a.decision.ref)) || onOrder.get(a.arn) || null;
    if (fo) {
      followOn.set(a.arn, fo);
      onAppeal.set(fo, { appealArn: a.arn, originalArn: target, orderNo: a.decision?.ref ?? a.arn });
    }
  }
  for (const list of byRefund.values()) list.sort((x, y) => (y.filed ?? '').localeCompare(x.filed ?? ''));
  return { byRefund, followOn, onAppeal };
}

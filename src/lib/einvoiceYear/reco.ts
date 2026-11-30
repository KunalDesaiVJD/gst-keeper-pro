// E-invoices (IRN) against the filed GSTR-1, for one client and FY, month by
// month for the whole year. Pure: no Supabase, so
// scripts/verify-einvoice-year.mjs runs it on fixtures.
//
// Read docs/EINVOICE_VS_GSTR1_YEAR.md (and docs/GSTR1_EINVOICE_POSITIONS.md
// §1 to §3) before changing anything here.
//
// The e-invoice side is the portal's "Download details from e-invoices
// (Excel)" per GSTR-1 period (einvoice_docs, source 'einvoice_excel';
// cancelled IRNs are stored with irn_status 'cancelled' since 30 Nov 2026,
// never counted, and paired only to flag one still in GSTR-1). The GSTR-1 side is the filed return as
// the portal gave it (gst_filed_returns.full_json, return_type 'GSTR1'):
// the offline file, or extension 0.19.1's section by section read with its
// `_gstk` record; both hold the sections under their own keys (b2b, cdnr,
// cdnur, exp, b2cl and the amendment tables), which extractDocs reads.
//
// Pairing is by exact identity only (exactKey: section|ctin|doc_type|DOC NO),
// across the whole year, so an e-invoice reported in another month's GSTR-1
// is still found. normDocKey only spots "number differs" among documents
// left unpaired; it never pairs two documents that the portal would tell
// apart as anything but that.

import {
  EINV_TOLERANCE, exactKey, extractDocs, isEinvoiceableBookDoc, normDocKey, yesNo,
  type EinvDoc, type EinvDocType, type EinvSection,
} from '@/lib/einvoice/einvoice';

export interface EyFiledMonth { period: string /* MM/YYYY */; json: unknown | null /* null = not pulled */ }
export interface EyEinvMonth { period: string; imported: boolean /* an einvoice_excel import exists */; importedAt: string | null; docs: EinvDoc[] }

export type EyStatus =
  | 'matched' | 'value_differs' | 'details_differ' | 'other_month' | 'number_differs' | 'amended'
  | 'not_in_gstr1' | 'no_irn' | 'autopop_failed' | 'einv_not_pulled' | 'gstr1_not_pulled'
  | 'cancelled_in_gstr1' | 'cancelled';

export interface EySide {
  period: string; doc_no: string; doc_date: string | null;
  taxable: number; igst: number; cgst: number; sgst: number; cess: number; doc_value: number;
  pos: string | null; inv_typ: string | null; rchrg: string | null; irn: string | null;
}

export interface EyRow {
  status: EyStatus; section: string; ctin: string; doc_type: string; doc_no: string;
  einv: (EySide & { irn_date: string | null; autopop: string | null; error: string | null }) | null;
  g1: EySide | null;
  /** E-invoice minus GSTR-1, signed (a credit note counts negative); tax = igst+cgst+sgst+cess; 0 when a side is missing. */
  diff: { taxable: number; tax: number };
  differences: string[];
  reason: string; action: string;
}

export interface EyMonthSummary {
  period: string; einvPulled: boolean; g1Pulled: boolean;
  einvDocs: number;
  /** E-invoiceable sections only (plus any other filed document an e-invoice was paired with). */
  g1Docs: number;
  counts: Partial<Record<EyStatus, number>>;
  einvTaxable: number; g1Taxable: number; einvTax: number; g1Tax: number;
}

export interface EyResult {
  rows: EyRow[];
  months: EyMonthSummary[];
  totals: { counts: Partial<Record<EyStatus, number>>; einvTaxable: number; g1Taxable: number; einvTax: number; g1Tax: number };
}

export const EY_STATUS_LABEL: Record<EyStatus, string> = {
  matched: 'Matched',
  value_differs: 'Value differs',
  details_differ: 'Details differ',
  other_month: 'Reported in another month',
  number_differs: 'Number differs',
  amended: 'Amended in GSTR-1',
  not_in_gstr1: 'Not in GSTR-1',
  no_irn: 'In GSTR-1, no e-invoice',
  autopop_failed: 'Auto-population failed',
  einv_not_pulled: 'E-invoice details not imported',
  gstr1_not_pulled: 'GSTR-1 not pulled',
  cancelled_in_gstr1: 'IRN cancelled, still in GSTR-1',
  cancelled: 'IRN cancelled, not in GSTR-1',
};

export const EY_STATUS_TONE: Record<EyStatus, 'good' | 'warn' | 'bad' | 'muted'> = {
  matched: 'good',
  value_differs: 'bad',
  details_differ: 'warn',
  other_month: 'warn',
  number_differs: 'warn',
  amended: 'warn',
  not_in_gstr1: 'bad',
  no_irn: 'bad',
  autopop_failed: 'bad',
  einv_not_pulled: 'muted',
  gstr1_not_pulled: 'muted',
  cancelled_in_gstr1: 'bad',
  cancelled: 'good',
};

/** Problems first, then what needs a look, then what could not be compared, then matched. */
export const EY_STATUS_ORDER: EyStatus[] = [
  'cancelled_in_gstr1', 'not_in_gstr1', 'autopop_failed', 'value_differs', 'no_irn', 'number_differs',
  'other_month', 'details_differ', 'amended', 'gstr1_not_pulled', 'einv_not_pulled', 'matched', 'cancelled',
];

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

const str = (v: unknown): string => (v == null ? '' : String(v)).trim();
const round2 = (n: number) => Math.round(n * 100) / 100;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const inr = (n: number) => `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** MM/YYYY → a sortable number; anything else sorts last, as text. */
const periodRank = (p: string): number => {
  const m = /^(\d{1,2})\/(\d{4})$/.exec(str(p));
  return m ? Number(m[2]) * 100 + Number(m[1]) : Number.MAX_SAFE_INTEGER;
};
const byPeriod = (a: string, b: string) => periodRank(a) - periodRank(b) || a.localeCompare(b);
/** '4/2025' and '04/2025' are the same month. */
const normPeriod = (p: string): string => {
  const m = /^(\d{1,2})\/(\d{4})$/.exec(str(p));
  return m ? `${m[1].padStart(2, '0')}/${m[2]}` : str(p);
};

const SECTIONS = ['b2b', 'cdnr', 'cdnur', 'exp', 'b2cl'];
const AMEND_OF: Record<string, EinvSection> = { b2ba: 'b2b', cdnra: 'cdnr', cdnura: 'cdnur', expa: 'exp', b2cla: 'b2cl' };

/**
 * The stored return as an object with its sections at the top: a JSON
 * string is parsed, and a portal answer kept with its `data` wrapper is
 * unwrapped (the section by section read already stores the sections at
 * the top, under `_gstk`'s side).
 */
const returnObject = (json: unknown): Record<string, unknown> | null => {
  let j: unknown = json;
  if (typeof j === 'string') { try { j = JSON.parse(j); } catch { return null; } }
  if (!isObj(j)) return null;
  const has = (o: Record<string, unknown>) => [...SECTIONS, ...Object.keys(AMEND_OF)].some((k) => k in o);
  if (!has(j) && isObj(j.data) && has(j.data)) return j.data;
  return j;
};

/** dd-mm-yyyy, dd/mm/yyyy or yyyy-mm-dd → yyyy-mm-dd; null when not a date. */
const isoDate = (s: string | null | undefined): string | null => {
  const t = str(s);
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return null;
};
const posKey = (p: string | null | undefined): string | null => {
  const s = str(p);
  if (!s) return null;
  const m = /^(\d{1,2})\b/.exec(s);
  return m ? m[1].padStart(2, '0') : s.toUpperCase();
};

/** A field the typed record may lack: a stored row keeps the reverse charge, e-commerce GSTIN and shipping bill in `raw` too. */
const extra = (d: EinvDoc, k: 'rchrg' | 'etin'): string | null => {
  const own = str(d[k]);
  if (own) return own;
  const raw = isObj(d.raw) ? d.raw[k] : undefined;
  return str(raw) || null;
};
const rchrgOf = (d: EinvDoc) => yesNo(extra(d, 'rchrg'));
const etinOf = (d: EinvDoc) => (extra(d, 'etin') || '').toUpperCase() || null;

/** Same type codes as einvoice.ts compares on (R, SEWP, SEWOP, DE, CBW; exports WPAY / WOPAY). */
const invTypeKey = (section: string, v: string | null | undefined): string | null => {
  const s = str(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return null;
  if (section === 'exp' || (section === 'cdnur' && /^EXP/.test(s))) {
    if (/WOP|WITHOUT/.test(s)) return 'WOPAY';
    if (/WP|WITH/.test(s)) return 'WPAY';
    return s;
  }
  if (s === 'REGULAR' || s === 'REGULARB2B' || s === 'B2B') return 'R';
  return s;
};

const normKey = (d: Pick<EinvDoc, 'section' | 'ctin' | 'doc_type' | 'doc_no'>): string =>
  `${d.section}|${str(d.ctin).toUpperCase()}|${d.doc_type}|${normDocKey(d.doc_no)}`;

const signOf = (d: { doc_type: string }) => (d.doc_type === 'CRN' ? -1 : 1);
const taxOf = (d: { igst: number; cgst: number; sgst: number; cess: number }) => d.igst + d.cgst + d.sgst + d.cess;

const sideOf = (d: EinvDoc, period: string): EySide => ({
  period,
  doc_no: d.doc_no,
  doc_date: d.doc_date ?? null,
  taxable: d.taxable, igst: d.igst, cgst: d.cgst, sgst: d.sgst, cess: d.cess, doc_value: d.doc_value,
  pos: d.pos ?? null,
  inv_typ: d.inv_typ ?? null,
  rchrg: rchrgOf(d),
  irn: d.irn ?? null,
});

// ---------------------------------------------------------------------------
// The filed return
// ---------------------------------------------------------------------------

interface FiledDoc { d: EinvDoc; period: string; key: string; norm: string; used: boolean }
interface AmendDoc { d: EinvDoc; period: string; origNo: string; keys: string[] }

/**
 * The amendment tables (9A, 9C) of one month: each record read with
 * extractDocs as if it stood in its own table (so its figures come out the
 * same way), and known by both its revised and its original number.
 */
function extractAmendments(j: Record<string, unknown>, period: string): AmendDoc[] {
  const out: AmendDoc[] = [];
  const add = (pseudo: Record<string, unknown>, origNo: unknown) => {
    const d = extractDocs(pseudo)[0];
    if (!d) return;
    const keys = [exactKey(d)];
    const o = str(origNo);
    if (o) keys.push(exactKey({ ...d, doc_no: o }));
    out.push({ d, period, origNo: o, keys: [...new Set(keys)] });
  };
  arr(j.b2ba).forEach((p) => arr(p.inv).forEach((inv) => add({ b2b: [{ ctin: p.ctin, inv: [inv] }] }, inv.oinum)));
  arr(j.b2cla).forEach((p) => arr(p.inv).forEach((inv) => add({ b2cl: [{ pos: p.pos, inv: [inv] }] }, inv.oinum)));
  arr(j.cdnra).forEach((p) => arr(p.nt).forEach((nt) => add({ cdnr: [{ ctin: p.ctin, nt: [nt] }] }, nt.ont_num)));
  arr(j.cdnura).forEach((nt) => add({ cdnur: [nt] }, nt.ont_num));
  arr(j.expa).forEach((e) => arr(e.inv).forEach((inv) => add({ exp: [{ exp_typ: e.exp_typ, inv: [inv] }] }, inv.oinum)));
  return out;
}

// ---------------------------------------------------------------------------
// Comparing a pair
// ---------------------------------------------------------------------------

interface Compared { diff: EyRow['diff']; values: string[]; details: string[] }

function compare(e: EinvDoc, g: EinvDoc): Compared {
  const s = signOf(e);
  const values: string[] = [];
  const label = { taxable: 'Taxable value', igst: 'IGST', cgst: 'CGST', sgst: 'SGST', cess: 'Cess', doc_value: 'Document value' } as const;
  (Object.keys(label) as (keyof typeof label)[]).forEach((f) => {
    const d = round2(e[f] - g[f]);
    if (Math.abs(d) > EINV_TOLERANCE) values.push(`${label[f]} ${inr(e[f])} on the e-invoice, ${inr(g[f])} in GSTR-1`);
  });
  const details: string[] = [];
  const ed = isoDate(e.doc_date), gd = isoDate(g.doc_date);
  if (ed && gd && ed !== gd) details.push(`Date ${e.doc_date} on the e-invoice, ${g.doc_date} in GSTR-1`);
  const ep = posKey(e.pos), gp = posKey(g.pos);
  if (ep && gp && ep !== gp) details.push(`Place of supply ${e.pos} on the e-invoice, ${g.pos} in GSTR-1`);
  const er = rchrgOf(e), gr = rchrgOf(g);
  if (er && gr && er !== gr) details.push(`Reverse charge ${er} on the e-invoice, ${gr} in GSTR-1`);
  const et = invTypeKey(e.section, e.inv_typ), gt = invTypeKey(g.section, g.inv_typ);
  if (et && gt && et !== gt) details.push(`${e.section === 'exp' ? 'Export type' : 'Invoice type'} ${e.inv_typ} on the e-invoice, ${g.inv_typ} in GSTR-1`);
  const ee = etinOf(e), ge = etinOf(g);
  if (ee && ge && ee !== ge) details.push(`E-commerce GSTIN ${ee} on the e-invoice, ${ge} in GSTR-1`);
  const diff = {
    taxable: round2(s * (e.taxable - g.taxable)),
    tax: round2(s * (taxOf(e) - taxOf(g))),
  };
  return { diff, values, details };
}

// ---------------------------------------------------------------------------
// Reasons and actions (plain English, the firm's tone)
// ---------------------------------------------------------------------------

const docWord = (d: { doc_type: string; section: string }) =>
  d.doc_type === 'CRN' ? 'credit note' : d.doc_type === 'DBN' ? 'debit note' : d.section === 'exp' ? 'export invoice' : 'invoice';

// ---------------------------------------------------------------------------
// The reconciliation
// ---------------------------------------------------------------------------

export function reconcileEinvoiceYear(filed: EyFiledMonth[], einv: EyEinvMonth[]): EyResult {
  // Months: every period of either side. A month listed twice keeps what it holds.
  const g1Pulled = new Map<string, boolean>();
  const g1Json = new Map<string, Record<string, unknown>>();
  filed.forEach((m) => {
    const p = normPeriod(m.period);
    const j = m.json == null ? null : returnObject(m.json);
    if (j) { g1Json.set(p, j); g1Pulled.set(p, true); }
    else if (!g1Pulled.has(p)) g1Pulled.set(p, false);
  });
  const einvPulled = new Map<string, boolean>();
  const einvDocs: { d: EinvDoc; period: string; key: string; norm: string; used: boolean }[] = [];
  // IRNs cancelled on the IRP: never paired as e-invoices nor counted in any total (step 3b).
  const cancelledDocs: { d: EinvDoc; period: string; key: string }[] = [];
  einv.forEach((m) => {
    const p = normPeriod(m.period);
    (m.docs || []).forEach((d) => { if (d && d.irn_status === 'cancelled' && str(d.doc_no)) cancelledDocs.push({ d, period: p, key: exactKey(d) }); });
    const docs = (m.docs || []).filter((d) => d && d.irn_status !== 'cancelled' && str(d.doc_no));
    einvPulled.set(p, (einvPulled.get(p) ?? false) || !!m.imported || docs.length > 0);
    docs.forEach((d) => einvDocs.push({ d, period: p, key: exactKey(d), norm: normKey(d), used: false }));
  });
  const periods = [...new Set([...g1Pulled.keys(), ...einvPulled.keys()])].sort(byPeriod);

  // The filed documents of the year, and its amendments.
  const filedDocs: FiledDoc[] = [];
  const amendments: AmendDoc[] = [];
  [...g1Json.entries()].sort((a, b) => byPeriod(a[0], b[0])).forEach(([p, j]) => {
    extractDocs(j).forEach((d) => filedDocs.push({ d, period: p, key: exactKey(d), norm: normKey(d), used: false }));
    amendments.push(...extractAmendments(j, p));
  });
  const filedByKey = new Map<string, FiledDoc[]>();
  filedDocs.forEach((f) => filedByKey.set(f.key, [...(filedByKey.get(f.key) || []), f]));
  const amendByKey = new Map<string, AmendDoc[]>();
  amendments.forEach((a) => a.keys.forEach((k) => amendByKey.set(k, [...(amendByKey.get(k) || []), a])));

  const rows: EyRow[] = [];
  const einvSide = (e: EinvDoc, period: string): NonNullable<EyRow['einv']> => ({
    ...sideOf(e, period),
    irn_date: e.irn_date ?? null,
    autopop: e.autopop_status ?? null,
    error: str(e.error) || null,
  });
  const push = (status: EyStatus, ref: EinvDoc, e: { d: EinvDoc; period: string } | null, g: { d: EinvDoc; period: string } | null,
    differences: string[], diff: EyRow['diff'], reason: string, action: string) => {
    rows.push({
      status, section: ref.section, ctin: ref.ctin, doc_type: ref.doc_type, doc_no: ref.doc_no,
      einv: e ? einvSide(e.d, e.period) : null,
      g1: g ? sideOf(g.d, g.period) : null,
      diff, differences, reason, action,
    });
  };
  const zero = { taxable: 0, tax: 0 };
  const pairedFiled = new Set<FiledDoc>();
  const amendNote = (key: string, after: string): string | null => {
    const later = (amendByKey.get(key) || []).filter((a) => periodRank(a.period) >= periodRank(after));
    return later.length ? ` It was amended later in GSTR-1 of ${[...new Set(later.map((a) => a.period))].join(', ')} (Table 9A / 9C); check the amended figures too.` : null;
  };

  // 1. Exact pairs across the year: the same month first, else the earliest other month.
  einvDocs.forEach((e) => {
    const cands = (filedByKey.get(e.key) || []).filter((f) => !f.used);
    if (!cands.length) return;
    const f = cands.find((c) => c.period === e.period) ?? cands[0];
    f.used = true; e.used = true; pairedFiled.add(f);
    const c = compare(e.d, f.d);
    const w = docWord(e.d);
    const otherMonth = f.period !== e.period;
    const differences = [...(otherMonth ? [`Reported in GSTR-1 of ${f.period}, e-invoice of ${e.period}`] : []), ...c.values, ...c.details];
    const later = amendNote(e.key, f.period) ?? '';
    if (c.values.length) {
      push('value_differs', e.d, e, f, differences, c.diff,
        `The ${w} is in GSTR-1${otherMonth ? ` of ${f.period}` : ''}, but its figures differ from the e-invoice by more than ₹${EINV_TOLERANCE}.${later}`,
        'Find which is right. If GSTR-1 is short, pay the difference through a later GSTR-1 amendment (Table 9A / 9C) and GSTR-3B with interest; if the e-invoice is wrong, it can only be cancelled within 24 hours, so issue a credit or debit note.');
      return;
    }
    if (otherMonth) {
      push('other_month', e.d, e, f, differences, c.diff,
        `The e-invoice belongs to ${e.period} but the ${w} was reported in GSTR-1 of ${f.period}.${periodRank(f.period) > periodRank(e.period) ? ' Tax reported late carries interest under section 50.' : ''}${later}`,
        periodRank(f.period) > periodRank(e.period)
          ? 'Check that interest was paid for the delay, and that the buyer took the credit in the right month.'
          : 'Check the document date: the e-invoice was for a later month than the return it was reported in.');
      return;
    }
    if (c.details.length) {
      push('details_differ', e.d, e, f, differences, c.diff,
        `The figures agree, but GSTR-1 reports the ${w} with details that differ from the e-invoice.${later}`,
        'Correct GSTR-1 through Table 9A / 9C in a later return where the detail changes the tax or the buyer\'s credit (place of supply, reverse charge); note the rest on file.');
      return;
    }
    push('matched', e.d, e, f, [], c.diff,
      `Reported in GSTR-1 of the same month with the e-invoice's figures.${later}`,
      later ? 'Check that the amendment was meant.' : 'Nothing to do.');
  });

  // 2. "Number differs": what is left on each side, same section, buyer and type, and the same number but for separators or case.
  const openFiledByNorm = new Map<string, FiledDoc[]>();
  filedDocs.forEach((f) => {
    if (f.used || !normDocKey(f.d.doc_no)) return;
    openFiledByNorm.set(f.norm, [...(openFiledByNorm.get(f.norm) || []), f]);
  });
  einvDocs.forEach((e) => {
    if (e.used || !normDocKey(e.d.doc_no)) return;
    const cands = (openFiledByNorm.get(e.norm) || []).filter((f) => !f.used);
    if (!cands.length) return;
    const f = cands.find((c) => c.period === e.period) ?? cands[0];
    f.used = true; e.used = true; pairedFiled.add(f);
    const c = compare(e.d, f.d);
    const differences = [
      `Number ${e.d.doc_no} on the e-invoice, ${f.d.doc_no} in GSTR-1`,
      ...(f.period !== e.period ? [`Reported in GSTR-1 of ${f.period}, e-invoice of ${e.period}`] : []),
      ...c.values, ...c.details,
    ];
    push('number_differs', e.d, e, f, differences, c.diff,
      `GSTR-1 reports ${f.d.doc_no}, which differs from the e-invoice's ${e.d.doc_no} only in separators or case. The portal treats them as two documents, so the IRN is not linked to the filed one.`,
      'Report the document under the e-invoice\'s exact number in future returns and keep the books in step with the IRP; amend through Table 9A / 9C where the buyer cannot match the credit.');
  });

  // 3. E-invoices left over.
  einvDocs.forEach((e) => {
    if (e.used) return;
    const w = docWord(e.d);
    const val = `${inr(e.d.taxable)} taxable, ${inr(round2(taxOf(e.d)))} tax`;
    if (!g1Pulled.get(e.period)) {
      push('gstr1_not_pulled', e.d, e, null, [], zero,
        `The filed GSTR-1 of ${e.period} has not been pulled, so this ${w} could not be looked for there, and it is not in any other month pulled.`,
        `Pull the filed GSTR-1 of ${e.period} and run the report again.`);
      return;
    }
    const am = amendByKey.get(e.key);
    if (am && am.length) {
      const a = am.find((x) => x.period === e.period) ?? am[0];
      const c = compare(e.d, a.d);
      const renumbered = a.d.doc_no && exactKey(a.d) !== e.key;
      const differences = [
        `Only in the amendment table of GSTR-1 of ${a.period}${a.origNo ? ` (original number ${a.origNo})` : ''}`,
        ...(renumbered ? [`Amended to number ${a.d.doc_no}`] : []),
        ...c.values, ...c.details,
      ];
      push('amended', e.d, e, { d: a.d, period: a.period }, differences, c.diff,
        `The ${w} is not in any month's original tables but appears in an amendment (Table 9A / 9C) in GSTR-1 of ${a.period}.${c.values.length ? ' The amended figures differ from the e-invoice.' : ''}`,
        'Find the return where the document was first reported; if it was never reported, the amendment does not stand in for it. Check that the amended figures agree with the e-invoice.');
      return;
    }
    if (e.d.autopop_status === 'failed') {
      push('autopop_failed', e.d, e, null, [`${e.d.error ? `Portal error: ${e.d.error}` : 'Auto-population failed'}`], zero,
        `The portal could not auto-populate this ${w} into GSTR-1${e.d.error ? ` (${e.d.error})` : ''}, and it was not reported by hand either. The outward supply (${val}) may not have been reported, and the tax is at risk.`,
        'Report it in the next GSTR-1 (Table 9A if it belongs to an earlier month) and pay the tax with interest through GSTR-3B, unless the IRN was cancelled on the IRP.');
      return;
    }
    push('not_in_gstr1', e.d, e, null, [], zero,
      `The ${w} has an IRN but is not in the filed GSTR-1 of any month pulled for the year. The outward supply (${val}) may not have been reported, and the tax is at risk.`,
      'Confirm with the client. If the supply happened, report it in the next GSTR-1 and pay the tax with interest through GSTR-3B; if it did not, the IRN should have been cancelled within 24 hours, so issue a credit note.');
  });

  // 3b. Cancelled IRNs: one still reported in the filed GSTR-1 (any month, its own first) is a
  // difference; one not reported is listed, as correctly left out.
  cancelledDocs.forEach((c) => {
    const w = docWord(c.d);
    const cands = (filedByKey.get(c.key) || []).filter((f) => !f.used);
    const f = cands.find((x) => x.period === c.period) ?? cands[0];
    if (f) {
      f.used = true;
      pairedFiled.add(f);
      const val = inr(signOf(f.d) * f.d.taxable);
      push('cancelled_in_gstr1', c.d, c, f, ['IRN cancelled on the IRP'], zero,
        `The IRN of this ${w} was cancelled on the IRP, but the ${w} is still reported in the filed GSTR-1 of ${f.period} (taxable ${val}). If the supply did not happen, outward tax has been paid on a cancelled document; if it did, the invoice has no valid IRN.`,
        'Confirm with the client. If the supply was cancelled, take the document off through a credit note or an amendment (Table 9A / 9C) in the next GSTR-1; if the supply happened, issue a fresh invoice with a new number and IRN, as a cancelled number cannot be used again.');
      return;
    }
    const g1Known = g1Pulled.get(c.period);
    push('cancelled', c.d, c, null, [], zero,
      g1Known
        ? `The IRN of this ${w} was cancelled on the IRP and the ${w} is not in the year's filed GSTR-1, as it should be.`
        : `The IRN of this ${w} was cancelled on the IRP. The GSTR-1 of ${c.period} is not pulled, so whether it was left out could not be checked.`,
      g1Known ? 'None.' : `Pull the filed GSTR-1 of ${c.period} and run the report again.`);
  });

  // 4. Filed e-invoiceable documents with no e-invoice.
  filedDocs.forEach((f) => {
    if (f.used) return;
    if (!isEinvoiceableBookDoc(f.d)) return;
    const w = docWord(f.d);
    if (!einvPulled.get(f.period)) {
      push('einv_not_pulled', f.d, null, f, [], zero,
        `The e-invoice details of ${f.period} have not been imported, so this ${w} could not be checked for an IRN.`,
        `Import the e-invoice details (Excel) of ${f.period}, by the Pull or by uploading the portal's file, and run the report again.`);
      return;
    }
    const filedIrn = !!f.d.irn;
    push('no_irn', f.d, null, f, filedIrn ? ['The filed record shows an IRN'] : [], zero,
      filedIrn
        ? `The filed record of this ${w} shows an IRN, but the e-invoice details of ${f.period} do not list it (perhaps reported in another month's e-invoice details outside the year, or the IRN was cancelled later).`
        : `The ${w} is in GSTR-1 of ${f.period}, but no e-invoice was found for it in the year's e-invoice details. Where e-invoicing applies, an invoice without an IRN is not a valid invoice (rule 48(5)) and the buyer's credit is at risk.`,
      filedIrn
        ? 'Check the IRN on the IRP; if it was cancelled, the filed document needs a credit note or an amendment.'
        : 'Check whether e-invoicing applied to this document. If it did, generate the IRN now and tell the buyer; note the reason on file if it did not (for example, a supply below the threshold or an exempt category).');
  });

  // 5. Sort: problems first, then period, then number.
  const rank = new Map(EY_STATUS_ORDER.map((s, i) => [s, i]));
  const rowPeriod = (r: EyRow) => (r.einv?.period ?? r.g1?.period ?? '');
  rows.sort((a, b) => (rank.get(a.status)! - rank.get(b.status)!) || byPeriod(rowPeriod(a), rowPeriod(b))
    || a.doc_no.localeCompare(b.doc_no, 'en', { numeric: true }) || a.section.localeCompare(b.section));

  // 6. Month summaries. A row counts under its e-invoice's month (else its GSTR-1 month).
  const months: EyMonthSummary[] = periods.map((p) => ({
    period: p, einvPulled: !!einvPulled.get(p), g1Pulled: !!g1Pulled.get(p),
    einvDocs: 0, g1Docs: 0, counts: {}, einvTaxable: 0, g1Taxable: 0, einvTax: 0, g1Tax: 0,
  }));
  const byP = new Map(months.map((m) => [m.period, m]));
  einvDocs.forEach((e) => {
    const m = byP.get(e.period);
    if (!m) return;
    const s = signOf(e.d);
    m.einvDocs += 1;
    m.einvTaxable += s * e.d.taxable;
    m.einvTax += s * taxOf(e.d);
  });
  filedDocs.forEach((f) => {
    if (!isEinvoiceableBookDoc(f.d) && !pairedFiled.has(f)) return;
    const m = byP.get(f.period);
    if (!m) return;
    const s = signOf(f.d);
    m.g1Docs += 1;
    m.g1Taxable += s * f.d.taxable;
    m.g1Tax += s * taxOf(f.d);
  });
  rows.forEach((r) => {
    const m = byP.get(rowPeriod(r));
    if (m) m.counts[r.status] = (m.counts[r.status] ?? 0) + 1;
  });
  const totals: EyResult['totals'] = { counts: {}, einvTaxable: 0, g1Taxable: 0, einvTax: 0, g1Tax: 0 };
  months.forEach((m) => {
    m.einvTaxable = round2(m.einvTaxable); m.g1Taxable = round2(m.g1Taxable);
    m.einvTax = round2(m.einvTax); m.g1Tax = round2(m.g1Tax);
    totals.einvTaxable += m.einvTaxable; totals.g1Taxable += m.g1Taxable;
    totals.einvTax += m.einvTax; totals.g1Tax += m.g1Tax;
    (Object.entries(m.counts) as [EyStatus, number][]).forEach(([s, n]) => { totals.counts[s] = (totals.counts[s] ?? 0) + n; });
  });
  totals.einvTaxable = round2(totals.einvTaxable); totals.g1Taxable = round2(totals.g1Taxable);
  totals.einvTax = round2(totals.einvTax); totals.g1Tax = round2(totals.g1Tax);

  return { rows, months, totals };
}

/** For callers that want the identity types without importing einvoice.ts. */
export type { EinvDoc, EinvDocType, EinvSection };

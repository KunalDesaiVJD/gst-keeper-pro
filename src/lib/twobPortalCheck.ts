// Import 2B against the GSTR-2B pulled from the portal (26 Dec 2026): are the
// month's documents, typed into Import 2B from the portal's Excel, the same
// ones the portal's own 2B lists, at the same amounts, and does the tax add up
// to the portal's own summary? Pure: scripts/verify-twob-portal-check.mjs.
//
// A WARNING, never a stop: it moves no figure, and the GSTR-3B push gate
// (gstr3b_push_gate) does not read it (docs/2B_RECONCILIATION_FLOW.md §16).
// Documents are matched as a re-import matches them (docKey: type, amendment
// or not, supplier, number), never fuzzily, and at their full figures. ISD
// credits, imports and e-commerce supplies never come into Import 2B, so they
// are named, not compared.
import { docsFrom2B } from '@/lib/itcReco/sources';
import type { RecoDoc } from '@/lib/itcReco/types';
import { classifyHeld, gaps2B, probeOfRow, type HeldVerdict } from '@/lib/pullState';
import { docKey, docLabel, isCreditNote, signedEffect, type TwobDocLike } from '@/lib/twobDocs';

export interface ImportDoc extends TwobDocLike {
  supplier_gstin: string | null;
  supplier_name: string | null;
  supplier_invoice_number: string | null;
  original_doc_number?: string | null;
  date: string | null;
  bucket: string | null;
  itc_available: boolean | null;
  reverse_charge: boolean | null;
  itc_action?: string | null;
}
/** The columns above, as read from twob_import_docs. */
export const IMPORT_CHECK_COLUMNS = 'id, supplier_gstin, supplier_name, supplier_invoice_number, original_doc_number, date, bucket, itc_available, reverse_charge, itc_action, '
  + 'doc_type, is_amendment, original_doc_type, taxable_value, input_igst, input_cgst, input_sgst, cess, base_taxable_value, base_input_igst, base_input_cgst, base_input_sgst, base_cess, '
  + 'ims_reduce_required, declared_igst, declared_cgst, declared_sgst, declared_cess';

/** The gst_filed_returns row of the month's GSTR-2B. */
export interface Portal2bRow { status: string | null; summary: unknown; updated_at: string | null; pulled_at?: string | null; last_error?: string | null; last_error_at?: string | null }

export interface Heads { igst: number; cgst: number; sgst: number; cess: number }
export type CheckKind = 'missing' | 'extra' | 'differs';
export interface CheckLine {
  key: string;
  /** missing: in the portal's 2B, not in Import 2B. extra: the reverse. differs: in both, not the same. */
  kind: CheckKind;
  supplier: string;
  gstin: string;
  number: string;
  date: string | null;
  /** "Invoice", "Credit note", "Amended invoice"… */
  doc: string;
  /** Tax, a credit note negative; null on the side that does not hold it. */
  portalTax: number | null;
  importTax: number | null;
  /** What differs, in words. */
  why: string;
}
export interface TwobPortalCheck {
  state: 'not_compared' | 'tie' | 'differs';
  /** Why it was not compared. */
  reason: string | null;
  pulledAt: string | null;
  /** A thing to know of the figures compared (a later pull that failed). */
  caution: string | null;
  portalDocs: number;
  importDocs: number;
  lines: CheckLine[];
  /** Net ITC available: the portal's own summary less what Import 2B never holds, against Import 2B. Null when the 2B states none. */
  totals: { portal: Heads; imported: Heads; diff: Heads; differs: boolean } | null;
  notes: string[];
}

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
const HEAD_LABEL = { igst: 'IGST', cgst: 'CGST', sgst: 'SGST', cess: 'Cess' } as const;
/** The Excel and the portal's data round alike; a rupee covers float noise and the odd paisa. */
export const CHECK_TOLERANCE = 1;
const n = (v: unknown) => Number(v) || 0;
const r2 = (v: number) => { const x = Math.round(v * 100) / 100; return Object.is(x, -0) ? 0 : x; };
const zero = (): Heads => ({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
const addTo = (t: Heads, x: Heads, k = 1) => { for (const h of HEADS) t[h] = r2(t[h] + k * x[h]); };
const sum = (h: Heads) => r2(h.igst + h.cgst + h.sgst + h.cess);
const inr = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const IMPORTED = new Set(['B2B', 'B2BA', 'CDNR', 'CDNRA']);

interface Side {
  key: string; looseKey: string; gstin: string; supplier: string; number: string; date: string | null; doc: string; sign: 1 | -1;
  heads: Heads; taxable: number; available: boolean; rejected: boolean; rcm: boolean;
}
const make = (d: Omit<ImportDoc, 'itc_action'>, heads: Heads, taxable: number, available: boolean): Side => {
  const key = docKey(d);
  const p = key.split('|');
  return {
    key, looseKey: `${p[2]}|${p[3]}`, gstin: p[2], supplier: d.supplier_name ?? '', number: d.supplier_invoice_number ?? '', date: d.date, doc: docLabel(d), sign: isCreditNote(d) ? -1 : 1,
    heads, taxable, available, rejected: d.bucket === 'rejected', rcm: !!d.reverse_charge,
  };
};
const importSide = (d: ImportDoc): Side => make(d, { igst: n(d.input_igst), cgst: n(d.input_cgst), sgst: n(d.input_sgst), cess: n(d.cess) }, n(d.taxable_value), counts(d));
/** Whether the 2B's "ITC available" part holds the document. */
const counts = (d: Pick<ImportDoc, 'bucket' | 'itc_available'>) => (d.bucket ?? 'available') === 'available' && d.itc_available !== false;
const portalSide = (d: RecoDoc): Side => make({
  doc_type: d.family === 'CN' ? 'CREDIT_NOTE' : d.family === 'DN' ? 'DEBIT_NOTE' : 'INVOICE', is_amendment: d.isAmendment,
  supplier_gstin: d.ctin, supplier_name: d.supplierName, supplier_invoice_number: d.number, original_doc_number: d.original?.number ?? null,
  date: d.date, bucket: d.bucket, itc_available: d.itcAvailable, reverse_charge: d.reverseCharge,
}, { igst: d.igst, cgst: d.cgst, sgst: d.sgst, cess: d.cess }, d.taxable, d.bucket === 'available' || d.bucket === null);

const gap = (a: Side, b: Side) => HEADS.reduce((t, h) => t + Math.abs(a.sign * a.heads[h] - b.sign * b.heads[h]), 0) + Math.abs(a.taxable - b.taxable);

function differences(p: Side, i: Side): string[] {
  const out: string[] = [];
  if (p.doc !== i.doc) out.push(`${p.doc} on the portal, ${i.doc.toLowerCase()} in Import 2B`);
  if (Math.abs(p.taxable - i.taxable) > CHECK_TOLERANCE) out.push(`Taxable value ${inr(p.taxable)} on the portal, ${inr(i.taxable)} in Import 2B`);
  for (const h of HEADS) if (Math.abs(p.heads[h] - i.heads[h]) > CHECK_TOLERANCE) out.push(`${HEAD_LABEL[h]} ${inr(p.heads[h])} on the portal, ${inr(i.heads[h])} in Import 2B`);
  if (p.rejected !== i.rejected) out.push(p.rejected ? 'Rejected in IMS on the portal, not in Import 2B' : 'Rejected in IMS in Import 2B, not on the portal');
  else if (p.available !== i.available) out.push(p.available ? 'ITC available on the portal, not in Import 2B' : 'ITC not available on the portal, available in Import 2B');
  if (p.rcm !== i.rcm) out.push(p.rcm ? 'Reverse charge on the portal, not in Import 2B' : 'Reverse charge in Import 2B, not on the portal');
  return out;
}

const taxOf = (s: Side) => r2(s.sign * sum(s.heads));
const line = (kind: CheckKind, p: Side | null, i: Side | null, why: string, at: number): CheckLine => {
  const s = (p ?? i)!;
  return {
    key: `${kind}|${s.key}|${at}`, kind, supplier: s.supplier || i?.supplier || '', gstin: s.gstin, number: s.number, date: s.date, doc: s.doc,
    portalTax: p ? taxOf(p) : null, importTax: i ? taxOf(i) : null, why,
  };
};

/** Pairs the two lists by `keyOf`; within a key the nearest amounts go together. What is left of each list is returned. */
function pairBy(portal: Side[], imported: Side[], keyOf: (s: Side) => string, found: (p: Side, i: Side) => void): { portal: Side[]; imported: Side[] } {
  const byKey = new Map<string, Side[]>();
  for (const i of imported) { const k = keyOf(i); byKey.set(k, [...(byKey.get(k) ?? []), i]); }
  const groups = new Map<string, Side[]>();
  for (const p of portal) { const k = keyOf(p); groups.set(k, [...(groups.get(k) ?? []), p]); }
  const left: Side[] = [];
  const taken = new Set<Side>();
  for (const [k, ps] of groups) {
    const is = byKey.get(k) ?? [];
    const pairs = ps.flatMap((p) => is.map((i) => ({ p, i, g: gap(p, i) }))).sort((a, b) => a.g - b.g);
    const done = new Set<Side>();
    for (const { p, i } of pairs) if (!done.has(p) && !taken.has(i)) { done.add(p); taken.add(i); found(p, i); }
    left.push(...ps.filter((p) => !done.has(p)));
  }
  return { portal: left, imported: imported.filter((i) => !taken.has(i)) };
}

const nothing = (reason: string, held: HeldVerdict | null, importDocs: number): TwobPortalCheck => ({
  state: 'not_compared', reason, pulledAt: held?.pulledAt ?? null, caution: null, portalDocs: 0, importDocs, lines: [], totals: null, notes: [],
});

/** `imported`: every twob_import_docs row of the client and month, reverse charge included. */
export function checkTwobAgainstPortal(period: string, row: Portal2bRow | null, imported: ImportDoc[], ownGstin: string | null = null): TwobPortalCheck {
  if (!row) return nothing('this month\'s GSTR-2B has not been pulled from the portal.', null, imported.length);
  const probe = probeOfRow('GSTR2B', row, ownGstin);
  const held = classifyHeld(probe);
  // No figures, or another GSTIN's.
  if (!probe.hasFigures || held.state === 'failed') {
    const r = held.reason ?? 'The month\'s GSTR-2B has not been pulled from the portal.';
    return nothing(`${r[0].toLowerCase()}${r.slice(1)}`, held, imported.length);
  }
  const gaps = gaps2B(probe);
  if (gaps.length) return nothing(`${gaps.join('; ')}.`, held, imported.length);
  const st = docsFrom2B(row.summary, period);
  if (!st) return nothing('the pulled GSTR-2B could not be read.', held, imported.length);

  const mine = st.docs.filter((d) => IMPORTED.has(d.section));
  const others = st.docs.filter((d) => !IMPORTED.has(d.section));
  if (!imported.length && mine.length) return { ...nothing(`nothing is imported into Import 2B for this month; the portal's GSTR-2B lists ${mine.length} document${mine.length === 1 ? '' : 's'}.`, held, 0), portalDocs: mine.length };
  const lines: CheckLine[] = [];
  const met = (p: Side, i: Side) => {
    const why = differences(p, i);
    if (why.length) lines.push(line('differs', p, i, why.join('; '), lines.length));
  };
  // The same document first; then one of the same supplier and number that came in as another kind.
  let left = pairBy(mine.map(portalSide), imported.map(importSide), (s) => s.key, met);
  left = pairBy(left.portal, left.imported, (s) => s.looseKey, met);
  for (const p of left.portal) lines.push(line('missing', p, null, 'In the portal\'s GSTR-2B, not in Import 2B', lines.length));
  for (const i of left.imported) lines.push(line('extra', null, i, 'In Import 2B, not in the portal\'s GSTR-2B', lines.length));
  const order: Record<CheckKind, number> = { missing: 0, extra: 1, differs: 2 };
  const size = (l: CheckLine) => Math.abs((l.portalTax ?? 0) - (l.importTax ?? 0));
  lines.sort((a, b) => order[a.kind] - order[b.kind] || size(b) - size(a) || a.supplier.localeCompare(b.supplier));

  const notes: string[] = [];
  let totals: TwobPortalCheck['totals'] = null;
  if (st.meta.portalItc) {
    const portal = { ...st.meta.portalItc };
    // Taken off with their own sign: the portal's summary holds them, Import 2B never does.
    for (const d of others) if (d.bucket === 'available') addTo(portal, d, d.family === 'CN' ? 1 : -1);
    const got = zero();
    for (const d of imported) if (counts(d)) addTo(got, signedEffect(d));
    const diff = zero();
    addTo(diff, got); addTo(diff, portal, -1);
    totals = { portal, imported: got, diff, differs: HEADS.some((h) => Math.abs(diff[h]) > CHECK_TOLERANCE) };
    const held2 = imported.filter((d) => d.itc_action === 'HELD').length;
    if (totals.differs && !lines.length) notes.push(held2
      ? `Every document ties. ${held2} amended document(s) are Held: no earlier version is in Import 2B, so what they change is not known here.`
      : 'Every document ties; the difference is in what an amended document changes, or in the tax a credit note reduces.');
  }
  if (others.length) {
    const h = zero();
    for (const d of others) if (d.bucket === 'available') addTo(h, d, d.family === 'CN' ? -1 : 1);
    notes.push(`${others.length} document(s) of the portal's 2B never come into Import 2B (ISD credit, imports, e-commerce): ITC ${inr(sum(h))}, left out here.`);
  }
  return {
    state: lines.length || totals?.differs ? 'differs' : 'tie', reason: null, pulledAt: held.pulledAt,
    caution: held.state === 'incomplete' ? held.reason : null, portalDocs: mine.length, importDocs: imported.length, lines, totals, notes,
  };
}

export const kindCount = (c: TwobPortalCheck, k: CheckKind) => c.lines.filter((l) => l.kind === k).length;

/** One line of words for the result. */
export function checkHeadline(c: TwobPortalCheck): string {
  if (c.state === 'not_compared') return `Not compared with the portal, because ${c.reason}`;
  if (c.state === 'tie') return `Import 2B ties with the portal's GSTR-2B: ${c.portalDocs} document${c.portalDocs === 1 ? '' : 's'}${c.totals ? ' and the tax totals' : ''}.`;
  const parts = [
    kindCount(c, 'missing') && `${kindCount(c, 'missing')} missing in Import 2B`,
    kindCount(c, 'extra') && `${kindCount(c, 'extra')} not in the portal's 2B`,
    kindCount(c, 'differs') && `${kindCount(c, 'differs')} not the same`,
    c.totals?.differs && `net ITC ${inr(Math.abs(sum(c.totals.diff)))} ${sum(c.totals.diff) < 0 ? 'below' : 'above'} the portal's`,
  ].filter(Boolean);
  return `Import 2B does not tie with the portal's GSTR-2B: ${parts.join(', ')}.`;
}

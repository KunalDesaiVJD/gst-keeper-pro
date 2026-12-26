// What an amendment changes, as the GSTR-2B counts it.
//
// The 2B lists an amended invoice or note (B2BA, CDNRA) at its REVISED value,
// and counts only the CHANGE from what was first reported. The change is not on
// the document: it is only in the 2B's supplier-wise summary, cpsumm.b2ba /
// cpsumm.cdnra, one line per supplier and supplier period (and note type).
// ATC Logistics, Apr 2025: two invoices revised to 5,000 each, first reported
// at 8,47,458 in all, so the portal shows 8,37,458 less, not 10,000 more.
//
// So each such group gets one offset: minus what was first reported (the change
// less the revised values). Revised values + offsets = the portal's own figure.
// Offsets are never documents: the matching engine does not see them.
// Positions: docs/GSTR2A_2B_RECO_POSITIONS.md §2.
import { parseSupplierPeriod } from './dates';
import type { RecoDoc } from './types';

type AnyObj = Record<string, unknown>;
const isObj = (v: unknown): v is AnyObj => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v: number): number => Math.round(v * 100) / 100;

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
const FIGURES = ['taxable', ...HEADS] as const;

/** Whether the document's credit is counted in the 2B's figures at all. */
export const isCounted = (d: RecoDoc): boolean => d.bucket !== 'rejected' && d.bucket !== 'reversal';

const groupKey = (section: string, ctin: string, period: string | null, family: string) => `${section}|${ctin}|${period ?? ''}|${family}`;

/** One offset per amendment group whose change the 2B's summary states and which differs from its revised values. */
export function amendmentOffsets(cpsumm: unknown, docs: RecoDoc[]): RecoDoc[] {
  if (!isObj(cpsumm)) return [];
  const groups = new Map<string, RecoDoc[]>();
  for (const d of docs) {
    if ((d.section !== 'B2BA' && d.section !== 'CDNRA') || !isCounted(d)) continue;
    const k = groupKey(d.section, d.ctin, d.supplierPeriod, d.family);
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const change = new Map<string, Record<(typeof FIGURES)[number], number>>();
  for (const [key, section] of [['b2ba', 'B2BA'], ['cdnra', 'CDNRA']] as const) {
    for (const e of Array.isArray(cpsumm[key]) ? (cpsumm[key] as unknown[]).filter(isObj) : []) {
      const family = section === 'B2BA' ? 'INV' : String(e.nttyp ?? e.typ ?? '').toUpperCase() === 'D' ? 'DN' : 'CN';
      const k = groupKey(section, String(e.ctin ?? '').replace(/\s+/g, '').toUpperCase(), parseSupplierPeriod(e.supprd), family);
      const cur = change.get(k) ?? { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
      cur.taxable += n(e.txval);
      for (const h of HEADS) cur[h] += n(e[h]);
      change.set(k, cur);
    }
  }
  const out: RecoDoc[] = [];
  for (const [k, list] of groups) {
    const c = change.get(k);
    if (!c) continue; // the summary does not state the change: shown at the revised value
    const off = Object.fromEntries(FIGURES.map((f) => [f, r2(c[f] - list.reduce((a, d) => a + d[f], 0))])) as Record<(typeof FIGURES)[number], number>;
    if (FIGURES.every((f) => Math.abs(off[f]) < 0.01)) continue;
    const originals = list.map((d) => d.original?.number || d.number);
    const dates = list.map((d) => d.original?.date ?? d.date).filter((x): x is string => !!x).sort();
    const available = list.some((d) => d.bucket === 'available');
    out.push({
      ...list[0],
      ...off,
      ref: `${list[0].ref}|offset`,
      offsetOf: list.length,
      number: '',
      original: { number: [...new Set(originals)].join(', '), date: dates[0] ?? null },
      date: dates[0] ?? null,
      // The change in the documents' own value is not stated, only the taxable value and tax.
      docValue: r2(off.taxable + off.igst + off.cgst + off.sgst + off.cess),
      bucket: available ? 'available' : list[0].bucket,
      itcAvailable: available ? true : list[0].itcAvailable,
      itcReason: available ? null : list[0].itcReason,
      irn: null,
      rates: [],
    });
  }
  return out;
}

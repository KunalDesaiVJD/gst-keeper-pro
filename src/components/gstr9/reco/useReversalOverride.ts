import { useAuth } from '@/contexts/AuthContext';
import { emptyRule42 } from '@/lib/gstr9/defaults';
import { OWN_POSITION, belowComputed, reversalProblem, typedReversal, type ReversalOverride } from '@/lib/gstr9/reversalOverride';
import { dutyMayEdit } from '@/lib/gstr9/sourceLock';
import type { Tax, TaxIn } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';

// The year's Rule 42 / 43 reversal typed over the computed one (src/lib/gstr9/reversalOverride.ts, §72), one reading for
// the desktop card and the phone.

export interface ReversalRow {
  rule: '42' | '43';
  form: '7C' | '7D';
  computed: Tax;
  /** What counts now: typed, else computed. */
  used: Tax;
  reversed: Tax;
  payable: Tax;
  over: ReversalOverride | null;
  below: Tax;
  /** Computed now is not what it was when the figure was typed. */
  moved: boolean;
}

const HEADS = ['i', 'c', 's', 'x'] as const;
export const taxSum = (t: Tax) => t.i + t.c + t.s + t.x;

export function useReversalOverride() {
  const { docs, workings: w, readOnly, update, userName } = useWorkspace();
  const { can } = useAuth();
  const doc = docs.gstr9.r42;
  const C = w.carpet;
  const row = (rule: '42' | '43'): ReversalRow => {
    const over = (rule === '42' ? doc?.over42 : doc?.over43) ?? null;
    const typed = typedReversal(over);
    const computed = C ? (rule === '42' ? C.computed42 : C.computed43) : rule === '42' ? w.r42.annual.final : w.r43.te;
    const src = rule === '42' ? w.r42 : w.r43;
    return {
      rule, form: rule === '42' ? '7C' : '7D', computed,
      used: typed ?? computed,
      reversed: C ? (rule === '42' ? C.reversed42 : C.reversed43) : src.reversed,
      payable: C ? (rule === '42' ? C.payable42 : C.payable43) : src.payable,
      over: typed ? over : null,
      below: typed ? belowComputed(typed, computed) : { i: 0, c: 0, s: 0, x: 0 },
      moved: !!typed && HEADS.some((h) => Math.abs((over!.computed?.[h] ?? 0) - computed[h]) > 0.5),
    };
  };
  const rows = w.ctx.noItcBuilder ? [] : [row('42'), row('43')];
  const canEdit = !readOnly && dutyMayEdit('gstr9', 'r42.over42', can);
  const set = (rule: '42' | '43', over: ReversalOverride | null, action: string) =>
    update('gstr9', (d) => ({ ...d, r42: { ...(d.r42 ?? emptyRule42()), [rule === '42' ? 'over42' : 'over43']: over } }), { action, archive: true });
  return {
    rows,
    canEdit,
    /** Interest u/s 50 on both rules, as Payables would carry it. */
    interest: C ? C.interest : { i: w.r42.interest.i + w.r43.interest.i, c: w.r42.interest.c + w.r43.interest.c, s: w.r42.interest.s + w.r43.interest.s, x: w.r42.interest.x + w.r43.interest.x },
    /** 7C typed by hand on Table 7 while the periods show less reversed: the GSTR-3B part must be typed per period. */
    untypedReversed: !C && !doc?.enabled && !!row('42').over && taxSum(asTax(docs.gstr9.t7.r42)) > taxSum(w.r42.reversed) + 0.5,
    problem: reversalProblem,
    save: (r: ReversalRow, t: TaxIn, reason: string) =>
      set(r.rule, { t, reason: reason.trim(), computed: r.computed, by: userName, at: new Date().toISOString() }, `Rule ${r.rule} reversal typed over the computed one`),
    clear: (r: ReversalRow) => set(r.rule, null, `Rule ${r.rule} reversal back to the computed figure`),
  };
}

const asTax = (t: TaxIn): Tax => ({ i: Number(t.i) || 0, c: Number(t.c) || 0, s: Number(t.s ?? t.c) || 0, x: Number(t.x) || 0 });

/** The boxes of the form as typed; null while one is not a number. An empty box is nil, an empty SGST is CGST. */
export interface ReversalDraft { i: string; c: string; s: string; x: string; reason: string }
export const draftOf = (r: ReversalRow): ReversalDraft => ({ i: String(r.used.i), c: String(r.used.c), s: r.used.s === r.used.c ? '' : String(r.used.s), x: String(r.used.x), reason: r.over?.reason ?? '' });
export function draftTax(d: ReversalDraft): TaxIn | null {
  const n = (s: string) => (s.trim() === '' ? 0 : Number(s.replace(/,/g, '').trim()));
  const t = { i: n(d.i), c: n(d.c), s: d.s.trim() === '' ? null : n(d.s), x: n(d.x) };
  return [t.i, t.c, t.s ?? 0, t.x].every(Number.isFinite) ? t : null;
}
/** What saving would leave to reverse, all heads, and whether it is under the computed figure. */
export function draftEffect(r: ReversalRow, t: TaxIn): { due: number; note: string | null } {
  const v = asTax(t);
  return { due: HEADS.reduce((s, h) => s + Math.max(0, v[h] - r.reversed[h]), 0), note: taxSum(belowComputed(v, r.computed)) > 0.5 ? OWN_POSITION : null };
}

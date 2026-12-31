import { itcStopLegacyFor } from '@/lib/gstr9/itcStop';
import { yearTotalLegacyFor } from '@/lib/gstr9/yearTotal';
import { carpetBooksLegacyFor } from '@/lib/gstr9/builderCarpet';
import { noItcLegacyFor } from '@/lib/gstr9/noItcBuilder';
import { reasonSideLegacyFor } from '@/lib/gstr9/bvpRule';
import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { computeWorkings, type DiffLine, type Workings } from '@/lib/gstr9/engine';
import { loadPeriod, loadPreviousYear } from '@/lib/gstr9/store';
import { rcmPaidLegacyFor, rcmPortalLegacyFor } from '@/lib/gstr9/rcmPaid';
import { t12LegacyFor } from '@/lib/gstr9/t12Rule';
import { r42BaseLegacyFor } from '@/lib/gstr9/r42BaseRule';
import {
  KIND_META, amountText, carriedEffects, effectDelta, isNilAmount, suggestFromRules, toEffect, writeEffect,
  type CarriedEffect, type EffectDraft, type RemarkEffect,
} from '@/lib/gstr9/remarkEffects';
import { readRemarkWithAi } from '@/lib/gstr9/remarkEffectApi';
import { useWorkspace } from '../WorkspaceContext';
import { previousFY } from '../annexures/taxRows';
import type { ValTax } from '@/lib/gstr9/types';

const subVal = (a: ValTax, b: ValTax): ValTax => ({ t: a.t - b.t, i: a.i - b.i, c: a.c - b.c, s: a.s - b.s, x: a.x - b.x });

/** The previous FY's applied next-FY effects; the export reads them too (export/loadExtras.ts). */
export async function loadCarriedEffects(clientId: string, financialYear: string, ctx: Workings['ctx']): Promise<CarriedEffect[]> {
  const prevFy = previousFY(financialYear);
  const prev = await loadPreviousYear(clientId, financialYear);
  if (!prev) return [] as CarriedEffect[];
  const prevPeriod = await loadPeriod(clientId, prevFy).catch(() => null);
  // Only the lines' names are read here: last year's 9C lines keep theirs even when this year files no GSTR-9C (§38).
  const w = computeWorkings(prev.docs, { ...ctx, no9c: false, financialYear: prevFy, t12Legacy: t12LegacyFor(prevPeriod), r42BaseLegacy: r42BaseLegacyFor(prevPeriod), rcmPaidLegacy: rcmPaidLegacyFor(prevPeriod), rcmPortalLegacy: rcmPortalLegacyFor(prevPeriod), itcStopLegacy: itcStopLegacyFor(prevPeriod), yearTotalLegacy: yearTotalLegacyFor(prevPeriod), reasonSideLegacy: reasonSideLegacyFor(prevPeriod), carpetBooksLegacy: carpetBooksLegacyFor(prevPeriod), noItcLegacy: noItcLegacyFor(prevPeriod), rowsLegacy: true, rowSrc: null });
  return carriedEffects(prev.docs.justifications, w.diffs);
}

/** The previous FY's applied next-FY effects (read once per client and FY). */
export function useCarriedEffects(): { carried: CarriedEffect[]; prevFy: string; loading: boolean } {
  const { client, financialYear, workings } = useWorkspace();
  const prevFy = previousFY(financialYear);
  const q = useQuery({
    queryKey: ['annual-return-carried-effects', client.id, financialYear],
    staleTime: 5 * 60_000,
    queryFn: () => loadCarriedEffects(client.id, financialYear, workings.ctx),
  });
  return { carried: q.data ?? [], prevFy, loading: q.isLoading };
}

/** Read a remark, and apply, record, dismiss or undo what it means. */
export function useRemarkEffects() {
  const { client, financialYear, docs, workings, update, me } = useWorkspace();
  const { carried } = useCarriedEffects();
  const [reading, setReading] = useState<string | null>(null);

  const setEffect = useCallback((lineKey: string, effect: RemarkEffect | undefined, action: string) => {
    update('justifications', (j) => {
      const cur = j.lines[lineKey];
      if (!cur) return j;
      const { effect: _old, ...rest } = cur;
      void _old;
      return { ...j, lines: { ...j.lines, [lineKey]: effect ? { ...rest, effect } : rest } };
    }, { action });
  }, [update]);

  /** On every save of a remark: the app's own rules, at once and with no AI call (docs §54). */
  const suggest = useCallback((line: DiffLine, remark: string): boolean => {
    const text = remark.trim();
    if (!text) return false;
    const prior = docs.justifications.lines[line.key]?.effect;
    if (prior?.status === 'applied') return false; // an applied effect is undone first
    setEffect(line.key, toEffect(suggestFromRules(line, text, financialYear), 'rules', text), 'Remark read (rules)');
    return true;
  }, [docs.justifications.lines, financialYear, setEffect]);

  /** The button: the rules, then the GST Assistant's reading when it answers for the same remark. */
  const read = useCallback(async (line: DiffLine, remark: string) => {
    if (!suggest(line, remark)) return;
    const text = remark.trim();
    setReading(line.key);
    try {
      const g = workings.g9;
      const res = await readRemarkWithAi({
        clientId: client.id, financialYear, line, remark: text, carried,
        figures: {
          t10: g.t10, t11: g.t11, t12: g.t12, t12Source: g.t12Source, t13: g.t13, t8C: g.t8.C, t6A1: g.t6A1Own,
          residual: workings.itc?.residual, t12Suggested: workings.itc?.t12Suggested, t13Suggested: workings.itc?.t13Suggested,
        },
      });
      if (res.ok === false) { toast.message('The rules’ reading stands', { description: res.error }); return; }
      // "Paid through DRC-03" in the remark is never Table 12 / 13 (Kunal, 18 Dec 2026): the rules' reading stands.
      const rules = suggestFromRules(line, text, financialYear);
      if (rules.kind === 'pay_drc03' && res.draft.kind !== 'pay_drc03') return;
      update('justifications', (j) => {
        const cur = j.lines[line.key];
        // Only over the rules' suggestion of the same remark.
        if (!cur || cur.text.trim() !== text || (cur.effect && cur.effect.status !== 'suggested')) return j;
        return { ...j, lines: { ...j.lines, [line.key]: { ...cur, effect: toEffect(res.draft, 'ai', text) } } };
      }, { action: 'Remark read (GST Assistant)' });
    } finally {
      setReading((k) => (k === line.key ? null : k));
    }
  }, [client.id, financialYear, workings, carried, suggest, update]);

  /** Apply: add the amount to its table (write) or record it as already there (record). The same money is added
   *  once: a month line and its year line applied to the same table add only what the other has not (18 Dec 2026). */
  const apply = useCallback((line: DiffLine, edited: EffectDraft, mode: 'write' | 'record') => {
    const j = docs.justifications.lines[line.key];
    if (!j?.effect) return;
    const meta = KIND_META[edited.kind];
    const base = toEffect(edited, j.effect.source, j.effect.remark);
    const now = new Date().toISOString();
    if (meta.target && mode === 'write' && !isNilAmount(base.amount)) {
      const delta = effectDelta(docs.justifications.lines, meta.target, line.key, base.amount);
      const twin = !isNilAmount(subVal(base.amount, delta));
      const restoreComputed = meta.target === 't12' && (docs.gstr9.t12 === null || docs.gstr9.t12 === undefined);
      if (!isNilAmount(delta)) {
        update('gstr9', (g) => writeEffect(g, meta.target!, delta, 1, workings.g9.t12),
          { action: `From the remark on "${line.label}": ${meta.short} + ${amountText(delta, meta.withTaxable)}` });
      }
      setEffect(line.key, { ...base, status: 'applied', wrote: true, written: delta, ...(restoreComputed && !isNilAmount(delta) ? { restoreComputed } : {}), decidedBy: me.name, decidedAt: now }, `Effect applied: ${meta.short}`);
      if (twin) toast.success(`${meta.short} of FY ${financialYear}: ${isNilAmount(delta) ? 'already holds this difference' : `added ${amountText(delta, meta.withTaxable)}`} (another line of the same difference is applied; counted once).`);
      else toast.success(`${meta.short} of FY ${financialYear}: added ${amountText(delta, meta.withTaxable)}.`);
    } else {
      setEffect(line.key, { ...base, status: 'applied', wrote: false, decidedBy: me.name, decidedAt: now }, `Effect recorded: ${meta.short}`);
    }
  }, [docs, workings.g9.t12, update, setEffect, me.name, financialYear]);

  /** Undo an applied effect: takes off what it stands for that no other applied line of the same difference still holds. */
  const undo = useCallback((line: DiffLine) => {
    const lines = docs.justifications.lines;
    const e = lines[line.key]?.effect;
    if (!e || e.status !== 'applied') return;
    const meta = KIND_META[e.kind];
    if (e.wrote && meta.target) {
      const target = meta.target;
      const delta = effectDelta(lines, target, line.key, null);
      // Another applied effect still in Table 12: the table stays typed, and the first one left takes over
      // putting it back on its computed figure (so Undo never wipes another line's amount).
      const others = Object.entries(lines).filter(([k, j]) => k !== line.key && j?.effect?.status === 'applied' && j.effect.wrote && KIND_META[j.effect.kind]?.target === target);
      const restore = !!e.restoreComputed && target === 't12' && others.length === 0;
      if (!isNilAmount(delta) || restore) {
        update('gstr9', (g) => {
          const out = isNilAmount(delta) ? g : writeEffect(g, target, delta, -1, workings.g9.t12);
          return restore ? { ...out, t12: null } : out;
        }, { action: `Undone from the remark on "${line.label}": ${meta.short} − ${amountText(delta, meta.withTaxable)}` });
      }
      if (e.restoreComputed && others.length) {
        const [heirKey, heir] = others[0];
        setEffect(heirKey, { ...heir!.effect!, restoreComputed: true }, 'Table 12 computed figure kept with the line still applied');
      }
    }
    const { wrote: _w, written: _x, restoreComputed: _r, decidedBy: _b, decidedAt: _a, ...rest } = e;
    void _w; void _x; void _r; void _b; void _a;
    setEffect(line.key, { ...rest, status: 'suggested' }, `Effect undone: ${meta.short}`);
  }, [docs.justifications.lines, workings.g9.t12, update, setEffect]);

  const dismiss = useCallback((line: DiffLine) => {
    const e = docs.justifications.lines[line.key]?.effect;
    if (!e || e.status === 'applied') return;
    setEffect(line.key, { ...e, status: 'dismissed', decidedBy: me.name, decidedAt: new Date().toISOString() }, 'Effect dismissed');
  }, [docs.justifications.lines, setEffect, me.name]);

  return { suggest, read, apply, undo, dismiss, reading, carried };
}

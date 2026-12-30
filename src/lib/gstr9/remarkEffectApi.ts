// The GST Assistant's reading of a remark (Edge Function gst-assistant, mode
// remark_effect; 25 Nov 2026). It only suggests: nothing is written until a
// person presses Apply on the working (remarkEffects.ts).
import { askAnnualAi } from './annualAi';
import type { DiffLine } from './engine';
import { isDeductedLine } from './sameMoney.ts';
import { EFFECT_KINDS, type CarriedEffect, type EffectDraft } from './remarkEffects';

export interface RemarkEffectRequest {
  clientId: string;
  financialYear: string;
  line: DiffLine;
  remark: string;
  figures: Record<string, unknown>;
  carried: CarriedEffect[];
}

export async function readRemarkWithAi(req: RemarkEffectRequest): Promise<{ ok: true; draft: EffectDraft } | { ok: false; error: string }> {
  const l = req.line;
  const res = await askAnnualAi<{ effect: Partial<EffectDraft> }>('remark_effect', { trigger: 'button' }, {
    clientId: req.clientId,
    financialYear: req.financialYear,
    line: { key: l.key, label: l.label, step: l.step, direction: isDeductedLine(l.key) ? `${l.direction}; this row is deducted, so a positive difference means less supply` : l.direction, aLabel: l.aLabel, bLabel: l.bLabel, a: l.a, b: l.b, diff: l.bvp?.residual ?? l.diff, hasTax: l.hasTax, hasTaxable: l.hasTaxable },
    remark: req.remark.slice(0, 4000),
    figures: req.figures,
    carried: req.carried.slice(0, 50).map((c) => ({ kind: c.kind, amount: c.amount, lineLabel: c.lineLabel, remark: c.remark })),
  });
  if (res.ok === false) return res;
  const d = res.data;
  const e = d.effect;
  if (!e || !EFFECT_KINDS.includes(e.kind as never)) return { ok: false, error: 'The assistant gave no reading.' };
  return {
    ok: true,
    draft: {
      kind: e.kind as EffectDraft['kind'],
      amount: { t: 0, i: 0, c: 0, s: 0, x: 0, ...(e.amount ?? {}) },
      summary: String(e.summary ?? ''),
      thisFy: String(e.thisFy ?? ''),
      nextFy: e.nextFy == null ? null : String(e.nextFy),
      confidence: e.confidence === 'high' || e.confidence === 'medium' ? e.confidence : 'low',
      ...(e.question ? { question: String(e.question) } : {}),
    },
  };
}

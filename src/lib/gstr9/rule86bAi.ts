// The GST Assistant's reading of the client's kind of body for Rule 86B exception (e) (Edge Function
// gst-assistant, mode rule86b_entity; 18 Dec 2026). Asked only when the PAN cannot tell and a month would
// otherwise owe cash; the working keeps the reading and shows its reason (rule86b.ts).
import { askAnnualAi } from './annualAi';
import { R86B_ENTITY_LABEL, type R86bEntityKind, type R86bEntityReading } from './rule86b';

export async function readRule86bEntityWithAi(clientId: string, financialYear: string): Promise<{ ok: true; reading: R86bEntityReading } | { ok: false; error: string }> {
  const res = await askAnnualAi<{ reading: Partial<R86bEntityReading> }>('rule86b_entity', { trigger: 'button' }, {
    clientId,
    financialYear,
  });
  if (res.ok === false) return res;
  const d = res.data;
  const r = d.reading;
  if (!r || !r.kind || !(r.kind in R86B_ENTITY_LABEL)) return { ok: false, error: 'The assistant gave no reading.' };
  return {
    ok: true,
    reading: {
      kind: r.kind as R86bEntityKind,
      reason: String(r.reason ?? ''),
      confidence: r.confidence === 'high' || r.confidence === 'medium' ? r.confidence : 'low',
      name: String(r.name ?? ''),
      at: new Date().toISOString(),
    },
  };
}

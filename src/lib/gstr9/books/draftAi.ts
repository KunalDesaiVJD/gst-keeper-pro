// What the rules cannot settle when a working is prepared from Tally, asked of the GST Assistant (docs/GSTR9_9C_WORKINGS.md §85; Edge Function
// gst-assistant, modes books_case and paper_total). Started only by the Prepare button and the button on a scanned paper. It
// names one of a question's own answers; the person takes it or not.
import { askAnnualAi } from '../annualAi';
import type { AuditedFound } from './auditedPaper';
import type { BooksLedger } from './books';
import type { Draft, Question, Voucher } from './draft';

export type AiPicks = Record<string, { v: string; why: string }>;
const MAX = 80;

/** Questions with answers to choose from and no suggestion by rule ("other expense" is the rule's shrug). The largest first. */
export const aiQuestions = (d: Draft): Question[] =>
  d.questions.filter((q) => q.kind !== 'audited' && q.kind !== 'person' && q.ledger && (q.hint === null || (q.kind === 'head' && q.hint === 'other2')))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || (a.key < b.key ? -1 : 1)).slice(0, MAX);

export const withPicks = (d: Draft, picks: AiPicks): Draft => ({
  ...d, questions: d.questions.map((q) => { const p = picks[q.key]; return p && q.options.some((o) => o.v === p.v) ? { ...q, hint: p.v, hintWhy: p.why } : q; }),
});

/** The body sent: no GSTIN, and entries only of the ledgers asked about, the largest five of each. */
export function booksAsk(qs: Question[], vouchers: Voucher[], ledgers: BooksLedger[]) {
  const group = new Map(ledgers.map((l) => [l.name, l.path.join(' › ')]));
  const want = new Map(qs.filter((q) => !q.examples.length).map((q) => [q.ledger!, [] as Question['examples']]));
  for (const v of vouchers) for (const [l, a] of v.e) want.get(l)?.push({ d: v.d, t: v.t, n: v.n, p: v.p, x: v.x.slice(0, 300), a });
  for (const [l, e] of want) want.set(l, e.sort((a, b) => Math.abs(b.a) - Math.abs(a.a) || (a.d < b.d ? -1 : 1)).slice(0, 5));
  return qs.map((q) => ({
    ledger: q.ledger, group: group.get(q.ledger!) ?? '', asked: q.why, amount: q.amount, options: q.options,
    entries: (q.examples.length ? q.examples : want.get(q.ledger!) ?? []).map(({ d, t, p, x, a }) => ({ d, t, p, x, a })),
  }));
}

export async function suggestWithAi(clientId: string, financialYear: string, qs: Question[], vouchers: Voucher[], ledgers: BooksLedger[]): Promise<{ picks: AiPicks } | { error: string }> {
  const r = await askAnnualAi<{ picks: Array<{ id: string; v: string; why: string }> }>('books_case', { trigger: 'button' }, { clientId, financialYear, questions: booksAsk(qs, vouchers, ledgers) });
  if (r.ok === false) return { error: r.error };
  return { picks: Object.fromEntries((r.data.picks ?? []).flatMap((p) => { const q = qs[Number(p.id.slice(1)) - 1]; return q ? [[q.key, { v: p.v, why: p.why }]] : []; })) };
}

export async function readTotalWithAi(clientId: string, financialYear: string, paperId: string): Promise<{ found: Omit<AuditedFound, 'paper'> | null } | { error: string }> {
  const r = await askAnnualAi<{ total: { found: boolean; total: number | null; page: number | null; label: string; unit: string } }>('paper_total', { trigger: 'button' }, { clientId, financialYear, paperId });
  if (r.ok === false) return { error: r.error };
  const t = r.data.total;
  return { found: t?.found && t.total ? { where: `page ${t.page}, read by AI`, label: t.label, amount: t.total, unit: /^rupee/i.test(t.unit) ? null : t.unit } : null };
}

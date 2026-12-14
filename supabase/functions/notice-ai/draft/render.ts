// The full reply as one text (§16 of docs/REPLY_FACTORY_POSITIONS.md): the
// model's sections in the order of a reply filed with the proper officer, the
// paragraphs numbered through, with the reference block, the documents relied
// upon, the signature and the verification taken from the firm's own data
// (notice_reply_context, handed over as reply_facts), never from the model.
// Section headings are lines of their own ("A. PRELIMINARY OBJECTIONS",
// "Issue 1: ...", "VERIFICATION") so the reply pack can set them as headings
// (src/lib/replyPack/model.ts, replyBlocks). No hyphen or dash is written here.

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

export type SectionKey = 'reference' | 'opening' | 'objections' | 'facts' | 'issues' | 'interest_penalty' | 'hearing'
  | 'prayer' | 'documents' | 'signature' | 'verification';

export interface ReplySection {
  key: SectionKey;
  heading: string;
  paragraphs: string[];
}

export interface FullReplyJson {
  opening: string[];
  preliminary_objections: { key: string; heading: string; text: string; basis: string }[];
  facts: string[];
  issues: { issue_seq: number; heading: string; paragraphs: string[]; annexures: string[]; examples_used: string[] }[];
  interest_penalty: string[];
  hearing: string;
  prayer: string[];
  client_questions: string[];
  cautions: string[];
  examples_used: string[];
  precedents_used: string[];
}

const str = (v: unknown, n = 20000) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const strs = (v: unknown, n = 20000) => (Array.isArray(v) ? v : []).map((x) => str(x, n)).filter(Boolean);

/** The model's answer, held to its shape (anything missing becomes empty). */
export function coerceFullReply(json: unknown): FullReplyJson {
  const o: J = json && typeof json === 'object' ? json : {};
  return {
    opening: strs(o.opening),
    preliminary_objections: (Array.isArray(o.preliminary_objections) ? o.preliminary_objections : [])
      .map((p: J) => ({ key: str(p?.key, 60), heading: str(p?.heading, 300), text: str(p?.text), basis: str(p?.basis, 2000) }))
      .filter((p: { text: string }) => p.text).slice(0, 15),
    facts: strs(o.facts).slice(0, 60),
    issues: (Array.isArray(o.issues) ? o.issues : []).map((i: J) => ({
      issue_seq: Number.isInteger(i?.issue_seq) ? i.issue_seq : 0,
      heading: str(i?.heading, 300),
      paragraphs: strs(i?.paragraphs).slice(0, 40),
      annexures: strs(i?.annexures, 100).slice(0, 20),
      examples_used: strs(i?.examples_used, 10),
    })).filter((i: { paragraphs: string[] }) => i.paragraphs.length).slice(0, 40),
    interest_penalty: strs(o.interest_penalty).slice(0, 20),
    hearing: str(o.hearing),
    prayer: strs(o.prayer, 2000).slice(0, 15),
    client_questions: strs(o.client_questions, 500).slice(0, 30),
    cautions: strs(o.cautions, 500).slice(0, 30),
    examples_used: strs(o.examples_used, 10),
    precedents_used: strs(o.precedents_used, 10),
  };
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const tidy = (s: string) => s.replace(/^\s*(?:\d+|[ivxlc]+|[a-z])[.)]\s+/i, '').trim();

/** The sections, in order: deterministic frame around the model's words. */
export function buildSections(reply: FullReplyJson, ctx: J): ReplySection[] {
  const f: J = ctx?.reply_facts ?? {};
  const n: J = ctx?.notice ?? {};
  const v = (k: string, fallback: string) => (typeof f[k] === 'string' && f[k].trim() ? f[k].trim() : fallback);
  const form = v('form_name', 'the notice');
  const ref = v('notice_ref', '[reference number]');
  const dated = v('notice_date_long', '[date of the notice]');
  const din = typeof n.din === 'string' && n.din.trim() ? n.din.trim() : null;
  const out: ReplySection[] = [];

  out.push({
    key: 'reference', heading: '', paragraphs: [
      `To,\nThe ${v('officer', 'Proper Officer')}${n.issued_by && !/^\s*$/.test(n.issued_by) && n.issued_by !== f.officer ? `\n${String(n.issued_by).trim()}` : ''}`,
      `Subject: Reply to ${form} with reference number ${ref} dated ${dated} for ${v('period_text', 'the period covered by the notice')}`,
      [
        'Reference:',
        `(i) ${form} with reference number ${ref} dated ${dated}`,
        `(ii) Document Identification Number: ${din ?? '[DIN as printed on the notice, or "not quoted on the notice"]'}`,
        `(iii) Issued under ${v('section_text', 'the relevant provisions of the Act')}`,
        `(iv) Period: ${v('period_text', 'the period covered by the notice')}`,
        `(v) Amount proposed: ${v('demand_heads_text', 'the amounts set out in the notice')}${f.demand_total_figure && !/\[/.test(f.demand_total_figure) ? `, in all ${f.demand_total_figure}` : ''}`,
        `(vi) Reply due by: ${v('reply_due_long', 'the date specified in the notice')}`,
      ].join('\n'),
      `Noticee: ${v('client_name', '[name of the taxpayer]')}, GSTIN ${v('gstin', '[GSTIN]')}`,
      'Respected Sir or Madam,',
    ],
  });

  let para = 0;
  const num = (t: string) => `${++para}. ${tidy(t)}`;
  let letter = 0;
  const lettered = (title: string) => `${LETTERS[letter++]}. ${title}`;

  out.push({ key: 'opening', heading: '', paragraphs: reply.opening.map(num) });
  if (reply.preliminary_objections.length) {
    out.push({
      key: 'objections', heading: lettered('PRELIMINARY OBJECTIONS'),
      paragraphs: [
        num('The noticee raises the following preliminary objections at the threshold, without prejudice to its submissions on the merits, and prays that they be decided first.'),
        ...reply.preliminary_objections.map((o) => `${++para}. ${o.heading ? `${tidy(o.heading)}\n` : ''}${o.text}`),
      ],
    });
  }
  if (reply.facts.length) out.push({ key: 'facts', heading: lettered('STATEMENT OF FACTS'), paragraphs: reply.facts.map(num) });

  const issuesSorted = [...reply.issues].sort((a, b) => (a.issue_seq || 999) - (b.issue_seq || 999));
  if (issuesSorted.length) {
    const ps: string[] = [num('The submissions on each issue raised in the notice follow. They are made in the alternative and without prejudice to one another.')];
    issuesSorted.forEach((i, k) => {
      ps.push(`Issue ${i.issue_seq || k + 1}: ${tidy(i.heading) || 'The proposal in the notice'}`);
      ps.push(...i.paragraphs.map(num));
    });
    out.push({ key: 'issues', heading: lettered('SUBMISSIONS ON EACH ISSUE'), paragraphs: ps });
  }
  if (reply.interest_penalty.length) out.push({ key: 'interest_penalty', heading: lettered('INTEREST AND PENALTY'), paragraphs: reply.interest_penalty.map(num) });
  if (reply.hearing) out.push({ key: 'hearing', heading: lettered('PERSONAL HEARING'), paragraphs: [num(reply.hearing)] });
  if (reply.prayer.length) {
    const items = reply.prayer.map((p, k) => `(${String.fromCharCode(97 + k)}) ${tidy(p).replace(/[;.,]+$/, '')}${k === reply.prayer.length - 1 ? '.' : k === reply.prayer.length - 2 ? '; and' : ';'}`);
    out.push({ key: 'prayer', heading: lettered('PRAYER'), paragraphs: [`${++para}. In view of the foregoing, it is respectfully prayed that:\n${items.join('\n')}`] });
  }
  const annex = Array.isArray(ctx?.annexures) ? ctx.annexures.filter((a: J) => a?.annexure_no && (a.status === 'ready' || a.status === 'partial')) : [];
  out.push({
    key: 'documents', heading: lettered('DOCUMENTS RELIED UPON'),
    paragraphs: [annex.length
      ? `${++para}. The noticee relies on the following documents, which are enclosed and may kindly be read as part of this reply:\n${annex.map((a: J) => String(a.title ?? `Annexure ${a.annexure_no}`).trim()).join('\n')}`
      : `${++para}. The noticee relies on the documents referred to in this reply, which are enclosed: [list the documents enclosed, as Annexure 1, Annexure 2 and so on]`],
  });
  out.push({
    key: 'signature', heading: '', paragraphs: [
      'Thanking you,',
      `Yours faithfully,\nFor ${v('client_name', '[name of the taxpayer]')}`,
      `${v('signatory', 'Authorised Signatory')}\nGSTIN: ${v('gstin', '[GSTIN]')}\nPlace: ${v('place', '[place]')}\nDate: ${v('today_long', '[date]')}`,
    ],
  });
  out.push({
    key: 'verification', heading: 'VERIFICATION', paragraphs: [
      `I, [name of the authorised signatory], ${v('signatory', 'Authorised Signatory')} of ${v('client_name', '[name of the taxpayer]')}, GSTIN ${v('gstin', '[GSTIN]')}, hereby solemnly affirm and declare that the information given in this reply and its annexures is true and correct to the best of my knowledge and belief, and that nothing has been concealed therefrom.`,
      `Place: ${v('place', '[place]')}\nDate: ${v('today_long', '[date]')}\n[Signature of the authorised signatory]`,
    ],
  });
  return out;
}

/** One text: sections parted by blank lines, each heading a line of its own. */
export function renderBody(sections: ReplySection[]): string {
  return sections
    .flatMap((s) => [...(s.heading ? [s.heading] : []), ...s.paragraphs])
    .map((p) => p.replace(/\r\n/g, '\n').replace(/\n{2,}/g, '\n').trim())
    .filter(Boolean)
    .join('\n\n');
}

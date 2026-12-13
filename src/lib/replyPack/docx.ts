// The reply pack as a Word file (docxKit): the firm's letterhead, the
// identification table, the reply in its own paragraphs, the annexure index,
// then each annexure's working on a new page, headed "Annexure N"; footer with
// "Page x of y". A version not approved carries "DRAFT" in the title, the
// running head and a line above the reply. Also the reply alone (Download
// reply), the same letterhead and paragraphs without the annexures.
import { docxKit, saveBlob, type DocxKit } from '@/lib/docxKit';
import { fileBase } from '@/lib/reportExport/layout';
import { annexureIndex, isReplyHeading, packIdentification, replyParagraphs, type PackTable, type ReplyPackModel } from './model';

const FOOTER = 'Reply working papers for filing; figures from the GST portal as pulled';

type Block = ReturnType<DocxKit['para']>;

/** Column widths from the header and cell lengths (a money column never narrower than 9). */
function widths(t: PackTable): number[] {
  return t.headers.map((h, i) => {
    const longest = Math.max(h.length, ...t.rows.slice(0, 40).map((r) => (r[i] ?? '').length));
    return Math.max(t.align[i] === 'right' ? 9 : 6, Math.min(i === t.headers.length - 1 && h === 'Source' ? 30 : 40, longest));
  });
}

function table(k: DocxKit, t: PackTable, level: 1 | 2 = 2): Block[] {
  return [
    k.heading(t.title, level),
    ...(t.note ? [k.para(t.note, { muted: true, size: 8.5 })] : []),
    k.table(t.headers, t.rows, widths(t), { align: t.align }),
    k.spacer(),
  ];
}

function replyBlocks(k: DocxKit, m: ReplyPackModel): Block[] {
  const body = m.draft?.body?.trim() ? m.draft.body : '';
  return [
    ...(m.final ? [] : [k.para('DRAFT: this version is not approved for filing.', { bold: true })]),
    ...(body ? replyParagraphs(body).map((p) => (isReplyHeading(p) ? k.para(p.trim(), { bold: true }) : k.para(p, { justify: true }))) : [k.para('No reply has been drafted for this notice yet.', { muted: true })]),
  ];
}

const running = (m: ReplyPackModel) =>
  `${m.client.name}  ·  ${[m.notice.form, m.notice.reference].filter(Boolean).join(' ')}${m.final ? '' : '  ·  DRAFT, not approved'}`;

export async function replyPackDocx(m: ReplyPackModel): Promise<Blob> {
  const k = await docxKit({ font: 'Times New Roman', size: 11 });
  const idx = annexureIndex(m);
  const children: Block[] = [
    ...k.letterhead(),
    ...k.title(`${m.title}${m.final ? '' : ' (DRAFT)'}`, `Reply pack  ·  Prepared ${m.preparedOn}`),
    k.kv(packIdentification(m).filter((f) => f.value).map((f) => [f.label, f.value] as [string, string])),
    ...(m.notice.link ? [k.para(`The notice: ${m.notice.link}`, { muted: true, size: 8.5 })] : []),
    k.heading('1. The reply'),
    ...replyBlocks(k, m),
    k.heading('2. Annexure index'),
    ...(m.annexures.length
      ? [k.table(idx.headers, idx.rows, [12, 38, 22, 12, 16])]
      : [k.para('No annexure has been built for this notice (Evidence tab).', { muted: true })]),
  ];
  for (const a of m.annexures) {
    children.push(
      k.pageBreak(),
      k.heading(`${a.label}: ${a.title}`),
      k.kv([['Period', a.period || 'As stated in the working'], ['Status', `${a.status}, version ${a.version}`], ['Built', a.builtBy || '']]),
      ...(a.headline ? [k.para(a.headline, { bold: true })] : []),
      ...a.tables.flatMap((t) => table(k, t)),
      ...a.notes.flatMap((n) => [k.heading(n.label, 2), ...n.items.map((x) => k.para(`• ${x}`, { size: 9 }))]),
    );
  }
  return k.build({ title: `${m.title}${m.final ? '' : ' (DRAFT)'}`, footer: FOOTER, runningHead: running(m), children });
}

/** The reply alone, on the letterhead. */
export async function replyDocx(m: ReplyPackModel): Promise<Blob> {
  const k = await docxKit({ font: 'Times New Roman', size: 11 });
  const children: Block[] = [
    ...k.letterhead(),
    ...(m.final ? [] : [k.para(`DRAFT  ·  ${m.draftLine}`, { bold: true, muted: true, size: 9 })]),
    ...replyBlocks(k, m).slice(m.final ? 0 : 1),
  ];
  return k.build({ title: m.title, footer: FOOTER, runningHead: running(m), children });
}

export async function downloadReplyPackDocx(m: ReplyPackModel): Promise<void> {
  saveBlob(await replyPackDocx(m), `${fileBase(`${m.fileBase} pack`)}.docx`);
}

export async function downloadReplyDocx(m: ReplyPackModel): Promise<void> {
  saveBlob(await replyDocx(m), `${fileBase(m.fileBase)}.docx`);
}

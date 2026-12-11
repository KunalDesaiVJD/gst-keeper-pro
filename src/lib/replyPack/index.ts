// One click on the Draft tab: the reply pack in Word or PDF, or the reply
// alone in Word. Loaded on demand (docx and jsPDF stay out of the page).
import type { Workspace } from '@/lib/noticeWorkspace';
import { buildReplyPack, type ReplyPackModel } from './model';
import { loadPackAnnexures } from './load';

export type PackKind = 'pack_docx' | 'pack_pdf' | 'reply_docx';

export async function replyPackModel(ws: Workspace): Promise<ReplyPackModel> {
  const annexures = await loadPackAnnexures(ws.notice.id);
  return buildReplyPack({
    client: ws.client ? { name: ws.client.name, gstin: ws.client.gstin } : null,
    notice: ws.notice,
    due: ws.fact.effective_due ?? ws.notice.extended_due_date ?? ws.notice.due_date ?? null,
    drafts: ws.drafts,
    annexures,
  });
}

/** Makes and downloads the file; returns the model so the caller can say what it holds. */
export async function downloadReplyPack(ws: Workspace, kind: PackKind): Promise<ReplyPackModel> {
  const m = await replyPackModel(ws);
  if (kind === 'pack_pdf') {
    const { downloadReplyPackPdf } = await import('./pdf');
    await downloadReplyPackPdf(m);
  } else {
    const { downloadReplyPackDocx, downloadReplyDocx } = await import('./docx');
    await (kind === 'pack_docx' ? downloadReplyPackDocx(m) : downloadReplyDocx(m));
  }
  return m;
}

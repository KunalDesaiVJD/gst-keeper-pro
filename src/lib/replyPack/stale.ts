// "Facts changed since vN" (audit of 11 December 2026): a draft version is
// written from the notice's facts, its issues and its annexures; once any of
// them changes after the version was started, the Draft tab says what changed
// so the reply is read again before it is approved or filed. Pure.

export interface StaleInput {
  draft: { version: number; created_at: string; status: string };
  /** gst_notices.reply_facts_changed_at (20261211140000): the notice's own facts a reply uses. */
  noticeFactsAt: string | null | undefined;
  issues: { title: string; created_at: string; updated_at: string }[];
  /** Issues removed: notice_events of type issue_removed. */
  removed: { created_at: string; old_value?: unknown }[];
  annexures: { annexure_no: number | null; title: string | null; status: string; generated_at: string }[];
}

const after = (ts: string | null | undefined, than: string) => !!ts && new Date(ts).getTime() > new Date(than).getTime();

/** What changed after the version was started, in words; empty when nothing did. A filed version is history: nothing. */
export function factsChangedSince(x: StaleInput): string[] {
  if (x.draft.status === 'filed' || x.draft.status === 'superseded') return [];
  const at = x.draft.created_at;
  const out: string[] = [];
  if (after(x.noticeFactsAt, at)) out.push("the notice's details");
  const added = x.issues.filter((i) => after(i.created_at, at));
  const edited = x.issues.filter((i) => !after(i.created_at, at) && after(i.updated_at, at));
  if (added.length) out.push(added.length === 1 ? `issue "${added[0].title}" added` : `${added.length} issues added`);
  if (edited.length) out.push(edited.length === 1 ? `issue "${edited[0].title}" changed` : `${edited.length} issues changed`);
  const gone = x.removed.filter((e) => after(e.created_at, at)).length;
  if (gone) out.push(gone === 1 ? 'an issue removed' : `${gone} issues removed`);
  const rebuilt = x.annexures.filter((a) => (a.status === 'ready' || a.status === 'partial') && after(a.generated_at, at));
  if (rebuilt.length) {
    out.push(rebuilt.length === 1
      ? `${rebuilt[0].annexure_no ? `Annexure ${rebuilt[0].annexure_no}` : `the annexure "${rebuilt[0].title ?? 'Evidence'}"`} built again`
      : `${rebuilt.length} annexures built again`);
  }
  return out;
}

// ITC remarks to be corrected are answered before Mark prepared (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §57): the
// preparer corrects the remark, or keeps it and writes why; the verifier and the reviewer read that answer beside it.
// The assistant need not agree. Verify, Lock and filing are not held by this. The database refuses Mark prepared on the
// same list (submitted.itcRemarks, annual_return_selfcheck_problem).
import type { CaseVerdict } from './itcCase';
import type { AnnualReturnDocs, DocKey, ItcRemarksSubmitted } from './types';

/** The least a reason for keeping a remark says; the database counts the same. */
export const KEEP_NOTE_MIN = 10;

/** Remarks to be corrected, answered or not. */
export const wrongRemarks = (v: CaseVerdict[]): CaseVerdict[] => v.filter((x) => x.verdict === 'not_allowed');
/** Those neither corrected nor kept with a reason. */
export const remarksToAnswer = (v: CaseVerdict[]): CaseVerdict[] => wrongRemarks(v).filter((x) => (x.kept?.note ?? '').trim().length < KEEP_NOTE_MIN);

export const toAnswerText = (n: number): string => `${n} ITC remark${n === 1 ? ' is' : 's are'} to be corrected, or kept with a reason`;

/** Mark prepared was held: the dialog lists the remarks. */
export class RemarksToAnswerError extends Error {
  constructor(public readonly count: number) {
    super(`${toAnswerText(count)}, so it was not marked prepared. They are listed in this window.`);
    this.name = 'RemarksToAnswerError';
  }
}

/** What Mark prepared leaves for the database and the senior. */
export function submittedRemarks(
  v: CaseVerdict[], ai: ItcRemarksSubmitted['ai'], aiNote: string | undefined, versions: Record<DocKey, number>,
): ItcRemarksSubmitted {
  const { selfcheck: _own, ...sheets } = versions;
  return {
    wrong: wrongRemarks(v).map((x) => ({ key: x.remark.id, label: x.remark.label, remark: x.remark.text, why: x.why, answer: x.kept?.note.trim() ?? '' })),
    ai, ...(aiNote ? { aiNote: aiNote.slice(0, 300) } : {}), versions: sheets,
  };
}

/** For the senior: what the remarks were when it was submitted. Null for a working submitted before this rule. */
export const submittedItcRemarks = (docs: AnnualReturnDocs): ItcRemarksSubmitted | null => docs.selfcheck?.submitted?.itcRemarks ?? null;
export const AI_NOT_READ = 'The AI could not read the ITC remarks when this was submitted, so only the app’s own checks stand behind them.';

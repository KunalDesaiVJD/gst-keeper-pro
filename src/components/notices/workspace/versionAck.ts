// The one question asked before a new draft version sets aside a version with
// the partner or an approved one (Edit as vN+1, Save as vN+1, Use in draft, a
// reply option): the same words wherever it is asked.
import type { VersionNeed } from '@/lib/noticeWorkspace';

type Confirm = (o: { title: string; description: string; confirmText?: string; destructive?: boolean }) => Promise<boolean>;

export function versionAsk(confirm: Confirm, extra?: string) {
  return (need: VersionNeed, version: number): Promise<boolean> => {
    const next = version + 1;
    return need === 'withdraw_review'
      ? confirm({
        title: `Take v${version} back from partner review?`,
        description: `v${version} is with the partner for review. Starting v${next} takes it back from review and moves the notice back to Draft; send v${next} for review when it is ready.${extra ? ` ${extra}` : ''}`,
        confirmText: `Take back and start v${next}`,
      })
      : confirm({
        title: `Set aside the approval of v${version}?`,
        description: `v${version} is approved. Starting v${next} marks v${version} superseded and moves the notice back to Draft; v${next} needs the partner's approval before it is filed.${extra ? ` ${extra}` : ''}`,
        confirmText: `Start v${next}`,
        destructive: true,
      });
  };
}

// The standard words for portal work on the phone (BRIEF3, rule changes of
// 19 Dec 2026): pulls from and pushes to the GST portal never start from the
// phone app; they run in GST Keeper on an office PC with the Helper. Every
// refusal says it the same way: the toast here, the card <DeskOnlyNote />.
import { toast } from 'sonner';
import { portalAllowed } from '@/lib/device';

export type DeskOnlyKind = 'pull' | 'push' | 'portal';

export const DESK_ONLY_TITLE: Record<DeskOnlyKind, string> = {
  pull: 'Pull from portal: desktop only.',
  push: 'Push to portal: desktop only.',
  portal: 'GST portal: desktop only.',
};

export const DESK_ONLY_BODY: Record<DeskOnlyKind, string> = {
  pull: 'Start it in GST Keeper on an office PC with the Helper.',
  push: 'Push it from GST Keeper on an office PC with the Helper.',
  portal: 'Open it in GST Keeper on an office PC with the Helper.',
};

/** "Pull from portal: desktop only. Start it in GST Keeper on an office PC with the Helper." */
export function deskOnlyText(kind: DeskOnlyKind = 'pull'): string {
  return `${DESK_ONLY_TITLE[kind]} ${DESK_ONLY_BODY[kind]}`;
}

/** Guesses the kind from what was asked (a message key or a few words). */
export function deskOnlyKindFor(what: string): DeskOnlyKind {
  if (/push|upload|submit|file\b|filing/i.test(what)) return 'push';
  if (/pull|import|sync|fetch|lookup|search|check|refresh|download|ledger|2b|2a|report/i.test(what)) return 'pull';
  return 'portal';
}

/** The one toast every refused portal action shows on the phone. */
export function deskOnlyToast(kind: DeskOnlyKind = 'pull'): void {
  toast.info(DESK_ONLY_TITLE[kind], {
    id: `gstk-desk-only-${kind}`,
    description: DESK_ONLY_BODY[kind],
    duration: 8_000,
  });
}

/**
 * The guard every portal chokepoint calls before it starts anything: true on
 * a desktop; on a phone it shows the standard note and returns false.
 */
export function requirePortalDevice(kind: DeskOnlyKind = 'pull'): boolean {
  if (portalAllowed()) return true;
  deskOnlyToast(kind);
  return false;
}

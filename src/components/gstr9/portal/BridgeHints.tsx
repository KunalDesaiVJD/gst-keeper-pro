import React from 'react';
import type { BridgeFinding, BridgeTab } from '@/lib/gstr9/portalBridge';
import { relevantFindings } from '@/lib/gstr9/bridgeRelevance';
import { StepNotice } from '../notices/StepNotices';
import { StepLink } from '../gstr9form/shared';
import { useWorkspace } from '../WorkspaceContext';
import { findingsFor, usePortalBridge } from './usePortalBridge';

/**
 * Why the system-computed GSTR-9 differs from GSTR-1 / GSTR-1A / 3B, for one tab (portalBridge.ts).
 * Hints only: they never change a figure or close a difference line, and one that explains a figure which agrees
 * is not shown (bridgeRelevance.ts). Each points to Portal data › GSTR-9 vs GSTR-1 / 3B, the row-by-row bridge.
 */
export const BridgeHints: React.FC<{ tab: BridgeTab }> = ({ tab }) => {
  const { workings } = useWorkspace();
  const { bridge } = usePortalBridge();
  const items = relevantFindings(findingsFor(bridge, tab), workings);
  const link = tab !== 'portal' && <StepLink step="portal" tab={{ portaltab: 'bridge' }}>GSTR-9 vs GSTR-1 / 3B</StepLink>;
  const list = (l: BridgeFinding[]) => l.map((f) => (
    <span key={f.id} className="block [&+&]:mt-1.5"><b className="font-semibold">{f.title}.</b> {f.text}</span>
  ));
  const checks = items.filter((f) => f.tone === 'warn');
  const notes = items.filter((f) => f.tone !== 'warn');
  return (
    <>
      {checks.length > 0 && (
        <StepNotice id={`bridge.${tab}`} level="todo" action={link} short={checks.length === 1 ? checks[0].title : `${checks.length} points in the portal returns`}>{list(checks)}</StepNotice>
      )}
      {notes.length > 0 && <StepNotice id={`bridge.${tab}.notes`} level="note" short={notes[0].title} action={link}>{list(notes)}</StepNotice>}
    </>
  );
};

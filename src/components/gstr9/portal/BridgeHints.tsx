import React from 'react';
import type { BridgeTab } from '@/lib/gstr9/portalBridge';
import { Note } from '../ui';
import { StepLink } from '../gstr9form/shared';
import { findingsFor, usePortalBridge } from './usePortalBridge';

/**
 * Why the system-computed GSTR-9 differs from GSTR-1 / GSTR-1A / 3B, for one tab (portalBridge.ts).
 * Hints only: they never change a figure or close a difference line. Each points to
 * Portal data › GSTR-9 vs GSTR-1 / 3B, where the row-by-row bridge is.
 */
export const BridgeHints: React.FC<{ tab: BridgeTab; className?: string }> = ({ tab, className }) => {
  const { bridge } = usePortalBridge();
  const items = findingsFor(bridge, tab);
  if (!items.length) return null;
  return (
    <div className={className ?? 'space-y-1'}>
      {items.map((f) => (
        <Note key={f.id} tone={f.tone}>
          <span className="font-semibold">{f.title}.</span> {f.text}{' '}
          {tab !== 'portal' && (
            <StepLink step="portal" tab={{ portaltab: 'bridge' }}>
              GSTR-9 vs GSTR-1 / 3B
            </StepLink>
          )}
        </Note>
      ))}
    </div>
  );
};

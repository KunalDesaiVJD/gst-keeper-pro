import { createContext, useContext } from 'react';
import type { JobState, PullChoice, PullJobOut, PullKey, PullLine, RunItem } from '@/lib/gstr9/annualPull';
import type { KeptFigure, PullRun } from '@/lib/gstr9/annualPullLoad';

/** A run under way in this tab. */
export interface ActiveRun { id: string; since: number; jobs: PullJobOut[]; states: Record<string, JobState>; now: string | null; ext: string | null }

export interface AnnualPull {
  /** The extension (Helper) answers on this PC. */
  ready: boolean;
  version: string | null;
  lines: PullLine[] | null;
  error: string | null;
  run: ActiveRun | null;
  /** The items of the run under way, else of the last one recorded. */
  results: RunItem[] | null;
  last: PullRun | null;
  kept: KeptFigure[];
  /** Opens the one pull; with keys, those items alone are ticked. */
  open: (keys?: PullKey[]) => void;
  start: (choice: PullChoice) => void;
  /** Stop following here; the portal tab goes on by itself. */
  stopWatching: () => void;
}
export const AnnualPullCtx = createContext<AnnualPull | null>(null);
/** Null on the phone, where a portal pull never starts. */
export const useAnnualPull = (): AnnualPull | null => useContext(AnnualPullCtx);

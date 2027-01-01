import { createContext, useContext } from 'react';
import type { LastYearItem, LastYearPointer } from '@/lib/gstr9/lastYear';
import type { LastYearSources } from '@/lib/gstr9/lastYearLoad';

export interface LastYearCtxValue {
  sources: LastYearSources | null;
  items: LastYearItem[];
  pointers: LastYearPointer[];
  error: string | null;
  loading: boolean;
  /** Why nothing is filled by itself now; null = it is. */
  waits: string | null;
  reload: () => void;
}
export const LastYearCtx = createContext<LastYearCtxValue | null>(null);
/** Null outside the annual return workspace, and for a client login. */
export const useLastYear = (): LastYearCtxValue | null => useContext(LastYearCtx);

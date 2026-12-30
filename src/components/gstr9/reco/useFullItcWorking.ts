// The full ITC working (every row of Tables 6 and 7) is folded under the plain summary (30 Dec 2026). A person's choice
// is remembered on this PC, and a figure link to one of its rows opens it so the row can be found.
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FIG_PARAM } from '@/lib/gstr9/figureLinks';

export const FULL_ITC_TABLE = 'GSTR 9-INPUT: ITC working for GSTR-9';
const KEY = 'gstr9_itc_full_working';

const read = () => {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
};

export function useFullItcWorking(): { open: boolean; toggle: () => void } {
  const [params] = useSearchParams();
  // The row linked to, not only that one is: a second link opens it again after a person folded it.
  const fig = params.get(FIG_PARAM);
  const linked = fig?.startsWith(`${FULL_ITC_TABLE}|`) ? fig : null;
  const [open, setOpen] = useState(() => read() || !!linked);
  useEffect(() => { if (linked) setOpen(true); }, [linked]);
  const toggle = useCallback(() => {
    try { localStorage.setItem(KEY, open ? '0' : '1'); } catch { /* the choice is not remembered */ }
    setOpen(!open);
  }, [open]);
  return { open, toggle };
}

// The one question on import of goods in Table 13 (docs §76), shared by the desktop card and the phone.
import { useCallback } from 'react';
import { t13ImportProblem, withT13Import, type ImportTax } from '@/lib/gstr9/table8Imports';
import { useWorkspace } from '../WorkspaceContext';

/** An amount as typed: nil or more, commas allowed; null = not an amount. */
export const typedAmount = (s: string): number | null => {
  const n = Number(s.replace(/[,\s₹]/g, '') || 0);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

export function useT13Import() {
  const { workings: w, update, readOnly } = useWorkspace();
  const m = w.g9.t13Import;
  const has = [m.t13.i, m.t13.x, m.h1.i, m.h1.x].some((n) => Math.abs(n) > 0.004);
  const write = useCallback((amount: ImportTax | null, action: string) => update('gstr9', (d) => withT13Import(d, amount, m.t13), { action }), [update, m.t13]);
  return {
    m,
    asked: has && !w.ctx.noItcBuilder,
    problem: w.ctx.noItcBuilder ? null : t13ImportProblem(m),
    readOnly,
    saveAll: () => write({ i: Math.max(0, m.t13.i), x: Math.max(0, m.t13.x) }, 'Table 13: all of the IGST is import (8H1)'),
    saveNone: () => write(null, 'Table 13: none of it is import'),
    save: (amount: ImportTax) => write(amount.i || amount.x ? amount : null, 'Table 13: import part (8H1)'),
  };
}
